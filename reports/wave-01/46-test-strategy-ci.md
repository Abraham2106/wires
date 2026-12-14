# 46 · Estrategia de tests en CI

> Ola 01 · revisión de solo lectura. No se modificó código ni configuración: este archivo es el único entregable.
> Fuentes: repo local `wires` (leído y ejecutado el 13 dic 2026) y spec `spec-bot-rpa.md`. Los números de línea corresponden al estado actual del checkout.

## Contexto

`wires` es el bot agéntico de facturas electrónicas de Costa Rica: ingesta de XML 4.4, reglas deterministas R1–R8, propuesta contable, compuerta de aprobación atada a un hash y salidas auditables (Mensaje Receptor a Hacienda y fila del libro por Power Automate). El monorepo usa pnpm 10.33.4, Node 22+ y Vitest 3.2.x con una única configuración raíz (`vitest.config.ts`).

Lo medido hoy en este checkout:

- **Suite offline:** 14 archivos de test, **128 tests, todos en verde** en ~20 s en Windows (`packages/core` 41, `packages/approval-gate` 9, `packages/wires-core` 55, `apps/wires-mcp` 5, `apps/wires-agent` 4, `apps/wires-console` 5, `apps/wires-pad-bridge` 9).
- **CI** (`.github/workflows/ci.yml`): cuatro jobs: `verify` (typecheck + `pnpm test` en Ubuntu), `audit` (pnpm audit high), `secret-scan` (gitleaks) y `windows-pad` (solo install + typecheck en Windows). No hay job de integración con Postgres, ni de seguridad separado, ni de e2e, ni de cobertura.
- **Persistencia:** hay dos migraciones SQL, pero ningún test ni script las aplica. No existe `docker-compose`, ni driver Postgres (`pg`/`postgres`), ni implementación Postgres de los puertos: solo stores en memoria (`InMemoryDocumentStore`, `InMemoryApprovalStore`, `InMemoryAuditSink`).
- **MCP:** `apps/wires-mcp` tiene servidor stdio real, pero sus tests ejercitan los handlers, no el servidor.
- **E2E:** no existe. Lo único que se puede correr hoy es la suite offline y el `demo` de la consola.
- `pnpm-lock.yaml` ya está versionado; `pnpm` no está instalado en esta máquina (corrí Vitest y tsx desde `node_modules/.bin`).

La spec fija los riesgos que la estrategia debe cubrir: el Mensaje Receptor solo sale por el outbox y solo a sandbox, la aprobación vale solo para el hash exacto, los datos externos son no confiables y los datos reales nunca entran al repo. La estrategia de CI debe seguir esos riesgos y, sobre todo, no declarar cubierto lo que no corre.

## Hallazgos

**H1 · El harness puede pasar sin ejecutar ningún test.** `vitest.config.ts:5` tiene `passWithNoTests: true`. Lo verifiqué: `vitest run no-such-test-file` imprime "No test files found, exiting with code 0". Combinado con el `include` de `vitest.config.ts:8-11` (solo `packages/**/tests/**/*.test.ts` y `apps/**/tests/**/*.test.ts`), un test nuevo en `src/`, en `test/` o con otro sufijo (`.spec.ts`) nunca corre y nadie se entera. Además `package.json:20` define `test:security` como una ruta fija (`packages/wires-core/tests/security.test.ts`): si ese archivo se mueve o se renombra, el script sigue saliendo 0.

**H2 · Cero cobertura de Postgres, por diseño y por infraestructura.** Las migraciones existen (`packages/wires-core/migrations/001_init.sql`, `packages/approval-gate/migrations/001_approval_gate.sql`) pero ningún test las aplica. Las dos definen `wires_approvals` distinto: `001_init.sql:153` la crea con FK a `wires_proposals` y defaults; `001_approval_gate.sql:5` la vuelve a crear sin FK. Ambas usan `IF NOT EXISTS`, así que el esquema final depende del orden de aplicación. Tampoco hay políticas RLS en las migraciones (busqué `ROW LEVEL SECURITY`, `CREATE POLICY`, `GRANT`: ninguna), de modo que el aislamiento por tenant es hoy solo de aplicación. El CI en verde no dice nada sobre nada de esto.

