# 32 · Rutas de archivo en el puente PAD: `resultFile`, lectura del resultado y `cmd /c start`

- **Repo:** wires · **Fecha:** 2026-12-14
- **Tipo:** informe de solo lectura (no se modificó código ni configuración; el único artefacto escrito es este informe). Las únicas ejecuciones fueron sondas `node -e` en memoria y `icacls`/`Test-Path` de lectura.
- **Tema:** las rutas de archivo que maneja `apps/wires-pad-bridge`: `resultFile` dentro de la URL, lectura del archivo de resultado, path traversal, rutas UNC y de dispositivo, inyección en `cmd /c start`, permisos de escritura, y qué hay que validar antes de lanzar.
- **Relación con otros informes:** [41](../wave-01/41-pad-url-contract.md) cubre el contrato de la URL; [42](../wave-01/42-pad-result-and-logs.md) el resultado y los logs; [47](../wave-01/47-windows-runner-pad.md) lo testeable en CI; [21](../wave-01/21-power-automate-double-launch.md) el doble lanzamiento; [40](../wave-01/40-power-automate-flow.md) el flujo `RegistrarCompra`; [30](../wave-01/30-idempotency-keys.md) las claves de idempotencia; [03](../wave-02/03-review-apps.md) (H10) la revisión del paquete. Este informe no repite el contrato de estados ni la máquina de estados: se concentra en **qué se hace con los paths y qué puede escribir/leer el proceso con ellos**.

## Contexto

El puente es la frontera entre el sistema (que ya aprobó y mandó a Hacienda) y una aplicación de escritorio de Windows que corre con los permisos del usuario de la pyme. Hoy el paquete son dos módulos y dos tests:

- `apps/wires-pad-bridge/src/url.ts:11-15`: `PadLaunchArgs { flowId, proposalId, resultFile }`; `buildPadUrl()` (`:25-42`) y `assertPadLaunchAllowed()` (`:52-55`). La única validación de argumentos es "no vacío / no solo espacios" (`:34-36`) y la única transformación es `encodeURIComponent` (`:37`).
- `apps/wires-pad-bridge/src/launch.ts:24-44`: `launchPad()` exige `authorization.allowed` (`:32-34`), guarda de plataforma (`:35-36`), arma la URL (`:37`), y si no es dry-run ejecuta `exec(\`cmd /c start "" "${url.replace(/"/g, "%22")}"\`)` (`:42`).
- `apps/wires-pad-bridge/src/launch.ts:58-74`: `readPadResult(filePath)` hace `fs.readFile(filePath, "utf8")` + `JSON.parse` y devuelve `{ ok, runId, proposalId, contentHash, error }`. `assertPadResultMatches()` (`:80-94`) compara `proposalId` y, solo si el resultado lo trae no nulo, `contentHash`.
- `apps/wires-pad-bridge/tests/url.test.ts:13-15` congela una URL con `resultFile=C:\wires\resultados\propuesta-456.json`; `tests/launch.test.ts:40-93` prueba resultados bien formados y la correlación.
- `apps/wires-pad-bridge/package.json:6-8`: no hay entrypoint ni script de runtime; nada cablea el puente todavía.

Las rutas que participan del flujo (hoy solo documentadas, no implementadas en el puente):

```text
aprobación válida ──> puente escribe  rpa/power-automate/out/inbox/<PropuestaId>.json   (no hay código que lo haga)
puente ──buildPadUrl(resultFile)──> URL ms-powerautomate: ──> PAD ejecuta RegistrarCompra
flujo RegistrarCompra ──RutaEntrada (lee)──> fila aprobada
                      ──RutaLibroCompras (escribe)──> libro de compras
                      ──RutaResultado (escribe)──> out/results/<PropuestaId>.result.json
puente ──readPadResult(ruta)──> { ok, ... } ──assertPadResultMatches──> cerrar cola
```

El contrato documentado (`rpa/power-automate/RegistrarCompra/README.md:23-28`) declara `RutaEntrada`, `RutaResultado` y `RutaLibroCompras` como **entradas opcionales del flujo**, con defaults relativos (`rpa/power-automate/out/...`), y el `:30` afirma que "la URL y los argumentos... solo llevan identificadores". El ADR 0005:11 dice "un solo argumento: el id de la propuesta". El código, en cambio, mete `resultFile` (una ruta absoluta) en la URL. El resultado se sobrescribe por propuesta (`README.md:26-27,68`), no por corrida. La carpeta `rpa/power-automate/out/` está gitignored (`.gitignore:18`) y todavía no existe en este checkout (`Test-Path` → `False`).

