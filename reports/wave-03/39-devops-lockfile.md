# Reproducibilidad: lockfile, packageManager, engines e instalación frozen

Fecha: 14 dic 2026 · Repo: `wires` · Subagente DevOps de solo lectura (sin instalar nada, sin tocar git)

## Contexto

`wires` es un monorepo pnpm (`pnpm-workspace.yaml` lista `packages/*` y `apps/*`) con 9 proyectos: la raíz, 4 paquetes (`core`, `approval-gate`, `wires-core`, `fiscal-outbox`) y 4 apps (`wires-agent`, `wires-console`, `wires-mcp`, `wires-pad-bridge`).

La cadena de herramientas está declarada solo en la raíz: `engines.node >= 22` y `packageManager: pnpm@10.33.4` (`package.json:12-15`). El lockfile `pnpm-lock.yaml` está versionado, en formato `9.0`, con `settings.autoInstallPeers: true` y `excludeLinksFromLockfile: false` (líneas 1-5). El único workflow de CI (`.github/workflows/ci.yml`) tiene 4 jobs: `verify` (Ubuntu: typecheck + tests), `audit`, `secret-scan` y `windows-pad` (Windows: install + typecheck); los tres que instalan usan `pnpm install --frozen-lockfile`.

No existen `.npmrc`, `.nvmrc`, `.node-version`, `.tool-versions`, `.gitattributes`, `pnpmfile.cjs`, Dependabot ni Renovate. La única mención de entorno en la documentación es `README.md:39` ("Requiere Node.js 22+ y pnpm 10 (`corepack enable`)").

## Evidencia recolectada (solo lectura)

- `git ls-files pnpm-lock.yaml package.json pnpm-workspace.yaml .github/workflows/ci.yml` → los cuatro están versionados. `node_modules/` está en `.gitignore` (línea 1) y el lockfile no está ignorado.
- SHA-256 de `pnpm-lock.yaml` == SHA-256 de `node_modules/.pnpm/lock.yaml` (`2D6C64CD509F3DCF9900998D5276D6905C043A09CD3DAFE557D651378C4930B7`): la instalación local corresponde exactamente al lockfile commiteado.
- `node_modules/.modules.yaml`: `packageManager: pnpm@10.33.4` (línea 459), `nodeLinker: isolated`, `pendingBuilds: []`, store en `C:\Users\solan\AppData\Local\pnpm\store\v10` (519-520).
- En esta máquina (Windows): `node --version` → `v24.22.3`; `corepack --version` → `0.36.0`; `pnpm --version` → no está en PATH (`CommandNotFoundException`).
- `pnpm-lock.yaml`: 1935 líneas; 203 entradas en `packages` con `resolution` + `integrity`; 0 `requiresBuild: true`; 0 referencias `tarball:`, `git+` o `file:`; los únicos `link:` son dependencias `workspace:*`.
- Los 9 importers del lockfile (`.` + 4 apps + 4 packages, `pnpm-lock.yaml:7-104`) coinciden 1:1 con los 9 `package.json`; `apps/wires-pad-bridge` aparece como `{}` porque no tiene dependencias (línea 63). Los specifiers de la raíz coinciden: `@types/node ^22.19.1 → 22.20.8`, `tsx ^4.20.6 → 4.23.16`, `typescript ^5.9.3 → 5.9.3`, `vitest ^3.2.4 → 3.2.7`.
- `git config --get core.autocrlf` → `true`; no hay `.gitattributes`; el lockfile en disco está en LF (1935 LF, 0 CRLF).

## Hallazgos

1. **Lockfile versionado y en sync con todos los manifests.** Está trackeado por git y su copia instalada localmente es byte-idéntica (`node_modules/.pnpm/lock.yaml`). Los 9 importers cubren los 9 proyectos y los specifiers coinciden uno a uno. No hay dependencias por tarball, git o archivo: todo lo externo viene del registry por defecto con hash de integridad, así que un mirror distinto no puede cambiar el contenido sin que falle la verificación.

2. **Una sola fuente de verdad para la versión de pnpm.** `packageManager: pnpm@10.33.4` (`package.json:15`) no se duplica en el YAML: `pnpm/action-setup@v4` se invoca sin `version:` (`ci.yml:37-38, 66-67, 116-117`) y la lee de ahí, como documenta el comentario del propio workflow (`ci.yml:7-9`). La instalación local también se hizo con esa versión (`node_modules/.modules.yaml:459`).

3. **La instalación de CI es frozen en los tres jobs que instalan.** `pnpm install --frozen-lockfile` en `ci.yml:46-47` (verify), `75-76` (audit) y `125-126` (windows-pad). Si el lockfile falta o no coincide con los manifests, el job falla en vez de resolver versiones nuevas. El cache de pnpm (`cache: pnpm` en setup-node) acelera pero no altera el resultado, porque la verificación de integridad viene del lockfile.

