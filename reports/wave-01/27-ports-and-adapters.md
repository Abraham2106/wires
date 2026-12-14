# 27 · Puertos y adaptadores: `ports.ts` y sus implementaciones

- **Fecha de lectura:** 13 dic 2026
- **Alcance:** `packages/wires-core/src/ports.ts` y sus consumidores directos (`rules/`, `ingest.ts`, `offline-runtime.ts`, `store/memory.ts`), los adaptadores existentes (en memoria y los dobles de `tests/helpers.ts`) y el cableado en `apps/`. `packages/approval-gate/src/store.ts` se mira solo como contrapunto de persistencia.
- **Insumos:** el código del repo `wires` y el spec `spec-bot-rpa.md`.
- **Restricción respetada:** tarea de solo lectura. No se editó código ni configuración, no se instaló nada y el único archivo escrito es este informe.

## Contexto

`wires` está en etapa de demo: el README declara implementado el dominio offline y **no implementados** el envío real a Hacienda, el flujo de Power Automate, la persistencia Postgres en runtime y la ingesta real de Gmail (`README.md:20-35`). El árbol no tiene commits y varias olas lo cambiaron mientras se leía, así que este informe es una foto de lo que existe hoy.

`ports.ts` define los puertos de salida del núcleo, con la idea de que las reglas nunca hablen con la red ni con la base (`ports.ts:3-6`). Además de `WiresPorts` (`ports.ts:53-63`) hay dos puertos de persistencia fuera de ese agregado: `DocumentStorePort` (`ports.ts:101-107`) y `ApprovalStore` (`packages/approval-gate/src/store.ts:7-16`).

Hoy existen exactamente **tres clases adaptadoras** en todo el repo: `InMemoryDocumentStore` (`packages/wires-core/src/store/memory.ts:7`), `InMemoryAuditSink` (`packages/wires-core/src/offline-runtime.ts:30`) e `InMemoryApprovalStore` (`packages/approval-gate/src/store.ts:18`). El resto de los puertos se implementa con objetos literales en `offline-runtime.ts:102-156` y en `tests/helpers.ts:25-88`. No hay ningún adaptador Postgres, de Hacienda, CABYS, padrón, firma o ledger, aunque sí existe la migración SQL (`packages/wires-core/migrations/001_init.sql`).

Lo que está bien y conviene no perder al rediseñar: las reglas reciben puertos por contexto y no tocan red ni base por su cuenta (`rules/types.ts:13-19`), la compuerta de aprobación está separada del agente, y la auditoría encadenada es lógica de dominio verificable (`packages/core/src/audit-chain.ts:19-66`).

## Hallazgos

> Todos son lecturas estáticas (archivo y línea), no bugs observados en ejecución: no corrí la suite. Los cruces con otros informes se limitan a los que leí (04 y 24).

### Respuesta corta a las cuatro preguntas

| Pregunta | Respuesta |
| --- | --- |
| ¿Cada puerto tiene una razón de negocio? | Casi. Nueve capacidades tienen consumidor y razón clara; `DocumentStorePort.updateEstado` no tiene ningún consumidor, y `DuplicateClavePort` y `DeadlinePort` duplican capacidades que ya existen por otra vía. |
| ¿Hay puertos que filtran detalles de infraestructura? | Sí. El caso mayor es `DocumentRecord`, que mezcla fila de base, metadatos de RPA (UiPath, Gmail) y read model del dominio. También `AuditSinkPort` (obliga al adaptador a conocer el encadenado) y `HaciendaStatusPort` (mete fallas de transporte en un enum de negocio). |
| ¿Las reglas podrían ser puras sin async innecesario? | Sí. R1, R3, R5 y R8 son sincrónicas por naturaleza; solo R2, R4, R6 y R7 necesitan I/O. Hoy las ocho comparten `Promise<RuleResult>` (`rules/types.ts:21`) y el runner las espera en serie sin cortocircuito (`rules/index.ts:26-32`). |
| ¿El runtime offline mezcla demo con dominio? | Sí. `offline-runtime.ts` vive en el paquete de dominio, se exporta por la raíz del paquete (`src/index.ts:4`) y contiene a la vez adaptadores falsos, un caso de uso (`ingestAndPropose`) y valores por defecto de demo. Las apps se tipan contra ese runtime (`apps/wires-mcp/src/tools.ts:2`, `apps/wires-agent/src/runtime-toolbox.ts:1`, `apps/wires-console/src/api.ts:1`). |

