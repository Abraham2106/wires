# 02 · Plan de pruebas de la compuerta de aprobación

- **Repo:** `C:\Users\solan\Documents\Personal\Hacks\wires` (rama `main`, sin commits; todo el árbol está sin versionar).
- **Tarea:** tarea acotada de solo lectura. No se editó código ni configuración; este informe es el único archivo escrito.
- **Insumos:** el spec `C:\Users\solan\Downloads\spec-bot-rpa.md` (sección «Pruebas» y «Flujo 3: decisión»), `docs/wires/adr/0002-compuerta-aprobacion-typescript.md`, `docs/wires/seguridad.md`, y el código de `packages/approval-gate/` + `packages/core/`.
- **Archivos leídos:** `packages/approval-gate/src/{gate,store,index}.ts`, `packages/approval-gate/tests/gate.test.ts`, `packages/approval-gate/migrations/001_approval_gate.sql`, `packages/core/src/{hash.ts,schemas/{approval,proposal,primitives}.ts}`, `packages/core/tests/hash.test.ts`, `packages/wires-core/migrations/001_init.sql`, `docs/wires/{glosario,proceso,runbook,seguridad}.md`, `docs/wires/adr/0002-compuerta-aprobacion-typescript.md`, y los informes vecinos `15-approval-bypass.md` y `16-hash-tampering.md`.
- **Método:** lectura estática. No se ejecutó la suite: no hay `node_modules` en el repo y la tarea prohíbe instalar dependencias. Todo «hoy: verde/rojo» de este informe es una traza de código, no un fallo observado.

## Contexto

La compuerta es la regla central del producto: ninguna salida (Mensaje Receptor a Hacienda o fila del libro por Power Automate) se ejecuta sin que una persona haya aprobado **el contenido exacto** de una propuesta. El código existente es `ApprovalGate` (`packages/approval-gate/src/gate.ts`), con cuatro operaciones:

| Operación | Qué hace | Evidencia |
| --- | --- | --- |
| `createProposal` | Congela el contenido y calcula `contentHash` con `sha256CanonicalJson`. | `gate.ts:34-71` |
| `editProposal` | Invalida las aprobaciones de la propuesta y crea una **versión nueva con id nuevo**. | `gate.ts:77-122` |
| `decide` | Guarda `approved` o `rejected` con `actor`, `justificacion` y el hash de la propuesta. | `gate.ts:124-154` |
| `check` | Único camino para saber si se puede ejecutar: recalcula el hash y lo compara con el de la aprobación. | `gate.ts:160-196` |

Lo que hay alrededor:

| Pieza | Ruta | Estado |
| --- | --- | --- |
| Store de la compuerta | `packages/approval-gate/src/store.ts` | Puerto + `InMemoryApprovalStore`; no hay store Postgres. |
| Migración de la compuerta | `packages/approval-gate/migrations/001_approval_gate.sql` | SQL; nunca se aplicó en pruebas. |
| Esquema completo | `packages/wires-core/migrations/001_init.sql` | SQL; propuestas, aprobaciones y ejecuciones. |
| Schemas Zod | `packages/core/src/schemas/{proposal,approval}.ts` | Implementados. |
| Hash canónico | `packages/core/src/hash.ts` + `packages/core/tests/hash.test.ts` | Implementado y con pruebas. |
| Suite de la compuerta | `packages/approval-gate/tests/gate.test.ts` | 7 casos. |
| ADR de la compuerta | `docs/wires/adr/0002-compuerta-aprobacion-typescript.md` | Decisión de diseño. |
| Modelo de amenaza | `docs/wires/seguridad.md` (T3–T5, S2) | Análisis de diseño. |

### Matriz de cobertura actual de los siete temas pedidos

| Tema | Caso existente en `gate.test.ts` | Cobertura |
| --- | --- | --- |
| Aprobar | «permite ejecutar con aprobación válida del hash actual» (`:33-43`) | Parcial: no inspecciona los campos guardados en la aprobación. |
| Editar invalida la aprobación | «invalida la aprobación anterior al editar la propuesta» (`:45-62`) | Parcial: acepta dos códigos; no verifica la versión nueva; no cubre re-aprobación de la vieja. |
| Negar sin aprobación | «niega la ejecución sin aprobación» (`:24-31`) y «reporta rechazo explícito» (`:99-112`) | Parcial: no cubre propuesta inexistente, hash mismatch ni aprobación invalidada. |
| Actor y justificación obligatorios | «exige actor y justificación» (`:79-97`) | Parcial: sin límites exactos, sin decisión `rejected`, sin verificar persistencia. |
| Hash manipulado | «detecta hash manipulado en el store» (`:114-129`) | Parcial: un solo vector (propuesta alterada conservando `contentHash`). |
| Doble decisión | Ninguno | Sin cobertura. |
| Concurrencia edit/decide | Ninguno | Sin cobertura. |

