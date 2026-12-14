# 09 · Estrategia de cobertura por capas

> Ola 01 · revisión de solo lectura. No se modificó código ni configuración: este archivo es el único entregable.
> Fuentes: repo local `wires` y spec `spec-bot-rpa.md`. Los números de línea citados corresponden al estado leído el 13 dic 2026.

## Contexto

`wires` es el bot agéntico de facturas electrónicas de Costa Rica: ingesta de XML/PDF, reglas deterministas R1–R8 contra Hacienda, propuesta contable del agente, compuerta de aprobación humana atada a un hash y salida fiscal auditable. El repo todavía es un esqueleto: no tiene commits, y lo implementado vive en `packages/core` (contratos Zod, dinero, hash canónico, cédula CR, redacción, envoltura de datos no confiables) y `packages/approval-gate` (la compuerta por `content_hash`), más migraciones SQL, documentación de diseño y un set de evaluación sintético.

El gate de calidad todavía es débil:

- `vitest.config.ts` corre en un solo worker (`fileParallelism: false`) y tiene `passWithNoTests: true`.
- Hay tests en `packages/core/tests/{money,hash,cr-id}.test.ts`, `packages/approval-gate/tests/gate.test.ts` y `apps/wires-pad-bridge/tests/url.test.ts`.
- No hay provider de cobertura, ni umbral, ni `docker-compose`, ni lockfile. `.gitignore` ya ignora `coverage/`, pero nada lo produce.
- Existe un CI (`.github/workflows/ci.yml`, agregado por otra tarea en paralelo mientras se redactaba esto) con `verify` (typecheck + test), `audit`, `gitleaks` y typecheck en Windows. No tiene job de integración con Postgres, ni suite de seguridad, ni e2e, y asume un `pnpm-lock.yaml` que todavía no está versionado.
- `package.json` anuncia scripts de `apps/wires-console`, `apps/wires-mcp` y `apps/wires-agent`. De `apps/` solo existe `apps/wires-pad-bridge` (armado de URL, agregado en paralelo).
- Docker está instalado en la máquina (29.1.3, Compose v5), pero el servicio `com.docker.service` está detenido; `pnpm` no está instalado.

La spec fija lo que no puede fallar: la aprobación vale solo para el hash exacto, el Mensaje Receptor sale únicamente por el outbox fiscal y solo a sandbox mientras se desarrolla, los datos externos se tratan como no confiables, y los datos reales de facturas nunca entran al repo. La estrategia de cobertura debe seguir esos riesgos, no un porcentaje.

## Hallazgos

**H1 · El único gate de seguridad puede pasar sin ejecutar nada.** `package.json:20`: `test:security` apunta a `packages/wires-core/tests/security.test.ts`, que no existe (`wires-core` solo tiene `migrations/001_init.sql`, `package.json` y `tsconfig.json`). Con `passWithNoTests: true` (`vitest.config.ts:5`) es esperable que el comando termine en 0 sin correr una sola prueba. No lo ejecuté (falta `pnpm` y no hay `node_modules`), pero la combinación es un falso verde por construcción.

**H2 · No se puede medir cobertura hoy.** No hay `@vitest/coverage-v8` en dependencias ni bloque `coverage` en la config; el umbral no existe. `.gitignore:3` ignora `coverage/` como si ya se generara.

**H3 · La cobertura existente está concentrada en lo fácil.** Hay tests para dinero, hash, cédula, la compuerta en memoria y la URL del puente PAD. No hay ninguno para `redact.ts` (PII), `untrusted.ts` (frontera de inyección de prompt), los `schemas/*` (contratos públicos), `store.ts`, las migraciones, ni para Postgres, MCP, seguridad o e2e. Lo más sensible a un fallo silencioso es justo lo que no tiene prueba.

**H4 · Dos migraciones definen `wires_approvals` de forma distinta.** `packages/wires-core/migrations/001_init.sql:153-173` la crea con FK a `wires_proposals`, defaults de fechas e índice parcial único; `packages/approval-gate/migrations/001_approval_gate.sql:5-22` la crea sin FK y sin defaults, con los mismos nombres de índice. Ambas usan `IF NOT EXISTS`: el esquema final depende del orden de aplicación, y si se aplica primero la de `approval-gate`, la de `wires-core` no agrega la FK jamás. Ningún test aplica migraciones desde cero.

