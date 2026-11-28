import { NextResponse } from "next/server";
import { getAuthSession } from "@/lib/session";
import { OrderError, recheckOrderPayment, RECHECK_COOLDOWN_MS } from "@/lib/order-server";
import { finalizeTopup, WalletError } from "@/lib/wallet-server";
import { AqayepardakhtError } from "@/lib/aqayepardakht";
import { dbConnect } from "@/lib/mongodb";
import { WalletTopup } from "@/models/Wallet";
import { paymentLog } from "@/lib/payment-log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const topupCheckedAt = new Map<string, number>();

/**
 * «بررسی دوبارهٔ پرداخت» از سمت مشتری: وضعیت آخرین تراکنش را مستقیم از درگاه
 * می‌پرسد (verify). برای وقتی که بازگشت از درگاه قطع شده یا تایید با خطای
 * ارتباطی مانده. هیچ ورودی کاربر به‌جز شناسهٔ سفارش/شارژ پذیرفته نمی‌شود؛
 * مبلغ و transid از دیتابیس خوانده می‌شوند.
 *
 *   { orderNo, t? }  → سفارش (با ورود یا viewToken)
 *   { invoiceId }    → شارژ کیف پول (فقط صاحب حساب)
 */
export async function POST(req: Request) {
  let body: { orderNo?: unknown; t?: unknown; invoiceId?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "درخواست نامعتبر است" }, { status: 400 });
  }
  const session = await getAuthSession();
  const user = session?.user?.id && session.user.phone ? { id: session.user.id, phone: session.user.phone } : null;

  try {
    const orderNo = String(body.orderNo || "").trim().slice(0, 40);
    if (orderNo) {
      const token = String(body.t || "").trim().slice(0, 64) || null;
      const r = await recheckOrderPayment(orderNo, { user, token });
      return NextResponse.json({ order: r.order, paid: r.paid, pending: r.pending });
    }

    const invoiceId = String(body.invoiceId || "").trim().slice(0, 40);
    if (invoiceId) {
      if (!user) return NextResponse.json({ error: "ابتدا وارد حساب شوید" }, { status: 401 });
      await dbConnect();
      const t = await WalletTopup.findOne({ invoiceId, userId: user.id });
      if (!t) return NextResponse.json({ error: "درخواست شارژ پیدا نشد" }, { status: 404 });
      if (t.status === "paid") return NextResponse.json({ paid: true, pending: false, amount: t.amount });
      if (!t.transid) return NextResponse.json({ error: "این درخواست هیچ‌وقت به درگاه نرسیده است" }, { status: 400 });
      const last = topupCheckedAt.get(invoiceId) || 0;
      if (Date.now() - last < RECHECK_COOLDOWN_MS) {
        return NextResponse.json({ error: "چند ثانیه بعد دوباره بررسی کنید" }, { status: 429 });
      }
      if (topupCheckedAt.size > 5000) topupCheckedAt.clear(); // حافظه محدود بماند
      topupCheckedAt.set(invoiceId, Date.now());
      const r = await finalizeTopup({ transid: t.transid, status: "1", force: true });
      return NextResponse.json({ paid: r.paid, pending: r.pending, amount: r.topup.amount });
    }

    return NextResponse.json({ error: "شناسهٔ سفارش یا شارژ لازم است" }, { status: 400 });
  } catch (err) {
    if (err instanceof OrderError || err instanceof WalletError || err instanceof AqayepardakhtError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    paymentLog("error", "recheck.error", { message: err instanceof Error ? err.message : "" });
    return NextResponse.json({ error: "بررسی پرداخت انجام نشد" }, { status: 500 });
  }
}
