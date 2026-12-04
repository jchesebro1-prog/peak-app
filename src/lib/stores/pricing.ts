import { inArray, sql } from "drizzle-orm";
import { getDb, inTransaction, withTransaction } from "@/db";
import { getBlob, setBlob, updateBlob } from "@/db/doc-store";
import { blobs } from "@/db/doc-tables";
import { PRICING_BASIS } from "@/lib/markup";
import { BASIS_STAMP, markupSettingsPatch, withoutBasisKeys } from "@/lib/markup/settings";
import { FIXTURE_RATE_DEFAULTS, type FixtureRates } from "@/lib/fixture-rates";
import { DEFAULT_SEWING_PCT, SEWING_PCT_ID, SEWING_PCT_MAX, sewingPctFrom } from "@/lib/design/curtain-pricing";
import { BONUS_ESTIMATOR_PCT, BONUS_ESTIMATOR_RATE_ID, BONUS_PACKAGE_PCT, BONUS_PACKAGE_RATE_ID, BONUS_RATE_MAX_PCT, bonusRatesFrom, type BonusRates } from "@/lib/estimate-bonus/flags";
import { DEFAULT_FREIGHT_RULE, FREIGHT_RATE_IDS } from "@/lib/freight-rule";
import {
  INSTALL_LABOR_RATE_DEFAULTS,
  INSTALL_LABOR_RATE_ROWS,
  INSTALL_LABOR_RATES_BLOB,
  installLaborRateId,
  installLaborRatesFrom,
  installLaborResetPatch,
  installLaborSeedPatch,
  installLaborSeeded,
} from "@/lib/install-labor-rates";
import { PRICING_RULE_STAMPS_BLOB, changedRateIds, ruleActor, ruleStampsFrom, stampFor, type RuleActor, type RuleStamp } from "@/lib/pricing-rule-stamps";
import { csvCell as guardedCsvCell } from "@/lib/csv";

/**
 * PricingRules — server port of app/pricing.js: the single master registry of
 * every estimating equation & rate in the app (General → Estimating Rules).
 *
 * Two kinds of entry:
 *   • rate    — an editable number (labor $/hr, markup %, freight %,
 *               tier multiplier, mileage rate…).
 *   • formula — a documented calculation (read-only reference), so the list
 *               shows HOW numbers combine, not just the knobs.
 *
 * Storage (blobs replace the prototype's localStorage keys):
 *   • Travel/mileage fallback rates proxy to blob `travel_rates`, catalog
 *     markup to blob `catalog_rates`, and Estimator fixture add-on rates to
 *     blob `fixture_rates`, and the Estimator's install labor rates (#380) to
 *     blob `install_labor_rates` — editing any of these here is LIVE: the screens
 *     read the same blobs. (The `flametest_rates`, `repair_rates` and
 *     `inspection_rates` blobs of the removed service engines stay stored;
 *     nothing reads, converts or resets them.)
 *   • All other editable rates persist to blob `pricing_rules`
 *     (rss_pricing_rules_v1) and are the canonical defaults. (The removed
 *     Quick Design / Grid rows — freight, contingency, wire pull, Cable
 *     Package, system labor — keep their stored values; nothing reads them.)
 *
 * Server deltas: the `rss-pricing` window event and the DOM download() helper
 * are dropped (screens re-read per request; a route can serve exportCSV /
 * exportJSON with exportFileName). Registration (register/addRate/addFormula)
 * mutates the per-process registry, same as the prototype's window registry.
 */

/* ---------- live engine rate defaults ---------- */

export type TravelRates = {
  /** Straight-line → on-road distance fudge (offline fallback only). */
  roadFactor: number;
  /** Assumed average door-to-door driving speed, mph (offline fallback only). */
  mph: number;
};

/** A resolved `travel_rates` blob. (The flights-over-drive keys of the removed service engines may still sit in a
 *  stored blob; nothing reads them.) */
export type ResolvedTravelRates = TravelRates;

/** Seed/fallback for blob `travel_rates`. Live OSRM road routing overrides these when available; offline (or when a
 *  route hasn't been cached yet) these are the fallback used to turn straight-line distance into an estimated road
 *  distance / drive time. */
export const TRAVEL_RATE_DEFAULTS: ResolvedTravelRates = {
  roadFactor: 1.25,
  mph: 50,
};

export type CatalogRates = {
  /** Default markup on cost for a catalog part with no list price (0.43 = 43 %). */
  defaultMargin: number;
};

/** Catalog markup DEFAULTS — seed/fallback for blob `catalog_rates`. */
export const CATALOG_RATE_DEFAULTS: CatalogRates = {
  defaultMargin: 0.43,
};

/**
 * Fixture add-on rate type + defaults now live in `@/lib/fixture-rates`, a
 * DEPENDENCY-FREE module, and are re-exported here so server code can keep
 * importing them from the rates store unchanged.
 *
 * Why they moved: `estimator-data.ts` needs the defaults and is pulled into
 * `estimator-client.tsx` ("use client"). Importing them from THIS file dragged
 * the doc store -> drizzle -> `postgres` into the browser bundle, which tried
 * to resolve `fs`/`net`/`tls` and 500'd the entire Estimator page. tsc cannot
 * see that (bundling boundary, not a type error) and the spec suite runs in
 * node where those modules exist — only loading the page catches it.
 */
