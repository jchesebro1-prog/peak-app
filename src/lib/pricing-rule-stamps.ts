/**
 * #381 — "last changed by / when" for every Estimating Rules rate. PURE (no DB): the Estimating Rules page, the
 * exports and the store all read stamps through here. Stamps are display-only — nothing prices from them, and they
 * live in their OWN settings blob (`pricing_rule_stamps`, rate id → stamp), never inside a rates blob.
 */

export const PRICING_RULE_STAMPS_BLOB = "pricing_rule_stamps";

/** Who is changing a rate — the signed-in admin of an Estimating Rules action. No actor = no stamp (tests, scripts, the one-time seeds). */
export type RuleActor = { id: string; name: string };

export type RuleStamp = {
  /** User id. */
  by: string;
  /** The user's name at the time of the change. */
  byName: string;
  /** Epoch ms. */
  at: number;
};

const NAME_MAX = 120;

/** A usable actor, or null (a missing / blank id writes no stamp). */
export function ruleActor(a: { id?: unknown; name?: unknown } | null | undefined): RuleActor | null {
  const id = typeof a?.id === "string" ? a.id.trim() : "";
  if (!id) return null;
  const name = typeof a?.name === "string" ? a.name.trim().slice(0, NAME_MAX) : "";
  return { id, name: name || id };
}

export function stampFor(actor: RuleActor, at: number): RuleStamp {
  return { by: actor.id, byName: actor.name, at };
}

/** One stored stamp, or null when it is malformed. */
export function ruleStampOf(v: unknown): RuleStamp | null {
  if (!v || typeof v !== "object") return null;
  const s = v as Record<string, unknown>;
  const actor = ruleActor({ id: s.by, name: s.byName });
  if (!actor || typeof s.at !== "number" || !Number.isFinite(s.at) || s.at <= 0) return null;
  return stampFor(actor, s.at);
}

/** The stored blob → id → stamp, keeping only well-formed stamps for ids in `ids`. */
export function ruleStampsFrom(blob: Record<string, unknown> | null | undefined, ids: Iterable<string>): Record<string, RuleStamp> {
  const out: Record<string, RuleStamp> = {};
  for (const id of ids) {
    const s = blob && Object.prototype.hasOwnProperty.call(blob, id) ? ruleStampOf(blob[id]) : null;
    if (s) out[id] = s;
  }
  return out;
}

/** The ids whose effective value differs between two reads (what a write actually changed). */
export function changedRateIds(before: Record<string, number | null>, after: Record<string, number | null>): string[] {
  return Object.keys(after).filter((id) => {
    const a = before[id], b = after[id];
    if (a == null || b == null) return a !== b;
    return Math.abs(a - b) > 1e-9;
  });
}

const TZ = "America/Chicago";
/** "Dec 4, 2026" (America/Chicago). */
export function stampDate(at: number): string {
  return new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: TZ });
}
/** "Dec 4, 2026, 3:07 PM CST" (America/Chicago) — the row's tooltip. */
export function stampDateTime(at: number): string {
  return new Date(at).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: TZ, timeZoneName: "short" });
}
/** The muted line on a rate row. */
export function stampLine(s: RuleStamp): string {
  return `Changed by ${s.byName} · ${stampDate(s.at)}`;
}
