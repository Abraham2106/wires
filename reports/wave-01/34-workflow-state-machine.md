# 34 · Máquina de estados del documento y de la propuesta

- **Tipo de tarea:** análisis de solo lectura. No se editó código ni configuración; este informe es el único archivo escrito.
- **Fecha:** 14 dic 2026.
- **Alcance revisado:** `packages/wires-core/src/{ports.ts,ingest.ts,store/memory.ts,offline-runtime.ts,rules/r4-duplicate.ts}`, `packages/wires-core/migrations/001_init.sql`, `packages/core/src/schemas/{proposal,approval,audit}.ts`, `packages/approval-gate/src/{gate,store}.ts` y sus pruebas, `apps/wires-console/src/{api,server}.ts`, `apps/wires-mcp/src/tools.ts`, `apps/wires-pad-bridge/src/launch.ts`, `docs/wires/{proceso,runbook,seguridad,glosario}.md`, ADR 0002/0004/0005/0006, los README de `rpa/`, y el spec `spec-bot-rpa.md`.
- **Estado del repo:** sin commits todavía. Existe implementación de ingesta y de la compuerta en memoria, pero no hay store de Postgres, ejecutor, outbox fiscal, puente PAD ni consola de estados; las transiciones posteriores a la ingesta no existen en código.

## Contexto

La tarea pide analizar la máquina RECIBIDO→EN_REVISION/EXCEPCION→APROBADO→EJECUTADO, más DUPLICADO/ARCHIVADO/ERROR, para el documento y la propuesta. Lo primero que aparece al leer el repo es que esa máquina no vive en un solo lugar ni está completa en ninguno:

1. **Documento.** Hay un enum en TypeScript que coincide con el de la tarea ([ports.ts](../../packages/wires-core/src/ports.ts):65-73) y **otro distinto** en el `CHECK` de Postgres ([001_init.sql](../../packages/wires-core/migrations/001_init.sql):66-79).
2. **Propuesta.** No tiene campo de estado: su ciclo de vida se deduce de la última fila de `wires_approvals` (`decision` + `valida`) y de si es la versión máxima ([approval.ts](../../packages/core/src/schemas/approval.ts):12-23; [gate.ts](../../packages/approval-gate/src/gate.ts):129-211).
3. **Ejecución.** `wires_executions` tiene un enum de cinco valores compartido entre Hacienda y Power Automate ([001_init.sql](../../packages/wires-core/migrations/001_init.sql):181-206).

El diseño documentado describe un flujo de cuatro destinos ([proceso.md](../../docs/wires/proceso.md):41-48) y separa excepciones de negocio y de sistema ([runbook.md](../../docs/wires/runbook.md):3-8), pero no fija transiciones, disparadores ni estados terminales. La pregunta de esta tarea es, entonces: **¿qué transiciones permite el sistema hoy, quién puede disparar cada una, dónde termina un documento, y qué falta para representar lo que pasa con Hacienda y con PAD?**

## Hallazgos

Severidad orientativa: **Alta** = permite un estado falso, pierde una transición o habilita ejecutar algo fuera de orden; **Media** = ambigüedad o deriva que bloquea una defensa; **Baja** = consistencia y documentación.

### A. No hay una máquina de estados: hay un enum y un setter libre

