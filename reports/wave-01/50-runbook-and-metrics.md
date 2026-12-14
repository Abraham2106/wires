# 50 · Runbook de excepciones y métricas contra lo implementado

Fecha: 2026-12-13 · Repo: `C:\Users\solan\Documents\Personal\Hacks\wires` · Modo: solo lectura.
Este documento es el único archivo escrito. No se instalaron dependencias ni se tocó ningún otro archivo. Sí se ejecutó la suite existente con `vitest run`: **14 archivos, 128 pruebas, todas verdes**. No se ejecutaron migraciones, no se levantó Postgres, no se corrió la consola, y no se tocó UiPath, Power Automate, Gmail ni Hacienda.

## Contexto

Se revisaron dos documentos de diseño contra el código que hoy existe:

- `docs/wires/runbook.md` (116 líneas): qué hacer con cada excepción. Se declara "Estado: diseño" (`runbook.md:8`) y describe dos clases de excepción, una tabla resumen, procedimientos de reproceso, relanzamiento de Power Automate, cierre de cola y escalamiento.
- `evals/wires/metrics.md` (243 líneas): definiciones de las ocho métricas del spec, sin resultados. Exige fecha y set en cada número, separa real de sintético y define fuente y fórmula por métrica.

Lo que hay en el repo hoy:

| Pieza | Estado real |
| --- | --- |
| Dominio | `packages/core` (esquemas, dinero, hash, cédula, auditoría), `packages/approval-gate` (compuerta en memoria), `packages/wires-core` (parser XML seguro, R1–R8, ingesta, armado de propuesta, Mensaje Receptor borrador, runtime offline en memoria) |
| Aplicaciones | `wires-mcp` (10 herramientas stdio), `wires-agent` (bucle con modelo mock), `wires-console` (API y UI en loopback), `wires-pad-bridge` (URL de PAD y lectura del archivo de resultado, sin persistencia) |
| Persistencia | Solo DDL: `packages/wires-core/migrations/001_init.sql` y `packages/approval-gate/migrations/001_approval_gate.sql`. No hay cliente Postgres ni store en Postgres en el código |
| Ingesta | `POST /ingest` **no existe** como endpoint HTTP. La ingesta es una función de biblioteca (`IngestService`) y la consola se siembra con tres XML sintéticos (`apps/wires-console/src/seed.ts`) |
| Salida fiscal | No hay cliente de Hacienda, ni outbox fiscal, ni envío del Mensaje Receptor |
| RPA | Solo documentación: `CuadraIngesta` tiene README y `project.json`, **sin `Main.xaml`**; `RegistrarCompra` tiene solo README. No existe `WiresReprocesar` |
| Modelo | `DeterministicMockModel` (`apps/wires-agent/src/model.ts:20-30`): no hay modelo real, tokens ni costo |

Método: lectura de ambos documentos, del código y las migraciones, de `labels.csv` y del manifiesto sintético. Para las etiquetas se recalculó SHA-256 de las claves de los XML con Node. No se midió ninguna métrica.

## Hallazgos

### A. Runbook contra los códigos de error reales

**A1 · Alto · El runbook no nombra ni un solo código de error del código.** La tabla resumen (`runbook.md:12-24`) y los procedimientos hablan en términos del spec ("regla rota", "429", "Power Automate cerrado"), pero ningún código que el software produce aparece. Inventario de lo que existe:

