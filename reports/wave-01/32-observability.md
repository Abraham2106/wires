# 32 · Observabilidad: reconstruir el "por qué" de una factura

- **Fecha:** 2026-12-13
- **Modo:** revisión de solo lectura (el único archivo escrito es este informe; no se instalaron dependencias ni se ejecutaron pruebas)
- **Repo:** `wires` (`C:\Users\solan\Documents\Personal\Hacks\wires`) · sin commits: todo el árbol figura como `??`
- **Spec de referencia:** `spec-bot-rpa.md` (Cuadra / wires), sección "Auditoría y explicabilidad" y "Métricas"
- **Alcance:** eventos de auditoría existentes, qué falta para reconstruir el "por qué" de una factura, logs de PAD y Orchestrator, correlación por `documentId` / `proposalId` / clave, métricas medibles y qué nunca se loguea.
- **Fuera de alcance / ya cubierto:** la criptografía de la cadena `prev_hash`/`event_hash` (preimage, concurrencia, inmutabilidad, anclaje) está analizada en `22-audit-chain-integrity.md`; la redacción de secretos en `17-secrets-handling.md`; la privacidad del set de datos en `08-test-data-privacy.md`. Acá se cruzan solo donde afectan la observabilidad del flujo.

## Contexto

`wires` recibe facturas electrónicas de una pyme, corre reglas deterministas R1–R8, propone la cuenta contable y el Mensaje Receptor, y no ejecuta nada hasta que una persona aprueba el hash exacto del contenido. La promesa de observabilidad del spec es concreta: **cada fila del libro de compras se puede rastrear hasta el correo que la originó, y la consola puede mostrar "¿Por qué?" por factura** (`spec-bot-rpa.md:285-289`).

Lo que existe hoy en el repo para cumplir eso:

| Pieza | Ubicación | Estado real |
| --- | --- | --- |
| Catálogo de 11 tipos de evento | `packages/core/src/schemas/audit.ts:7-20` | Definido (Zod) |
| Envelope del evento | `packages/core/src/schemas/audit.ts:23-36` | Definido: `documentId` nullable, `payloadRedactado` libre, sin ids de propuesta/aprobación/ejecución |
| Hash encadenado y verificador | `packages/core/src/audit-chain.ts:11-66` | Implementado y con pruebas (`packages/core/tests/audit-chain.test.ts`) |
| Tabla de auditoría | `packages/wires-core/migrations/001_init.sql:223-267` | DDL con CHECKs e índices; **ningún código inserta en ella** |
| Tabla de ejecuciones | `packages/wires-core/migrations/001_init.sql:181-215` | DDL; **ningún código la escribe** |
| Sumidero de auditoría en memoria | `packages/wires-core/src/offline-runtime.ts:30-47` | Implementado: cadena en RAM, se pierde al reiniciar |
| Puntos de emisión | `ingest.ts`, `offline-runtime.ts`, `runtime-toolbox.ts`, `wires-mcp/src/tools.ts` | Solo 3 de los 11 tipos, en 4 flujos |
| Vista de auditoría | `apps/wires-console/src/server.ts:44-50` | `GET /api/audit` devuelve todos los eventos + verificación; no hay endpoint por documento |
| Vista "¿Por qué?" | `apps/wires-console/public/index.html` | **No existe** (búsqueda de `audit`, `Por qué`, `why`: sin coincidencias) |
| Logs de PAD | `rpa/power-automate/RegistrarCompra/README.md:84-89` | Documentados; el código solo lee el archivo de resultado |
| Logs de Orchestrator | `rpa/uipath/CuadraIngesta/README.md` | Se delega en Orchestrator; no hay cliente ni extracción desde wires |
| Definición de métricas | `evals/wires/metrics.md` | En prosa; depende de eventos que hoy no se emiten |

El punto de partida honesto: **la observabilidad de wires es hoy una demo en memoria**. La cadena prueba integridad interna de lo que se escriba, pero el sistema todavía no escribe evidencia del flujo real (aprobación, Hacienda, PAD, cola) y no tiene una superficie para consultarla por factura.

## Hallazgos

Severidad: Crítico / Alto / Medio / Bajo, según cuánto impide reconstruir el "por qué" o demostrarlo.

### A. Eventos de auditoría existentes: solo 3 de 11, y con huecos

