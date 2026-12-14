# 22 · QA de errores de sistema: Hacienda, padrón, firma y store

- **Fecha:** 2026-12-14
- **Repo:** `wires` (`C:\Users\solan\Documents\Personal\Hacks\wires`)
- **Alcance:** tarea acotada de solo lectura. No se editó código ni configuración; este informe es el único archivo escrito.
- **Insumos:** `spec-bot-rpa.md`, `docs/wires/{runbook,proceso,seguridad}.md`, `rpa/uipath/CuadraIngesta/README.md`, `packages/wires-core/src/{ingest.ts,ports.ts,offline-runtime.ts,rules/*,store/memory.ts}`, `packages/fiscal-outbox/src/*`, `packages/approval-gate/src/*`, `apps/{wires-console,wires-mcp,wires-agent,wires-pad-bridge}/src/*`, las migraciones `001_init.sql` y `001_outbox.sql`, los informes `reports/wave-01/{29,31,39}*.md` y `reports/wave-02/02-review-wires-core.md`.

**Veredicto:** el camino de error de la ingesta solo reconoce un fallo de sistema si el puerto **lanza**; no hay timeout, código de error, intento, correlación con la cola ni reintento codificado en wires, y la auditoría del caso es un único evento mínimo. La salida a Hacienda sí tiene reintento por ítem, pero no worker, ni circuit breaker, ni recuperación de ítems `ENVIADO`/`INCIERTO`. De los cuatro orígenes pedidos (Hacienda, padrón, firma, store), solo **Hacienda caída en R6** tiene una prueba.

## Contexto

Los cuatro orígenes entran por caminos distintos:

| Origen | Dónde entra hoy | Qué hay del otro lado hoy |
| --- | --- | --- |
| Firma | `SignatureVerifierPort` → R2 (`packages/wires-core/src/rules/r2-signature.ts`) | Solo un doble offline que devuelve `valid: true/false` (`offline-runtime.ts:103-111`). No hay adaptador real ni timeout. |
| Hacienda (consulta) | `HaciendaStatusPort` → R6 (`r6-hacienda-status.ts`) | Doble offline que siempre responde `aceptada` (`offline-runtime.ts:112-116`). No hay pasaporte ni cliente HTTP en este repo. |
| Padrón | `TaxpayerLookupPort` → R7 (`r7-emisor.ts`) | Doble offline con un proveedor inactivo de ejemplo (`offline-runtime.ts:117-124`). |
| Store | `DocumentStorePort` de ingesta; `ApprovalStore` de la compuerta; `OutboxStore` de la salida; `AuditSinkPort` de la bitácora | Solo implementaciones en memoria (`wires-core/src/store/memory.ts`, `approval-gate/src/store.ts`, `fiscal-outbox/src/memory-store.ts`, `InMemoryAuditSink`). Las implementaciones Postgres **no existen**: hay migraciones. |

Además, el README del repo declara que la lectura real de Gmail, el envío real al sandbox de Hacienda, el flujo de Power Automate y la persistencia Postgres en runtime están **diseñados pero no implementados** (`README.md:32-35`). No existe la ruta HTTP `POST /ingest` (la consola solo sirve `/api/documents`, `/api/audit`, decisión y edición: `apps/wires-console/src/server.ts:39-64`), ni el robot `Main.xaml`, ni un worker que drene el outbox. Por eso "qué se reintenta" se responde en tres niveles distintos: lo que hace el código, lo que el código deja agendado, y lo que solo está escrito en el runbook o en el README del robot.

La distinción negocio/sistema está bien enunciada en el diseño (`docs/wires/runbook.md:3-6`, `spec-bot-rpa.md:103`) y ya fue auditada en `reports/wave-01/31-error-taxonomy.md` y `39-uipath-exception-taxonomy.md`. Este informe no repite esa taxonomía completa: la somete a QA contra el código de hoy, con foco en los cuatro orígenes pedidos, y cruza los hallazgos ya abiertos en `reports/wave-02/02-review-wires-core.md` (`W2-23`, `W2-29`, `W2-30`) donde corresponde.

