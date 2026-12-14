# 40 · Diseño del flujo RegistrarCompra (Power Automate Desktop)

- **Repo:** wires · **Fecha:** 2026-12-13
- **Tipo:** informe de solo lectura (no se ejecutó Power Automate ni se modificó el repo; el único archivo escrito es este informe)
- **Tema:** revisión de `rpa/power-automate/RegistrarCompra/README.md` y diseño del flujo atendido: argumentos, lectura del archivo de fila aprobada, apertura del libro, escritura con verificación (leer la celda después de escribir), archivo de resultado, manejo de error y diálogo de confirmación como segundo control humano.

## Contexto

`RegistrarCompra` es el último paso del proceso: un flujo **atendido** de Power Automate for desktop que corre en la computadora Windows de la pyme, escribe en el libro de compras la fila que una persona ya aprobó y deja un archivo de resultado con `OK` o el error (`rpa/power-automate/RegistrarCompra/README.md:1-19`). Se lanza localmente por la URL `ms-powerautomate:/console/flow/run` después de que la compuerta dio una aprobación válida y Hacienda sandbox aceptó el Mensaje Receptor, con un solo argumento de negocio: el id de la propuesta (`docs/wires/adr/0005-power-automate-url-dialogo.md:11`, `docs/wires/proceso.md:32-38`). El diálogo de confirmación queda encendido a propósito como segundo control humano (`README.md:14,42,94`).

Lo que existe hoy en el repo es el README del flujo y una parte del puente: `apps/wires-pad-bridge/src/url.ts` (arma la URL) y `launch.ts` (lanza y lee el resultado). No hay flujo exportado, no hay escritor del archivo de entrada y no hay implementación del diálogo interno. La tabla de ejecuciones prevé los estados `PENDIENTE`, `EN_CURSO`, `OK`, `ERROR` y `CANCELADO` (`packages/wires-core/migrations/001_init.sql:181-215`), y la respuesta del puente se lee hoy como un objeto distinto del que documenta el README (`apps/wires-pad-bridge/src/launch.ts:32-51`).

Este informe se limita a las decisiones internas del flujo. El lanzamiento, el doble clic y la atribución de corridas ya están tratados en el informe 21; el contrato E2E en el 07; la inyección de fórmulas en el 14; la privacidad de datos en el 08. Acá se citan solo cuando cambian una decisión del flujo. No hay Power Automate ni Excel en este entorno y el repo no trae el flujo, así que todo lo que sigue es análisis de diseño sobre documentos y código, no comportamiento observado.

## Hallazgos

### H1 · Hay tres contratos de fila y ninguno está congelado

El ejemplo de entrada del README trae `cabys` e `iva` y no trae `tipoDocumento`, `impuesto` ni `moneda` (`README.md:54-64`). El esquema real es `FilaLibroSchema`, que es `.strict()` y exige exactamente `fecha`, `emisor`, `cedulaEmisor`, `clave`, `tipoDocumento`, `cuentaContable`, `subtotal`, `impuesto`, `total` y `moneda` (`packages/core/src/schemas/proposal.ts:8-21`); `proposal-builder.ts:153-164` produce esos campos. El tercer contrato son las columnas reales del libro de la pyme, que no están escritas en ningún lado. El informe 07 ya señaló la incompatibilidad para el E2E (línea 44); para el flujo es bloqueante porque PAD no tiene un validador de esquema: un campo que sobre o que falte termina como celda vacía, como error a mitad de escritura o como columna corrida.

### H2 · El flujo no puede verificar el `contentHash`: no lo recibe y no puede recalcularlo

