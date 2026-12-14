import type { IncomingMessage, ServerResponse } from "node:http";

export const MAX_BODY_BYTES = 1024 * 1024;

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(payload);
}

export async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > MAX_BODY_BYTES) {
      throw new HttpError(413, "ERR_BODY_TOO_LARGE", "cuerpo demasiado grande");
    }
    chunks.push(buffer);
  }
  if (total === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "ERR_JSON_INVALID", "JSON inválido");
  }
}

/** La consola solo contesta a loopback: es una herramienta local de la pyme. */
export function isLoopbackAddress(address: string | undefined): boolean {
  if (address === undefined) return false;
  return (
    address === "127.0.0.1" ||
    address === "::1" ||
    address === "::ffff:127.0.0.1"
  );
}

export function assertLoopback(req: IncomingMessage): void {
  if (!isLoopbackAddress(req.socket.remoteAddress)) {
    throw new HttpError(403, "ERR_NOT_LOOPBACK", "solo se acepta loopback");
  }
}

const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

/**
 * Defensa contra DNS rebinding y CSRF: además de la IP, el Host y (si el
 * navegador lo manda) el Origin tienen que ser loopback. Un sitio atacante
 * que resuelve su dominio a 127.0.0.1 no pasa el filtro de Host.
 */
export function assertLoopbackRequest(req: IncomingMessage, port: number): void {
  assertLoopback(req);
  const host = req.headers.host;
  const hostname = host?.replace(/:\d+$/, "");
  if (hostname === undefined || !LOOPBACK_HOSTNAMES.has(hostname)) {
    throw new HttpError(403, "ERR_HOST_NOT_LOOPBACK", "Host no permitido");
  }
  const origin = req.headers.origin;
  if (origin !== undefined) {
    const allowed = new Set([
      `http://127.0.0.1:${port}`,
      `http://localhost:${port}`,
      `http://[::1]:${port}`,
    ]);
    if (!allowed.has(origin)) {
      throw new HttpError(403, "ERR_ORIGIN_NOT_LOOPBACK", "Origin no permitido");
    }
  }
}

/**
 * CSRF: un POST que muta estado debe ser JSON. Un formulario cross-site no
 * puede mandar `application/json` sin preflight, así que esto cierra el caso
 * `text/plain`/`form-urlencoded`. El robot de UiPath manda JSON sin Origin.
 */
export function assertJsonPost(req: IncomingMessage): void {
  const contentType = req.headers["content-type"] ?? "";
  if (!contentType.toLowerCase().startsWith("application/json")) {
    throw new HttpError(
      415,
      "ERR_CONTENT_TYPE",
      "los POST que mutan estado exigen application/json",
    );
  }
  const secFetchSite = req.headers["sec-fetch-site"];
  if (
    secFetchSite !== undefined &&
    secFetchSite !== "same-origin" &&
    secFetchSite !== "none"
  ) {
    throw new HttpError(403, "ERR_CROSS_SITE", "petición cross-site rechazada");
  }
}

export function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};
}

export function optionalString(
  body: Record<string, unknown>,
  name: string,
): string | undefined {
  const value = body[name];
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new HttpError(400, "ERR_ARG_TYPE", `${name} debe ser string`);
  }
  return value;
}
