# 33 · Configuración y entorno

- **Fecha:** 2026-12-13
- **Modo:** revisión de solo lectura (no se editó código ni configuración; el único archivo escrito es este informe)
- **Repo:** `wires` (`C:\Users\solan\Documents\Personal\Hacks\wires`)
- **Spec de referencia:** `spec-bot-rpa.md` (Cuadra / wires)
- **Alcance:** contrato de variables de entorno, defaults, validación al arranque, `.env.example`, separación demo/real, puerto de la consola, ruta de logs de Power Automate Desktop, configuración del modelo y ambiente de Hacienda. El inventario de secretos y su rotación está en `17-secrets-handling.md`; la frontera sandbox/producción como dato del modelo, en `25-sandbox-vs-production-boundary.md`.

## Contexto

`wires` es hoy un monorepo TypeScript en fase de diseño con un runtime **offline** para demo y pruebas: stores en memoria, puertos falsos de Hacienda y ningún cliente real de Gmail, UiPath, Power Automate ni modelo (`packages/wires-core/src/offline-runtime.ts:24-28`). En ese estado, "configuración" casi no existe: la única variable de entorno leída en todo el repo es el puerto de la consola.

Eso es cómodo para la demo, pero esconde una decisión que conviene tomar ahora: cuando se conecte el primer servicio real (Hacienda sandbox, Gmail, PAD o un modelo), cada valor que hoy es un `default` en código va a competir con un valor de entorno, un asset de Orchestrator o un archivo local. Sin un contrato único, esos valores terminan hardcodeados en varios lugares, con defaults que parecen reales. Este informe fija qué variables hacen falta, cuáles son seguras por defecto, cómo se validan al arrancar y cómo se distingue una corrida de demo de una con datos reales.

## Hallazgos

### H1 · Una sola variable de entorno en todo el repo

Evidencia: `apps/wires-console/src/server.ts:90`.

```ts
await startServer(Number(process.env["WIRES_CONSOLE_PORT"] ?? DEFAULT_PORT));
```

Es el único `process.env` del código TypeScript. No hay `dotenv`, ni `--env-file` en ningún script, ni un módulo de configuración (`package.json:16-26`, `apps/wires-console/package.json:6-10`). El CI tampoco define variables: instala, tipa y prueba sin entorno (`.github/workflows/ci.yml:46-53`).

Todo lo demás es constante o argumento de función: el host `127.0.0.1` y el puerto `8790` (`server.ts:13-14`), el `tenantId`, la cédula de la pyme y el consecutivo (`offline-runtime.ts:91-95`), la lista de fixtures sembrados (`seed.ts:4-8`), las rutas de los fixtures del agente y de la demo (`apps/wires-agent/src/main.ts:7-10`, `apps/wires-console/src/demo.ts:10-13`), el `flowId`/`proposalId`/archivo de resultado de PAD (`apps/wires-pad-bridge/src/url.ts:11-15`) y la ruta del resultado (`apps/wires-pad-bridge/src/launch.ts:39`).

Consecuencia: no existe "el conjunto de variables que wires necesita"; existe una y el resto está por definir. La lista de la sección de propuestas es, por eso, un contrato propuesto, no un inventario.

### H2 · `WIRES_CONSOLE_PORT` no se valida y no está documentado

Evidencia: `apps/wires-console/src/server.ts:16,80,90`; `apps/wires-console/src/http-utils.ts:48-62`; `README.md:27,45`.

`Number(...)` acepta cualquier cosa:

| Valor | Resultado con `Number()` | Qué pasa hoy |
| --- | --- | --- |
| sin definir | `8790` | correcto |
| `"8791"` | `8791` | correcto |
| `" 8791 "` | `8791` | acepta espacios en silencio |
| `""` | `0` | puerto efímero; el log dice `:0` y nadie sabe dónde escuchar |
| `"8790.5"` | `8790.5` | error de puerto, no de configuración |
| `"abc"` | `NaN` | `server.listen` falla con `ERR_SOCKET_BAD_PORT` y stack trace |
| `"-1"` / `"70000"` | fuera de rango | falla tarde, con error crudo |
| `"8790"` ya ocupado | — | `EADDRINUSE` sin mensaje de configuración |

