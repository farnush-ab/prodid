"use client";

import { useMemo, useRef, useState } from "react";
import { AppModal } from "@/components/AppModal";
import { toast } from "@/lib/toast";
import { adminFetch } from "@/lib/admin-client";
import type { Category, Product } from "@/lib/data";
import { PRODUCT_IMAGE_MAX_BYTES, storedProductImages } from "@/lib/product-image";
import {
  IMPORT_COLUMNS,
  IMPORT_MAX_ROWS,
  normText,
  parseCsv,
  productsToSheet,
  rowsFromSheet,
  type ImportPlan,
  type RawImportRow,
} from "@/lib/product-import";

const fa = (n: number) => n.toLocaleString("fa-IR");
const today = () => new Date().toISOString().slice(0, 10);

/* ================= خروجی اکسل ================= */

export async function exportProductsXlsx(products: Product[], categories: Category[]) {
  const { default: writeXlsxFile } = await import("write-excel-file/browser");
  const catName = (id: string) => categories.find((c) => c.id === id)?.name || id;
  const sheet = productsToSheet(products, catName);
  const data = sheet.map((row, i) =>
    i === 0
      ? row.map((v) => ({ value: v as string, fontWeight: "bold" as const, backgroundColor: "#F3E6CF" }))
      : row.map((v) => (v === null ? null : { value: v }))
  );
  await writeXlsxFile(data, {
    sheet: "محصولات",
    columns: IMPORT_COLUMNS.map((c) => ({ width: c.width })),
    rightToLeft: true,
    stickyRowsCount: 1,
  }).toFile(`prodid-products-${today()}.xlsx`);
}

/* ================= ورود از اکسل ================= */

async function readRows(file: File): Promise<RawImportRow[]> {
  const isCsv = /\.(csv|txt)$/i.test(file.name) || file.type === "text/csv";
  let sheet: unknown[][];
  if (isCsv) {
    sheet = parseCsv(await file.text());
  } else if (/\.xlsx$/i.test(file.name)) {
    const { readSheet } = await import("read-excel-file/browser");
    sheet = (await readSheet(file)) as unknown[][];
  } else {
    throw new Error("فایل باید اکسل (.xlsx) یا CSV باشد. فایل .xls قدیمی را در اکسل با «Save As → xlsx» ذخیره کنید.");
  }
  const { rows, missing } = rowsFromSheet(sheet);
  if (missing.length) throw new Error("ستون «نام محصول» در ردیف اول فایل پیدا نشد. از «خروجی اکسل» به‌عنوان نمونه استفاده کنید.");
  if (!rows.length) throw new Error("فایل ردیفی ندارد");
  if (rows.length > IMPORT_MAX_ROWS) throw new Error(`حداکثر ${fa(IMPORT_MAX_ROWS)} ردیف در هر بار`);
  return rows;
}

const FIELD_LABEL: Record<string, string> = {
  name: "نام",
  cat: "دسته",
  price: "قیمت",
  sale: "نحوهٔ فروش",
  available: "موجود",
  desc: "توضیحات",
  badge: "برچسب",
};

const PREVIEW_LIMIT = 60;

