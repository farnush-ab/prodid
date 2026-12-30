import { NextResponse } from "next/server";
import { adminErrorResponse, requireCan, requireStaff } from "@/lib/admin-auth";
import { applyProductImport, previewProductImport } from "@/lib/product-import-server";

export const runtime = "nodejs";

/**
 * ورود محصولات از اکسل. ردیف‌ها در مرورگر از فایل خوانده می‌شوند و این‌جا
 * با کاتالوگ سنجیده می‌شوند.
 *   { rows, apply: false }  → پیش‌نمایش (چیزی ذخیره نمی‌شود)
 *   { rows, apply: true, createCategories } → ذخیره
 */
export async function POST(req: Request) {
  try {
    const user = await requireStaff();
    requireCan(user, "products");
    const body = (await req.json().catch(() => null)) as { rows?: unknown; apply?: boolean; createCategories?: boolean } | null;
    if (!body) return NextResponse.json({ error: "درخواست نامعتبر است" }, { status: 400 });
    if (body.createCategories) requireCan(user, "categories");
    const plan = body.apply
      ? await applyProductImport(body.rows, { createCategories: !!body.createCategories })
      : await previewProductImport(body.rows);
    return NextResponse.json({ plan });
  } catch (err) {
    return adminErrorResponse(err);
  }
}
