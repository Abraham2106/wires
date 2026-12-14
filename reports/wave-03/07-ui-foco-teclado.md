# 07 · UI: navegación por teclado y manejo de foco en la consola

- **Repo:** `wires` (`C:\Users\solan\Documents\Personal\Hacks\wires`).
- **Tarea:** revisión de solo lectura de la consola web. El único archivo escrito es este informe; no se tocó código, dependencias ni git.
- **Foco:** orden de tabulación, foco al cambiar de factura, foco después de aprobar/editar, Escape y trampas de foco en diálogos.
- **Método:** lectura completa de `apps/wires-console/public/index.html` (1999 líneas), `apps/wires-console/src/server.ts`, `apps/wires-console/src/api.ts` y `apps/wires-console/tests/api.test.ts`, más una segunda pasada independiente delegada a un subagente Codex en modo solo lectura. Sin navegador ni librería de DOM disponibles en el entorno, así que la evidencia es estática y los comportamientos de navegador se razonan, no se ejecutan.
- **Corte:** números de línea del árbol de trabajo leído el 2026-12-14. Cada hallazgo cita además la función o el símbolo para sobrevivir a corrimientos.

## Mapa de foco actual

Orden real del DOM: `skip-link` → «Actualizar bandeja» del header → botones de factura de la bandeja (uno por factura, en dos grupos) → controles del detalle (banner con su botón de cerrar, «Copiar» hash, campos del formulario) → footer.

| Acción | Dónde queda el foco | Evidencia |
| --- | --- | --- |
| Carga inicial | `body`; no se enfoca nada | `loadDocuments` (:1949-1989) |
| Seleccionar una factura | Se queda en el botón de la bandeja; se marca `aria-current` y se anuncia por `#sr-status` | `selectDocument` (:1241-1259), `updateSelection` (:1232-1239), `announce` (:1251) |
| Abrir «Editar» | `#edit-cuenta` (segundo campo, no el primero) | :1740-1742 |
| Cancelar edición | `#edit-btn` | :1683-1695, :1743-1745 |
| Guardar edición con éxito | Banner del detalle (`tabindex="-1"`) | :1938, :1730-1736 |
| Aprobar o rechazar con éxito | Banner del detalle | :1841, :1730-1736 |
| Error de validación | Primer campo inválido | :1810, :1899 |
| Error de red o de la compuerta | Se pierde (el botón activado fue deshabilitado y no se restaura) | :1816, :1843-1847, :1910, :1940-1944 |
| «Actualizar bandeja» | Se pierde si el botón estaba enfocado; el detalle se reconstruye sin foco | :1953-1957, :1986-1988 |
| Cerrar el banner | `#detail-title` | :1296, :1737-1739 |

## Resumen priorizado

| ID | Hallazgo | Severidad |
| --- | --- | --- |
| K1 | «Actualizar bandeja» destruye el foco y puede cambiar de factura en silencio | **Alta** |
| K2 | Los errores de aprobar/rechazar/guardar no recuperan el foco | Media |
| K3 | Un refresco durante una decisión o edición en vuelo desconecta el formulario y su alerta | Media |
| K4 | No hay ruta directa bandeja→detalle; en móvil se mueve la vista, no el foco | Media |
| K5 | Abrir o cancelar edición descarta la justificación ya escrita | Media |
| K6 | El skip link apunta a un destino no enfocable y no llega al detalle | Baja |
| K7 | Abrir edición enfoca el segundo campo, no el primero | Baja |
| K8 | El fallback de copiar el hash deja el foco en el `body` | Baja |
| K9 | No hay manejo de Escape | Baja |
| K10 | Enter es asimétrico entre decisión y edición; el select inválido no se marca | Baja |
| K11 | Ruido potencial en regiones vivas (`inbox-count` + `sr-status`) | Baja |
| K12 | La selección se bloquea en silencio mientras hay una operación | Baja |
| K13 | Hoy no hay diálogos modales, así que no hay trampa de foco | Informativo |

