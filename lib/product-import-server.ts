import { Product } from "@/models/Product";
import { Category } from "@/models/Category";
import { invalidateStoreCache } from "@/lib/catalog-server";
import { slugifyId } from "@/lib/admin-format";
import {
  IMPORT_MAX_ROWS,
  SALE_LABEL_FA,
  normText,
  parseBoolCell,
  parsePriceCell,
  parseSaleCell,
  type ImportChange,
  type ImportPlan,
  type RawImportRow,
} from "@/lib/product-import";

export class ImportError extends Error {
  status = 400;
}

const ID_RE = /^[a-zA-Z0-9\u0600-\u06FF_-]+$/;
const fmt = (n: number | null) => (n === null ? "استعلامی" : n.toLocaleString("fa-IR"));
const yesNo = (b: boolean) => (b ? "بله" : "خیر");

type Existing = {
  id: string;
  name: string;
  cat: string;
  price: number | null;
  sale: "w" | "u";
  available: boolean;
  desc: string;
  badge: string;
  variants?: unknown[];
};

type Op =
  | { kind: "update"; id: string; set: Record<string, unknown> }
  | { kind: "create"; doc: Record<string, unknown>; catKey: string };

function cleanId(raw: string): string {
  return raw.trim().replace(/\s+/g, "-").slice(0, 48);
}