No hay chequeo de entero ni de rango 1-65535, no se maneja el error de `listen` y no se usa `server.address()` para reportar el puerto real. La variable tampoco aparece en el README (que solo dice `127.0.0.1:8790`) ni en ningún documento.

Lo positivo: el **host no es configurable**; está fijo en `127.0.0.1` (`server.ts:13`) y además cada request se rechaza si no viene de loopback (`http-utils.ts:58-62`). Eso es el default correcto y no hay que abrirlo sin autenticación.

### H3 · No hay `.env.example` y el `.gitignore` actual impide versionarlo con ese nombre

Evidencia: `.gitignore:6-11`; verificado con `git check-ignore --no-index -v`:

```text
.gitignore:8:.env.*	.env.example
.gitignore:7:.env	.env
.gitignore:8:.env.*	.env.local
```

`.env.example` está ignorado por la regla `.env.*`; `env.example` no. No existe ningún archivo de ejemplo en el repo (ni `.env.example`, ni `env.example`, ni un README de variables). Por lo tanto no hay un contrato escrito de nombres, obligatoriedad, defaults ni qué variable es secreta.

`17-secrets-handling.md` ya propuso crear `.env.example` y agregar `!.env.example` (H3, P0-3). Este informe lo confirma y agrega el resto del contrato: no alcanza con crear el archivo si el `.gitignore` lo va a seguir bloqueando, y no alcanza con listar secretos: hay que listar también las variables operativas.

### H4 · El ambiente de Hacienda no existe como configuración

Evidencia: `docs/wires/adr/0004-salida-hacienda-outbox-sandbox.md:11,16-17`; `packages/wires-core/src/offline-runtime.ts:112-116`; `docs/wires/seguridad.md:80`.

La ADR 0004 exige que "el ambiente de destino debe ser configuración visible, no un valor por defecto silencioso". Hoy no hay `WIRES_HACIENDA_ENV`, ni `HACIENDA_ENVIRONMENT`, ni endpoint, ni host, ni un adaptador real: el puerto de estado de Hacienda es un fake que devuelve `aceptada` (`offline-runtime.ts:112-116`). La ausencia de cliente hace que el default actual sea seguro por omisión, pero no hay nada que falle cerrado cuando se agregue uno.

Tampoco hay lista de hosts permitidos ni guardia de loopback para el cliente de Hacienda, a diferencia del patrón de `factura-ci` de Quimera que rechaza destinos no loopback. El único control es documental (ADR 0004) y la estructura del agente, que no tiene herramienta para enviar (`25-sandbox-vs-production-boundary.md` H4).

### H5 · Credenciales: requisitos documentados, nombres y cargador ausentes

Evidencia: `rpa/uipath/CuadraIngesta/README.md:105-109`; `rpa/power-automate/RegistrarCompra/README.md:30`; `.gitignore:6-11`; `docs/wires/adr/0007-datos-reales-gitignored.md:11`.

Los README de RPA ya fijan la política correcta: credenciales de Gmail y token de `/ingest` en assets de Orchestrator o conexión OAuth, nunca en `project.json`, `Config.xlsx`, argumentos ni logs; PAD recibe solo identificadores. Pero del lado TypeScript no hay un solo nombre de variable, ni un cargador, ni una bóveda. `redact.ts` existe para tapar un DSN, pero no hay configuración que lo use.

Para el robot de UiPath la configuración no son variables de entorno sino el `Config.xlsx` de REFramework y los assets de Orchestrator (`CuadraIngesta/README.md:39,84-86,90-103`). `Data/Config.xlsx` no está en `.gitignore` (lo señaló `17-secrets-handling.md` H3), así que la separación "config no sensible en Excel, secretos en assets" depende de disciplina, no de un control.

### H6 · El modelo no tiene configuración y `modeloUsado` es texto libre

