# 15 · Cómo se podría saltar la compuerta de aprobación

- **Tipo de tarea:** análisis de solo lectura. No se editó código ni configuración; este informe es el único archivo escrito.
- **Fecha:** 14 dic 2026.
- **Alcance revisado:** `packages/approval-gate/` (`src/gate.ts`, `src/store.ts`, `src/index.ts`, `migrations/001_approval_gate.sql`, `tests/gate.test.ts`), `packages/core/src/{hash.ts,schemas/approval.ts,schemas/proposal.ts}`, `packages/wires-core/migrations/001_init.sql`, `docs/wires/adr/0002-compuerta-aprobacion-typescript.md`, `docs/wires/{proceso,runbook}.md`, y el spec `spec-bot-rpa.md`.
- **Estado del repo:** sin commits todavía; todas las piezas de la compuerta son nuevas. No hay `node_modules`, así que no se ejecutó la suite (ver "Qué no verifiqué").

## Contexto

La compuerta es la regla central del producto: ninguna salida (Mensaje Receptor a Hacienda o fila del libro por Power Automate) se ejecuta sin que una persona haya aprobado **el contenido exacto** de la propuesta. El diseño está en el ADR 0002 y se apoya en tres ideas:

1. Una propuesta congela los campos que importan (`documentId`, `version`, `action`, `cuentaContable`, `motivo`, `mensajeReceptorXml`, `filaLibro`) y se hashea con `sha256CanonicalJson` (`packages/core/src/schemas/proposal.ts:45-55`, `packages/core/src/hash.ts:33`).
2. Una aprobación guarda ese hash, el actor, la justificación y un booleano `valida` (`packages/core/src/schemas/approval.ts:12-23`).
3. `ApprovalGate.check(proposalId)` es el único camino para saber si se puede ejecutar: recalcula el hash de la propuesta vigente y lo compara con el de la aprobación (`packages/approval-gate/src/gate.ts:160-196`).

Lo que existe hoy en código es la lógica de la compuerta más un store **en memoria**. El store de Postgres es solo una migración SQL (`packages/approval-gate/migrations/001_approval_gate.sql`); no hay implementación. Tampoco existe todavía el ejecutor (outbox fiscal, puente de Power Automate, consola): este repo no contiene ningún camino de salida. Por eso muchos hallazgos son de diseño y de contrato entre piezas, no bugs observados en ejecución.

La pregunta de esta tarea es: **si un atacante (o un bug, o una carrera) quiere que algo se ejecute sin una aprobación legítima, por dónde entra y qué lo cierra.**

## Hallazgos

Severidad: **Alta** = permite ejecutar contenido no aprobado o aprobado por quien no debía; **Media** = lo permite bajo una condición adicional o deja la defensa sin evidencia; **Baja** = robustez/consistencia.

### A. Ejecutar sin llamar `check()`

| ID | Hallazgo | Evidencia | Sev. |
| --- | --- | --- | --- |
| A1 | `check()` es una consulta pasiva. Nada obliga al ejecutor a llamarla: la invariante "ninguna salida se ejecuta sin aprobación válida" (ADR 0002:17) hoy es una convención, no un mecanismo. Cualquier código con el `ApprovalStore` o con el `approvalId` puede enqueue a Hacienda o lanzar Power Automate. | `gate.ts:160-196`; `index.ts:1-2` exporta todo; no existe camino de ejecución en el repo | Alta |
| A2 | TOCTOU entre `check()` y la ejecución. `check()` devuelve `{allowed, approvalId}` y no reserva nada: entre el veredicto y el envío real, un `editProposal()` o un `decide()` pueden invalidar la aprobación. El veredicto no está atado a una transacción ni se consume. | `gate.ts:160-196`; `gate.ts:140` invalida aprobaciones | Alta |
| A3 | `wires_executions` solo tiene FK a `wires_approvals(id)`; no verifica que esa aprobación sea `approved`, `valida = true` ni que su hash coincida con la propuesta vigente. Un bug del ejecutor (o un INSERT directo) puede colgar una ejecución de una aprobación rechazada o invalidada. | `wires-core/migrations/001_init.sql:181-206` | Alta |
| A4 | No hay unicidad por ejecución consumada: `wires_executions_one_live_idx` solo impide dos ejecuciones vivas simultáneas del mismo paso (`PENDIENTE`/`EN_CURSO`). Terminada una, la misma aprobación puede lanzar el paso `pad` otra vez y escribir la fila dos veces en el libro. | `wires-core/migrations/001_init.sql:211-215` | Media |
| A5 | El lanzamiento de Power Automate es por URL con un único argumento, el id de la propuesta (ADR 0005:11). Cualquier proceso local o el propio usuario puede fabricar esa URL. El diálogo de confirmación de PAD es el único segundo control, y PAD no puede consultar la compuerta: escribe lo que lee del archivo que deja el puente. Si el puente escribe el archivo antes de `check()` o deja uno viejo, PAD registra contenido no aprobado. | ADR 0005; `runbook.md:98-106` | Alta |
| A6 | La superficie MCP no da herramientas para aprobar/ejecutar (bien), pero eso no aísla al agente: si corre en el mismo proceso o importa `@wires/approval-gate`, puede llamar `decide()` con cualquier actor. La separación tiene que ser de proceso y de rol de base de datos, no "no existe la herramienta". | `spec-bot-rpa.md:228` | Media |

