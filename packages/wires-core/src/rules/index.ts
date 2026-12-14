import { evaluateR1 } from "./r1-xml.js";
import { evaluateR2 } from "./r2-signature.js";
import { evaluateR3 } from "./r3-receptor.js";
import { evaluateR4 } from "./r4-duplicate.js";
import { evaluateR5 } from "./r5-totals.js";
import { evaluateR6 } from "./r6-hacienda-status.js";
import { evaluateR7 } from "./r7-emisor.js";
import { evaluateR8 } from "./r8-deadline.js";
import {
  RULE_NAMES,
  type RuleContext,
  type RuleEvaluator,
  type RuleResult,
} from "./types.js";

const EVALUATORS: readonly RuleEvaluator[] = [
  evaluateR1,
  evaluateR2,
  evaluateR3,
  evaluateR4,
  evaluateR5,
  evaluateR6,
  evaluateR7,
  evaluateR8,
];

/**
 * Las reglas deciden si una factura es válida; el agente solo explica el
 * resultado. Se ejecutan en orden R1..R8 para que la primera falla sea clara.
 */
export async function evaluateAllRules(ctx: RuleContext): Promise<RuleResult[]> {
  const results: RuleResult[] = [];
  for (const [index, evaluator] of EVALUATORS.entries()) {
    const regla = RULE_NAMES[index];
    if (regla === undefined) continue;
    try {
      results.push(await evaluator(ctx));
    } catch (err: unknown) {
      // Una caída de red (Hacienda, padrón, firma) es sistema, no negocio:
      // se marca para que el robot reintente en vez de cerrar el caso.
      results.push({
        regla,
        ok: false,
        detalle: `error de sistema: ${err instanceof Error ? err.message : String(err)}`,
        sistema: true,
      });
    }
  }
  return results;
}

export * from "./types.js";
