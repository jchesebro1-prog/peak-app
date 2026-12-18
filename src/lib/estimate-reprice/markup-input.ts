/**
 * #390 (Jeff 2026-12-18: "I need to be allowed to type in the markup") — the typed markup box beside each markup
 * slider (a system's, and "Markup · all systems"). Pure and client-safe.
 *
 * The slider stops at 125% and moves in whole percents; the box takes any markup from 0% to MARKUP_INPUT_MAX, to one
 * decimal place. Both feed the same setter, which reprices every line at cost × (1 + markup).
 */

/** The highest markup the box takes, in percent (10× cost). Above it a typo like 3500 for 35.00 would reprice every line. */
export const MARKUP_INPUT_MAX = 900;

/**
 * What the user typed → a markup in percent, or null for "change nothing" (empty, junk, negative, over the max).
 * Accepts "35", "35%" and " 37.5 % "; "1,2", "-5" and "abc" are junk. Rounded to one decimal place.
 */
export function parseMarkupInput(raw: unknown): number | null {
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  const s = String(raw).trim().replace(/%$/, "").trim();
  if (!/^\d+(\.\d*)?$|^\.\d+$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0 || n > MARKUP_INPUT_MAX) return null;
  return Math.round(n * 10) / 10;
}

/** A markup fraction (0.375) as the box shows it: "37.5", or "38" when it is a whole percent to one decimal. */
export function markupShown(fraction: number): string {
  if (!Number.isFinite(fraction)) return "0";
  const pct = Math.round(fraction * 1000) / 10;
  return String(pct === 0 ? 0 : pct);
}
