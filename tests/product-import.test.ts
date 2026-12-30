/* ورود محصولات از اکسل: پیش‌نمایش چیزی ذخیره نمی‌کند، تطبیق با شناسه و نام دقیق،
   ساخت محصول تازه، دستهٔ ناموجود، و خانهٔ خالی = دست نزن. */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";

const env = process.env as Record<string, string | undefined>;
let mongo: MongoMemoryServer;
let imp: typeof import("../lib/product-import-server");
let shared: typeof import("../lib/product-import");
let ProductModel: typeof import("../models/Product").Product;
let CategoryModel: typeof import("../models/Category").Category;
let roles: typeof import("../lib/roles");

before(async () => {
  mongo = await MongoMemoryServer.create();
  env.MONGODB_URI = mongo.getUri("prodid-import-test");
  const { dbConnect } = await import("../lib/mongodb");
  await dbConnect();
  await (await import("../lib/seed")).ensureSeeded();
  imp = await import("../lib/product-import-server");
  shared = await import("../lib/product-import");
  ProductModel = (await import("../models/Product")).Product;
  CategoryModel = (await import("../models/Category")).Category;
  roles = await import("../lib/roles");
});

after(async () => {
  const mongoose = (await import("mongoose")).default;
  await mongoose.disconnect();
  await mongo?.stop();
});

