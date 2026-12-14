# 38 · Lectura de Gmail desde UiPath: Integration Service vs UiPath.GSuite.Activities

- **Fecha:** 2026-12-13
- **Alcance:** solo lectura sobre el repo `wires` (spec, ADRs, documentación del robot `CuadraIngesta`, `project.json` y los informes ya existentes) más documentación pública de UiPath, Google y Gmail. Sin tenant, sin Studio, sin robot y sin credenciales.
- **Estado:** diseño. El robot no existe (`rpa/uipath/CuadraIngesta/Main.xaml` no está), así que esto evalúa el diseño documentado, no una implementación.
- **Veredicto en una línea:** Integration Service y `UiPath.GSuite.Activities` no son dos caminos paralelos: las mismas actividades modernas de Gmail usan una conexión de Integration Service o heredan la autenticación de `Google Workspace Scope`; el fallback real del spec solo existe si se usa el Scope con una app OAuth propia, y el scope mínimo para leer es `gmail.readonly`, mientras que marcar leído o etiquetar obliga a `gmail.modify`, que además habilita enviar correo.

## Contexto

`wires` es un bot agéntico de facturas electrónicas de Costa Rica. La entrada del spec es un robot desatendido de UiPath que lee de Gmail los correos no leídos con la etiqueta `Facturas`, descarga los adjuntos XML/PDF, calcula SHA-256, encola un elemento por adjunto con su plazo y llama a `POST /ingest` (`spec-bot-rpa.md`, líneas 15, 34, 238-245). El repo ya fijó que la ingesta corre por disparador de horario y no por MCP (`docs/wires/adr/0006-uipath-ingesta-mcp-reproceso.md`; `rpa/uipath/CuadraIngesta/README.md`:11) y que las credenciales de Gmail viven en Orchestrator o en una conexión OAuth de Integration Service, nunca en el repo (`CuadraIngesta/README.md`:105-109; ver también `17-secrets-handling.md`).

El punto que el spec deja abierto es la línea 34: verificar en el tenant si el conector de Gmail de Integration Service está disponible en Community y, si no, usar las actividades de Gmail de `UiPath.GSuite.Activities`. Este informe responde a eso y a lo que arrastra: scopes mínimos, adjuntos XML/PDF, límites de tamaño, deduplicación por `messageId` y qué hacer si el conector no aparece. Se apoya en `23-rate-limits-uipath.md` (cuota MCP), `30-idempotency-keys.md` (recibo idempotente de ingesta) y `13-xxe-hardening.md` (límites del XML).

## Hallazgos

### H1 · No son dos alternativas: son dos backends de autenticación para las mismas actividades

