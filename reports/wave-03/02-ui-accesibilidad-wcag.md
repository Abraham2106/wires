# 02 · Accesibilidad WCAG 2.2 AA de la consola HTML

- **Repo:** `C:\Users\solan\Documents\Personal\Hacks\wires`
- **Fecha:** 14 dic 2026
- **Tarea:** revisión de solo lectura de la consola HTML; el único archivo escrito es este informe.
- **Veredicto corto:** la base es sólida (HTML semántico, foco visible, etiquetas reales, estados con texto, regiones vivas y `prefers-reduced-motion`). No encontré un fallo AA demostrado sin navegador, pero sí un candidato alto (errores del servidor mostrados como código crudo), varios huecos de foco/anuncio y riesgos de zoom y contraste no-textual que hay que verificar en ejecución.

## 1. Contexto y alcance

La consola es **un solo archivo**: `apps/wires-console/public/index.html` (1999 líneas, CSS y JS inline, sin framework). `apps/wires-console/src/server.ts` lo sirve en `/` y expone `/api/documents`, `/api/proposals/:id/decision`, `/api/proposals/:id/edit` y `/api/audit`; la API vive en `apps/wires-console/src/api.ts`.

Lo revisado: el HTML completo, los tokens de color y todas las ramas de render del JS de la consola; además `api.ts`, `server.ts` y `http-utils.ts` para entender qué errores llegan a la UI. No se ejecutó nada.

El informe de la ola anterior (`reports/wave-01/12-accessibility-testing.md`) auditó el diseño cuando la consola no existía. Este es la auditoría de la implementación actual, así que los IDs son nuevos (`ACC-xx`) y no continúan los `A11Y-xx`.

## 2. Lo que ya cumple (con evidencia)

| Criterio | Evidencia en `public/index.html` |
| --- | --- |
| 3.1.1 Idioma | `<html lang="es-CR">` (línea 2) |
| 2.4.2 Título de página | `<title>wires · Consola de aprobación</title>` (7) |
| 1.4.4 Zoom habilitado | viewport sin `maximum-scale` ni `user-scalable=no` (5) |
| 2.4.1 Evitar bloques | skip link estilizado y visible al foco (73-86, 755) |
| 1.3.1 Estructura | `header`, `main#contenido`, secciones con `aria-labelledby`/`aria-label`, `footer` (757, 775, 776, 788, 798); listas `ul/li`; `dl/dt/dd` (391-410, 1335-1345) |
| 2.4.7 Foco visible | `:focus-visible` de 3 px con offset (57-61), anillo específico para fondo oscuro (36, 61), inputs con anillo propio (545-549) |
| 2.3.3 Movimiento | `prefers-reduced-motion` desactiva animaciones y scroll suave (739-746); el scroll de selección lo respeta (1256-1257) |
| 2.5.8 Tamaño de objetivo | botones base `min-height: 44px` (595), chicos 34 px (623), cerrar banner 30×30 (646-659): todos ≥ 24×24 |
| 3.3.2 Etiquetas e instrucciones | `label for` real en actor, justificación y edición (1544, 1565, 1656, 1663, 1671), con textos de ayuda enlazados por `aria-describedby` |
| 3.3.1 / 3.3.3 Errores de campo | `aria-invalid`, error inline enlazado y foco al primer campo inválido (1464-1474, 1533-1535, 1557-1559, 1809-1812) |
| 1.3.5 Identificar el propósito | `autocomplete="name"` en actor (1530) |
| 4.1.2 Nombre, rol, valor | controles nativos, botón de cerrar con `aria-label` (1293), `aria-current` en el documento seleccionado (1150) |
| 4.1.3 Mensajes de estado | región `role="status"` oculta (802, 1043-1046), contador `aria-live="polite"` (779), banner con `role` según tipo (1283), `aria-busy` en bandeja y formularios (781, 1202, 1490) |
| 3.3.7 Entrada redundante | el actor se conserva entre renders (840, 1532, 1814) |
| 2.1.1 Teclado | todo son `button`, `input`, `select`, `textarea`; sin trampas de foco ni `tabindex` positivos |