**H3 · El CI no separa seguridad, integración ni e2e.** `verify` (`ci.yml:24-53`) corre todo junto; los tests de seguridad existen (`packages/wires-core/tests/security.test.ts`, 5 tests) pero no hay una señal dedicada ni se invoca `pnpm test:security`. `windows-pad` (`ci.yml:104-129`) solo tipa: el código Windows-only de lanzamiento nunca se ejecuta. No hay step de integración ni de e2e.

**H4 · El contrato MCP se prueba a nivel de handler, no de servidor.** `apps/wires-mcp/tests/tools.test.ts:4` importa `createToolHandlers` y `TOOL_DEFINITIONS` desde `tools.js`; nunca importa `server.ts`. Quedan sin cubrir el payload real de `tools/list` (`server.ts:17-23`), la forma de error de `CallTool` (`server.ts:25-50`) y el handshake stdio. Detalle fino: el servidor no valida los argumentos contra `inputSchema`; los handlers hacen `requireString` y los campos extra se ignoran en silencio. El test negativo de capacidades (10 herramientas, ninguna que apruebe, envíe o lance) es bueno y debe mantenerse.

**H5 · Hay piezas sin test fuera de la suite actual.** `apps/wires-console/src/server.ts` (HTTP, loopback, 404, body) no tiene tests; `api.test.ts` cubre solo `api.ts`. `apps/wires-pad-bridge/src/launch.ts` (`dryRun`, lectura del archivo de resultado) tampoco; solo se prueba `url.ts`. `rpa/` no tiene código ejecutable en vitest. No existe e2e.

**H6 · La suite depende del calendario.** `createOfflineRuntime` usa el reloj real por defecto (`offline-runtime.ts:93`) y cuatro archivos de test lo usan sin fijar la hora: `security.test.ts`, `wires-mcp/tests/tools.test.ts`, `wires-agent/tests/agent.test.ts` y `wires-console/tests/api.test.ts`. Los fixtures están fechados el 2026-12-13 (`synthetic-valid-baseline.xml:56`). Lo comprobé inyectando `now`: con el reloj real de hoy da `EN_REVISION`/`ACCEPT`/R8 ok ("quedan 8 días hábiles, vence 2026-12-23"); con `2027-01-15` da `EXCEPCION`/`REJECT`/R8 rojo ("plazo vencido hace 16 días hábiles"). Cuando se agote el plazo, los tests que esperan `ACCEPT` van a fallar sin que nadie haya tocado código. `rules.test.ts` e `ingest.test.ts` sí usan un reloj fijo y son deterministas.

**H7 · No hay política de skips ni piso de tests.** Nada impide `.skip`, `.todo` o `describe.skipIf`; no hay reporte JSON ni script que cuente lo ejecutado; no hay mínimo por paquete ni ratchet. Un PR puede borrar tests y el CI sigue verde.

**H8 · La documentación sobre tests está desactualizada respecto del código.** `README.md:43` dice "123+ pruebas offline" (medí 128). `docs/wires/seguridad.md:123` (S17) afirma que `test:security` apunta a un archivo inexistente y que `redact`/`cr-id` no tienen pruebas; hoy el archivo existe (5 tests), `cr-id` tiene 13 tests y `redact` se ejercita en seguridad. Importa porque ese documento se usa como fuente de verdad del estado de los controles.

**H9 · La integración no está bloqueada solo por el CI.** Sin stores Postgres ni driver, un job de integración hoy solo podría probar las migraciones y las constraints con SQL crudo, no el camino de la aplicación. Es valioso igual (detecta H2), pero hay que ser explícito sobre su alcance.

**H10 · Todo corre en serie.** `fileParallelism: false` y `maxWorkers: 1` (`vitest.config.ts:6-7`) hacen la suite lenta y ocultan problemas de estado compartido. Es correcto para integración con una única base, pero innecesario para unitarios y seguridad.

## Riesgos