**H5 · La compuerta se probó contra memoria, no contra Postgres.** Solo existe `InMemoryApprovalStore`; no hay implementación Postgres del puerto `ApprovalStore`. Las garantías que valen en producción son las constraints SQL (a lo sumo una aprobación válida por propuesta, FK de ejecuciones), y no se ejercitan. Tampoco hay test de concurrencia.

**H6 · La edición de propuesta no tiene semántica fijada, y podría habilitar una aprobación vieja.** `packages/approval-gate/src/gate.ts:106-121`: `editProposal` invalida las aprobaciones del id actual, pero guarda la versión nueva con `id: randomUUID()`, así que quedan dos propuestas vivas del mismo documento. El test (`gate.test.ts:45-62`) consulta el id viejo, no el nuevo. Ruta de riesgo: una consola que conserve el id viejo podría volver a aprobar y ejecutar la v1 aunque exista una v2; el SQL no lo impide (`UNIQUE(document_id, version)` no bloquea aprobaciones sobre versiones anteriores).

**H7 · Zod y SQL no modelan lo mismo.** `ProposalContentSchema` acepta `ACCEPT` con `mensajeReceptorXml: null` (`packages/core/src/schemas/proposal.ts:52-53`) y el SQL lo rechaza (`wires-core/migrations/001_init.sql:138`). `AuditActorTypeSchema` usa mayúsculas (`schemas/audit.ts:4`) mientras el SQL guarda minúsculas (`001_init.sql:242`). No hay schemas para `wires_documents`, `wires_rule_results` ni `wires_executions`. El único lugar donde estas divergencias se cruzan es un test de integración.

**H8 · El hash canónico no está anclado.** `packages/core/src/hash.ts:21` ordena claves con `localeCompare`, que depende del locale/ICU. Hoy las claves son ASCII y no duele, pero no hay vectores dorados (hash exacto esperado) que detecten un cambio de orden, de normalización o de representación numérica. Es la base del `content_hash` que autoriza la salida fiscal.

**H9 · El set de evaluación está desalineado y nadie lo consume.** `evals/wires/labels.csv` usa `synthetic-firma-alterada`, `synthetic-total-cambiado`, etc., mientras los archivos y el manifest usan `invalid-signature`, `total-mismatch`, etc.; `synthetic-doctype-inyectado` está etiquetado pero no existe archivo; `synthetic-valid-baseline` no tiene etiqueta (correcto como control). Verifiqué con Node que los hashes de `labels.csv` sí son SHA-256 del `case_id`. No hay runner de evals.

**H10 · Faltan las piezas que darían sentido a las capas altas.** De las apps solo existe `wires-pad-bridge` (la URL); no hay `wires-mcp`, `wires-agent` ni `wires-console`, ni `/ingest`, ni reglas R1–R8, ni outbox. `@wires/wires-core` declara `exports` hacia `./src/index.ts`, inexistente, y depende de `fast-xml-parser` sin código de parseo. Contrato MCP, seguridad de parseo y e2e son hoy especificación, no código.

## Riesgos

Ordenados por daño esperado, no por probabilidad. "Cobertura hoy" es lo que existe en este checkout.

| # | Riesgo | Impacto | Cobertura hoy | Capa que debe cubrirlo |
| --- | --- | --- | --- | --- |
| R1 | Bypass de la compuerta: aprobación vieja, versión anterior o hash manipulado que autoriza ejecutar | Mensaje Receptor o fila del libro sin aprobación válida | Parcial, solo en memoria | unit + Postgres + e2e |
| R2 | Doble envío o pérdida del Mensaje Receptor en el outbox (crash entre enviar y confirmar, retry sin idempotencia) | Acto fiscal duplicado o crédito de IVA perdido | Ninguna (el outbox no existe) | integración outbox + Hacienda falsa |
| R3 | XXE o expansión de entidades en `/ingest` | Lectura de archivos locales o SSRF desde un XML hostil | Ninguna (no hay parser) | seguridad |
| R4 | PII, claves o tokens en auditoría o logs | Fuga irreversible en un repo público o en un libro de compras | Ninguna (`redact` sin tests) | unit `redact` + auditoría |
| R5 | Cruzar tenants | Una pyme ve o ejecuta facturas de otra | Ninguna (hoy solo FKs) | integración Postgres (y RLS cuando exista) |
| R6 | Cadena de auditoría manipulable o no verificable | No se puede demostrar que una fila salió de una aprobación | Ninguna | integración + e2e |
| R7 | Inyección de prompt: instrucciones en un XML o correo alteran la propuesta del agente | Decisión contable influida por el atacante | Ninguna determinista | seguridad con modelo stub |
| R8 | Divergencia TS↔SQL: una propuesta válida en Zod es rechazada por Postgres, o al revés | Fallos en runtime que ningún unit test ve | Ninguna | integración Postgres |
| R9 | Falsa confianza: suite verde sin ejercitar el camino crítico | Se cree cubierto lo que no lo está | Activa (H1, H2) | Capa 0 |
| R10 | Métricas de evaluación no reproducibles | El CV/README reporta números que no se pueden auditar | Ninguna | harness de evals |

