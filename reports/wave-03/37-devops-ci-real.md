# 37 · DevOps / CI real: qué corre hoy y qué falló en el primer run

Fecha: 14 dic 2026 · Repo: `wires` · Solo lectura (no edité código, no instalé nada, no toqué git).

Este informe reemplaza en lo fáctico a la revisión estática `wave-01/44-ci-workflow.md`, que se
escribió cuando el repo no tenía commits. Hoy el repo tiene un commit publicado
(`b36bf9b`, `main` = `origin/main`) y el workflow **ya corrió una vez en GitHub Actions**.
Eso permite responder con evidencia real, no con lectura de YAML.

## Contexto

- Único workflow: `.github/workflows/ci.yml` (129 líneas), disparado por `push` a `main` y por
  `pull_request`, con `permissions: contents: read` (`ci.yml:13-20`).
- Cuatro jobs: `verify` (typecheck + test), `audit` (`pnpm audit --audit-level=high`),
  `secret-scan` (gitleaks) y `windows-pad` (install + typecheck en Windows).
- Run #1 verificado por la API pública de GitHub:
  https://github.com/Abraham2106/wires/actions/runs/49221675092
- Réplica local de solo lectura con el `node_modules` ya presente (Node 24.22.3, vitest 3.2.7,
  TypeScript 5.9.3): `CI=true vitest run --no-cache` → **16 archivos, 147 tests, todos verdes**
  (25,5 s); `tsc --noEmit` en los 8 `tsconfig.json` de `packages/*` y `apps/*` → **8/8 OK**.
  Es el árbol de trabajo actual, que está sucio (10 archivos modificados y 1 nuevo sin commitear).

## Hallazgos

### 1. Qué corre hoy, job por job

| Job | Runner | Resultado real en run #1 | Qué hace de verdad |
| --- | --- | --- | --- |
| `verify` | ubuntu-latest | ✅ success (27 s) | `pnpm install --frozen-lockfile` + `pnpm typecheck` + `pnpm test` (`ci.yml:24-53`) |
| `audit` | ubuntu-latest | ❌ **failure** (7 s) | install + `pnpm audit --audit-level=high` → exit 1 (`ci.yml:56-82`) |
| `secret-scan` | ubuntu-latest | ❌ **failure** (5 s) | checkout `fetch-depth: 0` + `gitleaks-action@v2` → “Leaks detected” (`ci.yml:85-102`) |
| `windows-pad` | windows-latest | ✅ success (56 s) | install + `pnpm typecheck` en Windows; **no corre tests** (`ci.yml:106-129`) |

El run completo terminó `failure` (run_number 1, push a `main`, sha `b36bf9b`,
creado 2026-12-14T05:44:23Z). Los cuatro jobs arrancaron en paralelo.

### 2. El primer run real: qué falló y qué no

- **Pasó lo importante:** el install con lockfile congelado funcionó en los cuatro jobs
  (el `pnpm-lock.yaml` está versionado y fresco respecto de los `package.json` de `HEAD`),
  el typecheck pasó en Linux y en Windows, y la suite de tests pasó en Linux.
- **Falló `audit`.** Es un job honesto: detectó algo y salió con código 1.
- **Falló `secret-scan`.** La anotación del check run dice literalmente
  “🛑 Leaks detected, see job summary for details”. También es honesto; el detalle no es público.
- No falló nada más: `verify` y `windows-pad` quedaron verdes en el primer intento.

### 3. Por qué falló `audit` (reconstrucción, no log de CI)

No tengo acceso a los logs autenticados de Actions, así que no vi la tabla de `pnpm audit`.
Reconstruí el estado con la API de OSV consultando los 136 paquetes del lockfile:

- `tinypool@1.1.1` (dependencia de `vitest@3.2.7`, `pnpm-lock.yaml:923,1815,1897`) tiene
  **dos avisos CRITICAL**: `GHSA-5gmw-xhrv-c9v3` (CVE-2026-104848) y
  `GHSA-85c8-ppgw-ccpr` (CVE-2026-104849), ambos “prototype pollution → RCE”, corregidos en
  tinypool 2.1.2.
- `vitest@3.2.7` además tiene un aviso MODERATE (`GHSA-82fw-gwwq-j7x9`, path traversal),
  que `--audit-level=high` no haría fallar.

