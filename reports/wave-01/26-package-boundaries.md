# 26 · Límites entre paquetes: core, approval-gate, wires-core y apps

- **Fecha de lectura:** 13 dic 2026
- **Repo:** `C:\Users\solan\Documents\Personal\Hacks\wires` (rama `main`, sin commits; todo el árbol está sin versionar)
- **Alcance:** `packages/core`, `packages/approval-gate`, `packages/wires-core` y `apps/*`: dirección de dependencias, qué no debe importar quién y acoplamientos que ya aparecen en el código.
- **Método:** lectura estática de `package.json`, `tsconfig`, `index.ts` públicos, imports, migraciones SQL y los puntos de composición. No se ejecutó la suite.
- **Restricción respetada:** tarea de solo lectura. No se editó código ni configuración, no se instaló nada y el único archivo escrito es este informe.

## Contexto

El workspace pnpm incluye `packages/*` y `apps/*` (`pnpm-workspace.yaml:1-3`). Hoy existen tres paquetes y cuatro apps:

| Capa | Paquete | Directorio |
| --- | --- | --- |
| Contratos base | `@wires/core` | `packages/core` |
| Compuerta | `@wires/approval-gate` | `packages/approval-gate` |
| Dominio de facturas | `@wires/wires-core` | `packages/wires-core` |
| App MCP | `@wires/mcp` | `apps/wires-mcp` |
| App agente | `@wires/agent` | `apps/wires-agent` |
| App consola | `@wires/console` | `apps/wires-console` |
| App puente PAD | `@wires/pad-bridge` | `apps/wires-pad-bridge` |

### La dirección documentada

`README.md:50-62` declara:

```text
@wires/core
  ├── @wires/approval-gate
  └── @wires/wires-core
        ├── @wires/mcp
        ├── @wires/agent
        └── @wires/console
```

y cierra con «Dirección de dependencias: `core ← approval-gate/wires-core ← apps`. Ningún paquete de dominio importa una app.»

### La dirección real en los manifiestos y los imports

| Desde | Hacia | Evidencia |
| --- | --- | --- |
| `@wires/approval-gate` | `@wires/core` | `packages/approval-gate/package.json:18`, `src/gate.ts:2-14`, `src/store.ts:1` |
| `@wires/wires-core` | `@wires/core` | `packages/wires-core/package.json:19`, imports en `ingest.ts`, `ports.ts`, reglas, `proposal-builder.ts` |
| `@wires/wires-core` | **`@wires/approval-gate`** | `packages/wires-core/package.json:18`, único import en `src/offline-runtime.ts:1` |
| `@wires/mcp` | `@wires/core`, `@wires/wires-core` | `apps/wires-mcp/package.json:13-14`; `src/tools.ts:1-3`, `src/server.ts:7`, `src/main.ts:1` |
| `@wires/agent` | `@wires/wires-core` | `apps/wires-agent/package.json:13`; `src/main.ts:2`, `src/runtime-toolbox.ts:1`, tests |
| `@wires/console` | `@wires/wires-core` | `apps/wires-console/package.json:14`; `src/api.ts:1`, `src/demo.ts:2`, `src/seed.ts:2`, tests |
| `@wires/pad-bridge` | — | `apps/wires-pad-bridge/package.json` sin dependencias; solo builtins de Node |

La diferencia con el README es una arista: `wires-core` **sí** depende de `approval-gate`. No hay ninguna arista app → app, ningún paquete importa una app, no hay deep imports (`@wires/core/src/...`) y ningún paquete de dominio importa infraestructura (`node:http`, `pg`, `fetch`, `process.env`): eso se verificó por grep y se sostiene.

### Regla de límites propuesta

| Paquete | Puede importar | No debe importar |
| --- | --- | --- |
| `@wires/core` | solo `zod` (y builtins puros) | cualquier otro paquete del workspace |
| `@wires/approval-gate` | `@wires/core` | `@wires/wires-core`, apps |
| `@wires/wires-core` | `@wires/core` | `@wires/approval-gate`, apps |
| apps | paquetes de dominio y adaptadores | otra app; código de otra app por ruta relativa |
| adaptadores (Postgres, Hacienda, Gmail, PAD) | puertos del dominio | reglas de negocio |