## Hallazgos

### H1 · `resultFile` es una ruta libre de punta a punta, sin validación de forma ni de confinamiento

`buildPadUrl` solo rechaza el string vacío (`url.ts:34-36`). No exige ruta absoluta, no normaliza, no limita el largo, no rechaza UNC, dispositivo, ADS, nombres reservados, `%` ni caracteres de control. Los tests usan rutas absolutas cualesquiera (`C:\wires\...`, `C:\Resultados\...`) y las fijan como expectativa (`tests/url.test.ts:5-15,18-35`). `readPadResult(filePath)` recibe la ruta del llamador y tampoco la valida (`launch.ts:58-59`).

La consecuencia no es abstracta: la misma ruta que se codifica en la URL es la que PAD usa para **escribir** el resultado y la que el puente usa después para **leerlo**. Quien controle el llamador (o el valor de la propuesta del que se derive la ruta) controla escritura y lectura bajo la cuenta de Windows de la pyme.

### H2 · `encodeURIComponent` no impide path traversal: solo lo esconde

Sonda ejecutada en este entorno:

```text
encodeURIComponent("..\\..\\x")            -> "..%5C..%5Cx"
new URL(..."?resultFile=" + encoded)
  .searchParams.get("resultFile")          -> "..\\..\\x"
path.win32.normalize("C:\\out\\..\\x")      -> "C:\\x"
```

El `..` nunca se codifica, y el backslash solo se codifica hasta que el receptor (PAD / el handler del protocolo) lo decodifica. Cualquier validación que se haga sobre la URL armada y no sobre la ruta decodificada y normalizada es decorativa. Si en el futuro `resultFile` se deriva de `proposalId` (el README ya usa `inbox/<PropuestaId>.json`), un `proposalId` con `..\` sale de la carpeta esperada. Hoy `proposalId` también es un string libre (`url.ts:27-28`).

### H3 · Las rutas relativas se resuelven contra dos directorios de trabajo distintos

El README define defaults relativos (`rpa/power-automate/out/results/<PropuestaId>.result.json`, `README.md:26-27`) y el puente acepta relativas. PAD resuelve lo suyo contra su propio working directory (el proceso de la consola, no el repo), y el puente resuelve la lectura contra el cwd del proceso Node. El mismo string puede designar dos archivos distintos: el flujo escribe uno y el puente lee otro (o ninguno). El informe 40 ya lo señala (`reports/wave-01/40-power-automate-flow.md:173`). No hay ninguna comprobación de que escritor y lector resuelvan a la misma ruta canónica.

### H4 · UNC y rutas de dispositivo se aceptan tal cual

Sonda:

```text
path.win32.isAbsolute("\\\\srv\\share\\x.json") -> true
path.win32.isAbsolute("\\rooted\\x.json")        -> true   (\rooted cuelga del drive actual)
path.win32.isAbsolute("C:x.json")                -> false  (drive-relativa: usa el cwd del drive C:)
path.win32.resolve("C:\\base", "C:out\\x")       -> "C:\\base\\out\\x"
```

Un `resultFile` UNC (`\\atacante\share\result.json`) hace que PAD **escriba** el resultado (fila, hashes, montos, rutas) en un share SMB del atacante, y además Windows puede autenticar contra ese host y filtrar el hash NetNTLMv2 del usuario. Al revés, leer el resultado desde un UNC entrega al puente un archivo controlado por el atacante. `\\?\...` y `\\.\...` también pasan. La sonda de `realpath` muestra que `\\?\` no es una barrera contra `..` por sí misma:

```text
realpath("\\\\?\\C:\\Users\\solan\\Documents\\Personal\\Hacks\\..")
  -> "C:\\Users\\solan\\Documents\\Personal"