La documentación de UiPath describe tres generaciones de actividades de Google Workspace dentro de `UiPath.GSuite.Activities` ([About the Google Workspace activities package](https://docs.uipath.com/activities/other/latest/productivity/about-google-gsuite-activities)):

| Camino | Autenticación | Actividades | Plataforma | Triggers |
| --- | --- | --- | --- | --- |
| **Moderno con Integration Service** | Conexión del conector Gmail (OAuth 2.0 authorization code, bring your own OAuth app o service account) | `Get Email List`, `For Each Email`, `Download Email Attachments`, `Mark Email as Read/Unread`, `Apply Gmail Labels`, etc. | Windows y cross-platform (Studio Web incluido) | Sí |
| **Moderno dentro de `Google Workspace Scope`** | Scope clásico: OAuth Client ID, service account key o API key | Las mismas actividades “Connections”, que heredan la autenticación del Scope | Solo Windows (el proyecto actual es Windows) | No: triggers, bindings y override no están disponibles |
| **Clásico** | `GSuite Application Scope` | `Get Mail Messages`, `Send Mail Messages`, `Change Labels` | Windows-Legacy y Windows | No |
| **Legacy “Use Gmail” card** | `UiPath.Mail.Activities` con Integration Service o app de Google Cloud | Actividades de correo de StudioX | Windows | No |

Las actividades modernas de Gmail documentan un campo **Gmail connection** y pertenecen a la familia `*Connections` ([Get Email List](https://docs.uipath.com/activities/other/latest/productivity/google-workspace-email-get-email-list-connections), [Download Email Attachments](https://docs.uipath.com/activities/other/latest/productivity/google-workspace-email-download-attachments-connections)). Es decir: **usar `UiPath.GSuite.Activities` no evita Integration Service por sí solo**. El fallback del spec solo es real si esas actividades se ponen dentro de `Google Workspace Scope`, que puede autenticarlas sin Integration Service ([How to use Google Workspace activities without Integration Service](https://docs.uipath.com/activities/other/latest/productivity/how-to-use-workspace-activities-integration-service)). La página del Scope lo confirma: desde la versión 2.5.5 se pueden usar las actividades nuevas dentro del Scope ([Google Workspace Scope](https://docs.uipath.com/activities/other/latest/productivity/gsuite-application-scope)).

Además, las actividades clásicas están en **mantenimiento**: UiPath ya no les agrega funciones y recomienda las de Integration Service ([Classic activities](https://docs.uipath.com/activities/other/latest/productivity/gsuite-activities)). La “Use Gmail” legacy no soporta conexiones de Integration Service y está limitada a una sola cuenta fija ([Gmail authentication](https://docs.uipath.com/integration-service/automation-cloud/latest/user-guide/uipath-google-gmail-authentication)).

Consecuencia para `wires`: el README dice “primero Integration Service; si el tenant no lo permite, actividades de GSuite” (`CuadraIngesta/README.md`:12) y eso es impreciso. Las actividades modernas de GSuite en un proyecto Windows ya necesitan una conexión de Integration Service salvo que se las anide en el Scope clásico. El `project.json` fija `UiPath.GSuite.Activities [2.6.0]` (`rpa/uipath/CuadraIngesta/project.json`:12), pero la documentación que se lee hoy es la última: algunas actividades y la opción de batching (introducida en 2.6.21) pueden no existir en esa versión. Hay que verificar la versión instalada en Studio.

### H2 · Qué da hoy el conector Gmail de Integration Service

El conector existe como **UiPath Google Gmail** en Integration Service ([About the Gmail connector](https://docs.uipath.com/integration-service/automation-cloud/latest/user-guide/uipath-google-gmail)). Soporta tres tipos de autenticación ([Gmail authentication](https://docs.uipath.com/integration-service/automation-cloud/latest/user-guide/uipath-google-gmail-authentication)):

- **OAuth 2.0 Authorization code** con la app pública de UiPath.
- **Bring your own OAuth 2.0 app** (Client ID + secret de un proyecto propio de Google Cloud; el redirect URI es `https://{baseURL}/provisioning_/callback` y el cliente debe ser de tipo *Web application*).
- **Service account** (key + email; solo tiene sentido con Google Workspace y delegación de dominio).

La app pública de UiPath pide por defecto `openid`, `userinfo.email`, `userinfo.profile`, **`https://mail.google.com/`**, `https://www.googleapis.com/auth/calendar` y `gmail.settings.basic`. Es decir, acceso total al buzón (incluido borrado permanente), al calendario y a la configuración de Gmail. Con una app OAuth propia, la documentación fija `openid` + `gmail.readonly` como mínimo para crear la conexión, y `openid` + `gmail.readonly` para triggers de correo; la página de la actividad `Email Received`, en cambio, pide `gmail.modify` o `mail.google.com`. Esa diferencia no está explicada y hay que resolverla en el tenant (usar el mínimo que funcione y registrar cuál fue). La conexión se crea en Orchestrator (pestaña Connections) y es de tipo folder-aware: el robot desatendido necesita acceso a esa conexión y a esa carpeta.

Integration Service refresca los tokens por vos. También impone límites de plataforma que aplican a este caso ([Limitations](https://docs.uipath.com/integration-service/automation-cloud/latest/user-guide/troubleshooting-limitations)): **12 MB de procesamiento para respuestas JSON** (un adjunto en base64 cuenta contra ese límite; para datos fuera de JSON, 1 GB) y **timeout de 120 segundos** por actividad/trigger.

### H3 · Scopes mínimos: `readonly` alcanza para leer; `modify` es el mínimo para marcar/etiquetar, y regala envío

Las actividades modernas documentan sus scopes:

| Operación | Actividades | Scope mínimo documentado |
| --- | --- | --- |
| Listar y leer | `Get Email List`, `Get Email by ID`, `For Each Email` | `gmail.readonly` (también sirven `gmail.modify`; `gmail.metadata` da solo encabezados/etiquetas, sin cuerpo) |
| Descargar adjuntos | `Download Email Attachments`, `Download Email` | `gmail.readonly`, `gmail.modify` o `mail.google.com` (Google no acepta `gmail.metadata` en `attachments.get`, aunque la página de la actividad lo liste) |
| Marcar leído/no leído | `Mark Email as Read/Unread` | `gmail.modify` o `mail.google.com` |
| Aplicar o quitar etiquetas | `Apply Gmail Labels`, `Remove Gmail Labels` | `gmail.modify` o `mail.google.com` |
| Trigger de correo recibido | `Trigger: Email Received` | `gmail.modify` o `mail.google.com` |
| Crear/editar definiciones de etiquetas | `Get Gmail Labels List`, etc. | `gmail.modify`, `gmail.labels` o `mail.google.com` |
| Borrado permanente | — | Solo `mail.google.com` (no se necesita) |

Fuentes: las páginas de cada actividad citadas en el texto ([Mark Email as Read/Unread](https://docs.uipath.com/activities/other/latest/productivity/google-workspace-email-mark-as-read-unread-connections), [Apply Gmail Labels](https://docs.uipath.com/activities/other/latest/productivity/google-workspace-email-apply-email-labels-connections), [Email Received](https://docs.uipath.com/activities/other/latest/productivity/google-workspace-trigger-new-email-received)) y la clasificación de scopes de Gmail ([Choose Gmail API scopes](https://developers.google.com/gmail/api/auth/scopes)).

Tres matices que importan:

1. **`gmail.readonly` no permite marcar leído ni etiquetar.** Si el paso 6 del flujo del spec (“marca el correo como leído y le pone Cuadra/Procesado”) se mantiene, hace falta `gmail.modify`.
2. **`gmail.modify` no es “solo leer y marcar”.** Incluye lectura y también permite enviar correo (el método `messages.send` acepta `gmail.modify`, igual que `mail.google.com`, `gmail.send` o `gmail.compose`). No permite borrado permanente, pero sí enviar. No hay un scope de Gmail que permita cambiar etiquetas/estado sin habilitar envío, salvo `mail.google.com`, que es peor.
3. **Pedir `gmail.readonly` + `gmail.modify` juntos es redundante** en una misma conexión: `modify` ya incluye leer. Si se quieren dos privilegios separados, tienen que ser dos conexiones/tokens distintos (una de lectura y otra de marcado), con el costo operativo de mantener dos.

La conclusión de mínimo privilegio es una decisión de producto:

- **Opción A (más chica):** solo `gmail.readonly` + `openid`/`userinfo.email`; no se marca leído ni se etiqueta; el cursor es local y la consulta usa una ventana de tiempo. Menos scopes, pero el buzón no refleja lo procesado.
- **Opción B (la del spec):** `gmail.modify` + `openid`/`userinfo.email`; se marca leído y se etiqueta después del éxito. Es el scope mínimo para ese comportamiento, pero incluye capacidad de envío: el flujo del robot no debe tener ninguna actividad de envío y el token debe quedar en un asset/connection restringido.

Nunca hace falta `mail.google.com` ni los scopes de calendario o de settings que pide la app pública de UiPath.

### H4 · El fallback por `Google Workspace Scope`: viable, pero operativamente más débil

Si el tenant no ofrece el conector, el Scope clásico permite usar las mismas actividades modernas con una app OAuth propia ([How to use Google Workspace activities without Integration Service](https://docs.uipath.com/activities/other/latest/productivity/how-to-use-workspace-activities-integration-service)):

- **Solo Windows** (el proyecto actual es Windows, así que encaja), con `OAuthClientID` de tipo *Desktop* o service account key; la app pública de UiPath también se puede usar, pero trae scopes amplios.
- **Sin triggers, bindings ni override experience.** Para este robot no importa: la ingesta es por disparador de horario.
- **No hay servicio de refresh de tokens** como en Integration Service. El token se refresca cuando corre una automatización que usa esa conexión; si el token no se refresca por un tiempo, expira y hay que reautenticar a mano.
- Las credenciales pueden ir en un asset de Orchestrator (recomendado) o en el panel de propiedades. El almacenamiento del token puede ser disco local, Orchestrator o “never store”; para un robot desatendido que puede correr en otra máquina, Orchestrator es la opción sana.
- La app OAuth propia se configura en Google Cloud: Gmail API habilitada, credenciales *Desktop* para el Scope, *Web* para Integration Service, y los scopes exactos ([Set up OAuth applications in Google Cloud](https://docs.uipath.com/activities/other/latest/productivity/set-up-applications-in-google-cloud)).

El costo es real: un `token.json` local es justo el secreto que el informe 17 marca como fuga probable; hay que mantenerlo fuera del repo y dentro de Orchestrator.

### H5 · Adjuntos XML/PDF: las actividades existen, pero no dan identidad ni tamaño antes de bajar

La lista moderna de Gmail incluye lo necesario: `Get Email List`, `For Each Email`, `Get Email by ID`, `Download Email Attachments`, `Download Email`, `Mark Email as Read/Unread`, `Apply/Remove Gmail Labels` ([Gmail activities](https://docs.uipath.com/activities/other/latest/productivity/gmail-activities)). Detalles documentados de `Download Email Attachments`:

- Filtra por **nombre de archivo** con patrones separados por `|` y comodín `*` (`*.xml|*.pdf`); no filtra por MIME.
- **Exclude inline attachments** viene en `False`, así que baja también adjuntos inline (útil para un PDF embebido, pero también baja imágenes de firma si no se filtra).
- **Destination path** y **If a file already exists**: `Replace`, `Don't replace` (default) o `Auto rename`. El default es peligroso: un `factura.xml` viejo en la carpeta puede hacer que el adjunto nuevo no se descargue y se procese el archivo anterior.
- El path por defecto es `%TEMP%`, que no sirve para un elemento de cola que puede procesarse después o en otra máquina.

El objeto `GmailMessage` expone `MessageId`, `InternetMessageId`, `ThreadId`, `ReceivedDateTime`, `SentDateTime`, `AttachmentsInfoList` (nombre, info, extensión), `StandardAttachmentNames`, `InlineAttachmentNames` y contadores ([Google Workspace output object properties](https://docs.uipath.com/activities/other/latest/productivity/google-workspace-output-object-properties)). **No expone `attachmentId` ni el tamaño del adjunto.** Eso obliga a:

- Identificar el adjunto por `(MessageId, nombre, SHA-256 del contenido descargado)`, no por nombre solo.
- Aplicar el límite de tamaño **después** de descargar (sobre el archivo local) o antes por consulta de Gmail (`smaller:`, `filename:`, `has:attachment`; ver H7). No hay un campo de tamaño por adjunto en la actividad.
- Reconciliar `AttachmentCount`/`AttachmentsNamesList` contra los archivos realmente bajados: un adjunto inline sin nombre puede no matchear el filtro de nombre.

### H6 · Límites de tamaño: el límite real no es Gmail, es la suma de capas

| Capa | Límite | Fuente |
| --- | --- | --- |
| Gmail, adjunto al enviar | 25 MB en cuenta personal; en Workspace lo fija el admin (envío y recepción) | [Gmail Help 6584](https://support.google.com/mail/answer/6584) |
| Gmail API, listado | 100 mensajes por defecto, máximo 500 por página | [users.messages.list](https://developers.google.com/gmail/api/reference/rest/v1/users.messages/list) |
| Gmail API, cuota | 5 unidades por `messages.list`, 20/60 por `messages.get`, 20 por `messages.attachments.get`; 1.200.000 unidades/minuto por proyecto y 6.000 por usuario | [Cuotas de Gmail](https://developers.google.com/gmail/api/reference/quota) |
| Integration Service | 12 MB de respuesta JSON (base64 incluido), 1 GB fuera de JSON, timeout de 120 s | [Limitations](https://docs.uipath.com/integration-service/automation-cloud/latest/user-guide/troubleshooting-limitations) |
| Actividad `For Each Email` | 100 correos por defecto (`Limit emails to first`), con paginación | [For Each Email](https://docs.uipath.com/activities/other/latest/productivity/google-workspace-email-for-each-email-connections) |
| `wires` XML | `MAX_XML_BYTES = 2 MiB` en `safe-parse.ts`; el SDK de Hacienda corta en 8 MiB | `packages/wires-core/src/xml/safe-parse.ts`:10; `13-xxe-hardening.md`:25-28 |
| `POST /ingest` | Sin límite explícito hoy: no está implementado | `30-idempotency-keys.md`:36 |

Presupuesto práctico que se desprende: un XML de factura real pesa decenas o cientos de KB y entra sin problema; un PDF de factura puede pesar varios MB; con Integration Service, un adjunto de más de ~9 MB en crudo (12 MB en base64 con el sobre JSON) puede fallar con “Response content too large”. Para el robot conviene un tope propio menor (por ejemplo 2 MiB para XML y 8 MB para PDF, dejando margen a la inflación base64), aplicado antes de encolar, y `smaller:` en la consulta para no traer mensajes gigantes.

### H7 · Deduplicación por `messageId`: qué garantiza y qué no

El `id` de mensaje de Gmail es “the immutable ID of the message” ([Message resource](https://developers.google.com/gmail/api/reference/rest/v1/users.messages)): es único dentro del buzón y no cambia. Pero:

- **No es global:** otro buzón tiene otros ids; hay que incluir el buzón/tenant en la clave.
- **No identifica el contenido:** un reenvío o una segunda entrega del mismo XML es otro mensaje con otro id. El `InternetMessageId` (header RFC 822) puede ayudar a detectar reenvíos, pero lo controla el remitente y se puede repetir o falsificar; es una pista, no la identidad.
- **Un mensaje tiene varios adjuntos:** la clave por mensaje solo no alcanza; hace falta `(messageId, adjunto)`.
- **El nombre del adjunto no es identidad:** lo controla el remitente, puede repetirse dentro del mismo mensaje y cambiar entre reenvíos. El README ya propone `Reference = <gmailMessageId>/<nombreDelAdjunto>` (`CuadraIngesta/README.md`:22), y el informe 30 muestra la colisión de dos `factura.xml` en el mismo correo (`30-idempotency-keys.md`:47,52).
- **La etiqueta es estado, no identidad:** si el robot marca leído antes de que `/ingest` termine, un fallo posterior deja el correo “hecho” sin documento. El README ya dice marcar solo tras éxito (`CuadraIngesta/README.md`:47-49); hay que sostenerlo también cuando falla la etiqueta después de un ingest exitoso.

La jerarquía que recomiendo es la del informe 30, con nombres concretos:

```text
nivel 0  buzón + consulta:    label:Facturas -label:Cuadra/Procesado   (cursor)
nivel 1  mensaje:            (mailbox, gmailMessageId)
nivel 2  adjunto:            (mailbox, gmailMessageId, attachmentKey)
                             attachmentKey = attachmentId si se expone;
                             si no, sha256 del archivo descargado
nivel 3  contenido:          sha256(bytes)
nivel 4  negocio:            clave Hacienda (R4, índice único en Postgres)
```

`/ingest` hoy solo deduplica por clave (`30-idempotency-keys.md`:36); el recibo idempotente por correo/adjunto está propuesto allí (P1) y este informe lo da por necesario. En Orchestrator, la cola debería tener **Unique Reference** y la `Reference` debería usar el id/hash del adjunto, no su nombre.

### H8 · Cursor y paginación: `is:unread` se mueve mientras el robot trabaja

La consulta natural del spec (`Facturas`, no leídos) tiene un problema: si el robot marca leído el primer correo y luego pide la página 2, el conjunto cambió y puede saltearse mensajes. Gmail pagina de 100 en 100 (máximo 500) y el token de página se refiere a un listado que ya no es el mismo.

Alternativas, en orden:

1. **Cursor por etiqueta:** `label:Facturas -label:Cuadra/Procesado`, sin `is:unread`. Primero se lista y se guarda el snapshot de ids; después se procesa. La etiqueta final es el cursor durable.
2. **Ventana de tiempo solapada:** `after:<fecha>` con un día de solape y deduplicación local. El operador `after:` es por fecha, no por hora ([Refine searches in Gmail](https://support.google.com/mail/answer/7190)), así que siempre hay que solapar.
3. **`historyId`:** existe en el recurso Message, pero no está en las propiedades documentadas de `GmailMessage`, así que con estas actividades no es accesible directamente. Si en el futuro se usa la API de Gmail desde código, es la forma correcta de sincronización incremental.

También conviene paginar el listado hasta agotar `nextPageToken`: con el default de 100, un backlog después de un fin de semana o de una caída puede superar esa página y quedar esperando la siguiente corrida. `For Each Email` pagina; `Get Email List` depende de cómo se configure.

### H9 · Disponibilidad del conector en Community

La página oficial del plan Community lista **Integration Service: access to connectors**, además de Data Fabric y las 50 llamadas MCP diarias ([Community plan](https://docs.uipath.com/automation-cloud/automation-cloud/latest/admin-guide/community-plan)). No hay una exclusión documentada del conector Gmail en Community. Por lo tanto, si no aparece, las causas probables son de configuración del tenant y no del plan:

- El conector se busca en **Integration Service → Connectors**; la conexión se agrega en **Orchestrator → Connections** (desde marzo de 2026 la gestión se movió a Orchestrator).
- Políticas de **Automation Ops** para Integration Service pueden restringir el catálogo o los tipos de autenticación ([Connectors](https://docs.uipath.com/integration-service/automation-cloud/latest/user-guide/connectors)).
- Permisos del usuario del robot: conexiones folder-aware, carpetas modernas y acceso del robot a la conexión.
- La app pública de UiPath puede estar restringida por el admin de Google Workspace de la pyme (`admin_policy_enforced`) o por el consentimiento de la app.
- Región del tenant y estado de despliegue del conector (no verificado).

Lo que no hay que asumir es que “como no hay Integration Service, uso GSuite”: las actividades modernas de GSuite también necesitan una conexión de Integration Service, salvo el camino del Scope clásico descrito en H4.

### H10 · Adjuntos XML/PDF: reglas de manejo que el robot debería cumplir

- **Nunca parsear el XML en el robot.** El robot de UiPath no necesita la clave para encolar; `/ingest` es quien parsea con el parser endurecido de `wires` (R1, sin DOCTYPE/ENTITY, límite de 2 MiB). Si el robot parsea para sacar la clave, abre XXE en el proceso del robot. Si lo hace igual, debe usar `XmlReaderSettings` con `DtdProcessing = Prohibit` y `XmlResolver = null`.
- **Validar por contenido, no por extensión.** XML: bytes que empiezan con `<?xml`/BOM y parsean; PDF: magic `%PDF-`. Descartar ejecutables, HTML y `.zip` (o archivarlos como “no soportado”).
- **Sanear el nombre.** El nombre del adjunto lo controla el remitente: puede traer `..\`, `:`, acentos o nombres larguísimos. El robot debe generar su propio nombre (`<messageId>-<sha256>.<ext>`) y no confiar en el que viene.
- **Carpeta única por mensaje** y `Auto rename` o `Replace`, nunca el default `Don't replace` en `%TEMP%`.
- **Vida del archivo vs cola:** si el robot encola y procesa después, el archivo tiene que sobrevivir reintentos y cambios de máquina. Opciones: subirlo a un bucket de Orchestrator o almacenamiento durable y poner la ruta en el elemento de cola, o guardar solo `messageId`/adjunto y volver a bajarlo en el performer antes de `/ingest`. `%TEMP%` no es duradero.
- **XML y PDF del mismo comprobante:** si el correo trae los dos, procesar el XML como documento y adjuntar el PDF como artefacto, no crear un segundo documento por el PDF. Si el PDF no tiene XML, va a la ruta de extracción con confianza (0.9) del agente.
- **Reconciliación:** `AttachmentCount` esperado contra archivos bajados; si no coincide, excepción de negocio con explicación, no reintento ciego.

## Riesgos

| # | Severidad | Riesgo | Señal temprana |
| --- | --- | --- | --- |
| R1 | Alta | Usar la app pública de UiPath y otorgar `mail.google.com` + calendario + settings: acceso total al buzón de la pyme, incluido borrado permanente | El consentimiento de Google muestra “leer, enviar, borrar” todo el correo |
| R2 | Alta | Token OAuth vencido o revocado (app externa en estado Testing: refresh token de 7 días; cambio de contraseña; 6 meses sin uso; límite de 100 refresh tokens) y el robot queda parado | `invalid_grant` repetido en los logs; corridas que fallan siempre en la primera actividad de Gmail |
| R3 | Alta | Scopes restringidos (`gmail.readonly`/`modify`) exigen verificación de Google para apps externas públicas; la pyme no puede completarla | Consentimiento bloqueado o advertencia de app no verificada en cada corrida |
| R4 | Alta | Marcar leído/etiquetar antes de que `/ingest` confirme: el correo desaparece del universo de ingesta y la factura se pierde hasta el plazo | Correos leídos sin documento asociado |
| R5 | Alta | `is:unread` + marcar leído durante la paginación: se saltean mensajes | Backlog que no baja aunque el robot “procesó todo” |
| R6 | Alta | Colisión de `Reference` por nombre de adjunto o por referencia no única en la cola: dos adjuntos distintos se pisan o se procesa el archivo viejo | Dos elementos con la misma Reference; un XML que no coincide con su correo |
| R7 | Alta | Path traversal / nombre malicioso al guardar el adjunto con el nombre que manda el remitente | Archivos escritos fuera de la carpeta temporal |
| R8 | Media-Alta | Adjunto enorme (base64 dentro de JSON de 12 MB, timeout de 120 s, PDF de cientos de MB): OOM o `Response content too large` | Timeouts y errores de memoria en la actividad de descarga |
| R9 | Media-Alta | XXE si el robot parsea el XML con defaults de .NET | Entidades externas, DOCTYPE en el log |
| R10 | Media-Alta | Dependencia de una sola conexión OAuth creada por una persona: si esa persona se va o revoca el token, se cae toda la ingesta | “Connection unavailable” en Orchestrator |
| R11 | Media | Falta la etiqueta `Cuadra/Procesado` o la conexión no puede aplicarla y el correo se reprocesa cada hora | La misma factura como duplicado una y otra vez |
| R12 | Media | El conector no está disponible y el “fallback” a GSuite tampoco funciona (porque también requiere Integration Service) | Ni Integration Service ni el Scope pueden autenticar |
| R13 | Media | Token en disco local (`token.json` / `credentials.json`) en la máquina del robot | Archivos de Google en el perfil del robot, fuera de Orchestrator |
| R14 | Media | El límite de 12 MB y el timeout de 120 s de Integration Service no están en el diseño del robot | Facturas grandes que siempre fallan con la misma excepción |
| R15 | Media | Consumo de Integration Service en Community (créditos/llamadas) no está presupuestado | Consumo mensual sin dueño ni alerta |
| R16 | Baja-Media | Mime/extensiones: XML mayúscula, adjunto inline sin nombre, PDF dentro de ZIP | `AttachmentCount` mayor que archivos bajados |
| R17 | Baja | Ruido de imágenes inline de firma si no se filtra por MIME/nombre | Decenas de archivos por correo |

## Propuestas

### P0 · Decidir el scope antes de escribir el robot

1. **Adoptar la opción de mínimo privilegio:** `openid` + `userinfo.email` + `gmail.readonly` para la etapa de lectura. Si el negocio exige marcar leído y etiquetar, usar `gmail.modify` **solo** en una conexión dedicada, sin ninguna actividad de envío en el proyecto, y documentar que `modify` habilita envío.
2. **Nunca `mail.google.com`, calendar ni gmail.settings.basic** en `wires`. Si se usa Integration Service, crear la conexión con **Bring your own OAuth 2.0 app** y una allowlist de scopes, no con la app pública de UiPath. Si no hay app propia, tratar la app pública como modo demo, no producción.
3. **Preferir Google Workspace interno o service account con delegación** cuando la pyme tenga Workspace: evita la verificación de apps externas y el refresh token de 7 días. Para Gmail personal, planificar la verificación o aceptar re-consentimiento semanal y detectarlo como excepción de sistema con aviso.

### P0 · Cursor y deduplicación

4. **Cursor por etiqueta, no por no leído:** `label:Facturas -label:Cuadra/Procesado`, paginar todo, guardar el snapshot de ids y recién después procesar.
5. **Clave de idempotencia por las cuatro capas de H7.** En Orchestrator: `Unique Reference` activado y `Reference = gmail:<messageId>:<sha256 corto>` (o el `attachmentId` si se expone). En `wires`: recibo `(tenant, fuente, message_id, attachment_id/sha256)` como propone el informe 30.
6. **Etiqueta solo en estado terminal:** éxito, duplicado o excepción de negocio. Excepción de sistema deja el correo sin etiquetar para el reintento. Si un mensaje tiene varios adjuntos, la etiqueta se aplica cuando todos sus elementos están terminales; si no, se puede perder un adjunto.
7. **Marcar leído y etiquetar en un solo `modify` por mensaje**, si se puede: menos llamadas y menos ventanas de estado inconsistente. Si la etiqueta falla después de un ingest exitoso, registrar `label_pending` y reintentar la etiqueta, no reingestar.

### P0 · Adjuntos y límites

8. **Carpeta durable y única por mensaje**, nombre generado por el robot (`<messageId>-<sha256>.<ext>`), `Auto rename`, y limpieza al quedar terminal. Si la cola procesa en otra máquina, subir el artefacto a Orchestrator Storage Bucket (o equivalente) antes de encolar, o volver a bajarlo en el performer.
9. **Tope por tipo:** XML ≤ 2 MiB (alineado con `safe-parse`), PDF ≤ 8 MB (deja margen al límite práctico de 12 MB de Integration Service, que cuenta el base64), y `smaller:` en la consulta de Gmail para no listar mensajes gigantes. Toda excepción por tamaño es de negocio: se archiva con explicación, no se reintenta.
10. **Allowlist MIME + magic bytes**, `Exclude inline attachments = False` solo si se filtra por `*.xml|*.pdf` (y variantes de mayúsculas), y reconciliación de `AttachmentCount`. ZIP y otros formatos: archivar como no soportado.
11. **El robot no parsea XML.** La clave y la validación son de `/ingest`. Si el robot igual necesita la clave para la cola, usar un parser endurecido y documentarlo.

### P0 · Fallback si el conector no está

12. **Preflight en el tenant, en este orden:** (a) Integration Service → Connectors → buscar Gmail; (b) Orchestrator → Connections → Add connection; (c) permisos de carpeta del robot; (d) políticas de Automation Ops; (e) consentimiento de Google. Registrar el resultado en el runbook.
13. **Si el conector no está o no se puede autenticar:** usar `Google Workspace Scope` (Windows) con las actividades modernas adentro, app OAuth **propia** de tipo Desktop o service account, credenciales en asset de Orchestrator y `Connection Data Store Location = Orchestrator`. Asumir las limitaciones de H4: sin triggers (no hacen falta), refresh solo al correr y reautenticación manual si expira.
14. **Si tampoco se puede OAuth:** modo degradado explícito: un puente de archivos (Google Apps Script o Power Automate con el conector Gmail, o una persona) deja los XML/PDF en una carpeta vigilada; el robot procesa la carpeta. Se registra `sourceMode = drop`, se alerta y se documenta que no es el flujo normal. Nada de automatizar la UI web de Gmail: frágil, con 2FA y fuera de los términos razonables.
15. **Nunca hacer fallback a la ingesta por MCP** ni a `mail.google.com` “porque es lo que anda”. Si el único camino que funciona pide scopes totales, es una decisión consciente de la pyme, no un default del robot.

### P1 · Robustez y operación

16. **Taxonomía de errores:** autenticación vencida (sistema, requiere intervención), 429/5xx de Gmail (sistema, reintento con backoff), adjunto gigante o malformado (negocio, archivar), correo sin adjuntos (negocio, archivar), duplicado (negocio, cerrar sin reintentar), fallo de etiqueta post-ingesta (sistema de etiquetado, no reingestar).
17. **Preflight de etiquetas:** asegurar que `Facturas`, `Cuadra/Procesado` y `Cuadra/Excepcion` existen antes de la corrida; crearlas si hace falta. Una etiqueta inexistente no debe hacer fallar el ingest ya hecho.
18. **Métricas:** correos listados, adjuntos por tipo y bytes, duplicados, descartados por tamaño/MIME, latencia de etiquetado, fallos de auth, modo de origen (`integration-service` / `scope` / `drop`). La métrica del spec es “Llamadas MCP de UiPath por día”; esta es otra y no se mezcla.
19. **Pruebas:** mailbox de prueba con XML+PDF, dos adjuntos homónimos, PDF inline sin nombre, ZIP, XML con DOCTYPE, archivo de 3 MiB, nombre con `..\`, correo reenviado, corrida concurrente. Unitarias con dobles de Gmail; nunca Gmail real en CI.
20. **Runbook:** token vencido, conector no disponible, etiqueta faltante, adjunto rechazado, duplicado y “correo marcado sin documento” (la consulta de reconciliación).

## Qué no verifiqué

- **Tenant real:** no hay tenant, credenciales ni robot; no comprobé si el conector Gmail aparece en Community, ni qué tipos de autenticación ofrece el tenant, ni si la conexión es visible para el robot desatendido.
- **Ejecución de las actividades:** no abrí Studio ni corrí `Get Email List`, `Download Email Attachments`, `Mark Email as Read/Unread` ni `Apply Gmail Labels`. Todo lo que digo de su comportamiento sale de la documentación, no de una prueba.
- **Versión 2.6.0:** la documentación es la última; el `project.json` fija `UiPath.GSuite.Activities [2.6.0]`. No verifiqué qué actividades, propiedades o variantes de conexión existen exactamente en 2.6.0 (el batching, por ejemplo, es desde 2.6.21).
- **Comportamiento fino de `Download Email Attachments`:** sensibilidad a mayúsculas del filtro de nombre, qué hace con un adjunto inline sin nombre, si sanea el nombre del remitente o si puede escribir fuera de `Destination path`, y si carga el adjunto entero en memoria antes de escribirlo. Lo trato como riesgo a probar.
- **Tamaño máximo real de mensaje/adjunto de Gmail API:** no encontré un número único y oficial para la API; los límites del producto Gmail dependen del admin de Workspace.
- **Semántica exacta de `ReceivedDateTime`:** no sé si viene de `internalDate` (confiable) o del header `Date` (controlado por el remitente). Para el plazo hay que verificarlo.
- **`attachmentId`:** la tabla de propiedades de `GmailMessage` no lo expone; no verifiqué si el objeto real lo tiene por otra vía.
- **Refresh token de 7 días con la app pública de UiPath:** el dato de Google es para apps externas en Testing; no verifiqué cómo lo maneja la conexión de UiPath ni qué pasa con la app pública.
- **Verificación de Google:** no verifiqué el estado de la app, ni si la pyme tiene Workspace, ni si el admin permite los scopes restringidos.
- **Consumo de Integration Service en Community:** más allá del límite de 12 MB y 120 s, no verifiqué si las llamadas consumen créditos, cuántas, ni si hay un tope mensual.
- **IMAP como fallback:** no verifiqué si `UiPath.Mail.Activities` puede autenticarse contra Gmail IMAP con OAuth hoy, ni si el admin de la pyme lo habilita. Lo menciono solo como opción a evaluar.
- **Puente de archivos / Power Automate:** no lo probé; no verifiqué licencias ni disponibilidad del conector Gmail en Power Automate.
- **Cola de Orchestrator:** no verifiqué el límite exacto de tamaño de un elemento de cola ni la UI de “Unique Reference”; por eso la propuesta es no poner bytes en la cola.
- **No toqué ningún otro archivo.** Este informe es el único artefacto escrito por esta tarea.
