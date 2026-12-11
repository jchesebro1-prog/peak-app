"use client";

import type { CSSProperties } from "react";
import { fmt } from "./pricing";
import { stripQuantities, stripConnectorLabel } from "@/lib/rigging-config/connector-strip";
import { STRIP_TYPES_HOME, STRIP_TYPES_HREF, type StripType } from "@/lib/rigging-config/types";
import { RIGGING_TYPE_GONE, selectableTypes, stripBom, stripConfigFromDraft, type RiggingCatalog } from "./rigging-bom";
import { NoRiggingTypes, RiggingPartsTable, RiggingWarnings } from "./rigging-modal-ui";
import { TrackErrors } from "./track-modal";
import type { SpecItem, StripDraft } from "./types";
import { addBtnStyle, ConfigModal, FIELD, LBL, NUMFIELD, Stat, useSwallowOpeningDoubleClick } from "./est-ui";

/**
 * #385 — the connector strip configurator: type, label, length, connector,
 * connector count, circuits, quantity and a bracket spacing pre-filled from the
 * type. Reopened from a line (`editing`) it replaces the line in place at
 * today's prices; a line whose type was deleted opens read-only. `StripFields`
 * is shared with Design → Assemblies.
 */

export type StripSetter = (field: keyof StripDraft, val: string) => void;

const SUBTLE: CSSProperties = { color: "#c4c9d2", textTransform: "none", letterSpacing: 0, fontWeight: 500 };

export function StripFields({
  draft, types, onSet, disabled = false, hide = [], partDesc,
}: {
  draft: StripDraft;
  types: readonly StripType[];
  onSet: StripSetter;
  disabled?: boolean;
  /** Fields to leave out (Design → Assemblies hides `qty` and `label`). */
  hide?: readonly (keyof StripDraft)[];
  /** Catalog description of a connector SKU, for a connector with no label. */
  partDesc?: (sku: string) => string | undefined;
}) {
  const options = selectableTypes(types, draft.typeId);
  const current = types.find((t) => t.id === draft.typeId) || null;
  if (!options.length && !current && !disabled) return <NoRiggingTypes noun="connector strip" home={STRIP_TYPES_HOME} href={STRIP_TYPES_HREF} />;
  const shown = (f: keyof StripDraft) => !hide.includes(f);
  const connectors = current?.connectors ?? [];
  const spacing = current ? stripQuantities(stripConfigFromDraft(draft), current).outletSpacingIn : null;
  const changeType = (id: string) => {
    onSet("typeId", id);
    const next = types.find((t) => t.id === id);
    onSet("connectorSku", next?.connectors[0]?.sku || "");
    // A spacing typed for one type must not silently override the next type's default.
    onSet("bracketSpacing", "");
  };
  return (
    <fieldset disabled={disabled} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginBottom: 16 }}>
        <div>
          <label style={LBL}>Strip type <span style={SUBTLE}>· {STRIP_TYPES_HOME}</span></label>
          <select className="est-field" value={draft.typeId} onChange={(e) => changeType(e.target.value)} aria-label="Strip type" style={{ ...FIELD, background: "#fff", cursor: "pointer" }}>
            {!current && <option value={draft.typeId}>{disabled ? "Deleted type" : "Pick a type"}</option>}
            {options.map((t) => (
              <option key={t.id} value={t.id}>{t.name}{!t.active ? " (inactive)" : ""}</option>
            ))}
          </select>
        </div>
        {shown("label") && (
          <div>
            <label style={LBL}>Label <span style={SUBTLE}>· optional</span></label>
            <input className="est-field" value={draft.label} onChange={(e) => onSet("label", e.target.value)} placeholder="e.g. 1st electric" aria-label="Strip label" style={FIELD} />
          </div>
        )}
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 12, marginBottom: 16 }}>
        <div>
          <label style={LBL}>Length (ft)</label>
          <input className="est-input est-field" value={draft.length} onChange={(e) => onSet("length", e.target.value)} aria-label="Strip length (ft)" style={NUMFIELD} />
        </div>
        <div>
          <label style={LBL}>Connector</label>
          <select className="est-field" value={draft.connectorSku} onChange={(e) => onSet("connectorSku", e.target.value)} aria-label="Connector" style={{ ...FIELD, background: "#fff", cursor: "pointer" }}>
            {!connectors.some((c) => c.sku === draft.connectorSku) && <option value={draft.connectorSku}>{draft.connectorSku || "Pick a connector"}</option>}
            {connectors.map((c) => (
              <option key={c.sku} value={c.sku}>{stripConnectorLabel({ connectors }, c.sku, partDesc?.(c.sku))}</option>
            ))}
          </select>
        </div>
        <div>
          <label style={LBL}>Number of connectors</label>
          <input className="est-input est-field" value={draft.connectors} onChange={(e) => onSet("connectors", e.target.value)} aria-label="Number of connectors" style={NUMFIELD} />
        </div>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 12 }}>
        <div>
          <label style={LBL}>Circuits <span style={SUBTLE}>· optional</span></label>
          <input className="est-input est-field" value={draft.circuits} onChange={(e) => onSet("circuits", e.target.value)} aria-label="Circuits" style={NUMFIELD} />
        </div>
        {shown("qty") && (
          <div>
            <label style={LBL}>Quantity</label>
            <input className="est-input est-field" value={draft.qty} onChange={(e) => onSet("qty", e.target.value)} aria-label="Strip quantity" style={NUMFIELD} />
          </div>
        )}
        <div>
          <label style={LBL}>Bracket spacing (ft)</label>
          <input className="est-input est-field" value={draft.bracketSpacing} placeholder={current ? String(current.bracketSpacingFt) : ""} onChange={(e) => onSet("bracketSpacing", e.target.value)} aria-label="Bracket spacing (ft)" style={NUMFIELD} />
        </div>
      </div>
      {spacing != null && (
        <div style={{ marginTop: 10, fontSize: 12, color: "#6b7079" }}>Outlets about {Math.round(spacing * 10) / 10}″ apart</div>
      )}
    </fieldset>
  );
}

