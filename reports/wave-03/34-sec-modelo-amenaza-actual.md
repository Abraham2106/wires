# 34 · Modelo de amenaza actualizado contra el árbol real

Fecha: 14 dic 2026 · Repo: `wires` · Subagente de solo lectura (sin edición de código)

**Snapshot.** Revisión hecha entre ~00:05 y ~00:20, hora local. Evidencia ejecutada: `corepack pnpm test` a las 00:15 → **17 archivos, 154 pruebas en verde**; `corepack pnpm typecheck` → los 8 proyectos del workspace compilan; `corepack pnpm test:security` → 5 pruebas en verde. El árbol cambió durante la revisión (por ejemplo `apps/wires-console/src/server.ts` pasó de 91 a 125 líneas, aparecieron `tests/server.test.ts` y `writePadInputFile`), así que los estados de este informe corresponden a lo leído y corrido en esa ventana, no a un commit congelado.

## Contexto

El encargo es contrastar el modelo de amenaza con el árbol real: qué se cerró, qué sigue abierto, qué se aceptó. La referencia previa es `docs/wires/seguridad.md`, escrito cuando el repo solo tenía `@wires/core` y `approval-gate`; hoy hay 8 proyectos (4 paquetes y 4 apps) y 154 pruebas.

Método: lectura de código fuente, migraciones, documentos de diseño (`docs/wires/`), ADRs y pruebas; ejecución de la suite completa, typecheck y `test:security`. No se editó nada, no se instaló nada y no se usó git. Los estados se clasifican así:

| Estado | Significado en este informe |
| --- | --- |
| **Cerrada (repo)** | Hay código en wires y una prueba automatizada que cubre el vector, y la suite pasa. |
| **Parcial** | Hay un control en una capa, pero falta otra capa (persistencia, frontera, integración) o falta prueba. |
| **Abierta** | No hay control efectivo en el repo. |
| **Aceptada** | Límite asumido explícitamente por el MVP. |
| **Por verificar** | Depende de Postgres, Windows/PAD, UiPath, Hacienda o datos reales. |
| **No aplica aún** | Depende de una pieza que no existe. |

## Qué cambió respecto de `seguridad.md`

| `seguridad.md` decía | Árbol real hoy | Efecto |
| --- | --- | --- |
| "Lo único verificado es la compuerta… el repo solo tiene `@wires/core` y `approval-gate`" | 8 proyectos: `core`, `approval-gate`, `wires-core`, `fiscal-outbox`, `wires-mcp`, `wires-agent`, `wires-console`, `wires-pad-bridge`; 154 pruebas pasan | El modelo ya no puede leer casi todo como "Diseñado"; la mayoría de los T tienen código y prueba |
| "R1–R8, MCP, agente, salida a Hacienda, PAD, UiPath y bitácora: todo diseño" | R1–R8 con pruebas; MCP stdio con 10 herramientas; agente con allowlist; outbox con dedupe y backoff; puente PAD con correlación de resultado; cadena de auditoría en memoria con verificación | Cierre parcial de T1–T12; integraciones externas siguen en stub/offline |
| S17: "`pnpm test:security` apunta a un archivo que no existe" | `packages/wires-core/tests/security.test.ts` existe y pasa (5 pruebas) | **S17 cerrado** (aunque `test:security` cubre solo ese archivo, no todas las pruebas de seguridad) |
| S3: "hay esquema Zod, pero no tabla, escritor ni verificador" | `audit-chain.ts` (append/verify) + tabla `wires_audit_events` en la migración + tests de manipulación, borrado y reordenamiento | **S3 parcial**: sigue faltando el escritor/verificador Postgres y el anclaje externo |
| S2: "el store Postgres no está implementado" | Sigue sin haber adaptador Postgres (no hay `pg` en el árbol); la migración `packages/wires-core/migrations/001_init.sql` ahora incluye FK `proposal_id → wires_proposals` e índice único parcial de aprobación válida | Sigue abierta, pero con mejor esquema |
| S4: "no hay idempotencia" | `fiscal-outbox` con `dedupeKey`, estado `ENVIADO` antes de la llamada, `INCIERTO`, y un índice único de ejecución viva | **S4 parcial**: sin reconciliación con Hacienda ni claim entre workers |
| S6: "no fija tamaño máximo" | `MAX_XML_BYTES = 2 MiB` + rechazo de `DOCTYPE`/`ENTITY` antes de parsear, con pruebas | **S6 parcial**: tamaño y XXE sí; profundidad y tiempo de parseo no |
| S7: "faltan allowlist y prueba de inyección" | Allowlist por herramienta en `apps/wires-agent/src/policy.ts` + prueba de inyección | **S7 parcial**: la allowlist vive en el agente, no en la frontera MCP |
| S10: "carrera de duplicados" | `KeyedLock` en proceso + índice único `(tenant_id, clave)` en la migración + pruebas de ingesta concurrente | **S10 parcial**: sin manejo de violación de constraint en Postgres |
| S8: "redacción sin pruebas" | `redactAuditText` tiene prueba | Pero **no está cableada** en ningún escritor (ver H7) |