| # | Riesgo | Impacto | Cobertura hoy | Capa que debe cubrirlo |
| --- | --- | --- | --- | --- |
| R1 | Falso verde estructural: no se descubre ningún test y el job sale 0 | Se declara cubierto lo que nunca corrió | Activo (H1) | Gate 0: harness |
| R2 | Migraciones que nunca se aplican y divergen (dos `wires_approvals`) | Persistencia rota en runtime, aprobaciones sin FK | Ninguna (H2) | Integración Postgres |
| R3 | Bomba de calendario: un fixture con fecha fija y reloj real | CI rojo meses después sin cambio de código; se "arregla" aflojando asserts | Activa (H6) | Unit determinista |
| R4 | Deriva de la superficie MCP: herramienta nueva con capacidad de salida o schema cambiado | El agente obtiene más poder del que la compuerta aprobó | Parcial (H4) | Contrato MCP |
| R5 | Regresión de seguridad diluida dentro de la suite unitaria | Nadie ve el rojo específico de seguridad | Parcial (H3) | Proyecto seguridad |
| R6 | E2E y claims de demo sin evidencia | README/demo afirma lo que no se midió | Ninguna (H5) | E2E no-CI + checklist |
| R7 | Job de integración frágil (base compartida, orden de migraciones, flakes) | Se desactiva y vuelve el falso verde | Ninguna | Integración con aislamiento |
| R8 | PII, claves o tokens en fixtures, snapshots o logs de test | Fuga irreversible en un repo público | Parcial (gitleaks) | Seguridad + datos sintéticos |
| R9 | Tests con red o reloj real | Flakes y falsa confianza | Parcial (H6) | Unit con dobles |

## Propuestas

### 1 · Capas, nombres y filtros

Separar por **proyecto de Vitest**, no por carpeta ni por memoria. Vitest 3.2 ya soporta `test.projects` (el `workspace` quedó deprecado) y `--project`:

```ts
// vitest.config.ts (esquema)
export default defineConfig({
  test: {
    projects: [
      { test: { name: "unit", include: ["packages/**/tests/**/*.test.ts", "apps/**/tests/**/*.test.ts"],
                exclude: ["**/*.sec.test.ts", "**/*.int.test.ts", "**/*.e2e.test.ts", "packages/wires-core/tests/security.test.ts"],
                passWithNoTests: false } },
      { test: { name: "security", include: ["**/*.sec.test.ts", "packages/wires-core/tests/security.test.ts"], passWithNoTests: false } },
      { test: { name: "integration", include: ["**/*.int.test.ts"], passWithNoTests: false, fileParallelism: false } },
      { test: { name: "e2e", include: ["e2e/**/*.e2e.test.ts"], passWithNoTests: false } },
    ],
  },
});
```

Scripts raíz propuestos:

```json
"test": "vitest run --project unit --project security",
"test:unit": "vitest run --project unit",
"test:security": "vitest run --project security",
"test:integration": "vitest run --project integration",
"test:e2e": "vitest run --project e2e",
"verify": "pnpm typecheck && pnpm test"
```

Reglas de nomenclatura: `*.test.ts` unitario, `*.sec.test.ts` seguridad, `*.int.test.ts` integración, `*.e2e.test.ts` e2e. El e2e **no** está en `test` ni en ningún check requerido de CI (ver §5). El README documenta qué corre cada comando.

### 2 · Integración con Postgres (service container + migraciones)

Job separado `integration` en GitHub Actions:

```yaml
services:
  postgres:
    image: postgres:16
    env: { POSTGRES_USER: wires, POSTGRES_PASSWORD: wires, POSTGRES_DB: wires_test }
    ports: ["5432:5432"]
    options: >-
      --health-cmd "pg_isready -U wires -d wires_test"
      --health-interval 10s --health-timeout 5s --health-retries 5
env:
  WIRES_DB_URL: postgres://wires_app:wires@127.0.0.1:5432/wires_test
```

Pasos y piezas:

- **Rol de aplicación no superusuario** (`NOSUPERUSER NOBYPASSRLS`) desde el inicio, aunque hoy no haya RLS: cuando se agreguen políticas, el harness ya las va a ejercitar. Un `docker-compose.yml` local replica usuario, base y rol.
- **Runner de migraciones** (`db:migrate`): aplica `wires-core/001_init.sql` y después `approval-gate/001_approval_gate.sql`, en ese orden canónico, **dos veces** para probar idempotencia. Falla con `ON_ERROR_STOP`.
- **Asserts de esquema:** una sola `wires_approvals`, con FK a `wires_proposals`, índice parcial único y CHECKs (leídos de `pg_constraint`/`information_schema`). Esto detecta H2.
- **Constraints por comportamiento:** `UNIQUE (tenant_id, clave)` para R4 y aislamiento; una sola aprobación válida por propuesta con **dos conexiones concurrentes**; `UNIQUE (tenant_id, prev_hash)` impide bifurcar la cadena de auditoría; una sola ejecución viva por aprobación y paso.
- **Paridad TS↔SQL:** la misma tabla de casos válidos e inválidos contra Zod y contra Postgres (por ejemplo `ACCEPT` con `mensajeReceptorXml: null`, que Zod acepta y el SQL rechaza; `actor` en mayúsculas vs minúsculas).
- **Aislamiento por archivo:** un schema por archivo de test (`CREATE SCHEMA test_<uuid>` + `search_path`) o `TRUNCATE ... CASCADE` en `beforeEach`; el proyecto de integración sigue en serie.
- **Política de skip:** en CI no se salta. Un helper `requireDbUrl()` lanza si falta `WIRES_DB_URL`; `describe.skipIf` solo se permite en local y el guard de §6 falla si ve un skip en CI.
- **Alcance honesto:** con los stores en memoria actuales, la primera versión prueba migraciones/constraints con SQL crudo. Cuando existan `PostgresDocumentStore`, `PostgresApprovalStore` y `PostgresAuditSink`, la misma suite de contrato corre contra memoria y Postgres.

