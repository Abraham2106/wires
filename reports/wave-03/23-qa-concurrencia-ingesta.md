# 23 · QA de concurrencia de ingesta: candado en proceso vs índice único de Postgres

- **Repo:** `C:\Users\solan\Documents\Personal\Hacks\wires`
- **Fecha:** 2026-12-14
- **Tarea:** acotada de solo lectura. No se editó código ni configuración; este informe es el único archivo escrito.
- **Insumos:** spec `C:\Users\solan\Downloads\spec-bot-rpa.md` (flujo 1 y sección de pruebas), `packages/wires-core/src/ingest.ts`, `packages/wires-core/src/ports.ts`, `packages/wires-core/src/store/memory.ts`, `packages/wires-core/src/offline-runtime.ts`, `packages/core/src/keyed-lock.ts`, `packages/core/src/audit-chain.ts`, `packages/wires-core/migrations/001_init.sql`, `packages/wires-core/tests/ingest.test.ts`, `apps/wires-console/src/{server,http-utils,api}.ts`, `docs/wires/seguridad.md`, `package.json` y `.github/workflows/ci.yml`; informes vecinos 28 (esquema), 30 (idempotencia), 22 (auditoría), 09 (cobertura), 15 (compuerta) y `wave-02/02-review-wires-core.md`.
- **Método:** lectura estática más tres sondas ejecutables con `tsx`/`vitest` ya instalados (no se instaló nada). No se levantó Postgres: no existe adaptador Postgres ni driver en el repo. Cada sonda está abajo con su salida textual.

> **Nota de concurrencia del árbol:** el repo se estaba editando mientras se hacía esta revisión. Entre dos lecturas, `apps/wires-console/src/server.ts` pasó de no tener endpoint a tener `POST /ingest`. Los hallazgos se fijaron al snapshot de hashes de abajo y se releyeron contra él; si el árbol se movió después, hay que revalidar.

## Snapshot revisado

SHA-256 de los archivos que sustentan los hallazgos, tomados estables al inicio y al final de la revisión:

```text
8c33bd1cb27e343ad688dc55a56f5b1c2503857f3ad0d9295fcce0f53275ea73  packages/wires-core/src/ingest.ts
1dd5dddbf206aceaecc952166166358e94004c7fce00b96227980470eca075ea  packages/core/src/keyed-lock.ts
41d0dda6579517abe6ada22114fd435cc7f74ba06c84808a085f3d57c81c4e1a  packages/wires-core/src/store/memory.ts
d314da70574de04f0819d923a9dc6b296377f29b603807bd54eda2f609ae937e  packages/wires-core/src/ports.ts
1af4fda4d05c3b72d771a9563784d30d4dcf52afde8d7e88d8ff432ba0aec7cf  packages/wires-core/migrations/001_init.sql
dd65105af83860a97310085f729390a3a1a602ce5f3a6e8689bb95ffd101634c  packages/wires-core/tests/ingest.test.ts
f0540918980719c7914c0c6fb4da6893108afb077fdc3c41fad63fcb15de9b6f  apps/wires-console/src/server.ts
44f26464c29badf47933dd311cf724358e4cbc1a256bca4908ad03cdb2248e60  packages/core/src/audit-chain.ts
0c213612fc6b5146d5e8a1d55465172e302ddbc6e2b3e596010186bc0bb2b391  apps/wires-console/src/api.ts
2b5c99b6245a513e6843bff007a36ca1f98479e0907439ebd004614c0b725855  apps/wires-console/src/http-utils.ts
```

## Contexto

La ingesta de una factura tiene dos barreras de exclusión mutua con alcances distintos:

| Barrera | Dónde vive | Alcance | Qué garantiza | Qué no garantiza |
| --- | --- | --- | --- | --- |
| `KeyedLock` en `IngestService` | `ingest.ts:50`, `keyed-lock.ts:6-26` | Una **instancia** de `IngestService`, es decir un proceso y un runtime | Serializa dos ingestas del mismo `tenant:clave` dentro de ese proceso: el prechequeo `findByClave` (`ingest.ts:92`), las reglas (`:113`) y el `saveDocument` (`:188`) no se intercalan | No cruza procesos ni instancias; no cubre otras claves; no cubre la auditoría; no tiene timeout |
| `UNIQUE (tenant_id, clave)` | `001_init.sql:84-85` | Toda la base compartida | Rechaza la segunda fila de la misma clave cuando la primera ya commiteó | No traduce el rechazo a un resultado de negocio, no evita el trabajo duplicado previo y no cubre la identidad de cola/artefacto ni la cadena de auditoría |

