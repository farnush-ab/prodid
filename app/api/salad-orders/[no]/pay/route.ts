import { NextResponse } from "next/server";
import { SALAD_BAR_ENABLED } from "@/lib/features";
import { getAuthSession } from "@/lib/session";
import { OrderError } from "@/lib/order-server";
import { retrySaladPayment } from "@/lib/salad-order-server";
import { AqayepardakhtError } from "@/lib/aqayepardakht";
import { ZarinpalError } from "@/lib/zarinpal";

export const runtime = "nodejs";

function appUrlFrom(req: Request) {
  const env = (process.env.NEXTAUTH_URL || "").replace(/\/$/, "");
  if (env) return env;
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
  const proto = req.headers.get("x-forwarded-proto") || "http";
  return host ? `${proto}://${host}` : "http://localhost:3000";
}

/** پرداخت دوبارهٔ سفارش سالادی که پرداخت آنلاینش ناموفق مانده → { order, paymentUrl } */
export async function POST(req: Request, { params }: { params: { no: string } }) {
  if (!SALAD_BAR_ENABLED) return NextResponse.json({ error: "یافت نشد" }, { status: 404 });
  const session = await getAuthSession();
  const user = session?.user?.id && session.user.phone ? { id: session.user.id, phone: session.user.phone } : null;
  if (!user) return NextResponse.json({ error: "برای پرداخت آنلاین ابتدا وارد حساب شوید" }, { status: 401 });
  try {
    const result = await retrySaladPayment(decodeURIComponent(params.no).slice(0, 40), user, appUrlFrom(req));
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof OrderError || err instanceof AqayepardakhtError || err instanceof ZarinpalError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error(err);
    return NextResponse.json({ error: "اتصال به درگاه پرداخت انجام نشد" }, { status: 500 });
  }
}
