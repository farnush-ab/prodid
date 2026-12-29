import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { SALAD_BAR_ENABLED } from "@/lib/features";

export const metadata: Metadata = {
  title: "پروفیت | پرودید",
  description:
    "سالادت را خودت بچین: کاسه را انتخاب کن، مواد تازه را با مقدار دلخواه اضافه کن و همان لحظه ببین سالادت چه شکلی می‌شود. تحویل حضوری در شعبه کاشان یا ارسال به خانه.",
};

export default function SaladBarLayout({ children }: { children: React.ReactNode }) {
  // پروفیت هنوز راه نیفتاده: صفحه ۴۰۴ می‌دهد (lib/features.ts)
  if (!SALAD_BAR_ENABLED) notFound();
  return children;
}
