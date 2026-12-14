# 47 · Runner de Windows para PAD

- **Repo:** wires · **Fecha:** 2026-12-13
- **Tipo:** informe de solo lectura (no se modificó código ni configuración; el único archivo escrito es este informe)
- **Tema:** qué se puede probar en CI del puente de Power Automate Desktop (URL, dry-run,
  lectura del archivo de resultado), qué no (PAD instalado, licencia, diálogo interactivo),
  cómo marcar los tests y qué corre hoy en `windows-latest`.

## Contexto

Power Automate Desktop (PAD) es la salida atendida de wires: después de la aprobación humana y
de la aceptación de Hacienda, `wires-pad-bridge` arma la URL `ms-powerautomate:/console/flow/run`,
PAD muestra su diálogo de confirmación como segundo control humano, el flujo `RegistrarCompra`
escribe la fila en el libro de compras y deja un archivo de resultado que el puente lee para
cerrar el elemento de cola (`docs/wires/adr/0005-power-automate-url-dialogo.md:7-17`,
`rpa/power-automate/RegistrarCompra/README.md:9-19`). PAD solo existe para Windows y corre
atendido; en el plan gratuito no se puede disparar desde la nube
(`rpa/power-automate/RegistrarCompra/README.md:19`).

El código actual del puente son dos módulos y un archivo de tests:

- `apps/wires-pad-bridge/src/url.ts`: `buildPadUrl` (arma la URL con `encodeURIComponent`) y
  `assertPadLaunchAllowed` (rechaza plataformas distintas de `win32`).
- `apps/wires-pad-bridge/src/launch.ts`: `launchPad` (guarda de plataforma, URL, y `dryRun`
  que no abre nada) y `readPadResult` (lee un JSON y devuelve `{ok, runId, error}`).
- `apps/wires-pad-bridge/tests/url.test.ts`: 9 tests, solo de `url.ts`. Los corrí localmente en
  Windows con `vitest run apps/wires-pad-bridge` (vitest 3.2.7) y pasan. `launch.ts` no tiene
  tests.

En CI, el job `verify` corre en `ubuntu-latest` e incluye `pnpm test`
(`.github/workflows/ci.yml:24-53`), que con `vitest.config.ts:8-11` ejecuta también
`apps/**/tests/**/*.test.ts`. El job `windows-pad` corre en `windows-latest` pero solo hace
instalación y typecheck, no tests (`.github/workflows/ci.yml:104-129`). Hoy `windows-latest` es
la imagen **Windows Server 2025** (OS 10.0.26100, imagen 20261129.346.1, según el README de
`actions/runner-images` consultado el 2026-12-13); su lista de software no incluye Power
Automate Desktop ni Microsoft Office/Excel.

## Hallazgos

### H1 · `windows-latest` no trae PAD, y un test que abra la URL ahí no prueba nada

Power Automate Desktop no figura en el software instalado de la imagen de Windows Server 2025
(README de `actions/runner-images`). El manejador del esquema `ms-powerautomate:` se registra
cuando se instala PAD en la sesión del usuario, así que en el runner no existe. Aun así,
`launchPad` sin `dryRun` ejecuta `cmd /c start "" "<url>"` (`launch.ts:27-28`): `start` delega
en el shell y vuelve en seguida, de modo que devolver `launched: true` solo significa "el
comando no falló", no que PAD haya corrido. Un smoke test de URL en CI sería un falso verde.

### H2 · Aunque se instalara PAD, el runner hospedado no puede correr un flujo atendido

Microsoft documenta como prerequisitos tener PAD instalado **y estar firmado**
(*Run desktop flows via URL or desktop shortcuts*, actualizado 2026-11-23). El flujo es
atendido, solo corre un flujo a la vez y, por defecto, PAD siempre pide confirmación al invocar
por URL. Un runner de GitHub Actions es efímero, no tiene un usuario firmado con licencia de
Power Automate y no hay una persona para confirmar el diálogo. Instalar PAD, iniciar sesión y
confirmar son pasos interactivos, no automatizables en CI (y no se intentaron en este informe).

### H3 · Lo que sí es testeable en CI es puro y no necesita PAD