### Contraste (1.4.3 / 1.4.11)

Calculado a mano sobre los tokens hex declarados (11-42), no medido sobre píxeles renderizados:

| Par | Ratio aprox. | AA |
| --- | --- | --- |
| texto `--muted #56615a` sobre blanco | 6.5:1 | sí |
| `--muted` sobre `--bg #f2f0e9` | 5.7:1 | sí |
| `--ok #0d6538` sobre `--ok-bg #e6f4ec` | 6.3:1 | sí |
| `--bad #9e1c1c` sobre `--bad-bg #fbeaea` | 6.9:1 | sí |
| `--warn #7a4400` sobre `--warn-bg #fff2d9` | 7.1:1 | sí |
| `--info #1c4f8a` sobre `--info-bg #e9f1fa` | 7.3:1 | sí |
| blanco sobre `--brand #0c5b3c` (botón primario) | 8.2:1 | sí |
| borde de input `--line-strong #8a8375` sobre blanco | 3.8:1 | sí (no textual) |
| foco `--focus #0b57d0` sobre blanco | 6.4:1 | sí |
| foco `--focus-on-dark #ffd166` sobre header `#0c4a32` | 7.1:1 | sí |
| `chip-neutral #3c4640` sobre `#eef0ed` | 8.6:1 | sí |
| borde `--line #d7d3c7` sobre blanco (tarjetas, botón de documento) | 1.5:1 | no (ver ACC-14) |
| borde del botón peligro `#cf9c9c` sobre blanco (612) | 2.4:1 | no (ver ACC-14) |

## 3. Hallazgos

Severidad: **Alta** (probable barrera), **Media** (degradación o riesgo de error), **Baja** (mejora).

