# 21 · Doble lanzamiento de Power Automate

- **Repo:** wires · **Fecha:** 2026-12-13
- **Tipo:** informe de solo lectura (no se ejecutó código ni se modificó el repo)
- **Tema:** el paso de salida `pad`: URL `ms-powerautomate:/console/flow/run`, un solo
  argumento de negocio (id de propuesta), ventana de doble clic, diálogo de confirmación
  como segundo control, archivo de resultado y atribución de la corrida que escribió la fila.

## Contexto

El diseño de wires (spec `spec-bot-rpa.md`, producto renombrado a wires) hace que la salida
a Power Automate cuelgue de la compuerta: una persona aprueba el hash exacto de una
propuesta, `fiscal-outbox` manda el Mensaje Receptor al sandbox de Hacienda y, si Hacienda
acepta, `wires-pad-bridge` lanza el flujo atendido `RegistrarCompra` por la URL
`ms-powerautomate:/console/flow/run` con el id de la propuesta como único dato de negocio
(`docs/wires/adr/0005-power-automate-url-dialogo.md:7-11`). Power Automate muestra su
diálogo de confirmación, que se deja encendido como segundo control humano; el flujo lee la
fila ya aprobada, la escribe en el libro de compras y deja un archivo de resultado que el
puente lee para cerrar el elemento de cola (`docs/wires/proceso.md:35-38`,
`rpa/power-automate/RegistrarCompra/README.md:9-19`).

El estado persistente previsto es `wires_executions`: `paso IN ('hacienda','pad')`,
`estado IN ('PENDIENTE','EN_CURSO','OK','ERROR','CANCELADO')`, `intento` 1..3,
`respuesta_ref`, `pad_run_id` y `terminado_en`, con un índice único parcial que impide dos
ejecuciones vivas para la misma aprobación y paso
(`packages/wires-core/migrations/001_init.sql:181-215`). La auditoría encadenada prevé los
eventos `PAD_LAUNCHED`, `PAD_RESULT` y `QUEUE_CLOSED`
(`packages/core/src/schemas/audit.ts:7-20`).

Microsoft documenta el mecanismo (Microsoft Learn, *Run desktop flows via URL or desktop
shortcuts*, actualizado 2026-11-23):

- La URL lleva `workflowId` o `workflowName`, opcionalmente `environmentId`, y los
  argumentos del flujo dentro de `inputArguments` (JSON escapado y codificado). También
  admite `runId` (GUID) para nombrar la carpeta de logs y `autologin`.
- **Solo puede correr un flujo atendido a la vez** en la máquina.
- **Si un flujo ya está corriendo, la invocación de la URL no lo vuelve a correr.**
- Por defecto PAD **siempre** pide confirmación al invocar por URL o acceso directo; el
  diálogo se puede desactivar en ajustes de la consola o por registro de Windows.
- Si `inputArguments` no incluye todas las entradas del flujo, la consola **pide las que
  falten** durante la corrida.

Nada de esto está implementado todavía: no existe `apps/wires-pad-bridge` ni el flujo
exportado `RegistrarCompra` en el repo (`package.json` ya referencia apps que no están),
así que este informe es análisis de diseño, no de comportamiento observado.

## Hallazgos

### H1 · La URL ilustrativa del README no es la URL que documenta Microsoft

El README muestra `ms-powerautomate:/console/flow/run?environmentId=<ENV>&flowId=<FLOW>&PropuestaId=<ID>`
(`rpa/power-automate/RegistrarCompra/README.md:37`). Microsoft usa `workflowId` (no
`flowId`) y no admite parámetros de negocio sueltos: el id de propuesta tiene que viajar
dentro de `inputArguments={"PropuestaId":"..."}`. El propio README aclara que los nombres
exactos los define Microsoft y que el puente los copia de ahí
(`...README.md:41`), pero el ejemplo queda como fuente de error para quien implemente el
puente mirando el README. Además, si el flujo tiene entradas opcionales
(`RutaEntrada`, `RutaResultado`, `RutaLibroCompras`) y no vienen en `inputArguments`, PAD
las va a pedir por pantalla después del diálogo de confirmación, lo que agrega una
interacción más por corrida y una oportunidad de que dos corridas usen rutas distintas.

### H2 · El id de propuesta identifica el negocio, no la corrida

El id de propuesta es estable entre intentos, relanzamientos y ejecuciones del mismo paso.
No hay en la URL, ni en el nombre del archivo de entrada, ni en el nombre del archivo de
resultado, ningún discriminador de intento o de corrida: `wires_executions.intento` existe
solo del lado de wires (`001_init.sql:194`) y PAD nunca lo ve. Dos lanzamientos de la misma
propuesta son indistinguibles para Power Automate.