## Hallazgos

### K1 · «Actualizar bandeja» destruye el foco y puede cambiar de factura en silencio

**Severidad: Alta.** **Tipo: bug de foco + riesgo de decisión sobre la factura equivocada.**

`loadDocuments` deshabilita el botón que inició la acción (:1953-1956), vuelve a renderizar la bandeja (:1957 → `renderInbox` limpia el contenedor en :1201) y, al terminar, reconstruye el detalle completo sin foco (:1986-1988 → `renderDetail` :1704-1729). Los botones «Reintentar» y «Actualizar» de los estados de error/vacío (:1122, :1132) también llaman a `loadDocuments`, y son ellos mismos los que desaparecen.

Además, si la factura seleccionada ya no está en la respuesta, se selecciona la primera en silencio (:1971-1977) y el detalle cambia sin anuncio ni foco. En una consola de aprobación eso puede terminar en una persona aprobando otra factura.

**Evidencia:** `refreshButton.disabled = true` (:1954), `clear(body)` en `renderInbox` (:1201), `renderInbox(); renderDetail();` en el `finally` (:1986-1987), reselección silenciosa (:1971-1977). El efecto de perder el foco al deshabilitar o eliminar el control activo es comportamiento conocido de Chromium/Firefox; no se ejecutó aquí.

**Impacto:** el usuario de teclado pierde su posición y, con bandejas largas, tiene que recorrer todo otra vez; el siguiente Tab puede empezar desde el skip link.

**Propuesta:** no deshabilitar el control enfocado (usar `aria-disabled` y un guard en el handler, o mover el foco antes de deshabilitar); después de cargar, restaurar el foco al botón de actualizar o a la factura seleccionada; si la selección cambió porque la factura desapareció, anunciarlo y enfocar `#detail-title`; reconciliar los nodos existentes por id en vez de re-renderizar todo.

### K2 · Los errores de aprobar/rechazar/guardar no recuperan el foco

**Severidad: Media.** **Tipo: bug de foco en el camino de error.**

`setFormBusy` deshabilita todos los botones del formulario, incluido el que se acaba de activar (:1488-1496). Si el POST falla, `showAlert` muestra el error (:1843 en `decide`, :1940 en `saveEdit`) y el `finally` vuelve a habilitar los botones (:1846-1847, :1943-1944), pero nada devuelve el foco. El `role="alert"` (:1572, :1678) anuncia el texto, aunque la posición de teclado queda en `body`.

**Impacto:** el error puede oírse pero no hay un punto claro para corregirlo o reintentar; en un formulario al final del detalle, re-tabular es caro.

**Propuesta:** dar `tabindex="-1"` a la alerta y enfocarla después de mostrarla, o guardar el botón iniciador y restaurarlo cuando se rehabilite. Mantener el comportamiento actual de éxito (foco al banner, :1841/:1938), que sí es correcto.

### K3 · Un refresco durante una decisión o edición en vuelo desconecta el formulario y su alerta

**Severidad: Media.** **Tipo: carrera entre refresco y mutación.**

`state.busy` solo bloquea la selección de otra factura (:1242); no bloquea «Actualizar bandeja» ni `loadDocuments` (:1949-1989). Mientras un `decide` o `saveEdit` espera respuesta, un refresco reemplaza el detalle (:1987); cuando el POST falla, su `catch` escribe en la alerta del formulario ya eliminado (:1843, :1940) y nadie ve el error.

**Impacto:** error invisible o no anunciado, además de la pérdida de foco del formulario en vuelo.

**Propuesta:** deshabilitar o posponer el refresco mientras haya una operación (`state.busy`), o dirigir el resultado a una región persistente identificada por propuesta y operación, y re-renderizar recién al terminar.

### K4 · No hay ruta directa bandeja→detalle; en móvil se mueve la vista, no el foco

