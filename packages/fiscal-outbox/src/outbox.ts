import { randomUUID } from "node:crypto";
import { sha256CanonicalJson } from "@wires/core";
import type {
  DeliveryPort,
  GateCheckPort,
  OutboxItem,
  OutboxStore,
} from "./types.js";

/** Espera mínima tras un 429 de Hacienda (bloqueo de IP de 10 minutos). */
export const RATE_LIMIT_MIN_WAIT_MS = 10 * 60 * 1000;
const DEFAULT_MAX_INTENTOS = 3;

export interface EnqueueInput {
  readonly tenantId: string;
  readonly documentId: string;
  readonly proposalId: string;
  readonly approvalId: string;
  readonly contentHash: string;
  readonly clave: string;
  readonly payloadXml: string;
}

export interface EnqueueDeps {
  readonly store: OutboxStore;
  readonly gate: GateCheckPort;
  readonly now?: () => Date;
}

/**
 * Encola un Mensaje Receptor SOLO si la compuerta devuelve aprobación válida
 * para la propuesta. La clave fiscal (tenant + clave + tipo) hace de llave de
 * idempotencia: la misma factura no se encola dos veces.
 */
export async function enqueueApprovedMensajeReceptor(
  input: EnqueueInput,
  deps: EnqueueDeps,
): Promise<{ item: OutboxItem; deduped: boolean }> {
  const verdict = await deps.gate.check(input.proposalId);
  if (!verdict.allowed) {
    throw new Error(`ERR_OUTBOX_NOT_APPROVED: ${verdict.code}`);
  }
  if (verdict.approvalId !== input.approvalId) throw new Error("ERR_OUTBOX_APPROVAL_MISMATCH");
  const now = (deps.now ?? (() => new Date()))().toISOString();
  const dedupeKey = sha256CanonicalJson({
    tenantId: input.tenantId,
    clave: input.clave,
    tipo: "MENSAJE_RECEPTOR",
  });
  const existing = await deps.store.findByDedupeKey(dedupeKey);
  if (existing !== null) {
    return { item: existing, deduped: true };
  }
  const item: OutboxItem = {
    id: randomUUID(),
    dedupeKey,
    tenantId: input.tenantId,
    documentId: input.documentId,
    proposalId: input.proposalId,
    approvalId: input.approvalId,
    contentHash: input.contentHash,
    clave: input.clave,
    tipo: "MENSAJE_RECEPTOR",
    payloadXml: input.payloadXml,
    estado: "PENDIENTE",
    intento: 0,
    ultimoError: null,
    respuesta: null,
    proximoIntentoAt: null,
    creadoEn: now,
    actualizadoEn: now,
  };
  await deps.store.save(item);
  return { item, deduped: false };
}

export type ProcessOutcome =
  | { readonly kind: "empty" }
  | { readonly kind: "backoff"; readonly itemId: string; readonly until: string }
  | { readonly kind: "cancelled"; readonly itemId: string; readonly reason: string }
  | {
      readonly kind: "responded";
      readonly itemId: string;
      readonly estado: "aceptado" | "rechazado";
    }
  | {
      readonly kind: "retry_scheduled";
      readonly itemId: string;
      readonly until: string;
      readonly intento: number;
    }
  | { readonly kind: "uncertain"; readonly itemId: string; readonly reason: string };

export interface ProcessDeps {
  readonly store: OutboxStore;
  readonly gate: GateCheckPort;
  readonly delivery: DeliveryPort;
  readonly now?: () => Date;
  readonly maxIntentos?: number;
}

/**
 * Procesa el ítem pendiente más viejo.
 *
 * Antes de enviar se vuelve a consultar la compuerta: si la aprobación cambió
 * o fue invalidada, el ítem se cancela sin tocar Hacienda. El ítem se marca
 * ENVIADO antes de la llamada para que una caída deje rastro INCIERTO en vez
 * de un segundo envío silencioso.
 */
export async function processNextOutboxItem(
  deps: ProcessDeps,
): Promise<ProcessOutcome> {
  const now = deps.now ?? (() => new Date());
  const maxIntentos = deps.maxIntentos ?? DEFAULT_MAX_INTENTOS;
  const pending = (await deps.store.listByEstado("PENDIENTE")).sort((a, b) =>
    a.creadoEn.localeCompare(b.creadoEn),
  );
  const item = pending[0];
  if (item === undefined) {
    return { kind: "empty" };
  }

  const current = now();
  if (item.proximoIntentoAt !== null && new Date(item.proximoIntentoAt) > current) {
    return { kind: "backoff", itemId: item.id, until: item.proximoIntentoAt };
  }

  const verdict = await deps.gate.check(item.proposalId);
  if (!verdict.allowed || verdict.approvalId !== item.approvalId) {
    const reason = verdict.allowed ? "APPROVAL_MISMATCH" : verdict.code;
    const cancelled: OutboxItem = {
      ...item,
      estado: "CANCELADO",
      ultimoError: `compuerta: ${reason}`,
      actualizadoEn: current.toISOString(),
    };
    await deps.store.update(cancelled);
    return { kind: "cancelled", itemId: item.id, reason };
  }

  const intento = item.intento + 1;
  const inFlight: OutboxItem = {
    ...item,
    estado: "ENVIADO",
    intento,
    actualizadoEn: current.toISOString(),
  };
  await deps.store.update(inFlight);

  let result;
  try {
    result = await deps.delivery.sendMensajeReceptor({
      clave: item.clave,
      xml: item.payloadXml,
      item: inFlight,
    });
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.message : String(err);
    await deps.store.update({
      ...inFlight,
      estado: "INCIERTO",
      ultimoError: reason,
      actualizadoEn: now().toISOString(),
    });
    return { kind: "uncertain", itemId: item.id, reason };
  }

  const finishedAt = now().toISOString();
  if (result.kind === "aceptado" || result.kind === "rechazado") {
    await deps.store.update({
      ...inFlight,
      estado: "RESPONDIDO",
      respuesta: {
        estado: result.kind,
        detalle: result.kind === "aceptado" ? (result.detalle ?? null) : result.detalle,
      },
      proximoIntentoAt: null,
      actualizadoEn: finishedAt,
    });
    return { kind: "responded", itemId: item.id, estado: result.kind };
  }

  const retryable = result.kind === "rate_limited" || result.retryable !== false;
  const waitMs =
    result.kind === "rate_limited"
      ? Math.max(result.retryAfterMs, RATE_LIMIT_MIN_WAIT_MS)
      : Math.min(60_000 * 2 ** (intento - 1), RATE_LIMIT_MIN_WAIT_MS);
  const errorMessage =
    result.kind === "rate_limited"
      ? "Hacienda 429: límite de peticiones"
      : result.detalle;

  if (!retryable || intento >= maxIntentos) {
    await deps.store.update({
      ...inFlight,
      estado: "INCIERTO",
      ultimoError: errorMessage,
      actualizadoEn: finishedAt,
    });
    return { kind: "uncertain", itemId: item.id, reason: errorMessage };
  }

  const until = new Date(now().getTime() + waitMs).toISOString();
  await deps.store.update({
    ...inFlight,
    estado: "PENDIENTE",
    ultimoError: errorMessage,
    proximoIntentoAt: until,
    actualizadoEn: finishedAt,
  });
  return { kind: "retry_scheduled", itemId: item.id, until, intento };
}
