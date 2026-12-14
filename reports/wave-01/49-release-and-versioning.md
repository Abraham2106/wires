# 49 · Versionado y release

- **Fecha de lectura:** 13 dic 2026
- **Repo:** `C:\Users\solan\Documents\Personal\Hacks\wires` (rama `main` sin commits todavía: todo el árbol está sin trackear, incluido `pnpm-lock.yaml`).
- **Tarea:** revisión acotada de solo lectura sobre versionado y release. No edité código ni configuración, no instalé dependencias y no toqué otros archivos; este informe es el único archivo escrito.
- **Archivos leídos:** los 8 `package.json` (raíz, `packages/{core,approval-gate,wires-core}`, `apps/{wires-agent,wires-console,wires-mcp,wires-pad-bridge}`), `pnpm-workspace.yaml`, `pnpm-lock.yaml` (cabecera e importers), `.github/workflows/ci.yml`, `tsconfig.base.json`, `vitest.config.ts`, `.gitignore`, `README.md`, `packages/core/src/{hash.ts,audit-chain.ts,index.ts}`, `packages/core/src/schemas/{primitives,proposal,approval,audit,invoice}.ts`, `packages/approval-gate/src/gate.ts`, `packages/approval-gate/migrations/001_approval_gate.sql`, `packages/wires-core/migrations/001_init.sql` (búsqueda de columnas de hash), `docs/wires/adr/0002-compuerta-aprobacion-typescript.md`, `docs/wires/glosario.md`, y los informes 11, 16, 22 y 24 de esta misma ola.
- **Método:** lectura estática de manifiestos, lockfile, schemas y migraciones; `git status`/`git log`/`git tag` para el estado del repositorio. No ejecuté `pnpm`, tests ni typecheck.

## Contexto

`wires` es un monorepo pnpm (`packages/*` y `apps/*`, `pnpm-workspace.yaml`) con ocho manifiestos: la raíz `wires` y siete paquetes del workspace (`@wires/core`, `@wires/approval-gate`, `@wires/wires-core`, `@wires/agent`, `@wires/console`, `@wires/mcp`, `@wires/pad-bridge`). **Los ocho declaran `"private": true` y `"version": "0.1.0"`**; no hay ningún `publishConfig`, campo `files`, `main` o `types`, y los `exports` de los paquetes de dominio apuntan directamente a TypeScript fuente (`./src/index.ts`), con `noEmit` en el tsconfig.

No hay tooling de release: cero commits, cero tags, sin `CHANGELOG`, sin `.changeset/`, sin workflow de release, sin `LICENSE` en disco (aunque la raíz declara `"license": "MIT"`), y los nombres viven bajo el scope `@wires` sin evidencia de que ese scope esté registrado.

El algoritmo de hash canónico (`sha256CanonicalJson`, `packages/core/src/hash.ts:33-36`) es la base de la compuerta de aprobación (`ApprovalGate.contentHash`, `packages/approval-gate/src/gate.ts:30-32`) y de la cadena de auditoría (`hashAuditEvent`, `packages/core/src/audit-chain.ts:11-13`), pero **no tiene versión, prefijo ni separación de dominio** en ningún lado del código. El lockfile existe en disco (`pnpm-lock.yaml`, `lockfileVersion: '9.0'`) pero está sin trackear, mientras CI ya lo asume con `pnpm install --frozen-lockfile` (`.github/workflows/ci.yml:47,76,126`).

El spec (`spec-bot-rpa.md`) no define política de versionado ni de release: es una decisión de proyecto que este informe documenta.

## Hallazgos

Severidad: Crítico / Alto / Medio / Bajo, según el impacto sobre la reproducibilidad de un release y la validez histórica de las aprobaciones.

### 1. Versiones y visibilidad

**F-01 · Bajo · `0.1.0` repetido en ocho manifiestos sin fuente única.**
La raíz y los siete paquetes declaran `0.1.0` de forma independiente (`package.json:3` de cada uno). No hay grupo `fixed` de changesets, ni script que sincronice versiones, ni campo `version` compartido. Hoy no importa porque las dependencias internas usan `workspace:*` (la resolución interna ignora la versión), pero el número no distingue "esqueleto sin release" de "release 0.1.0 ya hecha": es una etiqueta decorativa que puede divergir sin que nada avise.

