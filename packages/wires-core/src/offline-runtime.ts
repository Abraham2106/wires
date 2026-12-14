import { ApprovalGate, type ApprovalStore, InMemoryApprovalStore } from "@wires/approval-gate";
import {
  appendAuditEvent,
  verifyAuditChain,
  type AuditEvent,
  type AuditEventInput,
  type Proposal,
} from "@wires/core";
import {
  businessDaysRemaining as computeBusinessDaysRemaining,
  deadlineFor as computeDeadline,
  getObservedHolidaysForYear,
} from "./deadline.js";
import { IngestService, type IngestResult } from "./ingest.js";
import type {
  AuditSinkPort,
  DocumentRecord,
  DocumentStorePort,
  WiresPorts,
} from "./ports.js";
import { buildProposalDraft, type ProposalDraft } from "./proposal-builder.js";
import { InMemoryDocumentStore } from "./store/memory.js";

/**
 * Runtime offline para demo y pruebas: puertos falsos, stores en memoria y
 * auditoría encadenada. NO es producción: no habla con Hacienda, Gmail,
 * UiPath ni Power Automate.
 */

class InMemoryAuditSink implements AuditSinkPort {
  private readonly events: AuditEvent[] = [];

  async append(draft: AuditEventInput & { creadoEn: string }): Promise<AuditEvent> {
    const previous = this.events.at(-1) ?? null;
    const event = appendAuditEvent(previous, draft);
    this.events.push(event);
    return event;
  }

  list(): AuditEvent[] {
    return [...this.events];
  }

  verify(): { ok: true } | { ok: false; index: number; reason: string } {
    return verifyAuditChain(this.events);
  }
}

function holidaysAround(date: Date): ReadonlySet<string> {
  const holidays = new Set<string>();
  for (const year of [date.getFullYear(), date.getFullYear() + 1]) {
    for (const day of getObservedHolidaysForYear(year)) {
      holidays.add(day);
    }
  }
  return holidays;
}

export interface OfflineRuntimeOptions {
  readonly documentStore?: DocumentStorePort;
  readonly approvalStore?: ApprovalStore;
  readonly pymeCedula?: string;
  readonly tenantId?: string;
  readonly now?: () => Date;
  readonly numeroConsecutivoReceptor?: string;
}

export interface IngestAndProposeResult {
  readonly ingest: IngestResult;
  readonly document: DocumentRecord | null;
  readonly proposal: Proposal | null;
  readonly draft: ProposalDraft | null;
}

export interface OfflineRuntime {
  readonly tenantId: string;
  readonly pymeCedula: string;
  readonly numeroConsecutivoReceptor: string;
  readonly documentStore: DocumentStorePort;
  readonly approvalStore: ApprovalStore;
  readonly gate: ApprovalGate;
  readonly ports: WiresPorts;
  readonly ingestService: IngestService;
  ingestAndPropose(xml: string, fuente?: "gmail" | "manual"): Promise<IngestAndProposeResult>;
  listDocuments(): Promise<DocumentRecord[]>;
  getDocument(documentId: string): Promise<DocumentRecord | null>;
  getProposal(proposalId: string): Promise<Proposal | null>;
  auditEvents(): AuditEvent[];
  verifyAudit(): { ok: true } | { ok: false; index: number; reason: string };
}

