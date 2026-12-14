# 37 · Diseño de la cola de Orchestrator para la ingesta

- **Fecha:** 2026-12-13
- **Alcance:** solo lectura sobre el repo `wires` (`packages/wires-core/migrations/001_init.sql`, `packages/wires-core/src/{ingest,ports,deadline,store/memory}.ts`, `packages/wires-core/src/xml/safe-parse.ts`, `rpa/uipath/CuadraIngesta/README.md`, `docs/wires/{proceso,runbook,seguridad}.md`, ADR 0006 y los informes 07, 20 y 23 de `reports/wave-01/`) más la página "About Queues and Transactions" de la documentación de UiPath Orchestrator, consultada directamente el 2026-12-13.
- **Estado:** diseño. No hay robot, ni cola creada, ni servidor HTTP `/ingest`, ni tenant de UiPath; este informe propone el contrato entre la cola y wires.
- **Veredicto en una línea:** la cola de Orchestrator sirve para la **ingesta** (minutos), no para el ciclo de vida del documento; los seis estados pedidos no existen como tales en Orchestrator (hay que mapearlos), y la unicidad que evita duplicados no puede vivir en la cola sino en el índice único de Postgres.

## Contexto

Orchestrator es la pieza de entrada: un disparador por horario corre el robot desatendido, el robot lee Gmail, baja los adjuntos y encola un elemento por adjunto con su plazo, y llama `POST /ingest` de wires. La cola es lo que da estado, reintentos y trazabilidad al trabajo del robot sin gastar la cuota MCP de UiPath (ADR 0006; informe 23).

Lo que existe hoy en el repo (leído, no ejecutado):

- La tabla `wires_documents` ya tiene `uipath_queue_item_id`, `deadline_at`, `estado` y el índice único `(tenant_id, clave)` ([001_init.sql](../../packages/wires-core/migrations/001_init.sql):38-94).
- `IngestService` implementa `/ingest` a nivel de dominio: parsea solo XML, corre R1–R8, detecta duplicado por clave y guarda el documento ([ingest.ts](../../packages/wires-core/src/ingest.ts):47-193). No hay servidor HTTP ni store Postgres (solo `InMemoryDocumentStore`).
- El plazo se calcula con `deadlineFor = addBusinessDays(fechaEmision, 8)` ([deadline.ts](../../packages/wires-core/src/deadline.ts):120-126), con feriados aproximados.
- El robot aún no existe: `rpa/uipath/CuadraIngesta/` tiene un README de diseño y `project.json` ([README](../../rpa/uipath/CuadraIngesta/README.md):1-115).

Deriva de nombres que afecta el diseño: el spec y el README hablan de `CuadraIngestaQueue`, mientras el ADR 0006 y el runbook hablan de `WiresIngesta` y `WiresReprocesar`. La cola debe tener un nombre único antes de crear nada.

Una precisión estructural: Orchestrator no tiene "columnas" libres. Un elemento de cola expone `Reference`, `Priority`, `Deadline`, `Postpone`, `SpecificContent` (JSON), `Output` (JSON), `Progress`, `Analytics` y estado. Lo que en el pedido son columnas (`clave`, `sha256`, `deadline`, `messageId`, `adjunto`) se reparte entre `Reference`, `SpecificContent`, `Output` y el `Deadline` nativo.

## Hallazgos

### 1. Los seis estados no son estados nativos de Orchestrator

Orchestrator maneja estados de ítem (`New`, `In Progress`, `Failed`, `Successful`, `Abandoned`, `Retried`, `Deleted`) y, aparte, estados de revisión que "solo aplican a elementos abandonados o fallidos con una excepción de negocio o de aplicación" (documentación de UiPath consultada). `BusinessException` y `SystemException` (en la jerga de UiPath, `ApplicationException` para el tipo registrado) son **tipos de excepción con los que se cierra un elemento fallido**, no estados. `Retried` no es terminal: el elemento original queda así y Orchestrator vuelve a encolar trabajo hasta `MaxRetry`.

Consecuencia: si el diseño trata los seis nombres como estados, los tableros mienten. Hay que definir un estado canónico propio y un mapeo explícito:

