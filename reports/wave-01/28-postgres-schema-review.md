# 28 · Revisión del esquema PostgreSQL: migraciones vs. schemas de `@wires/core`

- **Repo:** `C:\Users\solan\Documents\Personal\Hacks\wires` (rama `main`, sin commits; todo el árbol está sin versionar).
- **Tarea:** tarea acotada de solo lectura. No se editó código ni configuración; este informe es el único archivo escrito.
- **Insumos:** el spec `C:\Users\solan\Downloads\spec-bot-rpa.md` (sección «Tablas en Postgres»), `packages/wires-core/migrations/001_init.sql`, `packages/approval-gate/migrations/001_approval_gate.sql`, `packages/core/src/schemas/{primitives,invoice,proposal,approval,audit}.ts`, `packages/wires-core/src/ports.ts`, `packages/core/src/{money,cr-id,audit-chain}.ts`, `packages/approval-gate/src/{gate,store}.ts`, `evals/wires/metrics.md`, `docs/wires/{seguridad,glosario}.md` y los informes vecinos 02, 04, 06, 09, 11, 15, 16 y 22.
- **Método:** lectura estática. No se ejecutó Postgres, ni las migraciones, ni SQL, ni la suite: el repo no tiene `node_modules` y la tarea prohíbe instalar dependencias.

## Contexto

`wires` es hoy un esqueleto de contratos y documentación. Las dos migraciones son el **único** contrato de persistencia que existe: ningún archivo TypeScript del repo consulta las tablas `wires_*` (búsqueda de `wires_documents|wires_proposals|wires_approvals|wires_executions|wires_audit_events` en `*.ts`: sin coincidencias), no hay driver de Postgres en ningún `package.json`, no hay runner de migraciones y no existe un store Postgres de la compuerta (`packages/approval-gate/src/store.ts:5-15` solo declara el puerto y la versión en memoria). Es decir: el esquema todavía no se usa, pero es lo que se usará cuando se escriba el primer store real.

Las piezas a comparar:

| Pieza | Ruta | Qué define |
| --- | --- | --- |
| Migración completa | `packages/wires-core/migrations/001_init.sql` (310 líneas) | `wires_tenants`, `wires_documents`, `wires_rule_results`, `wires_proposals`, `wires_approvals`, `wires_executions`, `wires_audit_events`, índices y notas de diseño |
| Migración de la compuerta | `packages/approval-gate/migrations/001_approval_gate.sql` (22 líneas) | Vuelve a crear `wires_approvals` y sus dos índices |
| Schemas de dominio | `packages/core/src/schemas/*.ts` | `ParsedInvoice`, `Proposal`, `ProposalContent`, `Approval`, `AuditEvent`, primitivas (clave, cédula, hash, moneda, fecha) |
| Tipos de persistencia | `packages/wires-core/src/ports.ts` | `DocumentRecord`, `DocumentEstado`, `DocumentStorePort` |
| Modelo de dinero | `packages/core/src/money.ts` | Escala fiscal de 5 decimales (`FISCAL_MINOR_SCALE = 100_000n`) y centavos CRC (2 decimales) |

Severidad: **Alto** = una vez en producción permite perder una garantía central (aprobación, auditoría, aislamiento) o rompe la integración entre capas de forma silenciosa; **Medio** = lo permite bajo una condición adicional, o debilita la validación; **Bajo** = robustez, higiene o rendimiento. No uso **Crítico** porque hoy no hay nada desplegado: hablo de lo que pasaría al conectar el primer store real.

### Veredicto por tema

| Tema | Estado del esquema | Veredicto |
| --- | --- | --- |
| **Clave única por tenant** (R4) | `UNIQUE (tenant_id, clave)` en `001_init.sql:84-85` | **Bien en lo esencial.** Falta idempotencia por elemento de cola, dedupe por hash de artefacto y manejo del caso PDF/OCR (`clave NOT NULL` vs `DocumentRecord.clave: string \| null`). |
| **Una sola aprobación válida** | Índice parcial `(proposal_id) WHERE valida` en ambas migraciones | **Cumple solo la versión estrecha.** No ata `valida` a `decision='approved'` ni al `content_hash` de la propuesta, no es por documento/versión vigente y no hay consumo único. |
| **Cadena de auditoría** | `wires_audit_events` + índice `(tenant_id, prev_hash)` | **Estructuralmente incompleta.** El enum de tipo coincide exacto con Zod y el índice impide bifurcar, pero no hay FK de `prev_hash`, el génesis no es único y el enum de actor no coincide con Zod. El análisis profundo está en el informe 22. |
| **RLS / multi-tenant** | Ninguna tabla con RLS; solo `wires_documents` y `wires_audit_events` tienen `tenant_id` propio | **Ausente.** Aislamiento hoy: FKs, índices y disciplina de la aplicación. Falta denormalizar tenant, FKs compuestas, políticas, roles y contexto de sesión. |

## Hallazgos

### A. Estructura de las migraciones

**S-A1 · Alto · Dos migraciones crean `wires_approvals` con shapes distintos y gana la primera.**
`001_init.sql:153-173` la crea con `proposal_id REFERENCES wires_proposals (id) ON DELETE RESTRICT` y `decidido_en timestamptz NOT NULL DEFAULT now()`. `001_approval_gate.sql:5-14` la crea sin FK y sin default. Ambas usan `CREATE TABLE IF NOT EXISTS` (y los mismos nombres de índice con `IF NOT EXISTS`), así que si corre primero la de `approval-gate`, la de `wires-core` no agrega nunca la FK ni el default, en silencio. El header de `001_init.sql:4-6` advierte exactamente el problema pero no lo previene. Ya está reportado en 09 H4, 11, 15 B6, 16 y 22 F-F2; lo retomo acá porque es el hallazgo estructural raíz de todo lo demás.

**S-A2 · Medio · No hay ledger, orden ni dueño único de migraciones.**
No existe `schema_migrations`, ni script de migración en `package.json:16-26`, ni un paquete dueño. Dos paquetes (`wires-core` y `approval-gate`) reclaman la misma tabla. Tampoco hay `BEGIN/COMMIT` en `001_approval_gate.sql` (la de `wires-core` sí envuelve todo en `BEGIN`/`COMMIT`, `001_init.sql:16,310`): un fallo a mitad deja la tabla sin índice.