export { FIXTURE_RATE_DEFAULTS, type FixtureRates } from "@/lib/fixture-rates";

export const TRAVEL_RATES_BLOB = "travel_rates";
export const CATALOG_RATES_BLOB = "catalog_rates";
export const FIXTURE_RATES_BLOB = "fixture_rates";
/** General editable rates — replaces rss_pricing_rules_v1. */
const PRICING_RULES_BLOB = "pricing_rules";

/* ---------- #367: the one-time margin → markup conversion of every rate blob ---------- */

/** #367: the margin keys each rate blob held before the markup switch. */
const MARGIN_KEYS: ReadonlyArray<[blob: string, keys: readonly string[], pct: boolean]> = [
  [PRICING_RULES_BLOB, ["tiers.base", "tiers.copper", "tiers.silver", "tiers.gold", "tiers.platinum", "tiers.reseller", "tiers.employee", "system.baseMargin"], true],
  [CATALOG_RATES_BLOB, ["defaultMargin"], false],
];

/** Convert every rate blob not yet stamped. One unlocked read finds them; each conversion runs under updateBlob's
 *  row lock and re-checks the stamp there, so concurrent instances converge (the loser's patch is null). */
async function convertRateBlobs(): Promise<void> {
  const db = await getDb();
  const ids = MARGIN_KEYS.map(([blob]) => blob);
  const rows = await db
    .select({ id: blobs.id, basis: sql<string | null>`${blobs.data}->>${BASIS_STAMP}` })
    .from(blobs)
    .where(inArray(blobs.id, ids));
  const stamped = new Set(rows.filter((r) => r.basis === PRICING_BASIS).map((r) => r.id));
  for (const [blob, keys, pct] of MARGIN_KEYS)
    if (!stamped.has(blob)) await updateBlob(blob, (cur) => markupSettingsPatch(cur, keys, pct));
}

let markupDone = false;
let markupReady: Promise<void> | null = null;
/**
 * #367: convert every rate blob from margin to rounded markup ONCE (stamped, under updateBlob's row lock, so
 * concurrent instances converge); memoized per process, retried after a failure. Every rate read awaits it.
 * Inside a caller's transaction it joins that transaction and is NOT memoized — the transaction may still roll
 * back, and a memo over a rolled-back conversion would read margins as markup until the process restarts.
 */
export function ensureMarkupSettings(): Promise<void> {
  if (markupDone) return Promise.resolve();
  if (inTransaction()) return convertRateBlobs();
  if (!markupReady)
    markupReady = convertRateBlobs().then(
      () => {
        markupDone = true;
      },
      (e) => {
        markupReady = null;
        throw e;
      }
    );
  return markupReady;
}

/* ---------- engine rate accessors (getRates/setRates of the prototype engines) ---------- */

export async function getTravelRates(): Promise<ResolvedTravelRates> {
  await ensureMarkupSettings();
  return withoutBasisKeys(await getBlob(TRAVEL_RATES_BLOB, { ...TRAVEL_RATE_DEFAULTS }));
}

export async function setTravelRates(
  patch: Partial<TravelRates>
): Promise<void> {
  await ensureMarkupSettings();
  await setBlob(TRAVEL_RATES_BLOB, patch);
}

export async function getCatalogRates(): Promise<CatalogRates> {
  await ensureMarkupSettings();
  return withoutBasisKeys(await getBlob(CATALOG_RATES_BLOB, { ...CATALOG_RATE_DEFAULTS }));
}

export async function setCatalogRates(
  patch: Partial<CatalogRates>
): Promise<void> {
  await ensureMarkupSettings();
  await setBlob(CATALOG_RATES_BLOB, patch);
}

export async function getFixtureRates(): Promise<FixtureRates> {
  await ensureMarkupSettings();
  return withoutBasisKeys(await getBlob(FIXTURE_RATES_BLOB, { ...FIXTURE_RATE_DEFAULTS }));
}

export async function setFixtureRates(
  patch: Partial<FixtureRates>
): Promise<void> {
  await ensureMarkupSettings();
  await setBlob(FIXTURE_RATES_BLOB, patch);
}

/* ---------- #380: install labor rates (Configure labor) ---------- */

/** The catalog's Labor rows as the Estimator read them before #380: sku → cost (the later row wins). */
async function catalogLaborCosts(): Promise<Record<string, unknown>> {
  // Imported on demand: only the one-time seed ever needs the catalog store.
  const { byCategory } = await import("@/lib/stores/catalog");
  const costs: Record<string, unknown> = {};
  for (const p of await byCategory("Labor")) costs[p.sku] = p.cost;
  return costs;
}

/**
 * The stored `install_labor_rates` blob, seeded ONCE from the catalog's Labor part costs (so no estimate moved
 * price when the rates left the catalog). The stamp is checked on the read every caller makes anyway — no
 * per-process memo, so a rolled-back transaction or a restored database can't leave a stale "already seeded".
 * The seed itself runs under updateBlob's row lock and re-checks the stamp there: of two first reads at once,
 * one writes and the other's patch is null; a value already stored is never overwritten. After the stamp the
 * catalog is never read again. These are dollar rates — the #367 margin → markup conversion (MARGIN_KEYS) does
 * not list this blob and must never.
 */