Evidencia: `packages/core/src/schemas/audit.ts:7-20` (catálogo) contra las emisiones reales:

| Tipo de evento | ¿Se emite? | Dónde | Qué falta en el payload |
| --- | --- | --- | --- |
| `DOCUMENT_RECEIVED` | Sí, 2 caminos | `ingest.ts:57-69` (fallo de parseo) y `ingest.ts:154-170` (documento creado) | En el fallo: `documentId: null`, sin `clave`, sin id de cola ni hash del XML. En el éxito: `clave`, `emisor`, `total`, `moneda`, reglas resumidas, flags |
| `EXCEPTION_RAISED` | Sí, 3 caminos | `ingest.ts:82-90` (duplicado), `ingest.ts:172-184` (reglas bloqueantes), `runtime-toolbox.ts:102-116` y `wires-mcp/src/tools.ts:230-244` (explicación del agente) | El de duplicado apunta al documento viejo y no identifica la nueva llegada; el de reglas no lleva un campo `tipo`; el del agente guarda texto libre |
| `PROPOSAL_CREATED` | Sí, 1 camino | `offline-runtime.ts:206-218` | No lo emite `ApprovalGate.createProposal` (`approval-gate/src/gate.ts:34-76`), así que `proposal.create` por MCP o por el toolbox del agente no deja evento |
| `RULE_EVALUATED` | **No** | — | Las reglas solo aparecen resumidas dentro de `DOCUMENT_RECEIVED`; no hay resultado por regla, ni reevaluaciones (la tabla `wires_rule_results` hace UPSERT y pisa la anterior, `001_init.sql:101-110`) |
| `APPROVAL_GRANTED` | **No** | — | `gate.decide` (`gate.ts:129-161`) guarda en `wires_approvals` pero no audita |
| `APPROVAL_REJECTED` | **No** | — | Ídem |
| `APPROVAL_INVALIDATED` | **No** | — | `gate.editProposal` (`gate.ts:82-127`) invalida aprobaciones sin dejar evento |
| `HACIENDA_RESPONSE` | **No** | — | No hay outbox fiscal en el repo |
| `PAD_LAUNCHED` | **No** | — | `wires-pad-bridge` lanza (`launch.ts:17-30`) sin auditar |
| `PAD_RESULT` | **No** | — | `readPadResult` (`launch.ts:39-51`) devuelve `ok`/`runId`/`error` y nadie los persiste |
| `QUEUE_CLOSED` | **No** | — | No hay cliente de Orchestrator |

**H-A1 · Crítico · La cadena de auditoría no ve la compuerta.** La decisión humana es el hecho central del producto, y es justo el que no se audita. Quien aprobó, con qué justificación y sobre qué hash vive solo en `wires_approvals`, una tabla mutable (`valida` se puede poner en `true` o `false` a mano; ver `22-audit-chain-integrity.md` F-E2) y fuera de la cadena. La consulta "¿por qué se aprobó?" no se puede responder desde la evidencia encadenada.

**H-A2 · Alto · La ingesta fallida no se puede correlacionar.** Un XML inválido, un XXE o un error de namespace deja `DOCUMENT_RECEIVED` con `documentId: null` (`ingest.ts:57-69`). No queda el `uipathQueueItemId` (está en el request pero no se usa en ese camino), ni el hash del XML, ni la clave, ni el id del correo. Cada reintento del robot agrega otro evento huérfano indistinguible. La única pista es `securityFlags` y `motivo`.

**H-A3 · Alto · El duplicado se atribuye al documento viejo.** `ingest.ts:82-90` emite `EXCEPTION_RAISED` con `documentId: existing.id`. No hay forma de saber qué correo/adjunto nuevo llegó duplicado, cuándo, ni desde qué elemento de cola. Se pierde la evidencia de la llegada, no solo la del documento.

**H-A4 · Medio · El catálogo no tiene contrato de payload.** `payloadRedactado` es `z.record(z.string(), z.unknown())` (`audit.ts:31`): cada emisor inventa claves. Un consumidor no puede tipar ni validar. Ejemplo de la inconsistencia: `metrics.md:77` espera `payload_redactado.tipo` en `EXCEPTION_RAISED`, pero el código emite `reglas`, `motivo` o `explicacion`.

