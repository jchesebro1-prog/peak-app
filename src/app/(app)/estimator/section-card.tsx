"use client";

import { Fragment, useEffect, useRef, useState, useTransition, type CSSProperties } from "react";
import type { SuggestPart } from "./estimator-data";
import {
  fmt,
  hasSellOverride,
  isSystemLine,
  lineExtSellOf,
  markupColor,
  round2,
  SYSTEM_PRICE_STEP,
  systemFreight,
  systemItemsCost,
  systemMarkup,
  systemSellAdjustment,
  systemSellTotal,
  systemSellWarning,
} from "./pricing";
import type { SystemTaxBond } from "./pricing";
import { systemTaxBondRows, TAX_SCOPE_OPTIONS } from "@/lib/estimate-tax-bond/rules";
import { isBonusItem, type BonusKind } from "@/lib/estimate-bonus/flags";
import { removedBonusKinds } from "@/lib/estimate-bonus/rules";
import { isMovableLine } from "@/lib/estimate-line-move/move";
import { CUSTOM_PART_MARKUP } from "./tier-reprice";
import type { CustomDraft, QuoteLite, SpecSection, VendorQuote } from "./types";
import { ACCENT_INK, ACCENT_SOFT } from "./est-ui";
import { isCustomLineEditable } from "./custom-part-edit";
import { isLaborLineEditable } from "./labor-group";
import CatalogPicker from "./catalog-picker";
import TypedField from "./typed-field";
import { markupShown } from "@/lib/estimate-reprice/markup-input";
import { MATERIAL_CSV_TEMPLATE, parseMaterialCsv, readCsvFile, summarizeCsvErrors, type ImportedMaterial } from "./material-csv";
import { MAX_KEY_PRODUCTS, keyProductStar } from "./narrative";
import { DISCIPLINES, DISCIPLINE_LABEL, autoDisciplineLabel, type ScopeDiscipline } from "@/lib/estimate-output/fields";
import { CommentPin } from "./comment-pins";
import type { NumberedComment } from "@/lib/estimate-review/comments";
import { GROUPS_MAX, type SystemGroup } from "@/lib/estimate-groups/groups";
import { discountSkuOf, normalCostOf, type ProjectDiscounts } from "@/lib/project-discounts/rules";
import { PROJECT_DISCOUNT_COPY, ProjectDiscountEditor } from "./project-discounts-card";
import { REVISE_FIRST, repriceLocked } from "@/lib/estimate-reprice/lock";

/** Phase 2a: the Group select's "+ New group" option value (never a group id — those are g-…). */
const NEW_GROUP = "__new";

/**
 * One system card — header (badge / rename / cost / price), per-system markup
 * + freight sliders, line-item grid, freight line, and the add-part row with
 * the catalog + custom-part portals. Pixel port of Estimator.dc.html.
 *
 * Which of the six add-part input methods is open is NOT decided here: the
 * estimator owns one exclusive descriptor for the whole quote and hands this
 * card the answer for its own system (see `openMethod`).
 */

/** The mutually-exclusive add-part input methods (#274 added "track"). Declared here rather than
 *  in the estimator client so the card can name them without a cyclic import.
 *
 *  #143 replaced "import" with "vendor": the CSV importer is no longer
 *  separately openable — it lives inside the catalog panel, where the parts it
 *  batch-adds come from — and "+ Vendor quote" became its own method. */
export type InputKind = "catalog" | "custom" | "curtain" | "fixture" | "labor" | "vendor" | "track" | "pipe" | "lineset" | "strip";

const LBL: CSSProperties = {
  display: "block",
  fontSize: 10,
  fontWeight: 600,
  color: "#aab0bb",
  textTransform: "uppercase",
  letterSpacing: ".04em",
  marginBottom: 5,
};

/** Green for a completed import, grey while it runs, red for a parse failure or
 *  a rejected round trip. Shared by the in-panel banner and the notice that
 *  stands in for it once the panel has closed. */
const importMsgColor = (msg: string) =>
  /^\d+ materials? added/.test(msg) ? "#1f7a52" : msg.startsWith("Importing") ? "#777d88" : "#b4543a";

const PORTAL_FIELD: CSSProperties = {
  width: "100%",
  fontSize: 12,
  color: "#16181d",
  border: "1px solid #e4e7ec",
  borderRadius: 7,
  padding: "8px 9px",
  background: "#fff",
};

/** #357: the line-select checkbox (fixed size, no UA margin) and its gap — the
 *  column header's "Item" pads by both so it stays over the descriptions. */
const LINE_CHECK_SIZE = 13;
const LINE_CHECK_GAP = 8;
const LINE_CHECK_PAD = LINE_CHECK_SIZE + LINE_CHECK_GAP;

/** One icon button inside a line item's actions cell (↑ / ↓ / ×). */
const ACTION_BTN: CSSProperties = {
  width: 20,
  height: 20,
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  border: "none",
  background: "transparent",
  borderRadius: 4,
  color: "#aab0bb",
  fontSize: 13,
  lineHeight: 1,
  cursor: "pointer",
  padding: 0,
};

export type SectionCardProps = {
  sec: SpecSection;
  index: number;
  active: boolean;
  expanded: boolean;
  isInternal: boolean;
  cols: string;
  catalogOpen: boolean;
  customOpen: boolean;
  /** Which input method is open on THIS system, if any — drives the accent flag
   *  on the add-part row so the exclusivity is visible. */
  openMethod: InputKind | null;
  customDraft: CustomDraft;
  /** Every vendor quote on the estimate (#143) — a vendor line renders from
   *  its record, so flipping Single/Itemized needs no re-entry. */
  vendorQuotes: VendorQuote[];
  /** Object-URLs for attachments uploaded to Blob storage in THIS page's
   *  lifetime, by vendor-quote id (#143) — the download link for a file whose
   *  bytes are already in Blob but whose estimate has not been saved yet. */
  vendorPreviews: Record<string, string>;
  /** The saved quote id, or null before the first save — decides whether an
   *  attachment downloads through the authenticated proxy or from memory. */
  savedQuoteId: string | null;
  registerRef: (id: string, el: HTMLDivElement | null) => void;
  onToggleExpand: () => void;
  onRename: (name: string) => void;
  /** Phase 4: this system's OPEN review comments (numbered) — the header pin lists them. */
  comments: NumberedComment[];
  /** Phase 4: the viewer may resolve a comment (`canResolve`). */
  canResolveComments: boolean;
  /** Phase 4: resolve one comment; resolves to an error message or null. */
  onResolveComment: (commentId: string) => Promise<string | null>;
  /** #281: the narrative is written in the estimator's right column — the
   *  card's snippet button asks the parent to open + focus it for this system. */
  onEditNarrative: () => void;
  /** #281: a pointer press anywhere in the card makes this system the active
   *  one (the narrative column follows it) — no scroll. */
  onActivate: () => void;
  /** #262: the room this system is in, for the PM parts list — internal view only. */
  onSetRoom: (value: string) => void;
  /** #262: the quote's venue name, shown as the Room input's placeholder when blank. */
  defaultRoom?: string;
  /** #333 (Q4, D-TBD-b): presentation is set only on Build package → Client package → Systems;
   *  the card shows it read-only as a chip linking there. */
  presentationHref: string;
  onOpenPresentation: () => void;
  /** #301: the survey discipline this system answers ("" = auto, inferred from the name). */
  onSetDiscipline: (value: ScopeDiscipline | "") => void;
  /** Box goods sale (spec 2026-10-21): hide + Configure labor, the Customer chip, Discipline, Add narrative… and ★. */
  boxSale?: boolean;
  /** #379: the customer document is the BOM estimate — no presentation chip, discipline, narrative snippet or
   *  key-product star (a box sale hides the same). Labor stays. */
  bomOutput?: boolean;
  onDelete: () => void;
  onSetMarkup: (v: string) => void;
  /** #267: a typed system sell (raw text; empty/0/junk clears it). */
  onSetSell: (v: string) => void;
  /** #267: drop the typed system sell — back to the auto price. */
  onResetSell: () => void;
  /** #267: turn the $25 round-up on for a system saved without it. */
  onRoundPrice: () => void;
  onSetFreight: (v: string) => void;
  /** #245: the current selection's distance-rule default is unknown (no
   *  locatable venue) — the freight % is pinned to the cap. Shown only for a
   *  section still on the auto default (`sec.freightAuto`); a hand-set % is
   *  never annotated. */
  freightUnknown?: boolean;
  /** Estimator bonuses: the rules apply but a line's qty/cost/price isn't a
   *  number, so this system's bonus lines can't be figured. */
  bonusNotFigured?: boolean;
  /** #375: null = no bonus controls (not bonus-eligible); "edit" = ✕ / Add back live; "locked" = shown disabled
   *  (sent / won / lost — Revise first). */
  bonusControls?: "edit" | "locked" | null;
  onSetBonusRemoved?: (kind: BonusKind, removed: boolean) => void;
  /** #384: this system's sales tax and bond from its group's percentages (absent / zeros = none). */
  taxBond?: SystemTaxBond;
  /** #384: the Tax covers select — null = hidden (the group has no sales tax %); "locked" = shown disabled
   *  (sent / won / lost — Revise first). */
  taxScopeControl?: "edit" | "locked" | null;
  onSetTaxScope?: (value: string) => void;
  onInc: (id: number) => void;
  onDec: (id: number) => void;
  onSetQty: (id: number, v: string) => void;
  onSetPrice: (id: number, v: string) => void;
  onSetExtSell: (id: number, v: string) => void;
  onMoveItem: (id: number, direction: -1 | 1) => void;
  /** #357: the Build step's ticked lines (staff only; absent = no checkboxes). */
  selectedLines?: ReadonlySet<number>;
  /** #357: tick / untick a line for the Move bar. */
  onToggleLineSelected?: (itemId: number) => void;
  /** #357: ⇄ — open the Move bar's menu for just this line. */
  onMoveLine?: (itemId: number) => void;
  /** #357: an estimate move is running — the checkbox and ⇄ stay in place, disabled. */
  lineSelectDisabled?: boolean;
  onRemoveItem: (id: number) => void;
  /** #293: ★ — mark / unmark this line as a key product (narrative block). */
  onToggleKeyProduct: (itemId: number) => void;
  onToggleCatalog: () => void;
  onToggleCurtain: () => void;
  onToggleFixture: () => void;
  onToggleLabor: () => void;
  /** #274: "+ Configure track". */
  onToggleTrack: () => void;
  /** #373: "+ Configure pipe" / "+ Configure lineset". */
  onTogglePipe: () => void;
  onToggleLineset: () => void;
  onToggleStrip: () => void;
  onToggleCustom: () => void;
  onToggleVendor: () => void;
  onAddPart: (cat: SuggestPart, qty: number) => void;
  /** CSV batch-add (#112): resolves SKUs against the catalog, returns how many priced from it vs. landed custom. */
  onImportMaterials: (items: ImportedMaterial[]) => Promise<{ fromCatalog: number; custom: number }>;
  onSetCustomDraft: (field: keyof CustomDraft, v: string) => void;
  /** Resolves to a one-line confirmation when the part also went to the catalog. */
  onAddCustomPart: () => void | string | Promise<string | void>;
  /** #302: why the last add didn't happen, and the in-flight guard. */
  customError: string;
  savingCustom: boolean;
  /** Live Single/Itemized flip on a stored vendor quote (#143). */
  onSetVendorDisplay: (vendorQuoteId: string, display: "single" | "itemized") => void;
  /** Reopen the vendor form on a stored quote to edit it in place (#144). */
  onEditVendor: (vendorQuoteId: string) => void;
  /** #269: reopen the Labor configurator on a labor group's stored draft. */
  onEditLabor?: (laborGroup: string) => void;
  /** #274: reopen the track configurator on a track line (by line id). */
  onEditTrack?: (lineId: number) => void;
  /** #373: reopen a pipe or lineset line's configurator. */
  onEditRigging?: (lineId: number) => void;
  /** #292: reopen the curtain configurator on a curtain line (by line id). */
  onEditCurtain?: (lineId: number) => void;
  /** #312: reopen the Custom part form on a custom line, pre-filled (by line id). */
  onEditCustom?: (lineId: number) => void;
  /** #368: set (to REVISE_FIRST) on a sent / won / lost estimate — the labor / track / curtain configurators don't
   *  re-open (they re-price the line); their ✎ shows disabled with this text. A UI LOCK ONLY: saveQuoteAction
   *  accepts any posted line on a sent estimate (lock.ts lists what is server-enforced). It also greys
   *  "Copy within this estimate", whose server action refuses on its own. */
  uiRepriceLock?: string;
  /** #312: the open Custom part form is editing a line (Save changes) rather than adding one. */
  customEditing?: boolean;
  /** Moves this system into a brand-new estimate (sibling of onDelete). */
  onMoveToNew: () => void;
  /** Moves this system into an already-existing estimate, by id. */
  onMoveToExisting: (targetQuoteId: string) => void;
  /** #266: copies this system (re-priced) into a brand-new estimate. */
  onCopyToNew: () => void;
  /** #266: copies this system (re-priced) into an already-existing estimate, by id. */
  onCopyToExisting: (targetQuoteId: string) => void;
  /** #266: copies this system (re-priced) as a new card in this same estimate. */
  onCopyHere: () => void;
  /** Live-search other estimates for the "move" picker. */
  onSearchQuotes: (query: string) => Promise<QuoteLite[]>;
  /** Phase 2a: the quote's system groups, for the Group select. */
  groups: SystemGroup[];
  /** Phase 2a: this system's group (null = No group). */
  groupId: string | null;
  /** Phase 2a: move this system into a group (null = ungroup); it lands last in that group. */
  onSetGroup: (groupId: string | null) => void;
  /** Phase 2a: "+ New group" — an Untitled group with this system in it. */
  onNewGroup: () => void;
  /** Phase 2a: marked built (✓ Mark built & collapse); any edit clears it. */
  built: boolean;
  onMarkBuilt: () => void;
  /** #366: the estimate's project discounts (internal view only; absent = no chip, no trigger). */
  projectDiscounts?: ProjectDiscounts;
  /** #366: set / change one SKU's discount — it applies estimate-wide. */
  onSetProjectDiscount?: (sku: string, pct: number, note: string) => void;
  onRemoveProjectDiscount?: (sku: string) => void;
  /** #366: lines / assembly parts across the WHOLE estimate carrying `sku` (the "Applied to N lines" count). */
  projectDiscountLines?: (sku: string) => number;
};

