# 08 · UI: contraste y color de la consola

- **Repo:** `C:\Users\solan\Documents\Personal\Hacks\wires`
- **Fecha:** 14 dic 2026
- **Tarea:** revisión de solo lectura. El único archivo escrito es este informe; no se modificó código, no se instalaron dependencias y no se tocó git.
- **Alcance:** `apps/wires-console/public/index.html` (2000 líneas al corte: CSS inline en 9-752, JS en 804-1997), más `src/api.ts` (DTO que alimenta los badges), `src/seed.ts`, `src/cli.ts` y `src/demo.ts` para descartar otras superficies de color. Contrastado con `reports/wave-01/12-accessibility-testing.md` (auditoría de diseño previa a la UI) y `reports/wave-02/03-review-apps.md` (revisión de apps).
- **Método:** lectura estática completa del HTML; cálculo de ratios WCAG 2.x (luminancia relativa, umbral 4.5:1 para texto y 3:1 para componentes/estado, composición alfa para `rgba`) con un script ejecutado desde `C:\Users\solan\AppData\Local\Temp\opencode\`, fuera del repo. Los ratios son aritmética sobre los valores CSS, no medición de píxeles renderizados.

> **Corte y estabilidad de las citas.** El árbol puede estar siendo modificado por otro proceso (ya pasó en la ola 02). Los números de línea corresponden a este snapshot; por eso cada hallazgo cita también el selector, la clase o la función, que sobreviven a los corrimientos.

## Resumen priorizado

| ID | Hallazgo | Prioridad |
| --- | --- | --- |
| CC-01 | El borde del botón «Rechazar» da 2.36:1 sobre blanco (mínimo 3:1 para el límite del componente) | Media |
| CC-02 | El límite visual de cada factura de la bandeja da 1.50:1 (borde) y 1.05:1 (fondo contra la tarjeta) | Baja–Media |
| CC-03 | No hay modo oscuro: `color-scheme: light` fijo y ningún bloque `prefers-color-scheme` | Media |
| CC-04 | Verde y rojo tienen la misma luminancia (1.11:1 texto, 1.03:1 fondos): el color no distingue nada por sí solo | Baja (hoy mitigado con texto) |
| CC-05 | La copia usa el color como metáfora de estado: «N reglas en rojo», «X de Y en verde» | Baja |
| CC-06 | `estadoChip` pinta `ERROR` como neutro (gris) y `EJECUTADO` también; faltan etiquetas para esos estados | Baja |
| CC-07 | La cobertura de `forced-colors` es parcial: se pierden tintes y bordes de estado (el texto queda) | Baja |
| CC-08 | No hay ninguna prueba de UI ni de contraste: el HTML no tiene tests y los ratios no se verificarán en CI | Media |
| CC-09 | Texto muy pequeño: 0.72rem (11.52 px) en etiquetas y 0.74rem (11.84 px) en chips | Baja |
| CC-10 | 20 literales hex y 7 `rgba` fuera de los tokens, con 17 matices de verde/rojo: duplicación que complica un tema oscuro | Baja |

No hay ningún hallazgo de contraste de **texto** por debajo de AA. El detalle está abajo.

## Contexto

La única superficie de color de la consola es `apps/wires-console/public/index.html`: un HTML único con CSS y JS inline, servido tal cual por `server.ts` (ruta `/`). No hay archivos `.css` en el repo, ni framework de UI, ni colores ANSI en la CLI (`cli.ts` imprime JSON y texto plano; grep sin coincidencias de `\x1b`, `chalk`, `kleur` o `picocolors`). Todo lo que se ve en la consola pasa por ese archivo.

Los tokens viven en `:root` (`index.html:11-42`): 24 colores con nombre (`--bg`, `--surface`, `--ink`, `--muted`, `--ok`, `--bad`, `--warn`, `--info`, `--focus`, etc.) más sombra, radios y fuentes. Fuera de `:root` hay **20 hex únicos y 7 `rgba` únicos** repetidos en las reglas (por ejemplo `#ffffff` 9 veces, `#7f1616` 3 veces). La página declara `color-scheme: light` (línea 12) y no tiene tema oscuro.

