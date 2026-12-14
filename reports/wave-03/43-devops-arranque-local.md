# 43 · Arranque local en una máquina nueva

Fecha: 14 dic 2026 · Repo: `wires` · Subagente de auditoría (solo lectura, sin instalar nada)

## Contexto

Qué se revisó: la experiencia de poner el repo a andar en una máquina nueva y de
mantenerlo andando: `corepack`, `pnpm install`, la suite de tests, la demo, la
consola, el servidor MCP y el agente. Fuentes: `README.md` (sección Arranque),
`package.json` raíz, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `.github/workflows/ci.yml`,
los `package.json` de `packages/*` y `apps/*`, y los puntos de entrada
`apps/wires-console/src/{server,demo,cli}.ts`, `apps/wires-mcp/src/{main,server}.ts` y
`apps/wires-agent/src/main.ts`.

**Foto del entorno de esta auditoría (Windows, 14 dic 2026):**

- Node `v24.22.3`; corepack `0.36.0`; **`pnpm` no está en PATH** (`Get-Command pnpm`
  no devuelve nada). `npx` sí existe.
- `node_modules/` presente, instalado con `pnpm@10.33.4` según
  `node_modules/.modules.yaml`. El `node_modules/.pnpm/lock.yaml` tiene el mismo
  SHA-256 (`2D6C64CD…30B7`) que `pnpm-lock.yaml`: hoy están sincronizados.
- Hay store local en `%LOCALAPPDATA%\pnpm\store` (no verifiqué que esté completo).
- El único `process.env` que usa el código de `apps/`+`packages/` es
  `WIRES_CONSOLE_PORT` (`apps/wires-console/src/server.ts:124`). No hay
  `DATABASE_URL`: Postgres **no** hace falta para arrancar el runtime actual.
- **El árbol de trabajo está sucio y se mueve:** al escribir esto hay 17 archivos
  modificados y varios sin trackear; durante la auditoría apareció
  `apps/wires-console/tests/server.test.ts` y se agregó `POST /ingest` a
  `server.ts`. Los números de línea y los conteos de tests son de este momento.

Comandos que sí corrí (sin instalar nada, con el `node_modules` existente):
`corepack pnpm --version`, la suite con `node_modules/.bin/vitest run --no-cache`,
`corepack pnpm demo`, `corepack pnpm dev:agent`, sondas HTTP contra una consola ya
viva, una sonda JSON-RPC al MCP y dos reproducciones de fallo de puerto.

## Hallazgos con evidencia

### H1 · `pnpm` no está en PATH, pero `corepack pnpm` funciona (y el README lo confunde)

`README.md:39` dice «Requiere Node.js 22+ y pnpm 10 (`corepack enable`)» y las seis
líneas siguientes usan `corepack pnpm ...`. En esta máquina **`corepack enable`
nunca se corrió** (no existe `pnpm.cmd` junto a Node), y aun así:

```text
corepack pnpm --version  →  10.33.4
```

Corepack ya tiene pnpm 10.33.4 en su caché y respeta `packageManager`
(`package.json:15`). Conclusión: `corepack enable` es un paso extra (que además
escribe en la carpeta de instalación de Node y puede pedir permisos según dónde
esté) que no hace falta para el flujo documentado. Lo que sí falta sin el shim:
`pnpm ...` a secas, que es lo que usan CI y probablemente el usuario por costumbre.

### H2 · `pnpm install`: no lo corrí, pero el estado es coherente

No instalé nada. Lo verificable en solo lectura: `pnpm-lock.yaml` está versionado
(`git ls-files` lo devuelve), `pnpm-workspace.yaml` declara `packages/*` y `apps/*`,
y el lock del virtual store coincide con el lockfile (ver Contexto). El README usa
`pnpm install` a secas, mientras CI usa `pnpm install --frozen-lockfile`
(`ci.yml:47,76,126`): en una máquina nueva conviene el segundo para que el árbol
instalado sea exactamente el lockfile. El riesgo real de una máquina nueva es que
`pnpm` no exista (H1) antes de que el lockfile importe.

### H3 · Tests: hoy verdes, pero el conteo documentado está viejo y hay dos trampas

```text
node_modules\.bin\vitest.cmd run --no-cache
→ Test Files 16 passed (16) · Tests 147 passed (147) · 36.86 s
```

`README.md:43` dice «123+ pruebas offline»: no es falso, pero está desactualizado
(y el archivo nuevo `server.test.ts` apareció después de mi corrida, así que el
número sigue subiendo).