### H3 · El archivo de resultado se sobrescribe por propuesta (última corrida gana)

`RutaResultado` por defecto es `rpa/power-automate/out/results/<PropuestaId>.result.json`
y el archivo de entrada también se sobrescribe por propuesta
(`rpa/power-automate/RegistrarCompra/README.md:26-27,68`). Si hay dos corridas para la misma
propuesta, la segunda pisa el resultado de la primera. El puente puede leer el `OK` de la
corrida 1 mientras la corrida 2 sigue pendiente, o descartar el `OK` real de la 1 porque la
2 escribió `ERROR` después. El campo `runId` del resultado lo declara el propio archivo: sin
un valor esperado registrado antes del lanzamiento, no prueba autoría.

### H4 · No hay binding previo entre `pad_run_id` y el lanzamiento

La columna `pad_run_id` existe (`001_init.sql:198`), pero el plan es guardarla recién
cuando el puente lee el resultado (`spec-bot-rpa.md:267`). Eso es atribución *post hoc*: se
copia lo que dijo el archivo, no se fija qué corrida se esperaba. Tampoco hay índice único
sobre `pad_run_id`, así que el mismo id de corrida podría quedar asociado a dos filas de
ejecución.

### H5 · El índice único de ejecuciones vivas protege la base, no la máquina

`wires_executions_one_live_idx` impide dos filas vivas para la misma aprobación y paso
(`001_init.sql:211-215`), pero solo si la fila se inserta: no impide abrir la URL directamente
(historial de Windows, acceso directo, otro proceso del puente o una persona pegando la URL),
y deja de proteger en cuanto la primera fila pasa a `ERROR`, `CANCELADO` u `OK`, que es
exactamente cuando se habilita un reintento legítimo. También hay que respetar el orden
insertar-antes-de-lanzar; si el puente lanza primero y registra después, la ventana queda
abierta.

### H6 · La ventana de doble clic no está cubierta por la garantía de Microsoft

"Si un flujo ya está corriendo, la invocación no lo vuelve a correr" cubre solo el período en
que PAD ya considera la corrida en ejecución. La ventana de doble clic es el intervalo entre
la primera activación del protocolo `ms-powerautomate:` y el momento en que PAD marca el
flujo como corriendo (diálogo pendiente, recolección de entradas, arranque), más el intervalo
entre el fin de la corrida y el procesamiento del resultado por el puente. Ahí una segunda
activación no está documentada como descartada, y un doble clic sobre un enlace de protocolo
puede disparar dos activaciones antes de que aparezca cualquier diálogo. Después de que la
primera corrida termina, una segunda invocación corre normalmente y escribe otra fila.

### H7 · El diálogo de confirmación no distingue corridas y no es un candado

El diálogo confirma la invocación externa, no la identidad de la propuesta ni del intento
(no verifiqué qué muestra exactamente). Si hay dos invocaciones pendientes, la persona puede
confirmar ambas, o confirmar la segunda creyendo que es la primera. Además el diálogo se
puede desactivar globalmente en ajustes de la consola o por registro (Microsoft Learn), así
que el "segundo control humano" es una configuración, no un invariante que el puente pueda
verificar. Y si la persona cancela el diálogo, la corrida no arranca: el flujo no puede
escribir `CANCELADO` en el resultado, porque nunca llegó a ejecutarse. El README afirma que
el resultado queda `CANCELADO` (`...README.md:42,82`); eso probablemente no es
implementable dentro del flujo y el puente tiene que inferir la cancelación por ausencia.

### H8 · PAD ocupado = invocación ignorada en silencio

Como solo corre un flujo atendido a la vez, una URL para la propuesta A puede ser ignorada
mientras corre el flujo B (u otro lanzamiento de A). No va a aparecer archivo de resultado.
Sin timeout y sin un estado "no iniciado", el elemento de cola queda `EN_CURSO` para
siempre o se marca `CANCELADO` por error, consumiendo un intento que en realidad no se usó.
El parámetro `runId` de la URL ayuda a detectarlo: si el puente genera el GUID y lo incluye,
puede comprobar si existe la carpeta de logs de esa corrida (si PAD la crea al arrancar; ver
"No verifiqué").

### H9 · Un resultado viejo puede cerrar la cola antes que la nueva corrida