## Cómo verifiqué

1. Lectura estática de los archivos citados en cada hallazgo.
2. Suite completa: `npx --no-install vitest run` → **17 archivos, 151 pruebas: 150 pasan y 1 falla** (el fallo es ajeno a este tema: `apps/wires-console/tests/server.test.ts:66` espera 403 para un `Host` no loopback y recibe 200).
3. Pruebas dirigidas: `npx --no-install vitest run packages/wires-core/tests/ingest.test.ts packages/fiscal-outbox/tests/outbox.test.ts packages/approval-gate/tests/gate.test.ts` → **29 pruebas, todas en verde**.
4. Sondas ejecutables con `npx tsx -e` (sin crear archivos), sobre el runtime real del repo, para los casos que la suite no cubre:
   - `signatures.verify` lanza → `{estado:"ERROR", reintentable:true, R2:{sistema:true}}`;
   - `taxpayer.lookupTaxpayer` lanza → `{estado:"ERROR", reintentable:true, R7:{sistema:true}}`;
   - `store.findByClave` o `store.saveDocument` lanzan → la excepción cruda sale de `ingest()` (sin sobre);
   - `audit.append` lanza después de guardar el documento → la excepción sale de `ingest()`, el documento queda en la bandeja y un segundo intento del mismo XML devuelve `DUPLICADO`;
   - `audit.append` lanza en la rama de sistema → se pierde el resultado `reintentable:true`;
   - Hacienda devuelve `{estado:"error"}` → `EXCEPCION` persistida, sin `reintentable`;
   - padrón devuelve `null` → `EXCEPCION` persistida con "emisor no encontrado".

## Matriz: qué pasa hoy, caso por caso

### 1. Ingesta (`wires-core`)

| Caso | Resultado de hoy | ¿Se reintenta? | Qué queda / qué se pierde | ¿Se audita? | Prueba que lo cubre |
| --- | --- | --- | --- | --- | --- |
| Firma inválida (R2 devuelve `valid:false`) | `EXCEPCION`, documento guardado | No (negocio) | Queda documento; propuesta REJECT | `DOCUMENT_RECEIVED` + `EXCEPTION_RAISED` | `rules.test.ts:34-37` (solo cableado con fake) |
| **Firma caída/`timeout` (R2 lanza)** | `ERROR`, `reintentable:true`, `R2.sistema:true` | Sí, pero **nadie la ejecuta** | No se persiste documento; no hay código de error, intento ni elemento de cola | Un `DOCUMENT_RECEIVED` con `ERROR_SISTEMA` y nombres de regla | **Ninguna** (sonda) |
| Firma que nunca resuelve | La ingesta queda colgada para siempre; el `KeyedLock` de `tenant+clave` no se libera | No aplica | Se pierde la factura de ese proceso hasta reiniciar | Nada | **Ninguna** |
| Hacienda caída (R6 lanza) | `ERROR`, `reintentable:true`, `R6.sistema:true` | Sí, pero nadie la ejecuta | Igual que firma | Igual | `ingest.test.ts:92-104` |
| Hacienda `{estado:"error"}` | `EXCEPCION`, documento guardado, sin `reintentable` | No (se trata como negocio) | Queda documento; puede terminar en REJECT | `DOCUMENT_RECEIVED` + `EXCEPTION_RAISED` | **Ninguna** (sonda) |
| Hacienda `no_encontrada` | `EXCEPCION`, documento guardado | No | Queda documento; puede ser prematuro | Igual | **Ninguna** |
| Hacienda `rechazada` | `EXCEPCION`, documento guardado | No (negocio) | Queda documento; propuesta REJECT | Igual | `rules.test.ts:63-66` |
| Padrón caído (R7 lanza) | `ERROR`, `reintentable:true`, `R7.sistema:true` | Sí, pero nadie la ejecuta | Igual que firma | Igual | **Ninguna** (sonda) |
| Padrón devuelve `null` | `EXCEPCION` "emisor no encontrado" | No | Queda documento | `DOCUMENT_RECEIVED` + `EXCEPTION_RAISED` | `rules.test.ts:68-71` |
| Padrón: emisor inactivo | `EXCEPCION` | No | Queda documento | Igual | `rules.test.ts:68-71` |
| **Store: `findByClave` o `saveDocument` lanza** | Excepción cruda hacia el llamador; no hay `IngestResult` | Depende del llamador; no hay sobre que diga `reintentable` | No hay documento ni evento de auditoría del intento | Nada | **Ninguna** (sonda) |
| **Auditoría lanza después de `saveDocument`** | Excepción cruda; documento ya persistido | El reintento devuelve `DUPLICADO` | Se pierde el evento para siempre: el segundo intento corta en el prechequeo | Nada | **Ninguna** (sonda) |
| **Auditoría lanza en la rama de sistema** | Excepción cruda en vez de `ERROR` + `reintentable` | El llamador no recibe la clasificación | Se pierde el reintento y la evidencia | Nada | **Ninguna** (sonda) |

