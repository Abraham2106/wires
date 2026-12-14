import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createOfflineRuntime } from "@wires/wires-core";
import {
  enqueueApprovedMensajeReceptor,
  InMemoryOutboxStore,
  processNextOutboxItem,
  RATE_LIMIT_MIN_WAIT_MS,
  type DeliveryPort,
  type DeliveryResult,
} from "../src/index.js";

function fixture(): string {
  return readFileSync(
    new URL("../../../evals/wires/synthetic/synthetic-valid-baseline.xml", import.meta.url),
    "utf8",
  );
}

async function setup(deliveryResult?: DeliveryResult) {
  const runtime = createOfflineRuntime();
  const { document, proposal } = await runtime.ingestAndPropose(fixture(), "gmail");
  if (document === null || proposal === null) throw new Error("fixture sin propuesta");
  const approval = await runtime.gate.decide({
    proposalId: proposal.id,
    decision: "approved",
    actor: "ana",
    justificacion: "revisada",
  });
  const store = new InMemoryOutboxStore();
  const deliveries: string[] = [];
  const delivery: DeliveryPort = {
    async sendMensajeReceptor({ clave }) {
      deliveries.push(clave);
      return deliveryResult ?? { kind: "aceptado", detalle: "sandbox OK" };
    },
  };
  return { runtime, document, proposal, approval, store, delivery, deliveries };
}

