import type { RuleContext, RuleResult } from "./types.js";

/** R8: quedan días hábiles para responder antes del plazo de 8 días. */
export async function evaluateR8(ctx: RuleContext): Promise<RuleResult> {
  const deadline = ctx.ports.deadline.deadlineFor(new Date(ctx.invoice.fechaEmision));
  const remaining = ctx.ports.deadline.businessDaysRemaining(
    deadline,
    ctx.ports.clock.now(),
  );
  const ok = remaining >= 0;
  return {
    regla: "R8",
    ok,
    detalle: ok
      ? `quedan ${remaining} días hábiles (vence ${deadline.toISOString().slice(0, 10)})`
      : `plazo vencido hace ${Math.abs(remaining)} días hábiles`,
  };
}
