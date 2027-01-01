/* ---------------- ورود و خروج محصولات با اکسل (مشترک کلاینت و سرور) ----------------
   یک فایل اکسل با همین ستون‌ها هم خروجی پنل است و هم ورودی‌اش: ادمین
   «خروجی اکسل» می‌گیرد، قیمت‌ها را عوض می‌کند یا ردیف تازه پایینش اضافه
   می‌کند و همان فایل را برمی‌گرداند.

   قاعدهٔ پیدا کردن محصول: اول «شناسه»، اگر خالی بود «نام دقیق». اگر هیچ‌کدام
   پیدا نشد، ردیف یک محصول تازه است. خانهٔ خالی یعنی «همان قبلی بماند». */

export const IMPORT_MAX_ROWS = 5000;

export type ImportField = "id" | "name" | "cat" | "price" | "sale" | "available" | "desc" | "badge";

export const IMPORT_COLUMNS: { field: ImportField; title: string; width: number; hint: string }[] = [
  { field: "id", title: "شناسه", width: 22, hint: "برای محصول موجود پر بماند؛ برای محصول تازه خالی یا کد دلخواه" },
  { field: "name", title: "نام محصول", width: 34, hint: "لازم" },
  { field: "cat", title: "دسته‌بندی", width: 22, hint: "نام دسته، دقیقا مثل پنل" },
  { field: "price", title: "قیمت (تومان)", width: 16, hint: "وزنی: قیمت هر کیلو؛ بسته‌ای: قیمت هر بسته؛ «استعلامی» = قیمت روی تماس" },
  { field: "sale", title: "نحوهٔ فروش", width: 14, hint: "وزنی یا بسته‌ای" },
  { field: "available", title: "موجود", width: 10, hint: "بله یا خیر" },
  { field: "desc", title: "توضیحات", width: 44, hint: "" },
  { field: "badge", title: "برچسب", width: 14, hint: "مثل «پرفروش»" },
];

/* سرستون‌هایی که از اکسل‌های دیگر (حسابداری، انبار) هم می‌شناسیم */
const HEADER_ALIASES: Record<ImportField, string[]> = {
  id: ["شناسه", "کد", "کد محصول", "کد کالا", "id", "sku", "code"],
  name: ["نام محصول", "نام", "نام کالا", "عنوان", "شرح کالا", "name", "title"],
  cat: ["دسته‌بندی", "دسته بندی", "دسته", "گروه", "گروه کالا", "category", "cat"],
  price: ["قیمت (تومان)", "قیمت", "قیمت تومان", "قیمت فروش", "price"],
  sale: ["نحوهٔ فروش", "نحوه فروش", "نوع فروش", "نحوه قیمت گذاری", "نحوهٔ قیمت‌گذاری", "واحد", "sale", "unit"],
  available: ["موجود", "موجودی", "وضعیت", "available"],
  desc: ["توضیحات", "توضیح", "description", "desc"],
  badge: ["برچسب", "badge"],
};

/** یکسان‌سازی متن فارسی برای مقایسه: ی/ي، ک/ك، نیم‌فاصله، فاصلهٔ اضافه، حروف کوچک لاتین */
export function normText(s: unknown): string {
  return String(s ?? "")
    .replace(/[\u064A\u0649]/g, "ی")
    .replace(/\u0643/g, "ک")
    .replace(/[\u0623\u0625\u0622]/g, "ا")
    .replace(/\u0629/g, "ه")
    .replace(/[\u200C\u200D\u200E\u200F\u00A0\u064B-\u065F\u0670]/g, " ")
    .replace(/ـ/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** ارقام فارسی و عربی → لاتین */
export function enDigits(s: string): string {
  return s
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660));
}

const HEADER_INDEX: Map<string, ImportField> = (() => {
  const m = new Map<string, ImportField>();
  for (const [field, names] of Object.entries(HEADER_ALIASES) as [ImportField, string[]][]) {
    for (const n of names) m.set(normText(n), field);
  }
  return m;
})();

/** خانهٔ خام اکسل → رشته (برای اعداد، بدون نماد علمی) */
function cellText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : String(v);
  if (typeof v === "boolean") return v ? "بله" : "خیر";
  if (v instanceof Date) return v.toISOString();
  return String(v).trim();
}

export type RawImportRow = { row: number } & Partial<Record<ImportField, string>>;

/**
 * جدول دوبعدی (خروجی read-excel-file یا CSV) → ردیف‌های قابل ارسال به سرور.
 * ردیف سرستون باید در ۵ ردیف اول باشد و دست‌کم ستون «نام» را داشته باشد.
 */
