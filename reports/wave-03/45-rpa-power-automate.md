# 45 · Contrato real entre el puente PAD y el flujo de Power Automate

- **Repo:** wires · **Fecha:** 2026-12-14
- **Tipo:** informe de solo lectura (no se ejecutó código ni se modificó código; el único artefacto es este informe)
- **Tema:** contrato entre `apps/wires-pad-bridge` y `rpa/power-automate/RegistrarCompra`: URL, argumentos, archivo de fila, archivo de resultado, correlación por propuesta y hash, diálogo de confirmación. Qué coincide entre README y código, y qué no.

## Contexto

El puente tiene dos fuentes y dos tests:

- `apps/wires-pad-bridge/src/url.ts`: `PadLaunchArgs { flowId, proposalId, resultFile }` (`url.ts:11-15`), `buildPadUrl()` (`url.ts:25-42`) y `assertPadLaunchAllowed()` (`url.ts:52-55`).
- `apps/wires-pad-bridge/src/launch.ts`: `launchPad()` (`launch.ts:24-44`), `readPadResult()` (`launch.ts:58-74`) y `assertPadResultMatches()` (`launch.ts:80-94`).
- `apps/wires-pad-bridge/tests/url.test.ts` y `launch.test.ts`: prueban la URL que el propio código genera, el dry-run y formatos felices de resultado. No hay prueba contra Power Automate.
- `rpa/power-automate/RegistrarCompra/README.md`: el contrato documentado del flujo (argumentos, archivo de fila, archivo de resultado, URL). No hay binarios del flujo en el repo (`README.md:5`).

La intención de diseño está en `docs/wires/adr/0005-power-automate-url-dialogo.md:7-19`, `docs/wires/runbook.md:75-112` y `docs/wires/seguridad.md:82,97,111,119`. El contrato oficial de Microsoft se leyó de *Run desktop flows via URL or desktop shortcuts* (Microsoft Learn, actualizado 2026-11-23, consultado hoy): la URL exige `workflowId` o `workflowName` (y `environmentId` es opcional); las entradas del flujo van en `inputArguments` como JSON con comillas escapadas; `runId` (GUID) nombra la carpeta de logs; por defecto PAD pide confirmación, pero el diálogo se puede desactivar en ajustes o por registro; y solo corre un flujo atendido a la vez.

Ninguna función del puente tiene llamador fuera de sus tests (grep de `launchPad|readPadResult|assertPadResultMatches|buildPadUrl` en el repo): el puente está aislado, no cableado a la compuerta, a la cola ni a la consola.

## Contrato: README vs código vs PAD

