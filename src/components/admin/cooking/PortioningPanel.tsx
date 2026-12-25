"use client";

import { useEffect, useMemo, useState } from "react";
import { getPortioningSummary, type PortioningSummary } from "@/lib/flask";
import { savePortioning } from "@/app/admin/cooking/actions";
import { mealTypeRank } from "@/lib/mealOrder";
import { ALLERGENS } from "@/lib/allergens";
import { C } from "../ui";
import { decimalInput } from "../kitchen-simple/shared";
import { createClient } from "@/lib/supabase/client";

export interface PortionTarget {
  subrecipeId: number;
  name: string;
  // meal_plan_day_recipe ids (recipe instances) — NOT meal_plan_day_recipe_serving ids.
  // /portioning/summary filters servings by their parent meal_plan_day_recipe_id.
  // When merging the same subrecipe across multiple recipe cards, this is the union of their ids.
  mpdrIds: number[];
  // Kitchen Day: the kitchen_batch this subrecipe's portions come from
  // (overrides the panel-wide batchId).
  batchId?: number;
  // Kitchen: this subrecipe's meals per delivery day, so the day choices
  // also apply when several subrecipes are portioned together.
  mpdrIdsByDate?: Record<string, number[]>;
}

function displayName(client: PortioningSummary["clients"][number]["client"]) {
  if (!client) return "Unknown";
  return `${client.name ?? ""} ${client.last_name ?? ""}`.trim() || "Unknown";
}

type Mode = "total" | "per_serving";

export interface PotWeight { id: number; name: string; weight_g: number }

// Number boxes are text boxes with a decimal keypad: type="number" drops a
// half-typed "1." on some phones, and comma-keypad phones can't type a dot.
const numIn = (s: string | undefined) => {
  const n = parseFloat((s ?? "").replace(",", "."));
  return Number.isFinite(n) ? n : NaN;
};
const fmtG = (g: number) => `${Math.round(g).toLocaleString("en-US")} g`;

// Kitchen: a day that can be portioned from this pot.
export interface PortionDay { date: string; label: string; mpdrIds: number[]; servings: number }

const r2 = (n: number) => Math.round(n * 100) / 100;
// Open-amount items (subrecipe.serving_step = 0: rice, pasta, mash, tray
// potatoes…) come in many sizes, so they're weighed box by box: grams are
// rounded to 5 g for clean scale readings, and the size chips are replaced
// by a weigh list sorted small → large.
const r5 = (g: number) => Math.round(g / 5) * 5;
const WEIGH_LIST_KEY = "akli.portion.weighList.hidden";
// On a card, "Chicken Mango Salad — Dressing" → "Dressing".
const shortName = (n: string) => (n.includes(" — ") ? n.split(" — ").pop()! : n).slice(0, 16);