| Capa | Códigos reales | Dónde nacen | ¿Runbook? |
| --- | --- | --- | --- |
| XML | `ERR_SEC_XXE_REJECTED`, `ERR_XML_TOO_LARGE`, `ERR_XML_MALFORMED`, `ERR_XML_NOT_INVOICE`, `ERR_XML_INVALID_SCHEMA`, `ERR_XML_UNKNOWN` | `packages/wires-core/src/xml/safe-parse.ts:20-25`; `ingest.ts:54-57` para `ERR_XML_UNKNOWN` | **No** |
| Ingesta | estados `ARCHIVADO`, `DUPLICADO`, `EXCEPCION`, `EN_REVISION`; motivo `DUPLICATE_CLAVE` | `ingest.ts:70-124` | Parcial: solo R3/R4 por nombre de regla |
| Compuerta (veredicto) | `NO_APPROVAL`, `REJECTED`, `INVALIDATED`, `HASH_MISMATCH` | `packages/approval-gate/src/gate.ts:167-211` | **No** (solo se insinúa en "Relanzar Power Automate") |
| Compuerta (errores) | `ERR_GATE_PROPOSAL_NOT_FOUND`, `ERR_GATE_PROPOSAL_TAMPERED`, `ERR_GATE_SUPERSEDED_PROPOSAL`, `ERR_GATE_VERSION_NOT_INCREASING`, `ERR_GATE_ACTOR_REQUIRED`, `ERR_GATE_JUSTIFICATION_REQUIRED` | `gate.ts:49,141,144,216,233,241` | **No** |
| Consola HTTP | `ERR_NOT_LOOPBACK`, `ERR_BODY_TOO_LARGE`, `ERR_JSON_INVALID`, `ERR_ARG_TYPE`, `ERR_DECISION_INVALID`, `ERR_ACTOR_REQUIRED`, `ERR_JUSTIFICATION_REQUIRED`, `ERR_ACTION_INVALID`, `ERR_DOCUMENT_NOT_FOUND`, `ERR_PROPOSAL_NOT_FOUND`, `ERR_INTERNAL` | `apps/wires-console/src/http-utils.ts:36,44,60,77`; `api.ts:37,101,108,113,139,171-187` | **No** |
| MCP | `ERR_MCP_ARG_REQUIRED`, `ERR_DOCUMENT_NOT_FOUND` | `apps/wires-mcp/src/tools.ts:103,116,166,178,195,233` | **No** |
| Puente PAD | `ERR_PAD_ARG_REQUIRED`, `ERR_PAD_WINDOWS_ONLY`, `ERR_PAD_RESULT_INVALID` | `apps/wires-pad-bridge/src/url.ts:35,54`; `launch.ts:43` | **No** |

**A2 · Alto · La tabla de reglas está incompleta: faltan R1 y R7.** La tabla lista R2, R3, R4, R5, R6 y R8 (`runbook.md:14-19`). R1 (XML/namespace/clave) queda cubierta solo de refilón por los códigos de XML, que tampoco están. R7 (emisor inactivo o inexistente) no tiene rama: en el código, un R7 rojo es `blocking` y deja el documento en `EXCEPCION` (`ingest.ts:113-121`), pero el runbook no dice qué hace la persona con él.

**A3 · Alto · R8 y el plazo no significan lo mismo en el runbook, en el código y en la regla legal.**
- El runbook trata "faltan 2 días hábiles o menos" como excepción de negocio (`runbook.md:19,53-56`).
- El código hace `ok = remaining >= 0` (`packages/wires-core/src/rules/r8-deadline.ts:10`): el mismo día del vencimiento R8 pasa. No existe estado, alerta ni prioridad automática por "≤ 2 días"; el vigilante diario del runbook no está implementado.
- `deadlineFor` suma 8 días hábiles a la fecha de emisión (`packages/wires-core/src/deadline.ts:120-126`), mientras el spec y el runbook hablan de los 8 días hábiles del mes siguiente a la recepción (`spec-bot-rpa.md:9`; `runbook.md:54`). No son el mismo plazo.
- El robot de UiPath calcularía el plazo desde `recibidoEn` del correo (`rpa/uipath/CuadraIngesta/README.md:23,34`), y wires lo calcula desde `fechaEmision` del XML: dos plazos distintos para el mismo documento.
- Los feriados son una aproximación propia (`deadline.ts:12-23,164-182`) y el cálculo usa el día local de la máquina (`startOfDay`, `deadline.ts:26-28`): un servidor en UTC puede correr el día en documentos emitidos de noche.

**A4 · Alto · Los procedimientos principales no se pueden ejecutar.** "Reprocesar un elemento de cola" empieza llamando `WiresReprocesar` desde el MCP de UiPath y termina en `POST /ingest` (`runbook.md:89-96`). No existe `WiresReprocesar` (la carpeta RPA es `CuadraIngesta` y no tiene `Main.xaml`), no existe el MCP de UiPath en el repo y no existe el endpoint `/ingest`. El runbook también dice "dejar que el circuit breaker reintente" (`runbook.md:72`): no hay circuit breaker ni planificador de reintentos en wires. Un circuit breaker, además, corta; no reintenta.

