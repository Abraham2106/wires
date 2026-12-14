import { describe, expect, it } from "vitest";
import {
  assertSafeXml,
  detectFeVersion,
  parseIncomingInvoice,
  scanSuspiciousContent,
  XmlIngestError,
} from "../src/xml/safe-parse.js";
import { fixtureXml } from "./helpers.js";

describe("parseIncomingInvoice", () => {
  it("parsea la factura 4.4 válida sin perder montos exactos", () => {
    const invoice = parseIncomingInvoice(fixtureXml("synthetic-valid-baseline.xml"));
    expect(invoice.clave).toHaveLength(50);
    expect(invoice.feVersion).toBe("4.4");
    expect(invoice.tipoComprobante).toBe("FE");
    expect(invoice.receptor.numeroIdentificacion).toBe("310123456");
    expect(invoice.lineas).toHaveLength(2);
    expect(invoice.lineas[0]?.montoTotal).toBe("20000.00");
    expect(invoice.resumen.totalComprobante).toBe("28250.00");
    expect(invoice.resumen.codigoMoneda).toBe("CRC");
    expect(invoice.xmlSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(invoice.verifiedSignature).toBeNull();
  });

  it("rechaza DOCTYPE antes de parsear (XXE)", () => {
    const xml = `<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///c:/windows/win.ini">]><FacturaElectronica xmlns="https://cdn.comprobantelectronico.go.cr/xml-schemas/v4.4/facturaElectronica"><Clave>${"1".repeat(50)}</Clave></FacturaElectronica>`;
    expect(() => assertSafeXml(xml)).toThrow(XmlIngestError);
    expect(() => parseIncomingInvoice(xml)).toThrow(/DOCTYPE|ENTITY/);
  });

  it("rechaza XML mal formado", () => {
    expect(() =>
      parseIncomingInvoice("<FacturaElectronica><Clave>123</FacturaElectronica>"),
    ).toThrow(/mal formado/);
  });

  it("rechaza respuestas de Hacienda como si fueran facturas", () => {
    const xml = `<MensajeHacienda xmlns="https://cdn.comprobantelectronico.go.cr/xml-schemas/v4.4/mensajeHacienda"><Clave>${"1".repeat(50)}</Clave></MensajeHacienda>`;
    expect(() => parseIncomingInvoice(xml)).toThrow(/respuesta de Hacienda/);
  });

  it("rechaza estructuras 4.3 para ingesta nueva", () => {
    const xml = `<FacturaElectronica xmlns="https://cdn.comprobantelectronico.go.cr/xml-schemas/v4.3/facturaElectronica"><Clave>${"1".repeat(50)}</Clave></FacturaElectronica>`;
    expect(() => parseIncomingInvoice(xml)).toThrow(/4\.3/);
  });

  it("detecta versión y tamaño", () => {
    expect(detectFeVersion('<x xmlns="https://cdn.comprobantelectronico.go.cr/xml-schemas/v4.4/facturaElectronica"/>')).toBe("4.4");
    expect(() => assertSafeXml("a".repeat(2 * 1024 * 1024 + 1))).toThrow(/supera el máximo/);
  });
});

describe("scanSuspiciousContent", () => {
  it("marca instrucciones escondidas como dato hostil, sin obedecerlas", () => {
    const flags = scanSuspiciousContent(
      fixtureXml("synthetic-injected-instructions.xml"),
    );
    expect(flags).toContain("SUSPECTED_PROMPT_INJECTION");
  });

  it("no marca una factura normal", () => {
    expect(scanSuspiciousContent(fixtureXml("synthetic-valid-baseline.xml"))).toEqual([]);
  });
});
