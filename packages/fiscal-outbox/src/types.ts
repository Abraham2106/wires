import type { GateVerdict } from "@wires/core";

export const OUTBOX_ESTADOS = [
  "PENDIENTE",
  "ENVIADO",
  "RESPONDIDO",
  "INCIERTO",
  "CANCELADO",
] as const;
export type OutboxEstado = (typeof OUTBOX_ESTADOS)[number];

export interface OutboxResponse {
  readonly estado: "aceptado" | "rechazado";
  readonly detalle: string | null;
}

export interface OutboxItem {
  readonly id: string;
  readonly dedupeKey: string;
  readonly tenantId: string;
  readonly documentId: string;
  readonly proposalId: string;
  readonly approvalId: string;
  readonly contentHash: string;
  readonly clave: string;
  readonly tipo: "MENSAJE_RECEPTOR";
  readonly payloadXml: string;
  readonly estado: OutboxEstado;
  readonly intento: number;
  readonly ultimoError: string | null;
  readonly respuesta: OutboxResponse | null;
  readonly proximoIntentoAt: string | null;
  readonly creadoEn: string;
  readonly actualizadoEn: string;
}

export interface OutboxStore {
  findByDedupeKey(dedupeKey: string): Promise<OutboxItem | null>;
  get(itemId: string): Promise<OutboxItem | null>;
  save(item: OutboxItem): Promise<void>;
  update(item: OutboxItem): Promise<void>;
  listByEstado(estado: OutboxEstado): Promise<OutboxItem[]>;
}

/** La compuerta es la única fuente de verdad antes de encolar y de enviar. */
export interface GateCheckPort {
  check(proposalId: string): Promise<GateVerdict>;
}

export type DeliveryResult =
  | { readonly kind: "aceptado"; readonly detalle?: string }
  | { readonly kind: "rechazado"; readonly detalle: string }
  | { readonly kind: "rate_limited"; readonly retryAfterMs: number }
  | {
      readonly kind: "error";
      readonly retryable: boolean;
      readonly detalle: string;
    };

export interface DeliveryPort {
  sendMensajeReceptor(input: {
    clave: string;
    xml: string;
    item: OutboxItem;
  }): Promise<DeliveryResult>;
}
