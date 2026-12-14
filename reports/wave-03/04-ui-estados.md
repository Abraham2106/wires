# Wave 03 · 04 · Estados de la consola: ¿la UI los distingue o los confunde?

**Tipo:** revisión de solo lectura (no se editó código; la única escritura es este informe).
**Fecha:** 2026-12-14.
**Alcance:** `apps/wires-console/public/index.html` (UI), `apps/wires-console/src/api.ts` y `server.ts` (contrato que consume la UI), `packages/approval-gate/src/gate.ts`, `packages/wires-core/src/store/memory.ts`, `src/rules/r8-deadline.ts`, `src/proposal-builder.ts`, `migrations/001_init.sql` y `docs/wires/runbook.md`.
**Tema:** estados de la consola (carga, vacío, error de red, error del servidor, sin propuesta, aprobada, vencida) y si la UI los distingue o los confunde.

**Veredicto corto:** la UI resuelve bien el triángulo básico de la bandeja (cargando / vacío / error) y trata «sin propuesta» de forma explícita. Donde confunde es en los bordes que importan: **error de red, error del servidor y datos viejos se ven casi igual; «aprobada» se reduce a un booleano que también cubre «rechazada», «invalidada» y «sin decidir»; y «vencida» es solo un badge de color** — una factura vencida se puede aprobar y tiene Mensaje Receptor. Además, el estado persistido `VENCIDO` existe en el esquema pero nunca llega a la UI: un documento en ese estado desaparece de la bandeja.

> **Corte.** El árbol se estaba editando durante la revisión (varios archivos modificados y `apps/wires-console/tests/server.test.ts` apareció a las 00:12). Los hallazgos se fijaron contra el snapshot de hashes de abajo; las citas incluyen símbolo y línea para sobrevivir corrimientos.

## Snapshot revisado

SHA-256 de los archivos citados, tal como se leyeron y probaron:

```text
407d8c836f42d794b0706dc03bf4db13ad5fc5cc541f870a5f1d7a43c24a3f05  apps/wires-console/public/index.html
322c728c907b1fb0cdc986c97a4d3fff0e1831e45c41c5f5d53c3d58054d9be7  apps/wires-console/src/api.ts
f0540918980719c7914c0c6fb4da6893108afb077fdc3c41fad63fcb15de9b6f  apps/wires-console/src/server.ts
2b5c99b6245a513e6843bff007a36ca1f98479e0907439ebd004614c0b725855  apps/wires-console/src/http-utils.ts
849c643be393b7efca775311b5a98c8178413fd219c76a3cf8918d1cc6aaa4bb  packages/approval-gate/src/gate.ts
a4ef780c849b7dce7845149a4e8776a3329766efbdfc917a8e725b9df6ee38bf  packages/wires-core/src/offline-runtime.ts
41d0dda6579517abe6ada22114fd435cc7f74ba06c84808a085f3d57c81c4e1a  packages/wires-core/src/store/memory.ts
d908f89ab69181f96cb034b50296197c19dd40d13e0ff4e1d56e5c3f8114736e  packages/wires-core/src/rules/r8-deadline.ts
ca7987216720b894f53b3d363476a16fe10ebb8c05c2fc6a8c22452fb662c11c  docs/wires/runbook.md
```

## Contexto

La consola mezcla tres vocabularios de estado que no comparten fuente:

| Capa | Valores | Dónde vive |
| --- | --- | --- |
| Carga de la bandeja | `loading`, `loadError`, `documents[]` | `state` de la UI (`index.html:834-843`) |
| Estado del documento | `RECIBIDO, EN_REVISION, EXCEPCION, DUPLICADO, ARCHIVADO, APROBADO, EJECUTADO, ERROR` (TS); el `CHECK` SQL suma `PROPUESTO, EJECUTANDO, REGISTRADO, RECHAZADO, VENCIDO` | `ports.ts:65-73`, `001_init.sql:66-79` |
| Propuesta / aprobación | `propuesta: null`, `aprobada: boolean` (la compuerta real distingue `NO_APPROVAL`, `REJECTED`, `INVALIDATED`, `HASH_MISMATCH`) | `api.ts:21-30,40-41`, `gate.ts:190-235` |
| Plazo | `diasHabilesRestantes: number \| null` → tono `normal`, `urgent`, `today`, `overdue` | `api.ts:42-46,60`, `index.html:954-977` |

