# 44 · Estado real del proyecto UiPath (`CuadraIngesta`)

Fecha: 14 dic 2026 · Repo: `wires` · Alcance: solo lectura (sin editar código, sin instalar, sin tocar git)

## Contexto

El tema es el proyecto UiPath de ingesta: qué hay hoy en `rpa/uipath/CuadraIngesta/`, qué falta para poder abrirlo y correrlo en Studio, si tiene REFramework, cola y disparador, y si el endpoint `POST /ingest` que el robot necesita existe y con qué contrato HTTP.

Método: lectura de los archivos del repo (código, docs y ADR), parseo del `project.json` con Node, y búsqueda de todo lo que exponga HTTP o ingesta. No se abrió UiPath Studio ni se accedió a un tenant de Orchestrator.

## Veredicto en una línea

**No es ejecutable.** Hoy `CuadraIngesta` es un README de diseño más un `project.json` de referencia que apunta a un `Main.xaml` que no existe; no hay esqueleto REFramework, la cola y el disparador son solo prosa, y `/ingest` no existe como endpoint HTTP (la ingesta es una función de biblioteca en `wires-core`).

## Qué hay y qué no

| Pieza | Estado | Evidencia |
| --- | --- | --- |
| `README.md` del robot | Existe y es el documento más completo: flujo, cola, argumentos, excepciones | `rpa/uipath/CuadraIngesta/README.md` (115 líneas) |
| `project.json` | Existe y es JSON válido (verificado con Node) | `rpa/uipath/CuadraIngesta/project.json:1-33` |
| `Main.xaml` | **Falta** | `project.json:5` lo declara como `main`; no hay ningún `.xaml` en el repo |
| REFramework (`Framework/*.xaml`, `Data/Config.xlsx`, `Tests/`) | **Falta** | El README dice que lo genera Studio: `README.md:78-86` |
| Cola de Orchestrator | Solo diseño, en prosa | `README.md:21-35`; no hay export ni definición de cola en el repo |
| Disparador por horario | Solo diseño, en prosa | `README.md:20` ("El horario exacto se configura en Orchestrator, no en el repo") |
| Proceso `WiresReprocesar` | **No existe** | Se describe en `docs/wires/adr/0006-uipath-ingesta-mcp-reproceso.md:11` y se usa en `docs/wires/runbook.md:92` |
| Endpoint `POST /ingest` | **No existe** como HTTP | Único servidor HTTP: `apps/wires-console/src/server.ts:21-66` (rutas `/`, `/api/documents`, `/api/audit`, POST de decisión/edición y 404) |
| Ingesta como biblioteca | Existe | `packages/wires-core/src/ingest.ts:49-84` (`IngestService`) |
| Herramienta MCP de ingesta | **No existe** | `apps/wires-mcp/src/tools.ts:31-93` lista 10 herramientas; ninguna ingiere |
| Config MCP de UiPath | **No existe** en el repo | Solo se describe en el ADR 0006 y en el runbook |
| Pruebas del robot | **No existen** | No hay `Tests/` ni `UiPath.Testing.Activities` en `project.json` |

## Hallazgos con evidencia

### H1 · El proyecto no se puede abrir y correr: falta el archivo de entrada

`project.json` declara `"main": "Main.xaml"` (`project.json:5`) y un `entryPoints` que también apunta a `Main.xaml` (`project.json:25-32`), pero `Main.xaml` no existe: no hay ningún `.xaml` en el repo (búsqueda global). Studio necesita ese archivo para compilar y ejecutar; el README mismo lo admite: "El robot todavía no existe: este README describe el diseño y `project.json` es un punto de partida" (`README.md:5`) y "`Main.xaml`: se crea en Studio a partir de la plantilla REFramework. En este repo no se escribe XAML a mano" (`README.md:85`).

### H2 · REFramework no está en el repo: está solo nombrado

