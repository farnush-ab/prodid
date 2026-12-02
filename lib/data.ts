/* ---------------------------------------------------------
   پرودید — داده‌های فروشگاه
   قیمت‌ها به تومان است. برای محصولات وزنی (sale: "w") قیمت،
   «قیمت هر کیلوگرم» است و مبلغ نهایی پس از وزن‌کشی مشخص می‌شود.
   برای محصولات عددی (sale: "u") قیمت هر بسته/عدد است.
   --------------------------------------------------------- */

import type { ProductVariant } from "@/lib/variants";

export type SaleType = "w" | "u";

export interface Category {
  id: string;
  name: string;
  ic: string;
  soon: boolean;
  /** عکس دسته؛ اگر خالی باشد از /assets/img/categories/{id}.jpg استفاده می‌شود */
  image?: string;
}

export interface Product {
  id: string;
  name: string;
  cat: string;
  price: number | null;
  sale: SaleType;
  ic: string;
  /** کاور / اولین عکس — همیشه با images[0] هم‌گام است */
  image: string;
  /** گالری عکس‌های محصول (حداکثر PRODUCT_IMAGES_MAX) */
  images: string[];
  desc: string;
  badge: string;
  available: boolean;
  /** گونه‌ها (مثلا اندازهٔ ظرف) — هرکدام قیمت و موجودی خودش؛ خالی = محصول ساده. lib/variants.ts */
  variants?: ProductVariant[];
  /** فقط روی ردیف گونه در سبد/سفارش: شناسهٔ محصول اصلی و عنوان گونه */
  baseId?: string;
  variantLabel?: string;
}

export const BRAND = {
  name: "پرودید",
  slogan: "پروتئین سالم هر خانه",
  city: "کاشان",
  address: "کاشان، میدان عامریه، خیابان امیرکبیر محور چهاربانده، ۱۰۰ متر بعد از پیتزا دولپی (سابق)",
  phone: "09130612019",
  phoneIntl: "989130612019",
  instagram: "PRODID1",
  instagramUrl: "https://www.instagram.com/prodid1/",
  minOrder: 300000, // حداقل مبلغ سفارش (تومان)
  deliveryFeeNote: "هزینه ارسال جداگانه و بر اساس آدرس محاسبه می‌شود",
};

export const CATEGORIES: Category[] = [
  { id: "meat", name: "گوشت و استیک", ic: "steak", soon: false },
  { id: "kebab", name: "کبابی و مزه‌دار", ic: "skewer", soon: false },
  { id: "chicken", name: "مرغ و فرآورده‌های مرغی", ic: "drumstick", soon: false },
  { id: "coldcuts", name: "سوسیس، کالباس و ژامبون", ic: "sausage", soon: false },
  { id: "burger", name: "برگر و ساندویچ", ic: "burger", soon: false },
  { id: "veg", name: "سبزیجات نیمه‌آماده", ic: "leaf", soon: false },
  { id: "salad", name: "سالاد و مخلفات", ic: "bowl", soon: false },
  { id: "fresh", name: "پروتئینی تازه", ic: "steak", soon: true },
  { id: "dairy", name: "لبنیات", ic: "milk", soon: true },
  { id: "market", name: "اقلام سوپرمارکتی", ic: "basket", soon: true },
];