El paso 3 del README pide verificar que `propuestaId` y `contentHash` coincidan "con lo que recibió" (`README.md:13`). El flujo recibe solo el id de la propuesta (ADR 0005:11; el puente hoy manda además `flowId` y `resultFile`, `apps/wires-pad-bridge/src/url.ts:11-15`), no el hash. Y aunque lo recibiera, no podría recalcularlo: `contentHash` es `sha256CanonicalJson` de `ProposalContent`, que incluye `motivo` y `mensajeReceptorXml` (`packages/core/src/schemas/proposal.ts:45-55`, `packages/core/src/hash.ts:29-36`), campos que no están en el archivo de fila. Lo máximo verificable dentro del flujo es que el `propuestaId` del archivo coincida con el argumento y que el hash tenga forma de 64 hex. La autenticidad de la aprobación se verifica aguas arriba (compuerta y puente) o no se verifica.

### H3 · Los argumentos no coinciden entre README, puente y Microsoft, y las rutas son capacidad de escritura

Cuatro fuentes discrepan sobre el contrato de argumentos:

- README: `PropuestaId`, `RutaEntrada`, `RutaResultado`, `RutaLibroCompras` (`README.md:21-28`), y URL de ejemplo con `environmentId`, `flowId` y `PropuestaId` (`README.md:37`).
- Puente: `flowId`, `proposalId` y `resultFile` (`apps/wires-pad-bridge/src/url.ts:11-15,25-42`).
- Microsoft documenta `workflowId` o `workflowName`, `environmentId`, `inputArguments` (JSON escapado) y `runId` (informe 21, H1).
- El resultado que espera el puente es `{ok, runId, error}` (`launch.ts:32-51`), no el JSON del README.

Además, aceptar rutas como argumentos de URL convierte cualquier invocación (historial de Windows, acceso directo, otra persona en la sesión compartida) en una escritura arbitraria: `RutaLibroCompras` puede apuntar a otro Excel y `RutaResultado` a cualquier archivo escribible. El diálogo mostraría el destino, pero es capacidad de más para un flujo cuyo único dato de negocio debería ser el id. El README dice que la URL y los argumentos solo llevan identificadores (`README.md:30`); el puente hoy manda una ruta.

### H4 · La confirmación de PAD confirma el lanzamiento, no la fila

El diálogo que PAD muestra al invocar por URL confirma una ejecución externa: no se sabe exactamente qué muestra (informe 21, H7) y se puede desactivar globalmente en ajustes de la consola o por registro de Windows (Microsoft Learn, citado en 21). Como "segundo control humano" es débil: la persona confirma "corré un flujo", no "escribí esta fila con este total en esta fila del libro". El flujo necesita su propio diálogo con el contenido de la fila y el destino, mostrado después de localizar la fila y antes de escribir. Queda por decidir si conviven los dos diálogos: dos confirmaciones seguidas invitan a aceptar la segunda sin leer.

### H5 · Abrir el libro es un árbol de estados, no un paso

El README reduce la apertura a "abre el libro de compras" (`README.md:15`). En una máquina real: el libro puede estar ya abierto por la persona (archivo de bloqueo `~$<nombre>`), en vista protegida o solo lectura, con contraseña, sincronizado en OneDrive o SharePoint, ser `.xlsm` con macros, tener la hoja renombrada u oculta, o ser una tabla en vez de un rango. `Launch Excel` con el libro abierto puede abrir una segunda instancia o fallar; adjuntarse a la instancia abierta hace que un guardado del flujo confirme también los cambios pendientes de la persona. La política más segura para M4 es rechazar si existe el bloqueo y pedir que lo cierren. Además, el README deja abierto "Excel o la aplicación que use la pyme" (`README.md:28`): son dos flujos distintos (acciones de Excel vs automatización de UI); M4 debería fijar Excel.

### H6 · Ubicar la próxima fila y mapear columnas no está especificado

Letras de columna fijas se rompen si la pyme inserta una columna: conviene mapear por encabezado desde configuración. `UsedRange` de Excel cuenta filas vacías con formato, así que la próxima fila se calcula mejor por la última fila con dato en la columna clave. Si el libro usa una tabla (ListObject), escribir fuera de la tabla deja la fila sin formato ni fórmulas. Y si una corrida anterior dejó una fila a medias, "próxima libre" puede sobrescribirla o quedar después de la basura: hay que detectar fila parcial (clave vacía con otros valores) y tratarla como excepción, no adivinar.