El estado de la UI al corte: bandeja de facturas con chips de estado, badges de plazo, lista de reglas R1-R8, propuesta del agente y formulario de decisión. Los badges se arman en JS: `estadoChip` (928-936), `actionChip` (938-945), `plazoBadge` (979-987), `docButton` (1136-1179), `rulesSection` (1349-1392) y `messageBanner` (1276-1303).

Este informe actualiza tres puntos de la ola 01, que se escribió cuando la consola no existía: **A11Y-02** (reglas solo por color) quedó resuelto en la implementación con texto y glifo; **A11Y-09** (no había contraste que medir) ahora tiene medición; **A11Y-14** (movimiento/alto contraste) tiene `prefers-reduced-motion` completo y `forced-colors` parcial, pero sigue sin modo oscuro.

## Hallazgos

### 1. Contraste de texto: todos los pares miden AA

Ningún texto de la consola baja de 4.5:1. El texto más chico es de 0.72rem (11.52 px), así que no aplica la excepción de «texto grande» salvo en títulos y el monto total (1.3rem, 20.8 px, peso 750), que igual pasa con 15.92:1.

| Texto | Fondo | Ratio | Mínimo | Resultado |
| --- | --- | --- | --- | --- |
| `--ink` #1b241f | `--surface` #ffffff | **15.92:1** | 4.5 | Pasa |
| `--ink` | `--bg` #f2f0e9 | 13.96:1 | 4.5 | Pasa |
| `--muted` #56615a | `--surface` #ffffff | 6.46:1 | 4.5 | Pasa |
| `--muted` | `--bg` | 5.66:1 | 4.5 | Pasa |
| `--muted` | `--surface-2` #faf9f5 | 6.13:1 | 4.5 | Pasa |
| `--muted` | item seleccionado #e7f1eb | **5.59:1** | 4.5 | Pasa (el más fino) |
| `--ok` #0d6538 | `--ok-bg` #e6f4ec (chip/regla) | 6.31:1 | 4.5 | Pasa |
| `--bad` #9e1c1c | `--bad-bg` #fbeaea (chip/regla) | 6.85:1 | 4.5 | Pasa |
| `--warn` #7a4400 | `--warn-bg` #fff2d9 | 7.14:1 | 4.5 | Pasa |
| #3c4640 | chip neutro #eef0ed | 8.55:1 | 4.5 | Pasa |
| #ffffff | header #0c4a32 | 10.29:1 | 4.5 | Pasa |
| rgba(255,255,255,.86) compuesto #dde6e2 | header | 8.08:1 | 4.5 | Pasa |
| #ffffff | `--brand` #0c5b3c (btn-primary) | 8.15:1 | 4.5 | Pasa |
| `--bad` | #ffffff (btn-danger, texto) | 7.96:1 | 4.5 | Pasa |
| #16324f | `--info-bg` #e9f1fa (nota del agente) | 11.49:1 | 4.5 | Pasa |
| #0a4f2b | `--ok-bg` (banner éxito) | 8.55:1 | 4.5 | Pasa |
| #7f1616 | `--bad-bg` (banner error) | 8.90:1 | 4.5 | Pasa |
| #173a5e | `--info-bg` (banner info) | 10.22:1 | 4.5 | Pasa |
| #6d2a2a | `--bad-bg` (texto de estado de error) | 8.96:1 | 4.5 | Pasa |

Evidencia: tokens en `index.html:11-42`; usos en `.chip` (272-288), `.rule-*` (442-468), `.banner-*` (632-643), `.state-error` (688-695), `.btn*` (590-629).

### 2. Contraste no textual: el borde del botón de rechazo no llega a 3:1 (CC-01)

