# 36 · CuadraIngesta: REFramework, argumentos, Config.xlsx, cola y cierre de elementos

- **Fecha:** 2026-12-13
- **Alcance:** solo lectura sobre `rpa/uipath/CuadraIngesta/README.md` (115 líneas) y `rpa/uipath/CuadraIngesta/project.json` (33 líneas), contrastado con `spec-bot-rpa.md`, `docs/wires/adr/0006-uipath-ingesta-mcp-reproceso.md`, `docs/wires/runbook.md`, `docs/wires/proceso.md` y el código de `packages/wires-core` y `apps/wires-console`. Sin UiPath Studio, sin tenant de Orchestrator y sin restaurar paquetes.
- **Estado:** diseño. En la carpeta solo hay `README.md` y `project.json`: no hay `Main.xaml`, `Framework/`, `Data/Config.xlsx`, `Tests/` ni endpoint HTTP `POST /ingest` en wires.
- **Veredicto en una línea:** el README explica bien la intención y la separación negocio/sistema, pero hoy no es un proyecto REFramework que un dev pueda abrir y correr: falta el esqueleto que genera Studio, faltan dependencias clave (Excel y WebAPI), la política de reintentos está duplicada en dos capas, el rol de dispatcher y el de performer están mezclados en el mismo bucle de cola, y el robot llama a un `POST /ingest` que todavía no existe.

## Contexto

`CuadraIngesta` es el robot desatendido de entrada de Cuadra/wires: lee Gmail, baja los adjuntos XML/PDF, crea un elemento de cola por adjunto con su plazo y llama a `POST /ingest` para que wires corra las reglas R1 a R8 y persista el documento (`spec-bot-rpa.md`, líneas 140, 238-245; `docs/wires/adr/0006-uipath-ingesta-mcp-reproceso.md`). La ingesta corre por disparador de horario justamente para no gastar las 50 llamadas diarias del MCP de UiPath (ver informe 23 de esta ola).

REFramework (Robotic Enterprise Framework) es la plantilla estándar de UiPath para procesos transaccionales. Su columna vertebral es una máquina de estados en `Main.xaml` con cuatro estados:

1. **Init** (`InitAllSettings.xaml`, `InitAllApplications.xaml`): lee `Config.xlsx`, carga assets y credenciales, abre aplicaciones y, en la primera corrida, puede inicializar la cola.
2. **Get Transaction Data** (`GetTransactionData.xaml`): obtiene la siguiente transacción (normalmente un `QueueItem`) o decide que no hay más (`io_TransactionItem = Nothing`) y pasa a End.
3. **Process** (`Process.xaml`): procesa una transacción; si falla, `RetryCurrentTransaction.xaml` incrementa `io_RetryNumber` o `SetTransactionStatus.xaml` marca el elemento como `BusinessException`/`Failed`.
4. **End** (`EndProcess.xaml`, `CloseAllApplications.xaml`, `KillAllProcesses.xaml`): cierra aplicaciones, escribe el resumen y termina.

"Que un dev lo abra en Studio y corra" exige, como mínimo: `project.json` válido, `Main.xaml` presente (es el `main` declarado), el resto de XAML del framework, `Data/Config.xlsx` con las hojas estándar, dependencias restaurables desde el feed del tenant y una cola/asset/argumentos que existan en Orchestrator. Hoy no se cumple ninguno de esos puntos de punta a punta.

## Hallazgos

### 1. El README no mapea el flujo a los cuatro estados de REFramework

El "Flujo paso a paso" es una lista lineal (1 a 6), no una descripción de estados y transiciones. No aparecen `InitAllSettings`, `InitAllApplications`, `GetTransactionData`, `Process`, `SetTransactionStatus`, `RetryCurrentTransaction`, `EndProcess`, `CloseAllApplications` ni `KillAllProcesses`, ni el `FirstRun` de la plantilla, ni el objeto `TransactionItem` (¿un `QueueItem`?), ni `TransactionNumber`, ni `RetryNumber`/`io_RetryNumber`, ni `ShouldStop` (la señal de Orchestrator para terminar ordenadamente).