**Severidad: Media.** **Tipo: diseño de navegación de teclado.**

El orden de tabulación pasa por «Actualizar» y por todos los botones de factura antes de llegar al detalle (:755, :775, :1145-1178). El skip link (:73-86, :755) salta al `main`, cuyo primer contenido es la bandeja, no el detalle. Al seleccionar una factura, el foco se queda correctamente en la lista (:1241-1259), pero en pantallas de 900 px o menos se hace `scrollIntoView` del detalle (:1254-1258): la vista queda abajo y el foco arriba, fuera de pantalla; el siguiente Tab vuelve a la bandeja.

**Propuesta:** agregar «Ir al detalle» y «Volver a la factura seleccionada» como enlaces/botones reales; en móvil, después del scroll mover el foco a `#detail-title` (ya tiene `tabindex="-1"`, :1316), o no desplazar si no se va a mover el foco. Introducir `roving tabindex` solo si se adopta el patrón compuesto completo (flechas, Home/End, semántica de lista).

### K5 · Abrir o cancelar edición descarta la justificación ya escrita

**Severidad: Media.** **Tipo: pérdida de trabajo en un cambio de modo.**

La justificación se crea vacía en cada render (:1551-1558); el único valor que sobrevive es el actor (`state.lastActor`, :840, :1532, :1814). Abrir «Editar» (:1584-1588) o cancelar (:1683-1695) llama a `renderDetail`, que reconstruye todo el detalle (:1704-1729).

**Impacto:** quien escribe la justificación, decide revisar la propuesta con «Editar» y vuelve, pierde el texto; es un incentivo a aprobar sin justificación real o a escribirla dos veces.

**Propuesta:** guardar borradores por factura (actor, justificación, campos de edición) en `state` y restaurarlos al re-renderizar; limpiar el borrador solo tras una decisión exitosa o un descarte explícito.

### K6 · El skip link apunta a un destino no enfocable y no llega al detalle

**Severidad: Baja.** **Tipo: detalle de accesibilidad.**

`<main id="contenido">` (:775) no tiene `tabindex="-1"`. La navegación por fragmento mueve el punto de inicio de tabulación en navegadores modernos, pero el cambio de foco no es consistente entre navegadores y lectores. Además el enlace salta el header pero no la bandeja.

**Propuesta:** hacer el destino enfocable (`tabindex="-1"` en el `main` o en un `h2` real), agregar un segundo enlace «Saltar al detalle» y verificar en navegador que el Tab siguiente continúe dentro del contenido.

### K7 · Abrir edición enfoca el segundo campo, no el primero

**Severidad: Baja.** **Tipo: inconsistencia de foco.**

El primer campo del formulario de edición es `#edit-action` (:1618-1623), pero `renderDetail({focus:"edit"})` enfoca `#edit-cuenta` (:1740-1742). La validación, en cambio, enfoca el select cuando falta la acción (:1867-1869).

**Propuesta:** enfocar `#edit-action` (primer campo) o el encabezado `#edit-title` con `tabindex="-1"` si se quiere presentar primero la advertencia (:1612-1614). Mantener una sola regla: primer campo o encabezado.

### K8 · El fallback de copiar el hash deja el foco en el `body`

**Severidad: Baja.** **Tipo: bug de foco latente.**

`copyHash` crea un `textarea` fuera de pantalla, lo selecciona y lo elimina (:1760-1769) sin restaurar el foco al botón. En `http://127.0.0.1` el contexto es seguro y se usa `navigator.clipboard` (sin mover el foco), así que el fallback rara vez corre, pero el bug queda para un contexto no seguro o un navegador sin Clipboard API.

**Propuesta:** en un `finally`, devolver el foco al botón si el auxiliar lo tomó; anunciar también el error (hoy solo se anuncia el éxito, :1771-1776).

### K9 · No hay manejo de Escape

**Severidad: Baja.** **Tipo: tecla esperada ausente.**

