/**
 * Lista de campos permitidos por herramienta: el modelo nunca ve el correo
 * completo ni el XML crudo. Negar por defecto, igual que warden.
 */
export const ALLOWED_FIELDS_BY_TOOL = {
  "invoice.get": [
    "documentId",
    "estado",
    "emisor",
    "receptor",
    "fechaEmision",
    "resumen",
    "lineas",
    "reglas",
    "deadlineAt",
  ],
  "ledger.suggest_account": ["cuenta", "motivo"],
  "cabys.lookup": ["descripcion", "impuesto"],
  "deadline.check": ["deadlineAt", "diasHabilesRestantes"],
} as const satisfies Record<string, readonly string[]>;

export type ToolName = keyof typeof ALLOWED_FIELDS_BY_TOOL;

/** Filtra un payload a los campos permitidos para esa herramienta. */
export function filterAllowedFields(
  tool: ToolName,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  const allowed = ALLOWED_FIELDS_BY_TOOL[tool];
  const out: Record<string, unknown> = {};
  for (const field of allowed) {
    if (field in payload) {
      out[field] = payload[field];
    }
  }
  return out;
}