**S-A3 · Bajo · La idempotencia documentada es más débil de lo que sugiere el comentario.**
`IF NOT EXISTS` no redefine shapes existentes. Si una migración previa creó una tabla distinta, los índices posteriores pueden fallar (bien, ruidosamente) o no crearse (mal, en silencio) según el caso. No hay verificación de shape post-migración.

### B. `wires_documents` vs `DocumentRecord`, `ParsedInvoice` y primitivas

Mapeo columna a campo (`001_init.sql:38-81` contra `packages/wires-core/src/ports.ts:75-99`):

| Spec / `DocumentRecord` | SQL | Diferencia |
| --- | --- | --- |
| `id` | `id uuid PRIMARY KEY` | OK |
| `tenantId` | `tenant_id uuid NOT NULL REFERENCES wires_tenants` | OK; falta que salga de la sesión, no del payload (ver H) |
| `clave: string \| null` | `clave text NOT NULL CHECK (~ '^[0-9]{1,50}$')` | **Bloquea el caso PDF sin clave**; además admite 1-49 dígitos |
| `tipo: string` | `tipo text NOT NULL CHECK (FE, TE, NC, ND, FEC, FEE, OTRO)` | Coincide exacto con `TipoComprobanteSchema` (`invoice.ts:10-18`) |
| `emisorId: string \| null` | `emisor_id text NOT NULL CHECK (length BETWEEN 9 AND 20)` | Nullabilidad distinta; no valida el charset normalizado |
| `receptorId: string \| null` | `receptor_id text NOT NULL CHECK (length BETWEEN 9 AND 20)` | Ídem |
| `fechaEmision: string \| null` | `fecha_emision timestamptz NOT NULL` | Nullabilidad distinta |
| `total: string \| null` | `total_minor numeric(15,2) NOT NULL CHECK (>= 0)` | Pierde precisión fiscal; el nombre «minor» no coincide con lo que guarda |
| `moneda: string \| null` | `moneda text NOT NULL DEFAULT 'CRC' CHECK (CRC, USD)` | Nullabilidad distinta |
| `xmlSha256: string` | `xml_sha256 text NOT NULL CHECK hex64` | Coincide con `Sha256HexSchema` (`primitives.ts:8`) |
| `artifactRef: string` | `artifact_ref text NOT NULL CHECK (> 0)` | OK |
| `fuente: gmail \| manual` | `fuente text NOT NULL CHECK (gmail, manual)` | OK |
| `uipathQueueItemId: string \| null` | `uipath_queue_item_id text` | OK, pero sin unicidad |
| `deadlineAt: string \| null` | `deadline_at timestamptz` | OK, pero sin relación con `fecha_emision` |
| `estado: DocumentEstado` | `estado text NOT NULL DEFAULT 'RECIBIDO' CHECK (...)` | **Enums distintos** |
| `invoice: ParsedInvoice \| null` | — | **No hay columna** |
| `reglas: [...]` | `wires_rule_results` | OK como tabla aparte |
| `securityFlags: string[]` | — | **No hay columna** |
| `createdAt` | `creado_en timestamptz NOT NULL DEFAULT now()` | OK |

**S-B1 · Alto · El SQL no puede guardar el `DocumentRecord` que el propio repo define.**
`DocumentRecord` permite `null` en `clave`, `emisorId`, `receptorId`, `fechaEmision`, `total` y `moneda` (`ports.ts:78-84`), y el SQL los exige `NOT NULL`. El caso «PDF sin XML» (el que justifica el rango 1..50 de `clave`, `001_init.sql:42-44`) no se puede persistir tal como está; o se inventa un placeholder (que colisiona con el unique por tenant) o se rompe el tipo. Hay que decidir una de dos: el SQL se relaja (`clave` nullable con índice único parcial `WHERE clave IS NOT NULL`, `total`/`moneda` nullable) o `DocumentRecord` se endurece y el flujo PDF usa otro tipo. Hoy hay dos contratos incompatibles.

**S-B2 · Medio · `clave` no distingue XML de OCR.**
`ClaveSchema` exige exactamente 50 dígitos (`primitives.ts:11`) y R1 también; el SQL acepta 1..50. El comentario dice que la relajación es para OCR, pero no hay una columna que diga de dónde salió la clave (`origen: xml | ocr | manual`), así que un XML con clave de 49 dígitos pasaría el CHECK de la base y violaría R1 solo en la aplicación. Propuesta: `clave text` nullable + `clave_origen` + `CHECK (clave IS NULL OR clave ~ '^[0-9]{50}$' OR clave_origen <> 'xml')`.

**S-B3 · Alto · `DocumentEstado` (TS) y `estado` (SQL) no son el mismo enum.**
`ports.ts:65-73`: `RECIBIDO, EN_REVISION, EXCEPCION, DUPLICADO, ARCHIVADO, APROBADO, EJECUTADO, ERROR`. `001_init.sql:66-79`: `RECIBIDO, EN_REVISION, PROPUESTO, APROBADO, EJECUTANDO, REGISTRADO, RECHAZADO, ARCHIVADO, DUPLICADO, EXCEPCION, VENCIDO`. Solo comparten seis valores. `updateEstado(documentId, 'EJECUTADO')` o `'ERROR'` viola el CHECK; y `PROPUESTO`, `EJECUTANDO`, `REGISTRADO`, `RECHAZADO` y `VENCIDO` no existen en TS. Está visto en 04 H4; acá agrego que no hay schema Zod para `DocumentEstado`: vive solo en `ports.ts`, así que la base y el core no tienen una fuente común.

**S-B4 · Medio · Faltan columnas para `ParsedInvoice` y `securityFlags`.**
`ParsedInvoice` (`invoice.ts:60-74`) incluye `feVersion`, `rootElement`, `emisor.nombre`, `emisor.tipoIdentificacion`, `receptor.*`, `lineas[]`, `resumen.*` y `verifiedSignature`. `wires_documents` solo guarda la clave, tipo, fechas, ids de partes, total y moneda. Si `invoice.get` debe devolver el documento parseado, o se re-parsea `artifact_ref` en cada llamada o falta una columna `invoice_json jsonb` (o tablas de líneas). `securityFlags` tampoco tiene dónde vivir (podría ir en `payload_redactado` de auditoría, pero no es lo mismo: se pierde al no haber evento). Propuesta: `invoice_json jsonb` validado por forma, o documentar explícitamente que el parseo es derivado del artefacto y no se persiste.

