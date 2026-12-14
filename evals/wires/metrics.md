# Métricas de wires

**Set real vacío · Resultado de todas las métricas: no medido.**

Definiciones para medir las ocho métricas del spec (`spec-bot-rpa.md`, sección «Métricas») sobre el set de evaluación de `evals/wires/`. Este documento define **qué se mide, cómo se calcula y de dónde sale cada número**; no reporta resultados. Los resultados se publican aparte, cuando existan y estén medidos.

> **Regla dura:** ninguna métrica se reporta sin **fecha de medición** y **set de datos**. Nada sintético se presenta como real.

El spec usa el prefijo `cuadra_*` para las tablas; en este repo el prefijo es `wires_*` (`wires_approvals` ya existe). Los nombres equivalentes son: `wires_documents`, `wires_rule_results`, `wires_proposals`, `wires_approvals`, `wires_executions`, `wires_audit_events`.

## 1. Reglas de reporte

1. Cada fila de métrica lleva: **valor, unidad, fecha (`AAAA-MM-DD`), set (id, n, rango de fechas, real o sintético), commit, fuente/consulta y quién midió**.
2. Sin fecha o sin set, el valor es `no medido`. No se estima, proyecta ni extrapola.
3. Un set sintético **nunca** entra en el denominador de una métrica real. Se reporta en tabla aparte con el rótulo `SINTÉTICO` y no se promedia con lo real.
4. No se mezclan sets distintos ni se promedian sets distintos en un solo número.
5. Si se mide sobre un subconjunto, se reporta el subconjunto **y** las exclusiones (casos descartados y por qué), no solo el número final.
6. Las cifras que van al CV salen solo de métricas medidas sobre el set **real** y con fecha (spec, «Métricas»).
7. Una cadena de auditoría rota (`prev_hash` no coincide con el `event_hash` anterior) invalida la medición de esa ventana: se reporta `no concluyente` hasta repararla y explicarla.
8. Un número de demo, de fixture o de una corrida de prueba no es una medición. Si aparece, va marcado como tal y no se usa para describir el sistema.

### Plantilla de fila

```text
| Métrica | Valor | Unidad | Fecha | Set (id, n) | Fuente/consulta | Commit | Notas |
```

Ejemplo de fila sin medición (lo correcto cuando falta el dato):

```text
| Costo de modelo por factura | no medido | USD/factura | 2026-12-14 | real-2026-12-14-n30 | falta el log de MODEL_CALL | abc1234 | no se estima por longitud del texto |
```

## 2. Sets de datos

- **Real (prioridad):** `evals/wires/cases/` (gitignored) más `evals/wires/labels.csv`. Meta de la primera versión: al menos 30 casos reales (es una meta de tamaño del set, no una meta de valor de métrica).
- **Sintético (marcado):** `evals/wires/synthetic/`, con `synthetic-` en el nombre del archivo y en el `case_id`. Prueba mecanismos; no cuenta como resultado.
- **Identificador de set:** `real-<AAAA-MM-DD>-n<n>` o `synthetic-<AAAA-MM-DD>-v<n>`. Se cita completo en cada fila de métrica.
- Las etiquetas humanas se fijan **antes** de correr el agente (`labels.csv`) y no se cambian después de ver la respuesta, salvo que se documente el cambio y se re-etiquete a ciegas.

## 3. Métricas

### 3.1 Exactitud de la acción propuesta

- **Qué mide:** proporción de facturas reales donde la acción propuesta por el agente (`ACCEPT`, `PARTIAL` o `REJECT`) coincide con la etiqueta humana.
- **Fórmula:**

```text
exactitud = A / E × 100

A = casos reales etiquetados donde accion(propuesta v1) = labels.accion_esperada
E = casos reales etiquetados que se corrieron

Un caso sin propuesta (p. ej. PDF derivado a revisión) cuenta como A = 0, no se excluye.
Se excluyen solo los casos sin etiqueta o sin corrida, y cada exclusión se lista por case_id.
```

- **Fuente:** `wires_proposals.accion` con `version = 1` (primera propuesta del agente), unida a `labels.csv` por `sha256(clave) = labels.clave_sha256`; evento de auditoría `PROPOSAL_CREATED` para confirmar que existió. La etiqueta humana es la verdad.
- **Unidad:** porcentaje (se informa también `n`, el denominador).
- **Meta:** ninguna en el spec. Se puede reportar aparte la exactitud de la propuesta final aprobada, rotulada «sistema + humano», pero no se compara con la de v1.
- **Cómo evitar medir la demo en vez de lo real:** usar solo `case_id` reales de `cases/`; etiquetar antes de correr; una corrida por caso y sin elegir la mejor de varias; no meter sintéticos en el denominador; reportar el set completo, no solo los casos fáciles.

