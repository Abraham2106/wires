# 24 · Re-revisión de `@wires/approval-gate` tras los arreglos

- **Fecha:** 2026-12-14
- **Repo:** `C:\Users\solan\Documents\Personal\Hacks\wires` · **Ola:** wave-03 · **Tarea:** QA acotada de la compuerta post-fix.
- **Spec de referencia:** `C:\Users\solan\Downloads\spec-bot-rpa.md` (sección "Flujo 3: decisión (compuerta)" y "Pruebas").
- **Alcance:** `packages/approval-gate/src/gate.ts`, `packages/approval-gate/src/store.ts`, `packages/approval-gate/tests/gate.test.ts`; contratos en `packages/core/src/schemas/proposal.ts`, `approval.ts`, `hash.ts`, `keyed-lock.ts`; migración `packages/wires-core/migrations/001_init.sql`; consumidor `packages/fiscal-outbox/src/outbox.ts`.
- **Informe base:** `reports/wave-02/01-review-approval-gate.md` (22 hallazgos: C1, A1–A6, M1–M9, B1–B6).
- **Modo:** solo lectura. No se modificó código del repo; el único archivo escrito es este informe.
- **Método:** lectura estática, `vitest` de la compuerta (12/12) más cinco suites relacionadas (34/34), y una sonda efímera con `tsx -e` (sin escribir archivos) que reprodujo 16 escenarios de bordes, carreras y mutabilidad.

## Resumen

| Estado respecto de wave-02 | Cantidad | IDs |
|---|---:|---|
| Cerrados | 8 | C1, A1, A5, A6, M3, M7, B2, B3 |
| Parciales | 5 | A2, A3, A4, M1, B5 |
| Vivos | 9 | M2, M4, M5, M6, M8, M9, B1, B4, B6 |

Los arreglos centrales pedidos en esta tarea están: **copias defensivas** (C1) y **hash con explicación y modelo** (A5) quedaron cerrados; **candado por documento** y **versión vigente** quedaron cerrados a nivel de una instancia de `ApprovalGate`, con límites claros fuera de ella (multi-instancia/proceso y persistencia no atómica). No se agregó ninguna prueba de concurrencia, así que los candados están sin cobertura.

### Sonda efímera (resultados observados)

| ID | Escenario | Resultado |
|---|---|---|
| S1 | `KeyedLock` tras una operación | `chains.size` queda en `1` (debería ser 0) |
| S2 | Dos `createProposal` concurrentes, **una** gate | versiones `[1, 2]`, `latest` = 2 |
| S3 | Dos `createProposal` concurrentes, **dos** gates sobre el mismo store | versiones `[1, 1]`, `latest` = 1 |
| S4 | `editProposal` con patch inválido tras aprobar | lanza `ZodError` y `check()` sigue en `allowed: true` |
| S5 | `saveProposal` falla después de invalidar | `check()` → `allowed: false`; 0 aprobaciones válidas restantes |
| S6 | Crear v2 con aprobación válida de v1 | 0 aprobaciones válidas de v1 |
| S7 | `actor: "\u200B"` | `ERR_GATE_ACTOR_REQUIRED` |
| S8 | `actor` de 300 caracteres | `ERR_GATE_ACTOR_TOO_LONG` |
| S9 | Propuesta superada + actor vacío | `ERR_GATE_SUPERSEDED_PROPOSAL` |
| S10 | `check()` con contenido almacenado inválido y aprobación | `{ allowed: false, code: "HASH_MISMATCH" }`, sin `throw` |
| S11 | Rechazar y luego aprobar la misma propuesta | `check()` → `allowed: true` |
| S12 | `latestApproval` con inserciones fuera de orden temporal | devuelve la última insertada (timestamp menor) |
| S13 | Mutar el `Proposal` devuelto por `createProposal` | el store conserva el valor original |
| S14 | Orden canónico con claves no ASCII `{ "ä": 1, z: 2 }` | `{"ä":1,"z":2}` (orden por locale) |
| S15 | Store defectuoso devuelve una aprobación con `proposalId` ajeno y hash coincidente | `check()` → `allowed: true` |
| S16 | `editProposal` sobre una propuesta con contenido manipulado en el store | crea v2 con el contenido manipulado y un `contentHash` nuevo válido |