## Hallazgos con evidencia

**H1 · La superficie creció y la documentación de seguridad quedó atrás.**
`docs/wires/seguridad.md` sigue afirmando que solo existen dos paquetes y que "todo lo demás es diseño"; los ADR 0003, 0004 y 0007 siguen en "Propuesto (diseño; aún no implementado)" y `docs/wires/runbook.md` dice "Estado: diseño". En el árbol real hay implementación y pruebas para buena parte de eso. Evidencia: lectura de los documentos + `corepack pnpm test` (154 pruebas). La consecuencia práctica es que hoy no hay un único documento cuyo estado coincida con el código, que es justamente lo que este informe intenta corregir.

**H2 · XXE y expansión de entidades: control real y probado.**
`packages/wires-core/src/xml/safe-parse.ts` (`assertSafeXml`) rechaza `<!DOCTYPE|<!ENTITY` **antes** de parsear y corta en 2 MiB; el parser se configura con `processEntities: false` y `htmlEntities: false`; R1 vuelve a chequearlo; la ingesta archiva el documento sin crearlo y lo audita. Pruebas: `safe-parse.test.ts` ("rechaza DOCTYPE antes de parsear", "detecta versión y tamaño"), `ingest.test.ts` ("archiva XXE sin tocar la base"), `security.test.ts` ("rechaza XXE y no crea documento"). **Cerrada para el vector conocido**; residual: no hay límite de profundidad/tiempo de parseo ni fuzzing (S6).

**H3 · Inyección de instrucciones: mitigada en capas, no cerrada.**
`untrustedWrap` se aplica en las 7 herramientas MCP que devuelven datos externos (`apps/wires-mcp/src/tools.ts`); el agente filtra campos con `ALLOWED_FIELDS_BY_TOOL` (`apps/wires-agent/src/policy.ts`) antes de llamar al modelo; el XML sospechoso se marca `SUSPECTED_PROMPT_INJECTION` y se audita sin obedecerlo (`scanSuspiciousContent`, `ingest.ts`). Pruebas: `security.test.ts` ("trata instrucciones escondidas como dato y las audita"), `agent.test.ts` ("el modelo nunca recibe el XML crudo, la clave ni instrucciones escondidas"), `tools.test.ts`. **Parcial**, por tres motivos: (a) la allowlist vive en el agente, no en el servidor MCP: un cliente MCP distinto recibe `invoice.get` con `clave` y líneas completas; (b) el filtro es superficial, los objetos anidados (`lineas`, `emisor`, `receptor`) pasan enteros, incluidas cédulas; (c) el modelo de prueba es un mock determinista, así que se prueba el flujo de datos, no la resistencia de un modelo real.

