const FLASK_URL = process.env.NEXT_PUBLIC_FLASK_URL ?? "https://aklilebapp-72376dbe3cc8.herokuapp.com";

// A dyno that's asleep, restarting, or has crashed can return a non-JSON
// body (an HTML error page, or nothing at all) on a non-2xx — or even a 2xx
// from a proxy in front of it. Calling res.json() directly in that case
// throws a raw SyntaxError before the caller's own `if (!res.ok)` handling
// ever runs, losing whatever specific error/suggestion fields it was meant
// to surface. Parse defensively instead and fall back to null.
async function safeJson(res: Response): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
  try {
    return await res.json();
  } catch {
    return null;
  }
}

// ─── /simple_price_simulator ────────────────────────────────────────────────

export interface PriceSimulatorRequest {
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  meals_per_day: number;
  avg_subrecipes_per_meal: number;
  apply_kcal_discount?: boolean;
}

export interface PriceSimulatorResponse {
  avg_day_price: number;
  breakdown: {
    base_macro_cost: number;
    kcal_discount_pct: number;
    macro_cost_after_discount: number;
    day_packaging_cost: number;
    recipes_packaging_cost: number;
    subrecipes_packaging_cost: number;
  };
}

export async function simplePriceSimulator(
  req: PriceSimulatorRequest
): Promise<PriceSimulatorResponse> {
  const res = await fetch(`${FLASK_URL}/simple_price_simulator`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
  });
  if (!res.ok) throw new Error(`price_simulator error ${res.status}: ${await res.text()}`);
  return res.json();
}

// ─── /generate_meal_plan ────────────────────────────────────────────────────
// The solver fetches recipes and macro targets itself from Supabase using
// user_id + dates. Only pass what's listed below.

export interface GenerateMealPlanRequest {
  user_id: string;
  start_date: string;              // "YYYY-MM-DD"
  end_date: string;                // "YYYY-MM-DD"
  include_weekends?: boolean;
  meals?: Record<string, string>;  // e.g. { breakfast: "breakfast", lunch: "lunch" }
  kcal_override?: number;          // when user is "eating out" for excluded meals, reduces daily target
  kitchen_id?: number;
  day_build_tries?: number;
  // Advanced planning v2 (beta): Light/Normal/Big per meal type; per-weekday
  // overrides keyed "0".."6" (Mon=0).
  // Each meal: "light"|"normal"|"big", { pct }, or exact { kcal?, protein?, carbs?, fat? }.
  meal_sizes?: Record<string, MealShapeSetting>;
  meal_sizes_by_weekday?: Record<string, Record<string, MealShapeSetting>>;
  /** Shape your day: a day type's own totals, keyed by weekday (Mon=0). Keys kcal / protein_g / carbs_g / fat_g, any subset. */
  day_targets_by_weekday?: Record<string, Partial<Record<"kcal" | "protein_g" | "carbs_g" | "fat_g", number>>>;
  /** Shape your day: the day type's name per weekday ("Training", "Rest"), stored on daily_macro_order. */
  day_labels_by_weekday?: Record<string, string>;
}

export type MealShapeSetting =
  | "light" | "normal" | "big"
  | { pct: number }
  | { kcal?: number; protein?: number; carbs?: number; fat?: number }
  | "even"; // only as meal_sizes._rest: meals without a goal share the rest equally

export interface SubrecipeMacros {
  protein: number; carbs: number; fat: number; kcal: number;
}

export interface MealSubrecipe {
  subrecipe_id: number;
  name: string;
  servings: number;
  macros: SubrecipeMacros;
  // The meal's removable side salad (subrecipe.is_side_salad) — already
  // resolved to the client's own rules (house salad fallback, etc.).
  is_side_salad?: boolean;
}

export interface Meal {
  meal_key: string;
  meal_type: "breakfast" | "lunch" | "dinner" | "snack";
  recipe_id: number;
  recipe_name: string;
  photo: string | null;
  macros: SubrecipeMacros;
  subrecipes: MealSubrecipe[];
  // Client removed this meal's side salad while ordering ("Add back" undoes it).
  side_salad_removed?: boolean;
  // Salad the client added to this meal despite their My Tastes (null =
  // follow their preferences).
  side_salad_subrecipe_id?: number | null;
  // Salads that can be added to this meal: the recipe's own + the house salad.
  side_salad_options?: { subrecipe_id: number; name: string }[];
}

export interface PlanDay {
  date: string;
  weekday: number;
  is_weekend: boolean;
  macro_error: number;
  totals: SubrecipeMacros;
  meals: Meal[];
  // The day's carryover-adjusted solver target (Flask always sends it).
  adjusted_target?: { protein_g: number; carbs_g: number; fat_g: number; kcal: number };
  // Advanced planning (beta): servings on this day were set by hand.
  manual_servings?: boolean;
  // Advanced planning v2 (beta): the sizes this day was shaped with, and how
  // each changed meal landed vs its goal.
  meal_sizes?: Record<string, MealShapeSetting>;
  // Name of the day type this day follows ("Training days"), if the client named one.
  day_label?: string;
  meal_shape?: {
    meal_type: string;
    size: "light" | "normal" | "big" | "pct" | "exact";
    target_kcal: number;
    kcal: number;
    targets?: Partial<Record<"kcal" | "protein" | "carbs" | "fat", number>>;
    actual?: Partial<Record<"kcal" | "protein" | "carbs" | "fat", number>>;
    ok: boolean;
  }[];
}

