/* ---------------------------------------------------------
   تست‌های یکپارچهٔ پرداخت آنلاین (آقای پرداخت v2)

   توابع واقعی سرور (order-server / wallet-server / route بازگشت) روی یک
   MongoDB واقعیِ درون‌حافظه‌ای و یک درگاه ساختگی محلی (tests/helpers/mock-gateway)
   اجرا می‌شوند. هیچ درخواستی به درگاه واقعی نمی‌رود و هیچ پین واقعی‌ای در
   این فایل نیست.

   اجرا:  npm test
   --------------------------------------------------------- */
import { test, before, after, beforeEach, describe } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import { startMockGateway, type MockGateway } from "./helpers/mock-gateway";

const env = process.env as Record<string, string | undefined>;

let mongo: MongoMemoryServer;
let gw: MockGateway;

/* ماژول‌ها بعد از تنظیم env بارگذاری می‌شوند */
let os: typeof import("../lib/order-server");
let ws: typeof import("../lib/wallet-server");
let aqp: typeof import("../lib/aqayepardakht");
let OrderModel: typeof import("../models/Order").Order;
let TopupModel: typeof import("../models/Wallet").WalletTopup;
let TxnModel: typeof import("../models/Wallet").WalletTxn;
let UserModel: typeof import("../models/User").User;
let callbackRoute: typeof import("../app/api/payments/aqayepardakht/callback/route");

const APP = "http://shop.test";
let phoneSeq = 100;
function nextPhone() {
  phoneSeq += 1;
  return `09120000${String(phoneSeq).padStart(3, "0")}`;
}

async function makeUser() {
  const phone = nextPhone();
  const u = await ws.ensureUserByPhone(phone);
  return { id: String(u._id), phone };
}

function orderInput(phone: string) {
  // بندری ۵۰۰ گرمی ۲۱۸٬۰۰۰ تومان × ۲ = ۴۳۶٬۰۰۰ (بالای حداقل سفارش)
  return {
    items: [{ id: "bandari", qty: 2 }],
    name: "مشتری تست",
    phone,
    address: "کاشان، خیابان تست",
    day: "today",
    slot: "12-15",
    pay: "online",
  };
}

function transidFromUrl(url: string) {
  const m = url.match(/\/startpay\/(?:sandbox\/)?([A-Za-z0-9_-]+)$/);
  assert.ok(m, `payment url shape: ${url}`);
  return m[1];
}

async function newOnlineOrder() {
  const user = await makeUser();
  const r = await os.startOnlinePaymentForNewOrder(orderInput(user.phone), user, APP);
  return { user, order: r.order, paymentUrl: r.paymentUrl, transid: transidFromUrl(r.paymentUrl) };
}

async function orderDoc(orderNo: string) {
  const d = await OrderModel.findOne({ orderNo }).lean();
  assert.ok(d);
  return d;
}

function verifyCalls(transid?: string) {
  return gw.calls.filter((c) => c.path === "/api/v2/verify" && (!transid || c.body.transid === transid));
}

/** همان درخواستی که مرورگر بعد از درگاه به سایت می‌فرستد */
async function hitCallback(url: string, method: "GET" | "POST" = "GET") {
  const u = new URL(url);
  const local = new URL(u.pathname + u.search, APP);
  let req: Request;
  if (method === "POST") {
    req = new Request(new URL(u.pathname, APP), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: u.searchParams.toString(),
    });
  } else req = new Request(local, { method: "GET" });
  const res = method === "POST" ? await callbackRoute.POST(req) : await callbackRoute.GET(req);
  return { status: res.status, location: res.headers.get("location") || "" };
}