### 3 · Contrato MCP

Probar `server.ts`, no solo `tools.ts`, con el cliente oficial y el transporte en memoria del SDK (confirmé que `@modelcontextprotocol/sdk` 1.32.2 trae `inMemory`):

- **Snapshot de `tools/list`:** los 10 nombres, sus `inputSchema` y descripciones. Un cambio del snapshot es una actualización intencional del contrato.
- **Contrato negativo:** enumerar las herramientas y fallar si aparece cualquier nombre con capacidad de aprobar, enviar a Hacienda o lanzar PAD (`approve|send|submit|launch|execute|pad`). Es el test que más valor da.
- **`callTool`:** camino feliz (`invoice.list_pending`, `approval.status`), herramienta desconocida, argumento faltante (`ERR_MCP_ARG_REQUIRED`) y error estructurado **sin stack ni PII**.
- **Campos extra:** fijar el comportamiento actual (se ignoran) y, si se decide rechazarlos, validar `args` contra `inputSchema` en el servidor y probarlo. `proposal.create` no debe poder fijar `id`, `contentHash` ni estado de aprobación.
- **Dato no confiable:** para cada herramienta que devuelve datos externos, `untrustedExternalData === true` y sin XML crudo ni campos de correo.
- **Stdio smoke:** un único test que arranque `main.ts`, haga handshake y lo cierre.

### 4 · Seguridad como proyecto propio

- Mover o etiquetar como `*.sec.test.ts` los casos que hoy están mezclados: XXE y límites del parser, inyección de prompt con modelo stub, compuerta (bypass, hash manipulado, edición invalida), allowlist del agente, capacidades del MCP, redacción de PII y loopback de la consola.
- Agregar los que faltan: `assertLoopback` rechaza una dirección no loopback y límite de body de `readJsonBody`; tabla de casos de `redact` (URL de Postgres, token, cédula numérica y alfanumérica, clave de 50 dígitos, correo); el agente con un modelo que *intenta* aprobar/enviar y no puede; expansión de entidades acotada (billion laughs) y aserción de que el parser no lee un archivo local (spy sobre `fs.readFileSync` durante el parseo).
- El proyecto `security` debe correr solo, en verde, y no puede quedar vacío (H1).

### 5 · E2E marcado como no-CI

- Un solo e2e hermético y fino en `e2e/` (`*.e2e.test.ts`): fixture XML → ingesta → propuesta → aprobación → Hacienda falsa en loopback → archivo de entrada PAD → resultado OK → fila simulada → verificación de la cadena de auditoría. Con puertos efímeros y sin tocar servicios reales.
- **No** se ejecuta en `pnpm test` ni en PRs. Se corre a mano con `pnpm test:e2e`; opcionalmente un job `workflow_dispatch` que nunca es check requerido. El resultado se reporta como `PASS | FAIL | BLOCKED` con evidencia, nunca reescribiendo `BLOCKED` como `PASS`.
- Lo real (sandbox de Hacienda, UiPath, Power Automate Desktop, libro de compras) queda en un checklist manual de aceptación, fuera de vitest. El e2e del repo termina en el contrato de archivos del puente.

### 6 · Cómo evitar que un test pase sin correr