### H7 · Escribir valores en Excel puede corromper el dato o ejecutar una fórmula

- `clave` son 50 dígitos: como número, Excel conserva 15 dígitos significativos y muestra `5.06E+49`. Hay que formatear la celda como texto (`@`) antes de escribir. Lo mismo para `cedulaEmisor` y `cuentaContable` (`6-1-1-01-01` parece fecha).
- Un `emisor` (o cualquier texto) que empiece con `=`, `+`, `-` o `@` es fórmula ejecutable al abrir el libro. Ya lo señaló el informe 14 (línea 83); el hash de aprobación no lo impide porque la persona aprueba el valor tal cual.
- `fecha` es ISO `YYYY-MM-DD` (`proposal-builder.ts:154`); en una celda con formato fecha se guarda como serial y la lectura de vuelta devuelve un número, no el string.
- Montos: `proposal-builder.ts:88-93,160-163` produce unidades mayores con 2 decimales, pero el contrato de entrada no lo declara y `FilaLibroSchema` usa `z.number()` sin escala (`proposal.ts:16-18`). Un archivo en unidades menores (las escalas de `packages/core/src/money.ts:8-11`) se escribiría 100× o 100 000× más grande sin que nadie lo note.
- `moneda` (`CRC`/`USD`) debe decidir formato de número y de símbolo.

### H8 · Leer la celda después de escribir verifica memoria, no disco

Entre la lectura de vuelta y el guardado hay puntos que pueden fallar (libro bloqueado, disco lleno, conflicto de sincronización), y Excel puede coercer el valor al guardar. La verificación fuerte es en dos fases: escribir → leer de vuelta y comparar (normalizando texto, números y fechas) → guardar y cerrar → reabrir en solo lectura → ubicar la fila por la clave → comparar de nuevo. Recién ahí se puede afirmar "la fila está en el libro". Si la verificación falla después del guardado no se puede "desguardar": hay que escalar a una persona, no limpiar a ciegas.

### H9 · No hay idempotencia ni manejo de escritura parcial dentro del flujo

Si el flujo muere a mitad de fila, o guarda y falla al cerrar, el siguiente intento puede duplicar o completar mal. Antes de escribir conviene buscar la `clave` en la columna clave: si ya existe una fila idéntica, el trabajo ya está hecho; si existe distinta, es conflicto para una persona. Si la escritura o la verificación en memoria fallan antes de guardar, hay que limpiar la fila y no guardar. Para el caso "guardó pero no sé si terminó", una columna de control o un sidecar `{runKey, clave, filaIndice}` permite reconciliar. El reclamo por propuesta del informe 21 (P3) sigue siendo necesario para la concurrencia.

### H10 · El archivo de resultado tiene tres formas incompatibles y no es atómico

- README: `{propuestaId, estado: OK|ERROR|CANCELADO, runId, mensaje, terminadoEn}` (`README.md:72-80`).
- Puente: `{ok: boolean, runId, error}` (`launch.ts:32-51`). Con el JSON del README, `ok` sería siempre `false` y la cola nunca se cerraría como exitosa.
- Propuesta del informe 21 (P2): `{runKey, propuestaId, contentHash, estado: OK|ERROR|CANCELADO|DUPLICADO|NO_INICIADO, runId, mensaje, iniciadoEn, terminadoEn, libro, filaIndice}`.

La tabla de ejecuciones solo define `PENDIENTE|EN_CURSO|OK|ERROR|CANCELADO` (`001_init.sql:186-193`). Si PAD escribe el JSON directamente, el puente puede leerlo a medias: hay que escribir a un temporal y renombrar, y el puente debe tolerar un JSON inválido y reintentar. `runId` es otro hueco: no verifiqué que el flujo pueda conocer el id de corrida de PAD; lo natural es que devuelva el `runKey` que generó el puente.