El comentario de `ingest.ts:46-47` declara exactamente ese reparto ("en Postgres el índice único es la barrera entre procesos"). El problema es que la segunda barrera hoy no está cableada: **no existe adaptador Postgres** (`DocumentStorePort` solo lo implementa `InMemoryDocumentStore`, `store/memory.ts:7`), ningún `package.json` declara driver `pg`/`postgres`, no hay runner de migraciones y el CI no levanta Postgres (`.github/workflows/ci.yml:22-53`). Lo único que existe de Postgres es el DDL `001_init.sql` y la migración de la compuerta. Por eso hoy todo lo que se ejecuta usa memoria, donde la unicidad no existe, y la afirmación "el índice único es la barrera entre procesos" es una intención de diseño, no un comportamiento observado.

El endpoint `POST /ingest` de la consola (`server.ts:48-70`) llama a `runtime.ingestService.ingest` de un único runtime en memoria (`server.ts:19`, `:61-66`): dos procesos servidor tienen dos memorias independientes y dos `KeyedLock` independientes. La consola además mapea `reintentable` a 503 y todo lo demás a 200 (`server.ts:67-68`), y cualquier excepción no HTTP a 500 (`server.ts:97-105`).

## Hallazgos

Severidad: **Alta** = permite doble registro, rompe el manejo de duplicados o deja la evidencia de auditoría inconsistente en el camino real; **Media** = lo permite bajo una condición adicional o degrada la operación; **Baja** = higiene o robustez.

### Q-01 · Alto · El candado es por instancia, no por proceso ni por base

**Evidencia:** `IngestService` crea su propio `KeyedLock` como campo de instancia (`ingest.ts:50`), y `KeyedLock` guarda las cadenas en un `Map` de esa instancia (`keyed-lock.ts:7`). Cada `createOfflineRuntime()` crea un `IngestService` nuevo (`offline-runtime.ts:158`). La única prueba concurrente del repo usa **una sola** instancia (`ingest.test.ts:49-59`).

**Sonda ejecutable (simula el índice único con un store que hace chequeo y alta atómicos):** dos instancias de `IngestService` sobre el mismo store, XML idéntico, ambas forzadas a llegar al alta antes de que ninguna escriba:

```text
ok: EN_REVISION
reject: 23505 unique violation en wires_documents_tenant_clave_idx
documentos en bandeja: 1
```

Es decir: el candado en proceso no serializa nada entre instancias (equivalente a dos procesos), y la violación de unicidad sale cruda. La simulación reproduce el comportamiento atómico del índice de Postgres; no es Postgres real.

**Impacto:** dos worker/consola/robot que ingestan la misma factura contra la misma base compiten; uno pierde con una excepción no manejada. El candado solo protege el caso de un único servidor, que es el caso de la demo, no el de producción.

### Q-02 · Alto · Si el save falla por conflicto, la excepción no se maneja en ningún lado

**Evidencia:** `await this.deps.store.saveDocument(record)` (`ingest.ts:188`) no está en `try/catch`; `DocumentStorePort.saveDocument` no declara error de dominio (`ports.ts:101-107`); no hay `ON CONFLICT` ni traducción de `23505` en el repo (grep sin coincidencias). La auditoría del intento se escribe **después** del save (`ingest.ts:190-206`), así que el proceso perdedor no deja rastro del intento.

Secuencia concreta en el camino real:

1. A y B leen `findByClave` → `null` (`ingest.ts:92`).
2. Ambos corren R1-R8 (llamadas a Hacienda, padrón, CABYS) y arman un `documentId` nuevo (`:162`).
3. A inserta y commitea.
4. B inserta: en Postgres espera el bloqueo del índice único, A commitea y B recibe `23505`.
5. `processParsed` rechaza; `locks.run` libera en `finally`; `ingest()` rechaza.
6. En `POST /ingest`, el error no es `HttpError`: responde **500 `ERR_INTERNAL`** con el mensaje de Postgres (`server.ts:97-105`), no 200 `DUPLICADO` ni 503.
7. Orchestrator ve un 5xx y lo trata como excepción de sistema: reintenta hasta 3 veces (spec, flujo 1, paso 5). El reintento encuentra la fila de A y recién ahí responde `DUPLICADO`.
8. Si el robot no reintenta, el elemento de cola queda fallido; y B gastó consultas externas (Hacienda, padrón, CABYS) para terminar en error.

Además, en Postgres una violación de unicidad **aborta la transacción**: capturar el error y seguir usando la misma conexión exige `SAVEPOINT` o, mejor, `INSERT ... ON CONFLICT`. Un `try/catch` ingenuo alrededor del insert no alcanza.

**Impacto:** el duplicado concurrente se comporta como error de sistema, no como duplicado de negocio; ruido de reintentos, cola trabada y dependencia de que el reintento exista para reconciliar.

### Q-03 · Alto · La rama "R4 en rojo" igual inserta un documento nuevo

**Evidencia:** cuando R4 da `ok: false`, se fija `estado = "DUPLICADO"` (`ingest.ts:154-155`), pero el flujo continúa: genera `documentId = randomUUID()` (`:162`) y llama `saveDocument` (`:188`).

**Sonda ejecutable** (puerto de duplicados en rojo, store vacío):

```text
estado devuelto: DUPLICADO | fila guardada: DUPLICADO 7fa4f085-9a2e-4017-a0f4-e766e1162e69
```

**Impacto:** en memoria queda un segundo documento con la misma clave (doble registro). En Postgres es la vía más directa al `23505`: en la carrera entre procesos, B puede ver la fila de A en R4 (o en una réplica) después de que su `findByClave` dio `null`, entrar a esta rama e intentar insertar igual. Es el hallazgo W2-04 de la revisión anterior, todavía presente en el snapshot.

### Q-04 · Alto · El índice único cubre solo `clave`: la misma unidad de trabajo puede entrar dos veces

**Evidencia:** `uipath_queue_item_id` tiene índice **no único** (`001_init.sql:92-94`); no hay `UNIQUE (tenant_id, xml_sha256)` ni recibo de ingesta por mensaje/adjunto. El candado usa `${tenantId}:${clave}` (`ingest.ts:81`), así que dos intentos del mismo elemento de cola con clave distinta (PDF/OCR, clave corregida, XML sin clave) ni siquiera comparten candado. El informe 30 (H1-H3, H9) e informe 28 (S-B7) ya lo desarrollan.

**Impacto:** el índice único protege la identidad fiscal `clave`, no la identidad operativa `messageId+adjunto` ni `queueItem`. Un reintento del robot puede crear un segundo documento aunque el índice funcione perfecto.

### Q-05 · Media · `KeyedLock` no borra sus entradas: fuga de memoria medida

**Evidencia:** `keyed-lock.ts:15` guarda en el mapa `previous.then(() => current)`, pero `keyed-lock.ts:21` compara `this.chains.get(key) === current`. `.then` siempre devuelve una promesa nueva, así que la comparación es siempre falsa y la entrada no se borra nunca.

**Sonda ejecutable** (tres `run`, dos claves, todas terminadas):

```text
results: 1,2,3
chains retenidas tras terminar: 2
```

**Impacto:** en un servidor de larga vida, el mapa crece con cada `tenant:clave` distinta (y con cada `documentId` en la compuerta) y retiene promesas ya resueltas: fuga lenta hasta OOM. No rompe la serialización (la cadena FIFO funciona), pero sí el ciclo de vida. Además no hay timeout: un `fn` colgado bloquea para siempre todas las ingestas posteriores de esa clave, y la cola de espera no tiene tope.

### Q-06 · Alto · La auditoría no está serializada entre procesos y el génesis se puede bifurcar en silencio

