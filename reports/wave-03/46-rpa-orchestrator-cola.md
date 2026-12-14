# 46 · RPA/Orchestrator: dueño del elemento de cola, cierre, estados e idempotencia

- **Fecha:** 2026-12-14
- **Alcance:** solo lectura sobre `wires`; el único archivo escrito es este informe. Insumos: `spec-bot-rpa.md`; `rpa/uipath/CuadraIngesta/{README.md,project.json}`; `rpa/power-automate/RegistrarCompra/README.md`; `apps/wires-pad-bridge/src/{launch,url}.ts`; `packages/wires-core/{migrations/001_init.sql,src/{ingest,ports,offline-runtime,store/memory}.ts}`; `packages/core/src/schemas/audit.ts`; `packages/approval-gate/src/gate.ts`; `packages/fiscal-outbox/src/{outbox,types}.ts`; `apps/wires-console/src/{server,api}.ts`; `apps/wires-mcp/src/tools.ts`; `docs/wires/{proceso,runbook,glosario,seguridad}.md`; ADR 0002/0004/0005/0006; informes 37 y 43 de `reports/wave-01/` y 44 de `reports/wave-03/`. La documentación de UiPath (estados de elemento, `Set Transaction Status`, excepción de negocio vs aplicación, colas y transacciones) se consultó en línea el 2026-12-14.
- **Estado:** diseño. No hay robot, tenant, cola creada, cliente de Orchestrator ni servidor HTTP `/ingest`; nada de esto se ejecutó contra UiPath.
- **Veredicto en una línea:** el elemento de cola es la **unidad de trabajo de la ingesta**: lo crea el robot y lo debe cerrar el robot con el resultado de `/ingest`; el ciclo aprobación → Hacienda → PAD pertenece a `wires_documents`/`wires_executions`. Cerrarlo después de PAD lo deja `In Progress` durante días (Orchestrator lo pasa a `Abandoned` a las ~24 h), ocupa el único robot y hace que un reintento de la cola reejecute la ingesta, no PAD. Hoy la documentación afirma ambos cierres y ningún código cierra la cola.

## Respuesta corta

No hay un dueño único en el repo: hay tres declarados y ningún implementado.

| Responsabilidad | Dueño declarado | Evidencia | ¿Implementado? |
| --- | --- | --- | --- |
| Crear el elemento (uno por adjunto) | Robot `CuadraIngesta` (dispatcher) | `spec-bot-rpa.md:15,78`; `CuadraIngesta/README.md:13,21` | No: no hay `Main.xaml` |
| Tomar el elemento y llamar `POST /ingest` | Robot `CuadraIngesta` (performer) | `CuadraIngesta/README.md:41-49` | No: no hay endpoint HTTP `/ingest` |
| **Cerrar el elemento con el resultado de `/ingest`** | Robot | `CuadraIngesta/README.md:46-49` | No |
| **Cerrar el elemento tras aprobación/PAD** | Puente / persona | `runbook.md:98-112`; `RegistrarCompra/README.md:82`; ADR 0005:11,17 | No: el puente no tiene cliente de Orchestrator |
| Reprocesar el elemento por MCP | `WiresReprocesar` | ADR 0006:11; `runbook.md:89-96` | No existe el proceso |
| Mapear elemento ↔ documento | wires (columna) | `001_init.sql:63,91-94` | Parcial: no único y solo en el camino exitoso |
| Auditar el cierre | Evento `QUEUE_CLOSED` | `audit.ts:18`; `001_init.sql:240` | No: sin emisor |

La recomendación es que el elemento de la cola de ingesta se cierre con `/ingest`. El cierre tras PAD solo es coherente si se crea **otra** cola para la salida, con otro proceso, otro SLA y otro dueño; nunca el mismo elemento que creó la ingesta.

## Contexto