Con dos advisories CRITICAL en el árbol, el exit 1 de `pnpm audit --audit-level=high` es la
explicación más probable. No es una certeza: un error de red del registry también daría 1.

### 4. Por qué falló `secret-scan`

- `gitleaks-action@v2` escaneó el único commit del repo y encontró algo; la anotación solo
  dice “Leaks detected” y el job summary con el archivo y la regla requiere estar logueado.
- Para descartar lo obvio busqué en `HEAD` (sin `pnpm-lock.yaml`): bloques PEM, `AKIA…`,
  `ghp_…`, `glpat-…`, `sk-…`, JWT (`eyJ…`), `AIza…`, `xox…`, `Bearer <token>` largos y
  `postgres://usuario:clave@…`. **No hay ningún match.**
- Conclusión honesta: o es un falso positivo de una regla genérica (el lockfile tiene
  hashes base64, el CSV de etiquetas tiene sha256, hay textos en español con “token”),
  o es un secreto de un formato no cubierto por mi búsqueda. **No puedo decidir cuál sin el log.**

### 5. Qué falta hoy (Postgres, migraciones, coverage, lint)

- **Postgres:** ningún job tiene `services:`. No hay cliente `pg`/`postgres` en ningún
  `package.json`, ni `docker-compose.yml`, ni un test que use base de datos (no hay
  `skipIf`, `describe.skip`, `it.skip` ni `.only` en ningún `.ts`).
- **Migraciones:** existen `packages/wires-core/migrations/001_init.sql` y
  `packages/fiscal-outbox/migrations/001_outbox.sql`, y **nunca se aplican en CI**. El único
  store de la compuerta es `InMemoryApprovalStore` (`packages/approval-gate/src/store.ts:23`);
  el real “es Postgres” según el comentario del mismo archivo (`store.ts:4-6`), pero no existe.
- **Coverage:** no hay `@vitest/coverage-v8`, ni config de cobertura, ni umbral.
- **Lint/formato:** no hay eslint, biome ni prettier (ni script `lint` en ningún `package.json`).
- Otros faltantes: build de paquetes, e2e/demo en CI, `timeout-minutes`, `concurrency`,
  `workflow_dispatch` y validación de los artefactos RPA.

### 6. ¿Los jobs son honestos o pueden dar verde sin probar nada?

- **Ningún job miente sobre lo que hace hoy.** No hay un solo `continue-on-error: true`
  (solo un `false` explícito, que es no-op), y dos de los cuatro jobs fallaron de verdad en el
  primer run.
- **`verify` puede dar verde sin probar nada:** `passWithNoTests: true` (`vitest.config.ts:5`)
  hace que `vitest run` salga 0 si el glob no encuentra tests. Hoy hay 16 archivos y corren,
  pero si se renombran, se mueven de carpeta o se borran, CI queda verde.
- **`pnpm typecheck` usa `--if-present`** (`package.json:17`): si un paquete pierde su script
  `typecheck`, se salta en silencio. Hoy los 8 workspaces tienen el script.
- **`windows-pad` no prueba el código Windows-específico:** solo lo tipa. Los tests de
  `apps/wires-pad-bridge` corren en Linux dentro de `verify`.
- **Nada prueba la persistencia:** migraciones, constraints, RLS e índice único no se ejecutan
  en ningún lado; los tests que hoy pasan usan memoria.
- Las anotaciones del run muestran además warnings de deprecación: `actions/checkout@v4`,
  `actions/setup-node@v4`, `pnpm/action-setup@v4` y `gitleaks-action@v2` apuntan a Node 20 y
  GitHub los fuerza a correr en Node 24 (no son fallos, todavía).

## Riesgos

