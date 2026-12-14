import { readFileSync } from "node:fs";
import type { WiresPorts } from "../src/ports.js";

export function fixturePath(name: string): URL {
  return new URL(`../../../evals/wires/synthetic/${name}`, import.meta.url);
}

export function fixtureXml(name: string): string {
  return readFileSync(fixturePath(name), "utf8");
}

export const PYME_CEDULA = "310123456";
export const TENANT_ID = "11111111-1111-4111-8111-111111111111";

export type PortOverrides = {
  signatureValid?: boolean;
  haciendaThrows?: boolean;
  haciendaEstado?: "aceptada" | "rechazada" | "no_encontrada" | "error";
  taxpayer?: { nombre: string; activo: boolean } | null;
  duplicate?: boolean;
  businessDaysRemaining?: number;
  cabys?: { descripcion: string; impuesto: number } | null;
  ledger?: { cuenta: string; motivo: string } | null;
};

export function makePorts(overrides: PortOverrides = {}): WiresPorts {
  const auditEvents: unknown[] = [];
  return {
    signatures: {
      async verify() {
        return { valid: overrides.signatureValid ?? true };
      },
    },
    haciendaStatus: {
      async consultStatus() {
        if (overrides.haciendaThrows === true) {
          throw new Error("Hacienda no responde (timeout)");
        }
        return { estado: overrides.haciendaEstado ?? "aceptada" };
      },
    },
    taxpayer: {
      async lookupTaxpayer() {
        return overrides.taxpayer === undefined
          ? { nombre: "Ferretería Los Patitos S.A.", activo: true }
          : overrides.taxpayer;
      },
    },
    cabys: {
      async lookup() {
        return overrides.cabys === undefined
          ? { descripcion: "Tornillos de acero", impuesto: 13 }
          : overrides.cabys;
      },
    },
    deadline: {
      deadlineFor(fechaEmision: Date) {
        return new Date(fechaEmision.getTime() + 10 * 24 * 60 * 60 * 1000);
      },
      businessDaysRemaining() {
        return overrides.businessDaysRemaining ?? 3;
      },
    },
    duplicates: {
      async exists() {
        return overrides.duplicate ?? false;
      },
    },
    clock: {
      now() {
        return new Date("2026-12-14T15:00:00.000Z");
      },
    },
    ledger: {
      async suggestAccount() {
        return overrides.ledger === undefined
          ? { cuenta: "6-1-01", motivo: "proveedor recurrente" }
          : overrides.ledger;
      },
    },
    audit: {
      async append(draft) {
        auditEvents.push(draft);
        return {
          id: "22222222-2222-4222-8222-222222222222",
          ...draft,
          prevHash: null,
          eventHash: "a".repeat(64),
        };
      },
    },
  };
}
