// Akli notifications: one place for every rule, used by all customer notifications.
//
// POST (service key or cron token), JSON body:
//   { mode: "send", user_ids, kind, ref, group, title, body, path, email_fallback? }
//       one notification to some customers, through all the rules below.
//   { mode: "run", hour?, date?, dry_run?, everyone? }
//       the hourly job: works out which reminders are due at this Beirut hour and sends them.
//       dry_run: send nothing, only report who would get what. everyone (dry run only):
//       ignore the test-users switch, to preview real volumes.
//   { mode: "test", kinds? }
//       sends the sample of each notification to the test users right now, skipping the
//       time/condition/limit rules (but still logged and tap-tracked), to check wording.
//
// Rules, in order: test-users switch (notification_setting) -> the customer's switch for the
// group (notification_preference; no row = defaults) -> quiet hours 21:00-08:00 Beirut (skipped,
// not delayed; answers to the customer's own action are exempt) -> at most 2 a day of the
// reminders/menu/food_log groups (orders never count) -> food diary at most once a week ->
// once only per (customer, kind, ref) via push_notification_log -> push, or email for the
// delivery-day reminder when the customer has no app.
// The screen a notification opens gets ?push=<log id>&k=<kind>, which the app logs as
// "push_opened" (who tapped which notification).
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY_MEALPLAN") ?? "";
const db = createClient(SUPABASE_URL, SERVICE_KEY);

// The old delivery-reminder function still sends the 3 PM reminder to customers. At go-live
// it is retired and this flag turns on, so the reminder goes through these rules instead.
const DELIVERY_REMINDER_HERE = false;

type Group = "orders" | "reminders" | "menu" | "food_log";
const CAPPED: Group[] = ["reminders", "menu", "food_log"];
const DAILY_CAP = 2;
// Answers to something the customer just did: sent even in quiet hours.
const QUIET_EXEMPT_KINDS = new Set(["order_placed", "payment_received", "wallet_updated", "topup_confirmed", "topup_rejected"]);
const DEFAULT_PREFS: Record<Group, boolean> = { orders: true, reminders: true, menu: false, food_log: true };

type Note = {
  userId: string; kind: string; ref: string; group: Group;
  title: string; body: string; path: string; emailFallback?: boolean;
};
type Ctx = { dryRun: boolean; everyone: boolean; test: boolean; testOnly: boolean; testUsers: Set<string> };

// ---------- time (Beirut) ----------
function beirut(d = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Beirut", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hour12: false }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return { date: `${get("year")}-${get("month")}-${get("day")}`, hour: Number(get("hour")) % 24 };
}
function addDays(iso: string, n: number) {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const weekday = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" });
const shortDay = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const monthName = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { month: "long", timeZone: "UTC" });
const dow = (iso: string) => new Date(`${iso}T12:00:00Z`).getUTCDay(); // 0 = Sunday

// ---------- auth ----------
async function authorised(req: Request) {
  const token = req.headers.get("x-cron-token");
  if (token) {
    const { data } = await db.rpc("check_daily_confirm_token", { t: token });
    if (data) return true;
  }
  const key = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!key) return false;
  if (key === SERVICE_KEY) return true;
  try {
    const probe = createClient(SUPABASE_URL, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const { error } = await probe.auth.admin.listUsers({ page: 1, perPage: 1 });
    return !error;
  } catch { return false; }
}

// ---------- the rules ----------
async function prefsFor(userIds: string[]) {
  const out = new Map<string, Record<Group, boolean>>();
  for (let i = 0; i < userIds.length; i += 200) {
    const { data } = await db.from("notification_preference").select("user_id, orders, reminders, menu, food_log").in("user_id", userIds.slice(i, i + 200));
    for (const r of data ?? []) out.set(r.user_id, { orders: r.orders, reminders: r.reminders, menu: r.menu, food_log: r.food_log });
  }
  return out;
}