async function installLaborBlob(): Promise<Record<string, unknown>> {
  const stored = await getBlob<Record<string, unknown>>(INSTALL_LABOR_RATES_BLOB, {});
  if (installLaborSeeded(stored)) return stored;
  // Inside a caller's transaction the seed joins it (and rolls back with it), so it is never shared.
  if (inTransaction()) return seedInstallLabor();
  // Estimating Rules reads all 22 rows at once: share the ONE in-flight seed (one catalog read) — the promise
  // only, never its result, and it is dropped as soon as it settles.
  if (!installLaborSeeding)
    installLaborSeeding = seedInstallLabor().finally(() => {
      installLaborSeeding = null;
    });
  return installLaborSeeding;
}

let installLaborSeeding: Promise<Record<string, unknown>> | null = null;
async function seedInstallLabor(): Promise<Record<string, unknown>> {
  const costs = await catalogLaborCosts();
  return updateBlob(INSTALL_LABOR_RATES_BLOB, (cur) => installLaborSeedPatch(cur, costs));
}

/** Install labor rates by rate SKU (`RIG-LBR`, `TVL-MIL`…) — exactly the registry SKUs, never the seed stamp. */
export async function getInstallLaborRates(): Promise<Record<string, number>> {
  return installLaborRatesFrom(await installLaborBlob());
}

/** Patch install labor rates by SKU. Seeds first, so an edit can never be mistaken for a pre-seed value or lost to the seed. */
export async function setInstallLaborRates(patch: Record<string, number>): Promise<void> {
  await installLaborBlob();
  const clean: Record<string, number> = {};
  for (const [sku, v] of Object.entries(patch))
    if (sku in INSTALL_LABOR_RATE_DEFAULTS && typeof v === "number" && Number.isFinite(v) && v >= 0) clean[sku] = v;
  if (Object.keys(clean).length) await setBlob(INSTALL_LABOR_RATES_BLOB, clean);
}

/* ---------- registry entry types & builders ---------- */

export type RateStore =
  | "general"
  | "travel"
  | "catalog"
  | "fixture"
  | "labor";

export type RateEntry = {
  kind: "rate";
  id: string;
  label: string;
  /** Default value (display units — % rates store def as the percent number). */
  def: number;
  unit: string;
  min: number;
  max: number;
  step: number;
  /** Which store holds the live value; a non-general store proxies to its own rates blob. */
  store: RateStore;
  /** Key inside the engine blob (defaults to id). */
  key: string;
  /** True when the engine stores a fraction (0.30) but the UI shows percent (30). */
  pctStored: boolean;
  /** Documented reference only — lives in estimating code, not wired to storage. */
  ref: boolean;
  help: string;
};

export type FormulaEntry = {
  kind: "formula";
  id: string;
  label: string;
  expr: string;
  help: string;
};

export type PricingEntry = RateEntry | FormulaEntry;

export type PricingGroup = {
  key: string;
  label: string;
  live: boolean;
  sub: string;
  note: string;
  items: PricingEntry[];
};

export type RateOptions = {
  min?: number;
  max?: number;
  step?: number;
  store?: RateStore;
  key?: string;
  pctStored?: boolean;
  ref?: boolean;
  help?: string;
};

export function rate(
  id: string,
  label: string,
  def: number,
  unit?: string,
  o: RateOptions = {}
): RateEntry {
  return {
    kind: "rate",
    id,
    label,
    def,
    unit: unit || "",
    min: o.min != null ? o.min : 0,
    max: o.max != null ? o.max : 100,
    step: o.step != null ? o.step : 1,
    store: o.store || "general",
    key: o.key || id,
    pctStored: !!o.pctStored,
    ref: !!o.ref,
    help: o.help || "",
  };
}

export function formula(
  id: string,
  label: string,
  expr: string,
  help?: string
): FormulaEntry {
  return { kind: "formula", id, label, expr, help: help || "" };
}

/* ---------- the master registry (ported verbatim from pricing.js) ---------- */