Hoy el grafo real es acíclico, pero `wires-core → approval-gate` invierte la jerarquía documentada y deja la compuerta «arrastrada» por el dominio (lo mismo observa el informe 05).

## Hallazgos

Severidad: **Alta** = rompe una garantía o crea un ciclo/bloqueo estructural; **Media** = acoplamiento que puede derivar en una garantía rota; **Baja** = higiene de límites.

### H1 · El runtime de demo y la composición viven dentro del dominio · Alta

`packages/wires-core/src/offline-runtime.ts:1` importa `ApprovalGate` e `InMemoryApprovalStore` de `@wires/approval-gate`, y `src/index.ts:4` lo exporta en el índice público. Ese archivo no es dominio: es el composition root (puertos falsos, stores en memoria, gate, auditoría) más adaptadores de demo:

- firma falsa que acepta todo salvo el texto `firma alterada` (`offline-runtime.ts:103-111`),
- Hacienda siempre `aceptada` (`:112-116`),
- contribuyente y CABYS inventados (`:117-129`),
- tenant, cédula de la pyme y consecutivo hardcodeados (`:90-95`).

Como `wires-core` es el paquete que todas las apps importan, las apps de «producción» (`apps/wires-mcp/src/main.ts:1-4`, `apps/wires-agent/src/main.ts:12`) arrancan con esos fakes. Además, si `approval-gate` alguna vez necesita un tipo del dominio (`DocumentRecord`, `ProposalDraft`), se produce el ciclo `wires-core → approval-gate → wires-core`.

### H2 · Dos migraciones divergentes para `wires_approvals` · Alta

La misma tabla se crea en dos lados con shapes distintos:

- `packages/approval-gate/migrations/001_approval_gate.sql:5-14`: sin FK a `wires_proposals`, `decidido_en` sin default.
- `packages/wires-core/migrations/001_init.sql:153-173`: con `proposal_id REFERENCES wires_proposals(id) ON DELETE RESTRICT` y `decidido_en DEFAULT now()`.

Ambas usan `CREATE TABLE IF NOT EXISTS` (y las dos crean los mismos índices con `IF NOT EXISTS`). Si corre primero la de `approval-gate`, la de `wires-core` no agrega la FK ni el default, y no falla: el esquema final depende del orden de ejecución. `docs/wires/seguridad.md:73` cita la migración de `approval-gate` como autoridad del índice único, mientras el resto del modelo vive en `wires-core`.

### H3 · La acción determinista se puede sustituir desde una app y se reimplementa en otra · Alta

`packages/wires-core/src/proposal-builder.ts:103-127` es la regla canónica: todas las reglas en verde → `ACCEPT`; solo R5 falla → `PARTIAL`; cualquier otra falla → `REJECT`. Pero:

- `apps/wires-mcp/src/tools.ts:203-207` acepta un argumento `action` y, si es `ACCEPT|PARTIAL|REJECT`, lo usa en vez del que calcularon las reglas al crear la propuesta.
- `apps/wires-agent/src/agent.ts:54-60` vuelve a implementar la misma decisión (`failed`, `onlyTotals`, `action`) con el literal `"R5"`.

La garantía «el agente no decide si una factura es válida; las reglas lo deciden» queda enforcement por convención, no por contrato.

### H4 · Dos superficies de herramientas que se duplican · Media

El agente no habla con `wires-mcp`: usa un toolbox propio en `apps/wires-agent/src/runtime-toolbox.ts` (`createProposal` en `:78-100`, `explainException` en `:102-116`), mientras el servidor MCP implementa los mismos casos en `apps/wires-mcp/src/tools.ts` (`proposal.create` en `:192-224`, `exception.explain` en `:230-244`). `docs/wires/adr/0001-agente-en-typescript.md:11` dice que el agente habla por MCP con `wires-mcp`; en el código no lo hace. `AgentToolbox` se define en la app (`apps/wires-agent/src/toolbox.ts:27-34`), no en un paquete compartido, así que ambas superficies pueden divergir sin que nada falle.