export interface PlanSummaryUsedRecipe {
  recipe_id: number;
  recipe_name: string | null;
  times_used: number;
}

export interface PlanSummaryUnusedRecipe {
  recipe_id: number;
  recipe_name: string | null;
}

// One per weekly_menu period the plan spans -- "what you'll eat / what
// you won't" is scoped to what was actually available in that window.
export interface PlanSummaryPeriod {
  start_date: string;
  end_date: string;
  used: PlanSummaryUsedRecipe[];
  not_used: PlanSummaryUnusedRecipe[];
}

export interface GenerateMealPlanResponse {
  user_id: string;
  start_date: string;
  end_date: string;
  daily_macro_target: { protein_g: number; carbs_g: number; fat_g: number; kcal: number };
  excluded_dates: string[];
  days: PlanDay[];
  plan_summary: PlanSummaryPeriod[];
  // Advanced planning (beta) was used on at least one day.
  advanced_planning?: boolean;
}

// fetch() rejects with a TypeError ("Failed to fetch" on Chrome, "Load failed"
// on Safari) when the request never got a response — flaky mobile data, a
// VPN, the phone suspending the tab. These fail in ~1s while the server is
// fine, so a quick silent retry usually gets through.
export function isNetworkError(e: unknown): boolean {
  return e instanceof TypeError;
}

export async function generateMealPlan(
  req: GenerateMealPlanRequest
): Promise<GenerateMealPlanResponse> {
  const body = JSON.stringify(req);
  let res: Response | undefined;
  for (let attempt = 0; ; attempt++) {
    try {
      res = await fetch(`${FLASK_URL}/generate_meal_plan`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      });
      break;
    } catch (e) {
      if (!isNetworkError(e) || attempt >= 2) throw e;
      await new Promise(r => setTimeout(r, 1500 * (attempt + 1)));
    }
  }
  if (!res.ok) throw new Error(`generate_meal_plan error ${res.status}: ${await res.text()}`);
  return res.json();
}

// ─── /advanced_planning/apply (beta) ─────────────────────────────────────────
// Servings only — Flask recomputes every touched day's macros from the DB, so
// the plan sent on to /checkout_summary is priced by the normal rules.

export interface ServingChange {
  date: string;
  meal_key: string;
  subrecipe_id: number;
  servings: number;
}

export async function applyAdvancedPlanning(
  user_id: string,
  plan: GenerateMealPlanResponse,
  changes: ServingChange[]
): Promise<GenerateMealPlanResponse> {
  const res = await fetch(`${FLASK_URL}/advanced_planning/apply`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ user_id, plan, changes }),
  });
  const json = await safeJson(res);
  if (!res.ok) throw new Error(json?.error ?? `advanced_planning error ${res.status}`);
  if (!json) throw new Error("Unexpected response from server");
  return json;
}

// ─── /check_meal_plan_conflict ───────────────────────────────────────────────

export async function checkMealPlanConflict(
  user_id: string,
  start_date: string,
  end_date: string
): Promise<{ has_conflict: boolean; conflicts: unknown[] }> {
  const res = await fetch(`${FLASK_URL}/check_meal_plan_conflict`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ user_id, start_date, end_date }),
  });
  if (!res.ok) throw new Error(`check_conflict error ${res.status}`);
  return res.json();
}

// ─── /checkout_summary ───────────────────────────────────────────────────────

export interface CheckoutSummaryResponse {
  user_id: string;
  total_meals: number;
  macro_summary: { avg_kcal: number; avg_protein: number; avg_carbs: number; avg_fat: number };
  price_breakdown: {
    total_price_before_discount: number;
    discount_amount: number;
    final_price_before_delivery: number;
    delivery: {
      fee_per_day: number;
      // null = every delivery day pays the fee. Only set when a price-lock
      // code keeps the old free-delivery rule for this client.
      minimum_per_day_for_free_delivery: number | null;
      delivery_days: number;
      delivery_fee: number;
      is_free_delivery: boolean;
      waived_by_promo: boolean;
      is_custom_fee: boolean;
    };
    final_price: number;
    volume_discount: {
      amount: number;
      rule_name: string | null;
      min_order_days: number | null;
    };
    promo_discount_amount: number;
    // Extra packaging on days with exactly one meal (macro_price.single_meal_fee).
    // ALREADY included in total_price_before_discount — informational only.
    // Optional: absent until the Flask deploy that adds it.
    single_meal_fee?: {
      fee_per_day: number;
      days: number;
      total: number;
    };
    minimum_order: {
      threshold: number;
      fee_applied: number;
      is_applied: boolean;
      days_affected: number;
    };
    promo_code_status: "valid" | "invalid" | "not_provided";
    promo_code_used: string | null;
    promo_message: string;
    promo_code_id: number | null;
    daily_breakdown: Array<{
      date: string;
      total_price: number;
      original_total_price: number;
      meals: number;
      single_meal_fee?: number;
      delivery_applied: boolean;
      delivery_fee: number;
      total_price_with_delivery: number;
    }>;
    wallet_balance: number;
    wallet_max_applicable: number;
  };
}