before(async () => {
  mongo = await MongoMemoryServer.create();
  gw = await startMockGateway();
  env.MONGODB_URI = mongo.getUri("prodid-test");
  env.NEXTAUTH_URL = APP;
  env.AQAYEPARDAKHT_BASE_URL = gw.url;
  env.AQAYEPARDAKHT_SANDBOX = "1";
  env.AQAYEPARDAKHT_TIMEOUT_MS = "400";
  env.PAYMENT_LOG = "0";
  delete env.AQAYEPARDAKHT_PIN;
  delete env.AQAYEPARDAKHT_MERCHANT_ID;
  delete env.ZARINPAL_MERCHANT_ID;
  delete env.IPPANEL_API_KEY;

  os = await import("../lib/order-server");
  ws = await import("../lib/wallet-server");
  aqp = await import("../lib/aqayepardakht");
  OrderModel = (await import("../models/Order")).Order;
  const wallet = await import("../models/Wallet");
  TopupModel = wallet.WalletTopup;
  TxnModel = wallet.WalletTxn;
  UserModel = (await import("../models/User")).User;
  callbackRoute = await import("../app/api/payments/aqayepardakht/callback/route");

  // تنظیمات فروشگاه: پرداخت آنلاین روشن
  const catalog = await import("../lib/catalog-server");
  await catalog.getStoreSettings();
  const { Settings } = await import("../models/Settings");
  await Settings.updateOne({ key: "store" }, { $set: { "features.onlinePay": true } });
  catalog.invalidateStoreCache();
  await OrderModel.syncIndexes();
  await TxnModel.syncIndexes();
});

after(async () => {
  const mongoose = (await import("mongoose")).default;
  await mongoose.disconnect();
  await gw?.close();
  await mongo?.stop();
});

beforeEach(() => {
  gw.createMode = "ok";
  gw.verifyMode = "ok";
  gw.createErrorCode = null;
  env.AQAYEPARDAKHT_SANDBOX = "1";
  delete env.AQAYEPARDAKHT_PIN;
});

/* ================================================================ */

describe("ساخت تراکنش و هدایت به درگاه", () => {
  test("درخواست create طبق مستندات ساخته می‌شود و آدرس startpay درست است", async () => {
    const { order, paymentUrl, transid } = await newOnlineOrder();
    const call = gw.calls.find((c) => c.path === "/api/v2/create" && c.body.invoice_id === order.orderNo);
    assert.ok(call, "create called");
    assert.equal(call.body.pin, "sandbox");
    assert.equal(call.body.amount, 436000);
    assert.equal(call.body.callback, `${APP}/api/payments/aqayepardakht/callback`);
    assert.equal(call.body.callback_method, "GET");
    assert.equal(call.body.mobile, order.customer.phone);
    assert.equal(paymentUrl, `${gw.url}/startpay/sandbox/${transid}`);

    const d = await orderDoc(order.orderNo);
    assert.equal(d.paymentStatus, "unpaid");
    assert.equal(d.gatewayTransId, transid);
    assert.equal(d.payAttempts.length, 1);
    assert.deepEqual(
      { transid: d.payAttempts[0].transid, amount: d.payAttempts[0].amount, sandbox: d.payAttempts[0].sandbox, status: d.payAttempts[0].status },
      { transid, amount: 436000, sandbox: true, status: "pending" }
    );
  });

  test("صفحهٔ پرداخت درگاه برای transid ساخته‌شده باز می‌شود", async () => {
    const { paymentUrl } = await newOnlineOrder();
    const res = await fetch(paymentUrl);
    assert.equal(res.status, 200);
    assert.match(await res.text(), /436000/);
  });

  test("خطای درگاه هنگام ساخت سفارش تازه: سفارش برمی‌گردد تا سفارش دوم ساخته نشود", async () => {
    gw.createErrorCode = -11;
    const user = await makeUser();
    await assert.rejects(
      () => os.startOnlinePaymentForNewOrder(orderInput(user.phone), user, APP),
      (err: unknown) => {
        assert.ok(err instanceof os.PaymentStartError);
        assert.equal(err.message, aqp.FA_ERRORS[-11]);
        assert.ok(err.order.orderNo);
        return true;
      }
    );
    assert.equal(await OrderModel.countDocuments({ "customer.phone": user.phone }), 1);
  });

  test("قطعی درگاه هنگام create خطای موقت است و پیام روشن دارد", async () => {
    gw.createMode = "down";
    const user = await makeUser();
    await assert.rejects(() => os.startOnlinePaymentForNewOrder(orderInput(user.phone), user, APP), /در دسترس نیست|قابل خواندن/);
  });

  test("پرداخت تکراری یک سفارش پرداخت‌شده رد می‌شود", async () => {
    const { user, order, transid } = await newOnlineOrder();
    gw.pay(transid);
    await hitCallback(gw.callbackUrl(transid, "1"));
    await assert.rejects(() => os.startOnlinePaymentForExistingOrder(order.orderNo, user, APP), /قبلا پرداخت شده/);
  });

  test("کاربر دیگر نمی‌تواند برای سفارش کسی پرداخت شروع کند", async () => {
    const { order } = await newOnlineOrder();
    const stranger = await makeUser();
    await assert.rejects(() => os.startOnlinePaymentForExistingOrder(order.orderNo, stranger, APP), /دسترسی/);
  });
});