**H4 · La compuerta es sólida como librería; el "único punto de enforcement" no existe.**
`ApprovalGate` (`packages/approval-gate/src/gate.ts`) exige aprobación del hash actual y de la última versión, invalida al editar, detecta propuesta manipulada antes de decidir y no deja mutar una aprobación rechazada. 12 pruebas en `gate.test.ts`. `fiscal-outbox` vuelve a consultar la compuerta antes de encolar y antes de enviar (`outbox.ts`, pruebas "no encola sin aprobación válida" y "cancela si la aprobación se invalidó"). Pero `launchPad` recibe `authorization: { allowed: boolean }` del llamador (`apps/wires-pad-bridge/src/launch.ts`) y no verifica nada él mismo; y no hay un proceso que una consola → compuerta → outbox → PAD. **Parcial**: T3 se cumple en piezas, no de punta a punta.

**H5 · Persistencia Postgres: solo esquema, ningún adaptador.**
No hay `pg`, `Pool` ni cliente Postgres en el código (búsqueda en `*.ts` sin coincidencias). Los stores reales usados son en memoria (`InMemoryApprovalStore`, `InMemoryDocumentStore`, `InMemoryOutboxStore`). La migración `001_init.sql` define FKs, CHECKs de hashes de 64 hex, `UNIQUE (document_id, version)`, índice único parcial de aprobación válida y tabla de auditoría encadenada por tenant; `fiscal-outbox/migrations/001_outbox.sql` tiene `dedupe_key UNIQUE` y un índice de ítem activo, pero **sin FKs** a aprobaciones/documentos. No hay RLS (la propia migración lo anota como pendiente). Consecuencia: T4, T5, T6 y T10 están probadas solo contra memoria, y una aprobación no está firmada: quien pueda escribir en la base puede editar propuesta y aprobación a la vez (S2).

**H6 · Cadena de auditoría: implementada y probada en el núcleo, no persistida.**
`packages/core/src/audit-chain.ts` implementa `appendAuditEvent` y `verifyAuditChain`; `audit-chain.test.ts` cubre contenido alterado, evento borrado, reordenamiento y primer evento con `prevHash` no nulo (10 pruebas). La migración tiene `prev_hash`/`event_hash` con CHECK de 64 hex, `UNIQUE (event_hash)` e índice único `(tenant_id, prev_hash)` que impide bifurcar. El runtime offline escribe y verifica la cadena en memoria. **Parcial**: no hay escritor/verificador Postgres, no hay anclaje externo (un truncado total no se detecta) y el sink en memoria encadena globalmente, no por tenant.

**H7 · La redacción existe pero no se usa en ningún camino de escritura.**
`redactAuditText` (`packages/core/src/redact.ts`) solo aparece en su definición y en una prueba (`security.test.ts`). Ningún escritor la llama. Los payloads de auditoría guardan la clave de 50 dígitos y la cédula del emisor (`ingest.ts`, evento `DOCUMENT_RECEIVED`), la justificación humana tal cual (`apps/wires-console/src/api.ts`), y la explicación del agente en `exception.explain` (`apps/wires-mcp/src/tools.ts`) sin redactar. Además la redacción es regex best-effort y no cubre XML, nombres ni correos anidados. **T8 sigue abierto en la práctica** aunque la función esté probada.

**H8 · Outbox fiscal: buen diseño de "al menos una vez", sin exactamente-una-vez.**
Puntos fuertes: `dedupeKey = sha256(tenant + clave + tipo)`; el ítem se marca `ENVIADO` **antes** de la llamada para que una caída quede `INCIERTO` y no en un reenvío silencioso; un 429 espera ≥10 minutos; si la compuerta se invalida, el ítem se cancela. Pruebas: 8 en `outbox.test.ts` (no encolar sin aprobación, dedupe, cancelación, 429, error no reintentable, caída del delivery, vacío). **Parcial**: `INCIERTO` es terminal (no hay consulta a Hacienda por clave antes de reintentar), `processNextOutboxItem` hace list-then-update sin claim ni lock (dos workers pueden tomar el mismo ítem), el `DeliveryPort` real no existe y el store es en memoria (S4 abierta).

