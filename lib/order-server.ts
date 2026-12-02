import { randomBytes } from "crypto";
import { dbConnect } from "@/lib/mongodb";
import { normalizePhone } from "@/lib/phone";
import { isPhoneBlocked } from "@/lib/blocklist";
import { getLiveCatalog, getStoreSettings } from "@/lib/catalog-server";
import { isEnabledDay, isEnabledSlot } from "@/lib/store-settings";
import {
  isPayMethod,
  type CreateOrderInput,
  type PublicOrder,
  type PublicOrderItem,
} from "@/lib/order";
import { Counter } from "@/models/Counter";
import { Order, type OrderDoc, type PayAttemptDoc } from "@/models/Order";
import { User } from "@/models/User";
import type { Types } from "mongoose";
import type { Product } from "@/lib/data";
import {
  ZarinpalError,
  getZarinpalConfig,
  isZarinpalConfigured,
  zarinpalRequestPayment,
  zarinpalStartPayUrl,
  zarinpalVerifyPayment,
} from "@/lib/zarinpal";
import { orderPayable, type OrderCoupon } from "@/lib/coupon";
import { CouponError, recordCouponRedemption, releaseCouponForOrder, validateCouponForOrder } from "@/lib/coupon-server";
import { notifyOrderSms, notifyPaymentSms } from "@/lib/sms";
import { orderDue } from "@/lib/order";
import { walletShare } from "@/lib/wallet";
import { hasVariants, lineProduct, splitKey } from "@/lib/variants";
import { WalletError, creditWallet, debitWallet, ensureUserByPhone, getBalance } from "@/lib/wallet-server";
import {
  AqayepardakhtError,
  aqayepardakhtCreate,
  aqayepardakhtVerify,
  isAqayepardakhtConfigured,
  isAqayepardakhtSandbox,
} from "@/lib/aqayepardakht";
import { paymentLog } from "@/lib/payment-log";

const MAX_ITEMS = 40;
const MAX_NOTES = 500;
const MAX_ORDERS_PER_HOUR = 6;
const MIN_WEIGHT = 0.1;

export class OrderError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

function couponFromDoc(doc: { coupon?: OrderCoupon | null }): OrderCoupon | null {
  const c = doc.coupon;
  if (!c || !c.code || !c.percent) return null;
  return { code: c.code, percent: c.percent };
}

/** پرداخت آنلاینی که به درگاه رفته ولی هنوز تایید نشده و می‌شود وضعیتش را از درگاه پرسید */
export function isPayCheckable(doc: OrderDoc) {
  if (doc.paymentMethod !== "online" || doc.paymentStatus === "paid" || doc.status === "cancelled") return false;
  const list = doc.payAttempts || [];
  if (list.length) return list[list.length - 1].status !== "paid";
  return doc.gateway === "aqayepardakht" && Boolean(doc.gatewayTransId);
}

export function toPublicOrder(doc: OrderDoc & { _id: Types.ObjectId }, opts?: { token?: boolean }): PublicOrder {
  return {
    id: String(doc._id),
    orderNo: doc.orderNo,
    customer: {
      name: doc.customer.name,
      phone: doc.customer.phone,
      address: doc.customer.address,
    },
    items: doc.items.map((it) => ({
      productId: it.productId,
      ...(it.variantId ? { variantId: it.variantId, variantLabel: it.variantLabel || "" } : {}),
      name: it.name,
      sale: it.sale,
      qty: it.qty,
      unitPrice: it.unitPrice,
      lineTotal: it.lineTotal,
    })),
    notes: doc.notes || "",
    day: doc.day,
    slot: doc.slot,
    paymentMethod: doc.paymentMethod,
    paymentStatus: doc.paymentStatus,
    status: doc.status,
    estimatedTotal: doc.estimatedTotal,
    finalTotal: doc.finalTotal,
    deliveryFee: doc.deliveryFee ?? null,
    hasWeightItems: doc.hasWeightItems,
    coupon: couponFromDoc(doc),
    zarinpalRefId: doc.payRef || doc.zarinpalRefId || "",
    payRef: doc.payRef || doc.zarinpalRefId || "",
    walletUsed: doc.walletUsed || 0,
    cashback: doc.cashback || 0,
    refundedToWallet: doc.refundedToWallet || 0,
    payCheckable: isPayCheckable(doc),
    ...((doc.payAttempts || []).some((a) => a.sandbox && a.status === "paid") ? { paySandbox: true } : {}),
    createdAt: (doc.createdAt || new Date()).toISOString(),
    ...(doc.kind === "salad" ? { kind: "salad" as const } : {}),
    ...(opts?.token ? { viewToken: doc.viewToken } : {}),
  };
}

async function nextOrderNo() {
  const c = await Counter.findOneAndUpdate({ key: "order" }, { $inc: { seq: 1 } }, { upsert: true, new: true });
  return `PD${String(c.seq).padStart(6, "0")}`;
}

