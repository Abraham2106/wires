# 47 · MCP de UiPath: el proceso de reproceso (`CuadraReprocesar` / `WiresReprocesar`)

- **Fecha:** 2026-12-14
- **Repo:** `wires` (`C:\Users\solan\Documents\Personal\Hacks\wires`)
- **Alcance:** solo lectura. No se editó código ni configuración, no se instaló nada y no se tocó git; este informe es el único archivo escrito.
- **Estado:** diseño. El proceso de reproceso no existe como robot ni como herramienta MCP, y el contador de las 50 llamadas tampoco. Lo que existe son documentos, una columna de esquema y un evento de auditoría.

## Contexto

En el diseño de wires, UiPath se usa en dos planos que no hay que mezclar:

1. **Entrada (RPA desatendido).** Un disparador por horario de Orchestrator corre el robot de ingesta, que lee Gmail, crea un elemento de cola por adjunto y llama a `POST /ingest`.
2. **Recuperación de excepciones (MCP tipo UiPath).** Cuando una excepción **de sistema** ya se resolvió (Gmail volvió, pasó el bloqueo de Hacienda, se renovó el token), el agente local invoca por MCP un único proceso publicado: **`CuadraReprocesar`** en el spec original y **`WiresReprocesar`** en el ADR, el runbook y el glosario. Recibe el id del elemento de cola, vuelve a bajar el correo y llama a `POST /ingest` (`spec-bot-rpa.md`:232; [ADR 0006](../../docs/wires/adr/0006-uipath-ingesta-mcp-reproceso.md):11).

La razón de que el MCP solo se use para eso es la cuota: el plan Community de UiPath da **50 llamadas MCP al día por organización**, así que la ingesta diaria va por horario y no por MCP (`spec-bot-rpa.md`:22,26; [README del robot](../../rpa/uipath/CuadraIngesta/README.md):11,113; ADR 0006:15). El servidor MCP de UiPath y `wires-mcp` son servidores distintos y en direcciones opuestas: el de UiPath expone el proceso de reproceso hacia el agente de wires; `wires-mcp` es el servidor propio de wires que, opcionalmente, se registraría en Orchestrator para que un agente de UiPath consuma las herramientas de wires.

Hay tres nombres para las mismas piezas: el spec dice `CuadraReprocesar` y `CuadraIngesta`; el ADR y el runbook dicen `WiresReprocesar` y `WiresIngesta`; la carpeta del robot, la cola y la etiqueta siguen siendo `CuadraIngesta`, `CuadraIngestaQueue` y `Cuadra/Procesado`. "Cuadra" era el placeholder del producto. Para el contador de cuota el nombre importa: es la unidad de atribución de la herramienta.

## Hallazgos con evidencia

### H1 · El contrato documentado es una sola frase y no define salida, errores ni idempotencia

Lo único escrito del proceso: "publicás un solo proceso, `CuadraReprocesar` (entrada: id del elemento de cola; vuelve a bajar el correo y a llamar `/ingest`)" (`spec-bot-rpa.md`:232), repetido en el ADR 0006:11 ("`WiresReprocesar` (entrada: id del elemento de cola)") y en el procedimiento del runbook ([runbook.md](../../docs/wires/runbook.md):89-96).

Falta definir:

- **Salida.** El runbook mira el estado en Orchestrator ([runbook.md](../../docs/wires/runbook.md):93), pero el agente no ve los logs del robot. El informe [43](../wave-01/43-orchestrator-integration.md) H26 propone devolver un resultado estructurado (`estado`, `documentId`, `motivo`); no está en el contrato.
- **Identidad del elemento de cola.** La API de Orchestrator distingue `Id` numérico y `Key` GUID; `wires_documents.uipath_queue_item_id` es `text` y su índice no es único ([001_init.sql](../../packages/wires-core/migrations/001_init.sql):63,91-94). El informe 43 H10 recomienda `Id` decimal como texto; no está decidido.
- **Qué argumentos acepta.** El informe 43 H25 propone solo `in_QueueItemId`, con cola, folder y tenant tomados de assets, y validación de que el elemento pertenece a esa cola y está en estado reprocesable. El contrato actual no lo dice.
- **Idempotencia y timeout.** Una llamada MCP a un job de robot puede durar minutos. Para el tipo UiPath no hay timeout documentado; para Coded y Command la documentación dice 15 minutos de job y ~3,5 minutos por llamada (docs.uipath.com, *MCP Server types*, consultado el 2026-12-14). Si la llamada se corta y el robot sigue, un reintento puede disparar dos reprocesos (43 H26).
- **Versión.** La herramienta es el artefacto publicado: actualizar el proceso cambia el comportamiento de la misma herramienta sin cambiar su nombre (43 H24).

