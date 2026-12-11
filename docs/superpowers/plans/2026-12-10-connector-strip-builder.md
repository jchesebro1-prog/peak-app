# Connector Strip Builder Implementation Plan (#385)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build connector strips (per-foot part × length + connectors + brackets) from a strip type, as a saved Hardware assembly in Design → Assemblies and as a configured lot line on an Estimator system.

**Architecture:** A third configurator beside #373's Pipe and Lineset. Pure quantity rules in `src/lib/rigging-config/`, types in a `connector_strip_types` settings blob, pricing through the existing `priceRows` in `estimator/rigging-bom.ts`. A saved strip is a Hardware `FixtureRecord` with an optional `strip` config whose `parts` the server re-derives on every save.

**Tech Stack:** Next.js 16 App Router, TypeScript, Drizzle doc-store blobs, the `scripts/test-rigging-config.ts` harness (run inside `npm run test:specs`).

**Spec:** `docs/superpowers/specs/2026-12-10-connector-strip-builder-design.md` — read it first.

## Global Constraints

- Work only in this worktree (`.claude/worktrees/connector-strip`, branch `feat/connector-strip`). Never `git stash`. Never push.
- If `node_modules` is missing run `npm ci` (never symlink). Never start `next dev` against the main checkout's `.data`; never leave a `tsx` script running (PGlite is single-process). `npm run test:specs` uses its own temp datadir and is safe.
- Read `node_modules/next/dist/docs/` before writing any Next.js page/action code (AGENTS.md rule).
- Mirror #373's Pipe code file-for-file: `src/lib/rigging-config/pipe.ts`, `types.ts`, `src/lib/stores/rigging-types.ts`, `src/app/(app)/estimating-rules/pipe-types/`, `src/app/(app)/estimator/pipe-modal.tsx`, the Pipe parts of `rigging-bom.ts`, `section-card.tsx`, `use-estimator-state.ts`, `steps/build-step.tsx`, `page.tsx`, `types.ts`, `src/lib/estimate-steps/discard-confirm.ts`, `src/lib/catalog-rename/{rewrite,apply}.ts`. Do NOT add strip to the curtain modal.
- Every pricing percentage is markup on cost (`sellAt` from `@/lib/markup`); never write margin math.
- Limits: length whole 1–200 ft; connectors whole 1–200; circuits blank or whole 1–200; qty whole 1–`MAX_TRACK_QTY`; ≤ 30 connector options per type; bracket spacing 1–40 ft.
- Copy: "Connector strip types", "Estimating Rules → Connector strip types", "+ Configure connector strip", line badge `STRIP`, SKU prefix `STR-`.
- No migration, no env vars, no accent-colored hardcoded UI.
- Each task ends with: `npx tsc --noEmit` clean, `npx eslint <changed files>` clean, the harness green, then one commit ending with `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`.
- Checks are added to `scripts/test-rigging-config.ts` in its existing style (`ok(cond, "#385 …")`), pure checks in `riggingConfigChecks`, DB checks in `riggingDbChecks`. Write the checks first and see them fail.

---

### Task 1: Pure rules — strip types, quantities, rename rewrite

**Files:**
- Modify: `src/lib/rigging-config/types.ts`
- Create: `src/lib/rigging-config/connector-strip.ts`
- Modify: `src/lib/catalog-rename/rewrite.ts`
- Test: `scripts/test-rigging-config.ts`

**Produces (exact names later tasks use):**