export const GROUPS: PricingGroup[] = [
  {
    key: "system", label: "System design", live: true,
    sub: "Estimator defaults",
    note: "Tier multipliers, base markup and the fabric rate are the documented reference the estimators are built on.",
    items: [
      rate("system.baseMargin", "Base markup", 43, "%", { min: 0, max: 150, step: 1, ref: true, help: "Baseline markup baked into catalog list vs cost.  sell = cost × (1 + markup)" }),
      rate("system.tierGoodCost", "Good tier — cost ×", 0.80, "×", { min: 0.3, max: 1.5, step: 0.01, ref: true, help: "Good multiplies each line’s cost by this." }),
      rate("system.tierGoodPrice", "Good tier — price ×", 0.84, "×", { min: 0.3, max: 1.5, step: 0.01, ref: true }),
      rate("system.tierBetterCost", "Better tier — cost ×", 1.00, "×", { min: 0.3, max: 2, step: 0.01, ref: true }),
      rate("system.tierBetterPrice", "Better tier — price ×", 1.00, "×", { min: 0.3, max: 2, step: 0.01, ref: true }),
      rate("system.tierBestCost", "Best tier — cost ×", 1.30, "×", { min: 0.5, max: 2.5, step: 0.01, ref: true }),
      rate("system.tierBestPrice", "Best tier — price ×", 1.42, "×", { min: 0.5, max: 2.5, step: 0.01, ref: true }),
      rate("system.curtainFabric", "Curtain fabric fallback", 3.00, "$/ft²", { min: 0, max: 20, step: 0.25, ref: true, help: "Used when a fabric SKU has no catalog rate." }),
      formula("system.rollup", "Budgetary total", "materials + Σ system labor + freight, then + contingency  →  materials + Σ(system material × labor % × tier ×) + (materials × freight%), × (1 + contingency%)"),
      formula("system.sell", "Sell price from cost", "sell = cost × (1 + markup)"),
      formula("system.tier", "Good / Better / Best", "each line: cost × (tier cost ×), price × (tier price ×)"),
      formula("system.margin", "Blended markup", "markup = (materialsRevenue − materialsCost) ÷ materialsCost"),
      formula("system.estline", "Estimator line (detailed quotes)", "ext price = qty × unit price   ·   ext cost = qty × unit cost   ·   per-section markup 0–125%, freight 0–15% of materials"),
    ],
  },
  {
    key: "tiers", label: "Customer tiers", live: true,
    sub: "Per-customer markup — punch item 11 (D87; markup since #367). Tier lives on the PERSON, company is fallback.",
    note: "The resolved tier's markup SEEDS pricing everywhere (estimator labor & curtains) and is stamped onto each quote at creation — estimators can still override per quote. Not visible to customers. Resolution: quote's attn contact → their company → Base.",
    items: [
      rate("tiers.base", "Base markup", 43, "%", { min: 0, max: 150, step: 1, help: "The default tier — every customer without an assigned tier prices here.  sell = cost × (1 + markup)" }),
      rate("tiers.copper", "Copper markup", 37, "%", { min: 0, max: 150, step: 1 }),
      rate("tiers.silver", "Silver markup", 28, "%", { min: 0, max: 150, step: 1 }),
      rate("tiers.gold", "Gold markup", 25, "%", { min: 0, max: 150, step: 1 }),
      rate("tiers.platinum", "Platinum markup", 18, "%", { min: 0, max: 150, step: 1 }),
      rate("tiers.reseller", "Reseller markup", 11, "%", { min: 0, max: 150, step: 1 }),
      rate("tiers.employee", "Employee markup", 5, "%", { min: 0, max: 150, step: 1 }),
      formula("tiers.resolution", "Tier resolution (design §4.7)", "quote's designated contact's tier  →  else their company's tier  →  else Base   ·   stamped on the quote at creation; each revision re-stamps at cut time"),
    ],
  },
  {
    key: "travel", label: "Travel & mileage", live: true,
    sub: "Drive estimate (distance and drive time to a venue)",
    note: "Live — road factor and speed feed the offline drive fallback (live OSRM routing still overrides them when a cached/live route is available).",
    items: [
      rate("travel.roadFactor", "Straight-line → road factor", 1.25, "×", { min: 1, max: 2, step: 0.05, store: "travel", key: "roadFactor", help: "Bumps as-the-crow-flies distance up to road distance." }),
      rate("travel.mph", "Assumed average speed", 50, "mph", { min: 20, max: 75, step: 1, store: "travel", key: "mph" }),
      formula("travel.miles", "Estimated road miles", "miles = straightLineMiles × roadFactor"),
      formula("travel.time", "Estimated drive time", "minutes = (miles ÷ mph) × 60"),
    ],
  },
  {
    key: "catalog", label: "Catalog markup", live: true,
    sub: "Parts & price books",
    note: "The default markup for a part with no list price (cost × (1 + markup)). Per-part list vs. cost is maintained in the Catalog.",
    items: [
      rate("catalog.defaultMargin", "Default part markup", 43, "%", { min: 0, max: 150, step: 1, store: "catalog", key: "defaultMargin", pctStored: true }),
      formula("catalog.list", "List price from cost", "list = cost × (1 + markup)"),
    ],
  },
  {
    key: "fixture", label: "Lighting fixtures", live: true,
    sub: "Estimator → Configure fixture pop-out",
    note: "Live — editing a rate here reprices the Estimator's fixture configurator immediately (shared with estimator-data.ts's fixMounts()/fixAcc()/fixPwr()/fixLamps(), which source PRICE from this store). Each fixture adds one combined priced line; hang/focus labor is left to Configure labor. Cost (for markup) isn't editable here — it stays in the estimator's fixture tables. Placeholder add-on rates — swap for real numbers as pricing firms up.",
    items: [
      rate("fixture.mountCclamp", "Mount — C-clamp", 18, "$", { min: 0, max: 200, step: 1, store: "fixture", key: "mountCclamp" }),
      rate("fixture.mountHalfCoupler", "Mount — half-coupler", 24, "$", { min: 0, max: 200, step: 1, store: "fixture", key: "mountHalfCoupler" }),
      rate("fixture.mountFloorBase", "Mount — floor base", 45, "$", { min: 0, max: 300, step: 1, store: "fixture", key: "mountFloorBase" }),
      rate("fixture.mountTruss", "Mount — truss", 32, "$", { min: 0, max: 300, step: 1, store: "fixture", key: "mountTruss" }),
      rate("fixture.accColorFrame", "Accessory — color frame", 14, "$", { min: 0, max: 200, step: 1, store: "fixture", key: "accColorFrame" }),
      rate("fixture.accGel", "Accessory — gel / media", 9, "$", { min: 0, max: 200, step: 1, store: "fixture", key: "accGel" }),
      rate("fixture.accGobo", "Accessory — gobo", 34, "$", { min: 0, max: 300, step: 1, store: "fixture", key: "accGobo" }),
      rate("fixture.accBarnDoor", "Accessory — barn door", 58, "$", { min: 0, max: 300, step: 1, store: "fixture", key: "accBarnDoor" }),
      rate("fixture.accTopHat", "Accessory — top hat", 26, "$", { min: 0, max: 200, step: 1, store: "fixture", key: "accTopHat" }),
      rate("fixture.accSafety", "Accessory — safety cable", 12, "$", { min: 0, max: 100, step: 1, store: "fixture", key: "accSafety" }),
      rate("fixture.pwrEdison", "Power — edison cable", 22, "$", { min: 0, max: 300, step: 1, store: "fixture", key: "pwrEdison" }),
      rate("fixture.pwrTwistLock", "Power — twist-lock cable", 34, "$", { min: 0, max: 300, step: 1, store: "fixture", key: "pwrTwistLock" }),
      rate("fixture.pwrSoca", "Power — soca / multicable", 78, "$", { min: 0, max: 500, step: 1, store: "fixture", key: "pwrSoca" }),
      rate("fixture.dataDMX", "Data — DMX cable", 26, "$", { min: 0, max: 300, step: 1, store: "fixture", key: "dataDMX" }),
      rate("fixture.pwrDimmer", "Power — dimmer / relay channel", 55, "$", { min: 0, max: 400, step: 1, store: "fixture", key: "pwrDimmer" }),
      rate("fixture.lamp575", "Lamp — 575W HPL", 22, "$", { min: 0, max: 200, step: 1, store: "fixture", key: "lamp575" }),
      rate("fixture.lamp750", "Lamp — 750W HPL", 26, "$", { min: 0, max: 200, step: 1, store: "fixture", key: "lamp750" }),
      rate("fixture.lamp1000", "Lamp — 1000W", 34, "$", { min: 0, max: 300, step: 1, store: "fixture", key: "lamp1000" }),
      rate("fixture.customCostFactor", "Manual entry — cost basis", 0.66, "×", { min: 0.3, max: 1, step: 0.01, store: "fixture", key: "customCostFactor", help: "When a fixture is entered manually, cost = unit price × this (0.66 ≈ 52 % markup)." }),
      formula("fixture.unit", "Fixture unit price", "unit = fixtureList (or manual) + mounting + Σ accessories + Σ power/data + lamp"),
      formula("fixture.line", "Fixture line (one combined line)", "ext = unit × qty   ·   cost/ea = fixtureCost + add-on costs   ·   hang/focus labor left to Configure labor"),
    ],
  },
  {
    key: "labor", label: "Install labor", live: true,
    sub: "Estimator → Configure labor",
    note: "Live — Configure labor on every estimate reads these rates. A saved labor line keeps its price until Configure labor is reopened on it. The Labor parts in the Catalog are no longer used for this.",
    items: [
      ...INSTALL_LABOR_RATE_ROWS.map((r) =>
        rate(installLaborRateId(r.sku), r.label, INSTALL_LABOR_RATE_DEFAULTS[r.sku], r.unit, { min: r.min, max: r.max, step: r.step, store: "labor", key: r.sku, help: r.help })
      ),
      formula("labor.crew", "Crew labor (per mobilization)", "straight time = people × days × min(8, hours per day)   ·   supervisor hours = days × min(8, hours per day), the rest at the installer rate   ·   overtime = people × days × hours past 8"),
      formula("labor.travel", "Travel (per mobilization)", "vehicles = rooms = people ÷ 2, rounded up   ·   mileage = miles RT × vehicles (× days on a local trip)   ·   travel trip: hotel = days × rooms, per diem = people × days   ·   lift = one rental per 5 days"),
      formula("labor.sell", "Labor price", "cost = Σ mobilizations + PM + in-house + drafting hours + misc   ·   sell = cost × (1 + markup)"),
    ],
  },
  {
    key: "curtains", label: "Curtain sewing", live: true,
    sub: "Sewing labor on every curtain estimate (#227)",
    note: "Live — a fabric's catalog $/sq ft is fabric cost only; every curtain estimate adds this sewing labor on top. A typed Rose Brand / vendor cost is the full cost and gets no adder.",
    items: [
      rate(SEWING_PCT_ID, "Sewing labor adder", DEFAULT_SEWING_PCT, "%", { min: 0, max: SEWING_PCT_MAX, step: 0.5, help: "cost = sewn area × fabric $/sq ft × (1 + this %)" }),
      formula("curtains.cost", "Curtain cost", "cost = sewn area × fabric $/sq ft × (1 + sewing %)   ·   sewn area = finished width × (1 + fullness) × height   ·   sell = cost × (1 + markup)"),
    ],
  },
  {
    key: "bonuses", label: "Estimator bonuses", live: true,
    sub: "The automatic package and estimator bonus lines on every Estimator system (#330)",
    note: "Live for DRAFT estimates only — a draft re-figures its bonus lines at these rates on its next save. A sent, won or lost estimate keeps the rates its lines were figured at, so its price never moves. 0–20 %.",
    items: [
      rate(BONUS_PACKAGE_RATE_ID, "Package bonus", BONUS_PACKAGE_PCT * 100, "% of system cost", { min: 0, max: BONUS_RATE_MAX_PCT, step: 0.5, help: "on a system with labor: cost × this, marked up at the system's blended markup" }),
      rate(BONUS_ESTIMATOR_RATE_ID, "Estimator bonus", BONUS_ESTIMATOR_PCT * 100, "% of system price", { min: 0, max: BONUS_RATE_MAX_PCT, step: 0.5, help: "the system's price × this, at cost; split between Lead estimator and Prepared by at Won" }),
    ],
  },
  {
    key: "portal", label: "Freight", live: true,
    sub: "Freight by distance",
    note: "Freight: base % under the first step, + step % for every full step of drive miles from the quoting office, never above the cap. Unknown distance charges the cap. The Estimator pre-fills new sections with it.",
    items: [
      rate(FREIGHT_RATE_IDS.base, "Freight — base", DEFAULT_FREIGHT_RULE.basePct, "%", { min: 0, max: 20, step: 0.5, help: "freight % for venues under the first step" }),
      rate(FREIGHT_RATE_IDS.stepMiles, "Freight — step distance", DEFAULT_FREIGHT_RULE.stepMiles, "mi", { min: 1, max: 2000, step: 10, help: "each full step of drive miles adds the step %" }),
      rate(FREIGHT_RATE_IDS.stepPct, "Freight — per step", DEFAULT_FREIGHT_RULE.stepPct, "%", { min: 0, max: 10, step: 0.5 }),
      rate(FREIGHT_RATE_IDS.cap, "Freight — cap", DEFAULT_FREIGHT_RULE.capPct, "%", { min: 0, max: 30, step: 0.5, help: "also charged when the venue's distance is unknown" }),
    ],
  },
];