export async function getCheckoutSummary(
  user_id: string,
  final_plan: GenerateMealPlanResponse,
  promo_code?: string,
  delivery_address_id?: number | null
): Promise<CheckoutSummaryResponse> {
  const res = await fetch(`${FLASK_URL}/checkout_summary`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ user_id, final_plan, promo_code: promo_code ?? null, delivery_address_id: delivery_address_id ?? null }),
  });
  if (!res.ok) throw new Error(`checkout_summary error ${res.status}: ${await res.text()}`);
  return res.json();
}

// ─── /confirm_order ──────────────────────────────────────────────────────────

export async function confirmOrder(
  user_id: string,
  meal_plan: GenerateMealPlanResponse,
  checkout_summary: CheckoutSummaryResponse,
  delivery_slot_id: number,
  payment_method: "cash" | "whish" | "neo",
  delivery_address_id: number,
  wallet_amount_requested?: number,
  wallet_topup_amount?: number,
  needs_cutlery?: boolean
): Promise<{ success: boolean; order_id?: number; error?: string }> {
  const res = await fetch(`${FLASK_URL}/confirm_order`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      user_id, meal_plan, checkout_summary, delivery_slot_id, payment_method, delivery_address_id,
      wallet_amount_requested: wallet_amount_requested ?? 0,
      wallet_topup_amount: wallet_topup_amount ?? 0,
      needs_cutlery: needs_cutlery ?? false,
    }),
  });
  if (!res.ok) throw new Error(`confirm_order error ${res.status}: ${await res.text()}`);
  return res.json();
}

// ─── /request_cancellation ──────────────────────────────────────────────────

export async function requestCancellation(
  user_id: string,
  meal_plan_id: number,
  meal_plan_day_ids?: number[]
): Promise<{ success: boolean; cancellation_request_id?: number; error?: string }> {
  const res = await fetch(`${FLASK_URL}/request_cancellation`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ user_id, meal_plan_id, meal_plan_day_ids: meal_plan_day_ids ?? null }),
  });
  const json = await safeJson(res);
  if (!res.ok) return { success: false, error: json?.error ?? `request_cancellation error ${res.status}` };
  if (!json) return { success: false, error: "Unexpected response from server" };
  return json;
}

export interface DiscountImpactPreview {
  amount: number;
  note: string;
}

export async function previewCancellationDiscountImpact(
  user_id: string,
  meal_plan_id: number,
  meal_plan_day_ids: number[]
): Promise<{ discount_impact: DiscountImpactPreview | null; error?: string }> {
  const res = await fetch(`${FLASK_URL}/preview_cancellation_discount_impact`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ user_id, meal_plan_id, meal_plan_day_ids }),
  });
  const json = await safeJson(res);
  if (!res.ok) return { discount_impact: null, error: json?.error ?? `preview error ${res.status}` };
  if (!json) return { discount_impact: null, error: "Unexpected response from server" };
  return json;
}

// ─── /available_recipes_for_date ────────────────────────────────────────────

// Returns null specifically on failure (network error, non-2xx, unparseable
// body) — distinct from a successful call returning an empty array, which
// legitimately means "no weekly menu configured, don't filter." Collapsing
// both into `[]` (as this used to do) makes a genuine backend outage
// indistinguishable from "no restriction," silently showing every could-be-X
// recipe as available instead of surfacing that the check couldn't run.
export async function getAvailableRecipeIdsForDate(date: string): Promise<number[] | null> {
  try {
    const res = await fetch(`${FLASK_URL}/available_recipes_for_date`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ date }),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const json = await safeJson(res);
    return Array.isArray(json?.recipe_ids) ? json.recipe_ids : null;
  } catch {
    return null;
  }
}

// ─── /chefs_picks ───────────────────────────────────────────────────────────

// "Chef's pick" = most-ordered dish of a day so far, per group
// ("breakfast", "main" = lunch+dinner, "snack"); a group is absent until a
// dish has a few orders. Badge only — on any failure return {} and the
// UI simply shows no badge.
export type ChefsPickGroup = "breakfast" | "main" | "snack";
export type ChefsPicks = Record<string, Partial<Record<ChefsPickGroup, number>>>;

