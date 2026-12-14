# 36 · Integridad de la bitácora de auditoría

Fecha: 14 dic 2026 · Repo: `C:\Users\solan\Documents\Personal\Hacks\wires` · Modo: solo lectura.
Este documento es el único archivo escrito. No instalé dependencias, no toqué git, no corrí Postgres ni migraciones.

**Veredicto corto:** la cadena en memoria está bien construida para lo que es (detecta alteración, borrado del medio y reordenamiento), pero hoy **no es evidencia**: no persiste, no está anclada, los eventos guardados se pueden mutar por referencia y la consulta de "filas sin aprobación válida" no existe como código. Los dos agujeros que importan son el **truncado/reescritura sin ancla** y la **ausencia de persistencia append-only**.

## Contexto

El tema es la bitácora como evidencia: qué garantiza hoy el encadenamiento, qué pasa con la concurrencia al anexar, qué detecta la verificación, qué ocurre si un evento se borra o se reordena, y qué falta para que la cadena pruebe algo frente a un tercero.

Lo que existe hoy (snapshot leído en esta sesión):

| Pieza | Ubicación | Estado real |
| --- | --- | --- |
| Cálculo de hash, append y verificador | `packages/core/src/audit-chain.ts:11-66` | Implementado |
| Esquema Zod del evento | `packages/core/src/schemas/audit.ts:23-45` | Implementado |
| Tests del encadenamiento | `packages/core/tests/audit-chain.test.ts` | 10 tests, pasan |
| Único adaptador del puerto | `packages/wires-core/src/offline-runtime.ts:30-47` (`InMemoryAuditSink`) | En memoria |
| Puerto de auditoría | `packages/wires-core/src/ports.ts:49-51` | Solo `append`; sin lectura ni verificación |
| Tabla `wires_audit_events` | `packages/wires-core/migrations/001_init.sql:223-267` | DDL sin escritor en TS |
| Métrica "filas sin aprobación válida" | `evals/wires/metrics.md:120-143` | Fórmula en prosa, sin SQL ni código |
| Documentación de seguridad | `docs/wires/seguridad.md:77,109` | Desactualizada: dice que no hay escritor ni verificador |

Cómo lo verifiqué:

- `corepack pnpm vitest run packages/core/tests/audit-chain.test.ts` → 10/10 tests pasan.
- Un script de solo lectura pasado por stdin a `node --import tsx` (no escribió archivos) contra los módulos reales: `appendAuditEvent`, `verifyAuditChain`, `sha256CanonicalJson` y `createOfflineRuntime`. Resultados citados abajo como "evidencia N".

```text
1 completa: {"ok":true}
2 cola borrada (eventos 0..1): {"ok":true}
3 todo borrado []: {"ok":true}
4 primer evento borrado: {"ok":false,"index":0,"reason":"el primer evento debe tener prevHash null"}
5 reordenado: {"ok":false,"index":1,"reason":"prevHash no coincide con el eventHash del evento anterior"}
6 medio reemplazado y reencadenado: {"ok":true}
7 cadena con cambio de tenant: {"ok":true}
8 append sin schema (campos faltantes): {"id":"81a7b9df-...","prevHash":null,"eventHash":"38fd4832..."}
9 NaN vs null hashean igual: true
10 undefined vs ausente hashean igual: true
11 runtime eventos: 2 verify: {"ok":true}
12 tras mutar el ultimo devuelto por list(): {"ok":false,"index":1,"reason":"eventHash no coincide con el contenido recalculado del evento"}
13 tras mutar y recomputar eventHash: {"ok":true}
14 50 appends concurrentes: 50 {"ok":true}
15 dos runtimes, primer prevHash de cada uno: null null
```

## Hallazgos

Severidad según el impacto sobre la garantía que la bitácora promete. Los hallazgos de persistencia y anclaje que ya estaban en `reports/wave-01/22-audit-chain-integrity.md` se retoman solo con el estado actual: el código nuevo no los resolvió.

### A. Encadenamiento en memoria

