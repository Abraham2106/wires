import { z } from "zod";
import { IsoDateTimeSchema, Sha256HexSchema, UuidSchema } from "./primitives.js";

export const AuditActorTypeSchema = z.enum(["RULE", "AGENT", "HUMAN", "ROBOT", "SYSTEM"]);
export type AuditActorType = z.infer<typeof AuditActorTypeSchema>;

export const AuditEventTypeSchema = z.enum([
  "DOCUMENT_RECEIVED",
  "RULE_EVALUATED",
  "EXCEPTION_RAISED",
  "PROPOSAL_CREATED",
  "APPROVAL_GRANTED",
  "APPROVAL_REJECTED",
  "APPROVAL_INVALIDATED",
  "HACIENDA_RESPONSE",
  "PAD_LAUNCHED",
  "PAD_RESULT",
  "QUEUE_CLOSED",
]);
export type AuditEventType = z.infer<typeof AuditEventTypeSchema>;

/** Evento encadenado: `prevHash` enlaza con el evento anterior del mismo tenant. */
export const AuditEventSchema = z
  .object({
    id: UuidSchema,
    tenantId: UuidSchema,
    documentId: UuidSchema.nullable(),
    tipo: AuditEventTypeSchema,
    actorType: AuditActorTypeSchema,
    actorId: z.string().min(1).max(256),
    payloadRedactado: z.record(z.string(), z.unknown()),
    prevHash: Sha256HexSchema.nullable(),
    eventHash: Sha256HexSchema,
    creadoEn: IsoDateTimeSchema,
  })
  .strict();

export type AuditEvent = z.infer<typeof AuditEventSchema>;

export const AuditEventInputSchema = AuditEventSchema.omit({
  id: true,
  prevHash: true,
  eventHash: true,
  creadoEn: true,
});

export type AuditEventInput = z.infer<typeof AuditEventInputSchema>;