El README afirma que el robot está "armado sobre **REFramework**" (`README.md:3`) y describe su inicialización (`README.md:39`), pero no hay plantilla, ni `Framework/`, ni `Config.xlsx`, ni mapeo del flujo a los cuatro estados (`Init`, `GetTransactionData`, `Process`, `End`). Tampoco separa **dispatcher** (leer Gmail y encolar) de **performer** (procesar la transacción): los pasos 2-3 del README encolan y el paso 4 procesa en el mismo bucle (`README.md:37-50`). Sin ese esqueleto no se puede revisar si el diseño es REFramework o un robot secuencial que usa la cola como almacenamiento.

### H3 · `project.json` no alcanza para las actividades que el propio flujo exige

Dependencias declaradas: solo `UiPath.GSuite.Activities [2.6.0]` y `UiPath.System.Activities [24.10.0]` (`project.json:11-14`). Con eso no se cubre lo que el README pide:

- **Llamar `POST /ingest`:** no hay `UiPath.WebAPI.Activities` (ni un `Invoke Code` documentado con `HttpClient`).
- **Leer `Data/Config.xlsx`:** REFramework lo hace con actividades de Excel y no está `UiPath.Excel.Activities`.
- **Calcular SHA-256 del adjunto:** no hay `UiPath.Cryptography.Activities` (ni hash por código documentado).
- **Test Cases de Studio:** no hay `UiPath.Testing.Activities`, aunque el spec las pide.

Además, el `entryPoints` declara `input: []` y `output: []` (`project.json:29-30`), mientras el README documenta 11 argumentos de entrada y 3 de salida (`README.md:90-103`).

### H4 · Detalles de `project.json` a normalizar en Studio

- `"projectProfile": "Developement"` (`project.json:22`): valor mal escrito; Studio lo normaliza o lo rechaza, no verificado.
- `"supportsPersistence": false` con `"isPausable": true` (`project.json:19-20`): contradictorio; la pausa real necesita persistencia.
- `"studioVersion": "24.10.0.0"` y `"schemaVersion": "4.0"` (`project.json:7-8`): un Studio de diciembre de 2026 probablemente migra el proyecto al abrirlo; no verificado.
- Las versiones exactas `[2.6.0]` y `[24.10.0]` deben existir en el feed del tenant; no verificado.

### H5 · La cola existe solo como documentación; en código solo hay una columna

`CuadraIngestaQueue` con `MaxRetry = 3` está únicamente en el README (`README.md:21-22`). En el repo no hay definición ni export de la cola de Orchestrator. Lo único implementado es la columna `uipath_queue_item_id` y su índice parcial en Postgres (`packages/wires-core/migrations/001_init.sql:63,93-94`) y el campo homónimo en `IngestRequest`/`DocumentRecord` (`packages/wires-core/src/ingest.ts:21`, `packages/wires-core/src/ports.ts:88`). Además, el camino de demo no pasa ese id: `ingestAndPropose` llama `ingestService.ingest({ tenantId, xml, fuente })` (`packages/wires-core/src/offline-runtime.ts:164`).

### H6 · Doble capa de reintentos y ciclo de vida del elemento sin cerrar

El README fija `MaxRetry = 3` en la cola (`README.md:21`) y "Orchestrator reintenta hasta 3 veces" (`README.md:49`), pero REFramework tiene su propio `MaxRetryNumber` en `Config.xlsx` y `RetryCurrentTransaction` (`README.md:53` menciona `InitAllSettings` y la config). Si ambas capas valen 3, un mismo adjunto se reintenta muchas más veces que 3.

Peor: el cierre del elemento es contradictorio. El README dice que un `2xx` de `/ingest` cierra como `Success` (`README.md:46-47`), mientras el runbook dice que se cierra como exitoso **solo** cuando el puente leyó el resultado OK de Power Automate y la fila quedó escrita (`docs/wires/runbook.md:108-112`), y el proceso diagrama el cierre al final de la cadena completa (`docs/wires/proceso.md:18-38`). No pueden ser verdaderas a la vez para el mismo elemento: o la cola es la transacción de ingesta, o es el seguimiento del negocio (que duraría días y choca con los reintentos y con el único robot).

### H7 · `POST /ingest` no existe como HTTP; el contrato real es el de una biblioteca XML-only

