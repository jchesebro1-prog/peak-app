/**
 * #380 — the Estimator's install labor rates (Configure labor), PURE: no DB, no store import, so the client
 * Estimator bundle and the server pricing registry (`@/lib/stores/pricing`) can both read it.
 *
 * The rates used to be the cost of the catalog parts in category "Labor" (sku → cost). They now live in
 * Estimating Rules → Install labor (settings blob `install_labor_rates`, keyed by the SAME rate SKUs), seeded
 * ONCE from those catalog costs so no estimate changes price on the day of the switch. The catalog rows stay in
 * the catalog; nothing reads them for Configure labor any more.
 */

/** Built-in default per rate SKU — what a rate resets to, and what Configure labor falls back to when the
 *  server sends no value for a SKU. (Re-exported as LABOR_RATES_FALLBACK from estimator-data.ts.) */
export const INSTALL_LABOR_RATE_DEFAULTS: Record<string, number> = {
  "RIG-LBR": 50, "RIG-OT": 75, "RIG-SUP": 75,
  "LIG-LBR": 45, "LIG-OT": 60, "LIG-SUP": 75,
  "AUD-LBR": 48, "AUD-OT": 70, "AUD-SUP": 72,
  "VID-LBR": 48, "VID-OT": 70, "VID-SUP": 72,
  "OTH-LBR": 50, "OTH-OT": 75, "OTH-SUP": 75,
  "SHP-PM": 90, "SHP-IN": 40, "DRF-SUB": 50,
  "TVL-MIL": 1, "TVL-HTL": 140, "TVL-FOD": 70,
  "EQP-LIFT": 750,
};

/** Discipline code → label (the Configure labor scope names). */
export const INSTALL_LABOR_DISC_LABEL: Record<string, string> = {
  RIG: "Rigging",
  LIG: "Lighting",
  AUD: "Audio / Video",
  VID: "Video",
  OTH: "Other",
};

/** One Estimating Rules row. `sku` is both the blob key and the SKU Configure labor asks for. */
export type InstallLaborRateRow = {
  sku: string;
  label: string;
  unit: string;
  min: number;
  max: number;
  step: number;
  help: string;
};

const ROLE_ROWS: ReadonlyArray<[suffix: string, role: string, help: string]> = [
  ["LBR", "Installer", "straight-time crew hours (up to 8 h a day), less the one supervisor"],
  ["OT", "Overtime", "every crew hour past 8 h a day"],
  ["SUP", "Supervisor", "one person's straight-time hours on each mobilization"],
];

/**
 * #381: disciplines that keep their rates (defaults, stored blob, `getInstallLaborRates`) but have NO Estimating
 * Rules row. Video is not a scope in Configure labor; only an older labor draft saved under it reads VID-*, and it
 * must keep pricing exactly as before.
 */
export const INSTALL_LABOR_HIDDEN_DISCIPLINES: readonly string[] = ["VID"];

function disciplineRows(): InstallLaborRateRow[] {
  const rows: InstallLaborRateRow[] = [];
  for (const disc of Object.keys(INSTALL_LABOR_DISC_LABEL)) {
    if (INSTALL_LABOR_HIDDEN_DISCIPLINES.includes(disc)) continue;
    for (const [suffix, role, help] of ROLE_ROWS) {
      rows.push({
        sku: `${disc}-${suffix}`,
        label: `${INSTALL_LABOR_DISC_LABEL[disc]} — ${role.toLowerCase()}`,
        unit: "$/hr",
        min: 0,
        max: 500,
        step: 1,
        help,
      });
    }
  }
  return rows;
}