| ID | Hallazgo | Evidencia | Sev. |
| --- | --- | --- | --- |
| A1 | `updateEstado(documentId, estado)` acepta **cualquier** valor del enum: no recibe estado de origen, actor, motivo, versión ni evento de auditoría, y no valida la transición. Es un `Map.set` sobre el registro completo. | [memory.ts](../../packages/wires-core/src/store/memory.ts):37-43; [ports.ts](../../packages/wires-core/src/ports.ts):101-107 | Alta |
| A2 | **`updateEstado` no tiene ningún llamador.** La ingesta fija el estado inicial al insertar y nada lo vuelve a mover: un documento queda en `EN_REVISION` o `EXCEPCION` para siempre, aunque se cree una propuesta o se apruebe. `APROBADO`, `EJECUTADO` y `ERROR` nunca se asignan en código. | grep de `updateEstado` en `packages/` y `apps/`: solo la definición y la interfaz; [ingest.ts](../../packages/wires-core/src/ingest.ts):115-152 solo persiste la decisión inicial | Alta |
| A3 | El `CHECK` de Postgres valida el **valor** del enum, no la transición: no hay tabla de transiciones, trigger ni historial. `wires_documents` no tiene `version` ni `actualizado_en`, así que dos escritores concurrentes se pisan (last writer wins). | [001_init.sql](../../packages/wires-core/migrations/001_init.sql):66-80 | Alta |
| A4 | `RECIBIDO` nunca se persiste en el camino real: `IngestService` calcula el estado final **antes** de `saveDocument`, así que siempre inserta `EN_REVISION`, `EXCEPCION`, `DUPLICADO` o `ARCHIVADO`. `RECIBIDO` existe solo como default del esquema para inserts directos. | [001_init.sql](../../packages/wires-core/migrations/001_init.sql):66; [ingest.ts](../../packages/wires-core/src/ingest.ts):111-152 | Media |
| A5 | No hay conjunto de estados terminales ni regla que impida reabrir uno. Cualquier estado puede sobrescribirse por cualquier otro, incluido `REGISTRADO→EN_REVISION` o `ARCHIVADO→APROBADO`, si algún día existe el llamador. | A1; ausencia de guardas en el esquema | Alta |

### B. Dos enums incompatibles para el mismo campo

| ID | Hallazgo | Evidencia | Sev. |
| --- | --- | --- | --- |
| B1 | El enum SQL tiene 11 valores: `RECIBIDO, EN_REVISION, PROPUESTO, APROBADO, EJECUTANDO, REGISTRADO, RECHAZADO, ARCHIVADO, DUPLICADO, EXCEPCION, VENCIDO`. | [001_init.sql](../../packages/wires-core/migrations/001_init.sql):66-79 | Alta |
| B2 | El enum TypeScript tiene 8, distintos: `RECIBIDO, EN_REVISION, EXCEPCION, DUPLICADO, ARCHIVADO, APROBADO, EJECUTADO, ERROR`. Solo comparten seis valores. `PROPUESTO`, `EJECUTANDO`, `REGISTRADO`, `RECHAZADO` y `VENCIDO` no existen en TS; `EJECUTADO` y `ERROR` no existen en SQL. | [ports.ts](../../packages/wires-core/src/ports.ts):65-73 | Alta |
| B3 | Un escritor TS que use `EJECUTADO` o `ERROR` viola el `CHECK` de Postgres, y un lector TS que reciba `PROPUESTO`, `REGISTRADO` o `VENCIDO` no tiene rama para manejarlos (consola, MCP y agente pasan el string tal cual). Ningún estado exclusivo de SQL aparece en código TS. | grep de `PROPUESTO|APROBADO|EJECUTANDO|EJECUTADO|REGISTRADO|RECHAZADO|VENCIDO|ERROR` en `*.ts`: solo [ports.ts](../../packages/wires-core/src/ports.ts):71-72 | Alta |
| B4 | La máquina de la tarea tampoco coincide con ninguna de las dos: salta `PROPUESTO` (que sí está en SQL) y usa `EJECUTADO` (que no está en SQL). | B1-B2 | Media |

### C. La propuesta no tiene estado propio

