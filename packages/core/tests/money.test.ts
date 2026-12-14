import { describe, expect, it } from "vitest";
import {
  FISCAL_MINOR_SCALE,
  MoneySchema,
  addFiscalAmounts,
  addMoney,
  equalsMoney,
  parseCrMoney,
  subMoney,
} from "../src/money.js";

function crc(amountMinor: bigint) {
  return { amountMinor, currency: "CRC" as const };
}

describe("parseCrMoney", () => {
  it("parsea montos CRC con 2 decimales a centavos", () => {
    expect(parseCrMoney("1234.56")).toEqual(crc(123456n));
    expect(parseCrMoney("0.05")).toEqual(crc(5n));
    expect(parseCrMoney("10")).toEqual(crc(1000n));
    expect(parseCrMoney("10.5")).toEqual(crc(1050n));
  });

  it("acepta USD explícito, negativos y espacios alrededor", () => {
    expect(parseCrMoney("99.99", "USD")).toEqual({
      currency: "USD",
      amountMinor: 9999n,
    });
    expect(parseCrMoney("-12.34")).toEqual(crc(-1234n));
    expect(parseCrMoney(" 7.10 ")).toEqual(crc(710n));
  });

  it("parsea en escala fiscal de 5 decimales", () => {
    expect(FISCAL_MINOR_SCALE).toBe(100_000n);
    expect(parseCrMoney("1.23456", "CRC", FISCAL_MINOR_SCALE)).toEqual(
      crc(123456n),
    );
    expect(
      parseCrMoney("0.00001", "CRC", FISCAL_MINOR_SCALE).amountMinor,
    ).toBe(1n);
    expect(parseCrMoney("2", "CRC", FISCAL_MINOR_SCALE).amountMinor).toBe(
      200_000n,
    );
  });

  it("lanza si hay demasiados decimales para la escala", () => {
    expect(() => parseCrMoney("1.234")).toThrow(/too many decimal places/);
    expect(() =>
      parseCrMoney("1.234567", "CRC", FISCAL_MINOR_SCALE),
    ).toThrow(/too many decimal places/);
  });

  it("lanza con un formato decimal inválido", () => {
    expect(() => parseCrMoney("abc")).toThrow(/invalid money decimal/);
    expect(() => parseCrMoney("1.2.3")).toThrow(/invalid money decimal/);
    expect(() => parseCrMoney("")).toThrow(/invalid money decimal/);
    expect(() => parseCrMoney("1,50")).toThrow(/invalid money decimal/);
  });

  it("MoneySchema rechaza monedas inválidas", () => {
    expect(
      MoneySchema.safeParse({ amountMinor: 100n, currency: "EUR" }).success,
    ).toBe(false);
    expect(
      MoneySchema.safeParse({ amountMinor: 100n, currency: "CRC" }).success,
    ).toBe(true);
  });
});

describe("addMoney / subMoney / equalsMoney", () => {
  it("suma y resta montos de la misma moneda", () => {
    expect(addMoney(crc(1250n), crc(750n))).toEqual(crc(2000n));
    expect(subMoney(crc(2000n), crc(750n))).toEqual(crc(1250n));
  });

  it("lanza al mezclar monedas en suma o resta", () => {
    const usd = { amountMinor: 100n, currency: "USD" as const };
    expect(() => addMoney(crc(100n), usd)).toThrow(/currency mismatch/);
    expect(() => subMoney(usd, crc(100n))).toThrow(/currency mismatch/);
  });

  it("equalsMoney compara moneda y monto", () => {
    expect(equalsMoney(crc(500n), crc(500n))).toBe(true);
    expect(equalsMoney(crc(500n), crc(501n))).toBe(false);
    expect(
      equalsMoney(crc(500n), { amountMinor: 500n, currency: "USD" }),
    ).toBe(false);
  });
});

describe("addFiscalAmounts", () => {
  it("suma exacta sin error de coma flotante", () => {
    // En float, 0.1 + 0.2 === 0.30000000000000004.
    expect(addFiscalAmounts(["0.1", "0.2"])).toBe(30_000n);
    expect(addFiscalAmounts(["0.00001", "0.00002"])).toBe(3n);
    expect(addFiscalAmounts(["100.00001", "0.00001"])).toBe(10_000_002n);
  });

  it("suma listas largas de forma exacta y admite negativos", () => {
    const items = Array.from({ length: 1000 }, () => "0.00001");
    expect(addFiscalAmounts(items)).toBe(1000n);
    expect(addFiscalAmounts(["1.5", "-0.5"])).toBe(100_000n);
    expect(addFiscalAmounts([])).toBe(0n);
  });
});