describe("بازگشت از درگاه و تایید سمت سرور", () => {
  test("پرداخت موفق: verify با مبلغ ذخیره‌شده → پرداخت‌شده با کد رهگیری", async () => {
    const { order, transid } = await newOnlineOrder();
    gw.pay(transid);
    const r = await hitCallback(gw.callbackUrl(transid, "1"));
    assert.equal(r.status, 303);
    const loc = new URL(r.location);
    assert.equal(loc.pathname, "/checkout");
    assert.equal(loc.searchParams.get("done"), "1");
    assert.equal(loc.searchParams.get("paid"), "1");
    assert.equal(loc.searchParams.get("no"), order.orderNo);

    const d = await orderDoc(order.orderNo);
    assert.equal(d.paymentStatus, "paid");
    assert.equal(d.payRef, `TRK${transid}`);
    assert.ok(d.payVerifiedAt);
    assert.equal(d.payAttempts[0].status, "paid");
    const v = verifyCalls(transid);
    assert.equal(v.length, 1);
    assert.equal(v[0].body.amount, 436000);
    assert.equal(v[0].body.pin, "sandbox");
  });

  test("بازگشت با POST (فرم) هم پذیرفته می‌شود", async () => {
    const { order, transid } = await newOnlineOrder();
    gw.pay(transid);
    const r = await hitCallback(gw.callbackUrl(transid, "1"), "POST");
    assert.equal(new URL(r.location).searchParams.get("paid"), "1");
    assert.equal((await orderDoc(order.orderNo)).paymentStatus, "paid");
  });

  test("بازگشت تکراری (رفرش) چیزی را دوباره ثبت نمی‌کند", async () => {
    const { order, transid } = await newOnlineOrder();
    gw.pay(transid);
    await hitCallback(gw.callbackUrl(transid, "1"));
    const again = await hitCallback(gw.callbackUrl(transid, "1"));
    assert.equal(new URL(again.location).searchParams.get("paid"), "1");
    assert.equal(verifyCalls(transid).length, 1, "verify not repeated for an already-paid attempt");
    const d = await orderDoc(order.orderNo);
    assert.equal(d.paymentStatus, "paid");
    assert.equal(await TxnModel.countDocuments({ orderNo: order.orderNo }), 0, "no wallet movement");
  });

  test("ده بازگشت هم‌زمان: فقط یک تغییر وضعیت و بدون جابه‌جایی کیف پول", async () => {
    const { order, transid } = await newOnlineOrder();
    gw.pay(transid);
    const results = await Promise.all(Array.from({ length: 10 }, () => os.finalizeAqayepardakhtOrder({ transid, status: "1", trackingNumber: `TRK${transid}` })));
    assert.ok(results.every((r) => r.paid));
    const d = await orderDoc(order.orderNo);
    assert.equal(d.paymentStatus, "paid");
    assert.equal(d.payAttempts.filter((a) => a.status === "paid").length, 1);
    assert.equal(await TxnModel.countDocuments({ orderNo: order.orderNo }), 0);
  });

  test("بازگشت جعلی status=1 بدون پرداخت: verify رد می‌کند و سفارش پرداخت‌شده نمی‌شود", async () => {
    const { order, transid } = await newOnlineOrder();
    const r = await hitCallback(`${APP}/api/payments/aqayepardakht/callback?transid=${transid}&status=1&tracking_number=FAKE&invoice_id=${order.orderNo}`);
    assert.equal(new URL(r.location).searchParams.get("pay"), "failed");
    const d = await orderDoc(order.orderNo);
    assert.equal(d.paymentStatus, "failed");
    assert.equal(d.payRef, "");
    assert.equal(d.payAttempts[0].status, "failed");
  });

  test("انصراف کاربر (status=0): ناموفق، بدون verify", async () => {
    const { order, transid } = await newOnlineOrder();
    const r = await hitCallback(gw.callbackUrl(transid, "0"));
    assert.equal(new URL(r.location).searchParams.get("pay"), "failed");
    assert.equal((await orderDoc(order.orderNo)).paymentStatus, "failed");
    assert.equal(verifyCalls(transid).length, 0);
  });

  test("پارامترهای خالی یا ناشناخته به صفحهٔ ناموفق می‌روند", async () => {
    const empty = await hitCallback(`${APP}/api/payments/aqayepardakht/callback`);
    assert.equal(new URL(empty.location).searchParams.get("pay"), "failed");
    const unknown = await hitCallback(`${APP}/api/payments/aqayepardakht/callback?transid=NOPE123&status=1`);
    assert.equal(new URL(unknown.location).searchParams.get("pay"), "failed");
    const injected = await hitCallback(`${APP}/api/payments/aqayepardakht/callback?transid[$ne]=x&status=1`);
    assert.equal(new URL(injected.location).searchParams.get("pay"), "failed");
  });

  test("invoice_id ناهمخوان با تراکنش رد می‌شود و وضعیت سفارش تغییر نمی‌کند", async () => {
    const a = await newOnlineOrder();
    const b = await newOnlineOrder();
    gw.pay(a.transid);
    await assert.rejects(
      () => os.finalizeAqayepardakhtOrder({ transid: a.transid, invoiceId: b.order.orderNo, status: "1" }),
      /هم‌خوانی/
    );
    assert.equal((await orderDoc(a.order.orderNo)).paymentStatus, "unpaid");
    assert.equal((await orderDoc(b.order.orderNo)).paymentStatus, "unpaid");
  });

  test("پاک‌سازی پارامترها: مقدار بدشکل خالی می‌شود", () => {
    const p = aqp.parseAqpCallback({
      transid: "abc<script>",
      invoice_id: "PD-1",
      status: "1",
      tracking_number: "12 34",
      cardnumber: "603799******1234",
    });
    assert.deepEqual(p, { transid: "", invoiceId: "PD-1", status: "1", trackingNumber: "", cardNumber: "603799******1234" });
  });

  test("verify فقط با شناسهٔ معتبر صدا زده می‌شود", async () => {
    await assert.rejects(() => aqp.aqayepardakhtVerify({ amountToman: 5000, transid: "" }), /خالی/);
    await assert.rejects(() => aqp.aqayepardakhtVerify({ amountToman: 5000, transid: "../../x" }), /نامعتبر/);
  });

  test("verify تراکنش ناشناخته (−8) و مبلغ ناهمخوان (−10) خطای قطعی است", async () => {
    await assert.rejects(
      () => aqp.aqayepardakhtVerify({ amountToman: 5000, transid: "UNKNOWN1" }),
      (e: unknown) => e instanceof aqp.AqayepardakhtError && e.code === -8 && !e.transient
    );
    const { transid } = await newOnlineOrder();
    gw.pay(transid);
    await assert.rejects(
      () => aqp.aqayepardakhtVerify({ amountToman: 1000, transid }),
      (e: unknown) => e instanceof aqp.AqayepardakhtError && e.code === -10 && !e.transient
    );
  });
});

