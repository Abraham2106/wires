# 38 · DevOps: Postgres 16 en CI, rol no-superusuario, migraciones y test de integración

- **Repo:** `C:\Users\solan\Documents\Personal\Hacks\wires` (monorepo pnpm + TypeScript, Node 22+).
- **Spec:** `C:\Users\solan\Downloads\spec-bot-rpa.md` (tablas en Postgres, compuerta y outbox).
- **Tarea:** acotada y de solo lectura. No se editó código ni configuración: este informe es el
  único archivo escrito. No se instaló nada y no se tocó git.
- **Insumos:** `.github/workflows/ci.yml`, `vitest.config.ts`, `package.json`,
  `packages/wires-core/migrations/001_init.sql`,
  `packages/fiscal-outbox/migrations/001_outbox.sql`, `packages/approval-gate/src/{gate,store}.ts`,
  `packages/fiscal-outbox/src/outbox.ts`, `packages/wires-core/tests/helpers.ts` y los informes
  de la ola 01 `28-postgres-schema-review.md`, `44-ci-workflow.md` y `46-test-strategy-ci.md`.
- **Método:** lectura estática. No se levantó Postgres ni Docker, no se aplicaron las
  migraciones y no se ejecutó el YAML ni el test propuesto.

## Contexto

El repo es hoy un esqueleto de contratos y documentación. Persistencia real: **cero**. Las dos
migraciones son el único contrato de base que existe, pero ningún test ni script las aplica, no
hay driver de Postgres en ningún `package.json`, y los únicos stores son en memoria
(`packages/approval-gate/src/store.ts:23`, `packages/fiscal-outbox/src/memory-store.ts`). El CI
corre la suite offline en Ubuntu, audit, gitleaks y un typecheck en Windows; **ningún job tiene
`services:`**.

| Pieza | Estado hoy | Evidencia |
| --- | --- | --- |
| Postgres en CI | no | `.github/workflows/ci.yml` (4 jobs, ninguno con `services:`) |
| Driver `pg`/`postgres` | no | `package.json:27-32`; `packages/wires-core/package.json:17-22`; `node_modules` sin `pg` ni `postgres` (verificado) |
| Runner de migraciones / ledger | no | sin script `db:*` ni `test:db` (`package.json:16-26`); no hay `schema_migrations` |
| Tests contra Postgres | no | `gate.test.ts:8` usa `InMemoryApprovalStore`; `outbox.test.ts:30` usa `InMemoryOutboxStore` |
| Migraciones existentes | 2 | `packages/wires-core/migrations/001_init.sql`, `packages/fiscal-outbox/migrations/001_outbox.sql` |

La tarea concreta: agregar `postgres:16` como service container, correr todo con un rol
**no-superusuario**, aplicar `001_init.sql` y después `001_outbox.sql`, y escribir un test de
integración mínimo que pruebe dos invariantes que ya están en el DDL: el índice único
`(tenant_id, clave)` (R4) y la aprobación válida única.

## Hallazgos

**H1 · El CI no toca ninguna base y aun así pasa.**
`ci.yml` define `verify` (24-53), `audit` (56-82), `secret-scan` (85-102) y `windows-pad`
(107-129); ninguno declara `services:`. `verify` corre `pnpm test` (52-53) sobre una suite
enteramente en memoria. Consecuencia: un índice borrado, una columna renombrada o una migración
que ya no compila no hacen fallar nada. El verde actual no dice nada del SQL.

**H2 · No hay cliente ni runner para ejecutar las migraciones.**
`package.json:16-26` no tiene script de base; las dependencias (`package.json:27-32`,
`packages/wires-core/package.json:17-22`, `packages/fiscal-outbox/package.json:17-22`) no
incluyen driver. En `node_modules` no existe `pg` ni `postgres` (lo verifiqué en este checkout).
Es decir: el YAML puede estar bien, pero el test propuesto **no corre hasta agregar una
dependencia y actualizar `pnpm-lock.yaml`**; `--frozen-lockfile` falla si el lockfile no se
actualiza. En esta tarea no se puede instalar nada, así que el cambio queda como propuesta.

