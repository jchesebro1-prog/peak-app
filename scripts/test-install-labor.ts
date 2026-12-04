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
import { repriceLineSku } from "@/lib/estimate-reprice/rules";
import {
  GROUPS,
  exportCSV,
  exportJSON,
  getInstallLaborRates,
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
  ok(same(INSTALL_LABOR_RATE_ROWS.map((r) => r.sku), SKUS), "#380: the Install labor rows are the fallback map's SKUs, one each, in order (22)");
  const group = GROUPS.find((g) => g.key === "labor");
  const rates = (group?.items ?? []).filter((it): it is RateEntry => it.kind === "rate");
  ok(!!group && group.label === "Install labor" && group.live === true && rates.length === SKUS.length,
    "#380: Estimating Rules has a live 'Install labor' group with one rate row per fallback SKU");
  ok(rates.every((it, i) => it.id === installLaborRateId(SKUS[i]) && it.key === SKUS[i] && it.def === EXPECTED[SKUS[i]] && it.store === "labor" && !it.ref && !it.pctStored),
    "#380: every Install labor row is store:'labor', keyed by its rate SKU, defaulting to the fallback value, live (not reference) and never percent-stored");
  ok(rates.every((it) => it.min === 0 && it.def <= it.max && it.step > 0 && !!it.label && !!it.unit && !!it.help),
    "#380: every Install labor row has a label, unit, help and a 0…max range that holds its default");
  const unitOf = (sku: string) => rates.find((it) => it.key === sku)?.unit;
  ok(SKUS.filter((s) => /-(LBR|OT|SUP)$/.test(s) || s.startsWith("SHP-") || s === "DRF-SUB").every((s) => unitOf(s) === "$/hr") &&
     unitOf("TVL-MIL") === "$/mi" && unitOf("TVL-HTL") === "$/night" && unitOf("TVL-FOD") === "$/day" && unitOf("EQP-LIFT") === "$/rental",
    "#380: units — $/hr for crew and shop rates, $/mi, $/night, $/day and $/rental for travel and the lift");
  ok(Object.keys(DISC_LABEL).every((d) => ["LBR", "OT", "SUP"].every((r) => rates.some((it) => it.key === `${d}-${r}` && it.label.startsWith(DISC_LABEL[d] + " — ")))),
    "#380: each discipline has installer / overtime / supervisor rows labelled from DISC_LABEL");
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
  ok(reset[INSTALL_LABOR_SEED_STAMP] === true && same(installLaborRatesFrom(reset), EXPECTED), "#380: the reset patch is every default, stamped");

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
  ok(SKUS.every((s) => typeof json.rates["labor." + s] === "number") && json.rates["labor.RIG-OT"] === 500 && json.rates["labor.DRF-SUB"] === 66 && !JSON.stringify(json).includes(INSTALL_LABOR_SEED_STAMP),
    "#380 db: the JSON export carries all 22 rates under labor.<SKU> and never the stamp");
  ok(csv.split("\n").filter((l) => l.startsWith("Install labor,") && l.includes(",Rate,")).length === SKUS.length && !csv.includes(INSTALL_LABOR_SEED_STAMP),
    "#380 db: the CSV export has 22 Install labor rate rows and never the stamp");

  // Reset every rate.
  await resetAll();
  const raw3 = await rawBlob();
  ok(same(await getInstallLaborRates(), EXPECTED) && raw3?.[INSTALL_LABOR_SEED_STAMP] === true, "#380 db: Reset every rate puts all 22 at their registry defaults (the catalog's 99 is not re-read)");

  // Reset on a database that was never seeded must not seed later.
  await dropBlob();
  await resetAll();
  ok(same(await getInstallLaborRates(), EXPECTED), "#380 db: a reset before the first read stamps the blob — the catalog is not seeded in afterwards");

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

  // The catalog rows are untouched by all of the above.
  ok((await catalogGet("RIG-LBR"))?.cost === 99 && (await catalogGet("RIG-LBR"))?.category === "Labor" && (await byCategory("Labor")).length >= 17,
    "#380 db: the catalog's Labor parts are still there, unchanged by rule edits and resets");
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
