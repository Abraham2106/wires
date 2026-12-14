import { describe, expect, it } from "vitest";
import { ApprovalGate } from "../src/gate.js";
import { InMemoryApprovalStore } from "../src/store.js";

const FIXED_NOW = new Date("2026-12-14T15:00:00.000Z");

async function setup() {
  const store = new InMemoryApprovalStore();
  const gate = new ApprovalGate(store, () => FIXED_NOW);
  const proposal = await gate.createProposal({
    documentId: "8a3f0f9e-1c2d-4e5f-8a9b-0c1d2e3f4a5b",
    action: "ACCEPT",
    cuentaContable: "6-1-01",
    motivo: "Factura válida, totales cuadran",
    mensajeReceptorXml: "<MensajeReceptor>...</MensajeReceptor>",
    filaLibro: null,
    explicacionAgente: "El emisor existe y el comprobante está aceptado.",
    modeloUsado: "mock-deterministic",
  });
  return { store, gate, proposal };
}

describe("ApprovalGate", () => {
  it("niega la ejecución sin aprobación", async () => {
    const { gate, proposal } = await setup();
    const verdict = await gate.check(proposal.id);
    expect(verdict.allowed).toBe(false);
    if (!verdict.allowed) {
      expect(verdict.code).toBe("NO_APPROVAL");
    }
  });

  it("permite ejecutar con aprobación válida del hash actual", async () => {
    const { gate, proposal } = await setup();
    const approval = await gate.decide({
      proposalId: proposal.id,
      decision: "approved",
      actor: "ana",
      justificacion: "Revisé el XML y los totales",
    });
    const verdict = await gate.check(proposal.id);
    expect(verdict).toEqual({ allowed: true, approvalId: approval.id });
  });

  it("invalida la aprobación anterior al editar la propuesta", async () => {
    const { gate, proposal } = await setup();
    await gate.decide({
      proposalId: proposal.id,
      decision: "approved",
      actor: "ana",
      justificacion: "Aprobada versión 1",
    });
    const edited = await gate.editProposal(proposal.id, {
      cuentaContable: "6-1-02",
      mensajeReceptorXml: proposal.mensajeReceptorXml,
      filaLibro: proposal.filaLibro,
    });
    expect(edited.version).toBe(2);
    expect(edited.contentHash).not.toBe(proposal.contentHash);

    const verdict = await gate.check(proposal.id);
    expect(verdict.allowed).toBe(false);
    if (!verdict.allowed) {
      expect(["INVALIDATED", "NO_APPROVAL"]).toContain(verdict.code);
    }
  });

  it("no autoriza una aprobación vieja aunque se vuelva a la propuesta original", async () => {
    const { gate, proposal } = await setup();
    const oldApproval = await gate.decide({
      proposalId: proposal.id,
      decision: "approved",
      actor: "ana",
      justificacion: "Aprobada versión 1",
    });
    await gate.editProposal(proposal.id, {
      cuentaContable: "6-1-02",
      mensajeReceptorXml: proposal.mensajeReceptorXml,
      filaLibro: proposal.filaLibro,
    });
    const verdict = await gate.check(proposal.id);
    expect(verdict.allowed).toBe(false);
    // El hash aprobado ya no es el de la propuesta vigente.
    expect(oldApproval.contentHash).toBe(proposal.contentHash);
  });

  it("no permite aprobar una versión vieja después de editar", async () => {
    const { gate, proposal } = await setup();
    await gate.editProposal(proposal.id, {
      cuentaContable: "6-1-02",
      mensajeReceptorXml: proposal.mensajeReceptorXml,
      filaLibro: proposal.filaLibro,
    });
    await expect(
      gate.decide({
        proposalId: proposal.id,
        decision: "approved",
        actor: "ana",
        justificacion: "apruebo la vieja",
      }),
    ).rejects.toThrow("ERR_GATE_SUPERSEDED_PROPOSAL");
  });

  it("no permite un cambio fiscal sin regenerar Mensaje Receptor y fila", async () => {
    const { gate, proposal } = await setup();
    await expect(
      gate.editProposal(proposal.id, { cuentaContable: "6-1-02" }),
    ).rejects.toThrow("ERR_GATE_FISCAL_CONTENT_STALE");
    await expect(
      gate.editProposal(proposal.id, { action: "REJECT" }),
    ).rejects.toThrow("ERR_GATE_FISCAL_CONTENT_STALE");
  });

  it("exige actor y justificación", async () => {
    const { gate, proposal } = await setup();
    await expect(
      gate.decide({
        proposalId: proposal.id,
        decision: "approved",
        actor: "  ",
        justificacion: "motivo",
      }),
    ).rejects.toThrow("ERR_GATE_ACTOR_REQUIRED");
    await expect(
      gate.decide({
        proposalId: proposal.id,
        decision: "approved",
        actor: "ana",
        justificacion: "x",
      }),
    ).rejects.toThrow("ERR_GATE_JUSTIFICATION_REQUIRED");
  });

  it("reporta rechazo explícito", async () => {
    const { gate, proposal } = await setup();
    await gate.decide({
      proposalId: proposal.id,
      decision: "rejected",
      actor: "ana",
      justificacion: "Totales no cuadran",
    });
    const verdict = await gate.check(proposal.id);
    expect(verdict.allowed).toBe(false);
    if (!verdict.allowed) {
      expect(verdict.code).toBe("REJECTED");
    }
  });

  it("detecta hash manipulado en el store", async () => {
    const { store, gate, proposal } = await setup();
    await gate.decide({
      proposalId: proposal.id,
      decision: "approved",
      actor: "ana",
      justificacion: "Aprobada",
    });
    const tampered = { ...proposal, cuentaContable: "9-9-99" };
    await store.saveProposal(tampered);
    const verdict = await gate.check(proposal.id);
    expect(verdict.allowed).toBe(false);
    if (!verdict.allowed) {
      expect(verdict.code).toBe("HASH_MISMATCH");
    }
  });

  it("no permite mutar una aprobación rechazada para volverla válida", async () => {
    const { store, gate, proposal } = await setup();
    const rejected = await gate.decide({
      proposalId: proposal.id,
      decision: "rejected",
      actor: "ana",
      justificacion: "Totales no cuadran",
    });
    rejected.decision = "approved";
    rejected.valida = true;
    const verdict = await gate.check(proposal.id);
    expect(verdict.allowed).toBe(false);
    expect((await store.latestApproval(proposal.id))?.decision).toBe("rejected");
  });

  it("no permite editar una versión ya reemplazada", async () => {
    const { gate, proposal } = await setup();
    const v2 = await gate.createProposal({
      documentId: proposal.documentId,
      action: "ACCEPT",
      cuentaContable: "6-1-02",
      motivo: "segunda propuesta",
      mensajeReceptorXml: null,
      filaLibro: null,
      explicacionAgente: "otra",
      modeloUsado: "mock",
    });
    await expect(
      gate.editProposal(proposal.id, { cuentaContable: "6-1-03" }),
    ).rejects.toThrow("ERR_GATE_SUPERSEDED_PROPOSAL");
    expect((await gate.check(v2.id)).allowed).toBe(false);
  });

  it("cambiar la explicación después de aprobar invalida la aprobación", async () => {
    const { gate, proposal } = await setup();
    await gate.decide({
      proposalId: proposal.id,
      decision: "approved",
      actor: "ana",
      justificacion: "revisada",
    });
    const edited = await gate.editProposal(proposal.id, {
      explicacionAgente: "otra explicación",
    });
    expect((await gate.check(proposal.id)).allowed).toBe(false);
    expect(edited.version).toBe(2);
  });

  it("se niega a decidir sobre una propuesta con hash manipulado", async () => {
    const { store, gate, proposal } = await setup();
    await store.saveProposal({ ...proposal, motivo: "motivo cambiado a escondidas" });
    await expect(
      gate.decide({
        proposalId: proposal.id,
        decision: "approved",
        actor: "ana",
        justificacion: "apruebo",
      }),
    ).rejects.toThrow("ERR_GATE_PROPOSAL_TAMPERED");
  });
});
