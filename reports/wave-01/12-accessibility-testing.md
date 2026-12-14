# 12 · Accesibilidad de la consola de aprobación

- **Repo:** `C:\Users\solan\Documents\Personal\Hacks\wires`
- **Fecha:** 13 dic 2026
- **Tipo de tarea:** revisión de solo lectura; el único archivo escrito es este informe.
- **Veredicto corto:** la consola **todavía no existe**, así que no hay nada que auditar en ejecución. Lo que sí se puede auditar es el diseño previsto, y ahí ya hay decisiones que, si se implementan literalmente, producen barreras (estado de reglas solo por color, invalidación silenciosa de la aprobación, XML crudo, urgencia comunicada por posición).

## 1. Contexto

`wires` es el bot agéntico de facturas electrónicas de Costa Rica. La consola de aprobación está prevista como `apps/wires-console` (scripts `dev:console`, `wires` y `demo` en `package.json`), pero **el directorio `apps/` no existe en el repo**: `pnpm-workspace.yaml` declara `apps/*`, y no hay ningún `apps/*`. Tampoco hay dependencias de frontend (React, Vite, HTML, JSX) ni reglas de accesibilidad en el lint o en las pruebas.

Lo que sí existe y condiciona la consola:

- `packages/approval-gate/src/gate.ts`: la compuerta. `decide()` exige actor y justificación (mínimo 3 caracteres, máximo 2000 según el esquema); `editProposal()` invalida las aprobaciones anteriores y crea una propuesta con **nuevo `id` UUID, nueva versión y nuevo hash**; `check()` devuelve códigos `NO_APPROVAL`, `REJECTED`, `INVALIDATED`, `HASH_MISMATCH`.
- `packages/core/src/schemas/approval.ts` y `proposal.ts`: los límites de los campos que la interfaz debe reflejar (`motivo` 3–2000, `explicacionAgente` hasta 4000, `cuentaContable` hasta 64, hash SHA-256 de 64 hex).
- `packages/wires-core/migrations/001_init.sql`: documentos con `deadline_at` y `estado`; resultados R1–R8; propuestas; aprobaciones; ejecuciones (`PENDIENTE`, `EN_CURSO`, `OK`, `ERROR`, `CANCELADO`); auditoría encadenada, con la vista "¿Por qué?" anotada en el comentario de la línea 261.
- `docs/wires/proceso.md`, `runbook.md` y el spec: la consola muestra la bandeja ordenada por plazo, el detalle, la explicación del agente, las reglas en verde o rojo, el XML del Mensaje Receptor, los botones Aprobar/Editar/Rechazar, la vista "¿Por qué?" y el vigilante que "sube arriba" los documentos a 2 días hábiles o menos.
- Estado de git: la rama `main` no tiene commits; todo el árbol está sin seguimiento. Esto no es un defecto de accesibilidad, pero significa que no hay una versión de referencia a la que atribuir cambios.

**Consecuencia:** los hallazgos son de diseño y de ausencia, no defectos medidos. Cualquier número de contraste, orden de tabulación o comportamiento del lector de pantalla queda pendiente hasta que exista la UI.

## 2. Mapa de pantallas previsto

Derivado del spec y de los documentos (no de código de UI, que no existe):

1. **Bandeja:** lista de documentos pendientes ordenada por plazo, con excepciones, plazo a 2 días o menos arriba y aviso.
2. **Detalle de factura:** datos del comprobante, resultados R1–R8, explicación del agente.
3. **Propuesta:** acción (ACCEPT/PARTIAL/REJECT), cuenta contable, motivo, XML del Mensaje Receptor, fila del libro, hash, versión, modelo usado.
4. **Decisión:** Aprobar, Editar, Rechazar; justificación obligatoria; confirmación.
5. **"¿Por qué?":** cadena de auditoría de esa factura, del correo a la fila.
6. **Ejecución:** estado del paso `hacienda` y `pad`, pendiente o relanzable.

## 3. Hallazgos

Severidad: **Bloqueante** (impide completar la tarea), **Alta** (probable barrera para personas con discapacidad), **Media** (degradación o riesgo de error), **Baja** (mejora), **Informativo** (sin UI que probar).

