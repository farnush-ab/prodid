/* ---------------------------------------------------------
   تست‌های پرداخت سفارش پروفیت

   همان مسیر واقعی سرور (salad-order-server → order-server → درگاه) روی
   MongoDB درون‌حافظه‌ای و درگاه ساختگی (tests/helpers/mock-gateway).
   هیچ درخواستی به درگاه واقعی نمی‌رود.

   اجرا:  npm test
   --------------------------------------------------------- */
import { test, before, after, beforeEach, describe } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import { startMockGateway, type MockGateway } from "./helpers/mock-gateway";

const env = process.env as Record<string, string | undefined>;

let mongo: MongoMemoryServer;
let gw: MockGateway;

let so: typeof import("../lib/salad-order-server");
let os: typeof import("../lib/order-server");
let ws: typeof import("../lib/wallet-server");
let salad: typeof import("../lib/salad");
let OrderModel: typeof import("../models/Order").Order;
let TxnModel: typeof import("../models/Wallet").WalletTxn;
let callbackRoute: typeof import("../app/api/payments/aqayepardakht/callback/route");
let setOnlinePay: (on: boolean) => Promise<void>;

const APP = "http://shop.test";
let phoneSeq = 500;
function nextPhone() {
  phoneSeq += 1;
  return `09130000${String(phoneSeq).padStart(3, "0")}`;
}
async function makeUser() {
  const phone = nextPhone();
  const u = await ws.ensureUserByPhone(phone);
  return { id: String(u._id), phone };
}

/* دو سالاد متوسط؛ قیمت را خود سرور از کاتالوگ حساب می‌کند */
const SALADS: { size: string; items: Record<string, number>; sauces: string[]; name: string }[] = [
  { size: "m", items: { "kahoo-pich": 2, morgh: 2, goje: 1 }, sauces: ["caesar"], name: "سالاد ۱" },
  { size: "m", items: { "kahoo-rasmi": 1, khiar: 1, feta: 1 }, sauces: [], name: "سالاد ۲" },
];
function expectedTotal(way: "pickup" | "delivery") {
  const idx = salad.indexSalad(salad.SEED_SALAD_CATALOG);
  const sub = SALADS.reduce((a, s) => a + salad.saladCalc(s.items, s.sauces, s.size, idx).price, 0);
  return sub + (way === "delivery" ? salad.SALAD_DELIVERY_FEE : 0);
}
function input(phone: string, over: Record<string, unknown> = {}) {
  return { salads: SALADS, way: "pickup", slot: "20", name: "مشتری سالاد", phone, pay: "online", ...over };
}
function transidFromUrl(url: string) {
  const m = url.match(/\/startpay\/(?:sandbox\/)?([A-Za-z0-9_-]+)$/);
  assert.ok(m, `payment url shape: ${url}`);
  return m[1];
}
async function hitCallback(url: string) {
  const u = new URL(url);
  const res = await callbackRoute.GET(new Request(new URL(u.pathname + u.search, APP), { method: "GET" }));
  return { status: res.status, location: res.headers.get("location") || "" };
}
async function doc(orderNo: string) {
  const d = await OrderModel.findOne({ orderNo }).lean();
  assert.ok(d);
  return d;
}

before(async () => {
  mongo = await MongoMemoryServer.create();
  gw = await startMockGateway();
  env.MONGODB_URI = mongo.getUri("prodid-salad-test");
  env.NEXTAUTH_URL = APP;
  env.AQAYEPARDAKHT_BASE_URL = gw.url;
  env.AQAYEPARDAKHT_SANDBOX = "1";
  env.AQAYEPARDAKHT_TIMEOUT_MS = "400";
  env.PAYMENT_LOG = "0";
  delete env.AQAYEPARDAKHT_PIN;
  delete env.AQAYEPARDAKHT_MERCHANT_ID;
  delete env.ZARINPAL_MERCHANT_ID;
  delete env.IPPANEL_API_KEY;

  so = await import("../lib/salad-order-server");
  os = await import("../lib/order-server");
  ws = await import("../lib/wallet-server");
  salad = await import("../lib/salad");
  OrderModel = (await import("../models/Order")).Order;
  TxnModel = (await import("../models/Wallet")).WalletTxn;
  callbackRoute = await import("../app/api/payments/aqayepardakht/callback/route");

  const catalog = await import("../lib/catalog-server");
  const { Settings } = await import("../models/Settings");
  await catalog.getStoreSettings();
  setOnlinePay = async (on: boolean) => {
    await Settings.updateOne({ key: "store" }, { $set: { "features.onlinePay": on } });
    catalog.invalidateStoreCache();
  };
  await setOnlinePay(true);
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
});

/* ================================================================ */

