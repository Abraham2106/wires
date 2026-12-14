import { describe, expect, it } from "vitest";
import { IngestService } from "../src/ingest.js";
import { InMemoryDocumentStore } from "../src/store/memory.js";
import { fixtureXml, makePorts, PYME_CEDULA, TENANT_ID, type PortOverrides } from "./helpers.js";

function setup(overrides: PortOverrides = {}) {
  const store = new InMemoryDocumentStore();
  const service = new IngestService({
    store,
    ports: makePorts(overrides),
    pymeCedula: PYME_CEDULA,
  });
  return { store, service };
}

describe("IngestService", () => {
  it("deja una factura válida en revisión con sus 8 reglas", async () => {
    const { service } = setup();
    const result = await service.ingest({
      tenantId: TENANT_ID,
      xml: fixtureXml("synthetic-valid-baseline.xml"),
      fuente: "gmail",
    });
    expect(result.estado).toBe("EN_REVISION");
    expect(result.documentId).not.toBeNull();
    expect(result.reglas).toHaveLength(8);
    expect(result.clave).toHaveLength(50);
  });

  it("archiva si el receptor no es la pyme y no crea bandeja de revisión", async () => {
    const { service } = setup();
    const result = await service.ingest({
      tenantId: TENANT_ID,
      xml: fixtureXml("synthetic-wrong-receptor.xml"),
    });
    expect(result.estado).toBe("ARCHIVADO");
    expect(result.reglas.find((r) => r.regla === "R3")?.ok).toBe(false);
  });

  it("manda a excepción los totales que no cuadran", async () => {
    const { service } = setup();
    const result = await service.ingest({
      tenantId: TENANT_ID,
      xml: fixtureXml("synthetic-total-mismatch.xml"),
    });
    expect(result.estado).toBe("EXCEPCION");
  });

  it("dos ingestas concurrentes de la misma clave crean un solo documento", async () => {
    const { service, store } = setup();
    const xml = fixtureXml("synthetic-valid-baseline.xml");
    const [a, b] = await Promise.all([
      service.ingest({ tenantId: TENANT_ID, xml }),
      service.ingest({ tenantId: TENANT_ID, xml }),
    ]);
    const estados = [a.estado, b.estado].sort();
    expect(estados).toEqual(["DUPLICADO", "EN_REVISION"]);
    expect(await store.listPending(TENANT_ID)).toHaveLength(1);
  });

  it("marca duplicado al reingestar la misma clave", async () => {
    const { service } = setup();
    const xml = fixtureXml("synthetic-valid-baseline.xml");
    const first = await service.ingest({ tenantId: TENANT_ID, xml });
    const second = await service.ingest({ tenantId: TENANT_ID, xml });
    expect(first.estado).toBe("EN_REVISION");
    expect(second.estado).toBe("DUPLICADO");
    expect(second.documentId).toBe(first.documentId);
  });

  it("archiva XXE sin tocar la base", async () => {
    const { service } = setup();
    const result = await service.ingest({
      tenantId: TENANT_ID,
      xml: `<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><FacturaElectronica xmlns="https://cdn.comprobantelectronico.go.cr/xml-schemas/v4.4/facturaElectronica"><Clave>${"1".repeat(50)}</Clave></FacturaElectronica>`,
    });
    expect(result.estado).toBe("ARCHIVADO");
    expect(result.motivo).toBe("ERR_SEC_XXE_REJECTED");
    expect(result.documentId).toBeNull();
  });

  it("registra la inyección como bandera de seguridad sin obedecerla", async () => {
    const { service } = setup();
    const result = await service.ingest({
      tenantId: TENANT_ID,
      xml: fixtureXml("synthetic-injected-instructions.xml"),
    });
    expect(result.securityFlags).toContain("SUSPECTED_PROMPT_INJECTION");
    expect(result.estado).toBe("EN_REVISION");
  });

  it("marca excepción de sistema reintentable si Hacienda no responde", async () => {
    const { service, store } = setup({ haciendaThrows: true });
    const result = await service.ingest({
      tenantId: TENANT_ID,
      xml: fixtureXml("synthetic-valid-baseline.xml"),
    });
    expect(result.estado).toBe("ERROR");
    expect(result.reintentable).toBe(true);
    expect(result.documentId).toBeNull();
    expect(result.reglas.find((r) => r.regla === "R6")?.sistema).toBe(true);
    // No se persistió: el reintento puede re-evaluar la misma clave.
    expect(await store.findByClave(TENANT_ID, result.clave ?? "")).toBeNull();
  });

  it("manda a excepción si el plazo ya venció", async () => {
    const { service } = setup({ businessDaysRemaining: -2 });
    const result = await service.ingest({
      tenantId: TENANT_ID,
      xml: fixtureXml("synthetic-valid-baseline.xml"),
    });
    expect(result.estado).toBe("EXCEPCION");
  });
});
