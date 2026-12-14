# 44 · Revisión del CI (`.github/workflows/ci.yml`)

## Contexto

- Repo: `wires` (bot agéntico de facturas electrónicas de Costa Rica). Este informe mira
  solo la puerta automatizada; el spec `bot-rpa` describe el producto, no el CI.
- Archivo revisado: `.github/workflows/ci.yml` (129 líneas), el único workflow en
  `.github/`.
- **Estado del repo al escribir:** no tiene commits (`git log` → `fatal: your current
  branch 'main' does not have any commits yet`), así que todo está sin trackear
  (`git status` → `??`), incluidos `ci.yml` y `pnpm-lock.yaml`. El workflow todavía no
  está en la historia y **nunca se ejecutó en Actions**. Este informe es lectura
  estática más una réplica local de los comandos de test y typecheck.
- Réplica local de solo lectura, sin instalar nada (usé el `node_modules` ya presente):
  - `vitest run --no-cache` con `CI=true` → **14 archivos de test, 128 tests, todos
    verdes** (Node 24.22.3, vitest 3.2.7, TZ resuelta como UTC).
  - `tsc --noEmit -p tsconfig.json` en los 7 proyectos de `packages/*` y `apps/*` →
    **7/7 sin errores** (TypeScript 5.9.3).
  - No corrí `pnpm` (no está en PATH), ni `pnpm install --frozen-lockfile`, ni audit,
    ni gitleaks, ni Postgres, ni el job de Windows. Detalle en "Qué no verifiqué".

## Hallazgos

### Qué corre hoy

| Job | Runner | Pasos | Valor real |
| --- | --- | --- | --- |
| `verify` | ubuntu-latest | checkout, corepack, pnpm, Node 22 + cache, install frozen, `pnpm typecheck`, `pnpm test` | Gate principal: tipos + 128 tests |
| `audit` | ubuntu-latest | ídem install, `pnpm audit --audit-level=high` | Falla si queda un advisory high/critical |
| `secret-scan` | ubuntu-latest | checkout con `fetch-depth: 0`, `gitleaks-action@v2` | Falla si gitleaks encuentra un secreto en el rango escaneado |
| `windows-pad` | windows-latest | checkout, pnpm, Node 22 + cache, install frozen, `pnpm typecheck` | Solo instala y tipa en Windows; **no corre tests** |

De la lista pedida (install frozen, typecheck, test, audit, secret scan, windows) **está
todo**. Lo que no está: lint, Postgres/migraciones, cobertura, build/aislamiento de
paquetes y e2e.

### 1. `pnpm install --frozen-lockfile`

- Presente en los tres jobs que instalan (`ci.yml:46-47`, `75-76`, `125-126`).
- La versión de pnpm no se duplica en el YAML: `pnpm/action-setup@v4` la lee de
  `packageManager` (`package.json:15`, `pnpm@10.33.4`). Bien.
- `pnpm-lock.yaml` existe localmente (`lockfileVersion: '9.0'`) y sus importers
  coinciden con los specifiers de los `package.json` (comparado a mano: raíz, apps y
  packages). **Pero no está versionado** porque el repo no tiene commits: en un
  checkout limpio no existe, y tanto `setup-node` con `cache: pnpm` como
  `--frozen-lockfile` fallan. El propio comentario del workflow (`ci.yml:4-6`) asume
  que el lockfile está versionado.
- No hay `pnpm.onlyBuiltDependencies` ni `--ignore-scripts`. pnpm 10 bloquea por
  defecto los scripts de build de dependencias, así que el install es razonablemente
  determinista; no verifiqué si alguna dependencia necesita un script aprobado.

### 2. Typecheck

- `pnpm typecheck` = `pnpm -r --if-present run typecheck` (`package.json:17`).
- Hoy los 7 proyectos tienen script `typecheck` y sus `tsconfig.json` incluyen
  `src/**/*.ts` y `tests/**/*.ts`, así que los tests también se tipan. `--if-present`
  no esconde nada hoy, pero si mañana se renombra o borra el script de un paquete, CI
  queda verde sin tipar ese paquete.
- El `tsconfig.json` de la raíz (`include: packages/**/*.ts, apps/**/*.ts`) no lo usa
  nadie en CI: no hay script `typecheck` en la raíz. No es un hueco actual porque cada
  paquete cubre su parte, pero es un archivo que puede quedar desactualizado sin que
  nada lo note.

### 3. Tests y `passWithNoTests`