**A5 · Alto · El contrato del archivo de resultado de PAD no coincide con el código.** `readPadResult` espera `{ ok: boolean, runId, error }` (`apps/wires-pad-bridge/src/launch.ts:32-50`). El README del flujo define `{ propuestaId, estado: "OK" | "ERROR" | "CANCELADO", runId, mensaje, terminadoEn }` (`rpa/power-automate/RegistrarCompra/README.md:70-82`). Un resultado exitoso del flujo se leería como `ok: false`, con `runId` nulo, y el runbook cerraría la cola como no exitosa. La URL también difiere: el código arma `?flowId&proposalId&resultFile` (`url.ts:25-42`), el README habla de `environmentId`, `flowId` y `PropuestaId`. Y el runbook dice que cancelar deja la ejecución "pendiente" (`runbook.md:75-78`), mientras el CHECK de `wires_executions` tiene `CANCELADO` como estado terminal con `terminado_en` obligatorio (`001_init.sql:186-205`).

**A6 · Medio · Deriva de nombres.** El runbook y el ADR 0006 dicen `WiresReprocesar`/`WiresIngesta`; el robot, la cola y la etiqueta siguen siendo `CuadraIngesta`, `CuadraIngestaQueue` y `Cuadra/Procesado` (`rpa/uipath/CuadraIngesta/README.md:21-22,97`); el puente se llama `cuadra-pad-bridge` en su README y `wires-pad-bridge` en el código. Quien siga el runbook no encuentra la cola ni el proceso.

**A7 · Medio · Faltan las secciones que un operador necesita de verdad.** No hay: catálogo de errores, severidad, quién está de guardia, cómo ver la evidencia (la vista "¿Por qué?" no existe en la UI: hay `/api/audit` en `server.ts:44-50`, pero `index.html` no la consume), qué hacer con un documento `ARCHIVADO` por XML inválido o 4.3, qué hacer si la cadena de auditoría está rota, backup/restauración, rotación de secretos, retención de datos, ni la frontera sandbox/producción (ver `25-sandbox-vs-production-boundary.md`). Tampoco está la sección "cuota MCP agotada" recomendada en `23-rate-limits-uipath.md`.

**A8 · Bajo · El estado declarado está desactualizado en las dos direcciones.** El runbook dice que no hay implementación (`runbook.md:8`), pero hay compuerta, reglas, consola y MCP. A la vez, los componentes que el runbook usa como si existieran (reproceso, `/ingest`, outbox, reintentos) no existen. Falta una tabla "implementado / diseñado / no existe" por procedimiento.

### B. Métricas contra el modelo y los datos actuales

**B0 · Respuesta corta: hoy no se puede medir ninguna de las ocho métricas como métrica real.** No hay casos reales (`evals/wires/cases/` está vacío y gitignored), no hay runtime Postgres, no hay ejecuciones de Hacienda ni PAD, no hay integración con el MCP de UiPath y el modelo es un mock. Las propias reglas de `metrics.md` (`metrics.md:9-18`) prohíben reportar demos, fixtures o corridas de prueba como medición, así que lo correcto hoy es `no medido` en las ocho.

| Métrica | ¿Se puede medir hoy? | Qué falta |
| --- | --- | --- |
| 3.1 Exactitud de la acción | No (real). Mecánicamente sí sobre sintéticos | Casos reales etiquetados; que `labels.csv` corresponda a los XML; acción decidida por el modelo, no solo por R1–R8 |
| 3.2 Excepciones por tipo | Parcial, solo en memoria | Escritura de `wires_rule_results`; eventos homogéneos; campo `tipo` en `EXCEPTION_RAISED`; verdad humana |
| 3.3 Correo → propuesta | No | `payload_redactado.fecha_correo` no existe en ningún evento; no hay ingesta real de Gmail |
| 3.4 Ediciones por aprobación | Parcial, solo en memoria | Eventos `APPROVAL_GRANTED`/`APPROVAL_INVALIDATED` (la compuerta no escribe auditoría); actor de la edición |
| 3.5 Filas sin aprobación válida | No | No se escriben `wires_executions`, `PAD_RESULT` ni `QUEUE_CLOSED`; `'ok'` vs `'OK'`; tabla vacía daría 0 falso |
| 3.6 Plazos vencidos | No | `wires_executions.document_id` no existe; `HACIENDA_RESPONSE` no se escribe; `VENCIDO` no se asigna nunca; plazo en disputa |
| 3.7 Costo de modelo | No | `ModelPort` no devuelve uso; no hay evento `MODEL_CALL`; el modelo mock no tiene precio |
| 3.8 Llamadas MCP de UiPath | No | No hay MCP de UiPath ni contador; el payload `tool` con prefijo `uipath.` no se escribe |