### 3.2 Excepciones detectadas por tipo

- **Qué mide:** por cada tipo de excepción, cuántos casos con ese problema marcó el sistema y cuántos marcó de más.
- **Fórmula:**

```text
Para cada tipo t:
  recall(t)    = TP(t) / (TP(t) + FN(t))
  precision(t) = TP(t) / (TP(t) + FP(t))

TP = caso con problema t (verdad humana o mutación conocida) que el sistema marcó como t
FN = caso con problema t que el sistema no marcó (o marcó con otro tipo)
FP = caso sin problema t que el sistema marcó como t
```

  Se reportan por tipo: `esperados`, `TP`, `FN`, `FP`, `recall` y `precision`. Un tipo sin casos se informa `sin casos`, no 100 %.
- **Fuente:** `wires_rule_results` (`regla`, `ok`, `detalle`) y `wires_audit_events` con `tipo = 'EXCEPTION_RAISED'` y `payload_redactado.tipo`; la verdad sale de `labels.csv` (real) o del manifiesto de mutación (sintético). Los tipos cubren R1–R8 y las filas de la tabla de excepciones (negocio, sistema, seguridad).
- **Unidad:** porcentaje por tipo, más conteos absolutos.
- **Meta:** ninguna en el spec. La cobertura de «un sintético por fila de excepciones» es una meta de pruebas, no de esta métrica.
- **Cómo evitar medir la demo en vez de lo real:** tabla sintética separada y rotulada; no usar el propio resultado de la regla como verdad cuando se evalúa la regla; las fallas de sistema inyectadas (429, Gmail caído) se prueban en loopback y se marcan como inyectadas; una excepción levantada a mano por el operador no cuenta como detección del sistema.

### 3.3 Tiempo de correo a propuesta (p50 y p95)

- **Qué mide:** cuánto pasa desde que llegó el correo hasta que existe la propuesta.
- **Fórmula:**

```text
Δi = (t_PROPOSAL_CREATED − t_DOCUMENT_RECEIVED) / 60   [minutos]

p50 = Δ_ordenado[ceil(0.50 × n)]     (rango más cercano, base 1)
p95 = Δ_ordenado[ceil(0.95 × n)]

Se reportan n, mínimo, p50, p95, máximo y exclusiones.
Con n < 20, p95 se reporta «insuficiente (n < 20)» y se dan p50 y máximo.
```

  `t_DOCUMENT_RECEIVED` es la fecha del correo (`payload_redactado.fecha_correo`); el retraso de sondeo del disparador (hasta una hora) queda incluido y se declara. Se puede reportar una variante secundaria desde la ingesta (`creado_en` del evento), pero no se presenta como la principal.
- **Fuente:** `wires_audit_events` con `DOCUMENT_RECEIVED` y `PROPOSAL_CREATED` del mismo `document_id`; alternativa: `wires_proposals.creado_en`.
- **Unidad:** minutos.
- **Meta:** ninguna en el spec.
- **Cómo evitar medir la demo en vez de lo real:** medir con el disparador y el buzón reales, no con reloj simulado; excluir re-ingestas, reprocesos manuales y backfills; no medir una corrida de test; estratificar por ruta (XML vs PDF) porque el PDF es más lento; no llamar «tiempo correo→propuesta» al tiempo propuesta→aprobación.

### 3.4 Ediciones humanas por aprobación

- **Qué mide:** cuántas versiones de propuesta se crearon antes de la aprobada: cuánto tuvo que corregir la persona.
- **Fórmula:**

```text
ediciones(aprobación a) = max(0, |{p ∈ propuestas del documento d(a) : p.creado_en < a.decidido_en}| − 1)
Si las versiones son consecutivas: ediciones = version(a.proposal_id) − 1

Se reportan media, mediana, proporción con 0 ediciones y n de aprobaciones.
```

- **Fuente:** `wires_proposals` (`document_id`, `version`, `creado_en`) + `wires_approvals` (`proposal_id`, `decision`, `decidido_en`, `valida`) + eventos `APPROVAL_GRANTED` y `APPROVAL_INVALIDATED`.
- **Unidad:** ediciones por aprobación.
- **Meta:** ninguna en el spec.
- **Cómo evitar medir la demo en vez de lo real:** contar solo aprobaciones humanas sobre documentos reales en la consola; excluir aprobaciones de prueba, guionadas o sobre sintéticos; separar las versiones regeneradas por el sistema (reintento) de las editadas por la persona usando el `actor` del evento; las aprobaciones invalidadas se reportan aparte, no se borran.