| ID | Hallazgo | Evidencia | Sev. |
| --- | --- | --- | --- |
| C1 | `wires_proposals` no tiene columna `estado`, y `ProposalSchema` tampoco. Su ciclo se deriva de `wires_approvals` (`decision` approved/rejected, `valida` booleano) y de ser o no la versión máxima del documento. | [001_init.sql](../../packages/wires-core/migrations/001_init.sql):119-139; [proposal.ts](../../packages/core/src/schemas/proposal.ts):25-40 | Media |
| C2 | Los estados reales de la propuesta son predicados calculados, no datos: "sin aprobación", "aprobada", "rechazada", "invalidada" (`valida=false`) y "superada" (existe una versión mayor). `check()` los recalcula en cada consulta y devuelve `NO_APPROVAL`, `REJECTED`, `INVALIDATED`, `HASH_MISMATCH` o permitido. | [gate.ts](../../packages/approval-gate/src/gate.ts):167-211; [approval.ts](../../packages/core/src/schemas/approval.ts):27-41; [store.ts](../../packages/approval-gate/src/store.ts):30-39 | Media |
| C3 | "Superada" no se persiste: no hay `superseded_at` ni bandera equivalente. La versión vigente se descubre con un `MAX(version)` en memoria o en SQL, y `decide`/`check` la recalculan. Las carreras entre editar y decidir ya están documentadas en el informe 15 (B5/C1). | [gate.ts](../../packages/approval-gate/src/gate.ts):238-243; [store.ts](../../packages/approval-gate/src/store.ts):30-39 | Media |
| C4 | Una propuesta rechazada no es terminal: un `decide` posterior invalida la aprobación anterior y guarda una nueva `approved`. No hay guarda que exija una versión nueva de la propuesta para reabrir el caso, ni historial que diga por qué cambió. | [gate.ts](../../packages/approval-gate/src/gate.ts):129-161 | Media |
| C5 | La propuesta tampoco registra sus estados posteriores: "enviada a Hacienda", "ejecutada", "cancelada" o "vencida". Sigue "aprobada" para siempre en el modelo de propuesta; la ejecución vive en otra tabla colgada de la **aprobación**, no de la propuesta. | [001_init.sql](../../packages/wires-core/migrations/001_init.sql):181-206 | Alta |

### D. Ejecución: un enum para dos procesos distintos

| ID | Hallazgo | Evidencia | Sev. |
| --- | --- | --- | --- |
| D1 | `wires_executions.estado` = `PENDIENTE, EN_CURSO, OK, ERROR, CANCELADO`, compartido por `paso = hacienda|pad`. | [001_init.sql](../../packages/wires-core/migrations/001_init.sql):181-193 | Alta |
| D2 | **Hacienda:** faltan `DESPACHADA` (POST enviado), `INCIERTO` (salió y no hay respuesta confiable), `ACEPTADA` y `RECHAZADA` separadas de `OK`, `RECONCILIADA`, `REINTENTO_PROGRAMADO` y `CANCELADA_POR_INVALIDACION`. `OK` mezcla "el POST salió", "Hacienda aceptó el MR" y "el MR fue rechazado por validación"; `EN_CURSO` mezcla "no salió" con "salió y no sé". El informe 20 lo desarrolla en detalle. | [001_init.sql](../../packages/wires-core/migrations/001_init.sql):186-193; informe [20](20-double-execution-hacienda.md) H3/H8 | Alta |
| D3 | **PAD:** faltan `LANZADO` (URL abierta), `ESPERANDO_CONFIRMACION` (diálogo humano), `ESCRITO`/`YA_REGISTRADO` (idempotencia contra el libro) y `RESULTADO_INCIERTO` (corrió pero no se pudo leer un resultado fresco). `OK` significa "PAD escribió la fila" por comentario, pero el puente solo lee un archivo de resultado: no verifica el libro ni que el archivo corresponda a esta corrida. | [001_init.sql](../../packages/wires-core/migrations/001_init.sql):190; [launch.ts](../../apps/wires-pad-bridge/src/launch.ts):32-51; [RegistrarCompra README](../../rpa/power-automate/RegistrarCompra/README.md):70-82; seguridad S5 | Alta |
| D4 | **Ninguna capa proyecta la ejecución al documento.** `EJECUTANDO` (SQL) confluye el MR en vuelo y PAD en vuelo; `REGISTRADO` solo representa el lado PAD; no hay estado para el caso normal intermedio "Hacienda aceptó el MR y el libro está pendiente", ni para "el libro se escribió pero el MR falló" (que el orden de diseño debería impedir, pero el modelo no puede expresar ni detectar). | [001_init.sql](../../packages/wires-core/migrations/001_init.sql):71-73; [proceso.md](../../docs/wires/proceso.md):32-38 | Alta |
| D5 | El ambiente (sandbox/producción) no está en el estado ni en la ejecución: un MR enviado a sandbox y uno enviado a producción son indistinguibles. La ADR 0004 exige que el ambiente sea visible. | [001_init.sql](../../packages/wires-core/migrations/001_init.sql):181-206; [ADR 0004](../../docs/wires/adr/0004-salida-hacienda-outbox-sandbox.md):11-17; informe [25](25-sandbox-vs-production-boundary.md) H1 | Alta |