| Indicador | Par | Ratio | Mínimo | Resultado |
| --- | --- | --- | --- | --- |
| Anillo de foco | `--focus` #0b57d0 / blanco | 6.39:1 | 3 | Pasa |
| Anillo de foco | `--focus` / `--bg` | 5.60:1 | 3 | Pasa |
| Anillo de foco | `--focus` / seleccionado #e7f1eb | 5.53:1 | 3 | Pasa |
| Anillo de foco en header | `--focus-on-dark` #ffd166 / #0c4a32 | 7.14:1 | 3 | Pasa |
| Borde de input | `--line-strong` #8a8375 / blanco | 3.76:1 | 3 | Pasa |
| Borde de botón normal | `--line-strong` / blanco | 3.76:1 | 3 | Pasa |
| Borde de `btn-danger` | **#cf9c9c / blanco** | **2.36:1** | 3 | **No pasa** |
| Borde de tarjeta | `--line` #d7d3c7 / blanco | 1.50:1 | 3 | No pasa (decorativo) |
| Borde de `doc-item` | `--line` / inbox blanco | 1.50:1 | 3 | No pasa |
| Fondo de `doc-item` | `--surface-2` / blanco | 1.05:1 | 3 | No pasa |
| Borde de chip | `--ok-line` #b7dcc6 / `--ok-bg` | 1.32:1 | 3 | No exigible* |
| Borde de chip | `--bad-line` #e8bdbd / `--bad-bg` | 1.45:1 | 3 | No exigible* |
| Borde izquierdo urgente | #c47a00 / #fffaf0 | 3.29:1 | 3 | Pasa |
| Borde izquierdo crítico | `--bad` / #fff6f5 | 7.49:1 | 3 | Pasa |
| Borde de botón sobre header | rgba(255,255,255,.5) compuesto #86a599 / #0c4a32 | 3.85:1 | 3 | Pasa |

\* El borde del chip no es la única información: el chip siempre lleva texto. Si en el futuro se quita el texto, el borde y el tinte (≈1.1:1 contra blanco) no alcanzan.

**CC-01 · `btn-danger` (Media).** `index.html:612`: `.btn-danger { background: #ffffff; border-color: #cf9c9c; color: var(--bad); }`. El botón está sobre `--surface` blanco y tiene fondo blanco: el borde es el único límite visible del control, y mide 2.36:1. El texto «Rechazar» (7.96:1) sí se lee; lo que no se distingue es la forma del botón. WCAG 1.4.11 pide 3:1 para la información visual necesaria para identificar un componente. En hover el borde pasa a `--bad` (7.96:1), así que el problema es solo el estado de reposo. Propuesta concreta: `border-color: var(--bad)` (o `#a94442`, ~5:1) manteniendo el fondo blanco.

**CC-02 · Límite de la factura en la bandeja (Baja–Media).** `.doc-item` (`index.html:219-234`) es un `button` con `background: var(--surface-2)` y `border: 1px solid var(--line)`: contra el fondo blanco de la tarjeta contenedora, el fondo da 1.05:1 y el borde 1.50:1. El contenido (emisor, monto, chips) identifica el ítem, y el foco de teclado lo hace navegable, pero el área clickeable no se percibe como control en reposo. En hover el borde sube a `--line-strong` (3.76:1) y el fondo se vuelve blanco. Propuesta: borde `--line-strong` en reposo, o un acento izquierdo permanente de 4 px con un color ≥3:1.

**Bordes de tarjeta (Informativo).** `.inbox` y `.detail` usan `--line` sobre blanco: 1.50:1. Es agrupación visual, no un componente interactivo; no lo cuento como incumplimiento, pero es parte del mismo patrón de bordes muy claros.

### 3. Verde/rojo: el color no distingue; el texto y el glifo sí (CC-04)

Medido en luminancia: `--ok` #0d6538 tiene L = 0.0968 y `--bad` #9e1c1c L = 0.0818 → **1.11:1** entre los dos textos. Los fondos `--ok-bg` #e6f4ec y `--bad-bg` #fbeaea dan **1.03:1**. Es decir: en escala de grises (o con deuteranopia/protanopia, que colapsan justamente ese eje) verde y rojo son casi el mismo color. El color no es un canal redundante útil.

Hoy eso no rompe WCAG 1.4.1 porque cada estado lleva texto además del color:

| Estado | Color | Texto/forma que lo respalda | Evidencia |
| --- | --- | --- | --- |
| Regla R1-R8 | borde izquierdo ok/bad + color de `.rule-state` | «Cumple» / «No cumple» + glifo ✓ / ✕ (`aria-hidden`) | `index.html:1371-1384` |
| Chip de estado del documento | `chip-ok/-bad/-warn/-neutral/-muted` | «Aprobada», «Rechazada», «Excepción», «Duplicado», «Archivado»… | `estadoChip`, 928-936 |
| Acción de la propuesta | ok / warn / bad | «Aceptar», «Aceptar parcial», «Rechazar» | `actionChip`, 938-945 |
| Plazo | neutro / warn / bad | «Vence hoy», «Vencida», «1 día hábil», «2 días hábiles» | `plazoBadge`, 979-987 |
| Urgencia en bandeja | borde izquierdo + fondo tenue | Grupo «Por vencer · 2 días hábiles o menos» + badge de plazo | 1221-1229, 236-244 |
| Banner de resultado | ok / bad / info | «Propuesta aprobada…», «Propuesta rechazada…» + ✓/✕/i | `messageBanner`, 1276-1303 |

