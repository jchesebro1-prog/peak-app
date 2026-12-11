import type { CatalogPart } from "@/lib/stores/catalog";
import { effectivePriceDate, type PriceDateSettings } from "./catalog-books";
import { capGraphemes, INVISIBLE_STRIP } from "./text-caps";
import { sanitizeRackLayout } from "./rack/layout";
import type { RackLayout, RackPlacement } from "./rack/types";
import { sanitizeStripConfig, type StripConfig } from "./rigging-config/types";

export const ASSEMBLY_ROLES = [
  "fixture", "lens", "mount", "accessory", "cable", "power", "data", "lamp", "other",
] as const;
export type AssemblyRole = (typeof ASSEMBLY_ROLES)[number];

export type FixtureAssemblyComponent = {
  sku: string;
  /** User-facing label used in the Estimator/BOM, independent of vendor copy. */
  label: string;
  role: AssemblyRole;
  /** Zero keeps the component available but does not add it by default. */
  defaultQty: number;
  /** Optional per-assembly landed-cost override, primarily for included ETC power cable. */
  costOverride?: number;
};

export type FixtureAssembly = {
  id: string;
  name: string;
  components: FixtureAssemblyComponent[];
};

export type ResolvedAssemblyComponent = FixtureAssemblyComponent & {
  desc: string;
  unit: string;
  cost: number;
  list: number;
  found: boolean;
};
export type ResolvedFixtureAssembly = Omit<FixtureAssembly, "components"> & {
  components: ResolvedAssemblyComponent[];
  /** #210 — the fixture's default hang position / circuit (Estimator pre-fill). */
  position?: string;
  circuit?: string;
  /** #246 — set by `allAssembliesFrom` (every kind); absent means a
   *  fixture (the legacy settings.fixtureAssemblies). */
  kind?: FixtureKind;
  /** #246 — a system's scope (systems only). */
  scope?: SystemScope;
};

export function sanitizeFixtureAssemblies(value: unknown): FixtureAssembly[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw): FixtureAssembly[] => {
    if (!raw || typeof raw !== "object") return [];
    const item = raw as Partial<FixtureAssembly>;
    const id = String(item.id || "").trim().slice(0, 80);
    const name = String(item.name || "").trim().slice(0, 160);
    if (!id || !name || !Array.isArray(item.components)) return [];
    const components = item.components.flatMap((part): FixtureAssemblyComponent[] => {
      if (!part || typeof part !== "object") return [];
      const p = part as Partial<FixtureAssemblyComponent>;
      const sku = String(p.sku || "").trim().slice(0, 160);
      if (!sku) return [];
      const role = ASSEMBLY_ROLES.includes(p.role as AssemblyRole) ? p.role as AssemblyRole : "other";
      const qty = Number(p.defaultQty);
      const costOverride = Number(p.costOverride);
      return [{
        sku,
        label: String(p.label || sku).trim().slice(0, 160) || sku,
        role,
        defaultQty: Number.isFinite(qty) ? Math.max(0, Math.round(qty * 100) / 100) : 0,
        ...(Number.isFinite(costOverride) && costOverride >= 0 ? { costOverride } : {}),
      }];
    });
    return components.length ? [{ id, name, components }] : [];
  });
}

export function resolveFixtureAssemblies(
  stored: unknown,
  catalog: Array<Pick<CatalogPart, "sku" | "desc" | "unit" | "cost" | "list">>
): ResolvedFixtureAssembly[] {
  const bySku = new Map(catalog.map((part) => [part.sku, part]));
  return sanitizeFixtureAssemblies(stored).map((assembly) => ({
    ...assembly,
    components: assembly.components.map((component) => {
      const part = bySku.get(component.sku);
      return {
        ...component,
        desc: part?.desc || "Catalog part not found",
        unit: part?.unit || "ea",
        cost: Number.isFinite(component.costOverride) ? component.costOverride! : Number(part?.cost) || 0,
        list: Number(part?.list) || 0,
        found: !!part,
      };
    }),
  }));
}

export function assemblyUnitTotals(assembly: ResolvedFixtureAssembly): { cost: number; sell: number } {
  return assembly.components.reduce(
    (totals, component) => ({
      cost: totals.cost + component.cost * component.defaultQty,
      sell: totals.sell + component.list * component.defaultQty,
    }),
    { cost: 0, sell: 0 }
  );
}

