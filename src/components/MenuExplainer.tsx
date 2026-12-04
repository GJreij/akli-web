"use client";

import { useEffect, useState } from "react";
import { COLORS } from "@/lib/theme";

const C = { primary: COLORS.primary, tealDark: COLORS.tealDark, white: COLORS.white, border: COLORS.border, muted: COLORS.textMuted };

const KEY = "akli.menuExplainer.closed";

/**
 * "How the menu works" — clients were confused by dishes that are only
 * cooked on some days. Open by default until the client closes it once;
 * after that it stays a one-line link they can reopen.
 */
export default function MenuExplainer() {
  const [open, setOpen] = useState(false);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    try { setOpen(localStorage.getItem(KEY) !== "1"); } catch { setOpen(true); }
    setReady(true);
  }, []);
  function close() {
    setOpen(false);
    try { localStorage.setItem(KEY, "1"); } catch { /* ignore */ }
  }
  if (!ready) return null;

  if (!open) {
    return (
      <button onClick={() => setOpen(true)} style={{
        background: "none", border: "none", padding: 0, margin: "0 0 14px", color: C.tealDark,
        fontSize: 13, fontWeight: 600, textDecoration: "underline", cursor: "pointer",
      }}>
        How does the menu work?
      </button>
    );
  }

  const points: [string, string, string][] = [
    ["🗓️", "Every day or some days", "Some dishes are cooked every day of the week. Others are cooked only on certain days, so they have a tag like “Thu & Fri only”. Cooking them in bigger batches keeps them fresher."],
    ["✨", "Your plan picks for you", "When you order, we build each day from the dishes cooked on that day, matched to your goals and tastes. You don't have to choose anything."],
    ["🔁", "Want something else?", "Tap Swap on any meal. You'll see every dish cooked that day. Greyed-out dishes are cooked on other days. Pick one of those days to get them."],
    ["👨‍🍳", "Chef's pick", "The dish most people chose for that day. A safe bet if you can't decide."],
    ["📅", "New menu every week", "Dishes rotate from week to week, so tap through the days above to see what's coming."],
  ];

  return (
    <div style={{ background: C.white, border: `1px solid ${C.border}`, borderRadius: 14, padding: "14px 16px", marginBottom: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 10 }}>
        <h3 style={{ margin: 0, fontFamily: "'Playfair Display', serif", fontSize: 18, fontWeight: 500, color: C.primary }}>How the menu works</h3>
        <button onClick={close} style={{ background: "none", border: "none", color: C.muted, fontSize: 13, cursor: "pointer" }}>Got it</button>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        {points.map(([icon, title, text]) => (
          <div key={title} style={{ display: "flex", gap: 10 }}>
            <span style={{ fontSize: 18, lineHeight: "22px" }}>{icon}</span>
            <div>
              <div style={{ fontSize: 14, fontWeight: 700, color: C.primary }}>{title}</div>
              <div style={{ fontSize: 13, color: C.muted, lineHeight: 1.45 }}>{text}</div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