### A. Inventario: ¿qué razón de negocio tiene cada puerto?

**H1 · Mapa puerto → consumidor → razón de negocio.**

| Puerto | Consumidor actual | Razón de negocio | Veredicto |
| --- | --- | --- | --- |
| `SignatureVerifierPort` (`ports.ts:8-10`) | R2 (`rules/r2-signature.ts:4-12`) | Validar firma XAdES antes de aceptar | Clara. El adaptador real no existe. |
| `HaciendaStatusPort` (`ports.ts:12-16`) | R6, herramienta `hacienda.consult_status` | Saber si Hacienda aceptó el comprobante | Clara, pero el enum mezcla estado de negocio con falla de sistema. |
| `TaxpayerLookupPort` (`ports.ts:18-22`) | R7, herramienta `hacienda.lookup_taxpayer` | Emisor existente y activo | Clara. |
| `CabysLookupPort` (`ports.ts:24-26`) | Herramienta `cabys.lookup`, agente | Describir el bien/servicio y su impuesto | Clara, aunque ninguna regla lo usa. |
| `DeadlinePort` (`ports.ts:28-31`) | R8, herramienta `deadline.check` | Plazo de 8 días hábiles y días restantes | Discutible: duplica funciones puras que ya existen en `deadline.ts:121-143`. |
| `DuplicateClavePort` (`ports.ts:33-35`) | R4 | Evitar registrar dos veces la misma clave | Discutible: duplica `DocumentStorePort.findByClave`, que la ingesta ya usa antes de las reglas (`ingest.ts:80`). |
| `ClockPort` (`ports.ts:37-39`) | R8, timestamps de ingesta y auditoría | Determinismo temporal | Clara. |
| `LedgerSuggestionPort` (`ports.ts:41-47`) | `ledger.suggest_account`, armado de propuesta | Proponer cuenta contable | Clara, pero sin `tenantId`. |
| `AuditSinkPort` (`ports.ts:49-51`) | Ingesta, propuesta, `exception.explain` | Bitácora encadenada | Clara, con contrato incompleto (ver H10). |
| `DocumentStorePort` (`ports.ts:101-107`) | Ingesta, runtime, consola, MCP | Persistir documentos y bandeja | Clara, pero mezcla read model con persistencia (ver H5-H7). |
| `ApprovalStore` (`approval-gate/src/store.ts:7-16`) | Compuerta y consola | Persistir propuestas y aprobaciones | Clara; es un segundo store sin unidad de trabajo común con el resto. |

**H2 · `updateEstado` no tiene consumidor y la máquina de estados no existe.**

`DocumentStorePort.updateEstado` (`ports.ts:106`) no se llama en ninguna parte del repo (grep de `updateEstado`: solo su definición y la implementación en `store/memory.ts:37-43`). `DocumentEstado` tiene ocho valores (`ports.ts:65-73`), pero la ingesta solo produce `EN_REVISION`, `EXCEPCION`, `DUPLICADO` y `ARCHIVADO` (`ingest.ts:111-124`); `PROPUESTO`, `APROBADO`, `EJECUTADO` y `ERROR` nunca se asignan. No hay transiciones: el adaptador escribe el estado que le pasen, sin validar desde qué estado se puede ir a cuál. Hoy el puerto promete una capacidad de negocio (ciclo de vida del documento) que el dominio no implementa, y la validación de transiciones, si existe, terminaría en cada adaptador.

**H3 · Dos caminos para la misma verdad: duplicados y plazo.**

- Duplicados: la ingesta consulta el store directamente y retorna temprano si la clave existe (`ingest.ts:80-101`); después R4 vuelve a consultar lo mismo por `duplicates.exists` (`rules/r4-duplicate.ts:4-10`). Con el store consistente, R4 no puede fallar en ese camino: el único caso sería una carrera entre ambas consultas. La regla se prueba aislada (`tests/rules.test.ts:52-55`), pero la integración no la ejerce en rojo.
- Plazo: `DeadlinePort.deadlineFor/businessDaysRemaining` (`ports.ts:28-31`) es una envoltura de `deadlineFor`/`businessDaysRemaining` (`deadline.ts:121-143`); el adaptador offline solo agrega el set de feriados (`offline-runtime.ts:130-141`). No hay un `HolidayCalendarPort`: el calendario queda escondido dentro de cada adaptador de plazo.