**H9 · Power Automate: correlación de resultado, pero autorización y resultado no son confiables.**
`writePadInputFile` escribe la fila aprobada de forma atómica (tmp + rename) y valida `proposalId`/`contentHash`; `readPadResult` + `assertPadResultMatches` exigen que el `proposalId` del resultado coincida. Pruebas en `launch.test.ts`/`url.test.ts`. **Parcial**: el flujo `RegistrarCompra` del repo es documentación (`rpa/power-automate/RegistrarCompra/README.md`), no un flujo ejecutable; el archivo de entrada y el de resultado no están firmados; `contentHash` solo se compara si viene no nulo (un resultado viejo con el mismo `proposalId` pasa); `runId` no se ata a un lanzamiento previo; no hay lock por propuesta ni clave de idempotencia de lanzamiento (T12); el evento de auditoría `PAD_LAUNCHED`/`PAD_RESULT` no lo emite ningún código (solo existe en el enum del esquema).

**H10 · Consola local: superficie nueva, bien acotada pero sin identidad.**
`apps/wires-console/src/server.ts` escucha en `127.0.0.1`; `http-utils.ts` exige loopback, `Host` loopback (DNS rebinding), `Origin` loopback si viene, `application/json` en POST que mutan estado y `Sec-Fetch-Site` same-origin/none (CSRF), y limita el cuerpo a 1 MiB. `server.test.ts` cubre Host no loopback (403) y POST con `text/plain` (415). También hay `POST /ingest` (contrato del robot) que acepta XML de cualquier proceso local. **Parcial**: no hay autenticación, autorización, sesión ni límite de intentos; `actor` es texto libre; cualquier proceso local puede ingestar o aprobar. Es un límite de herramienta local, no una identidad.

**H11 · Las reglas R1–R8 están implementadas, pero los puertos de la demo son stubs.**
`rules/*.ts` + `rules.test.ts` (9 pruebas) cubren las ocho reglas. Pero en `offline-runtime.ts` la verificación de firma solo busca el texto "firma alterada", Hacienda siempre responde "aceptada" y el contribuyente es fijo; no hay dependencia del SDK de Hacienda en el repo. El Mensaje Receptor es una plantilla de desarrollo, no un documento certificado (`proposal-builder.ts` lo documenta). **Parcial**: no hay verificación criptográfica real de firma (T9/R2) ni consulta real a Hacienda.

**H12 · Aislamiento multi-tenant: en la aplicación sí, en la base no.**
`requireDocument` en `apps/wires-mcp/src/tools.ts` compara `document.tenantId` con el tenant del runtime; los stores en memoria filtran por tenant; `wires_documents` tiene FK a `wires_tenants` y clave única por tenant. Pero no hay RLS y varias tablas (`rule_results`, `proposals`, `approvals`, `executions`) no llevan `tenant_id` propio (la migración lo reconoce). **S12 sigue abierta** para el momento en que haya Postgres compartido.

**H13 · Cadena de suministro y CI: cubierto por `ci.yml`, con residuales.**
`.github/workflows/ci.yml` define cuatro jobs: `verify` (typecheck + test en Linux), `audit` (`pnpm audit --audit-level=high`, rompe el build), `secret-scan` (gitleaks sobre todo el historial) y `windows-pad` (install + typecheck en Windows), con `permissions: contents: read`. Falta `SECURITY.md` (el README lo menciona "cuando exista") y no se puede verificar desde el repo que el workflow pase en GitHub. Hay lockfile y `pnpm install --frozen-lockfile` en CI. Residual: protección de rama, revisión de dependencias y ejecución real del workflow no verificadas acá.

**H14 · Bug menor en `KeyedLock`: la entrada del mapa no se libera.**
`packages/core/src/keyed-lock.ts` guarda `previous.then(() => current)` y en el `finally` compara `this.chains.get(key) === current`; como el valor guardado es otro promise, la comparación nunca es verdadera y la entrada queda en el mapa. Con claves `tenant:clave` de facturas válidas, el mapa crece sin límite dentro del proceso. No rompe la serialización, pero es una fuga de memoria y el comentario "se libera" es incorrecto.

## Tabla amenaza → control → prueba → estado

IDs T1–T12 y S1–S17 tomados de `docs/wires/seguridad.md`; T13–T16 son superficies nuevas del árbol actual.