| Pieza | README del flujo | Código del puente | Microsoft/PAD | Veredicto |
| --- | --- | --- | --- | --- |
| Esquema y prefijo de URL | `ms-powerautomate:/console/flow/run` (`RegistrarCompra/README.md:37`) | Igual (`url.ts:17`; test `url.test.ts:13-15`) | Igual | **Coincide** |
| Parámetros de la URL | `environmentId`, `flowId`, `PropuestaId` (`:37`) | `flowId`, `proposalId`, `resultFile` (`url.ts:26-30`) | `workflowId` o `workflowName`; `environmentId` opcional; `inputArguments`, `runId` | **No coincide** |
| Argumentos del flujo | `PropuestaId` (obligatorio), `RutaEntrada`, `RutaResultado`, `RutaLibroCompras` (opcionales con default) (`:21-28`) | Solo `flowId`, `proposalId`, `resultFile`; `resultFile` es obligatorio y sin default (`url.ts:11-15,26-36`) | `inputArguments={"NombreExterno": valor}` con los nombres del flujo | **No coincide** |
| Archivo de fila | Lo escribe el puente en `out/inbox/<PropuestaId>.json` con `propuestaId`, `contentHash`, `aprobadoPor`, `aprobadoEn` y `fila` (`:12,26,44-68`) | **No existe escritor ni lector** (grep de `inbox`/`RutaEntrada`: solo aparece en documentación; `writeFile*` en `apps/` solo en tests) | El flujo lo espera como entrada | **No implementado** |
| Archivo de resultado | `{ propuestaId, estado: OK\|ERROR\|CANCELADO, runId, mensaje, terminadoEn }` (`:70-82`) | Acepta `ok:true` o `estado:"OK"`; lee `runId`, `proposalId`, `contentHash`, `error`; ignora `mensaje` y `terminadoEn` (`launch.ts:46-74`) | No aplica (es archivo propio) | **Parcial** |
| Correlación por propuesta | El flujo verifica `propuestaId` y `contentHash` del archivo (`:13`) | `assertPadResultMatches` exige `result.proposalId`, pero no tiene llamador (`launch.ts:80-86`) | No aplica | **No implementado de punta a punta** |
| Correlación por hash | Entrada con `contentHash`, verificada por el flujo (`:13,68`); el resultado no lleva hash (`:70-80`) | El hash es opcional y se salta si el resultado no lo trae (`launch.ts:87-92`) | No aplica | **Brecha** |
| Diálogo de confirmación | Siempre encendido, segundo control humano; cancelar deja `CANCELADO` (`:14,42,94`) | No lo observa: `launched:true` al volver `cmd /c start` (`launch.ts:42-43`); `CANCELADO` se lee como `ok:false` sin estado propio | Encendido por defecto, **desactivable** en ajustes/registro | **Parcial / divergente** |
| Windows y atendido | Solo Windows, solo atendido (`:19`) | Guard de plataforma (`url.ts:52-55`) | Sí | **Coincide** |
| Nombre del componente | `cuadra-pad-bridge` (`:12,34`) | Paquete `@wires/pad-bridge` (`apps/wires-pad-bridge/package.json:2`) | No aplica | **No coincide** |

## Hallazgos

### H1 · La URL no es la que documenta ni el README ni Microsoft

`url.ts:26-30` arma `flowId`, `proposalId` y `resultFile` como query params sueltos, y el test los congela como expectativa dorada (`url.test.ts:13-15`). El README muestra `?environmentId=<ENV>&flowId=<FLOW>&PropuestaId=<ID>` (`RegistrarCompra/README.md:37`). Microsoft documenta `workflowId`/`workflowName` (obligatorio uno de los dos), `environmentId` opcional, y las entradas del flujo en `inputArguments`; `flowId`, `proposalId` y `resultFile` no son parámetros documentados. Con la URL actual PAD puede ignorar el comando ("The command is neglected if you don't specify either the flow ID or flow name") o abrir la consola sin flujo.

### H2 · El README dice "un solo argumento" pero el código manda tres, uno de ellos una ruta

El ADR 0005 dice "un solo argumento: el id de la propuesta" (`0005-power-automate-url-dialogo.md:11`), el README dice que `PropuestaId` "es el único argumento que arma el puente" (`RegistrarCompra/README.md:25`) y que la URL solo lleva identificadores porque queda en el historial de Windows (`:30`). El código manda además `flowId` y `resultFile`, y `resultFile` es una ruta absoluta de Windows (ejemplo en `url.test.ts:8,14`), no un identificador. Es exactamente lo que el README dice que no se hace.

### H3 · El archivo de fila que el flujo necesita no lo escribe nadie

El README afirma que el puente escribe `rpa/power-automate/out/inbox/<PropuestaId>.json` (`RegistrarCompra/README.md:12,26,46`) y que el flujo verifica ahí `propuestaId` y `contentHash` antes de escribir (`:13,68`). En el código no hay ninguna función que lo escriba ni que lo lea: grep de `inbox`, `RutaEntrada` y `PropuestaId` sobre `*.ts` no devuelve coincidencias fuera de documentación; las únicas escrituras de archivos en `apps/` son las de los tests (`apps/wires-pad-bridge/tests/launch.test.ts:44,57,70,79`). El flujo documentado no puede encontrar su entrada, y el hash que dice verificar nunca se genera desde el puente.

### H4 · El contrato del archivo de resultado no coincide en los campos que importan

