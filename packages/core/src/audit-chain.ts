import { randomUUID } from "node:crypto";
import { sha256CanonicalJson } from "./hash.js";
import type { AuditEvent, AuditEventInput } from "./schemas/audit.js";

/**
 * Calcula el hash encadenado de un evento de auditoría.
 *
 * El `eventHash` no forma parte del contenido hasheado, pero `prevHash` sí:
 * alterar el enlace con el evento anterior invalida la cadena.
 */
export function hashAuditEvent(event: Omit<AuditEvent, "eventHash">): string {
  return sha256CanonicalJson(event);
}

/**
 * Agrega un evento al final de la cadena: enlaza con el hash del anterior
 * (o `null` si es el primero) y calcula su propio `eventHash`.
 */
export function appendAuditEvent(
  previous: AuditEvent | null,
  draft: AuditEventInput & { creadoEn: string },
): AuditEvent {
  const base: Omit<AuditEvent, "eventHash"> = {
    ...draft,
    id: randomUUID(),
    prevHash: previous?.eventHash ?? null,
  };
  return { ...base, eventHash: hashAuditEvent(base) };
}

/**
 * Verifica la cadena en orden: el primer evento debe abrir con `prevHash`
 * `null`, cada `prevHash` debe coincidir con el `eventHash` anterior y cada
 * `eventHash` debe coincidir con el contenido recalculado del evento.
 */
export function verifyAuditChain(
  events: readonly AuditEvent[],
): { ok: true } | { ok: false; index: number; reason: string } {
  let previousHash: string | null = null;

  for (const [index, event] of events.entries()) {
    if (event.prevHash !== previousHash) {
      return {
        ok: false,
        index,
        reason:
          index === 0
            ? "el primer evento debe tener prevHash null"
            : "prevHash no coincide con el eventHash del evento anterior",
      };
    }

    const { eventHash, ...withoutHash } = event;
    if (hashAuditEvent(withoutHash) !== eventHash) {
      return {
        ok: false,
        index,
        reason: "eventHash no coincide con el contenido recalculado del evento",
      };
    }

    previousHash = eventHash;
  }

  return { ok: true };
}
