# 20 · Doble ejecución del Mensaje Receptor: idempotencia, outbox y auditoría

- **Repo:** `wires` (`C:\Users\solan\Documents\Personal\Hacks\wires`)
- **Fecha:** 2026-12-13
- **Alcance:** solo lectura. No se modificó código ni configuración; el único archivo escrito es este informe.
- **Pregunta:** ¿qué impide que una misma factura reciba dos Mensajes Receptores (MR), o que una misma fila del libro se escriba dos veces, por reintento, caída, concurrencia o una segunda aprobación?

## Contexto

El Mensaje Receptor es un acto fiscal: acepta, acepta parcialmente o rechaza una factura a nombre de la pyme. Una segunda respuesta para la misma clave no es un reintento inocuo: puede contradecir la primera (ACCEPT vs REJECT), duplicar el crédito de IVA si además se escribe el libro dos veces, o dejar el comprobante en un estado que nadie puede explicar. El envío debe ser, por diseño, **a lo sumo una vez por clave**; la idempotencia de Hacienda, si existe, no es una garantía que se pueda asumir.

El diseño de `wires` ya separa los papeles: el agente propone, una persona aprueba un hash exacto y el sistema envía por el outbox fiscal (`docs/wires/adr/0004-salida-hacienda-outbox-sandbox.md`). El agente no tiene herramienta para mandar a Hacienda ni para lanzar Power Automate. Pero la implementación del outbox **no existe todavía en este repo** (ADR 0004 lo declara "a crear") y lo único que hay en el esquema es la tabla de ejecuciones `wires_executions`, que es un registro de intentos, no un outbox idempotente.

Este informe contrasta el modelo actual con lo que exige una ejecución exactamente-una-vez lógica: clave de idempotencia estable, intención persistida en la misma transacción que la aprobación, estado de ejecución con resultado incierto, reconciliación antes de reenviar, reintentos acotados ante 429/caídas y una auditoría que permita demostrar que no hubo doble envío.

## Hallazgos

### Modelo de datos actual

**H1. `wires_executions` no tiene identidad fiscal ni clave de idempotencia.**
La tabla solo guarda `approval_id`, `paso ('hacienda'|'pad')`, `estado`, `intento`, `respuesta_ref`, `pad_run_id` y `terminado_en` (`packages/wires-core/migrations/001_init.sql:181-215`). No tiene `clave`, `tipo`, `document_id`, `tenant_id`, hash del XML del MR ni ambiente. Su unidad de deduplicación es la aprobación, no la factura.

**H2. La unicidad es por aprobación y solo mientras la ejecución está viva.**
El único índice es `wires_executions_one_live_idx` sobre `(approval_id, paso)` con `WHERE estado IN ('PENDIENTE','EN_CURSO')` (`001_init.sql:211-215`). Consecuencias:
- Dos aprobaciones distintas para el mismo documento pueden tener cada una su ejecución `hacienda` viva, porque cambia `approval_id`.
- Una ejecución terminada (`OK`, `ERROR`, `CANCELADO`) no bloquea otra nueva.
- El `CHECK (intento BETWEEN 1 AND 3)` (`001_init.sql:194`) es por fila: nada impide insertar otra fila con `intento = 1` después de una `OK`, ni superar 3 en total.

**H3. No existe un estado "despachado sin respuesta" ni un lease.**
`EN_CURSO` mezcla "todavía no salió" con "salió y no sé qué pasó". No hay `lease_owner`, `lease_expires_at`, `next_attempt_at`, `último_http`, `último_error` ni `post_despachado`. Si el proceso muere después del POST, al reiniciar no hay forma de distinguir ese caso de uno que nunca envió, y el reintento natural duplicaría el MR (`001_init.sql:186-205`).

**H4. La compuerta es única por propuesta, no por documento.**
`wires_approvals_one_valid_idx` es único sobre `(proposal_id)` con `WHERE valida` (`001_init.sql:171-173`; `packages/approval-gate/migrations/001_approval_gate.sql:19-22`). `ApprovalGate.editProposal` invalida las aprobaciones anteriores (`packages/approval-gate/src/gate.ts:77-121`), pero `createProposal` puede crear una versión 2 del mismo documento sin invalidar la aprobación válida de la versión 1. Dos propuestas del mismo documento pueden quedar aprobadas a la vez y cada una autorizar su propia ejecución.

