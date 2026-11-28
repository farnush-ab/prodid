/* ---------------------------------------------------------
   لاگ رویدادهای پرداخت — فقط سمت سرور.

   فقط فیلدهای مجاز (شماره سفارش، شناسهٔ تراکنش، مبلغ، کد درگاه…) چاپ
   می‌شوند. پین درگاه، شماره کارت، موبایل و viewToken هیچ‌وقت وارد لاگ
   نمی‌شوند، حتی اگر صدازننده اشتباهی آن‌ها را بفرستد.
   --------------------------------------------------------- */

const ALLOWED = new Set([
  "kind",
  "orderNo",
  "invoiceId",
  "transid",
  "amount",
  "code",
  "status",
  "outcome",
  "sandbox",
  "message",
  "source",
]);

export type PaymentLogFields = Partial<Record<string, string | number | boolean | undefined | null>>;

export function paymentLog(level: "info" | "warn" | "error", event: string, fields: PaymentLogFields = {}) {
  if (process.env.PAYMENT_LOG === "0") return;
  const safe: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (!ALLOWED.has(k) || v === undefined || v === null || v === "") continue;
    safe[k] = typeof v === "string" ? v.slice(0, 160) : v;
  }
  const line = `[payment] ${event} ${JSON.stringify(safe)}`;
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.info(line);
}
