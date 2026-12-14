# 01 · Jerarquía visual de la consola

- **Repo:** `wires` (`C:\Users\solan\Documents\Personal\Hacks\wires`).
- **Tarea:** revisión de solo lectura. No se modificó código; el único archivo escrito es este informe.
- **Tema:** jerarquía visual de `apps/wires-console/public/index.html`: bandeja vs detalle, prioridad de los vencimientos, densidad y qué compite por la atención.
- **Método:** lectura estática completa del HTML/CSS/JS (1999 líneas), del DTO (`apps/wires-console/src/api.ts`) y de la semilla (`apps/wires-console/src/seed.ts`), más cálculo local de contraste WCAG para los pares de tokens principales. Sin navegador y sin ejecutar la UI.
- **Corte:** los números de línea corresponden a la revisión leída en esta sesión (14 dic 2026). Otro proceso podría modificar el archivo; por eso cada evidencia cita además el selector, la función o el texto, que sobreviven a los corrimientos.

## Contexto: qué ve el ojo hoy

La consola es un maestro-detalle de dos columnas: bandeja fija de 300-400 px a la izquierda (`.layout`, `index.html:126-137`; `.inbox` sticky, `147-157`) y detalle fluido a la derecha. La bandeja agrupa por urgencia ("Por vencer · 2 días hábiles o menos" y "Resto de la bandeja", `1228-1229`), ordena por días hábiles restantes y desempata por fecha límite y emisor (`989-997`), y resume cada factura en tres filas con emisor, total, fecha, estado, plazo, reglas fallidas y estado de la propuesta (`1145-1176`). El detalle repite cabecera y metadatos, y debajo apila tres secciones idénticas: reglas, propuesta y decisión (`1724-1728`).

La jerarquía actual funciona como semáforo razonable en la bandeja, pero se aplana en el detalle y en la codificación semántica de colores y píldoras. El consumidor del HTML hoy es una persona que decide sobre facturas fiscales: la pregunta que la pantalla debería responder de un vistazo es "¿qué vence primero y qué me impide decidir?".

## Resumen priorizado

| ID | Hallazgo | Prioridad |
| --- | --- | --- |
| V1 | La decisión humana queda al final de un scroll largo y con el mismo peso que las secciones informativas | Alta |
| V2 | El plazo no está en la cabecera del detalle y compite con el total y los chips en la bandeja | Alta |
| V3 | Rojo y ámbar codifican a la vez plazo, reglas fallidas, propuesta ausente y acción; la urgencia del SLA pierde | Alta |
| V4 | "Aprobada" se repite hasta tres veces y el botón primario no cambia cuando ya hay aprobación | Media |
| V5 | La píldora es el contenedor universal (estado, plazo, reglas, propuesta, acción, versión); la forma ya no jerarquiza | Media |
| V6 | El ítem de bandeja no tiene orden de lectura fijo y se rompe en 300-400 px: siete elementos compiten | Media |
| V7 | El grupo "Por vencer" mezcla vencidas con por vencer y el grupo urgente no se distingue por tono | Media |
| V8 | Las reglas se listan planas R1..R8: una falla en R8 queda enterrada bajo ocho cajas iguales | Media |
| V9 | En móvil, tras seleccionar, la bandeja completa queda expandida arriba del detalle y no hay vuelta compacta | Media |

## Hallazgos

### V1 · La decisión humana es la última sección de un scroll largo y compite de igual a igual con las informativas

**Prioridad: Alta. Tipo: jerarquía de la información / flujo de decisión.**

`renderDetail` apila cabecera, banner, reglas, propuesta y decisión en ese orden (`index.html:1724-1728`). Las tres secciones usan el mismo contenedor `.panel-section` (padding y borde inferior idénticos, `412-416`) y el mismo título `h3` de `1.02rem` (`425-429`): "Reglas deterministas" (`1358`), "Propuesta del agente" (`1401`) y "Decisión humana" (`1505`). Los botones de decidir están recién al final del formulario (`1574-1594`). Con las 8 reglas, cada una con dos o tres líneas (`.rule`, `442-448`; lista completa `1368-1390`), se estiman 640-750 px solo de reglas antes de la propuesta y la decisión (estimación con las métricas CSS, no medida en navegador).

