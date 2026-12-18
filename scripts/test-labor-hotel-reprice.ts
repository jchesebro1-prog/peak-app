/**
 * #393 — the one-time "hotel per person" re-price of draft estimates (src/lib/estimate-reprice/labor-hotel.ts,
 * repriceDraftHotelLines in stores/quotes.ts, scripts/reprice-labor-hotel.ts).
 * Run alone: PGLITE_PATH=<an empty temp dir> npx tsx scripts/test-labor-hotel-reprice.ts
 */
import { readFileSync } from "node:fs";
import { seeded } from "@/db";
import type { SpecItem, SpecSection } from "@/app/(app)/estimator/types";
import { buildLaborItems, computeLabor, totals, preTaxTotal } from "@/app/(app)/estimator/pricing";
import { DEFAULT_BONUS_RATES } from "@/lib/estimate-bonus/flags";
import { parseRoomBasis, repriceDraftHotel, repriceSectionHotel } from "@/lib/estimate-reprice/labor-hotel";
import { deriveEstimatorSections } from "@/lib/estimate-reprice/derive";
import { create, get, repriceDraftHotelLines, update } from "@/lib/stores/quotes";

let pass = 0;
let fail = 0;
const ok = (c: unknown, m: string) => {
  if (c) pass++;
  else {
    fail++;
    console.log("FAIL", m);
  }
};

const it = (id: number, extra: Partial<SpecItem>): SpecItem => ({ id, sku: "X-" + id, desc: "Line " + id, qty: 1, unit: "lot", cost: 100, price: 150, ...extra });
/** A mobilization as Configure labor stored it before #392: 3 crew, 4 nights, 2 rooms at $140, labor marked up 30%. */
const rawSec = (hotel: Partial<SpecItem> = {}): SpecSection =>
  ({
    id: "s1",
    name: "Rigging",
    kind: "materials",
    mfr: "",
    freightPct: 10,
    items: [
      it(1, { sku: "TRUSS", desc: "Truss", unit: "ea", cost: 1000, price: 1500 }),
      it(2, { sku: "LAB-RIG-2", desc: "Mobilization 1 — Rigging", cost: 4000, price: 5200, labor: true, noFreight: true, laborMobKey: "lg1:0", mob: { type: "Mobilization 1", days: 4, crew: 3, discipline: "Rigging" } }),
      it(3, { sku: "LAB-HTL-3", desc: "Hotel — Mobilization 1", cost: 1120, price: 1456, labor: true, noFreight: true, laborTravel: "hotel", laborMobKey: "lg1:0", internalNote: "2 rooms × 4 nights × $140", ...hotel }),
    ],
  }) as SpecSection;
const CTX = { source: "estimator", quoteType: "system", status: "draft" };
const sec = (hotel: Partial<SpecItem> = {}): SpecSection => deriveEstimatorSections(CTX, [rawSec(hotel)], {}, DEFAULT_BONUS_RATES)[0];
const hotelOf = (s: SpecSection) => s.items.find((x) => x.laborTravel === "hotel")!;

