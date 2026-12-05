"use client";

import { useEffect, useRef } from "react";

/* ---------------- ویدیوی پس‌زمینهٔ هیرو ----------------
   بی‌صدا، تکرارشونده و inline (شرط پخش خودکار روی موبایل). برای کسی که
   «کاهش حرکت» را در سیستمش روشن کرده ویدیو پخش نمی‌شود و فقط پوستر
   می‌ماند. ویدیو تزئینی است، پس از صفحه‌خوان پنهان است.
   backdrop: نسخهٔ تار و تیرهٔ پوستر پشت ویدیو، برای هیرویی که ویدیو را
   به یک سمت می‌برد و سمت دیگر را جای متن می‌گذارد. */
export function HeroVideo({ name, poster, backdrop = false }: { name: string; poster: string; backdrop?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const v = ref.current;
    if (!v || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => {
      if (mq.matches) {
        v.pause();
        v.removeAttribute("autoplay");
      } else {
        v.play().catch(() => {
          /* مرورگر پخش خودکار را نگذاشت؛ پوستر می‌ماند */
        });
      }
    };
    apply();
    mq.addEventListener?.("change", apply);
    return () => mq.removeEventListener?.("change", apply);
  }, []);

  const video = (
    <video ref={ref} autoPlay muted loop playsInline preload="metadata" poster={poster} aria-hidden="true" tabIndex={-1}>
      <source src={`/assets/img/${name}.webm`} type="video/webm" />
      <source src={`/assets/img/${name}.mp4`} type="video/mp4" />
    </video>
  );
  if (!backdrop) return video;
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className="vhero-backdrop" src={poster} alt="" aria-hidden="true" />
      {video}
    </>
  );
}