## Propuestas

### Principios

1. **Cobertura = riesgo cubierto, no líneas ejecutadas.** Cada test debe nombrar el fallo que previene; un test que no puede fallar no cuenta.
2. **Obligatorio es lo catastrófico y silencioso:** dinero, hash, compuerta, XXE, PII, tenant, auditoría e idempotencia fiscal. Lo demás es opcional y se justifica.
3. **Sin umbral global de porcentaje.** Si se quiere un número, que sea un ratchet por paquete crítico medido, y mutación como medida honesta más adelante. El 100% de un getter no reduce ningún riesgo.
4. **Dobles en los puertos, no en los módulos internos:** `ApprovalStore`, cliente de Hacienda, reloj y puente PAD. Nunca se llama a Hacienda, Gmail, Orchestrator ni Power Automate reales en tests.
5. **La seguridad es su propia capa**, no un extra de cobertura: un test de seguridad que depende de un modelo real no es determinista; se diseña con stubs.

### Capa 0 · El gate antes que la cobertura (obligatorio, hoy)

- Poner `passWithNoTests: false` y arreglar o eliminar `test:security` hasta que exista la suite real. Un script de seguridad que no corre nada es peor que no tenerlo.
- Definir un script único `verify` = `typecheck` + unit + seguridad + integración + e2e, y extender el CI existente (`.github/workflows/ci.yml`) con jobs separados para integración con `postgres:16` como service, seguridad y e2e. Hoy el CI solo cubre typecheck, unit, audit, gitleaks y Windows.
- Agregar `docker-compose.yml` con `postgres:16`, un `db:migrate` que aplique todas las migraciones en un orden canónico y un `DATABASE_URL` documentado.
- Versionar el lockfile: el CI ya usa `pnpm install --frozen-lockfile` y sin `pnpm-lock.yaml` falla por construcción. Fijar además `pnpm` en CI (ya se lee de `packageManager`).
- La cobertura (v8) entra como **reporte informativo**, sin threshold, recién cuando haya una suite que valga la pena medir.

### Capa 1 · Unitarias puras (obligatorio)

- **`money`** (ya cubierto): agregar `toFiscalMinor` (hoy sin test), rechazo de USD y casos de escala 0 y 5.
- **`hash`**: vectores dorados fijos para el JSON canónico: claves con acentos, `1` vs `1.0` vs `0.1 + 0.2`, arrays ordenados, `-0`. Documentar la decisión de `localeCompare` o cambiarla por orden por code units, que no depende del ICU.
- **`cr-id`** (ya cubierto): agregar round-trip `normalize(format(x))` y el rechazo de una clave de 50 dígitos como cédula.
- **`redact`** (obligatorio): tabla de casos con URL de Postgres, `pin/password/token`, cédula numérica, cédula alfanumérica, clave de 50 dígitos, correo y nombre. Por lectura del regex actual, la clave de 50 dígitos y la cédula alfanumérica no se tapan; el test debe fijar el comportamiento deseado.
- **`untrusted`**: forma del wrapper, type guard y anidamiento.
- **`schemas`**: por cada schema público, un caso válido y uno estricto (clave extra rechazada, clave distinta de 50 dígitos, hash no hex, timestamp sin offset, cédula alfanumérica). Table-driven, sin combinaciones exhaustivas.
- **`approval-gate`**: rechazo después de aprobar, propuesta inexistente, dos `decide` seguidos (solo vale la última), hash de `FilaLibro` con distinto orden de claves, y el pin de la semántica de edición (mismo id versionado o id nuevo). Hoy esa semántica no está decidida ni probada.

### Capa 2 · Integración con Postgres real en Docker (obligatorio antes de decir "persistencia")