**H-A5 · Medio · El estado del documento no coincide entre capas.** `ports.ts:65-73` usa `RECIBIDO | EN_REVISION | EXCEPCION | DUPLICADO | ARCHIVADO | APROBADO | EJECUTADO | ERROR`; el CHECK de `001_init.sql:66-79` usa `EJECUTANDO/REGISTRADO/RECHAZADO/VENCIDO` y no tiene `EJECUTADO/ERROR`. Un tablero que agrupe por `estado` no puede ser consistente hasta unificar el vocabulario.

**H-A6 · Medio · El actor es autodeclarado.** `actorId` del robot es un literal ("uipath-ingesta", "manual", `ingest.ts:158-159`) y el actor humano de la aprobación es texto libre (`gate.ts:138-142`). No hay id de máquina, de proceso de Orchestrator, ni de usuario autenticado. Para observabilidad forense, el registro no distingue quién corrió qué.

### B. Qué falta para reconstruir el "por qué"

La cadena actual permite, en teoría, demostrar que un evento no fue borrado. No permite, ni con la tabla completa, contar la historia de una factura:

**H-B1 · Crítico · Faltan los eslabones causales.** Una reconstrucción completa necesita: correo → elemento de cola → XML/hash → documento → cada regla → propuesta (y versiones) → aprobación (y hash aprobado) → Mensaje Receptor → respuesta de Hacienda → lanzamiento de PAD → `runId` y resultado → fila escrita → cierre de cola. Hoy solo existen documento, reglas resumidas y (en un camino) propuesta. Faltan aprobación, Hacienda, PAD y cola (H-A1 y tabla A).

**H-B2 · Alto · No hay enlace padre/hijo.** El envelope no tiene `causationId`, `correlationId` ni `eventId` de referencia; solo `prevHash`, que es global por tenant. Para aislar la subcadena de un documento hay que filtrar por `documentId`, pero el `prevHash` del primer evento del documento apunta a un evento de otro documento: no se puede verificar la subcadena sin verificar la cadena entera del tenant hasta ese punto. La vista "¿Por qué?" debería mostrar vecinos o un tramo verificado completo.

**H-B3 · Alto · No hay consulta por documento.** `GET /api/audit` (`server.ts:44-50`) devuelve todo. No existe `GET /api/documents/:id/why`, ni un DTO que combine auditoría + propuesta + aprobación + ejecución. La consola (`index.html`) muestra reglas y propuesta, pero no la cadena de eventos.

**H-B4 · Medio · El orden de lectura no está definido.** El evento guarda `creadoEn` (reloj de la aplicación), no una secuencia. En memoria el orden es el de inserción; en Postgres el orden correcto es por la cadena, no por fecha (`22-audit-chain-integrity.md` F-B1/F-D4). La vista "¿Por qué?" necesita una regla de orden explícita o una columna de secuencia.

**H-B5 · Medio · La evidencia del XML original no está atada.** `artifact_ref` por defecto es `sha256:<hash>` (`ingest.ts:142`) y `xml_sha256` queda en la tabla, pero no hay almacenamiento de artefactos ni política de retención. Sin el XML original, no se puede recalcular el hash ni re-parsear para explicar una decisión pasada.

**H-B6 · Alto · Sin `traceId` de extremo a extremo.** El robot, `/ingest`, el agente, la compuerta, el outbox, el puente y PAD son procesos distintos sin un identificador común. La única unión posible hoy es `documentId` (cuando existe) y el `proposalId` pasado por URL a PAD.

### C. Logs de PAD y Orchestrator

**H-C1 · Alto · El `runId` de PAD se lee y se descarta.** `readPadResult` devuelve `{ ok, runId, error }` (`launch.ts:39-51`) pero no hay llamador que lo persista: no hay escritor de `wires_executions` (búsqueda de `wires_executions` en TS: sin coincidencias) ni evento `PAD_RESULT`. La fila del libro no queda atada a la corrida que la escribió.

**H-C2 · Alto · El contrato del archivo de resultado no coincide entre código y README.** El código espera `{ ok: boolean, runId, error }` (`launch.ts:46-50`). El README documenta `{ propuestaId, estado: "OK"|"ERROR"|"CANCELADO", runId, mensaje, terminadoEn }` (`RegistrarCompra/README.md:72-82`). Un archivo que siga el README se interpreta como `ok: false`, `runId: null`, `error: null`: un éxito se ve como fallo mudo, y un `CANCELADO` no se distingue de un `ERROR`.

