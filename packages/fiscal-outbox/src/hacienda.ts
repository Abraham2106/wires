import { readFile } from "node:fs/promises";
import {
  ApiError, buildSubmissionRequest, Environment, getEnvironmentConfig,
  IdType, HttpClient, loadCredentials, signXml, submitDocument, getStatus,
  TokenManager, validateDocumentXml,
} from "@dojocoding/hacienda-sdk";
import type { ParsedInvoice, Proposal } from "@wires/core";
import type { DeliveryPort, DeliveryResult, GateCheckPort } from "./types.js";
import { enqueueApprovedMensajeReceptor, type EnqueueDeps, RATE_LIMIT_MIN_WAIT_MS } from "./outbox.js";

export function fiscalEnvironment() {
  const env = process.env["WIRES_HACIENDA_ENV"] ?? "sandbox";
  if (env === "sandbox") return Environment.Sandbox;
  if (env !== "production" || process.env["WIRES_HACIENDA_ALLOW_LIVE"] !== "1" ||
      process.env["CI"] || process.env["VITEST"] || process.env["NODE_ENV"] === "test") {
    throw new Error("ERR_HACIENDA_ENV");
  }
  return Environment.Production;
}

function required(key: string) {
  const value = process.env[key];
  if (!value) throw new Error("ERR_HACIENDA_CONFIG");
  return value;
}

interface Source {
  tenantId: string;
  gate: GateCheckPort;
  getProposal(id: string): Promise<Proposal | null>;
  getDocument(id: string): Promise<{ tenantId: string; invoice: ParsedInvoice | null } | null>;
}

export async function enqueueFromProposal(source: Source, store: EnqueueDeps["store"], proposalId: string) {
  const verdict = await source.gate.check(proposalId);
  if (!verdict.allowed) throw new Error("ERR_OUTBOX_NOT_APPROVED");
  const proposal = await source.getProposal(proposalId);
  if (!proposal?.mensajeReceptorXml) throw new Error("ERR_MR_REQUIRED");
  const document = await source.getDocument(proposal.documentId);
  if (!document?.invoice || document.tenantId !== source.tenantId) throw new Error("ERR_HACIENDA_CONTENT");
  return enqueueApprovedMensajeReceptor({
    tenantId: source.tenantId,
    documentId: proposal.documentId,
    proposalId,
    approvalId: verdict.approvalId,
    contentHash: proposal.contentHash,
    clave: document.invoice.clave,
    payloadXml: proposal.mensajeReceptorXml,
  }, { store, gate: source.gate });
}

export class HaciendaDelivery implements DeliveryPort {
  constructor(private source: Source) {}

  async sendMensajeReceptor(input: Parameters<DeliveryPort["sendMensajeReceptor"]>[0]): Promise<DeliveryResult> {
    const { clave, xml, item } = input;
    const proposal = await this.source.getProposal(item.proposalId);
    const document = await this.source.getDocument(item.documentId);
    const invoice = document?.invoice;
    if (!invoice || !proposal || proposal.id !== item.proposalId || proposal.documentId !== item.documentId ||
        item.clave !== clave || item.payloadXml !== xml ||
        document.tenantId !== item.tenantId || this.source.tenantId !== item.tenantId ||
        proposal.contentHash !== item.contentHash || proposal.mensajeReceptorXml !== xml ||
        invoice.clave !== clave) throw new Error("ERR_HACIENDA_CONTENT");
    const initial = await this.source.gate.check(item.proposalId);
    if (!initial.allowed || initial.approvalId !== item.approvalId) throw new Error("ERR_HACIENDA_APPROVAL");
    const envConfig = getEnvironmentConfig(fiscalEnvironment());
    if (process.env["VITEST"] || process.env["CI"] || process.env["NODE_ENV"] === "test") {
      throw new Error("ERR_HACIENDA_OFFLINE");
    }
    const types = { emisor: invoice.emisor.tipoIdentificacion, receptor: invoice.receptor.tipoIdentificacion };
    try {
      const unsigned = buildSubmissionRequest(xml, { clave, identificationTypes: types });
      if (!unsigned.consecutivoReceptor ||
          unsigned.receptor?.numeroIdentificacion !== invoice.receptor.numeroIdentificacion ||
          unsigned.emisor.numeroIdentificacion !== invoice.emisor.numeroIdentificacion) {
        throw new Error("ERR_HACIENDA_PARTIES");
      }
      const p12 = await readFile(required("HACIENDA_P12_PATH"));
      const signed = await signXml(xml, p12, required("HACIENDA_P12_PIN"));
      const schema = await validateDocumentXml(signed, { requireSignature: true });
      if (!schema.valid) throw new Error("ERR_HACIENDA_SCHEMA");
      const request = buildSubmissionRequest(signed, { clave, identificationTypes: types,
        consecutivoReceptor: unsigned.consecutivoReceptor });
      const tokenManager = new TokenManager({ envConfig });
      await tokenManager.authenticate(loadCredentials({
        username: required("HACIENDA_USERNAME"), password: required("HACIENDA_PASSWORD"),
        idType: types.receptor as IdType, idNumber: invoice.receptor.numeroIdentificacion,
      }));
      const verdict = await this.source.gate.check(item.proposalId);
      if (!verdict.allowed || verdict.approvalId !== item.approvalId) throw new Error("ERR_HACIENDA_APPROVAL");
      return await deliverRequest(new HttpClient({ envConfig, tokenManager, retryUnsafeRequests: false }), request);
    } catch {
      return { kind: "error", retryable: false, detalle: "ERR_HACIENDA_PREPARATION" };
    }
  }
}

export async function deliverRequest(client: HttpClient, request: ReturnType<typeof buildSubmissionRequest>): Promise<DeliveryResult> {
  if (!request.consecutivoReceptor) throw new Error("ERR_MR_REQUIRED");
  let posted = false;
  try {
    const signal = AbortSignal.timeout(60000);
    await submitDocument(client, request, { signal });
    posted = true;
    for (let poll = 0; poll < 20; poll++) {
      const result = await getStatus(client, request.clave, { consecutivoReceptor: request.consecutivoReceptor, signal });
      if (result.clave !== request.clave + "-" + request.consecutivoReceptor) break;
      if (result.status === "aceptado") return { kind: "aceptado" };
      if (result.status === "rechazado") return { kind: "rechazado", detalle: "Rechazo fiscal" };
      if (result.status !== "procesando" && result.status !== "recibido") break;
      await new Promise(resolve => setTimeout(resolve, 3000));
    }
  } catch (error) {
    if (!posted && error instanceof ApiError && error.statusCode === 429) {
      return { kind: "rate_limited", retryAfterMs: RATE_LIMIT_MIN_WAIT_MS };
    }
  }
  return { kind: "error", retryable: false, detalle: "ERR_HACIENDA_RECONCILE" };
}
