# 50 · Datos y métricas honestas

- **Fecha:** 2026-12-14
- **Repo:** `C:\Users\solan\Documents\Personal\Hacks\wires`
- **Modo:** solo lectura sobre el código y los documentos; el único archivo escrito es este informe. No se instaló nada ni se ejecutó ningún comando de git. Sí se corrió la suite (`corepack pnpm test`): **16 archivos, 147 pruebas, todas verdes** (24,68 s).
- **Spec:** `spec-bot-rpa.md`, secciones «Métricas (solo números medidos)» y «Pruebas, set de evaluación y métricas».
- **Definiciones:** `evals/wires/metrics.md` (243 líneas; fija fórmula y fuente de las ocho métricas, sin resultados).
- **Informes hermanos:** `reports/wave-01/50-runbook-and-metrics.md` (primera revisión), `reports/wave-03/42-devops-observabilidad.md` (eventos realmente emitidos), `reports/wave-03/49-data-set-evaluacion.md` (estado del set de evaluación).

## Contexto

La pregunta de este informe es acotada: **con el código que existe hoy, ¿qué métricas se pueden medir de verdad, cuáles no, cómo se reporta «no medido» sin inventar, y qué instrumentación mínima falta en qué orden?**

Método: leí `evals/wires/metrics.md`, el modelo de auditoría (`packages/core/src/schemas/audit.ts`, `audit-chain.ts`), el runtime offline, la ingesta, la compuerta y sus stores, la API y la UI de la consola, el bucle del agente y su `ModelPort`, el servidor MCP, el puente de PAD, el outbox fiscal, las migraciones SQL, `labels.csv` y el manifiesto sintético. Recalculé con PowerShell los SHA-256 de las claves, del contenido y de los nombres de archivo de los seis XML sintéticos. Corrí la suite de pruebas. No levanté Postgres, no ejecuté UiPath, Power Automate, Gmail ni Hacienda, y no medí ninguna de las ocho métricas.

El punto de partida es simple: `metrics.md` ya define bien qué se mide y cómo se calcula; lo que falta es la evidencia que cada fórmula necesita. Este informe separa tres cosas que suelen confundirse: **la definición** (existe), **la fuente** (casi no existe) y **el número** (no existe).

## Qué se puede medir hoy (2026-12-14)

**Respuesta corta: de las ocho métricas del spec, hoy no se puede reportar ninguna como métrica real.** No es que falten números: faltan las fuentes que los producen, y las que existen parcialmente viven en memoria y sobre datos sintéticos. Lo correcto hoy es `no medido` en las ocho, con el motivo.

| # | Métrica | ¿Medible hoy? | Fuente que existe | Qué falta | Etiqueta honesta |
| --- | --- | --- | --- | --- | --- |
| 3.1 | Exactitud de la acción propuesta | No (ni mecánicamente, sin reparar el set) | Propuestas en memoria + `labels.csv` + manifiesto | Set real, unión etiqueta ↔ caso, una corrida por caso, acción decidida por algo más que las reglas | `no medido` |
| 3.2 | Excepciones detectadas por tipo | Parcial, solo sintético y en memoria | `RuleResult{regla, ok, detalle, sistema}` + manifiesto | Persistencia, `RULE_EVALUATED`, `EXCEPTION_RAISED.tipo`, verdad humana | `no medido` (si se corre: `SINTÉTICO`) |
| 3.3 | Tiempo de correo a propuesta (p50/p95) | No | `creadoEn` de eventos en memoria | Fecha del correo, ingesta real, persistencia | `no medido` |
| 3.4 | Ediciones humanas por aprobación | No reportable; parcial en memoria | `Proposal.version/creadoEn`, `Approval.actor/decididoEn/valida` | Persistencia, actor de la edición, separar agente de humano, evento de edición | `no medido` |
| 3.5 | Filas escritas sin aprobación válida | No; un `0` sería falso | `gate.check` y aprobaciones en memoria; DDL de `wires_executions` | Ejecuciones reales, `PAD_RESULT`/`QUEUE_CLOSED`, libro, `n > 0`, cadena válida | `no medido` (prohibido `0`) |
| 3.6 | Plazos de 8 días vencidos | No | `deadlineAt` del documento y R8 | Envío real, estado `VENCIDO`, semántica oficial del plazo, sandbox ≠ producción | `no medido` |
| 3.7 | Costo de modelo por factura | No | `modeloUsado` (texto libre) | Uso de tokens en `ModelPort`, evento `MODEL_CALL`, tabla de precios | `no medido` |
| 3.8 | Llamadas MCP de UiPath por día | No | Nada | Cliente MCP de UiPath, contador, logs de Orchestrator | `no medido` |

