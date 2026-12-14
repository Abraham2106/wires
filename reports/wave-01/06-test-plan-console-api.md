# 06 · Plan de pruebas de la API de la consola

## Contexto

Repo `wires` (`C:\Users\solan\Documents\Personal\Hacks\wires`), monorepo pnpm de TypeScript para el bot agéntico de facturas electrónicas de Costa Rica. Este documento planifica las pruebas de la API de la consola, la superficie humana del flujo de decisión descrito en el spec (`C:\Users\solan\Downloads\spec-bot-rpa.md`, "Flujo 3: decisión (compuerta)"): listar documentos, ver el detalle, decidir y editar propuestas.

**Alcance:** `GET /api/documents`, `GET /api/documents/:id`, `POST /api/proposals/:id/decision`, `POST /api/proposals/:id/edit`; códigos 400/404/409; validación de actor y justificación; body inválido; propuesta inexistente; aprobación vencida; y que la consola escuche solo en `127.0.0.1`.

**Fuera de alcance:** `POST /ingest`, el agente y `wires-mcp`, el envío a Hacienda, el puente de Power Automate y la UI de la consola.

**Estado del árbol:** no hay commits en `main` (todo está sin trackear) y `apps/wires-console` **no existe todavía**. `package.json` ya referencia sus entrypoints (`dev:console`, `wires`, `demo`) y `pnpm-workspace.yaml` incluye `apps/*`, pero no hay carpeta `apps/`. Por eso esto es un plan de aceptación para la API a construir, anclado en las piezas que sí existen.

## Hallazgos

- **H1 · No hay servidor HTTP que probar.** No existe `apps/wires-console` ni ninguna dependencia HTTP declarada (busqué `hono|express|fastify|listen` y no hay coincidencias de servidor). Los casos de abajo deben convertirse en los tests del primer commit de `apps/wires-console`.
- **H2 · La lógica de decisión ya existe y define las validaciones reales.** `packages/approval-gate/src/gate.ts`: `decide()` exige actor no vacío y justificación de al menos 3 caracteres tras `trim()` (líneas 124-139); `requireProposal()` lanza `ERR_GATE_PROPOSAL_NOT_FOUND: <id>` (líneas 198-203); `check()` devuelve `NO_APPROVAL | REJECTED | INVALIDATED | HASH_MISMATCH` (líneas 160-196). Los tests actuales (`packages/approval-gate/tests/gate.test.ts`) cubren la semántica de la compuerta, no HTTP.
- **H3 · Los errores de dominio son `Error` genéricos con string**, no clases ni códigos tipados. Mapearlos a HTTP por substring es frágil: propongo códigos de error tipados antes de congelar los status.
- **H4 · Los límites normativos están dispersos.** La compuerta valida actor no vacío pero no su máximo; `ApprovalSchema` exige actor 1..256 y justificación 3..2000 (`packages/core/src/schemas/approval.ts` líneas 18-19); la BD solo exige `length(actor) > 0` y `length(justificacion) >= 3` (`packages/wires-core/migrations/001_init.sql` líneas 159-160). Un body con justificación `"  ab  "` pasa el CHECK de BD (6 chars) pero la compuerta lo rechaza (2 tras trim); un actor de 10.000 chars pasa la compuerta pero rompe el schema. La API debe aplicar el límite más estricto y responder 400.
- **H5 · Editar no modifica la fila: crea otra propuesta.** `editProposal()` genera un UUID nuevo con `version + 1` (`gate.ts` líneas 106-121) e invalida las aprobaciones de la propuesta anterior (línea 90). Un cliente que conserva el id viejo puede seguir operando sobre la versión vieja: la respuesta debe devolver el id nuevo y el id viejo debe quedar de solo lectura.
- **H6 · "Aprobación vencida" no tiene una semántica única.** Puede significar: (a) invalidada por edición → `INVALIDATED`; (b) aprobación de otro hash → `HASH_MISMATCH`; (c) rechazo posterior → `REJECTED` (el store devuelve la última insertada, `store.ts` líneas 38-41); (d) plazo legal vencido (`deadline_at`/estado `VENCIDO`), que la compuerta no conoce. Hay que definir cuál es 409 y probar las cuatro.
- **H7 · Índice único parcial de aprobación válida.** A lo sumo una aprobación válida por propuesta (`001_init.sql` líneas 171-173; `packages/approval-gate/migrations/001_approval_gate.sql` líneas 20-22). Dos decisiones aprobadas concurrentes pueden violar el unique (23505): la API debe mapear eso a 409, nunca a 500.
- **H8 · `UNIQUE (document_id, version)`** en `wires_proposals` (`001_init.sql` línea 136): dos ediciones concurrentes chocan (23505) → 409.
- **H9 · El aislamiento multi-tenant depende de la API.** `wires_documents` tiene `tenant_id`, pero propuestas y aprobaciones se aíslan por join y no hay RLS (nota en `001_init.sql` líneas 295-302). Sin RLS, una consulta mal filtrada expone otro tenant: el plan debe exigir 404 (no 403) para ids de otro tenant.
- **H10 · El actor es auto-declarado en el body.** No hay autenticación ni sesión en la consola; la auditoría (`wires_audit_events`) confiaría en ese campo. Es aceptable para el MVP local, pero debe probarse que no se puede suplantar por header y que se guarda trimmeado.
- **H11 · El binding a `127.0.0.1` no es verificable hoy.** La única mención de loopback en el repo es un comentario de fixtures XXE; no hay `listen()` que inspeccionar. Es un requisito a cumplir, no comportamiento existente.
- **H12 · Divergencia de stores.** `InMemoryApprovalStore.latestApproval()` ordena por inserción; el SQL ordena por `decidido_en DESC` (índice `wires_approvals_proposal_idx`). Un test unitario puede pasar y producción no: los casos de aprobación vencida deben correr contra Postgres.