**H4 · `WiresPorts` es un service locator: toda regla ve todos los puertos.**

`RuleContext.ports` entrega el agregado completo a las ocho reglas (`rules/types.ts:13-19`). R1, que no necesita ningún puerto (`rules/r1-xml.ts:7-22`), podría llamar a Hacienda o a la base igual. No hay privilegio mínimo por regla ni por caso de uso, y un test no puede afirmar qué dependencias necesita cada regla.

### B. Puertos que filtran infraestructura

**H5 · `DocumentRecord` mezcla fila de base, metadatos de RPA y read model.**

`DocumentRecord` (`ports.ts:75-99`) contiene, en un mismo tipo:

- detalles de infraestructura de entrada: `fuente: "gmail" | "manual"` y `uipathQueueItemId` (UiPath) y `artifactRef` (storage);
- detalles de persistencia: `xmlSha256`, `createdAt` y fechas como strings ISO (`fechaEmision`, `deadlineAt`) mientras otros puertos usan `Date` (`ports.ts:29-30,38`);
- un read model de dominio: `invoice: ParsedInvoice | null` y la lista de resultados de reglas.

La consecuencia práctica: un adaptador Postgres no puede guardar el registro tal cual. La migración separa las reglas en `wires_rule_results` (`001_init.sql:101-110`) y no tiene columnas para las líneas ni los impuestos de `ParsedInvoice` (`001_init.sql:38-81`); tendría que descomponer el agregado al escribir y reconstruirlo al leer, o ampliar el esquema.

**H6 · La definición de "pendiente" vive en el adaptador, no en el dominio.**

`DocumentStorePort.listPending` (`ports.ts:105`) no recibe estados ni criterio: el adaptador decide. El de memoria filtra `EN_REVISION` o `EXCEPCION` (`store/memory.ts:27-35`), mientras el esquema SQL admite once estados, incluido `PROPUESTO` (`001_init.sql:66-79`) y tiene un índice por `(tenant_id, estado, deadline_at)` (`001_init.sql:87-89`). Si cambia qué es "bandeja pendiente", hay que cambiarlo en cada adaptador. Además hay dos enums de estado que no coinciden: `DocumentEstado` (`ports.ts:65-73`) contra el `CHECK` SQL (ya señalado como H4 en el informe 04).

**H7 · El agregado de `DocumentRecord` no mapea 1:1 al esquema; la portabilidad de tipos es dudosa.**

- `clave: string | null` y `total: string | null` (`ports.ts:77-83`) contra columnas `NOT NULL` en SQL (`001_init.sql:45,56`).
- `securityFlags` (`ports.ts:97`) no tiene columna en la migración.
- `invoice` no se persiste en ninguna tabla.
- `updateEstado(documentId, estado)` (`ports.ts:106`) contra una tabla donde el estado tiene `CHECK` y la transición no se valida.
- La moneda y los montos viajan como strings en el documento, pero `FilaLibroSchema` usa `z.number()` para subtotal, impuesto y total (`packages/core/src/schemas/proposal.ts:8-21`), y `proposal-builder.ts:88-93` convierte a número con dos decimales. El puerto de ledger sugiere una cuenta, pero el puerto de propuesta acepta montos en coma flotante aunque el resto del dominio trabaja en enteros exactos.

**H8 · Faltan tenant y contrato de error en varios puertos.**

- `DocumentStorePort.getDocument` y `updateEstado` no reciben `tenantId` (`ports.ts:104,106`); `findByClave` y `listPending` sí. Sin RLS, la autorización depende del llamador (ya H8/H9 del informe 04). La consola llama `runtime.getDocument(documentId)` sin comparar tenant (`apps/wires-console/src/api.ts:35-39`).
- `LedgerSuggestionPort.suggestAccount` (`ports.ts:41-47`) no recibe `tenantId`, aunque el historial contable es por pyme: el adaptador no tiene forma de filtrar por tenant si no es por join desde el documento.
- `HaciendaStatusPort.consultStatus(clave)` (`ports.ts:14-16`) no recibe tenant ni credenciales. No sé si la consulta de Hacienda usa un token global o uno por pyme; si es por pyme, el puerto no puede expresarlo y el adaptador tendría que depender de configuración global.
- Ningún puerto documenta errores: no hay resultado tipado ni códigos. El ejemplo concreto es `InMemoryDocumentStore.updateEstado`, que lanza un `Error` genérico (`store/memory.ts:37-43`), y `saveDocument` no dice qué pasa si viola la clave única.