Veredicto: **1.4.1 se cumple hoy**, pero por el texto, no por el color. Cualquier badge nuevo que se distinga solo por matiz sería una regresión inmediata. Recomiendo que la regla quede escrita: ningún estado sin palabra.

**CC-05 · La copia también depende del color (Baja).** El chip de la bandeja dice «N reglas en rojo» (`index.html:1171`) y el resumen de reglas dice «X de Y en verde» (1359). Son metáforas entendibles, pero atan el estado al color. Propuesta: «N reglas no cumplidas» y «X de Y cumplen».

### 4. Badges de estado (CC-06)

`estadoChip` mapea por subcadena en minúsculas y siempre agrega una etiqueta de texto:

| `DocumentEstado` | Clase | Texto mostrado | Par texto/fondo | Ratio |
| --- | --- | --- | --- | --- |
| RECIBIDO | `chip-neutral` | Recibido | #3c4640 / #eef0ed | 8.55:1 |
| EN_REVISION | `chip-warn` | En revisión | #7a4400 / #fff2d9 | 7.14:1 |
| EXCEPCION | `chip-warn` | Excepción | #7a4400 / #fff2d9 | 7.14:1 |
| DUPLICADO | `chip-muted` | Duplicado | #56615a / blanco | 6.46:1 |
| ARCHIVADO | `chip-muted` | Archivado | #56615a / blanco | 6.46:1 |
| APROBADO | `chip-ok` | Aprobado | #0d6538 / #e6f4ec | 6.31:1 |
| EJECUTADO | `chip-neutral` | «EJECUTADO» (sin etiqueta) | #3c4640 / #eef0ed | 8.55:1 |
| ERROR | `chip-neutral` | «ERROR» (sin etiqueta) | #3c4640 / #eef0ed | 8.55:1 |

**CC-06 (Baja):** `ERROR` y `EJECUTADO` caen en neutro; `ERROR` debería ser `chip-bad` (es el estado más serio de la bandeja) y `EJECUTADO` probablemente `chip-ok` o `chip-muted`. Además `estadoLabel` (908-926) no tiene entradas para esos dos valores, así que se muestran en mayúsculas crudas mientras el resto está en español capitalizado. No es un problema de contraste; es semántica del color.

### 5. Modo oscuro (CC-03)

**No existe.** `color-scheme: light` está fijo (`index.html:12`), no hay `@media (prefers-color-scheme: dark)` ni un bloque de tokens oscuros, y no hay `theme-color`. Con el sistema operativo en oscuro, la consola sigue clara y los controles nativos (`select`, scrollbars) también, porque `color-scheme: light` se los impone. No es un incumplimiento WCAG (la página clara es legible), pero sí es una brecha frente al tema pedido y frente a la fatiga visual en uso nocturno.

Un simple intercambio de tokens **no funciona**, porque hay componentes con colores fijos:

- `.btn-primary` usa `color: #ffffff` sobre `background: var(--brand)` (609). Si `--brand` se aclara para un tema oscuro, el blanco queda a **1.69:1** sobre `#8fd6ae`.
- `--focus` #0b57d0 sobre una superficie oscura como #171a18 da **2.75:1** (y 2.97:1 sobre #0f1110): el anillo de foco actual no sirve en oscuro.
- El header (#0c4a32, #083a27), los fondos de urgencia (#fffaf0, #fff6f5), los textos de banners (#0a4f2b, #7f1616, #173a5e), `#cf9c9c` y los `rgba(255,255,255,…)` están fuera de los tokens.

Paleta oscura **propuesta** (no implementada), con ratios medidos:

| Par | Colores | Ratio |
| --- | --- | --- |
| ink / bg | #e7ebe8 / #0f1110 | 15.75:1 |
| ink / surface | #e7ebe8 / #171a18 | 14.57:1 |
| muted / surface | #a3ada6 / #171a18 | 7.59:1 |
| muted / bg | #a3ada6 / #0f1110 | 8.20:1 |
| ok / ok-bg | #86d6a4 / #14261b | 9.20:1 |
| bad / bad-bg | #ffa3a3 / #2d1616 | 8.90:1 |
| warn / warn-bg | #f0c06a / #2b2110 | 9.38:1 |
| info / info-bg | #9dc4ee / #142130 | 8.96:1 |
| blanco / header oscuro | #ffffff / #0b2e21 | 14.72:1 |
| texto oscuro / btn-primary | #08130d / #8fd6ae | 11.18:1 |
| brand-ghost / brand-tint | #8fd6ae / #1b2f24 | 8.38:1 |
| foco / surface | #ffd166 / #171a18 | 12.16:1 |
| borde de input / surface | #79837b / #171a18 | 4.46:1 |

**CC-10 · Fragmentación de colores (Baja).** Entre tokens y literales hay 9 verdes y 8 rojos distintos (por ejemplo tres rojos de texto: `--bad` #9e1c1c, #7f1616, #6d2a2a; y tres bordes rojos: `--bad-line` #e8bdbd, #cf9c9c, `--bad`). Un tema oscuro mantenible pide una capa semántica (`--ok-text`, `--bad-text`, `--ok-surface`, `--bad-surface`) antes de duplicar todo en oscuro.

### 6. Alto contraste / `forced-colors` (CC-07)

El bloque existe (`index.html:748-751`) pero cubre solo dos cosas:

```css
@media (forced-colors: active) {
  .doc-item.is-selected { outline: 2px solid Highlight; }
  .chip, .plazo { border: 1px solid; }
}
```

En modo de alto contraste el navegador reemplaza los fondos y bordes por colores del sistema: se pierden los tintes de `chip-*`, los fondos de `is-urgent`/`is-critical`, los bordes izquierdos de `.rule-ok/.rule-bad` y el fondo de `[aria-invalid]`. El estado sigue siendo comprensible porque el texto («Cumple», «No cumple», «Vence hoy», «Aprobada», el mensaje de error inline) está presente; lo que se pierde es el refuerzo visual y la jerarquía de urgencia. Propuesta: probar en Windows HCM cada pantalla y agregar, si hace falta, `forced-color-adjust: none` solo en los indicadores que deban conservar el color (con cuidado: eso puede empeorar la legibilidad si el usuario eligió sus colores), o mejor, indicadores de forma (borde punteado, glifo distinto, `⚑`) para urgencia y error.

### 7. Tamaño de texto (CC-09)

No hay mínimo de tamaño en WCAG (salvo zoom/reflow), pero el texto más chico es 0.72rem = 11.52 px (`group-title`, `eyebrow`, `meta-item dt`, `hash-label`, `label-inline`) y los chips 0.74rem = 11.84 px. Con contraste sobrado (≥6.31:1 en los chips) es legible, pero para baja visión es un tamaño frágil. Propuesta: subir etiquetas a 0.8rem (12.8 px) como mínimo.

### 8. Pruebas (CC-08)

`apps/wires-console/tests/api.test.ts` cubre solo la API (5 casos). No hay ninguna prueba del HTML, del CSS ni de los ratios; la ola 02 ya lo marcó (H14). Un cambio de token puede bajar un par de 4.5:1 a 3:1 sin que nada falle. Propuesta: un test barato que parsee los tokens de `index.html` y los pares declarados en una tabla, y aplique la fórmula de contraste (sin dependencias nuevas); `axe-core` recién cuando exista un test de navegador.

## Riesgos

| Riesgo | Impacto | Probabilidad | Mitigación |
| --- | --- | --- | --- |
| Un badge nuevo se distingue solo por color | Alto: decisión fiscal equivocada con daltonismo | Media | Regla «ningún estado sin palabra» + revisión en escala de grises |
| Implementar modo oscuro cambiando solo `:root` | Alto: texto blanco sobre verde claro (1.69:1) y foco invisible (2.75:1) | Alta si se hace rápido | Overrides por componente + tabla de pares medida |
| Regresión de contraste sin pruebas | Medio | Alta | Test de tokens/pares en CI |
| Borde de `btn-danger` y de `doc-item` demasiado tenues | Medio: controles difíciles de percibir para baja visión | Media | Subir bordes a ≥3:1 |
| `forced-colors` pierde urgencia y estado de reglas | Medio | Media | Forma + texto redundantes; probar en HCM |
| Fragmentación de verdes/rojos al sumar temas | Medio: mantenimiento y errores de combinación | Media | Capa semántica de tokens |

## Propuestas

**P0 (bajo costo, ahora):**

1. `.btn-danger { border-color: var(--bad); }` → 7.96:1. Verificar hover (ya pasa).
2. `.doc-item { border-color: var(--line-strong); }` en reposo → 3.76:1, o agregar un acento izquierdo permanente ≥3:1.
3. Dejar escrita la regla de que todo chip/badge lleva texto; el color es refuerzo. Mantener los glifos ✓/✕ distintos.
4. Cambiar la copia «N reglas en rojo» → «N reglas no cumplidas» y «X de Y en verde» → «X de Y cumplen».

**P1 (siguiente iteración):**

5. Modo oscuro con `@media (prefers-color-scheme: dark)` + `color-scheme: light dark`, overrides por componente (btn-primary, header, doc-item, banners) y los pares de la tabla de arriba; `--focus: #ffd166` en oscuro.
6. Pasar `ERROR` a `chip-bad`, `EJECUTADO` a `chip-muted` (o `chip-ok`) y agregar sus etiquetas a `estadoLabel`.
7. Ronda de `forced-colors`: urgencia con forma (borde punteado/glifo), no solo tinte; estado de reglas ya tiene texto.
8. Capa semántica de tokens (`--ok-text`, `--bad-text`, `--ok-surface`, `--bad-surface`, `--focus-ring`) y reemplazar literales duplicados.

**P2 (calidad):**

9. Test de contraste por tokens en vitest (parsear `index.html`, comparar pares declarados contra 4.5/3).
10. Subir el texto mínimo a 0.8rem.
11. `axe-core`/Lighthouse cuando exista un test de navegador; hoy no hay página montada en tests.

## Lo que ya está bien

- **Todo el texto mide AA:** el par más fino es 5.59:1 (`--muted` sobre el ítem seleccionado); los chips de estado van de 6.31:1 a 8.55:1.
- **Foco visible y medido:** `outline: 3px` con `outline-offset: 2px` (57-60) y 5.53:1-7.14:1 sobre todos los fondos donde aparece; hay color propio para el header (`--focus-on-dark`, 7.14:1).
- **Nada depende solo del color:** reglas con «Cumple/No cumple» + ✓/✕, plazos con texto, chips con etiqueta, banners con texto, error de campo con `aria-invalid` + mensaje inline.
- **Verde y rojo no son el único canal:** aunque su luminancia sea casi idéntica (1.11:1), el texto y la forma cargan el significado.
- **Los bordes de input y de botón normal pasan 3:1** (`--line-strong`, 3.76:1); el borde del botón sobre el header también (3.85:1).
- **Hay bloque de `forced-colors`** (parcial, pero existe) y **`prefers-reduced-motion` completo** (739-746).
- **`lang="es-CR"`**, `<meta viewport>`, enlace «Saltar al contenido», `textContent` en todo el DOM (sin `innerHTML`).

## Qué no verifiqué

- **No rendericé la página en un navegador.** Los ratios salen de los valores CSS, no de píxeles: no contemplan antialiasing, subpíxeles, calibración de pantalla ni el color real del monitor.
- **No corrí axe, Lighthouse, pa11y ni WAVE.** No hay navegador automatizado en esta tarea y no instalé nada.
- **No probé modo oscuro ni `forced-colors` en vivo:** no existen implementados; la sección de alto contraste es lectura del CSS, no una captura en Windows HCM.
- **No simulé daltonismo con una herramienta** (solo comparé luminancias WCAG): no afirmo cómo se ve exactamente con deuteranopia, solo que el eje de luminancia no distingue verde de rojo.
- **No probé lector de pantalla, teclado, foco, zoom ni reflow:** el tema de este informe es color/contraste; la ola 01 dejó el checklist de accesibilidad general.
- **No ejecuté las pruebas del repo.** La tarea era de solo lectura.
- **No revisé impresión** (no hay `@media print`) ni el color del PDF que se genere.
- **No toqué git ni instalé dependencias.**