### H11 · La taxonomía `OK|ERROR|CANCELADO` es demasiado gruesa para decidir

"Libro bloqueado" (reintentable tras cerrarlo), "entrada inválida" (no reintentar), "duplicado" (terminal), "verificación de disco falló" (persona) y "canceló la persona" (pendiente) terminan todos en el mismo estado, y el puente consume uno de los 3 intentos sin distinguir. Hace falta un campo `codigo` en el resultado y un mapeo explícito a la tabla de ejecuciones y al runbook (`docs/wires/runbook.md:98-106`).

### H12 · El `CANCELADO` del diálogo de lanzamiento no lo puede escribir el flujo

El README promete que si la persona cancela, el resultado queda `CANCELADO` (`README.md:42,82`). Si cancela el diálogo de lanzamiento de PAD, el flujo nunca arranca y no puede escribir nada. `CANCELADO` solo se puede escribir desde un diálogo interno del flujo; la cancelación del lanzamiento la tiene que inferir el puente por ausencia de resultado o timeout (informe 21, H7 y P6).

### H13 · Un diálogo interno sin timeout cuelga la corrida y deja el libro tomado

Si la persona se va con el diálogo abierto, la corrida queda esperando para siempre y, si el libro se abrió antes de confirmar, queda abierto y bloqueado para el siguiente intento. El puente necesita su propio timeout y un estado "pendiente de persona" (informe 21, P6). El flujo puede mitigar el orden: confirmar antes de abrir el libro (sin mostrar la fila destino) o abrir el libro después de confirmar y revalidar la fila justo antes de escribir. No puede mitigar la persona ausente.

### H14 · Logs y resultado sin reglas de contenido

El log local por propuesta (`README.md:88`) y el JSON de resultado no tienen reglas de contenido. Deberían registrar pasos, códigos, índice de fila y prefijo de hash, no la fila completa ni la clave completa. La ruta del libro incluye el nombre de usuario de Windows; si el puente la guarda en `respuesta_ref` de la base, conviene guardar solo el nombre del archivo. El informe 08 ya cubre la privacidad del archivo de entrada.

### H15 · No hay versión de PAD ni flujo exportado en el repo

El repo solo trae el README, no el flujo exportado. Las acciones disponibles (parseo JSON, Try/Catch, formato de celda, hash) cambian según la versión de PAD, y un export no es revisable como código: cuando se versione, el README tiene que anotar la versión de PAD y las acciones usadas.

## Riesgos

| # | Riesgo | Disparador | Impacto |
| --- | --- | --- | --- |
| R1 | Fila duplicada en el libro | Relanzamiento, doble clic, reintento tras error ambiguo | Alto: dos filas por la misma factura |
| R2 | Clave truncada o convertida a número | Celda sin formato texto | Alto: el dato no se puede cruzar con Hacienda y se pierde |
| R3 | Cuenta o cédula convertidas a fecha | Coerción de Excel | Alto: registro contable incorrecto |
| R4 | Fórmula inyectada desde un campo de la factura | Texto que empieza con `=`, `+`, `-` o `@` | Alto: se ejecuta al abrir el libro |
| R5 | Verificación en memoria da OK y el guardado falló | Bloqueo, disco lleno, conflicto de OneDrive | Alto: se cierra la cola sin fila en disco |
| R6 | Resultado incompatible o parcial | README vs puente, escritura no atómica | Alto: la cola nunca se cierra o se cierra mal |
| R7 | El guardado pisa cambios de la persona | Adjuntarse a un Excel ya abierto | Medio: se pierde trabajo de la persona |
| R8 | Confirmación sin contenido o desactivada | Diálogo de lanzamiento, ajuste global | Medio: el segundo control no existe |
| R9 | Entrada manipulada localmente | Edición del JSON en la máquina de la pyme | Alto: se escribe una fila no aprobada |
| R10 | Escala monetaria mal interpretada | Unidades menores vs mayores | Alto: error de 100× o 100 000× |
| R11 | Flujo colgado en un diálogo | Persona ausente | Medio: libro abierto y bloqueado, cola pendiente |
| R12 | Deriva entre README, esquema, puente y base | Cambios independientes | Medio: implementaciones incompatibles |

