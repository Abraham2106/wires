import { redactAuditText } from "@wires/core";
import { rebuildFiscalContent, type OfflineRuntime } from "@wires/wires-core";
import {
  asRecord,
  HttpError,
  optionalString,
} from "./http-utils.js";

export interface DocumentDto {
  readonly id: string;
  readonly clave: string | null;
  readonly emisor: string;
  readonly receptor: string;
  readonly fechaEmision: string | null;
  readonly total: number;
  readonly totalExacto: string | null;
  readonly moneda: string;
  readonly estado: string;
  readonly deadlineAt: string | null;
  readonly diasHabilesRestantes: number | null;
  readonly reglas: ReadonlyArray<{ regla: string; ok: boolean; detalle: string }>;
  readonly propuesta: {
    readonly id: string;
    readonly action: string;
    readonly cuentaContable: string;
    readonly motivo: string;
    readonly explicacionAgente: string;
    readonly contentHash: string;
    readonly version: number;
    readonly aprobada: boolean;
    readonly mensajeReceptorXml: string | null;
    readonly filaLibro: Record<string, unknown> | null;
  } | null;
}

export function createConsoleApi(runtime: OfflineRuntime) {
  async function documentToDto(documentId: string): Promise<DocumentDto> {
    const document = await runtime.getDocument(documentId);
    if (document === null) {
      throw new HttpError(404, "ERR_DOCUMENT_NOT_FOUND", "documento inexistente");
    }
    const proposal = await runtime.approvalStore.latestProposalForDocument(document.id);
    const aprobada =
      proposal === null ? false : (await runtime.gate.check(proposal.id)).allowed;
    const diasHabilesRestantes =
      document.deadlineAt === null
        ? null
        : runtime.ports.deadline.businessDaysRemaining(
            new Date(document.deadlineAt),
            runtime.ports.clock.now(),
          );
    return {
      id: document.id,
      clave: document.clave,
      emisor: document.invoice?.emisor.nombre ?? "",
      receptor: document.invoice?.receptor.nombre ?? "",
      fechaEmision: document.fechaEmision,
      total: document.total === null ? 0 : Number(document.total),
      totalExacto: document.total,
      moneda: document.moneda ?? "CRC",
      estado: document.estado,
      deadlineAt: document.deadlineAt,
      diasHabilesRestantes,
      reglas: document.reglas.map((rule) => ({
        regla: rule.regla,
        ok: rule.ok,
        detalle: rule.detalle,
      })),
      propuesta:
        proposal === null
          ? null
          : {
              id: proposal.id,
              action: proposal.action,
              cuentaContable: proposal.cuentaContable,
              motivo: proposal.motivo,
              explicacionAgente: proposal.explicacionAgente,
              contentHash: proposal.contentHash,
              version: proposal.version,
              aprobada,
              mensajeReceptorXml: proposal.mensajeReceptorXml,
              filaLibro: proposal.filaLibro,
            },
    };
  }

  return {
    async listDocuments(): Promise<{ documents: DocumentDto[] }> {
      const pending = await runtime.listDocuments();
      const documents: DocumentDto[] = [];
      for (const document of pending) {
        documents.push(await documentToDto(document.id));
      }
      return { documents };
    },

    async decide(
      proposalId: string,
      rawBody: unknown,
    ): Promise<{ ok: true; approvalId: string }> {
      const body = asRecord(rawBody);
      const decision = body["decision"];
      if (decision !== "approved" && decision !== "rejected") {
        throw new HttpError(
          400,
          "ERR_DECISION_INVALID",
          'decision debe ser "approved" o "rejected"',
        );
      }
      const actor = optionalString(body, "actor");
      const justificacion = optionalString(body, "justificacion");
      if (actor === undefined || actor.trim().length === 0) {
        throw new HttpError(400, "ERR_ACTOR_REQUIRED", "actor obligatorio");
      }
      if (justificacion === undefined || justificacion.trim().length < 3) {
        throw new HttpError(
          400,
          "ERR_JUSTIFICATION_REQUIRED",
          "justificación de al menos 3 caracteres",
        );
      }
      try {
        const approval = await runtime.gate.decide({
          proposalId,
          decision,
          actor,
          justificacion,
        });
        const proposal = await runtime.approvalStore.getProposal(proposalId);
        await runtime.ports.audit.append({
          tenantId: runtime.tenantId,
          documentId: proposal?.documentId ?? null,
          tipo: decision === "approved" ? "APPROVAL_GRANTED" : "APPROVAL_REJECTED",
          actorType: "HUMAN",
          actorId: actor,
          payloadRedactado: {
            proposalId,
            approvalId: approval.id,
            contentHash: approval.contentHash,
            justificacion: redactAuditText(justificacion),
          },
          creadoEn: runtime.ports.clock.now().toISOString(),
        });
        return { ok: true, approvalId: approval.id };
      } catch (err: unknown) {
        throw mapGateError(err);
      }
    },

    async edit(proposalId: string, rawBody: unknown): Promise<{ ok: true; propuesta: unknown }> {
      const body = asRecord(rawBody);
      const action = body["action"];
      if (
        action !== undefined &&
        action !== "ACCEPT" &&
        action !== "PARTIAL" &&
        action !== "REJECT"
      ) {
        throw new HttpError(400, "ERR_ACTION_INVALID", "acción inválida");
      }
      const current = await runtime.approvalStore.getProposal(proposalId);
      if (current === null) {
        throw new HttpError(404, "ERR_PROPOSAL_NOT_FOUND", "propuesta inexistente");
      }
      const cuentaContable = optionalString(body, "cuentaContable");
      const motivo = optionalString(body, "motivo");
      const nextAction =
        action === undefined ? current.action : (action as "ACCEPT" | "PARTIAL" | "REJECT");
      const nextCuenta = cuentaContable ?? current.cuentaContable;
      const fiscalChanged =
        nextAction !== current.action || nextCuenta !== current.cuentaContable;
      const document = await runtime.getDocument(current.documentId);
      const fiscalPatch =
        fiscalChanged && document?.invoice !== null && document?.invoice !== undefined
          ? rebuildFiscalContent(
              document.invoice,
              nextAction,
              nextCuenta,
              runtime.numeroConsecutivoReceptor,
              motivo ?? current.motivo,
            )
          : {};
      try {
        const edited = await runtime.gate.editProposal(proposalId, {
          ...(action === undefined ? {} : { action }),
          ...(cuentaContable === undefined ? {} : { cuentaContable }),
          ...(motivo === undefined ? {} : { motivo }),
          ...fiscalPatch,
        });
        await runtime.ports.audit.append({
          tenantId: runtime.tenantId,
          documentId: edited.documentId,
          tipo: "APPROVAL_INVALIDATED",
          actorType: "HUMAN",
          actorId: optionalString(body, "actor") ?? "consola",
          payloadRedactado: {
            proposalId: edited.id,
            version: edited.version,
            contentHash: edited.contentHash,
          },
          creadoEn: runtime.ports.clock.now().toISOString(),
        });
        return {
          ok: true,
          propuesta: {
            id: edited.id,
            version: edited.version,
            contentHash: edited.contentHash,
            action: edited.action,
            cuentaContable: edited.cuentaContable,
            motivo: edited.motivo,
          },
        };
      } catch (err: unknown) {
        throw mapGateError(err);
      }
    },
  };
}

function mapGateError(err: unknown): HttpError {
  if (err instanceof Error && err.name === "ZodError") {
    return new HttpError(400, "ERR_VALIDATION", "datos inválidos para la compuerta");
  }
  const message = err instanceof Error ? err.message : String(err);
  if (message.includes("ERR_GATE_PROPOSAL_NOT_FOUND")) {
    return new HttpError(404, "ERR_PROPOSAL_NOT_FOUND", "propuesta inexistente");
  }
  if (
    message.includes("ERR_GATE_SUPERSEDED_PROPOSAL") ||
    message.includes("ERR_GATE_PROPOSAL_TAMPERED") ||
    message.includes("ERR_GATE_VERSION_NOT_INCREASING")
  ) {
    return new HttpError(409, message.split(":")[0] ?? "ERR_GATE_CONFLICT", message);
  }
  if (
    message.includes("ERR_GATE_ACTOR_REQUIRED") ||
    message.includes("ERR_GATE_JUSTIFICATION_REQUIRED")
  ) {
    return new HttpError(400, message.split(":")[0] ?? "ERR_GATE_ARG", message);
  }
  return new HttpError(500, "ERR_INTERNAL", message);
}