### B. Reutilizar una aprobación de otra propuesta

| ID | Hallazgo | Evidencia | Sev. |
| --- | --- | --- | --- |
| B1 | `check()` confía en que el store devuelva una aprobación **de esa** propuesta; nunca afirma `approval.proposalId === proposal.id`. Un store con el `WHERE` mal escrito (o un doble malicioso) podría autorizar con la aprobación de otra propuesta si los hashes coinciden. | `gate.ts:165-195`; `store.ts:38-41` | Media |
| B2 | El hash incluye `documentId` y `version`, y Postgres tiene `UNIQUE (document_id, version)`, pero el store en memoria no tiene esa restricción y `createProposal()` acepta una `version` arbitraria del llamador: dos propuestas pueden compartir documento, versión y contenido, y por tanto hash, con ids distintos. Una aprobación de una autoriza a la otra en memoria. | `gate.ts:45`, `gate.ts:55-68`; `wires-core/migrations/001_init.sql:136`; `store.ts:20-26` | Media |
| B3 | No hay restricción en base de datos que ate `wires_approvals.content_hash` al hash de la propuesta al insertar. Solo `decide()` los copia. Un INSERT directo (o un segundo escritor) puede crear `valida = true` con cualquier hash de 64 hex. | `migrations/001_approval_gate.sql:5-14`; `wires-core/migrations/001_init.sql:153-163` | Alta |
| B4 | La aprobación no está aislada por tenant ni por documento: `Approval` no lleva `tenantId`/`documentId` y `check(proposalId)` no autoriza al llamador. Un usuario del tenant B que conozca el UUID de una propuesta del tenant A puede aprobarla o consultarla. RLS se declara explícitamente no implementado. | `approval.ts:12-23`; `gate.ts:160`; `wires-core/migrations/001_init.sql:295-302` | Alta |
| B5 | **Aprobación de una versión superada.** `editProposal()` crea una propuesta **nueva** (id nuevo, versión + 1) e invalida las aprobaciones de la vieja, pero la vieja sigue existiendo y sigue siendo aprobable. Un `decide(oldProposalId)` posterior crea una aprobación válida nueva para v1; `check(oldProposalId)` devuelve `allowed: true` porque solo compara contra esa propuesta y nunca pregunta si es la última versión del documento. La edición no "mata" la propuesta vieja, solo sus aprobaciones previas. | `gate.ts:90`, `gate.ts:108`, `gate.ts:142-152`, `gate.ts:160-196` | Alta |
| B6 | Dos migraciones definen `wires_approvals` distinto: la de `approval-gate` no tiene FK a `wires_proposals` ni default de `decidido_en`; la de `wires-core` sí. Con `CREATE TABLE IF NOT EXISTS`, gana la que corra primero y la otra se ignora en silencio. Según el orden, la tabla puede quedar sin integridad referencial. | `migrations/001_approval_gate.sql:5-14` vs `wires-core/migrations/001_init.sql:153-163`; advertencia en `wires-core/migrations/001_init.sql:4-6` | Alta |

### C. Carrera entre `edit` y `decide`