let BY_ID: Record<string, PricingEntry> = {};
function reindex(): void {
  BY_ID = {};
  for (const g of GROUPS) for (const it of g.items) BY_ID[it.id] = it;
}
reindex();

/* ---------- engine-backed stores (rates proxied to a pricing engine's own blob, so editing is LIVE) ---------- */

type EngineStore = "travel" | "catalog" | "fixture" | "labor";
/** Engine stores that are a plain rates blob over defaults. `labor` (#380) is not: it seeds once and filters its keys. */
type BlobEngineStore = Exclude<EngineStore, "labor">;

const ENGINE_BLOBS: Record<BlobEngineStore, [string, Record<string, number>]> = {
  travel: [TRAVEL_RATES_BLOB, TRAVEL_RATE_DEFAULTS],
  catalog: [CATALOG_RATES_BLOB, CATALOG_RATE_DEFAULTS],
  fixture: [FIXTURE_RATES_BLOB, FIXTURE_RATE_DEFAULTS],
};

async function engineGet(store: EngineStore): Promise<Record<string, number>> {
  await ensureMarkupSettings();
  if (store === "labor") return getInstallLaborRates();
  const [blob, defaults] = ENGINE_BLOBS[store];
  return withoutBasisKeys(await getBlob(blob, { ...defaults }));
}