### 2. Salida a Hacienda (`fiscal-outbox`)

| Caso | Resultado de hoy | ¿Se reintenta? | Qué queda / qué se pierde | ¿Se audita? | Prueba que lo cubre |
| --- | --- | --- | --- | --- | --- |
| `delivery` lanza (red caída) | `INCIERTO` terminal | **No** (a propósito, para no duplicar el envío) | Queda fila con `ultimoError`; se pierde la certeza de si Hacienda recibió | Solo la fila del outbox; la cadena de auditoría no recibe nada | `outbox.test.ts:180-207` |
| Hacienda 429 | `PENDIENTE` con `proximoIntentoAt` ≥ 10 min | Sí, hasta 3 intentos en total; luego `INCIERTO` | Se conserva payload; espera agendada | Igual | `outbox.test.ts:122-153` (solo la espera; no el agotamiento) |
| Error retryable (5xx/timeout) | Backoff 1 min, 2 min, tope 10 min | Sí, hasta 3; luego `INCIERTO` | Igual | Igual | **Ninguna** |
| Error no retryable | `INCIERTO` | No | Igual | Igual | `outbox.test.ts:155-178` |
| Store falla antes del envío | La excepción sale; el ítem sigue `PENDIENTE` | Sí, si alguien vuelve a llamar | No se envió nada | Nada | **Ninguna** |
| **Store falla después del envío** | La excepción sale; el ítem quedó `ENVIADO` | **No**: solo se listan `PENDIENTE` | Se pierde la respuesta; el ítem queda trabado para siempre | Nada | **Ninguna** |
| Worker / scheduler | **No existe** | — | El reintento agendado no ocurre solo | — | — |

### 3. Colindantes (fuera de los cuatro nombrados)

- **PAD:** `launchPad` solo se prueba en dry-run y con autorización denegada (`apps/wires-pad-bridge/tests/launch.test.ts:18-38`). Un fallo real de `exec` propaga la excepción; no hay espera ni timeout del archivo de resultado; `readPadResult` de un archivo inexistente lanza `ENOENT`. No hay máquina de estados de ejecución (la tabla `wires_executions` existe en la migración, pero ningún código la usa).
- **MCP y agente:** el servidor MCP convierte cualquier error de puerto en `isError:true` con el mensaje crudo (`apps/wires-mcp/src/server.ts:34-49`), sin `reintentable`, sin código y sin auditoría. El bucle del agente no envuelve las llamadas al toolbox: una caída de `cabys.lookup` o `ledger.suggest_account` aborta la corrida sin propuesta y sin evento (`apps/wires-agent/src/agent.ts:27-88`).

## Hallazgos

### F1 · Una caída de Hacienda o del padrón que devuelve un valor se clasifica como negocio