| ID | Sev. | Hallazgo | Evidencia |
| --- | --- | --- | --- |
| A11Y-01 | Informativo | No hay código de consola que auditar; no existe `apps/wires-console`. | `package.json` líneas 21–25 apuntan a `apps/wires-console/src/*`; no hay `apps/`. |
| A11Y-02 | Alta | El diseño dice "reglas en verde o rojo": el estado se comunicaría solo por color. | Spec, flujo 3; guion de demo, paso 3. |
| A11Y-03 | Alta | Editar invalida la aprobación, pero no hay diseño de cómo se entera la persona ni dónde queda el foco. | `gate.ts` `editProposal()` (líneas 77–122) e `invalidateApprovals()` (store, 43–53). |
| A11Y-04 | Alta | Los códigos del veredicto (`NO_APPROVAL`, `REJECTED`, `INVALIDATED`, `HASH_MISMATCH`) no tienen interfaz ni mensajes definidos; un error genérico no dice qué hacer. | `approval.ts` líneas 27–41; `gate.ts` `check()` 160–196. |
| A11Y-05 | Alta | La justificación es obligatoria para aprobar y para rechazar, y los errores del servidor (`ERR_GATE_ACTOR_REQUIRED`, `ERR_GATE_JUSTIFICATION_REQUIRED`) no tienen asociación a campo. | `gate.ts` líneas 124–154. |
| A11Y-06 | Alta | La urgencia del plazo se comunica por posición ("sube arriba") y aviso; sin texto equivalente, una persona que no ve la lista no distingue el plazo crítico. | `proceso.md` línea 52; `runbook.md` líneas 19 y 55. |
| A11Y-07 | Media | El XML del Mensaje Receptor y el hash de 64 hex son contenido denso; sin etiqueta accesible, sin copia usable y sin región desplazable con teclado. | `proposal.ts` campos `mensajeReceptorXml` y `contentHash`. |
| A11Y-08 | Media | No hay copy ni diseño para estados vacío, carga, error de red (429 de Hacienda), Power Automate cerrado o aprobación inexistente. | Spec, tabla de excepciones; `runbook.md` 70–78. |
| A11Y-09 | Media | No hay tokens de color ni jerarquía visual, así que no hay contraste que medir; el verde/rojo de estado es justamente el par con más riesgo. | No hay CSS ni dependencias de UI en el repo. |
| A11Y-10 | Media | No hay criterios de accesibilidad en ADRs, README ni pruebas; sin criterio de aceptación, esto no se revisa. | `docs/wires/adr/` 0001–0007; no mencionan accesibilidad. |
| A11Y-11 | Media | Confirmaciones de acciones irreversibles (aprobar/rechazar) sin diseño de diálogo: foco, Escape, devolución del foco. | Flujo 3 del spec; `runbook.md` 98–105. |
| A11Y-12 | Media | Tablas densas y XML a 320 px de ancho o 200 % de zoom pueden exigir desplazamiento bidimensional y perder contenido. | Diseño de bandeja y detalle; sin CSS que lo resuelva. |
| A11Y-13 | Baja | Idioma y términos: los documentos están en español; deben declararse en el HTML (`lang`) y no mezclar etiquetas accesibles en inglés. | Todo `docs/wires/` y los esquemas están en español. |
| A11Y-14 | Baja | No hay respeto documentado a `prefers-reduced-motion` ni a modo de alto contraste. | No hay UI. |
| A11Y-15 | Baja | El diálogo nativo de Power Automate es el "segundo control humano" y queda fuera de la consola; la consola debe explicarlo sin atrapar el foco. | `rpa/power-automate/RegistrarCompra/README.md` línea 14; ADR 0005. |

### Detalle de los hallazgos que más pesan

**A11Y-02 · Reglas solo por color.** El flujo 3 dice que la consola muestra "las reglas en verde o rojo". Para una persona con daltonismo o en modo de alto contraste, verde y rojo pueden colapsar. La regla WCAG 1.4.1 (uso del color) no prohíbe el color: exige que el color no sea el **único** medio. Cada regla debe llevar texto ("R2 FALLA", "R5 PASA"), un icono con forma distinta y la explicación; el color queda como refuerzo. Lo mismo aplica al estado de la propuesta (aprobada / invalidada / rechazada) y al plazo.

