# 23 · Límite de 50 llamadas MCP al día del plan Community de UiPath

- **Fecha:** 2026-12-13
- **Alcance:** solo lectura sobre el repo `wires` (docs de diseño, RPA, migraciones y esquemas) más el spec original `spec-bot-rpa.md`.
- **Estado:** diseño. No hay implementación de `wires-agent`, `wires-mcp` ni del presupuesto de llamadas; este informe propone cómo debería ser.
- **Veredicto en una línea:** las 50 llamadas diarias son una **cuota dura por organización**, no un límite de throughput, y hoy el repo no tiene contador, presupuesto ni manejo del agotamiento; el reproceso de excepciones puede quedarse sin cuota sin que nadie se entere.

## Contexto

El plan Community de UiPath es gratis para individuos y pymes elegibles y trae una organización con **un tenant, un usuario licenciado, un robot desatendido, un pool mensual de créditos y hasta 50 llamadas MCP al día por organización**. La página oficial del plan lo dice así: *"MCP Server: up to 50 calls per day for the organization"* (UiPath, página del plan Community, consultada el 2026-12-13). El spec original registra el mismo dato y lo trata como uno de los dos límites que mandan en el diseño (`spec-bot-rpa.md`, líneas 22 y 26).

El repo ya tomó una decisión arquitectónica alrededor de ese límite:

- **La ingesta corre por disparador de horario en Orchestrator**, no por MCP (`docs/wires/adr/0006-uipath-ingesta-mcp-reproceso.md`; `rpa/uipath/CuadraIngesta/README.md`, líneas 11 y 113).
- **Por MCP de UiPath se publica un solo proceso, `WiresReprocesar`**, que recibe el id de un elemento de cola y vuelve a bajar el correo y a llamar a `POST /ingest`. El agente lo usa solo cuando una excepción de sistema ya se resolvió (ADR 0006; `docs/wires/runbook.md`, sección "Reprocesar un elemento de cola").
- **El agente vive en TypeScript** (`apps/wires-agent`), habla por MCP con `wires-mcp` y con el servidor MCP de UiPath, y no toca la base ni Hacienda directamente. Una de las razones de esa decisión es justamente no gastar créditos de UiPath y convivir con las 50 llamadas (`docs/wires/adr/0001-agente-en-typescript.md`).
- **La métrica que el spec pide medir** es "Llamadas MCP de UiPath por día" contra el límite de 50 (`spec-bot-rpa.md`, línea 324). Hoy esa métrica no está implementada.

Hay una deriva de nombres que importa para contar: el ADR y el runbook hablan de `WiresReprocesar` y de `rpa/uipath/WiresIngesta`, mientras el README del robot se titula `CuadraIngesta` y usa la cola `CuadraIngestaQueue`, y el spec original decía `CuadraReprocesar`. El nombre de la herramienta es la unidad de contabilidad; antes de instrumentar hay que unificarlo.

## Hallazgos

### 1. Qué es exactamente el límite (y qué no es)

- Es **una cuota diaria por organización**, no un rate limit por segundo ni un límite por robot, por tenant o por usuario. La organización Community tiene un solo tenant, así que en la práctica todo comparte el mismo presupuesto.
- Al agotarse, **no hay burst ni espera corta**: se corta hasta el próximo reset. Eso lo hace distinto de un 429 de Hacienda, que se reintenta con circuit breaker.
- **No consume la cuota MCP** el disparador de horario, ni la corrida del robot desatendido, ni la cola de Orchestrator, ni las llamadas a `POST /ingest`, ni las llamadas al `wires-mcp` local. Solo consume la cuota lo que se envía al servidor MCP de UiPath.
- La cuota MCP es **independiente del pool mensual de créditos**: los créditos son un saldo mensual para productos de UiPath; las 50 llamadas son un tope diario del servidor MCP. Un diseño puede gastar cero créditos y aun así agotar las 50 llamadas.
- El servidor MCP de UiPath expone flujos RPA, agentes, API workflows y actividades de Integration Service como herramientas (documentación de tipos de MCP Server, consultada hoy). En `wires` se publica un solo proceso, así que la superficie debería ser una sola herramienta; el resto de herramientas no deberían habilitarse.