async function main() {
  // ---- pure ----
  ok(JSON.stringify(parseRoomBasis("2 rooms × 4 nights × $140")) === JSON.stringify({ rooms: 2, nights: 4, nightsText: "4 nights", rate: 140, rateText: "$140" }) &&
    parseRoomBasis("1 room × 1 night × $1,139.50")?.rate === 1139.5 && parseRoomBasis("3 people × 4 nights × $140") === null && parseRoomBasis(undefined) === null,
    "#393 basis: reads rooms × nights × rate (one or many, a comma'd rate); a per-person basis is not a room basis");
  const r1 = repriceSectionHotel(sec());
  const h1 = hotelOf(r1.section);
  ok(r1.count === 1 && h1.cost === 1680 && h1.price === 2184 && h1.internalNote === "3 people × 4 nights × $140" && r1.skipped.length === 0,
    "#393 line: 2 rooms × 4 × $140 (1,120) → 3 people × 4 × $140 (1,680), sell keeps the line's own 30% markup (2,184)");
  const input = sec();
  const r1b = repriceSectionHotel(input);
  ok(hotelOf(input).cost === 1120 && hotelOf(input).internalNote === "2 rooms × 4 nights × $140" && r1b.section.items[1] === input.items[1],
    "#393 line: the input is not mutated and the mobilization line is the same object");
  const again = repriceSectionHotel(r1.section);
  ok(again.count === 0 && again.section === r1.section && again.skipped.length === 0, "#393 line: a per-person hotel line is left as it is, and is not reported as skipped");
  ok(repriceSectionHotel(rawSec()).count === 1, "#393 line: works on a section with no ACCTs lines too");
  const edited = repriceSectionHotel(sec({ cost: 999, price: 1300 }));
  ok(edited.count === 0 && edited.skipped.length === 1 && /by hand/.test(edited.skipped[0].reason), "#393 skip: a hand-edited hotel cost is left alone and reported");
  const noMob = repriceSectionHotel(sec({ laborMobKey: "other" }));
  ok(noMob.count === 0 && /mobilization/.test(noMob.skipped[0]?.reason || ""), "#393 skip: no mobilization line to read the crew from");
  const mismatch = repriceSectionHotel(sec({ internalNote: "3 rooms × 4 nights × $140", cost: 1680 }));
  ok(mismatch.count === 0 && /do not match/.test(mismatch.skipped[0]?.reason || ""), "#393 skip: rooms that do not match ⌈crew ÷ 2⌉ are left alone");

  // An even crew built by the real builder before and after #392: the re-price lands on what Configure labor now builds.
  const rate = (sku: string) => ({ "RIG-LBR": 60, "RIG-SUP": 70, "RIG-OT": 90, "TVL-MIL": 0.7, "TVL-HTL": 140, "TVL-FOD": 70 } as Record<string, number>)[sku] ?? 0;
  let n = 100;
  const built = buildLaborItems(computeLabor({ discipline: "RIG", margin: "25", mobs: [{ name: "", people: "4", days: "3", tripType: "travel", milesRT: "100", hoursPerDay: "8" }] } as never, rate), "Rigging", () => n++, "lg9");
  const htlNow = built.find((x) => x.laborTravel === "hotel")!;
  const asBefore = built.map((x) => (x.laborTravel === "hotel" ? { ...x, cost: 2 * 3 * 140, price: Math.round(2 * 3 * 140 * 1.25 * 100) / 100, internalNote: "2 rooms × 3 nights × $140" } : x));
  const rb = repriceSectionHotel({ id: "s9", name: "R", kind: "materials", mfr: "", items: asBefore } as unknown as SpecSection);
  const htlAfter = hotelOf(rb.section);
  ok(htlNow.cost === 1680 && htlAfter.cost === htlNow.cost && htlAfter.price === htlNow.price && htlAfter.internalNote === htlNow.internalNote,
    "#393 line: a per-room line from the real builder re-prices to exactly what Configure labor builds now (4 people × 3 nights × $140)");

  const draft = { status: "draft", source: "estimator", quoteType: "system", spec: { sections: [sec()] } };
  const d1 = repriceDraftHotel(draft, DEFAULT_BONUS_RATES);
  ok(!!d1?.sections && d1.count === 1 && d1.value === Math.round(preTaxTotal(totals(d1.sections))) && d1.value > Math.round(preTaxTotal(totals([sec()]))),
    "#393 draft: re-derived as a save would — the stored value is the new pre-tax total, higher than before");
  ok(["sent", "won", "lost"].every((status) => repriceDraftHotel({ ...draft, status }, DEFAULT_BONUS_RATES) === null) && repriceDraftHotel({ ...draft, status: "" }, DEFAULT_BONUS_RATES) !== null,
    "#393 draft only: a sent, won or lost estimate is never re-priced; an empty status is a draft");
  const none = repriceDraftHotel({ ...draft, spec: { sections: d1!.sections } }, DEFAULT_BONUS_RATES);
  ok(repriceDraftHotel({ ...draft, spec: null }, DEFAULT_BONUS_RATES) === null && !!none && none.sections === null && none.count === 0,
    "#393 draft: no sections is no result; nothing left to re-price writes nothing");

  // ---- the store writer, on a throwaway database ----
  await seeded();
  const d = await create({ name: "Draft with hotel", source: "estimator", quoteType: "system", spec: { sections: [sec()] }, value: Math.round(preTaxTotal(totals([sec()]))) });
  const s = await create({ name: "Sent with hotel", source: "estimator", quoteType: "system", spec: { sections: [sec()] }, value: 1 });
  await update(s.id, { status: "sent" } as never);
  const sentBefore = JSON.stringify((await get(s.id))?.spec);
  const w = await repriceDraftHotelLines(d.id, DEFAULT_BONUS_RATES);
  const dAfter = await get(d.id);
  const secs = (dAfter?.spec as { sections: SpecSection[] }).sections;
  ok(!!w && w.count === 1 && w.before === d.value && dAfter!.value > d.value && hotelOf(secs[0]).cost === 1680 && dAfter!.updatedAt >= d.updatedAt,
    "#393 store: a draft is re-priced under the row lock — hotel is per person and the stored value rises");
  ok((await repriceDraftHotelLines(d.id, DEFAULT_BONUS_RATES)) === null, "#393 store: running it again writes nothing");
  ok((await repriceDraftHotelLines(s.id, DEFAULT_BONUS_RATES)) === null && JSON.stringify((await get(s.id))?.spec) === sentBefore, "#393 store: a sent estimate is never touched");

  // ---- source: the script reports by default and guards a hosted write ----
  const src = readFileSync("scripts/reprice-labor-hotel.ts", "utf8");
  const pkg = readFileSync("package.json", "utf8");
  ok(src.includes('args.includes("--commit")') && src.includes("requireHostedConfirmation(hosted, args)") && src.includes("markQuotePdfStale(") && pkg.includes('"labor-hotel:reprice": "tsx scripts/reprice-labor-hotel.ts"'),
    "#393 script: report only without --commit, a hosted write needs --yes, a changed draft's PDF is marked stale");

  console.log(`${pass} PASS, ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