async function deliver(n: Note, ctx: Ctx, prefs: Map<string, Record<Group, boolean>>): Promise<string> {
  const isTestUser = ctx.testUsers.has(n.userId);
  if (ctx.testOnly && !isTestUser && !(ctx.dryRun && ctx.everyone)) return "not_test_user";
  if (!(prefs.get(n.userId) ?? DEFAULT_PREFS)[n.group]) return "switched_off";

  if (!ctx.test) {
    const h = beirut().hour;
    if ((h >= 21 || h < 8) && !QUIET_EXEMPT_KINDS.has(n.kind)) return "quiet_hours";

    const dayAgo = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    if (CAPPED.includes(n.group)) {
      const { count } = await db.from("push_notification_log").select("id", { count: "exact", head: true })
        .eq("user_id", n.userId).in("grp", CAPPED).gte("created_at", dayAgo);
      if ((count ?? 0) >= DAILY_CAP) return "daily_limit";
    }
    if (n.group === "food_log") {
      const weekAgo = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
      const { count } = await db.from("push_notification_log").select("id", { count: "exact", head: true })
        .eq("user_id", n.userId).eq("grp", "food_log").gte("created_at", weekAgo);
      if ((count ?? 0) > 0) return "food_log_this_week";
    }
    const { count: already } = await db.from("push_notification_log").select("id", { count: "exact", head: true })
      .eq("user_id", n.userId).eq("kind", n.kind).eq("ref", n.ref);
    if ((already ?? 0) > 0) return "already_sent";
  }

  const { data: tokens } = await db.from("device_token").select("id").eq("user_id", n.userId).limit(1);
  const hasApp = !!tokens?.length;
  if (!hasApp && !n.emailFallback) return "no_app";
  if (ctx.dryRun) return hasApp ? "would_push" : "would_email";

  if (!hasApp) return await sendEmail(n);

  // Claim first: if two runs overlap, only one sends.
  const { data: claimed, error } = await db.from("push_notification_log")
    .upsert({ user_id: n.userId, kind: n.kind, ref: n.ref, grp: n.group }, { onConflict: "user_id,kind,ref", ignoreDuplicates: true })
    .select("id");
  if (error) return `error: ${error.message}`;
  if (!claimed?.length) return "already_sent";
  const logId = claimed[0].id;

  const sep = n.path.includes("?") ? "&" : "?";
  const path = `${n.path}${sep}push=${logId}&k=${encodeURIComponent(n.kind)}`;
  const res = await fetch(`${SUPABASE_URL}/functions/v1/send-push`, {
    method: "POST",
    headers: { Authorization: `Bearer ${SERVICE_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ user_ids: [n.userId], title: n.title, body: n.body, path }),
  });
  const out = res.ok ? await res.json().catch(() => null) : null;
  if (out && out.sent > 0) return "sent";
  // Nothing went out: release the claim so a later run can try again.
  await db.from("push_notification_log").delete().eq("id", logId);
  return "failed";
}

async function sendEmail(n: Note): Promise<string> {
  if (!RESEND_API_KEY) return "no_email_key";
  const { data: u } = await db.from("user").select("name, email").eq("id", n.userId).maybeSingle();
  if (!u?.email) return "no_email";
  const html = `
  <div style="background:#eee9e6;padding:32px 16px;font-family:Arial,Helvetica,sans-serif;">
    <div style="max-width:520px;margin:0 auto;background:#fff;border-radius:12px;overflow:hidden;border:1px solid #e0dbd5;">
      <div style="background:#063330;padding:24px;text-align:center;color:#fff;font-size:22px;font-weight:700;">AKLI</div>
      <div style="padding:24px;">
        <h2 style="margin:0 0 8px;color:#1a1a1a;font-size:20px;">${n.title}</h2>
        <p style="margin:0 0 20px;color:#5c5c5c;font-size:14px;">Hi ${u.name || "there"}, ${n.body.charAt(0).toLowerCase()}${n.body.slice(1)}</p>
        <a href="https://app.akli-lb.org${n.path}" style="display:inline-block;background:#063330;color:#fff;text-decoration:none;font-size:14px;font-weight:600;padding:12px 24px;border-radius:8px;">Open Akli</a>
      </div>
    </div>
  </div>`;
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${RESEND_API_KEY}`, "Idempotency-Key": `notify-${n.kind}-${n.ref}-${n.userId}` },
    body: JSON.stringify({ from: "Akli <noreply@akli-lb.org>", to: [u.email], subject: n.title, html, tags: [{ name: "type", value: n.kind }] }),
  });
  return res.ok ? "emailed" : `email_failed ${res.status}`;
}

// ---------- who is due (the hourly job) ----------
// Only customers with the app are looked at (push), except the delivery-day reminder.
async function appUsers(): Promise<string[]> {
  const { data } = await db.from("device_token").select("user_id").limit(5000);
  return [...new Set((data ?? []).map((r) => r.user_id as string))];
}