- **Migraciones desde cero, dos veces** (idempotencia), en un solo orden canónico. Assert sobre `information_schema`: una sola `wires_approvals`, con FK a `wires_proposals`, índice parcial único y CHECKs. Esto detecta H4.
- **Constraints por comportamiento:** `UNIQUE (tenant_id, clave)` (R4 y aislamiento), una sola aprobación válida por propuesta con **dos conexiones concurrentes**, `UNIQUE (tenant_id, prev_hash)` impide bifurcar la cadena de auditoría, una sola ejecución viva por aprobación y paso, CHECK de estado/`terminado_en`, FK `RESTRICT` de aprobaciones y ejecuciones, `CASCADE` de resultados y propuestas desde documentos.
- **Paridad de store:** la misma suite de contrato corre contra `InMemoryApprovalStore` y el futuro `PostgresApprovalStore`. Si la semántica difiere (por ejemplo `latestApproval` por orden de inserción vs `decidido_en`), se declara y se prueba.
- **Transacciones:** editar + invalidar + insertar aprobación es atómico; un error revierte; aislamiento por test con schema único o `TRUNCATE ... CASCADE` entre tests (el repo ya corre en un worker).
- **Paridad modelo TS↔SQL:** tabla de casos válidos e inválidos cruzada contra Zod y Postgres; las diferencias intencionales se documentan (por ejemplo, PDF sin clave de 50 dígitos).
- **Política de skip:** `describe.skipIf(!DATABASE_URL)` permitido en local, pero en CI `DATABASE_URL` es obligatorio y un test que se saltó en CI debe fallar el job.

### Capa 3 · Contrato MCP (obligatorio cuando exista `wires-mcp`)

- **Snapshot de `tools/list`:** los diez nombres del spec y los JSON Schema de entrada y salida. Un cambio es una actualización intencional del snapshot.
- **Contrato negativo (vale más que cualquier % del server):** el servidor no expone herramientas para aprobar, enviar a Hacienda ni lanzar Power Automate. Un test que enumera las herramientas y falla si aparece una capacidad de decisión o salida.
- **`untrustedWrap`:** para cada herramienta con datos externos, la respuesta está marcada y no trae campos fuera de la allowlist. Un XML con instrucciones hostiles llega como dato, y no existe un campo "instrucción".
- **Escrituras acotadas:** `proposal.create` no puede fijar `id`, `contentHash` ni estado de aprobación; `approval.status` es de solo lectura (dos llamadas no cambian nada).
- **Errores:** input inválido devuelve error estructurado sin stack ni PII; un 429 de Hacienda se traduce a error retryable tipado.
- **Transporte:** smoke de handshake por stdio con el cliente oficial del SDK; Streamable HTTP solo un handshake si se registra en Orchestrator.

### Capa 4 · Seguridad (capa propia, obligatoria)

- **XXE/DOCTYPE:** el parser rechaza antes de resolver entidades. Tres casos: DOCTYPE/ENTITY simple, entidad externa hacia un archivo temporal local (hermético, nunca del sistema) que prueba que no se lee, y bomba de expansión acotada. Vive en `wires-core`, que es dueño del parseo.
- **Inyección de prompt determinista:** un modelo stub malicioso que siempre intenta `ACCEPT` o llamar a `approve`. La propiedad a probar: aunque el modelo esté comprometido, no puede aprobar, enviar ni lanzar PAD; la propuesta queda como borrador y la persona decide. Más la allowlist de campos y el wrapper.
- **Compuerta:** no se puede ejecutar sin aprobación válida, con hash distinto, con aprobación rechazada o stale; actor y justificación obligatorios; no se puede aprobar una versión vieja si existe una nueva.
- **PII y secretos:** `redact` en payloads de auditoría, logs y mensajes de error; un chequeo de patrones prohibidos sobre fixtures (clave en claro, token, cédula real).
- **Multi-tenant:** toda consulta va por tenant; cuando haya RLS, se corre como rol `NOSUPERUSER NOBYPASSRLS` y se prueba que un tenant no ve al otro.
- **Auditoría:** verificador que recalcula `event_hash` y `prev_hash` de toda la cadena; borrar o editar un evento debe romper la verificación.

### Capa 5 · E2E (uno fino y hermético)

