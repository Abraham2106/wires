import { execFile as execCallback } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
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
  if (process.env["CI"] || process.env["VITEST"] || process.env["NODE_ENV"] === "test") {
    throw new Error("ERR_PAD_OFFLINE");
  }
  await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    "Start-Process -FilePath $env:WIRES_PAD_URL -ErrorAction Stop"],
    { windowsHide: true, env: { ...process.env, WIRES_PAD_URL: url } });
  return { url, launched: true };
}

/** Fila aprobada que el flujo de PAD lee del disco. */
export interface PadInput {
  readonly runId?: string;
  readonly proposalId: string;
  readonly contentHash: string;
  readonly fila: Readonly<Record<string, string | number>>;
}

/**
 * Escribe el archivo de entrada del flujo de forma atómica (tmp + rename) y
 * validada: un archivo a medio escribir no debe poder registrar una compra.
 */
export async function writePadInputFile(
  filePath: string,
  input: PadInput,
): Promise<void> {
  if (input.proposalId.trim().length === 0) {
    throw new Error("ERR_PAD_INPUT_INVALID: proposalId");
  }
  if (!/^[a-f0-9]{64}$/.test(input.contentHash)) {
    throw new Error("ERR_PAD_INPUT_INVALID: contentHash");
  }
  if (typeof input.fila !== "object" || input.fila === null) {
    throw new Error("ERR_PAD_INPUT_INVALID: fila");
  }
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(filePath)}.${randomUUID()}.tmp`);
  await fs.writeFile(tmp, JSON.stringify(input, null, 2), "utf8");
  await fs.rename(tmp, filePath);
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
 * Con `allowedDir`, la ruta queda confinada a ese directorio.
 */
export async function readPadResult(
  filePath: string,
  allowedDir?: string,
): Promise<PadResultFile> {
  if (allowedDir !== undefined) {
    const base = path.resolve(allowedDir);
    const target = path.resolve(filePath);
    const relative = path.relative(base, target);
    if (relative.startsWith("..") || path.isAbsolute(relative)) {
      throw new Error("ERR_PAD_PATH_OUTSIDE");
    }
  }
  const raw = await fs.readFile(filePath, "utf8");
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("ERR_PAD_RESULT_INVALID");
  }
  const record = parsed as Record<string, unknown>;
  return {
    ok: (record["ok"] === true || (record["ok"] === undefined && record["estado"] === "OK")) &&
      (record["estado"] === undefined || record["estado"] === "OK") && record["error"] == null,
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
 * correlación con la propuesta (hash e intento cuando se solicitan).
 */
export function assertPadResultMatches(
  result: PadResultFile,
  expected: { proposalId: string; contentHash?: string; runId?: string },
): void {
  if (expected.runId !== undefined && expected.runId !== result.runId) throw new Error("ERR_PAD_RESULT_MISMATCH: runId");
  if (result.proposalId !== expected.proposalId) {
    throw new Error("ERR_PAD_RESULT_MISMATCH: proposalId");
  }
  if (
    expected.contentHash !== undefined &&

    result.contentHash !== expected.contentHash
  ) {
    throw new Error("ERR_PAD_RESULT_MISMATCH: contentHash");
  }
}