**H5. El documento sí es único por clave; la ejecución no hereda esa unicidad.**
`wires_documents_tenant_clave_idx` es único sobre `(tenant_id, clave)` (`001_init.sql:84-85`), que es la base de R4. Pero como `wires_executions` no referencia al documento, ninguna restricción puede expresar "un solo MR por clave": habría que unir `executions → approvals → proposals → documents`.

**H6. `tipo` vive solo en el documento, no en la propuesta ni en la ejecución.**
`wires_documents.tipo` admite `FE|TE|NC|ND|FEC|FEE|OTRO` (`001_init.sql:46-47`); `wires_proposals` y `wires_executions` no lo llevan. Una clave de idempotencia "clave + tipo" tomaría el tipo de la propuesta o del agente, que no es una fuente estable: si el tipo se corrige después de un envío, la clave cambia y se abre una segunda ejecución para la misma factura. El tipo tiene que venir del documento (o validarse contra él) y ser inmutable una vez que existe una intención fiscal.

### Reintentos y 429

**H7. El circuit breaker y el backoff están documentados, no implementados.**
El runbook dice "dejar que el circuit breaker reintente" y esperar el bloqueo de IP de hasta 10 minutos sin martillar (`docs/wires/runbook.md:70-73`); el ADR 0004 pide "un único punto con reintentos y circuit breaker" (`0004-salida-hacienda-outbox-sandbox.md:7,15`). No hay código de reintentos, ni de circuit breaker, ni un lugar en el esquema donde guardar `next_attempt_at` o el motivo del backoff. Un circuit breaker además **no reintenta**: corta; falta el planificador de reintentos.

**H8. `OK`/`ERROR` mezclan tres cosas distintas.**
Una ejecución `hacienda` puede terminar `OK` porque el POST salió, porque Hacienda aceptó el MR o porque el MR fue rechazado por validación. `ERROR` puede ser un 429, un XML inválido o un timeout ambiguo. Sin separar "transporte", "respuesta de Hacienda al MR" y "respuesta fiscal del comprobante", el estado no alcanza para decidir si se puede reintentar, reconciliar o cerrar.

### Auditoría

**H9. El catálogo de eventos no cubre el ciclo de vida de la ejecución.**
Existen `HACIENDA_RESPONSE`, `PAD_LAUNCHED`, `PAD_RESULT` y `QUEUE_CLOSED` (`packages/core/src/schemas/audit.ts:7-19`; `001_init.sql:229-241`), pero no hay eventos para "intención encolada", "ejecución reclamada", "POST despachado", "reintento programado", "reconciliado", "duplicado suprimido" ni "terminal". La vista "¿Por qué?" no puede responder si hubo dos envíos.

**H10. La cadena de auditoría admite múltiples génesis por tenant.**
El índice `wires_audit_chain_idx` es único sobre `(tenant_id, prev_hash)` **con `WHERE prev_hash IS NOT NULL`** (`001_init.sql:256-259`). Las filas con `prev_hash NULL` no entran al índice, así que dos escritores concurrentes pueden crear dos eventos génesis y bifurcar la cadena; el comentario que afirma que solo hay un `NULL` por tenant no está respaldado por la base. Falta un índice único sobre `(tenant_id)` con `WHERE prev_hash IS NULL` y serializar la lectura de la cabeza de cadena.

**H11. La redacción no cubre este dominio.**
`redactAuditText` tapa URIs con credenciales, `pin|password|secret|token|...` e identificadores de 9 a 12 dígitos (`packages/core/src/redact.ts:5-13`). Una clave de Hacienda de 50 dígitos no tiene límites de palabra internos que hagan coincidir ese regex, y una cédula con guiones como `3-101-A00001` tampoco. Si el payload de auditoría guarda el XML del MR o la clave en claro, la PII sobrevive a la redacción.

**H12. El enum de actor no coincide entre la base y el esquema Zod.**
La base acepta `'rule','agent','human','robot','system'` en minúscula (`001_init.sql:242`); `AuditActorTypeSchema` usa `RULE|AGENT|HUMAN|ROBOT|SYSTEM` en mayúscula (`audit.ts:4`). Un escritor que use el valor del esquema viola el `CHECK` de la tabla y el evento de auditoría se pierde justo cuando importa.

### Power Automate (paso `pad`)