export default function SectionCard(p: SectionCardProps) {
  // #281: the snippet shows the narrative's first non-blank line.
  const narrativeSnippet = (p.sec.narrative || "").split(/\r?\n/).find((l) => l.trim())?.trim() || "";
  const [importMessage, setImportMessage] = useState("");
  // #302: "Saved X to the catalog" — outlives the custom form, which closes on add.
  const [customSavedNote, setCustomSavedNote] = useState("");
  const [linkRevealed, setLinkRevealed] = useState(false);
  /** #366: the line (by id) whose Project discount popover is open. */
  const [discountFor, setDiscountFor] = useState<number | null>(null);
  const [moveOpen, setMoveOpen] = useState(false);
  // #266: the one picker serves both Move… and Copy…; opening either while the
  // other is open just switches the mode.
  const [pickerMode, setPickerMode] = useState<"move" | "copy">("move");
  const [moveQuery, setMoveQuery] = useState("");
  const [moveHits, setMoveHits] = useState<QuoteLite[]>([]);
  const [moveLoading, startMoveSearch] = useTransition();
  const moveSeq = useRef(0);
  // Kept in a ref (not an effect dep) so the debounce below only reruns on
  // moveOpen/moveQuery — not on every parent render, which recreates
  // onSearchQuotes as a fresh closure each time.
  const searchQuotesRef = useRef(p.onSearchQuotes);
  useEffect(() => {
    searchQuotesRef.current = p.onSearchQuotes;
  });

  useEffect(() => {
    if (!moveOpen) return;
    const my = ++moveSeq.current;
    const t = setTimeout(() => {
      startMoveSearch(async () => {
        const hits = await searchQuotesRef.current(moveQuery.trim());
        if (my === moveSeq.current) setMoveHits(hits);
      });
    }, 260);
    return () => clearTimeout(t);
  }, [moveOpen, moveQuery]);

  /* These two scraps belong to ONE open of their portal, not to the card, which
     stays mounted for the life of the system. Each portal can only be opened
     from its own button below, so clearing them there covers every open — and
     keeps the reset out of an effect. The import banner is cleared on the way
     IN rather than on the way out on purpose: an import whose panel is closed
     mid-flight still has a result to report (see the notice below). */
  const handleToggleCatalog = () => {
    setImportMessage(""); // a stale "12 materials added" must not greet the next open
    setCustomSavedNote("");
    p.onToggleCatalog();
  };
  const handleToggleCustom = () => {
    setLinkRevealed(false); // the draft is reseeded on open; the URL field goes with it
    setCustomSavedNote("");
    p.onToggleCustom();
  };
  const handleAddCustom = async () => {
    const msg = await p.onAddCustomPart();
    if (typeof msg === "string") setCustomSavedNote(msg);
  };

  const handleMoveToNew = () => {
    setMoveOpen(false);
    p.onMoveToNew();
  };
  const handleMoveToExisting = (targetQuoteId: string) => {
    setMoveOpen(false);
    p.onMoveToExisting(targetQuoteId);
  };
  const handleCopyToNew = () => {
    setMoveOpen(false);
    p.onCopyToNew();
  };
  const handleCopyToExisting = (targetQuoteId: string) => {
    setMoveOpen(false);
    p.onCopyToExisting(targetQuoteId);
  };
  const handleCopyHere = () => {
    setMoveOpen(false);
    p.onCopyHere();
  };
  const isCopy = pickerMode === "copy";
  const togglePicker = (mode: "move" | "copy") => {
    if (moveOpen && pickerMode === mode) {
      setMoveOpen(false);
    } else {
      setPickerMode(mode);
      setMoveOpen(true);
    }
  };

  const { sec, isInternal, cols } = p;
  const bomOnly = p.boxSale === true || p.bomOutput === true;
  const itemsCost = systemItemsCost(sec);
  const secFreight = systemFreight(sec);
  // #267: the system's actual price — a typed sell, or the auto price rounded
  // up to the next $25 — and the markup it carries.
  const subtotal = systemSellTotal(sec);
  const sellAdj = systemSellAdjustment(sec);
  const sellSet = hasSellOverride(sec);
  const sellWarning = systemSellWarning(sec);
  const sysMarkup = Math.round(systemMarkup(sec) * 100);
  const visible = sec.items.filter(isSystemLine);
  const metaParts: string[] = [];
  metaParts.push(visible.length + " item" + (visible.length === 1 ? "" : "s"));
  if (sysMarkup > 0 && isInternal) metaParts.push(sysMarkup + "% markup");

  const cd = p.customDraft;
  const cdQty = Math.max(1, parseInt(cd.qty, 10) || 0);
  const cdPrice = parseFloat(cd.price) || 0;
  const cdCost = parseFloat(cd.cost) || 0;
  const cdMarkup = cdCost > 0 ? (cdPrice - cdCost) / cdCost : 0;
  const cdValid = (cd.desc || "").trim().length > 0 && (cdPrice > 0 || (!!cd.allowance && cdCost > 0));
  const showLink = linkRevealed || !!cd.link;
  const openMethod = p.openMethod;

  const addBtn = (label: string, onClick: () => void, accent = false) => (
    <button
      type="button"
      onClick={onClick}
      style={{
        fontFamily: "var(--font-ui)",
        fontSize: 12.5,
        fontWeight: 600,
        color: accent ? "var(--accent)" : "#5b616e",
        background: "transparent",
        border: "none",
        cursor: "pointer",
        padding: 0,
      }}
    >
      {label}
    </button>
  );

  return (
    <div
      ref={(el) => p.registerRef(sec.id, el)}
      onPointerDown={p.onActivate}
      style={{
        background: "#fff",
        border: "1px solid #ececf0",
        borderRadius: 12,
        marginBottom: 16,
        boxShadow: "0 1px 2px rgba(0,0,0,.04)",
        overflow: "hidden",
      }}
    >
      {/* card header */}
      <div
        onClick={p.onToggleExpand}
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          padding: "13px 20px",
          cursor: "pointer",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 11, flex: 1, minWidth: 0 }}>
          <span
            style={{
              width: 30,
              height: 30,
              borderRadius: 8,
              background: p.active ? ACCENT_SOFT : "#f1f2f5",
              color: p.active ? ACCENT_INK : "#5b616e",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontWeight: 700,
              fontSize: 13,
              fontFamily: "var(--font-mono)",
              flexShrink: 0,
            }}
          >
            {String(p.index + 1).padStart(2, "0")}
          </span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <input
                className="est-secname"
                value={sec.name}
                onChange={(e) => p.onRename(e.target.value)}
                onClick={(e) => e.stopPropagation()}
                style={{
                  fontFamily: "var(--font-ui)",
                  fontSize: 14.5,
                  fontWeight: 600,
                  color: "#16181d",
                  border: "1px solid transparent",
                  background: "transparent",
                  padding: "2px 5px",
                  borderRadius: 6,
                  flex: 1,
                  minWidth: 0,
                }}
              />
              <CommentPin
                label={`💬 ${p.comments.length}`}
                system={sec.name || "Untitled system"}
                comments={p.comments}
                mayResolve={p.canResolveComments}
                onResolve={p.onResolveComment}
              />
              {p.built && (
                <span
                  title="Marked built — any edit to this system clears it"
                  style={{ fontSize: 10, fontWeight: 600, color: "#1f8a5b", background: "#e8f5ee", borderRadius: 999, padding: "1px 7px", flexShrink: 0 }}
                >
                  built
                </span>
              )}
              <span style={{ color: "#c4c9d2", fontSize: 11, flexShrink: 0 }}>
                {p.expanded ? "▾" : "▸"}
              </span>
            </div>
            <div style={{ fontSize: 11.5, color: "#8c919c", marginTop: 1, padding: "0 5px" }}>
              {metaParts.join(" · ")}
            </div>
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "baseline", gap: 18, flexShrink: 0 }}>
          {isInternal && (
            <div style={{ textAlign: "right" }}>
              <div
                style={{
                  fontSize: 9.5,
                  fontWeight: 600,
                  color: "#aab0bb",
                  textTransform: "uppercase",
                  letterSpacing: ".04em",
                }}
              >
                Cost
              </div>
              <div
                style={{
                  fontFamily: "var(--font-mono)",
                  fontSize: 13,
                  fontWeight: 500,
                  color: "#8c919c",
                }}
              >
                {fmt(itemsCost + secFreight)}
              </div>
            </div>
          )}
          <div style={{ textAlign: "right" }}>
            {isInternal && (
              <div
                style={{
                  fontSize: 9.5,
                  fontWeight: 600,
                  color: "#aab0bb",
                  textTransform: "uppercase",
                  letterSpacing: ".04em",
                }}
              >
                Price
              </div>
            )}
            <span style={{ fontFamily: "var(--font-mono)", fontSize: 15, fontWeight: 600 }}>
              {fmt(subtotal)}
            </span>
          </div>
        </div>
      </div>

      {p.expanded && (
        <div>
          {/* per-system controls */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 20,
              flexWrap: "wrap",
              padding: "10px 20px",
              background: "#fafbfc",
              borderTop: "1px solid #f3f4f7",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10, padding: "0 5px" }} onClick={(e) => e.stopPropagation()}>
              {!bomOnly && (
              <a
                href={p.presentationHref}
                data-testid="card-presentation"
                title="How this system prints for the customer — change it in Build package → Client package"
                onClick={(e) => {
                  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                  e.preventDefault();
                  p.onOpenPresentation();
                }}
                style={{ border: "1px solid #e4e7ec", borderRadius: 999, padding: "3px 9px", fontSize: 11, fontWeight: 600, color: "#5b616e", background: "#fff", textDecoration: "none", whiteSpace: "nowrap" }}
              >
                Customer: {(sec.presentation || "itemized") === "narrative" ? "Narrative" : "Itemized"} ↗
              </a>
              )}
              {/* #301: which discipline this system answers. Blank = inferred from the name (never stored). */}
              {sec.kind !== "labor" && !bomOnly && (
                <select
                  value={sec.discipline || ""}
                  onChange={(e) => p.onSetDiscipline(e.target.value as ScopeDiscipline | "")}
                  aria-label="Discipline"
                  title="The discipline this system answers"
                  style={{ border: "1px solid #e4e7ec", borderRadius: 6, padding: "4px 6px", fontSize: 11, color: "#5b616e", background: "#fff" }}
                >
                  <option value="">{autoDisciplineLabel(sec.name)}</option>
                  {DISCIPLINES.map((d) => (
                    <option key={d} value={d}>
                      {DISCIPLINE_LABEL[d]}
                    </option>
                  ))}
                </select>
              )}
              {/* Phase 2a: which group this system sits under (the rail drags too). */}
              <select
                value={p.groupId ?? ""}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v === NEW_GROUP) p.onNewGroup();
                  else p.onSetGroup(v || null);
                }}
                aria-label="Group"
                title="Group"
                style={{ border: "1px solid #e4e7ec", borderRadius: 6, padding: "4px 6px", fontSize: 11, color: "#5b616e", background: "#fff", maxWidth: 160 }}
              >
                <option value="">No group</option>
                {p.groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
                <option value={NEW_GROUP} disabled={p.groups.length >= GROUPS_MAX}>
                  {p.groups.length >= GROUPS_MAX ? "+ New group (limit reached)" : "+ New group"}
                </option>
              </select>
              {/* #281: a read-only snippet — the narrative itself is written in the right column. */}
              {!bomOnly && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  p.onEditNarrative();
                }}
                title="Edit this system's narrative"
                style={{
                  flex: 1,
                  minWidth: 0,
                  textAlign: "left",
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  fontFamily: "var(--font-ui)",
                  border: "1px solid #e4e7ec",
                  borderRadius: 6,
                  padding: "5px 7px",
                  fontSize: 11.5,
                  color: narrativeSnippet ? "#3a3f4a" : "#9aa0ab",
                  background: "#fff",
                  cursor: "pointer",
                }}
              >
                {narrativeSnippet || "Add narrative…"}
              </button>
              )}
              {/* #262: room, for the PM parts list only — never shown on the customer document. */}
              {isInternal && (
                <input
                  value={sec.room || ""}
                  onChange={(e) => p.onSetRoom(e.target.value)}
                  onClick={(e) => e.stopPropagation()}
                  placeholder={p.defaultRoom ? "Room: " + p.defaultRoom : "Room"}
                  title="Room for the Review spreadsheet — blank uses the quote's venue"
                  style={{ width: 150, border: "1px solid #e4e7ec", borderRadius: 6, padding: "5px 7px", fontSize: 11.5, color: "#3a3f4a" }}
                />
              )}
            </div>
            {isInternal && (
              <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 600,
                    color: "#9aa0ab",
                    letterSpacing: ".04em",
                    textTransform: "uppercase",
                  }}
                >
                  Markup
                </span>
                <input
                  type="range"
                  min={0}
                  max={125}
                  value={Math.min(125, sysMarkup)}
                  onChange={(e) => p.onSetMarkup(e.target.value)}
                  style={{ width: 120, accentColor: "var(--accent)", cursor: "pointer" }}
                />
                {/* #390: type the markup — any value 0–900%, to one decimal; the slider stops at 125%. */}
                <span style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                  <TypedField
                    inputMode="decimal"
                    shown={markupShown(systemMarkup(sec))}
                    onCommit={p.onSetMarkup}
                    title="Type this system's markup — reprices every line at cost × (1 + markup)"
                    aria-label="System markup (%)"
                    style={{
                      width: 54,
                      fontFamily: "var(--font-mono)",
                      fontSize: 12.5,
                      fontWeight: 600,
                      color: ACCENT_INK,
                      border: "1px solid #dfe2e8",
                      borderRadius: 7,
                      padding: "5px 8px",
                      textAlign: "right",
                    }}
                  />
                  <span style={{ fontFamily: "var(--font-mono)", fontSize: 12.5, fontWeight: 600, color: ACCENT_INK }}>%</span>
                </span>
              </div>
            )}
            {isInternal && (
              <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
                <span style={{ fontSize: 11, fontWeight: 600, color: "#9aa0ab", letterSpacing: ".04em", textTransform: "uppercase" }}>
                  Sell
                </span>
                <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
                    {/* #267: an unchanged box (it shows the formatted price) is not a typed price — TypedField skips it. */}
                    <TypedField
                      inputMode="decimal"
                      shown={fmt(subtotal)}
                      onCommit={p.onSetSell}
                      title="Type this system's sell price (freight included) — used exactly; the line prices stay as they are and the markup follows"
                      aria-label="System sell price"
                      style={{
                        width: 108,
                        fontFamily: "var(--font-mono)",
                        fontSize: 12.5,
                        fontWeight: 600,
                        color: ACCENT_INK,
                        border: sellSet ? "1px solid var(--accent)" : "1px solid #dfe2e8",
                        boxShadow: sellSet ? "0 0 0 1px var(--accent)" : undefined,
                        borderRadius: 7,
                        padding: "5px 8px",
                        textAlign: "right",
                      }}
                    />
                    {sellSet && (
                      <>
                        <span
                          title="A typed sell price — used exactly"
                          style={{ fontSize: 9.5, fontWeight: 700, color: ACCENT_INK, background: ACCENT_SOFT, borderRadius: 4, padding: "1px 5px", textTransform: "uppercase", letterSpacing: ".04em" }}
                        >
                          Set
                        </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            p.onResetSell();
                          }}
                          style={{ fontSize: 11, fontWeight: 500, color: "var(--accent)", background: "transparent", border: "none", cursor: "pointer", padding: 0, whiteSpace: "nowrap" }}
                        >
                          Reset to auto
                        </button>
                      </>
                    )}
                    {!sellSet && !sec.priceRound && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          p.onRoundPrice();
                        }}
                        title="Round this system's price up to the next $25"
                        style={{ fontSize: 11, fontWeight: 500, color: "var(--accent)", background: "transparent", border: "none", cursor: "pointer", padding: 0, whiteSpace: "nowrap" }}
                      >
                        Round to ${SYSTEM_PRICE_STEP}
                      </button>
                    )}
                  </div>
                  {!sellSet && !!sec.priceRound && sellAdj !== 0 && (
                    <div style={{ fontSize: 10.5, color: "#8c919c", textAlign: "right" }}>
                      Rounded to ${sec.priceRound} ({sellAdj > 0 ? "+" : "−"}{fmt(Math.abs(sellAdj))})
                    </div>
                  )}
                  {sellWarning && (
                    <div style={{ fontSize: 10.5, fontWeight: 500, color: "#b4543a", maxWidth: 260 }}>
                      {sellWarning.text}
                    </div>
                  )}
                  {/* #384: the group's sales tax and bond on this system — pass-through, added after the price. */}
                  {p.taxScopeControl && p.onSetTaxScope && (
                    <label style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 6, fontSize: 10.5, color: "#8c919c" }}>
                      Tax covers
                      <select
                        value={sec.taxScope || ""}
                        disabled={p.taxScopeControl === "locked"}
                        title={p.taxScopeControl === "locked" ? REVISE_FIRST : "What this group's sales tax is taken on for this system"}
                        aria-label="Tax covers"
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => p.onSetTaxScope?.(e.target.value)}
                        style={{ fontSize: 11, border: "1px solid #dfe2e8", borderRadius: 6, padding: "2px 4px", background: "#fff", color: "#3a3f4a", cursor: p.taxScopeControl === "locked" ? "not-allowed" : "pointer" }}
                      >
                        {TAX_SCOPE_OPTIONS.map((o) => (
                          <option key={o.value || "default"} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {p.taxBond && (p.taxBond.tax > 0 || p.taxBond.bond > 0) && (
                    <div style={{ fontSize: 10.5, color: "#5b616e", textAlign: "right", lineHeight: 1.55 }}>
                      {systemTaxBondRows(p.taxBond).map((r) => (
                        <div key={r.key}>
                          {r.label} <span style={{ fontFamily: "var(--font-mono)" }}>{fmt(r.amount)}</span>
                        </div>
                      ))}
                      <div style={{ fontWeight: 600, color: "#3a3f4a" }}>
                        Package price <span style={{ fontFamily: "var(--font-mono)" }}>{fmt(p.taxBond.total)}</span>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
            <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
              <span
                style={{
                  fontSize: 11,
                  fontWeight: 600,
                  color: "#9aa0ab",
                  letterSpacing: ".04em",
                  textTransform: "uppercase",
                }}
              >
                Freight
              </span>
              <input
                type="range"
                min={0}
                max={30}
                step={0.5}
                value={sec.freightPct || 0}
                onChange={(e) => p.onSetFreight(e.target.value)}
                style={{ width: 120, accentColor: "var(--accent)", cursor: "pointer" }}
              />
              <span
                style={{
                  fontFamily: "var(--font-mono)",
                  fontSize: 12.5,
                  fontWeight: 600,
                  color: ACCENT_INK,
                  minWidth: 34,
                }}
              >
                {sec.freightPct || 0}%
              </span>
              <span style={{ fontFamily: "var(--font-mono)", fontSize: 12, color: "#9aa0ab" }}>
                {fmt(secFreight)}
              </span>
            </div>
            {(
              (sec.freightAuto && p.freightUnknown) ||
              // #245 final review: a portal-catalog quote's sections are
              // server-priced with freightAuto: false (never hand-editable
              // here), so the chip above never showed even when that section
              // was capped for the same reason (no locatable venue). Those
              // sections always carry freightMiles (null when unknown) —
              // an ordinary Estimator section never sets the field at all —
              // so this reads it directly instead of relying on freightAuto.
              (sec.freightMiles === null && typeof sec.freightMiles !== "undefined")
            ) && (
              <div style={{ fontSize: 11, fontWeight: 500, color: "#b4543a" }}>
                Freight at max — venue not located
              </div>
            )}
            <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 16 }}>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  togglePicker("copy");
                }}
                style={{
                  fontSize: 11.5,
                  fontWeight: 500,
                  color: moveOpen && isCopy ? ACCENT_INK : "#aab0bb",
                  background: "transparent",
                  border: "none",
                  cursor: "pointer",
                  padding: 0,
                }}
              >
                Copy…
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  togglePicker("move");
                }}
                style={{
                  fontSize: 11.5,
                  fontWeight: 500,
                  color: moveOpen && !isCopy ? ACCENT_INK : "#aab0bb",
                  background: "transparent",
                  border: "none",
                  cursor: "pointer",
                  padding: 0,
                }}
              >
                Move…
              </button>
              <button
                type="button"
                className="est-delsys"
                onClick={p.onDelete}
                style={{
                  fontSize: 11.5,
                  fontWeight: 500,
                  color: "#aab0bb",
                  background: "transparent",
                  border: "none",
                  cursor: "pointer",
                  padding: 0,
                }}
              >
                Delete system
              </button>
            </div>
          </div>

          {/* move/copy-system picker — new sibling estimate or an existing one (#266: copy mode adds "within this estimate") */}
          {moveOpen && (
            <div
              style={{
                padding: "13px 20px",
                background: "#fafbfc",
                borderTop: "1px solid #f3f4f7",
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  marginBottom: 10,
                }}
              >
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 600,
                    color: "#9aa0ab",
                    letterSpacing: ".05em",
                    textTransform: "uppercase",
                  }}
                >
                  {isCopy ? "Copy this system to…" : "Move this system to…"}
                </span>
                {addBtn("Cancel", () => setMoveOpen(false))}
              </div>

              {isCopy && (
                <div style={{ fontSize: 10.5, color: "#9aa0ab", marginBottom: 10 }}>
                  The copy is re-priced: today&apos;s catalog costs, at the destination customer&apos;s tier.
                </div>
              )}

              <button
                type="button"
                onClick={isCopy ? handleCopyToNew : handleMoveToNew}
                style={{
                  width: "100%",
                  textAlign: "left",
                  fontFamily: "var(--font-ui)",
                  fontSize: 12.5,
                  fontWeight: 600,
                  color: ACCENT_INK,
                  background: ACCENT_SOFT,
                  border: "1px solid transparent",
                  borderRadius: 8,
                  padding: "9px 11px",
                  cursor: "pointer",
                  marginBottom: isCopy ? 6 : 10,
                }}
              >
                {isCopy ? "+ Start a new estimate from a copy" : "+ Start a new estimate from this system"}
              </button>

              {isCopy && (
                <button
                  type="button"
                  onClick={handleCopyHere}
                  // #368: copying a system into a sent / won / lost estimate (this one included) waits for Revise.
                  disabled={!!p.uiRepriceLock}
                  title={p.uiRepriceLock}
                  style={{
                    width: "100%",
                    textAlign: "left",
                    fontFamily: "var(--font-ui)",
                    fontSize: 12.5,
                    fontWeight: 600,
                    color: ACCENT_INK,
                    background: ACCENT_SOFT,
                    border: "1px solid transparent",
                    borderRadius: 8,
                    padding: "9px 11px",
                    cursor: p.uiRepriceLock ? "not-allowed" : "pointer",
                    opacity: p.uiRepriceLock ? 0.5 : 1,
                    marginBottom: 10,
                  }}
                >
                  Copy within this estimate
                </button>
              )}

              <input
                value={moveQuery}
                onChange={(e) => setMoveQuery(e.target.value)}
                placeholder="Search estimates by number, name or customer…"
                style={{ ...PORTAL_FIELD, fontFamily: "var(--font-ui)", fontSize: 12.5 }}
              />

              <div style={{ marginTop: 6, fontSize: 10.5, color: "#aab0bb" }}>
                {moveLoading
                  ? "Searching…"
                  : moveHits.length === 0
                  ? "No other estimates match."
                  : `${moveHits.length} estimate${moveHits.length === 1 ? "" : "s"}`}
              </div>

              {moveHits.map((hit) => {
                /* #368: a sent / won / lost estimate keeps its prices — greyed, refused server-side too. */
                const hitLocked = repriceLocked(hit.status);
                return (
                <button
                  key={hit.id}
                  type="button"
                  disabled={hitLocked}
                  title={hitLocked ? REVISE_FIRST : undefined}
                  onClick={() => (isCopy ? handleCopyToExisting(hit.id) : handleMoveToExisting(hit.id))}
                  style={{
                    width: "100%",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                    marginTop: 6,
                    padding: "8px 10px",
                    background: "#fff",
                    border: "1px solid #eef0f3",
                    borderRadius: 8,
                    cursor: hitLocked ? "not-allowed" : "pointer",
                    opacity: hitLocked ? 0.5 : 1,
                    textAlign: "left",
                  }}
                >
                  <span style={{ minWidth: 0 }}>
                    <span
                      style={{
                        fontSize: 12.5,
                        fontWeight: 600,
                        display: "block",
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                      }}
                    >
                      {hit.name}
                    </span>
                    <span style={{ fontFamily: "var(--font-mono)", fontSize: 10.5, color: "#aab0bb" }}>
                      {hit.number}
                      {hit.customer ? " · " + hit.customer : ""}
                      {" · " + (hit.status.charAt(0).toUpperCase() + hit.status.slice(1))}
                    </span>
                  </span>
                </button>
                );
              })}
            </div>
          )}

          <div style={{ overflowX: "auto" }}>
            {/* column header — the SAME `cols` template as the item rows and
                the freight row below, so a column can only drift out of
                alignment in one place. */}
            <div
              style={{
                display: "grid",
                gridTemplateColumns: cols,
                gap: 10,
                padding: "9px 20px",
                fontSize: 10,
                fontWeight: 600,
                color: "#aab0bb",
                textTransform: "uppercase",
                letterSpacing: ".05em",
                borderTop: "1px solid #f3f4f7",
                alignItems: "center",
              }}
            >
              {/* #357: line up with the descriptions, which sit right of the select checkbox. */}
              <span style={p.onToggleLineSelected ? { paddingLeft: LINE_CHECK_PAD } : undefined}>Item</span>
              <span style={{ textAlign: "center" }}>Qty</span>
              {isInternal && <span style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>Unit cost</span>}
              <span style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>Unit sell</span>
              <span style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>Ext. sell</span>
              <span></span>
            </div>

            {/* line items */}
            {visible.map((it) => {
              /* Estimator bonuses: an automatic 5% / 2% line is a locked,
                 read-only row — no inputs, no actions, and it never reaches
                 the customer (the document filters it out server-side). */
              if (isBonusItem(it)) {
                const bonusExt = lineExtSellOf(it);
                const mono: CSSProperties = { fontFamily: "var(--font-mono)", fontVariantNumeric: "tabular-nums", textAlign: "right", fontSize: 12 };
                return (
                  <div
                    key={it.id}
                    className="est-row est-row-bonus"
                    data-bonus={it.bonus}
                    style={{
                      display: "grid",
                      gridTemplateColumns: cols,
                      gap: 10,
                      padding: "12px 20px",
                      fontSize: 13,
                      alignItems: "center",
                      borderTop: "1px solid #f5f6f8",
                      color: "#8c919c",
                      background: "#f7f8fa",
                    }}
                  >
                    {/* #357: no checkbox here, but line up under "Item" with the rows that have one. */}
                    <div style={{ minWidth: 0, ...(p.onToggleLineSelected ? { paddingLeft: LINE_CHECK_PAD } : null) }}>
                      <div style={{ lineHeight: 1.3 }}>
                        <span aria-hidden="true" style={{ marginRight: 6 }}>{"\u{1F512}"}</span>
                        {it.desc}
                      </div>
                      <div style={{ fontSize: 10.5, marginTop: 2, letterSpacing: ".02em" }}>Internal {"\u2014"} never shown to the customer</div>
                    </div>
                    <span style={{ textAlign: "center", fontFamily: "var(--font-mono)", fontVariantNumeric: "tabular-nums" }}>{it.qty}</span>
                    {isInternal && <span style={mono}>{fmt(it.cost)}</span>}
                    <span style={mono}>{fmt(it.price)}</span>
                    <span style={{ ...mono, fontWeight: 600 }}>{fmt(bonusExt)}</span>
                    {p.bonusControls && p.onSetBonusRemoved && (it.bonus === "package" || it.bonus === "estimator") ? (
                      <span className="est-actions" style={{ display: "inline-flex", justifyContent: "flex-end" }}>
                        <button
                          type="button"
                          className="est-action-btn"
                          disabled={p.bonusControls === "locked"}
                          onClick={() => p.onSetBonusRemoved?.(it.bonus as BonusKind, true)}
                          aria-label={it.bonus === "package" ? "Remove package bonus" : "Remove estimator bonus"}
                          title={p.bonusControls === "locked" ? REVISE_FIRST : `Remove this bonus — the customer's price drops by ${fmt(bonusExt)}`}
                          style={p.bonusControls === "locked" ? { ...ACTION_BTN, cursor: "not-allowed", opacity: 0.45 } : ACTION_BTN}
                        >
                          {"\u2715"}
                        </button>
                      </span>
                    ) : (
                      <span></span>
                    )}
                  </div>
                );
              }
              const hasComment = !!(it.comment && it.comment.trim());
              const showInternal = isInternal && !!(it.internalNote && it.internalNote.trim());
              /* #143: a vendor line renders from its RECORD, not from the
                 stamped desc, so flipping Single/Itemized needs no re-entry.
                 Terms and notes ride in the amber INTERNAL box — the same
                 vehicle as internalNote, which the customer document has no
                 code path for, so they cannot leak. */
              const vq = it.vendorQuoteId
                ? p.vendorQuotes.find((v) => v.id === it.vendorQuoteId)
                : undefined;
              const lineDesc = vq
                ? vq.vendor + " \u00b7 " + vq.quoteNumber + " \u2014 " + vq.description
                : it.desc;
              const vqTerms = (vq?.terms || "").trim();
              const vqNotes = (vq?.notes || "").trim();
              const att = vq?.attachment;
              // In-memory first so the link works BEFORE the first save —
              // the data-URL when Blob is off, this page's object-URL when the
              // file went straight to Blob; the authenticated proxy once the
              // estimate has an id to look the record up by.
              const attPreview = vq ? p.vendorPreviews[vq.id] : undefined;
              const attHref = att
                ? att.dataUrl ||
                  attPreview ||
                  (p.savedQuoteId && vq
                    ? `/api/vendor-quote-attachments/${encodeURIComponent(p.savedQuoteId)}/${encodeURIComponent(vq.id)}`
                    : null)
                : null;
              const ext = lineExtSellOf(it);
              const kpStar = keyProductStar(sec, it);
              const lineMarkup = it.qty * it.cost > 0 ? (ext - it.qty * it.cost) / (it.qty * it.cost) : 0;
              /* #269: a labor line from a stored group reopens the Labor
                 configurator — its description and an Edit link, like a
                 vendor line. A labor line added before #269 has no draft to
                 reopen, so it only says so. */
              const laborEditable = isInternal && !p.uiRepriceLock && !!p.onEditLabor && isLaborLineEditable(sec, it);
              const openLabor = (e: { detail: number }) => {
                // Opens on the FIRST click only — a double-click's second
                // click must not reopen or land on the modal (labor-modal.tsx
                // swallows it there too).
                if (e.detail > 1) return;
                if (laborEditable && it.laborGroup) p.onEditLabor?.(it.laborGroup);
              };
              /* #274: a track line reopens the track configurator the same
                 way — its description or ✎, first click only. */
              const trackEditable = isInternal && !p.uiRepriceLock && !!p.onEditTrack && !!it.track;
              /* #373: a pipe or lineset line reopens its configurator the same way. */
              const riggingEditable = isInternal && !p.uiRepriceLock && !!p.onEditRigging && !!it.rigging;
              /* #292: a curtain line reopens the curtain configurator through
                 the same description click (openLine) and its own ✎ — a line
                 is never both a track and a curtain. */
              const curtainEditable = isInternal && !p.uiRepriceLock && !!p.onEditCurtain && !!it.curtain;
              /* #368: on a sent estimate those three configurators stay shut until it is revised — a disabled ✎
                 says why. */
              const configLocked =
                isInternal && !!p.uiRepriceLock && ((!!p.onEditLabor && isLaborLineEditable(sec, it)) || (!!p.onEditTrack && !!it.track) || (!!p.onEditRigging && !!it.rigging) || (!!p.onEditCurtain && !!it.curtain));
              /* #312: a hand-entered custom part reopens the Custom part form,
                 pre-filled, through the same description click and its own ✎. */
              const customEditable = isInternal && !!p.onEditCustom && isCustomLineEditable(it);
              const openTrack = (e: { detail: number }) => {
                if (e.detail > 1) return;
                if (trackEditable) p.onEditTrack?.(it.id);
                else if (riggingEditable) p.onEditRigging?.(it.id);
                else if (curtainEditable) p.onEditCurtain?.(it.id);
                else if (customEditable) p.onEditCustom?.(it.id);
              };
              const lineEditable = laborEditable || trackEditable || riggingEditable || curtainEditable || customEditable;
              const openLine = laborEditable ? openLabor : openTrack;
              /* #366: this line's Project discount editor, opened from its chip / "% project" — an inline row under the
                 line (the card clips overflow, so never a floating popover). */
              const discountSku = isInternal && p.projectDiscounts && p.onSetProjectDiscount ? discountSkuOf(it) : "";
              const discountPanel =
                discountSku && discountFor === it.id ? (
                  <div style={{ display: "flex", justifyContent: "flex-end", padding: "0 20px 12px" }}>
                    <div
                      role="dialog"
                      aria-label={`Project discount for ${it.desc}`}
                      style={{ width: 280, background: "#fff", border: "1px solid #e4e7ec", borderRadius: 10, padding: 12, boxShadow: "0 4px 14px rgba(22,24,29,.08)" }}
                    >
                      <ProjectDiscountEditor
                        sku={discountSku}
                        label={it.desc || discountSku}
                        entry={p.projectDiscounts?.[discountSku]}
                        normalCost={normalCostOf(it)}
                        hits={p.projectDiscountLines ? p.projectDiscountLines(discountSku) : 1}
                        onSave={(v, note) => p.onSetProjectDiscount?.(discountSku, v, note)}
                        onRemove={() => p.onRemoveProjectDiscount?.(discountSku)}
                        onClose={() => setDiscountFor(null)}
                      />
                    </div>
                  </div>
                ) : null;
              return (
                <Fragment key={it.id}>
                <div
                  className={"est-row" + (kpStar === "on" ? " est-row-kp" : "")}
                  style={{
                    display: "grid",
                    gridTemplateColumns: cols,
                    gap: 10,
                    padding: "12px 20px",
                    fontSize: 13,
                    alignItems: "center",
                    borderTop: "1px solid #f5f6f8",
                  }}
                >
                  <div style={{ minWidth: 0, display: "flex", gap: LINE_CHECK_GAP, alignItems: "flex-start" }}>
                    {p.onToggleLineSelected && isMovableLine(it) && (
                      <input
                        type="checkbox"
                        checked={!!p.selectedLines?.has(it.id)}
                        disabled={p.lineSelectDisabled}
                        onChange={() => p.onToggleLineSelected?.(it.id)}
                        aria-label={`Select ${it.desc}`}
                        title="Select to move"
                        style={{ width: LINE_CHECK_SIZE, height: LINE_CHECK_SIZE, margin: "2px 0 0", flexShrink: 0, accentColor: "var(--accent)" }}
                      />
                    )}
                    {/* #357: a line that can't move (a bonus line) keeps the checkbox's room, so its description lines up. */}
                    {p.onToggleLineSelected && !isMovableLine(it) && <span aria-hidden="true" data-line-check-pad="" style={{ width: LINE_CHECK_SIZE, flexShrink: 0 }} />}
                    <div style={{ minWidth: 0, flex: 1 }}>
                    <div
                      title={laborEditable ? lineDesc + " — click to edit this labor" : trackEditable ? lineDesc + " — click to edit this track" : riggingEditable ? lineDesc + " — click to edit this " + (it.rigging?.kind === "lineset" ? "lineset" : it.rigging?.kind === "strip" ? "connector strip" : "pipe") : curtainEditable ? lineDesc + " — click to edit this curtain" : customEditable ? lineDesc + " — click to edit this custom part" : lineDesc}
                      onClick={lineEditable ? openLine : undefined}
                      style={{
                        lineHeight: 1.3,
                        display: "-webkit-box",
                        WebkitLineClamp: 2,
                        WebkitBoxOrient: "vertical",
                        overflow: "hidden",
                        cursor: lineEditable ? "pointer" : undefined,
                      }}
                    >
                      {lineDesc}
                      {it.link && (
                        <a href={it.link} target="_blank" rel="noreferrer" onClick={(event) => event.stopPropagation()} title="Open product link" style={{ display: "inline-flex", marginLeft: 7, color: "var(--accent)", textDecoration: "none", fontSize: 12 }}>↗</a>
                      )}
                      {!!it.custom && (
                        <span
                          style={{
                            fontSize: 9.5,
                            fontWeight: 700,
                            color: "#5b616e",
                            background: "#eceef2",
                            padding: "1px 6px",
                            borderRadius: 4,
                            letterSpacing: ".04em",
                            marginLeft: 6,
                          }}
                        >
                          CUSTOM
                        </span>
                      )}
                      {!!it.curtain && (
                        <span
                          style={{
                            fontSize: 9.5,
                            fontWeight: 700,
                            color: "#fff",
                            background: "var(--accent)",
                            padding: "1px 6px",
                            borderRadius: 4,
                            letterSpacing: ".04em",
                            marginLeft: 6,
                          }}
                        >
                          CURTAIN
                        </span>
                      )}
                      {!!it.track && (
                        <span
                          style={{
                            fontSize: 9.5,
                            fontWeight: 700,
                            color: "#fff",
                            background: "var(--accent)",
                            padding: "1px 6px",
                            borderRadius: 4,
                            letterSpacing: ".04em",
                            marginLeft: 6,
                          }}
                        >
                          TRACK
                        </span>
                      )}
                      {!!it.rigging && (
                        <span style={{ fontSize: 9.5, fontWeight: 700, color: "#fff", background: "var(--accent)", padding: "1px 6px", borderRadius: 4, letterSpacing: ".04em", marginLeft: 6 }}>
                          {it.rigging.kind === "lineset" ? "LINESET" : it.rigging.kind === "strip" ? "STRIP" : "PIPE"}
                        </span>
                      )}
                      {!!it.labor && (
                        <span
                          title={
                            isInternal && !laborEditable
                              ? "Added before labor editing — remove and re-add to change"
                              : undefined
                          }
                          style={{
                            fontSize: 9.5,
                            fontWeight: 700,
                            color: "#3155a8",
                            background: "#e9eefb",
                            padding: "1px 6px",
                            borderRadius: 4,
                            letterSpacing: ".04em",
                            marginLeft: 6,
                          }}
                        >
                          LABOR
                        </span>
                      )}
                      {!!vq && (
                        <span
                          style={{
                            fontSize: 9.5,
                            fontWeight: 700,
                            color: ACCENT_INK,
                            background: ACCENT_SOFT,
                            padding: "1px 6px",
                            borderRadius: 4,
                            letterSpacing: ".04em",
                            marginLeft: 6,
                          }}
                        >
                          VENDOR
                        </span>
                      )}
                    </div>
                    <div
                      style={{
                        fontFamily: "var(--font-mono)",
                        fontSize: 10.5,
                        color: "#aab0bb",
                        marginTop: 2,
                      }}
                    >
                      {it.sku}
                    </div>
                    {!!vq && (
                      <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", marginTop: 4 }}>
                        {/* #144: every field on the quote is editable in place —
                            before this, changing a total or a quote number meant
                            deleting the line and re-entering the whole thing. */}
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation();
                            p.onEditVendor(vq.id);
                          }}
                          title="Edit this vendor quote"
                          style={{
                            fontFamily: "var(--font-ui)",
                            fontSize: 11,
                            fontWeight: 600,
                            color: "var(--accent)",
                            background: "transparent",
                            border: "none",
                            cursor: "pointer",
                            padding: 0,
                          }}
                        >
                          Edit
                        </button>
                        {attHref && (
                          <a
                            href={attHref}
                            download={att?.name || "vendor-quote"}
                            onClick={(event) => event.stopPropagation()}
                            style={{ fontSize: 11, fontWeight: 600, color: "var(--accent)", textDecoration: "none" }}
                          >
                            Download {att?.name || "quote file"}
                          </a>
                        )}
                        {vq.link && (
                          <a
                            href={vq.link}
                            target="_blank"
                            rel="noreferrer"
                            onClick={(event) => event.stopPropagation()}
                            style={{ fontSize: 11, fontWeight: 600, color: "var(--accent)", textDecoration: "none" }}
                          >
                            Vendor link
                          </a>
                        )}
                        {vq.includesFreight && (
                          <span style={{ fontSize: 10.5, color: "#8c919c" }}>Includes freight</span>
                        )}
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 10.5, color: "#aab0bb" }}>
                          Display
                          {(["single", "itemized"] as const).map((mode) => (
                            <button
                              key={mode}
                              type="button"
                              onClick={() => p.onSetVendorDisplay(vq.id, mode)}
                              style={{
                                fontFamily: "var(--font-ui)",
                                fontSize: 10.5,
                                fontWeight: 600,
                                padding: "2px 8px",
                                borderRadius: 5,
                                cursor: "pointer",
                                border: "1px solid " + (vq.display === mode ? "var(--accent)" : "#e4e7ec"),
                                background: vq.display === mode ? ACCENT_SOFT : "#fff",
                                color: vq.display === mode ? ACCENT_INK : "#8c919c",
                              }}
                            >
                              {mode === "single" ? "Single line" : "Itemized"}
                            </button>
                          ))}
                        </span>
                      </div>
                    )}
                    {!!vq && vq.display === "itemized" && vq.lines.length > 0 && (
                      /* Unpriced sub-rows: the cost stays on the parent line. */
                      <div style={{ marginTop: 5, paddingLeft: 12, borderLeft: "2px solid #eef0f3" }}>
                        {vq.lines.map((line) => (
                          <div
                            key={line.id}
                            style={{ fontSize: 11.5, color: "#5b616e", lineHeight: 1.5 }}
                          >
                            <span style={{ fontFamily: "var(--font-mono)", color: "#aab0bb", marginRight: 7 }}>
                              {line.qty} {line.unit}
                            </span>
                            {line.description}
                          </div>
                        ))}
                      </div>
                    )}
                    {hasComment && (
                      <div style={{ fontSize: 11, color: "#5b616e", marginTop: 3, lineHeight: 1.35 }}>
                        {it.comment}
                      </div>
                    )}
                    {showInternal && (
                      <div
                        style={{
                          fontSize: 10.5,
                          color: "#8a6d1f",
                          background: "#fbf3dd",
                          border: "1px solid #f0e2bd",
                          borderRadius: 5,
                          padding: "3px 8px",
                          marginTop: 4,
                          lineHeight: 1.35,
                        }}
                      >
                        <span style={{ fontWeight: 700, letterSpacing: ".04em" }}>INTERNAL</span> ·{" "}
                        {it.internalNote}
                      </div>
                    )}
                    {isInternal && !!vq && (vqTerms || vqNotes) && (
                      <div
                        style={{
                          fontSize: 10.5,
                          color: "#8a6d1f",
                          background: "#fbf3dd",
                          border: "1px solid #f0e2bd",
                          borderRadius: 5,
                          padding: "3px 8px",
                          marginTop: 4,
                          lineHeight: 1.35,
                        }}
                      >
                        <span style={{ fontWeight: 700, letterSpacing: ".04em" }}>INTERNAL</span>
                        {vqTerms && <span> · Terms: {vqTerms}</span>}
                        {vqNotes && <span> · Notes: {vqNotes}</span>}
                      </div>
                    )}
                    </div>
                  </div>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 3,
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => p.onDec(it.id)}
                      style={{
                        width: 22,
                        height: 22,
                        border: "1px solid #e4e7ec",
                        background: "#fff",
                        borderRadius: 6,
                        color: "#5b616e",
                        fontSize: 14,
                        lineHeight: 1,
                        cursor: "pointer",
                        padding: 0,
                      }}
                    >
                      –
                    </button>
                    <TypedField
                      className="est-input"
                      shown={String(it.qty)}
                      onCommit={(v) => p.onSetQty(it.id, v)}
                      aria-label={`Quantity for ${it.desc}`}
                      style={{
                        width: 42,
                        height: 24,
                        textAlign: "center",
                        border: "1px solid #e4e7ec",
                        borderRadius: 6,
                        fontSize: 12.5,
                        color: "#16181d",
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => p.onInc(it.id)}
                      style={{
                        width: 22,
                        height: 22,
                        border: "1px solid #e4e7ec",
                        background: "#fff",
                        borderRadius: 6,
                        color: "#5b616e",
                        fontSize: 14,
                        lineHeight: 1,
                        cursor: "pointer",
                        padding: 0,
                      }}
                    >
                      +
                    </button>
                  </div>
                  {isInternal && (
                    <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 2 }}>
                      <span
                        style={{
                          fontFamily: "var(--font-mono)",
                          fontVariantNumeric: "tabular-nums",
                          textAlign: "right",
                          color: "#aab0bb",
                          fontSize: 12,
                        }}
                      >
                        {fmt(it.cost)}
                      </span>
                      {/* #366: project discount — a chip on a discounted line (tooltip: normal → discounted cost · note),
                          a hover "% project" on a line that could carry one, and a parts chip on an assembly line. */}
                      {p.projectDiscounts && (() => {
                        const chip: CSSProperties = { fontFamily: "var(--font-ui)", fontSize: 9.5, fontWeight: 700, color: "#1f7a52", background: "#e6f4ec", border: "none", borderRadius: 4, padding: "1px 5px", letterSpacing: ".02em", whiteSpace: "nowrap", cursor: "pointer" };
                        const discParts = (it.components || []).filter((c) => typeof c.projectDiscountPct === "number");
                        if (discParts.length) {
                          // An assembly line: its PARTS carry the discount (edited from the Project discounts card).
                          const tip = discParts.map((c) => `${c.label || c.sku}: −${c.projectDiscountPct}% (normal ${fmt(normalCostOf(c))} → ${fmt(c.cost)})`).join("\n");
                          return (
                            <span data-project-discount="parts" title={`${tip}\nLine: normal ${fmt(normalCostOf(it))} → ${fmt(it.cost)}`} style={{ ...chip, cursor: "default" }}>
                              {discParts.length === 1 ? PROJECT_DISCOUNT_COPY.chip(discParts[0].projectDiscountPct!) : PROJECT_DISCOUNT_COPY.partsChip(discParts.length)}
                            </span>
                          );
                        }
                        if (!discountSku) return null;
                        const open = discountFor === it.id;
                        const pct = typeof it.projectDiscountPct === "number" ? it.projectDiscountPct : null;
                        const note = p.projectDiscounts[discountSku]?.note || "";
                        if (pct != null) {
                          return (
                            <button
                              type="button"
                              data-project-discount="chip"
                              aria-expanded={open}
                              onClick={() => setDiscountFor(open ? null : it.id)}
                              title={PROJECT_DISCOUNT_COPY.normal(normalCostOf(it), it.cost) + (note ? " · " + note : "")}
                              style={chip}
                            >
                              {PROJECT_DISCOUNT_COPY.chip(pct)}
                            </button>
                          );
                        }
                        if (!(normalCostOf(it) > 0)) return null;
                        return (
                          <button
                            type="button"
                            className="est-pd-trigger"
                            data-project-discount="trigger"
                            aria-expanded={open}
                            onClick={() => setDiscountFor(open ? null : it.id)}
                            title={PROJECT_DISCOUNT_COPY.triggerTitle}
                            style={{ fontFamily: "var(--font-ui)", fontSize: 10, fontWeight: 600, color: "#8c919c", background: "transparent", border: "none", padding: 0, cursor: "pointer", whiteSpace: "nowrap", ...(open ? { opacity: 1 } : null) }}
                          >
                            {PROJECT_DISCOUNT_COPY.lineTrigger}
                          </button>
                        );
                      })()}
                    </div>
                  )}
                  <div style={{ display: "flex", alignItems: "center", gap: 5, justifyContent: "flex-end" }}>
                    <TypedField
                      className="est-input"
                      shown={String(round2(it.price))}
                      onCommit={(v) => p.onSetPrice(it.id, v)}
                      aria-label={`Unit sell for ${it.desc}`}
                      style={{ width: "100%", maxWidth: 92, height: 24, textAlign: "right", border: "1px solid #e4e7ec", borderRadius: 6, fontFamily: "var(--font-mono)", fontVariantNumeric: "tabular-nums", fontSize: 11.5, color: "#5b616e" }}
                    />
                    <span title="Line markup" style={{ fontFamily: "var(--font-mono)", fontVariantNumeric: "tabular-nums", fontSize: 10, color: it.qty * it.cost > 0 ? markupColor(lineMarkup) : "#aab0bb", flexShrink: 0 }}>
                      {it.qty * it.cost > 0 ? Math.round(lineMarkup * 100) + "%" : "—"}
                    </span>
                  </div>
                  <TypedField
                    className="est-input"
                    shown={String(round2(ext))}
                    onCommit={(v) => p.onSetExtSell(it.id, v)}
                    aria-label={`Extended sell for ${it.desc}`}
                    style={{ width: "100%", boxSizing: "border-box", height: 24, textAlign: "right", border: "1px solid #e4e7ec", borderRadius: 6, fontFamily: "var(--font-mono)", fontVariantNumeric: "tabular-nums", fontSize: 11.5, color: "#5b616e", fontWeight: 600 }}
                  />
                  {/* One actions cell instead of three separate grid columns —
                      ×/↑/↓ used to spill past the old 22px column and wrap
                      onto a second grid row. Subdued until the row is
                      hovered so the numbers read first. */}
                  <div className="est-actions" style={{ display: "inline-flex", alignItems: "center", justifyContent: "flex-end", gap: 1 }}>
                    {laborEditable && (
                      <button type="button" className="est-action-btn" onClick={openLabor} title="Edit labor — reopens the configurator for every line this labor added" aria-label={`Edit labor for ${it.desc}`} style={ACTION_BTN}>✎</button>
                    )}
                    {trackEditable && (
                      <button type="button" className="est-action-btn" onClick={openTrack} title="Edit track — reopens the track configurator" aria-label={`Edit track for ${it.desc}`} style={ACTION_BTN}>✎</button>
                    )}
                    {riggingEditable && (
                      <button type="button" className="est-action-btn" onClick={openTrack} title="Edit — reopens the configurator" aria-label={`Edit ${it.desc}`} style={ACTION_BTN}>✎</button>
                    )}
                    {curtainEditable && (
                      <button type="button" className="est-action-btn" onClick={openLine} title="Edit curtain — reopens the curtain configurator" aria-label={`Edit curtain ${it.desc}`} style={ACTION_BTN}>✎</button>
                    )}
                    {customEditable && (
                      <button type="button" className="est-action-btn" onClick={openLine} title="Edit custom part — reopens the Custom part form" aria-label={`Edit custom part ${it.desc}`} style={ACTION_BTN}>✎</button>
                    )}
                    {configLocked && (
                      <button type="button" className="est-action-btn" disabled title={p.uiRepriceLock} aria-label={`Edit ${it.desc} — ${p.uiRepriceLock}`} style={{ ...ACTION_BTN, cursor: "not-allowed", opacity: 0.45 }}>✎</button>
                    )}
                    {kpStar !== "none" && !bomOnly && (
                      <button
                        type="button"
                        className="est-action-btn"
                        onClick={() => p.onToggleKeyProduct(it.id)}
                        disabled={kpStar === "full" || kpStar === "dupSku"}
                        aria-pressed={kpStar === "on"}
                        aria-label="Key product — featured in the narrative"
                        title={
                          kpStar === "on"
                            ? "Key product — featured in the narrative"
                            : kpStar === "full"
                            ? `Up to ${MAX_KEY_PRODUCTS} key products per system`
                            : kpStar === "dupSku"
                            ? "This part is already a key product on another line"
                            : "Mark as a key product — feature it in the narrative"
                        }
                        style={{ ...ACTION_BTN, color: kpStar === "on" ? "var(--accent)" : ACTION_BTN.color, cursor: kpStar === "full" || kpStar === "dupSku" ? "not-allowed" : "pointer" }}
                      >
                        {kpStar === "on" ? "★" : "☆"}
                      </button>
                    )}
                    {p.onMoveLine && isMovableLine(it) && (
                      <button type="button" className="est-action-btn" onClick={() => p.onMoveLine?.(it.id)} disabled={p.lineSelectDisabled} title="Move to another system…" aria-label={`Move ${it.desc} to another system`} style={p.lineSelectDisabled ? { ...ACTION_BTN, cursor: "default", opacity: 0.4 } : ACTION_BTN}>⇄</button>
                    )}
                    <button type="button" className="est-action-btn" onClick={() => p.onMoveItem(it.id, -1)} title="Move line up" style={ACTION_BTN}>↑</button>
                    <button type="button" className="est-action-btn" onClick={() => p.onMoveItem(it.id, 1)} title="Move line down" style={ACTION_BTN}>↓</button>
                    <button
                      type="button"
                      className="est-x est-action-btn"
                      onClick={() => p.onRemoveItem(it.id)}
                      title="Remove"
                      style={{ ...ACTION_BTN, color: "#c4c9d2", fontSize: 15 }}
                    >
                      ×
                    </button>
                  </div>
                </div>
                {discountPanel}
                </Fragment>
              );
            })}

            {p.bonusControls && p.onSetBonusRemoved && removedBonusKinds(sec).map((kind) => (
              <div
                key={"bonus-removed-" + kind}
                className="est-row est-row-bonus"
                data-bonus-removed={kind}
                style={{ display: "flex", alignItems: "center", gap: 10, padding: "12px 20px", fontSize: 13, borderTop: "1px solid #f5f6f8", color: "#8c919c", background: "#f7f8fa" }}
              >
                <span style={{ flex: 1, minWidth: 0 }}>{kind === "package" ? "Package bonus removed" : "Estimator bonus removed"}</span>
                <button
                  type="button"
                  className="est-action-btn"
                  disabled={p.bonusControls === "locked"}
                  onClick={() => p.onSetBonusRemoved?.(kind, false)}
                  title={p.bonusControls === "locked" ? REVISE_FIRST : undefined}
                  style={{
                    ...ACTION_BTN,
                    width: "auto",
                    padding: "0 6px",
                    whiteSpace: "nowrap",
                    fontSize: 12,
                    color: "#5b6170",
                    ...(p.bonusControls === "locked" ? { cursor: "not-allowed", opacity: 0.45 } : null),
                  }}
                >
                  Add back
                </button>
              </div>
            ))}

            {p.bonusNotFigured && (
              <div
                role="status"
                data-bonus-not-figured=""
                style={{ padding: "8px 20px", fontSize: 11.5, color: "#b06a00", background: "#fff8ec", borderTop: "1px solid #f5f6f8" }}
              >
                Bonus not figured {"\u2014"} check line costs
              </div>
            )}

            {/* freight line */}
            {secFreight > 0 && (
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: cols,
                  gap: 10,
                  padding: "10px 20px",
                  fontSize: 13,
                  alignItems: "center",
                  borderTop: "1px solid #f5f6f8",
                  background: "#fbfbfc",
                }}
              >
                <div style={{ color: "#5b616e" }}>Freight &amp; delivery</div>
                <span></span>
                {isInternal && <span></span>}
                <span></span>
                <span
                  style={{
                    fontFamily: "var(--font-mono)",
                    fontVariantNumeric: "tabular-nums",
                    textAlign: "right",
                    fontWeight: 600,
                    color: "#5b616e",
                  }}
                >
                  {fmt(secFreight)}
                </span>
                <span></span>
              </div>
            )}
          </div>

          {/* add part */}
          <div style={{ borderTop: "1px solid #f3f4f7", padding: "11px 20px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 18, flexWrap: "wrap", rowGap: 8 }}>
              {/* Only the open method reads as accented; with nothing open the
                  catalog stays the highlighted default, as in the prototype. */}
              {addBtn("+ Add part from catalog", handleToggleCatalog, openMethod === "catalog" || openMethod === null)}
              {addBtn("+ Configure curtain", p.onToggleCurtain, openMethod === "curtain")}
              {addBtn("+ Configure track", p.onToggleTrack, openMethod === "track")}
              {addBtn("+ Configure pipe", p.onTogglePipe, openMethod === "pipe")}
              {addBtn("+ Configure lineset", p.onToggleLineset, openMethod === "lineset")}
              {addBtn("+ Configure connector strip", p.onToggleStrip, openMethod === "strip")}
              {addBtn("+ Add assembly", p.onToggleFixture, openMethod === "fixture")}
              {!p.boxSale && addBtn("+ Configure labor", p.onToggleLabor, openMethod === "labor")}
              {addBtn("+ Build custom part", handleToggleCustom, openMethod === "custom")}
              {addBtn("+ Vendor quote", p.onToggleVendor, openMethod === "vendor")}
              {/* Phase 2a: done with this system — mark it built and fold it away. */}
              <button
                type="button"
                onClick={p.onMarkBuilt}
                title="Mark this system built and collapse it — any later edit clears built"
                style={{
                  marginLeft: "auto",
                  fontFamily: "var(--font-ui)",
                  fontSize: 12,
                  fontWeight: 600,
                  color: p.built ? "#1f8a5b" : "#5b616e",
                  background: "#fff",
                  border: "1px solid #e4e7ec",
                  borderRadius: 7,
                  padding: "4px 10px",
                  cursor: "pointer",
                }}
              >
                {"✓ Mark built & collapse"}
              </button>
            </div>

            {/* An import outlives its panel: the file is read and resolved
                against the catalog over the wire, and opening any other input
                method closes the panel while that is still in flight. The
                outcome — "Import failed; nothing was added" above all — has to
                land somewhere the user can still see it, so it stands here
                until dismissed or until the catalog panel is reopened. */}
            {customSavedNote && (
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 9 }}>
                <span role="status" style={{ fontSize: 12, color: "#1f7a52" }}>{customSavedNote}</span>
                <button
                  type="button"
                  onClick={() => setCustomSavedNote("")}
                  title="Dismiss"
                  style={{ border: 0, background: "none", cursor: "pointer", fontSize: 12, color: "#aab0bb", padding: 0, lineHeight: 1 }}
                >
                  ✕
                </button>
              </div>
            )}
            {!p.catalogOpen && importMessage && (
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 9 }}>
                <span role="status" style={{ fontSize: 12, color: importMsgColor(importMessage) }}>{importMessage}</span>
                <button
                  type="button"
                  onClick={() => setImportMessage("")}
                  title="Dismiss"
                  style={{ border: 0, background: "none", cursor: "pointer", fontSize: 12, color: "#aab0bb", padding: 0, lineHeight: 1 }}
                >
                  ✕
                </button>
              </div>
            )}

            {/* #143: the CSV importer belongs with the catalog parts it adds —
                it is no longer a separately openable input method, so it rides
                inside this panel rather than beside it. */}
            {p.catalogOpen && (
              <>
                <CatalogPicker onAdd={p.onAddPart} onClose={handleToggleCatalog} />
                <div style={{ marginTop: 11, background: "#fafbfc", border: "1px solid #eef0f3", borderRadius: 10, padding: "15px 16px" }}>
                  <div style={{ fontSize: 11, fontWeight: 600, color: "#9aa0ab", letterSpacing: ".05em", textTransform: "uppercase" }}>Import catalog parts from CSV</div>
                  <div style={{ marginTop: 5, fontSize: 12, color: "#777d88" }}>Batch-add parts instead of picking them one at a time. For a catalog part a SKU and quantity are enough: description, unit, cost, and sell come from the catalog unless the file gives its own. A row with no SKU lands as a custom part and needs a description, unit cost, unit sell, and an optional product link.</div>
                  <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 12, flexWrap: "wrap" }}>
                    <label style={{ display: "inline-flex", alignItems: "center", borderRadius: 7, padding: "8px 13px", background: "var(--accent)", color: "#fff", fontSize: 12.5, fontWeight: 600, cursor: "pointer" }}>
                      Select CSV file
                      <input
                        type="file"
                        accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain"
                        style={{ display: "none" }}
                        onChange={(event) => {
                          const input = event.currentTarget;
                          const file = input.files?.[0];
                          if (!file) return;
                          // readCsvFile, not file.text(): Excel saves UTF-16 and Windows-1252 too.
                          readCsvFile(file).then(async (text) => {
                            const result = parseMaterialCsv(text);
                            input.value = "";
                            if (!result.items.length) {
                              setImportMessage(summarizeCsvErrors(result.errors) || "No material rows found in that file.");
                              return;
                            }
                            setImportMessage("Importing\u2026");
                            const skipped = result.errors.length ? `; ${result.errors.length} row${result.errors.length === 1 ? "" : "s"} skipped` : "";
                            try {
                              const { fromCatalog, custom } = await p.onImportMaterials(result.items);
                              const n = fromCatalog + custom;
                              setImportMessage(`${n} material${n === 1 ? "" : "s"} added (${fromCatalog} priced from catalog, ${custom} custom)${skipped}.`);
                            } catch {
                              setImportMessage(`Import failed; nothing was added${skipped}.`);
                            }
                          }).catch(() => {
                            input.value = "";
                            setImportMessage("Could not read that file.");
                          });
                        }}
                      />
                    </label>
                    <a download="quartzite-catalog-import-example.csv" href={`data:text/csv;charset=utf-8,${encodeURIComponent(MATERIAL_CSV_TEMPLATE)}`} style={{ fontSize: 12.5, fontWeight: 600, color: "var(--accent)", textDecoration: "none" }}>Download example CSV</a>
                    {importMessage && <span role="status" style={{ fontSize: 12, color: importMsgColor(importMessage) }}>{importMessage}</span>}
                  </div>
                </div>
              </>
            )}

            {/* ===== custom part portal ===== */}
            {p.customOpen && (
              <div
                style={{
                  marginTop: 11,
                  background: "#fafbfc",
                  border: "1px solid #eef0f3",
                  borderRadius: 10,
                  padding: "15px 16px",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    marginBottom: 13,
                  }}
                >
                  <span
                    style={{
                      fontSize: 11,
                      fontWeight: 600,
                      color: "#9aa0ab",
                      letterSpacing: ".05em",
                      textTransform: "uppercase",
                    }}
                  >
                    {p.customEditing ? "Edit custom part" : "Custom part"}
                  </span>
                  <span style={{ fontSize: 11, color: "#aab0bb" }}>
                    Not in catalog — entered for this quote
                  </span>
                </div>

                <div style={{ marginBottom: 12 }}>
                  <label style={LBL}>Description</label>
                  <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                    <input className="est-field" value={cd.desc} onChange={(e) => p.onSetCustomDraft("desc", e.target.value)} placeholder="e.g. Custom-fabricated motor mounting bracket" style={{ ...PORTAL_FIELD, flex: 1, fontFamily: "var(--font-ui)", fontSize: 13, padding: "8px 10px" }} />
                    {!showLink && addBtn("+ Link", () => setLinkRevealed(true))}
                  </div>
                  {showLink && (
                    <input className="est-field" type="url" value={cd.link} onChange={(e) => p.onSetCustomDraft("link", e.target.value)} placeholder="Product link (optional)" title="Optional vendor or product page" style={{ ...PORTAL_FIELD, fontFamily: "var(--font-ui)", fontSize: 12, marginTop: 8 }} />
                  )}
                </div>

                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "1.3fr .8fr .6fr 1fr 1fr",
                    gap: 10,
                    alignItems: "end",
                  }}
                >
                <div>
                  <label style={LBL}>Part no. / SKU</label>
                    <input
                      className="est-input est-field"
                      value={cd.sku}
                      onChange={(e) => p.onSetCustomDraft("sku", e.target.value)}
                      placeholder="CUSTOM-001"
                      style={PORTAL_FIELD}
                    />
                  </div>
                  <div>
                    <label style={LBL}>Manufacturer</label>
                    <input className="est-input est-field" value={cd.manufacturer} onChange={(e) => p.onSetCustomDraft("manufacturer", e.target.value)} placeholder="ETC" style={PORTAL_FIELD} />
                  </div>
                  <div>
                    <label style={LBL}>MFR P/N</label>
                    <input className="est-input est-field" value={cd.manufacturerPartNumber} onChange={(e) => p.onSetCustomDraft("manufacturerPartNumber", e.target.value)} placeholder="7060A" style={PORTAL_FIELD} />
                  </div>
                  <div>
                    <label style={LBL}>Unit</label>
                    <input
                      className="est-input est-field"
                      value={cd.unit}
                      onChange={(e) => p.onSetCustomDraft("unit", e.target.value)}
                      placeholder="ea"
                      style={PORTAL_FIELD}
                    />
                  </div>
                  <div>
                    <label style={LBL}>Qty</label>
                    <input
                      className="est-input est-field"
                      value={cd.qty}
                      onChange={(e) => p.onSetCustomDraft("qty", e.target.value)}
                      placeholder="1"
                      style={{ ...PORTAL_FIELD, textAlign: "right" }}
                    />
                  </div>
                  <div>
                    <label style={LBL}>Unit cost</label>
                    <div style={{ position: "relative" }}>
                      <span
                        style={{
                          position: "absolute",
                          left: 9,
                          top: "50%",
                          transform: "translateY(-50%)",
                          fontFamily: "var(--font-mono)",
                          fontSize: 12,
                          color: "#aab0bb",
                        }}
                      >
                        $
                      </span>
                      <input
                        className="est-input est-field"
                        value={cd.cost}
                        onChange={(e) => p.onSetCustomDraft("cost", e.target.value)}
                        placeholder="0.00"
                        style={{ ...PORTAL_FIELD, textAlign: "right" }}
                      />
                    </div>
                  </div>
                  <div>
                    <label style={LBL}>
                      Unit sell
                      {cd.priceAuto && cdPrice > 0 && (
                        <span style={{ marginLeft: 6, fontWeight: 400, textTransform: "none", letterSpacing: 0, color: "#9aa0ab" }}>{`Auto · ${Math.round(CUSTOM_PART_MARKUP * 100)}% markup`}</span>
                      )}
                    </label>
                    <div style={{ position: "relative" }}>
                      <span
                        style={{
                          position: "absolute",
                          left: 9,
                          top: "50%",
                          transform: "translateY(-50%)",
                          fontFamily: "var(--font-mono)",
                          fontSize: 12,
                          color: "#aab0bb",
                        }}
                      >
                        $
                      </span>
                      <input
                        className="est-input est-field"
                        value={cd.price}
                        onChange={(e) => p.onSetCustomDraft("price", e.target.value)}
                        placeholder="0.00"
                        style={{ ...PORTAL_FIELD, textAlign: "right" }}
                      />
                    </div>
                  </div>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 10 }}>
                  <label style={{ ...LBL, margin: 0 }}>Price good through</label>
                  <input type="date" className="est-input est-field" value={cd.priceGoodThrough} onChange={(e) => p.onSetCustomDraft("priceGoodThrough", e.target.value)} style={{ ...PORTAL_FIELD, width: 150 }} />
                </div>

                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 14,
                    marginTop: 14,
                    paddingTop: 13,
                    borderTop: "1px solid #eef0f3",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 20 }}>
                    <div>
                      <span
                        style={{
                          fontSize: 10,
                          color: "#aab0bb",
                          textTransform: "uppercase",
                          letterSpacing: ".04em",
                        }}
                      >
                        Ext. price
                      </span>
                      <div
                        style={{
                          fontFamily: "var(--font-mono)",
                          fontSize: 14,
                          fontWeight: 600,
                          color: "#16181d",
                        }}
                      >
                        {fmt(cdPrice * cdQty)}
                      </div>
                    </div>
                    <div>
                      <span
                        style={{
                          fontSize: 10,
                          color: "#aab0bb",
                          textTransform: "uppercase",
                          letterSpacing: ".04em",
                        }}
                      >
                        Markup
                      </span>
                      <div
                        style={{
                          fontFamily: "var(--font-mono)",
                          fontSize: 14,
                          fontWeight: 600,
                          color: cdCost > 0 ? markupColor(cdMarkup) : "#aab0bb",
                        }}
                      >
                        {cdPrice > 0 && cdCost > 0 ? Math.round(cdMarkup * 100) + "%" : "—"}
                      </div>
                    </div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 9, flexWrap: "wrap" }}>
                    <button
                      type="button"
                      onClick={handleToggleCustom}
                      style={{
                        fontFamily: "var(--font-ui)",
                        fontSize: 12.5,
                        fontWeight: 500,
                        color: "#8c919c",
                        background: "transparent",
                        border: "none",
                        cursor: "pointer",
                        padding: "8px 12px",
                      }}
                    >
                      Cancel
                    </button>
                    <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 11.5, color: "#6b7079", cursor: "pointer" }}>
                      <input type="checkbox" checked={!!cd.allowance} onChange={(e) => p.onSetCustomDraft("allowance", e.target.checked ? "1" : "")} />
                      Budget allowance
                    </label>
                    <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 11.5, color: cd.allowance ? "#c4c9d2" : "#6b7079", cursor: cd.allowance ? "not-allowed" : "pointer" }} title={cd.allowance ? "Allowances never enter the catalog" : "Save this part for future estimates"}>
                      <input type="checkbox" checked={!!cd.addToCatalog} disabled={!!cd.allowance} onChange={(e) => p.onSetCustomDraft("addToCatalog", e.target.checked ? "1" : "")} />
                      Add to catalog
                    </label>
                    {p.customError && (
                      <span role="alert" style={{ fontSize: 12, color: "#b4543a" }}>{p.customError}</span>
                    )}
                    <button
                      type="button"
                      onClick={handleAddCustom}
                      disabled={!cdValid || p.savingCustom}
                      style={{
                        fontFamily: "var(--font-ui)",
                        fontSize: 12.5,
                        fontWeight: 600,
                        border: "none",
                        borderRadius: 7,
                        padding: "8px 15px",
                        ...(cdValid && !p.savingCustom
                          ? { background: "var(--accent)", color: "#fff", cursor: "pointer" }
                          : { background: "#e7e9ee", color: "#aab0bb", cursor: "not-allowed" }),
                      }}
                    >
                      {p.savingCustom ? "Saving\u2026" : p.customEditing ? "Save changes" : "Add custom part"}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
