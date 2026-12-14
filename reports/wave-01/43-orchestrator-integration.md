# 43 · Integración con Orchestrator: disparador, cola, cierre y MCP de reproceso

- **Fecha:** 2026-12-13
- **Repo:** `wires` (`C:\Users\solan\Documents\Personal\Hacks\wires`)
- **Alcance:** tarea acotada de solo lectura. No se editó código ni configuración; este informe es el único archivo escrito. Se leyó el repo a nivel de documentación, esquema y paquetes, y se consultaron directamente páginas de `docs.uipath.com` (MCP Server types, MCP Server authentication, MCP Server shared foundation, Using Orchestrator Assets in MCP Servers, Queue Items requests) el 2026-12-13. La búsqueda web general no estaba disponible (HTTP 402).
- **Estado:** diseño. No hay tenant de UiPath, robot, Orchestrator ni implementación del endpoint `/ingest`; `wires-mcp` existe con transporte stdio y no habla HTTP.

## Contexto

Orchestrator aparece en tres planos distintos del diseño de wires, y conviene no mezclarlos:

1. **Entrada (RPA desatendido).** Un *time trigger* de Orchestrator corre `WiresIngesta` (el README del robot todavía la llama `CuadraIngesta`), que lee Gmail, crea un elemento de cola por adjunto y llama a `POST /ingest`. La cola es de Orchestrator; el robot la procesa con REFramework.
2. **Recuperación de excepciones (MCP tipo UiPath).** El agente local llama por MCP a un único proceso publicado, `WiresReprocesar` (el spec original decía `CuadraReprocesar`), cuando la causa de una excepción de sistema ya se resolvió. El plan Community limita el servidor MCP a 50 llamadas por organización y día.
3. **Registro opcional de `wires-mcp` como servidor MCP de UiPath.** Es el camino inverso: un agente de UiPath consumiendo las herramientas propias de wires. El spec lo llama "Self-hosted"; la documentación actual de UiPath distingue **Remote** de **Self-hosted**, y la diferencia cambia la implementación.

Lo que existe hoy en el repo: documentos y decisiones ([ADR 0006](../../docs/wires/adr/0006-uipath-ingesta-mcp-reproceso.md), [README del robot](../../rpa/uipath/CuadraIngesta/README.md), [runbook](../../docs/wires/runbook.md), [proceso](../../docs/wires/proceso.md)), la columna `wires_documents.uipath_queue_item_id`, el evento de auditoría `QUEUE_CLOSED`, un `IngestRequest.uipathQueueItemId` y `apps/wires-mcp` con transporte stdio. No existe: `Main.xaml`, el paquete/proceso `WiresReprocesar`, un servidor HTTP `/ingest`, un cliente de la API de Orchestrator ni un contador de llamadas MCP. El puente de Power Automate solo lanza la URL y lee el archivo de resultado.

Este informe revisa si esa integración cierra de punta a punta, quién manda en cada estado y qué se publica en cada superficie. El límite de 50 llamadas se analiza en detalle en [23-rate-limits-uipath.md](23-rate-limits-uipath.md); acá solo se miran las consecuencias de integrarlo con Orchestrator.

## Hallazgos

### A · Disparador por horario

**H1 · El disparador no está versionado y su zona horaria no está fijada.**
El README propone "cada hora en horario de oficina (por ejemplo, lunes a viernes de 08:00 a 18:00, hora de Costa Rica)" y aclara que "el horario exacto se configura en Orchestrator, no en el repo" ([README.md](../../rpa/uipath/CuadraIngesta/README.md):20). No hay un artefacto que lo declare, ni prueba, ni registro del cron real; el primer cambio de horario es invisible. Además, Costa Rica es UTC−6 todo el año y no verifiqué en qué zona interpreta Orchestrator el trigger: si el tenant está en UTC, "08:00 a 18:00" corre a las 02:00–12:00 locales. El plazo de 8 días hábiles (R8) no depende del trigger, pero la ventana de oficina, el aviso de vencimiento y la operación humana sí.

**H2 · Un solo robot desatendido atiende demandas que se pisan.**
El plan Community trae 1 Unattended Robot (`spec-bot-rpa.md`:26). Ese robot corre (a) la ingesta horaria, (b) el job que dispara `WiresReprocesar` cuando el agente lo llama por MCP, y (c) convive con Power Automate, que es atendido en la sesión del usuario de Windows. Si la ingesta dura más que la hora, los jobs se encolan; si el agente pide un reproceso mientras corre la ingesta, la llamada MCP puede quedar esperando el robot o cortarse por timeout (ver H26). No hay configuración de concurrencia, prioridad ni "matar job largo" en el repo.

