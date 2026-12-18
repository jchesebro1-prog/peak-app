/* #384 — sales tax and bond percentages per system group. Pure checks (test:specs runs them); run alone with
   `npx tsx scripts/test-estimate-tax-bond.ts`. */
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ExcelJS from "exceljs";
import type { Ok } from "./ok-type";
import type { SpecItem, SpecSection } from "../src/app/(app)/estimator/types";
import {
  cleanPct, cleanTaxScope, keepStoredTaxBond, parsePctInput, pctText, sanitizeSectionTaxScope, settleTaxScopes, systemTaxBondRows, taxBondFor, taxBondRows,
} from "../src/lib/estimate-tax-bond/rules";
import { keepStoredAlternate, normalizeSystemOrder, sanitizeGroups, setGroupTaxBond, withoutGroupMeta, type SystemGroup } from "../src/lib/estimate-groups/groups";
import {
  preTaxTotal, reconcileEstimatorValue, systemComputedSell, systemLaborSell, systemListedPrice, systemSellTotal, systemTaxBond, totals,
} from "../src/app/(app)/estimator/pricing";
import { alternateGroupsForPrint } from "../src/app/(app)/estimator/quote-document-view";
import { approvalFingerprint, approvalSnapshotMatches } from "../src/lib/approval-snapshot";
import { pdfDocKey, type PdfDocKeyInput } from "../src/app/(app)/estimator/pdf-doc-key";
import { liveKey } from "../src/lib/estimate-live-save/live-key";
import { reviewPackageSell, reviewSheetModel, reviewTaxBondRows } from "../src/app/(app)/estimator/parts-csv";
import { reviewGrid } from "../src/app/(app)/estimator/review-grid";
import { buildReviewWorkbook } from "../src/app/(app)/estimator/review-sheet-xlsx";
import { alternateScopes, coverTotals, outputScopes } from "../src/lib/estimate-output/scopes";
import { coverDocumentPropsFor } from "../src/lib/estimate-output/cover";
import { packageViewModel } from "../src/lib/estimate-output/package-model";
import PackageView from "../src/components/estimate-output/package-view";
import CoverDocument from "../src/components/estimate-output/cover-document";
import { responseScopes, selectedTotal } from "../src/lib/estimate-output/responses";
import { priceTableOf, systemTotalOf } from "../src/lib/package-doc/resolve";
import { resolveChip } from "../src/lib/package-doc/chips";
import { largestAlternateTotal } from "../src/lib/review-limits";
import { bomViewProps } from "../src/app/(app)/estimator/quote-document-view";
import { qd293Props, renderQuoteDocument293 } from "./qd293-cases";

const r2 = (n: number) => Math.round(n * 100) / 100;
const J = (v: unknown) => JSON.stringify(v);
const it = (id: number, qty: number, cost: number, price: number, extra: Partial<SpecItem> = {}): SpecItem =>
  ({ id, sku: "S" + id, desc: "Line " + id, qty, unit: "ea", cost, price, ...extra }) as SpecItem;
const sec = (id: string, items: SpecItem[], extra: Partial<SpecSection> = {}): SpecSection =>
  ({ id, name: "Sys " + id, kind: "materials", mfr: "", freightPct: 0, items, ...extra }) as SpecSection;

const G: SystemGroup[] = [
  { id: "g-a", name: "Phase 1", alternate: false, taxPct: 5.5, bondPct: 1.5 },
  { id: "g-b", name: "Phase 2", alternate: false, taxPct: 6 },
  { id: "g-c", name: "Balcony", alternate: true, taxPct: 5.5, bondPct: 1.5 },
  { id: "g-d", name: "Plain", alternate: false },
];
/** Mixed system: $4,000 equipment, $1,000 labor, 10% freight ($360 on cost 3,600), an option. Auto price 5,360 → 5,375 at the $25 step. */
const mixed = (extra: Partial<SpecSection> = {}): SpecSection =>
  sec("m", [it(1, 4, 750, 1000), it(2, 10, 60, 100, { labor: true }), it(3, 1, 50, 999, { option: true })], { freightPct: 10, priceRound: 25, groupId: "g-a", ...extra });

