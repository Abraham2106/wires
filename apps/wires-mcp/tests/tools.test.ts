import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createOfflineRuntime } from "@wires/wires-core";
import { createToolHandlers, TOOL_DEFINITIONS } from "../src/tools.js";

const BASELINE = readFileSync(
  new URL("../../../evals/wires/synthetic/synthetic-valid-baseline.xml", import.meta.url),
  "utf8",
);

async function setup() {
  const runtime = createOfflineRuntime();
  const { document, proposal } = await runtime.ingestAndPropose(BASELINE, "gmail");
  if (document === null || proposal === null) {
    throw new Error("fixture no ingirió");
  }
  return { runtime, handlers: createToolHandlers(runtime), document, proposal };
}

describe("herramientas MCP de wires", () => {
  it("no expone herramientas de aprobar, enviar o lanzar", () => {
    const names = TOOL_DEFINITIONS.map((tool) => tool.name);
    expect(names).toHaveLength(10);
    for (const forbidden of ["approve", "send", "launch", "execute"]) {
      expect(names.some((name) => name.includes(forbidden))).toBe(false);
    }
  });

  it("lista pendientes y devuelve el documento envuelto como no confiable", async () => {
    const { handlers } = await setup();
    const pending = (await handlers["invoice.list_pending"]?.({})) as {
      untrustedExternalData: boolean;
      data: unknown[];
    };
    expect(pending.untrustedExternalData).toBe(true);
    expect(pending.data).toHaveLength(1);
  });

  it("invoice.get no filtra el XML crudo ni el correo", async () => {
    const { handlers, document } = await setup();
    const result = (await handlers["invoice.get"]?.({ documentId: document.id })) as {
      untrustedExternalData: boolean;
      data: Record<string, unknown>;
    };
    expect(result.untrustedExternalData).toBe(true);
    expect(JSON.stringify(result)).not.toContain("<FacturaElectronica");
    expect(result.data["reglas"]).toHaveLength(8);
  });

  it("proposal.create devuelve hash y approval.status lo niega hasta aprobar", async () => {
    const { runtime, handlers, document } = await setup();
    const created = (await handlers["proposal.create"]?.({
      documentId: document.id,
      cuentaContable: "6-1-01",
      motivo: "proveedor conocido",
      explicacion: "reglas en verde",
    })) as { proposalId: string; contentHash: string };
    expect(created.contentHash).toMatch(/^[a-f0-9]{64}$/);

    const before = (await handlers["approval.status"]?.({
      proposalId: created.proposalId,
    })) as { allowed: boolean };
    expect(before.allowed).toBe(false);

    await runtime.gate.decide({
      proposalId: created.proposalId,
      decision: "approved",
      actor: "ana",
      justificacion: "revisado",
    });
    const after = (await handlers["approval.status"]?.({
      proposalId: created.proposalId,
    })) as { allowed: boolean };
    expect(after.allowed).toBe(true);
  });

  it("exception.explain deja evento en la auditoría encadenada", async () => {
    const { runtime, handlers, document } = await setup();
    const before = runtime.auditEvents().length;
    await handlers["exception.explain"]?.({
      documentId: document.id,
      explicacion: "R5 no cuadra: revisar nota de crédito",
    });
    expect(runtime.auditEvents()).toHaveLength(before + 1);
    expect(runtime.verifyAudit()).toEqual({ ok: true });
  });
});