La UI no tiene un estado único por factura: concatena el chip del documento, el chip de la propuesta y el badge de plazo, y cada uno puede contradecir a los otros. Esa es la raíz de la mayoría de los hallazgos.

## Cómo se verificó

1. **Lectura estática** de `index.html` (1999 líneas), `api.ts`, `server.ts`, `http-utils.ts`, `gate.ts`, `memory.ts`, `r8-deadline.ts`, `proposal-builder.ts`, la migración y el runbook.
2. **Sondas HTTP** contra el servidor real de la consola (`WIRES_CONSOLE_PORT=8791 npx tsx apps/wires-console/src/server.ts`), con `curl.exe`: bandeja 200, `Host` inválido 403, propuesta inexistente 404, actor faltante 400, JSON inválido 400, ruta desconocida 404; luego el flujo aprobar → editar (nueva versión) → decidir sobre la versión vieja (409).
3. **Sondas ejecutables fuera del repo** (script de scratch con `tsx`, borrado al terminar; no se agregaron dependencias):
   - reloj `2027-01-15` sobre el fixture válido para simular una factura vencida;
   - `ingestService.ingest()` sin agente para producir un documento sin propuesta;
   - `updateEstado(id, "VENCIDO")` para ver qué lista la bandeja después.
4. **Suite existente:** `npx vitest run apps/wires-console` → **2 archivos, 10 tests en verde** (`api.test.ts` 5, `server.test.ts` 5). Es línea base, no cobertura de la UI: el único test del HTML comprueba que `GET /` responde 200 y contiene «wires» (`server.test.ts:28-33`); no hay tests de los estados (no hay jsdom/happy-dom instalado y no se instaló nada).

## Resumen priorizado

| ID | Sev. | Estado | Hallazgo |
| --- | --- | --- | --- |
| UI-01 | **Alta** | Vencida | «Vencida» no bloquea nada: se aprueba una factura vencida y la propuesta trae Mensaje Receptor |
| UI-02 | **Alta** | Aprobada / documento | El estado del documento nunca cambia con la decisión («En revisión» + «Aprobada» a la vez) y `VENCIDO`/`APROBADO` son invisibles en la bandeja |
| UI-03 | Media-Alta | Aprobada / rechazada | Cinco causas de la compuerta se colapsan en `aprobada: boolean`; «rechazada», «invalidada» y «sin decidir» se ven igual |
| UI-04 | Media | Error | Error de red, error del servidor y datos viejos comparten bloque y estilo; el detalle no muestra el error |
| UI-05 | Media | Error | La UI muestra el código crudo (`ERR_...`) y sus ayudas nunca coinciden con los códigos que emite la consola |
| UI-06 | Media | Sin propuesta / aprobada | Con una propuesta `REJECT`, el botón primario sigue diciendo «Aprobar» (se aprueba el rechazo) |
| UI-07 | Media | Aprobada | Un 409 de versión superada queda como alerta genérica y la tarjeta vieja sigue accionable |
| UI-08 | Media | Carga | Sin timeout ni cancelación: «Cargando…» o «Aprobando…» pueden quedar eternos |
| UI-09 | Media | Plazo | «Sin plazo» se ve igual que un plazo cómodo y se ordena al final |
| UI-10 | Media-Baja | Vacío / error | Con la carga fallida, el contador dice «0 facturas» (desconocido no es cero) |
| UI-11 | Baja | Aprobada / rechazada | Un rechazo no deja estado persistente; el banner de error del detalle es código muerto |
| UI-12 | Baja | Vencida | El contador «por vencer» incluye vencidas y «Vence hoy» no coincide con R8 |
| UI-13 | Baja | Varios | Estados sin mapear (`ERROR`, `RECIBIDO`, `EJECUTADO`) salen crudos y en chip neutral |
| UI-14 | Baja | Carga | Sin `<noscript>`: si el JS no corre, la página queda «Cargando la bandeja…» para siempre |

