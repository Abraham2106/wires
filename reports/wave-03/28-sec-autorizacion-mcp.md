# 28 · Superficie MCP después de los fixes: tenant, `untrustedWrap`, aprobación y transporte

- **Repo:** `wires` (`C:\Users\solan\Documents\Personal\Hacks\wires`), leído el 2026-12-14.
- **Tarea:** acotada de solo lectura. No se modificó código; este informe es el único archivo escrito.
- **Tema:** superficie del servidor MCP propio (`apps/wires-mcp`) después de los fixes: contexto de tenant, herramientas que exponen datos externos con y sin `untrustedWrap`, vigencia de la aprobación, stdio vs HTTP y autorización que falta si se registra en Orchestrator.
- **Método:** lectura estática de `apps/wires-mcp`, `apps/wires-agent`, `packages/{core,approval-gate,wires-core}`, documentación (`docs/wires/`) y los informes previos citados. **No ejecuté pruebas, ni `tsc`, ni el servidor** (no corresponde a una tarea de solo lectura y no hace falta para lo que aquí se afirma). Cada hallazgo cita archivo y línea.
- **Insumos previos relevantes:** `reports/wave-01/18-mcp-authorization.md`, `19-untrusted-data-flow.md`, `43-orchestrator-integration.md` y `reports/wave-02/03-review-apps.md`.

## Contexto

En este snapshot `wires-mcp` **ya existe** y es un servidor MCP real sobre `@modelcontextprotocol/sdk` `^1.32.2` (`apps/wires-mcp/package.json:11`), con diez herramientas declaradas (`apps/wires-mcp/src/tools.ts:31-93`) y **transporte stdio únicamente** (`apps/wires-mcp/src/server.ts:6,55-58`). El README lo dice igual: «servidor MCP `stdio` con 10 herramientas» (`README.md:23-24`) y el script de arranque es `dev:mcp` (`package.json:22`).

La entrada `apps/wires-mcp/src/main.ts:1-5` crea el runtime offline **sin opciones**:

```ts
const runtime = createOfflineRuntime();
await connectStdio(runtime);
```

Eso significa que el proceso arranca con el `tenantId` por defecto y fijo `11111111-1111-4111-8111-111111111111` (`packages/wires-core/src/offline-runtime.ts:90-91`), y que hoy no hay ningún parámetro de configuración de tenant (ni env, ni CLI, ni sesión).

También importa lo que **no** existe: el agente no consume este servidor. `@wires/agent` no depende de `@wires/mcp` ni del SDK MCP (`apps/wires-agent/package.json:10-14`); usa un toolbox en proceso descripto como «las mismas operaciones que expone MCP, sin transporte» (`apps/wires-agent/src/runtime-toolbox.ts:4`). El índice de ADRs lo admite: «el agente usa un toolbox en proceso; falta el adaptador cliente MCP» (`docs/wires/adr/README.md:8`). Por eso hay **dos superficies paralelas** que hay que comparar: la del servidor MCP y la del agente.

### Qué cambió respecto de la revisión anterior

Contrastado con `reports/wave-02/03-review-apps.md` (H2, H4, H9, H11, H12):

| Hallazgo previo | Estado en este snapshot | Evidencia |
| --- | --- | --- |
| H2: `proposal.create` dejaba pisar la acción determinista | **Corregido**: la acción sale de `buildProposalDraft`, no del llamador | `apps/wires-mcp/src/tools.ts:209-219` |
| H4: `invoice.get` leía cualquier `documentId` sin tenant | **Corregido para herramientas de documento**: `requireDocument` compara tenant | `apps/wires-mcp/src/tools.ts:103-111` |
| H9: re-proponer invalidaba una aprobación vigente | **Mitigado, no atómico**: se rechaza si la última propuesta está aprobada, pero el chequeo está fuera del lock de la compuerta | `apps/wires-mcp/src/tools.ts:204-208`; `packages/approval-gate/src/gate.ts:51,79-82` |
| H11: los esquemas de entrada no se aplican en el servidor | **Abierto** | `apps/wires-mcp/src/server.ts:25-35`; `apps/wires-mcp/src/tools.ts:95-101` |
| H12: `exception.explain` sin semántica ni límites | **Parcial**: exige documento existente y del tenant; sigue sin límite, sin estado de excepción y con actor fijo | `apps/wires-mcp/src/tools.ts:238-251` |
| H5: el agente mandaba dato externo sin sobre | **Parcial**: arma el sobre a mano; la allowlist sigue siendo superficial plano | `apps/wires-agent/src/agent.ts:42-51`; `apps/wires-agent/src/policy.ts:25-36` |