| Estado conceptual | Estado nativo de Orchestrator | Dónde queda el motivo | ¿Reintenta? |
| --- | --- | --- | --- |
| New | New | SpecificContent | — |
| InProgress | In Progress | Progress | — |
| Retried | Retried (intento anterior) → trabajo nuevo | Output (`retryNo` si existe) | Automático |
| Successful | Successful | Output | No |
| BusinessException | Failed + `ProcessingExceptionType = BusinessException` (revisión Pending/None) | Output + `wires_documents.estado` | No |
| SystemException | Failed + `ApplicationException` → Retried hasta MaxRetry → Failed | Output + logs | Sí, hasta MaxRetry |
| (falta) Abandoned | Abandoned | Sin dueño | Manual |
| (falta) Deleted | Deleted | Retención | No |

El más importante de los que faltan es **Abandoned**: el robot se cae o el job se mata, el elemento queda In Progress y después abandonado sin que nadie lo mire. Sin un estado para eso, el diseño cubre el mundo feliz y las excepciones, pero no el caso más común (un proceso que muere).

### 2. Dos ciclos de vida incompatibles para el mismo elemento

- El README del robot cierra el elemento en el paso 5: `2xx → Success` después de `/ingest` ([README:46-49](../../rpa/uipath/CuadraIngesta/README.md):46-49).
- El diagrama del proceso y el runbook lo cierran al final: "cerrar elemento de cola como exitoso" solo cuando Power Automate escribió la fila ([proceso.md:38](../../docs/wires/proceso.md):38; [runbook.md:108-112](../../docs/wires/runbook.md):108-112)).

No pueden ser las dos. Entre `/ingest` y la escritura en el libro hay una persona aprobando: días, fines de semana y el plazo de 8 días hábiles. Un elemento desatendido no puede quedar In Progress durante días esperando una aprobación humana; REFramework está pensado para transacciones de minutos, y el robot (y la máquina) no están disponibles de forma continua. Además, con un solo robot desatendido, un elemento retenido compite con la siguiente corrida.

La propuesta (sección de propuestas): el elemento de ingesta se cierra con el resultado de `/ingest`; el resto del ciclo de vida vive en `wires_documents`/`wires_executions`; si se quiere una cola para el paso de PAD, que sea otra cola con otro SLA.

### 3. Columnas: qué va en Reference, SpecificContent, Output y Deadline

`Reference` es el único campo con unicidad nativa y con búsqueda. Debe ser estable y por adjunto: `<gmailMessageId>/<adjuntoIndice>/<adjuntoNombre>`. **No debe ser la clave**:

- Para un PDF sin XML la clave aún no existe.
- El XML y el PDF de la misma factura comparten clave: si la Reference fuera la clave, el segundo adjunto chocaría como referencia duplicada y no podría encolarse.
- Una factura corregida del mismo proveedor puede traer la misma clave y bloquearía el nuevo intento.
- La unicidad nativa no aplica a elementos retried/deleted (documentación de UiPath consultada), así que la Reference tampoco es una garantía de idempotencia perfecta.

`SpecificContent` propuesto (JSON, validado con JSON Schema en la cola):

```json
{
  "tenantId": "uuid",
  "clave": "506...",
  "adjuntoSha256": "64 hex",
  "gmailMessageId": "...",
  "adjuntoNombre": "FE-0001.xml",
  "adjuntoIndice": 1,
  "tipo": "XML",
  "recibidoEn": "2026-12-13T15:04:05-06:00",
  "deadlineAt": "2027-01-08T00:00:00-06:00"
}
```

- `clave`: `""` cuando es PDF; regex de la cola `^[0-9]{0,50}$` (la misma laxitud que `wires_documents.clave`, [001_init.sql:42-45](../../packages/wires-core/migrations/001_init.sql):42-45)).
- `adjuntoSha256`: el hash de **los bytes exactos** que se descargaron. Ojo: wires calcula `xml_sha256` sobre el string XML que recibe ([safe-parse.ts:259](../../packages/wires-core/src/xml/safe-parse.ts):259), no sobre el archivo; si el robot manda UTF-8 con BOM, CRLF o una normalización distinta, los hashes no coinciden. Hay que definir uno: hash de bytes en el robot y verificación del lado de wires sobre el cuerpo HTTP tal cual llega.
- `deadlineAt`: copia del vencimiento para auditoría y para el `Deadline` nativo; la fuente autoritativa se discute en el hallazgo 7.
- Nunca el XML/PDF completo: el límite de Specific Data es **256 000 caracteres o 512 000 bytes** (documentación de UiPath consultada) y además sería PII en claro en Orchestrator. El archivo va por referencia (`artifact_ref`/storage temporal).

