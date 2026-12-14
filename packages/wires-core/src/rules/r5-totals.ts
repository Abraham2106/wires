import { FISCAL_MINOR_SCALE, parseCrMoney } from "@wires/core";
import type { RuleContext, RuleResult } from "./types.js";

/** Tolerancia de un céntimo (en escala fiscal de 5 decimales). */
const TOLERANCE_MINOR = 100n;

/** Escala para leer la tarifa de impuesto: 13.000000 = 6 decimales. */
const RATE_SCALE = 1_000_000n;

function minor(decimal: string, currency: "CRC" | "USD"): bigint {
  return parseCrMoney(decimal, currency, FISCAL_MINOR_SCALE).amountMinor;
}

function rateMinor(tarifa: string): bigint {
  return parseCrMoney(tarifa, "CRC", RATE_SCALE).amountMinor;
}

function abs(value: bigint): bigint {
  return value < 0n ? -value : value;
}

/**
 * R5: líneas, impuestos y total del comprobante cuadran, en aritmética entera.
 *
 * Además de sumar, verifica que:
 * - cada impuesto corresponda a `MontoTotal × Tarifa`;
 * - `MontoTotalLinea = MontoTotal + impuestos` cuando la línea no tiene descuento;
 * - `TotalVentaNeta + TotalImpuesto = TotalComprobante`.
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

    const problems: string[] = [];
    if (abs(lineSum - net) > TOLERANCE_MINOR) {
      problems.push(`suma de líneas ${lineSum} ≠ TotalVentaNeta ${net}`);
    }
    if (abs(taxSum - tax) > TOLERANCE_MINOR) {
      problems.push(`suma de impuestos ${taxSum} ≠ TotalImpuesto ${tax}`);
    }
    if (abs(net + tax - total) > TOLERANCE_MINOR) {
      problems.push(`TotalVentaNeta + TotalImpuesto ${net + tax} ≠ Total ${total}`);
    }

    for (const [index, line] of inv.lineas.entries()) {
      const lineTotal = minor(line.montoTotal, currency);
      const lineTax = line.impuesto.reduce(
        (acc, imp) => acc + minor(imp.monto, currency),
        0n,
      );

      if (line.montoTotalLinea !== null && !line.tieneDescuento) {
        const declared = minor(line.montoTotalLinea, currency);
        if (abs(lineTotal + lineTax - declared) > TOLERANCE_MINOR) {
          problems.push(
            `línea ${index + 1}: MontoTotalLinea ${declared} ≠ MontoTotal + impuestos ${lineTotal + lineTax}`,
          );
        }
      }

      for (const imp of line.impuesto) {
        const rate = rateMinor(imp.tarifa);
        if (rate === 0n) continue;
        const expected = (lineTotal * rate) / (100n * RATE_SCALE);
        if (abs(expected - minor(imp.monto, currency)) > TOLERANCE_MINOR) {
          problems.push(
            `línea ${index + 1}: impuesto no corresponde a la tarifa ${imp.tarifa}`,
          );
        }
      }
    }

    return {
      regla: "R5",
      ok: problems.length === 0,
      detalle:
        problems.length === 0
          ? "líneas, impuestos y total cuadran"
          : problems.join("; "),
    };
  } catch (err: unknown) {
    return {
      regla: "R5",
      ok: false,
      detalle: `monto inválido: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