### E. Quién puede disparar cada transición

"Diseñado" = está en docs/spec; "implementado" = hay código en `wires` que lo hace.

| Transición | Disparador previsto | Dónde está escrito | ¿Implementado? |
| --- | --- | --- | --- |
| ∅ → `EN_REVISION` / `EXCEPCION` / `DUPLICADO` / `ARCHIVADO` | Ingesta (robot UiPath o carga manual) | [ingest.ts](../../packages/wires-core/src/ingest.ts):115-152; [proceso.md](../../docs/wires/proceso.md):18-27 | **Sí** (store en memoria) |
| `RECIBIDO` → … | Nadie: es solo el default del esquema | [001_init.sql](../../packages/wires-core/migrations/001_init.sql):66 | No; nunca se persiste (A4) |
| `EN_REVISION`/`EXCEPCION` → `PROPUESTO` | Agente (`proposal.create`) | spec § "Herramientas de `cuadra-mcp`"; [proceso.md](../../docs/wires/proceso.md):25-28 | **No**: no hay llamada a `updateEstado` |
| `PROPUESTO` → `APROBADO` | Persona (consola, `decide`) | [proceso.md](../../docs/wires/proceso.md):29-32; [ADR 0002](../../docs/wires/adr/0002-compuerta-aprobacion-typescript.md):11 | **No**: `decide` solo escribe la aprobación; el documento no cambia |
| `APROBADO` → `EJECUTANDO` | Outbox fiscal / puente PAD | [ADR 0004](../../docs/wires/adr/0004-salida-hacienda-outbox-sandbox.md):11; [proceso.md](../../docs/wires/proceso.md):32-35 | **No** |
| `EJECUTANDO` → `REGISTRADO` | Puente PAD tras resultado `OK` | [ADR 0005](../../docs/wires/adr/0005-power-automate-url-dialogo.md):15-17; [runbook.md](../../docs/wires/runbook.md):108-112 | **No** |
| Cualquiera → `RECHAZADO` | Persona o R6 de Hacienda | [runbook.md](../../docs/wires/runbook.md):48-51 | **No** |
| Cualquiera → `VENCIDO` | Vigilante diario de plazos | [proceso.md](../../docs/wires/proceso.md):50-56 | **No** ("todavía no está implementado") |
| Cualquiera → `ERROR` | Sistema | [ports.ts](../../packages/wires-core/src/ports.ts):73 | **No** |
| `EXCEPCION` → `EN_REVISION` | Persona resuelve la excepción | [runbook.md](../../docs/wires/runbook.md):89-96 | **No** |

Conclusión de E: **solo existe la primera transición**. Todo lo que la tarea llama "APROBADO→EJECUTADO" es hoy documentación, y `APROBADO` ni siquiera se escribe cuando la persona aprueba. La consola muestra `estado` del documento y, al lado, `propuesta.aprobada` calculado con `gate.check` ([api.ts](../../apps/wires-console/src/api.ts):34-80): el mismo hecho queda en dos campos que pueden contradecirse (`estado: EN_REVISION` con `aprobada: true`).

### F. Semánticas dobles y estados que se pisan