## Riesgos

- **R1 · Contrato no congelado.** Sin código de servidor, la matriz puede no aplicar si cambian rutas o payloads. Mitigación: tratarla como criterio de aceptación y congelar nombres, bodies y status en un OpenAPI mínimo antes de implementar.
- **R2 · 409 ambiguo.** Si "aprobación vencida" se implementa como 400, 409 o 200 con advertencia, los tests no pueden pasar. Mitigación: contrato de códigos explícito (abajo).
- **R3 · Decisión sobre una propuesta vieja.** Aprobar la versión que la persona no vio. Mitigación: exigir `expectedVersion`/`expectedContentHash` en decision y edit, y responder 409 si no coinciden.
- **R4 · Carreras.** Doble click o dos pestañas producen doble aprobación/edición y violaciones de unique. Mitigación: transacción + `FOR UPDATE` + 409 idempotente.
- **R5 · CSRF / DNS rebinding.** Un servidor local sin auth es alcanzable desde cualquier web abierta en el navegador del usuario; escuchar en `127.0.0.1` no alcanza. Mitigación: validar `Host` y `Origin`, exigir `Content-Type: application/json` y un token local.
- **R6 · Fuga de PII/XML en errores.** Los bodies llevan XML del Mensaje Receptor. Mitigación: errores sin payload, logs a stderr y auditoría redactada.
- **R7 · Suplantación de actor.** Sin identidad real no hay no-repudio de la aprobación. Mitigación: documentarlo, derivar el actor de una fuente local de confianza si se puede, y probar que headers no confiables no lo pisan.
- **R8 · Divergencia InMemory vs Postgres** (ver H12). Mitigación: casos de vencimiento contra Postgres real.
- **R9 · Windows y `localhost`.** `localhost` puede resolver a `::1`; si se escucha solo en `127.0.0.1`, el cliente que use `localhost` falla. Decidir y probar ambos.
- **R10 · Plazo legal mezclado con validez de aprobación.** Un `ACCEPT` después del deadline no debe generar Mensaje Receptor (`docs/wires/runbook.md` líneas 58-61: se registra sin MR y se avisa).

## Propuestas

### Niveles y arnés

- **L1 · Unitario de handlers (sin red):** gate real + `InMemoryApprovalStore`, o gate fake. Valida mapeo de errores y validación del body.
- **L2 · Integración HTTP real:** servidor efímero en `127.0.0.1:0`, `fetch` de Node 22, PostgreSQL 16 en Docker con las dos migraciones, dos tenants. Es el único nivel que prueba concurrencia y aislamiento.
- **L3 · Seguridad y binding:** socket real, `Host`/`Origin`, ausencia de listener externo.
- **L4 · Contrato:** respuestas válidas contra esquemas Zod propios; sobre de error `{ error: { code, message, details? } }`; snapshot de códigos.

Herramientas: vitest (ya configurado en `vitest.config.ts`), `InMemoryApprovalStore` existente, `fetch` nativo y un helper de test propio. No hace falta ninguna dependencia nueva de runtime.