4. **`engines` es laxo y no se hace cumplir.** `engines.node >= 22` (`package.json:12-14`) no tiene techo ni versión exacta, y no hay `engine-strict` (no existe `.npmrc`) ni `devEngines`. En la práctica queda como documentación: nada en el repo rechaza una versión de Node fuera de rango al instalar (esto es inferencia de configuración, no lo probé ejecutando). El README además dice "pnpm 10" (`README.md:39`) en vez de la versión exacta que fija `packageManager`.

5. **Hay deriva real entre la máquina de desarrollo y CI.** Esta máquina corre Node `v24.22.3` mientras CI fija `node-version: 22` (`ci.yml:43, 72, 122`); CI prueba 22 en Ubuntu y 22 en Windows, pero nadie prueba 24. Tampoco hay `pnpm` en PATH acá: se depende de `corepack` (0.36.0) para obtener la versión fijada, y la primera vez eso puede requerir red. A eso se suma la deriva esperable por sistema operativo: el lockfile contiene binarios opcionales para todas las plataformas (esbuild, rollup, fsevents) y cada máquina instala solo los suyos (`skipped` en `.modules.yaml:467-518`), aunque el lockfile sea el mismo.

6. **Parte del pipeline no es reproducible por diseño.** Los runners son `ubuntu-latest` / `windows-latest` (`ci.yml:26, 58, 87, 108`), las actions se referencian por tag mayor mutable (`actions/checkout@v4`, `pnpm/action-setup@v4`, `actions/setup-node@v4`, `gitleaks/gitleaks-action@v2`) y `node-version: 22` resuelve el último 22.x al momento de correr, no un patch fijo. El job `audit` corre `pnpm audit --audit-level=high` (`ci.yml:80-82`) contra la base de avisos viva del registry: el mismo commit puede pasar hoy y fallar mañana sin que cambie una línea de código.

7. **Aprobación de build scripts de pnpm 10 sin configurar.** No hay `onlyBuiltDependencies` ni equivalente en `pnpm-workspace.yaml` (solo 3 líneas) ni en `package.json`, y `pendingBuilds` está vacío. Hoy no hay ningún paquete con `requiresBuild: true`, así que no hay impacto; pero si mañana entra una dependencia con `postinstall` (por ejemplo un módulo nativo), pnpm 10 lo bloquea por defecto y el install termina "bien" sin haber compilado nada.

8. **No hay política escrita ni automatización de actualización de dependencias.** No hay Dependabot, Renovate ni un documento que diga cómo se actualiza el lockfile; `docs/wires/` no cubre instalación ni entorno (solo `README.md:37-48`). Las versiones en los manifests son rangos con caret, así que el "pin" real es el lockfile: regenerarlo (a mano o con `pnpm update`) es la única palanca de cambio.

9. **El bloque `settings` del lockfile es parte del estado reproducible.** `autoInstallPeers: true` y `excludeLinksFromLockfile: false` (líneas 3-5) dependen de la versión y configuración de pnpm. Con el pin actual no hay sorpresa, pero un `pnpm` global de otra versión que ignore `packageManager` puede reescribir ese bloque y generar un diff largo sin cambios reales de dependencias.

## Riesgos

| Riesgo | Base | Impacto |
| --- | --- | --- |
| Un desarrollador instala con Node distinto al de CI | Node 24 local vs 22 en CI (hallazgo 5) | Falsos verdes/rojos, bugs que solo aparecen en una versión; `engines` no lo detecta |
| `pnpm` global de otra versión reescribe el lockfile | Pin solo respetado vía corepack (hallazgos 2 y 9) | Diff ruidoso, settings distintos, potencial cambio de resoluciones |
| CrLF en el lockfile en checkouts Windows | `autocrlf=true` y sin `.gitattributes` | Diffs/merges ruidosos; pnpm lo reescribe en LF y el archivo "cambia" solo |
| Dependencia futura con `postinstall` bloqueada en silencio | pnpm 10 sin `onlyBuiltDependencies` (hallazgo 7) | Tests que pasan sin el binario nativo compilado, o fallos difíciles de explicar |
| `pnpm audit` como gate volátil | Avisos vivos del registry (hallazgo 6) | Un commit verde puede ponerse rojo sin cambios; frena merges por causas externas |
| Actions y runners mutables | Tags `@v4` y `*-latest` (hallazgo 6) | Deriva de comportamiento y superficie de supply chain |

## Propuestas

