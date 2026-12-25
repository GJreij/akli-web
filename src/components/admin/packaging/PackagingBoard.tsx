"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { PackagingDay, PackagingClient, PackagingRecipe } from "@/lib/flask";
import { markPackaged, markManyPackaged } from "@/app/admin/packaging/actions";
import { mealTypeRank } from "@/lib/mealOrder";
import { C } from "../ui";

function fmtSlot(slot: { start_time: string | null; end_time: string | null } | null) {
  if (!slot) return "No slot";
  return `${slot.start_time?.slice(0, 5) ?? "?"}–${slot.end_time?.slice(0, 5) ?? "?"}`;
}

function sortedRecipes(recipes: PackagingRecipe[]) {
  return [...recipes].sort((a, b) =>
    mealTypeRank(a.meal_type) - mealTypeRank(b.meal_type) || (a.recipe_name ?? "").localeCompare(b.recipe_name ?? "")
  );
}

// A client can get several days in one bag (several deliveries on the same
// night). Split their meals by the day they're eaten so the packer never mixes
// up Monday's and Tuesday's boxes. One-day clients get a single group.
function groupByEatDay(client: PackagingClient): [string, PackagingRecipe[]][] {
  const groups = new Map<string, PackagingRecipe[]>();
  for (const r of client.recipes) {
    const key = r.eat_date ?? "";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(r);
  }
  return [...groups.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([day, rs]) => [day, sortedRecipes(rs)]);
}

function fmtEatDay(iso: string) {
  if (!iso) return "Day ?";
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "short", timeZone: "UTC" });
}

function groupByMealType(recipes: PackagingRecipe[]) {
  const groups = new Map<string, PackagingRecipe[]>();
  for (const recipe of sortedRecipes(recipes)) {
    const key = recipe.meal_type ?? "other";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(recipe);
  }
  return [...groups.entries()].sort((a, b) => mealTypeRank(a[0]) - mealTypeRank(b[0]));
}