**H3 · La ubicación del robot decide si `/ingest` es alcanzable y quién ve qué archivo.**
El robot puede ser local (Windows, tu máquina) o Serverless (nube de UiPath) (`spec-bot-rpa.md`:26). wires es local-first: un robot Serverless no alcanza un endpoint en `127.0.0.1` ni una base local sin exponer `/ingest` a internet con TLS y autenticación. Al revés, un robot local comparte la máquina con la sesión de Power Automate y con el puente, lo que simplifica la red pero complica el aislamiento de sesiones (H17). El argumento `in_IngestBaseUrl` ([README.md](../../rpa/uipath/CuadraIngesta/README.md):98) no resuelve esa decisión; solo la parametriza.

**H4 · El disparador no consume la cuota MCP; el job de reproceso sí.**
Es la distinción que sostiene el diseño: time trigger, corrida del robot, cola y `POST /ingest` no descuentan las 50 llamadas; solo lo que se envía al servidor MCP de UiPath ([23](23-rate-limits-uipath.md), hallazgo 1). El disparador es la razón por la que la ingesta no depende del agente; no es una optimización de cuota.

### B · Cola

**H5 · La cola es una segunda máquina de estados sin reconciliación con `wires_documents`.**
Orchestrator guarda estado del elemento, `RetryNumber`, `ProcessingException`, `Reference`, `Priority`, fechas y contenido específico (docs de UiPath, *Queue Items requests*). wires guarda `estado`, reglas, propuesta, aprobación y ejecuciones ([001_init.sql](../../packages/wires-core/migrations/001_init.sql):38-215). No hay consulta, job ni alerta que compare las dos. Un elemento `Successful` con documento `EXCEPCION`, o un documento `REGISTRADO` con elemento `Failed`, no lo detecta nadie.

**H6 · Hay tres juegos de nombres para las mismas piezas.**
El spec dice `CuadraReprocesar`; el ADR 0006 y el runbook dicen `WiresReprocesar` y `WiresIngesta` ([0006](../../docs/wires/adr/0006-uipath-ingesta-mcp-reproceso.md):11, [runbook](../../docs/wires/runbook.md):92); el README del robot se titula `CuadraIngesta`, usa la cola `CuadraIngestaQueue` y la etiqueta `Cuadra/Procesado` ([README.md](../../rpa/uipath/CuadraIngesta/README.md):21,97). El nombre es la unidad de contabilidad de la cuota y la clave de la cola: antes de instrumentar hay que elegir un juego único.

**H7 · El contrato de `/ingest` es XML-only, no hay servidor HTTP y no hay contrato de autenticación.**
`IngestRequest` recibe `tenantId`, `xml`, `fuente`, `uipathQueueItemId` y `artifactRef` ([ingest.ts](../../packages/wires-core/src/ingest.ts):17-23); no hay campo para un PDF. El README del robot, en cambio, encola y manda "XML o PDF" a `/ingest` ([README.md](../../rpa/uipath/CuadraIngesta/README.md):13-14,41-45), mientras el flujo del proceso manda el PDF al agente ([proceso.md](../../docs/wires/proceso.md):14-17). Además, en `apps/` el único `http.createServer` es el de la consola ([server.ts](../../apps/wires-console/src/server.ts):21): no existe el endpoint `/ingest`. Y el `tenantId` viaja como argumento ([README.md](../../rpa/uipath/CuadraIngesta/README.md):99): un endpoint que confíe en eso permite escribir en otro tenant. El tenant debe salir del token del robot, no del cuerpo (mismo principio que [18](18-mcp-authorization.md), P7).

**H8 · El contenido específico de la cola es una superficie de datos personales en la nube.**
La propuesta del README guarda `clave`, `gmailMessageId`, `adjuntoNombre`, `tipo`, `xmlSha256`, `recibidoEn` y `deadlineAt` ([README.md](../../rpa/uipath/CuadraIngesta/README.md):27-35). La clave de Hacienda identifica una factura real y Orchestrator la retiene en historial y logs. La regla del repo es no guardar el correo completo ni el adjunto en la base ([001_init.sql](../../packages/wires-core/migrations/001_init.sql):59-61); la cola debería seguir el mismo principio: solo lo mínimo para idempotencia y trazabilidad, y nada de XML, PDF, cuerpo del correo, tokens ni PII en claro. No hay clasificación de esos campos ni política de retención de la cola.

**H9 · Sin "Unique Reference", un crash deja elementos duplicados.**
La referencia propuesta es `<gmailMessageId>/<adjunto>` o la clave ([README.md](../../rpa/uipath/CuadraIngesta/README.md):22). Si el robot baja el adjunto y muere antes de marcar el correo como leído, la corrida siguiente vuelve a encolarlo. El índice único `(tenant_id, clave)` de Postgres frena el duplicado de XML a nivel de documento ([001_init.sql](../../packages/wires-core/migrations/001_init.sql):84-85), pero no el elemento duplicado, ni el caso PDF sin clave, ni el consumo de reintentos. Orchestrator puede exigir referencia única por cola; no está decidido.