1. **Fijar Node en un archivo y usarlo en CI.** Agregar `.nvmrc` (o `.node-version`) con `22`, cambiar `node-version:` por `node-version-file:` en los tres jobs, y opcionalmente acotar `engines` a `">=22 <25"` (o agregar `devEngines`) para que versiones futuras no se acepten por accidente. Si se quiere soportar la 24 local, agregar un job de matrix en lugar de dejar CI en una sola versión.
2. **Agregar `.gitattributes`.** Al menos `pnpm-lock.yaml text eol=lf` (y `* text=auto`), para que Windows y Linux no cambien finales de línea del lockfile.
3. **Escribir la política del lockfile** en `README.md` o `docs/wires/`: el lockfile se commitea junto con el manifest en el mismo cambio, no se edita a mano, `node_modules/` nunca se commitea, y toda verificación usa `--frozen-lockfile`.
4. **Fijar más el pipeline.** Runners concretos (`ubuntu-24.04`, `windows-2022`), actions por SHA de commit, y `node-version` exacto si se quiere reproducibilidad estricta.
5. **Decidir qué rol tiene `pnpm audit`.** Mantenerlo como señal informativa (`continue-on-error: true`) o documentar que es un gate externo que puede cambiar sin código; si se quiere un gate estable, registrar el resultado o usar una fuente de avisos fijada.
6. **Automatizar o documentar la actualización de dependencias.** Renovate/Dependabot con soporte pnpm, o una cadencia manual (por ejemplo mensual) con el checklist de abajo.
7. **Preparar la aprobación de builds.** Cuando entre una dependencia con `postinstall`: correr `pnpm approve-builds`, commitear `onlyBuiltDependencies` en `pnpm-workspace.yaml` y verificar el install frozen en CI.
8. **Opcional: `catalog:`.** Si los paquetes crecen, centralizar versiones en `pnpm-workspace.yaml` (`catalog:`) en vez de repetir `zod: ^4.6.7` en tres manifests.

## Qué revisar cuando cambia una dependencia

1. Usar el pnpm fijado (`corepack pnpm ...`), nunca un pnpm global de otra versión.
2. Revisar el diff de `package.json` y `pnpm-lock.yaml` juntos: specifier nuevo, versión resuelta, `integrity`, sufijos de peers (`paquete@version(peer@version)`), nuevas variantes por plataforma y aparición de `requiresBuild`.
3. Si la dependencia trae `postinstall`: aprobar el build y commitear `onlyBuiltDependencies`.
4. Verificar en limpio: `pnpm install --frozen-lockfile` (idealmente en un clon aparte o CI) seguido de `pnpm typecheck` y `pnpm test`.
5. Correr los tests en Node 22 (la versión de CI), no solo en la local.
6. Correr `pnpm audit --audit-level=high` y revisar si el cambio agrega avisos nuevos.
7. Usar `pnpm why <paquete>` para detectar duplicados o peers mal resueltos antes de commitear.
8. Si cambia la versión de pnpm: actualizar `packageManager`, regenerar el lockfile con esa versión y correr la verificación completa (el formato del lockfile puede cambiar).
9. Si un aviso de seguridad es transitivo: agregar un `pnpm.overrides` explícito en la raíz y revisar el lockfile regenerado.

## Qué no verifiqué

- No corrí `pnpm install` (ni frozen ni normal): la tarea prohíbe instalar, así que no hay prueba ejecutada de que el lockfile resuelva hoy contra el registry.
- No corrí `pnpm install --lockfile-only`, `pnpm dedupe`, `pnpm why` ni `pnpm audit`: pnpm no está en PATH y `corepack pnpm` podría descargar la versión fijada (instalación).
- No corrí typecheck, tests ni `pnpm demo`.
- No verifiqué los runs reales de GitHub Actions (sin red ni credenciales) ni que los tags `@v4` apunten hoy al mismo commit que cuando se escribió el YAML.
- No revisé el historial git del lockfile; solo hice lecturas puntuales de git (`ls-files` y `config --get`).
- No verifiqué la integridad de los 203 tarballs contra el registry (requiere instalación y red).
- No probé el comportamiento real de `engines` con una versión de Node fuera de rango (requeriría ejecutar una instalación).
- No probé Node 22 en esta máquina: solo hay Node 24.

## Veredicto

La base de reproducibilidad es buena: el lockfile está versionado y coincide con la instalación local, pnpm está fijado exactamente en `packageManager`, y CI instala con `--frozen-lockfile` en Linux y Windows. Las brechas están alrededor: Node no está fijado (deriva local 24 vs CI 22), `engines` no se aplica, no hay política escrita del lockfile ni actualización automatizada, y el pipeline tiene elementos mutables (runners `latest`, actions por tag, `pnpm audit` contra avisos vivos). Con las propuestas 1-4 el repo quedaría en un nivel de reproducibilidad estricto sin cambiar su estructura.
