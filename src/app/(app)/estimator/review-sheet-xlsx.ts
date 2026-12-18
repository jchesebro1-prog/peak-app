import type { Worksheet } from "exceljs";
import { INSTALL_LABOR_RATE_ROWS } from "@/lib/install-labor-rates";
import { isAdjustmentRow, partsRowItemName, partsRowNotes, reviewCombinedLabor, reviewMoney, reviewPackageSell, type PartsListRow, type ReviewSheetBlock } from "./parts-csv";

/** The Estimator's "Review spreadsheet" (#363, Jeff 2026-10-22) — the parts
 *  list (and, since #374, each system's labor rows: man-hours, travel, shop,
 *  lift, allowance — all ordinary rows inside the SUM ranges) as a real .xlsx for reviewing an estimate: every listed part with a
 *  clickable Link, live Ext Cost / Ext Sell / Markup formulas on the line's own sell.
 *
 *  #388 (docs/review-sheet-v2-brainstorm.md, Phase 1 — Isaac: "when I click into the box, it's not telling me where
 *  it got that information from"): a second sheet, **Inputs**, holds every assumption — per system the equipment
 *  markup, freight %, both ACCTs percentages, the price step, a typed price, sales tax %, what tax covers and bond %;
 *  below them the install labor rates the labor rows are priced at. On **Review**, Unit Cost points at its rate and
 *  Unit Sell is `ROUND(Unit Cost × (1 + markup), 2)` wherever that reproduces the estimate (an amber Unit Sell is the
 *  estimate's own price — a typed price, an assembly's share, another markup). Each system closes with formulas
 *  only: System cost, System markup, Combined labor (information), Freight base, Freight, the two ACCTs rows,
 *  Subtotal, Rounding, System price, Labor share, Tax base, Sales tax, Bond, Package sell — then the Estimator's own
 *  Package sell and the Difference, so an edited input never hides what the app said. A closing formula that would
 *  NOT land on the estimate's own figure (a stale stored line, a project discount) is written as that figure in
 *  amber, its note naming what the formula gives. A Grand total follows the last system.
 *
 *  exceljs is imported on demand, so it never lands in the Estimator's main
 *  bundle; the module touches the DOM only inside `downloadReviewSheet`.
 *  Every text cell is written as a string, never a formula. */

export const REVIEW_SHEET_HEADER: string[] = [
  "Manufacturer",
  "Item name",
  "Description",
  "Room",
  "System",
  "Qty",
  "Unit Cost",
  "Unit Sell",
  "Ext Cost",
  "Ext Sell",
  "Markup",
  "Price source",
  "Link",
  "Notes",
];

/** #388: the workbook's extra column after Notes — Y when the row's cost carries freight, N when not, blank when
 *  its lines disagree. Not on the on-screen grid. */
export const REVIEW_SHEET_FREIGHT_HEADER = "Freight?";

/** Column letters, by header (#363). */
const COL = {
  qty: "F",
  unitCost: "G",
  unitSell: "H",
  extCost: "I",
  extSell: "J",
  source: "L",
  freight: "O",
} as const;

const MONEY_FMT = "$#,##0.00";
const PCT_FMT = "0.0%";
const INPUT_PCT_FMT = "0.00%";
const TAX_PCT_FMT = "0.000%";
const WIDTHS = [18, 20, 40, 14, 18, 7, 12, 12, 13, 13, 10, 22, 36, 48, 9];
const AMBER = "FFFFE7A8";
const INPUT_BLUE = "FF1F4E9E";
const INFO_GREY = "FF6B7280";

const round2 = (n: number) => Math.round(n * 100) / 100;

/** #388: ROUND(x, 2) as a spreadsheet computes it — on the number's 15 significant digits, halves away from zero —
 *  so a cached result is what Excel / LibreOffice show when they recalculate. */
export function sheetRound2(x: number): number {
  if (!Number.isFinite(x)) return x;
  const scaled = Number((Math.abs(x) * 100).toPrecision(15));
  return (Math.sign(x) * Math.round(scaled)) / 100;
}

/** Same to the cent (half a cent of float noise allowed). */
const sameCents = (a: number, b: number) => Math.abs(a - b) < 0.005;

/** What Package sell adds beyond the rows above it (#377): the round-up or typed-price
 *  adjustment, plus anything in the system's price the sheet doesn't list, so the row
 *  always lands on the real price and says why. */
