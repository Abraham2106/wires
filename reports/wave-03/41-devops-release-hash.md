# 41 · DevOps: versionado del hash antes del primer release

- **Fecha de lectura:** 14 dic 2026
- **Repo:** `C:\Users\solan\Documents\Personal\Hacks\wires`
- **Tarea:** revisión acotada de solo lectura sobre el versionado del algoritmo de hash (`v1:`), la compatibilidad de schemas, el changelog, los tags y qué se publica. No edité código ni configuración, no instalé dependencias y no ejecuté comandos de git (el brief lo prohíbe); este informe es el único archivo escrito.
- **Archivos leídos:** los 9 `package.json` (raíz y `packages/{core,approval-gate,wires-core,fiscal-outbox}`, `apps/{wires-agent,wires-console,wires-mcp,wires-pad-bridge}`), `tsconfig.base.json`, `.github/workflows/ci.yml`, `README.md`, `packages/core/src/{hash.ts,audit-chain.ts,index.ts}`, `packages/core/src/schemas/{primitives,proposal,approval,audit,invoice}.ts`, `packages/core/tests/{hash.test.ts,audit-chain.test.ts}`, `packages/approval-gate/src/{gate.ts,store.ts}`, `packages/fiscal-outbox/src/outbox.ts`, `packages/fiscal-outbox/migrations/001_outbox.sql`, `packages/wires-core/migrations/001_init.sql`, `packages/wires-core/src/xml/safe-parse.ts` (zona de `xmlSha256`), `docs/wires/adr/README.md`, `docs/wires/{seguridad,glosario}.md`, y los informes 11, 16, 22 y 49 de la ola 1.
- **Método:** búsqueda estática (`HASH_VERSION|hash_version`, literales hex de 64, usos de `sha256CanonicalJson`) y lectura de código, schemas, migraciones, manifiestos y workflow. No ejecuté `pnpm`, tests ni typecheck, y no generé hashes.

## Contexto

Hoy **no se publica nada**: los 9 manifiestos declaran `"private": true` y `"version": "0.1.0"` (`package.json:3-4` en la raíz y en cada paquete), no hay build (`noEmit: true`, `tsconfig.base.json:17`), los paquetes de dominio exportan TypeScript fuente (`packages/core/package.json:6-12`) y no existe `publishConfig`, `files`, `CHANGELOG`, `.changeset/`, `LICENSE` en disco ni workflow de release (el único workflow es `ci.yml`, con jobs `verify`, `audit`, `secret-scan` y `windows-pad`). En este repo, "release" solo puede significar **tag + changelog**, no una publicación en npm.

El hash canónico (`sha256CanonicalJson`, `packages/core/src/hash.ts:33-36`) es la bisagra de tres invariantes distintos: la aprobación humana (`ApprovalGate.contentHash`, `packages/approval-gate/src/gate.ts:37-39`), la cadena de auditoría (`hashAuditEvent`, `packages/core/src/audit-chain.ts:11-13`) y la idempotencia del outbox fiscal (`dedupeKey`, `packages/fiscal-outbox/src/outbox.ts:44-49`). **Ninguno de los tres tiene hoy una versión de algoritmo**: la búsqueda de `HASH_VERSION|hash_version` en el árbol solo devuelve propuestas en informes, no código ni columnas.

El informe 49 de la ola 1 ya cubrió versionado y release en general. Este informe lo actualiza al estado actual (apareció `fiscal-outbox`, hay 9 manifiestos y la migración canónica quedó consolidada en `packages/wires-core/migrations/001_init.sql`, según `docs/wires/adr/README.md:22-23`) y se concentra en el hash: cómo congelar `v1` antes de cualquier tag, cómo no romperlo por accidente y qué deja de ser compatible cuando cambie.

## Hallazgos

Severidad: Crítico / Alto / Medio / Bajo, según el impacto sobre la validez histórica de aprobaciones, auditoría e idempotencia fiscal.

### 1. Congelamiento y versionado del hash

**F-01 · Alto · El algoritmo de hash no tiene versión, dominio ni lugar donde guardarla.**
`sha256CanonicalJson` no recibe versión ni propósito (`hash.ts:33-36`), y los tres consumidores lo llaman igual: la compuerta hashea `ProposalContentSchema.parse(content)` (`gate.ts:37-39`), la auditoría hashea el evento completo salvo `eventHash` (`audit-chain.ts:11-13`) y el outbox hashea `{tenantId, clave, tipo}` (`outbox.ts:44-49`). En los datos, todas las columnas de hash son text de 64 hex sin columna de versión: `wires_proposals.content_hash` (`001_init.sql:133`), `wires_approvals.content_hash` (`001_init.sql:157`), `prev_hash`/`event_hash` (`001_init.sql:248-249`) y `dedupe_key`/`content_hash` del outbox (`001_outbox.sql:7,12`). Consecuencia: cualquier cambio de canonicalización (orden de claves, números, Unicode, formato de fecha) cambia el significado de hashes ya guardados sin dejar rastro de qué algoritmo los produjo. Las aprobaciones viejas pasan a dar `HASH_MISMATCH` (que se lee como tampering) o, peor, se reinterpretan si algún consumidor compara solo el hex.