## Hallazgos

### H1 · stdio está implementado; HTTP no existe

`server.ts` importa solo `StdioServerTransport` (`apps/wires-mcp/src/server.ts:6`) y `connectStdio` conecta ese transporte (`:55-58`). No hay `StreamableHTTPServerTransport`, ni servidor HTTP, ni flag `--http` en todo el app (`grep` sobre `apps/wires-mcp` no devuelve otra cosa que el transporte stdio y comentarios de tenant). Las dependencias tampoco incluyen un framework HTTP: solo el SDK MCP y paquetes del workspace (`apps/wires-mcp/package.json:10-15`).

Consecuencia: hoy el MCP solo puede ser un subproceso de un cliente local. **No hay nada que Orchestrator pueda registrar por URL.** Esto ya estaba señalado como H36 en `reports/wave-01/43-orchestrator-integration.md` y sigue igual después de los fixes.

### H2 · Tenant: hay chequeo por documento, pero el tenant es único del proceso y `approval.status` lo saltea

**Lo que sí está.** `requireDocument` compara `document.tenantId` con `runtime.tenantId` antes de devolver nada (`apps/wires-mcp/src/tools.ts:103-111`), y lo usan `invoice.get` (`:120`), `deadline.check` (`:168`), `ledger.suggest_account` (`:183`), `proposal.create` (`:200`) y `exception.explain` (`:240`). `invoice.list_pending` usa `runtime.listDocuments()`, que en el runtime offline filtra por el tenant del proceso (`packages/wires-core/src/offline-runtime.ts:233`; `packages/wires-core/src/store/memory.ts:27-35`).

**Brechas.**

1. **`approval.status` no filtra tenant.** Llama directo a `runtime.gate.check(proposalId)` (`apps/wires-mcp/src/tools.ts:234-236`), que hace `store.getProposal(proposalId)` (`packages/approval-gate/src/gate.ts:191`). El puerto `ApprovalStore` no recibe tenant en ningún método (`packages/approval-gate/src/store.ts:8-17`) y el store en memoria indexa por id de propuesta (`:24-25`). En el runtime offline cada proceso tiene su propio store, así que hoy no es explotable; con el store Postgres compartido que el diseño prevé (`docs/wires/seguridad.md:108`), cualquiera con un `proposalId` ajeno obtiene `allowed`, `code`, `detail` y, si está aprobada, el `approvalId` (`gate.ts:234`). Además es un oráculo de existencia: `NO_APPROVAL` con detalle «propuesta inexistente» vs «sin aprobación registrada» (`gate.ts:193,205`).
2. **El tenant es único del proceso, no de la sesión.** `runtime.tenantId` se fija al crear el runtime (`offline-runtime.ts:91`), `main.ts:4` no pasa opciones y no hay lectura de env/CLI. En stdio (un cliente por proceso) puede alcanzar; un servidor HTTP con varias sesiones de distintos tenants no tiene dónde separarlos: todas compartirían el mismo tenant salvo que se levante un proceso por tenant.
3. **El chequeo es a nivel de aplicación, después de leer.** `getDocument(documentId)` busca por id en el store (`packages/wires-core/src/store/memory.ts:23-25`; contrato en `packages/wires-core/src/ports.ts:101-105`) y recién después `requireDocument` descarta. No hay RLS: el modelo de amenaza ya marca el aislamiento multi-tenant como brecha S12 (`docs/wires/seguridad.md:118`). El error distingue `ERR_DOCUMENT_NOT_FOUND` de `ERR_TENANT_MISMATCH` (`tools.ts:106-108`), lo que confirma la existencia del documento ajeno si el UUID se filtró.
4. **La procedencia del tenant en la ingesta es del llamador.** `IngestRequest.tenantId` es un argumento (`packages/wires-core/src/ingest.ts:17-23`) que se usa tal cual (`:54`) y se escribe en auditoría (`:63`). El aislamiento del MCP vale solo si los documentos quedaron guardados bajo el tenant correcto: `/ingest` tiene que derivar el tenant del token del robot, nunca del cuerpo (ya advertido en `reports/wave-01/43-orchestrator-integration.md:45`).

### H3 · `untrustedWrap`: lo aplican 7 de 10 herramientas; el sobre no proyecta campos y la allowlist vive en el agente, no en el MCP

