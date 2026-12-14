# 31 · Cadena de suministro: dependencias, lockfile, SDKs, advisories y licencias

- **Fecha de lectura:** 14 dic 2026
- **Repo:** `C:\Users\solan\Documents\Personal\Hacks\wires`
- **Alcance:** manifiestos de los 9 paquetes del workspace, `pnpm-lock.yaml`, árbol `node_modules` ya instalado, SDK de MCP, SDK de Hacienda (ausente), advisories npm consultados en OSV y licencias del árbol instalado.
- **Restricción respetada:** solo lectura. No instalé nada, no corrí `pnpm install` ni `pnpm audit`, no toqué git. El único archivo escrito es este informe.

## Contexto

`wires` es un monorepo pnpm (`pnpm-workspace.yaml:1-3`, con `packages/*` y `apps/*`), privado, con licencia MIT declarada en `package.json:6`. Tiene 9 manifiestos y un `pnpm-lock.yaml` en formato 9.0 (`pnpm-lock.yaml:1`). La raíz fija `packageManager: pnpm@10.33.4` y `engines.node >=22` (`package.json:12-15`); el árbol instalado confirma `pnpm@10.33.4` (`node_modules/.modules.yaml:459`).

En esta máquina hay Node `v24.22.3` y corepack `0.36.0`, pero `pnpm` no está en el PATH. El árbol de dependencias ya está instalado (`node_modules/.pnpm`, 153 paquetes contables) y no hay CI: ni `.github/`, ni workflows, ni ningún YAML de pipeline en el repo.

El stack runtime real hoy es chico: `zod` y `fast-xml-parser` en paquetes de dominio, `@modelcontextprotocol/sdk` solo en `apps/wires-mcp`, y el SDK de Hacienda **no está declarado**. `@wires/fiscal-outbox` y `@wires/pad-bridge` solo usan builtins de Node.

## Hallazgos con evidencia

### 1. Dependencias declaradas y versiones resueltas

Versiones tomadas de los manifiestos y de `pnpm-lock.yaml`; "último" consultado en el registry de npm el 14 dic 2026; advisories, en OSV.

| Paquete | Declarado en wires | Resuelto/instalado | Último en npm | Licencia | OSV |
| --- | --- | --- | --- | --- | --- |
| `@modelcontextprotocol/sdk` | `^1.32.2` (`apps/wires-mcp/package.json:11`) | `1.32.2` (`pnpm-lock.yaml:50-52`) | `1.32.2` | MIT | sin avisos |
| `fast-xml-parser` | `^5.2.5` (`packages/wires-core/package.json:20`) | `5.12.1` (`pnpm-lock.yaml:98-100`) | `5.12.1` | MIT | sin avisos |
| `zod` | `^4.6.7` (`packages/core/package.json:18`, `packages/approval-gate/package.json:19`, `packages/wires-core/package.json:21`) | `4.6.7` | `4.6.7` | MIT | sin avisos |
| `vitest` | `^3.2.4` (`package.json:31`) | `3.2.7` (`pnpm-lock.yaml:20-22`) | `5.1.2` | MIT | **3 advisories** (ver §5) |
| `typescript` | `^5.9.3` (`package.json:30`) | `5.9.3` | `7.0.2` | Apache-2.0 | sin avisos |
| `tsx` | `^4.20.6` (`package.json:29`) | `4.23.16` | `4.23.16` | MIT | sin avisos |
| `@types/node` | `^22.19.1` (`package.json:28`) | `22.20.8` (`pnpm-lock.yaml:11-13`) | `26.6.12` | MIT | sin avisos |
| `@dojocoding/hacienda-sdk` | **no declarado** | **no instalado** | `0.16.3` | MIT | sin avisos en `0.13.0` ni `0.16.3` |

No hay `overrides`, `patchedDependencies` ni catálogos: el grep sobre `pnpm-lock.yaml` no encontró esas claves. El lockfile sí usa `autoInstallPeers: true` (`pnpm-lock.yaml:3-5`).

### 2. Lockfile

