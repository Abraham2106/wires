# 29 · Integración de `fiscal-outbox` en wires: el Mensaje Receptor como ítem de outbox

- **Repo:** `wires` (`C:\Users\solan\Documents\Personal\Hacks\wires`)
- **Fecha:** 2026-12-13
- **Alcance:** solo lectura. No se modificó código ni configuración; el único archivo escrito es este informe. No se instalaron dependencias.
- **Tema:** cómo integrar `fiscal-outbox` en wires: el Mensaje Receptor como ítem de outbox, estados pendiente/enviado/respondido, reintentos con circuit breaker, 429 de Hacienda y la conexión con la compuerta de aprobación sin que el agente pueda saltarla.

## Contexto

El Mensaje Receptor (MR) es un acto fiscal: acepta, acepta parcialmente o rechaza una factura a nombre de la pyme ante Hacienda. Tiene plazo (8 días hábiles del mes siguiente) y, si se pasa, se pierde el crédito de IVA. Enviarlo dos veces, o perderlo después de aprobarlo, no es un fallo de red: es un daño fiscal. Por eso el diseño de wires lo mete en un outbox transaccional: la intención se persiste, un worker la entrega con idempotencia y reintentos, y la respuesta queda registrada ([ADR 0004](../../docs/wires/adr/0004-salida-hacienda-outbox-sandbox.md):7,11,15; [runbook](../../docs/wires/runbook.md):70-73).

El snapshot actual de `wires` tiene `packages/core`, `packages/approval-gate`, el esquema SQL de `packages/wires-core` y las apps `wires-agent`, `wires-mcp`, `wires-console` y `wires-pad-bridge`. Todas corren contra un runtime offline con stores en memoria ([offline-runtime.ts](../../packages/wires-core/src/offline-runtime.ts):24-28, 73-99). **No existe `fiscal-outbox`, ni cliente de Hacienda, ni store Postgres de la compuerta, ni worker de salida.** El ADR 0004 lo declara "a crear". La referencia implementada está en el repo hermano Quimera: `@quimera/fiscal-outbox` (Postgres 16, intenciones fiscales, leases, pestillo pre-POST, bóveda de credenciales). Este informe contrasta esa referencia con lo que wires necesita, y propone el diseño de integración.

## Hallazgos

### H1 · El ejecutor no existe y `wires_executions` no es un outbox

`wires_executions` guarda `approval_id`, `paso`, `estado`, `intento`, `respuesta_ref`, `pad_run_id` y `terminado_en` ([001_init.sql](../../packages/wires-core/migrations/001_init.sql):181-215). No tiene `clave`, `ambiente`, hash del MR, lease, `next_attempt_at` ni pestillo de despacho. En el código TypeScript no hay ninguna referencia a `wires_executions` ni a `wires_approvals`: la consola escribe la aprobación en el store en memoria ([api.ts](../../apps/wires-console/src/api.ts):92-128) y nada la consume. El puente de PAD existe pero `launchPad` no se llama desde ningún lado ([launch.ts](../../apps/wires-pad-bridge/src/launch.ts):17-30). Hoy no hay camino de salida que integrar: hay que crearlo.

### H2 · La compuerta ata el hash, pero el actor "humano" no está autenticado

`ApprovalGate.check` recalcula el hash canónico desde la propuesta vigente y solo devuelve `allowed` si coinciden la aprobación, el hash almacenado y el recalculado ([gate.ts](../../packages/approval-gate/src/gate.ts):167-211). `decide` exige `actor` y `justificacion` no vacíos ([gate.ts](../../packages/approval-gate/src/gate.ts):129-161). Pero la consola toma `actor` del cuerpo HTTP, sin sesión ni rol ([api.ts](../../apps/wires-console/src/api.ts):105-116), y escucha solo en loopback ([server.ts](../../apps/wires-console/src/server.ts):13-14, 21-23). Loopback no es una frontera de autorización entre procesos locales: el agente corre en la misma máquina y podría hacer `POST /api/proposals/:id/decision` con `actor: "persona"`. Que el agente "no pueda aprobar" hoy descansa en la convención de que no lo hará, no en un mecanismo. Es el mismo riesgo que marcan los informes [14](14-prompt-injection.md) y [15](15-approval-bypass.md).

