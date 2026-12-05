// Single source of truth for macro math, shared by onboarding (AkliApp) and
// the change-diet flow (DietWizard). Two input paths feed the same targets:
//  - byWeight: kcal target (from Mifflin-St Jeor) + bodyweight -> g/kg protein/fat, carbs = remainder
//  - byPercent: a user-chosen kcal target -> fixed % split
// The % tables below are tuned to land close to what byWeight produces for a
// ~70kg adult at a ~2000 kcal target, so the two paths agree instead of diverging.

export type DietType = "high-protein" | "balanced" | "low-fat";

export const KCAL_FLOOR = 900, KCAL_CEIL = 4000, KCAL_STEP = 50;

// Minimum carbs the body actually needs, regardless of diet type — prevents
// byWeight from ever zeroing out carbs when protein+fat already consume the
// whole kcal budget (was previously Math.max(0, ...)).
const CARB_FLOOR_G_PER_KG = 0.75;
const FAT_FLOOR_PCT = 0.20;

export const DIET_OPTIONS: {
  id: DietType; label: string; emoji: string;
  split: { p: number; c: number; f: number }; // percentages, must sum to 100
  forWho: string;
}[] = [
  { id: "high-protein", label: "High Protein", emoji: "💪", split: { p: 28, c: 47, f: 25 }, forWho: "Active people or anyone who gets hungry fast." },
  { id: "balanced",     label: "Balanced",     emoji: "⚖️", split: { p: 22, c: 46, f: 32 }, forWho: "Everyday health and maintenance." },
  { id: "low-fat",      label: "Low Fat",      emoji: "🥗", split: { p: 25, c: 55, f: 20 }, forWho: "Light meals, calorie-conscious eating." },
];

const PER_KG: Record<DietType, { pk: number; fk: number }> = {
  "high-protein": { pk: 2.0, fk: 0.8 },
  "low-fat":      { pk: 1.8, fk: 0.65 }, // ~20% of kcal at 70kg/2000 kcal: the floor of the IOM fat range (20–35%)
  "balanced":     { pk: 1.6, fk: 1.0 },
};

// Used to cap a DOB "Day" dropdown to whatever the selected month/year
// actually has — without this, a calendar-invalid date (e.g. Feb 30) passes
// client-side validation and only fails later at the DB insert.
export function daysInMonth(month: string, year: string): number {
  const m = Number(month);
  if (!m) return 31;
  // Day 0 of the next month = the last day of this one. Default to a
  // non-leap year when year isn't picked yet, so Feb still caps at 28.
  const y = Number(year) || 2001;
  return new Date(y, m, 0).getDate();
}

export function ageFromDob(dob: string): number {
  const today = new Date();
  const birth = new Date(dob);
  let age = today.getFullYear() - birth.getFullYear();
  const m = today.getMonth() - birth.getMonth();
  if (m < 0 || (m === 0 && today.getDate() < birth.getDate())) age--;
  return Math.max(0, age);
}

export function byWeight(kcal: number, weight: number, diet: DietType) {
  const { pk, fk } = PER_KG[diet];
  let p = weight * pk;
  // Never below 20% of kcal from fat (the floor of the IOM range, cited on /sources),
  // whatever the diet: a light person on a high kcal target would otherwise dip under it.
  let f = Math.max(weight * fk, kcal * FAT_FLOOR_PCT / 9);
  const carbFloorG = weight * CARB_FLOOR_G_PER_KG;
  const maxPFKcal = kcal - carbFloorG * 4;
  const pfKcal = p * 4 + f * 9;
  if (maxPFKcal <= 0) {
    // kcal target is below what the carb floor alone needs — degenerate case
    p = 0; f = 0;
  } else if (pfKcal > maxPFKcal) {
    const scale = maxPFKcal / pfKcal;
    p *= scale; f *= scale;
  }
  const carbs = Math.max(carbFloorG, (kcal - p * 4 - f * 9) / 4);
  return { protein: p, fat: f, carbs };
}

export function byPercent(kcal: number, diet: DietType) {
  const d = DIET_OPTIONS.find(o => o.id === diet)!.split;
  return {
    protein: (kcal * d.p / 100) / 4,
    fat:     (kcal * d.f / 100) / 9,
    carbs:   (kcal * d.c / 100) / 4,
  };
}

export function macrosFromDiet(kcal: number, diet: DietType) {
  const d = DIET_OPTIONS.find(o => o.id === diet)!;
  return {
    protein: Math.round((kcal * d.split.p / 100) / 4),
    carbs:   Math.round((kcal * d.split.c / 100) / 4),
    fat:     Math.round((kcal * d.split.f / 100) / 9),
    split:   d.split,
  };
}

const MEALS_PER_DAY = 3;

// Fallback only — used when the live /simple_price_simulator call fails and
// dayPrice comes back null. Mirrors current macro_price table values
// (protein/carbs/fat $/g + $1/meal recipe packaging) so a stale fetch
// doesn't show a wildly different number than checkout will. Still just a
// guess: if macro_price changes in Supabase, this constant won't follow it,
// so formatPrice marks it with "~" rather than presenting it as exact.
const FALLBACK_PROTEIN_PRICE_PER_G = 0.071;
const FALLBACK_CARBS_PRICE_PER_G = 0.035;
const FALLBACK_FAT_PRICE_PER_G = 0.048;
const FALLBACK_RECIPE_PACKAGING_PER_MEAL = 1;

export function isEstimatedPrice(dayPrice: number | null) {
  return dayPrice == null;
}

export function roundedDayPrice(dayPrice: number | null, p: number, c: number, f: number) {
  const price = dayPrice ?? (
    p * FALLBACK_PROTEIN_PRICE_PER_G
    + c * FALLBACK_CARBS_PRICE_PER_G
    + f * FALLBACK_FAT_PRICE_PER_G
    + MEALS_PER_DAY * FALLBACK_RECIPE_PACKAGING_PER_MEAL
  );
  // Round to nearest $0.50 — a clean number reads as a real price, not a spreadsheet output
  return Math.round(price * 2) / 2;
}

export function formatPrice(dayPrice: number | null, p: number, c: number, f: number) {
  const prefix = isEstimatedPrice(dayPrice) ? "~$" : "$";
  return `${prefix}${roundedDayPrice(dayPrice, p, c, f).toFixed(2)}`;
}

export function formatPricePerMeal(dayPrice: number | null, p: number, c: number, f: number) {
  const prefix = isEstimatedPrice(dayPrice) ? "~$" : "$";
  return `${prefix}${(roundedDayPrice(dayPrice, p, c, f) / MEALS_PER_DAY).toFixed(2)}`;
}

// A relatable anchor so the day price reads as a deal, not a bill.
export function priceComparison(dayPrice: number | null, p: number, c: number, f: number) {
  const day = roundedDayPrice(dayPrice, p, c, f);
  if (day <= 18) return "About the cost of one takeout meal — for a full day, chef-prepped.";
  if (day <= 28) return "Less than a casual restaurant lunch — for three meals, delivered.";
  return "Still less than eating out three times a day — fully prepped and delivered.";
}