Sin ese mapeo no se puede revisar si el diseño es realmente REFramework o si es un robot secuencial que usa una cola como almacenamiento. Hoy el README no permite distinguir entre las dos cosas.

### 2. Dispatcher y performer mezclados en el mismo bucle de cola

Los pasos 2 y 3 del README (leer Gmail y **agregar** elementos a la cola) ocurren antes del paso 4 (**procesar** la transacción). En REFramework, `GetTransactionData` solo debe obtener el siguiente elemento; poblar la cola es trabajo de un **dispatcher**, un proceso separado (o una etapa separada), no del performer transaccional.

Mezclarlos tiene consecuencias concretas:

- El "buffer durable" deja de serlo: la cantidad de correos entrantes queda acoplada a la duración del procesamiento.
- Si el job muere a mitad de camino, los elementos ya encolados quedan `New` (bien), pero el correo no está marcado como procesado; la siguiente corrida vuelve a leerlo y encola otra vez, salvo que la cola tenga referencia única o se consulte duplicados.
- El disparador horario puede solaparse con una corrida larga (depende de la configuración de trigger y de los slots del robot; con 1 robot desatendido en Community los jobs se serializan, pero no lo verifiqué). Dos corridas del mismo bucle sobre la misma cola son una fuente clásica de duplicados y de carreras al marcar el correo.

**Propuesta de forma:** `CuadraIngestaDispatcher` (Gmail → cola, sin `/ingest`) y `CuadraIngestaPerformer` (cola → `/ingest` → cierre). Si se insiste en un solo proceso, documentar por qué y poner la creación de elementos en `Init` (solo `FirstRun`) con un límite explícito, no en `GetTransactionData`.

### 3. Argumentos: la tabla del README no está reflejada en el proyecto

El README declara 11 argumentos (`in_OrchestratorQueueName`, `in_OrchestratorQueueFolder`, `in_ConfigFile`, `in_ConfigSheetName`, `in_GmailLabel`, `in_ProcessedLabel`, `in_IngestBaseUrl`, `in_TenantId`, `in_DeadlineBusinessDays`, y tres `out_*`), mientras que `project.json` tiene `entryPoints[0].input: []` y `output: []`.

- La plantilla estándar de REFramework gira alrededor de `in_ConfigFile` e `in_ConfigSheetName`; el nombre de la cola y demás valores suelen vivir en `Config.xlsx`/assets. Tener el nombre de la cola como argumento **y** como posible clave de Config **y** como asset crea tres fuentes de verdad sin orden de precedencia documentado.
- `in_TenantId` se declara como argumento pero el README dice que "se puede leer de un asset". Falta decidir: argumento, Config o asset.
- No hay argumento ni nombre de asset para el **token** de `/ingest`, aunque el README lo menciona como secreto de Orchestrator. Sin nombre y tipo (credential/text) no se puede configurar.
- `in_DeadlineBusinessDays` (Int32, default 8) es un parámetro legal disfrazado de configurable. Además el cálculo del README es desde `recibidoEn`, mientras `packages/wires-core/src/deadline.ts` calcula `deadlineFor(fechaEmision)` = fecha de emisión + 8 días hábiles, y el spec habla de "los primeros 8 días hábiles del mes siguiente". Son tres definiciones distintas (ver hallazgo 10).
- Los `out_*` no son habituales en REFramework, que normalmente escribe resultados en la cola y en el log. Si se mantienen, `project.json` debería declararlos.

### 4. Config.xlsx: no existe y no está especificada

El README dice que `Data/Config.xlsx` lo genera la plantilla, pero no enumera las claves necesarias. Un REFramework no arranca sin esa hoja: `InitAllSettings` falla si no encuentra el archivo o la clave que busca (`Config("OrchestratorQueueName")`, `Config("MaxRetryNumber")`, `Config("LogLevel")`, etc.).

Falta como mínimo:

- **Settings:** nombre y carpeta de la cola, `MaxRetryNumber`, nivel de log, timeout HTTP, etiquetas de Gmail, URL base de `/ingest`, días hábiles.
- **Constants:** valores no sensibles fijos (por ejemplo, `Cuadra/Procesado`, tamaños máximos de adjunto).
- **Assets:** solo los **nombres** de los assets de Orchestrator (token de `/ingest`, tenant, URL si va como asset, conexión de Gmail). Nunca valores.