**A11Y-03 · Invalidación silenciosa.** `editProposal()` primero invalida las aprobaciones del `proposalId` anterior y luego guarda una propuesta **con otro `id`**. Si la consola conserva en pantalla el "Aprobada" viejo, la persona puede creer que el contenido nuevo está autorizado. Hace falta: banner de estado que cambie a "Aprobación invalidada por edición", anuncio en región viva (`role="status"`), foco movido al encabezado de la propuesta nueva o al resumen, y que el botón de ejecutar desaparezca o quede deshabilitado con motivo visible. Nunca deshabilitado sin explicación: mejor un botón que al pulsarlo explique por qué no se puede.

**A11Y-05 · Errores de campos.** El servidor ya impone: actor no vacío, justificación ≥ 3 y ≤ 2000. La UI debe repetir esas reglas antes de enviar (texto de ayuda y contador), marcar `aria-invalid`, enlazar el error con `aria-describedby`, devolver el foco al primer campo con error y conservar lo escrito. Un `toast` que desaparece no es accesible ni suficiente. Conviene un resumen de errores al inicio del formulario con enlaces a cada campo (patrón de páginas de error de GOV.UK) o, como mínimo, foco en el primer error.

**A11Y-04 · Veredictos sin mensajes.** La compuerta distingue cuatro causas de "no permitido". La consola debe mapearlas a mensajes accionables, no a un "error":

| Código | Mensaje propuesto | Acción ofrecida |
| --- | --- | --- |
| `NO_APPROVAL` | "Esta propuesta todavía no tiene aprobación." | Aprobar o rechazar |
| `REJECTED` | "La propuesta fue rechazada; no se puede ejecutar." | Crear una versión nueva |
| `INVALIDATED` | "La aprobación anterior quedó inválida porque la propuesta se editó." | Revisar y aprobar la versión vigente |
| `HASH_MISMATCH` | "El contenido cambió después de la aprobación. Revisá la versión vigente." | Recargar y aprobar de nuevo |

**A11Y-06 · Plazo.** "Sube arriba" es información posicional. En la fila debe haber texto ("Vence en 2 días hábiles", "Vencida hace 1 día hábil"), un encabezado de columna ordenable con `aria-sort`, y el aviso debe anunciarse una sola vez en una región viva moderada (`role="status"`), sin robar el foco.

## 4. Riesgos

| Riesgo | Impacto | Probabilidad | Mitigación propuesta |
| --- | --- | --- | --- |
| Aprobar contenido que ya cambió porque la UI no reflejó la invalidación | Alto: se ejecuta una salida con un hash que no corresponde | Media si se implementa "como se ve en la demo" | Estado derivado siempre de `check()`; prohibido cachear "aprobada" en el cliente; prueba de que editar cambia el estado visible |
| No atender una factura por plazo vencido, por no percibir la urgencia | Alto: pérdida de crédito de IVA y gasto deducible | Media para usuarios de lector de pantalla o con baja visión | Texto de plazo, orden, aviso y priorización redundantes |
| Rechazar o aprobar por error al no distinguir reglas verdes de rojas | Alto: decisión fiscal equivocada | Media con daltonismo | Texto + icono + color; confirmación con resumen |
| Formulario inaccesible con teclado (sin foco visible, sin orden lógico) | Alto: la tarea no se puede completar | Alta si no se especifica | Checklist de teclado como criterio de aceptación |
| XML y hash inmanejables con lector de pantalla | Medio: se pierde la verificación que justifica la aprobación | Alta | `<pre>` etiquetado, copia con nombre accesible, región desplazable enfocable |
| Errores solo en toast | Medio: la persona no sabe qué campo corregir | Alta | Errores inline asociados + resumen |
| Contraste insuficiente en estados y texto pequeño | Medio | Media | Tokens medidos; probar AA en claro y oscuro |
| Regresiones futuras sin pruebas | Medio | Alta | `axe-core` en CI y casos de teclado/lector documentados |
| Requisito de compra o de un cliente institucional | Medio comercial: puede bloquear una venta o licitación | Baja–Media | Declarar objetivo WCAG 2.2 AA y adjuntar evidencia; confirmar el requisito concreto con la pyme |