- `pnpm test` = `vitest run` en la raíz (`package.json:18`), con `vitest.config.ts`
  que incluye `packages/**/tests/**/*.test.ts` y `apps/**/tests/**/*.test.ts`.
- Hoy hay exactamente 14 archivos `*.test.ts` y los 14 caen en esos globs; la corrida
  local da 128 tests verdes. No hay `.skip`, `.todo` ni `.only` (búsqueda en todo el
  repo). En CI `allowOnly` queda en falso porque GitHub define `CI=true`, así que un
  futuro `.only` haría fallar la corrida: bien.
- **`passWithNoTests: true` (`vitest.config.ts:5`) es el agujero más importante:** si
  los tests se mueven de carpeta, se renombran, se borran o el glob se rompe,
  `vitest run` sale 0 y el job pasa. Hoy no esconde ningún fallo; mañana esconde la
  desaparición de la suite entera.
- `fileParallelism: false` y `maxWorkers: 1` hacen la suite lenta (26 s local) pero
  determinista; no es un defecto de CI.

### 4. Audit

- `pnpm audit --audit-level=high` (`ci.yml:81`). Según la documentación de pnpm, el
  comando sale con código 1 si queda un advisory de severidad mayor o igual al nivel:
  el job sí falla por high/critical. `continue-on-error: false` (`ci.yml:82`) es un
  no-op: ese ya es el default.
- Moderate/low no rompen el build: es una decisión deliberada del nivel `high`.
- El install previo (`ci.yml:75-76`) es innecesario: audit se resuelve con el lockfile
  y el registry, no con `node_modules`; duplica tiempo y cache. No hay
  `pnpm audit signatures`.

### 5. Secret scan

- `gitleaks-action@v2` con `fetch-depth: 0`, `GITLEAKS_ENABLE_COMMENTS: "false"` y
  `permissions: contents: read` (`ci.yml:84-102`): el permiso es mínimo y un hallazgo
  hace fallar el job.
- `fetch-depth: 0` deja todo el historial disponible, pero la acción decide el rango a
  escanear según el evento (push/PR); no hay `--log-opts` ni configuración propia, así
  que "todo el historial" no está garantizado en cada corrida (a confirmar en el
  primer run real).
- No cubre el riesgo de datos que el repo declara como principal: XML/PDF reales,
  cédulas, claves de 50 dígitos, correos. Gitleaks busca secretos (tokens, llaves,
  URLs con credenciales), no PII fiscal. No hay reglas custom ni un check de "no hay
  archivos trackeados bajo `evals/wires/cases/` o `rpa/power-automate/out/`": el
  `.gitignore` los excluye, pero nadie verifica que se respete al commitear.
- En cuenta personal no hace falta `GITLEAKS_LICENSE`; si el repo pasa a una
  organización, el job falla hasta definir el secret (ya está comentado en el YAML).

### 6. Windows

- `windows-pad` (`ci.yml:104-129`) hace checkout + install frozen + `pnpm typecheck`.
  El comentario es honesto: Power Automate Desktop solo corre en Windows y no se puede
  probar en CI.
- Pero los tests de `apps/wires-pad-bridge/tests/url.test.ts` (9) son independientes de
  la plataforma y corren en Linux; el código Windows-específico (`src/launch.ts`) solo
  se tipa, nunca se ejecuta. El job no corre `pnpm test`, así que una regresión que
  solo aparezca en Windows (paths, CRLF, lanzamiento de `ms-powerautomate:`) no se
  detecta.
- No hay validación de los artefactos RPA (`rpa/uipath/CuadraIngesta/project.json`,
  export de Power Automate).

### 7. ¿Falta Postgres service?

- **Sí: no hay `services:` en ningún job** (tampoco `timeout-minutes`, `concurrency` ni
  variables de entorno).
- Hoy ningún test lo usa: no hay dependencia `pg`/`postgres`, `InMemoryApprovalStore`
  es el único store (`packages/approval-gate/src/store.ts:18`) y las migraciones
  (`packages/approval-gate/migrations/001_approval_gate.sql`,
  `packages/wires-core/migrations/001_init.sql`) nunca se ejecutan en CI. Agregar el
  servicio sin tests no cambiaría nada.
- Es el hueco que más crece: cuando aparezca el store Postgres o tests guardados con
  `skipIf(!DATABASE_URL)`, el CI actual los salta en silencio y sigue verde.