**S-B5 · Alto · `total_minor numeric(15,2)` pierde la escala fiscal y el signo de NC/ND.**
`DecimalStringSchema` admite hasta 6 decimales (`primitives.ts:14`), `money.ts` trabaja en escala fiscal de 5 decimales y `parseCrMoney` rechaza más decimales que la escala. `numeric(15,2)` **redondea** al insertar (comportamiento documentado de PostgreSQL; no lo medí acá), así que un total con 5 decimales se convierte en uno distinto sin error. Además `CHECK (total_minor >= 0)` y `FilaLibroSchema` con `z.number().nonnegative()` (`proposal.ts:16-18`) rechazan montos negativos, justo lo que una nota de crédito o débito puede representar. Y el nombre `total_minor` sugiere unidad menor cuando la columna guarda unidades mayores con dos decimales: un futuro `parseCrMoney` aplicado dos veces duplicaría o dividiría por 100. Propuesta: guardar entero de unidad menor (`bigint`) + escala de moneda, o `numeric(19,5)` con `CHECK` de escala, y renombrar a `total_importe` o documentar la unidad.

**S-B6 · Medio · Las cédulas no se validan como normalizadas.**
`emisor_id`/`receptor_id` solo tienen `length BETWEEN 9 AND 20`. `CedulaSchema` (`primitives.ts:17-23`) valida además `^\d{9,12}$` o `^\d{4}[A-Z0-9]{5,6}$` sobre el valor normalizado por `cr-id.ts`. El SQL acepta `'3-101-A00001'` (con guiones), `'  abcdefghi  '` o minúsculas, que nunca van a casar con la cédula del tenant ni entre sí. Propuesta: `CHECK (emisor_id ~ '^[0-9A-Z]{9,20}$')` (y lo mismo para receptor) más la comparación normalizada en la regla R3; `wires_tenants` además no guarda la cédula de la pyme (ver S-H5 y el informe 01, propuesta P6).

**S-B7 · Medio · Falta idempotencia por elemento de cola y dedupe por artefacto.**
`uipath_queue_item_id` tiene un índice **no único** parcial (`001_init.sql:92-94`). Si el robot reintenta el mismo elemento de cola (excepción de sistema, reproceso), puede insertar dos documentos si la clave extraída difiere o si el documento aún no tiene clave. Propuesta: `UNIQUE (tenant_id, uipath_queue_item_id) WHERE uipath_queue_item_id IS NOT NULL`. Tampoco hay unicidad por `(tenant_id, xml_sha256)`; el mismo archivo reenviado con otra clave se procesa dos veces.

**S-B8 · Medio · `fecha_emision timestamptz` y `deadline_at` sin invariante.**
El plazo de 8 días hábiles se calcula en hora de Costa Rica sobre la fecha de emisión. `timestamptz` conserva el instante, pero no la fecha local original si el XML trae otro offset; y no hay `CHECK (deadline_at IS NULL OR deadline_at >= fecha_emision)`. Propuesta: guardar `fecha_emision_local date` (o derivarla con `AT TIME ZONE 'America/Costa_Rica'`) y el CHECK.

**S-B9 · Medio · `ON DELETE CASCADE` borra evidencia de documentos y propuestas.**
`wires_rule_results` y `wires_proposals` cuelgan de `wires_documents` con `ON DELETE CASCADE` (`001_init.sql:103,122`). Si se borra un documento sin aprobaciones, desaparecen reglas y propuestas sin rastro; con aprobaciones, el borrado falla por el `RESTRICT` de la aprobación (comportamiento confuso pero fail-closed). Para un sistema fiscal con bitácora, lo correcto es `RESTRICT` o borrado lógico (`archived_at`) y que la evidencia sobreviva.

**S-B10 · Bajo · No hay máquina de estados ni concurrencia optimista en documentos.**
`estado` es un `text` con CHECK de valores, sin transiciones permitidas: un `UPDATE` puede pasar de `ARCHIVADO` a `REGISTRADO` o de `DUPLICADO` a `APROBADO`. Tampoco hay `actualizado_en` ni `version` para detectar dos workers que procesan el mismo documento. Propuesta: trigger de transiciones (o estados derivados de eventos de auditoría) y `version integer` con `UPDATE ... WHERE version = $n`.

### C. `wires_rule_results`

**S-C1 · Medio · Es la única tabla sin contraparte TS y con un enum más angosto.**
Columnas del spec: todas presentes (`document_id`, `regla`, `ok`, `detalle`, `evaluado_en`) más la PK `(document_id, regla)` que habilita el UPSERT. Pero `RuleLike.regla` es `string` (`proposal-builder.ts:4-8`) y el CHECK fija `R1..R8`: si mañana se agrega una regla de seguridad o R9, la base rechaza el resultado. Además el UPSERT pisa la evaluación anterior sin historial; la auditoría (`RULE_EVALUATED`) sería la única memoria. Propuesta: `regla text` con CHECK compartido desde un enum de core, y una tabla append-only de evaluaciones si se necesita historial.

### D. `wires_proposals` vs `ProposalSchema` / `ProposalContentSchema`

| `Proposal` / `ProposalContent` | SQL | Diferencia |
| --- | --- | --- |
| `id` | `id uuid PRIMARY KEY` | OK |
| `documentId` | `document_id uuid NOT NULL REFERENCES ... CASCADE` | OK |
| `version` | `version integer NOT NULL CHECK (> 0)` + `UNIQUE (document_id, version)` | OK; el store en memoria no lo replica (15 B2) |
| `action` | `accion CHECK (ACCEPT, PARTIAL, REJECT)` | Coincide exacto |
| `cuentaContable` (1..64) | `cuenta_contable CHECK (1..64)` | Coincide en `Proposal`; `ProposalContent` no tiene máximo |
| `motivo` (3..2000) | `motivo CHECK (3..2000)` | Coincide en `Proposal`; `ProposalContent` no tiene máximo |
| `mensajeReceptorXml: string \| null` | `mensaje_receptor_xml text` | **CHECK cruzado distinto** |
| `filaLibro: FilaLibro \| null` | `fila_libro_json jsonb` | Sin validación estructural |
| `explicacionAgente` (1..4000) | `CHECK (1..4000)` | Coincide |
| `modeloUsado` (1..200) | `CHECK (1..200)` | Coincide |
| `contentHash` | `content_hash CHECK hex64` | Coincide en formato; la base no puede recalcularlo |
| `creadoEn` | `creado_en timestamptz DEFAULT now()` | OK |

