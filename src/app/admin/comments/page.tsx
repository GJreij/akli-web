import { createClient } from "@/lib/supabase/server";
import { beirutISODate } from "@/lib/dates";
import { PageHeader } from "@/components/admin/ui";
import KitchenComments, { type CommentRow } from "@/components/admin/KitchenComments";

/* eslint-disable @typescript-eslint/no-explicit-any */

// How far ahead "upcoming" looks. Today's cooking covers a few meal days
// ahead (multi-day bags, cook-ahead), so two weeks keeps the useful ones.
const WINDOW_DAYS = 14;
const PAGE = 1000;   // PostgREST silently caps unpaginated reads at ~1000 rows
const CHUNK = 150;   // keeps .in() lists well under URL length limits

function chunks<T>(xs: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += CHUNK) out.push(xs.slice(i, i + CHUNK));
  return out;
}

// Reads every row of a query, page by page, so nothing is dropped at the cap.
async function readAll<T>(build: (from: number, to: number) => any): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE) return rows;
  }
}

// Same as readAll, but for a filter on a long id list (split into chunks).
async function readIn<T>(ids: (string | number)[], build: (ids: any[], from: number, to: number) => any): Promise<T[]> {
  const parts = await Promise.all(chunks(ids).map(part => readAll<T>((f, t) => build(part, f, t))));
  return parts.flat();
}

async function loadComments(today: string, until: string): Promise<CommentRow[]> {
  // Read-only, through the admin's own session (AdminLayout gates the page,
  // like the other admin pages): the is_admin() RLS policies
  // on these tables already allow it, so no service-role client is needed.
  const supabase = await createClient();

  const prefs = await readAll<{
    id: number; user_id: string; recipe_id: number; comment: string | null;
    dont_include: boolean | null; like: boolean | null; dislike: boolean | null; updated_at: string | null;
  }>((f, t) => (supabase.from("user_recipe_preferences") as any)
    .select("id, user_id, recipe_id, comment, dont_include, like, dislike, updated_at")
    .not("comment", "is", null).neq("comment", "")
    .order("id").range(f, t));

  const withText = prefs.filter(p => (p.comment ?? "").trim() !== "");
  if (withText.length === 0) return [];

  const userIds = [...new Set(withText.map(p => p.user_id))];
  const recipeIds = [...new Set(withText.map(p => p.recipe_id))];

  const [users, recipes, plans] = await Promise.all([
    readIn<{ id: string; name: string | null; last_name: string | null }>(userIds, (ids, f, t) =>
      (supabase.from("user") as any).select("id, name, last_name").in("id", ids).order("id").range(f, t)),
    readIn<{ id: number; name: string | null }>(recipeIds, (ids, f, t) =>
      (supabase.from("recipe") as any).select("id, name").in("id", ids).order("id").range(f, t)),
    readIn<{ id: number; user_id: string }>(userIds, (ids, f, t) =>
      (supabase.from("meal_plan") as any).select("id, user_id").in("user_id", ids)
        .gte("end_date", today).order("id").range(f, t)),
  ]);

  const planUser = new Map(plans.map(p => [p.id, p.user_id]));
  const days = plans.length === 0 ? [] : await readIn<{ id: number; meal_plan_id: number; date: string }>(
    plans.map(p => p.id), (ids, f, t) =>
      (supabase.from("meal_plan_day") as any).select("id, meal_plan_id, date")
        .in("meal_plan_id", ids).gte("date", today).lte("date", until)
        .or("status.is.null,status.neq.cancelled")
        .order("id").range(f, t));

  const dayInfo = new Map(days.map(d => [d.id, d]));
  const dayRecipes = days.length === 0 ? [] : await readIn<{ meal_plan_day_id: number; recipe_id: number; meal_type: string | null }>(
    days.map(d => d.id), (ids, f, t) =>
      (supabase.from("meal_plan_day_recipe") as any).select("meal_plan_day_id, recipe_id, meal_type")
        .in("meal_plan_day_id", ids).in("recipe_id", recipeIds)
        .order("id").range(f, t));

  // user|recipe -> the upcoming dates (and meal slots) it's on an order
  const upcoming = new Map<string, Map<string, Set<string>>>();
  for (const dr of dayRecipes) {
    const day = dayInfo.get(dr.meal_plan_day_id);
    if (!day) continue;
    const uid = planUser.get(day.meal_plan_id);
    if (!uid) continue;
    const key = `${uid}|${dr.recipe_id}`;
    if (!upcoming.has(key)) upcoming.set(key, new Map());
    const byDate = upcoming.get(key)!;
    if (!byDate.has(day.date)) byDate.set(day.date, new Set());
    if (dr.meal_type) byDate.get(day.date)!.add(dr.meal_type);
  }

  const userMap = new Map(users.map(u => [u.id, u]));
  const recipeMap = new Map(recipes.map(r => [r.id, r]));

  return withText.map(p => {
    const u = userMap.get(p.user_id);
    const byDate = upcoming.get(`${p.user_id}|${p.recipe_id}`);
    return {
      id: p.id,
      userId: p.user_id,
      clientName: [u?.name, u?.last_name].filter(Boolean).join(" ").trim() || "Unnamed client",
      recipeId: p.recipe_id,
      recipeName: recipeMap.get(p.recipe_id)?.name ?? `Recipe #${p.recipe_id}`,
      comment: (p.comment ?? "").trim(),
      dontInclude: !!p.dont_include,
      like: !!p.like,
      dislike: !!p.dislike,
      updatedAt: p.updated_at,
      dates: byDate
        ? [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b))
            .map(([date, meals]) => ({ date, meals: [...meals].sort() }))
        : [],
    };
  });
}

export default async function CommentsPage() {
  const today = beirutISODate(0);
  const until = beirutISODate(WINDOW_DAYS - 1);
  const rows = await loadComments(today, until);

  return (
    <div style={{ padding: "20px 16px 60px" }}>
      <div style={{ maxWidth: 760, margin: "0 auto" }}>
        <PageHeader title="Kitchen comments" />
        <KitchenComments rows={rows} today={today} windowDays={WINDOW_DAYS} />
      </div>
    </div>
  );
}
