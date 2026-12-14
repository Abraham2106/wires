import type { ParsedInvoice } from "@wires/core";

/** Forma mínima de un resultado de regla; evita acoplar el builder a R1..R8. */
export interface RuleLike {
  readonly regla: string;
  readonly ok: boolean;
  readonly detalle: string;
}

export interface MensajeReceptorInput {
  readonly clave: string;
  readonly cedulaEmisor: string;
  readonly fechaEmisionDoc: string;
  /** 1 = aceptación total, 2 = aceptación parcial, 3 = rechazo. */
  readonly mensaje: 1 | 2 | 3;
  readonly montoTotalImpuesto: string;
  readonly totalFactura: string;
  readonly cedulaReceptor: string;
  readonly numeroConsecutivoReceptor: string;
  readonly detalleMensaje?: string;
}

const MENSAJE_RECEPTOR_NS =
  "https://cdn.comprobanteselectronicos.go.cr/xml-schemas/v4.4/mensajeReceptor";

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * Borrador del Mensaje Receptor 4.4.
 *
 * IMPORTANTE: es una plantilla de desarrollo para el simulador y el sandbox,
 * NO un documento certificado. En producción se genera con
 * `buildMensajeReceptorXml` del SDK oficial y se prueba contra el sandbox con
 * la numeración consecutiva que asigne la pyme.
 */
