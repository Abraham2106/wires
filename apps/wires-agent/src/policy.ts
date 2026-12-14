/**
 * Lista de campos permitidos por herramienta: el modelo nunca ve el correo
 * completo ni el XML crudo. Negar por defecto, igual que warden.
 */
export const ALLOWED_FIELDS_BY_TOOL = {
  "invoice.get": [
    "documentId",
    "estado",
    "fechaEmision",
    "resumen",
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
  if (!Object.hasOwn(ALLOWED_FIELDS_BY_TOOL, tool)) return {};
  const allowed = ALLOWED_FIELDS_BY_TOOL[tool];
  const out: Record<string, unknown> = {};
  for (const field of allowed) {
    if (!Object.hasOwn(payload, field)) continue;
    const value = payload[field];
    if (field === "resumen") {
      if (!isRecord(value)) continue;
      out[field] = pickScalars(value, [
        "totalVentaNeta", "totalImpuesto", "totalComprobante", "codigoMoneda",
      ]);
    } else if (field === "reglas") {
      if (!Array.isArray(value)) continue;
      out[field] = value.filter(isRecord).map((rule) => pickScalars(rule, ["regla", "ok"]));
    } else if (isScalar(value)) {
      out[field] = value;
    }
  }
  return out;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isScalar(value: unknown): boolean {
  return value === null || ["string", "boolean", "number"].includes(typeof value);
}

function pickScalars(record: Record<string, unknown>, keys: readonly string[]) {
  return Object.fromEntries(
    keys.filter((key) => Object.hasOwn(record, key) && isScalar(record[key]))
      .map((key) => [key, record[key]]),
  );
}
