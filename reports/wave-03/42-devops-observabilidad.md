# 42 · DevOps / Observabilidad práctica: qué se puede diagnosticar de una factura atascada

- **Fecha:** 2026-12-14
- **Modo:** solo lectura. El único archivo escrito es este informe; no se instaló nada, no se ejecutaron pruebas ni la demo, y no se tocó git.
- **Repo:** `wires` (`C:\Users\solan\Documents\Personal\Hacks\wires`)
- **Spec de referencia:** `spec-bot-rpa.md` (Cuadra), secciones «Auditoría y explicabilidad», «Excepciones» y «Métricas».
- **Alcance:** inventario de eventos realmente emitidos; qué falta para diagnosticar una factura atascada; correlación por `documentId`, `clave` y `proposalId` (más los identificadores vecinos); logs de PAD y Orchestrator; qué no se registra.
- **Relación con informes previos:** `reports/wave-01/32-observability.md` analizó el diseño de observabilidad. Este informe verifica el estado actual y se concentra en el triage de una factura trabada. Desde la ola 1 cambiaron tres cosas: la consola empezó a emitir eventos de aprobación, apareció el paquete `fiscal-outbox` y el puente de PAD ganó correlación por `proposalId`/`contentHash`.

## Contexto

`wires` recibe facturas electrónicas, corre R1–R8, propone el registro contable y el Mensaje Receptor, y no ejecuta nada sin aprobación humana del hash exacto. La promesa de observabilidad del spec es concreta: cada fila del libro se rastrea hasta el correo que la originó, y la consola puede mostrar «¿Por qué?» por factura (`spec-bot-rpa.md:285-289`).

Lo que existe hoy, verificado por lectura:

| Pieza | Ubicación | Estado real |
| --- | --- | --- |
| Catálogo de 11 tipos de evento | `packages/core/src/schemas/audit.ts:7-20` | Definido en Zod |
| Envelope del evento | `packages/core/src/schemas/audit.ts:23-36` | `documentId` nullable, `payloadRedactado` como `z.record` libre, sin ids de propuesta/aprobación/ejecución |
| Cadena `prevHash`/`eventHash` | `packages/core/src/audit-chain.ts:11-66` | Implementada y probada (`packages/core/tests/audit-chain.test.ts`) |
| Sumidero de auditoría | `packages/wires-core/src/offline-runtime.ts:30-47` | **En memoria**: se pierde al reiniciar |
| Tablas Postgres | `packages/wires-core/migrations/001_init.sql:181-267`, `packages/fiscal-outbox/migrations/001_outbox.sql:5-34` | DDL; **ningún código las escribe** (`wires_audit_events`/`wires_fiscal_outbox` en `*.ts`: sin coincidencias) |
| Outbox fiscal | `packages/fiscal-outbox/src/outbox.ts:35-209` | Librería probada; sin llamador fuera de tests |
| Puente PAD | `apps/wires-pad-bridge/src/launch.ts:24-94` | Lanza y lee resultado; sin llamador fuera de tests |
| UI «¿Por qué?» | `apps/wires-console/public/index.html` | **No existe** (`audit`, `Por qué`, `historial`, `evento`: sin coincidencias) |

El punto de partida honesto: la observabilidad de `wires` es hoy una demo en memoria con una capa HTTP que ya audita decisiones humanas. El sistema todavía no escribe evidencia de la salida (Hacienda, PAD, cola) y no tiene una superficie por factura para consultarla.

## Hallazgos

Severidad: Crítico/Alto/Medio/Bajo, según cuánto impide diagnosticar o demostrar el estado de una factura.

### A. Inventario de eventos: 6 de 11 tipos se emiten

El catálogo tiene 11 tipos (`packages/core/src/schemas/audit.ts:7-20`). Los emisores reales (grep `audit.append`):