También falta decidir si `Config.xlsx` se versiona. Si no se versiona, el repo no se puede correr; si se versiona, es un binario Excel que se revisa mal en PR. Alternativa: versionarlo con claves vacías/no sensibles y documentar cada clave en el README, con un test que falle si falta una.

### 5. Cola de Orchestrator: faltan ajustes y contratos

El README fija `CuadraIngestaQueue` y `MaxRetry = 3`, un elemento por adjunto, y la referencia `<gmailMessageId>/<nombreDelAdjunto>` o la clave. No menciona:

- **Unique Reference.** Sin esa opción (o una consulta previa de duplicados), releer el mismo correo encola dos veces el mismo adjunto. Es la defensa principal contra el solapamiento de corridas.
- **Límite de longitud de la referencia.** La referencia de Orchestrator tiene un tope corto (de memoria, 128 caracteres; no lo verifiqué para este tenant). `gmailMessageId` + nombre de adjunto puede excederlo con nombres largos; la clave de 50 dígitos entra justa.
- **DueDate / Priority nativos.** El README guarda `deadlineAt` como contenido específico, pero el elemento de cola ya tiene campos `DueDate` y `Priority` que Orchestrator usa para SLA y orden. Duplicar el plazo en el contenido sin setear `DueDate` pierde las alertas nativas.
- **Tamaño del contenido.** Hay topes por elemento/campo; los campos propuestos son chicos, pero el archivo del adjunto no debe ir nunca en la cola.
- **Dónde vive el archivo entre intentos.** Se descarga a una carpeta temporal local. Si el reintento corre en otro job (o después de un reinicio), el temporal ya no está: `Process` debe poder **volver a bajar** el adjunto desde `gmailMessageId` + nombre. El README no lo dice.
- **Quién crea la cola.** No hay script, asset ni paso de aprovisionamiento en el repo; un dev tiene que crearla a mano en Orchestrator.
- **Salida del elemento.** Qué se guarda como `Output` al cerrar (documentId, estado, reglas, hash) para que la consola/auditoría pueda enlazar cola y documento.
- **Cola de reproceso.** `WiresReprocesar` (ADR 0006, runbook) no está en este proyecto ni en otra carpeta de `rpa/`.

### 6. Reintentos: hay dos capas que se multiplican

El README dice "MaxRetry = 3" en la cola y "Orchestrator reintenta hasta 3 veces", pero REFramework además tiene su propio `MaxRetryNumber` en `Config.xlsx` y su `RetryCurrentTransaction`. Si ambas capas valen 3, un elemento puede intentarse hasta 3 reintentos internos dentro del job y luego 3 reintentos más de cola en jobs siguientes: hasta 16 intentos totales (1 inicial + 3 internos, repetido 4 veces), no 4. Eso multiplica llamadas a `/ingest`, consultas a Hacienda y ruido de auditoría.

Falta una política única y escrita:

- O reintentos internos de REFramework en 0-1 y la cola maneja 2-3, o al revés, pero no las dos en 3.
- Un `429` no debe reintentarse inmediatamente: REFramework no trae backoff por defecto. O se agrega espera, o se deja que wires maneje el 429 de Hacienda con su circuit breaker y el robot solo trata un 429 del propio `/ingest`.
- Token/credencial vencida no se arregla reintentando: fallar rápido con mensaje claro y sin consumir los 3 intentos.
- `TimeoutMS` del HTTP debe cubrir el peor caso de `/ingest`, que puede incluir red a Hacienda (R6/R7) con circuit breaker.

### 7. Cierre de elementos: el estado final no está bien asignado y el correo no es transaccional

El README asigna:

- `2xx` → `Success` y marca el correo como leído.
- `4xx` de regla o `409` duplicado → `Business Exception`, sin reintento.
- `429`/`5xx`/timeout → `System Exception`, reintento.

Problemas:

