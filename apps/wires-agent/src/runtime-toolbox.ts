import { buildProposalDraft, type OfflineRuntime } from "@wires/wires-core";
import type { AgentInvoiceView, AgentToolbox } from "./toolbox.js";

/** Toolbox de demo: las mismas operaciones que expone MCP, sin transporte. */
export function createRuntimeToolbox(runtime: OfflineRuntime): AgentToolbox {
  return {
    async invoiceGet(documentId): Promise<AgentInvoiceView> {
      const document = await runtime.getDocument(documentId);
      if (document === null || document.invoice === null) {
        throw new Error("ERR_DOCUMENT_NOT_FOUND");
      }
      const invoice = document.invoice;
      return {
        documentId: document.id,
        estado: document.estado,
        clave: document.clave,
        emisor: {
          nombre: invoice.emisor.nombre,
          numeroIdentificacion: invoice.emisor.numeroIdentificacion,
        },
        receptor: {
          nombre: invoice.receptor.nombre,
          numeroIdentificacion: invoice.receptor.numeroIdentificacion,
        },
        fechaEmision: document.fechaEmision,
        resumen: {
          totalVentaNeta: invoice.resumen.totalVentaNeta,
          totalImpuesto: invoice.resumen.totalImpuesto,
          totalComprobante: invoice.resumen.totalComprobante,
          codigoMoneda: invoice.resumen.codigoMoneda,
        },
        lineas: invoice.lineas.map((line) => ({
          codigoCabys: line.codigoCabys,
          montoTotal: line.montoTotal,
        })),
        reglas: document.reglas.map((rule) => ({
          regla: rule.regla,
          ok: rule.ok,
          detalle: rule.detalle,
        })),
        deadlineAt: document.deadlineAt,
      };
    },

    async suggestAccount(documentId) {
      const document = await runtime.getDocument(documentId);
      if (document === null || document.invoice === null) {
        throw new Error("ERR_DOCUMENT_NOT_FOUND");
      }
      const cabysCodes = document.invoice.lineas
        .map((line) => line.codigoCabys)
        .filter((code): code is string => code !== null);
      return runtime.ports.ledger.suggestAccount({
        emisorCedula: document.invoice.emisor.numeroIdentificacion,
        emisorNombre: document.invoice.emisor.nombre,
        cabysCodes,
      });
    },

    async cabysLookup(codigo) {
      return runtime.ports.cabys.lookup(codigo);
    },

    async deadlineCheck(documentId) {
      const document = await runtime.getDocument(documentId);
      if (document === null || document.deadlineAt === null) {
        throw new Error("ERR_DOCUMENT_NOT_FOUND");
      }
      return {
        deadlineAt: document.deadlineAt,
        diasHabilesRestantes: runtime.ports.deadline.businessDaysRemaining(
          new Date(document.deadlineAt),
          runtime.ports.clock.now(),
        ),
      };
    },

    async createProposal(input) {
      const document = await runtime.getDocument(input.documentId);
      if (document === null || document.invoice === null) {
        throw new Error("ERR_DOCUMENT_NOT_FOUND");
      }
      const draft = buildProposalDraft({
        invoice: document.invoice,
        reglas: document.reglas,
        cuentaContable: input.cuentaContable,
        numeroConsecutivoReceptor: runtime.numeroConsecutivoReceptor,
      });
      const proposal = await runtime.gate.createProposal({
        documentId: document.id,
        action: input.action,
        cuentaContable: input.cuentaContable,
        motivo: input.motivo,
        mensajeReceptorXml: draft.mensajeReceptorXml,
        filaLibro: draft.filaLibro,
        explicacionAgente: input.explicacion,
        modeloUsado: "mock-deterministic",
      });
      return { proposalId: proposal.id, contentHash: proposal.contentHash };
    },

    async explainException(documentId, explicacion) {
      const document = await runtime.getDocument(documentId);
      if (document === null) {
        throw new Error("ERR_DOCUMENT_NOT_FOUND");
      }
      await runtime.ports.audit.append({
        tenantId: runtime.tenantId,
        documentId,
        tipo: "EXCEPTION_RAISED",
        actorType: "AGENT",
        actorId: "wires-agent",
        payloadRedactado: { explicacion },
        creadoEn: runtime.ports.clock.now().toISOString(),
      });
    },
  };
}
