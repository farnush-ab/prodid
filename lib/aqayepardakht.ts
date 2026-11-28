/**
 * آقای پرداخت — ساخت و تایید تراکنش (API v2)
 *
 *   ساخت:    POST https://panel.aqayepardakht.ir/api/v2/create
 *            { pin, amount (تومان), callback, invoice_id?, mobile?, email?, description? }
 *            → { status: "success", transid }   یا   { status: "error", code }
 *   هدایت:   https://panel.aqayepardakht.ir/startpay/<transid>
 *            (سندباکس: …/startpay/sandbox/<transid> و pin = "sandbox")
 *   بازگشت:  درگاه کاربر را به callback برمی‌گرداند با
 *            transid, tracking_number, status ("1" موفق / "0" ناموفق), invoice_id, cardnumber
 *   تایید:   POST https://panel.aqayepardakht.ir/api/v2/verify  { pin, amount, transid }
 *            → { status: "success", code: "1" }   (code "2" = قبلا تایید شده؛ آن هم موفق است)
 *
 * پارامترهای بازگشت قابل اعتماد نیستند (هر کسی می‌تواند آن آدرس را باز کند)؛
 * تنها چیزی که «پرداخت شد» را ثابت می‌کند پاسخ verify است، با مبلغی که خود
 * سرور هنگام ساخت تراکنش ذخیره کرده.
 *
 * فقط سمت سرور. PIN درگاه فقط در .env سرور (AQAYEPARDAKHT_PIN) می‌نشیند و
 * هیچ‌جا (پاسخ، لاگ، خطا) برگردانده نمی‌شود.
 */

export class AqayepardakhtError extends Error {
  status: number;
  code?: number;
  /** خطای ارتباطی/موقت (قطعی شبکه، تایم‌اوت، پاسخ خراب): نتیجهٔ پرداخت نامعلوم است، نه ناموفق */
  transient: boolean;
  constructor(message: string, status = 502, code?: number, transient = false) {
    super(message);
    this.status = status;
    this.code = code;
    this.transient = transient;
  }
}

const OFFICIAL_HOST = "https://panel.aqayepardakht.ir";

/**
 * آدرس درگاه. AQAYEPARDAKHT_BASE_URL فقط بیرون از production (dev/تست) خوانده
 * می‌شود تا تست‌های خودکار بتوانند یک درگاه ساختگی محلی جای درگاه واقعی
 * بگذارند؛ روی سرور واقعی همیشه آدرس رسمی است و پین به جای دیگری نمی‌رود.
 */
function host() {
  const override = (process.env.AQAYEPARDAKHT_BASE_URL || "").trim().replace(/\/$/, "");
  if (override && process.env.NODE_ENV !== "production") return override;
  return OFFICIAL_HOST;
}

/** حداکثر انتظار برای پاسخ درگاه؛ بیشتر از این یعنی خطای موقت (AQAYEPARDAKHT_TIMEOUT_MS، بین ۰٫۲ تا ۶۰ ثانیه) */
export const AQP_TIMEOUT_MS = 15_000;
function timeoutMs() {
  const n = Number(process.env.AQAYEPARDAKHT_TIMEOUT_MS);
  return Number.isFinite(n) && n >= 200 && n <= 60_000 ? n : AQP_TIMEOUT_MS;
}

export const FA_ERRORS: Record<number, string> = {
  [-1]: "مبلغ نباید خالی باشد",
  [-2]: "کد پین درگاه خالی است",
  [-3]: "آدرس بازگشت خالی است",
  [-4]: "مبلغ وارد شده اشتباه است",
  [-5]: "مبلغ باید بین ۱٬۰۰۰ تا ۴۰۰٬۰۰۰٬۰۰۰ تومان باشد",
  [-6]: "کد پین درگاه اشتباه است",
  [-7]: "کد تراکنش خالی است",
  [-8]: "تراکنش مورد نظر وجود ندارد",
  [-9]: "کد پین درگاه با درگاه تراکنش مطابقت ندارد",
  [-10]: "مبلغ با مبلغ تراکنش مطابقت ندارد",
  [-11]: "درگاه در انتظار تایید و یا غیرفعال است",
  [-12]: "امکان ارسال درخواست برای این پذیرنده وجود ندارد",
  [-13]: "شماره کارت باید ۱۶ رقم چسبیده به هم باشد",
  [-14]: "درگاه روی سایت دیگری در حال استفاده است",
  [-15]: "آدرس بازگشت با دامنهٔ تاییدشدهٔ درگاه مغایرت دارد",
  [-16]: "ارجاع‌دهنده نامعتبر است (Referer ارسال نشده)",
  [-17]: "مقدار callback_method باید POST یا GET باشد",
  0: "پرداخت انجام نشد",
};

