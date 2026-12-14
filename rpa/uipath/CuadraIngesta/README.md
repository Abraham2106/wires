# CuadraIngesta (robot de ingesta UiPath)

Robot desatendido de UiPath, armado sobre **REFramework** (Robotic Enterprise Framework), que trae las facturas electrónicas desde Gmail, las encola en Orchestrator con su plazo y llama a `POST /ingest` de wires.

> **Estado:** estructura y documentación inicial. El robot todavía no existe: este README describe el diseño y `project.json` es un punto de partida.
>
> **Aviso:** nada de esto constituye certificación oficial del Ministerio de Hacienda de Costa Rica ni de UiPath. Que el robot corra contra un simulador o un ambiente de pruebas no es aceptación fiscal.

## Qué hace

- Se dispara **por horario en Orchestrator**, no por MCP. (El servidor MCP de UiPath Community tiene un límite de 50 llamadas al día; la ingesta diaria no debe gastarlas.)
- Lee de Gmail los correos **no leídos** con la etiqueta `Facturas`. Primero con el conector de Gmail de Integration Service; si el tenant no lo permite, con las actividades de Gmail de `UiPath.GSuite.Activities`.
- Por cada adjunto **XML o PDF**: lo descarga, calcula su **SHA-256** y crea un **elemento de cola** con la referencia del correo, la fecha de recepción y el **plazo** calculado.
- Llama a `POST /ingest` de wires con el archivo y los metadatos mínimos.
- Según la respuesta, cierra el elemento como exitoso o como excepción de negocio, y deja el correo marcado como leído con la etiqueta `Cuadra/Procesado`.
- Separa **excepciones de negocio** (no se reintentan) de **excepciones de sistema** (se reintentan con límite).

## Disparador, cola y reintentos

- **Disparador:** *time trigger* de Orchestrator, cada hora en horario de oficina (por ejemplo, lunes a viernes de 08:00 a 18:00, hora de Costa Rica). El horario exacto se configura en Orchestrator, no en el repo.
- **Cola:** `CuadraIngestaQueue`, con **MaxRetry = 3**. Un elemento de cola por adjunto, no por correo.
- **Reference** del elemento: `<gmailMessageId>/<nombreDelAdjunto>` (o la clave de 50 dígitos cuando el XML ya la trae).
- **Plazo (`deadlineAt`):** se calcula con la lógica de días hábiles y feriados de Costa Rica que ya usa wires (la misma base que `checkBusinessDayDeadline` del SDK de Hacienda). El robot **no** mantiene su propia tabla de feriados.

### Contenido específico del elemento de cola (propuesta)

| Campo | Tipo | Ejemplo | Uso |
| --- | --- | --- | --- |
| `clave` | Texto | `5060...` (50 dígitos) o vacío | Idempotencia y detección de duplicados |
| `gmailMessageId` | Texto | id del mensaje | Trazabilidad correo → documento |
| `adjuntoNombre` | Texto | `FE-0001.xml` | Referencia y auditoría |
| `tipo` | Texto | `XML` o `PDF` | Ruta de procesamiento |
| `xmlSha256` | Texto | 64 hex | Integridad del archivo descargado |
| `recibidoEn` | Fecha/hora | ISO 8601 | Cálculo del plazo |
| `deadlineAt` | Fecha/hora | ISO 8601 | Orden de la bandeja y avisos |

## Flujo paso a paso

1. REFramework inicializa la configuración y la conexión con Orchestrator.
2. Obtiene los correos no leídos con la etiqueta `Facturas`.
3. Por cada adjunto XML o PDF:
   1. Descarga el adjunto a una carpeta temporal local.
   2. Calcula SHA-256 y arma el elemento de cola con `deadlineAt`.
   3. Agrega el elemento a la cola.
4. Envía cada XML según el [contrato HTTP de ingesta](../../../docs/wires/ingest.md). Deriva los PDF sin XML a revisión manual.
5. Clasifica la transacción por HTTP y por el campo estado. Solo EN_REVISION representa una entrada nueva sin excepciones.
6. Marca el correo como procesado cuando todos sus adjuntos tienen resultado definitivo. Conserva los pendientes si se agotan los reintentos.

## Excepciones de negocio vs. de sistema

