import { randomUUID } from "node:crypto";
import {
  ApprovalSchema,
  ProposalContentSchema,
  ProposalSchema,
  sha256CanonicalJson,
  type Approval,
  type ApprovalDecision,
  type GateVerdict,
  type Proposal,
  type ProposalAction,
  type ProposalContent,
  type FilaLibro,
} from "@wires/core";
import type { ApprovalStore } from "./store.js";

const INVISIBLE_CHARS_RE = /[\u200B-\u200D\uFEFF]/g;
const ACTOR_MAX = 256;
const JUSTIFICATION_MAX = 2000;

/** Serializa operaciones por documento dentro del proceso. */
class KeyedLock {
  private readonly chains = new Map<string, Promise<void>>();

  async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.chains.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.chains.set(key, previous.then(() => current));
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.chains.get(key) === current) {
        this.chains.delete(key);
      }
    }
  }
}

/**
 * Compuerta de aprobación atada al contenido exacto.
 *
 * Regla central: una aprobación vale solo para el hash del contenido aprobado
 * y para la última versión del documento. Cualquier edición crea otra versión
 * con otro hash e invalida la aprobación anterior.
 */
export class ApprovalGate {
  private readonly locks = new KeyedLock();

  constructor(
    private readonly store: ApprovalStore,
    private readonly now: () => Date = () => new Date(),
  ) {}

  static contentHash(content: ProposalContent): string {
    return sha256CanonicalJson(ProposalContentSchema.parse(content));
  }

  async createProposal(input: {
    documentId: string;
    action: ProposalAction;
    cuentaContable: string;
    motivo: string;
    mensajeReceptorXml: string | null;
    filaLibro: FilaLibro | null;
    explicacionAgente: string;
    modeloUsado: string;
  }): Promise<Proposal> {
    return this.locks.run(input.documentId, async () => {
      const latest = await this.store.latestProposalForDocument(input.documentId);
      const version = latest === null ? 1 : latest.version + 1;
      const content = ApprovalGate.contentOf({
        documentId: input.documentId,
        version,
        action: input.action,
        cuentaContable: input.cuentaContable,
        motivo: input.motivo,
        mensajeReceptorXml: input.mensajeReceptorXml,
        filaLibro: input.filaLibro,
        explicacionAgente: input.explicacionAgente,
        modeloUsado: input.modeloUsado,
      });
      const proposal = ProposalSchema.parse({
        id: randomUUID(),
        documentId: input.documentId,
        version,
        action: input.action,
        cuentaContable: input.cuentaContable,
        motivo: input.motivo,
        mensajeReceptorXml: input.mensajeReceptorXml,
        filaLibro: input.filaLibro,
        explicacionAgente: input.explicacionAgente,
        modeloUsado: input.modeloUsado,
        contentHash: ApprovalGate.contentHash(content),
        creadoEn: this.now().toISOString(),
      });
      if (latest !== null) {
        // La versión nueva reemplaza a la anterior también en la base.
        await this.store.invalidateApprovals(latest.id);
      }
      await this.store.saveProposal(proposal);
      return proposal;
    });
  }

  /**
   * Edita la propuesta vigente: nueva versión, nuevo hash y aprobaciones
   * previas invalidadas. El patch se valida ANTES de invalidar nada.
   */
  async editProposal(
    proposalId: string,
    patch: {
      action?: ProposalAction;
      cuentaContable?: string;
      motivo?: string;
      mensajeReceptorXml?: string | null;
      filaLibro?: FilaLibro | null;
      explicacionAgente?: string;
      modeloUsado?: string;
    },
  ): Promise<Proposal> {
    const initial = await this.requireProposal(proposalId);
    return this.locks.run(initial.documentId, async () => {
      const current = await this.requireProposal(proposalId);
      await this.assertLatest(current);

      const nextVersion = current.version + 1;
      const content = ApprovalGate.contentOf({
        documentId: current.documentId,
        version: nextVersion,
        action: patch.action ?? current.action,
        cuentaContable: patch.cuentaContable ?? current.cuentaContable,
        motivo: patch.motivo ?? current.motivo,
        mensajeReceptorXml:
          patch.mensajeReceptorXml === undefined
            ? current.mensajeReceptorXml
            : patch.mensajeReceptorXml,
        filaLibro:
          patch.filaLibro === undefined ? current.filaLibro : patch.filaLibro,
        explicacionAgente: patch.explicacionAgente ?? current.explicacionAgente,
        modeloUsado: patch.modeloUsado ?? current.modeloUsado,
      });

      const edited = ProposalSchema.parse({
        ...current,
        id: randomUUID(),
        version: nextVersion,
        action: content.action,
        cuentaContable: content.cuentaContable,
        motivo: content.motivo,
        mensajeReceptorXml: content.mensajeReceptorXml,
        filaLibro: content.filaLibro,
        explicacionAgente: content.explicacionAgente,
        modeloUsado: content.modeloUsado,
        contentHash: ApprovalGate.contentHash(content),
        creadoEn: this.now().toISOString(),
      });
      await this.store.invalidateApprovals(proposalId);
      await this.store.saveProposal(edited);
      return edited;
    });
  }

