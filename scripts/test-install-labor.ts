/**
 * #380 — install labor rates moved from the catalog's Labor parts to Estimating Rules → Install labor
 * (blob `install_labor_rates`, src/lib/install-labor-rates.ts + src/lib/stores/pricing.ts).
 *
 * `installLaborPureChecks` runs inside the main spec harness. `installLaborDbChecks` rewrites catalog Labor rows
 * and the rates blob, so it runs in its OWN process on a scratch datadir: `npm run test:install-labor`
 * (chained from `npm run test:specs`).
 */
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { getDb, seeded, withTransaction } from "@/db";
import { blobs } from "@/db/schema";
import {
  INSTALL_LABOR_HIDDEN_DISCIPLINES,
  INSTALL_LABOR_RATE_DEFAULTS,
  INSTALL_LABOR_RATE_ROWS,
  INSTALL_LABOR_RATES_BLOB,
  INSTALL_LABOR_SEED_STAMP,
  installLaborRateId,
  installLaborRatesFrom,
  installLaborResetPatch,
  installLaborSeedPatch,
} from "@/lib/install-labor-rates";
import { DISC_LABEL, LABOR_RATES_FALLBACK } from "@/app/(app)/estimator/estimator-data";
import { buildLaborItems, computeLabor, makeLaborRate, rateSource } from "@/app/(app)/estimator/pricing";
import type { LaborDraft } from "@/app/(app)/estimator/types";
import type { SpecItem, SpecSection } from "@/app/(app)/estimator/types";
import { rankCatalogParts } from "@/app/(app)/estimator/catalog-rank";
import { isInternalCategory } from "@/lib/catalog-internal";
import { PRICING_RULE_STAMPS_BLOB, changedRateIds, ruleActor, ruleStampOf, ruleStampsFrom, stampDateTime, stampFor, stampLine } from "@/lib/pricing-rule-stamps";
import { repriceLineSku, repriceSections } from "@/lib/estimate-reprice/rules";
import {
  GROUPS,
  exportCSV,
  exportJSON,
  getInstallLaborRates,
  getRuleStamps,
  getTravelRates,
  isDefault,
  resetAll,
  resetValue,
  setInstallLaborRates,
  setValue,
  value,
  type RateEntry,
} from "@/lib/stores/pricing";
import { byCategory, get as catalogGet, remove as catalogRemove, upsert as catalogUpsert } from "@/lib/stores/catalog";

type Ok = (cond: boolean, msg: string) => void;

/** The 22 rates exactly as the Estimator's fallback map held them before #380 — a literal, so a changed default fails here. */
const EXPECTED: Record<string, number> = {
  "RIG-LBR": 50, "RIG-OT": 75, "RIG-SUP": 75,
  "LIG-LBR": 45, "LIG-OT": 60, "LIG-SUP": 75,
  "AUD-LBR": 48, "AUD-OT": 70, "AUD-SUP": 72,
  "VID-LBR": 48, "VID-OT": 70, "VID-SUP": 72,
  "OTH-LBR": 50, "OTH-OT": 75, "OTH-SUP": 75,
  "SHP-PM": 90, "SHP-IN": 40, "DRF-SUB": 50,
  "TVL-MIL": 1, "TVL-HTL": 140, "TVL-FOD": 70,
  "EQP-LIFT": 750,
};
const SKUS = Object.keys(EXPECTED);
/** #381: Video keeps its rates but has no Estimating Rules row. */
const HIDDEN = ["VID-LBR", "VID-OT", "VID-SUP"];
const SHOWN = SKUS.filter((s) => !HIDDEN.includes(s));
const ACTOR = { id: "u1", name: "Jeff Tester" };
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const src = (rel: string) => readFileSync(rel, "utf8");

const DRAFT: LaborDraft = {
  discipline: "RIG",
  margin: "43",
  mobs: [
    { name: "Install", nameCustom: false, tripType: "travel", tripAuto: false, people: "4", days: "6", hoursPerDay: "10", otHrs: "", sup: true, milesRT: "320", lift: true, comments: "", internalNote: "" } as LaborDraft["mobs"][number],
    { name: "Site Visit", nameCustom: false, tripType: "local", tripAuto: false, people: "2", days: "1", hoursPerDay: "8", otHrs: "", sup: false, milesRT: "40", lift: false, comments: "", internalNote: "" } as LaborDraft["mobs"][number],
  ],
  pmHrs: "",
  pmAuto: true,
  shopHrs: "6",
  drfHrs: "",
  drfAuto: true,
  misc: "125",
};