**H13. El paso `pad` tiene el mismo esquema sin idempotencia de escritura.**
El runbook permite relanzar el flujo pendiente (`runbook.md:98-106`) y `wires_executions` no impide una segunda ejecución `pad` terminada `OK` para la misma aprobación/documento. Si la primera corrida escribió la fila en el libro pero el puente no leyó el archivo de resultado, el relanzamiento puede escribirla dos veces. La idempotencia del libro es un problema distinto del de Hacienda y necesita su propia verificación contra el libro, no solo contra el estado de la ejecución.

### Referencia de Quimera (`@quimera/fiscal-outbox`)

El spec manda reusar el outbox fiscal de Quimera (`spec-bot-rpa.md:92,264`), y ese paquete existe en el repo hermano. Lo leído muestra qué conviene portar y qué no:

- **Bien resuelto:** `fob_fiscal_intents` tiene `UNIQUE (tenant_id, environment, operation_id, purpose)`; el worker reclama con `FOR UPDATE SKIP LOCKED` y lease con fencing token; hay un pestillo `_postDispatched` que se escribe **antes** del POST; tras un timeout el documento pasa a `INCIERTO` y solo se hace `GET` por clave antes de volver a enviar (`packages/fiscal-outbox/drizzle/0001_init_fob.sql:17-30`, `src/worker/claim.ts`, `src/worker/process-once.ts:321-360`). Es exactamente el patrón que le falta a `wires`.
- **Mal exportable tal cual:** `fob_fiscal_documents.clave` es `UNIQUE` global, sin tenant ni ambiente (`0001_init_fob.sql:36`). Con dos ambientes (sandbox y producción) o dos tenants, la misma clave colisiona y un envío de sandbox puede bloquear el de producción. El índice de `wires` debe incluir `tenant_id`, `ambiente` y `propósito`.
- **Gaps de la referencia:** en lo leído, el worker usa un backoff fijo de 5 s (`process-once.ts:32,349-353`), no maneja `Retry-After` ni un tope de intentos visible, y no tiene circuit breaker compartido entre workers. Esos puntos siguen siendo responsabilidad de `wires`.

## Riesgos

| ID | Escenario | Impacto | Disparado por |
| --- | --- | --- | --- |
| R-A | Caída o timeout después del POST; el worker reintenta y envía otro MR | Doble respuesta fiscal a la misma clave; estado contradictorio (ACCEPT y REJECT) | H3, H8 |
| R-B | Segunda aprobación/propuesta del mismo documento genera otra ejecución | Doble MR con contenido distinto para la misma factura | H1, H2, H4, H5 |
| R-C | Relanzamiento de Power Automate tras una corrida que sí escribió | Dos filas en el libro; crédito de IVA duplicado | H13 |
| R-D | 429 sin esperar el bloqueo de IP; varios workers reintentan a la vez | Bloqueo de 10 minutos, más 429 en cascada, facturas cerca del plazo sin responder | H7 |
| R-E | El proceso muere antes de persistir la intención | El MR nunca se envía y la factura vence; se pierde el crédito de IVA | H3 (falta de outbox) |
| R-F | Clave de idempotencia que cambia por `tipo` corregido o ambiente omitido | Sandbox bloquea producción, o un data-entry error abre una segunda ejecución | H6, H12 (Quimera) |
| R-G | Auditoría bifurcada o incompleta | No se puede demostrar exactamente-una-vez; el evento clave falta | H9, H10, H12 |
| R-H | Tope de intentos no global | Reintentos indefinidos hasta el vencimiento | H2 |

## Propuestas

### P1 · Una intención fiscal por clave, tipo, ambiente y propósito

Separar **identidad** (una fila por unidad fiscal) de **intentos** (append-only). La clave canónica propuesta:

```text
(tenant_id, clave, tipo, ambiente, proposito)
  ambiente  : 'sandbox' | 'production'   -- dimensión explícita y visible (ADR 0004)
  proposito : 'mensaje_receptor' | 'registro_libro'
```

`tipo` se toma de `wires_documents` y se valida contra la clave parseada; nunca del agente ni de la propuesta. Si el tipo no coincide, es una excepción que se escala, no una clave nueva. Si se confirma que la clave 4.4 ya codifica el tipo, `tipo` queda como atributo verificado y no como parte que pueda variar.