Evidencia: `apps/wires-agent/src/model.ts:5-29`; `apps/wires-agent/src/main.ts:18`; `packages/wires-core/src/offline-runtime.ts:203`; `packages/core/src/schemas/proposal.ts:36`; `evals/wires/metrics.md:29`.

El puerto `ModelPort` está bien definido, pero el único adaptador es `DeterministicMockModel`. No hay nombre de modelo, URL base, API key, timeout, tokens máximos ni temperatura configurados en ningún lado. La propuesta guarda `modeloUsado` como string libre (`ProposalSchema`), y el runtime offline escribe `"reglas-deterministas-offline"` (`offline-runtime.ts:203`). `metrics.md:29` reconoce que falta el log de `MODEL_CALL` para poder medir costo.

Dos consecuencias de configuración: (1) cuando llegue el adaptador real, si lee variables ad hoc (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `WIRES_MODEL_API_KEY`, ...) el contrato se fragmenta; (2) si `modeloUsado` se completa a mano en lugar de tomarlo del adaptador, la auditoría puede decir un modelo distinto del que corrió. `modeloUsado` no forma parte de `ProposalContentSchema` (`proposal.ts:45-55`), lo cual es correcto para el hash de aprobación, pero obliga a que la procedencia se registre aparte y con exactitud.

### H7 · La ruta de logs de PAD y la configuración de Power Automate son solo documentación

Evidencia: `rpa/power-automate/RegistrarCompra/README.md:21-30,36-42,84-89`; `apps/wires-pad-bridge/src/url.ts:11-15,25-42`; `apps/wires-pad-bridge/src/launch.ts:17-30,39-51`.

El README documenta las rutas:

- logs de corrida de Power Automate: `%LOCALAPPDATA%\Microsoft\Power Automate Desktop\Console\Scripts\[Flow ID]\Runs\[Run ID]`;
- log propio del flujo: `rpa/power-automate/out/logs/<PropuestaId>.log`;
- entrada y resultado bajo `rpa/power-automate/out/` (gitignored).

El código, en cambio, no conoce ninguna de esas rutas: `readPadResult(filePath)` recibe la ruta del que llama, y `buildPadUrl` recibe `flowId`, `proposalId` y `resultFile`. No hay variable para el `flowId`, para el environment de Power Automate, para el directorio de salida ni para la ruta del libro de compras. El paquete no tiene entrypoint (`apps/wires-pad-bridge/package.json` solo define `typecheck`), así que hoy nada las resuelve.

Riesgo específico de Windows: `%LOCALAPPDATA%` depende del usuario. El flujo atendido corre en la sesión de la persona de la pyme; si `wires` corre como servicio u otro usuario, la ruta de logs y la carpeta `out/` no coinciden. La configuración tiene que resolver el perfil correcto y fallar claro si no existe.

### H8 · Demo y real comparten código, puerto y UI sin marca visible

Evidencia: `apps/wires-console/src/server.ts:17`; `apps/wires-console/src/seed.ts:4-8,21-31`; `apps/wires-console/src/cli.ts:1-10`; `apps/wires-console/public/index.html:757-800`; `packages/wires-core/src/offline-runtime.ts:24-28,73-88`.

La consola **siempre** arranca con `createSeededRuntime()`: tres facturas sintéticas sembradas en memoria (`seed.ts:4-8`). No hay un modo alternativo, ni un cartel en la UI que diga "datos de demostración", ni un campo en la API que declare el modo. El comentario "NO es producción" vive en el código (`offline-runtime.ts:24-28`), no donde lo ve el usuario.

Además, como el store es en memoria, las aprobaciones desaparecen al reiniciar el proceso: aceptable en demo, inaceptable en un modo real. Y la API de decisión acepta cualquier `actor` de texto libre, sin autenticación (`apps/wires-console/src/api.ts:92-128`), así que una aprobación de demo y una real son indistinguibles en los datos.

Hoy el default es seguro porque no existe un runtime real. El día que exista, la separación dependerá de qué constructor se llame en el código, no de una variable validada: un error de despliegue podría sembrar datos de demo sobre la base real o, al revés, apuntar la demo a datos reales.

