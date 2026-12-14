# 05 · Microcopy de la consola (es-CR)

- **Repo:** `wires` (`C:\Users\solan\Documents\Personal\Hacks\wires`).
- **Tarea:** revisión de solo lectura de la copy de la consola; este informe es el único archivo escrito en el repo.
- **Foco:** mensajes de error, confirmación de aprobación, advertencia de invalidación al editar y plazo vencido; claridad, tono es-CR y no prometer más de lo que el sistema hace.
- **Método:** lectura completa de `apps/wires-console/public/index.html` (HTML + JS inline), de la API de la consola (`api.ts`, `http-utils.ts`, `server.ts`), de la compuerta (`packages/approval-gate/src/gate.ts`) y del cálculo de plazo (`packages/wires-core/src/deadline.ts`), más una sonda ejecutada con `tsx` desde `C:\Users\solan\AppData\Local\Temp\opencode\` (fuera del repo) contra el runtime sembrado real. Las salidas de la sonda se citan como «sonda».
- **Corte:** `index.html` tenía SHA-256 `407D8C836F42…` y 1999 líneas al leerlo; `api.ts` `0C213612FC6B…`; `http-utils.ts` `2B5C99B6245A…`; `server.ts` `F05409189807…`; `gate.ts` `849C643BE393…`; `deadline.ts` `6DDF1BF50E13…`. Otro proceso estaba modificando el árbol (`server.ts` cambió durante la revisión y se volvió a leer), así que cada evidencia cita también el símbolo o la función, no solo el número de línea.

## Contexto

La consola es la cara donde una persona de la pyme (dueña, contadora o quien lleve las facturas) decide sobre una propuesta: aprobarla, editarla o rechazarla. Todo el valor del producto depende de que esa persona entienda **qué está aprobando**, **qué pasa después** y **qué se pierde si no decide a tiempo**. La copy no es decoración: es la interfaz entre una decisión humana y un acto con efecto fiscal.

**Qué hace la consola en este corte.** Solo lista documentos pendientes, registra decisiones y ediciones, y expone auditoría e ingesta (`server.ts`, rutas). No tiene ruta para enviar el Mensaje Receptor a Hacienda ni para lanzar Power Automate. El runtime es una demo local sembrada con tres facturas sintéticas y estado en memoria (`seed.ts:22-30`). Por eso la copy no debe dar a entender que aprobar ya responde ante Hacienda, ni que el registro en el libro ya ocurrió.

**Quién la lee.** No es una persona desarrolladora. Es alguien que conoce de facturas y de Hacienda, pero no necesariamente sabe qué es un hash, una compuerta o un `approvalId`. La jerga técnica tiene que explicarse una vez y después mantenerse.

**Dónde vive la copy.** Casi toda está inline en el `<script>` de `index.html` (mensajes de estado, errores, avisos y botones). Los textos de error también nacen en la API (`api.ts`, `http-utils.ts`) y en la compuerta (`gate.ts`). Esa dispersión ya produjo un desajuste real: la UI espera códigos que la API no emite (M1).

**Qué se espera de la copy.** Tres partes por mensaje: qué pasó, qué significa y qué hacer. Y una regla dura: no afirmar un resultado que no ocurrió (aceptación de Hacienda, envío, escritura en el libro) ni una exactitud legal que el cálculo no garantiza.

**Lo que ya está bien.**

- `lang="es-CR"` (`index.html:2`), fechas y montos con `Intl` en `es-CR` y zona `America/Costa_Rica` (`index.html:848-873`).
- La UI usa usted de forma consistente ("Actualice", "Escriba", "Seleccione", "revise") y usa "acá", natural en Costa Rica.
- Pluralización correcta: `1 factura` / `N facturas` (`index.html:1226`), `1 regla en rojo` / `N reglas en rojo` (`index.html:1171`), `1 día hábil` / `N días hábiles` (`index.html:965-975`).
- Los errores de campo se conectan con `aria-describedby` (`index.html:1533, 1557, 1636, 1647`) y los banners usan `role="alert"` / `status` (`index.html:1283`) con una región `aria-live` (`index.html:802`).
- La intención de los avisos de aprobación e invalidación existe (`index.html:1522, 1613`), y el mensaje de edición guardada dice explícitamente que hay que revisar el hash nuevo (`index.html:1934`).
- No se afirma en ningún lado que Hacienda haya aceptado la factura. Tampoco se aclara que no: ese es justamente el problema de M3.

## Resumen priorizado

| ID | Dónde | Hallazgo | Prioridad |
| --- | --- | --- | --- |
| M1 | Errores de UI/API | Los errores visibles son códigos internos y el mapa de mensajes no coincide con la API | Media |
| M2 | Plazo vencido | Una factura vencida se ve y se aprueba igual que una vigente; la consecuencia no está escrita | **Alta** |
| M3 | Aprobación | La confirmación no dice qué se aprobó ni qué no pasó; «Aprobada» se puede leer como aceptada por Hacienda | **Alta** |
| M4 | Bandeja | «Por vencer» incluye las vencidas | Media |
| M5 | Plazo | Etiquetas contradictorias o ambiguas («Días hábiles restantes» con texto de vencido; «Sin plazo») | Media |
| M6 | Plazo | Se presenta como exacto, pero la base legal, el feriado y la hora del vencimiento no están confirmados | Media |
| M7 | Invalidación | Los avisos son incondicionales e incompletos: editar, rechazar y volver a aprobar anulan la aprobación | Media |
| M8 | Decisión | Aprobar y rechazar no piden confirmación; «Rechazar» no dice su alcance | Media |
| M9 | Reglas | Los detalles de las reglas se muestran crudos (enums con guion bajo, errores de sistema) | Media |
| M10 | Red / carga | Los mensajes de conexión y de respuesta inesperada hablan en jerga de desarrollador | Media |
| M11 | Glosario | Jerga sin explicar: hash, actor, compuerta, approvalId, SHA-256 | Baja |
| M12 | Estilo | Inconsistencia de trato y formato entre UI, CLI y mensajes del servidor | Baja |

## Hallazgos

### M1 · Los errores visibles son códigos internos y el mapa de mensajes no coincide con la API

**Prioridad: Media. Tipo: claridad / copy de error.**

La consola tiene una tabla `ERROR_HINTS` para traducir errores, pero sus claves no son las que la API devuelve en esos casos. La API emite otros códigos. Además, `errorFromBody` elige `body.error` (el código) antes que `body.message` (la frase), así que descarta el único texto en español que manda el servidor. Resultado: el banner rojo muestra `ERR_ACTOR_REQUIRED`, `ERR_GATE_SUPERSEDED_PROPOSAL`, `ERR_PROPOSAL_NOT_FOUND`, `ERR_VALIDATION` o `ERR_INTERNAL`.

**Evidencia.**

- `index.html:826-830`: claves `ERR_GATE_ACTOR_REQUIRED`, `ERR_GATE_JUSTIFICATION_REQUIRED`, `ERR_GATE_PROPOSAL_NOT_FOUND`.
- `api.ts:108` (`ERR_ACTOR_REQUIRED`), `api.ts:113-115` (`ERR_JUSTIFICATION_REQUIRED`), `api.ts:203` (`ERR_PROPOSAL_NOT_FOUND`), `api.ts:210-216` (`ERR_GATE_SUPERSEDED_PROPOSAL`, `ERR_GATE_PROPOSAL_TAMPERED`), `api.ts:218` (`ERR_INTERNAL`).
- `index.html:1065-1077`: el orden es `body.error`, `body.message`, `body.detail`.
- `index.html:1079-1083`: si no hay pista, devuelve el texto crudo; si la hay, igual le pega el código entre paréntesis.
- Sonda:

```text
decide actor vacío -> status=400 code=ERR_ACTOR_REQUIRED message="actor obligatorio"
decide sobre versión vieja -> status=409 code=ERR_GATE_SUPERSEDED_PROPOSAL message="ERR_GATE_SUPERSEDED_PROPOSAL"
edit propuesta inexistente -> status=404 code=ERR_PROPOSAL_NOT_FOUND message="propuesta inexistente"
```

**Qué pierde la persona.** No sabe si el error se arregla cambiando un dato, actualizando la bandeja o llamando a soporte. El caso más delicado es el 409: significa que otra pestaña o persona ya creó una versión nueva; hay que actualizar y volver a revisar, no insistir con la vieja.

**Propuesta.** Un catálogo compartido `código -> { mensaje, acción, tono }`. La UI muestra el mensaje y la acción, nunca el `ERR_*` como texto principal; el código queda en un «Detalle técnico» copiable o en el log. Ver el catálogo de reemplazos más abajo.

### M2 · Una factura con plazo vencido se ve y se aprueba igual que una vigente; la consecuencia no está escrita en ninguna parte

**Prioridad: Alta. Tipo: riesgo fiscal / copy faltante.**

La consola etiqueta el vencimiento («Vencida», «Plazo vencido hace N días hábiles»), pero no cambia el mensaje ni la acción: sigue mostrando el formulario normal con «Aprobar» como botón principal. En toda la página no aparecen las palabras «Hacienda», «IVA» ni «Mensaje Receptor»; la persona nunca lee para qué es el plazo ni qué se pierde si vence.

**Evidencia.**

- `index.html:954-977` (`plazoInfo`): solo etiquetas; no hay consecuencia ni siguiente paso.
- `index.html:1228`: la vencida comparte grupo con las urgentes («Por vencer · 2 días hábiles o menos»).
- `index.html:1342-1343`: «Plazo límite» y «Días hábiles restantes», sin ayuda.
- `index.html:1498-1599` (`decisionSection`): no hay rama por plazo vencido; los botones se renderizan siempre (`index.html:1577-1592`).
- `index.html:1836`: el mensaje de éxito de aprobación no menciona el plazo.
- `gate.ts:190-235`: `check` no mira el plazo; aprobar una vencida es posible.
- `runbook.md:58-61`: «registrar el documento sin Mensaje Receptor, avisar que se perdió el crédito de IVA y el gasto deducible… No mandar un Mensaje Receptor fuera de plazo».
- `proceso.md:52-56`: el vigilante prioriza a 2 días hábiles o menos; si vence, «la pyme pierde el crédito de IVA y el gasto deducible».

**Qué pierde la persona.** Puede aprobar una factura vencida y creer que quedó atendida, cuando lo que corresponde es registrarla sin Mensaje Receptor, avisar de la pérdida y hablar con el contador. Es la promesa central del producto invisible en el momento exacto de decidir.

**Propuesta.** Un bloque de plazo vencido en el detalle y en la zona de decisión, con consecuencia y siguiente paso; cambiar la acción principal; pedir confirmación explícita si se decide igual. Texto base:

> **El plazo para responder a Hacienda venció el 10 dic 2026.**
> Si no se envió el Mensaje Receptor a tiempo, se pierde el crédito de IVA y el gasto deducible.
> No se debe enviar un Mensaje Receptor fuera de plazo. Registre la factura y consulte con su contador.
> [Registrar sin Mensaje Receptor] [Editar] [Rechazar propuesta]

La etiqueta corta «Vencida» debería ser «Plazo vencido» (una factura no «vence»; vence el plazo para responder).

### M3 · La confirmación de aprobación no dice qué se aprobó ni qué no pasó, y «Aprobada» se puede leer como aceptada por Hacienda

**Prioridad: Alta. Tipo: promesa ambigua / estado.**

El mensaje de éxito dice «Propuesta aprobada para el hash actual. approvalId: …». No dice quién aprobó, qué versión, ni que la aprobación es de la compuerta y no una aceptación ante Hacienda. El `approvalId` es un identificador interno sin explicación. Además, el chip «Aprobada» aparece en la bandeja, en el encabezado y en la propuesta, y puede leerse como «la factura fue aceptada». Después de un rechazo, la propuesta muestra «No aprobada» y la bandeja «Con propuesta»; ambos son indistinguibles de «nunca se decidió» o «se anuló por edición».

**Evidencia.**

- `index.html:1836-1838`: mensaje de éxito de aprobación y de rechazo.
- `index.html:1174, 1322, 1409-1410`: chips «Aprobada» / «No aprobada».
- `index.html:1522`: el aviso de aprobación vigente solo habla de editar.
- `index.html:1574-1594`: «Aprobar» sigue habilitado después de aprobar; volver a aprobar reemplaza la aprobación anterior (`gate.ts:170-181`), sin que la copy lo diga.
- `index.html:1567`: «Queda registrada con la decisión» sugiere permanencia; el runtime de la consola es en memoria (`seed.ts:22-30`) y el README marca la persistencia Postgres en runtime como no implementada.

**Qué pierde la persona.** Puede creer que ya respondió ante Hacienda, aprobar dos veces sin saber que la segunda reemplaza la primera, o no entender por qué el estado cambió a «No aprobada» después de editar.

**Propuesta.** Un recibo con alcance y no-acciones, vocabulario de estado distinto y copy condicional:

> **Aprobación registrada**
> Versión v2 · huella `2132c115…` · Ana · 14 dic 2026, 10:32
> Esta aprobación habilita la propuesta en la compuerta. No se envió nada a Hacienda ni se escribió en el libro de compras.
> Referencia: `8befb413-…`

Chips posibles: «Aprobación vigente», «Rechazada», «Sin decisión», «Aprobación anulada». Para distinguirlas hace falta que la API devuelva algo más que el booleano `aprobada` (`api.ts:40-41, 77`): hoy la UI no puede saber si fue rechazada o anulada.

### M4 · «Por vencer» incluye las vencidas

**Prioridad: Media. Tipo: contradicción de copy.**

`plazoInfo` marca como urgente todo plazo negativo, y `renderInbox` usa la misma marca para el grupo y para el contador. Una factura vencida aparece bajo «Por vencer · 2 días hábiles o menos» y se cuenta como «por vencer», aunque su propio badge diga «Vencida».

**Evidencia.** `index.html:959-966` (`days < 0` devuelve `urgent: true`), `index.html:1221-1222` (filtro por `urgent`), `index.html:1226` (contador «N por vencer»), `index.html:1228` (título del grupo).

**Qué pierde la persona.** La urgencia tapa el hecho de que ya es tarde; el grupo mezcla dos acciones distintas (apurar vs. registrar y avisar).

**Propuesta.** Tres grupos: «Plazo vencido», «Por vencer (2 días hábiles o menos)» y «Resto de la bandeja»; contador «3 facturas · 1 vencida · 1 por vencer».

### M5 · Etiquetas de plazo contradictorias o ambiguas

**Prioridad: Media. Tipo: etiqueta incorrecta.**

El detalle usa la etiqueta fija «Días hábiles restantes» y debajo puede mostrar «Plazo vencido hace 2 días hábiles»: la etiqueta dice que quedan y el valor dice que ya no. «Sin plazo» (corto) y «Sin plazo calculado» (largo) tampoco aclaran si es que no hay fecha o que no se pudo calcular.

**Evidencia.** `index.html:1343` (etiqueta fija), `index.html:965` (texto de vencido), `index.html:957` («Sin plazo» / «Sin plazo calculado»).

**Propuesta.** Etiqueta dinámica «Estado del plazo» o «Plazo para responder», con valores «Vence hoy», «Quedan N días hábiles», «Venció el 10 dic 2026 (hace N días hábiles)» y «Sin plazo calculado: revise la fecha de emisión». Mejor una fecha absoluta que solo un número relativo.

### M6 · El plazo se presenta como exacto, pero la base legal, el feriado y la hora del vencimiento no están confirmados

**Prioridad: Media. Tipo: precisión legal percibida.**

La UI dice «Plazo límite» y muestra una fecha y hora. Pero: (a) el plazo se guarda a medianoche de Costa Rica y la UI dice «Vence hoy» durante todo el día, aunque la hora mostrada ya haya pasado; (b) el calendario de feriados es aproximado; (c) los documentos del repo no coinciden sobre la regla legal.

**Evidencia.**

- `deadline.ts:36-39` y `deadline.ts:124-130`: el vencimiento se calcula como medianoche CR del día hábil. La sonda mostró `deadlineAt: "2026-12-23T06:00:00.000Z"` (23 dic, 12:00 a.m. CR).
- `index.html:968` («Vence hoy») y `deadline.ts:136-146` (`businessDaysRemaining` devuelve 0 el mismo día civil, sin mirar la hora).
- `index.html:1342` muestra «Plazo límite» con `fmtDateTime`, o sea con la hora.
- `deadline.ts:168-181`: los feriados son «aproximados»; el calendario oficial de Hacienda manda.
- `proceso.md:54` y el spec dicen «8 días hábiles del mes siguiente»; `deadline.ts:124-130` calcula 8 días hábiles desde la fecha de emisión.

**Qué pierde la persona.** Puede confiar en una fecha que no es la legal, o creer que tiene hasta el final del día cuando el dato guardado es medianoche.

**Propuesta.** Antes de afirmar exactitud: definir si el plazo vence al final del día hábil CR, corregir o confirmar la regla legal y actualizar feriados. Mientras tanto, decir «Plazo estimado» con una ayuda «Confirme la fecha con su contador». No escribir «Plazo límite» ni la regla de los 8 días en la UI hasta que el cálculo coincida con la regla documentada.

### M7 · Los avisos de invalidación son incondicionales e incompletos: editar, rechazar y volver a aprobar anulan la aprobación vigente

**Prioridad: Media. Tipo: copy engañoso por omisión.**

El aviso de edición dice siempre «la aprobación anterior queda invalidada», aunque no exista ninguna aprobación. Y el aviso de aprobación vigente solo menciona editar, pero rechazar o volver a aprobar también reemplazan la aprobación (`gate.decide` invalida antes de guardar). No hay confirmación al guardar una edición que anula una aprobación.

**Evidencia.** `index.html:1613` (aviso incondicional), `index.html:1522` (solo edición), `index.html:1934` (mensaje de éxito incondicional), `gate.ts:140-141` (editar invalida) y `gate.ts:170-181` (decidir invalida).

**Qué pierde la persona.** Puede perder una aprobación sin darse cuenta, o desconfiar del aviso porque grita «invalidada» cuando no había nada que invalidar.

**Propuesta.** Copy condicional:

- Con aprobación vigente: «Esta versión tiene una aprobación vigente. Si guarda, se crea la versión vN+1 con otra huella y la aprobación se anula: tendrá que aprobar de nuevo.»
- Sin aprobación: «Al guardar se crea la versión vN+1 con otra huella. Revise el resumen antes de aprobar.»
- Antes de rechazar o volver a aprobar: «Rechazar reemplaza la aprobación vigente por un rechazo» / «Ya aprobó esta versión. Aprobar de nuevo reemplaza la aprobación anterior».

### M8 · Aprobar y rechazar no piden confirmación; «Rechazar» no dice qué alcance tiene

**Prioridad: Media. Tipo: interacción + copy.**

Los botones llaman a `decide` directamente. La única validación previa es de campos (actor y justificación). No hay un resumen de lo que se va a decidir, y «Rechazar» es igual de irreversible que aprobar pero está pintado como acción destructiva sin explicación.

**Evidencia.** `index.html:1577` (Aprobar), `index.html:1592` (Rechazar), `index.html:1794-1806` (validación de campos), sin diálogo ni segundo paso.

**Propuesta.** Una confirmación informativa, no un «¿Está seguro?» genérico:

> **Va a aprobar la propuesta v2 de Ferretería Los Patitos S.A.**
> Monto: ₡125.400,00 · Acción: Aceptar · Cuenta: 6-1-01
> La aprobación queda atada a la huella `2132c115…`.
> Todavía no se envía a Hacienda.
> [Sí, aprobar la propuesta] [Volver]

Para rechazar, decir qué pasa: «La propuesta queda rechazada y no se enviará a Hacienda desde esta consola».

### M9 · Los detalles de las reglas se muestran crudos: enums con guion bajo y errores de sistema

**Prioridad: Media. Tipo: texto interno expuesto.**

La sección de reglas imprime `rule.detalle` tal cual. Ese campo lo escriben las reglas con enums internos y, a veces, con el mensaje de una excepción. En la demo, R6 puede mostrar «Hacienda: aceptada (simulador offline)»; si Hacienda no encuentra el comprobante, «Hacienda: no_encontrada»; si una regla revienta, «error de sistema: …».

**Evidencia.** `index.html:1387` (se imprime el detalle), `r6-hacienda-status.ts:9` (enum `no_encontrada`), `offline-runtime.ts:114` («simulador offline»), `rules/index.ts:44` («error de sistema: …»), `r5-totals.ts:98` («monto inválido: …»).

**Qué pierde la persona.** Lee vocabulario de programador mezclado con el suyo y no puede distinguir un dato del simulador de uno real.

**Propuesta.** Separar `detalleHumano` de `detalleTecnico`: la UI muestra el primero y guarda el segundo en «Detalle técnico» o en la bitácora. Traducir el enum de Hacienda («no encontrada», «rechazada», «error de consulta») y nunca imprimir el mensaje crudo de una excepción en la cara del usuario.

### M10 · Los mensajes de conexión y de respuesta inesperada hablan en jerga de desarrollador

**Prioridad: Media. Tipo: claridad en error de carga.**

«No se pudo contactar al servidor. Verifique que la consola esté servida por wires y que la API responda» y «Respuesta inesperada del servidor: falta el arreglo documents» no le dicen nada a una persona de pyme. «Servida por wires», «API» y «arreglo documents» son términos de quien construye, no de quien usa.

**Evidencia.** `index.html:1087` (mensaje de red), `index.html:1967` (respuesta inesperada), `index.html:1075-1076` (fallback con `statusText` en inglés, por ejemplo «403 Forbidden»).

**Propuesta.** «No se pudo conectar con la consola local. Verifique que el programa esté abierto y vuelva a intentar» y «La consola recibió una respuesta incompleta. Actualice la bandeja; si el problema sigue, avise a soporte». El detalle técnico va al log.

### M11 · Jerga sin explicar: hash, actor, compuerta, approvalId, SHA-256

**Prioridad: Baja. Tipo: glosario.**

«Hash», «actor», «compuerta», «approvalId» y «SHA-256» aparecen sin definición en el pie, la propuesta, el formulario y el recibo. Son centrales para la promesa («la aprobación vale para el contenido exacto»), así que explicarlos una vez mejora la confianza.

**Evidencia.** `index.html:799` (pie), `index.html:1444` («Hash del contenido (SHA-256)»), `index.html:1522` (compuerta), `index.html:1544-1546` («Actor» / «Persona que toma la decisión»), `index.html:1836` («approvalId»).

**Propuesta.** «Huella del contenido (hash SHA-256): identifica exactamente lo que va a aprobar; si algo cambia, la huella cambia.» «Quién decide (nombre o usuario)» en vez de «Actor». «Paso de aprobación» o una explicación de una línea para «compuerta». «Referencia de la aprobación» en vez de «approvalId».

### M12 · Inconsistencia de trato y estilo entre la UI, el CLI y los mensajes del servidor

**Prioridad: Baja. Tipo: tono / consistencia.**

La UI eligió usted; el CLI usa voseo («Usá»). Los mensajes del servidor mezclan minúscula inicial, nombres de campo en inglés y códigos. En conjunto, el producto cambia de registro según por dónde entre la persona.

**Evidencia.** `cli.ts:47` («Usá "demo", "serve" o "ingest"»), `api.ts:108` («actor obligatorio»), `api.ts:203` («propuesta inexistente»), `http-utils.ts:44` («JSON inválido»), `http-utils.ts:76` («Host no permitido»), `http-utils.ts:86` («Origin no permitido»).

**Propuesta.** Una guía breve: es-CR, usted, mayúscula inicial y punto en oraciones, sin punto en etiquetas, un término por concepto. Los mensajes del servidor pueden ser técnicos, pero no son la copy del usuario: la UI los traduce. En el CLI, «Use» o una forma neutral.

**Menores (latentes).** `estadoLabel` (`index.html:908-926`) no traduce `ERROR`, `RECIBIDO` ni `EJECUTADO`; hoy no se ven porque `listPending` solo devuelve `EN_REVISION` y `EXCEPCION` (`memory.ts:27-35`), pero aparecerían si se amplía la bandeja. El chip de `ERROR` quedaría gris neutro (`index.html:928-936`).

## Riesgos

- **Falsa sensación de cumplimiento fiscal (M2, M3).** La persona ve «Aprobada» y no lee en ningún lado «esto no se envió a Hacienda». Deja de atender la factura, vence el plazo y se pierde el crédito de IVA y el gasto deducible. Es el riesgo más caro y el que más depende de la copy.
- **Aprobar una vencida (M2).** La compuerta la acepta; el recibo no menciona el plazo; la persona puede creer que el Mensaje Receptor se envió.
- **Decisiones pisadas entre pestañas o personas (M1, M7, M8).** El 409 se muestra como código; la aprobación anterior se reemplaza sin aviso; no hay confirmación.
- **Confianza en una fecha legal no confirmada (M6).** «Plazo límite» con feriados aproximados y dos reglas distintas en los documentos puede producir una fecha equivocada con apariencia de certeza.
- **Promesas de persistencia o ejecución inexistentes (M3, M7).** «Queda registrada» y «aprobada» pueden prometer más que lo que la demo en memoria y la ausencia de ruta de ejecución sostienen.
- **Exclusión del usuario real por jerga (M9-M12).** Una pyme o un contador no debería aprender el vocabulario interno para poder decidir.
- **La copy no puede suplir datos que la API no expone (M3).** Si se promete distinguir «rechazada» de «anulada», el DTO tiene que traerlo; si no, la copy debe ser honesta sobre esa ambigüedad.

## Propuestas

### Principios

1. **Tres partes por mensaje:** qué pasó, qué significa, qué hacer. Ejemplo: «La propuesta fue reemplazada por una versión nueva. Su aprobación anterior ya no aplica. Actualice la bandeja y revise la versión vigente.»
2. **Nombrar el alcance, no solo el hecho:** «aprobación registrada en la compuerta», no «aprobada»; «no se envió a Hacienda», «no se escribió en el libro».
3. **Usted y es-CR también en el CLI y en los mensajes del servidor.** «Acá» está bien; evitar «ordenador» y usar «vale» solo con el sentido costarricense de «OK».
4. **Un término por concepto:** propuesta, aprobación, decisión, acción (Aceptar / Aceptar parcial / Rechazar), ejecución, envío, huella. No usar «aprobada» para la factura ni para Hacienda.
5. **No afirmar lo no verificado:** el plazo no es «límite legal» hasta que el cálculo esté confirmado; los feriados son aproximados.
6. **Condicional en vez de absoluto:** «si había una aprobación, quedó anulada»; «si el plazo venció, …».
7. **El código técnico no es texto de usuario:** va al log o a un «Detalle técnico» copiable.
8. **Reversible vs irreversible:** las acciones que anulan una aprobación o rechazan se confirman con un resumen, no con «¿Está seguro?».

### Catálogo de reemplazos

| Dónde | Hoy | Propuesta |
| --- | --- | --- |
| Error de actor | `ERR_ACTOR_REQUIRED` | «Falta indicar quién decide. Escriba su nombre o usuario.» |
| Error de justificación | `ERR_JUSTIFICATION_REQUIRED` | «La justificación es obligatoria: explique brevemente la decisión (mínimo 3 caracteres).» |
| Propuesta reemplazada | `ERR_GATE_SUPERSEDED_PROPOSAL` | «Otra persona o pestaña creó una versión nueva de esta propuesta. Actualice la bandeja y revise la versión vigente antes de decidir.» |
| Propuesta inexistente | `ERR_PROPOSAL_NOT_FOUND` | «La propuesta ya no existe. Actualice la bandeja.» |
| Validación | `ERR_VALIDATION` | «Los datos no son válidos para la compuerta. Revise la propuesta y vuelva a intentar.» |
| Error interno | `ERR_INTERNAL` | «La consola no pudo completar la operación. Vuelva a intentar; si sigue, copie la referencia técnica y avise a soporte.» |
| Error de red | «No se pudo contactar al servidor. Verifique que la consola esté servida por wires y que la API responda.» | «No se pudo conectar con la consola local. Verifique que el programa esté abierto y vuelva a intentar.» |
| Respuesta inesperada | «Respuesta inesperada del servidor: falta el arreglo documents.» | «La consola recibió una respuesta incompleta. Actualice la bandeja; si el problema sigue, avise a soporte.» |
| Éxito al aprobar | «Propuesta aprobada para el hash actual. approvalId: X.» | «Aprobación registrada para la versión vN. Esta aprobación habilita la propuesta en la compuerta; todavía no se envió nada a Hacienda. Referencia: X.» |
| Éxito al rechazar | «Propuesta rechazada. approvalId: X.» | «Rechazo registrado para la versión vN. No se enviará nada a Hacienda desde esta consola. Referencia: X.» |
| Aviso de edición con aprobación | «Al guardar se crea una versión nueva con otro hash y la aprobación anterior queda invalidada.» | «Esta versión tiene una aprobación vigente. Si guarda, se crea la versión vN+1 con otra huella y la aprobación se anula: tendrá que aprobar de nuevo.» |
| Aviso de edición sin aprobación | El mismo texto | «Al guardar se crea la versión vN+1 con otra huella. Revise el resumen antes de aprobar.» |
| Éxito al editar | «Cambios guardados (versión N). La aprobación anterior quedó invalidada; revise el nuevo hash antes de aprobar.» | «Cambios guardados en la versión N. La aprobación anterior quedó anulada; revise la nueva huella y apruebe de nuevo.» (o sin la primera frase si no había aprobación) |
| Badge de vencida | «Vencida» | «Plazo vencido» |
| Detalle de vencida | «Plazo vencido hace N días hábiles» | «El plazo venció el 10 dic 2026 (hace N días hábiles).» |
| Meta del plazo | «Días hábiles restantes» | «Estado del plazo» / «Plazo para responder» |
| Grupo de bandeja | «Por vencer · 2 días hábiles o menos» | «Por vencer (2 días hábiles o menos)», con grupo aparte «Plazo vencido» |
| Contador | «3 facturas · 1 por vencer» | «3 facturas · 1 vencida · 1 por vencer» |
| Sin plazo | «Sin plazo» | «Sin plazo calculado» |
| Chip de propuesta | «Aprobada» / «No aprobada» | «Aprobación vigente» / «Sin aprobación vigente» / «Rechazada» / «Anulada por edición» |
| Botones | «Aprobar» / «Rechazar» | «Aprobar propuesta» / «Rechazar propuesta» |
| Campo actor | «Actor *» | «Quién decide *» |
| Hint de justificación | «Mínimo 3 caracteres. Queda registrada con la decisión.» | «Explique por qué aprueba o rechaza. Mínimo 3 caracteres; se guarda con la decisión.» |
| Pie | «Una aprobación vale solo para el hash de contenido que se aprobó.» | «Una aprobación solo es válida para la huella del contenido aprobado.» |
| Etiqueta del hash | «Hash del contenido (SHA-256)» | «Huella del contenido (hash SHA-256)» |

### Cambios estructurales

- **Catálogo compartido de errores.** Un módulo `copy.ts` (consola o `core`) con `código -> { mensaje, acción, tono }`, usado por el servidor y por la UI. El servidor devuelve `code` + un `message` seguro; la UI mapea. Una prueba por código.
- **Copy condicional por estado.** `prop.aprobada` no alcanza para distinguir rechazada, anulada o sin decisión. Extender el DTO con `approvalState` (`none|approved|rejected|invalidated`) y, si se quiere un recibo honesto, `approvalDecidedAt` / `approvalActor`. Hasta entonces, no escribir copy que afirme esas distinciones.
- **Confirmación informada.** Un panel reutilizable para aprobar, rechazar y editar cuando hay aprobación vigente, con el resumen de M8.
- **Extraer y probar.** `plazoInfo`, `errorFromBody` y `friendlyError` son funciones puras dentro del IIFE inline. Moverlas a un módulo con pruebas de vitest (no hace falta framework de UI) para que el mapa de errores no vuelva a quedar obsoleto.
- **Glosario de UI.** Propuesta, aprobación, decisión, acción, ejecución, envío, huella, compuerta. Aplicarlo en todos los textos.
- **Accesibilidad de los mensajes.** Mantener `role="alert"` / `status`; tras un error de formulario, mover el foco al primer campo inválido o al alerta; no anunciar códigos crudos; el recibo ya tiene `tabindex="-1"` y puede recibir foco.
- **Plazo.** Resolver la semántica (¿vence al final del día hábil CR?) y la regla legal antes de publicar «Plazo límite»; agregar una ayuda «¿Por qué este plazo?».

### Ejemplos

#### Factura vencida

Hoy:

```text
[Vencida]  Plazo vencido hace 2 días hábiles
Días hábiles restantes: Plazo vencido hace 2 días hábiles
[Aprobar] [Editar] [Rechazar]
```

Propuesta:

```text
[Plazo vencido]
El plazo para responder a Hacienda venció el 10 dic 2026.
Si no se envió el Mensaje Receptor a tiempo, se pierde el crédito de IVA y el gasto deducible.
No se debe enviar un Mensaje Receptor fuera de plazo. Registre la factura y consulte con su contador.
[Registrar sin Mensaje Receptor] [Editar] [Rechazar propuesta]
```

#### Recibo de aprobación

Hoy:

```text
✓ Propuesta aprobada para el hash actual. approvalId: 8befb413-...
```

Propuesta:

```text
✓ Aprobación registrada
Versión v2 · huella 2132c115… · Ana · 14 dic 2026, 10:32
Esta aprobación habilita la propuesta en la compuerta. No se envió nada a Hacienda ni se escribió en el libro de compras.
Referencia: 8befb413-...
```

#### Propuesta reemplazada

Hoy:

```text
✕ ERR_GATE_SUPERSEDED_PROPOSAL
```

Propuesta:

```text
✕ Esta propuesta fue reemplazada
Otra persona o pestaña creó una versión nueva. Su aprobación anterior ya no aplica.
[Actualizar bandeja]
```

## Qué no verifiqué

- No abrí la consola en un navegador ni la probé con lector de pantalla: la evaluación de la copy es estática (HTML/JS) más una sonda de la API, no del DOM renderizado. No verifiqué orden de foco, contraste ni cómo se leen los banners en un lector.
- No corrí la suite completa ni el typecheck; no era necesario para copy. La sonda con `tsx` se ejecutó fuera del repo contra el runtime sembrado.
- No verifiqué la regla legal del plazo: `proceso.md` y el spec hablan de los 8 días hábiles del mes siguiente, y el código calcula 8 días hábiles desde la fecha de emisión. No sé cuál es la correcta; no afirmo ninguna.
- No verifiqué el calendario oficial de feriados de Hacienda: `deadline.ts` dice que es aproximado.
- No verifiqué la redacción legal exacta de la consecuencia (pérdida del crédito de IVA y del gasto deducible) contra la resolución DGT-R-063-2018; la tomo de `proceso.md`, `runbook.md` y el spec.
- No hice prueba de usabilidad con personas de pyme ni con un hablante de es-CR: las propuestas de tono son mi juicio, no una validación.
- No revisé la copy de UiPath, Power Automate, MCP, el agente ni el puente: fuera de alcance.
- No verifiqué si los estados `ERROR`, `RECIBIDO`, `APROBADO` o `EJECUTADO` llegan a la consola: hoy `listPending` solo devuelve `EN_REVISION` y `EXCEPCION` (`memory.ts:27-35`), así que la falta de traducción de esos estados es latente.
- No verifiqué la persistencia real: el runtime de la consola se siembra en memoria en cada arranque (`seed.ts:22-30`) y el README dice que la persistencia Postgres en runtime no está implementada; por eso marco «queda registrada» como promesa a revisar.
- El árbol estaba siendo modificado por otro proceso; `server.ts` cambió durante la revisión (se releyó). Los hashes del corte están arriba; cualquier cambio posterior puede mover líneas.