## Hallazgos

### UI-01 · «Vencida» es cosmético: se puede aprobar y ejecutar una factura vencida · **Alta**

**Qué pasa.** El plazo vencido solo cambia el color y el texto del badge. No deshabilita la decisión, no cambia el flujo y no genera una advertencia en la sección de decisión.

**Evidencia.**
- `plazoInfo` (`index.html:954-977`) calcula días `< 0` → `{tone:"overdue", short:"Vencida"}`, y `plazoBadge` (`979-987`) solo pinta un `span`. El detalle muestra el texto largo (`1343`), pero la sección de decisión se arma mientras exista propuesta (`decisionSection`, `1498-1598`), con los botones habilitados (`1577`, `1592`).
- Sonda con reloj posterior al plazo (`createOfflineRuntime({ now: 2027-01-15 })` + fixture válido):
  ```text
  estado documento: EXCEPCION
  reglas rojas: [ 'R8: plazo vencido hace 16 días hábiles' ]
  propuesta: REJECT | mensajeReceptorXml presente: true
  DTO recibido por la UI: { diasHabilesRestantes: -16, deadlineAt: '2026-12-23T06:00:00.000Z', estado: 'EXCEPCION', action: 'REJECT', aprobada: false }
  decide() sobre una vencida: { ok: true, approvalId: 'cd48385c-…' }
  gate.check() después de aprobar: { allowed: true, approvalId: 'cd48385c-…' }
  ```
- Nada en `approval-gate` conoce el plazo (grep de `deadline|vencid|expira` en `packages/approval-gate/src`: sin coincidencias). `R8` considera válido `remaining >= 0` (`r8-deadline.ts:10`).
- El runbook dice lo contrario para vencidas: «registrar el documento sin Mensaje Receptor… No mandar un Mensaje Receptor fuera de plazo» (`runbook.md:58-61`). Y el armador de propuesta genera `mensajeReceptorXml` también para `REJECT` (`proposal-builder.ts:129-140`).

**Riesgo.** La persona ve «Vencida» pero igual aprueba; el sistema considera la aprobación válida y puede enviar un Mensaje Receptor fuera de plazo, perdiendo el crédito de IVA y el gasto deducible, con una auditoría que dice que hubo aprobación humana válida. La UI invita a la acción que el runbook prohíbe.

**Propuesta.** Tratar el vencimiento como estado de primera clase en la compuerta y en la UI: bloquear la aprobación de un Mensaje Receptor cuando `diasHabilesRestantes < 0`, ofrecer una acción separada «Registrar sin Mensaje Receptor» con confirmación y consecuencia explícita («se perdió el crédito de IVA»), y no mostrar el badge «Vencida» con los mismos botones que una factura vigente. Test con reloj fijo: vencida → `decide` rechaza o exige la acción explícita; `gate.check` no permite ejecutar MR.

### UI-02 · El estado del documento no acompaña la decisión y los estados persistidos no llegan a la UI · **Alta**

**Qué pasa.** Aprobar o rechazar no cambia `document.estado`. La cabecera muestra entonces dos chips contradictorios: «En revisión» (amarillo) y «Aprobada» (verde). Además, `VENCIDO` existe en el esquema SQL pero la bandeja filtra solo `EN_REVISION` y `EXCEPCION`, así que un documento en ese estado desaparece de la consola.

