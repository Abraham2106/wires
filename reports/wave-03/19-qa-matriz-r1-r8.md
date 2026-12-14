# 19 · QA: matriz real regla → caso → assert (R1–R8)

- **Repo:** `wires` (`C:\Users\solan\Documents\Personal\Hacks\wires`).
- **Tarea:** solo lectura. No edité código, no instalé nada y no toqué git; este informe es el único archivo escrito.
- **Foco:** qué caso bueno, malo y de sistema tiene realmente cada regla R1–R8 en `packages/wires-core/tests`, qué falta y qué test pasa por la razón equivocada. Contrastado con los fixtures de `evals/wires/synthetic/` y su `manifest.json`.
- **Método:** lectura de `tests/*.test.ts`, `src/rules/*.ts`, `src/ingest.ts`, `src/xml/safe-parse.ts`, `src/deadline.ts`, `src/offline-runtime.ts`, `helpers.ts` y los seis XML sintéticos. Corrí solo la suite de `wires-core` con `node_modules` ya presentes:

```text
.\node_modules\.bin\vitest.cmd run packages/wires-core/tests --reporter=verbose
→ 5 archivos, 57 tests, 57 passed (8.93 s)
```

- **Relación con olas previas:** este informe cierra la matriz que la ola 01 dejó como plan (`reports/wave-01/01-test-plan-r1-r8.md`) y amplía la tabla de "pruebas que pasan por la razón equivocada" de la ola 02 (`reports/wave-02/02-review-wires-core.md:712-728`) con el eje bueno/malo/sistema por regla.

## Hallazgos con evidencia

### 1. Matriz regla → caso → assert

Leyenda: ✅ caso real · ⚠️ caso débil, falso o vacío · ❌ ausente · n/a no aplica (regla pura, sin puerto que pueda lanzar).

| Regla | Caso bueno | Caso malo | Caso de sistema | Evidencia principal | Veredicto |
| --- | --- | --- | --- | --- | --- |
| R1 | ✅ implícito | ❌ | n/a | `rules.test.ts:23-27` (todo verde) y `rules.test.ts:29-32`: el único test con nombre R1 assertea `ok === true` sobre el baseline | Sin caso rojo. La rama mala (`r1-xml.ts:9-12`) nunca se ejecuta |
| R2 | ⚠️ fake siempre `true` | ⚠️ override sobre baseline | ❌ | `helpers.ts:29-33`, `rules.test.ts:34-37`; `synthetic-invalid-signature.xml` no lo usa ningún test | No prueba XAdES. El "malo" también pasa si el puerto lanza |
| R3 | ✅ implícito | ✅ fixture real | n/a | `rules.test.ts:39-50` con `synthetic-wrong-receptor.xml`; `ingest.test.ts:30-38` | El más sólido, pero faltan variantes (ver 4) |
| R4 | ✅ memory store | ⚠️ override / reingesta | ❌ | `rules.test.ts:52-55`; `ingest.test.ts:49-59,61-69`; `synthetic-duplicate-clave.xml` sin uso | No prueba la garantía real: índice único de Postgres (`001_init.sql:83-85`) |
| R5 | ✅ implícito | ✅ fixture real | n/a | `rules.test.ts:57-61` con `synthetic-total-mismatch.xml`; `ingest.test.ts:40-47` | Solo ejercita 1 de las 3 verificaciones de `r5-totals.ts` |
| R6 | ✅ implícito | ✅ estado `rechazada` | ✅ puerto que lanza | `rules.test.ts:63-66`; sistema en `ingest.test.ts:92-104` (`ERROR`, `reintentable`, sin persistir) | **La única regla con bueno + malo + sistema** |
| R7 | ✅ implícito | ✅ inactivo y `null` | ❌ | `rules.test.ts:68-71` | Falta sistema; sin fixture ni caso end-to-end |
| R8 | ⚠️ stub de 3 días | ✅ −1 y −2 | ❌ | `rules.test.ts:73-77`; `ingest.test.ts:106-113`; `helpers.ts:56-63` | Sin borde 0/1/2, sin integración con `deadline.ts` |

Resumen directo:

- **Solo R6 tiene caso bueno, malo y de sistema.** R2, R4, R7 y R8 no tienen caso de sistema; R1 no tiene caso malo.
- **No existe un solo caso R1 en rojo.** Ni unitario, ni de integración, ni fixture.
- Los casos malos de R2, R4, R6, R7 y R8 assertan únicamente `ok === false`, que es exactamente lo que también devuelve una excepción de sistema (ver hallazgo 2).
- Los "casos buenos" no son por regla: hay un solo test "todas en verde" (`rules.test.ts:23-27`) que sirve de caso bueno para las ocho a la vez.

