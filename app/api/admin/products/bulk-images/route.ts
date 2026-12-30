import { NextResponse } from "next/server";
import { adminErrorResponse, requireCan, requireStaff } from "@/lib/admin-auth";
import { invalidateStoreCache } from "@/lib/catalog-server";
import { PRODUCT_IMAGES_MAX, storedProductImages } from "@/lib/product-image";
import { deleteStoredProductImage, isUploadedProductImage } from "@/lib/product-image-server";
import { Product } from "@/models/Product";

export const runtime = "nodejs";

type Item = { id?: unknown; urls?: unknown; mode?: unknown };

/**
 * عکس گروهی: عکس‌ها قبلا با /api/admin/products/image آپلود شده‌اند؛ این‌جا
 * فقط به محصول‌ها وصل می‌شوند.
 *   { items: [{ id, urls: [...], mode: "replace" | "append" }] } → { updated, missing }
 */
export async function POST(req: Request) {
  try {
    const user = await requireStaff();
    requireCan(user, "products");
    const body = (await req.json().catch(() => null)) as { items?: Item[] } | null;
    const items = Array.isArray(body?.items) ? body!.items.slice(0, 200) : [];
    if (!items.length) return NextResponse.json({ error: "عکسی برای ثبت نیامده" }, { status: 400 });

    const clean = items
      .map((it) => ({
        id: String(it.id || "").trim(),
        mode: it.mode === "append" ? ("append" as const) : ("replace" as const),
        urls: (Array.isArray(it.urls) ? it.urls : []).map((u) => String(u || "").trim()).filter((u) => isUploadedProductImage(u)),
      }))
      .filter((it) => it.id && it.urls.length);

    const docs = await Product.collection
      .find({ id: { $in: clean.map((c) => c.id) } }, { projection: { id: 1, image: 1, images: 1 } })
      .toArray();
    const byId = new Map(docs.map((d) => [String(d.id), d]));
    let updated = 0;
    const missing: string[] = [];
    for (const it of clean) {
      const d = byId.get(it.id);
      if (!d) {
        missing.push(it.id);
        await Promise.all(it.urls.map((u) => deleteStoredProductImage(u)));
        continue;
      }
      const prev = storedProductImages({ id: it.id, image: d.image as string, images: d.images as string[] });
      const next = (it.mode === "append" ? [...prev, ...it.urls.filter((u) => !prev.includes(u))] : it.urls).slice(0, PRODUCT_IMAGES_MAX);
      if (it.mode === "replace") {
        await Promise.all(prev.filter((u) => !next.includes(u)).map((u) => deleteStoredProductImage(u)));
      }
      await Product.collection.updateOne({ _id: d._id }, { $set: { images: next, image: next[0] || "", updatedAt: new Date() } });
      updated++;
    }
    if (updated) invalidateStoreCache();
    return NextResponse.json({ updated, missing });
  } catch (err) {
    return adminErrorResponse(err);
  }
}