**Evidencia.**
- Flujo real contra el servidor: tras aprobar, `estado doc='EN_REVISION'` y `propuesta.aprobada=True` (sonda HTTP). La cabecera concatena `estadoChip(doc.estado)` y el chip «Aprobada» (`index.html:1321-1322`); la bandeja repite ambos (`1164`, `1173-1175`).
- `updateEstado` no tiene ningún llamador en el repo (grep: solo la declaración en `ports.ts:106` y la implementación en `memory.ts:37`). El estado queda congelado en lo que decidió la ingesta.
- `listPending` filtra `EN_REVISION || EXCEPCION` (`memory.ts:27-35`). Sonda: `updateEstado(id, "VENCIDO")` → **0 documentos en la bandeja**, mientras `getDocument(id)` sigue devolviendo `VENCIDO`.
- `VENCIDO` está en el `CHECK` SQL (`001_init.sql:78`) pero no en `DocumentEstado` de TS (`ports.ts:65-73`).
- El estado vacío dice «No hay facturas pendientes» (`index.html:1126-1134`), aunque la bandeja puede estar vacía porque el filtro escondió documentos.

**Riesgo.** Señales contradictorias en la misma pantalla; un documento vencido o aprobado puede «desaparecer» y la persona cree que no hay nada pendiente. Es la misma divergencia de enums ya marcada en wave 01/02, pero vista desde la UI: no hay pantalla que la padezca más que esta.

**Propuesta.** Un estado derivado único para la UI (documento + propuesta + plazo) y un chip que no se contradiga; incluir `VENCIDO` (y los estados abiertos) en la bandeja o mostrar un filtro/contador de «ocultos»; transicionar el documento al decidir (o quitar el chip del documento cuando hay propuesta). Tests de contrato sobre los valores de `DocumentEstado` y sobre qué lista `listPending`.

### UI-03 · Las razones de la compuerta se colapsan en un booleano: rechazada = sin decidir · Media-Alta

**Qué pasa.** El API entrega `aprobada: boolean` calculado con `gate.check()`. La UI no puede distinguir «nunca aprobada», «rechazada por una persona», «invalidada por edición» ni «hash no coincide», y las etiquetas difieren entre bandeja y detalle.

**Evidencia.**
- `api.ts:39-41`: `const aprobada = proposal === null ? false : (await runtime.gate.check(proposal.id)).allowed;` — se descarta el `code` (`NO_APPROVAL`, `REJECTED`, `INVALIDATED`, `HASH_MISMATCH`, `gate.ts:190-235`).
- Bandeja: `doc.propuesta.aprobada ? "Aprobada" : "Con propuesta"` (`index.html:1174`). Detalle: `prop.aprobada ? "Aprobada" : "No aprobada"` (`1410`). El mismo estado se llama distinto en dos lugares.
- Sonda: aprobar → editar (`v2`, id nuevo) deja `propuesta.aprobada=False` sin ninguna razón visible; el banner de éxito dice que la aprobación quedó invalidada (`index.html:1932-1936`) pero desaparece al refrescar.
- Un rechazo también deja `aprobada=false` (`1829`); tras refrescar no queda ningún chip «Rechazada».

**Riesgo.** La persona no sabe si la propuesta está sin decidir, fue rechazada o fue invalidada por una edición; puede volver a aprobar contenido que ya no es el que vio, o desconfiar de todo el panel.

**Propuesta.** Enviar `approval: { status, code, approvalId, decidedAt, actor }` en lugar del booleano, y pintar chips distintos: «Sin aprobación», «Aprobada», «Rechazada», «Invalidada por edición», «Hash no coincide». Tests del DTO por cada `GateVerdict`.

### UI-04 · Error de red, error del servidor y datos viejos se ven casi igual · Media

**Qué pasa.** Los tres casos terminan en el mismo bloque rojo con el mismo título («No se pudo cargar la bandeja»); lo único que cambia es el texto interior. Si ya había datos, la lista vieja sigue visible y accionable, sin marca de «desactualizada» y sin error en el detalle.