### H5 · La allowlist de campos del modelo solo existe en el agente · Media

`apps/wires-agent/src/policy.ts:5-37` define `ALLOWED_FIELDS_BY_TOOL` y `agent.ts:30-33` lo aplica a la vista que manda al modelo. Pero el servidor MCP devuelve los documentos completos (clave, emisor, receptor, líneas, etc.) en `apps/wires-mcp/src/tools.ts:114-129`. Cualquier otro cliente MCP conectado al mismo servidor no pasa por la allowlist. `docs/wires/seguridad.md:67` ubica esa política en `apps/wires-mcp`; hoy está en `wires-agent` y no protege el borde.

### H6 · El contrato de dinero se cruza: floats en el hash · Media

`packages/core/src/money.ts:8-48` define dinero exacto con `bigint` (`FISCAL_MINOR_SCALE`, `parseCrMoney`). Pero:

- `packages/core/src/schemas/proposal.ts:8-21` define montos de `FilaLibro` como `z.number()`.
- `packages/wires-core/src/proposal-builder.ts:88-101` convierte decimales a `Number` (`toLedgerNumber`) y formatea con `toLocaleString`.
- `ProposalContent` incluye `filaLibro` (`packages/core/src/schemas/proposal.ts:45-55`), así que el `content_hash` que ata la aprobación se calcula sobre números de coma flotante, no sobre la representación exacta del dominio.

### H7 · Los contratos fiscales externos se reimplementan dentro de `wires-core` · Media

- `packages/wires-core/src/deadline.ts:12-23` mantiene una lista propia de feriados y calcula días hábiles a mano; el spec manda usar `checkBusinessDayDeadline`, `addBusinessDays` y `getObservedHolidaysForYear` del SDK de Hacienda.
- `packages/wires-core/src/proposal-builder.ts:23-59` arma el XML del Mensaje Receptor con una plantilla propia en vez de `buildMensajeReceptorXml` del SDK (el propio comentario `:35-42` lo admite).
- Ningún `package.json` del workspace declara `@dojocoding/hacienda-sdk` (verificado por grep): no hay paquete adaptador que posea el SDK.

El límite «dominio ↔ integración externa» no existe todavía: el dominio implementa el contrato del tercero.

### H8 · Los fakes de demo están en la API pública del paquete · Media

`packages/wires-core/src/index.ts:4` exporta `offline-runtime`, incluyendo adaptadores que aceptan casi todo (`offline-runtime.ts:103-111`) y valores de tenant/pyme/consecutivo de juguete (`:90-95`). No hay un subpath `testing` ni un nombre que advierta (`createOfflineRuntime` se lee como el runtime normal). Una app nueva solo tiene que importar el índice para quedar corriendo contra fakes.

### H9 · El runtime expone la compuerta completa y el store concreto a todas las apps · Media

`OfflineRuntime` (`offline-runtime.ts:73-88`) entrega `gate: ApprovalGate` y `approvalStore: InMemoryApprovalStore` a cualquier consumidor. La consola los usa directamente (`apps/wires-console/src/api.ts:39-41`, `:118`, `:142`) y también podría hacerlo el agente o el MCP: no hay separación de capacidades entre «leer», «proponer» y «decidir». Que hoy el MCP no exponga una herramienta de aprobar es una decisión de la superficie, no del tipo: agregar `approval.decide` sería una línea. Además `api.ts` queda atado a la implementación en memoria en vez del puerto `ApprovalStore`.

### H10 · El puente de Power Automate lanza sin verificar aprobación · Media

`apps/wires-pad-bridge` no declara dependencias y no conoce la compuerta: `buildPadUrl` recibe `proposalId` (`src/url.ts:11-42`) y `launchPad` ejecuta la URL (`src/launch.ts:17-30`). El invariante «nada se ejecuta sin aprobación válida para el hash vigente» queda entero en el llamador; el paquete que ejecuta la salida no lo puede comprobar.