**Evidencia:** `HaciendaEstado` incluye `"error"` (`packages/wires-core/src/ports.ts:12`), `TaxpayerLookupPort` devuelve `null` para "no encontrado" (`ports.ts:18-22`), y R6/R7 convierten ambos en `ok:false` sin marcar `sistema` (`r6-hacienda-status.ts:4-10`, `r7-emisor.ts:4-17`). En la sonda, `{estado:"error"}` y `null` terminaron en `EXCEPCION` **persistida**, sin `reintentable`. `no_encontrada` cae en el mismo saco aunque puede ser transitorio.

**Por qué importa:** el contrato no obliga al adaptador a lanzar en una caída; un adaptador que "maneja" el error devolviendo `error`/`null` hace que la factura se trate como caso de negocio, no se reintente, y el agente pueda proponer un REJECT por un problema técnico. Además la excepción queda guardada, así que un reintento posterior ni siquiera reevalúa: el prechequeo la devuelve como `DUPLICADO` (ya lo mostró `reports/wave-02/02-review-wires-core.md`, W2-29 y W2-05).

**Relación con lo ya sabido:** es la forma que tomó "H2" de `reports/wave-01/31-error-taxonomy.md` en el código actual.

### F2 · La clasificación sistema/negocio es un `catch` genérico, sin clase, código ni causa persistida

**Evidencia:** `evaluateAllRules` atrapa cualquier excepción y arma `{ok:false, sistema:true, detalle:"error de sistema: <mensaje>"}` (`packages/wires-core/src/rules/index.ts:36-47`). `RuleResult` solo agrega un booleano opcional (`rules/types.ts:7-13`). `IngestService` usa ese booleano para decidir (`ingest.ts:121-145`) y en la auditoría guarda solo los nombres de las reglas, no el error ni el código (`ingest.ts:126-134`). Un `TypeError` de programación también entra como sistema (ya reportado: W2-23).

**Por qué importa:** sin código no hay métrica por tipo, no hay política de reintento por causa, y un bug determinista se reintenta igual que una caída de red. La espera y el máximo de intentos no existen en el core: `reintentable` es un booleano que el llamador interpreta como quiera.

### F3 · Ningún puerto tiene timeout ni cancelación; un `timeout` de firma puede colgar la ingesta y retener el lock

**Evidencia:** `SignatureVerifierPort`, `HaciendaStatusPort` y `TaxpayerLookupPort` no reciben `AbortSignal` ni timeout (`ports.ts:8-22`). R2 hace `await` directo (`r2-signature.ts:4-5`) y las reglas corren en secuencia (`rules/index.ts:31-49`). `KeyedLock` libera en `finally`, pero un `finally` nunca corre si la promesa nunca se resuelve (`packages/core/src/keyed-lock.ts:9-24`).

**Por qué importa:** el caso "timeout de firma" no tiene respuesta: si el adaptador no implementa su propio timeout, la ingesta se cuelga, el lock de esa clave queda tomado y los reintentos se apilan detrás. No hay límite de tiempo por regla ni presupuesto total para `/ingest`.

### F4 · La excepción de sistema no deja registro operativo: ni documento, ni elemento de cola, ni intento, ni código

**Evidencia:** la rama devuelve `documentId:null` y `reintentable:true` (`ingest.ts:136-144`); el evento de auditoría no incluye `uipathQueueItemId` (aunque el request lo trae, `ingest.ts:17-23`), ni `intento`, ni `retryAfter`, ni el mensaje de la excepción (`ingest.ts:126-134`). No hay columna de intentos de ingesta en la migración (`wires_executions.intento` es para salidas, `001_init.sql:181-215`). El único dueño del reintento sería el robot, que no existe (`rpa/uipath/CuadraIngesta/README.md:5`), y la ruta `/ingest` tampoco.

