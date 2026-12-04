"use client";

import { useMemo } from "react";
import { notesAhead, type PlanItem, type PlanRow } from "@/lib/kitchenSimple";
import { C } from "../ui";
import { fmt, usePref, weekday } from "./shared";

// Servings in today's pot: what I had + what I cook(ed). Same rule as the
// Today tab, so a later day's note shows here exactly when it shows on a pot.
const potTotal = (row: PlanRow, i: PlanItem | undefined) =>
  i ? i.have + (i.cook > 0 ? i.cooked ?? i.cook : 0) : row.need;

interface Note {
  key: string;
  date: string | null;     // null = the cook date itself
  recipe: string | null;
  comment: string;
  pots: { name: string; servings?: number; instruction: string | null }[];
}

/**
 * Every client note for the day in one place: the same notes each pot shows
 * on the Today tab (today's meals, plus later days this pot also covers),
 * gathered by client so the cook can read them all before starting.
 */
export default function NotesPanel({ cookDate, rows, items }: { cookDate: string; rows: PlanRow[]; items: PlanItem[] }) {
  const [open, setOpen] = usePref<boolean>("kitchen.notesOpen", false);

  const clients = useMemo(() => {
    const itemBy = new Map(items.map(i => [i.subrecipe_id, i]));
    const byClient = new Map<string, { name: string; notes: Map<string, Note> }>();
    const add = (row: PlanRow, c: PlanRow["comments"][number], date: string | null) => {
      if (!byClient.has(c.user_id)) byClient.set(c.user_id, { name: c.name, notes: new Map() });
      const notes = byClient.get(c.user_id)!.notes;
      const key = `${date ?? ""}|${c.recipe_id}|${c.comment}`;
      if (!notes.has(key)) notes.set(key, { key, date, recipe: c.recipe_name, comment: c.comment, pots: [] });
      notes.get(key)!.pots.push({ name: row.name, servings: c.servings, instruction: c.instruction });
    };
    for (const row of rows) {
      for (const c of row.comments) add(row, c, null);
      for (const c of notesAhead(row, cookDate, potTotal(row, itemBy.get(row.subrecipe_id)))) add(row, c, c.date);
    }
    return [...byClient.entries()]
      .map(([id, v]) => ({
        id, name: v.name,
        notes: [...v.notes.values()].sort((a, b) =>
          (a.date ?? "").localeCompare(b.date ?? "") || (a.recipe ?? "").localeCompare(b.recipe ?? "")),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [rows, items, cookDate]);

  // The same note is often saved on every dish a client orders ("no bell
  // pepper, dressing lemon & oil only" ×10). Show each different note ONCE
  // per client, with the dishes it applies to as small tags.
  const byClient = useMemo(() => clients.map(cl => {
    const m = new Map<string, { comment: string; dishes: Set<string>; days: Set<string> }>();
    for (const n of cl.notes) {
      const k = n.comment.trim().toLowerCase();
      if (!m.has(k)) m.set(k, { comment: n.comment.trim(), dishes: new Set(), days: new Set() });
      const e = m.get(k)!;
      for (const pt of n.pots) e.dishes.add(pt.name);
      if (n.date) e.days.add(n.date);
    }
    return { id: cl.id, name: cl.name, notes: [...m.values()] };
  }), [clients]);

  // Per pot: who needs something different in THIS pot, one line each.
  const byPot = useMemo(() => {
    const m = new Map<string, Map<string, { name: string; text: string; days: Set<string> }>>();
    for (const cl of clients) for (const n of cl.notes) for (const pt of n.pots) {
      if (!m.has(pt.name)) m.set(pt.name, new Map());
      const text = (pt.instruction || n.comment).trim();
      const k = `${cl.id}|${text.toLowerCase()}`;
      const lines = m.get(pt.name)!;
      if (!lines.has(k)) lines.set(k, { name: cl.name, text, days: new Set() });
      if (n.date) lines.get(k)!.days.add(n.date);
    }
    return [...m.entries()].map(([pot, lines]) => ({ pot, lines: [...lines.values()].sort((a, b) => a.name.localeCompare(b.name)) }))
      .sort((a, b) => a.pot.localeCompare(b.pot));
  }, [clients]);

  const [view, setView] = usePref<"client" | "pot">("kitchen.notesView", "client");
  const count = byClient.reduce((n, c) => n + c.notes.length, 0);
  if (count === 0) return null;

  const tab = (on: boolean): React.CSSProperties => ({
    minHeight: 34, padding: "0 12px", borderRadius: 17, fontSize: 13, fontWeight: 700, cursor: "pointer",
    background: on ? "#8a5a00" : "#fff9ec", color: on ? "#fff3dc" : "#5c3d00", border: "1px solid #e8c46a",
  });
  const dayTag = (d: string) => (
    <strong key={d} style={{ marginLeft: 4, padding: "0 6px", borderRadius: 8, background: "#8a5a00", color: "#fff3dc", fontSize: 11 }}>{weekday(d)}</strong>
  );

  return (
    <div style={{ background: "#fff3dc", border: "1.5px solid #f0d9a8", borderRadius: 12, marginBottom: 14 }}>
      <button onClick={() => setOpen(!open)} style={{
        width: "100%", minHeight: 48, display: "flex", alignItems: "center", gap: 8, padding: "0 14px",
        background: "none", border: "none", cursor: "pointer", color: "#5c3d00", fontSize: 15, fontWeight: 700, textAlign: "left",
      }}>
        <span style={{ flex: 1 }}>💬 Client notes · {byClient.length} client{byClient.length === 1 ? "" : "s"} with a special request</span>
        <span style={{ fontSize: 13, fontWeight: 600 }}>{open ? "Hide ▲" : "Show ▼"}</span>
      </button>
      {open && (
        <div style={{ padding: "0 14px 12px" }}>
          <div style={{ display: "flex", gap: 6, marginBottom: 8 }}>
            <button style={tab(view === "client")} onClick={() => setView("client")}>By client</button>
            <button style={tab(view === "pot")} onClick={() => setView("pot")}>By pot</button>
          </div>
          {view === "client" ? (
            <div style={{ display: "flex", flexDirection: "column" }}>
              {byClient.map(cl => (
                <div key={cl.id} style={{ borderTop: "1px solid #f0d9a8", padding: "7px 0", display: "flex", gap: 10, alignItems: "baseline", flexWrap: "wrap" }}>
                  <strong style={{ fontSize: 14.5, color: "#5c3d00", minWidth: 130 }}>{cl.name}</strong>
                  <div style={{ flex: "1 1 260px", display: "flex", flexDirection: "column", gap: 3 }}>
                    {cl.notes.map(n => (
                      <div key={n.comment} style={{ fontSize: 14, color: "#5c3d00" }}>
                        “{n.comment}”{[...n.days].sort().map(dayTag)}
                        <div style={{ fontSize: 11.5, color: "#7a5a20" }}>{[...n.dishes].sort().join(" · ")}</div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gap: 8 }}>
              {byPot.map(p => (
                <div key={p.pot} style={{ background: "#fff9ec", borderRadius: 8, padding: "8px 10px", border: "1px solid #f0d9a8" }}>
                  <div style={{ fontSize: 13.5, fontWeight: 800, color: "#5c3d00", marginBottom: 4 }}>{p.pot}</div>
                  {p.lines.map(l => (
                    <div key={l.name + l.text} style={{ fontSize: 13, color: "#5c3d00", padding: "2px 0" }}>
                      <strong>{l.name}:</strong> {l.text}{[...l.days].sort().map(dayTag)}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}
          <div style={{ fontSize: 11.5, color: C.muted, marginTop: 8 }}>
            Day tags = later days that today&apos;s pots also cover. Each note also shows next to the client when you portion.
          </div>
        </div>
      )}
    </div>
  );
}
