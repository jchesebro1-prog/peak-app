import type { SpecItem, SpecSection } from "@/app/(app)/estimator/types";
import { reconcileEstimatorValue } from "@/app/(app)/estimator/pricing";
import type { BonusRates } from "@/lib/estimate-bonus/flags";
import { sanitizeProjectDiscounts } from "@/lib/project-discounts/rules";
import { deriveEstimatorSections } from "./derive";
import { repriceLocked } from "./lock";

/**
 * #393 (Jeff 2026-12-18: "Re-price existing drafts") — the one-time re-price of hotel lines already on DRAFT
 * estimates under #392's "hotel is priced per person per night". #392 changed `computeMob` only for labor built
 * from then on; this brings a draft's stored hotel lines into line. Pure: the store writer
 * (`repriceDraftHotelLines` in stores/quotes.ts) runs it on the doc read under the row lock, and the script
 * (scripts/reprice-labor-hotel.ts) reports and writes.
 *
 * Only the per-room rule changes. The rate stays the one the line was priced at (read from its own basis), not
 * today's Estimating Rules rate, so no other labor or travel figure moves. A hotel line is re-priced only when all
 * of these hold, and is otherwise left alone and reported:
 *   - its basis reads "N room(s) × D night(s) × $R" and N × D × R rebuilds its cost (a hand-edited line does not);
 *   - its mobilization line (same `laborMobKey`) carries the crew, and ⌈crew ÷ 2⌉ = N.
 * The new cost is crew × D × R. The sell keeps the line's own markup (price ÷ cost). The basis is rewritten to
 * "crew people × D nights × $R", as Configure labor now writes it. Then the save's own derivations run, as in
 * #391 (project discounts, the ACCTs lines, the value and markup).
 *
 * Only a draft (`repriceLocked` false): a sent / won / lost estimate keeps the price the customer saw, and its
 * revisions are never touched. Labor built before #270 has no separate hotel line and cannot be re-priced here:
 * Update labor on that system re-prices it.
 */

const round2 = (n: number) => Math.round(n * 100) / 100;

/** "2 rooms × 3 nights × $139" → its parts; null for any other text (incl. #392's "people" basis). */
export function parseRoomBasis(note: unknown): { rooms: number; nights: number; nightsText: string; rate: number; rateText: string } | null {
  if (typeof note !== "string") return null;
  const m = /^(\d+) rooms? × ((\d+(?:\.\d+)?) nights?) × (\$([\d,]+(?:\.\d+)?))$/.exec(note.trim());
  if (!m) return null;
  const rooms = parseInt(m[1], 10);
  const nights = parseFloat(m[3]);
  const rate = parseFloat(m[5].replace(/,/g, ""));
  if (!Number.isFinite(rooms) || !Number.isFinite(nights) || !Number.isFinite(rate)) return null;
  return { rooms, nights, nightsText: m[2], rate, rateText: m[4] };
}

export type HotelSkip = { desc: string; reason: string };

/** One section's hotel lines re-priced per person. Same section (and count 0) when nothing changed. */
export function repriceSectionHotel(sec: SpecSection): { section: SpecSection; count: number; skipped: HotelSkip[] } {
  const items: SpecItem[] = Array.isArray(sec.items) ? sec.items : [];
  const skipped: HotelSkip[] = [];
  let count = 0;
  const next = items.map((it) => {
    if (!it || it.laborTravel !== "hotel" || it.bonus) return it;
    const desc = String(it.desc || "Hotel");
    const b = parseRoomBasis(it.internalNote);
    if (!b) {
      // Already per person (#392) is not a skip; anything else is.
      if (!/\b(person|people) × /.test(String(it.internalNote || ""))) skipped.push({ desc, reason: "its basis is not rooms × nights × rate" });
      return it;
    }
    const cost = Number(it.cost) || 0;
    if (round2(b.rooms * b.nights * b.rate) !== round2(cost) || cost <= 0) {
      skipped.push({ desc, reason: "its cost no longer matches its basis (edited by hand)" });
      return it;
    }
    const mob = it.laborMobKey ? items.find((x) => x && x !== it && x.laborMobKey === it.laborMobKey && !x.laborTravel && x.mob) : undefined;
    const crew = mob?.mob ? Math.floor(Number(mob.mob.crew) || 0) : 0;
    if (crew <= 0) {
      skipped.push({ desc, reason: "its mobilization line (crew size) was not found" });
      return it;
    }
    if (Math.ceil(crew / 2) !== b.rooms) {
      skipped.push({ desc, reason: `${b.rooms} room(s) do not match a crew of ${crew}` });
      return it;
    }
    const newCost = round2(crew * b.nights * b.rate);
    if (newCost === round2(cost)) return it;
    const price = Number(it.price) || 0;
    count++;
    return {
      ...it,
      cost: newCost,
      price: round2((price * newCost) / cost),
      internalNote: `${crew} ${crew === 1 ? "person" : "people"} × ${b.nightsText} × ${b.rateText}`,
    };
  });
  return count ? { section: { ...sec, items: next }, count, skipped } : { section: sec, count: 0, skipped };
}

export type LaborHotelReprice = {
  sections: SpecSection[];
  /** The stored value after (whole dollars, as the quote store keeps it). */
  value: number;
  /** The blended markup fraction (stored in `margin`, #367). */
  margin: number;
  /** Hotel lines re-priced. */
  count: number;
  /** Hotel lines left alone, with why. */
  skipped: HotelSkip[];
};

/**
 * A draft's hotel re-price. `sections` is null (nothing to write) when no line changed; the whole result is null
 * when it is not a draft or has no sections. Skips are reported either way.
 */
export function repriceDraftHotel(
  q: { status?: string | null; source?: string | null; quoteType?: string | null; spec?: unknown },
  bonusRates: BonusRates
): (Omit<LaborHotelReprice, "sections"> & { sections: SpecSection[] | null }) | null {
  if (repriceLocked(q.status)) return null;
  const spec = (q.spec && typeof q.spec === "object" ? q.spec : null) as { sections?: unknown; projectDiscounts?: unknown } | null;
  if (!spec || !Array.isArray(spec.sections)) return null;
  let count = 0;
  const skipped: HotelSkip[] = [];
  const sections = (spec.sections as SpecSection[]).map((sec) => {
    const r = repriceSectionHotel(sec);
    count += r.count;
    skipped.push(...r.skipped);
    return r.section;
  });
  if (!count) return { sections: null, value: 0, margin: 0, count: 0, skipped };
  const ctx = { source: q.source, quoteType: q.quoteType, status: "draft" };
  const after = deriveEstimatorSections(ctx, sections, sanitizeProjectDiscounts(spec.projectDiscounts), bonusRates);
  const priced = reconcileEstimatorValue(after, { value: null, markup: null });
  return { sections: after, value: Math.round(priced.value), margin: priced.markup, count, skipped };
}
