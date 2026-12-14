import { describe, expect, it } from "vitest";
import {
  addBusinessDays,
  businessDaysBetween,
  businessDaysRemaining,
  deadlineFor,
  getObservedHolidaysForYear,
} from "../src/deadline.js";

/**
 * Medianoche de Costa Rica (UTC-6) para un día civil; `month` es 1-based.
 * Se construye en UTC para que la prueba dé igual en cualquier zona horaria.
 */
function d(year: number, month: number, day: number): Date {
  return new Date(Date.UTC(year, month - 1, day, 6));
}

describe("addBusinessDays", () => {
  it("cruza el fin de semana", () => {
    // Viernes 14 mar 2025 -> lunes 17.
    expect(addBusinessDays(d(2025, 3, 14), 1)).toEqual(d(2025, 3, 17));
  });

  it("cruza el fin de mes", () => {
    // Viernes 31 ene 2025 -> lunes 3 feb.
    expect(addBusinessDays(d(2025, 1, 31), 1)).toEqual(d(2025, 2, 3));
  });

  it("cruza el fin de año", () => {
    // Martes 30 dic 2025: 31 dic (1), 1 ene (2), 2 ene (3).
    expect(addBusinessDays(d(2025, 12, 30), 3)).toEqual(d(2026, 1, 2));
  });

  it("salta un feriado que cae entre medio", () => {
    const holidays = new Set(["2025-03-17"]);
    expect(addBusinessDays(d(2025, 3, 14), 1, holidays)).toEqual(d(2025, 3, 18));
  });

  it("con 0 días se ajusta al siguiente día hábil", () => {
    // Sábado -> lunes.
    expect(addBusinessDays(d(2025, 3, 15), 0)).toEqual(d(2025, 3, 17));
    // Viernes feriado -> lunes.
    expect(addBusinessDays(d(2025, 3, 14), 0, new Set(["2025-03-14"]))).toEqual(
      d(2025, 3, 17),
    );
  });

  it("ignora la hora y devuelve medianoche de Costa Rica", () => {
    // 14 mar 2025, 18:45 hora de Costa Rica = 15 mar 2025, 00:45 UTC.
    expect(addBusinessDays(new Date(Date.UTC(2025, 2, 15, 0, 45)), 1)).toEqual(
      d(2025, 3, 17),
    );
  });

  it("no muta la fecha de entrada", () => {
    const start = new Date(2025, 2, 14, 8, 30);
    const snapshot = new Date(start);
    addBusinessDays(start, 10);
    expect(start).toEqual(snapshot);
  });
});

describe("deadlineFor", () => {
  it("suma 8 días hábiles", () => {
    // Lunes 3 mar 2025: 4, 5, 6, 7, 10, 11, 12, 13 -> jueves 13.
    expect(deadlineFor(d(2025, 3, 3))).toEqual(d(2025, 3, 13));
  });

  it("respeta feriados", () => {
    const holidays = new Set(["2025-03-04"]);
    expect(deadlineFor(d(2025, 3, 3), holidays)).toEqual(d(2025, 3, 14));
  });

  it("cruza mes y año", () => {
    // Lunes 22 dic 2025 + 8 hábiles (sin feriados) -> jueves 1 ene 2026.
    expect(deadlineFor(d(2025, 12, 22))).toEqual(d(2026, 1, 1));
  });

  it("no muta la fecha de emisión", () => {
    const emission = new Date(2025, 11, 22, 16, 0);
    const snapshot = new Date(emission);
    deadlineFor(emission);
    expect(emission).toEqual(snapshot);
  });
});