**H10 · "Id del elemento de cola" es ambiguo: `Id` entero o `Key` GUID.**
La API de Orchestrator devuelve `Id` numérico (ejemplo: `2499339`) y `Key` GUID (docs, *Queue Items requests*). `wires_documents.uipath_queue_item_id` es `text` ([001_init.sql](../../packages/wires-core/migrations/001_init.sql):63), así que admite cualquiera de los dos. El proceso MCP, el runbook y el índice ([001_init.sql](../../packages/wires-core/migrations/001_init.sql):91-94) tienen que usar el mismo identificador canónico; recomiendo `Id` decimal como texto, porque es el que usa la ruta `/odata/QueueItems({Id})`.

**H11 · El vínculo documento ↔ elemento de cola se pierde en los reintentos.**
`uipathQueueItemId` se guarda al ingestar ([ingest.ts](../../packages/wires-core/src/ingest.ts):144), pero un reintento de Orchestrator es otro elemento (con `AncestorId` y `RetryNumber` distinto). Si el primer intento guardó el documento y el segundo recibe "duplicado", el id del segundo no queda en wires; la cadena de reintentos vive solo en Orchestrator. Además, `ingestAndPropose` no pasa el id a la ingesta ([offline-runtime.ts](../../packages/wires-core/src/offline-runtime.ts):160-164), así que el camino de demo lo descarta. Y el índice no es único: dos documentos podrían apuntar al mismo elemento.

**H12 · Un solo tenant de Community mezcla entornos.**
Si la demo, las pruebas y la pyme real comparten organización, comparten cola y cuota MCP. No hay convención de folders ni sufijos por ambiente. El `tenantId` de wires viaja en el contenido específico o en el argumento del robot ([README.md](../../rpa/uipath/CuadraIngesta/README.md):99), pero Orchestrator no lo impone: un elemento de prueba puede procesarse contra el tenant real si la configuración apunta ahí.

**H13 · No hay provisioning de la cola ni inventario de assets.**
Los nombres de cola, `MaxRetry`, referencia única, prioridad, SLA, el usuario del robot y los assets ([README.md](../../rpa/uipath/CuadraIngesta/README.md):92-103,107-109) se crean a mano en la UI de Orchestrator. No existe script, plantilla ni tabla de "qué tiene que existir en el tenant" (sin valores). La configuración no es reproducible y un tenant nuevo no se levanta solo con el repo.

### C · Cierre de elementos

**H14 · Los documentos se contradicen sobre cuándo se cierra el elemento.**
El README dice que un `2xx` de `/ingest` cierra el elemento como `Success` ([README.md](../../rpa/uipath/CuadraIngesta/README.md):46-47). El runbook y el proceso dicen que el elemento se cierra como exitoso **solo** cuando el puente leyó el resultado `OK` de Power Automate y la fila quedó escrita ([runbook](../../docs/wires/runbook.md):108-112, [proceso](../../docs/wires/proceso.md):38,45). No pueden ser ciertas a la vez para el mismo elemento, salvo que existan dos elementos o dos fases. Es la brecha más importante de esta integración.

**H15 · No hay dueño ni código para el cierre final.**
`wires-pad-bridge` lanza Power Automate y lee el archivo de resultado ([launch.ts](../../apps/wires-pad-bridge/src/launch.ts):17-51), pero no habla con Orchestrator. No hay cliente de la API de colas en el repo. El evento `QUEUE_CLOSED` existe en el esquema y en la migración ([audit.ts](../../packages/core/src/schemas/audit.ts):18, [001_init.sql](../../packages/wires-core/migrations/001_init.sql):240), pero nada lo escribe. El cierre final es, hoy, un procedimiento en prosa sin ejecutor.

**H16 · La transacción de REFramework no puede esperar días a una aprobación humana.**
REFramework procesa un elemento y lo cierra al final de `Process.xaml`. Si el elemento debe cerrarse recién después de la aprobación, el Mensaje Receptor y Power Automate, quedaría `In Progress` durante días; eso choca con la política de elementos abandonados, con los reintentos y con el único robot. El ciclo obliga a elegir: cola = transacción de ingesta (se cierra con `/ingest`) o cola = seguimiento de negocio (se cierra al final, pero ya no es la transacción del robot).

**H17 · El robot desatendido y Power Automate viven en sesiones distintas.**
Power Automate Desktop gratuito es atendido, en la sesión del usuario de Windows (spec:28; [url.ts](../../apps/wires-pad-bridge/src/url.ts):5-8). Un robot desatendido corre en la sesión del robot (servicio), no en la del usuario. El puente que lanza PAD y lee el resultado tiene que correr en la sesión interactiva; el robot que cierra la cola corre en otra. Si el cierre lo hace el puente, necesita credenciales de Orchestrator; si lo hace el robot, no ve el resultado de PAD salvo por un archivo o una API compartida. No está definido quién corre cada cosa.