El único `http.createServer` de `apps/` es el de la consola (`apps/wires-console/src/server.ts:21`), que solo atiende `/`, `/api/documents`, `/api/audit`, `POST /api/proposals/:id/decision`, `POST /api/proposals/:id/edit` y 404 (`server.ts:27-66`). El servidor MCP no tiene herramienta de ingesta (`apps/wires-mcp/src/tools.ts:31-93`).

El contrato que sí existe es el de `IngestService`, no el que el robot asume:

```ts
// packages/wires-core/src/ingest.ts:17-34
IngestRequest  { tenantId, xml, fuente?, uipathQueueItemId?, artifactRef? }
IngestResult   { estado, documentId, clave, reglas, securityFlags, motivo?, reintentable? }
```

- Es **solo XML** (`xml: string`): no acepta PDF, archivo binario ni multipart.
- No recibe `gmailMessageId`, `xmlSha256` ni `clave` como entrada (los calcula/parsea), aunque el README del robot los supone en el contrato (`README.md:52-58`).
- No tiene autenticación: `tenantId` viene del llamador. La consola, en cambio, exige loopback y Host/Origin loopback (`apps/wires-console/src/http-utils.ts:48-89`).
- Los estados de salida son los de `DocumentEstado` (`packages/wires-core/src/ports.ts:65-73`): `RECIBIDO`, `EN_REVISION`, `EXCEPCION`, `DUPLICADO`, `ARCHIVADO`, `APROBADO`, `EJECUTADO`, `ERROR`. El mapeo a códigos HTTP (200/409/422/429/5xx) no está definido en ningún lado.

El único camino real de ingesta hoy es de biblioteca: `offline-runtime.ts:164` y la consola sembrando 3 XML sintéticos (`apps/wires-console/src/seed.ts:22-29`). El README raíz lo reconoce: Gmail desde UiPath está "Diseñado pero **no implementado**" (`README.md:32-35`), y `docs/wires/proceso.md:5` dice que nada del flujo está implementado.

### H8 · Deriva de nombres entre proceso, cola, etiqueta y documentación

El robot es `CuadraIngesta`, la cola `CuadraIngestaQueue` y la etiqueta `Cuadra/Procesado` (`README.md:21,97`), mientras el ADR habla de `WiresIngesta` y `WiresReprocesar` (`docs/wires/adr/0006-uipath-ingesta-mcp-reproceso.md:11`), el runbook de `WiresReprocesar` (`docs/wires/runbook.md:92`) y el spec original de `CuadraReprocesar`. Quien siga el runbook no encuentra el proceso ni la cola.

### H9 · `WiresReprocesar` y el MCP de UiPath son diseño, no artefactos

El ADR 0006 está en estado "Propuesto (diseño; aún no implementado)" (`0006-...:3`). No hay proceso publicado, ni paquete, ni configuración del MCP de UiPath en el repo. El runbook presenta el reproceso como procedimiento operativo (`runbook.md:89-96`), pero la herramienta que invoca no existe.

## Riesgos

| # | Riesgo | Severidad | Por qué |
| --- | --- | --- | --- |
| 1 | Presentar `CuadraIngesta` como "proyecto UiPath con REFramework" cuando es un manifiesto de referencia | Alta | Es exactamente lo que se quiere mostrar como evidencia RPA; sin `Main.xaml` no hay demo ni prueba que mostrar, y el README ya admite que el robot no existe |
| 2 | Doble capa de reintentos (cola × REFramework) | Alta | Una vez exista `/ingest`, multiplica llamadas y audita varias veces el mismo adjunto |
| 3 | Ciclo de vida del elemento de cola contradictorio | Alta | O el elemento queda `In Progress` días esperando aprobación humana, o se cierra antes de que la fila se escriba |
| 4 | Contrato robot ↔ `/ingest` incompatible | Alta | El robot manda archivo/PDF y metadatos; la biblioteca recibe solo XML y `tenantId` del cuerpo |
| 5 | `tenantId` desde el cuerpo del request | Alta | Un endpoint que confíe en eso permite escribir en otro tenant; el tenant debe salir del token del robot |
| 6 | Robot Serverless no alcanza un `/ingest` en `127.0.0.1` | Media | La consola hoy es solo loopback; exponer el endpoint a internet pide TLS y autenticación que no existen |
| 7 | Versiones de paquetes `[2.6.0]`/`[24.10.0]` no disponibles o viejas en el feed actual | Media | No verificado contra el tenant |
| 8 | Deriva de nombres (Cuadra/Wires) | Media | Rompe trazabilidad entre cola, proceso, asset, etiqueta y contador MCP |
| 9 | PDF sin XML no tiene camino en `/ingest` | Media | El diagrama manda el PDF al agente, pero el robot lo encola y lo manda a `/ingest` |