**S-D1 · Medio · El CHECK del XML es más estricto que Zod (y más débil en otro sentido).**
`001_init.sql:138`: `CHECK (accion = 'REJECT' OR mensaje_receptor_xml IS NOT NULL)`. `ProposalContentSchema` permite `mensajeReceptorXml: null` para cualquier acción (`proposal.ts:52`), y la compuerta crea y aprueba esa propuesta sin quejarse (`gate.ts:51-59`); al insertar en Postgres, falla. Es el caso 02 H14 / 09 H7. Al revés, el SQL acepta `''` (cadena vacía) mientras Zod exige `min(1)`. Propuesta: alinear en un solo lado (la compuerta debería exigir XML para ACCEPT/PARTIAL, que es la intención del spec) y agregar `CHECK (mensaje_receptor_xml IS NULL OR length(btrim(mensaje_receptor_xml)) > 0)`.

**S-D2 · Medio · `fila_libro_json` acepta cualquier JSON y los montos viajan como float.**
`FilaLibroSchema` es un objeto `.strict()` con diez campos y montos `z.number()` (`proposal.ts:8-21`). El SQL solo dice `jsonb`: acepta `'[]'`, `'null'`, `'{"total": 1e400}'` o un objeto con campos de más. Además, el hash se calcula en TS sobre números flotantes y luego se guarda en `jsonb`; el round-trip `jsonb → JS number → JSON.stringify` puede cambiar la representación y hacer que el rehash no coincida (lo desarrollan 15 E5 y 16). Propuesta: `CHECK (fila_libro_json IS NULL OR jsonb_typeof(fila_libro_json) = 'object')` como mínimo, guardar montos como strings decimales o enteros de unidad menor, y persistir el preimage canónico exacto que se hasheó.

**S-D3 · Medio · La base no puede verificar que `content_hash` sea el hash de la fila.**
`content_hash` solo tiene CHECK de formato. Nada impide insertar una propuesta con hash arbitrario, ni cambiarlo por `UPDATE`. La garantía vive entera en la aplicación. Propuesta: columna `content_canonical text NOT NULL` con el JSON canónico exacto usado para hashear (y `UNIQUE`), y que la aprobación referencie ese preimage; un trigger con `pgcrypto`/`digest` podría recalcular `sha256(content_canonical)` si se acepta la dependencia. Como mínimo, hacer la fila inmutable (sin `UPDATE` para el rol de app).

**S-D4 · Bajo · Los CHECK de texto no recortan espacios.**
`motivo`, `cuenta_contable`, `explicacion_agente` y `modelo_usado` aceptan `'   '` (tres espacios) porque miden longitud cruda. Zod tampoco recorta, pero la compuerta sí lo hace para actor/justificación. Propuesta: `length(btrim(x))` en los mínimos.

**S-D5 · Bajo · `ProposalContentSchema` es más laxo que `ProposalSchema`.**
`ProposalContent` no limita `cuentaContable` a 64 ni `motivo` a 2000 (`proposal.ts:45-55`), mientras `ProposalSchema` sí. Como el hash se calcula sobre `ProposalContent`, un contenido fuera de límite puede hashearse y aprobarse aunque `ProposalSchema.parse` lo rechace después. Conviene que el preimage use los mismos límites que la fila.

### E. `wires_approvals` vs `ApprovalSchema`

| `Approval` | SQL (versión `wires-core`) | Diferencia |
| --- | --- | --- |
| `id` | `id uuid PRIMARY KEY` | OK |
| `proposalId` | `proposal_id uuid NOT NULL REFERENCES wires_proposals` | FK solo en una de las dos migraciones (S-A1) |
| `contentHash` | `content_hash CHECK hex64` | Formato OK; sin vínculo al hash de la propuesta |
| `decision` | `CHECK (approved, rejected)` | Coincide exacto |
| `actor` (1..256) | `CHECK (length > 0)` | Sin máximo ni `btrim` |
| `justificacion` (3..2000) | `CHECK (length >= 3)` | Sin máximo ni `btrim` |
| `decididoEn` | `timestamptz NOT NULL DEFAULT now()` (o sin default) | OK; sin desempate |
| `valida` | `boolean NOT NULL DEFAULT false` | Sin CHECK contra `decision` |

**S-E1 · Alto · `valida = true` no exige `decision = 'approved'`.**
El CHECK solo valida el enum de `decision`. Un `INSERT`/`UPDATE` directo puede dejar una fila `rejected` con `valida = true`; el índice parcial la cuenta como «la aprobación válida» de la propuesta y bloquea una aprobación real. La compuerta escribe `valida: input.decision === "approved"` (`gate.ts:157`), pero eso es código, no invariante. Propuesta: `CHECK (NOT valida OR decision = 'approved')`.

**S-E2 · Alto · La base no ata `content_hash` al de la propuesta.**
La FK es solo `proposal_id`. Se puede insertar `valida = true` con cualquier hash de 64 hex, incluido el de otra propuesta o uno inventado. La compuerta copia el hash (`gate.ts:152`), pero un segundo escritor o un bug no tienen freno. Propuesta: `UNIQUE (id, content_hash)` en `wires_proposals` (trivial porque `id` ya es único) + `FOREIGN KEY (proposal_id, content_hash) REFERENCES wires_proposals (id, content_hash)`, o un trigger equivalente. Es la propuesta INV-03 del informe 15, acá en su forma SQL concreta.

**S-E3 · Alto · «Una sola aprobación válida» es por propuesta, no por documento ni por versión vigente.**
El índice parcial `(proposal_id) WHERE valida` (en ambas migraciones) garantiza una por propuesta. Pero cada versión es una fila nueva de `wires_proposals` con su propio id: v1 y v2 pueden tener simultáneamente una aprobación válida, y una aprobación de v1 puede seguir `valida = true` después de editada v2 (la compuerta solo invalida las de la propuesta que se edita, `gate.ts:95`). El `check()` de la compuerta rechaza versiones viejas solo si el store las compara con la última; la base no lo sabe. Propuesta: `superseded_at` (o `vigente boolean`) en propuestas, trigger que invalide aprobaciones al insertar una versión mayor del mismo documento, y que el índice parcial de aprobaciones válidas se limite a propuestas vigentes (vía trigger, porque un índice no puede mirar otra tabla).

**S-E4 · Alto · No hay consumo único de la aprobación.**
`wires_approvals` no tiene `consumed_at` ni una clave idempotente; `wires_executions` solo impide dos ejecuciones **vivas** por `(approval_id, paso)` (`001_init.sql:213-215`). Terminada una ejecución `OK`, la misma aprobación puede lanzar otra ejecución del mismo paso y escribir dos veces la fila del libro o mandar dos Mensajes Receptores. Está en 15 A4 y seguridad S4. Propuesta: `consumed_at timestamptz` + `UNIQUE (approval_id, paso)` o `UNIQUE (approval_id, paso, intento)` con un `idempotency_key` provisto por el ejecutor.