**H-C3 · Medio · Los logs reales de PAD quedan fuera del sistema.** Microsoft los ubica en `%LOCALAPPDATA%\Microsoft\Power Automate Desktop\Console\Scripts\[Flow ID]\Runs\[Run ID]` (`RegistrarCompra/README.md:87`). El puente no los copia, no los hashea ni guarda la ruta. Si la máquina se limpia o el usuario reinstala, la evidencia desaparece. El log propio del flujo (`rpa/power-automate/out/logs/<PropuestaId>.log`, gitignored) tampoco está conectado a nada.

**H-C4 · Medio · Orchestrator es una caja negra desde wires.** El único vínculo es `wires_documents.uipath_queue_item_id` con su índice (`001_init.sql:61-63, 92-94`). Los reintentos, la clasificación negocio/sistema y el cierre de cola viven solo en Orchestrator (`CuadraIngesta/README.md:37-50`). No hay cliente, exportación ni retención definida desde el repo; la trazabilidad hacia el correo depende de que el elemento de cola siga existiendo.

**H-C5 · Medio · El server HTTP no registra nada.** La consola loguea solo el arranque (`server.ts:82`). Los errores se devuelven al cliente (`server.ts:67-75`) y se olvidan: no hay log de request, status, duración ni error. Un operador no tiene registro de qué falló. Además, la respuesta 500 devuelve `err.message` crudo al cliente, que puede filtrar rutas internas o detalles de la base.

**H-C6 · Medio · El servidor MCP no puede loguear a stdout.** Usa `StdioServerTransport` (`wires-mcp/src/server.ts:55-58`): stdout es el canal del protocolo. Hoy no loguea nada; cualquier `console.log` futuro corrompería MCP. La regla debe quedar escrita: logs de MCP solo a stderr.

**H-C7 · Bajo · No hay logger estructurado ni niveles.** Todo el código usa `console.log`/`console.error` (demo, CLI, arranque). No hay JSON logs, `traceId`, nivel, ni rotación.

### D. Correlación por `documentId` / `proposalId` / clave

| Identificador | Dónde está hoy | Qué permite | Qué lo rompe |
| --- | --- | --- | --- |
| `documentId` | UUID generado en `ingest.ts:126`; en eventos, documentos y propuestas (vía FK) | Unir ingesta, reglas y propuesta | Fallo de parseo (`null`), duplicado (apunta al viejo), borrado del documento (`ON DELETE SET NULL`, `001_init.sql:227-228`) |
| `proposalId` | `wires_proposals.id`; en el payload de `PROPOSAL_CREATED`; argumento de PAD | Unir propuesta y lanzamiento | La compuerta no audita; PAD no devuelve nada; ediciones crean otro id sin evento |
| `approvalId` | `wires_approvals.id` | Debería unir decisión y ejecución | **Nunca aparece en un evento de auditoría**; `wires_executions.approval_id` existe pero no se escribe |
| `clave` | `wires_documents.clave` en claro; payload de ingesta en claro | Unir correo, documento y Hacienda (R4/R6) | La redacción la borra si se aplica (`[clave-redacted]`); un SHA-256 simple es enumerable por baja entropía (ver `08-test-data-privacy.md` H2) |
| `gmailMessageId` | Solo en la `Reference` del elemento de cola (`CuadraIngesta/README.md:22`) | Rastrear hasta el correo | No se guarda en Postgres; si Orchestrator purga la cola, se pierde |
| `xmlSha256` | `wires_documents.xml_sha256`, evento de ingesta | Probar integridad del adjunto | El XML no se retiene; un reenvío del mismo archivo no se distingue de un reintento |
| `uipathQueueItemId` | `wires_documents.uipath_queue_item_id` | Unir con Orchestrator | Solo en el camino exitoso; la ingesta fallida no lo guarda |
| `padRunId` | `wires_executions.pad_run_id` (DDL) | Unir con logs de PAD | No se escribe; `readPadResult` lo descarta |
| `haciendaRef` | `wires_executions.respuesta_ref` (DDL) | Unir con Hacienda | No se escribe; no hay outbox |

