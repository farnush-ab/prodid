import type { CreateOrderInput, PublicOrder } from "@/lib/order";

/** شروع پرداخت ناموفق بود؛ اگر سفارش همان لحظه ثبت شده باشد در order برمی‌گردد */
export class PaymentStartFailed extends Error {
  order?: PublicOrder;
  constructor(message: string, order?: PublicOrder) {
    super(message);
    this.order = order;
  }
}

/* نام قدیمی مانده؛ سرور خودش درگاه فعال (آقای پرداخت یا زرین‌پال) را انتخاب می‌کند */
export async function requestZarinpalCheckout(body: Partial<CreateOrderInput> & { orderNo?: string }) {
  let res: Response;
  try {
    res = await fetch("/api/payments/zarinpal/request", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw new PaymentStartFailed("ارتباط با سرور برقرار نشد؛ اتصال اینترنت را بررسی کنید");
  }
  const data = (await res.json().catch(() => ({}))) as { error?: string; paymentUrl?: string; order?: PublicOrder };
  if (!res.ok) {
    throw new PaymentStartFailed(data.error || "اتصال به درگاه انجام نشد", data.order);
  }
  if (!data.order) {
    throw new PaymentStartFailed("آدرس درگاه دریافت نشد");
  }
  /* paymentUrl خالی یعنی سفارش بدون درگاه پرداخت‌شده است (کیف پول کل مبلغ را
     پوشانده، یا تراکنش قبلی همین سفارش همین حالا از درگاه تایید شد) */
  return { paymentUrl: data.paymentUrl || "", order: data.order };
}

/** «بررسی دوبارهٔ پرداخت»: وضعیت آخرین تراکنش را مستقیم از درگاه می‌پرسد */
export async function recheckPayment(body: { orderNo: string; t?: string | null } | { invoiceId: string }) {
  let res: Response;
  try {
    res = await fetch("/api/payments/aqayepardakht/recheck", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error("ارتباط با سرور برقرار نشد");
  }
  const data = (await res.json().catch(() => ({}))) as {
    error?: string;
    paid?: boolean;
    pending?: boolean;
    amount?: number;
    order?: PublicOrder;
  };
  if (!res.ok) throw new Error(data.error || "بررسی پرداخت انجام نشد");
  return { paid: Boolean(data.paid), pending: Boolean(data.pending), order: data.order, amount: data.amount };
}

/**
 * وقتی کاربر از صفحهٔ درگاه «برگشت» می‌زند، مرورگر صفحه را از bfcache با همان
 * state قبلی (دکمهٔ «در حال انتقال…» قفل) برمی‌گرداند. این تابع با رویداد
 * pageshow آن قفل را باز می‌کند.
 */
export function onPageRestore(cb: () => void) {
  const handler = (e: PageTransitionEvent) => {
    if (e.persisted) cb();
  };
  window.addEventListener("pageshow", handler);
  return () => window.removeEventListener("pageshow", handler);
}