// Non-cancelled meal days of these customers between two dates: [{user_id, date, id}]
async function mealDays(userIds: string[], from: string, to: string) {
  const out: { user_id: string; date: string; id: number }[] = [];
  for (let i = 0; i < userIds.length; i += 100) {
    for (let page = 0; ; page++) {
      const { data, error } = await db.from("meal_plan_day")
        .select("id, date, status, meal_plan!inner(user_id)")
        .gte("date", from).lte("date", to).neq("status", "cancelled")
        .in("meal_plan.user_id", userIds.slice(i, i + 100))
        .order("id").range(page * 1000, page * 1000 + 999);
      if (error) throw new Error(error.message);
      for (const r of data ?? []) {
        const mp = Array.isArray(r.meal_plan) ? r.meal_plan[0] : r.meal_plan;
        out.push({ user_id: mp.user_id, date: r.date, id: r.id });
      }
      if (!data || data.length < 1000) break;
    }
  }
  return out;
}

async function due(hour: number, today: string, users: string[]): Promise<Note[]> {
  const notes: Note[] = [];
  if (!users.length) return notes;
  const tomorrow = addDays(today, 1);

  if (hour === 10 && [2, 5].includes(dow(today))) {
    // #13 Morning after a day with only Akli meals logged (Tuesdays and Fridays).
    const y = addDays(today, -1);
    const { data } = await db.from("food_log_entry").select("user_id, entry_source").eq("log_date", y).in("user_id", users).limit(5000);
    const auto = new Set<string>(), manual = new Set<string>();
    for (const r of data ?? []) (r.entry_source === "order_auto" ? auto : manual).add(r.user_id);
    for (const u of auto) if (!manual.has(u)) notes.push({ userId: u, kind: "food_morning_after", ref: y, group: "food_log",
      title: "Anything on the side yesterday?", body: "A snack, a coffee, a bite out? Add it in seconds.", path: "/log-food" });
  }

  if (hour === 12) {
    const days = await mealDays(users, addDays(today, -60), addDays(today, 60));

    // #6 Last booked day is tomorrow.
    const last = new Map<string, string>();
    for (const d of days) if (d.date >= tomorrow && (!last.has(d.user_id) || d.date > last.get(d.user_id)!)) last.set(d.user_id, d.date);
    for (const [u, d] of last) if (d === tomorrow) notes.push({ userId: u, kind: "plan_ends", ref: tomorrow, group: "reminders",
      title: "Your plan ends tomorrow", body: "Book your next days so your meals keep coming.", path: "/order/new" });

    // #8 Started an order 4 to 24 hours ago and didn't confirm it.
    const from = new Date(Date.now() - 24 * 3600 * 1000).toISOString(), to = new Date(Date.now() - 4 * 3600 * 1000).toISOString();
    const { data: steps } = await db.from("analytics_event").select("user_id, created_at, metadata")
      .eq("event_name", "order_step").in("user_id", users).gte("created_at", from).lte("created_at", to).limit(5000);
    const started = new Map<string, string>();
    for (const s of steps ?? []) {
      const step = (s.metadata as { step?: string } | null)?.step;
      if (step === "review" || step === "checkout") if (!started.has(s.user_id) || s.created_at < started.get(s.user_id)!) started.set(s.user_id, s.created_at);
    }
    if (started.size) {
      const { data: plans } = await db.from("meal_plan").select("user_id, created_at").in("user_id", [...started.keys()]).gte("created_at", from);
      for (const p of plans ?? []) if (p.created_at >= started.get(p.user_id)!) started.delete(p.user_id);
      for (const [u, at] of started) notes.push({ userId: u, kind: "order_unfinished", ref: beirut(new Date(at)).date, group: "reminders",
        title: "Your order is waiting", body: "Pick up where you left off.", path: "/order/new" });
    }

    // #9 Kitchen closed in 2 to 4 days (a run of closed days is one notification).
    const { data: closures } = await db.from("kitchen_closure").select("closure_date").gte("closure_date", addDays(today, 2)).lte("closure_date", addDays(today, 10)).order("closure_date");
    const closed = [...new Set((closures ?? []).map((c) => c.closure_date as string))].sort();
    const runs: string[][] = [];
    for (const d of closed) { const r = runs[runs.length - 1]; if (r && addDays(r[r.length - 1], 1) === d) r.push(d); else runs.push([d]); }
    const recent = new Set(days.filter((d) => d.date >= addDays(today, -60)).map((d) => d.user_id));
    for (const r of runs) {
      if (r[0] > addDays(today, 4)) continue;
      const title = r.length === 1 ? `Kitchen closed on ${weekday(r[0])}` : `Kitchen closed ${shortDay(r[0])} to ${shortDay(r[r.length - 1])}`;
      const body = r.length === 1 ? "No deliveries that day. Plan around it." : "No deliveries on those days. Plan around it.";
      for (const u of recent) notes.push({ userId: u, kind: "kitchen_closed", ref: r[0], group: "reminders", title, body, path: "/order/new" });
    }

    // #10 A new month's menu: once, when its first week starts within 7 days.
    const { data: menus } = await db.from("weekly_menu").select("id, week_start_date").eq("tenant_id", 1).gte("week_start_date", addDays(today, -40)).lte("week_start_date", addDays(today, 40));
    const byMonth = new Map<string, { first: string; ids: number[] }>();
    for (const m of menus ?? []) {
      const k = (m.week_start_date as string).slice(0, 7);
      const cur = byMonth.get(k) ?? { first: m.week_start_date, ids: [] };
      if (m.week_start_date < cur.first) cur.first = m.week_start_date;
      cur.ids.push(m.id); byMonth.set(k, cur);
    }
    for (const [month, info] of byMonth) {
      if (info.first < today || info.first > addDays(today, 7)) continue;
      const { data: recs } = await db.from("weekly_menu_recipe").select("recipe_id").in("weekly_menu_id", info.ids).limit(5000);
      const onMenu = new Set((recs ?? []).map((r) => r.recipe_id as number));
      const { data: likes } = await db.from("user_recipe_preferences").select("user_id, recipe_id").eq("like", true).in("user_id", users).limit(10000);
      const likedOnMenu = new Map<string, number>();
      for (const l of likes ?? []) if (onMenu.has(l.recipe_id) && !likedOnMenu.has(l.user_id)) likedOnMenu.set(l.user_id, l.recipe_id);
      const names = new Map<number, string>();
      if (likedOnMenu.size) {
        const { data: rs } = await db.from("recipe").select("id, name").in("id", [...new Set(likedOnMenu.values())]);
        for (const r of rs ?? []) names.set(r.id, r.name);
      }
      for (const u of users) {
        const dish = likedOnMenu.has(u) ? names.get(likedOnMenu.get(u)!) : undefined;
        notes.push({ userId: u, kind: "menu_month", ref: month, group: "menu",
          title: `The ${monthName(info.first)} menu is out`,
          body: dish ? `New dishes to try, and your ${dish} is back.` : "New dishes to try this month.", path: "/menu" });
      }
    }

    // #14 Signed up 3 to 4 days ago and never ordered.
    const { data: fresh } = await db.from("user").select("id, role").in("id", users)
      .gte("created_at", new Date(Date.now() - 4 * 24 * 3600 * 1000).toISOString())
      .lte("created_at", new Date(Date.now() - 3 * 24 * 3600 * 1000).toISOString());
    const freshIds = (fresh ?? []).filter((u) => u.role !== "admin").map((u) => u.id as string);
    if (freshIds.length) {
      const { data: anyPlan } = await db.from("meal_plan").select("user_id").in("user_id", freshIds);
      const ordered = new Set((anyPlan ?? []).map((p) => p.user_id));
      for (const u of freshIds) if (!ordered.has(u)) notes.push({ userId: u, kind: "signup_no_order", ref: "signup", group: "reminders",
        title: "Your plan is ready", body: "Pick your days and we'll cook to your targets.", path: "/order/new" });
    }
  }

  if (hour === 13 && dow(today) === 3) {
    // #12 Customers of the last 30 days who haven't added anything themselves in 10 days (Wednesdays).
    const days = await mealDays(users, addDays(today, -30), today);
    const recent = [...new Set(days.map((d) => d.user_id))];
    if (recent.length) {
      const { data: manual } = await db.from("food_log_entry").select("user_id").in("user_id", recent).neq("entry_source", "order_auto").gte("log_date", addDays(today, -10)).limit(5000);
      const active = new Set((manual ?? []).map((m) => m.user_id));
      for (const u of recent) if (!active.has(u)) notes.push({ userId: u, kind: "food_idle", ref: today, group: "food_log",
        title: "Had something good today?", body: "Describe it in a few words and we'll do the counting.", path: "/log-food" });
    }
  }

  if (hour === 15 && DELIVERY_REMINDER_HERE) {
    // #3 Delivery day (email when the customer has no app).
    const { data: rows } = await db.from("deliveries").select("user_id, delivery_slots(start_time, end_time)").eq("delivery_date", today).eq("status", "pending");
    const seen = new Set<string>();
    for (const r of rows ?? []) {
      if (!r.user_id || seen.has(r.user_id)) continue;
      seen.add(r.user_id);
      const s = Array.isArray(r.delivery_slots) ? r.delivery_slots[0] : r.delivery_slots;
      const when = s ? `Between ${slotText(s.start_time, s.end_time)}. ` : "";
      notes.push({ userId: r.user_id, kind: "delivery_reminder", ref: today, group: "orders", emailFallback: true,
        title: "Your meals arrive today", body: `${when}Tap to see your order.`, path: "/orders" });
    }
  }

  if (hour === 18) {
    // #7 Last chance to order for the day after tomorrow, for customers who usually order that weekday.
    const target = addDays(today, 2);
    const { data: closedT } = await db.from("kitchen_closure").select("id").eq("closure_date", target).limit(1);
    const { data: menuT } = await db.from("weekly_menu").select("id").eq("tenant_id", 1).lte("week_start_date", target).gte("week_end_date", target).limit(1);
    if (!closedT?.length && menuT?.length) {
      const days = await mealDays(users, addDays(today, -56), target);
      const booked = new Set(days.filter((d) => d.date === target).map((d) => d.user_id));
      const sameDay = new Map<string, number>();
      for (const d of days) if (d.date < today && dow(d.date) === dow(target)) sameDay.set(d.user_id, (sameDay.get(d.user_id) ?? 0) + 1);
      for (const [u, n] of sameDay) if (n >= 2 && !booked.has(u)) notes.push({ userId: u, kind: "order_deadline", ref: target, group: "reminders",
        title: `Still time to order for ${weekday(target)}`, body: "Order by tonight to get it delivered.", path: "/order/new" });
    }
  }

  if (hour === 20) {
    // #11 Had an Akli lunch today but nothing logged for dinner.
    const days = await mealDays(users, today, today);
    if (days.length) {
      const { data: recs } = await db.from("meal_plan_day_recipe").select("meal_plan_day_id, meal_type").in("meal_plan_day_id", days.map((d) => d.id));
      const types = new Map<number, Set<string>>();
      for (const r of recs ?? []) { const s = types.get(r.meal_plan_day_id) ?? new Set(); s.add(r.meal_type); types.set(r.meal_plan_day_id, s); }
      const lunchOnly = days.filter((d) => types.get(d.id)?.has("lunch") && !types.get(d.id)?.has("dinner")).map((d) => d.user_id);
      if (lunchOnly.length) {
        const { data: logged } = await db.from("food_log_entry").select("user_id").eq("log_date", today).eq("meal_type", "dinner").in("user_id", lunchOnly);
        const hasDinner = new Set((logged ?? []).map((l) => l.user_id));
        for (const u of new Set(lunchOnly)) if (!hasDinner.has(u)) notes.push({ userId: u, kind: "food_dinner", ref: today, group: "food_log",
          title: "Psst… what was dinner?", body: "Just tell us in your own words and we'll work out the rest.", path: "/log-food" });
      }
    }
  }
  return notes;
}