describe("پرداخت آنلاین سالاد", () => {
  test("ثبت سفارش با پرداخت آنلاین مستقیم تراکنش درگاه می‌سازد؛ مبلغ از کاتالوگ سرور", async () => {
    const user = await makeUser();
    const r = await so.placeSaladOrder(input(user.phone), user, APP);
    assert.ok(r.paymentUrl, "payment url returned");
    const transid = transidFromUrl(r.paymentUrl);
    const total = expectedTotal("pickup");
    assert.equal(r.order.total, total);
    assert.equal(r.order.paymentMethod, "online");
    assert.equal(r.order.paymentStatus, "unpaid");
    assert.equal(r.order.due, total);

    const call = gw.calls.find((c) => c.path === "/api/v2/create" && c.body.invoice_id === r.order.orderNo);
    assert.ok(call, "create called with the salad order number");
    assert.equal(call.body.amount, total);
    assert.equal(call.body.mobile, user.phone);

    const d = await doc(r.order.orderNo);
    assert.equal(d.kind, "salad");
    assert.equal(d.payAttempts.length, 1);
    assert.equal(d.payAttempts[0].transid, transid);
    assert.equal(d.payAttempts[0].amount, total);
  });

  test("قیمت ارسالی از مرورگر نادیده گرفته می‌شود", async () => {
    const user = await makeUser();
    const tampered = SALADS.map((s) => ({ ...s, price: 1 }));
    const r = await so.placeSaladOrder(input(user.phone, { salads: tampered }), user, APP);
    assert.equal(r.order.total, expectedTotal("pickup"));
  });

  test("پرداخت موفق: بازگشت به صفحهٔ پروفیت با نتیجه، سفارش پرداخت‌شده با کد رهگیری", async () => {
    const user = await makeUser();
    const r = await so.placeSaladOrder(input(user.phone), user, APP);
    const transid = transidFromUrl(r.paymentUrl);
    gw.pay(transid);
    const cb = await hitCallback(gw.callbackUrl(transid, "1"));
    assert.equal(cb.status, 303);
    const loc = new URL(cb.location);
    assert.equal(loc.pathname, "/salad-bar");
    assert.equal(loc.searchParams.get("order"), r.order.orderNo);
    assert.equal(loc.searchParams.get("pay"), "ok");
    assert.equal(loc.searchParams.get("t"), r.order.viewToken);

    const d = await doc(r.order.orderNo);
    assert.equal(d.paymentStatus, "paid");
    assert.ok(d.payRef, "tracking number stored");

    const viewed = await so.getSaladOrderForViewer(r.order.orderNo, { token: r.order.viewToken });
    assert.equal(viewed.paymentStatus, "paid");
    assert.equal(viewed.due, 0);
    assert.equal(viewed.payCheckable, undefined);
  });

  test("انصراف در درگاه: بازگشت با pay=failed، و «پرداخت دوباره» تراکنش تازه می‌سازد و موفق می‌شود", async () => {
    const user = await makeUser();
    const r = await so.placeSaladOrder(input(user.phone), user, APP);
    const t1 = transidFromUrl(r.paymentUrl);
    const cb = await hitCallback(gw.callbackUrl(t1, "0"));
    assert.equal(new URL(cb.location).searchParams.get("pay"), "failed");
    assert.equal((await doc(r.order.orderNo)).paymentStatus, "failed");

    const again = await so.retrySaladPayment(r.order.orderNo, user, APP);
    const t2 = transidFromUrl(again.paymentUrl);
    assert.notEqual(t2, t1);
    gw.pay(t2);
    const cb2 = await hitCallback(gw.callbackUrl(t2, "1"));
    assert.equal(new URL(cb2.location).searchParams.get("pay"), "ok");
    const d = await doc(r.order.orderNo);
    assert.equal(d.paymentStatus, "paid");
    assert.equal(d.payAttempts.length, 2);
  });

  test("درگاه هنگام verify قطع است: «در حال بررسی» و بعد بررسی دوباره تاییدش می‌کند", async () => {
    const user = await makeUser();
    const r = await so.placeSaladOrder(input(user.phone), user, APP);
    const transid = transidFromUrl(r.paymentUrl);
    gw.pay(transid);
    gw.verifyMode = "down";
    const cb = await hitCallback(gw.callbackUrl(transid, "1"));
    assert.equal(new URL(cb.location).searchParams.get("pay"), "pending");
    const pending = await so.getSaladOrderForViewer(r.order.orderNo, { token: r.order.viewToken });
    assert.equal(pending.paymentStatus, "unpaid");
    assert.equal(pending.payCheckable, true);

    gw.verifyMode = "ok";
    const rc = await os.recheckOrderPayment(r.order.orderNo, { user });
    assert.equal(rc.paid, true);
    assert.equal((await doc(r.order.orderNo)).paymentStatus, "paid");
  });

  test("خطای درگاه بعد از ثبت: سفارش برمی‌گردد و سفارش دوم ساخته نمی‌شود", async () => {
    gw.createErrorCode = -11;
    const user = await makeUser();
    await assert.rejects(
      () => so.placeSaladOrder(input(user.phone), user, APP),
      (err: unknown) => {
        assert.ok(err instanceof so.SaladPaymentStartError);
        assert.ok(err.order.orderNo.startsWith("S"));
        return true;
      }
    );
    assert.equal(await OrderModel.countDocuments({ "customer.phone": user.phone }), 1);
  });

  test("پرداخت آنلاین بدون ورود یا وقتی پرداخت آنلاین خاموش است رد می‌شود", async () => {
    const phone = nextPhone();
    await assert.rejects(() => so.placeSaladOrder(input(phone), null, APP), (e: unknown) => (e as { status: number }).status === 401);
    const user = await makeUser();
    await setOnlinePay(false);
    try {
      await assert.rejects(() => so.placeSaladOrder(input(user.phone), user, APP), /فعال نیست/);
    } finally {
      await setOnlinePay(true);
    }
  });

  test("کاربر دیگر سفارش را نمی‌بیند و نمی‌تواند برایش پرداخت شروع کند", async () => {
    const owner = await makeUser();
    const other = await makeUser();
    const r = await so.placeSaladOrder(input(owner.phone), owner, APP);
    await assert.rejects(() => so.getSaladOrderForViewer(r.order.orderNo, { user: other, token: "wrong" }), /دسترسی/);
    await assert.rejects(() => so.retrySaladPayment(r.order.orderNo, other, APP), /دسترسی/);
  });
});