export async function getChefsPicks(startDate: string, endDate: string): Promise<ChefsPicks> {
  try {
    const res = await fetch(`${FLASK_URL}/chefs_picks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ start_date: startDate, end_date: endDate }),
      cache: "no-store",
    });
    if (!res.ok) return {};
    const json = await safeJson(res);
    return (json?.picks && typeof json.picks === "object") ? json.picks : {};
  } catch {
    return {};
  }
}

export function chefsPickGroup(mealType: string): ChefsPickGroup {
  return mealType === "breakfast" ? "breakfast" : mealType === "snack" ? "snack" : "main";
}

/** Is `recipeId` the chef's pick for this date + meal type? */
export function isChefsPick(picks: ChefsPicks, date: string, mealType: string, recipeId: number): boolean {
  return picks[date]?.[chefsPickGroup(mealType)] === recipeId;
}

// ─── /modify_meal/preview & /modify_meal/confirm ────────────────────────────

export interface MealSwapRequest {
  user_id: string;
  meal_plan_day_id: number;
  meal_plan_day_recipe_id: number;
  new_recipe_id: number;
}

export type MealSwapMode = "meal_only" | "rebalance_day";

export interface MealSwapConfirmRequest extends MealSwapRequest {
  mode: MealSwapMode;
}

export interface MealSwapMacros {
  protein: number;
  carbs: number;
  fat: number;
  kcal: number;
}

export interface MealSwapMealSnapshot {
  meal: { recipe_id: number; name: string | null; macros: MealSwapMacros };
  day_totals: MealSwapMacros & { price: number | null };
}

export interface MealSwapOtherMeal {
  meal_plan_day_recipe_id: number;
  meal_type: string;
  recipe_name: string | null;
  before_macros: MealSwapMacros;
  after_macros: MealSwapMacros;
}

export interface MealSwapWallet {
  balance_before: number;
  delta: number;
  balance_after: number;
  sufficient: boolean;
}

export interface MealSwapOption {
  eligible: boolean;
  reason: string | null;
  // Set only when eligible is false (reason "insufficient_wallet") — how
  // much more the client would need in their wallet for this exact option.
  required_topup: number | null;
  after: MealSwapMealSnapshot & { other_meals: MealSwapOtherMeal[] };
  price_delta: number;
  wallet: MealSwapWallet;
}

export interface MealSwapResponse {
  before: MealSwapMealSnapshot;
  options: {
    meal_only: MealSwapOption;
    // null only in the rare case where even the loosest bounded rebalance
    // can't find any solution at all — the client only sees "just this meal".
    rebalance_day: MealSwapOption | null;
  };
  swap_id: number | null;
  confirmed_mode?: MealSwapMode;
}

export interface MealSwapErrorResponse {
  error: string;
  suggestion?: string;
  reason?: string;
  required_topup?: number;
}

async function postMealSwap(
  path: "preview" | "confirm",
  req: MealSwapRequest | MealSwapConfirmRequest
): Promise<{ data?: MealSwapResponse; error?: MealSwapErrorResponse }> {
  const res = await fetch(`${FLASK_URL}/modify_meal/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
  });
  const json = await safeJson(res);
  if (!res.ok) return { error: (json as MealSwapErrorResponse) ?? { error: `modify_meal/${path} error ${res.status}` } };
  if (!json) return { error: { error: "Unexpected response from server" } };
  return { data: json as MealSwapResponse };
}

export function previewMealSwap(req: MealSwapRequest) {
  return postMealSwap("preview", req);
}

export function confirmMealSwap(req: MealSwapConfirmRequest) {
  return postMealSwap("confirm", req);
}

// ─── /edit_day/preview & /edit_day/confirm ──────────────────────────────────

export interface DayEditChange {
  action: "delete" | "replace" | "add";
  meal_plan_day_recipe_id?: number;
  new_recipe_id?: number;
  meal_type?: string;
}

export interface DayEditRequest {
  user_id: string;
  meal_plan_day_id: number;
  changes: DayEditChange[];
}

export interface DayEditMeal {
  meal_plan_day_recipe_id: number | null;
  meal_type: string;
  recipe_id: number;
  recipe_name: string | null;
  macros: MealSwapMacros;
}

export interface DayEditResponse {
  eligible: boolean;
  reason: string | null;
  required_topup: number | null;
  goal: MealSwapMacros;
  before: { day_totals: MealSwapMacros & { price: number } };
  after: { day_totals: MealSwapMacros & { price: number }; meals: DayEditMeal[] };
  price_delta: number;
  wallet: MealSwapWallet;
  edit_id: number | null;
}