/*
  sale: "w" = وزنی (قیمت هر کیلو، مبلغ نهایی پس از وزن‌کشی)
  sale: "u" = عددی / بسته‌ای
  price: null = استعلام قیمت (تماس بگیرید)
*/
const RAW_PRODUCTS: Omit<Product, "available" | "image" | "images">[] = [
  // ---- گوشت و استیک ----
  { id: "file-gosale", name: "فیله گوساله", cat: "meat", price: 1420000, sale: "w", ic: "steak", desc: "فیله تازه گوساله، مناسب استیک و کباب برگ.", badge: "" },
  { id: "tbone-gosfandi", name: "تی‌بون گوسفندی", cat: "meat", price: 1285000, sale: "w", ic: "steak", desc: "استیک تی‌بون گوسفندی تازه با برش حرفه‌ای.", badge: "" },
  { id: "ribeye-gosale", name: "ریبای گوساله", cat: "meat", price: 1185000, sale: "w", ic: "steak", desc: "استیک ریبای گوساله، لطیف و خوش‌عطر.", badge: "" },
  { id: "tbone-gosale", name: "تی‌بون گوساله", cat: "meat", price: 988000, sale: "w", ic: "steak", desc: "استیک تی‌بون گوساله تازه.", badge: "" },

  // ---- کبابی و مزه‌دار ----
  { id: "chenje-gosfandi", name: "چنجه گوسفندی", cat: "kebab", price: 1550000, sale: "w", ic: "skewer", desc: "چنجه گوسفندی تازه، آماده سیخ و طبخ.", badge: "پرفروش" },
  { id: "shishlik-gosfandi", name: "شیشلیک گوسفندی", cat: "kebab", price: 1250000, sale: "w", ic: "skewer", desc: "شیشلیک گوسفندی ممتاز، مناسب مهمانی و مجالس.", badge: "" },
  { id: "kabab-koobideh", name: "کباب کوبیده", cat: "kebab", price: 830000, sale: "w", ic: "skewer", desc: "مخلوط کوبیده مجاز و آماده طبخ.", badge: "پرفروش" },
  { id: "jooje-file", name: "جوجه فیله طعم‌دار", cat: "kebab", price: 345000, sale: "w", ic: "drumstick", desc: "فیله مرغ مزه‌دارشده، آماده کباب.", badge: "" },
  { id: "katf-bal", name: "کتف و بال طعم‌دار", cat: "kebab", price: 230000, sale: "w", ic: "drumstick", desc: "کتف و بال جوجه طعم‌دار، آماده گریل.", badge: "" },
  { id: "gharch-kababi", name: "قارچ کبابی", cat: "kebab", price: 290000, sale: "w", ic: "skewer", desc: "قارچ مزه‌دارشده مخصوص کباب و گریل.", badge: "" },
  { id: "file-ran-zafarani", name: "فیله ران مرغ زعفرانی", cat: "kebab", price: 272000, sale: "w", ic: "drumstick", desc: "فیله ران مرغ با طعم زعفران، آماده طبخ.", badge: "" },

  // ---- مرغ و فرآورده‌های مرغی ----
  { id: "nugget-morgh", name: "ناگت مرغ", cat: "chicken", price: 526000, sale: "w", ic: "drumstick", desc: "ناگت مرغ خانگی، مناسب کودکان و مهمانی.", badge: "" },
  { id: "schnitzel-morgh", name: "شنیسل مرغ", cat: "chicken", price: 348000, sale: "w", ic: "drumstick", desc: "شنیسل مرغ سوخاری‌شده، آماده سرخ کردن.", badge: "" },

  // ---- سوسیس، کالباس و ژامبون ----
  { id: "kalbas-martadella", name: "کالباس مارتادلا", cat: "coldcuts", price: 447000, sale: "w", ic: "sausage", desc: "کالباس مارتادلا با برش تازه در محل.", badge: "" },
  { id: "kalbas-pepperoni", name: "کالباس پپرونی", cat: "coldcuts", price: 448000, sale: "w", ic: "sausage", desc: "کالباس پپرونی تند، مناسب پیتزا و ساندویچ.", badge: "" },
  { id: "kalbas-lioner", name: "کالباس لیونر", cat: "coldcuts", price: 493000, sale: "w", ic: "sausage", desc: "کالباس لیونر ممتاز با طعم ملایم.", badge: "" },
  { id: "bacon-leberkase", name: "بیکن لبرکزه", cat: "coldcuts", price: 819000, sale: "w", ic: "sausage", desc: "بیکن لبرکزه ویژه با کیفیت ممتاز.", badge: "" },
  { id: "jambon-morgh", name: "ژامبون مرغ", cat: "coldcuts", price: 535000, sale: "w", ic: "sausage", desc: "ژامبون مرغ تازه با برش دلخواه شما.", badge: "" },
  { id: "jambon-morgh-gharch", name: "ژامبون مرغ و قارچ", cat: "coldcuts", price: 512000, sale: "w", ic: "sausage", desc: "ژامبون مرغ و قارچ، خوش‌طعم و لطیف.", badge: "" },
  { id: "jambon-boghalamoon", name: "ژامبون بوقلمون", cat: "coldcuts", price: 577000, sale: "w", ic: "sausage", desc: "ژامبون بوقلمون کم‌چرب و پرپروتئین.", badge: "" },
  { id: "jambon-gosfandi", name: "ژامبون گوشت گوسفندی", cat: "coldcuts", price: 937000, sale: "w", ic: "sausage", desc: "ژامبون گوشت گوسفندی ممتاز.", badge: "ویژه" },

  // ---- برگر و ساندویچ ----
  { id: "hamburger-gousht", name: "همبرگر گوشت", cat: "burger", price: 980000, sale: "w", ic: "burger", desc: "همبرگر دست‌ساز با گوشت خالص، آماده طبخ.", badge: "پرفروش" },
  { id: "hamburger-morgh", name: "همبرگر مرغ", cat: "burger", price: 530000, sale: "w", ic: "burger", desc: "برگر مرغ خانگی، لطیف و خوش‌طعم.", badge: "" },
  { id: "hamburger-shotor", name: "همبرگر شتر", cat: "burger", price: 1140000, sale: "w", ic: "burger", desc: "برگر ویژه با گوشت شتر، کم‌چرب و مقوی.", badge: "ویژه" },
  { id: "bandari", name: "بندری ۵۰۰ گرمی", cat: "burger", price: 218000, sale: "u", ic: "sausage", desc: "خوراک بندری آماده، بسته ۵۰۰ گرمی.", badge: "" },
  { id: "samboose", name: "سمبوسه ۱۲ عددی", cat: "burger", price: 315000, sale: "u", ic: "falafel", desc: "سمبوسه خانگی، بسته ۱۲ عددی، آماده سرخ کردن.", badge: "" },
  { id: "falafel-sade", name: "فلافل ساده ۲۲ عددی", cat: "burger", price: 110000, sale: "u", ic: "falafel", desc: "فلافل خانگی ساده، بسته ۲۲ عددی.", badge: "" },
  { id: "falafel-tamdar", name: "فلافل طعم‌دار ۲۲ عددی", cat: "burger", price: 120000, sale: "u", ic: "falafel", desc: "فلافل طعم‌دار مخصوص، بسته ۲۲ عددی.", badge: "" },
  { id: "sandwich-sard", name: "ساندویچ سرد", cat: "burger", price: null, sale: "u", ic: "burger", desc: "انواع ساندویچ سرد؛ برای اطلاع از قیمت روز تماس بگیرید.", badge: "" },

  // ---- سبزیجات نیمه‌آماده ----
  { id: "piaz-dagh", name: "پیاز داغ ۲۰۰ گرمی", cat: "veg", price: 176000, sale: "u", ic: "leaf", desc: "پیاز داغ خانگی با روغن کم، بسته ۲۰۰ گرمی.", badge: "" },
  { id: "baghala-sabz", name: "باقلا سبز ۵۰۰ گرمی", cat: "veg", price: 190000, sale: "u", ic: "leaf", desc: "باقلا سبز پاک‌شده، بسته ۵۰۰ گرمی.", badge: "" },
  { id: "sabzi-kookooi", name: "سبزی کوکویی ۵۰۰ گرمی", cat: "veg", price: 85000, sale: "u", ic: "leaf", desc: "سبزی کوکو خردشده و آماده، بسته ۵۰۰ گرمی.", badge: "" },
  { id: "sabzi-khoreshti", name: "سبزی خورشتی ۵۰۰ گرمی", cat: "veg", price: 130000, sale: "u", ic: "leaf", desc: "سبزی خورشتی سرخ‌شده، بسته ۵۰۰ گرمی.", badge: "" },
  { id: "sabzi-polowi", name: "سبزی پلویی ۵۰۰ گرمی", cat: "veg", price: 85000, sale: "u", ic: "leaf", desc: "سبزی پلویی خردشده، بسته ۵۰۰ گرمی.", badge: "" },

  // ---- سالاد و مخلفات ----
  { id: "salad-anvae", name: "سالاد (انواع)", cat: "salad", price: 358000, sale: "w", ic: "bowl", desc: "انواع سالادهای آماده روز؛ الویه، ماکارونی و ...", badge: "" },
];

// همه محصولات فعلاً موجود هستند؛ برای ناموجود کردن: available: false
export const PRODUCTS: Product[] = RAW_PRODUCTS.map((p) => ({ ...p, available: true, image: "", images: [] }));

export const getProduct = (id: string | null | undefined): Product | undefined =>
  PRODUCTS.find((p) => p.id === id);

export const getCategory = (id: string | null | undefined): Category | undefined =>
  CATEGORIES.find((c) => c.id === id);