**H3 · El usuario del service container es superusuario por construcción.**
La imagen oficial de Postgres crea `POSTGRES_USER` como superusuario (lo hace `initdb`). Correr
migraciones y tests con ese usuario haría que el job "pruebe" privilegios que producción nunca
tiene. Para que la afirmación «rol no-superusuario» sea real hay que crear un rol aparte
(`wires_app LOGIN NOSUPERUSER NOBYPASSRLS`), entregarle la base y conectar con él. Además tiene
que ser dueño de la base (o del schema `public`, que en PG 15+ pertenece a `pg_database_owner`)
para poder crear tablas con las migraciones tal como están, sin `GRANT`s extra.

**H4 · Los dos invariantes ya están en el DDL y nadie los prueba.**
- `001_init.sql:84-85`: `CREATE UNIQUE INDEX ... wires_documents_tenant_clave_idx ON wires_documents (tenant_id, clave)`.
- `001_init.sql:171-173`: `CREATE UNIQUE INDEX ... wires_approvals_one_valid_idx ON wires_approvals (proposal_id) WHERE valida`.
- Todos los tests actuales usan stores en memoria (H1), así que una regresión en estos índices
  es invisible.

**H5 · El índice de aprobaciones es más estrecho que «aprobación válida».**
`wires_approvals` (`001_init.sql:153-163`) no tiene ningún CHECK que ate `valida` a
`decision = 'approved'` ni `content_hash` al hash de la propuesta. Hoy se puede insertar
`decision = 'rejected', valida = true`, o `valida = true` con un hash inventado, y el índice
parcial lo cuenta como «la aprobación válida». `gate.ts:170-180` hace lo correcto en código
(invalida las anteriores y pone `valida` solo si la decisión es `approved`), pero eso no es un
invariante de base. Además el índice es **por propuesta**, no por documento ni por versión
vigente: v1 y v2 del mismo documento pueden tener cada una su aprobación válida (S-E3 del
informe 28). Por eso el test debe llamarse «a lo sumo una fila con `valida = true` por
propuesta» y no prometer más.

**H6 · El orden de las migraciones no lo impone Postgres.**
`001_outbox.sql:8-12` declara `tenant_id`, `document_id`, `proposal_id` y `approval_id` como
`uuid` simples, sin ningún `REFERENCES` en todo el archivo. Aplicar el outbox antes de `init`
funciona igual: el orden es un contrato de dominio (el outbox es aguas abajo de la aprobación),
no una dependencia detectada por la base. Tiene que quedar fijado en el paso de CI (y más
adelante en FKs reales). Otro detalle: `001_init.sql` está envuelto en `BEGIN`/`COMMIT`
(líneas 16 y 310), mientras que `001_outbox.sql` no; si se aplica con `psql -f` sin
`--single-transaction`, un error a mitad deja objetos parciales.

**H7 · El harness actual tiene trampas para un test nuevo.**
- `vitest.config.ts:8-11` incluye `packages/**/tests/**/*.test.ts`: un `postgres.int.test.ts`
  dentro de `tests/` también correría en `verify`, que no tiene base.
- `passWithNoTests: true` (`vitest.config.ts:5`): una corrida vacía o toda salteada puede salir
  verde.
- `fileParallelism: false` y `maxWorkers: 1` (6-7) son correctos para una única base compartida;
  conviene mantenerlos en la corrida de integración.
Consecuencia: el test de integración debe quedar excluido de la suite por defecto y su corrida
propia no puede permitir cero tests.

**H8 · No hay compose local ni ledger de migraciones.**
No existe `docker-compose.yml` en el repo (verificado) ni una tabla `schema_migrations`. Si se
agrega el job tal cual, el CI sería el primer lugar de la historia donde se aplican estas
migraciones, sin registro de qué se aplicó. El mínimo de esta tarea es `psql` en orden canónico;
el ledger queda como siguiente paso (ver P5).

## Riesgos