Dos trampas para un arranque «confiable»:

1. `vitest.config.ts:5` tiene `passWithNoTests: true`: si el glob se rompe o se
   borra la suite, el comando sale 0 y un script de setup cantaría «todo bien».
2. Cuatro archivos de test usan el reloj real (ver `reports/wave-01/46-test-strategy-ci.md`,
   H6) y los fixtures están fechados el 2026-12-13. Hoy la demo dice «quedan 7
   días hábiles (vence 2026-12-23)»; pasada esa fecha, los tests que esperan
   `ACCEPT` pueden empezar a fallar sin que nadie haya tocado código.

### H4 · Demo: funciona de punta a punta (offline)

`corepack pnpm demo` salió 0 y mostró el guion completo: R1–R8 en verde →
propuesta `ACCEPT` con hash `7381c752…64ccb3` → `{"allowed":false,"code":"NO_APPROVAL"}`
→ aprobación → `{"allowed":true,...}` → edición (versión 2, hash `458d857b…60da1`)
→ `{"allowed":false,"code":"INVALIDATED"}` → re-aprobación → auditoría `{"ok":true}`.
Es una demostración sin aserciones (ya lo señala `reports/wave-03/11-verificacion-demo-e2e.md`),
así que no reemplaza al test.

### H5 · Consola: funciona si el puerto está libre; si está ocupado, muere con un stack trace

- Hay **dos consolas de otras sesiones/procesos vivos**: `127.0.0.1:8790` (PID 7728,
  lanzada a las 23:26 con `corepack pnpm run dev:console`) y `127.0.0.1:8791`
  (PID 29540, lanzada con `npx tsx apps/wires-console/src/server.ts`). No las maté.
- Contra la de 8790: `GET /` → 200 (UI de 67.918 bytes, «Consola de aprobación»),
  `GET /api/documents` → 200 y `GET /api/audit` → 200. La consola real funciona.
- Al intentar levantar otra instancia en 8790 o en 8791:

  ```text
  Error: listen EADDRINUSE: address already in use 127.0.0.1:8790
      at Server.setupListenHandle ...
  throw er; // Unhandled 'error' event
  ```

  `server.listen` no tiene manejador de `error` (`server.ts:109-111`): el proceso
  muere sin decir qué proceso ocupa el puerto ni que existe `WIRES_CONSOLE_PORT`.
- `WIRES_CONSOLE_PORT=abc` también es un stack trace crudo:

  ```text
  RangeError [ERR_SOCKET_BAD_PORT]: options.port should be >= 0 and < 65536. Received type number (NaN)
  ```

- `WIRES_CONSOLE_PORT` **no aparece en el README** (solo `127.0.0.1:8790` en
  `README.md:27,45`), y `Number("")` daría `0` (puerto efímero).
- El log ya reporta el puerto real (`server.address()`, `server.ts:112-116`), así
  que el detalle viejo de «imprime 0» ya no aplica en este snapshot.

### H6 · MCP: el servidor responde, pero no hay instrucciones para conectarlo

`dev:mcp` es `stdio` (`apps/wires-mcp/src/main.ts` → `connectStdio`). En una
terminal normal no imprime nada: queda esperando a un cliente. Sonda real que sí
funcionó, mandando `initialize` + `notifications/initialized` + `tools/list` por
stdin:

```text
node --import tsx apps/wires-mcp/src/main.ts
→ {"result":{"protocolVersion":"2024-11-05",...,"serverInfo":{"name":"wires-mcp","version":"0.1.0"}},"id":1}
→ {"result":{"tools":[ ... 10 herramientas ... ]},"id":2}
```

Es decir: el MCP arranca y lista sus 10 herramientas. Lo que falta es el paso
siguiente del onboarding: no hay `.mcp.json`, ni ejemplo de configuración en el
README ni en `docs/`. En Windows muchos clientes MCP lanzan comandos `.cmd` con
problemas; la forma verificada y más portable es `node --import tsx ...`, no
`corepack pnpm dev:mcp`. Además stdout es el canal del protocolo: cualquier
`console.log` futuro lo corrompe (ya lo advertía `reports/wave-01/32-observability.md`,
H-C6).

### H7 · Agente: funciona, pero es una demo de fixture fijo