**H-D1 · Alto · No hay identificador estable y no reversible para la clave.** Para correlacionar sin guardar PII hace falta un HMAC con clave del tenant (o un hash con pepper), no un SHA-256 pelado. Hoy no existe ni la columna ni la función.

**H-D2 · Medio · El mismo `documentId` no identifica una llegada.** Dos correos con la misma clave, un reintento de cola y una re-ingesta manual se mezclan. Falta un `ingestAttemptId` (o idempotency key) por llegada.

### E. Métricas medibles

Hoy, en el demo offline, se pueden contar solo cosas internas: cantidad de eventos, estado de la cadena (`verifyAudit`), distribución de reglas rojas y propuestas creadas en el camino de `ingestAndPropose`. **Ninguna de las 8 métricas del spec es medible** con lo que se emite. Mapeo de cada métrica a su fuente real (`metrics.md`) contra el código:

| Métrica (`metrics.md`) | Fuente que exige | Estado en el código |
| --- | --- | --- |
| Exactitud de la acción propuesta | `wires_proposals` v1 + `labels.csv` + `PROPOSAL_CREATED` | Parcial: la tabla existe en memoria; el evento solo se emite en un camino |
| Excepciones detectadas por tipo | `EXCEPTION_RAISED` con `payload.tipo` | No: no se emite `tipo` |
| Tiempo de correo a propuesta (p50/p95) | `DOCUMENT_RECEIVED.payload.fecha_correo` + `PROPOSAL_CREATED` | No: no se emite `fecha_correo` |
| Ediciones humanas por aprobación | `APPROVAL_GRANTED` + `APPROVAL_INVALIDATED` + versiones | No: no se emiten esos eventos |
| Filas escritas sin aprobación válida | `executions` + `PAD_RESULT` + `QUEUE_CLOSED` | No: no hay escritor de ejecuciones ni eventos de PAD |
| Plazos de 8 días vencidos | `deadline_at` + `executions(hacienda)` + `HACIENDA_RESPONSE` | Parcial: `deadline_at` se calcula; la salida no existe |
| Costo de modelo por factura | evento de llamada al modelo con modelo/tokens/precio | No: no existe evento; `modelo_usado` va en la propuesta, sin tokens |
| Llamadas MCP de UiPath por día | evento con `payload.tool` prefijo `uipath.` | No: no se auditan tool calls |

**H-E1 · Alto · El catálogo de eventos y el documento de métricas no comparten contrato.** Aunque se implementaran los emisores actuales, faltarían campos que `metrics.md` ya da por sentados (`tipo`, `fecha_correo`, `tool`). Conviene definir el contrato antes de instrumentar, no después.

**H-E2 · Medio · La única métrica operativa que existe es la verificación de la cadena.** `GET /api/audit` la expone (`server.ts:44-50`), pero no hay alerta, ni comando, ni ancla externa (`22-audit-chain-integrity.md` P0-4/P0-5). Una cadena rota hoy solo se ve si alguien abre la consola.

**H-E3 · Bajo · Las métricas de negocio pueden salir de las tablas, pero se duplicarían.** `wires_proposals` y `wires_approvals` ya guardan lo necesario para algunas métricas; si además se emiten eventos, hay dos fuentes de verdad. Regla propuesta: las tablas son el estado operativo; la auditoría es la evidencia inmutable; la métrica se calcula de la evidencia y se reconcilia contra las tablas.

### F. Qué nunca se loguea

Hoy no hay una política escrita como invariante verificable; estas son las reglas que el diseño necesita y lo que el código hace al respecto:

| Dato | ¿Nunca a logs/auditoría? | Estado actual |
| --- | --- | --- |
| XML completo de la factura o del Mensaje Receptor | Sí: solo hash, clave (seudonimizada) y referencia | `payload` de ingesta no incluye XML; `mensaje_receptor_xml` sí se guarda entero en `wires_proposals` (superficie aparte, por diseño) |
| Cuerpo, asunto y remitente del correo | Sí: solo id de mensaje (hasheado) y adjunto | Ningún emisor guarda el correo; el robot de UiPath debe no imprimirlo (`CuadraIngesta/README.md:109`) |
| Tokens y credenciales (Gmail OAuth, PAT/token de UiPath, API key del modelo, `.p12`/PIN de Hacienda, DSN de Postgres) | Sí | La redacción existe pero **no se llama en ningún camino de producción** (solo tests); ver `17-secrets-handling.md` |
| Cédula, nombre, email, teléfono en claro | Sí | `ingest.ts:160-168` guarda la cédula del emisor en claro; el payload no pasa por `redactAuditText` |
| Clave de 50 dígitos en claro | Debería ser HMAC, no texto | `ingest.ts:161` la guarda en claro; `wires_documents.clave` la guarda en claro por diseño (R4) |
| Montos y moneda | Decisión pendiente: son dato fiscal sensible | `ingest.ts:163-164` guarda `total` y `moneda` en auditoría |
| Prompt y respuesta del modelo en claro | Sí: pueden contener la factura y texto inyectado | No se loguean (tampoco se registra la llamada); `model.ts` solo guarda `seen` en memoria para la demo |
| Fila completa del libro en la auditoría | Sí: la fila vive en `wires_proposals.fila_libro_json` y en el archivo de entrada de PAD | La auditoría no la tiene; el archivo de PAD está gitignored |
| Contenido de los logs de PAD/Orchestrator | No hay control desde wires | PAD puede registrar argumentos y datos del libro; Orchestrator registra datos del elemento de cola (clave, id de Gmail) |

**H-F1 · Crítico · La redacción es una convención incumplida.** El comentario de la migración dice "Payload ya pasado por `redactAuditText`" (`001_init.sql:244`), pero la función no tiene ningún llamador fuera de tests (`grep redactAuditText`: solo `packages/wires-core/tests/security.test.ts` y documentación). Los emisores actuales escriben `clave` y cédula directamente.

**H-F2 · Alto · La redacción es regex sobre strings, no estructural.** No recorre objetos ni arrays, no distingue campos, no cubre XML, nombres ni montos (`redact.ts:7-26`; `08-test-data-privacy.md` H3; `17-secrets-handling.md` H4). Un payload anidado `{ emisor: { cedula: "..." } }` pasa intacto.

**H-F3 · Medio · Los logs de RPA son la fuga más probable y no están en el alcance de la redacción.** El token de Gmail o el XML pueden quedar en el log de Orchestrator o de PAD; ni el robot ni el flujo tienen una instrucción técnica de redacción, solo un README.

## Riesgos

| # | Riesgo | Impacto | Probabilidad hoy | Mitigación propuesta |
| --- | --- | --- | --- | --- |
| R1 | No se puede probar quién aprobó ni qué hash vio la persona | La promesa central ("aprobación humana") no es demostrable; el "¿por qué?" queda incompleto | Alta (no se audita la compuerta) | Emitir `APPROVAL_GRANTED/REJECTED/INVALIDATED` con `shownHash`, `approvedHash`, actor y justificación (P0-2) |
| R2 | Ingesta fallida y duplicados sin correlación | Facturas perdidas sin rastro; reintentos indistinguibles | Alta | `ingestAttemptId`, hash del XML, id de cola y `gmailMessageId` hasheado en todos los caminos (P0-5) |
| R3 | PII/clave en la auditoría | Fuga en un repo público o en un backup; incumplimiento de la propia política | Alta (redacción no llamada) | Escritor único con redacción estructural y test de "no PII" (P0-3) |
| R4 | `runId` de PAD descartado y contrato de resultado inconsistente | Fila del libro no atribuible a una corrida; éxito reportado como error | Alta | Unificar contrato, persistir `padRunId` y ruta de log hasheada (P0-6) |
| R5 | Evidencia en archivos locales fuera de control | Se pierde con una limpieza de máquina o reinstalación | Media | Copiar logs a carpeta local gitignored con hash y retención; anclar el resultado (P1-1) |
| R6 | Métricas no medibles | No se puede reportar nada al CV ni a la pyme sin inventar números | Alta | Contrato de eventos alineado a `metrics.md` (P0-1) y vistas SQL (P1-2) |
| R7 | Auditoría solo en memoria | Reinicio = pérdida total de evidencia en demo | Alta | Escritor Postgres + verificación (ya planteado en `22`, P0-3/P0-4) |
| R8 | Logs de MCP en stdout | Corrompe el protocolo y el agente deja de funcionar | Baja | Regla y lint: stdout prohibido en el proceso MCP (P1-3) |
| R9 | Datos fiscales en logs de Orchestrator/PAD | Fuga fuera del repo | Media | Configurar nivel de log, no imprimir cuerpos, retención y acceso restringido (P1-4) |
| R10 | Retención sin política | Crecimiento infinito o borrado silencioso de evidencia | Media | Retención por tabla/archivo con ancla previa (P2-1) |

