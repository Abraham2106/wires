import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createOfflineRuntime } from "@wires/wires-core";
import { createConsoleApi } from "../src/api.js";
import { HttpError } from "../src/http-utils.js";

const BASELINE = readFileSync(
  new URL("../../../evals/wires/synthetic/synthetic-valid-baseline.xml", import.meta.url),
  "utf8",
);

async function setup() {
  const runtime = createOfflineRuntime();
  const { proposal } = await runtime.ingestAndPropose(BASELINE, "gmail");
  if (proposal === null) throw new Error("sin propuesta");
  return { runtime, api: createConsoleApi(runtime), proposal };
}

describe("API de la consola", () => {
  it("lista documentos con su propuesta y plazo", async () => {
    const { api } = await setup();
    const { documents } = await api.listDocuments();
    expect(documents).toHaveLength(1);
    const first = documents[0];
    expect(first?.propuesta?.action).toBe("ACCEPT");
    expect(first?.diasHabilesRestantes).toBeTypeOf("number");
    expect(first?.reglas).toHaveLength(8);
  });

  it("valida actor y justificación antes de decidir", async () => {
    const { api, proposal } = await setup();
    await expect(
      api.decide(proposal.id, { decision: "approved", actor: "", justificacion: "ok" }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      api.decide(proposal.id, { decision: "approved", actor: "ana", justificacion: "x" }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      api.decide(proposal.id, { decision: "maybe", actor: "ana", justificacion: "ok" }),
    ).rejects.toBeInstanceOf(HttpError);
  });

  it("404 en propuesta inexistente", async () => {
    const { api } = await setup();
    await expect(
      api.decide("33333333-3333-4333-8333-333333333333", {
        decision: "approved",
        actor: "ana",
        justificacion: "revisado",
      }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("aprobar y luego editar invalida la aprobación anterior", async () => {
    const { api, proposal } = await setup();
    await api.decide(proposal.id, {
      decision: "approved",
      actor: "ana",
      justificacion: "revisado",
    });
    const edited = (await api.edit(proposal.id, { cuentaContable: "6-1-02" })) as {
      propuesta: { id: string; version: number };
    };
    expect(edited.propuesta.version).toBe(2);
    const documents = await api.listDocuments();
    expect(documents.documents[0]?.propuesta?.aprobada).toBe(false);
  });

  it("409 al decidir sobre una versión superada", async () => {
    const { api, proposal } = await setup();
    await api.edit(proposal.id, { cuentaContable: "6-1-02" });
    await expect(
      api.decide(proposal.id, {
        decision: "approved",
        actor: "ana",
        justificacion: "apruebo la vieja",
      }),
    ).rejects.toMatchObject({ status: 409 });
  });
});