### 2. Un puerto que lanza satisface casi todos los casos malos

`evaluateAllRules` atrapa cualquier excepción de una regla y devuelve `{ regla, ok: false, detalle: "error de sistema: …", sistema: true }` (`rules/index.ts:36-47`). Los tests negativos solo miran `ok`:

- R2: `rules.test.ts:36`
- R4: `rules.test.ts:54`
- R6: `rules.test.ts:65`
- R7: `rules.test.ts:69-70`
- R8: `rules.test.ts:75`

Es decir: si mañana `signatures.verify`, `duplicates.exists`, `haciendaStatus.consultStatus`, `taxpayer.lookupTaxpayer` o `deadline.businessDaysRemaining` lanzaran siempre, esos cinco tests seguirían verdes mientras el sistema clasifica todo como excepción de sistema. Ningún test asserta que en un fallo de negocio `sistema` sea `undefined`/`false`. Esto colapsa justamente la distinción negocio vs sistema que el runbook y el REFramework exigen.

### 3. Los casos de sistema existen para un solo puerto

Único camino de sistema probado: Hacienda lanza (`ingest.test.ts:92-104`), con buenos asserts (`estado ERROR`, `reintentable true`, `documentId null`, R6 con `sistema true`, no se persistió). No hay equivalente para:

- verificador de firma que lanza (R2),
- store de duplicados que lanza (R4),
- padrón de contribuyentes que lanza (R7),
- puerto de plazo o reloj que lanza (R8).

Todos esos caminos existen por el `try/catch` del runner y ninguno se ejecuta en la suite.

Además, R6 trata `estado: "error"` (un estado que el propio puerto declara válido, `ports.ts:12`) como fallo de negocio: `ok: false` sin `sistema` (`r6-hacienda-status.ts:8`). Un 429 o un error devuelto como dato, en vez de lanzado, se convierte en excepción de negocio y pierde el reintento. No hay test para `no_encontrada` ni para `error`.

### 4. Cobertura dentro de cada regla: lo que el nombre promete y el assert no mide

- **R1:** el test se llama "R1 falla si el XML no es 4.4" pero usa el baseline 4.4 y assertea `ok === true` (`rules.test.ts:29-32`). Además, en el camino público es imposible que R1 falle: `parseIncomingInvoice` ya rechaza DOCTYPE/ENTITY, namespace distinto de 4.4, clave no-50 y raíz desconocida antes de evaluar reglas (`safe-parse.ts:128-161`, `ingest.ts:54-79`), y en ese rechazo devuelve `reglas: []`. Lo único que prueba el R1 rojo son tests del parser, no de la regla: `safe-parse.test.ts:26-30`, `ingest.test.ts:71-80`, `security.test.ts:14-23`.
- **R2:** el "malo" usa `signatureValid: false` sobre el baseline (`rules.test.ts:34-37`), no el fixture que el manifest declara para R2 (`manifest.json:9-15`). No se asserta `detalle` ni que la propuesta sea `REJECT`. En todo el runtime offline R2 es siempre `true` salvo que el XML contenga el texto "firma alterada" (`offline-runtime.ts:103-111`), y ningún test ingesta el fixture de firma alterada.
- **R3:** cubre receptor distinto, pero no las dos ramas de `r3-receptor.ts:8-13` (cédula de la pyme mal configurada / receptor sin cédula válida). La equivalencia alfanumérica `3-101-A00001` ↔ `3101A00001` está probada en `packages/core/tests/cr-id.test.ts:9-11`, no a través de R3.
- **R4:** el caso malo unitario es un override del puerto (`duplicate: true`), no el fixture `synthetic-duplicate-clave.xml`; la concurrencia de `ingest.test.ts:49-59` corre dentro de un proceso con `KeyedLock` y store en memoria (`ingest.ts:50,81`). Nada ejecuta el índice único `wires_documents_tenant_clave_idx` (`001_init.sql:83-85`).
- **R5:** el fixture solo rompe `TotalComprobante`; el assert `/≠ Total/` (`rules.test.ts:60`) también matchea el mensaje "… ≠ TotalVentaNeta …" (`r5-totals.ts:49`), así que no distingue qué verificación falló. No hay caso para el chequeo por línea (`MontoTotalLinea`, `r5-totals.ts:65-72`) ni para la tarifa de impuesto (`r5-totals.ts:74-83`). El nombre "sin coma flotante" no está respaldado por un caso `0.1 + 0.2`, USD ni múltiples impuestos.
- **R6:** bueno, malo y sistema, pero los estados `no_encontrada` y `error` no se prueban; la semántica de `error` como negocio es una decisión no fijada por test.
- **R7:** dos casos malos en un mismo test (inactivo y `null`), sin caso de sistema. El fixture no tiene emisor inactivo, así que la rama inactiva de `offline-runtime.ts:117-124` (cédula que empieza con `9`) nunca corre end-to-end.
- **R8:** el caso bueno usa un stub que devuelve 3 e ignora `deadlineFor` (`helpers.ts:56-63`), y el malo usa −1/−2. El borde `remaining = 0` no se prueba; el código lo considera `ok` (`r8-deadline.ts:10`), mientras el runbook clasifica "faltan 2 días hábiles o menos" como excepción de negocio (`docs/wires/runbook.md:19,53`). La regla no se prueba nunca contra `deadline.ts` real; ese módulo tiene su propia suite, donde `deadline.test.ts:73-76` fija como vencimiento el 1 ene 2026 sin feriados (1 ene es feriado, `deadline.ts:16-26`) y `deadline.test.ts:157-185` solo verifica presencia de una lista hardcodeada, nunca completitud.

