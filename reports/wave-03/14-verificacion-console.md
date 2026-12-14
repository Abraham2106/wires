# Verificación: la consola web contra la API implementada

Fecha: 14 dic 2026 · Repo: `wires` · Subagente de verificación estática (sin edición de código, sin navegador)

## Alcance y método

Leí, sin ejecutar el producto: `apps/wires-console/src/{server,api,http-utils,seed,cli,demo}.ts`,
`apps/wires-console/public/index.html`, `apps/wires-console/tests/api.test.ts`,
`packages/wires-core/src/{offline-runtime,ingest,ports,store/memory,deadline}.ts`,
`packages/approval-gate/src/{gate,store}.ts`, el `README.md` y la spec
(`C:\Users\solan\Downloads\spec-bot-rpa.md`, en particular "Flujo 3: decisión").

No levanté el servidor, no abrí navegador, no instalé nada y no toqué git. La única
comprobación mecánica fue parsear el `<script>` inline de `public/index.html` con Node
(`new Function`, sin ejecutarlo): `SCRIPT_OK`, sin error de sintaxis.

## Cómo se sirve

- **Entradas:** `corepack pnpm dev:console` → `tsx apps/wires-console/src/server.ts`
  (`package.json:21`); equivalente `pnpm --filter @wires/console start`
  (`apps/wires-console/package.json:8`). El README documenta la primera
  (`README.md:45`).
- **Servidor:** `node:http` escuchando en `127.0.0.1:8790` (`server.ts:13-14`), puerto
  configurable con `WIRES_CONSOLE_PORT` (`server.ts:90`).
- **UI:** `GET /` y `GET /index.html` devuelven `public/index.html` leído del disco
  (`server.ts:27-37`). El HTML es autocontenido (CSS y JS inline, favicon como data URI),
  así que no hay assets estáticos que servir ni 404 de recursos.
- **API:** `GET /api/documents`, `GET /api/audit`,
  `POST /api/proposals/:id/decision`, `POST /api/proposals/:id/edit`
  (`server.ts:39-64`); cualquier otra ruta responde 404 (`server.ts:66`).
- **Perímetro:** solo loopback, validando IP, header `Host` y `Origin` cuando viene
  (`http-utils.ts:71-89`).
- **Datos:** runtime en memoria sembrado al arrancar con tres fixtures sintéticos
  (`synthetic-valid-baseline.xml`, `synthetic-total-mismatch.xml`,
  `synthetic-injected-instructions.xml`, `seed.ts:4-30`). Sin Postgres, sin Gmail,
  Hacienda ni Power Automate reales.
- **Defecto en una entrada alternativa:** `wires serve` (`cli.ts:8-9`) solo importa
  `server.js`, pero `server.ts` arranca únicamente si `process.argv[1]` es el propio
  `server.ts` (`server.ts:86-90`). Ejecutado a través de `cli.ts`, el import no llama a
  `startServer()` y el proceso termina sin escuchar. `pnpm dev:console` sí funciona.

## Qué endpoints consume el HTML

| Llamada | Dónde | Para qué |
| --- | --- | --- |
| `GET /api/documents` | `index.html:810`, `1960` | Cargar la bandeja completa |
| `POST /api/proposals/:id/decision` | `index.html:811`, `1819` | Body `{ decision, actor, justificacion }` |
| `POST /api/proposals/:id/edit` | `index.html:812`, `1913` | Patch `{ action?, cuentaContable?, motivo? }` |

El servidor además expone `GET /api/audit` (`server.ts:44-50`), que el HTML **nunca**
consume. No existe `GET /api/documents/:id` (la lista ya trae el detalle completo de
cada documento).

## ¿El HTML cubre el contrato de `apps/wires-console/src/api.ts`?

**Sí, en la dirección HTML → API, para todo lo que la UI usa.** Los tres métodos que
devuelve `createConsoleApi` (`api.ts:82-194`) tienen su consumidor, los bodies
coinciden campo por campo y los sobres de respuesta también (`documents`, `ok` +
`approvalId`, `ok` + `propuesta`).