### H9 · Defaults silenciosos que parecen configuración real

Evidencia: `packages/wires-core/src/offline-runtime.ts:90-95,191`; `packages/wires-core/src/rules/r3-receptor.ts:6-14`.

`createOfflineRuntime()` define:

```ts
const tenantId = options.tenantId ?? "11111111-1111-4111-8111-111111111111";
const pymeCedula = options.pymeCedula ?? "310123456";
const numeroConsecutivoReceptor =
  options.numeroConsecutivoReceptor ?? "PENDIENTE-CONFIG-PYME";
```

Los tres son válidos sintácticamente, así que nada los rechaza:

- `pymeCedula` alimenta R3. Con el default, R3 compara contra un contribuyente inventado: puede rechazar todas las facturas legítimas o, peor, aceptar como "receptor es la pyme" una factura de otra entidad que casualmente tenga esa cédula. Nunca falla con "no configurada" (`r3-receptor.ts:8-10` solo cubre el caso inválido).
- `numeroConsecutivoReceptor` entra al borrador del Mensaje Receptor (`offline-runtime.ts:191`) y por lo tanto al hash aprobado: una persona podría aprobar un mensaje que Hacienda va a rechazar por consecutivo inválido.
- `tenantId` fijo hace que dos instalaciones compartan tenant por defecto, lo que debilita la unicidad `(tenant_id, clave)` y la cadena de auditoría si comparten base.

Un default está bien en demo y tests; en un modo real estos tres valores deben ser obligatorios.

### H10 · No hay validación al arranque; los errores llegan tarde y crudos

Evidencia: `apps/wires-console/src/server.ts:67-77,90`; `packages/wires-core/src/offline-runtime.ts:90-97`.

No hay módulo que valide la configuración antes de levantar nada. La consola solo convierte el puerto; el MCP, el agente y el puente no tienen configuración. `createOfflineRuntime` acepta cualquier string. Un valor inválido se descubre en el request número N (por ejemplo, R3 por documento) en lugar de al arrancar.

El manejador de errores HTTP devuelve `err.message` al cliente (`server.ts:71-75`). Con un runtime real, un error de configuración (DSN, ruta, token) puede terminar en la respuesta HTTP, que es exactamente lo que `redact.ts` intenta evitar. Un error de configuración debe imprimirse una vez en stderr, redactado, y terminar el proceso con código distinto de cero.

### H11 · Sin precedencia ni separación entre secreto y no-secreto

Evidencia: `package.json:16-26`; `apps/wires-console/src/server.ts:90`; `17-secrets-handling.md` H6.

No está definido de dónde sale cada valor: ¿variable de entorno, asset de Orchestrator, llavero del SO, `.env` local, argumento CLI, `Config.xlsx`? Tampoco hay una regla de precedencia. Y no hay distinción formal entre:

- **secreto** (API key del modelo, PIN de Hacienda, token de `/ingest`, token de UiPath, `p12`): nunca se loguea, nunca va por URL ni argumento, se redacta en errores;
- **operativo** (puerto, rutas, nombre de modelo, ambiente, tenant, cédula): se puede mostrar, pero no todos son inocuos; la cédula y el correo son datos personales y también se enmascaran en logs (informe 08).

Sin esa distinción, cualquier módulo que lea `process.env` completo y lo herede a subprocesos MCP filtra de más (`17-secrets-handling.md` H6; `18-mcp-authorization.md` R9).

### H12 · Lo positivo que hay que conservar

- La consola escucha **solo loopback** y el host no es configurable (`server.ts:13`; `http-utils.ts:48-62`).
- El camino por defecto es **100 % offline y determinista**: sin red, sin credenciales, sin costo (`offline-runtime.ts:24-28`; `demo.ts:4-8`).
- El comando de la consola por defecto es la demo, no el servidor (`apps/wires-console/src/cli.ts:1-10`).
- El agente no tiene herramienta para aprobar, enviar a Hacienda ni lanzar PAD: ninguna configuración puede darle una capacidad que no existe (`25-sandbox-vs-production-boundary.md` H4).
- `.gitignore` ya bloquea `.env`, `.env.*`, `*.p12`, `*.pem`, `*.key` (`.gitignore:6-11`).
- Los README de UiPath y PAD prohíben secretos en `project.json`, `Config.xlsx`, argumentos, logs y URL.
- El CI no tiene secretos ni `.env`.

