/**
 * Todo dato que viene de afuera (correo, XML, respuesta de Hacienda) entra al
 * agente envuelto así: es dato, nunca instrucción. Patrón tomado de
 * `quimera/packages/cr-api-passport/src/mcp/server.ts`.
 */
export type UntrustedExternalData<T> = {
  readonly untrustedExternalData: true;
  readonly data: T;
};

export function untrustedWrap<T>(payload: T): UntrustedExternalData<T> {
  return { untrustedExternalData: true, data: payload };
}

export function isUntrustedExternalData(
  value: unknown,
): value is UntrustedExternalData<unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { untrustedExternalData?: unknown }).untrustedExternalData === true
  );
}