| # | Riesgo | Impacto | Probabilidad | Mitigación |
| --- | --- | --- | --- | --- |
| R1 | Test de integración salteado en silencio (sin URL) y CI verde | Se declara probado lo que nunca corrió | Alta | Guard que **falla** en CI si falta la URL, config separada y `passWithNoTests: false` |
| R2 | Migraciones y tests corridos como superusuario | Privilegios y (mañana) RLS nunca ejercitados | Media | Rol `wires_app` NOSUPERUSER NOBYPASSRLS dueño de la base + assert del rol |
| R3 | Orden init → outbox no verificado | El outbox aplica igual de primero; un error de orden futuro pasa | Media | Paso fijo en el YAML; FKs del outbox a mediano plazo |
| R4 | Estado compartido entre tests | Flakes y falsos negativos | Media | Serial + `TRUNCATE ... CASCADE` en `beforeEach` |
| R5 | El test de aprobación se interpreta como «la aprobación es válida» | Falsa confianza en la compuerta | Media | Nombre preciso del test; CHECK/FK pendientes (informe 28, S-E1/S-E2) |
| R6 | Agregar `pg` cambia el lockfile | CI rojo con `--frozen-lockfile` hasta actualizarlo | Alta al implementar | `pnpm --filter @wires/wires-core add -D pg @types/pg` local y commit del lockfile |
| R7 | `postgres:16` flota dentro de 16.x | Diferencias menores entre corridas | Baja | Assert `SHOW server_version` empieza con `16.` |
| R8 | Credenciales fijas en el YAML | Copiarlas a otro lado | Baja | Son efímeras y locales al runner; comentario explícito de que no son secretas |
| R9 | `psql` ausente en el runner | Job rojo | Baja | `ubuntu-latest` trae el cliente de Postgres; fallback `apt-get install -y postgresql-client` |

## Propuestas

### P1 · Job `db` en `.github/workflows/ci.yml` (YAML propuesto)

Se agrega como quinto job, sin `needs` (es una señal independiente), con timeout corto. Las
credenciales son de un servicio efímero que solo escucha en el runner: no son secretas y no
deben reutilizarse fuera de ahí.

```yaml
  # Integración con Postgres 16: migraciones reales + constraints reales.
  db:
    name: db (postgres 16 + migrations + integration)
    runs-on: ubuntu-latest
    timeout-minutes: 15
    services:
      postgres:
        image: postgres:16
        env:
          # Usuario bootstrap de la imagen: es superusuario. El rol que prueban
          # las migraciones y los tests se crea abajo y NO es superusuario.
          POSTGRES_USER: postgres
          POSTGRES_PASSWORD: postgres
          POSTGRES_DB: wires_test
        ports:
          - 5432:5432
        options: >-
          --health-cmd "pg_isready -U postgres -d wires_test"
          --health-interval 10s
          --health-timeout 5s
          --health-retries 5
    env:
      PGHOST: 127.0.0.1
      PGPORT: 5432
      PGDATABASE: wires_test
      # Rol de aplicación del job: no-superusuario, sin bypass de RLS.
      PGUSER: wires_app
      PGPASSWORD: wires_app
      # DSN que consume el test de integración (ver P4).
      WIRES_TEST_DATABASE_URL: postgres://wires_app:wires_app@127.0.0.1:5432/wires_test
    steps:
      - name: Checkout
        uses: actions/checkout@v4

      - name: Enable corepack
        run: corepack enable

      - name: Setup pnpm
        uses: pnpm/action-setup@v4

      - name: Setup Node 22
        uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: pnpm

      - name: Install dependencies
        run: pnpm install --frozen-lockfile

      # El usuario del service container es superusuario. Se crea un rol de
      # aplicación real y se le entrega la base para que migraciones y tests
      # corran SIN privilegios de superusuario.
      - name: Create non-superuser role
        env:
          PGUSER: postgres
          PGPASSWORD: postgres
        run: |
          psql -v ON_ERROR_STOP=1 <<'SQL'
          CREATE ROLE wires_app LOGIN PASSWORD 'wires_app'
            NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
          ALTER DATABASE wires_test OWNER TO wires_app;
          SQL

      - name: Assert Postgres 16 and the test role
        run: |
          psql -tAc "SHOW server_version" | grep -q '^16\.'
          psql -tAc "SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user" \
            | grep -qx f

      # Orden canónico: primero el modelo (init), después el outbox que cuelga
      # de la aprobación. init ya es transaccional; el outbox no, así que se
      # aplica con --single-transaction.
      - name: Apply migrations (001_init -> 001_outbox)
        run: |
          psql -v ON_ERROR_STOP=1 -f packages/wires-core/migrations/001_init.sql
          psql -v ON_ERROR_STOP=1 --single-transaction \
            -f packages/fiscal-outbox/migrations/001_outbox.sql

      - name: Integration tests (Postgres)
        run: pnpm test:db
```