### Lo que sí se puede observar hoy (y no es métrica)

- **Integridad de la cadena de auditoría** de una corrida en memoria (`verifyAudit`): es un control de calidad, no una métrica. La demo valida con 2 eventos (`reports/wave-03/11-verificacion-demo-e2e.md:22,37`).
- **Conteo de reglas en verde/rojo por documento** en una corrida sintética: observación cruda, sin set real ni verdad humana.
- **Versiones de propuesta de un documento** y si existe una aprobación vigente (`gate.check`): en memoria y sin actor de la edición.
- **Comportamiento del código**: 147 pruebas verdes. Es evidencia de que los mecanismos funcionan, no una medición de producto.
- **El brazo «a mano» del protocolo antes/después** (`metrics.md:201-232`) es cronometrable hoy con papel y cronómetro. El brazo «consola» no puede correr facturas reales todavía: el servidor siembra tres sintéticos al arrancar (`apps/wires-console/src/seed.ts:4-8,21-30`) y no hay `/ingest` HTTP.

## Hallazgos

### H1 · Alto · Ninguna de las ocho tiene fuente completa; las que «casi» la tienen darían un número falso

**Evidencia:** la tabla anterior. No hay runner de métricas (grep de `metrics` en `*.ts`: sin coincidencias); `metrics.md` es documentación, no código. Sus propias reglas prohíben reportar demos, fixtures o corridas de prueba como medición (`metrics.md:9-18`).
**Impacto:** cualquier cifra publicada hoy sería una estimación, un número de demo o un cero por vacío. La primera medición honesta es la tabla vacía.

### H2 · Alto · Seis de once tipos de evento tienen emisor; justo faltan los de salida

**Evidencia:** el catálogo declara 11 tipos (`packages/core/src/schemas/audit.ts:7-19`). Se emiten `DOCUMENT_RECEIVED` y `EXCEPTION_RAISED` desde la ingesta (`packages/wires-core/src/ingest.ts:62-70,94-102,123-135,190-220`), `PROPOSAL_CREATED` solo desde `ingestAndPropose` (`packages/wires-core/src/offline-runtime.ts:206-218`) y `APPROVAL_GRANTED`/`APPROVAL_REJECTED`/`APPROVAL_INVALIDATED` solo desde la API de la consola (`apps/wires-console/src/api.ts:125-138,166-178`). `RULE_EVALUATED`, `HACIENDA_RESPONSE`, `PAD_LAUNCHED`, `PAD_RESULT` y `QUEUE_CLOSED` no tienen escritor. `MODEL_CALL` ni siquiera está en el enum. La consola no consume `/api/audit` aunque el servidor lo expone (`apps/wires-console/src/server.ts:44-50`; `public/index.html:810-812` solo define documentos, decisión y edición).
**Impacto:** 3.2, 3.5, 3.6 y 3.7 no tienen fuente de auditoría. La vista «¿Por qué?» tampoco existe.

### H3 · Alto · La evidencia vive en RAM y la consola arranca sembrada con sintéticos

**Evidencia:** el único sumidero es `InMemoryAuditSink` (`packages/wires-core/src/offline-runtime.ts:30-47`); los stores de documentos y aprobaciones son en memoria (`packages/wires-core/src/store/memory.ts:7-44`; `packages/approval-gate/src/store.ts:23-74`). No hay cliente Postgres en el código: grep de `from "pg"` / `new Pool`: sin coincidencias (la única mención a `postgres://` es la regex de redacción, `packages/core/src/redact.ts:13`). Las tablas existen solo como DDL (`packages/wires-core/migrations/001_init.sql`, `packages/fiscal-outbox/migrations/001_outbox.sql`). La consola se siembra en cada arranque con tres XML sintéticos (`apps/wires-console/src/seed.ts:4-8,21-30`).
**Impacto:** no hay serie temporal, ni p50/p95, ni ediciones por aprobación, ni reconciliación entre corridas. Todo número muere al reiniciar el proceso.