| ID | Hallazgo | Evidencia | Sev. |
| --- | --- | --- | --- |
| F1 | `ARCHIVADO` significa dos cosas: "no es factura / XML inválido" (sin fila en la base, `documentId: null`) y "el receptor no es la pyme" (con fila guardada). Ambas terminan en el mismo estado. | [ingest.ts](../../packages/wires-core/src/ingest.ts):70-77 y 116-117; [ingest.test.ts](../../packages/wires-core/tests/ingest.test.ts):30-38 y 59-68 | Media |
| F2 | `DUPLICADO` es una **respuesta**, no un estado persistido: al detectar una clave existente, la ingesta devuelve `DUPLICADO` con el id del documento viejo pero **no actualiza** su estado. El documento original sigue `EN_REVISION` y aparece en la bandeja. Además, si R4 falla dentro del camino de inserción, `saveDocument` intenta guardar otra fila con la misma clave: en Postgres viola el índice único (sin manejo) y en memoria la guarda igual. | [ingest.ts](../../packages/wires-core/src/ingest.ts):80-101 y 118-152; [001_init.sql](../../packages/wires-core/migrations/001_init.sql):84-85; [ingest.test.ts](../../packages/wires-core/tests/ingest.test.ts):49-57 | Alta |
| F3 | `EXCEPCION` confluye excepción de negocio y de sistema, que el runbook separa porque una no se reintenta y la otra sí. También absorbe "plazo vencido" (R8) y "totales no cuadran" (R5). | [runbook.md](../../docs/wires/runbook.md):3-8; [ingest.test.ts](../../packages/wires-core/tests/ingest.test.ts):40-47 y 80-87 | Alta |
| F4 | `VENCIDO` vs `EXCEPCION` no tiene precedencia definida: un documento puede estar vencido y en excepción a la vez, y el enum único obliga a elegir. El vigilante está diseñado para priorizar, no para transicionar. | [proceso.md](../../docs/wires/proceso.md):50-56 | Media |
| F5 | La misma palabra cubre tres hechos distintos: `RECHAZADO` (documento), `REJECT` (acción de la propuesta) y rechazo del **MR** por Hacienda; `ERROR` (sistema), `EXCEPCION` (negocio o sistema) y `RECHAZADO` se solapan. | [ports.ts](../../packages/wires-core/src/ports.ts):65-73; [proposal.ts](../../packages/core/src/schemas/proposal.ts):4 | Media |
| F6 | `REGISTRADO` dice "fila escrita en el libro" pero no dice si el MR se aceptó: un éxito aislado de PAD podría quedar `REGISTRADO` sin respuesta fiscal. `EJECUTANDO` no distingue cuál de las dos salidas está en curso. | [001_init.sql](../../packages/wires-core/migrations/001_init.sql):71-73 | Alta |
| F7 | `VENCIDO` no es terminal en los hechos: el runbook manda registrarlo sin MR, o sea que un documento vencido todavía necesita una corrida de PAD y una fila en el libro. Si la máquina lo trata como terminal, bloquea el registro; si no, no significa nada. | [runbook.md](../../docs/wires/runbook.md):58-61 | Alta |

### G. Trazabilidad de las transiciones

| ID | Hallazgo | Evidencia | Sev. |
| --- | --- | --- | --- |
| G1 | El catálogo de auditoría no tiene evento de cambio de estado de documento ni de propuesta superada: solo hitos (`DOCUMENT_RECEIVED`, `PROPOSAL_CREATED`, `APPROVAL_*`, `HACIENDA_RESPONSE`, `PAD_*`, `QUEUE_CLOSED`). El historial de estados no se puede reconstruir ni verificar. | [audit.ts](../../packages/core/src/schemas/audit.ts):7-19 | Alta |
| G2 | El cambio de estado y su evento de auditoría no están atados en una transacción (no hay store Postgres); no se guarda el estado anterior en ningún lado. | A1/A3; [memory.ts](../../packages/wires-core/src/store/memory.ts):37-43 | Alta |
| G3 | El enum de actor de auditoría difiere entre Zod (`RULE|AGENT|HUMAN|ROBOT|SYSTEM`) y SQL (minúsculas), lo que afecta la evidencia de "quién disparó". | [audit.ts](../../packages/core/src/schemas/audit.ts):4; [001_init.sql](../../packages/wires-core/migrations/001_init.sql):242; informe [20](20-double-execution-hacienda.md) H12 | Media |

### H. Estados faltantes para Hacienda y PAD

#### H1 · Mensaje Receptor (Hacienda)

Hay que separar tres ejes que hoy se llaman "estado":
1. **estado del comprobante en Hacienda** (R6: `aceptada|rechazada|no_encontrada|error`), que es una consulta de solo lectura;
2. **estado del Mensaje Receptor** (lo que la pyme respondió), que es una intención fiscal con efectos;
3. **plazo** (8 días hábiles), que es una dimensión temporal.

Faltan, como mínimo, para el MR: `NO_ENVIADO`, `ENCOLADO`, `DESPACHADO`, `INCIERTO`, `ACEPTADO`, `RECHAZADO`, `RECONCILIADO`, `CANCELADO` y `ERROR` terminal; con la acción enviada (`ACCEPT|PARTIAL|REJECT`) como atributo, no como estado, y con `ambiente` explícito. `OK` no alcanza para decidir si se puede reintentar, reconciliar o cerrar (informe 20, H3/H8/P1).

