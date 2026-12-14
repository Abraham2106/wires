# 03 · UI responsive de la consola (wires-console)

> **Corte.** HEAD `b36bf9b`; `apps/wires-console/public/index.html` con SHA-256
> `407d8c836f42d794b0706dc03bf4db13ad5fc5cc541f870a5f1d7a43c24a3f05` (sin cambios
> locales al leerlo). Otro proceso modificó `server.ts` y `http-utils.ts` mientras se
> escribía este informe, así que a esos archivos los cito por símbolo y no por línea.
> Todo el frontend (HTML, CSS y JS) vive en el `index.html`. Los números de línea
> corresponden a ese hash; si el archivo cambia, ubique cada hallazgo por selector o
> función.

## 1. Contexto

La consola es una página única sin framework ni build. `apps/wires-console/src/server.ts`
sirve `public/index.html` (`startServer()`) y expone la API en `127.0.0.1:8790`
(`const HOST` / `DEFAULT_PORT`). La pantalla es un patrón maestro-detalle: bandeja de
facturas a la izquierda y, a la derecha, el detalle con reglas deterministas, propuesta
del agente y decisión humana.

El servidor escucha solo en loopback (`const HOST = "127.0.0.1"`). Eso significa que probar en un
teléfono real exige correr la consola en el dispositivo o un proxy; aun así, 320 px es
el ancho de referencia de zoom 400 % (WCAG 1.4.10 Reflow), de ventanas angostas y de
split screen, así que el análisis aplica igual.

**Alcance:** 320 px, tablet (768 y 1024), escritorio; bandeja y detalle apilados;
contenido ancho que pueda romper (tablas, XML, hash, claves); objetivos táctiles.

**Método:** lectura estática del HTML/CSS/JS y aritmética de anchos. No hubo
renderizado en navegador (ver §5).

**Severidad:** Bloqueante (impide completar la tarea) · Alta (barrera probable) ·
Media (degradación o riesgo de error) · Baja (mejora) · Informativo (sin defecto hoy).

### 1.1 Aritmética de anchos (estática, no medida)

Con `box-sizing: border-box` (index.html:44) y los `clamp()` del layout
(index.html:95, 133) y del detalle (index.html:317):

| Ancho | Columnas | Bandeja | Detalle | Nota |
| --- | --- | --- | --- | --- |
| 320 px | 1 (≤900) | 288 px | 288 px (útil ≈250) | `meta-grid` y `prop-grid` caen a una columna |
| 768 px | 1 (≤900) | ≈707 px | ≈707 px (útil ≈658) | tablet retrato usa el layout de teléfono |
| 901 px | 2 (>900) | hasta 400 px | ≈409 px (útil ≈353) | el detalle queda más angosto que a 900 px |
| 1024 px | 2 | 400 px | 524 px (útil ≈466) | proporción razonable |
| 1440 px | 2 | 400 px | 940 px (útil ≈882) | tope `max-width: 1440px` |

La distribución de columnas es la que manda el algoritmo de grid para
`minmax(300px, 400px) minmax(0, 1fr)`; no fue medida en navegador.

## 2. Hallazgos con evidencia

| ID | Sev. | Hallazgo | Evidencia |
| --- | --- | --- | --- |
| UI-01 | Media | En ≤900 px la bandeja y el detalle se apilan, pero al elegir una factura no hay control para volver a la bandeja: el detalle queda debajo de toda la lista, que ya no tiene `max-height` ni sticky. | index.html:135-137, 147-157, 1241-1259, 1704-1750 |
| UI-02 | Media | Tras seleccionar en móvil, el foco de teclado se queda en el botón de la bandeja mientras la vista salta al detalle. `announce()` avisa, pero no mueve el foco. | index.html:1241-1259 (1255-1258), 1043-1046 |
| UI-03 | Baja | Objetivos táctiles secundarios por debajo de 44 px: «Copiar» del hash (34 px) y cerrar banner (30×30). Cumplen el mínimo AA de WCAG 2.2 (24×24), no la guía de 44/48. Los botones de decisión sí son de 44 px. | index.html:595, 614-623, 646-660, 1448-1458 |
| UI-04 | Baja | A 320 px la fila del hash compite con el botón «Copiar»: el hash de 64 hex se parte en varias líneas por `overflow-wrap: anywhere`. No desborda, pero se vuelve difícil de leer y comparar. | index.html:495-521, 1441-1460 |
| UI-05 | Baja | Etiquetas del servidor en chips y plazos con `white-space: nowrap`: un estado o acción largo (o desconocido) puede forzar scroll horizontal anidado dentro de `.inbox-body` (`overflow: auto`) a 320 px. | index.html:179-183, 246-252, 272-283, 290-301, 908-945 |
| UI-06 | Baja | `.detail` conserva `min-height: 540px` y el estado vacío `460px` en pantallas chicas: empuja contenido y deja una página larga sin información. | index.html:316, 319-334 |
| UI-07 | Baja | Estilos `:hover` sin guardia `(hover: hover)`: en pantalla táctil el hover se queda pegado tras el toque. El estado seleccionado lo tapa casi siempre, no así el resto de las filas. | index.html:235 |
| UI-08 | Informativo | No hay tablas HTML en la consola: la bandeja es una lista de botones y el detalle usa `dl` con `auto-fit/minmax`. El riesgo clásico de «tabla que se rompe» no aplica hoy. | Sin `<table>/<thead>/<tbody>/<tr>` en apps/wires-console; index.html:211-218, 389-394, 471-476 |
| UI-09 | Informativo | La base de reflujo es sólida: viewport, una columna a ≤900, sticky solo en escritorio, `flex-wrap` en filas, `overflow-wrap` en clave/hash/reglas/título, ellipsis en emisor, 16 px base, `prefers-reduced-motion` y `forced-colors`. | index.html:5, 45-54, 135-137, 155-157, 254-262, 343-349, 358-364, 380-394, 404, 467-473, 493, 520, 645, 671, 739-751 |
| UI-10 | Informativo | Un único quiebre (900 px): tablet retrato usa el layout de teléfono y, justo encima de 900, el detalle puede quedar más angosto (≈409 px) que a 900 (≈828 px) porque la bandeja reclama hasta 400 px. | index.html:126-137 |