No hay ningún listener `keydown`, `keyup` o `keypress` en el archivo. En modo edición la única salida es el botón «Cancelar» (:1683-1695); el banner solo se descarta con su botón (:1288-1300).

**Propuesta:** Escape cancela edición y devuelve el foco a `#edit-btn` (con una política explícita si hay cambios sin guardar: confirmar o mantener el borrador); Escape dentro del banner lo descarta y enfoca el título. No interpretar Escape como cancelación de un POST ya enviado ni interferir con el comportamiento nativo del `<select>`.

### K10 · Enter es asimétrico entre decisión y edición; el select inválido no se marca

**Severidad: Baja.** **Tipo: comportamiento de teclado inconsistente.**

En la decisión, «Aprobar» y «Rechazar» son `type="button"` (:1577, :1592) y el formulario solo hace `preventDefault` (:1515): Enter en el campo Actor o en la justificación no envía nada. En edición sí hay un botón `submit` (:1682) y el formulario llama a `saveEdit` (:1616), así que en la mayoría de navegadores Enter en «Cuenta contable» puede guardar. Además, cuando falta la acción, solo se muestra la alerta y se enfoca el select (:1867-1869), sin `aria-invalid` ni error asociado.

**Propuesta:** decidir y documentar el contrato: si la aprobación debe ser deliberada, mantener Enter fuera de la decisión y quizá usarlo para pasar de Actor a Justificación; si no, agregar un submit explícito. Para el select, agregar nodo de error y `aria-invalid`, limpiarlo al corregir.

### K11 · Ruido potencial en regiones vivas

**Severidad: Baja.** **Tipo: anuncios duplicados o solapados.**

`#inbox-count` es `aria-live="polite"` (:779) y se reescribe en cada render (:1207, :1215, :1224-1226), mientras `#sr-status` anuncia selección (:1251) y copia del hash (:1772). Con lector de pantalla puede haber anuncios encimados o dobles.

**Propuesta:** dejar una sola región para eventos significativos; quitar `aria-live` del contador o anunciar solo cambios relevantes. Verificar con NVDA/VoiceOver antes de cambiar.

### K12 · La selección se bloquea en silencio mientras hay una operación

**Severidad: Baja.** **Tipo: feedback ausente.**

`selectDocument` retorna si `state.busy` (:1242), pero los botones de la bandeja siguen habilitados: `setFormBusy` solo deshabilita los del formulario (:1489). Un usuario de teclado que elige otra factura mientras se envía una decisión no recibe ninguna respuesta.

**Propuesta:** marcar la bandeja como `aria-busy`, usar `aria-disabled` en los botones y anunciar «esperando respuesta», o encolar la selección para aplicarla al terminar.

### K13 · Hoy no hay diálogos modales, así que no hay trampa de foco

**Severidad: Informativo.** **Tipo: contexto para el futuro.**

El banner de mensajes (:1276-1303) y la sección de edición (:1601-1702) son contenido en línea. No hay `<dialog>`, `role="dialog"`, `aria-modal`, `inert` ni lógica de confinamiento de Tab, y por eso hoy no corresponde atrapar el foco.

**Si se agrega un diálogo** (por ejemplo, una confirmación antes de aprobar o rechazar): usar `<dialog>` nativo con `showModal()`, nombre accesible, foco inicial deliberado, Tab/Shift+Tab contenidos, fondo inerte, cierre con Escape cuando corresponda y retorno del foco al iniciador o a un reemplazo lógico si desapareció. El diálogo de confirmación de Power Automate ocurre fuera del navegador y no aplica a esta página.

## Bases buenas (para no perderlas)