- Además las dos migraciones definen `wires_approvals` distinto: la de approval-gate no
  tiene FK a propuestas ni default en `decidido_en` (`001_approval_gate.sql:5-14`); la
  de init sí (`001_init.sql:153-163`). Con `CREATE TABLE IF NOT EXISTS`, la primera
  que corre gana y la segunda no aplica nada. Un job que aplique ambas en una base
  limpia y verifique columnas/FK/índices lo haría visible.

### 8. Cache de pnpm

- El orden es correcto: `pnpm/action-setup` antes de `actions/setup-node` con
  `cache: pnpm` (`ci.yml:37-44`), porque setup-node necesita `pnpm` en PATH para
  resolver `pnpm store path`.
- Con `pnpm-lock.yaml` en la raíz, la clave de cache por defecto (hash del lockfile) es
  la correcta; no hace falta `cache-dependency-path`.
- El `corepack enable` previo (`ci.yml:32-33`, `63-64`, `113-114`) es redundante con
  `pnpm/action-setup`: ambos proveen pnpm y pueden duplicar descargas o dejar dos shims
  compitiendo. Conviene quedarse con uno (action-setup).
- Si falta el lockfile, setup-node falla antes de instalar (no es un falso verde, pero
  explica por qué el primer run puede ser rojo).
- No se cachea `node_modules`: correcto para pnpm.

### 9. ¿Los jobs fallan de verdad?

- `verify`: sí, `tsc` y `vitest` propagan el exit code.
- `audit`: sí, por la semántica de `--audit-level=high`.
- `secret-scan`: sí, si gitleaks encuentra algo en el rango escaneado.
- `windows-pad`: sí, en install o typecheck.
- `continue-on-error` solo aparece como `false` explícito (no-op); no hay ningún
  `continue-on-error: true` que trague fallos.
- Los falsos verdes posibles no vienen de `continue-on-error`, vienen de
  `passWithNoTests` (suite ausente), `--if-present` (typecheck ausente), futuros tests
  con `skipIf` (Postgres), Windows sin tests y la ausencia de lint/cobertura/
  migraciones.

### 10. Menores

- Triggers: `push` a `main` y `pull_request` (`ci.yml:13-16`); no hay
  `workflow_dispatch` ni filtros de paths, así que un cambio de docs corre todo.
- Las actions van por tag mayor (`checkout@v4`, `setup-node@v4`,
  `pnpm/action-setup@v4`, `gitleaks-action@v2`), no por SHA: riesgo de supply chain si
  un tag se mueve.
- No hay `timeout-minutes` (default 360) ni `concurrency` con `cancel-in-progress`.
- Los jobs no tienen `needs`: audit/secret-scan/windows corren aunque verify falle
  (gasta minutos, no es incorrecto).

## Riesgos

| # | Riesgo | Severidad | Evidencia |
| --- | --- | --- | --- |
| R1 | La suite puede desaparecer y CI sigue verde | Alta | `passWithNoTests: true` (`vitest.config.ts:5`) sin aserción de mínimo |
| R2 | Regresiones de Postgres/store/constraints invisibles; migraciones nunca ejecutadas | Alta | Sin `services: postgres`; sin cliente `pg`; solo `InMemoryApprovalStore` |
| R3 | El primer run será rojo o el CI no existe: lockfile y workflow sin versionar | Alta (hoy) | Repo sin commits; `pnpm-lock.yaml` y `ci.yml` `??` |
| R4 | Se commitea PII fiscal o XML real sin que nada lo detecte | Media-Alta | Secret scan solo gitleaks, sin reglas CR ni check de archivos prohibidos |
| R5 | Regresión solo-Windows no detectada | Media | `windows-pad` solo typecheck; no corre tests |
| R6 | Falta lint/formato: errores estáticos no cubiertos por tsc | Media | No hay script `lint` ni config de eslint/biome en el repo |
| R7 | Un paquete pierde su typecheck sin que CI lo note | Baja-Media | `pnpm -r --if-present run typecheck` (`package.json:17`) |
| R8 | Supply chain / runs colgados / minutos duplicados | Baja | Actions por tag, sin timeout ni concurrency, audit instala de más |
| R9 | Advisories moderate/low pasan | Baja (aceptado) | `--audit-level=high` (decisión) |

## Propuestas