Además hay dos definiciones de `wires_approvals`: la de [001_init.sql](../../packages/wires-core/migrations/001_init.sql):153-173 (con FK a propuestas) y la de [001_approval_gate.sql](../../packages/approval-gate/migrations/001_approval_gate.sql):5-22 (sin FK). Como ambas usan `IF NOT EXISTS`, la primera que corra gana y la otra queda silenciosamente sin efecto. El outbox va a depender de esas FKs: hay que unificar la migración antes.

### H3 · El puente de PAD no verifica la compuerta antes de lanzar

`launchPad` construye la URL y ejecuta `cmd /c start` sin consultar `ApprovalGate.check` ([launch.ts](../../apps/wires-pad-bridge/src/launch.ts):17-30); `buildPadUrl` acepta cualquier `proposalId` no vacío ([url.ts](../../apps/wires-pad-bridge/src/url.ts):25-42). Hoy no está cableado, pero su contrato, tal como está escrito, permite lanzar el flujo para una propuesta editada o sin aprobación vigente. El segundo control humano (el diálogo de Power Automate) no repara eso: la persona confirma la ejecución, no el hash.

### H4 · La superficie MCP no expone salida, y eso es solo la primera capa

`wires-mcp` define `invoice.get`, `invoice.list_pending`, `hacienda.consult_status`, `hacienda.lookup_taxpayer`, `cabys.lookup`, `deadline.check`, `ledger.suggest_account`, `proposal.create`, `approval.status` y `exception.explain` ([tools.ts](../../apps/wires-mcp/src/tools.ts):27-98). No hay herramienta para aprobar, encolar en el outbox, enviar a Hacienda ni lanzar PAD. Está bien, pero es una capa: si el agente comparte DSN, credenciales o proceso con el ejecutor, la lista de herramientas no lo detiene (H2).

### H5 · La referencia de Quimera resuelve el transporte, no los límites de Hacienda

Lo bien resuelto, leído en el repo hermano:

- **Idempotencia por negocio:** `UNIQUE (tenant_id, environment, operation_id, purpose)` en `fob_fiscal_intents` ([0001_init_fob.sql](../../../quimera/packages/fiscal-outbox/drizzle/0001_init_fob.sql):17-30).
- **Lease con fencing:** el worker reclama con `FOR UPDATE SKIP LOCKED` y escribe `lease_owner`/`lease_expires_at`; cada escritura posterior valida el lease ([claim.ts](../../../quimera/packages/fiscal-outbox/src/worker/claim.ts):20-70, 73-91).
- **Pestillo antes del POST:** `markPostDispatchedAtomically` se confirma antes de llamar al transporte ([persist-delivery.ts](../../../quimera/packages/fiscal-outbox/src/worker/persist-delivery.ts):138-156; [process-once.ts](../../../quimera/packages/fiscal-outbox/src/worker/process-once.ts):321-360). Si el proceso muere, el siguiente ciclo solo hace `GET` por clave.
- **Reconciliación:** tras timeout el documento pasa a `INCIERTO` y se consulta por clave antes de cualquier reenvío ([process-once.ts](../../../quimera/packages/fiscal-outbox/src/worker/process-once.ts):160-197, 364-401).
- **Bóveda y ambiente:** credenciales por `sandbox`/`production` y `active_environment` con default `sandbox` ([0003_fob_fiscal_credentials.sql](../../../quimera/packages/fiscal-outbox/drizzle/0003_fob_fiscal_credentials.sql):1-23).

Lo que no sirve tal cual:

- **No hay 429, `Retry-After` ni circuit breaker.** Una búsqueda en `packages/fiscal-outbox/src` por `429|circuit|breaker|Retry-After|retry` no devuelve nada. El backoff es fijo, 5 s ([process-once.ts](../../../quimera/packages/fiscal-outbox/src/worker/process-once.ts):32, 349-353), y no hay tope de intentos visible.
- **`clave` es única global**, sin tenant ni ambiente ([0001_init_fob.sql](../../../quimera/packages/fiscal-outbox/drizzle/0001_init_fob.sql):36): la misma factura en sandbox bloquearía producción, y dos tenants colisionarían.
- **El SDK no distingue 429.** `classifySendResult` solo reconoce `aceptado`, `rechazado` o `201`; todo lo demás es `ambiguous` ([SDK dist/index.js](../../../quimera/node_modules/.pnpm/@dojocoding+hacienda-sdk@0.13.0_@types+node@22.20.5/node_modules/@dojocoding/hacienda-sdk/dist/index.js):19342-19348). Un 429 en el POST cae en `INCIERTO` con el pestillo ya escrito: sin una política explícita de reenvío, el MR nunca sale. Un 429 en el `GET` se reintenta cada 5 s justo durante el bloqueo de IP de 10 minutos.
- **El rate limiter del SDK es por proceso** (10 pedidos/s por defecto, [dist/index.js](../../../quimera/node_modules/.pnpm/@dojocoding+hacienda-sdk@0.13.0_@types+node@22.20.5/node_modules/@dojocoding/hacienda-sdk/dist/index.js):1073-1077): no coordina workers ni conoce el bloqueo de Hacienda.