`Output` propuesto al cerrar:

```json
{
  "httpStatus": 200,
  "ingestEstado": "EN_REVISION",
  "documentId": "uuid",
  "clave": "506...",
  "motivo": null,
  "reglasFallidas": [],
  "duplicadoDe": null,
  "deadlineAt": "2027-01-08T00:00:00-06:00",
  "retryNo": 0
}
```

El `Deadline` nativo (fecha) debe estar seteado: Orchestrator procesa primero los elementos con Deadline, ordenados por prioridad y luego por vencimiento (documentación consultada). Eso es justo lo que se quiere para una factura a 2 días hábiles. Si en cambio se deja vacío y se habilita "SLA predictions", Orchestrator lo completa solo y además fuerza prioridad High para los elementos nuevos; no conviene usar las dos cosas a la vez.

### 4. Unicidad: la cola no puede ser la autoridad

Hoy:

- `wires_documents_tenant_clave_idx` es el único `(tenant_id, clave)` ([001_init.sql:84-85](../../packages/wires-core/migrations/001_init.sql):84-85)).
- `uipath_queue_item_id` tiene solo un índice parcial no único ([001_init.sql:92-94](../../packages/wires-core/migrations/001_init.sql):92-94)).
- No hay único por `xml_sha256`, ni clave de idempotencia de ingesta, ni tabla que relacione varios elementos de cola con un documento.

Qué garantiza y qué no la cola:

- La unicidad de Reference (si se activa) evita reencolar el **mismo adjunto**. No evita la misma factura en dos correos distintos (distinto messageId), ni el XML+PDF de la misma factura, ni el mismo PDF reenviado con otros bytes.
- Los elementos retried quedan exentos de la unicidad (documentación consultada): durante un reintento puede convivir más de un elemento con la misma Reference.
- Agregar una Reference duplicada hace fallar el job con `Duplicate Reference` (documentación consultada), no devuelve el elemento existente. El robot tiene que tratar ese fault como "ya encolado, seguí", no como excepción de sistema.

La autoridad de "documento único" es Postgres: `(tenant_id, clave)` para XML y una clave de idempotencia explícita para el resto. La cola es at-least-once; el documento es at-most-once.

### 5. "Duplicado" es el camino de recuperación, no una excepción de negocio

`/ingest` devuelve `DUPLICADO` tanto si la factura ya estaba (caso normal: el mismo XML en dos correos, o reintento después de un timeout/5xx donde la escritura sí ocurrió) como si un XML distinto trae la misma clave (colisión/anomalía). Hoy `IngestService` no compara hashes: devuelve el documento existente y escribe un evento `EXCEPTION_RAISED` R4 en cada reintento ([ingest.ts:80-101](../../packages/wires-core/src/ingest.ts):80-101).

Si el robot cierra DUPLICADO como Business Exception (README), entonces:

- Un 5xx después de guardar el documento se convierte en una "excepción de negocio" que necesita a una persona, aunque no haya nada que hacer (el runbook dice "Nadie" para clave duplicada).
- El tablero de excepciones de negocio se llena de ruido y las excepciones reales se pierden.
- Cada reintento agrega un evento de auditoría que no corresponde.

Propuesta: mismo `sha256` → cerrar Successful con `ingestEstado = DUPLICADO` (o un estado de output `YA_EXISTIA`); `sha256` distinto con la misma clave → Business Exception para una persona. Y en wires, manejar la violación de unicidad `23505` como duplicado (hoy la carrera `findByClave` → `saveDocument` no está capturada; es la brecha S10 de [seguridad.md:116](../../docs/wires/seguridad.md):116)).

### 6. Reintentos