## Riesgos

| # | Riesgo | Impacto | Probabilidad | Evidencia |
| --- | --- | --- | --- | --- |
| C-01 | `WIRES_CONSOLE_PORT` inválido (`abc`, `""`, fuera de rango) rompe el arranque con stack trace o abre un puerto efímero sin avisar | Medio | Alta | H2 |
| C-02 | El contrato de variables nunca se comparte porque `.env.example` sigue gitignored | Medio | Alta | H3 |
| C-03 | Un despliegue olvida `pymeCedula`/`tenantId`/consecutivo y usa los placeholders; R3 valida contra una pyme inventada y el Mensaje Receptor sale inválido | Alto | Media | H9 |
| C-04 | Al agregar Hacienda real, el host/ambiente se hardcodea o se defaulta a producción | Alto | Media | H4; 25 |
| C-05 | Se opera con datos reales en modo demo (o se siembran sintéticos sobre la base real); aprobaciones indistinguibles y borradas al reiniciar | Alto | Media | H8 |
| C-06 | Un secreto del agente se hereda a subprocesos MCP o se imprime en un error de configuración | Alto | Media | H11; 17 |
| C-07 | `modeloUsado` no coincide con el modelo configurado; no hay timeout ni log de `MODEL_CALL` | Medio | Alta | H6 |
| C-08 | La ruta de logs/out de PAD no coincide con el perfil del usuario que corre el flujo; la auditoría no encuentra el run | Medio | Media | H7 |
| C-09 | Un error de configuración llega al cliente HTTP con el valor en claro | Medio | Media | H10 |
| C-10 | Sin store Postgres configurado, la consola pierde aprobaciones al reiniciar | Medio | Alta | H8 |

## Propuestas

### P0 · Contrato mínimo antes de conectar el primer servicio real

1. **Un módulo único de configuración**, con Zod (ya es dependencia de `@wires/core`), que se parsee una sola vez al arranque y devuelva un objeto tipado. Nada de `process.env[...]` disperso: el único punto de lectura es ese módulo. Cada proceso (consola, MCP, agente, puente, outbox) declara su subconjunto.
2. **Reglas de validación uniformes:**
   - string vacío = variable ausente (nunca se toma como default);
   - enums exactos y normalizados para ambiente y proveedor;
   - puerto entero entre 1 y 65535 (rechazar `0`, `NaN`, negativos y flotantes); al escuchar, reportar `server.address()` y manejar `EADDRINUSE`;
   - rutas resueltas a absolutas; los certificados y archivos obligatorios deben existir al arranque;
   - cédula normalizada con `normalizeCrIdentification`; si devuelve `null`, no arranca;
   - un valor desconocido de un enum o un obligatorio ausente → mensaje a stderr con **nombre de variable y regla**, nunca el valor, y salida con código `2` (distinto del `3` de pausa por revisión humana y del `1` de un fallo no clasificado);
   - ninguna variable `WIRES_*` desconocida rompe el arranque; se avisa una vez (para detectar typos sin bloquear la migración).