export default function PortioningPanel({ targets: baseTargets, onClose, onSaved, batchId, potServings, pots, onAddPot, notes, days }: {
  targets: PortionTarget[];
  // Kitchen: days to choose from (first = the cook date, picked by default).
  // Picking more portions those days' boxes from the same pot.
  days?: PortionDay[];
  // Client notes by user id, shown under the client's name.
  notes?: Record<string, string[]>;
  onClose: () => void;
  // complete: every client shown was portioned (nobody left out);
  // dates: the delivery days that were in the window.
  onSaved: (info: { complete: boolean; dates: string[] }) => void;
  // Kitchen Day: the kitchen_batch these portions are taken from.
  batchId?: number;
  // Kitchen: servings in each pot being weighed, by subrecipe id. A pot can
  // hold more than today's portions (the rest is put aside).
  potServings?: Record<number, number>;
  // Saved pot/tray weights, taken off the weighed total.
  pots?: PotWeight[];
  onAddPot?: (name: string, weightG: number) => Promise<PotWeight>;
}) {
  const [picked, setPicked] = useState<string[]>(() => (days?.length ? [days[0].date] : []));
  // With day choices, each target's meals are the picked days' meals.
  const targets = useMemo(() => {
    if (!days?.length) return baseTargets;
    return baseTargets.map((t, i) => {
      if (t.mpdrIdsByDate) return { ...t, mpdrIds: picked.flatMap(d => t.mpdrIdsByDate![d] ?? []) };
      if (i === 0 && baseTargets.length === 1) return { ...t, mpdrIds: days.filter(d => picked.includes(d.date)).flatMap(d => d.mpdrIds) };
      return t;
    });
  }, [baseTargets, days, picked]);
  // Rows (client · day · meal) left out of this pot, e.g. a "no garlic"
  // cooked in its own pot. They're not counted and not saved.
  const [out, setOutRaw] = useState<Set<string>>(new Set());
  // Rows saved from this window (main pot first, left-out ones after).
  const [savedKeys, setSavedKeys] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [bySubrecipe, setBySubrecipe] = useState<Record<number, PortioningSummary>>({});
  const [modes, setModes] = useState<Record<number, Mode>>({});
  const [weights, setWeights] = useState<Record<number, string>>({});
  // Pot/tray weight to take off, and servings in the weighed pot, per subrecipe.
  const [tares, setTares] = useState<Record<number, string>>({});
  // Only what the cook typed; otherwise the pot's servings come from the plan.
  const [potServ, setPotServ] = useState<Record<number, string>>({});
  const [potList, setPotList] = useState<PotWeight[]>(pots ?? []);
  const [newPot, setNewPot] = useState<{ sid: number; name: string } | null>(null);
  const [potErr, setPotErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const setOut = (next: Set<string> | ((prev: Set<string>) => Set<string>)) => { setOutRaw(next); setSaved(false); };

  // Serving step per subrecipe (0 = open amount).
  const [steps, setSteps] = useState<Record<number, number | null>>({});
  const stepIds = baseTargets.map(t => t.subrecipeId).join(",");
  useEffect(() => {
    const ids = stepIds.split(",").map(Number).filter(Boolean);
    if (!ids.length) return;
    let cancelled = false;
    (createClient().from("subrecipe") as any) // eslint-disable-line @typescript-eslint/no-explicit-any
      .select("id, serving_step").in("id", ids)
      .then(({ data }: { data: { id: number; serving_step: number | null }[] | null }) => {
        if (cancelled || !data) return;
        setSteps(Object.fromEntries(data.map(r => [r.id, r.serving_step == null ? null : Number(r.serving_step)])));
      });
    return () => { cancelled = true; };
  }, [stepIds]);
  const isOpen = (subrecipeId: number) => steps[subrecipeId] === 0;
  // Cup items (0 < serving_step < 1, e.g. sauces at 0.5): the batch is split
  // into equal cups of one step each and every box gets a whole number of
  // cups, so nothing is weighed per person.
  const cupStep = (subrecipeId: number) => {
    const s = steps[subrecipeId];
    return s != null && s > 0 && s < 1 ? s : null;
  };
  const cupsOf = (subrecipeId: number, servings: number) => {
    const s = cupStep(subrecipeId);
    return s ? r2(servings / s) : null;
  };
  const fmtCups = (n: number) => `${n} cup${n === 1 ? "" : "s"}`;
  const [weighListHidden, setWeighListHidden] = useState(() => {
    if (typeof window === "undefined") return false;
    try { return localStorage.getItem(WEIGH_LIST_KEY) === "1"; } catch { return false; }
  });
  function toggleWeighList(hidden: boolean) {
    setWeighListHidden(hidden);
    try { localStorage.setItem(WEIGH_LIST_KEY, hidden ? "1" : "0"); } catch { /* ignore */ }
  }

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    Promise.all(targets.map(t => getPortioningSummary(t.subrecipeId, t.mpdrIds))).then(results => {
      if (cancelled) return;
      const next: Record<number, PortioningSummary> = {};
      const errors: string[] = [];
      results.forEach((res, i) => {
        if (res.error) {
          const e = res.error;
          const msg = typeof e === "string"
            ? e
            : `${e.error} — ${e.missing.length} recipe${e.missing.length === 1 ? "" : "s"} missing a serving row (ids: ${e.missing.join(", ")})`;
          errors.push(`${targets[i].name}: ${msg}`);
        }
        else if (res.data) next[targets[i].subrecipeId] = res.data;
      });
      setBySubrecipe(next);
      if (errors.length) setError(errors.join(" — "));
      setLoading(false);
    }).catch(e => {
      if (cancelled) return;
      setError(e instanceof Error ? e.message : "Failed to load portioning data — unknown error.");
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [targets]);

  // Rows are keyed by (client, delivery date, meal_plan_day_recipe) — i.e. one
  // physical meal instance. This matters because the same subrecipe can show
  // up twice for the same client on the same day but in TWO DIFFERENT MEALS
  // (e.g. a salad in both their lunch and dinner recipe) — those need two
  // separate portions, not one combined blob. Multiple TARGETS (subrecipes)
  // that belong to the SAME meal (e.g. turkey + cheese for one sandwich) are
  // still meant to combine into one row — that's the "portion together"
  // feature — so the key must include the meal, not just client+date.
  // perTarget still holds an array (rather than a single entry) as a defensive
  // measure in case a subrecipe genuinely appears twice within one meal.
  type ServingEntry = { servingId: number; demand: number; savedWeight: number | null };
  type RowInfo = {
    key: string; clientId: string | null; name: string; date: string | null; mealType: string | null; mealLabel: string | null;
    perTarget: Record<number, ServingEntry[]>;
    // Union across every subrecipe portioned into this one physical meal —
    // e.g. a sandwich's bread + filling are portioned together but both
    // could carry a different allergen, and the client needs to see both.
    allergens: Set<string>;
  };
  const rowByKey = new Map<string, RowInfo>();
  const rows: RowInfo[] = [];

  function capitalize(s: string) {
    return s.charAt(0).toUpperCase() + s.slice(1);
  }

  for (const target of targets) {
    const summary = bySubrecipe[target.subrecipeId];
    for (const c of summary?.clients ?? []) {
      const key = `${c.client?.id ?? "unknown"}|${c.delivery_date ?? ""}|${c.meal_plan_day_recipe_id}`;
      let row = rowByKey.get(key);
      if (!row) {
        const mealLabel = [c.meal_type ? capitalize(c.meal_type) : null, c.recipe_name].filter(Boolean).join(" · ") || null;
        row = { key, clientId: c.client?.id ?? null, name: displayName(c.client), date: c.delivery_date, mealType: c.meal_type ?? null, mealLabel, perTarget: {}, allergens: new Set() };
        rowByKey.set(key, row);
        rows.push(row);
      }
      (row.perTarget[target.subrecipeId] ??= []).push({
        servingId: c.meal_plan_day_recipe_serving_id,
        demand: c.servings_for_client ?? 0,
        savedWeight: c.has_weight_after_cooking ? c.weight_after_cooking : null,
      });
      for (const key of c.client_allergens ?? []) row.allergens.add(key);
    }
  }
  rows.sort((a, b) =>
    (a.date ?? "").localeCompare(b.date ?? "")
    || a.name.localeCompare(b.name)
    || mealTypeRank(a.mealType) - mealTypeRank(b.mealType)
    || (a.mealLabel ?? "").localeCompare(b.mealLabel ?? "")
  );

  const included = rows.filter(r => !out.has(r.key));

  // Cards view: filters + "done" ticks (what's physically in the box).
  const [query, setQuery] = useState("");
  const [mealFilter, setMealFilter] = useState<string | null>(null);
  const [qtyFilter, setQtyFilter] = useState<number | null>(null);
  const [sortBy, setSortBy] = useState<"name" | "qty" | "meal">("name");
  const [hideDone, setHideDone] = useState(false);
  // Done ticks are saved on this phone, keyed by serving ids, so closing and
  // reopening the window keeps who was already portioned.
  const doneKeyOf = (row: RowInfo) => Object.values(row.perTarget).flat().map(e => e.servingId).sort((a, b) => a - b).join("-");
  const [done, setDone] = useState<Set<string>>(() => {
    if (typeof window === "undefined") return new Set();
    try { return new Set(JSON.parse(localStorage.getItem("akli.portion.done") ?? "[]") as string[]); } catch { return new Set(); }
  });
  function toggleDone(row: RowInfo) {
    const k = doneKeyOf(row);
    setDone(prev => {
      const n = new Set(prev);
      if (n.has(k)) n.delete(k); else n.add(k);
      try { localStorage.setItem("akli.portion.done", JSON.stringify([...n].slice(-2000))); } catch { /* storage full: ticks stay for this session */ }
      return n;
    });
  }
  // Box size = the first (main) item's servings; adding parts together
  // (base + dressing + chicken) gives a number that means nothing.
  const rowServings = (row: RowInfo) => r2((row.perTarget[targets[0]?.subrecipeId] ?? []).reduce((a, e) => a + e.demand, 0));
  const mealOptions = [...new Set(rows.map(r => r.mealLabel ?? "—"))].sort();
  const mainOpen = targets.length > 0 && isOpen(targets[0].subrecipeId);
  const qtyOptions = mainOpen ? [] : [...new Set(rows.map(rowServings))].sort((a, b) => a - b);
  const visibleRows = rows
    .filter(r => !query.trim() || r.name.toLowerCase().includes(query.trim().toLowerCase()))
    .filter(r => mealFilter == null || (r.mealLabel ?? "—") === mealFilter)
    .filter(r => qtyFilter == null || rowServings(r) === qtyFilter)
    .filter(r => !hideDone || !done.has(doneKeyOf(r)))
    .sort((a, b) =>
      sortBy === "qty" ? rowServings(a) - rowServings(b) || a.name.localeCompare(b.name)
      : sortBy === "meal" ? (a.mealLabel ?? "").localeCompare(b.mealLabel ?? "") || a.name.localeCompare(b.name)
      : 0);
  const doneCount = rows.filter(r => !out.has(r.key) && done.has(doneKeyOf(r))).length;

  function rowDemand(row: RowInfo, subrecipeId: number) {
    return (row.perTarget[subrecipeId] ?? []).reduce((sum, e) => sum + e.demand, 0);
  }

  // Each subrecipe is portioned entirely independently — its own total demand,
  // its own weight input, its own per-client grams. No blending across targets.
  function totalDemand(subrecipeId: number) {
    return included.reduce((sum, r) => sum + rowDemand(r, subrecipeId), 0);
  }
  const leftOutDemand = (subrecipeId: number) =>
    rows.filter(r => out.has(r.key)).reduce((sum, r) => sum + rowDemand(r, subrecipeId), 0);

  // Servings in the pot: what the cook typed, else the plan's pot (minus
  // anyone left out, who was cooked apart) when it holds more than these portions.
  function potServingsFor(subrecipeId: number): string {
    if (potServ[subrecipeId] != null) return potServ[subrecipeId];
    const planned = potServings?.[subrecipeId];
    if (planned == null) return "";
    const ps = r2(planned - leftOutDemand(subrecipeId));
    // Shown whenever it differs from these boxes: bigger → some is put
    // aside; smaller → a warning that the boxes need more than the pot has.
    return ps > 0 && Math.abs(ps - totalDemand(subrecipeId)) > 0.01 ? String(ps) : "";
  }

  // "Total weight" mode: weighed total − pot weight = food; when the pot
  // holds more servings than these portions, only their share is portioned
  // and the rest is put aside.
  function split(subrecipeId: number) {
    const weight = numIn(weights[subrecipeId]);
    if (!(weight > 0)) return null;
    const tare = numIn(tares[subrecipeId]);
    const net = weight - (tare > 0 ? tare : 0);
    if (net <= 0) return null;
    const td = totalDemand(subrecipeId);
    const ps = numIn(potServingsFor(subrecipeId));
    if (ps > td + 0.01 && td > 0) {
      const today = net * (td / ps);
      return { net, today, aside: net - today, asideServings: ps - td, perServing: net / ps };
    }
    return { net, today: net, aside: 0, asideServings: 0, perServing: td > 0 ? net / td : 0 };
  }

  // Total grams for this row (across all its serving entries for this subrecipe).
  function gramsFor(row: RowInfo, subrecipeId: number) {
    if (out.has(row.key)) return null;
    const entries = row.perTarget[subrecipeId];
    if (!entries || entries.length === 0) return null;
    const mode = modes[subrecipeId] ?? "total";
    const demand = rowDemand(row, subrecipeId);
    const round = (g: number) => (isOpen(subrecipeId) ? r5(g) : g);
    if (mode === "per_serving") {
      const weight = numIn(weights[subrecipeId]);
      return weight > 0 ? round(weight * demand) : null;
    }
    const s = split(subrecipeId);
    if (!s) return null;
    const td = totalDemand(subrecipeId);
    return td > 0 ? round(s.today * (demand / td)) : 0;
  }

  // Grams for one specific serving row, splitting the row's total grams
  // proportionally when a client has more than one serving of this subrecipe
  // on the same day.
  function gramsForServing(row: RowInfo, subrecipeId: number, entry: ServingEntry) {
    const rowGrams = gramsFor(row, subrecipeId);
    if (rowGrams == null) return null;
    const demand = rowDemand(row, subrecipeId);
    return demand > 0 ? rowGrams * (entry.demand / demand) : 0;
  }

  // Already-saved grams for one row (sum of each serving's persisted
  // weight_after_cooking) — shown as a fallback when no new weight has been
  // typed yet, so a previously-saved portion doesn't look identical to an
  // unsaved one.
  function savedGramsFor(row: RowInfo, subrecipeId: number) {
    const entries = row.perTarget[subrecipeId];
    if (!entries || entries.length === 0) return null;
    if (entries.some(e => e.savedWeight == null)) return null;
    return entries.reduce((sum, e) => sum + (e.savedWeight ?? 0), 0);
  }

  function isValid(subrecipeId: number) {
    if ((modes[subrecipeId] ?? "total") === "per_serving") return numIn(weights[subrecipeId]) > 0;
    return split(subrecipeId) != null;
  }

  async function savePot(sid: number, name: string) {
    const w = numIn(tares[sid]);
    if (!onAddPot) return;
    setPotErr(null);
    try {
      const p = await onAddPot(name, w);
      setPotList(prev => [...prev, p].sort((a, b) => a.name.localeCompare(b.name)));
      setNewPot(null);
    } catch (e) {
      setPotErr(e instanceof Error ? e.message : "Couldn't save the pot.");
    }
  }

  const anyValid = targets.some(t => isValid(t.subrecipeId));

  async function handleSave() {
    console.log("[portioning] handleSave clicked. weights =", weights, "anyValid =", anyValid);
    setSaving(true);
    setSaveError(null);
    const toSave = included.flatMap(row =>
      targets
        .filter(t => row.perTarget[t.subrecipeId]?.length && isValid(t.subrecipeId))
        .flatMap(t =>
          row.perTarget[t.subrecipeId].map(entry => ({
            meal_plan_day_recipe_serving_id: entry.servingId,
            weight_after_cooking: Math.round((gramsForServing(row, t.subrecipeId, entry) ?? 0) * 10) / 10,
            batch_id: t.batchId ?? batchId,
          }))
        )
    );
    console.log("[portioning] toSave =", toSave);
    try {
      await savePortioning(toSave);
      console.log("[portioning] savePortioning resolved with no error");
      const nowSaved = new Set([...savedKeys, ...included.map(r => r.key)]);
      setSavedKeys(nowSaved);
      setSaved(true);
      // Complete once every row is portioned: in this save, an earlier save
      // from this window, or already saved before.
      const complete = rows.every(r => nowSaved.has(r.key) || targets.every(t => !r.perTarget[t.subrecipeId]?.length || savedGramsFor(r, t.subrecipeId) != null));
      onSaved({ complete, dates: [...new Set(rows.map(r => r.date).filter((d): d is string => !!d))] });
    } catch (e) {
      console.error("[portioning] savePortioning threw:", e);
      setSaveError(e instanceof Error ? e.message : "Save failed — unknown error.");
    } finally {
      setSaving(false);
    }
  }

  const hasNoData = !loading && !error && rows.length === 0;

  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.4)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 100, padding: 16 }}>
      <div style={{ background: C.white, borderRadius: 16, padding: 18, width: "100%", maxWidth: 1180, maxHeight: "96dvh", overflowY: "auto" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 14 }}>
          <h3 style={{ margin: 0, fontFamily: "'Playfair Display', serif", fontSize: 19, color: C.primary }}>
            Portion {targets.map(t => t.name).join(" + ")}
          </h3>
          <button onClick={onClose} style={{ background: "transparent", border: "none", color: C.muted, fontSize: 13, cursor: "pointer" }}>Close</button>
        </div>

        {days && days.length > 1 && (
          <div style={{ marginBottom: 12 }}>
            <span style={{ display: "block", fontSize: 12, fontWeight: 700, color: C.muted, marginBottom: 6 }}>Portion boxes for</span>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {days.filter(d => d.mpdrIds.length > 0).map(d => {
                const on = picked.includes(d.date);
                return (
                  <button key={d.date}
                    onClick={() => {
                      if (on && picked.length === 1) return; // at least one day
                      setOut(new Set());
                      setPicked(p => on ? p.filter(x => x !== d.date) : [...p, d.date]);
                    }}
                    style={{
                      minHeight: 40, padding: "0 12px", borderRadius: 20, fontSize: 13, fontWeight: 700, cursor: "pointer",
                      background: on ? C.primary : C.white, color: on ? C.white : C.primary, border: `1.5px solid ${on ? C.primary : C.border}`,
                    }}>
                    {on ? "✓ " : "+ "}{d.label} · {r2(d.servings)}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {loading ? (
          <p style={{ fontSize: 13, color: C.light }}>Loading…</p>
        ) : error ? (
          <p style={{ fontSize: 13, color: C.error }}>{error}</p>
        ) : hasNoData ? (
          <p style={{ fontSize: 13, color: C.light }}>No clients found for this selection.</p>
        ) : (
          <>
            {targets.map(t => {
              const summary = bySubrecipe[t.subrecipeId];
              return (
                <div key={t.subrecipeId} style={{ background: C.offWhite, borderRadius: 10, padding: "10px 12px", marginBottom: 8 }}>
                  <p style={{ margin: "0 0 4px", fontSize: 12.5, fontWeight: 600, color: C.primary }}>{t.name}</p>
                  {summary && summary.summary.ingredients.length > 0 && (
                    <p style={{ margin: "0 0 8px", fontSize: 11, color: C.muted }}>
                      Before cooking, batch of {summary.summary.total_subrecipe_servings_for_batch} servings — {summary.summary.ingredients.map(i => `${i.name}: ${Math.round(i.total_servings_equivalent * 10) / 10} ${i.unit ?? ""}`).join(" · ")}
                    </p>
                  )}
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <select
                      value={modes[t.subrecipeId] ?? "total"}
                      onChange={e => setModes(prev => ({ ...prev, [t.subrecipeId]: e.target.value as Mode }))}
                      style={{ padding: "7px 10px", borderRadius: 8, border: `1px solid ${C.border}`, fontSize: 13 }}
                    >
                      <option value="total">Total weight after cooking</option>
                      <option value="per_serving">Weight of one serving</option>
                    </select>
                    <input
                      type="text" inputMode="decimal"
                      placeholder={(modes[t.subrecipeId] ?? "total") === "total" ? "Total grams" : "Grams per serving"}
                      value={weights[t.subrecipeId] ?? ""}
                      onChange={e => setWeights(prev => ({ ...prev, [t.subrecipeId]: decimalInput(e.target.value) }))}
                      style={{ padding: "7px 10px", borderRadius: 8, border: `1px solid ${C.border}`, fontSize: 13, flex: "1 1 140px" }}
                    />
                  </div>
                  {(modes[t.subrecipeId] ?? "total") === "total" && (() => {
                    const sid = t.subrecipeId;
                    const s = split(sid);
                    const td = totalDemand(sid);
                    const field = { padding: "7px 10px", borderRadius: 8, border: `1px solid ${C.border}`, fontSize: 13, width: 110 };
                    return (
                      <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 6 }}>
                        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                          <label style={{ fontSize: 12, color: C.muted, display: "flex", alignItems: "center", gap: 6 }}>
                            Pot / tray (optional)
                            <input type="text" inputMode="decimal" placeholder="g" value={tares[sid] ?? ""}
                              onChange={e => setTares(prev => ({ ...prev, [sid]: decimalInput(e.target.value) }))} style={field} />
                          </label>
                          <label style={{ fontSize: 12, color: C.muted, display: "flex", alignItems: "center", gap: 6 }}>
                            Servings in the pot
                            <input type="text" inputMode="decimal" placeholder={String(r2(td))} value={potServingsFor(sid)}
                              onChange={e => setPotServ(prev => ({ ...prev, [sid]: decimalInput(e.target.value) }))} style={{ ...field, width: 90 }} />
                          </label>
                        </div>
                        {(potList.length > 0 || onAddPot) && (
                          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                            {potList.map(p => {
                              const on = numIn(tares[sid]) === p.weight_g;
                              return (
                                <button key={p.id} onClick={() => setTares(prev => ({ ...prev, [sid]: on ? "" : String(p.weight_g) }))} style={{
                                  minHeight: 34, padding: "0 10px", borderRadius: 17, fontSize: 12, fontWeight: 600, cursor: "pointer",
                                  background: on ? C.primary : C.white, color: on ? C.white : C.primary, border: `1px solid ${on ? C.primary : C.border}`,
                                }}>{p.name} · {fmtG(p.weight_g)}</button>
                              );
                            })}
                            {onAddPot && numIn(tares[sid]) > 0 && !potList.some(p => p.weight_g === numIn(tares[sid])) && (
                              newPot?.sid === sid ? (
                                <form onSubmit={e => { e.preventDefault(); void savePot(sid, newPot.name); }} style={{ display: "flex", gap: 6 }}>
                                  <input autoFocus value={newPot.name} onChange={e => setNewPot({ sid, name: e.target.value })} placeholder="Name, e.g. Big pot"
                                    style={{ ...field, width: 150 }} />
                                  <button type="submit" style={{ minHeight: 34, padding: "0 10px", borderRadius: 8, border: "none", background: C.primary, color: C.white, fontSize: 12, fontWeight: 600, cursor: "pointer" }}>Save</button>
                                </form>
                              ) : (
                                <button onClick={() => setNewPot({ sid, name: "" })} style={{ background: "none", border: "none", color: C.tealDark, fontSize: 12, textDecoration: "underline", cursor: "pointer" }}>
                                  Save this pot weight
                                </button>
                              )
                            )}
                          </div>
                        )}
                        {potErr && <span style={{ fontSize: 12, color: C.error }}>{potErr}</span>}
                        {s && (
                          <div style={{ background: C.white, borderRadius: 8, padding: "8px 10px", fontSize: 13, color: C.primary, lineHeight: 1.5 }}>
                            {fmtG(s.net)} of food{numIn(tares[sid]) > 0 ? ` (pot ${fmtG(numIn(tares[sid]))} taken off)` : ""} · {fmtG(s.perServing)} per serving
                            <br />
                            <strong>Portion now: {fmtG(s.today)}</strong> for {Math.round(td * 100) / 100} servings
                            {s.aside > 0.5 && <><br /><strong>Put aside: {fmtG(s.aside)}</strong> ({Math.round(s.asideServings * 100) / 100} servings)</>}
                            {numIn(potServingsFor(sid)) > 0 && numIn(potServingsFor(sid)) < td - 0.01 && (
                              <><br /><strong style={{ color: C.error }}>
                                ⚠️ The pot holds {r2(numIn(potServingsFor(sid)))} servings but these boxes need {r2(td)}: portions will be smaller. Pick fewer days?
                              </strong></>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </div>
              );
            })}

            {(() => {
              const noted = rows.filter(r => r.clientId && notes?.[r.clientId]?.length);
              if (noted.length === 0 && out.size === 0) return null;
              const allNotedOut = noted.length > 0 && noted.every(r => out.has(r.key));
              return (
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", margin: "10px 0 0" }}>
                  {noted.length > 0 && !allNotedOut && (
                    <button onClick={() => setOut(prev => new Set([...prev, ...noted.map(r => r.key)]))} style={{
                      minHeight: 38, padding: "0 12px", borderRadius: 19, fontSize: 12.5, fontWeight: 700, cursor: "pointer",
                      background: "#fff3dc", color: "#5c3d00", border: "1.5px solid #e8c46a",
                    }}>
                      💬 Leave out clients with a note ({noted.length})
                    </button>
                  )}
                  {out.size > 0 && (
                    <>
                      <span style={{ fontSize: 12.5, color: "#8a5a00", fontWeight: 700 }}>
                        {out.size} left out: not counted, not saved. Portion them from their own pot after.
                      </span>
                      <button onClick={() => setOut(new Set())} style={{ background: "none", border: "none", padding: 0, color: C.tealDark, fontSize: 12.5, textDecoration: "underline", cursor: "pointer" }}>
                        Put everyone back
                      </button>
                      <button onClick={() => setOut(new Set(rows.filter(r => !out.has(r.key)).map(r => r.key)))} style={{ background: "none", border: "none", padding: 0, color: C.tealDark, fontSize: 12.5, textDecoration: "underline", cursor: "pointer" }}>
                        Swap (portion only them)
                      </button>
                    </>
                  )}
                </div>
              );
            })()}

            {/* Totals: how many boxes of each size, per item (e.g. pita 0.5 × 2 · 1 × 3). */}
            <div style={{ display: "flex", flexDirection: "column", gap: 4, margin: "10px 0 8px", background: C.offWhite, borderRadius: 10, padding: "8px 12px" }}>
              {targets.map(t => {
                const counts = new Map<number, number>();
                for (const r of included) {
                  const d = r2(rowDemand(r, t.subrecipeId));
                  if (d > 0) counts.set(d, (counts.get(d) ?? 0) + 1);
                }
                const parts = [...counts.entries()].sort((a, b) => a[0] - b[0]);
                if (isOpen(t.subrecipeId)) {
                  const sizes = parts.map(p => p[0]);
                  return (
                    <div key={t.subrecipeId} style={{ fontSize: 13, color: C.primary }}>
                      <strong>{t.name}:</strong>{" "}
                      {sizes.length === 0 ? "—" : <>weighed box by box{sizes.length > 1 ? ` (${sizes[0]} to ${sizes[sizes.length - 1]} servings)` : ` (${sizes[0]} serving each)`}</>}
                      <span style={{ color: C.muted }}> = {r2(totalDemand(t.subrecipeId))} servings · {included.filter(r => rowDemand(r, t.subrecipeId) > 0).length} boxes</span>
                    </div>
                  );
                }
                return (
                  <div key={t.subrecipeId} style={{ fontSize: 13, color: C.primary }}>
                    <strong>{t.name}:</strong>{" "}
                    {parts.length === 0 ? "—" : parts.map(([size, n]) => (
                      <button key={size} disabled={t !== targets[0]} onClick={() => setQtyFilter(q => q === size ? null : size)} style={{
                        margin: "0 4px 2px 0", padding: "2px 9px", borderRadius: 12, fontSize: 13, fontWeight: 700, cursor: t === targets[0] ? "pointer" : "default",
                        background: qtyFilter === size && t === targets[0] ? C.primary : C.white,
                        color: qtyFilter === size && t === targets[0] ? C.white : C.primary, border: `1px solid ${C.border}`,
                      }}>{cupStep(t.subrecipeId) ? fmtCups(cupsOf(t.subrecipeId, size)!) : `${size} serving`} × {n}</button>
                    ))}
                    {cupStep(t.subrecipeId) ? (
                      <span style={{ color: C.muted }}> = <strong style={{ color: C.primary }}>split the batch into {fmtCups(r2(included.reduce((a, r) => a + (cupsOf(t.subrecipeId, rowDemand(r, t.subrecipeId)) ?? 0), 0)))}</strong> ({r2(totalDemand(t.subrecipeId))} servings) · {included.filter(r => rowDemand(r, t.subrecipeId) > 0).length} boxes</span>
                    ) : (
                      <span style={{ color: C.muted }}> = {r2(totalDemand(t.subrecipeId))} servings · {included.filter(r => rowDemand(r, t.subrecipeId) > 0).length} boxes</span>
                    )}
                  </div>
                );
              })}
              <div style={{ fontSize: 13, fontWeight: 700, color: doneCount === included.length && included.length > 0 ? "#1f7a3a" : C.primary }}>
                ✓ Done {doneCount} / {included.length}
              </div>
            </div>

            {/* Open-amount main item: every box weighed, small → large. */}
            {mainOpen && (() => {
              const sid = targets[0].subrecipeId;
              if (weighListHidden) {
                return (
                  <button onClick={() => toggleWeighList(false)} style={{ background: "none", border: "none", padding: 0, margin: "0 0 8px", color: C.tealDark, fontSize: 12.5, textDecoration: "underline", cursor: "pointer" }}>
                    Show weigh list
                  </button>
                );
              }
              const list = included.filter(r => rowDemand(r, sid) > 0)
                .sort((a, b) => rowDemand(a, sid) - rowDemand(b, sid) || a.name.localeCompare(b.name));
              const anyGrams = list.some(r => gramsFor(r, sid) != null);
              return (
                <div style={{ background: C.offWhite, borderRadius: 10, padding: "8px 12px", margin: "0 0 8px" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 6 }}>
                    <strong style={{ fontSize: 13, color: C.primary }}>Weigh list, small to large</strong>
                    <button onClick={() => toggleWeighList(true)} aria-label="Hide weigh list" style={{ background: "none", border: "none", color: C.muted, fontSize: 16, lineHeight: 1, cursor: "pointer" }}>✕</button>
                  </div>
                  {!anyGrams && <p style={{ margin: "0 0 6px", fontSize: 12, color: C.muted }}>Enter the weight above to see grams per box.</p>}
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
                    {list.map(r => {
                      const g = gramsFor(r, sid);
                      const isDone = done.has(doneKeyOf(r));
                      return (
                        <button key={r.key} onClick={() => toggleDone(r)} style={{
                          padding: "3px 9px", borderRadius: 12, fontSize: 12.5, cursor: "pointer",
                          background: isDone ? "#e7f4ea" : C.white, color: C.primary, border: `1px solid ${isDone ? "#9bc9a8" : C.border}`,
                          textDecoration: isDone ? "line-through" : "none", opacity: isDone ? 0.7 : 1,
                        }}>
                          <strong>{g != null ? `${g} g` : `×${r2(rowDemand(r, sid))}`}</strong> · {r.name}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })()}

            {/* Filters */}
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", marginBottom: 8 }}>
              <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search name"
                style={{ padding: "7px 10px", borderRadius: 8, border: `1px solid ${C.border}`, fontSize: 13, width: 150, flex: "0 0 auto" }} />
              <select value={sortBy} onChange={e => setSortBy(e.target.value as typeof sortBy)}
                style={{ padding: "7px 8px", borderRadius: 8, border: `1px solid ${C.border}`, fontSize: 13, width: "auto", flex: "0 0 auto" }}>
                <option value="name">Sort: name</option>
                <option value="qty">Sort: quantity</option>
                <option value="meal">Sort: recipe</option>
              </select>
              {mealOptions.length > 1 && (
                <select value={mealFilter ?? ""} onChange={e => setMealFilter(e.target.value || null)}
                  style={{ padding: "7px 8px", borderRadius: 8, border: `1px solid ${C.border}`, fontSize: 13, maxWidth: 240, width: "auto", flex: "0 0 auto" }}>
                  <option value="">All recipes</option>
                  {mealOptions.map(m => <option key={m} value={m}>{m}</option>)}
                </select>
              )}
              {qtyOptions.length > 1 && (
                <select value={qtyFilter ?? ""} onChange={e => setQtyFilter(e.target.value === "" ? null : Number(e.target.value))}
                  style={{ padding: "7px 8px", borderRadius: 8, border: `1px solid ${C.border}`, fontSize: 13, width: "auto", flex: "0 0 auto" }}>
                  <option value="">All quantities</option>
                  {qtyOptions.map(q => <option key={q} value={q}>{q} serving</option>)}
                </select>
              )}
              <label style={{ fontSize: 13, color: C.muted, display: "flex", alignItems: "center", gap: 4 }}>
                <input type="checkbox" checked={hideDone} onChange={e => setHideDone(e.target.checked)} style={{ width: "auto" }} /> Hide done
              </label>
              {(query || mealFilter || qtyFilter != null) && (
                <button onClick={() => { setQuery(""); setMealFilter(null); setQtyFilter(null); }}
                  style={{ background: "none", border: "none", color: C.tealDark, fontSize: 12.5, textDecoration: "underline", cursor: "pointer" }}>Clear filters</button>
              )}
              <span style={{ fontSize: 12, color: C.light }}>Tap a card when the box is filled.</span>
            </div>

            {/* One card per box: tap = done. */}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(165px, 1fr))", gap: 6, margin: "0 0 14px" }}>
              {visibleRows.map(row => {
                const isOut = out.has(row.key);
                const isDone = !isOut && done.has(doneKeyOf(row));
                const multiDay = new Set(rows.map(r => r.date)).size > 1;
                return (
                  <div key={row.key} role="button" tabIndex={0}
                    onClick={() => { if (!isOut) toggleDone(row); }}
                    onKeyDown={e => { if ((e.key === "Enter" || e.key === " ") && !isOut) { e.preventDefault(); toggleDone(row); } }}
                    style={{
                      position: "relative", borderRadius: 10, padding: "7px 9px", cursor: isOut ? "default" : "pointer", userSelect: "none",
                      border: `1.5px solid ${isDone ? "#9bc9a8" : row.allergens.size ? "#e8a25a" : C.border}`,
                      background: isOut ? "#f4f1ee" : isDone ? "#e7f4ea" : C.white, opacity: isOut ? 0.55 : isDone ? 0.75 : 1,
                    }}>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 4, alignItems: "baseline" }}>
                      <span style={{ fontSize: 13.5, fontWeight: 700, color: C.primary, textDecoration: isDone || isOut ? "line-through" : "none", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {isDone ? "✓ " : ""}{row.name}
                      </span>
                      {row.allergens.size > 0 && (
                        <span title={`Allergic to ${ALLERGENS.filter(a => row.allergens.has(a.key)).map(a => a.label).join(", ")}`} style={{ fontSize: 12 }}>⚠️</span>
                      )}
                    </div>
                    {targets.map(t => {
                      const entries = row.perTarget[t.subrecipeId];
                      if (!entries?.length) return null;
                      const grams = gramsFor(row, t.subrecipeId);
                      const savedGrams = savedGramsFor(row, t.subrecipeId);
                      const showSaved = grams == null && savedGrams != null;
                      return (
                        <div key={t.subrecipeId} style={{ display: "flex", justifyContent: "space-between", gap: 6, fontSize: 13 }}>
                          <span style={{ color: C.muted }}>{targets.length > 1 ? `${shortName(t.name)} ` : ""}{cupStep(t.subrecipeId) ? fmtCups(cupsOf(t.subrecipeId, rowDemand(row, t.subrecipeId))!) : `×${r2(rowDemand(row, t.subrecipeId))}`}</span>
                          <strong style={{ fontSize: 15, color: showSaved ? C.muted : C.tealDark }}>
                            {isOut ? "out" : grams != null ? `${Math.round(grams)} g` : showSaved ? `${Math.round(savedGrams)} g` : ""}
                          </strong>
                        </div>
                      );
                    })}
                    <div style={{ fontSize: 11, color: C.light, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {multiDay && row.date ? `${row.date.slice(5)} · ` : ""}{row.mealLabel ?? ""}
                    </div>
                    {row.clientId && notes?.[row.clientId]?.map(n => (
                      <div key={n} style={{ marginTop: 2, fontSize: 11.5, fontWeight: 600, color: "#8a5a00" }}>💬 {n}</div>
                    ))}
                    <button
                      onClick={e => { e.stopPropagation(); setOut(prev => { const n = new Set(prev); if (n.has(row.key)) n.delete(row.key); else n.add(row.key); return n; }); }}
                      style={{ marginTop: 4, padding: "1px 7px", borderRadius: 9, fontSize: 10.5, fontWeight: 700, cursor: "pointer", background: isOut ? C.primary : C.white, color: isOut ? C.white : C.muted, border: `1px solid ${isOut ? C.primary : C.border}` }}>
                      {isOut ? "Put back" : "Leave out"}
                    </button>
                  </div>
                );
              })}
              {visibleRows.length === 0 && <p style={{ fontSize: 13, color: C.light }}>Nobody matches these filters.</p>}
            </div>

            <button
              onClick={handleSave}
              disabled={!anyValid || saving}
              style={{
                background: C.primary, color: C.white, border: "none", borderRadius: 8, padding: "10px 18px",
                fontSize: 13, fontWeight: 600, cursor: anyValid ? "pointer" : "not-allowed", opacity: anyValid ? 1 : 0.5,
              }}
            >
              {saving ? "Saving…" : saved ? "Saved ✓" : "Save portions"}
            </button>
            {saveError && (
              <p style={{ margin: "8px 0 0", fontSize: 12.5, color: C.error }}>{saveError}</p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