**Evidencia:** el sink en memoria encadena con `events.at(-1)` (`offline-runtime.ts:30-38`), que en un proceso es secuencial, pero no hay implementación Postgres. En el DDL, `UNIQUE (tenant_id, prev_hash) WHERE prev_hash IS NOT NULL` (`001_init.sql:257-259`) impide dos sucesores del mismo padre: dos procesos que lean la misma cola calculan el mismo `prev_hash` (`audit-chain.ts:19-29`) y el segundo insert falla con `23505`. Peor: el índice excluye `NULL`, y en Postgres dos `NULL` son distintos, así que **dos primeros eventos concurrentes de un tenant entran ambos** y la cadena queda bifurcada; el comentario de `001_init.sql:280-281` afirma lo contrario (ya visto en 28 S-G3 y 22).

**Impacto:** en concurrencia, o la ingesta falla al auditar (y el documento puede quedar sin evento, porque save y audit no son transaccionales), o la cadena se bifurca y `verifyAuditChain` (`audit-chain.ts:36-66`) deja de poder verificarla. La auditoría es la evidencia central del sistema; una cadena rota por concurrencia la invalida entera.

### Q-07 · Media · `/ingest` no distingue el conflicto: 500 en vez de duplicado o reintento

**Evidencia:** `server.ts:67-68` solo mapea `reintentable` a 503; el `23505` cae en el catch-all 500 (`server.ts:97-105`). Tampoco hay un código de negocio para "clave ya registrada" más allá del `IngestResult.estado = DUPLICADO` que se responde 200 en el camino secuencial. El informe 44 (H7) ya propone un mapeo explícito de `IngestResult` a códigos (200/409/422/503).

**Impacto:** el contrato HTTP con el robot no distingue "duplicado, cerrá el elemento" de "error de sistema, reintentá": ambos pueden terminar en reintento o en fallo según el camino.

### Q-08 · Media · La suite verde da falsa confianza sobre concurrencia

**Evidencia:** `vitest run packages/wires-core/tests/ingest.test.ts` → **9 pruebas en verde (2,44 s)**, incluida la de concurrencia (`ingest.test.ts:49-59`). Esa prueba usa una instancia y el store en memoria, donde no hay unicidad: pasaría igual con el candado roto entre procesos y no ejerce el `23505`. No hay ninguna prueba contra Postgres ni de dos conexiones/procesos (coincide con 09 H5 y `15-verificacion-compuerta.md`).

**Impacto:** una regresión del candado (clave equivocada, instancia por request, limpieza rota) o del manejo del índice único no la detecta ningún test.

## Riesgos

| # | Riesgo | Impacto | Probabilidad hoy | Señal temprana |
| --- | --- | --- | --- | --- |
| R1 | Doble registro de la misma clave en memoria (dos instancias/procesos) | Propuesta y Mensaje Receptor duplicados | Alta en tests; media en la demo de un solo proceso | Dos filas con la misma `clave` |
| R2 | `23505` sin manejar → 500 → reintentos de Orchestrator | Cola trabada, cuota externa desperdiciada, error genérico para el robot | Alta al conectar el primer store Postgres | `duplicate key ... wires_documents_tenant_clave_idx` en el 500 |
| R3 | Bifurcación de la cadena de auditoría o `23505` al auditar en dos procesos | Evidencia fiscal no verificable | Alta con appends concurrentes | Dos eventos con `prev_hash IS NULL`; `verifyAuditChain` en rojo |
| R4 | Documento guardado sin evento de auditoría (save y audit no transaccionales) | Fila sin trazabilidad al correo | Media | Documento sin `DOCUMENT_RECEIVED` |
| R5 | Fuga de memoria del `KeyedLock` | OOM en un proceso de larga vida | Alta (medida) | `chains.size` crece sin bajar |
| R6 | Rama R4-rojo inserta un `DUPLICADO` espurio | Doble registro o `23505` garantizado | Alta | Fila `DUPLICADO` con id nuevo |
| R7 | Dos intentos de la misma cola/adjunto con clave distinta | Doble documento esquiva el índice | Media | Mismo `uipath_queue_item_id` o `xml_sha256` en dos filas |
| R8 | Deadlock si dos transacciones toman locks en orden distinto (documento ↔ cola de auditoría) | Ingests abortadas con `40P01` | Baja | Errores de deadlock al implementar el store |