export function packageSellExtra(block: ReviewSheetBlock, sellSum: number): { amount: number; note: string } {
  const { adjustment, typedPrice, total } = block.fees;
  const unlisted = round2(block.price - sellSum - total);
  const parts: string[] = [];
  if (Math.abs(adjustment) >= 0.005) parts.push(`Includes ${typedPrice ? "typed price adjustment" : "price rounding"} ${reviewMoney(adjustment)}`);
  if (Math.abs(unlisted) >= 0.005) parts.push(`Includes ${reviewMoney(unlisted)} not listed above`);
  return { amount: round2(adjustment + unlisted), note: parts.join(" · ") };
}

/** The closing rows' labels (#363, #377, #388). */
export function subtotalLabels(system: string) {
  return {
    cost: `System cost — ${system}`,
    markup: `System markup — ${system}`,
    labor: `Combined labor — ${system}`,
    freightBase: "Freight base",
    freight: "Freight",
    acctsCost: "ACCTs — on cost",
    acctsPrice: "ACCTs — on price",
    // #377 kept for the on-screen grid's one-row view.
    accts: "ACCTs",
    unlisted: "Not listed above",
    subtotal: "Subtotal before rounding",
    rounding: "Rounding",
    price: "System price",
    laborShare: "Labor share (not taxed)",
    taxBase: "Tax base",
    tax: "Sales tax",
    bond: "Bond",
    sell: `Package sell — ${system}`,
    app: "Estimator's package sell",
    diff: "Difference (sheet − Estimator)",
  };
}

/** #388: the equipment markup a system's Unit Sell formulas read — the markup that reproduces the most of its
 *  priced part rows (`ROUND(cost × (1 + m), 2)` = the row's own sell), or null when none does. */
export function reviewEquipmentMarkup(rows: PartsListRow[]): number | null {
  const parts = rows.filter((r) => r.source !== "Labor" && !isAdjustmentRow(r) && r.unitCost > 0 && Number.isFinite(r.lineSell));
  const candidates: number[] = [];
  for (const r of parts) {
    const m = r.lineSell / r.unitCost - 1;
    for (const dp of [2, 3, 4]) {
      const c = Math.round(m * 10 ** dp) / 10 ** dp;
      if (!candidates.includes(c)) candidates.push(c);
    }
  }
  let best: number | null = null;
  let bestCount = 0;
  for (const m of candidates) {
    const n = parts.filter((r) => followsMarkup(r, m)).length;
    if (n > bestCount) {
      best = m;
      bestCount = n;
    }
  }
  return best;
}

/** True when a part row's own sell is exactly `ROUND(Unit Cost × (1 + m), 2)` — in the app's rounding and the
 *  spreadsheet's alike, so the formula's cached result is what a recalculation shows. */
function followsMarkup(r: PartsListRow, m: number): boolean {
  if (r.source === "Labor" || isAdjustmentRow(r) || !(r.unitCost > 0)) return false;
  const v = r.unitCost * (1 + m);
  return sheetRound2(v) === r.lineSell && round2(v) === r.lineSell;
}

/* ---------------- Inputs ---------------- */

type InputKey = "markup" | "freight" | "acctsCost" | "acctsPrice" | "step" | "typed" | "tax" | "covers" | "bond";

const INPUT_ROWS: ReadonlyArray<{ key: InputKey; label: string; source: string; fmt?: string }> = [
  { key: "markup", label: "Equipment markup", source: "The markup most of this system's parts are priced at. Review's amber Unit Sell cells are priced otherwise and don't follow it", fmt: INPUT_PCT_FMT },
  { key: "freight", label: "Freight %", source: "The system's freight %, of the cost of every row marked Freight? Y", fmt: INPUT_PCT_FMT },
  { key: "acctsCost", label: "ACCTs — on cost", source: "% of system cost, at the system's own markup. 0 = removed, or the system has no labor", fmt: INPUT_PCT_FMT },
  { key: "acctsPrice", label: "ACCTs — on price", source: "% of the system's price (lines + ACCTs on cost + freight). 0 = removed", fmt: INPUT_PCT_FMT },
  { key: "step", label: "Price step ($)", source: "The system price rounds UP to this step. Blank = exact", fmt: MONEY_FMT },
  { key: "typed", label: "Typed system price ($)", source: "A price typed on the system replaces the rounding. Blank = automatic", fmt: MONEY_FMT },
  { key: "tax", label: "Sales tax %", source: "From the system's group. Blank = no sales tax", fmt: TAX_PCT_FMT },
  { key: "covers", label: "Tax covers", source: "Equipment + freight (labor and ACCTs on cost are not taxed) · Everything · Not taxed" },
  { key: "bond", label: "Bond %", source: "From the system's group, on price + sales tax. Blank = no bond", fmt: TAX_PCT_FMT },
];