| ID | Sev. | Criterio | Hallazgo | Evidencia |
| --- | --- | --- | --- | --- |
| ACC-01 | Alta | 3.3.1 (A), 3.3.3 (AA) | Los errores del servidor se muestran como **código crudo** y la lista de mensajes amigables no coincide con los códigos que la API devuelve de verdad. | `index.html` 826-830 (`ERR_GATE_ACTOR_REQUIRED`, `ERR_GATE_JUSTIFICATION_REQUIRED`, `ERR_GATE_PROPOSAL_NOT_FOUND`), 1065-1083 (`errorFromBody` devuelve `body.error` antes que `body.message`); `server.ts` 69 (`{error: code, message}`); `api.ts` 108 (`ERR_ACTOR_REQUIRED`), 110-115 (`ERR_JUSTIFICATION_REQUIRED`), 202-217 (`ERR_PROPOSAL_NOT_FOUND`, conflictos `ERR_GATE_*`) |
| ACC-02 | Media | 3.3.4 (AA) | Aprobar y rechazar se ejecutan con un solo clic, sin confirmación ni resumen final de acción+versión+hash, en una decisión con consecuencia fiscal aguas abajo. La pantalla previa muestra el hash, pero no hay paso de confirmación explícito. | `index.html` 1441-1460 (hash), 1574-1594 (botones con `onclick` directo a `decide`), 1596-1597 |
| ACC-03 | Media | 2.4.3 (A), 4.1.3 (AA) | Al pulsar «Reintentar» del bloque de error, ese botón se destruye con el re-render y el foco cae al `body`; no se anuncia el resultado de la recarga. Lo mismo aplica al bloque de carga inicial. | `index.html` 1116-1124 (bloque con botón), 1198-1217 (`renderInbox` limpia el cuerpo), 1980-1988 (`finally` vuelve a renderizar) |
| ACC-04 | Media | 3.3.1 (A), 4.1.3 (AA) | Las alertas de formulario se crean ocultas y `showAlert` escribe el texto **antes** de mostrarlas; varios lectores de pantalla no anuncian contenido cambiado mientras el nodo está en `display:none`. Los errores de campo, además, no son región viva: dependen por completo del movimiento de foco. | `index.html` 1476-1480 (`showAlert`), 1572 y 1678 (alertas creadas con `hidden`), 1464-1474 y 1809-1812 (errores de campo) |
| ACC-05 | Media | 2.4.1 (A) | El skip link apunta a `main#contenido`, que no es enfocable (`tabindex="-1"` ausente); en algunos navegadores/lectores el foco no se mueve al destino. | `index.html` 755 (enlace), 775 (`main` sin `tabindex`) |
| ACC-06 | Media | 4.1.3 (AA) | No hay `<noscript>`: si el JS falla, `#inbox-body` queda con `aria-busy="true"` para siempre mostrando «Cargando bandeja…», sin explicación ni acción. | `index.html` 781 (`aria-busy="true"`), 782-785, 804-1997 (todo el contenido depende del script); no existe `noscript` en el archivo |
| ACC-07 | Baja | 1.4.1 (A) | Los resúmenes nombran el estado por color («N de M en verde», «N reglas en rojo») aunque cada regla sí lleve texto «Cumple/No cumple». | `index.html` 1171, 1359, 1374-1382 |
| ACC-08 | Media | 1.4.4, 1.4.10, 1.4.12 (AA) | Riesgo de recorte con zoom 200 %/400 % o espaciado de texto: chips y plazo con `white-space: nowrap`, emisor con elipsis, bandeja con `overflow: hidden` y badge de conteo con alto fijo. | `index.html` 153 (overflow), 254-262 (emisor nowrap+ellipsis), 282 y 298 (nowrap), 198-209 (alto 20 px) |
| ACC-09 | Baja | 1.3.1 (A) / 2.4.6 (AA) | No hay `h1`: la jerarquía arranca en `h2`. La estructura se entiende igual, pero el outline no tiene raíz. | `index.html` 766 (marca en `p`), 778, 1316 |
| ACC-10 | Baja | 4.1.2 (A) | El botón de copiar se llama solo «Copiar», sin indicar qué copia. | `index.html` 1449-1458 |
| ACC-11 | Baja | 3.3.1 (A), 3.3.3 (AA) | El `select` de acción en edición no recibe `aria-invalid` ni error inline; el error va a una alerta general y luego se mueve el foco. | `index.html` 1618-1628, 1865-1870 |
| ACC-12 | Baja | 2.1.1 (A) | Enter dentro de los campos del formulario de decisión no hace nada: el `onsubmit` solo previene el default y los botones son `type="button"`. Se puede completar con Tab+Espacio, pero es una fricción de teclado. | `index.html` 1515, 1577, 1592 |
| ACC-13 | Baja | 4.1.3 (AA) | `announce()` reemplaza el texto de `#sr-status` sin limpiarlo antes; dos anuncios idénticos seguidos no se vuelven a leer. | `index.html` 1043-1046, 802 |
| ACC-14 | Baja | 1.4.11 (AA) | Bordes por debajo de 3:1 en elementos cuyo límite ayuda a identificar el control: tarjetas/documento (`--line`) y botón peligro. El texto sí identifica los controles, por eso es riesgo y no fallo demostrado. | `index.html` 18, 229, 612; ratios en la tabla de contraste |
| ACC-15 | Baja | 1.3.1 / 2.4.4 | El nombre del emisor se trunca visualmente y el texto completo solo está en `title`, que no existe en táctil y no siempre se anuncia. El nombre accesible del botón sí contiene el texto completo. | `index.html` 254-262, 1157 |
| ACC-16 | Baja | 4.1.3 (AA) | Posible doble anuncio y ruido: banner `role="status"` que además recibe foco programático, contador `aria-live`, `#sr-status` y dos `role="status"` de «Enviando…» dentro de formularios con `aria-busy`. | `index.html` 1276-1302, 779, 802, 1106-1114, 1593, 1696, 1830-1841 |
| ACC-17 | Baja | 4.1.3 (AA) | Si falla la copia del hash, solo cambia el texto del botón; no hay anuncio para lectores de pantalla (el éxito sí se anuncia). | `index.html` 1774-1777 |

### Detalle de los hallazgos que más pesan