El README documenta `propuestaId`, `estado`, `runId`, `mensaje`, `terminadoEn` (`RegistrarCompra/README.md:72-80`). `PadResultFile` (`launch.ts:46-52`) lee `proposalId` (en inglés), `contentHash` y `error`; `mensaje` y `terminadoEn` se descartan. Consecuencia concreta: un resultado legítimo que siga el README produce `proposalId: null` y `contentHash: null`, así que `assertPadResultMatches` lo rechaza siempre por `proposalId` (`launch.ts:84-86`). El `ok` sí se salva porque `readPadResult` acepta `estado:"OK"` (`launch.ts:66`, probado en `launch.test.ts:54-65`); el `error` no, porque el README usa `mensaje`. Además `readPadResult` no valida el dominio de `estado` (`CANCELADO`, `ERROR` y cualquier texto desconocido terminan todos en `ok:false`, `error:null`) y un JSON inválido lanza `SyntaxError` crudo.

### H5 · La correlación por hash existe solo como helper opcional y sin llamador

`assertPadResultMatches` compara `proposalId` y, si se le pasa `contentHash`, lo compara **solo cuando el resultado trae un hash no nulo** (`launch.ts:87-92`): un resultado sin `contentHash` pasa la verificación. Como el README no documenta `contentHash` en el resultado, en la práctica la verificación de hash nunca se ejecuta. Tampoco hay llamador: el único uso está en `launch.test.ts:76-93`. Y en el lanzamiento no se ata nada al hash: `PadAuthorization` es un booleano más un `approvalId` que nunca se usa (`launch.ts:14-17,32-34`); `launchPad` no consulta la compuerta ni verifica que la aprobación corresponda a esa propuesta o a ese hash.

### H6 · El diálogo de confirmación no está modelado; "CANCELADO" se pierde

El README lo declara obligatorio por diseño y segundo control humano (`RegistrarCompra/README.md:14,42,94`), y el runbook dice que cancelar deja la ejecución "pendiente" y relanzable (`runbook.md:75-78,98-106`). El código no puede observar el diálogo: `launchPad` resuelve con `launched:true` apenas `cmd /c start` retorna (`launch.ts:42-43`), antes de que la persona confirme o cancele. `CANCELADO` se lee como un fallo genérico (`ok:false`, `error:null`) y no hay estado "pendiente" ni relanzamiento: no existe escritor de ejecuciones. Además Microsoft documenta que el diálogo se puede desactivar en ajustes o por registro, así que "obligatorio" es una configuración de la máquina, no una garantía del puente.

### H7 · README autocontradictorio sobre los nombres

El README dice que "los nombres exactos de los parámetros los define Microsoft" y que no se fijan ahí (`RegistrarCompra/README.md:41`), pero la línea 37 fija `environmentId`, `flowId` y `PropuestaId`. El código usa `flowId`, `proposalId` y `resultFile`. Hay tres grafías para la propuesta (`PropuestaId`, `proposalId`, `propuestaId`) y dos para el flujo (`flowId`, `workflowId`); PAD distingue mayúsculas en los nombres de entrada, así que el mapeo silencioso es un riesgo real.

## Riesgos

| # | Riesgo | Disparador | Impacto |
| --- | --- | --- | --- |
| R1 | La URL se ignora o el flujo pide entradas por pantalla | `flowId` en vez de `workflowId`; falta `inputArguments` (H1, H2) | Alto: no corre nada o corre con datos tipeados a mano |
| R2 | El flujo escribe una fila sin entrada válida o con otra ruta | Nadie escribe `inbox`; `RutaResultado` no llega al flujo (H3, H4) | Alto: fila incorrecta o ninguna |
| R3 | Se cierra la cola con un resultado viejo o ajeno | `assertPadResultMatches` no se llama; archivos por propuesta que se sobrescriben (H5) | Alto: se salta el control humano |
| R4 | El hash aprobado no es el hash escrito | El resultado no lleva `contentHash`; la verificación del flujo es solo documental (H5) | Alto: la compuerta no cubre la salida |
| R5 | Doble escritura en el libro | Relanzar tras cancelar o tras no leer el resultado; no hay `runKey` ni idempotencia por corrida (H6) | Alto |
| R6 | Cancelación tratada como error terminal o como éxito | `CANCELADO` sin estado propio; `launched:true` no prueba corrida (H6) | Medio |
| R7 | Divergencia silenciosa de nombres | `PropuestaId`/`proposalId`/`propuestaId`; `flowId`/`workflowId` (H7) | Alto: el flujo no recibe lo que el puente cree que mandó |
| R8 | Fuga de rutas o datos en el historial de Windows | `resultFile` viaja en la URL (H2) | Medio: el README lo prohíbe por diseño |
| R9 | Autorización no atada a la propuesta | `approvalId` no se usa; `allowed` lo decide el llamador (H5) | Alto |