function buildItems(
  raw: CreateOrderInput["items"],
  catalog: Product[]
): { items: PublicOrderItem[]; estimatedTotal: number; hasWeightItems: boolean } {
  if (!Array.isArray(raw) || !raw.length) {
    throw new OrderError("سبد خرید خالی است");
  }
  if (raw.length > MAX_ITEMS) {
    throw new OrderError("تعداد اقلام سبد بیش از حد مجاز است");
  }

  const seen = new Set<string>();
  const items: PublicOrderItem[] = [];

  for (const row of raw) {
    const id = String(row?.id || "");
    if (!id || seen.has(id)) throw new OrderError("سبد خرید نامعتبر است");
    seen.add(id);

    /* id یا شناسهٔ محصول ساده است، یا `محصول~گونه` برای محصول گونه‌دار */
    const { productId, variantId } = splitKey(id);
    const base = catalog.find((p) => p.id === productId);
    if (!base) throw new OrderError("یکی از محصولات دیگر موجود نیست");
    let product = base;
    if (hasVariants(base)) {
      if (!variantId) throw new OrderError(`برای «${base.name}» یک گونه (مثلا اندازه) انتخاب کنید`);
      const v = base.variants!.find((x) => x.id === variantId);
      if (!v) throw new OrderError(`گونهٔ انتخاب‌شدهٔ «${base.name}» دیگر وجود ندارد؛ سبد را به‌روز کنید`);
      product = lineProduct(base, v);
    } else if (variantId) {
      throw new OrderError(`«${base.name}» دیگر گونه ندارد؛ سبد را به‌روز کنید`);
    }
    if (!product.available) throw new OrderError(`«${product.name}» ناموجود است`);
    if (product.price === null) throw new OrderError(`قیمت «${product.name}» نیاز به استعلام دارد`);

    const qty = Number(row.qty);
    if (!Number.isFinite(qty)) throw new OrderError("مقدار سفارش نامعتبر است");

    let nextQty = qty;
    if (product.sale === "w") {
      nextQty = Math.round(qty * 1000) / 1000;
      if (nextQty < MIN_WEIGHT || nextQty > 50) {
        throw new OrderError(`وزن «${product.name}» نامعتبر است`);
      }
    } else {
      if (!Number.isInteger(qty) || qty < 1 || qty > 50) {
        throw new OrderError(`تعداد «${product.name}» نامعتبر است`);
      }
    }

    const lineTotal = Math.round(product.price * nextQty);
    items.push({
      productId: base.id,
      ...(product.variantLabel ? { variantId: variantId!, variantLabel: product.variantLabel } : {}),
      name: product.name,
      sale: product.sale,
      qty: nextQty,
      unitPrice: product.price,
      lineTotal,
    });
  }

  const estimatedTotal = items.reduce((s, it) => s + it.lineTotal, 0);
  const hasWeightItems = items.some((it) => it.sale === "w");
  return { items, estimatedTotal, hasWeightItems };
}