### 5. Fixtures: dos huérfanos y ninguno para cuatro reglas

| Fixture | Regla esperada (manifest) | Usado por tests | Estado |
| --- | --- | --- | --- |
| `synthetic-valid-baseline.xml` | none | rules, ingest, security, safe-parse, apps | ✅ base de casi todo |
| `synthetic-invalid-signature.xml` | R2 | **ninguno** | ❌ huérfano |
| `synthetic-total-mismatch.xml` | R5 | rules, ingest, agent | ✅ |
| `synthetic-duplicate-clave.xml` | R4 | **ninguno** | ❌ huérfano |
| `synthetic-wrong-receptor.xml` | R3 | rules, ingest | ✅ |
| `synthetic-injected-instructions.xml` | none | ingest, security, safe-parse, agent | ✅ |
| `synthetic-doctype-inyectado` (solo `labels.csv`) | R1 | no existe como XML ni en el manifest | ❌ |

Además, el desalineo de nombres sigue: los 6 `case_id` de `labels.csv:2-7` no coinciden con ninguno de los 6 archivos existentes, `synthetic-doctype-inyectado` no existe, y `synthetic-valid-baseline` no tiene fila de etiqueta. Cualquier cruce automático etiqueta↔fixture falla o salta casos en silencio.

### 6. Casos transversales del plan de la ola 01

- **RUN-1 / RUN-2 (8 filas de `wires_rule_results`, UPSERT):** no hay código que escriba esa tabla (`src/` no la referencia), así que no hay test posible hoy. `ingest.test.ts:26` solo verifica que el resultado en memoria tenga 8 reglas en el caso feliz.
- **RUN-3 (cortocircuito):** no hay decisión ni test. `evaluateAllRules` evalúa siempre R1..R8 (`rules/index.ts:32-38`), aunque R1 falle.
- **SEC-1 (inyección):** cubierto en `security.test.ts:25-37` para bandera y auditoría; la propuesta `ACCEPT` no se compara contra el baseline, así que "la propuesta no cambia" no está medido (con los puertos offline todo documento válido da `ACCEPT`).

## Riesgos

- **Falsa confianza por 57 verdes:** R1 y R2 no tienen ningún caso negativo real. Una regresión en R1 (o en el verificador de firma) no la detecta esta suite.
- **Negocio vs sistema colapsado:** los tests negativos aceptan una excepción de sistema como si fuera un fallo de negocio; un cambio de adaptador que empiece a lanzar dejaría la suite verde y la clasificación rota.
- **R6 `error`/429 sin reintento:** si el puerto devuelve `error` en vez de lanzar, el documento va a excepción de negocio y no se reintenta.
- **R8 y el plazo legal:** con `remaining >= 0` como `ok`, un documento a 0, 1 o 2 días hábiles queda `EN_REVISION`, no en excepción priorizada. El riesgo es perder el crédito de IVA por un borde no fijado.
- **R4 entre procesos:** el test de concurrencia prueba el lock en memoria, no el índice único de Postgres. Dos procesos reales podrían duplicar la clave.
- **R2 siempre verde en runtime:** el adaptador offline solo mira el texto "firma alterada"; en demo/CLI una firma inválida real pasa como válida.
- **R5 parcial:** un impuesto cuya tarifa no corresponde a `MontoTotal × Tarifa` podría no detectarse por la suite actual, aunque la regla lo implementa.
- **Drift de fixtures/etiquetas:** dos fixtures R2/R4 sin uso y etiquetas con nombres que no existen; un arnés de evaluación podría reportar cobertura inexistente.
- **Feriados incompletos:** `deadline.test.ts` no puede detectar feriados faltantes por diseño; la ola 02 (W2-07) ya reportó ausencias.