| Tipo | ¿Se emite? | Dónde | Qué lleva / qué le falta |
| --- | --- | --- | --- |
| `DOCUMENT_RECEIVED` | Sí, 3 caminos | `packages/wires-core/src/ingest.ts:62-70` (fallo de parseo), `:123-135` (fallo de sistema), `:190-206` (éxito) | Fallo: `documentId:null`, sin clave/hash/cola. Éxito: `clave`, cédula emisor, total, moneda, reglas resumidas, flags |
| `EXCEPTION_RAISED` | Sí, 4 caminos | `ingest.ts:94-102` (duplicado), `:208-220` (reglas bloqueantes), `apps/wires-agent/src/runtime-toolbox.ts:107-115` y `apps/wires-mcp/src/tools.ts:241-249` (explicación del agente) | Duplicado apunta al documento viejo. Reglas: detalle, sin campo `tipo`. Agente: texto libre sin redacción |
| `PROPOSAL_CREATED` | Sí, 1 camino | `packages/wires-core/src/offline-runtime.ts:206-218` | Solo en `ingestAndPropose`; `proposal.create` por MCP o toolbox no deja evento |
| `APPROVAL_GRANTED` / `APPROVAL_REJECTED` | Sí, 1 camino | `apps/wires-console/src/api.ts:125-138` | Solo por la API de la consola, no por la compuerta. Lleva `proposalId`, `approvalId`, `contentHash`, `justificacion` sin redactar |
| `APPROVAL_INVALIDATED` | Sí, 1 camino | `apps/wires-console/src/api.ts:166-178` | Lleva la propuesta nueva; no la aprobación invalidada ni el hash anterior |
| `RULE_EVALUATED` | **No** | — | Las reglas solo aparecen resumidas dentro de `DOCUMENT_RECEIVED`; no hay evento por regla ni reevaluaciones |
| `HACIENDA_RESPONSE` | **No** | — | El outbox no audita |
| `PAD_LAUNCHED` | **No** | — | El puente no audita |
| `PAD_RESULT` | **No** | — | `readPadResult` devuelve el resultado y nadie lo persiste |
| `QUEUE_CLOSED` | **No** | — | No hay cliente de Orchestrator |

**O-1 · Crítico · La mitad de salida del flujo no es observable.** Cinco de once tipos no tienen emisor, y justamente los que cierran la historia: Hacienda, PAD y cola. El outbox cambia estados (`PENDIENTE → ENVIADO → RESPONDIDO/INCIERTO/CANCELADO`, `packages/fiscal-outbox/src/outbox.ts:109-209`) sin escribir un solo evento; el puente lanza y lee (`apps/wires-pad-bridge/src/launch.ts:24-74`) sin dejar rastro. La promesa «cada fila del libro se rastrea hasta el correo» no se puede cumplir ni demostrar.

**O-2 · Crítico · Una factura que no llega a existir no deja rastro correlacionable.** El fallo de parseo/XXE emite `DOCUMENT_RECEIVED` con `documentId: null` y payload `{resultado, motivo, securityFlags}` (`ingest.ts:62-70`): no lleva `clave`, `xmlSha256`, `uipathQueueItemId`, `gmailMessageId` ni `ingestAttemptId`, aunque el request sí trae el id de cola (`ingest.ts:17-23`). Cada reintento del robot agrega un evento huérfano indistinguible. Lo mismo pasa con el fallo de sistema: `documentId:null` (`ingest.ts:123-135`).

**O-3 · Alto · La compuerta no audita por sí misma.** `ApprovalGate.createProposal`, `editProposal` y `decide` (`packages/approval-gate/src/gate.ts:41-184`) no dependen de ningún sink de auditoría. Los eventos de aprobación los escribe la capa HTTP de la consola (`apps/wires-console/src/api.ts:125-138,166-178`), no el punto que guarda la decisión. Consecuencias: (a) `proposal.create` por MCP (`apps/wires-mcp/src/tools.ts:199-232`) o por el toolbox (`apps/wires-agent/src/runtime-toolbox.ts:78-100`) no deja evento; (b) cualquier otro caller de la compuerta (demo, tests, un futuro worker) aprueba sin evidencia; (c) la escritura de la aprobación y la del evento no son atómicas: si la segunda falla, la aprobación existe y la API responde 500.

**O-4 · Alto · La evidencia vive en RAM.** El único sumidero es `InMemoryAuditSink` (`offline-runtime.ts:30-47`), y los stores de documentos y aprobaciones también son en memoria (`packages/wires-core/src/store/memory.ts:7-44`; `InMemoryApprovalStore`). Un reinicio borra la cadena completa. Las tablas Postgres existen pero no hay escritor: `wires_audit_events` no aparece en ningún `.ts`.