export function assemblyDescription(assembly: ResolvedFixtureAssembly): string {
  const included = assembly.components
    .filter((component) => component.defaultQty > 0)
    .map((component) => component.defaultQty === 1 ? component.label : `${component.label} ×${component.defaultQty}`);
  return included.length ? `${assembly.name} — ${included.join("; ")}` : assembly.name;
}

/* ---- #129 — subassemblies resolve live, like assemblies ------------------ */

export const FIXTURE_OPTION_CATEGORIES: readonly FixtureOptionCategory[] = ["data", "power", "mounting", "accessories"];

/** A catalog as an array or an already-built SKU map (#210 — the builder
 *  resolves many records against ~37k parts; build the map once). */
export type SkuLookup<P extends { sku: string }> = ReadonlyArray<P> | ReadonlyMap<string, P>;

export function toSkuMap<P extends { sku: string }>(catalog: SkuLookup<P>): ReadonlyMap<string, P> {
  if (catalog instanceof Map) return catalog as ReadonlyMap<string, P>;
  return new Map((catalog as ReadonlyArray<P>).map((p) => [p.sku, p] as const));
}

/** "Prices as of": the NEWEST effective price date among the given SKUs
 *  (lib/catalog-books effectivePriceDate), null when none is dated. */
export function pricesAsOf(
  skus: string[],
  catalog: SkuLookup<{ sku: string; mfr?: string; pricedAt?: number; priceDate?: number }>,
  settings: PriceDateSettings = {}
): number | null {
  const bySku = toSkuMap(catalog);
  let newest: number | null = null;
  for (const sku of skus) {
    const part = bySku.get(sku);
    if (!part) continue;
    const at = effectivePriceDate(part, settings);
    if (at != null && (newest == null || at > newest)) newest = at;
  }
  return newest;
}

export type SubassemblyInput = {
  lightEngineSku: string;
  lensSku: string;
  /** Categories may be absent on older records and on the builder's draft. */
  options?: Partial<Record<FixtureOptionCategory, Array<{ sku: string; qty: number }>>>;
};

export type ResolvedSubassemblyPart = { sku: string; name: string; cost: number; found: boolean };
export type ResolvedSubassemblyOption = ResolvedSubassemblyPart & { qty: number };

export type ResolvedSubassembly = {
  lightEngine: ResolvedSubassemblyPart;
  lens: ResolvedSubassemblyPart;
  options: Record<FixtureOptionCategory, ResolvedSubassemblyOption[]>;
  optionsCost: number;
  cost: number;
  /** Equals cost — the legacy save-time formula priced fixtures at cost. */
  price: number;
  /** SKUs no longer in the catalog (priced at 0 above). */
  missing: string[];
  pricesAsOf: number | null;
};

/**
 * Price a fixture subassembly from the CURRENT catalog — exactly the formula
 * saveFixtureAction used to freeze at save time (engine cost + lens cost +
 * Σ option cost × qty), so a price-list import re-prices every fixture at
 * once. The saved record keeps its build-time numbers as `snapshot`.
 */
export function resolveSubassembly(
  sub: SubassemblyInput,
  catalog: Array<Pick<CatalogPart, "sku" | "desc" | "cost"> & { mfr?: string; pricedAt?: number; priceDate?: number }>,
  settings: PriceDateSettings = {}
): ResolvedSubassembly {
  const bySku = new Map(catalog.map((p) => [p.sku, p]));
  const missing: string[] = [];
  const partOf = (sku: string): ResolvedSubassemblyPart => {
    const p = bySku.get(sku);
    if (!p) {
      if (sku) missing.push(sku);
      return { sku, name: sku || "—", cost: 0, found: false };
    }
    return { sku: p.sku, name: p.desc, cost: Number(p.cost) || 0, found: true };
  };
  const lightEngine = partOf(sub.lightEngineSku);
  const lens = partOf(sub.lensSku);
  const options = { data: [], power: [], mounting: [], accessories: [] } as Record<FixtureOptionCategory, ResolvedSubassemblyOption[]>;
  let optionsCost = 0;
  const skus = [sub.lightEngineSku, sub.lensSku];
  for (const category of FIXTURE_OPTION_CATEGORIES) {
    for (const o of sub.options?.[category] || []) {
      const qty = Math.max(1, Math.round(Number(o.qty) || 1));
      const part = partOf(o.sku);
      options[category].push({ ...part, qty });
      optionsCost += part.cost * qty;
      skus.push(o.sku);
    }
  }
  const cost = lightEngine.cost + lens.cost + optionsCost;
  return { lightEngine, lens, options, optionsCost, cost, price: cost, missing, pricesAsOf: pricesAsOf(skus, catalog, settings) };
}