- **`409` duplicado como excepción de negocio es discutible.** Un duplicado no es un error a corregir: el documento ya está ingerido. En Orchestrator, `BusinessException` cuenta como fallo y ensucia la bandeja. Mejor cerrar `Successful` con `Output { estado: "DUPLICADO" }` (o un estado propio en wires), y reservar `BusinessException` para reglas rotas de verdad.
- **Carrera correo/cola.** Marcar como leído después de un `Success` no es atómico con el cierre del elemento. Si el `Set Transaction Status` funciona y falla el marcado de Gmail, el elemento queda exitoso y el correo sin leer → se reprocesa la próxima corrida. Si se marca antes de `/ingest` y este falla, se pierde el correo. Hay que elegir un orden e idempotencia explícitos.
- **Un correo con varios adjuntos.** Hay un elemento por adjunto, independientes. ¿Cuándo se marca el correo como procesado? ¿Después del primero? ¿Después del último? El README no lo define y no hay un paso que agregue el estado de varios elementos de la misma referencia de correo. Opción simple: marcar como leído al **encolar** (la cola pasa a ser la fuente de verdad) y reprocesar por id de cola, que es justo lo que permite `WiresReprocesar`. Opción alternativa: estado por mensaje en una tabla de wires. Pero "no marcar hasta que todos terminen" exige agregación que hoy no existe.
- **Correos sin adjunto factura.** El spec tiene la rama "archivar: no es factura". El README no dice qué pasa con un correo no leído sin XML/PDF: si no se marca, se relee en cada corrida para siempre.
- **PDF.** El README cierra como Business Exception un "PDF sin XML con extracción de baja confianza", pero la extracción es del agente, no del robot. El robot no puede evaluar esa confianza. O encola el PDF para el agente, o lo manda a `/ingest` (que hoy no acepta PDF), o lo archiva; hay que decidirlo.

### 8. project.json: punto de partida incompleto y con dependencias faltantes

Lo que está bien: `name`, `projectId`, `main`, `projectVersion`, `schemaVersion: 4.0`, `targetFramework: Windows`, `expressionLanguage: VisualBasic`, `isAttended: false`, `requiresUserInteraction: false` son coherentes con un robot desatendido de escritorio. `"projectProfile": "Developement"` está mal escrito, pero es el valor literal que escribe Studio (no lo "corrijas": Studio lo reescribe así).

Lo que falta o no cierra:

- **`Main.xaml` no existe.** `main: "Main.xaml"` apunta a un archivo ausente: Studio no puede abrir el proyecto como proceso normal.
- **Falta `UiPath.Excel.Activities`.** `InitAllSettings` lee `Config.xlsx` con actividades de Excel; sin ese paquete el framework no compila.
- **Falta `UiPath.WebAPI.Activities`.** No hay forma de hacer `POST /ingest` solo con `System.Activities` y `GSuite.Activities` (o se usa `Invoke Code` con `HttpClient`, que también hay que documentar).
- **Falta `UiPath.Cryptography.Activities` (o un `Invoke Code` documentado)** para el SHA-256 del adjunto.
- **Falta `UiPath.Testing.Activities`** si se quieren Test Cases de Studio, como pide el spec.
- **`UiPath.Mail.Activities`/`UiPath.UIAutomation.Activities`:** la plantilla REFramework las suele incluir; para este robot Gmail por GSuite puede no hacer falta Mail, y no hay UI que automatizar, pero conviene justificar su ausencia en vez de que aparezcan al abrir el template.
- **Versiones:** `[2.6.0]` y `[24.10.0]` son versiones exactas. No verifiqué que existan en el feed del tenant ni que sean compatibles con el Studio que se instale; `studioVersion: 24.10.0.0` es viejo para diciembre de 2026 y un Studio nuevo va a ofrecer migrar el proyecto (y reescribir `project.json`).
- **Faltan campos que Studio normalmente escribe:** `webServices`, `entitiesStores`, `isTemplate`, `templateProjectData`, `publishData`, y opciones detalladas de `runtimeOptions`/`designOptions` (por ejemplo `excludedLoggedData`, `executionType`, `mustRestoreAllDependencies`). Studio los normaliza al abrir; el README ya lo reconoce, pero conviene no tratar este JSON como "el proyecto".
- **`runtimeOptions` contradictorio:** `isPausable: true` con `supportsPersistence: false`. Si se quiere pausa/reanudación real (REFramework lo suele traer), falta persistencia; si no, `isPausable` debería ser `false`. A verificar en la versión de Studio.
- **`entryPoints`:** declara `Main.xaml` con `input`/`output` vacíos. Puede ser normal en un proceso, pero no refleja los argumentos del README y no se puede validar sin Studio.

