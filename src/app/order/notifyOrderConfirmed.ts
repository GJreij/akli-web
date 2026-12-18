"use server";

import { createClient, getAuthUser } from "@/lib/supabase/server";
import { notifyCustomer } from "@/lib/notifyCustomer";

// Sends the "Order confirmed" push to the customer who just placed an order.
// It never throws to the caller: a notification problem must not make a
// successful order look like it failed. The notify function sends it once per order.

function shortDate(iso: string) {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", {
    weekday: "short", day: "numeric", month: "short", timeZone: "UTC",
  });
}

export async function notifyOrderConfirmed(): Promise<void> {
  try {
    const user = await getAuthUser();
    if (!user) return;

    // Read with the customer's own session: it can only ever see their rows.
    const supabase = await createClient();
    const since = new Date(Date.now() - 15 * 60 * 1000).toISOString();
    const { data: plans } = await supabase
      .from("meal_plan")
      .select("id")
      .eq("user_id", user.id)
      .gte("created_at", since)
      .order("created_at", { ascending: false })
      .limit(1);
    const plan = (plans as { id: number }[] | null)?.[0];
    if (!plan) return;

    const { data: daysData } = await supabase
      .from("meal_plan_day")
      .select("date, status")
      .eq("meal_plan_id", plan.id);
    const dates = ((daysData ?? []) as { date: string; status: string }[])
      .filter((d) => d.status !== "cancelled")
      .map((d) => d.date)
      .sort();
    if (!dates.length) return;

    const what = dates.length === 1
      ? `Your meals for ${shortDate(dates[0])} are booked.`
      : `Your meals for ${dates.length} days (${shortDate(dates[0])} to ${shortDate(dates[dates.length - 1])}) are booked.`;

    // Through the notify function: the customer's switches, once per order, tap tracking.
    await notifyCustomer({
      userIds: [user.id], kind: "order_placed", ref: plan.id, group: "orders",
      title: "You're all set",
      body: `${what} We'll remind you on delivery day.`,
      path: "/orders",
    });
  } catch (e) {
    console.error("[push] order confirmed notification failed", e);
  }
}
