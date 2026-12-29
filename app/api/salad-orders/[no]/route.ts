import { NextResponse } from "next/server";
import { SALAD_BAR_ENABLED } from "@/lib/features";
import { getAuthSession } from "@/lib/session";
import { OrderError } from "@/lib/order-server";
import { getSaladOrderForViewer } from "@/lib/salad-order-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** وضعیت یک سفارش سالاد از دید سرور (با ورود، یا ?t=viewToken) */
export async function GET(req: Request, { params }: { params: { no: string } }) {
  if (!SALAD_BAR_ENABLED) return NextResponse.json({ error: "یافت نشد" }, { status: 404 });
  const session = await getAuthSession();
  const user = session?.user?.id && session.user.phone ? { id: session.user.id, phone: session.user.phone } : null;
  const token = (new URL(req.url).searchParams.get("t") || "").trim().slice(0, 64) || null;
  try {
    const order = await getSaladOrderForViewer(decodeURIComponent(params.no).slice(0, 40), { user, token });
    return NextResponse.json({ order });
  } catch (err) {
    if (err instanceof OrderError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(err);
    return NextResponse.json({ error: "خواندن سفارش انجام نشد" }, { status: 500 });
  }
}