**Fixtures mínimos:** `tenantA`, `tenantB`; documento `D1` (`PROPUESTO`, deadline futuro), `D2` (deadline pasado, `VENCIDO`), `D3` de `tenantB`; propuesta `P1` v1 de `D1`; `P2 = edit(P1)`; aprobaciones `A1` approved válida, `A2` rejected, `A3` invalidada.

### Contrato de códigos y errores (propuesto, a congelar)

| Situación | HTTP | `code` del cuerpo |
| --- | --- | --- |
| JSON malformado o body no objeto | 400 | `INVALID_BODY` |
| Falla Zod (faltante, tipo, campo extra por `.strict()`) | 400 | `INVALID_BODY` |
| Actor ausente, vacío o > 256 tras trim | 400 | `INVALID_ACTOR` |
| Justificación < 3 tras trim o > 2000 | 400 | `INVALID_JUSTIFICATION` |
| `decision` fuera de `approved`/`rejected` | 400 | `INVALID_DECISION` |
| UUID de path malformado | 400 | `INVALID_ID` |
| Query inválida (`estado`, `limit`, `offset`) | 400 | `INVALID_QUERY` |
| Documento/propuesta inexistente | 404 | `NOT_FOUND` |
| Id existente en otro tenant | 404 | `NOT_FOUND` (sin distinguir) |
| `expectedVersion`/`expectedContentHash` no coincide | 409 | `STALE_PROPOSAL` |
| Aprobación previa invalidada por edición | 409 | `APPROVAL_EXPIRED` |
| Segunda decisión concurrente | 409 | `ALREADY_DECIDED` |
| Edición concurrente de la misma versión | 409 | `VERSION_CONFLICT` |
| Documento en `EJECUTANDO`/`REGISTRADO` | 409 | `NOT_DECIDABLE` |
| `ACCEPT`/`PARTIAL` con plazo vencido | 409 | `DEADLINE_EXPIRED` |
| Content-Type no JSON en POST | 415 | `UNSUPPORTED_MEDIA_TYPE` |
| Método no permitido | 405 | `METHOD_NOT_ALLOWED` |
| Fallo inesperado | 500 | `INTERNAL` (sin stack ni XML) |

Un UUID malformado podría ser 404 en vez de 400; elijo 400 por ser error de formato y pido testear la consistencia. Este contrato debe congelarse antes de implementar.

### Casos por endpoint

#### `GET /api/documents`

| ID | Caso | Esperado |
| --- | --- | --- |
| CA-LIST-01 | Tenant A sin documentos | 200, lista vacía (`[]` o `{items:[], total:0}`) |
| CA-LIST-02 | D1 con deadline, D2 vencido, D4 sin deadline | 200, orden `deadline_at ASC NULLS LAST` |
| CA-LIST-03 | Filtro `estado=PROPUESTO` | 200, solo D1 |
| CA-LIST-04 | `limit`/`offset` | 200, sin duplicados ni huecos entre páginas |
| CA-LIST-05 | `estado=INVENTADO` | 400 `INVALID_QUERY` |
| CA-LIST-06 | `limit=0`, `limit=101`, decimal; `offset=-1` | 400 |
| CA-LIST-07 | Tenant A con D3 de B | 200, D3 no aparece ni cuenta en `total` |
| CA-LIST-08 | Respuesta con XML/correo en la fila | 200, sin XML completo ni PII |
| CA-LIST-09 | Parámetro desconocido | 400, o ignorado si se documenta |

#### `GET /api/documents/:id`

| ID | Caso | Esperado |
| --- | --- | --- |
| CA-DET-01 | Documento con reglas, propuesta y aprobación | 200 con `documento`, `R1..R8` (`ok`/`detalle`), propuestas por versión desc, aprobaciones con `valida` y veredicto de compuerta |
| CA-DET-02 | Propuesta editada a v2 | 200: expone v1 y v2, y la aprobación de v1 con `valida=false` |
| CA-DET-03 | UUID válido inexistente | 404 |
| CA-DET-04 | UUID malformado | 400 |
| CA-DET-05 | Id de tenant B | 404 |
| CA-DET-06 | Auditoría del documento | 200: orden ascendente y cadena `prev_hash` verificable |
| CA-DET-07 | Documento sin propuesta | 200 con veredicto `NO_APPROVAL`, no 500 |
| CA-DET-08 | Eventos con datos personales | 200: `payload_redactado` sin PII en claro |

#### `POST /api/proposals/:id/decision`

