import type { FixtureLine } from "@/lib/fixture-assemblies";
import { stripConnectorLabel, stripQuantities } from "./connector-strip";
import { sanitizeStripConfig, type StripConfig, type StripType } from "./types";

/**
 * #385 — a saved connector strip (Design → Assemblies). Pure: the Assemblies
 * action and the harness both use it. A strip assembly is a Hardware record
 * that remembers its inputs; its `parts` list is always re-derived here, never
 * trusted from the client.
 */

export const STRIP_TYPE_INACTIVE = "This strip's type is no longer active — open it and convert it to plain Hardware.";

/** The Hardware parts list one strip buys (qty is always 1 strip, whatever the config says). */
export function stripAssemblyParts(config: StripConfig, type: StripType): { ok: true; parts: FixtureLine[] } | { ok: false; errors: string[] } {
  const q = stripQuantities({ ...config, qty: 1 }, type);
  if (q.errors.length) return { ok: false, errors: q.errors };
  const qty = (role: "perFoot" | "connector" | "bracket") => q.rows.find((r) => r.role === role)?.qty ?? 0;
  const missing = (what: string) => ({ ok: false as const, errors: [`Map the ${what} part in ${type.name}.`] });
  if (!type.perFootSku) return missing("per-foot");
  if (!type.bracketSku) return missing("bracket");
  return {
    ok: true,
    parts: [
      { sku: type.perFootSku, label: "Strip (per foot)", qty: qty("perFoot") },
      { sku: config.connectorSku, label: `Connector (${stripConnectorLabel(type, config.connectorSku)})`, qty: qty("connector") },
      { sku: type.bracketSku, label: "Hanging bracket", qty: qty("bracket") },
    ],
  };
}

/**
 * The server rule for a save: a Hardware input carrying a `strip` has its
 * `parts` replaced by the derived ones. Anything else is returned untouched
 * (same reference).
 */
export function applyStripToInput<T extends { kind?: unknown; strip?: unknown; parts?: unknown }>(
  input: T,
  types: readonly StripType[]
): { ok: true; input: T } | { ok: false; error: string } {
  if (!input || input.kind !== "hardware" || input.strip == null) return { ok: true, input };
  const config = sanitizeStripConfig(input.strip);
  if (!config) return { ok: false, error: "This strip is missing its type or connector." };
  const type = types.find((t) => t.id === config.typeId);
  if (!type || !type.active) return { ok: false, error: STRIP_TYPE_INACTIVE };
  const derived = stripAssemblyParts(config, type);
  if (!derived.ok) return { ok: false, error: derived.errors[0] };
  return { ok: true, input: { ...input, strip: { ...config, qty: 1 }, parts: derived.parts } };
}