export function buildMensajeReceptorXml(input: MensajeReceptorInput): string {
  const detalle =
    input.detalleMensaje !== undefined && input.detalleMensaje.length > 0
      ? `\n  <DetalleMensaje>${escapeXml(input.detalleMensaje)}</DetalleMensaje>`
      : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<MensajeReceptor xmlns="${MENSAJE_RECEPTOR_NS}">
  <Clave>${escapeXml(input.clave)}</Clave>
  <NumeroCedulaEmisor>${escapeXml(input.cedulaEmisor)}</NumeroCedulaEmisor>
  <FechaEmisionDoc>${escapeXml(input.fechaEmisionDoc)}</FechaEmisionDoc>
  <Mensaje>${input.mensaje}</Mensaje>${detalle}
  <MontoTotalImpuesto>${escapeXml(input.montoTotalImpuesto)}</MontoTotalImpuesto>
  <TotalFactura>${escapeXml(input.totalFactura)}</TotalFactura>
  <NumeroCedulaReceptor>${escapeXml(input.cedulaReceptor)}</NumeroCedulaReceptor>
  <NumeroConsecutivoReceptor>${escapeXml(input.numeroConsecutivoReceptor)}</NumeroConsecutivoReceptor>
</MensajeReceptor>`;
}

export type ProposalAction = "ACCEPT" | "PARTIAL" | "REJECT";

export function mensajeCodeForAction(action: ProposalAction): 1 | 2 | 3 {
  return action === "ACCEPT" ? 1 : action === "PARTIAL" ? 2 : 3;
}

export type FilaLibroDraft = {
  fecha: string;
  emisor: string;
  cedulaEmisor: string;
  clave: string;
  tipoDocumento: string;
  cuentaContable: string;
  subtotal: number;
  impuesto: number;
  total: number;
  moneda: "CRC" | "USD";
};

function toLedgerNumber(decimal: string): number {
  // Conserva 2 decimales sin arrastrar errores de coma flotante.
  const [whole = "0", frac = ""] = decimal.split(".");
  const cents = (frac + "00").slice(0, 2);
  return Number(`${whole}.${cents}`);
}

export function formatMoney(decimal: string, moneda: "CRC" | "USD"): string {
  const symbol = moneda === "CRC" ? "₡" : "$";
  return `${symbol}${toLedgerNumber(decimal).toLocaleString("es-CR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

/** Mensaje Receptor coherente con la acción elegida. */
export function buildMensajeReceptorForInvoice(
  invoice: ParsedInvoice,
  action: ProposalAction,
  numeroConsecutivoReceptor: string,
  detalleMensaje?: string,
): string {
  return buildMensajeReceptorXml({
    clave: invoice.clave,
    cedulaEmisor: invoice.emisor.numeroIdentificacion,
    fechaEmisionDoc: invoice.fechaEmision,
    mensaje: mensajeCodeForAction(action),
    montoTotalImpuesto: invoice.resumen.totalImpuesto,
    totalFactura: invoice.resumen.totalComprobante,
    cedulaReceptor: invoice.receptor.numeroIdentificacion,
    numeroConsecutivoReceptor,
    ...(detalleMensaje === undefined ? {} : { detalleMensaje }),
  });
}

/** Fila del libro coherente con la cuenta contable elegida. */
export function buildFilaLibro(
  invoice: ParsedInvoice,
  cuentaContable: string,
): FilaLibroDraft {
  return {
    fecha: invoice.fechaEmision.slice(0, 10),
    emisor: invoice.emisor.nombre,
    cedulaEmisor: invoice.emisor.numeroIdentificacion,
    clave: invoice.clave,
    tipoDocumento: invoice.tipoComprobante,
    cuentaContable,
    subtotal: toLedgerNumber(invoice.resumen.totalVentaNeta),
    impuesto: toLedgerNumber(invoice.resumen.totalImpuesto),
    total: toLedgerNumber(invoice.resumen.totalComprobante),
    moneda: invoice.resumen.codigoMoneda,
  };
}

/**
 * Rehace los artefactos fiscales cuando una persona cambia la acción o la
 * cuenta. Sin esto se aprobaría un hash con un Mensaje Receptor viejo.
 */
export function rebuildFiscalContent(
  invoice: ParsedInvoice,
  action: ProposalAction,
  cuentaContable: string,
  numeroConsecutivoReceptor: string,
  motivo?: string,
): { mensajeReceptorXml: string; filaLibro: FilaLibroDraft } {
  return {
    mensajeReceptorXml: buildMensajeReceptorForInvoice(
      invoice,
      action,
      numeroConsecutivoReceptor,
      action === "REJECT" ? motivo?.slice(0, 180) : undefined,
    ),
    filaLibro: buildFilaLibro(invoice, cuentaContable),
  };
}

export interface ProposalDraft {
  readonly action: ProposalAction;
  readonly motivo: string;
  readonly mensajeReceptorXml: string | null;
  readonly filaLibro: FilaLibroDraft | null;
  readonly explicacionAgente: string;
}

export interface BuildProposalDraftInput {
  readonly invoice: ParsedInvoice;
  readonly reglas: readonly RuleLike[];
  readonly cuentaContable: string;
  readonly numeroConsecutivoReceptor: string;
  readonly cabysDescripcion?: string;
}

/**
 * Arma la propuesta a partir del resultado determinista de las reglas.
 * El agente explica, pero la acción la deciden las reglas.
 */
export function buildProposalDraft(input: BuildProposalDraftInput): ProposalDraft {
  const { invoice, reglas } = input;
  const failed = reglas.filter((r) => !r.ok);
  const onlyTotalsFailed = failed.length === 1 && failed[0]?.regla === "R5";

  let action: ProposalAction;
  let motivo: string;
  if (failed.length === 0) {
    action = "ACCEPT";
    motivo = "R1-R8 en verde: factura válida para aceptación total";
  } else if (onlyTotalsFailed) {
    action = "PARTIAL";
    motivo = `Aceptación parcial: totales no cuadran (${failed[0]?.detalle ?? "R5"})`;
  } else {
    action = "REJECT";
    motivo = `Rechazo: ${failed.map((r) => `${r.regla} ${r.detalle}`).join("; ")}`;
  }

  const { mensajeReceptorXml, filaLibro } = rebuildFiscalContent(
    invoice,
    action,
    input.cuentaContable,
    input.numeroConsecutivoReceptor,
    motivo,
  );

  const cabys = input.cabysDescripcion
    ? ` Servicio principal: ${input.cabysDescripcion}.`
    : "";
  const explicacionAgente =
    failed.length === 0
      ? `Todas las reglas pasaron; propongo la cuenta ${input.cuentaContable} para este comprobante.${cabys}`
      : `La factura tiene ${failed.length} regla(s) en rojo (${failed
          .map((r) => r.regla)
          .join(", ")}). Propongo ${action} con este motivo: ${motivo}.`;

  return { action, motivo, mensajeReceptorXml, filaLibro, explicacionAgente };
}