## Hallazgos (con rutas)

Severidad: **Alta** = puede autorizar contenido no aprobado o dejar la garantía sin evidencia; **Media** = lo permite bajo una condición adicional o debilita la suite; **Baja** = robustez/consistencia. Los hallazgos marcados con «ver 15/16» tienen su análisis profundo en los informes vecinos de la misma ola.

### H1 · La suite no toca los dos invariantes más difíciles · Media

`gate.test.ts` tiene 7 casos y ninguno ejercita doble decisión ni concurrencia `edit`/`decide`. Son justamente los dos escenarios donde el diseño de «invalida al editar» puede romperse sin que un test secuencial lo note. La matriz de arriba lo muestra tema por tema.

### H2 · Aserción por conjunto en el caso de edición · Media

`gate.test.ts:59-61` acepta `INVALIDATED` **o** `NO_APPROVAL`:

```ts
expect(["INVALIDATED", "NO_APPROVAL"]).toContain(verdict.code);
```

Hoy la implementación devuelve `INVALIDATED` (la aprobación existe pero quedó inválida). Aceptar también `NO_APPROVAL` deja pasar una regresión donde la aprobación vieja desaparece en vez de quedar invalidada como evidencia. Además el caso no afirma que `edited.version === 2`, que `edited.id !== proposal.id`, ni que `check(edited.id)` niega.

### H3 · Un test no prueba lo que dice su nombre · Media

`gate.test.ts:64-77` se llama «no autoriza una aprobación vieja aunque se vuelva a la propuesta original», pero nunca vuelve a la propuesta original: crea la v1, la aprueba, la edita y al final compara `oldApproval.contentHash` con `proposal.contentHash`, que son el mismo hash de la v1 por construcción. La aserción es trivial y no cubre el escenario del nombre.

### H4 · Se puede aprobar una propuesta superada · Alta (ver 15 B5)

`editProposal` crea una propuesta con **id nuevo** (`gate.ts:108`) y deja la anterior en el store, pero `decide` acepta cualquier `proposalId` (`gate.ts:124-154`) y `check` solo compara el hash de esa propuesta consigo misma (`gate.ts:179-194`), nunca pregunta si es la última versión del documento.

Secuencia que hoy termina en `allowed: true` (traza estática):

1. `createProposal` → v1, id A, hash H1.
2. `editProposal(A)` → v2, id B, hash H2; invalida las aprobaciones de A.
3. `decide({proposalId: A, decision: "approved", ...})` → crea una aprobación **nueva** con hash H1 y `valida = true`.
4. `check(A)` → H1 coincide → `{ allowed: true }`.

La edición invalida las aprobaciones *previas*, pero no impide aprobar después la versión vieja. La FK `wires_approvals.proposal_id → wires_proposals(id)` no ayuda: la fila vieja sigue existiendo (`packages/wires-core/migrations/001_init.sql:153-156`).

### H5 · La carrera `edit`/`decide` deja una aprobación válida para la versión vieja · Alta (ver 15 C1)

`decide` y `editProposal` son read-modify-write sin bloqueo ni transacción compartida (`gate.ts:89-121` y `gate.ts:130-153`). Intercalado:

1. `decide` lee la v1 (hash H1).
2. `editProposal` lee la v1, invalida aprobaciones y guarda la v2 (id B).
3. `decide` invalida (ya no hay nada), construye la aprobación con H1 y la guarda como `valida = true`.

Resultado: la v2 es la vigente y la v1 queda con una aprobación válida, ejecutable por H4. El índice único parcial `wires_approvals_one_valid_idx` (`001_approval_gate.sql:20-22`) no lo impide porque es por `proposal_id`, y la aprobación es de la v1.

### H6 · Doble decisión concurrente: dos aprobaciones válidas en memoria o 23505 crudo en Postgres · Media-Alta (ver 15 C2/E2)