---

## 1. Contexto

La compuerta de aprobación es la pieza que exige que una persona apruebe el **contenido exacto** de una propuesta antes de que algo se ejecute (Mensaje Receptor a Hacienda o lanzamiento de Power Automate). El informe de wave-02 encontró un crítico (referencias mutables en el store), seis altos (identidad/versionado, carreras, hash incompleto, invalidación) y quince medios/bajos.

Tras los arreglos, esta re-revisión responde tres preguntas:

1. ¿Los arreglos de copias defensivas, candado por documento, hash con explicación/modelo y versión vigente son correctos y suficientes?
2. ¿Qué del informe wave-02 sigue vivo?
3. ¿Qué pruebas faltan para que las garantías no dependan de la lectura?

---

## 2. Hallazgos con evidencia

### 2.1 Copias defensivas (C1) — cerrado

`InMemoryApprovalStore` ahora clona en todas las fronteras: al guardar y leer propuestas (`store.ts:27-34`), al listar y leer aprobaciones (`store.ts:47-61`) y al devolver la versión vigente (`store.ts:44`). La sonda **S13** confirma que mutar el `Proposal` devuelto por `createProposal` no altera el store, y **S4/S5** confirman que el objeto `Approval` devuelto por `decide` tampoco comparte estado.

La prueba nueva `no permite mutar una aprobación rechazada para volverla válida` (`gate.test.ts:144-157`) cubre el caso que en wave-02 era C1. Falta la mitad simétrica: una prueba que mute el `Proposal` devuelto (hoy solo se prueba `Approval`).

Residual menor: no se congelan los objetos (`Object.freeze`), pero como toda frontera copia, ya no hay una vía práctica de mutación.

### 2.2 Candados por documento (A1, A3, A4) — parcial

`ApprovalGate` tiene un `KeyedLock` propio (`gate.ts:30`) y lo toma por `documentId` en `createProposal` (`gate.ts:51`), `editProposal` (`gate.ts:105`) y `decide` (`gate.ts:153`). `editProposal` y `decide` vuelven a leer la propuesta dentro del candado y aplican `assertLatest` (`gate.ts:106-107`, `gate.ts:154-155`). Con **una** instancia, la sonda **S2** confirma que dos creaciones concurrentes ya producen versiones `[1, 2]` (en wave-02 ambas eran `1`).

El límite es que el candado es **por instancia y por proceso**:

- **S3:** dos `ApprovalGate` sobre el mismo store producen otra vez `[1, 1]`; el candado de una no ve al de la otra.
- `keyed-lock.ts:3-5` lo documenta: no reemplaza una transacción de base de datos.
- El puerto `ApprovalStore` (`store.ts:8-17`) sigue sin escritura condicional ni transacción, y no existe implementación Postgres: la única es la de memoria (`store.ts:23`).
- El índice único `UNIQUE (document_id, version)` (`001_init.sql:136`) y el parcial de aprobaciones (`001_init.sql:171-173`) son la red final, pero la compuerta no traduce un `23505` ni reintenta.
- No hay ninguna prueba de concurrencia en `gate.test.ts`.

Conclusión: el candado arregla las carreras dentro de una instancia, no las que reaparecen en el despliegue multi-proceso (consola, MCP, agente, puente) que el puerto anticipa.

### 2.3 Hash con explicación y modelo (A5) — cerrado

`ProposalContentSchema` ahora incluye `explicacionAgente` y `modeloUsado` (`proposal.ts:44-60`), y el preimage se arma en un único helper `contentOf` (`gate.ts:238-260`) usado por `createProposal` (`gate.ts:54`), `editProposal` (`gate.ts:110`), `check` (`gate.ts:219`) y `assertIntegrity` (`gate.ts:274`). La prueba `cambiar la explicación después de aprobar invalida la aprobación` (`gate.test.ts:177-190`) cubre el camino de edición.

