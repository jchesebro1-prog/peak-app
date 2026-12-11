import type { QuoteDocumentProps } from "@/app/(app)/estimator/quote-document";
import { fmt } from "@/app/(app)/estimator/pricing";
import type { OnlineEstimateState, ShareLinkView } from "@/lib/quote-share/view";
import { addOptions, alternatesListView, coverSummaryText, coverTotals, notIncludedLine, outputScopes, scopePriceLabel, type AlternatesListView } from "./scopes";
import { ownerNameFromLine } from "@/lib/parties/addressee";
import { DISCIPLINE_LABEL, type ScopeDiscipline } from "./fields";

/**
 * #301 slice A — the cover PDF's props (spec §4), built from the customer
 * document's own props so prices and totals can't drift (R1, R20). Pure;
 * the server loader (cover-loader.ts) supplies the signer, footer, link and
 * letterhead.
 */

export type CoverSigner = { name: string; title: string; phone: string; email: string };
export type CoverUser = { name: string; title?: string | null; phone?: string | null; mobile?: string | null; email?: string | null };
export type CoverOffice = { street?: string; city?: string; state?: string; zip?: string; phone?: string; quoteDefault?: boolean };

export const COVER_DEFAULT_TITLE = "Estimate Summary";
export const COVER_LINK_LEAD = "View the full estimate online:";
/** Estimator Phase 2b — the cover / package page Alternates list copy (shared, alternates-copy.ts). */
export { ALTERNATES_TITLE, ALTERNATES_NOTE } from "./alternates-copy";


export type CoverDocumentProps = {
  title: string;
  letterhead: { src: string; full: boolean };
  companyName: string;
  footerLine: string;
  /** `owner` (#348 2b-i) — present only when the estimate is addressed to a bidder: the owner company's name. */
  project: { customer: string; attn: string; owner?: string; venue: string; project: string; number: string; date: string };
  /** `heading` (Batch 5 #56) — each scope's own heading: the system name, else its discipline, else "Scope N". */
  scopes: Array<{ id: string; heading: string; text: string; missing: boolean; priceLabel: string }>;
  summary: string;
  /** `creditLabel` / `creditAmount` (always null) and `rewardsLine` (always "") are vestigial — Rewards was removed;
   *  the keys stay so the stored JSON baselines stay byte-identical. Nothing prints them. */
  totals: { creditLabel: null; creditAmount: null; totalLabel: string; total: string; rewardsLine: string; standingLines: string[]; /** #384: the Sales tax / Bond lines above the Total (absent when none). */ taxBond?: Array<{ label: string; price: string }> };
  options: Array<{ label: string; desc: string; reason: string; price: string }>;
  /** Estimator Phase 2b — present only when the quote has printed alternates
   *  (always shown then, whatever the Options toggle). */
  alternates?: AlternatesListView;
  notIncluded: string;
  shareUrl: string | null;
  signer: CoverSigner | null;
};

export type CoverInput = {
  doc: QuoteDocumentProps;
  coverSummary: string;
  notIncluded: string;
  signer: CoverSigner | null;
  footerLine: string;
  shareUrl: string | null;
  letterhead: { src: string; full: boolean };
};

const norm = (s: string | null | undefined) => (s || "").trim().toLowerCase();

/** R16: owner, else Prepared by — exact case-insensitive name, unique only. */
export function resolveCoverSigner(owner: string | null | undefined, preparedBy: string | null | undefined, users: CoverUser[]): CoverSigner | null {
  const find = (name: string | null | undefined) => {
    const n = norm(name);
    if (!n) return null;
    const hits = users.filter((u) => norm(u.name) === n);
    return hits.length === 1 ? hits[0] : null;
  };
  const u = find(owner) ?? find(preparedBy);
  if (!u) return null;
  return { name: u.name.trim(), title: (u.title || "").trim(), phone: (u.phone || "").trim() || (u.mobile || "").trim(), email: (u.email || "").trim() };
}

