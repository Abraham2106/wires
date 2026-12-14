# 41 · Contrato de URL y lanzamiento del puente PAD

- **Repo:** wires · **Fecha:** 2026-12-13
- **Tipo:** informe de solo lectura (no se ejecutó código ni se modificó código o configuración; el único artefacto es este informe)
- **Tema:** `apps/wires-pad-bridge/src/url.ts` y `apps/wires-pad-bridge/src/launch.ts`: contrato de la URL `ms-powerautomate:`, codificación, validación de argumentos, guard de plataforma, inyección de comandos en `cmd /c start`, dry-run y qué falta para probarlo en Windows real.

## Contexto

`apps/wires-pad-bridge` ya existe en este checkout (en el informe 21 todavía no existía). Tiene dos fuentes y un solo test:

- `src/url.ts`: `PadLaunchArgs { flowId, proposalId, resultFile }`, `buildPadUrl()` y `assertPadLaunchAllowed(platform)`.
- `src/launch.ts`: `launchPad(args, { platform?, dryRun? })`, más `readPadResult(filePath)`.
- `tests/url.test.ts`: cubre la URL, la codificación y el guard de plataforma. No hay `launch.test.ts`.
- `package.json`: solo declara `typecheck`; la suite la corre el `vitest` de la raíz (`vitest.config.ts:8-11` incluye `apps/**/tests/**/*.test.ts`).

La intención del diseño está en el ADR 0005 (`docs/wires/adr/0005-power-automate-url-dialogo.md:7-11`), en la spec (`spec-bot-rpa.md`, flujo 4) y en el informe 21, que ya había advertido que la URL ilustrativa del README no coincidía con la de Microsoft. Este informe revisa ahora la implementación concreta contra la documentación vigente de Microsoft Learn (*Run desktop flows via URL or desktop shortcuts*, actualizado 2026-11-23), que confirma el contrato:

- La URL es `ms-powerautomate:/console/flow/run` y **exige `workflowId` o `workflowName`**; `environmentId` es opcional. "The command is neglected if you don't specify either the flow ID or flow name."
- Los argumentos del flujo van en `inputArguments`, como JSON con las comillas escapadas (o URL-encoded si se lanza desde un navegador). Solo admite entradas Text, Numeric y Boolean.
- Si faltan entradas del flujo en `inputArguments`, la consola **las pide por pantalla** durante la corrida.
- `runId` (GUID) nombra la carpeta de logs; `autologin=true` evita el login interactivo.
- Solo corre un flujo atendido a la vez; si uno ya corre, la invocación **no lo vuelve a correr**.
- Por defecto PAD pide confirmación; se puede desactivar en ajustes o por registro.
- La fuente que lanza la URL puede limitar el largo máximo de caracteres; si se pasa, el flujo falla.

No hay ningún import de `launchPad`, `buildPadUrl` o `readPadResult` fuera de la app (grep sobre el repo): el puente todavía no está cableado al resto del pipeline.

## Hallazgos

### H1 · La URL no cumple el contrato documentado: no lleva `workflowId` ni `workflowName`

`url.ts:17` usa el prefijo correcto (`ms-powerautomate:/console/flow/run`), pero `url.ts:26-30` arma `flowId`, `proposalId` y `resultFile` como parámetros sueltos. Microsoft documenta `workflowId` o `workflowName` (y opcionalmente `environmentId`); `flowId` no es un nombre documentado, y `proposalId`/`resultFile` no son parámetros de la URL de PAD.

Consecuencia documentada: si no hay `workflowId`/`workflowName`, el comando se ignora. Es decir, la URL actual puede abrir PAD y no lanzar nada, o abrir el diálogo equivocado. Además, sin `environmentId` PAD usa el entorno seleccionado en la consola, así que un flujo que no esté en ese entorno no se encuentra (o se lanza el homónimo de otro entorno si se usara `workflowName`).

El test fija esta URL como expectativa dorada (`tests/url.test.ts:13-15`), así que seguirá en verde aunque el contrato sea incorrecto: verifica la implementación contra sí misma, no contra PAD.

### H2 · Falta `inputArguments`: los argumentos de negocio no entran al flujo por el camino documentado

