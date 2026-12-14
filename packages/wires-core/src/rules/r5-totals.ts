import { FISCAL_MINOR_SCALE, parseCrMoney } from "@wires/core";
import type { RuleContext, RuleResult } from "./types.js";

/** Tolerancia de una unidad mínima fiscal por redondeos del emisor. */
const TOLERANCE_MINOR = 1n;

function minor(decimal: string, currency: "CRC" | "USD"): bigint {
  return parseCrMoney(decimal, currency, FISCAL_MINOR_SCALE).amountMinor;
}

/**
 * R5: líneas, impuestos y total del comprobante cuadran, en aritmética entera.
 * No usa coma flotante en ninguna comparación.
 */
export async function evaluateR5(ctx: RuleContext): Promise<RuleResult> {
  const inv = ctx.invoice;
  const currency = inv.resumen.codigoMoneda;
  try {
    const lineSum = inv.lineas.reduce(
      (acc, line) => acc + minor(line.montoTotal, currency),
      0n,
    );
    const taxSum = inv.lineas.reduce(
      (acc, line) =>
        acc + line.impuesto.reduce((t, imp) => t + minor(imp.monto, currency), 0n),
      0n,
    );
    const net = minor(inv.resumen.totalVentaNeta, currency);
    const tax = minor(inv.resumen.totalImpuesto, currency);
    const total = minor(inv.resumen.totalComprobante, currency);

    const diffLineas = lineSum - net;
    const diffImpuestos = taxSum - tax;
    const diffTotal = net + tax - total;
    const abs = (v: bigint) => (v < 0n ? -v : v);
    const ok =
      abs(diffLineas) <= TOLERANCE_MINOR &&
      abs(diffImpuestos) <= TOLERANCE_MINOR &&
      abs(diffTotal) <= TOLERANCE_MINOR;

    return {
      regla: "R5",
      ok,
      detalle: ok
        ? "líneas, impuestos y total cuadran"
        : `descuadre: líneas ${diffLineas}, impuestos ${diffImpuestos}, total ${diffTotal} (unidad mínima ${currency})`,
    };
  } catch (err: unknown) {
    return {
      regla: "R5",
      ok: false,
      detalle: `monto inválido: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