### H2 · El proceso no existe, y su destino tampoco

- `rpa/uipath/` contiene solo `CuadraIngesta/` con `project.json` y `README.md`; no hay `Main.xaml` ni paquete ni proceso `WiresReprocesar`/`CuadraReprocesar`. El propio README dice que `Main.xaml` se crea en Studio ([README.md](../../rpa/uipath/CuadraIngesta/README.md):78,85).
- `POST /ingest` **no existe como endpoint HTTP**: el servicio de ingesta es una función de librería (`IngestService`, [ingest.ts](../../packages/wires-core/src/ingest.ts):36-46) y el único servidor HTTP de `apps/` es el de la consola. Sin endpoint, el proceso de reproceso no puede completar su trabajo aunque se publique (43 H7).
- El contrato de `IngestRequest` es XML-only: `tenantId`, `xml`, `fuente`, `uipathQueueItemId`, `artifactRef` ([ingest.ts](../../packages/wires-core/src/ingest.ts):17-23). El README del robot habla de "XML o PDF" ([README.md](../../rpa/uipath/CuadraIngesta/README.md):13-14), así que el PDF no tiene camino por `/ingest`.

### H3 · Cuándo se usa: solo tras una excepción de sistema resuelta, nunca para ingesta ni para excepciones de negocio

- "El agente lo usa solo cuando una excepción de sistema se resolvió" (ADR 0006:11).
- El procedimiento del runbook: confirmar que la causa se resolvió; llamar `WiresReprocesar` desde el MCP de UiPath con el id del elemento; mirar el estado en Orchestrator; si vuelve como excepción de negocio, no reintentar y pasarla a una persona; si vuelve a fallar por sistema y se agotaron los intentos (máximo 3), detenerse y escalar; cuidar el límite de 50 ([runbook.md](../../docs/wires/runbook.md):91-96).
- No aplica a la ingesta normal (disparador por horario), ni a una excepción de negocio (una firma inválida no se arregla reintentando), ni a documentos nuevos.
- El informe [23](../wave-01/23-rate-limits-uipath.md) agrega el fallback sin MCP: una persona puede reintentar el elemento o lanzar el proceso desde Orchestrator sin gastar cuota. Eso **no** está en el runbook.

Hoy no hay código que decida esto: la toolbox del agente no tiene ninguna herramienta de reproceso ([toolbox.ts](../../apps/wires-agent/src/toolbox.ts):27-34; [runtime-toolbox.ts](../../apps/wires-agent/src/runtime-toolbox.ts):5-118).

### H4 · Reprocesar un documento ya persistido no hace nada útil, y gasta una llamada

`IngestService` deduplica por `(tenant_id, clave)`: si el documento ya existe, devuelve `DUPLICADO` con el `documentId` existente sin actualizarlo ([ingest.ts](../../packages/wires-core/src/ingest.ts):92-110). En cambio, cuando una regla falla por sistema, **no persiste** y responde error reintentable, justamente para que un reintento pueda re-evaluar la misma clave ([ingest.ts](../../packages/wires-core/src/ingest.ts):121-145).

Consecuencia: el reproceso sirve para el caso "la excepción de sistema ocurrió antes de guardar el documento". Si el documento ya quedó guardado (por ejemplo, un timeout después de guardar), el reproceso consume una de las 50 llamadas y solo obtiene `DUPLICADO`. El contrato no dice qué debe hacer el proceso en ese caso, ni si debe actualizar el documento existente.

### H5 · La cuota de 50 es por organización y día, y solo la consume el servidor MCP de UiPath

La página del plan Community lo dice literalmente: *"MCP Server: up to 50 calls per day for the organization"* (docs.uipath.com, *Community plan*, consultada el 2026-12-14). La misma página describe una organización con un tenant, un usuario licenciado y un robot desatendido, y una retención del audit log de ~30 días.

El diseño de wires asume que **no** descuentan la cuota: el disparador por horario, la corrida del robot, la cola de Orchestrator, las llamadas a `POST /ingest` ni las llamadas al `wires-mcp` local. Solo descuenta lo que se envía al servidor MCP de UiPath ([23](../wave-01/23-rate-limits-uipath.md) §1). Eso es razonamiento del informe previo a partir de la frase "MCP calls"; qué operaciones cuenta exactamente UiPath (`initialize`, `tools/list`, `tools/call`, `ping`, reintentos, llamadas fallidas) **no está verificado**.