export function installLaborPureChecks(ok: Ok): void {
  /* --- the registry rows are the fallback map, exactly --- */
  ok(same(LABOR_RATES_FALLBACK, EXPECTED) && LABOR_RATES_FALLBACK === INSTALL_LABOR_RATE_DEFAULTS,
    "#380: LABOR_RATES_FALLBACK is still exported from estimator-data.ts, is the pure module's map, and holds the same 22 rates as before");
  const rowSkus = INSTALL_LABOR_RATE_ROWS.map((r) => r.sku);
  ok(SHOWN.length === 19 && same(rowSkus, SHOWN) && rowSkus.every((s) => s in LABOR_RATES_FALLBACK),
    "#381: the Install labor rows are 19 — every row SKU is in the fallback map, one each, in map order");
  ok(same(SKUS.filter((s) => !rowSkus.includes(s)), HIDDEN) && same(INSTALL_LABOR_HIDDEN_DISCIPLINES, ["VID"]),
    "#381: the only fallback SKUs without a row are the three Video ones");
  const group = GROUPS.find((g) => g.key === "labor");
  const rates = (group?.items ?? []).filter((it): it is RateEntry => it.kind === "rate");
  ok(!!group && group.label === "Install labor" && group.live === true && rates.length === SHOWN.length && !GROUPS.some((g) => g.items.some((it) => /VID-/.test(it.id))),
    "#381: Estimating Rules has a live 'Install labor' group with one rate row per shown SKU and no Video row anywhere");
  ok(rates.every((it, i) => it.id === installLaborRateId(SHOWN[i]) && it.key === SHOWN[i] && it.def === EXPECTED[SHOWN[i]] && it.store === "labor" && !it.ref && !it.pctStored),
    "#380: every Install labor row is store:'labor', keyed by its rate SKU, defaulting to the fallback value, live (not reference) and never percent-stored");
  ok(rates.every((it) => it.min === 0 && it.def <= it.max && it.step > 0 && !!it.label && !!it.unit && !!it.help),
    "#380: every Install labor row has a label, unit, help and a 0…max range that holds its default");
  const unitOf = (sku: string) => rates.find((it) => it.key === sku)?.unit;
  ok(SHOWN.filter((s) => /-(LBR|OT|SUP)$/.test(s) || s.startsWith("SHP-") || s === "DRF-SUB").every((s) => unitOf(s) === "$/hr") &&
     unitOf("TVL-MIL") === "$/mi" && unitOf("TVL-HTL") === "$/night" && unitOf("TVL-FOD") === "$/day" && unitOf("EQP-LIFT") === "$/rental",
    "#380: units — $/hr for crew and shop rates, $/mi, $/night, $/day and $/rental for travel and the lift");
  ok(DISC_LABEL.VID === "Video" && Object.keys(DISC_LABEL).filter((d) => d !== "VID").every((d) => ["LBR", "OT", "SUP"].every((r) => rates.some((it) => it.key === `${d}-${r}` && it.label.startsWith(DISC_LABEL[d] + " — ")))),
    "#381: each shown discipline has installer / overtime / supervisor rows labelled from DISC_LABEL (DISC_LABEL still names Video)");
  const allIds = GROUPS.flatMap((g) => g.items.map((it) => it.id));
  ok(new Set(allIds).size === allIds.length, "#380: no Estimating Rules id collides with another");

  /* --- the pure seed --- */
  const seed = installLaborSeedPatch({}, { "RIG-LBR": 61.5, "TVL-MIL": 0.7, "SHP-IN": 0, "LIG-OT": -5, "AUD-SUP": NaN, "VID-OT": null, "OTH-OT": "82.5", "RIG-OT": "abc", "RIG-SUP": Infinity, "NOT-A-RATE": 999 })!;
  ok(seed["RIG-LBR"] === 61.5 && seed["TVL-MIL"] === 0.7 && seed["SHP-IN"] === 0 && seed["OTH-OT"] === 82.5,
    "#380 seed: a catalog cost wins when it is finite and ≥ 0 (a changed cost, a fraction, zero, a numeric string)");
  ok(seed["LIG-OT"] === 60 && seed["AUD-SUP"] === 72 && seed["VID-OT"] === 70 && seed["RIG-OT"] === 75 && seed["RIG-SUP"] === 75 && seed["EQP-LIFT"] === 750,
    "#380 seed: a negative, NaN, null, non-numeric, infinite or missing catalog cost falls to the default");
  ok(seed[INSTALL_LABOR_SEED_STAMP] === true && Object.keys(seed).length === SKUS.length + 1 && !("NOT-A-RATE" in seed),
    "#380 seed: the patch is the 22 rates plus the stamp — a Labor part outside the list is ignored");
  ok(installLaborSeedPatch(seed, { "RIG-LBR": 999 }) === null, "#380 seed: a stamped blob is never seeded again");
  ok(installLaborSeedPatch({ "RIG-LBR": 80 }, { "RIG-LBR": 61.5 })!["RIG-LBR"] === 80, "#380 seed: a value already stored is kept over the catalog cost");
  const resolved = installLaborRatesFrom(seed);
  ok(same(Object.keys(resolved), SKUS) && resolved["RIG-LBR"] === 61.5 && !(INSTALL_LABOR_SEED_STAMP in resolved),
    "#380: the resolved rates are exactly the 22 SKUs — the stamp never leaks into the map");
  ok(same(installLaborRatesFrom(null), EXPECTED) && same(installLaborRatesFrom({ "RIG-LBR": null, "RIG-OT": -1, "RIG-SUP": "x" }), EXPECTED),
    "#380: an absent blob, a cleared key or a bad stored value reads as the default");
  const reset = installLaborResetPatch();
  ok(same(Object.keys(reset), SHOWN) && SHOWN.every((s) => reset[s] === EXPECTED[s]) && !(INSTALL_LABOR_SEED_STAMP in reset),
    "#381: the reset patch is the default of every SHOWN rate — a hidden Video rate keeps its stored value");
  const vidDraft: LaborDraft = { ...DRAFT, discipline: "VID" };
  const vidRates = installLaborRatesFrom(installLaborSeedPatch({}, { "VID-LBR": 81, "VID-OT": 120, "VID-SUP": 95 }));
  ok(vidRates["VID-LBR"] === 81 && makeLaborRate(vidRates).source!("VID-OT") === "rules" &&
     computeLabor(vidDraft, makeLaborRate(vidRates)).totalCost === computeLabor(vidDraft, makeLaborRate({ ...EXPECTED, "VID-LBR": 81, "VID-OT": 120, "VID-SUP": 95 })).totalCost &&
     computeLabor(vidDraft, makeLaborRate(vidRates)).totalCost !== computeLabor(vidDraft, makeLaborRate(EXPECTED)).totalCost,
    "#381: a labor draft saved under Video still resolves and prices from its seeded VID rates");

  /* --- makeLaborRate provenance --- */
  const rate = makeLaborRate(resolved);
  ok(rate("RIG-LBR") === 61.5 && rate.source!("RIG-LBR") === "rules" && SKUS.every((s) => rate.source!(s) === "rules"),
    "#380: makeLaborRate over the Estimating Rules map reads source 'rules' for every rate");
  const bare = makeLaborRate({});
  ok(bare("RIG-LBR") === 50 && bare.source!("RIG-LBR") === "fallback" && bare("ZZZ-LBR") === 0 && bare.source!("ZZZ-LBR") === "none" && rateSource({ "RIG-LBR": 0 }, "RIG-LBR") === "rules",
    "#380: the fallback and none paths still work (no server value → built-in default; unknown SKU → $0); a $0 rule is a rule");

  /* --- no estimate changes price on the day of the switch --- */
  const catalogCosts: Record<string, number> = { "RIG-LBR": 75, "RIG-OT": 75, "RIG-SUP": 75, "SHP-PM": 75, "SHP-IN": 75, "DRF-SUB": 75, "TVL-MIL": 0.7, "TVL-HTL": 140, "TVL-FOD": 70, "EQP-LIFT": 750 };
  const before = computeLabor(DRAFT, makeLaborRate(catalogCosts));
  const after = computeLabor(DRAFT, makeLaborRate(installLaborRatesFrom(installLaborSeedPatch({}, catalogCosts))));
  ok(before.totalCost > 0 && after.totalCost === before.totalCost && after.totalPrice === before.totalPrice && after.shopCost === before.shopCost && after.mobCost === before.mobCost,
    "#380: Configure labor prices the same from the seeded rules as it did from the catalog Labor costs");
  const changed = computeLabor(DRAFT, makeLaborRate({ ...installLaborRatesFrom(null), "RIG-LBR": 100 }));
  ok(changed.totalCost > computeLabor(DRAFT, makeLaborRate(installLaborRatesFrom(null))).totalCost, "#380: a changed rule moves Configure labor's cost");

  /* --- a configured labor line never re-prices from a catalog row --- */
  let n = 0;
  const items = buildLaborItems(after, after.discLabel, () => ++n, "lg1");
  ok(items.length > 2 && items.every((it) => it.sku.startsWith("LAB-") && !(it.sku in EXPECTED) && (it.labor || it.laborOverhead || it.laborTravel) && repriceLineSku(it) === ""),
    "#380: labor lines carry LAB-… SKUs (never a rate SKU), are flagged labor / overhead / travel, and are not re-priced on Revise");

  /* --- #381: Labor parts are not offered by the Estimator's catalog picker --- */
  ok(isInternalCategory("Labor") && isInternalCategory(" labor ") && isInternalCategory("LABOR") && !isInternalCategory("Laborers") && !isInternalCategory("") && !isInternalCategory(null) && !isInternalCategory("Rigging"),
    "#381: the one Labor-category rule is trimmed and case-insensitive, exact word only");
  const book = [
    { sku: "RIG-LBR", desc: "Rigging — install labor", category: "Labor", unit: "hr" },
    { sku: "TVL-HTL", desc: "Travel — lodging per room / night", category: " labor ", unit: "night" },
    { sku: "ADC-1701", desc: "Rigging track 1701", category: "Rigging", unit: "ft" },
    { sku: "LBR-CLAMP", desc: "Labor saving clamp", category: "Hardware", unit: "ea" },
  ];
  const skusOf = (q: string, o: Parameters<typeof rankCatalogParts>[2]) => rankCatalogParts(book, q, o).map((r) => r.p.sku).sort().join();
  ok(skusOf("rig", { excludeLabor: true }) === "ADC-1701" && skusOf("labor", { excludeLabor: true }) === "LBR-CLAMP" && skusOf("travel", { excludeLabor: true }) === "" && skusOf("", { category: "Labor", excludeLabor: true }) === "",
    "#381: with excludeLabor the ranking drops Labor-category parts (by SKU, description or category search) and keeps a non-Labor part that merely says 'labor'");
  ok(skusOf("rig", {}) === "ADC-1701,RIG-LBR" && skusOf("labor", {}) === "LBR-CLAMP,RIG-LBR,TVL-HTL" && skusOf("", { category: "Labor" }) === "RIG-LBR",
    "#381: without it (Assembly Builder, Estimating Rules part search) the ranking is unchanged");
  const acts = src("src/app/(app)/estimator/actions.ts");
  const picker = src("src/app/(app)/estimator/catalog-picker.tsx");
  ok(/export async function searchEstimatorCatalog\([^)]*\)[^{]*\{\s*return searchCatalog\(query, "", limit, false, true\);/.test(acts) && acts.includes("excludeLabor: excludeLabor === true") &&
     picker.includes("await searchEstimatorCatalog(query)") && !/\bsearchCatalog\(/.test(picker),
    "#381: the Estimator's Add-part picker searches through searchEstimatorCatalog (Labor excluded on the server)");
  ok(src("src/app/(app)/estimating-rules/system-categories/actions.ts").includes("searchEstimatorCatalog(") && /items: c\.items\.filter\(\(i\) => !isInternalCategory\(found\.get\(i\.sku\)\?\.category\)\)/.test(src("src/app/(app)/estimator/page.tsx")),
    "#381: System categories can't pick a Labor part as a typical item, and Add a system doesn't offer one already stored");
  ok(/searchCatalog\(String\(query \?\? ""\), "", clampPickerLimit\(limit\)\)/.test(src("src/app/(app)/design/assemblies/actions.ts")),
    "#381: the Assembly Builder's search is untouched (assemblies may still hold Labor parts)");
  // An existing line that carries a Labor part keeps reading as it did: nothing resolves a saved line through the picker search.
  const laborLine = { id: 7, sku: "RIG-LBR", desc: "Rigging — install labor", qty: 8, unit: "hr", cost: 75, price: 107.25 } as SpecItem;
  const rp = repriceSections([{ id: "s1", name: "S", kind: "materials", mfr: "", freightPct: 0, items: [laborLine] } as unknown as SpecSection], new Map([["RIG-LBR", { sku: "RIG-LBR", cost: 99, category: "Labor" }]]) as never);
  ok(repriceLineSku(laborLine) === "RIG-LBR" && rp.count === 0 && rp.sections[0].items[0] === laborLine,
    "#381: a saved plain line on a Labor part still resolves by its SKU and still keeps its price on Revise (same rule, now shared)");
  ok(/const skus = \[\.\.\.new Set\(categories/.test(src("src/app/(app)/estimator/page.tsx")) && !/excludeLabor|searchEstimatorCatalog/.test(acts.slice(acts.indexOf("export async function resolveCatalogSkusAction"), acts.indexOf("export async function resolveCatalogSkusAction") + 2500)),
    "#381: the bulk SKU lookup that resolves existing / imported lines is not filtered");

  /* --- #381: change stamps (pure) --- */
  ok(ruleActor({ id: " u1 ", name: " Jeff " })?.name === "Jeff" && ruleActor({ id: "u1" })?.name === "u1" && ruleActor({ id: "", name: "x" }) === null && ruleActor(null) === null,
    "#381 stamps: an actor needs an id; a blank name falls back to the id");
  const st = stampFor(ACTOR, Date.UTC(2026, 11, 5, 3, 30));
  ok(same(st, { by: "u1", byName: "Jeff Tester", at: Date.UTC(2026, 11, 5, 3, 30) }) && stampLine(st) === "Changed by Jeff Tester · Dec 4, 2026" && /^Dec 4, 2026, 9:30 PM C[SD]T$/.test(stampDateTime(st.at)),
    "#381 stamps: the row line reads 'Changed by <name> · <date>' in America/Chicago (03:30 UTC Dec 5 is Dec 4 there)");
  ok(ruleStampOf({ by: "u1", byName: "J", at: 5 }) !== null && ruleStampOf({ by: "", byName: "J", at: 5 }) === null && ruleStampOf({ by: "u1", byName: "J", at: "5" }) === null && ruleStampOf(null) === null &&
     same(Object.keys(ruleStampsFrom({ a: st, b: { by: "x" }, c: st, _x: st }, ["a", "b"])), ["a"]),
    "#381 stamps: malformed stamps and ids outside the registry are dropped on read");
  ok(same(changedRateIds({ a: 1, b: 2, c: null }, { a: 1, b: 3, c: 4 }), ["b", "c"]) && changedRateIds({ a: 0.1 + 0.2 }, { a: 0.3 }).length === 0,
    "#381 stamps: only a rate whose effective value moved counts as changed");

  /* --- wiring --- */
  const page = src("src/app/(app)/estimator/page.tsx");
  ok(!/byCategory\(\s*["']Labor["']\s*\)/.test(page) && page.includes("getInstallLaborRates()") && page.includes("laborRates={laborRates}"),
    "#380: the Estimator page loads laborRates from the Install labor store, not the catalog's Labor category");
  const modal = src("src/app/(app)/estimator/labor-modal.tsx");
  ok(modal.includes("Estimating Rules › Install labor") && !modal.includes("Catalog › Labor"), "#380: the rate chip tooltip names Estimating Rules › Install labor");
  const pure = src("src/lib/install-labor-rates.ts");
  ok(!/^\s*import\s/m.test(pure), "#380: install-labor-rates.ts imports nothing (safe in the client bundle)");
  ok(["src/app/(app)/estimator/estimator-data.ts", "src/app/(app)/estimator/pricing.ts", "src/app/(app)/estimator/labor-modal.tsx"].every((f) => !/from\s+["']@\/(lib\/stores|db)\//.test(src(f))),
    "#380: the client Estimator modules import no store or DB module");
  const store = src("src/lib/stores/pricing.ts");
  const marginKeys = store.slice(store.indexOf("const MARGIN_KEYS"), store.indexOf("async function convertRateBlobs"));
  ok(marginKeys.length > 0 && !marginKeys.includes("INSTALL_LABOR") && !marginKeys.includes(INSTALL_LABOR_RATES_BLOB),
    "#380: the margin → markup conversion does not list the install labor blob (dollar rates, not percentages)");
}

async function rawBlob(): Promise<Record<string, unknown> | null> {
  const db = await getDb();
  const rows = await db.select().from(blobs).where(eq(blobs.id, INSTALL_LABOR_RATES_BLOB)).limit(1);
  return (rows[0]?.data as Record<string, unknown> | undefined) ?? null;
}
async function dropBlob(): Promise<void> {
  const db = await getDb();
  await db.delete(blobs).where(eq(blobs.id, INSTALL_LABOR_RATES_BLOB));
}
async function setCost(sku: string, cost: number): Promise<void> {
  const part = await catalogGet(sku);
  if (!part) throw new Error("no catalog part " + sku);
  await catalogUpsert({ ...part, cost });
}

export async function installLaborDbChecks(ok: Ok): Promise<void> {
  await seeded();
  ok((await rawBlob()) === null, "#380 db: a fresh database has no install labor blob before the first read");

  // The catalog as the Estimator read it before #380: sku → cost of category "Labor".
  await setCost("RIG-LBR", 61.5);
  await setCost("SHP-IN", 0);
  await setCost("LIG-OT", -5);
  await catalogRemove("VID-LBR");
  const catalog: Record<string, number> = {};
  for (const p of await byCategory("Labor")) catalog[p.sku] = p.cost;
  ok(catalog["RIG-LBR"] === 61.5 && catalog["LIG-OT"] === -5 && catalog["TVL-MIL"] === 0.7 && !("VID-LBR" in catalog) && !("OTH-LBR" in catalog),
    "#380 db: fixture — the catalog has a changed, a zero and a negative Labor cost, and no VID-LBR / OTH-* rows");

  // Two first reads and an admin edit at once: one seed, the edit survives.
  const [a, b] = await Promise.all([getInstallLaborRates(), getInstallLaborRates(), setValue("labor.DRF-SUB", 66)]);
  const first = await getInstallLaborRates();
  ok(a["RIG-LBR"] === 61.5 && b["RIG-LBR"] === 61.5 && first["RIG-LBR"] === 61.5 && first["DRF-SUB"] === 66,
    "#380 db: concurrent first reads seed once from the catalog, and an edit racing the seed is kept");
  ok(first["TVL-MIL"] === 0.7 && first["SHP-IN"] === 0 && first["TVL-HTL"] === 140 && first["RIG-OT"] === 75 && first["AUD-LBR"] === 75,
    "#380 db: each rate starts at its catalog Labor cost (incl. a fraction and a zero)");
  ok(first["LIG-OT"] === 60 && first["VID-LBR"] === 48 && first["OTH-LBR"] === 50 && first["OTH-OT"] === 75 && first["OTH-SUP"] === 75,
    "#380 db: a negative cost, a deleted part and a part that never existed start at the default");
  ok(SKUS.every((s) => s === "DRF-SUB" || first[s] === (typeof catalog[s] === "number" && catalog[s] >= 0 ? catalog[s] : EXPECTED[s])),
    "#380 db: every seeded rate equals what the Estimator read from the catalog (or the fallback it used)");
  const raw1 = await rawBlob();
  ok(raw1?.[INSTALL_LABOR_SEED_STAMP] === true && same(Object.keys(first), SKUS) && !(INSTALL_LABOR_SEED_STAMP in first),
    "#380 db: the stored blob is stamped; the rates map is the 22 SKUs without the stamp");
  ok(!!raw1 && !("_pricingBasis" in raw1) && !("_marginBackup" in raw1) && (await value("tiers.base")) === 43 && same(await getInstallLaborRates(), first),
    "#380 db: the markup conversion neither stamps nor converts the install labor blob");

  // Seeded once: the catalog no longer matters.
  await setCost("RIG-LBR", 99);
  await setCost("TVL-MIL", 3);
  ok((await getInstallLaborRates())["RIG-LBR"] === 61.5 && (await value("labor.TVL-MIL")) === 0.7, "#380 db: changing the catalog Labor parts afterwards moves no rate");

  // Admin edits through the Estimating Rules path.
  await setValue("labor.RIG-LBR", 80);
  await setValue("labor.RIG-OT", 99999);
  await setValue("labor.RIG-SUP", -4);
  const edited = await getInstallLaborRates();
  ok(edited["RIG-LBR"] === 80 && (await value("labor.RIG-LBR")) === 80 && edited["RIG-OT"] === 500 && edited["RIG-SUP"] === 0 && edited["DRF-SUB"] === 66,
    "#380 db: an admin edit is stored and read back by the Estimator; values clamp to the row's range");
  ok(!(await isDefault("labor.RIG-LBR")) && (await isDefault("labor.OTH-LBR")), "#380 db: an edited rate reads as modified, an untouched default does not");
  await setInstallLaborRates({ [INSTALL_LABOR_SEED_STAMP]: 0, "NOT-A-RATE": 5, "LIG-LBR": Number.NaN } as Record<string, number>);
  const raw2 = await rawBlob();
  ok(raw2?.[INSTALL_LABOR_SEED_STAMP] === true && !("NOT-A-RATE" in (raw2 ?? {})) && (await getInstallLaborRates())["LIG-LBR"] === 75,
    "#380 db: the setter writes only known rate SKUs — never the stamp, an unknown key or NaN");

  // Per-row reset → registry default (not the catalog, not the seed).
  await resetValue("labor.RIG-LBR");
  ok((await value("labor.RIG-LBR")) === 50 && (await isDefault("labor.RIG-LBR")) && (await getInstallLaborRates())["RIG-OT"] === 500,
    "#380 db: resetting one row goes to its registry default and leaves the others");

  // Exports.
  const json = JSON.parse(await exportJSON()) as { rates: Record<string, number> };
  const csv = await exportCSV();
  ok(SHOWN.every((s) => typeof json.rates["labor." + s] === "number") && HIDDEN.every((s) => !(("labor." + s) in json.rates)) && json.rates["labor.RIG-OT"] === 500 && json.rates["labor.DRF-SUB"] === 66 && !JSON.stringify(json).includes(INSTALL_LABOR_SEED_STAMP),
    "#381 db: the JSON export carries the 19 shown rates under labor.<SKU> — no Video, never the seed stamp");
  ok(csv.split("\n").filter((l) => l.startsWith("Install labor,") && l.includes(",Rate,")).length === SHOWN.length && !/,Video — /.test(csv) && !csv.includes(INSTALL_LABOR_SEED_STAMP),
    "#381 db: the CSV export has 19 Install labor rate rows, no Video row and never the seed stamp");

  // Reset every rate: shown rows → registry defaults; the hidden Video rates keep what is stored.
  await setInstallLaborRates({ "VID-OT": 111 });
  await resetAll();
  const raw3 = await rawBlob();
  const afterReset = await getInstallLaborRates();
  ok(SHOWN.every((s) => afterReset[s] === EXPECTED[s]) && raw3?.[INSTALL_LABOR_SEED_STAMP] === true, "#380 db: Reset every rate puts every shown rate at its registry default (the catalog's 99 is not re-read)");
  ok(afterReset["VID-OT"] === 111 && afterReset["VID-SUP"] === 75 && afterReset["VID-LBR"] === 48 && (await value("labor.VID-OT")) === null,
    "#381 db: Reset every rate leaves the hidden Video rates as stored (seeded 75, an edit, a default), and there is no labor.VID-* rate to read");

  // Reset on a database that was never seeded: it seeds FIRST (so Video still starts at its catalog cost), then resets the shown rows — and never seeds again.
  await dropBlob();
  await resetAll();
  const fresh = await getInstallLaborRates();
  await setCost("RIG-OT", 123);
  ok(SHOWN.every((s) => fresh[s] === EXPECTED[s]) && fresh["VID-OT"] === 75 && fresh["VID-LBR"] === 48 && (await rawBlob())?.[INSTALL_LABOR_SEED_STAMP] === true && (await getInstallLaborRates())["RIG-OT"] === 75,
    "#381 db: a reset before the first read seeds, resets the shown rates and stamps the blob — the catalog is not seeded in afterwards");

  // A seed inside a transaction that rolls back leaves nothing behind (no stale memo).
  await dropBlob();
  let inside: Record<string, number> | null = null;
  await withTransaction(async () => {
    inside = await getInstallLaborRates();
    throw new Error("roll back");
  }).catch(() => {});
  ok((inside as Record<string, number> | null)?.["RIG-LBR"] === 99 && (await rawBlob()) === null, "#380 db: a seed inside a rolled-back transaction is not kept");
  ok((await getInstallLaborRates())["RIG-LBR"] === 99 && (await rawBlob())?.[INSTALL_LABOR_SEED_STAMP] === true, "#380 db: the next read seeds for real (today's catalog cost)");

  // A value stored before the stamp wins over the catalog.
  await dropBlob();
  const db = await getDb();
  await db.insert(blobs).values({ id: INSTALL_LABOR_RATES_BLOB, data: { "RIG-OT": 88 }, updatedAt: Date.now() });
  const kept = await getInstallLaborRates();
  ok(kept["RIG-OT"] === 88 && kept["RIG-LBR"] === 99 && kept["TVL-MIL"] === 3, "#380 db: seeding keeps a value already in the blob and fills the rest from the catalog");

  await stampDbChecks(ok);

  // The catalog rows are untouched by all of the above.
  ok((await catalogGet("RIG-LBR"))?.cost === 99 && (await catalogGet("RIG-LBR"))?.category === "Labor" && (await byCategory("Labor")).length >= 17,
    "#380 db: the catalog's Labor parts are still there, unchanged by rule edits and resets");
}

async function rawStamps(): Promise<Record<string, unknown> | null> {
  const db = await getDb();
  const rows = await db.select().from(blobs).where(eq(blobs.id, PRICING_RULE_STAMPS_BLOB)).limit(1);
  return (rows[0]?.data as Record<string, unknown> | undefined) ?? null;
}

/** #381 — "last changed by / when" stamps. Runs after the seed checks above, in the same scratch database. */
async function stampDbChecks(ok: Ok): Promise<void> {
  // Everything so far — the one-time catalog seeds, edits and resets without an actor — wrote no stamp.
  ok((await rawStamps()) === null && same(await getRuleStamps(), {}), "#381 db: the catalog seed and every write without an actor (tests, scripts) leave no stamp");

  // A real change by an actor stamps that rate only.
  const t0 = Date.now();
  await setValue("labor.RIG-LBR", 64, ACTOR);
  let stamps = await getRuleStamps();
  const s1 = stamps["labor.RIG-LBR"];
  ok((await value("labor.RIG-LBR")) === 64 && same(Object.keys(stamps), ["labor.RIG-LBR"]) && s1.by === "u1" && s1.byName === "Jeff Tester" && s1.at >= t0 && s1.at <= Date.now(),
    "#381 db: a change through Estimating Rules stamps that rate with the actor's id, name and the time");

  // No-ops: the same value, a clamp back to the current value, NaN, an unknown id, a missing actor id.
  await setValue("labor.RIG-OT", 500, ACTOR);
  const sOt = (await getRuleStamps())["labor.RIG-OT"];
  await new Promise((r) => setTimeout(r, 5));
  await setValue("labor.RIG-LBR", 64, { id: "u2", name: "Other" });
  await setValue("labor.RIG-OT", 99999, { id: "u2", name: "Other" });
  await setValue("labor.RIG-SUP", Number.NaN, ACTOR);
  await setValue("labor.NOPE", 5, ACTOR);
  await setValue("labor.LIG-LBR", 51, { id: "", name: "Nobody" });
  await setValue("labor.LIG-OT", 52);
  stamps = await getRuleStamps();
  ok(same(stamps["labor.RIG-LBR"], s1) && same(stamps["labor.RIG-OT"], sOt) && same(Object.keys(stamps).sort(), ["labor.RIG-LBR", "labor.RIG-OT"]) && (await value("labor.LIG-LBR")) === 51 && (await value("labor.LIG-OT")) === 52,
    "#381 db: no stamp for a no-op (same value, a clamp to the current value, NaN, an unknown rate) or a write without a usable actor — which still saves");

  // Other stores: a general rate, a percent-stored engine rate, a travel rate.
  await setValue("tiers.gold", 26, ACTOR);
  await setValue("catalog.defaultMargin", 45, ACTOR);
  await setValue("travel.mph", 55, { id: "u3", name: "=HYPERLINK(1)" });
  stamps = await getRuleStamps();
  ok(stamps["tiers.gold"]?.by === "u1" && stamps["catalog.defaultMargin"]?.by === "u1" && stamps["travel.mph"]?.by === "u3" && (await value("catalog.defaultMargin")) === 45,
    "#381 db: every group stamps through the one write path (general, percent-stored engine and travel rates)");

  // A write that fails stamps nothing and changes nothing (one transaction).
  const db = await getDb();
  const before = await rawStamps();
  let threw = false;
  await withTransaction(async () => {
    await setValue("tiers.silver", 31, ACTOR);
    throw new Error("roll back");
  }).catch(() => {
    threw = true;
  });
  ok(threw && (await value("tiers.silver")) === 28 && same(await rawStamps(), before), "#381 db: a rolled-back write leaves neither the value nor a stamp");

  // Per-row reset stamps only when the value moves.
  await resetValue("labor.RIG-LBR", { id: "u2", name: "Resetter" });
  await resetValue("labor.OTH-LBR", { id: "u2", name: "Resetter" });
  stamps = await getRuleStamps();
  ok((await value("labor.RIG-LBR")) === 50 && stamps["labor.RIG-LBR"].by === "u2" && stamps["labor.RIG-LBR"].byName === "Resetter" && !("labor.OTH-LBR" in stamps),
    "#381 db: a per-row reset that moves the value is stamped; one already at its default is not");

  // Stamps never leak into a rates map.
  const stampIds = Object.keys(stamps);
  const pr = ((await db.select().from(blobs).where(eq(blobs.id, "pricing_rules")).limit(1))[0]?.data ?? {}) as Record<string, unknown>;
  const labor = await getInstallLaborRates();
  const travel = await getTravelRates();
  ok(same(Object.keys(labor), SKUS) && same(Object.keys(travel).sort(), ["mph", "roadFactor"]) && Object.values(pr).every((v) => v === null || typeof v !== "object" || Array.isArray(v) || !("byName" in (v as object))) &&
     !Object.keys(pr).includes(PRICING_RULE_STAMPS_BLOB) && !JSON.stringify(await rawBlob()).includes("byName") && stampIds.length === 5,
    "#381 db: stamps live only in their own blob — never in the install labor map, the travel rates or the general rules blob");

  // Exports: the new columns come after the existing ones.
  const csv = await exportCSV();
  const rows = csv.trim().split("\n");
  const row = (label: string) => rows.find((l) => l.includes("," + label + ","))!;
  ok(rows[0] === "Area,Item,Type,Value,Unit,Detail,Changed by,Changed at", "#381 db: the CSV adds 'Changed by' and 'Changed at' after the existing columns");
  ok(/^Install labor,Rigging — installer,Rate,50,\$\/hr,.*,Resetter,\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(row("Rigging — installer")) && /,,$/.test(row("Other — installer")) && row("Assumed average speed").includes(",'=HYPERLINK(1),"),
    "#381 db: a stamped CSV row carries the name and an ISO time, an unstamped one two empty cells, and a name is guarded against formula injection");
  const json = JSON.parse(await exportJSON()) as { rates: Record<string, number>; changes: Record<string, { by: string; byName: string; at: number; atIso: string }> };
  ok(json.rates["labor.RIG-LBR"] === 50 && same(Object.keys(json.changes).sort(), [...stampIds].sort()) && json.changes["labor.RIG-LBR"].byName === "Resetter" && json.changes["labor.RIG-LBR"].atIso === new Date(json.changes["labor.RIG-LBR"].at).toISOString() &&
     Object.values(json.rates).every((v) => typeof v === "number"),
    "#381 db: the JSON export keeps `rates` as plain numbers and adds `changes` (id → by, byName, at, atIso)");

  // Reset all: stamps exactly the rates that moved; the rest keep their history.
  const goldBefore = stamps["tiers.gold"];
  await setValue("tiers.gold", 25, ACTOR); // back at its default, stamped by Jeff
  const goldAtDefault = (await getRuleStamps())["tiers.gold"];
  await resetAll({ id: "u9", name: "Reset All" });
  stamps = await getRuleStamps();
  ok(goldAtDefault.at >= goldBefore.at && same(stamps["tiers.gold"], goldAtDefault) && stamps["catalog.defaultMargin"].by === "u9" && stamps["travel.mph"].by === "u9" && stamps["labor.RIG-OT"].by === "u9" && stamps["labor.LIG-LBR"].by === "u9" &&
     stamps["labor.RIG-LBR"].by === "u2" && !("labor.OTH-LBR" in stamps) && (await value("travel.mph")) === 50 && (await value("labor.RIG-OT")) === 75,
    "#381 db: Reset every rate stamps exactly the rates it moved; a rate already at its default keeps its earlier stamp (history is not erased)");
  await resetAll();
  ok(same(await getRuleStamps(), stamps), "#381 db: a reset without an actor writes no stamp");
}

if (process.argv[1] && /test-install-labor\.ts$/.test(process.argv[1])) {
  let fail = 0;
  let pass = 0;
  const ok: Ok = (c, m) => {
    console.log((c ? "PASS " : "FAIL ") + m);
    if (c) pass++;
    else fail++;
  };
  if (process.env.DATABASE_URL) {
    console.error("Refusing to run: DATABASE_URL is set; unset it (this suite writes to the DB).");
    process.exit(1);
  }
  if (!process.env.PGLITE_PATH) {
    console.error("Refusing to run: PGLITE_PATH is not set — use `npm run test:install-labor` (a scratch datadir), never the dev DB.");
    process.exit(1);
  }
  Promise.resolve()
    .then(() => installLaborPureChecks(ok))
    .then(() => installLaborDbChecks(ok))
    .then(() => {
      console.log(fail ? `\n${fail} FAILED (${pass} passed)` : `\nall ${pass} install-labor checks passed`);
      process.exit(fail ? 1 : 0);
    })
    .catch((err) => {
      console.log("FAIL " + (err instanceof Error ? err.stack || err.message : String(err)));
      process.exit(1);
    });
}