**Evidencia.**
- `renderInbox` (`index.html:1198-1230`): si `state.loadError`, agrega `errorBlock(state.loadError)` (`1212`) y **sigue** renderizando la lista ordenada (`1220-1229`). El contador en ese caso muestra `N facturas` (`1224-1226`), no el error.
- `errorBlock` tiene título fijo y un único botón «Reintentar» (`1116-1124`), igual para un fallo de red transitorio que para un `403` de configuración.
- `messageFrom` solo distingue el `TypeError` de `fetch` (`1085-1090`); un 4xx/5xx con cuerpo JSON cae en el mismo camino.
- `renderDetail` (`1704-1750`) no consulta `state.loadError`: con una factura seleccionada, el detalle se ve normal aunque la última carga haya fallado.
- Sondas: `Host: evil.example` → `403 {"error":"ERR_HOST_NOT_LOOPBACK","message":"Host no permitido"}`; ruta desconocida → `404 {"error":"ERR_NOT_FOUND","path":"/api/nope"}`; JSON inválido → `400 {"error":"ERR_JSON_INVALID","message":"JSON inválido"}`. Los tres caen en el mismo bloque.

**Riesgo.** Se decide sobre datos viejos creyendo que están frescos; se reintenta un error que no se arregla reintentando (403); y no hay pista de si el problema es red, servidor o configuración.

**Propuesta.** Separar al menos tres estados con texto y acción propios: «Sin conexión» (reintentar), «El servidor falló» (reintentar + detalle), «No autorizado/configuración» (no ofrecer reintentar). Mostrar «última actualización: …», marcar la lista como desactualizada y deshabilitar decisiones mientras lo esté; replicar el error en el detalle.

### UI-05 · La UI muestra códigos crudos y sus ayudas nunca coinciden · Media

**Qué pasa.** `errorFromBody` prefiere `body.error` (el código) antes que `body.message`; y `ERROR_HINTS` está escrita para códigos `ERR_GATE_*` que la API de la consola no emite.

**Evidencia.**
- `errorFromBody` (`index.html:1065-1077`) recorre `[body.error, body.message, body.detail]` y devuelve el primero que sea string no vacío. Con `{"error":"ERR_PROPOSAL_NOT_FOUND","message":"propuesta inexistente"}` devuelve `ERR_PROPOSAL_NOT_FOUND` y descarta el mensaje humano.
- `ERROR_HINTS` (`826-830`) busca `ERR_GATE_ACTOR_REQUIRED`, `ERR_GATE_JUSTIFICATION_REQUIRED` y `ERR_GATE_PROPOSAL_NOT_FOUND`. La consola emite `ERR_ACTOR_REQUIRED`, `ERR_JUSTIFICATION_REQUIRED` (`api.ts:105-116`) y `ERR_PROPOSAL_NOT_FOUND` (`202-204`); un 409 emite `ERR_GATE_SUPERSEDED_PROPOSAL` (`205-211`), que no tiene ayuda.
- Comprobación directa: `'ERR_PROPOSAL_NOT_FOUND'.includes('ERR_GATE_PROPOSAL_NOT_FOUND')` → `false`; ídem actor.
- Sondas: 404 `ERR_PROPOSAL_NOT_FOUND`; 400 `ERR_ACTOR_REQUIRED`; 409 `ERR_GATE_SUPERSEDED_PROPOSAL`.

**Riesgo.** La persona ve un código técnico sin explicación justo cuando algo salió mal; la ayuda que el autor escribió nunca se muestra.

**Propuesta.** Preferir `message` sobre `error` (o mostrar ambos: «propuesta inexistente (ERR_PROPOSAL_NOT_FOUND)»), agregar los códigos reales de la consola a `ERROR_HINTS` (incluido el 409) y testear `errorFromBody`/`friendlyError` con los cuerpos reales del servidor.

### UI-06 · Con una propuesta `REJECT`, el botón primario sigue diciendo «Aprobar» · Media

**Qué pasa.** Los botones de la compuerta tienen etiquetas fijas: «Aprobar», «Editar», «Rechazar». Si la propuesta del agente es `REJECT`, «Aprobar» significa aprobar el rechazo (y mandar un Mensaje Receptor de rechazo), mientras que «Rechazar» significa rechazar la propuesta del agente. Doble negación.