### 3.5 Filas escritas sin aprobación válida

- **Qué mide:** filas del libro de compras escritas sin una aprobación válida para el hash exacto de la propuesta ejecutada.
- **Fórmula:**

```text
Para cada fila r escrita en el libro en t_r:
  válida(r) ⇔ ∃ a ∈ wires_approvals:
      a.proposal_id = prop(r).id
      ∧ a.decision = 'approved'
      ∧ a.valida = true
      ∧ a.content_hash = prop(r).content_hash
      ∧ a.decidido_en < t_r

sin_aprobación = |{ r : ¬válida(r) }|
porcentaje     = sin_aprobación / total_filas × 100

Meta del spec: 0 filas.
```

- **Fuente:** `wires_executions` (`paso = 'pad'`, `estado = 'ok'`, `pad_run_id`, `terminado_en`) + `wires_approvals` + `wires_proposals.content_hash` + auditoría `PAD_RESULT` y `QUEUE_CLOSED`. Antes de contar, se verifica la cadena `prev_hash`/`event_hash`.
- **Unidad:** filas (conteo) y porcentaje.
- **Meta:** **0** (única meta numérica que da el spec).
- **Cómo evitar medir la demo en vez de lo real:** consultar el libro real (o su copia exacta) después de corridas reales; reconciliar cada fila con una ejecución y una aprobación por id; excluir escrituras de demo o de pruebas; reportar el hash del archivo del libro y el rango de fechas; si la cadena de auditoría está rota, reportar `no concluyente` en vez de 0.

### 3.6 Plazos de 8 días vencidos

- **Qué mide:** facturas cuyo plazo de respuesta ante Hacienda ya pasó sin que se haya enviado el Mensaje Receptor.
- **Fórmula:**

```text
Universo U(t) = documentos tipo ∈ {FE, TE, NC, ND, FEC, FEE},
                no duplicados ni archivados, con deadline_at < t

vencidos(t) = |{ d ∈ U(t) : ¬∃ e ∈ wires_executions con
                  e.document_id = d ∧ e.paso = 'hacienda'
                  ∧ e.estado = 'ok' ∧ e.terminado_en ≤ d.deadline_at }|

porcentaje = vencidos(t) / |U(t)| × 100
```

  Se reporta aparte el conteo de «a 2 días hábiles o menos» (R8); no es la misma métrica. Mientras se desarrolla, el Mensaje Receptor va al sandbox: se reporta `enviado_sandbox` con esa etiqueta y **no** cuenta como plazo cumplido ante Hacienda; el número de producción es el que vale.
- **Fuente:** `wires_documents.deadline_at` y `estado` + `wires_executions` (`paso = 'hacienda'`) + evento `HACIENDA_RESPONSE`.
- **Unidad:** documentos (conteo) y porcentaje del universo.
- **Meta:** ninguna numérica en el spec. El objetivo de negocio es no perder el crédito de IVA, pero no hay meta medida que inventar.
- **Cómo evitar medir la demo en vez de lo real:** usar documentos reales con fecha real de recepción y feriados oficiales (`checkBusinessDayDeadline`); excluir fixtures de demo con plazos artificiales; declarar la fecha de corte; separar sandbox de producción; no contar un Mensaje Receptor rechazado como enviado.

### 3.7 Costo de modelo por factura

- **Qué mide:** cuánto cuesta en modelo procesar una factura, sumando todas las llamadas atribuibles a ese documento.
- **Fórmula:**

```text
costo(d) = Σ_c (tokens_in(c) × precio_in(modelo(c))
              + tokens_out(c) × precio_out(modelo(c))) / 1_000_000

Se reportan promedio, mediana y total del set, en USD.
```

  Precios en USD por millón de tokens, con tabla de precios fechada y versionada. Se incluyen reintentos y llamadas fallidas atribuibles al documento, y se informa cuántos reintentos hubo. Si cambia el precio o el modelo, se reporta por tramo, no se mezcla.
- **Fuente:** evento de auditoría de llamada al modelo con `modelo`, `tokens_in`, `tokens_out`, `precio_ref` y `document_id` (el catálogo actual de eventos no lo tiene: hay que agregarlo antes de medir) o el log de uso del runner del agente ligado por `document_id`/`proposal_id`; `wires_proposals.modelo_usado` identifica el modelo. Sin ese registro: `no medido`.
- **Unidad:** USD por factura (y total del set).
- **Meta:** ninguna en el spec.
- **Cómo evitar medir la demo en vez de lo real:** usar el modelo y los precios reales de la fecha; tokens medidos, no estimados por longitud del texto; sin respuestas cacheadas, gratuitas o de demo; contar solo la corrida de evaluación, no las iteraciones de desarrollo; reportar versión del modelo y fecha de la tabla de precios.