```sql
CREATE TABLE wires_fiscal_intents (
  id               uuid PRIMARY KEY,
  tenant_id        uuid NOT NULL REFERENCES wires_tenants (id),
  document_id      uuid NOT NULL REFERENCES wires_documents (id),
  clave            text NOT NULL CHECK (clave ~ '^[0-9]{50}$'),
  tipo             text NOT NULL,
  ambiente         text NOT NULL CHECK (ambiente IN ('sandbox', 'production')),
  proposito        text NOT NULL DEFAULT 'mensaje_receptor'
                   CHECK (proposito IN ('mensaje_receptor', 'registro_libro')),
  approval_id      uuid NOT NULL REFERENCES wires_approvals (id),
  proposal_id      uuid NOT NULL REFERENCES wires_proposals (id),
  content_hash     text NOT NULL CHECK (content_hash ~ '^[a-f0-9]{64}$'),
  mr_sha256        text NOT NULL CHECK (mr_sha256 ~ '^[a-f0-9]{64}$'),
  mr_artifact_ref  text NOT NULL,
  estado           text NOT NULL DEFAULT 'PENDIENTE' CHECK (estado IN (
                     'PENDIENTE',   -- encolada, sin reclamar
                     'RECLAMADA',   -- un worker la tomó con lease
                     'DESPACHADA',  -- el POST salió; esperando respuesta
                     'INCIERTO',    -- salió y no hay respuesta confiable
                     'ACEPTADA',    -- Hacienda aceptó el MR
                     'RECHAZADA',   -- Hacienda rechazó el MR (definitivo)
                     'ERROR',       -- fallo de negocio o intentos agotados
                     'CANCELADA'    -- la aprobación dejó de ser válida
                   )),
  intento          integer NOT NULL DEFAULT 0 CHECK (intento >= 0),
  lease_owner      text,
  lease_expires_at timestamptz,
  next_attempt_at  timestamptz,
  post_despachado  boolean NOT NULL DEFAULT false,
  ultimo_http      integer,
  ultimo_error     text,
  hacienda_estado  text,
  hacienda_detalle text,
  respuesta_ref    text,
  terminado_en     timestamptz,
  creado_en        timestamptz NOT NULL DEFAULT now(),
  actualizado_en   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, clave, tipo, ambiente, proposito)
);
```

`wires_executions` pasa a ser el registro de intentos (`intent_id`, `intento`, `accion POST|GET`, `http_status`, `respuesta_sha256`, `worker_id`, timestamps) con `UNIQUE (intent_id, intento, accion)`, o se reemplaza por `wires_fiscal_attempts`. La fila de intención no se reescribe después del despacho: el XML del MR que se envió queda congelado por `mr_sha256` y `mr_artifact_ref`.

### P2 · Encolar en la misma transacción que la compuerta

El único camino de salida debe ser:

```text
BEGIN
  verdict := ApprovalGate.check(proposal_id)   -- recalcula el hash ahora
  if not allowed: ROLLBACK / CANCELADA
  INSERT INTO wires_fiscal_intents (...) ON CONFLICT (clave canónica) DO NOTHING
  INSERT INTO wires_audit_events (INTENT_ENQUEUED ...)
COMMIT
```

Si el `INSERT` choca con una intención existente:
- no despachada: se reutiliza la intención (no se crea otra);
- despachada o terminal: se **rechaza** la segunda aprobación y se audita `DUPLICATE_SUPPRESSED`; nunca se reenvía el MR.

Esto convierte "aprobé dos veces" en un evento visible, no en dos POST.

### P3 · Worker con lease, fencing y pestillo antes del POST

```text
PENDIENTE --claim FOR UPDATE SKIP LOCKED--> RECLAMADA
RECLAMADA --verificar aprobación vigente--> CANCELADA (si ya no vale)
RECLAMADA --latch atómico antes de red--> DESPACHADA
DESPACHADA --respuesta aceptada--> ACEPTADA
DESPACHADA --respuesta rechazada definitiva--> RECHAZADA
DESPACHADA --timeout/5xx/429 ambiguo--> INCIERTO
INCIERTO/DESPACHADA --GET por clave--> ACEPTADA | RECHAZADA | sigue INCIERTO
DESPACHADA/INCIERTO --429 o 5xx--> PENDIENTE (backoff, mismo intento de POST)
ACEPTADA/RECHAZADA/ERROR/CANCELADA = terminal de la intención
```

Reglas:
1. Toda escritura del worker va con `WHERE id = ? AND lease_owner = ?` (fencing). Si el lease se perdió, se aborta, no se "corrige" el estado.
2. El pestillo `post_despachado = true` se confirma **antes** de llamar al transporte; si el proceso muere, el siguiente ciclo solo puede hacer GET.
3. Después del pestillo, un POST solo es admisible si una consulta a Hacienda dice que el comprobante no tiene respuesta y la política de reenvío lo autoriza explícitamente (con auditoría). El default es no.
4. El intento de POST se cuenta en la fila de intención; los GET de reconciliación no consumen ese tope.

