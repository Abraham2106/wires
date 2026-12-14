import type { RuleContext, RuleResult } from "./types.js";

/** R7: el emisor existe y está activo según el pasaporte de Hacienda. */
export async function evaluateR7(ctx: RuleContext): Promise<RuleResult> {
  const taxpayer = await ctx.ports.taxpayer.lookupTaxpayer(
    ctx.invoice.emisor.numeroIdentificacion,
  );
  if (taxpayer === null) {
    return { regla: "R7", ok: false, detalle: "emisor no encontrado" };
  }
  return {
    regla: "R7",
    ok: taxpayer.activo,
    detalle: taxpayer.activo
      ? `emisor activo: ${taxpayer.nombre}`
      : `emisor inactivo: ${taxpayer.nombre}`,
  };
}