### B. Anatomía de una factura atascada

Una factura puede quedar trabada en nueve puntos. Esta es la evidencia que hoy deja cada uno y lo que no se puede responder:

| # | Etapa | Dónde vive el estado | Evidencia actual en `wires` | Qué falta |
| --- | --- | --- | --- | --- |
| 0 | Correo recibido, sin elemento de cola | Gmail | Nada | `gmailMessageId` y llegada del correo |
| 1 | Elemento de cola creado, ingesta fallida | Orchestrator | Evento con `documentId:null` y sin id de cola (`ingest.ts:62-70`) | Unión cola ↔ evento ↔ correo |
| 2 | Documento guardado, regla en rojo | Store en memoria / `wires_documents` (DDL) | `EXCEPTION_RAISED` con detalle de reglas bloqueantes (`ingest.ts:208-220`) | Resultado por regla y reevaluaciones; `wires_rule_results` hace UPSERT y pisa (`001_init.sql:101-110`) |
| 3 | Propuesta creada | Store en memoria / `wires_proposals` (DDL) | `PROPOSAL_CREATED` solo si vino de `ingestAndPropose` | Evento desde la compuerta, con versión y hash |
| 4 | Esperando decisión humana | Store en memoria / `wires_approvals` (DDL) | `APPROVAL_*` solo si se decidió por la consola | Evento «pendiente», recordatorio, y vista de qué falta |
| 5 | Aprobada, esperando Hacienda | `wires_fiscal_outbox` (DDL) | Nada en auditoría; el ítem tiene `documentId`, `proposalId`, `approvalId`, `clave`, `contentHash` (`fiscal-outbox/src/types.ts:17-35`) | Emisor de eventos, endpoint/vista del outbox, y un llamador que lo procese |
| 6 | Hacienda respondió | `wires_fiscal_outbox.respuesta_*` (DDL) | Nada; no hay `HACIENDA_RESPONSE` ni escritor de `wires_executions.respuesta_ref` | Persistir referencia y estado, y auditarlo |
| 7 | PAD lanzado / esperando confirmación | Windows + archivo de resultado | Nada en `wires`; el resultado se lee y se descarta | Evento de lanzamiento y de resultado, `runId`, ruta de log |
| 8 | Fila escrita, cola sin cerrar | Libro + Orchestrator | Nada; no hay cliente de Orchestrator ni `QUEUE_CLOSED` | Cierre idempotente y conciliación libro ↔ ejecución |

**Preguntas que hoy no se pueden responder con evidencia del sistema:**

- «¿Este documento llegó por correo o a mano, y de qué correo?» — `gmailMessageId` no se guarda en `wires`; solo vive en la `Reference` de la cola (`rpa/uipath/CuadraIngesta/README.md:22`) y el id de cola no va en ningún payload de auditoría.
- «¿Hacienda aceptó o rechazó el Mensaje Receptor?» — no hay evento ni ejecución; el outbox lo sabría si alguien lo procesara y persistiera.
- «¿La fila del libro la escribió PAD? ¿Con qué corrida?» — `readPadResult` devuelve `runId`, pero nadie lo guarda (`launch.ts:58-74`).
- «¿Por qué está en este estado?» — `/api/audit` devuelve todos los eventos sin filtrar (`apps/wires-console/src/server.ts:44-50`); la consola lista solo pendientes (`api.ts:83-90` + `memory.ts:27-35`) y no tiene vista de auditoría ni detalle «¿Por qué?».
- «¿Quién aprobó y qué hash vio?» — solo si pasó por la consola; el evento no guarda el hash mostrado por separado, ni la versión, ni el número de intento.

**Triage manual posible hoy** (no hay una consulta que lo una): abrir `GET /api/audit` y buscar el `documentId` a ojo, verificar la cadena; mirar el elemento de cola en Orchestrator por su `Reference`; si se usó Postgres, consultar `wires_fiscal_outbox` por `document_id`; buscar `rpa/power-automate/out/results/<PropuestaId>.result.json`; si hay `runId`, abrir `%LOCALAPPDATA%\Microsoft\Power Automate Desktop\Console\Scripts\[Flow ID]\Runs\[Run ID]`; y revisar el historial de URLs de Windows. Cuatro sistemas, ningún join común.