async function postDayEdit(
  path: "preview" | "confirm",
  req: DayEditRequest
): Promise<{ data?: DayEditResponse; error?: MealSwapErrorResponse }> {
  const res = await fetch(`${FLASK_URL}/edit_day/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
  });
  const json = await safeJson(res);
  if (!res.ok) return { error: (json as MealSwapErrorResponse) ?? { error: `edit_day/${path} error ${res.status}` } };
  if (!json) return { error: { error: "Unexpected response from server" } };
  return { data: json as DayEditResponse };
}

export function previewDayEdit(req: DayEditRequest) {
  return postDayEdit("preview", req);
}

export function confirmDayEdit(req: DayEditRequest) {
  return postDayEdit("confirm", req);
}

// ─── /update_meal_plan ───────────────────────────────────────────────────────

export interface ChangeLog {
  date: string;
  created_at: string;    // ISO string
  meal_key?: string;     // omit for full-day delete
  Delete?: boolean;
  old_recipe_id?: number;
  new_recipe_id?: number;
  include_macros_in_rest?: boolean; // true = spread to other meals, false = eating out (reduce day kcal)
  meal_type?: "breakfast" | "lunch" | "dinner" | "snack"; // required when adding a brand-new meal (no old_recipe_id)
  side_salad_removed?: boolean; // remove (true) / add back (false) this meal's side salad; re-solves the day
  side_salad_subrecipe_id?: number | null; // with side_salad_removed: add this salad to the meal (null = back to My Tastes)
}

export async function updateMealPlan(
  original_plan: GenerateMealPlanResponse,
  change_logs: ChangeLog[]
): Promise<GenerateMealPlanResponse> {
  const res = await fetch(`${FLASK_URL}/update_meal_plan`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ original_plan, change_logs }),
  });
  if (!res.ok) throw new Error(`update_meal_plan error ${res.status}`);
  return res.json();
}

// ─── /ingredients-to-buy ─────────────────────────────────────────────────────

export interface IngredientToBuy {
  ingredient_id: number;
  name: string;
  unit: string | null;
  total_quantity: number;
}

export async function getIngredientsToBuy(
  start_date: string,
  end_date: string,
  opts?: { recipe?: string; client?: string; delivery_slot?: string }
): Promise<IngredientToBuy[]> {
  const params = new URLSearchParams({ start_date, end_date });
  if (opts?.recipe) params.set("recipe", opts.recipe);
  if (opts?.client) params.set("client", opts.client);
  if (opts?.delivery_slot) params.set("delivery_slot", opts.delivery_slot);

  const res = await fetch(`${FLASK_URL}/ingredients-to-buy?${params.toString()}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`ingredients_to_buy error ${res.status}: ${await res.text()}`);
  return res.json();
}

// ─── /cooking/overview ───────────────────────────────────────────────────────

export interface CookingIngredient {
  ingredient_id: number;
  name: string;
  unit: string | null;
  total_quantity?: number;
  quantity?: number;
}

export interface CookingComment {
  user_id: string;
  name: string;
  comment: string | null;
  updated_at: string | null;
  created_at: string | null;
}

export interface CookingSubrecipe {
  subrecipe_id: number;
  name: string;
  description: string | null;
  instructions: string | null;
  total_servings: number;
  selected_meal_plan_day_recipe_serving_id: number[];
  // meal_plan_day_recipe ids that actually have a serving row for THIS
  // subrecipe — a recipe's own instances can vary in subrecipe composition,
  // so this is not always the same as the parent CookingRecipe's
  // meal_plan_day_recipe_ids. Use this (not the recipe-level list) when
  // calling /portioning/summary for one subrecipe. Optional: undefined until
  // the Flask deploy that adds this field to /cooking/overview has gone out.
  meal_plan_day_recipe_ids?: number[];
  ingredients_needed: CookingIngredient[];
  is_side_salad?: boolean;
  // My Tastes notes on THIS salad, only from clients served it in this
  // card's range. Optional: undefined until the Flask deploy that adds it.
  salad_notes?: { user_id: string; name: string; comment: string }[];
}

export interface CookingAllergenConflict {
  user_id: string;
  name: string;
  allergens: string[];
}

export interface CookingRecipe {
  recipe_id: number;
  name: string;
  description: string | null;
  instructions: string | null;
  meal_plan_day_recipe_ids: number[];
  earliest_date: string;
  ingredients_needed: CookingIngredient[];
  subrecipes: CookingSubrecipe[];
  comments: CookingComment[];
  // True if this recipe was swapped in (via the client-facing "Modify"
  // feature) on any of the underlying days grouped into this card — a
  // pre-swap printed label may show the wrong macros.
  any_swapped?: boolean;
  // Which clients on this recipe declared an allergen it actually contains —
  // alert-only, computed server-side from the same recipe_allergen view every
  // customer-facing surface uses. Optional: undefined until the Flask deploy
  // that adds this field to /cooking/overview has gone out.
  allergen_conflicts?: CookingAllergenConflict[];
}

export interface CookingOverviewFilters {
  client_id?: string;
  delivery_slot_id?: string;
  recipe_id?: string;
  subrecipe_id?: string;
}

export async function getCookingOverview(
  start_date: string,
  end_date: string,
  filters?: CookingOverviewFilters
): Promise<CookingRecipe[]> {
  const res = await fetch(`${FLASK_URL}/cooking/overview`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ start_date, end_date, ...filters }),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`cooking_overview error ${res.status}: ${await res.text()}`);
  return res.json();
}