### H4 · Alto · La compuerta decide sin auditar; la consola audita después y solo por HTTP

**Evidencia:** `ApprovalGate` no depende de ningún sumidero de auditoría (`packages/approval-gate/src/gate.ts:41-184`). Los eventos de aprobación los escribe la capa HTTP (`apps/wires-console/src/api.ts:125-138`). La demo llama a la compuerta directo y produce solo 2 eventos (`apps/wires-console/src/demo.ts:42-68`; `reports/wave-03/11-verificacion-demo-e2e.md:22,37`). `proposal.create` por MCP (`apps/wires-mcp/src/tools.ts:215-231`) o por el toolbox (`apps/wires-agent/src/runtime-toolbox.ts:78-100`) no deja `PROPOSAL_CREATED`.
**Impacto:** no se puede atribuir quién aprobó qué hash fuera de la consola; la evidencia de 3.4 queda incompleta por diseño.

### H5 · Medio · «Edición» no se distingue de «invalidación» ni de una repropuesta del agente

**Evidencia:** `api.edit` escribe siempre `APPROVAL_INVALIDATED` después de `gate.editProposal` (`apps/wires-console/src/api.ts:166-178`), aunque no hubiera ninguna aprobación que invalidar: `invalidateApprovals` devuelve un conteo que la compuerta descarta (`packages/approval-gate/src/gate.ts:140-142`). La versión sube tanto al editar como al crear una propuesta nueva (`gate.ts:52-53,109`), así que una repropuesta del agente también incrementa `version`. El actor de la edición solo vive en el evento, con fallback `"consola"` (`api.ts:171`), no en la propuesta.
**Impacto:** la fórmula de 3.4 (`version − 1`) contaría repropuestas del agente como ediciones humanas y no podría separar invalidaciones reales de las que no lo son.

### H6 · Alto · No existe la fecha del correo: 3.3 no se puede medir como está definida

**Evidencia:** `IngestRequest` no tiene `receivedAt` (`packages/wires-core/src/ingest.ts:17-23`); `DocumentRecord.createdAt` es la hora de ingesta (`ingest.ts:186`); el payload de `DOCUMENT_RECEIVED` lleva clave, emisor, total, moneda, estado, reglas y flags, pero no `fecha_correo` (`ingest.ts:196-204`). `metrics.md:97` usa `payload_redactado.fecha_correo` como tiempo inicial. El README del robot planea un `recibidoEn` en la cola (`rpa/uipath/CuadraIngesta/README.md:34`), pero el robot no existe (`Main.xaml` ausente).
**Impacto:** el proxy «ingesta → propuesta» es casi cero (ocurre en la misma llamada) y no es la métrica. Sin la fecha del correo, 3.3 queda `no medido`.

### H7 · Alto · Reglas no persistidas y excepciones heterogéneas bajo el mismo tipo de evento

**Evidencia:** las reglas se evalúan (`packages/wires-core/src/ingest.ts:113-119`) y se guardan solo dentro del documento en memoria (`ingest.ts:184`). No se emite `RULE_EVALUATED` y `wires_rule_results` no tiene escritor (`001_init.sql:101-110`). `EXCEPTION_RAISED` se usa para tres cosas distintas: clave duplicada con `{motivo, clave}` (`ingest.ts:94-102`), reglas bloqueantes con `{reglas:[{regla, detalle}]}` (`ingest.ts:208-220`) y explicación del agente con `{explicacion}` (`apps/wires-agent/src/runtime-toolbox.ts:107-115`; `apps/wires-mcp/src/tools.ts:241-249`). Ninguno lleva `tipo`, que `metrics.md:77` da por existente. `RuleResult` tiene `sistema` (`packages/wires-core/src/rules/types.ts:7-13`) pero la tabla no tiene esa columna.
**Impacto:** 3.2 no es medible, y un conteo por tipo de evento mezclaría fallas de regla con explicaciones del agente.

