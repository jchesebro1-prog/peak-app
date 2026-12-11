# Connector strip builder (#385)

Jeff, 2026-12-10: add a function inside Assemblies that lets us easily build our own connector strips, following
ETC's 9900 Series rule: (strip length in feet × price per foot) + (connector type × quantity of connectors). The
rule only covers a strip with one connector type and evenly spaced outlets.

Punch #385. Decisions D1362 onward (provisional: recheck against `origin/main` before the docs step).

## Decisions Jeff made

| Question | Answer |
|---|---|
| Where do the per-foot and per-connector prices come from? | Catalog parts, so the ETC price sync keeps strips current |
| Where is the builder used? | Design → Assemblies (saved strips) and a pop-up on an Estimator system |
| What else does a strip carry? | Brackets worked out from length, and a circuit count (name only, no price) |
| How are the parts chosen? | Strip types in Estimating Rules, set up once |
| How is a saved strip stored? | As a Hardware assembly that remembers its strip inputs |
| Length | Whole feet; the per-foot part's quantity equals the length |
| Brackets | `ceil(length ÷ spacing) + 1`, the pipe-clamp rule |

## Not in scope

- Strips with mixed connector types, uneven spacing, or built-in data (DMX / Net). ETC quotes those.
- Pigtail length, feed cable, terminal boxes, labor. These stay separate lines.
- A new assembly kind. A saved strip is a Hardware assembly.
- Seeding part numbers. The type list starts empty.
- The portal, Quick Design and the Grid Equipment map (a saved strip reaches them only as the Hardware assembly it
  is).

## Setup: Estimating Rules → Connector strip types

`/estimating-rules/connector-strip-types`, built like Pipe types (same permissions, same save / activate / delete
behaviour, ids allocated on the server and never reused).

A strip type:

| Field | Notes |
|---|---|
| Name, Manufacturer | e.g. "9900 Series", "ETC" |
| Per-foot part | One catalog SKU. A warning, never a block, when its unit isn't a foot unit (`isFootUnit`) |
| Connectors | 1 to 30 catalog SKUs, each with an optional short label (e.g. "L5-20"); blank label uses the part's description |
| Bracket part | One catalog SKU |
| Bracket spacing (ft) | 1 to 40 |
| Active | Refused until the per-foot part, at least one connector and the bracket are mapped to parts still in the catalog, and spacing is set |

