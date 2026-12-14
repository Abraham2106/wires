# 30 · Claves de idempotencia en el flujo completo

- **Repo:** `wires` (`C:\Users\solan\Documents\Personal\Hacks\wires`)
- **Fecha:** 2026-12-13
- **Alcance:** solo lectura. No se modificó código ni configuración; el único archivo escrito es este informe.
- **Pregunta:** en cada etapa del flujo (correo → documento → propuesta → aprobación → Hacienda → Power Automate), ¿cuál es la clave que identifica la unidad de trabajo, qué duplicado previene y qué pasa si la misma operación se repite?

## Contexto

Las fuentes que alimentan el flujo entregan **al menos una vez**, no exactamente una: Gmail puede volver a mostrar un correo no marcado, Orchestrator reintenta un elemento de cola hasta 3 veces (`rpa/uipath/CuadraIngesta/README.md:20-23,49`), un agente puede repetir una llamada MCP tras un timeout, una persona puede hacer doble clic en Aprobar, y Power Automate se puede relanzar (`docs/wires/runbook.md:98-106`). Por eso cada etapa necesita una **clave de idempotencia**: un valor estable que haga que el segundo intento de la misma operación devuelva el resultado del primero en vez de crear un segundo efecto.

Hay que distinguir dos cosas que el repo a veces mezcla:

- **Identidad de almacenamiento** (una fila única por unidad): `UNIQUE (tenant_id, clave)`, `UNIQUE (document_id, version)`, `UNIQUE (proposal_id) WHERE valida`. Impide dos filas para la misma identidad, pero no impide que una **petición repetida** cree otra fila con otra identidad.
- **Idempotencia de petición** (la misma llamada dos veces = un efecto): requiere que la clave viaje con la petición y que el receptor, ante el duplicado, devuelva el resultado anterior. Salvo la compuerta atada al hash, esto casi no existe hoy.

En el repo hay implementación de `@wires/core`, `approval-gate`, `wires-core` (runtime offline con stores en memoria) y código parcial en las apps (consola, MCP, agente, puente de PAD con armado de URL); los adaptadores Postgres existen solo como migraciones y el outbox fiscal y el flujo PAD son "a crear" (`docs/wires/adr/0004-salida-hacienda-outbox-sandbox.md:3`, `0005-power-automate-url-dialogo.md:3`). Todo lo que sigue sobre concurrencia en Postgres se infiere del esquema, no se observó.

### Resumen de las seis claves pedidas

| Etapa | Clave que debería identificar la unidad | ¿Existe hoy? | Dónde | Fuerza |
| --- | --- | --- | --- | --- |
| Ingesta de correo | `messageId + adjunto` | Solo documentada en el README del robot; no viaja a wires ni se guarda | `rpa/uipath/CuadraIngesta/README.md:22,27-35` | Débil: no hay código ni restricción |
| Documento | `tenant + clave` | Sí, índice único + regla R4 + prechequeo | `packages/wires-core/migrations/001_init.sql:84-85`, `src/ingest.ts:80-101` | Fuerte en Postgres; no en el store en memoria |
| Propuesta | `documento + versión` | Sí, `UNIQUE (document_id, version)` | `001_init.sql:136`, `packages/approval-gate/src/gate.ts:45-50` | Media: unicidad de almacenamiento, no de petición |
| Aprobación | `propuesta + hash` | Sí, `content_hash` + una válida por propuesta | `001_init.sql:153-173`, `gate.ts:129-211` | Media: ata el contenido, no el consumo |
| Ejecución Hacienda | `clave + tipo + mensaje(MR)` | No | Solo `wires_executions` por `approval_id` (`001_init.sql:181-215`) | Nula para identidad fiscal |
| Lanzamiento PAD | `propuesta + hash + runKey` | No (`runKey` no existe; `pad_run_id` sin unicidad) | `wires-pad-bridge/src/url.ts`, `launch.ts`, `001_init.sql:198` | Nula |

---

## Hallazgos

### 1. Ingesta de correo: `messageId + adjunto`