| Pieza | Test posible | Dónde corre |
| --- | --- | --- |
| `buildPadUrl` | URL estable, codificación, argumentos vacíos (ya existe) | ubuntu y windows |
| `assertPadLaunchAllowed` | `win32` permite; `linux`/`darwin` lanzan `ERR_PAD_WINDOWS_ONLY`, con la plataforma **inyectada** | ubuntu y windows |
| `launchPad(..., {dryRun:true})` | devuelve `{url, launched:false}` y **no** llama a `exec` | ubuntu y windows |
| `launchPad(..., {platform:"linux"})` | rechaza antes de construir o ejecutar | ubuntu y windows |
| construcción del comando | con `exec` inyectado o mockeado: `cmd /c start "" "<url>"` con la URL entre comillas | ubuntu y windows |
| `readPadResult` | fixtures temporales: JSON válido, campos faltantes o de tipo incorrecto, JSON inválido, BOM, archivo ausente | ubuntu y windows |

Ninguna de estas pruebas toca el esquema `ms-powerautomate:` ni el diálogo. Todas se pueden
correr en el job de Linux y, de yapa, en el de Windows.

### H4 · `readPadResult` no parsea el archivo de resultado que documenta el README

El README define el resultado como
`{propuestaId, estado: "OK"|"ERROR"|"CANCELADO", runId, mensaje, terminadoEn}`
(`RegistrarCompra/README.md:70-82`). El código lee `ok`, `runId` y `error`
(`launch.ts:38-51`). Un archivo con la forma documentada se parsea como
`{ok:false, runId:"...", error:null}`: el puente nunca cerraría la cola como exitosa. Además el
parser es laxo: un array pasa como objeto y devuelve valores por defecto; `ok:"true"` da
`false`; `runId:123` da `null`; solo rechaza `null`, primitivos y JSON inválido con
`ERR_PAD_RESULT_INVALID`. Es exactamente el tipo de desalineación que un fixture del README en
CI habría detectado.

### H5 · La lectura del archivo real que escribe PAD no es testeable en CI

`readPadResult` es una función pura de archivo: en CI se le pueden dar fixtures con cualquier
contenido. Pero el archivo real lo produce PAD al final del flujo, y sus propiedades
(encoding, BOM, atomicidad, campos exactos, si se sobrescribe por propuesta) no se pueden
observar sin correr PAD. Un test con un fixture escrito a mano valida el parser, no el contrato
con el productor. Hoy `fs.readFile(..., "utf8")` + `JSON.parse` falla con BOM UTF-8, con UTF-16
y con una escritura parcial; los tres casos son testeables con fixtures, pero solo el primero
se puede arreglar del lado del puente.

### H6 · La URL solo se puede fijar contra nuestro propio contrato, no contra PAD

En CI se puede asegurar que `buildPadUrl` devuelve siempre lo mismo para las mismas entradas.
No se puede validar que PAD acepte esa URL: eso exige el cliente instalado. Microsoft documenta
`workflowId`/`workflowName`, `environmentId`, `inputArguments`, `runId` y `autologin`, y el
puente manda `flowId`, `proposalId` y `resultFile` (`url.ts:17-41`); el README del flujo habla
de `PropuestaId`, `RutaEntrada`, `RutaResultado` y `RutaLibroCompras`
(`RegistrarCompra/README.md:23-28,36-42`). El [informe 21](21-power-automate-double-launch.md)
ya analiza esa brecha (H1); acá importa que un test de CI solo puede congelar el formato actual,
no demostrar que sea el correcto.

### H7 · Hoy los tests del puente nunca corren en Windows

El job `windows-pad` hace `pnpm install --frozen-lockfile` y `pnpm typecheck`
(`ci.yml:104-129`); los tests del puente corren solo en el job de Linux. Como los tests actuales
inyectan la plataforma, eso no es grave, pero significa que el único job de Windows no ejecuta
nada del puente. Correr la suite del puente en `windows-latest` es barato y valida rutas,
CRLF y el `process.platform` real sin abrir PAD.

### H8 · La marca correcta no es `skipIf(platform !== "win32")`

En Vitest 3.2 no hay tags; las herramientas son `skip`, `skipIf`, `runIf`, `todo` y el nombre
del test. Un `skipIf(process.platform !== "win32")` se salta en Linux pero **se ejecuta** en
`windows-latest`, que es justo donde no hay PAD: el test fallaría o abriría un diálogo
imposible de atender. La condición tiene que ser explícita (variable de entorno) y, si se pide
la integración, fallar ruidosamente cuando la máquina no está lista en vez de saltarse en
silencio.

### H9 · El test peligroso es el que no hace dry-run

`launchPad` sin `dryRun` ejecuta `cmd /c start` (`launch.ts:27-28`). En un runner de CI no
prueba nada (H1) y en la máquina de un desarrollador abre PAD y deja un diálogo esperando a una
persona, colgando la suite (que corre con `fileParallelism:false` y `maxWorkers:1`,
`vitest.config.ts:6-7`). Ese camino debe requerir opt-in explícito y no formar parte de
`pnpm test` nunca.