**H18 · "Cerrar la cola" mezcla resultado de la transacción RPA con resultado fiscal.**
`Successful` en Orchestrator significa que el robot terminó el trabajo, no que la factura se aceptó. Un documento puede terminar `EXCEPCION`, `DUPLICADO` o `ARCHIVADO` y aun así ser un éxito de la transacción de ingesta. Al revés, un `Failed` de la cola puede convivir con un documento creado. Hay que definir el mapeo y decirlo: estado de la cola ≠ estado de la factura.

**H19 · Un timeout después de guardar convierte un éxito en "excepción de negocio".**
Si `/ingest` guarda el documento y la respuesta se pierde, el reintento vuelve a entrar por la misma clave y `IngestService` responde `DUPLICADO` con `documentId` ([ingest.ts](../../packages/wires-core/src/ingest.ts):80-101). El README manda tratar el duplicado como `Business Exception` ([README.md](../../rpa/uipath/CuadraIngesta/README.md):48), así que el elemento se cierra como fallo aunque el documento exista. El contrato debe ser idempotente: mismo resultado `200` con estado y `documentId`, no un error que parezca fracaso.

**H20 · `MaxRetry = 3` no está definido con precisión y los abandonados no tienen dueño.**
No está escrito si son 3 reintentos (4 intentos) o 3 intentos totales ([README.md](../../rpa/uipath/CuadraIngesta/README.md):21). Tampoco hay procedimiento para un elemento abandonado (el robot murió en medio): quién lo retoma, cómo se evita reprocesar el documento, ni cómo se alerta; el umbral con que Orchestrator lo marca `Abandoned` es política del tenant. Los elementos `Retried` y `Failed` se acumulan sin una vista en wires.

**H21 · El cierre no es idempotente ni transaccional.**
Cerrar dos veces el mismo elemento puede devolver error de "ya procesado"; si Orchestrator está caído justo después del resultado OK de PAD, el elemento queda abierto y el siguiente intento puede reprocesar. Hace falta un registro de intención de cierre (outbox) con clave idempotente, reintento y el evento `QUEUE_CLOSED` con `queueItemId`, estado, `RetryNumber`, motivo y actor. El payload de auditoría es libre ([audit.ts](../../packages/core/src/schemas/audit.ts):31); hay que definir esos campos y redactarlos.

### D · MCP tipo UiPath para `WiresReprocesar`

**H22 · El proceso tiene que existir y estar publicado antes de ser una herramienta.**
El repo solo tiene `project.json` y README del robot; no hay `Main.xaml`, paquete ni proceso `WiresReprocesar` ([project.json](../../rpa/uipath/CuadraIngesta/project.json)). Una herramienta MCP de tipo UiPath se agrega seleccionando un artefacto ya publicado en Orchestrator (docs, *Creating UiPath MCP Servers*). Sin proceso, no hay herramienta; el MCP no crea el robot.

**H23 · El servidor MCP de tipo UiPath es folder-scoped y admite varias herramientas: hay que publicar una sola.**
La configuración vive en la pestaña **MCP Servers** del folder y se eligen artefactos como herramientas (docs, *MCP Server types*). La misma página advierte que las herramientas de Integration Service necesitan token de usuario (login interactivo u OAuth MCP), no PAT ni client credentials. En wires se publica solo `WiresReprocesar`; no la ingesta, no Gmail como actividad, no el agente, no un proceso genérico que corra cualquier cosa.

**H24 · El nombre, la descripción y la versión de la herramienta son interfaz.**
El nombre del artefacto se convierte en el nombre de la herramienta y su descripción la ve el modelo. Debe ser estable, decir qué hace y qué no ("reprocesa un elemento de excepción de sistema; no ingesta correo nuevo; consume 1 de 50 llamadas"), sin rutas ni secretos. La versión del paquete publicada en Orchestrator también importa: si se actualiza el proceso, la misma herramienta cambia de comportamiento; hay que fijar la versión y registrar cuándo se promueve.

**H25 · El esquema de entrada debe ser mínimo y validado del lado del robot.**
El argumento natural es el id del elemento de cola (H10). No debería aceptar `queueName`, `tenantId`, URL de `/ingest`, id de correo ni credenciales desde el modelo: eso permite tocar otra cola, otro tenant o hacer SSRF. El proceso puede recibir `in_QueueItemId` y tomar cola, folder y tenant de assets; antes de reprocesar debe verificar que el elemento pertenece a esa cola/folder y que su estado justifica un reproceso (excepción de sistema o `Retried`), no un elemento `New` ni uno de negocio. La validación no puede quedar solo en el prompt del agente.

