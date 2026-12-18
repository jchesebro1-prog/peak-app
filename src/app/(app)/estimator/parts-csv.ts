import { lineModel, partModel } from "@/lib/catalog-rename/sku";
import { computeLabor, computeMob, hasSellOverride, isSystemLine, lineExtSellOf, systemComputedSell, systemFreight, systemFreightBase, systemItemsRev, systemSellAdjustment, systemSellTotal, systemTaxBond, validSellOverride, type RateFn, type SystemTaxBond, type TaxBondGroup } from "./pricing";
import { cleanTaxScope, pctText, type TaxScope } from "@/lib/estimate-tax-bond/rules";
import { DISC_LABEL } from "./estimator-data";
import { laborGroupRecord } from "./labor-group";
import type { SpecItem, SpecSection, VendorQuote } from "./types";
import { isBonusItem, isEstimatorBonusItem, isPackageBonusItem, lineBonusPct } from "@/lib/estimate-bonus/flags";
import { isPlaceholderSku } from "@/lib/quote-line-ids";
import { normalCostOf, type ProjectDiscounts } from "@/lib/project-discounts/rules";

/** The Estimator's "Parts list (CSV)" export for the project manager (#262) —
 *  every orderable part in the estimate's material systems, assemblies
 *  exploded into their components, vendor quotes into their lines, identical
 *  parts consolidated per room + system. Σ qty × Unit Cost equals the
 *  estimate's material cost; per system, Σ qty × Unit Sell equals the
 *  system's price including freight (typed, or rounded up to $25; exact for
 *  a legacy system) less any labor lines' share (#276, #279) — freight has
 *  no row of its own but is carried in the parts' sell.
 *  v2 (2026-10-20 spec): every row also says where its price came from and
 *  carries its line markup (before freight) beside the effective markup.
 *  #363: the menu now downloads the Review spreadsheet (review-sheet-xlsx.ts)
 *  built from `reviewSheetModel` below — the same rows, plus each row's Link
 *  and its section id, grouped per system with that system's fees. The CSV
 *  helpers (`partsListCsvRows`, `PARTS_CSV_HEADER`) stay for the row tests.
 *  #374: the Review spreadsheet also lists each system's labor (`reviewLaborRows`,
 *  added only by `reviewSheetModel`) so a system's rows + fees tie out to its
 *  price (#377: its Package sell row); the parts list and CSV above never carry labor.
 *  Pure: no React, no server imports. */

/** Catalog facts for one SKU, keyed by the trimmed SKU (#262). */
export type PartInfo = { mfr?: string; manufacturerPartNumber?: string; manufacturerModelNumber?: string; desc?: string };

/** One consolidated row of the parts list (#262). `unitCost`/`unitSell`/
 *  `lineSell` stay unrounded; `sku` and `unit` are kept for merging + the
 *  unit note, never printed as their own columns. `lineSell` is the unit
 *  sell before the system's freight / rounding / typed-sell factor; `source`
 *  is the Price source label (v2). `link` is the line's own product page
 *  (http/https only, else "") and `sectionId` the system it came from (#363). */
export type PartsListRow = {
  manufacturer: string;
  modelNumber: string;
  room: string;
  system: string;
  sku: string;
  desc: string;
  qty: number;
  unit: string;
  unitCost: number;
  unitSell: number;
  lineSell: number;
  source: string;
  partOf: string[];
  notes: string[];
  link: string;
  sectionId: string;
  /** #388: the install labor rate SKU this row's Unit Cost IS (qty × that rate is exactly the row's cost), so the
   *  Review spreadsheet can point Unit Cost at the rate on its Inputs tab. Absent = Unit Cost is the estimate's own. */
  rateKey?: string;
  /** #388: which labor bucket a Labor row is (Combined labor reads it). Absent on parts rows. */
  laborKind?: ReviewLaborKind;
  /** #388: true when every line behind the row carries freight, false when none does; absent when mixed. */
  freight?: boolean;
};

/** #388: a Labor row's bucket — crew hours, travel (mileage / hotel / per diem), shop & engineering, lift rental,
 *  project allowance, legacy performance bonus. */
export type ReviewLaborKind = "hours" | "travel" | "shop" | "lift" | "misc" | "bonus";

export const PARTS_CSV_HEADER: string[] = [
  "Manufacturer",
  "Item name",
  "Description",
  "Room",
  "System",
  "Qty",
  "Unit Cost",
  "Unit Sell",
  "Line markup",
  "Effective markup",
  "Price source",
  "Notes",
];