- `:focus-visible` global y variante para el header oscuro (:57-61).
- Skip link visible al enfocar (:73-86, :755).
- Destinos de foco programáticos con `tabindex="-1"`: título del detalle (:1316) y banner (:1284).
- Foco después de éxito (:1841, :1938), al primer inválido (:1810, :1899), al cancelar edición (:1691) y al cerrar el banner (:1296).
- `aria-current` en la factura seleccionada (:1150) y su actualización (:1232-1239).
- Anuncio de selección y copia en región viva (:802, :1043-1046, :1251).
- Respeto de `prefers-reduced-motion` (:739-746) y `forced-colors` (:748-751).

## Riesgos

| Riesgo | Disparador | Impacto | Mitigación propuesta |
| --- | --- | --- | --- |
| Aprobar la factura equivocada | Refresco que reselecciona la primera factura sin anuncio (:1971-1977) + foco perdido (K1) | Decisión humana sobre un documento distinto al que se estaba leyendo | Enfocar/anunciar el cambio de selección; no auto-seleccionar en refrescos silenciosos |
| Aprobación sin saber que falló | Refresco durante la decisión (K3) + error sin foco (K2) | La persona cree que la decisión se registró | Bloquear refresco durante mutaciones; alerta persistente y enfocada |
| Trabajo perdido al alternar modos | Abrir/cancelar edición (K5) | Justificación reescrita o aprobada sin sustento | Borradores por factura en `state` |
| Fatiga de Tab | Bandeja con muchas facturas (K4) | Recorrido largo hasta el formulario | Enlaces entre paneles; roving solo con patrón completo |
| Foco fuera de pantalla en móvil | Selección con ancho ≤900 px (:1254-1258) | Desorientación; Tab vuelve arriba | Mover foco al título del detalle o no desplazar |
| Regresión sin cobertura | No hay pruebas de frontend; `tests/api.test.ts` solo cubre la API (:1-80) | Los arreglos de foco se rompen sin que nadie lo note | Pruebas de DOM (jsdom/happy-dom) o Playwright + axe en CI cuando se pueda agregar la dependencia |

## Propuestas priorizadas

1. **P1 (K1):** estabilizar el foco en el refresco. Mantener el botón enfocado (`aria-disabled` + guard) o restaurar el foco después; anunciar y enfocar el título si cambió la factura seleccionada.
2. **P2 (K2/K3):** errores que no se pierden: bloquear el refresco mientras `state.busy`, enfocar la alerta con `tabindex="-1"` y restaurar el iniciador.
3. **P3 (K4/K6):** navegación entre paneles: «Ir al detalle» / «Volver», `tabindex="-1"` en el destino y foco coherente en móvil.
4. **P4 (K5):** borradores por factura para no perder justificación ni campos de edición.
5. **P5 (K9/K10):** política de teclado explícita: Escape para cancelar edición/descartar banner y contrato documentado de Enter.
6. **P6 (K7/K8/K11/K12):** detalles: foco al primer campo, restaurar foco al copiar, una sola región viva, feedback durante operaciones.
7. **P7 (K13):** si aparece un modal, checklist de diálogo antes de mergear.

## Qué no verifiqué

- No abrí la consola en un navegador: no ejecuté Tab, Enter ni Escape, y no observé `document.activeElement` real. El entorno no tiene navegador ni herramientas de automatización, y `node_modules` no incluye jsdom, happy-dom, Playwright, Puppeteer ni axe.
- No probé con lectores de pantalla (NVDA, JAWS, VoiceOver), zoom, alto contraste ni dispositivos móviles.
- La pérdida de foco al deshabilitar o eliminar el control activo (K1, K2) se deduce del comportamiento estándar de los navegadores; no se reprodujo aquí.
- No reproduje las carreras de red de K3 ni el fallback de portapapeles de K8.
- No revisé el estado de git ni el historial: los números de línea corresponden al árbol de trabajo leído hoy.
- No evalué el diálogo de confirmación de Power Automate: ocurre fuera de la consola web.

## Archivos leídos

`apps/wires-console/public/index.html`, `apps/wires-console/src/server.ts`, `apps/wires-console/src/api.ts`, `apps/wires-console/tests/api.test.ts`, `package.json`.