En `InMemoryApprovalStore`, `saveApproval` solo hace `push` (`store.ts:28-32`) y `invalidateApprovals` recorre lo existente (`store.ts:43-53`). Dos `decide("approved")` en `Promise.all` pueden intercalarse así: ambos invalidan antes de que el otro guarde, y ambos guardan `valida = true`. Quedan dos aprobaciones válidas para la misma propuesta, en contra de lo que el índice SQL declara. En Postgres el segundo `INSERT` violaría `wires_approvals_one_valid_idx` con un `23505` sin mapear a un error de dominio.

### H7 · `latestApproval` no tiene desempate determinista · Media (ver 15 C5, 16 H-09)

`InMemoryApprovalStore.latestApproval` devuelve el último insertado (`store.ts:38-41`); el índice SQL sugiere `decidido_en DESC` (`001_approval_gate.sql:16-17`). El reloj es inyectable y los tests lo fijan (`gate.test.ts:5`), así que dos decisiones pueden compartir timestamp. Con `ORDER BY decidido_en DESC` el orden entre empates no está definido: «la última decisión gana» puede resolver a la aprobación vieja o al rechazo viejo.

### H8 · `check` puede lanzar en vez de devolver veredicto · Baja (ver 16 H-08)

`ApprovalGate.contentHash` llama a `ProposalContentSchema.parse` (`gate.ts:30-32`) y `check` lo usa sobre los campos leídos del store (`gate.ts:179-187`). Si una fila tiene un tipo inválido o una clave extra (`ProposalContentSchema` es `.strict()`), `check` lanza `ZodError` en lugar de devolver `{ allowed: false, code }`. Un llamador que espera un veredicto recibe una excepción.

### H9 · La detección de hash manipulado tiene un límite: la aprobación no está autenticada · Media (límite conocido; ver 16 H-11 y `seguridad.md:108`)

`check` compara hashes (`gate.ts:188`), pero quien pueda escribir en el store puede cambiar los campos de la propuesta, su `contentHash` y el `contentHash` de la aprobación de forma consistente y obtener `allowed: true`. El modelo de amenaza ya lo reconoce (S2: aprobación sin firma/MAC). El plan de pruebas debe cubrir el tamper **parcial** (que sí se detecta) y documentar explícitamente que el tamper consistente no es detectable sin firma o privilegios de base.

### H10 · La invalidación no es atómica: una edición o decisión fallida puede borrar la aprobación válida anterior · Media (ver 16 H-10)

`editProposal` invalida (`gate.ts:90`) **antes** de parsear el contenido nuevo (`gate.ts:93-104`). Un patch inválido (por ejemplo `cuentaContable: ""`) lanza después de invalidar: la propuesta no cambió pero la aprobación quedó inválida. Lo mismo en `decide`: invalida (`gate.ts:140`) antes de `ApprovalSchema.parse` (`gate.ts:142-151`); una justificación de 2001 caracteres o un actor de 257 pasa el chequeo manual y luego lanza, dejando sin aprobación la propuesta intacta. En memoria no hay transacción; no hay store Postgres donde hacer rollback.

### H11 · `check` no consume la aprobación y es un TOCTOU · Alta (ver 15 A2, 16 H-07)

`check` es una lectura pura (`gate.ts:160-196`): dos llamadas seguidas devuelven `allowed` dos veces y nada reserva la aprobación. Entre el veredicto y la ejecución real, un `editProposal` o un `decide` pueden invalidarla. `wires_executions` (`001_init.sql:181-215`) referencia `approval_id` pero no guarda el `content_hash` verificado, así que la escritura final no puede demostrar que ejecutó el contenido que la compuerta autorizó. El plan de pruebas debe fijar este contrato: `check` no es un permiso consumible.

### H12 · Las garantías SQL de la compuerta no se ejercitan · Alta (ver 15 E1)

No existe implementación Postgres de `ApprovalStore`: solo la interfaz y la de memoria (`store.ts:5-15`). Por lo tanto no se prueban el índice único parcial, la FK, los `CHECK` ni el orden por timestamp. Además hay dos definiciones divergentes de `wires_approvals` (`001_approval_gate.sql:5-14` sin FK ni default de `decidido_en`; `001_init.sql:153-163` con ambos), y `CREATE TABLE IF NOT EXISTS` hace que gane la primera que corra (ver 15 B6, 16 H-12).

### H13 · `decide` confía en `proposal.contentHash` sin recalcularlo · Alta (ver 16 H-06)