### H6 · El MR aprobado no está congelado como artefacto de salida

La propuesta guarda `mensajeReceptorXml` ([proposal.ts](../../packages/core/src/schemas/proposal.ts):33) y ese XML entra en `ProposalContent` ([proposal.ts](../../packages/core/src/schemas/proposal.ts):45-55), así que el hash aprobado lo cubre. Pero el XML se arma en el momento de proponer con una plantilla de desarrollo, no con el constructor certificado ([proposal-builder.ts](../../packages/wires-core/src/proposal-builder.ts):35-59). Si el outbox lo reconstruye al enviar, el contenido puede diferir del aprobado. El ítem de outbox debe copiar los bytes exactos del MR de la propuesta aprobada y guardar su SHA-256; la firma XAdES se agrega después, y el XML firmado se guarda como artefacto aparte.

### H7 · La auditoría todavía no puede probar que una fila del libro salió de una aprobación válida

El catálogo de eventos no tiene hitos del outbox (encolado, claim, POST despachado, reintento, reconciliación, terminal) ([001_init.sql](../../packages/wires-core/migrations/001_init.sql):229-241), y el índice de cadena permite varios génesis por tenant porque excluye `prev_hash NULL` ([001_init.sql](../../packages/wires-core/migrations/001_init.sql):256-259). Tampoco hay una tabla que registre las filas escritas en el libro: el libro es un Excel en la máquina de la pyme. Sin ese registro local, "cero filas sin aprobación válida" no es una consulta, es una esperanza.

## Riesgos

| ID | Escenario | Impacto | Disparado por |
| --- | --- | --- | --- |
| R-A | Un 429 en el POST se clasifica como ambiguo, queda el pestillo y nunca se reenvía | El MR no sale; vence el plazo; se pierde el crédito de IVA | H5 |
| R-B | El worker reintenta el `GET` cada 5 s durante el bloqueo de IP | Se extiende el bloqueo de 10 minutos; más 429 en cascada | H5 |
| R-C | El agente (u otro proceso local) llama a la API de la consola y crea una aprobación "humana" | Salida fiscal sin decisión de una persona | H2 |
| R-D | El puente lanza PAD para una propuesta editada o sin aprobación vigente | Fila en el libro sin respaldo; descuadre contable | H2, H3 |
| R-E | Dos aprobaciones o dos workers procesan la misma factura | Doble MR (posible ACCEPT y REJECT contradictorios) | H1, H5 |
| R-F | Caída después del POST antes de persistir la respuesta; el reinicio reenvía a ciegas o abandona | Doble acto fiscal o MR perdido | H1, H5 |
| R-G | El libro recibe una fila y no queda evidencia local encadenada | No se puede demostrar el 0; la auditoría no cierra | H7 |
| R-H | Un 429 agota el tope de intentos y manda a excepción una factura que solo esperaba | Ruido operativo y plazo perdido | H5 |

## Propuestas

### P1 · Esquema mínimo del ítem de outbox

La unidad es el **acto fiscal**, no el intento: una fila por `(tenant, clave, ambiente, propósito)`. Los intentos van aparte. Los estados pedidos (`PENDIENTE`/`ENVIADO`/`RESPONDIDO`) se conservan literales; se agregan `INCIERTO`, `ERROR` y `CANCELADO` porque un timeout después del POST y una aprobación invalidada son casos reales que no se pueden representar con tres estados.