**F-02 · Alto · El mismo hash sirve tres propósitos con consecuencias distintas, y un cambio los afecta de forma desigual.**
- *Aprobación:* `ApprovalSchema` guarda solo `contentHash` (`packages/core/src/schemas/approval.ts:12-23`); `check()` recalcula y compara hex sin preguntar por versión (`gate.ts:217-233`).
- *Auditoría:* `eventHash` encadena `prevHash` y el contenido del evento (`001_init.sql:246-253,273-282`). Un cambio de algoritmo invalida la verificación de cadenas históricas: sin un verificador v1 retenido, la evidencia de "quién aprobó qué" deja de poder demostrarse.
- *Idempotencia fiscal:* `dedupe_key` es `sha256CanonicalJson({tenantId, clave, tipo})` con índice UNIQUE (`001_outbox.sql:7`; `outbox.ts:44-49`). Si cambia la canonicalización, la misma factura produce otra llave: el índice parcial solo bloquea ítems activos (`001_outbox.sql:32-34`), así que un ítem ya `RESPONDIDO` no impide volver a encolar la misma factura y reenviar el Mensaje Receptor. Además, el worker vuelve a consultar la compuerta antes de enviar (`outbox.ts:101-137`): con un algoritmo nuevo, los ítems pendientes de la versión vieja se cancelan solos (`compuerta: HASH_MISMATCH`), lo cual falla cerrado pero corta trabajo fiscal en vuelo.
- `xmlSha256` usa `sha256Hex` sobre los bytes del XML (`safe-parse.ts:261`; CHECK en `001_init.sql:58`), no el hash canónico: **no debe versionarse junto** con `sha256CanonicalJson`.

**F-03 · Medio · `v1:` como prefijo del hash guardado no cabe en el contrato actual; como prefijo del preimage no deja rastro de versión.**
Las tres opciones no son equivalentes:
1. *`v1:<hex>` guardado:* rompe `Sha256HexSchema` (`packages/core/src/schemas/primitives.ts:8`, `^[a-f0-9]{64}$`), los CHECK de `001_init.sql:133,157,248-249` y los de `001_outbox.sql:7,12`, y obliga a cambiar todos los comparadores, índices, herramientas MCP y la consola. Es factible ahora (no hay datos), pero es un cambio transversal que no compra verificación: el algoritmo igual hay que conocerlo para recalcular.
2. *`v1:` en el preimage (`sha256("v1:" + canonicalJson)`):* no toca schemas ni CHECK, el hash sigue siendo 64 hex, pero **el valor guardado no dice qué algoritmo lo produjo**. La versión tiene que guardarse aparte igual.
3. *Campo `v` dentro del JSON canónico:* el preimage queda autodescriptivo, pero cambia el shape que se hashea y también necesita columna/campo para consultar la versión sin recalcular.

Cualquiera de las tres exige decidir **antes de la primera aprobación real**; la (2) o la (3) más una columna `hash_version` son las que menos contratos rompen.

**F-04 · Medio · Los schemas que forman el preimage son estrictos y mutables, y no están marcados como congelados.**
`ProposalContentSchema` (`packages/core/src/schemas/proposal.ts:48-60`) y `AuditEventSchema` (`packages/core/src/schemas/audit.ts:23-36`) son el contrato exacto de lo que se hashea, y ambos usan `.strict()`. Agregar un campo (aunque sea opcional) hace que un lector viejo rechace filas nuevas; quitarlo hace que filas viejas no parseen. `ApprovalGate.contentHash` hashea directamente `ProposalContentSchema.parse(content)` (`gate.ts:38`): editar el schema público cambia el hash sin ningún aviso. `docs/wires/adr/README.md:18-20` ya documenta que `content_hash` cubre `documentId`, `version` y `motivo` además de lo que dice el ADR 0002, es decir, el contrato ya derivó una vez respecto de su documentación. `ParsedInvoiceSchema` (`invoice.ts:62-76`), `ProposalSchema` y `ApprovalSchema` también son `.strict()` y se emiten por MCP/consola; no hay `schemaVersion` en ningún payload.