**Riesgo:** quien aprueba puede hacer clic sin tener a la vista la regla que falló, o abandonar antes de llegar a los botones. En móvil es peor porque el detalle queda debajo de toda la bandeja (`135-137`).

**Propuesta:** en `index.html`, (a) agregar una barra de decisión sticky al pie de la columna de detalle con Aprobar / Editar / Rechazar y un resumen de una línea (plazo + "N reglas en rojo"); (b) dar a "Decisión humana" un contenedor distinto (por ejemplo, `border-left: 4px solid var(--brand)` o fondo `--brand-tint`) en vez del mismo `.panel-section`; (c) opcional, anclar en el encabezado un resumen que enlace al formulario.

**Criterio de aceptación:** con una factura de 8 reglas y al menos una en rojo, a 1280×800 y a 390×844 los tres botones de decisión son visibles sin haber scrolleado más de una pantalla desde la primera regla en rojo (captura documentada), y `apps/wires-console/tests/server.test.ts` verifica que el HTML servido contiene el contenedor `id="decision-bar"` con la regla `position: sticky`.

### V2 · El plazo está subordinado al total y a los chips, tanto en la bandeja como en el detalle

**Prioridad: Alta. Tipo: prioridad visual del vencimiento.**

En el detalle, la cabecera solo muestra estado y "Aprobada" en `.chips` (`index.html:1318-1323`); el plazo aparece quinto y sexto en la grilla de metadatos (`1334-1345`), después de moneda, fecha y receptor. El total se destaca a `1.3rem` con peso 750 (`405-410`), mientras el plazo es una píldora de `.76rem` (`290-301`). En la bandeja, el plazo comparte la tercera fila con "N reglas en rojo" y el estado de la propuesta (`1166-1176`), con el mismo tamaño que los demás chips (`.74rem`, `279`; `.76rem`, `296`). Además, el ítem más urgente se auto-selecciona al cargar (`1971-1976`), y `.doc-item.is-selected` (`238-242`) se declara después de `.is-urgent`/`.is-critical` (`236-237`): el fondo ámbar/rojo del ítem más urgente se pinta de verde de entrada y la urgencia queda solo en el borde izquierdo de 4 px y el badge.

**Riesgo:** el plazo de 8 días hábiles es el riesgo de negocio central (perder el crédito de IVA); visualmente pesa menos que el monto y que el estado del documento.

**Propuesta:** en `index.html`, (a) insertar `plazoBadge(doc)` (o la versión larga) en `.detail-title-row .chips`, al lado del estado; (b) mover el plazo a la fila superior del ítem de bandeja, alineado a la derecha; (c) mantener la urgencia visible sobre el ítem seleccionado con un marcador independiente (punto o borde) o con un `outline` de selección en vez de reemplazar el fondo; (d) colorear el título y el contador del grupo urgente con `--warn`/`--bad`.

**Criterio de aceptación:** para un documento con 1 día hábil restante, el badge de plazo está dentro de `.detail-title-row .chips` y de `.doc-row-top` (verificable con un test DOM o con una captura), y el ítem seleccionado conserva un indicador de urgencia visible distinto del verde de selección.

### V3 · Rojo y ámbar hacen demasiados trabajos distintos; la urgencia del plazo pierde contra otras señales

**Prioridad: Alta. Tipo: semántica del color / carga cognitiva.**

El mismo `--bad` (`index.html:26`) pinta el plazo de hoy/vencido (`303`), el chip de reglas fallidas (`1171`), la caja de una regla roja (`450`), la acción REJECT (`942`) y el estado rechazado/vencido (`933`). El mismo `--warn` (`29`) pinta el plazo a 1-2 días (`302`), "Sin propuesta" (`1175`), la acción PARTIAL (`941`) y el aviso de edición (`579-587`). El ítem urgente usa además un ámbar crudo `#c47a00` que no es token (`236`, `243`).