### 9. El contrato `POST /ingest` no existe todavía en wires

El README del robot asume un endpoint HTTP con token. En el código leído:

- `packages/wires-core/src/ingest.ts` expone `IngestService.ingest({ tenantId, xml, fuente, uipathQueueItemId?, artifactRef? })`, **en proceso**. Recibe el XML como string; no hay ruta para PDF.
- `apps/wires-console/src/server.ts` solo enruta `GET /api/documents`, `GET /api/audit`, `POST /api/proposals/:id/decision`, `POST /api/proposals/:id/edit` y la página `/`. No hay `/ingest`.
- El ADR 0006 y el runbook hablan de `POST /ingest`, pero es una decisión de diseño, no una implementación.

Además falta definir: autenticación del robot (token, header, rotación), cómo viaja el tenant, si el cuerpo es JSON con XML en texto o multipart con archivo, el mapeo HTTP de `IngestResult` (`ARCHIVADO`, `DUPLICADO`, reglas rotas, `motivo`), el límite de tamaño, el timeout y qué status se devuelve para regla rota (`200` con estado vs `422` con `R1..R8`). El README del robot inventa un contrato plausible (`2xx`, `4xx`, `409`, `429`, `5xx`) que wires todavía no implementó ni acordó.

### 10. El plazo tiene tres definiciones distintas

- `README.md` del robot: `recibidoEn` + N días hábiles (N default 8), calculado con "la lógica de wires".
- `packages/wires-core/src/deadline.ts`: `deadlineFor(fechaEmision)` = fecha de emisión + 8 días hábiles, con feriados de Costa Rica.
- `spec-bot-rpa.md`: "dentro de los primeros 8 días hábiles del mes siguiente" (Resolución DGT-R-063-2018).

No son equivalentes: una factura recibida tarde puede tener plazo distinto según si se cuenta desde recepción, desde emisión o desde el mes siguiente. Además, el robot corre en .NET/UiPath y no puede "usar la lógica de wires" (TypeScript) sin un endpoint que la exponga, sin portar el código o sin duplicar la tabla de feriados (que el README explícitamente quiere evitar). Hoy no existe ese endpoint.

Mientras no se unifique, el riesgo no es cosmético: un `deadlineAt` optimista hace que la bandeja subestime la urgencia y se pierda el crédito de IVA.

### 11. Deriva de nombres con el resto del repo

El README se titula `CuadraIngesta` y usa `CuadraIngestaQueue`/`Cuadra/Procesado`, mientras el ADR 0006 y el runbook hablan de `WiresIngesta`, `WiresReprocesar` y `Wires/…`. El informe 23 ya lo señala para el conteo MCP; acá además rompe la trazabilidad entre cola, proceso, asset y etiqueta de Gmail. Hay que unificar antes de crear la cola en Orchestrator.

## Riesgos