```

pero sí cambia otras normalizaciones de Win32, así que hay que rechazarla entera, no "sanearla".

### H5 · Nombres reservados, ADS y puntos finales: la ruta que Node ve no es la que PAD usa

`C:\out\CON.json`, `C:\out\NUL`, `C:\out\x.json:ads` y `C:\out\x.` son strings válidos para `buildPadUrl`. En la pila Win32/.NET que usa PAD, `CON.json` (con cualquier extensión) es el dispositivo de consola y `x.json:ads` es un alternate data stream. Sonda honesta en Node:

```text
fs.statSync("NUL")                    -> ENOENT
fs.statSync("C:\\Users\\solan\\CON.json") -> ENOENT
```

Es decir, libuv (que prefija `\\?\` en muchos caminos) no interpretó el dispositivo en esta prueba; **no** es evidencia de que PAD/Excel se comporten igual. `path.win32.normalize("C:\\out\\.. \\x")` deja `.. ` intacto, y la sonda de filesystem:

```text
realpath("...\\Hacks\\.. ") -> ENOENT
realpath("...\\Hacks\\..")  -> "...\\Personal"
```

muestra que en este Windows `.. ` no se trató como `..`; buena noticia, pero no reemplaza la comprobación por `realpath` containment, porque el comportamiento depende de la API y del componente.

### H6 · La lectura del resultado no confina la ruta ni pone límites

`readPadResult` (`launch.ts:58-74`):

- sigue junctions, symlinks y hard links (un junction de directorio no requiere admin en Windows), así que una ruta `out/results/x.json` puede apuntar a cualquier archivo del usuario;
- no exige `lstat` de archivo regular, ni `realpath` contenido, ni ACL;
- no tiene tope de tamaño: un archivo grande agota memoria;
- no tiene timeout: `\\.\pipe\...` o un dispositivo puede bloquear la lectura para siempre;
- lee mientras PAD escribe (sin lectura estable por tamaño/mtime ni escritura atómica del lado del flujo);
- `JSON.parse` lanza `SyntaxError` crudo y un array pasa el chequeo `typeof === "object"` (`:61-63`); un `{}` se acepta como resultado válido con `ok:false` y todo `null`.

El test actual cubre formatos válidos y un error, no rutas maliciosas ni archivos corruptos (`tests/launch.test.ts:40-93`).

### H7 · `cmd /c start` con interpolación de string: hoy sin inyección demostrada, defensa frágil

`launch.ts:42`. Node ejecuta siempre a través de un shell; en Windows es `cmd.exe /d /s /c "<comando>"`, y encima el comando invoca otro `cmd /c`. Dos pasadas de parseo.

Sondas (harmless `echo`, vía `execSync`, que usa el mismo camino que `exec`):

```text
exec("echo %OS%")            -> "Windows_NT"     (cmd expande variables)
exec("echo %25OS%25")        -> "%25OS%25"       (no expande)
exec("cmd /c echo %25OS%25") -> "%25OS%25"       (tampoco con doble cmd)
exec("cmd /c echo %OS%")     -> "Windows_NT"
```

Hoy `encodeURIComponent` codifica `" & | < > ^` y `%` como `%25`, así que no hay metacaracteres crudos y la expansión de `%VAR%` no se disparó en la sonda. Pero:

- la seguridad depende de que `buildPadUrl` siga siendo el único origen de la URL y siga codificando; `launchPad` no valida el prefijo ni los caracteres de la URL final antes de interpolarla;
- `url.replace(/"/g, "%22")` es código muerto (el encoder ya codifica `"`) y, si algún día hubiera una comilla literal, la convertiría en `%22` en vez de protegerla;
- `!` queda sin codificar (inofensivo con delayed expansion apagado, que es el default, pero no está afirmado en el código);
- si una URL ya armada se reutiliza en otro llamador, o el encoder cambia, `%OS%` crudo sí se expande (primera sonda);
- no hay timeout, `windowsHide`, ni mapeo de errores del ejecutor.

La salida robusta no es escapar mejor: es no pasar por `cmd` (`execFile`/`spawn` con `shell: false`).

### H8 · Permisos de escritura y exposición local: ACL heredada, PII y ruta en el historial

En este checkout, `icacls rpa\power-automate` muestra:

```text
Abe_Victus\CodexSandboxUsers:(I)(OI)(CI)(M)
S-1-5-21-4051487773-3897751824-2213576276-2731751565:(I)(OI)(CI)(M)
NT AUTHORITY\SYSTEM:(I)(OI)(CI)(F)
BUILTIN\Administrators:(I)(OI)(CI)(F)
ABE_VICTUS\solan:(I)(OI)(CI)(F)
```

El SID no se pudo traducir (identidad del sandbox), pero está claro que **no es solo el usuario actual**: hay un grupo y un SID con Modify sobre todo el árbol, incluida la futura carpeta `out/`. La carpeta `out/` no existe todavía, así que heredaría eso. En una máquina real la ACL será otra, pero el punto de diseño queda: el puente no crea directorios con ACL restrictiva, no verifica ACL antes de escribir/leer, y el archivo de entrada contendrá `emisor`, `cedulaEmisor`, `clave`, montos y `aprobadoPor` (PII tributaria). `.gitignore` evita el commit, no la lectura local.