**H26 · La llamada MCP puede durar minutos y no está claro qué pasa si se corta.**
Un job de robot tarda; las variantes Command y Coded documentan 15 minutos de job y ~3,5 minutos por llamada (docs, *MCP Server types*; [23](23-rate-limits-uipath.md)), pero para la variante UiPath no encontré el timeout. Si el MCP corta la llamada mientras el robot sigue, el agente puede reintentar y disparar dos reprocesos del mismo elemento. Se necesita una clave de idempotencia por elemento e intento, un estado consultable y la regla "un reproceso por elemento y día" (propuesta de [23](23-rate-limits-uipath.md)). El retorno del proceso (argumentos de salida) debería traer un resultado estructurado (`estado`, `documentId`, `motivo`), porque los logs del robot no vuelven al agente.

**H27 · La autenticación del MCP de UiPath es bearer por request, sin sesión.**
Cada petición HTTP al servidor MCP necesita `Authorization: Bearer <token>`; `mcp-session-id` no autentica (docs, *MCP Server authentication*). Un PAT necesita los scopes `OR.Jobs` y `OR.Execution`; una app externa se configura con `OR.Execution` y `OR.Jobs`, y en el pedido de token `OR.Default`. El token del agente local es una credencial más: va en variable de entorno o almacén, nunca en el repo, y se rota. La identidad del robot que ejecuta el proceso es otra (robot token); el token del llamador solo invoca.

**H28 · La herramienta de reproceso es un vector de agotamiento de cuota y de abuso.**
Un texto inyectado en una factura podría inducir al agente a llamar `WiresReprocesar` muchas veces ([23](23-rate-limits-uipath.md), riesgo 7). Además del presupuesto de cuota, el proceso debe rechazar elementos que no correspondan y el toolbox del agente debe exponer solo esa herramienta, con un tope por corrida. La cuota es por organización y día, no por elemento: un bucle la agota para todos.

**H29 · `CuadraReprocesar` vs `WiresReprocesar` vuelve a aparecer en la herramienta.**
Es el mismo problema de H6, pero acá el nombre es literalmente el identificador que se contabiliza y el que el agente ve. Unificar antes de publicar.

### E · Límite de 50 llamadas

**H30 · La integración debe hacer que el límite sea estructural, no una métrica.**
El diseño ya decide lo correcto: ingesta por horario, un solo proceso por MCP, reproceso solo para excepciones. Falta lo que lo hace cumplir: una sola herramienta publicada, `tools/list` cacheado, sin reintentos automáticos, preflight de cuota, contador persistente y manejo `MCP_QUOTA_EXHAUSTED` (detalle y esquema en [23](23-rate-limits-uipath.md)). La métrica "Llamadas MCP de UiPath por día" debe atribuirse por `queue_item_id` para que el reproceso sea auditable.

**H31 · La cuota es compartida con demos, Studio y otros consumidores.**
Es por organización, no por robot ni por proceso ([23](23-rate-limits-uipath.md)). Las pruebas manuales, otra máquina o un agente de UiPath usando `wires-mcp` pueden consumirla. No verifiqué si las llamadas al servidor `wires-mcp` registrado como Remote/Self-hosted descuentan las mismas 50; hasta saberlo, hay que reservar margen y reconciliar.

### F · Qué se publica y qué no

**H32 · Cada superficie publica una cosa distinta y hay que tratarlas por separado.**

| Superficie | Se publica | No se publica |
| --- | --- | --- |
| Cola de Orchestrator (`SpecificContent`) | metadatos mínimos: referencia, `gmailMessageId`, `xmlSha256`, `deadlineAt`, tipo | XML/PDF, cuerpo del correo, tokens, PII en claro, el tenant como argumento libre |
| MCP Server tipo UiPath | una herramienta: `WiresReprocesar` | `WiresIngesta`, actividades de Gmail de Integration Service, agentes, aprobación, envío a Hacienda, Power Automate, un "run any process" |
| `wires-mcp` registrado (Remote/Self-hosted) | si se habilita, subconjunto de lectura por defecto | `proposal.create`/`exception.explain` sin token y tenant propios; cualquier herramienta de decisión o ejecución (no existen) |
| Assets de Orchestrator | credenciales, URL base, tenant, nombre de cola | valores en `project.json`, `Config.xlsx`, argumentos, logs o el repo |
| Repo | `project.json`, README, documentación | `Main.xaml` escrito a mano, secretos, datos reales |

**H33 · Las dos integraciones MCP son servidores distintos y no hay que confundirlas.**
El servidor MCP de UiPath expone `WiresReprocesar` hacia el agente de wires. `wires-mcp` es el servidor propio de wires; registrarlo en Orchestrator es el camino inverso (un agente de UiPath consumiendo wires). Un mismo nombre de herramienta en los dos lados confunde al modelo y al contador ([18](18-mcp-authorization.md), H7/R10).