/** ردیف‌های اکسل را با کاتالوگ فعلی می‌سنجد؛ چیزی ذخیره نمی‌کند */
async function buildPlan(rawRows: unknown): Promise<{ plan: ImportPlan; ops: Op[] }> {
  if (!Array.isArray(rawRows)) throw new ImportError("ردیف‌های فایل نرسید");
  if (rawRows.length > IMPORT_MAX_ROWS) {
    throw new ImportError(`حداکثر ${IMPORT_MAX_ROWS.toLocaleString("fa-IR")} ردیف در هر بار؛ فایل را چند تکه کنید`);
  }
  const rows = rawRows.map((r) => {
    const o = (r || {}) as Record<string, unknown>;
    const s = (k: string, max: number) => String(o[k] ?? "").trim().slice(0, max);
    return {
      row: Number(o.row) || 0,
      id: s("id", 64),
      name: s("name", 200),
      cat: s("cat", 80),
      price: s("price", 40),
      sale: s("sale", 40),
      available: s("available", 20),
      desc: s("desc", 2000),
      badge: s("badge", 60),
    } satisfies RawImportRow & Record<string, unknown>;
  });

  const [products, categories] = await Promise.all([
    Product.find({}, { id: 1, name: 1, cat: 1, price: 1, sale: 1, available: 1, desc: 1, badge: 1, variants: 1 }).lean<Existing[]>(),
    Category.find({}, { id: 1, name: 1 }).lean<{ id: string; name: string }[]>(),
  ]);
  const byId = new Map(products.map((p) => [p.id.toLowerCase(), p]));
  const byName = new Map<string, Existing[]>();
  for (const p of products) {
    const k = normText(p.name);
    byName.set(k, [...(byName.get(k) || []), p]);
  }
  const catByKey = new Map<string, { id: string; name: string }>();
  for (const c of categories) {
    catByKey.set(normText(c.name), c);
    catByKey.set(normText(c.id), c);
  }
  const catNameOf = (id: string) => categories.find((c) => c.id === id)?.name || id;

  const plan: ImportPlan = { updates: [], creates: [], unchanged: 0, errors: [], missingCategories: [] };
  const ops: Op[] = [];
  const missingCats = new Map<string, string>();
  const touched = new Set<string>();
  const newIds = new Set<string>();
  const err = (row: number, message: string) => plan.errors.push({ row, message });

  for (const r of rows) {
    const price = parsePriceCell(r.price);
    const sale = parseSaleCell(r.sale);
    const available = parseBoolCell(r.available);
    if (Number.isNaN(price)) {
      err(r.row, `قیمت «${r.price}» عدد نیست`);
      continue;
    }
    if (sale === null) {
      err(r.row, `نحوهٔ فروش «${r.sale}» شناخته نشد؛ «وزنی» یا «بسته‌ای» بنویسید`);
      continue;
    }
    if (available === null) {
      err(r.row, `ستون موجود «${r.available}» باید «بله» یا «خیر» باشد`);
      continue;
    }
    let catId: string | undefined;
    if (r.cat) {
      const c = catByKey.get(normText(r.cat));
      if (c) catId = c.id;
      else missingCats.set(normText(r.cat), r.cat);
    }

    /* پیدا کردن محصول موجود */
    let target: Existing | undefined;
    if (r.id) target = byId.get(cleanId(r.id).toLowerCase());
    // شناسه‌ای که نیست ولی نامش دقیقا یک محصول موجود است: همان را به‌روز کن، نه نسخهٔ تکراری
    if (!target && r.name) {
      const same = byName.get(normText(r.name)) || [];
      if (same.length > 1) {
        err(r.row, `چند محصول با نام «${r.name}» هست؛ شناسه را بنویسید`);
        continue;
      }
      target = same[0];
    }

    if (target) {
      if (touched.has(target.id)) {
        err(r.row, `محصول «${target.name}» دو بار در فایل آمده است`);
        continue;
      }
      touched.add(target.id);
      if (r.cat && !catId) {
        err(r.row, `دسته‌بندی «${r.cat}» در فروشگاه نیست`);
        continue;
      }
      const set: Record<string, unknown> = {};
      const changes: ImportChange[] = [];
      const name = r.name.slice(0, 80);
      if (name && name !== target.name) {
        set.name = name;
        changes.push({ field: "name", from: target.name, to: name });
      }
      if (catId && catId !== target.cat) {
        set.cat = catId;
        changes.push({ field: "cat", from: catNameOf(target.cat), to: catNameOf(catId) });
      }
      if (price !== undefined && price !== (target.price ?? null)) {
        if (target.variants?.length) {
          err(r.row, `«${target.name}» چند گونه (مثلا وزن‌های مختلف) دارد؛ قیمتش را از فرم محصول عوض کنید`);
          continue;
        }
        set.price = price;
        changes.push({ field: "price", from: fmt(target.price ?? null), to: fmt(price) });
      }
      if (sale && sale !== target.sale) {
        set.sale = sale;
        changes.push({ field: "sale", from: SALE_LABEL_FA[target.sale], to: SALE_LABEL_FA[sale] });
      }
      if (available !== undefined && available !== target.available) {
        set.available = available;
        changes.push({ field: "available", from: yesNo(target.available), to: yesNo(available) });
      }
      const desc = r.desc.slice(0, 800);
      if (desc && desc !== (target.desc || "")) {
        set.desc = desc;
        changes.push({ field: "desc", from: target.desc || "—", to: desc });
      }
      const badge = r.badge.slice(0, 24);
      if (badge && badge !== (target.badge || "")) {
        set.badge = badge;
        changes.push({ field: "badge", from: target.badge || "—", to: badge });
      }
      if (!changes.length) {
        plan.unchanged++;
        continue;
      }
      plan.updates.push({ row: r.row, id: target.id, name: target.name, changes });
      ops.push({ kind: "update", id: target.id, set });
      continue;
    }

    /* محصول تازه */
    if (!r.name) {
      err(r.row, r.id ? `محصولی با شناسهٔ «${r.id}» نیست و نام هم ندارد` : "نام محصول خالی است");
      continue;
    }
    if (!r.cat) {
      err(r.row, `«${r.name}» محصول تازه است؛ دسته‌بندی‌اش را بنویسید`);
      continue;
    }
    if (!sale) {
      err(r.row, `«${r.name}» محصول تازه است؛ نحوهٔ فروش (وزنی یا بسته‌ای) را بنویسید`);
      continue;
    }
    let id = r.id ? cleanId(r.id) : "";
    if (id && !ID_RE.test(id)) {
      err(r.row, `شناسهٔ «${r.id}» فقط می‌تواند حرف، عدد، - و _ داشته باشد`);
      continue;
    }
    if (!id) {
      do id = slugifyId(r.name, "p");
      while (byId.has(id.toLowerCase()) || newIds.has(id.toLowerCase()));
    }
    if (newIds.has(id.toLowerCase())) {
      err(r.row, `شناسهٔ «${id}» در فایل تکراری است`);
      continue;
    }
    const sameNew = plan.creates.find((c) => normText(c.name) === normText(r.name) && !r.id);
    if (sameNew) {
      err(r.row, `«${r.name}» دو بار در فایل آمده است`);
      continue;
    }
    newIds.add(id.toLowerCase());
    const name = r.name.slice(0, 80);
    plan.creates.push({ row: r.row, id, name, cat: catId ? catNameOf(catId) : r.cat, price: price ?? null, sale });
    ops.push({
      kind: "create",
      catKey: normText(r.cat),
      doc: {
        id,
        name,
        cat: catId || "",
        price: price ?? null,
        sale,
        ic: "box",
        image: "",
        images: [],
        desc: r.desc.slice(0, 800),
        badge: r.badge.slice(0, 24),
        available: available ?? true,
        variants: [],
      },
    });
  }
  plan.missingCategories = Array.from(missingCats.values());
  return { plan, ops };
}