## Propuestas

### P0 · Antes de escribir el primer store Postgres

**P0-1 · Contrato explícito de conflicto en el store.** Cambiar `DocumentStorePort.saveDocument` por un resultado discriminado (`{ created: true, document } | { created: false, existing }`) o un error de dominio `DuplicateClaveError`. El adaptador Postgres usa:

```sql
INSERT INTO wires_documents (...) VALUES (...)
ON CONFLICT (tenant_id, clave) DO NOTHING
RETURNING id;
-- si no devuelve fila: SELECT * FROM wires_documents WHERE tenant_id = $1 AND clave = $2;
```

y `IngestService` mapea "ya existía" a `DUPLICADO` con el `documentId` existente y su evento de auditoría. Nunca debe escapar un `23505` crudo. `ON CONFLICT (tenant_id, clave)` solo funciona porque el índice es exactamente ese (es un unique simple, no parcial: `001_init.sql:84-85`).

**P0-2 · Arreglar la rama R4-rojo.** Si R4 da rojo: no generar `documentId` ni insertar. Reconsultar por clave; si aparece, devolver `DUPLICADO` con ese id; si no aparece (réplica con lag), devolver `ERROR` reintentable, nunca insertar. Un documento no debe nacer en estado `DUPLICADO`.

**P0-3 · Save + auditoría en una transacción.** Adaptador Postgres que haga insert del documento y append del evento en la misma transacción, con el append serializado por tenant: `pg_advisory_xact_lock(hashtextextended(tenant_id::text, 0))` o `SELECT ... FOR UPDATE` sobre una fila cabeza `wires_audit_heads(tenant_id PRIMARY KEY, last_event_hash)`. Agregar `UNIQUE (tenant_id) WHERE prev_hash IS NULL` al DDL para cerrar el génesis. Sin esto, P0-1 resuelve el documento pero no la evidencia.

**P0-4 · Arreglar `KeyedLock`.** Guardar la promesa encadenada y compararla en el `finally`:

```ts
const tail = previous.then(() => current);
this.chains.set(key, tail);
// finally:
if (this.chains.get(key) === tail) this.chains.delete(key);
```

Agregar test unitario que afirme `chains.size === 0` al terminar, y decidir explícitamente si `run` acepta un timeout/cancelación o si todo `fn` debe traer el suyo.

**P0-5 · Identidad operativa además de la fiscal.** `UNIQUE (tenant_id, uipath_queue_item_id) WHERE uipath_queue_item_id IS NOT NULL` y/o recibo de ingesta por `(message_id, attachment_id, sha256)` (informe 30, P1). Decidir si `xml_sha256` también es identidad de dedupe.

**P0-6 · Mapeo HTTP del resultado.** `DUPLICADO` → 200 (o 409, pero idempotente con `documentId`, no error de sistema); `ERROR reintentable` → 503; `EXCEPCION/ARCHIVADO` → 200/422 según contrato; excepción inesperada → 500 sin filtrar el mensaje de la base.

## La prueba de integración que hace falta (dos procesos reales)

### Qué falta para poder escribirla

1. Driver de Postgres (`pg` o `postgres`) como dependencia de test.
2. `PostgresDocumentStore` y `PostgresAuditSink` reales (hoy no existen).
3. Runner de migraciones que aplique `001_init.sql` en una base efímera.
4. Servicio `postgres:16` en CI (o `WIRES_TEST_DATABASE_URL` inyectado) y la prueba `skip` cuando la variable no esté definida, para que la suite por defecto siga offline.
5. Un harness hijo ejecutable que arme el runtime contra la base desde `DATABASE_URL` y lea el XML de un argumento.

### Fase 0 · Sin Postgres (se puede hacer hoy, es un test que documenta el problema)

Dos procesos de `startServer()` en puertos distintos (cada uno con su runtime en memoria), el mismo XML enviado a ambos `POST /ingest`, y consulta de `/api/documents` en cada uno: hoy **ambos** responden 200 `EN_REVISION` y cada proceso tiene su documento. Prueba que el candado no cruza procesos; no puede probar el arreglo, solo el defecto.