Inventario de las diez herramientas (`apps/wires-mcp/src/tools.ts:31-93`):

| Herramienta | Qué devuelve | Origen del dato | `untrustedWrap` | Allowlist del agente |
| --- | --- | --- | --- | --- |
| `invoice.get` | Documento parseado + R1–R8 | XML/correo externo | **Sí** (`:121`) | Sí, solo primer nivel (`policy.ts:6-16`) |
| `invoice.list_pending` | Bandeja con clave y total | Externo derivado | **Sí** (`:137`) | No se usa |
| `hacienda.consult_status` | Estado del comprobante | Hacienda | **Sí** (`:150`) | No se usa |
| `hacienda.lookup_taxpayer` | Nombre y situación | Hacienda | **Sí** (`:156`) | No se usa |
| `cabys.lookup` | Descripción e impuesto | Catálogo CABYS | **Sí** (`:162`) | Sí (`policy.ts:18`) |
| `deadline.check` | Días hábiles restantes | Calculado de fecha externa | **Sí** (`:176`) | Sí (`policy.ts:19`) |
| `ledger.suggest_account` | Cuenta y motivo | Histórico del libro | **Sí** (`:190`) | Sí (`policy.ts:17`) |
| `proposal.create` | `proposalId`, hash, acción, versión | Valores del servidor | No | Entrada sin allowlist |
| `approval.status` | Veredicto de la compuerta | Interno | No | No se usa |
| `exception.explain` | `{ok, documentId}` | Interno | No | Entrada sin allowlist |

Las tres sin envolver no devuelven texto externo crudo, así que en salida es defendible. Los problemas son otros:

- **El sobre es un marcador, no una frontera.** `untrustedWrap` solo agrega `{untrustedExternalData:true, data}` en el nivel superior (`packages/core/src/untrusted.ts:6-13`): no hay proyección de campos, procedencia, límite de longitud ni escape. `invoice.get` devuelve dentro del sobre la clave completa, emisor y receptor completos, todas las líneas y el detalle de cada regla (`apps/wires-mcp/src/tools.ts:121-132`); R6/R7 meten texto de Hacienda y del contribuyente en `detalle` (`packages/wires-core/src/rules/r6-hacienda-status.ts:9`, `r7-emisor.ts:15-16`).
- **La allowlist no está en el MCP.** Está en el agente, cubre solo cuatro herramientas (`apps/wires-agent/src/policy.ts:5-20`) y filtra solo el primer nivel (`:25-36`), así que `lineas` y `emisor` anidados pasan completos. Cualquier otro consumidor del MCP (por ejemplo un agente de UiPath si se registra en Orchestrator) no tiene allowlist alguna. El glosario afirma que «`wires-mcp` … expone solo los campos permitidos por herramienta» (`docs/wires/glosario.md:123`) y el índice de ADR da el ADR 0003 como parcialmente aceptado (`docs/wires/adr/README.md:10`); la primera frase no es cierta para el servidor MCP tal como está.
- **El agente no consume el sobre del MCP.** Arma el suyo a mano desde el toolbox en proceso: `JSON.stringify({ untrustedExternalData: true, data: view })` (`apps/wires-agent/src/agent.ts:49`). Si se lo conectara al MCP sin adaptación, `filterAllowedFields` recibiría el sobre y no los campos (que están bajo `data`), devolvería `{}`; si se desenvuelve antes de filtrar, se pierde justamente la marca que el sobre aporta.
- **El canal de errores no va envuelto.** `server.ts:39-49` devuelve `err.message` tal cual; puede ser un `ZodError` de la compuerta (`gate.ts:65`), `ERR_GATE_PROPOSAL_NOT_FOUND: <proposalId>` (`gate.ts:265`) o `herramienta desconocida: ${name}` (`server.ts:30`). Es texto controlado por el llamador o derivado de datos externos que vuelve al modelo sin la marca de no confiable.
- **Las entradas de escritura no tienen límites en el borde MCP.** `proposal.create` exige `cuentaContable`, `motivo` y `explicacion` no vacíos (`tools.ts:70-78`) pero el handler solo hace `requireString` (`:95-101`); los máximos reales son de `ProposalSchema` (64/2000/4000, `packages/core/src/schemas/proposal.ts:31-35`) y se aplican recién dentro de la compuerta, devolviendo un ZodError crudo. `exception.explain` no tiene máximo: guarda la explicación tal cual en el payload de auditoría (`tools.ts:247`), sin `redactAuditText`, con actor fijo `"wires-agent"` (`:246`).

