# 42 · Resultado y logs de Power Automate Desktop

- **Repo:** wires · **Fecha:** 2026-12-13
- **Tipo:** informe de solo lectura (no se ejecutó Power Automate ni se modificó el repo)
- **Tema:** contrato del archivo de resultado, `runId` antes de lanzar, archivos por corrida,
  lectura segura, rutas de logs de Power Automate, correlación con la fila escrita y cómo
  distinguir "el flujo falló" de "el humano canceló el diálogo".
- **Relación con el informe 21:** `21-power-automate-double-launch.md` cubre el doble lanzamiento
  de punta a punta. Este informe profundiza el lado de evidencia: qué deja una corrida, cómo se
  lee sin mentirse y qué se puede afirmar con eso. Donde un punto se repite es para encadenarlo
  con la decisión de estado, no para duplicar el análisis.

## Contexto

El diseño de wires hace que la salida a Power Automate cuelgue de la compuerta: una persona
aprueba el hash exacto de una propuesta, el Mensaje Receptor va a Hacienda sandbox y, si
Hacienda acepta, `wires-pad-bridge` lanza el flujo atendido `RegistrarCompra` en la máquina
Windows de la pyme. El flujo escribe la fila aprobada en el libro de compras y deja un archivo
de resultado; el puente lo lee y, solo si es `OK`, cierra el elemento de cola y deja la cadena de
auditoría (`docs/wires/proceso.md:35-38`,
`rpa/power-automate/RegistrarCompra/README.md:9-19`,
`docs/wires/adr/0005-power-automate-url-dialogo.md:9-17`).

Lo que ya existe en el repo:

- `apps/wires-pad-bridge/src/url.ts`: arma la URL y valida plataforma.
- `apps/wires-pad-bridge/src/launch.ts`: `launchPad()` y `readPadResult()`.
- `rpa/power-automate/RegistrarCompra/README.md`: contrato ilustrativo de entrada y resultado,
  rutas de logs y límites.
- `packages/wires-core/migrations/001_init.sql:181-215`: `wires_executions` con
  `estado IN ('PENDIENTE','EN_CURSO','OK','ERROR','CANCELADO')`, `intento` 1..3,
  `pad_run_id`, `terminado_en`.
- `packages/core/src/schemas/audit.ts:7-19`: eventos `PAD_LAUNCHED`, `PAD_RESULT`,
  `QUEUE_CLOSED`.
- `docs/wires/runbook.md:98-112`: procedimiento "Relanzar Power Automate" y cierre de cola.

Lo que Microsoft documenta (leído hoy en Microsoft Learn):

