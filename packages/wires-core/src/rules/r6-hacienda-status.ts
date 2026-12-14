import type { RuleContext, RuleResult } from "./types.js";

/** R6: Hacienda dice "aceptado" para ese comprobante. */
export async function evaluateR6(ctx: RuleContext): Promise<RuleResult> {
  const status = await ctx.ports.haciendaStatus.consultStatus(ctx.invoice.clave);
  return {
    regla: "R6",
    ok: status.estado === "aceptada",
    detalle: `Hacienda: ${status.estado}${status.detalle ? ` (${status.detalle})` : ""}`,
  };
}
