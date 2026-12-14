import { exec as execCallback } from "node:child_process";
import fs from "node:fs/promises";
import { promisify } from "node:util";
import { assertPadLaunchAllowed, buildPadUrl, type PadLaunchArgs } from "./url.js";

const exec = promisify(execCallback);

export interface PadLaunchResult {
  readonly url: string;
  readonly launched: boolean;
}

/** La salida de PAD es la última puerta: exige una aprobación válida. */
export interface PadAuthorization {
  readonly allowed: boolean;
  readonly approvalId?: string;
}

/**
 * Lanza un flujo de Power Automate Desktop en Windows.
 * `dryRun` arma la URL y valida la plataforma sin abrir nada (usable en CI).
 * `authorization` viene de `approval.status`; sin ella no se lanza.
 */
export async function launchPad(
  args: PadLaunchArgs,
  options: {
    platform?: NodeJS.Platform;
    dryRun?: boolean;
    authorization: PadAuthorization;
  },
): Promise<PadLaunchResult> {
  if (!options.authorization.allowed) {
    throw new Error("ERR_PAD_NOT_APPROVED");
  }
  const platform = options.platform ?? process.platform;
  assertPadLaunchAllowed(platform);
  const url = buildPadUrl(args);
  if (options.dryRun === true) {
    return { url, launched: false };
  }
  // `start` usa el manejador registrado para el esquema ms-powerautomate.
  await exec(`cmd /c start "" "${url.replace(/"/g, "%22")}"`);
  return { url, launched: true };
}

export interface PadResultFile {
  readonly ok: boolean;
  readonly runId: string | null;
  readonly proposalId: string | null;
  readonly contentHash: string | null;
  readonly error: string | null;
}

/**
 * Lee el archivo de resultado que deja el flujo de PAD.
 * Acepta los dos formatos documentados: `{ ok: boolean }` y `{ estado: "OK" }`.
 */
export async function readPadResult(filePath: string): Promise<PadResultFile> {
  const raw = await fs.readFile(filePath, "utf8");
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("ERR_PAD_RESULT_INVALID");
  }
  const record = parsed as Record<string, unknown>;
  return {
    ok: record["ok"] === true || record["estado"] === "OK",
    runId: typeof record["runId"] === "string" ? record["runId"] : null,
    proposalId:
      typeof record["proposalId"] === "string" ? record["proposalId"] : null,
    contentHash:
      typeof record["contentHash"] === "string" ? record["contentHash"] : null,
    error: typeof record["error"] === "string" ? record["error"] : null,
  };
}

/**
 * Un resultado viejo o de otra propuesta no puede cerrar la cola: se exige
 * correlación con la propuesta (y su hash si el flujo lo escribió).
 */
export function assertPadResultMatches(
  result: PadResultFile,
  expected: { proposalId: string; contentHash?: string },
): void {
  if (result.proposalId !== expected.proposalId) {
    throw new Error("ERR_PAD_RESULT_MISMATCH: proposalId");
  }
  if (
    expected.contentHash !== undefined &&
    result.contentHash !== null &&
    result.contentHash !== expected.contentHash
  ) {
    throw new Error("ERR_PAD_RESULT_MISMATCH: contentHash");
  }
}