function dedupeByKey<T>(items: T[], keyFn: (item: T) => string): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    const key = keyFn(item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function mergeIngredients(target: CookingIngredient[], source: CookingIngredient[]) {
  const byId = new Map(target.map(i => [i.ingredient_id, i]));
  for (const ing of source) {
    const existing = byId.get(ing.ingredient_id);
    if (!existing) {
      const copy = { ...ing };
      target.push(copy);
      byId.set(ing.ingredient_id, copy);
      continue;
    }
    const existingQty = existing.total_quantity ?? existing.quantity ?? 0;
    const addQty = ing.total_quantity ?? ing.quantity ?? 0;
    if (existing.total_quantity !== undefined || ing.total_quantity !== undefined) {
      existing.total_quantity = existingQty + addQty;
    } else {
      existing.quantity = existingQty + addQty;
    }
  }
}

// The backend only filters /cooking/overview by a single client_id (an array
// is silently treated as "no match"), so a multi-client filter is built here
// instead: fetch once per selected client and sum the per-client totals —
// each client's own numbers are already correctly aggregated across the date
// range, and the totals are purely additive across clients.
export function mergeCookingOverviews(results: CookingRecipe[][]): CookingRecipe[] {
  const byRecipe = new Map<number, CookingRecipe>();

  for (const recipes of results) {
    for (const r of recipes) {
      const existing = byRecipe.get(r.recipe_id);
      if (!existing) {
        byRecipe.set(r.recipe_id, {
          ...r,
          meal_plan_day_recipe_ids: [...r.meal_plan_day_recipe_ids],
          ingredients_needed: r.ingredients_needed.map(i => ({ ...i })),
          subrecipes: r.subrecipes.map(s => ({
            ...s,
            selected_meal_plan_day_recipe_serving_id: [...s.selected_meal_plan_day_recipe_serving_id],
            meal_plan_day_recipe_ids: s.meal_plan_day_recipe_ids ? [...s.meal_plan_day_recipe_ids] : s.meal_plan_day_recipe_ids,
            ingredients_needed: s.ingredients_needed.map(i => ({ ...i })),
          })),
          comments: [...r.comments],
          allergen_conflicts: r.allergen_conflicts ? [...r.allergen_conflicts] : r.allergen_conflicts,
        });
        continue;
      }

      existing.meal_plan_day_recipe_ids = [...new Set([...existing.meal_plan_day_recipe_ids, ...r.meal_plan_day_recipe_ids])];
      existing.any_swapped = existing.any_swapped || r.any_swapped;
      if (r.earliest_date < existing.earliest_date) existing.earliest_date = r.earliest_date;
      existing.comments = dedupeByKey([...existing.comments, ...r.comments], c => `${c.user_id}|${c.created_at}|${c.comment}`);
      if (r.allergen_conflicts?.length) {
        existing.allergen_conflicts = dedupeByKey(
          [...(existing.allergen_conflicts ?? []), ...r.allergen_conflicts],
          c => `${c.user_id}|${c.name}`
        );
      }
      mergeIngredients(existing.ingredients_needed, r.ingredients_needed);

      const subById = new Map(existing.subrecipes.map(s => [s.subrecipe_id, s]));
      for (const s of r.subrecipes) {
        const existingSub = subById.get(s.subrecipe_id);
        if (!existingSub) {
          const copy = {
            ...s,
            selected_meal_plan_day_recipe_serving_id: [...s.selected_meal_plan_day_recipe_serving_id],
            meal_plan_day_recipe_ids: s.meal_plan_day_recipe_ids ? [...s.meal_plan_day_recipe_ids] : s.meal_plan_day_recipe_ids,
            ingredients_needed: s.ingredients_needed.map(i => ({ ...i })),
          };
          existing.subrecipes.push(copy);
          subById.set(copy.subrecipe_id, copy);
          continue;
        }
        existingSub.total_servings += s.total_servings;
        existingSub.selected_meal_plan_day_recipe_serving_id = [
          ...new Set([...existingSub.selected_meal_plan_day_recipe_serving_id, ...s.selected_meal_plan_day_recipe_serving_id]),
        ];
        if (s.meal_plan_day_recipe_ids) {
          existingSub.meal_plan_day_recipe_ids = [
            ...new Set([...(existingSub.meal_plan_day_recipe_ids ?? []), ...s.meal_plan_day_recipe_ids]),
          ];
        }
        if (s.salad_notes?.length) {
          existingSub.salad_notes = dedupeByKey([...(existingSub.salad_notes ?? []), ...s.salad_notes], n => n.user_id);
        }
        mergeIngredients(existingSub.ingredients_needed, s.ingredients_needed);
      }
    }
  }

  return [...byRecipe.values()];
}

// ─── /portioning/summary ─────────────────────────────────────────────────────

export interface PortioningClient {
  meal_plan_day_recipe_serving_id: number;
  meal_plan_day_recipe_id: number;
  recipe_name: string | null;
  meal_type: string | null;
  delivery_date: string | null;
  delivery_slot: { id: number; start_time: string; end_time: string } | null;
  client: { id: string; name: string | null; last_name: string | null } | null;
  // Which of this client's own declared allergens this subrecipe contains —
  // alert-only, computed server-side from the same allergen data the client
  // saw when ordering. Empty when the client has none set or none match.
  client_allergens: string[];
  servings_for_client: number | null;
  portioning_status: string | null;
  weight_after_cooking: number;
  has_weight_after_cooking: boolean;
}

export interface PortioningSummary {
  subrecipe: { id: number; name: string | null };
  summary: {
    total_subrecipe_servings_for_batch: number;
    ingredients: {
      ingredient_id: number;
      name: string;
      unit: string | null;
      quantity_per_subrecipe: number;
      serving_per_unit: number;
      total_units_for_batch: number;
      total_servings_equivalent: number;
      optional: boolean | null;
    }[];
  };
  clients: PortioningClient[];
}

// ─── /packaging ───────────────────────────────────────────────────────────

export interface PackagingSubrecipe {
  subrecipe_id: number;
  subrecipe_name: string | null;
  serving_size: number | null;
  is_side_salad: boolean;
  // The client's note on this salad + the kitchen's instruction for it
  // (missing from an older backend).
  salad_note?: { comment: string; instruction: string | null } | null;
}

// How this meal's side salad differs from the recipe's standard one.
// null = the dish has no salad and none was added.
export interface PackagingSalad {
  status: "standard" | "removed" | "swapped" | "added";
  usual: string | null;   // the recipe's standard salad name(s)
  packed: string | null;  // what actually goes in this box
}

export interface PackagingRecipe {
  meal_plan_day_recipe_id: number;
  // Day the client eats this meal. Several days can share one bag (one
  // delivery night), so the board splits a client's card by this.
  eat_date?: string | null;
  meal_type: string | null;
  recipe_name: string | null;
  packaging_status: string;
  // True if this exact meal was swapped in (via the client-facing "Modify"
  // feature) — a pre-swap printed label may show the wrong macros.
  is_swapped: boolean;
  subrecipes: PackagingSubrecipe[];
  salad: PackagingSalad | null;
}

export interface PackagingClient {
  name: string | null;
  last_name: string | null;
  needs_cutlery: boolean;
  recipes: PackagingRecipe[];
}

export interface PackagingSlot {
  slot_id: number | null;
  start_time: string | null;
  end_time: string | null;
  clients: PackagingClient[];
}

export interface PackagingDay {
  delivery_date: string;
  slots: PackagingSlot[];
}

export async function getPackagingView(
  start_date: string,
  end_date: string
): Promise<PackagingDay[]> {
  const res = await fetch(`${FLASK_URL}/packaging`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ start_date, end_date }),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`packaging error ${res.status}: ${await res.text()}`);
  return res.json();
}

