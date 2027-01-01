import { SALAD_BAR_ENABLED } from "@/lib/features";

const ALL_NAV_LINKS = [
  { id: "index", href: "/", label: "صفحه اصلی" },
  { id: "shop", href: "/shop", label: "فروشگاه" },
  { id: "salad-bar", href: "/salad-bar", label: "پروفیت" },
  { id: "shipping", href: "/shipping", label: "ارسال و سفارش" },
  { id: "about", href: "/about", label: "درباره ما" },
  { id: "contact", href: "/contact", label: "تماس با ما" },
  { id: "faq", href: "/faq", label: "سوالات متداول" },
  { id: "account", href: "/account", label: "حساب کاربری" },
] as const;

export const NAV_LINKS = ALL_NAV_LINKS.filter((l) => SALAD_BAR_ENABLED || l.id !== "salad-bar");
