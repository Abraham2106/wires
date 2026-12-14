-- Wires · migración inicial del modelo de datos (PostgreSQL 16)
-- Basada en el spec "Cuadra, bot agéntico de facturas" (sección "Tablas en Postgres").
-- Idempotente en lo razonable: todo se crea con IF NOT EXISTS. No borra ni altera nada.
-- Ojo: IF NOT EXISTS no redefine una tabla que ya exista con otro shape; si una
-- migración previa creó alguna de estas tablas distinto, los índices de acá
-- fallarán ruidosamente en vez de aplicar en silencio un esquema incorrecto.
--
-- Convenciones:
--   * Montos en numeric(15,2), nunca float: el redondeo fiscal no perdona.
--   * Hashes SHA-256 en hex minúscula de 64 caracteres, validados por CHECK.
--   * Toda tabla de negocio cuelga de un tenant; el aislamiento entre tenants
--     hoy descansa en FKs e índices, no en RLS (ver nota al final del archivo).
--   * Las claves foráneas son la única fuente de integridad referencial:
--     un documento no puede citar una propuesta aprobada de otro documento.

BEGIN;

-- ---------------------------------------------------------------------------
-- Tenants
-- ---------------------------------------------------------------------------

-- Tabla mínima: solo ancla las FKs y el "clave única por tenant".
-- Nombre, dominio, plan, etc. viven en el sistema de identidad, no acá.
CREATE TABLE IF NOT EXISTS wires_tenants (
  id         uuid PRIMARY KEY,
  slug       text NOT NULL UNIQUE
             CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$'),
  creado_en  timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Documentos (facturas recibidas)
-- Columnas del spec: id, tenant_id, clave (única por tenant), tipo, emisor_id,
-- receptor_id, fecha_emision, total_minor, moneda, xml_sha256, artifact_ref,
-- fuente (gmail|manual), uipath_queue_item_id, deadline_at, estado
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS wires_documents (
  id                    uuid PRIMARY KEY,
  tenant_id             uuid NOT NULL
                        REFERENCES wires_tenants (id) ON DELETE RESTRICT,
  -- Clave de 50 dígitos de Hacienda. Se relaja a 1..50 para admitir el caso
  -- "PDF sin XML" (clave extraída con OCR): R1 exige exactamente 50 dígitos
  -- cuando el documento vino de un XML.
  clave                 text NOT NULL CHECK (clave ~ '^[0-9]{1,50}$'),
  tipo                  text NOT NULL
                        CHECK (tipo IN ('FE', 'TE', 'NC', 'ND', 'FEC', 'FEE', 'OTRO')),
  -- Cédula (normalizada) del emisor y receptor. Alfanumérica 4.4 permitida:
  -- ej. 3-101-A00001 se guarda normalizada como 3101A00001.
  emisor_id             text NOT NULL CHECK (length(emisor_id) BETWEEN 9 AND 20),
  receptor_id           text NOT NULL CHECK (length(receptor_id) BETWEEN 9 AND 20),
  fecha_emision         timestamptz NOT NULL,
  -- Nombre heredado del spec. Se guarda como monto exacto con dos decimales
  -- (numeric, no float) en la moneda indicada: la unidad menor se expresa con
  -- el decimal de la moneda, sin redondeo binario.
  total_minor           numeric(15,2) NOT NULL CHECK (total_minor >= 0),
  moneda                text NOT NULL DEFAULT 'CRC' CHECK (moneda IN ('CRC', 'USD')),
  xml_sha256            text NOT NULL CHECK (xml_sha256 ~ '^[a-f0-9]{64}$'),
  -- Referencia al XML/PDF original (ruta gitignored, objeto de storage, etc.);
  -- nunca se guarda el correo completo ni el adjunto binario en la base.
  artifact_ref          text NOT NULL CHECK (length(artifact_ref) > 0),
  fuente                text NOT NULL CHECK (fuente IN ('gmail', 'manual')),
  uipath_queue_item_id  text,
  -- Plazo de los 8 días hábiles para el Mensaje Receptor (R8 y el vigilante diario).
  deadline_at           timestamptz,
  estado                text NOT NULL DEFAULT 'RECIBIDO'
                        CHECK (estado IN (
                          'RECIBIDO',    -- llegó por /ingest, reglas corriendo
                          'EN_REVISION', -- excepción o PDF de baja confianza
                          'PROPUESTO',   -- hay propuesta congelada con hash
                          'APROBADO',    -- hay aprobación válida para el hash vigente
                          'EJECUTANDO',  -- salida en curso (Hacienda / PAD)
                          'REGISTRADO',  -- fila escrita en el libro de compras
                          'RECHAZADO',   -- rechazado con motivo
                          'ARCHIVADO',   -- no es factura o no aplica
                          'DUPLICADO',   -- R4: la clave ya estaba registrada
                          'EXCEPCION',   -- excepción de negocio o sistema
                          'VENCIDO'      -- pasó el plazo sin Mensaje Receptor
                        )),
  creado_en             timestamptz NOT NULL DEFAULT now()
);

-- R4: una clave de Hacienda solo puede existir una vez por tenant.
CREATE UNIQUE INDEX IF NOT EXISTS wires_documents_tenant_clave_idx
  ON wires_documents (tenant_id, clave);

-- Bandeja por plazo: "list_pending" y el vigilante diario ordenan por deadline_at.
CREATE INDEX IF NOT EXISTS wires_documents_inbox_idx
  ON wires_documents (tenant_id, estado, deadline_at ASC NULLS LAST);

-- El robot busca por el elemento de cola de UiPath cuando reprocesa.
CREATE INDEX IF NOT EXISTS wires_documents_queue_item_idx
  ON wires_documents (uipath_queue_item_id)
  WHERE uipath_queue_item_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Resultados de las reglas R1..R8
-- Columnas del spec: document_id, regla (R1..R8), ok, detalle, evaluado_en
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS wires_rule_results (
  document_id  uuid NOT NULL
               REFERENCES wires_documents (id) ON DELETE CASCADE,
  regla        text NOT NULL CHECK (regla IN ('R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8')),
  ok           boolean NOT NULL,
  detalle      text NOT NULL DEFAULT '',
  evaluado_en  timestamptz NOT NULL DEFAULT now(),
  -- Una sola evaluación por regla y documento: se reevalúa con UPSERT.
  PRIMARY KEY (document_id, regla)
);

-- ---------------------------------------------------------------------------
-- Propuestas (borradores del agente; nunca ejecutan nada por sí mismas)
-- Columnas del spec: id, document_id, version, accion, cuenta_contable, motivo,
-- mensaje_receptor_xml, fila_libro_json, explicacion_agente, modelo_usado,
-- content_hash, creado_en
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS wires_proposals (
  id                   uuid PRIMARY KEY,
  document_id          uuid NOT NULL
                       REFERENCES wires_documents (id) ON DELETE CASCADE,
  version              integer NOT NULL CHECK (version > 0),
  accion               text NOT NULL CHECK (accion IN ('ACCEPT', 'PARTIAL', 'REJECT')),
  cuenta_contable      text NOT NULL CHECK (length(cuenta_contable) BETWEEN 1 AND 64),
  motivo               text NOT NULL CHECK (length(motivo) BETWEEN 3 AND 2000),
  mensaje_receptor_xml text,
  fila_libro_json      jsonb,
  explicacion_agente   text NOT NULL CHECK (length(explicacion_agente) BETWEEN 1 AND 4000),
  modelo_usado         text NOT NULL CHECK (length(modelo_usado) BETWEEN 1 AND 200),
  -- sha256CanonicalJson sobre ProposalContent (acción, cuenta, motivo, XML del
  -- Mensaje Receptor y fila del libro). Es el ancla de la compuerta.
  content_hash         text NOT NULL CHECK (content_hash ~ '^[a-f0-9]{64}$'),
  creado_en            timestamptz NOT NULL DEFAULT now(),
  -- Editar genera una versión nueva; nunca se pisa una versión existente.
  UNIQUE (document_id, version),
  -- El Mensaje Receptor solo tiene sentido si la acción no es REJECT.
  CHECK (accion = 'REJECT' OR mensaje_receptor_xml IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS wires_proposals_document_idx
  ON wires_proposals (document_id, version DESC);

CREATE INDEX IF NOT EXISTS wires_proposals_hash_idx
  ON wires_proposals (content_hash);

-- ---------------------------------------------------------------------------
-- Aprobaciones (la compuerta)
-- Columnas del spec: id, proposal_id, content_hash, decision (approved|rejected),
-- actor, justificacion, decidido_en, valida (bool)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS wires_approvals (
  id            uuid PRIMARY KEY,
  proposal_id   uuid NOT NULL
                REFERENCES wires_proposals (id) ON DELETE RESTRICT,
  content_hash  text NOT NULL CHECK (content_hash ~ '^[a-f0-9]{64}$'),
  decision      text NOT NULL CHECK (decision IN ('approved', 'rejected')),
  actor         text NOT NULL CHECK (length(actor) > 0),
  justificacion text NOT NULL CHECK (length(justificacion) >= 3),
  decidido_en   timestamptz NOT NULL DEFAULT now(),
  valida        boolean NOT NULL DEFAULT false
);

CREATE INDEX IF NOT EXISTS wires_approvals_proposal_idx
  ON wires_approvals (proposal_id, decidido_en DESC);

-- A lo sumo una aprobación válida por propuesta. Una edición de la propuesta
-- cambia su content_hash; el sistema marca valida = false y esta fila deja de
-- autorizar aunque siga existiendo (queda como evidencia histórica).
CREATE UNIQUE INDEX IF NOT EXISTS wires_approvals_one_valid_idx
  ON wires_approvals (proposal_id)
  WHERE valida;

-- ---------------------------------------------------------------------------
-- Ejecuciones (salidas que cuelgan de una aprobación)
-- Columnas del spec: id, approval_id, paso (hacienda|pad), estado, intento,
-- respuesta_ref, pad_run_id, terminado_en
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS wires_executions (
  id             uuid PRIMARY KEY,
  approval_id    uuid NOT NULL
                 REFERENCES wires_approvals (id) ON DELETE RESTRICT,
  paso           text NOT NULL CHECK (paso IN ('hacienda', 'pad')),
  estado         text NOT NULL DEFAULT 'PENDIENTE'
                 CHECK (estado IN (
                   'PENDIENTE', -- esperando turno
                   'EN_CURSO',  -- enviado / lanzado
                   'OK',        -- Hacienda aceptó o PAD escribió la fila
                   'ERROR',     -- falló y no se reintenta solo
                   'CANCELADO'  -- el usuario canceló el diálogo de PAD
                 )),
  intento        integer NOT NULL DEFAULT 1 CHECK (intento BETWEEN 1 AND 3),
  -- Dónde quedó la evidencia de la respuesta: id de comprobante de Hacienda,
  -- ruta del archivo de resultado de Power Automate, etc.
  respuesta_ref  text,
  pad_run_id     text,
  terminado_en   timestamptz,
  creado_en      timestamptz NOT NULL DEFAULT now(),
  -- Una ejecución terminada siempre tiene su timestamp final.
  CHECK (
    (estado IN ('OK', 'ERROR', 'CANCELADO') AND terminado_en IS NOT NULL)
    OR (estado IN ('PENDIENTE', 'EN_CURSO') AND terminado_en IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS wires_executions_approval_idx
  ON wires_executions (approval_id, creado_en DESC);

-- No puede haber dos ejecuciones vivas del mismo paso para la misma aprobación;
-- los reintentos crean filas nuevas con intento mayor.
CREATE UNIQUE INDEX IF NOT EXISTS wires_executions_one_live_idx
  ON wires_executions (approval_id, paso)
  WHERE estado IN ('PENDIENTE', 'EN_CURSO');

-- ---------------------------------------------------------------------------
-- Auditoría encadenada
-- Columnas del spec: id, tenant_id, document_id, tipo, actor (rule|agent|human|robot),
-- payload_redactado, prev_hash, event_hash, creado_en
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS wires_audit_events (
  id                uuid PRIMARY KEY,
  tenant_id         uuid NOT NULL
                    REFERENCES wires_tenants (id) ON DELETE RESTRICT,
  document_id       uuid
                    REFERENCES wires_documents (id) ON DELETE SET NULL,
  tipo              text NOT NULL CHECK (tipo IN (
                      'DOCUMENT_RECEIVED',
                      'RULE_EVALUATED',
                      'EXCEPTION_RAISED',
                      'PROPOSAL_CREATED',
                      'APPROVAL_GRANTED',
                      'APPROVAL_REJECTED',
                      'APPROVAL_INVALIDATED',
                      'HACIENDA_RESPONSE',
                      'PAD_LAUNCHED',
                      'PAD_RESULT',
                      'QUEUE_CLOSED'
                    )),
  actor             text NOT NULL CHECK (actor IN ('rule', 'agent', 'human', 'robot', 'system')),
  actor_id          text NOT NULL CHECK (length(actor_id) > 0),
  -- Payload ya pasado por redactAuditText: nunca PII en claro.
  payload_redactado jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- prev_hash apunta al event_hash del evento anterior del mismo tenant;
  -- NULL solo en el primer evento de la cadena.
  prev_hash         text CHECK (prev_hash ~ '^[a-f0-9]{64}$'),
  event_hash        text NOT NULL CHECK (event_hash ~ '^[a-f0-9]{64}$'),
  creado_en         timestamptz NOT NULL DEFAULT now(),
  -- event_hash es el sha256 del contenido del evento + prev_hash: dos eventos
  -- distintos no pueden compartir hash (colisión asumida inviable).
  UNIQUE (event_hash)
);

-- Un solo sucesor por evento: la cadena es lineal, sin bifurcaciones.
CREATE UNIQUE INDEX IF NOT EXISTS wires_audit_chain_idx
  ON wires_audit_events (tenant_id, prev_hash)
  WHERE prev_hash IS NOT NULL;

-- La vista "¿Por qué?" de la consola: todos los eventos de una factura, en orden.
CREATE INDEX IF NOT EXISTS wires_audit_document_idx
  ON wires_audit_events (document_id, creado_en ASC);

-- Recorrido de la cadena completa de un tenant (verificación de integridad).
CREATE INDEX IF NOT EXISTS wires_audit_tenant_idx
  ON wires_audit_events (tenant_id, creado_en ASC);

-- ---------------------------------------------------------------------------
-- Notas de diseño
-- ---------------------------------------------------------------------------
--
-- Encadenamiento de auditoría (prev_hash / event_hash):
--   Cada evento guarda en prev_hash el event_hash del evento inmediatamente
--   anterior del mismo tenant, y su propio event_hash se calcula sobre el
--   contenido del evento MÁS ese prev_hash. Así cada fila "sella" a todas las
--   anteriores: si alguien borra un evento, lo reordena o edita su payload,
--   el prev_hash del siguiente deja de coincidir al recalcular, y la cadena
--   queda rota justo en el punto tocado. El índice único (tenant_id, prev_hash)
--   impide además bifurcar la cadena o insertar un evento en el medio; el único
--   prev_hash NULL por tenant es el del primer evento (el índice es parcial).
--   Un evento nunca se actualiza ni se borra: la tabla es de solo inserción.
--
-- Por qué content_hash ata la aprobación:
--   content_hash = sha256CanonicalJson sobre el contenido exacto de la
--   propuesta (acción, cuenta contable, motivo, XML del Mensaje Receptor y fila
--   del libro). La aprobación guarda ese hash, no "la propuesta": si alguien
--   edita una coma, la propuesta vigente cambia de hash, la aprobación anterior
--   ya no coincide y la compuerta responde HASH_MISMATCH. La ejecución solo
--   procede si existe una aprobación con decision = 'approved', valida = true y
--   content_hash igual al recalculado ahora. El hash canónico hace que el mismo
--   contenido JSON produzca siempre el mismo hash, sin importar el orden de
--   claves ni espacios.
--
-- Antes de producción (NO implementado acá porque el spec no lo define):
--   * RLS por tenant: habilitar row level security en wires_documents,
--     wires_rule_results, wires_proposals, wires_approvals, wires_executions y
--     wires_audit_events, con políticas basadas en un tenant_id de sesión y un
--     rol de aplicación NOSUPERUSER NOBYPASSRLS. Hoy wires_rule_results,
--     wires_proposals, wires_approvals y wires_executions no llevan tenant_id
--     propio: se aíslan por join con wires_documents. Si se hace RLS, conviene
--     denormalizar tenant_id en esas tablas primero.
--   * Privilegios: rol de aplicación sin UPDATE/DELETE sobre wires_audit_events.
--   * Retención/particionado de auditoría y ejecuciones.
--   * Firma o anclaje externo de la cadena de auditoría (guardar el event_hash
--     del último evento del día en un lugar inmutable) para detectar un
--     truncado total de la cadena.
--   * Cifrado en reposo y gestión de claves para los artefactos XML/PDF.

COMMIT;
