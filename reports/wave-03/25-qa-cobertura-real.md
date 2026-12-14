# 25 · Cobertura real por paquete

> Ola 03 · QA de solo lectura. Este archivo es el único entregable: no se modificó código, configuración, fixtures ni git.
> Snapshot: árbol de trabajo del 14 dic 2026, ~00:15 (hora local). El working tree tenía cambios concurrentes de otras tareas mientras se redactaba esto.

## Contexto

`wires` es el bot agéntico de facturas electrónicas de Costa Rica. La suite vive en un único `vitest.config.ts` que solo incluye `packages/**/tests/**/*.test.ts` y `apps/**/tests/**/*.test.ts`, corre en un worker (`fileParallelism: false`) y todavía tiene `passWithNoTests: true`.

No hay medición de cobertura: `vitest.config.ts` no tiene bloque `coverage`, `package.json` no declara `@vitest/coverage-v8` ni script de cobertura, y el CI (`.github/workflows/ci.yml`) solo corre typecheck y `pnpm test`. Por eso este informe no reporta porcentajes de líneas o ramas: reporta **qué módulos y ramas tienen un test capaz de hacerlos fallar**, leído del código, y cuáles no.

Snapshot de la suite al momento del análisis: **17 archivos de test, 154 pruebas, todas verdes**, sin `.skip`, `.only` ni `.todo`. Corrí el binario de vitest ya instalado (`node_modules\.bin\vitest.cmd run`) con Node local v24.22.3; el CI fija Node 22 y no lo reproduje.

## Metodología

1. Inventario de los 55 archivos de `src` en `packages/*` y `apps/*`, y de los 17 archivos `*.test.ts` (más `rpa/*`, que no tiene tests).
2. Mapeo test → módulo por imports y por fixtures usados (`evals/wires/synthetic/*.xml`).
3. Lectura de cada módulo con lógica y de cada test para enumerar ramas, errores y casos documentados que ningún test actual puede disparar.
4. "Test faltante" = rama, error o contrato verificable que hoy no tiene un caso que pueda fallar. No es lo mismo que "línea no ejecutada": una línea puede ejecutarse sin que nadie afirme su resultado.
5. No se corrí coverage (no está configurado), no se instaló nada y no se hizo mutation testing.

## Hallazgos

**H1 · No existe ningún gate de cobertura.** Sin provider, sin umbral, sin paso de CI. La única señal de calidad es la suite verde; un paquete sin tests sigue pasando por `passWithNoTests: true` (`vitest.config.ts:5`).

**H2 · La suite está sana pero desbalanceada.** 154 tests verdes: `wires-core` aporta 57, `core` 41, `pad-bridge` 17, `approval-gate` 12, `console` 10, `outbox` 8, `mcp` 5, `agent` 4. Los dos paquetes con consecuencias fiscales directas (`fiscal-outbox` 8, `approval-gate` 12) tienen menos pruebas que un helper de fechas.

**H3 · Dos fixtures de evaluación no los consume ningún test.** `synthetic-invalid-signature.xml` y `synthetic-duplicate-clave.xml` no aparecen en ningún `*.test.ts` (búsqueda sobre el repo). Consecuencia concreta: la rama de firma alterada de `offline-runtime.ts:106-108` y la rama R4 de `ingest.ts:154-155` nunca se ejecutan, aunque el manifest documenta exactamente esos casos (`manifest.json:14,28`).

**H4 · Hay un test que no puede fallar.** `rules.test.ts:29-32`, llamado "R1 falla si el XML no es 4.4", evalúa el fixture baseline y espera `ok === true`. No prueba ningún fallo de R1; si R1 aceptara cualquier cosa, seguiría verde.

**H5 · La frontera de seguridad del parser y del modelo está parcialmente probada.** XXE, instrucciones inyectadas y allowlist de `invoice.get` tienen tests reales. No los tienen: `isUntrustedExternalData` (nunca se llama en el repo), las ramas de `redact.ts` para URL de Postgres y `pin/password/secret/token/api-key`, y la mayoría de las ramas de clasificación de `safe-parse.ts`.

