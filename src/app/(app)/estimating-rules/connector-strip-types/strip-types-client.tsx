"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ConfirmButton } from "@/components/confirm-button";
import { PartPicker } from "@/components/part-picker";
import { DEFAULT_STRIP_BRACKET_SPACING_FT, RIGGING_LIMITS, STRIP_LIMITS, isFootUnit, sanitizeStripType, stripTypeProblems, type StripType } from "@/lib/rigging-config/types";
import { BTN, INPUT, LABEL, PRIMARY, PartLine, ROW, StatusChip, UnitWarning, day, type PartInfo } from "../rigging-ui";
import { deleteStripTypeAction, saveStripTypeAction } from "./actions";

type ConnRow = { key: string; sku: string; label: string };
type Draft = { id: string; name: string; manufacturer: string; perFootSku: string; connectors: ConnRow[]; bracketSku: string; bracketSpacingFt: string; active: boolean };
type Picking = { kind: "perFoot" } | { kind: "bracket" } | { kind: "connector"; key: string } | null;

let seq = 0;
const connRow = (sku = "", label = ""): ConnRow => ({ key: `c${++seq}`, sku, label });

const draftOf = (t: StripType | null): Draft =>
  t
    ? { id: t.id, name: t.name, manufacturer: t.manufacturer, perFootSku: t.perFootSku || "", connectors: t.connectors.map((c) => connRow(c.sku, c.label || "")), bracketSku: t.bracketSku || "", bracketSpacingFt: String(t.bracketSpacingFt), active: t.active }
    : { id: "", name: "", manufacturer: "", perFootSku: "", connectors: [], bracketSku: "", bracketSpacingFt: String(DEFAULT_STRIP_BRACKET_SPACING_FT), active: false };

export default function StripTypesClient({ types, parts }: { types: StripType[]; parts: Record<string, PartInfo> }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div>
      <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 12 }}>
        {open !== "new" && <button type="button" style={PRIMARY} onClick={() => setOpen("new")}>+ New connector strip type</button>}
      </div>
      {open === "new" && (
        <section className="pk-card" style={{ padding: "14px 17px", marginBottom: 14 }}>
          <div style={{ fontSize: 14.5, fontWeight: 600 }}>New connector strip type</div>
          <Editor type={null} parts={parts} onClose={() => setOpen(null)} />
        </section>
      )}
      {types.length === 0 && open !== "new" && (
        <div className="pk-card" style={{ padding: "40px 24px", textAlign: "center" }}>
          <div style={{ fontSize: 15, fontWeight: 600 }}>No connector strip types yet</div>
          <div style={{ fontSize: 13, color: "#9aa0ab", marginTop: 6, lineHeight: 1.55 }}>Add a type (e.g. a 9900 series strip), map its per-foot part, the connectors it can take and its bracket. Nothing is mapped for you.</div>
        </div>
      )}
      {types.map((t) => (
        <section key={t.id} className="pk-card" style={{ padding: "14px 17px", marginBottom: 14 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <span style={{ fontSize: 14.5, fontWeight: 650 }}>{t.name}</span>
            {t.manufacturer && <span style={{ fontSize: 12.5, color: "#737985" }}>{t.manufacturer}</span>}
            <StatusChip active={t.active} />
            <span style={{ flex: 1 }} />
            <button type="button" style={BTN} onClick={() => setOpen(open === t.id ? null : t.id)}>{open === t.id ? "Close" : "Edit"}</button>
          </div>
          <div style={{ fontSize: 12, color: "#5b616e", marginTop: 5 }}>
            {t.connectors.length} connector{t.connectors.length === 1 ? "" : "s"} · brackets every {t.bracketSpacingFt}&apos;
          </div>
          {open === t.id ? (
            <Editor type={t} parts={parts} onClose={() => setOpen(null)} />
          ) : (
            <div style={{ display: "grid", gridTemplateColumns: "minmax(150px, 210px) minmax(0, 1fr)", gap: "3px 12px", fontSize: 12, marginTop: 8 }}>
              <div style={{ color: "#737985" }}>Per-foot part</div>
              <div><PartLine sku={t.perFootSku || ""} info={t.perFootSku ? parts[t.perFootSku] : undefined} /></div>
              {t.connectors.map((c) => (
                <div key={c.sku} style={{ display: "contents" }}>
                  <div style={{ color: "#737985" }}>Connector{c.label ? ` — ${c.label}` : ""}</div>
                  <div style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}><PartLine sku={c.sku} info={parts[c.sku]} /></div>
                </div>
              ))}
              <div style={{ color: "#737985" }}>Bracket</div>
              <div><PartLine sku={t.bracketSku || ""} info={t.bracketSku ? parts[t.bracketSku] : undefined} /></div>
            </div>
          )}
          {t.updatedBy && open !== t.id && <div style={{ fontSize: 10.5, color: "#aab0bb", marginTop: 8 }}>Last edited by {t.updatedBy} · {day(t.updatedAt)}</div>}
        </section>
      ))}
    </div>
  );
}