**H9 · `HaciendaStatusPort` mezcla excepción de negocio con excepción de sistema.**

`HaciendaEstado` incluye `"error"` junto a `"aceptada" | "rechazada" | "no_encontrada"` (`ports.ts:12`). R6 convierte todo lo distinto de `"aceptada"` en `ok: false` (`rules/r6-hacienda-status.ts:4-10`), sin distinguir un rechazo fiscal de una caída, un 429 o un timeout. El spec separa excepciones de negocio (no se reintentan) de excepciones de sistema (se reintentan con circuit breaker) (`spec-bot-rpa.md:103,269-283`). Con este enum, una caída de Hacienda se registra como regla de negocio fallida y no se reintenta. Lo mismo aplica a firma, padrón y CABYS: sus puertos tampoco expresan la diferencia entre "respuesta de negocio" y "falla de transporte".

**H10 · El contrato de auditoría no alcanza para un adaptador real.**

`AuditSinkPort.append(draft: AuditEventInput & { creadoEn: string })` devuelve `Promise<AuditEvent>` (`ports.ts:49-51`). El tipo no dice que el evento deba encadenarse con el anterior del mismo tenant, ni que el `creadoEn` sea confiable, ni que el append sea atómico. En la práctica:

- `InMemoryAuditSink` encadena contra `this.events.at(-1)` sin mirar el tenant (`offline-runtime.ts:33-38`). Con dos tenants, el primer evento de B apunta al último de A; el `UNIQUE (tenant_id, prev_hash)` de la migración (`001_init.sql:257-259`) espera cadenas separadas por tenant. La verificación (`offline-runtime.ts:44-46`) valida la lista global, no la cadena de cada tenant.
- `appendAuditEvent` (el encadenado) es lógica de dominio en `packages/core/src/audit-chain.ts:19-29`, pero el puerto obliga al adaptador a producir el evento ya encadenado. Un adaptador Postgres tendría que leer el último evento y serializar appends concurrentes (o reintentar ante la violación del índice único).
- No hay operación de lectura/verificación en el puerto: `verifyAuditChain` (`audit-chain.ts:36-66`) solo se usa en el adaptador de memoria y en la consola vía método del runtime, no vía puerto. Un adaptador real no tiene forma de ofrecer la vista "¿Por qué?".
- El `creadoEn` lo pone el llamador en vez del reloj del adaptador o del servidor.

**H11 · `DeadlinePort` esconde la fuente del calendario y duplica lógica pura.**

El puerto (`ports.ts:28-31`) no recibe feriados: el adaptador decide cuáles aplican. `offline-runtime.ts:49-57,130-141` los calcula con `getObservedHolidaysForYear`, que es una aproximación (el calendario oficial de Hacienda manda). Dos adaptadores pueden dar días restantes distintos para la misma factura y el mismo reloj. Como `deadlineFor`/`businessDaysRemaining` ya son funciones puras testeables (`deadline.ts:121-143`), el puerto no aporta una capacidad de negocio nueva: solo inyecta el calendario, que debería ser su propio puerto o un parámetro.

**H12 · Los tipos de dominio viven en el archivo de puertos.**

`DocumentEstado` y `DocumentRecord` (`ports.ts:65-99`) están definidos en `ports.ts` mientras `ParsedInvoice`, `AuditEvent` y `AuditEventInput` vienen de `@wires/core` (`ports.ts:1`). La propiedad de cada tipo queda partida: un cambio de estado del documento toca el archivo de puertos y, si hay adaptador SQL, también la migración.

**H13 · Texto externo ilimitado en retornos de puertos.**