## Propuestas

Prioridad P0 (para que el proyecto sea verificable):

1. **Decidir qué es `CuadraIngesta` y hacerlo explícito.** O se genera una vez en Studio un proyecto REFramework real y se versionan `Main.xaml`, `Framework/`, `Data/Config.xlsx` y `Tests/`, o el README se declara "esqueleto de referencia" y se agrega un procedimiento de bootstrap (crear desde la galería, renombrar, copiar `project.json`). Criterio de aceptación: `Main.xaml` existe y el proyecto abre en Studio, o el README deja de presentarlo como proyecto.
2. **Implementar `/ingest` como HTTP real antes de tocar el robot.** Endpoint `POST /ingest` con bearer token, tenant derivado del token, límite de tamaño, y mapeo explícito de `IngestResult` a códigos: aceptado/`EN_REVISION` → 200; `DUPLICADO` → 409; `EXCEPCION`/`ARCHIVADO` → 422 con `reglas` y `motivo`; `ERROR` con `reintentable` → 503; `429` reservado para Hacienda/rate limit. Solo XML en esta versión; el PDF va por la ruta del agente. Criterio: un test de contrato HTTP con un XML sintético devuelve el mismo `documentId` que `IngestService`.
3. **Un solo ciclo de vida para el elemento de cola.** Elegir: cola = transacción de ingesta (se cierra con `/ingest` y el seguimiento posterior usa otra tabla) o cola = negocio (se cierra al final, y hay que resolver los días `In Progress`). Una sola capa de reintentos activa y backoff para `429`. Documentarlo en el README y en el runbook a la vez.

Prioridad P1:

4. **Completar `project.json`**: dependencias de Excel, WebAPI (o `Invoke Code` documentado), Cryptography y Testing; alinear `entryPoints` con los argumentos reales; corregir `Developement` y la combinación `isPausable`/`supportsPersistence`.
5. **Unificar nombres** (`WiresIngesta`/`WiresIngestaQueue`/`Wires/Procesado`/`WiresReprocesar`, o el juego Cuadra, pero uno solo) en README, ADR, runbook, proceso, cola y herramienta MCP.
6. **Publicar `WiresReprocesar` o sacarlo del runbook** hasta que exista. Una herramienta MCP de tipo UiPath se agrega sobre un proceso ya publicado; sin proceso no hay herramienta.

Prioridad P2:

7. **Documentar la configuración de Orchestrator como código** (export de cola, assets, trigger) en `rpa/uipath/` o en `docs/wires/`, en vez de solo prosa, para que la cola y el horario sean revisables.
8. **Tests del robot** con `UiPath.Testing.Activities` sobre un buzón de prueba y un `/ingest` local, tal como pide el spec.

## Qué no verifiqué

- No abrí el proyecto en UiPath Studio ni restauré paquetes: no hay Studio en esta máquina. Que Studio acepte o rechace `project.json` tal como está es una expectativa, no una observación.
- No verifiqué versiones disponibles en el feed de UiPath Community (`GSuite.Activities 2.6.0`, `System.Activities 24.10.0`, Excel/WebAPI/Crypto/Testing).
- No verifiqué el tenant de Orchestrator: cola, assets, trigger, robot desatendido, conexión de Gmail de Integration Service ni límite MCP.
- No corrí la suite de pruebas del repo ni la demo; este informe es de lectura.
- No toqué git (estado del árbol, rama ni historial), por indicación de la tarea.
- No revisé el lado de Power Automate (`rpa/power-automate/RegistrarCompra/README.md`) salvo como contexto: no es el tema.