1. **Cerrar R1:** poner `passWithNoTests: false` (el default) en `vitest.config.ts`. Si
   hace falta permitir estados vacíos durante el scaffolding, usar un config aparte y
   dejar el de CI estricto. Opcional: un script que corra
   `vitest run --reporter=json` y falle si `numTotalTests` baja de un umbral (hoy 128)
   para detectar también tests borrados.
2. **Job `db` con Postgres 16** (cuando exista al menos un test de base; hoy ya sirve
   para validar migraciones):
   ```yaml
   db:
     runs-on: ubuntu-latest
     services:
       postgres:
         image: postgres:16
         env:
           POSTGRES_USER: wires
           POSTGRES_PASSWORD: wires
           POSTGRES_DB: wires_test
         ports: ["5432:5432"]
         options: >-
           --health-cmd "pg_isready -U wires -d wires_test"
           --health-interval 5s --health-timeout 5s --health-retries 10
     env:
       PGHOST: localhost
       PGUSER: wires
       PGPASSWORD: wires
       PGDATABASE: wires_test
     steps:
       - uses: actions/checkout@v4
       - run: psql -v ON_ERROR_STOP=1 -f packages/approval-gate/migrations/001_approval_gate.sql
       - run: psql -v ON_ERROR_STOP=1 -f packages/wires-core/migrations/001_init.sql
       - run: psql -c "\d wires_approvals"  # y asserts de FK/índices/columnas
   ```
   Para tests con RLS, crear un rol de aplicación `NOSUPERUSER NOBYPASSRLS` (el usuario
   del service es superusuario) y pasarlo por `WIRES_TEST_DATABASE_URL`.
3. **Consolidar las dos migraciones de `wires_approvals`** (una sola autoridad) antes de
   que el job de base aplique ambas; si no, `IF NOT EXISTS` tapa la divergencia.
4. **Lint:** agregar eslint o biome con script `lint` y step en `verify` (y en Windows
   si aplica). Sin esto, "typecheck + test" es toda la verificación estática.
5. **Endurecer el workflow:** `timeout-minutes` (10-15 por job), `concurrency` con
   `cancel-in-progress`, actions pinneadas por SHA, quitar `corepack enable`, quitar el
   install del job de audit, agregar `workflow_dispatch`.
6. **Windows:** correr también `pnpm test` ahí (es barato y los tests actuales son
   cross-platform); documentar en el YAML que PAD no se prueba y que `launch.ts` queda
   solo tipado.
7. **Secret scan:** config propia de gitleaks con reglas CR (cédula, clave de 50
   dígitos, `postgres://`, `Bearer`), step que falle si hay `.xml`/`.pdf`/`.log`/
   `.dump` trackeados fuera de fixtures sintéticos, y hook de pre-commit. Considerar un
   job de historial completo en `main`.
8. **Cobertura:** `@vitest/coverage-v8` con umbral modesto (la estrategia está en
   `09-coverage-strategy.md`), aunque sea para no empeorar.
9. **Aislamiento/build:** cuando haya artefactos publicables, un job que empaquete cada
   workspace y verifique imports (equivalente a `test:isolation` de Quimera).
10. **Branch protection:** exigir `verify`, `audit`, `secret-scan`, `windows-pad` (y
    `db` cuando exista) y commitear `pnpm-lock.yaml` + `ci.yml` cuanto antes.

## Qué no verifiqué

- No corrí nada en GitHub Actions: no hay commits ni runs del workflow.
- No corrí `pnpm install --frozen-lockfile` (pnpm no está en PATH y no quise tocar
  `node_modules`): la frescura del lockfile es lectura comparada, no una instalación.
- No corrí `pnpm audit` ni gitleaks; la semántica de `audit-level` sale de la
  documentación de pnpm (la última), no de la 10.33.4 exacta.
- No levanté Postgres ni apliqué las migraciones (no hay compose ni servicio local
  configurado): la divergencia de `wires_approvals` es lectura de SQL.
- No corrí los jobs en Node 22 ni en Windows: la réplica local fue Node 24.22.3 en
  win32, con los tests corridos por vitest 3.2.7 (el job de Windows no corre tests).
- No probé la interacción real de `corepack enable` + `pnpm/action-setup` +
  `setup-node cache: pnpm` en un runner, ni el comportamiento del cache entre Linux y
  Windows.
- No revisé la configuración de GitHub (branch protection, secrets, visibilidad del
  repo, existencia de `GITLEAKS_LICENSE`).
- No validé los artefactos UiPath/PAD ni los tests que todavía no existen (Postgres,
  e2e, RPA).