**Evidencia.**
- `index.html:1577` («Aprobar») y `1592` («Rechazar»), sin condicionar a `prop.action`; el chip de acción sí lo muestra (`actionChip`, `938-945`).
- Sonda de UI-01: propuesta `REJECT` con `mensajeReceptorXml` presente; `decide(..., "approved")` devuelve `ok:true` y `gate.check` queda `allowed:true`.
- El armador genera el Mensaje Receptor de rechazo con motivo (`proposal-builder.ts:129-140`).

**Riesgo.** La persona cree que está rechazando la factura cuando en realidad está confirmando el rechazo del agente y habilitando el envío; o al revés.

**Propuesta.** Etiquetar según la acción y la consecuencia: «Confirmar rechazo a Hacienda», «Aprobar aceptación», «Aprobar aceptación parcial»; explicar qué se envía; pedir confirmación extra cuando la acción sea `REJECT`.

### UI-07 · Un 409 de versión superada deja la tarjeta vieja accionable · Media

**Qué pasa.** Editar crea una propuesta nueva con otro id. Si la vista tiene la versión vieja (otra pestaña, o el usuario no refrescó), decidir devuelve 409; la UI muestra el error en el formulario pero no recarga ni deshabilita nada.

**Evidencia.**
- `editProposal` genera `id: randomUUID()` y `version+1` (`gate.ts:126-142`); la sonda confirma id nuevo `527b2426-…` y versión 2.
- Sonda: decidir sobre el id viejo → `409 {"error":"ERR_GATE_SUPERSEDED_PROPOSAL","message":"ERR_GATE_SUPERSEDED_PROPOSAL"}`.
- En la UI, el `catch` de `decide` solo hace `showAlert(alert, messageFrom(error))` (`index.html:1842-1843`); no llama a `loadDocuments()` ni marca la propuesta como obsoleta.

**Riesgo.** La persona reintenta una y otra vez sobre una tarjeta que ya no existe; o no entiende por qué la aprobación «no toma».

**Propuesta.** En 409 o 404, recargar la bandeja, seleccionar la versión vigente, avisar «esta propuesta fue reemplazada por la v2» y deshabilitar el formulario hasta que la recarga termine.

### UI-08 · Sin timeout ni cancelación: la carga y el envío pueden quedar eternos · Media

**Qué pasa.** Todos los `fetch` (cargar, aprobar/rechazar, editar) se hacen sin `AbortController` ni plazo. Si el servidor no responde, el estado queda en «Cargando…» o en busy con todos los botones deshabilitados, sin salida salvo recargar la página.

**Evidencia.**
- `fetch` sin `signal` en `loadDocuments` (`index.html:1960-1963`), `decide` (`1819-1823`) y `saveEdit` (`1913-1917`); grep de `AbortController|signal|timeout` en el HTML: sin coincidencias (los únicos `setTimeout` son del botón «Copiar», `1773`/`1776`).
- `setFormBusy` deshabilita todos los botones del formulario (`1488-1496`); mientras `state.busy` no es null, `selectDocument` retorna en silencio (`1241-1242`).
- El bloque de carga inicial no tiene fallback temporal (`1206-1210`).

**Riesgo.** Un servidor colgado o una red que no corta deja la consola inutilizable y sin mensaje; en el peor caso, una aprobación enviada pero sin respuesta queda «en curso» para la persona.

**Propuesta.** `AbortController` con timeout (p. ej. 15 s), mensaje «el servidor no respondió», botón «Cancelar» durante el busy y reintento idempotente.

### UI-09 · «Sin plazo» se ve como un plazo cómodo y se ordena al final · Media

**Qué pasa.** Cuando `diasHabilesRestantes` es `null` (por ejemplo, documento sin `deadlineAt`), el badge usa el tono normal, sin icono, y el orden lo manda al final.

**Evidencia.**
- `plazoInfo` (`index.html:956-958`): `days === null` → `{tone:"normal", urgent:false, short:"Sin plazo", long:"Sin plazo calculado"}`.
- `sortDocs` (`989-997`): `plazoDays(doc) ?? Infinity` → los sin plazo van después de todos.
- `plazoBadge` (`979-987`): sin icono cuando el tono es normal.