### C. Correlación por `documentId` / `clave` / `proposalId`

| Identificador | Dónde se genera/guarda | Qué diagnóstico habilita | Dónde se corta |
| --- | --- | --- | --- |
| `documentId` | `ingest.ts:162`; modelos y eventos | Unir ingesta, reglas y propuesta | `null` en fallo de parseo/sistema; el duplicado apunta al documento viejo (`ingest.ts:94-102`); FK `ON DELETE SET NULL` despega eventos si se borra el documento (`001_init.sql:227-228`) |
| `clave` | Documento y payloads en claro (`ingest.ts:100,131,197`) | Unir correo, cola, documento y Hacienda (R4/R6) | PII fiscal: la redacción hoy la reemplazaría por un único `[clave-redacted]` y perdería la unión; no existe HMAC ni columna equivalente. Ausente en el fallo de parseo |
| `proposalId` | `wires_proposals.id`; payload de `PROPOSAL_CREATED`; URL/entrada/resultado de PAD (`apps/wires-pad-bridge/src/url.ts:11-15`, `launch.ts:68-71`) | Unir propuesta, aprobación y corrida de PAD | No lo emite la compuerta en MCP/toolbox; no está en ningún evento del outbox; no hay ejecuciones |
| `approvalId` | Eventos de aprobación (`api.ts:133`), ítem del outbox (`fiscal-outbox/src/types.ts:22`), DDL de ejecuciones | Unir decisión y ejecución | Nunca aparece en el puente de PAD ni en la cola; `wires_executions.approval_id` no se escribe |
| `executionId` | Solo DDL (`001_init.sql:181-215`) | Unir Hacienda y PAD bajo una aprobación | No existe escritor |
| `contentHash` | Propuesta, aprobación, outbox y resultado de PAD | Probar que la salida corresponde al contenido aprobado | Inconsistente entre eventos: está en `PROPOSAL_CREATED` y aprobación, no en ingesta; el de PAD no se persiste |
| `xmlSha256` | Documento y evento de éxito (`ingest.ts:177`) | Idempotencia e integridad del adjunto | No está en el fallo de parseo; el XML no se retiene |
| `gmailMessageId` | Solo `Reference` de la cola (`CuadraIngesta/README.md:22`) | Llegar al correo | No se guarda en `wires` ni en auditoría; se pierde si Orchestrator purga la cola |
| `uipathQueueItemId` | `wires_documents.uipath_queue_item_id` solo en éxito (`ingest.ts:180`) | Unir con Orchestrator | No va en ningún payload de auditoría; ausente en fallos |
| `padRunId` | Archivo de resultado; columna `wires_executions.pad_run_id` (DDL) | Unir fila del libro y log de PAD | Se descarta; la columna no se escribe |
| `haciendaRef` | `wires_executions.respuesta_ref` (DDL) | Unir con Hacienda | No se escribe; no hay outbox en ejecución |
| `traceId` / `correlationId` | — | Unir todos los procesos | **No existe** en el envelope ni en el código (grep: sin coincidencias) |

**O-5 · Alto · No hay identificador de extremo a extremo.** Robot, `/ingest`, agente, compuerta, outbox, puente y PAD son procesos distintos sin un id común; lo único que los une son ids parciales (`documentId` cuando existe, `proposalId` por la URL de PAD). El envelope no tiene `eventId` de referencia, `correlationId` ni `causationId` (`audit.ts:23-36`), y `prevHash` es global por tenant: la subcadena de un documento no se puede verificar aislada.

**O-6 · Medio · El mismo `documentId` no identifica una llegada.** Dos correos con la misma clave, un reintento de cola y una re-ingesta manual se mezclan. No existe `ingestAttemptId` (grep: sin coincidencias en código).

**O-7 · Medio · El orden del timeline no está definido.** Cada evento guarda `creadoEn` (reloj de la app) y no una secuencia; en memoria el orden es de inserción, y en Postgres el orden correcto sería el de la cadena, no el de fecha. La vista «¿Por qué?» necesita una regla explícita o una columna de secuencia.

### D. Logs de PAD y Orchestrator

**PAD**