/* ======================================================================
   #210 — one fixture builder (spec 2026-09-25-fixture-builder-merge-design.md).
   One record type for fixtures and systems, stored in the `subassemblies`
   doc table (src/lib/stores/fixtures.ts). Pure: client components import
   the constants, the resolver and the input sanitizer.
   ====================================================================== */

export const FIXTURE_BOXES = ["data", "power", "mounting", "accessories"] as const;
export type FixtureBox = (typeof FIXTURE_BOXES)[number];
/** Pre-#210 name for the four boxes (the Subassemblies option categories). */
export type FixtureOptionCategory = FixtureBox;
export const FIXTURE_BOX_LABEL: Record<FixtureBox, string> = {
  data: "Data",
  power: "Power",
  mounting: "Mounting",
  accessories: "Accessories",
};

export const SYSTEM_SCOPES = ["Lighting", "Controls", "Audio", "Video", "Rigging", "Curtains", "Acoustical", "Pit", "Other"] as const;
export type SystemScope = (typeof SYSTEM_SCOPES)[number];

/** #228: "hardware" is a parts-list assembly (like a system) with no scope of
 *  its own — e.g. a Chain Wrap batten termination. On the plan it draws on
 *  the Equipment map row it is mapped on (grid-virtual-parts hardwareLayerFor).
 *  #296: "rack" is an equipment rack — a scoped parts list (like a system)
 *  plus an RU layout whose placed devices price as grouped parts (D574). */
export type FixtureKind = "fixture" | "system" | "hardware" | "rack";

/** One part line. qty ≥ 0; 0 = a compatible optional add-on (off by default). */
export type FixtureLine = { sku: string; label?: string; qty: number; costOverride?: number };

/** The light engine / lens row's optional extras. qty defaults to 1. Kept so
 *  a converted Assemblies-tab fixture member keeps its exact label, quantity
 *  and override (identical Estimator totals). */
export type HeadLine = { label?: string; qty?: number; costOverride?: number };

export type FixtureRecord = {
  id: string;
  kind: FixtureKind;
  label: string;
  description: string;
  /** System and rack. */
  scope?: SystemScope;
  /** Fixture only (#289): the portal catalog's "Packages & Assemblies" group
   *  this assembly lists under. Absent → "Other packages". Cleaned by
   *  `cleanPortalCategory`; always absent on a system / hardware record. */
  portalCategory?: string;
  /** Fixture: required. System: "". */
  lightEngineSku: string;
  lensSku: string | null;
  lightEngineLine?: HeadLine;
  lensLine?: HeadLine;
  lamp?: string;
  position?: string;
  circuit?: string;
  /** Fixture boxes (all four always present; empty for a system). */
  lines: Record<FixtureBox, FixtureLine[]>;
  /** System, hardware and rack — the one parts list (a rack's rack-level
   *  parts: frame, rails, PDU…; may be empty). */
  parts?: FixtureLine[];
  /** #296 — rack only: the RU layout. Placed devices live here, never in `parts`. */
  rack?: RackLayout;
  /** #385 — hardware only: the connector strip inputs this assembly was built
   *  from (qty always 1). `parts` is always re-derived from it on save. */
  strip?: StripConfig;
  /** Build-time numbers for the "was $X" badge (price = included sell). */
  snapshot?: { cost: number; price: number; pricedAt: number | null };
  /** Converted from an assembly with no fixture-role member (spec §3). */
  needsReview?: boolean;
  createdAt: number;
  createdBy: string;
  updatedAt: number;
  updatedBy: string;
  /** Provenance of a converted row; `names` = the old stored names, shown
   *  only as fallback display for a part missing from the catalog. */
  legacy?: { from: "assembly" | "subassembly"; names?: Record<string, string> };
};

/** #296: "rack" = a rack placement group (one per SKU). */
export type FixtureSlot = "lightEngine" | "lens" | FixtureBox | "parts" | "rack";

export type FixtureCatalogPart = { sku: string; desc: string; unit?: string; cost: number; list: number; mfr?: string; pricedAt?: number; priceDate?: number };

export type FixtureResolvable = Pick<FixtureRecord, "id" | "kind" | "label" | "lightEngineSku" | "lensSku" | "lines"> &
  Partial<Pick<FixtureRecord, "lightEngineLine" | "lensLine" | "parts" | "legacy" | "position" | "circuit" | "rack" | "scope">>;