Si el puente no aparta o borra el resultado anterior antes de relanzar, puede leer el `OK`
de la corrida previa de inmediato y cerrar el elemento de cola mientras la corrida nueva
todavía no escribió nada. Con nombres por propuesta esto no es un caso raro: es el caso
normal del reintento.

### H10 · La fila del libro no dice qué corrida la escribió

`FilaLibroSchema` no incluye `propuestaId`, `runId` ni `contentHash`
(`packages/core/src/schemas/proposal.ts:8-21`). La clave de Hacienda es la única referencia
natural de la fila, y sirve para detectar duplicados por factura, pero no para atribuir la
escritura a una corrida. Hoy la trazabilidad dependería del archivo de resultado y de los
logs locales de PAD
(`%LOCALAPPDATA%\Microsoft\Power Automate Desktop\Console\Scripts\[Flow ID]\Runs\[Run ID]`,
`...README.md:86-89`), que son rutas locales, mutables y sobrescribibles. Los eventos
`PAD_LAUNCHED`/`PAD_RESULT`/`QUEUE_CLOSED` existen, pero nada ata la fila del libro al
evento.

### H11 · Carrera sobre el archivo de entrada

`inbox/<PropuestaId>.json` se sobrescribe por propuesta (`...README.md:68`). Si el intento 2
lo escribe mientras el intento 1 lo lee, el flujo puede validar el hash de un contenido y
escribir otro, o leer la fila nueva después de que la persona aprobó la vieja. El chequeo de
`propuestaId` + `contentHash` dentro del flujo reduce el daño, pero no elimina la ventana
entre leer, verificar y escribir.

### H12 · El resultado no repite `contentHash` ni el hash del archivo de entrada

El esquema de resultado es `propuestaId`, `estado`, `runId`, `mensaje`, `terminadoEn`
(`...README.md:72-80`). El flujo verifica `contentHash` al leer la entrada, pero no lo
devuelve. El puente no puede confirmar que el resultado corresponde al hash aprobado vigente;
si la propuesta se editó entre el lanzamiento y el resultado, podría cerrar la cola con una
aprobación que ya no es válida. El runbook pide revisar `approval.status` antes de
relanzar (`docs/wires/runbook.md:101`), pero no antes de cerrar.

### H13 · "Escribió la fila" y "guardó el libro" no son lo mismo

En Excel, PAD puede escribir la fila y fallar al guardar o cerrar (libro bloqueado por la
persona, archivo compartido, error a mitad de guardado). El resultado puede quedar `ERROR`
con la fila ya escrita, o `OK` con el guardado incompleto. Un reintento a ciegas duplica la
fila. La única defensa es que el flujo sea idempotente al escribir (ver P3) y que el puente
reconcilie contra el libro.

### H14 · El conjunto de estados no distingue "no iniciado" ni "ambiguo"

`ERROR` está definido como "falló y no se reintenta solo" y `CANCELADO` como "el usuario
canceló el diálogo" (`001_init.sql:186-193`). No hay estado para "la URL fue ignorada porque
PAD estaba ocupado" (reintentable) ni para "aparecieron dos resultados posibles" (requiere
persona). Meter esos casos en `ERROR`/`CANCELADO` pierde información y puede consumir el
límite de 3 intentos sin que hubiera corridas reales.

## Riesgos

| # | Riesgo | Disparador | Impacto |
| --- | --- | --- | --- |
| R1 | Fila duplicada en el libro de compras | Doble clic, relanzamiento, URL del historial, reintento tras error ambiguo | Alto: error contable/fiscal, dos filas por la misma factura |
| R2 | Cierre de cola con el resultado de otra corrida | Archivo de resultado sobrescrito o viejo | Alto: se audita una corrida que no escribió la fila |
| R3 | Fila escrita sin ejecución ni auditoría (huérfana) | Segunda corrida después de cerrar la cola | Alto: rompe "0 filas sin aprobación válida" |
| R4 | Cola colgada para siempre | PAD ocupado, diálogo sin responder, URL ignorada | Medio: el documento no avanza ni se reintenta |
| R5 | Intento consumido sin corrida real | Marcar `CANCELADO`/`ERROR` cuando en realidad no arrancó | Medio: llega al límite de 3 antes de tiempo |
| R6 | Segundo control desactivado sin aviso | Ajuste de consola o registro de Windows | Medio: desaparece la confirmación humana y nadie lo nota |
| R7 | Confirmación múltiple por confusión | Dos diálogos idénticos pendientes | Medio: R1 |
| R8 | Entrada leída a medias / mixta | Sobrescritura del inbox entre intentos | Medio: fila incorrecta o hash inconsistente |
| R9 | Resultado JSON parcial | PAD escribe sin atomicidad y el puente lee durante la escritura | Bajo/Medio: error de parseo o falso negativo |
| R10 | Deriva documental | README con `flowId`/`PropuestaId` suelto y `CANCELADO` inalcanzable | Bajo: implementación equivocada por seguir el README |