| # | Riesgo | Severidad | Evidencia |
| --- | --- | --- | --- |
| R1 | `main` queda rojo de forma permanente por `audit`/`secret-scan` y se normaliza ignorar el rojo | Alta | Run #1 `failure`; dos de cuatro jobs en rojo |
| R2 | Si gitleaks marcó un secreto real, está en la historia publicada del repo | Alta | “Leaks detected” en `b36bf9b`; repo público |
| R3 | La suite puede desaparecer y `verify` sigue verde | Alta | `passWithNoTests: true` (`vitest.config.ts:5`) |
| R4 | Regresiones de Postgres, migraciones y constraints invisibles | Alta | Sin `services:`, sin cliente `pg`, solo `InMemoryApprovalStore` |
| R5 | Advisories CRITICAL de `tinypool` en el árbol de desarrollo | Media-Alta | OSV sobre `pnpm-lock.yaml` (2 × CRITICAL, RCE) |
| R6 | Sin lint: errores estáticos que `tsc` no ve | Media | No hay config ni script `lint` |
| R7 | Sin coverage: código sin tests no se nota | Media | Sin config de cobertura ni umbral |
| R8 | Regresión solo-Windows no detectada | Media | `windows-pad` solo corre typecheck |
| R9 | Supply chain y minutos: actions por tag mayor, sin `timeout-minutes` ni `concurrency` | Baja | `ci.yml:29,38,41,95`; sin esas claves |
| R10 | Ruido de deprecación y pasos redundantes (`corepack enable`, install en `audit`) | Baja | Anotaciones Node 20; `ci.yml:32-33,75-76` |

## Propuestas

1. **Poner `main` en verde primero.**
   - `audit`: subir `vitest` a una versión con tinypool ≥ 2.1.2 (la MODERATE se corrige en
     vitest 4.1.11; al día de hoy npm publica 5.1.2). Alternativa mínima: un `pnpm.overrides`
     de `tinypool` **solo si** vitest 3 sigue pasando su suite. No recomiendo `pnpm audit
     --prod`: el riesgo de ejecutar tests con un RCE en dev es real en un runner.
   - `secret-scan`: abrir el job summary logueado; si es falso positivo, agregar
     `.gitleaks.toml` con allowlist puntual; si es real, rotar el secreto y purgar la historia.
2. **Cerrar el falso verde de la suite:** `passWithNoTests: false` en `vitest.config.ts`, y
   opcionalmente un umbral de número de tests (hoy 147 en el árbol de trabajo) contra el JSON
   de vitest.
3. **Quitar `--if-present`** de `pnpm typecheck` o agregar un step que verifique que cada
   workspace tenga script `typecheck`.
4. **Job `db` con Postgres 16** (aunque no haya tests de base todavía): aplicar las dos
   migraciones en una base limpia, verificar columnas/FK/índices, y correr los tests con
   `DATABASE_URL` cuando exista el store real. Para RLS, usar un rol `NOSUPERUSER NOBYPASSRLS`
   (el usuario del service es superusuario).
5. **Lint y cobertura:** eslint o biome con script `lint` en `verify`, y `@vitest/coverage-v8`
   con un umbral modesto que impida bajar.
6. **Windows:** correr también `pnpm test` en `windows-pad` (los tests actuales son
   cross-platform) y dejar documentado que el lanzamiento real de `ms-powerautomate:` no se
   prueba en CI.
7. **Endurecer el workflow:** `timeout-minutes` por job, `concurrency` con
   `cancel-in-progress`, actions pinneadas por SHA, actualizar los cuatro actions a majors que
   corran en Node 24, quitar `corepack enable` (redundante con `pnpm/action-setup`) y el
   install del job de `audit`. Agregar `workflow_dispatch`.
8. **Branch protection** exigiendo `verify`, `audit`, `secret-scan` (y `db` cuando exista)
   recién cuando los cuatro estén verdes.

## Qué no verifiqué

- **Los logs autenticados de los jobs** (no tengo credenciales): no vi qué advisory reportó
  `pnpm audit` ni qué archivo/regla marcó gitleaks. La causa de `audit` es reconstrucción con
  OSV; la de `secret-scan` queda sin identificar.
- No corrí `pnpm install --frozen-lockfile` (pnpm no está en PATH y no instalé nada). La
  frescura del lockfile la prueba indirectamente el install verde de los cuatro jobs del run #1.
- No corrí la suite en Node 22 ni en Linux: la réplica fue Node 24.22.3 en Windows. El step
  `Test` de CI tardó 5 s (contra 25,5 s local); sin logs no puedo confirmar cuántos tests
  ejecutó realmente.
- No corrí `gitleaks` ni `pnpm audit` (no están instalados localmente).
- No levanté Postgres ni apliqué las migraciones; no verifiqué que `001_init.sql` y
  `001_outbox.sql` sean aplicables.
- No pude leer branch protection (`GET /branches/main/protection` responde 401 sin auth) ni
  settings del repo, secrets o licencias.
- No revisé si el job de gitleaks escanea todo el historial en cada evento (con un solo commit
  da igual hoy) ni el comportamiento del cache de pnpm entre Linux y Windows.
