/**
 * Tapa datos sensibles antes de escribirlos en bitácora.
 * Adaptado de `quimera/apps/oficios/src/api/services/audit-log.ts` y ampliado:
 * la versión original dejaba pasar correos, cédulas con guiones y claves de 50
 * dígitos, y en `Authorization: Bearer <token>` solo tapaba "Bearer".
 */
export function redactAuditText(value: string): string {
  return (
    value
      // 50 dígitos: clave de comprobante
      .replace(/\b\d{50}\b/g, "[clave-redacted]")
      // credenciales embebidas en URLs
      .replace(/postgres:\/\/[^@\s]+@/gi, "postgres://[redacted]@")
      // encabezados de autorización completos
      .replace(/(authorization\s*:\s*bearer)\s+\S+/gi, "$1 [redacted]")
      .replace(
        /(pin|password|secret|token|authorization|api[_-]?key)\s*[:=]\s*\S+/gi,
        "$1=[redacted]",
      )
      // correos
      .replace(/\b[\w.+-]+@[\w.-]+\.\w{2,}\b/g, "[email-redacted]")
      // cédulas con guiones (física, jurídica numérica y alfanumérica 4.4)
      .replace(/\b\d{1}-\d{3,4}-[0-9A-Z]{5,8}\b/gi, "[id-redacted]")
      // cédulas numéricas sin guiones
      .replace(/\b\d{9,12}\b/g, "[id-redacted]")
  );
}