const COVERS_TEXT = { default: "Equipment + freight", all: "Everything", none: "Not taxed" } as const;

/** Column letter for a 1-based column number (A…ZZ). */
function colLetter(n: number): string {
  let s = "";
  let x = n;
  while (x > 0) {
    const m = (x - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    x = Math.floor((x - 1) / 26);
  }
  return s;
}

/** Where everything lives on the Inputs tab. */
type InputsMap = {
  /** Absolute reference to a system's input, e.g. `Inputs!$C$3`. */
  ref: (blockIndex: number, key: InputKey) => string;
  /** The value written there (null = blank). */
  value: (blockIndex: number, key: InputKey) => number | string | null;
  /** Absolute reference to a rate, or null when the rate isn't on the tab. */
  rateRef: (key: string, unitCost: number) => string | null;
  /** The equipment markup each block's formulas read (null = none). */
  markups: (number | null)[];
};

const RATE_PLACEHOLDER = /-(SUP|LBR|OT)$|^SHP-|^DRF-/;

function rateLabel(key: string): string {
  const row = INSTALL_LABOR_RATE_ROWS.find((r) => r.sku === key);
  if (row) return `${row.label} (${row.unit})`;
  const [disc, role] = key.split("-");
  const roleLabel = role === "SUP" ? "supervisor" : role === "LBR" ? "installer" : role === "OT" ? "overtime" : role;
  return `${disc === "VID" ? "Video" : disc} — ${roleLabel} ($/hr)`;
}

function inputValues(block: ReviewSheetBlock, markup: number | null): Record<InputKey, number | string | null> {
  const p = block.pricing;
  return {
    markup,
    freight: p ? p.freightPct : null,
    acctsCost: p ? p.packagePct : null,
    acctsPrice: p ? p.estimatorPct : null,
    step: p ? p.priceStep : null,
    typed: p ? p.typedPrice : null,
    tax: p ? p.taxPct : null,
    covers: p ? COVERS_TEXT[p.taxScope ?? "default"] : COVERS_TEXT.default,
    bond: p ? p.bondPct : null,
  };
}

/** Writes the Inputs tab; returns where each input sits. */
function writeInputs(ws: Worksheet, blocks: ReviewSheetBlock[]): InputsMap {
  const markups = blocks.map((b) => reviewEquipmentMarkup(b.rows));
  const values = blocks.map((b, i) => inputValues(b, markups[i]));
  const names = blocks.map((b) => b.system);
  // Two systems may share a name: number the repeats so each column is told apart.
  const seen = new Map<string, number>();
  const heads = names.map((n) => {
    const k = (seen.get(n) || 0) + 1;
    seen.set(n, k);
    return k > 1 ? `${n} (${k})` : n;
  });
  const header = ws.addRow(["Input", "Where it comes from", ...heads]);
  header.font = { bold: true };
  const rowOf = new Map<InputKey, number>();
  INPUT_ROWS.forEach((def, i) => {
    const r = i + 2;
    rowOf.set(def.key, r);
    const row = ws.getRow(r);
    row.getCell(1).value = def.label;
    row.getCell(2).value = def.source;
    blocks.forEach((_, bi) => {
      const cell = row.getCell(3 + bi);
      const v = values[bi][def.key];
      if (v != null) cell.value = v;
      cell.font = { color: { argb: INPUT_BLUE } };
      if (def.fmt) cell.numFmt = def.fmt;
      if (def.key === "covers") cell.dataValidation = { type: "list", allowBlank: false, formulae: [`"${COVERS_TEXT.default},${COVERS_TEXT.all},${COVERS_TEXT.none}"`] };
    });
  });

  // The rates every system's labor rows are priced at (one value each; Estimating Rules → Install labor).
  const rates: Array<{ key: string; value: number }> = [];
  for (const b of blocks) for (const r of b.rows) if (r.rateKey && !rates.some((x) => x.key === r.rateKey)) rates.push({ key: r.rateKey, value: r.unitCost });
  const rateRow = new Map<string, number>();
  let n = INPUT_ROWS.length + 3;
  if (rates.length) {
    const h = ws.getRow(n);
    h.getCell(1).value = "Rates (every system)";
    h.getCell(2).value = "Estimating Rules → Install labor, as the labor rows were priced";
    h.getCell(3).value = "Rate";
    h.font = { bold: true };
    for (const { key, value } of rates) {
      n++;
      rateRow.set(key, n);
      const row = ws.getRow(n);
      row.getCell(1).value = rateLabel(key);
      row.getCell(2).value = RATE_PLACEHOLDER.test(key)
        ? "Estimating Rules → Install labor. Placeholder cost: labor cost per hour is not settled yet"
        : "Estimating Rules → Install labor";
      const cell = row.getCell(3);
      cell.value = value;
      cell.numFmt = MONEY_FMT;
      cell.font = { color: { argb: INPUT_BLUE } };
    }
    n++;
  }
  n += 1;
  const legend = [
    "How to read this workbook",
    "Blue cells on this tab are inputs: change one and every total on Review that uses it recalculates.",
    "On Review, an amber Unit Sell is the estimate's own price (a typed price, an assembly's share, a markup other than this tab's), not Unit Cost × (1 + Equipment markup).",
    "Labor rows' Unit Sell is the estimate's labor price until labor is sold by the hour (docs/review-sheet-v2-brainstorm.md, D1, Phase 2); their Unit Cost is the rate above.",
    "An amber closing cell on Review is the Estimator's own figure where the formula disagrees; its note says what the formula gives.",
    "Each system ends with the Estimator's package sell and the Difference: $0.00 until an input here is changed.",
  ];
  legend.forEach((t, i) => {
    const c = ws.getRow(n + i).getCell(1);
    c.value = t;
    if (i === 0) c.font = { bold: true };
  });
  ws.getColumn(1).width = 30;
  ws.getColumn(2).width = 70;
  blocks.forEach((_, bi) => (ws.getColumn(3 + bi).width = 18));
  ws.views = [{ state: "frozen", xSplit: 2, ySplit: 1 }];

  return {
    ref: (bi, key) => `Inputs!$${colLetter(3 + bi)}$${rowOf.get(key)}`,
    value: (bi, key) => values[bi][key],
    rateRef: (key, unitCost) => {
      const r = rateRow.get(key);
      const rate = rates.find((x) => x.key === key);
      return r && rate && rate.value === unitCost ? `Inputs!$C$${r}` : null;
    },
    markups,
  };
}

/* ---------------- Review ---------------- */

type ExcelValue = number | string | { formula: string; result: number | string };

/** #388: every closing figure as the Estimator has it (app values, nothing recomputed) — what the on-screen grid
 *  shows and what the workbook's formulas are checked against. */
export type ReviewClosing = {
  costSum: number;
  sellSum: number;
  combined: ReturnType<typeof reviewCombinedLabor>;
  freightBase: number;
  freight: number;
  acctsCost: number;
  acctsPrice: number;
  unlisted: number;
  subtotal: number;
  rounding: number;
  price: number;
  tax: number;
  taxBase: number;
  bond: number;
  sell: number;
};

export function reviewClosing(block: ReviewSheetBlock): ReviewClosing {
  let costSum = 0;
  let sellSum = 0;
  for (const r of block.rows) {
    costSum += r.qty * r.unitCost;
    sellSum += r.qty * r.lineSell;
  }
  const f = block.fees;
  const subtotal = block.pricing ? block.pricing.computedSell : round2(block.price - f.adjustment);
  return {
    costSum,
    sellSum,
    combined: reviewCombinedLabor(block.rows),
    freightBase: block.pricing ? block.pricing.freightBase : 0,
    freight: f.freight,
    acctsCost: f.packageBonus,
    acctsPrice: f.estimatorBonus,
    unlisted: round2(subtotal - (sellSum + f.packageBonus + f.estimatorBonus + f.freight)),
    subtotal,
    rounding: f.adjustment,
    price: block.price,
    taxBase: block.taxBond && block.taxBond.taxPct != null ? block.taxBond.base : 0,
    tax: block.taxBond ? block.taxBond.tax : 0,
    bond: block.taxBond ? block.taxBond.bond : 0,
    sell: reviewPackageSell(block),
  };
}

/** Writes the blocks onto the Review sheet (#363, #388); returns each block's Package sell cell. */
function writeBlocks(ws: Worksheet, blocks: ReviewSheetBlock[], inputs: InputsMap): string[] {
  const header = ws.addRow([...REVIEW_SHEET_HEADER, REVIEW_SHEET_FREIGHT_HEADER]);
  header.font = { bold: true };
  const width = REVIEW_SHEET_HEADER.length + 1;
  const sellCells: string[] = [];
  let n = 1;
  blocks.forEach((block, bi) => {
    if (bi > 0) {
      ws.addRow([]);
      n++;
    }
    const first = n + 1;
    const markup = inputs.markups[bi];
    const markupRef = inputs.ref(bi, "markup");
    let costSum = 0;
    let sellSum = 0;
    let labRows = 0;
    let freightBase = 0;
    let freightKnown = true;
    for (const r of block.rows) {
      n++;
      const row = ws.getRow(n);
      const extCost = r.qty * r.unitCost;
      const extSell = r.qty * r.lineSell;
      costSum += extCost;
      sellSum += extSell;
      if (r.source === "Labor") labRows += extSell;
      if (r.freight === true) freightBase += extCost;
      if (r.freight === undefined) freightKnown = false;
      // Text as strings only (never a formula); an empty one stays a blank cell.
      const put = (c: number, v: string) => {
        if (v) row.getCell(c).value = String(v);
      };
      put(1, r.manufacturer);
      put(2, partsRowItemName(r));
      put(3, r.desc);
      put(4, r.room);
      put(5, r.system);
      row.getCell(6).value = r.qty;
      // #388: Unit Cost is its Inputs rate when it is one; Unit Sell follows the system's markup when that IS its price.
      const rateRef = r.rateKey ? inputs.rateRef(r.rateKey, r.unitCost) : null;
      row.getCell(7).value = rateRef ? { formula: rateRef, result: r.unitCost } : r.unitCost;
      const isPart = r.source !== "Labor" && !isAdjustmentRow(r) && r.unitCost > 0;
      if (isPart && markup != null && followsMarkup(r, markup)) {
        row.getCell(8).value = { formula: `ROUND(${COL.unitCost}${n}*(1+${markupRef}),2)`, result: r.lineSell };
      } else {
        row.getCell(8).value = r.lineSell;
        if (isPart) row.getCell(8).fill = { type: "pattern", pattern: "solid", fgColor: { argb: AMBER } };
      }
      row.getCell(9).value = { formula: `${COL.qty}${n}*${COL.unitCost}${n}`, result: extCost };
      row.getCell(10).value = { formula: `${COL.qty}${n}*${COL.unitSell}${n}`, result: extSell };
      if (!isAdjustmentRow(r)) {
        const g = `${COL.unitCost}${n}`;
        const h = `${COL.unitSell}${n}`;
        row.getCell(11).value = { formula: `IF(${g}=0,"",(${h}-${g})/${g})`, result: r.unitCost === 0 ? "" : (r.lineSell - r.unitCost) / r.unitCost };
      }
      put(12, r.source);
      if (r.link) {
        row.getCell(13).value = { text: r.link, hyperlink: r.link };
        row.getCell(13).font = { color: { argb: "FF0563C1" }, underline: true };
      }
      put(14, partsRowNotes(r));
      if (r.freight !== undefined) row.getCell(15).value = r.freight ? "Y" : "N";
      for (const c of [7, 8, 9, 10]) row.getCell(c).numFmt = MONEY_FMT;
      row.getCell(11).numFmt = PCT_FMT;
    }
    const last = n;
    const app = reviewClosing(block);
    const range = (col: string) => `${col}${first}:${col}${last}`;
    const costRange = `SUM(${range(COL.extCost)})`;
    const sellRange = `SUM(${range(COL.extSell)})`;
    const labels = subtotalLabels(block.system);
    const ref = (key: InputKey) => inputs.ref(bi, key);
    const num = (key: InputKey) => {
      const v = inputs.value(bi, key);
      return typeof v === "number" ? v : null;
    };

    type Style = "rule" | "info" | "plain" | "total";
    /** Writes one closing row. When `app` is given and the formula would not land on it, the Estimator's figure is
     *  written instead (amber, the note naming the formula's result) — later formulas then read that figure. */
    const close = (label: string, formula: string | null, sheet: number, opts: { app?: number; note?: string; style?: Style; money?: boolean } = {}): { cell: string; value: number } => {
      n++;
      const row = ws.getRow(n);
      row.getCell(3).value = label;
      const cell = row.getCell(10);
      let value = sheet;
      let note = opts.note || "";
      if (opts.app != null && !sameCents(sheet, opts.app)) {
        value = opts.app;
        cell.value = opts.app;
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: AMBER } };
        note = `Estimator's figure; the formula gives ${reviewMoney(sheet)}${note ? " · " + note : ""}`;
      } else if (formula) {
        cell.value = { formula, result: sheetRound2(sheet) }; // cached as Excel shows it (no float residue)
      } else {
        cell.value = sheet;
      }
      if (opts.money !== false) cell.numFmt = MONEY_FMT;
      if (note) row.getCell(14).value = note;
      const style = opts.style || "plain";
      if (style === "info") {
        row.font = { italic: true, color: { argb: INFO_GREY } };
      } else {
        row.font = { bold: true };
      }
      if (style === "rule" || style === "total") for (let c = 1; c <= width; c++) row.getCell(c).border = { top: { style: "thin" } };
      return { cell: `${COL.extSell}${n}`, value };
    };

    const cost = close(labels.cost, costRange, costSum, { style: "rule" });
    close(labels.markup, `${sellRange}-${costRange}`, sellSum - costSum);
    // #383 / #388: crew hours + travel + shop & engineering at sell, for reading only — already in cost and markup.
    const combined = app.combined;
    close(labels.labor, combined.indexes.length ? combined.indexes.map((i) => `${COL.extSell}${first + i}`).join("+") : null, combined.indexes.length ? combined.sell : 0, { note: combined.note, style: "info" });

    // Freight base: the cost of the rows marked Y — the Estimator figures freight on NORMAL cost (before a project discount).
    const fbFormula = freightKnown ? `SUMIF(${range(COL.freight)},"Y",${range(COL.extCost)})` : null;
    const fb = close(labels.freightBase, fbFormula, freightKnown ? freightBase : app.freightBase, {
      app: block.pricing ? app.freightBase : undefined,
      note: freightKnown ? "Ext Cost of the rows marked Freight? Y" : "Some rows mix lines with and without freight",
      style: "info",
    });
    const freightPct = num("freight") ?? 0;
    const freight = close(labels.freight, `ROUND(${fb.cell}*${ref("freight")},2)`, sheetRound2(fb.value * freightPct), {
      app: app.freight,
      note: `${pctLabel(freightPct)} of Freight base`,
    });

    // ACCTs on cost: % of system cost, marked up at the system's own markup (sell ÷ cost).
    const pkgPct = num("acctsCost") ?? 0;
    const pkgSheet = cost.value === 0 ? 0 : sheetRound2(sheetRound2(pkgPct * cost.value) * (sellSum / cost.value));
    const pkg = close(labels.acctsCost, `IF(${cost.cell}=0,0,ROUND(ROUND(${ref("acctsCost")}*${cost.cell},2)*${sellRange}/${cost.cell},2))`, pkgSheet, {
      app: app.acctsCost,
      note: `${pctLabel(pkgPct)} of System cost, at the system's markup`,
    });
    // ACCTs on price: % of (lines + ACCTs on cost + freight); with a typed price, the share of it.
    const estPct = num("acctsPrice") ?? 0;
    const typed = num("typed");
    const estSheet = typed != null ? sheetRound2((typed * estPct) / (1 + estPct)) : sheetRound2(estPct * (sellSum + pkg.value + freight.value));
    const est = close(
      labels.acctsPrice,
      `IF(${ref("typed")}="",ROUND(${ref("acctsPrice")}*(${sellRange}+${pkg.cell}+${freight.cell}),2),ROUND(${ref("typed")}*${ref("acctsPrice")}/(1+${ref("acctsPrice")}),2))`,
      estSheet,
      { app: app.acctsPrice, note: typed != null ? `${pctLabel(estPct)} of the typed price, inside it` : `${pctLabel(estPct)} of lines + ACCTs on cost + Freight` }
    );
    const subtotalParts = [sellRange, pkg.cell, est.cell, freight.cell];
    let subtotalSheet = sellSum + pkg.value + est.value + freight.value;
    if (Math.abs(app.unlisted) >= 0.005) {
      const u = close(labels.unlisted, null, app.unlisted, { note: "In the system's price but on no row above (from the Estimator)" });
      subtotalParts.push(u.cell);
      subtotalSheet += u.value;
    }
    const subtotal = close(labels.subtotal, subtotalParts.join("+"), subtotalSheet, { note: "Lines + ACCTs + Freight", style: "info" });
    const step = num("step");
    const sub2 = sheetRound2(subtotal.value);
    const roundSheet = typed != null ? sheetRound2(typed - subtotal.value) : step != null && step > 0 && sub2 > 0 ? sheetRound2(Math.ceil(sub2 / step - 1e-9) * step - subtotal.value) : 0;
    const rounding = close(
      labels.rounding,
      `ROUND(IF(${ref("typed")}<>"",${ref("typed")}-${subtotal.cell},IF(AND(N(${ref("step")})>0,ROUND(${subtotal.cell},2)>0),CEILING(ROUND(${subtotal.cell},2),${ref("step")})-${subtotal.cell},0)),2)`,
      roundSheet,
      { app: app.rounding, note: typed != null ? "Typed system price − Subtotal" : step != null ? `Up to the next ${reviewMoney(step)}` : "Exact price: no rounding" }
    );
    const price = close(labels.price, `${subtotal.cell}+${rounding.cell}`, subtotal.value + rounding.value, { app: app.price, style: "rule" });

    // Sales tax (#384): the default base is the price less its labor share — labor rows + ACCTs on cost, plus labor's
    // pro-rata share of ACCTs on price and of the rounding (the Estimator's lineTotals split).
    const labCells = `SUMIF(${range(COL.source)},"Labor",${range(COL.extSell)})`;
    const secLab = `(${labCells}+${pkg.cell})`;
    const b = `(${sellRange}+${pkg.cell})`;
    const secLabV = labRows + pkg.value;
    const bV = sellSum + pkg.value;
    const shareSheet = secLabV + (bV > 0 ? sheetRound2((est.value * secLabV) / bV) + sheetRound2((rounding.value * secLabV) / bV) : block.pricing?.laborSystem ? est.value + rounding.value : 0);
    const share = close(labels.laborShare, `${secLab}+IF(${b}>0,ROUND(${est.cell}*${secLab}/${b},2)+ROUND(${rounding.cell}*${secLab}/${b},2),0)`, shareSheet, {
      note: "Labor rows + ACCTs on cost, plus labor's share of ACCTs on price and of Rounding",
      style: "info",
    });
    const taxPct = num("tax");
    const covers = inputs.value(bi, "covers");
    const baseSheet = taxPct == null || covers === COVERS_TEXT.none ? 0 : covers === COVERS_TEXT.all ? sheetRound2(price.value) : Math.max(0, sheetRound2(price.value - share.value));
    const base = close(
      labels.taxBase,
      `IF(${ref("tax")}="",0,IF(${ref("covers")}="${COVERS_TEXT.none}",0,IF(${ref("covers")}="${COVERS_TEXT.all}",ROUND(${price.cell},2),MAX(0,ROUND(${price.cell}-${share.cell},2)))))`,
      baseSheet,
      { app: block.taxBond ? app.taxBase : undefined, note: `Tax covers: ${covers}`, style: "info" }
    );
    const tax = close(labels.tax, `IF(${ref("tax")}="",0,ROUND(${base.cell}*${ref("tax")},2))`, taxPct == null ? 0 : sheetRound2(base.value * taxPct), {
      app: app.tax,
      note: taxPct == null ? "No sales tax on this system" : `${pctLabel(taxPct, 3)} of Tax base`,
    });
    const bondPct = num("bond");
    const bond = close(labels.bond, `IF(${ref("bond")}="",0,ROUND((${price.cell}+${tax.cell})*${ref("bond")},2))`, bondPct == null ? 0 : sheetRound2((price.value + tax.value) * bondPct), {
      app: app.bond,
      note: bondPct == null ? "No bond on this system" : `${pctLabel(bondPct, 3)} of System price + Sales tax`,
    });
    const sell = close(labels.sell, `${price.cell}+${tax.cell}+${bond.cell}`, price.value + tax.value + bond.value, { app: app.sell, style: "total" });
    sellCells.push(sell.cell);
    const appCell = close(labels.app, null, app.sell, { note: "As the Estimator priced it at export", style: "info" });
    const diff = close(labels.diff, `ROUND(${sell.cell}-${appCell.cell},2)`, sheetRound2(sell.value - appCell.value), { note: "$0.00 until an input is changed", style: "info" });
    flagDifference(ws, diff.cell);
  });
  return sellCells;
}

