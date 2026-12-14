import type { RuleContext, RuleResult } from "./types.js";

/** R2: firma digital XAdES válida. */
export async function evaluateR2(ctx: RuleContext): Promise<RuleResult> {
  const result = await ctx.ports.signatures.verify(ctx.rawXml);
  return {
    regla: "R2",
    ok: result.valid,
    detalle: result.valid
      ? "firma digital válida"
      : `firma inválida${result.detail ? `: ${result.detail}` : ""}`,
  };
}