**F-02 · Informativo · `private: true` es la única barrera contra una publicación accidental, y el packaging tampoco es publicable.**
Los ocho manifiestos son privados, así que `pnpm publish -r` los salta. Aunque se quitara el flag, los paquetes de dominio exportan TS fuente (no hay build, `noEmit: true`), las apps no tienen `exports`, no hay `files`/`publishConfig`, y cada paquete carece de `license`, `engines` y `repository` propios. `npm pack` de cualquiera de ellos arrastraría tests, fixtures y configuración. Conclusión: hoy "no se publica nada" está garantizado por dos capas independientes, pero ninguna está documentada como política.

### 2. Congelamiento del algoritmo de hash

**F-03 · Alto · El algoritmo de hash no está congelado ni versionado.**
La búsqueda de `HASH_VERSION|hash_version` en el repo solo devuelve propuestas en informes: no existe la constante, ni prefijo `v1:`, ni columna `hash_version` en las tablas. `ApprovalGate.contentHash` y `hashAuditEvent` usan el mismo `sha256CanonicalJson` sin dominio, y las aprobaciones guardan únicamente el hex de 64 caracteres. Consecuencias de release: cualquier cambio futuro de canonicalización (orden de claves, manejo de números, normalización Unicode) cambia el significado de hashes ya almacenados sin dejar rastro de qué algoritmo los produjo; las aprobaciones viejas pasan a dar `HASH_MISMATCH` (falso positivo de tampering) o, peor, se reinterpretan si algún consumidor solo compara el hash guardado. Este informe 49 lo mira desde el release; los informes 11 (`P5`), 16 (`H-02`) y 22 (`F-A2`, `F-A5`) ya lo documentan desde tests, canonicalización y auditoría.

**F-04 · Medio · El prefijo `v1:` no cabe en los schemas ni en las CHECKs actuales.**
La convención propuesta (`sha256("v1:" + canonicalJson(...))`) produce un hash hex normal si el prefijo entra **antes** de hashear; pero si se quisiera guardar el prefijo junto al hash (`v1:<hex>`), chocaría con `Sha256HexSchema` (`packages/core/src/schemas/primitives.ts:8`, `^[a-f0-9]{64}$`), con `wires_approvals.content_hash` (`packages/approval-gate/migrations/001_approval_gate.sql:8`), con `wires_proposals.content_hash` y `wires_approvals.content_hash` de la migración de dominio (`packages/wires-core/migrations/001_init.sql:133,157`) y con `prev_hash`/`event_hash` (`001_init.sql:248-249`). Es decir: la versión debe guardarse en una columna/campo aparte (o en el preimage, no en el texto del hash), y esa decisión tiene que estar tomada antes de la primera aprobación real. Lo mismo aplica a la auditoría.

**F-05 · Medio · "Congelar v1" exige una especificación escrita, no solo una constante.**
La canonicalización actual ordena claves con `localeCompare` (`hash.ts:21`), que depende de ICU/locale de Node, y `JSON.stringify` colapsa `undefined`, `NaN`, `Infinity`, `-0` y pierde precisión fuera del entero seguro. Un `HASH_VERSION = "v1"` sin reglas explícitas (orden por code units, rechazo de valores no JSON, NFC, montos como enteros o decimales exactos, campos exactos del preimage, dominios separados para propuesta y auditoría) congela un comportamiento que igual puede cambiar al subir Node. El informe 16 lo reproduce; el 22 lo señala para el preimage de auditoría.

### 3. Compatibilidad de schemas Zod

**F-06 · Medio · Los schemas Zod son contrato público pero no tienen versión.**
`@wires/core` exporta `ProposalSchema`, `ApprovalSchema`, `AuditEventSchema`, `ParsedInvoiceSchema` y primitivas (`packages/core/src/index.ts`), y esos schemas son el formato de datos persistidos (columnas `jsonb` y textos en Postgres), de las herramientas MCP y de la API de la consola. No hay `schemaVersion` en ningún payload ni columna. Todos los schemas de objetos usan `.strict()`: un campo nuevo rechaza filas viejas, y un campo eliminado rechaza filas nuevas en lectores viejos. La regla habitual "agregar campos opcionales es compatible" es **falsa** bajo `.strict()` para el lector viejo. `zod` resuelve una sola copia (4.6.7) en el lockfile hoy, pero la versión major tampoco está fijada por política.