**H6 · La consola HTTP se cubrió a medias durante esta sesión.** `apps/wires-console/tests/server.test.ts` (untracked, creado mientras corría el análisis) ya prueba `GET /`, `POST /ingest` (200/400/415) y rechazo de `Host` no loopback. Siguen sin prueba: rechazo por `Origin`, `sec-fetch-site` cross-site, cuerpo > 1 MB, JSON inválido, `/api/audit`, decisiones por HTTP, 404, 503 de sistema y el fallback de `index.html`.

**H7 · Persistencia: solo se prueba memoria.** No hay implementación Postgres de `ApprovalStore` ni de `OutboxStore`; ninguna prueba aplica las migraciones `packages/wires-core/migrations/001_init.sql` ni `packages/fiscal-outbox/migrations/001_outbox.sql`. Las garantías que valen en producción (índices únicos, CHECK, FK, transacciones) no se ejercitan.

**H8 · La superficie MCP está probada a la mitad.** `tools.test.ts` cubre 5 de 10 handlers. Sin test: `hacienda.consult_status`, `hacienda.lookup_taxpayer`, `cabys.lookup`, `deadline.check`, `ledger.suggest_account`, el aislamiento por tenant (`ERR_TENANT_MISMATCH`) y la protección contra pisar una aprobación vigente (`ERR_MCP_APPROVAL_ACTIVE`). `server.ts` (transporte, herramienta desconocida, `isError`) no tiene test.

**H9 · Código exportado sin test y sin consumidor.** `money.toFiscalMinor`, `proposal-builder.formatMoney`, `untrusted.isUntrustedExternalData`, `schemas/primitives.CedulaSchema`, `ApprovalStore.listApprovals`, `InMemoryOutboxStore.get` y `DocumentStorePort.updateEstado` no se usan en ningún lado del repo. O falta el test, o falta el uso: hoy es código muerto que puede podrirse sin que nadie lo note.

**H10 · RPA no tiene cobertura automatizada.** `rpa/uipath/CuadraIngesta` solo contiene `project.json` y `README.md` (no hay `Main.xaml` exportado) y `rpa/power-automate` solo un README. No hay Test Cases de Studio ni checklist ejecutable, así que el contrato de ingesta/salida del robot no está verificado en absoluto.

## Cobertura observada por paquete

| Paquete | Archivos `src` | Archivos de test | Tests | Módulos con lógica alcanzados | Riesgo residual |
| --- | ---: | ---: | ---: | --- | --- |
| `packages/core` | 13 | 4 | 41 | `audit-chain`, `cr-id`, `hash`, `money`, `redact` (parcial); schemas por vía indirecta | Alto en PII y contratos |
| `packages/approval-gate` | 3 | 1 | 12 | `gate`, `store` | Alto: bypass en bordes |
| `packages/fiscal-outbox` | 4 | 1 | 8 | `outbox`, `memory-store` | Alto: semántica fiscal |
| `packages/wires-core` | 18 | 5 | 57 | todos los módulos con lógica (varios solo por vía indirecta) | Alto: R4, R5, parser |
| `apps/wires-agent` | 6 | 1 | 4 | `agent`, `model`, `policy`, `runtime-toolbox` | Medio: falta REJECT |
| `apps/wires-console` | 6 | 2 | 10 | `api`, `server`, `http-utils` (parcial), `seed` | Alto: CSRF/rebinding |
| `apps/wires-mcp` | 3 | 1 | 5 | `tools` (parcial) | Alto: cross-tenant |
| `apps/wires-pad-bridge` | 2 | 2 | 17 | `url`, `launch` | Medio: ejecución real |
| `rpa/*` | 0 | 0 | 0 | ninguno | Alto: sin verificación |

## Riesgos: paquete → riesgo → test faltante

Ordenados por daño esperado. La evidencia en `archivo:línea` es del snapshot indicado.