**S-E5 · Medio · La aprobación es mutable y la invalidación no deja rastro en la base.**
`valida` es una columna `boolean` con `UPDATE` permitido; el rol de aplicación puede volver a poner `true` una aprobación invalidada (16). No hay trigger que registre `APPROVAL_INVALIDATED` ni privilegios separados. Propuesta: aprobaciones append-only para el rol de app (solo INSERT), invalidación por `UPDATE` de una columna controlada por función `SECURITY DEFINER` o por evento de auditoría, y `REVOKE UPDATE/DELETE`.

**S-E6 · Medio · `latestApproval` por `decidido_en DESC` no tiene desempate.**
Dos decisiones con el mismo timestamp (el reloj es inyectable) dejan «la última» indeterminada; un rechazo empatado con una aprobación puede resolver en cualquiera. Propuesta: columna `seq bigint GENERATED ALWAYS AS IDENTITY` (o `decidido_en, id` como orden determinista) y que el índice sea `(proposal_id, seq DESC)`.

**S-E7 · Bajo · Los límites de longitud no coinciden con `ApprovalSchema`.**
Falta el máximo 256 de `actor` y 2000 de `justificacion`, y `btrim` en ambos. Es el hallazgo 15 D3 / 06 H4.

### F. `wires_executions`

No hay tipo TS para esta tabla: el SQL es el único contrato (`001_init.sql:181-206`). Columnas del spec: `id, approval_id, paso, estado, intento, respuesta_ref, pad_run_id, terminado_en`; todas están, más `creado_en`.

**S-F1 · Alto · La FK a `approval_id` no prueba que la aprobación fuera válida.**
Nada impide colgar una ejecución de una aprobación `rejected`, `valida = false`, de otra propuesta o de una versión superada. Es 15 A3. Propuesta: trigger que al insertar verifique `valida`, `decision='approved'` y que la aprobación no esté consumida; o ejecutar el INSERT solo desde una función `SECURITY DEFINER` que haga la verificación y marque `consumed_at` en la misma transacción.

**S-F2 · Medio · Falta unicidad de éxito terminal por `(approval_id, paso)`.**
El índice parcial solo cubre `PENDIENTE`/`EN_CURSO`. Dos corridas exitosas (o una exitosa y otra posterior) son posibles. Propuesta: `UNIQUE (approval_id, paso) WHERE estado = 'OK'` si la semántica es «un éxito por paso», o una clave de idempotencia por intento.

**S-F3 · Medio · Faltan columnas que las métricas y la auditoría ya asumen.**
`metrics.md:154-156` consulta `e.document_id` en `wires_executions`, columna que no existe; el JOIN tendría que ser `executions → approvals → proposals → documents`. `metrics.md:140` usa `estado = 'ok'` en minúscula mientras el CHECK es `'OK'` (ya visto en 22 F-E4). Además no hay `ambiente ('sandbox'|'produccion')` (informe 25) ni snapshot del `content_hash` ejecutado (22 P0-6), que son los datos que prueban qué contenido salió. Propuesta: `document_id uuid` (o vista), `approval_content_hash`, `fila_libro_sha256`, `ambiente`, y corregir la métrica.

**S-F4 · Bajo · `intento BETWEEN 1 AND 3` no coincide con «máximo 3 reintentos».**
Tres reintentos implican hasta cuatro intentos; el CHECK permite tres intentos en total. Es una ambigüedad de semántica: hay que elegir y documentarla. Además `pad_run_id` no es único: dos filas pueden declarar la misma corrida de Power Automate.

**S-F5 · Bajo · `respuesta_ref` y `pad_run_id` no tienen CHECK de coherencia con `paso`.**
Una ejecución `paso = 'hacienda'` puede terminar `OK` sin `respuesta_ref`, y una `pad` sin `pad_run_id`. Propuesta: `CHECK (paso <> 'pad' OR estado <> 'OK' OR pad_run_id IS NOT NULL)` (y análogo para Hacienda), más un CHECK de no-vacío.

### G. `wires_audit_events` vs `AuditEventSchema`

| `AuditEvent` | SQL | Diferencia |
| --- | --- | --- |
| `id` | `id uuid PRIMARY KEY` | OK |
| `tenantId` | `tenant_id uuid NOT NULL REFERENCES wires_tenants` | OK |
| `documentId: uuid \| null` | `document_id uuid REFERENCES wires_documents ON DELETE SET NULL` | Nullabilidad coincide; falta FK compuesta de tenant |
| `tipo` (11 valores) | `CHECK` con los mismos 11 | **Coincide exacto** (lo bueno del esquema) |
| `actorType: 'RULE'\|'AGENT'\|'HUMAN'\|'ROBOT'\|'SYSTEM'` | `actor CHECK ('rule','agent','human','robot','system')` | **Mayúsculas vs minúsculas** |
| `actorId: string` (1..256) | `actor_id text NOT NULL CHECK (length > 0)` | Sin máximo |
| `payloadRedactado: record` | `payload_redactado jsonb NOT NULL DEFAULT '{}'` | OK de tipo; sin validación de contenido |
| `prevHash: hex \| null` | `prev_hash text CHECK (~ hex64)` | OK de formato |
| `eventHash: hex` | `event_hash text NOT NULL CHECK (~ hex64) UNIQUE` | OK |
| `creadoEn` | `timestamptz NOT NULL DEFAULT now()` | OK |

**S-G1 · Alto · El enum de actor no coincide entre Zod y la base.**
`AuditActorTypeSchema` usa mayúsculas (`audit.ts:4`); el CHECK usa minúsculas (`001_init.sql:242`). Insertar el objeto que produce `AuditEventSchema.parse` viola el CHECK. Además el schema llama `actorType` a la columna `actor`. Propuesta: un solo enum canónico (recomiendo mayúsculas en TS y minúsculas en la base con un mapeo explícito probado, o mayúsculas en ambos), y un test de round-trip.