| # | Riesgo | Impacto | Señal temprana |
| --- | --- | --- | --- |
| 1 | El repo no contiene un proyecto abrible: falta `Main.xaml` y el framework | Alto | Studio no abre `Main.xaml`; M2 no se puede cumplir |
| 2 | `POST /ingest` inexistente o con contrato distinto al que asume el robot | Alto | El robot compila pero no tiene a quién llamar |
| 3 | Doble capa de reintentos (REFramework × Orchestrator) | Alto | Varias llamadas a `/ingest` por el mismo adjunto |
| 4 | Dispatcher y performer mezclados + disparador horario | Alto | Elementos duplicados o correo reprocesado |
| 5 | Correo marcado leído no atómico con el cierre del elemento | Alto | Facturas perdidas o procesadas dos veces |
| 6 | Plazo calculado desde recepción en vez de emisión/mes siguiente | Alto (legal) | `deadlineAt` del robot ≠ `deadline_at` de wires |
| 7 | Sin Unique Reference en la cola | Medio-alto | Misma referencia dos veces en la cola |
| 8 | `409` duplicado como `BusinessException` | Medio | Bandeja de excepciones con casos ya resueltos |
| 9 | Faltan dependencias (Excel, WebAPI, Crypto, Testing) | Medio | Studio pide resolver actividades al abrir |
| 10 | Config.xlsx inexistente o con claves sin documentar | Medio | `InitAllSettings` falla o usa defaults silenciosos |
| 11 | Archivo temporal perdido entre reintentos | Medio | Reintento no puede reenviar el adjunto |
| 12 | PDFs y correos sin adjunto sin ruta definida | Medio | Correos releídos para siempre, PDFs trabados |
| 13 | Secretos filtrados por Config.xlsx, args o logs | Alto (seguridad) | Token visible en log/Excel versionado |
| 14 | `project.json` escrito a mano deriva de Studio y de las versiones del tenant | Bajo-medio | Studio reescribe el archivo al abrir |
| 15 | Deriva de nombres Cuadra/Wires | Bajo | Cola/asset/etiqueta no coinciden con el runbook |

Los riesgos 3, 4 y 5 se combinan: un fallo de red en el momento de marcar el correo puede generar un duplicado que después se cierra como "excepción de negocio", justo en la ruta que debería ser idempotente.

## Propuestas

### P0 · Hacerlo abrible y ejecutable

1. **Commitear un proyecto REFramework real generado por Studio** (`Main.xaml`, `Framework/*.xaml`, `Data/Config.xlsx`, `Tests/`), no solo `project.json`. Si la regla del repo es no escribir XAML a mano, la única forma de cumplirla y tener un proyecto abrible es generarlo en Studio una vez y versionarlo. Si se decide no versionarlo, el README debe decir explícitamente que es un esqueleto de referencia y agregar un procedimiento de bootstrap (crear desde la galería de plantillas de Studio, renombrar, copiar `project.json`), y dejar de presentarlo como proyecto.
2. **Completar dependencias** con las versiones que existan en el feed del tenant: `UiPath.Excel.Activities`, `UiPath.WebAPI.Activities` (o `Invoke Code` documentado), `UiPath.Cryptography.Activities` (o hash por código), `UiPath.Testing.Activities`. Reconciliar `entryPoints` con la tabla de argumentos.
3. **Construir `POST /ingest` en wires antes de M2**, con contrato escrito: autenticación, tenant, cuerpo, mapeo de estados, códigos HTTP, tamaño máximo, timeout y pruebas. Si el robot solo puede mandar XML en M2, sacar la ruta PDF del README del robot o mandarla a otra herramienta.
4. **Unificar el plazo en una sola fuente.** Recomendado: que el robot mande `recibidoEn`/`fechaEmision` y reciba `deadlineAt` de wires (o consulte un endpoint de plazo), en vez de recalcular horas hábiles en VB.NET. Si no hay endpoint, portar `deadline.ts` con feriados y un test que compare ambos lados con los mismos casos.
5. **Definir la política de reintentos por escrito**: una sola capa activa (por ejemplo, cola con 2-3 y REFramework con 0-1), backoff para `429`, sin retry para credenciales vencidas, `TimeoutMS` mayor al peor caso de `/ingest`.
6. **Configurar la cola con Unique Reference**, referencia corta (clave de 50 dígitos cuando exista), `DueDate` = plazo y prioridad para los que vencen. Guardar en `Output` el `documentId`/estado para trazabilidad.
7. **Cerrar el ciclo del correo de forma idempotente**: decidir si se marca leído al encolar o al terminar todos los adjuntos; definir qué pasa con correos sin adjunto útil; y tratar `DUPLICADO` como resultado exitoso, no como excepción de negocio.

### P1 · Diseño de REFramework explícito