// ─── /deliveries/overview ───────────────────────────────────────────────────

export interface DeliveryPayment {
  amount: number | null;
  currency: string | null;
  provider: string | null;
  status: string | null;
  collect_cash: boolean;
}

export interface DeliveryRow {
  id: number;
  delivery_date: string | null;
  eat_date?: string | null; // day the client eats this delivery's meals
  status: string | null;
  delivery_slot: { id: number; start_time: string | null; end_time: string | null } | null;
  client: { id: string | null; name: string | null; last_name: string | null; phone_number: string | null } | null;
  address: string | null;
  // The client's own free-text label on this saved address (e.g. a landmark
  // or street note) — distinct from the formal geocoded `address`.
  address_label: string | null;
  maps_link: string | null;
  // false when maps_link is a text-search fallback (no real saved pin, or
  // the pin was never moved off the map picker's default center) rather than
  // a precise, verified location.
  maps_is_precise: boolean;
  needs_cutlery: boolean;
  payment: DeliveryPayment | null;
}

export async function getDeliveriesOverview(
  start_date: string,
  end_date: string
): Promise<DeliveryRow[]> {
  const res = await fetch(`${FLASK_URL}/deliveries/overview`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ start_date, end_date }),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`deliveries_overview error ${res.status}: ${await res.text()}`);
  return res.json();
}

// services/portioning_service.py returns this shape (not a plain string) when
// some but not all of the requested meal_plan_day_recipe_ids have a serving
// row for the subrecipe — a partial-batch mismatch.
export interface PortioningPartialError {
  error: string;
  missing: number[];
  extra_found: number[];
}

export async function getPortioningSummary(
  subrecipe_id: number,
  meal_plan_day_recipe_ids: number[]
): Promise<{ data?: PortioningSummary; error?: string | PortioningPartialError }> {
  const res = await fetch(`${FLASK_URL}/portioning/summary`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ subrecipe_id, meal_plan_day_recipe_ids }),
    cache: "no-store",
  });
  const json = await safeJson(res);
  if (!res.ok) return { error: json?.error ?? `portioning_summary error ${res.status}` };
  if (!json) return { error: "Unexpected response from server" };
  return { data: json };
}

// ─── /kitchen/day ────────────────────────────────────────────────────────────
// Cook list for one cook date, net of cooked batches (kitchen_batch). See
// BackEnd/mealplanner-flask/services/kitchen_service.py for the allocation rules.

export interface KitchenIngredient {
  ingredient_id: number;
  name: string;
  unit: string | null;
  quantity: number;
  is_staple: boolean;
  stored_frozen: boolean;
  thaw_hours: number | null;
}

export interface KitchenPortionPlan {
  servings: number;
  mpdr_ids: number[];
  ingredients: KitchenIngredient[];
}

export interface KitchenWindowPlan extends KitchenPortionPlan {
  through: string;
  // Late-order margin already included in servings (kitchen_settings).
  buffer: number;
  by_date: { date: string; servings: number; mpdr_ids: number[] }[];
}