**Por qué importa:** tras agotar reintentos no hay nada en la base que diga "esta factura intentó 3 veces y quedó trabada": el rastro vive solo en Orchestrator y en un log de auditoría que no está correlacionado. La bandeja de la consola no puede mostrarla porque `listPending` filtra documentos y este caso no crea documento.

### F5 · La auditoría del fallo de sistema es mínima, sin redacción y sin eventos de reintento o agotamiento

**Evidencia:** el único evento es `DOCUMENT_RECEIVED` con `{resultado:"ERROR_SISTEMA", clave, reglas:[nombres]}` (`ingest.ts:126-134`). `redactAuditText` existe (`packages/core/src/redact.ts:7-27`) pero ningún escritor la usa; la clave de 50 dígitos va en claro (ya reportado como W2-08). `AuditEventTypeSchema` no tiene `SYSTEM_FAILURE` ni `RETRY_SCHEDULED` (`packages/core/src/schemas/audit.ts:7-19`); `HACIENDA_RESPONSE`, `PAD_LAUNCHED`, `PAD_RESULT`, `QUEUE_CLOSED` y `RULE_EVALUATED` están en el esquema pero **ningún código los emite** (búsqueda en `src/`: solo aparecen `DOCUMENT_RECEIVED` y `EXCEPTION_RAISED`).

**Deuda de store latente:** el enum TypeScript del actor usa mayúsculas (`"SYSTEM"`, `audit.ts:4`) y el `CHECK` de Postgres usa minúsculas (`'system'`, `001_init.sql:242`). Un `AuditSink` Postgres que pase el evento tal cual violaría la restricción en **todos** los eventos, no solo en los de sistema.

### F6 · Un fallo de auditoría no está aislado: tapa el resultado o deja un documento sin bitácora que el reintento ya no repara

**Evidencia:** `saveDocument` y `audit.append` son dos operaciones secuenciales sin transacción (`ingest.ts:188-206`; W2-30). Las sondas mostraron: (a) si la auditoría falla tras el guardado, `ingest()` lanza y el documento queda; el segundo intento devuelve `DUPLICADO` y nunca escribe el evento faltante; (b) si falla en la rama de sistema, el llamador recibe una excepción en vez de `reintentable:true`. En la consola pasa algo análogo con la aprobación: `gate.decide` persiste y después se audita (`apps/wires-console/src/api.ts:117-142`).

**Por qué importa:** un store de auditoría caído convierte un fallo de sistema reintentable en un error opaco, y puede dejar la bitácora incompleta de forma permanente. La cadena de auditoría detecta el borrado de un evento existente, no la ausencia del que nunca se escribió.

### F7 · Los errores de store no se clasifican ni se envuelven; hoy solo se reproducen con fakes, pero el contrato ya los admite

**Evidencia:** `DocumentStorePort` no declara errores (`ports.ts:101-107`); `IngestService` no envuelve `findByClave` (`ingest.ts:92`) ni `saveDocument` (`ingest.ts:188`). El store en memoria no impone unicidad por `(tenant, clave)` ni clona (`store/memory.ts:10-12`), y `updateEstado` lanza `ERR_DOCUMENT_NOT_FOUND` (`memory.ts:37-43`). La migración sí tiene el índice único (`001_init.sql:84-85`), así que la carrera termina en `23505` sin manejar (W2-02/W2-04). `DocumentEstado` incluye `ERROR` (`ports.ts:65-73`) y el `CHECK` de la tabla no (`001_init.sql:66-79`).

**Por qué importa:** cuando exista el store Postgres, una caída de base, un deadlock o la carrera de clave van a salir como `500` genérico del robot, que típicamente lo trata como sistema y reintenta; el reintento puede devolver `DUPLICADO` o chocar de nuevo. No hay sobre de error ni código para distinguir "la base no está" de "esta clave ya existe".

### F8 · En la salida a Hacienda el reintento está codificado por ítem, pero faltan worker, circuit breaker y recuperación de `ENVIADO`/`INCIERTO`