export async function createOrder(
  input: CreateOrderInput,
  sessionUser?: { id: string; phone: string } | null
) {
  const name = String(input.name || "").trim().slice(0, 80);
  const address = String(input.address || "").trim().slice(0, 400);
  const notes = String(input.notes || "").trim().slice(0, MAX_NOTES);
  const phone = normalizePhone(input.phone || "");

  if (!name || !address || !phone) {
    throw new OrderError("لطفا نام، موبایل و آدرس را کامل کنید");
  }
  if (await isPhoneBlocked(phone)) {
    throw new OrderError("امکان ثبت سفارش برای این شماره وجود ندارد", 403);
  }

  const settings = await getStoreSettings();
  if (settings.features.maintenance) {
    throw new OrderError("فروشگاه موقتاً در حال تعمیر و نگهداری است");
  }
  if (!isEnabledDay(settings, input.day)) throw new OrderError("روز تحویل نامعتبر است");
  if (!isEnabledSlot(settings, input.slot)) throw new OrderError("بازه زمانی نامعتبر است");
  if (!isPayMethod(input.pay)) throw new OrderError("روش پرداخت نامعتبر است");
  if (input.pay === "online" && !sessionUser) {
    throw new OrderError("برای پرداخت آنلاین ابتدا وارد حساب شوید", 401);
  }
  if (input.pay === "online" && !settings.features.onlinePay) {
    throw new OrderError("پرداخت آنلاین فعلا فعال نیست");
  }
  const useWallet = input.pay === "wallet" || Boolean(input.useWallet);
  if (useWallet) {
    if (!sessionUser) throw new OrderError("برای پرداخت با کیف پول ابتدا وارد حساب شوید", 401);
    if (!settings.wallet.enabled) throw new OrderError("کیف پول فعلا غیرفعال است");
  }

  const { products } = await getLiveCatalog();
  const { items, estimatedTotal, hasWeightItems } = buildItems(input.items, products);
  if (estimatedTotal < settings.brand.minOrder) {
    throw new OrderError(`حداقل مبلغ سفارش ${settings.brand.minOrder.toLocaleString("fa-IR")} تومان است`);
  }

  await dbConnect();

  let coupon: OrderCoupon | null = null;
  const couponCode = String(input.couponCode || "").trim();
  if (couponCode) {
    try {
      coupon = await validateCouponForOrder(couponCode, { phone, userId: sessionUser?.id || null });
    } catch (err) {
      if (err instanceof CouponError) throw new OrderError(err.message, err.status);
      throw err;
    }
  }

  const since = new Date(Date.now() - 60 * 60 * 1000);
  const recent = await Order.countDocuments({ "customer.phone": phone, createdAt: { $gte: since } });
  if (recent >= MAX_ORDERS_PER_HOUR) {
    throw new OrderError("تعداد سفارش‌های این شماره در یک ساعت گذشته زیاد است. کمی بعد تلاش کنید.", 429);
  }

  /* سهم کیف پول: تا سقف مبلغ قابل پرداخت. اگر کل مبلغ را بپوشاند سفارش
     همین حالا «پرداخت‌شده» با روش کیف پول ثبت می‌شود. */
  const payable = orderPayable({ estimatedTotal, finalTotal: null, coupon });
  let walletUsed = 0;
  let payMethod = input.pay;
  if (useWallet && sessionUser) {
    walletUsed = walletShare(payable, await getBalance(sessionUser.id));
    if (walletUsed >= payable && payable > 0) payMethod = "wallet";
    else if (input.pay === "wallet") {
      throw new OrderError("موجودی کیف پول برای کل سفارش کافی نیست؛ یک روش پرداخت دیگر هم انتخاب کنید");
    }
  }

  const order = await Order.create({
    orderNo: await nextOrderNo(),
    viewToken: randomBytes(16).toString("hex"),
    userId: sessionUser?.id || null,
    customer: { name, phone, address },
    items,
    notes,
    day: input.day,
    slot: input.slot,
    paymentMethod: payMethod,
    paymentStatus: payMethod === "wallet" ? "paid" : "unpaid",
    walletUsed,
    status: "pending",
    estimatedTotal,
    finalTotal: null,
    deliveryFee: null,
    hasWeightItems,
    coupon,
  });

  if (coupon) {
    try {
      await recordCouponRedemption({ code: coupon.code, phone, orderNo: order.orderNo });
    } catch (err) {
      await Order.deleteOne({ _id: order._id });
      if (err instanceof CouponError) throw new OrderError(err.message, err.status);
      throw err;
    }
  }

  if (walletUsed > 0 && sessionUser) {
    try {
      await debitWallet({
        userId: sessionUser.id,
        amount: walletUsed,
        type: "order",
        orderNo: order.orderNo,
        note: `پرداخت سفارش ${order.orderNo}`,
        dedupe: `order:${order.orderNo}`,
        sms: false,
      });
    } catch (err) {
      // موجودی در همین فاصله خرج شده (مثلا سفارش هم‌زمان از دستگاه دیگر) → سفارش ثبت نشود
      await Order.deleteOne({ _id: order._id });
      if (coupon) await releaseCouponForOrder(order.orderNo);
      if (err instanceof WalletError) throw new OrderError(err.message, err.status);
      throw err;
    }
  }

  if (sessionUser) {
    await User.findByIdAndUpdate(sessionUser.id, { $set: { name, address } });
  }

  const publicOrder = toPublicOrder(order, { token: true });
  notifyOrderSms(publicOrder);
  return publicOrder;
}

/* سفارش‌های سالاد در همین مجموعه‌اند ولی items خالی دارند و شکلشان با
   سفارش فروشگاه فرق می‌کند، پس از این فهرست‌ها کنار گذاشته می‌شوند؛
   تب «سالاد بار» در پنل با listSaladOrders آن‌ها را می‌خواند. */
const SHOP_ONLY = { kind: { $ne: "salad" } } as const;

export async function listAllOrders(limit = 200) {
  await dbConnect();
  const docs = await Order.find(SHOP_ONLY).sort({ createdAt: -1 }).limit(limit);
  return docs.map((d) => toPublicOrder(d));
}

export async function listOrdersForUser(user: { id: string; phone: string }) {
  await dbConnect();
  await Order.updateMany(
    { "customer.phone": user.phone, $or: [{ userId: null }, { userId: { $exists: false } }] },
    { $set: { userId: user.id } }
  );

  const docs = await Order.find({
    ...SHOP_ONLY,
    $or: [{ userId: user.id }, { "customer.phone": user.phone }],
  })
    .sort({ createdAt: -1 })
    .limit(50);

  return docs.map((d) => toPublicOrder(d));
}

export function canViewOrder(
  doc: OrderDoc,
  opts: { user?: { id: string; phone: string } | null; token?: string | null }
) {
  if (opts.user?.id && String(doc.userId || "") === opts.user.id) return true;
  if (opts.user?.phone && doc.customer.phone === opts.user.phone) return true;
  if (opts.token && opts.token === doc.viewToken) return true;
  return false;
}

export async function findOrderByNo(orderNo: string) {
  await dbConnect();
  return Order.findOne({ orderNo });
}

export async function findOrderByAuthority(authority: string) {
  await dbConnect();
  const value = String(authority || "").trim();
  if (!value) return null;
  return Order.findOne({ zarinpalAuthority: value });
}

/** درگاه فعال برای پرداخت آنلاین: آقای پرداخت اگر تنظیم شده، وگرنه زرین‌پال */
export function activeGateway(): "aqayepardakht" | "zarinpal" | null {
  if (isAqayepardakhtConfigured()) return "aqayepardakht";
  if (isZarinpalConfigured()) return "zarinpal";
  return null;
}