describe("پرداخت حضوری و کیف پول", () => {
  test("پرداخت در شعبه: بدون درگاه، پرداخت‌نشده تا مدیر «دریافت شد» بزند", async () => {
    const phone = nextPhone();
    const before = gw.calls.length;
    const r = await so.placeSaladOrder(input(phone, { pay: "cod" }), null, APP);
    assert.equal(r.paymentUrl, "");
    assert.equal(r.order.paymentMethod, "cod");
    assert.equal(r.order.paymentStatus, "unpaid");
    assert.equal(gw.calls.length, before, "gateway not called");
    const paid = await so.adminPatchSaladOrder(r.order.orderNo, { action: "markPaid" }, "09130000000");
    assert.equal(paid.paymentStatus, "paid");
  });

  test("کیف پول کل مبلغ را می‌دهد: همان لحظه پرداخت‌شده، یک ردیف برداشت در دفتر", async () => {
    const user = await makeUser();
    const total = expectedTotal("pickup");
    await ws.creditWallet({ userId: user.id, amount: total + 5000, type: "admin_credit", note: "تست", sms: false });
    const r = await so.placeSaladOrder(input(user.phone, { useWallet: true }), user, APP);
    assert.equal(r.paymentUrl, "");
    assert.equal(r.order.paymentMethod, "wallet");
    assert.equal(r.order.paymentStatus, "paid");
    assert.equal(r.order.walletUsed, total);
    assert.equal(await ws.getBalance(user.id), 5000);
    const rows = await TxnModel.find({ orderNo: r.order.orderNo }).lean();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].amount, -total);
  });

  test("کیف پول بخشی را می‌دهد: درگاه فقط مانده را می‌گیرد", async () => {
    const user = await makeUser();
    await ws.creditWallet({ userId: user.id, amount: 100000, type: "admin_credit", note: "تست", sms: false });
    const r = await so.placeSaladOrder(input(user.phone, { useWallet: true }), user, APP);
    const total = expectedTotal("pickup");
    assert.equal(r.order.walletUsed, 100000);
    assert.equal(r.order.due, total - 100000);
    const call = gw.calls.find((c) => c.path === "/api/v2/create" && c.body.invoice_id === r.order.orderNo);
    assert.ok(call);
    assert.equal(call.body.amount, total - 100000);
    assert.equal(await ws.getBalance(user.id), 0);
  });

  test("«فقط کیف پول» با موجودی ناکافی رد می‌شود و پولی کم نمی‌شود", async () => {
    const user = await makeUser();
    await ws.creditWallet({ userId: user.id, amount: 1000, type: "admin_credit", note: "تست", sms: false });
    await assert.rejects(() => so.placeSaladOrder(input(user.phone, { pay: "wallet" }), user, APP), /کافی نیست/);
    assert.equal(await ws.getBalance(user.id), 1000);
    assert.equal(await OrderModel.countDocuments({ "customer.phone": user.phone }), 0);
  });

  test("لغو توسط مدیر: سهم کیف پول خودکار برمی‌گردد؛ مبلغ آنلاین با دکمهٔ جدا و فقط یک بار", async () => {
    const user = await makeUser();
    await ws.creditWallet({ userId: user.id, amount: 50000, type: "admin_credit", note: "تست", sms: false });
    const r = await so.placeSaladOrder(input(user.phone, { useWallet: true }), user, APP);
    const transid = transidFromUrl(r.paymentUrl);
    gw.pay(transid);
    await hitCallback(gw.callbackUrl(transid, "1"));
    assert.equal(await ws.getBalance(user.id), 0);

    await so.adminPatchSaladOrder(r.order.orderNo, { action: "cancel" }, "09130000000");
    assert.equal(await ws.getBalance(user.id), 50000, "wallet share refunded automatically");

    const due = expectedTotal("pickup") - 50000;
    await so.adminPatchSaladOrder(r.order.orderNo, { action: "refundToWallet" }, "09130000000");
    assert.equal(await ws.getBalance(user.id), 50000 + due);
    await assert.rejects(() => so.adminPatchSaladOrder(r.order.orderNo, { action: "refundToWallet" }, "09130000000"), /قبلا/);
    assert.equal(await ws.getBalance(user.id), 50000 + due);
  });
  test("تحویل شد: پرداخت حضوری خودکار پرداخت‌شده، اعتبار هدیه یک بار، و پیش از آن هدیه‌ای نیست", async () => {
    const catalog = await import("../lib/catalog-server");
    // از همان مسیری که پنل مدیریت ذخیره می‌کند (و ذخیره شدنش را هم می‌سنجد)
    await catalog.patchStoreSettings({ wallet: { cashbackPercent: 10, cashbackMax: 0 } as never });
    catalog.invalidateStoreCache();
    assert.equal((await catalog.getStoreSettings()).wallet.cashbackPercent, 10, "wallet settings persist");
    try {
      const phone = nextPhone();
      const r = await so.placeSaladOrder(input(phone, { pay: "cod" }), null, APP);
      const no = r.order.orderNo;
      let o = r.order;
      for (const expected of ["confirmed", "preparing", "delivering"]) {
        o = await so.adminPatchSaladOrder(no, { action: "advance" }, "09130000000");
        assert.equal(o.status, expected);
        assert.equal(o.paymentStatus, "unpaid", "not paid before delivery");
        assert.equal(o.cashback, 0, "no cashback before delivery");
      }
      o = await so.adminPatchSaladOrder(no, { action: "advance" }, "09130000000");
      assert.equal(o.status, "delivered");
      assert.equal(o.paymentStatus, "paid", "cash at pickup counts as paid once delivered");
      const expected = Math.floor((expectedTotal("pickup") * 10) / 100);
      assert.equal(o.cashback, expected);
      const user = await ws.ensureUserByPhone(phone);
      assert.equal(await ws.getBalance(String(user._id)), expected);
      await assert.rejects(() => so.adminPatchSaladOrder(no, { action: "advance" }, "09130000000"));
      assert.equal(await TxnModel.countDocuments({ orderNo: no, type: "cashback" }), 1, "cashback granted once");
    } finally {
      await catalog.patchStoreSettings({ wallet: { cashbackPercent: 0 } as never });
    }
  });

  test("تحویل سفارش آنلاینِ پرداخت‌نشده آن را پرداخت‌شده نمی‌کند", async () => {
    const user = await makeUser();
    const r = await so.placeSaladOrder(input(user.phone), user, APP);
    const o = await so.adminPatchSaladOrder(r.order.orderNo, { status: "delivered" }, "09130000000");
    assert.equal(o.status, "delivered");
    assert.notEqual(o.paymentStatus, "paid");
  });

  test("«سفارش‌های من»: فقط سفارش‌های پروفیت همان مشتری، تازه‌ترین اول", async () => {
    const user = await makeUser();
    const other = await makeUser();
    const a = await so.placeSaladOrder(input(user.phone, { pay: "cod" }), user, APP);
    const b = await so.placeSaladOrder(input(user.phone, { pay: "cod" }), null, APP); // مهمان با همان شماره
    await so.placeSaladOrder(input(other.phone, { pay: "cod" }), other, APP);
    const mine = await so.listSaladOrdersForUser(user);
    assert.deepEqual(mine.map((o) => o.orderNo), [b.order.orderNo, a.order.orderNo]);
    assert.ok(mine.every((o) => o.customer.phone === user.phone));
    assert.ok(mine.every((o) => o.viewToken === undefined), "no view tokens in the list");
  });
});