## Riesgos

| # | Riesgo | Disparador | Impacto |
| --- | --- | --- | --- |
| R1 | Falso verde: se lee "windows-pad pasó" como "PAD probado" | El job se llama `windows-pad` pero solo instala y tipa | Alto: se declara cubierta una salida que nadie ejercitó |
| R2 | Un test abre PAD real en CI o en la máquina de un dev | Test sin `dryRun` o `skipIf(platform)` que corre en `windows-latest` | Alto: diálogo colgado, suite bloqueada, efectos sobre el libro |
| R3 | El parser y el productor del resultado hablan contratos distintos | `ok`/`error` en el código vs `estado`/`mensaje` en el README | Alto: la cola nunca se cierra como exitosa o se cierra mal |
| R4 | Tests de integración saltados en silencio | `skipIf` sin variable de entorno ni preflight | Medio: verde vacío, nadie nota que no corrió |
| R5 | Se congela como contrato un formato de URL que PAD no acepta | Tests que solo comparan contra `buildPadUrl` | Medio: seguridad falsa sobre la integración |
| R6 | Encoding o escritura parcial del resultado rompe el parseo | BOM UTF-8/UTF-16, JSON a medio escribir | Medio: excepción y cola pendiente sin diagnóstico |
| R7 | Fixtures con datos reales del libro o de una factura | Copiar un resultado de producción sin sanitizar | Medio: fuga de datos personales al repo |

## Propuestas

### P1 · Tests unitarios de `launch.ts` en la suite por defecto

Agregar `apps/wires-pad-bridge/tests/launch.test.ts` con:

- `launchPad(args, {platform:"win32", dryRun:true})` devuelve la URL y `launched:false`, y no
  invoca `exec` (inyectar el ejecutor o mockear `node:child_process` y verificarlo).
- `launchPad(args, {platform:"linux"})` y `darwin` rechazan con `ERR_PAD_WINDOWS_ONLY` antes de
  ejecutar nada.
- Sin `dryRun`, con `exec` inyectado/mockeado: se llama una vez con
  `cmd /c start "" "<url>"`; el test no abre ningún proceso real.
- Argumentos hostiles (`&`, `"`, `%`, `^`, saltos de línea) quedan codificados en la URL y no
  aparecen crudos en el comando.

Para lograrlo sin mocks frágiles, partir `launch.ts` en funciones puras:
`buildPadCommand(url)` y `parsePadResult(raw)`, dejando `launchPad`/`readPadResult` como
cáscaras de I/O. Eso hace que casi todo se pruebe sin tocar `child_process` ni el filesystem.

### P2 · Tests del archivo de resultado con fixtures

Agregar `apps/wires-pad-bridge/tests/result-file.test.ts` usando un directorio temporal
(`fs.mkdtemp` en `os.tmpdir()`, sin rutas `C:\...` en Linux):

- fixture con la forma del README (`estado:"OK"`, `mensaje`, `terminadoEn`, `propuestaId`) y
  fixture con la forma que espera el código (`ok:true`, `error`);
- `ok` ausente, `ok:"true"`, `runId` numérico, `estado` desconocido;
- JSON inválido, `null`, número, string, array, archivo vacío;
- BOM UTF-8 y archivo ausente (ENOENT).

El test del fixture del README va a fallar hoy (H4): es la evidencia de la corrección de
contrato, no un test para borrar. Definir el contrato con un esquema Zod estricto, aceptar
solo la forma documentada y compartir el fixture entre README y tests para que no vuelvan a
divergir.

### P3 · Marcar la integración real con una variable de entorno y un preflight

Convención propuesta:

| Marca | Archivo | Cuándo corre | Cómo se habilita |
| --- | --- | --- | --- |
| `pad:unit` | `tests/*.test.ts` | siempre, en Linux y Windows | nada |
| `pad:integration` | `tests/pad.integration.test.ts` | solo una máquina Windows con PAD instalado, firmado y un humano presente | `WIRES_PAD_INTEGRATION=1` |
| `pad:manual` | checklist en el README/runbook | una persona | no es código |

