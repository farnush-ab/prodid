import { NextResponse } from "next/server";
import { SALAD_BAR_ENABLED } from "@/lib/features";
import { getAuthSession } from "@/lib/session";
import { OrderError } from "@/lib/order-server";
import {
  SaladPaymentStartError,
  listSaladOrdersForUser,
  placeSaladOrder,
  type CreateSaladOrderInput,
} from "@/lib/salad-order-server";
import { AqayepardakhtError } from "@/lib/aqayepardakht";

export const runtime = "nodejs";

function appUrlFrom(req: Request) {
  const env = (process.env.NEXTAUTH_URL || "").replace(/\/$/, "");
  if (env) return env;
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
  const proto = req.headers.get("x-forwarded-proto") || "http";
  return host ? `${proto}://${host}` : "http://localhost:3000";
}

/** سفارش‌های پروفیت مشتری واردشده (برای «سفارش‌های من») → { orders } */
export async function GET() {
  if (!SALAD_BAR_ENABLED) return NextResponse.json({ error: "یافت نشد" }, { status: 404 });
  const session = await getAuthSession();
  if (!session?.user?.id || !session.user.phone) {
    return NextResponse.json({ error: "وارد حساب نشده‌اید" }, { status: 401 });
  }
  try {
    const orders = await listSaladOrdersForUser({ id: session.user.id, phone: session.user.phone });
    return NextResponse.json({ orders });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: "خواندن سفارش‌ها انجام نشد" }, { status: 500 });
  }
}

/**
 * ثبت سفارش سالاد. با pay: "online" همان لحظه تراکنش درگاه ساخته می‌شود و
 * paymentUrl برمی‌گردد؛ مرورگر مستقیم به درگاه می‌رود.
 *   → { order, paymentUrl }   (paymentUrl خالی = درگاه لازم نیست)
 */
export async function POST(req: Request) {
  if (!SALAD_BAR_ENABLED) return NextResponse.json({ error: "یافت نشد" }, { status: 404 });
  let body: CreateSaladOrderInput;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "درخواست نامعتبر است" }, { status: 400 });
  }

  const session = await getAuthSession();
  const user =
    session?.user?.id && session.user.phone ? { id: session.user.id, phone: session.user.phone } : null;

  try {
    const result = await placeSaladOrder(body, user, appUrlFrom(req));
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof SaladPaymentStartError) {
      // سفارش ثبت شده ولی درگاه باز نشد: سفارش را برمی‌گردانیم تا دوباره ساخته نشود
      return NextResponse.json({ error: err.message, order: err.order }, { status: err.status });
    }
    if (err instanceof OrderError || err instanceof AqayepardakhtError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error(err);
    return NextResponse.json({ error: "ثبت سفارش سالاد انجام نشد" }, { status: 500 });
  }
}
