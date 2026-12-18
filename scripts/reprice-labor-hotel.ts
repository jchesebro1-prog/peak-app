/**
 * #393 — one-time: hotel per person per night (#392, D1379) for DRAFT estimates already saved (Jeff 2026-12-18:
 * "Re-price existing drafts"). Each hotel line priced as a room per 2 crew becomes crew × nights × the same rate
 * it was priced at, then the draft is re-derived as a save would (ACCTs lines at Estimating Rules' rates, value,
 * markup). Sent / won / lost estimates and every revision are never touched. Approvals on a changed draft go stale
 * (the price moved), and a saved PDF is marked stale. Hotel lines it cannot re-price safely are listed with why.
 *
 *   npm run labor-hotel:reprice              → report, writes nothing
 *   npm run labor-hotel:reprice -- --commit  → write (hosted also needs --yes; take a backup first: npm run db:export)
 *
 * Run it while nobody has a draft open in the Estimator: an open tab still holds the old lines and its next save
 * would put the per-room hotel back (Update labor on that system then fixes it).
 */
import { resolveDbTarget, requireHostedConfirmation } from "./db-target";
import { listDocs } from "../src/db/doc-store";
import { loadBonusRates } from "../src/lib/stores/pricing";
import { repriceDraftHotelLines, type Quote } from "../src/lib/stores/quotes";
import { repriceDraftHotel } from "../src/lib/estimate-reprice/labor-hotel";
import { markQuotePdfStale } from "../src/lib/quote-pdf/schedule";
import { displayQuoteNumber } from "../src/lib/estimate-number";

const args = process.argv.slice(2);
const commit = args.includes("--commit");

const money = (n: number) => (n < 0 ? "-$" : "$") + Math.abs(Math.round(n)).toLocaleString("en-US");
const label = (q: Quote) => `${displayQuoteNumber(q)}  ${q.name || "(no name)"}`;
const reviewNote = (q: Quote) => {
  const st = q.review?.state;
  return st === "approved" ? "  [approved: approval goes stale]" : st === "in_review" ? "  [in review]" : "";
};

async function main() {
  const { hosted } = resolveDbTarget(commit ? "labor-hotel:reprice (WRITE)" : "labor-hotel:reprice (read-only)");
  if (commit) requireHostedConfirmation(hosted, args);
  const bonusRates = await loadBonusRates();
  const quotes = await listDocs<Quote>("quotes");
  const all = quotes
    .map((q) => ({ q, r: repriceDraftHotel(q, bonusRates) }))
    .filter((x): x is { q: Quote; r: NonNullable<typeof x.r> } => !!x.r);
  const plan = all.filter((x) => x.r.sections);
  const skips = all.filter((x) => x.r.skipped.length);

  console.log(`\n  estimates read                     ${quotes.length}`);
  console.log(`  drafts with per-room hotel to re-price  ${plan.length}\n`);
  let delta = 0;
  for (const { q, r } of plan) {
    delta += r.value - q.value;
    console.log(`  ${label(q)}\n      ${r.count} hotel line(s)   ${money(q.value)} → ${money(r.value)}  (${r.value - q.value >= 0 ? "+" : ""}${money(r.value - q.value)})${reviewNote(q)}`);
  }
  if (plan.length) console.log(`\n  total change ${delta >= 0 ? "+" : ""}${money(delta)}\n`);
  if (skips.length) {
    console.log("  Left alone (use Update labor on that system if it should be per person):");
    for (const { q, r } of skips) for (const s of r.skipped) console.log(`    ${label(q)} · ${s.desc}: ${s.reason}`);
    console.log("");
  }
  if (!commit) {
    console.log("  Report only. To write: npm run labor-hotel:reprice -- --commit\n");
    return;
  }
  let wrote = 0;
  for (const { q } of plan) {
    const w = await repriceDraftHotelLines(q.id, bonusRates);
    if (!w) {
      console.log(`  skipped ${label(q)} (changed since the report: no longer a draft, or already per person)`);
      continue;
    }
    wrote++;
    if (w.quote.contentChangedAt) await markQuotePdfStale(w.quote.id, w.quote.contentChangedAt);
  }
  console.log(`  WROTE ${wrote} draft estimate(s).\n`);
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  }
);