**H-A1 · Alto · La cadena vive solo en RAM y no tiene adaptador persistente.**
`InMemoryAuditSink` (`offline-runtime.ts:30-47`) es el único `AuditSinkPort` del repo. No hay ningún `INSERT INTO wires_audit_events` en TypeScript (grep en todo el repo: 0 coincidencias); la tabla existe solo como DDL (`001_init.sql:223-267`). Al reiniciar el proceso se pierde toda la bitácora y `verifyAudit()` vuelve a `{ok:true}` sobre una cadena vacía. La consola, el MCP, el agente y la CLI crean cada uno su propio runtime en memoria (`apps/*/src/main.ts`, `seed.ts`, `cli.ts`), así que no hay una bitácora compartida entre procesos.

**H-A2 · Alto · `list()` y `append()` entregan referencias mutables a los eventos guardados.**
`list()` hace `[...this.events]` (`offline-runtime.ts:40-42`): copia el array, no los objetos. `append()` devuelve el mismo objeto que guardó (`:33-38`). Cualquier consumidor puede mutar un evento ya insertado. Evidencia 12-13: mutar el último evento devuelto por `list()` rompe la verificación, pero recalcular su `eventHash` la vuelve a hacer pasar. Es decir, el último evento se puede reescribir sin dejar rastro. No hay `Object.freeze` ni clonado profundo.

**H-A3 · Medio · Una cadena por proceso, sin partición por tenant.**
Dos runtimes arrancan cada uno con `prevHash: null` (evidencia 15): si sus eventos se juntan en una tabla por tenant, hay múltiples génesis. Dentro de un mismo runtime, el sink encadena contra `this.events.at(-1)` sin mirar `tenantId` (`offline-runtime.ts:33-38`): el primer evento del tenant B apunta al último del tenant A. `verifyAuditChain` tampoco verifica continuidad de tenant: una cadena que cambia de tenant pasa (evidencia 7). La DDL espera cadenas separadas por tenant (`UNIQUE (tenant_id, prev_hash)`, `001_init.sql:257-259`).

**H-A4 · Medio · No hay validación de esquema en el borde de escritura.**
`appendAuditEvent` recibe `AuditEventInput & { creadoEn }` solo a nivel de tipos; en runtime no llama a `AuditEventSchema.parse` (`audit-chain.ts:19-29`). Evidencia 8: `appendAuditEvent(null, {})` produce un evento "válido" con solo `id`, `prevHash` y `eventHash`; `hashAuditEvent` hashea lo que haya. Lo mismo vale para `payloadRedactado`, que admite `unknown` (`schemas/audit.ts:31`).

**H-A5 · Bajo · La canonicalización sigue teniendo casos ambiguos.**
`canonicalizeJsonValue` (`hash.ts:11-27`) ordena con `localeCompare` (`:21`), y `JSON.stringify` colapsa `NaN`/`Infinity` a `null` y omite `undefined`. Evidencia 9-10: `{x: NaN}` y `{x: null}` hashean igual; `{x: undefined}` y `{}` también. Ya estaba en `reports/wave-01/22-audit-chain-integrity.md` (F-A3); sigue sin corregir.

### B. Concurrencia al anexar

**H-B1 · Medio · La atomicidad in-process es un accidente del event loop, no un contrato.**
`InMemoryAuditSink.append` no tiene ningún `await` entre leer el head y hacer `push` (`offline-runtime.ts:33-37`), así que en Node no se intercala. Evidencia 14: 50 appends concurrentes con `Promise.all` → 50 eventos y cadena válida. Pero `AuditSinkPort.append` es `async` (`ports.ts:49-51`): el día que un adaptador real haga I/O entre la lectura del head y la escritura, dos appends leerán el mismo head. No hay lock, secuencia ni reintento en el contrato.

**H-B2 · Alto · No hay protocolo de append para la base.**
La DDL tiene `UNIQUE (tenant_id, prev_hash)` (con `prev_hash` no nulo) que impide bifurcar, pero: (a) el índice es parcial y los NULL no colisionan, así que se permiten varios génesis por tenant (`001_init.sql:257-259, 280-281`); (b) no hay FK de `prev_hash → event_hash` ni CHECK de self-loop; (c) no hay reintento ante `23505`. El `KeyedLock` de la ingesta (`ingest.ts:46-50`) serializa por tenant+clave de documento, no los appends de auditoría, y no cruza procesos.