export function rowsFromSheet(sheet: unknown[][]): { rows: RawImportRow[]; missing: string[]; unknownHeaders: string[] } {
  let headerAt = -1;
  let map: (ImportField | null)[] = [];
  for (let i = 0; i < Math.min(5, sheet.length); i++) {
    const cand = (sheet[i] || []).map((c) => HEADER_INDEX.get(normText(cellText(c))) || null);
    if (cand.includes("name")) {
      headerAt = i;
      map = cand;
      break;
    }
  }
  if (headerAt < 0) return { rows: [], missing: ["نام محصول"], unknownHeaders: [] };
  const unknownHeaders = (sheet[headerAt] || [])
    .map((c, i) => (map[i] ? "" : cellText(c)))
    .filter(Boolean);
  const rows: RawImportRow[] = [];
  for (let i = headerAt + 1; i < sheet.length; i++) {
    const r = sheet[i] || [];
    const out: RawImportRow = { row: i + 1 };
    let any = false;
    map.forEach((field, ci) => {
      if (!field || out[field] !== undefined) return;
      const t = cellText(r[ci]);
      if (t) any = true;
      out[field] = t;
    });
    if (any) rows.push(out);
  }
  return { rows, missing: [], unknownHeaders };
}

/** CSV ساده (با کوتیشن) → جدول دوبعدی؛ برای خروجی برنامه‌های حسابداری */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, "");
  const firstLine = src.split(/\r?\n/, 1)[0] || "";
  const delim = (firstLine.match(/;/g) || []).length > (firstLine.match(/,/g) || []).length ? ";" : firstLine.includes("\t") && !firstLine.includes(",") ? "\t" : ",";
  const out: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let q = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (q) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else q = false;
      } else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cell);
      out.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell || row.length) {
    row.push(cell);
    out.push(row);
  }
  return out;
}

/* ---------- تفسیر مقدار هر خانه ---------- */

export function parseSaleCell(s: string): "w" | "u" | null | undefined {
  const t = normText(s);
  if (!t) return undefined;
  if (/^(وزنی|کیلویی|کیلوئی|کیلو|کیلوگرم|گرمی|فله|w|kg|weight)$/.test(t)) return "w";
  if (/^(بسته ای|بسته‌ای|بسته|عددی|عدد|دانه ای|تعدادی|بسته بندی|u|unit|pack)$/.test(t.replace(/\u200c/g, " "))) return "u";
  return null;
}

export function parseBoolCell(s: string): boolean | null | undefined {
  const t = normText(s);
  if (!t) return undefined;
  if (/^(بله|بلی|آره|اره|هست|موجود|دارد|فعال|true|yes|1|✓|✔)$/.test(t)) return true;
  if (/^(خیر|نه|نیست|ناموجود|ندارد|غیرفعال|false|no|0|✗|×)$/.test(t)) return false;
  return null;
}

/** undefined = خالی (دست نزن)، null = استعلامی، NaN = نامعتبر */
export function parsePriceCell(s: string): number | null | undefined {
  const raw = enDigits(String(s || "")).trim();
  if (!raw) return undefined;
  if (/استعلام|تماس|توافقی/.test(raw)) return null;
  const cleaned = raw.replace(/تومان|ریال|[,٬،\s]/g, "");
  if (!/^\d+(\.\d+)?$/.test(cleaned)) return NaN;
  const n = Math.round(Number(cleaned));
  return Number.isFinite(n) && n >= 0 && n <= 10_000_000_000 ? n : NaN;
}

/* ---------- پیش‌نمایش و نتیجه (پاسخ سرور) ---------- */

export type ImportChange = { field: ImportField; from: string; to: string };

export type ImportPlan = {
  updates: { row: number; id: string; name: string; changes: ImportChange[] }[];
  creates: { row: number; id: string; name: string; cat: string; price: number | null; sale: "w" | "u" }[];
  unchanged: number;
  errors: { row: number; message: string }[];
  /** دسته‌هایی که در اکسل آمده‌اند ولی در فروشگاه نیستند */
  missingCategories: string[];
};

export const SALE_LABEL_FA: Record<"w" | "u", string> = { w: "وزنی", u: "بسته‌ای" };

/** خروجی اکسل: هر محصول یک ردیف با همان ستون‌های ورودی */
export function productsToSheet(
  products: { id: string; name: string; cat: string; price: number | null; sale: "w" | "u"; available: boolean; desc: string; badge: string }[],
  catName: (id: string) => string
): (string | number | null)[][] {
  const header = IMPORT_COLUMNS.map((c) => c.title);
  const rows = products.map((p) => [
    p.id,
    p.name,
    catName(p.cat),
    p.price === null ? "استعلامی" : p.price,
    SALE_LABEL_FA[p.sale],
    p.available ? "بله" : "خیر",
    p.desc || null,
    p.badge || null,
  ]);
  return [header, ...rows];
}
