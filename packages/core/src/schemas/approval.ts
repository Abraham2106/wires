import { z } from "zod";
import { IsoDateTimeSchema, Sha256HexSchema, UuidSchema } from "./primitives.js";

export const ApprovalDecisionSchema = z.enum(["approved", "rejected"]);
export type ApprovalDecision = z.infer<typeof ApprovalDecisionSchema>;

/**
 * Aprobación atada a un hash exacto del contenido de la propuesta.
 * Si la propuesta cambia, `contentHash` deja de coincidir y la aprobación
 * queda inválida; nadie ejecuta con una aprobación vencida.
 */
export const ApprovalSchema = z
  .object({
    id: UuidSchema,
    proposalId: UuidSchema,
    contentHash: Sha256HexSchema,
    decision: ApprovalDecisionSchema,
    actor: z.string().min(1).max(256),
    justificacion: z.string().min(3).max(2000),
    decididoEn: IsoDateTimeSchema,
    valida: z.boolean(),
  })
  .strict();

export type Approval = z.infer<typeof ApprovalSchema>;

export const GateVerdictSchema = z.discriminatedUnion("allowed", [
  z.object({ allowed: z.literal(true), approvalId: UuidSchema }).strict(),
  z
    .object({
      allowed: z.literal(false),
      code: z.enum([
        "NO_APPROVAL",
        "HASH_MISMATCH",
        "REJECTED",
        "INVALIDATED",
      ]),
      detail: z.string().min(1),
    })
    .strict(),
]);

export type GateVerdict = z.infer<typeof GateVerdictSchema>;