| ID | Hallazgo | Evidencia | Sev. |
| --- | --- | --- | --- |
| C1 | `decide()` y `editProposal()` son read-modify-write sin bloqueo optimista ni transacción compartida. Intercalado: `decide` lee v1 (hash H1) → `edit` lee v1 → `edit` invalida → `edit` guarda v2 → `decide` invalida (no hay nada) → `decide` guarda aprobación H1 válida. La propuesta v2 queda vigente y v1 con aprobación válida: ejecutable por B5. | `gate.ts:89-121`, `gate.ts:130-153` | Alta |
| C2 | En memoria, `invalidateApprovals()` muta los objetos por referencia y no hay restricciones; en Postgres habría `UPDATE … WHERE valida` más el índice único parcial. Las semánticas de la carrera difieren entre los dos stores y el de Postgres todavía no existe. | `store.ts:43-52`; `migrations/001_approval_gate.sql:20-22` | Alta |
| C3 | `editProposal()` invalida antes de guardar la versión nueva: si el guardado falla, quedan aprobaciones invalidadas y la propuesta vieja intacta (fail-closed, aceptable), pero en la ventana intermedia un `decide` puede insertar una aprobación válida de v1 que sobrevive a la creación de v2. | `gate.ts:90-120` | Media |
| C4 | Dos ediciones concurrentes de v1 calculan ambas v2: Postgres rechaza una por `UNIQUE (document_id, version)` (pero después de haber invalidado), y en memoria quedan dos v2 con ids distintos. Además `createProposal(version: 2)` permite fabricar la v2 sin pasar por `editProposal()`. | `wires-core/migrations/001_init.sql:136`; `gate.ts:45`; `store.ts:20-26` | Media |
| C5 | `latestApproval()` ordena por inserción en memoria y por `decidido_en DESC` en SQL. El reloj es inyectable y en los tests está fijo: dos aprobaciones pueden empatar el timestamp y "la última" queda indeterminada. Un rechazo empatado con una aprobación previa podría resolver en cualquiera de los dos. | `store.ts:38-41`; `gate.ts:27`; `gate.test.ts:5`; `migrations/001_approval_gate.sql:16-17` | Media |

### D. Aprobación sin actor

| ID | Hallazgo | Evidencia | Sev. |
| --- | --- | --- | --- |
| D1 | `decide()` exige `actor` no vacío y `justificacion` de 3 caracteres, pero el actor es una cadena autodeclarada: no hay autenticación, rol ni vínculo con una sesión humana. El agente puede llamar `decide({actor: "ana"})`. Tampoco hay regla de cuatro ojos: quien creó la propuesta puede aprobarla. | `gate.ts:131-138`; `approval.ts:18-19` | Alta |
| D2 | El `ApprovalStore` es público y exportado: cualquier código puede llamar `store.saveApproval({... valida: true})` sin pasar por `decide()`. El store en memoria no valida nada. | `index.ts:1-2`; `store.ts:28-32` | Alta |
| D3 | El `CHECK` de base de datos `length(actor) > 0` acepta `'   '` porque no hace `btrim`; igual `length(justificacion) >= 3` acepta tres espacios. La compuerta recorta, pero un INSERT directo no. | `migrations/001_approval_gate.sql:10-11`; `wires-core/migrations/001_init.sql:159-160` | Media |
| D4 | La auditoría encadenada tiene `APPROVAL_GRANTED`/`APPROVAL_REJECTED`/`APPROVAL_INVALIDATED` y un campo `actor` con enum, pero la compuerta no escribe ningún evento de auditoría: ni al aprobar, ni al invalidar. La invalidación de una aprobación no deja rastro de quién o qué la causó. | `wires-core/migrations/001_init.sql:229-243`; `gate.ts` no importa ningún audit store | Media |
| D5 | `actor_id` en auditoría es texto libre; nada obliga a que un `APPROVAL_GRANTED` tenga actor `human` ni a que el `actor_id` coincida con el de la aprobación. | `wires-core/migrations/001_init.sql:242-243` | Media |

### E. Estado en memoria vs Postgres