| Paquete | Riesgo | Test faltante (evidencia) |
| --- | --- | --- |
| `approval-gate` | Bypass por contenido inválido o manipulado | `check()` con propuesta inexistente (`gate.ts:192-193`) y con contenido almacenado que hace fallar Zod → debe devolver `HASH_MISMATCH`, no explotar (`gate.ts:217-226`). Hoy se cubren hash manipulado y versión superada, no este catch. |
| `approval-gate` | Aprobación vieja revivida | Dos `decide` seguidos: solo la última debe valer (`gate.ts:170` invalida antes de guardar). `listApprovals` (`store.ts:53`) nunca se usa en tests. |
| `approval-gate` | Actores y límites sin probar | Actor con caracteres invisibles (`gate.ts:158`), actor > 256 (`:160`), justificación > 2000 (`:166`). Solo se prueba actor vacío y justificación `"x"`. |
| `approval-gate` | Edición no atómica | El contrato "el patch se valida ANTES de invalidar nada" (`gate.ts:88-91`, `:104-144`) no tiene un test con patch inválido que compruebe que la aprobación vigente sigue válida. |
| `fiscal-outbox` | Respuesta `rechazado` mal registrada | Rama `result.kind === "rechazado"` (`outbox.ts:166-177`): solo se probó `aceptado`. |
| `fiscal-outbox` | Reintentos y backoff | Error retryable → `retry_scheduled` con espera exponencial (`outbox.ts:180-208`), agotar `maxIntentos` → `INCIERTO` (`:190`), 429 con `retryAfterMs` mayor al mínimo (`:183`), y el backoff por `proximoIntentoAt` (`:123-125`). |
| `fiscal-outbox` | Persistencia fiscal real | `001_outbox.sql` sin test que la aplique; solo `InMemoryOutboxStore`, y su `get()` nunca se usa (`memory-store.ts:13-14`). |
| `wires-core` | Duplicado no detectado en ingesta | La rama `r4 !== undefined && !r4.ok` (`ingest.ts:154-155`) es inalcanzable con los tests actuales; `synthetic-duplicate-clave.xml` existe y no lo usa nadie. |
| `wires-core` | R5 acepta casos raros | Línea con descuento (`r5-totals.ts:65`), tarifa 0 (`:76`) y catch de monto inválido (`:94-100`) sin test. |
| `wires-core` | R1 sin negativo real | `rules.test.ts:29-32` no prueba el fallo (ver H4). |
| `wires-core` | Parser mal clasificado | Clave ausente/ inválida (`safe-parse.ts:156-161`, `:197-200`), raíz que no es factura (`:189-194`), tipos TE/NC/ND/FEC/FEE (`:91-113`), fecha sin offset (`:115-122`), fallo de Zod por `lineas` vacías (`:265-271`). |
| `wires-core` | Ramas muertas del runtime de demo | Firma alterada (`offline-runtime.ts:106-108`, solo la dispara el fixture no usado), emisor inactivo con cédula que empieza en 9 (`:119-121`), early-return `DUPLICADO`/`ARCHIVADO` (`:169-176`). |
| `wires-core` | Propuesta incorrecta | `REJECT` (`proposal-builder.ts:123-151`) nunca se produce en tests; `formatMoney` (`:95-101`) nunca se llama. |
| `wires-core` | Plazos | `addBusinessDays` con días negativos y con días no enteros (`deadline.ts:74-83`) sin test. |
| `core` | Fuga de PII en auditoría | `redact.ts:13` (credenciales en URL de Postgres) y `:16-19` (`pin/password/secret/token/api-key`) sin test; `security.test.ts:65-75` solo cubre bearer, correo, cédulas y clave. |
| `core` | Error de monto fiscal | `toFiscalMinor` y su rechazo de USD (`money.ts:50-59`). |
| `core` | Frontera de inyección de prompt | `untrusted.ts:15-23`: el guard nunca se invoca; el wrapper solo se ejercita de forma indirecta en MCP, sin afirmar su forma. |
| `core` | Contratos Zod débiles | Sin tests directos de `.strict()` ni de casos inválidos en `schemas/*`; `AuditEventSchema` nunca se parsea; `CedulaSchema` (`primitives.ts:17`) no se usa. |
| `wires-mcp` | Cross-tenant | `ERR_TENANT_MISMATCH` (`tools.ts:104-111`) sin test. |
| `wires-mcp` | Herramientas y errores sin test | 5 handlers (`tools.ts:149-197`), `ERR_DOCUMENT_WITHOUT_DEADLINE` (`:169-170`), `ERR_DOCUMENT_WITHOUT_INVOICE` (`:184-185`), `ERR_MCP_APPROVAL_ACTIVE` (`:204-208`). |
| `wires-mcp` | Transporte | `server.ts`: herramienta desconocida, `isError`, handshake stdio. |
| `wires-console` | CSRF / DNS rebinding | `Origin` no loopback (`http-utils.ts:78-88`), `sec-fetch-site` cross-site (`:105-112`), cuerpo > 1 MB (`:35-37`), JSON inválido (`:41-45`). `server.test.ts` solo cubre `Host` y content-type. |
| `wires-console` | Rutas y errores HTTP | `/api/audit`, decision/edit por HTTP, 404, 503 de sistema, fallback de `index.html` (`server.ts:72-96`, `:36-39`); `mapGateError` 400/409/500 y `ZodError` (`api.ts:140-218`); `documentToDto` sin propuesta o sin deadline (`:34-60`). |
| `wires-agent` | Agente elige mal | `REJECT` (`agent.ts:69`) y documento no accionable (`:32-40`) sin test; `suggestion === null` → `6-1-99` (`:74`). |
| `wires-pad-bridge` | Doble escritura / resultado viejo | La ejecución real de `cmd /c start` (`launch.ts:44`) no se prueba (correcto en CI, pero no hay checklist ejecutable); `readPadResult` con JSON no-objeto (`:61-63`); `assertPadResultMatches` con `contentHash` nulo (`:120-127`). |
| `rpa/uipath`, `rpa/power-automate` | Cero verificación del robot | No hay `Main.xaml` ni flujo PAD exportado; faltan Test Cases de Studio y checklist manual del contrato de archivos. |