Dos observaciones:

- **Cambio de contrato:** cualquier propuesta/aprobación persistida con el preimage anterior queda `HASH_MISMATCH` al recalcular. No hay migración ni rehash; en un entorno con datos previos hay que vaciar, rehashear o invalidar de forma explícita.
- **Documentación desactualizada:** los comentarios de `content_hash` en la migración (`001_init.sql:131-133` y `001_init.sql:284-293`) siguen enumerando solo acción, cuenta, motivo, XML y fila del libro; no mencionan explicación ni modelo.

### 2.4 Versión vigente (A1, A6, `check`) — cerrado en la compuerta

- `editProposal` y `decide` rechazan versiones superadas (`gate.ts:107`, `gate.ts:155`); la prueba nueva `no permite editar una versión ya reemplazada` está en `gate.test.ts:159-175`.
- `check` verifica que la propuesta sea la vigente antes de mirar la aprobación (`gate.ts:195-202`).
- `createProposal` invalida las aprobaciones de la versión vigente anterior antes de guardar la nueva (`gate.ts:79-82`); **S6** confirma 0 aprobaciones válidas de v1 tras crear v2.

Residuales:

- No hay prueba de que crear una versión invalide la aprobación anterior (A6), ni de que `check` devuelva `INVALIDATED` para una versión superada.
- `check()` es una foto: entre el veredicto y el envío real hay una ventana (ver N4).
- `editProposal` no llama a `assertIntegrity` sobre la versión base, a diferencia de `decide` (ver N3).

### 2.5 Qué quedó vivo del informe wave-02

| ID | Estado | Evidencia y comentario |
|---|---|---|
| C1 | **Cerrado** | `store.ts:19-21,27-61`; prueba `gate.test.ts:144-157`; S13 |
| A1 | **Cerrado** | `gate.ts:104-107`; prueba `gate.test.ts:159-175` |
| A2 | **Parcial** | El patch se valida antes de invalidar (`gate.ts:109-141`; S4 OK), pero un fallo de persistencia después de invalidar pierde la aprobación vigente (S5; también `gate.ts:79-83`, `140-141`, `170-181`). El puerto no tiene transacción |
| A3 | **Parcial** | El candado serializa una instancia (S2), pero no dos (S3); sin operación atómica en el puerto ni prueba de interleaving |
| A4 | **Parcial** | Igual que A3; `23505` sin traducir; no hay store Postgres |
| A5 | **Cerrado** | `proposal.ts:48-60`; helper único `gate.ts:238-260`; prueba `gate.test.ts:177-190` |
| A6 | **Cerrado (sin prueba)** | `gate.ts:79-82`; S6. Solo invalida la versión `latest` y antes de guardar |
| M1 | **Parcial** | Ya no lanza (`gate.ts:217-226`), pero devuelve `HASH_MISMATCH` en vez de un código de contenido inválido (`GateVerdictSchema` no tiene `INVALID_CONTENT`); sin prueba |
| M2 | **Vivo** | `gate.ts:154-168`: vigencia e integridad se validan antes que actor/justificación; S9 |
| M3 | **Cerrado (sin prueba)** | `gate.ts:158-168` traduce los límites a `ERR_GATE_ACTOR_TOO_LONG` / `ERR_GATE_JUSTIFICATION_TOO_LONG`; S8 |
| M4 | **Vivo** | `store.ts:57-61` devuelve la última insertada; el SQL ordena por `decidido_en DESC`; S12 |
| M5 | **Vivo** | `approval.ts:12-23` sigue con `decision` + `valida`; `gate.ts:170-181` permite re-decidir; S11 |
| M6 | **Vivo** | `gate.ts:191-194` devuelve `NO_APPROVAL` para propuesta inexistente; el enum no tiene `NOT_FOUND` |
| M7 | **Cerrado** | `contentOf` único (`gate.ts:238-260`) usado en `54`, `110`, `219` y `274` |
| M8 | **Vivo** | `hash.ts:21` sigue con `localeCompare`; S14 |
| M9 | **Vivo** | `gate.ts:126-139` asigna `randomUUID()` por versión; `Approval` no guarda `documentId`/`version` |
| B1 | **Vivo** | Errores como `Error` con strings (`ERR_GATE_*`), sin tipo estructurado |
| B2 | **Cerrado** | `createProposal` ya no acepta `version`: la calcula (`gate.ts:51-53`) |
| B3 | **Cerrado (sin prueba)** | `INVISIBLE_CHARS_RE` + `trim` (`gate.ts:18,158-160`); S7 |
| B4 | **Vivo** | `check` no compara `approval.proposalId` con la propuesta (`gate.ts:203,227`); S15 lo explota con un store defectuoso |
| B5 | **Parcial** | `gate.test.ts:60` sigue aceptando dos códigos; `gate.test.ts:64-77` sigue sin revertir nada. Se agregaron 4 pruebas (144-157, 159-175, 177-190, 192-203) |
| B6 | **Vivo** | `store.ts:36-45` escanea todo el `Map`; el puerto no exige índice por documento |

