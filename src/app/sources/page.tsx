import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import LegalPage, { P, Section, Ul } from "@/components/LegalPage";
import { COLORS as C } from "@/lib/theme";

const LINK = { color: C.tealDark, textDecoration: "underline" } as const;

export const metadata: Metadata = { title: "Health & nutrition sources — Akli" };

// Every number the plan builder shows (calories, activity, goal adjustment,
// protein/fat/carbs) is traced here to a published source. The results screens
// of onboarding and the change-diet wizard, and the Profile page, link to it.
// Apple guideline 1.4.1 asks for these citations to be easy to find in-app.

function Cite({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" style={LINK}>
      {children}
    </a>
  );
}

export default function SourcesPage() {
  return (
    <LegalPage title="Health & nutrition sources" updated="5 December 2026">
      <div style={{ marginTop: 24 }}>
        <P>
          Akli suggests a daily calorie and macro target to size your meals. These numbers are general estimates based on the
          published research below. They are not medical advice and do not replace a doctor or registered dietitian. If you have a
          medical condition, are pregnant or breastfeeding, are under 18, or follow a medical diet, talk to a health professional
          before following any calorie target.
        </P>
      </div>

      <Section title="Resting calories (Mifflin-St Jeor equation)">
        <P>
          We estimate the calories your body burns at rest from your sex, age, height and weight using the Mifflin-St Jeor
          equation, which reviews have found to be the most accurate common equation for healthy adults.
        </P>
        <Ul>
          <li>
            Mifflin MD, St Jeor ST, et al. A new predictive equation for resting energy expenditure in healthy individuals.{" "}
            <em>American Journal of Clinical Nutrition</em>, 1990;51(2):241–247.{" "}
            <Cite href="https://pubmed.ncbi.nlm.nih.gov/2305711/">PubMed 2305711</Cite>
          </li>
          <li>
            Frankenfield D, Roth-Yousey L, Compher C. Comparison of predictive equations for resting metabolic rate in healthy
            nonobese and obese adults: a systematic review. <em>Journal of the American Dietetic Association</em>,
            2005;105(5):775–789. <Cite href="https://pubmed.ncbi.nlm.nih.gov/15883556/">PubMed 15883556</Cite>
          </li>
        </Ul>
      </Section>

      <Section title="Activity level">
        <P>
          Your resting calories are multiplied by an activity factor (1.2 to 1.6) based on the level you choose, following the
          physical activity level (PAL) approach to daily energy needs. We use conservative factors so the estimate does not
          overshoot.
        </P>
        <Ul>
          <li>
            FAO/WHO/UNU. <em>Human energy requirements: report of a joint FAO/WHO/UNU expert consultation</em>. Rome, 2004.{" "}
            <Cite href="https://www.fao.org/4/y5686e/y5686e00.htm">fao.org</Cite>
          </li>
        </Ul>
      </Section>

      <Section title="Goal adjustment">
        <P>
          For weight loss we subtract 500 kcal a day, a moderate deficit in line with clinical guidance (about 0.5 kg a week).
          For muscle gain we add 300 kcal a day. We never suggest fewer than 900 kcal a day.
        </P>
        <Ul>
          <li>
            National Heart, Lung, and Blood Institute (NIH). <em>Clinical Guidelines on the Identification, Evaluation, and
            Treatment of Overweight and Obesity in Adults</em>, 1998.{" "}
            <Cite href="https://www.ncbi.nlm.nih.gov/books/NBK2003/">NCBI Bookshelf NBK2003</Cite>
          </li>
          <li>
            Iraki J, Fitschen P, Espinar S, Helms E. Nutrition recommendations for bodybuilders in the off-season: a narrative
            review. <em>Sports</em>, 2019;7(7):154.{" "}
            <Cite href="https://pubmed.ncbi.nlm.nih.gov/31247944/">PubMed 31247944</Cite>
          </li>
        </Ul>
      </Section>

      <Section title="Protein, carbs and fat">
        <P>
          Protein is set at 1.6 to 2.0 g per kg of body weight depending on the diet you choose, fat at 0.65 to 1.0 g per kg, and
          carbs fill the rest of your calories. Fat never goes below 20% of your calories. When you enter calories yourself, we split them by percentage, and those
          splits stay within the ranges the Institute of Medicine recommends for adults: 10–35% of calories from protein, 20–35%
          from fat and 45–65% from carbs.
        </P>
        <Ul>
          <li>
            Jäger R, Kerksick CM, Campbell BI, et al. International Society of Sports Nutrition position stand: protein and
            exercise. <em>Journal of the International Society of Sports Nutrition</em>, 2017;14:20.{" "}
            <Cite href="https://pubmed.ncbi.nlm.nih.gov/28642676/">PubMed 28642676</Cite>
          </li>
          <li>
            Morton RW, Murphy KT, McKellar SR, et al. A systematic review, meta-analysis and meta-regression of the effect of
            protein supplementation on resistance training-induced gains in muscle mass and strength in healthy adults.{" "}
            <em>British Journal of Sports Medicine</em>, 2018;52(6):376–384.{" "}
            <Cite href="https://pubmed.ncbi.nlm.nih.gov/28698222/">PubMed 28698222</Cite>
          </li>
          <li>
            Institute of Medicine. <em>Dietary Reference Intakes for Energy, Carbohydrate, Fiber, Fat, Fatty Acids, Cholesterol,
            Protein, and Amino Acids</em>. National Academies Press, 2005.{" "}
            <Cite href="https://nap.nationalacademies.org/catalog/10490">nap.nationalacademies.org</Cite>
          </li>
        </Ul>
      </Section>

      <Section title="Food nutrition data">
        <P>
          Calories and macros for foods you log come from public food databases, or from our own recipes weighed in our kitchen.
        </P>
        <Ul>
          <li>
            U.S. Department of Agriculture, Agricultural Research Service. <em>FoodData Central</em>.{" "}
            <Cite href="https://fdc.nal.usda.gov/">fdc.nal.usda.gov</Cite>
          </li>
          <li>
            <em>Open Food Facts</em>, the open food products database.{" "}
            <Cite href="https://world.openfoodfacts.org/">openfoodfacts.org</Cite>
          </li>
        </Ul>
      </Section>

      <Section title="Questions">
        <P>
          Not sure your target is right for you? Akli checks in over WhatsApp to adjust it with you, and you can always enter your
          own numbers from your <Link href="/profile" style={LINK}>Profile</Link>. See also our <Link href="/terms" style={LINK}>Terms of Use</Link>.
        </P>
      </Section>
    </LegalPage>
  );
}