### H8 · Alto · El set real no existe y las etiquetas no se pueden unir a los casos

**Evidencia:** `labels.csv:2-7` tiene seis filas, todas `synthetic-*`; los `case_id` no coinciden con los del manifiesto (`evals/wires/synthetic/manifest.json`), y `synthetic-doctype-inyectado` no tiene archivo. Recalculé SHA-256 de la `Clave`, del contenido y del nombre de archivo de los seis XML: **ninguna** coincide con las seis filas de `labels.csv`. Las claves hasheadas son `d49e35a8…` (baseline y duplicado comparten clave), `0329665b…`, `82a96ce4…`, `ab64d2de…` y `b8642854…`. El informe 49 documenta además que las filas son exactamente `sha256(case_id)` (`reports/wave-03/49-data-set-evaluacion.md:40-44`), un hash que cualquiera recalcula porque el `case_id` está al lado. `evals/wires/cases/` está gitignored y no existe en esta máquina; no hay columna `kind` (real/sintético).
**Impacto:** 3.1 y 3.2 no son medibles sobre real. La unión que define la exactitud (`sha256(clave) = labels.clave_sha256`, `metrics.md:56`) no encontraría ni una fila.

### H9 · Medio · La exactitud del «agente» mediría a las reglas

**Evidencia:** la acción se deriva de las reglas en rojo (`packages/wires-core/src/proposal-builder.ts:107-127`), el bucle del agente repite la misma derivación (`apps/wires-agent/src/agent.ts:67-74`) y la herramienta MCP usa `draft.action` (`apps/wires-mcp/src/tools.ts:215-219`). El modelo solo produce el texto de la explicación (`apps/wires-agent/src/model.ts:20-30`).
**Impacto:** reportar «exactitud del agente» sería engañoso: se estaría evaluando R1–R8. Hay que rotularlo «sistema de reglas» o cambiar el diseño (y decirlo).

### H10 · Alto · Costo de modelo sin fuente y sin atribución confiable

**Evidencia:** `ModelRequest`/`ModelResponse` solo llevan texto y modelo (`apps/wires-agent/src/model.ts:5-18`); el mock no reporta uso ni precio (`model.ts:20-30`). `modeloUsado` lo fija el llamador con texto libre: `"mock-deterministic"` (`apps/wires-agent/src/runtime-toolbox.ts:97`), `"reglas-deterministas-offline"` (`packages/wires-core/src/offline-runtime.ts:203`) y `"mcp-agent"` (`apps/wires-mcp/src/tools.ts:224`). No hay evento de llamada al modelo ni campos de tokens o precio (grep de `MODEL_CALL|tokensIn|tokensOut|priceRef|latencyMs`: sin coincidencias). `metrics.md:180` admite que el catálogo actual no lo tiene.
**Impacto:** 3.7 es `no medido`. Estimar tokens por longitud del texto o costo por tarifa supuesta sería inventar.

### H11 · Alto · Sin ejecuciones, la única meta numérica del spec daría un cero falso

**Evidencia:** `wires_executions` existe solo como DDL (`001_init.sql:181-215`): grep de `wires_executions` en `*.ts`: sin coincidencias. El outbox fiscal está probado pero no tiene llamador fuera de sus tests (`packages/fiscal-outbox/src/outbox.ts`; `tests/outbox.test.ts`). El puente de PAD lanza y lee el resultado, y lo descarta (`apps/wires-pad-bridge/src/launch.ts:24-93`). Además la consulta de `metrics.md:140` usa `estado = 'ok'` mientras el CHECK admite `'OK'` (`001_init.sql:186-193`), y `metrics.md:154-156` usa `wires_executions.document_id`, columna que no existe (`001_init.sql:181-199`).
**Impacto:** 3.5 es `no medido`. Una consulta de conteo sobre la tabla vacía devolvería `0` y parecería que se cumplió la meta. La meta `0` solo vale con `n > 0`, ejecuciones reconciliadas y cadena de auditoría válida.