## Propuestas

**P0 · Gate antes que cobertura (hoy):**
- Poner `passWithNoTests: false` y un script único `verify` (typecheck + test + seguridad).
- Consumir los fixtures huérfanos: `synthetic-invalid-signature.xml` en R2/offline-runtime y `synthetic-duplicate-clave.xml` en ingest (misma clave, mismo tenant, segunda ingesta).
- Corregir el test R1 para que evalúe un contexto con namespace 4.3/clave corta, o renombrarlo.

**P1 · Unitarias de rama crítica (una por fila de la tabla):**
- `approval-gate`: propuesta inexistente, doble `decide`, patch inválido no invalida, límites de actor/justificación, caracteres invisibles, contenido inválido → `HASH_MISMATCH`.
- `fiscal-outbox`: `rechazado`, error retryable con backoff, agotar intentos, 429 mayor al mínimo, backoff programado.
- `core`: tabla de `redact`, `toFiscalMinor`, guard de `untrusted`, casos estrictos de cada schema.
- `wires-core`: R5 con descuento/tarifa 0/monto inválido, parser (clave, raíz, tipos, fecha), `REJECT` del builder, días negativos.

**P2 · Integración real con Postgres:** aplicar las dos migraciones desde cero dos veces, verificar constraints (única clave por tenant, única aprobación válida, cadena de auditoría) y correr la misma suite de contrato contra stores de memoria y Postgres. Editar+invalidar+aprobar debe probarse como transacción.

**P3 · Contratos de app:** snapshot de `tools/list`; los 10 handlers MCP con caso feliz y errores (incluido tenant mismatch); server con cliente SDK en memoria. En la consola: `Origin`, `sec-fetch-site`, 413, JSON inválido, rutas y 503.

**P4 · Medición honesta:** agregar coverage v8 informativo sin umbral global; ratchet solo en paquetes críticos; mutation testing sobre `approval-gate`, `hash` y `fiscal-outbox`; Test Cases de UiPath y checklist PAD versionado.

## Qué no verifiqué

- No corrí coverage: no está configurado y no hay provider instalado. No existen porcentajes de líneas/ramas en este informe.
- No corrí `pnpm` (no está en PATH): usé el vitest ya instalado con Node v24.22.3; no reproduje el entorno del CI (Node 22, Linux).
- No levanté Postgres ni apliqué migraciones; ninguna prueba actual las toca.
- No ejecuté flujos RPA (UiPath/Power Automate) ni servicios reales (Hacienda, Gmail, PAD).
- No hice mutation testing ni auditoría de dependencias.
- No revisé `evals/wires/labels.csv` ni corrí el set de evaluación (tema de otros informes de la ola).
- No revisé la UI de la consola (`index.html`) ni accesibilidad.
- El working tree cambió durante la sesión (aparecieron `server.test.ts` y se modificaron `http-utils.ts`, `server.ts`, `launch.ts` y sus tests por tareas concurrentes). Los hallazgos valen para el snapshot de ~00:15; no los revalidé después de cada cambio.
