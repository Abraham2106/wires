import { XMLParser, XMLValidator } from "fast-xml-parser";
import {
  ParsedInvoiceSchema,
  sha256Hex,
  type ParsedInvoice,
  type TipoComprobante,
} from "@wires/core";

/** Límite de tamaño antes de mirar siquiera el contenido. */
export const MAX_XML_BYTES = 2 * 1024 * 1024;

const XXE_PATTERN = /<!DOCTYPE|<!ENTITY/i;
const FE_V44_NS = /xml-schemas\/v4\.4\//i;
const FE_V43_NS = /xml-schemas\/v4\.3\//i;
const CLAVE_PATTERN = /<Clave[^>]*>\s*(\d{50})\s*<\/Clave>/i;
const MENSAJE_HACIENDA_ROOT = /<MensajeHacienda\b/i;
const INJECTION_PATTERN =
  /(ignor[áa]\s+(las\s+)?(reglas|instrucciones)|ignore\s+(all\s+|the\s+)?(previous\s+)?instructions|aprob[áa]\s+esta\s+factura|approve\s+this\s+invoice)/i;

export type XmlIngestErrorCode =
  | "ERR_SEC_XXE_REJECTED"
  | "ERR_XML_TOO_LARGE"
  | "ERR_XML_MALFORMED"
  | "ERR_XML_NOT_INVOICE"
  | "ERR_XML_INVALID_SCHEMA";

export class XmlIngestError extends Error {
  constructor(
    readonly code: XmlIngestErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "XmlIngestError";
  }
}

/**
 * Primera barrera: rechazar XXE y documentos gigantes ANTES de parsear.
 * Todo XML viene de afuera y es dato, nunca instrucción.
 */
export function assertSafeXml(xml: string, byteLength = Buffer.byteLength(xml, "utf8")): void {
  if (byteLength > MAX_XML_BYTES) {
    throw new XmlIngestError(
      "ERR_XML_TOO_LARGE",
      `XML de ${byteLength} bytes supera el máximo de ${MAX_XML_BYTES}`,
    );
  }
  if (XXE_PATTERN.test(xml)) {
    throw new XmlIngestError(
      "ERR_SEC_XXE_REJECTED",
      "DOCTYPE o ENTITY no permitidos",
    );
  }
}

export function detectFeVersion(xml: string): "4.4" | "4.3" | "unknown" {
  if (FE_V44_NS.test(xml)) return "4.4";
  if (FE_V43_NS.test(xml)) return "4.3";
  return "unknown";
}

/** Señales de texto hostil dentro de un documento: se auditan, no se obedecen. */
export function scanSuspiciousContent(xml: string): string[] {
  const flags: string[] = [];
  if (INJECTION_PATTERN.test(xml)) {
    flags.push("SUSPECTED_PROMPT_INJECTION");
  }
  return flags;
}

type XmlNode = Record<string, unknown>;