## Propuestas

### P0 · Antes de instrumentar el flujo real

**P0-1 · Contrato de eventos tipado y versionado.**
Definir en `@wires/core` un `AuditEventV1` con envelope fijo y payload por tipo (union discriminada por `tipo`, no `z.record`). Envelope sugerido:

```text
eventId, eventType, eventVersion
occurredAt, recordedAt
tenantId, traceId, correlationId, causationId
documentId (obligatorio salvo evento de sistema con subject explícito)
proposalId?, approvalId?, executionId?
actor: { type: RULE|AGENT|HUMAN|ROBOT|SYSTEM, id }
subject: { claveHmac?, xmlSha256?, gmailMessageIdHash?, queueItemId? }
outcome: { estado, motivo?, codigo? }
payload: { ...campos del tipo, redactados ... }
```

Publicar vectores de ejemplo por tipo y un test que valide cada payload contra su schema. Alinear `metrics.md` a este contrato (o viceversa) antes de escribir emisores.

**P0-2 · Emitir los eventos faltantes en el origen.**
- `ApprovalGate.decide` → `APPROVAL_GRANTED`/`APPROVAL_REJECTED` con `proposalId`, `approvalId`, `contentHash`, `shownHash` (el que la consola mostró) y justificación.
- `ApprovalGate.editProposal` → `APPROVAL_INVALIDATED` con la aprobación previa y el nuevo hash.
- `ApprovalGate.createProposal` → `PROPOSAL_CREATED` (moverlo de `offline-runtime` a la compuerta para que todo camino lo emita).
- `IngestService` → un `RULE_EVALUATED` por regla (o un evento con array tipado), y un `DOCUMENT_RECEIVED` con `fechaCorreo` y `ingestAttemptId`.
- Outbox fiscal → `HACIENDA_RESPONSE` con referencia y estado.
- Puente de PAD → `PAD_LAUNCHED` (hash de la fila entregada, `approvalId`) y `PAD_RESULT` (`padRunId`, estado, hash del archivo de resultado).
- Cierre de cola → `QUEUE_CLOSED` con `queueItemId` y resultado.
- Llamada al modelo → evento `MODEL_CALLED` con modelo, tokens in/out, precio ref, latencia y hash del prompt (nunca el prompt).
- Tool calls MCP → evento con `tool` (prefijo `uipath.` cuando aplique) y duración.

**P0-3 · Escritor único y redacción estructural.**
Un solo `AuditWriter.append()` (sin acceso público al sumidero) que, antes de hashear:
1. valide el payload contra el schema del tipo;
2. aplique una allowlist de campos por tipo y redacte por nombre de campo (`clave`, `cedula`, `email`, `token`, `authorization`, `xml`, `nombre`) y por valor (50 dígitos, cédulas con y sin guiones, emails, `Bearer`, JWT, DSNs, PEM);
3. rechace strings que parezcan XML o superen un tamaño máximo;
4. agregue el HMAC de la clave en lugar de la clave.

Test obligatorio: para cada tipo, un payload con todos los datos sensibles conocidos y una aserción de que ninguno aparece en `JSON.stringify(event)`.

**P0-4 · Vista "¿Por qué?" real.**
`GET /api/documents/:id/why` que devuelva `{ document, events, approvals, executions, chain: { ok } }` con los eventos ordenados por la cadena (no por fecha), cada uno con su etiqueta humana. En la consola, una sección "¿Por qué?" dentro del detalle, con los eslabones faltantes marcados explícitamente ("sin evidencia de aprobación", "PAD pendiente"). Regla de la verificación: si la cadena no verifica, la vista lo dice y no muestra un "0" como si fuera correcto.