### UI-01 · Maestro-detalle apilado sin retorno

A ≤900 px el grid pasa a una columna (index.html:135-137) y la bandeja deja de ser
sticky y sin límite de alto (index.html:155-157). Al tocar una factura,
`selectDocument()` hace `detail.scrollIntoView()` (index.html:1254-1258). El detalle
no tiene encabezado de navegación ni botón de retorno (`renderDetail()`,
index.html:1704-1750): para elegir otra factura hay que recorrer hacia arriba toda la
lista. Con 20 facturas en 320 px eso es un viaje largo, y en tablet retrato pasa lo
mismo. Es el hallazgo responsive que más afecta el uso real.

### UI-02 · Foco que no acompaña el salto

El mismo `selectDocument()` hace scroll suave (respetando reduced motion), pero el
foco sigue en el `button.doc-item` pulsado. Quien usa teclado o lector de pantalla
recibe el anuncio de `announce()` (index.html:1043-1046) y no puede continuar en el
detalle sin tabular por toda la bandeja. El título ya es enfocable
(`tabindex="-1"`, index.html:1316), así que el arreglo es barato.

### UI-03 · Objetivos táctiles

`.btn` tiene `min-height: 44px` (index.html:595), pero `.btn-ghost` (index.html:614-621)
y `.btn-small` (index.html:623) bajan a 34 px, y `.banner-close` mide 30×30
(index.html:646-660). El botón «Copiar» del hash usa las dos primeras clases
(index.html:1448-1458). Son los dos únicos interactivos por debajo de 44 px; ambos
pasan el mínimo AA 2.5.8 (24×24) y fallan la guía de plataforma (44 pt Apple / 48 dp
Material) y el criterio AAA 2.5.5.

### UI-04 · Fila del hash a 320 px

`.hash` declara `flex: 1 1 260px` y la fila permite wrap (index.html:495-521). En un
contenedor útil de ≈250 px el hash se encoge para convivir con «Copiar» y el valor de
64 hex se parte en varias líneas (tiene `overflow-wrap: anywhere`). No hay desborde,
pero la verificación visual del hash que se va a aprobar pierde legibilidad. En
escritorio el problema no existe.

### UI-08 · Tablas: hoy no hay, mañana sí

`grep` de `<table>`, `<thead>`, `<tbody>` y `<tr>` en `apps/wires-console` no devuelve
nada. Los datos tabulares se muestran como listas y `dl` que colapsan solos
(index.html:389-394, 471-476). Dos frentes futuros sí son de riesgo:

- `GET /api/audit` existe (`server.ts`, ruta `/api/audit`) pero la UI no lo renderiza. Una vista de auditoría en tabla, con hashes y payloads, es el caso típico que se rompe a 320 px.
- El XML del Mensaje Receptor tampoco se muestra hoy (la propuesta solo pinta cuenta, motivo, explicación y hash, index.html:1394-1461). Cuando se agregue como `<pre>`, sin contenedor con `overflow-x: auto`, será el elemento que rompa el reflujo.

## 3. Riesgos

| Riesgo | Impacto | Probabilidad | Mitigación propuesta |
| --- | --- | --- | --- |
| Elegir otra factura en móvil exige recorrer toda la bandeja | Alto: demora o selección equivocada en la tarea principal | Media | Modo dos vistas con «Volver a la bandeja» (UI-01) |
| Foco desubicado tras seleccionar | Medio: personas con teclado/lector no encuentran el detalle | Alta | Enfocar `#detail-title` al saltar (UI-02) |
| Tocar «Copiar» o cerrar banner por error | Medio: se pierde el mensaje o se copia mal | Baja | Subir a 44×44 (UI-03) |
| Hash partido e ilegible a 320 px | Medio: se aprueba sin verificar bien | Media | Apilar hash y botón a ≤520 px (UI-04) |
| Estado largo del servidor fuerza scroll horizontal anidado | Bajo: lectura incómoda | Baja | `max-width: 100%` + wrap o ellipsis con `title` (UI-05) |
| Vista de auditoría o XML agregada sin contenedor | Alto: se rompe el reflujo justo en la vista de evidencia | Media cuando se agregue | Tabla en tarjetas o `overflow-x: auto` con región enfocable; `<pre tabindex="0">` (UI-08) |
| Sin pruebas de frontend, las regresiones responsive pasan inadvertidas | Medio | Alta | Prueba automatizada de `scrollWidth` a 320/768/1024 y axe en CI |

