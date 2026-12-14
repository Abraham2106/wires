import type { RuleContext, RuleResult } from "./types.js";

const FE_V44_NS = /xml-schemas\/v4\.4\//i;
const XXE_PATTERN = /<!DOCTYPE|<!ENTITY/i;

/** R1: XML bien formado, sin DOCTYPE/ENTITY, namespace 4.4, clave de 50 dígitos. */
export async function evaluateR1(ctx: RuleContext): Promise<RuleResult> {
  const problems: string[] = [];
  if (XXE_PATTERN.test(ctx.rawXml)) problems.push("DOCTYPE/ENTITY presente");
  if (!FE_V44_NS.test(ctx.rawXml)) problems.push("namespace 4.4 ausente");
  if (!/^\d{50}$/.test(ctx.invoice.clave)) problems.push("clave no tiene 50 dígitos");
  if (!ctx.invoice.rootElement) problems.push("raíz desconocida");

  return {
    regla: "R1",
    ok: problems.length === 0,
    detalle:
      problems.length === 0
        ? "XML 4.4 bien formado, sin XXE y con clave de 50 dígitos"
        : problems.join("; "),
  };
}