**H34 · Las descripciones de herramientas son una superficie de publicación.**
Son texto que el modelo lee y que puede venir de un servidor externo. Deben ser estáticas, sin datos de facturas, rutas, tokens ni instrucciones condicionales; el contenido de una factura nunca debe terminar en una descripción.

### G · Registro opcional de `wires-mcp`

**H35 · "Self-hosted" no es lo que el spec describe; hay dos tipos distintos.**
La documentación actual de UiPath separa **Remote MCP Servers** (una URL externa que debe hablar Streamable HTTP; Orchestrator actúa de proxy, admite headers personalizados y Relay) de **Self-hosted MCP Servers** (un runtime que se registra solo al arrancar con `uipath run`, `UIPATH_FOLDER_PATH` o `UIPATH_FOLDER_KEY`, sobre el runtime `uipath-mcp-python`; soporta múltiples sesiones) (docs, *MCP Server types* y *MCP Server shared foundation*). El spec dice "registrás tu propio servidor MCP en Orchestrator como Self-hosted" (`spec-bot-rpa.md`:44,234), pero para un servidor TypeScript como `wires-mcp` el camino natural es **Remote**, no Self-hosted. La decisión cambia la implementación.

**H36 · `wires-mcp` hoy es stdio; para registrarlo hace falta Streamable HTTP.**
`connectStdio` usa `StdioServerTransport` ([server.ts](../../apps/wires-mcp/src/server.ts):55-58). Remote MCP exige Streamable HTTP (docs). Ya está propuesto agregar `--http`, loopback por defecto, `Origin` validado, bearer obligatorio, límites de tamaño y tasa ([18](18-mcp-authorization.md), P8). Sin eso, no hay nada que registrar.

**H37 · En el camino Remote, UiPath no reenvía su bearer: la autenticación de `wires-mcp` es propia.**
Orchestrator valida la identidad del llamador, pero "UiPath-specific headers, including the bearer token, are not forwarded" (docs, *MCP Server types*). Los headers personalizados del Remote MCP pueden referenciar assets con `%ASSETS/AssetName%` (docs, *Using Orchestrator Assets in MCP Servers*), por ejemplo `Authorization: %ASSETS/WiresMcpToken%`; el asset vive en el mismo folder y el llamador necesita permiso para verlo. Consecuencia: `wires-mcp` valida su propio token, y no conoce la identidad del usuario de UiPath. La atribución por persona queda en Orchestrator, no en wires.

**H38 · Relay es la opción que respeta el carácter local-first.**
UiPath Relay establece un túnel saliente de la red local a UiPath Cloud, sin abrir puertos entrantes (docs, *MCP Server types*, Remote). Para wires, que corre en una máquina local con Postgres y MCP local, eso evita exponer `wires-mcp` a internet. No verifiqué si Relay está disponible en Community ni si el endpoint a través de Relay soporta el flujo completo de Streamable HTTP.

**H39 · El camino Self-hosted sería más trabajo y menos encaje.**
El runtime compartido es `uipath-mcp-python`; el registro se hace con `uipath run` y `mcp.json` (docs, *MCP Server shared foundation*). Un servidor TypeScript necesitaría un wrapper o adaptarse a ese runtime. Además, el token del llamador se valida en la nube y "never reaches the local runtime": el runtime local recibe solo el mensaje MCP, así que tampoco hay identidad de usuario local. Si se quiere demo, Remote + Relay es más directo; Self-hosted solo si se adopta el runtime de UiPath.

**H40 · Exponer `wires-mcp` es exponer lectura de facturas y, si se habilita, escritura de borradores.**
Las diez herramientas actuales incluyen `proposal.create` y `exception.explain` ([tools.ts](../../apps/wires-mcp/src/tools.ts):31-98); las de lectura devuelven emisor, receptor, líneas y totales. Registrarlo sin auth, sin tenant y sin RLS es peor que no registrarlo ([18](18-mcp-authorization.md), H5/R2). Por defecto: apagado; si se enciende para una demo, subconjunto de lectura, token propio por consumidor, tenant propio, folder separado y auditoría. La cuota MCP que consuma, si consume, se suma al presupuesto.

## Riesgos