#### H2 · Power Automate (PAD)

Faltan `NO_LANZADO`, `LANZADO`, `ESPERANDO_CONFIRMACION`, `CANCELADO_POR_PERSONA`, `ESCRITO`, `YA_REGISTRADO` (idempotencia contra el libro), `ERROR_FLUJO` y `RESULTADO_INCIERTO` (corrió pero el archivo de resultado falta, es viejo o no coincide con el `content_hash`). Hoy `CANCELADO` existe, pero `OK` no prueba que la fila se escribió y `EN_CURSO` no distingue lanzado de confirmado (seguridad S5).

#### H3 · Proyección del documento

Con dos salidas independientes, un solo enum no puede representar el progreso parcial. Lo que falta es un modelo de dimensiones: por ejemplo `estado_proceso` (recepción/revisión/propuesta/aprobación), `estado_mr`, `estado_pad`, `estado_plazo`, y un estado general **derivado** que solo sea terminal cuando ambas salidas (o las que apliquen) lo sean. Un documento debe poder estar "MR aceptado, libro pendiente" sin perder ninguno de los dos hechos.

## Riesgos

| ID | Riesgo | Evidencia | Sev. |
| --- | --- | --- | --- |
| R-A | Dos enums incompatibles: el día que se implemente el store Postgres, escribir `EJECUTADO`/`ERROR` explota contra el `CHECK`, o la UI recibe estados que no sabe mostrar. | B1-B4 | Alta |
| R-B | Un escritor con estado viejo pisa una transición más nueva (sin versión ni `WHERE estado = ?`): el documento "retrocede" y se puede reproponer o reejecutar. | A1/A3 | Alta |
| R-C | Un documento aprobado sigue mostrándose `EN_REVISION`; el agente y la consola actúan sobre evidencia vieja. | A2; [api.ts](../../apps/wires-console/src/api.ts):34-80 | Alta |
| R-D | El estado único no distingue MR de PAD: tras un MR aceptado y un PAD cancelado, el documento no puede reflejar ambas cosas y el operador relanza PAD sobre una fila ya escrita (doble fila en el libro). | D3/D4/F6; informes [20](20-double-execution-hacienda.md) y [21](21-power-automate-double-launch.md) | Alta |
| R-E | `VENCIDO` como terminal bloquea el registro contable que el runbook ordena hacer; como no terminal, no expresa nada y el plazo se pierde igual porque nadie lo transiciona. | F4/F7 | Alta |
| R-F | Excepción de sistema tratada como negocio (no se reintenta) o de negocio reintentada tres veces (se insiste con una firma inválida). | F3 | Media |
| R-G | `DUPLICADO` no persistido: la factura repetida queda en la bandeja y se puede proponer, aprobar y responder dos veces; o la carrera de ingesta rompe por el índice único. | F2 | Alta |
| R-H | Una propuesta rechazada puede volver a aprobarse sin nueva versión: el rechazo no es terminal y no queda motivo del cambio. | C4 | Media |
| R-I | No hay auditoría de transiciones: no se puede demostrar el camino del documento ni quién lo movió. | G1/G2 | Alta |
| R-J | Sandbox y producción indistinguibles en el estado: un "aceptado" de sandbox se presenta como respuesta fiscal real. | D5; informe [25](25-sandbox-vs-production-boundary.md) | Alta |

## Propuestas

### P1 · Separar dimensiones en vez de un enum gigante

Mantener en `wires_documents` un estado de **proceso** chico (`RECIBIDO`, `EN_REVISION`, `EXCEPCION_NEGOCIO`, `EXCEPCION_SISTEMA`, `PROPUESTO`, `APROBADO`, `EN_SALIDA`, `CERRADO`, `ARCHIVADO`, `DUPLICADO`, `VENCIDO`) y dejar el detalle en las tablas de salida: `wires_fiscal_intents` para el MR (informe 20, P1) y `wires_pad_runs` (o `wires_executions` enriquecida) para PAD. El estado general del documento se **deriva** de las dimensiones; nunca se escribe "a mano" si contradice una de ellas.