### H4 · Aprobación vigente: ninguna herramienta decide, la guarda de re-propuesta no es atómica y la autoridad no está acotada estructuralmente

**Lo que está bien.** No hay herramienta para aprobar, enviar a Hacienda ni lanzar Power Automate: el test lo verifica por nombre (`apps/wires-mcp/tests/tools.test.ts:21-27`) y no hay ninguna otra definición (`tools.ts:31-93`). `approval.status` mapea al único veredicto autoritativo, `check` (`tools.ts:234-236` → `gate.ts:190-235`), que recalcula el hash, exige que la propuesta sea la última versión del documento (`:195-202`) y que la aprobación sea válida y coincida con el hash (`:203-233`). `decide` también exige última versión, integridad y actor/justificación (`gate.ts:146-184`). Crear una versión nueva invalida las aprobaciones de la anterior (`gate.ts:79-82`).

**Brechas.**

1. **La guarda de re-propuesta tiene TOCTOU.** `proposal.create` consulta la última propuesta y `gate.check` fuera del lock (`tools.ts:204-208`), mientras que `createProposal` vuelve a leer la última y la invalida dentro de su propio lock (`gate.ts:51-82`). Si una persona aprueba entre ambos pasos, la aprobación recién otorgada queda invalidada por la nueva versión; si la creación gana la carrera, el `decide` falla con `ERR_GATE_SUPERSEDED_PROPOSAL` (`gate.ts:283-289`). No hay ejecución no autorizada (un `check` posterior da `INVALIDATED`), pero se pierde en silencio una decisión humana. No hay test de `ERR_MCP_APPROVAL_ACTIVE` (`tools.test.ts:20-87`).
2. **`approval.status` no está acotado por tenant** (H2): devuelve el veredicto y el `approvalId` de propuestas ajenas si comparten store.
3. **La superficie autoritativa está en el proceso, no en la interfaz.** `createToolHandlers` recibe el `OfflineRuntime` completo, que incluye `gate` (con `decide`) y `approvalStore` (`offline-runtime.ts:229`). Ninguna herramienta los invoca hoy, pero la garantía depende del mapa de handlers, no de un adaptador mínimo. La propuesta P2 de `reports/wave-01/18-mcp-authorization.md` (inyectar solo `createProposal`/`check`) no se implementó.
4. **La aprobación humana no está autenticada.** La consola ahora audita `APPROVAL_GRANTED`/`APPROVAL_REJECTED` (`apps/wires-console/src/api.ts:124-139`), lo que corrige el H3 de wave-02, pero `actor` sigue siendo texto libre y el modelo de amenaza ya marca la identidad del aprobador como brecha S1 (`docs/wires/seguridad.md:107`). El MCP no puede decidir, que es lo correcto; la autorización humana vive fuera.

### H5 · Los esquemas de entrada se declaran pero no se aplican (H11 sigue abierto)

`TOOL_DEFINITIONS` declara `minLength`, `additionalProperties:false` y tipos (`tools.ts:11-25,31-93`), pero el handler de `CallToolRequest` solo castea `args` (`server.ts:25-35`). La única validación es `requireString` (`tools.ts:95-101`): no exige clave de 50 dígitos, cédula normalizada, CABYS de 13 dígitos, máximos de longitud ni rechaza campos extra.

Efectos:

- `hacienda.consult_status`, `hacienda.lookup_taxpayer` y `cabys.lookup` aceptan **cualquier identificador** (`tools.ts:149-165`). Con los puertos reales, un servidor expuesto es un oráculo de datos de contribuyentes de Hacienda y puede agotar la cuota del pasaporte o disparar el bloqueo de IP de 10 minutos que describe el spec. No hay rate limit en ningún punto del MCP.
- `proposal.create` con `motivo` de 2001 caracteres lanza `ZodError` crudo en vez de `ERR_MCP_ARG_INVALID` (evidencia estructural: `gate.ts:65`).
- No hay `outputSchema` ni anotaciones (`readOnlyHint`, `destructiveHint`): el cliente no puede distinguir herramientas de lectura de las que escriben.

### H6 · Pruebas de la superficie: cinco tests de handlers, ninguno del servidor ni de los fixes