- La URL de corrida usa `workflowId` o `workflowName`, opcionalmente `environmentId`, y los
  argumentos del flujo dentro de `inputArguments` (JSON escapado). También admite `autologin` y
  `runId` ([Run desktop flows via URL or desktop shortcuts](https://learn.microsoft.com/en-us/power-automate/desktop-flows/run-desktop-flows-url-shortcuts)).
- `runId` es un GUID que **nombra la carpeta de logs**:
  `C:\Users\[Username]\AppData\Local\Microsoft\Power Automate Desktop\Console\Scripts\[Flow ID]\Runs\[Run ID]`
  (misma página).
- Solo puede correr **un flujo atendido a la vez**; si ya hay uno corriendo, la invocación de la
  URL **no lo vuelve a correr** (misma página).
- Por defecto PAD **siempre pide confirmación** al invocar por URL o acceso directo; se puede
  desactivar en la consola o por registro ([Governance](https://learn.microsoft.com/en-us/power-automate/desktop-flows/governance)).
- La carpeta de corrida contiene, al menos, `Actions.log` y `RunDefinition.json`; por defecto se
  limpian al terminar, salvo que se configuren `DisableRunFilesCleanup` o
  `KeepRunDefinitionFilesCopy`. `ExecutionLogsPath` puede mover `Actions.log`
  (Governance; [Configure desktop flow logs behavior](https://learn.microsoft.com/en-us/power-automate/desktop-flows/configure-desktop-flow-logs)).
- Los estados de corrida que muestra el portal son *succeeded, failed, canceled, skipped*
  ([Monitor run details](https://learn.microsoft.com/en-us/power-automate/desktop-flows/monitor-run-details)).
- La consola advierte: "Access to the flow run logs is a premium feature, which requires a
  Power Automate subscription"
  ([Power Automate console](https://learn.microsoft.com/en-us/power-automate/desktop-flows/console)).

## Hallazgos

### A. El contrato del archivo de resultado hoy no cierra

**H1 · El README y el código describen resultados distintos.** El README define
`{propuestaId, estado: "OK"|"ERROR"|"CANCELADO", runId, mensaje, terminadoEn}`
(`rpa/power-automate/RegistrarCompra/README.md:70-82`). `readPadResult()` espera
`{ok: boolean, runId: string|null, error: string|null}` y descarta `estado`
(`apps/wires-pad-bridge/src/launch.ts:32-51`). Si el flujo cumple el README, el puente devuelve
`ok: false` siempre: la cola nunca se cierra, aunque la fila se haya escrito. Es un falso
negativo fail-closed, pero es un contrato roto.

**H2 · `readPadResult()` acepta cualquier JSON con forma mínima.** No exige `runKey`,
`propuestaId`, `contentHash`, `terminadoEn` ni un estado conocido; un archivo con `{"ok": true}`
alcanza para que el puente crea que la corrida salió bien. Tampoco hay tope de tamaño, validación
de BOM/UTF-8, verificación de que el archivo sea regular (no symlink/junction), ni lectura
estable ante escritura concurrente. `readPadResult()` no tiene ninguna prueba: el único test del
paquete es `url.test.ts`.

**H3 · "Escribió la fila", "guardó el libro" y "escribió el resultado" son tres hechos distintos.**
El flujo puede escribir la fila y fallar al guardar o cerrar Excel (libro bloqueado, archivo
compartido, error a mitad de guardado). Un resultado `OK` solo prueba la última aserción que hizo
el flujo, no que la fila quedó persistida. Sin `filaIndice` + hash de la fila + reconciliación
contra el libro, un `OK` no es evidencia de escritura.

**H4 · El resultado no repite el hash que autorizó la escritura.** El README dice que el flujo
verifica `propuestaId` y `contentHash` al leer la entrada (`...README.md:13`), pero el resultado
no los devuelve. El puente no puede saber si el resultado corresponde al hash aprobado vigente o
a una versión anterior de la propuesta.

**H5 · El resultado no está autenticado y la URL que lo produce es manipulable.** `RutaResultado`
y `RutaEntrada` son entradas opcionales del flujo (`...README.md:23-28`). Cualquiera que abra la
URL `ms-powerautomate:` (historial de Windows, acceso directo, consola) puede invocar el flujo
con otras rutas. El archivo de resultado es, por diseño, un dato no confiable: sirve como
evidencia, no como autorización para cerrar la cola.

### B. `runId` y archivos por corrida

**H6 · La URL actual no lleva `runId` ni los parámetros que Microsoft documenta.**
`buildPadUrl()` produce `ms-powerautomate:/console/flow/run?flowId=...&proposalId=...&resultFile=...`
(`apps/wires-pad-bridge/src/url.ts:17-41`; test `apps/wires-pad-bridge/tests/url.test.ts:11-35`).
Microsoft usa `workflowId`/`workflowName`, `environmentId`, `inputArguments` y `runId`. Con
`flowId` la consola no encuentra el flujo ("the command is neglected if you don't specify either
the flow ID or flow name"); `proposalId` y `resultFile` como parámetros sueltos no son entradas
del flujo; y sin `runId` la carpeta de logs la nombra PAD con un GUID que el puente no conoce
antes de lanzar. El informe 21 ya señaló la forma de la URL (H1); acá importa la consecuencia:
**no hay correlación posible entre lanzamiento y carpeta de logs**.

**H7 · `pad_run_id` se guarda post hoc.** La columna existe (`001_init.sql:198`), pero el plan es
llenarla cuando el puente lee el resultado (spec § Flujo 4). Eso copia lo que el archivo declare,
no fija qué corrida se esperaba. Sin un `runKey` generado por el puente *antes* de lanzar, el
`runId` del resultado no prueba autoría.

**H8 · El `runId` del resultado no tiene fuente confiable.** Microsoft documenta `runId` como
parámetro de URL que nombra la carpeta de logs; **no** documenta que el flujo lo pueda leer como
variable. Si el flujo no lo recibe como entrada ni lo lee del archivo de entrada, el `runId` del
resultado queda vacío, inventado o ausente. Distinto es el id de la corrida en la nube
(FlowSession de Dataverse), que puede no coincidir con el GUID de la carpeta local. Hay que
nombrar los dos campos distinto y guardar ambos, o ninguno.

**H9 · Los archivos por propuesta se pisan entre intentos.** El README dice que entrada y
resultado se sobrescriben por propuesta (`...README.md:26-27,68`). En un reintento, el intento 2
puede pisar el resultado del intento 1 mientras el puente todavía lee el 1; o el puente puede leer
el `OK` viejo antes de que la corrida nueva escriba nada. Con nombres por corrida
(`<runKey>`) el problema desaparece.

### C. Lectura segura

**H10 · No hay escritura atómica del resultado.** PAD escribe archivos con acciones de texto; no
está documentado que la escritura sea atómica. El puente puede leer un archivo a medio escribir:
`JSON.parse` falla (bien, fail-closed) o, peor, el prefijo escrito ya es JSON válido y se acepta
un resultado incompleto. Hace falta escribir a temporal + renombrar, y del lado del puente leer
dos veces estable (tamaño y mtime) antes de aceptar.

**H11 · Lectura sin confinamiento de ruta ni límites.** `fs.readFile(filePath, "utf8")` sigue
symlinks/junctions, sin tope de tamaño ni timeout. Una ruta dentro de `out/` puede ser
redirigida por otro proceso del mismo usuario (junction sin privilegios de admin en Windows), y
un archivo gigante agota memoria. El puente debe leer solo desde una ruta fija derivada de
`runKey`, verificar `lstat` (archivo regular), `realpath` contenido en el directorio esperado,
tope de tamaño (por ejemplo 64 KiB) y parsear con un schema estricto.

**H12 · El resultado se puede leer antes de que la corrida exista.** Sin un marcador de inicio,
el puente no distingue "todavía no arrancó" de "ya terminó". Leer por polling solo por existencia
del archivo mezcla corridas viejas, nuevas y ajenas. El orden correcto es: marcador de inicio →
resultado; y rechazar todo resultado con `terminadoEn` anterior al lanzamiento.

### D. Logs

**H13 · Los logs de corrida no son un archivo de auditoría durable.** Microsoft documenta que
`Actions.log` y `RunDefinition.json` viven en
`%LOCALAPPDATA%\Microsoft\Power Automate Desktop\Console\Scripts\[Flow ID]\Runs\[Run ID]` y que
por defecto se limpian al terminar; se conservan solo con `DisableRunFilesCleanup=1` o
`KeepRunDefinitionFilesCopy=1` (Governance). La carpeta es por usuario de Windows y por
`Flow ID`: si PAD corre con otra cuenta, si se reinstala el flujo (nuevo Flow ID) o si el perfil
se mueve, la ruta cambia. Guardar "la ruta de los logs" en la auditoría sin el hash del archivo
no prueba nada: para cuando alguien la abra, el archivo puede no existir.

**H14 · Hay varias familias de logs y no son equivalentes.** (a) `Actions.log` local de la
corrida, con detalle por acción; (b) `RunDefinition.json`, copia de la definición de la corrida;
(c) logs del diseñador en `%LOCALAPPDATA%\Microsoft\Power Automate Desktop\Designer\Scripts\<scriptId>\Runs\<runId>\Actions.log`,
solo si `EnableDesignerExecutionLogs=1`; (d) logs de acción subidos a Dataverse (`FlowSession` /
`FlowLog`), que son de la nube y requieren licencia premium; (e) `VideoLogs` para corridas
desatendidas; (f) el zip de logs de máquina que exporta el troubleshooter para problemas de
conectividad. El runbook manda mirar "los logs en `...\Console\Scripts\[Flow ID]\Runs\[Run ID]`"
(`docs/wires/runbook.md:105`), que es la familia (a), la más frágil.

**H15 · En el plan gratis, el acceso a los logs de corrida puede ser limitado.** La consola de
Microsoft dice que "Access to the flow run logs is a premium feature". No verifiqué qué parte
aplica al `Actions.log` local en la versión gratis; hay que probarlo en la máquina real antes de
prometer que el runbook tendrá logs disponibles siempre.

**H16 · Los logs contienen datos personales y de la fila completa.** `Actions.log` registra
entradas y salidas de acciones: nombres del emisor, cédulas, montos, la fila escrita, rutas
locales. Si el agente o la consola los muestran, hay que redactarlos (`redactAuditText`) y
envolverlos como dato no confiable (`untrustedWrap`): un log puede contener texto de una factura
con instrucciones escondidas. Además hay que definir retención y borrado.

### E. Correlación con la fila escrita

**H17 · La fila del libro no referencia la corrida.** `FilaLibroSchema` no tiene `propuestaId`,
`runKey`, `runId` ni `contentHash` (`packages/core/src/schemas/proposal.ts:8-21`). La única
referencia natural es la clave de Hacienda, que detecta duplicados por factura pero no atribuye
la escritura a una corrida. Sin columna de control o sidecar, "esta fila la escribió esta
corrida" solo se puede inferir de un log local mutable.

**H18 · La cadena de auditoría prevé los eventos, pero no los datos que los atan.** Existen
`PAD_LAUNCHED`, `PAD_RESULT` y `QUEUE_CLOSED` (`packages/core/src/schemas/audit.ts:7-19`), pero
no hay un esquema de payload que exija `runKey`, hash del resultado, hash de la fila, índice y
clave. Sin esos campos, la vista "¿Por qué?" no puede encadenar correo → propuesta → aprobación →
resultado → fila.

**H19 · Los logs pueden testificar la escritura, pero no son prueba.** `Actions.log` muestra lo
que la acción de Excel recibió como entrada; no prueba que Excel lo haya guardado en disco. Y es
mutable por el mismo usuario: un hash guardado en la cadena de auditoría detecta el cambio, no lo
impide. La prueba de la fila tiene que venir del libro (reconciliación) más un sidecar o columna
de control que el flujo escriba junto con la fila.

### F. Fallo del flujo vs cancelación humana

**H20 · `CANCELADO` no puede escribirse cuando se cancela el diálogo externo.** El diálogo de
confirmación de PAD ocurre **antes** de que el flujo arranque: si la persona cancela, no hay
flujo, no hay acción, no hay archivo de resultado. El README afirma que si se cancela "el
resultado queda como `CANCELADO`" (`...README.md:42`). Eso no lo puede escribir el flujo. A lo
sumo, `CANCELADO` puede representar otra cosa: que el flujo arrancó y una persona canceló un
diálogo *interno* (un selector de archivo, un cuadro de mensaje con botón Cancelar) o que el flujo
detectó un timeout propio. Son eventos distintos y no deben compartir estado.

**H21 · La ausencia de resultado es ambigua por naturaleza.** No hay archivo de resultado en al
menos seis casos: (1) la persona canceló el diálogo externo; (2) PAD estaba ocupado y la URL se
ignoró; (3) PAD estaba cerrado, sin instalar o sin sesión; (4) el flujo arrancó y crasheó antes de
escribir el resultado; (5) el flujo terminó pero no pudo escribir el archivo (permisos, disco,
ruta); (6) el resultado se escribió en otra ruta (porque PAD pidió la entrada faltante y la
persona la cambió). "No hay resultado" no es "falló" ni es "canceló": es "no sé".

**H22 · La carpeta de logs distingue "arrancó" de "no arrancó" solo si se verifica su ciclo de
vida.** Si PAD crea `Runs\<runId>` al aceptar la confirmación, su presencia es evidencia de
inicio. Si la crea al terminar, o si la limpieza la borra al terminar, no sirve. No verifiqué ese
ciclo de vida. Por eso la señal de inicio debe venir del propio flujo (un archivo marcador como
primera acción), no de una carpeta cuyo comportamiento no controlamos.

## Riesgos

| # | Riesgo | Disparador | Impacto |
| --- | --- | --- | --- |
| R1 | Cola cerrada con un resultado viejo | Resultado por propuesta, reintento, sin `runKey` | Alto: se audita una corrida que no escribió la fila |
| R2 | Cola cerrada con un resultado falso | URL invocada con otra `RutaResultado`, archivo editable por el usuario | Alto: se salta el control humano |
| R3 | Cola colgada para siempre | Diálogo sin confirmar, PAD ocupado, URL ignorada, sin timeout | Medio: el documento no avanza |
| R4 | Cancelación contada como fallo | Ausencia de resultado mapeada a `ERROR`/`CANCELADO` | Medio: se consumen los 3 intentos sin corridas reales |
| R5 | Crash contado como cancelación | Ausencia de resultado mapeada a `CANCELADO` | Medio: reintentos infinitos o cierre incorrecto |
| R6 | Fila escrita y libro no guardado | Error de Excel después de escribir | Alto: reintento duplica la fila |
| R7 | Resultado parcial aceptado | Lectura durante escritura no atómica | Medio: estado incorrecto |
| R8 | Evidencia perdida | Limpieza por defecto de `Actions.log`/`RunDefinition.json` | Medio: no hay nada que auditar después |
| R9 | PII en logs/resultado | Log completo mostrado, enviado al modelo o versionado | Alto: fuga de datos de la pyme |
| R10 | `runId` repetido o ausente | URL sin `runId`, dos lanzamientos con el mismo GUID | Medio: logs pisados, atribución imposible |
| R11 | Escritura arbitraria del flujo | URL replicada con `RutaEntrada`/`RutaResultado` elegidas por el atacante | Alto: el flujo escribe bajo permisos del usuario |
| R12 | Dos definiciones de "OK" | README (`estado`) vs código (`ok`) | Medio: falsos negativos o aceptación laxa |

## Propuestas

Ordenadas por prioridad. P1-P4 son las que considero bloqueantes para M4.

### P1 · `runKey` generado y persistido antes de lanzar

1. El puente genera `runKey = crypto.randomUUID()` por lanzamiento (nunca se reutiliza).
2. En una transacción inserta `wires_executions` (`paso='pad'`, `estado='EN_CURSO'`,
   `intento=n`, `pad_run_id=runKey`, `respuesta_ref` = directorio de corrida esperado) con un
   snapshot de `approval_id`, `approval_content_hash`, `fila_libro_sha256` y
   `approval_valid_at_launch`. Solo si el insert gana el índice único parcial se abre la URL.
3. La URL incluye `runId=<runKey>` además de `workflowId`/`environmentId` e `inputArguments`.
4. Agregar `CREATE UNIQUE INDEX ... ON wires_executions (pad_run_id) WHERE pad_run_id IS NOT NULL`.
5. Si la apertura de la URL falla, la misma fila pasa a `ERROR` con código `NO_INICIADO` y **no**
   consume intento.

Esto hace determinista la carpeta `Runs\<runKey>` y ata la corrida a la fila de ejecución antes
de que PAD exista.

### P2 · Contrato de archivos por corrida, no por propuesta

```text
rpa/power-automate/out/
  runs/<runKey>/
    input.json      (inmutable, create-exclusive; lo escribe el puente)
    started.json    (primera acción del flujo)
    result.json     (temporal + rename; lo escribe el flujo)
    flow.log        (log propio del flujo; opcional)
```

`input.json` (mínimo): `schema`, `runKey`, `propuestaId`, `contentHash`, `fila`,
`aprobadoPor` (enmascarado), `aprobadoEn`, `rutaLibro`, `esperadoEn`.

`started.json` (mínimo): `schema`, `runKey`, `propuestaId`, `contentHash`, `iniciadoEn`,
`recibidos` (los argumentos que efectivamente llegaron). Es la prueba de que el diálogo externo
se confirmó y el flujo arrancó; se escribe **antes** de tocar el libro.

`result.json` (mínimo, todos los campos obligatorios, `strict`):

```json
{
  "schema": "wires.pad.result/v1",
  "runKey": "<GUID>",
  "propuestaId": "<uuid>",
  "contentHash": "<sha256>",
  "estado": "OK | ERROR | CANCELADO_EN_FLUJO | DUPLICADO | VALIDACION_FALLIDA",
  "runId": "<GUID que el flujo recibió, o null>",
  "iniciadoEn": "2026-12-13T10:00:00-06:00",
  "terminadoEn": "2026-12-13T10:05:00-06:00",
  "libro": { "ruta": "...", "hoja": "...", "filaIndice": 123, "filaHash": "<sha256>" },
  "escritura": { "confirmada": true, "guardado": true },
  "error": { "codigo": "...", "accionIndice": 12, "accionNombre": "...", "mensaje": "..." },
  "entorno": { "usuarioWindows": "...", "maquina": "...", "versionPad": "..." }
}
```

`error` es `null` si `estado = OK`; `libro` es `null` si no se escribió. `terminadoEn` debe ser
mayor o igual que `iniciadoEn`, que a su vez debe ser mayor o igual que el lanzamiento. El flujo
nunca sobrescribe un `result.json` existente: si ya existe, termina con `DUPLICADO`.

Regla de nombre: la ruta de resultado la deriva el flujo de `runKey` bajo una base fija. **No** se
acepta `RutaResultado` desde la URL (ver P5).

### P3 · Máquina de estados del puente con timeouts y estados explícitos

Estados del puente (distintos del `estado` de la DB, que hay que mapear explícitamente):
`NO_INICIADO`, `EN_CURSO`, `OK`, `ERROR`, `CANCELADO_EN_FLUJO`, `AMBIGUO`.

| started.json | result.json | carpeta `Runs\<runKey>` | Estado | ¿Consume intento? | Acción |
| --- | --- | --- | --- | --- | --- |
| no, tras `T_conf` | no | no | `NO_INICIADO` | No | La persona declara: cancelé el diálogo / PAD ocupado / no lo vi. Relanzar con `runKey` nuevo |
| no | no | sí | `AMBIGUO` | Sí | Revisar logs; reconciliar libro |
| sí | no, tras `T_flujo` | sí o no | `AMBIGUO` | Sí | Revisar `Actions.log`; reconciliar libro |
| sí | `OK` y match | cualquiera | `OK` | Sí | Cerrar cola solo si el libro concilia |
| sí | `ERROR` | cualquiera | `ERROR` | Sí | Runbook; relanzar tras decisión |
| sí | `CANCELADO_EN_FLUJO` | cualquiera | `CANCELADO_EN_FLUJO` | Decisión humana | No cerrar como OK |
| cualquiera | mismatch, viejo o dos resultados | cualquiera | `AMBIGUO` | No cerrar | Persona |

Reglas:
- `T_conf` es el tiempo máximo para que aparezca `started.json`; `T_flujo` el máximo de la corrida
  completa y debe ser mayor que el timeout propio del flujo.
- Un resultado solo se acepta si `runKey` y `contentHash` coinciden con el registro de
  lanzamiento y `terminadoEn >= lanzadoEn`.
- `CANCELADO` del diálogo externo **nunca** se infiere de un archivo: se declara en el puente por
  la persona (o se deja como `NO_INICIADO`).
- Nunca cerrar la cola por ausencia de resultado. Nunca cerrar como OK solo por el archivo.
- Registrar en la auditoría qué se sabía y cuándo: `PAD_LAUNCHED` al abrir la URL,
  `PAD_RESULT` al leer, `QUEUE_CLOSED` solo después de la conciliación.

### P4 · Lectura segura del resultado

1. Ruta fija `out/runs/<runKey>/result.json`; jamás una ruta que venga del archivo o de la URL.
2. `lstat`: archivo regular, no symlink/junction; `realpath` contenido (case-insensitive en
   Windows) en `out/runs/<runKey>/`.
3. Tope de tamaño (64 KiB) y lectura con timeout.
4. Leer dos veces con una pausa corta; aceptar solo si tamaño y mtime no cambiaron.
5. Quitar BOM, decodificar UTF-8 estricto, `JSON.parse`, validar con Zod `strict` (P2).
6. Rechazar si falta algún campo, si el estado es desconocido o si las fechas no son coherentes.
7. Calcular SHA-256 del archivo y guardarlo con la ruta, tamaño y mtime en el payload de
   `PAD_RESULT`.
8. Si algo falla: `AMBIGUO`, no `ERROR` automático.

### P5 · Achicar la superficie de la URL y no confiar en sus parámetros

- Arreglar `buildPadUrl()` al formato documentado: `workflowId`, `environmentId`,
  `inputArguments` (JSON escapado y codificado) y `runId`. Eliminar `flowId` suelto.
- No pasar rutas de salida por la URL. Si hace falta `runKey` para que el flujo encuentre su
  carpeta, va como entrada técnica en `inputArguments` (no es dato de negocio ni personal).
- El flujo valida que `runKey` sea un GUID y deriva todas las rutas de una base fija.
- Tests de URL: comparar los parámetros parseados contra los nombres documentados por Microsoft;
  un test que falle si aparece `flowId`, `proposalId` o `resultFile` como parámetros sueltos.

### P6 · Correlación con la fila: sidecar o columna de control

- Agregar a la fila una columna de control (visible u oculta) `Ref. interna` con
  `runKey`/`propuestaId`, **o** un sidecar `out/runs/<runKey>/ledger-index.jsonl` que el flujo
  appendea con `{runKey, propuestaId, contentHash, clave, libro, hoja, filaIndice, filaHash, escritoEn}`.
- El sidecar no es prueba por sí solo: el flujo puede escribir la fila y crashear antes del
  append, o al revés. La reconciliación diaria compara libro ↔ sidecar ↔ `wires_executions` y
  reporta huérfanas; no las borra sola.
- Payload de auditoría mínimo:
  - `PAD_LAUNCHED`: `runKey`, `intento`, `flowId`, `environmentId`, `inputSha256`,
    `resultPathEsperado`, `logFolderEsperado`, `dialogoExternoHabilitado` (leído de registro),
    `approvalContentHash`.
  - `PAD_RESULT`: `runKey`, `estado`, `resultSha256`, `runIdDeclarado`, `filaIndice`, `clave`,
    `logFolderExiste`, `actionsLogSha256` (si existe).
  - `QUEUE_CLOSED`: `resultSha256`, referencia al evento `PAD_RESULT`, `conciliadoLibro: true`.

### P7 · Retención deliberada de logs y manejo de PII

- Si se quiere conservar `Actions.log`/`RunDefinition.json`, configurar en la máquina de la pyme
  `DisableRunFilesCleanup=1` y `KeepRunDefinitionFilesCopy=1` (documentado en Governance), y
  definir una política de borrado. Es una decisión de la pyme, no del repo.
- Al cerrar cada corrida, guardar hash + tamaño + mtime de `Actions.log`, no su contenido.
- Para mostrar logs: leer solo un extracto con tope, redactar (`redactAuditText`), envolver como
  no confiable y nunca mandarlos completos al modelo. Los logs locales no se versionan.

### P8 · Pruebas sin PAD real

- Driver falso de PAD que escribe, según el caso: `started.json` + `result.json` OK; solo
  `started.json`; solo `result.json`; resultado viejo; resultado parcial; dos resultados;
  `result.json` con `runKey` ajeno; `estado` desconocido; `OK` sin `runId`.
- Reloj inyectado para probar `T_conf`/`T_flujo` sin sleeps reales.
- Test de que un `result.json` agregado después del timeout no revive la ejecución.
- Test de que `NO_INICIADO` no consume intento y de que `AMBIGUO` no cierra la cola.
- Checklist manual de aceptación en Windows (fuera de CI): confirmar que `Runs\<runKey>` aparece,
  cuándo aparece, qué contiene y qué queda al cancelar el diálogo.

### P9 · Corregir la documentación junto con el código

- `RegistrarCompra/README.md`: eliminar `CANCELADO` como resultado escribible por el diálogo
  externo; explicar que el diálogo cancelado no produce corrida y que el puente lo trata como
  `NO_INICIADO` declarado.
- Documentar el contrato real (`schema`, campos, estados), la ruta por corrida y la vida de los
  logs (limpieza por defecto; premium para logs en la nube).
- `runbook.md`: "Relanzar Power Automate" debe mirar `started.json`/`result.json` antes que la
  carpeta de logs, y no debe cerrar la cola sin conciliar el libro.

## Qué no verifiqué

- No ejecuté Power Automate ni el flujo `RegistrarCompra`: no hay PAD instalado en este entorno y
  el repo no incluye el flujo exportado. Todo el comportamiento de PAD es análisis documental.
- No verifiqué **cuándo** se crea `Runs\<runId>` (al invocar la URL, al aceptar el diálogo, al
  arrancar el flujo o al terminar), ni si sobrevive a una falla o a la limpieza por defecto.
- No verifiqué si cancelar el diálogo externo deja carpeta de logs, entrada en el historial de
  corridas o algún registro en Dataverse. Tampoco si el estado "canceled" del portal aplica a una
  corrida local atendida cancelada antes de arrancar.
- No verifiqué si el flujo puede leer el `runId` de la URL como variable, ni si dos invocaciones
  con el mismo `runId` comparten o pisan la carpeta.
- No verifiqué el contenido completo de la carpeta de corrida: `Actions.log` y
  `RunDefinition.json` están documentados; no confirmé otros archivos (por ejemplo `status.json`).
- No verifiqué si las acciones de PAD permiten escritura atómica (temporal + rename),
  creación exclusiva de archivos, append a JSONL, o si el bloque de error corre cuando se detiene
  el flujo a mano o cuando el proceso crashea.
- No verifiqué el comportamiento exacto de "On error" por flujo ni qué pasa con el bloque de
  manejo de error si la persona cierra la ventana de PAD.
- No verifiqué qué muestra el diálogo de confirmación (si incluye argumentos) ni si se puede
  distinguir una invocación de otra.
- No verifiqué qué parte del acceso a logs es premium en el plan gratuito; solo leí la advertencia
  de la consola.
- No probé la lectura concurrente del archivo de resultado mientras PAD lo escribe, ni la
  atomicidad real de Excel al guardar.
- No verifiqué versiones de PAD instaladas, latencias reales ni el comportamiento en la máquina
  de la pyme.
- No revisé el resto del pipeline (UiPath, cola de Orchestrator, Hacienda) salvo lo necesario para
  ubicar este paso.