- `MaxRetry = 3` a nivel de cola ([README:21](../../rpa/uipath/CuadraIngesta/README.md):21). Una excepción de negocio no reintenta nunca.
- 429/5xx/timeout/red/Gmail → SystemException y reintento. El 429 de Hacienda tiene bloqueo de IP de 10 minutos: reintentar en bucle solo alarga el bloqueo (runbook).
- 401/403/token vencido → es de sistema, pero reintentar no lo arregla: se necesita intervención. Si se cierra como SystemException, quema los 3 intentos y termina Failed igual. Mejor: un estado de output `REQUIERE_INTERVENCION`, sin retry, y aviso.
- 400/422 de regla rota → BusinessException, sin retry.
- Elemento In Progress colgado (robot caído) → Abandoned; monitorear antigüedad y no reintentar automáticamente más de una vez.
- Después de MaxRetry: Failed; se escala a persona (o `WiresReprocesar` por MCP con presupuesto, informe 23).
- Cada reintento vuelve a ejecutar R6/R7 (Hacienda y pasaporte) si el documento no quedó guardado → amplifica rate limits. La idempotencia por elemento+intento lo evita.

### 7. SLA por plazo

Hay tres relojes distintos que no deben confundirse:

| Reloj | Qué mide | Dónde vive | Qué dispara |
| --- | --- | --- | --- |
| SLA de ingesta | elemento creado → `/ingest` respondió | Orchestrator | alerta operativa (por ejemplo, p95 de 1 h hábil) |
| Plazo legal | ahora → `deadline_at` (8 días hábiles) | wires (`wires_documents`) | aviso a 2 días hábiles; VENCIDO |
| SLA de cola | Deadline nativo del elemento | Orchestrator | orden de procesamiento y aviso de SLA |

- El `Deadline` del elemento debe salir de wires (fuente única), no de una cuenta paralela del robot. El README dice que el robot no mantiene su propia tabla de feriados ([README:23](../../rpa/uipath/CuadraIngesta/README.md):23), pero el flujo encola **antes** de llamar a `/ingest` ([README:41-45](../../rpa/uipath/CuadraIngesta/README.md):41-45): en ese orden el robot no tiene de dónde sacar el plazo sin calcularlo él mismo.
- Hay dos fórmulas en el repo y no son equivalentes: `deadlineFor` suma 8 días hábiles a la fecha de emisión ([deadline.ts:120-126](../../packages/wires-core/src/deadline.ts):120-126), mientras [proceso.md:54](../../docs/wires/proceso.md):54 dice "8 días hábiles del mes siguiente" (Resolución DGT-R-063-2018). Para una factura del 30 de diciembre la diferencia es de semanas. La cola no debe elegir: debe consumir la misma función que wires, y la discrepancia hay que resolverla en `wires-core` antes de medir SLA.
- Zona horaria: el plazo se calcula a medianoche local de Costa Rica ([deadline.ts:3-9](../../packages/wires-core/src/deadline.ts):3-9); Orchestrator muestra la hora del tenant. Guardar ISO con offset y comparar siempre en la misma zona.
- Plazo vencido: no es un reintento. El documento pasa a VENCIDO, el elemento se cierra como Business Exception ("plazo vencido, se perdió el crédito") y va a una persona. Reintentar la ingesta después del vencimiento no recupera nada.
- PDF sin clave: hasta que la extracción dé `fechaEmision`, el plazo es una estimación por fecha de correo; marcarlo como provisorio y recalcular al extraer.

### 8. Correlación con wires_documents