`corepack pnpm dev:agent` salió 0 y devolvió
`{"action":"ACCEPT","explanation":"Explicación determinista…","toolsUsed":["invoice.get","ledger.suggest_account","cabys.lookup","deadline.check","proposal.create"]}`.
Lo que no dice el README: el agente **siempre** lee
`evals/wires/synthetic/synthetic-valid-baseline.xml`
(`apps/wires-agent/src/main.ts:7-10`); no acepta un archivo por argumento. Para
probar una factura propia está `pnpm wires ingest <archivo.xml>`
(`apps/wires-console/src/cli.ts:10-45`), un comando que tampoco figura en el README.

### H8 · `node_modules` borrado: no lo reproduje, pero el fallo es predecible

No podía borrar `node_modules` (solo lectura). Por lectura: `pnpm test` ejecuta
`vitest run` y `pnpm demo`/`dev:*` ejecutan `tsx`, ambos resueltos desde
`node_modules/.bin`; sin `node_modules` esos binarios no existen y el comando
falla con «no se reconoce el comando». `pnpm typecheck` es peor: el script raíz
vuelve a invocar `corepack pnpm -r ...` (`package.json:17`) y cada paquete llama a
`tsc` desde su `.bin`. La receta correcta siempre es instalar primero, y
`node_modules/` está gitignored: en un clon limpio no existe.

### H9 · Huecos de documentación y de pin

- No hay `.nvmrc`, `.node-version` ni `.tool-versions`: `engines` dice `>=22`
  (`package.json:12-14`), CI usa Node 22 y esta máquina tiene Node 24.
- No hay `scripts/` ni ningún script de bootstrap: el arranque son seis comandos
  manuales en el README.
- No hay `CONTRIBUTING.md` ni `.mcp.json` de ejemplo.
- El README no menciona el CLI `wires`, ni `WIRES_CONSOLE_PORT`, ni que Postgres
  no hace falta hoy.

## Riesgos

| # | Riesgo | Severidad | Evidencia |
| --- | --- | --- | --- |
| R1 | `pnpm install` no resuelve en una máquina nueva sin `corepack enable` | Alta | H1: `pnpm` ausente de PATH; el README asume dos caminos a la vez |
| R2 | `dev:console` muere con `EADDRINUSE` sin pista de qué hacer | Alta | H5: reproducción en 8790 y 8791 |
| R3 | `node_modules` ausente o desincronizado produce errores crípticos de comando | Alta | H8; `node_modules/` gitignored |
| R4 | Demo y tests dependen del reloj real: dejan de ser confiables después del 2026-12-23 | Media-Alta | H3/H4; `reports/wave-01/46-test-strategy-ci.md` H6 |
| R5 | Falso verde: `passWithNoTests: true` oculta una suite rota o borrada | Media | `vitest.config.ts:5` |
| R6 | Sin pin de Node, alguien instala con Node 20 (o uno sin corepack) y ve fallos raros | Media | H9; `engines: >=22` |
| R7 | MCP inutilizable para el usuario por falta de config documentada | Media | H6 |
| R8 | Procesos de consola viejos quedan vivos y consumen 8790/8791 | Media | H5: dos instancias ajenas |
| R9 | README desactualizado (147 vs «123+», CLI y env var ausentes) | Baja-Media | H3, H7, H5 |
| R10 | Ruido de PowerShell (`NativeCommandError`) al redirigir stderr de `tsx.cmd` | Baja | Reproducido al capturar los errores de puerto |

## Propuestas

### P1 · Un script único `scripts/dev.mjs` (y alias en `package.json`)

Debe correr con `node` pelado, **sin dependencias**, porque tiene que funcionar
justo cuando no hay `node_modules`. Un solo archivo cross-platform con modos:

```text
node scripts/dev.mjs            # doctor + install + typecheck + test + demo
node scripts/dev.mjs --console  # además levanta la consola en un puerto libre
node scripts/dev.mjs --mcp      # imprime el snippet de cliente MCP
node scripts/dev.mjs --offline  # install --offline (usa el store)
```

Qué hace, en orden, con mensajes de una línea y códigos de salida claros:

1. **Node**: exigir `>=22`; avisar si `corepack` no existe (Node sin corepack).
2. **pnpm**: usar siempre `corepack pnpm` (nunca `pnpm` a secas) y comparar la
   versión con el `packageManager`; si no hay caché y no hay red, mensaje claro.
3. **Dependencias**: decidir si hace falta instalar comparando el SHA-256 de
   `pnpm-lock.yaml` con `node_modules/.pnpm/lock.yaml` (el truco usado en esta
   auditoría); si faltan o difieren, `corepack pnpm install --frozen-lockfile`.
