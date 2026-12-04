"use client";

import Link from "next/link";
import { track } from "@/lib/analytics";
import { COLORS } from "@/lib/theme";

const C = { primary: COLORS.primary, tealDark: COLORS.tealDark, white: COLORS.white, border: COLORS.border, muted: COLORS.textMuted, offWhite: COLORS.offWhite };

const IMG = "https://rjaypqibeymfopncjxkz.supabase.co/storage/v1/render/image/public/recipePicturesBucket/recipe_picture/";
// Different dishes from the landing page, so people coming from it see new food.
// Width AND height are required: with a width alone Supabase's image service
// crops a full-height strip out of the middle of the (square) photo.
const Q = "width=480&height=360&resize=cover&quality=80&format=webp";
const DISHES = [
  { src: `${IMG}1768681481899000.png?${Q}`, alt: "Chicken pesto pasta" },
  { src: `${IMG}1781538538629000.png?${Q}`, alt: "Grilled chicken and vegetables bowl" },
  { src: `${IMG}1772793630535000.png?${Q}`, alt: "Steak with mashed potatoes" },
];

/**
 * Top of the onboarding's first screen: the food and the flexibility
 * (one meal or a whole day), so visitors arriving straight from Instagram
 * know what Akli is before any question. No prices here on purpose: the
 * real price comes a few steps later, from the client's own plan.
 */
export default function PriceFirstStrip() {
  return (
    <div style={{ background: C.white, border: `1px solid ${C.border}`, borderRadius: 14, padding: 10, marginBottom: 16 }}>
      <div style={{ display: "flex", gap: 6, marginBottom: 8 }}>
        {DISHES.map(d => (
          // eslint-disable-next-line @next/next/no-img-element
          <img key={d.alt} src={d.src} alt={d.alt} style={{ flex: "1 1 0", minWidth: 0, maxWidth: 160, aspectRatio: "4 / 3", objectFit: "cover", borderRadius: 10, background: C.offWhite }} />
        ))}
      </div>
      <p style={{ margin: 0, fontSize: 14, fontWeight: 600, color: C.primary }}>Meals cooked to your macros, delivered daily</p>
      <p style={{ margin: "2px 0 0", fontSize: 12.5, color: C.muted, lineHeight: 1.5 }}>
        Order one meal or your whole day, on the days you want. No subscription.
        Order 48h ahead, delivered the evening before.{" "}
        <Link href="/menu" onClick={() => track("strip_menu_click", {}, "onboarding")}
          style={{ color: C.tealDark, fontWeight: 600, textDecoration: "underline", whiteSpace: "nowrap" }}>
          This week&apos;s menu
        </Link>
      </p>
    </div>
  );
}