Además, el `resultFile` absoluto viaja en la URL, que queda en el historial de Windows (y probablemente en `RunDefinition.json`/logs de PAD): contradice el `README.md:30` ("solo llevan identificadores") y filtra nombre de usuario y estructura de carpetas. La ejecución de `launchPad` tampoco fija una carpeta de trabajo ni un umask/ACL.

### H9 · Resultado viejo o forjado: la correlación es débil y por propuesta

El archivo de resultado se sobrescribe por propuesta (`README.md:26-27,68`). En un reintento, el puente puede leer el `OK` del intento anterior antes de que la corrida nueva escriba nada, o leer a medias. `assertPadResultMatches` (`launch.ts:80-94`) exige `proposalId`, pero acepta un resultado **sin** `contentHash` (solo compara si viene no nulo), no exige `runId`, `estado`, `terminadoEn` ni que `ok` sea true, y no tiene registro del lanzamiento contra el cual comparar. Cualquier proceso del mismo usuario puede escribir `{ok:true, proposalId:"...", contentHash:"..."}` (ambos valores son visibles en la URL/entrada) y el puente lo aceptaría si el llamador no hace más checks. El informe 42 (H1-H5, H9-H12) y el 30 desarrollan el mismo punto; acá importa que la **ruta fija por propuesta** es lo que hace posible pisar/leer resultados ajenos.

### H10 · Límites de largo: la ruta crece al codificarse y nadie la acota