### H12 · Medio · El plazo no tiene estado ni una semántica única

**Evidencia:** `DocumentEstado` en TypeScript no incluye `VENCIDO` (`packages/wires-core/src/ports.ts:65-73`) mientras el CHECK de la base sí (`001_init.sql:66-79`), y `updateEstado` nunca se llama (grep: solo la definición `ports.ts:106` y la implementación `store/memory.ts:37`). `deadlineFor` suma 8 días hábiles a la fecha de emisión (`packages/wires-core/src/deadline.ts:124-130`) y R8 pasa con `remaining >= 0` (`rules/r8-deadline.ts:10`). El spec y el runbook hablan de los primeros 8 días hábiles del mes siguiente (`spec-bot-rpa.md:9`; `docs/wires/runbook.md:19,53-61`) y el robot calcularía desde `recibidoEn`. Son definiciones distintas del mismo plazo.
**Impacto:** 3.6 es `no medido`, y aun con datos el denominador sería discutible. El estado del documento no cambia después de la ingesta, así que tampoco se puede partir de `estado = 'VENCIDO'`: nunca se asigna.

### H13 · Medio · Cuota MCP de UiPath sin fuente

**Evidencia:** no hay cliente MCP de UiPath en el repo; `apps/wires-mcp` es el servidor local de wires. No hay payload con `tool` de prefijo `uipath.`. `metrics.md:191-199` exige logs del servidor MCP de UiPath o de Orchestrator, más un control local cruzado; el límite de 50 llamadas al día es por organización (`spec-bot-rpa.md:26`).
**Impacto:** 3.8 es `no medido`. Un contador local, si existiera, subcontaría las llamadas hechas por otras herramientas de la misma organización.

### H14 · Medio · La cadena de auditoría tiene límites que afectan a toda métrica basada en ella

**Evidencia:** `InMemoryAuditSink` encadena un único array global (`packages/wires-core/src/offline-runtime.ts:30-47`), mientras el DDL define la cadena por tenant (`001_init.sql:256-259` y notas `:273-282`). `verifyAuditChain([])` devuelve `{ok:true}` (`packages/core/tests/audit-chain.test.ts:104-106`). No hay ancla externa del último hash (`001_init.sql:305-307`). El `creadoEn` lo pone el llamador (`packages/core/src/schemas/audit.ts:34`; `audit-chain.ts:19-29`) y el hash lo cubre, pero no hay garantía de reloj monótono.
**Impacto:** «cadena OK» sobre cero eventos no prueba nada; un truncado total es indetectable; relojes no monótonos pueden producir duraciones negativas. Cualquier métrica que dependa de la cadena hereda esos límites.

## Cómo reportar «no medido» sin inventar

`metrics.md:9-18` ya fija las reglas de reporte. Estas son las reglas operativas para aplicarlas hoy, cuando casi todo falta.

### Estados permitidos

| Estado | Significado | Cuándo usarlo |
| --- | --- | --- |
| `medido` | Valor + unidad + fecha + set real (id, n, rango) + commit + fuente + quién midió | Solo con fuente verificable y cadena válida |
| `SINTÉTICO` | Valor medido solo sobre fixtures, en tabla aparte y rotulada | Mecanismos de prueba; nunca promedio con real |
| `no medido` | No hay fuente o no hay dato; se escribe igual, con el motivo y qué falta | Es el valor correcto de las ocho hoy |
| `no concluyente` | Hay fuente pero no es confiable: cadena rota, sets mezclados, dos fuentes discrepan | Se repara y se explica antes de volver a medir |
| `no aplica` | No existe el universo de datos (p. ej. cuota UiPath sin integración) | Poco frecuente; se justifica |

### Reglas