**Riesgo:** con varios elementos rojos o ámbar a la vez, el ojo no distingue riesgo de SLA (vencimiento), riesgo de calidad (reglas) y riesgo de proceso (sin propuesta). Una factura a 20 días con 3 reglas rojas puede verse más alarmante que una a 1 día sin reglas rotas.

**Propuesta:** en `index.html`, reservar el tratamiento cálido para el plazo: borde izquierdo ámbar a ≤ 2 días y rojo para hoy/vencido; mostrar las reglas fallidas como texto con conteo en rojo o borde punteado, no como píldora rellena; sacar "Sin propuesta" del ámbar y dejarlo como texto muted con un CTA o un punto. Tokenizar `#c47a00` como `--warn-strong` para eliminar el hex crudo.

**Criterio de aceptación:** una matriz de cuatro ítems (1 día/sin reglas rojas; 30 días/3 reglas rojas; sin propuesta; rechazada) muestra como máximo una píldora cálida rellena por ítem y solo el plazo usa relleno ámbar/rojo; `grep '#c47a00' apps/wires-console/public/index.html` devuelve exactamente una coincidencia (la definición de `--warn-strong` en `:root`).

### V4 · "Aprobada" se repite y el botón primario no refleja la aprobación vigente

**Prioridad: Media. Tipo: estado duplicado / feedback de la acción.**

La cabecera del detalle muestra el chip de estado y, si la propuesta está aprobada, otro chip "Aprobada" al lado (`index.html:1318-1323`). La sección de propuesta repite un tercer chip "Aprobada"/"No aprobada" (`1404-1410`). En la bandeja, el chip de estado (`1164`) y el de propuesta (`1173-1175`) pueden decir lo mismo en dos filas distintas. Mientras tanto, si `prop.aprobada` es verdadero, el formulario muestra la nota verde (`1521-1523`) pero el botón "Aprobar" sigue habilitado e idéntico (`1574-1594`).

**Riesgo:** la persona no sabe si lo aprobado es el documento o la propuesta, y puede volver a aprobar creyendo que no pasó nada. La duplicación también agrega ruido a la cabecera, que es el lugar más escaso de la pantalla.

**Propuesta:** en `index.html`, dejar un solo indicador canónico por vista: en la cabecera, solo el estado del documento; en la sección de propuesta, "Propuesta aprobada" con un check y el hash aprobado; en la bandeja, omitir el chip de propuesta cuando el estado del documento ya dice "Aprobado". Cuando `prop.aprobada` sea verdadero, cambiar el primario a "Aprobada" deshabilitado o a "Reaprobar" con confirmación explícita, y dejar "Rechazar" como vía de revocación.

**Criterio de aceptación:** con un documento aprobado, la cadena "Aprobada" aparece una sola vez dentro de `#detail-body` y el botón primario de `#decision-form` está `disabled` o rotulado "Reaprobar" tras una decisión exitosa (test DOM o captura documentada).

### V5 · La píldora es el contenedor universal: la forma ya no jerarquiza

**Prioridad: Media. Tipo: vocabulario visual.**

`.chip` (`index.html:272-283`), `.plazo` (`290-301`) y `.group-count` (`198-209`) comparten `border-radius: 999px`. Esa misma forma envuelve estado (`935`), acción (`944`), versión y aprobación (`1407-1410`), reglas fallidas (`1171`), estado de propuesta (`1173-1175`), plazo (`981-987`) y el contador de grupo. El resultado es una sopa de píldoras donde "v1" y "Vence hoy" tienen la misma estructura.

**Riesgo:** cuando todo es una etiqueta, nada es una etiqueta; el plazo urgente no se distingue estructuralmente de un metadato.

**Propuesta:** en `index.html`, definir tres niveles: estado/acción como píldora rellena; plazo como icono + texto o marca de borde izquierdo; metadatos (versión, contador de grupo) como texto plano. Mantener el color solo para el nivel semántico.

**Criterio de aceptación:** en una vista de detalle hay como máximo dos elementos con forma de píldora por encabezado de sección y `v1` ya no está dentro de `.chip` (test DOM o captura).