## Propuestas

Ordenadas por prioridad. P1-P4 son bloqueantes para M4.

### P1 · Congelar un contrato único de entrada y salida

Una sola definición, en un ADR y en un esquema Zod del lado TypeScript (que sí se puede probar con vitest), usada por el puente y por el README del flujo. Entrada propuesta, alineada con `FilaLibroSchema`:

```json
{
  "schemaVersion": 1,
  "runKey": "<GUID generado por el puente>",
  "propuestaId": "<UUID>",
  "contentHash": "<64 hex>",
  "aprobadoPor": "<actor enmascarado>",
  "aprobadoEn": "2026-12-13T10:00:00-06:00",
  "fila": {
    "fecha": "2026-12-10",
    "emisor": "Proveedor Sintético S.A.",
    "cedulaEmisor": "0-000-000000",
    "clave": "5060...",
    "tipoDocumento": "01",
    "cuentaContable": "6-1-1-01-01",
    "subtotal": 10000,
    "impuesto": 1300,
    "total": 11300,
    "moneda": "CRC"
  }
}
```

Reglas: el destino (libro, hoja, columnas) **no** viaja en el archivo, vive en la configuración local; los montos son unidades mayores con 2 decimales (como los produce `proposal-builder.ts:88-93`); no hay credenciales ni datos personales más allá de los de la factura; el archivo se escribe de forma atómica (temporal + rename) del lado del puente.

### P2 · Solo identificadores por URL; rutas y destino en configuración local

Mantener el id de propuesta como único argumento de negocio (más el `runKey` técnico si se adopta la P2 del informe 21) y mover todas las rutas a un `config.json` instalado una vez por máquina, fuera del repo:

```json
{
  "inboxDir": "C:\\wires\\pad\\inbox",
  "resultsDir": "C:\\wires\\pad\\results",
  "logsDir": "C:\\wires\\pad\\logs",
  "libro": {
    "path": "C:\\wires\\pad\\libro\\compras.xlsx",
    "hoja": "Compras",
    "filaEncabezados": 1,
    "columnaClave": "Clave",
    "columnas": {
      "fecha": "Fecha",
      "emisor": "Proveedor",
      "cedulaEmisor": "Cédula",
      "clave": "Clave",
      "tipoDocumento": "Tipo",
      "cuentaContable": "Cuenta",
      "subtotal": "Subtotal",
      "impuesto": "IVA",
      "total": "Total",
      "moneda": "Moneda"
    },
    "formatoFecha": "dd/MM/yyyy"
  }
}
```

Ventajas: la URL no da capacidad de escritura, no hay rutas relativas ambiguas (el README usa `rpa/power-automate/out/...`, que depende del directorio de trabajo de PAD, `README.md:26-27`), y una sola instalación define el libro. Si el puente necesita pasar `resultFile`, que el flujo lo acepte solo si está dentro de `resultsDir`; cualquier otra ruta es `ERROR`.

### P3 · Secuencia del flujo