`SignatureVerifierPort.detail` (`ports.ts:9`), `HaciendaStatusPort.detalle` (`ports.ts:15`), `TaxpayerLookupPort.nombre` (`ports.ts:20`), `CabysLookupPort.descripcion` (`ports.ts:25`) y `LedgerSuggestionPort.motivo` (`ports.ts:46`) son texto que viene de afuera. El puerto no acota longitud ni redacta; el envoltorio `untrustedWrap` existe recién en el borde MCP. El detalle de Hacienda además termina dentro de `DocumentRecord.reglas` y de ahí lo lee el agente (ya H11 del informe 04).

### C. Pureza y async en las reglas

**H14 · Ocho reglas async cuando cuatro podrían ser sincrónicas.**

`RuleEvaluator` fija `Promise<RuleResult>` (`rules/types.ts:21`). R1 (`r1-xml.ts:7`), R3 (`r3-receptor.ts:5`), R5 (`r5-totals.ts:15`) no hacen I/O, y R8 (`r8-deadline.ts:4-9`) solo usa operaciones sincrónicas (`deadlineFor`, `businessDaysRemaining`, `clock.now()`). Solo R2, R4, R6 y R7 necesitan await. El costo no es enorme, pero se propaga: tests, runner y cualquier composición tienen que tratar como asíncrono lo que es determinista y puro. Un tipo `RuleResult | Promise<RuleResult>` (o un evaluador separado por clase) deja la pureza visible en el tipo.

**H15 · Evaluación secuencial sin cortocircuito.**

`evaluateAllRules` espera cada regla en orden (`rules/index.ts:26-32`). No corta si R1 falló: un XML inválido sigue llamando a R2, R4, R6 y R7, es decir, firma, base y red con datos que ya se rechazaron (ya H12 del informe 04). Puede ser deliberado para explicar todo, pero entonces debería estar documentado y las reglas de red deberían saltarse cuando el documento no es válido.

**H16 · La determinismo de R8 depende del adaptador, no de la regla.**

R8 pide plazo y días restantes al puerto (`r8-deadline.ts:4-9`). Con el adaptador de `tests/helpers.ts:52-59`, `deadlineFor` suma 10 días calendario y `businessDaysRemaining` devuelve el override: los tests de R8 no ejercitan `deadline.ts` ni el calendario real. Con el adaptador de `offline-runtime.ts:130-141`, sí. Dos dobles con semánticas distintas para el mismo puerto.

### D. Runtime offline: demo y dominio en el mismo lugar

**H17 · `offline-runtime.ts` está en el paquete de dominio y se exporta como API pública.**

El archivo está en `packages/wires-core/src/` y `src/index.ts:4` lo reexporta junto con reglas y parser. `src/index.ts:8` reexporta además `store/memory.ts`. Cualquier consumidor del paquete de dominio recibe los adaptadores de demo como parte de su superficie pública. El comentario del propio archivo dice que no es producción (`offline-runtime.ts:24-28`) y el README lo confirma (`README.md:20-35`); el problema no es que se presente como real, sino que la frontera no está impuesta por la estructura.

**H18 · Los adaptadores de demo tienen heurísticas de demo, no de negocio.**

En `offline-runtime.ts:102-156`:

- Firma: `verify` devuelve inválido solo si el XML contiene el texto `/firma alterada/i` (`:103-111`). Esa cadena es exactamente el comentario del fixture `evals/wires/synthetic/synthetic-invalid-signature.xml:3` (y su manifest, `manifest.json:14`). Cualquier factura real, incluso con firma rota, da `valid: true`.
- Hacienda: siempre `"aceptada"` (`:112-116`); R6 nunca puede fallar en el runtime real de la demo.
- Padrón: si la cédula empieza con `9`, inactivo; si no, activo con nombre fijo (`:117-124`).
- CABYS: descripción armada con el código e impuesto 13 fijo (`:125-129`).
- Ledger: si la cédula empieza con `3`, cuenta `6-1-02`; si no, `6-1-01`, con un motivo que afirma historial inexistente (`:148-154`).

**H19 · El runtime demo es el único cableado de las apps; no hay composition root ni adaptadores reales.**

`createOfflineRuntime()` se instancia directo en `apps/wires-mcp/src/main.ts:4`, `apps/wires-agent/src/main.ts:12`, `apps/wires-console/src/seed.ts:23` y `apps/wires-console/src/demo.ts:19`. Las interfaces de las apps se tipan contra `OfflineRuntime`: `apps/wires-mcp/src/tools.ts:2,111`, `apps/wires-agent/src/runtime-toolbox.ts:1,5`, `apps/wires-console/src/api.ts:1,33`. En consecuencia:

- Pasar a adaptadores reales no es cambiar una implementación detrás de un puerto: es cambiar el tipo que consumen las apps.
- Las herramientas MCP llaman puertos directamente (`apps/wires-mcp/src/tools.ts:145-190`) en vez de pasar por un caso de uso con autorización; el `tenantId` del contexto no se compara con el del documento.
- El comentario de `ports.ts:3-6` dice "Los adaptadores reales viven en apps/", pero ningún `apps/*` implementa un puerto: solo consumen el runtime de demo.

**H20 · Defaults silenciosos de demo.**

`createOfflineRuntime` completa `tenantId` con un UUID fijo, `pymeCedula` con `"310123456"`, `numeroConsecutivoReceptor` con `"PENDIENTE-CONFIG-PYME"` y `now` con el reloj real (`offline-runtime.ts:90-95`). Si una app olvida configurar, arranca como un tenant ficticio con una cédula ficticia; y el consecutivo de demo se incrusta en el Mensaje Receptor que arma `buildProposalDraft` (`proposal-builder.ts:129-151`). Para una demo está bien; para cualquier ejecución real es una configuración inválida que no falla al arrancar.

**H21 · Paridad memoria/Postgres: los adaptadores de memoria no cumplen las restricciones del esquema.**

- `InMemoryDocumentStore.saveDocument` no impone la clave única `(tenant_id, clave)` (`store/memory.ts:10-12`) que sí tiene el índice SQL (`001_init.sql:84-85`). Dos ingests concurrentes con la misma clave pueden pasar ambos el chequeo previo (`ingest.ts:80`) y guardarse dos veces en memoria; en Postgres uno fallaría.
- `InMemoryApprovalStore` no impone "una sola aprobación válida por propuesta", que en SQL es un índice parcial (`001_init.sql:171-173`); su `latestApproval` toma el último de la lista (`approval-gate/src/store.ts:51-54`).
- `InMemoryAuditSink` encadena globalmente y no por tenant (H10).
- No hay unidad de trabajo que abarque documento, propuesta, aprobación y evento de auditoría: son stores separados (`offline-runtime.ts:97-100`). En memoria no hay atomicidad; en Postgres haría falta una transacción compartida para que la cadena de auditoría y la aprobación no queden desincronizadas.

**H22 · Los dobles de test y los adaptadores de demo divergen.**

`tests/helpers.ts:25-88` es un segundo juego completo de fakes, con otra semántica: plazo de +10 días calendario (`:52-59`), reloj fijo (`:65-69`) y un `AuditSink` que devuelve un evento inventado con `prevHash: null` y `eventHash: "a".repeat(64)` (`:77-87`), sin encadenar. `InMemoryAuditSink` sí encadena. Un test puede pasar con un doble y fallar con el runtime (o al revés), y la cadena real solo se prueba en el runtime de demo.

## Riesgos