| ID | Amenaza | Control en el árbol real (evidencia) | Prueba | Estado |
| --- | --- | --- | --- | --- |
| T1 | XXE / billion laughs | `assertSafeXml` rechaza `DOCTYPE`/`ENTITY` antes de parsear + 2 MiB; parser con `processEntities:false`; R1 re-chequea; ingesta archiva y audita | `safe-parse.test.ts`, `ingest.test.ts` ("archiva XXE"), `security.test.ts` | **Cerrada (repo)**; residual: profundidad/tiempo sin límite (S6) |
| T2 | Prompt injection | `untrustedWrap` en 7 herramientas MCP; allowlist por herramienta en el agente; detección + auditoría; MCP sin herramientas de aprobar/enviar/lanzar | `security.test.ts`, `agent.test.ts`, `tools.test.ts` | **Parcial** (allowlist fuera de MCP; filtro superficial; modelo mock) |
| T3 | Aprobación saltada | Compuerta niega por defecto; outbox re-chequea; PAD exige `authorization.allowed`; consola decide por `gate.decide` | `gate.test.ts`, `outbox.test.ts` ("no encola"), `launch.test.ts` ("se niega a lanzar") | **Parcial** (PAD recibe un booleano del llamador; no hay punto único e2e) |
| T4 | Aprobación reutilizada | Hash exacto + última versión + invalidación al editar; índice único parcial de aprobación válida en la migración | `gate.test.ts` (editar invalida, versión vieja, explicación) | **Cerrada en librería (unit)**; **Por verificar** en Postgres (sin store) |
| T5 | Hash editado | SHA-256 canónico; `check` recalcula; `decide` se niega ante propuesta manipulada; CHECK de 64 hex en la migración; cadena de auditoría | `gate.test.ts` ("detecta hash manipulado"), `hash.test.ts`, `audit-chain.test.ts` | **Cerrada en librería (unit)**; **Por verificar** el escritor Postgres (S2) |
| T6 | Doble envío a Hacienda | Dedupe por clave; `ENVIADO` antes de la llamada; `INCIERTO` ante caída; espera ≥10 min tras 429; cancelación si la compuerta se invalida | `outbox.test.ts` (dedupe, 429, caída, cancelación) | **Parcial**: sin reconciliación de `INCIERTO`, sin claim entre workers, delivery real ausente |
| T7 | Fila escrita sin aprobación válida | `launchPad` exige autorización; entrada PAD atómica y validada; correlación `proposalId`/`contentHash` del resultado | `launch.test.ts`, `url.test.ts`, `api.test.ts` | **Parcial / Abierta**: resultado sin firma, hash opcional, sin `runId`, sin eventos de auditoría PAD |
| T8 | Fuga de secretos en logs | `redactAuditText` (regex); `.gitignore` para `.env`, `.p12`, `.pem`, `.key`; datos reales gitignored | `security.test.ts` (redacción) | **Parcial**: la función no está cableada a ningún escritor; no hay almacén ni rotación de secretos |
| T9 | Suplantación de receptor | R3 compara cédula normalizada (incluye 4.4 alfanumérica); receptor ajeno se archiva; `cr-id.ts` con pruebas | `rules.test.ts` (R3), `ingest.test.ts` (receptor ajeno), `cr-id.test.ts` | **Parcial**: sin validación SPF/DKIM del correo; aprobador sin identidad (S1); firma R2 es stub offline |
| T10 | Duplicados de clave | `KeyedLock` por `tenant:clave`; chequeo previo en el store; índice único `(tenant_id, clave)` en la migración | `ingest.test.ts` ("dos ingestas concurrentes…", reingesta duplicada) | **Parcial**: sin handler de violación de constraint en Postgres (no hay store); lock solo en proceso |
| T11 | Cuota MCP de 50 llamadas | Runbook: reproceso solo para excepciones; sin contador ni alerta | `runbook.md` (procedimiento) | **Aceptada / Por verificar**: no hay integración UiPath todavía (S11) |
| T12 | Power Automate lanzado dos veces | Correlación de resultado; procedimiento de relanzamiento en el runbook | `launch.test.ts` (correlación); `runbook.md` | **Abierta / Parcial**: sin lock por propuesta ni idempotencia de lanzamiento; control técnico ausente (S13 acepta la sesión Windows) |
| T13 | Abuso de la consola local (DNS rebinding/CSRF/body) | Bind a `127.0.0.1`; Host/Origin loopback; JSON obligatorio en POST que mutan; `Sec-Fetch-Site`; cuerpo ≤1 MiB | `server.test.ts` (Host 403, CSRF 415) | **Parcial**: sin autenticación, actor libre, sin rate limit; el resto probado |
| T14 | Integridad de la base | Migración con FKs, CHECKs, índices únicos, cadena de auditoría; outbox sin FKs; sin RLS; sin adaptador | Ninguna ejecución contra Postgres | **Parcial**: esquema razonable, no probado; S12 abierta |
| T15 | Cadena de suministro / CI | `ci.yml`: typecheck + test, `pnpm audit --audit-level=high`, gitleaks, Windows typecheck, permisos de solo lectura; lockfile | Lectura de `.github/workflows/ci.yml`; el workflow no se ejecutó en esta revisión | **Cubierta en configuración**; residual: sin `SECURITY.md`, ejecución en GitHub no verificada |
| T16 | Ruta PDF sin XML | No implementada; el runbook y el umbral 0.9 están documentados | Ninguna | **No aplica aún** (si se implementa, S16 sigue abierta: sandbox y límites) |