function assertZarinpalReady() {
  if (!activeGateway()) {
    throw new OrderError("درگاه پرداخت روی سرور تنظیم نشده است", 503);
  }
}

/** شروع پرداخت سفارش تازه ناموفق بود ولی سفارش ثبت شده — کلاینت باید به آن برود، نه سفارش دوم بسازد */
export class PaymentStartError extends OrderError {
  order: PublicOrder;
  constructor(message: string, status: number, order: PublicOrder) {
    super(message, status);
    this.order = order;
  }
}

type OrderDocument = NonNullable<Awaited<ReturnType<typeof findOrderByNo>>>;

/** سفارشی که یکی از تلاش‌های پرداختش (نه فقط آخری) این transid را دارد */
export async function findOrderByGatewayTransId(transid: string) {
  await dbConnect();
  const value = String(transid || "").trim();
  if (!value) return null;
  return Order.findOne({ $or: [{ "payAttempts.transid": value }, { gatewayTransId: value }] });
}

function currentDue(doc: OrderDoc) {
  return orderDue({ estimatedTotal: doc.estimatedTotal, finalTotal: doc.finalTotal, coupon: couponFromDoc(doc), walletUsed: doc.walletUsed });
}

function latestAttempt(doc: OrderDoc): PayAttemptDoc | null {
  const list = doc.payAttempts || [];
  if (list.length) return list[list.length - 1];
  return null;
}

/**
 * تلاش پرداخت مربوط به یک transid. سفارش‌های قدیمی (پیش از payAttempts) فقط
 * gatewayTransId دارند؛ برایشان یک ردیف با مبلغ فعلی ساخته و ذخیره می‌شود تا
 * به‌روزرسانی‌های اتمیک بعدی روی آرایه کار کنند.
 */
async function ensureAttempt(doc: OrderDocument, transid: string): Promise<PayAttemptDoc | null> {
  const found = (doc.payAttempts || []).find((a) => a.transid === transid);
  if (found) return found;
  if (doc.gateway !== "aqayepardakht" || doc.gatewayTransId !== transid) return null;
  const legacy: PayAttemptDoc = {
    transid,
    amount: currentDue(doc),
    sandbox: isAqayepardakhtSandbox(),
    status: "pending",
    trackingNumber: "",
    error: "",
    createdAt: doc.updatedAt || new Date(),
  };
  await Order.updateOne({ _id: doc._id, "payAttempts.transid": { $ne: transid } }, { $push: { payAttempts: legacy } });
  return legacy;
}

type SettleResult = { order: PublicOrder; paid: boolean; pending: boolean };

async function reload(doc: OrderDocument) {
  return (await Order.findById(doc._id)) || doc;
}

/**
 * تنها جایی که سفارش با آقای پرداخت «پرداخت‌شده» می‌شود. چند بار صدا زدن
 * (رفرش صفحهٔ بازگشت، دو بازگشت هم‌زمان، بررسی دوبارهٔ دستی) امن است:
 *  - وضعیت فقط با به‌روزرسانی شرطی/اتمیک عوض می‌شود؛ هیچ‌وقت «پرداخت‌شده» برنمی‌گردد.
 *  - خطای ارتباطی هنگام تایید، سفارش را «ناموفق» نمی‌کند (شاید پول رسیده باشد).
 *  - اگر تلاش دیگری قبلا سفارش را پرداخت کرده، این پرداخت تکراری به کیف پول برمی‌گردد.
 */