export type ResolvedFixturePart = {
  slot: FixtureSlot;
  sku: string;
  /** line label → catalog desc → stored legacy name → SKU. */
  label: string;
  desc: string;
  unit: string;
  qty: number;
  /** Unit cost: costOverride ?? catalog cost (a missing part: override ?? 0). */
  cost: number;
  /** Unit sell: catalog list (a missing part: 0). */
  sell: number;
  found: boolean;
  /** qty > 0 — counted in the totals. */
  included: boolean;
  costOverride?: number;
};

export type ResolvedFixture = {
  id: string;
  kind: FixtureKind;
  label: string;
  position?: string;
  circuit?: string;
  parts: ResolvedFixturePart[];
  /** Σ over included parts of qty × unit cost / sell. */
  cost: number;
  sell: number;
  missing: string[];
  pricesAsOf: number | null;
};

/**
 * M1 (fix wave 1, #210) — the head line a light-engine/lens picker's `onPick`
 * should keep: a DIFFERENT part starts fresh (its old label/qty/costOverride
 * don't carry over onto the newly-picked part); re-picking the SAME part
 * (`pickedSku === current`) leaves whatever is already there untouched.
 */
export function headLineForPick(current: string, pickedSku: string, existing: HeadLine): HeadLine {
  return pickedSku === current ? existing : {};
}

function headToLine(sku: string, head?: HeadLine): FixtureLine {
  const qty = Number(head?.qty);
  return {
    sku,
    ...(head?.label ? { label: head.label } : {}),
    qty: Number.isFinite(qty) ? Math.max(0, qty) : 1,
    ...(head?.costOverride !== undefined ? { costOverride: head.costOverride } : {}),
  };
}

/** One priced line. A rack placement group (slot "rack") also carries the
 *  per-placement cost overrides its unit cost averages over (D574) —
 *  resolveFixture resolves them once the catalog cost is known. */
export type FixtureLinePart = { slot: FixtureSlot; line: FixtureLine; costOverrides?: Array<number | undefined> };

const FACE_ORDER = { front: 0, rear: 1 } as const;
const validOverride = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;

/**
 * #296 (D574) — a rack's priced lines: its rack-level parts, then one group
 * per placed SKU (any placement with a SKU — devices, shelves, blanks, vents,
 * shelf children; reserved slots have none) in first-appearance RU order
 * (RU low → high, front before rear, then lane; a shelf child sits at its
 * shelf's RU). qty = the SKU's non-optional placements; all optional → qty 0
 * (an optional add-on). `costOverrides` covers the included placements, or
 * every placement when none is included. Label = the first placement's.
 */
function rackLines(r: Pick<FixtureResolvable, "parts" | "rack">): FixtureLinePart[] {
  const out: FixtureLinePart[] = (r.parts || []).map((line) => ({ slot: "parts" as const, line }));
  const placements = Array.isArray(r.rack?.placements) ? r.rack.placements : [];
  const byId = new Map(placements.map((p) => [p.id, p] as const));
  const ruOf = (p: RackPlacement) => {
    const shelf = p.shelfId ? byId.get(p.shelfId) : undefined;
    return Number((shelf ?? p).ruStart) || 0;
  };
  const sorted = placements
    .filter((p) => p.kind !== "reserved" && typeof p.sku === "string" && p.sku.trim() !== "")
    .map((p, i) => ({ p, i, ru: ruOf(p) }))
    .sort((a, b) =>
      a.ru - b.ru ||
      (FACE_ORDER[a.p.face] ?? 0) - (FACE_ORDER[b.p.face] ?? 0) ||
      (a.p.lane ?? 0) - (b.p.lane ?? 0) ||
      a.i - b.i
    );
  const groups = new Map<string, RackPlacement[]>();
  for (const { p } of sorted) {
    const g = groups.get(p.sku!);
    if (g) g.push(p);
    else groups.set(p.sku!, [p]);
  }
  for (const [sku, group] of groups) {
    const included = group.filter((p) => !p.optional);
    const priced = included.length ? included : group;
    const label = group[0].label;
    out.push({
      slot: "rack",
      line: { sku, ...(label ? { label } : {}), qty: included.length },
      costOverrides: priced.map((p) => validOverride(p.costOverride)),
    });
  }
  return out;
}

/** Every priced line in form order: light engine, lens, then the four boxes
 *  (fixture) — or the one parts list (system, hardware) — or a rack's parts
 *  then its placement groups (#296). */