## Amenazas cerradas, abiertas y aceptadas

**Cerradas en el repo (con prueba):**
- **T1** XXE/entidades y límite de tamaño de XML.
- **T4** y **T5** a nivel de librería de la compuerta (no en persistencia).
- **S17** (la prueba de seguridad que faltaba ya existe).

**Siguen abiertas o parciales:**
- **Críticas:** S1 identidad del aprobador (T3/T4/T9), S2 integridad de la compuerta en la base (T5), S4 exactamente-una-vez (T6/T12), S5 integridad de archivos de PAD (T7/T12).
- **Altas:** T8/S8 redacción no cableada y secretos; T2/S7 allowlist solo en el agente; T7/T12 salida PAD; T6 outbox sin reconciliación.
- **Medias:** T9/S9 identidad del correo, T10/S10 carrera de duplicados en Postgres, S12 aislamiento multi-tenant (RLS), S16 ruta PDF, T13 consola sin identidad, T14 sin store Postgres. T15 queda cubierta por `ci.yml` (residual: `SECURITY.md` y ejecución en GitHub sin verificar).
- **Menores:** H14 fuga del `KeyedLock`; `test:security` cubre solo un archivo.

**Aceptadas explícitamente:**
- **S11** cuota MCP de 50 llamadas (medida, no controlada; sin UiPath aún).
- **S13** sesión Windows compartida de Power Automate (el diálogo es el control).
- **S14** datos reales en disco sin cifrar ni retención definida (solo desarrollo).
- **S15** envío en producción fuera de alcance: lo decide la pyme con sus credenciales; hoy solo sandbox.
- **S16** (por verificar) mientras no exista la ruta PDF.

## Riesgos (ordenados)

1. **Identidad del aprobador (S1).** La compuerta es el control central y hoy aprueba cualquier llamada local con un `actor` de texto libre. Mitigado por loopback + Host/Origin, no por autenticación.
2. **Integridad de la compuerta fuera de la memoria (S2).** Sin store Postgres ni firma/MAC de la aprobación, un reinicio pierde el estado y un escritor de la base puede fabricar una aprobación.
3. **Salida PAD (T7/T12/S5).** Autorización booleana, resultado sin firma, hash opcional y sin lock: el escenario "fila vieja/modificada entra al libro" no está cerrado.
4. **Exactamente-una-vez hacia Hacienda (T6/S4).** `INCIERTO` no se reconcilia y no hay claim entre workers; el peor caso es un segundo Mensaje Receptor.
5. **Secretos y PII en auditoría (T8/S8).** La redacción no está cableada y los payloads guardan clave, cédulas y texto humano/modelo.
6. **Frontera MCP (T2/S7).** La allowlist es del agente, no del servidor; otro cliente MCP recibe más campos.
7. **Multi-tenant (S12)** cuando exista Postgres compartido; hoy el modelo es de un tenant.
8. **Fuga de memoria del `KeyedLock` (H14)**: menor, pero está en el camino de toda clave de factura. La cadena de suministro (T15) está razonablemente cubierta por `ci.yml`.