export async function previewProductImport(rows: unknown): Promise<ImportPlan> {
  return (await buildPlan(rows)).plan;
}

/**
 * اعمال فایل. ردیف‌های خطادار کنار گذاشته می‌شوند و بقیه ذخیره می‌شوند.
 * createCategories: دسته‌های ناموجود ساخته شوند (وگرنه محصول تازهٔ آن دسته‌ها رد می‌شود).
 */
export async function applyProductImport(
  rows: unknown,
  opts: { createCategories?: boolean } = {}
): Promise<ImportPlan & { createdCategories: number }> {
  const { plan, ops } = await buildPlan(rows);
  let createdCategories = 0;
  const catIdByKey = new Map<string, string>();

  if (plan.missingCategories.length) {
    if (opts.createCategories) {
      const existingCount = await Category.countDocuments();
      const docs = plan.missingCategories.map((name, i) => ({
        id: slugifyId(name, "cat"),
        name: name.slice(0, 60),
        ic: "box",
        soon: false,
        image: "",
        sort: existingCount + i + 1,
      }));
      await Category.insertMany(docs);
      createdCategories = docs.length;
      docs.forEach((d) => catIdByKey.set(normText(d.name), d.id));
    }
  }

  const updates = ops.filter((o): o is Extract<Op, { kind: "update" }> => o.kind === "update");
  const creates = ops
    .filter((o): o is Extract<Op, { kind: "create" }> => o.kind === "create")
    .filter((o) => {
      if (o.doc.cat) return true;
      const id = catIdByKey.get(o.catKey);
      if (id) {
        o.doc.cat = id;
        return true;
      }
      return false;
    });
  // محصول تازه‌ای که دسته‌اش ساخته نشد در پیش‌نمایش «ساخته می‌شود» بود؛ حالا خطاست
  const skipped = plan.creates.filter((c) => !creates.some((o) => o.doc.id === c.id));
  for (const s of skipped) plan.errors.push({ row: s.row, message: `دسته‌بندی «${s.cat}» در فروشگاه نیست` });
  plan.creates = plan.creates.filter((c) => creates.some((o) => o.doc.id === c.id));

  if (updates.length) {
    await Product.bulkWrite(
      updates.map((u) => ({ updateOne: { filter: { id: u.id }, update: { $set: u.set } } })),
      { ordered: false }
    );
  }
  if (creates.length) {
    const base = await Product.countDocuments();
    await Product.insertMany(
      creates.map((c, i) => ({ ...c.doc, sort: base + i + 1 })),
      { ordered: false }
    );
  }
  if (updates.length || creates.length || createdCategories) invalidateStoreCache();
  plan.errors.sort((a, b) => a.row - b.row);
  return { ...plan, createdCategories };
}