1. `passWithNoTests: false` en todos los proyectos.
2. **Canario por proyecto:** un test trivial que debe ejecutarse en cada uno; si el proyecto no corre, falla.
3. **Reporte JSON + guard:** `vitest run --reporter=json --outputFile=...` y un script Node que falle si hay `pending`, `skipped` o `todo` > 0 en CI, y si el total baja del piso (arranca en 128).
4. **Inventario de archivos:** un script compara `git ls-files '*.test.ts'` contra los archivos que aparecen en el reporte; si un test versionado no corrió en ningún proyecto (y no está en una lista de ignorados explícita), falla. Esto detecta H1 completo, no solo el conteo.
5. Scripts por **proyecto**, nunca por ruta de archivo (`test:security` deja de apuntar a un path).
6. Integración sin `skipIf` en CI: env obligatorio o error.
7. En GitHub Actions, sin pipes que tapen el exit code (`set -o pipefail` o nada de `| tee`) y sin `continue-on-error` en steps de test.
8. `expect.hasAssertions()` o `expect.assertions(n)` en tests async críticos, para que un test sin asserts no pase.
9. Snapshots solo para contratos intencionales (superficie MCP), nunca para lógica fiscal.
10. Opcional: mutation testing (Stryker) sobre la compuerta y el hash; un mutante sobreviviente en la lógica de aprobación es un test que falta.

### 7 · Qué tests faltan hoy, por paquete

| Paquete / app | Hoy (medido) | Falta |
| --- | --- | --- |
| `packages/core` | 41: money, hash, cr-id, audit-chain | `redact`, `untrusted`, schemas públicos (proposal, approval, audit, invoice, primitives) |
| `packages/approval-gate` | 9: compuerta contra store en memoria | Store Postgres, migración/constraints, concurrencia, paridad de contrato memoria↔Postgres |
| `packages/wires-core` | 55: deadline, ingest, rules, safe-parse, seguridad | Stores Postgres (documento/auditoría), reloj fijo en el runtime offline, R4 contra el índice único real, expansión de entidades |
| `apps/wires-mcp` | 5: handlers + definiciones | Contrato de `server.ts` (lista, snapshot, error, stdio) |
| `apps/wires-agent` | 4: bucle con modelo mock | Intento de herramienta prohibida, contrato del toolbox, allowlist negativa |
| `apps/wires-console` | 5: capa `api.ts` | Servidor HTTP: loopback, 404, body inválido; `http-utils` |
| `apps/wires-pad-bridge` | 9: armado de URL y plataforma | `launchPad` con `dryRun`, `readPadResult` (JSON válido/inválido) |
| `rpa/uipath`, `rpa/power-automate` | 0 | Test Cases de Studio y checklist manual; no van en vitest |
| `e2e/` | 0 | E2E hermético no-CI |

### 8 · Orden sugerido

| Paso | Se hace | Desbloquea |
| --- | --- | --- |
| 0 | Proyectos + `passWithNoTests: false` + canario + guard JSON + inventario; reloj fijo en los tests que usan el runtime offline | Confianza en la propia suite |
| 1 | Proyecto `security` con sus casos y los que faltan | Señal de seguridad |
| 2 | Job de integración + `docker-compose` + `db:migrate` + asserts de esquema/constraints | Cualquier afirmación de persistencia |
| 3 | Contrato MCP con snapshot y negativo | Trabajo del agente |
| 4 | Stores Postgres y paridad de contrato | Integración de la aplicación |
| 5 | E2E hermético no-CI + checklist manual | Demo y métricas con evidencia |

## Qué no verifiqué

- No corrí `pnpm`: no está instalado. Ejecuté Vitest (3.2.7) y tsx desde `node_modules/.bin` en Windows con Node 24.22.3, no con Node 22 en Linux como el CI. La suite pasó completa (128/128), pero no es la misma matriz que el CI.
- No levanté Docker ni Postgres y no apliqué las migraciones: los hallazgos de esquema (FK ausente, orden de migraciones, RLS inexistente) vienen de leer el SQL, no de una base real.
- No modifiqué el reloj del sistema. La bomba de calendario (H6) la demostré inyectando `now` en `createOfflineRuntime` (`2027-01-15` → `EXCEPCION`/`REJECT`), no corriendo la suite bajo una fecha futura.
- No corrí el workflow de CI en GitHub: el repo no tiene commits todavía (`main` sin HEAD), así que no hay evidencia de que el CI pase.
- No probé el handshake MCP stdio con un cliente real; solo confirmé que el SDK instalado trae el transporte en memoria (`inMemory.js`).
- No medí cobertura (no hay provider instalado) ni tiempos en Linux.
- No validé el sandbox de Hacienda, el tenant de UiPath ni Power Automate: son externos a este checkout.