### 2. Por qué la ingesta va por horario y no por MCP

Cinco razones, en orden de peso:

1. **Volumen.** La ingesta produce al menos una llamada por adjunto (un elemento de cola por adjunto, `CuadraIngesta/README.md`). Una pyme pequeña con 10 facturas diarias ya consumiría 10 llamadas; con PDFs, reintentos, varias corridas por hora y correos que llegan en ráfaga, 50 se agotan fácil. La cola no tiene ese tope: el robot procesa tantos elementos como haya.
2. **Criticidad y plazo legal.** Si la ingesta dependiera de la cuota MCP, una cuota agotada pararía la entrada de facturas. El plazo de 8 días hábiles para el Mensaje Receptor no espera: un documento que no entra es un crédito de IVA y un gasto deducible en riesgo. La ruta por horario no depende del agente ni de su cuota.
3. **Resiliencia.** El disparador y la cola son mecanismos de Orchestrator; el MCP es una capa para exponer herramientas a modelos. Invertir esa relación hace que un fallo del servidor MCP, del token o de la cuota tumbe el flujo normal.
4. **Idempotencia y observabilidad.** El elemento de cola ya es la unidad de trabajo con estado, reintentos (`MaxRetry = 3`) y trazabilidad. La ingesta por MCP tendría que reconstruir eso a mano.
5. **Costo y superficie.** El agente en TypeScript evita créditos de agentes de UiPath (ADR 0001), y la ingesta no necesita un modelo: es descarga, hash, encolado y HTTP. Meter un modelo en ese camino agrega latencia, costo y riesgo de seguridad sin beneficio.

### 3. Por qué MCP se usa solo para reprocesar excepciones

- El reproceso es **de bajo volumen, humano-iniciado y posterior a la causa**: solo aplica a excepciones de sistema ya resueltas (Gmail volvió, pasó el bloqueo de Hacienda, se reinició el servicio). Ese es un puñado de llamadas al día en operación normal.
- El agente tiene el contexto para decidir **si vale la pena reintentar o escalar**; el robot solo, no.
- No está en el camino crítico: si el MCP no está, la ingesta sigue y la excepción espera a una persona.
- Aun así necesita presupuesto, porque las excepciones **se concentran**: una caída de Gmail o un bloqueo de Hacienda puede dejar 30 elementos en excepción de sistema el mismo día, y cada intento de reproceso es una llamada. Con reintentos automáticos, un solo elemento puede consumir varias.

### 4. Cómo contar llamadas

Hoy no hay nada que cuente. La propuesta es contar en **un único punto de salida**, no en el prompt ni en el modelo:

- **Un solo cliente MCP de UiPath** en `apps/wires-agent`, con un wrapper obligatorio. Nadie más en el repo llama a ese servidor. Las llamadas a `wires-mcp` (local) se contabilizan aparte y no descuentan la cuota de UiPath.
- **Contar de forma conservadora toda petición que sale hacia el servidor MCP de UiPath**, desglosada por método (`initialize`, `tools/list`, `tools/call`, `ping`, otros). Si UiPath al final solo cuenta `tools/call`, se sobrecuenta (seguro); si cuenta todas, se acierta. Mientras no se conozca la semántica exacta, sobrecontar es la única opción segura.
- **Reservar antes de enviar y cerrar después de responder.** La fila se inserta como `RESERVADO` antes de la llamada; si el proceso muere, la reserva cuenta igual (conservador). Al responder se actualiza a `OK`, `ERROR`, `CUOTA_AGOTADA` o `TIMEOUT`.
- **Persistir en Postgres**, con clave de idempotencia por elemento de cola e intento, para que un reintento del agente no se convierta en dos llamadas ni en dos filas. Un esquema mínimo:

```text
wires_uipath_mcp_calls
  id                uuid pk
  tenant_id         uuid fk
  document_id       uuid null fk
  queue_item_id     text null
  caller            text   -- agent | eval | demo | manual
  request_kind      text   -- initialize | tools/list | tools/call | ping | other
  tool_name         text null   -- WiresReprocesar
  idempotency_key   text   -- <queue_item_id>:<intento>
  estado            text   -- RESERVADO | OK | ERROR | CUOTA_AGOTADA | TIMEOUT
  error_code        text
  contador_dia      date
  contador_despues  int
  iniciado_en       timestamptz
  terminado_en      timestamptz
  unique (idempotency_key, contador_dia)
```

- **Derivar el contador del día por consulta**, no de una variable en memoria: sobrevive reinicios y se puede auditar. Un índice por `(contador_dia)` da el usado; otro por `(caller, contador_dia)` atribuye el consumo.
- **Exponer la métrica** del spec como un gauge (`uipath_mcp_calls_today`) y un contador por resultado, en la consola y en el resumen diario de logs. Alertas en 30 (60 %), 40 (80 %) y 45 (90 %).
- **Reconciliar** el conteo local con la vista de uso de UiPath (pestaña *Runs* del servidor MCP o la página de uso del plan, si existe para el tipo UiPath) al menos una vez por semana. La retención de auditoría de Community es de ~30 días según la documentación del plan, así que la reconciliación no puede esperar más que eso. Si el conteo local va por debajo del de UiPath, subir el margen de reserva.
- **Límite conocido del conteo local:** si otro consumidor de la misma organización (Studio, experimentos con Agent Builder, otra máquina) llama al servidor MCP fuera de `wires`, el contador local no lo ve. Por eso se reserva un margen y se reconcilia; no por eso se deja de contar.

### 5. Qué hacer al agotarlas

- **Preflight obligatorio:** si `usado >= tope_duro`, no se envía nada. Se corta antes de la llamada, no después del error.
- **Distinguir el agotamiento de un fallo normal:** mapear la respuesta a un estado propio `MCP_QUOTA_EXHAUSTED` (excepción de sistema, no de negocio). Se registra, se avisa y se deja el elemento de cola en estado reintentable; **no se cierra como `Failed` definitivo** solo por falta de cuota.
- **Cero reintentos automáticos** ante cuota agotada. Un reintento a ciegas solo consume más y confunde el diagnóstico. Como máximo, **un** reintento programado después del reset, con jitter, y solo si el elemento sigue pendiente.
- **Fallback sin MCP:** una persona puede reprocesar desde Orchestrator (reintentar el elemento de cola o lanzar el proceso a mano) sin gastar la cuota MCP. Para documentos urgentes (2 días hábiles o menos) ese es el camino, no martillar el MCP.
- **Nunca** usar la ingesta por MCP como fallback: sería cambiar un problema de cuota por un problema de datos y de plazo.
- **Escalar y dejar evidencia:** evento de auditoría con el episodio, aviso en la consola y en el runbook, y si hay plazos cerca, aviso a la persona responsable.

### 6. Qué se degrada (y qué no)

| Capacidad | Con cuota | Al agotarse |
| --- | --- | --- |
| Ingesta por horario (robot desatendido + cola) | Normal | **Sin cambios** |
| Reglas R1–R8, propuestas, compuerta, Hacienda, Power Automate | Normal | **Sin cambios** |
| Reproceso de excepciones de sistema por el agente vía MCP de UiPath | Disponible | **Bloqueado** hasta el reset |
| Demo opcional: agente de UiPath usando `wires-mcp` self-hosted | Disponible | Se degrada si comparte la cuota (sin verificar) |
| Trabajo de la persona | Bandeja normal | Más trabajo manual; las excepciones esperan |
| Plazo de 8 días hábiles | Vigilado | **En riesgo solo** para documentos trabados en excepción de sistema cerca del vencimiento |