async function settleAqpAttempt(
  doc: OrderDocument,
  attempt: PayAttemptDoc,
  opts: { callbackStatus?: string; trackingNumber?: string; force?: boolean; source: string; notify?: boolean }
): Promise<SettleResult> {
  const notify = opts.notify !== false;
  const transid = attempt.transid;
  const log = { kind: "order", orderNo: doc.orderNo, transid, amount: attempt.amount, sandbox: attempt.sandbox, source: opts.source };

  if (attempt.status === "paid") {
    paymentLog("info", "verify.duplicate", log);
    return { order: toPublicOrder(doc, { token: true }), paid: doc.paymentStatus === "paid", pending: false };
  }

  const markFailed = async (error: string, code?: number) => {
    await Order.updateOne(
      { _id: doc._id },
      { $set: { "payAttempts.$[a].status": "failed", "payAttempts.$[a].error": error.slice(0, 200) } },
      { arrayFilters: [{ "a.transid": transid, "a.status": { $ne: "paid" } }] }
    );
    // فقط اگر همین آخرین تلاش است و سفارش هنوز پرداخت نشده؛ «پرداخت‌شده» هرگز بازنویسی نمی‌شود
    const res = await Order.updateOne(
      { _id: doc._id, paymentStatus: "unpaid", gatewayTransId: transid },
      { $set: { paymentStatus: "failed" } }
    );
    // (فیلتر انتخابی است، پس matchedCount یعنی همین درخواست وضعیت را عوض کرد)
    paymentLog("info", "verify.failed", { ...log, code, message: error });
    const fresh = await reload(doc);
    const order = toPublicOrder(fresh, { token: true });
    if (res.matchedCount && notify) notifyPaymentSms(order, false);
    return { order, paid: fresh.paymentStatus === "paid", pending: false };
  };

  if (!opts.force && opts.callbackStatus !== "1") {
    return markFailed("پرداخت توسط کاربر انجام نشد یا لغو شد", Number(opts.callbackStatus) || 0);
  }

  try {
    await aqayepardakhtVerify({ amountToman: attempt.amount, transid, sandbox: attempt.sandbox });
  } catch (err) {
    if (!(err instanceof AqayepardakhtError)) throw err;
    if (err.transient) {
      await Order.updateOne(
        { _id: doc._id },
        { $set: { "payAttempts.$[a].error": err.message.slice(0, 200) } },
        { arrayFilters: [{ "a.transid": transid, "a.status": "pending" }] }
      );
      paymentLog("warn", "verify.transient", { ...log, message: err.message });
      const fresh = await reload(doc);
      return { order: toPublicOrder(fresh, { token: true }), paid: fresh.paymentStatus === "paid", pending: fresh.paymentStatus !== "paid" };
    }
    return markFailed(err.message, err.code);
  }

  const trackingNumber = String(opts.trackingNumber || "").slice(0, 64);
  const updated = await Order.findOneAndUpdate(
    { _id: doc._id, paymentStatus: { $ne: "paid" } },
    {
      $set: {
        paymentStatus: "paid",
        payRef: trackingNumber,
        payVerifiedAt: new Date(),
        gateway: "aqayepardakht",
        "payAttempts.$[a].status": "paid",
        "payAttempts.$[a].trackingNumber": trackingNumber,
        "payAttempts.$[a].error": "",
      },
    },
    { returnDocument: "after", arrayFilters: [{ "a.transid": transid }] }
  );

  if (updated) {
    paymentLog("info", "verify.paid", log);
    // مشتری وسط پرداخت سفارش را لغو کرده بود: پولی که رسید به کیف پولش برمی‌گردد
    if (updated.status === "cancelled") await refundCancelledOrderToWallet(updated, { includePaid: true });
    const order = toPublicOrder(updated, { token: true });
    notifyPaymentSms(order, true);
    return { order, paid: true, pending: false };
  }

  // سفارش همین حالا «پرداخت‌شده» است: یا بازگشت تکراری همین تلاش، یا پرداخت دوم با تراکنشی دیگر
  // شرط در خود کوئری است (نه arrayFilters): timestamps هر updateOne را «تغییر‌یافته»
  // حساب می‌کند، پس فقط matchedCount نشان می‌دهد کدام درخواست واقعا این تلاش را گرفت.
  const claimed = await Order.updateOne(
    { _id: doc._id, payAttempts: { $elemMatch: { transid, status: { $ne: "paid" } } } },
    { $set: { "payAttempts.$.status": "paid", "payAttempts.$.trackingNumber": trackingNumber } }
  );
  const fresh = await reload(doc);
  if (claimed.matchedCount) {
    const owner = await walletOwnerOf(fresh);
    await creditWallet({
      userId: owner._id,
      amount: attempt.amount,
      type: "refund",
      orderNo: fresh.orderNo,
      ref: trackingNumber,
      note: `برگشت پرداخت تکراری سفارش ${fresh.orderNo}`,
      dedupe: `dup-pay:${transid}`,
    });
    paymentLog("warn", "verify.double_payment_refunded_to_wallet", log);
  } else {
    paymentLog("info", "verify.duplicate", log);
  }
  return { order: toPublicOrder(fresh, { token: true }), paid: true, pending: false };
}