describe("قطعی شبکه و تایم‌اوت", () => {
  test("درگاه هنگام verify از دسترس خارج است: «در حال بررسی» می‌ماند، ناموفق نمی‌شود؛ بررسی دوباره پرداخت را تایید می‌کند", async () => {
    const { order, transid } = await newOnlineOrder();
    gw.pay(transid);
    gw.verifyMode = "down";
    const r = await hitCallback(gw.callbackUrl(transid, "1"));
    assert.equal(new URL(r.location).searchParams.get("pay"), "pending");
    let d = await orderDoc(order.orderNo);
    assert.equal(d.paymentStatus, "unpaid");
    assert.equal(d.payAttempts[0].status, "pending");
    assert.ok(d.payAttempts[0].error);

    gw.verifyMode = "ok";
    const again = await os.recheckOrderPayment(order.orderNo, { staff: true });
    assert.equal(again.paid, true);
    d = await orderDoc(order.orderNo);
    assert.equal(d.paymentStatus, "paid");
  });

  test("تایم‌اوت verify (درگاه پاسخ نمی‌دهد) خطای موقت است", async () => {
    const { order, transid } = await newOnlineOrder();
    gw.pay(transid);
    gw.verifyMode = "hang";
    const started = Date.now();
    const r = await os.finalizeAqayepardakhtOrder({ transid, status: "1" });
    assert.ok(Date.now() - started < 5000, "bounded by timeout");
    assert.equal(r.pending, true);
    assert.equal(r.paid, false);
    assert.equal((await orderDoc(order.orderNo)).paymentStatus, "unpaid");
  });

  test("قطع اتصال (reset) هنگام verify خطای موقت است", async () => {
    const { transid } = await newOnlineOrder();
    gw.pay(transid);
    gw.verifyMode = "reset";
    const r = await os.finalizeAqayepardakhtOrder({ transid, status: "1" });
    assert.equal(r.pending, true);
  });

  test("بررسی دوبارهٔ مشتری با محدودیت زمانی و فقط برای صاحب سفارش", async () => {
    const { user, order, transid } = await newOnlineOrder();
    const stranger = await makeUser();
    await assert.rejects(() => os.recheckOrderPayment(order.orderNo, { user: stranger }), /دسترسی/);
    const first = await os.recheckOrderPayment(order.orderNo, { user });
    assert.equal(first.paid, false);
    await assert.rejects(() => os.recheckOrderPayment(order.orderNo, { user }), /چند ثانیه/);
    gw.pay(transid);
    const viaToken = await os.recheckOrderPayment(order.orderNo, { staff: true });
    assert.equal(viaToken.paid, true);
  });
});