### H6 · El contador no existe en wires; solo existe la definición de la métrica

- La métrica está definida en [metrics.md](../../evals/wires/metrics.md):185-199: `llamadas(d) = |{ invocaciones al servidor MCP de UiPath en el día d, zona CR (UTC−6) }|`, `uso(d) = llamadas(d) / 50 × 100`, con fuente "logs del servidor MCP de UiPath / auditoría de Orchestrator; control local cruzado en `wires_audit_events` (`payload_redactado.tool` con prefijo `uipath.`)".
- No hay tabla de contador: las únicas migraciones son [001_init.sql](../../packages/wires-core/migrations/001_init.sql) y [001_outbox.sql](../../packages/fiscal-outbox/migrations/001_outbox.sql). La tabla `wires_uipath_mcp_calls` solo existe como propuesta en [23](../wave-01/23-rate-limits-uipath.md):55-74.
- No hay cliente del MCP de UiPath en `apps/`: un grep de `uipath` en `apps/` solo encuentra un comentario en `demo.ts` ("No toca Hacienda, Gmail, UiPath ni Power Automate"). `wires-mcp` es el servidor propio, stdio, con 10 herramientas y ninguna de UiPath ([tools.ts](../../apps/wires-mcp/src/tools.ts):31-93; [server.ts](../../apps/wires-mcp/src/server.ts):55-58).
- No hay código que escriba `payload_redactado.tool` con prefijo `uipath.`.
- El modelo de amenaza ya lo registra: T11 (límite agotado) en [seguridad.md](../../docs/wires/seguridad.md):55, y la brecha S11: "No hay contador, alerta ni presupuesto de llamadas del agente; el límite de 50 se mide como métrica, no se controla" ([seguridad.md](../../docs/wires/seguridad.md):117).

### H7 · Al agotarse: no hay manejo implementado

- Lo que el diseño dice que pasa: el reproceso por MCP queda bloqueado hasta el reset; la ingesta por horario, las reglas, la compuerta, Hacienda y Power Automate no se degradan ([23](../wave-01/23-rate-limits-uipath.md) §6). Se propone: preflight antes de llamar, sin reintentos automáticos, como máximo un reintento programado después del reset, estado `MCP_QUOTA_EXHAUSTED` tratado como excepción de sistema, evento de auditoría y aviso, y fallback manual en Orchestrator ([23](../wave-01/23-rate-limits-uipath.md) §5).
- Lo que existe: nada de eso. No hay código `MCP_QUOTA_EXHAUSTED` en `packages/` (el informe [31](../wave-01/31-error-taxonomy.md):134-136 confirma que solo está propuesto en el informe 23); no hay contador; el runbook no tiene sección "cuota agotada" ([50](../wave-01/50-runbook-and-metrics.md):58); el runbook solo dice "cuidar el límite" ([runbook.md](../../docs/wires/runbook.md):96).
- El error o mensaje exacto que devuelve UiPath al agotarse, y la semántica del reset (día calendario, zona horaria, ventana móvil), no están verificados. Costa Rica es UTC−6: si el reset es en UTC, cae a las 18:00 locales.

### H8 · Qué existe hoy en wires

| Pieza | Estado | Evidencia |
| --- | --- | --- |
| Decisión "ingesta por horario, MCP solo reproceso" | Documentada | ADR 0006; glosario:113-117; README del robot:11 |
| Procedimiento "Reprocesar un elemento de cola" | Documentado | runbook:89-96 |
| Nombre del proceso | Solo documentado, y con deriva | `CuadraReprocesar` (spec:232) vs `WiresReprocesar` (ADR:11, runbook:92) |
| Proceso/robot de reproceso | No existe | `rpa/uipath/` solo tiene `CuadraIngesta` (`project.json`, README) |
| Endpoint HTTP `/ingest` | No existe | Solo la consola levanta HTTP; la ingesta es función de librería |
| Vínculo cola → documento | Parcial (columna + índice no único) | 001_init.sql:63,91-94; ingest.ts:21,180 |
| Evento de cierre de cola `QUEUE_CLOSED` | Solo catálogo y `CHECK`; nada lo escribe | audit.ts:18; 001_init.sql:240 |
| Cliente del MCP de UiPath en el agente | No existe | toolbox.ts:27-34; grep de `uipath` en `apps/` |
| Contador / presupuesto de 50 llamadas | No existe | métrica 3.8 (metrics.md:185-199); S11; sin tabla en migraciones |
| Manejo de cuota agotada | No existe | Sin `MCP_QUOTA_EXHAUSTED` en `packages/`; runbook sin sección |
| `wires-mcp` | Existe, pero es la dirección opuesta | 10 herramientas, transporte stdio (tools.ts:31-93; server.ts:55-58) |
| Prueba con un MCP falso que devuelva "cuota agotada" | No existe | Propuesta en [23](../wave-01/23-rate-limits-uipath.md):147 |