No afirmo que una norma específica obligue a esto: la accesibilidad puede ser requisito de compra (por ejemplo, en una entidad pública) y eso se confirma con el cliente, no se asume aquí.

## 5. Propuestas

### 5.1 Objetivo y alcance

- Declarar **WCAG 2.2 nivel AA** como objetivo de la consola, con excepciones justificadas (por ejemplo, el diálogo nativo de Power Automate, que no controlamos).
- Registrar la decisión en un ADR nuevo (por ejemplo `0008-accesibilidad-consola.md`) y enlazarla desde el README.
- Tratar la accesibilidad como criterio de aceptación de cada historia de la consola, no como una fase final.

### 5.2 Requisitos transversales

1. **HTML semántico primero.** `header`, `nav`, `main`, `h1` único por vista, `h2` por sección; un enlace "Saltar al contenido" como primer tab stop.
2. **Idioma:** `<html lang="es-CR">` (o `es`) y `lang` en fragmentos en otro idioma. Términos técnicos como "Mensaje Receptor", "CABYS" o "XAdES" se explican en el glosario, no se traducen a medias.
3. **Foco visible:** anillo de al menos 3:1 contra el fondo y el componente, grosor ≥ 2 px, sin `outline: none` sin reemplazo. Nunca depender del `:hover`.
4. **Orden de tabulación = orden visual = orden del DOM.** Sin `tabindex` positivos. Trampas de foco solo dentro de diálogos, y se liberan al cerrar.
5. **No solo color:** todo estado lleva texto y forma. En modo de alto contraste de Windows (`forced-colors: active`) los iconos y bordes deben seguir distinguiéndose.
6. **Tamaño y espaciado:** texto base ≥ 16 px, line-height ≥ 1.5, soporte de 200 % de zoom y de espaciado de texto sin pérdida de contenido (1.4.12).
7. **Movimiento:** respetar `prefers-reduced-motion`; nada de animaciones de bandeja que impidan leer.
8. **Regiones vivas con moderación:** `role="status"` para confirmaciones y cambios de estado; `role="alert"` solo para lo urgente (plazo crítico, invalidación). Un solo anuncio por evento, sin duplicar con foco.
9. **Objetivos táctiles y de puntero** ≥ 24×24 px (2.5.8, AA en 2.2), separados.
10. **Tiempo:** si hay expiración de sesión, avisar antes y permitir continuar; preservar el borrador de justificación.

### 5.3 Bandeja

- Tabla real (`table` con `caption`, `th scope="col"`), o lista semántica si es una sola columna; nunca `div` con `role="grid"` hecho a mano.
- Columnas mínimas: documento/emisor, plazo (texto), estado, monto, acción. Encabezados ordenables con `aria-sort` y botón dentro del `th`.
- Cada fila con un enlace cuyo nombre accesible incluya emisor y clave corta ("Abrir factura de Ferretería X, clave …1234"), no "Ver" repetido.
- El plazo va como texto + badge; el badge crítico no depende de rojo.
- Estado vacío: "No hay facturas pendientes. Las nuevas entran por el robot de Gmail." con enlace a la última sincronización si existe.
- Aviso del vigilante: `role="status"` una vez, y un filtro "Próximas a vencer" que no dependa del orden posicional.

### 5.4 Detalle y propuesta

- Metadatos en `dl`/`dt`/`dd` o tabla con encabezados; montos con `aria-label` completo ("₡1 234 567,89") si se muestran abreviados.
- Reglas R1–R8 como lista: nombre de la regla, estado en texto (`PASA`/`FALLA`/`NO EVALUADA`), icono distinto por estado, detalle y enlace "¿Qué significa?".
- Explicación del agente en sección propia con encabezado; no dentro de un `title` ni de un tooltip.
- **Hash:** mostrar versión corta legible (por ejemplo primeros 12 hex) junto a "hash completo" en un elemento expandible; botón "Copiar hash completo" con `aria-label` explícito y confirmación `role="status"` ("Hash copiado"). El hash completo, si se muestra, en `code` con `word-break` y fuente monoespaciada.
- **XML:** `<pre><code aria-label="Mensaje Receptor XML, versión N">`; si desborda, contenedor `role="region"` con nombre y `tabindex="0"` para que se pueda desplazar con teclado; botón de copiar; opción de ajuste de línea. Nunca un `textarea` de solo lectura como sustituto.
- **Estado de aprobación:** banner persistente con el resultado de `check()` y su código; el color es refuerzo.
- Mostrar versión, fecha, actor y justificación de la última aprobación, si existe.