/* سفارش سالاد هم همین مسیر را می‌رود (lib/salad-order-server.ts)، پس export شده */
export async function requestZarinpalForOrder(doc: OrderDocument, appUrl?: string): Promise<{ paymentUrl: string; doc: OrderDocument }> {
  if (doc.paymentMethod !== "online") {
    throw new OrderError("این سفارش پرداخت آنلاین ندارد");
  }
  if (doc.paymentStatus === "paid") {
    throw new OrderError("این سفارش قبلا پرداخت شده است");
  }
  if (doc.status === "cancelled") {
    throw new OrderError("سفارش لغو شده است");
  }

  const due = currentDue(doc);

  if (activeGateway() === "aqayepardakht") {
    /* پیش از تراکنش تازه: شاید تلاش قبلی پرداخت شده ولی بازگشتش به سایت گم
       شده (مرورگر بسته شد). اول از خود درگاه می‌پرسیم تا مشتری دو بار نپردازد. */
    const last = latestAttempt(doc);
    if (last && last.status === "pending") {
      const r = await settleAqpAttempt(doc, last, { force: true, source: "retry", notify: false });
      if (r.paid) return { paymentUrl: "", doc: await reload(doc) };
      if (r.pending) throw new OrderError("وضعیت پرداخت قبلی هنوز از درگاه دریافت نشده؛ چند لحظه بعد دوباره تلاش کنید", 503);
    }

    const created = await aqayepardakhtCreate({
      amountToman: due,
      appUrl: appUrl || process.env.NEXTAUTH_URL || "http://localhost:3000",
      invoiceId: doc.orderNo,
      mobile: doc.customer.phone,
      description: `سفارش ${doc.orderNo} — پرودید`,
    });
    const attempt: PayAttemptDoc = {
      transid: created.transid,
      amount: created.amount,
      sandbox: created.sandbox,
      status: "pending",
      trackingNumber: "",
      error: "",
      createdAt: new Date(),
    };
    const saved = await Order.findOneAndUpdate(
      { _id: doc._id, paymentStatus: { $ne: "paid" } },
      { $set: { gateway: "aqayepardakht", gatewayTransId: created.transid, paymentStatus: "unpaid" }, $push: { payAttempts: attempt } },
      { returnDocument: "after" }
    );
    if (!saved) throw new OrderError("این سفارش قبلا پرداخت شده است");
    paymentLog("info", "create.ok", { kind: "order", orderNo: doc.orderNo, transid: created.transid, amount: created.amount, sandbox: created.sandbox });
    return { paymentUrl: created.paymentUrl, doc: saved };
  }

  const config = getZarinpalConfig(appUrl);
  const { authority } = await zarinpalRequestPayment(
    {
      amountToman: due,
      description: `سفارش ${doc.orderNo} — پرودید`,
      mobile: doc.customer.phone,
      orderId: doc.orderNo,
    },
    config
  );

  doc.zarinpalAuthority = authority;
  doc.gateway = "zarinpal";
  if (doc.paymentStatus === "failed") doc.paymentStatus = "unpaid";
  await doc.save();

  return { paymentUrl: zarinpalStartPayUrl(authority, config), doc };
}

export async function startOnlinePaymentForNewOrder(
  input: CreateOrderInput,
  user: { id: string; phone: string },
  appUrl?: string
) {
  assertZarinpalReady();
  const created = await createOrder({ ...input, pay: "online" }, user);
  // کیف پول کل مبلغ را پوشانده → درگاه لازم نیست
  if (created.paymentMethod === "wallet") return { order: created, paymentUrl: "" };
  const doc = await findOrderByNo(created.orderNo);
  if (!doc) throw new OrderError("سفارش ثبت شد اما برای پرداخت پیدا نشد", 500);
  try {
    const { paymentUrl, doc: saved } = await requestZarinpalForOrder(doc, appUrl);
    return { order: toPublicOrder(saved, { token: true }), paymentUrl };
  } catch (err) {
    if (err instanceof OrderError || err instanceof AqayepardakhtError || err instanceof ZarinpalError) {
      paymentLog("warn", "create.failed", { kind: "order", orderNo: created.orderNo, code: (err as AqayepardakhtError).code, message: err.message });
      throw new PaymentStartError(err.message, err.status, created);
    }
    throw err;
  }
}

export async function startOnlinePaymentForExistingOrder(
  orderNo: string,
  user: { id: string; phone: string },
  appUrl?: string
) {
  assertZarinpalReady();
  const doc = await findOrderByNo(orderNo);
  if (!doc) throw new OrderError("سفارش پیدا نشد", 404);
  if (!canViewOrder(doc, { user })) throw new OrderError("دسترسی به این سفارش ندارید", 403);
  const { paymentUrl, doc: saved } = await requestZarinpalForOrder(doc, appUrl);
  return { order: toPublicOrder(saved, { token: true }), paymentUrl };
}

export async function finalizeZarinpalCallback(authority: string, status: string, appUrl?: string) {
  const doc = await findOrderByAuthority(authority);
  if (!doc) throw new OrderError("سفارش این پرداخت پیدا نشد", 404);

  if (doc.paymentStatus === "paid") {
    return { order: toPublicOrder(doc, { token: true }), paid: true as const };
  }

  if (status !== "OK") {
    doc.paymentStatus = "failed";
    await doc.save();
    const failed = toPublicOrder(doc, { token: true });
    notifyPaymentSms(failed, false);
    return { order: failed, paid: false as const };
  }

  try {
    const verified = await zarinpalVerifyPayment(
      { amountToman: currentDue(doc), authority },
      getZarinpalConfig(appUrl)
    );
    doc.paymentStatus = "paid";
    doc.zarinpalRefId = verified.refId;
    doc.payRef = verified.refId;
    await doc.save();
    const paid = toPublicOrder(doc, { token: true });
    notifyPaymentSms(paid, true);
    return { order: paid, paid: true as const };
  } catch (err) {
    doc.paymentStatus = "failed";
    await doc.save();
    const failed = toPublicOrder(doc, { token: true });
    notifyPaymentSms(failed, false);
    if (err instanceof ZarinpalError || err instanceof OrderError) {
      return { order: failed, paid: false as const };
    }
    throw err;
  }
}

/**
 * بازگشت از آقای پرداخت برای پرداخت یک سفارش. چند بار صدا زدن امن است.
 * پارامترهای بازگشت فقط برای پیدا کردن تراکنش‌اند؛ پرداخت را verify ثابت می‌کند.
 */