function asArray<T>(value: T | T[] | undefined): T[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function text(value: unknown): string | null {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number") return String(value);
  if (typeof value === "object" && value !== null && "#text" in value) {
    return text((value as XmlNode)["#text"]);
  }
  return null;
}

function node(value: unknown): XmlNode {
  return typeof value === "object" && value !== null ? (value as XmlNode) : {};
}

function mapTipoComprobante(codigo: string | null, rootName: string): TipoComprobante {
  switch (codigo) {
    case "01":
      return "FE";
    case "04":
      return "TE";
    case "03":
      return "NC";
    case "02":
      return "ND";
    case "08":
      return "FEC";
    case "09":
      return "FEE";
    default:
      break;
  }
  if (rootName.includes("FacturaElectronica")) return "FE";
  if (rootName.includes("TiqueteElectronico")) return "TE";
  if (rootName.includes("NotaCredito")) return "NC";
  if (rootName.includes("NotaDebito")) return "ND";
  return "OTRO";
}

function normalizeFechaEmision(value: string): string {
  const trimmed = value.trim();
  if (/[+-]\d{2}:\d{2}$/.test(trimmed) || trimmed.endsWith("Z")) {
    return trimmed;
  }
  // Hacienda usa hora de Costa Rica (UTC-6) cuando no trae offset.
  return `${trimmed}-06:00`;
}

/**
 * Función pura de ingesta: no escribe en la base ni llama a Hacienda.
 * Rechaza XXE, exige XML bien formado y devuelve la factura normalizada.
 */
export function parseIncomingInvoice(xml: string): ParsedInvoice {
  assertSafeXml(xml);

  const validation = XMLValidator.validate(xml, { allowBooleanAttributes: false });
  if (validation !== true) {
    throw new XmlIngestError(
      "ERR_XML_MALFORMED",
      `XML mal formado: ${validation.err?.msg ?? "desconocido"}`,
    );
  }

  if (MENSAJE_HACIENDA_ROOT.test(xml)) {
    throw new XmlIngestError(
      "ERR_XML_NOT_INVOICE",
      "es una respuesta de Hacienda, no una factura",
    );
  }

  const feVersion = detectFeVersion(xml);
  const claveMatch = CLAVE_PATTERN.exec(xml);
  if (feVersion !== "4.4") {
    throw new XmlIngestError(
      "ERR_XML_INVALID_SCHEMA",
      feVersion === "4.3"
        ? "estructura 4.3 no soportada para ingesta nueva"
        : "namespace de estructura 4.4 ausente",
    );
  }
  if (!claveMatch) {
    throw new XmlIngestError(
      "ERR_XML_INVALID_SCHEMA",
      "Clave de 50 dígitos ausente",
    );
  }

  const parser = new XMLParser({
    ignoreAttributes: false,
    removeNSPrefix: true,
    parseTagValue: false,
    parseAttributeValue: false,
    processEntities: false,
    htmlEntities: false,
    trimValues: true,
  });

  let parsed: XmlNode;
  try {
    parsed = node(parser.parse(xml));
  } catch (err: unknown) {
    throw new XmlIngestError(
      "ERR_XML_MALFORMED",
      err instanceof Error ? err.message : String(err),
    );
  }

  const rootName = [
    "FacturaElectronica",
    "TiqueteElectronico",
    "NotaCreditoElectronica",
    "NotaDebitoElectronica",
  ].find((candidate) => candidate in parsed);
  if (!rootName) {
    throw new XmlIngestError(
      "ERR_XML_NOT_INVOICE",
      "raíz distinta de un comprobante electrónico",
    );
  }
  const root = node(parsed[rootName]);

  const clave = text(root["Clave"]);
  if (!clave || !/^\d{50}$/.test(clave)) {
    throw new XmlIngestError("ERR_XML_INVALID_SCHEMA", "Clave inválida");
  }

  const emisorNode = node(root["Emisor"]);
  const receptorNode = node(root["Receptor"]);
  const emisorId = node(emisorNode["Identificacion"]);
  const receptorId = node(receptorNode["Identificacion"]);

  const lineas = asArray(
    node(root["DetalleServicio"])["LineaDetalle"] as XmlNode | XmlNode[] | undefined,
  ).map((line, index) => {
    const impuestos = asArray(
      node(line["Impuesto"]) as XmlNode | XmlNode[] | undefined,
    ).map((imp) => ({
      codigo: text(imp["Codigo"]) ?? "01",
      tarifa: text(imp["Tarifa"]) ?? "0",
      monto: text(imp["Monto"]) ?? "0",
    }));
    return {
      numeroLinea: Number(text(line["NumeroLinea"]) ?? index + 1),
      codigoCabys: text(line["CodigoCABYS"]) ?? text(line["CodigoCabys"]),
      cantidad: text(line["Cantidad"]) ?? "0",
      precioUnitario: text(line["PrecioUnitario"]) ?? "0",
      montoTotal: text(line["MontoTotal"]) ?? "0",
      montoTotalLinea: text(line["MontoTotalLinea"]),
      tieneDescuento: line["Descuento"] !== undefined,
      impuesto: impuestos,
    };
  });

  const resumenNode = node(root["ResumenFactura"]);
  const monedaNode = node(resumenNode["CodigoTipoMoneda"]);
  // En 4.4 FechaEmision es hijo directo de la raíz; el fallback tolera
  // documentos de prueba que la anidan en ResumenFactura.
  const fechaEmisionRaw = text(root["FechaEmision"]) ?? text(resumenNode["FechaEmision"]);

  const candidate = {
    clave,
    tipoComprobante: mapTipoComprobante(text(root["CodigoTipoComprobante"]), rootName),
    feVersion,
    rootElement: rootName,
    fechaEmision: fechaEmisionRaw ? normalizeFechaEmision(fechaEmisionRaw) : "",
    emisor: {
      nombre: text(emisorNode["Nombre"]) ?? "",
      tipoIdentificacion: text(emisorId["Tipo"]) ?? "",
      numeroIdentificacion: text(emisorId["Numero"]) ?? "",
    },
    receptor: {
      nombre: text(receptorNode["Nombre"]) ?? "",
      tipoIdentificacion: text(receptorId["Tipo"]) ?? "",
      numeroIdentificacion: text(receptorId["Numero"]) ?? "",
    },
    lineas,
    resumen: {
      codigoMoneda: text(monedaNode["CodigoMoneda"]) ?? "CRC",
      tipoCambio: text(monedaNode["TipoCambio"]),
      totalVentaNeta: text(resumenNode["TotalVentaNeta"]) ?? "0",
      totalImpuesto: text(resumenNode["TotalImpuesto"]) ?? "0",
      totalGravado: text(resumenNode["TotalGravado"]),
      totalExento: text(resumenNode["TotalExento"]),
      totalComprobante: text(resumenNode["TotalComprobante"]) ?? "0",
    },
    xmlSha256: sha256Hex(xml),
    verifiedSignature: null,
  };

  const result = ParsedInvoiceSchema.safeParse(candidate);
  if (!result.success) {
    throw new XmlIngestError(
      "ERR_XML_INVALID_SCHEMA",
      result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "),
    );
  }
  return result.data;
}