- El puente lanza con `cmd /c start` e **ignora la salida** del comando (`launch.ts:42`): si el esquema no está registrado, solo queda una excepción sin contexto.
- `readPadResult` lee `{ ok, runId, proposalId, contentHash, error }` (`launch.ts:58-74`). El README del flujo documenta `{ propuestaId, estado, runId, mensaje, terminadoEn }` (`rpa/power-automate/RegistrarCompra/README.md:70-82`): **`propuestaId` no es `proposalId`**, así que un resultado conforme al README se lee como `proposalId:null` y `assertPadResultMatches` lo rechaza (`launch.ts:80-94`). `mensaje` y `terminadoEn` se descartan.
- `estado: "CANCELADO"` se mapea a `ok:false, error:null` (`launch.ts:66,72`): es indistinguible de un `ERROR` sin mensaje. Un relanzamiento a ciegas puede duplicar la fila en el libro.
- Los logs de corrida de Microsoft quedan en `%LOCALAPPDATA%\Microsoft\Power Automate Desktop\Console\Scripts\[Flow ID]\Runs\[Run ID]` (`RegistrarCompra/README.md:87`); el log propio del flujo, en `rpa/power-automate/out/logs/<PropuestaId>.log` (`:88`). El puente no copia, no hashea ni guarda esas rutas: si se limpia la máquina, la evidencia desaparece.
- El README dice que «el `runId` y el resultado se guardan en la auditoría de la propuesta» (`RegistrarCompra/README.md:89`). **No es cierto en el código:** no hay evento `PAD_RESULT` ni escritor de ejecuciones.

**Orchestrator**

- No hay cliente, exportación ni retención definida desde el repo. El único vínculo es `wires_documents.uipath_queue_item_id` con su índice parcial (`001_init.sql:61-63,92-94`).
- Los reintentos, la separación negocio/sistema y el cierre viven solo en Orchestrator (`CuadraIngesta/README.md:37-50,60-71`). Desde `wires` no se ven los intentos ni el estado final.
- La cola transporta `clave` y `gmailMessageId` en `SpecificContent` (`CuadraIngesta/README.md:27-35`), así que el historial y los logs de Orchestrator retienen esos datos por diseño. El README solo pide no imprimir correo ni token (`:107-109`), sin control técnico.
- El robot no existe: no hay `Main.xaml` (`rpa/uipath/CuadraIngesta/` solo tiene `README.md` y `project.json`).

### E. Qué no se loguea

| Dato / categoría | ¿Se registra hoy? | Evidencia |
| --- | --- | --- |
| Requests HTTP de la consola (método, ruta, status, duración) | No | `server.ts` solo loguea el arranque (`:82`); no hay request log |
| Errores y stack traces del servidor | No se persisten | Se devuelven al cliente; el 500 manda `err.message` crudo (`server.ts:67-76`) |
| Llamadas a herramientas MCP / del agente (nombre, args, duración, resultado) | No | `wires-mcp` no loguea; con `StdioServerTransport` stdout es el protocolo (`apps/wires-mcp/src/server.ts:55-58`) |
| Llamadas al modelo (modelo, tokens, costo, latencia) | No | Solo `modelo_usado` en la propuesta; no hay evento de modelo |
| Envío y respuesta de Hacienda | No | El outbox no audita (`fiscal-outbox/src/outbox.ts`) |
| Lanzamiento y resultado de PAD (`runId`, estado, hash) | No | `launch.ts:24-74`; el `runId` se descarta |
| Ciclo de vida del elemento de cola | No | No hay cliente de Orchestrator; `QUEUE_CLOSED` nunca se emite |
| Transiciones y reintentos del outbox | No | Estados en `fiscal-outbox/src/types.ts:3-10`; sin evento |
| Identidad real de quien aprueba | Solo texto libre | `actor` es autodeclarado (`api.ts:105-109`, `gate.ts:158-160`); no hay login ni sesión |
| Cuerpo, asunto y remitente del correo | No (correcto) | Ningún emisor los guarda; el XML tampoco va a la auditoría |
| Clave, cédula, montos, actor y justificación | **Sí, en claro** | `ingest.ts:197-200`; `api.ts:130-135`; `redactAuditText` no se llama fuera de tests (`packages/core/tests/security.test.ts:3,65-75`) |
| XML completo / Mensaje Receptor / fila del libro | No en auditoría, sí en otros lados | `wires_proposals.mensaje_receptor_xml`, `fila_libro_json` y `wires_fiscal_outbox.payload_xml` los guardan enteros (`001_init.sql:127-128`, `001_outbox.sql:16`) |
| Tokens y credenciales | No hoy, pero sin garantía | No hay logger que pueda filtrarlos; la única defensa es una regex unitaria no aplicada |