```ts
// types.ts
export type StripConnector = { sku: string; label?: string };
export type StripType = {
  id: string; name: string; manufacturer: string;
  perFootSku?: string;
  connectors: StripConnector[];      // ≤ 30, unique by sku, order kept
  bracketSku?: string;
  bracketSpacingFt: number;          // 1..40, default DEFAULT_STRIP_BRACKET_SPACING_FT = 5
  active: boolean; updatedBy?: string; updatedAt?: number;
};
export type StripConfig = {
  typeId: string; lengthFt: number; connectorSku: string; connectors: number;
  qty: number; circuits?: number; bracketSpacingFt?: number; label?: string;
};
export type RiggingConfig = ({ kind: "pipe" } & PipeConfig) | ({ kind: "lineset" } & LinesetConfig) | ({ kind: "strip" } & StripConfig);
export const STRIP_TYPES_BLOB = "connector_strip_types";
export const STRIP_TYPES_HREF = "/estimating-rules/connector-strip-types";
export const STRIP_TYPES_HOME = "Estimating Rules → Connector strip types";
export const STRIP_LIMITS = { lengthFt: 200, connectors: 200, circuits: 200, connectorOptions: 30, bracketSpacingFt: 40, minBracketSpacingFt: 1, label: 40 } as const;
export function stripTypeProblems(t: Pick<StripType, "perFootSku" | "connectors" | "bracketSku" | "bracketSpacingFt">, liveSkus?: ReadonlySet<string>): string[];
export function stripTypeInputError(raw: unknown): string | null;
export function sanitizeStripType(raw: unknown): StripType | null;
export const sanitizeStripTypeBlob: (raw: unknown) => StripType[];
export function stripTypeSkus(t: Pick<StripType, "perFootSku" | "connectors" | "bracketSku">): string[];
/** Shape-only clean of a stored/posted config. Null when not an object or typeId/connectorSku missing. Numbers are kept as numbers (NaN allowed — stripQuantities reports them). */
export function sanitizeStripConfig(raw: unknown): StripConfig | null;

// connector-strip.ts
export type StripRole = "perFoot" | "connector" | "bracket";
export type StripRow = { role: StripRole; qty: number; sku?: string };
export type StripResult = { rows: StripRow[]; errors: string[]; warnings: string[]; outletSpacingIn: number | null };
export function stripQuantities(config: StripConfig, type: StripType): StripResult;
export function stripConnectorLabel(type: Pick<StripType, "connectors">, sku: string, partDesc?: string): string; // label || partDesc || sku
export function stripDefaultName(c: Pick<StripConfig, "lengthFt" | "connectors" | "circuits">, connectorLabel: string): string;
// → "Connector strip 40' · 20 × L5-20 · 20 ckt"  (" · N ckt" omitted when circuits is undefined)

// rewrite.ts
export function rewriteStripTypes(blob: Record<string, unknown>, m: RenameMap): Record<string, unknown> | null; // same contract as rewritePipeTypes
```

**Rules:**
- `stripTypeProblems`: "Map the per-foot part." / "Add at least one connector." / "Map the bracket part." / "Enter a bracket spacing." / `"<sku> is no longer in the catalog."` per dead SKU (when `liveSkus` given) / "The per-foot part, connectors and bracket must be different parts." when any SKU repeats across the three roles (a Hardware assembly allows one line per SKU).
- `stripTypeInputError` (save check on raw input): spacing not finite or ≤ 0 → "Enter a bracket spacing."; < 1 → "Bracket spacing is at least 1'."; > 40 → "Bracket spacing is at most 40'."; more than 30 connectors → "A strip type has at most 30 connectors."; a connector SKU listed twice → "Each connector can only appear once.".
- `sanitizeStripType`: tolerant like `sanitizePipeType` (bad id → "", text collapsed, duplicate connector SKUs dropped keeping the first, spacing fallback 5, `active` survives only when `stripTypeProblems(t)` is empty).
- `stripQuantities` errors (all collected, rows `[]` when any): "Enter the strip length in whole feet." (not an integer ≥ 1) / `A strip is at most 200'.` / "Enter the number of connectors." (not an integer ≥ 1) / "A strip has at most 200 connectors." / "Circuits is a whole number from 1 to 200." (when defined and invalid) / `Quantity is a whole number from 1 to ${MAX_TRACK_QTY}.` / "Enter the bracket spacing." / "Bracket spacing is at least 1'." / "Pick a connector." (blank) / `"<sku> isn't a connector on <type.name> — pick one in ${STRIP_TYPES_HOME}."`.
- Rows: `perFoot` qty `lengthFt × qty` sku `type.perFootSku`; `connector` qty `connectors × qty` sku `config.connectorSku`; `bracket` qty `(ceil(lengthFt / spacing − 1e-9) + 1) × qty` sku `type.bracketSku`; spacing = `config.bracketSpacingFt ?? type.bracketSpacingFt`. `outletSpacingIn = lengthFt × 12 / connectors`. Warning (not error) when `circuits > connectors`: "More circuits than connectors — check the count."

- [ ] **Step 1: Write failing checks** in `riggingConfigChecks` (import the new names). Include at least:

```ts
const STRIP: StripType = { id: "etc-9900", name: "9900 Series", manufacturer: "ETC", perFootSku: "STRIP-FT", connectors: [{ sku: "CON-L520", label: "L5-20" }, { sku: "CON-SPG" }], bracketSku: "BRKT", bracketSpacingFt: 5, active: true };
const sq = (c: Partial<StripConfig> = {}) => stripQuantities({ typeId: "etc-9900", lengthFt: 40, connectorSku: "CON-L520", connectors: 20, qty: 1, ...c }, STRIP);
const sqty = (r: StripResult, role: StripRole) => r.rows.find((x) => x.role === role)?.qty ?? 0;
ok(!sq().errors.length && sqty(sq(), "perFoot") === 40 && sqty(sq(), "connector") === 20 && sqty(sq(), "bracket") === 9 && sq().outletSpacingIn === 24, "#385 strip: 40' / 20 connectors / 5' spacing = 40 ft, 20 connectors, 9 brackets, 24\" outlets");
ok(sqty(sq({ qty: 3 }), "perFoot") === 120 && sqty(sq({ qty: 3 }), "connector") === 60 && sqty(sq({ qty: 3 }), "bracket") === 27, "#385 strip: quantity multiplies every row");
ok(sqty(sq({ bracketSpacingFt: 8 }), "bracket") === 6, "#385 strip: a typed spacing overrides the type's");
ok(sq({ lengthFt: 40.5 }).errors.length === 1 && sq({ lengthFt: 201 }).errors.length === 1 && sq({ connectors: 0 }).errors.length === 1 && sq({ connectors: 201 }).errors.length === 1 && sq({ circuits: 0 }).errors.length === 1 && sq({ qty: 1.5 }).errors.length === 1, "#385 strip: every limit is an error");
ok(sq({ connectorSku: "NOPE" }).errors[0].includes("Estimating Rules → Connector strip types") && sq({ connectorSku: "" }).errors[0] === "Pick a connector.", "#385 strip: the connector must be on the type");
ok(sq({ circuits: 24 }).warnings.length === 1 && !sq({ circuits: 24 }).errors.length && !sq({ circuits: 20 }).warnings.length, "#385 strip: more circuits than connectors warns, never blocks");
ok(stripDefaultName({ lengthFt: 40, connectors: 20, circuits: 20 }, "L5-20") === "Connector strip 40' · 20 × L5-20 · 20 ckt" && stripDefaultName({ lengthFt: 40, connectors: 20 }, "L5-20") === "Connector strip 40' · 20 × L5-20", "#385 strip: default name");
ok(stripTypeProblems({ ...STRIP, bracketSku: "STRIP-FT" }).some((p) => p.includes("different parts")) && stripTypeProblems({ ...STRIP, connectors: [] }).length === 1 && stripTypeProblems(STRIP, new Set(["STRIP-FT", "CON-L520", "BRKT"])).some((p) => p.includes("CON-SPG")), "#385 type: problems");
ok(sanitizeStripType({ name: "X", active: true })!.active === false && sanitizeStripType({ ...STRIP, connectors: [...STRIP.connectors, { sku: "CON-L520" }] })!.connectors.length === 2, "#385 sanitize: incomplete never active; duplicate connectors dropped");
ok(stripTypeInputError({ ...STRIP, bracketSpacingFt: 0 }) === "Enter a bracket spacing." && stripTypeInputError({ ...STRIP, bracketSpacingFt: 41 })!.includes("at most 40") && stripTypeInputError(STRIP) === null, "#385 type: input errors");
const sm = new Map([["STRIP-FT", "ETC:Strip"], ["CON-L520", "ETC:L520"]]);
const srw = rewriteStripTypes({ a: { ...STRIP }, gone: null }, sm) as Record<string, StripType>;
ok(srw.a.perFootSku === "ETC:Strip" && srw.a.connectors[0].sku === "ETC:L520" && srw.a.connectors[0].label === "L5-20" && srw.a.bracketSku === "BRKT" && srw.gone === null && rewriteStripTypes({ a: { ...STRIP } }, new Map()) === null, "#385 rename: strip type SKUs move; nothing moved is null");
```

(Match the real `RenameMap` type used by the neighbouring `rewritePipeTypes` check when building `sm`.)

- [ ] **Step 2: Run** `npm run test:specs 2>&1 | tail -30` — expect a compile failure on the missing exports.
- [ ] **Step 3: Implement** the three files per the Produces block and Rules.
- [ ] **Step 4: Run** `npx tsc --noEmit && npm run test:specs 2>&1 | tail -5` — expect ALL PASSED.
- [ ] **Step 5: Commit** `feat(rigging): #385 connector strip types and quantities`.