| # | Sev. | Riesgo | Evidencia | Mitigación propuesta |
| --- | --- | --- | --- | --- |
| R1 | Alta | R2 en verde con cualquier XML: la firma no se verifica de verdad. | `offline-runtime.ts:103-111`; fixture `synthetic-invalid-signature.xml:3` | Adaptador real con el SDK; si no existe, que el puerto falle cerrado (`valid: false` o excepción "no implementado"), nunca abierto. |
| R2 | Alta | Defaults de demo silenciosos: tenant, cédula y consecutivo ficticios en un arranque real. | `offline-runtime.ts:90-95`; `apps/*/src/main.ts` | Opciones obligatorias sin defaults; validación al arrancar; modo demo explícito (`WIRES_DEMO=1`). |
| R3 | Alta | Cross-tenant por `getDocument`/`updateEstado`/`ledger` sin tenant. | `ports.ts:41-47,104-106`; `apps/wires-console/src/api.ts:35-39` | Tenant en todos los puertos de datos por pyme; RLS como segunda capa cuando exista Postgres (informe 04, H8/H9). |
| R4 | Alta | Deriva memoria/Postgres: pasa en tests y falla en la base (clave única, enum, nullability). | `store/memory.ts:10-12`; `001_init.sql:45,56,66-79,84-85` | Suite de contrato única corrida contra ambos adaptadores; Postgres real en CI. |
| R5 | Alta | Sin unidad de trabajo, la aprobación y el evento de auditoría pueden quedar desincronizados. | `offline-runtime.ts:97-100,160-221`; dos stores | Puerto de transacción/UoW o un adaptador que comparta conexión entre stores. |
| R6 | Media/Alta | Caída de Hacienda tratada como regla de negocio: no se reintenta. | `ports.ts:12-16`; `r6-hacienda-status.ts:4-10`; spec 103,269-283 | Unión discriminada negocio/sistema en el puerto; reintento y circuit breaker en un decorador o adaptador. |
| R7 | Media | El runtime de demo es el contrato de las apps: migrar a adaptadores reales es reescribir. | `tools.ts:2`; `runtime-toolbox.ts:1`; `api.ts:1` | Interfaces angostas por app y composition root; `OfflineRuntime` solo en tests/demo. |
| R8 | Media | Cadena de auditoría por tenant rota en memoria; sin verificación por puerto. | `offline-runtime.ts:33-46`; `001_init.sql:257-259` | Encadenado por tenant, append atómico con reintento, `verify(tenantId)` en un puerto de lectura. |
| R9 | Media | R8 no determinista entre adaptadores por feriados escondidos. | `ports.ts:28-31`; `tests/helpers.ts:52-59`; `offline-runtime.ts:49-57` | Feriados inyectados explícitamente; R8 con las funciones puras de `deadline.ts`. |
| R10 | Media | Texto externo sin límite ni redacción cruza el puerto hacia el agente. | `ports.ts:9,15,20,25,46`; informe 04 H11 | Límites por campo en el contrato, envoltorio en el borde y tests con sentinel. |
| R11 | Baja/Media | Reglas async en serie y sin cortocircuito: latencia y llamadas de red evitables. | `rules/types.ts:21`; `rules/index.ts:26-32` | Tipo sincrónico/asincrónico y salto de reglas de red si R1 falla. |
| R12 | Baja | `listPending` devuelve registros completos y la consola reconsulta uno por uno. | `ports.ts:105`; `apps/wires-console/src/api.ts:83-89` | Devolver resúmenes paginados y evitar el N+1. |

## Propuestas

### 1. Separar demo, dominio y composición

1. **Mover el runtime de demo fuera del paquete de dominio** (a `apps/wires-console` o a un `packages/testing`): `offline-runtime.ts`, `store/memory.ts` y `InMemoryAuditSink`. Si se quiere mantener a mano, exportarlo por un subpath explícito (`@wires/wires-core/testing`) y no por la raíz (`src/index.ts:4,8`).
2. **Hacer obligatorias las opciones de `createOfflineRuntime`**: `tenantId`, `pymeCedula`, `numeroConsecutivoReceptor` y `now` sin defaults; un flag `demo` explícito para los valores ficticios.
3. **Composition root por app**: `apps/wires-mcp/src/composition.ts`, etc., que elija adaptadores reales o demo según configuración y falle rápido si falta un dato. Las apps deben depender de interfaces propias (`InvoiceToolbox`, `ProposalService`, `GateService`), no de `OfflineRuntime`.
4. **Mover los casos de uso** (`ingestAndPropose`) a un servicio de aplicación que reciba puertos; el runtime de demo solo lo cablea.

### 2. Afinar los puertos