`decide` guarda `contentHash: proposal.contentHash` (`gate.ts:145`). Si el contenido de la fila fue alterado conservando el hash viejo, la persona «aprueba» un hash que no corresponde a lo que muestra la consola. `check` lo niega después, pero la aprobación queda como evidencia engañosa y ocupa el índice de aprobación válida hasta que algo la invalide. Un test de hash manipulado debe cubrir este camino, no solo el de `check`.

### H14 · La compuerta y la base no validan lo mismo sobre la propuesta · Baja

`ProposalContentSchema` permite `ACCEPT` con `mensajeReceptorXml: null` (`packages/core/src/schemas/proposal.ts:52`), mientras `wires_proposals` exige XML cuando la acción no es `REJECT` (`001_init.sql:137-138`). Si la suite solo corre contra memoria, puede aprobar una propuesta que Postgres rechazará al insertarla.

### H15 · Campos no hasheados por diseño · Informativo (ver 16 H-01)

`explicacionAgente` y `modeloUsado` no forman parte de `ProposalContent` (`proposal.ts:44-55`), así que una aprobación no los ata. `editProposal` siempre sube `version` y por eso invalida igual, pero una escritura directa en el store de esos campos no cambia el hash. Debe quedar documentado como decisión, no como control.

## Riesgos

Ordenados por impacto × probabilidad:

1. **Alto · Ejecutar contenido superado (H4 + H5).** No requiere un atacante con acceso a la base: alcanza con «edito mientras alguien aprueba» o «apruebo una propuesta que la consola ya reemplazó». Rompe la garantía central.
2. **Alto · TOCTOU entre `check` y la salida (H11).** El veredicto no se consume ni se ata a la ejecución; una edición en el medio permite enviar o registrar contenido no aprobado.
3. **Alto · Aprobación forjada o mutable (H9, H13).** Si el rol de aplicación puede escribir en `wires_approvals`, la compuerta se salta sin tocar su lógica; si `decide` no recalcula, la evidencia de aprobación puede ser falsa.
4. **Medio-Alto · Doble decisión y orden ambiguo (H6, H7).** Dos aprobaciones válidas o una decisión final que depende del orden físico de filas.
5. **Medio · Falsa confianza de la suite (H1, H2, H3, H12).** Los tests actuales pueden quedar verdes con regresiones de los invariantes que dicen cubrir, y las garantías SQL solo existen en papel.
6. **Medio · Pérdida de aprobación por fallo no atómico (H10).** No es inseguro (niega), pero bloquea a la persona con un error opaco.
7. **Bajo · `check` explota (H8).** Un 500 en la consola en vez de un veredicto con motivo.
8. **Bajo · Deriva compuerta/base (H14).** La propuesta pasa el gate y falla al persistir.

## Propuestas (archivo + criterio de aceptación)

Convenciones para toda la suite:

- `FIXED_NOW` como reloj inyectado (igual que `gate.test.ts:5`) y `InMemoryApprovalStore` como store base.
- Afirmar el veredicto completo con `toEqual`, nunca `toContain` sobre el código.
- Nada de `setTimeout`/sleeps: los intercalados se fuerzan con un store guionado (P7).
- Los casos que hoy fallan por un defecto conocido se escriben con `it.fails` y un comentario `// TODO(H4)`. Cuando el arreglo llegue, `it.fails` falla y obliga a quitar la marca.
- Cada test lleva en el nombre su id (`G-AP1`, `G-CC3`, …) para que un rojo identifique el caso.

### P1 · Corregir las pruebas existentes

**Archivo:** `packages/approval-gate/tests/gate.test.ts`

**Criterio de aceptación:** no queda ninguna aserción por conjunto para códigos de veredicto; el test de nombre engañoso se reescribe o se elimina; cada caso existente afirma el objeto completo.

| Caso | Acción | Esperado |
| --- | --- | --- |
| G-ED1 | Aprobar v1, editar a v2. | `check(v1)` → `{ allowed: false, code: "INVALIDATED", ... }` exacto; `check(v2)` → `NO_APPROVAL`; todas las aprobaciones de v1 con `valida = false`; `v2.version === 2`; `v2.id !== v1.id`; `v2.contentHash !== v1.contentHash`. |
| G-ED2 | Reemplazar el test de `:64-77` por «la aprobación de la v1 no autoriza la v2». | Mismo escenario que G-ED1, sin la comparación trivial de hashes. |
| G-DN1 | Propuesta sin aprobación. | `{ allowed: false, code: "NO_APPROVAL", ... }` exacto. |