**Evidencia:** `processNextOutboxItem` marca `ENVIADO` **antes** de enviar (`outbox.ts:139-146`), atrapa la excepción del delivery y deja `INCIERTO` sin reintento (`outbox.ts:148-163`), y reprograma 429/retryable con backoff (`outbox.ts:180-208`). El estado `INCIERTO` es terminal: solo se lista `PENDIENTE` (`outbox.ts:114`), no hay función de re-drive en `packages/fiscal-outbox/src/index.ts` y el índice único considera activos `PENDIENTE`, `ENVIADO` e `INCIERTO` (`001_outbox.sql:31-34`). No hay worker ni scheduler en el repo. El backoff produce head-of-line blocking: si el ítem más viejo está en espera, `processNext` devuelve `backoff` y no procesa los demás (`outbox.ts:114-125`). El "circuit breaker" del runbook (`runbook.md:70-73`) no existe: hay backoff exponencial sin jitter y sin breaker.

**Por qué importa:** un crash entre el envío y la persistencia deja el ítem `ENVIADO` para siempre; un agotamiento o error no retryable lo deja `INCIERTO` para siempre. En ambos casos el Mensaje Receptor puede haber llegado a Hacienda y nadie lo reconcilia; si una persona lo relanza a mano, se arriesga el doble envío (T6 del modelo de amenaza).

### F9 · MCP y agente propagan los errores de sistema sin clasificación ni auditoría

**Evidencia:** el handler MCP devuelve `isError:true` con `err.message` crudo (`apps/wires-mcp/src/server.ts:39-49`); las herramientas `hacienda.consult_status` y `hacienda.lookup_taxpayer` llaman a los puertos sin retry (`tools.ts:149-159`). El agente no captura las llamadas de `cabysLookup`, `suggestAccount`, `deadlineCheck`, `createProposal` ni `explainException` (`apps/wires-agent/src/agent.ts:46-88`).

**Por qué importa:** el consumidor (modelo o persona) recibe un texto de error sin `reintentable`, y una caída del padrón puede abortar la corrida del agente sin propuesta y sin evento de auditoría.

### F10 · Cobertura de pruebas de errores de sistema: casi nula para los cuatro orígenes

**Evidencia:** las únicas pruebas son la caída de Hacienda en R6 (`ingest.test.ts:92-104`) y tres de outbox (429, no retryable, delivery lanzado: `outbox.test.ts:122-207`). Los helpers no ofrecen forma de hacer lanzar firma ni padrón (`helpers.ts:15-24,36-37`), y no hay ningún test de store ni de auditoría que fallen. La suite completa tiene además 1 fallo ajeno hoy (consola, `Host` no loopback).

## Riesgos

| # | Riesgo | Evidencia | Severidad |
| --- | --- | --- | --- |
| 1 | Una caída de Hacienda/padrón se trata como negocio y no se reintenta; la factura puede terminar rechazada o vencida | F1; `ports.ts:12-22`; sondas | Alta |
| 2 | Un `timeout` de firma cuelga la ingesta y bloquea la clave indefinidamente | F3; `keyed-lock.ts:9-24` | Alta |
| 3 | Un fallo de store/auditoría deja la bitácora incompleta de forma permanente y enmascara la excepción de sistema | F6; sondas; W2-30 | Alta |
| 4 | `ENVIADO` o `INCIERTO` sin recuperación: Mensaje Receptor sin reconciliar, o doble envío si se relanza a mano | F8; `outbox.ts:139-163`; `001_outbox.sql:31-34` | Alta |
| 5 | Sin contador de intentos ni correlación con la cola, el agotamiento de reintentos no se puede detectar en wires | F4 | Alta |
| 6 | Los bugs deterministas se reintentan igual que caídas de red | F2; W2-23 | Media-alta |
| 7 | Un `AuditSink` Postgres rechaza todos los eventos por el enum de actor en mayúsculas | F5; `audit.ts:4` vs `001_init.sql:242` | Media (latente) |
| 8 | La suite verde da falsa confianza: ninguno de los cuatro orígenes salvo Hacienda/R6 está cubierto | F10 | Media |