`proposalId` y `resultFile` viajan como query params de nivel superior. PAD no los documenta como entradas: lo documentado es `inputArguments={"NombreExterno": valor, ...}`, con los nombres externos definidos en el flujo. Si el flujo `RegistrarCompra` tiene entradas, la consola las va a pedir por pantalla (una interacción más por corrida y la oportunidad de que dos corridas usen rutas distintas); si no las tiene, los valores simplemente no llegan.

Esto también choca con el ADR 0005 ("un solo argumento: el id de la propuesta"): el id puede ser el único argumento **de negocio**, pero debe viajar dentro de `inputArguments`, no como parámetro homónimo suelto. Los nombres tampoco están unificados en el repo: el README del flujo usa `PropuestaId`/`flowId` (`rpa/power-automate/RegistrarCompra/README.md:37`), el código usa `proposalId`/`flowId`. Tres grafías para lo mismo es una fuente de error silencioso.

### H3 · Codificación: correcta para query string, insuficiente para `cmd` y sin límites

`url.ts:37` usa `encodeURIComponent`, que sí neutraliza los delimitadores de query (`&`, `=`, `?`, `#`, `+`) y las barras invertidas de las rutas Windows (`%5C`). El test de round-trip con `new URL` (`tests/url.test.ts:29-34`) comprueba eso correctamente.

Pero:

- `encodeURIComponent` deja sin codificar `! ' ( ) * ~ - _ .`; dentro de una URL entre comillas no rompen la sintaxis, pero no hay garantía de que el parser de PAD las acepte igual.
- Un string con un surrogate suelto hace que `encodeURIComponent` lance `URIError` crudo, no un error de dominio.
- No hay límite de largo. Microsoft advierte que la fuente puede limitar caracteres y que el flujo falla si se pasa. Un `resultFile` con una ruta larga de Windows más el resto de la URL puede acercarse al límite de `cmd` (8191) o al de `ShellExecute`.
- La validación usa `value.trim()` pero se codifica el valor original: `"  x  "` pasa y viaja con espacios; solo se rechaza el valor totalmente en blanco (`url.ts:34-37`). Es inconsistente validar una forma y enviar otra.

### H4 · La validación de argumentos es superficial

`buildPadUrl` solo rechaza vacío/solo-espacios (`url.ts:34-36`). No valida:

- tipo en runtime (un valor no-string revienta en `.trim()` con `TypeError`, no con `ERR_PAD_ARG_REQUIRED`);
- caracteres de control (NUL, CR/LF) ni surrogates sueltos;
- formato: `workflowId` es GUID, `proposalId` es UUID, `resultFile` debería ser ruta absoluta (hoy acepta relativa, UNC o cualquier cosa);
- largo máximo de cada campo o de la URL completa.

`assertPadLaunchAllowed` (`url.ts:52-55`) solo mira la plataforma: no comprueba que PAD esté instalado, que el esquema `ms-powerautomate:` esté registrado ni que la sesión sea interactiva. Y `launchPad` puede saltarse el guard pasando `platform: "win32"` desde Linux (`launch.ts:19-22`), lo cual es útil para tests pero es un pie de banco en producción.

El orden también importa: `launchPad` valida plataforma antes que argumentos (`launch.ts:21-23`); en un host no-Windows, argumentos inválidos se reportan como `ERR_PAD_WINDOWS_ONLY`, no como `ERR_PAD_ARG_REQUIRED`.

### H5 · `cmd /c start` y la expansión de `%`: fragilidad real aunque hoy no haya inyección directa

`launch.ts:28`:

```ts
await exec(`cmd /c start "" "${url.replace(/"/g, "%22")}"`);
```

- `exec` de Node siempre corre a través de un shell; en Windows eso es `cmd.exe /d /s /c`, y encima el comando invoca otro `cmd /c`. Son dos pasadas de parseo.
- Hoy **no hay inyección directa** porque `encodeURIComponent` codifica `" & | < > ^` y también `%` como `%25`: ningún metacaracter de `cmd` aparece crudo. Pero la seguridad depende por completo de que `buildPadUrl` siga siendo el único origen de la URL y siga codificando; `launchPad` confía en eso, no lo impone.
- `url.replace(/"/g, "%22")` es un escapado a mano: hoy es código muerto (el encoder nunca produce `"`), y si algún día la URL trae una comilla literal la cambia por `%22`, alterando el significado de la URL en vez de protegerla.
- El problema más sutil es `%`: la URL codificada está llena de secuencias `%XX`. `cmd` expande `%VAR%`; cualquier par de `%` que encierre un nombre de variable existente se sustituye, y el comportamiento con nombres indefinidos difiere entre línea de comandos y batch (no verificado acá). Con dos `cmd` anidados, la URL que recibe PAD podría no ser la que devolvió `launchPad`, en silencio. Esto hay que probarlo en Windows antes de confiar en el método.
- `start` además interpreta el primer argumento entre comillas como título; el `""` está bien puesto, pero es una convención más que hay que mantener a mano.