  async decide(input: {
    proposalId: string;
    decision: ApprovalDecision;
    actor: string;
    justificacion: string;
  }): Promise<Approval> {
    const initial = await this.requireProposal(input.proposalId);
    return this.locks.run(initial.documentId, async () => {
      const proposal = await this.requireProposal(input.proposalId);
      await this.assertLatest(proposal);
      this.assertIntegrity(proposal);

      const actor = input.actor.replace(INVISIBLE_CHARS_RE, "").trim();
      if (actor.length === 0) throw new Error("ERR_GATE_ACTOR_REQUIRED");
      if (actor.length > ACTOR_MAX) throw new Error("ERR_GATE_ACTOR_TOO_LONG");

      const justificacion = input.justificacion.trim();
      if (justificacion.length < 3) {
        throw new Error("ERR_GATE_JUSTIFICATION_REQUIRED");
      }
      if (justificacion.length > JUSTIFICATION_MAX) {
        throw new Error("ERR_GATE_JUSTIFICATION_TOO_LONG");
      }

      await this.store.invalidateApprovals(proposal.id);
      const approval = ApprovalSchema.parse({
        id: randomUUID(),
        proposalId: proposal.id,
        contentHash: proposal.contentHash,
        decision: input.decision,
        actor,
        justificacion,
        decididoEn: this.now().toISOString(),
        valida: input.decision === "approved",
      });
      await this.store.saveApproval(approval);
      return approval;
    });
  }

  /**
   * Único camino para saber si se puede ejecutar. Recalcula el hash desde la
   * propuesta actual: una aprobación vieja nunca autoriza contenido nuevo.
   */
  async check(proposalId: string): Promise<GateVerdict> {
    const proposal = await this.store.getProposal(proposalId);
    if (proposal === null) {
      return { allowed: false, code: "NO_APPROVAL", detail: "propuesta inexistente" };
    }
    const latest = await this.store.latestProposalForDocument(proposal.documentId);
    if (latest === null || latest.id !== proposal.id) {
      return {
        allowed: false,
        code: "INVALIDATED",
        detail: "la propuesta fue reemplazada por una versión más nueva",
      };
    }
    const approval = await this.store.latestApproval(proposalId);
    if (approval === null) {
      return { allowed: false, code: "NO_APPROVAL", detail: "sin aprobación registrada" };
    }
    if (approval.decision === "rejected") {
      return { allowed: false, code: "REJECTED", detail: "la propuesta fue rechazada" };
    }
    if (!approval.valida) {
      return {
        allowed: false,
        code: "INVALIDATED",
        detail: "la aprobación fue invalidada por una edición",
      };
    }
    let currentHash: string;
    try {
      currentHash = ApprovalGate.contentHash(ApprovalGate.contentOf(proposal));
    } catch {
      return {
        allowed: false,
        code: "HASH_MISMATCH",
        detail: "el contenido almacenado de la propuesta es inválido",
      };
    }
    if (approval.contentHash !== currentHash || proposal.contentHash !== currentHash) {
      return {
        allowed: false,
        code: "HASH_MISMATCH",
        detail: "el contenido cambió después de la aprobación",
      };
    }
    return { allowed: true, approvalId: approval.id };
  }

  /** Arma el contenido hasheable: todo lo que la persona ve y decide. */
  private static contentOf(proposal: {
    documentId: string;
    version: number;
    action: ProposalAction;
    cuentaContable: string;
    motivo: string;
    mensajeReceptorXml: string | null;
    filaLibro: FilaLibro | null;
    explicacionAgente: string;
    modeloUsado: string;
  }): ProposalContent {
    return ProposalContentSchema.parse({
      documentId: proposal.documentId,
      version: proposal.version,
      action: proposal.action,
      cuentaContable: proposal.cuentaContable,
      motivo: proposal.motivo,
      mensajeReceptorXml: proposal.mensajeReceptorXml,
      filaLibro: proposal.filaLibro,
      explicacionAgente: proposal.explicacionAgente,
      modeloUsado: proposal.modeloUsado,
    });
  }

  private async requireProposal(proposalId: string): Promise<Proposal> {
    const proposal = await this.store.getProposal(proposalId);
    if (proposal === null) {
      throw new Error(`ERR_GATE_PROPOSAL_NOT_FOUND: ${proposalId}`);
    }
    return proposal;
  }

  /** No se decide sobre una propuesta cuyo hash almacenado no cuadra. */
  private assertIntegrity(proposal: Proposal): void {
    let recomputed: string;
    try {
      recomputed = ApprovalGate.contentHash(ApprovalGate.contentOf(proposal));
    } catch {
      throw new Error("ERR_GATE_PROPOSAL_TAMPERED");
    }
    if (recomputed !== proposal.contentHash) {
      throw new Error("ERR_GATE_PROPOSAL_TAMPERED");
    }
  }

  /** Una versión vieja no se edita, aprueba ni rechaza: ya fue reemplazada. */
  private async assertLatest(proposal: Proposal): Promise<void> {
    const latest = await this.store.latestProposalForDocument(proposal.documentId);
    if (latest === null || latest.id !== proposal.id) {
      throw new Error("ERR_GATE_SUPERSEDED_PROPOSAL");
    }
  }
}
