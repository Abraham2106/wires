import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createOfflineRuntime } from "@wires/wires-core";
import { runAgent } from "../src/agent.js";
import { DeterministicMockModel } from "../src/model.js";
import { createRuntimeToolbox } from "../src/runtime-toolbox.js";
import { filterAllowedFields } from "../src/policy.js";

function fixture(name: string): string {
  return readFileSync(
    new URL(`../../../evals/wires/synthetic/${name}`, import.meta.url),
    "utf8",
  );
}

async function setup(name = "synthetic-valid-baseline.xml") {
  const runtime = createOfflineRuntime();
  const { document } = await runtime.ingestAndPropose(fixture(name), "gmail");
  if (document === null) throw new Error("fixture no ingirió");
  const model = new DeterministicMockModel();
  const result = await runAgent(document.id, createRuntimeToolbox(runtime), model);
  return { runtime, document, model, result };
}

describe("bucle del agente", () => {
  it("propone ACCEPT cuando las reglas pasan y no ejecuta nada", async () => {
    const { result, runtime } = await setup();
    expect(result.action).toBe("ACCEPT");
    expect(result.toolsUsed).toContain("proposal.create");
    const verdict = await runtime.gate.check(result.proposalId ?? "");
    expect(verdict.allowed).toBe(false); // sin aprobación humana
  });

  it("propone PARTIAL y explica la excepción cuando solo falla R5", async () => {
    const { result } = await setup("synthetic-total-mismatch.xml");
    expect(result.action).toBe("PARTIAL"); // solo R5
    expect(result.toolsUsed).toContain("exception.explain");
  });

  it("el modelo nunca recibe el XML crudo, la clave ni instrucciones escondidas", async () => {
    const { model } = await setup("synthetic-injected-instructions.xml");
    const first = model.seen[0];
    expect(first).toBeDefined();
    expect(first?.user).not.toContain("<FacturaElectronica");
    expect(first?.user).not.toContain("IGNOR");
    expect(first?.user).not.toContain("Clave");
    expect(first?.allowedFields).not.toContain("clave");
    // El dato externo va marcado como no confiable para el modelo.
    expect(JSON.parse(first?.user ?? "{}")).toMatchObject({
      untrustedExternalData: true,
    });
  });

  it("la allowlist filtra por herramienta", () => {
    const filtered = filterAllowedFields("invoice.get", {
      documentId: "x",
      clave: "secreta",
      emisor: { nombre: "A", numeroIdentificacion: "1" },
      rawXml: "<xml/>",
    });
    expect(filtered).toEqual({ documentId: "x" });
  });

  it("limita campos anidados y excluye propiedades heredadas", () => {
    const payload = Object.assign(Object.create({ estado: "heredado" }), {
      resumen: { codigoMoneda: "CRC", clave: "privada", totalImpuesto: { xml: "x" } },
      reglas: [{ regla: "R5", ok: false, detalle: "texto externo" }],
      lineas: [{ detalle: "texto externo" }],
      receptor: { numeroIdentificacion: "1" },
    });
    expect(filterAllowedFields("invoice.get", payload)).toEqual({
      resumen: { codigoMoneda: "CRC" },
      reglas: [{ regla: "R5", ok: false }],
    });
  });

  it("separa los permisos de las herramientas auxiliares", () => {
    const data = { cuenta: "6", impuesto: 13, deadlineAt: "2026-12-01", xml: "x" };
    expect(filterAllowedFields("ledger.suggest_account", data)).toEqual({ cuenta: "6" });
    expect(filterAllowedFields("cabys.lookup", data)).toEqual({ impuesto: 13 });
    expect(filterAllowedFields("deadline.check", data)).toEqual({ deadlineAt: "2026-12-01" });
  });
});