**O-8 · Alto · La redacción es una convención incumplida.** El comentario de la migración afirma que el payload ya pasó por `redactAuditText` (`001_init.sql:244`), pero la función no tiene llamadores de producción. Además es regex sobre strings, no estructural: un payload anidado `{ emisor: { cedula: "..." } }` pasa intacto (`packages/core/src/redact.ts:7-27`). La `justificacion` humana, el `actor`, la clave y la cédula se guardan tal cual.

**O-9 · Medio · No hay logger estructurado ni niveles.** Todo es `console.log`/`console.error` de demo, CLI y arranque (`apps/wires-console/src/{demo,cli,server}.ts`). No hay JSON logs, `traceId`, rotación ni niveles. En MCP la regla implícita es «solo stderr», pero no está escrita ni verificada.

### F. Contrato de eventos, estados y métricas

- **Capitalización inconsistente:** el schema usa `RULE|AGENT|HUMAN|ROBOT|SYSTEM` (`audit.ts:4`) y el CHECK de Postgres usa minúsculas (`001_init.sql:242`). No hay mapper.
- **Estados inconsistentes:** `ports.ts:65-73` define `RECIBIDO|EN_REVISION|EXCEPCION|DUPLICADO|ARCHIVADO|APROBADO|EJECUTADO|ERROR`; el CHECK de la migración agrega `PROPUESTO|EJECUTANDO|REGISTRADO|RECHAZADO|VENCIDO` (`001_init.sql:66-79`). Además `updateEstado` no se llama nunca: el estado no cambia después de la ingesta, y `VENCIDO` jamás se asigna.
- **`wires_executions` no tiene `document_id`** (`001_init.sql:181-215`), pero la fórmula de la métrica 3.6 lo usa (`evals/wires/metrics.md:154-156`).
- **Las 8 métricas del spec no se pueden medir con lo que se emite:** 3.1 depende de `PROPOSAL_CREATED` persistido y del set real; 3.2 espera `EXCEPTION_RAISED.payload.tipo` y el código emite `motivo`/`reglas`/`explicacion` (`metrics.md:77`); 3.3 necesita `payload.fecha_correo` (`metrics.md:97`); 3.4 necesita los eventos de aprobación persistidos (`metrics.md:115`); 3.5 necesita `wires_executions` + `PAD_RESULT` + `QUEUE_CLOSED` (`metrics.md:140`); 3.6 necesita `HACIENDA_RESPONSE` y el estado `VENCIDO` (`metrics.md:162`); 3.7 necesita un evento de llamada al modelo (`metrics.md:180`); 3.8 necesita un evento con `payload.tool` de UiPath (`metrics.md:196`).

## Riesgos