**B1 · Alto · `labels.csv` no es una base de verdad utilizable.** Tiene 6 filas, todas con `case_id` que empiezan en `synthetic-` (`labels.csv:2-7`), es decir, ningún caso real. Además no corresponden al set sintético versionado:
- Los `case_id` no coinciden con los del manifiesto (`synthetic-firma-alterada` vs `invalid-signature`, `synthetic-doctype-inyectado` sin archivo, etc.).
- Se recalcularon las SHA-256 de las claves de los seis XML de `evals/wires/synthetic/`: **ninguna** coincide con la columna `clave_sha256` de `labels.csv`. La unión que define la métrica 3.1 (`sha256(clave) = labels.clave_sha256`, `metrics.md:56`) no encontraría ni una fila.
- No hay columna `kind` (real/sintético), que los reportes `10-deterministic-fixtures.md` y las reglas de métricas necesitan para filtrar.

**B2 · Alto · El esquema de datos no soporta varias fórmulas tal como están escritas.**
- `wires_executions` no tiene `document_id` (`001_init.sql:181-206`), y la fórmula 3.6 usa `e.document_id = d` (`metrics.md:154-156`). La unión tendría que ser aprobación → propuesta → documento.
- `metrics.md:140` usa `estado = 'ok'`, pero el CHECK solo admite `'OK'` (`001_init.sql:186-193`): la consulta literal devuelve 0 filas y reportaría 0 "por vacío".
- Los estados de documento no coinciden entre TypeScript y SQL (`ports.ts:65-73` vs `001_init.sql:66-79`): TS tiene `EJECUTADO`/`ERROR` que la DB no admite; la DB tiene `PROPUESTO`, `EJECUTANDO`, `REGISTRADO`, `RECHAZADO` y `VENCIDO` que TS no modela.
- No hay marcador de documento sintético en la base (`fuente` solo admite `gmail|manual`, `001_init.sql:62`), así que no se puede excluir un sintético por consulta.
- El actor de auditoría está en mayúsculas en Zod y en minúsculas en la DB (`packages/core/src/schemas/audit.ts:4` vs `001_init.sql:242`), sin mapeo.

**B3 · Alto · Hay eventos que las métricas dan por existentes pero el código no escribe.** `APPROVAL_GRANTED`, `APPROVAL_REJECTED`, `APPROVAL_INVALIDATED`, `RULE_EVALUATED`, `HACIENDA_RESPONSE`, `PAD_LAUNCHED`, `PAD_RESULT` y `QUEUE_CLOSED` están en el enum y en el CHECK, pero solo se escriben `DOCUMENT_RECEIVED`, `EXCEPTION_RAISED` y `PROPOSAL_CREATED` (en el runtime offline y en la ingesta). La compuerta no importa ningún sink de auditoría (`gate.ts`), el puente no escribe eventos y no hay código de Hacienda. La métrica 3.4 depende directamente de eventos que no existen.

**B4 · Medio · Dos definiciones castigan comportamiento correcto o no distinguen lo que dicen distinguir.**
- 3.1 cuenta como fallo "un caso sin propuesta (PDF derivado a revisión)" (`metrics.md:52`), pero un documento R3 (receptor ajeno) o R4 (duplicado) tampoco genera propuesta (`ingest.ts:111-124`) y la acción correcta puede ser archivar o marcar duplicado, no ACCEPT/PARTIAL/REJECT. El enum de etiquetas no tiene esas acciones.
- 3.2 dice que la verdad de excepciones sale del payload `tipo` (`metrics.md:77`), pero la ingesta escribe `{ reglas: [...] }` o `{ motivo }`, no `tipo` (`ingest.ts:85-90,172-184`).