function DayCombination({ recipes, dayLabel }: { recipes: PackagingRecipe[]; dayLabel?: string }) {
  const groups = groupByMealType(recipes);
  return (
    <div style={{ marginTop: 8, paddingTop: 8, borderTop: `1px dashed ${C.border}`, display: "flex", flexDirection: "column", gap: 6 }}>
      {dayLabel && <div style={{ fontSize: 11.5, fontWeight: 800, color: C.primary }}>{dayLabel}</div>}
      {groups.map(([mealType, recipes]) => (
        <div key={mealType} style={{ fontSize: 11.5 }}>
          <span style={{ fontWeight: 700, color: C.muted, textTransform: "capitalize" }}>{mealType}: </span>
          {recipes.map((r, i) => (
            <span key={r.meal_plan_day_recipe_id}>
              {i > 0 && " + "}
              <span style={{ color: C.primary, fontWeight: 600 }}>{r.recipe_name ?? "—"}</span>
              {r.subrecipes.length > 0 && (
                <span style={{ color: C.light }}>
                  {" ("}
                  {r.subrecipes.map(s => s.subrecipe_name ?? "?").join(", ")}
                  {")"}
                </span>
              )}
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}

const NO_TICKS: Set<number> = new Set();
const RED = "#c0392b";
const RED_BG = "#fdecea";
const AMBER = "#b45309";
const AMBER_BG = "#fff8e6";

// Search text without case or accents.
const norm = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

// Does this meal's recipe, or anything in its box, match the search?
const mealMatches = (r: PackagingRecipe, q: string) =>
  norm(r.recipe_name ?? "").includes(q) || r.subrecipes.some(s => norm(s.subrecipe_name ?? "").includes(q));

function fmtServing(n: number | null) {
  if (n == null) return "×?";
  return `×${Number.isInteger(n) ? n : n.toFixed(2).replace(/0+$/, "")}`;
}

function Badge({ bg, color, children }: { bg: string; color: string; children: React.ReactNode }) {
  return (
    <span style={{
      fontSize: 11, fontWeight: 800, textTransform: "uppercase", letterSpacing: "0.04em",
      padding: "3px 9px", borderRadius: 20, background: bg, color, whiteSpace: "nowrap",
    }}>
      {children}
    </span>
  );
}

// One meal = one checklist. Every component is its own big tappable line,
// and "Mark packaged" stays locked until every line is ticked, so a forgotten
// side blocks the packer instead of slipping through. Salad changes versus
// the standard dish are shouted, since packers work from memory of the usual
// recipe. Ticks are local to this page view (held by the board, so a search
// that hides the card keeps them); only "packaged" is saved.
function MealChecklist({ recipe, busy, found, ticked, onTick, onToggle }: {
  recipe: PackagingRecipe;
  busy: boolean;
  // The search matched this meal: outline it inside its bag.
  found: boolean;
  ticked: Set<number>;
  onTick: (i: number) => void;
  onToggle: (mpdrId: number, currentlyPackaged: boolean) => void;
}) {
  const packaged = recipe.packaging_status === "completed";
  const salad = recipe.salad;
  const total = recipe.subrecipes.length;
  const doneCount = packaged ? total : ticked.size;
  const allTicked = doneCount >= total;

  return (
    <div style={{
      boxShadow: found ? `0 0 0 3px ${C.tealDark}` : undefined,
      border: `1.5px solid ${packaged ? C.tealDark : C.border}`, borderRadius: 10, padding: "10px 12px",
      background: packaged ? "#f1f7f7" : C.white,
    }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
        <span style={{ fontSize: 15.5, fontWeight: 700, color: C.primary }}>{recipe.recipe_name ?? "—"}</span>
        {recipe.meal_type && (
          <span style={{ fontSize: 12, color: C.muted, textTransform: "capitalize" }}>· {recipe.meal_type}</span>
        )}
        {recipe.is_swapped && <Badge bg={AMBER_BG} color={AMBER}>Modified</Badge>}
      </div>

      {salad?.status === "removed" && (
        <div style={{
          background: RED_BG, color: RED, border: `2px solid ${RED}`, borderRadius: 8,
          padding: "8px 10px", marginBottom: 8, fontSize: 14, fontWeight: 800,
        }}>
          🚫 NO SALAD — do not add the usual {salad.usual ?? "side salad"}
        </div>
      )}
      {salad?.status === "swapped" && (
        <div style={{
          background: AMBER_BG, color: AMBER, border: `2px solid ${AMBER}`, borderRadius: 8,
          padding: "8px 10px", marginBottom: 8, fontSize: 14, fontWeight: 800,
        }}>
          🔁 SALAD CHANGED — {salad.packed} instead of {salad.usual}
        </div>
      )}
      {salad?.status === "added" && (
        <div style={{
          background: AMBER_BG, color: AMBER, border: `2px solid ${AMBER}`, borderRadius: 8,
          padding: "8px 10px", marginBottom: 8, fontSize: 14, fontWeight: 800,
        }}>
          ➕ EXTRA SALAD — add {salad.packed}
        </div>
      )}

      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        {recipe.subrecipes.map((s, i) => {
          const isTicked = packaged || ticked.has(i);
          const highlight = s.is_side_salad && ((salad && salad.status !== "standard") || s.salad_note);
          return (
            <button
              key={`${s.subrecipe_id}-${i}`}
              type="button"
              onClick={() => { if (!packaged) onTick(i); }}
              style={{
                display: "flex", alignItems: "center", gap: 10, width: "100%", textAlign: "left",
                background: highlight ? AMBER_BG : isTicked ? "#e3efef" : C.offWhite,
                border: `1px solid ${highlight ? AMBER : "transparent"}`,
                borderRadius: 8, padding: "9px 10px", cursor: packaged ? "default" : "pointer",
              }}
            >
              <span style={{
                flex: "0 0 22px", height: 22, borderRadius: 6,
                border: `2px solid ${isTicked ? C.tealDark : C.light}`,
                background: isTicked ? C.tealDark : C.white, color: C.white,
                display: "flex", alignItems: "center", justifyContent: "center", fontSize: 14, fontWeight: 800,
              }}>
                {isTicked ? "✓" : ""}
              </span>
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{
                  fontSize: 15, fontWeight: 600, color: C.primary,
                  textDecoration: isTicked ? "line-through" : "none", opacity: isTicked ? 0.6 : 1,
                }}>
                  {s.subrecipe_name ?? "?"}
                  {s.is_side_salad && <span style={{ marginLeft: 6, fontSize: 11, fontWeight: 800, color: AMBER }}>SALAD</span>}
                </span>
                {s.salad_note && (
                  <span style={{ display: "block", marginTop: 3, fontSize: 14, fontWeight: 800, color: AMBER, overflowWrap: "anywhere" }}>
                    💬 {s.salad_note.comment}
                    {s.salad_note.instruction && (
                      <span style={{ display: "block", fontSize: 13, fontWeight: 600 }}>Kitchen: {s.salad_note.instruction}</span>
                    )}
                  </span>
                )}
              </span>
              <span style={{ fontSize: 15, fontWeight: 800, color: C.primary }}>{fmtServing(s.serving_size)}</span>
            </button>
          );
        })}
        {total === 0 && (
          <p style={{ margin: 0, fontSize: 13, color: RED, fontWeight: 700 }}>No components found for this meal — check the order.</p>
        )}
      </div>

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 8, gap: 8 }}>
        <span style={{ fontSize: 12.5, fontWeight: 700, color: allTicked ? C.tealDark : C.muted }}>
          {doneCount}/{total} in the box
        </span>
        <button
          onClick={() => onToggle(recipe.meal_plan_day_recipe_id, packaged)}
          disabled={busy || (!packaged && !allTicked)}
          title={!packaged && !allTicked ? "Tick every component first" : undefined}
          style={{
            background: packaged ? C.tealDark : allTicked ? C.primary : C.offWhite,
            color: packaged || allTicked ? C.white : C.light,
            border: "none", borderRadius: 8, padding: "8px 14px", fontSize: 13, fontWeight: 700,
            cursor: busy || (!packaged && !allTicked) ? "not-allowed" : "pointer", whiteSpace: "nowrap",
            opacity: busy ? 0.6 : 1,
          }}
        >
          {packaged ? "Packaged ✓ (undo)" : "Mark packaged"}
        </button>
      </div>
    </div>
  );
}

export default function PackagingBoard({ days }: { days: PackagingDay[] }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [marking, setMarking] = useState<number | null>(null);
  const [expandedClients, setExpandedClients] = useState<Set<string>>(new Set());
  const [openDone, setOpenDone] = useState<Set<string>>(new Set());
  const [view, setView] = useState<"all" | "todo" | "done">("todo");
  const [query, setQuery] = useState("");
  // Ticked lines per meal (meal_plan_day_recipe id → component positions).
  const [ticks, setTicks] = useState<Record<number, Set<number>>>({});
  function tick(mpdrId: number, i: number) {
    setTicks(prev => {
      const next = new Set(prev[mpdrId]);
      if (next.has(i)) next.delete(i); else next.add(i);
      return { ...prev, [mpdrId]: next };
    });
  }
  const [bagBusy, setBagBusy] = useState<string | null>(null);
  // Cutlery checkpoint ticks live on this phone (they're a packing aid, not data).
  const [cutleryGiven, setCutleryGiven] = useState<Set<string>>(new Set());
  useEffect(() => {
    try { setCutleryGiven(new Set(JSON.parse(localStorage.getItem("akli.cutlery.given") ?? "[]") as string[])); } catch { /* ignore */ }
  }, []);
  function toggleCutlery(key: string) {
    setCutleryGiven(prev => {
      const n = new Set(prev);
      if (n.has(key)) n.delete(key); else n.add(key);
      try { localStorage.setItem("akli.cutlery.given", JSON.stringify([...n].slice(-1000))); } catch { /* ignore */ }
      return n;
    });
  }

  function markBag(key: string, client: PackagingClient, packaged: boolean) {
    const ids = client.recipes.filter(r => (r.packaging_status === "completed") !== packaged).map(r => r.meal_plan_day_recipe_id);
    setBagBusy(key);
    startTransition(async () => {
      try {
        await markManyPackaged(ids, packaged);
        router.refresh();
      } catch (e) {
        alert(e instanceof Error ? e.message : "Failed to update packaging status.");
      } finally {
        setBagBusy(null);
      }
    });
  }

  function toggle(mpdrId: number, currentlyPackaged: boolean) {
    setMarking(mpdrId);
    startTransition(async () => {
      try {
        await markPackaged(mpdrId, !currentlyPackaged);
        router.refresh();
      } catch (e) {
        alert(e instanceof Error ? e.message : "Failed to update packaging status.");
      } finally {
        setMarking(null);
      }
    });
  }

  function toggleClientExpanded(key: string) {
    setExpandedClients(prev => {
      const next = new Set(prev);
      next.has(key) ? next.delete(key) : next.add(key);
      return next;
    });
  }

  if (days.length === 0) {
    return <p style={{ fontSize: 13, color: C.light, margin: 0 }}>No deliveries scheduled for this range.</p>;
  }

  const nameOf = (c: PackagingClient) => `${c.name ?? ""} ${c.last_name ?? ""}`.trim() || "Unknown client";
  const bagDone = (c: PackagingClient) => c.recipes.length > 0 && c.recipes.every(r => r.packaging_status === "completed");
  const allClients = days.flatMap(d => d.slots.flatMap(sl => sl.clients.map(c => ({ day: d.delivery_date, slot: sl, c }))));
  const bagsDone = allClients.filter(x => bagDone(x.c)).length;
  const q = norm(query);
  const matches = (c: PackagingClient) => !q || norm(nameOf(c)).includes(q) || c.recipes.some(r => mealMatches(r, q));
  const inView = (c: PackagingClient) => view === "all" || (view === "done") === bagDone(c);
  const found = q ? allClients.filter(x => matches(x.c)) : [];
  const foundHidden = found.filter(x => !inView(x.c)).length;
  const cutleryList = allClients.filter(x => x.c.needs_cutlery).sort((a, b) => a.day.localeCompare(b.day) || nameOf(a.c).localeCompare(nameOf(b.c)));
  const cutKey = (day: string, c: PackagingClient) => `${day}|${nameOf(c)}`;
  const cutleryDone = cutleryList.filter(x => cutleryGiven.has(cutKey(x.day, x.c))).length;
  const pill = (on: boolean): React.CSSProperties => ({
    minHeight: 36, padding: "0 14px", borderRadius: 18, fontSize: 13, fontWeight: 700, cursor: "pointer",
    background: on ? C.primary : C.white, color: on ? C.white : C.primary, border: `1.5px solid ${on ? C.primary : C.border}`,
  });

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ position: "sticky", top: 0, zIndex: 5, background: C.white, border: `1px solid ${C.border}`, borderRadius: 14, padding: "10px 14px", display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <strong style={{ fontSize: 15, color: bagsDone === allClients.length ? C.tealDark : C.primary, marginRight: 6 }}>
          Bags done {bagsDone} / {allClients.length}
        </strong>
        <button style={pill(view === "todo")} onClick={() => setView("todo")}>To pack</button>
        <button style={pill(view === "done")} onClick={() => setView("done")}>Done</button>
        <button style={pill(view === "all")} onClick={() => setView("all")}>All</button>
        <input value={query} onChange={e => setQuery(e.target.value)} type="search" placeholder="Search client, recipe or subrecipe" aria-label="Search client, recipe or subrecipe"
          style={{ padding: "8px 10px", borderRadius: 8, border: `1px solid ${C.border}`, fontSize: 13, flex: "1 1 230px", minWidth: 0 }} />
        {q && (
          <span style={{ flexBasis: "100%", fontSize: 12.5, fontWeight: 600, color: C.muted }}>
            {found.length === 0 ? "No bag matches this search." : `${found.length} bag${found.length === 1 ? "" : "s"} found`}
            {foundHidden > 0 && (
              <>
                {` · ${foundHidden} not shown here (${view === "todo" ? "already done" : "still to pack"}) · `}
                <button onClick={() => setView("all")} style={{ background: "none", border: "none", padding: 0, color: C.tealDark, fontSize: 12.5, textDecoration: "underline", cursor: "pointer" }}>Show all</button>
              </>
            )}
          </span>
        )}
      </div>

      {/* Cutlery checkpoint: everyone who asked for cutlery, in one list. */}
      <div style={{ background: "#eef6f6", border: `2px solid ${C.tealDark}`, borderRadius: 14, padding: "12px 14px" }}>
        <p style={{ margin: "0 0 8px", fontSize: 15, fontWeight: 800, color: C.tealDark }}>
          🍴 Cutlery checkpoint · {cutleryDone} / {cutleryList.length} bags have cutlery
        </p>
        {cutleryList.length === 0 ? (
          <p style={{ margin: 0, fontSize: 13, color: C.muted }}>Nobody asked for cutlery in this range.</p>
        ) : (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))", gap: 6 }}>
            {cutleryList.map(x => {
              const k = cutKey(x.day, x.c);
              const on = cutleryGiven.has(k);
              return (
                <button key={k} type="button" onClick={() => toggleCutlery(k)} style={{
                  display: "flex", alignItems: "center", gap: 8, textAlign: "left", padding: "8px 10px", borderRadius: 8, cursor: "pointer",
                  background: on ? "#d6ecec" : C.white, border: `1px solid ${on ? C.tealDark : C.border}`,
                }}>
                  <span style={{ flex: "0 0 20px", height: 20, borderRadius: 5, border: `2px solid ${on ? C.tealDark : C.light}`, background: on ? C.tealDark : C.white, color: C.white, fontSize: 13, fontWeight: 800, display: "flex", alignItems: "center", justifyContent: "center" }}>{on ? "✓" : ""}</span>
                  <span style={{ fontSize: 13.5, fontWeight: 600, color: C.primary, textDecoration: on ? "line-through" : "none" }}>
                    {nameOf(x.c)}
                    <span style={{ display: "block", fontSize: 11, fontWeight: 500, color: C.muted }}>
                      {days.length > 1 ? `${x.day.slice(5)} · ` : ""}{fmtSlot(x.slot)} · {x.c.recipes.length} meal{x.c.recipes.length === 1 ? "" : "s"}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {days.filter(day => !q || day.slots.some(sl => sl.clients.some(c => matches(c) && inView(c)))).map(day => (
        <div key={day.delivery_date} style={{ background: C.white, border: `1px solid ${C.border}`, borderRadius: 14, padding: "14px 16px" }}>
          <p style={{ margin: "0 0 10px", fontFamily: "'Playfair Display', serif", fontSize: 17, fontWeight: 500, color: C.primary }}>
            {new Date(day.delivery_date).toLocaleDateString("en-GB", { weekday: "long", day: "2-digit", month: "long" })}
          </p>

          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {day.slots.filter(sl => !q || sl.clients.some(c => matches(c) && inView(c))).map(slot => (
              <div key={`${day.delivery_date}-${slot.slot_id}`} style={{ background: C.offWhite, borderRadius: 10, padding: "10px 12px" }}>
                <p style={{ margin: "0 0 8px", fontSize: 12, fontWeight: 700, color: C.muted, textTransform: "uppercase", letterSpacing: "0.03em" }}>
                  {fmtSlot(slot)}
                  {slot.clients.some(c => c.needs_cutlery) && (
                    <span style={{ marginLeft: 8, color: C.tealDark }}>
                      · 🍴 {slot.clients.filter(c => c.needs_cutlery).length} cutlery
                    </span>
                  )}
                </p>

                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  {[...slot.clients]
                    .filter(c => matches(c) && inView(c))
                    .sort((a, b) => `${a.name ?? ""} ${a.last_name ?? ""}`.trim().localeCompare(`${b.name ?? ""} ${b.last_name ?? ""}`.trim()))
                    .map(client => {
                    // Not the position in the list: that changes while searching.
                    const clientKey = `${day.delivery_date}-${slot.slot_id}-${client.recipes[0]?.meal_plan_day_recipe_id ?? nameOf(client)}`;
                    const hasSaladNote = client.recipes.some(r => r.subrecipes.some(s => s.salad_note));
                    const isExpanded = expandedClients.has(clientKey);
                    const eatDays = groupByEatDay(client);
                    const multiDay = eatDays.length > 1;
                    const isBagDone = bagDone(client);
                    const showBody = !isBagDone || openDone.has(clientKey);
                    const packedCount = client.recipes.filter(r => r.packaging_status === "completed").length;
                    if (isBagDone && !showBody) {
                      return (
                        <div key={clientKey} style={{ display: "flex", alignItems: "center", gap: 8, background: "#e7f4ea", border: "1.5px solid #9bc9a8", borderRadius: 8, padding: "8px 10px" }}>
                          <span style={{ flex: 1, fontSize: 14, fontWeight: 700, color: "#1f5f33" }}>
                            ✓ {nameOf(client)} · {client.recipes.length} meals{client.needs_cutlery ? " · 🍴" : ""}
                          </span>
                          <button onClick={() => setOpenDone(p => new Set([...p, clientKey]))} style={{ background: "none", border: "none", color: C.tealDark, fontSize: 12, textDecoration: "underline", cursor: "pointer" }}>Open</button>
                          <button disabled={bagBusy === clientKey} onClick={() => markBag(clientKey, client, false)} style={{ background: C.white, border: `1px solid ${C.border}`, borderRadius: 6, padding: "4px 8px", fontSize: 12, cursor: "pointer" }}>Undo</button>
                        </div>
                      );
                    }
                    return (
                    <div key={clientKey} style={{ background: C.white, borderRadius: 8, padding: "8px 10px", border: `1px solid ${C.border}` }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                        <p style={{ margin: 0, fontSize: 13, fontWeight: 600, color: C.primary, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          {`${client.name ?? ""} ${client.last_name ?? ""}`.trim() || "Unknown client"}
                          {multiDay && <Badge bg={AMBER_BG} color={AMBER}>📦 {eatDays.length} days in one bag</Badge>}
                          {hasSaladNote && <Badge bg={AMBER_BG} color={AMBER}>💬 Salad note</Badge>}
                          {/* Always say it either way, so a missing label is never
                              mistaken for "no cutlery" (or the reverse). */}
                          {client.needs_cutlery ? (
                            <span style={{
                              fontSize: 10.5, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.04em",
                              padding: "2px 8px", borderRadius: 20, background: C.tealDark, color: C.white,
                            }}>
                              🍴 Add cutlery
                            </span>
                          ) : (
                            <span style={{
                              fontSize: 10.5, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.04em",
                              padding: "2px 8px", borderRadius: 20, background: C.offWhite, color: C.muted,
                              border: `1px solid ${C.border}`,
                            }}>
                              🚫 No cutlery
                            </span>
                          )}
                        </p>
                        <span style={{ display: "flex", gap: 6, alignItems: "center" }}>
                        <span style={{ fontSize: 12, fontWeight: 700, color: C.muted }}>{packedCount}/{client.recipes.length} meals</span>
                        <button
                          disabled={bagBusy === clientKey}
                          onClick={() => markBag(clientKey, client, !isBagDone)}
                          style={{ background: isBagDone ? C.tealDark : C.primary, color: C.white, border: "none", borderRadius: 6, padding: "6px 10px", fontSize: 12, fontWeight: 700, cursor: "pointer", opacity: bagBusy === clientKey ? 0.6 : 1 }}
                        >
                          {bagBusy === clientKey ? "Saving…" : isBagDone ? "Bag done ✓ (undo)" : "✓ Bag done"}
                        </button>
                        <button
                          onClick={() => toggleClientExpanded(clientKey)}
                          style={{
                            background: isExpanded ? C.primary : C.offWhite, color: isExpanded ? C.white : C.muted,
                            border: "none", borderRadius: 6, padding: "3px 8px", fontSize: 10.5, fontWeight: 600, cursor: "pointer",
                          }}
                        >
                          {isExpanded ? "Hide combination" : "View combination"}
                        </button>
                        </span>
                      </div>

                      {isExpanded && eatDays.map(([eatDay, recipes]) => (
                        <DayCombination key={eatDay} recipes={recipes} dayLabel={multiDay ? fmtEatDay(eatDay) : undefined} />
                      ))}

                      {eatDays.map(([eatDay, recipes], di) => (
                        <div key={eatDay || di} style={{
                          marginTop: isExpanded || di > 0 ? 10 : 0,
                          ...(multiDay ? { border: `2px solid ${AMBER}`, borderRadius: 10, padding: "8px 8px 10px" } : {}),
                        }}>
                          {multiDay && (
                            <p style={{ margin: "0 0 8px", fontSize: 14, fontWeight: 800, color: AMBER, textTransform: "uppercase", letterSpacing: "0.03em" }}>
                              Day {di + 1} of {eatDays.length} · {fmtEatDay(eatDay)}
                            </p>
                          )}
                          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                            {recipes.map(recipe => (
                              <MealChecklist
                                key={recipe.meal_plan_day_recipe_id}
                                recipe={recipe}
                                found={!!q && mealMatches(recipe, q)}
                                ticked={ticks[recipe.meal_plan_day_recipe_id] ?? NO_TICKS}
                                onTick={i => tick(recipe.meal_plan_day_recipe_id, i)}
                                busy={pending && marking === recipe.meal_plan_day_recipe_id}
                                onToggle={toggle}
                              />
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