| ID | Hallazgo | Evidencia | Sev. |
| --- | --- | --- | --- |
| E1 | No hay store de Postgres implementado: solo la interfaz y el de memoria. Los 7 tests corren contra memoria. Las semánticas reales de producción (transacciones, índice único parcial, orden por timestamp, round-trip de jsonb) no están ejercitadas. | `store.ts:5-15`; `gate.test.ts:8` | Alta |
| E2 | El store en memoria no replica las restricciones de la base: permite múltiples aprobaciones válidas por propuesta, no tiene `UNIQUE (document_id, version)`, `saveProposal` sobrescribe, y las aprobaciones son mutables por referencia. La suite puede pasar en memoria y fallar en Postgres (o al revés). | `store.ts:16-53` | Media |
| E3 | Multi-proceso: si la compuerta corre en consola, puente y worker de outbox, el estado en memoria es por proceso. Una aprobación hecha en uno es invisible en otro (fail-closed), pero un proceso con estado viejo puede seguir viendo una aprobación válida que otro ya invalidó (fail-open). El estado tiene que ser único en Postgres; memoria solo para tests. | `store.ts:16-53` | Alta |
| E4 | El hash canónico ordena claves con `localeCompare`, que depende del locale/ICU del proceso. La consola y el puente podrían hashear distinto el mismo `filaLibro`, produciendo `HASH_MISMATCH` espurios (fail-closed) o una comparación inconsistente entre entornos. Debería ordenar por code point. | `hash.ts:21` | Media |
| E5 | `FilaLibroSchema` usa `z.number()` (float JS) para montos, mientras Postgres los guarda `numeric(15,2)` y `jsonb`. El round-trip `jsonb → JS number → JSON.stringify` puede cambiar la representación (p. ej. sumas decimales o valores grandes) y hacer que el rehash de una propuesta leída de la base no coincida con el hash calculado al crearla. Conviene hashear sobre enteros (unidad menor) o persistir el string canónico. | `proposal.ts:16-18`; `wires-core/migrations/001_init.sql:56`, `:128` | Media |
| E6 | El hash ata la propuesta al `documentId`, no a los bytes de la factura (`xml_sha256`). Si el artefacto original se reemplaza en su ruta, la aprobación sigue autorizando el Mensaje Receptor viejo (que sí está hasheado) pero la cadena "¿por qué?" puede apuntar a otro origen. Es defendible, pero hay que fijar la inmutabilidad del documento. | `proposal.ts:45-55`; `wires-core/migrations/001_init.sql:58` | Baja |
| E7 | `check()` recalcula el hash desde el objeto `Proposal` reconstruido por el store, no desde el hash guardado. En Postgres eso exige que la reconstrucción de `mensaje_receptor_xml` y `fila_libro_json` sea byte a byte fiel; cualquier normalización (trim, orden de claves jsonb, redondeo) cambia el resultado. El propio diseño de `proposal.contentHash` ya guardado se usa como segunda comparación, lo cual mitiga (falla cerrado), pero no documenta la garantía. | `gate.ts:179-194` | Media |

### F. Observaciones menores

- `check()` no distingue entre "aprobación válida" y "aprobación válida para la versión vigente del documento"; devuelve `approvalId` pero no el hash ni la versión ejecutada, así que el registro de ejecución no puede demostrar qué contenido exacto se ejecutó salvo que lo vuelva a leer.
- `decide()` no valida el estado del documento (plazo vencido, documento ya `REGISTRADO`, reglas R1-R8 reevaluadas). Una aprobación puede quedar obsoleta por cambios fuera de la propuesta y `check()` no lo ve.
- `editProposal()` deja la versión anterior en el store; la migración de `wires-core` dice que nunca se pisa una versión, pero en memoria sí se puede sobrescribir por id.
- `createProposal()` acepta `version` del llamador y no comprueba monotonía.

## Riesgos

1. **El riesgo dominante no es criptográfico, es de punto único de control.** El hash y la comparación están bien pensados; lo que falta es que *ejecutar* sea imposible sin pasar por la compuerta. Mientras el ejecutor sea código separado que "debería llamar" a `check()`, cualquier camino nuevo (un endpoint, un script del puente, un botón de la consola) es un bypass.
2. **La aprobación de versiones superadas (B5) combinada con la carrera (C1)** es el hueco más realista: no requiere un atacante con acceso a la base, solo un flujo normal "edito mientras alguien aprueba" o "apruebo una propuesta que la consola ya reemplazó".
3. **La identidad del actor no está probada.** Toda la garantía "una persona aprobó" descansa en un string. Sin autenticación y sin cuatro ojos, un agente o un usuario podrían autoaprobar.
4. **El estado en memoria es un riesgo de producción, no de test.** Si el proceso arranca con el store en memoria por defecto, las aprobaciones se pierden al reiniciar (fail-closed) o, con varias instancias, se ven estados divergentes (fail-open para la instancia que no vio la invalidación).
5. **La deriva de esquema entre las dos migraciones** puede producir una tabla sin FK según el orden de aplicación, y el error es silencioso.
6. **La confianza en el round-trip del hash** (locale, floats, jsonb) puede romper la compuerta en producción de forma intermitente y difícil de diagnosticar.