1. Toda fila lleva métrica, valor, unidad, fecha, set, fuente/consulta, commit y quién midió (plantilla de `metrics.md:20-30`). Sin fecha o sin set, el valor es `no medido` (`metrics.md:12`).
2. **`0` solo con `n > 0` y fuente verificada.** Tabla vacía no es cero: es `no medido (sin datos)`. Aplica de lleno a 3.5, que es la única meta numérica del spec.
3. Sintéticos en tabla aparte con el rótulo `SINTÉTICO`; nunca en el denominador real ni promediados con real (`metrics.md:13`).
4. No se mezclan ni se promedian sets distintos (`metrics.md:14`). Si se mide un subconjunto, se reportan las exclusiones por `case_id` (`metrics.md:15`).
5. No se estima: ni tokens por longitud del texto, ni costo por tarifa supuesta, ni p95 con `n < 20` (se informa `insuficiente (n < 20)` y se dan p50 y máximo; `metrics.md:88-95`).
6. Sandbox no es producción: `enviado_sandbox` se reporta con esa etiqueta y **no** cuenta como plazo cumplido (`metrics.md:161`).
7. Cadena de auditoría rota ⇒ `no concluyente` para esa ventana (`metrics.md:17`), no `0` ni «OK».
8. Se declara la zona horaria y la fuente de cada timestamp (correo, robot, servidor, PAD). Si una duración da negativa, se reporta como problema de reloj, no se recorta a cero.
9. Se reportan `n`, denominador y rango de fechas junto al valor.
10. Un número de demo, fixture o corrida de test no es medición (`metrics.md:18`). Si aparece en un informe, va marcado y no describe el sistema.
11. Si no hay runner, la tabla se llena a mano con `no medido` y su motivo; no se deja vacía ni con `-`.

### Anti-patrones (lo que no se escribe)

| Lo que se suele escribir | Por qué es mentira | Qué escribir |
| --- | --- | --- |
| `Filas sin aprobación válida: 0` | `wires_executions` está vacía; es un cero por ausencia | `no medido: sin ejecuciones` |
| `Costo de modelo: ~USD 0.002/factura` | No hay tokens medidos; se estimó del texto | `no medido: falta MODEL_CALL` |
| `Exactitud: 83 %` | 5 de 6 casos son sintéticos y las etiquetas no unen | `SINTÉTICO: …` (aparte) o `no medido` |
| `p95 correo→propuesta: 0.3 s` | Midió ingesta→propuesta, no correo→propuesta | `no medido: falta fecha_correo` |
| `Plazos vencidos: 0 %` | Denominador elegido a dedo, sin documentos vencidos | `no medido: falta universo y fecha de corte` |
| `Llamadas MCP UiPath: 0/50` | No hay logs de la organización | `no medido: sin contador` |
| `Reglas: 100 %` | El stub de Hacienda siempre dice «aceptada» | `SINTÉTICO: 8/8 con puertos stub` |

## Propuestas

### A · Protocolo de reporte (se puede hacer hoy, sin código)

1. Publicar en `evals/wires/metrics.md` (o un anexo) la tabla de estado con las ocho en `no medido`, fecha `2026-12-14` y el motivo de cada una. Que el estado inicial quede escrito evita que alguien complete números a mano.
2. Un archivo de estado por métrica (`medido | no medido | bloqueador`) que se actualice en el mismo commit que agrega la fuente. Sin fuente nueva, la fila no cambia.
3. Regla dura: ni README ni CV llevan una métrica hasta que esté `medido` sobre el set real, con fecha y commit (`metrics.md:16`).
4. Todas las tablas separan `sandbox` y `producción`.
5. La evidencia que se publique son agregados y hashes (del set, del libro, de la cadena), nunca payloads crudos con claves, cédulas o justificaciones.

### B · Instrumentación mínima, en orden

Principio de orden: primero la verdad (evidencia durable, completa y atribuible), después los campos que desbloquean varias métricas, después los sistemas externos, y al final el set real. Cada fase deja un criterio de aceptación verificable.

| Fase | Qué agrega | Métricas que habilita | Depende de |
| --- | --- | --- | --- |
| 0 | Runner de reporte que solo emite `no medido` | Ninguna; evita inventar | — |
| 1 | Persistencia y auditoría única con actor | 3.4 y base de todas | 0 |
| 2 | Fechas y resultados de reglas | 3.2, 3.3 | 1 |
| 3 | Ejecución, Hacienda, PAD y plazo | 3.5, 3.6 | 1, 2 |
| 4 | Uso y costo de modelo | 3.7 | 1 |
| 5 | Contador de cuota UiPath | 3.8 | 1 |
| 6 | Set real etiquetado y corrida | 3.1, 3.2 (real) | 1–2 |

