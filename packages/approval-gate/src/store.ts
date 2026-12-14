import type { Approval, Proposal } from "@wires/core";

/**
 * Puerto de persistencia de la compuerta. La implementación real es Postgres
 * (ver packages/wires-core/migrations/001_init.sql); las pruebas usan la de
 * memoria, que copia en las fronteras para no compartir referencias mutables.
 */
export interface ApprovalStore {
  saveProposal(proposal: Proposal): Promise<void>;
  getProposal(proposalId: string): Promise<Proposal | null>;
  /** Versión vigente del documento: una propuesta vieja nunca es aprobable. */
  latestProposalForDocument(documentId: string): Promise<Proposal | null>;
  saveApproval(approval: Approval): Promise<void>;
  listApprovals(proposalId: string): Promise<Approval[]>;
  latestApproval(proposalId: string): Promise<Approval | null>;
  invalidateApprovals(proposalId: string): Promise<number>;
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

export class InMemoryApprovalStore implements ApprovalStore {
  private readonly proposals = new Map<string, Proposal>();
  private readonly approvals = new Map<string, Approval[]>();

  async saveProposal(proposal: Proposal): Promise<void> {
    this.proposals.set(proposal.id, clone(proposal));
  }

  async getProposal(proposalId: string): Promise<Proposal | null> {
    const stored = this.proposals.get(proposalId);
    return stored === undefined ? null : clone(stored);
  }

  async latestProposalForDocument(documentId: string): Promise<Proposal | null> {
    let latest: Proposal | null = null;
    for (const proposal of this.proposals.values()) {
      if (proposal.documentId !== documentId) continue;
      if (latest === null || proposal.version > latest.version) {
        latest = proposal;
      }
    }
    return latest === null ? null : clone(latest);
  }

  async saveApproval(approval: Approval): Promise<void> {
    const list = this.approvals.get(approval.proposalId) ?? [];
    list.push(clone(approval));
    this.approvals.set(approval.proposalId, list);
  }

  async listApprovals(proposalId: string): Promise<Approval[]> {
    return clone(this.approvals.get(proposalId) ?? []);
  }

  async latestApproval(proposalId: string): Promise<Approval | null> {
    const list = this.approvals.get(proposalId) ?? [];
    const last = list[list.length - 1];
    return last === undefined ? null : clone(last);
  }

  async invalidateApprovals(proposalId: string): Promise<number> {
    const list = this.approvals.get(proposalId) ?? [];
    let count = 0;
    for (const approval of list) {
      if (approval.valida) {
        approval.valida = false;
        count += 1;
      }
    }
    return count;
  }
}