### P2 · Aprobar y negar sin aprobación

**Archivo:** `packages/approval-gate/tests/gate.approval.test.ts`

**Criterio de aceptación:** todo camino sin aprobación `approved`, `valida` y con hash vigente devuelve un código de negación exacto; el camino aprobado devuelve el `approvalId` y los campos guardados son los esperados.

| Caso | Escenario / acción | Esperado | Hoy |
| --- | --- | --- | --- |
| G-AP1 | Aprobar con actor `" ana "` y justificación `" revisé el XML "`. | `check` → `{ allowed: true, approvalId }`; la aprobación guardada tiene `actor === "ana"`, `justificacion === "revisé el XML"`, `contentHash === proposal.contentHash`, `valida === true`, `decididoEn === FIXED_NOW.toISOString()`, `decision === "approved"`. | Verde (traza). |
| G-AP2 | Aprobar la propuesta A; consultar B con el mismo `documentId`, `version` y contenido (mismo hash, id distinto). | `check(B)` → `NO_APPROVAL`: la aprobación se busca por `proposalId`. | Verde. |
| G-AP3 | Llamar `check` dos veces sobre la aprobada. | Ambos `allowed: true`: caracteriza que la aprobación **no** se consume (H11). | Verde (caracterización). |
| G-DN2 | `check` sobre un id inexistente. | `NO_APPROVAL` con detalle no vacío. | Verde. |
| G-DN3 | `decide(rejected)` y luego `check`. | `REJECTED`; ninguna aprobación con `valida = true`. | Verde. |
| G-DN4 | Aprobar y luego rechazar. | `REJECTED`; la aprobación anterior quedó `valida = false`. | Verde. |
| G-DN5 | Rechazar y luego aprobar. | Política a decidir: hoy `allowed: true` (la última decisión gana). El test debe fijar la política elegida; si se adopta «rechazo terminal por versión», se marca `it.fails`. | Verde con política actual; decisión pendiente. |
| G-DN6 | Fabricar en el store: aprobación válida y después otra `approved` con `valida = false`. | `INVALIDATED`: `check` no busca «alguna válida» en el historial, usa la última. | Verde (fail-closed). |

### P3 · Actor y justificación obligatorios

**Archivo:** `packages/approval-gate/tests/gate.validation.test.ts`

**Criterio de aceptación:** un `decide` inválido no persiste ninguna aprobación **ni invalida la anterior**; los límites (vacío, solo espacios, 2 vs 3 caracteres) son exactos.

| Caso | Acción | Esperado | Hoy |
| --- | --- | --- | --- |
| G-VA1 | `actor: ""` y `actor: " \t\n "`. | `ERR_GATE_ACTOR_REQUIRED` en ambos. | Verde. |
| G-VA2 | `justificacion: ""`, `"  "` y `"ab"`. | `ERR_GATE_JUSTIFICATION_REQUIRED` en los tres. | Verde. |
| G-VA3 | `justificacion: "abc"`. | Aprobación aceptada. | Verde. |
| G-VA4 | Decisión `rejected` con actor vacío o justificación `"ab"`. | Los mismos errores: la validación no depende de la decisión. | Verde. |
| G-VA5 | Aprobar; luego `decide` con actor vacío. | El segundo falla y `check` sigue `allowed: true` (no se invalidó la anterior). | Verde: la validación ocurre antes de invalidar (`gate.ts:131-138`). |
| G-VA6 | `decide` sobre propuesta inexistente con actor vacío. | `ERR_GATE_PROPOSAL_NOT_FOUND`: documenta la precedencia. | Verde. |
| G-VA7 | `actor: " ana "`, justificación válida. | Se guarda `"ana"` (trim). | Verde. |
| G-VA8 | Aprobar; luego `decide` con justificación de 2001 caracteres (o actor de 257). | Lanza `ZodError` y la aprobación anterior **sigue válida**. | Rojo: hoy invalida antes del parse (`gate.ts:140-151`). |

### P4 · Editar invalida la aprobación (y la versión superada deja de ser aprobable)

**Archivo:** `packages/approval-gate/tests/gate.invalidation.test.ts`