### H11 · Dependencias declaradas que no se importan · Baja

- `apps/wires-mcp/package.json:12` declara `@wires/approval-gate`, pero la app no lo importa.
- `apps/wires-agent/package.json:11-12` declara `@wires/approval-gate` y `@wires/core`, sin imports directos.
- `apps/wires-console/package.json:12-13` declara los mismos dos, sin imports directos.
- `packages/approval-gate/package.json:19` y `packages/wires-core/package.json:21` declaran `zod`, que solo `packages/core` importa directamente.

El grafo declarado dice más de lo que el código usa y sugiere que las apps pueden tocar la compuerta directamente.

### H12 · Acceso a fixtures fuera del paquete por ruta relativa · Baja

`apps/wires-console/src/seed.ts:13`, `apps/wires-agent/src/main.ts:8`, `apps/wires-console/src/demo.ts:11`, `apps/wires-console/tests/api.test.ts:8`, `apps/wires-agent/tests/agent.test.ts:11`, `apps/wires-mcp/tests/tools.test.ts:7`, `packages/wires-core/tests/helpers.ts:5` y `packages/wires-core/tests/security.test.ts:8` navegan con `../../../evals/...` fuera de su paquete. Si un paquete se mueve o se publica, la ruta se rompe; `seed.ts:10-19` además devuelve `null` en silencio si el fixture no existe.

### H13 · Sin verificación automática de límites y con nombres ambiguos · Media

No hay lint de imports, `dependency-cruiser`, script de aislamiento ni CI (`.github/` está vacío; `package.json:16-26` no tiene ningún chequeo de límites). Los nombres tampoco ayudan: `@wires/core` y `@wires/wires-core` se diferencian por una palabra y las apps se llaman `@wires/mcp`, `@wires/agent`, etc., sin marca de capa (`packages/core/package.json:2`, `packages/wires-core/package.json:2`, `apps/wires-mcp/package.json:2`). Todo límite de este informe depende hoy de disciplina humana.

## Riesgos

1. **Ciclo estructural:** `wires-core → approval-gate` más un tipo de dominio usado por la compuerta produce un ciclo de paquetes; pnpm y TS lo toleran, pero rompe la dirección `core ← approval-gate/wires-core`.
2. **Integridad de datos:** según el orden de migraciones, `wires_approvals` puede quedar sin FK a `wires_proposals` y aceptar aprobaciones huérfanas.
3. **Bypass del veredicto:** un cliente MCP puede crear una propuesta con una acción distinta a la que calcularon R1-R8 y una persona aprobar ese hash.
4. **Divergencia de herramientas:** MCP y el toolbox del agente evolucionan por separado; un cambio de payload en uno no se refleja en el otro.
5. **Fuga de datos al modelo:** la allowlist solo cubre una app; otro consumidor del MCP ve campos que la política dice negar.
6. **Pérdida de exactitud fiscal:** montos como `Number` en el contenido hasheado pueden perder centavos o producir hashes distintos para el mismo valor decimal.
7. **Deriva fiscal:** feriados y XML propios envejecen contra Hacienda 4.4 y el SDK oficial; un feriado mal calculado cambia plazos y decisiones.
8. **Fake en producción:** el único runtime disponible es el de demo; es más fácil desplegarlo que escribir adaptadores reales.
9. **Escalada de capacidades:** cualquier app que reciba `OfflineRuntime` puede aprobar o editar propuestas sin cambio de tipos.
10. **Salida sin compuerta:** si el llamador del puente PAD falla, la fila del libro se escribe sin aprobación válida.
11. **Tests frágiles:** las rutas relativas a `evals/` se rompen al reorganizar el monorepo y los fixtures faltantes pasan desapercibidos.
12. **Erosión silenciosa:** sin CI de límites, cada PR puede agregar una arista nueva sin que nadie lo note.