describe("تلاش دوباره، تراکنش قدیمی و پرداخت دوباره", () => {
  test("بازگشت گم شده: «پرداخت دوباره» اول تراکنش قبلی را از درگاه می‌پرسد و تراکنش تازه نمی‌سازد", async () => {
    const { user, order, transid } = await newOnlineOrder();
    gw.pay(transid); // کاربر پرداخت کرد ولی مرورگر قبل از بازگشت بسته شد
    const createsBefore = gw.calls.filter((c) => c.path === "/api/v2/create").length;
    const r = await os.startOnlinePaymentForExistingOrder(order.orderNo, user, APP);
    assert.equal(r.paymentUrl, "");
    assert.equal(r.order.paymentStatus, "paid");
    assert.equal(gw.calls.filter((c) => c.path === "/api/v2/create").length, createsBefore);
  });

  test("بعد از انصراف، تلاش دوباره تراکنش تازه می‌سازد و تراکنش قبلی نگه داشته می‌شود", async () => {
    const { user, order, transid } = await newOnlineOrder();
    await hitCallback(gw.callbackUrl(transid, "0"));
    const r = await os.startOnlinePaymentForExistingOrder(order.orderNo, user, APP);
    const t2 = transidFromUrl(r.paymentUrl);
    assert.notEqual(t2, transid);
    const d = await orderDoc(order.orderNo);
    assert.equal(d.paymentStatus, "unpaid");
    assert.equal(d.gatewayTransId, t2);
    assert.deepEqual(d.payAttempts.map((a) => [a.transid, a.status]), [
      [transid, "failed"],
      [t2, "pending"],
    ]);
  });

  test("پرداخت دیرهنگام تراکنش قدیمی هنوز به همان سفارش می‌رسد", async () => {
    const { user, order, transid } = await newOnlineOrder();
    await hitCallback(gw.callbackUrl(transid, "0"));
    await os.startOnlinePaymentForExistingOrder(order.orderNo, user, APP); // تلاش دوم، پرداخت نمی‌شود
    gw.pay(transid); // کاربر برگشت و تب قدیمی را پرداخت کرد
    const r = await hitCallback(gw.callbackUrl(transid, "1"));
    assert.equal(new URL(r.location).searchParams.get("paid"), "1");
    assert.equal((await orderDoc(order.orderNo)).paymentStatus, "paid");
  });

  test("دو تراکنش پرداخت‌شده برای یک سفارش: دومی یک بار به کیف پول برمی‌گردد", async () => {
    const { user, order, transid } = await newOnlineOrder();
    await hitCallback(gw.callbackUrl(transid, "0"));
    const r2 = await os.startOnlinePaymentForExistingOrder(order.orderNo, user, APP);
    const t2 = transidFromUrl(r2.paymentUrl);
    gw.pay(transid);
    gw.pay(t2);
    await hitCallback(gw.callbackUrl(t2, "1"));
    await hitCallback(gw.callbackUrl(transid, "1"));
    await hitCallback(gw.callbackUrl(transid, "1")); // تکرار
    await Promise.all([1, 2, 3].map(() => os.finalizeAqayepardakhtOrder({ transid, status: "1" })));
    const d = await orderDoc(order.orderNo);
    assert.equal(d.paymentStatus, "paid");
    const refunds = await TxnModel.find({ orderNo: order.orderNo, type: "refund" }).lean();
    assert.equal(refunds.length, 1);
    assert.equal(refunds[0].amount, 436000);
    assert.equal((await UserModel.findById(user.id).lean())?.walletBalance, 436000);
  });

  test("تغییر مبلغ نهایی بعد از ساخت تراکنش: تایید با مبلغ همان تراکنش انجام می‌شود", async () => {
    const { order, transid } = await newOnlineOrder();
    await OrderModel.updateOne({ orderNo: order.orderNo }, { $set: { finalTotal: 450000 } });
    gw.pay(transid);
    const r = await os.finalizeAqayepardakhtOrder({ transid, status: "1" });
    assert.equal(r.paid, true);
    assert.equal(verifyCalls(transid)[0].body.amount, 436000);
  });

  test("مشتری وسط پرداخت سفارش را لغو کرد: پول رسیده به کیف پولش برمی‌گردد", async () => {
    const { user, order, transid } = await newOnlineOrder();
    await os.cancelOrder(order.orderNo, user);
    gw.pay(transid);
    const r = await os.finalizeAqayepardakhtOrder({ transid, status: "1" });
    assert.equal(r.paid, true);
    const d = await orderDoc(order.orderNo);
    assert.equal(d.status, "cancelled");
    assert.equal(d.refundedToWallet, 436000);
    assert.equal((await UserModel.findById(user.id).lean())?.walletBalance, 436000);
  });

  test("سفارش قدیمی بدون payAttempts (فقط gatewayTransId) هنوز تایید می‌شود", async () => {
    const { order, transid } = await newOnlineOrder();
    await OrderModel.collection.updateOne({ orderNo: order.orderNo }, { $unset: { payAttempts: "" } });
    gw.pay(transid);
    const r = await os.finalizeAqayepardakhtOrder({ transid, status: "1" });
    assert.equal(r.paid, true);
    const d = await orderDoc(order.orderNo);
    assert.equal(d.payAttempts.length, 1);
    assert.equal(d.payAttempts[0].status, "paid");
  });
});