La cola de Orchestrator es la unidad de trabajo del robot desatendido: el disparador por horario corre `CuadraIngesta`, el robot lee Gmail, baja los adjuntos y encola un elemento por adjunto con su plazo y una referencia (`CuadraIngesta/README.md:11-23`). El elemento es lo que da estado, reintentos y trazabilidad sin gastar la cuota MCP de UiPath (ADR 0006). Lo que hoy existe en código es mucho menos: la columna `wires_documents.uipath_queue_item_id` y su índice parcial (`001_init.sql:63,91-94`), el campo homónimo en `IngestRequest`/`DocumentRecord` (`ingest.ts:17-23`; `ports.ts:88`) y el evento `QUEUE_CLOSED` en el catálogo de auditoría (`audit.ts:7-19`; `001_init.sql:229-241`). No hay definición de cola, export de Orchestrator, cliente de su API, ni robot.

La pregunta que este informe responde es de propiedad: la ingesta crea el elemento y ¿quién lo cierra, tras la aprobación o tras PAD? La respuesta corta es que ninguna de las dos: se cierra al terminar la ingesta, y las salidas posteriores a la aprobación se siguen en `wires_executions`.

## Hallazgos

### H1 · Dos ciclos de vida incompatibles para el mismo elemento

El spec asigna el cierre al resultado de `/ingest` en el flujo de entrada: "Si `/ingest` falla por red o por un 5xx, el elemento queda como excepción de sistema y Orchestrator lo reintenta (máximo 3). Si responde que hay una regla rota, el elemento se cierra como excepción de negocio" (`spec-bot-rpa.md:244`). El mismo spec, en la salida, dice: "El puente lee el resultado, guarda el id de la corrida y le avisa a Orchestrator que cierre el elemento de cola como exitoso" (`spec-bot-rpa.md:267`), y el diagrama cierra al final (`spec-bot-rpa.md:78,98`).

El repo repite las dos versiones:

- **Cierra en `/ingest`:** `CuadraIngesta/README.md:46-49` (`2xx → Set Transaction Status: Success`; `4xx` de regla → `Business Exception`; `429/5xx` → `System Exception`).
- **Cierra al final:** `docs/wires/proceso.md:38`; `runbook.md:104-112`; ADR 0005:11,17; `RegistrarCompra/README.md:82` ("El puente lee este archivo y cierra el elemento de cola como exitoso **solo** si es `OK`").

No pueden ser verdaderas a la vez para el mismo elemento. La deriva ya está anotada en `reports/wave-01/37-uipath-queue-design.md` §2 y en `reports/wave-03/44-rpa-uipath-estado.md` H6, pero ninguna de las dos resuelve quién es el dueño.

### H2 · El cierre "tras PAD" no tiene ejecutor en el código

`wires-pad-bridge` arma la URL, la abre y lee el archivo de resultado; no habla con Orchestrator. `launchPad` valida autorización y plataforma y ejecuta `cmd /c start` (`apps/wires-pad-bridge/src/launch.ts:24-44`); `readPadResult` parsea el JSON (`launch.ts:58-74`); `assertPadResultMatches` correlaciona propuesta y hash (`launch.ts:80-94`). Ahí termina.

Una búsqueda de `Orchestrator`, `QueueItem`, `SetTransactionStatus` o `wires_executions` en todo el TypeScript de `apps/` y `packages/` no devuelve ningún cliente, ninguna llamada ni ninguna escritura: `QUEUE_CLOSED` aparece solo en el enum de `packages/core/src/schemas/audit.ts:18`. El SQL lo admite (`001_init.sql:240`) pero no hay productor. El procedimiento del runbook es prosa y el propio runbook se declara "Estado: diseño" (`runbook.md:8`).

Conclusión: si el elemento se mantuviera abierto hasta PAD, hoy quedaría abierto para siempre, o lo cerraría una persona a mano en Orchestrator, sin registro en wires.

### H3 · Sostener el elemento abierto hasta PAD rompe la semántica de la cola

La documentación de UiPath consultada hoy dice:

- `In Progress`: el elemento está siendo procesado. Si permanece así "for a long period of time (approx. 24 hours) without being processed", pasa a **Abandoned**.
- `Retried`: "the item failed with an application exception and was retried"; el auto-retry se configura en la cola y un `New` puede ser "added after an attempt and failure of a previous queue item with auto-retry enabled".
- Los estados de revisión (`In Review`, `Verified`, `Retried`) solo aplican a elementos **abandoned o failed** con excepción de negocio o aplicación.
- Los estados finales están consolidados: ya no se puede cambiar el payload de una transacción final ni reejecutarla moviéndola fuera de `Failed`/`Successful`/`Abandoned`/`Deleted`.

Entre `/ingest` y PAD hay una aprobación humana: días, fines de semana y hasta el plazo legal de 8 días hábiles. Un elemento desatendido no puede quedar `In Progress` durante ese tiempo: a las ~24 h es `Abandoned`, y con un solo robot unattended el elemento retenido compite con la siguiente corrida (no se puede volver a tomar mientras está `In Progress`). Además, `MaxRetry = 3` (`CuadraIngesta/README.md:21`) reintenta la **transacción del robot**, que en este diseño es la ingesta: un fallo de PAD no es una excepción de sistema de la ingesta, y "reintentar la cola" significa volver a bajar el correo y llamar otra vez a `/ingest`, no relanzar PAD. El diálogo de Power Automate es atendido y puede quedar esperando a una persona (`RegistrarCompra/README.md:14,19`): eso no es un SLA de cola desatendida.

La documentación de UiPath también muestra que un reintento de cola se materializa como otro elemento (`New` agregado tras el fallo del anterior), no como el mismo elemento reabierto. Un documento que apunte a un solo `uipath_queue_item_id` no puede seguir la cadena de reintentos.

### H4 · Cuatro vocabularios de estado y ningún mapeo canónico

| Fuente | Estados |
| --- | --- |
| Orchestrator (docs UiPath) | `New`, `In Progress`, `Failed`, `Successful`, `Abandoned`, `Retried`, `Deleted` (+ revisión `None`/`In Review`/`Verified`/`Retried`) |
| `wires_documents.estado` (CHECK SQL) | `RECIBIDO`, `EN_REVISION`, `PROPUESTO`, `APROBADO`, `EJECUTANDO`, `REGISTRADO`, `RECHAZADO`, `ARCHIVADO`, `DUPLICADO`, `EXCEPCION`, `VENCIDO` (`001_init.sql:66-79`) |
| `DocumentEstado` en TypeScript | `RECIBIDO`, `EN_REVISION`, `EXCEPCION`, `DUPLICADO`, `ARCHIVADO`, `APROBADO`, `EJECUTADO`, `ERROR` (`ports.ts:65-73`) |
| `wires_executions.estado` | `PENDIENTE`, `EN_CURSO`, `OK`, `ERROR`, `CANCELADO`, con `intento` 1..3 y `terminado_en` obligatorio en los terminales (`001_init.sql:181-215`) |

Los vocabularios ni siquiera son compatibles entre sí: `IngestResult` puede devolver `ERROR` (`ingest.ts:136-144`), que no existe en el CHECK SQL; `ports.ts` no tiene `REGISTRADO`, `RECHAZADO` ni `VENCIDO`; `wires_executions` no tiene `RECHAZADO`. `updateEstado` solo está implementado en el store en memoria (`store/memory.ts:37-43`) y **nunca se llama** desde ningún servicio (búsqueda en todo el repo): el documento queda congelado en el estado que le puso la ingesta y `APROBADO`/`EJECUTANDO`/`REGISTRADO` son inalcanzables. Todo tablero que muestre esos estados miente.

Orchestrator, además, no tiene "excepción de negocio" como estado: es un `Failed` con `ProcessingExceptionType = BusinessException` o `ApplicationException` al llamar `Set Transaction Status` (docs de la actividad: `ErrorType` `Application` reintenta según la cola, `Business` no).

### H5 · `wires_documents` no puede ser el dueño del vínculo con la cola