export function fixtureLineParts(
  r: Pick<FixtureResolvable, "kind" | "lightEngineSku" | "lensSku" | "lines" | "lightEngineLine" | "lensLine" | "parts" | "rack">
): FixtureLinePart[] {
  if (r.kind === "rack") return rackLines(r);
  if (r.kind !== "fixture") return (r.parts || []).map((line) => ({ slot: "parts" as const, line }));
  const out: FixtureLinePart[] = [];
  if (r.lightEngineSku) out.push({ slot: "lightEngine", line: headToLine(r.lightEngineSku, r.lightEngineLine) });
  if (r.lensSku) out.push({ slot: "lens", line: headToLine(r.lensSku, r.lensLine) });
  for (const box of FIXTURE_BOXES) for (const line of r.lines?.[box] || []) out.push({ slot: box, line });
  return out;
}

/** Every SKU a record prices, once — the save action's targeted catalog read. */
export function fixtureSkus(r: Parameters<typeof fixtureLineParts>[0]): string[] {
  return [...new Set(fixtureLineParts(r).map((x) => x.line.sku).filter(Boolean))];
}

/**
 * Price a fixture or system from the CURRENT catalog (spec §4) — the
 * Assemblies rule: cost = costOverride ?? catalog cost, sell = catalog list.
 * Only qty ≥ 1 lines count; a qty-0 optional line lists its unit numbers.
 * A missing part is found:false, sells at 0 and costs its override or 0
 * (the same as resolveFixtureAssemblies, so converted totals are identical).
 */
export function resolveFixture(
  r: FixtureResolvable,
  catalog: SkuLookup<FixtureCatalogPart>,
  settings: PriceDateSettings = {}
): ResolvedFixture {
  const bySku = toSkuMap(catalog);
  const names = r.legacy?.names || {};
  const missing: string[] = [];
  const parts = fixtureLineParts(r).map(({ slot, line, costOverrides }): ResolvedFixturePart => {
    const p = bySku.get(line.sku);
    if (!p && line.sku && !missing.includes(line.sku)) missing.push(line.sku);
    // #296 (D574): a rack group's unit cost is the mean of (override ??
    // catalog cost) over its placements — set only when one has an override.
    const override = costOverrides
      ? costOverrides.some((o) => o !== undefined)
        ? costOverrides.reduce<number>((sum, o) => sum + (o ?? (Number(p?.cost) || 0)), 0) / costOverrides.length
        : undefined
      : validOverride(line.costOverride);
    const qty = Math.max(0, Number(line.qty) || 0);
    return {
      slot,
      sku: line.sku,
      label: line.label || p?.desc || names[line.sku] || line.sku,
      desc: p?.desc || names[line.sku] || "Catalog part not found",
      unit: p?.unit || "ea",
      qty,
      cost: override ?? (Number(p?.cost) || 0),
      sell: Number(p?.list) || 0,
      found: !!p,
      included: qty > 0,
      ...(override !== undefined ? { costOverride: override } : {}),
    };
  });
  let cost = 0;
  let sell = 0;
  for (const part of parts) {
    if (!part.included) continue;
    cost += part.cost * part.qty;
    sell += part.sell * part.qty;
  }
  return {
    id: r.id,
    kind: r.kind,
    label: r.label,
    ...(r.position ? { position: r.position } : {}),
    ...(r.circuit ? { circuit: r.circuit } : {}),
    parts,
    cost,
    sell,
    missing,
    pricesAsOf: pricesAsOf(parts.map((p) => p.sku), bySku, settings),
  };
}

/** assemblyDescription's "Name — label×qty; …" format over included parts. */
export function fixtureDescription(r: ResolvedFixture): string {
  const included = r.parts.filter((p) => p.included).map((p) => (p.qty === 1 ? p.label : `${p.label} ×${p.qty}`));
  return included.length ? `${r.label} — ${included.join("; ")}` : r.label;
}

export type FixtureInput = {
  id?: string | null;
  kind?: string;
  label?: string;
  description?: string;
  scope?: string;
  lightEngineSku?: string;
  lensSku?: string | null;
  lightEngineLine?: HeadLine;
  lensLine?: HeadLine;
  lamp?: string;
  position?: string;
  circuit?: string;
  /** #289 — fixture kind only; cleaned by `cleanPortalCategory`. */
  portalCategory?: string;
  lines?: Partial<Record<FixtureBox, FixtureLine[]>>;
  parts?: FixtureLine[];
  /** #296 — rack kind only; cleaned by `sanitizeRackLayout`. */
  rack?: unknown;
  /** #385 — hardware kind only; cleaned by `sanitizeStripConfig`, qty forced to 1. */
  strip?: unknown;
};