/** Price source of a cost-adjustment row (v2) — it carries no markups. */
const ADJUSTMENT = "Adjustment";

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Longest link the Review spreadsheet writes (#363) — Excel refuses a file
 *  whose hyperlink runs past 2,079 characters, so a longer one is dropped. */
const LINK_MAX = 2000;

/** A line's link as the Review spreadsheet may print it (#363): trimmed, an
 *  absolute http(s) URL only — anything else (javascript:, mailto:, a bare
 *  path, junk) is "". */
export function reviewLink(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const s = raw.trim();
  if (!s || s.length > LINK_MAX || !/^https?:\/\//i.test(s)) return "";
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:" ? s : "";
  } catch {
    return "";
  }
}

function infoOf(info: Record<string, PartInfo>, sku: string): PartInfo | undefined {
  return sku && Object.prototype.hasOwnProperty.call(info, sku) ? info[sku] : undefined;
}

/** Model rule (#262, #304): partModel for a known catalog part (model > P/N >
 *  the SKU's tail after `Brand:` > the SKU); "" for an unknown SKU. */
function modelFromInfo(info: Record<string, PartInfo>, sku: string): string {
  const p = infoOf(info, sku);
  if (!p) return "";
  return partModel({ sku, manufacturerModelNumber: p.manufacturerModelNumber, manufacturerPartNumber: p.manufacturerPartNumber });
}

/** Unit sell of one estimate line (#262) — a typed extended sell wins over the unit price. */
function lineSellOf(item: SpecItem): number {
  return typeof item.extSellOverride === "number" && Number.isFinite(item.extSellOverride)
    ? item.extSellOverride / item.qty
    : item.price;
}

/** Price source of a plain line — not a vendor quote, not exploded (v2 spec
 *  rules 4–9, first match wins). */
function plainSource(item: SpecItem, inCatalog: boolean): string {
  if (item.por) return "Price on request";
  if (item.allowance) return "Allowance";
  if (item.curtain) return "Curtain calculator";
  if (item.custom) return "Custom";
  if (!inCatalog) return "Not in catalog";
  const edited = item.sellOverride === true
    || (typeof item.extSellOverride === "number" && Number.isFinite(item.extSellOverride));
  // #366: a project discount is named (its own merge key too), keeping "sell edited" when that applies.
  if (typeof item.projectDiscountPct === "number") return projectSource(item.projectDiscountPct) + (edited ? " · sell edited" : "");
  return edited ? "Catalog — sell edited" : "Catalog";
}

/** #366: the Price source of a catalog line / part carrying a project discount. */
function projectSource(pct: number): string {
  return `Catalog — project discount ${pct}%`;
}

/** #366: the "Project pricing: <note>" Notes entry for a discounted SKU ([] when no note, or no discount). */
function projectNotes(discounts: ProjectDiscounts, sku: string, pct: number | undefined): string[] {
  if (typeof pct !== "number" || !sku || !Object.prototype.hasOwnProperty.call(discounts, sku)) return [];
  const note = (discounts[sku]?.note || "").trim();
  return note ? [`Project pricing: ${note}`] : [];
}

/** The trimmed SKU, or "" for a placeholder (CUSTOM, AI, CURTAIN, CRT-n) —
 *  those count as no SKU: never printed, never looked up, never a merge key. */
function realSku(raw: string | undefined): string {
  const sku = (raw || "").trim();
  return isPlaceholderSku(sku) ? "" : sku;
}

/** Every emitted entry, in order, before consolidation (#262). */
function expand(
  sections: SpecSection[],
  vendorQuotes: VendorQuote[],
  info: Record<string, PartInfo>,
  defaultRoom = "",
  /** #366: the estimate's project discounts — only their notes are read (the % is stamped on the lines). */
  discounts: ProjectDiscounts = {}
): PartsListRow[] {
  const out: PartsListRow[] = [];
  for (const section of sections) {
    if (section.kind === "labor") continue;
    // Phase 2b: an Alternate group's systems are out of the base bid, like option lines
    if (section.alternate) continue;
    const room = section.room?.trim() || defaultRoom.trim();
    const system = section.name;
    const sectionId = section.id;
    // #279: every part's sell scales by the system's price (freight included) ÷ its lines' sell.
    // The bonus lines are internal and never listed; leaving their sell out of
    // `rev` makes k spread it pro rata over the other lines, the same way k
    // carries freight and a typed sell — so per system the listed parts still
    // total the system's price less the labor lines' share (header above).
    const rev = systemItemsRev(section) - section.items.filter((x) => isBonusItem(x)).reduce((a, x) => a + lineExtSellOf(x), 0);
    const k0 = rev > 0 ? Math.max(0, systemSellTotal(section)) / rev : 1;
    const k = Number.isFinite(k0) ? k0 : 1;
    const start = out.length;
    for (const item of section.items) {
      if (item.labor || item.laborOverhead || item.laborTravel || item.option || isBonusItem(item)) continue;
      if (!Number.isFinite(item.qty) || item.qty <= 0) continue;
      const lineSell = lineSellOf(item);
      const note = item.internalNote?.trim() || "";
      const notes = note ? [note] : [];

      const vq = item.vendorQuoteId ? vendorQuotes.find((v) => v.id === item.vendorQuoteId) : undefined;
      // A found vendor quote names the line even when it has no lines (a typed total).
      const vqLabel = vq ? `${vq.vendor}${vq.quoteNumber ? " #" + vq.quoteNumber : ""}` : "";
      const vqName = `Vendor quote ${vqLabel}`;
      const vqSource = `Vendor quote — ${vqLabel}`;
      // #363: a row links the line's own page — for a vendor quote, else the vendor quote's.
      const link = reviewLink(item.link) || (vq ? reviewLink(vq.link) : "");
      if (vq && vq.lines.length > 0) {
        let linesTotal = 0;
        for (const line of vq.lines) if (line.qty > 0) linesTotal += line.amount;
        for (const line of vq.lines) {
          if (!(line.qty > 0)) continue;
          const sell = linesTotal > 0 ? (lineSell * line.amount / linesTotal) / line.qty : 0;
          out.push({
            manufacturer: "",
            modelNumber: line.manufacturerPartNumber?.trim() || "",
            room,
            system,
            sku: "",
            desc: line.description,
            qty: line.qty * item.qty,
            unit: line.unit || "ea",
            unitCost: line.amount / line.qty,
            unitSell: sell,
            lineSell: sell,
            source: vqSource,
            partOf: [vqName],
            notes: [...notes],
            link,
            sectionId,
            freight: !item.noFreight,
          });
        }
        // A typed vendor total (totalSource "manual") can differ from its
        // lines; the difference rides as its own row so the file still
        // totals to the estimate's cost.
        if (Math.abs(item.cost - linesTotal) > 0.005) {
          out.push({
            manufacturer: "",
            modelNumber: "",
            room,
            system,
            sku: "",
            desc: `Cost adjustment — ${vqName} (quote total differs from its lines)`,
            qty: item.qty,
            unit: "ea",
            unitCost: item.cost - linesTotal,
            unitSell: 0,
            lineSell: 0,
            source: ADJUSTMENT,
            partOf: [vqName],
            notes: [],
            link,
            sectionId,
            freight: !item.noFreight,
          });
        }
        continue;
      }

      if (item.components && item.components.length > 0) {
        const assemblyName = item.desc.split(" — ")[0].trim();
        const included = item.components.filter((comp) => comp.qty > 0);
        const partsCost = included.reduce((a, comp) => a + comp.cost * comp.qty, 0);
        const partsList = included.reduce((a, comp) => a + comp.price * comp.qty, 0);
        // #366: sell is shared out by NORMAL cost — a project discount lowers a part's cost, never its share of sell.
        const partsNormal = included.reduce((a, comp) => a + normalCostOf(comp) * comp.qty, 0);
        // Sell is allocated so the parts carry the line's markup and sum to
        // the line: by cost share, else by list-price share, else nothing.
        const sellOf = (comp: { cost: number; price: number; catalogCost?: number }) =>
          partsNormal > 0 ? normalCostOf(comp) * lineSell / partsNormal
            : partsList > 0 ? comp.price * lineSell / partsList
            : 0;
        for (const comp of included) {
          const sku = realSku(comp.sku);
          const p = infoOf(info, sku);
          const sell = sellOf(comp);
          out.push({
            manufacturer: p?.mfr?.trim() || "",
            modelNumber: modelFromInfo(info, sku),
            room,
            system,
            sku,
            desc: p?.desc || comp.label,
            qty: comp.qty * item.qty,
            unit: comp.unit || "ea",
            unitCost: comp.cost,
            unitSell: sell,
            lineSell: sell,
            source: typeof comp.projectDiscountPct === "number" ? projectSource(comp.projectDiscountPct) : "Catalog",
            partOf: [assemblyName],
            notes: [...notes, ...projectNotes(discounts, sku, comp.projectDiscountPct)],
            // #363: components are catalog parts — the assembly line's link isn't theirs.
            link: "",
            sectionId,
            freight: !item.noFreight,
          });
        }
        if (Math.abs(item.cost - partsCost) > 0.005) {
          out.push({
            manufacturer: "",
            modelNumber: "",
            room,
            system,
            sku: "",
            desc: `Cost adjustment — ${assemblyName} (line cost differs from its parts)`,
            qty: item.qty,
            unit: "ea",
            unitCost: item.cost - partsCost,
            unitSell: 0,
            lineSell: 0,
            source: ADJUSTMENT,
            partOf: [assemblyName],
            notes: [],
            link: "",
            sectionId,
            freight: !item.noFreight,
          });
        }
        continue;
      }

      const sku = realSku(item.sku);
      const p = infoOf(info, sku);
      out.push({
        manufacturer: item.manufacturer?.trim() || p?.mfr?.trim() || "",
        modelNumber: lineModel(item, p ? { sku, manufacturerModelNumber: p.manufacturerModelNumber, manufacturerPartNumber: p.manufacturerPartNumber } : undefined),
        room,
        system,
        sku,
        desc: item.desc,
        qty: item.qty,
        unit: item.unit || "ea",
        unitCost: item.cost,
        unitSell: lineSell,
        lineSell,
        source: vq ? vqSource : plainSource(item, !!p),
        partOf: [],
        notes: vq ? notes : [...notes, ...projectNotes(discounts, sku, item.projectDiscountPct)],
        link,
        sectionId,
        freight: !item.noFreight,
      });
    }
    // k scales the exported Unit Sell only; lineSell keeps the line as priced.
    if (k !== 1) for (let i = start; i < out.length; i++) out[i].unitSell *= k;
  }
  return out;
}

/** The SKUs the parts list needs catalog facts for (#262) — plain items and
 *  included assembly components, unique, first-seen order. It sees no vendor
 *  quotes, so a vendor-quote line's own SKU is kept (a harmless extra lookup
 *  that covers the fall-through case). */
export function partsListSkus(sections: SpecSection[]): string[] {
  const seen = new Set<string>();
  for (const e of expand(sections, [], {})) if (e.sku) seen.add(e.sku);
  return [...seen];
}

/** The consolidated parts list (#262) — identical parts within one room +
 *  system merged, first-appearance order. v2: the price source is part of
 *  the key, so a catalog part and the same part typed in as custom stay
 *  apart. Merged rows share system, unit cost and unit sell, so their
 *  lineSell agrees; the first row's is kept. #363: the section id and the
 *  link are in the key too — two systems that share a name never merge, nor
 *  do two lines that link different pages. */
export function partsListRows(
  sections: SpecSection[],
  vendorQuotes: VendorQuote[],
  info: Record<string, PartInfo>,
  defaultRoom = "",
  /** #366: the estimate's project discounts (their notes go in Notes). */
  discounts: ProjectDiscounts = {}
): PartsListRow[] {
  const rows = new Map<string, PartsListRow>();
  for (const e of expand(sections, vendorQuotes, info, defaultRoom, discounts)) {
    const key = e.sku || e.modelNumber
      ? `p|${e.sectionId}|${e.room}|${e.system}|${e.manufacturer}|${e.modelNumber}|${e.sku}|${e.unit}|${round2(e.unitCost)}|${round2(e.unitSell)}|${e.source}|${e.link}`
      : `d|${e.sectionId}|${e.room}|${e.system}|${e.desc}|${e.unit}|${round2(e.unitCost)}|${round2(e.unitSell)}|${e.source}|${e.link}`;
    const row = rows.get(key);
    if (row) {
      row.qty += e.qty;
      // #388: rows merged from lines that disagree on freight have no single answer.
      if (row.freight !== e.freight) delete row.freight;
      for (const x of e.partOf) if (!row.partOf.includes(x)) row.partOf.push(x);
      for (const x of e.notes) if (!row.notes.includes(x)) row.notes.push(x);
    } else {
      rows.set(key, { ...e, partOf: [...new Set(e.partOf)], notes: [...new Set(e.notes)] });
    }
  }
  return [...rows.values()];
}

/** A markup as a one-decimal percent — "" when the cost is zero or not finite; negative when below cost; never "-0.0%". */
function markupPct(sell: number, cost: number): string {
  if (!Number.isFinite(sell) || !Number.isFinite(cost) || Math.abs(cost) < 1e-9) return "";
  const v = Math.round(((sell - cost) / cost) * 1000) / 10;
  return (v === 0 ? 0 : v).toFixed(1) + "%";
}

/** CSV body rows under PARTS_CSV_HEADER (#262, v2); [] when empty. Item name
 *  is the model number, else the SKU. Notes carries "Part of: …", a "per
 *  <unit>" for anything not sold each, then internal notes. Cost-adjustment
 *  rows print no markups. */
export function partsListCsvRows(rows: PartsListRow[]): (string | number)[][] {
  return rows.map((r) => {
    const adjustment = isAdjustmentRow(r);
    return [
      r.manufacturer,
      partsRowItemName(r),
      r.desc,
      r.room,
      r.system,
      r.qty,
      r.unitCost.toFixed(2),
      r.unitSell.toFixed(2),
      adjustment ? "" : markupPct(r.lineSell, r.unitCost),
      adjustment ? "" : markupPct(r.unitSell, r.unitCost),
      r.source,
      partsRowNotes(r),
    ];
  });
}

/** A row's Item name (#262 v2, #363): the model number, else the SKU, else "". */
export function partsRowItemName(r: PartsListRow): string {
  return r.modelNumber || r.sku;
}

/** A row's Notes cell (#262 v2, #363): "Part of: …", a "per <unit>" for
 *  anything not sold each, then internal notes, joined by "; ". */
export function partsRowNotes(r: PartsListRow): string {
  const notes: string[] = [];
  if (r.partOf.length > 0) notes.push("Part of: " + r.partOf.join(", "));
  if (r.unit !== "ea") notes.push("per " + r.unit);
  notes.push(...r.notes);
  return notes.join("; ");
}

/** A cost-adjustment row — it carries cost only, so it prints no markups (v2, #363). */
export function isAdjustmentRow(r: PartsListRow): boolean {
  return r.source === ADJUSTMENT;
}

/* ---------------- #363 Review spreadsheet ---------------- */

/** The money a system's price carries beyond its listed parts' own sell (#363). */
export type SystemFees = {
  freight: number;
  packageBonus: number;
  estimatorBonus: number;
  /** ACCTs (#377, Jeff 2026-11-06): the package bonus + the estimator bonus, as one amount. */
  accts: number;
  /** The $25 round-up, or what a typed system price adds (negative when it is below the computed price). */
  adjustment: number;
  /** True when `adjustment` comes from a typed system price, not the round-up. */
  typedPrice: boolean;
  /** All four, to the cent. */
  total: number;
};

/** What a system's price carries beyond its rows (#363, Jeff 2026-10-22):
 *  freight + the 5% package bonus + the 2% estimator bonus + the round-up /
 *  typed-price adjustment. With the listed rows' own sell (lineSell — parts and,
 *  since #374, labor) they make the system's price, to the cent. #377: the sheet
 *  prints them as ACCTs and Freight rows, and the adjustment in Package sell's
 *  Notes; there is no System fees row any more. */
export function systemFees(section: SpecSection): SystemFees {
  const bonus = (pick: (x: SpecItem) => boolean) =>
    round2(section.items.filter((x) => pick(x) && isSystemLine(x)).reduce((a, x) => a + lineExtSellOf(x), 0));
  const freight = systemFreight(section);
  const packageBonus = bonus(isPackageBonusItem);
  const estimatorBonus = bonus(isEstimatorBonusItem);
  const adjustment = systemSellAdjustment(section);
  return {
    freight,
    packageBonus,
    estimatorBonus,
    accts: round2(packageBonus + estimatorBonus),
    adjustment,
    typedPrice: hasSellOverride(section),
    total: round2(freight + packageBonus + estimatorBonus + adjustment),
  };
}

/** "$1,234.50" / "-$12.00" — money as the Review spreadsheet prints it (#363, #374). */
export function reviewMoney(n: number): string {
  const v = Math.round(n * 100) / 100;
  const s = Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (v < 0 ? "-$" : "$") + s;
}

const HOUR_UNITS = new Set(["hr", "hrs", "hour", "hours", "mh", "manhour", "manhours", "man-hour", "man-hours"]);
const LABOR_SOURCE = "Labor";
const LABOR_HOURS_DESC = "Labor (man-hours)";
const LABOR_TRAVEL_DESC = "Travel";
const SHOP_DESC = "Shop & engineering";

/** #388: the Labor rows Combined labor adds — crew hours, travel and shop & engineering (D6 in
 *  docs/review-sheet-v2-brainstorm.md: Jeff 2026-12-17, so the row ties out). Rows without a `laborKind` (built
 *  by hand) are read by their description. */
function combinedKind(r: PartsListRow): "hours" | "travel" | "shop" | null {
  if (r.source !== LABOR_SOURCE) return null;
  const k = r.laborKind;
  if (k === "hours" || k === "travel" || k === "shop") return k;
  if (k) return null;
  if (r.desc === LABOR_HOURS_DESC) return "hours";
  if (r.desc === LABOR_TRAVEL_DESC) return "travel";
  if (r.desc === SHOP_DESC) return "shop";
  return null;
}

/** #383 (Jeff 2026-12-10), #388: the Review spreadsheet's Combined labor row — a block's crew hours, travel and
 *  (#388) shop & engineering rows, at sell. Information only: those rows are already inside System cost and System
 *  markup, so the row is never added into Package sell. `indexes` are the rows' positions in `rows` (the sheet sums
 *  those cells). */
export function reviewCombinedLabor(rows: PartsListRow[]): { indexes: number[]; cost: number; sell: number; note: string } {
  const indexes: number[] = [];
  let cost = 0;
  let sell = 0;
  const split: string[] = [];
  for (const [kind, label] of [["hours", "Labor"], ["travel", "Travel"], ["shop", SHOP_DESC]] as const) {
    let part = 0;
    let found = false;
    rows.forEach((r, i) => {
      if (combinedKind(r) !== kind) return;
      found = true;
      indexes.push(i);
      cost += r.qty * r.unitCost;
      part += r.qty * r.lineSell;
    });
    sell += part;
    if (found) split.push(`${label} ${reviewMoney(part)}`);
  }
  indexes.sort((a, b) => a - b);
  cost = round2(cost);
  sell = round2(sell);
  const note = indexes.length ? [`Cost ${reviewMoney(cost)}`, ...split, "Included above, not added again"].join(" · ") : "";
  return { indexes, cost, sell, note };
}

/** A section's labor lines for the Review spreadsheet (#374): what `expand` skips as labor, minus
 *  options, bonus lines and bad quantities. */
function reviewLaborItems(section: SpecSection): SpecItem[] {
  if (section.alternate) return [];
  return section.items.filter((item) => {
    const isLabor = !!(item.labor || item.laborOverhead || item.laborTravel || section.kind === "labor");
    if (!isLabor || item.option || isBonusItem(item)) return false;
    return Number.isFinite(item.qty) && item.qty > 0;
  });
}

/** #388: one costed piece of a labor line — `qty` units at the install labor rate `key`. */
type RatedPart = { key: string | undefined; label: string; unit: string; qty: number; rate: number };

/** The stored draft and mobilization a grouped labor line was built from (#269), or null. */
function mobOf(section: SpecSection, item: SpecItem) {
  const key = item.laborMobKey || "";
  const at = key.lastIndexOf(":");
  const rec = at > 0 && /^\d+$/.test(key.slice(at + 1)) ? laborGroupRecord(section, key.slice(0, at)) : null;
  const mob = rec ? rec.draft.mobs[Number(key.slice(at + 1))] : undefined;
  return rec && mob ? { draft: rec.draft, mob } : null;
}

const discLabelOf = (disc: string) => DISC_LABEL[disc] || (disc === "VID" ? "Video" : disc);

/** #388: the parts a line's cost is made of, kept only when Σ qty × rate is the line's unit cost to the cent — so a
 *  rate changed in Estimating Rules since the line was priced never shows hours × a rate the line wasn't priced at. */
function exactParts(item: SpecItem, parts: RatedPart[]): RatedPart[] | null {
  const live = parts.filter((p) => p.qty > 0);
  if (!live.length) return null;
  const cost = live.reduce((a, p) => a + p.qty * p.rate, 0);
  if (!Number.isFinite(cost) || Math.abs(round2(cost) - item.cost) >= 0.005 || item.cost <= 0) return null;
  return live.map((p) => ({ ...p, qty: p.qty * item.qty }));
}

/** #388: a mobilization's crew line as supervisor / installer / overtime hours, each at its discipline's rate. */
function crewParts(section: SpecSection, item: SpecItem, rate: RateFn): RatedPart[] | null {
  const src = mobOf(section, item);
  if (!src) return null;
  const disc = src.draft.discipline || "RIG";
  const c = computeMob(src.mob, disc, rate);
  const d = discLabelOf(disc);
  return exactParts(item, [
    { key: `${disc}-SUP`, label: `Supervisor hours — ${d}`, unit: "hr", qty: c.supHrs, rate: rate(`${disc}-SUP`) },
    { key: `${disc}-LBR`, label: `Installer hours — ${d}`, unit: "hr", qty: Math.max(0, c.reg - c.supHrs), rate: rate(`${disc}-LBR`) },
    { key: `${disc}-OT`, label: `Overtime hours — ${d}`, unit: "hr", qty: c.otHrs, rate: rate(`${disc}-OT`) },
  ]);
}

/** #388: a mobilization's travel or lift line as its quantity (miles, person-nights, person-days, rentals) at its rate. */
function travelParts(section: SpecSection, item: SpecItem, rate: RateFn): RatedPart[] | null {
  const src = mobOf(section, item);
  if (!src) return null;
  const c = computeMob(src.mob, src.draft.discipline || "RIG", rate);
  switch (item.laborTravel) {
    case "mileage":
      return exactParts(item, [{ key: "TVL-MIL", label: "Mileage", unit: "mi", qty: c.milesRT * c.vehicles * (c.travel ? 1 : c.days), rate: c.mileRate }]);
    case "hotel":
      // #392: per person per night; a hotel line priced before #392 (a room per 2 crew) still splits as room-nights.
      return (
        exactParts(item, [{ key: "TVL-HTL", label: "Hotel", unit: "person-night", qty: c.days * c.people, rate: c.hotelRate }]) ??
        exactParts(item, [{ key: "TVL-HTL", label: "Hotel", unit: "room-night", qty: c.days * c.vehicles, rate: c.hotelRate }])
      );
    case "perdiem":
      return exactParts(item, [{ key: "TVL-FOD", label: "Per diem", unit: "person-day", qty: c.people * c.days, rate: c.foodRate }]);
    case "lift":
      // A lift typed at its own rate on the mobilization isn't the Estimating Rules rate: no Inputs key.
      return exactParts(item, [{ key: c.liftRate === rate("EQP-LIFT") ? "EQP-LIFT" : undefined, label: "Lift rental", unit: "rental", qty: c.lifts, rate: c.liftRate }]);
    default:
      return null;
  }
}

/** #388: a group's shop & engineering line as PM, in-house shop and drafting hours. */
function shopParts(section: SpecSection, item: SpecItem, rate: RateFn): RatedPart[] | null {
  const rec = laborGroupRecord(section, item.laborGroup);
  if (!rec) return null;
  const c = computeLabor(rec.draft, rate);
  return exactParts(item, [
    { key: "SHP-PM", label: "Project management hours", unit: "hr", qty: c.pmHrs, rate: rate("SHP-PM") },
    { key: "SHP-IN", label: "In-house shop hours", unit: "hr", qty: c.shopHrs, rate: rate("SHP-IN") },
    { key: "DRF-SUB", label: "Drafting hours", unit: "hr", qty: c.drfHrs, rate: rate("DRF-SUB") },
  ]);
}

/** #374: a system's labor as Review-spreadsheet rows — man-hours, Travel, Shop & engineering, Lift rental,
 *  Project allowance, Performance bonus (legacy), each only when it carries at least half a cent.
 *  Together with the parts rows and `systemFees` they make the system's price. Pure.
 *  #388: given the Estimating Rules rates (`rate`), a grouped line whose cost those rates reproduce to the cent is
 *  split into what it is made of — supervisor, installer and overtime hours per discipline; mileage, hotel and per
 *  diem; lift rentals; PM, in-house and drafting hours — each row qty × its rate (`rateKey`), its sell the line's
 *  sell shared by cost. Anything else (no draft, a rate changed since, no `rate`) stays in the #374 rows. */
export function reviewLaborRows(section: SpecSection, defaultRoom = "", rate?: RateFn): PartsListRow[] {
  const items = reviewLaborItems(section);
  if (items.length === 0) return [];
  const room = section.room?.trim() || defaultRoom.trim();
  const freightOf = (list: SpecItem[]): boolean | undefined =>
    list.every((x) => !x.noFreight) ? true : list.every((x) => x.noFreight) ? false : undefined;
  const base = (desc: string, kind: ReviewLaborKind, list: SpecItem[]): Omit<PartsListRow, "qty" | "unit" | "unitCost" | "unitSell" | "lineSell" | "notes"> => {
    const freight = freightOf(list);
    return {
      manufacturer: "",
      modelNumber: "",
      room,
      system: section.name,
      sku: "",
      desc,
      source: LABOR_SOURCE,
      partOf: [],
      link: "",
      sectionId: section.id,
      laborKind: kind,
      ...(freight === undefined ? {} : { freight }),
    };
  };
  const skuIs = (item: SpecItem, re: RegExp) => re.test(item.sku || "");
  const bucketOf = (item: SpecItem): ReviewLaborKind => {
    if (item.laborTravel === "lift") return "lift";
    if (item.laborTravel) return "travel";
    if (item.laborOverhead === "shop" || skuIs(item, /^LAB-SHOP-/)) return "shop";
    if (item.laborOverhead === "misc" || skuIs(item, /^LAB-MISC-/)) return "misc";
    if (item.laborOverhead === "bonus" || skuIs(item, /^LAB-BONUS-/)) return "bonus";
    return "hours";
  };
  const groups: Record<ReviewLaborKind, SpecItem[]> = { hours: [], travel: [], shop: [], lift: [], misc: [], bonus: [] };
  for (const item of items) groups[bucketOf(item)].push(item);
  const costOf = (list: SpecItem[]) => list.reduce((a, x) => a + x.qty * x.cost, 0);
  const sellOf = (list: SpecItem[]) => list.reduce((a, x) => a + lineExtSellOf(x), 0);
  const has = (cost: number, sell: number) => Math.abs(cost) >= 0.005 || Math.abs(sell) >= 0.005;
  const out: PartsListRow[] = [];

  const lump = (list: SpecItem[], desc: string, kind: ReviewLaborKind, notes: string[] = []) => {
    const cost = costOf(list);
    const sell = sellOf(list);
    if (!has(cost, sell)) return;
    out.push({ ...base(desc, kind, list), qty: 1, unit: "ea", unitCost: cost, unitSell: sell, lineSell: sell, notes });
  };

  /** #388: splits what `partsOf` can split into rated rows (merged by rate key + label, in first-seen order);
   *  returns the lines it could not split. */
  const split = (list: SpecItem[], kind: ReviewLaborKind, partsOf: (item: SpecItem) => RatedPart[] | null): SpecItem[] => {
    if (!rate) return list;
    const rest: SpecItem[] = [];
    const rows = new Map<string, { part: RatedPart; qty: number; sell: number; lines: SpecItem[] }>();
    for (const item of list) {
      const parts = partsOf(item);
      if (!parts) {
        rest.push(item);
        continue;
      }
      const sell = lineExtSellOf(item);
      const cost = parts.reduce((a, p) => a + p.qty * p.rate, 0);
      let left = sell;
      parts.forEach((p, i) => {
        const share = i === parts.length - 1 ? left : cost > 0 ? (sell * p.qty * p.rate) / cost : 0;
        left -= share;
        const key = `${p.key ?? "rate:" + p.rate}|${p.label}|${p.unit}`;
        const row = rows.get(key);
        if (row) {
          row.qty += p.qty;
          row.sell += share;
          if (!row.lines.includes(item)) row.lines.push(item);
        } else rows.set(key, { part: p, qty: p.qty, sell: share, lines: [item] });
      });
    }
    for (const { part, qty, sell, lines } of rows.values()) {
      if (!has(qty * part.rate, sell)) continue;
      out.push({
        ...base(part.label, kind, lines),
        qty,
        unit: part.unit,
        unitCost: part.rate,
        unitSell: sell / qty,
        lineSell: sell / qty,
        notes: [],
        ...(part.key ? { rateKey: part.key } : {}),
      });
    }
    return rest;
  };

  // 1. Man-hours. #388: split by role where the rates reproduce the line; the rest as #374 had it — hours per line
  // from the labor group's mobilization (reg already includes the supervisor's hours, plus overtime), else the
  // line's own crew × days at 8 hr/day, else an hour unit, else unknown.
  {
    const list = split(groups.hours, "hours", (item) => crewParts(section, item, rate as RateFn));
    const cost = costOf(list);
    const sell = sellOf(list);
    if (has(cost, sell)) {
      let hours = 0;
      let unknown = false;
      let estimated = false;
      for (const item of list) {
        const money = has(item.qty * item.cost, lineExtSellOf(item));
        let h: number | null = null;
        const src = mobOf(section, item);
        if (src) {
          const c = computeMob(src.mob, src.draft.discipline || "RIG", () => 0);
          h = (c.reg + c.otHrs) * item.qty;
        } else if (item.mob && Number.isFinite(item.mob.crew) && item.mob.crew > 0 && Number.isFinite(item.mob.days) && item.mob.days > 0) {
          h = item.mob.crew * item.mob.days * 8 * item.qty;
          estimated = true;
        } else if (HOUR_UNITS.has((item.unit || "").trim().toLowerCase())) {
          h = item.qty;
        }
        // A line with money and no hours can't be covered by the row's hours.
        if (h != null && Number.isFinite(h) && h > 0) hours += h;
        else if (money) unknown = true;
      }
      const estimatedNote = estimated ? ["Some hours estimated at 8 hr/day"] : [];
      if (!unknown && hours > 0) {
        out.push({ ...base(LABOR_HOURS_DESC, "hours", list), qty: hours, unit: "hr", unitCost: cost / hours, unitSell: sell / hours, lineSell: sell / hours, notes: estimatedNote });
      } else {
        const missing = hours > 0 ? `Hours not recorded on every line (${+hours.toFixed(2)} hr known)` : "Hours not recorded";
        out.push({ ...base(LABOR_HOURS_DESC, "hours", list), qty: 1, unit: "ea", unitCost: cost, unitSell: sell, lineSell: sell, notes: [missing, ...estimatedNote] });
      }
    }
  }

  // 2. Travel — mileage, hotel, per diem. #388: with rates, one row per kind (miles, room-nights, person-days at
  // their rate), and what can't be split one lump row per kind; without, one lump row itemized in Notes (#374).
  {
    const list = split(groups.travel, "travel", (item) => travelParts(section, item, rate as RateFn));
    const kinds = [["mileage", "Miles", "Mileage"], ["perdiem", "Per diem", "Per diem"], ["hotel", "Hotel", "Hotel"]] as const;
    if (rate) {
      for (const [kind, , desc] of kinds) lump(list.filter((x) => x.laborTravel === kind), desc, "travel");
      lump(list.filter((x) => !kinds.some(([k]) => k === x.laborTravel)), LABOR_TRAVEL_DESC, "travel");
    } else {
      const parts: string[] = [];
      for (const [kind, label] of kinds) {
        const c = costOf(list.filter((x) => x.laborTravel === kind));
        if (Math.abs(c) >= 0.005) parts.push(`${label} ${reviewMoney(c)}`);
      }
      lump(list, LABOR_TRAVEL_DESC, "travel", parts.length ? [parts.join(" · ")] : []);
    }
  }
  lump(split(groups.shop, "shop", (item) => shopParts(section, item, rate as RateFn)), SHOP_DESC, "shop");
  lump(split(groups.lift, "lift", (item) => travelParts(section, item, rate as RateFn)), "Lift rental", "lift");
  lump(groups.misc, "Project allowance", "misc");
  lump(groups.bonus, "Performance bonus", "bonus");
  return out;
}

/** #388: what the Review spreadsheet's Inputs tab and closing formulas need about one system's pricing — every
 *  figure as the Estimator itself stores or derives it. Percentages are fractions (0.05 = 5%). */
export type ReviewBlockPricing = {
  /** Freight % of the freight-bearing lines' (normal) cost. */
  freightPct: number;
  /** `systemFreightBase` — the cost freight is figured on. */
  freightBase: number;
  /** The 5% package bonus rate, from its line; 0 when the system has no such line (removed, or no labor). */
  packagePct: number;
  /** The 2% estimator bonus rate, from its line; 0 when there is none. */
  estimatorPct: number;
  /** The round-up step ($25), or null for an exact (pre-#267) price. */
  priceStep: number | null;
  /** A typed system price, or null. */
  typedPrice: number | null;
  /** `systemComputedSell` — the lines (bonuses included) + freight, before the round-up / typed price. */
  computedSell: number;
  taxPct: number | null;
  bondPct: number | null;
  /** The system's Tax covers choice; absent = equipment + freight. */
  taxScope?: TaxScope;
  /** True for a labor-kind system (every line counts as labor for sales tax). */
  laborSystem: boolean;
  /** True when a project discount makes some line's normal cost differ from its cost (freight and the package
   *  bonus are figured on normal cost, so their formulas can't be read off Ext Cost). */
  discounted: boolean;
};

/** One system's block of the Review spreadsheet (#363, #377): its listed rows, then
 *  its closing rows (System cost, System markup, Combined labor (#383), ACCTs, Freight, then (#384) Sales tax
 *  and Bond when its group carries them, Package sell).
 *  `price` is what the system actually sells for (`systemSellTotal`), before sales tax and bond. */
export type ReviewSheetBlock = {
  sectionId: string;
  system: string;
  room: string;
  rows: PartsListRow[];
  fees: SystemFees;
  price: number;
  /** #384: the system's sales tax and bond — present only when its group carries a percentage. They are
   *  added after `price` (Package sell = price + tax + bond). */
  taxBond?: SystemTaxBond;
  /** #388: the inputs the spreadsheet's formulas read. Optional so a hand-built block still prints. */
  pricing?: ReviewBlockPricing;
};

/** #384: the Review spreadsheet's Sales tax / Bond closing rows for a block — one per percentage its group
 *  carries (none for an untaxed system, so its block is exactly what it was), the percent and base in Notes. */
export function reviewTaxBondRows(block: Pick<ReviewSheetBlock, "price" | "taxBond">): Array<{ key: "tax" | "bond"; label: string; amount: number; note: string }> {
  const tb = block.taxBond;
  if (!tb) return [];
  const out: Array<{ key: "tax" | "bond"; label: string; amount: number; note: string }> = [];
  if (tb.taxPct != null) out.push({ key: "tax", label: "Sales tax", amount: tb.tax, note: `${pctText(tb.taxPct)}% of ${reviewMoney(tb.base)}` });
  if (tb.bondPct != null) out.push({ key: "bond", label: "Bond", amount: tb.bond, note: `${pctText(tb.bondPct)}% of ${reviewMoney(tb.price + tb.tax)}${tb.taxPct != null ? " (price + sales tax)" : ""}` });
  return out;
}

/** #384: what Package sell shows — the system's price plus its sales tax and bond. */
export function reviewPackageSell(block: Pick<ReviewSheetBlock, "price" | "taxBond">): number {
  return block.taxBond ? block.taxBond.total : block.price;
}

/** #388: a system's pricing inputs (see ReviewBlockPricing). */
export function reviewBlockPricing(section: SpecSection, taxBond: SystemTaxBond | undefined): ReviewBlockPricing {
  const pctOf = (pick: (x: SpecItem) => boolean) => {
    const line = section.items.find((x) => pick(x) && isSystemLine(x));
    return line ? lineBonusPct(line) : 0;
  };
  const step = section.priceRound;
  const scope = cleanTaxScope(section.taxScope);
  return {
    freightPct: (section.freightPct || 0) / 100,
    freightBase: systemFreightBase(section),
    packagePct: pctOf(isPackageBonusItem),
    estimatorPct: pctOf(isEstimatorBonusItem),
    priceStep: typeof step === "number" && Number.isFinite(step) && step > 0 ? step : null,
    typedPrice: validSellOverride(section.sellOverride) ?? null,
    computedSell: systemComputedSell(section),
    taxPct: taxBond?.taxPct != null ? taxBond.taxPct / 100 : null,
    bondPct: taxBond?.bondPct != null ? taxBond.bondPct / 100 : null,
    ...(scope ? { taxScope: scope } : {}),
    laborSystem: section.kind === "labor",
    discounted: section.items.some((x) => isSystemLine(x) && Math.abs(normalCostOf(x) - x.cost) > 1e-9),
  };
}

/** The Review spreadsheet's model (#363, #374): one block per system that lists at least one row, in the
 *  estimate's order — the parts list's own rows and exclusions (alternates, option / labor / bonus / Rewards
 *  lines), grouped by section id so two same-named systems stay apart, then (#374) that system's labor rows
 *  (`reviewLaborRows`; a labor-kind system gets a block of labor alone). #388: `rate` (the Estimating Rules install
 *  labor rates) lets labor split into rated rows, and each block carries its `pricing` inputs. */
export function reviewSheetModel(
  sections: SpecSection[],
  vendorQuotes: VendorQuote[],
  info: Record<string, PartInfo>,
  defaultRoom = "",
  /** #366: the estimate's project discounts. */
  discounts: ProjectDiscounts = {},
  /** #384: the estimate's groups (sales tax / bond percentages). */
  groups: readonly TaxBondGroup[] = [],
  /** #388: the install labor rates. */
  rate?: RateFn
): ReviewSheetBlock[] {
  const bySection = new Map<string, PartsListRow[]>();
  for (const r of partsListRows(sections, vendorQuotes, info, defaultRoom, discounts)) {
    const list = bySection.get(r.sectionId);
    if (list) list.push(r);
    else bySection.set(r.sectionId, [r]);
  }
  const out: ReviewSheetBlock[] = [];
  const seen = new Set<string>();
  for (const section of sections) {
    if (section.alternate) continue;
    // Section ids are unique per estimate; a repeat would only list the rows twice.
    if (seen.has(section.id)) continue;
    seen.add(section.id);
    const rows = [...(bySection.get(section.id) || []), ...reviewLaborRows(section, defaultRoom, rate)];
    if (rows.length === 0) continue;
    const tb = systemTaxBond(section, groups);
    const taxBond = tb.taxPct != null || tb.bondPct != null ? tb : undefined;
    out.push({
      sectionId: section.id,
      system: section.name,
      room: section.room?.trim() || defaultRoom.trim(),
      rows,
      fees: systemFees(section),
      price: systemSellTotal(section),
      ...(taxBond ? { taxBond } : {}),
      pricing: reviewBlockPricing(section, taxBond),
    });
  }
  return out;
}