## 4. Propuestas

### P0 · Navegación móvil y foco (UI-01, UI-02)

1. A ≤900 px, tratar la consola como dos vistas: al seleccionar, ocultar la bandeja (`hidden`) y mostrar solo el detalle con un botón «← Volver a la bandeja»; al volver, restaurar la lista y enfocar el `.doc-item` seleccionado. Es el patrón nativo de maestro-detalle y arregla también el orden de tabulación.
2. Alternativa mínima si no se quiere ocultar la bandeja: dejar la lista colapsada a un resumen («N facturas · ver lista») y un enlace de retorno arriba del detalle.
3. En `selectDocument()`, después del scroll, enfocar el título del detalle (ya tiene `tabindex="-1"`):

```js
const title = $("#detail-title");
if (title) title.focus({ preventScroll: true });
```

4. Opcional: guardar la selección en `location.hash` para que el gesto «atrás» del navegador también vuelva a la bandeja.

### P1 · Ajustes CSS acotados (UI-03, UI-04, UI-05, UI-06, UI-07)

```css
@media (max-width: 900px) {
  .inbox { overflow: visible; }     /* ya no hay max-height que justifique hidden */
  .detail { min-height: auto; }
  .detail-empty { min-height: 240px; }
}
@media (max-width: 520px) {
  .hash-row { flex-direction: column; align-items: stretch; }
  .hash { flex-basis: auto; }
}
.btn-ghost, .btn-small { min-height: 44px; }
.banner-close { width: 44px; height: 44px; }
.chip, .plazo { max-width: 100%; white-space: normal; overflow-wrap: anywhere; }
@media (hover: hover) {
  .doc-item:hover { background: #ffffff; border-color: var(--line-strong); }
}
```

Trade-off en chips: permitir wrap conserva el texto completo pero puede hacer crecer la fila; la alternativa es `overflow: hidden; text-overflow: ellipsis` con `title`. Para etiquetas de estado vale el wrap; para el plazo, que es corto, no hace falta.

### P2 · Contenido ancho futuro (UI-08)

- Tabla de auditoría: a ≤600 px, tarjeta por evento (`tipo`, fecha, actor, hash corto con botón de copiar) en vez de tabla; si se mantiene la tabla, envolverla en un `div` con `overflow-x: auto; tabindex="0"; role="region"; aria-label="Eventos de auditoría"` y encabezados fijos.
- XML del Mensaje Receptor: `<pre class="xml" tabindex="0">` con `max-width: 100%; overflow-x: auto` y una etiqueta accesible; nunca un `<pre>` sin contenedor.
- Clave de 50 dígitos y hash: mantener `overflow-wrap: anywhere` y sumar un botón de copiar con nombre accesible.

### Criterios de aceptación

- [ ] `document.documentElement.scrollWidth === document.documentElement.clientWidth` a 320, 768, 901 y 1024 px, con datos sembrados y cadenas patológicas (emisor largo, estado desconocido, total enorme).
- [ ] A 320 px, seleccionar una factura deja visible un control de retorno y el foco dentro del detalle.
- [ ] Todo interactivo mide ≥44×44 px, o la excepción está documentada.
- [ ] El hash completo se lee sin scroll horizontal a 320 px.
- [ ] Sin violaciones nuevas de axe/Lighthouse; probado a 200 % de zoom y con espaciado de texto 1.4.12.

## 5. Qué no verifiqué

- **No rendericé en navegador.** No hay Playwright, Puppeteer ni jsdom en `node_modules` (verificado) y esta sesión no tiene herramienta de navegador. Todo es lectura estática y aritmética: no medí `scrollWidth`, no tomé capturas.
- No corrí Lighthouse, axe ni medí contraste.
- No probé en dispositivos reales, ni en Safari iOS o Firefox; no probé gestos táctiles ni el hover pegado fuera de lo que predice el CSS.
- No probé zoom 200/400 %, espaciado de texto ni modo de alto contraste real.
- No levanté el servidor ni usé datos reales: no probé la consola con muchas facturas, cadenas extremas ni el flujo de aprobación/edición de punta a punta en la UI.
- No revisé corrección de la API, seguridad ni accesibilidad no-responsive; eso está en `reports/wave-02/03-review-apps.md` y `reports/wave-01/12-accessibility-testing.md`.
- El diálogo de Power Automate queda fuera de la consola y fuera de este informe.
- El archivo puede cambiar después de este corte; los números de línea dejarían de valer (el hash de arriba identifica la versión revisada).