**Dónde vive.** Solo en la documentación del robot: la `Reference` del elemento de cola es `<gmailMessageId>/<nombreDelAdjunto>` (o la clave si el XML ya la trae) y el elemento lleva `clave`, `gmailMessageId`, `adjuntoNombre`, `tipo`, `xmlSha256`, `recibidoEn` y `deadlineAt` (`rpa/uipath/CuadraIngesta/README.md:22,27-35`). En wires no hay nada de eso: `IngestRequest` es `{ tenantId, xml, fuente?, uipathQueueItemId?, artifactRef? }` (`packages/wires-core/src/ingest.ts:17-23`), `wires_documents` no tiene columna para el id del correo ni del adjunto (`001_init.sql:38-81`), y `uipath_queue_item_id` tiene un índice **no único** (`001_init.sql:92-94`). El README del contrato promete que "la clave (o el SHA-256 si no hay clave) evita ingerir dos veces el mismo documento" (`README.md:57`), pero el código solo deduplica por clave; no hay ruta PDF y el SHA-256 se recalcula localmente, no se recibe. No existe `Main.xaml`: el robot no está implementado.

**Qué previene.** Secuencialmente, si el mismo XML se vuelve a ingerir, R4 detecta la clave ya registrada y responde `DUPLICADO` sin crear otro documento (`ingest.ts:80-101`; prueba en `tests/ingest.test.ts:49-57`). A nivel de correo, nada dentro de wires; en Orchestrator solo si la cola se configura con "Unique Reference", algo que el README no dice.

**Qué pasa si se repite.**

- Mismo correo y adjunto, segunda pasada secuencial: el segundo `/ingest` devuelve `DUPLICADO` con el `documentId` del primero, audita `EXCEPTION_RAISED` con actor `RULE`/`R4` y no crea nada. Es seguro, pero deja ruido de auditoría y no registra que el correo llegó dos veces.
- Misma clave, bytes distintos (XML corregido o manipulado): el segundo archivo se descarta como duplicado y su `xml_sha256` no queda en ningún lado; el documento conservado es el primero.
- Fallo de parseo: no se guarda documento ni recibo; cada reintento vuelve a auditar `DOCUMENT_RECEIVED`/`ARCHIVADO` (H6).
- Concurrencia: dos `/ingest` leen `findByClave` antes de que el otro inserte (TOCTOU). En Postgres el segundo `saveDocument` viola el índice único y la excepción no se captura (`ingest.ts:152`), así que sale como 500/excepción de sistema y Orchestrator reintenta; en el store en memoria no hay unicidad y quedan **dos documentos** con la misma clave (`store/memory.ts:10-12`).
- Crash después de `/ingest` OK y antes de marcar el correo como leído: el correo se relee y termina en duplicado; correcto para el documento, pero el cierre de la cola puede quedar confuso.
- Dos adjuntos homónimos en el mismo correo (`factura.xml` dos veces): la `Reference` `<messageId>/<nombre>` colisiona aunque sean documentos distintos.

**Hallazgos numerados.**

- **H1. La identidad correo → documento no se persiste en wires.** El `gmailMessageId` vive solo en la `Reference` de la cola; si se purga la cola o el robot no manda `uipathQueueItemId`, la trazabilidad "de la fila al correo" depende del payload de auditoría, no de una columna. Ya está anotado en `reports/wave-01/07-test-plan-e2e.md:52`.
- **H2. La clave compuesta usa el nombre del adjunto, que no es identidad estable.** El nombre lo controla el remitente, puede repetirse dentro de un mensaje y puede cambiar entre reenvíos. Falta el id de adjunto o el hash del contenido.
- **H3. La deduplicación por SHA-256 está documentada pero no implementada.** No hay ruta PDF ni campo de hash de entrada; el único camino es XML parseado con clave.
- **H4. Un documento guardado pero archivado bloquea una futura ingesta legítima.** El prechequeo de duplicados corre antes de R1-R8 y devuelve `DUPLICADO` aunque el documento existente esté `ARCHIVADO` (receptor ajeno) o en `EXCEPCION` (totales malos). Un XML corregido con la misma clave nunca se reevalúa. Es la alerta S10 de `docs/wires/seguridad.md:116` vista desde la clave.
- **H5. La violación del índice único no se maneja como duplicado.** No hay `ON CONFLICT`, ni reintento, ni traducción de la violación a `DUPLICADO`; en Postgres el duplicado concurrente se comporta como error de sistema.
- **H6. Un XML inválido no deja recibo idempotente.** Cada reintento del mismo archivo malo genera otro evento de auditoría, sin límite.

