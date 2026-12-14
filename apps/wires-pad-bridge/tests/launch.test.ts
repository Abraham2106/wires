import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertPadResultMatches,
  launchPad,
  readPadResult,
} from "../src/launch.js";

const args = {
  flowId: "flow-1",
  proposalId: "prop-1",
  resultFile: "C:\\wires\\out\\prop-1.json",
};

describe("launchPad", () => {
  it("se niega a lanzar sin aprobación válida", async () => {
    await expect(
      launchPad(args, {
        platform: "win32",
        dryRun: true,
        authorization: { allowed: false },
      }),
    ).rejects.toThrow("ERR_PAD_NOT_APPROVED");
  });

  it("arma la URL en dry-run sin abrir nada", async () => {
    const result = await launchPad(args, {
      platform: "win32",
      dryRun: true,
      authorization: { allowed: true, approvalId: "ap-1" },
    });
    expect(result.launched).toBe(false);
    expect(result.url).toContain("ms-powerautomate:/console/flow/run");
    expect(result.url).toContain("proposalId=prop-1");
  });
});

describe("readPadResult", () => {
  it("acepta el formato { ok: true }", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "wires-pad-"));
    const file = path.join(dir, "result.json");
    writeFileSync(file, JSON.stringify({ ok: true, runId: "run-1" }));
    expect(await readPadResult(file)).toEqual({
      ok: true,
      runId: "run-1",
      proposalId: null,
      contentHash: null,
      error: null,
    });
  });

  it("acepta el formato { estado: 'OK' } documentado en el README", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "wires-pad-"));
    const file = path.join(dir, "result.json");
    writeFileSync(file, JSON.stringify({ estado: "OK", runId: "run-2" }));
    expect(await readPadResult(file)).toEqual({
      ok: true,
      runId: "run-2",
      proposalId: null,
      contentHash: null,
      error: null,
    });
  });

  it("no marca OK un error", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "wires-pad-"));
    const file = path.join(dir, "result.json");
    writeFileSync(file, JSON.stringify({ estado: "ERROR", error: "libro bloqueado" }));
    const result = await readPadResult(file);
    expect(result.ok).toBe(false);
    expect(result.error).toBe("libro bloqueado");
  });

  it("exige correlación con la propuesta y su hash", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "wires-pad-"));
    const file = path.join(dir, "result.json");
    writeFileSync(
      file,
      JSON.stringify({ ok: true, proposalId: "prop-1", contentHash: "a".repeat(64) }),
    );
    const result = await readPadResult(file);
    expect(() =>
      assertPadResultMatches(result, { proposalId: "prop-1", contentHash: "a".repeat(64) }),
    ).not.toThrow();
    expect(() =>
      assertPadResultMatches(result, { proposalId: "prop-2" }),
    ).toThrow("ERR_PAD_RESULT_MISMATCH");
    expect(() =>
      assertPadResultMatches(result, { proposalId: "prop-1", contentHash: "b".repeat(64) }),
    ).toThrow("ERR_PAD_RESULT_MISMATCH");
  });
});