async function engineSet(
  store: EngineStore,
  patch: Record<string, number>
): Promise<void> {
  await ensureMarkupSettings();
  if (store === "labor") return setInstallLaborRates(patch);
  await setBlob(ENGINE_BLOBS[store][0], patch);
}

/* ---------- value get / set ---------- */

export async function value(
  item: PricingEntry | string
): Promise<number | null> {
  await ensureMarkupSettings();
  const it = typeof item === "string" ? BY_ID[item] : item;
  if (!it || it.kind !== "rate") return null;
  if (it.store !== "general") {
    const r = await engineGet(it.store);
    let v: number | undefined = r[it.key || it.id];
    if (v == null) v = it.pctStored ? it.def / 100 : it.def;
    return it.pctStored ? Math.round(v * 1000) / 10 : v;
  }
  const g = await getBlob<Record<string, number | null>>(PRICING_RULES_BLOB, {});
  const gv = g[it.id];
  if (gv != null) return gv;
  return it.def;
}

/** The value a rate falls back to when it has none of its own — its registry def (what the Estimating Rules row shows as its default and resets to). */
export async function defaultOf(item: PricingEntry | string): Promise<number | null> {
  const it = typeof item === "string" ? BY_ID[item] : item;
  if (!it || it.kind !== "rate") return null;
  return it.def;
}