**F-05 · Medio · No hay vectores dorados: los tests no detectarían un cambio de algoritmo.**
`hash.test.ts` prueba propiedades (orden de claves, determinismo, cambio ante un valor distinto) y un único vector fijo: `sha256Hex("abc")` (`hash.test.ts:46-51`). La búsqueda de literales hex de 64 en `*.ts` devuelve solo esa línea. `audit-chain.test.ts:27-41` arma los eventos en runtime y verifica consistencia, no un hash esperado. Es decir: una refactorización que cambie el orden de claves, el manejo de números o la normalización pasa la suite mientras las propiedades relativas sigan valiendo. `localeCompare` (`hash.ts:21`) depende de ICU/locale de Node, y el rango permitido es `node >= 22` (`package.json:12-14`) con CI en Node 22: un upgrade de Node podría cambiar el orden para algún par de claves sin que falle ningún test.

### 2. Release, changelog y tags

**F-06 · Medio · No hay artefacto de release donde registrar la congelación: falta changelog, política de tags y workflow de publicación.**
No existen `CHANGELOG.md`, `.changeset/`, `docs/wires/release.md` ni un job de release en CI; `.github/workflows/ci.yml` solo verifica, audita, escanea secretos y typechequea en Windows, con `permissions: contents: read` (`ci.yml:18-20`) y sin pasos de tag/publish. La versión `0.1.0` está repetida a mano en 9 manifiestos sin fuente única ni grupo `fixed`. Tal como está, un tag `v0.1.0` podría crearse sobre un árbol donde el hash v1 todavía no existe, y no habría documento que diga qué algoritmo, schema o ruleset produjo esos artefactos.

**F-07 · Bajo · `0.1.0` no distingue "esqueleto" de "release hecha".**
Los 9 manifiestos dicen `0.1.0` y las dependencias internas usan `workspace:*`, así que la versión no participa de la resolución. Sin changesets ni script de sincronización, los números pueden divergir sin que nada avise, y un lector no puede saber si ya hubo un release. Es una etiqueta decorativa hasta que exista un tag y un changelog.

**F-08 · Informativo · La ventana para cambiar el hash es ahora: el store Postgres de la compuerta todavía no existe en runtime.**
La implementación real de `ApprovalStore` es Postgres según el comentario del puerto (`packages/approval-gate/src/store.ts:3-7`), pero hoy solo está `InMemoryApprovalStore` (`store.ts:23`) y el ADR 0002 figura como "Aceptado parcial" (`docs/wires/adr/README.md:9`). Mientras no haya aprobaciones persistidas, agregar `hash_version` cuesta una migración y cero backfill; después de la primera aprobación real cuesta re-aprobar y reprocesar documentos.

## Riesgos

1. **Taggear antes de congelar v1:** las aprobaciones y cadenas de auditoría quedan atadas a un algoritmo no identificado; un cambio posterior las vuelve inverificables o las marca como tampering falso. Es el riesgo más caro de arreglar tarde.
2. **Cambio silencioso por refactor o upgrade de Node:** `localeCompare`/`JSON.stringify` cambian sin que la suite falle (F-05), y el outbox re-encola una factura ya respondida porque su `dedupe_key` cambió (F-02).
3. **Reinterpretación entre versiones:** si la compuerta solo compara hex, una aprobación v1 podría autorizar contenido calculado con v2 sin que el código distinga la versión.
4. **Deriva de schemas `.strict()`:** agregar `hashVersion` después de tener filas rompe lectores viejos; sin `schemaVersion` no hay migración selectiva.
5. **Release sin trazabilidad:** un tag sin changelog no permite saber qué hash/schema/ruleset produjo una demo o una tabla de métricas.
6. **Publicación accidental o incompleta:** `private: true` es hoy la única barrera; si se quita sin build ni `files`, se publica TS fuente con tests.
7. **Regenerar vectores con la implementación nueva:** un golden generado por el mismo código que se quiere auditar es tautológico y congela el bug en vez del contrato.

## Propuestas

**P1 · ADR del contrato de hash v1 (bloqueante antes del primer tag).**
Debe fijar: dominios separados por propósito (`wires/proposal/v1`, `wires/audit/v1`, `wires/outbox-dedupe/v1`), orden de claves por code units (no `localeCompare`), rechazo de `undefined`/`NaN`/`Infinity`/`-0`/no finitos, normalización NFC, formato exacto de timestamps (un solo ISO con `Z`, aunque `IsoDateTimeSchema` admita offsets, `primitives.ts:7`), tratamiento de números, campos exactos de cada preimage y la semántica de comparación en la compuerta. El `v1:` del brief puede ser el prefijo corto o el dominio completo; lo importante es que propósito y versión estén en el preimage.