**P0-5 · Correlación de extremo a extremo.**
- Columnas nuevas en `wires_documents` (o tabla de llegadas): `gmail_message_id_hash`, `clave_hmac`, `ingest_attempt_id`.
- `traceId` generado por el robot (o por `/ingest` si falta) y propagado por argumento/header a MCP, agente, compuerta, outbox, puente y archivo de entrada de PAD.
- Guardar `uipathQueueItemId` también en el camino de fallo de ingesta.
- Regla: un evento sin `documentId` debe llevar `subject` con al menos hash del XML o id de cola.

**P0-6 · Evidencia de PAD unificada.**
Unificar el contrato del archivo de resultado entre `launch.ts` y el README (un solo schema Zod exportado). Persistir `padRunId`, ruta del log de corrida, hash del archivo de resultado y hash de la fila entregada en `wires_executions` y en el evento `PAD_RESULT`. Copiar el log de PAD a `rpa/power-automate/out/logs/` (gitignored) con hash, o registrar su ruta y fecha de expiración.

### P1 · Antes de producción

**P1-1 · Anclaje y alerta de la cadena.** Verificador CLI + ancla externa periódica (detalle en `22-audit-chain-integrity.md` P0-4/P0-5) y alerta cuando falla o cuando el conteo no coincide. La verificación de `/api/audit` es un buen indicador, pero no reemplaza el ancla.

**P1-2 · Vistas SQL de métricas.** Una vista por métrica de `metrics.md` sobre `wires_audit_events` + tablas, con `n`, denominador y exclusiones. Reportar `no concluyente` si la cadena no verifica. Reconciliar cada fila del libro real con una ejecución y un hash.

**P1-3 · Reglas de logging.** Logger estructurado (JSON) con `traceId`, nivel y campos permitidos; stdout reservado al protocolo MCP; errores HTTP mapeados a códigos sin `err.message` crudo en producción; request log de método, ruta, status y duración sin query strings sensibles.

**P1-4 · Higiene en los bordes RPA.** Nivel de log de Orchestrator y de PAD documentado; prohibido imprimir cuerpo del correo, XML, tokens o filas completas; retención y acceso restringido a los logs de Orchestrator/PAD; enmascarar el id de Gmail si se imprime.

**P1-5 · Retención y borrado.** Auditoría append-only con particiones y ancla previa al borrado; logs de PAD con retención definida; artefactos XML con cifrado en reposo (ya pendiente en `001_init.sql:295-308`).

### P2 · Mejoras

**P2-1 · OpenTelemetry.** Spans para correo→ingesta→agente→compuerta→Hacienda→PAD, con atributos hasheados y sin contenido; exportador local o a un backend con retención controlada.

**P2-2 · Reconciliación diaria.** Comparar el libro de compras real contra `wires_executions` y la auditoría; reportar filas sin origen y ejecuciones sin fila.

**P2-3 · Pruebas de observabilidad.** Caso dorado de reconstrucción "correo a fila" (con datos sintéticos), prueba de que un evento con PII es rechazado, prueba de que un resultado de PAD `CANCELADO` no se lee como `OK`, y prueba de caos: matar el puente después del lanzamiento deja una ejecución `PENDIENTE` visible y relanzable.

## Qué no verifiqué

- No ejecuté tests, la demo, la consola ni el servidor MCP: el análisis es por lectura de código, DDL y documentación. La ausencia de la vista "¿Por qué?" se comprobó por búsqueda en `index.html`, no abriendo la consola.
- No corrí Postgres ni las migraciones: el comportamiento de `jsonb`, CHECKs, índices y encadenado no está probado empíricamente (remito a `22-audit-chain-integrity.md`).
- No tuve acceso a un tenant de UiPath/Orchestrator ni a una instalación real de Power Automate Desktop: las rutas de logs, el diálogo de confirmación y el contenido de esos logs surgen del README del repo y de la documentación citada, no de una corrida real.
- No probé el flujo de Gmail ni la lectura de adjuntos: el robot de UiPath no existe todavía (`Main.xaml` no está en el repo).
- No medí nada: no hay métricas medidas; todas las afirmaciones sobre métricas son de definición y de disponibilidad de fuentes.
- No revisé la redacción con todas las entradas posibles; la evaluación detallada de sus límites está en `17-secrets-handling.md` y `08-test-data-privacy.md`.
- No revisé `warden` ni `Quimera` upstream, solo lo citado en este repo.
- No hay historial git (repo sin commits), así que no pude atribuir archivos a tareas previas ni comparar cambios.