Resumen: hoy el reproceso por MCP de UiPath es **nombre y diseño**. El único resto en código es la columna `uipath_queue_item_id`, su índice, el campo `uipathQueueItemId` de `IngestRequest` y el valor `QUEUE_CLOSED` del catálogo de auditoría.

## Riesgos

| # | Riesgo | Impacto | Señal temprana |
| --- | --- | --- | --- |
| 1 | **Cuota agotada en silencio**: no hay contador ni preflight | Alto | Errores de cuota intermitentes en días de pico; nadie sabe cuánto queda |
| 2 | **Deriva de nombres** (`CuadraReprocesar`/`WiresReprocesar`, `CuadraIngesta`/`WiresIngesta`) | Medio | El contador no puede atribuir la herramienta ni la cola |
| 3 | **Contrato incompleto**: sin salida, errores ni idempotencia | Alto | El agente no sabe si el reproceso funcionó; reintenta a ciegas |
| 4 | **Doble reproceso por timeout o reintento** | Alto | Dos jobs para el mismo elemento; dos llamadas descontadas |
| 5 | **Reproceso de un documento ya persistido** | Medio | La llamada devuelve `DUPLICADO` y no cambia nada (H4) |
| 6 | **Amplificación por bucle o prompt injection**: el agente llama muchas veces al proceso | Medio-alto | Llamadas con ids que el agente no debía tocar; cuota agotada como DoS |
| 7 | **Cuota compartida** con demos, Studio, evaluaciones u otros consumidores de la organización | Medio | El contador local va por debajo del de UiPath |
| 8 | **Sin reconciliación** entre Orchestrator y `wires_documents` | Medio | Elemento `Successful` con documento `EXCEPCION`, o al revés |
| 9 | **Vínculo perdido en reintentos**: cada reintento es otro elemento (`AncestorId`, `RetryNumber`) | Medio | Documento guardado con el id del primer intento; el segundo queda huérfano |
| 10 | **Semántica del reset desconocida** (zona, día calendario o ventana móvil) | Medio | El contador local y el de UiPath no coinciden |
| 11 | **`/ingest` inexistente**: el proceso no puede completar su trabajo | Alto (bloquea) | Se publica la herramienta y falla siempre |
| 12 | **Un solo robot desatendido** para ingesta y reproceso | Medio | La llamada MCP espera a que termine la ingesta o se corta por timeout |

## Propuestas

### P0 · Antes de publicar el proceso

1. **Unificar nombres.** Un solo juego: recomiendo `WiresIngesta`, `WiresIngestaQueue`, `WiresReprocesar` (el producto es wires). Actualizar spec, ADR, runbook, README del robot y etiqueta del correo; el nombre de la herramienta es la unidad de contabilidad de la cuota.
2. **Escribir el contrato de la herramienta.**
   - Entrada: solo `in_QueueItemId` (el `Id` decimal como texto). Nada de `queueName`, `tenantId`, URL de `/ingest` ni credenciales desde el modelo.
   - Validación del lado del robot: el elemento pertenece a esa cola/folder y está en un estado que justifica el reproceso (excepción de sistema o `Retried`), no `New` ni una excepción de negocio.
   - Salida estructurada: `{ estado, documentId, motivo }` para que el agente no dependa de los logs.
   - Descripción estática de la herramienta: qué hace, qué no hace ("no ingesta correo nuevo") y que consume 1 de 50 llamadas. Versión del artefacto fijada y registrada.