## Propuestas

Ordenadas por prioridad. P1-P3 son las que considero bloqueantes para M4.

### P1 · Reclamar la ejecución en la base antes de lanzar, con `pad_run_id` generado por el puente

1. El puente genera un `runKey` (GUID) por lanzamiento.
2. En una transacción inserta la fila `wires_executions` (`paso='pad'`, `estado='EN_CURSO'`,
   `intento=n`, `pad_run_id=runKey`) y solo si el insert gana (índice único parcial) abre la
   URL. Si el insert falla, no lanza nada.
3. La URL incluye `runId=<runKey>` (parámetro documentado por Microsoft), además de
   `workflowId`/`environmentId` e `inputArguments`.
4. Si el lanzamiento falla, la misma fila pasa a `ERROR` con código "NO_INICIADO" (no se
   crea otro intento).
5. Agregar `CREATE UNIQUE INDEX ... ON wires_executions (pad_run_id) WHERE pad_run_id IS NOT NULL`
   para que una corrida de PAD no pueda atribuirse a dos ejecuciones.

Esto ata la corrida a la fila de ejecución *antes* de que PAD exista, y hace que el logs
folder (`Runs\<runKey>`) sea determinista.

### P2 · Archivos por corrida, no por propuesta; resultado mínimo verificable

Contrato propuesto:

- Entrada: `rpa/power-automate/out/inbox/<runKey>.json` con `runKey`, `propuestaId`,
  `contentHash`, `fila`, `aprobadoPor` (enmascarado) y `aprobadoEn`.
- Resultado: `rpa/power-automate/out/results/<runKey>.result.json` con `runKey`,
  `propuestaId`, `contentHash`, `estado` (`OK|ERROR|CANCELADO|DUPLICADO|NO_INICIADO`),
  `runId` de PAD, `mensaje`, `iniciadoEn`, `terminadoEn`, `libro` y `filaIndice`.
- Escritura atómica del resultado (temporal + rename) y nunca sobrescribir un resultado de
  otro `runKey`.
- El puente acepta un resultado solo si `runKey` y `contentHash` coinciden con su registro
  de lanzamiento y `terminadoEn >= lanzadoEn`; cualquier otra cosa es ambigua y va a una
  persona, no cierra la cola.

Sobre "un solo argumento": el id de propuesta sigue siendo el único argumento **de
negocio**, pero `runKey` es un identificador técnico de correlación. Opciones, en orden de
preferencia:

1. Pasarlo como entrada técnica adicional (`runKey`) en `inputArguments`; no es dato
   personal ni de negocio y el README ya prevé entradas opcionales.
2. Mantener un solo argumento y escribir el `runKey` dentro del archivo de entrada; el flujo
   calcula la ruta de resultado a partir de ese campo. Es más frágil por la carrera H11,
   pero funciona si el flujo reclama la propuesta antes de leer (P3) y el puente serializa
   lanzamientos.

### P3 · Idempotencia dentro del flujo (la única defensa que cubre la URL directa)

Antes de escribir:

1. Crear de forma exclusiva un reclamo por propuesta, por ejemplo
   `out/claims/<PropuestaId>.lock` (si ya existe, terminar con `DUPLICADO` sin escribir).
2. Verificar en el libro si ya hay una fila con la misma clave (o con la referencia interna
   de wires) y, si existe, terminar con `DUPLICADO` sin escribir.
3. Escribir la fila y dejarla referenciada (P4).
4. Solo liberar el reclamo si se comprobó que no se escribió nada; si quedó una escritura
   dudosa, dejarlo y exigir revisión humana.

Esto protege incluso si alguien pega la URL del historial de Windows, si el puente se cae o
si la persona confirma dos diálogos. El reclamo debe ser atómico a nivel de sistema de
archivos (crear-exclusivo) o estar respaldado por una fila en una base local; si PAD no
tiene una acción que garantice exclusividad, hay que decir que el riesgo residual queda.

### P4 · Que la fila del libro referencie la corrida

