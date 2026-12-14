import { normalizeCrIdentification } from "@wires/core";
import type { RuleContext, RuleResult } from "./types.js";

/** R3: el receptor es la pyme. Si no, se archiva y no se responde. */
export async function evaluateR3(ctx: RuleContext): Promise<RuleResult> {
  const expected = normalizeCrIdentification(ctx.pymeCedula);
  const actual = normalizeCrIdentification(ctx.invoice.receptor.numeroIdentificacion);
  if (expected === null) {
    return { regla: "R3", ok: false, detalle: "cédula de la pyme mal configurada" };
  }
  if (actual === null) {
    return { regla: "R3", ok: false, detalle: "receptor sin cédula válida" };
  }
  const ok = expected === actual;
  return {
    regla: "R3",
    ok,
    detalle: ok
      ? "el receptor es la pyme"
      : `el receptor ${actual} no es la pyme ${expected}`,
  };
}