**B5 · Lo que sí está bien diseñado (no es hallazgo, pero vale decirlo).** `metrics.md` es honesto: exige fecha y set, prohíbe estimar, separa sintético de real, advierte que el evento de costo no existe (`metrics.md:180`) y distingue sandbox de producción en 3.6 (`metrics.md:161`). El runbook acierta en separar negocio de sistema, en alinear "máximo 3 intentos" con `intento BETWEEN 1 AND 3` (`001_init.sql:194`) y en no reintentar reglas rotas. El problema no es la intención de los documentos: es que describen un sistema más completo que el que hay.

### C. Qué falta para operar esto con una pyme real

| Bloque | Hoy | Mínimo para piloto | Mínimo para producción |
| --- | --- | --- | --- |
| Identidad y roles | Consola en loopback, `actor` es texto libre | Login local simple y roles aprobador/operador | Autenticación real, MFA, sesión auditada, separación de funciones |
| Persistencia | En memoria; migraciones sin uso | Store Postgres de documentos, reglas, propuestas, aprobaciones y auditoría, con pruebas | RLS por tenant, backups, restore probado, retención |
| Ingesta | Función de biblioteca; consola sembrada | Endpoint `/ingest` autenticado + robot UiPath real (Gmail → cola → ingest) | Idempotencia, límites, token, monitoreo del buzón |
| Salida a Hacienda | No existe | Outbox + cliente sandbox con la numeración de la pyme | Credenciales y decisión de producción de la pyme; exactly-once |
| Salida PAD | URL y lectura de resultado, sin contrato único | Contrato de entrada/resultado compartido, idempotencia y registro de `pad_run_id` | Libro real, reconciliación libro ↔ ejecución, control de acceso a la sesión Windows |
| Modelo | Mock determinista | Modelo real opcional con uso/costo medido | Versión fijada, presupuesto, evaluación con set real |
| Observabilidad | Eventos en memoria; sin logs ni alertas | Logs estructurados, contador de cuota MCP, vigilante de plazos | Dashboards, alertas, on-call, SLO |
| Runbook | Procedimientos sobre piezas inexistentes | Catálogo de errores real + procedimientos ejecutables | Guardia, escalamiento, DR, comunicación a la pyme |
| Datos de evaluación | 0 casos reales; etiquetas inconsistentes | 30 XML reales con permiso escrito y etiquetas congeladas | Set versionado por id, métricas medidas y fechadas |
| Legal / privacidad | Avisos de "no certificación" | Autorización escrita de la pyme, custodia de credenciales | Retención fiscal, tratamiento de datos, responsabilidad definida |

## Riesgos

| # | Riesgo | Severidad | Por qué |
| --- | --- | --- | --- |
| 1 | El runbook no se puede ejecutar ante una excepción de sistema | Alta | `WiresReprocesar`, `/ingest` y los reintentos no existen; el operador queda sin camino real |
| 2 | Un resultado OK de Power Automate se lee como fallo (o al revés) | Alta | Contrato `ok`/`error` vs `estado`/`mensaje`; la cola no se cerraría bien y el libro quedaría sin trazabilidad |
| 3 | Métricas que reportan 0 por vacío | Alta | La única meta numérica del spec (0 filas sin aprobación) daría 0 con tablas vacías; hay que exigir `n > 0` y cadena válida |
| 4 | Plazo legal mal calculado | Alta | 8 días hábiles desde emisión ≠ primeros 8 días hábiles del mes siguiente; doble plazo robot/servidor; zona horaria |
| 5 | Etiquetas sintéticas tomadas como verdad | Media | `labels.csv` no corresponde a los XML y no marca `kind`; contaminaría 3.1/3.2 |
| 6 | Aprobador sin identidad | Media | `actor` libre y consola local; cualquiera con acceso a la máquina aprueba en nombre de otro |
| 7 | Esperar un reintento que nunca ocurre | Media | El runbook dice "circuit breaker reintenta", pero no hay reintento ni breaker |
| 8 | Deriva de nombres (Cuadra ↔ wires) | Baja | Confusión del operador al buscar cola, proceso o etiqueta |