Cada `\` pasa de 1 a 3 caracteres (`%5C`), `:` a `%3A`, espacio a `%20`. Una ruta de 200 caracteres puede triplicarse dentro de la URL. Se suman los límites de `cmd` (~8191), los del protocolo/ShellExecute (no documentados), y `MAX_PATH` (260) del lado de las acciones de PAD si no hay long-path habilitado. Una ruta truncada puede terminar escribiendo o leyendo **otro** archivo, en silencio. `buildPadUrl` no tiene tope por campo ni total.

### H11 · Antes de lanzar se valida casi nada

`launchPad` solo exige `authorization.allowed` (`launch.ts:32-34`) y plataforma (`:35-36`). No comprueba:

- que `authorization.approvalId` corresponda a `args.proposalId` (wave-02/03 H10: el llamador puede pasar la aprobación de otra factura);
- que Hacienda haya aceptado el Mensaje Receptor (la spec lo exige antes de PAD);
- que no haya otra ejecución en curso de la misma propuesta (sin `runKey` único ni índice único en `pad_run_id`);
- que PAD esté instalado, que el esquema `ms-powerautomate:` esté registrado o que la sesión sea interactiva (`url.ts:52-55` solo mira el string de plataforma, y `platform:"win32"` se puede inyectar desde Linux);
- nada de rutas: ni que el directorio de resultado exista, sea real (no junction), esté confinado, tenga ACL correcta, ni que el archivo de resultado no exista ya, ni que el archivo de entrada exista y corresponda al hash aprobado, ni que el libro esté en una ruta permitida.

### H12 · La URL es, por diseño, una primitiva de lectura/escritura arbitraria del flujo

`RutaEntrada`, `RutaResultado` y `RutaLibroCompras` son entradas del flujo (`README.md:23-28`). Quien pueda abrir la URL (historial, acceso directo, consola, otro proceso del mismo usuario) puede apuntar la lectura a un JSON sensible y la escritura a un archivo que después pueda leer, o simplemente corromper el libro real, el inbox o cualquier archivo escribible. El diálogo de confirmación de PAD es el único control y no se sabe si muestra las rutas (no verificado); una persona confirma "ejecutar", no "escribir en esta ruta". El riesgo S5 está reconocido en `docs/wires/seguridad.md:111` y la sesión compartida en `:119` (S13).

## Riesgos

| # | Riesgo | Disparador | Impacto |
| --- | --- | --- | --- |
| R1 | Escritura arbitraria con permisos del usuario | `resultFile` (o `RutaResultado`) con traversal, absoluta arbitraria o UNC | Alto: pisa libro, inbox, configuración o archivos del usuario con el JSON de resultado |
| R2 | Exfiltración por UNC / filtración de credenciales | `resultFile=\\atacante\share\...` | Alto: fuga de datos de la factura y hash NetNTLMv2 |
| R3 | Lectura arbitraria / DoS | `readPadResult` sobre junction, symlink, hard link, pipe o dispositivo | Alto/Medio: exfiltra lo que el parser devuelva, cuelga u OOM |
| R4 | Cola cerrada con resultado forjado o viejo | Archivo por propuesta editable/sobrescribible; correlación débil | Alto: se salta el control humano |
| R5 | Escritor y lector ven archivos distintos | Ruta relativa con cwd distintos | Medio: cola colgada o resultado equivocado |
| R6 | Inyección de comandos | Cambio futuro del encoder o reutilización de URL ya armada | Alto impacto, baja probabilidad actual |
| R7 | Ruta truncada | URL larga + límites de cmd/ShellExecute/MAX_PATH | Medio: se lee/escribe otro archivo |
| R8 | Fuga de PII/rutas | URL en historial y logs; ACL laxa; inbox sin retención | Medio/Alto |
| R9 | Doble lanzamiento | Sin `runKey` único ni claim en la base | Medio: dos filas o dos resultados |
| R10 | Resultado parcial aceptado | Lectura concurrente con la escritura de PAD | Medio: estado incorrecto |

## Propuestas

### P1 · Sacar las rutas de la URL (primero)

Que el flujo derive todas las rutas de una base fija configurada localmente más un `runKey` GUID que sí viaje como entrada técnica en `inputArguments`. La URL no debe contener rutas absolutas ni relativas. Esto elimina R1, R2 y R8 de una vez, y coincide con el ADR 0005 ("un solo argumento"). Si por compatibilidad hay que aceptar una ruta, aceptarla solo si `realpath` está contenida en el directorio configurado; cualquier otra es `ERROR` (ya propuesto en el informe 40:173).

### P2 · Validador de rutas único, usado por el puente y por el flujo

Para cualquier ruta que el puente escriba o lea:

1. tipo string en runtime, sin NUL ni controles, `trim` antes de validar y de usar;
2. `path.win32.resolve` + `normalize`, y exigir que siga siendo absoluta con letra de unidad fija (rechazar `C:x`, `\rooted`, UNC, `\\?\`, `\\.\`);
3. rechazar `%` (expansión de entorno y de `cmd`), `..` restante, ADS (`:` después de la unidad), nombres reservados (`CON`, `PRN`, `AUX`, `NUL`, `COM1..9`, `LPT1..9`, con o sin extensión), componentes con punto o espacio finales;
4. extensión y nombre esperados (`.json`, `<uuid>.result.json`), largo máximo por campo y total;
5. `lstat` de archivo regular, sin reparse point; `realpath` contenido en la base con comparación case-insensitive y separador final; después de eso, abrir por handle y `fstat` para reducir TOCTOU.

### P3 · Archivos por corrida y creación exclusiva

`out/runs/<runKey>/{input.json, started.json, result.json}` (ya desarrollado en 42 P2). `runKey` se genera y se persiste **antes** de lanzar; `input.json` se crea con `wx` (exclusivo) y ACL restrictiva; el resultado se escribe a temporal + rename; el puente lee dos veces estable con tope de 64 KiB y timeout. La carpeta por corrida evita que un `OK` viejo cierre una corrida nueva (R4/R10). Configurar ACL explícita del árbol `out/` (solo el usuario que corre el puente, SYSTEM y Administradores) y política de borrado.

### P4 · Endurecer `readPadResult`

Esquema estricto (Zod) con `schema`, `runKey`, `propuestaId`, `contentHash`, `estado`, `runId`, `iniciadoEn`, `terminadoEn`; rechazar arrays y campos faltantes o de tipo incorrecto; mapear `SyntaxError`/`EACCES`/`EBUSY` a códigos de dominio con `cause`; exigir `runKey`/`contentHash` iguales al registro del lanzamiento y `terminadoEn >= lanzadoEn`; nunca aceptar una ruta que venga del contenido del resultado. Un resultado sin hash no debe pasar `assertPadResultMatches`.

### P5 · Lanzar sin shell

`execFile`/`spawn` con array de argumentos y `shell:false`, invocando el lanzador documentado por Microsoft (`PAD.Console.Host.exe "<url>"` para MSI, `powershell.exe -Command Start-Process ...` para Store, o `explorer.exe`/`rundll32.exe url.dll,FileProtocolHandler` como lanzadores de protocolo). Si se insiste en `start`: `execFile("cmd.exe", ["/d","/s","/c","start","", url])`, más un assert de que `url` matchea `^ms-powerautomate:/console/flow/run\?[...]$` y no contiene comillas, `%`, espacios ni controles crudos. Agregar timeout, `windowsHide:true` y `ERR_PAD_LAUNCH_FAILED` con `cause`.

### P6 · Checklist obligatorio antes de abrir la URL

1. Aprobación vigente para el `content_hash` actual **y** `approvalId` atado a `proposalId` (wave-02/03 H10).
2. Hacienda sandbox respondió aceptado para el Mensaje Receptor.
3. No hay ejecución `EN_CURSO` para la propuesta; se insertó el claim con `runKey` único (índice único parcial en `pad_run_id`).
4. `flowId`/`environmentId` configurados; PAD instalado, protocolo registrado, sesión interactiva (no servicio/sesión 0).
5. Directorio de resultado existente, real (no junction), confinado, escribible, con ACL solo del usuario; archivo de resultado ausente.
6. Archivo de entrada existente, regular, inmutable, con hash igual a la fila aprobada; libro de compras en ruta configurada (nunca de la URL).
7. URL bajo el límite de largo; se registran antes de lanzar: `runKey`, hash de entrada, ruta esperada de resultado y de logs, `approval_content_hash`.

### P7 · Defensa en profundidad del lado del flujo

`RegistrarCompra` debe validar sus propias entradas (GUID, rutas dentro de las bases configuradas), no expandir variables de entorno en rutas, escribir el resultado de forma atómica e incluir `runKey` + `contentHash` + `filaHash`. El diálogo de confirmación no es un control de rutas.

### P8 · Pruebas

Tabla de rutas hostiles para el validador y para `readPadResult`: `..\..\x`, `.. `, `C:rel`, `\rooted`, `\\srv\share`, `\\?\C:\...`, `\\.\pipe\x`, `CON`, `x.json:ads`, `x.`, `%TEMP%\x`, ruta larga, NUL/CRLF, junction y symlink a otro directorio, archivo gigante, JSON parcial, BOM, array, `{}`, resultado de otra propuesta, resultado sin hash, resultado viejo. Test de propiedad: toda ruta aceptada, después de `realpath`, empieza con la base + separador. En CI (Linux y Windows) sin PAD; el checklist manual de Windows en el informe 47.

### P9 · Documentación

Corregir `README.md:30` (hoy dice que la URL solo lleva identificadores, pero el código mete una ruta), los defaults relativos de `:26-27`, el contrato de resultado y el runbook (`:98-112`), que hoy manda leer `out/` sin nombrar la corrida ni conciliar el libro.

## Qué no verifiqué

- No hay Power Automate Desktop instalado en este entorno ni el flujo `RegistrarCompra` exportado: no invoqué la URL, no vi el diálogo de confirmación, no sé si muestra las rutas, ni cómo PAD resuelve rutas relativas, expande variables de entorno o maneja nombres reservados/ADS. Las afirmaciones sobre la pila Win32/.NET de PAD son análisis, no observación.
- No ejecuté la suite del repo ni `pnpm`: no corrí `url.test.ts` ni `launch.test.ts`; el comportamiento citado de los tests es lectura de código.
- No probé junctions, symlinks, hard links, named pipes ni dispositivos contra `readPadResult` (hubo riesgo de cuelgue): R3 es hipótesis fundada en cómo opera `fs.readFile`, no un cuelgue reproducido.
- Las sondas de `NUL`/`CON` dieron `ENOENT` en Node; no sé cómo se comporta PAD con esas rutas (en Win32 clásico sí son dispositivos), así que H5 queda como riesgo del lado del flujo, no del puente.
- La ACL observada es la de este checkout (sandbox `CodexSandboxUsers` + un SID no traducible): no es la de una máquina de pyme ni la de un deployment real.
- `realpath(".. ")` dio `ENOENT` en este Windows; no generalizo ese resultado a otras versiones ni a otras APIs.
- No verifiqué los límites reales de largo de `cmd`, ShellExecute ni del protocol handler, ni qué pasa cuando la URL se trunca.
- No verifiqué la expansión de `%` con nombres de variable exóticos que pudieran formarse entre secuencias `%XX` (la sonda con `%OS%`/`%25OS%25` no mostró expansión), ni el caso de delayed expansion (`!`).
- No verifiqué si `RunDefinition.json` u otros logs de PAD guardan la URL completa con la ruta (solo lo señalo como probable).