Stored in one settings blob, `connector_strip_types`, one key per type id, a delete writes null. It survives the
go-live reset like every rate blob. Catalog renames (#304) follow the SKUs in the blob.

## The quantities

`src/lib/rigging-config/connector-strip.ts`, pure:

```
config   = { typeId, lengthFt, connectorSku, connectors, circuits?, qty, bracketSpacingFt?, label? }
perFoot  = lengthFt × qty
conns    = connectors × qty
brackets = (ceil(lengthFt / spacing) + 1) × qty
spacing  = config.bracketSpacingFt ?? type.bracketSpacingFt
outletSpacingIn = lengthFt × 12 / connectors      (information only)
```

Limits: length a whole number 1 to 200; connectors whole 1 to 200; circuits blank or whole 1 to 200; quantity whole
1 to `MAX_TRACK_QTY`; the connector must be one of the type's connectors. A warning, not a block, when circuits
exceeds connectors.

Test case: 40' strip, 20 connectors, spacing 5', quantity 1 gives 40 ft of the per-foot part, 20 connectors,
9 brackets, outlets 24" apart.

Default name: `Connector strip 40' · 20 × L5-20 · 20 ckt` (the circuit part is left out when blank).

## Pricing

`estimator/rigging-bom.ts` gains `stripBom(config, type, catalog, tierMargin)`, built on the existing `priceRows`:
three wanted rows (per-foot `unit: "foot"`, connector, bracket `mount: true`), each a catalog part. Cost is catalog
cost × quantity; sell is at the tier markup, exactly as a pipe line. A part with no cost or price warns; a part gone
from the catalog blocks by name.

ETC's "list price" formula is the same sum taken at list; we price from our cost, like every other line.

## On an estimate

- **+ Configure connector strip** beside **+ Configure lineset** on every system, shown wherever
  **+ Configure pipe** is shown.
- `StripModal` follows `PipeModal`: live parts table, cost and sell; errors disable Add; reopening shows **Update**
  and re-prices at today's catalog; a deleted type opens read-only with the saved parts; no active type shows a link
  to the Rules page.
- It adds one lot line: SKU prefix `STR-`, the parts in `components`, the inputs in `SpecItem.rigging` as
  `{ kind: "strip", … }`. `isConfiguredLine` already covers it, so tier re-pricing, copy pricing and the sent-quote
  re-price lock treat it as a pipe line. Every reader that switches on `rigging.kind` gains the third case.

## In Design → Assemblies

- A **Connector strip** button beside **Hardware** in the new-assembly row opens the same builder form (no tier:
  it shows cost and the assembly's sell at the Assemblies default, as Hardware does).
- Save writes a Hardware `FixtureRecord`: `parts` are the three worked-out lines (per-foot part qty = length,
  connector qty, bracket qty; strip quantity is always 1 on a saved assembly), plus an optional
  `strip: StripConfig` field holding the inputs.
- `saveFixture` re-derives `parts` from `strip` on the server whenever `strip` is present, so a saved strip's parts
  can't drift from its inputs.
- A strip whose type was deleted or made inactive keeps its stored parts and still prices. The builder opens it
  read-only with **Convert to plain Hardware**, which drops `strip` and leaves an ordinary Hardware assembly.
- Edit on a record with `strip` opens the builder, not the parts form. The list row reads "Hardware · Connector
  strip".
- Everything else reads it as Hardware: Estimator and Grid pickers, datasheet coverage, portal packages, lineset
  role sources. Its cost follows the catalog live.

## Files

| File | Change |
|---|---|
| `src/lib/rigging-config/types.ts` | `StripType`, `StripConfig`, blob name, sanitizers, problems, `RiggingConfig` third member |
| `src/lib/rigging-config/connector-strip.ts` | `stripQuantities`, `stripDefaultName` (new) |
| `src/lib/stores/rigging-types.ts` | list / save / delete strip types |
| `src/app/(app)/estimating-rules/connector-strip-types/` | Rules page (new) |
| `src/app/(app)/estimator/rigging-bom.ts` | `stripBom`, `stripLine` |
| `src/app/(app)/estimator/strip-modal.tsx`, `strip-form.tsx` | modal + the shared form (new) |
| `src/app/(app)/estimator/section-card.tsx`, state hook, types | the button, draft state, `rigging.kind === "strip"` |
| `src/lib/fixture-assemblies.ts`, `src/lib/stores/fixtures.ts` | optional `strip` on Hardware; server re-derive on save |
| `src/app/(app)/design/assemblies/` | button, builder host, row label |
| `src/lib/catalog-rename/` | the new blob in the rename steps |
| `scripts/test-rigging-config.ts` (or the #373 harness file) | checks below |

No migration, no env vars. Roll forward, don't roll back: an older build shows a strip estimate line with a PIPE
badge and opens it read-only in the lineset pop-up, and editing a strip assembly in an older build's plain Hardware
form leaves a stale `strip` config behind.

## Checks

- `stripQuantities`: the test case; quantity multiplies; spacing override; every limit; connector not on the type.
- Type sanitize / problems / input errors, including a dead SKU blocking Active.
- `stripBom`: priced rows, missing part blocks by name, foot-unit warning, zero-cost warning.
- Parity: a saved strip assembly's cost equals the estimate line's cost for the same inputs.
- `saveFixture` re-derives parts from `strip`; a tampered `parts` payload is overwritten; plain Hardware untouched.
- Smoke: the Rules page and Assemblies page render.
- Gate: tsc, eslint, `test:specs`, `test:smoke` (in slices if disk is short), `next build`.

## For Jeff after it ships

- Confirm ETC's per-foot and connector rows exist as catalog parts in production; add any that the price sync
  didn't bring in.
- Create the 9900 Series type, map the parts, set the bracket and spacing, make it Active.
- Build one strip in Assemblies and one on an estimate and compare against ETC's price sheet.