**Criterio de aceptación:** después de cualquier edición exitosa, ninguna versión anterior puede volver a aprobarse ni pasar `check`; una edición fallida no toca la aprobación vigente.

| Caso | Acción | Esperado | Hoy |
| --- | --- | --- | --- |
| G-ED3 | Editar sin haber aprobado. | Funciona; `version === 2`; `check(v2)` → `NO_APPROVAL`. | Verde. |
| G-ED4 | Editar dos veces seguidas. | `version === 3`; las versiones son monótonas. | Verde. |
| G-ED5 | Aprobar, editar y llamar `decide` sobre la v1 superada. | `decide` rechaza (código de dominio, p. ej. `ERR_GATE_STALE_PROPOSAL`) y `check(v1)` niega. | Rojo (H4). |
| G-ED6 | Aprobar, editar y editar de nuevo usando el id viejo. | No pueden existir dos propuestas con el mismo `(documentId, version)`: la segunda edición falla limpio o crea la v3, nunca otra v2. | Rojo en memoria: crea dos v2 con ids distintos (en Postgres las rechaza `UNIQUE (document_id, version)`, `001_init.sql:136`). |
| G-ED7 | Aprobar, editar con `cuentaContable: ""` (patch inválido). | El edit lanza y `check(v1)` sigue `allowed: true`. | Rojo: hoy invalida antes de parsear (`gate.ts:90-104`). |
| G-ED8 | Aprobar, editar cambiando solo `explicacionAgente`. | Se invalida la aprobación igual (sube versión y hash). | Verde. |

### P5 · Hash manipulado

**Archivo:** `packages/approval-gate/tests/gate.tamper.test.ts`

**Criterio de aceptación:** toda manipulación **parcial** del contenido o de alguno de los dos hashes se detecta; el tamper consistente queda documentado como límite de confianza y no se cuenta como control. La matriz de campos hasheados coincide con `ProposalContentSchema`.

| Caso | Acción | Esperado | Hoy |
| --- | --- | --- | --- |
| G-HT1 | Cambiar `cuentaContable` en el store conservando `proposal.contentHash`. | `check` → `HASH_MISMATCH`. | Verde (ya existe). |
| G-HT2 | Cambiar un campo y **también** `proposal.contentHash` (recalculado), sin tocar la aprobación. | `HASH_MISMATCH` por el hash aprobado. | Verde. |
| G-HT3 | Cambiar `approval.contentHash` en el store. | `HASH_MISMATCH`. | Verde. |
| G-HT4 | Alterar un campo de la propuesta conservando el hash y llamar `decide`. | `decide` lanza `ERR_GATE_HASH_MISMATCH` (debe recalcular). | Rojo (H13): hoy aprueba el hash viejo. |
| G-HT5 | Mutar de a uno `documentId`, `version`, `action`, `cuentaContable`, `motivo`, `mensajeReceptorXml`, `filaLibro` (y un campo anidado de esta) y comparar `ApprovalGate.contentHash`. | Los 7 cambios producen hashes distintos y ninguno igual al base. | Verde. |
| G-HT6 | Mismo contenido con claves en otro orden. | Mismo hash. | Verde. |
| G-HT7 | Crear dos propuestas con los mismos campos de contenido pero distinta `explicacionAgente`/`modeloUsado`. | Mismo `contentHash`: documenta H15. | Verde (caracterización). |
| G-HT8 | Guardar en el store una propuesta con `filaLibro` malformada y llamar `check`. | Veredicto de negación (`HASH_MISMATCH` o código nuevo `INVALID_CONTENT`), sin excepción. | Rojo (H8): hoy lanza `ZodError`. |
| G-HT9 | Tamper consistente: campo alterado + `proposal.contentHash` + `approval.contentHash` actualizados. | Caracterización: hoy `allowed: true`. Se marca como límite conocido (S2, 16 H-11) y se cambia cuando exista firma/MAC o privilegios separados. | Verde como caracterización; no es un control. |

### P6 · Doble decisión (secuencial)

**Archivo:** `packages/approval-gate/tests/gate.decision-order.test.ts`

**Criterio de aceptación:** después de cualquier secuencia de decisiones, hay como máximo una aprobación con `valida = true`, y `check` devuelve la última decisión según una política escrita (no según el orden accidental de inserción).