```sql
CREATE TABLE wires_outbox (
  id                   uuid PRIMARY KEY,
  tenant_id            uuid NOT NULL REFERENCES wires_tenants (id) ON DELETE RESTRICT,
  document_id          uuid NOT NULL REFERENCES wires_documents (id) ON DELETE RESTRICT,
  -- Propuesta y aprobación que autorizan ESTE ítem. El ejecutor las deriva
  -- de la base a partir de proposal_id: nunca las recibe del agente.
  proposal_id          uuid NOT NULL REFERENCES wires_proposals (id) ON DELETE RESTRICT,
  approval_id          uuid NOT NULL REFERENCES wires_approvals (id) ON DELETE RESTRICT,
  content_hash         text NOT NULL CHECK (content_hash ~ '^[a-f0-9]{64}$'),
  clave                text NOT NULL CHECK (clave ~ '^[0-9]{50}$'),
  tipo                 text NOT NULL, -- copiado de wires_documents, inmutable
  ambiente             text NOT NULL CHECK (ambiente IN ('sandbox', 'production')),
  proposito            text NOT NULL DEFAULT 'mensaje_receptor'
                       CHECK (proposito IN ('mensaje_receptor')),
  -- Congelado al encolar: hash del MR SIN firmar (el que se aprobó) y
  -- referencia al XML firmado una vez que el worker firma.
  mr_sha256            text NOT NULL CHECK (mr_sha256 ~ '^[a-f0-9]{64}$'),
  mr_artifact_ref      text NOT NULL,
  firmado_artifact_ref text,
  estado               text NOT NULL DEFAULT 'PENDIENTE' CHECK (estado IN (
                         'PENDIENTE',  -- encolado, sin despachar
                         'ENVIADO',    -- POST despachado; esperando respuesta
                         'RESPONDIDO', -- respuesta terminal de Hacienda (hacienda_estado)
                         'INCIERTO',   -- salió y no hay respuesta confiable: solo GET
                         'ERROR',      -- intentos agotados o fallo definitivo
                         'CANCELADO'   -- la aprobación dejó de ser válida
                       )),
  hacienda_estado      text CHECK (hacienda_estado IN ('ACEPTADO', 'RECHAZADO')),
  hacienda_detalle     text,
  respuesta_ref        text,
  intentos_post        integer NOT NULL DEFAULT 0 CHECK (intentos_post BETWEEN 0 AND 3),
  lease_owner          text,
  lease_expires_at     timestamptz,
  -- Pestillo: se escribe ANTES del POST y no se borra jamás.
  post_despachado      boolean NOT NULL DEFAULT false,
  next_attempt_at      timestamptz,
  ultimo_http          integer,
  ultimo_error         text,
  terminado_en         timestamptz,
  creado_en            timestamptz NOT NULL DEFAULT now(),
  actualizado_en       timestamptz NOT NULL DEFAULT now(),
  -- Una sola unidad fiscal por tenant, clave, ambiente y propósito.
  -- `tipo` queda como atributo verificado, no como parte de la clave:
  -- nada que el agente o una corrección de datos pueda cambiar abre otra.
  UNIQUE (tenant_id, clave, ambiente, proposito),
  CHECK (estado <> 'RESPONDIDO'
         OR (hacienda_estado IS NOT NULL AND terminado_en IS NOT NULL)),
  CHECK (NOT post_despachado
         OR estado IN ('ENVIADO', 'RESPONDIDO', 'INCIERTO', 'ERROR'))
);

CREATE INDEX wires_outbox_claim_idx
  ON wires_outbox (estado, next_attempt_at)
  WHERE estado IN ('PENDIENTE', 'ENVIADO', 'INCIERTO');
```

Tablas mínimas que lo acompañan:

```sql
-- Registro append-only de cada POST/GET: la evidencia del "exactamente una vez".
CREATE TABLE wires_outbox_attempts (
  id             bigserial PRIMARY KEY,
  outbox_id      uuid NOT NULL REFERENCES wires_outbox (id) ON DELETE CASCADE,
  accion         text NOT NULL CHECK (accion IN ('POST', 'GET')),
  http_status    integer,
  resultado      text NOT NULL, -- ACEPTADO | RECHAZADO | AMBIGUO | RATE_LIMITED | ERROR
  respuesta_sha256 text,
  worker_id      text NOT NULL,
  creado_en      timestamptz NOT NULL DEFAULT now()
);

-- Estado del circuit breaker compartido por todos los workers y procesos.
CREATE TABLE wires_circuit_state (
  ambiente       text NOT NULL CHECK (ambiente IN ('sandbox', 'production')),
  endpoint       text NOT NULL, -- host explícito, sin default silencioso
  estado         text NOT NULL DEFAULT 'CERRADO'
                 CHECK (estado IN ('CERRADO', 'ABIERTO', 'SEMIABIERTO')),
  fallos         integer NOT NULL DEFAULT 0 CHECK (fallos >= 0),
  abierto_hasta  timestamptz,
  sonda_en_curso boolean NOT NULL DEFAULT false,
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (ambiente, endpoint)
);
```