- La única barrera real de "documento único" es el índice único `(tenant_id, clave)` (`001_init.sql:84-85`).
- `uipath_queue_item_id` tiene un índice **parcial no único** (`001_init.sql:91-94`): nada impide que el mismo elemento quede asociado a dos documentos.
- Solo se escribe en el camino exitoso (`ingest.ts:180`): el duplicado (`ingest.ts:92-111`), el XML inválido (`ingest.ts:57-79`) y la excepción de sistema (`ingest.ts:121-145`) devuelven sin persistir el vínculo. Un reintento que termina en duplicado no deja rastro del elemento nuevo.
- Un correo con XML y PDF de la misma factura produce **dos elementos** (`CuadraIngesta/README.md:13,21`) y **un documento**: una columna escalar no puede representar esa relación muchos-a-uno.
- El runtime de demo ni siquiera pasa el id: `ingestAndPropose` llama `ingestService.ingest({ tenantId, xml, fuente })` (`offline-runtime.ts:160-164`).
- No hay unicidad por `(tenant_id, xml_sha256)`: el mismo archivo reenviado con otra clave se procesa dos veces (`reports/wave-01/28-postgres-schema-review.md`).

### H6 · La idempotencia de `/ingest` está incompleta

`IngestService` hace `findByClave` y después `saveDocument` (`ingest.ts:92,188`): es un check-then-act sin capturar la violación `23505`. En Postgres, dos ingestas concurrentes de la misma clave dejan una excepción sin mapear (la brecha S10 de `seguridad.md:116`), no un `DUPLICADO`. Tampoco hay recibo por `elemento:intento`: si un 5xx ocurre después de guardar, el reintento entra por duplicado, escribe otro evento `EXCEPTION_RAISED` R4 (`ingest.ts:95-102`) y el robot no distingue "ya estaba" de "colisión de clave". El evento de auditoría de error de sistema no incluye el id del elemento ni el hash (`ingest.ts:123-135`), así que cada reintento agrega un evento huérfano indistinguible.

### H7 · Qué evita cerrar dos veces hoy: controles adyacentes, ninguno del cierre

| Control | Evidencia | Qué cubre | Qué no cubre |
| --- | --- | --- | --- |
| Orchestrator consolida estados finales | Docs UiPath | Un segundo cierre sobre un elemento final es rechazado o no-op | No lo registra wires; no evita el cierre **perdido** (elemento abierto sin revisor); el código de error exacto no está documentado |
| Compuerta atada al hash | `gate.ts:190-235`; `001_init.sql:171-173` | Que no se ejecute contenido distinto al aprobado; a lo sumo una aprobación válida por propuesta | Es por propuesta, no por documento: dos versiones pueden quedar aprobadas (informe 22; carrera en `reports/wave-02/01-review-approval-gate.md:115`) |
| Ejecuciones con un solo vivo | `001_init.sql:213-215` | Dos ejecuciones vivas del mismo `(approval, paso)` | Nadie escribe `wires_executions`; no hay unicidad por documento ni por elemento de cola |
| Correlación del resultado PAD | `launch.ts:80-94` | Que un resultado de otra propuesta se lea como OK | El mismo archivo OK se puede leer dos veces; no hay `run_id` único ni firma (S5, `seguridad.md:111`) |
| Outbox fiscal con `dedupeKey` | `outbox.ts:44-52` | Doble Mensaje Receptor para la misma clave |
| Doble lanzamiento de PAD |

No existe un registro de intención de cierre, una clave de idempotencia de cierre ni un contrato del payload de `QUEUE_CLOSED`: **nada en wires impide cerrar dos veces**; solo Orchestrator, en forma opaca y no auditada. Y al revés: si PAD terminó OK y el cierre falla, no hay reintento del cierre; el elemento queda abierto y el siguiente intento puede reprocesar.

### H8 · La propiedad del cierre está repartida entre robot, puente y persona, sin contrato