/** Every install labor rate SHOWN in Estimating Rules, in display order: the disciplines (not the hidden ones), then shop, travel and equipment. */
export const INSTALL_LABOR_RATE_ROWS: readonly InstallLaborRateRow[] = [
  ...disciplineRows(),
  { sku: "SHP-PM", label: "Shop — project management", unit: "$/hr", min: 0, max: 500, step: 1, help: "PM hours (default: a % of the straight-time crew hours, by scope)" },
  { sku: "SHP-IN", label: "Shop — in-house labor", unit: "$/hr", min: 0, max: 500, step: 1, help: "in-house (fabrication) hours typed on the labor form" },
  { sku: "DRF-SUB", label: "Drafting & submittals", unit: "$/hr", min: 0, max: 500, step: 1, help: "drafting hours (default: 2 % of the straight-time crew hours)" },
  { sku: "TVL-MIL", label: "Travel — mileage", unit: "$/mi", min: 0, max: 10, step: 0.01, help: "round-trip miles × vehicles (one vehicle per 2 crew) — every day on a local trip, once on a travel trip" },
  { sku: "TVL-HTL", label: "Travel — hotel", unit: "$/night", min: 0, max: 1000, step: 1, help: "travel trips only: one room per 2 crew, per day on site" },
  { sku: "TVL-FOD", label: "Travel — per diem", unit: "$/day", min: 0, max: 500, step: 1, help: "travel trips only: per person, per day on site" },
  { sku: "EQP-LIFT", label: "Lift rental", unit: "$/rental", min: 0, max: 10000, step: 5, help: "one rental per 5 days on site (rounded up) when a mobilization needs a lift, unless a lift rate is typed on that mobilization" },
];

/** The settings blob (keyed by rate SKU). */
export const INSTALL_LABOR_RATES_BLOB = "install_labor_rates";
/** Stamp key on the blob: the one-time catalog seed has run (or the rates were reset before it could). Never a rate. */
export const INSTALL_LABOR_SEED_STAMP = "_seeded";

/** A usable stored / catalog rate: a finite number ≥ 0 (a numeric string counts, as the old `sku → cost` read let it). */
function rateNumber(v: unknown): number | null {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : null;
}

export function installLaborSeeded(blob: Record<string, unknown> | null | undefined): boolean {
  return !!blob && blob[INSTALL_LABOR_SEED_STAMP] === true;
}

/** The rates a stored blob resolves to: exactly the registry SKUs (stored value, else its default) — never the
 *  stamp, never an unknown key. */
export function installLaborRatesFrom(blob: Record<string, unknown> | null | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  for (const sku of Object.keys(INSTALL_LABOR_RATE_DEFAULTS)) out[sku] = rateNumber(blob?.[sku]) ?? INSTALL_LABOR_RATE_DEFAULTS[sku];
  return out;
}

/**
 * The one-time seed patch for the blob, or null when it is already stamped. Per SKU: a value already stored
 * wins (never overwrite an edit), else the catalog Labor part's cost when finite and ≥ 0, else the default.
 * Runs under updateBlob's row lock, so of two concurrent first reads one seeds and the other gets null.
 */
export function installLaborSeedPatch(current: Record<string, unknown>, catalogCosts: Record<string, unknown>): Record<string, unknown> | null {
  if (installLaborSeeded(current)) return null;
  const patch: Record<string, unknown> = { [INSTALL_LABOR_SEED_STAMP]: true };
  for (const sku of Object.keys(INSTALL_LABOR_RATE_DEFAULTS))
    patch[sku] = rateNumber(current[sku]) ?? rateNumber(catalogCosts[sku]) ?? INSTALL_LABOR_RATE_DEFAULTS[sku];
  return patch;
}

/** What Reset every rate writes: the default of every rate that HAS a row (#381: a hidden rate — Video — keeps its
 *  stored value; nobody could see or restore it). The store seeds first, so a reset never re-seeds afterwards. */
export function installLaborResetPatch(): Record<string, number> {
  const patch: Record<string, number> = {};
  for (const r of INSTALL_LABOR_RATE_ROWS) patch[r.sku] = INSTALL_LABOR_RATE_DEFAULTS[r.sku];
  return patch;
}

/** Estimating Rules registry id of a rate SKU. */
export function installLaborRateId(sku: string): string {
  return "labor." + sku;
}
