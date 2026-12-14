/**
 * Identificación costarricense.
 *
 * Adaptado de `quimera/packages/core/src/cr-id.ts` y corregido para la
 * estructura 4.4 de Hacienda: la cédula jurídica puede ser alfanumérica
 * (por ejemplo `3-101-A00001`). La versión original descartaba todo lo que no
 * fuera dígito y exigía `^\d{9,12}$`, lo que rompía esas cédulas.
 */

/** Cédulas numéricas: física (9), jurídica (10), DIMEX (11–12), extranjera (10–12). */
const CR_ID_NUMERIC_RE = /^\d{9,12}$/;

/**
 * Estructura 4.4: tipo (1 dígito) + clase (3 dígitos) + secuencia alfanumérica.
 * El ejemplo del comunicado de Hacienda es `3-101-A00001`.
 */
const CR_ID_ALNUM_LEGAL_RE = /^\d{4}[A-Z0-9]{5,6}$/;

const CR_ID_KEEP_RE = /[^0-9A-Za-z]/g;

/**
 * Normaliza una identificación costarricense: quita separadores, pasa a
 * mayúsculas y conserva dígitos y letras. Retorna `null` si no es válida.
 */
export function normalizeCrIdentification(input: string): string | null {
  const normalized = input.replace(CR_ID_KEEP_RE, "").toUpperCase();
  if (CR_ID_NUMERIC_RE.test(normalized)) {
    return normalized;
  }
  if (CR_ID_ALNUM_LEGAL_RE.test(normalized)) {
    return normalized;
  }
  return null;
}

export function isCrIdentification(input: string): boolean {
  return normalizeCrIdentification(input) !== null;
}

/** Formatea una cédula ya normalizada con guiones cuando la longitud lo permite. */
export function formatCrIdentification(input: string): string {
  const normalized = normalizeCrIdentification(input);
  if (normalized === null) {
    return input.trim();
  }
  if (/^\d{9}$/.test(normalized)) {
    return `${normalized.slice(0, 1)}-${normalized.slice(1, 5)}-${normalized.slice(5)}`;
  }
  if (normalized.length >= 10) {
    return `${normalized.slice(0, 1)}-${normalized.slice(1, 4)}-${normalized.slice(4)}`;
  }
  return normalized;
}