### 5.5 Decisión (aprobar, editar, rechazar)

- Formulario con `label` real por campo, `required` semántico, texto de ayuda y límites (`maxlength` 2000 con contador "0/2000").
- La justificación es obligatoria en ambas decisiones: explicarlo antes, no después del error.
- Errores inline con `aria-describedby` + `aria-invalid`, resumen al inicio con enlaces, foco al primer error, valores conservados.
- **Editar:** al guardar, anunciar "Versión N+1 creada. La aprobación anterior quedó inválida.", mover el foco al encabezado de la propuesta nueva y actualizar el banner. La versión anterior se puede consultar, pero no puede parecer vigente.
- **Confirmación:** diálogo con resumen de la acción, la versión y el hash corto; `role="dialog" aria-modal="true"` con nombre, foco inicial en el título o en "Cancelar", Escape cierra, el foco vuelve al botón que lo abrió. Para rechazo, pedir motivo y mostrar el efecto.
- El botón "Ejecutar" no debe existir si no hay aprobación válida; si se muestra deshabilitado, debe acompañarse del motivo y de un enlace a la acción que lo habilita.
- Atajos de teclado opcionales, documentados, sin sobrescribir los del navegador ni los del lector de pantalla.

### 5.6 Estados vacío, carga, error y ejecución

Matriz mínima, con copy y acción de recuperación:

| Estado | Qué se muestra | Acción |
| --- | --- | --- |
| Cargando bandeja | Esqueleto con texto "Cargando facturas…" en `role="status"` | Ninguna; no bloquear el foco |
| Bandeja vacía | Explicación + cuándo corre la próxima ingesta | Refrescar |
| Error de Hacienda (429 o caída) | "Hacienda no respondió. El reintento automático ya está en curso." + detalle técnico plegable | Reintentar; no martillar |
| Sin propuesta | "Todavía no hay propuesta para esta factura." | Volver a la bandeja |
| Aprobación invalidada | Banner con código `INVALIDATED` | Revisar y aprobar |
| Power Automate cerrado o cancelado | "La ejecución quedó pendiente; no se escribió nada en el libro." | Relanzar (con requisito de aprobación válida) |
| Sin permiso | "No tenés permiso para aprobar esta factura." | Volver / pedir acceso |

Cada mensaje de error: qué pasó, qué no pasó (por ejemplo, "no se envió nada a Hacienda"), qué hacer y, si aplica, un identificador de correlación **sin datos personales**.

### 5.7 Vista "¿Por qué?"

- Lista ordenada (`ol`) o tabla con encabezados: fecha, tipo de evento, actor (regla/agente/persona/robot), resumen y detalle plegable.
- Agrupar por etapa del proceso y permitir expandir/colapsar con botón (`aria-expanded`), conservando el foco.
- El encadenamiento de hashes es información técnica: ofrecer "verificación de cadena" como resultado textual ("Cadena íntegra: 42 eventos verificados"), no como una fila de hashes.
- Enlace desde el detalle de la factura con nombre accesible, y un `h1` propio ("Por qué de la factura …").

### 5.8 Pruebas automatizadas propuestas

- `eslint-plugin-jsx-a11y` si el stack es JSX; si es HTML generado por servidor, `html-validate` con reglas de accesibilidad o `pa11y`.
- `axe-core` en pruebas de componente/integración (`vitest-axe` o `jest-axe`) y `@axe-core/playwright` para flujos completos.
- `pa11y-ci` o Lighthouse en CI contra la bandeja, el detalle y el diálogo de confirmación.
- Prueba de regresión específica: editar una propuesta cambia el estado visible de "Aprobada" a "Invalidada" y el botón de ejecución deja de estar disponible.
- Umbral de contraste automatizado solo como alarma: la verificación final es manual.