- El robot cierra (`CuadraIngesta/README.md:46-49`).
- El puente cierra (`RegistrarCompra/README.md:82`; ADR 0005:11,17).
- La persona cierra (`runbook.md:98-106`: "Solo con resultado OK, cerrar el elemento de cola como exitoso").
- El glosario dice que "lo cierra como exitoso o como excepción" sin decir quién (`glosario.md:29-33`).

No hay comando, interfaz ni actor registrado, y el evento `QUEUE_CLOSED` no se emite. Si mañana se implementa el cierre en el puente, además tendría que correr en la máquina Windows de la pyme, con un usuario presente, y llamar a la API de Orchestrator con permisos de `Transactions.Edit` (docs de `Set Transaction Status`): un tercer sistema en el camino crítico.

### H9 · El diseño de reproceso por MCP confirma que el elemento pertenece a la ingesta

`WiresReprocesar` recibe el id del elemento de cola y "vuelve a bajar el correo y llama a `POST /ingest`" (ADR 0006:11; `runbook.md:89-96`). El comentario del índice lo dice igual: "El robot busca por el elemento de cola de UiPath cuando reprocesa" (`001_init.sql:91`).

Si el elemento estuviera abierto esperando PAD, reprocesarlo reejecutaría la ingesta de una factura ya aprobada o registrada. El id del elemento es la llave de las excepciones **de ingesta**, no de la salida. (Además `WiresReprocesar` no existe: informe 44.)

### H10 · El plazo de la cola y el plazo legal son dos relojes que se confunden si el elemento vive hasta PAD

El README pone `deadlineAt` en el elemento (`CuadraIngesta/README.md:21-23`) y `wires_documents.deadline_at` es el plazo legal (`001_init.sql:64-65`). UiPath procesa primero los elementos con `Deadline` y las predicciones de SLA fuerzan prioridad `High`; además el repo tiene dos fórmulas de plazo (`deadline.ts` suma 8 días hábiles a la emisión; `proceso.md:54` habla de 8 días hábiles del mes siguiente, informe 37 §7). Si el elemento se cierra en `/ingest`, su `Deadline` es solo prioridad operativa de la bandeja de ingesta y no se mezcla con el legal; si se mantiene hasta PAD, los dos plazos compiten y ninguno es autoritativo.

## Riesgos

| # | Riesgo | Impacto | Señal temprana |
| --- | --- | --- | --- |
| 1 | Elemento retenido días esperando aprobación/PAD | Alto: `Abandoned`, único robot bloqueado, factura sin procesar hasta vencer | Elementos `In Progress` con edad > 1 h; `Abandoned` sin revisor |
| 2 | Cierre tras PAD sin ejecutor | Alto: elementos abiertos para siempre o cerrados a mano sin auditoría | Cola `Successful` ≠ `QUEUE_CLOSED` en auditoría |
| 3 | Reintento de cola reejecuta la ingesta después de PAD | Alto: propuestas y eventos duplicados sobre una factura ya registrada | Varios `PROPOSAL_CREATED` por documento |
| 4 | `/ingest` no idempotente (carrera `23505`, 5xx después de guardar) | Alto: duplicado falso o dos documentos | `23505` sin mapear; `EXCEPTION_RAISED` R4 repetidos |
| 5 | Vínculo elemento ↔ documento único, no único y solo en éxito | Medio: no se puede reconciliar ni rastrear al correo | Documentos sin elemento; elementos sin documento |
| 6 | Dos aprobaciones válidas del mismo documento (por propuesta, con carrera) | Alto: dos ejecuciones del mismo contenido | Dos aprobaciones `valida` para propuestas del mismo documento |
| 7 | Resultado PAD viejo leído dos veces o de otra corrida | Alto: doble fila en el libro o cierre incorrecto | Dos `PAD_RESULT` con el mismo `runId`; fila sin ejecución |
| 8 | Vocabularios de estado divergentes | Medio: tableros y métricas mienten; estados inalcanzables | Estado TypeScript fuera del CHECK SQL; métricas en 0 falso |
| 9 | Doble capa de reintentos (cola × REFramework) | Medio: un adjunto se procesa muchas más de 3 veces | Llamadas a `/ingest` por adjunto > MaxRetry |

