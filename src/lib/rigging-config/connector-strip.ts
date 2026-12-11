import { MAX_TRACK_QTY } from "@/lib/track-engine";
import { STRIP_LIMITS, STRIP_TYPES_HOME, type StripConfig, type StripType } from "./types";

/** #385 — how many of each connector-strip role one configuration buys. Pure; pricing is estimator/rigging-bom.ts. */
export type StripRole = "perFoot" | "connector" | "bracket";
export type StripRow = { role: StripRole; qty: number; sku?: string };
export type StripResult = { rows: StripRow[]; errors: string[]; warnings: string[]; outletSpacingIn: number | null };

const ceilSafe = (x: number) => Math.ceil(x - 1e-9);
const whole = (n: unknown, max: number): n is number => typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= max;

export function stripQuantities(config: StripConfig, type: StripType): StripResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const { lengthFt, connectors, qty, circuits, connectorSku } = config;
  const spacing = config.bracketSpacingFt ?? type.bracketSpacingFt;
  if (!(typeof lengthFt === "number" && Number.isInteger(lengthFt) && lengthFt >= 1)) errors.push("Enter the strip length in whole feet.");
  else if (lengthFt > STRIP_LIMITS.lengthFt) errors.push(`A strip is at most ${STRIP_LIMITS.lengthFt}'.`);
  if (!(typeof connectors === "number" && Number.isInteger(connectors) && connectors >= 1)) errors.push("Enter the number of connectors.");
  else if (connectors > STRIP_LIMITS.connectors) errors.push(`A strip has at most ${STRIP_LIMITS.connectors} connectors.`);
  if (circuits !== undefined && !whole(circuits, STRIP_LIMITS.circuits)) errors.push(`Circuits is a whole number from 1 to ${STRIP_LIMITS.circuits}.`);
  if (!whole(qty, MAX_TRACK_QTY)) errors.push(`Quantity is a whole number from 1 to ${MAX_TRACK_QTY}.`);
  if (!(typeof spacing === "number" && Number.isFinite(spacing) && spacing > 0)) errors.push("Enter the bracket spacing.");
  else if (spacing < STRIP_LIMITS.minBracketSpacingFt) errors.push(`Bracket spacing is at least ${STRIP_LIMITS.minBracketSpacingFt}'.`);
  else if (spacing > STRIP_LIMITS.bracketSpacingFt) errors.push(`Bracket spacing is at most ${STRIP_LIMITS.bracketSpacingFt}'.`);
  if (!connectorSku) errors.push("Pick a connector.");
  else if (!type.connectors.some((c) => c.sku === connectorSku)) errors.push(`${connectorSku} isn't a connector on ${type.name} — pick one in ${STRIP_TYPES_HOME}.`);
  if (errors.length) return { rows: [], errors, warnings, outletSpacingIn: null };

  if (circuits !== undefined && circuits > connectors) warnings.push("More circuits than connectors — check the count.");
  const rows: StripRow[] = [
    { role: "perFoot", qty: lengthFt * qty, sku: type.perFootSku },
    { role: "connector", qty: connectors * qty, sku: connectorSku },
    { role: "bracket", qty: (ceilSafe(lengthFt / spacing) + 1) * qty, sku: type.bracketSku },
  ];
  return { rows, errors, warnings, outletSpacingIn: (lengthFt * 12) / connectors };
}

/** The connector's display name: the type's label, else the part's description, else its SKU. */
export function stripConnectorLabel(type: Pick<StripType, "connectors">, sku: string, partDesc?: string): string {
  return type.connectors.find((c) => c.sku === sku)?.label || partDesc || sku;
}

export function stripDefaultName(c: Pick<StripConfig, "lengthFt" | "connectors" | "circuits">, connectorLabel: string): string {
  return `Connector strip ${c.lengthFt}' · ${c.connectors} × ${connectorLabel}${c.circuits !== undefined ? ` · ${c.circuits} ckt` : ""}`;
}