| Caso | Secuencia | Esperado | Hoy |
| --- | --- | --- | --- |
| G-DD1 | Aprobar → aprobar. | Exactamente una válida; `check` devuelve el id de la segunda; la primera quedó inválida. | Verde en memoria. |
| G-DD2 | Aprobar → rechazar. | Cero válidas; `REJECTED`. | Verde. |
| G-DD3 | Rechazar → aprobar. | Según política (P-A «última gana»: `allowed`; P-B «rechazo terminal»: `REJECTED`). | Verde con P-A; política sin decidir. |
| G-DD4 | Rechazar → rechazar. | Cero válidas; `REJECTED`. | Verde. |
| G-DD5 | Tres aprobaciones seguidas con `FIXED_NOW`. | Una válida; `check` devuelve la tercera. | Verde en memoria; en Postgres depende de H7. |
| G-DD6 | `decide` sobre id inexistente. | `ERR_GATE_PROPOSAL_NOT_FOUND`. | Verde. |

### P7 · Helper de intercalado determinista

**Archivo:** `packages/approval-gate/tests/helpers/interleaving-store.ts`

**Criterio de aceptación:** envuelve `InMemoryApprovalStore` y permite pausar una operación en un punto exacto (`afterGetProposal`, `beforeSaveApproval`, `afterInvalidateApprovals`, `beforeSaveProposal`) con promesas resueltas a mano; no usa timers, no cambia el código de producción y pasa `pnpm typecheck`.

Esbozo del contrato (no implementado acá):

```ts
export class InterleavingStore implements ApprovalStore {
  constructor(inner?: InMemoryApprovalStore);
  holdAt(point: InterleavePoint): void;   // arma una barrera en ese punto
  reached(point: InterleavePoint): Promise<void>; // resuelve cuando la operación llegó
  release(point: InterleavePoint): void; // deja continuar
  failNext(operation: "saveProposal" | "saveApproval"): void; // para G-CC6/G-CC7
}
```

### P8 · Concurrencia `edit`/`decide` y decisiones simultáneas

**Archivo:** `packages/approval-gate/tests/gate.concurrency.test.ts`

**Criterio de aceptación:** para cada intercalado posible de un escenario, el estado final cumple el invariante; ningún caso depende del scheduling del event loop ni de sleeps.

| Caso | Intercalado | Invariante esperado | Hoy |
| --- | --- | --- | --- |
| G-CC1 | `decide` lee v1 → `edit` completa v2 → `decide` guarda. | `check(v1)` y `check(v2)` niegan; ninguna aprobación válida sobrevive a la edición. | Rojo (H5). |
| G-CC2 | `edit` invalida → `decide` guarda → `edit` guarda v2. | Igual que G-CC1. | Rojo (H5). |
| G-CC3 | Dos `edit` en paralelo sobre v1. | Exactamente una v2, o v2 y v3; nunca dos filas con la misma `(documentId, version)`. | Rojo en memoria (H12: la memoria no replica `UNIQUE (document_id, version)`); en Postgres una viola el índice. |
| G-CC4 | Dos `decide("approved")` en paralelo. | Como máximo una aprobación válida; sin excepción cruda. | Rojo (H6). |
| G-CC5 | `decide("approved")` y `decide("rejected")` en paralelo. | Como máximo una válida; el veredicto final sigue una política determinista (p. ej. rechazo gana). | Parcial: una válida como mucho, pero el resultado depende del orden (H7). |
| G-CC6 | `edit` con `saveProposal` forzado a fallar. | La aprobación anterior sigue válida (rollback o validar antes de invalidar). | Rojo (H10). |
| G-CC7 | `decide` con `saveApproval` forzado a fallar. | La aprobación anterior sigue válida. | Rojo (H10). |
| G-CC8 | `check` devuelve `allowed`, después se edita, después se vuelve a consultar. | El primer veredicto no es un permiso: la salida debe revalidar o consumir la aprobación (fuera de la compuerta hoy). Se prueba el segundo `check` negado y se documenta el TOCTOU. | Parcial: el segundo check niega; el TOCTOU queda abierto (H11). |

### P9 · Pruebas contra Postgres (bloqueadas)

**Archivo:** `packages/approval-gate/tests/postgres/gate.postgres.test.ts`

**Prerrequisitos:** `packages/approval-gate/src/postgres-store.ts` (no existe), Postgres en Docker y las migraciones aplicadas. **Criterio de aceptación:** el archivo se salta entero si no está `WIRES_TEST_DATABASE_URL`; corre con un rol no superusuario (para que RLS y privilegios sean reales); cada caso limpia su estado.