```text
Try
  1. Argumentos y configuración:
     PropuestaId no vacío y con forma de UUID; config existe y parsea;
     libro, hoja y columnas configurados; crear el log de la corrida.
  2. Leer la entrada:
     inbox/<runKey>.json (o <PropuestaId>.json si no hay runKey), UTF-8,
     con reintento si está bloqueada; parsear JSON; schemaVersion soportada.
  3. Validar el contenido:
     propuestaId == argumento; contentHash con forma de 64 hex;
     fila con los 10 campos, tipos y no vacíos; subtotal + impuesto == total;
     clave de 50 dígitos; moneda CRC|USD; fecha ISO parseable.
  4. Pre-chequeo del libro:
     existe; no existe ~$<nombre> (si existe: ERROR LIBRO_BLOQUEADO);
     no es solo lectura; no está en vista protegida.
  5. Abrir Excel (visible), activar la hoja, validar encabezados,
     mapear columnas por nombre, buscar la clave:
     si existe una fila idéntica -> DUPLICADO_IGUAL (sin escribir);
     si existe distinta -> DUPLICADO_CONFLICTO (sin escribir).
  6. Calcular la próxima fila y verificar que esté vacía (no parcial).
  7. Confirmación humana con el contenido y el destino (P7).
     Si la persona dice No -> CANCELADO_USUARIO; cerrar sin guardar.
  8. Revalidar después del diálogo: la clave sigue ausente y la fila sigue libre.
  9. Formatear la fila (texto/número/fecha) y escribir los valores.
 10. Leer de vuelta cada celda y comparar normalizado (P4).
     Si falla: limpiar la fila (best effort), NO guardar -> ERROR.
 11. Guardar y cerrar Excel.
 12. Reabrir en solo lectura, ubicar la fila por la clave y verificar de nuevo.
     Si falla: ERROR VERIFICACION_DISCO (escalar; no corregir solo).
 13. Estado := OK.
Catch error
  Estado := ERROR; Codigo := map(error); Mensaje := sanitizado.
Finally
  Cerrar Excel sin guardar si quedó abierto.
  Escribir el resultado de forma atómica (temporal + rename).
End
```

El orden del diálogo (paso 7, con el libro ya abierto) muestra la fila destino, pero deja el libro tomado mientras la persona decide; la alternativa es confirmar antes de abrir y perder el número de fila. Para una corrida atendida con la persona presente, la primera opción es mejor; el timeout del puente cubre la ausencia (H13).

### P4 · Escritura verificada en dos fases

- **Comparación normalizada por tipo:** texto exacto tras trim; números con tolerancia de medio centavo; fechas convertidas a ISO (o al serial esperado) antes de comparar.
- **Fase 1 (memoria):** escribir la fila completa, leer cada celda mapeada, comparar. Si algo difiere: registrar columna, esperado y obtenido en el log local, limpiar la fila y abortar sin guardar.
- **Fase 2 (disco):** guardar, cerrar, reabrir en solo lectura, ubicar la fila por la clave (no por el índice recordado, que pudo moverse) y repetir la comparación.
- **Fallos post-guardado:** nunca limpiar ni reintentar a ciegas. Resultado `ERROR` con `filaIndice`, `codigo=VERIFICACION_DISCO` y mensaje "revisar la fila N del libro"; la persona decide.
- Opcional para el MVP: una columna de control `Estado` (`PENDIENTE` → `OK`) en dos guardados, o un sidecar `ledger-index.jsonl` si la pyme no permite columnas extra (informe 21, P4).

### P5 · Idempotencia por clave y reclamo por corrida

- Antes de escribir, buscar la `clave` en la columna clave. Si existe: comparar la fila entera. Igual → `DUPLICADO_IGUAL` (se puede cerrar como éxito, el trabajo ya está hecho). Distinta → `DUPLICADO_CONFLICTO` (persona).
- Reclamo exclusivo por propuesta o `runKey` antes de tocar el libro (archivo creado en modo exclusivo o lock de PAD), y liberarlo solo si se comprobó que no se escribió nada (informe 21, P3).
- Nunca confiar en el nombre del archivo de resultado para saber si la fila se escribió: la fuente de verdad es el libro.

### P6 · Escritura segura para Excel

- Formatear antes de escribir: texto (`@`) para `clave`, `cedulaEmisor`, `cuentaContable` y `tipoDocumento`; número con 2 decimales para montos; fecha con el formato de la hoja (o texto ISO si la hoja guarda texto).
- Rechazar o prefijar con apóstrofo los textos que empiecen con `=`, `+`, `-`, `@`, tab o CR (informe 14); mejor rechazar en el puente y no escribir, porque la fila aprobada ya sería sospechosa.
- Declarar la escala monetaria en el contrato ("unidades mayores, 2 decimales") y validarla en el flujo: `subtotal + impuesto == total`.
- Escribir la fila como bloque (no celda por celda con formato por defecto) y verificar que la tabla, si existe, se extienda.