export async function finalizeAqayepardakhtOrder(params: {
  transid: string;
  invoiceId?: string;
  status: string;
  trackingNumber?: string;
}): Promise<SettleResult> {
  const invoiceId = String(params.invoiceId || "").trim();
  let transid = String(params.transid || "").trim();
  const doc = transid ? await findOrderByGatewayTransId(transid) : invoiceId ? await findOrderByNo(invoiceId) : null;
  if (!doc) {
    paymentLog("warn", "callback.unknown_transaction", { kind: "order", transid, invoiceId });
    throw new OrderError("سفارش این پرداخت پیدا نشد", 404);
  }
  if (invoiceId && invoiceId !== doc.orderNo) {
    paymentLog("warn", "callback.invoice_mismatch", { kind: "order", orderNo: doc.orderNo, transid, invoiceId });
    throw new OrderError("اطلاعات بازگشت درگاه با سفارش هم‌خوانی ندارد", 400);
  }
  if (!transid) transid = latestAttempt(doc)?.transid || doc.gatewayTransId || "";
  const attempt = transid ? await ensureAttempt(doc, transid) : null;
  if (!attempt) {
    paymentLog("warn", "callback.no_attempt", { kind: "order", orderNo: doc.orderNo, transid });
    throw new OrderError("تراکنشی برای این سفارش ثبت نشده است", 404);
  }
  return settleAqpAttempt(doc, attempt, {
    callbackStatus: params.status,
    trackingNumber: params.trackingNumber,
    source: "callback",
  });
}

/* بررسی دوبارهٔ دستی: از خود درگاه می‌پرسد آخرین تراکنش سفارش پرداخت شده یا نه.
   برای وقتی که بازگشت به سایت قطع شده یا تایید با خطای ارتباطی مانده. */
const recheckAt = new Map<string, number>();
export const RECHECK_COOLDOWN_MS = 10_000;

export async function recheckOrderPayment(
  orderNo: string,
  access: { user?: { id: string; phone: string } | null; token?: string | null; staff?: boolean }
): Promise<SettleResult> {
  const doc = await findOrderByNo(orderNo);
  if (!doc) throw new OrderError("سفارش پیدا نشد", 404);
  if (!access.staff && !canViewOrder(doc, access)) throw new OrderError("دسترسی به این سفارش ندارید", 403);
  if (doc.paymentStatus === "paid") return { order: toPublicOrder(doc, { token: true }), paid: true, pending: false };
  const transid = latestAttempt(doc)?.transid || (doc.gateway === "aqayepardakht" ? doc.gatewayTransId || "" : "");
  const attempt = transid ? await ensureAttempt(doc, transid) : null;
  if (!attempt) throw new OrderError("این سفارش هنوز به درگاه پرداخت نرفته است");
  const last = recheckAt.get(orderNo) || 0;
  if (!access.staff && Date.now() - last < RECHECK_COOLDOWN_MS) {
    throw new OrderError("چند ثانیه بعد دوباره بررسی کنید", 429);
  }
  if (recheckAt.size > 5000) recheckAt.clear(); // حافظه محدود بماند
  recheckAt.set(orderNo, Date.now());
  // تلاشی که قبلا «ناموفق» ثبت شده هم دوباره پرسیده می‌شود؛ پاسخ درگاه ملاک است.
  // (کپی دستی: attempt زیرسند mongoose است و spread فیلدهایش را کپی نمی‌کند)
  const plain: PayAttemptDoc = {
    transid: attempt.transid,
    amount: attempt.amount,
    sandbox: attempt.sandbox,
    status: attempt.status === "paid" ? "paid" : "pending",
    trackingNumber: attempt.trackingNumber,
    error: attempt.error,
    createdAt: attempt.createdAt,
  };
  return settleAqpAttempt(doc, plain, {
    force: true,
    source: access.staff ? "admin_recheck" : "customer_recheck",
  });
}

/* ---------- برگشت وجه به کیف پول ---------- */

async function walletOwnerOf(doc: OrderDoc) {
  if (doc.userId) return { _id: doc.userId };
  return ensureUserByPhone(doc.customer.phone);
}

/**
 * بعد از لغو: سهم کیف پول همیشه برمی‌گردد. مبلغی که آنلاین یا کارت‌به‌کارت
 * پرداخت شده هم به کیف پول برمی‌گردد (مگر includePaid=false). هر بخش کلید
 * یکتای خودش را دارد، پس دو بار صدا زدن پول را دو بار برنمی‌گرداند.
 */
