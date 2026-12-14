# 24 · Dependencias y cadena de suministro

- **Fecha de lectura:** 13 dic 2026
- **Alcance:** manifiestos y configuración de `wires` (solo lectura); versiones y licencias consultadas en npm Registry y OSV; el lockfile de Quimera se usó como referencia de cómo se fijó hoy el stack compartido.
- **Restricción respetada:** no se instaló nada, no se generó lockfile, no se editó código ni configuración. El único archivo escrito es este informe.

## Contexto

`wires` es un monorepo pnpm (workspace con `packages/*` y `apps/*`) que todavía está en esqueleto: no hay `apps/`, no hay `node_modules/`, no hay lockfile y el repositorio git no tiene commits. Lo declarado hoy es:

| Archivo | Dependencias declaradas |
| --- | --- |
| `package.json` (raíz) | dev: `@types/node ^22.19.1`, `tsx ^4.20.6`, `typescript ^5.9.3`, `vitest ^3.2.4`; `engines.node >=22`; `packageManager pnpm@10.33.4` |
| `packages/core/package.json` (`@wires/core`) | runtime: `zod ^4.6.7` (única) |
| `packages/approval-gate/package.json` (`@wires/approval-gate`) | runtime: `@wires/core workspace:*`, `zod ^4.6.7` |

El SDK de Hacienda y el SDK de MCP **no están declarados todavía en `wires`**, aunque el spec los necesita (R2/R6/R8, Mensaje Receptor y `wires-mcp`). En Quimera, el repo de referencia, hoy están así: `@dojocoding/hacienda-sdk` **fijado exacto en `0.13.0`**, `@modelcontextprotocol/sdk ^1.22.0` (resuelto a `1.32.2`), `zod 4.6.7` y `vitest 3.2.7` según `pnpm-lock.yaml`.

## Hallazgos

### 1. No hay lockfile

- No existe `pnpm-lock.yaml` en `wires` (búsqueda recursiva de `*lock*`: sin resultados) y `.gitignore` no lo excluye, así que es una omisión, no una decisión.
- Sin lockfile no hay instalación reproducible, no corre `pnpm install --frozen-lockfile` y `pnpm audit` no tiene árbol que auditar.
- En esta máquina `pnpm` no está instalado (solo Node v24.22.3), así que tampoco se puede generar/auditar aquí sin instalarlo (prohibido en esta tarea).

### 2. Versiones: declaradas vs. actuales en npm

| Paquete | Declarado en `wires` | Último en npm | Referencia Quimera |
| --- | --- | --- | --- |
| `@dojocoding/hacienda-sdk` | **sin declarar** | `0.16.3` | `0.13.0` exacto |
| `@modelcontextprotocol/sdk` | **sin declarar** | `1.32.2` | `^1.22.0` → `1.32.2` |
| `zod` | `^4.6.7` | `4.6.7` | `4.6.7` |
| `vitest` | `^3.2.4` | `5.1.2` | `3.2.7` |

`zod` ya está en la última versión. `vitest` está dos majors atrás. Todo lo demás usa caret: con paquetes `0.x` (el SDK de Hacienda), el caret permite saltos de minor que por convención semver pueden ser rompientes.

### 3. Qué cambia entre `hacienda-sdk` 0.13.0 y 0.16.3

Comparación de metadata publicada en el registry (no del código):

| Aspecto | 0.13.0 | 0.16.3 |
| --- | --- | --- |
| `engines.node` | `>=22` | `>=22.12` |
| `zod` | `^4.6.5` | `^4.6.7` |
| `xadesjs` | `^2.6.8` | `^3.1.0` (major) |
| `xmldsigjs` | `^2.8.8` | `^3.1.0` (major) |
| `xmllint-wasm` | `^5.3.0` | `^5.3.0` |
| `node-forge` | dependencia dura `^1.4.0` | **peer opcional** `^1.4.4` |
| `xpath` / `fast-xml-parser` / `smol-toml` | `^0.0.34` / `^5.11.2` / `^1.9.0` | `^0.0.35` / `^5.12.0` / `^1.9.1` |
| `hacienda-shared` | `0.13.0` | `0.16.3` |
| Licencia | MIT | MIT |

Riesgo de semver: al ser `0.x`, cada minor puede romper API. El spec depende de nombres concretos (`verifySignedDocumentXml`, `buildMensajeReceptorXml`, `getComprobante`, `extractRejectionReason`, `checkBusinessDayDeadline`, `addBusinessDays`, `getObservedHolidaysForYear`); no hay garantía de que sigan igual en `0.16.3`. Además, `engines` sube a `>=22.12` mientras la raíz de `wires` declara `>=22`.

### 4. Auditoría de vulnerabilidades (spot check OSV)

Consulta puntual por versión exacta contra `api.osv.dev` (no es `pnpm audit`; ver "Qué no verifiqué"):

- `vitest@3.2.4`: **afectado** por `GHSA-5xrq-8626-4rwp` (crítica; "arbitrary file can be read and executed" con el UI server; corregida en `3.2.6`) y `GHSA-82fw-gwwq-j7x9` (moderada; path traversal de `@vitest/mocker`; corregida en `4.1.11`, sin fix dentro de 3.x según los rangos publicados).
- `@modelcontextprotocol/sdk@1.32.2`, `@dojocoding/hacienda-sdk@0.13.0` y `@0.16.3`, `zod@4.6.7`, `typescript@5.9.3`, `tsx@4.20.6`, `@types/node@22.19.1`: sin avisos conocidos en OSV a la fecha.

### 5. Licencias

Directas, todas MIT: `@dojocoding/hacienda-sdk`, `@modelcontextprotocol/sdk`, `zod`, `vitest`.

Transitivas que hay que revisar al sumar el SDK de Hacienda (consultadas en registry):