**F-07 · Medio · `ProposalContentSchema` es el contrato de hash y no está marcado como congelado.**
`ProposalContentSchema` (`packages/core/src/schemas/proposal.ts:45-55`) define exactamente lo que se hashea y se aprueba. Cualquier cambio ahí (agregar `tenantId`, cambiar `filaLibro`, pasar montos a string) es un cambio de hash, no un cambio de schema ordinario. Hoy no hay comentario, ADR ni test que lo declare inmutable, y el informe 16 (`H-01`) ya encontró deriva entre documentación e implementación sobre qué campos cubre el hash.

### 4. Lockfile

**F-08 · Medio · El lockfile existe pero no está versionado, y CI ya lo exige.**
`pnpm-lock.yaml` está en disco (`lockfileVersion: '9.0'`, generado con `pnpm@10.33.4`) con importers para la raíz y los siete paquetes, pero `git status` lo muestra como `??` junto con todo el árbol: no hay commits. En un clon limpio CI falla en `pnpm install --frozen-lockfile` (`.github/workflows/ci.yml:47`). Resoluciones actuales relevantes: `zod@4.6.7` (una sola copia), `fast-xml-parser@5.12.1`, `@modelcontextprotocol/sdk@1.32.2`, `vitest@3.2.7`. No hay `.npmrc` ni política de pins exactos: los manifiestos usan caret incluso para `0.x`/`1.x`, como ya detalla el informe 24.

### 5. Tooling de release

**F-09 · Bajo · No hay ningún artefacto de release ni licencia.**
No existen `CHANGELOG.md`, `.changeset/`, tags, workflow de release, `SECURITY.md` (el README dice "cuando exista") ni `LICENSE` en disco, pese a `"license": "MIT"` en la raíz. Si el repo es el entregable público del proyecto, la licencia y un changelog mínimo son parte del release aunque no se publique ningún paquete.

## Riesgos

1. **Etiquetar un release antes de congelar el hash v1:** las aprobaciones y eventos de auditoría almacenados quedan atados a un algoritmo no identificado; un cambio posterior los invalida en silencio o los hace inverificables. Es el riesgo que la tarea pide evitar y el único realmente caro de arreglar tarde (después hay que re-aprobar y re-procesar).
2. **Deriva de schemas Zod:** filas `jsonb` viejas dejan de parsear por `.strict()`, o herramientas MCP/consola rompen clientes con un cambio que parecía aditivo. Sin `schemaVersion` no hay forma de migrar selectivamente.
3. **Lockfile sin commitear:** instalaciones no reproducibles entre máquinas y fechas, CI roto en clon limpio, y cambios silenciosos de parser/SDK que mueven `xmlSha256`, goldens y comportamiento de reglas.
4. **Versiones divergentes:** con ocho `0.1.0` independientes, un futuro bump parcial hace imposible saber qué código corrió en una demo o un reporte de métricas.
5. **Publicación accidental o incompleta:** si alguien quita `private` sin build ni `files`, publica TS fuente con tests; si el scope `@wires` no está registrado a nombre del autor, el publish falla o queda a merced de terceros.
6. **Repositorio público sin licencia:** contradice el MIT declarado y complica la reutilización que el propio README documenta.
7. **Ambigüedad de `0.1.0`:** un lector no puede distinguir si el proyecto ya tuvo un release. Un tag `v0.1.0` sobre el estado actual sería engañoso.

## Propuestas

**P1 · Política explícita "nada se publica" (ahora).**
Documentar en `README.md` y en un `docs/wires/release.md` nuevo: los ocho paquetes son privados por diseño, no se publican en npm, se consumen solo por workspace, y `private: true` no se quita sin una decisión escrita. Mantener `npm pack --dry-run` fuera de CI mientras no se publique.

**P2 · Congelar el hash v1 antes del primer tag (bloqueante).**
En este orden, y antes de cualquier `v0.1.0`:
1. ADR que fije el contrato v1: campos exactos del preimage de propuesta y de auditoría, dominios separados (`wires/proposal/v1`, `wires/audit/v1`), orden de claves por code units (no `localeCompare`), rechazo de `undefined`/`NaN`/`Infinity`/`-0`/no finitos, normalización NFC y montos como enteros de unidades menores o decimales string.
2. `HASH_VERSION = "v1"` y hashing `sha256("v1:" + canonicalJson)`, con la versión **en el preimage y en una columna `hash_version`** (no en el texto del hash, por las CHECKs de F-04). La compuerta compara solo hashes de la misma versión.
3. Vectores dorados versionados (`packages/core/tests/golden/hash-vectors.v1.json`) que fallen si cambia un byte de la especificación, y un test que lea la columna de versión.
4. Regla de cambio: pasar a `v2` exige ADR, nueva especificación y decisión escrita sobre aprobaciones pendientes (se invalidan y se reaprueban; nunca se reinterpretan). Un bump de Node no puede cambiar v1: el test de vectores corre también en la matriz de determinismo (`TZ`/`LANG`) propuesta en el informe 11.

