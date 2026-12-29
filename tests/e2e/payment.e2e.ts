/* ---------------------------------------------------------
   تست سرتاسری پرداخت در مرورگر واقعی (Playwright + next dev)

   یک MongoDB درون‌حافظه‌ای و درگاه ساختگی آقای پرداخت (tests/helpers/mock-gateway)
   بالا می‌آیند، سایت با `next dev` روی پورت جدا اجرا می‌شود و مرورگر کل مسیر
   را طی می‌کند: ورود با OTP → سبد → تسویه‌حساب → درگاه → بازگشت → نتیجه.
   هیچ درخواستی به درگاه واقعی نمی‌رود و هیچ پین واقعی‌ای این‌جا نیست.

   اجرا:  npm run test:e2e
   --------------------------------------------------------- */
import { spawn, type ChildProcess } from "node:child_process";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { chromium, type Page } from "playwright";
import { startMockGateway } from "../helpers/mock-gateway";

const PORT = Number(process.env.E2E_PORT || 3123);
const APP = `http://localhost:${PORT}`;
const PHONE = "09125550101";
const SALAD_GUEST_PHONE = "09125550202";

type Result = { name: string; ok: boolean; detail?: string };
const results: Result[] = [];
let currentPage: Page | null = null;

async function step(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  ✔ ${name}`);
  } catch (err) {
    results.push({ name, ok: false, detail: err instanceof Error ? err.message : String(err) });
    if (process.env.E2E_SHOTS && currentPage) {
      await currentPage.screenshot({ path: `${process.env.E2E_SHOTS}/fail-${results.length}.png` }).catch(() => {});
    }
    console.log(`  ✘ ${name}\n      ${err instanceof Error ? err.message.split("\n")[0] : err}`);
  }
}

async function waitFor(fn: () => Promise<boolean> | boolean, ms: number, what: string) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`timeout waiting for ${what}`);
}

async function main() {
  const mongo = await MongoMemoryServer.create();
  const gw = await startMockGateway();
  const uri = mongo.getUri("prodid-e2e");
  let serverLog = "";
  let app: ChildProcess | null = null;
  const browser = await chromium.launch();

  try {
    app = spawn("npx", ["next", "dev", "-p", String(PORT)], {
      env: {
        ...process.env,
        NEXT_PUBLIC_SALAD_BAR: "1", // پروفیت در سایت خاموش است؛ تست مسیر پرداختش را روشن می‌کند
        NODE_ENV: "development",
        MONGODB_URI: uri,
        NEXTAUTH_URL: APP,
        NEXTAUTH_SECRET: "e2e-only-secret-not-used-anywhere-else",
        AQAYEPARDAKHT_BASE_URL: gw.url,
        AQAYEPARDAKHT_SANDBOX: "1",
        AQAYEPARDAKHT_PIN: "",
        AQAYEPARDAKHT_MERCHANT_ID: "",
        AQAYEPARDAKHT_TIMEOUT_MS: "1500",
        ZARINPAL_MERCHANT_ID: "",
        IPPANEL_API_KEY: "",
        NEXT_TELEMETRY_DISABLED: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    app.stdout?.on("data", (d) => (serverLog += d.toString()));
    app.stderr?.on("data", (d) => (serverLog += d.toString()));

    await waitFor(async () => {
      try {
        const r = await fetch(`${APP}/api/catalog`);
        return r.ok;
      } catch {
        return false;
      }
    }, 180_000, "next dev to boot");

    // پرداخت آنلاین در تنظیمات فروشگاه روشن شود (cache تنظیمات ۳ ثانیه است)
    await mongoose.connect(uri);
    await mongoose.connection.collection("settings").updateOne({ key: "store" }, { $set: { "features.onlinePay": true } });
    await new Promise((r) => setTimeout(r, 3500));

    // next dev صفحه‌ها را با اولین درخواست کامپایل می‌کند؛ صفحه‌های سنگین از قبل گرم شوند
    for (const path of ["/salad-bar", "/login", "/checkout", "/account", "/faq"]) {
      await fetch(`${APP}${path}`).catch(() => {});
    }

    const context = await browser.newContext({ locale: "fa-IR" });
    // اعلان «VPN را خاموش کنید» (مرورگر تست بیرون از ایران است) جلوی کلیک‌ها را نگیرد
    await context.addInitScript(() => sessionStorage.setItem("prodid_vpn_notice", "1"));
    const page = await context.newPage();
    currentPage = page;
    const consoleErrors: string[] = [];
    page.on("console", (m) => {
      if (m.type() !== "error") return;
      const src = m.location().url || "";
      // منابع بیرونی (فونت/نماد اعتماد) از این محیط در دسترس نیستند؛ عکس‌های محصول در مخزن نیستند
      if (/Failed to load resource/.test(m.text()) && (!src.startsWith(APP) || /\/assets\//.test(src))) return;
      consoleErrors.push(`${m.text()} @ ${src}`);
    });
    page.on("pageerror", (e) => consoleErrors.push(e.message));

    const fillCart = async (p: Page) => {
      // (صفحهٔ اصلی هشدار hydration از پیش موجودی در کاسهٔ سالاد دارد که به پرداخت ربطی ندارد)
      await p.goto(`${APP}/faq`);
      await p.evaluate(() => localStorage.setItem("prodid_cart", JSON.stringify({ bandari: 2 })));
    };

    const checkoutToGateway = async (p: Page) => {
      await fillCart(p);
      await p.goto(`${APP}/checkout`);
      // صبر تا پیش‌پرکردن پروفایل (useEffect بعد از hydration) تمام شود، وگرنه ورودی ما را پاک می‌کند
      await p.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
      const addr = p.locator('textarea[placeholder^="محله"], input[placeholder^="محله"]').first();
      for (let i = 0; i < 3; i++) {
        await p.fill("#f-name", "مشتری آزمایشی");
        await p.fill("#f-phone", PHONE);
        await addr.fill("کاشان، خیابان آزمایش، پلاک ۱");
        await p.waitForTimeout(300);
        if ((await p.inputValue("#f-name")) && (await p.inputValue("#f-phone")) && (await addr.inputValue())) break;
      }
      await p.check('input[name="pay"][value="online"]');
      await p.getByRole("button", { name: /ادامه و پرداخت/ }).click();
      const go = p.getByRole("button", { name: /رفتن به درگاه پرداخت/ });
      const toast = p.locator(".toast.show");
      await Promise.race([go.waitFor({ timeout: 15_000 }), toast.waitFor({ timeout: 15_000 })]).catch(() => {});
      if (!(await go.isVisible())) {
        throw new Error(`pay modal did not open; toast=${JSON.stringify(await toast.textContent().catch(() => ""))}`);
      }
      await Promise.all([p.waitForURL(`${gw.url}/startpay/**`), go.click()]);
    };


    /* ---------- پروفیت ---------- */
    const faToEn = (t: string) => t.replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d))).replace(/[^\d]/g, "");

    /** کاسهٔ پیش‌فرض را به سفارش اضافه می‌کند، تحویل حضوری را پر می‌کند و برگهٔ بازبینی را باز می‌کند */
    const saladToReview = async (p: Page, phone: string) => {
      /* سقف «۶ سفارش در ساعت» برای هر شماره واقعی است و سناریوهای فروشگاه
         پیش‌تر با همین شماره سفارش داده‌اند؛ سفارش‌های قبلی را دو ساعت عقب
         می‌بریم تا سقف دست نخورده بماند ولی سناریوها به آن نخورند. */
      await mongoose.connection
        .collection("orders")
        .updateMany({ "customer.phone": phone }, { $set: { createdAt: new Date(Date.now() - 2 * 3600_000) } });
      await p.goto(`${APP}/salad-bar`);
      await p.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
      await p.locator(".sb-acts .btn-primary").click();
      await p.locator(".sb-row").first().waitFor();
      await p.locator(".sb-way", { hasText: "حضوری در شعبه" }).click();
      await p.fill("#sb-name", "مشتری سالاد");
      await p.fill("#sb-phone", phone);
      await p.locator(".sb-slot").nth(1).click();
      await p.locator(".sb-checkout-btn").click();
      await p.locator(".sb-review").waitFor();
    };

    /** مبلغ «پرداخت آنلاین» برگهٔ بازبینی، رقم انگلیسی */
    const reviewDue = async (p: Page) => faToEn((await p.locator(".sb-grand b").textContent()) || "");

    const saladToGateway = async (p: Page) => {
      await saladToReview(p, PHONE);
      const due = await reviewDue(p);
      await Promise.all([p.waitForURL(`${gw.url}/startpay/**`), p.locator(".sb-modal-foot .btn-primary").click()]);
      assert.equal(await p.textContent("#amount"), due, "gateway amount equals the review total");
      return due;
    };

    const lastSaladOrder = async () =>
      mongoose.connection.collection("orders").find({ kind: "salad" }).sort({ createdAt: -1 }).limit(1).next();

    console.log("\nسناریوهای مرورگر:");

    await step("پروفیت، مهمان: بازبینی → «ورود و پرداخت» → ورود همان‌جا → مستقیم درگاه → «پرداخت انجام شد»", async () => {
      const ctx = await browser.newContext({ locale: "fa-IR" });
      await ctx.addInitScript(() => sessionStorage.setItem("prodid_vpn_notice", "1"));
      const g = await ctx.newPage();
      const prevPage = currentPage;
      currentPage = g;
      try {
        await saladToReview(g, SALAD_GUEST_PHONE);
        const due = await reviewDue(g);
        const btn = g.locator(".sb-modal-foot .btn-primary");
        assert.match((await btn.textContent()) || "", /ورود و پرداخت/);
        await btn.click();
        // ورود داخل همان صفحه؛ شماره از فرم سفارش پیش‌پر شده
        const phoneInput = g.locator('input[placeholder="0913xxxxxxx"]');
        await phoneInput.waitFor();
        assert.equal(faToEn(await phoneInput.inputValue()), SALAD_GUEST_PHONE);
        await g.locator('.app-modal button[type="submit"]').first().click();
        let code = "";
        await waitFor(() => {
          const m = serverLog.match(new RegExp(`${SALAD_GUEST_PHONE} → (\\d{6})`));
          if (m) code = m[1];
          return Boolean(m);
        }, 20_000, "OTP for salad guest");
        // با رقم ششم کد خودش ارسال می‌شود؛ بعد از ورود باید بی‌توقف به درگاه برود
        await Promise.all([g.waitForURL(`${gw.url}/startpay/**`, { timeout: 30_000 }), g.fill('input[placeholder="------"]', code)]);
        assert.equal(await g.textContent("#amount"), due);
        await Promise.all([g.waitForURL((u) => u.pathname === "/salad-bar"), g.click("#pay")]);
        await g.locator(".app-modal h3", { hasText: "پرداخت انجام شد" }).waitFor();
        const no = (await g.locator(".sb-result-no").textContent())?.trim() || "";
        const doc = await mongoose.connection.collection("orders").findOne({ orderNo: no });
        assert.equal(doc?.kind, "salad");
        assert.equal(doc?.paymentStatus, "paid");
        assert.equal(doc?.paymentMethod, "online");
        assert.equal(String(doc?.estimatedTotal), due);
        assert.equal(await g.evaluate(() => localStorage.getItem("prodid_saladbar")), "[]", "salad cart emptied");
        assert.equal(new URL(g.url()).search, "", "result params removed from the address bar");
      } finally {
        currentPage = prevPage;
        await ctx.close();
      }
    });

    await step("ورود با کد یک‌بارمصرف", async () => {
      await page.goto(`${APP}/login`);
      await page.fill('input[placeholder="0913xxxxxxx"]', PHONE);
      await page.locator('button[type="submit"]').first().click();
      let code = "";
      await waitFor(() => {
        const m = serverLog.match(new RegExp(`${PHONE} → (\\d{6})`));
        if (m) code = m[1];
        return Boolean(m);
      }, 20_000, "OTP in server log");
      // رقم ششم کد، فرم را خودش ارسال می‌کند (کلیک دوباره روی «ورود» با آن مسابقه می‌داد)
      await page.fill('input[placeholder="------"]', code);
      // ورود کامل یعنی نشست سمت سرور ساخته شده (نه فقط تغییر آدرس صفحه)
      await waitFor(async () => {
        const session = await (await page.request.get(`${APP}/api/auth/session`)).json().catch(() => null);
        return session?.user?.phone === PHONE;
      }, 30_000, "session");
      // خطای 401 /api/me پیش از ورود رفتار عادی صفحهٔ مهمان است؛ از این‌جا به بعد شمرده می‌شود
      consoleErrors.length = 0;
    });

    let paidOrderNo = "";
    await step("پرداخت موفق: تسویه‌حساب → درگاه → بازگشت → «پرداخت انجام شد»", async () => {
      await checkoutToGateway(page);
      assert.match(page.url(), /\/startpay\/sandbox\//);
      assert.equal(await page.textContent("#amount"), "436000");
      await Promise.all([page.waitForURL(/\/checkout\?.*done=1/), page.click("#pay")]);
      await page.getByRole("heading", { name: "پرداخت انجام شد" }).waitFor();
      await page.getByText(/کد رهگیری پرداخت/).waitFor();
      paidOrderNo = new URL(page.url()).searchParams.get("no") || "";
      const doc = await mongoose.connection.collection("orders").findOne({ orderNo: paidOrderNo });
      assert.equal(doc?.paymentStatus, "paid");
    });

    await step("رفرش صفحهٔ بازگشت درگاه پرداخت را دوباره ثبت نمی‌کند", async () => {
      const t = [...gw.txns.values()].find((x) => x.invoiceId === paidOrderNo);
      assert.ok(t);
      const verifies = () => gw.calls.filter((c) => c.path === "/api/v2/verify" && c.body.transid === t.transid).length;
      const before = verifies();
      await page.goto(gw.callbackUrl(t.transid, "1"));
      await page.getByRole("heading", { name: "پرداخت انجام شد" }).waitFor();
      assert.equal(verifies(), before);
      assert.equal(await mongoose.connection.collection("wallettxns").countDocuments({ orderNo: paidOrderNo }), 0);
    });

    let failedOrderNo = "";
    await step("انصراف در درگاه → «پرداخت انجام نشد» → تلاش دوباره → موفق", async () => {
      await checkoutToGateway(page);
      await Promise.all([page.waitForURL(/\/checkout\?.*pay=failed/), page.click("#cancel")]);
      await page.getByRole("heading", { name: "پرداخت انجام نشد" }).waitFor();
      failedOrderNo = new URL(page.url()).searchParams.get("no") || "";
      const retry = page.getByRole("button", { name: /تلاش دوباره پرداخت/ });
      await Promise.all([page.waitForURL(`${gw.url}/startpay/**`), retry.click()]);
      await Promise.all([page.waitForURL(/\/checkout\?.*done=1/), page.click("#pay")]);
      await page.getByRole("heading", { name: "پرداخت انجام شد" }).waitFor();
      const doc = await mongoose.connection.collection("orders").findOne({ orderNo: failedOrderNo });
      assert.equal(doc?.paymentStatus, "paid");
      assert.equal(doc?.payAttempts.length, 2);
    });

    await step("قطعی درگاه هنگام تایید → «در حال بررسی» → بررسی دوباره → موفق", async () => {
      await checkoutToGateway(page);
      gw.verifyMode = "down";
      await Promise.all([page.waitForURL(/\/checkout\?.*pay=pending/), page.click("#pay")]);
      await page.getByRole("heading", { name: "پرداخت در حال بررسی است" }).waitFor();
      assert.equal(await page.getByRole("button", { name: /تلاش دوباره پرداخت/ }).count(), 0, "no second payment offered while pending");
      const no = new URL(page.url()).searchParams.get("no") || "";
      assert.equal((await mongoose.connection.collection("orders").findOne({ orderNo: no }))?.paymentStatus, "unpaid");
      gw.verifyMode = "ok";
      await Promise.all([page.waitForURL(/\/checkout\?.*done=1/), page.getByRole("button", { name: /بررسی دوبارهٔ پرداخت/ }).click()]);
      await page.getByRole("heading", { name: "پرداخت انجام شد" }).waitFor();
      assert.equal((await mongoose.connection.collection("orders").findOne({ orderNo: no }))?.paymentStatus, "paid");
    });

    await step("آدرس جعلی ?paid=1 برای سفارش پرداخت‌نشده «پرداخت انجام شد» نشان نمی‌دهد", async () => {
      await checkoutToGateway(page);
      const t = [...gw.txns.values()].pop()!;
      const doc = await mongoose.connection.collection("orders").findOne({ orderNo: t.invoiceId });
      await page.goto(`${APP}/checkout?done=1&paid=1&no=${t.invoiceId}&t=${doc?.viewToken}`);
      await page.getByRole("heading", { name: "سفارش شما ثبت شد!" }).waitFor();
      assert.equal(await page.getByRole("heading", { name: "پرداخت انجام شد" }).count(), 0);
    });

    await step("حساب کاربری: سفارش پرداخت‌نشده دکمهٔ «پرداخت آنلاین» و «بررسی پرداخت» دارد", async () => {
      await page.goto(`${APP}/account`);
      await page.getByRole("button", { name: /سفارش/ }).first().click().catch(() => {});
      await page.getByRole("button", { name: "پرداخت آنلاین" }).first().waitFor();
      await page.getByRole("button", { name: /بررسی پرداخت/ }).first().waitFor();
    });

    await step("شارژ کیف پول: درگاه → بازگشت → موجودی افزایش می‌یابد (یک بار)", async () => {
      await page.goto(`${APP}/account`);
      await page.getByRole("button", { name: /کیف پول/ }).first().click();
      await page.locator(".wl-presets button").first().click();
      const payBtn = page.getByRole("button", { name: /^پرداخت .* تومان$/ });
      await Promise.all([page.waitForURL(`${gw.url}/startpay/**`), payBtn.click()]);
      const t = [...gw.txns.values()].pop()!;
      await Promise.all([page.waitForURL((u) => u.pathname === "/account"), page.click("#pay")]);
      // تب کیف پول با موجودی تازه باز می‌شود (پیام toast چند ثانیه بعد محو می‌شود)
      await page.locator(".wl-balance-value", { hasText: /۱۰۰.۰۰۰/ }).waitFor();
      await page.goto(gw.callbackUrl(t.transid, "1")); // بازگشت تکراری
      const user = await mongoose.connection.collection("users").findOne({ phone: PHONE });
      assert.equal(user?.walletBalance, t.amount);
      assert.equal(await mongoose.connection.collection("wallettxns").countDocuments({ phone: PHONE, type: "topup" }), 1);
    });

    await step("دکمهٔ Back از صفحهٔ درگاه هیچ دکمه‌ای را در حالت «در حال انتقال» قفل نمی‌گذارد", async () => {
      await page.goto(`${APP}/account`);
      await page.getByRole("button", { name: /سفارش‌های من/ }).first().click();
      await Promise.all([page.waitForURL(`${gw.url}/startpay/**`), page.getByRole("button", { name: "پرداخت آنلاین" }).first().click()]);
      await page.goBack();
      await page.waitForURL((u) => u.pathname === "/account");
      await page.waitForTimeout(500);
      assert.equal(await page.getByRole("button", { name: /در حال انتقال|لطفا صبر کنید/ }).count(), 0);
      assert.equal(await page.getByRole("button", { name: "پرداخت آنلاین" }).first().isDisabled(), false);
    });

    await step("پروفیت: انصراف در درگاه → «پرداخت انجام نشد» → پرداخت دوباره → موفق", async () => {
      await saladToGateway(page);
      await Promise.all([page.waitForURL((u) => u.pathname === "/salad-bar"), page.click("#cancel")]);
      await page.locator(".app-modal h3", { hasText: "پرداخت انجام نشد" }).waitFor();
      const no = (await page.locator(".sb-result-no").textContent())?.trim() || "";
      await Promise.all([page.waitForURL(`${gw.url}/startpay/**`), page.getByRole("button", { name: /پرداخت دوباره/ }).click()]);
      await Promise.all([page.waitForURL((u) => u.pathname === "/salad-bar"), page.click("#pay")]);
      await page.locator(".app-modal h3", { hasText: "پرداخت انجام شد" }).waitFor();
      const doc = await mongoose.connection.collection("orders").findOne({ orderNo: no });
      assert.equal(doc?.paymentStatus, "paid");
      assert.equal(doc?.payAttempts.length, 2);
    });

    await step("پروفیت: قطعی درگاه هنگام تایید → «در حال بررسی» → بررسی دوباره → موفق", async () => {
      await saladToGateway(page);
      gw.verifyMode = "down";
      await Promise.all([page.waitForURL((u) => u.pathname === "/salad-bar"), page.click("#pay")]);
      await page.locator(".app-modal h3", { hasText: "پرداخت در حال بررسی" }).waitFor();
      assert.equal(await page.getByRole("button", { name: /پرداخت دوباره/ }).count(), 0, "no second payment while pending");
      const no = (await page.locator(".sb-result-no").textContent())?.trim() || "";
      assert.equal((await mongoose.connection.collection("orders").findOne({ orderNo: no }))?.paymentStatus, "unpaid");
      gw.verifyMode = "ok";
      await page.getByRole("button", { name: /بررسی دوباره/ }).click();
      await page.locator(".app-modal h3", { hasText: "پرداخت انجام شد" }).waitFor();
      assert.equal((await mongoose.connection.collection("orders").findOne({ orderNo: no }))?.paymentStatus, "paid");
    });

    await step("پروفیت: پرداخت در شعبه بدون درگاه ثبت می‌شود", async () => {
      await saladToReview(page, PHONE);
      await page.locator(".sb-pay .pay-option", { hasText: "پرداخت در شعبه" }).click();
      const btn = page.locator(".sb-modal-foot .btn-primary");
      assert.match((await btn.textContent()) || "", /ثبت سفارش/);
      const before = gw.calls.length;
      await btn.click();
      await page.locator(".app-modal h3", { hasText: "سفارشت ثبت شد" }).waitFor();
      const doc = await lastSaladOrder();
      assert.equal(doc?.paymentMethod, "cod");
      assert.equal(doc?.paymentStatus, "unpaid");
      assert.equal(gw.calls.length, before, "gateway not called");
      // پنجرهٔ واتس‌اپ (تب جدید) بسته شود
      for (const pg of page.context().pages()) if (pg !== page) await pg.close();
      await page.getByRole("button", { name: "ساختن سالاد تازه" }).click();
    });

    await step("پروفیت: «برگشت» مرورگر از صفحهٔ درگاه → سفارش پرداخت‌نشده با دکمهٔ پرداخت نشان داده می‌شود", async () => {
      await saladToGateway(page);
      await page.goBack();
      await page.waitForURL((u) => u.pathname === "/salad-bar");
      await page.reload();
      await page.locator(".app-modal h3", { hasText: /پرداخت انجام نشد|پرداخت در حال بررسی/ }).waitFor();
      assert.equal(await page.getByRole("button", { name: /در حال انتقال/ }).count(), 0);
      const doc = await lastSaladOrder();
      assert.equal((await page.locator(".sb-result-no").textContent())?.trim(), doc?.orderNo);
      await page.keyboard.press("Escape");
    });

    await step("هیچ خطای کنسول / hydration در مرورگر", async () => {
      const relevant = consoleErrors.filter((e) => !/Download the React DevTools|favicon/.test(e));
      assert.deepEqual(relevant, []);
    });

    await step("پین/مرچنت‌آیدی در هیچ پاسخ کلاینتی نیست (حالت آزمایشی)", async () => {
      const html = await (await fetch(`${APP}/checkout`)).text();
      assert.ok(!/AQAYEPARDAKHT/.test(html));
    });
  } finally {
    await browser.close();
    if (app?.pid) {
      try {
        process.kill(-app.pid, "SIGTERM");
      } catch {
        app.kill("SIGTERM");
      }
    }
    await mongoose.disconnect().catch(() => {});
    await gw.close();
    await mongo.stop();
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length) {
    for (const f of failed) console.log(`FAIL ${f.name}: ${f.detail}`);
    if (process.env.E2E_SHOW_LOG) console.log(serverLog.slice(-4000));
    if (process.env.E2E_LOG_FILE) (await import("node:fs")).writeFileSync(process.env.E2E_LOG_FILE, serverLog);
    process.exit(1);
  }
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