**Riesgo.** Un plazo desconocido (dato faltante) se lee como «tranquilo» y se atiende último; si el dato falta por un error, la factura puede vencer sin que nadie la mire.

**Propuesta.** Tono de advertencia propio para «Sin plazo», agruparlo arriba o en una sección «Plazo desconocido» y explicar que hay que completar el dato antes de decidir.

### UI-10 · Con la carga fallida, el contador dice «0 facturas» · Media-Baja

**Qué pasa.** `renderInbox` escribe `0 facturas` cuando no hay documentos, antes de mirar si hubo error. «Desconocido» se presenta como «cero».

**Evidencia.** `index.html:1212-1217`: `if (!hasDocs) { count.textContent = "0 facturas"; if (!state.loadError) body.append(emptyBlock()); return; }`. El error se muestra debajo, pero el contador ya dijo cero. El contador tiene `aria-live="polite"` (`779`), así que un lector de pantalla anuncia «0 facturas» junto con el error.

**Riesgo.** Se cree que la bandeja está vacía cuando en realidad no se pudo leer.

**Propuesta.** En error, contador «—» o «sin datos», y reservar «0 facturas» para una carga exitosa vacía.

### UI-11 · El rechazo no deja estado persistente y el banner de error del detalle es código muerto · Baja

**Qué pasa.** `messageBanner` soporta `error`/`info`/`success`, pero `detailMessage` solo se asigna con `kind:"success"`; un rechazo no tiene chip propio y desaparece al refrescar.

**Evidencia.** Asignaciones de `detailMessage`: `1833-1838` y `1932-1936`, ambas con `kind:"success"` (más las limpiezas). `messageBanner` (`1276-1303`) tiene ramas para error e info que nunca se usan. Tras rechazar, `prop.aprobada = false` (`1829`) y no hay chip «Rechazada» en ningún lado.

**Riesgo.** Después de refrescar, una propuesta rechazada se ve igual que una sin decidir (se solapa con UI-03).

**Propuesta.** Persistir la decisión en el DTO y mostrar un chip estable, o eliminar la rama muerta del banner para no dar una falsa sensación de cobertura.

### UI-12 · «Por vencer» incluye vencidas y «Vence hoy» no coincide con R8 · Baja

**Qué pasa.** El grupo urgente y el contador «· N por vencer» suman también las ya vencidas; y la UI pinta «Vence hoy» en rojo cuando R8 todavía la considera válida (`remaining >= 0`).

**Evidencia.** `plazoInfo` marca `urgent: true` para `overdue`, `today`, 1 y 2 días (`index.html:959-970`); el contador usa `urgent.length` con el texto «por vencer» (`1226`). `R8` usa `remaining >= 0` (`r8-deadline.ts:10`), así que a 0 días la regla está en verde y la UI dice «Vence hoy» en rojo.

**Riesgo.** El contador no dice cuántas están realmente por vencer frente a cuántas ya vencieron; la semántica de «vence hoy» depende de quién la mire.

**Propuesta.** Separar «Vencidas» y «Por vencer (≤ 2 días)»; unificar la definición de vencimiento entre R8, el badge y el runbook.

### UI-13 · Estados sin mapear salen crudos y en chip neutral · Baja

**Qué pasa.** `estadoLabel` mapea solo algunos valores; `estadoChip` cae en neutral por defecto (salvo substrings `excep`, `revisi`, `aprob`, `rechaz`, `venc`, `duplic`, `archiv`).

**Evidencia.** `index.html:908-936` contra `DocumentEstado` (`ports.ts:65-73`): `ERROR`, `RECIBIDO` y `EJECUTADO` no tienen etiqueta y `ERROR` no tiene color propio (queda gris como un estado pendiente). Hoy la bandeja no los lista (`memory.ts:27-35`), pero es justamente la razón por la que no se ven: si se corrige el filtro (UI-02), aparecerán crudos.

**Riesgo.** Un estado de error del sistema se ve igual que «Pendiente»; un valor nuevo del backend se muestra como texto técnico.