### P2 · Una sola tabla canónica de transiciones

Definir en `@wires/core` (o `wires-core`) una tabla declarativa:

```text
from_estado | to_estado | actores permitidos | guarda | ¿terminal?
```

- Actores: `ROBOT` (ingesta), `AGENT` (propuesta), `HUMAN` (aprobar/rechazar/eximir), `SYSTEM` (outbox/reintentos), `PAD_BRIDGE` (lanzar/leer resultado), `WATCHER` (plazo), `ADMIN` (corrección manual, siempre con motivo).
- La misma tabla genera la validación TS y el `CHECK`/trigger de Postgres (o una tabla `wires_document_transitions_allowed` con trigger). Una sola fuente, sin deriva entre lenguajes.
- Reglas mínimas: `APROBADO` exige aprobación válida para el hash vigente; no se sale de `APROBADO` salvo con un intento fiscal encolado; una vez que el MR es `DESPACHADO` o terminal, no se vuelve a `PROPUESTO`/`APROBADO` para la misma `(clave, ambiente)`; PAD solo corre después de una decisión explícita sobre el MR (aceptado, o política documentada para rechazado/vencido); `VENCIDO` no bloquea PAD ni la fila del libro, pero sí bloquea un MR nuevo.

### P3 · Historial de transiciones + auditoría + concurrencia optimista

```sql
wires_document_transitions(
  id, document_id, from_estado, to_estado, actor_type, actor_id,
  motivo, audit_event_id, creado_en
)
```

- Append-only; `wires_documents.estado` queda como proyección cacheada con `version integer`.
- `UPDATE ... WHERE id = ? AND version = ? AND estado = ?`; si no afecta filas, conflicto (409), no reintento ciego.
- El cambio de estado y el evento de auditoría se escriben en la misma transacción; agregar eventos `DOCUMENT_STATE_CHANGED`, `PROPOSAL_SUPERSEDED`, `EXECUTION_STATE_CHANGED` y `STATE_REOPENED` al catálogo ([audit.ts](../../packages/core/src/schemas/audit.ts):7-19).
- Terminales explícitos; reabrir exige `ADMIN` + motivo + evento, nunca un `updateEstado` anónimo.

### P4 · Estado explícito de la propuesta

Agregar `estado` a `wires_proposals` (o una vista `wires_proposals_vigentes` con los mismos valores): `BORRADOR`, `PENDIENTE`, `APROBADA`, `RECHAZADA`, `SUPERADA`, `EJECUTADA`, `CANCELADA`. Reglas:

- `editProposal` marca `SUPERADA` la versión anterior en la misma transacción (hoy solo invalida sus aprobaciones y la deja aprobable en teoría).
- `RECHAZADA` y `SUPERADA` son terminales para esa fila; reabrir es crear otra versión, no cambiar la aprobación.
- `APROBADA` no es terminal: pasa a `EJECUTADA` o `CANCELADA` cuando las salidas terminan. Si se prefiere no duplicar, la vista derivada debe ser la única forma de leer "aprobada" (hoy conviven el campo del documento y el `gate.check` de la consola).

### P5 · Modelo de estados por salida

| Salida | Estados propuestos | Notas |
| --- | --- | --- |
| MR Hacienda | `NO_ENVIADO`, `ENCOLADO`, `DESPACHADO`, `INCIERTO`, `ACEPTADO`, `RECHAZADO`, `RECONCILIADO`, `CANCELADO`, `ERROR` | `ACEPTADO/RECHAZADO` con la acción enviada; `ambiente` obligatorio; `POST` solo tras el pestillo `despachado`; `INCIERTO` se sale por consulta, no por reenvío (informe 20, P3/P4) |
| PAD | `NO_LANZADO`, `LANZADO`, `ESPERANDO_CONFIRMACION`, `CANCELADO_POR_PERSONA`, `ESCRITO`, `YA_REGISTRADO`, `ERROR_FLUJO`, `RESULTADO_INCIERTO` | Antes de escribir, verificar el libro por `content_hash`; leer el resultado solo si coincide `propuestaId` + `runId` + hash |
| Plazo | `EN_PLAZO`, `POR_VENCER`, `VENCIDO` | Dimension temporal separada; el vigilante transiciona (`EN_PLAZO→POR_VENCER→VENCIDO`) y avisa, sin bloquear el registro |