`apps/wires-mcp/tests/tools.test.ts` tiene cinco pruebas (`:20-87`): inventario de nombres prohibidos, `list_pending` envuelto, `invoice.get` sin XML crudo, ciclo `proposal.create`/`approval.status` con aprobación, y `exception.explain` en la auditoría. **No** cubre: `server.ts` ni el handshake stdio, tenant cruzado en `invoice.get`, `approval.status` con propuesta ajena, `ERR_MCP_APPROVAL_ACTIVE`, rechazo de argumentos inválidos o extra, ni el sobre de las otras herramientas. Ya lo señalaba `reports/wave-01/46-test-strategy-ci.md` (H4) y sigue igual. Los fixes de H2/H4/H9 no tienen prueba de regresión.

### H7 · Si se registra en Orchestrator: qué autorización falta

**Estado actual:** no hay endpoint HTTP que registrar (H1). Si se agregara un puente HTTP ingenuo alrededor del server actual, cualquier llamador que alcanzara el puerto podría invocar las diez herramientas sin token, con el tenant fijo del proceso, y usar `hacienda.*` con identificadores arbitrarios (H2/H5).

**UiPath no autentica a `wires-mcp` por vos.** En el camino *Remote MCP Server*, Orchestrator valida al llamador pero **no reenvía su bearer**; `wires-mcp` valida su propio token (los headers personalizados pueden referenciar un asset, p. ej. `Authorization: %ASSETS/WiresMcpToken%`) y nunca conoce la identidad del usuario de UiPath (`reports/wave-01/43-orchestrator-integration.md:146-158`). En el camino *Self-hosted*, el runtime compartido es `uipath-mcp-python` y el token del llamador tampoco llega al runtime local (`ibíd.`). Para un servidor TypeScript, el camino natural es Remote + Relay, no Self-hosted.

**Controles que faltan si se habilita el registro:**

| Control | Hoy | Mínimo para registrar |
| --- | --- | --- |
| Transporte HTTP | No existe | Streamable HTTP detrás de `--http` explícito, TLS en proxy o Relay |
| Autenticación de entrada | Ninguna | Bearer propio por consumidor, rotable, validado antes de `tools/list` y `tools/call`; `401` sin token |
| Tenant por llamador | Un tenant fijo del proceso | Token → tenant; jamás `tenantId` como argumento; contexto por sesión |
| Autorización por herramienta | Las 10 para cualquier cliente | Subconjunto de lectura por defecto; `proposal.create`/`exception.explain` solo con scope explícito o denegadas |
| `Host`/`Origin` | No aplica sin HTTP | Escuchar en loopback por defecto, validar `Origin`, sin CORS comodín (DNS rebinding) |
| Límites | Ninguno | Tamaño de cuerpo, longitud de texto, tasa por herramienta y por token |
| Identidad en auditoría | `actorId` fijo `"wires-agent"` (`tools.ts:246`) | Id del llamador, herramienta, tenant y digest de argumentos |
| Base de datos | Un runtime y un store | RLS y rol de aplicación de mínimo privilegio (S12, `docs/wires/seguridad.md:118`) |
| Aprobación | Fuera del MCP (correcto) | Mantenerla así: la consola humana autenticada decide; Orchestrator nunca recibe una herramienta de aprobación |
| Cuota UiPath | No se contabiliza | Medir aparte las llamadas al MCP de UiPath; no asumir que las de `wires-mcp` no cuentan |

El registro debe quedar **apagado por defecto**; si se enciende para una demo, con subconjunto de lectura, token y tenant propios, folder separado y auditoría.

## Riesgos

| # | Severidad | Riesgo |
| --- | --- | --- |
| R1 | Alta | Exponer `wires-mcp` por HTTP sin autenticación ni tenant: lectura de facturas, creación de borradores y consultas a Hacienda por cualquiera que alcance el puerto (H1/H7). |
| R2 | Alta | `approval.status` sin tenant: con store compartido, veredicto y `approvalId` de propuestas ajenas, más oráculo de existencia (H2). |
| R3 | Alta | Sin proyección de campos en el MCP: `invoice.get` entrega clave, partes, líneas y detalles externos completos; la allowlist solo existe en el agente (H3). |
| R4 | Media | TOCTOU de re-propuesta vs aprobación: una aprobación humana válida se pierde en silencio (H4). |
| R5 | Media | Herramientas de Hacienda/CABYS con identificadores arbitrarios, sin validación ni rate limit: agotamiento de cuota, bloqueo de IP y enumeración de contribuyentes (H5). |
| R6 | Media | Canal de errores sin `untrustedWrap` y con `ZodError` crudo: texto del llamador o de datos externos vuelve al modelo como si fuera confiable (H3/H5). |
| R7 | Media | El agente no usa el MCP: los fixes de la superficie MCP no protegen el camino real del agente, y el toolbox duplicado diverge (usa `input.action` en `runtime-toolbox.ts:91` y no chequea aprobación vigente). |
| R8 | Media | Auditoría sin atribución real y con texto crudo del modelo en el payload (`exception.explain`), fuera del hash de aprobación (H3/H4). |
| R9 | Baja | Tenant fijo por defecto y sin configuración: un despliegue multi-tenant requiere un proceso por tenant o un rediseño del contexto (H2). |

