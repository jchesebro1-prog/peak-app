"use client";

import { useState } from "react";
import { stripNameIsCustom } from "@/lib/rigging-config/strip-assembly";
import { stripConnectorLabel, stripDefaultName } from "@/lib/rigging-config/connector-strip";
import { STRIP_TYPES_HOME, type StripType } from "@/lib/rigging-config/types";
import type { FixtureRecord } from "@/lib/fixture-assemblies";
import { ConfirmButton } from "@/components/confirm-button";
import { StripFields } from "@/app/(app)/estimator/strip-modal";
import { freshStripDraft, stripBom, stripConfigFromDraft, stripDraftFromConfig, type RiggingCatalog } from "@/app/(app)/estimator/rigging-bom";
import type { StripDraft } from "@/app/(app)/estimator/types";
import { saveFixtureAction } from "./actions";
import { money } from "./fixture-form";

const FIELD = { width: "100%", border: "1px solid #dfe2e8", borderRadius: 7, padding: "8px 10px", fontSize: 13, boxSizing: "border-box" } as const;
const LBL = { display: "block", fontSize: 11, fontWeight: 700, color: "#737985", textTransform: "uppercase", letterSpacing: ".05em", marginBottom: 5 } as const;
const GRID = "1.3fr 2.2fr .7fr .8fr .9fr";

/**
 * #385 — Design → Assemblies' connector strip builder. Saves a Hardware
 * assembly that remembers its strip inputs; the server re-derives the parts
 * from them (strip-assembly.ts), so what is listed here is only a preview.
 * A record whose type was deleted or deactivated opens read-only with a way
 * to convert it to plain Hardware.
 */