| # | Riesgo | Impacto | Probabilidad hoy | Mitigación propuesta |
| --- | --- | --- | --- | --- |
| R1 | Una factura se traba en Hacienda/PAD/cola y no hay evidencia en `wires` | Pérdida de crédito de IVA, fila duplicada o sin cerrar, MTTR alto | Alta | Emitir `HACIENDA_RESPONSE`, `PAD_LAUNCHED`, `PAD_RESULT`, `QUEUE_CLOSED` desde sus productores (P0-2) |
| R2 | Ingesta fallida sin correlación | Factura perdida sin rastro; reintentos indistinguibles | Alta | `ingestAttemptId`, hash del XML, id de cola y hash del correo en todos los caminos (P0-3) |
| R3 | Aprobación fuera de la consola sin evento | No se puede probar quién aprobó qué hash | Media-Alta | Auditar dentro de la compuerta, no en la capa HTTP (P0-2) |
| R4 | Reinicio del proceso borra la cadena | Evidencia total perdida en la demo | Alta | Escritor Postgres + verificación (P0-1) |
| R5 | Resultado de PAD descartado y contrato desalineado | Éxito leído como fallo o `CANCELADO` como `ERROR`; doble escritura al relanzar | Alta | Schema único, persistir `runId`/hash/ruta, conciliar antes de cerrar (P0-5) |
| R6 | PII y clave en la auditoría | Fuga en el repo o en un backup; incumple la propia política | Alta | Escritor único con redacción estructural y test de no-PII (P0-1) |
| R7 | Sin `traceId` | Cada incidente se investiga cruzando cuatro sistemas a mano | Alta | Propagar un id extremo a extremo (P0-3) |
| R8 | Sin request log ni errores persistidos | Un operador no sabe qué falló ni cuándo | Media | Logger JSON + request log + códigos de error (P0-6) |
| R9 | Orchestrator y logs de PAD fuera de control | Evidencia perdida al limpiar la máquina o purgar la cola | Media | Copiar/hashear logs a carpeta gitignored con retención; exportar historial de cola (P1-1) |
| R10 | Mensajes crudos en 500 | Filtra rutas internas o detalles de la base | Media | Mapear a códigos públicos y loguear el detalle solo del lado servidor (P0-6) |
| R11 | Métricas no medibles | No se puede reportar nada sin inventar números | Alta | Contrato de eventos alineado a `metrics.md` (P0-1) y vistas SQL (P1-3) |

## Propuestas

### P0 · Antes de conectar el flujo real

**P0-1 · Escritor único de auditoría con contrato tipado y redacción estructural.**
Un solo `AuditWriter.append()` (sin acceso público al sumidero) que antes de hashear: valide el payload contra un union discriminado por tipo (no `z.record`), aplique allowlist y redacción por nombre y por valor (clave, cédula, email, token, XML, justificación), agregue el HMAC de la clave en lugar de la clave, y persista en `wires_audit_events` (con lock de cadena por tenant). Envelope mínimo: `eventId`, `eventType`, `eventVersion`, `occurredAt`, `tenantId`, `traceId`, `documentId`, `proposalId?`, `approvalId?`, `executionId?`, `actor{type,id}`, `subject{claveHmac?, xmlSha256?, gmailMessageIdHash?, queueItemId?}`, `outcome{estado,motivo?,codigo?}`. Test obligatorio: un payload con todos los datos sensibles conocidos no aparece en `JSON.stringify(event)`.

**P0-2 · Emitir los eventos faltantes en el origen.**
- Compuerta: `PROPOSAL_CREATED`, `APPROVAL_GRANTED`, `APPROVAL_REJECTED`, `APPROVAL_INVALIDATED` (con `approvalId` anterior, versión y hash previo/nuevo).
- Ingesta: `RULE_EVALUATED` por regla (o array tipado), `DOCUMENT_RECEIVED` con clave/hash/cola en todos los caminos, y `EXCEPTION_RAISED` con `tipo: NEGOCIO|SISTEMA`.
- Outbox: intención encolada, envío, respuesta y reintentos (`HACIENDA_RESPONSE` con `respuestaRef` y estado).
- Puente: `PAD_LAUNCHED` (hash de la fila, `approvalId`) y `PAD_RESULT` (`padRunId`, estado, hash del resultado).
- Cierre: `QUEUE_CLOSED` con `queueItemId`, resultado y referencia al `PAD_RESULT`.

**P0-3 · Correlación de extremo a extremo.**
`traceId` generado por el robot (o por `/ingest` si falta) y propagado por header/argumento a MCP, agente, compuerta, outbox, archivo de entrada de PAD y archivo de resultado. Agregar `ingestAttemptId` por llegada, hash del `gmailMessageId` y `uipathQueueItemId` a todos los eventos de ingesta, incluso en el fallo. Regla: un evento sin `documentId` debe llevar `subject` con al menos hash del XML o id de cola.

**P0-4 · Vista «¿Por qué?» por factura.**
`GET /api/documents/:id/why` que devuelva `{ document, events (ordenados por cadena), proposalVersions, approvals, outbox, executions, chain: { ok } }`, con cada eslabón faltante marcado explícitamente («sin evidencia de aprobación», «PAD pendiente», «Hacienda sin respuesta»). En la consola, una sección dentro del detalle con el timeline y el tiempo transcurrido en cada estado. Si la cadena no verifica, la vista lo dice; nunca muestra un «0» como si fuera correcto.

