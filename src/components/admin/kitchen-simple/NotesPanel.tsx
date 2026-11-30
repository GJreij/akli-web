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

  const count = clients.reduce((n, c) => n + c.notes.length, 0);
  if (count === 0) return null;

  return (
    <div style={{ background: "#fff3dc", border: "1.5px solid #f0d9a8", borderRadius: 12, marginBottom: 14 }}>
      <button onClick={() => setOpen(!open)} style={{
        width: "100%", minHeight: 48, display: "flex", alignItems: "center", gap: 8, padding: "0 14px",
        background: "none", border: "none", cursor: "pointer", color: "#5c3d00", fontSize: 15, fontWeight: 700, textAlign: "left",
      }}>
        <span style={{ flex: 1 }}>💬 Client notes · {count} from {clients.length} client{clients.length === 1 ? "" : "s"}</span>
        <span style={{ fontSize: 13, fontWeight: 600 }}>{open ? "Hide ▲" : "Show all ▼"}</span>
      </button>
      {open && (
        <div style={{ padding: "0 14px 12px", display: "flex", flexDirection: "column", gap: 12 }}>
          {clients.map(cl => (
            <div key={cl.id} style={{ borderTop: "1px solid #f0d9a8", paddingTop: 10 }}>
              <div style={{ fontSize: 15, fontWeight: 800, color: "#5c3d00", marginBottom: 4 }}>{cl.name}</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {cl.notes.map(n => (
                  <div key={n.key}>
                    <div style={{ fontSize: 14, color: "#5c3d00" }}>
                      {n.date && <strong style={{ marginRight: 6, padding: "1px 7px", borderRadius: 10, background: "#8a5a00", color: "#fff3dc", fontSize: 11.5 }}>
                        {weekday(n.date)}
                      </strong>}
                      <strong>{n.recipe ?? `🥗 Side salad (${n.pots.map(p => p.name).join(", ")})`}: </strong>“{n.comment}”
                    </div>
                    <div style={{ fontSize: 12.5, color: "#7a5a20", marginTop: 2 }}>
                      {n.pots.map((p, i) => (
                        <span key={i}>
                          {i > 0 && " · "}
                          {p.name}
                          {p.servings != null && p.servings > 0 && ` (${fmt(p.servings)} serv.)`}
                          {p.instruction && p.instruction !== n.comment && <em>: {p.instruction}</em>}
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
          <div style={{ fontSize: 11.5, color: C.muted }}>
            Day tags are later days that today's pots also cover. Each note also shows on its pot in Today.
          </div>
        </div>
      )}
    </div>
  );
}
