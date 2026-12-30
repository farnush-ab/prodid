export const STAFF_ROLES = ["owner", "manager", "orders", "catalog", "support"] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];
export type UserRole = "customer" | StaffRole;

export const TEAM_ROLE_LABEL: Record<StaffRole, string> = {
  owner: "مالک — دسترسی کامل",
  manager: "مدیر فروشگاه — سفارش‌ها و محصولات",
  orders: "مدیر سفارش‌ها",
  catalog: "مدیر کاتالوگ",
  support: "پشتیبانی",
};

export type AdminSection =
  | "dashboard"
  | "orders"
  | "payments"
  | "products"
  | "categories"
  | "customers"
  | "team"
  | "delivery"
  | "assistant"
  | "security"
  | "settings"
  | "reports"
  | "coupons"
  | "salad"
  | "salad-catalog"
  | "wallet"
  | "insights";

const ALL_SECTIONS: AdminSection[] = [
  "dashboard",
  "orders",
  "payments",
  "products",
  "categories",
  "customers",
  "team",
  "delivery",
  "assistant",
  "security",
  "settings",
  "reports",
  "coupons",
  "salad",
  "salad-catalog",
  "wallet",
  "insights",
];

const ORDERS_SECTIONS: AdminSection[] = ["dashboard", "orders", "salad", "salad-catalog", "payments", "customers", "delivery", "coupons", "reports", "wallet", "insights"];
const CATALOG_SECTIONS: AdminSection[] = ["dashboard", "products", "categories", "salad-catalog", "assistant", "reports", "insights"];

export const ROLE_SECTIONS: Record<StaffRole, AdminSection[]> = {
  owner: ALL_SECTIONS,
  /* هم کار سفارش‌ها، هم ویرایش محصولات و دسته‌ها (جمع دو نقش زیر) */
  manager: ALL_SECTIONS.filter((s) => ORDERS_SECTIONS.includes(s) || CATALOG_SECTIONS.includes(s)),
  orders: ORDERS_SECTIONS,
  catalog: CATALOG_SECTIONS,
  support: ["dashboard", "orders", "salad", "customers", "assistant", "coupons", "reports", "wallet", "insights"],
};

export function isStaffRole(role?: string | null): role is StaffRole {
  return !!role && (STAFF_ROLES as readonly string[]).includes(role);
}

export function canAccessSection(role: StaffRole, section: AdminSection): boolean {
  return ROLE_SECTIONS[role].includes(section);
}

export function canMutate(
  role: StaffRole,
  action:
    | "orders"
    | "orders.cancel"
    | "products"
    | "categories"
    | "customers"
    | "team"
    | "delivery"
    | "assistant"
    | "security"
    | "settings"
    | "payments"
    | "coupons"
    | "salad"
    | "salad-catalog"
    | "wallet"
    | "insights"
): boolean {
  if (role === "owner") return true;
  if (role === "manager") return canMutate("orders", action) || canMutate("catalog", action);
  switch (action) {
    case "orders":
      return role === "orders" || role === "support";
    case "salad":
      return role === "orders" || role === "support";
    case "salad-catalog":
      return role === "catalog";
    /* پول جابه‌جا می‌کند: فقط مالک و مدیر سفارش‌ها. پشتیبانی فقط می‌بیند. */
    case "wallet":
      return role === "orders";
    /* پیام بازگشت به مشتری (پیامک + کد تخفیف شخصی) */
    case "insights":
      return role === "orders" || role === "support";
    case "orders.cancel":
      return role === "orders";
    case "payments":
      return role === "orders";
    case "products":
    case "categories":
      return role === "catalog";
    case "customers":
      return role === "orders" || role === "support";
    case "coupons":
      return role === "orders";
    case "delivery":
      return role === "orders";
    case "assistant":
      return role === "catalog" || role === "support";
    case "team":
    case "security":
    case "settings":
      return false;
    default:
      return false;
  }
}