/** A sanitized record body — the store adds id, stamps, snapshot. */
export type CleanFixture = Omit<FixtureRecord, "id" | "snapshot" | "needsReview" | "legacy" | "createdAt" | "createdBy" | "updatedAt" | "updatedBy">;

const text = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max);

/** #289: the longest portal category a fixture can carry. */
export const PORTAL_CATEGORY_MAX = 60;

/** #289: line-break controls → space, then invisible/control characters
 *  stripped (`INVISIBLE_STRIP`, as portal quote names), whitespace runs
 *  collapsed, trimmed, cap at 60 characters — code points,
 *  never splitting a grapheme (`capGraphemes`, as portal quote names); a cut
 *  that lands on a space is trimmed — empty → undefined. */
export function cleanPortalCategory(raw: unknown): string | undefined {
  if (raw == null) return undefined;
  const c = capGraphemes(String(raw).replace(/[\t-\r\u0085]/g, " ").replace(INVISIBLE_STRIP, "").replace(/\s+/g, " ").trim(), PORTAL_CATEGORY_MAX).trimEnd();
  return c || undefined;
}

function cleanLine(raw: unknown): FixtureLine | null {
  if (!raw || typeof raw !== "object") return null;
  const l = raw as Partial<FixtureLine>;
  const sku = text(l.sku, 160);
  if (!sku) return null;
  const qty = Number(l.qty);
  const label = text(l.label, 160);
  const override = l.costOverride == null ? NaN : Number(l.costOverride);
  return {
    sku,
    ...(label ? { label } : {}),
    qty: Number.isFinite(qty) ? Math.max(0, Math.round(qty * 100) / 100) : 0,
    ...(Number.isFinite(override) && override >= 0 ? { costOverride: override } : {}),
  };
}

/** `minQty` (M2, fix wave 1) floors an explicitly-provided qty — 1 for the
 *  light engine line (a fixture always ships its own engine), 0 for lens.
 *  Absent qty is untouched either way; resolveFixture's own default (1)
 *  applies at read time, same as before. */
function cleanHead(raw: unknown, minQty = 0): HeadLine | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const h = raw as HeadLine;
  const label = text(h.label, 160);
  const qty = Number(h.qty);
  const override = h.costOverride == null ? NaN : Number(h.costOverride);
  const out: HeadLine = {
    ...(label ? { label } : {}),
    ...(h.qty != null && Number.isFinite(qty) ? { qty: Math.max(minQty, Math.round(qty * 100) / 100) } : {}),
    ...(Number.isFinite(override) && override >= 0 ? { costOverride: override } : {}),
  };
  return Object.keys(out).length ? out : undefined;
}

/**
 * The save rules (spec §2.4): label + light engine (fixture); label + scope +
 * at least one part (system). Lens optional. A SKU missing from the catalog
 * is NOT an error here — it prices as missing and shows a warning.
 *
 * Final review fixes: at most FIXTURE_MAX_LINES box lines / parts (M9), and
 * no SKU on two lines (M1) — the Estimator keys a fixture's component
 * quantities by SKU, so a duplicate would silently collapse to its last
 * line's qty. Only new saves are checked; converted rows are never
 * re-validated, so a legacy duplicate still converts and reads as before.
 */
export const FIXTURE_MAX_LINES = 200;

/** The part pickers' server-search result cap, clamped to 1..100 — the
 *  value arrives from the client (final review M2). Non-numbers → 40. */
export function clampPickerLimit(limit: unknown): number {
  const n = Math.floor(Number(limit));
  return Number.isFinite(n) ? Math.min(100, Math.max(1, n)) : 40;
}

type NamedSku = { sku: string; label?: string };

/** The first SKU that appears on two of `lines`, named for the error. */
function duplicateSkuError(lines: readonly NamedSku[]): string | null {
  const seen = new Map<string, NamedSku>();
  for (const l of lines) {
    const prior = seen.get(l.sku);
    if (prior) {
      const label = prior.label || l.label;
      return `${l.sku}${label ? ` (${label})` : ""} is on two lines — keep one line and set its quantity there.`;
    }
    seen.set(l.sku, l);
  }
  return null;
}

const tooManyLines = `An assembly can have at most ${FIXTURE_MAX_LINES} lines.`;