3. **Contador persistente y fail-closed.** Wrapper único del cliente MCP de UiPath; tabla con reserva antes de enviar y cierre después de responder; clave de idempotencia `<queue_item_id>:<intento>`; topes blando/duro y reserva; un reproceso por elemento y día; sin reintento automático; `MCP_QUOTA_EXHAUSTED` como excepción de sistema (nunca cerrar el elemento como `Failed` definitivo por cuota). Es la propuesta de [23](../wave-01/23-rate-limits-uipath.md) §4-5.
4. **Sección "Cuota MCP agotada" en el runbook.** Detener llamadas, revisar el contador, reprocesar manualmente en Orchestrator si hay urgencia, esperar el reset, un solo reintento, escalar. Incluir el fallback humano que hoy solo está en el informe 23.
5. **Resolver `/ingest` antes que el robot.** Endpoint HTTP autenticado (el tenant sale del token del robot, no del cuerpo), idempotente en el duplicado (`200` con estado y `documentId`, no un error que parezca fracaso), con cuarentena y límites de tamaño. Sin eso, el proceso no tiene a quién llamar.
6. **Pruebas con un MCP falso.** Que devuelva éxito, timeout y "cuota agotada": verificar que hay una sola fila de contador, que no hay reintento automático, que el elemento queda reintentable y que se emite el evento de auditoría. Contrato: exactamente una herramienta publicada.

### P1 · Operación

7. **Reconciliación semanal** con la pestaña *Runs* del servidor MCP o la auditoría de Orchestrator; registrar la diferencia y ajustar la reserva. La retención de auditoría de Community (~30 días) acota cuánto se puede esperar.
8. **Separar consumidores** (`agent`, `eval`, `demo`, `manual`) y bloquear demos/evaluaciones cuando se supere el tope blando.
9. **Implementar la métrica 3.8 de verdad**: gauge `uipath_mcp_calls_today`, contador por resultado, alertas en 30/40/45, atribución por `queue_item_id` y widget en la consola.
10. **No registrar `wires-mcp` en Orchestrator** sin autenticación propia, tenant, RLS y transporte Streamable HTTP; si se hace la demo, que sea con un subconjunto de lectura y cuota separada.

### P2 · Si el volumen lo justifica

11. **Variante por lote** de `WiresReprocesar` (varios ids por llamada) para amortizar cuota, solo si el volumen de excepciones lo pide; cuesta atribución por ítem.
12. **Actualizar el ADR 0006** con la política de cuota y los invariantes, para que no queden solo en informes.

### Invariantes que deberían quedar escritos

1. Ningún correo se ingesta por MCP.
2. Una llamada MCP por elemento de cola y por intento; máximo un intento automático.
3. Sin reintento automático si la respuesta es cuota agotada.
4. Toda llamada queda registrada antes de salir (reserva).
5. Las demos no usan la reserva de producción.
6. Si el contador no está disponible, no se llama (fail closed).
7. El proceso solo recibe el id del elemento; cola, folder, tenant y credenciales salen de assets.

## Qué no verifiqué

- **Tenant real de UiPath:** no hay tenant ni credenciales en este repo; no hice ninguna llamada MCP, no publiqué el proceso y no observé el error de cuota agotada.
- **Qué cuenta exactamente como "llamada":** no verifiqué si cuentan `initialize`, `tools/list`, `tools/call`, `ping`, reconexiones, llamadas fallidas o reintentos. La página del plan solo dice "hasta 50 llamadas por día para la organización".
- **Semántica del reset:** zona horaria, día calendario o ventana móvil, y si las llamadas no usadas se acumulan.
- **Alcance entre tipos de servidor MCP:** no verifiqué si los servidores UiPath, Remote, Platform, Swagger, Command, Coded y Self-hosted comparten las mismas 50 llamadas.
- **Quién más consume la cuota:** no verifiqué si las llamadas de agentes de UiPath (Agent Builder) o de una demo con `wires-mcp` descontarán la misma cuota.
- **Timeout de un `tools/call` de tipo UiPath:** la página de tipos documenta 15 minutos de job y ~3,5 minutos por llamada para Coded y Command; para el tipo UiPath no encontré el límite.
- **Métodos y errores exactos del MCP de UiPath:** la autenticación bearer, los scopes `OR.Jobs`/`OR.Execution` y la ausencia de `mcp-session-id` como autenticación se citan del informe 43 a partir de la documentación de UiPath; no los re-verifiqué hoy en el tenant.
- **Conector de Gmail de Integration Service en Community:** no verificado (no hay tenant).
- **Código ejecutable:** no corrí la suite de pruebas. Los hechos de código citados salen de leer los archivos; no hay implementación del reproceso que probar.
- **Documentación en línea:** la búsqueda web no estaba disponible en esta sesión (HTTP 402). Solo pude consultar directamente la página del plan Community y la de tipos de MCP Server de docs.uipath.com; lo demás que digo sobre UiPath viene del spec, del repo o de informes previos, no de una verificación independiente.
- **Git:** no ejecuté ningún comando de git (por indicación de la tarea); no sé si hay cambios locales ajenos a este informe.
