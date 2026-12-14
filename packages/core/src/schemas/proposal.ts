import { z } from "zod";
import { IsoDateTimeSchema, Sha256HexSchema, UuidSchema } from "./primitives.js";

export const ProposalActionSchema = z.enum(["ACCEPT", "PARTIAL", "REJECT"]);
export type ProposalAction = z.infer<typeof ProposalActionSchema>;

/** Fila propuesta para el libro de compras de la pyme. */
export const FilaLibroSchema = z
  .object({
    fecha: z.string().min(1),
    emisor: z.string().min(1),
    cedulaEmisor: z.string().min(1),
    clave: z.string().min(1),
    tipoDocumento: z.string().min(1),
    cuentaContable: z.string().min(1),
    subtotal: z.number().nonnegative(),
    impuesto: z.number().nonnegative(),
    total: z.number().nonnegative(),
    moneda: z.enum(["CRC", "USD"]),
  })
  .strict();

export type FilaLibro = z.infer<typeof FilaLibroSchema>;

export const ProposalSchema = z
  .object({
    id: UuidSchema,
    documentId: UuidSchema,
    version: z.number().int().positive(),
    action: ProposalActionSchema,
    cuentaContable: z.string().min(1).max(64),
    motivo: z.string().min(3).max(2000),
    mensajeReceptorXml: z.string().min(1).nullable(),
    filaLibro: FilaLibroSchema.nullable(),
    explicacionAgente: z.string().min(1).max(4000),
    modeloUsado: z.string().min(1).max(200),
    contentHash: Sha256HexSchema,
    creadoEn: IsoDateTimeSchema,
  })
  .strict();

export type Proposal = z.infer<typeof ProposalSchema>;

/**
 * Campos que se congelan y hashean: si cambia uno, la aprobación vieja muere.
 * Incluye la explicación y el modelo porque son parte de lo que la persona ve.
 */
export const ProposalContentSchema = z
  .object({
    documentId: UuidSchema,
    version: z.number().int().positive(),
    action: ProposalActionSchema,
    cuentaContable: z.string().min(1),
    motivo: z.string().min(3),
    mensajeReceptorXml: z.string().nullable(),
    filaLibro: FilaLibroSchema.nullable(),
    explicacionAgente: z.string().min(1),
    modeloUsado: z.string().min(1),
  })
  .strict();

export type ProposalContent = z.infer<typeof ProposalContentSchema>;