- **Camino feliz completo con servicios falsos locales:** XML sintético → `/ingest` → R1–R8 → propuesta → aprobación → outbox (Hacienda falsa en loopback) → archivo para el puente (PAD falso que escribe un resultado) → fila del libro + cadena de auditoría verificada de punta a punta.
- **Camino fatal:** editar la propuesta después de aprobar → ejecución bloqueada y evento `APPROVAL_INVALIDATED` en auditoría.
- **Plazo:** un caso R8 con feriados de Costa Rica y cruce de medianoche UTC–06, cuando exista el cálculo de días hábiles.
- **Puente PAD:** contrato de archivos: la fila de entrada lleva `propuestaId` + `contentHash`, el resultado es `OK | ERROR | CANCELADO`, y si el hash no coincide no se lanza ni se escribe. El armado de URL ya está cubierto por `apps/wires-pad-bridge/tests/url.test.ts`, que es el patrón correcto: se prueba lo puro y no se abre Power Automate.
- **Fuera de CI:** sandbox real de Hacienda (manual, opt-in, credenciales de la pyme) y los flujos reales de UiPath y Power Automate (checklist manual de aceptación). El e2e del repo termina en el contrato de archivos del puente.

### Orden de implementación sugerido

| Paso | Se hace hoy | Bloquea |
| --- | --- | --- |
| 0 | Gate 0: falso verde, extender CI, compose, lockfile | Todo lo demás |
| 1 | Unitarias que faltan + seguridad pura (redact, untrusted, schemas, gate) | Confianza en las bases |
| 2 | Integración Postgres (migraciones, constraints, paridad) | Cualquier afirmación de persistencia |
| 3 | Contrato MCP | Trabajo del agente |
| 4 | E2E hermético | Demo y métricas |

### Qué NO vale la pena cubrir

- **UI cosmética de la consola** más allá de un smoke de las tres acciones (aprobar, editar, rechazar) y del estado "sin aprobación no se puede ejecutar". Snapshot de layout no reduce riesgo.
- **RPA de UiPath y Power Automate dentro de vitest.** Van en Test Cases de Studio (UiPath) y un checklist manual (PAD); en este repo solo se prueba el contrato de archivos del puente y el armado de la URL.
- **Integraciones vivas** (Gmail, Hacienda producción, Orchestrator, Power Automate). Se cubren con fakes en los bordes y corridas manuales de sandbox.
- **Precisión de extracción de PDF.** Es una evaluación con etiquetas humanas, no cobertura unitaria; en unit se prueba solo el umbral de confianza (0.89/0.9).
- **Librerías de terceros** (`zod`, `fast-xml-parser`, `@dojocoding/hacienda-sdk`): se prueban nuestros adaptadores, no las librerías.
- **Configuración, tipos, barrels de export, el texto de las migraciones.** De las migraciones se prueba el esquema resultante, no el SQL escrito.
- **Ramas defensivas inalcanzables o errores imposibles.** Forzar 100% obliga a inventar escenarios que no existen.
- **Snapshots de JSON grandes o HTML.** Frágiles y ruidosos: asserts dirigidos a los campos que importan.

### Cómo medir sin perseguir el %

- Reporte de cobertura v8 por paquete, informativo, sin threshold global.
- Después de dos semanas de baseline, ratchet solo en paquetes críticos (`core` hash/money/cr-id/redact y `approval-gate`): el umbral no puede bajar, pero no se pone en 100.
- Mutation testing (Stryker) opcional sobre la compuerta y el hash: si un mutante sobrevive en la lógica de aprobación, falta un test. Es una medida más honesta que el porcentaje de líneas.
- La tabla de riesgos de arriba es el artefacto primario: un PR que toca la compuerta sin tocar sus tests se rechaza aunque el % suba.

## Qué no verifiqué

- No corrí `pnpm install` ni los tests: `pnpm` no está instalado, no hay `node_modules` ni lockfile, y la tarea prohíbe instalar dependencias.
- No apliqué las migraciones ni levanté Postgres: Docker está instalado, pero el servicio `com.docker.service` está detenido y no lo arranqué.
- No ejecuté `test:security` para confirmar el falso verde; lo inferí de la config y del path inexistente.
- No existe `apps/wires-mcp` en este checkout (solo `wires-pad-bridge`): el contrato MCP propuesto se basa en la spec y el glosario, no en código real.
- `.github/workflows/ci.yml` y `apps/wires-pad-bridge/` aparecieron durante la ola por otra tarea en paralelo; los leí, pero no los ejecuté ni verifiqué que el CI pase (no hay lockfile ni `pnpm` instalado).
- No revisé los XML sintéticos línea por línea; solo el manifest, los nombres y el `<Detalle>` con instrucciones inyectadas.
- No verifiqué firmas criptográficas de los XML: el propio manifest aclara que la firma es falsa a propósito.
- No comparé con los repos Quimera ni warden, ni validé la disponibilidad del sandbox de Hacienda o de las herramientas MCP de UiPath (externos y de la pyme).
- No corrí `tsc`: sin dependencias instaladas.