**S-G2 · Medio · No hay FK de `prev_hash` a un `event_hash` del mismo tenant.**
Un evento puede apuntar a un hash inexistente, a otro tenant o a sí mismo. El índice `(tenant_id, prev_hash)` solo evita dos sucesores del mismo padre. Propuesta (detallada en 22 P0-2): `UNIQUE (tenant_id, event_hash)` + `FOREIGN KEY (tenant_id, prev_hash) REFERENCES wires_audit_events (tenant_id, event_hash) DEFERRABLE INITIALLY DEFERRED` + `CHECK (prev_hash IS DISTINCT FROM event_hash)`.

**S-G3 · Alto · El génesis no es único por tenant.**
El índice `(tenant_id, prev_hash) WHERE prev_hash IS NOT NULL` (`001_init.sql:257-259`) excluye los NULL, y en Postgres los NULL son distintos entre sí: nada impide dos o más eventos con `prev_hash NULL` en el mismo tenant. El comentario de `001_init.sql:280-281` afirma lo contrario. Propuesta: `CREATE UNIQUE INDEX ... ON wires_audit_events (tenant_id) WHERE prev_hash IS NULL;`. Ya está en 22 F-B4; lo confirmo contra el DDL.

**S-G4 · Medio · `tenant_id` y `document_id` pueden ser de tenants distintos.**
No hay FK compuesta `(document_id, tenant_id) → wires_documents (id, tenant_id)`. Un evento del tenant B puede citar un documento de A. Lo mismo aplica a propuestas/aprobaciones/ejecuciones (ver S-H3). Propuesta: `UNIQUE (id, tenant_id)` en documentos y FK compuesta `MATCH SIMPLE` (el `document_id NULL` sigue permitido).

**S-G5 · Medio · El hash se calcula sobre el objeto TS, pero se guarda en `jsonb`.**
`hashAuditEvent` hashea el evento canónico de JS (`audit-chain.ts:11-13`). `jsonb` reordena claves y normaliza números; al releer para verificar, el preimage puede diferir aunque no haya tampering (22 F-A4). Propuesta: guardar `payload_redactado` también como texto canónico (o el evento completo canónico) y verificar contra ese texto; o definir y probar la representación estable `jsonb → TS`.

**S-G6 · Bajo · El índice `(tenant_id, creado_en)` no sirve para recorrer la cadena.**
El orden correcto es `prev_hash`; `creado_en` empata dentro de una transacción y depende del reloj (22 F-B1). Mantener el índice para listados, pero no usarlo para verificación. El índice de documento `(document_id, creado_en)` tiene el mismo problema para la vista «¿Por qué?».

**S-G7 · Bajo · `actor_id` sin máximo y sin coherencia semántica.**
No se puede exigir que `APPROVAL_GRANTED` tenga actor `human` ni que `actor_id` coincida con `wires_approvals.actor`. Propuesta: máximo 256 y trigger/constraint por tipo de evento cuando exista el writer.

### H. RLS y multi-tenant

**S-H1 · Alto · No hay RLS en ninguna tabla.**
Ni `ENABLE ROW LEVEL SECURITY`, ni políticas, ni roles, ni contexto de sesión. La migración lo declara pendiente (`001_init.sql:295-302`) y el modelo de amenaza lo marca como brecha S12 (`seguridad.md:118`). Hoy el aislamiento depende de que cada consulta filtre por tenant; un `WHERE` olvidado expone otro tenant.

**S-H2 · Alto · Cuatro tablas de negocio no tienen `tenant_id` propio.**
`wires_rule_results`, `wires_proposals`, `wires_approvals` y `wires_executions` se aíslan por join con `wires_documents` (y aprobaciones/ejecuciones con dos o tres joins). Una política RLS sobre ellas tendría que repetir ese join en cada `USING`/`WITH CHECK`, con costo y riesgo de error. Propuesta: denormalizar `tenant_id` en las cuatro (FK compuesta al padre), y que el `tenant_id` lo ponga un trigger desde el padre, no el cliente.

**S-H3 · Alto · Las FKs no impiden referencias cruzadas entre tenants.**
Las FKs son por id UUID simple. Un usuario del tenant B con el UUID de una propuesta de A puede crear una aprobación o una ejecución colgada de ella si la aplicación no autoriza. Con `tenant_id` denormalizado y FKs compuestas `(proposal_id, tenant_id) → wires_proposals (id, tenant_id)`, la base misma lo impide (segunda capa, no autorización).

**S-H4 · Alto · Faltan políticas, roles y FORCE RLS.**
Un plan mínimo de RLS:
1. Rol de aplicación `NOSUPERUSER NOBYPASSRLS`, dueño distinto del rol de migraciones.
2. `ALTER TABLE ... ENABLE ROW LEVEL SECURITY; ALTER TABLE ... FORCE ROW LEVEL SECURITY;` (sin `FORCE`, el dueño de la tabla ignora las políticas).
3. Contexto por transacción: `SET LOCAL app.tenant_id = '<uuid>'`; las políticas usan `nullif(current_setting('app.tenant_id', true), '')::uuid`. Sin contexto, `tenant_id = NULL` no matchea: falla cerrado.
4. Políticas `USING` para SELECT/UPDATE/DELETE y `WITH CHECK` para INSERT/UPDATE, por tabla.
5. `wires_audit_events`: SELECT por tenant, INSERT con `WITH CHECK`, sin UPDATE/DELETE; `wires_tenants`: `USING (id = app_tenant())`.
6. Pruebas con dos tenants y un rol no superusuario.

**S-H5 · Medio · `wires_tenants` no guarda la cédula de la pyme.**
Solo `id`, `slug`, `creado_en` (`001_init.sql:24-29`). R3 (receptor es la pyme) no tiene contra qué comparar; el informe 01 lo propone como `002_tenant_identificacion.sql`. También falta el resto de la identidad (nombre, ambiente Hacienda) para operar.

**S-H6 · Medio · El pool de conexiones puede filtrar el tenant entre transacciones.**
Si se usa `SET app.tenant_id` (sin `LOCAL`), la conexión vuelve al pool con el tenant anterior y la siguiente petición hereda otro tenant. Las políticas deben acompañarse de `SET LOCAL` dentro de una transacción y de `DISCARD ALL`/reset al devolver la conexión. Es un riesgo operacional tanto como de esquema.

**S-H7 · Medio · `slug` global único, pero sin política de alta/baja de tenants.**
`UNIQUE` de `slug` está bien. No hay `deleted_at` ni política de retención; `ON DELETE RESTRICT` en documentos/auditoría protege los datos, pero bloquea la baja de un tenant para siempre. Decidir borrado lógico o exportación + purga con ancla de auditoría.

### I. Índices: inventario