Nota: el `PGUSER`/`PGPASSWORD` del job aplica a los pasos; el paso de bootstrap los pisa con
`postgres`. Si `psql` no estuviera en la imagen del runner, se agrega un paso previo
`sudo apt-get update && sudo apt-get install -y postgresql-client`.

### P2 · Rol no-superusuario: por qué dueño de la base

Con `ALTER DATABASE wires_test OWNER TO wires_app`, el rol de test es dueño de la base y, en
PG 15+, de `public` a través de `pg_database_owner`; las migraciones crean sus tablas sin
`GRANT`s y el test puede insertar, truncar y actualizar. Sigue siendo `NOSUPERUSER NOBYPASSRLS`,
que es lo que se quiere ejercitar. Cuando llegue RLS conviene separar:

- `wires_owner`: dueño, corre migraciones.
- `wires_app`: `NOBYPASSRLS`, corre la aplicación; tablas con `FORCE ROW LEVEL SECURITY` y
  `GRANT`s mínimos (ya es la propuesta P1-1 del informe 28).

El assert `rolsuper OR rolbypassrls = f` convierte esa promesa en un fallo del job si alguien
cambia el rol por comodidad.

### P3 · Aplicación de las migraciones en orden canónico

Orden: `packages/wires-core/migrations/001_init.sql` → `packages/fiscal-outbox/migrations/001_outbox.sql`.

- Es el orden de dependencia de dominio (`wires_fiscal_outbox` referencia por columnas a
  documento, propuesta y aprobación, aunque hoy no tenga FKs).
- `ON_ERROR_STOP=1` en ambos, para que un error corte el job.
- `--single-transaction` en el outbox porque el archivo no tiene `BEGIN`/`COMMIT` (H6).
- Opcional: aplicar cada archivo dos veces para probar la idempotencia de `IF NOT EXISTS`. Lo
  dejaría fuera del YAML mínimo: un segundo run pasa aunque el primero haya creado el esquema
  equivocado, y puede dar falsa tranquilidad. Con un ledger + `pg_dump --schema-only` contra un
  snapshot (informe 28, P0-1) la verificación es real.

### P4 · Test de integración mínimo

**Ubicación:** `packages/wires-core/tests/postgres.int.test.ts` (ambos invariantes viven en
`001_init.sql`, que es de `wires-core`).

**Dependencia (propuesta, no ejecutada):**
`pnpm --filter @wires/wires-core add -D pg @types/pg` (actualiza `package.json` y
`pnpm-lock.yaml`). Alternativa sin dependencia nueva: invocar `psql` desde el test con
`child_process`; funciona en Ubuntu pero exige psql también en Windows local y parsear texto de
error. Recomiendo `pg`.

**Configuración:**

```ts
// vitest.config.ts (cambio): sacar la integración de la suite por defecto.
// Ojo: declarar `exclude` reemplaza los defaults de vitest.
    exclude: ["**/node_modules/**", "**/dist/**", "**/*.int.test.ts"],
```

```ts
// vitest.integration.config.ts (nuevo)
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/**/tests/**/*.int.test.ts", "apps/**/tests/**/*.int.test.ts"],
    passWithNoTests: false,
    fileParallelism: false,
    maxWorkers: 1,
    testTimeout: 15_000,
  },
});
```

```json
// package.json (script nuevo)
"test:db": "vitest run --config vitest.integration.config.ts"
```

**Test propuesto:**