### P6 · Mapeo de los enums actuales (sin estados muertos)

| Valor actual | Origen | Destino propuesto |
| --- | --- | --- |
| `RECIBIDO` | SQL + TS | `RECIBIDO` (proceso), solo como default real de inserción |
| `EN_REVISION` | SQL + TS | `EN_REVISION` |
| `PROPUESTO` | SQL | `PROPUESTO` (proceso) |
| `APROBADO` | SQL + TS | `APROBADO` (proceso; exige aprobación válida) |
| `EJECUTANDO` | SQL | `EN_SALIDA` (proceso) + estado por salida |
| `REGISTRADO` | SQL | `CERRADO` (solo si el libro se escribió; el MR va en su eje) |
| `RECHAZADO` | SQL | `CERRADO_RECHAZADO` (motivo obligatorio) |
| `ARCHIVADO` | SQL + TS | `ARCHIVADO` (distinguir "sin documento" de "receptor ajeno" con motivo) |
| `DUPLICADO` | SQL + TS | `DUPLICADO` persistido sobre el documento original (o respuesta sin fila nueva) |
| `EXCEPCION` | SQL + TS | `EXCEPCION_NEGOCIO` / `EXCEPCION_SISTEMA` |
| `VENCIDO` | SQL | `VENCIDO` (plazo), no terminal contable |
| `EJECUTADO` | TS | Eliminar: lo reemplazan `CERRADO` + estados por salida |
| `ERROR` | TS | Eliminar o `ERROR` terminal de proceso con causa tipada |

### P7 · Pruebas que cierran los huecos

1. **Matriz de transiciones:** para cada par `(from, to)` del catálogo, un test que afirme permitido/denegado; y una prueba de propiedad "ningún camino sale de un terminal".
2. **Paridad TS/SQL:** el conjunto de valores y transiciones del código es exactamente el del `CHECK`/trigger; un test compara ambos en CI.
3. **Concurrencia:** dos escritores con la misma `version`; exactamente uno gana y el otro recibe conflicto; el estado final es el de la transición más nueva.
4. **Auditoría:** cada transición aceptada deja un evento encadenado con `from`, `to` y actor; borrar el evento rompe la cadena.
5. **Duplicado y carrera:** dos ingestas concurrentes de la misma clave → una fila y un `DUPLICADO` auditado; el documento original no queda en la bandeja.
6. **Plazo:** `VENCIDO` permite PAD y registro, pero niega un MR nuevo; el aviso de por vencer no cambia el estado sin evento.
7. **Reapertura:** intentar `REGISTRADO→APROBADO` o `ARCHIVADO→EN_REVISION` sin `ADMIN`+motivo falla; con ellos, queda auditado.
8. **Proyección:** un MR aceptado y PAD cancelado deja el documento legible como "MR aceptado, libro pendiente" y no como `EN_REVISION`.

## Qué no verifiqué

- **No ejecuté nada:** ni tests, ni typecheck, ni Postgres. La tarea es de solo lectura y el análisis sale de leer código, esquema y documentación.
- **La semántica real de Hacienda:** códigos exactos de aceptación/rechazo/parcial del MR, si se puede rectificar una respuesta, si `getComprobante` refleja el MR o solo el comprobante, y el comportamiento ante duplicados. No tuve sandbox ni credenciales.
- **Power Automate y UiPath en vivo:** los estados de resultado de PAD salen de su README; el mapeo de estados de cola de Orchestrator (`Success`/Business/System exception) a los estados de wires solo lo leí en el README de `CuadraIngesta`.
- **El store Postgres:** no existe implementación; el comportamiento de transiciones concurrentes es una inferencia del esquema, no un hecho observado.
- **La implementación completa de la compuerta más allá del ciclo de propuesta:** carreras y hashes están en los informes 15 y 16; acá solo se citan.
- **Si algún consumidor externo lee `wires_documents.estado`:** busqué en `*.ts` del repo; no hay otros consumidores que la consola y las herramientas MCP.
