// Server-side only (reads the service key): sends a customer notification through
// the "notify" edge function, which applies every rule (test-users switch, the
// customer's own switches, quiet hours, daily limit, once only, tap tracking).
// Never throws: a notification problem must never make the action that caused it
// (an order, an admin approval) look like it failed.

export type NotifyGroup = "orders" | "reminders" | "menu" | "food_log";

export async function notifyCustomer(n: {
  userIds: string[];
  kind: string;
  ref: string | number;
  group: NotifyGroup;
  title: string;
  body: string;
  path: string;
}): Promise<void> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key || n.userIds.length === 0) return;
  try {
    const res = await fetch(`${url}/functions/v1/notify`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "send",
        user_ids: n.userIds,
        kind: n.kind,
        ref: String(n.ref),
        group: n.group,
        title: n.title,
        body: n.body,
        path: n.path,
      }),
    });
    if (!res.ok) console.error("[notify]", n.kind, res.status, await res.text().catch(() => ""));
  } catch (e) {
    console.error("[notify]", n.kind, e);
  }
}

// "Thu 18 Dec"
export function shortDay(iso: string) {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", {
    weekday: "short", day: "numeric", month: "short", timeZone: "UTC",
  });
}