---

### Task 2: Store, Rules page, rename apply, smoke route

**Files:**
- Modify: `src/lib/stores/rigging-types.ts`, `src/lib/catalog-rename/apply.ts` (next to the `PIPE_TYPES_BLOB` entry, line ~267), `src/app/(app)/estimating-rules/page.tsx` (a card after "Pipe types"/"Lineset types"), `scripts/smoke-routes.ts` (after the pipe-types line)
- Create: `src/app/(app)/estimating-rules/connector-strip-types/{page.tsx,actions.ts,strip-types-client.tsx}`
- Test: `scripts/test-rigging-config.ts` (`riggingDbChecks`)

**Consumes:** Task 1's names. **Produces:**

```ts
export const listStripTypes: () => Promise<StripType[]>;
export const saveStripType: (input: unknown, by: string, now?: number) => Promise<{ ok: true; type: StripType } | { ok: false; error: string }>;
export const deleteStripType: (id: string) => Promise<boolean>;
```

Built on the store's existing generic `save` / `remove` with `stripTypeProblems(t, await liveSkus(stripTypeSkus(t)))` and `stripTypeInputError`.

Page: copy `pipe-types/` exactly (same `requirePerm`, same shared `rigging-ui.tsx` pieces, same part search/picker). Fields: Name, Manufacturer, Per-foot part (one part picker; show the non-foot-unit warning via `isFootUnit`), Connectors (rows of part picker + optional Label, add/remove, max 30), Bracket part, Bracket spacing (ft), Active. Index card text: title "Connector strip types", sub "The per-foot part, connectors and bracket for each kind of connector strip — what the connector strip builder buys."

- [ ] **Step 1: Failing DB checks** mirroring the #373 store checks: blank name refused; Active with `NOT-IN-CATALOG` SKUs refused with "Can't mark it active yet"; inactive save ok and listed; duplicate name (case-insensitive) refused; delete then re-create gets a different id; `bracketSpacingFt: 0` refused with "Enter a bracket spacing.".
- [ ] **Step 2: Run** the harness, see them fail.
- [ ] **Step 3: Implement** store, actions, page, client, index card, rename-apply entry `[STRIP_TYPES_BLOB, (raw) => RW.rewriteStripTypes(raw, m)]`, smoke route `"/estimating-rules/connector-strip-types", // #385`.
- [ ] **Step 4: Run** `npx tsc --noEmit`, eslint on changed files, `npm run test:specs`, and `npx next build 2>&1 | tail -15` (a client component importing a store breaks only the build).
- [ ] **Step 5: Commit** `feat(rigging): #385 connector strip types in Estimating Rules`.

---

### Task 3: Pricing and the Estimator pop-up