- El único vínculo es `wires_documents.uipath_queue_item_id` ([001_init.sql:63](../../packages/wires-core/migrations/001_init.sql):63), escrito una vez al crear el documento desde `IngestRequest.uipathQueueItemId` ([ingest.ts:144](../../packages/wires-core/src/ingest.ts):144). Es texto, no único, y no guarda intento. Si un reintento es un elemento nuevo con otro id, el documento sigue apuntando al primero y el último intento no se puede correlacionar. Si el mismo elemento se reintenta con el mismo id, no se distingue intento.
- `gmailMessageId` y el nombre del adjunto no se guardan en `wires_documents` ni en el payload de auditoría de `DOCUMENT_RECEIVED` ([ingest.ts:154-170](../../packages/wires-core/src/ingest.ts):154-170). El rastro correo → documento depende de que el elemento de cola exista y de su Reference; cuando la retención de Orchestrator lo borre, se pierde. El informe 07 ya lo anotó ([07-test-plan-e2e.md:52](07-test-plan-e2e.md):52).
- `xml_sha256` es obligatorio en la tabla ([001_init.sql:58](../../packages/wires-core/migrations/001_init.sql):58) pero `artifact_ref` cae a `sha256:<hash>` cuando el robot no manda una ruta ([ingest.ts:142](../../packages/wires-core/src/ingest.ts):142): un hash no es una referencia recuperable al archivo.
- Los enums de estado no coinciden entre `ports.ts` (RECIBIDO…EJECUTADO, ERROR) y el CHECK de la tabla (RECIBIDO…VENCIDO) ([04-test-plan-mcp-tools.md:66](04-test-plan-mcp-tools.md):66). La cola necesita un mapeo único contra el enum SQL, no contra el de TypeScript.
- `/ingest` hoy solo acepta XML (`IngestRequest.xml: string`, [ingest.ts:17-23](../../packages/wires-core/src/ingest.ts):17-23): no hay ruta para el PDF que la cola sí va a encolar.

## Riesgos

| # | Riesgo | Impacto | Señal temprana |
| --- | --- | --- | --- |
| 1 | Dos ciclos de vida (cierra en `/ingest` vs al final) | Alto: elementos In Progress por días, bloqueos, SLA falso | Elementos abiertos con edad > 1 día |
| 2 | Estados conceptuales tratados como nativos | Medio: tableros y alertas incorrectos | BusinessException contadas como Failed genéricas |
| 3 | Duplicado tratado como excepción de negocio | Alto: ruido, personas mirando lo que no hay que hacer | Proporción de "duplicados" en la bandeja |
| 4 | Unicidad solo en la cola | Alto: doble documento / doble MR | Dos filas con la misma clave |
| 5 | Reference = clave | Medio: XML+PDF no se pueden encolar; factura corregida bloqueada | Fault de Duplicate Reference |
| 6 | Deadline calculado por el robot o con otra fórmula | Alto: SLA legal vencido sin aviso | `deadline_at` de cola ≠ `wires_documents.deadline_at` |
| 7 | Retry tras 5xx con escritura hecha | Medio: excepción falsa o doble evento | Eventos EXCEPTION_RAISED R4 repetidos |
| 8 | Token vencido quemando reintentos | Medio: elemento Failed sin diagnóstico | 3 intentos con el mismo 401 |
| 9 | Elemento abandonado (robot caído) | Alto: factura sin procesar hasta el vencimiento | Elementos In Progress sin heartbeat |
| 10 | PII en SpecificContent/Logs | Alto: XML, cédulas o correo completo en Orchestrator | Campos fuera del esquema permitido |
| 11 | Retención de la cola borra la trazabilidad | Medio: no se puede ir de la fila al correo | Reference sin documento / documento sin item |
| 12 | Dos adjuntos homónimos en un correo | Bajo-medio: colisión de Reference | Duplicate Reference dentro del mismo correo |
| 13 | PDF encolado sin ruta de ingesta | Medio: elemento imposible de cerrar bien | Items PDF en EXCEPCION sistemática |
| 14 | Correo marcado leído con adjuntos a medias | Medio: adjunto perdido | Etiqueta Procesado sin documento |

## Propuestas

### P0 · Contrato de la cola