| # | Severidad | Riesgo | Disparado por |
| --- | --- | --- | --- |
| 1 | Alta | El elemento de cola se cierra como exitoso en la ingesta y el runbook espera cerrarlo después de PAD: queda abierto para siempre o se cierra dos veces. | H14, H15, H16 |
| 2 | Alta | El cierre final no tiene ejecutor: la fila se escribe en el libro y la cola nunca refleja el resultado. | H15, H17 |
| 3 | Alta | `/ingest` no existe como HTTP y no acepta PDF: el robot no puede procesar lo que el README dice. | H7 |
| 4 | Alta | Timeout después de guardar → `DUPLICADO` tratado como excepción de negocio: el documento existe pero la cola falla y no se reintenta. | H19 |
| 5 | Alta | `wires-mcp` expuesto por HTTP sin autenticación/tenant: lectura de facturas y creación de borradores por cualquiera que alcance el puerto. | H36, H37, H40 |
| 6 | Alta | Agotamiento de las 50 llamadas por reintentos, demos o bucle inducido: no se pueden reprocesar excepciones. | H28, H30, H31 |
| 7 | Media-alta | Timeout de la llamada MCP con el job aún corriendo → doble reproceso del mismo elemento. | H26 |
| 8 | Media-alta | Robot desatendido y puente/PAD en sesiones distintas: el cierre o el lanzamiento no ocurren donde se cree. | H2, H17 |
| 9 | Media | Elementos duplicados por falta de referencia única y de idempotencia de cola. | H9, H11 |
| 10 | Media | Mezcla de entornos en un solo tenant/cola: pruebas y facturas reales en el mismo flujo. | H12 |
| 11 | Media | Datos personales o secretos en `SpecificContent`, logs de Orchestrator o `Config.xlsx`. | H8, H13 |
| 12 | Media | `Id` vs `Key` o nombre de cola equivocado: se reprocesa otro elemento u otra cola. | H6, H10, H25 |
| 13 | Media | Elementos `Abandoned`/`Failed` sin dueño ni alerta: documentos trabados cerca del plazo. | H20 |
| 14 | Baja-media | Trigger en otra zona horaria o jobs encolados: la ingesta corre fuera de horario o se atrasa. | H1, H2 |
| 15 | Baja-media | El registro Self-hosted se elige por nombre y termina siendo Remote (o al revés), con un modelo de auth distinto. | H35, H39 |

## Propuestas

### P0 · Cerrar el ciclo antes de escribir el robot

1. **ADR nuevo (0008) "Ciclo de vida del elemento de cola".** Decidir y escribir una sola historia. Recomendación: la cola de Orchestrator es la transacción de ingesta; se cierra con el resultado de `/ingest` (`Successful`, `BusinessException` o `SystemException` con reintentos). El ciclo de negocio (aprobación → Hacienda → PAD → libro) vive en wires, y el evento final es `PAD_RESULT` + el estado `REGISTRADO`, no un segundo cierre de cola. Si se necesita una cola para la salida, que sea otra cola y otro dueño (el puente), no el mismo elemento. Actualizar `README.md`, `runbook.md` y `proceso.md` en el mismo cambio.
2. **Contrato de `/ingest` idempotente y con PDF.** Definir método, auth, esquema de entrada (XML o PDF, `tenantId` del contexto autenticado, `uipathQueueItemId`, `xmlSha256`/artifact), salida (`estado`, `documentId`, reglas, motivo) y códigos: `200` para aceptado **y** para duplicado con `documentId`, `4xx` solo para regla de negocio, `429/5xx` para sistema. Implementar el servidor HTTP (hoy no existe). Aceptación: mismo documento dos veces devuelve el mismo `documentId`, nunca un 5xx después de guardar.
3. **Contrato de Orchestrator en `docs/wires/orchestrator.md`.** Tabla sin valores: tenant/folder, cola canónica, referencia única sí/no, `MaxRetry` y su semántica, prioridad/SLA/RiskSLA, trigger (cron, zona horaria, "un job a la vez", máximo de pendientes), robot (local Windows vs Serverless), assets (nombre, tipo, quién los usa), permisos, y el MCP Server (nombre/slug, una herramienta, versión del proceso). Aceptación: un tenant nuevo se configura siguiendo solo ese documento.
4. **Puerto `OrchestratorQueuePort` + outbox de cierre.** Interfaz mínima (`getItem`, `setTransactionStatus`, `addItem`, `retryItem`) con implementación HTTP real y un fake para tests; tabla de intención de cierre con clave idempotente (`queueItemId:acción:intento`), reintento y evento `QUEUE_CLOSED` (queueItemId, estado, retryNumber, motivo, actor). Aceptación: cerrar dos veces el mismo elemento no duplica ni falla en silencio; si Orchestrator está caído, el cierre se reintenta y no se reprocesa la factura.
5. **Una sola herramienta MCP de UiPath y presupuesto de cuota.** Publicar solo `WiresReprocesar`; cachear `tools/list`; wrapper con contador persistente, preflight, topes 40/45, sin reintentos automáticos y `MCP_QUOTA_EXHAUSTED` como excepción de sistema (detalle en [23](23-rate-limits-uipath.md)). Aceptación: el camino feliz hace 0 llamadas; una excepción hace 1; una cuota agotada no deja el elemento `Failed` definitivo ni dispara otro bucle.
6. **Unificar nombres.** `WiresIngesta`, `WiresIngestaQueue`, `Wires/Procesado`, `WiresReprocesar` (o el juego Cuadra, pero uno solo) en README, ADR, runbook, proceso, contador y herramienta MCP.