| Tabla | Índice | Veredicto |
| --- | --- | --- |
| `wires_documents` | `(tenant_id, clave)` único | **Mantener**: es R4 |
| | `(tenant_id, estado, deadline_at ASC NULLS LAST)` | **Mantener** para bandeja por estado; un vigilante que barra varios estados necesita además un parcial `(deadline_at) WHERE estado IN (...)` |
| | `(uipath_queue_item_id) WHERE NOT NULL` | **Cambiar a único** por `(tenant_id, uipath_queue_item_id)` (S-B7) |
| | — | **Falta** `(tenant_id, xml_sha256)` para dedupe de artefacto |
| `wires_rule_results` | PK `(document_id, regla)` | **Mantener** |
| `wires_proposals` | `UNIQUE (document_id, version)` | **Mantener**: es la única defensa de versión |
| | `(document_id, version DESC)` | **Redundante**: un btree `(document_id, version)` se recorre al revés; el prefijo ya lo cubre el unique |
| | `(content_hash)` | Útil para reconciliación; **falta** el `UNIQUE (id, content_hash)` que necesita la FK compuesta de S-E2 |
| `wires_approvals` | `(proposal_id, decidido_en DESC)` | **Mantener**, pero reemplazar el orden por `seq DESC` (S-E6) |
| | `(proposal_id) WHERE valida` | **Mantener**: una válida por propuesta; insuficiente por documento (S-E3) |
| | — | **Falta** `(proposal_id, content_hash)` si se agrega la FK compuesta |
| `wires_executions` | `(approval_id, creado_en DESC)` | **Mantener** |
| | `(approval_id, paso) WHERE estado IN ('PENDIENTE','EN_CURSO')` | **Mantener**; agregar `WHERE estado='OK'` si se adopta S-F2 |
| | — | **Falta** parcial `(creado_en) WHERE estado = 'PENDIENTE'` para el worker de outbox |
| `wires_audit_events` | `UNIQUE (event_hash)` | **Mantener** |
| | `(tenant_id, prev_hash) WHERE prev_hash IS NOT NULL` | **Mantener**, y agregar el único de génesis (S-G3) |
| | `(document_id, creado_en)` | **Mantener** para la vista; no para ordenar la cadena (S-G6) |
| | `(tenant_id, creado_en)` | **Mantener** para listados |
| | — | **Falta** `UNIQUE (tenant_id, event_hash)` para la FK de S-G2 |

## Riesgos

| # | Riesgo | Impacto | Probabilidad hoy | Mitigación |
| --- | --- | --- | --- | --- |
| R1 | El shape de `wires_approvals` depende del orden de migraciones | La FK puede no existir nunca, en silencio | Alta | Una sola migración dueña + ledger (P0-1) |
| R2 | Aprobación válida sin vínculo al hash/decision propuesta | Se ejecuta contenido no aprobado o una aprobación rechazada | Media/Alta | CHECK + FK compuesta + consumo (P0-3) |
| R3 | Aprobación de versión superada o reutilizada | Se ejecuta contenido obsoleto dos veces | Alta | `superseded_at`, `consumed_at`, triggers (P0-3) |
| R4 | `numeric(15,2)` redondea montos fiscales | Diferencia contable silenciosa | Media | Escala explícita (P0-4) |
| R5 | Enums TS/SQL divergentes (estado, actor) | El writer no puede insertar lo que el core produce | Alta | Enum único compartido (P0-2) |
| R6 | Génesis de auditoría múltiple y `prev_hash` sin FK | Cadena paralela o huérfana no detectable | Alta | Índices/FK de 22 P0-2 (P0-5) |
| R7 | Sin RLS ni FKs compuestas | Fuga o escritura cruzada entre tenants | Media | RLS + tenant denormalizado (P1-1) |
| R8 | Sin consumo único ni idempotencia de ejecuciones | Doble Mensaje Receptor o doble fila en el libro | Media | Claves idempotentes (P0-3) |
| R9 | `CASCADE` borra reglas/propuestas | Pérdida de evidencia fiscal | Media | `RESTRICT` o borrado lógico (P1-3) |
| R10 | Sin ledger ni tests de migración | El esquema real no es el del repo | Alta | Test que aplica migraciones desde cero y en ambos órdenes (P0-1) |

## Propuestas

### P0 · Antes de escribir el primer store Postgres

**P0-1 · Una sola fuente de migraciones, con ledger y prueba de orden.**
Dejar `wires_approvals` en un solo paquete (yo elegiría `wires-core/migrations` como dueño del modelo; `approval-gate` puede tener una migración `ALTER` aditiva o ninguna). Agregar `schema_migrations(version, applied_at, checksum)` y un script `pnpm db:migrate`. Test obligatorio: base vacía → aplicar todas → comparar `pg_dump --schema-only` contra un snapshot; aplicar en el orden inverso de paquetes y comprobar que el shape es el mismo. Borrar el `CREATE TABLE IF NOT EXISTS` duplicado.

**P0-2 · Un contrato único de enums y campos entre Zod y SQL.**
Exportar desde `@wires/core` constantes congeladas (`DOCUMENT_ESTADOS`, `AUDIT_ACTOR_TYPES`, `TIPO_COMPROBANTE`, `PROPOSAL_ACTIONS`, `RULE_CODES`) y usarlas tanto en los `z.enum` como en la generación del SQL (o en un test que parsea el DDL y compara los conjuntos). Resuelve S-B3 y S-G1 de una vez. Definir además `DocumentEstadoSchema` en `schemas/`, no solo en `ports.ts`.

**P0-3 · Autoridad de aprobación y ejecución en la base.**

```sql
-- Propuestas: versión vigente por documento.
ALTER TABLE wires_proposals ADD COLUMN superseded_at timestamptz;
CREATE UNIQUE INDEX wires_proposals_one_current_idx
  ON wires_proposals (document_id) WHERE superseded_at IS NULL;

-- Aprobaciones: una válida por propuesta y solo "approved".
ALTER TABLE wires_approvals
  ADD CONSTRAINT wires_approvals_valid_is_approved CHECK (NOT valida OR decision = 'approved'),
  ADD COLUMN consumed_at timestamptz;

-- La aprobación solo puede referenciar el hash exacto de su propuesta.
ALTER TABLE wires_proposals ADD CONSTRAINT wires_proposals_id_hash_key UNIQUE (id, content_hash);
ALTER TABLE wires_approvals
  ADD CONSTRAINT wires_approvals_proposal_hash_fk
  FOREIGN KEY (proposal_id, content_hash)
  REFERENCES wires_proposals (id, content_hash);

-- Una aprobación se consume una vez por paso.
ALTER TABLE wires_executions ADD CONSTRAINT wires_executions_one_success_per_step
  UNIQUE (approval_id, paso) WHERE estado = 'OK';  -- vía índice parcial
```