| ID | Caso | Esperado |
| --- | --- | --- |
| CA-DEC-01 | `approved` válida | 200: approval con actor/justificación trim, `valida=true` y `check` permitido |
| CA-DEC-02 | `rejected` | 200: `valida=false` y `check` → `REJECTED` |
| CA-DEC-03 | Sin `actor` | 400 `INVALID_ACTOR` |
| CA-DEC-04 | `actor: ""` y `"   "` | 400 |
| CA-DEC-05 | Actor de 256 vs 257 chars | 200 vs 400 |
| CA-DEC-06 | Sin `justificacion` | 400 `INVALID_JUSTIFICATION` |
| CA-DEC-07 | `"x"` y `"  ab  "` (2 tras trim) | 400 |
| CA-DEC-08 | `"  abc  "` | 200 y se guarda `"abc"` |
| CA-DEC-09 | Justificación de 2000 vs 2001 chars | 200 vs 400 |
| CA-DEC-10 | `decision: "approve"`, `null`, número | 400 `INVALID_DECISION` |
| CA-DEC-11 | Body array/string/null | 400 |
| CA-DEC-12 | JSON malformado / sin `Content-Type: application/json` | 400 / 415 |
| CA-DEC-13 | Campo extra | 400 (schemas `.strict()`) |
| CA-DEC-14 | UUID válido inexistente | 404 |
| CA-DEC-15 | Propuesta de tenant B | 404 |
| CA-DEC-16 | `expectedVersion`/`expectedContentHash` viejo | 409 `STALE_PROPOSAL` |
| CA-DEC-17 | Decidir sobre P1 después de editar a P2 | No autoriza P2; si se permite re-decidir, la nueva aprobación apunta al hash vigente |
| CA-DEC-18 | Proposal manipulada en BD | 409 (`HASH_MISMATCH`) si decide re-chequea |
| CA-DEC-19 | Dos decisiones concurrentes | Una 200 y otra 409 `ALREADY_DECIDED`; nunca 500 por 23505 |
| CA-DEC-20 | Documento `EJECUTANDO` o `REGISTRADO` | 409 `NOT_DECIDABLE` |
| CA-DEC-21 | `ACCEPT`/`PARTIAL` con `deadline_at` pasado; `REJECT` | 409 `DEADLINE_EXPIRED`; `REJECT` 200 (o flujo explícito "registrar sin MR") |
| CA-DEC-22 | Repetir la misma decisión | Política idempotente definida y testeada (hoy la compuerta la aceptaría como nueva e invalidaría la anterior) |
| CA-DEC-23 | Respuesta y error | 200/4xx sin XML completo, sin stack y sin PII |
| CA-DEC-24 | Auditoría | Evento `APPROVAL_GRANTED`/`APPROVAL_REJECTED` con actor y justificación redactada, en la misma transacción |

#### `POST /api/proposals/:id/edit`

| ID | Caso | Esperado |
| --- | --- | --- |
| CA-EDIT-01 | Patch de `cuentaContable` | 200: v2 con id nuevo y `contentHash` distinto; la respuesta trae el id nuevo |
| CA-EDIT-02 | Aprobación previa | Tras el edit, `valida=false` y `check(P1)` → `INVALIDATED`/`NO_APPROVAL` |
| CA-EDIT-03 | Patch parcial | 200: conserva los campos no enviados |
| CA-EDIT-04 | Patch vacío | 400 (recomendado) o 200 documentado; no silencioso |
| CA-EDIT-05 | `motivo: "ab"`, `cuentaContable` de 65 chars, acción inválida | 400 |
| CA-EDIT-06 | `ACCEPT` con `mensajeReceptorXml: null` | 400 antes de la BD (el CHECK está en `001_init.sql` línea 138) |
| CA-EDIT-07 | `filaLibro` con campo extra o monto string | 400 (`strict`) |
| CA-EDIT-08 | Inexistente / cross-tenant / UUID malformado | 404 / 404 / 400 |
| CA-EDIT-09 | `expectedVersion` no coincide | 409 `STALE_PROPOSAL` |
| CA-EDIT-10 | Dos edits concurrentes | Una 200 y otra 409 `VERSION_CONFLICT` (23505) |
| CA-EDIT-11 | Documento `EJECUTANDO`/`REGISTRADO` | 409 `NOT_DECIDABLE` |
| CA-EDIT-12 | Después del edit | v1 sigue consultable; v2 es la única decidible |
| CA-EDIT-13 | Hash de v2 | 200 y `contentHash === sha256CanonicalJson(contenido vigente)` recalculado en el test |

