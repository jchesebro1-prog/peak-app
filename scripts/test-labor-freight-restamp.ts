/**
 * #391 — the one-time "no freight on labor" re-stamp of draft estimates (src/lib/estimate-reprice/labor-freight.ts,
 * restampLaborFreight in stores/quotes.ts, scripts/restamp-labor-freight.ts).
 * Run alone: PGLITE_PATH=<an empty temp dir> npx tsx scripts/test-labor-freight-restamp.ts
 */
import { readFileSync } from "node:fs";
import { seeded } from "@/db";
import type { SpecItem, SpecSection } from "@/app/(app)/estimator/types";
import { systemFreight, totals, preTaxTotal } from "@/app/(app)/estimator/pricing";
import { DEFAULT_BONUS_RATES } from "@/lib/estimate-bonus/flags";
import { restampDraftLaborFreight, stampLaborNoFreight } from "@/lib/estimate-reprice/labor-freight";
import { deriveEstimatorSections } from "@/lib/estimate-reprice/derive";
import { create, get, restampLaborFreight, update } from "@/lib/stores/quotes";

let pass = 0;
let fail = 0;
const ok = (c: unknown, m: string) => {
  if (c) pass++;
  else {
    fail++;
    console.log("FAIL", m);
  }
};

const it = (id: number, extra: Partial<SpecItem>): SpecItem => ({ id, sku: "X-" + id, desc: "Line " + id, qty: 1, unit: "ea", cost: 100, price: 150, ...extra });
const rawSec = (): SpecSection =>
  ({
    id: "s1",
    name: "Rigging",
    kind: "materials",
    mfr: "",
    freightPct: 10,
    items: [
      it(1, { sku: "TRUSS", desc: "Truss", cost: 1000, price: 1500 }),
      it(2, { sku: "LAB-RIG-2", desc: "Mobilization 1 — Rigging", cost: 4000, price: 5200, labor: true }),
      it(3, { sku: "LAB-MIL-3", desc: "Mileage — Mobilization 1", cost: 300, price: 390, labor: true, laborTravel: "mileage" }),
      it(4, { sku: "VQ", desc: "Vendor quote incl. freight", cost: 500, price: 650, noFreight: true }),
    ],
  }) as SpecSection;
/** As a draft is stored: saved before #389, so its ACCTs lines were derived with freight on labor. */
const CTX = { source: "estimator", quoteType: "system", status: "draft" };
const sec = (): SpecSection => deriveEstimatorSections(CTX, [rawSec()], {}, DEFAULT_BONUS_RATES)[0];

async function main() {
  // ---- pure ----
  const s0 = [sec()];
  const st = stampLaborNoFreight(s0);
  ok(st.count === 2 && st.sections[0].items.filter((x) => x.labor && !x.bonus).every((x) => x.noFreight === true) && st.sections[0].items[0].noFreight === undefined && s0[0].items[1].noFreight === undefined,
    "#391 stamp: every labor line gets noFreight, equipment keeps freight, and the input is not mutated");
  ok(stampLaborNoFreight(st.sections).sections === st.sections && stampLaborNoFreight(st.sections).count === 0, "#391 stamp: nothing left to stamp returns the same array");
  ok(systemFreight(s0[0]) === 530 && systemFreight(st.sections[0]) === 100 && s0[0].items.some((x) => x.bonus === "package"), "#391 stamp: freight falls from 10% of 5,300 (530.00) to 10% of the truss alone (100.00)");
  const draft = { status: "draft", source: "estimator", quoteType: "system", spec: { sections: s0 } };
  const r = restampDraftLaborFreight(draft, DEFAULT_BONUS_RATES);
  ok(!!r && r.count === 2 && r.value === Math.round(preTaxTotal(totals(r.sections))) && r.value < Math.round(preTaxTotal(totals(s0))),
    "#391 draft: re-derived as a save would — the stored value is the new pre-tax total, lower than before");
  ok(!!r && r.sections[0].items.some((x) => x.bonus === "estimator") && r.sections[0].items.some((x) => x.bonus === "package"),
    "#391 draft: the ACCTs lines are re-derived (the 2% follows the lower freight)");
  ok(["sent", "won", "lost"].every((status) => restampDraftLaborFreight({ ...draft, status }, DEFAULT_BONUS_RATES) === null) && restampDraftLaborFreight({ ...draft, status: "" }, DEFAULT_BONUS_RATES) !== null,
    "#391 draft only: a sent, won or lost estimate is never re-stamped; an empty status is a draft");
  ok(restampDraftLaborFreight({ ...draft, spec: null }, DEFAULT_BONUS_RATES) === null && restampDraftLaborFreight({ ...draft, spec: { sections: st.sections } }, DEFAULT_BONUS_RATES) === null,
    "#391 draft: no sections, or nothing left to stamp, is no change");

  // ---- the store writer, on a throwaway database ----
  await seeded();
  const d = await create({ name: "Draft with labor", source: "estimator", quoteType: "system", spec: { sections: [sec()] }, value: Math.round(preTaxTotal(totals([sec()]))) });
  const s = await create({ name: "Sent with labor", source: "estimator", quoteType: "system", spec: { sections: [sec()] }, value: 1 });
  await update(s.id, { status: "sent" } as never);
  const sentBefore = JSON.stringify((await get(s.id))?.spec);
  const w = await restampLaborFreight(d.id, DEFAULT_BONUS_RATES);
  const dAfter = await get(d.id);
  const secs = (dAfter?.spec as { sections: SpecSection[] }).sections;
  ok(!!w && w.count === 2 && w.before === d.value && dAfter!.value < d.value && secs[0].items.filter((x) => x.labor && !x.bonus).every((x) => x.noFreight === true),
    "#391 store: a draft is re-stamped under the row lock — labor carries noFreight and the stored value drops");
  ok((await restampLaborFreight(d.id, DEFAULT_BONUS_RATES)) === null, "#391 store: running it again writes nothing");
  ok((await restampLaborFreight(s.id, DEFAULT_BONUS_RATES)) === null && JSON.stringify((await get(s.id))?.spec) === sentBefore, "#391 store: a sent estimate is never touched");

  // ---- source: the script reports by default and guards a hosted write ----
  const src = readFileSync("scripts/restamp-labor-freight.ts", "utf8");
  const pkg = readFileSync("package.json", "utf8");
  ok(src.includes('args.includes("--commit")') && src.includes("requireHostedConfirmation(hosted, args)") && src.includes("markQuotePdfStale(") && pkg.includes('"labor-freight:restamp": "tsx scripts/restamp-labor-freight.ts"'),
    "#391 script: report only without --commit, a hosted write needs --yes, a changed draft's PDF is marked stale");

  console.log(`${pass} PASS, ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