export interface KitchenStockBatch {
  batch_id: number;
  cooked_on: string;
  storage: "fridge" | "freezer";
  use_by: string;
  expired: boolean;
  servings_cooked: number;
  // In the fridge/freezer right now (after deliveries since it was cooked).
  remaining: number;
  // Of `remaining`, what's spoken for by open portions from the cook date on.
  allocated_servings: number;
  // Part of allocated_servings delivered on the cook date itself.
  allocated_today_servings: number;
  allocated_mpdr_ids: number[];
  allocated_today_mpdr_ids: number[];
  // allocated_servings split per delivery date ("portion several days").
  allocated_by_date: { date: string; servings: number; mpdr_ids: number[] }[];
  unallocated: number;
  variant_note: string | null;
  notes: string | null;
}

export interface KitchenSubrecipe {
  subrecipe_id: number;
  name: string;
  instructions: string | null;
  prep_type: "cook" | "assemble" | "slice" | "ready";
  is_side_salad: boolean;
  skill: "chef" | "helper";
  equipment: "stove" | "oven" | "grill" | "none" | null;
  fridge_days: number | null;
  freezer_days: number | null;
  active_minutes: number | null;
  total_minutes: number | null;
  // Day-before job, e.g. "Marinate overnight".
  prep_ahead: string | null;
  recipes: string[];
  today: { servings: number; covered: number; mpdr_ids: number[] };
  stock: KitchenStockBatch[];
  must_cook: KitchenPortionPlan;
  suggested: KitchenWindowPlan;
  freeze: KitchenWindowPlan | null;
  comments: KitchenComment[];
  ingredients_per_serving: KitchenIngredient[];
}

export interface KitchenComment {
  user_id: string;
  name: string;
  comment: string;
  recipe_id: number | null; // null for side-salad notes
  recipe_name: string | null;
  date: string;
  servings: number;
  handling: "assembly" | "separate_pot" | "ignore" | null;
  instruction: string | null;
  decided_by: "ai" | "admin" | null;
  // This client's open servings of the subrecipe (for a separate pot).
  servings_must: number;
  servings_suggested: number;
}

export interface KitchenSettings {
  cook_days: number[]; // 0 = Sunday … 6 = Saturday
  late_order_buffer_pct: number;
}

export interface KitchenDay {
  cook_date: string;
  settings: KitchenSettings;
  // null when no cook days are set (every delivery day is a cook day).
  is_cook_day: boolean | null;
  next_planned_cook_day: string | null;
  horizon_end: string;
  // Next date after cook_date with deliveries (within the 7-day horizon).
  next_cook_date: string | null;
  subrecipes: KitchenSubrecipe[];
}

export async function getKitchenDay(date: string): Promise<KitchenDay> {
  const res = await fetch(`${FLASK_URL}/kitchen/day`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ date }),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`kitchen_day error ${res.status}: ${await res.text()}`);
  return res.json();
}

// ─── /kitchen/simple ─────────────────────────────────────────────────────────
// The simple Kitchen screen: a week of orders per subrecipe from the cook
// date, plus today's portioning ids, ingredients and client comments.

export interface KitchenSimpleComment {
  user_id: string;
  name: string;
  comment: string;
  recipe_id: number | null;
  recipe_name: string | null;
  instruction: string | null;
  // That client's servings of this subrecipe that day (missing from an older backend).
  servings?: number;
}

export interface KitchenSimpleRow {
  subrecipe_id: number;
  name: string;
  prep_type: "cook" | "assemble" | "slice" | "ready";
  is_side_salad: boolean;
  instructions: string | null;
  by_date: Record<string, number>;
  // Clients / meal boxes per day (missing from an older backend).
  people_by_date?: Record<string, number>;
  boxes_by_date?: Record<string, number>;
  today_mpdr_ids: number[];
  // Meal ids per day of the week (missing from an older backend).
  mpdr_ids_by_date?: Record<string, number[]>;
  comments: KitchenSimpleComment[];
  // Same, for the days after the cook date (missing from an older backend).
  upcoming_comments?: (KitchenSimpleComment & { date: string })[];
  ingredients_per_serving: KitchenIngredient[];
}

export interface KitchenSimpleData { cook_date: string; dates: string[]; subrecipes: KitchenSimpleRow[] }

export async function getKitchenSimple(date: string): Promise<KitchenSimpleData> {
  const res = await fetch(`${FLASK_URL}/kitchen/simple`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ date }),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`kitchen_simple error ${res.status}: ${await res.text()}`);
  return res.json();
}

export interface KitchenWeekRow {
  subrecipe_id: number;
  name: string;
  prep_type: "cook" | "assemble" | "slice" | "ready";
  skill: "chef" | "helper";
  equipment: "stove" | "oven" | "grill" | "none" | null;
  fridge_days: number | null;
  freezer_days: number | null;
  active_minutes: number | null;
  total_minutes: number | null;
  by_date: Record<string, number>;
  total: number;
}

export interface KitchenWeek {
  start: string;
  end: string;
  dates: string[];
  // Dates from here on can still take orders (48h lead time).
  open_from: string;
  settings: KitchenSettings;
  subrecipes: KitchenWeekRow[];
}

export async function getKitchenWeek(start: string): Promise<KitchenWeek> {
  const res = await fetch(`${FLASK_URL}/kitchen/week`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ start }),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`kitchen_week error ${res.status}: ${await res.text()}`);
  return res.json();
}