- Existe, es v9.0 y no está en `.gitignore` (`.gitignore:1-18` solo ignora `node_modules/`, `dist/`, `coverage/`, secretos y datos reales de facturas).
- Tiene importers para los 9 manifiestos (`pnpm-lock.yaml:7-103`), lo que coincide con los 9 `package.json` del workspace.
- Contiene 203 entradas únicas `nombre@versión` normalizadas (incluye binarios opcionales por plataforma de esbuild/rollup) y las 203 tienen `integrity: sha512-...`.
- No pude verificar si está commiteado: no toqué git. Solo confirmé que está presente en el árbol y que no está ignorado.
- No hay `.npmrc`: no hay `save-exact`, `engine-strict` ni registry alternativo configurado.

### 3. SDK de MCP

- Se declara **solo** en `apps/wires-mcp/package.json:11` como `^1.32.2`; el lockfile lo resuelve a `1.32.2` (`pnpm-lock.yaml:50-52`) y esa es también la última versión publicada: no hay drift hoy.
- Es MIT, `engines.node >=18`, y OSV no reporta advisories para `1.32.2`.
- Arrastra un stack HTTP completo aunque el servidor use solo stdio: `express@5.3.0`, `hono@4.13.26`, `ajv@8.20.0`, `jose@6.3.1`, `cors`, `eventsource`, `pkce-challenge`, etc. (`pnpm-lock.yaml:1148-1166`). El código importa únicamente `server/index.js`, `server/stdio.js` y `types.js` (`apps/wires-mcp/src/server.ts:1-6`).
- Ningún paquete de dominio declara el SDK: la frontera se respeta hoy.
- Las licencias de su subárbol instalado son todas permisivas (MIT, ISC, BSD-2-Clause, BSD-3-Clause); no hay copyleft.

### 4. SDK de Hacienda

- **No está declarado en ningún manifest de `wires`, no aparece en el lockfile y no está instalado.** La búsqueda de `dojocoding|hacienda-sdk` en el repo solo devuelve informes anteriores, nunca código ni configuración.
- La última versión es `0.16.3` (MIT, `engines.node >=22.12`). OSV no reporta avisos para `0.13.0` ni para `0.16.3`.
- Quimera, el repo de referencia, lo fija **exacto en `0.13.0`** en cinco manifests (`apps/demo-pos`, `packages/factura-ci`, `packages/fiscal-outbox`, `packages/data-exodus`, `packages/cr-api-passport` no lo usa).
- Consecuencia real: R2 (firma) y R6 (estado en Hacienda) corren contra adaptadores falsos del runtime offline (`packages/wires-core/src/offline-runtime.ts:103-115`). Los puertos existen (`packages/wires-core/src/ports.ts:8-16`), pero el adaptador real no. `docs/wires/seguridad.md:90` lo marca como "Diseñado".
- Si se adopta, `0.16.3` trae criptografía XML y WASM (`xadesjs`, `xmldsigjs`, `xmllint-wasm`, `node-forge` como peer opcional, `smol-toml`): es la dependencia de mayor superficie de la cadena. Licencias indicativas de sus transitivas (últimas en npm, no las que resolvería el lockfile futuro): `smol-toml` BSD-3-Clause, `node-forge` BSD-3-Clause OR GPL-2.0, el resto MIT.

### 5. Advisories conocidos

Consulta OSV por versión exacta sobre las 203 entradas del lockfile. Solo tres paquetes resultaron afectados:

| GHSA | Alias | Paquete afectado | Qué permite | Corregido en |
| --- | --- | --- | --- | --- |
| `GHSA-82fw-gwwq-j7x9` | CVE-2026-84373 | `vitest@3.2.7`, `@vitest/mocker@3.2.7` | path traversal / lectura arbitraria de archivos vía WebSocket del dev server | `4.1.11` (y `5.0.0-rc.2`) |
| `GHSA-qxg6-89mg-rqv8` | CVE-2026-112949 | `@vitest/mocker@3.2.7` | inyección de código por registro de mocks sin autenticación | `4.1.12` (y `5.0.3`) |
| `GHSA-5gmw-xhrv-c9v3` | CVE-2026-104848 | `tinypool@1.1.1` | prototype pollution → RCE en opciones de worker | `2.1.1` |
| `GHSA-85c8-ppgw-ccpr` | CVE-2026-104849 | `tinypool@1.1.1` | prototype pollution → RCE en opciones de `run()` | `2.1.2` |