No instalar nada de esto en esta tarea; queda como propuesta.

### 5.9 Criterios de aceptación sugeridos (por historia)

- Se puede completar Aprobar, Editar y Rechazar **solo con teclado**, con foco visible en todo momento.
- Editar anuncia la invalidación y no queda ninguna acción de ejecución habilitada para el hash viejo.
- Cada regla y cada estado tiene texto además de color.
- `axe-core` no reporta violaciones serias o críticas en bandeja, detalle y decisión.
- 200 % de zoom y 320 px de ancho sin pérdida de contenido (las tablas de datos pueden desplazarse, con encabezados identificables).
- Un recorrido con NVDA en Windows y con VoiceOver en macOS (si aplica) completa la tarea de aprobar.

## 6. Checklist manual

Marcar cada casilla en la implementación futura; se puede ejecutar sin instalar nada.

### General
- [ ] El primer Tab muestra "Saltar al contenido"; activarlo mueve el foco al `main`.
- [ ] Hay un `h1` por vista y la jerarquía de encabezados no salta niveles.
- [ ] `lang` correcto; los fragmentos en otro idioma están marcados.
- [ ] El anillo de foco es visible en fondo claro, oscuro y de alto contraste.
- [ ] No hay `tabindex` positivo ni cambios de foco inesperados al cargar.
- [ ] 200 % de zoom sin pérdida de contenido; 400 % sin desplazamiento horizontal **excepto** tablas de datos y XML.
- [ ] Con `prefers-reduced-motion` no hay animación que oculte contenido.
- [ ] El texto se puede espaciar (bookmarklet de espaciado) sin recortes.
- [ ] Windows Alto Contraste / `forced-colors` mantiene estados e iconos distinguibles.

### Bandeja
- [ ] Los encabezados de tabla son `th` con `scope`; el orden se anuncia con `aria-sort`.
- [ ] Cada enlace de fila tiene un nombre accesible único (emisor + clave corta).
- [ ] El plazo crítico se lee como texto, no solo se ve arriba o en rojo.
- [ ] El estado vacío explica qué hacer y no deja la página en blanco.
- [ ] El aviso del vigilante se anuncia una vez y no roba el foco.

### Detalle y propuesta
- [ ] Las reglas R1–R8 se distinguen por texto e icono, no solo por verde/rojo.
- [ ] La explicación del agente está visible como texto, no en un tooltip.
- [ ] El hash se puede copiar con un botón con nombre accesible y hay confirmación.
- [ ] El XML se puede leer y desplazar con teclado; tiene nombre accesible.
- [ ] El estado de aprobación (válida/invalidada/rechazada) es un texto persistente, no un color.

### Decisión
- [ ] Todos los campos tienen `label` visible y asociado.
- [ ] Enviar vacío muestra un error junto al campo, con `aria-invalid` y foco en el primer error.
- [ ] El límite de 2000 caracteres se muestra antes de llegar al máximo.
- [ ] Editar y guardar anuncia "aprobación invalidada", mueve el foco y actualiza el banner.
- [ ] El diálogo de confirmación atrapa el foco, cierra con Escape y devuelve el foco.
- [ ] Se puede cancelar sin efectos secundarios.
- [ ] No existe forma de ejecutar con un hash sin aprobación válida, ni siquiera con el botón "deshabilitado" forzado desde devtools (la compuerta del servidor es la que manda).

### Lector de pantalla (NVDA en Windows como mínimo)
- [ ] Se entiende el nombre de la página y la vista al entrar.
- [ ] La tabla se navega por celdas y se anuncian los encabezados.
- [ ] Los cambios de estado (invalidación, copia, error) se anuncian una sola vez.
- [ ] El XML se anuncia como bloque de código con su nombre, no como una sopa de caracteres.
- [ ] El diálogo se anuncia como diálogo con su título y no se escapa el foco detrás.
- [ ] Se completa el recorrido: abrir factura → revisar reglas → aprobar con justificación → confirmar.

### Solo teclado
- [ ] Tab/Shift+Tab recorren todo en orden lógico; Enter/Espacio activan botones.
- [ ] No hay trampa de foco fuera de los diálogos.
- [ ] Escape cierra el diálogo o cancela el modo, sin perder datos.
- [ ] Las flechas no están secuestradas salvo dentro de widgets que las necesiten (y con alternativa).

