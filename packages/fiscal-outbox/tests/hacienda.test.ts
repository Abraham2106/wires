import { createServer } from "node:http";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { buildSubmissionRequest, validateDocumentXml, Environment, getEnvironmentConfig, HttpClient, TokenManager } from "@dojocoding/hacienda-sdk";
import { createOfflineRuntime, buildMensajeReceptorXml, parseIncomingInvoice } from "@wires/wires-core";
import { it, expect, vi, afterEach } from "vitest";
import { InMemoryOutboxStore, processNextOutboxItem } from "../src/index.js";
import { deliverRequest, fiscalEnvironment, HaciendaDelivery, enqueueFromProposal } from "../src/hacienda.js";

afterEach(() => { vi.unstubAllEnvs(); });

it("selecciona sandbox y bloquea producción incluso con opt-in en Vitest", () => {
  vi.stubEnv("WIRES_HACIENDA_ENV", undefined);
  expect(fiscalEnvironment()).toBe(Environment.Sandbox);
  vi.stubEnv("WIRES_HACIENDA_ENV", "production");
  vi.stubEnv("WIRES_HACIENDA_ALLOW_LIVE", "1");
  expect(() => fiscalEnvironment()).toThrow("ERR_HACIENDA_ENV");
});

it.each(["aceptado", "rechazado", "rate_limited", "error"])("SDK contra recepción local: %s", async kind => {
  const invoice = parseIncomingInvoice(readFileSync(new URL("../../../evals/wires/synthetic/synthetic-valid-baseline.xml", import.meta.url), "utf8"));
  const clave = invoice.clave.slice(0,29) + "01" + invoice.clave.slice(31);
  const consecutive = "00100001050000000001";
  const xml = buildMensajeReceptorXml({
    clave, cedulaEmisor: invoice.emisor.numeroIdentificacion, cedulaReceptor: invoice.receptor.numeroIdentificacion,
    fechaEmisionDoc: invoice.fechaEmision, mensaje: 1, numeroConsecutivoReceptor: consecutive,
    montoTotalImpuesto: invoice.resumen.totalImpuesto, totalFactura: invoice.resumen.totalComprobante,
  });
  if (kind === "aceptado") {
    const schema = await validateDocumentXml(xml);
    expect(schema.issues).toEqual([]);
    expect(schema.valid).toBe(true);
  }
  const request = buildSubmissionRequest(xml, { clave, identificationTypes: { emisor: "01", receptor: "01" } });
  const calls: string[] = [];
  const server = createServer((req, res) => {
    calls.push(req.method + " " + req.url);
    req.resume();
    res.setHeader("Content-Type", "application/json");
    if (req.method === "POST") {
      res.statusCode = kind === "rate_limited" ? 429 : 202;
      res.end("{}");
    } else {
      res.end(JSON.stringify({ clave: kind === "error" ? clave : clave + "-" + consecutive, "ind-estado": kind }));
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("loopback");
    const apiBaseUrl = "http://127.0.0.1:" + addr.port;
    const envConfig = { ...getEnvironmentConfig(Environment.Sandbox), apiBaseUrl, idpTokenUrl: apiBaseUrl + "/token" };
    const tokenManager = new TokenManager({ envConfig });
    vi.spyOn(tokenManager, "getAccessToken").mockResolvedValue("loopback");
    const result = await deliverRequest(new HttpClient({ envConfig, tokenManager }), request);
    expect(calls[0]).toBe("POST /recepcion");
    expect(result.kind).toBe(kind);
    if (kind !== "rate_limited") expect(calls[1]).toBe("GET /recepcion/" + clave + "-" + consecutive);
  } finally {
    server.close();
    server.closeAllConnections();
  }
});

it("el adaptador rechaza contenido alterado y una nueva decisión cancela el envío anterior", async () => {
  const runtime = createOfflineRuntime();
  const store = new InMemoryOutboxStore();
  const delivery = new HaciendaDelivery(runtime);
  const xml = readFileSync(new URL("../../../evals/wires/synthetic/synthetic-valid-baseline.xml", import.meta.url), "utf8");
  const { proposal } = await runtime.ingestAndPropose(xml);
  if (!proposal) throw new Error("fixture");
  await expect(enqueueFromProposal(runtime, store, proposal.id)).rejects.toThrow("NOT_APPROVED");
  const decision = { proposalId: proposal.id, decision: "approved" as const, actor: "test", justificacion: "fixture" };
  await runtime.gate.decide(decision);
  const { item } = await enqueueFromProposal(runtime, store, proposal.id);
  expect(item.payloadXml).toBe(proposal.mensajeReceptorXml);
  const input = { item, clave: item.clave, xml: item.payloadXml };
  vi.stubEnv("WIRES_HACIENDA_ENV", "sandbox");
  await expect(delivery.sendMensajeReceptor(input)).rejects.toThrow("ERR_HACIENDA_OFFLINE");
  await expect(delivery.sendMensajeReceptor({ ...input, xml: input.xml + " " })).rejects.toThrow("ERR_HACIENDA_CONTENT");
  await runtime.gate.decide(decision);
  expect(await processNextOutboxItem({ store, gate: runtime.gate, delivery })).toMatchObject({
    kind: "cancelled", reason: "APPROVAL_MISMATCH",
  });
});