## Propuestas

1. **Un solo punto de enforcement.** Una función de servicio `executeApproved(proposalId, paso)` que consulte la compuerta, escriba la ejecución (con lock por propuesta) y recién ahí llame al outbox o a PAD. Que `launchPad` reciba `approvalId` y verifique internamente, no un booleano.
2. **Cablear la redacción en el borde de auditoría.** Serializar el payload, aplicar `redactAuditText` a cada string (o un `redactAuditValue` recursivo) antes de encadenar, y agregar una prueba con clave, cédula y bearer token dentro de un evento.
3. **Persistencia real de la compuerta.** Implementar `ApprovalStore` sobre `001_init.sql`, probar con Postgres real, y firmar la aprobación (HMAC con clave fuera de la tabla) o al menos verificar el hash y el actor al leer.
4. **Reconciliación antes de reintentar.** Antes de reenviar un `INCIERTO`, consultar Hacienda por clave; en Postgres, claim con `SELECT … FOR UPDATE SKIP LOCKED` y FK del outbox a `wires_approvals`.
5. **Endurecer PAD.** Exigir `contentHash` y `runId` en el resultado, firmar o hashear ambos archivos, emitir `PAD_LAUNCHED`/`PAD_RESULT` a la auditoría y una clave de idempotencia por propuesta.
6. **Mover la allowlist a MCP** (o a un wrapper compartido entre MCP y agent) y filtrar también campos anidados; mantener la prueba de inyección.
7. **Consola:** autenticación mínima o lista de actores configurada, rate limit en `/ingest` y decidir explícitamente si "cualquier proceso local" es aceptable.
8. **RLS y rol no-superusuario** según la nota de la migración, con prueba de acceso cruzado entre tenants; denormalizar `tenant_id` donde haga falta.
9. **CI y documentación:** workflow con `typecheck`, `test`, `test:security` y audit de dependencias; `SECURITY.md`; actualizar los estados de ADRs, runbook y `seguridad.md` (o reemplazarlo por este informe).
10. **Arreglar `KeyedLock`** (guardar `current` en el mapa o comparar el promise guardado) y agregar una prueba de que el mapa queda vacío.
11. **Ruta PDF:** definir sandbox, límites y revisión humana obligatoria antes de implementarla.

## Qué no verifiqué

- **Postgres real:** no levanté la base ni apliqué las migraciones; no existe adaptador Postgres en el árbol, así que no pude probar FKs, índices, RLS ni concurrencia entre procesos.
- **Power Automate en Windows:** solo leí y corrí pruebas en dry-run; no lancé la URL `ms-powerautomate:` ni confirmé el diálogo ni la escritura en el libro.
- **UiPath/Orchestrator/Gmail y Hacienda sandbox:** no existen adaptadores reales en el repo; no probé integraciones ni cuotas.
- **Firma XAdES real:** el puerto offline es un stub; no verifiqué criptografía del XML.
- **Modelo real:** el agente corre con `DeterministicMockModel`; no probé resistencia a inyección con un LLM de verdad.
- **Dependencias y cadena de suministro:** no corrí `pnpm audit` ni gitleaks localmente, y no ejecuté el workflow de GitHub Actions; solo leí `ci.yml`. No revisé el código de `fast-xml-parser` ni del SDK MCP.
- **Fuzzing del parser XML** (profundidad, tiempo, payloads raros): no lo hice.
- **Demo end-to-end actual:** no corrí `pnpm demo` en esta revisión (hay un informe aparte de una ola anterior).
- **Historia del repo:** por la restricción de no tocar git, no inspeccioné commits ni el estado de cambios; el árbol siguió cambiando durante la revisión y no re-revisé cada cambio posterior a las 00:15.
