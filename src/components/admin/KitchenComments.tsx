"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { C, Section, inputStyle, StatusPill } from "@/components/admin/ui";

export interface CommentRow {
  id: number;
  userId: string;
  clientName: string;
  recipeId: number;
  recipeName: string;
  comment: string;
  dontInclude: boolean;
  like: boolean;
  dislike: boolean;
  updatedAt: string | null;
  /** Upcoming non-cancelled order days that include this recipe for this client. */
  dates: { date: string; meals: string[] }[];
}

type View = "day" | "upcoming" | "all";

function addDays(iso: string, n: number) {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function dayLabel(iso: string, today: string) {
  if (iso === today) return "Today";
  if (iso === addDays(today, 1)) return "Tomorrow";
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
}

const tabStyle = (active: boolean): React.CSSProperties => ({
  background: active ? C.primary : C.white,
  color: active ? C.white : C.primary,
  border: `1px solid ${active ? C.primary : C.border}`,
  borderRadius: 20, padding: "6px 14px", fontSize: 12.5, fontWeight: 600, cursor: "pointer",
});

const chipStyle = (active: boolean, empty: boolean): React.CSSProperties => ({
  background: active ? C.teal : C.white,
  color: active ? C.white : empty ? C.light : C.primary,
  border: `1px solid ${active ? C.teal : C.border}`,
  borderRadius: 8, padding: "5px 10px", fontSize: 12, fontWeight: 600, cursor: "pointer", whiteSpace: "nowrap",
});

export default function KitchenComments({ rows, today, windowDays }: { rows: CommentRow[]; today: string; windowDays: number }) {
  const days = useMemo(() => Array.from({ length: windowDays }, (_, i) => addDays(today, i)), [today, windowDays]);

  const countByDay = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of rows) for (const d of r.dates) m.set(d.date, (m.get(d.date) ?? 0) + 1);
    return m;
  }, [rows]);

  const [view, setView] = useState<View>("day");
  // Open on today, or on the next meal day that has commented dishes when
  // today has none (e.g. no deliveries today), so the page never opens empty.
  const [day, setDay] = useState(() => days.find(d => (countByDay.get(d) ?? 0) > 0) ?? today);
  const [q, setQ] = useState("");

  const needle = q.trim().toLowerCase();
  const visible = useMemo(() => {
    let list = rows;
    if (view === "day") list = list.filter(r => r.dates.some(d => d.date === day));
    else if (view === "upcoming") list = list.filter(r => r.dates.length > 0);
    if (needle) {
      list = list.filter(r =>
        r.clientName.toLowerCase().includes(needle) ||
        r.recipeName.toLowerCase().includes(needle) ||
        r.comment.toLowerCase().includes(needle));
    }
    return list;
  }, [rows, view, day, needle]);

  // Group by client so the cook reads one person's notes together.
  const groups = useMemo(() => {
    const m = new Map<string, { name: string; userId: string; items: CommentRow[] }>();
    for (const r of visible) {
      if (!m.has(r.userId)) m.set(r.userId, { name: r.clientName, userId: r.userId, items: [] });
      m.get(r.userId)!.items.push(r);
    }
    const list = [...m.values()];
    for (const g of list) g.items.sort((a, b) => a.recipeName.localeCompare(b.recipeName));
    return list.sort((a, b) => a.name.localeCompare(b.name));
  }, [visible]);

  const upcomingCount = rows.filter(r => r.dates.length > 0).length;

  return (
    <div>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 12 }}>
        <button style={tabStyle(view === "day")} onClick={() => setView("day")}>By day</button>
        <button style={tabStyle(view === "upcoming")} onClick={() => setView("upcoming")}>
          Next {windowDays} days ({upcomingCount})
        </button>
        <button style={tabStyle(view === "all")} onClick={() => setView("all")}>All comments ({rows.length})</button>
      </div>

      {view === "day" && (
        <div style={{ display: "flex", gap: 6, overflowX: "auto", paddingBottom: 6, marginBottom: 10 }}>
          {days.map(d => {
            const n = countByDay.get(d) ?? 0;
            return (
              <button key={d} style={chipStyle(d === day, n === 0)} onClick={() => setDay(d)}>
                {dayLabel(d, today)} · {n}
              </button>
            );
          })}
        </div>
      )}

      <input
        type="search" value={q} onChange={e => setQ(e.target.value)}
        placeholder="Search client, dish or comment"
        style={{ ...inputStyle, marginBottom: 14 }}
      />

      <p style={{ margin: "0 0 12px", fontSize: 12, color: C.muted }}>
        {view === "day" && <>Comments for dishes these clients have on <b>{dayLabel(day, today).toLowerCase()}</b>&apos;s meals (by meal date, cancelled days left out). </>}
        {view === "upcoming" && <>Comments for dishes on an order in the next {windowDays} days. </>}
        {view === "all" && <>Every kitchen comment saved on a client&apos;s dish, whether or not it&apos;s ordered. </>}
        {visible.length} comment{visible.length === 1 ? "" : "s"}, {groups.length} client{groups.length === 1 ? "" : "s"}.
      </p>

      {groups.length === 0 ? (
        <Section>
          <p style={{ margin: 0, fontSize: 13, color: C.light }}>
            {needle ? "Nothing matches that search." : view === "day" ? "No commented dishes on this day." : "No comments here."}
          </p>
        </Section>
      ) : groups.map(g => (
        <Section
          key={g.userId}
          title={g.name}
          right={<Link href={`/admin/users/${g.userId}`} style={{ fontSize: 12, color: C.tealDark }}>Open client</Link>}
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {g.items.map(r => {
              const onDay = r.dates.find(d => d.date === day);
              return (
                <div key={r.id} style={{ borderTop: `1px solid ${C.offWhite}`, paddingTop: 10 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    <span style={{ fontSize: 13, fontWeight: 600, color: C.primary }}>{r.recipeName}</span>
                    {view === "day" && onDay && onDay.meals.map(m => (
                      <StatusPill key={m} label={m} bg={C.offWhite} color={C.muted} />
                    ))}
                    {r.dontInclude && <StatusPill label="don't include" bg="#fbe9e7" color={C.error} />}
                    {r.dislike && <StatusPill label="dislike" bg="#fff4e0" color={C.warn} />}
                    {r.like && <StatusPill label="like" bg="#e6f2f2" color={C.tealDark} />}
                  </div>
                  <div style={{ fontSize: 14, color: C.primary, margin: "4px 0 2px", whiteSpace: "pre-wrap" }}>
                    “{r.comment}”
                  </div>
                  <div style={{ fontSize: 11.5, color: C.light }}>
                    {r.dates.length > 0
                      ? <>On order: {r.dates.map(d => dayLabel(d.date, today)).join(", ")}</>
                      : <>Not on any order in the next {windowDays} days</>}
                  </div>
                </div>
              );
            })}
          </div>
        </Section>
      ))}
    </div>
  );
}