/** Shades a Difference cell green at $0.00 and amber otherwise — live, so it follows edits on Inputs. */
function flagDifference(ws: Worksheet, cell: string) {
  ws.addConditionalFormatting({
    ref: cell,
    rules: [
      { type: "expression", priority: 1, formulae: [`ABS(${cell})<0.005`], style: { fill: { type: "pattern", pattern: "solid", bgColor: { argb: "FFD9F2DE" } } } },
      { type: "expression", priority: 2, formulae: [`ABS(${cell})>=0.005`], style: { fill: { type: "pattern", pattern: "solid", bgColor: { argb: AMBER } } } },
    ],
  });
}

function pctLabel(fraction: number, dp = 2): string {
  return `${String(Math.round(fraction * 100 * 10 ** dp) / 10 ** dp)}%`;
}

/** #388: the Grand total under the last system — each Package sell by reference, their sum, the Estimator's. */
function writeGrandTotal(ws: Worksheet, blocks: ReviewSheetBlock[], sellCells: string[]): void {
  if (!blocks.length) return;
  let n = ws.rowCount + 2;
  const put = (label: string, value: ExcelValue, opts: { bold?: boolean; rule?: boolean; note?: string; info?: boolean } = {}) => {
    const row = ws.getRow(n);
    row.getCell(3).value = label;
    const cell = row.getCell(10);
    cell.value = value;
    cell.numFmt = MONEY_FMT;
    if (opts.note) row.getCell(14).value = opts.note;
    row.font = opts.info ? { italic: true, color: { argb: INFO_GREY } } : { bold: !!opts.bold };
    if (opts.rule) for (let c = 1; c <= REVIEW_SHEET_HEADER.length + 1; c++) row.getCell(c).border = { top: { style: "thin" } };
    n++;
    return `J${n - 1}`;
  };
  const apps = blocks.map((b) => reviewPackageSell(b));
  const first = n;
  blocks.forEach((b, i) => put(subtotalLabels(b.system).sell, { formula: sellCells[i], result: apps[i] }));
  const totalApp = round2(apps.reduce((a, x) => a + x, 0));
  const total = put("Grand total", { formula: `SUM(J${first}:J${n - 1})`, result: totalApp }, { bold: true, rule: true, note: "Every system above; alternates are priced separately and not included" });
  const appTotal = put("Estimator's grand total", totalApp, { info: true });
  const diff = put("Difference (sheet − Estimator)", { formula: `ROUND(${total}-${appTotal},2)`, result: 0 }, { info: true });
  flagDifference(ws, diff);
}