**Fase 0 · Línea base honesta.** Un comando `pnpm metrics --set <id>` que lea las definiciones y emita las ocho filas `no medido` con motivo y fuente faltante. Validaciones duras: una fila con número y sin fecha/set/commit es error; un `0` cuya tabla fuente está vacía es error; un sintético en tabla real es error. *Aceptación:* hoy corre y no inventa nada; un test falla si alguien agrega un número sin metadatos.

**Fase 1 · Auditoría durable y atribuible.** Un solo escritor de auditoría y adaptadores Postgres reales para documentos, propuestas, aprobaciones y eventos; cadena por tenant. Que la compuerta emita por sí misma `PROPOSAL_CREATED`, `APPROVAL_GRANTED`, `APPROVAL_REJECTED` y `APPROVAL_INVALIDATED` con `actor`, `proposalId`, `approvalId` anterior, versión y hash previo/nuevo. Un evento de edición con `editedBy`, `fromVersion`, `toVersion`, `fromHash`, `toHash` y campos cambiados. Mapear mayúsculas/minúsculas entre Zod y SQL y alinear los estados. *Aceptación:* con la base sola se reconstruye la historia de versiones de cada documento, cuántas creó el agente, cuántas editó un humano, qué aprobaciones se invalidaron y quién.

**Fase 2 · Tiempos y reglas.** `receivedAt` (idealmente el `internalDate` de Gmail, no el header `Date`) e `ingestedAt` en el documento y en `DOCUMENT_RECEIVED`; `RULE_EVALUATED` por regla (o `wires_rule_results` con `sistema`, `detalle`, `evaluadoEn`); `EXCEPTION_RAISED` con `tipo` (negocio/sistema/seguridad), `origen` (regla/agente), `regla` y `codigo`; `PROPOSAL_CREATED` desde todos los caminos con `proposalId`, `modeloUsado` y `agentRunId`. Política de reloj: UTC ISO en storage, America/Costa_Rica para días hábiles, robot y servidor registrados por separado si son máquinas distintas, Δ negativos rechazados. *Aceptación:* p50/p95 correo→propuesta por ruta (XML/PDF) y recall/precisión por tipo contra etiqueta humana.

**Fase 3 · Ejecución y plazo.** Cablear el outbox a un worker y escribir `wires_executions` con `documentId` (o un join documentado), `proposalId`, `approvalId`, paso, estado, intento, inicio/fin, `respuestaRef` y `padRunId`; emitir `HACIENDA_RESPONSE` (con `sandbox|produccion`), `PAD_LAUNCHED`, `PAD_RESULT` y `QUEUE_CLOSED`; asignar `VENCIDO` con un job diario; unificar la semántica del plazo con el calendario oficial; unificar el contrato del resultado de PAD. *Aceptación:* cada fila del libro reconcilia con una ejecución y una aprobación válida; 3.5 se reporta solo con `n > 0`; 3.6 distingue respondido a tiempo, vencido y sandbox.

**Fase 4 · Costo de modelo.** `ModelResponse.usage { provider, model, version, tokensIn, tokensOut, latencyMs, priceRef }`; tabla de precios versionada y fechada; evento `MODEL_CALL` con `documentId`, `proposalId`, modelo, tokens, `priceRef`, latencia, reintento y hash del prompt (nunca el prompt); presupuesto por corrida. *Aceptación:* el costo por factura se reproduce desde eventos + tabla de precios, con reintentos incluidos y contados.

**Fase 5 · Cuota de UiPath.** Registrar cada llamada al MCP de UiPath en la auditoría local (`payload.tool` con prefijo `uipath.`) y cruzarla con los logs de Orchestrator para el total de la organización; agregación diaria en UTC−6 y desglose automático/manual/reintento. *Aceptación:* tabla diaria con llamadas, porcentaje, pico y desglose; `wires-mcp` local nunca se cuenta.