### 2. Documento: `tenant + clave`

**Dónde vive.** `wires_documents_tenant_clave_idx`, único sobre `(tenant_id, clave)` (`001_init.sql:84-85`); la regla R4 consulta `DuplicateClavePort.exists(tenantId, clave)` (`packages/wires-core/src/rules/r4-duplicate.ts:4-11`); `IngestService` hace el prechequeo con `findByClave` y, si existe, devuelve `DUPLICADO` (`ingest.ts:80-101`). La clave se valida como 1 a 50 dígitos para admitir PDF sin XML (`001_init.sql:42-45`).

**Qué previene.** Que la misma factura de Hacienda entre dos veces al tenant: es la base de R4 y de la bandeja única por factura. Es la clave más sólida del flujo y la única con restricción real de base.

**Qué pasa si se repite.** Secuencial: no hay segunda fila; se devuelve el documento existente con estado `DUPLICADO` en la respuesta (el estado guardado del documento original no cambia). Concurrencia: ver H5. Entre tenants distintos la misma clave sí se permite, que es lo correcto.

**Hallazgos numerados.**

- **H7. La unicidad es correcta, pero la clave es más débil de lo que parece para PDF.** `clave ~ '^[0-9]{1,50}$'` admite claves cortas o extraídas por OCR; dos PDFs distintos con la misma clave mal extraída se bloquean como duplicados, y uno con clave truncada puede colisionar con otro. `tipo` no forma parte de la clave: si el tipo se corrige después, la identidad no cambia (bien), pero la ejecución fiscal no hereda ni el tipo ni la clave (ver sección 5).
- **H8. El prechequeo y la restricción no están conectados.** La comprobación es un `SELECT` sin lock; la restricción es la red final, pero su error no se traduce a resultado de negocio.
- **H9. `uipath_queue_item_id` no es único.** Nada impide que el mismo elemento de cola quede asociado a dos documentos (por ejemplo, XML y PDF del mismo correo), y no hay FK ni índice único que lo impida.

### 3. Propuesta: `documento + versión`

**Dónde vive.** `UNIQUE (document_id, version)` en `wires_proposals` (`001_init.sql:136`), más el índice `(document_id, version DESC)` (`141-142`). `ApprovalGate.createProposal` lee la última versión del documento y asigna `version + 1`; `editProposal` invalida aprobaciones y crea `version + 1` (`packages/approval-gate/src/gate.ts:34-127`). La herramienta MCP `proposal.create` no recibe ningún id de petición (`apps/wires-mcp/src/tools.ts:68-84,192-224`).

**Qué previene.** Dos propuestas con el mismo número de versión y que "la última" sea ambigua. Nada más: no previene que la misma llamada repetida cree otra propuesta.

**Qué pasa si se repite.** Llamar dos veces a `proposal.create` con el mismo contenido crea v1 y v2. El `content_hash` incluye `version` (`packages/core/src/schemas/proposal.ts:44-55`), así que la misma propuesta repetida tiene **hash distinto** y jamás se reconoce como la misma. Si la v1 ya estaba aprobada, la aprobación sigue `valida = true` (la unicidad de aprobaciones es por propuesta, no por documento) y ahora hay dos propuestas aprobadas del mismo documento, cada una capaz de autorizar su propia ejecución fiscal. Es el H4 de `reports/wave-01/20-double-execution-hacienda.md`.

**Hallazgos numerados.**

- **H10. La versión es identidad de fila, no clave de petición.** Un reintento del agente tras timeout MCP crea otra versión; no hay `idempotency_key` ni hash de contenido sin versión que permita devolver la propuesta existente.
- **H11. La asignación de versión es leer-y-sumar sin exclusión mutua.** Dos llamadas concurrentes leen la misma última versión y calculan la misma siguiente: en Postgres una falla por el `UNIQUE` (sin manejo), en el store en memoria ambas se guardan porque es un `Map` por id y no aplica unicidad (`approval-gate/src/store.ts:18-39`). `latestProposalForDocument` en memoria queda dependiente del orden de inserción.
- **H12. No hay una sola propuesta vigente por documento.** `createProposal` no invalida aprobaciones de versiones anteriores (solo `editProposal` invalida las de la propuesta editada), así que pueden coexistir varias versiones "aprobables".

