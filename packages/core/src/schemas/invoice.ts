import { z } from "zod";
import {
  ClaveSchema,
  CrCurrencySchema,
  DecimalStringSchema,
  IsoDateTimeSchema,
  Sha256HexSchema,
} from "./primitives.js";

export const TipoComprobanteSchema = z.enum([
  "FE", // Factura electrónica
  "TE", // Tiquete electrónico
  "NC", // Nota de crédito
  "ND", // Nota de débito
  "FEC", // Factura electrónica de compra
  "FEE", // Factura electrónica de exportación
  "OTRO",
]);

export const ParteFacturaSchema = z
  .object({
    nombre: z.string().min(1).max(300),
    tipoIdentificacion: z.string().min(2).max(2),
    numeroIdentificacion: z.string().min(9).max(20),
  })
  .strict();

export const LineaDetalleSchema = z
  .object({
    numeroLinea: z.number().int().positive(),
    codigoCabys: z.string().length(13).nullable(),
    cantidad: DecimalStringSchema,
    precioUnitario: DecimalStringSchema,
    montoTotal: DecimalStringSchema,
    montoTotalLinea: DecimalStringSchema.nullable(),
    tieneDescuento: z.boolean(),
    impuesto: z.array(
      z
        .object({
          codigo: z.string(),
          tarifa: DecimalStringSchema,
          monto: DecimalStringSchema,
        })
        .strict(),
    ),
  })
  .strict();

export const ResumenFacturaSchema = z
  .object({
    codigoMoneda: CrCurrencySchema,
    tipoCambio: DecimalStringSchema.nullable(),
    totalVentaNeta: DecimalStringSchema,
    totalImpuesto: DecimalStringSchema,
    totalGravado: DecimalStringSchema.nullable(),
    totalExento: DecimalStringSchema.nullable(),
    totalComprobante: DecimalStringSchema,
  })
  .strict();

/** Factura ya parseada de un XML de Hacienda 4.4. Nunca incluye el correo completo. */
export const ParsedInvoiceSchema = z
  .object({
    clave: ClaveSchema,
    tipoComprobante: TipoComprobanteSchema,
    feVersion: z.enum(["4.4", "4.3", "unknown"]),
    rootElement: z.string().min(1),
    fechaEmision: IsoDateTimeSchema,
    emisor: ParteFacturaSchema,
    receptor: ParteFacturaSchema,
    lineas: z.array(LineaDetalleSchema).min(1),
    resumen: ResumenFacturaSchema,
    xmlSha256: Sha256HexSchema,
    verifiedSignature: z.boolean().nullable(),
  })
  .strict();

export type ParsedInvoice = z.infer<typeof ParsedInvoiceSchema>;
export type ParteFactura = z.infer<typeof ParteFacturaSchema>;
export type LineaDetalle = z.infer<typeof LineaDetalleSchema>;
export type ResumenFactura = z.infer<typeof ResumenFacturaSchema>;
export type TipoComprobante = z.infer<typeof TipoComprobanteSchema>;