**H-B3 · Medio · La auditoría no es transaccional con el hecho auditado.**
`saveDocument` y `audit.append` son dos operaciones separadas (`ingest.ts:188-206`; ver W2-30 en `reports/wave-02/02-review-wires-core.md:704`). Si falla la auditoría, el documento queda sin evento; si falla el guardado después de auditar, queda evidencia de algo que no pasó. En memoria no hay transacción; en Postgres el append debe ir en la misma transacción que el cambio de estado.

**H-B4 · Bajo · `creadoEn` no sirve para ordenar.**
Es el reloj de la aplicación (`ingest.ts:69,91,205`; `api.ts:137,177`) y no es monótono. La cadena en memoria se ordena por inserción (correcto), pero la DDL indexa por `(tenant_id, creado_en)` (`001_init.sql:266-267`) y la vista "¿Por qué?" podría ordenar por fecha. Además se puede anexar un evento con fecha vieja y la cadena verifica igual.

### C. Verificación: qué detecta y qué no

| Escenario | ¿`verifyAuditChain` lo detecta? | Evidencia |
| --- | --- | --- |
| Payload alterado | Sí, en el evento alterado | `audit-chain.test.ts:112-123` |
| Evento borrado del medio | Sí, en el sucesor | `audit-chain.test.ts:125-132` |
| Eventos reordenados | Sí, en el primero que no enlaza | `audit-chain.test.ts:134-141` |
| Primer evento borrado | Sí (el primer `prevHash` no es nulo) | `audit-chain.test.ts:143-146`; evidencia 4 |
| Cola borrada | **No**: el prefijo sigue siendo válido | Evidencia 2 |
| Todo borrado | **No**: `[]` → `{ok:true}` | `audit-chain.test.ts:104-106`; evidencia 3 |
| Evento del medio reemplazado y reencadenado | **No** | Evidencia 6 |
| Cadena con tenant cambiado | **No** | Evidencia 7 |
| Último evento mutado + hash recomputado | **No** | Evidencia 13 |

**H-C1 · Alto · El truncado de cola y el vaciado total pasan la verificación.**
El verificador prueba consistencia interna del prefijo que recibe; no tiene conteo esperado ni ancla contra la cual comparar. `verifyAuditChain([])` devuelve `{ok:true}` por test. Borrar los últimos N eventos, borrar todo, o restaurar un backup viejo deja una cadena válida. La propia función documenta que el primer evento debe abrir con `prevHash: null`, pero no que ese génesis sea el génesis verdadero.

**H-C2 · Alto · La reescritura completa pasa.**
Un actor con escritura puede borrar o reemplazar eventos y recalcular todos los hashes: la cadena queda internamente consistente (evidencia 6). El hash es sin clave; no hay firma ni ancla externa. La cadena sola prueba integridad accidental, no resistencia a quien controla el almacenamiento. Lo mismo vale para el array en memoria: quien tenga una referencia (H-A2) puede reescribir el último evento.

**H-C3 · Medio · No hay verificador operativo.**
`verifyAuditChain` es una función pura. `/api/audit` la expone en la consola demo (`apps/wires-console/src/server.ts:44-50`), pero no hay CLI, job programado, alerta ni resultado persistido. Si la cadena se rompe, solo se entera quien abra la consola.

**H-C4 · Medio · Los tests cubren la mitad positiva y no fijan el contrato.**
Los 10 tests pasan, pero: no hay vectores dorados (solo autoconsistencia: el hash coincide con el `eventHash` que el mismo código generó, así que un cambio de canonicalización mantiene todo verde y cambia todos los hashes del sistema), no hay casos de truncado/reescritura/mutación/tenant/concurrencia, y el test "acepta una cadena vacía" (`:104-106`) codifica justamente el punto ciego del vaciado total.

**H-C5 · Bajo · Verificación O(n) sin checkpoint.**
Cada verificación rehashea toda la cadena; no hay verificación incremental ni Merkle. Para una pyme es aceptable hoy, pero no escala como evidencia histórica de años.

### D. Qué falta para que sea evidencia