- `smol-toml`: **BSD-3-Clause** (requiere conservar copyright/aviso).
- `node-forge`: **BSD-3-Clause OR GPL-2.0** → elegir BSD-3-Clause; nunca redistribuir bajo la opción GPL.
- `xmllint-wasm`: MIT (WASM port de libxml2), `xadesjs`/`xmldsigjs`: MIT, `@xmldom/xmldom`: MIT, `fast-xml-parser`: MIT, `xpath`: MIT, `@dojocoding/hacienda-shared`: MIT.

### 6. Entorno

No se puede ejecutar `pnpm install`, `pnpm audit` ni las pruebas en esta máquina: falta `pnpm`, no hay `node_modules` y no hay lockfile.

## Riesgos

1. **Sin lockfile:** el árbol cambia entre máquinas y fechas ("funciona en mi máquina"), los builds no son reproducibles y no hay auditoría posible ni en local ni en CI.
2. **SDK `0.x` con caret:** un bump de minor puede romper las funciones que el spec reusa, subir el requisito de Node o cambiar dependencias criptográficas (xadesjs/xmldsigjs ya saltaron de major entre 0.13 y 0.16).
3. **vitest 3.x:** la advisory moderada no tiene fix en esa major y la crítica depende de que la resolución quede en `>=3.2.6`; sin lockfile no se sabe qué versión se instala.
4. **Duplicación de zod:** si algún paquete arrastra zod 3 además de zod 4, aparecen dos copias y fallan comparaciones `instanceof`/`ZodError` entre ellas. MCP SDK acepta `^3.25 || ^4.0` como peer; el SDK de Hacienda usa 4. Hay que fijar un único major.
5. **Blast radius del SDK de Hacienda:** trae WASM de libxml2 (`xmllint-wasm`) y criptografía XML (`xadesjs`, `xmldsigjs`, `node-forge`): más superficie de cadena de suministro que cualquier otra dependencia del proyecto; merece pin exacto e integridad en lockfile.
6. **MCP SDK pesado:** arrastra `express`, `hono`, `ajv`, `jose`, `cors`, `eventsource`, `pkce-challenge`, etc. No debe terminar dentro del paquete de dominio.
7. **Licencia GPL de `node-forge`:** si se elige esa opción accidentalmente, contamina la distribución del proyecto (MIT).
8. **Sin CI de auditoría:** `wires` no tiene `.github/workflows`, así que nada bloquea un PR con una dependencia vulnerable.
9. **Desalineación de engines:** raíz `>=22` vs SDK `>=22.12` (y vitest 5 exige `^22.12 || ^24 || >=26`).

## Propuestas

1. **Lockfile primero:** correr una vez `pnpm install` con `pnpm@10.33.4`, commitear `pnpm-lock.yaml` y usar `pnpm install --frozen-lockfile` en CI y en cada máquina.
2. **Política de versiones:** pin exacto para `0.x` (p. ej. `"@dojocoding/hacienda-sdk": "0.16.3"`), caret solo para 1.x+ estables; un solo major de `zod` (4.x) en todo el workspace; decidir conscientemente el major de `vitest` (5.x actual, o como mínimo `>=3.2.6` asumiendo la advisory moderada).
3. **Contrato antes del bump:** un test que importe exactamente las funciones del SDK que usa el spec y las corra contra XML fixture; así un cambio de versión falla en CI con nombre y apellido en vez de en producción. Probar `0.16.3` en una rama antes de adoptarlo.
4. **CI de cadena de suministro:** `pnpm audit --audit-level=high` (full y `--prod`), `osv-scanner` sobre el lockfile y verificación de licencias con allowlist (MIT, ISC, BSD-2/3, Apache-2.0; bloquear GPL/AGPL en artefactos distribuidos).
5. **`@wires/core` minimalista:** mantener `zod` como única dependencia runtime. No debe tener `@dojocoding/hacienda-sdk`, `@modelcontextprotocol/sdk`, driver de Postgres (`pg`/`postgres`), framework HTTP (`express`/`hono`), `dotenv`, logger ni `vitest`/`tsx`/`typescript`/`@types/node` como dependencias (estas últimas van en la raíz como dev). El SDK de Hacienda pertenece a `packages/wires-core` (reglas R1–R8) o a un adapter; el SDK de MCP, a `apps/wires-mcp`.
6. **Alinear `engines.node`** con la dependencia más estricta que se adopte (`>=22.12` si entra el SDK 0.16.x o vitest 5).
7. **Renovate/Dependabot** con grouping, rangos limitados a patch/minor según la política y PR obligatorio con tests para todo bump de `0.x`.

## Qué no verifiqué

- **No corrí `pnpm audit` ni `pnpm install`:** no hay lockfile, `node_modules` ni pnpm en la máquina; no generé el lockfile (prohibido).
- **No leí el changelog ni el código de `hacienda-sdk` 0.13.0 → 0.16.3:** no sé si las funciones exportadas que usa el spec cambiaron de firma o desaparecieron; solo comparé metadata del registry.
- **No inspeccioné el árbol transitivo completo:** licencias y vulnerabilidades se verificaron para los paquetes listados, no para cada dependencia de cada dependencia.
- **OSV se consultó por versión exacta**, no sobre el árbol real (que no existe sin lockfile); un resultado "sin avisos" no cubre versiones distintas que resuelva el futuro lockfile.
- **No verifiqué notices de terceros** ni el cumplimiento formal de licencias (solo el campo `license` del registry).
- **No ejecuté tests, typecheck ni build:** no hay dependencias instaladas.
- **No revisé `apps/*`** porque todavía no existen en el repo.
- **No verifiqué el tenant de UiPath ni el conector de Gmail:** queda fuera de este tema.