**P0-5 · Evidencia de PAD unificada y conciliada.**
Un único schema Zod del archivo de resultado, compartido por el flujo, el README y `readPadResult`; aceptar `propuestaId`/`proposalId` con un campo canónico y distinguir `CANCELADO` de `ERROR`. Persistir `padRunId`, hash del resultado, ruta del log de corrida y hash de la fila entregada en `wires_executions` y en `PAD_RESULT`. Regla: la cola se cierra solo con resultado `OK`, `proposalId` y `contentHash` coincidentes y fila conciliada.

**P0-6 · Logging operativo mínimo.**
Logger JSON a stderr (stdout reservado al protocolo MCP) con `traceId`, nivel y campos permitidos; request log de método, ruta, status y duración en la consola; errores mapeados a códigos públicos sin `err.message` crudo en la respuesta; retención y rotación definidas.

### P1 · Antes de producción

**P1-1 · Puerto de Orchestrator y cierre idempotente.** `OrchestratorQueuePort` (`getItem`, `setTransactionStatus`, `addItem`, `retryItem`) con fake para tests; intención de cierre con clave idempotente `queueItemId:acción:intento`, reintento y `QUEUE_CLOSED`. Exportar el historial de la cola o guardar lo mínimo para no depender de su retención.

**P1-2 · Alertas de factura atascada.** Documento sin movimiento más de N horas, ítem de outbox `INCIERTO`, PAD pendiente, cadena rota y plazo a ≤2 días hábiles (el vigilante del spec está diseñado pero no implementado, `docs/wires/proceso.md:50-56`).

**P1-3 · Vistas SQL de métricas.** Una vista por métrica de `metrics.md` sobre auditoría + tablas, con `n`, denominador y exclusiones; reportar `no concluyente` si la cadena no verifica; reconciliar cada fila real del libro con una ejecución y un hash.

**P1-4 · Higiene de logs en los bordes RPA.** Nivel de log documentado en Orchestrator y PAD; prohibido imprimir cuerpo del correo, XML, tokens o filas completas; id de Gmail enmascarado; acceso y retención restringidos.

**P1-5 · Retención y anclaje.** Particiones de auditoría, ancla externa del último `event_hash` antes de borrar, retención de logs de PAD y cifrado de artefactos (`001_init.sql:295-308`).

### P2 · Mejoras

- **P2-1 · OpenTelemetry:** spans correo→ingesta→agente→compuerta→Hacienda→PAD con atributos hasheados y sin contenido.
- **P2-2 · Reconciliación diaria:** libro real contra `wires_executions` y auditoría; reportar filas sin origen y ejecuciones sin fila.
- **P2-3 · Pruebas de observabilidad:** caso dorado de reconstrucción «correo a fila» con datos sintéticos; un evento con PII es rechazado; `CANCELADO` no se lee como `OK`; matar el puente después del lanzamiento deja una ejecución `PENDIENTE` visible y relanzable.

## Qué no verifiqué

- No ejecuté tests, la demo, la consola ni el servidor MCP: el análisis es por lectura de código, DDL y documentación. La ausencia de la vista «¿Por qué?» se comprobó por búsqueda en `index.html`, no abriendo la consola.
- No corrí Postgres ni las migraciones: el comportamiento de `jsonb`, CHECKs, índices y del CHECK de actor en minúsculas no está probado empíricamente.
- No tuve acceso a un tenant de UiPath/Orchestrator ni a una instalación real de Power Automate Desktop: las rutas de logs, el diálogo de confirmación y el contenido de esos logs surgen del README del repo y de la documentación citada, no de una corrida real.
- No probé la lectura real de Gmail ni de adjuntos: el robot no existe (`Main.xaml` no está en el repo).
- No medí ninguna métrica: todas las afirmaciones sobre métricas son de definición y de disponibilidad de fuentes.
- No revisé la redacción con todas las entradas posibles; sus límites detallados están en `reports/wave-01/17-secrets-handling.md` y `reports/wave-01/08-test-data-privacy.md`.
- No revisé `warden` ni `Quimera` upstream, solo lo citado en este repo.
- No inspeccioné el historial de git (la tarea lo prohíbe), así que no puedo atribuir archivos a tareas previas ni comparar cambios.