| Caso | Tipo | Qué hace el robot | ¿Reintenta? |
| --- | --- | --- | --- |
| Regla R1 a R8 rota (XML mal formado, firma inválida, receptor ajeno, totales, etc.) | Negocio | Cierra como `Business Exception`, etiqueta el correo y registra el motivo | No |
| Clave duplicada (R4 / `200 DUPLICADO`) | Negocio | Marca duplicado y cierra | No |
| PDF sin XML | Negocio | Cierra para revisión humana | No |
| Gmail caído, timeout, `429` o `5xx` de wires/Hacienda | Sistema | `System Exception`; Orchestrator reintenta | Sí, máximo 3 |
| Token o credencial vencida | Sistema | Falla, avisa y deja el correo sin procesar | Sí, pero requiere intervención |
| Power Automate cerrado | — | No aplica a este robot (es la salida, no la ingesta) | — |

Después del tercer reintento el elemento queda `Failed`. Nunca se reintenta una excepción de negocio: una firma inválida no se arregla reintentando.

## Estructura esperada del proyecto UiPath

```text
rpa/uipath/CuadraIngesta/
├── project.json          # versionado en este repo; Studio lo completa y normaliza
├── Main.xaml             # se crea desde UiPath Studio con la plantilla REFramework
├── Framework/            # generado por REFramework (InitAllSettings.xaml, Process.xaml, ...)
├── Data/Config.xlsx      # generado por REFramework; nunca versionar credenciales
└── README.md             # este archivo
```

- **`project.json`:** se incluye como punto de partida mínimo. **Las versiones exactas de las dependencias se fijan desde UiPath Studio** (Manage Packages), que también agrega campos y ajustes propios de la versión de Studio instalada.
- **`Main.xaml`:** se crea en Studio a partir de la plantilla REFramework. En este repo no se escribe XAML a mano.
- **`Framework/` y `Data/Config.xlsx`:** los genera la plantilla. La configuración sensible va a assets de Orchestrator, no al Excel versionado.

## Argumentos

| Nombre | Dirección | Tipo | Obligatorio | Descripción |
| --- | --- | --- | --- | --- |
| `in_OrchestratorQueueName` | Entrada | Texto | Sí | Nombre de la cola (`CuadraIngestaQueue`) |
| `in_OrchestratorQueueFolder` | Entrada | Texto | No | Carpeta de Orchestrator donde vive la cola |
| `in_ConfigFile` | Entrada | Texto | Sí | Ruta de `Data/Config.xlsx` |
| `in_ConfigSheetName` | Entrada | Texto | No | Hoja de configuración (por defecto `Settings`) |
| `in_GmailLabel` | Entrada | Texto | No | Etiqueta de origen (por defecto `Facturas`) |
| `in_ProcessedLabel` | Entrada | Texto | No | Etiqueta final (por defecto `Cuadra/Procesado`) |
| `in_IngestBaseUrl` | Entrada | Texto | Sí | URL base de wires para `POST /ingest` (sin token) |
| `in_TenantId` | Entrada | Texto | Sí | Tenant de wires (se puede leer de un asset) |
| `in_DeadlineBusinessDays` | Entrada | Int32 | No | Días hábiles para responder (por defecto 8) |
| `out_ProcessedCount` | Salida | Int32 | No | Adjuntos procesados |
| `out_BusinessExceptionCount` | Salida | Int32 | No | Excepciones de negocio |
| `out_SystemExceptionCount` | Salida | Int32 | No | Excepciones de sistema |

## Configuración y secretos

- Las credenciales de Gmail viven en **assets de Orchestrator** (tipo credential) o en la conexión OAuth de Integration Service. **Nunca** en `project.json`, `Config.xlsx`, argumentos, logs ni en este repo.
- `project.json` y este README no contienen secretos ni datos personales.
- Los logs no deben imprimir el contenido completo del correo ni el token. Si se registra un identificador, se registra enmascarado.

## Límites conocidos

- El plan Community de UiPath tiene 1 tenant, 1 robot desatendido y un límite de 50 llamadas diarias al servidor MCP; por eso la ingesta va por horario y no por MCP.
- El robot solo **ingesta** documentos. La clasificación, la propuesta y la aprobación humana son de otras piezas de wires.
- No se declara certificación de Hacienda ni de UiPath por usar este robot o estas actividades.