### V6 · El ítem de bandeja no tiene orden de lectura fijo y se rompe en 300-400 px

**Prioridad: Media. Tipo: densidad / scanning.**

`docButton` construye tres filas con siete elementos (`index.html:1145-1177`): emisor y total arriba (`1154-1159`), fecha y estado en la segunda (`1160-1165`), plazo + reglas fallidas + propuesta en la tercera (`1166-1176`). La columna mide entre 300 y 400 px (`.layout`, `128`); `.doc-row` permite wrap (`246-252`) y cada píldora usa entre 11.8 y 12.2 px de texto (`.chip` `279`, `.plazo` `296`). El emisor tiene `flex: 1 1 120px` (`254-262`) y el total es `nowrap` (`263-268`). La fila 3 puede partirse en dos líneas y el ítem crece.

**Riesgo:** el orden de lectura real es emisor → total → fecha → estado → plazo, es decir, el vencimiento llega cuarto o quinto. Con 10-30 facturas, la bandeja se vuelve una pared de chips y el escaneo por plazo (el único criterio que importa para el orden) se pierde.

**Propuesta:** en `index.html`, fijar el orden: fila 1 = emisor + plazo (derecha); fila 2 = total + fecha; fila 3 = estado + reglas (texto) + punto de propuesta. Acortar etiquetas ("2 d", "3 rojas") o usar iconos con `title` y texto `sr-only` para no perder accesibilidad. El total puede bajar a la segunda fila sin perder peso.

**Criterio de aceptación:** a 320 px de ancho de columna, cada `.doc-item` mide como máximo 96 px de alto y el plazo está en `.doc-row-top` (captura a 320 px y 1280 px + test unitario de la función de resumen que garantice la fila del plazo).

### V7 · "Por vencer" mezcla vencidas con por vencer y el grupo urgente no se distingue por tono

**Prioridad: Media. Tipo: agrupación / semántica del estado.**

`plazoInfo` marca `urgent: true` para días negativos, 0, 1 y 2 (`index.html:954-977`). `renderInbox` agrupa todo eso bajo el título "Por vencer · 2 días hábiles o menos" (`1228`). El título de grupo es `.74rem` muted (`186-197`) y el contador es una píldora gris (`198-209`), igual para urgentes y para el resto. Una factura vencida muestra "Vencida" en el badge (`961-966`), pero comparte grupo y tratamiento con una que vence en dos días.

**Riesgo:** lo vencido ya perdió el crédito de IVA (según el problema de negocio de la spec) y es el caso más grave; diluirlo entre "por vencer" hace que el caso irreversible se vea igual que el caso accionable.

**Propuesta:** en `index.html`, separar tres grupos en este orden: "Vencidas" (tono bad), "Por vencer · 2 días o menos" (tono warn) y "Resto de la bandeja". Colorear el título y el contador de cada grupo con su tono. Si hay muchas, dejar el grupo "Resto" como está.

**Criterio de aceptación:** con una factura vencida y una a 2 días, el DOM renderiza los grupos en orden Vencidas → Por vencer → Resto, el encabezado de Vencidas usa `--bad` y el de Por vencer `--warn`; test unitario de una función pura `groupDocuments(docs)` extraída del HTML.

### V8 · Las reglas se listan planas R1..R8: una falla en R8 queda enterrada

**Prioridad: Media. Tipo: jerarquía dentro de la sección de reglas.**

`rulesSection` ordena por número de regla (`index.html:1350`), renderiza cada regla con el mismo layout (`1368-1390`) y la falla solo se distingue por borde izquierdo, fondo y el texto "No cumple" (`.rule-bad`, `450`; `.rule-state`, `465-466`): la caja tiene el mismo tamaño y la misma posición que las verdes. El encabezado dice "X de N en verde" en texto muted (`1359`). Un documento con todas las reglas verdes produce ocho cajas casi idénticas.

**Riesgo:** quien revisa tiene que escanear las ocho filas para encontrar la única que falló; el detalle que importa compite con el ruido de las que pasaron.