1. **Un solo nombre y un solo rol.** `WiresIngestaQueue` (o `CuadraIngestaQueue`, pero uno) para ingesta, con `MaxRetry = 3` y Reference única activada. El elemento de ingesta se cierra con el resultado de `/ingest`; no espera aprobación humana.
2. **Reference = `<gmailMessageId>/<adjuntoIndice>/<adjuntoNombre>`** (sanitizada y acotada). La clave va en SpecificContent, nunca en Reference.
3. **SpecificContent con esquema de validación** (el JSON del hallazgo 3) y límite de tamaño; nunca el archivo dentro del elemento. Si el esquema de la cola no valida, el elemento falla como Business Exception (documentación de UiPath): eso es un bug de configuración y debe alertar, no confundirse con un documento inválido.
4. **Output con el resultado de `/ingest`** (documentId, estado, motivo, reglas fallidas, deadline autoritativo) para que la cola sea consultable sin abrir wires.
5. **Deadline nativo seteado por wires.** El robot encola sin plazo definitivo, llama a `/ingest` y actualiza el Deadline/Output con lo que responde. Si no se puede actualizar el Deadline de un elemento en curso, el `Deadline` nativo queda como provisional (fecha de correo + margen) y el plazo legal autoritativo vive solo en `wires_documents.deadline_at`; el vigilante de wires avisa igual. Nunca al revés (la cola no puede ser más optimista que el plazo legal).

### P0 · Idempotencia y unicidad

6. **Recibos de ingesta en Postgres** para que un reintento no reejecute reglas ni ensucie la auditoría:

```text
wires_ingest_receipts
  idempotency_key  text primary key   -- <queue_item_id>:<intento>
  tenant_id        uuid not null
  document_id      uuid null references wires_documents (id)
  estado           text not null     -- EN_REVISION | EXCEPCION | DUPLICADO | ARCHIVADO
  respuesta        jsonb not null    -- el IngestResult exacto que se devolvió
  creado_en        timestamptz not null default now()
```

`/ingest` busca el recibo primero; si existe, devuelve la misma respuesta sin volver a correr R1–R8. El intento tiene que venir del robot (retry number del elemento o un GUID por corrida) porque el contador de reintentos de Orchestrator no es confiable de leer.

7. **Mapeo documento → elementos, no una columna suelta:**

```text
wires_queue_items
  queue_item_id  text primary key    -- id de Orchestrator
  reference      text not null
  attempt        integer not null default 1
  document_id    uuid null references wires_documents (id) on delete set null
  estado_cola    text not null        -- New | InProgress | Retried | Successful | Failed | Abandoned
  excepcion      text null           -- BusinessException | SystemException | null
  deadline_at    timestamptz null
  creado_en      timestamptz not null
  cerrado_en     timestamptz null
  unique (reference, attempt)
```

`wires_documents.uipath_queue_item_id` queda como "primer elemento" (o se deprecia) y la relación completa vive acá. Agregar `gmail_message_id` y `adjunto_nombre` al documento o, como mínimo, al payload de auditoría `DOCUMENT_RECEIVED`.

8. **Manejo explícito del duplicado y de la carrera:** capturar `23505` en `saveDocument` y devolver el documento existente; comparar `xml_sha256`; mismo hash → Successful en la cola; hash distinto → Business Exception. El evento de auditoría por duplicado se escribe una vez por intento, no en cada reintento.

9. **Un elemento por documento lógico, no por adjunto ciego:** si el correo trae XML y PDF de la misma factura, procesar el XML y archivar el PDF como artefacto auxiliar (el diagrama de [proceso.md:12-19](../../docs/wires/proceso.md):12-19) lo dice: el PDF solo se usa si no hay XML). El README actual ("por cada adjunto XML o PDF") contradice ese flujo y duplica elementos con la misma clave.

### P0 · Reintentos y cierre

10. **Tabla de mapeo `/ingest` → cierre de cola:**

| Respuesta de `/ingest` | Cierre | Retry |
| --- | --- | --- |
| EN_REVISION | Successful | No |
| EXCEPCION (R1/R2/R5/R6/R7/R8, PDF baja confianza) | BusinessException | No |
| ARCHIVADO por R3 | BusinessException (persona confirma) | No |
| ARCHIVADO por XML inválido | BusinessException | No |
| DUPLICADO, mismo sha256 | Successful (`ingestEstado=DUPLICADO`) | No |
| DUPLICADO, sha256 distinto | BusinessException | No |
| 400/422 | BusinessException | No |
| 429/5xx/timeout/red/Gmail | SystemException | Sí, MaxRetry |
| 401/403/token | SystemException + `REQUIERE_INTERVENCION` | Una vez, luego persona |

11. **Abandoned y heartbeat:** `Set Transaction Progress` mientras corre; monitor de elementos In Progress con antigüedad mayor al timeout; al abandonado se lo revisa a mano, no se lo reintenta en bucle.