```ts
// pad.integration.test.ts
const requested = process.env.WIRES_PAD_INTEGRATION === "1";

describe.runIf(requested)("[pad:integration] PAD real", () => {
  beforeAll(() => {
    // Falla ruidosamente si se pidió la integración y la máquina no está lista.
    expect(process.platform).toBe("win32");
    expect(hasPadProtocolHandler()).toBe(true); // HKCU/HKLM\Software\Classes\ms-powerautomate
    expect(padConsoleHostExists()).toBe(true);
    expect(process.env.WIRES_PAD_CONFIRM_DIALOG).toBe("yes"); // hay una persona
  });
  // ...
});
```

Reglas: no usar `skipIf(platform !== "win32")` solo; no poner la integración detrás de
`if: runner.os == 'Windows'` en CI; no dejar que un test de integración "pase" por estar
saltado (como mínimo, nombrarlo `[pad:integration]` y documentar que el verde normal no lo
corre). Para el diálogo, un checklist manual es más honesto que un test que finge.

### P4 · Que `windows-latest` corra los tests puros del puente

Agregar al job `windows-pad` (o a un `test:pad` de la raíz) un paso
`pnpm exec vitest run apps/wires-pad-bridge` después del typecheck. No agrega dependencias
(usa el vitest de la raíz) y valida la suite en Windows real. Mantener el nombre del job y un
comentario que diga explícitamente que PAD **no** se ejerce: CI prueba URL, dry-run y parseo,
no la aplicación de escritorio. No sumar a ese job ningún test que abra `ms-powerautomate:`.

### P5 · Alinear el contrato del resultado en un solo lugar

Un esquema (Zod o tipo + validador) para el resultado con `propuestaId`, `contentHash`, `runId`,
`estado`, `mensaje`, `iniciadoEn`, `terminadoEn` y `filasEscritas`; que el flujo exportado, el
README y `readPadResult` usen la misma lista de campos. El puente debería recibir el
`propuestaId`/`contentHash` esperados y rechazar un resultado que no coincida (esto se solapa
con la atribución por `runKey` del [informe 21](21-power-automate-double-launch.md), P2; acá es
el lado del parser).

### P6 · Un fixture real, sanitizado, cuando exista una corrida

Cuando alguien corra PAD de verdad, guardar un archivo de resultado real con datos tapados
(`runId` ficticio, rutas genéricas) como `tests/fixtures/pad-result.real.json`, con una nota de
procedencia. Sirve para que el parser no se valide solo contra fixtures inventados por nosotros.
Nunca guardar el libro de compras ni el JSON de entrada con datos de la pyme.

### P7 · Documentar qué significa el verde

En `rpa/power-automate/RegistrarCompra/README.md` y `docs/wires/runbook.md`: CI cubre
construcción de URL, guarda de plataforma, dry-run y parseo del resultado; PAD instalado,
licencia, diálogo, escritura en Excel y logs de corrida requieren una máquina Windows con PAD
firmado y una persona, y no se prueban en CI. Sin esa nota, el job `windows-pad` invita a creer
lo contrario.

## Qué no verifiqué

- No instalé ni ejecuté Power Automate Desktop, ni en este equipo ni en `windows-latest`; no
  tengo licencia, sesión firmada ni diálogo interactivo. Todo lo de PAD es documentación
  (Microsoft Learn) y diseño del repo.
- No ejecuté nada en `windows-latest`: el job lo leí del YAML (`ci.yml:104-129`). Los únicos
  tests que corrí son los 9 de `url.test.ts` en este Windows local.
- No probé el comportamiento exacto de `cmd /c start` con el esquema `ms-powerautomate:` no
  registrado (si muestra un diálogo de Windows, si falla o si devuelve 0). Por eso el informe
  dice solo que `launched:true` no prueba que PAD haya corrido.
- No verifiqué si PAD soporta Windows Server 2025 como SKU, ni si se puede instalar sin
  interacción, ni qué pasa con la licencia en una sesión no interactiva.
- No verifiqué cómo escribe PAD el archivo de resultado: encoding, BOM, atomicidad, si lo
  sobrescribe por propuesta o si crea la carpeta.
- No ejecuté `readPadResult` con todos los fixtures propuestos; las conclusiones sobre arrays,
  BOM y coerción de tipos salen de leer `launch.ts:38-51` y del comportamiento de
  `JSON.parse`, no de una corrida.
- No verifiqué la ubicación exacta de la clave del protocolo `ms-powerautomate:` en el
  registro de Windows.
- No revisé si la imagen de `windows-latest` incluye Excel por otra vía: me limité a la lista
  de software del README de `actions/runner-images`, donde no figura Microsoft Office/Excel.
- No toqué UiPath, Hacienda, la consola ni el resto del pipeline: fuera del alcance de esta
  tarea.