**Propuesta:** en `index.html`, (a) mostrar en el encabezado un chip bad "N reglas en rojo" cuando haya fallas; (b) ordenar primero las reglas que fallan (manteniendo R1..R8 dentro de cada grupo) o colapsar las verdes en una línea "R1-R4, R6-R7 en verde" con un toggle; (c) reforzar el fondo de `.rule-bad` con `--bad-bg` y agregar una línea breve de "qué hacer".

**Criterio de aceptación:** con solo R8 en rojo, R8 es el primer `li.rule` renderizado y el encabezado muestra un chip bad "1 regla en rojo"; con todas verdes, la sección muestra por defecto una sola línea de resumen colapsada (≤ 1 fila).

### V9 · En móvil, tras seleccionar, la bandeja completa queda expandida arriba del detalle

**Prioridad: Media. Tipo: maestro-detalle en pantalla angosta.**

Por debajo de 900 px el layout pasa a una columna (`index.html:135-137`) y la bandeja deja de ser sticky y de tener altura máxima (`155-157`). Al seleccionar, el código hace `scrollIntoView` al detalle (`1254-1258`), pero la bandeja sigue arriba, completa y expandida, sin control de colapso ni botón de volver (el markup de bandeja no tiene ninguno, `776-786`).

**Riesgo:** después de decidir una factura, cambiar de documento obliga a subir a través de toda la lista; con muchas facturas el detalle queda lejos y el contexto de la bandeja desaparece.

**Propuesta:** en `index.html`, cuando haya `selectedId` y el ancho sea < 900 px, colapsar la bandeja a una barra compacta ("N facturas · 1 por vencer · Cambiar") que se expanda al tocarla, o agregar un botón "Volver a la bandeja" al inicio del detalle.

**Criterio de aceptación:** a 390 px, tras seleccionar una factura, la distancia desde el tope de la página hasta el título del detalle es ≤ 120 px (bandeja colapsada) y hay un control que la expande (captura documentada).

## Detalles menores (no bloquean, pero suman ruido)

| # | Detalle | Evidencia | Propuesta y criterio |
| --- | --- | --- | --- |
| m1 | No hay `h1`: el outline empieza en `h2` (la marca es un `<p>`). | `index.html:766`, `778`, `1316`; secciones `h3` en `1358`, `1401`, `1505`. | Convertir la marca en `h1` (o un `h1` sr-only "Consola de aprobación de facturas"), dejar bandeja/detalle como `h2` y las secciones internas como `h3`. Aceptación: outline `h1 → h2 → h3` sin saltos. |
| m2 | El skeleton de carga (74 px) no representa el alto real de un ítem de tres filas. | `.skeleton` `index.html:716-722`; `.doc-item` `219-234`; 3 skeletons en `1112`. | Dibujar el skeleton con la estructura del ítem o subirlo a ~100 px. Aceptación: diferencia ≤ 8 px entre skeleton e ítem cargado con la semilla de 3 facturas. |
| m3 | Un total nulo se muestra como `₡0,00`, indistinguible de un cero real. | `apps/wires-console/src/api.ts:55` (`total === null ? 0`); `fmtMoney` `index.html:875-880`. | Usar `totalExacto` cuando exista y mostrar "—" + chip warn "Sin total" cuando no. Aceptación: DTO con `total: null` muestra "—", no `₡0,00`. (Se cruza con H15 de `reports/wave-02/03-review-apps.md`.) |
| m4 | Si falla la carga y no hay documentos, el contador dice "0 facturas" aunque el error diga otra cosa. | `index.html:1212-1216`. | En error, mostrar "Sin datos" o "Error de carga" en el contador. Aceptación: respuesta 500 → el contador no afirma "0 facturas". |
| m5 | El encabezado no indica ambiente (sandbox/producción) ni tenant. | `index.html:757-773` (solo marca + "Actualizar bandeja"); sin coincidencias de `sandbox`, `producción`, `ambiente` o `tenant` en el archivo. | Inyectar un chip de ambiente y tenant corto desde el servidor (nunca hardcodeado) y mostrarlo siempre, con "DESCONOCIDO" en warn si falta. Aceptación: `GET /` contiene el chip y un test con ambiente "production" verifica su texto y estilo. |
| m6 | Doble región viva y doble texto de carga. | `inbox-count` `aria-live` `index.html:779`; `#sr-status` `802`; "Cargando…" en `1207` y "Cargando bandeja…" en `1110`/`783`. | Quitar `aria-live` de `inbox-count` (cambia en cada render) y dejar `#sr-status` para anuncios de acción más el `role="status"` del bloque de carga; unificar el texto de carga en uno solo. Aceptación: `#inbox-count` no tiene `aria-live` y la cadena "Cargando" aparece una sola vez en el DOM durante la carga. |