describe("حالت آزمایشی و پین", () => {
  test("تراکنش سندباکس بعد از خاموش شدن سندباکس تایید نمی‌شود", async () => {
    const { order, transid } = await newOnlineOrder();
    gw.pay(transid);
    env.AQAYEPARDAKHT_SANDBOX = "";
    env.AQAYEPARDAKHT_PIN = "TEST-PIN-NOT-REAL";
    const r = await os.finalizeAqayepardakhtOrder({ transid, status: "1" });
    assert.equal(r.paid, false);
    assert.notEqual((await orderDoc(order.orderNo)).paymentStatus, "paid");
    assert.equal(verifyCalls(transid).length, 0, "never sent to the gateway");
  });

  test("در production، AQAYEPARDAKHT_SANDBOX بدون پرچم دوم نادیده گرفته می‌شود", () => {
    const prev = env.NODE_ENV;
    const warn = console.warn;
    console.warn = () => {};
    try {
      env.NODE_ENV = "production";
      env.AQAYEPARDAKHT_SANDBOX = "1";
      assert.equal(aqp.isAqayepardakhtSandbox(), false);
      env.AQAYEPARDAKHT_SANDBOX_ALLOW_PRODUCTION = "1";
      assert.equal(aqp.isAqayepardakhtSandbox(), true);
    } finally {
      env.NODE_ENV = prev;
      delete env.AQAYEPARDAKHT_SANDBOX_ALLOW_PRODUCTION;
      console.warn = warn;
    }
  });

  test("در production آدرس درگاه همیشه رسمی است (override نادیده)", () => {
    const prev = env.NODE_ENV;
    try {
      env.NODE_ENV = "production";
      env.AQAYEPARDAKHT_SANDBOX = "";
      assert.equal(aqp.aqayepardakhtStartPayUrl("abc"), "https://panel.aqayepardakht.ir/startpay/abc");
    } finally {
      env.NODE_ENV = prev;
    }
  });

  test("حالت واقعی: پین از env فرستاده می‌شود و هیچ‌جا در لاگ یا پاسخ دیده نمی‌شود", async () => {
    const PIN = "TEST-PIN-NOT-REAL";
    env.AQAYEPARDAKHT_SANDBOX = "";
    env.AQAYEPARDAKHT_PIN = PIN;
    gw.pins.add(PIN);
    const logs: string[] = [];
    const orig = { log: console.log, info: console.info, warn: console.warn, error: console.error };
    const grab = (...a: unknown[]) => logs.push(a.map(String).join(" "));
    console.log = console.info = console.warn = console.error = grab;
    env.PAYMENT_LOG = "1";
    try {
      const { order, paymentUrl, transid } = await newOnlineOrder();
      assert.equal(paymentUrl, `${gw.url}/startpay/${transid}`);
      assert.equal(gw.calls.find((c) => c.body.invoice_id === order.orderNo)?.body.pin, PIN);
      gw.pay(transid);
      const r = await hitCallback(gw.callbackUrl(transid, "1"));
      assert.ok(!r.location.includes(PIN));
      assert.equal((await orderDoc(order.orderNo)).paymentStatus, "paid");
      assert.ok(!JSON.stringify(r).includes(PIN));
      assert.ok(!JSON.stringify(await OrderModel.findOne({ orderNo: order.orderNo }).lean()).includes(PIN));
    } finally {
      Object.assign(console, orig);
      env.PAYMENT_LOG = "0";
    }
    assert.ok(logs.some((l) => l.includes("[payment] verify.paid")), "payment events are logged");
    assert.ok(!logs.join("\n").includes(PIN), "pin never logged");
    assert.ok(!logs.join("\n").includes("603799"), "card number never logged");
  });
});