### P7 · Diálogo de confirmación con el contenido, no solo con el lanzamiento

Un diálogo propio del flujo, después de localizar la fila y antes de escribir, con: emisor y cédula, fecha, clave abreviada (últimos 6), subtotal/IVA/total formateados en colones o dólares, cuenta contable, `aprobadoPor` y `aprobadoEn`, hoja y fila destino, y el hash corto (8 caracteres). Botones Sí/No, con No como opción segura; No → `CANCELADO_USUARIO` y cierre sin guardar. Texto en español claro, sin volcar el JSON. El diálogo de lanzamiento de PAD sigue siendo una compuerta externa; hay que documentar que puede desactivarse y que el control real es este.

### P8 · Resultado robusto y taxonomía de errores

```json
{
  "schemaVersion": 1,
  "runKey": "<GUID>",
  "propuestaId": "<UUID>",
  "contentHash": "<64 hex>",
  "estado": "OK",
  "codigo": "OK",
  "mensaje": "Fila escrita y verificada en Compras, fila 42",
  "runId": "<runKey o id de corrida si PAD lo expone>",
  "libro": "compras.xlsx",
  "hoja": "Compras",
  "filaIndice": 42,
  "iniciadoEn": "2026-12-13T10:00:00-06:00",
  "terminadoEn": "2026-12-13T10:05:00-06:00"
}
```

| `codigo` | `estado` | ¿Reintentar? | Quién actúa |
| --- | --- | --- | --- |
| `OK` | `OK` | No | Nadie |
| `DUPLICADO_IGUAL` | `OK` | No | Nadie (reconciliar) |
| `DUPLICADO_CONFLICTO` | `ERROR` | No | Persona |
| `CANCELADO_USUARIO` | `CANCELADO` | No (relanzar es decisión) | Persona |
| `LIBRO_BLOQUEADO` | `ERROR` | Sí, después de cerrar el libro | Persona |
| `LIBRO_NO_ENCONTRADO`, `HOJA_NO_ENCONTRADA`, `COLUMNAS_INVALIDAS` | `ERROR` | No hasta corregir configuración | Persona |
| `INPUT_NO_ENCONTRADO`, `INPUT_INVALIDO`, `ID_MISMATCH`, `HASH_INVALIDO` | `ERROR` | No | Puente/persona |
| `ESCRITURA_FALLIDA`, `VERIFICACION_MEMORIA` | `ERROR` | Sí, si la fila se limpió | Persona |
| `GUARDADO_FALLIDO` | `ERROR` | Con cuidado: puede haber escrito | Persona |
| `VERIFICACION_DISCO` | `ERROR` | No; reconciliar | Persona |
| `ERROR_INESPERADO` | `ERROR` | Según el mensaje | Persona |

El puente cierra la cola como exitosa solo con `estado=OK`; `CANCELADO` deja la ejecución pendiente y relanzable; `ERROR` con código reintentable crea un intento nuevo si quedan de los 3 (`001_init.sql:194`). Escritura atómica y UTF-8 sin BOM, y el mismo esquema validado en TS del lado del puente.

### P9 · Política explícita para el libro

- Si existe `~$<nombre>`: `ERROR LIBRO_BLOQUEADO`, no adjuntarse.
- Solo lectura, vista protegida o contraseña: `ERROR`, no intentar escribir.
- Si la ruta está en OneDrive/SharePoint: avisar en el diálogo; recomendar una copia local sin sincronización durante la escritura.
- Validar hoja, encabezados (todos, sin duplicados) y fila destino vacía.
- En el `Finally`, cerrar Excel sin guardar; si se adjuntó a una instancia de la persona, no cerrarla (otra razón para rechazar el libro abierto).
- M4: fijar Excel `.xlsx` como destino; otra aplicación es otro flujo, no un parámetro.