export async function refundCancelledOrderToWallet(
  doc: OrderDoc & { save: () => Promise<unknown> },
  opts: { includePaid: boolean; by?: string }
) {
  if (doc.status !== "cancelled") throw new OrderError("فقط سفارش لغوشده قابل برگشت وجه است");
  const owner = await walletOwnerOf(doc);
  let total = 0;
  if (doc.walletUsed > 0) {
    const r = await creditWallet({
      userId: owner._id,
      amount: doc.walletUsed,
      type: "refund",
      orderNo: doc.orderNo,
      note: `برگشت سهم کیف پول سفارش لغوشده ${doc.orderNo}`,
      by: opts.by || "",
      dedupe: `refund-wallet:${doc.orderNo}`,
    });
    if (!r.duplicate) total += doc.walletUsed;
  }
  const paidOutside =
    doc.paymentStatus === "paid" && doc.paymentMethod !== "wallet"
      ? orderDue({ estimatedTotal: doc.estimatedTotal, finalTotal: doc.finalTotal, coupon: couponFromDoc(doc), walletUsed: doc.walletUsed })
      : 0;
  if (opts.includePaid && paidOutside > 0 && !doc.refundedToWallet) {
    const r = await creditWallet({
      userId: owner._id,
      amount: paidOutside,
      type: "refund",
      orderNo: doc.orderNo,
      note: `برگشت مبلغ پرداخت‌شدهٔ سفارش لغوشده ${doc.orderNo}`,
      by: opts.by || "",
      dedupe: `refund-paid:${doc.orderNo}`,
    });
    doc.refundedToWallet = paidOutside;
    await doc.save();
    if (!r.duplicate) total += paidOutside;
  }
  return total;
}

/**
 * وقتی مبلغ نهایی (وزن واقعی) ثبت می‌شود: اگر سهم کیف پول از مبلغ جدید
 * بیشتر است، مازاد برمی‌گردد. اگر سفارش تمام با کیف پول پرداخت شده و مبلغ
 * بالا رفته، مابه‌التفاوت تا جایی که موجودی هست کسر می‌شود و باقی در محل
 * دریافت می‌شود.
 */
export async function settleWalletAfterTotalChange(doc: OrderDoc & { save: () => Promise<unknown> }, by = "") {
  if (doc.status === "cancelled" || !doc.walletUsed) return;
  const payable = orderPayable({ estimatedTotal: doc.estimatedTotal, finalTotal: doc.finalTotal, coupon: couponFromDoc(doc) });
  const owner = await walletOwnerOf(doc);
  if (doc.walletUsed > payable) {
    const excess = doc.walletUsed - payable;
    await creditWallet({
      userId: owner._id,
      amount: excess,
      type: "refund",
      orderNo: doc.orderNo,
      note: `مازاد مبلغ نهایی سفارش ${doc.orderNo}`,
      by,
      dedupe: `excess:${doc.orderNo}:${doc.walletUsed}:${payable}`,
    });
    doc.walletUsed = payable;
    await doc.save();
    return;
  }
  if (doc.paymentMethod === "wallet" && payable > doc.walletUsed) {
    const diff = payable - doc.walletUsed;
    const take = walletShare(diff, await getBalance(owner._id));
    if (take > 0) {
      try {
        await debitWallet({
          userId: owner._id,
          amount: take,
          type: "order",
          orderNo: doc.orderNo,
          note: `مابه‌التفاوت مبلغ نهایی سفارش ${doc.orderNo}`,
          by,
          dedupe: `diff:${doc.orderNo}:${doc.walletUsed}:${payable}`,
          sms: true,
        });
        doc.walletUsed += take;
      } catch (err) {
        if (!(err instanceof WalletError)) throw err;
      }
    }
    if (doc.walletUsed < payable) doc.paymentStatus = "unpaid";
    await doc.save();
  }
}

/** اعتبار هدیهٔ درصدی بعد از تحویل — یک بار برای هر سفارش */
export async function grantCashback(doc: OrderDoc & { save: () => Promise<unknown> }) {
  if (doc.status !== "delivered" || doc.cashback > 0 || doc.kind === "salad") return 0;
  const settings = await getStoreSettings();
  const w = settings.wallet;
  if (!w.enabled || w.cashbackPercent <= 0) return 0;
  const payable = orderPayable({ estimatedTotal: doc.estimatedTotal, finalTotal: doc.finalTotal, coupon: couponFromDoc(doc) });
  let amount = Math.floor((payable * w.cashbackPercent) / 100);
  if (w.cashbackMax > 0) amount = Math.min(amount, w.cashbackMax);
  if (amount <= 0) return 0;
  const owner = await walletOwnerOf(doc);
  await creditWallet({
    userId: owner._id,
    amount,
    type: "cashback",
    orderNo: doc.orderNo,
    note: `${w.cashbackPercent.toLocaleString("fa-IR")}٪ اعتبار هدیهٔ سفارش ${doc.orderNo}`,
    dedupe: `cashback:${doc.orderNo}`,
  });
  doc.cashback = amount;
  await doc.save();
  return amount;
}

export async function cancelOrder(orderNo: string, user: { id: string; phone: string }) {
  const doc = await findOrderByNo(orderNo);
  if (!doc) throw new OrderError("سفارش پیدا نشد", 404);
  if (!canViewOrder(doc, { user })) throw new OrderError("دسترسی به این سفارش ندارید", 403);
  if (doc.status !== "pending") {
    throw new OrderError("فقط سفارش در انتظار تایید را می‌توان لغو کرد");
  }
  doc.status = "cancelled";
  await doc.save();
  await releaseCouponForOrder(doc.orderNo);
  // مشتری خودش لغو کرده: هرچه پرداخته (کیف پول و آنلاین) به کیف پولش برمی‌گردد
  await refundCancelledOrderToWallet(doc, { includePaid: true });
  const publicOrder = toPublicOrder(doc);
  notifyOrderSms(publicOrder);
  return publicOrder;
}