## Propuestas

1. **Agregar al runbook un catálogo de errores** generado desde el código (o al menos una tabla mantenida a mano) con: código, capa, tipo (negocio/sistema/seguridad), ¿reintentable?, acción de la persona, evidencia a guardar. Cobertura mínima: todos los códigos de A1. Criterio de aceptación: cada `ERR_*` del repo aparece en la tabla y una prueba (o script de verificación) falla si el código agrega uno nuevo sin documentarlo.
2. **Completar la tabla de reglas con R1 y R7**, y decidir explícitamente qué hace una persona con un R7 inactivo (rechazar, pedir aclaración al proveedor, archivar).
3. **Unificar el contrato del resultado de PAD**: un solo esquema Zod compartido entre puente y flujo, con `estado` (`OK|ERROR|CANCELADO`), `runId`, `propuestaId`, `contentHash` y `terminadoEn`; el puente lo valida y nunca cierra la cola sin `OK` + hash coincidente. Documentar el contrato en el runbook.
4. **Alinear el plazo antes de operar**: decidir con el calendario oficial de Hacienda si el plazo es desde emisión o del mes siguiente, fijar `America/Costa_Rica` explícitamente, usar la misma función en robot y servidor, y probar los bordes de mes, feriados y zona horaria. Documentar la semántica de R8 (`> 0`, `>= 0` o `> 2`) en un ADR y en el runbook.
5. **Marcar el estado real en ambos documentos**: tabla "implementado / diseñado / no existe" por procedimiento y por métrica, actualizada en el mismo commit que el código que la cambia. Retirar o marcar como no ejecutables los procedimientos que dependen de piezas inexistentes.
6. **Cerrar la brecha de eventos antes de medir**: escribir `APPROVAL_GRANTED`, `APPROVAL_REJECTED`, `APPROVAL_INVALIDATED`, `RULE_EVALUATED`, `HACIENDA_RESPONSE`, `PAD_LAUNCHED`, `PAD_RESULT` y `QUEUE_CLOSED` desde los componentes que los producen; mapear mayúsculas/minúsculas entre Zod y la DB; agregar `MODEL_CALL` con `modelo`, `tokens_in`, `tokens_out`, `precio_ref` y `document_id`, y extender `ModelPort` para devolver uso.
7. **Corregir las métricas para que no den falsos ceros**: `'ok'` → `'OK'`; unir ejecución con documento por aprobación → propuesta cuando no haya `document_id`; exigir `n > 0` y cadena de auditoría válida para declarar la meta de 0; reportar porcentaje además del conteo; alinear el estado TS/SQL.
8. **Reparar el set de evaluación**: etiquetas con `kind`, `case_id` iguales al manifiesto, `clave_sha256` calculado con la misma convención que usa el sistema (y una prueba que verifique la unión), y acciones `ARCHIVE`/`DUPLICATE` si esos resultados son correctos. Congelar el set real antes de correr.
9. **Runner de métricas reproducible**: un comando que, dado un set y un commit, ejecute las consultas y emita la tabla con `no medido` donde falte la fuente. Sin eso, cada número se arma a mano y no se puede auditar.
10. **Checklist de pase a piloto** con los bloques de la sección C; no incluir ninguna métrica en README/CV hasta que el checklist esté completo y la medición tenga fecha, set y commit.

## Qué no verifiqué

- No levanté Postgres ni apliqué las migraciones: la verificación del esquema es por lectura del DDL.
- No corrí la consola, el demo, el MCP ni el agente: solo la suite de Vitest (128 pruebas verdes). No verifiqué la UI en un navegador.
- No ejecuté UiPath, Power Automate, Gmail ni Hacienda: todo lo de esas piezas es por lectura de README/ADR y código local.
- No confirmé cuál es la regla legal exacta del plazo de 8 días hábiles con una fuente oficial de Hacienda; solo comparé lo que dicen el spec, el runbook y el código.
- No validé contra datos reales ninguna etiqueta de `labels.csv`; solo verifiqué que sus hashes no coinciden con las claves de los XML sintéticos del repo.
- No medí ninguna de las ocho métricas ni comparé el antes/después manual vs consola.