/* ---------- #381: "last changed by / when" stamps (display-only; their own blob, never a rates blob) ---------- */

function allRates(): RateEntry[] {
  const out: RateEntry[] = [];
  for (const g of GROUPS) for (const it of g.items) if (it.kind === "rate") out.push(it);
  return out;
}

/** Every registered rate's stamp (rate id → who last changed it, and when). Rates never changed through
 *  Estimating Rules have none. */
export async function getRuleStamps(): Promise<Record<string, RuleStamp>> {
  const blob = await getBlob<Record<string, unknown>>(PRICING_RULE_STAMPS_BLOB, {});
  return ruleStampsFrom(blob, allRates().map((it) => it.id));
}

/**
 * Run a rate write for `actor` and stamp the rates in `rates` whose EFFECTIVE value it changed — one transaction,
 * so a stamp can't be stored without its change (or the change without its stamp), and a write that throws stamps
 * nothing. A no-op (same value, an out-of-range value clamped back to the current one) changes nothing and is not
 * stamped. Without a usable actor the write runs exactly as before #381 and nothing is stamped.
 */
async function stamped(actor: RuleActor | null | undefined, rates: RateEntry[], write: () => Promise<void>): Promise<void> {
  const who = ruleActor(actor);
  if (!who || !rates.length) return write();
  await ensureMarkupSettings();
  await withTransaction(async () => {
    const read = async () => {
      const m: Record<string, number | null> = {};
      for (const it of rates) m[it.id] = await value(it);
      return m;
    };
    const before = await read();
    await write();
    const ids = changedRateIds(before, await read());
    if (!ids.length) return;
    const stamp = stampFor(who, Date.now());
    await setBlob(PRICING_RULE_STAMPS_BLOB, Object.fromEntries(ids.map((id) => [id, stamp])));
  });
}

/** Reset one rate (Estimating Rules' per-row ↺) to its registry def. `actor` (#381) stamps it when the value moves. */
export async function resetValue(item: PricingEntry | string, actor?: RuleActor | null): Promise<void> {
  await ensureMarkupSettings();
  const it = typeof item === "string" ? BY_ID[item] : item;
  if (!it || it.kind !== "rate") return;
  await setValue(it, it.def, actor);
}

/** Set one rate (clamped to its range). `actor` (#381): the signed-in admin — stamps the rate when its value
 *  actually changes; omit it (tests, scripts) and no stamp is written. */
export async function setValue(
  item: PricingEntry | string,
  val: number | string,
  actor?: RuleActor | null
): Promise<void> {
  await ensureMarkupSettings();
  const it = typeof item === "string" ? BY_ID[item] : item;
  if (!it || it.kind !== "rate") return;
  const v = typeof val === "number" ? val : parseFloat(val);
  if (isNaN(v)) return;
  await stamped(actor, [it], () => writeValue(it, v));
}

async function writeValue(it: RateEntry, val: number): Promise<void> {
  const v = Math.max(it.min, Math.min(it.max, val));
  if (it.store !== "general") {
    await engineSet(it.store, { [it.key || it.id]: it.pctStored ? v / 100 : v });
    return;
  }
  await setBlob(PRICING_RULES_BLOB, { [it.id]: v });
}

export async function isDefault(item: PricingEntry | string): Promise<boolean> {
  const it = typeof item === "string" ? BY_ID[item] : item;
  if (!it || it.kind !== "rate") return true;
  const v = await value(it);
  const def = await defaultOf(it);
  return v == null || def == null || Math.abs(v - def) < 1e-9;
}

/** Reset every rate to its registry default. `actor` (#381) stamps exactly the rates whose value moved; earlier
 *  stamps of rates that were already at their default are kept (a reset never erases history). */
export async function resetAll(actor?: RuleActor | null): Promise<void> {
  await ensureMarkupSettings();
  await stamped(actor, allRates(), writeResetAll);
}

async function writeResetAll(): Promise<void> {
  // writeGeneral({}) in the prototype replaced the blob; setBlob merges, so
  // overrides are cleared by nulling every general rate key (value() treats
  // null as "no override" and falls back to def).
  const clear: Record<string, null> = {};
  for (const g of GROUPS)
    for (const it of g.items)
      if (it.kind === "rate" && it.store === "general") clear[it.id] = null;
  await setBlob(PRICING_RULES_BLOB, clear);
  await setBlob(TRAVEL_RATES_BLOB, { ...TRAVEL_RATE_DEFAULTS });
  await setBlob(CATALOG_RATES_BLOB, { ...CATALOG_RATE_DEFAULTS });
  await setBlob(FIXTURE_RATES_BLOB, { ...FIXTURE_RATE_DEFAULTS });
  // #380/#381: seed first (so a reset can never be followed by a catalog seed), then every rate that has a row goes
  // to its registry default. A hidden rate (Video) keeps its stored value.
  await setInstallLaborRates(installLaborResetPatch());
}

