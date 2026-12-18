"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { track } from "@/lib/analytics";

// The customer's notification switches (table notification_preference, one row per
// customer, own row only). No row yet = the defaults below; the row is created the
// first time a switch is changed. The sender (edge function "notify") reads the same
// table, so a switch takes effect for the very next notification.

const C = {
  tealDark: "#437b7b",
  muted:    "#5c5c5c",
  light:    "#9a9a9a",
  border:   "#e0dbd5",
  error:    "#c0392b",
};

type Key = "orders" | "reminders" | "menu" | "food_log";
const DEFAULTS: Record<Key, boolean> = { orders: true, reminders: true, menu: false, food_log: true };

const ROWS: { key: Key; label: string; hint: string }[] = [
  { key: "orders",    label: "Orders and delivery",  hint: "Order confirmations, payments, and your delivery-day reminder" },
  { key: "reminders", label: "Ordering reminders",   hint: "When your plan is about to end, or an order is left unfinished" },
  { key: "menu",      label: "New menu",             hint: "Once a month, when the new menu is out" },
  { key: "food_log",  label: "Food diary nudges",    hint: "Now and then, a reminder to log what you ate" },
];

export default function ProfileNotifications({ userId }: { userId: string }) {
  const [prefs, setPrefs] = useState<Record<Key, boolean>>(DEFAULTS);
  const [loaded, setLoaded] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data } = await (createClient().from("notification_preference") as any)
        .select("orders, reminders, menu, food_log").eq("user_id", userId).maybeSingle();
      if (!alive) return;
      if (data) setPrefs({ orders: data.orders, reminders: data.reminders, menu: data.menu, food_log: data.food_log });
      setLoaded(true);
    })();
    return () => { alive = false; };
  }, [userId]);

  async function toggle(key: Key) {
    const next = { ...prefs, [key]: !prefs[key] };
    setPrefs(next);
    setErr(null);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { error } = await (createClient().from("notification_preference") as any)
      .upsert({ user_id: userId, ...next, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
    if (error) {
      setPrefs(prefs);
      setErr("Could not save. Please try again.");
      return;
    }
    track("notification_pref_changed", { group: key, on: next[key] }, "notification");
  }

  return (
    <div style={{ opacity: loaded ? 1 : 0.5, transition: "opacity 0.2s" }}>
      {ROWS.map((r, i) => {
        const on = prefs[r.key];
        return (
          <div key={r.key} style={{ display: "flex", alignItems: "center", gap: 12, padding: "11px 0", borderTop: i ? `1px solid ${C.border}` : "none" }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <p style={{ margin: "0 0 2px", fontSize: 13.5, fontWeight: 600, color: "#1a1a1a" }}>{r.label}</p>
              <p style={{ margin: 0, fontSize: 11.5, color: C.light }}>{r.hint}</p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={on}
              aria-label={r.label}
              disabled={!loaded}
              onClick={() => toggle(r.key)}
              style={{
                flexShrink: 0, width: 44, height: 26, borderRadius: 13, border: "none", padding: 3,
                background: on ? C.tealDark : C.border, cursor: "pointer", transition: "background 0.2s",
                display: "flex", justifyContent: on ? "flex-end" : "flex-start",
              }}
            >
              <span style={{ width: 20, height: 20, borderRadius: "50%", background: "#fff", boxShadow: "0 1px 3px rgba(0,0,0,0.25)" }} />
            </button>
          </div>
        );
      })}
      {err && <p style={{ fontSize: 11.5, color: C.error, margin: "6px 0 0" }}>{err}</p>}
      <p style={{ fontSize: 11.5, color: C.muted, margin: "8px 0 0" }}>
        Reminders never arrive between 9 PM and 8 AM, and never more than two a day.
      </p>
    </div>
  );
}
