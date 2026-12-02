/* ---------------------------------------------------------
   سفارش پروفیت — تایپ‌های مشترک بین مرورگر و سرور.
   سالادها در همان مجموعهٔ Order ذخیره می‌شوند (kind: "salad") تا شماره
   سفارش، گردش وضعیت، پیامک و ابزارهای پنل مدیریت دوباره نوشته نشوند.
   --------------------------------------------------------- */

import { ORDER_STATUS_LABEL, type OrderStatus, type PayStatus } from "@/lib/order";
import type { SaladWay } from "@/lib/salad";

/** یک مادهٔ داخل سالاد، با نامی که همان لحظهٔ سفارش ثبت شده است؛
    اگر بعدا قیمت یا نام ماده عوض شود، سفارش قدیمی دست‌نخورده می‌ماند. */
export interface SaladOrderIngredient {
  id: string;
  name: string;
  /** تعداد واحد انتخاب‌شده (هر واحد = g گرم) */
  units: number;
  /** گرم واقعی، برای آشپزخانه */
  grams: number;
  /** برای موادی که عددی‌اند (مثل تخم‌مرغ) به‌جای گرم این برچسب را نشان بده */
  unitLabel?: string;
}

export interface SaladOrderLine {
  name: string;
  size: string;
  sizeName: string;
  items: SaladOrderIngredient[];
  sauces: { id: string; name: string }[];
  /** سس جدا سرو شود */
  sauceSide: boolean;
  weight: number;
  kcal: number;
  pro: number;
  price: number;
}

export interface PublicSaladOrder {
  id: string;
  orderNo: string;
  customer: { name: string; phone: string; address: string };
  salads: SaladOrderLine[];
  way: SaladWay;
  /** شناسهٔ بازهٔ انتخاب‌شده */
  slot: string;
  /** برچسب خواندنی همان بازه، چون فهرست بازه‌ها ممکن است بعدا عوض شود */
  slotLabel: string;
  note: string;
  status: OrderStatus;
  subtotal: number;
  deliveryFee: number;
  total: number;
  /** روش پرداخت: آنلاین با درگاه، کیف پول، یا پرداخت هنگام تحویل */
  paymentMethod: SaladPayMethod;
  paymentStatus: PayStatus;
  /** سهم کیف پول از مبلغ */
  walletUsed: number;
  /** مانده‌ای که باید با روش اصلی پرداخت شود */
  due: number;
  /** کد رهگیری بانک برای پرداخت آنلاین */
  payRef: string;
  /** اعتبار هدیه‌ای که بعد از تحویل به کیف پول مشتری رفته */
  cashback: number;
  /** مبلغی که بعد از لغو به کیف پول برگشته */
  refundedToWallet: number;
  /** تراکنش آزمایشی درگاه (پول واقعی جابه‌جا نشده) */
  paySandbox?: boolean;
  /** پرداخت آنلاین به درگاه رفته ولی هنوز تایید نشده؛ می‌شود وضعیتش را از درگاه پرسید */
  payCheckable?: boolean;
  /** وضعیت آخرین تلاش درگاه: pending = بانک هنوز جواب قطعی نداده، failed = انجام نشد */
  lastAttempt?: "pending" | "failed" | "paid";
  createdAt: string;
  viewToken?: string;
}

/* «cod» برای سالاد یعنی پرداخت حضوری: در شعبه هنگام تحویل گرفتن، یا به پیک.
   «wallet» را سرور خودش می‌گذارد وقتی موجودی کیف پول کل مبلغ را بپوشاند. */
export type SaladPayMethod = "online" | "wallet" | "cod";

export function saladPayLabel(m: SaladPayMethod, way: SaladWay): string {
  if (m === "online") return "پرداخت آنلاین";
  if (m === "wallet") return "کیف پول";
  return way === "pickup" ? "پرداخت در شعبه" : "پرداخت به پیک";
}

/** برچسب وضعیت سفارش سالاد؛ «در حال ارسال» برای تحویل حضوری یعنی «آمادهٔ تحویل» */
export function saladStatusLabel(status: OrderStatus, way: SaladWay): string {
  if (way === "pickup" && status === "delivering") return "آمادهٔ تحویل در شعبه";
  if (way === "pickup" && status === "delivered") return "تحویل گرفته شد";
  return ORDER_STATUS_LABEL[status];
}

export const SALAD_WAY_LABEL: Record<SaladWay, string> = {
  pickup: "تحویل حضوری در شعبه",
  delivery: "ارسال به آدرس",
};

/** مجموع گرم هر ماده در کل سفارش — چیزی که آشپزخانه و انبار لازم دارند */
export function saladIngredientTotals(orders: PublicSaladOrder[]) {
  const map = new Map<string, { id: string; name: string; grams: number; units: number; orders: number }>();
  for (const o of orders) {
    const seen = new Set<string>();
    for (const line of o.salads) {
      for (const ing of line.items) {
        const cur = map.get(ing.id) || { id: ing.id, name: ing.name, grams: 0, units: 0, orders: 0 };
        cur.grams += ing.grams;
        cur.units += ing.units;
        if (!seen.has(ing.id)) {
          cur.orders += 1;
          seen.add(ing.id);
        }
        map.set(ing.id, cur);
      }
    }
  }
  return [...map.values()].sort((a, b) => b.grams - a.grams);
}

/** شمارش سس‌ها در کل سفارش‌ها */
export function saladSauceTotals(orders: PublicSaladOrder[]) {
  const map = new Map<string, { id: string; name: string; count: number }>();
  for (const o of orders) {
    for (const line of o.salads) {
      for (const s of line.sauces) {
        const cur = map.get(s.id) || { id: s.id, name: s.name, count: 0 };
        cur.count += 1;
        map.set(s.id, cur);
      }
    }
  }
  return [...map.values()].sort((a, b) => b.count - a.count);
}