La propia documentación de Microsoft ofrece caminos sin `cmd`: invocar `PAD.Console.Host.exe` con la URL como argumento (MSI) o `powershell.exe -Command "Start-Process \"<url>\""` (Store).

### H6 · `launched: true` no prueba que PAD haya corrido nada

`exec` resuelve cuando `cmd`/`start` termina con código 0; `start` vuelve antes de que PAD muestre el diálogo o arranque el flujo. Si el flujo ya está corriendo, Microsoft documenta que la URL no lo vuelve a correr; aun así `start` puede salir 0. Si el protocolo no está registrado o PAD está cerrado, el código de salida y el diálogo son inciertos (no verificados). `launched` significa como mucho "se despachó la URL", no "corrió el flujo"; convendría llamarlo `dispatched`/`invoked`.

Tampoco hay timeout, `windowsHide: true`, ni mapeo de errores: un rechazo de `exec` llega crudo (con `stdout`/`stderr`), y `launchPad` no produce un código de dominio tipo `ERR_PAD_LAUNCH_FAILED`. Sin `runId` en la URL, tampoco hay forma determinista de correlacionar la corrida con su carpeta de logs (`Runs\<Run ID>`).

### H7 · El dry-run no es "usable en CI" como dice el comentario

El comentario de `launch.ts:15` afirma que `dryRun` sirve en CI. Pero el guard de plataforma corre antes de mirar `dryRun` (`launch.ts:21-26`), y el CI de este repo ejecuta los tests en `ubuntu-latest` (`ci.yml:26,53`); el job de Windows solo instala y hace typecheck (`ci.yml:106-129`). En Linux, `launchPad(args, { dryRun: true })` lanza `ERR_PAD_WINDOWS_ONLY` salvo que el llamador inyecte `platform: "win32"`. O el dry-run debe saltear el guard (no abre nada), o el comentario debe decir que hay que pasar la plataforma explícita.

### H8 · `launch.ts` no tiene tests y el test de URL congela un contrato no verificado

No hay `launch.test.ts`: no se prueba el dry-run, ni el orden de validaciones, ni el comando que se ejecuta, ni `readPadResult`. El único test (`tests/url.test.ts`) valida la URL actual contra sí misma y el round-trip de codificación, no la compatibilidad con el manejador de PAD. Tampoco hay inyección del ejecutor (`exec` está importado y usado directo), así que probar el camino real exigiría mockear `node:child_process`.

### H9 · `readPadResult` no valida el esquema ni mapea errores

`launch.ts:39-51`:

- `JSON.parse` puede lanzar `SyntaxError` crudo (archivo parcial o corrupto) en vez de `ERR_PAD_RESULT_INVALID`.
- Un array pasa el chequeo `typeof === "object"`, porque solo se descarta `null`.
- `ok` queda `false` por defecto y `runId`/`error` quedan `null` si faltan o tienen otro tipo: un objeto `{}` se acepta como resultado válido.
- No hay límite de tamaño ni lectura atómica: PAD puede estar escribiendo el archivo mientras se lee (ya señalado como riesgo en el informe 21).

## Riesgos