`wires_executions` puede quedar como registro de intentos de las salidas (`hacienda`/`pad`) o reemplazarse por `wires_outbox_attempts`; no se puede duplicar la fuente de verdad de estados.

### P2 · Ciclo de vida del ítem y reglas del worker

```text
PENDIENTE --reclamar (lease)--> PENDIENTE*
PENDIENTE* --compuerta inválida--> CANCELADO
PENDIENTE* --pestillo atómico y POST--> ENVIADO
ENVIADO  --respuesta terminal--> RESPONDIDO   (hacienda_estado ACEPTADO|RECHAZADO)
ENVIADO  --timeout/5xx/429 ambiguo--> INCIERTO
INCIERTO --GET por clave--> RESPONDIDO | INCIERTO
PENDIENTE/INCIERTO --429/backoff--> PENDIENTE o INCIERTO con next_attempt_at
PENDIENTE/ENVIADO/INCIERTO --3 POST sin respuesta definitiva--> ERROR (excepción de sistema)
```

Reglas:

1. **Fencing:** toda escritura del worker va con `WHERE id = ? AND lease_owner = ?`. Si el lease se perdió, se aborta; no se "corrige" el estado.
2. **Pestillo antes del POST:** `post_despachado = true` se confirma en la misma transacción en que se decide enviar y antes de la llamada HTTP. Si el proceso muere, el siguiente ciclo solo puede hacer `GET`.
3. **Después del pestillo, no se reenvía por defecto:** solo si el `GET` dice que no hay respuesta, `intentos_post < 3` y una política explícita lo autoriza, con evento de auditoría. Un 429 de Hacienda es una excepción razonable a esa regla porque el 429 significa que el documento no se procesó, pero igual se hace primero el `GET` (es barato) y se audita el reenvío.
4. **Reconciliación con backoff propio:** `GET` a los 5 s, 30 s, 2 min, y después cada 5 min. Nunca cada 5 s fijo.
5. **Plazo:** antes del POST se evalúa el deadline; vencido, no se envía y se marca la excepción según el runbook ([runbook](../../docs/wires/runbook.md):58-61).
6. **Intentos:** `intentos_post` cuenta solo POST efectivos; los `GET` no consumen el tope. Un 429 que cortó el envío antes del POST no lo consume.
7. **Ambiente y endpoint explícitos:** se leen de la fila/configuración visible; si faltan o no se reconocen, el worker falla cerrado. Sandbox por defecto, producción solo con promoción explícita ([ADR 0004](../../docs/wires/adr/0004-salida-hacienda-outbox-sandbox.md):11).

### P3 · 429 de Hacienda, reintentos y circuit breaker

Un 429 no es un fallo local: Hacienda bloquea la IP hasta 10 minutos, y todos los workers comparten esa IP. Por eso el breaker va en Postgres, por `(ambiente, endpoint)`, no en memoria de un proceso.

| Respuesta | Clasificación | ¿Se vuelve a POSTear? | Espera |
| --- | --- | --- | --- |
| 429 con `Retry-After` | sistema, global | no hasta cumplirlo | `max(Retry-After, 10 min)` + jitter |
| 429 sin header | sistema, global | no | 10, 20, 40 min; tope 1 h + jitter |
| 5xx | sistema | sí, con backoff | 30 s, 2 min, 10 min + jitter |
| timeout/reset después del POST | incierto | no: primero `GET` | `GET` 5 s, 30 s, 2 min |
| 4xx de validación | negocio | no | excepción con detalle de Hacienda |
| "ya respondida" en `GET` | reconciliación | no | terminal con la respuesta existente |

Reglas del breaker:

- Se abre tras 3 fallos de sistema consecutivos; una sola sonda en `SEMIABIERTO` (se reserva con `UPDATE ... WHERE sonda_en_curso = false`); un éxito lo cierra y un fallo lo vuelve a abrir.
- Un 429 lo abre siempre, con el mínimo de 10 minutos; el `Retry-After` de Hacienda, si existe, manda si es mayor.
- El breaker **no reintenta**: solo corta. El reintento lo hace el planificador con `next_attempt_at` y el ciclo del worker.
- No se debe confiar en `classifySendResult` para el 429: el SDK lo devuelve como `ambiguous` ([dist/index.js](../../../quimera/node_modules/.pnpm/@dojocoding+hacienda-sdk@0.13.0_@types+node@22.20.5/node_modules/@dojocoding/hacienda-sdk/dist/index.js):19342-19348). El transporte de wires debe mirar `httpStatus === 429` antes de usar la clasificación del SDK.
- El rate limiter del SDK es por proceso ([dist/index.js](../../../quimera/node_modules/.pnpm/@dojocoding+hacienda-sdk@0.13.0_@types+node@22.20.5/node_modules/@dojocoding/hacienda-sdk/dist/index.js):1073-1077); sirve como freno interno, no como coordinación entre workers.