## Lo que ya está bien

- El patrón maestro-detalle es el correcto para esta tarea: bandeja sticky (`index.html:147-157`), detalle amplio y apilado en móvil (`135-137`).
- La bandeja ya prioriza de verdad: grupos por urgencia y orden por días hábiles, luego fecha límite y emisor (`989-997`, `1220-1229`).
- La selección tiene estado visible y `aria-current` (`1148-1150`, `1232-1239`); el detalle enfoca el título o el campo adecuado después de cada acción (`1730-1749`).
- Los textos largos se truncan en la bandeja con `title` (`1157`) y se parten en el detalle (`363`, `387`): el CSS prevé truncado y wrap (no se probó con nombres extremos; ver abajo).
- Hay estados de carga, vacío y error bien diferenciados (`1106-1134`, `1267-1274`), con skeletons y `aria-busy` (`716-722`, `1202`).
- Se respeta `prefers-reduced-motion` (`739-746`), hay `:focus-visible` global (`57-61`) y los botones tienen 44 px mínimos (`595`).
- Todo el DOM se construye con `createElement`/`textContent` (`el`, `1023-1041`); no hay `innerHTML` (grep sin coincidencias).
- El hash de la propuesta se muestra completo y se puede copiar (`1441-1460`), lo que sostiene el modelo de "aprobación atada al hash".
- Los contrastes de los pares de texto principales calculados localmente pasan AA: muted `#56615a` sobre blanco 6.46:1 y sobre `#f2f0e9` 5.66:1; chip neutral 8.55:1; warn 7.14:1; bad 6.85:1; ok 6.31:1; contador de grupo 7.80:1.

## Qué no verifiqué

- **No rendericé la consola en un navegador.** No hay herramienta de navegador en esta sesión: no hice capturas, no medí alturas reales ni posiciones computadas. Las estimaciones de altura (reglas, skeleton, ítem) salen de las métricas CSS y están marcadas como estimación.
- **No medí todos los contrastes ni simulé daltonismo.** Calculé nueve pares de tokens; no evalué cada combinación de chip/fondo ni la percepción con deuteranopia/protanopia.
- **No hice recorrido con teclado ni lector de pantalla**, ni corrí axe u otra auditoría de accesibilidad. m1 es una observación estructural, no un resultado de axe.
- **No ejecuté la UI ni las pruebas.** No corrí `pnpm` ni vitest para no tocar dependencias ni el repo; no ejecuté el script inline con datos reales.
- **No revisé a fondo `server.ts`, `http-utils.ts` ni las cabeceras HTTP**: eso ya está cubierto por `reports/wave-02/03-review-apps.md` (H1, H8, H13, H14). Aquí solo se leyó `api.ts` para conocer la forma del DTO.
- **No probé escala ni datos extremos.** La semilla tiene 3 facturas sintéticas (`src/seed.ts:4-8`); no probé 20/100 documentos, nombres largos, estados desconocidos ni totales negativos. Las conclusiones de densidad son de lectura, no de carga.
- **No verifiqué breakpoints ni zoom real** (320/390/900/1280 px, 200%). Las propuestas indican qué medir cuando se haga.
- **No corrí comandos git** (por indicación de la tarea). Los números de línea son del archivo leído; si otro proceso lo modifica, valen los selectores y nombres de función citados.