Los cuatro son de desarrollo: `vitest` es devDependency de la raíz (`package.json:20-22`) y `@vitest/mocker`/`tinypool` son transitivas de `vitest` (`pnpm-lock.yaml:1880-1901`). No hay advisories en el camino runtime de `wires-mcp` ni de los paquetes de dominio. Verifiqué además que `vitest@5.1.2`, `@vitest/mocker@5.1.2`, `tinypool@2.1.2` y `vite@7.3.8` no tienen avisos en OSV hoy; igual hay que re-escanear el árbol nuevo después de actualizar, porque las versiones resueltas cambian.

### 6. Licencias

Barrido de los 153 paquetes instalados en `node_modules/.pnpm`:

- MIT: 138
- ISC: 9
- BSD-3-Clause: 3
- Apache-2.0: 2
- BSD-2-Clause: 1

No hay GPL, AGPL ni licencias no permisivas en el árbol instalado. Las excepciones a MIT son, entre otras, `typescript` (Apache-2.0), `qs` y `fast-uri` (BSD-3-Clause), `json-schema-typed` (BSD-2-Clause) y `zod-to-json-schema` (ISC).

Sin embargo, la raíz declara `"license": "MIT"` (`package.json:6`) y **no hay archivo LICENSE ni avisos de terceros**: el glob `LICENSE*` no devuelve nada y el README no los menciona. Apache-2.0, BSD e ISC exigen conservar textos y avisos si se distribuyen artefactos.

### 7. Runtime y engines

- La raíz declara `engines.node >=22` (`package.json:12-14`), pero esta máquina corre Node 24.22.3 y los tipos instalados son de Node 22 (`@types/node@22.20.8`, `pnpm-lock.yaml:11-13`).
- `vitest@5.1.2` exige `^22.12.0 || ^24.0.0 || >=26.0.0` y `@dojocoding/hacienda-sdk@0.16.3`, `>=22.12`. El `>=22` actual queda corto si entra cualquiera de los dos.
- `typescript@5.9.3` contra `7.0.2` último es un salto de major de tooling, no un problema de seguridad, pero conviene decidirlo antes de un release.

### 8. Controles de CI y de instalación

- No hay CI ni automatización: nada fuerza `--frozen-lockfile`, nada corre `pnpm audit` y nada bloquea un PR con una dependencia vulnerable.
- `node_modules/.modules.yaml:460` muestra `pendingBuilds: []`: pnpm 10 no tiene scripts de instalación pendientes de aprobar en este árbol. Es un control positivo del default de pnpm 10, aunque no hay una allowlist explícita (`onlyBuiltDependencies`) en la configuración.

## Riesgos

1. **Lockfile sin enforcement:** el lockfile existe, pero sin CI que corra `pnpm install --frozen-lockfile` dos máquinas pueden resolver distinto (o alguien puede actualizarlo sin revisión). La reproducibilidad hoy depende de la disciplina, no de un gate.
2. **Advisories de desarrollo en `vitest`/`tinypool`:** path traversal, inyección de código y gadgets de RCE. No afectan al runtime desplegado, pero sí a la máquina de desarrollo o CI que corre el dev server o procesa fixtures no confiables.
3. **SDK de Hacienda ausente:** cuando se agregue, entra la cadena criptográfica más pesada del proyecto, en versión `0.x` (semver sin garantía de compatibilidad) y con un salto de engines. Si se elige `0.13.0` por copiar de Quimera, se queda fuera de las correcciones de `0.16.3`; si se elige `0.16.3`, hay que probar la API que usa el spec.
4. **Superficie del SDK de MCP:** un servidor stdio arrastra `express`, `hono`, `cors`, `jose`, `ajv` por ser dependencias duras del SDK. Hoy está contenido en `apps/wires-mcp`; si alguien lo importa desde un paquete de dominio, esa superficie se propaga.
5. **Licencias sin evidencia:** el repo se declara MIT pero no incluye LICENSE ni notices; una distribución futura (aunque sea del paquete compilado) queda incompleta.
6. **Desalineación de Node:** `>=22` vs `>=22.12` que exigen las versiones nuevas, y `@types/node` de 22 contra un Node 24 local.
7. **Sin SBOM ni provenance:** no hay inventario generado ni verificación de firmas/attestations del registry; la integridad depende solo de los hashes del lockfile.
8. **Sin allowlist de scripts de instalación:** hoy `pendingBuilds` está vacío, pero cualquier dependencia nueva con `postinstall` queda sin una política explícita de aprobación.

