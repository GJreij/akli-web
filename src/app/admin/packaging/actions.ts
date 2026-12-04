"use server";

import { requireAdmin } from "@/lib/supabase/requireAdmin";

export async function markPackaged(mealPlanDayRecipeId: number, packaged: boolean) {
  const { supabase } = await requireAdmin();

  const { data, error } = await (supabase.from("meal_plan_day_recipe") as any) // eslint-disable-line @typescript-eslint/no-explicit-any
    .update({ packaging_status: packaged ? "completed" : "pending" })
    .eq("id", mealPlanDayRecipeId)
    .select("id");

  if (error) throw new Error(`Failed to update packaging status: ${error.message} (code ${error.code})`);
  if (!data || data.length === 0) throw new Error(`Failed to update packaging status: no recipe found with id ${mealPlanDayRecipeId}`);
}

// A whole bag at once: every meal of one client on this board.
export async function markManyPackaged(mealPlanDayRecipeIds: number[], packaged: boolean) {
  const { supabase } = await requireAdmin();
  if (mealPlanDayRecipeIds.length === 0) return;

  const { data, error } = await (supabase.from("meal_plan_day_recipe") as any) // eslint-disable-line @typescript-eslint/no-explicit-any
    .update({ packaging_status: packaged ? "completed" : "pending" })
    .in("id", mealPlanDayRecipeIds)
    .select("id");

  if (error) throw new Error(`Failed to update packaging status: ${error.message} (code ${error.code})`);
  if (!data || data.length !== mealPlanDayRecipeIds.length) {
    throw new Error(`Packaging status saved for ${data?.length ?? 0} of ${mealPlanDayRecipeIds.length} meals — refresh and check.`);
  }
}