| # | Riesgo | Disparador | Impacto |
| --- | --- | --- | --- |
| R1 | La URL se ignora y no corre ningún flujo | Falta `workflowId`/`workflowName` (H1) | Alto: la cola queda colgada sin corrida |
| R2 | El flujo pide entradas por pantalla o usa rutas distintas | Falta `inputArguments` (H2) | Alto: error humano y resultados cruzados |
| R3 | Los argumentos no llegan o llegan con otro nombre | `proposalId` vs `PropuestaId` vs entrada real del flujo | Alto: se escribe la fila equivocada o ninguna |
| R4 | URL corrupta por expansión de `%` en `cmd` | URL con muchas secuencias `%XX` y dos `cmd` anidados | Medio: argumentos alterados en silencio (no verificado) |
| R5 | Inyección de comandos | Cambio futuro del encoder, reutilización de `launchPad` con una URL ya armada o validación relajada | Alto impacto, baja probabilidad actual |
| R6 | Falso positivo de lanzamiento | `launched: true` con PAD cerrado, URL ignorada o flujo ya corriendo | Medio: se cierra/registra sin corrida real |
| R7 | URL truncada | Ruta de resultado larga + límite de `cmd`/ShellExecute | Medio: se lee otro archivo o falla el flujo |
| R8 | Errores mal clasificados | `TypeError`/`URIError`/`ExecException` crudos | Medio: excepción de negocio tratada como sistema o al revés |
| R9 | Dry-run sin cobertura en CI | Guard antes de `dryRun` + CI Linux (H7) | Bajo/Medio: la lógica Windows no se ejercita |
| R10 | Resultado parcial o JSON inválido aceptado | Lectura durante escritura, objeto vacío | Medio: falso negativo o cierre con datos incompletos |
| R11 | Corrida no atribuible | Sin `runId` en la URL y sin binding previo | Medio: no se puede probar qué corrida escribió la fila (ver informe 21, H4) |

## Propuestas

Ordenadas por prioridad; P1-P3 son bloqueantes para que el puente sirva en Windows.

### P1 · Alinear la URL con el contrato documentado

- Prefijo `ms-powerautomate:/console/flow/run` (ya está).
- `workflowId=<GUID>` (preferido sobre `workflowName`, que es ambiguo entre entornos) y `environmentId=<ENV>` opcional según despliegue.
- `inputArguments=<JSON>` con los nombres externos exactos del flujo, y `runId=<GUID>` generado por el puente para correlacionar logs.
- Actualizar en el mismo cambio el README de `RegistrarCompra`, `url.ts`, los tests y el ADR para que haya una sola fuente de verdad de los nombres.

### P2 · Resolver `inputArguments` con el flujo real, no a mano

`JSON.stringify({ PropuestaId: proposalId, RutaResultado: resultFile, ... })` y luego la codificación que corresponda. Ojo: Microsoft muestra JSON con comillas escapadas por backslash para la línea de comandos, y pide URL-encoding para el navegador; qué forma espera el protocol handler cuando se invoca con `start` no está documentado y hay que probarlo en Windows. Sumar `runKey` (GUID) como entrada técnica de correlación, como propone el informe 21 (P2), y no meter rutas absolutas en la URL si el flujo puede derivarlas de un archivo de entrada por corrida.

### P3 · Sacar `cmd` del camino de lanzamiento

Preferencias:

1. `execFile`/`spawn` con array de argumentos y `shell: false`, invocando directamente lo que documenta Microsoft: `PAD.Console.Host.exe "<url>"` (MSI) o `powershell.exe -Command "Start-Process \"<url>\""` (Store).
2. `explorer.exe "<url>"` o `rundll32.exe url.dll,FileProtocolHandler "<url>"` como lanzadores de protocolo sin shell.
3. Si se insiste en `start`, usar `cmd.exe /d /s /c` con argumentos en array y una allowlist estricta de la URL; nunca interpolar strings armados fuera de la propia función y nunca reemplazar comillas a mano.

### P4 · Endurecer la validación

- Chequear tipos en runtime y que el valor sea string.
- `trim()` antes de validar y de codificar (una sola representación).
- Largo máximo por campo y de la URL completa.
- Rechazar caracteres de control y surrogates sueltos con un código de dominio.
- Validar formato: `workflowId` GUID, `proposalId` UUID, `resultFile` absoluto (o eliminarlo de la URL).
- Mantener el guard de plataforma solo para el lanzamiento real, no para `buildPadUrl`.

### P5 · Dry-run multiplataforma y tests de `launch.ts`

Que `dryRun: true` saltee el guard de plataforma (no abre nada) y devuelva `{ url, launched: false }` en cualquier host. Inyectar el ejecutor (`(command, args) => Promise<void>`) o exponer una dependencia inyectable para poder verificar, sin mockear módulos, que se llama exactamente con la URL esperada y sin shell. Agregar `launch.test.ts` con: dry-run en linux, plataforma no-Windows sin dry-run, argumentos inválidos, y el argv exacto del camino real.

