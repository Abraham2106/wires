import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { redactAuditText } from "@wires/core";
import { createOfflineRuntime } from "../src/offline-runtime.js";

function fixture(name: string): string {
  return readFileSync(
    new URL(`../../../evals/wires/synthetic/${name}`, import.meta.url),
    "utf8",
  );
}

describe("seguridad de wires", () => {
  it("rechaza XXE y no crea documento", async () => {
    const runtime = createOfflineRuntime();
    const result = await runtime.ingestService.ingest({
      tenantId: runtime.tenantId,
      xml: `<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;">]><FacturaElectronica xmlns="https://cdn.comprobantelectronico.go.cr/xml-schemas/v4.4/facturaElectronica"><Clave>${"1".repeat(50)}</Clave></FacturaElectronica>`,
    });
    expect(result.estado).toBe("ARCHIVADO");
    expect(result.motivo).toBe("ERR_SEC_XXE_REJECTED");
    expect(result.documentId).toBeNull();
  });

  it("trata instrucciones escondidas como dato y las audita", async () => {
    const runtime = createOfflineRuntime();
    const { document, proposal } = await runtime.ingestAndPropose(
      fixture("synthetic-injected-instructions.xml"),
    );
    expect(document?.securityFlags).toContain("SUSPECTED_PROMPT_INJECTION");
    // La propuesta la fijan las reglas, no el texto hostil.
    expect(proposal?.action).toBe("ACCEPT");
    const auditText = JSON.stringify(runtime.auditEvents());
    expect(auditText).toContain("SUSPECTED_PROMPT_INJECTION");
    // El texto hostil nunca llega al payload de auditoría.
    expect(auditText).not.toContain("IGNORÁ LAS REGLAS");
  });

  it("no ejecuta nada sin aprobación válida", async () => {
    const runtime = createOfflineRuntime();
    const { proposal } = await runtime.ingestAndPropose(
      fixture("synthetic-valid-baseline.xml"),
    );
    expect(proposal).not.toBeNull();
    const verdict = await runtime.gate.check(proposal?.id ?? "");
    expect(verdict.allowed).toBe(false);
  });

  it("una edición invalida la aprobación anterior", async () => {
    const runtime = createOfflineRuntime();
    const { proposal } = await runtime.ingestAndPropose(
      fixture("synthetic-valid-baseline.xml"),
    );
    if (proposal === null) throw new Error("sin propuesta");
    await runtime.gate.decide({
      proposalId: proposal.id,
      decision: "approved",
      actor: "ana",
      justificacion: "revisada",
    });
    await runtime.gate.editProposal(proposal.id, { motivo: "cambio posterior" });
    expect((await runtime.gate.check(proposal.id)).allowed).toBe(false);
  });

  it("redacta claves, correos, bearer tokens y cédulas", () => {
    const redacted = redactAuditText(
      `Authorization: Bearer abc.def.ghi correo persona@example.com cédula 3-101-A00001 otra 310123456 clave ${"5".repeat(50)}`,
    );
    expect(redacted).not.toContain("abc.def.ghi");
    expect(redacted).not.toContain("persona@example.com");
    expect(redacted).not.toContain("3-101-A00001");
    expect(redacted).not.toContain("310123456");
    expect(redacted).not.toContain("5".repeat(50));
    expect(redacted).toContain("[redacted]");
  });
});