### P10 · Pruebas sobre una copia del libro

La matriz mínima, ejecutada a mano contra una copia (PAD no corre en CI):

1. Camino feliz.
2. Clave ya presente e idéntica, y clave presente con otro total.
3. Clave de 50 dígitos que Excel podría convertir a número.
4. `cuentaContable` con forma de fecha y `emisor` que empieza con `=`.
5. Libro abierto (bloqueo), solo lectura, hoja renombrada, columna faltante.
6. Hash mal formado, `propuestaId` que no coincide, JSON truncado.
7. Diálogo cancelado (No), persona ausente (timeout del puente).
8. Falla de guardado simulada (archivo de solo lectura) y verificación de disco forzada.
9. Resultado escrito en una carpeta inexistente o sin permiso.

Además, del lado TypeScript: un esquema Zod para entrada y resultado, con fixtures de ejemplo y pruebas de que el README y el puente usan el mismo contrato; y el driver falso de PAD del informe 21 (P8) para el puente.

### P11 · Corregir el README del flujo

- Paso 3: no decir que se verifica `contentHash` contra lo recibido (H2); explicar qué sí se verifica.
- URL: el formato de Microsoft (`workflowId`, `inputArguments`, `runId`), no `flowId=...&PropuestaId=...` (`README.md:37`; informe 21, H1).
- Argumentos: unificar nombres con el puente y separar identificadores de configuración local.
- `CANCELADO`: aclarar que solo lo escribe el diálogo interno; la cancelación del lanzamiento la infiere el puente (H12).
- Resultado: alinear el JSON con el esquema único y con `readPadResult`.
- Ejemplo de fila: reemplazarlo por `FilaLibroSchema` (H1).
- Diálogos: documentar los dos (lanzamiento y contenido) y que el primero es configurable.
- "Excel o la aplicación que use la pyme": fijar Excel para M4.
- Rutas: absolutas y por configuración, no relativas al directorio de trabajo de PAD.

## Qué no verifiqué

- No ejecuté Power Automate Desktop ni Excel: no hay PAD/Windows en este entorno y el repo no contiene el flujo `RegistrarCompra`. Todo es análisis de diseño.
- No verifiqué qué acciones tiene PAD en cada versión: parseo/serialización JSON, Try/Catch ("On block error"), fijar el formato de una celda antes de escribir, hash SHA-256, creación exclusiva de archivos, rename atómico con sobrescritura.
- No verifiqué si el flujo puede conocer el id de corrida de PAD (`runId`) o si solo lo puede nombrar desde la URL.
- No verifiqué si las entradas opcionales con valor por defecto se piden por pantalla cuando la URL no las manda (el informe 21 asume que sí, según Microsoft Learn).
- No verifiqué qué muestra exactamente el diálogo de lanzamiento ni si cancelarlo deja carpeta de logs o algún rastro.
- No probé la coerción real de Excel para clave de 50 dígitos, cuenta tipo `6-1-1-01-01` o fecha ISO: lo trato como riesgo conocido, no como hecho medido.
- No verifiqué si Excel muestra el diálogo "conservar formato" al guardar/cerrar o si la vista protegida bloquea la escritura por acciones de PAD.
- No conocí el libro de compras real de la pyme: la estructura de columnas, tabla y fórmulas es un supuesto.
- No corrí la suite de pruebas ni el flujo; solo leí el código y los documentos. No revisé los informes 07, 14 y 08 completos: cito solo los fragmentos que aparecen por búsqueda.
- No re-verifiqué la documentación de Microsoft Learn en vivo; me apoyo en lo leído por el informe 21 (actualización del 2026-11-23).
- No revisé la salida a Hacienda ni la cola de UiPath salvo lo necesario para ubicar este paso.