export function ExcelImportDialog({
  products,
  categories,
  canCreateCategories,
  onClose,
  onDone,
}: {
  products: Product[];
  categories: Category[];
  canCreateCategories: boolean;
  onClose: () => void;
  onDone: () => Promise<unknown> | void;
}) {
  const [busy, setBusy] = useState(false);
  const [fileName, setFileName] = useState("");
  const [rows, setRows] = useState<RawImportRow[] | null>(null);
  const [plan, setPlan] = useState<ImportPlan | null>(null);
  const [result, setResult] = useState<(ImportPlan & { createdCategories: number }) | null>(null);
  const [createCats, setCreateCats] = useState(false);
  const [error, setError] = useState("");

  async function pick(file: File | undefined) {
    if (!file) return;
    setError("");
    setPlan(null);
    setResult(null);
    setFileName(file.name);
    setBusy(true);
    try {
      const r = await readRows(file);
      setRows(r);
      const data = await adminFetch<{ plan: ImportPlan }>("/api/admin/products/import", {
        method: "POST",
        body: JSON.stringify({ rows: r, apply: false }),
      });
      setPlan(data.plan);
    } catch (e) {
      setRows(null);
      setError(e instanceof Error ? e.message : "خواندن فایل انجام نشد");
    } finally {
      setBusy(false);
    }
  }

  async function apply() {
    if (!rows) return;
    setBusy(true);
    try {
      const data = await adminFetch<{ plan: ImportPlan & { createdCategories: number } }>("/api/admin/products/import", {
        method: "POST",
        body: JSON.stringify({ rows, apply: true, createCategories: createCats }),
      });
      setResult(data.plan);
      await onDone();
      toast("محصولات از اکسل ذخیره شد");
    } catch (e) {
      setError(e instanceof Error ? e.message : "ذخیره انجام نشد");
    } finally {
      setBusy(false);
    }
  }

  const willSave = plan ? plan.updates.length + plan.creates.length : 0;
  const blockedCreates = plan && !createCats ? plan.creates.filter((c) => !categories.some((k) => k.name === c.cat)).length : 0;

  return (
    <AppModal title="ورود محصولات از اکسل" subtitle="به‌روزرسانی قیمت‌ها و ساخت محصول تازه" icon="box" wide onClose={busy ? () => {} : onClose}>
      {result ? (
        <div className="adm-bulk">
          <div className="adm-bulk-sum">
            <div className="adm-bulk-num ok">
              <b>{fa(result.updates.length)}</b>
              <span>محصول به‌روز شد</span>
            </div>
            <div className="adm-bulk-num ok">
              <b>{fa(result.creates.length)}</b>
              <span>محصول تازه ساخته شد</span>
            </div>
            {result.createdCategories ? (
              <div className="adm-bulk-num ok">
                <b>{fa(result.createdCategories)}</b>
                <span>دستهٔ تازه</span>
              </div>
            ) : null}
            <div className={`adm-bulk-num${result.errors.length ? " bad" : ""}`}>
              <b>{fa(result.errors.length)}</b>
              <span>ردیف ذخیره نشد</span>
            </div>
          </div>
          {result.errors.length ? <ErrorList errors={result.errors} /> : null}
          {result.creates.length ? (
            <p className="adm-bulk-note">برای محصولات تازه عکس هم می‌خواهید؟ از دکمهٔ «عکس گروهی» استفاده کنید؛ عکس‌ها با نام محصول جفت می‌شوند.</p>
          ) : null}
          <div className="adm-bulk-foot">
            <button type="button" className="btn btn-primary" onClick={onClose}>
              تمام
            </button>
          </div>
        </div>
      ) : (
        <div className="adm-bulk">
          {!plan ? (
            <>
              <ol className="adm-bulk-steps">
                <li>
                  <b>«خروجی اکسل» بگیرید</b> تا فایل همهٔ محصولات با ستون‌های درست را داشته باشید.
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => exportProductsXlsx(products, categories)}>
                    دانلود خروجی اکسل
                  </button>
                </li>
                <li>
                  <b>قیمت‌ها را عوض کنید</b> یا ردیف تازه پایین فایل اضافه کنید: نام دقیق، دسته‌بندی، قیمت و نحوهٔ فروش (وزنی یا بسته‌ای).
                </li>
                <li>
                  <b>همان فایل را این‌جا بدهید.</b> قبل از ذخیره، همهٔ تغییرها را می‌بینید.
                </li>
              </ol>
              <label className={`adm-drop${busy ? " busy" : ""}`}>
                <input type="file" accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" disabled={busy} onChange={(e) => pick(e.target.files?.[0])} />
                <b>{busy ? "در حال خواندن فایل…" : "انتخاب فایل اکسل"}</b>
                <span>xlsx یا csv · تا {fa(IMPORT_MAX_ROWS)} ردیف</span>
              </label>
              <details className="adm-bulk-cols">
                <summary>ستون‌های فایل</summary>
                <ul>
                  {IMPORT_COLUMNS.map((c) => (
                    <li key={c.field}>
                      <b>{c.title}</b>
                      {c.hint ? ` — ${c.hint}` : ""}
                    </li>
                  ))}
                  <li>خانهٔ خالی یعنی «همان قبلی بماند». محصول با شناسه، و اگر شناسه خالی بود با نام دقیق پیدا می‌شود.</li>
                </ul>
              </details>
            </>
          ) : (
            <>
              <div className="adm-bulk-file">
                فایل: <b>{fileName}</b> · {fa(rows?.length || 0)} ردیف
                <label className="btn btn-ghost btn-sm">
                  فایل دیگر
                  <input type="file" hidden accept=".xlsx,.csv" disabled={busy} onChange={(e) => pick(e.target.files?.[0])} />
                </label>
              </div>
              <div className="adm-bulk-sum">
                <div className="adm-bulk-num">
                  <b>{fa(plan.updates.length)}</b>
                  <span>تغییر محصول موجود</span>
                </div>
                <div className="adm-bulk-num">
                  <b>{fa(plan.creates.length)}</b>
                  <span>محصول تازه</span>
                </div>
                <div className="adm-bulk-num muted">
                  <b>{fa(plan.unchanged)}</b>
                  <span>بدون تغییر</span>
                </div>
                <div className={`adm-bulk-num${plan.errors.length ? " bad" : " muted"}`}>
                  <b>{fa(plan.errors.length)}</b>
                  <span>ردیف خطادار</span>
                </div>
              </div>

              {plan.missingCategories.length ? (
                <div className="adm-bulk-warn">
                  <b>این دسته‌ها در فروشگاه نیستند:</b> {plan.missingCategories.join("، ")}
                  {canCreateCategories ? (
                    <label className="adm-bulk-check">
                      <input type="checkbox" checked={createCats} onChange={(e) => setCreateCats(e.target.checked)} />
                      همین دسته‌ها ساخته شوند
                    </label>
                  ) : null}
                  {!createCats ? <div className="sub">محصولات تازهٔ این دسته‌ها ذخیره نمی‌شوند؛ یا نام دسته را در فایل درست کنید، یا تیک بالا را بزنید.</div> : null}
                </div>
              ) : null}

              {plan.errors.length ? <ErrorList errors={plan.errors} /> : null}

              {plan.updates.length ? (
                <div className="adm-bulk-block">
                  <h4>تغییرها</h4>
                  <div className="adm-table-wrap">
                    <table className="adm-table adm-table-tight">
                      <thead>
                        <tr>
                          <th>ردیف</th>
                          <th>محصول</th>
                          <th>تغییر</th>
                        </tr>
                      </thead>
                      <tbody>
                        {plan.updates.slice(0, PREVIEW_LIMIT).map((u) => (
                          <tr key={u.id}>
                            <td>{fa(u.row)}</td>
                            <td className="adm-cell-main">{u.name}</td>
                            <td>
                              {u.changes.map((c) => (
                                <div key={c.field} className="adm-bulk-change">
                                  {FIELD_LABEL[c.field]}: <s>{c.from}</s> ← <b>{c.to}</b>
                                </div>
                              ))}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {plan.updates.length > PREVIEW_LIMIT ? <p className="adm-bulk-note">و {fa(plan.updates.length - PREVIEW_LIMIT)} تغییر دیگر…</p> : null}
                </div>
              ) : null}

              {plan.creates.length ? (
                <div className="adm-bulk-block">
                  <h4>محصولات تازه</h4>
                  <div className="adm-table-wrap">
                    <table className="adm-table adm-table-tight">
                      <thead>
                        <tr>
                          <th>ردیف</th>
                          <th>نام</th>
                          <th>دسته</th>
                          <th>نحوهٔ فروش</th>
                          <th>قیمت</th>
                        </tr>
                      </thead>
                      <tbody>
                        {plan.creates.slice(0, PREVIEW_LIMIT).map((c) => (
                          <tr key={c.id}>
                            <td>{fa(c.row)}</td>
                            <td className="adm-cell-main">{c.name}</td>
                            <td>{c.cat}</td>
                            <td>{c.sale === "w" ? "وزنی (هر کیلو)" : "بسته‌ای (هر بسته)"}</td>
                            <td className="amount">{c.price === null ? "استعلامی" : `${fa(c.price)} تومان`}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {plan.creates.length > PREVIEW_LIMIT ? <p className="adm-bulk-note">و {fa(plan.creates.length - PREVIEW_LIMIT)} محصول دیگر…</p> : null}
                </div>
              ) : null}

              <div className="adm-bulk-foot">
                <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>
                  انصراف
                </button>
                <button type="button" className="btn btn-primary" disabled={busy || !willSave || willSave === blockedCreates} onClick={apply}>
                  {busy ? "در حال ذخیره…" : willSave ? `ذخیرهٔ ${fa(willSave - blockedCreates)} مورد` : "تغییری برای ذخیره نیست"}
                </button>
              </div>
            </>
          )}
          {error ? <p className="adm-bulk-error">{error}</p> : null}
        </div>
      )}
    </AppModal>
  );
}

function ErrorList({ errors }: { errors: { row: number; message: string }[] }) {
  return (
    <div className="adm-bulk-errors">
      <h4>ردیف‌هایی که ذخیره نمی‌شوند</h4>
      <ul>
        {errors.slice(0, 80).map((e, i) => (
          <li key={i}>
            <b>ردیف {fa(e.row)}:</b> {e.message}
          </li>
        ))}
      </ul>
      {errors.length > 80 ? <p className="adm-bulk-note">و {fa(errors.length - 80)} ردیف دیگر…</p> : null}
    </div>
  );
}

/* ================= عکس گروهی ================= */

const IMG_RE = /\.(jpe?g|png|webp|gif|bmp|avif)$/i;
const MAX_SIDE = 1600;

/** «مرغ-ران (2).jpg» → { key: "مرغ ران", order: 2 } */
function fileKey(name: string): { full: string; base: string; order: number } {
  const stem = name.replace(/\.[^.]+$/, "");
  const full = normText(stem.replace(/[_]+/g, " "));
  const m = stem.match(/^(.*?)[\s_-]*(?:\((\d{1,2})\)|[_-](\d{1,2}))$/);
  if (m && m[1]) return { full, base: normText(m[1].replace(/[_]+/g, " ")), order: Number(m[2] || m[3]) };
  return { full, base: full, order: 0 };
}

/** عکس بزرگ دوربین → حداکثر ۱۶۰۰ پیکسل JPEG (حد آپلود ۲ مگابایت است) */
async function shrink(file: File): Promise<File> {
  const okType = ["image/jpeg", "image/png", "image/webp"].includes(file.type);
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(file);
  } catch {
    if (okType && file.size <= PRODUCT_IMAGE_MAX_BYTES) return file;
    throw new Error("این فرمت عکس باز نمی‌شود (مثلا HEIC آیفون)؛ آن را JPG کنید");
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  if (okType && scale === 1 && file.size <= PRODUCT_IMAGE_MAX_BYTES) {
    bmp.close();
    return file;
  }
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  for (const q of [0.86, 0.75, 0.6]) {
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/jpeg", q));
    if (blob && blob.size <= PRODUCT_IMAGE_MAX_BYTES) return new File([blob], file.name.replace(/\.[^.]+$/, ".jpg"), { type: "image/jpeg" });
  }
  throw new Error("عکس حتی بعد از کوچک کردن بیشتر از ۲ مگابایت است");
}

async function uploadOne(file: File): Promise<string> {
  const fd = new FormData();
  fd.append("file", await shrink(file));
  const res = await fetch("/api/admin/products/image", { method: "POST", body: fd });
  const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
  if (!res.ok || !data.url) throw new Error(data.error || "آپلود ناموفق بود");
  return data.url;
}

type Mode = "empty" | "replace" | "append";
type Match = { productId: string; productName: string; files: File[]; hasPhoto: boolean };

function prettyName(stem: string) {
  return stem.replace(/\.[^.]+$/, "").replace(/[_]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
}

export function BulkImagesDialog({
  products,
  categories,
  canCreate,
  onClose,
  onDone,
}: {
  products: Product[];
  categories: Category[];
  canCreate: boolean;
  onClose: () => void;
  onDone: () => Promise<unknown> | void;
}) {
  const [files, setFiles] = useState<File[]>([]);
  const [mode, setMode] = useState<Mode>("empty");
  const [createMissing, setCreateMissing] = useState(false);
  const sellable = categories.filter((c) => !c.soon);
  const [newCat, setNewCat] = useState(sellable[0]?.id || "");
  const [newSale, setNewSale] = useState<"w" | "u">("u");
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [failed, setFailed] = useState<{ name: string; error: string }[]>([]);
  const [finished, setFinished] = useState<{ products: number; created: number } | null>(null);
  const stopRef = useRef(false);

  const index = useMemo(() => {
    const byKey = new Map<string, Product>();
    const dupNames = new Set<string>();
    for (const p of products) {
      const n = normText(p.name);
      if (byKey.has(n) && byKey.get(n)!.id !== p.id) dupNames.add(n);
      byKey.set(n, p);
    }
    for (const n of dupNames) byKey.delete(n);
    for (const p of products) byKey.set(normText(p.id), p);
    return byKey;
  }, [products]);

  const { matches, unmatched } = useMemo(() => {
    const m = new Map<string, Match & { order: Map<File, number> }>();
    const un: File[] = [];
    for (const f of files) {
      const k = fileKey(f.name);
      const p = index.get(k.full) || index.get(k.base);
      if (!p) {
        un.push(f);
        continue;
      }
      const order = index.get(k.full) ? 0 : k.order;
      const cur = m.get(p.id) || { productId: p.id, productName: p.name, files: [] as File[], hasPhoto: storedProductImages(p).length > 0, order: new Map<File, number>() };
      cur.files.push(f);
      cur.order.set(f, order);
      m.set(p.id, cur);
    }
    const list = Array.from(m.values()).map((x) => ({ ...x, files: x.files.sort((a, b) => (x.order.get(a) || 0) - (x.order.get(b) || 0)) }));
    return { matches: list, unmatched: un };
  }, [files, index]);

  const unmatchedGroups = useMemo(() => {
    const g = new Map<string, { name: string; files: File[] }>();
    for (const f of unmatched) {
      const k = fileKey(f.name);
      const name = prettyName(k.order ? f.name.replace(/[\s_-]*(?:\(\d{1,2}\)|[_-]\d{1,2})(\.[^.]+)$/, "$1") : f.name);
      const cur = g.get(k.base) || { name, files: [] };
      cur.files.push(f);
      g.set(k.base, cur);
    }
    return Array.from(g.values());
  }, [unmatched]);

  const targets = matches.filter((m) => mode !== "empty" || !m.hasPhoto);
  const skippedHasPhoto = matches.length - targets.length;
  const totalFiles = targets.reduce((s, m) => s + m.files.length, 0) + (createMissing ? unmatched.length : 0);

  function addFiles(list: FileList | null) {
    if (!list) return;
    const imgs = Array.from(list).filter((f) => IMG_RE.test(f.name) || f.type.startsWith("image/"));
    setFiles((prev) => {
      const seen = new Set(prev.map((f) => `${f.name}|${f.size}`));
      return [...prev, ...imgs.filter((f) => !seen.has(`${f.name}|${f.size}`))];
    });
    setFinished(null);
    setFailed([]);
  }

  async function run() {
    stopRef.current = false;
    setRunning(true);
    setFailed([]);
    let createdCount = 0;
    try {
      /* ۱) محصول تازه برای عکس‌های بی‌صاحب */
      const jobs: { productId: string; files: File[]; mode: "replace" | "append" }[] = targets.map((t) => ({
        productId: t.productId,
        files: t.files,
        mode: mode === "append" ? "append" : "replace",
      }));
      if (createMissing && unmatchedGroups.length) {
        const catName = categories.find((c) => c.id === newCat)?.name || newCat;
        const rows = unmatchedGroups.map((g, i) => ({ row: i + 2, name: g.name, cat: catName, sale: newSale === "w" ? "وزنی" : "بسته‌ای", available: "خیر" }));
        const data = await adminFetch<{ plan: ImportPlan }>("/api/admin/products/import", {
          method: "POST",
          body: JSON.stringify({ rows, apply: true }),
        });
        createdCount = data.plan.creates.length;
        for (const c of data.plan.creates) {
          const g = unmatchedGroups[c.row - 2];
          if (g) jobs.push({ productId: c.id, files: g.files, mode: "replace" });
        }
        for (const e of data.plan.errors) {
          const g = unmatchedGroups[e.row - 2];
          if (g) setFailed((f) => [...f, { name: g.name, error: e.message }]);
        }
      }

      /* ۲) آپلود، چهار تا چهار تا؛ هر ۲۰ محصول یک بار به محصول‌ها وصل می‌شود */
      const total = jobs.reduce((s, j) => s + j.files.length, 0);
      setProgress({ done: 0, total });
      let done = 0;
      let attached = 0;
      let pending: { id: string; urls: string[]; mode: "replace" | "append" }[] = [];
      const flush = async () => {
        if (!pending.length) return;
        const batch = pending;
        pending = [];
        const r = await adminFetch<{ updated: number }>("/api/admin/products/bulk-images", {
          method: "POST",
          body: JSON.stringify({ items: batch }),
        });
        attached += r.updated;
      };
      let cursor = 0;
      const worker = async () => {
        while (!stopRef.current) {
          const job = jobs[cursor++];
          if (!job) return;
          const urls: string[] = [];
          for (const f of job.files) {
            if (stopRef.current) break;
            try {
              urls.push(await uploadOne(f));
            } catch (e) {
              setFailed((x) => [...x, { name: f.name, error: e instanceof Error ? e.message : "خطا" }]);
            }
            done++;
            setProgress({ done, total });
          }
          if (urls.length) pending.push({ id: job.productId, urls, mode: job.mode });
          if (pending.length >= 20) await flush();
        }
      };
      await Promise.all([worker(), worker(), worker(), worker()]);
      await flush();
      setFinished({ products: attached, created: createdCount });
      await onDone();
      if (stopRef.current) toast("متوقف شد؛ عکس‌های آپلودشده ذخیره ماندند");
    } catch (e) {
      toast(e instanceof Error ? e.message : "کار انجام نشد");
    } finally {
      setRunning(false);
    }
  }

  return (
    <AppModal title="عکس گروهی محصولات" subtitle="اسم هر فایل = نام یا شناسهٔ محصول" icon="package" wide onClose={running ? () => {} : onClose}>
      <div className="adm-bulk">
        {finished ? (
          <>
            <div className="adm-bulk-sum">
              <div className="adm-bulk-num ok">
                <b>{fa(finished.products)}</b>
                <span>محصول عکس گرفت</span>
              </div>
              {finished.created ? (
                <div className="adm-bulk-num ok">
                  <b>{fa(finished.created)}</b>
                  <span>محصول تازه (ناموجود، تا قیمت بخورد)</span>
                </div>
              ) : null}
              <div className={`adm-bulk-num${failed.length ? " bad" : " muted"}`}>
                <b>{fa(failed.length)}</b>
                <span>عکس ناموفق</span>
              </div>
            </div>
            {failed.length ? <FailList failed={failed} /> : null}
            {finished.created ? (
              <p className="adm-bulk-note">
                محصولات تازه فعلا «ناموجود» و «استعلامی» هستند. «خروجی اکسل» بگیرید، قیمت و نحوهٔ فروششان را پر کنید، ستون موجود را «بله» کنید و فایل را با «ورود از اکسل» برگردانید.
              </p>
            ) : null}
            <div className="adm-bulk-foot">
              <button type="button" className="btn btn-primary" onClick={onClose}>
                تمام
              </button>
            </div>
          </>
        ) : running ? (
          <>
            <div className="adm-bulk-progress" role="progressbar" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done}>
              <span style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }} />
            </div>
            <p className="adm-bulk-file">
              {fa(progress.done)} از {fa(progress.total)} عکس آپلود شد… پنجره را نبندید.
            </p>
            <div className="adm-bulk-foot">
              <button type="button" className="btn btn-ghost" onClick={() => (stopRef.current = true)}>
                توقف
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="adm-bulk-note">
              اسم هر فایل را همان <b>نام محصول</b> یا <b>شناسه</b>اش بگذارید؛ مثلا <code dir="ltr">جوجه فیله.jpg</code>. برای چند عکس یک محصول: <code dir="ltr">جوجه فیله (2).jpg</code>. عکس‌های بزرگ خودکار کوچک می‌شوند.
            </p>
            <div className="adm-bulk-pick">
              <label className="adm-drop">
                <input type="file" multiple accept="image/*" onChange={(e) => addFiles(e.target.files)} />
                <b>انتخاب عکس‌ها</b>
                <span>می‌توانید صدها عکس را یک‌جا انتخاب کنید</span>
              </label>
              <label className="adm-drop">
                <input
                  ref={(el) => {
                    if (el) el.setAttribute("webkitdirectory", "");
                  }}
                  type="file"
                  multiple
                  onChange={(e) => addFiles(e.target.files)}
                />
                <b>انتخاب پوشه</b>
                <span>همهٔ عکس‌های داخل پوشه</span>
              </label>
            </div>

            {files.length ? (
              <>
                <div className="adm-bulk-sum">
                  <div className="adm-bulk-num">
                    <b>{fa(files.length)}</b>
                    <span>عکس انتخاب شد</span>
                  </div>
                  <div className="adm-bulk-num ok">
                    <b>{fa(matches.length)}</b>
                    <span>محصول پیدا شد</span>
                  </div>
                  <div className={`adm-bulk-num${unmatched.length ? " bad" : " muted"}`}>
                    <b>{fa(unmatched.length)}</b>
                    <span>عکس بی‌صاحب</span>
                  </div>
                </div>

                {matches.length ? (
                  <fieldset className="adm-bulk-modes">
                    <legend>محصولی که از قبل عکس دارد:</legend>
                    <label>
                      <input type="radio" name="bm" checked={mode === "empty"} onChange={() => setMode("empty")} /> دست نزن (فقط محصولات بی‌عکس)
                    </label>
                    <label>
                      <input type="radio" name="bm" checked={mode === "replace"} onChange={() => setMode("replace")} /> عکس قبلی عوض شود
                    </label>
                    <label>
                      <input type="radio" name="bm" checked={mode === "append"} onChange={() => setMode("append")} /> به عکس‌هایش اضافه شود
                    </label>
                    {mode === "empty" && skippedHasPhoto ? <div className="sub">{fa(skippedHasPhoto)} محصول چون عکس دارد کنار گذاشته می‌شود.</div> : null}
                  </fieldset>
                ) : null}

                {unmatched.length ? (
                  <div className="adm-bulk-warn">
                    <b>این عکس‌ها به هیچ محصولی نخوردند:</b>{" "}
                    {unmatchedGroups
                      .slice(0, 25)
                      .map((g) => g.name)
                      .join("، ")}
                    {unmatchedGroups.length > 25 ? ` و ${fa(unmatchedGroups.length - 25)} تای دیگر` : ""}
                    {canCreate ? (
                      <>
                        <label className="adm-bulk-check">
                          <input type="checkbox" checked={createMissing} onChange={(e) => setCreateMissing(e.target.checked)} />
                          برای هر کدام یک محصول تازه با همین اسم ساخته شود
                        </label>
                        {createMissing ? (
                          <div className="adm-bulk-new">
                            <label>
                              دسته
                              <select value={newCat} onChange={(e) => setNewCat(e.target.value)}>
                                {sellable.map((c) => (
                                  <option key={c.id} value={c.id}>
                                    {c.name}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <label>
                              نحوهٔ فروش
                              <select value={newSale} onChange={(e) => setNewSale(e.target.value as "w" | "u")}>
                                <option value="u">بسته‌ای</option>
                                <option value="w">وزنی</option>
                              </select>
                            </label>
                            <div className="sub">«ناموجود» و «استعلامی» ساخته می‌شوند تا بعد با اکسل قیمت بخورند.</div>
                          </div>
                        ) : (
                          <div className="sub">یا اسم فایل را درست کنید و دوباره انتخاب کنید.</div>
                        )}
                      </>
                    ) : null}
                  </div>
                ) : null}

                <div className="adm-bulk-foot">
                  <button type="button" className="btn btn-ghost" onClick={() => setFiles([])}>
                    پاک کردن انتخاب
                  </button>
                  <button type="button" className="btn btn-primary" disabled={!totalFiles || (createMissing && !newCat)} onClick={run}>
                    {totalFiles ? `آپلود ${fa(totalFiles)} عکس` : "عکسی برای آپلود نیست"}
                  </button>
                </div>
              </>
            ) : null}
          </>
        )}
      </div>
    </AppModal>
  );
}

function FailList({ failed }: { failed: { name: string; error: string }[] }) {
  return (
    <div className="adm-bulk-errors">
      <h4>ناموفق</h4>
      <ul>
        {failed.slice(0, 80).map((f, i) => (
          <li key={i}>
            <b>{f.name}:</b> {f.error}
          </li>
        ))}
      </ul>
    </div>
  );
}