/** Read a general rate by id with fallback. */
export async function num(id: string, fb: number): Promise<number> {
  const it = BY_ID[id];
  if (!it) return fb;
  const v = await value(it);
  return v == null ? fb : v;
}

/** num() as a fraction: frac('system.freightPct', 0.05) → 0.05 when default. */
export async function frac(id: string, fb?: number): Promise<number> {
  return (await num(id, fb != null ? fb * 100 : 0)) / 100;
}

/** #227 late: the curtain sewing % (a percent number, 10 = 10 %) — one read of the general blob. */
export async function loadCurtainSewingPct(): Promise<number> {
  await ensureMarkupSettings();
  const g = await getBlob<Record<string, number | null>>(PRICING_RULES_BLOB, {});
  return sewingPctFrom(g[SEWING_PCT_ID]);
}

/** Jeff 2026-10-15 #19: the Estimator bonus rates (fractions) — one read of the general blob. */
export async function loadBonusRates(): Promise<BonusRates> {
  await ensureMarkupSettings();
  const g = await getBlob<Record<string, number | null>>(PRICING_RULES_BLOB, {});
  return bonusRatesFrom(g[BONUS_PACKAGE_RATE_ID], g[BONUS_ESTIMATOR_RATE_ID]);
}

/* ---------- export ---------- */

function csvCell(s: unknown): string {
  const str = s == null ? "" : String(s);
  return /[",\n]/.test(str) ? '"' + str.replace(/"/g, '""') + '"' : str;
}

export async function exportCSV(): Promise<string> {
  // #381: "Changed by" / "Changed at" come AFTER the existing columns, so earlier columns keep their positions.
  const lines = ["Area,Item,Type,Value,Unit,Detail,Changed by,Changed at"];
  const stamps = await getRuleStamps();
  for (const g of GROUPS) {
    for (const it of g.items) {
      if (it.kind === "rate") {
        const s = stamps[it.id];
        lines.push(
          [g.label, it.label, "Rate", await value(it), it.unit, it.help].map(csvCell).join(",") +
            // The name is typed by a person: the shared cell guards it against spreadsheet formula injection.
            "," + guardedCsvCell(s ? s.byName : "") + "," + (s ? new Date(s.at).toISOString() : "")
        );
      } else
        lines.push(
          [g.label, it.label, "Formula", "", "", it.expr].map(csvCell).join(",")
        );
    }
  }
  return lines.join("\n") + "\n";
}

export async function exportJSON(): Promise<string> {
  const out: {
    exportedAt: string;
    version: number;
    rates: Record<string, number | null>;
    /** #381: rate id → who last changed it and when (only rates changed through Estimating Rules). */
    changes: Record<string, { by: string; byName: string; at: number; atIso: string }>;
  } = { exportedAt: new Date().toISOString(), version: 1, rates: {}, changes: {} };
  for (const g of GROUPS)
    for (const it of g.items)
      if (it.kind === "rate") out.rates[it.id] = await value(it);
  for (const [id, s] of Object.entries(await getRuleStamps())) out.changes[id] = { ...s, atIso: new Date(s.at).toISOString() };
  return JSON.stringify(out, null, 2);
}

/** Download filename the prototype used: Peak_estimating_rules_YYYYMMDD.<ext>. */
export function exportFileName(ext: "csv" | "json"): string {
  const d = new Date();
  const p = (n: number): string => (n < 10 ? "0" + n : "" + n);
  return `Peak_estimating_rules_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}.${ext}`;
}

/* ---------- registration: keep the master list complete as estimating code grows ---------- */

function groupOf(key: string): PricingGroup | null {
  for (const g of GROUPS) if (g.key === key) return g;
  return null;
}

export type GroupDef = {
  key: string;
  label?: string;
  sub?: string;
  note?: string;
  live?: boolean;
};

export function defineGroup(def: GroupDef): PricingGroup {
  const existing = groupOf(def.key);
  if (existing) {
    if (def.label != null) existing.label = def.label;
    if (def.sub != null) existing.sub = def.sub;
    if (def.note != null) existing.note = def.note;
    if (def.live != null) existing.live = !!def.live;
    return existing;
  }
  const g: PricingGroup = {
    key: def.key,
    label: def.label || def.key,
    sub: def.sub || "",
    note: def.note || "",
    live: !!def.live,
    items: [],
  };
  GROUPS.push(g);
  return g;
}

export function register(
  groupKey: string,
  entry: PricingEntry
): PricingEntry | null {
  if (!entry || !entry.id) return null;
  const g = groupOf(groupKey) || defineGroup({ key: groupKey, label: groupKey });
  const idx = g.items.findIndex((it) => it.id === entry.id);
  if (idx >= 0) g.items[idx] = entry;
  else g.items.push(entry);
  reindex();
  return entry;
}

export function addRate(
  groupKey: string,
  id: string,
  label: string,
  def: number,
  unit?: string,
  o?: RateOptions
): RateEntry {
  return register(groupKey, rate(id, label, def, unit, o)) as RateEntry;
}

export function addFormula(
  groupKey: string,
  id: string,
  label: string,
  expr: string,
  help?: string
): FormulaEntry {
  return register(groupKey, formula(id, label, expr, help)) as FormulaEntry;
}