## Propuestas

### Invariantes a fijar (con nombre para citarlas)

- **INV-01 · Punto único de salida.** Ningún proceso escribe en Hacienda ni lanza PAD si no es a través del ejecutor, y el ejecutor no tiene otra API pública que `authorizeAndClaim(proposalId, paso)`.
- **INV-02 · Reclamo transaccional.** `authorizeAndClaim` corre en una transacción de Postgres: bloquea la propuesta (`SELECT … FOR UPDATE`), verifica que sea la última versión del documento, que exista una sola aprobación `approved`, `valida`, con `content_hash` igual al recalculado, inserta `wires_executions` con ese `approvalId`, marca la aprobación como consumida (`consumed_at`) y escribe el evento de auditoría. El veredicto de `check()` nunca se usa solo para ejecutar.
- **INV-03 · Aprobación ≡ propuesta ≡ hash.** Trigger (o FK compuesta) que rechaza insertar/actualizar una aprobación cuyo `content_hash` no sea el de la propuesta referida, y que rechaza `valida = true` si `decision <> 'approved'`. `check()` además afirma `approval.proposalId === proposal.id`.
- **INV-04 · Solo la versión vigente es aprobable/ejecutable.** `wires_proposals` gana `superseded_at` (o `valida boolean`); `editProposal` lo marca en la versión anterior; `decide` y `check` rechazan propuestas superadas. El índice único `(document_id, version)` deja de ser la única defensa.
- **INV-05 · Actores autenticados.** `decide` solo se expone a la consola con sesión autenticada; `actor` sale de la sesión, no del payload; se exige `actor` humano distinto del creador de la propuesta (cuatro ojos); `CHECK (btrim(actor) <> '')` y `CHECK (length(btrim(justificacion)) >= 3)` en la base.
- **INV-06 · Un solo consumo por aprobación y paso.** `UNIQUE (approval_id, paso)` (o `consumed_at` + idempotency key) además del índice de ejecuciones vivas. PAD recibe y devuelve el `content_hash` en su archivo de entrada/salida, y el puente verifica que coincida con lo aprobado antes de escribir el archivo.
- **INV-07 · Privilegios separados.** El rol de la aplicación no puede INSERT/UPDATE en `wires_approvals` ni UPDATE en `wires_proposals`; solo puede ejecutar funciones `SECURITY DEFINER` de la compuerta. El agente usa un rol sin escritura en esas tablas (solo `check`/lectura). Auditoría sin UPDATE/DELETE para el rol de app.
- **INV-08 · Inmutabilidad y evidencia.** Propuestas insert-only (una versión nunca se pisa), documento inmutable (o su `xml_sha256` incluido en el hash de la propuesta), y todo cambio de `valida` emite un evento `APPROVAL_INVALIDATED` con causa y actor en la cadena de auditoría.
- **INV-09 · Hash estable y único.** Orden de claves por code point (no `localeCompare`), montos como enteros de unidad menor o string canónico, y un test que compare el hash calculado en memoria con el recalculado tras round-trip por Postgres.
- **INV-10 · Aislamiento por tenant.** `tenantId` denormalizado en propuestas y aprobaciones (o join obligatorio) más autorización en cada operación; RLS como segunda capa, no como única.

### Pruebas que cierran cada hueco