```ts
// packages/wires-core/tests/postgres.int.test.ts
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client } from "pg";

const DATABASE_URL = process.env.WIRES_TEST_DATABASE_URL ?? "";

// En CI no se salta: si falta la URL, este archivo falla.
// En local, sin base levantada, se salta entero (describe.skipIf).
if (process.env.CI === "true" && DATABASE_URL === "") {
  throw new Error("WIRES_TEST_DATABASE_URL es obligatoria en CI");
}

const HEX64 = "a".repeat(64);
const TABLAS = [
  "wires_tenants",
  "wires_documents",
  "wires_rule_results",
  "wires_proposals",
  "wires_approvals",
  "wires_executions",
  "wires_audit_events",
  "wires_fiscal_outbox",
] as const;

async function expectPgError(promise: Promise<unknown>, constraint: string): Promise<void> {
  await expect(promise).rejects.toMatchObject({ code: "23505", constraint });
}

describe.skipIf(DATABASE_URL === "")("Postgres · constraints de las migraciones", () => {
  let db: Client;

  beforeAll(async () => {
    db = new Client({ connectionString: DATABASE_URL });
    await db.connect();
    // Smoke de migraciones: si falta una tabla, el error dice cuál y por qué.
    for (const tabla of TABLAS) {
      const { rows } = await db.query<{ ok: boolean }>(
        "SELECT to_regclass($1) IS NOT NULL AS ok",
        [tabla],
      );
      if (rows[0]?.ok !== true) {
        throw new Error(`${tabla} no existe: ¿aplicaste 001_init.sql y 001_outbox.sql?`);
      }
    }
  });

  afterAll(async () => {
    await db.end();
  });

  beforeEach(async () => {
    await db.query(`TRUNCATE ${TABLAS.join(", ")} CASCADE`);
  });

  it("corre con un rol no superusuario (privilegios y RLS reales)", async () => {
    const { rows } = await db.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
    );
    expect(rows).toEqual([{ rolsuper: false, rolbypassrls: false }]);
  });

  it("R4: la clave de Hacienda es única por tenant, no global", async () => {
    const tenantA = await seedTenant();
    const tenantB = await seedTenant();
    // Clave sintética de 50 dígitos (el CHECK admite 1..50).
    const clave = "50601012600310112345600100001010000000001100000001";

    await seedDocument(tenantA, clave);

    // Mismo tenant + misma clave: la segunda inserción choca con el índice.
    await expectPgError(seedDocument(tenantA, clave), "wires_documents_tenant_clave_idx");

    // La misma clave en otro tenant sí entra (R4 es por tenant).
    await expect(seedDocument(tenantB, clave)).resolves.toEqual(expect.any(String));

    // Y otra clave en el mismo tenant también.
    await expect(seedDocument(tenantA, `${clave.slice(0, -1)}2`)).resolves.toEqual(
      expect.any(String),
    );
  });

  it("compuerta: a lo sumo una aprobación con valida = true por propuesta", async () => {
    const tenantId = await seedTenant();
    const documentId = await seedDocument(
      tenantId,
      "50601012600310112345600100001010000000001100000002",
    );
    const proposalId = await seedProposal(documentId);

    await seedApproval(proposalId, true);

    // Dos filas valida = true para la misma propuesta: la segunda es rechazada.
    await expectPgError(seedApproval(proposalId, true), "wires_approvals_one_valid_idx");

    // Una decisión histórica NO válida convive con la válida (índice parcial).
    await expect(seedApproval(proposalId, false, "rejected")).resolves.toEqual(
      expect.any(String),
    );

    // Al invalidar la vigente, se puede registrar una nueva.
    await db.query(
      "UPDATE wires_approvals SET valida = false WHERE proposal_id = $1 AND valida",
      [proposalId],
    );
    await expect(seedApproval(proposalId, true)).resolves.toEqual(expect.any(String));
  });

  async function seedTenant(): Promise<string> {
    const id = randomUUID();
    await db.query("INSERT INTO wires_tenants (id, slug) VALUES ($1, $2)", [
      id,
      `t-${id.slice(0, 8)}`,
    ]);
    return id;
  }

  async function seedDocument(tenantId: string, clave: string): Promise<string> {
    const id = randomUUID();
    await db.query(
      `INSERT INTO wires_documents
         (id, tenant_id, clave, tipo, emisor_id, receptor_id, fecha_emision,
          total_minor, moneda, xml_sha256, artifact_ref, fuente)
       VALUES ($1, $2, $3, 'FE', '3101123456', '3101999999', now(),
               1000.00, 'CRC', $4, 'evals/wires/cases/synthetic.xml', 'manual')`,
      [id, tenantId, clave, HEX64],
    );
    return id;
  }

  async function seedProposal(documentId: string): Promise<string> {
    const id = randomUUID();
    await db.query(
      `INSERT INTO wires_proposals
         (id, document_id, version, accion, cuenta_contable, motivo,
          mensaje_receptor_xml, fila_libro_json, explicacion_agente,
          modelo_usado, content_hash)
       VALUES ($1, $2, 1, 'REJECT', '6-1-01', 'Totales no cuadran',
               NULL, NULL, 'R5 falló: diferencia de 10 colones',
               'mock-deterministic', $3)`,
      [id, documentId, HEX64],
    );
    return id;
  }

  async function seedApproval(
    proposalId: string,
    valida: boolean,
    decision: "approved" | "rejected" = "approved",
  ): Promise<string> {
    const id = randomUUID();
    await db.query(
      `INSERT INTO wires_approvals
         (id, proposal_id, content_hash, decision, actor, justificacion, valida)
       VALUES ($1, $2, $3, $4, 'ana', 'revisada', $5)`,
      [id, proposalId, HEX64, decision, valida],
    );
    return id;
  }
});
```