## Propuestas

### P0 · Contrato de propiedad

1. **El elemento de la cola de ingesta se cierra con `/ingest` y nunca espera a una persona.** El robot lo crea, lo procesa y lo cierra con `Set Transaction Status` según el resultado. La cola es una tubería de ingesta, no el expediente del documento.
2. **El ciclo posterior a la aprobación vive en `wires_executions`** (`hacienda`, `pad`), con sus estados, intentos y `terminado_en`; `wires_documents.estado` refleja el estado del expediente. Ninguna salida necesita un elemento de cola de UiPath para existir.
3. **Si se quiere una cola para la salida PAD, que sea otra cola**, con otro proceso (por ejemplo `WiresPADQueue`), otro SLA corto, otro dueño (el puente) y su propio cierre. Nunca el elemento que creó la ingesta, nunca uno por adjunto de correo, y nunca uno que espere días a una persona.

Invariantes a escribir en el README/ADR:

1. La cola es at-least-once; el documento es at-most-once por `(tenant_id, clave)`.
2. Un elemento de ingesta no espera aprobación humana: se cierra con `/ingest`.
3. Un fallo de PAD no reintenta la ingesta; un fallo de `/ingest` no autoriza la salida.
4. El cierre de cola se deriva de un estado de wires (`wires_executions`), nunca del archivo de resultado solo.
5. Un elemento se cierra una vez: clave idempotente `queue_item_id:acción` y verificación previa del estado.
6. Todo elemento cerrado tiene documento o motivo; todo documento tiene elemento(s) o motivo.
7. Una aprobación válida es necesaria para toda salida, pero no es motivo de cierre de la cola de ingesta.

### P0 · Mapeo `/ingest` → cierre de cola

El contrato HTTP de `/ingest` no existe (informe 44 H7); este mapeo se define sobre el resultado de dominio y hay que traducirlo cuando se implemente el endpoint:

| Resultado de `/ingest` | Estado documento | Cierre de cola | ¿Retry? |
| --- | --- | --- | --- |
| Aceptado, R1-R8 OK | `EN_REVISION` | `Successful` | No |
| R1/R2/R5/R6/R7/R8 (negocio) | `EXCEPCION` | `Failed` + `Business` | No |
| R3 receptor ajeno | `ARCHIVADO` | `Failed` + `Business` (persona confirma) | No |
| R4 duplicado, mismo `xml_sha256` | `DUPLICADO` | `Successful` con output `DUPLICADO` | No |
| R4 duplicado, hash distinto | `DUPLICADO`/`EXCEPCION` | `Failed` + `Business` | No |
| XML inválido / XXE | `ARCHIVADO` | `Failed` + `Business` | No |
| 429/5xx/timeout/red | sin cambio | `Failed` + `Application` | Sí, MaxRetry |
| 401/403/token | sin cambio | `Failed` + `Business` con `REQUIERE_INTERVENCION` | No (reintentar quema intentos) |
| PDF sin XML | `EN_REVISION` (extracción) | `Failed` + `Business` "revisión humana" | No |

El robot no decide el tipo: lo traduce de la respuesta de wires (`reintentable` ya existe en `IngestResult`, `ingest.ts:33,143`).

### P0 · Cierre idempotente (lo que falta para no cerrar dos veces)

Puerto `OrchestratorQueuePort` mínimo (`getItem`, `setTransactionStatus`, `addItem`, `retryItem`) con implementación HTTP y un fake para tests, más un outbox de cierre:

```text
wires_queue_closures
  id               uuid primary key
  queue_item_id    text not null
  accion           text not null check (accion in ('CERRAR_EXITOSO','CERRAR_NEGOCIO','CERRAR_SISTEMA'))
  idempotency_key  text not null unique          -- <queue_item_id>:<accion>
  estado           text not null                 -- PENDIENTE | ENVIADO | CONFIRMADO | CONFLICTO | INCIERTO
  document_id      uuid null references wires_documents (id)
  execution_id     uuid null references wires_executions (id)
  intento          integer not null default 1
  respuesta        jsonb
  creado_en        timestamptz not null default now()
  actualizado_en   timestamptz not null default now()
```