## Propuestas

| # | Propuesta | Archivo(s) | Criterio de aceptación |
| --- | --- | --- | --- |
| P1 | Sacar composición y adaptadores de demo del paquete de dominio: `wires-core` queda con reglas, ingesta, puertos y tipos; el runtime pasa a `packages/testing` o a la app que lo consuma. | `packages/wires-core/src/offline-runtime.ts`, `packages/wires-core/src/index.ts`, `packages/wires-core/package.json`, `apps/*/src/main.ts` | `@wires/wires-core` no declara ni importa `@wires/approval-gate`; ningún entrypoint de app importa `createOfflineRuntime` salvo el de demo declarado; un test de grafo no encuentra ciclos. |
| P2 | Un solo dueño por tabla: elegir si la compuerta posee `wires_proposals` + `wires_approvals` o si todo el esquema vive en una migración de despliegue; borrar la duplicada y corregir la doc. | `packages/approval-gate/migrations/001_approval_gate.sql` **o** `packages/wires-core/migrations/001_init.sql`; `docs/wires/seguridad.md:73` | Cada tabla la crea exactamente una migración; aplicar ambas en cualquier orden contra Postgres 16 produce el mismo `information_schema` (columnas, FKs, índices); un test falla si dos archivos crean la misma tabla. |
| P3 | La acción la decide el dominio: quitar el override de `action` en MCP (o exigir justificación humana y auditarlo) y hacer que el agente use `buildProposalDraft`/`decideAction` en vez de repetir R5. | `apps/wires-mcp/src/tools.ts:203-207`, `apps/wires-agent/src/agent.ts:54-60`, `packages/wires-core/src/proposal-builder.ts` | Un test compartido verifica que MCP, agente y builder producen la misma acción para cada combinación de reglas; `grep '"R5"' apps/wires-agent/src` no devuelve nada. |
| P4 | Un contrato único de herramientas: definir nombres, schemas y semántica en un paquete; MCP y el toolbox del agente son adaptadores. | nuevo `packages/tools/src/contracts.ts` (o `packages/wires-core/src/tools/`), `apps/wires-mcp/src/tools.ts`, `apps/wires-agent/src/{toolbox,runtime-toolbox}.ts` | `TOOL_DEFINITIONS` y `AgentToolbox` derivan de la misma definición; un test importa ambos y compara nombres y payloads; ninguna app define su propio handler de `proposal.create`. |
| P5 | Mover la allowlist a un paquete compartido y aplicarla en el borde MCP, no solo en el agente. | `apps/wires-agent/src/policy.ts`, `apps/wires-mcp/src/tools.ts` | Los handlers MCP filtran con la misma allowlist; un test con un XML que trae campos extra comprueba que el payload devuelto no contiene claves no permitidas; la allowlist no vive en `apps/`. |
| P6 | Dinero exacto de punta a punta hasta el hash: `FilaLibro` con `MoneySchema` o string decimal y sin conversiones a `Number`. | `packages/core/src/schemas/proposal.ts`, `packages/wires-core/src/proposal-builder.ts` | Ningún `Number(...)` sobre montos en `wires-core`; property test: para todo decimal de 2 cifras en `numeric(15,2)`, la ida y vuelta conserva el string; dos representaciones equivalentes producen el mismo `contentHash`. |
| P7 | Adaptador fiscal dueño del SDK de Hacienda; el dominio solo define puertos (`DeadlinePort`, `MensajeReceptorPort`). | nuevo `packages/adapter-hacienda/`, `packages/wires-core/src/{deadline,proposal-builder}.ts`, `packages/wires-core/package.json` | `@wires/wires-core` no declara el SDK; el adaptador implementa los puertos y tiene tests contra casos del SDK; `deadline.ts` local se elimina o queda documentado como fallback sin uso en producción. |
| P8 | Fakes fuera del índice público: subpath `testing` o paquete aparte, con nombre que lo diga. | `packages/wires-core/src/offline-runtime.ts`, `packages/wires-core/src/index.ts` | `@wires/wires-core` no exporta `createOfflineRuntime` ni adaptadores falsos; se importan solo desde `@wires/testing` (o `@wires/wires-core/testing`); un test escanea los entrypoints y falla si una app de producción importa el runtime de demo. |
| P9 | Separar capacidades del runtime: `ProposalService`, `ApprovalReader`, `ApprovalDecider`; la consola depende de puertos, no de `InMemoryApprovalStore`. | `packages/wires-core/src/offline-runtime.ts`, `apps/wires-console/src/api.ts` | Agente y MCP reciben solo las interfaces de lectura/propuesta; la consola recibe la de decisión; un fixture de tipos que intente `decide` desde el agente debe fallar en `tsc`; `api.ts` no menciona `InMemoryApprovalStore`. |
| P10 | El puente PAD verifica la aprobación antes de lanzar. | `apps/wires-pad-bridge/src/launch.ts`, `apps/wires-pad-bridge/src/url.ts`, `apps/wires-pad-bridge/package.json` | `launchPad` recibe un verificador y lanza solo con `allowed: true`; test con `allowed:false` comprueba que no se llama a `exec`; el puente declara `@wires/approval-gate` como dependencia directa. |
| P11 | Higiene de manifiestos: solo dependencias directas. | `apps/{wires-mcp,wires-agent,wires-console}/package.json`, `packages/{approval-gate,wires-core}/package.json` | Un script `lint:deps` falla ante dependencias declaradas sin import o imports sin declarar; cada app declara solo lo que importa. |
| P12 | Fixtures como paquete o variable de entorno, no rutas `../..`. | nuevo `packages/fixtures/` o `WIRES_FIXTURES_DIR`; `apps/wires-console/src/seed.ts`, `apps/wires-agent/src/main.ts`, `packages/wires-core/tests/helpers.ts` y tests citados en H12 | `grep -R '\.\./\.\./\.\./evals' packages apps` no devuelve nada; si falta un fixture el test falla con nombre y ruta en vez de devolver `null`. |
| P13 | Verificación automática de límites + nombres de capa. | `package.json` (script `test:boundaries`), `.github/workflows/ci.yml`, `packages/wires-core/package.json`, `README.md` | `dependency-cruiser` (o script TS) impone: `packages/*` no importa `apps/*`, `core` solo importa `zod`, `approval-gate` no importa `wires-core`, sin ciclos; corre en CI y falla ante una violación; `@wires/wires-core` se renombra a un nombre de dominio inequívoco y el README publica el mapa de capas. |