| Caso | Qué prueba | Esperado |
| --- | --- | --- |
| G-PG1 | Índice único parcial (`001_approval_gate.sql:19-22`). | Dos INSERT con `valida = true` para la misma propuesta: el segundo falla con `23505`. |
| G-PG2 | FK `proposal_id → wires_proposals` (`001_init.sql:153-156`). | Una aprobación con propuesta inexistente falla. Aplicando solo la migración de `approval-gate` (sin FK), no falla: documenta H12. |
| G-PG3 | Orden de decisiones con el mismo `decidido_en`. | `latestApproval` es determinista (requiere desempate explícito, H7). |
| G-PG4 | Dos conexiones que aprueban a la vez. | Exactamente una válida; el segundo llamador recibe un resultado de dominio, no `23505` crudo. |
| G-PG5 | Dos conexiones: una edita y otra decide. | Ninguna aprobación válida para la versión superada (requiere lock o `superseded_at`, H4/H5). |
| G-PG6 | `saveApproval` falla dentro de la transacción. | La invalidación anterior hace rollback (H10). |
| G-PG7 | INSERT directo con actor `'   '` y justificación `'   '`. | Hoy el `CHECK` de longitud lo acepta (ver 15 D3); debe rechazarse con `btrim`. |

### P10 · Cambios de producción que el plan exige (fuera del alcance de esta tarea)

No se implementaron; se listan para que las pruebas rojas tengan destino.

| Archivo | Cambio | Criterio de aceptación |
| --- | --- | --- |
| `packages/approval-gate/src/gate.ts` | `decide` recalcula el hash del contenido y rechaza si no coincide (H13). | G-HT4 verde. |
| `packages/approval-gate/src/gate.ts` | `decide` y `check` rechazan propuestas superadas (H4). | G-ED5 y G-CC1 verdes. |
| `packages/approval-gate/src/gate.ts` | Validar y transaccionar antes de invalidar (H10). | G-ED7, G-VA8, G-CC6 y G-CC7 verdes. |
| `packages/approval-gate/src/gate.ts` | `check` captura errores de schema y devuelve veredicto (H8). | G-HT8 verde. |
| `packages/approval-gate/src/store.ts` | `InMemoryApprovalStore` impone «a lo sumo una válida» y agrega consulta de versión vigente (H6/H4). | G-CC3 y G-CC4 verdes; G-ED5 verde junto con el cambio de `gate.ts`. |
| `packages/approval-gate/migrations/001_approval_gate.sql` | Desempate de `latestApproval` (secuencia o `(decidido_en, id)`), `btrim` en los `CHECK` y una sola fuente de migración (H7/H12). | G-PG3 y G-PG7 verdes. |
| `packages/core/src/schemas/approval.ts` | Código de veredicto nuevo si se adopta `STALE_VERSION` (o reutilizar `NO_APPROVAL`). | El schema y los tests usan el mismo código. |

## Qué no verifiqué

- **No ejecuté la suite ni el typecheck:** no hay `node_modules` en el repo y la tarea prohíbe instalar dependencias. Los casos marcados «hoy: rojo» son trazas estáticas del código, no fallos observados.
- **No corrí Postgres** ni apliqué ninguna de las dos migraciones; los casos G-PG* son un plan, no resultados.
- **No existe el store Postgres de la compuerta**, el ejecutor, el outbox fiscal, el puente de Power Automate ni la consola: lo que depende de esas piezas es análisis de contrato, no comportamiento.
- **No implementé ninguno de los tests propuestos** ni el helper de intercalado; no pude verificar el comportamiento runtime de Zod 4.6.7 ni de Vitest 3.2.4.
- **No revisé la paridad con `decide_approval` de warden** (no está en este repo); solo cito lo que dice el ADR 0002.
- **No repetí el análisis profundo de hash** (`16-hash-tampering.md`) ni el de bypass de la compuerta (`15-approval-bypass.md`): este informe se limita a convertirlos en casos de prueba y a agregar lo específico de doble decisión y concurrencia.
- **No hice revisión de seguridad completa** de la compuerta ni del resto de `packages/core` (cr-id, money, redact, untrusted): otros informes de la ola.
- **No hay historial de git** (rama `main` sin commits): no pude comparar versiones ni atribuir cambios.
- **No edité código ni configuración:** este informe es el único archivo escrito.
