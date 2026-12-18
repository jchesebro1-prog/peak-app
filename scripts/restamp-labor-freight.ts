/**
 * #391 — one-time: "no freight on labor" (#389, D1376) for DRAFT estimates already saved (Jeff 2026-12-18:
 * "I was wrong, update it"). Every labor line on a draft gets `noFreight`, then the draft is re-derived as a save
 * would (ACCTs lines at Estimating Rules' rates, value, markup). Sent / won / lost estimates and every revision are
 * never touched. Approvals on a changed draft go stale (the price moved), and a saved PDF is marked stale.
 *
 *   npm run labor-freight:restamp              → report, writes nothing
 *   npm run labor-freight:restamp -- --commit  → write (hosted also needs --yes; take a backup first: npm run db:export)
 *
 * Run it while nobody has a draft open in the Estimator: an open tab still holds the old lines and its next save
 * would put the freight back (Update labor on that system then fixes it).
 */
import { resolveDbTarget, requireHostedConfirmation } from "./db-target";
import { listDocs } from "../src/db/doc-store";
import { loadBonusRates } from "../src/lib/stores/pricing";
import { restampLaborFreight, type Quote } from "../src/lib/stores/quotes";
import { restampDraftLaborFreight } from "../src/lib/estimate-reprice/labor-freight";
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
  const { hosted } = resolveDbTarget(commit ? "labor-freight:restamp (WRITE)" : "labor-freight:restamp (read-only)");
  if (commit) requireHostedConfirmation(hosted, args);
  const bonusRates = await loadBonusRates();
  const quotes = await listDocs<Quote>("quotes");
  const plan = quotes
    .map((q) => ({ q, r: restampDraftLaborFreight(q, bonusRates) }))
    .filter((x): x is { q: Quote; r: NonNullable<typeof x.r> } => !!x.r);

  console.log(`\n  estimates read                 ${quotes.length}`);
  console.log(`  drafts with labor bearing freight  ${plan.length}\n`);
  let delta = 0;
  for (const { q, r } of plan) {
    delta += r.value - q.value;
    console.log(`  ${label(q)}\n      ${r.count} labor line(s)   ${money(q.value)} → ${money(r.value)}  (${money(r.value - q.value)})${reviewNote(q)}`);
  }
  if (plan.length) console.log(`\n  total change ${money(delta)}\n`);
  if (!commit) {
    console.log("  Report only. To write: npm run labor-freight:restamp -- --commit\n");
    return;
  }
  let wrote = 0;
  for (const { q } of plan) {
    const w = await restampLaborFreight(q.id, bonusRates);
    if (!w) {
      console.log(`  skipped ${label(q)} (changed since the report: no longer a draft, or already stamped)`);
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