describe("شارژ کیف پول", () => {
  async function newTopup(amount = 100_000) {
    const user = await makeUser();
    const r = await ws.startTopup(user, amount, APP);
    const transid = transidFromUrl(r.paymentUrl);
    return { user, invoiceId: r.invoiceId, transid };
  }
  const balance = async (id: string) => (await UserModel.findById(id).lean())?.walletBalance || 0;

  test("شارژ موفق: یک بار واریز، حتی با بازگشت‌های تکراری و هم‌زمان", async () => {
    const { user, invoiceId, transid } = await newTopup();
    const call = gw.calls.find((c) => c.path === "/api/v2/create" && c.body.invoice_id === invoiceId);
    assert.equal(call?.body.amount, 100000);
    gw.pay(transid);
    const r = await hitCallback(gw.callbackUrl(transid, "1"));
    const loc = new URL(r.location);
    assert.equal(loc.pathname, "/account");
    assert.equal(loc.searchParams.get("wallet"), "ok");
    await hitCallback(gw.callbackUrl(transid, "1"));
    await Promise.all(Array.from({ length: 8 }, () => ws.finalizeTopup({ transid, invoiceId, status: "1" })));
    assert.equal(await balance(user.id), 100000);
    assert.equal(await TxnModel.countDocuments({ userId: user.id, type: "topup" }), 1);
    const t = await TopupModel.findOne({ invoiceId }).lean();
    assert.equal(t?.status, "paid");
    assert.equal(t?.sandbox, true);
  });

  test("انصراف یا بازگشت جعلی: موجودی تغییر نمی‌کند", async () => {
    const a = await newTopup();
    const cancel = await hitCallback(gw.callbackUrl(a.transid, "0"));
    assert.equal(new URL(cancel.location).searchParams.get("wallet"), "failed");
    const b = await newTopup();
    const forged = await hitCallback(`${APP}/api/payments/aqayepardakht/callback?transid=${b.transid}&status=1&invoice_id=${b.invoiceId}`);
    assert.equal(new URL(forged.location).searchParams.get("wallet"), "failed");
    assert.equal(await balance(a.user.id), 0);
    assert.equal(await balance(b.user.id), 0);
  });

  test("قطعی درگاه هنگام verify: شارژ «در حال بررسی» می‌ماند و بعدا با بررسی دوباره کامل می‌شود", async () => {
    const { user, invoiceId, transid } = await newTopup();
    gw.pay(transid);
    gw.verifyMode = "down";
    const r = await hitCallback(gw.callbackUrl(transid, "1"));
    assert.equal(new URL(r.location).searchParams.get("wallet"), "pending");
    assert.equal((await TopupModel.findOne({ invoiceId }).lean())?.status, "pending");
    assert.equal(await balance(user.id), 0);
    gw.verifyMode = "ok";
    const again = await ws.finalizeTopup({ transid, status: "1", force: true });
    assert.equal(again.paid, true);
    assert.equal(await balance(user.id), 100000);
  });

  test("ردیف گیرکرده در «verifying» بعد از مهلت دوباره قابل تایید است", async () => {
    const { user, invoiceId, transid } = await newTopup();
    gw.pay(transid);
    await TopupModel.collection.updateOne(
      { invoiceId },
      { $set: { status: "verifying", updatedAt: new Date(Date.now() - ws.STALE_VERIFYING_MS - 1000) } }
    );
    const r = await ws.finalizeTopup({ transid, status: "1", force: true });
    assert.equal(r.paid, true);
    assert.equal(await balance(user.id), 100000);
  });

  test("invoice_id ناهمخوان با transid رد می‌شود", async () => {
    const a = await newTopup();
    const b = await newTopup();
    gw.pay(a.transid);
    await assert.rejects(() => ws.finalizeTopup({ transid: a.transid, invoiceId: b.invoiceId, status: "1" }), /هم‌خوانی/);
    assert.equal(await balance(a.user.id), 0);
  });

  test("مبلغ زیر حداقل یا بالاتر از سقف کیف پول پیش از رفتن به درگاه رد می‌شود", async () => {
    const user = await makeUser();
    const createsBefore = gw.calls.filter((c) => c.path === "/api/v2/create").length;
    await assert.rejects(() => ws.startTopup(user, 10, APP), /کمترین/);
    await assert.rejects(() => ws.startTopup(user, 999_000_000, APP), /حداکثر|سقف/);
    assert.equal(gw.calls.filter((c) => c.path === "/api/v2/create").length, createsBefore);
  });
});