export function sanitizeFixtureInput(input: unknown): { ok: true; value: CleanFixture } | { ok: false; error: string } {
  const i = (input && typeof input === "object" ? input : {}) as FixtureInput;
  const kind: FixtureKind = i.kind === "system" ? "system" : i.kind === "hardware" ? "hardware" : i.kind === "rack" ? "rack" : "fixture";
  const label = text(i.label, 160);
  if (!label) return { ok: false, error: "Add a label." };
  const description = text(i.description, 2000);
  const lines: Record<FixtureBox, FixtureLine[]> = { data: [], power: [], mounting: [], accessories: [] };
  const cleanList = (raw: unknown) => (Array.isArray(raw) ? raw : []).map(cleanLine).filter((l): l is FixtureLine => !!l);
  if (kind === "rack") {
    // #296: a scoped parts list (may be empty) + the RU layout. Placement
    // SKUs aren't subject to the one-line-per-SKU rule — they group (D574) —
    // but a SKU can't be both placed and a rack-level part.
    const scope = SYSTEM_SCOPES.find((s) => s === i.scope);
    if (!scope) return { ok: false, error: "Pick a scope for the rack." };
    const parts = cleanList(i.parts);
    if (parts.length > FIXTURE_MAX_LINES) return { ok: false, error: tooManyLines };
    const dup = duplicateSkuError(parts);
    if (dup) return { ok: false, error: dup };
    const layout = sanitizeRackLayout(i.rack);
    if (!layout.ok) return { ok: false, error: `Rack: ${layout.error}` };
    const rack = layout.value;
    const placed = new Set(rack.placements.map((p) => p.sku).filter((sku): sku is string => !!sku));
    if (!placed.size && !parts.length) return { ok: false, error: "Add at least one device or rack-level part to the rack." };
    const both = parts.find((l) => placed.has(l.sku));
    if (both) return { ok: false, error: `${both.sku} is placed in the rack — remove it from the rack-level parts.` };
    return { ok: true, value: { kind, label, description, scope, lightEngineSku: "", lensSku: null, lines, parts, rack } };
  }
  if (kind === "system" || kind === "hardware") {
    // #228: hardware has the system's parts list but never a scope of its own.
    const scope = kind === "system" ? SYSTEM_SCOPES.find((s) => s === i.scope) : undefined;
    if (kind === "system" && !scope) return { ok: false, error: "Pick a scope for the system." };
    const parts = cleanList(i.parts);
    if (!parts.length) return { ok: false, error: `Add at least one part to the ${kind === "system" ? "system" : "hardware assembly"}.` };
    if (parts.length > FIXTURE_MAX_LINES) return { ok: false, error: tooManyLines };
    const dup = duplicateSkuError(parts);
    if (dup) return { ok: false, error: dup };
    const stripCfg = kind === "hardware" ? sanitizeStripConfig(i.strip) : null;
    const strip = stripCfg ? { ...stripCfg, qty: 1 } : undefined;
    return { ok: true, value: { kind, label, description, ...(scope ? { scope } : {}), lightEngineSku: "", lensSku: null, lines, parts, ...(strip ? { strip } : {}) } };
  }
  const lightEngineSku = text(i.lightEngineSku, 160);
  if (!lightEngineSku) return { ok: false, error: "Pick a light engine from the catalog." };
  const lensSku = text(i.lensSku, 160) || null;
  for (const box of FIXTURE_BOXES) lines[box] = cleanList(i.lines?.[box]);
  const lightEngineLine = cleanHead(i.lightEngineLine, 1);
  const lensLine = lensSku ? cleanHead(i.lensLine) : undefined;
  const boxLines = FIXTURE_BOXES.flatMap((box) => lines[box]);
  if (boxLines.length > FIXTURE_MAX_LINES) return { ok: false, error: tooManyLines };
  const dup = duplicateSkuError([
    { sku: lightEngineSku, label: lightEngineLine?.label },
    ...(lensSku ? [{ sku: lensSku, label: lensLine?.label }] : []),
    ...boxLines,
  ]);
  if (dup) return { ok: false, error: dup };
  const lamp = text(i.lamp, 120);
  const position = text(i.position, 120);
  const circuit = text(i.circuit, 120);
  const portalCategory = cleanPortalCategory(i.portalCategory);
  return {
    ok: true,
    value: {
      kind,
      label,
      description,
      lightEngineSku,
      lensSku,
      ...(lightEngineLine ? { lightEngineLine } : {}),
      ...(lensLine ? { lensLine } : {}),
      ...(lamp ? { lamp } : {}),
      ...(position ? { position } : {}),
      ...(circuit ? { circuit } : {}),
      ...(portalCategory ? { portalCategory } : {}),
      lines,
    },
  };
}