Reglas: antes de llamar a la API se lee el elemento; si ya está final, se marca `CONFIRMADO` o `CONFLICTO` sin llamar. La primera escritura de la intención es la que manda: un segundo proceso con la misma clave reusa la fila, no crea otra. `QUEUE_CLOSED` se emite una vez por cierre confirmado, con payload definido: `{ queueItemId, accion, estadoCola, retryNumber, motivo, documentId, executionId, closureId }`, actor `ROBOT`, redactado.

### P1 · Vínculo y reconciliación

- Tabla de mapeo `wires_queue_items` (`queue_item_id` PK, `reference`, `attempt`, `retry_number`, `ancestor_id`, `document_id`, `estado_cola`, `excepcion`, `cerrado_en`) en vez de (o además de) la columna escalar; `wires_documents.uipath_queue_item_id` queda como "primer elemento" o se deprecia. Persistir el id en **todos** los resultados, no solo en el éxito. Añadir `gmail_message_id` y nombre de adjunto al documento o al payload de `DOCUMENT_RECEIVED`.
- Recibos de ingesta por `queue_item_id:attempt` (informe 37 P0-6) para que un reintento devuelva la misma respuesta sin reejecutar reglas ni duplicar auditoría; capturar `23505` y devolver el documento existente comparando `xml_sha256`.
- Un solo mapeo canónico de estados documentado (SQL → TypeScript → Orchestrator) y hacer que las transiciones llamen `updateEstado`; alinear `ports.ts` con el CHECK de `001_init.sql`.
- Emitir desde los componentes reales `QUEUE_CLOSED`, `PAD_LAUNCHED`, `PAD_RESULT`, `HACIENDA_RESPONSE`, `APPROVAL_*`; la métrica "filas escritas sin aprobación válida" (`evals/wires/metrics.md:140`) depende de esos eventos.
- Reconciliador diario Orchestrator ↔ Postgres: elementos abiertos > 1 h, elementos sin documento, documentos sin elemento, cierres `CONFLICTO`/`INCIERTO`.
- Una sola capa de reintentos activa: si la cola reintenta, REFramework no debe reintentar la misma transacción (o al revés); backoff para 429 de Hacienda.

## Qué no verifiqué

- No hay tenant de UiPath ni credenciales: no probé `Set Transaction Status`, el paso a `Abandoned` a las 24 h, el auto-retry, `MaxRetry` exacto ni la retención de la cola. Lo citado es de la documentación en línea, no de una ejecución.
- No verifiqué el **código de error** con que Orchestrator rechaza un segundo cierre de un elemento final; los docs dicen que los estados finales se consolidan, pero no documentan el error.
- No existe `Main.xaml` ni robot: no pude ver qué id de elemento usa, si reusa el elemento en un reintento o crea otro, ni qué escribe en `Output`.
- No corrí Postgres ni la migración `001_init.sql`; la carrera `23505` de `saveDocument` y el índice único `(tenant_id, clave)` no se reprodujeron.
- No corrí Power Automate Desktop ni el puente en Windows; el contrato del archivo de resultado y la correlación son revisión de código y de tests (`apps/wires-pad-bridge/tests/launch.test.ts`).
- No corrí la suite (`pnpm test`); la revisión de la compuerta y su carrera de aprobaciones se apoya en `reports/wave-02/01-review-approval-gate.md` y en la lectura de `gate.ts`.
- No verifiqué en Orchestrator si un elemento `In Progress` retenido impide que una segunda corrida del mismo proceso lo tome (lo asumo por la semántica de `Get Transaction Item`).
- No verifiqué la cuota MCP de 50 llamadas ni el comportamiento del conector de Gmail en Community; no hay tenant.
- No toqué git ni ningún otro archivo: este informe es el único artefacto escrito.
