import { NextResponse } from "next/server";
import { finalizeAqayepardakhtOrder, OrderError } from "@/lib/order-server";
import { finalizeTopup, isTopupInvoice, isTopupTransid, WalletError } from "@/lib/wallet-server";
import { AqayepardakhtError, parseAqpCallback } from "@/lib/aqayepardakht";
import { paymentLog } from "@/lib/payment-log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/* آقای پرداخت بعد از پرداخت کاربر را به این آدرس برمی‌گرداند (GET یا فرم POST):
     transid, tracking_number, status ("1" موفق), invoice_id, cardnumber
   invoice_id که با W شروع شود شارژ کیف پول است، بقیه شماره سفارش (PD…).

   هیچ‌کدام از این پارامترها قابل اعتماد نیستند: فقط برای پیدا کردن تراکنش به
   کار می‌روند و «پرداخت شد» را فقط verify سمت سرور ثابت می‌کند. */

function appUrlFrom(req: Request) {
  const env = (process.env.NEXTAUTH_URL || "").replace(/\/$/, "");
  if (env) return env;
  return new URL(req.url).origin;
}

function redirect(req: Request, path: string) {
  // 303 تا مرورگر بعد از POST درگاه، صفحه را با GET باز کند
  const res = NextResponse.redirect(new URL(path, appUrlFrom(req)), 303);
  res.headers.set("Cache-Control", "no-store");
  return res;
}

async function readParams(req: Request): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  new URL(req.url).searchParams.forEach((v, k) => (out[k] = v));
  if (req.method === "POST") {
    try {
      const ct = req.headers.get("content-type") || "";
      if (ct.includes("application/json")) {
        const j = (await req.json()) as Record<string, unknown>;
        for (const [k, v] of Object.entries(j)) out[k] = String(v ?? "");
      } else {
        const form = await req.formData();
        form.forEach((v, k) => (out[k] = typeof v === "string" ? v : ""));
      }
    } catch {
      /* بدنهٔ خراب: با همان پارامترهای آدرس ادامه می‌دهیم */
    }
  }
  return out;
}

async function handle(req: Request) {
  const { transid, invoiceId, status, trackingNumber, cardNumber } = parseAqpCallback(await readParams(req));

  if (!transid && !invoiceId) {
    paymentLog("warn", "callback.missing_params", { source: req.method });
    return redirect(req, "/checkout?pay=failed");
  }

  if (isTopupInvoice(invoiceId) || (!invoiceId && (await isTopupTransid(transid)))) {
    try {
      const { paid, pending, topup } = await finalizeTopup({ transid, invoiceId, status, trackingNumber, cardNumber });
      const q = new URLSearchParams({ wallet: paid ? "ok" : pending ? "pending" : "failed", amount: String(topup.amount) });
      return redirect(req, `/account?${q.toString()}`);
    } catch (err) {
      if (!(err instanceof WalletError) && !(err instanceof AqayepardakhtError)) {
        paymentLog("error", "callback.error", { kind: "topup", invoiceId, transid, message: err instanceof Error ? err.message : "" });
      }
      return redirect(req, "/account?wallet=failed");
    }
  }

  try {
    const { order, paid, pending } = await finalizeAqayepardakhtOrder({ transid, invoiceId, status, trackingNumber });
    if (order.kind === "salad") {
      // سفارش سالاد بار: برگشت به همان صفحه که نتیجه را از سرور می‌خواند
      const sq = new URLSearchParams({ order: order.orderNo, pay: paid ? "ok" : pending ? "pending" : "failed" });
      if (order.viewToken) sq.set("t", order.viewToken);
      return redirect(req, `/salad-bar?${sq.toString()}`);
    }
    const q = new URLSearchParams();
    if (paid) {
      q.set("done", "1");
      q.set("paid", "1");
    } else q.set("pay", pending ? "pending" : "failed");
    q.set("no", order.orderNo);
    if (order.viewToken) q.set("t", order.viewToken);
    return redirect(req, `/checkout?${q.toString()}`);
  } catch (err) {
    if (!(err instanceof OrderError) && !(err instanceof AqayepardakhtError)) {
      paymentLog("error", "callback.error", { kind: "order", invoiceId, transid, message: err instanceof Error ? err.message : "" });
    }
    return redirect(req, "/checkout?pay=failed");
  }
}

export async function POST(req: Request) {
  return handle(req);
}

export async function GET(req: Request) {
  return handle(req);
}