## Propuestas

### Antes del release (P0)

1. **Lockfile como contrato:** asegurar que `pnpm-lock.yaml` está commiteado, agregar CI con `pnpm install --frozen-lockfile` y prohibir instalar sin él. Hoy no hay CI.
2. **Actualizar `vitest`:** subir a `5.1.2` (o, como mínimo, a `4.1.12`, que corrige `@vitest/mocker`) y volver a correr el escaneo OSV sobre el nuevo lockfile. Verificar que los tests sigan pasando: es un salto de major.
3. **Alinear engines:** pasar a `>=22.12` si se adopta `vitest` 5 o `hacienda-sdk` 0.16.x; decidir si `@types/node` sigue la versión mínima (22) o la de desarrollo (24/26).
4. **Licencias completas:** agregar `LICENSE` MIT en la raíz y un archivo de notices de terceros (o generarlo con `pnpm licenses list`); sumar un chequeo de licencias con allowlist (MIT, ISC, BSD-2/3, Apache-2.0) que bloquee copyleft en artefactos distribuidos.
5. **Declarar el SDK de Hacienda con pin exacto** cuando se integre: `"@dojocoding/hacienda-sdk": "0.16.3"` (o la versión que se pruebe), nunca caret en `0.x`, y dentro de un adapter/`wires-core`, jamás en `@wires/core`. Antes, decidir conscientemente entre `0.13.0` (lo que hoy usa Quimera) y `0.16.3` (último).
6. **Gate de cadena de suministro en CI:** `pnpm audit --audit-level=high` (full y `--prod`), escaneo OSV sobre el lockfile, chequeo de licencias y Dependabot/Renovate con PR obligatorio y tests para todo bump de `0.x`.

### Después del release (P1)

7. **Mantener el SDK de MCP aislado** en `apps/wires-mcp`; no agregarlo a `packages/*`. Fijar una política de versiones (caret en `1.x` es defendible, pero el lockfile manda).
8. **Endurecer la instalación:** `.npmrc` con `engine-strict=true` (o `use-node-version`) y `pnpm.onlyBuiltDependencies` con allowlist explícita para scripts de instalación.
9. **SBOM y provenance:** generar un SBOM CycloneDX por release y, si algún día se publica, usar provenance/attestations de npm.
10. **Revisar TypeScript 7** en una rama aparte; no mezclar ese salto con el release de seguridad.

## Qué no verifiqué

- **No corrí `pnpm audit`:** `pnpm` no está en PATH y `corepack` podría descargarlo (eso sería una instalación, prohibida en esta tarea). Usé consultas OSV por versión exacta sobre las 203 entradas del lockfile.
- **No corrí `pnpm install --frozen-lockfile`, ni tests, ni typecheck, ni build:** no quería modificar el árbol instalado ni cachés, y no hay pnpm disponible.
- **No toqué git:** no sé si `pnpm-lock.yaml` está commiteado, si hay ramas/PRs abiertos ni el estado del índice.
- **OSV por versión exacta, no un scanner sobre el árbol:** no verifiqué avisos que no estén en OSV, ni bases propietarias, ni la severidad CVSS completa (cité vectores e IDs).
- **Licencias:** solo miré el campo `license` de los 153 paquetes instalados en Windows. No leí los textos completos ni los archivos NOTICE, no cubrí los binarios opcionales por plataforma que no se instalan acá, ni las transitivas exactas que resolvería el SDK de Hacienda (no está instalado).
- **Compatibilidad del SDK de Hacienda:** no comparé el código ni la API de `0.13.0` contra `0.16.3`; solo metadata del registry.
- **Provenance y firmas:** no verifiqué attestations de npm ni la cadena de firma del registry.
- **Cadenas que no son npm:** UiPath, Power Automate, Gmail, Hacienda y el tenant quedan fuera de este tema y no los revisé.