## Propuestas

1. **Una sola fuente de verdad del contrato.** Definir en `apps/wires-pad-bridge` (o en `@wires/core`) un esquema Zod y constantes para: parámetros de URL, nombres externos de `inputArguments`, archivo de fila y archivo de resultado. El README del flujo, el ADR 0005, los tests y el flujo de PAD deben derivarse de ahí, no escribirse por separado.
2. **Alinear la URL con Microsoft.** `workflowId=<GUID>` (más `environmentId` si aplica), `inputArguments=<JSON escapado>` con los nombres exactos del flujo y `runId=<GUID>` generado por el puente. Eliminar `flowId`, `proposalId` y `resultFile` como query params sueltos.
3. **Implementar el archivo de fila en el lanzamiento.** Escribirlo de forma atómica (temporal + rename) en una ruta por corrida (`inbox/<runKey>.json`), con `runKey`, `proposalId`, `approvalId`, `contentHash` y `fila`; nunca reutilizar el archivo de otra corrida. Incluir `runKey` en la URL y en el resultado.
4. **Correlación obligatoria y verificada antes de cerrar.** Exigir en el resultado `runKey`, `proposalId` y `contentHash` no nulos; compararlos con lo registrado al lanzar, y que el hash venga de `approval.status` (no de un booleano del llamador). Persistir `pad_run_id` y el hash del resultado en `wires_executions`/auditoría.
5. **Un único formato de resultado, estricto.** Elegir el del README (en español, con `estado`, `mensaje`, `terminadoEn`) o el del código, pero uno solo; validarlo con esquema, límite de tamaño y lectura atómica, y mapear `SyntaxError`/`ENOENT` a errores de dominio. Distinguir `OK`, `ERROR` y `CANCELADO`.
6. **Modelar el diálogo y la cancelación.** Documentar que `launched` significa "URL despachada", no "flujo corrido"; esperar el resultado con timeout y tratar `CANCELADO` como ejecución pendiente/relanzable (o terminal, pero decidido y consistente entre runbook y README), no como error genérico. No llamar "obligatorio" a un diálogo que PAD permite desactivar.
7. **Unificar nombres.** `wires-pad-bridge` en todos lados (README del flujo incluido), y un solo nombre por argumento.

## Qué no verifiqué

- No ejecuté código, tests, typecheck ni `pnpm`: informe de solo lectura.
- No hay Power Automate Desktop instalado en este entorno: no probé el protocol handler `ms-powerautomate:`, el diálogo de confirmación, ni el mapeo real de query params a entradas del flujo.
- No hay binarios del flujo `RegistrarCompra` en el repo: el contrato del lado PAD se leyó solo de su README, no del flujo exportado.
- No verifiqué si algún proceso externo al repo escribe `rpa/power-automate/out/inbox/`: el grep cubre solo el árbol versionado.
- No verifiqué el comportamiento de `cmd /c start` con la URL codificada (expansión de `%`, límite de longitud): ya está tratado en `reports/wave-01/41-pad-url-contract.md` como hipótesis a probar en Windows.
- No verifiqué la forma exacta de `inputArguments` que espera el protocol handler cuando se invoca con `start` (JSON escapado vs URL-encoded).
- No revisé el cálculo real de `content_hash` en `@wires/core/approval-gate` ni si el flujo podría reproducirlo: aquí solo se contrasta el contrato documentado.
- No verifiqué la versión de PAD (MSI o Store) ni la configuración de diálogo de la máquina de la pyme.