**Propuesta.** Mapa exhaustivo por enum (con test que recorra todos los valores), fallback explícito «Estado desconocido: X» en tono de advertencia.

### UI-14 · Sin `<noscript>`: si el JS no corre, queda «Cargando la bandeja…» · Baja

**Qué pasa.** El HTML inicial muestra el spinner y «Cargando la bandeja…»; todo se resuelve por JS inline. Si el JS falla (CSP, error de sintaxis, navegador viejo), no hay estado de error: queda cargando para siempre.

**Evidencia.** Markup inicial `index.html:781-795`; el script va de `804` a `1996`; no hay `<noscript>` (grep). El bloque de carga nunca se reemplaza sin JS (`1206-1210`).

**Riesgo.** Un fallo de despliegue o de CSP se diagnostica como «la consola es lenta» en lugar de «el JS no corre».

**Propuesta.** `<noscript>` con un mensaje claro y un temporizador que, si `loadDocuments` no arrancó, muestre error en vez de cargar eterno.

## Riesgos transversales

1. **Fiscal:** UI-01 permite aprobar un Mensaje Receptor fuera de plazo; UI-06 puede mandar el rechazo del agente como si fuera una aprobación.
2. **Confianza y auditoría:** UI-02/UI-03/UI-07 muestran como actuales estados que no lo son; la auditoría diría «aprobación humana válida» aunque la persona se haya guiado por una tarjeta vieja.
3. **Datos escondidos:** UI-02 oculta documentos `VENCIDO`/`APROBADO`/`ERROR` sin decirlo; el estado vacío es ambiguo.
4. **Accesibilidad:** el único anuncio vivo es el contador (`779`), que en error anuncia «0 facturas» (UI-10); el detalle no marca carga/error.
5. **Cobertura:** no hay tests de los estados de la UI; los 10 tests de la consola cubren `api.ts` y el HTTP de `server.ts`. Todos los hallazgos de este informe pueden convivir con la suite en verde.

## Propuestas priorizadas

1. **Bloquear la aprobación de MR en vencidas** y modelar «registrar sin MR» como acción explícita (UI-01).
2. **Un estado derivado único por factura** y hacer visibles los estados persistidos (UI-02).
3. **Exponer el `GateVerdict` completo** en el DTO y chips por causa (UI-03, UI-11).
4. **Separar red / servidor / datos viejos / no autorizado** con acciones distintas (UI-04, UI-05).
5. **Etiquetas de decisión según la acción de la propuesta** (UI-06).
6. **Recargar y marcar obsoleta** la tarjeta en 409/404 (UI-07).
7. **Timeout, cancelación y reintento** en todos los `fetch` (UI-08).
8. **Plazo desconocido ≠ plazo cómodo**, y contador separado para vencidas (UI-09, UI-12).
9. **Terminar el mapeo de estados y el fallback sin JS** (UI-13, UI-14).

## Qué no verifiqué

- **No abrí un navegador real.** No hay jsdom/happy-dom instalado y no se agregaron dependencias; lo visual y lo interactivo se infieren del código, no se observaron. No probé foco, teclado ni lector de pantalla.
- **No provoqué un 5xx de `/api/documents`** ni una caída de red real en el navegador: sondeé 403 (Host), 404 y 400 contra el servidor real, y leí los caminos de error. El `TypeError` de `fetch` no se ejecutó.
- **No corrí el flujo de edición en la UI**: verifiqué el 409 por HTTP, pero no cómo reacciona el formulario en el DOM.
- **No revisé Postgres**: la consola corre en memoria; el filtrado de `listPending` se verificó sobre `InMemoryDocumentStore`.
- **No verifiqué la ruta de PDF sin XML** (documento sin propuesta por confianza baja): el manejo de `propuesta: null` se leyó y se probó con un documento ingerido sin agente, no con el flujo de extracción.
- **No audité el diseño visual** (contraste, tamaños, jerarquía): eso excede este tema.
- **El árbol se movía**: las citas valen para los hashes del snapshot; si `index.html` cambió después, re-validar.