| Campo de `DocumentDto` (`api.ts:8-31`) | Usado en el HTML |
| --- | --- |
| `id`, `emisor`, `fechaEmision`, `total`, `moneda`, `estado` | Sí (bandeja y detalle) |
| `clave`, `receptor`, `deadlineAt`, `diasHabilesRestantes` | Sí (detalle / plazo) |
| `reglas` | Sí (sección de reglas, contador en rojo) |
| `propuesta.id`, `action`, `cuentaContable`, `motivo`, `explicacionAgente`, `contentHash`, `version`, `aprobada` | Sí (chips, formulario, hash, edición) |
| `totalExacto` | **No**: el HTML formatea `total` (number) y descarta el string exacto |

Salvedades del contrato:

- No hay tipo compartido, schema ni test de contrato entre `api.ts` y el HTML: la
  coincidencia es manual. `index.html` no se typechequea (`tsconfig.json` incluye solo
  `src/**/*.ts` y `tests/**/*.ts`).
- El DTO no expone `mensajeReceptorXml`, `filaLibro`, `securityFlags`, aprobaciones ni
  auditoría. Por eso la UI no puede mostrar lo que la spec pide en el Flujo 3
  ("la propuesta, la explicación, las reglas en verde o rojo y **el XML del Mensaje
  Receptor**") ni la vista "¿Por qué?" encadenada.

## Qué rompería hoy

Ordenado por impacto real en el uso de la consola:

1. **La aprobación no dispara nada aguas abajo.** El paquete de la consola no depende de
   `@wires/fiscal-outbox` ni de `@wires/pad-bridge` (`apps/wires-console/package.json:11-15`)
   y el servidor no los importa. Aprobar solo cambia el veredicto de la compuerta en
   memoria: no se envía el Mensaje Receptor ni se lanza Power Automate.
2. **`wires serve` no arranca** (ver arriba, `cli.ts:8-9` + `server.ts:86-90`).
3. **Los documentos `ARCHIVADO` y `DUPLICADO` son invisibles.** `listPending` filtra solo
   `EN_REVISION` y `EXCEPCION` (`store/memory.ts:27-35`); R3 (receptor ajeno) archiva
   (`ingest.ts:151-160`). La persona no puede confirmar ni inspeccionar esos casos desde
   la consola, aunque el runbook los asigna a una persona.
4. **Editar deja contenido hasheado incoherente.** El patch de la UI solo toca `action`,
   `cuentaContable` y `motivo`; la compuerta conserva `mensajeReceptorXml` y `filaLibro`
   previos (`gate.ts:110-124`). Cambiar `ACCEPT` → `REJECT` deja un Mensaje Receptor de
   aceptación, y cambiar la cuenta no actualiza la fila del libro. El hash cambia, pero
   la persona aprueba contenido que no ve ni puede corregir.
5. **No hay control de plazo en la decisión.** Ni `api.decide` ni la compuerta miran
   `deadlineAt` (`api.ts:92-143`, `gate.ts:146-184`): se puede aprobar un `ACCEPT` de
   una factura vencida; el único aviso es el badge rojo.
6. **Los errores se muestran como códigos.** `errorFromBody` prefiere `body.error`
   (código) sobre `body.message` (`index.html:1065-1077`), y `ERROR_HINTS`
   (`index.html:826-830`) cataloga códigos de la compuerta que la API no devuelve
   (`ERR_GATE_ACTOR_REQUIRED` vs `ERR_ACTOR_REQUIRED`, `ERR_GATE_PROPOSAL_NOT_FOUND` vs
   `ERR_PROPOSAL_NOT_FOUND`). Aprobar una versión superada muestra
   `ERR_GATE_SUPERSEDED_PROPOSAL` y no la explicación.
7. **500 en vez de 400 por límites de longitud vía API.** `mapGateError` no mapea
   `ERR_GATE_ACTOR_TOO_LONG` ni `ERR_GATE_JUSTIFICATION_TOO_LONG` (`api.ts:197-219`) y
   caen en `ERR_INTERNAL`. Desde la UI no se alcanza por los `maxlength`
   (`index.html:1529`, `1554`), pero un cliente directo sí.
8. **La semilla falla en silencio.** Si faltan los fixtures, `readFixture` devuelve
   `null` y se omite el documento (`seed.ts:10-19`): la bandeja arranca vacía sin aviso.
9. **Acceso por host no loopback: 403 en todo.** Abrir con la IP LAN o el hostname de la
   máquina no funciona (por diseño). `localhost` puede resolver primero a `::1` y el
   servidor escucha solo en IPv4; el README manda a usar `127.0.0.1`.
10. **Sin persistencia.** Reiniciar el proceso pierde aprobaciones y ediciones y vuelve
    a sembrar las tres facturas (todo es `InMemory*`).
11. **El estado del documento no cambia al aprobar.** Sigue `EN_REVISION` y en la
    bandeja; se puede volver a aprobar o rechazar y la última decisión reemplaza la
    aprobación anterior (`gate.ts:170-183`).
12. **Sin autenticación.** El `actor` es texto libre: cualquiera con acceso a la máquina
    puede aprobar y declarar cualquier identidad (brecha S1 ya documentada en
    `docs/wires/seguridad.md:107`).
13. **La UI no tiene pruebas.** `tests/api.test.ts` cubre la API (listar, validar,
    404, editar invalida, 409), pero no `server.ts` (rutas, Host/Origin, estático) ni
    `index.html`. No hay jsdom/happy-dom ni e2e en las devDependencies.

Riesgos de contrato que hoy no rompen, pero romperían sin ruido:

- Si `api.decide` o `api.edit` dejaran de devolver `ok: true`, la UI mostraría error
  **después** de que la acción ya ocurrió en el servidor (`index.html:1825`, `1919`), sin
  refrescar ni reintentar de forma idempotente.
- Una caída de red posterior al POST produce el mismo estado incierto.
- Renombrar un campo del DTO no falla en ningún test: la UI degrada (chip "Sin
  propuesta", selector de acción sin valor actual) en silencio.

## Hallazgos

1. **Contrato HTML ↔ API: correcto hoy, frágil por construcción.** Todos los campos
   consumidos existen y los tres endpoints coinciden; no hay verificación automática de
   esa coincidencia. Un test de contrato (o generar el cliente desde un schema) evitaría
   regresiones silenciosas.
2. **La consola no es todavía la consola del Flujo 3 de la spec.** Le faltan el XML del
   Mensaje Receptor, la fila del libro, los flags de seguridad y la vista de auditoría
   "¿Por qué?", y la aprobación no encadena las dos salidas (Hacienda / PAD). El
   `GET /api/audit` ya existe pero queda sin consumidor.
3. **La compuerta es sólida; la consola la usa bien para versión/hash.** El id nuevo
   tras editar se mezcla en el estado local (`index.html:1923-1928`), así que la
   siguiente decisión apunta a la versión vigente y un 409 se surfacea como error.
4. **La brecha más importante es de contenido, no de rutas:** se puede aprobar un hash
   cuyo Mensaje Receptor y fila de libro no coinciden con lo editado y nunca se muestran
   (`api.ts:21-30`, `gate.ts:110-124`).
5. **Operativa:** `wires serve` muerto, semilla silenciosa, pérdida al reiniciar y
   errores mostrados como códigos. Son arreglos chicos y medibles.
6. **Seguridad:** loopback + Host/Origin están bien resueltos para DNS rebinding/CSRF
   básico, pero no hay token local ni identidad real del aprobador; el `actor`
   auto-declarado se guarda en la auditoría (y la justificación se guarda sin pasar por
   `redactAuditText`, que existe en `@wires/core`).

## Qué no verifiqué

- No levanté el servidor ni ejercité la UI en navegador: no medí el flujo real
  listar → aprobar → editar → rechazar, ni el binding efectivo.
- No corrí `pnpm test` ni el typecheck; no verifiqué el estado verde de
  `apps/wires-console/tests/api.test.ts`.
- No verifiqué Postgres, migraciones ni concurrencia multi-proceso (la consola usa solo
  el runtime en memoria).
- No verifiqué Hacienda, Gmail, UiPath ni Power Automate: no están conectados.
- No revisé commits anteriores ni el estado de git.

## Veredicto

**Funciona a nivel de contrato y rutas para el alcance actual de la consola**: la UI
cubre los tres métodos de `api.ts`, los endpoints que llama existen en `server.ts` con
los mismos bodies y sobres, y el script inline parsea. **No cumple todavía el Flujo 3
completo de la spec**: no muestra el Mensaje Receptor ni la auditoría, no controla el
plazo y la aprobación no dispara las salidas. La UI no tiene pruebas automatizadas, así
que "funciona" es un veredicto de lectura de código, no una medición.