### P4 · Reconciliar antes de reenviar; adoptar lo que ya existe

Antes del primer POST (y siempre que haya duda): consultar el estado del comprobante/MR en Hacienda por clave. Si ya hay una respuesta, se **adopta** (se guarda `respuesta_ref`, `hacienda_estado`) y se marca `ACEPTADA`, sin enviar. Esto cubre:
- un envío manual previo por TRIBU-CR;
- una base restaurada o un outbox perdido;
- un reinicio después de un POST cuyo resultado no se persistió.

La consulta por clave es la única fuente de verdad para salir de `INCIERTO`. Una respuesta "ya respondida" de Hacienda se clasifica como éxito reconciliado, no como error.

### P5 · Reintentos, 429 y circuit breaker

| Respuesta | Clasificación | ¿POST de nuevo? | Espera mínima |
| --- | --- | --- | --- |
| 429 con `Retry-After` | sistema | no hasta cumplirlo | `max(Retry-After, 10 min)` + jitter |
| 429 sin header | sistema | no | 10 min, 20 min, 40 min (tope 1 h) + jitter |
| 5xx | sistema | sí, con backoff | 30 s, 2 min, 10 min + jitter |
| timeout/reset después del POST | incierto | **no**: primero GET | GET a 5 s, 30 s, 2 min |
| 4xx de validación | negocio | no | excepción con detalle de Hacienda |
| "ya respondida" | reconciliación | no | terminal con la respuesta existente |

- El circuit breaker se comparte entre workers: estado en tabla (o un único proceso de salida), por `(ambiente, endpoint)`, abierto tras 3 fallos de sistema consecutivos, half-open con una sonda. Un 429 es un bloqueo global de IP: no se puede tratar como un fallo local de un worker.
- Un circuit breaker no reintenta; el planificador (`next_attempt_at` + un loop o job) es el que lo hace.
- Tras el tope de POST (3, como el resto del proyecto), la intención pasa a `ERROR` y a la bandeja de excepción de sistema con persona.
- El ambiente y el endpoint quedan en la URL/estado, nunca como un default silencioso.

### P6 · Guardia terminal por documento y por paso

Además de la unicidad de P1:
- un índice único parcial que impida dos terminales `ACEPTADA` por unidad fiscal (la `UNIQUE` de P1 ya lo hace si hay una sola fila por unidad; si se separan intentos, `UNIQUE (intent_id) WHERE estado='ACEPTADA'`).
- una guarda de transición en `wires_documents.estado`: una vez que Hacienda aceptó el MR, no se puede volver a `PROPUESTO`/`APROBADO`/`EJECUTANDO` para el mismo `(clave, ambiente)`; una propuesta nueva queda como intento de rectificación explícito o se rechaza.
- para `pad`: `UNIQUE (approval_id, paso) WHERE estado='OK'` no alcanza si hay varias aprobaciones; usar `UNIQUE (document_id, paso) WHERE estado='OK'` (denormalizando `document_id`) y, sobre todo, que el flujo verifique el libro antes de escribir: si ya existe una fila para el `proposal_id`/`clave`, no escribe y reporta "ya registrada".

### P7 · Qué se audita

Hoy se auditan hitos (`DOCUMENT_RECEIVED`, reglas, propuesta, aprobación, `HACIENDA_RESPONSE`, `PAD_*`, `QUEUE_CLOSED`) con cadena por tenant. Para poder probar exactamente-una-vez, cada unidad fiscal necesita esta secuencia mínima:

| Evento | Cuándo | Payload permitido (allowlist) |
| --- | --- | --- |
| `INTENT_ENQUEUED` | P2 | `intent_id`, `approval_id`, `content_hash`, `clave_sha256`, `tipo`, `ambiente`, `mr_sha256` |
| `EXECUTION_CLAIMED` | claim | `intent_id`, `worker_id`, `lease_expires_at` |
| `MR_POST_DISPATCHED` | antes del POST | `intent_id`, `intento`, `mr_sha256` |
| `HACIENDA_RESPONSE` | cada respuesta | `intent_id`, `intento`, `http_status`, `hacienda_estado`, `hacienda_detalle` redactado, `respuesta_sha256` |
| `EXECUTION_RETRY_SCHEDULED` | backoff | `intent_id`, `causa`, `backoff_ms`, `next_attempt_at` |
| `EXECUTION_RECONCILED` | GET | `intent_id`, `resultado`, `respuesta_sha256` |
| `EXECUTION_DUPLICATE_SUPPRESSED` | segunda aprobación/ejecución | `intent_id`, `approval_id` competidora, `motivo` |
| `EXECUTION_TERMINAL` | terminal | `intent_id`, `estado_final`, `respuesta_ref` |
| `PAD_LAUNCHED` / `PAD_RESULT` | salida | `intent_id`, `pad_run_id`, `resultado` |
| `PAD_DUPLICATE_SUPPRESSED` | relanzamiento con fila ya escrita | `intent_id`, `fila_ref` |
| `QUEUE_CLOSED` | cierre | `queue_item_id`, `resultado` |

Reglas de auditoría:
- **Allowlist, no blocklist:** nunca guardar el XML del MR, la clave en claro, cédulas, tokens ni `Authorization`. `redactAuditText` no alcanza para claves de 50 dígitos ni para cédulas alfanuméricas (H11); se guarda `clave_sha256` y el hash del XML.
- **Misma transacción:** el cambio de estado y su evento se escriben juntos; no puede haber `ACEPTADA` sin `HACIENDA_RESPONSE`.
- **Cadena serializada:** advisory lock por tenant (o un único escritor) al leer la cabeza y insertar; índice único de génesis `(tenant_id) WHERE prev_hash IS NULL`; reintento ante violación de unicidad. Si no, la cadena se bifurca (H10).
- **Actor correcto:** worker = `system` (o `robot`), persona = `human`, con `actor_id` real. Unificar mayúsculas/minúsculas entre Zod y SQL (H12).

Consultas de control (deben devolver 0):

```sql
-- ¿alguna clave con más de un POST despachado?
SELECT clave, count(*) FROM wires_fiscal_intents
WHERE post_despachado GROUP BY clave, tipo, ambiente HAVING count(*) > 1;

-- ¿alguna clave con más de una respuesta terminal de Hacienda?
SELECT clave, count(*) FROM wires_fiscal_intents
WHERE estado = 'ACEPTADA' GROUP BY clave, tipo, ambiente HAVING count(*) > 1;

-- ¿alguna fila del libro sin PAD_RESULT OK en la auditoría?
-- (join libro ↔ PAD_RESULT ↔ intento ACEPTADO)
```

Y anclar el hash de la cabeza de cadena del día en un lugar inmutable (el propio `001_init.sql:304-307` ya lo anota como pendiente): sin eso, un borrado total de la cola de auditoría no se detecta.

## Qué no verifiqué

- No ejecuté nada: ni tests, ni Postgres, ni el sandbox de Hacienda. `wires` no tiene hoy implementación del outbox; todo lo anterior es a nivel de esquema y diseño.
- La semántica real de Hacienda ante un MR duplicado: código HTTP, mensaje exacto, si permite rectificar una respuesta anterior, y si `getComprobante` informa el estado del **MR** o solo el del comprobante. No tuve credenciales ni acceso al sandbox.
- La forma exacta de `buildMensajeReceptorXml` y si es determinística para los mismos datos (fechas o firmas internas podrían cambiar el XML entre reintentos). El SDK no está instalado en `wires`; no leí su fuente.
- Si la clave 4.4 codifica el tipo de comprobante. El fixture sintético no lo confirma: partiendo la clave como país/fecha/cédula/tipo, el tipo sale `00` (`evals/wires/synthetic/synthetic-valid-baseline.xml:3`), así que no es evidencia de la estructura real.
- El comportamiento de Orchestrator con los reintentos de cola y de Power Automate con el diálogo de confirmación: no hay tenant ni máquina Windows en esta corrida.
- La implementación completa de `@quimera/fiscal-outbox`: leí el esquema, `claim.ts`, `process-once.ts` y `persist-delivery.ts`; no corrí su suite. Su manejo de 429, `Retry-After` y tope de intentos no aparece en lo leído, pero no revisé todos sus archivos.
- La concurrencia real de la cadena de auditoría y el comportamiento de RLS: solo razoné sobre los índices del esquema, sin ejecutar transacciones concurrentes.
- El cálculo de los 8 días hábiles, feriados y plazos: no es el tema de este informe y no lo verifiqué.