| Hueco | Prueba propuesta |
| --- | --- |
| A1/A2 | Test del ejecutor: sin llamar a la compuerta no existe método para enqueue/lanzar; con `check` en verde pero una edición entre el veredicto y `authorizeAndClaim`, el reclamo falla. |
| A3 | Integración SQL: INSERT de `wires_executions` contra una aprobación rechazada o invalidada falla por trigger/constraint. |
| A4 | Dos intentos secuenciales de `pad` con la misma aprobación: el segundo falla por unicidad. |
| A5 | E2E del puente: archivo de fila ausente o con hash distinto → PAD no se lanza; hash viejo tras edición → se niega. |
| B1/B2 | Store que devuelve la aprobación de otra propuesta → `check` niega; dos propuestas mismo documento/versión en memoria → la creación o el `check` lo rechazan. |
| B3/B6 | Migración de prueba aplicada en ambos órdenes; INSERT directo de aprobación con hash ajeno → falla. |
| B4 | Usuario del tenant B sobre propuesta del tenant A → operación negada. |
| B5/C1 | Test de carrera con barreras: `decide` y `edit` intercalados en el peor orden posible; al final `check` sobre cualquier versión vieja niega y la única ejecutable es la última. Repetir con dos conexiones Postgres reales. |
| C2/C4 | Dos `edit` concurrentes: exactamente una v2; dos `decide` concurrentes: a lo sumo una aprobación válida (índice parcial). |
| C5 | Dos aprobaciones con el mismo `decidido_en` → el resultado no depende del orden de filas; `latestApproval` se define por hash válido, no por timestamp. |
| D1/D2 | `decide` con actor de sesión ausente, con actor igual al creador, o llamando directo a `saveApproval` desde un rol no autorizado → falla. |
| D3 | INSERT SQL con actor `'   '` y justificación `'   '` → falla. |
| D4/D5 | Aprobar/invalidar → existe el evento encadenado con actor y hash; borrar o alterar el evento rompe la cadena. |
| E1/E2 | La misma suite corre dos veces contra una implementación Postgres (contenedor) y contra memoria; paridad de resultados y de veredictos. |
| E3 | Dos instancias del gate contra la misma base: aprobar en una, invalidar en otra, `check` en la primera niega. |
| E4 | Test con dos locales distintos (o comparando `localeCompare` vs orden por code point) → mismo hash. |
| E5/E7 | Propiedad: para contenidos aleatorios, `hash(proposal) === hash(releeJsonb(guarda(proposal)))`. |

### Cambios concretos sugeridos (en orden)

1. **Cerrar B5** con `superseded_at` en propuestas y rechazo en `decide`/`check` de versiones no vigentes; es barato y elimina la combinación con C1.
2. **Implementar `authorizeAndClaim`** en Postgres con `FOR UPDATE` y `consumed_at`, y hacer que el ejecutor no tenga otra puerta (INV-01/02/06).
3. **Unificar las migraciones**: una sola definición de `wires_approvals` con FK, `btrim` checks y trigger de hash; eliminar la duplicada de `approval-gate` o convertirla en una migración incremental.
4. **Escribir el store de Postgres y correr la misma suite contra los dos** (paridad), incluyendo carreras con dos conexiones.
5. **Sacar el actor del payload**: sesión autenticada, cuatro ojos, y auditoría de cada decisión/invalidación.
6. **Normalizar el hash** (orden por code point, montos enteros) antes de persistir aprobaciones reales.

## Qué no verifiqué

- **No ejecuté la suite ni el typecheck**: no hay `node_modules` en el repo y la tarea prohíbe instalar dependencias. Los hallazgos salen de lectura de código y de la migración, no de tests en verde.
- **No existe todavía el store de Postgres, el ejecutor, el outbox fiscal, el puente de Power Automate ni la consola**, así que A1-A5, B3-B4 y C2 son análisis del contrato de diseño (lo que el código permitiría si se escribiera de la forma más directa), no comportamiento observado.
- **No revisé el código real de warden** (`decide_approval`, migración 009): solo lo citado en el ADR 0002 y en el spec. La paridad de comportamiento con warden no está comprobada.
- **No verifiqué los flujos de UiPath ni de Power Automate** (qué puede leer PAD del archivo, si el diálogo se puede automatizar, si la URL acepta parámetros más allá del id): es fuera del alcance de solo lectura de este repo y de esta tarea.
- **No comprobé la postura de RLS ni de privilegios** porque no está implementada; la migración la declara pendiente (`wires-core/migrations/001_init.sql:295-308`).
- **No audité el resto de `packages/core`** (cr-id, money, redact, untrusted) ni las reglas R1-R8: otro informe de la ola.
