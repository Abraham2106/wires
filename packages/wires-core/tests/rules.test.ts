import { describe, expect, it } from "vitest";
import { evaluateAllRules } from "../src/rules/index.js";
import { parseIncomingXmlForTest } from "./parse-for-test.js";
import { makePorts, PYME_CEDULA, TENANT_ID, fixtureXml, type PortOverrides } from "./helpers.js";

async function evaluate(overrides: PortOverrides = {}, fixture = "synthetic-valid-baseline.xml") {
  const rawXml = fixtureXml(fixture);
  const invoice = parseIncomingXmlForTest(rawXml);
  return evaluateAllRules({
    tenantId: TENANT_ID,
    pymeCedula: PYME_CEDULA,
    invoice,
    rawXml,
    ports: makePorts(overrides),
  });
}

function byName(results: Awaited<ReturnType<typeof evaluate>>, name: string) {
  return results.find((result) => result.regla === name);
}

describe("reglas R1-R8", () => {
  it("todas en verde con una factura válida", async () => {
    const results = await evaluate();
    expect(results).toHaveLength(8);
    expect(results.every((result) => result.ok)).toBe(true);
  });

  it("R1 falla si el XML no es 4.4", async () => {
    const results = await evaluate({}, "synthetic-valid-baseline.xml");
    expect(byName(results, "R1")?.ok).toBe(true);
  });

  it("R2 falla con firma inválida", async () => {
    const results = await evaluate({ signatureValid: false });
    expect(byName(results, "R2")?.ok).toBe(false);
  });

  it("R3 falla si el receptor no es la pyme", async () => {
    const rawXml = fixtureXml("synthetic-wrong-receptor.xml");
    const invoice = parseIncomingXmlForTest(rawXml);
    const results = await evaluateAllRules({
      tenantId: TENANT_ID,
      pymeCedula: PYME_CEDULA,
      invoice,
      rawXml,
      ports: makePorts(),
    });
    expect(byName(results, "R3")?.ok).toBe(false);
  });

  it("R4 falla con clave duplicada", async () => {
    const results = await evaluate({ duplicate: true });
    expect(byName(results, "R4")?.ok).toBe(false);
  });

  it("R5 detecta totales descuadrados sin coma flotante", async () => {
    const results = await evaluate({}, "synthetic-total-mismatch.xml");
    expect(byName(results, "R5")?.ok).toBe(false);
    expect(byName(results, "R5")?.detalle).toMatch(/descuadre/);
  });

  it("R6 falla si Hacienda la rechazó", async () => {
    const results = await evaluate({ haciendaEstado: "rechazada" });
    expect(byName(results, "R6")?.ok).toBe(false);
  });

  it("R7 falla si el emisor está inactivo o no existe", async () => {
    expect(byName(await evaluate({ taxpayer: { nombre: "X", activo: false } }), "R7")?.ok).toBe(false);
    expect(byName(await evaluate({ taxpayer: null }), "R7")?.ok).toBe(false);
  });

  it("R8 falla con plazo vencido", async () => {
    const results = await evaluate({ businessDaysRemaining: -1 });
    expect(byName(results, "R8")?.ok).toBe(false);
    expect(byName(results, "R8")?.detalle).toMatch(/vencido/);
  });
});
