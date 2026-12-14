import type { RuleContext, RuleResult } from "./types.js";

/** R4: la clave no estaba registrada (índice único por tenant). */
export async function evaluateR4(ctx: RuleContext): Promise<RuleResult> {
  const exists = await ctx.ports.duplicates.exists(ctx.tenantId, ctx.invoice.clave);
  return {
    regla: "R4",
    ok: !exists,
    detalle: exists ? "clave ya registrada" : "clave nueva",
  };
}
