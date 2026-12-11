/**
 * #384 — sales tax and bond per system group (pure rules, no imports).
 *
 * A group carries an optional `taxPct` and `bondPct`; every system in it is
 * taxed and bonded on its own price. Both are pass-through: no markup, no
 * bonus, never stored as lines — derived from the percentages every time.
 *
 *   price P   = the system's price (systemSellTotal — $25 round-up or a typed
 *               price; this module never rounds it)
 *   tax base  = P ("all") · 0 ("none") · P − labor (default: equipment + freight)
 *   sales tax = round2(base × taxPct ÷ 100)
 *   bond      = round2((P + sales tax) × bondPct ÷ 100) — the bond is not taxed
 *   total     = P + sales tax + bond — exact to the cent, never re-rounded
 */

export const TAX_BOND_PCT_MAX = 25;

/** A system's Tax covers choice. Absent = equipment + freight (the default). */
export type TaxScope = "all" | "none";
export const TAX_SCOPE_OPTIONS: ReadonlyArray<{ value: "" | TaxScope; label: string }> = [
  { value: "", label: "Equipment + freight" },
  { value: "all", label: "Everything" },
  { value: "none", label: "Not taxed" },
];

const round2 = (n: number) => Math.round(n * 100) / 100;

/** A stored percentage: finite, > 0, ≤ 25, to 3 decimals — else undefined (none). */
export function cleanPct(raw: unknown): number | undefined {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return undefined;
  const v = Math.round(raw * 1000) / 1000;
  return v > 0 && v <= TAX_BOND_PCT_MAX ? v : undefined;
}

/** What the user typed in a % box → the percentage to store, or undefined to
 *  clear it ("5.5", "5.5%"; blank, 0, over 25 or junk clears). */
export function parsePctInput(raw: string): number | undefined {
  const s = String(raw ?? "").replace(/[%\s]/g, "");
  // "5." and ".5" count: the box commits on a pause in typing, mid-number.
  if (!/^(\d+\.?\d*|\.\d+)$/.test(s)) return undefined;
  return cleanPct(Number(s));
}

export function cleanTaxScope(raw: unknown): TaxScope | undefined {
  return raw === "all" || raw === "none" ? raw : undefined;
}

/** "5.5", "6", "1.125" — no trailing zeros. */
export function pctText(pct: number): string {
  return String(Math.round(pct * 1000) / 1000);
}

/** The `taxPct` / `bondPct` keys a group stores: only the valid ones (never 0). */
export function cleanGroupRates(raw: { taxPct?: unknown; bondPct?: unknown }): { taxPct?: number; bondPct?: number } {
  const taxPct = cleanPct(raw.taxPct);
  const bondPct = cleanPct(raw.bondPct);
  return { ...(taxPct != null ? { taxPct } : {}), ...(bondPct != null ? { bondPct } : {}) };
}

/** Server hardening for one posted section: `taxScope` survives only when
 *  valid. Same reference when there is nothing to drop. */
export function sanitizeSectionTaxScope<S extends { taxScope?: unknown }>(sec: S): S {
  if (!sec || typeof sec !== "object" || !("taxScope" in sec)) return sec;
  if (cleanTaxScope(sec.taxScope)) return sec;
  return withoutTaxScope(sec);
}

export function withoutTaxScope<S extends { taxScope?: unknown }>(sec: S): S {
  if (!sec || typeof sec !== "object" || !("taxScope" in sec)) return sec;
  const { taxScope: _t, ...rest } = sec;
  void _t;
  return rest as unknown as S;
}

/**
 * What a save stores: `taxScope` only when valid AND the system sits in a
 * group that carries a sales tax % — anywhere else the choice means nothing,
 * so it is not kept. Same array when nothing changed.
 */
export function settleTaxScopes<S extends { groupId?: unknown; taxScope?: unknown }>(
  sections: S[],
  groups: ReadonlyArray<{ id: string; taxPct?: unknown }>,
): S[] {
  const taxed = new Set(groups.filter((g) => cleanPct(g.taxPct) != null).map((g) => g.id));
  let changed = false;
  const out = sections.map((sec) => {
    if (!sec || typeof sec !== "object" || !("taxScope" in sec)) return sec;
    const keep = typeof sec.groupId === "string" && taxed.has(sec.groupId) && cleanTaxScope(sec.taxScope) != null;
    if (keep) return sec;
    changed = true;
    return withoutTaxScope(sec);
  });
  return changed ? out : sections;
}

