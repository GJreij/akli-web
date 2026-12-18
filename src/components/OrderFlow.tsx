"use client";

import { useState, useEffect, useRef, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import {
  IconArrowLeft, IconArrowRight, IconX, IconRefresh,
  IconLeaf, IconCheck, IconBrandWhatsapp, IconChevronDown, IconArrowBackUp,
  IconMapPin, IconPlus, IconTrash, IconScaleOutline, IconToolsKitchen2,
} from "@tabler/icons-react";
import type { Database } from "@/lib/supabase/types";
import { createClient } from "@/lib/supabase/client";
import { track } from "@/lib/analytics";
import * as metaPixel from "@/lib/metaPixel";
import {
  generateMealPlan, getCheckoutSummary, confirmOrder, updateMealPlan, simplePriceSimulator,
  applyAdvancedPlanning, isNetworkError,
  type GenerateMealPlanResponse, type CheckoutSummaryResponse, type PlanDay, type Meal, type ChangeLog,
  type PlanSummaryPeriod, type ServingChange,
} from "@/lib/flask";
import { notifyOrderConfirmed } from "@/app/order/notifyOrderConfirmed";
import type { AdvancedPlanningAccess } from "@/lib/advancedPlanning";
import AdvancedPlanningSheet, { type DraftServings } from "@/components/AdvancedPlanningSheet";
import { type PrefRating } from "@/lib/preferences";
import { beirutISODate } from "@/lib/dates";
import { conflictingAllergens, emptyAllergenFlags, type AllergenFlags } from "@/lib/allergens";
import AddressForm from "@/components/AddressForm";
import SwapRecipeList from "@/components/SwapRecipeList";
import ShapeYourDay, { ShapeReport, DayShapeAlert, parseStoredShape, parseShape, shapeIsSet, shapeRequest, type DayShape } from "@/components/ShapeYourDay";

// What the client sees when generating fails. Analytics still gets the raw
// message; customers shouldn't see "Load failed" or an HTML error page.
function friendlyGenerateError(e: unknown): string {
  if (isNetworkError(e)) {
    return "We couldn't reach Akli — please check your connection and try again.";
  }
  const msg = e instanceof Error ? e.message : "";
  const m = msg.match(/^generate_meal_plan error (\d+): ([\s\S]*)$/);
  if (m) {
    const status = Number(m[1]);
    try {
      const err = JSON.parse(m[2])?.error;
      if (typeof err === "string" && err && status < 500) return err;
    } catch { /* non-JSON body, e.g. an HTML error page */ }
    if (status >= 500) return "Something went wrong on our side while building your plan. Please try again in a moment.";
  }
  return "Something went wrong. Please try again.";
}

// ─── Types ────────────────────────────────────────────────────────────────────

type Step = "days" | "generating" | "review" | "checkout" | "confirming" | "confirmed";
type MealType = "breakfast" | "lunch" | "dinner" | "snack";

type RecipeRow = {
  id: number; name: string | null; photo: string | null;
  could_be_breakfast: boolean | null; could_be_lunch: boolean | null;
  could_be_dinner: boolean | null; could_be_snack: boolean | null;
  /** Dates within the week this dish is cooked; null = every day. */
  available_dates?: string[] | null;
};

export type OrderableWeek = {
  id: number;
  week_start_date: string;
  week_end_date: string;
  weekdays: string[];
  recipes: RecipeRow[];
};

type DeliverySlot  = Database["public"]["Tables"]["delivery_slots"]["Row"];
type UserRow       = Database["public"]["Tables"]["user"]["Row"];
type MacroRow      = Database["public"]["Tables"]["daily_macro_target"]["Row"];
type AddressRow    = Database["public"]["Tables"]["user_delivery_address"]["Row"];

// ─── Colors ───────────────────────────────────────────────────────────────────

const C = {
  primary:  "#063330",
  teal:     "#67b1b0",
  tealDark: "#437b7b",
  offWhite: "#eee9e6",
  muted:    "#5c5c5c",
  light:    "#9a9a9a",
  border:   "#e0dbd5",
  white:    "#ffffff",
  error:    "#c0392b",
  warn:     "#b8860b",
};

const MEAL_LABELS: Record<MealType, string> = {
  breakfast: "Breakfast",
  lunch:     "Lunch",
  dinner:    "Dinner",
  snack:     "Snack",
};

// Approximate % of daily kcal per meal — used to reduce target when user is "eating out"
const MEAL_KCAL_PCT: Record<MealType, number> = {
  breakfast: 0.25,
  lunch:     0.30,
  dinner:    0.35,
  snack:     0.10,
};

// ─── Helpers ──────────────────────────────────────────────────────────────────

function fmtWeekRange(start: string, end: string) {
  const s = new Date(start + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  const e = new Date(end   + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  return `${s} – ${e}`;
}

function fmtDayChip(iso: string) {
  const d = new Date(iso + "T12:00:00");
  return ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"][d.getDay()] + " " + d.getDate();
}

function fmtDayFull(iso: string) {
  return new Date(iso + "T12:00:00").toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "short" });
}

function fmtTime(t: string | null) {
  if (!t) return "";
  const [h, m] = t.split(":").map(Number);
  const ap = h >= 12 ? "pm" : "am";
  const hr = h % 12 || 12;
  return m === 0 ? `${hr}${ap}` : `${hr}:${m.toString().padStart(2,"0")}${ap}`;
}

function mealBadgeStyle(type: string): React.CSSProperties {
  const map: Record<string, { color: string; bg: string }> = {
    breakfast: { color: "#b07d1a", bg: "#fff4de" },
    lunch:     { color: C.tealDark, bg: "#e8f4f4" },
    dinner:    { color: "#2d6b5e", bg: "#ddf0ed" },
    snack:     { color: "#8a6a3a", bg: "#f5ede0" },
  };
  const s = map[type] ?? { color: C.muted, bg: C.offWhite };
  return { fontSize: 10.5, fontWeight: 600, color: s.color, background: s.bg, padding: "2px 8px", borderRadius: 20 };
}

// ─── Range picker ─────────────────────────────────────────────────────────────

// Safe local ISO — avoids UTC-offset day-shift bug from toISOString()
function localISO(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function isoIsWeekend(iso: string): boolean {
  const dow = new Date(iso + "T12:00:00").getDay();
  return dow === 0 || dow === 6;
}

const DOW = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const WALLET_TOPUP_MAX = 100;

// Keeps the wallet top-up field to digits + at most one decimal place, and
// clamps to WALLET_TOPUP_MAX — typed live, so it must accept in-progress
// input like "10." without forcing it back to "10".
function sanitizeTopupInput(raw: string): string {
  let v = raw.replace(/[^\d.]/g, "");
  const firstDot = v.indexOf(".");
  if (firstDot !== -1) {
    v = v.slice(0, firstDot + 1) + v.slice(firstDot + 1).replace(/\./g, "").slice(0, 1);
  }
  const num = parseFloat(v);
  if (!Number.isNaN(num) && num > WALLET_TOPUP_MAX) {
    v = String(WALLET_TOPUP_MAX);
  }
  return v;
}

// ─── Holiday hats on calendar cells (Dec 25 / Jan 1) ─────────────────────────
function SantaHat() {
  return (
    <svg width="17" height="15" viewBox="0 0 34 30" aria-hidden="true"
      style={{ position: "absolute", top: -9, right: -6, transform: "rotate(18deg)", pointerEvents: "none" }}>
      <path d="M5 22 C8 9 17 2 27 5 C24 9 23 14 25 20 Z" fill="#d6312f" />
      <circle cx="28" cy="6" r="4" fill="#fff" stroke="#e6dfd6" strokeWidth="1" />
      <rect x="2" y="19" width="26" height="7" rx="3.5" fill="#fff" stroke="#e6dfd6" strokeWidth="1" />
    </svg>
  );
}

function PartyHat() {
  return (
    <svg width="14" height="17" viewBox="0 0 28 34" aria-hidden="true"
      style={{ position: "absolute", top: -11, right: -4, transform: "rotate(16deg)", pointerEvents: "none" }}>
      <path d="M14 4 L25 30 H3 Z" fill="#7b5cd6" />
      <path d="M10.5 12 L17.5 12 M7.5 19 L20.5 19 M4.8 26 L23.2 26" stroke="#f6c343" strokeWidth="3" />
      <circle cx="14" cy="4" r="3.5" fill="#f25f8a" />
      <path d="M3 30 H25" stroke="#e3c8ff" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

function holidayHat(iso: string) {
  const md = iso.slice(5);
  if (md === "12-25") return <SantaHat />;
  if (md === "01-01") return <PartyHat />;
  return null;
}

function RangePicker({ orderableWeeks, rangeStart, rangeEnd, removed, orderedDays, cancellationPendingDays, closureDays, weekendsSelectable, onPick, onRemoveDay }: {
  orderableWeeks: OrderableWeek[];
  rangeStart: string | null;
  rangeEnd:   string | null;
  removed:    Set<string>;
  orderedDays:  Set<string>;
  cancellationPendingDays: Set<string>;
  closureDays:  Map<string, string | null>;
  // Admin-only: lets weekend days be tapped directly as a start/end point
  // instead of only ever being swept into a range between two weekdays.
  weekendsSelectable?: boolean;
  onPick:      (iso: string) => void;
  onRemoveDay: (iso: string) => void;
}) {
  const today        = localISO(new Date());
  // Recomputed on every render (not trusted from orderableWeeks alone) — the server
  // filtered by this same cutoff when the page first loaded, but a session left open
  // across the 48h boundary (backgrounded tab/PWA) would otherwise keep treating a
  // now-too-soon day as available forever.
  const minOrderable = beirutISODate(2);
  const availableSet = new Set(
    orderableWeeks.flatMap(w => w.weekdays)
      .filter(iso => iso >= minOrderable)
      .filter(iso => weekendsSelectable || !isoIsWeekend(iso))
  );

  // Derive all ISOs in the selected range (available weekdays minus removed minus already-ordered days —
  // you can't have two orders covering the same day, so those are auto-skipped rather than blocking the whole range)
  const selectedInRange = new Set<string>();
  if (rangeStart && rangeEnd) {
    const cur = new Date(rangeStart + "T12:00:00");
    const end = new Date(rangeEnd   + "T12:00:00");
    while (cur <= end) {
      const iso = localISO(cur);
      if (availableSet.has(iso) && !removed.has(iso) && !orderedDays.has(iso) && !closureDays.has(iso)) selectedInRange.add(iso);
      cur.setDate(cur.getDate() + 1);
    }
  }

  // Months to display
  const allAvail = [...availableSet].sort();
  const months: { year: number; month: number }[] = [];
  for (const iso of allAvail) {
    const [y, m] = iso.split("-").map(Number);
    if (!months.find(x => x.year === y && x.month === m)) months.push({ year: y, month: m });
  }

  const sortedSelected = [...selectedInRange].sort();

  return (
    <div style={{ marginBottom: 24, maxWidth: 340, margin: "0 auto 24px" }}>

      {/* Instruction hint */}
      <p style={{ fontSize: 12, color: C.muted, margin: "0 0 12px" }}>
        {!rangeStart
          ? "Tap a start date"
          : !rangeEnd
            ? "Now tap an end date"
            : `${sortedSelected.length} day${sortedSelected.length !== 1 ? "s" : ""} selected — tap a day to reset`}
      </p>
      {orderedDays.size > 0 && (
        <p style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11.5, color: C.light, margin: "0 0 8px" }}>
          <span style={{ width: 11, height: 11, borderRadius: 3, background: "#bfa280", display: "inline-block" }} />
          Already ordered — skipped automatically if inside your range
        </p>
      )}
      {cancellationPendingDays.size > 0 && (
        <p style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11.5, color: "#b45309", margin: "0 0 8px" }}>
          <span style={{ width: 11, height: 11, borderRadius: 3, background: "#f0b429", display: "inline-block" }} />
          Cancellation pending review — will free up if approved
        </p>
      )}
      {closureDays.size > 0 && (
        <p style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11.5, color: "#c45f00", margin: "0 0 12px" }}>
          <span style={{ width: 11, height: 11, borderRadius: 3, background: "#e07b39", display: "inline-block" }} />
          Akli is not taking orders on these days
        </p>
      )}

      {/* Calendar months */}
      {months.map(({ year, month }) => {
        const monthName = new Date(year, month - 1, 1)
          .toLocaleDateString("en-GB", { month: "long", year: "numeric" });

        const firstDow  = (new Date(year, month - 1, 1).getDay() + 6) % 7; // Mon=0
        const daysInMonth = new Date(year, month, 0).getDate();

        const cells: (string | null)[] = [
          ...Array(firstDow).fill(null),
          ...Array.from({ length: daysInMonth }, (_, i) => {
            return `${year}-${String(month).padStart(2, "0")}-${String(i + 1).padStart(2, "0")}`;
          }),
        ];
        while (cells.length % 7 !== 0) cells.push(null);
        const rows: (string | null)[][] = [];
        for (let i = 0; i < cells.length; i += 7) rows.push(cells.slice(i, i + 7));

        return (
          <div key={`${year}-${month}`} style={{ marginBottom: 18 }}>
            <p style={{ fontSize: 12.5, fontWeight: 600, color: "#1a1a1a", margin: "0 0 8px" }}>{monthName}</p>

            {/* DOW header */}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", marginBottom: 2 }}>
              {DOW.map(d => (
                <div key={d} style={{ textAlign: "center", fontSize: 10, color: C.light, fontWeight: 600, padding: "2px 0" }}>
                  {d}
                </div>
              ))}
            </div>

            {/* Rows */}
            {rows.map((row, ri) => (
              <div key={ri} style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 2, marginBottom: 2 }}>
                {row.map((iso, ci) => {
                  if (!iso) return <div key={ci} />;

                  const dow         = ci; // Mon=0 … Sun=6
                  const isWeekend   = dow >= 5;
                  const isAvail     = availableSet.has(iso);
                  const isPast      = iso < today;
                  const isToday     = iso === today;
                  const isOrdered   = orderedDays.has(iso);
                  const isCancellationPending = cancellationPendingDays.has(iso);
                  const isClosed    = closureDays.has(iso);
                  // Already-ordered days (including ones with a cancellation still awaiting
                  // admin review) can't be picked as a start/end point — but they're still
                  // allowed to fall *inside* a chosen range, where they just get auto-skipped.
                  // weekendsSelectable (admin-only) lifts the weekend block entirely.
                  const weekendBlocked = isWeekend && !weekendsSelectable;
                  const disabled    = weekendBlocked || isPast || !isAvail || isOrdered || isClosed;
                  const isStart     = iso === rangeStart;
                  const isEnd       = iso === rangeEnd;
                  const inRange     = rangeStart && rangeEnd && iso >= rangeStart && iso <= rangeEnd && isAvail;
                  const isRemoved   = removed.has(iso) && inRange;
                  const isSelected  = selectedInRange.has(iso);
                  const dayNum      = parseInt(iso.split("-")[2], 10);

                  // Too-soon = within the 48h notice window (not yet orderable, but not "past" either)
                  const isTooSoon  = !isPast && !weekendBlocked && !isAvail && !isOrdered && !isClosed;

                  // Visual state
                  let bg = "transparent";
                  let color = weekendBlocked || isPast || isTooSoon ? "#d0cbc5" : "#1a1a1a";
                  let fontWeight: number = 400;
                  let border = "none";
                  let opacity = 1;

                  if (isClosed) {
                    bg = "#fff3e8"; color = "#e07b39"; fontWeight = 600;
                    border = `1px solid #f0b87a`;
                  } else if (isCancellationPending) {
                    bg = "#fdf0d5"; color = "#b45309"; fontWeight = 600;
                    border = `1px solid #f0b429`;
                  } else if (isOrdered) {
                    bg = "#bfa280"; color = C.white; fontWeight = 600;
                  } else if (isStart || isEnd) {
                    bg = C.primary; color = C.white; fontWeight = 700;
                  } else if (isSelected) {
                    bg = "#e8f4f4"; color = C.tealDark; fontWeight = 600;
                  } else if (isRemoved) {
                    bg = "transparent"; color = "#d0cbc5"; fontWeight = 400;
                    border = `1px dashed ${C.border}`; opacity = 0.6;
                  } else if (inRange && isWeekend) {
                    bg = "#f5f5f3"; color = "#d0cbc5";
                  }

                  if (isToday && !isStart && !isEnd && !isClosed) border = `1.5px solid ${C.teal}`;

                  const closureReason = isClosed ? closureDays.get(iso) : undefined;

                  return (
                    <button
                      key={iso}
                      onClick={() => !disabled && onPick(iso)}
                      disabled={disabled}
                      title={
                        isClosed ? `Kitchen closed${closureReason ? ` — ${closureReason}` : ""}`
                        : isCancellationPending ? "A cancellation for this day is awaiting review — it'll free up if approved"
                        : isOrdered ? "You already have an order on this day — it's skipped automatically"
                        : isTooSoon ? "Orders need 48h notice — too soon to add this day"
                        : undefined
                      }
                      style={{
                        position: "relative",
                        height: 34, borderRadius: 7, border, background: bg, color,
                        fontSize: 12.5, fontWeight,
                        cursor: disabled ? "default" : "pointer",
                        transition: "all 0.1s", opacity,
                        display: "flex", alignItems: "center", justifyContent: "center",
                      }}
                    >
                      {dayNum}
                      {holidayHat(iso)}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        );
      })}

      {/* Removable day chips */}
      {sortedSelected.length > 0 && (
        <div>
          <p style={{ fontSize: 11, color: C.light, margin: "4px 0 8px", textTransform: "uppercase", letterSpacing: "0.05em" }}>
            Your days — tap × to remove
          </p>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 7 }}>
            {sortedSelected.map(iso => (
              <div key={iso} style={{ display: "flex", alignItems: "center", gap: 5, background: C.white, border: `1px solid ${C.border}`, borderRadius: 20, padding: "5px 9px 5px 12px" }}>
                <span style={{ fontSize: 12.5, fontWeight: 500 }}>{fmtDayChip(iso)}</span>
                <button
                  onClick={() => onRemoveDay(iso)}
                  style={{ background: "none", border: "none", padding: 0, display: "flex", cursor: "pointer", color: C.light }}
                >
                  <IconX size={12} />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Step header ──────────────────────────────────────────────────────────────

function StepHeader({ step, total, title, subtitle, onBack }: {
  step: number; total: number; title: string; subtitle?: string; onBack?: () => void;
}) {
  return (
    <div style={{ background: C.primary, padding: "18px 20px 22px", flexShrink: 0 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
        {onBack ? (
          <button onClick={onBack} style={{ background: "none", border: "none", padding: 0, color: "rgba(255,255,255,0.55)", cursor: "pointer", display: "flex" }}>
            <IconArrowLeft size={18} />
          </button>
        ) : <div style={{ width: 18 }} />}
        <span style={{ fontFamily: "'Playfair Display', serif", fontSize: 15, color: "rgba(255,255,255,0.5)", fontWeight: 500 }}>akli</span>
        <div style={{ flex: 1 }} />
        <span style={{ fontSize: 11, color: "rgba(255,255,255,0.4)" }}>
          {step}/{total}
        </span>
      </div>
      <div style={{ display: "flex", gap: 5, marginBottom: 16 }}>
        {Array.from({ length: total }, (_, i) => (
          <div key={i} style={{ flex: 1, height: 3, borderRadius: 2, background: i < step ? C.teal : "rgba(255,255,255,0.18)" }} />
        ))}
      </div>
      <h2 style={{ fontFamily: "'Playfair Display', serif", fontSize: 24, fontWeight: 500, color: C.white, margin: subtitle ? "0 0 4px" : 0 }}>
        {title}
      </h2>
      {subtitle && <p style={{ fontSize: 13, color: "rgba(255,255,255,0.5)", margin: 0 }}>{subtitle}</p>}
    </div>
  );
}

// ─── Generating screen ────────────────────────────────────────────────────────

const GEN_SCENES = [
  { msg: "Opening the weekly menu…" },
  { msg: "Flipping the perfect crepe…" },
  { msg: "Balancing your macros…" },
  { msg: "Packaging it all up for you…" },
];

function SceneCalendar() {
  return (
    <svg viewBox="0 0 100 100" width={130} height={130}>
      <style>{`
        @keyframes calCell {
          0%,100% { opacity:0; transform:scale(.3); transform-box:fill-box; transform-origin:center; }
          40%,60% { opacity:1; transform:scale(1);   transform-box:fill-box; transform-origin:center; }
        }
        @keyframes calBounce {
          0%,100% { transform:translateY(0); }
          50%      { transform:translateY(-5px); }
        }
      `}</style>
      <g style={{ animation: "calBounce 2s ease-in-out infinite" }}>
        <rect x="15" y="22" width="70" height="68" rx="7" fill="#fff" stroke={C.teal} strokeWidth="2.5"/>
        <rect x="15" y="22" width="70" height="22" rx="7" fill={C.teal}/>
        <rect x="15" y="36" width="70" height="8"  fill={C.teal}/>
        <rect x="33" y="15" width="5" height="14" rx="2.5" fill={C.primary}/>
        <rect x="62" y="15" width="5" height="14" rx="2.5" fill={C.primary}/>
        <text x="50" y="34" textAnchor="middle" fill="#fff" fontSize="8.5" fontFamily="sans-serif" fontWeight="bold">JUNE</text>
        {[0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,16,17,18].map((i) => {
          const col = i % 7, row = Math.floor(i / 7);
          const cx = 22 + col * 9, cy = 50 + row * 11;
          const delay = ((i * 0.15) % 2).toFixed(2);
          return (
            <rect key={i} x={cx} y={cy} width="7" height="7" rx="2"
              fill={i % 5 === 0 ? C.teal : "#eee9e6"} stroke={C.border} strokeWidth="0.5"
              style={{ animation: `calCell 2s ease-in-out ${delay}s infinite` }}
            />
          );
        })}
      </g>
    </svg>
  );
}

function ScenePan() {
  return (
    <svg viewBox="0 0 100 100" width={130} height={130}>
      <style>{`
        @keyframes crepeFlip {
          0%,100% { transform:translateY(0)   rotate(0deg);   transform-box:fill-box; transform-origin:center; }
          25%      { transform:translateY(-30px) rotate(0deg);   transform-box:fill-box; transform-origin:center; }
          50%      { transform:translateY(-34px) rotate(180deg); transform-box:fill-box; transform-origin:center; }
          75%      { transform:translateY(-28px) rotate(360deg); transform-box:fill-box; transform-origin:center; }
        }
        @keyframes steamPuff {
          0%,100% { opacity:0; transform:translateY(0)   scale(1);   transform-box:fill-box; transform-origin:center; }
          50%      { opacity:.5; transform:translateY(-10px) scale(1.3); transform-box:fill-box; transform-origin:center; }
        }
      `}</style>
      {/* Handle */}
      <rect x="66" y="63" width="25" height="8" rx="4" fill={C.primary}/>
      {/* Pan shadow */}
      <ellipse cx="44" cy="76" rx="28" ry="5" fill="rgba(0,0,0,0.07)"/>
      {/* Pan body */}
      <ellipse cx="44" cy="72" rx="28" ry="8.5" fill={C.primary}/>
      <ellipse cx="44" cy="67" rx="28" ry="8.5" fill="#1d5048"/>
      <ellipse cx="44" cy="64" rx="24" ry="6.5" fill={C.primary}/>
      <ellipse cx="44" cy="62" rx="20" ry="5"   fill="#1d5048"/>
      {/* Crepe */}
      <ellipse cx="44" cy="61" rx="16" ry="4" fill="#f5c84a"
        style={{ animation: "crepeFlip 2.4s ease-in-out infinite" }}/>
      {/* Steam */}
      {[38, 50, 44].map((x, i) => (
        <ellipse key={i} cx={x} cy={50} rx="2.5" ry="3.5" fill={C.teal} opacity="0"
          style={{ animation: `steamPuff 1.6s ease-in-out ${(i * 0.45).toFixed(2)}s infinite` }}/>
      ))}
    </svg>
  );
}

function SceneScale() {
  return (
    <svg viewBox="0 0 100 100" width={130} height={130}>
      <style>{`
        @keyframes scaleBeam { 0%,100%{transform:rotate(-13deg)} 50%{transform:rotate(13deg)} }
        @keyframes plateLeft  { 0%,100%{transform:translateY(7px)}  50%{transform:translateY(-7px)} }
        @keyframes plateRight { 0%,100%{transform:translateY(-7px)} 50%{transform:translateY(7px)} }
      `}</style>
      {/* Base */}
      <rect x="34" y="84" width="32" height="7" rx="3.5" fill={C.primary}/>
      {/* Pole */}
      <rect x="47" y="38" width="6" height="47" rx="3" fill={C.primary}/>
      {/* Top knob */}
      <circle cx="50" cy="38" r="5" fill={C.teal}/>
      {/* Beam */}
      <rect x="16" y="35" width="68" height="6" rx="3" fill={C.teal}
        style={{ animation: "scaleBeam 2s ease-in-out infinite", transformBox: "fill-box", transformOrigin: "center" }}/>
      {/* Left side */}
      <g style={{ animation: "plateLeft 2s ease-in-out infinite", transformBox: "fill-box", transformOrigin: "24px 38px" }}>
        <line x1="24" y1="38" x2="24" y2="60" stroke={C.teal} strokeWidth="1.5"/>
        <ellipse cx="24" cy="63" rx="13" ry="4" fill={C.teal}/>
        <circle cx="20" cy="58" r="5" fill="#e8895a"/>
        <circle cx="28" cy="59" r="3.5" fill="#67b1b0"/>
      </g>
      {/* Right side */}
      <g style={{ animation: "plateRight 2s ease-in-out infinite", transformBox: "fill-box", transformOrigin: "76px 38px" }}>
        <line x1="76" y1="38" x2="76" y2="60" stroke={C.teal} strokeWidth="1.5"/>
        <ellipse cx="76" cy="63" rx="13" ry="4" fill={C.teal}/>
        <circle cx="76" cy="58" r="5" fill="#f5c84a"/>
      </g>
    </svg>
  );
}

function SceneBox() {
  return (
    <svg viewBox="0 0 100 100" width={130} height={130}>
      <style>{`
        @keyframes lidDown {
          0%,20%  { transform:translateY(-18px); }
          55%,100%{ transform:translateY(0); }
        }
        @keyframes boxPop {
          0%,100%{ transform:translateY(0); }
          50%    { transform:translateY(-5px); }
        }
        @keyframes bowAppear {
          0%,50% { opacity:0; transform:scale(.2); transform-box:fill-box; transform-origin:center; }
          75%,100%{ opacity:1; transform:scale(1);  transform-box:fill-box; transform-origin:center; }
        }
      `}</style>
      <g style={{ animation: "boxPop 2.4s ease-in-out infinite" }}>
        {/* Box body */}
        <rect x="20" y="52" width="60" height="40" rx="5" fill={C.teal}/>
        <rect x="20" y="52" width="60" height="40" rx="5" fill="none" stroke={C.primary} strokeWidth="1.5"/>
        {/* Vertical ribbon */}
        <rect x="47" y="52" width="6" height="40" fill={C.primary} opacity="0.35"/>
        {/* Lid */}
        <g style={{ animation: "lidDown 2.4s ease-in-out infinite", transformBox: "fill-box", transformOrigin: "50px 52px" }}>
          <rect x="18" y="42" width="64" height="12" rx="5" fill={C.primary}/>
          <rect x="18" y="50" width="64" height="4"  fill="rgba(0,0,0,0.2)"/>
          {/* Horizontal ribbon on lid */}
          <rect x="18" y="46" width="64" height="5" fill={C.teal} opacity="0.4"/>
        </g>
        {/* Bow — appears after lid closes */}
        <g style={{ animation: "bowAppear 2.4s ease-in-out infinite" }}>
          <ellipse cx="43" cy="42" rx="7" ry="4.5" fill={C.teal} transform="rotate(-20,43,42)"/>
          <ellipse cx="57" cy="42" rx="7" ry="4.5" fill={C.teal} transform="rotate(20,57,42)"/>
          <circle  cx="50" cy="42" r="4" fill={C.teal}/>
          <circle  cx="50" cy="42" r="2" fill="#fff" opacity="0.4"/>
        </g>
      </g>
    </svg>
  );
}

function ScenesPlayer({ title, messages, scenes }: {
  title: string; messages: { msg: string }[]; scenes: Array<() => React.JSX.Element>;
}) {
  const [scene, setScene] = useState(0);
  const [visible, setVisible] = useState(true);

  useEffect(() => {
    const t = setInterval(() => {
      setVisible(false);
      setTimeout(() => {
        setScene(s => (s + 1) % messages.length);
        setVisible(true);
      }, 350);
    }, 3400);
    return () => clearInterval(t);
  }, [messages.length]);

  const SceneComp = scenes[scene % scenes.length];

  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: 40, background: C.offWhite }}>
      <div style={{
        opacity: visible ? 1 : 0,
        transition: "opacity 0.35s ease",
        display: "flex", flexDirection: "column", alignItems: "center", gap: 20,
      }}>
        <SceneComp />
        <div style={{ textAlign: "center" }}>
          <h3 style={{ margin: "0 0 6px", fontSize: 20, fontFamily: "'Playfair Display', serif", fontWeight: 500 }}>
            {title}
          </h3>
          <p style={{ fontSize: 13, color: C.muted, margin: 0, minHeight: 20 }}>
            {messages[scene % messages.length].msg}
          </p>
        </div>
      </div>
    </div>
  );
}

function GeneratingScreen() {
  return <ScenesPlayer title="Building your plan" messages={GEN_SCENES} scenes={[SceneCalendar, ScenePan, SceneScale, SceneBox]} />;
}

// ─── Confirming screen scenes ──────────────────────────────────────────────────

const CONFIRM_SCENES = [
  { msg: "Sending your order to the kitchen…" },
  { msg: "Akli's chefs are firing up the stove…" },
  { msg: "Weighing every gram of your macros…" },
  { msg: "Boxing it up and calling the scooter…" },
];

function SceneTicket() {
  return (
    <svg viewBox="0 0 100 100" width={130} height={130}>
      <style>{`
        @keyframes ticketPrint {
          0%,15%  { transform:translateY(-26px); opacity:0; transform-box:fill-box; transform-origin:center; }
          45%,100%{ transform:translateY(0);      opacity:1; transform-box:fill-box; transform-origin:center; }
        }
        @keyframes printerBlink { 0%,100%{opacity:1} 50%{opacity:.4} }
        @keyframes bellShake {
          0%,100%{ transform:rotate(0deg); transform-box:fill-box; transform-origin:50% 0%; }
          20%{ transform:rotate(-8deg); } 40%{ transform:rotate(8deg); } 60%{ transform:rotate(-5deg); } 80%{ transform:rotate(5deg); }
        }
      `}</style>
      {/* Printer body */}
      <rect x="22" y="38" width="56" height="22" rx="5" fill={C.primary}/>
      <circle cx="70" cy="49" r="2.5" fill={C.teal} style={{ animation: "printerBlink 1.4s ease-in-out infinite" }}/>
      {/* Slot */}
      <rect x="30" y="36" width="40" height="4" rx="2" fill="#1d5048"/>
      {/* Printed ticket */}
      <g style={{ animation: "ticketPrint 2.6s ease-in-out infinite", transformBox: "fill-box", transformOrigin: "center" }}>
        <rect x="33" y="14" width="34" height="40" rx="2" fill="#fff" stroke={C.border} strokeWidth="1"/>
        {[0,1,2,3,4].map(i => (
          <rect key={i} x="37" y={20 + i * 6} width={i % 2 === 0 ? 26 : 18} height="2.6" rx="1.3" fill={i === 0 ? C.teal : "#d8d3cd"}/>
        ))}
      </g>
      {/* Base/legs */}
      <rect x="26" y="60" width="48" height="6" rx="3" fill="#1d5048"/>
      {/* Service bell on the side */}
      <g style={{ animation: "bellShake 2.6s ease-in-out infinite 1.3s" }}>
        <path d="M10 78 a9 9 0 0 1 18 0 z" fill={C.teal}/>
        <rect x="8" y="78" width="22" height="3" rx="1.5" fill={C.teal}/>
        <circle cx="19" cy="83" r="2" fill={C.primary}/>
      </g>
    </svg>
  );
}

function SceneChef() {
  return (
    <svg viewBox="0 0 100 100" width={130} height={130}>
      <style>{`
        @keyframes stir { 0%,100%{ transform:rotate(-18deg); } 50%{ transform:rotate(18deg); } }
        @keyframes potSteam {
          0%,100% { opacity:0; transform:translateY(0) scale(.8); transform-box:fill-box; transform-origin:center; }
          50%      { opacity:.55; transform:translateY(-14px) scale(1.25); transform-box:fill-box; transform-origin:center; }
        }
        @keyframes hatBob { 0%,100%{ transform:translateY(0); } 50%{ transform:translateY(-3px); } }
      `}</style>
      {/* Pot */}
      <ellipse cx="50" cy="78" rx="26" ry="6" fill="rgba(0,0,0,0.07)"/>
      <path d="M26 58 h48 l-5 20 a4 4 0 0 1 -4 4 h-30 a4 4 0 0 1 -4 -4 z" fill={C.teal}/>
      <rect x="22" y="54" width="56" height="8" rx="4" fill={C.primary}/>
      <rect x="14" y="56" width="10" height="4" rx="2" fill={C.primary}/>
      <rect x="76" y="56" width="10" height="4" rx="2" fill={C.primary}/>
      {/* Steam */}
      {[40, 50, 60].map((x, i) => (
        <ellipse key={i} cx={x} cy={46} rx="3" ry="4" fill="#fff" opacity="0"
          style={{ animation: `potSteam 1.8s ease-in-out ${(i * 0.4).toFixed(2)}s infinite` }}/>
      ))}
      {/* Spoon stirring */}
      <g style={{ animation: "stir 1.6s ease-in-out infinite", transformBox: "fill-box", transformOrigin: "50px 56px" }}>
        <rect x="48.5" y="20" width="3" height="38" rx="1.5" fill="#caa15a"/>
        <ellipse cx="50" cy="20" rx="6" ry="4" fill="#caa15a"/>
      </g>
      {/* Chef hat peeking top-left */}
      <g style={{ animation: "hatBob 2s ease-in-out infinite" }}>
        <ellipse cx="16" cy="30" rx="10" ry="11" fill="#fff" stroke={C.border} strokeWidth="1"/>
        <rect x="7" y="36" width="18" height="8" rx="3" fill="#fff" stroke={C.border} strokeWidth="1"/>
      </g>
    </svg>
  );
}

function SceneScooter() {
  return (
    <svg viewBox="0 0 100 100" width={130} height={130}>
      <style>{`
        @keyframes scooterDrive {
          0%,100% { transform:translateX(0); }
          50%      { transform:translateX(8px); }
        }
        @keyframes wheelSpin { 0%{ transform:rotate(0deg); } 100%{ transform:rotate(360deg); } }
        @keyframes dashMove { 0%{ stroke-dashoffset:0; } 100%{ stroke-dashoffset:-20; } }
      `}</style>
      {/* Motion lines */}
      <g stroke={C.border} strokeWidth="2" strokeDasharray="6 6" style={{ animation: "dashMove 0.6s linear infinite" }}>
        <line x1="8" y1="40" x2="26" y2="40"/>
        <line x1="4" y1="50" x2="24" y2="50"/>
        <line x1="10" y1="60" x2="28" y2="60"/>
      </g>
      <g style={{ animation: "scooterDrive 1.4s ease-in-out infinite", transformBox: "fill-box", transformOrigin: "center" }}>
        {/* Delivery box on back */}
        <rect x="62" y="38" width="22" height="20" rx="3" fill={C.teal}/>
        <rect x="62" y="38" width="22" height="20" rx="3" fill="none" stroke={C.primary} strokeWidth="1.2"/>
        <path d="M68 38 v20 M78 38 v20" stroke={C.primary} strokeWidth="1" opacity="0.4"/>
        {/* Body */}
        <path d="M30 64 h26 l8 -10 h12" stroke={C.primary} strokeWidth="4" fill="none" strokeLinecap="round"/>
        <path d="M58 54 v-14" stroke={C.primary} strokeWidth="4" strokeLinecap="round"/>
        <path d="M52 40 h14" stroke={C.primary} strokeWidth="4" strokeLinecap="round"/>
        {/* Seat */}
        <rect x="40" y="58" width="16" height="5" rx="2.5" fill={C.primary}/>
        {/* Wheels */}
        <g style={{ animation: "wheelSpin 0.5s linear infinite", transformBox: "fill-box", transformOrigin: "30px 70px" }}>
          <circle cx="30" cy="70" r="8" fill="none" stroke={C.primary} strokeWidth="3"/>
          <line x1="30" y1="64" x2="30" y2="76" stroke={C.primary} strokeWidth="1.5"/>
          <line x1="24" y1="70" x2="36" y2="70" stroke={C.primary} strokeWidth="1.5"/>
        </g>
        <g style={{ animation: "wheelSpin 0.5s linear infinite", transformBox: "fill-box", transformOrigin: "68px 70px" }}>
          <circle cx="68" cy="70" r="8" fill="none" stroke={C.primary} strokeWidth="3"/>
          <line x1="68" y1="64" x2="68" y2="76" stroke={C.primary} strokeWidth="1.5"/>
          <line x1="62" y1="70" x2="74" y2="70" stroke={C.primary} strokeWidth="1.5"/>
        </g>
      </g>
    </svg>
  );
}

function ConfirmingScreen() {
  return <ScenesPlayer title="Confirming your order" messages={CONFIRM_SCENES} scenes={[SceneTicket, SceneChef, SceneScale, SceneScooter]} />;
}

// ─── Meal row ─────────────────────────────────────────────────────────────────

type SaladChange = { removed: boolean; subrecipe_id?: number | null };

// One line under a meal for its side salad: the salad (Remove), a removed
// salad (Add back), or — when the client's My Tastes left this meal without
// one — an "Add a salad" picker of the recipe's own salad + the house salad.
function SaladLine({ meal, onChange }: { meal: Meal; onChange: (change: SaladChange) => void }) {
  const [picking, setPicking] = useState(false);
  const salad = meal.subrecipes.find(s => s.is_side_salad);
  const options = meal.side_salad_options ?? [];
  const linkBtn: React.CSSProperties = {
    background: "none", border: "none", padding: 0, fontSize: 10.5, fontWeight: 600,
    color: C.tealDark, cursor: "pointer", textDecoration: "underline",
  };

  let label: string;
  let action: React.ReactNode;
  if (salad) {
    label = salad.name;
    // An added salad goes back to "follow my preferences"; a default one is removed.
    action = (
      <button style={linkBtn} onClick={() => onChange(meal.side_salad_subrecipe_id != null
        ? { removed: false, subrecipe_id: null }
        : { removed: true })}>
        Remove
      </button>
    );
  } else if (meal.side_salad_removed) {
    label = "Salad removed — you get more food across your day instead";
    action = <button style={linkBtn} onClick={() => onChange({ removed: false })}>Add back</button>;
  } else if (options.length > 0) {
    label = "No salad (your preferences)";
    action = <button style={linkBtn} onClick={() => setPicking(p => !p)}>{picking ? "Cancel" : "Add a salad"}</button>;
  } else {
    return null;
  }

  return (
    <div style={{ margin: "5px 0 0" }}>
      <p style={{ fontSize: 10.5, color: C.muted, margin: 0, display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
        <span>🥗 {label}</span>
        {action}
      </p>
      {picking && !salad && (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 5 }}>
          {options.map(o => (
            <button
              key={o.subrecipe_id}
              onClick={() => { setPicking(false); onChange({ removed: false, subrecipe_id: o.subrecipe_id }); }}
              style={{
                padding: "4px 10px", borderRadius: 20, fontSize: 11, cursor: "pointer",
                border: `1px solid ${C.border}`, background: C.white, color: C.tealDark, fontWeight: 600,
              }}
            >
              + {o.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function MealRow({ meal, onRemove, onReplace, onSaladChange, expanded, conflicts }: {
  meal: Meal; onRemove: () => void; onReplace: () => void; onSaladChange: (change: SaladChange) => void; expanded?: boolean;
  conflicts?: { key: string; label: string }[];
}) {
  const [imgErr, setImgErr] = useState(false);
  return (
    <div style={{ padding: "10px 0", borderBottom: `1px solid ${C.border}` }}>
      <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
        <div style={{ width: 48, height: 48, borderRadius: 9, overflow: "hidden", flexShrink: 0, background: C.offWhite, display: "flex", alignItems: "center", justifyContent: "center" }}>
          {meal.photo && !imgErr
            // eslint-disable-next-line @next/next/no-img-element
            ? <img src={meal.photo} alt="" onError={() => setImgErr(true)} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
            : <IconLeaf size={18} color={C.light} />
          }
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <p style={{ fontSize: 13, fontWeight: 600, margin: "0 0 3px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {meal.recipe_name}
          </p>
          <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
            <span style={mealBadgeStyle(meal.meal_type)}>
              {meal.meal_type.charAt(0).toUpperCase() + meal.meal_type.slice(1)}
            </span>
            <span style={{ fontSize: 10.5, color: C.light }}>
              {Math.round(meal.macros.kcal)} kcal · {Math.round(meal.macros.protein)}g protein
              {expanded && ` · ${Math.round(meal.macros.carbs)}g carbs · ${Math.round(meal.macros.fat)}g fat`}
            </span>
          </div>
          {conflicts && conflicts.length > 0 && (
            <p style={{ fontSize: 10.5, color: "#b45309", background: "#fff8e6", borderRadius: 6, padding: "2px 6px", margin: "5px 0 0", display: "inline-block" }}>
              ⚠️ Contains {conflicts.map(c => c.label).join(", ")}
            </p>
          )}
          <SaladLine meal={meal} onChange={onSaladChange} />
        </div>
        <div style={{ display: "flex", gap: 5, flexShrink: 0 }}>
          <button onClick={onReplace} title="Replace" style={{ width: 32, height: 32, padding: 0, display: "flex", alignItems: "center", justifyContent: "center", borderRadius: 8, color: C.muted, background: "none", border: "none", cursor: "pointer" }}>
            <IconRefresh size={14} />
          </button>
          <button onClick={onRemove} title="Remove" style={{ width: 32, height: 32, padding: 0, display: "flex", alignItems: "center", justifyContent: "center", borderRadius: 8, color: C.muted, background: "none", border: "none", cursor: "pointer" }}>
            <IconX size={14} />
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Day card ─────────────────────────────────────────────────────────────────

type MacroTarget = { protein_g: number; carbs_g: number; fat_g: number; kcal: number };

const MEAL_ORDER: Record<string, number> = { breakfast: 0, lunch: 1, snack: 2, dinner: 3 };

// ─── Daily goal card (sticky) ─────────────────────────────────────────────────
//
// Just the flat target — no actual-vs-target comparison, no averaging, no
// commentary on day-to-day variance. Keeps the focus on the goal itself.

function DailyGoalCard({ target }: { target: { protein_g: number; carbs_g: number; fat_g: number; kcal: number } }) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div style={{
      position: "sticky", top: "var(--sat, 0px)", zIndex: 20,
      background: C.white, border: `1px solid ${C.border}`, borderRadius: 14,
      padding: "14px 16px 10px", marginBottom: 14,
      boxShadow: "0 4px 14px rgba(6,51,48,0.08)",
    }}>
      <div style={{ display: "flex", alignItems: "center", gap: 7, marginBottom: 10 }}>
        <div style={{
          width: 26, height: 26, borderRadius: 8, background: "#f0f7f7",
          display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0,
        }}>
          <IconScaleOutline size={15} color={C.tealDark} />
        </div>
        <p style={{ margin: 0, fontSize: 13, fontWeight: 700, color: C.primary }}>Daily goal</p>
      </div>

      <div style={{ display: "flex", gap: 6 }}>
        <div style={{ flex: 1, textAlign: "center", background: C.offWhite, borderRadius: 7, padding: "6px 2px" }}>
          <p style={{ fontSize: 9.5, color: C.light, margin: "0 0 2px", textTransform: "uppercase", letterSpacing: "0.04em" }}>Kcal</p>
          <p style={{ fontSize: 14, fontWeight: 700, margin: 0, color: C.primary }}>{Math.round(target.kcal).toLocaleString("en-US")}</p>
        </div>
        <div style={{ flex: 1, textAlign: "center", background: C.offWhite, borderRadius: 7, padding: "6px 2px" }}>
          <p style={{ fontSize: 9.5, color: C.light, margin: "0 0 2px", textTransform: "uppercase", letterSpacing: "0.04em" }}>Protein</p>
          <p style={{ fontSize: 14, fontWeight: 700, margin: 0, color: C.primary }}>{Math.round(target.protein_g)}g</p>
        </div>
        {expanded && (
          <>
            <div style={{ flex: 1, textAlign: "center", background: C.offWhite, borderRadius: 7, padding: "6px 2px" }}>
              <p style={{ fontSize: 9.5, color: C.light, margin: "0 0 2px", textTransform: "uppercase", letterSpacing: "0.04em" }}>Carbs</p>
              <p style={{ fontSize: 14, fontWeight: 700, margin: 0, color: C.primary }}>{Math.round(target.carbs_g)}g</p>
            </div>
            <div style={{ flex: 1, textAlign: "center", background: C.offWhite, borderRadius: 7, padding: "6px 2px" }}>
              <p style={{ fontSize: 9.5, color: C.light, margin: "0 0 2px", textTransform: "uppercase", letterSpacing: "0.04em" }}>Fat</p>
              <p style={{ fontSize: 14, fontWeight: 700, margin: 0, color: C.primary }}>{Math.round(target.fat_g)}g</p>
            </div>
          </>
        )}
      </div>

      <button
        onClick={() => setExpanded(e => !e)}
        style={{ display: "flex", alignItems: "center", gap: 4, background: "none", border: "none", padding: "8px 0 0", fontSize: 11, color: C.light, cursor: "pointer" }}
      >
        {expanded ? "Hide carbs & fat" : "See carbs & fat"}
        <IconChevronDown size={12} style={{ transform: expanded ? "rotate(180deg)" : "none", transition: "transform 0.2s" }} />
      </button>
    </div>
  );
}

// ─── Plan food summary (floating, toggleable) ──────────────────────────────
//
// A standing tab the user can open/close/reopen any time, not a one-shot
// dismissible toast — that's the whole point for a month-long plan they
// might return to repeatedly. Two independently collapsible sections:
// what's actually in the plan (with how many times), and what from the
// eligible catalog never made it in at all.

function SummarySection({ title, count, expanded, onToggle, children }: {
  title: string; count: number; expanded: boolean; onToggle: () => void; children: ReactNode;
}) {
  return (
    <div style={{ borderTop: `1px solid ${C.border}` }}>
      <button
        onClick={onToggle}
        style={{
          width: "100%", display: "flex", justifyContent: "space-between", alignItems: "center",
          padding: "11px 14px", background: "none", border: "none", cursor: "pointer",
        }}
      >
        <span style={{ fontSize: 12.5, fontWeight: 600, color: C.primary }}>{title} ({count})</span>
        <IconChevronDown size={14} color={C.light} style={{ transform: expanded ? "rotate(180deg)" : "none", transition: "transform 0.2s" }} />
      </button>
      {expanded && <div style={{ padding: "0 14px 12px" }}>{children}</div>}
    </div>
  );
}

function PlanSummaryPanel({ periods, open, onToggle }: { periods: PlanSummaryPeriod[]; open: boolean; onToggle: () => void }) {
  // "used" sections default OPEN, "not planned" sections default CLOSED,
  // per period. Tracked as toggled-away-from-default sets (keyed by
  // period start_date, which is stable across regenerates) rather than
  // an index-keyed initializer, so a period that appears after a
  // regenerate still gets the right default instead of needing to have
  // been known at mount time.
  const [collapsedUsed, setCollapsedUsed] = useState<Set<string>>(new Set());
  const [expandedNotUsed, setExpandedNotUsed] = useState<Set<string>>(new Set());

  // Swipe-to-dismiss: drag the header left or right past SWIPE_CLOSE_PX and
  // let go to close, mirroring the pull-down-to-close gesture users expect
  // on a floating panel that otherwise sits on top of the macro totals.
  const SWIPE_CLOSE_PX = 70;
  const [dragX, setDragX] = useState(0);
  const draggingRef = useRef(false);
  const touchStartXRef = useRef(0);

  // Tapping anywhere outside the panel closes it too, like a popover.
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    function handlePointerDown(e: PointerEvent) {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) onToggle();
    }
    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [open, onToggle]);

  function toggle(set: Set<string>, setSet: (s: Set<string>) => void, key: string) {
    const n = new Set(set);
    n.has(key) ? n.delete(key) : n.add(key);
    setSet(n);
  }

  function handleTouchStart(e: React.TouchEvent<HTMLDivElement>) {
    draggingRef.current = true;
    touchStartXRef.current = e.touches[0].clientX;
  }
  function handleTouchMove(e: React.TouchEvent<HTMLDivElement>) {
    if (!draggingRef.current) return;
    setDragX(e.touches[0].clientX - touchStartXRef.current);
  }
  function handleTouchEnd() {
    draggingRef.current = false;
    if (Math.abs(dragX) > SWIPE_CLOSE_PX) {
      onToggle();
    }
    setDragX(0);
  }

  return (
    <>
      {!open && (
        <button
          onClick={onToggle}
          title="Show food summary"
          aria-label="Show food summary"
          style={{
            position: "fixed", right: 16, top: "calc(82px + var(--sat, 0px))", zIndex: 41,
            width: 40, height: 40, display: "flex", alignItems: "center", justifyContent: "center",
            background: C.tealDark, border: "none", borderRadius: "50%",
            fontSize: 18, lineHeight: 1,
            boxShadow: "0 6px 18px rgba(6,51,48,0.25)", cursor: "pointer",
          }}
        >
          📋
        </button>
      )}

      {open && (
        <div ref={panelRef} style={{
          position: "fixed", top: "calc(126px + var(--sat, 0px))", right: 16, left: 16, margin: "0 auto", maxWidth: 420, zIndex: 40,
          background: C.white, border: `1px solid ${C.border}`, borderRadius: 14,
          boxShadow: "0 10px 28px rgba(6,51,48,0.18)", maxHeight: "65dvh", overflowY: "auto",
          transform: `translateX(${dragX}px)`,
          opacity: Math.max(1 - Math.abs(dragX) / 200, 0.3),
          transition: draggingRef.current ? "none" : "transform 0.2s, opacity 0.2s",
        }}>
          <div
            onTouchStart={handleTouchStart}
            onTouchMove={handleTouchMove}
            onTouchEnd={handleTouchEnd}
            style={{
              display: "flex", justifyContent: "space-between", alignItems: "center", padding: "13px 14px",
              borderBottom: `1px solid ${C.border}`, touchAction: "pan-y",
              position: "sticky", top: 0, background: C.white, borderRadius: "14px 14px 0 0", zIndex: 1,
            }}
          >
            <p style={{ margin: 0, fontSize: 13.5, fontWeight: 700 }}>Your food, at a glance</p>
            <button onClick={onToggle} style={{ background: "none", border: "none", padding: 2, color: C.light, cursor: "pointer" }}>
              <IconX size={16} />
            </button>
          </div>

          {periods.map(period => {
            const key = period.start_date;
            const usedExpanded = !collapsedUsed.has(key);
            const notUsedExpanded = expandedNotUsed.has(key);
            return (
              <div key={key} style={{ borderBottom: `1px solid ${C.border}` }}>
                <p style={{ margin: 0, padding: "11px 14px 0", fontSize: 12, fontWeight: 700, color: C.tealDark }}>
                  {fmtDayChip(period.start_date)} – {fmtDayChip(period.end_date)}
                </p>

                <SummarySection title="What you'll eat" count={period.used.length} expanded={usedExpanded} onToggle={() => toggle(collapsedUsed, setCollapsedUsed, key)}>
                  <ul style={{ margin: 0, padding: 0, listStyle: "none" }}>
                    {period.used.map(u => (
                      <li key={u.recipe_id} style={{ display: "flex", justifyContent: "space-between", gap: 10, fontSize: 12.5, color: C.muted, padding: "3px 0" }}>
                        <span>{u.recipe_name}</span>
                        <span style={{ color: C.light, flexShrink: 0 }}>×{u.times_used}</span>
                      </li>
                    ))}
                  </ul>
                </SummarySection>

                <SummarySection title="Not planned this time" count={period.not_used.length} expanded={notUsedExpanded} onToggle={() => toggle(expandedNotUsed, setExpandedNotUsed, key)}>
                  {period.not_used.length === 0 ? (
                    <p style={{ margin: 0, fontSize: 12.5, color: C.light }}>Nothing missed — every eligible recipe made it into this stretch.</p>
                  ) : (
                    <ul style={{ margin: 0, padding: 0, listStyle: "none" }}>
                      {period.not_used.map(u => (
                        <li key={u.recipe_id} style={{ fontSize: 12.5, color: C.muted, padding: "3px 0" }}>{u.recipe_name}</li>
                      ))}
                    </ul>
                  )}
                </SummarySection>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}

function DayCard({ day, expanded, onToggleExpand, onRemoveDay, onRemoveMeal, onReplaceMeal, onSaladChange, onAddMeal, isOnlyDay, userAllergens, recipeAllergens, showShape = false, onAdjust }: {
  day: PlanDay;
  expanded: boolean;
  onToggleExpand: () => void;
  onRemoveDay: () => void;
  onRemoveMeal: (meal: Meal) => void;
  onReplaceMeal: (meal: Meal) => void;
  onSaladChange: (meal: Meal, change: SaladChange) => void;
  onAddMeal: (mealType: MealType) => void;
  isOnlyDay: boolean;
  userAllergens: AllergenFlags;
  recipeAllergens: Record<number, AllergenFlags>;
  showShape?: boolean;
  onAdjust?: () => void;
}) {
  const presentTypes = new Set(day.meals.map(m => m.meal_type));
  const missingTypes = (["breakfast", "lunch", "snack", "dinner"] as MealType[]).filter(t => !presentTypes.has(t));
  return (
    <div style={{ background: C.white, border: `1px solid ${C.border}`, borderRadius: 14, marginBottom: 12, overflow: "hidden" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "13px 14px 11px", background: "#faf9f7", borderBottom: `1px solid ${C.border}` }}>
        <span style={{ fontSize: 13.5, fontWeight: 600 }}>{fmtDayFull(day.date)}</span>
        <button
          onClick={onRemoveDay}
          disabled={isOnlyDay}
          title={isOnlyDay ? "Your plan needs at least one day — remove this from the days step instead" : undefined}
          style={{
            background: "none", border: "none", fontSize: 12,
            color: isOnlyDay ? "#c9c4be" : C.light, padding: "3px 0",
            cursor: isOnlyDay ? "not-allowed" : "pointer",
          }}
        >
          Remove day
        </button>
      </div>
      {isOnlyDay && (
        <p style={{ margin: 0, padding: "0 14px 8px", fontSize: 11.5, color: C.light, background: "#faf9f7" }}>
          This is your only day — go back to the days step if you want to remove it.
        </p>
      )}
      {showShape && (
        <DayShapeAlert
          day={day}
          onSwap={mealType => { const m = day.meals.find(x => x.meal_type === mealType); if (m) onReplaceMeal(m); }}
          onAdjust={onAdjust}
        />
      )}
      <div style={{ padding: "0 14px" }}>
        {[...day.meals].sort((a, b) => (MEAL_ORDER[a.meal_type] ?? 9) - (MEAL_ORDER[b.meal_type] ?? 9)).map((meal) => (
          <MealRow
            key={meal.meal_key}
            meal={meal}
            onRemove={() => onRemoveMeal(meal)}
            onReplace={() => onReplaceMeal(meal)}
            onSaladChange={change => onSaladChange(meal, change)}
            expanded={expanded}
            conflicts={conflictingAllergens(userAllergens, recipeAllergens[meal.recipe_id])}
          />
        ))}
        {missingTypes.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 7, padding: "8px 0 10px" }}>
            {missingTypes.map(t => (
              <button key={t} onClick={() => onAddMeal(t)} style={{
                display: "flex", alignItems: "center", gap: 5, padding: "7px 12px", borderRadius: 20,
                border: `1px dashed ${C.border}`, background: "none", fontSize: 12, color: C.tealDark, cursor: "pointer",
              }}>
                + Add {MEAL_LABELS[t]}
              </button>
            ))}
          </div>
        )}
      </div>
      <div style={{ display: "flex", gap: 6, padding: "10px 14px 6px" }}>
        <div style={{ flex: 1, textAlign: "center", background: C.offWhite, borderRadius: 7, padding: "5px 2px 6px" }}>
          <p style={{ fontSize: 9.5, color: C.light, margin: "0 0 2px", textTransform: "uppercase", letterSpacing: "0.04em" }}>Kcal</p>
          <p style={{ fontSize: 13, fontWeight: 700, margin: 0, color: C.primary }}>{Math.round(day.totals.kcal).toLocaleString("en-US")}</p>
        </div>
        <div style={{ flex: 1, textAlign: "center", background: C.offWhite, borderRadius: 7, padding: "5px 2px 6px" }}>
          <p style={{ fontSize: 9.5, color: C.light, margin: "0 0 2px", textTransform: "uppercase", letterSpacing: "0.04em" }}>Protein</p>
          <p style={{ fontSize: 13, fontWeight: 700, margin: 0, color: C.primary }}>{Math.round(day.totals.protein)}g</p>
        </div>
        {expanded && (
          <>
            <div style={{ flex: 1, textAlign: "center", background: C.offWhite, borderRadius: 7, padding: "5px 2px 6px" }}>
              <p style={{ fontSize: 9.5, color: C.light, margin: "0 0 2px", textTransform: "uppercase", letterSpacing: "0.04em" }}>Carbs</p>
              <p style={{ fontSize: 13, fontWeight: 700, margin: 0, color: C.primary }}>{Math.round(day.totals.carbs)}g</p>
            </div>
            <div style={{ flex: 1, textAlign: "center", background: C.offWhite, borderRadius: 7, padding: "5px 2px 6px" }}>
              <p style={{ fontSize: 9.5, color: C.light, margin: "0 0 2px", textTransform: "uppercase", letterSpacing: "0.04em" }}>Fat</p>
              <p style={{ fontSize: 13, fontWeight: 700, margin: 0, color: C.primary }}>{Math.round(day.totals.fat)}g</p>
            </div>
          </>
        )}
      </div>
      <button
        onClick={onToggleExpand}
        style={{ display: "flex", alignItems: "center", gap: 4, background: "none", border: "none", padding: "0 14px 10px", fontSize: 11, color: C.light, cursor: "pointer" }}
      >
        {expanded ? "Hide carbs & fat" : "See carbs & fat"}
        <IconChevronDown size={12} style={{ transform: expanded ? "rotate(180deg)" : "none", transition: "transform 0.2s" }} />
      </button>
    </div>
  );
}

// ─── Remove meal sheet ────────────────────────────────────────────────────────

function RemoveMealSheet({ meal, onClose, onSpread, onEatingOut }: {
  meal: Meal; onClose: () => void; onSpread: () => void; onEatingOut: () => void;
}) {
  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, zIndex: 50, background: "rgba(6,51,48,0.55)", backdropFilter: "blur(4px)", display: "flex", alignItems: "flex-end", justifyContent: "center" }}>
      <div onClick={e => e.stopPropagation()} style={{ width: "100%", maxWidth: 480, background: C.white, borderRadius: "18px 18px 0 0", padding: "22px 20px 40px", animation: "slideUp 0.22s ease" }}>
        <h3 style={{ margin: "0 0 4px", fontSize: 18 }}>Remove {meal.recipe_name}?</h3>
        <p style={{ fontSize: 13, color: C.muted, margin: "0 0 20px" }}>What happens to those calories?</p>
        <button onClick={onSpread} style={{ width: "100%", marginBottom: 10, padding: "14px 16px", textAlign: "left", borderRadius: 12, border: `1px solid ${C.border}`, background: C.white, cursor: "pointer" }}>
          <p style={{ margin: "0 0 2px", fontWeight: 600, fontSize: 13.5 }}>Spread across my other meals</p>
          <p style={{ margin: 0, fontSize: 12, color: C.muted }}>Daily calorie target stays the same.</p>
        </button>
        <button onClick={onEatingOut} style={{ width: "100%", padding: "14px 16px", textAlign: "left", borderRadius: 12, border: `1px solid ${C.border}`, background: C.white, cursor: "pointer" }}>
          <p style={{ margin: "0 0 2px", fontWeight: 600, fontSize: 13.5 }}>I&apos;m eating out for this meal</p>
          <p style={{ margin: 0, fontSize: 12, color: C.muted }}>Those calories are removed from my day.</p>
        </button>
      </div>
    </div>
  );
}

// ─── Replace meal sheet ───────────────────────────────────────────────────────

function ReplaceMealSheet({ meal, date, recipes, onClose, onSelect, mode = "replace" }: {
  meal: { meal_type: MealType; recipe_id?: number }; date: string; recipes: RecipeRow[]; onClose: () => void; onSelect: (id: number) => void;
  mode?: "replace" | "add";
}) {
  const compatible = recipes.filter(r => {
    if (meal.recipe_id != null && r.id === meal.recipe_id) return false;
    const t = meal.meal_type;
    return (t === "breakfast" && r.could_be_breakfast)
        || (t === "lunch"     && r.could_be_lunch)
        || (t === "dinner"    && r.could_be_dinner)
        || (t === "snack"     && r.could_be_snack);
  });
  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, zIndex: 50, background: "rgba(6,51,48,0.55)", backdropFilter: "blur(4px)", display: "flex", alignItems: "flex-end", justifyContent: "center" }}>
      <div onClick={e => e.stopPropagation()} style={{ width: "100%", maxWidth: 480, background: C.white, borderRadius: "18px 18px 0 0", maxHeight: "72dvh", display: "flex", flexDirection: "column", animation: "slideUp 0.22s ease" }}>
        <div style={{ padding: "20px 20px 14px", borderBottom: `1px solid ${C.border}`, flexShrink: 0 }}>
          <h3 style={{ margin: "0 0 3px", fontSize: 18 }}>{mode === "add" ? `Add ${meal.meal_type}` : `Replace ${meal.meal_type}`}</h3>
          <p style={{ margin: 0, fontSize: 12.5, color: C.muted }}>What&apos;s cooking on {new Date(date + "T12:00:00").toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "short" })}</p>
        </div>
        <div style={{ overflowY: "auto", padding: "6px 20px 36px" }}>
          <SwapRecipeList recipes={compatible} date={date} mealType={meal.meal_type} onPick={onSelect} />
        </div>
      </div>
    </div>
  );
}

// ─── Daily breakdown (collapsible, in checkout) ───────────────────────────────

// ─── Recipe preferences section (step 1) ─────────────────────────────────────

function PreferencesSection({
  weeks, initialPrefs, selectedDates, excludedMeals,
}: {
  weeks: OrderableWeek[];
  initialPrefs: Record<number, PrefRating>;
  selectedDates: Set<string>;
  excludedMeals: Set<MealType>;
}) {
  const router = useRouter();

  const ALL: MealType[] = ["breakfast", "lunch", "snack", "dinner"];
  const includedMealTypes = ALL.filter(m => !excludedMeals.has(m));

  const relevantWeeks = selectedDates.size > 0
    ? weeks.filter(w => w.weekdays.some(d => selectedDates.has(d)))
    : weeks;

  const baseRecipes = Array.from(new Map(
    relevantWeeks.flatMap(w => w.recipes).map(r => [r.id, r])
  ).values()).filter(r =>
    includedMealTypes.some(m => r[`could_be_${m}` as keyof RecipeRow])
  );

  const ratedCount   = baseRecipes.filter(r => initialPrefs[r.id] != null).length;
  const dislikeCount = baseRecipes.filter(r => initialPrefs[r.id] === "dislike" || initialPrefs[r.id] === "skip").length;

  const subtitle = selectedDates.size === 0
    ? "Pick dates above to see which dishes are on your menu"
    : baseRecipes.length === 0
      ? "No recipes found for these dates"
      : ratedCount === 0
        ? `${baseRecipes.length} dishes in this menu · none rated yet`
        : dislikeCount > 0
          ? `${ratedCount} of ${baseRecipes.length} rated · ${dislikeCount} disliked dish${dislikeCount === 1 ? "" : "es"} in this menu`
          : `${ratedCount} of ${baseRecipes.length} rated`;

  return (
    <div
      style={{
        marginTop: 8, background: C.white, border: `1px solid ${C.border}`, borderRadius: 12,
        padding: "14px 16px", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12,
      }}
    >
      <div style={{ minWidth: 0 }}>
        <p style={{ margin: "0 0 2px", fontSize: 13.5, fontWeight: 600 }}>My Tastes</p>
        <p style={{ margin: 0, fontSize: 11.5, color: C.light }}>{subtitle}</p>
      </div>
      <button
        onClick={() => router.push("/tastes")}
        style={{
          flexShrink: 0, padding: "8px 14px", borderRadius: 20, fontSize: 12.5, fontWeight: 600,
          border: `1px solid ${C.teal}`, background: C.white, color: C.teal, cursor: "pointer",
        }}
      >
        {ratedCount > 0 ? "Edit in My Tastes" : "Rate in My Tastes"}
      </button>
    </div>
  );
}

// ─── Checkout amount-due (single source of truth) ─────────────────────────────
// Computed once here and used both by the checkout screen's own display AND
// by handleConfirm() right before it's actually charged — a future change to
// this formula (a fee, a rounding rule) must land in one place, or the
// number the client sees just before confirming can silently disagree with
// what's actually sent to confirmOrder().

function computeAmountDue({
  checkoutData, useWalletCredit, walletTopupInput, estDayPrice, dayCount,
}: {
  checkoutData: CheckoutSummaryResponse | null;
  useWalletCredit: boolean;
  walletTopupInput: string;
  estDayPrice: number | null;
  dayCount: number;
}) {
  const bd = checkoutData?.price_breakdown;
  // Falls back to the pre-checkout estimate only while checkoutData hasn't
  // loaded yet — handleConfirm never hits this branch since it only ever
  // runs once checkoutData is already present.
  const totalPrice = bd?.final_price ?? (estDayPrice !== null ? estDayPrice * dayCount : null);
  const walletMaxApplicable = bd?.wallet_max_applicable ?? 0;
  const walletApplied = useWalletCredit ? walletMaxApplicable : 0;
  const walletTopupAmount = parseFloat(walletTopupInput) || 0;
  const amountDue = totalPrice !== null ? Math.max(totalPrice - walletApplied, 0) + walletTopupAmount : null;
  return { totalPrice, walletApplied, walletTopupAmount, amountDue };
}

// ─── Daily breakdown (collapsible, in checkout) ───────────────────────────────

function DailyBreakdown({ breakdown }: {
  breakdown: CheckoutSummaryResponse["price_breakdown"]["daily_breakdown"];
}) {
  const [open, setOpen] = useState(false);

  return (
    <div style={{ marginTop: 10, borderTop: `1px solid ${C.border}`, paddingTop: 10 }}>
      <button
        onClick={() => setOpen(o => !o)}
        style={{ width: "100%", background: "none", border: "none", display: "flex", justifyContent: "space-between", alignItems: "center", cursor: "pointer", padding: 0 }}
      >
        <span style={{ fontSize: 12.5, color: C.muted }}>Per-day breakdown</span>
        <IconChevronDown size={15} color={C.light} style={{ transform: open ? "rotate(180deg)" : "none", transition: "transform 0.2s" }} />
      </button>
      {open && (
        <div style={{ marginTop: 10, display: "flex", flexDirection: "column", gap: 7 }}>
          {breakdown.map(d => {
            const dayDiscount = d.original_total_price - d.total_price;
            return (
              <div key={d.date} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12.5 }}>
                <span style={{ color: C.muted }}>
                  {new Date(d.date + "T12:00:00").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })}
                </span>
                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  {dayDiscount > 0.005 && (
                    <span style={{ fontSize: 11, color: C.tealDark }}>
                      -${dayDiscount.toFixed(2)} promo
                    </span>
                  )}
                  {d.delivery_applied && (
                    <span style={{ fontSize: 11, color: d.delivery_fee === 0 ? C.tealDark : C.light }}>
                      {d.delivery_fee === 0 ? "free delivery" : `+$${d.delivery_fee.toFixed(2)} delivery`}
                    </span>
                  )}
                  <span style={{ fontWeight: 600 }}>${d.total_price_with_delivery.toFixed(2)}</span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ─── Delivery card (checkout) ─────────────────────────────────────────────────
// Mirrors Flask order_service._get_slot_period: a slot starting before noon
// delivers the SAME day as the meals, otherwise the evening before. Keep the
// two in sync — this is display only, the real delivery rows are written by
// /confirm_order. Multi-day bags are grouped later by admin, so this shows the
// default one-bag-per-day schedule.

function isMorningSlot(s: Pick<DeliverySlot, "start_time">) {
  return Number((s.start_time ?? "18:00").split(":")[0]) < 12;
}

function sortSlots(slots: DeliverySlot[]) {
  return [...slots].sort((a, b) => (a.start_time ?? "").localeCompare(b.start_time ?? ""));
}

// Default = earliest evening-before slot (the usual service); only falls back
// to a morning slot when no evening one exists. Explicit so adding a slot
// never silently changes what customers get by default.
function defaultSlotId(slots: DeliverySlot[]) {
  const sorted = sortSlots(slots);
  return (sorted.find(s => !isMorningSlot(s)) ?? sorted[0])?.id ?? null;
}

function SlotButton({ s, selected, onSelect }: { s: DeliverySlot; selected: boolean; onSelect: (id: number) => void }) {
  return (
    <button onClick={() => onSelect(s.id)} style={{
      padding: "11px 14px", textAlign: "left", borderRadius: 10,
      border: `2px solid ${selected ? C.tealDark : C.border}`,
      background: selected ? "#f0f7f7" : C.white,
      fontSize: 13.5, cursor: "pointer",
    }}>
      {fmtTime(s.start_time)} – {fmtTime(s.end_time)}
    </button>
  );
}

function DeliveryCard({ slots, slotId, onSelect, mealDates }: {
  slots: DeliverySlot[];
  slotId: number | null;
  onSelect: (id: number) => void;
  mealDates: string[];
}) {
  const [showAll, setShowAll] = useState(false);
  const sorted = sortSlots(slots);
  const slot = sorted.find(s => s.id === slotId) ?? sorted[0];
  const start = slot?.start_time ?? "18:00";
  const end   = slot?.end_time ?? "21:00";
  const isMorning = slot ? isMorningSlot(slot) : false;
  const eveningSlots = sorted.filter(s => !isMorningSlot(s));
  const morningSlots = sorted.filter(s => isMorningSlot(s));
  // Only split into categories when both kinds exist.
  const grouped = eveningSlots.length > 0 && morningSlots.length > 0;
  const slotWindow = `${fmtTime(start)} – ${fmtTime(end)}`;

  const fmt = (iso: string) =>
    new Date(iso + "T12:00:00").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
  const deliveryOf = (meal: string) => {
    if (isMorning) return meal;
    const d = new Date(meal + "T12:00:00");
    d.setDate(d.getDate() - 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };

  const dates = [...mealDates].sort();
  const first = dates[0];
  const part  = isMorning ? "morning" : "evening";

  return (
    <div style={{ background: C.white, border: `1px solid ${C.border}`, borderRadius: 14, padding: "14px 16px", marginBottom: 12 }}>
      <p style={{ fontSize: 12.5, fontWeight: 600, margin: "0 0 10px" }}>Delivery</p>

      {grouped ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 14, marginBottom: 12 }}>
          {[
            { title: "The evening before", sub: "In your fridge for the morning", list: eveningSlots },
            { title: "The same morning", sub: "Fresh on the day you eat", list: morningSlots },
          ].map(g => (
            <div key={g.title}>
              <p style={{ margin: "0 0 1px", fontSize: 12, fontWeight: 600, color: C.primary }}>{g.title}</p>
              <p style={{ margin: "0 0 7px", fontSize: 11, color: C.light }}>{g.sub}</p>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {g.list.map(s => <SlotButton key={s.id} s={s} selected={slot?.id === s.id} onSelect={onSelect} />)}
              </div>
            </div>
          ))}
        </div>
      ) : sorted.length > 1 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 12 }}>
          {sorted.map(s => <SlotButton key={s.id} s={s} selected={slot?.id === s.id} onSelect={onSelect} />)}
        </div>
      )}

      {first && (
        <div style={{ background: "#f0f7f7", borderRadius: 10, padding: "11px 12px" }}>
          <p style={{ margin: "0 0 2px", fontSize: 11.5, color: C.tealDark }}>Your first bag arrives</p>
          <p style={{ margin: "0 0 4px", fontSize: 15, fontWeight: 600, color: C.primary }}>
            {fmt(deliveryOf(first))}, {part} · {slotWindow}
          </p>
          <p style={{ margin: 0, fontSize: 12, color: C.muted }}>
            {isMorning
              ? <>Delivered <strong>the same morning</strong> — for your {fmt(first)} meals.</>
              : <>Delivered <strong>the evening before</strong> — for your {fmt(first)} meals.</>}
          </p>
        </div>
      )}

      {dates.length > 1 && (
        <>
          <button
            onClick={() => setShowAll(o => !o)}
            style={{ marginTop: 10, width: "100%", background: "none", border: "none", padding: 0, cursor: "pointer",
              display: "flex", justifyContent: "space-between", alignItems: "center" }}
          >
            <span style={{ fontSize: 12.5, color: C.tealDark, fontWeight: 600 }}>
              {showAll ? "Hide delivery days" : `See all ${dates.length} deliveries`}
            </span>
            <IconChevronDown size={15} color={C.tealDark} style={{ transform: showAll ? "rotate(180deg)" : "none", transition: "transform 0.2s" }} />
          </button>
          {showAll && (
            <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 7 }}>
              {dates.map(d => (
                <div key={d} style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 12.5 }}>
                  <span style={{ color: C.muted }}>{fmt(deliveryOf(d))}, {part}</span>
                  <span>for your {fmt(d)} meals</span>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

// ─── Cutlery picker (checkout) ────────────────────────────────────────────────

function CutleryPicker({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  const option = (selected: boolean, label: string, onClick: () => void) => (
    <button onClick={onClick} aria-pressed={selected} style={{
      flex: 1, padding: "11px 8px", borderRadius: 10, cursor: "pointer",
      border: `2px solid ${selected ? C.tealDark : C.border}`,
      background: selected ? C.tealDark : C.white,
      color: selected ? C.white : "#1a1a1a",
      fontSize: 13.5, fontWeight: 600,
      display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
    }}>
      {selected && <IconCheck size={15} />} {label}
    </button>
  );
  return (
    <div style={{ background: "#f0f7f7", border: `2px solid ${C.teal}`, borderRadius: 14, padding: "14px 16px", marginBottom: 12 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 4 }}>
        <div style={{ width: 34, height: 34, borderRadius: "50%", background: C.white, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
          <IconToolsKitchen2 size={19} color={C.tealDark} />
        </div>
        <p style={{ fontSize: 14.5, fontWeight: 700, margin: 0, color: C.primary }}>Do you need cutlery?</p>
      </div>
      <p style={{ fontSize: 12, color: C.muted, margin: "0 0 12px", lineHeight: 1.5 }}>
        To cut down on plastic, we don&apos;t include cutlery unless you ask. It&apos;s free. You can change it later from your orders.
      </p>
      <div style={{ display: "flex", gap: 8 }}>
        {option(!value, "No thanks", () => onChange(false))}
        {option(value, "Yes, include it", () => onChange(true))}
      </div>
    </div>
  );
}

// ─── Address picker (checkout) ────────────────────────────────────────────────

function AddressPicker({ userId, addresses, selectedId, onSelect, onAdded, onRemoved, onDefaultChanged }: {
  userId: string;
  addresses: AddressRow[];
  selectedId: number | null;
  onSelect: (id: number) => void;
  onAdded: (address: AddressRow) => void;
  onRemoved: (id: number) => void;
  onDefaultChanged: (id: number) => void;
}) {
  const [adding, setAdding]   = useState(addresses.length === 0);
  const [removingId, setRemovingId] = useState<number | null>(null);
  const [removeErr, setRemoveErr]   = useState<string | null>(null);

  async function removeAddress(id: number) {
    if (!window.confirm("Remove this delivery address?")) return;
    setRemovingId(id);
    setRemoveErr(null);
    try {
      const supabase = createClient();
      const removed = addresses.find(a => a.id === id);
      const { error } = await supabase.from("user_delivery_address").delete().eq("id", id).eq("user_id", userId);
      if (error) throw new Error(error.message);

      // If the default address was just removed, promote another one so "default" stays meaningful.
      const remaining = addresses.filter(a => a.id !== id);
      if (removed?.is_default && remaining.length > 0) {
        const promoted = remaining[0];
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await (supabase.from("user_delivery_address") as any).update({ is_default: true }).eq("id", promoted.id);
        onRemoved(id);
        onDefaultChanged(promoted.id);
      } else {
        onRemoved(id);
      }
    } catch (e) {
      setRemoveErr(e instanceof Error ? e.message : "Could not remove address.");
    } finally { setRemovingId(null); }
  }

  return (
    <div style={{ background: C.white, border: `1px solid ${C.border}`, borderRadius: 14, padding: "14px 16px", marginBottom: 12 }}>
      <p style={{ fontSize: 12.5, fontWeight: 600, margin: "0 0 10px" }}>Delivery address</p>

      {addresses.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: adding ? 12 : 0 }}>
          {addresses.map(a => (
            <div key={a.id} style={{
              display: "flex", alignItems: "flex-start", gap: 10,
              padding: "11px 12px", borderRadius: 10,
              border: `2px solid ${selectedId === a.id ? C.tealDark : C.border}`,
              background: selectedId === a.id ? "#f0f7f7" : C.white,
              opacity: removingId === a.id ? 0.5 : 1,
            }}>
              <button onClick={() => onSelect(a.id)} disabled={removingId === a.id} style={{
                flex: 1, minWidth: 0, display: "flex", gap: 10, textAlign: "left",
                background: "none", border: "none", padding: 0, cursor: "pointer",
              }}>
                <IconMapPin size={16} color={selectedId === a.id ? C.tealDark : C.light} style={{ flexShrink: 0, marginTop: 1 }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <p style={{ margin: "0 0 2px", fontSize: 13, fontWeight: 600 }}>
                    {a.label || "Address"} {a.is_default && <span style={{ fontSize: 10.5, color: C.tealDark, fontWeight: 500 }}>· Default</span>}
                  </p>
                  <p style={{ margin: 0, fontSize: 12.5, color: C.muted }}>{a.address_text}</p>
                  {a.lat != null && a.lng != null && (
                    <a href={`https://maps.google.com/?q=${a.lat},${a.lng}`} target="_blank" rel="noreferrer"
                      style={{ fontSize: 11, color: C.tealDark, textDecoration: "underline" }}>
                      View pinned location
                    </a>
                  )}
                </div>
              </button>
              <button
                onClick={() => removeAddress(a.id)}
                disabled={removingId === a.id}
                title="Remove address"
                style={{ flexShrink: 0, background: "none", border: "none", padding: 4, color: C.light, cursor: "pointer", display: "flex" }}
              >
                <IconTrash size={15} />
              </button>
            </div>
          ))}
        </div>
      )}
      {removeErr && <p style={{ fontSize: 11.5, color: C.error, margin: "0 0 10px" }}>{removeErr}</p>}

      {!adding ? (
        <button onClick={() => setAdding(true)} style={{
          display: "flex", alignItems: "center", gap: 6, marginTop: addresses.length > 0 ? 10 : 0,
          background: "none", border: "none", padding: 0, color: C.tealDark, fontSize: 12.5, fontWeight: 600, cursor: "pointer",
        }}>
          <IconPlus size={14} /> Add new address
        </button>
      ) : (
        <AddressForm
          userId={userId}
          existingCount={addresses.length}
          onCancel={() => setAdding(false)}
          onSaved={(a) => { onAdded(a); setAdding(false); }}
        />
      )}
    </div>
  );
}

// ─── Draft persistence ─────────────────────────────────────────────────────────
// An unfinished order is kept on this phone for 24 hours: the step-1 choices
// (dates, meals, kcal) and, once generated, the plan itself with any swaps. So a
// customer who leaves (a trip to /tastes, closing the app, a reminder tapped the
// next day) comes back to where they stopped. Days that can no longer be ordered
// are dropped on the way back in. Confirming an order, or "Start over", clears it.

const DRAFT_KEY = "akli-order-draft-v2";
const DRAFT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

type OrderDraft = {
  userId?: string;
  savedAt?: number;
  rangeStart: string | null;
  rangeEnd: string | null;
  removed: string[];
  excludedMeals: MealType[];
  mealEatingOut: Record<MealType, boolean>;
  kcalAdjustment: number;
  plan?: GenerateMealPlanResponse | null;
  originalPlan?: GenerateMealPlanResponse | null;
};

function readDraft(userId: string): OrderDraft | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (!raw) return null;
    const d = JSON.parse(raw) as OrderDraft;
    if (d.userId !== userId || !d.savedAt || Date.now() - d.savedAt > DRAFT_MAX_AGE_MS) return null;
    return d;
  } catch { return null; }
}

function writeDraft(userId: string, draft: OrderDraft) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify({ ...draft, userId, savedAt: Date.now() }));
  } catch {
    // A very long plan may not fit: keep at least the step-1 choices.
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify({ ...draft, plan: null, originalPlan: null, userId, savedAt: Date.now() })); } catch { /* storage unavailable */ }
  }
}

function clearDraft() {
  if (typeof window === "undefined") return;
  try { localStorage.removeItem(DRAFT_KEY); sessionStorage.removeItem("akli-order-draft-v1"); } catch { /* storage unavailable */ }
}

// ─── Main component ───────────────────────────────────────────────────────────

type VolumeDiscountRule = {
  min_order_days: number;
  discount_type: string;
  discount_value: number;
  max_discount_amount: number | null;
};

// Automatic, no-code volume discounts (separate from promo codes). These two
// helpers share the same tier resolution so the displayed estimate and the
// nudge message can never disagree with each other.
function nextVolumeRule(rules: VolumeDiscountRule[], dayCount: number): VolumeDiscountRule | null {
  const sorted = [...rules].sort((a, b) => a.min_order_days - b.min_order_days);
  return sorted.find(r => r.min_order_days > dayCount) ?? null;
}

function activeVolumeRule(rules: VolumeDiscountRule[], dayCount: number): VolumeDiscountRule | null {
  const sorted = [...rules].sort((a, b) => a.min_order_days - b.min_order_days);
  return [...sorted].reverse().find(r => dayCount >= r.min_order_days) ?? null;
}

function fmtRuleDiscount(r: VolumeDiscountRule) {
  const base = r.discount_type === "percentage" ? `${r.discount_value}%` : `$${r.discount_value}`;
  return r.max_discount_amount != null ? `${base} (max $${r.max_discount_amount})` : base;
}

// What the customer would actually pay at this estimate if active right now —
// used so the displayed number never silently includes a discount the banner
// doesn't also state, and vice versa.
function applyVolumeDiscount(rule: VolumeDiscountRule, amount: number): number {
  let discount = rule.discount_type === "percentage" ? amount * (rule.discount_value / 100) : rule.discount_value;
  if (rule.max_discount_amount != null) discount = Math.min(discount, rule.max_discount_amount);
  return Math.max(amount - Math.min(discount, amount), 0);
}

function volumeDealMessage(rules: VolumeDiscountRule[], dayCount: number): string | null {
  if (rules.length === 0 || dayCount === 0) return null;
  const next = nextVolumeRule(rules, dayCount);
  if (next) {
    const daysToGo = next.min_order_days - dayCount;
    return `Order ${daysToGo} more day${daysToGo !== 1 ? "s" : ""} for an automatic ${fmtRuleDiscount(next)} off!`;
  }
  const active = activeVolumeRule(rules, dayCount);
  if (active) {
    return `${fmtRuleDiscount(active)} off applied automatically for ordering ${active.min_order_days}+ days.`;
  }
  return null;
}

// Nudge + fill-up bar toward the next automatic volume discount tier.
function VolumeDealBar({ rules, dayCount }: { rules: VolumeDiscountRule[]; dayCount: number }) {
  const deal = volumeDealMessage(rules, dayCount);
  if (!deal) return null;
  const next = nextVolumeRule(rules, dayCount);
  const pct = next ? Math.min(100, Math.round((dayCount / next.min_order_days) * 100)) : 100;
  const unlocked = !next;
  return (
    <div style={{ margin: "0 0 12px", background: "#e8f4f4", borderRadius: 8, padding: "7px 10px 8px" }}>
      <p style={{ margin: "0 0 5px", fontSize: 12, fontWeight: 600, color: C.tealDark, textAlign: "center" }}>
        {deal}
      </p>
      <div
        role="progressbar" aria-valuemin={0} aria-valuemax={next?.min_order_days ?? dayCount} aria-valuenow={dayCount}
        style={{ height: 3, borderRadius: 99, background: "#d3e8e8", overflow: "hidden" }}
      >
        <div style={{
          width: `${pct}%`, height: "100%", borderRadius: 99,
          background: unlocked ? C.tealDark : C.teal, opacity: 0.85,
          transition: "width 0.35s ease",
        }} />
      </div>
    </div>
  );
}

export default function OrderFlow({
  userId, profile, macroTarget, orderableWeeks, deliverySlots, initialPrefs = {}, addresses = [], orderedDays = [],
  cancellationPendingDays = [], closureDays = [], volumeDiscountRules = [], recipeAllergens = {}, allowWeekendToggle = false,
  initialNeedsCutlery = false, advancedPlanning,
}: {
  userId: string;
  profile: UserRow | null;
  macroTarget: MacroRow | null;
  orderableWeeks: OrderableWeek[];
  deliverySlots: DeliverySlot[];
  initialPrefs?: Record<number, PrefRating>;
  addresses?: AddressRow[];
  orderedDays?: string[];
  cancellationPendingDays?: string[];
  closureDays?: { date: string; reason: string | null }[];
  volumeDiscountRules?: VolumeDiscountRule[];
  recipeAllergens?: Record<number, AllergenFlags>;
  // Admin-only: shows a "include weekends" toggle above the calendar and,
  // when on, lets Sat/Sun be picked as real order days. Regular client
  // ordering never sets this, so weekends stay unavailable there exactly as
  // before — orderableWeeks itself simply never contains weekend dates for
  // that page.
  allowWeekendToggle?: boolean;
  // The client's last checkout choice (user_delivery_preference.needs_cutlery)
  // — pre-selects the cutlery toggle. Off for anyone who never chose.
  initialNeedsCutlery?: boolean;
  // Beta: "Advanced planning" (hand-set servings of flexible subrecipes).
  advancedPlanning?: AdvancedPlanningAccess;
}) {
  const router = useRouter();
  const [step, setStep] = useState<Step>("days");
  // Meta pixel: InitiateCheckout once per visit to this flow, however many
  // times the client goes back to review and returns to checkout.
  const pixelCheckoutSent = useRef(false);
  // profile carries the same 14 allergen columns as `user` — alert-only,
  // review-step warning, never used to filter what the solver generates.
  const userAllergens: AllergenFlags = { ...emptyAllergenFlags(), ...(profile ?? {}) };

  // ── Step 1 state ──────────────────────────────────────────────────────────────

  // Recomputed on every render, same reasoning as RangePicker below — orderableWeeks
  // was filtered to this cutoff when the page loaded, but a stale/backgrounded session
  // must not keep offering (or silently keep selected) a day that's now inside 48h.
  const minOrderable = beirutISODate(2);
  const [includeWeekends, setIncludeWeekends] = useState(false);
  const weekendsOn = allowWeekendToggle && includeWeekends;
  const availableSet = new Set(
    orderableWeeks.flatMap(w => w.weekdays)
      .filter(iso => iso >= minOrderable)
      .filter(iso => weekendsOn || !isoIsWeekend(iso))
  );
  const orderedDaysSet = new Set(orderedDays);
  const cancellationPendingSet = new Set(cancellationPendingDays);
  const closureDaysMap = new Map(closureDays.map(c => [c.date, c.reason]));
  const [rangeStart, setRangeStart] = useState<string | null>(() => readDraft(userId)?.rangeStart ?? null);
  const [rangeEnd,   setRangeEnd]   = useState<string | null>(() => readDraft(userId)?.rangeEnd ?? null);
  const [removed,    setRemoved]    = useState<Set<string>>(() => new Set(readDraft(userId)?.removed ?? []));

  const hasAutoScrolled = useRef(false);

  // Derive selected: all available days in [rangeStart, rangeEnd] minus removed minus already-ordered
  const selected = new Set<string>();
  if (rangeStart && rangeEnd) {
    const cur = new Date(rangeStart + "T12:00:00");
    const end = new Date(rangeEnd   + "T12:00:00");
    while (cur <= end) {
      const iso = localISO(cur);
      if (availableSet.has(iso) && !removed.has(iso) && !orderedDaysSet.has(iso) && !closureDaysMap.has(iso)) selected.add(iso);
      cur.setDate(cur.getDate() + 1);
    }
  }

  const ALL_MEALS: MealType[] = ["breakfast", "lunch", "snack", "dinner"];
  const [excludedMeals, setExcludedMeals] = useState<Set<MealType>>(() => new Set(readDraft(userId)?.excludedMeals ?? []));
  const [mealEatingOut, setMealEatingOut] = useState<Record<MealType, boolean>>(() => ({
    breakfast: false, lunch: false, dinner: false, snack: false,
    ...readDraft(userId)?.mealEatingOut,
  }));
  const [mealTypesOpen, setMealTypesOpen] = useState(false);
  // Advanced planning v2 (beta): "Shape your day". Saved per user in
  // user_day_shape (follows the account); localStorage is an instant cache.
  const shapeKey = `akli_day_shape_${userId}`;
  const [dayShape, setDayShapeState] = useState<DayShape>(() => parseStoredShape(null));
  const [shapeSaved, setShapeSaved] = useState<"account" | "browser">("account");
  const shapeSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Read after mount so the server and first client render agree.
  useEffect(() => {
    try { setDayShapeState(parseStoredShape(window.localStorage.getItem(shapeKey))); } catch { /* private mode */ }
  }, [shapeKey]);
  function setDayShape(next: DayShape) {
    setDayShapeState(next);
    try { window.localStorage.setItem(shapeKey, JSON.stringify(next)); } catch { /* private mode */ }
    if (shapeSaveTimer.current) clearTimeout(shapeSaveTimer.current);
    shapeSaveTimer.current = setTimeout(async () => {
      const { error } = await (createClient().from("user_day_shape") as any)
        .upsert({ user_id: userId, shape: next, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
      setShapeSaved(error ? "browser" : "account");
    }, 800);
  }
  const [kcalAdjustment, setKcalAdjustment] = useState(() => readDraft(userId)?.kcalAdjustment ?? 0);

  // Reset manual kcal adjustment whenever eating-out selections change
  const skipNextKcalReset = useRef(true);
  useEffect(() => {
    if (skipNextKcalReset.current) { skipNextKcalReset.current = false; return; }
    setKcalAdjustment(0);
  }, [mealEatingOut]);


  // ── Derived kcal target ───────────────────────────────────────────────────────

  const eatingOutMeals = ALL_MEALS.filter(m => excludedMeals.has(m) && mealEatingOut[m]);
  const eatingOutReduction = eatingOutMeals.reduce((sum, m) => sum + MEAL_KCAL_PCT[m], 0);
  const originalKcal  = macroTarget?.kcal_target ?? null;
  const suggestedKcal = originalKcal !== null && eatingOutReduction > 0
    ? Math.round(originalKcal * (1 - eatingOutReduction))
    : null;
  // User can nudge ±50 kcal from the suggestion; floor at 500
  const finalKcalOverride = suggestedKcal !== null
    ? Math.max(500, suggestedKcal + kcalAdjustment)
    : undefined;

  // ── Plan state ────────────────────────────────────────────────────────────────

  const [plan, setPlan]             = useState<GenerateMealPlanResponse | null>(null);
  const [originalPlan, setOriginalPlan] = useState<GenerateMealPlanResponse | null>(null);
  const [planHistory, setPlanHistory]   = useState<GenerateMealPlanResponse[]>([]);
  const [generateError, setGenErr]  = useState<string | null>(null);
  const [updatingPlan, setUpdating] = useState(false);
  // Per-day "see carbs & fat" expansion, plus a global toggle to open/close them all at once.
  const [expandedDays, setExpandedDays] = useState<Set<string>>(new Set());
  const allDaysExpanded = !!plan && plan.days.length > 0 && plan.days.every(d => expandedDays.has(d.date));

  // Floating food-summary panel — a standing toggle, not a one-shot toast,
  // so it stays reachable throughout review for a plan the user might
  // revisit repeatedly (e.g. a full month).
  const [summaryOpen, setSummaryOpen] = useState(false);

  // Back from an unfinished order (see Draft persistence): reopen the plan it had
  // reached, minus any day that can no longer be ordered. Runs once, after mount.
  const [restoredDraft, setRestoredDraft] = useState(false);
  const draftChecked = useRef(false);
  useEffect(() => {
    if (draftChecked.current) return;
    draftChecked.current = true;
    const d = readDraft(userId);
    if (!d?.plan) return;
    const keep = (p: GenerateMealPlanResponse): GenerateMealPlanResponse => ({
      ...p,
      days: p.days.filter(day => availableSet.has(day.date) && !orderedDaysSet.has(day.date) && !closureDaysMap.has(day.date)),
    });
    const restored = keep(d.plan);
    if (restored.days.length === 0) return;
    setPlan(restored);
    setOriginalPlan(d.originalPlan ? keep(d.originalPlan) : restored);
    setStep("review");
    setRestoredDraft(true);
    track("order_draft_restored", { day_count: restored.days.length, age_min: d.savedAt ? Math.round((Date.now() - d.savedAt) / 60000) : null }, "order");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Save the unfinished order as it changes (the plan only once one exists).
  useEffect(() => {
    if (!draftChecked.current) return;
    if (step === "confirming" || step === "confirmed") return;
    const withPlan = step === "review" || step === "checkout" || step === "generating";
    writeDraft(userId, {
      rangeStart, rangeEnd, removed: Array.from(removed), excludedMeals: Array.from(excludedMeals), mealEatingOut, kcalAdjustment,
      plan: withPlan ? plan : null,
      originalPlan: withPlan ? originalPlan : null,
    });
  }, [userId, step, plan, originalPlan, rangeStart, rangeEnd, removed, excludedMeals, mealEatingOut, kcalAdjustment]);

  function startOver() {
    clearDraft();
    setRestoredDraft(false);
    setPlan(null); setOriginalPlan(null); setPlanHistory([]); setCheckoutData(null); setPaymentMethod(null);
    setRangeStart(null); setRangeEnd(null); setRemoved(new Set());
    setStep("days");
  }

  function pushHistory() {
    if (plan) setPlanHistory(h => [...h, plan]);
  }
  function undoChange() {
    if (planHistory.length === 0) return;
    setPlan(planHistory[planHistory.length - 1]);
    setPlanHistory(h => h.slice(0, -1));
  }
  function revertToOriginal() {
    if (!originalPlan) return;
    setPlan(originalPlan);
    setPlanHistory([]);
    setAutoDays({});
  }

  // ── Advanced planning (beta) ──────────────────────────────────────────────────
  const advEnabled = !!advancedPlanning?.enabled;
  const shapeTargets = {
    kcal: finalKcalOverride ?? originalKcal,
    protein: macroTarget?.protein_g ?? null,
    carbs: macroTarget?.carbs_g ?? null,
    fat: macroTarget?.fat_g ?? null,
  };
  // The account's saved day shape wins over this browser's copy.
  useEffect(() => {
    if (!advEnabled || !userId) return;
    let alive = true;
    (createClient().from("user_day_shape") as any)
      .select("shape").eq("user_id", userId).maybeSingle()
      .then(({ data }: { data: { shape: unknown } | null }) => {
        if (!alive || !data?.shape) return;
        const s = parseShape(data.shape);
        setDayShapeState(s);
        try { window.localStorage.setItem(shapeKey, JSON.stringify(s)); } catch { /* private mode */ }
      });
    return () => { alive = false; };
  }, [advEnabled, userId, shapeKey]);
  const flexibleIds = new Set(advancedPlanning?.flexibleSubrecipeIds ?? []);
  const mainPairs = new Set(advancedPlanning?.mainPairs ?? []);
  const [advOpen, setAdvOpen]     = useState(false);
  const [advFocus, setAdvFocus]   = useState<string | null>(null);
  const [advDraft, setAdvDraft]   = useState<DraftServings>({});
  const [advSaving, setAdvSaving] = useState(false);
  const [advError, setAdvError]   = useState<string | null>(null);
  // The automatic (solver) version of each day the client re-portioned by
  // hand — what "Back to automatic" restores. Captured on the first manual
  // save of that day; dropped when a normal edit re-solves the day.
  const [autoDays, setAutoDays]   = useState<Record<string, PlanDay>>({});
  const manualDates = new Set((plan?.days ?? []).filter(d => d.manual_servings).map(d => d.date));

  function withAdvancedFlag(p: GenerateMealPlanResponse): GenerateMealPlanResponse {
    const anyManual = p.days.some(d => d.manual_servings);
    const next = { ...p };
    if (anyManual) next.advanced_planning = true; else delete next.advanced_planning;
    return next;
  }

  // focusDate: opened from a day's "doesn't fit your shape" alert — jump to that day.
  function openAdvanced(focusDate: string | null) {
    setAdvDraft({}); setAdvError(null); setAdvFocus(focusDate); setAdvOpen(true);
    track("advanced_planning_opened", { days: plan?.days.length ?? 0, manual_days: manualDates.size, from: focusDate ? "shape_alert" : "button" }, "order");
  }

  function closeAdvanced() {
    setAdvOpen(false);
    setAdvDraft({});
    setAdvError(null);
  }

  function resetAdvancedDays(dates: string[]) {
    if (!plan) return;
    const dateSet = new Set(dates);
    setAdvDraft(d => Object.fromEntries(Object.entries(d).filter(([k]) => !dateSet.has(k.split("|")[0]))));
    const restorable = dates.filter(dt => manualDates.has(dt) && autoDays[dt]);
    if (restorable.length === 0) return;
    pushHistory();
    setPlan(withAdvancedFlag({
      ...plan,
      days: plan.days.map(d => (restorable.includes(d.date) ? autoDays[d.date] : d)),
    }));
    track("advanced_planning_reset", { days: restorable.length }, "order");
  }

  async function saveAdvanced() {
    if (!plan) return;
    const changes: ServingChange[] = Object.entries(advDraft).map(([k, servings]) => {
      const [date, meal_key, sid] = k.split("|");
      return { date, meal_key, subrecipe_id: Number(sid), servings };
    });
    if (changes.length === 0) { closeAdvanced(); return; }
    setAdvSaving(true);
    setAdvError(null);
    try {
      const updated = await applyAdvancedPlanning(userId, plan, changes);
      const changedDates = new Set(changes.map(c => c.date));
      setAutoDays(prev => {
        const next = { ...prev };
        for (const d of plan.days) {
          if (changedDates.has(d.date) && !d.manual_servings) next[d.date] = d;
        }
        return next;
      });
      pushHistory();
      setPlan(updated);
      track("advanced_planning_saved", { changes: changes.length, days: changedDates.size }, "order");
      closeAdvanced();
    } catch (e) {
      setAdvError(e instanceof Error ? e.message : "Couldn't save your changes. Please try again.");
    } finally {
      setAdvSaving(false);
    }
  }

  type RemoveTarget  = { date: string; meal: Meal };
  type ReplaceTarget = { date: string; meal: Meal };
  type AddTarget     = { date: string; mealType: MealType };
  const [removeTarget,  setRemoveTarget]  = useState<RemoveTarget  | null>(null);
  const [replaceTarget, setReplaceTarget] = useState<ReplaceTarget | null>(null);
  const [addTarget,     setAddTarget]     = useState<AddTarget     | null>(null);

  // ── Checkout state ────────────────────────────────────────────────────────────

  const [checkoutData, setCheckoutData] = useState<CheckoutSummaryResponse | null>(null);
  const [checkoutLoading, setCoLoading] = useState(false);
  const [promoInput, setPromoInput]     = useState("");
  const [promoApplied, setPromoApplied] = useState("");
  const [slotId, setSlotId]             = useState<number | null>(() => defaultSlotId(deliverySlots));
  const [addressList, setAddressList]   = useState<AddressRow[]>(addresses);
  const [addressId, setAddressId]       = useState<number | null>(
    addresses.find(a => a.is_default)?.id ?? addresses[0]?.id ?? null
  );
  const [confirming, setConfirming]     = useState(false);
  const [confirmErr, setConfirmErr]     = useState<string | null>(null);
  const [paymentMethod, setPaymentMethod] = useState<"cash" | "whish" | "neo" | null>(null);
  const [needsCutlery, setNeedsCutlery] = useState(initialNeedsCutlery);
  const [useWalletCredit, setUseWalletCredit] = useState(false);
  // Adding funds to the wallet at checkout — separate from useWalletCredit,
  // which spends the wallet down: this one adds to it, on top of the order total.
  const [walletTopupInput, setWalletTopupInput] = useState("");

  const [estDayPrice, setEstDayPrice] = useState<number | null>(null);
  useEffect(() => {
    if (!macroTarget) return;
    const includedMealCount = Math.max(1, ALL_MEALS.length - excludedMeals.size);
    // Scale macros to the final kcal target so packaging + macro costs both reflect exclusions
    const baseKcal = macroTarget.kcal_target ?? 1;
    const scale    = finalKcalOverride ? finalKcalOverride / baseKcal : 1;
    simplePriceSimulator({
      protein_g:               (macroTarget.protein_g ?? 0) * scale,
      carbs_g:                 (macroTarget.carbs_g   ?? 0) * scale,
      fat_g:                   (macroTarget.fat_g     ?? 0) * scale,
      meals_per_day:           includedMealCount,
      avg_subrecipes_per_meal: 2.5,
    }).then(r => setEstDayPrice(r.avg_day_price)).catch(() => {});
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [macroTarget, excludedMeals, finalKcalOverride]);

  const allRecipes = Array.from(new Map(
    orderableWeeks.flatMap(w => w.recipes).map(r => [r.id, r])
  ).values());

  // ── Helpers ───────────────────────────────────────────────────────────────────

  function handlePickDay(iso: string) {
    if (!rangeStart || (rangeStart && rangeEnd)) {
      // Reset and start fresh
      setRangeStart(iso);
      setRangeEnd(null);
      setRemoved(new Set());
    } else {
      // Second tap: set end (swap if needed)
      if (iso < rangeStart) {
        setRangeEnd(rangeStart);
        setRangeStart(iso);
      } else {
        setRangeEnd(iso);
      }
      setRemoved(new Set());
      if (!hasAutoScrolled.current) {
        hasAutoScrolled.current = true;
        setTimeout(() => {
          window.scrollBy({ top: 300, behavior: "smooth" });
        }, 100);
      }
    }
  }

  function handleRemoveDay(iso: string) {
    setRemoved(prev => { const n = new Set(prev); n.add(iso); return n; });
  }

  function toggleMeal(meal: MealType) {
    setExcludedMeals(prev => {
      const n = new Set(prev);
      n.has(meal) ? n.delete(meal) : n.add(meal);
      return n;
    });
  }

  // What a switched-off meal's calories become (shared by the old Meal types
  // card and the beta "Your day" card).
  function renderKcalWidget() {
    if (suggestedKcal === null || originalKcal === null) return null;
    return (
      <div style={{ padding: "14px 16px", borderTop: `1px solid ${C.border}`, background: "#f5fafa" }}>
        <p style={{ margin: "0 0 4px", fontSize: 12.5, fontWeight: 600, color: C.tealDark }}>Adjusted daily target</p>
        <p style={{ margin: "0 0 14px", fontSize: 12, color: C.muted, lineHeight: 1.55 }}>
          Without{" "}
          <strong>{eatingOutMeals.map(m => MEAL_LABELS[m]).join(" & ")}</strong>,
          your day goes from{" "}
          <strong>{Math.round(originalKcal).toLocaleString()} kcal</strong> to{" "}
          <strong>{suggestedKcal.toLocaleString()} kcal</strong>.
          Nudge it if you&apos;ll eat more or less at that meal.
        </p>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 16 }}>
          <button
            onClick={() => setKcalAdjustment(a => a - 50)}
            disabled={finalKcalOverride! <= 500}
            style={{ width: 34, height: 34, borderRadius: 8, border: `1px solid ${C.border}`, background: C.white, fontSize: 18, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", color: C.muted }}
          >−</button>
          <div style={{ textAlign: "center", minWidth: 90 }}>
            <p style={{ margin: 0, fontFamily: "'Playfair Display', serif", fontSize: 20, fontWeight: 500 }}>
              {finalKcalOverride!.toLocaleString()}
            </p>
            <p style={{ margin: 0, fontSize: 11, color: C.light }}>kcal / day</p>
          </div>
          <button
            onClick={() => setKcalAdjustment(a => a + 50)}
            style={{ width: 34, height: 34, borderRadius: 8, border: `1px solid ${C.border}`, background: C.white, fontSize: 18, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", color: C.muted }}
          >+</button>
        </div>
        {kcalAdjustment !== 0 && (
          <button
            onClick={() => setKcalAdjustment(0)}
            style={{ display: "block", margin: "10px auto 0", background: "none", border: "none", fontSize: 11.5, color: C.light, cursor: "pointer", textDecoration: "underline" }}
          >
            Reset to suggested ({suggestedKcal.toLocaleString()} kcal)
          </button>
        )}
      </div>
    );
  }
  function renderSkipChoice(meal: MealType) {
    return (
      <div key={meal} style={{ background: "#faf9f7", border: `1px solid ${C.border}`, borderRadius: 10, padding: "9px 11px", marginBottom: 8 }}>
        <p style={{ margin: "0 0 7px", fontSize: 12, color: C.muted }}>Without <b>{MEAL_LABELS[meal].toLowerCase()}</b>, what happens to those calories?</p>
        <div style={{ display: "flex", gap: 7 }}>
          {([false, true] as const).map(out => {
            const on = !!mealEatingOut[meal] === out;
            return (
              <button
                key={String(out)} onClick={() => setMealEatingOut(p => ({ ...p, [meal]: out }))}
                style={{
                  flex: 1, padding: "8px 6px", borderRadius: 9, fontSize: 12, cursor: "pointer",
                  border: `2px solid ${on ? C.tealDark : C.border}`, background: on ? "#f0f7f7" : C.white,
                  fontWeight: on ? 600 : 400, color: on ? C.tealDark : C.muted,
                }}
              >{out ? "I'll sort this one myself" : "Spread across my meals"}</button>
            );
          })}
        </div>
      </div>
    );
  }

  // ── Generate ──────────────────────────────────────────────────────────────────

  async function handleGenerate() {
    if (selected.size === 0 || !rangeStart || !rangeEnd) return;
    setGenErr(null);
    setStep("generating");
    track("order_step", { step: "generating", day_count: selected.size }, "order");
    const sorted = [...selected].sort();

    const includedMeals = ALL_MEALS.filter(m => !excludedMeals.has(m));
    const mealsParam = includedMeals.length < ALL_MEALS.length
      ? Object.fromEntries(includedMeals.map(m => [m, m]))
      : undefined;

    try {
      const result = await generateMealPlan({
        user_id: userId,
        start_date: sorted[0],
        end_date:   sorted[sorted.length - 1],
        include_weekends: weekendsOn,
        meals: mealsParam,
        kcal_override: finalKcalOverride,
        ...(advEnabled && shapeIsSet(dayShape, includedMeals) ? shapeRequest(dayShape, includedMeals, shapeTargets) : {}),
      });
      if (advEnabled && shapeIsSet(dayShape, includedMeals)) {
        track("day_shape_used", { mode: dayShape.mode, shape: shapeRequest(dayShape, includedMeals, shapeTargets) }, "order");
      }
      result.days = result.days.filter(d => selected.has(d.date));

      // The backend computes each plan_summary period from the full
      // [first-selected, last-selected] span, before this filter narrows
      // it down to the user's actual picked days -- recompute each
      // period against the SAME filtered days so the summary panel's
      // counts (and displayed date range) always match what's actually
      // visible (same class of staleness bug the old macro_advisory card
      // used to hit). A period with no visible days left is dropped.
      result.plan_summary = result.plan_summary
        .map((period): PlanSummaryPeriod | null => {
          const periodDays = result.days.filter(d => d.date >= period.start_date && d.date <= period.end_date);
          if (periodDays.length === 0) return null;

          const recipeNames = new Map<number, string | null>();
          const usedCounts = new Map<number, number>();
          for (const day of periodDays) {
            for (const meal of day.meals) {
              recipeNames.set(meal.recipe_id, meal.recipe_name);
              usedCounts.set(meal.recipe_id, (usedCounts.get(meal.recipe_id) ?? 0) + 1);
            }
          }
          const eligibleIds = new Set<number>();
          for (const u of [...period.used, ...period.not_used]) {
            eligibleIds.add(u.recipe_id);
            if (!recipeNames.has(u.recipe_id)) recipeNames.set(u.recipe_id, u.recipe_name);
          }
          for (const rid of usedCounts.keys()) eligibleIds.add(rid);

          const visibleDates = periodDays.map(d => d.date).sort();
          return {
            start_date: visibleDates[0],
            end_date: visibleDates[visibleDates.length - 1],
            used: [...usedCounts.entries()]
              .map(([recipe_id, times_used]) => ({ recipe_id, recipe_name: recipeNames.get(recipe_id) ?? null, times_used }))
              .sort((a, b) => b.times_used - a.times_used),
            not_used: [...eligibleIds]
              .filter(rid => !usedCounts.has(rid))
              .map(rid => ({ recipe_id: rid, recipe_name: recipeNames.get(rid) ?? null })),
          };
        })
        .filter((p): p is PlanSummaryPeriod => p !== null);

      setPlan(result);
      setOriginalPlan(result);
      setPlanHistory([]);
      setAutoDays({});
      setStep("review");
      track("order_step", { step: "review", day_count: result.days.length }, "order");
    } catch (e) {
      track("order_generate_failed", { error: e instanceof Error ? e.message : String(e) }, "order");
      setGenErr(friendlyGenerateError(e));
      setStep("days");
    }
  }

  // ── Plan edits ────────────────────────────────────────────────────────────────

  function removePlanDay(date: string) {
    if (!plan || plan.days.length <= 1) return;
    pushHistory();
    setPlan({ ...plan, days: plan.days.filter(d => d.date !== date) });
  }

  async function applyChange(logs: ChangeLog[]) {
    if (!plan) return;
    pushHistory();
    setUpdating(true);
    try {
      const updated = await updateMealPlan(plan, logs);
      // A normal edit re-solves its day automatically, which replaces any
      // hand-set servings there — that re-solved day is the new "automatic".
      const touched = new Set(logs.map(l => l.date));
      if (Object.keys(autoDays).some(d => touched.has(d))) {
        setAutoDays(prev => Object.fromEntries(Object.entries(prev).filter(([d]) => !touched.has(d))));
      }
      setPlan(withAdvancedFlag(updated));
    }
    catch { /* keep existing */ }
    finally { setUpdating(false); }
  }

  function handleRemoveMeal(spread: boolean) {
    if (!removeTarget) return;
    const log: ChangeLog = {
      date: removeTarget.date, meal_key: removeTarget.meal.meal_key,
      Delete: true, old_recipe_id: removeTarget.meal.recipe_id,
      include_macros_in_rest: spread, created_at: new Date().toISOString(),
    };
    setRemoveTarget(null);
    applyChange([log]);
  }

  function handleAddMeal(newId: number) {
    if (!addTarget) return;
    const log: ChangeLog = {
      date: addTarget.date, meal_key: `${addTarget.mealType}-add-${Date.now()}`,
      meal_type: addTarget.mealType, new_recipe_id: newId,
      created_at: new Date().toISOString(),
    };
    setAddTarget(null);
    applyChange([log]);
  }

  // Remove / add back / add a side salad on one meal — the day is
  // re-solved with the other meals pinned, so that meal's portion absorbs
  // the difference and the day keeps the same macros (and price).
  function handleSaladChange(date: string, meal: Meal, change: SaladChange) {
    applyChange([{
      date, meal_key: meal.meal_key,
      side_salad_removed: change.removed,
      ...(change.subrecipe_id !== undefined ? { side_salad_subrecipe_id: change.subrecipe_id } : {}),
      created_at: new Date().toISOString(),
    }]);
  }

  function handleReplaceMeal(newId: number) {
    if (!replaceTarget) return;
    const log: ChangeLog = {
      date: replaceTarget.date, meal_key: replaceTarget.meal.meal_key,
      old_recipe_id: replaceTarget.meal.recipe_id, new_recipe_id: newId,
      include_macros_in_rest: true, created_at: new Date().toISOString(),
    };
    setReplaceTarget(null);
    applyChange([log]);
  }

  // ── Checkout ──────────────────────────────────────────────────────────────────

  async function goToCheckout() {
    if (!plan) return;
    setCoLoading(true);
    let summary: CheckoutSummaryResponse | null = null;
    try {
      summary = await getCheckoutSummary(userId, plan, promoApplied || undefined, addressId);
      setCheckoutData(summary);
    } catch { setCheckoutData(null); }
    finally {
      if (!pixelCheckoutSent.current) {
        pixelCheckoutSent.current = true;
        const value = summary?.price_breakdown?.final_price;
        metaPixel.track("InitiateCheckout", {
          ...(typeof value === "number" ? { value, currency: "USD" } : {}),
          num_items: plan.days.length,
        }, metaPixel.newEventId("checkout"));
      }
      setCoLoading(false);
      setStep("checkout");
      track("order_step", { step: "checkout", day_count: plan.days.length }, "order");
    }
  }

  async function applyPromo() {
    if (!plan || !promoInput.trim()) return;
    setCoLoading(true);
    try {
      const data = await getCheckoutSummary(userId, plan, promoInput.trim(), addressId);
      setCheckoutData(data);
      setPromoApplied(promoInput.trim());
      track("promo_applied", { code: promoInput.trim(), status: data.price_breakdown.promo_code_status }, "order");
    } catch { /* ignore */ }
    finally { setCoLoading(false); }
  }

  // Re-quotes the delivery fee for the newly selected address — the price
  // card sits above the address picker on this screen, so switching
  // addresses must refresh it live rather than leaving the old fee showing.
  async function selectAddress(id: number) {
    setAddressId(id);
    if (!plan) return;
    setCoLoading(true);
    try {
      setCheckoutData(await getCheckoutSummary(userId, plan, promoApplied || undefined, id));
    } catch { /* keep showing the previous summary rather than blanking it */ }
    finally { setCoLoading(false); }
  }

  // Some failures (timeouts, dropped responses) happen after the backend has
  // already started writing the order — checking My Orders avoids telling
  // the client "it failed" when it actually went through. But confirm_order
  // writes meal_plan first and payment LAST, one day at a time — a mid-write
  // crash (e.g. a backend timeout) can leave a meal_plan row with some days
  // missing and/or no payment at all. A bare meal_plan match is not proof of
  // success: require every requested day to exist AND every one of those
  // days to have a payment row before calling it placed.
  async function orderWasActuallyPlaced(sortedDates: string[]): Promise<boolean> {
    if (sortedDates.length === 0) return false;
    const supabase = createClient();
    const since = new Date(Date.now() - 2 * 60 * 1000).toISOString();
    const { data: plansData } = await supabase
      .from("meal_plan")
      .select("id")
      .eq("user_id", userId)
      .eq("start_date", sortedDates[0])
      .eq("end_date", sortedDates[sortedDates.length - 1])
      .gte("created_at", since)
      .order("created_at", { ascending: false })
      .limit(1);
    const plan = ((plansData ?? []) as { id: number }[])[0];
    if (!plan) return false;

    const { data: daysData } = await supabase
      .from("meal_plan_day")
      .select("id")
      .eq("meal_plan_id", plan.id);
    const days = (daysData ?? []) as { id: number }[];
    if (days.length !== sortedDates.length) return false;

    const { count } = await supabase
      .from("payment")
      .select("id", { count: "exact", head: true })
      .in("meal_plan_day_id", days.map((d) => d.id));
    return (count ?? 0) >= days.length;
  }

  function selectPaymentMethod(method: "cash" | "whish" | "neo") {
    setPaymentMethod(method);
    track("payment_method_selected", { method }, "order");
  }

  async function handleConfirm() {
    if (!plan || !checkoutData || !slotId || !addressId) return;
    const { totalPrice, walletApplied: walletAmountApplied, walletTopupAmount, amountDue: computedAmountDue } = computeAmountDue({
      checkoutData, useWalletCredit, walletTopupInput, estDayPrice, dayCount: plan.days.length,
    });
    const amountDue = computedAmountDue ?? 0;
    // A payment method only matters when there's actually something to pay
    // outside the wallet — when it's fully covered, don't make the client
    // pick cash/whish/neo for $0. Adding a top-up always counts as "something
    // to pay", even if the order itself is fully wallet-covered.
    if (amountDue > 0.005 && !paymentMethod) return;
    setConfirming(true);
    setConfirmErr(null);
    setStep("confirming");
    const sortedDates = plan.days.map(d => d.date).sort();
    // Meta pixel Purchase: order total (final_price, after promo, before
    // wallet credit) in USD, one item per delivery day. trackPurchaseOnce
    // guards against the success path running twice for the same order.
    // When credit/promo brings final_price to $0, Meta flags the event as
    // missing a value, so fall back to the order's price before discounts.
    const firePixelPurchase = (orderId: number | null | undefined) => {
      if (typeof totalPrice !== "number") return;
      const beforeDiscount = checkoutData?.price_breakdown?.total_price_before_discount;
      const pixelValue = totalPrice > 0 ? totalPrice
        : typeof beforeDiscount === "number" && beforeDiscount > 0 ? beforeDiscount
        : null;
      if (pixelValue === null) return;
      const orderKey = orderId != null ? `order_${orderId}` : `dates_${userId}_${sortedDates.join(",")}`;
      metaPixel.trackPurchaseOnce(orderKey,
        { value: Math.round(pixelValue * 100) / 100, currency: "USD", num_items: plan.days.length },
        orderId != null ? `purchase_${orderId}` : metaPixel.newEventId("purchase"));
    };
    try {
      const res = await confirmOrder(userId, plan, checkoutData, slotId, paymentMethod ?? "cash", addressId, walletAmountApplied, walletTopupAmount, needsCutlery);
      // confirmOrder() already throws on a non-2xx response, so reaching here without
      // an explicit error means the backend confirmed the order — don't rely solely
      // on a `success` flag that some backend responses omit.
      if (res.error) {
        track("order_confirm_failed", { error: res.error }, "order");
        setConfirmErr(res.error); setStep("checkout");
      } else {
        track("order_confirmed", { day_count: plan.days.length, payment_method: paymentMethod, order_id: res.order_id ?? null }, "order");
        firePixelPurchase(res.order_id);
        notifyOrderConfirmed().catch(() => {});
        clearDraft();
        setStep("confirmed");
      }
    } catch (e) {
      if (await orderWasActuallyPlaced(sortedDates)) {
        // Backend committed the order despite the request erroring out — treat as success.
        track("order_confirmed", { day_count: plan.days.length, payment_method: paymentMethod, recovered_from_error: true }, "order");
        firePixelPurchase(null);
        notifyOrderConfirmed().catch(() => {});
        clearDraft();
        setStep("confirmed");
      } else {
        track("order_confirm_failed", { error: e instanceof Error ? e.message : String(e) }, "order");
        setConfirmErr(e instanceof Error ? e.message : "Something went wrong.");
        setStep("checkout");
      }
    } finally { setConfirming(false); }
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // Screens
  // ─────────────────────────────────────────────────────────────────────────────

  if (!macroTarget?.kcal_target) {
    return (
      <div style={{ minHeight: "100vh", background: C.offWhite, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: "40px 24px", textAlign: "center" }}>
        <span style={{ fontFamily: "'Playfair Display', serif", fontSize: 18, color: C.primary, fontWeight: 500, marginBottom: 24 }}>akli</span>
        <h2 style={{ fontFamily: "'Playfair Display', serif", fontSize: 24, margin: "0 0 10px" }}>No diet set up yet</h2>
        <p style={{ fontSize: 14, color: C.muted, margin: "0 0 28px", lineHeight: 1.65, maxWidth: 300 }}>
          You&apos;ll need a daily macro target before we can build your meal plan.
        </p>
        <button className="btn-primary" style={{ maxWidth: 300 }} onClick={() => router.push("/home")}>
          Set up my diet
        </button>
      </div>
    );
  }

  if (step === "generating") {
    return (
      <div style={{ minHeight: "100vh", display: "flex", flexDirection: "column" }}>
        <StepHeader step={2} total={3} title="Building your plan" />
        <GeneratingScreen />
      </div>
    );
  }

  if (step === "confirming") {
    return (
      <div style={{ minHeight: "100vh", display: "flex", flexDirection: "column" }}>
        <StepHeader step={3} total={3} title="Review & confirm" />
        <ConfirmingScreen />
      </div>
    );
  }

  if (step === "confirmed") {
    return (
      <div style={{ minHeight: "100vh", background: C.offWhite, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: "40px 24px", textAlign: "center" }}>
        <span style={{ fontFamily: "'Playfair Display', serif", fontSize: 18, color: C.primary, fontWeight: 500, marginBottom: 24 }}>akli</span>
        <div style={{ width: 68, height: 68, borderRadius: "50%", background: C.teal, display: "flex", alignItems: "center", justifyContent: "center", marginBottom: 22 }}>
          <IconCheck size={30} color={C.white} />
        </div>
        <h2 style={{ fontFamily: "'Playfair Display', serif", fontSize: 28, margin: "0 0 10px" }}>You&apos;re all set!</h2>
        <p style={{ fontSize: 14, color: C.muted, margin: "0 0 6px", lineHeight: 1.65, maxWidth: 280 }}>
          Your order is confirmed. Akli will follow up on WhatsApp to finalise delivery details.
        </p>
        <div style={{ display: "flex", alignItems: "center", gap: 6, color: "#25d366", marginBottom: 32, fontSize: 13 }}>
          <IconBrandWhatsapp size={16} /><span>Expect a message soon</span>
        </div>
        <button className="btn-primary" style={{ maxWidth: 300 }} onClick={() => router.push("/home")}>
          Back to home
        </button>
      </div>
    );
  }

  // ── Step 1: Days & preferences ────────────────────────────────────────────────

  if (step === "days") {
    const dayCount     = selected.size;
    const includedCount = ALL_MEALS.length - excludedMeals.size;

    return (
      <div style={{ minHeight: "100vh", background: C.offWhite, display: "flex", flexDirection: "column" }}>
        <StepHeader
          step={1} total={3}
          title="Days & preferences"
          subtitle="Choose your week, then customise"
          onBack={() => router.push("/home")}
        />

        <div style={{ flex: 1, padding: "22px 20px 200px" }}>

          {/* ── Admin-only: include weekends toggle ── */}
          {allowWeekendToggle && (
            <button
              onClick={() => {
                // Flipping this can change which days are even available, so
                // clear any in-progress selection rather than risk leaving a
                // day picked as start/end that's no longer selectable.
                setIncludeWeekends(v => !v);
                setRangeStart(null);
                setRangeEnd(null);
                setRemoved(new Set());
              }}
              style={{
                display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%",
                background: includeWeekends ? "#e8f4f4" : C.white,
                border: `1px solid ${includeWeekends ? C.tealDark : C.border}`,
                borderRadius: 12, padding: "12px 14px", marginBottom: 14, cursor: "pointer",
              }}
            >
              <span style={{ fontSize: 13, fontWeight: 600, color: includeWeekends ? C.tealDark : "#1a1a1a" }}>
                Include weekends
              </span>
              <span style={{
                position: "relative", width: 38, height: 22, borderRadius: 11, flexShrink: 0,
                background: includeWeekends ? C.tealDark : C.border, transition: "background 0.15s",
              }}>
                <span style={{
                  position: "absolute", top: 2, left: includeWeekends ? 18 : 2,
                  width: 18, height: 18, borderRadius: "50%", background: C.white,
                  transition: "left 0.15s", boxShadow: "0 1px 2px rgba(0,0,0,0.2)",
                }} />
              </span>
            </button>
          )}

          {/* ── Range picker ── */}
          {orderableWeeks.length === 0 ? (
            <p style={{ fontSize: 13.5, color: C.muted, marginBottom: 24 }}>No upcoming weeks available yet.</p>
          ) : (
            <RangePicker
              orderableWeeks={orderableWeeks}
              rangeStart={rangeStart}
              rangeEnd={rangeEnd}
              removed={removed}
              orderedDays={orderedDaysSet}
              cancellationPendingDays={cancellationPendingSet}
              closureDays={closureDaysMap}
              weekendsSelectable={weekendsOn}
              onPick={handlePickDay}
              onRemoveDay={handleRemoveDay}
            />
          )}

          {advEnabled && (
            <ShapeYourDay
              shape={dayShape}
              onChange={setDayShape}
              allMeals={ALL_MEALS}
              excludedMeals={[...excludedMeals]}
              onToggleMeal={m => toggleMeal(m as MealType)}
              mealExtras={excludedMeals.size > 0 && excludedMeals.size < ALL_MEALS.length ? (
                <>
                  {ALL_MEALS.filter(m => excludedMeals.has(m)).map(renderSkipChoice)}
                  {renderKcalWidget() && <div style={{ border: `1px solid ${C.border}`, borderRadius: 10, overflow: "hidden" }}>{renderKcalWidget()}</div>}
                </>
              ) : excludedMeals.size >= ALL_MEALS.length ? (
                <p style={{ margin: 0, fontSize: 12, color: C.error }}>Pick at least one meal.</p>
              ) : null}
              targets={shapeTargets}
              weekendsOn={weekendsOn}
              savedLabel={shapeSaved === "account" ? "Saved to your account for your next orders." : "Saved on this device for your next orders."}
            />
          )}

          {/* ── Meal type preferences (collapsible) — inside "Your day" for beta clients ── */}
          {!advEnabled && (() => {
            const includedCount = ALL_MEALS.length - excludedMeals.size;
            const allExcluded   = excludedMeals.size >= ALL_MEALS.length;
            const summaryText   = excludedMeals.size === 0
              ? "All meals included — optional to change"
              : allExcluded
                ? "No meals selected"
                : `${includedCount} of ${ALL_MEALS.length} meals included`;

            return (
              <div style={{ marginBottom: 16 }}>
                <button
                  onClick={() => setMealTypesOpen(o => !o)}
                  style={{
                    width: "100%", display: "flex", justifyContent: "space-between", alignItems: "center",
                    background: C.white,
                    border: allExcluded ? `1px solid ${C.error}` : `1px solid ${C.border}`,
                    borderRadius: mealTypesOpen ? "12px 12px 0 0" : 12,
                    padding: "14px 16px", cursor: "pointer", transition: "border-radius 0.2s",
                  }}
                >
                  <div style={{ textAlign: "left" }}>
                    <p style={{ margin: "0 0 2px", fontSize: 13.5, fontWeight: 600, color: allExcluded ? C.error : "#1a1a1a" }}>
                      Meal types
                    </p>
                    <p style={{ margin: 0, fontSize: 11.5, color: allExcluded ? C.error : C.light }}>
                      {summaryText}
                    </p>
                  </div>
                  <IconChevronDown
                    size={16} color={allExcluded ? C.error : C.light}
                    style={{ transform: mealTypesOpen ? "rotate(180deg)" : "none", transition: "transform 0.2s", flexShrink: 0 }}
                  />
                </button>

                {mealTypesOpen && (
                  <div style={{ background: C.white, border: `1px solid ${C.border}`, borderTop: "none", borderRadius: "0 0 12px 12px", overflow: "hidden" }}>
                    {ALL_MEALS.map((meal, i) => {
                      const excluded = excludedMeals.has(meal);
                      const isLast   = i === ALL_MEALS.length - 1;
                      return (
                        <div key={meal}>
                          <div style={{
                            display: "flex", justifyContent: "space-between", alignItems: "center",
                            padding: "14px 16px",
                            borderBottom: (!isLast || excluded) ? `1px solid ${C.border}` : "none",
                          }}>
                            <p style={{ margin: 0, fontSize: 13.5, fontWeight: 600, color: excluded ? C.light : "#1a1a1a" }}>
                              {MEAL_LABELS[meal]}
                            </p>
                            <button
                              onClick={() => toggleMeal(meal)}
                              aria-label={excluded ? `Enable ${meal}` : `Skip ${meal}`}
                              style={{
                                width: 44, height: 26, borderRadius: 13, border: "none", cursor: "pointer", flexShrink: 0,
                                background: excluded ? C.border : C.teal,
                                position: "relative", transition: "background 0.2s",
                              }}
                            >
                              <span style={{
                                position: "absolute", top: 3, width: 20, height: 20,
                                borderRadius: "50%", background: C.white,
                                left: excluded ? 3 : 21,
                                transition: "left 0.2s",
                              }} />
                            </button>
                          </div>

                          {excluded && (
                            <div style={{ padding: "11px 16px 13px", background: "#faf9f7", borderBottom: !isLast ? `1px solid ${C.border}` : "none" }}>
                              <p style={{ margin: "0 0 8px", fontSize: 12, color: C.muted }}>
                                What happens to those calories?
                              </p>
                              <div style={{ display: "flex", gap: 7 }}>
                                <button
                                  onClick={() => setMealEatingOut(p => ({ ...p, [meal]: false }))}
                                  style={{
                                    flex: 1, padding: "9px 8px", borderRadius: 9, fontSize: 12, cursor: "pointer",
                                    border: `2px solid ${!mealEatingOut[meal] ? C.tealDark : C.border}`,
                                    background: !mealEatingOut[meal] ? "#f0f7f7" : C.white,
                                    fontWeight: !mealEatingOut[meal] ? 600 : 400,
                                    color: !mealEatingOut[meal] ? C.tealDark : C.muted,
                                  }}
                                >
                                  Spread across my meals
                                </button>
                                <button
                                  onClick={() => setMealEatingOut(p => ({ ...p, [meal]: true }))}
                                  style={{
                                    flex: 1, padding: "9px 8px", borderRadius: 9, fontSize: 12, cursor: "pointer",
                                    border: `2px solid ${mealEatingOut[meal] ? C.tealDark : C.border}`,
                                    background: mealEatingOut[meal] ? "#f0f7f7" : C.white,
                                    fontWeight: mealEatingOut[meal] ? 600 : 400,
                                    color: mealEatingOut[meal] ? C.tealDark : C.muted,
                                  }}
                                >
                                  I&apos;ll sort this one myself
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}

                    {/* Kcal target widget — only when at least one meal is "eating out" */}
                    {renderKcalWidget()}
                  </div>
                )}
              </div>
            );
          })()}

          {/* ── My Tastes summary ── */}
          <PreferencesSection
            weeks={orderableWeeks}
            initialPrefs={initialPrefs}
            selectedDates={selected}
            excludedMeals={excludedMeals}
          />

          {generateError && (
            <div style={{ background: "#fdf0ef", border: `1px solid ${C.error}`, borderRadius: 10, padding: "12px 14px", fontSize: 12.5, color: C.error, marginTop: 16 }}>
              {generateError}
            </div>
          )}
        </div>

        {/* Sticky footer */}
        <div style={{ position: "fixed", bottom: 0, left: 0, right: 0, zIndex: 30, background: C.white, borderTop: `1px solid ${C.border}`, padding: "14px 20px max(28px, calc(env(safe-area-inset-bottom, 0px) + 14px))" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 12 }}>
            <span style={{ fontSize: 13.5, fontWeight: 600 }}>
              {!rangeStart
                ? "Select a start date"
                : !rangeEnd
                  ? "Now pick an end date"
                  : dayCount === 0
                    ? "No available days in range"
                    : `${dayCount} day${dayCount !== 1 ? "s" : ""} · ${includedCount} meal${includedCount !== 1 ? "s" : ""}/day`
              }
            </span>
            {dayCount > 0 && estDayPrice !== null && (() => {
              const rawEstimate = estDayPrice * dayCount;
              const active = activeVolumeRule(volumeDiscountRules, dayCount);
              const discountedEstimate = active ? applyVolumeDiscount(active, rawEstimate) : null;
              return discountedEstimate !== null ? (
                <span style={{ fontSize: 13 }}>
                  <span style={{ color: C.light, textDecoration: "line-through", marginRight: 5 }}>
                    ${rawEstimate.toFixed(0)}
                  </span>
                  <span style={{ color: C.tealDark, fontWeight: 700 }}>~${discountedEstimate.toFixed(0)} est.</span>
                </span>
              ) : (
                <span style={{ fontSize: 13, color: C.muted }}>~${rawEstimate.toFixed(0)} est.</span>
              );
            })()}
          </div>
          <VolumeDealBar rules={volumeDiscountRules} dayCount={dayCount} />
          <button
            className="btn-primary"
            style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 8 }}
            onClick={handleGenerate}
            disabled={dayCount === 0 || excludedMeals.size >= ALL_MEALS.length}
          >
            Build my plan <IconArrowRight size={16} />
          </button>
          {excludedMeals.size >= ALL_MEALS.length && (
            <p style={{ fontSize: 12, color: C.error, textAlign: "center", margin: "8px 0 0" }}>
              Bold move — but we need at least one meal to cook for you.
            </p>
          )}
        </div>
      </div>
    );
  }

  // ── Step 2: Plan review ───────────────────────────────────────────────────────

  if (step === "review" && plan) {
    return (
      <div style={{ minHeight: "100vh", background: C.offWhite, display: "flex", flexDirection: "column" }}>
        <PlanSummaryPanel periods={plan.plan_summary} open={summaryOpen} onToggle={() => setSummaryOpen(v => !v)} />
        <StepHeader
          step={2} total={3}
          title="Your plan"
          subtitle={`${plan.days.length} day${plan.days.length !== 1 ? "s" : ""} · tap a meal to edit`}
          onBack={() => setStep("days")}
        />
        <div style={{ flex: 1, padding: "18px 20px 110px" }}>
          {restoredDraft && (
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, background: C.white, border: `1px solid ${C.border}`, borderRadius: 12, padding: "10px 14px", marginBottom: 14, fontSize: 13, color: C.muted }}>
              <span>We kept your unfinished order.</span>
              <button onClick={startOver} style={{ background: "none", border: "none", padding: 0, fontSize: 13, fontWeight: 600, color: C.tealDark, cursor: "pointer", textDecoration: "underline" }}>Start over</button>
            </div>
          )}
          {/* Daily goal — sticky, shown once at the top */}
          <DailyGoalCard target={plan.daily_macro_target} />

          {plan.days.length > 0 && (
            <button
              onClick={() => setExpandedDays(allDaysExpanded ? new Set() : new Set(plan.days.map(d => d.date)))}
              style={{
                display: "flex", alignItems: "center", gap: 5, margin: "0 0 12px", background: "none",
                border: `1px solid ${C.border}`, borderRadius: 20, padding: "6px 12px",
                fontSize: 11.5, color: C.tealDark, cursor: "pointer",
              }}
            >
              <IconChevronDown size={13} style={{ transform: allDaysExpanded ? "rotate(180deg)" : "none", transition: "transform 0.2s" }} />
              {allDaysExpanded ? "Hide carbs & fat for all days" : "See carbs & fat for all days"}
            </button>
          )}

          {advEnabled && plan.days.length > 0 && (
            <button
              onClick={() => openAdvanced(null)}
              disabled={updatingPlan}
              style={{
                display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, width: "100%",
                margin: "0 0 14px", background: C.white, border: `1px solid ${C.teal}`, borderRadius: 14,
                padding: "12px 14px", cursor: "pointer", textAlign: "left",
              }}
            >
              <span>
                <span style={{ display: "block", fontSize: 14, fontWeight: 600, color: C.primary }}>
                  Advanced planning <span style={{ fontSize: 10, fontWeight: 600, color: C.tealDark, border: `1px solid ${C.teal}`, borderRadius: 6, padding: "1px 5px", marginLeft: 4, verticalAlign: "middle" }}>BETA</span>
                </span>
                <span style={{ display: "block", fontSize: 12, color: C.muted, marginTop: 3 }}>
                  {manualDates.size > 0
                    ? `${manualDates.size} day${manualDates.size !== 1 ? "s" : ""} adjusted by you · tap to change or go back to automatic`
                    : "Choose how much rice, chicken and more you get each day"}
                </span>
              </span>
              <IconArrowRight size={16} color={C.tealDark} style={{ flexShrink: 0 }} />
            </button>
          )}

          {advEnabled && (
            <ShapeReport
              days={plan.days}
              onSwap={(date, mealType) => {
                const meal = plan.days.find(d => d.date === date)?.meals.find(m => m.meal_type === mealType);
                if (meal) setReplaceTarget({ date, meal });
              }}
              onAdjust={date => openAdvanced(date)}
            />
          )}

          {updatingPlan && (
            <p style={{ fontSize: 12, color: C.teal, textAlign: "center", marginBottom: 12 }}>Updating your plan…</p>
          )}
          {plan.days.map(day => (
            <DayCard key={day.date} day={day}
              expanded={expandedDays.has(day.date)}
              onToggleExpand={() => setExpandedDays(prev => {
                const next = new Set(prev);
                if (next.has(day.date)) next.delete(day.date); else next.add(day.date);
                return next;
              })}
              isOnlyDay={plan.days.length <= 1}
              onRemoveDay={() => removePlanDay(day.date)}
              onRemoveMeal={meal => setRemoveTarget({ date: day.date, meal })}
              onReplaceMeal={meal => setReplaceTarget({ date: day.date, meal })}
              onSaladChange={(meal, change) => handleSaladChange(day.date, meal, change)}
              onAddMeal={mealType => setAddTarget({ date: day.date, mealType })}
              userAllergens={userAllergens}
              recipeAllergens={recipeAllergens}
              showShape={advEnabled}
              onAdjust={advEnabled ? () => openAdvanced(day.date) : undefined}
            />
          ))}
        </div>

        <div style={{ position: "fixed", bottom: 0, left: 0, right: 0, zIndex: 30, background: C.white, borderTop: `1px solid ${C.border}`, padding: "12px 20px max(28px, calc(env(safe-area-inset-bottom, 0px) + 14px))" }}>
          <div style={{ display: "flex", gap: 8, marginBottom: planHistory.length > 0 || plan !== originalPlan ? 8 : 0 }}>
            {planHistory.length > 0 && (
              <button
                onClick={undoChange}
                disabled={updatingPlan}
                style={{ display: "flex", alignItems: "center", gap: 6, padding: "0 16px", height: 48, borderRadius: 12, border: `1px solid ${C.border}`, background: C.white, fontSize: 13, fontWeight: 500, color: C.muted, cursor: "pointer", flexShrink: 0 }}
              >
                <IconArrowBackUp size={16} /> Undo
              </button>
            )}
            <button
              className="btn-primary"
              style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", gap: 8 }}
              onClick={goToCheckout}
              disabled={checkoutLoading || plan.days.length === 0 || updatingPlan}
            >
              {checkoutLoading ? "Loading…" : <>Looks good <IconArrowRight size={16} /></>}
            </button>
          </div>
          {plan !== originalPlan && (
            <button
              onClick={revertToOriginal}
              style={{ display: "block", width: "100%", background: "none", border: "none", fontSize: 12, color: C.light, cursor: "pointer", textDecoration: "underline", textAlign: "center" }}
            >
              Revert all changes to original plan
            </button>
          )}
        </div>

        {removeTarget && (
          <RemoveMealSheet
            meal={removeTarget.meal}
            onClose={() => setRemoveTarget(null)}
            onSpread={() => handleRemoveMeal(true)}
            onEatingOut={() => handleRemoveMeal(false)}
          />
        )}
        {replaceTarget && (
          <ReplaceMealSheet
            meal={replaceTarget.meal}
            date={replaceTarget.date}
            recipes={
              orderableWeeks.find(w =>
                replaceTarget.date >= w.week_start_date &&
                replaceTarget.date <= w.week_end_date
              )?.recipes ?? allRecipes
            }
            onClose={() => setReplaceTarget(null)}
            onSelect={handleReplaceMeal}
          />
        )}
        {advOpen && (
          <AdvancedPlanningSheet
            plan={plan}
            flexibleIds={flexibleIds}
            mainPairs={mainPairs}
            draft={advDraft}
            focusDate={advFocus}
            onDraftChange={setAdvDraft}
            manualDates={manualDates}
            onResetDay={date => resetAdvancedDays([date])}
            onResetAll={() => resetAdvancedDays(plan.days.map(d => d.date))}
            onClose={closeAdvanced}
            onSave={saveAdvanced}
            saving={advSaving}
            error={advError}
          />
        )}
        {addTarget && (
          <ReplaceMealSheet
            mode="add"
            meal={{ meal_type: addTarget.mealType }}
            date={addTarget.date}
            recipes={
              orderableWeeks.find(w =>
                addTarget.date >= w.week_start_date &&
                addTarget.date <= w.week_end_date
              )?.recipes ?? allRecipes
            }
            onClose={() => setAddTarget(null)}
            onSelect={handleAddMeal}
          />
        )}
        <style>{`@keyframes slideUp { from { transform: translateY(40px); opacity: 0; } to { transform: translateY(0); opacity: 1; } }`}</style>
      </div>
    );
  }

  // ── Step 3: Checkout ──────────────────────────────────────────────────────────

  if (step === "checkout") {
    const bd         = checkoutData?.price_breakdown;
    const dayCount   = plan?.days.length ?? 0;
    // An admin-set fee for this address applies every day, so there's no
    // free-delivery threshold to advertise.
    const customDeliveryFee = bd?.delivery?.is_custom_fee ?? false;
    const freeThreshold = bd?.delivery?.minimum_per_day_for_free_delivery ?? 25;
    const walletMaxApplicable = bd?.wallet_max_applicable ?? 0;
    const { totalPrice, walletApplied, walletTopupAmount, amountDue } = computeAmountDue({
      checkoutData, useWalletCredit, walletTopupInput, estDayPrice, dayCount: dayCount || 1,
    });
    const paymentRequired = amountDue === null || amountDue > 0.005;

    return (
      <div style={{ minHeight: "100vh", background: C.offWhite, display: "flex", flexDirection: "column" }}>
        <StepHeader step={3} total={3} title="Review & confirm" onBack={() => setStep("review")} />

        <div style={{ flex: 1, padding: "20px 20px 230px" }}>

          {/* Price summary */}
          <div style={{ background: C.white, border: `1px solid ${C.border}`, borderRadius: 14, padding: "16px", marginBottom: 12 }}>
            <p style={{ fontSize: 11, color: C.light, margin: "0 0 12px", textTransform: "uppercase", letterSpacing: "0.05em" }}>Order summary</p>

            <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 7 }}>
              <span style={{ fontSize: 13.5 }}>{dayCount} day{dayCount !== 1 ? "s" : ""}</span>
              <span style={{ fontSize: 13.5 }}>{bd?.total_price_before_discount != null ? `$${bd.total_price_before_discount.toFixed(2)}` : estDayPrice !== null ? `$${(estDayPrice * dayCount).toFixed(2)}` : "—"}</span>
            </div>

            {/* Already part of the day total above — a note, not an extra line to add. */}
            {(bd?.single_meal_fee?.total ?? 0) > 0 && (
              <p style={{ margin: "-3px 0 8px", fontSize: 11.5, color: C.light }}>
                Includes ${bd!.single_meal_fee!.total.toFixed(2)} single-meal packaging
                ({bd!.single_meal_fee!.days} day{bd!.single_meal_fee!.days !== 1 ? "s" : ""} with one meal)
              </p>
            )}

            {(bd?.volume_discount?.amount ?? 0) > 0 && (
              <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 7, color: C.tealDark }}>
                <span style={{ fontSize: 13 }}>
                  {bd?.volume_discount.rule_name ?? "Longer-order discount"} ({dayCount}+ days)
                </span>
                <span style={{ fontSize: 13 }}>-${bd!.volume_discount.amount.toFixed(2)}</span>
              </div>
            )}

            {(bd?.promo_discount_amount ?? 0) > 0 && (
              <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 7, color: C.tealDark }}>
                <span style={{ fontSize: 13 }}>Promo discount</span>
                <span style={{ fontSize: 13 }}>-${bd!.promo_discount_amount.toFixed(2)}</span>
              </div>
            )}

            {(bd?.minimum_order?.fee_applied ?? 0) > 0 && (
              <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 7 }}>
                <span style={{ fontSize: 13 }}>Minimum order fee</span>
                <span style={{ fontSize: 13 }}>+${bd!.minimum_order.fee_applied.toFixed(2)}</span>
              </div>
            )}

            {bd?.delivery && (
              <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
                <span style={{ fontSize: 13 }}>Delivery</span>
                <span style={{ fontSize: 13, color: bd.delivery.is_free_delivery ? C.tealDark : "inherit" }}>
                  {bd.delivery.is_free_delivery ? "Free" : `$${bd.delivery.delivery_fee.toFixed(2)}`}
                </span>
              </div>
            )}

            {bd?.delivery?.is_custom_fee && (
              <div style={{ background: "#fbf3e3", borderRadius: 8, padding: "7px 10px", margin: "0 0 10px", fontSize: 11.5, color: C.warn }}>
                ℹ️ Delivery for this address has been set specially for you — it&apos;s not the usual fee.
              </div>
            )}

            {/* Free delivery callout */}
            <div style={{ background: "#f0f7f7", borderRadius: 8, padding: "7px 10px", margin: "8px 0 10px", fontSize: 11.5, color: C.tealDark }}>
              {!customDeliveryFee
                ? `🚚 Free delivery on days totalling over $${freeThreshold}`
                : (bd?.delivery?.fee_per_day ?? 0) > 0
                  ? `🚚 Your delivery fee of $${bd!.delivery.fee_per_day.toFixed(2)} applies to every delivery day`
                  : "🚚 Free delivery on every day"}
            </div>

            {(bd?.minimum_order?.threshold ?? 0) > 0 && (
              <div style={{ background: "#f0f7f7", borderRadius: 8, padding: "7px 10px", margin: "8px 0 10px", fontSize: 11.5, color: C.tealDark }}>
                ℹ️ ${bd!.minimum_order.threshold.toFixed(2)} minimum order
              </div>
            )}

            {walletApplied > 0 && (
              <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 7, color: C.tealDark }}>
                <span style={{ fontSize: 13 }}>Wallet credit</span>
                <span style={{ fontSize: 13 }}>-${walletApplied.toFixed(2)}</span>
              </div>
            )}

            {walletTopupAmount > 0 && (
              <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 7 }}>
                <span style={{ fontSize: 13 }}>Add to wallet</span>
                <span style={{ fontSize: 13 }}>+${walletTopupAmount.toFixed(2)}</span>
              </div>
            )}

            <div style={{ borderTop: `1px solid ${C.border}`, paddingTop: 10, display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
              <span style={{ fontSize: 15, fontWeight: 600 }}>{walletApplied > 0 || walletTopupAmount > 0 ? "Amount due" : "Total"}</span>
              <span style={{ fontFamily: "'Playfair Display', serif", fontSize: 22, fontWeight: 500 }}>
                {amountDue !== null ? `$${amountDue.toFixed(2)}` : "—"}
              </span>
            </div>

            {bd?.daily_breakdown && bd.daily_breakdown.length > 0 && (
              <DailyBreakdown breakdown={bd.daily_breakdown} />
            )}
          </div>

          {/* Wallet credit */}
          {walletMaxApplicable > 0 && (
            <div style={{ background: C.white, border: `1px solid ${C.border}`, borderRadius: 14, padding: "14px 16px", marginBottom: 12 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 10 }}>
                <span style={{ fontSize: 12.5, fontWeight: 600 }}>Wallet balance</span>
                <span style={{ fontSize: 15, fontWeight: 700, color: C.primary }}>${(bd?.wallet_balance ?? 0).toFixed(2)}</span>
              </div>
              <label style={{ display: "flex", alignItems: "center", gap: 10, cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={useWalletCredit}
                  onChange={e => setUseWalletCredit(e.target.checked)}
                  style={{ width: 18, height: 18, flexShrink: 0 }}
                />
                <span style={{ flex: 1 }}>
                  <span style={{ display: "block", fontSize: 13, fontWeight: 600 }}>
                    Apply ${walletMaxApplicable.toFixed(2)} to this order
                  </span>
                  <span style={{ display: "block", fontSize: 11.5, color: C.light }}>
                    {(bd?.wallet_balance ?? 0) > walletMaxApplicable
                      ? `This order only costs $${walletMaxApplicable.toFixed(2)}, so that's the most that can be applied — the rest of your balance stays for next time.`
                      : "This uses your entire wallet balance."}
                  </span>
                </span>
              </label>
            </div>
          )}

          {/* Add funds to wallet */}
          <div style={{ background: C.white, border: `1px solid ${C.border}`, borderRadius: 14, padding: "14px 16px", marginBottom: 12 }}>
            <p style={{ fontSize: 12.5, fontWeight: 600, margin: "0 0 4px" }}>Add funds to your wallet</p>
            <p style={{ fontSize: 11.5, color: C.light, margin: "0 0 10px" }}>
              Optional — top up now and pay it together with this order. Credited once your payment is confirmed.
            </p>
            <div style={{ display: "flex", gap: 6, marginBottom: 8 }}>
              {[5, 10, 15, 20].map(preset => {
                const active = walletTopupInput === String(preset);
                return (
                  <button
                    key={preset}
                    onClick={() => setWalletTopupInput(active ? "" : String(preset))}
                    style={{
                      flex: 1, padding: "8px 0", borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: "pointer",
                      border: `1px solid ${active ? C.primary : C.border}`,
                      background: active ? C.primary : C.white,
                      color: active ? C.white : C.muted,
                    }}
                  >
                    ${preset}
                  </button>
                );
              })}
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span style={{ fontSize: 14, color: C.muted }}>$</span>
              <input
                type="text"
                inputMode="decimal"
                placeholder="0.00"
                value={walletTopupInput}
                onChange={e => setWalletTopupInput(sanitizeTopupInput(e.target.value))}
                style={{ flex: 1 }}
              />
            </div>
            <p style={{ fontSize: 10.5, color: C.light, margin: "6px 0 0" }}>Up to $100 per order.</p>
          </div>

          {/* Promo code */}
          <div style={{ background: C.white, border: `1px solid ${C.border}`, borderRadius: 14, padding: "14px 16px", marginBottom: 12 }}>
            <p style={{ fontSize: 12.5, fontWeight: 600, margin: "0 0 10px" }}>Promo code</p>
            <div style={{ display: "flex", gap: 8 }}>
              <input type="text" placeholder="Enter code" value={promoInput}
                onChange={e => setPromoInput(e.target.value.toUpperCase())}
                onKeyDown={e => e.key === "Enter" && applyPromo()}
                style={{ flex: 1, textTransform: "uppercase" }}
              />
              <button onClick={applyPromo} disabled={checkoutLoading} style={{ padding: "10px 14px", flexShrink: 0, fontSize: 13 }}>
                Apply
              </button>
            </div>
            {bd?.promo_message && (
              <p style={{ fontSize: 12, margin: "7px 0 0", color: bd.promo_code_status === "valid" ? C.tealDark : C.error }}>
                {bd.promo_message}
              </p>
            )}
          </div>

          {/* Delivery — when the first bag arrives, rest on demand */}
          <DeliveryCard
            slots={deliverySlots}
            slotId={slotId}
            onSelect={setSlotId}
            mealDates={(plan?.days ?? []).map(d => d.date)}
          />

          {/* Cutlery — off by default (less waste), so it's styled to stand
              out: a client who expected cutlery and didn't get it would
              otherwise have no idea this choice existed. */}
          <CutleryPicker value={needsCutlery} onChange={setNeedsCutlery} />

          {/* Address */}
          <AddressPicker
            userId={userId}
            addresses={addressList}
            selectedId={addressId}
            onSelect={selectAddress}
            onAdded={(a) => { setAddressList(prev => [a, ...(a.is_default ? prev.map(p => ({ ...p, is_default: false })) : prev)]); selectAddress(a.id); }}
            onRemoved={(id) => {
              setAddressList(prev => prev.filter(a => a.id !== id));
              if (addressId !== id) return;
              const remaining = addressList.filter(a => a.id !== id);
              const nextId = remaining.find(a => a.is_default)?.id ?? remaining[0]?.id ?? null;
              if (nextId !== null) selectAddress(nextId); else setAddressId(null);
            }}
            onDefaultChanged={(id) => {
              setAddressList(prev => prev.map(a => ({ ...a, is_default: a.id === id })));
            }}
          />

          {/* Payment method — skipped entirely once wallet credit covers the
              full order, so nobody's asked to pick cash/whish/neo for $0. */}
          {!paymentRequired ? (
            <div style={{ background: "#f0f7f7", border: `1px solid ${C.teal}`, borderRadius: 14, padding: "14px 16px", marginBottom: 12, display: "flex", alignItems: "center", gap: 10 }}>
              <span style={{ fontSize: 20 }}>👛</span>
              <p style={{ margin: 0, fontSize: 13, color: C.tealDark, fontWeight: 500 }}>
                Fully covered by your wallet credit — no payment method needed.
              </p>
            </div>
          ) : (
          <div style={{ background: C.white, border: `1px solid ${C.border}`, borderRadius: 14, padding: "14px 16px", marginBottom: 12 }}>
            <p style={{ fontSize: 12.5, fontWeight: 600, margin: "0 0 12px" }}>Payment method</p>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>

              {/* Cash on delivery */}
              <button
                onClick={() => selectPaymentMethod("cash")}
                style={{
                  display: "flex", alignItems: "center", gap: 12,
                  padding: "13px 14px", borderRadius: 12, cursor: "pointer", textAlign: "left",
                  border: `2px solid ${paymentMethod === "cash" ? C.tealDark : C.border}`,
                  background: paymentMethod === "cash" ? "#f0f7f7" : C.white,
                  transition: "border-color 0.15s, background 0.15s",
                }}
              >
                <div style={{ width: 38, height: 38, borderRadius: 10, background: "#f5f0eb", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, fontSize: 20 }}>
                  💵
                </div>
                <div>
                  <p style={{ margin: "0 0 2px", fontSize: 13.5, fontWeight: 600 }}>Cash on delivery</p>
                  <p style={{ margin: 0, fontSize: 11.5, color: C.light }}>Pay when your order arrives</p>
                </div>
                {paymentMethod === "cash" && (
                  <div style={{ marginLeft: "auto", width: 20, height: 20, borderRadius: "50%", background: C.teal, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                    <svg width="11" height="11" viewBox="0 0 11 11"><path d="M2 5.5L4.5 8L9 3" stroke="#fff" strokeWidth="1.8" fill="none" strokeLinecap="round" strokeLinejoin="round"/></svg>
                  </div>
                )}
              </button>

              {/* Whish Money */}
              <button
                onClick={() => selectPaymentMethod("whish")}
                style={{
                  display: "flex", alignItems: "center", gap: 12,
                  padding: "13px 14px", borderRadius: 12, cursor: "pointer", textAlign: "left",
                  border: `2px solid ${paymentMethod === "whish" ? C.tealDark : C.border}`,
                  background: paymentMethod === "whish" ? "#f0f7f7" : C.white,
                  transition: "border-color 0.15s, background 0.15s",
                }}
              >
                {/* Whish logo */}
                <div style={{ width: 38, height: 38, borderRadius: 10, overflow: "hidden", flexShrink: 0 }}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src="/Whish_Logo.jpg" alt="Whish" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                </div>
                <div style={{ flex: 1 }}>
                  <p style={{ margin: "0 0 2px", fontSize: 13.5, fontWeight: 600 }}>Whish Money</p>
                  <p style={{ margin: 0, fontSize: 11.5, color: C.light }}>Transfer to +81 567 192 · Georges Jreij</p>
                </div>
                {paymentMethod === "whish" && (
                  <div style={{ width: 20, height: 20, borderRadius: "50%", background: C.teal, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                    <svg width="11" height="11" viewBox="0 0 11 11"><path d="M2 5.5L4.5 8L9 3" stroke="#fff" strokeWidth="1.8" fill="none" strokeLinecap="round" strokeLinejoin="round"/></svg>
                  </div>
                )}
              </button>
              {paymentMethod === "whish" && (
                <div style={{ background: "#f0f7f7", border: `1px solid ${C.teal}`, borderRadius: 10, padding: "10px 14px", fontSize: 12.5, color: C.tealDark }}>
                  Send the exact total to <strong>+81 567 192</strong> on Whish, then send us the screenshot on WhatsApp.
                </div>
              )}

              {/* Neo */}
              <button
                onClick={() => selectPaymentMethod("neo")}
                style={{
                  display: "flex", alignItems: "center", gap: 12,
                  padding: "13px 14px", borderRadius: 12, cursor: "pointer", textAlign: "left",
                  border: `2px solid ${paymentMethod === "neo" ? C.tealDark : C.border}`,
                  background: paymentMethod === "neo" ? "#f0f7f7" : C.white,
                  transition: "border-color 0.15s, background 0.15s",
                }}
              >
                <div style={{ width: 38, height: 38, borderRadius: 10, overflow: "hidden", flexShrink: 0 }}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src="/Neo_Logo.jpg" alt="Neo" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                </div>
                <div style={{ flex: 1 }}>
                  <p style={{ margin: "0 0 2px", fontSize: 13.5, fontWeight: 600 }}>Neo</p>
                  <p style={{ margin: 0, fontSize: 11.5, color: C.light }}>Contact us to arrange payment</p>
                </div>
                {paymentMethod === "neo" && (
                  <div style={{ width: 20, height: 20, borderRadius: "50%", background: C.teal, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                    <svg width="11" height="11" viewBox="0 0 11 11"><path d="M2 5.5L4.5 8L9 3" stroke="#fff" strokeWidth="1.8" fill="none" strokeLinecap="round" strokeLinejoin="round"/></svg>
                  </div>
                )}
              </button>
              {paymentMethod === "neo" && (
                <div style={{ background: "#f0f2ff", border: "1px solid #c5caf5", borderRadius: 10, padding: "10px 14px", fontSize: 12.5, color: "#3a3fa0" }}>
                  Contact us on WhatsApp at <strong>+81 567 192</strong> to complete your Neo payment.
                </div>
              )}

            </div>
          </div>
          )}

        </div>

        <div style={{ position: "fixed", bottom: 0, left: 0, right: 0, zIndex: 30, background: C.white, borderTop: `1px solid ${C.border}`, padding: "14px 20px max(28px, calc(env(safe-area-inset-bottom, 0px) + 14px))" }}>
          {confirmErr && (
            <div style={{ background: "#fdf0ef", border: `1px solid ${C.error}`, borderRadius: 10, padding: "12px 14px", fontSize: 12.5, color: C.error, marginBottom: 10 }}>
              {confirmErr}
            </div>
          )}
          {!confirming && (!slotId || (paymentRequired && !paymentMethod) || !addressId) && (
            <p style={{ fontSize: 12, color: C.error, textAlign: "center", margin: "0 0 8px" }}>
              {!addressId
                ? "Add or select a delivery address to confirm your order."
                : paymentRequired && !paymentMethod
                  ? "Choose a payment method to confirm your order."
                  : "Choose a delivery time to confirm your order."}
            </p>
          )}
          <button
            className="btn-primary"
            style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 8, marginBottom: 10 }}
            onClick={handleConfirm}
            disabled={confirming || !slotId || (paymentRequired && !paymentMethod) || !addressId}
          >
            {confirming ? "Confirming…" : <><IconCheck size={16} /> Confirm order</>}
          </button>
          <button
            onClick={startOver}
            style={{ display: "block", width: "100%", background: "none", border: "none", fontSize: 12, color: C.light, cursor: "pointer", textDecoration: "underline", textAlign: "center" }}
          >
            Start over
          </button>
        </div>
      </div>
    );
  }

  return null;
}
