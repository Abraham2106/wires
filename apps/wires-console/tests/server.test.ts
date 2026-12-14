import { readFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startServer } from "../src/server.js";

const BASELINE = readFileSync(
  new URL("../../../evals/wires/synthetic/synthetic-valid-baseline.xml", import.meta.url),
  "utf8",
);

let server: Awaited<ReturnType<typeof startServer>>;
let baseUrl: string;

beforeAll(async () => {
  server = await startServer(0);
  const address = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
});

describe("servidor HTTP de la consola", () => {
  it("sirve la consola en /", async () => {
    const response = await fetch(`${baseUrl}/`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
    expect(await response.text()).toContain("wires");
  });

  it("POST /ingest procesa el XML y devuelve las reglas", async () => {
    const response = await fetch(`${baseUrl}/ingest`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ xml: BASELINE, fuente: "gmail" }),
    });
    expect(response.status).toBe(200);
    const result = (await response.json()) as {
      estado: string;
      reglas: unknown[];
      documentId: string;
    };
    // El baseline ya está sembrado por la consola: la segunda vez es duplicado.
    expect(["EN_REVISION", "DUPLICADO"]).toContain(result.estado);
    expect(result.reglas.length).toBeGreaterThan(0);
  });

  it("correlaciona el reenvío de la misma clave con el documento existente", async () => {
    const send = () => fetch(`${baseUrl}/ingest`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ xml: BASELINE, fuente: "gmail", uipathQueueItemId: "Q-42" }),
    });
    const first = await (await send()).json() as { documentId: string };
    expect(first.documentId).toBeTruthy();
    const retry = await send();
    expect(retry.status).toBe(200);
    expect(await retry.json()).toMatchObject({
      estado: "DUPLICADO", documentId: first.documentId,
      reglas: [{ regla: "R4", ok: false }],
    });
  });

  it("distingue un XML archivado de un error de transporte", async () => {
    const response = await fetch(`${baseUrl}/ingest`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ xml: "<incompleto>" }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ estado: "ARCHIVADO", documentId: null });
  });

  it("POST /ingest rechaza body sin XML", async () => {
    const response = await fetch(`${baseUrl}/ingest`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: string };
    expect(body.error).toBe("ERR_XML_REQUIRED");
  });

  it("rechaza un Host que no es loopback (DNS rebinding)", async () => {
    // fetch no permite pisar Host (header prohibido): se usa http.request.
    const status = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        `${baseUrl}/api/documents`,
        { headers: { host: "evil.example.com" } },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on("error", reject);
      req.end();
    });
    expect(status).toBe(403);
  });

  it("rechaza un POST que muta estado con content-type text/plain (CSRF)", async () => {
    const response = await fetch(`${baseUrl}/ingest`, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({ xml: BASELINE }),
    });
    expect(response.status).toBe(415);
  });
});