### P6 · Taxonomía de errores y semántica del resultado

- `ERR_PAD_LAUNCH_FAILED` envolviendo el error del ejecutor, con `cause`.
- Timeout del proceso de lanzamiento y `windowsHide: true`.
- Renombrar `launched` a `dispatched` (o documentar que solo significa eso).
- Registrar `runId` y la ruta esperada de logs/resultado antes de lanzar, y distinguir "no iniciado" de "iniciado sin resultado".

### P7 · Validar el resultado con esquema

`readPadResult` debería: leer con límite de tamaño, parsear con un esquema (Zod o chequeo manual completo), rechazar arrays, mapear `SyntaxError` a `ERR_PAD_RESULT_INVALID` con `cause`, y exigir los campos mínimos (`runId`, estado, `terminadoEn`) en vez de aceptar `{}`.

### P8 · Tests de casos límite

- Payloads de inyección (`"`, `&`, `|`, `^`, `%`, `\n`, `\r`) verificando que el ejecutor recibe la URL exacta y que nunca hay shell.
- URL con emojis/ñ/tildes (UTF-8 percent-encoded) y espacios.
- URL larga (límite).
- Valor no-string en runtime y surrogate suelto.
- `readPadResult` con JSON inválido, array, `{}`, campos de tipo incorrecto y archivo grande.

### P9 · Prueba en Windows real (lo que falta)

Con una máquina Windows con PAD instalado y sesión iniciada:

1. Crear un flujo de prueba con entradas Text (una por cada argumento) que las registre en un log propio.
2. Invocar primero la URL desde la ventana Ejecutar de Windows, comparando lo que recibe el flujo con lo que devuelve `buildPadUrl` (así se aísla el contrato del código Node).
3. Repetir desde Node con `start`, con `PAD.Console.Host.exe` directo y con `Start-Process` (Store), y comparar los tres.
4. Verificar qué forma de `inputArguments` acepta cada camino (JSON escapado vs URL-encoded) y si acepta parámetros desconocidos como `flowId`/`proposalId` (para confirmar H1/H2 en vez de solo documentarlo).
5. Medir la URL con `%XX` a través de `cmd`: si PAD recibe la URL intacta o mutada (H5).
6. Probar con PAD cerrado, con el protocolo no registrado, con un flujo ya corriendo, cancelando el diálogo, y con un `resultFile` en ruta larga.
7. Verificar el código de salida de `start` en cada caso y si se crea `Runs\<runId>`.
8. Probar con nombres no-ASCII, espacios y `&` en los valores.
9. Confirmar que todo corre en la misma sesión interactiva del usuario (no como servicio/sesión 0).

## Qué no verifiqué

- No ejecuté código, tests, typecheck ni `pnpm`: este informe es solo lectura de fuentes y documentación.
- No hay Power Automate Desktop instalado/usado en este entorno: no probé el protocol handler, ni el diálogo, ni el flujo `RegistrarCompra`.
- No verifiqué si PAD acepta `flowId` como alias de `workflowId` ni si mapea parámetros de query desconocidos a entradas del flujo; lo único documentado es `workflowId`/`workflowName` e `inputArguments`.
- No verifiqué empíricamente la expansión de `%` por `cmd` (ni el doble `cmd` que arma Node): el riesgo R4 queda como hipótesis a probar en Windows.
- No verifiqué qué forma exacta de `inputArguments` espera el protocol handler invocado con `start` (JSON escapado vs URL-encoded).
- No verifiqué los límites reales de longitud de `ShellExecute`/protocol handler, ni el comportamiento de `start` cuando el protocolo no existe (código de salida, diálogo).
- No verifiqué el encoding no-ASCII de punta a punta en PAD.
- No revisé los consumidores de `launchPad` (no hay imports fuera de la app según grep) ni el resto del pipeline (Hacienda, cola, core).
- No revisé la versión de PAD instalada en la máquina de la pyme, ni si es MSI o Store (Microsoft documenta rutas distintas para cada una).
- No audité quién llamaría a `readPadResult` ni cómo se clasifican sus errores aguas arriba.