8. **Separar dispatcher y performer** (`CuadraIngestaDispatcher` y `CuadraIngestaPerformer`) o justificar por escrito el proceso único, con la creación de cola en `Init` y no en `GetTransactionData`.
9. **Documentar el mapeo estado por estado**: qué hace `Init` (Config, assets, conexión Gmail, cola), qué devuelve `GetTransactionData` (QueueItem), qué hace `Process` (`/ingest` + re-descarga si hace falta), qué hace `RetryCurrentTransaction` y qué hace `End` (limpiar temporales, cerrar conexiones, resumen, `out_*`).
10. **Definir las claves de `Config.xlsx` y los assets** en una tabla del README, con precedencia única (argumento > Config > asset, o al revés) y sin secretos en el Excel. Incluir nombre y tipo del asset del token de `/ingest`.
11. **Eliminar la ambigüedad del PDF**: el robot no evalúa confianza de extracción; o encola el PDF para el agente, o lo archiva, o `/ingest` acepta PDF.

### P2 · Operación y pruebas

12. **Checklist de Orchestrator en el repo**: cola, assets, trigger, robot, carpeta, entorno y cómo se publica el paquete.
13. **Test Cases de Studio** con un buzón de prueba y un `/ingest` falso (200, regla rota, 409, 429, timeout), más una prueba de que un `BusinessException` no se reintenta y una de que un `SystemException` sí hasta el tope.
14. **Actualizar el runbook** con las secciones de cola trabada, credencial vencida, correo a medio procesar y reproceso por `WiresReprocesar`.
15. **Agregar `.local/`, `obj/`, `bin/` y `*.nupkg` al `.gitignore`** (hoy solo ignora artefactos de Node y secretos), para no versionar salidas de Studio/NuGet.

### Invariantes que deberían quedar escritos

1. Un adjunto = un elemento de cola = como máximo un documento en wires.
2. El correo se marca procesado solo cuando su estado final es definitivo, y el reintento puede volver a bajar el adjunto por `gmailMessageId`.
3. Una excepción de negocio nunca se reintenta; una de sistema se reintenta con un tope único y contado.
4. Ningún secreto vive en `Config.xlsx`, argumentos, logs ni en el repo.
5. `deadlineAt` sale de una sola implementación, la misma que usa wires.
6. El robot no procesa PDFs a ciegas: o los encola para el agente, o `/ingest` los entiende.

## Qué no verifiqué

- **No abrí el proyecto en UiPath Studio** ni restauré paquetes: no hay Studio instalado en esta máquina. Todas las afirmaciones sobre la plantilla REFramework (nombres exactos de XAML, argumentos estándar, campos obligatorios de `project.json`) son de conocimiento general, no de una verificación contra la versión instalada.
- **No hay tenant de Orchestrator**: no verifiqué la creación de la cola, el límite de longitud de `Reference`, los topes de contenido, la semántica exacta de `Max # of retries`/Auto Retry, ni el comportamiento de triggers solapados con un solo robot desatendido.
- **No verifiqué que existan** `UiPath.GSuite.Activities` 2.6.0, `UiPath.System.Activities` 24.10.0, ni las versiones necesarias de Excel/WebAPI/Crypto en el feed de Community de diciembre de 2026.
- **No verifiqué la disponibilidad del conector Gmail de Integration Service** en Community; sigue pendiente según el propio spec.
- **No verifiqué el contrato HTTP `/ingest`** porque no existe en el repo: solo leí `IngestService` (que recibe XML en proceso) y las rutas de `apps/wires-console/src/server.ts`. El mapeo HTTP del README es diseño del robot, no una especificación de wires.
- **No verifiqué la regla legal del plazo** contra la Resolución DGT-R-063-2018: solo comparé las tres definiciones que aparecen en el repo (recepción, emisión y mes siguiente) y noté que no coinciden. Que `deadlineFor` use fecha de emisión + 8 hábiles es lo que dice el código, no una validación jurídica.
- **No corrí nada del repo** (ni pruebas de wires ni bundle de Studio) y **no toqué ningún otro archivo**: este informe es el único artefacto escrito por esta tarea.
