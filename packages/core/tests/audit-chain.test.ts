import { describe, expect, it } from "vitest";
import {
  appendAuditEvent,
  hashAuditEvent,
  verifyAuditChain,
} from "../src/audit-chain.js";
import type { AuditEvent, AuditEventInput } from "../src/schemas/audit.js";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const DOCUMENT_ID = "22222222-2222-4222-8222-222222222222";

type Draft = AuditEventInput & { creadoEn: string };

function draft(overrides: Partial<Draft> = {}): Draft {
  return {
    tenantId: TENANT_ID,
    documentId: DOCUMENT_ID,
    tipo: "DOCUMENT_RECEIVED",
    actorType: "SYSTEM",
    actorId: "system:test",
    payloadRedactado: { archivo: "factura.xml" },
    creadoEn: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function buildChain(length = 3): AuditEvent[] {
  const events: AuditEvent[] = [];
  let previous: AuditEvent | null = null;
  for (let index = 0; index < length; index += 1) {
    previous = appendAuditEvent(
      previous,
      draft({
        actorId: `actor-${index}`,
        creadoEn: `2026-01-01T00:00:0${index}.000Z`,
      }),
    );
    events.push(previous);
  }
  return events;
}

function eventAt(events: readonly AuditEvent[], index: number): AuditEvent {
  const event = events[index];
  if (event === undefined) {
    throw new Error(`falta el evento en el índice ${index}`);
  }
  return event;
}

function withoutEventHash(event: AuditEvent): Omit<AuditEvent, "eventHash"> {
  const { eventHash: _eventHash, ...rest } = event;
  return rest;
}

function expectFailure(
  result: ReturnType<typeof verifyAuditChain>,
  index: number,
  reason: RegExp,
): void {
  expect(result.ok).toBe(false);
  if (result.ok) {
    throw new Error("se esperaba una cadena inválida");
  }
  expect(result.index).toBe(index);
  expect(result.reason).toMatch(reason);
}

describe("hashAuditEvent", () => {
  it("es determinista y coincide con el eventHash de un evento encadenado", () => {
    const event = eventAt(buildChain(), 0);
    expect(hashAuditEvent(withoutEventHash(event))).toBe(event.eventHash);
    expect(hashAuditEvent(withoutEventHash(event))).toMatch(/^[a-f0-9]{64}$/);
  });

  it("incluye prevHash en el contenido hasheado", () => {
    const first = appendAuditEvent(null, draft());
    const second = appendAuditEvent(first, draft());
    const base = withoutEventHash(second);
    expect(hashAuditEvent({ ...base, prevHash: null })).not.toBe(
      hashAuditEvent(base),
    );
  });
});

describe("appendAuditEvent", () => {
  it("abre la cadena con prevHash null y un id UUID", () => {
    const event = appendAuditEvent(null, draft());
    expect(event.prevHash).toBeNull();
    expect(event.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(event.eventHash).toBe(hashAuditEvent(withoutEventHash(event)));
  });

  it("enlaza cada evento con el eventHash del anterior", () => {
    const events = buildChain(3);
    expect(eventAt(events, 1).prevHash).toBe(eventAt(events, 0).eventHash);
    expect(eventAt(events, 2).prevHash).toBe(eventAt(events, 1).eventHash);
  });
});

describe("verifyAuditChain", () => {
  it("acepta una cadena vacía", () => {
    expect(verifyAuditChain([])).toEqual({ ok: true });
  });

  it("acepta una cadena válida", () => {
    expect(verifyAuditChain(buildChain(3))).toEqual({ ok: true });
  });

  it("rechaza un evento alterado en su contenido", () => {
    const events = buildChain(3);
    const altered: AuditEvent = {
      ...eventAt(events, 1),
      payloadRedactado: { archivo: "alterado.xml" },
    };
    expectFailure(
      verifyAuditChain([eventAt(events, 0), altered, eventAt(events, 2)]),
      1,
      /eventHash/,
    );
  });

  it("rechaza un evento borrado en medio de la cadena", () => {
    const events = buildChain(3);
    expectFailure(
      verifyAuditChain([eventAt(events, 0), eventAt(events, 2)]),
      1,
      /prevHash/,
    );
  });

  it("rechaza eventos reordenados", () => {
    const events = buildChain(3);
    expectFailure(
      verifyAuditChain([eventAt(events, 0), eventAt(events, 2), eventAt(events, 1)]),
      1,
      /prevHash/,
    );
  });

  it("rechaza una cadena cuyo primer evento tiene prevHash no nulo", () => {
    const events = buildChain(2);
    expectFailure(verifyAuditChain([eventAt(events, 1)]), 0, /primer evento/);
  });
});