**H-D1 · Crítico · Persistencia append-only real.**
La tabla `wires_audit_events` existe como DDL, pero no hay adaptador Postgres implementando `AuditSinkPort`. Además, el DDL no impone que la tabla sea de solo inserción: no hay trigger, ni privilegios revocados, ni RLS; la propia migración deja RLS, privilegios, retención y anclaje como pendientes "antes de producción" (`001_init.sql:295-307`). Otros problemas concretos del DDL: `document_id` usa `ON DELETE SET NULL` (`:227-228`), que es un UPDATE de filas de evidencia; `payload_redactado` es `jsonb` (`:245`), que puede normalizar números y reordenar claves y romper el recálculo del hash (detalle en wave-01 22, F-A4); `creado_en` tiene `DEFAULT now()` (`:250`) mientras la app hashea su propio `creadoEn`; y no hay `hash_version` ni preimagen canónica guardada.

**H-D2 · Crítico · Anclaje externo.**
No existe. La migración lo reconoce como pendiente: "Firma o anclaje externo de la cadena de auditoría (guardar el event_hash del último evento del día en un lugar inmutable) para detectar un truncado total de la cadena" (`001_init.sql:305-307`). Sin ancla, el truncado de cola, el vaciado total (H-C1), la reescritura (H-C2) y la restauración de un backup viejo son indistinguibles de una cadena sana.

**H-D3 · Alto · Autenticidad del evento.**
La cadena es un hash sin clave: cualquier escritor puede recomputarla. No hay firma ni MAC con una clave fuera de la base (HSM/KMS), ni log de transparencia. Además `actorId` es texto libre (`schemas/audit.ts:30`): la bitácora dice "ana" pero nada prueba que haya sido ana (S1 de `docs/wires/seguridad.md`).

**H-D4 · Alto · Completitud: la cadena no ve todos los hechos.**
Los únicos tipos emitidos hoy son `DOCUMENT_RECEIVED` y `EXCEPTION_RAISED` (ingesta y herramientas del agente/MCP), `PROPOSAL_CREATED` (runtime offline) y `APPROVAL_GRANTED`/`APPROVAL_REJECTED`/`APPROVAL_INVALIDATED` solo cuando el llamador es la API de la consola (`apps/wires-console/src/api.ts:125-138,166-178`); la compuerta en sí no emite nada. `HACIENDA_RESPONSE`, `PAD_LAUNCHED`, `PAD_RESULT`, `QUEUE_CLOSED` y `RULE_EVALUATED` no tienen emisor (grep `tipo: "..."` en TS). La demo encadena solo 2 eventos (evidencia 11). Una cadena perfectamente válida puede omitir la aprobación, la respuesta de Hacienda y la corrida de Power Automate. Para que sea evidencia, cada transición de estado debe emitir exactamente un evento, impuesto en el borde (trigger de base o outbox transaccional), y debe existir una reconciliación entre las tablas de negocio y la cadena.

**H-D5 · Alto · La consulta "filas escritas sin aprobación válida" no existe como código.**
Solo está la fórmula en prosa en `evals/wires/metrics.md:120-143`. Aun implementada ingenuamente mentiría: usa `wires_approvals.valida`, que es mutable y retroactivo (una aprobación histórica válida pasa a `false` si después se edita la propuesta); `prop(r)` no está definido; `metrics.md:140` usa `estado = 'ok'` cuando el CHECK de la DDL solo admite `'OK'` mayúscula; no hay snapshot en el momento del lanzamiento de PAD, ni hash de la fila entregada a PAD ni del resultado devuelto; no hay reconciliación con el libro real; y `wires_executions` no tiene escritor en TS. Con tablas vacías daría **0 por vacío**, no por corrección. La regla de `metrics.md:17,143` exige verificar la cadena antes de contar: si la cadena no verifica, la respuesta honesta es "no concluyente".

**H-D6 · Medio · Redacción en el borde de escritura.**
Sigue vigente W2-08 (`reports/wave-02/02-review-wires-core.md:299-326`): los payloads de ingesta guardan `clave` de 50 dígitos y cédula del emisor en claro (`ingest.ts:100,198-199`), y `redactAuditText` no lo llama ningún escritor. Es confidencialidad, no encadenamiento, pero afecta si la bitácora sirve como evidencia manejable y el endpoint `/api/audit` expone esos payloads a cualquier cliente loopback.

