import { z } from "zod";

export const CrCurrencySchema = z.enum(["CRC", "USD"]);
export type CrCurrency = z.infer<typeof CrCurrencySchema>;

export const UuidSchema = z.string().uuid();
export const IsoDateTimeSchema = z.string().datetime({ offset: true });
export const Sha256HexSchema = z.string().regex(/^[a-f0-9]{64}$/);

/** Clave numérica de comprobante electrónico de Hacienda: 50 dígitos. */
export const ClaveSchema = z.string().regex(/^\d{50}$/);

/** Monto decimal tal como viene en el XML, sin pasar por coma flotante. */
export const DecimalStringSchema = z.string().regex(/^-?\d+(\.\d{1,6})?$/);
export type DecimalString = z.infer<typeof DecimalStringSchema>;

export const CedulaSchema = z
  .string()
  .min(9)
  .max(20)
  .refine((value) => normalizeForSchema(value), {
    message: "identificación costarricense inválida",
  });

function normalizeForSchema(value: string): boolean {
  const cleaned = value.replace(/[^0-9A-Za-z]/g, "").toUpperCase();
  return /^\d{9,12}$/.test(cleaned) || /^\d{4}[A-Z0-9]{5,6}$/.test(cleaned);
}