4. **Tipos y tests**: `corepack pnpm typecheck` y `corepack pnpm test`; este
   último con un chequeo de que la salida diga `Tests N passed` (o correr vitest
   con `--passWithNoTests=false`) para no aceptar un falso verde.
5. **Demo**: `corepack pnpm demo`.
6. **Consola (`--console`)**: probar el puerto con un `net.createServer` de sonda.
   Si 8790 está ocupado, imprimir el ocupante (en Windows
   `Get-NetTCPConnection -LocalPort 8790` / `netstat -ano | findstr :8790`; en
   Unix `lsof -i :8790`), ofrecer `--port <n>` o elegir el siguiente libre, lanzar
   con `WIRES_CONSOLE_PORT=<n>`, hacer polling a `GET /api/documents` hasta 200 y
   recién ahí imprimir `http://127.0.0.1:<n>`. Ctrl+C mata el hijo.
7. **MCP (`--mcp`)**: imprimir un snippet de cliente con
   `command: "node", args: ["--import","tsx","apps/wires-mcp/src/main.ts"]`
   (la forma verificada en H6) y recordar que los logs van solo a stderr.
8. No tocar git, no pedir permisos de administrador, no abrir el navegador sin
   `--open`.

Alias propuestos: `"setup": "node scripts/dev.mjs"`,
`"setup:full": "node scripts/dev.mjs --console"`.

### P2 · Arreglar el arranque de la consola (independiente del script)

En `apps/wires-console/src/server.ts`:

- `server.on("error", ...)`: si `EADDRINUSE`, mensaje con puerto, `WIRES_CONSOLE_PORT`
  y cómo encontrar el proceso; si otro error, mensaje y salida 1.
- Validar `WIRES_CONSOLE_PORT`: entero 1–65535 (0 solo para tests); rechazar
  `NaN`, vacío, negativos y flotantes con un mensaje de configuración.
- Test de regresión: ocupar un puerto efímero y esperar el error tipado, no un
  crash (el nuevo `server.test.ts` ya usa puerto 0, pero no cubre ocupado).

### P3 · Documentar MCP y el CLI en el README

Agregar un bloque de configuración MCP de ejemplo (con `node --import tsx`), el
uso de `pnpm wires ingest <xml>` y una nota de que hoy no hace falta Postgres.
Actualizar «123+ pruebas» a un número con fecha o a «verificado en CI».

### P4 · Pinear Node y corepack

`.nvmrc` con la versión que usa CI (22) o la local verificada (24), `engines` más
`devEngines` si se quiere, y decir en el README que `corepack pnpm` es el camino
soportado (sin `corepack enable` obligatorio).

### P5 · Hacer determinista el reloj de demo/tests

Inyectar un `now` fijo en los cuatro archivos que usan el reloj real (o un
`WIRES_NOW` opcional para la demo), para que un clon viejo siga arrancando verde.

### P6 · `passWithNoTests: false`

Volver al default estricto, o dejar el permisivo solo para un config de
scaffolding. Un script de onboarding no puede distinguir «0 tests» de «éxito» hoy.

## Qué no verifiqué

- **No corrí `pnpm install`** (ni online ni offline): no instalé nada. La frescura
  del lockfile y del `node_modules` es comparación de hashes, no una instalación;
  tampoco sé si el store local tiene todas las dependencias del lockfile.
- **No borré `node_modules`**: el fallo de H8 es inferencia desde los scripts y
  `.bin`, no una reproducción.
- **No corrí `corepack enable`** ni comprobé si necesita permisos de
  administrador en Windows (H1).
- **No corrí los tests en Node 22** (solo en Node 24.22.3) ni en Linux/CI.
- **No levanté Postgres** ni apliqué migraciones: hoy el runtime no lo usa
  (ningún `DATABASE_URL` en el código), pero no probé el outbox contra una base real.
- **No conecté el MCP a un cliente MCP real** (Claude, Cursor, OpenCode, etc.):
  solo hice el handshake JSON-RPC a mano por stdio.
- **No lancé Power Automate Desktop** ni probé el puente PAD en su parte Windows.
- **No maté las consolas ajenas** de 8790/8791 ni determiné si son intencionales;
  solo comprobé que existen y que bloquean un arranque nuevo.
- **El árbol cambió mientras auditaba** (otro agente agregó `/ingest`,
  `server.test.ts`, etc.): no fijé un commit, así que líneas y conteos pueden
  haberse movido después de este informe.