### 2.6 Hallazgos nuevos

#### N1 · `KeyedLock` no limpia su mapa: fuga de una entrada por clave (Bajo)

- **Evidencia:** `keyed-lock.ts:15` guarda `previous.then(() => current)` en el mapa, pero `keyed-lock.ts:21` compara contra `current`. La promesa almacenada nunca es la misma referencia, así que la entrada no se borra jamás.
- **Confirmado:** S1: tras una sola operación, `chains.size === 1`.
- **Impacto:** fuga de memoria acotada por la cantidad de documentos/claves en un proceso de larga vida. Afecta también a `IngestService`, que usa el mismo `KeyedLock` (`ingest.ts:50`). No rompe la serialización (la siguiente operación encadena sobre una promesa ya resuelta).
- **Arreglo:** guardar la promesa derivada en una variable local y compararla en el `finally`, o borrar la clave si no hay sucesor.

#### N2 · El candado por documento es por instancia, no por store ni por proceso (Medio)

- **Evidencia:** `gate.ts:30` crea `new KeyedLock()` en cada `ApprovalGate`; no se inyecta ni se comparte. `keyed-lock.ts:3-5` ya advierte que no es una transacción de base.
- **Confirmado:** S3: dos gates sobre el mismo store crean dos versiones `1`.
- **Impacto:** en un despliegue con más de un proceso o más de una instancia de la compuerta compartiendo Postgres, reaparecen A3/A4 (aprobaciones válidas sobre versiones superadas, versiones duplicadas, `23505` sin manejar). Hoy el runtime offline usa una sola instancia (`offline-runtime.ts:98-99`), así que el problema es de despliegue futuro, no del demo.

#### N3 · `editProposal` no verifica la integridad de la versión base (Medio-bajo)

- **Evidencia:** `decide` llama a `assertIntegrity(proposal)` (`gate.ts:156`); `editProposal` no (`gate.ts:106-139`).
- **Confirmado:** S16: con un store que tiene `cuentaContable` manipulada y el hash viejo, `editProposal` genera una v2 con la cuenta manipulada y un hash nuevo correcto. `check` de v1, sin aprobación, ni siquiera detecta el problema (devuelve `NO_APPROVAL` antes de hashear).
- **Impacto:** un store defectuoso o manipulado puede "blanquear" contenido alterado a una versión nueva válida. La persona ve el contenido al aprobar, pero se pierde la defensa en profundidad que sí tiene `decide`.
- **Arreglo:** `await this.assertIntegrity(current)` al inicio del bloque con candado de `editProposal`.