## Qué no verifiqué

- **No ejecuté `pnpm test`, `typecheck` ni `demo`:** la tarea es de solo lectura y una corrida puede escribir caches; todos los hallazgos son trazas estáticas de imports, manifiestos y SQL, no fallos observados.
- **No levanté Postgres ni apliqué las migraciones:** la divergencia de H2 es lectura de SQL; no vi el esquema resultante en una base real.
- **No resolví `pnpm-lock.yaml`:** no comprobé qué versión exacta resuelve cada dependencia del workspace.
- **No revisé `rpa/`:** los flujos de UiPath y Power Automate quedan fuera de este tema.
- **No leí todos los archivos de cada paquete:** prioricé manifiestos, `tsconfig`, índices públicos, imports y puntos de composición; el interior de R1-R8 tiene sus propios informes (01, 03, 11).
- **No verifiqué el comportamiento de `fast-xml-parser` ni del SDK de Hacienda:** no están instalados en `wires` y no se instaló nada.
- **No probé la URL `ms-powerautomate:` en Windows real:** el lanzamiento del puente PAD es estático.
- **No comparé con una línea base de CI:** el repo no tiene commits ni workflows; no hay historial contra el cual medir la erosión de límites.
- **Nota de consistencia de la ola:** algunos informes vecinos describen un árbol sin `apps/` ni `node_modules`; el árbol que leí hoy sí los tiene. Este informe se basa en el estado actual, no en esas descripciones.