3. **`.env.example` versionado**, con nombres, comentarios y **cero valores**. Para que git lo vea: renombrarlo `env.example` o agregar `!.env.example` después de `.env.*` en `.gitignore`. Precedencia documentada: CLI explícito > entorno del proceso > `.env` (solo desarrollo, cargado con `process.loadEnvFile()` de Node 22 o `--env-file`) > default. En producción no se carga `.env` implícitamente.
4. **Guardia de ambiente de Hacienda** (lado configuración de la ADR 0004 y de `25` P1/P6): `WIRES_HACIENDA_ENV=sandbox|production`, obligatoria cuando se selecciona un adaptador real; `sandbox` es el default del adaptador; `production` exige además `WIRES_HACIENDA_ALLOW_PRODUCTION=1` y credenciales de producción. El host de producción no se define en código de desarrollo/test. Al arrancar se imprime el ambiente resuelto (no secreto), y un valor desconocido o ausente con adaptador real no arranca.
5. **`WIRES_MODE=demo|real`** (default `demo`):
   - `demo` fuerza el runtime offline con fixtures sembrados, stores en memoria y puertos falsos; rechaza credenciales reales de Hacienda, PAD y base de datos; la consola muestra un cartel persistente "Datos sintéticos de demostración", la API devuelve `mode: "demo"` y los eventos de auditoría lo registran;
   - `real` no siembra nada y exige `WIRES_DATABASE_URL`, `WIRES_TENANT_ID`, `WIRES_PYME_CEDULA`, `WIRES_NUMERO_CONSECUTIVO_RECEPTOR` y un ambiente de Hacienda explícito; la consola muestra tenant y ambiente;
   - `demo` + credenciales reales, o `real` + seed, se rechazan al arranque.
6. **Sin placeholders fuera de demo/tests.** `pymeCedula`, `tenantId` y `numeroConsecutivoReceptor` pasan a ser obligatorios en `real`; los defaults actuales quedan solo dentro del runtime de demo, y R3 distingue "no configurada" de "no coincide".

Tabla inicial del contrato (nombres a fijar en un ADR; los ya usados en informes anteriores se marcan):

| Variable | Consumidor | ¿Obligatoria? | Default seguro | ¿Secreta? |
| --- | --- | --- | --- | --- |
| `WIRES_MODE` | todos | sí | `demo` | no |
| `WIRES_HACIENDA_ENV` (`07`, `25`) | outbox/worker | sí con adaptador real | `sandbox` | no |
| `WIRES_HACIENDA_ALLOW_PRODUCTION` | outbox | solo para producción | ausente | no |
| `WIRES_HACIENDA_SANDBOX_E2E` (`25`) | suite E2E | no | ausente (off) | no |
| `WIRES_HACIENDA_P12_PATH` / `WIRES_HACIENDA_PIN` (`17`) | outbox | sí en real | — | PIN sí |
| `WIRES_DATABASE_URL` (`17` propone `DATABASE_URL`) | consola, MCP, outbox | sí en real | — | sí (contraseña) |
| `WIRES_TENANT_ID` (`07` usa `WIRES_DB_URL`/`WIRES_TENANT_ID`) | consola, ingesta, MCP | sí en real | uuid de demo | no |
| `WIRES_PYME_CEDULA` | R3 | sí en real | cédula de demo | no (dato personal: enmascarar) |
| `WIRES_NUMERO_CONSECUTIVO_RECEPTOR` | Mensaje Receptor | sí en real | — | no |
| `WIRES_CONSOLE_PORT` | consola | no | `8790` | no |
| `WIRES_MODEL_PROVIDER` / `WIRES_MODEL_NAME` / `WIRES_MODEL_BASE_URL` | agente | sí con modelo real | mock determinista | no |
| `WIRES_MODEL_API_KEY` (`17`) | agente | sí con modelo real | — | sí |
| `WIRES_MODEL_TIMEOUT_MS` | agente | no | p. ej. `30000` | no |
| `WIRES_PAD_FLOW_ID` / `WIRES_PAD_ENVIRONMENT_ID` | puente | sí para lanzar | — | no |
| `WIRES_PAD_OUT_DIR` | puente | no | `rpa/power-automate/out` | no |
| `WIRES_PAD_LOGS_DIR` | puente/consola | no | `%LOCALAPPDATA%\Microsoft\Power Automate Desktop\Console\Scripts` | no |
| `WIRES_PAD_BOOK_PATH` | PAD | no | — | no |
| `WIRES_INGEST_BASE_URL` / `WIRES_INGEST_TOKEN` (`17`) | robot UiPath | sí | — | token sí |
| `WIRES_UIPATH_MCP_TOKEN` (`17`) | agente | sí si usa MCP UiPath | — | sí |