function Editor({ type, parts, onClose }: { type: StripType | null; parts: Record<string, PartInfo>; onClose: () => void }) {
  const router = useRouter();
  const [draft, setDraft] = useState<Draft>(() => draftOf(type));
  const [known, setKnown] = useState<Record<string, PartInfo>>(parts);
  const [picking, setPicking] = useState<Picking>(null);
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const setConn = (key: string, patch: Partial<ConnRow>) => setDraft((d) => ({ ...d, connectors: d.connectors.map((c) => (c.key === key ? { ...c, ...patch } : c)) }));

  const payload = {
    ...(draft.id ? { id: draft.id } : {}),
    name: draft.name,
    manufacturer: draft.manufacturer,
    perFootSku: draft.perFootSku,
    connectors: draft.connectors.map(({ sku, label }) => ({ sku, label })),
    bracketSku: draft.bracketSku,
    bracketSpacingFt: draft.bracketSpacingFt,
  };
  const incomplete = draft.connectors.some((c) => !c.sku);
  const clean = sanitizeStripType({ ...payload, active: false });
  const problems = clean ? stripTypeProblems(clean, new Set(Object.keys(known))) : ["Nothing to save."];
  const canActivate = problems.length === 0;
  const active = draft.active && canActivate;

  const save = () =>
    start(async () => {
      setError("");
      const r = await saveStripTypeAction({ ...payload, active });
      if (!r.ok) setError(r.error);
      else {
        onClose();
        router.refresh();
      }
    });

  const picker = (sku: string, onPick: (sku: string) => void) => (
    <div style={{ marginTop: 8 }}>
      <PartPicker
        sku={sku}
        showSku={false}
        onPick={(picked, hit) => {
          setKnown((k) => ({ ...k, [picked]: { desc: hit.desc, cost: hit.cost, unit: hit.unit, mfr: "" } }));
          onPick(picked);
          setPicking(null);
        }}
      />
    </div>
  );

  const roleRow = (label: string, need: string, kind: "perFoot" | "bracket", sku: string, field: "perFootSku" | "bracketSku") => (
    <div style={ROW}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <span style={{ fontSize: 12.5, fontWeight: 650, minWidth: 170 }}>{label}</span>
        <span style={{ fontSize: 10.5, color: "#9aa0ab" }}>{need}</span>
        <span style={{ flex: 1, minWidth: 0, fontSize: 12 }}><PartLine sku={sku} info={known[sku]} /></span>
        <button type="button" style={BTN} onClick={() => setPicking(picking?.kind === kind ? null : { kind })}>{picking?.kind === kind ? "Done" : sku ? "Change" : "Map part"}</button>
        {sku && <button type="button" style={BTN} onClick={() => set(field, "")}>Clear</button>}
      </div>
      {kind === "perFoot" && sku && !isFootUnit(known[sku]?.unit) && known[sku] && <UnitWarning text="This part doesn't sell by the foot, but the builder buys it per foot of strip. Check the price." />}
      {picking?.kind === kind && picker(sku, (s) => set(field, s))}
    </div>
  );

  return (
    <div style={{ borderTop: "1px solid #eef0f3", marginTop: 10, paddingTop: 12 }}>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 10 }}>
        <label style={{ display: "block" }}>
          <div style={LABEL}>Name</div>
          <input value={draft.name} maxLength={RIGGING_LIMITS.name} placeholder="e.g. 9900 Series" onChange={(e) => set("name", e.target.value)} style={INPUT} />
        </label>
        <label style={{ display: "block" }}>
          <div style={LABEL}>Manufacturer</div>
          <input value={draft.manufacturer} maxLength={RIGGING_LIMITS.manufacturer} onChange={(e) => set("manufacturer", e.target.value)} style={INPUT} />
        </label>
        <label style={{ display: "block" }}>
          <div style={LABEL}>Bracket spacing (ft)</div>
          <input type="number" min={STRIP_LIMITS.minBracketSpacingFt} max={STRIP_LIMITS.bracketSpacingFt} step="any" value={draft.bracketSpacingFt} onChange={(e) => set("bracketSpacingFt", e.target.value)} style={INPUT} />
        </label>
      </div>

      <div style={{ ...LABEL, marginTop: 16 }}>Parts</div>
      <div style={{ display: "grid", gap: 6 }}>
        {roleRow("Per-foot part", "Required — bought by the foot", "perFoot", draft.perFootSku, "perFootSku")}
        {roleRow("Bracket part", "Required", "bracket", draft.bracketSku, "bracketSku")}
      </div>

      <div style={{ ...LABEL, marginTop: 16 }}>Connectors</div>
      <div style={{ display: "grid", gap: 6 }}>
        {draft.connectors.map((c) => {
          const isPicking = picking?.kind === "connector" && picking.key === c.key;
          return (
            <div key={c.key} style={ROW}>
              <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                <span style={{ flex: 1, minWidth: 0, fontSize: 12 }}><PartLine sku={c.sku} info={known[c.sku]} /></span>
                <input value={c.label} maxLength={STRIP_LIMITS.label} placeholder="Label (optional)" aria-label="Connector label" onChange={(e) => setConn(c.key, { label: e.target.value })} style={{ ...INPUT, width: 160 }} />
                <button type="button" style={BTN} onClick={() => setPicking(isPicking ? null : { kind: "connector", key: c.key })}>{isPicking ? "Done" : c.sku ? "Change" : "Map part"}</button>
                <button type="button" style={BTN} aria-label="Remove this connector" onClick={() => setDraft((d) => ({ ...d, connectors: d.connectors.filter((x) => x.key !== c.key) }))}>×</button>
              </div>
              {isPicking && picker(c.sku, (s) => setConn(c.key, { sku: s }))}
            </div>
          );
        })}
        {draft.connectors.length < STRIP_LIMITS.connectorOptions && (
          <div>
            <button type="button" style={BTN} onClick={() => setDraft((d) => ({ ...d, connectors: [...d.connectors, connRow()] }))}>+ Add connector</button>
          </div>
        )}
      </div>

      <label style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 12.5, fontWeight: 600, marginTop: 14, color: canActivate ? "#16181d" : "#9aa0ab" }}>
        <input type="checkbox" checked={active} disabled={!canActivate} onChange={(e) => set("active", e.target.checked)} style={{ accentColor: "var(--accent)" }} />
        Active — offered in the connector strip builder
      </label>
      {!canActivate && <div style={{ fontSize: 11.5, color: "#8a6d1f", marginTop: 4 }}>Can&apos;t be active yet: {problems.join(" ")}</div>}

      {error && <div style={{ color: "#a0442b", fontSize: 12, marginTop: 8 }}>{error}</div>}
      <div style={{ display: "flex", gap: 8, marginTop: 12, alignItems: "center" }}>
        <button type="button" onClick={save} disabled={pending || incomplete} style={incomplete ? { ...PRIMARY, opacity: 0.5, cursor: "not-allowed" } : PRIMARY}>
          {pending ? "Saving…" : type ? "Save type" : "Add type"}
        </button>
        <button type="button" onClick={onClose} style={BTN}>Cancel</button>
        {incomplete && <span style={{ fontSize: 11.5, color: "#a0442b" }}>Map the part or remove the empty connector row.</span>}
        <span style={{ flex: 1 }} />
        {type && (
          <ConfirmButton
            label="Delete type"
            confirmLabel="Delete this type?"
            pendingLabel="Deleting…"
            style={BTN}
            onConfirm={async () => {
              const r = await deleteStripTypeAction(type.id);
              if (!r.ok) setError(r.error);
              else {
                onClose();
                router.refresh();
              }
            }}
          />
        )}
      </div>
    </div>
  );
}
