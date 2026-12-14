import type { ParsedInvoice } from "@wires/core";
import type { WiresPorts } from "../ports.js";

export const RULE_NAMES = ["R1", "R2", "R3", "R4", "R5", "R6", "R7", "R8"] as const;
export type RuleName = (typeof RULE_NAMES)[number];

export interface RuleResult {
  readonly regla: RuleName;
  readonly ok: boolean;
  readonly detalle: string;
  /** true = excepción de sistema (se reintenta), no de negocio. */
  readonly sistema?: boolean;
}

export interface RuleContext {
  readonly tenantId: string;
  readonly pymeCedula: string;
  readonly invoice: ParsedInvoice;
  readonly rawXml: string;
  readonly ports: WiresPorts;
}

export type RuleEvaluator = (ctx: RuleContext) => Promise<RuleResult>;