describe("outbox fiscal", () => {
  it("no encola sin aprobación válida", async () => {
    const runtime = createOfflineRuntime();
    const { document, proposal } = await runtime.ingestAndPropose(fixture());
    if (document === null || proposal === null) throw new Error("fixture");
    const store = new InMemoryOutboxStore();
    await expect(
      enqueueApprovedMensajeReceptor(
        {
          tenantId: runtime.tenantId,
          documentId: document.id,
          proposalId: proposal.id,
          approvalId: "00000000-0000-4000-8000-000000000000",
          contentHash: proposal.contentHash,
          clave: document.clave ?? "",
          payloadXml: "<MensajeReceptor/>",
        },
        { store, gate: runtime.gate },
      ),
    ).rejects.toThrow("ERR_OUTBOX_NOT_APPROVED");
  });

  it("encola una sola vez por clave (idempotencia)", async () => {
    const { runtime, document, proposal, approval, store } = await setup();
    const input = {
      tenantId: runtime.tenantId,
      documentId: document.id,
      proposalId: proposal.id,
      approvalId: approval.id,
      contentHash: proposal.contentHash,
      clave: document.clave ?? "",
      payloadXml: "<MensajeReceptor/>",
    };
    const first = await enqueueApprovedMensajeReceptor(input, { store, gate: runtime.gate });
    const second = await enqueueApprovedMensajeReceptor(input, { store, gate: runtime.gate });
    expect(first.deduped).toBe(false);
    expect(second.deduped).toBe(true);
    expect(second.item.id).toBe(first.item.id);
  });

  it("envía y marca RESPONDIDO cuando Hacienda acepta", async () => {
    const { runtime, document, proposal, approval, store, delivery } = await setup();
    await enqueueApprovedMensajeReceptor(
      {
        tenantId: runtime.tenantId,
        documentId: document.id,
        proposalId: proposal.id,
        approvalId: approval.id,
        contentHash: proposal.contentHash,
        clave: document.clave ?? "",
        payloadXml: "<MensajeReceptor/>",
      },
      { store, gate: runtime.gate },
    );
    const outcome = await processNextOutboxItem({ store, gate: runtime.gate, delivery });
    expect(outcome).toMatchObject({ kind: "responded", estado: "aceptado" });
    const items = await store.listByEstado("RESPONDIDO");
    expect(items[0]?.respuesta?.estado).toBe("aceptado");
  });

  it("cancela si la aprobación se invalidó después de encolar", async () => {
    const { runtime, document, proposal, approval, store, delivery, deliveries } =
      await setup();
    await enqueueApprovedMensajeReceptor(
      {
        tenantId: runtime.tenantId,
        documentId: document.id,
        proposalId: proposal.id,
        approvalId: approval.id,
        contentHash: proposal.contentHash,
        clave: document.clave ?? "",
        payloadXml: "<MensajeReceptor/>",
      },
      { store, gate: runtime.gate },
    );
    await runtime.gate.editProposal(proposal.id, {
      explicacionAgente: "cambio posterior a la aprobación",
    });
    const outcome = await processNextOutboxItem({ store, gate: runtime.gate, delivery });
    expect(outcome).toMatchObject({ kind: "cancelled" });
    expect(deliveries).toHaveLength(0);
  });

  it("un 429 espera al menos 10 minutos y reintenta", async () => {
    const { runtime, document, proposal, approval, store, delivery } = await setup({
      kind: "rate_limited",
      retryAfterMs: 1_000,
    });
    await enqueueApprovedMensajeReceptor(
      {
        tenantId: runtime.tenantId,
        documentId: document.id,
        proposalId: proposal.id,
        approvalId: approval.id,
        contentHash: proposal.contentHash,
        clave: document.clave ?? "",
        payloadXml: "<MensajeReceptor/>",
      },
      { store, gate: runtime.gate },
    );
    const base = new Date("2026-12-14T15:00:00.000Z");
    const outcome = await processNextOutboxItem({
      store,
      gate: runtime.gate,
      delivery,
      now: () => base,
    });
    expect(outcome.kind).toBe("retry_scheduled");
    if (outcome.kind === "retry_scheduled") {
      const wait = new Date(outcome.until).getTime() - base.getTime();
      expect(wait).toBeGreaterThanOrEqual(RATE_LIMIT_MIN_WAIT_MS);
    }
    const pending = await store.listByEstado("PENDIENTE");
    expect(pending[0]?.intento).toBe(1);
  });

  it("un error no reintentable queda INCIERTO", async () => {
    const { runtime, document, proposal, approval, store, delivery } = await setup({
      kind: "error",
      retryable: false,
      detalle: "XML inválido para Hacienda",
    });
    await enqueueApprovedMensajeReceptor(
      {
        tenantId: runtime.tenantId,
        documentId: document.id,
        proposalId: proposal.id,
        approvalId: approval.id,
        contentHash: proposal.contentHash,
        clave: document.clave ?? "",
        payloadXml: "<MensajeReceptor/>",
      },
      { store, gate: runtime.gate },
    );
    const outcome = await processNextOutboxItem({ store, gate: runtime.gate, delivery });
    expect(outcome).toMatchObject({ kind: "uncertain" });
    expect((await store.listByEstado("INCIERTO"))[0]?.ultimoError).toBe(
      "XML inválido para Hacienda",
    );
  });

  it("una caída del delivery deja INCIERTO, nunca PENDIENTE", async () => {
    const { runtime, document, proposal, approval, store } = await setup();
    const crashing: DeliveryPort = {
      async sendMensajeReceptor() {
        throw new Error("red caída");
      },
    };
    await enqueueApprovedMensajeReceptor(
      {
        tenantId: runtime.tenantId,
        documentId: document.id,
        proposalId: proposal.id,
        approvalId: approval.id,
        contentHash: proposal.contentHash,
        clave: document.clave ?? "",
        payloadXml: "<MensajeReceptor/>",
      },
      { store, gate: runtime.gate },
    );
    const outcome = await processNextOutboxItem({
      store,
      gate: runtime.gate,
      delivery: crashing,
    });
    expect(outcome).toMatchObject({ kind: "uncertain", reason: "red caída" });
    expect(await store.listByEstado("PENDIENTE")).toHaveLength(0);
    expect(await store.listByEstado("INCIERTO")).toHaveLength(1);
  });

  it("sin pendientes devuelve empty", async () => {
    const { runtime, store, delivery } = await setup();
    expect(
      await processNextOutboxItem({ store, gate: runtime.gate, delivery }),
    ).toEqual({ kind: "empty" });
  });
});