**H-D7 · Bajo · Documentación desalineada.**
`docs/wires/seguridad.md:77,109` dice que solo hay esquema Zod, "sin tabla, escritor ni verificador". Hoy hay tabla DDL, escritor y verificador en memoria. Actualizar a "verificador y escritor en memoria; persistencia append-only, anclaje y consulta pendientes".

## Riesgos

| # | Riesgo | Impacto | Probabilidad hoy | Mitigación propuesta |
| --- | --- | --- | --- | --- |
| R1 | Truncado de cola, vaciado total o restore viejo no detectable | Falsa sensación de evidencia: la cadena "verifica" después de perder eventos | Alta (es el estado actual) | Ancla externa periódica + verificación contra ella (P0-3) |
| R2 | Reescritura por quien controla el almacenamiento o una referencia en memoria | Evidencia fabricada que verifica | Media | Firma con clave fuera de la base + ancla + inmutabilidad (P0-2 y firma en P1) |
| R3 | Bitácora solo en RAM | Pérdida total al reiniciar; no hay evidencia histórica | Alta | Adaptador Postgres append-only (P0-2) |
| R4 | Mutación por referencias devueltas | Cadena "verificada" sobre datos alterados | Media | Congelar y clonar en las fronteras (P0-4) |
| R5 | Múltiples procesos/tenants | Génesis paralelos, cadenas mezcladas, verificación que no ve huérfanos | Alta | Protocolo por tenant + verificación por tenant con conteo (P0-2, P0-3) |
| R6 | Concurrencia futura sin lock ni retry | Eventos perdidos o transacciones fallidas al persistir | Media | Advisory lock por tenant + reintento probado (P0-2) |
| R7 | Cadena válida pero incompleta | No prueba lo que importa (quién aprobó, qué se envió, qué fila se escribió) | Alta | Emisión obligatoria en el borde + reconciliación (P0-5) |
| R8 | Métrica de filas sin aprobación ambigua | Reportar 0 cuando no corresponde y habilitar una decisión falsa | Alta | Snapshot inmutable + reconciliación del libro + "no concluyente" (P0-6) |

## Propuestas

### P0 · Antes de llamar "evidencia" a la bitácora

**P0-1 · Contrato de hash v1 con vectores dorados.**
Definir una preimagen explícita y versionada (`v`, `tenantId`, `eventId`, `documentId`, `tipo`, `actorType`, `actorId`, `payloadRedactado`, `creadoEn`, `prevHash`), con separación de dominio (`wires.audit.v1`), ordenamiento de claves por code unit (no `localeCompare`) y rechazo de `undefined`/`NaN`/`Infinity`/no finitos antes de hashear. Guardar `hash_version` en la tabla. Publicar 3-5 vectores dorados (preimagen + digest esperado) como test, para que un cambio de canonicalización no pase en silencio.

**P0-2 · Bitácora persistente append-only en Postgres.**
Implementar `PostgresAuditSink` dentro de una transacción: `pg_advisory_xact_lock` por tenant, head = evento sin sucesor (`NOT EXISTS`), abortar si hay más de un head, calcular el hash e insertar. Endurecer el DDL:

```sql
-- Un solo génesis por tenant (hoy el índice parcial no lo impide).
CREATE UNIQUE INDEX wires_audit_one_genesis_idx
  ON wires_audit_events (tenant_id) WHERE prev_hash IS NULL;

ALTER TABLE wires_audit_events
  ADD CONSTRAINT wires_audit_tenant_event_hash_key UNIQUE (tenant_id, event_hash);
ALTER TABLE wires_audit_events
  ADD CONSTRAINT wires_audit_prev_fk
  FOREIGN KEY (tenant_id, prev_hash)
  REFERENCES wires_audit_events (tenant_id, event_hash)
  DEFERRABLE INITIALLY DEFERRED;
```

Sumar trigger `BEFORE UPDATE OR DELETE` que lance excepción (cambiando `document_id` a `RESTRICT` o manejando explícitamente el `SET NULL`), roles separados (writer solo INSERT, reader solo SELECT, ninguno con UPDATE/DELETE), RLS por tenant y un test con N escritores concurrentes que exija N eventos y un solo head. Guardar la preimagen canónica exacta o probar el round-trip `jsonb ↔ TS`.