Agregar a la fila (columna de control oculta o visible "Ref. interna") el `runKey` y el
`propuestaId`, o un sidecar `rpa/power-automate/out/ledger-index.jsonl` que el flujo
appendee con `{runKey, propuestaId, clave, filaIndice, terminadoEn}`. Sin esto, "qué
corrida escribió la fila" solo se puede inferir desde el resultado y los logs, no demostrar
desde el libro. Si la pyme no permite columnas extra, el sidecar es el mínimo aceptable.

### P5 · Interfaz de lanzamiento sin doble clic

- Botón explícito "Lanzar", nunca la URL cruda como enlace clickeable.
- Deshabilitar el botón en el primer clic y hasta que la ejecución sea terminal.
- Debounce de 1-2 segundos y una sola instancia del puente (mutex con nombre de Windows o
  lock file).
- No reutilizar el mismo botón para "relanzar" sin confirmar el intento y el `runKey`
  nuevo.

### P6 · Timeout, estados y reconciliación

- Si no aparece carpeta de logs ni resultado tras N minutos: no cerrar la cola; dejar la
  ejecución como pendiente de persona y permitir relanzar como intento nuevo con `runKey`
  nuevo.
- `CANCELADO` solo si la persona lo declara en el puente. Si se puede comprobar la carpeta
  `Runs\<runKey>`, usarla para distinguir "no iniciado" de "iniciado sin resultado".
- Reconciliación diaria: toda fila del libro debe mapear a una ejecución `OK` y toda
  ejecución `OK` a una fila del libro. Las huérfanas se reportan, no se borran solas.

### P7 · Auditoría

- `PAD_LAUNCHED`: `runKey`, `intento`, hash del archivo de entrada, ruta del resultado
  esperado, `environmentId`/`workflowId` (sin datos personales).
- `PAD_RESULT`: `runKey`, estado, `runId`, hash del resultado, `filaIndice`/clave.
- `QUEUE_CLOSED`: hash del resultado y referencia al evento `PAD_RESULT`.
- Si aparece una segunda corrida o un resultado ambiguo: evento de excepción con ambos
  `runKey` (no cerrar la cola).

### P8 · Pruebas

- Driver falso de PAD que escribe dos resultados para la misma propuesta: el puente debe
  negarse a cerrar y marcar ambiguo.
- Resultado viejo antes del relanzamiento: debe rechazarse por timestamp/`runKey`.
- Cancelación en el diálogo (sin archivo de resultado): debe quedar pendiente, no `OK`.
- PAD ocupado (sin carpeta de logs): no debe consumir intento como si hubiera corrido.
- `contentHash` distinto: rechazo.
- Flujo lanzado dos veces con el mismo `propuestaId`: la segunda debe salir `DUPLICADO` y
  no escribir.

### P9 · Corregir la documentación al mismo tiempo

- URL real de Microsoft en `RegistrarCompra/README.md` (`workflowId`, `inputArguments`,
  `runId`).
- Aclarar que `CANCELADO` puede no ser escribible por el flujo si el diálogo se cancela.
- Documentar "solo un flujo atendido a la vez" y "si ya corre, la URL se ignora".
- Decir que el diálogo de confirmación es configurable (no un invariante).

## Qué no verifiqué

- No ejecuté Power Automate ni el flujo: no hay PAD/Windows en este entorno y el repo no
  contiene código del puente ni de `RegistrarCompra`. Todo lo anterior es análisis de
  diseño sobre los documentos del repo y Microsoft Learn.
- No verifiqué qué pasa exactamente si llegan dos invocaciones de URL durante la ventana del
  diálogo: si se muestran dos diálogos, si la segunda corre después de la primera o si se
  descarta. Microsoft solo documenta el caso "ya está corriendo".
- No verifiqué si el flujo puede leer el parámetro `runId` de la URL (como variable del
  sistema) o si solo nombra la carpeta de logs.
- No verifiqué qué muestra el diálogo de confirmación (si incluye los argumentos de
  entrada) ni si cancelar deja carpeta de logs o algún rastro.
- No verifiqué si PAD crea la carpeta `Runs\<runId>` al arrancar o solo al terminar.
- No verifiqué si las acciones de PAD permiten crear un archivo en modo exclusivo (reclamo
  de P3), escribir una columna de control en Excel o hacer append a JSONL de forma atómica.
- No verifiqué la atomicidad y visibilidad del archivo de resultado que escribe PAD.
- No verifiqué versiones de PAD instaladas, ni el comportamiento en la máquina de la pyme,
  ni latencias reales de la ventana de doble clic.
- No revisé el resto del pipeline (UiPath, cola de Orchestrator, Hacienda) salvo lo necesario
  para ubicar este paso.