/** کمترین و بیشترین مبلغی که درگاه می‌پذیرد (تومان) — طبق مستندات v2 */
export const AQP_MIN_AMOUNT = 1_000;
export const AQP_MAX_AMOUNT = 400_000_000;

function truthy(v: string | undefined) {
  return ["1", "true", "yes", "on"].includes((v || "").trim().toLowerCase());
}

let warnedSandboxInProd = false;

/**
 * حالت آزمایشی. در production (next start) فقط با پرچم دوم روشن می‌شود، چون
 * درگاه سندباکس هر «پرداختی» را تایید می‌کند و یک AQAYEPARDAKHT_SANDBOX=1
 * جامانده روی سرور واقعی یعنی سفارش پرداخت‌نشده «پرداخت‌شده» و کیف پول
 * بدون پول شارژ می‌شود.
 */
export function isAqayepardakhtSandbox() {
  if (!truthy(process.env.AQAYEPARDAKHT_SANDBOX)) return false;
  if (process.env.NODE_ENV === "production" && !truthy(process.env.AQAYEPARDAKHT_SANDBOX_ALLOW_PRODUCTION)) {
    if (!warnedSandboxInProd) {
      warnedSandboxInProd = true;
      console.warn(
        "[payment] AQAYEPARDAKHT_SANDBOX is ignored in production; set AQAYEPARDAKHT_SANDBOX_ALLOW_PRODUCTION=1 only on a staging server"
      );
    }
    return false;
  }
  return true;
}

export function isAqayepardakhtConfigured() {
  return isAqayepardakhtSandbox() || Boolean(pinValue());
}

/** مرچنت‌آیدی همان «پین درگاه» است؛ هر دو نام env پذیرفته می‌شوند. */
function pinValue() {
  return (process.env.AQAYEPARDAKHT_PIN || process.env.AQAYEPARDAKHT_MERCHANT_ID || "").trim();
}

function pin(): string {
  if (isAqayepardakhtSandbox()) return "sandbox";
  const p = pinValue();
  if (!p) throw new AqayepardakhtError("پین (مرچنت‌آیدی) درگاه آقای پرداخت روی سرور تنظیم نشده است", 503);
  return p;
}

export function aqayepardakhtCallbackUrl(appUrl: string) {
  return `${appUrl.replace(/\/$/, "")}/api/payments/aqayepardakht/callback`;
}

export function aqayepardakhtStartPayUrl(transid: string, sandbox = isAqayepardakhtSandbox()) {
  const id = encodeURIComponent(transid);
  return sandbox ? `${host()}/startpay/sandbox/${id}` : `${host()}/startpay/${id}`;
}

/** شناسهٔ تراکنش فقط حروف/رقم/خط تیره است؛ هر چیز دیگری از بازگشت جعلی آمده */
export function isValidTransid(v: string) {
  return /^[A-Za-z0-9_-]{1,64}$/.test(v);
}

function toAmount(toman: number) {
  const n = Math.round(Number(toman));
  if (!Number.isFinite(n) || n < AQP_MIN_AMOUNT || n > AQP_MAX_AMOUNT) {
    throw new AqayepardakhtError("مبلغ پرداخت خارج از محدودهٔ مجاز درگاه است", 400);
  }
  return n;
}

function codeOf(json: unknown): number | undefined {
  if (!json || typeof json !== "object") return undefined;
  const raw = (json as Record<string, unknown>).code;
  const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() ? Number(raw) : NaN;
  return Number.isFinite(n) ? n : undefined;
}

async function post(path: string, body: Record<string, unknown>) {
  let res: Response;
  try {
    res = await fetch(`${host()}${path}`, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs()),
    });
  } catch (err) {
    const timeout = (err as { name?: string })?.name === "TimeoutError";
    throw new AqayepardakhtError(
      timeout ? "درگاه آقای پرداخت به‌موقع پاسخ نداد" : "ارتباط با درگاه آقای پرداخت برقرار نشد",
      502,
      undefined,
      true
    );
  }
  let json: Record<string, unknown> | null = null;
  try {
    json = (await res.json()) as Record<string, unknown>;
  } catch {
    json = null;
  }
  if (!json || typeof json !== "object") {
    // ۵xx یا HTML (صفحهٔ خطای سرور/فایروال): نتیجه نامعلوم است
    throw new AqayepardakhtError("پاسخ درگاه آقای پرداخت قابل خواندن نبود", 502, undefined, true);
  }
  if (res.status >= 500 && json.status !== "success") {
    throw new AqayepardakhtError("درگاه آقای پرداخت موقتا در دسترس نیست", 502, codeOf(json), true);
  }
  return json;
}