**ACC-01 · Errores crudos.** El flujo es: `api.ts` lanza `HttpError(400, "ERR_ACTOR_REQUIRED", "actor obligatorio")` → `server.ts` responde `{"error":"ERR_ACTOR_REQUIRED","message":"actor obligatorio"}` → `errorFromBody` recorre `[body.error, body.message, body.detail]` y devuelve el **primero** que sea string no vacío, es decir el código → `friendlyError` busca ese código en `ERROR_HINTS` y no lo encuentra porque la lista usa el prefijo `ERR_GATE_`. Resultado: el usuario ve `ERR_ACTOR_REQUIRED` en la alerta. La validación del cliente tapa los casos triviales (actor vacío, justificación corta), pero los conflictos reales de concurrencia (`ERR_GATE_SUPERSEDED_PROPOSAL`, `ERR_GATE_PROPOSAL_TAMPERED`) sí pueden llegar crudos. Lo correcto es preferir `message` sobre `error`, o mapear por código con los códigos reales.

**ACC-04 · Alertas ocultas.** `el("div", {role:"alert", hidden:true})` se inserta en el DOM oculto. Cuando ocurre el error, `showAlert` hace `node.textContent = message` y después `node.hidden = false`. El patrón robusto es al revés: mostrar la región (vacía) y luego escribir el texto, o mantener una única región viva siempre presente fuera del formulario. Para los errores de campo, el foco al primer inválido suele bastar con `aria-describedby`, pero si el foco ya estaba en ese campo el error no se anuncia.

## 4. Riesgos

| Riesgo | Impacto | Probabilidad | Mitigación |
| --- | --- | --- | --- |
| Aprobar o rechazar por error al no haber confirmación (ACC-02) | Alto: decisión fiscal equivocada | Media | Diálogo de confirmación con acción, versión y hash corto |
| Error del servidor irreconocible para la persona usuaria (ACC-01) | Medio: no sabe qué corregir ni si reintentar | Media-Alta | Mensajes accionables por código + `message` como respaldo |
| Foco perdido tras reintentar/cargar (ACC-03) | Medio: desorientación con teclado y lector | Media | Restaurar foco a un ancla estable y anunciar el resultado |
| Alertas que no se anuncian (ACC-04) | Medio: el error solo se ve | Media | Región viva persistente + prueba con NVDA |
| Recorte con zoom 200-400 % (ACC-08) | Medio: contenido o acciones inalcanzables | Media | Permitir wrap, `min-width: 0`, prueba a 320 px y 200 % |
| Sin `<noscript>` (ACC-06) | Bajo-Medio: página muerta sin explicación | Baja | Mensaje alternativo + `aria-busy` en `finally` |
| Regresiones de accesibilidad sin pruebas | Medio | Alta | Test de axe sobre HTML servido en CI (cuando se permita instalar dependencias) |
| Requisito de accesibilidad de una pyme o institución | Medio comercial | Baja-Media | Declarar objetivo AA y adjuntar este informe como evidencia parcial |

## 5. Propuestas (archivo + criterio)

