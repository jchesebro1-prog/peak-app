import type { SpecSection } from "@/app/(app)/estimator/types";
import { reconcileEstimatorValue } from "@/app/(app)/estimator/pricing";
import type { BonusRates } from "@/lib/estimate-bonus/flags";
import { sanitizeProjectDiscounts } from "@/lib/project-discounts/rules";
import { deriveEstimatorSections } from "./derive";
import { repriceLocked } from "./lock";

/**
 * #391 (Jeff 2026-12-18: "I was wrong, update it") — the one-time re-stamp of DRAFT estimates under #389's
 * "no freight on labor". #389 stamps `noFreight` only on labor that Configure labor builds from then on; this brings
 * labor already on a draft into line, the way clicking Update labor would. Pure: the store writer
 * (`restampLaborFreight` in stores/quotes.ts) runs it on the doc read under the row lock, and the script
 * (scripts/restamp-labor-freight.ts) reports and writes.
 *
 * Only a draft (`repriceLocked` false): a sent / won / lost estimate keeps the price the customer saw, and its
 * revisions are never touched. Only labor lines (`labor: true`) that are not ACCTs lines (`bonus`), which already
 * carry `noFreight`. Then the save's own derivations run (project discounts, the ACCTs lines at Estimating Rules'
 * rates, the value and markup via `reconcileEstimatorValue`), so the stored draft reads as if it had just been saved.
 */

/** Every labor line without `noFreight` gets it. The same array (and count 0) when none needed it. */
export function stampLaborNoFreight(sections: SpecSection[]): { sections: SpecSection[]; count: number } {
  let count = 0;
  const out = sections.map((sec) => {
    const items = Array.isArray(sec.items) ? sec.items : [];
    if (!items.some((it) => it && it.labor === true && !it.bonus && it.noFreight !== true)) return sec;
    return {
      ...sec,
      items: items.map((it) => {
        if (!it || it.labor !== true || it.bonus || it.noFreight === true) return it;
        count++;
        return { ...it, noFreight: true };
      }),
    };
  });
  return count ? { sections: out, count } : { sections, count: 0 };
}

export type LaborFreightRestamp = {
  sections: SpecSection[];
  /** The stored value after (whole dollars, as the quote store keeps it). */
  value: number;
  /** The blended markup fraction (stored in `margin`, #367). */
  margin: number;
  /** Labor lines stamped. */
  count: number;
};

/** A draft's re-stamp, or null when it is not a draft, has no sections, or has no labor line to stamp. */
export function restampDraftLaborFreight(
  q: { status?: string | null; source?: string | null; quoteType?: string | null; spec?: unknown },
  bonusRates: BonusRates
): LaborFreightRestamp | null {
  if (repriceLocked(q.status)) return null;
  const spec = (q.spec && typeof q.spec === "object" ? q.spec : null) as { sections?: unknown; projectDiscounts?: unknown } | null;
  if (!spec || !Array.isArray(spec.sections)) return null;
  const stamped = stampLaborNoFreight(spec.sections as SpecSection[]);
  if (!stamped.count) return null;
  const ctx = { source: q.source, quoteType: q.quoteType, status: "draft" };
  const after = deriveEstimatorSections(ctx, stamped.sections, sanitizeProjectDiscounts(spec.projectDiscounts), bonusRates);
  const priced = reconcileEstimatorValue(after, { value: null, markup: null });
  return { sections: after, value: Math.round(priced.value), margin: priced.markup, count: stamped.count };
}