## Propuestas

### P1 · Contrato de error tipado y resultados discriminados en los puertos

Reusar la taxonomía de `reports/wave-01/31-error-taxonomy.md` (P1-P4) en este repo: `RuleResult` con `clase`/`codigo`/`reintentable`/`retryAfterMs`, y puertos que distingan resultados:

```ts
type HaciendaStatus = { tipo: "aceptada" | "rechazada" | "no_encontrada"; detalle?: string }
                    | { tipo: "error"; codigo: "UPSTREAM_TIMEOUT" | "UPSTREAM_UNAVAILABLE" | "RATE_LIMITED"; retryAfterMs?: number };
type TaxpayerLookup = { tipo: "encontrado"; nombre: string; activo: boolean }
                    | { tipo: "no_encontrado" }
                    | { tipo: "error"; codigo: string; retryAfterMs?: number };
```

Eliminar `"error"` del enum de negocio y no mapear `null` a "no encontrado" sin que el adaptador lo declare. `no_encontrada` de Hacienda no se rechaza: se trata como ambiguo con un reintento diferido.

**Criterio de aceptación:** un fake que lanza timeout produce `SISTEMA`/`reintentable=true` y **no** `R6=false`; un fake que devuelve `rechazada` produce `NEGOCIO`/no reintentable; `error` produce `SISTEMA`; `no_encontrada` no produce REJECT.

### P2 · Timeout y cancelación por puerto y por regla

Agregar `signal?: AbortSignal` a los puertos de red y un `withTimeout(promise, ms)` en el runner (o en cada adaptador). Un timeout debe convertirse en `RuleResult` de sistema con código `UPSTREAM_TIMEOUT`, y el lock debe liberarse aunque la promesa original siga pendiente (el timeout compite contra la promesa, no la espera).

**Criterio de aceptación:** un puerto que nunca resuelve produce `ERROR` + `reintentable=true` dentro del presupuesto (por ejemplo, 10 s en tests), y una segunda ingesta de la misma clave no queda bloqueada.

### P3 · Registro de intento de ingesta y correlación con la cola

Persistir un intento por llegada (tabla `wires_ingest_attempts` o evento de auditoría dedicado) con: `ingestAttemptId`, `tenantId`, `clave`, `xmlSha256`, `queueItemId`, `intento`, `estado`, `errorClase`, `errorCodigo`, `retryAfterMs`, `creadoEn`. La respuesta de `/ingest` debe devolver el mismo `ingestAttemptId` y `reintentable`, y el robot debe usar `Idempotency-Key = queueItemId` para que un reintento devuelva el mismo recibo en vez de un `DUPLICADO` engañoso.

**Criterio de aceptación:** tres intentos del mismo XML dejan tres registros correlacionados (o un contador), el cuarto dice "agotado", y el documento no se duplica.

### P4 · Auditoría y persistencia atómicas; la auditoría nunca tapa el resultado

Dos cambios mínimos: (a) guardar documento y evento en una misma unidad de trabajo (transacción Postgres o outbox de auditoría); (b) si la auditoría falla, devolver igual el `IngestResult` con `auditoria: "FALLIDA"` y encolar el evento para reintento, en vez de lanzar. Aplicar `redactAuditText` en el borde del escritor y agregar `SYSTEM_FAILURE`, `RETRY_SCHEDULED` y `RETRY_EXHAUSTED` al enum de eventos.

**Criterio de aceptación:** un sink que lanza no cambia el resultado de la ingesta; el evento se recupera después; el payload no contiene la clave de 50 dígitos en claro.

### P5 · Recuperación del outbox y auditoría de sus transiciones