export function createOfflineRuntime(options: OfflineRuntimeOptions = {}): OfflineRuntime {
  const tenantId = options.tenantId ?? "11111111-1111-4111-8111-111111111111";
  const pymeCedula = options.pymeCedula ?? "310123456";
  const now = options.now ?? (() => new Date());
  const numeroConsecutivoReceptor =
    options.numeroConsecutivoReceptor ?? "PENDIENTE-CONFIG-PYME";

  const documentStore = options.documentStore ?? new InMemoryDocumentStore();
  const approvalStore = options.approvalStore ?? new InMemoryApprovalStore();
  const gate = new ApprovalGate(approvalStore, now);
  const auditSink = new InMemoryAuditSink();

  const ports: WiresPorts = {
    signatures: {
      async verify(xml) {
        // Adaptador de demo: en producción va el SDK oficial de Hacienda.
        const altered = /firma alterada/i.test(xml);
        return altered
          ? { valid: false, detail: "firma sintética alterada" }
          : { valid: true };
      },
    },
    haciendaStatus: {
      async consultStatus() {
        return { estado: "aceptada", detalle: "simulador offline" };
      },
    },
    taxpayer: {
      async lookupTaxpayer(cedula) {
        if (cedula.startsWith("9")) {
          return { nombre: "Proveedor inactivo de ejemplo", activo: false };
        }
        return { nombre: "Proveedor de ejemplo S.A.", activo: true };
      },
    },
    cabys: {
      async lookup(codigo) {
        return { descripcion: `Bien o servicio CABYS ${codigo}`, impuesto: 13 };
      },
    },
    deadline: {
      deadlineFor(fechaEmision) {
        return computeDeadline(fechaEmision, holidaysAround(fechaEmision));
      },
      businessDaysRemaining(deadline, current) {
        return computeBusinessDaysRemaining(
          deadline,
          current,
          holidaysAround(current),
        );
      },
    },
    duplicates: {
      async exists(tenant, clave) {
        return (await documentStore.findByClave(tenant, clave)) !== null;
      },
    },
    clock: { now },
    ledger: {
      async suggestAccount({ emisorCedula }) {
        // Regla simple de demo; en producción consulta el histórico del libro.
        const cuenta = emisorCedula.startsWith("3") ? "6-1-02" : "6-1-01";
        return { cuenta, motivo: `cuenta usada antes para ${emisorCedula}` };
      },
    },
    audit: auditSink,
  };

  const ingestService = new IngestService({ store: documentStore, ports, pymeCedula });

  async function ingestAndPropose(
    xml: string,
    fuente: "gmail" | "manual" = "manual",
  ): Promise<IngestAndProposeResult> {
    const ingest = await ingestService.ingest({ tenantId, xml, fuente });
    if (ingest.documentId === null) {
      return { ingest, document: null, proposal: null, draft: null };
    }
    const document = await documentStore.getDocument(ingest.documentId);
    if (
      document === null ||
      document.invoice === null ||
      document.estado === "DUPLICADO" ||
      document.estado === "ARCHIVADO"
    ) {
      return { ingest, document, proposal: null, draft: null };
    }

    const cabysCodes = document.invoice.lineas
      .map((line) => line.codigoCabys)
      .filter((code): code is string => code !== null);
    const suggestion = await ports.ledger.suggestAccount({
      emisorCedula: document.invoice.emisor.numeroIdentificacion,
      emisorNombre: document.invoice.emisor.nombre,
      cabysCodes,
    });
    const cabys = cabysCodes[0] ? await ports.cabys.lookup(cabysCodes[0]) : null;
    const draft = buildProposalDraft({
      invoice: document.invoice,
      reglas: document.reglas,
      cuentaContable: suggestion?.cuenta ?? "6-1-99",
      numeroConsecutivoReceptor,
      ...(cabys ? { cabysDescripcion: cabys.descripcion } : {}),
    });

    const proposal = await gate.createProposal({
      documentId: document.id,
      action: draft.action,
      cuentaContable: suggestion?.cuenta ?? "6-1-99",
      motivo: draft.motivo,
      mensajeReceptorXml: draft.mensajeReceptorXml,
      filaLibro: draft.filaLibro,
      explicacionAgente: draft.explicacionAgente,
      modeloUsado: "reglas-deterministas-offline",
    });

    await ports.audit.append({
      tenantId,
      documentId: document.id,
      tipo: "PROPOSAL_CREATED",
      actorType: "AGENT",
      actorId: "wires-agent-offline",
      payloadRedactado: {
        proposalId: proposal.id,
        action: proposal.action,
        contentHash: proposal.contentHash,
      },
      creadoEn: now().toISOString(),
    });

    return { ingest, document, proposal, draft };
  }

  return {
    tenantId,
    pymeCedula,
    numeroConsecutivoReceptor,
    documentStore,
    approvalStore,
    gate,
    ports,
    ingestService,
    ingestAndPropose,
    listDocuments: () => documentStore.listPending(tenantId),
    getDocument: (documentId) => documentStore.getDocument(documentId),
    getProposal: (proposalId) => approvalStore.getProposal(proposalId),
    auditEvents: () => auditSink.list(),
    verifyAudit: () => auditSink.verify(),
  };
}
