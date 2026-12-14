import { describe, expect, it } from "vitest";
import {
  formatCrIdentification,
  isCrIdentification,
  normalizeCrIdentification,
} from "../src/cr-id.js";

describe("normalizeCrIdentification", () => {
  it("acepta y normaliza una cédula jurídica alfanumérica", () => {
    expect(normalizeCrIdentification("3-101-A00001")).toBe("3101A00001");
  });

  it("normaliza una cédula física de 9 dígitos", () => {
    expect(normalizeCrIdentification("1-2345-6789")).toBe("123456789");
  });

  it("acepta un DIMEX de 12 dígitos", () => {
    expect(normalizeCrIdentification("155512345678")).toBe("155512345678");
  });

  it("normaliza una cédula jurídica numérica", () => {
    expect(normalizeCrIdentification("3-101-123456")).toBe("3101123456");
  });

  it("descarta separadores y pasa las letras a mayúsculas", () => {
    expect(normalizeCrIdentification("3 101 a00001")).toBe("3101A00001");
  });

  it("rechaza entradas inválidas", () => {
    expect(normalizeCrIdentification("abc")).toBeNull();
    expect(normalizeCrIdentification("")).toBeNull();
    expect(normalizeCrIdentification("12")).toBeNull();
  });

  it("rechaza formas alfanuméricas fuera de la estructura 4.4", () => {
    // 4 dígitos + 4 caracteres: por debajo del mínimo alfanumérico (5).
    expect(normalizeCrIdentification("3-101-A000")).toBeNull();
    // Debe iniciar con 4 dígitos.
    expect(normalizeCrIdentification("A-101-123456")).toBeNull();
    // 13 dígitos: excede el máximo numérico.
    expect(normalizeCrIdentification("1234567890123")).toBeNull();
  });

  it("documenta el comportamiento actual de '3-101-A0000!': se acepta", () => {
    // El '!' se descarta como separador y "3101A0000" cumple
    // ^\d{4}[A-Z0-9]{5,6}$ (4 dígitos + 5 alfanuméricos), así que NO es null.
    expect(normalizeCrIdentification("3-101-A0000!")).toBe("3101A0000");
  });
});

describe("isCrIdentification", () => {
  it("acepta cédulas válidas con o sin separadores", () => {
    expect(isCrIdentification("3-101-A00001")).toBe(true);
    expect(isCrIdentification("1-2345-6789")).toBe(true);
    expect(isCrIdentification("155512345678")).toBe(true);
    expect(isCrIdentification("3-101-123456")).toBe(true);
  });

  it("rechaza entradas inválidas", () => {
    expect(isCrIdentification("abc")).toBe(false);
    expect(isCrIdentification("")).toBe(false);
    expect(isCrIdentification("12")).toBe(false);
  });
});

describe("formatCrIdentification", () => {
  it("formatea una cédula física de 9 dígitos", () => {
    expect(formatCrIdentification("123456789")).toBe("1-2345-6789");
    expect(formatCrIdentification("1-2345-6789")).toBe("1-2345-6789");
  });

  it("formatea cédulas de 10 o más caracteres", () => {
    expect(formatCrIdentification("3101123456")).toBe("3-101-123456");
    expect(formatCrIdentification("3101A00001")).toBe("3-101-A00001");
    expect(formatCrIdentification("155512345678")).toBe("1-555-12345678");
  });

  it("devuelve la entrada recortada cuando no es válida", () => {
    expect(formatCrIdentification("  abc  ")).toBe("abc");
  });
});
