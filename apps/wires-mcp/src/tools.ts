import { redactAuditText, untrustedWrap } from "@wires/core";
import type { OfflineRuntime } from "@wires/wires-core";
import { buildProposalDraft } from "@wires/wires-core";

export interface ToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
}

const str = (description: string): Record<string, unknown> => ({
  type: "string",
  minLength: 1,
  description,
});

const objectSchema = (
  properties: Record<string, unknown>,
  required: string[] = [],
): Record<string, unknown> => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

/**
 * Superficie MCP de wires. No existe herramienta para aprobar, enviar a
 * Hacienda ni lanzar Power Automate: eso cuelga de la compuerta humana.
 */
export const TOOL_DEFINITIONS: readonly ToolDefinition[] = [
  {
    name: "invoice.get",
    description: "Devuelve el documento ya parseado y sus resultados R1 a R8",
    inputSchema: objectSchema({ documentId: str("id del documento") }, ["documentId"]),
  },
  {
    name: "invoice.list_pending",
    description: "Lista la bandeja ordenada por plazo",
    inputSchema: objectSchema({}),
  },
  {
    name: "hacienda.consult_status",
    description: "Estado del comprobante en Hacienda",
    inputSchema: objectSchema({ clave: str("clave de 50 dígitos") }, ["clave"]),
  },
  {
    name: "hacienda.lookup_taxpayer",
    description: "Nombre y situación del emisor",
    inputSchema: objectSchema({ cedula: str("cédula del contribuyente") }, ["cedula"]),
  },
  {
    name: "cabys.lookup",
    description: "Descripción e impuesto de un código CABYS",
    inputSchema: objectSchema({ codigo: str("código CABYS de 13 dígitos") }, ["codigo"]),
  },
  {
    name: "deadline.check",
    description: "Días hábiles que quedan para responder",
    inputSchema: objectSchema({ documentId: str("id del documento") }, ["documentId"]),
  },
  {
    name: "ledger.suggest_account",
    description: "Cuentas usadas antes para ese emisor o CABYS",
    inputSchema: objectSchema({ documentId: str("id del documento") }, ["documentId"]),
  },
  {
    name: "proposal.create",
    description: "Guarda una propuesta en borrador y devuelve su hash",
    inputSchema: objectSchema(
      {
        documentId: str("id del documento"),
        cuentaContable: str("cuenta contable propuesta"),
        motivo: str("motivo de la propuesta"),
        explicacion: str("explicación del agente"),
      },
      ["documentId", "cuentaContable", "motivo", "explicacion"],
    ),
  },
  {
    name: "approval.status",
    description: "Dice si una propuesta tiene aprobación válida",
    inputSchema: objectSchema({ proposalId: str("id de la propuesta") }, ["proposalId"]),
  },
  {
    name: "exception.explain",
    description: "Guarda la explicación del agente para una excepción",
    inputSchema: objectSchema(
      { documentId: str("id del documento"), explicacion: str("explicación") },
      ["documentId", "explicacion"],
    ),
  },
];

function requireString(args: Record<string, unknown>, name: string): string {
  const value = args[name];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`ERR_MCP_ARG_REQUIRED: ${name}`);
  }
  return value;
}

function requireClave(args: Record<string, unknown>): string {
  const clave = requireString(args, "clave");
  if (!/^\d{50}$/.test(clave)) throw new Error("ERR_MCP_ARG_FORMAT: clave");
  return clave;
}

function requireCabys(args: Record<string, unknown>): string {
  const codigo = requireString(args, "codigo");
  if (!/^\d{13}$/.test(codigo)) throw new Error("ERR_MCP_ARG_FORMAT: codigo");
  return codigo;
}

/** Un tenant no puede leer documentos de otro aunque adivine el id. */
async function requireDocument(runtime: OfflineRuntime, documentId: string) {
  const document = await runtime.getDocument(documentId);
  if (document === null) throw new Error("ERR_DOCUMENT_NOT_FOUND");
  if (document.tenantId !== runtime.tenantId) {
    throw new Error("ERR_TENANT_MISMATCH");
  }
  return document;
}

export type ToolHandler = (args: Record<string, unknown>) => Promise<unknown>;