### 4. Aprobación: `propuesta + hash`

**Dónde vive.** `wires_approvals` guarda `proposal_id`, `content_hash`, `decision`, `actor`, `justificacion`, `valida` (`001_init.sql:153-173`; misma tabla, sin FK, en `packages/approval-gate/migrations/001_approval_gate.sql:5-22`). El índice `wires_approvals_one_valid_idx` es único sobre `(proposal_id) WHERE valida` (`001_init.sql:171-173`). `ApprovalGate.decide` invalida todas las aprobaciones de la propuesta y luego inserta la nueva (`gate.ts:129-161`); `check` recalcula el hash, exige que la propuesta siga siendo la última y que la aprobación más reciente esté `valida` y tenga el mismo `content_hash` (`gate.ts:167-211`).

**Qué previene.** Que una aprobación dada para un contenido autorice otro: editar cambia el hash y la aprobación vieja deja de servir. También que haya dos aprobaciones válidas a la vez para la misma propuesta. Es el único control con pruebas unitarias (`packages/approval-gate/tests/gate.test.ts:24-155`).

**Qué pasa si se repite.** Doble clic en Aprobar: la segunda llamada invalida la primera aprobación e inserta otra (nuevo `id`, misma decisión). No hay deduplicación: quedan dos filas y dos eventos `APPROVAL_GRANTED`, aunque el índice garantice una sola válida. Doble clic en Rechazar después de aprobar: la aprobación válida se invalida y gana el rechazo. Y al revés: **una repetición de una petición vieja de aprobación después de un rechazo vuelve a dejar la propuesta aprobada**, porque `decide` no exige la versión/hash esperado ni un nonce de petición. En el store en memoria ni siquiera hay índice parcial que impida dos válidas.

**Hallazgos numerados.**

- **H13. `decide` no es idempotente y la última escritura gana.** No hay `UNIQUE (proposal_id, content_hash, decision)` ni devolución de la aprobación existente; una repetición crea otra fila y puede revivir una decisión que otra persona ya revirtió.
- **H14. La aprobación no se consume.** `check` devuelve `approvalId` y nada lo marca usado; `wires_executions` solo impide dos ejecuciones **vivas** por `(approval_id, paso)` (`001_init.sql:211-215`). Una misma aprobación puede autorizar una ejecución Hacienda y luego otra, y una aprobación terminada no bloquea un nuevo envío. Es el INV-06 de `reports/wave-01/15-approval-bypass.md:103`.
- **H15. La unicidad es por propuesta, no por documento ni por unidad fiscal.** Dos versiones del mismo documento pueden tener cada una su aprobación válida. La clave "propuesta + hash" identifica bien el contenido aprobado, pero no la factura.
- **H16. Hay dos definiciones de `wires_approvals` y su forma depende del orden de migraciones.** `001_init.sql:153-173` la crea con FK a propuestas; `001_approval_gate.sql:5-14` la crea sin FK. Como ambas usan `IF NOT EXISTS`, la primera que corra fija la forma y la segunda no la corrige: aplicar una u otra primero no da el mismo esquema final. La migración es idempotente en el sentido de "no falla dos veces", no en el de "converge siempre al mismo shape".

### 5. Ejecución Hacienda: `clave + tipo + mensaje`

**Dónde vive.** Hoy no existe. `wires_executions` solo guarda `approval_id`, `paso ('hacienda'|'pad')`, `estado`, `intento`, `respuesta_ref`, `pad_run_id` y `terminado_en` (`001_init.sql:181-215`); no tiene `clave`, `tipo`, `document_id`, `tenant_id`, hash del XML del Mensaje Receptor ni `ambiente`. La única unicidad es `(approval_id, paso)` mientras la ejecución está viva (`211-215`). El XML del MR se guarda dentro de la propuesta (`mensaje_receptor_xml`, `001_init.sql:127`) y entra al `content_hash` junto con la versión (`proposal.ts:44-55`), pero no hay hash del MR solo. El outbox fiscal (`packages/fiscal-outbox`) no existe en wires: ADR 0004 lo declara a crear.