const SLOT_ROLE: Record<FixtureSlot, AssemblyRole> = {
  lightEngine: "fixture",
  lens: "lens",
  data: "data",
  power: "power",
  mounting: "mount",
  accessories: "accessory",
  parts: "other",
  rack: "other",
};

/** One record → the Estimator/Quick Design shape: id → id, label → name,
 *  every priced line → a component (qty → defaultQty, sell → list). */
function toResolvedAssembly(
  r: FixtureRecord,
  bySku: ReadonlyMap<string, FixtureCatalogPart>,
  settings: PriceDateSettings
): ResolvedFixtureAssembly {
  const x = resolveFixture(r, bySku, settings);
  return {
    id: x.id,
    name: x.label,
    ...(x.position ? { position: x.position } : {}),
    ...(x.circuit ? { circuit: x.circuit } : {}),
    components: x.parts.map((p) => ({
      sku: p.sku,
      label: p.label,
      role: SLOT_ROLE[p.slot],
      defaultQty: p.qty,
      ...(p.costOverride !== undefined ? { costOverride: p.costOverride } : {}),
      desc: p.desc,
      unit: p.unit,
      cost: p.cost,
      list: p.sell,
      found: p.found,
    })),
  };
}

/** #246 — the assembly pickers' groups, in order: the Estimator's "+ Add
 *  assembly" and (#247) Quick Design's lighting fixture picker. */
export const ASSEMBLY_GROUPS: ReadonlyArray<{ kind: FixtureKind; label: string }> = [
  { kind: "fixture", label: "Fixtures" },
  { kind: "system", label: "Systems" },
  { kind: "hardware", label: "Hardware" },
  { kind: "rack", label: "Racks" },
];

/** #246/#247 — a picker's rows split into ASSEMBLY_GROUPS order, empty groups
 *  dropped. A row with no `kind` (a legacy row) groups as a fixture. Pure. */
export function groupAssemblies<T extends { kind?: FixtureKind }>(
  items: readonly T[]
): Array<{ kind: FixtureKind; label: string; items: T[] }> {
  return ASSEMBLY_GROUPS
    .map((g) => ({ ...g, items: items.filter((item) => (item.kind ?? "fixture") === g.kind) }))
    .filter((g) => g.items.length > 0);
}

/** #247 — one row of Quick Design's lighting fixture picker (the client
 *  list): no components, just what the grouped <select> shows. */
export type AssemblyPickerOption = { id: string; name: string; kind?: FixtureKind; scope?: SystemScope };

/** #246/#247 — a picker option's text: a system (and #296 a rack) names its scope. */
export function assemblyOptionLabel(item: Pick<AssemblyPickerOption, "name" | "kind" | "scope">): string {
  return (item.kind === "system" || item.kind === "rack") && item.scope ? `${item.name} (${item.scope})` : item.name;
}

/**
 * #246/#247 — the whole Assembly Builder list for both pickers (the
 * Estimator's "+ Add assembly" and Quick Design's lighting fixture picker):
 * fixtures, then systems, then hardware, then racks (ASSEMBLY_GROUPS), each
 * keeping the input order (listFixtures sorts by label). Every row carries
 * its `kind`, and a system or rack its `scope`. Only a fixture carries a default hang position /
 * circuit. Pure. (Replaced the fixtures-only `fixtureAssembliesFrom`, #247.)
 */
export function allAssembliesFrom(
  records: readonly FixtureRecord[],
  catalog: SkuLookup<FixtureCatalogPart>,
  settings: PriceDateSettings = {}
): ResolvedFixtureAssembly[] {
  const bySku = toSkuMap(catalog);
  return ASSEMBLY_GROUPS.flatMap(({ kind }) =>
    records
      .filter((r) => r.kind === kind)
      .map((r) => {
        const { position, circuit, ...rest } = toResolvedAssembly(r, bySku, settings);
        return {
          ...rest,
          ...(kind === "fixture" && position ? { position } : {}),
          ...(kind === "fixture" && circuit ? { circuit } : {}),
          kind,
          ...((kind === "system" || kind === "rack") && r.scope ? { scope: r.scope } : {}),
        };
      })
  );
}
