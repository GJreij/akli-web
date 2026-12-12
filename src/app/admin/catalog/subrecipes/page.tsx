import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import type { Database } from "@/lib/supabase/types";
import { PageHeader, Section, inputStyle, th, td, C } from "@/components/admin/ui";
import SubmitButton from "@/components/admin/SubmitButton";
import { createSubrecipe } from "./actions";

type Subrecipe = Pick<Database["public"]["Tables"]["subrecipe"]["Row"], "id" | "name" | "prep_time" | "kcal" | "freezable" | "max_serving"> & { serving_step?: number | null };

function stepLabel(step: number | null | undefined) {
  if (step == null) return "Standard";
  if (step === 0) return "Open";
  if (step === 1) return "Whole";
  if (step === 0.5) return "Half cups";
  return `Steps of ${step}`;
}

export default async function SubrecipesPage({ searchParams }: { searchParams: Promise<{ q?: string; step?: string }> }) {
  const { q, step } = await searchParams;
  const supabase = await createClient();

  let query = supabase.from("subrecipe").select("id,name,prep_time,kcal,freezable,max_serving,serving_step").order("name");
  if (q) query = query.ilike("name", `%${q}%`);
  if (step === "standard") query = query.is("serving_step", null);
  else if (step === "whole") query = query.eq("serving_step", 1);
  else if (step === "cups") query = query.eq("serving_step", 0.5);
  else if (step === "open") query = query.eq("serving_step", 0);
  const { data } = await query;
  const subrecipes = (data ?? []) as Subrecipe[];

  return (
    <div style={{ padding: "16px 20px 60px" }}>
      <div style={{ maxWidth: 760, margin: "0 auto" }}>
        <PageHeader title="Subrecipes" right={<span style={{ fontSize: 12, color: C.light }}>{subrecipes.length} total</span>} />

        <form style={{ marginBottom: 12 }}>
          <div style={{ display: "flex", gap: 8 }}>
            <input name="q" defaultValue={q ?? ""} placeholder="Search by name…" style={{ ...inputStyle, flex: 1 }} />
            <select name="step" defaultValue={step ?? ""} aria-label="Servings in a plan" style={{ ...inputStyle, flex: "0 0 170px" }}>
              <option value="">All servings types</option>
              <option value="standard">Standard</option>
              <option value="whole">Whole servings</option>
              <option value="cups">Half cups</option>
              <option value="open">Open amount</option>
            </select>
            <SubmitButton pendingText="…" style={{ background: C.primary, color: C.white, border: "none", borderRadius: 8, padding: "8px 14px", fontSize: 12.5, fontWeight: 600, cursor: "pointer" }}>Filter</SubmitButton>
          </div>
        </form>

        <Section title="Add subrecipe">
          <form action={createSubrecipe} style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            <input name="name" placeholder="Name" required style={{ ...inputStyle, flex: "1 1 200px" }} />
            <input name="prep_time" placeholder="Prep time" style={{ ...inputStyle, flex: "0 1 120px" }} />
            <select name="prep_type" defaultValue="cook" aria-label="Kitchen type" style={{ ...inputStyle, flex: "1 1 260px" }}>
              <option value="cook">Cook: with heat (stove, oven, grill)</option>
              <option value="assemble">Make, no heat: sauces, spreads, dressings, salads</option>
              <option value="slice">Slice &amp; portion: one ingredient (cold cuts, cheese, fruit, veg)</option>
              <option value="ready">Bought: just portion (bread, yogurt, hummus)</option>
            </select>
            <SubmitButton
              pendingText="Creating…"
              style={{ background: C.primary, color: C.white, border: "none", borderRadius: 8, padding: "8px 16px", fontSize: 12.5, fontWeight: 600, cursor: "pointer" }}
            >
              Create & open
            </SubmitButton>
          </form>
          <p style={{ margin: "8px 0 0", fontSize: 11.5, color: C.light }}>Opens the new subrecipe so you can add ingredients, macros and kitchen details (fridge/freezer days). The type decides where it shows in Kitchen Day.</p>
        </Section>

        <Section>
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  <th style={th}>Name</th>
                  <th style={th}>Prep time</th>
                  <th style={th}>kcal</th>
                  <th style={th}>Freezable</th>
                  <th style={th}>Max serving</th>
                  <th style={th}>Servings</th>
                </tr>
              </thead>
              <tbody>
                {subrecipes.length === 0 ? (
                  <tr><td style={td} colSpan={6}>No subrecipes found.</td></tr>
                ) : subrecipes.map(s => (
                  <tr key={s.id}>
                    <td style={td}>
                      <Link href={`/admin/catalog/subrecipes/${s.id}`} style={{ color: C.primary, fontWeight: 600, textDecoration: "none" }}>
                        {s.name}
                      </Link>
                    </td>
                    <td style={{ ...td, color: C.muted }}>{s.prep_time ?? "—"}</td>
                    <td style={{ ...td, color: C.muted }}>{s.kcal ?? "—"}</td>
                    <td style={{ ...td, color: C.muted }}>{s.freezable ? "Yes" : "No"}</td>
                    <td style={{ ...td, color: C.muted }}>{s.max_serving ?? "—"}</td>
                    <td style={{ ...td, color: s.serving_step == null ? C.light : C.muted }}>{stepLabel(s.serving_step)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
      </div>
    </div>
  );
}