### Visual
- [ ] Contraste de texto ≥ 4.5:1 (3:1 si es texto grande) medido, no estimado.
- [ ] Contraste de componentes, bordes y foco ≥ 3:1.
- [ ] El estado no se distingue solo por matiz: probar con simulación de daltonismo (deuteranopia/protanopia) y en escala de grises.
- [ ] A 320 px de ancho no se corta texto ni se superponen controles.

## 7. Herramientas gratuitas

| Herramienta | Tipo | Qué prueba | Límite |
| --- | --- | --- | --- |
| Lighthouse (Chrome DevTools) | Automática | Puntaje de accesibilidad, contraste, nombres accesibles | Solo detecta una fracción; no sustituye la revisión manual |
| axe DevTools (extensión) | Automática | Violaciones axe con ubicación | Plan gratuito limitado; necesita la página renderizada |
| WAVE (extensión o web) | Automática + guía | Errores, alertas y estructura visual | Requiere interpretación humana |
| Accessibility Insights for Web (Microsoft) | Automática + guiada | Escaneo rápido y recorridos (tab stops, landmarks) | Gratis; extensión de navegador |
| Inspector de accesibilidad de Firefox / árbol de accesibilidad de Chrome | Inspección | Nombre, rol, valor y orden de foco reales | Manual, por elemento |
| NVDA | Lector de pantalla | Uso real con lector (Windows) | Gratis; requiere aprender atajos |
| Narrator (Windows) | Lector de pantalla | Segunda opinión rápida | Menos representativo que NVDA |
| VoiceOver (macOS) | Lector de pantalla | Uso con Safari/Chrome en Mac | Solo si la pyme o el equipo usa Mac |
| WebAIM Contrast Checker / TPGi Colour Contrast Analyser | Contraste | Ratios de texto y componentes | El color final puede cambiar con estados |
| Simulación de daltonismo (DevTools "Emulate vision deficiencies") | Visual | Dependencia del color | Simulación, no reemplaza una persona |
| `axe-core` + Playwright / `vitest-axe` | Automatizada en CI | Regresiones en cada PR | Requiere instalar dependencias (fuera de esta tarea) |
| `pa11y` / `pa11y-ci` | Automatizada en CI | Barrido de páginas y flujos estáticos | Misma cobertura parcial |
| `eslint-plugin-jsx-a11y` (si hay JSX) | Lint | Errores comunes en el código | Solo si el stack es JSX |
| Text Spacing Bookmarklet (TPGi) | Manual | Criterio 1.4.12 | Solo navegador |
| Windows Alto Contraste / `forced-colors` en DevTools | Manual | Modo de alto contraste | Requiere revisar cada estado |

Ninguna de estas herramientas está instalada en el repo; la lista es para cuando exista la consola.

## 8. Qué no verifiqué

- **No hay UI que probar:** no existe `apps/wires-console`, así que no verifiqué orden de tabulación, foco, diálogos, ni comportamiento real de teclado.
- **No medí contraste:** no hay CSS, tokens ni pantalla renderizada.
- **No corrí un lector de pantalla:** no hay página que leer; no ejecuté NVDA, VoiceOver ni Narrator.
- **No corrí escaneos automáticos:** no hay dependencias instaladas ni página; no ejecuté axe, Lighthouse, pa11y ni WAVE.
- **No probé zoom, reflow, daltonismo, alto contraste ni espaciado de texto:** dependen de la implementación.
- **No evalué el diálogo nativo de Power Automate** ni la accesibilidad de UiPath Orchestrator, Gmail o Hacienda; están fuera de la consola.
- **No verifiqué flujos con datos reales:** no hay XML reales en el repo (`evals/wires/cases/` está gitignored y no existe) ni una base de datos corriendo.
- **No ejecuté pruebas ni instalé nada:** la tarea era de solo lectura y así lo hice; no toqué código, configuración ni dependencias.
- **No afirmo conformidad WCAG:** sin implementación no hay conformidad que declarar; este informe es de diseño y ausencia.