export type TaxBondInput = {
  /** The system's price, already rounded (systemSellTotal). */
  price: number;
  /** The labor share of that price (0 when there is none). */
  labor: number;
  taxPct?: unknown;
  bondPct?: unknown;
  scope?: unknown;
};
export type TaxBondAmounts = { base: number; tax: number; bond: number; total: number };

/** One system's sales tax and bond. With no percentage, `total` is `price` exactly. */
export function taxBondFor(i: TaxBondInput): TaxBondAmounts {
  const price = Number.isFinite(i.price) && i.price > 0 ? i.price : 0;
  const taxPct = cleanPct(i.taxPct);
  const bondPct = cleanPct(i.bondPct);
  if (taxPct == null && bondPct == null) return { base: 0, tax: 0, bond: 0, total: i.price };
  const scope = cleanTaxScope(i.scope);
  const labor = Number.isFinite(i.labor) && i.labor > 0 ? i.labor : 0;
  const base = taxPct == null || scope === "none" ? 0 : scope === "all" ? round2(price) : Math.max(0, round2(price - labor));
  const tax = taxPct == null ? 0 : round2((base * taxPct) / 100);
  const bond = bondPct == null ? 0 : round2(((price + tax) * bondPct) / 100);
  return { base, tax, bond, total: round2(price + tax + bond) };
}

/** One group's share of the quote's tax and bond (In-total systems only). */
export type TaxBondLine = { groupId: string; name: string; taxPct?: number; bondPct?: number; tax: number; bond: number };

export type TaxBondRow = { key: string; kind: "tax" | "bond"; label: string; amount: number };

/**
 * The rows the totals block prints above the Total: "Sales tax (5.5%)" then
 * "Bond (1.5%)" per group, zero amounts left out. When more than one group
 * prints a row, each carries its group's name ("Sales tax (5.5%) — Phase 1").
 */
export function taxBondRows(lines: readonly TaxBondLine[] | undefined | null): TaxBondRow[] {
  const live = (lines || []).filter((l) => l && (l.tax > 0 || l.bond > 0));
  const named = live.length > 1;
  const out: TaxBondRow[] = [];
  for (const l of live) {
    const suffix = named ? " — " + l.name : "";
    if (l.tax > 0) out.push({ key: "tax-" + l.groupId, kind: "tax", label: `Sales tax (${pctText(l.taxPct ?? 0)}%)${suffix}`, amount: l.tax });
    if (l.bond > 0) out.push({ key: "bond-" + l.groupId, kind: "bond", label: `Bond (${pctText(l.bondPct ?? 0)}%)${suffix}`, amount: l.bond });
  }
  return out;
}

/** The same two rows for ONE system (an alternate's band, the Build card). */
export function systemTaxBondRows(x: { tax: number; bond: number; taxPct?: number; bondPct?: number }): TaxBondRow[] {
  return taxBondRows([{ groupId: "s", name: "", taxPct: x.taxPct, bondPct: x.bondPct, tax: x.tax, bond: x.bond }]);
}

/**
 * A sent / won / lost estimate keeps the percentages and Tax covers choices it
 * was sent with until it is revised (the save path calls this only then): each
 * group takes the STORED group's `taxPct` / `bondPct` (a group the stored
 * estimate doesn't have gets none) and each system the stored system's `taxScope`.
 */
export function keepStoredTaxBond<G extends { id: string; taxPct?: number; bondPct?: number }, S extends { id?: unknown; taxScope?: unknown }>(
  groups: G[],
  sections: S[],
  storedGroups: ReadonlyArray<{ id: string; taxPct?: unknown; bondPct?: unknown }>,
  storedSections: ReadonlyArray<{ id?: unknown; taxScope?: unknown }>,
): { groups: G[]; sections: S[] } {
  const gById = new Map(storedGroups.map((g) => [g.id, g]));
  const sById = new Map(storedSections.filter((s) => s && typeof s === "object").map((s) => [s.id, s]));
  return {
    groups: groups.map((g) => {
      const { taxPct: _t, bondPct: _b, ...rest } = g;
      void _t;
      void _b;
      return { ...rest, ...cleanGroupRates(gById.get(g.id) || {}) } as G;
    }),
    sections: sections.map((sec) => {
      if (!sec || typeof sec !== "object") return sec;
      const scope = cleanTaxScope(sById.get(sec.id)?.taxScope);
      const bare = withoutTaxScope(sec);
      return scope ? ({ ...bare, taxScope: scope } as S) : bare;
    }),
  };
}