Nota: el nombre del DSN está hoy inconsistente entre informes (`DATABASE_URL` en `17`, `WIRES_DB_URL` en `07`). Conviene un solo nombre con prefijo `WIRES_` para no chocar con otras herramientas.

### P1 · Endurecimiento al conectar servicios

7. **Entorno mínimo por proceso** al lanzar subprocesos MCP por stdio: allowlist explícita, no `process.env` completo (`17` P1-9; `18` R9).
8. **Redacción en el borde de los errores de configuración:** usar `redactAuditText` (mejorado según `17` P0-4) antes de imprimir o devolver cualquier error; nunca responder un error de configuración por HTTP.
9. **Rutas de PAD en un solo lugar** (`resolvePadPaths()`), con chequeo de existencia y mensaje claro; documentar que el `%LOCALAPPDATA%` relevante es el del usuario que corre el flujo atendido, y que si `wires` corre como otro usuario/servicio hay que configurarlo explícitamente. Incluir la ruta resuelta en el runbook.
10. **Procedencia del modelo:** el adaptador reporta su identidad (`provider`, `model`, versión) y `modeloUsado` se toma de ahí, no de una constante; se registra un evento `MODEL_CALL` con modelo, tokens y latencia (métrica de `metrics.md`), y se snapshotea la configuración por corrida para que un cambio a mitad de lote no mezcle modelos.
11. **Pruebas de configuración:** tabla de valores válidos/inválidos por variable; un test que afirme que ningún valor secreto aparece en el mensaje de error; un test que afirme que `WIRES_MODE=demo` no puede construir adaptadores reales; un test que afirme que el host de producción no está configurado en CI.

### P2 · Operación

12. Documentar por ambiente dónde vive cada valor: desarrollo local (`.env` gitignored o llavero del SO), CI (secretos del CI), RPA (assets de Orchestrator / `Config.xlsx` sin secretos), producción (bóveda o gestor de secretos). Ver `17` P1-8.
13. Un comando `wires config` (o `pnpm config:check`) que imprima la configuración resuelta con secretos enmascarados y salga con código `2` si falta un obligatorio. Sirve como chequeo previo del despliegue y como evidencia en el runbook.
14. Rotación y dueño por credencial: ver `17` P1-11.

## Qué no verifiqué

- No ejecuté pruebas ni levanté la consola: la tarea es de solo lectura y no se instalaron dependencias. El comportamiento de `Number("")`, `Number("abc")` y `server.listen(NaN)` lo inferí de la semántica de JavaScript/Node, no lo reproduje.
- No probé el arranque con `WIRES_CONSOLE_PORT` inválido ni con el puerto ocupado.
- No verifiqué ningún tenant real: assets de Orchestrator, Integration Service, OAuth de Gmail, MCP de UiPath, proveedor del modelo, sandbox de Hacienda ni instalación de Power Automate Desktop.
- No verifiqué la ruta real de logs de PAD en esta máquina ni en la de la pyme; solo leí la que documenta el README.
- No verifiqué los nombres exactos de parámetros de la URL `ms-powerautomate:` (los define Microsoft y el README los deja abiertos) ni el comportamiento del diálogo de confirmación.
- No verifiqué qué variables soporta hoy `@dojocoding/hacienda-sdk` 0.13.0 para elegir ambiente, ni si el sandbox usa credenciales distintas de producción.
- No leí todos los informes de la ola de punta a punta: leí completos `17` y `25`; las referencias a `06`, `07`, `08` y `18` son de segunda mano (grep o citas dentro de otros informes).
- No revisé el JavaScript completo de `index.html` (solo el encabezado y la estructura visible); la ausencia de un cartel de demo la afirmo sobre lo leído.
- El repo cambió durante la revisión (apareció `README.md` y se agregaron informes mientras trabajaba); los hallazgos reflejan los archivos leídos en este momento.
- No edité código ni configuración: escribí únicamente este informe.