### P4 · La compuerta conectada sin que el agente pueda saltarla

La propiedad que se quiere es: **la única entrada del ejecutor es `proposalId`, y todo lo demás (aprobación, hash, XML, clave, ambiente) lo deriva el ejecutor desde la base y lo vuelve a verificar**. Así una llamada del agente con un `proposalId` cualquiera no autoriza nada.

Capas, de afuera hacia adentro:

| Capa | Mecanismo | Evidencia en el snapshot |
| --- | --- | --- |
| 1 | La superficie MCP no tiene herramientas de aprobar, encolar, enviar ni lanzar PAD | [tools.ts](../../apps/wires-mcp/src/tools.ts):27-98; test estático propuesto en [04](04-test-plan-mcp-tools.md) |
| 2 | Roles de Postgres separados: el rol del agente no tiene `INSERT` en `wires_approvals` ni en `wires_outbox`, ni acceso a credenciales de Hacienda; el rol de la consola es el único que inserta aprobaciones; el del ejecutor, el único que inserta outbox | No existe hoy: `001_init.sql` no trae RLS ni roles ([001_init.sql](../../packages/wires-core/migrations/001_init.sql):295-308); hay que crearlos |
| 3 | El encolado no está expuesto en HTTP ni en MCP: lo llama el ejecutor después de la decisión de la consola | No existe hoy |
| 4 | El encolado re-verifica la compuerta dentro de su transacción: `ApprovalGate.check(proposalId)` recalcula el hash ahora, y el `INSERT` copia `approval_id`, `content_hash` y `mr_sha256` de la propuesta | [gate.ts](../../packages/approval-gate/src/gate.ts):167-211 |
| 5 | El worker re-verifica antes del POST: si la aprobación se invalidó (edición, nueva versión), el ítem pasa a `CANCELADO` y se audita | Propuesta de este informe |
| 6 | El puente PAD re-verifica antes de lanzar: busca el ítem por `proposalId`, exige `estado = 'RESPONDIDO'` y `hacienda_estado = 'ACEPTADO'`, y solo entonces arma la URL; nunca confía en el id recibido | [launch.ts](../../apps/wires-pad-bridge/src/launch.ts):17-30, a modificar |
| 7 | El actor de la aprobación lo deriva la consola de la sesión autenticada (rol humano), no del cuerpo HTTP | Hoy toma el string del body: [api.ts](../../apps/wires-console/src/api.ts):105-116 |

Transacción de encolado (aplicación + SQL; el hash canónico no se puede recalcular en SQL):

```sql
BEGIN;
-- 1. La app recibe SOLO proposal_id. Lee la propuesta vigente y su aprobación
--    desde la base, con lock para que no cambie en medio.
SELECT id, document_id, version, content_hash, mensaje_receptor_xml
FROM wires_proposals
WHERE id = $1
FOR SHARE;

-- 2. La app ejecuta ApprovalGate.check($1): recalcula sha256CanonicalJson y
--    exige decision = 'approved', valida = true y hash igual al actual.
--    Si no: ROLLBACK (o fila CANCELADA + auditoría, si ya existía).

INSERT INTO wires_outbox (
  id, tenant_id, document_id, proposal_id, approval_id, content_hash,
  clave, tipo, ambiente, proposito, mr_sha256, mr_artifact_ref
)
SELECT
  gen_random_uuid(), d.tenant_id, d.id, p.id, a.id, p.content_hash,
  d.clave, d.tipo, $2, 'mensaje_receptor',
  $4, -- mr_sha256: lo calcula la app sobre los bytes exactos del MR aprobado
  $3
FROM wires_proposals p
JOIN wires_documents d ON d.id = p.document_id
JOIN wires_approvals a ON a.proposal_id = p.id
WHERE p.id = $1
  AND a.decision = 'approved'
  AND a.valida
  AND a.content_hash = p.content_hash
  -- Un solo POST por unidad fiscal: si ya existe, no se crea otro.
ON CONFLICT (tenant_id, clave, ambiente, proposito) DO NOTHING
RETURNING id;

-- 3. Si no insertó (conflicto):
--    * fila PENDIENTE y post_despachado = false -> se reutiliza;
--    * fila ENVIADO/RESPONDIDO/INCIERTO -> se rechaza la segunda aprobación
--      y se audita DUPLICATE_SUPPRESSED. Nunca se reenvía el MR.

INSERT INTO wires_audit_events (/* OUTBOX_ENQUEUED, misma transacción */);
COMMIT;
```