**P3 · Política de compatibilidad de schemas.**
- Declarar `ProposalContentSchema` congelado: cualquier cambio es un cambio de hash (P2).
- Agregar `schemaVersion` a todo payload persistido o emitido por MCP/consola, o una columna equivalente cuando el payload vive en `jsonb`.
- Regla para 0.x: un cambio incompatible sube el minor (o el major) del paquete afectado, se documenta en el changelog y deja una nota de migración; dentro del mismo campo, campos nuevos solo si el lector se actualiza primero o si el schema de borde deja de ser `.strict()` (mantener estricto el parseo de entrada del hash).
- Corpus de compatibilidad: fixtures JSON de versiones viejas de cada schema que sigan parseando en la suite.

**P4 · Política de lockfile.**
Commitear `pnpm-lock.yaml` en el primer commit (hoy existe en disco y CI ya depende de él). Fijar `pnpm@10.33.4` vía `packageManager` (ya está) y usar `--frozen-lockfile` siempre. Pins exactos para dependencias `0.x` (SDK de Hacienda, MCP, parser), una sola major de `zod`, bumps con tests obligatorios y `pnpm audit` en CI (el informe 24 detalla la política). Nunca editar el lockfile a mano.

**P5 · Changesets: opcional, y hoy no hace falta.**
No agregarlo todavía: con paquetes privados y sin publicación, changesets es ceremonia sin beneficio. Si más adelante se necesita un historial de versiones por paquete, configurar `privatePackages` para versionar (pero no taggear) paquetes privados, un grupo `fixed` que mantenga los ocho en la misma versión, `access: restricted` y `baseBranch: main`; verificar las claves exactas contra la versión de changesets que se instale. Alternativa más liviana y suficiente: un `CHANGELOG.md` en la raíz con sección "Unreleased", tags `v0.x.y` y la versión replicada a los manifiestos con un script.

**P6 · Qué se publica: nada, y si algún día se publica, checklist previo.**
Antes de quitar `private` a cualquier paquete: build real a `dist` (tsc o equivalente), `files` acotado, `exports` a `dist`, `publishConfig` (`access: restricted` o `public`), `license`/`engines`/`repository` por paquete, `LICENSE` en disco, `npm pack --dry-run` revisado, provenance desde CI y una versión tagueada. Ningún paquete de dominio debe depender de una app (la dirección ya está documentada en el README).

**P7 · Checklist mínimo de release.**
`docs/wires/release.md` con: tests y typecheck verdes; lockfile commiteado; vectores de hash v1 sin cambios; `CHANGELOG` actualizado; tag `v0.x.y` anotado; `LICENSE` presente; y verificación post-release (clon limpio + `pnpm install --frozen-lockfile && pnpm test`). Mientras nada se publique, "release" significa tag + changelog, no npm.

## Qué no verifiqué

- No ejecuté `pnpm install`, `pnpm pack`, `pnpm test` ni `pnpm typecheck`: la tarea prohíbe instalar dependencias y no edité nada. No sé si el lockfile en disco coincide exactamente con los manifiestos actuales.
- No consulté el registry de npm para saber si `@wires` o los nombres de los paquetes están tomados o a nombre de quién está el scope.
- No revisé la configuración de GitHub (branch protection, releases, permisos de Actions) ni el remoto: el repo local no tiene commits ni tags.
- No inspeccioné `node_modules` ni el árbol transitivo completo del lockfile; las versiones resueltas citadas salen del texto de `pnpm-lock.yaml`.
- No probé el round-trip `jsonb` ↔ TS de los schemas persistidos; los informes 16 y 22 lo analizan a nivel estático.
- No verifiqué el comportamiento de changesets con paquetes privados contra una instalación real (no está instalado); la recomendación de configuración es de lectura.
- No revisé el estado legal de las licencias de las dependencias ni si el proyecto planea publicarse como repo público.
- No definí el contenido exacto de los vectores dorados: es una propuesta de proceso, no un artefacto generado.