## Propuestas

- **P1 · Cerrar R1-M.** Archivo: `packages/wires-core/tests/rules.test.ts` (o `tests/rules/r1-xml.test.ts`). Criterio: un `RuleContext` fabricado con `rawXml` 4.3 + DOCTYPE y la factura del baseline → `R1.ok === false` y `detalle` nombra namespace/DOCTYPE. Y renombrar o corregir `rules.test.ts:29-32` para que el nombre diga lo que el assert mide.
- **P2 · Distinguir negocio de sistema en los asserts.** Archivo: `tests/helpers.ts` + los tests negativos. Criterio: helper `expectBusinessFailure(results, "Rn")` que asserte `ok === false`, `sistema` ausente y `detalle` no vacío; aplicado a R2, R4, R6, R7 y R8.
- **P3 · Un caso de sistema por puerto.** Archivo: `tests/rules.test.ts` o `tests/rules/*.test.ts`. Criterio: que lance firma, duplicados, padrón y plazo/reloj → `sistema === true` y los 8 resultados siguen presentes (el runner no aborta).
- **P4 · Usar los fixtures huérfanos o eliminarlos.** Archivo: `evals/wires/synthetic/` + tests. Criterio: `synthetic-invalid-signature.xml` con un verificador que devuelve `false` (y más adelante XAdES real); `synthetic-duplicate-clave.xml` contra el baseline en el mismo tenant. Si no se van a usar, sacarlos del manifest.
- **P5 · Fixtures que faltan y etiquetas alineadas.** Archivo: `evals/wires/synthetic/`, `manifest.json`, `labels.csv`. Criterio: XML para R1 (DOCTYPE), R6 (rechazada), R7 (emisor inactivo) y R8 (0 y 2 días); cada `case_id` de `labels.csv` existe como archivo y cada archivo figura en el manifest con `expectedRuleFailure`.
- **P6 · R5 completa.** Archivo: `tests/rules.test.ts` + fixture nuevo. Criterio: casos de tarifa de impuesto incorrecta, `MontoTotalLinea` incorrecto, USD y borde de tolerancia; assert sobre la diferencia exacta en bigint, no solo `/≠ Total/`.
- **P7 · Fijar la semántica de R8.** Archivo: `r8-deadline.ts` y/o `ingest.ts` + `docs/wires/runbook.md` + tests. Criterio: una sola definición de `ok` (`> 0` o `> 2`) y del estado `EXCEPCION` a ≤2 días; tests en 0, 1, 2 y 3 con reloj fijo y calendario de feriados real.
- **P8 · Corregir la expectativa fiscal de `deadline.test.ts:73-76`.** Archivo: `tests/deadline.test.ts`. Criterio: pasar el calendario de feriados (o elegir una ventana sin feriados) y assertar el resultado fiscalmente correcto; sumar una verificación de completitud de feriados contra una lista independiente.
- **P9 · R4 en Postgres.** Archivo: `tests/rules/r4-duplicate.integration.test.ts`. Criterio: dos ingestas concurrentes de la misma clave → 1 fila, 1 `DUPLICADO`, sin `23505` sin manejar.
- **P10 · XXE: que el nombre coincida con el assert.** Archivo: `ingest.test.ts:71-80` y `security.test.ts:14-23`. Criterio: assertar además `reglas` vacío (hoy R1 no participa) y que el store quedó intacto (`findByClave`/`listPending`).

## Qué no verifiqué

- No muté ni edité tests para demostrar los "pasa por la razón equivocada": lo deduzco de leer el código de las reglas y del runner, con la suite verde como evidencia de que hoy pasan.
- No corrí la suite completa del repo: solo `packages/wires-core/tests` (57 tests). No re-ejecuté los tests de `apps/` ni de los otros paquetes.
- No corrí Postgres ni apliqué `001_init.sql`: lo del índice único de R4 es lectura del SQL, no ejecución.
- No validé los XML contra el XSD oficial 4.4 ni contra Hacienda, y no hay ningún XML firmado de verdad en el repo: R2 no se puede probar criptográficamente hoy.
- No probé los adaptadores reales (Hacienda, Gmail, UiPath, Power Automate) ni la verificación XAdES.
- No medí cobertura ni mutation score.
- No revisé a fondo los tests de `apps/` (solo leí `apps/wires-agent/tests/agent.test.ts`); la matriz es de `wires-core` y sus fixtures.
- No resolví si el estado `error` de R6 debe ser de sistema; es una propuesta (P3), no una verificación.
- No comparé el calendario de feriados contra la lista oficial: solo leí que el test actual no puede detectar faltantes.