En resumen: se degrada la **recuperación asistida de excepciones de sistema** y, si se habilita, la demo. No se degrada el flujo normal de facturas, ni la compuerta, ni las salidas.

## Riesgos

| # | Riesgo | Impacto | Señal temprana |
| --- | --- | --- | --- |
| 1 | **Agotamiento silencioso**: no hay contador y se descubre al chocar con el tope | Alto | Errores de cuota intermitentes en días de pico |
| 2 | **Presupuesto compartido** con demos, evaluaciones y pruebas manuales en la misma organización | Alto | Consumo sin elemento de cola asociado |
| 3 | **Amplificación por reintentos**: el agente reintenta, lista herramientas o vuelve a llamar por el mismo elemento | Medio-alto | Varias filas por `queue_item_id` |
| 4 | **Semántica de reset desconocida** (día calendario, UTC, hora local, ventana móvil) | Medio | El contador local y el de UiPath no coinciden |
| 5 | **Pico de excepciones** tras una caída de Gmail o Hacienda: decenas de elementos el mismo día | Alto | Cola de excepciones de sistema > reserva |
| 6 | **Dependencia dura del MCP para recuperar**: sin cuota, la excepción espera a una persona | Medio | Elementos en excepción con `deadline_at` cerca |
| 7 | **Inyección de prompt** que induzca llamadas repetidas a `WiresReprocesar` (agotamiento como DoS) | Medio | Llamadas con ids que el agente no debía tocar |
| 8 | **Subconteo local** (otro consumidor de la organización, métodos no contados) | Medio | Reconciliación local < UiPath |
| 9 | **Cambio del plan o del límite**: el diseño no debe asumir 50 para siempre | Bajo-medio | Avisos de UiPath; medir y no hardcodear |
| 10 | **Deriva de nombres** (`CuadraIngesta`/`WiresIngesta`, `CuadraReprocesar`/`WiresReprocesar`) | Bajo | El contador no puede atribuir la herramienta |

El riesgo 1 y el 5 se combinan mal: el día que más excepciones hay es el día que más cuota se necesita, y sin contador no hay forma de saber cuánto queda.

## Propuestas

### P0 · Presupuesto único y persistente

1. **Wrapper obligatorio** del cliente MCP de UiPath, con topes configurables: blando 40, duro 45, reserva 10 para el reproceso de excepciones. Las demos y evaluaciones usan el remanente o se bloquean.
2. **Tabla `wires_uipath_mcp_calls`** (o equivalente) con reserva antes de enviar, cierre después de responder y clave de idempotencia `<queue_item_id>:<intento>` única por día.
3. **Fail closed:** si no se puede leer o escribir el contador, no se llama al MCP. Es preferible bloquear una recuperación (que tiene fallback humano) a quemar cuota a ciegas.
4. **Un solo reproceso MCP por elemento de cola y por día**, sin reintento automático. Si vuelve a fallar, escala a persona.
5. **Manejo explícito de `MCP_QUOTA_EXHAUSTED`**: preflight, evento, aviso, estado reintentable y **ningún** fallback a ingesta por MCP.

### P0 · Visibilidad

6. Implementar la métrica del spec ("Llamadas MCP de UiPath por día") como gauge + contador por resultado, con alertas en 30/40/45 y resumen diario.
7. Widget en la consola: usado, restante, reserva, consumo por `caller` y por herramienta, y últimos errores de cuota.
8. Página o vista de "cuota MCP" en el runbook, para que la persona no tenga que adivinar por qué un elemento no se reprocesó.

### P1 · Disciplina operativa

9. **Sección "Cuota MCP agotada" en `docs/wires/runbook.md`**: detener llamadas, revisar el contador, reprocesar manualmente en Orchestrator si hay urgencia, esperar el reset, un solo reintento, escalar.
10. **Reconciliación semanal** con la vista de uso de UiPath; registrar la diferencia y ajustar la reserva.
11. **Allowlist de herramientas**: publicar solo `WiresReprocesar`; cachear `tools/list`; no dejar que el modelo explore el servidor MCP de UiPath.
12. **Separar `caller`** (`agent`, `eval`, `demo`, `manual`) y bloquear demos/evaluaciones cuando el usado supere el tope blando.

