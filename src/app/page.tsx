import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import AkliApp from "@/components/AkliApp";

export default async function RootPage({
  searchParams,
}: {
  searchParams: Promise<{ code?: string; start?: string }>;
}) {
  const params = await searchParams;

  // Supabase password-reset links land here with ?code= — forward to reset page
  if (params.code) {
    redirect(`/reset-password?code=${params.code}`);
  }

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (user) {
    // Go straight to the screen /home would send them on to, so opening the
    // app costs one page load instead of two (/ -> /home -> /log-food).
    const { data: profile } = await supabase
      .from("user")
      .select("role, home_screen_default")
      .eq("id", user.id)
      .maybeSingle();
    const p = profile as { role: string | null; home_screen_default: string | null } | null;
    if (p?.role === "admin") redirect("/admin");
    if (p?.home_screen_default === "log_food") redirect("/log-food");
    redirect("/home");
  }

  // Everyone starts on the first onboarding step (goal). The old in-app
  // landing screen was removed 2026-12-04: of the visitors who only saw it,
  // 3% went on to pick a goal. The goal step shows the dishes, the
  // flexibility and two sign-in links. ?start=onboarding from the marketing
  // site still works; it now only tags the source in analytics.
  return <AkliApp initialScreen="onboarding" />;
}