## Propuestas

- **P1 · Validar en el servidor, no en el comentario.** Un validador por herramienta contra el esquema declarado (`strict`, máximos, formatos de clave/cédula/CABYS) que devuelva `ERR_MCP_ARG_INVALID` tipado; nunca `ZodError` crudo. Sumar `outputSchema` y anotaciones honestas.
- **P2 · Tenant en el contrato, no en el proceso.** `tenantId` como contexto obligatorio de cada operación (inyectado por el adaptador, nunca argumento del modelo); `approval.status` debe pasar por una lectura con tenant (o `ApprovalStore` con tenant + RLS). En stdio: config validada al arrancar. En HTTP: token → tenant por sesión.
- **P3 · Interfaz mínima para el MCP.** Inyectar un adaptador con `createProposal`, `check` y las lecturas; nada de `ApprovalGate` completo, `approvalStore` ni `gate.decide` en el proceso del servidor.
- **P4 · Proyección por herramienta antes de envolver.** `untrustedWrap(proyeccion(dato))`, con allowlist en el servidor (no solo en el agente), incluyendo campos anidados; nada de clave completa, filas internas ni detalles externos que el modelo no necesite. Mantener el sobre como marcador, pero no confiar en él como control único.
- **P5 · Atomicidad de la aprobación.** Mover la guarda «no pisar una aprobación vigente» dentro del lock de la compuerta (un `createProposal` que falle si la versión actual tiene aprobación válida), con test de carrera.
- **P6 · Un solo camino agente ↔ MCP.** O el agente usa un cliente MCP real (y el sobre se maneja en esa frontera), o se elimina la duplicación de `runtime-toolbox`. Hoy el agente usa una copia con semántica distinta.
- **P7 · HTTP apagado por defecto y con autorización propia.** `--http` explícito, loopback/Relay, `Origin` validado, bearer por consumidor, tenant por token, subconjunto de lectura por defecto, límites de tamaño y tasa, auditoría con identidad. No llamarlo «Self-hosted» sin decidir el tipo de servidor.
- **P8 · Pruebas de seguridad de la superficie.** Tenant cruzado (`invoice.get`, `approval.status`), aprobación vigente + carrera, argumentos inválidos/extra/oversize, snapshot del sobre por herramienta, errores sin texto externo, y (cuando exista HTTP) `401`, `Origin` ajeno y cuerpo gigante.

## Qué no verifiqué

- No ejecuté `pnpm`, `vitest`, `tsc` ni el servidor MCP: no hay una corrida en esta tarea y no quise tocar el árbol instalado. Todo lo anterior es lectura estática.
- No hice handshake stdio ni llamé herramientas por el transporte: los comportamientos citados son los del código y de los tests leídos, no una ejecución.
- No existe transporte HTTP que probar; lo de Orchestrator se apoya en la documentación de UiPath ya citada por `reports/wave-01/43-orchestrator-integration.md`, que no re-verifiqué en vivo.
- No hay store Postgres de la compuerta en runtime (solo la migración): el escenario cross-tenant de `approval.status` es un análisis del contrato, no una prueba con base real.
- No verifiqué RLS, privilegios de base ni el rol de aplicación: no hay base ni store implementado en este snapshot.
- No inspeccioné las capacidades de autenticación del SDK MCP `1.32.2` dentro de `node_modules`: no afirmo qué helpers de OAuth/bearer trae, solo qué falta en el código del servidor.
- No corrí el agente con un modelo real ni el del MCP con un cliente real; el único modelo es el mock determinista.
- No verifiqué en el tenant de UiPath nada de cuotas, Relay, conector de Gmail ni permisos de Orchestrator: no hay tenant ni credenciales.
- No miré el historial de git (no se me pidió y la tarea prohíbe tocar git): los «fixes» se establecen comparando el árbol actual con el informe de wave-02, no con un diff.