**Files:**
- Modify: `src/app/(app)/estimator/rigging-bom.ts`, `types.ts` (add `StripDraft`), `section-card.tsx` (InputKind, button after "+ Configure lineset", badge at line ~1330 → `it.rigging.kind === "lineset" ? "LINESET" : it.rigging.kind === "strip" ? "STRIP" : "PIPE"`, click-to-edit title), `use-estimator-state.ts` (every `kind === "lineset"` branch at ~659, ~2598, ~2645, ~2822 gains a strip sibling), `steps/build-step.tsx`, `page.tsx` (load `listStripTypes()` and add each type's SKUs to the parts map the Pipe types already feed), `src/lib/estimate-steps/discard-confirm.ts` (`MODAL_INPUT_KINDS` gains `"strip"` after `"lineset"`, noun "connector strip")
- Create: `src/app/(app)/estimator/strip-modal.tsx` (exports `StripFields`, `StripSetter`, default `StripModal`)
- Modify test: `scripts/test-rigging-config.ts`; update the existing `MODAL_INPUT_KINDS.join()` assertion in `scripts/test-oct15-estimating.ts:633` to the new list.

**Produces:**

```ts
// types.ts
export type StripDraft = { typeId: string; length: string; connectorSku: string; connectors: string; circuits: string; qty: string; bracketSpacing: string; label: string };
// rigging-bom.ts
export function stripBom(config: StripConfig, type: StripType | null | undefined, catalog: RiggingCatalog, tierMargin: number | null | undefined): RiggingBom;
export function stripLineDesc(c: StripConfig, type: Pick<StripType, "name" | "connectors">, connectorDesc?: string): string;
// `${label || "Connector strip"} — ${type.name}, 40', 20 × L5-20, 20 ckt (3 strips)`  — ckt part only when circuits set; "(N strips)" only when qty > 1
export function cleanStripConfig(c: StripConfig): StripConfig;   // drops undefined optionals, trims label
export function stripLine(config: StripConfig, type: StripType | null | undefined, catalog: RiggingCatalog, tierMargin: number | null | undefined): RiggingLineResult; // sku "STR-" + type.id.toUpperCase(), rigging { kind: "strip", ...cleanStripConfig(config) }
export function freshStripDraft(all: readonly StripType[]): StripDraft;  // first active type, its first connector, qty "1"
export function stripConfigFromDraft(d: StripDraft): StripConfig;         // blank numeric → NaN for required, undefined for circuits/bracketSpacing
export function stripDraftFromConfig(c: StripConfig): StripDraft;
```

`stripBom` wanted rows through the existing `priceRows(type.name, STRIP_TYPES_HOME, wanted, catalog, tierMargin)`:
`{ key: "perFoot", label: "Strip (per foot)", qty, source: partSource(type.perFootSku), unit: "foot" }`, `{ key: "connector", label: \`Connector (${stripConnectorLabel(...)})\`, qty, source: partSource(config.connectorSku) }`, `{ key: "bracket", label: "Hanging bracket", qty, source: partSource(type.bracketSku), mount: true }`. Append `stripQuantities` warnings to the BOM's warnings. Null type → `empty(RIGGING_TYPE_GONE)`.

Modal: copy `pipe-modal.tsx`. `StripFields` inputs: Label, Strip type (active types; changing type resets `connectorSku` to the new type's first connector), Length (ft), Connector (select of the type's connectors, text = `stripConnectorLabel`), Number of connectors, Circuits (optional), Quantity, Bracket spacing (placeholder = the type's). Under the fields show "Outlets about N″ apart" when `outletSpacingIn` is known. `StripFields` takes an optional `hide?: readonly (keyof StripDraft)[]` so Task 4 can hide `qty` and `label`. Reopen → Update, re-priced today; deleted type → read-only with the saved components (as Pipe); no active type → `NoRiggingTypes noun="connector strip"`.

- [ ] **Step 1: Failing checks** (reuse the harness's `part()` / `riggingCatalog` helpers with parts `STRIP-FT` cost 10 unit "ft", `CON-L520` cost 20, `BRKT` cost 5, tier 0.5):

```ts
const sb = stripBom({ typeId: "etc-9900", lengthFt: 40, connectorSku: "CON-L520", connectors: 20, qty: 1 }, STRIP, SCAT, 0.5);
ok(!sb.errors.length && sb.cost === 40 * 10 + 20 * 20 + 9 * 5 && sb.price === 1267.5, "#385 strip price: length × per-foot + connectors + brackets, at the tier seed");
ok(sb.rows.map((r) => r.label).join() === "Strip (per foot),Connector (L5-20),Hanging bracket" && sb.rows[2].mount, "#385 strip rows named; brackets are mounts");
ok(stripBom({ ...cfg }, { ...STRIP, bracketSku: undefined }, SCAT, 0.5).errors[0].includes("Estimating Rules → Connector strip types"), "#385 strip: an unmapped bracket blocks by name");
ok(stripBom({ ...cfg }, null, SCAT, 0.5).errors[0].includes("no longer exists"), "#385 strip: deleted type");
ok(stripBom({ ...cfg }, STRIP, riggingCatalog({ ...SPARTS, "STRIP-FT": part("STRIP-FT", 10, 0, "ea") }, []), 0.5).warnings.some((w) => w.includes("counts feet")), "#385 strip: non-foot unit warns");
const sl = stripLine({ ...cfg, qty: 2, circuits: 20, label: "1st electric" }, STRIP, SCAT, 0.5);
ok(sl.ok && sl.item.sku === "STR-ETC-9900" && sl.item.unit === "lot" && sl.item.qty === 1 && sl.item.rigging?.kind === "strip" && sl.item.components!.length === 3, "#385 strip line: one lot with config and parts");
ok(sl.ok && sl.item.desc === "1st electric — 9900 Series, 40', 20 × L5-20, 20 ckt (2 strips)", "#385 strip line: description");
const sd = stripDraftFromConfig({ ...cfg, circuits: 12, bracketSpacingFt: 8, label: "L" });
ok(JSON.stringify(cleanStripConfig(stripConfigFromDraft(sd))) === JSON.stringify(cleanStripConfig({ ...cfg, circuits: 12, bracketSpacingFt: 8, label: "L" })), "#385 draft: round trip");
ok(freshStripDraft([{ ...STRIP, active: false }, { ...STRIP, id: "on" }]).typeId === "on" && freshStripDraft([STRIP]).connectorSku === "CON-L520", "#385 draft: first active type and its first connector");
```

(1267.5 = 845 × 1.5; if `priceRows` rounding gives a different exact figure, fix the expected value to what `sellAt(845, seedMarkupOf(0.5))` returns — do not change the pricing.) Also add a Copy-system / tier-reprice check mirroring the existing `#373 Copy system` one, asserting `rigging?.kind === "strip"` travels and the sell follows the seed.

- [ ] **Step 2: Run**, see failures. **Step 3: Implement.** **Step 4:** `npx tsc --noEmit`, eslint, `npm run test:specs`, `npx next build`. 
- [ ] **Step 5: Commit** `feat(estimator): #385 + Configure connector strip`.

---

### Task 4: Saved strips in Design → Assemblies

**Files:**
- Modify: `src/lib/fixture-assemblies.ts` (`FixtureRecord.strip?: StripConfig`, `FixtureInput.strip`, `CleanFixture.strip`; in `sanitizeFixtureInput`'s `kind === "hardware"` branch carry `sanitizeStripConfig(i.strip)` with `qty` forced to 1 when present), `src/lib/stores/fixtures.ts` (add `"strip"` to `OPTIONAL_FIXTURE_FIELDS`), `src/app/(app)/design/assemblies/actions.ts`, `page.tsx`, `fixture-builder.tsx`
- Create: `src/lib/rigging-config/strip-assembly.ts`, `src/app/(app)/design/assemblies/strip-builder.tsx`
- Test: `scripts/test-rigging-config.ts`

**Produces:**

```ts
// strip-assembly.ts (pure)
/** The Hardware parts list a strip config buys (qty forced to 1 strip). */
export function stripAssemblyParts(config: StripConfig, type: StripType): { ok: true; parts: FixtureLine[] } | { ok: false; errors: string[] };
// parts: [{ sku: perFootSku, label: "Strip (per foot)", qty: lengthFt }, { sku: connectorSku, label: "Connector (<label>)", qty: connectors }, { sku: bracketSku, label: "Hanging bracket", qty: brackets }]
```

**Server rule (`saveFixtureAction`, before `sanitizeFixtureInput`):** when `input.kind === "hardware"` and `input.strip` is present: load `listStripTypes()`, find the type; if missing or not active → `{ ok: false, error: "This strip's type is no longer active — open it and convert it to plain Hardware." }`; run `stripAssemblyParts`; on errors return the first; otherwise replace `input.parts` with the derived parts (any posted `parts` are discarded) and continue the normal save. When `input.strip` is absent (plain Hardware, or Convert to plain Hardware), the saved record has no `strip` (the `OPTIONAL_FIXTURE_FIELDS` entry makes `updateFixture` drop it).

**UI:**
- `page.tsx` loads `listStripTypes()` and passes the types plus a part lookup for their SKUs to the builder.
- `fixture-builder.tsx`: a **Connector strip** button after **Hardware** in the new-assembly row (disabled with a title "Set up a strip type in Estimating Rules → Connector strip types" + link when no active type). Editing a record with `rec.strip` opens `StripBuilder` instead of the parts form. Row label: `rec.kind === "hardware" ? (rec.strip ? "Hardware · Connector strip" : "Hardware")`.
- `strip-builder.tsx` (client): Name (pre-filled from `stripDefaultName` and following it until the user edits it), Description, then `StripFields` with `hide={["qty", "label"]}`; a live parts table and cost from `stripBom(config, type, catalog, null)` (cost column only — the assembly's sell shows in the list after save, as for Hardware); Save calls `saveFixtureAction({ id, kind: "hardware", label, description, strip, parts: [] })`. When the record's type is gone or inactive: fields read-only, the stored parts listed, and a **Convert to plain Hardware** button that calls `saveFixtureAction({ id, kind: "hardware", label, description, parts: rec.parts })` (no `strip`) after a confirm.

- [ ] **Step 1: Failing checks:**

```ts
const sap = stripAssemblyParts({ typeId: "etc-9900", lengthFt: 40, connectorSku: "CON-L520", connectors: 20, qty: 5 }, STRIP);
ok(sap.ok && sap.parts.map((p) => `${p.sku}:${p.qty}`).join() === "STRIP-FT:40,CON-L520:20,BRKT:9", "#385 assembly: parts for ONE strip whatever qty says");
ok(sap.ok && sap.parts.reduce((s, p) => s + p.qty * SPARTS[p.sku].cost, 0) === stripBom({ ...cfg }, STRIP, SCAT, 0.5).cost, "#385 parity: the assembly's cost equals the estimate line's");
ok(!stripAssemblyParts({ ...cfg, connectorSku: "NOPE" }, STRIP).ok, "#385 assembly: a bad config has no parts");
const cleanHw = sanitizeFixtureInput({ kind: "hardware", label: "S", parts: [{ sku: "A", qty: 1 }], strip: { ...cfg, qty: 7 } });
ok(cleanHw.ok && cleanHw.value.strip?.qty === 1 && cleanHw.value.strip.lengthFt === 40, "#385 assembly: a hardware record keeps its strip inputs at quantity 1");
ok((() => { const c = sanitizeFixtureInput({ kind: "system", scope: "Lighting", label: "S", parts: [{ sku: "A", qty: 1 }], strip: { ...cfg } }); return c.ok && !("strip" in c.value); })(), "#385 assembly: only hardware carries a strip");
```

And DB checks in `riggingDbChecks` using the store directly (create a hardware fixture with `strip`, `updateFixture` it with a value lacking `strip`, assert the stored record has no `strip`). The action's re-derive is covered by extracting its logic into an exported pure-ish helper in `actions.ts`'s neighbour — put it in `strip-assembly.ts` as:

```ts
export function applyStripToInput<T extends { kind?: unknown; strip?: unknown; parts?: unknown }>(input: T, types: readonly StripType[]): { ok: true; input: T } | { ok: false; error: string };
```

and check: tampered `parts` are replaced by the derived ones; an inactive type returns the "no longer active" error; an input without `strip` is returned untouched (same reference).

- [ ] **Step 2: Run**, see failures. **Step 3: Implement.** **Step 4:** `npx tsc --noEmit`, eslint, `npm run test:specs`, `npx next build`.
- [ ] **Step 5: Commit** `feat(assemblies): #385 connector strip builder saves a Hardware assembly`.

---

### Task 5: Docs and the full gate

**Files:** `AGENTS.md` (a new numbered phase entry at the end of Phase status, in the style of the #373 entry), `DECISIONS.md`, `PUNCHLIST.md`, `MASTER-HOWTO.md` (where Pipe/Lineset types are described, if they are).

- [ ] **Step 1:** `git fetch origin && git log --oneline origin/main -3`; recompute the next free punch number and D-number from `origin/main`'s `PUNCHLIST.md` / `DECISIONS.md` (provisional: #385, D1362+). If they moved, rename in the spec, plan, check labels and commits-to-come.
- [ ] **Step 2:** Write the decisions (one per row of the spec's "Decisions Jeff made" table plus: Hardware-with-`strip` storage, server re-derive, distinct-SKU rule, saved strips are quantity 1, inactive type → convert) and the punch item with Jeff's three follow-ups from the spec's last section.
- [ ] **Step 3: Gate** — record real numbers: `npx tsc --noEmit`; `npx eslint .` (or the repo's lint script); `npm run test:specs`; `npm run test:smoke` (check `df -h /` first; under ~35 GB free run it in slices and say so); `npx next build`.
- [ ] **Step 4: Commit** `docs: #385 connector strip builder`.

---

## Self-review notes

- Spec coverage: setup page (T2), quantities (T1), pricing + estimate line (T3), Assemblies (T4), rename following (T1 rewrite + T2 apply), checks (each task), Jeff follow-ups (T5).
- Deviation from spec, deliberate: the Assemblies builder shows cost only while editing (sell appears on the list row after save, as Hardware does); the type also refuses Active when two roles share a SKU, because a Hardware assembly allows one line per SKU.