export function createToolHandlers(
  runtime: OfflineRuntime,
): Record<string, ToolHandler> {
  return {
    async "invoice.get"(args) {
      const document = await requireDocument(runtime, requireString(args, "documentId"));
      return untrustedWrap({
        documentId: document.id,
        estado: document.estado,
        clave: document.clave,
        emisor: document.invoice?.emisor ?? null,
        receptor: document.invoice?.receptor ?? null,
        fechaEmision: document.fechaEmision,
        resumen: document.invoice?.resumen ?? null,
        lineas: document.invoice?.lineas ?? [],
        reglas: document.reglas,
        deadlineAt: document.deadlineAt,
      });
    },

    async "invoice.list_pending"() {
      const documents = await runtime.listDocuments();
      return untrustedWrap(
        documents.map((document) => ({
          documentId: document.id,
          clave: document.clave,
          estado: document.estado,
          total: document.total,
          moneda: document.moneda,
          deadlineAt: document.deadlineAt,
        })),
      );
    },

    async "hacienda.consult_status"(args) {
      return untrustedWrap(
        await runtime.ports.haciendaStatus.consultStatus(requireClave(args)),
      );
    },

    async "hacienda.lookup_taxpayer"(args) {
      return untrustedWrap(
        await runtime.ports.taxpayer.lookupTaxpayer(requireString(args, "cedula")),
      );
    },

    async "cabys.lookup"(args) {
      return untrustedWrap(await runtime.ports.cabys.lookup(requireCabys(args)));
    },

    async "deadline.check"(args) {
      const document = await requireDocument(runtime, requireString(args, "documentId"));
      if (document.deadlineAt === null) {
        throw new Error("ERR_DOCUMENT_WITHOUT_DEADLINE");
      }
      const remaining = runtime.ports.deadline.businessDaysRemaining(
        new Date(document.deadlineAt),
        runtime.ports.clock.now(),
      );
      return untrustedWrap({
        deadlineAt: document.deadlineAt,
        diasHabilesRestantes: remaining,
      });
    },

    async "ledger.suggest_account"(args) {
      const document = await requireDocument(runtime, requireString(args, "documentId"));
      if (document.invoice === null) {
        throw new Error("ERR_DOCUMENT_WITHOUT_INVOICE");
      }
      const cabysCodes = document.invoice.lineas
        .map((line) => line.codigoCabys)
        .filter((code): code is string => code !== null);
      return untrustedWrap(
        await runtime.ports.ledger.suggestAccount({
          emisorCedula: document.invoice.emisor.numeroIdentificacion,
          emisorNombre: document.invoice.emisor.nombre,
          cabysCodes,
        }),
      );
    },

    async "proposal.create"(args) {
      const document = await requireDocument(runtime, requireString(args, "documentId"));
      if (document.invoice === null) {
        throw new Error("ERR_DOCUMENT_WITHOUT_INVOICE");
      }
      // El agente no puede pisar una aprobación humana vigente creando otra propuesta.
      const latest = await runtime.approvalStore.latestProposalForDocument(document.id);
      if (latest !== null && (await runtime.gate.check(latest.id)).allowed) {
        throw new Error("ERR_MCP_APPROVAL_ACTIVE");
      }
      const draft = buildProposalDraft({
        invoice: document.invoice,
        reglas: document.reglas,
        cuentaContable: requireString(args, "cuentaContable"),
        numeroConsecutivoReceptor: runtime.numeroConsecutivoReceptor,
      });
      const proposal = await runtime.gate.createProposal({
        documentId: document.id,
        // La acción la fijan las reglas, nunca el agente.
        action: draft.action,
        cuentaContable: requireString(args, "cuentaContable"),
        motivo: requireString(args, "motivo"),
        mensajeReceptorXml: draft.mensajeReceptorXml,
        filaLibro: draft.filaLibro,
        explicacionAgente: requireString(args, "explicacion"),
        modeloUsado: "mcp-agent",
      });
      return {
        proposalId: proposal.id,
        contentHash: proposal.contentHash,
        action: proposal.action,
        version: proposal.version,
      };
    },

    async "approval.status"(args) {
      const proposal = await runtime.approvalStore.getProposal(
        requireString(args, "proposalId"),
      );
      if (proposal === null) throw new Error("ERR_PROPOSAL_NOT_FOUND");
      const document = await runtime.getDocument(proposal.documentId);
      if (document === null || document.tenantId !== runtime.tenantId) {
        throw new Error("ERR_TENANT_MISMATCH");
      }
      return runtime.gate.check(proposal.id);
    },

    async "exception.explain"(args) {
      const documentId = requireString(args, "documentId");
      await requireDocument(runtime, documentId);
      await runtime.ports.audit.append({
        tenantId: runtime.tenantId,
        documentId,
        tipo: "EXCEPTION_RAISED",
        actorType: "AGENT",
        actorId: "wires-agent",
        payloadRedactado: {
          explicacion: redactAuditText(requireString(args, "explicacion")),
        },
        creadoEn: runtime.ports.clock.now().toISOString(),
      });
      return { ok: true, documentId };
    },
  };
}