Un trigger `BEFORE INSERT` en `wires_proposals` marca `superseded_at` en la versión anterior e invalida sus aprobaciones (`valida = false`, `consumed_at = now()`), escribiendo el evento `APPROVAL_INVALIDATED`. Un trigger en `wires_executions` rechaza approvals no válidas o ya consumidas y marca `consumed_at` en la misma transacción.

**P0-4 · Precisión monetaria y de cédulas.**
`total_minor bigint` (unidad menor) + `moneda_escala smallint`, o `numeric(19,5)` con `CHECK (total_minor = round(total_minor, 2))` si se decide que la factura nunca tiene más de 2 decimales. En `wires_documents`: `CHECK (emisor_id ~ '^[0-9A-Z]{9,20}$')` y lo mismo para `receptor_id`; `clave` nullable con `UNIQUE (tenant_id, clave) WHERE clave IS NOT NULL` y `clave_origen`. En `wires_proposals`: montos de `fila_libro_json` como strings decimales o enteros de unidad menor.

**P0-5 · Invariantes de la cadena de auditoría en el DDL.**

```sql
CREATE UNIQUE INDEX wires_audit_one_genesis_idx
  ON wires_audit_events (tenant_id) WHERE prev_hash IS NULL;

ALTER TABLE wires_audit_events
  ADD CONSTRAINT wires_audit_tenant_event_hash_key UNIQUE (tenant_id, event_hash),
  ADD CONSTRAINT wires_audit_prev_fk
  FOREIGN KEY (tenant_id, prev_hash)
  REFERENCES wires_audit_events (tenant_id, event_hash)
  DEFERRABLE INITIALLY DEFERRED,
  ADD CONSTRAINT wires_audit_no_self_loop CHECK (prev_hash IS DISTINCT FROM event_hash);

CREATE UNIQUE INDEX wires_documents_id_tenant_idx ON wires_documents (id, tenant_id);
ALTER TABLE wires_audit_events
  ADD CONSTRAINT wires_audit_document_tenant_fk
  FOREIGN KEY (document_id, tenant_id) REFERENCES wires_documents (id, tenant_id);
```

Más el mapeo de actor (P0-2). El verificador y el protocolo de append están en el informe 22 (P0-3/P0-4).

### P1 · Antes de producción

**P1-1 · `tenant_id` denormalizado, FKs compuestas y RLS.**

```sql
-- Ejemplo para propuestas; repetir en rule_results, approvals y executions.
ALTER TABLE wires_proposals ADD COLUMN tenant_id uuid NOT NULL;
CREATE UNIQUE INDEX wires_proposals_id_tenant_idx ON wires_proposals (id, tenant_id);
ALTER TABLE wires_proposals
  ADD CONSTRAINT wires_proposals_document_tenant_fk
  FOREIGN KEY (document_id, tenant_id) REFERENCES wires_documents (id, tenant_id);
-- Trigger: tenant_id := (SELECT tenant_id FROM wires_documents WHERE id = document_id)

ALTER TABLE wires_proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE wires_proposals FORCE ROW LEVEL SECURITY;
CREATE POLICY wires_proposals_tenant ON wires_proposals
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
```

Repetir el patrón en todas las tablas, con `wires_audit_events` sin políticas de UPDATE/DELETE y `wires_tenants` limitada a `id = app_tenant()`. Rol de aplicación `NOSUPERUSER NOBYPASSRLS`, `SET LOCAL` por transacción y pruebas cross-tenant con dos conexiones. Esto cierra S-H1..S-H4.

**P1-2 · Privilegios e inmutabilidad.**
`REVOKE UPDATE, DELETE ON wires_audit_events FROM app_role`; propuestas y aprobaciones append-only para el rol de app, con `SECURITY DEFINER` para invalidar/consumir; trigger que rechace `UPDATE` de columnas que no sean las de estado controladas. Los cambios de `valida` deben emitir evento de auditoría.

**P1-3 · Evidencia y borrado.**
Cambiar `ON DELETE CASCADE` de propuestas/reglas a `RESTRICT` (o borrado lógico con `archived_at`); revisar el `SET NULL` de auditoría junto con el trigger de inmutabilidad (22 P1-1); definir retención y anclaje antes de borrar.

**P1-4 · Índices de operación.**
Aplicar los cambios de la sección I: único de cola por tenant, único por hash de artefacto, parcial de génesis, FK de auditoría, parcial de polling del outbox, y eliminar el índice redundante de propuestas.

### P2 · Mejoras

- Particionar auditoría/ejecuciones por rango de fecha, con ancla de hash antes de borrar.
- Máquina de estados de documentos en trigger (o estados derivados de eventos) y `version` para concurrencia optimista.
- Historial completo de evaluaciones de reglas (append-only) si se quiere reconstruir por qué una regla cambió de resultado.
- `content_canonical text` en propuestas y auditoría para verificar hashes sin depender del round-trip `jsonb`.
- Vistas con `security_invoker = true` para la consola, en vez de dar SELECT directo sobre las tablas.

## Qué no verifiqué

- **No ejecuté Postgres ni apliqué ninguna migración**: los errores de constraint, el redondeo de `numeric(15,2)`, el comportamiento de `jsonb` y del índice parcial son comportamiento documentado o razonamiento sobre el DDL, no mediciones.
- **No corrí la suite ni el typecheck**: no hay `node_modules` y la tarea prohíbe instalar dependencias.
- **No existe store Postgres**, ni ejecutor, ni outbox, ni consola contra base: no hay flujo real que observe; la revisión es del contrato SQL y de los tipos.
- **No revisé el código de warden ni de Quimera upstream**: solo lo citado en este repo.
- **No hay historial git** (rama `main` sin commits): no pude comparar versiones ni atribuir las migraciones.
- **No audité a fondo la canonicalización del hash** (informe 16) ni la cadena de auditoría completa (informe 22): acá solo comparo el DDL con los schemas y remito a esos informes.
- **No validé el comportamiento de UiPath, Power Automate ni Hacienda**: fuera del alcance del repo.
- **No revisé todas las reglas R1-R8 ni el parser XML**: otro informe de la ola.