export async function taxBondChecks(ok: Ok) {
  // ---- percentages and scope ----
  ok(cleanPct(5.5) === 5.5 && cleanPct(25) === 25 && cleanPct(1.23456) === 1.235, "#384 rules: a percentage is kept to 3 decimals, up to 25");
  ok([0, -1, 25.001, NaN, Infinity, "5", null, undefined].every((v) => cleanPct(v) === undefined), "#384 rules: 0, negatives, over 25 and junk are no percentage");
  ok(parsePctInput("5.5") === 5.5 && parsePctInput(" 6 % ") === 6 && parsePctInput("") === undefined && parsePctInput("0") === undefined && parsePctInput("abc") === undefined && parsePctInput("-3") === undefined && parsePctInput("1e1") === undefined && parsePctInput("30") === undefined && parsePctInput("5.") === 5 && parsePctInput(".5") === 0.5 && parsePctInput(".") === undefined,
    "#384 rules: the % box parses plain numbers; blank, 0, junk and over 25 clear it");
  ok(cleanTaxScope("all") === "all" && cleanTaxScope("none") === "none" && cleanTaxScope("") === undefined && cleanTaxScope("ALL") === undefined && cleanTaxScope(1) === undefined, "#384 rules: Tax covers is all / none / absent");
  ok(pctText(5.5) === "5.5" && pctText(6) === "6" && pctText(1.125) === "1.125" && pctText(5.5) + "%" === "5.5%", "#384 rules: percents print without trailing zeros");

  // ---- the math ----
  const eq = taxBondFor({ price: 12000, labor: 2000, taxPct: 5.5, bondPct: 1.5 });
  ok(eq.base === 10000 && eq.tax === 550 && eq.bond === r2((12000 + 550) * 0.015) && eq.bond === 188.25 && eq.total === 12738.25, "#384 math: equipment + freight — tax on price minus labor; bond on price + tax; total exact to the cent");
  const all = taxBondFor({ price: 12000, labor: 2000, taxPct: 5.5, bondPct: 1.5, scope: "all" });
  ok(all.base === 12000 && all.tax === 660 && all.bond === 189.9 && all.total === 12849.9, "#384 math: Everything — tax on the whole price");
  const none = taxBondFor({ price: 12000, labor: 2000, taxPct: 5.5, bondPct: 1.5, scope: "none" });
  ok(none.base === 0 && none.tax === 0 && none.bond === 180 && none.total === 12180, "#384 math: Not taxed — no tax, bond on the price alone");
  ok(J(taxBondFor({ price: 12000, labor: 0, taxPct: 5.5 })) === J({ base: 12000, tax: 660, bond: 0, total: 12660 }), "#384 math: tax only");
  ok(J(taxBondFor({ price: 12000, labor: 0, bondPct: 1.5 })) === J({ base: 0, tax: 0, bond: 180, total: 12180 }), "#384 math: bond only");
  const bare = taxBondFor({ price: 1234.567, labor: 0 });
  ok(bare.tax === 0 && bare.bond === 0 && bare.total === 1234.567, "#384 math: no percentage — the total is the price exactly, untouched");
  ok(taxBondFor({ price: 100, labor: 500, taxPct: 10 }).base === 0, "#384 math: the tax base never goes below zero");
  ok(taxBondFor({ price: 33.33, labor: 0, taxPct: 5.5 }).tax === 1.83 && taxBondFor({ price: 1001, labor: 0, taxPct: 7.25, bondPct: 2.5 }).bond === r2((1001 + 72.57) * 0.025), "#384 math: tax and bond round to the cent");

  // ---- groups: sanitize + set ----
  const sg = sanitizeGroups([
    { id: "g-a", name: "A", alternate: false, taxPct: 5.5, bondPct: 1.5 },
    { id: "g-b", name: "B", taxPct: 0, bondPct: 30 },
    { id: "g-c", name: "C", taxPct: "6", bondPct: 1.23456 },
    { id: "g-d", name: "D" },
  ]);
  ok(J(sg[0]) === J({ id: "g-a", name: "A", alternate: false, taxPct: 5.5, bondPct: 1.5 }) && J(sg[1]) === J({ id: "g-b", name: "B", alternate: false }) && J(sg[2]) === J({ id: "g-c", name: "C", alternate: false, bondPct: 1.235 }) && J(sg[3]) === J({ id: "g-d", name: "D", alternate: false }),
    "#384 groups: sanitizeGroups keeps valid percentages only — 0, over 25 and junk leave no key; a plain group is exactly as before");
  const set1 = setGroupTaxBond(sg, "g-d", { taxPct: 7 });
  ok(set1 !== sg && set1[3].taxPct === 7 && !("bondPct" in set1[3]) && set1[0] === sg[0], "#384 groups: setGroupTaxBond sets one box and leaves the others");
  const set2 = setGroupTaxBond(set1, "g-d", { taxPct: undefined });
  ok(!("taxPct" in set2[3]) && J(set2[3]) === J(sg[3]), "#384 groups: clearing a box removes the key (never 0)");
  ok(setGroupTaxBond(sg, "g-a", { taxPct: 5.5 }) === sg && setGroupTaxBond(sg, "g-zz", { taxPct: 5 }) === sg && setGroupTaxBond(sg, "g-a", { bondPct: 99 })[0].bondPct === undefined, "#384 groups: an unchanged value or unknown group is a no-op; an invalid value clears");

  // ---- one system ----
  const m = mixed();
  const P = systemSellTotal(m);
  ok(systemComputedSell(m) === 5360 && P === 5375 && P % 25 === 0, "#384 system: fixture — equipment 4,000 + labor 1,000 + freight 360 = 5,360, rounded up to 5,375");
  const single = totals([m]);
  ok(systemLaborSell(m) === single.lab && single.lab === 1003 && r2(P - systemLaborSell(m)) === r2(single.mat + single.fr), "#384 system: the labor share is totals()'s own lab for the system — P − labor = mat + freight");
  const tb = systemTaxBond(m, G);
  ok(tb.price === 5375 && tb.base === 4372 && tb.tax === 240.46 && tb.bond === r2((5375 + 240.46) * 0.015) && tb.bond === 84.23 && tb.total === 5699.69 && tb.taxPct === 5.5 && tb.bondPct === 1.5, "#384 system: equipment + freight is the default — the option line is in neither the price nor the base");
  ok(systemTaxBond(mixed({ taxScope: "all" }), G).tax === r2((5375 * 5.5) / 100) && systemTaxBond(mixed({ taxScope: "all" }), G).base === 5375 && systemTaxBond(mixed({ taxScope: "none" }), G).tax === 0 && systemTaxBond(mixed({ taxScope: "none" }), G).bond === r2((5375 * 1.5) / 100), "#384 system: Everything taxes labor too; Not taxed leaves the bond on the price");
  const out1 = systemTaxBond(mixed({ groupId: undefined }), G);
  const out2 = systemTaxBond(mixed({ groupId: "g-d", taxScope: "all" }), G);
  ok(out1.tax === 0 && out1.bond === 0 && out1.total === P && out2.total === P && out2.taxPct === undefined, "#384 system: a system outside a group, or in a group with no percentage, gets neither (a stray taxScope does nothing)");
  // The split with a rounded-up price and the 2% estimator line: still totals()'s own.
  const odd = sec("o", [it(1, 3, 33.33, 51.17), it(2, 7, 41, 63.5, { labor: true }), it(3, 1, 0, 12.4, { bonus: "estimator" } as Partial<SpecItem>)], { freightPct: 5, priceRound: 25, groupId: "g-a" });
  const oddT = totals([odd]);
  const oddTb = systemTaxBond(odd, G);
  ok(systemSellTotal(odd) % 25 === 0 && systemLaborSell(odd) === oddT.lab && oddTb.base === r2(systemSellTotal(odd) - oddT.lab) && Math.abs(oddTb.base - (oddT.mat + oddT.fr)) < 0.005,
    "#384 system: with $25 rounding and an estimator-bonus line the labor share (lines + its share of both) agrees with totals() to the cent");
  const typed = mixed({ sellOverride: 5111.11 });
  ok(systemTaxBond(typed, G).price === 5111.11 && systemTaxBond(typed, G).base === r2(5111.11 - systemLaborSell(typed)), "#384 system: a typed price is kept exactly and is what tax and bond are taken on");

  // ---- $25 round-up happens BEFORE tax and bond, on every package price path ----
  const awkward = [101.01, 999.99, 1234.56, 5000, 7333.33].map((price, i) => sec("r" + i, [it(1, 1, price / 2, price), it(2, 1, 10, 37.77, { labor: true })], { freightPct: 3, priceRound: 25, groupId: i % 2 ? "g-a" : "g-c", ...(i % 2 ? {} : { alternate: true as const }) }));
  const roundOk = awkward.every((s) => {
    const x = systemTaxBond(s, G);
    const computed = systemComputedSell(s);
    const stepped = x.price % 25 === 0 && x.price >= computed && x.price - computed < 25;
    const after = r2(x.total - x.tax - x.bond) === x.price && x.tax === r2((x.base * 5.5) / 100) && x.bond === r2(((x.price + x.tax) * 1.5) / 100);
    return stepped && after && (x.tax > 0 || x.bond > 0) && x.total % 25 !== 0;
  });
  ok(roundOk, "#384 rounding: the system price is rounded UP to the next $25 first; tax and bond are taken on that and nothing is re-rounded after");
  const rBlocks = reviewSheetModel(awkward.filter((s) => !s.alternate), [], {}, "", {}, G);
  ok(rBlocks.length === 2 && rBlocks.every((b) => b.price % 25 === 0 && r2(reviewPackageSell(b) - b.taxBond!.tax - b.taxBond!.bond) === b.price), "#384 rounding: the Review spreadsheet's Package sell is the $25-stepped price plus tax and bond");
  ok(awkward.filter((s) => s.alternate).every((s) => r2(systemListedPrice(s, G) - systemTaxBond(s, G).tax - systemTaxBond(s, G).bond) % 25 === 0) && responseScopes(awkward.filter((s) => !s.alternate), G).every((s, i) => r2(s.price - rBlocks[i].taxBond!.tax - rBlocks[i].taxBond!.bond) % 25 === 0),
    "#384 rounding: an alternate's listed price and the client picker's scope price are the $25-stepped price plus tax and bond");

  // ---- totals ----
  const a1 = mixed();
  const a2 = sec("n", [it(5, 2, 300, 500)], { priceRound: 25, groupId: "g-a", taxScope: "none" });
  const b1 = sec("p", [it(6, 1, 600, 1000), it(7, 4, 50, 90, { labor: true })], { priceRound: 25, groupId: "g-b", taxScope: "all" });
  const d1 = sec("q", [it(8, 1, 100, 200)], { priceRound: 25, groupId: "g-d" });
  const u1 = sec("u", [it(9, 1, 100, 250)], { priceRound: 25 });
  const alt1 = sec("x", [it(10, 2, 400, 600), it(11, 5, 40, 80, { labor: true }), it(12, 1, 5, 75, { option: true })], { priceRound: 25, groupId: "g-c", alternate: true });
  const secs = normalizeSystemOrder([u1, a1, a2, b1, alt1, d1], G);
  const t0 = totals(secs);
  const t = totals(secs, G);
  const tA = r2(systemTaxBond(a1, G).tax + systemTaxBond(a2, G).tax);
  const bA = r2(systemTaxBond(a1, G).bond + systemTaxBond(a2, G).bond);
  const tB = systemTaxBond(b1, G).tax;
  ok(t0.tax === 0 && t0.bond === 0 && !("taxLines" in t0) && t0.grand === t0.rev + t0.fr, "#384 totals: without groups there is no tax, no bond and no breakdown");
  ok(J(totals(secs, [])) === J(t0) && J(totals(secs, G.map(({ taxPct: _t, bondPct: _b, ...g }) => (void _t, void _b, g)))) === J(t0) && J(totals(secs, null)) === J(t0), "#384 totals: no percentages set anywhere = identical totals, field for field");
  ok(t.tax === r2(tA + tB) && t.bond === bA && tB === 82.5 && systemTaxBond(a2, G).tax === 0 && systemTaxBond(a2, G).bond === 15, "#384 totals: tax and bond are the sums over the In-total systems (g-b is 6% on everything, no bond)");
  ok(t.grand === t.rev + t.fr + t.tax + t.bond && t.rev === t0.rev && t.fr === t0.fr && t.mat === t0.mat && t.lab === t0.lab && t.cost === t0.cost && t.markup === t0.markup && t.opt === t0.opt && t.adj === t0.adj,
    "#384 totals: grand = rev + freight + tax + bond; revenue, cost, markup and the material / labor split never move");
  ok(J(t.taxLines) === J([{ groupId: "g-a", name: "Phase 1", taxPct: 5.5, bondPct: 1.5, tax: tA, bond: bA }, { groupId: "g-b", name: "Phase 2", taxPct: 6, tax: tB, bond: 0 }]), "#384 totals: the per-group breakdown — In-total groups with a non-zero amount, in group order; the Alternate group is not in it");
  const inTotalSum = secs.filter((s) => s.alternate !== true).reduce((n, s) => n + systemSellTotal(s), 0);
  ok(r2(inTotalSum + t.tax + t.bond) === r2(t.grand) && r2(taxBondRows(t.taxLines).reduce((n, r) => n + r.amount, 0)) === r2(t.tax + t.bond), "#384 totals: the systems' prices + the printed Sales tax / Bond rows = the Total");
  ok(preTaxTotal(t) === r2(t.rev + t.fr) && preTaxTotal(t) === r2(t0.grand) && preTaxTotal(t0) === t0.grand, "#384 value: the stored value is the Total without tax and bond — and exactly the grand total when there is none");
  // Alternates: priced on their own, with their own tax and bond.
  const altTb = systemTaxBond(alt1, G);
  ok(altTb.tax > 0 && altTb.bond > 0 && t.alt === altTb.total && t0.alt === systemSellTotal(alt1) && systemListedPrice(alt1, G) === altTb.total && systemListedPrice(a1, G) === systemSellTotal(a1),
    "#384 alternates: an alternate's tax and bond stay with its own listed price (t.alt); an In-total system lists its plain price");
  ok(alternateGroupsForPrint(secs, G)[0].subtotal === altTb.total && alternateScopes({ sections: secs, groups: G })[0].price === altTb.total && alternateScopes({ sections: secs, groups: G })[0].systems[0].price === altTb.total,
    "#384 alternates: the PDF's Alternates block, the cover and the package page list the alternate with its tax and bond");
  ok(largestAlternateTotal({ sections: secs, groups: G }) === systemSellTotal(alt1), "#384 alternates: the review limit still compares the alternate's price before tax and bond (internal)");
  // Options are never taxed or bonded.
  const noOpt = totals(secs.map((s) => ({ ...s, items: s.items.filter((x) => !x.option) })), G);
  ok(noOpt.tax === t.tax && noOpt.bond === t.bond && noOpt.alt === t.alt && t.opt > 0, "#384 totals: optional lines are never taxed or bonded");

  // ---- printed rows ----
  const rows = taxBondRows(t.taxLines);
  ok(J(rows.map((r) => r.label)) === J(["Sales tax (5.5%) — Phase 1", "Bond (1.5%) — Phase 1", "Sales tax (6%) — Phase 2"]), "#384 print: more than one group → one pair per group, named; a zero amount prints no row");
  const oneGroup = totals([a1], G);
  ok(J(taxBondRows(oneGroup.taxLines).map((r) => r.label)) === J(["Sales tax (5.5%)", "Bond (1.5%)"]) && taxBondRows(undefined).length === 0 && taxBondRows(t0.taxLines).length === 0, "#384 print: one group → plain labels; no percentages → no rows");
  ok(J(systemTaxBondRows(altTb).map((r) => [r.label, r.amount])) === J([["Sales tax (5.5%)", altTb.tax], ["Bond (1.5%)", altTb.bond]]), "#384 print: an alternate's own two rows");

  // ---- customer documents ----
  const docSecs = (groupId?: string): SpecSection[] => qd293Props().sections.map((s) => (s.id === "s1" || s.id === "s3" ? { ...s, ...(groupId ? { groupId } : {}) } : s));
  const plain = qd293Props();
  const plainGrouped = qd293Props({ sections: docSecs("g-a"), groups: [{ id: "g-a", name: "Phase 1", alternate: false }] });
  ok(renderQuoteDocument293(qd293Props({ sections: docSecs("g-a"), groups: [{ id: "g-a", name: "Phase 1", alternate: false }] })) === renderQuoteDocument293(plainGrouped) && !renderQuoteDocument293(plain).includes("Sales tax") && !renderQuoteDocument293(plain).includes("Bond (") && plain.t.tax === 0 && plain.t.bond === 0 && !("taxRatePct" in plain),
    "#384 document: an estimate with no percentage prints no Sales tax / Bond line");
  const taxed = qd293Props({ sections: docSecs("g-a"), groups: [G[0]] });
  const html = renderQuoteDocument293(taxed);
  const money = (n: number) => "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  ok(taxed.t.tax > 0 && taxed.t.bond > 0 && html.includes("Sales tax (5.5%)") && html.includes("Bond (1.5%)") && html.includes(money(taxed.t.tax)) && html.includes(money(taxed.t.bond)) && html.includes(money(taxed.t.grand)) && !html.includes("— Phase 1</span>"),
    "#384 document: the totals block prints Sales tax (5.5%) and Bond (1.5%) above a Total that includes them");
  ok(html.indexOf("Sales tax (5.5%)") < html.lastIndexOf(money(taxed.t.grand)) && html.replace(/<div style="display:flex;justify-content:space-between;font-size:12.5px;color:#5b616e;margin-bottom:10px"><span>(Sales tax|Bond) \([\d.]+%\)<\/span><span style="font-family:var\(--font-mono\)">\$[\d,.]+<\/span><\/div>/g, "").split(money(taxed.t.grand)).join(money(plainGrouped.t.grand)) === renderQuoteDocument293(plainGrouped),
    "#384 document: apart from those two rows and the Total, the taxed document is the untaxed one byte for byte");
  // s3 is the labor system: equipment + freight leaves it untaxed, but bonded.
  const s3 = taxed.sections.find((s) => s.id === "s3")!;
  ok(systemTaxBond(s3, [G[0]]).tax === 0 && systemTaxBond(s3, [G[0]]).bond > 0 && systemTaxBond({ ...s3, taxScope: "all" }, [G[0]]).tax > 0, "#384 document: a labor system is not taxed by default (equipment + freight) and is with Everything");
  const bomHtml = renderQuoteDocument293({ ...bomViewProps(taxed), layout: "web" });
  ok(bomHtml.includes("Sales tax (5.5%)") && bomHtml.includes("Bond (1.5%)") && bomHtml.includes(money(taxed.t.grand)), "#384 document: the BOM layout (box goods sale, BOM estimate, online BOM) prints the same rows and Total");
  const two = qd293Props({ sections: qd293Props().sections.map((s) => (s.id === "s1" ? { ...s, groupId: "g-a" } : s.id === "s2" ? { ...s, groupId: "g-b" } : s)), groups: [G[0], G[1]] });
  ok(renderQuoteDocument293(two).includes("Sales tax (5.5%) — Phase 1") && renderQuoteDocument293(two).includes("Sales tax (6%) — Phase 2") && renderQuoteDocument293(two).includes("Bond (1.5%) — Phase 1"), "#384 document: two taxed groups print a named pair each");
  const altDoc = qd293Props({ sections: qd293Props().sections.map((s) => (s.id === "s1" ? { ...s, groupId: "g-c" } : s)), groups: [G[2]] });
  const altSec = altDoc.sections.find((s) => s.id === "s1")!;
  const altHtml = renderQuoteDocument293(altDoc);
  ok(altSec.alternate === true && altDoc.t.tax === 0 && altDoc.t.bond === 0 && !altDoc.t.taxLines && altDoc.t.alt === systemTaxBond(altSec, [G[2]]).total && altHtml.includes("Sales tax (5.5%)") && altHtml.includes(money(systemTaxBond(altSec, [G[2]]).total)),
    "#384 document: a taxed Alternate group adds nothing to the Total; its band shows its price with its own Sales tax and Bond rows");

  // cover + package page
  const cover = coverDocumentPropsFor({ doc: taxed, coverSummary: "", notIncluded: "", signer: null, footerLine: "", shareUrl: null, letterhead: { src: "/lh.jpg", full: true } });
  const scopeSum = outputScopes(taxed).reduce((n, s) => n + s.price, 0);
  const ct = coverTotals(taxed);
  ok(J(cover.totals.taxBond) === J([{ label: "Sales tax (5.5%)", price: money(taxed.t.tax) }, { label: "Bond (1.5%)", price: money(taxed.t.bond) }]) && cover.totals.total === money(taxed.t.grand) && r2(scopeSum + (ct.taxBond || []).reduce((n, r) => n + r.amount, 0)) === r2(ct.total),
    "#384 cover: scope prices + the Sales tax / Bond lines = the Total (R1)");
  const coverHtml = renderToStaticMarkup(createElement(CoverDocument, cover));
  ok(coverHtml.includes("Sales tax (5.5%)") && coverHtml.includes("Bond (1.5%)") && coverHtml.indexOf("Bond (1.5%)") < coverHtml.lastIndexOf(money(taxed.t.grand)), "#384 cover: the Cover PDF prints both lines above the Total");
  const plainCover = coverDocumentPropsFor({ doc: plain, coverSummary: "", notIncluded: "", signer: null, footerLine: "", shareUrl: null, letterhead: { src: "/lh.jpg", full: true } });
  ok(!("taxBond" in plainCover.totals) && !("taxBond" in coverTotals(plain)), "#384 cover: no percentage → the cover's totals carry no new key");
  const pkgOf = (doc: typeof taxed) => packageViewModel({ doc, photos: {}, catalog: new Map(), frozen: { coverSummary: "", notIncluded: "" }, state: { kind: "ok", rev: { rev: 1 }, closed: false, won: false } as never, headerLine: "EST-1 · Rev 1", currentHref: null, view: "narrative", base: "/b", letterheadSrc: "/lh.jpg" });
  const pkg = pkgOf(taxed);
  const pkgHtml = renderToStaticMarkup(createElement(PackageView, { model: pkg }));
  ok(pkg.total === money(taxed.t.grand) && pkg.totals.taxBond?.length === 2 && pkgHtml.includes("Sales tax (5.5%)") && pkgHtml.includes("Bond (1.5%)") && !("taxBond" in pkgOf(plain).totals), "#384 package page: the grand total includes tax and bond and both lines print above the Total");
  // client picker
  const picker = responseScopes(taxed.sections, [G[0]]);
  ok(r2(selectedTotal(picker.filter((s) => !s.alternate))) === r2(taxed.t.grand) && J(responseScopes(plain.sections, [])) === J(responseScopes(plain.sections)), "#384 package page: choosing every scope totals the estimate's Total; without percentages the picker is unchanged");
  // package document: price table, system price line, chips
  const table = priceTableOf({ sections: taxed.sections, groups: [G[0]], t: taxed.t, quoteId: "EST-1" });
  ok(J(table.extra) === J([{ name: "Sales tax (5.5%)", price: money(taxed.t.tax) }, { name: "Bond (1.5%)", price: money(taxed.t.bond) }]) && table.total === money(taxed.t.grand) && priceTableOf({ sections: plain.sections, t: plain.t, quoteId: "EST-1" }).extra.length === 0,
    "#384 package document: the price table lists Sales tax and Bond above the Total");
  ok(table.rows.length === outputScopes(taxed).length && r2(outputScopes(taxed).reduce((n, s) => n + s.price, 0) + taxed.t.tax + taxed.t.bond) === r2(taxed.t.grand), "#384 package document: the table's rows + its tax / bond rows = its Total");
  const altCtx = { sections: altDoc.sections, groups: [G[2]], t: altDoc.t, quoteId: "EST-1" };
  ok(systemTotalOf("s1", altCtx)?.price === money(systemTaxBond(altSec, [G[2]]).total) && resolveChip({ kind: "systemPrice", ref: "s1" }, altCtx) === money(systemTaxBond(altSec, [G[2]]).total) && priceTableOf(altCtx).alternates[0].price === money(systemTaxBond(altSec, [G[2]]).total)
    && resolveChip({ kind: "systemPrice", ref: "s1" }, { sections: taxed.sections, groups: [G[0]], t: taxed.t, quoteId: "x" }) === money(systemSellTotal(taxed.sections.find((s) => s.id === "s1")!)),
    "#384 package document: an alternate's price line / chip / table row carries its tax and bond; an In-total system's chip is its plain price");

  // ---- sanitizers, moves ----
  const keepRef = { id: "1", taxScope: "all" };
  ok(sanitizeSectionTaxScope(keepRef) === keepRef && !("taxScope" in sanitizeSectionTaxScope({ id: "1", taxScope: "ALL" })) && !("taxScope" in sanitizeSectionTaxScope({ id: "1", taxScope: 0 })), "#384 sanitize: an invalid Tax covers value is dropped");
  const settled = settleTaxScopes([{ id: "1", groupId: "g-a", taxScope: "all" }, { id: "2", groupId: "g-d", taxScope: "all" }, { id: "3", taxScope: "none" }, { id: "4", groupId: "g-a", taxScope: "x" }, { id: "5", groupId: "g-a" }], G);
  ok(J(settled) === J([{ id: "1", groupId: "g-a", taxScope: "all" }, { id: "2", groupId: "g-d" }, { id: "3" }, { id: "4", groupId: "g-a" }, { id: "5", groupId: "g-a" }]), "#384 sanitize: a save keeps Tax covers only on a system in a taxed group");
  const same = [{ id: "1", groupId: "g-a", taxScope: "none" }, { id: "2" }];
  ok(settleTaxScopes(same, G) === same, "#384 sanitize: nothing to drop → the same array");
  const left = withoutGroupMeta({ id: "1", groupId: "g-a", taxScope: "all" as const, name: "x" }) as Record<string, unknown>;
  ok(!("taxScope" in left) && !("groupId" in left) && left.name === "x", "#384 moves: a system leaving the estimate (Move / Copy / Load system) drops its Tax covers choice with its group");
  const kept = keepStoredTaxBond(
    [{ id: "g-a", name: "A", alternate: false, taxPct: 9, bondPct: 9 }, { id: "g-new", name: "N", alternate: false, taxPct: 4 }, { id: "g-b", name: "B", alternate: false }],
    [{ id: "1", taxScope: "none" }, { id: "2" }, { id: "3", taxScope: "all" }],
    [{ id: "g-a", taxPct: 5.5 }, { id: "g-b", taxPct: 6, bondPct: 1 }],
    [{ id: "1" }, { id: "2", taxScope: "all" }],
  );
  ok(J(kept.groups) === J([{ id: "g-a", name: "A", alternate: false, taxPct: 5.5 }, { id: "g-new", name: "N", alternate: false }, { id: "g-b", name: "B", alternate: false, taxPct: 6, bondPct: 1 }]) && J(kept.sections) === J([{ id: "1" }, { id: "2", taxScope: "all" }, { id: "3" }]),
    "#384 lock: a sent estimate's save keeps the stored percentages and Tax covers choices, whatever is posted");

  // #386: In total / Alternate is locked on a sent estimate too.
  const altPosted = [{ id: "g-a", name: "A", alternate: true }, { id: "g-b", name: "B", alternate: false }, { id: "g-new", name: "N", alternate: true }];
  const altKept = keepStoredAlternate(altPosted, [{ id: "g-a", alternate: false }, { id: "g-b", alternate: true }]);
  ok(J(altKept.map((g) => g.alternate)) === J([false, true, false]), "#386 lock: a sent estimate's save keeps each group's stored In total / Alternate; a new group is In total");
  const altSame = [{ id: "g-a", name: "A", alternate: true }];
  ok(keepStoredAlternate(altSame, [{ id: "g-a", alternate: true }]) === altSame, "#386 lock: nothing to restore → the same array");
  {
    const a385 = readFileSync("src/app/(app)/estimator/actions.ts", "utf8");
    const h385 = readFileSync("src/app/(app)/estimator/use-estimator-state.ts", "utf8");
    const b385 = readFileSync("src/app/(app)/estimator/steps/build-step.tsx", "utf8");
    ok(a385.includes("prior && repriceLocked(prior.status) ? keepStoredAlternate(groupsRated,") && h385.includes("if (repriceLocked(status)) return; // #386") && (b385.match(/<AlternateToggle[^>]*locked=\{repriceLocked\(status\)\}/g) || []).length === 2,
      "#386 lock: the server, the hook and both Alternate toggles honour the sent-estimate lock");
    const rail387 = b385.slice(b385.indexOf("function SystemsRail("));
    ok(/\n    status, \/\/ from the hook/.test(rail387) && rail387.includes("<GroupRateBoxes group={g} compact locked={repriceLocked(status)} onSet={(field, raw) => setGroupTaxBondAction(g.id, field, raw)} />") && rail387.includes("(t.taxLines || []).find((l) => l.groupId === g.id)"),
      "#387 rail: each group carries its Tax % / Bond % boxes and amounts, locked from the hook's status (never window.status)");
    ok(rail387.includes("{groups.length === 0 && (") && rail387.includes("Sales tax and bond are set per group."), "#387 rail: with no groups, a hint says where sales tax and bond are set");
    ok(/className="est-side"[\s\S]{0,400}minHeight: 0,\s+overflowY: "auto"/.test(b385), "#387 rail: the left sidebar scrolls");
    ok(b385.includes("max={125}") && b385.includes("<span>125%</span>") && !b385.includes("<span>55%</span>"), "#386 slider: the Reprice every line scale reads 0% to 125%");
  }

  // ---- value, approval, keys ----
  const rec = reconcileEstimatorValue(secs, { value: preTaxTotal(t), markup: t.markup });
  const recBad = reconcileEstimatorValue(secs, { value: t.grand, markup: t.markup });
  ok(!rec.adjusted && rec.value === preTaxTotal(t) && recBad.adjusted && recBad.value === t0.grand, "#384 value: the server keeps a posted pre-tax value and replaces one that includes tax and bond");
  const spec = (groups: SystemGroup[], sections: SpecSection[] = secs) => ({ sections, groups });
  const fpNone = approvalFingerprint({ value: 100, spec: { sections: secs } });
  const fpPlain = approvalFingerprint({ value: 100, spec: spec(G.map((g) => ({ id: g.id, name: g.name, alternate: g.alternate }))) });
  const fp = approvalFingerprint({ value: 100, spec: spec(G) });
  ok(fpNone.linesKey === fpPlain.linesKey && fp.linesKey !== fpPlain.linesKey, "#384 approval: an estimate with no percentage keeps its approval key exactly; adding one changes it");
  const changed = (g: SystemGroup[], s: SpecSection[] = secs) => approvalFingerprint({ value: 100, spec: spec(g, s) }).linesKey !== fp.linesKey;
  ok(changed(G.map((g) => (g.id === "g-a" ? { ...g, taxPct: 6 } : g))) && changed(G.map((g) => (g.id === "g-a" ? { ...g, bondPct: 2 } : g))) && changed(G, secs.map((s) => (s.id === "m" ? { ...s, taxScope: "all" as const } : s))) && !changed(G.map((g) => ({ ...g, name: g.name + "!" }))),
    "#384 approval: a changed sales tax %, bond % or Tax covers choice makes the approval stale; a group rename does not");
  ok(approvalSnapshotMatches({ value: 100, spec: spec(G), review: { state: "approved", approvedAgainst: fp } }) && !approvalSnapshotMatches({ value: 100, spec: spec(G.map((g) => (g.id === "g-a" ? { ...g, taxPct: 7 } : g))), review: { state: "approved", approvedAgainst: fp } }),
    "#384 approval: approvalSnapshotMatches follows the percentages even though the stored value does not move");
  const keyIn = (groups: SystemGroup[], sections: SpecSection[]): PdfDocKeyInput => ({ projectName: "p", custName: "c", customerId: null, locationId: null, contactName: "", quoteNote: "", assumptions: "", paymentTerms: "Net 30", sections, groups, vendorQuotes: [], pdfOptions: {} as never });
  ok(pdfDocKey(keyIn(G, secs)) !== pdfDocKey(keyIn(G.map((g) => (g.id === "g-a" ? { ...g, bondPct: 2 } : g)), secs)) && pdfDocKey(keyIn(G, secs)) !== pdfDocKey(keyIn(G, secs.map((s) => (s.id === "m" ? { ...s, taxScope: "none" as const } : s)))),
    "#384 keys: the PDF key changes with a percentage or a Tax covers choice");
  ok(liveKey({ spec: spec(G) }) !== liveKey({ spec: spec(G.map((g) => (g.id === "g-b" ? { ...g, taxPct: 6.5 } : g))) }) && liveKey({ spec: spec(G) }) !== liveKey({ spec: spec(G, secs.map((s) => (s.id === "p" ? { ...s, taxScope: "none" as const } : s))) }),
    "#384 keys: the live-save key changes with a percentage or a Tax covers choice");

  // ---- Review spreadsheet + Review tab ----
  const model = reviewSheetModel(secs, [], {}, "", {}, G);
  const model0 = reviewSheetModel(secs, [], {}, "");
  const plainKeys = ["cost", "markup", "labor", "freight", "acctsCost", "acctsPrice", "rounding", "sell"];
  ok(model0.every((b) => !("taxBond" in b)) && J(reviewGrid(model0).map((b) => b.closing.map((c) => c.key))) === J(model0.map(() => plainKeys)) && J(reviewSheetModel(secs, [], {}, "", {}, [])) === J(model0),
    "#384 / #388 review: with no percentage no block carries tax or bond, and the Review tab closes each system without Sales tax / Bond rows");
  const mA = model.find((b) => b.sectionId === "m")!;
  const mB = model.find((b) => b.sectionId === "p")!;
  const mD = model.find((b) => b.sectionId === "q")!;
  const mU = model.find((b) => b.sectionId === "u")!;
  ok(!mD.taxBond && !mU.taxBond && reviewTaxBondRows(mD).length === 0 && reviewPackageSell(mD) === mD.price && !model.some((b) => b.sectionId === "x"), "#384 review: an untaxed system's block has no Sales tax / Bond row; alternates stay off the sheet");
  ok(J(reviewTaxBondRows(mA)) === J([{ key: "tax", label: "Sales tax", amount: 240.46, note: "5.5% of $4,372.00" }, { key: "bond", label: "Bond", amount: tb.bond, note: "1.5% of $5,615.46 (price + sales tax)" }]) && reviewPackageSell(mA) === tb.total && mA.price === 5375,
    "#384 review: Sales tax and Bond rows carry the percent and the base in Notes; Package sell includes them");
  ok(J(reviewTaxBondRows(mB).map((r) => r.key)) === J(["tax"]) && reviewTaxBondRows(mB)[0].note === "6% of " + money(mB.price), "#384 review: a group with only a sales tax % adds only the Sales tax row");
  const grid = reviewGrid(model);
  const gA = grid.find((b) => b.sectionId === "m")!;
  const gKeys = gA.closing.map((c) => c.key);
  ok(J(gKeys) === J(["cost", "markup", "labor", "freight", "acctsCost", "acctsPrice", "rounding", "tax", "bond", "sell"]) && gA.closing[gKeys.indexOf("tax")].amount === "$240.46" && gA.closing[gKeys.indexOf("sell")].amount === money(tb.total)
      && J(grid.find((b) => b.sectionId === "q")!.closing.map((c) => c.key)) === J(plainKeys),
    "#384 review: the Review tab shows Sales tax and Bond after Rounding and before Package sell");
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load((await buildReviewWorkbook(model)).buffer as ArrayBuffer);
  const ws = wb.getWorksheet("Review")!;
  const cell = (row: number, col: number) => ws.getRow(row).getCell(col).value as unknown;
  const fx = (row: number) => (cell(row, 10) || {}) as { formula?: string; result?: number };
  const find = (label: string, from = 1) => { for (let r = from; r <= ws.rowCount; r++) if (cell(r, 3) === label) return r; return -1; };
  const sellA = find("Package sell — " + mA.system);
  const f = fx(sellA);
  ok(sellA > 0 && cell(sellA - 5, 3) === "System price" && cell(sellA - 4, 3) === "Labor share (not taxed)" && cell(sellA - 3, 3) === "Tax base" && fx(sellA - 3).result === 4372
      && cell(sellA - 2, 3) === "Sales tax" && fx(sellA - 2).result === 240.46 && /ROUND\(J\d+\*Inputs!\$[A-Z]+\$\d+,2\)/.test(fx(sellA - 2).formula || "") && cell(sellA - 1, 3) === "Bond" && fx(sellA - 1).result === tb.bond,
    "#384 / #388 review: the workbook prints System price, Labor share, Tax base (4,372.00), Sales tax (a formula on the Inputs tax %) and Bond before Package sell");
  ok(f.formula === `J${sellA - 5}+J${sellA - 2}+J${sellA - 1}` && Math.abs((f.result ?? 0) - tb.total) < 0.005 && cell(sellA + 1, 10) === tb.total && cell(sellA + 2, 3) === "Difference (sheet − Estimator)",
    "#384 / #388 review: Package sell = System price + Sales tax + Bond (never Combined labor), then the Estimator's figure and the Difference");
  const sellD = find("Package sell — " + mD.system);
  const fD = fx(sellD);
  ok(fD.formula === `J${sellD - 5}+J${sellD - 2}+J${sellD - 1}` && fD.result === mD.price && !fx(sellD - 2).result && cell(sellD - 2, 14) === "No sales tax on this system",
    "#384 / #388 review: an untaxed system's Sales tax and Bond are 0 (formulas waiting on a blank Inputs %) and Package sell is its price");
  const inp = wb.getWorksheet("Inputs")!;
  const col = (name: string) => { const row = inp.getRow(1); for (let c = 3; c <= row.cellCount; c++) if (row.getCell(c).value === name) return c; return -1; };
  const cA = col(mA.system);
  ok(cA > 0 && inp.getRow(8).getCell(cA).value === 0.055 && inp.getRow(10).getCell(cA).value === 0.015 && inp.getRow(8).getCell(col(mD.system)).value == null,
    "#388 Inputs: the system's group sales tax and bond are inputs (as fractions); an untaxed system's are blank");

  // ---- source checks: value writers, retired plumbing, locks ----
  const rd = (p: string) => readFileSync(p, "utf8");
  const actions = rd("src/app/(app)/estimator/actions.ts");
  const hook = rd("src/app/(app)/estimator/use-estimator-state.ts");
  ok(!/value: t\.grand\b/.test(actions) && !/value: t\.grand\b/.test(hook) && (actions.match(/value: preTaxTotal\(t\)/g) || []).length === 2 && hook.includes("value: preTaxTotal(t),") && actions.includes("totals(mergedSections)") && actions.includes("totals(newSpecSections)"),
    "#384 value: every Estimator writer of Quote.value stores the price before tax and bond");
  ok(hook.includes("totals(sections, groups)") && rd("src/lib/quote-pdf/quote-document-data.ts").includes("t: totals(sections, groups)") && !/TAX_RATE_PCT|taxRatePct/.test(hook + actions + rd("src/lib/quote-pdf/quote-document-data.ts") + rd("src/app/(app)/estimator/quote-document.tsx") + rd("src/lib/package-doc/resolve.ts") + rd("src/app/(app)/estimator/pricing.ts")),
    "#384 totals: the Estimator and the customer document read the groups; the quote-level tax rate plumbing is gone");
  ok(actions.includes("keepStoredTaxBond(") && actions.includes("repriceLocked(prior.status)") && actions.includes("settleTaxScopes(normalizeSystemOrder(") && hook.includes("const next = repriceLocked(status) ? groups : setGroupTaxBond(groups, id, { [field]: parsePctInput(raw) });") && hook.includes("if (!repriceLocked(status)) updateSection(secId, (sec) => (scope ?"),
    "#384 lock: a sent estimate keeps its percentages and Tax covers choices on the server and in the hook");
  const build = rd("src/app/(app)/estimator/steps/build-step.tsx");
  ok(build.includes("<GroupRateBoxes") && build.includes("<TypedField inputMode=\"decimal\" shown={shown} onCommit={(v) => onSet(field, v)}") && build.includes("taxScopeControl={!b.group || b.group.taxPct == null ? null") && rd("src/app/(app)/estimator/section-card.tsx").includes("Package price"),
    "#384 build: the group heading has the two TypedField % boxes; a system in a taxed group gets Tax covers and its tax / bond / package price lines");
  const bonus = rd("src/lib/estimate-bonus/record.ts") + rd("src/lib/estimate-bonus/rules.ts");
  ok(!/systemTaxBond|taxPct|bondPct|preTaxTotal/.test(bonus) && !/systemTaxBond|taxPct|bondPct/.test(rd("src/lib/review-limits.ts")), "#384 pass-through: the bonus rules, the bonus record and the review limits never read tax or bond");
}

if (process.argv[1]?.endsWith("test-estimate-tax-bond.ts")) {
  let pass = 0, fail = 0;
  const okf: Ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };
  taxBondChecks(okf).then(() => { console.log(`${pass} PASS, ${fail} FAIL`); process.exit(fail ? 1 : 0); });
}
