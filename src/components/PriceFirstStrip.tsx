"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { simplePriceSimulator } from "@/lib/flask";
import { macrosFromDiet, type DietType } from "@/lib/macros";
import { track } from "@/lib/analytics";
import { COLORS } from "@/lib/theme";

const C = { primary: COLORS.primary, tealDark: COLORS.tealDark, teal: COLORS.teal, white: COLORS.white, border: COLORS.border, muted: COLORS.textMuted, light: COLORS.textLight, offWhite: COLORS.offWhite };

const IMG = "https://rjaypqibeymfopncjxkz.supabase.co/storage/v1/render/image/public/recipePicturesBucket/recipe_picture/";
const DISHES = [
  { src: `${IMG}1768683063415000.png?width=240&quality=70&format=webp`, alt: "Kebbe bel sayniye" },
  { src: `${IMG}1781545787435000.png?width=240&quality=70&format=webp`, alt: "Chicken fajita wrap" },
  { src: `${IMG}1768683275489000.png?width=240&quality=70&format=webp`, alt: "Lasagne" },
];

type Goal = "lose" | "maintain" | "build";
// Typical sizes for an instant estimate only (one meal; a full day of 3 meals);
// the real plan is calculated from the client's basics. Same numbers as the
// landing page's quick price.
const MEAL_KCAL: Record<Goal, number> = { lose: 500, maintain: 600, build: 750 };
const DAY_KCAL: Record<Goal, number> = { lose: 1500, maintain: 1900, build: 2300 };
const DIET: Record<Goal, DietType> = { lose: "high-protein", maintain: "balanced", build: "high-protein" };

async function priceFor(kcal: number, diet: DietType, meals: number) {
  const m = macrosFromDiet(kcal, diet);
  const res = await simplePriceSimulator({
    protein_g: m.protein, carbs_g: m.carbs, fat_g: m.fat,
    meals_per_day: meals, avg_subrecipes_per_meal: 1.5, apply_kcal_discount: true,
  });
  return res.avg_day_price;
}
const money = (v: number) => `$${Math.round(v)}`;

/**
 * Top of the onboarding's first screen: food, real "from" prices and the
 * flexibility (1 meal or a whole day), so visitors arriving straight from
 * Instagram know what Akli is and roughly what it costs before any question.
 */
export default function PriceFirstStrip() {
  const [mealFrom, setMealFrom] = useState<number | null>(null);
  const [dayFrom, setDayFrom] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  const [goal, setGoal] = useState<Goal>("maintain");
  const [meals, setMeals] = useState<number>(3);
  const [price, setPrice] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const seq = useRef(0);
  const lastChange = useRef<string | null>(null);

  useEffect(() => {
    priceFor(500, "balanced", 1).then(setMealFrom).catch(() => {});
    priceFor(1500, "high-protein", 3).then(setDayFrom).catch(() => {});
  }, []);

  const kcal = meals === 3 ? DAY_KCAL[goal] : MEAL_KCAL[goal] * meals;
  useEffect(() => {
    if (!open) return;
    const my = ++seq.current;
    setPrice(null); setFailed(false);
    priceFor(kcal, DIET[goal], meals)
      .then(v => {
        if (my !== seq.current) return;
        setPrice(v);
        if (lastChange.current) track("quick_price", { goal, meals, kcal, price: v, changed: lastChange.current }, "onboarding");
      })
      .catch(() => { if (my === seq.current) setFailed(true); });
  }, [open, goal, meals, kcal]);

  const pill = (on: boolean): React.CSSProperties => ({
    flex: 1, padding: "8px 4px", borderRadius: 9, fontSize: 12.5, fontWeight: 600, cursor: "pointer",
    background: on ? C.primary : C.white, color: on ? C.white : C.primary, border: `1px solid ${on ? C.primary : C.border}`,
  });

  return (
    <div style={{ background: C.white, border: `1px solid ${C.border}`, borderRadius: 14, padding: 10, marginBottom: 16 }}>
      <div style={{ display: "flex", gap: 6, marginBottom: 8 }}>
        {DISHES.map(d => (
          // eslint-disable-next-line @next/next/no-img-element
          <img key={d.alt} src={d.src} alt={d.alt} style={{ flex: 1, minWidth: 0, width: "33%", height: 62, objectFit: "cover", borderRadius: 9, background: C.offWhite }} />
        ))}
      </div>
      <p style={{ margin: 0, fontSize: 14, fontWeight: 600, color: C.primary }}>Meals cooked to your macros, delivered daily</p>
      <p style={{ margin: "2px 0 0", fontSize: 12.5, color: C.muted, lineHeight: 1.5 }}>
        Order 1 meal or your whole day: one meal from about {mealFrom != null ? money(mealFrom) : "…"}, a full day (3 meals) from about {dayFrom != null ? money(dayFrom) : "…"}. $2 delivery a day, no subscription.
      </p>
      <div style={{ display: "flex", gap: 14, marginTop: 6, fontSize: 12.5 }}>
        <button onClick={() => { setOpen(o => !o); track("quick_price_toggle", { open: !open }, "onboarding"); }}
          style={{ background: "none", border: "none", padding: 0, color: C.tealDark, fontWeight: 600, textDecoration: "underline", cursor: "pointer", fontSize: 12.5 }}>
          {open ? "Hide quick price" : "Quick price"}
        </button>
        <Link href="/menu" onClick={() => track("strip_menu_click", {}, "onboarding")}
          style={{ color: C.tealDark, fontWeight: 600, textDecoration: "underline" }}>
          This week&apos;s menu
        </Link>
      </div>
      {open && (
        <div style={{ marginTop: 10, borderTop: `1px solid ${C.border}`, paddingTop: 10 }}>
          <div style={{ display: "flex", gap: 5, marginBottom: 6 }}>
            {([["lose", "Lose weight"], ["maintain", "Maintain"], ["build", "Build muscle"]] as [Goal, string][]).map(([g, l]) => (
              <button key={g} style={pill(goal === g)} onClick={() => { lastChange.current = "goal"; setGoal(g); }}>{l}</button>
            ))}
          </div>
          <div style={{ display: "flex", gap: 5, marginBottom: 8 }}>
            {([[1, "1 meal"], [2, "2 meals"], [3, "Full day"]] as [number, string][]).map(([n, l]) => (
              <button key={n} style={pill(meals === n)} onClick={() => { lastChange.current = "meals"; setMeals(n); }}>{l}</button>
            ))}
          </div>
          <p style={{ margin: 0, fontSize: 13, color: C.muted }}>
            About{" "}
            <strong style={{ fontSize: 20, color: C.primary, fontFamily: "'Playfair Display', serif" }}>
              {failed ? "—" : price != null ? money(price) : "…"}
            </strong>{" "}
            {meals === 3 ? "a day (3 meals)" : meals === 1 ? "for your meal" : "for your 2 meals"}
          </p>
          <p style={{ margin: "2px 0 0", fontSize: 11.5, color: C.light }}>
            {failed ? "Couldn't load the price right now." : `About ${kcal.toLocaleString("en-US")} kcal${meals === 3 ? " a day" : ""} + $2 delivery a day. Your exact price comes after the next steps.`}
          </p>
        </div>
      )}
    </div>
  );
}