**Qué previene.** Solo dos ejecuciones vivas para la misma aprobación y paso. Nada a nivel de factura: dos aprobaciones distintas (dos versiones, dos re-aprobaciones) pueden abrir dos ejecuciones simultáneas para la misma clave.

**Qué pasa si se repite.** El caso peligroso: POST al Mensaje Receptor que Hacienda procesa pero cuya respuesta se pierde; la ejecución queda `EN_CURSO` o pasa a `ERROR` y el reintento manda otro MR para la misma clave. Puede contradecir la primera respuesta (aceptar y luego rechazar), duplicar el crédito de IVA si además se escribe el libro, o dejar el comprobante en un estado que nadie puede explicar. Después de un `OK`, otra ejecución con la misma aprobación también es posible porque el índice solo cubre las vivas. Si el MR se reconstruye al enviar (consecutivo del receptor, fecha), el "mensaje" puede cambiar entre intentos aunque la propuesta sea la misma. Y sin dimensión de ambiente, una clave de sandbox y una de producción podrían compartir identidad si se implementa un índice ingenuo sobre la clave.

**Hallazgos numerados.**

- **H17. La unidad fiscal no tiene clave.** `clave + tipo + mensaje` no está representada en ninguna tabla; la deduplicación es por aprobación, que es un objeto humano, no fiscal.
- **H18. El intento no está acotado globalmente ni separado del estado incierto.** `intento` es un CHECK por fila (`1..3`) y `EN_CURSO` mezcla "no salió" con "salió y no hay respuesta"; no hay pestillo de despacho ni reconciliación por clave. Desarrollado en `reports/wave-01/20-double-execution-hacienda.md` H1-H3.
- **H19. `tipo` solo existe en el documento.** Si la clave de ejecución lo toma de la propuesta o del agente, una corrección de tipo abre una segunda identidad; debe venir del documento y ser inmutable una vez que hay intención fiscal.

### 6. Lanzamiento PAD: `propuesta + hash + runKey`

**Dónde vive.** Parcialmente: `wires_executions.pad_run_id` existe (`001_init.sql:198`) pero sin índice único, y el puente actual solo arma la URL con `flowId`, `proposalId` y `resultFile` (`apps/wires-pad-bridge/src/url.ts:11-42`) y sabe leer un resultado con forma `{ ok, runId, error }` (`launch.ts:38-51`). No hay `runKey`, no hay reclamo previo en la base, y el README del flujo declara archivos de entrada y resultado **por propuesta**, no por corrida, con resultado `{ propuestaId, estado, runId, mensaje, terminadoEn }` (`rpa/power-automate/RegistrarCompra/README.md:26-27,72-80`). Es decir, el lector de resultado y el contrato documentado ni siquiera coinciden en los campos.

**Qué previene.** Técnicamente, nada: si se implementa, el índice de ejecuciones vivas podría impedir un segundo lanzamiento mientras el primero está pendiente, pero no después de que terminó, falló o se canceló.

**Qué pasa si se repite.** Doble clic en la URL, relanzamiento tras un resultado ambiguo o invocación desde el historial de Windows ejecutan el flujo otra vez y escriben otra fila en el libro. Peor: el archivo de resultado se sobrescribe por propuesta, así que el puente puede leer el `OK` de la corrida anterior mientras la nueva sigue pendiente, o descartar el `OK` real porque la nueva escribió `ERROR`. `pad_run_id` se guarda post hoc y sin unicidad: la misma corrida de PAD puede quedar atribuida a dos ejecuciones. Todo el detalle está en `reports/wave-01/21-power-automate-double-launch.md` H2-H14.

**Hallazgos numerados.**

- **H20. `runKey` no existe.** La corrida no se identifica antes de lanzarse: la URL, el archivo de entrada y el de resultado se nombran por propuesta.
- **H21. No hay reclamo atómico antes de abrir la URL.** Si el puente lanza primero y registra después, o si alguien pega la URL directamente, la base no se entera.
- **H22. El resultado no está atado al hash ni a la corrida.** `readPadResult` acepta cualquier archivo con `ok: true` y un `runId` libre; no verifica `contentHash`, `runKey` ni timestamp contra el lanzamiento.
- **H23. La fila del libro no lleva referencia a la propuesta ni a la corrida.** `FilaLibroSchema` no incluye `propuestaId`, `runKey` ni `contentHash` (`packages/core/src/schemas/proposal.ts:8-21`): la única referencia natural es la clave, que detecta duplicados por factura pero no atribuye la escritura.