| # | Archivo | Cambio propuesto | Criterio |
| --- | --- | --- | --- |
| P1 | `apps/wires-console/public/index.html` | En `errorFromBody`, preferir `body.message` sobre `body.error`; alinear `ERROR_HINTS` con los códigos reales de `api.ts` (`ERR_ACTOR_REQUIRED`, `ERR_JUSTIFICATION_REQUIRED`, `ERR_PROPOSAL_NOT_FOUND`, `ERR_GATE_SUPERSEDED_PROPOSAL`, `ERR_GATE_PROPOSAL_TAMPERED`) | 3.3.1, 3.3.3 |
| P2 | `apps/wires-console/public/index.html` | Diálogo de confirmación antes de aprobar/rechazar con resumen (acción, versión, hash corto); foco al título, Escape cierra, foco vuelve al botón | 3.3.4 |
| P3 | `apps/wires-console/public/index.html` | `showAlert`: `node.hidden = false` primero y luego el texto; mantener una región `role="alert"` persistente; o dar `role="alert"` a los errores de campo | 3.3.1, 4.1.3 |
| P4 | `apps/wires-console/public/index.html` | Tras una recarga exitosa o fallida, mover el foco al encabezado de la bandeja (o al bloque de error) y anunciarlo; no dejar que el botón enfocado desaparezca | 2.4.3, 4.1.3 |
| P5 | `apps/wires-console/public/index.html` | `main#contenido` con `tabindex="-1"` | 2.4.1 |
| P6 | `apps/wires-console/public/index.html` | `<noscript>` con explicación y acción; asegurar `aria-busy="false"` en el `finally` aunque falle el fetch | 4.1.3 |
| P7 | `apps/wires-console/public/index.html` | Cambiar resúmenes a «N de M reglas cumplen» / «N reglas no cumplidas» | 1.4.1 |
| P8 | `apps/wires-console/public/index.html` | Permitir wrap en `.chip`/`.plazo` en anchos chicos, `min-width: 0` en filas, probar 320 px, 200 % y espaciado de texto | 1.4.4, 1.4.10, 1.4.12 |
| P9 | `apps/wires-console/public/index.html` | `h1` visible o `sr-only` («Consola de aprobación de facturas»), o convertir la marca en `h1` | 1.3.1, 2.4.6 |
| P10 | `apps/wires-console/public/index.html` | `aria-label` al botón de copiar («Copiar hash SHA-256 de la propuesta») | 4.1.2 |
| P11 | `apps/wires-console/public/index.html` | Error inline y `aria-invalid` para el `select` de edición, igual que los demás campos | 3.3.1, 3.3.3 |
| P12 | `apps/wires-console/public/index.html` | Manejar Enter en el formulario de decisión (submit real o `keydown` que dispare la acción primaria) | 2.1.1 (mejora) |
| P13 | `apps/wires-console/public/index.html` | `announce()`: limpiar la región y escribir en el siguiente tick | 4.1.3 |
| P14 | `apps/wires-console/public/index.html` | Subir el contraste de bordes que delimitan controles (botón peligro y tarjeta de documento) a ≥ 3:1 | 1.4.11 |
| P15 | `apps/wires-console/tests/a11y.test.ts` (nuevo) | Cuando se permita instalar dependencias: axe-core sobre el HTML servido y casos de foco/teclado | Regresión AA |
| P16 | `docs/wires/adr/` | ADR que declare WCAG 2.2 AA como objetivo y este informe como evidencia parcial | Gobernanza |

## 6. Qué no verifiqué

- **No ejecuté la consola ni un navegador**: todo es lectura estática de HTML/CSS/JS; no probé interacción real.
- **No medí contraste sobre píxeles renderizados**: los ratios son cálculos a mano sobre tokens hex; los colores con alpha (header, botón sobre fondo oscuro, skeleton) los compuse aproximadamente. Falta pasar un medidor real (DevTools/Colour Contrast Analyser) a cada estado.
- **No corrí lectores de pantalla**: no probé NVDA, VoiceOver ni Narrator; los anuncios de regiones vivas (ACC-04, ACC-13, ACC-16) son predicción por patrón, no medición.
- **No probé solo teclado**: no recorrí el orden de tabulación ni el envío con Enter (ACC-12 es lectura del código).
- **No corrí escaneos automáticos**: no ejecuté axe, Lighthouse, pa11y ni WAVE (tampoco instalé nada).
- **No probé zoom/reflow/espaciado**: 200 %, 400 %, 320 px, espaciado de texto, `forced-colors` y `prefers-reduced-motion` reales quedan pendientes (ACC-08, ACC-14).
- **No probé datos reales ni el servidor en ejecución**: solo leí `api.ts`, `server.ts` y `http-utils.ts` para la forma de los errores.
- **No revisé la vista «¿Por qué?»**: existe `GET /api/audit` (`server.ts` 44-50) pero la consola no tiene UI de auditoría; no hay criterios de accesibilidad que evaluar ahí todavía.
- **No revisé lo que queda fuera de la consola**: el diálogo nativo de Power Automate, Orchestrator, Gmail y Hacienda.
- **No afirmo conformidad WCAG**: sin ejecución y sin lector de pantalla, esto es una revisión de código, no una declaración de conformidad.