**Fase 6 · Set real y exactitud.** Reparar `labels.csv` (convención de hash documentada y probada, `case_id` igual al manifiesto, columna `kind`), juntar al menos 30 casos reales con permiso escrito, congelar las etiquetas antes de correr, una corrida por caso, reportar exclusiones. *Aceptación:* un comando corre el set y emite la tabla real y la sintética separadas. Nota: como la acción la deciden las reglas (H9), 3.1 mide el sistema de reglas; si se quiere medir el modelo hay que cambiar el diseño y reportarlo como otra métrica.

**Por qué ese orden.** La fase 0 va primero porque la primera medición debe ser un `no medido`, no un número inventado. La fase 1 va segundo porque sin persistencia ni actor no hay historia que medir. La fase 2 desbloquea dos métricas con el mismo trabajo (fechas y reglas). La fase 3 es la única meta numérica del spec y la más riesgosa, porque depende de Hacienda, PAD y la cola. Las fases 4 y 5 miden costo y cuota, no corrección, y no deben competir con la salida. La fase 6 va al final porque exige datos reales y etiquetas congeladas, y sin las anteriores no se puede correr ni auditar.

## Riesgos

| # | Riesgo | Severidad | Por qué |
| --- | --- | --- | --- |
| 1 | Reportar `0` desde una tabla vacía | Alta | La única meta numérica del spec parecería cumplida sin ninguna ejecución |
| 2 | Presentar demos o sintéticos como resultados | Alta | Contamina el CV y el README; `metrics.md` lo prohíbe y nada lo impone por código |
| 3 | Estimar costo o tokens por longitud del texto | Alta | Un número inventado con apariencia de medición es peor que `no medido` |
| 4 | Mezclar fecha del correo, hora de ingesta y reloj del host | Media-Alta | p50/p95 quedarían mal sin que se note; requiere política de reloj explícita |
| 5 | Contar repropuestas del agente como ediciones humanas | Media | 3.4 mediría otra cosa; falta actor por versión |
| 6 | Contar un Mensaje Receptor de sandbox como plazo cumplido | Alta | El crédito de IVA es de producción; sandbox no prueba nada ante Hacienda |
| 7 | Plazo legal mal definido (emisión vs mes siguiente) | Alta | 3.6 sería incorrecta aun con instrumentación perfecta |
| 8 | Subcontar la cuota MCP (local vs organización) | Media | El límite de 50 es por organización; un contador local miente |
| 9 | Cadena truncada o global sin ancla externa | Media | Un «OK» sobre cero eventos o una cadena truncada pasan desapercibidos |
| 10 | Publicar payloads con PII o justificaciones | Alta | La auditoría guarda clave, cédula, actor y justificación en claro; los informes deben usar agregados y hashes |
| 11 | Etiquetas contaminadas o set mezclado | Media | La exactitud se mide contra una verdad dudosa y se vuelve no concluyente |

## Qué no verifiqué

- No levanté Postgres ni apliqué las migraciones: el esquema se revisó por lectura del DDL.
- No corrí la consola web, la demo, el agente, el MCP ni el puente de PAD; solo la suite de pruebas (147 verdes). La verificación de la demo se toma de `reports/wave-03/11-verificacion-demo-e2e.md`.
- No ejecuté UiPath, Power Automate, Gmail ni Hacienda: todo lo de esas piezas es por lectura de README/ADR y código local.
- No tuve casos reales (`evals/wires/cases/` no existe acá) ni medí ninguna de las ocho métricas ni el antes/después.
- No confirmé con una fuente oficial de Hacienda la regla legal exacta del plazo de 8 días hábiles; solo comparé lo que dicen el spec, el runbook y el código.
- En las etiquetas probé SHA-256 de la clave, del contenido y del nombre de archivo de los XML, no todas las normalizaciones posibles (por ejemplo clave con guiones o `case_id` con prefijo); el informe 49 documenta que las filas actuales son `sha256(case_id)`.
- No revisé en detalle el CI ni toda la UI de la consola; verifiqué las rutas que consume (`public/index.html:810-812`), no cada interacción.