### Transversal

- **H24. Las claves no encadenan.** El `messageId` no llega a la base; documento → propuesta sí (FK `document_id`); propuesta → aprobación sí (FK solo en `001_init.sql`); aprobación → ejecución sí (`approval_id`); ejecución → PAD solo por `pad_run_id`; fila del libro → nada. No hay un identificador de correlación único de punta a punta; la auditoría es el único join.
- **H25. El ambiente no está en ninguna clave.** No hay columna `ambiente` en documentos, propuestas, aprobaciones ni ejecuciones, aunque ADR 0004 exige que el destino sea configuración visible. Un índice de idempotencia fiscal sin ambiente puede bloquear sandbox contra producción o al revés.
- **H26. La auditoría no deduplica operaciones.** `UNIQUE (event_hash)` (`001_init.sql:253`) impide el evento idéntico, pero cada repetición lleva ids y timestamps distintos y genera eventos distintos; el catálogo (`packages/core/src/schemas/audit.ts:7-19`) no tiene eventos de intención encolada, despacho, reintento programado ni duplicado suprimido.

## Riesgos

| ID | Escenario | Impacto | Disparado por |
| --- | --- | --- | --- |
| IC-1 | El mismo correo/adjunto se procesa dos veces y el segundo intento concurrente revienta como 500 en vez de duplicado | Ruido de excepciones de sistema, reintentos, cola trabada | H5, H8 |
| IC-2 | Un XML corregido con la misma clave queda bloqueado por un documento archivado o en excepción | Factura nunca procesada; plazo perdido | H4 |
| IC-3 | Reintento del agente crea propuesta v2 con otro hash; la v1 sigue aprobada | Doble ejecución fiscal con contenidos distintos | H10, H12, H15 |
| IC-4 | Repetición de un `decide` viejo revive una aprobación que otra persona había rechazado | Se ejecuta contenido que la persona ya no aprueba | H13 |
| IC-5 | La misma aprobación autoriza dos envíos a Hacienda (o uno tras otro) | Doble Mensaje Receptor; estado fiscal contradictorio | H14 |
| IC-6 | Timeout después del POST: se reenvía el MR sin consultar Hacienda | Doble acto fiscal; posible doble crédito de IVA | H17, H18 |
| IC-7 | Se relanza PAD y el flujo escribe la fila otra vez | Dos filas en el libro para la misma factura | H20, H21 |
| IC-8 | El puente lee un resultado viejo o ajeno y cierra la cola | Se audita una corrida que no escribió la fila | H22, H23 |
| IC-9 | Migraciones de aprobaciones aplicadas en distinto orden dejan esquemas distintos (con o sin FK) | Integridad referencial ausente en un entorno y presente en otro | H16 |
| IC-10 | Clave fiscal sin ambiente | Un envío de sandbox bloquea o se confunde con producción | H25 |

## Propuestas

### P1 · Recibo de ingesta idempotente por correo y adjunto

Una tabla de recibos con la identidad que hoy falta, escrita antes de parsear:

```sql
CREATE TABLE wires_ingest_receipts (
  tenant_id        uuid NOT NULL REFERENCES wires_tenants (id),
  fuente           text NOT NULL CHECK (fuente IN ('gmail', 'manual')),
  message_id       text NOT NULL,          -- id del mensaje
  attachment_id    text NOT NULL,          -- id o partId del adjunto, no el nombre
  attachment_sha256 text NOT NULL CHECK (attachment_sha256 ~ '^[a-f0-9]{64}$'),
  document_id      uuid REFERENCES wires_documents (id),
  resultado        text NOT NULL,          -- RECIBIDO | DUPLICADO | ARCHIVADO | EXCEPCION
  motivo           text,
  creado_en        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, fuente, message_id, attachment_id)
);
```

Reglas:

- `/ingest` recibe `messageId`, `attachmentId` y `sha256` (hoy no los recibe, `ingest.ts:17-23`); si el recibo existe, devuelve el resultado guardado sin volver a correr reglas ni auditar de nuevo.
- La cola de Orchestrator se configura con **Unique Reference** y la `Reference` usa el id/hash del adjunto, no el nombre.
- Los XML inválidos también dejan recibo (`ARCHIVADO`), para que el reintento sea idempotente.
- El duplicado concurrente se resuelve con `INSERT ... ON CONFLICT DO NOTHING RETURNING` y, si no devuelve fila, se lee el recibo existente. La violación del índice de documentos se traduce a `DUPLICADO`, nunca a 500.

### P2 · Identidad de documento separada del recibo

- Mantener `UNIQUE (tenant_id, clave)` como identidad fiscal, pero no usarla como puerta muda: si el documento existente está `ARCHIVADO` o `EXCEPCION` y llega un XML con otro `xml_sha256`, registrar la nueva recepción y mandarla a excepción con vínculo al anterior, en vez de devolver `DUPLICADO` sin más.
- Para PDF sin clave confirmada, identificar por `(message_id, attachment_sha256)` hasta confirmar la clave; una clave OCR dudosa no debe bloquear el flujo. Hoy `clave` es `NOT NULL` y 1..50 dígitos (`001_init.sql:42-45`), lo que mezcla "clave fiscal" con "texto extraído".
- Validar `tipo` contra la clave parseada y congelarlo cuando exista una intención fiscal.
- Hacer único `uipath_queue_item_id` o eliminarlo si no se va a persistir el id del correo.

### P3 · Propuesta idempotente y una sola vigente por documento

- Agregar `idempotency_key` a `proposal.create` (por ejemplo `run_id` del agente + paso) o un `UNIQUE (document_id, proposal_core_hash)` donde el hash excluya `version`. Ante conflicto, devolver la propuesta existente con su `id`, `version` y `contentHash` en vez de crear otra.
- Asignar versión dentro de una transacción con lock por documento (`SELECT ... FOR UPDATE` o advisory lock) y manejar la violación de `UNIQUE (document_id, version)` reintentando una vez.
- Al crear una versión nueva, invalidar las aprobaciones de las versiones anteriores del mismo documento (o imponer `UNIQUE (document_id) WHERE vigente`).

### P4 · Aprobación idempotente y de un solo uso

- `decide` recibe `expectedContentHash` (concurrencia optimista) y es idempotente: `UNIQUE (proposal_id, content_hash, decision)`; una repetición exacta devuelve la aprobación existente, no una nueva.
- Consumir la aprobación una vez por paso: `UNIQUE (approval_id, paso)` para todos los estados, o `consumed_at` / `consumed_by_execution_id` en la aprobación. La ejecución referencia la aprobación consumida, no "una válida cualquiera".
- La unicidad de válidas debería ser por documento y hash vigente, no solo por propuesta, para que dos versiones no queden aprobadas a la vez.
- Unificar la definición de `wires_approvals` en una sola migración (con FK) y eliminar la copia sin FK.

### P5 · Intención fiscal por clave, tipo y mensaje

Adoptar el esquema de `reports/wave-01/20-double-execution-hacienda.md` P1-P7 resumido:

- `wires_fiscal_intents` con `UNIQUE (tenant_id, clave, tipo, ambiente, proposito)`; `tipo` desde el documento; `ambiente` explícito (`sandbox` | `production`); `mr_sha256` del Mensaje Receptor congelado.
- Intentos en tabla aparte (`UNIQUE (intent_id, intento, accion)`), lease con fencing, pestillo `post_despachado` antes del POST, estado `INCIERTO` y reconciliación por clave (GET) antes de cualquier reenvío.
- Encolar en la misma transacción que `ApprovalGate.check`; si la intención ya existe despachada o terminal, rechazar la segunda aprobación y auditar `DUPLICATE_SUPPRESSED`.

### P6 · Lanzamiento PAD con `runKey` reclamado antes de la URL

Adoptar `reports/wave-01/21-power-automate-double-launch.md` P1-P4:

- El puente genera `runKey` (GUID), inserta la ejecución `pad` con `pad_run_id = runKey` y `UNIQUE (pad_run_id)` y solo si el insert gana abre la URL (con `runId=<runKey>`).
- Archivos por corrida: `inbox/<runKey>.json` y `results/<runKey>.result.json`, con `runKey`, `propuestaId`, `contentHash`, `estado` y timestamps; el resultado se acepta solo si coincide con el lanzamiento registrado.
- El flujo verifica el libro antes de escribir (clave o referencia interna) y termina `DUPLICADO` sin escribir si ya existe; deja un sidecar o columna de control con `runKey`.
- Estados explícitos para "no iniciado", "ambiguo" y "cancelado", y timeout que no consume intento si PAD nunca corrió.

### P7 · Correlación y auditoría de punta a punta

- Un identificador por unidad de trabajo que viaje en todos los artefactos: `documento_id → propuesta_id → aprobacion_id → intento_id → run_key`, y que la fila del libro lo guarde (columna de control o sidecar).
- Eventos de auditoría para encolado, despacho, reintento programado, duplicado suprimido y terminal, escritos en la misma transacción que el cambio de estado (hoy faltan: `audit.ts:7-19`).
- Payload con allowlist de hashes (`clave_sha256`, `mr_sha256`), nunca clave ni XML en claro.
- Consultas de control que deban devolver 0: claves con más de un POST despachado; claves con más de una respuesta terminal; filas del libro sin `PAD_RESULT` OK; aprobaciones válidas para más de una propuesta del mismo documento.

### P8 · Pruebas mínimas de idempotencia

- Ingesta: mismo XML dos veces (secuencial y concurrente), mismo correo dos veces, mismo adjunto con distinto nombre, XML corregido con la misma clave, XML inválido dos veces, y violación de unique traducida a `DUPLICADO`.
- Propuesta: `proposal.create` repetido devuelve la misma propuesta; dos versiones concurrentes no dejan dos vigentes; crear v2 invalida la aprobación de v1.
- Aprobación: doble `decide` idéntico; `decide` viejo después de un rechazo; dos aprobaciones para el mismo documento; la misma aprobación consumida dos veces.
- Hacienda: crash simulado después del POST (no debe reenviar sin GET); dos aprobaciones del mismo documento (una sola intención); 429 con `Retry-After`.
- PAD: doble lanzamiento con el mismo `propuestaId` (segunda `DUPLICADO`), resultado viejo antes del relanzamiento, resultado con hash distinto, PAD ocupado sin carpeta de logs.
- Migraciones: aplicar cada una dos veces y en los dos órdenes, y comparar `information_schema` contra un esquema esperado único.

## Qué no verifiqué

- No ejecuté nada: ni la suite de vitest, ni Postgres, ni el robot de UiPath, ni Power Automate, ni el sandbox de Hacienda. Todo el análisis de concurrencia es sobre el esquema y el código leído.
- Los adaptadores Postgres de documentos, propuestas y aprobaciones no existen en el repo (solo migraciones y stores en memoria), así que el comportamiento real de `ON CONFLICT`, bloqueos y transacciones no se observó.
- Si la cola de Orchestrator admite "Unique Reference" en el plan Community y cómo trata un duplicado (rechazo al agregar o aceptación con estado). Tampoco si Orchestrator reutiliza el mismo elemento en los reintentos o crea uno nuevo.
- La estabilidad de `gmailMessageId` y del id de adjunto entre lecturas, reenvíos y cambios de etiqueta; y el comportamiento del conector de Integration Service frente a `UiPath.GSuite.Activities`.
- La semántica real de Hacienda ante un Mensaje Receptor duplicado: código HTTP, si permite rectificar una respuesta previa y si la consulta por clave informa el estado del MR o solo el del comprobante. Sin credenciales ni sandbox.
- Si `buildMensajeReceptorXml` (SDK) es determinístico para los mismos datos, y si la clave 4.4 codifica el tipo de comprobante. El fixture sintético no lo confirma.
- El comportamiento exacto de Power Automate con dos invocaciones de URL en la ventana del diálogo, si el flujo puede leer el `runId` de la URL, y si crea la carpeta de logs al arrancar. No hay PAD ni Windows en esta corrida.
- Que el orden de las dos migraciones de `wires_approvals` (H16) efectivamente se aplique así en algún entorno real: no hay base de datos levantada.
- La deduplicación de Gmail en el mundo real (entrega doble, correos reenviados) y el límite de tamaño o profundidad del parser XML, que no es el tema de este informe.
