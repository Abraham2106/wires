import { it, expect } from "vitest";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { registrarCompra } from "../src/registrar.js";

it("exige aceptación fiscal, aprobación vigente y resultado del mismo intento", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "wires-pad-"));
  const contentHash = "b".repeat(64);
  const receipt = { proposalId: "p", approvalId: "a", contentHash, estado: "RESPONDIDO", respuesta: { estado: "aceptado" } };
  let allowed = true;
  const source = {
    gate: { check: async () => ({ allowed, approvalId: "a" }) },
    getProposal: async () => ({ id: "p", action: "ACCEPT", contentHash, filaLibro: { total: 10 } }),
  };
  const options = { flowId: "flow", directory, dryRun: true };
  await expect(registrarCompra(source, { ...receipt, respuesta: null }, options)).rejects.toThrow("ERR_PAD_RECEIPT");
  const attempt = await registrarCompra(source, receipt, options);
  expect(new URL(attempt.url).searchParams.get("runId")).toBe(attempt.runId);
  expect(JSON.parse(await readFile(attempt.inputFile, "utf8"))).toMatchObject({ contentHash, runId: attempt.runId });
  const result = { proposalId: "p", runId: attempt.runId, ok: true };
  await writeFile(attempt.resultFile, JSON.stringify(result));
  await expect(attempt.readResult()).rejects.toThrow("contentHash");
  await writeFile(attempt.resultFile, JSON.stringify({ ...result, contentHash, runId: "old" }));
  await expect(attempt.readResult()).rejects.toThrow("runId");
  await writeFile(attempt.resultFile, JSON.stringify({ ...result, contentHash }));
  expect((await attempt.readResult()).ok).toBe(true);
  allowed = false;
  await expect(attempt.readResult()).rejects.toThrow("ERR_PAD_NOT_APPROVED");
});