export default function StripBuilder({ rec, types, catalog, onDone, onCancel }: {
  /** The record being edited; null for a new strip. */
  rec: FixtureRecord | null;
  types: readonly StripType[];
  catalog: RiggingCatalog;
  onDone: () => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState<StripDraft>(() => (rec?.strip ? stripDraftFromConfig({ ...rec.strip, qty: 1 }) : freshStripDraft(types)));
  const [name, setName] = useState(rec?.label ?? "");
  const [nameTouched, setNameTouched] = useState(() => {
    if (!rec?.strip) return false;
    const t = types.find((x) => x.id === rec.strip!.typeId);
    if (!t) return true;
    const d = catalog.parts[rec.strip.connectorSku]?.desc;
    return stripNameIsCustom(rec.label, rec.strip, stripConnectorLabel(t, rec.strip.connectorSku, d));
  });
  const [description, setDescription] = useState(rec?.description ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const current = types.find((t) => t.id === draft.typeId) || null;
  const locked = !!rec && (!current || !current.active);
  const config = stripConfigFromDraft({ ...draft, qty: "1" });
  const bom = stripBom(config, current, catalog, null);
  const partDesc = (sku: string) => (Object.prototype.hasOwnProperty.call(catalog.parts, sku) ? catalog.parts[sku]?.desc : undefined);
  const defaultName = current && Number.isFinite(config.lengthFt) && Number.isFinite(config.connectors)
    ? stripDefaultName(config, stripConnectorLabel(current, config.connectorSku, partDesc(config.connectorSku)))
    : "";
  const label = nameTouched ? name : defaultName;
  const canSave = !locked && !busy && !bom.errors.length && !!label.trim();

  // StripFields calls onSet twice when the type changes: always a functional update.
  const set = (field: keyof StripDraft, val: string) => setDraft((d) => ({ ...d, [field]: val }));

  const run = async (input: Parameters<typeof saveFixtureAction>[0]) => {
    setBusy(true);
    setError(null);
    try {
      const result = await saveFixtureAction(input);
      if (!result.ok) { setError(result.error); return; }
      onDone();
    } finally {
      setBusy(false);
    }
  };
  const save = () => run({ id: rec?.id ?? null, kind: "hardware", label: label.trim(), description, strip: { ...config, qty: 1 }, parts: [] });
  const convert = async () => {
    if (rec) await run({ id: rec.id, kind: "hardware", label: rec.label, description: rec.description, parts: rec.parts ?? [] });
  };

  return (
    <section className="pk-card" style={{ padding: 20, marginBottom: 18 }}>
      <h2 style={{ fontSize: 17, margin: "0 0 14px" }}>{rec ? "Edit connector strip" : "New connector strip"}</h2>
      {locked && (
        <div role="note" style={{ marginBottom: 16, padding: "9px 12px", borderRadius: 8, border: "1px solid #f1d4cc", background: "#fdf6f4", color: "#b4543a", fontSize: 12 }}>
          This strip&rsquo;s type is no longer active in {STRIP_TYPES_HOME}. Its saved parts are listed below; convert it to plain Hardware to edit them.
        </div>
      )}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginBottom: 16 }}>
        <div>
          <label style={LBL} htmlFor="strip-name">Name</label>
          <input id="strip-name" value={label} disabled={locked} onChange={(e) => { setName(e.target.value); setNameTouched(true); }} style={FIELD} />
        </div>
        <div>
          <label style={LBL} htmlFor="strip-desc">Description</label>
          <input id="strip-desc" value={description} disabled={locked} onChange={(e) => setDescription(e.target.value)} style={FIELD} />
        </div>
      </div>
      <StripFields draft={draft} types={types} onSet={set} disabled={locked} hide={["qty", "label"]} partDesc={partDesc} />

      <div style={{ marginTop: 16, border: "1px solid #e4e7ec", borderRadius: 10, overflow: "hidden" }}>
        <div style={{ display: "grid", gridTemplateColumns: GRID, gap: 10, padding: "7px 12px", background: "#fafbfc", fontSize: 10, fontWeight: 700, color: "#9aa0ab", textTransform: "uppercase", letterSpacing: ".06em" }}>
          <span>Role</span><span>Part</span><span style={{ textAlign: "right" }}>Qty</span><span style={{ textAlign: "right" }}>Unit cost</span><span style={{ textAlign: "right" }}>Cost</span>
        </div>
        {locked
          ? (rec?.parts ?? []).map((p) => (
            <div key={p.sku} style={{ display: "grid", gridTemplateColumns: GRID, gap: 10, padding: "7px 12px", borderTop: "1px solid #f3f4f7", fontSize: 12 }}>
              <span style={{ fontWeight: 600 }}>{p.label || p.sku}</span><span style={{ color: "#8c919c" }}>{p.sku}</span>
              <span style={{ textAlign: "right", fontFamily: "var(--font-mono)" }}>{p.qty}</span><span /><span />
            </div>
          ))
          : bom.rows.map((r) => (
            <div key={r.key} style={{ display: "grid", gridTemplateColumns: GRID, gap: 10, padding: "7px 12px", borderTop: "1px solid #f3f4f7", fontSize: 12 }}>
              <span style={{ fontWeight: 600 }}>{r.label}</span>
              <span style={{ color: r.missing ? "#b4543a" : "#8c919c", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={r.desc}>{r.missing ? r.desc : `${r.sku} · ${r.desc}`}</span>
              <span style={{ textAlign: "right", fontFamily: "var(--font-mono)" }}>{r.qty}{r.unit && r.unit !== "ea" ? " " + r.unit : ""}</span>
              <span style={{ textAlign: "right", fontFamily: "var(--font-mono)" }}>{r.missing ? "—" : money(r.cost)}</span>
              <span style={{ textAlign: "right", fontFamily: "var(--font-mono)" }}>{r.missing ? "—" : money(r.cost * r.qty)}</span>
            </div>
          ))}
        {!locked && !bom.rows.length && <div style={{ padding: "9px 12px", fontSize: 12, color: "#8c919c" }}>Enter a length and a connector count to see the parts.</div>}
      </div>
      {!locked && bom.rows.length > 0 && <div style={{ marginTop: 8, fontSize: 12, color: "#6b7079" }}>Cost {bom.errors.length ? "—" : money(bom.cost)} · the sell price shows in the list after you save</div>}
      {!locked && bom.warnings.length > 0 && <div role="note" style={{ marginTop: 10, fontSize: 12, color: "#8a6d1f" }}>{bom.warnings.map((w) => <div key={w}>{w}</div>)}</div>}
      {!locked && label.trim() && bom.errors.length > 0 && !!draft.length.trim() && !!draft.connectors.trim() && (
        <div role="alert" style={{ marginTop: 10, fontSize: 12, color: "#a0442b" }}>{bom.errors.map((e) => <div key={e}>{e}</div>)}</div>
      )}
      {error && <div role="alert" style={{ marginTop: 10, color: "#a0442b", fontSize: 12.5 }}>{error}</div>}

      <div style={{ display: "flex", gap: 8, marginTop: 16, alignItems: "center" }}>
        {!locked && <button type="button" className="pk-btn-accent" onClick={save} disabled={!canSave}>{busy ? "Saving…" : "Save strip"}</button>}
        {locked && rec && (
          <ConfirmButton label="Convert to plain Hardware" confirmLabel="Convert? It keeps its parts but loses the strip form" pendingLabel="Converting…" className="pk-btn-outline" disabled={busy} onConfirm={convert} />
        )}
        <button type="button" className="pk-btn-outline" onClick={onCancel} disabled={busy}>Cancel</button>
      </div>
    </section>
  );
}