/** R17: company · street, city, ST zip · office phone · website (blanks drop out). */
export function coverFooterLine(input: { companyName: string; offices?: CoverOffice[]; website?: string }): string {
  const offices = input.offices || [];
  const o = offices.find((x) => x.quoteDefault) || offices[0];
  const stateZip = o ? [o.state, o.zip].map((s) => (s || "").trim()).filter(Boolean).join(" ") : "";
  const cityLine = o ? [o.city || "", stateZip].map((s) => s.trim()).filter(Boolean).join(", ") : "";
  const address = o ? [o.street || "", cityLine].map((s) => s.trim()).filter(Boolean).join(", ") : "";
  return [input.companyName, address, o?.phone || "", input.website || ""].map((s) => (s || "").trim()).filter(Boolean).join(" · ");
}

/** The cover's link line: the active link's v2 (rev-pinned) path — #301
 *  slice B — else its v1 path (a view built without pathV2), only while the
 *  online page would show the estimate. */
export function coverShareUrl(origin: string | null, link: ShareLinkView | null, state: OnlineEstimateState["kind"]): string | null {
  const path = link ? (link.pathV2 ?? link.path) : null;
  if (!origin || !link || !link.active || !path || state !== "ok") return null;
  return origin.replace(/\/+$/, "") + path;
}

export function coverPdfFileName(number: string): string {
  return `${(number || "Estimate").replace(/[^A-Za-z0-9 _-]/g, "_")} Cover.pdf`;
}

/** Batch 5 #56 (Jeff, 2026-10-15): the cover's per-scope heading — the
 *  system's own name, else its (set or inferred) discipline, else "Scope N". */
export function coverScopeHeading(s: { name: string; discipline: ScopeDiscipline | null; num: number }): string {
  const n = (s.name || "").trim();
  if (n) return n;
  if (s.discipline) return DISCIPLINE_LABEL[s.discipline];
  return `Scope ${s.num}`;
}

const chicagoLong = (ms: number) =>
  new Date(ms).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "America/Chicago" });

export function coverDocumentPropsFor(input: CoverInput): CoverDocumentProps {
  const d = input.doc;
  const scopes = outputScopes(d);
  const t = coverTotals(d);
  const alternates = alternatesListView(d);
  const owner = ownerNameFromLine(d.ownerLine);
  return {
    title: (d.projectName || "").trim() || COVER_DEFAULT_TITLE,
    letterhead: input.letterhead,
    companyName: d.companyName,
    footerLine: input.footerLine,
    project: {
      customer: d.custName,
      attn: d.hasAttn ? d.attnLine : "",
      ...(owner ? { owner } : {}),
      venue: d.venueLabel,
      project: d.projectName,
      number: `${d.quoteId} Rev ${d.revNum}`,
      date: chicagoLong(d.revDateMs),
    },
    scopes: scopes.map((s) => ({ id: s.id, heading: coverScopeHeading(s), text: s.cover.text, missing: s.cover.source === "missing", priceLabel: `${scopePriceLabel(s.name)}: ${fmt(s.price)}` })),
    summary: coverSummaryText(input.coverSummary, scopes.map((s) => s.name)),
    totals: {
      creditLabel: null,
      creditAmount: null,
      totalLabel: t.totalLabel,
      total: fmt(t.total),
      rewardsLine: t.rewardsLine,
      standingLines: t.standingLines,
      ...(t.taxBond ? { taxBond: t.taxBond.map((r) => ({ label: r.label, price: fmt(r.amount) })) } : {}),
    },
    options: addOptions(d).map((o) => ({ label: o.label, desc: o.desc, reason: o.reason, price: fmt(o.price) })),
    ...(alternates.length ? { alternates } : {}),
    notIncluded: notIncludedLine(input.notIncluded),
    shareUrl: input.shareUrl,
    signer: input.signer,
  };
}