### P2 · Si el volumen de excepciones lo justifica

13. Evaluar una variante **por lote** de `WiresReprocesar` (varios ids por llamada) para amortizar cuota. Costo: menos atribución por ítem y fallos parciales más difíciles; no es la opción por defecto.
14. Actualizar el ADR 0006 con la política de cuota y los invariantes, para que no quede solo en este informe.
15. Prueba con un servidor MCP falso que devuelva "cuota agotada": verificar que no hay reintento, que se inserta una sola fila, que el elemento queda reintentable y que se emite el evento.

### Invariantes que deberían quedar escritos

1. Ningún correo se ingesta por MCP.
2. Una llamada MCP por elemento de cola y por intento; máximo un intento automático.
3. Sin reintento automático si la respuesta es cuota agotada.
4. Toda llamada queda registrada antes de salir (reserva).
5. Las demos no usan la reserva de producción.
6. Si el contador no está disponible, no se llama.

## Qué no verifiqué

- **Qué cuenta exactamente como "llamada".** No verifiqué si cuentan `initialize`, `tools/list`, `tools/call`, `ping`, reconexiones SSE, llamadas fallidas o reintentos del transporte. La documentación consultada solo dice "hasta 50 llamadas por día para la organización".
- **Alcance de la cuota entre tipos de servidor.** No verifiqué si los servidores UiPath, Remote, Platform, Swagger, Command, Coded y Self-hosted comparten las mismas 50 llamadas o si cada uno tiene su propio tope.
- **Horario y semántica del reset.** No verifiqué zona horaria, si es día calendario o ventana móvil, ni si las llamadas no usadas se acumulan. Costa Rica es UTC-6, así que un reset en UTC caería a las 18:00 locales; es una suposición, no un dato.
- **Error y señal de agotamiento.** No verifiqué el código o mensaje exacto, ni si el servidor expone cuota restante por header o API.
- **Conteo del lado de UiPath.** No verifiqué si la pestaña *Runs* del servidor MCP o el audit log muestran llamadas contables para un servidor de tipo UiPath; la retención de auditoría de Community (~30 días) sí está en la documentación del plan.
- **Quién consume la cuota.** No verifiqué si las llamadas hechas por agentes de UiPath (Agent Builder) o por la demo self-hosted descuentan la misma cuota.
- **Timeouts y duración de un `tools/call` a un proceso RPA.** No verifiqué los límites de la variante UiPath (las variantes Command y Coded documentan 15 minutos de job y ~3,5 minutos por llamada; la de tipo UiPath puede comportarse distinto).
- **Conector de Gmail de Integration Service en Community.** Es adyacente al ADR 0006 y no lo verifiqué en este tenant (no hay tenant).
- **Prueba real del límite.** No hice ni pude hacer llamadas a un tenant UiPath; no hay tenant en este repo ni credenciales. No observé el error de cuota.
- **Código ejecutable.** No corrí pruebas ni nada del repo: no existe implementación de `wires-agent`, `wires-mcp` ni del presupuesto de llamadas (no hay carpeta `apps/`), así que no hay nada que medir todavía.
- **Otras fuentes en línea.** La búsqueda web no estaba disponible en esta sesión (falló con HTTP 402); solo pude consultar directamente la página del plan Community y las páginas de tipos y fundamento compartido de MCP Server de UiPath. Lo demás que digo sobre UiPath viene del spec o de la documentación ya citada en el repo, no de una verificación independiente.
- **Elegibilidad y términos legales del plan** (por ejemplo, el umbral de ingresos o la política de organizaciones inactivas): no los verifiqué; están en la página del plan y en el acuerdo de Community.
- **No toqué ningún otro archivo.** Este informe es el único artefacto escrito por esta tarea.