describe("businessDaysBetween", () => {
  it("excluye el día inicial e incluye el final", () => {
    // Viernes 14 -> lunes 17: solo cuenta el lunes.
    expect(businessDaysBetween(d(2025, 3, 14), d(2025, 3, 17))).toBe(1);
  });

  it("devuelve 0 para el mismo día", () => {
    expect(businessDaysBetween(d(2025, 3, 17), d(2025, 3, 17))).toBe(0);
  });

  it("es simétrico al invertir los extremos", () => {
    expect(businessDaysBetween(d(2025, 3, 14), d(2025, 3, 24))).toBe(6);
    expect(businessDaysBetween(d(2025, 3, 24), d(2025, 3, 14))).toBe(-6);
  });

  it("cruza mes y año", () => {
    // Miércoles 31 dic 2025 -> viernes 2 ene 2026: jueves 1 y viernes 2.
    expect(businessDaysBetween(d(2025, 12, 31), d(2026, 1, 2))).toBe(2);
  });

  it("descuenta feriados", () => {
    // Viernes 14 -> martes 18 con el lunes 17 feriado: solo el martes.
    expect(
      businessDaysBetween(d(2025, 3, 14), d(2025, 3, 18), new Set(["2025-03-17"])),
    ).toBe(1);
  });

  it("no muta las fechas de entrada", () => {
    const from = new Date(2025, 11, 31, 23, 59);
    const to = new Date(2026, 0, 2, 1, 0);
    const fromSnapshot = new Date(from);
    const toSnapshot = new Date(to);
    businessDaysBetween(from, to);
    expect(from).toEqual(fromSnapshot);
    expect(to).toEqual(toSnapshot);
  });
});

describe("businessDaysRemaining", () => {
  it("es 0 en la fecha exacta de vencimiento", () => {
    expect(businessDaysRemaining(d(2025, 3, 17), d(2025, 3, 17))).toBe(0);
  });

  it("cuenta los días hábiles que faltan", () => {
    // Vence lunes 17, hoy viernes 14: queda el lunes.
    expect(businessDaysRemaining(d(2025, 3, 17), d(2025, 3, 14))).toBe(1);
  });

  it("descuenta feriados", () => {
    const holidays = new Set(["2025-03-17"]);
    expect(businessDaysRemaining(d(2025, 3, 18), d(2025, 3, 14), holidays)).toBe(
      1,
    );
  });

  it("es negativo cuando ya venció", () => {
    expect(businessDaysRemaining(d(2025, 3, 14), d(2025, 3, 17))).toBe(-1);
    expect(businessDaysRemaining(d(2025, 3, 14), d(2025, 3, 25))).toBeLessThan(0);
  });

  it("no muta las fechas de entrada", () => {
    const deadline = new Date(2025, 2, 17, 12);
    const now = new Date(2025, 2, 14, 9);
    const deadlineSnapshot = new Date(deadline);
    const nowSnapshot = new Date(now);
    businessDaysRemaining(deadline, now);
    expect(deadline).toEqual(deadlineSnapshot);
    expect(now).toEqual(nowSnapshot);
  });
});

describe("getObservedHolidaysForYear", () => {
  it("incluye los feriados fijos de Costa Rica", () => {
    const holidays = getObservedHolidaysForYear(2025);
    for (const key of [
      "2025-01-01",
      "2025-04-11",
      "2025-05-01",
      "2025-07-25",
      "2025-08-02",
      "2025-08-15",
      "2025-09-15",
      "2025-11-02",
      "2025-12-25",
    ]) {
      expect(holidays.has(key)).toBe(true);
    }
  });

  it("calcula el Viernes Santo con Pascua", () => {
    expect(getObservedHolidaysForYear(2024).has("2024-03-29")).toBe(true);
    expect(getObservedHolidaysForYear(2025).has("2025-04-18")).toBe(true);
    expect(getObservedHolidaysForYear(2026).has("2026-04-03")).toBe(true);
  });

  it("solo contiene fechas del año pedido", () => {
    for (const key of getObservedHolidaysForYear(2025)) {
      expect(key.startsWith("2025-")).toBe(true);
    }
  });

  it("se integra con el cálculo de vencimientos", () => {
    const holidays = getObservedHolidaysForYear(2025);
    // Jueves 17 abr 2025 + 1 hábil: el viernes 18 es Viernes Santo -> lunes 21.
    expect(addBusinessDays(d(2025, 4, 17), 1, holidays)).toEqual(d(2025, 4, 21));
  });
});