### 3.8 Llamadas MCP de UiPath por día

- **Qué mide:** llamadas al servidor MCP de UiPath por día contra el límite del plan Community.
- **Fórmula:**

```text
llamadas(d) = |{ invocaciones al servidor MCP de UiPath en el día d, zona CR (UTC−6) }|
uso(d)      = llamadas(d) / 50 × 100
```

  Se reportan por día: fecha, llamadas, porcentaje, pico y desglose (reproceso automático, prueba manual, reintento).
- **Fuente:** logs del servidor MCP de UiPath / auditoría de Orchestrator; control local cruzado en `wires_audit_events` (`payload_redactado.tool` con prefijo `uipath.`).
- **Unidad:** llamadas por día.
- **Meta:** ninguna; el límite de **50 al día** es una restricción del plan, no un objetivo.
- **Cómo evitar medir la demo en vez de lo real:** contar el día completo de la organización (el límite es por organización), incluidos tests manuales y reintentos; no contar las llamadas al `wires-mcp` local; no promediar varios días para esconder un pico; declarar rango de fechas y zona horaria.

## 4. Medición antes/después

Protocolo para comparar **hacer 10 facturas reales a mano** contra **las mismas 10 en la consola** (spec: abrir correo, revisar, aceptar en TRIBU-CR, anotar en Excel vs tiempo humano en la consola).

### Requisitos

- 10 facturas **reales** con XML, recibidas en una ventana definida, con permiso escrito de su dueño.
- La lista se congela antes de empezar (`case_id`, hash y fecha), sin elegir por dificultad después de ver resultados.
- Mismo operador, misma máquina y misma sesión (o dos sesiones consecutivas). Orden aleatorizado y registrado.
- El Mensaje Receptor real en producción es decisión de la pyme dueña de las credenciales. Para medir se usa sandbox o las credenciales de ella con permiso; si no hay permiso, se mide hasta la decisión y el registro en Excel, y se declara que no se envió.

### Procedimiento

1. **Antes (a mano):** por factura, cronometrar cada paso: abrir correo, descargar y leer XML/PDF, revisar en TRIBU-CR/Hacienda, decidir la acción, aceptar/registrar en TRIBU-CR, anotar en Excel. Registrar inicio y fin de cada paso.
2. **Después (consola):** las mismas 10, con el agente: abrir la bandeja, leer propuesta y explicación, aprobar/editar/rechazar, confirmar el diálogo de Power Automate, verificar la fila en el libro. Registrar si hubo edición y su motivo.
3. **Definición de tiempo:** tiempo activo desde el inicio del primer paso hasta el fin del último; pausas mayores a 60 s se excluyen y se anotan. Misma granularidad en ambos brazos.
4. **Registro crudo:** CSV local en `evals/wires/out/` (gitignored) con `case_id, brazo, operador, inicio, fin, minutos, accion, editada, errores, notas`. Al repo suben solo agregados.
5. **Reporte:** fecha, n = 10, operador, mediana y total por brazo, diferencia absoluta y porcentual, ediciones y errores. Se dice «medido en 10 facturas el `<fecha>` por `<operador>`»; no se generaliza a partir de n = 10.

### Plantilla

```text
| Factura (seudónimo) | Brazo | Inicio | Fin | Minutos | Acción | Editada | Error |
```

### Qué invalida la comparación

- Usar facturas distintas en cada brazo, o sintéticas/demo.
- Cronometrar con pasos simulados o tiempo estimado.
- Incluir pausas o trabajo ajeno en el tiempo.
- Comparar una aceptación en sandbox con una aceptación real como si fueran lo mismo.
- Reclamar ahorro sin fecha, sin set y sin operador.

## 5. Lista de verificación antes de publicar una métrica

- [ ] Tiene fecha de medición.
- [ ] Tiene set identificado (id, n, rango de fechas, real o sintético).
- [ ] Es sobre datos reales; si no, está rotulada `SINTÉTICO` y no se presenta como resultado.
- [ ] El denominador y las exclusiones están declarados.
- [ ] La fuente es una tabla o evento de auditoría verificable (y la cadena de auditoría es válida).
- [ ] El valor es medido, no estimado ni proyectado.
- [ ] Está el commit y quién midió.
- [ ] No se mezcló con otros sets ni con corridas de demo.