### Fase 1 · Con Postgres (la prueba que hace falta)

```text
padre (vitest)
  ├─ aplica migraciones en base efímera
  ├─ spawn hijo A y hijo B (node --import tsx ingest-child.ts)
  │    cada hijo: lee DATABASE_URL, tenant, ruta del XML; abre su propio Pool;
  │    avisa READY por stdout; espera GO por stdin
  ├─ espera READY de ambos
  ├─ escribe GO a ambos  (barrera: ninguno arranca antes que el otro)
  ├─ barrera dentro del puerto R4: el hijo avisa AT_R4 y espera GO_R4
  │    (así ambos pasaron findByClave antes de que ninguno inserte)
  ├─ junta los JSON de resultado y los exit codes
  └─ asserta contra la base
```

Assertos mínimos, por ronda (tenant y clave nuevos por ronda):

| # | Asserto | Por qué |
| --- | --- | --- |
| A1 | Ambos hijos terminan con exit code 0 | Hoy el perdedor muere con `23505` (control negativo) |
| A2 | `count(*) FROM wires_documents WHERE tenant_id=$1 AND clave=$2` = 1 | La condición central |
| A3 | Un resultado `EN_REVISION`/`EXCEPCION` y el otro `DUPLICADO` con el **mismo** `documentId` | El duplicado es de negocio y reutiliza el id |
| A4 | `count(*)` de eventos `DOCUMENT_RECEIVED` para esa clave = 1; a lo sumo un `EXCEPTION_RAISED` R4 del perdedor | La auditoría no se duplica ni se pierde |
| A5 | `count(*) FROM wires_audit_events WHERE tenant_id=$1 AND prev_hash IS NULL` = 1 y la cadena se recorre linealmente desde el génesis | No hay bifurcación |
| A6 | Todo documento del tenant tiene al menos un evento de auditoría | Save + audit atómicos |
| A7 | Repetir la pareja: sigue habiendo 1 documento, ambos `DUPLICADO`, sin evento `DOCUMENT_RECEIVED` nuevo | Idempotencia de la petición |
| A8 | 20 rondas: A1-A6 valen en todas; cero flakes | Cazar interleavings |
| A9 | Escenario 2: dos procesos con claves **distintas** a la vez → 2 documentos y cadena lineal (sin `23505` en auditoría) | Prueba la serialización de la cadena |
| A10 | Escenario 3: matar el hijo A entre el INSERT y el COMMIT → no queda ni documento ni evento, o quedan ambos; nunca documento sin evento | Ventana de crash |
| A11 | `stderr` de los hijos no contiene `23505` ni `duplicate key` | Ningún conflicto sale crudo |

Control negativo obligatorio: correr la misma prueba contra el código actual (sin P0-1) y verificar que **falla** con A1 (`23505` en el perdedor). Una prueba de concurrencia que no falla contra el código defectuoso no prueba nada.

## Qué no verifiqué

- **No ejecuté Postgres.** No hay driver, ni adaptador, ni base en el repo; el `23505` lo reproduje con un store en memoria que impone unicidad atómica, que imita el comportamiento del índice pero no es el motor real. Los tiempos de bloqueo, deadlocks y el comportamiento exacto de `ON CONFLICT` son razonamiento sobre documentación de Postgres, no medición.
- **No escribí ni corrí la prueba de dos procesos.** El diseño de arriba no está implementado, y la Fase 0 tampoco.
- **No corrí la suite completa**: solo `ingest.test.ts` (9 pruebas verdes) y las sondas `tsx` citadas. No instalé nada.
- **No verifiqué el comportamiento de Orchestrator** ante un 500 (cantidad real de reintentos, si reutiliza el elemento, si cierra como excepción de sistema o de negocio); lo tomo del spec y del README del robot, no de un tenant real.
- **No revisé la compuerta en profundidad**: su `KeyedLock` (`gate.ts:30,51,105,153`) tiene el mismo límite entre procesos y la misma fuga; el detalle está en `15-verificacion-compuerta.md` y en la ola 02.
- **No hay historial git ni se corrió git** (tarea acotada): no comparé versiones ni atribuí cambios. El snapshot por hash es lo único que fija lo revisado.