export async function aqayepardakhtCreate(input: {
  amountToman: number;
  appUrl: string;
  invoiceId: string;
  mobile?: string;
  description?: string;
}): Promise<{ transid: string; paymentUrl: string; amount: number; sandbox: boolean }> {
  const sandbox = isAqayepardakhtSandbox();
  const amount = toAmount(input.amountToman);
  const json = await post("/api/v2/create", {
    pin: pin(),
    amount,
    callback: aqayepardakhtCallbackUrl(input.appUrl),
    // طبق مستندات، GET برای بازگشت توصیه شده؛ callback ما هر دو را می‌پذیرد.
    callback_method: "GET",
    invoice_id: input.invoiceId,
    ...(input.mobile ? { mobile: input.mobile } : {}),
    ...(input.description ? { description: input.description.slice(0, 250) } : {}),
  });
  const transid = typeof json.transid === "string" || typeof json.transid === "number" ? String(json.transid) : "";
  if (json.status === "success" && transid && isValidTransid(transid)) {
    return { transid, paymentUrl: aqayepardakhtStartPayUrl(transid, sandbox), amount, sandbox };
  }
  const code = codeOf(json);
  throw new AqayepardakhtError((code != null && FA_ERRORS[code]) || "درگاه پرداخت درخواست را نپذیرفت", 502, code);
}

/**
 * تایید سمت سرور. فقط کد ۱ (پرداخت موفق) و ۲ (قبلا تایید شده) موفقیت‌اند.
 * خطای ارتباطی با transient=true پرتاب می‌شود: پول شاید رسیده باشد، پس
 * صدازننده نباید آن را «ناموفق» ثبت کند.
 */
export async function aqayepardakhtVerify(input: { amountToman: number; transid: string; sandbox?: boolean }): Promise<{ code: 1 | 2 }> {
  const transid = String(input.transid || "").trim();
  if (!transid) throw new AqayepardakhtError("شناسه تراکنش خالی است", 400);
  if (!isValidTransid(transid)) throw new AqayepardakhtError("شناسه تراکنش نامعتبر است", 400);
  // تراکنش سندباکس فقط وقتی حالت آزمایشی هنوز روشن است تایید می‌شود؛ وگرنه یک
  // تراکنش آزمایشیِ جامانده می‌توانست سفارش واقعی را «پرداخت‌شده» کند.
  if (input.sandbox === true && !isAqayepardakhtSandbox()) {
    throw new AqayepardakhtError("تراکنش آزمایشی (سندباکس) در حالت واقعی پذیرفته نمی‌شود", 409);
  }
  const usePin = input.sandbox === true ? "sandbox" : input.sandbox === false ? realPin() : pin();
  const json = await post("/api/v2/verify", { pin: usePin, amount: toAmount(input.amountToman), transid });
  const code = codeOf(json);
  if (json.status === "success" && (code === 1 || code === 2)) return { code };
  throw new AqayepardakhtError((code != null && FA_ERRORS[code]) || "تایید پرداخت ناموفق بود", 502, code);
}

function realPin() {
  const p = pinValue();
  if (!p) throw new AqayepardakhtError("پین (مرچنت‌آیدی) درگاه آقای پرداخت روی سرور تنظیم نشده است", 503);
  return p;
}

/* ---------- خواندن امن پارامترهای بازگشت ---------- */

export interface AqpCallbackParams {
  transid: string;
  invoiceId: string;
  status: string;
  trackingNumber: string;
  cardNumber: string;
}

function clean(v: unknown, max: number, re: RegExp) {
  const s = String(v ?? "").trim().slice(0, max);
  return re.test(s) ? s : "";
}

/** هر مقداری که شکل درست نداشته باشد خالی می‌شود تا به دیتابیس/لاگ نرسد */
export function parseAqpCallback(raw: Record<string, string>): AqpCallbackParams {
  return {
    transid: clean(raw.transid, 64, /^[A-Za-z0-9_-]+$/),
    invoiceId: clean(raw.invoice_id, 40, /^[A-Za-z0-9_-]+$/),
    status: clean(raw.status, 4, /^-?\d+$/),
    trackingNumber: clean(raw.tracking_number, 64, /^[A-Za-z0-9_-]+$/),
    // شماره کارت ماسک‌شده (مثل 603799******1234)
    cardNumber: clean(raw.cardnumber, 32, /^[0-9*xX-]+$/),
  };
}