12. **Plazo vencido:** cerrar como Business Exception con motivo `PLAZO_VENCIDO`, marcar el documento VENCIDO y avisar a persona/contador. Sin retry.

### P1 · Observabilidad

13. Métricas de cola: elementos por estado, retried, abandoned, antigüedad de New, tiempo a cierre p50/p95, excepciones por motivo, duplicados por tipo de hash, elementos sin documento y documentos con `uipath_queue_item_id` que no existen en Orchestrator.
14. Alertas: In Progress > 30 min; New > 6 h en horario de oficina; Failed > 0 con plazos a 2 días; cualquier BusinessException de R3 o de "hash distinto".
15. Reconciliación diaria Orchestrator ↔ Postgres (consulta sobre `wires_queue_items` y `wires_documents`), con cola de diferencias para una persona.

### P2 · Después del MVP

16. Exportar Analytics Data (si se habilita) a Postgres para conservar la trazabilidad más allá de la retención de la cola.
17. Cola separada para la salida PAD si se decide que el cierre del elemento es al final (hoy recomendado: no; `wires_executions` ya cubre ese paso).
18. Integrar el presupuesto de 50 llamadas MCP del informe 23: el reproceso por MCP no debe reusar el mismo elemento sin presupuesto.

### Invariantes que deberían quedar escritos

1. La cola es at-least-once; el documento es at-most-once (`(tenant_id, clave)` en Postgres).
2. La clave nunca es la Reference.
3. Un elemento de ingesta no espera aprobación humana: se cierra con `/ingest`.
4. Duplicado con el mismo hash no es excepción de negocio.
5. Una excepción de negocio nunca reintenta; una de sistema reintenta como máximo 3 veces.
6. El plazo autoritativo es el de `wires_documents.deadline_at`, calculado por wires; la cola lo copia.
7. Ningún adjunto viaja dentro del elemento de cola.
8. Todo elemento cerrado tiene documento asociado o un motivo explícito de por qué no.

## Qué no verifiqué

- El enum completo de estados de elemento y su semántica exacta en Orchestrator (Successful, In Progress, Deleted; transiciones). Solo consulté la página "About Queues and Transactions" y ahí no está la lista completa; web search no estaba disponible en esta sesión (HTTP 402) y no pude navegar otras páginas.
- Si un reintento crea un elemento nuevo con otro id o reusa el mismo, y cómo lo expone la API/actividades (`RetryNo`, `Retried`).
- Si `Update Queue Item` puede cambiar `Deadline`/`SpecificContent` de un elemento In Progress.
- La semántica exacta de `MaxRetry` (demora entre intentos, si cuenta solo excepciones de aplicación, si el elemento retried conserva la Reference).
- Qué pasa exactamente al agregar una Reference ya existente en estado Successful, Failed o In Progress (la documentación dice que la unicidad aplica a todo salvo deleted/retried, pero no probé el error).
- Límites de longitud de `Reference` y de `Output`, y la retención por defecto de elementos de cola y de logs de Orchestrator.
- Si el `Deadline` nativo es timezone-aware y cómo lo muestra el tenant en Costa Rica.
- Comportamiento del conector de Gmail en Integration Service en el plan Community (no hay tenant).
- Las actividades `UiPath.GSuite.Activities` y REFramework concretas (`Add Queue Item`, `Set Transaction Status`, `Retry Current Transaction`): no hay Studio ni robot.
- El calendario oficial de Hacienda y cuál de las dos fórmulas del plazo es la legalmente correcta; solo leí lo que el repo dice.
- Si el SHA-256 que calcula el robot sobre el archivo coincide con `xml_sha256` de wires para XML reales (BOM, encoding, CRLF); no corrí nada.
- La implementación HTTP de `/ingest`: no existe servidor HTTP en el repo, solo `IngestService`.
- El store Postgres de documentos: solo hay `InMemoryDocumentStore`; los índices de la migración no se ejecutaron contra una base en esta tarea.
- Nada de UiPath se probó en un tenant real: no hay credenciales ni tenant en este repo.
- No toqué ningún otro archivo: este informe es el único artefacto escrito por esta tarea.