describe("ورود محصولات از اکسل", () => {
  test("سرستون‌های فارسی و ارقام فارسی خوانده می‌شوند", () => {
    const { rows } = shared.rowsFromSheet([
      ["کد کالا", "نام کالا", "گروه", "قیمت فروش", "نوع فروش"],
      ["", "ران مرغ", "مرغ و فرآورده‌های مرغی", "۲۵۰٬۰۰۰ تومان", "کیلویی"],
    ]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].name, "ران مرغ");
    assert.equal(shared.parsePriceCell(rows[0].price!), 250000);
    assert.equal(shared.parseSaleCell(rows[0].sale!), "w");
    assert.equal(shared.parseSaleCell("بسته‌ای"), "u");
    assert.equal(shared.parsePriceCell("استعلامی"), null);
    assert.ok(Number.isNaN(shared.parsePriceCell("گران")));
  });

  test("پیش‌نمایش: تغییر قیمت با شناسه و با نام دقیق، بدون ذخیره", async () => {
    const before = await ProductModel.findOne({ id: "jooje-file" }).lean();
    const plan = await imp.previewProductImport([
      { row: 2, id: "jooje-file", name: "جوجه فیله طعم‌دار", price: "399000" },
      { row: 3, id: "", name: "همبرگر شتر", price: "1,200,000", available: "خیر" },
      { row: 4, id: "", name: "جوجه فیله طعم‌دار", price: "345000" },
    ]);
    assert.equal(plan.updates.length, 2);
    const jf = plan.updates.find((u) => u.id === "jooje-file")!;
    assert.deepEqual(jf.changes.map((c) => c.field), ["price"]);
    const hs = plan.updates.find((u) => u.id === "hamburger-shotor")!;
    assert.deepEqual(hs.changes.map((c) => c.field).sort(), ["available", "price"]);
    // همان محصول دو بار در فایل → خطا
    assert.equal(plan.errors.length, 1);
    assert.equal(plan.errors[0].row, 4);
    const after = await ProductModel.findOne({ id: "jooje-file" }).lean();
    assert.equal(after!.price, before!.price);
  });

  test("اعمال: قیمت عوض می‌شود، خانهٔ خالی دست نمی‌خورد، محصول تازه در دستهٔ درست ساخته می‌شود", async () => {
    const res = await imp.applyProductImport([
      { row: 2, id: "jooje-file", name: "", price: "399000", desc: "" },
      { row: 3, name: "بال مرغ کبابی", cat: "کبابی و مزه‌دار", price: "280000", sale: "وزنی" },
      { row: 4, id: "P-1001", name: "سس سیر", cat: "سالاد و مخلفات", price: "45000", sale: "بسته ای", available: "بله" },
      { row: 5, name: "محصول بی‌دسته", price: "1000", sale: "وزنی" },
    ]);
    assert.equal(res.updates.length, 1);
    assert.equal(res.creates.length, 2);
    assert.equal(res.errors.length, 1);
    assert.equal(res.errors[0].row, 5);

    const jf = await ProductModel.findOne({ id: "jooje-file" }).lean();
    assert.equal(jf!.price, 399000);
    assert.equal(jf!.name, "جوجه فیله طعم‌دار");
    assert.equal(jf!.desc, "فیله مرغ مزه‌دارشده، آماده کباب.");

    const wing = await ProductModel.findOne({ name: "بال مرغ کبابی" }).lean();
    assert.ok(wing);
    assert.equal(wing!.cat, "kebab");
    assert.equal(wing!.sale, "w");
    assert.equal(wing!.available, true);

    const sauce = await ProductModel.findOne({ id: "P-1001" }).lean();
    assert.equal(sauce!.cat, "salad");
    assert.equal(sauce!.sale, "u");
    assert.equal(sauce!.price, 45000);

    // دوباره همان فایل: چیزی تکراری ساخته نمی‌شود
    const again = await imp.previewProductImport([
      { row: 3, name: "بال مرغ کبابی", cat: "کبابی و مزه‌دار", price: "280000", sale: "وزنی" },
      { row: 4, id: "P-1001", name: "سس سیر", price: "45000" },
    ]);
    assert.equal(again.creates.length, 0);
    assert.equal(again.unchanged, 2);
  });

  test("دستهٔ ناموجود: بدون اجازه رد می‌شود، با اجازه ساخته می‌شود", async () => {
    const rows = [{ row: 2, name: "ماهی قزل‌آلا", cat: "ماهی و میگو", price: "520000", sale: "وزنی" }];
    const plan = await imp.previewProductImport(rows);
    assert.deepEqual(plan.missingCategories, ["ماهی و میگو"]);

    const denied = await imp.applyProductImport(rows);
    assert.equal(denied.creates.length, 0);
    assert.equal(denied.errors.length, 1);
    assert.equal(await ProductModel.countDocuments({ name: "ماهی قزل‌آلا" }), 0);

    const ok = await imp.applyProductImport(rows, { createCategories: true });
    assert.equal(ok.createdCategories, 1);
    assert.equal(ok.creates.length, 1);
    const cat = await CategoryModel.findOne({ name: "ماهی و میگو" }).lean();
    const fish = await ProductModel.findOne({ name: "ماهی قزل‌آلا" }).lean();
    assert.equal(fish!.cat, cat!.id);
  });

  test("خطاهای ردیف: قیمت نامعتبر و نحوهٔ فروش ناشناخته و محصول تازه بدون نحوهٔ فروش", async () => {
    const plan = await imp.previewProductImport([
      { row: 2, id: "jooje-file", price: "خیلی" },
      { row: 3, id: "jooje-file", sale: "لیتری" },
      { row: 4, name: "کالای تازه", cat: "برگر و ساندویچ", price: "1000" },
    ]);
    assert.deepEqual(plan.errors.map((e) => e.row), [2, 3, 4]);
    assert.equal(plan.creates.length + plan.updates.length, 0);
  });

  test("نقش «مدیر فروشگاه» هم سفارش‌ها و هم محصولات را دارد", () => {
    for (const a of ["orders", "products", "categories", "payments", "customers", "coupons", "delivery"] as const) {
      assert.ok(roles.canMutate("manager", a), a);
    }
    assert.equal(roles.canMutate("manager", "team"), false);
    assert.equal(roles.canMutate("manager", "settings"), false);
    assert.ok(roles.canAccessSection("manager", "products"));
    assert.ok(roles.canAccessSection("manager", "orders"));
    assert.equal(roles.canAccessSection("manager", "team"), false);
  });
});