/** The Review spreadsheet's bytes (#363, #388) — two sheets, "Review" then "Inputs". */
export async function buildReviewWorkbook(blocks: ReviewSheetBlock[]): Promise<Uint8Array<ArrayBuffer>> {
  const mod = await import("exceljs");
  // exceljs is CommonJS: the namespace's default is the library; fall back to the namespace if a bundler flattens it.
  const ExcelJS = mod.default ?? mod;
  const wb = new ExcelJS.Workbook();
  wb.creator = "Quartzite";
  const review = wb.addWorksheet("Review");
  const inputs = writeInputs(wb.addWorksheet("Inputs"), blocks);
  const sellCells = writeBlocks(review, blocks, inputs);
  writeGrandTotal(review, blocks, sellCells);
  review.views = [{ state: "frozen", ySplit: 1 }];
  review.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: REVIEW_SHEET_HEADER.length + 1 } };
  WIDTHS.forEach((w, i) => {
    review.getColumn(i + 1).width = w;
  });
  // Excel recalculates every formula on open, so an edited Inputs value is never shown against a stale cache.
  wb.calcProperties = { fullCalcOnLoad: true };
  // A Node Buffer in scripts, an ArrayBuffer-backed buffer in the browser — copied into a plain array either way.
  const buf: ArrayLike<number> | ArrayBuffer = await wb.xlsx.writeBuffer();
  return buf instanceof ArrayBuffer ? new Uint8Array(buf) : new Uint8Array(buf);
}

/** Builds the Review spreadsheet and downloads it as `<stem>-review-spreadsheet.xlsx` (#363). */
export async function downloadReviewSheet(stem: string, blocks: ReviewSheetBlock[]): Promise<void> {
  const bytes = await buildReviewWorkbook(blocks);
  const blob = new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${stem}-review-spreadsheet.xlsx`;
  a.click();
  // Revoked a beat later so a slow browser has started the download first.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