### P1 · Hacerlo operable

7. **Separar semántica de estados.** Documentar el mapeo `/ingest` → estado de cola → estado de `wires_documents`, y una consulta de reconciliación (elementos sin documento, documentos sin elemento, `Retried`/`Failed`/`Abandoned` con documento vivo).
8. **Alertas y runbook de cola.** `Failed` tras `MaxRetry`, abandonados, cuota MCP en 30/40/45, documentos a ≤2 días hábiles sin decisión. Procedimiento para reintentar en Orchestrator sin gastar MCP.
9. **Ciclo de reproceso preciso.** Definir qué estados se reprocesan, quién puede hacerlo, cómo se reintenta un elemento `Failed` (retry vs nuevo elemento vs reintento de `/ingest`) y cómo se evita el doble reproceso. Si hay referencia única, resolver el conflicto de alta.
10. **Registro de `wires-mcp`: apagado por defecto.** Si se enciende para demo: Remote MCP Server con Streamable HTTP, `Authorization` por asset, Relay si está disponible, subconjunto de lectura, token por consumidor, tenant/folder separado y auditoría. No llamarlo "Self-hosted" sin decidir H35/H39. Aceptación: sin token no hay sesión; con token de demo no se ve otro tenant.
11. **Privacidad de la cola y de los logs.** Clasificar cada campo del `SpecificContent`; prohibir XML/PDF/correo/tokens; redacción en el borde del logging del robot; retención definida.
12. **Pruebas de la integración.** Fake de la API de Orchestrator para unitarias; contrato del esquema de la herramienta MCP (exactamente una); cuota agotada; timeout con job vivo; cierre idempotente; duplicado por timeout; trigger con zona horaria. Sin tenant en CI.

### P2 · Cuando lo anterior funcione

13. Prioridad de cola por `deadlineAt` y SLA, para que lo urgente se procese primero.
14. Reproceso por lote (varios ids por llamada) solo si el volumen de excepciones lo justifica; cuesta atribución.
15. Métrica de llamadas MCP por día, por herramienta y por `queue_item_id`, con reconciliación semanal contra UiPath.
16. Promover la versión del proceso MCP de forma deliberada y registrar qué versión está publicada.

## Qué no verifiqué

- **Tenant, robot y Orchestrator reales:** no hay tenant ni credenciales en este repo; no vi colas, triggers, assets, MCP Servers ni jobs. Todo lo operativo es diseño.
- **Semántica exacta de la cuota de 50:** qué operaciones cuentan, reset, si Remote/Self-hosted comparten cuota, y cómo se reconcilia (lo cubre [23](23-rate-limits-uipath.md); sigue sin verificarse).
- **Timeout de una llamada MCP de tipo UiPath** y si la llamada espera al job o devuelve al iniciarlo. Las docs consultadas documentan 15 min de job y ~3,5 min de llamada para Command/Coded, no para UiPath.
- **Mapeo exacto de argumentos del proceso a esquema de herramienta MCP** y si los argumentos de salida vuelven al agente.
- **API de `SetTransactionResult` / retry de cola:** no pude consultar la página exacta; lo trato como la API de colas de Orchestrator, sin fijar la ruta.
- **Semántica de `MaxRetry`** (reintentos vs intentos), transiciones de estado (`Retried`, `Abandoned`, `Failed`) y política de TTL de elementos `In Progress`.
- **Conector de Gmail de Integration Service en Community** y si el robot usa ese conector o `UiPath.GSuite.Activities`.
- **Disponibilidad de Relay, Remote MCP Server y del MCP Server de tipo UiPath en Community**, y si el plan permite más de una herramienta MCP.
- **Interacción de la sesión del robot desatendido con la sesión de Power Automate Desktop** en la misma máquina.
- **Zona horaria del trigger** y comportamiento de jobs encolados en el tenant.
- **Power Automate Desktop y Excel** instalados en la máquina de la persona.
- **Código ejecutado:** no corrí tests, no instalé nada y no levanté Postgres; la tarea es de solo lectura.
- **Búsqueda web general:** no estaba disponible en esta sesión (HTTP 402); solo consulté directamente las páginas de `docs.uipath.com` citadas arriba (MCP Server types, MCP Server authentication, MCP Server shared foundation, Using Orchestrator Assets in MCP Servers, Queue Items requests).
- **No toqué ningún otro archivo.** Este informe es el único artefacto escrito.