#### N4 · `check()` no es atómico con la ejecución; el outbox confía en `approvalId`/`contentHash` del llamador (Medio)

- **Evidencia:** `enqueueApprovedMensajeReceptor` solo mira `verdict.allowed` (`outbox.ts:39-42`) y copia `approvalId` y `contentHash` de su input (`outbox.ts:19`, `outbox.ts:59-60`) en vez de usar `verdict.approvalId` y el hash vigente. `processNextOutboxItem` vuelve a chequear (`outbox.ts:127-137`) pero envía después (`outbox.ts:150`), sin transacción entre check y envío.
- **Impacto:** entre el veredicto y el envío, una edición o invalidación concurrente no impide el envío; y una fila del outbox puede quedar apuntando a una aprobación distinta de la que autorizó el contenido. La compuerta hace bien su parte (negar), pero la garantía extremo a extremo depende de un check-then-act.
- **Arreglo:** revalidar dentro de la misma transacción que crea/consume el ítem del outbox y usar los valores devueltos por el veredicto (`approvalId`) más el hash recalculado, no los del llamador.

#### N5 · Los comentarios SQL del `content_hash` no describen el preimage actual (Bajo)

- **Evidencia:** `001_init.sql:131-133` y `001_init.sql:284-293` enumeran cinco campos; el preimage ahora incluye nueve (`proposal.ts:48-60`).
- **Impacto:** quien implemente el store Postgres a partir de la migración puede creer que el hash no cubre explicación/modelo y construir mal la verificación o la auditoría.

---

## 3. Riesgos

1. **Despliegue multi-proceso (alto si se materializa):** el candado no cruza procesos y no hay transacción en el puerto. Con Postgres compartido, A3/A4 reaparecen; los índices únicos evitan algunas filas malas pero producen errores crudos, no veredictos.
2. **Compatibilidad del hash (medio):** el preimage cambió por A5. Datos persistidos antes del cambio quedan inválidos sin aviso; no hay migración.
3. **Pérdida de aprobación por fallo de persistencia (medio):** invalidar antes de guardar deja la propuesta vigente sin aprobación si el guardado falla (S5). Es una denegación de servicio silenciosa y una invalidación que nunca correspondió a una edición real.
4. **TOCTOU check → ejecución (medio):** el veredicto es una foto; el envío del Mensaje Receptor puede ocurrir después de una invalidación concurrente.
5. **Hash canónico dependiente del locale (bajo, latente):** `localeCompare` puede dar órdenes distintos entre entornos ICU. Hoy las claves del preimage son ASCII, pero el hash canónico es un contrato compartido con auditoría.
6. **Modelo de estados de aprobación (bajo-medio):** un rechazo reversible y la indistinción entre "rechazada" y "anulada" debilitan la auditoría.
7. **Divergencia memoria vs SQL (bajo):** `latestApproval` por inserción vs `decidido_en DESC` puede dar veredictos distintos según el store.
8. **Store defectuoso (bajo):** `check` confía en que `latestApproval(proposalId)` devuelve una aprobación de esa propuesta (S15).
9. **Fuga del `KeyedLock` (bajo):** una entrada por documento en procesos de larga vida (ingesta y compuerta).

---

## 4. Propuestas

Ordenadas por impacto sobre la garantía de la compuerta:

1. **Cerrar la integridad de la base:** `assertIntegrity(current)` en `editProposal` (y en cualquier camino de escritura).
2. **Operación atómica en el puerto:** `decideAtomically` / `saveProposalIfLatest(expectedVersion, expectedHash)` implementada en Postgres con transacción y `SELECT ... FOR UPDATE` (o `INSERT ... WHERE` condicional), traduciendo `23505` a un código de la compuerta.
3. **Orden invalidar/guardar:** guardar primero la versión o aprobación nueva y recién después invalidar la anterior, o hacerlo todo en una transacción.
4. **Compartir el candado:** inyectar el `KeyedLock` o colgarlo del store/proceso si conviven varias instancias de `ApprovalGate`; arreglar N1 y agregarle prueba unitaria.
5. **Atomicidad check → ejecución:** que el outbox revalide en la misma transacción del envío y use `verdict.approvalId` y el hash vigente, no valores del llamador.
6. **Taxonomía de veredictos:** agregar `INVALID_CONTENT` y `NOT_FOUND` a `GateVerdictSchema` y mapear los `ZodError` que hoy escapan (M1/M3/M6).
7. **Orden de validaciones:** validar actor/justificación antes de vigencia e integridad (M2).
8. **`latestApproval` consistente:** ordenar por `(decididoEn, id)` con desempate estable en memoria y en SQL (M4).
9. **Modelo de estados:** reemplazar `valida` por un estado explícito (`aprobada | rechazada | anulada | superada`) y una política de re-decisión (M5).
10. **Hash canónico:** comparación por code unit (o RFC 8785/JCS) en `hash.ts` (M8).
11. **`check` con defensa en profundidad:** comparar `approval.proposalId` con la propuesta (B4).
12. **Documentación:** actualizar los comentarios de `content_hash` en `001_init.sql` (N5) y dejar una nota de migración por el cambio de preimage.

## 5. Pruebas faltantes (prioridad de escritura)

1. **Concurrencia con una gate:** dos `createProposal` → versiones contiguas; `decide` vs `editProposal` con un store que demora `saveApproval`; dos `decide` → una sola aprobación válida. (No hay ninguna hoy.)
2. **Dos instancias de gate sobre el mismo store:** o se comparte el candado, o la prueba documenta el límite (hoy falla: S3).
3. **Fallo de persistencia:** `saveProposal`/`saveApproval` que falla después de invalidar no debe perder la aprobación vigente (S5).
4. **A6:** crear v2 invalida la aprobación válida de v1.
5. **Integridad en edición:** `editProposal` sobre contenido manipulado → `ERR_GATE_PROPOSAL_TAMPERED` (S16).
6. **M1:** `check` con contenido inválido devuelve un código, sin `throw` (idealmente `INVALID_CONTENT`).
7. **M3/B3:** actor de 300 caracteres y actor `U+200B`.
8. **Versión superada:** `check(v1)` devuelve `INVALIDATED` después de crear v2.
9. **M4:** `latestApproval` ordena por `decididoEn` con desempate estable.
10. **M5:** rechazo terminal o transición explícita de anulación.
11. **B4:** store que devuelve una aprobación ajena → `check` niega.
12. **C1 (mitad faltante):** mutación del `Proposal` devuelto por el store.
13. **M7:** el hash de `create`, `edit` y `check` coincide vía `contentOf`.
14. **`KeyedLock`:** el mapa queda vacío después de `run` (hoy falla: S1).
15. **Postgres real:** integración con el índice único y concurrencia (no existe store Postgres todavía).

## 6. Qué no verifiqué

- No corrí la suite completa del repo: solo `approval-gate`, `wires-core/security`, `fiscal-outbox`, `wires-mcp/tools` y `wires-agent` (34/34 pasan).
- No hay Postgres/Docker en esta revisión: no probé concurrencia SQL, el índice único parcial ni el manejo de `23505`.
- No revisé el código de aplicación (consola, MCP, agente, puente) más allá de los usos de la compuerta citados, ni el warden/Quimera de origen.
- No usé git (por indicación de la tarea): no sé qué arreglos están commiteados ni el diff exacto contra wave-02; el estado se deriva de los archivos actuales.
- No probé interleavings de procesos reales: S3 usa dos instancias en el mismo proceso.
- No medí el costo del escaneo O(n) de `latestProposalForDocument` (B6) ni el de los clones.
- Para M8 no comparé entornos con distinto ICU: solo confirmé el orden actual con un caso no ASCII.
- No verifiqué si hay datos persistidos en producción que hagan relevante la incompatibilidad del preimage (A5/N5).