Detalles que cierran el bypass:

- **Una sola aprobación válida por documento**, no solo por propuesta. Hoy el índice es `(proposal_id) WHERE valida` ([001_init.sql](../../packages/wires-core/migrations/001_init.sql):171-173; [001_approval_gate.sql](../../packages/approval-gate/migrations/001_approval_gate.sql):19-22), y `createProposal` puede crear la versión 2 sin invalidar la aprobación de la 1. Hay que denormalizar `document_id` en `wires_approvals` y crear `UNIQUE (document_id) WHERE valida AND decision = 'approved'`.
- **El agente no recibe credenciales fiscales ni el DSN del ejecutor.** La separación de roles (capa 2) es obligatoria mientras no haya RLS; sin ella, todas las demás capas son cosméticas.
- **El actor humano se valida como rol, no como string.** `gate.decide` debería recibir un actor tipado (`HUMAN` con `actor_id` de la sesión) y rechazar `SYSTEM`/`AGENT` en decisiones de aprobación.
- **El ítem guarda el MR exacto aprobado.** No se reconstruye al enviar (H6); `mr_sha256` ata los bytes que la persona vio.

### P5 · Evidencia del libro y consulta de "filas del libro sin aprobación válida"

El libro de compras es un Excel en la máquina de la pyme: Postgres no lo puede consultar. La evidencia local la produce el puente cuando lee el archivo de resultado de PAD: registra qué fila escribió, con qué aprobación y qué hash. Eso no es prueba matemática (un puente malicioso podría mentir), pero junto con la cadena de auditoría y el cotejo del Excel por `fila_sha256` es lo mejor que se puede hacer sin acceso transaccional al libro.

```sql
CREATE TABLE wires_ledger_writes (
  id           uuid PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES wires_tenants (id) ON DELETE RESTRICT,
  outbox_id    uuid NOT NULL REFERENCES wires_outbox (id) ON DELETE RESTRICT,
  approval_id  uuid NOT NULL REFERENCES wires_approvals (id) ON DELETE RESTRICT,
  proposal_id  uuid NOT NULL REFERENCES wires_proposals (id) ON DELETE RESTRICT,
  content_hash text NOT NULL CHECK (content_hash ~ '^[a-f0-9]{64}$'),
  fila_ref     text NOT NULL, -- p. ej. 'libro-compras.xlsx:Compras:Fila 123'
  fila_sha256  text NOT NULL CHECK (fila_sha256 ~ '^[a-f0-9]{64}$'),
  pad_run_id   text,
  escrito_en   timestamptz NOT NULL,
  UNIQUE (outbox_id, fila_ref)
);
```

Consulta principal. **Debe devolver 0 filas**: cada fila escrita en el libro tiene que citar un ítem de outbox respondido por Hacienda como aceptado, con una aprobación vigente para el hash exacto de la versión vigente de la propuesta.

```sql
SELECT
  w.id            AS ledger_write_id,
  w.fila_ref,
  w.approval_id,
  w.content_hash  AS hash_escrito,
  p.content_hash  AS hash_propuesta,
  a.content_hash  AS hash_aprobado,
  a.decision,
  a.valida,
  o.estado        AS outbox_estado,
  o.hacienda_estado
FROM wires_ledger_writes AS w
JOIN wires_approvals AS a ON a.id = w.approval_id
JOIN wires_proposals AS p ON p.id = w.proposal_id
LEFT JOIN wires_outbox AS o ON o.id = w.outbox_id
WHERE NOT (
      a.decision = 'approved'
  AND a.valida
  AND a.content_hash = p.content_hash
  AND w.content_hash = p.content_hash
  AND p.version = (
        SELECT max(p2.version)
        FROM wires_proposals AS p2
        WHERE p2.document_id = p.document_id
      )
  AND o.id IS NOT NULL
  AND o.approval_id = a.id
  AND o.estado = 'RESPONDIDO'
  AND o.hacienda_estado = 'ACEPTADO'
);
```