5. **Quitar `DeadlinePort`**: R8 y `deadline.check` usan `deadline.ts` con feriados inyectados (un `HolidayCalendarPort` o un `ReadonlySet<string>`). Un solo calendario, testeable.
6. **Eliminar `DuplicateClavePort` o el chequeo previo de la ingesta**, no ambos. La garantía real es el índice único: `saveDocument` debería devolver un resultado tipado (`DuplicateClave`) o existir un `insertDocumentIfNew`; R4 se alimenta de esa misma operación.
7. **`LedgerSuggestionPort` con `tenantId`** y una decisión explícita de ranking (una sugerencia o lista ordenada, ya H15 del informe 04).
8. **Unión discriminada en `HaciendaStatusPort`** (y equivalentes en firma/padrón/CABYS): `{ kind: "business", estado, detalle }` o `{ kind: "system", code: "RATE_LIMITED" | "UNAVAILABLE" | "TIMEOUT" | "SCHEMA_MISMATCH" }`. El reintento va en un decorador con circuit breaker, no en la regla.
9. **Contrato de auditoría completo**: `append` documenta encadenado por tenant y atomicidad; un `AuditReaderPort.verify(tenantId)` expone la verificación; el timestamp lo pone el adaptador o el `ClockPort`, no el llamador; test de appends concurrentes.
10. **`DocumentStorePort` con tenant en todas las operaciones** y transiciones validadas en el dominio (`updateEstado(tenantId, id, from, to)`), no en el adaptador. `listPending` devuelve un resumen paginado, no `DocumentRecord` completo.
11. **Errores tipados en todos los puertos**: códigos estables (`NOT_FOUND`, `CONFLICT`, `UPSTREAM_UNAVAILABLE`, `RATE_LIMITED`, `INVALID_INPUT`) y ningún `Error` genérico cruzando el puerto.
12. **Dividir `WiresPorts`** en grupos con propósito (por ejemplo `ExternalPorts` para Hacienda/padrón/CABYS/ledger/firma y `LocalPorts` para reloj/documentos/auditoría/plazo), y pasar a cada regla solo lo que usa.

### 3. Modelo y adaptadores

13. **Partir `DocumentRecord`**: `Document` (dominio: clave, emisor, receptor, fechas, montos, estado) y `DocumentView` (read model con `invoice` y reglas). `uipathQueueItemId` y `fuente` van a metadatos de ingesta; `artifactRef` a un tipo de almacenamiento. Decidir una sola representación de fecha (Date o ISO branded) y usarla en todo el puerto.
14. **Alinear el enum y la nullability con SQL, o cambiar SQL**: hoy `DocumentEstado` y `DocumentRecord.clave/total` no pueden persistirse en `wires_documents` sin mapeo o sin inventar valores (informe 04, H4/H5).
15. **Suite de contrato de adaptadores**: la misma batería para memoria y Postgres, cubriendo clave única, enum, nullability, cross-tenant, updateEstado con transiciones, idempotencia, cadena de auditoría concurrente y paridad de `latestApproval`.
16. **Escribir el adaptador Postgres o marcar cada puerto "sin adaptador"**: hoy la migración existe pero ningún puerto tiene implementación real; una tabla de estado en README/docs evita creer que la persistencia está hecha. Corregir el comentario de `ports.ts:3-6` ("los adaptadores reales viven en apps/") porque no es cierto en el árbol actual.
17. **Una sola fábrica de dobles**: reemplazar la divergencia entre `offline-runtime.ts` y `tests/helpers.ts`; dobles que fallen si se llama un puerto no esperado, y tests de R8 con `deadline.ts` real.
18. **Representación de dinero única**: `CabysLookupPort.impuesto` y `FilaLibroSchema` no deberían usar `number` si el dominio ya tiene aritmética exacta en `@wires/core`.

## Qué no verifiqué

- **No ejecuté nada:** ni tests, ni typecheck, ni build, ni la demo. No hay resultados en verde o rojo que citar; todo hallazgo es estático.
- **No revisé los demás informes de la ola** salvo 04 y 24; puede haber solapamientos o contradicciones con los informes 01-03, 05-23, 25 y 26 que no conozco.
- **No hay adaptadores reales que leer:** no verifiqué el comportamiento de `@dojocoding/hacienda-sdk`, de un cliente Postgres, del SDK de MCP ni de Power Automate; tampoco probé concurrencia real sobre Postgres.
- **No sé si el equipo planea adaptadores en `apps/` o en `packages/adapters-*`:** la propuesta de composición es mía, no una decisión documentada.
- **No revisé a fondo** la UI de la consola, `cli.ts`, `http-utils.ts`, el modelo/política del agente ni `wires-pad-bridge`; los miré solo como consumidores de puertos.
- **No verifiqué los fixtures uno por uno** ni el parser XML (`safe-parse.ts`), que tiene su propio informe en esta ola.
- **No medí latencia ni volumen:** las observaciones sobre N+1 y registros completos en `listPending` son de contrato, no medidas.