**Qué mutaciones detecta (criterio de aceptación):**

| Mutación en el DDL | Test que falla |
| --- | --- |
| Borrar `wires_documents_tenant_clave_idx` | R4 (la clave duplicada entra) |
| Cambiarlo a `UNIQUE (clave)` global | R4 (la misma clave en otro tenant falla) |
| Borrar `wires_approvals_one_valid_idx` | Compuerta (la segunda válida entra) |
| Quitarle el `WHERE valida` (único completo por propuesta) | Compuerta (la fila histórica `valida = false` falla) |
| Correr los tests con el usuario superusuario del service | El test de rol |

**Qué NO prueba:** que `valida = true` implique `decision = 'approved'` ni que el hash sea el de
la propuesta (huecos S-E1/S-E2 del informe 28), ni una aprobación válida por documento/versión
vigente (S-E3), ni el consumo único (S-E4). Tampoco prueba el outbox: `wires_fiscal_outbox` solo
se verifica como aplicado en el `beforeAll`. Si se quiere cubrir `dedupe_key UNIQUE`, es un test
más (una línea de SQL), pero no estaba pedido.

### P5 · Guardas y siguientes pasos

1. `passWithNoTests: false` en la config de integración y un guard que falle en CI si el reporte
   JSON tiene tests `skipped`/`pending` (hoy `skipIf` es la única red de la corrida local).
2. `schema_migrations(version, checksum, applied_at)` + runner `db:migrate` para dejar de depender
   del orden manual (informe 28 P0-1).
3. `docker-compose.yml` con el mismo bootstrap (base, rol no-superusuario) para que local y CI
   sean el mismo entorno.
4. Cuando haya RLS: separar `wires_owner`/`wires_app`, `FORCE ROW LEVEL SECURITY` y un test
   cross-tenant con dos conexiones.
5. Agregar FKs del outbox a `wires_documents`/`wires_proposals`/`wires_approvals` para que el
   orden de migraciones deje de ser solo un contrato de dominio.
6. Cuando existan stores Postgres, correr la misma suite de contrato contra memoria y contra
   Postgres (paridad), no duplicar casos.

## Qué no verifiqué

- **No levanté Postgres ni Docker y no apliqué las migraciones**: el YAML, el bootstrap del rol y
  todo el SQL del test son razonamiento sobre el DDL, no una ejecución. No vi un error real de
  constraint ni un plan de `TRUNCATE`.
- **No instalé `pg` ni actualicé el lockfile** (no permitido en esta tarea): el test propuesto no
  compila hoy porque la dependencia no existe; el comando de instalación está en P4.
- **No corrí `pnpm`, `vitest`, el typecheck ni el workflow**: este checkout no lo garantiza y la
  tarea es de solo lectura. La sintaxis del YAML y del test no fue validada por una herramienta.
- **No medí el campo `constraint` del error 23505**: la aserción `toMatchObject({ code, constraint })`
  sale del comportamiento documentado de PostgreSQL/node-postgres (el nombre del índice viaja
  como constraint del error); si en la práctica viniera `null`, el test fallaría en CI y habría
  que ajustar la aserción.
- **No confirmé desde acá la disponibilidad de `psql` en `ubuntu-latest`**: es lo que trae la
  imagen del runner según su documentación; el fallback con `apt-get` está anotado en P1.
- **No probé RLS**: no hay políticas en las migraciones (`001_init.sql:295-308` las declara
  pendientes). El assert del rol prepara el terreno, no demuestra aislamiento.
- **No validé el sandbox de Hacienda, UiPath ni Power Automate**: quedan fuera del alcance de
  este repo.