**P0-3 · Verificador operativo con ancla externa.**
Un comando `wires audit verify --tenant <id>` que recorra desde el génesis por `prev_hash` (CTE recursiva), detecte ciclos, huérfanos y génesis múltiples, recalcule cada `eventHash`, compare el conteo alcanzado contra el total de filas del tenant y el último hash contra el ancla más reciente. Anclar periódicamente (por ejemplo al cerrar el día) el último `eventHash` por tenant en un lugar que el rol de la app no pueda reescribir (bucket WORM, repo aparte, log de transparencia). Alertar cuando falle. Matriz mínima: cadena limpia; borrar del medio; editar payload; borrar la cola; borrar todo; insertar génesis paralelo; `prev_hash` de otro tenant; self-loop; restore de backup viejo; 10 appends concurrentes.

**P0-4 · Cerrar la mutabilidad en memoria.**
Congelar profundamente cada evento al anexarlo (`Object.freeze` recursivo), devolver copias profundas en `list()` y en `append()`, y tipar `AuditEvent` como `readonly`. Tests: mutar el evento devuelto no cambia la cadena interna; `verify()` sigue en `{ok:true}`.

**P0-5 · Emisión completa y transaccional.**
La compuerta debe emitir `APPROVAL_GRANTED`/`APPROVAL_REJECTED`/`APPROVAL_INVALIDATED`; la ingesta `DOCUMENT_RECEIVED` y `RULE_EVALUATED`; las salidas `HACIENDA_RESPONSE`, `PAD_LAUNCHED`, `PAD_RESULT` y `QUEUE_CLOSED`. El append debe ocurrir en la misma transacción que el cambio de estado (o por un outbox de auditoría). Mapear `actorType` mayúscula del schema a minúscula de la DDL y aplicar la redacción de forma estructural antes del insert.

**P0-6 · Métrica de filas sin aprobación v2.**
Capturar un snapshot inmutable al lanzar PAD (`approval_id`, `approval_content_hash`, `approval_valid_at_launch`, `fila_libro_sha256`, `pad_run_id`) y exigir que PAD devuelva el mismo hash de fila. Contar las ejecuciones PAD `estado = 'OK'` cuyo lanzamiento no tenía aprobación válida para ese hash, reconciliar cada fila del libro real contra una ejecución (las filas del libro sin ejecución son "sin aprobación" por definición), reportar `sin_aprobación / total` y `n`, y responder "no concluyente" si la cadena no verifica.

### P1 · Antes de producción

- Firma de la cadena con una clave fuera de la base (HSM/KMS) o anclaje a un servicio de transparencia.
- Checkpoints/Merkle para verificación incremental y para quitar la serialización por tenant.
- Retención/particionado con ancla previa de lo que se va a borrar.
- Prueba de restore: un backup viejo debe fallar contra el ancla.
- Aislamiento multi-tenant probado (RLS con rol `NOSUPERUSER NOBYPASSRLS`).
- Autenticación real del aprobador y `actorId` atado a una sesión.

### P2 · Mejoras

- Alerta operativa cuando el verificador falla o el conteo no coincide con el ancla.
- Deduplicación de eventos y secuencia monotónica por tenant.
- Medición de performance del verificador con bitácoras históricas.

## Qué no verifiqué

- No corrí Postgres, ni las migraciones, ni SQL alguno: el comportamiento de `jsonb`, los CHECKs, la FK compuesta, el trigger y el advisory lock propuestos no están probados empíricamente.
- No corrí la suite completa; solo `packages/core/tests/audit-chain.test.ts` (10 tests) y el script inline de solo lectura.
- No probé concurrencia multi-proceso ni con una base real: la evidencia 14 es 50 appends en un único proceso Node.
- No revisé el libro de compras real, Power Automate, UiPath ni Hacienda: la consulta de filas sin aprobación y la reconciliación son propuestas de diseño, no mediciones.
- No revisé los repos upstream de warden o quimera; me limité a lo citado en este repo.
- No ejecuté comandos de git (la tarea lo prohíbe), así que no puedo atribuir los archivos a tareas previas ni comparar contra un snapshot anterior; el análisis es sobre el árbol tal como está en esta sesión.
- No medí performance ni volumen del verificador.