**P2 · Implementación mínima del versionado.**
1. `HASH_VERSION = "v1"` y funciones explícitas `hashProposalContentV1` / `hashAuditEventV1` / `hashOutboxDedupeV1`, cada una con su dominio.
2. Schemas de preimage congelados y separados de los schemas públicos (`ProposalHashInputV1Schema`, `AuditEventHashInputV1Schema`), para que editar `ProposalContentSchema` no cambie hashes por sí solo.
3. `HashVersionSchema = z.string().regex(/^v[0-9]+$/)` en `primitives.ts`, y `hashVersion` en `ProposalSchema`, `ApprovalSchema`, `AuditEventSchema` y `OutboxItem`.
4. Columna `hash_version text NOT NULL DEFAULT 'v1' CHECK (hash_version ~ '^v[0-9]+$')` en `wires_proposals`, `wires_approvals`, `wires_audit_events` y `wires_fiscal_outbox`. Mantener los CHECK de 64 hex: la versión va al lado, no dentro del texto del hash (F-03).
5. Un código nuevo en `GateVerdictSchema`, p. ej. `HASH_VERSION_MISMATCH` (`approval.ts:32-37`), y comparar versión **antes** que hex. Nunca devolver `HASH_MISMATCH` por una diferencia de algoritmo.
6. El verificador v1 se conserva para siempre (aunque v2 sea el vigente): las cadenas de auditoría históricas tienen que seguir verificándose.

**P3 · Vectores dorados y guardas de CI.**
`packages/core/tests/golden/hash-vectors.v1.json` con, al menos: un `ProposalContent` completo, un `AuditEvent` completo con `prevHash` y un `dedupe` de factura, cada uno con preimage canónico y hash esperado. Generarlos una vez desde la especificación y revisarlos a mano; nunca regenerarlos automáticamente con el código nuevo. Sumar: un test que fije el key set exacto de cada schema de preimage (lista literal, no derivada del schema) y la corrida de los vectores bajo `TZ=UTC` y `LANG=C` (opcionalmente `TZ=America/Costa_Rica`) en Node 22 fijo, registrando la versión de Node en el JSON.

**P4 · Changelog y tags.**
`CHANGELOG.md` en la raíz con formato Keep a Changelog + SemVer, sección `Unreleased`, y una línea obligatoria `hash: v1` / `schema: v1` en toda entrada que toque `hash.ts`, schemas de preimage o CHECK de hash. `docs/wires/release.md` con la tabla `tag → package version → hash version → schema version → fecha`. Tags anotados `v0.x.y` solo sobre commits con CI verde y vectores v1 sin cambios; **no** crear `v0.1.0` sobre el árbol actual, porque `0.1.0` todavía no significa nada (F-07) y el tag prometería un contrato que no existe. Si se quiere un marcador aparte, `hash-v1` puede existir, pero documentado como hito, no como release.

**P5 · Qué se publica: nada.**
Mantener `private: true` en los 9 manifiestos y la política escrita: no se publica en npm, se consume por workspace, y quitar `private` exige decisión escrita, build a `dist`, `files`, `exports` a `dist`, `publishConfig`, `license`/`engines`/`repository` por paquete, `LICENSE` en disco y `npm pack --dry-run` revisado. Mientras tanto, "release" = tag + changelog (+ notas de GitHub si se quieren).

**P6 · Regla de cambio del hash (para que no cambie por accidente).**
Todo cambio en `hash.ts`, canonicalización, schemas de preimage o CHECK de hash exige: ADR + bump de `HASH_VERSION` + especificación nueva + vectores v1 intactos + decisión escrita sobre aprobaciones y outbox pendientes (se invalidan y se reaprueban; nunca se reinterpretan) + entrada de changelog. Un upgrade de Node no cambia v1: si los vectores fallan con Node nuevo, se corrige la implementación para sostener v1 (p. ej. orden por code units), no se regeneran los vectores. Antes de desplegar un bump, drenar el outbox y las aprobaciones pendientes, o desplegar un verificador de ambas versiones durante la transición.

## Qué no verifiqué

- No ejecuté `pnpm install`, tests, typecheck ni la demo: la tarea prohíbe instalar y no edité código.
- No usé git (brief explícito): no sé si hay commits, tags o remoto en este momento; lo afirmado sobre tags es a nivel de archivos del árbol (no hay `CHANGELOG`, `.changeset/` ni workflow de release). No consulté el estado de `main` ni de PRs.
- No apliqué las migraciones a PostgreSQL ni probé el round-trip `jsonb` ↔ Zod; lo dicho sobre columnas y CHECKs sale de leer el SQL.
- No calculé ni generé los vectores dorados: es una propuesta de proceso, no un artefacto.
- No verifiqué empíricamente la dependencia de ICU en `localeCompare` entre versiones de Node; la señalo desde `hash.ts:21` y el informe 16 de la ola 1.
- No revisé el registry de npm ni si el scope `@wires` está disponible.
- No leí todos los informes de la ola 1: cito 11, 16, 22 y 49 por búsqueda directa, y podrían existir análisis previos solapados.