La cláusula `p.version = max(...)` es deliberada: sin ella, una aprobación vieja que siguió `valida` autorizaría una fila escrita a partir de otra versión. `o.hacienda_estado = 'ACEPTADO'` excluye filas escritas tras un MR rechazado; si el negocio quiere registrar una compra igual, tiene que ser un camino manual explícito y auditado, no esta consulta.

Consulta compañera para el worker antes de reclamar (debe devolver 0):

```sql
-- Ítems activos cuya aprobación ya no autoriza el hash actual: deben pasar a
-- CANCELADO antes de cualquier POST.
SELECT o.id, o.estado, o.approval_id
FROM wires_outbox AS o
JOIN wires_approvals AS a ON a.id = o.approval_id
JOIN wires_proposals AS p ON p.id = o.proposal_id
WHERE o.estado IN ('PENDIENTE', 'ENVIADO', 'INCIERTO')
  AND NOT (
        a.decision = 'approved'
    AND a.valida
    AND a.content_hash = p.content_hash
    AND o.content_hash = p.content_hash
    AND p.version = (
          SELECT max(p2.version)
          FROM wires_proposals AS p2
          WHERE p2.document_id = p.document_id
        )
  );
```

Mientras no exista `wires_ledger_writes`, la versión de la consulta sobre el esquema actual es la que usa `wires_executions` (paso `pad` terminado `OK` contra su aprobación):

```sql
SELECT e.id, e.approval_id, p.id AS proposal_id, p.content_hash, a.content_hash AS hash_aprobado
FROM wires_executions AS e
JOIN wires_approvals AS a ON a.id = e.approval_id
JOIN wires_proposals AS p ON p.id = a.proposal_id
WHERE e.paso = 'pad'
  AND e.estado = 'OK'
  AND NOT (a.decision = 'approved' AND a.valida AND a.content_hash = p.content_hash);
```

### P6 · Qué portar de Quimera y qué no

| Portar | No portar |
| --- | --- |
| Unicidad de intención por negocio (`operation_id` + propósito) | `clave` única global sin tenant ni ambiente |
| Lease con fencing y `FOR UPDATE SKIP LOCKED` | Backoff fijo de 5 s para POST y GET |
| Pestillo pre-POST y reconciliación `INCIERTO -> GET` | Ausencia de 429, `Retry-After`, circuit breaker y tope de intentos |
| `INCIERTO` como estado explícito tras timeout | Estados que mezclan transporte con respuesta fiscal |
| RLS por tenant en las tablas fiscales | Worker sin separación de roles |
| Bóveda de credenciales por ambiente, default sandbox | Un default silencioso de ambiente |

Además, wires tiene que agregar lo que la referencia no tiene: breaker compartido en Postgres, consulta de compuerta en encolado y worker, tabla de filas del libro y cadena de auditoría con génesis único.

## Qué no verifiqué

- No ejecuté nada: ni tests, ni Postgres, ni el sandbox de Hacienda. Todo el diseño es lectura de código y esquema.
- La semántica real de Hacienda ante 429: si el endpoint de recepción devuelve `Retry-After`, si el bloqueo es por IP o por credencial, y cuánto dura exactamente. Solo leí la documentación citada en el spec y el runbook.
- Si `getComprobante`/`getStatus` informa el estado del **Mensaje Receptor** o solo el del comprobante. No tuve credenciales ni acceso al sandbox.
- El comportamiento exacto del SDK más allá de `classifySendResult` y los defaults del `RateLimiter` leídos en `dist/index.js`; no leí toda la superficie del SDK.
- La implementación completa de `@quimera/fiscal-outbox`: leí el esquema, `claim.ts`, `process-once.ts`, `persist-delivery.ts`, `lifecycle.ts`, `run-fiscal-worker.ts` y los transportes; no corrí su suite ni revisé la bóveda línea por línea.
- El comportamiento real de Power Automate Desktop: el diálogo de confirmación, el archivo de resultado y sus logs. No hay máquina Windows en esta corrida.
- La concurrencia real de la cadena de auditoría y el efecto de RLS: razoné sobre índices y esquema, sin ejecutar transacciones concurrentes.
- Si el libro de compras real permite una verificación transaccional de `fila_sha256`; la consulta de P5 depende de que el puente registre la fila con honestidad y de cotejar el Excel aparte.
- El cálculo de los 8 días hábiles y feriados: no es el tema de este informe y no lo verifiqué.