### Aprobación vencida (matriz dedicada)

| ID | Escenario | Esperado |
| --- | --- | --- |
| AV-01 | Aprobar v1 → editar a v2 | `check(v2)` sin aprobación = `NO_APPROVAL`; `check(v1)` = `INVALIDATED` |
| AV-02 | Aprobar v1 → manipular cuenta en BD | `HASH_MISMATCH` |
| AV-03 | Aprobar v1 → rechazar la misma propuesta | La última es `rejected`; la aprobación anterior no autoriza (`REJECTED`) |
| AV-04 | Aprobar → aprobar de nuevo la misma propuesta | Solo la última es válida (índice parcial) y `check` usa la última |
| AV-05 | Aprobación válida, documento vencido por deadline | Decisión `ACCEPT` bloqueada con 409 `DEADLINE_EXPIRED` |
| AV-06 | Aprobación válida, documento pasa a `EJECUTANDO` | 409 `NOT_DECIDABLE` |
| AV-07 | Reiniciar el server/store | La aprobación sigue válida en Postgres si lo era antes |
| AV-08 | Reloj | `decididoEn` ISO en UTC con offset; fecha sin offset rechazada por el schema |

### Binding a `127.0.0.1`

| ID | Caso | Esperado |
| --- | --- | --- |
| BIND-01 | Configuración del host | Default literal `"127.0.0.1"`; `"0.0.0.0"` o `"::"` se rechazan al arrancar (error de config, no warning) |
| BIND-02 | Runtime | `server.address().address === "127.0.0.1"` |
| BIND-03 | Sistema operativo | `Get-NetTCPConnection -LocalPort <port> -State Listen` muestra solo `127.0.0.1`; ningún `0.0.0.0` ni `::` |
| BIND-04 | Prueba negativa | Desde la IP LAN de la máquina (si existe) el puerto no responde; en CI sin LAN queda como manual/condicional |
| BIND-05 | Header `Host` | `Host: evil.example` → 403/400; `Host: 127.0.0.1:<port>` → 200 |
| BIND-06 | `Origin` en POST | `https://evil.example` → 403; `http://127.0.0.1:<port>` → 200; sin `Origin` (curl) → política definida (recomiendo permitir solo con Content-Type JSON) |
| BIND-07 | CORS | `Access-Control-Allow-Origin` nunca `*` ni eco ciego del Origin |
| BIND-08 | `localhost` vs `127.0.0.1` | Documentar si `http://localhost:<port>` funciona (puede resolver `::1`); si no, el README debe indicar usar `127.0.0.1` |
| BIND-09 | Arranque | El puerto es configurable; el host no se puede cambiar por env sin validación explícita |

### Criterios de salida

- Toda la matriz con resultado esperado y ningún 500 en los casos listados.
- Cobertura de las cuatro rutas y de cada rama del mapeo de errores.
- BIND-01..03 y BIND-05..07 verdes en Windows (plataforma de la consola) y en CI Linux.
- Un test que falle si alguien cambia el binding a `0.0.0.0`/`::`.
- La matriz vive en el repo como tests de vitest antes de declarar listo el hito de consola (M3 del spec).

## Qué no verifiqué

- **No ejecuté ninguna prueba:** no existe `apps/wires-console` ni un servidor HTTP en este árbol.
- **No verifiqué el binding real a `127.0.0.1`:** no hay `listen()` que inspeccionar; BIND-* son requisitos propuestos, no comportamiento medido.
- **No verifiqué el store Postgres de la compuerta** (solo existe `InMemoryApprovalStore`) ni sus transacciones, locks o concurrencia.
- **No verifiqué autenticación, identidad del actor ni aislamiento multi-tenant real** (no están implementados y no hay RLS).
- **No verifiqué la escritura de eventos de auditoría** ni la redacción de PII en la API (no hay código).
- **No verifiqué el manejo del plazo legal:** la compuerta no conoce `deadline_at`; es comportamiento a implementar.
- **No instalé dependencias ni corrí `pnpm`/`vitest`** (pedido explícito, y el árbol no tiene `node_modules`).
- **No comparé contra commits anteriores:** `main` no tiene commits; todo está sin trackear.
- **No verifiqué la interacción con Hacienda sandbox, el puente de Power Automate ni UiPath** (fuera de alcance).
- **No validé que los códigos 400/404/409 propuestos coincidan con una decisión ya tomada del equipo:** son una propuesta a congelar.