function clock12(t: string) { const [h, m] = t.split(":").map(Number); const h12 = h % 12 === 0 ? 12 : h % 12; return m ? `${h12}:${String(m).padStart(2, "0")}` : String(h12); }
function pm(t: string) { return Number(t.split(":")[0]) >= 12 ? "pm" : "am"; }
function slotText(a: string, b: string) { return pm(a) === pm(b) ? `${clock12(a)} and ${clock12(b)} ${pm(b)}` : `${clock12(a)} ${pm(a)} and ${clock12(b)} ${pm(b)}`; }

// Samples for mode "test" (what the customer would read).
function samples(userId: string, stamp: string): Note[] {
  const n = (kind: string, group: Group, title: string, body: string, path: string): Note => ({ userId, kind, ref: `test-${stamp}`, group, title, body, path });
  return [
    n("order_placed", "orders", "You're all set", "Your meals for Thu 18 Dec are booked. We'll remind you on delivery day.", "/orders"),
    n("payment_received", "orders", "Payment received", "Thanks! Your payment for your order starting Thu 18 Dec is confirmed.", "/orders"),
    n("wallet_updated", "orders", "Credit added to your wallet", "Your cancelled day was credited to your Akli wallet.", "/profile"),
    n("topup_confirmed", "orders", "Top-up confirmed", "Your wallet is ready to use.", "/profile"),
    n("topup_rejected", "orders", "About your top-up", "We couldn't confirm it. Message us on WhatsApp and we'll sort it out.", "/profile"),
    n("delivery_reminder", "orders", "Your meals arrive today", "Between 6 and 9 pm. Tap to see your order.", "/orders"),
    n("plan_ends", "reminders", "Your plan ends tomorrow", "Book your next days so your meals keep coming.", "/order/new"),
    n("order_deadline", "reminders", "Still time to order for Thursday", "Order by tonight to get it delivered.", "/order/new"),
    n("order_unfinished", "reminders", "Your order is waiting", "Pick up where you left off.", "/order/new"),
    n("kitchen_closed", "reminders", "Kitchen closed on Friday", "No deliveries that day. Plan around it.", "/order/new"),
    n("menu_month", "menu", "The January menu is out", "New dishes to try, and your Chicken Pesto Pasta is back.", "/menu"),
    n("food_dinner", "food_log", "Psst… what was dinner?", "Just tell us in your own words and we'll work out the rest.", "/log-food"),
    n("food_idle", "food_log", "Had something good today?", "Describe it in a few words and we'll do the counting.", "/log-food"),
    n("food_morning_after", "food_log", "Anything on the side yesterday?", "A snack, a coffee, a bite out? Add it in seconds.", "/log-food"),
    n("signup_no_order", "reminders", "Your plan is ready", "Pick your days and we'll cook to your targets.", "/order/new"),
  ];
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body, null, 1), { status, headers: { "Content-Type": "application/json" } });
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  if (!(await authorised(req))) return json({ error: "Not allowed" }, 403);
  const input = await req.json().catch(() => ({}));

  const { data: setting } = await db.from("notification_setting").select("test_only, test_user_ids").eq("id", 1).maybeSingle();
  const ctx: Ctx = {
    dryRun: !!input.dry_run, everyone: !!input.everyone, test: input.mode === "test",
    testOnly: setting?.test_only ?? true, testUsers: new Set((setting?.test_user_ids ?? []) as string[]),
  };

  let notes: Note[] = [];
  const now = beirut();
  if (input.mode === "send") {
    const { user_ids, kind, ref, group, title, body, path, email_fallback } = input;
    if (!Array.isArray(user_ids) || !kind || !ref || !group || !title || !body || !path) return json({ error: "user_ids, kind, ref, group, title, body, path are required" }, 400);
    if (!["orders", "reminders", "menu", "food_log"].includes(group)) return json({ error: "bad group" }, 400);
    if (!String(path).startsWith("/") || String(path).startsWith("//")) return json({ error: "path must start with /" }, 400);
    notes = user_ids.map((u: string) => ({ userId: u, kind, ref: String(ref), group, title, body, path, emailFallback: !!email_fallback }));
  } else if (input.mode === "run") {
    if (!ctx.dryRun && (input.hour !== undefined || input.date !== undefined) && !ctx.testOnly) {
      return json({ error: "hour/date overrides are only allowed while test-users-only is on, or with dry_run" }, 400);
    }
    const hour = typeof input.hour === "number" ? input.hour : now.hour;
    const date = typeof input.date === "string" ? input.date : now.date;
    try { notes = await due(hour, date, await appUsers()); }
    catch (e) { return json({ error: String((e as Error).message ?? e) }, 500); }
  } else if (input.mode === "test") {
    const stamp = new Date().toISOString().slice(0, 16);
    const wanted: string[] | null = Array.isArray(input.kinds) ? input.kinds : null;
    for (const u of ctx.testUsers) notes.push(...samples(u, stamp).filter((n) => !wanted || wanted.includes(n.kind)));
  } else {
    return json({ error: "mode must be send, run or test" }, 400);
  }

  const prefs = await prefsFor([...new Set(notes.map((n) => n.userId))]);
  const results: { kind: string; user: string; outcome: string }[] = [];
  for (const n of notes) {
    const outcome = await deliver(n, ctx, prefs);
    results.push({ kind: n.kind, user: ctx.testUsers.has(n.userId) ? `test:${n.userId.slice(0, 8)}` : "customer", outcome });
  }
  const summary: Record<string, Record<string, number>> = {};
  for (const r of results) { summary[r.kind] ??= {}; summary[r.kind][r.outcome] = (summary[r.kind][r.outcome] ?? 0) + 1; }
  return json({
    mode: input.mode, beirut: now, test_only: ctx.testOnly, dry_run: ctx.dryRun, summary,
    test_users: results.filter((r) => r.user.startsWith("test:")),
  });
});