export default function StripModal({
  secName, draft, types, catalog, margin, editing = false, readOnly = null, onSet, onAdd, onClose, confirmClose,
}: {
  secName: string;
  draft: StripDraft;
  types: readonly StripType[];
  catalog: RiggingCatalog;
  margin: number | null | undefined;
  editing?: boolean;
  readOnly?: { components: SpecItem["components"]; cost: number; price: number } | null;
  onSet: StripSetter;
  onAdd: () => void;
  onClose: () => void;
  confirmClose?: () => boolean;
}) {
  const swallowOpeningDoubleClick = useSwallowOpeningDoubleClick();
  const current = types.find((t) => t.id === draft.typeId) || null;
  const bom = stripBom(stripConfigFromDraft(draft), current, catalog, margin);
  const noTypes = !readOnly && !selectableTypes(types, draft.typeId).length && !current;
  const valid = !readOnly && !noTypes && !bom.errors.length && bom.price > 0;
  const cost = readOnly ? readOnly.cost : bom.cost;
  const price = readOnly ? readOnly.price : bom.price;
  const partsCount = readOnly ? (readOnly.components || []).length : bom.rows.length;
  const errors = readOnly ? [RIGGING_TYPE_GONE] : noTypes || !draft.length.trim() || !draft.connectors.trim() ? [] : bom.errors;
  const partDesc = (sku: string) => (Object.prototype.hasOwnProperty.call(catalog.parts, sku) ? catalog.parts[sku]?.desc : undefined);

  return (
    <ConfigModal
      width={660}
      icon="┅"
      iconSize={16}
      title={editing ? "Edit connector strip" : "Configure connector strip"}
      sub={editing ? <>Updates this connector strip in {secName} · the line is rebuilt in place at today&rsquo;s catalog prices</> : <>Adds one connector strip line to {secName} · its parts come from the catalog and appear on the Review spreadsheet</>}
      onClose={onClose}
      confirmClose={confirmClose}
      footerLeft={
        <>
          <Stat label="Parts" value={partsCount > 0 ? String(partsCount) : "—"} />
          <Stat label="Cost" value={cost > 0 ? fmt(cost) : "—"} color="#8c919c" />
          <Stat label="Price · ext" value={price > 0 ? fmt(price) : "—"} size={14} weight={700} />
        </>
      }
      footerRight={<button type="button" onClick={onAdd} disabled={!valid} style={addBtnStyle(valid)}>{editing ? "Update connector strip" : "Add connector strip"}</button>}
    >
      <div onClickCapture={swallowOpeningDoubleClick}>
        {readOnly && (
          <div role="note" style={{ marginBottom: 16, padding: "9px 12px", borderRadius: 8, border: "1px solid #f1d4cc", background: "#fdf6f4", color: "#b4543a", fontSize: 12 }}>
            {RIGGING_TYPE_GONE} This line keeps its saved parts and price; to change it, add a new connector strip from another type and remove this one.
          </div>
        )}
        {noTypes ? <NoRiggingTypes noun="connector strip" home={STRIP_TYPES_HOME} href={STRIP_TYPES_HREF} /> : <StripFields draft={draft} types={types} onSet={onSet} disabled={!!readOnly} partDesc={partDesc} />}
        {!noTypes && <RiggingPartsTable bom={bom} stored={readOnly?.components} />}
        {!readOnly && <RiggingWarnings warnings={bom.warnings} />}
        {!readOnly && <TrackErrors errors={errors} />}
      </div>
    </ConfigModal>
  );
}
