-- Outbox fiscal: el Mensaje Receptor se encola en la misma transacción que la
-- aprobación y solo se envía si la compuerta sigue válida.
-- La llave dedupe_key = sha256(tenant + clave + tipo) impide doble envío.

CREATE TABLE IF NOT EXISTS wires_fiscal_outbox (
  id uuid PRIMARY KEY,
  dedupe_key text NOT NULL UNIQUE CHECK (dedupe_key ~ '^[a-f0-9]{64}$'),
  tenant_id uuid NOT NULL,
  document_id uuid NOT NULL,
  proposal_id uuid NOT NULL,
  approval_id uuid NOT NULL,
  content_hash text NOT NULL CHECK (content_hash ~ '^[a-f0-9]{64}$'),
  clave text NOT NULL CHECK (clave ~ '^\d{50}$'),
  tipo text NOT NULL DEFAULT 'MENSAJE_RECEPTOR'
    CHECK (tipo IN ('MENSAJE_RECEPTOR')),
  payload_xml text NOT NULL,
  estado text NOT NULL DEFAULT 'PENDIENTE'
    CHECK (estado IN ('PENDIENTE', 'ENVIADO', 'RESPONDIDO', 'INCIERTO', 'CANCELADO')),
  intento integer NOT NULL DEFAULT 0 CHECK (intento >= 0),
  ultimo_error text,
  respuesta_estado text CHECK (respuesta_estado IN ('aceptado', 'rechazado')),
  respuesta_detalle text,
  proximo_intento_at timestamptz,
  creado_en timestamptz NOT NULL,
  actualizado_en timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS wires_fiscal_outbox_pending_idx
  ON wires_fiscal_outbox (estado, creado_en);

-- Un solo ítem activo por documento y tipo.
CREATE UNIQUE INDEX IF NOT EXISTS wires_fiscal_outbox_one_active_idx
  ON wires_fiscal_outbox (document_id, tipo)
  WHERE estado IN ('PENDIENTE', 'ENVIADO', 'INCIERTO');