- Lease con `worker_id` y `lease_expires_at`; un ítem `ENVIADO` vencido pasa a `INCIERTO` (nunca a `PENDIENTE` automáticamente), y antes de cualquier reenvío se consulta el estado del comprobante en Hacienda para reconciliar.
- Comando/API de re-drive para `INCIERTO` con actor y motivo, y bloqueo del re-drive si la aprobación ya no es válida.
- Emitir `HACIENDA_RESPONSE`, `RETRY_SCHEDULED` y `OUTBOX_UNCERTAIN` en la bitácora encadenada.
- Procesar el siguiente ítem listo en vez de devolver `backoff` por el más viejo; agregar jitter.
- Circuit breaker compartido para Hacienda (o documentar explícitamente que no se implementa en el MVP).

**Criterio de aceptación:** simular un crash después de `delivery.send`; el ítem queda `INCIERTO` (no `PENDIENTE`), no se reenvía solo, y el re-drive exige reconciliación. Un 429 no martilla antes de 10 minutos aunque haya otros ítems.

### P6 · Matriz de pruebas de fallos (la que hoy falta)

Casos mínimos, con un fake por puerto que (a) lanza, (b) nunca resuelve, (c) devuelve el error de dominio:

1. R2 firma: lanza / cuelga / inválida.
2. R6 Hacienda: lanza / `error` / `no_encontrada` / `rechazada`.
3. R7 padrón: lanza / `null` / inactivo.
4. Store: `findByClave` lanza; `saveDocument` lanza; `23505` simulado.
5. Auditoría: lanza antes del save / después del save / en la rama de sistema.
6. Outbox: 429 hasta agotar; 5xx retryable hasta agotar; delivery lanza; crash después del envío; store falla en cada `update`.
7. PAD: launch falla; resultado ausente; resultado desincronizado; cancelado.

Cada test debe assertar: estado devuelto, `reintentable`, documento persistido o no, eventos de auditoría, ausencia de efectos laterales duplicados y que un segundo intento sea idempotente.

### P7 · Alinear contratos antes de que exista un store Postgres

`AuditActorTypeSchema` (mayúsculas) contra el `CHECK` del actor (minúsculas), `DocumentEstado` contra el `CHECK` de `wires_documents`, y el manejo de `23505` como `DUPLICADO`. Un test puede leer la migración y comparar los enums, como ya propuso `reports/wave-02/02-review-wires-core.md` (W2-16).

### P8 · MCP y agente: error estructurado, no aborto silencioso

El servidor MCP debe devolver un sobre `{clase, codigo, reintentable, retryAfterMs, detalle}` en vez del mensaje crudo, y el bucle del agente debe atrapar fallos de herramientas de lectura: si es sistema, registrar `SYSTEM_FAILURE` y no crear propuesta con datos incompletos.

## Qué no verifiqué

- No probé Hacienda, el padrón ni la firma reales: en este repo no hay adaptadores reales, solo dobles offline. Todo lo que digo de sus excepciones es del contrato de los puertos, no de un servicio vivo.
- No corrí Postgres ni apliqué las migraciones: el desajuste del enum de actor y las consecuencias de `23505` son análisis del SQL, no un incidente reproducido.
- No probé el robot de UiPath ni Orchestrator: `Main.xaml` no existe y no hay tenant. La semántica de `MaxRetry` y el cierre de la cola vienen de la documentación y del README del robot, no de una observación.
- No probé Power Automate Desktop ni el launcher `ms-powerautomate:` en Windows: los tests de PAD son de dry-run y de parseo del resultado.
- No verifiqué el comportamiento concreto del SDK de Hacienda (`@dojocoding/hacienda-sdk`) porque no es dependencia de este repo: no sé qué excepciones lanza ni si distingue 429 de rechazo.
- No investigué el fallo ajeno de la suite (consola, `Host` no loopback); solo lo reporto como estado observado.
- Las sondas con `tsx -e` usaron fakes sobre el runtime real, no datos reales; miden el comportamiento del código ante fallos simulados, no tasas de error en producción.
