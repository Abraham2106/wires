# 15 · Verificación de la compuerta: concurrencia y mutación

- **Fecha:** 2026-12-14
- **Repo:** `wires`
- **Alcance:** `packages/approval-gate/src/gate.ts`, `packages/approval-gate/src/store.ts`, `packages/approval-gate/tests/gate.test.ts`, `packages/core/src/keyed-lock.ts`.
- **Modo:** solo lectura. No se editó código, no se tocó git y no se instaló nada. Solo se escribió este informe.

## Qué corrí

1. Suite filtrada de la compuerta (pnpm no está en el PATH, así que usé el binario ya instalado):

   ```text
   npx --no-install vitest run packages/approval-gate/tests/gate.test.ts
   → Test Files 1 passed (1) · Tests 12 passed (12) · vitest 3.2.7
   ```

2. Sondas efímeras con el `tsx` ya instalado, en archivos fuera del repo (`%TEMP%\opencode\probe-gate.mts` y `probe-gate-2.mts`), que importan `gate.ts`/`store.ts` y fuerzan interleavings con un store que demora `saveProposal`/`saveApproval` o retiene una lectura. No modifican el repo y no son parte de la suite.

## Qué carreras cubre hoy la suite

La suite tiene 12 tests y **ninguno usa concurrencia real** (no hay `Promise.all`/`allSettled` en `packages/approval-gate`). Lo que existe son equivalentes secuenciales:

| Carrera | ¿Cubierta hoy? | Qué hay en la suite / qué mostró la sonda |
|---|---|---|
| `create/create` (dos versiones del mismo documento a la vez) | **No** | Solo el caso secuencial `create v2 → edit v1` falla (`gate.test.ts:159`). Sonda: en una instancia el `KeyedLock` serializa y salen versiones `1, 2` (latest = 2); en dos instancias sobre el mismo store salen dos `v1` con ids distintos. |
| `decide/decide` (dos decisiones sobre la misma propuesta) | **No** | Ningún test decide dos veces la misma propuesta. Sonda: una instancia deja una sola aprobación final (la segunda invalida a la primera); dos instancias dejan **2 aprobaciones `valida=true`**. |
| `decide/edit` (decisión intercalada con edición) | **No como interleaving** | Hay dos casos secuenciales: `decide → edit` invalida (`gate.test.ts:45`) y `edit → decide` da `ERR_GATE_SUPERSEDED_PROPOSAL` (`gate.test.ts:79`). Sonda con `saveApproval` demorado: la edición espera al lock, queda `0` aprobaciones válidas sobre v1, `check(v1)` = `INVALIDATED` y `check(v2)` = `NO_APPROVAL`. |
| `check/edit` (veredicto leído mientras se edita) | **No** | Sonda: `check()` devolvió `allowed: true` mientras `editProposal` creaba v2; al volver a consultar, `INVALIDATED`. |

## Qué sigue sin cubrir

1. **Interleavings reales** de `create/create`, `decide/decide` y `decide/edit` con stores instrumentados. Si el `KeyedLock` se rompiera, la suite seguiría verde: la garantía de concurrencia no está verificada por ningún test.
2. **Multi-instancia / multi-proceso.** El lock es por instancia (`gate.ts:30`), y `ApprovalStore` no ofrece compare-and-swap ni transacción (`store.ts:8-17`).
3. **`check()` concurrente** con `decide`/`edit` (TOCTOU entre el veredicto y la ejecución).
4. **Atomicidad ante fallo de persistencia:** error de `saveProposal`/`saveApproval` después de invalidar.
5. **Mutación de `Proposal` devuelto por el store** (la suite solo muta un `Approval`, `gate.test.ts:144`) y de objetos anidados como `filaLibro`.
6. **`KeyedLock` en sí:** no tiene archivo de tests en `packages/core/tests`.
7. **Store Postgres:** hoy `packages/approval-gate` solo implementa `InMemoryApprovalStore`; nada de índices únicos ni transacciones está ejercitado desde este paquete.

## Hallazgos

### H1 · Alto · La suite no prueba concurrencia: la única barrera para las carreras no tiene tests

El `KeyedLock` (`gate.ts:30`, `gate.ts:51`, `gate.ts:105`, `gate.ts:153`) es lo que serializa las tres carreras, pero ningún test del paquete lanza operaciones concurrentes. La única prueba concurrente del repo es de ingesta (`packages/wires-core/tests/ingest.test.ts:49`). Una regresión del lock (por ejemplo, clave equivocada o `run` sin encadenar) pasaría desapercibida.

### H2 · Alto (límite de diseño) · El lock es por instancia y por proceso: dos compuertas sobre el mismo store no se serializan

`KeyedLock.run` encadena promesas en un `Map` propio de cada `ApprovalGate` (`keyed-lock.ts:7-15`). La propia documentación aclara que no reemplaza una transacción de base de datos (`keyed-lock.ts:1-5`).

Evidencia de la sonda (dos instancias sobre el mismo store):

- `create/create`: versiones `[1, 1]`, ids distintos, latest = 1 (la segunda queda huérfana).
- `decide/decide`: 2 aprobaciones, **2 válidas**.

Con un store Postgres el índice único parcial sería la última red, pero la compuerta no traduce ni reintenta el `23505`, y ese store no existe todavía en este paquete. Para una ejecución multi-proceso la garantía actual no se sostiene.

### H3 · Medio-Alto · `check()` no entra al lock: puede devolver `allowed: true` sobre contenido que se invalida en el acto

`check()` (`gate.ts:190-235`) es solo lectura y no toma el lock. Sonda: aprobar v1, iniciar `check()` reteniendo la lectura de `latestApproval`, ejecutar `editProposal` (crea v2 e invalida v1), liberar: `check()` devolvió `{ allowed: true, approvalId }` con la aprobación ya invalidada. Quien consuma el veredicto y ejecute después tiene una ventana TOCTOU; nada en el paquete obliga a revalidar de forma atómica antes de ejecutar.

### H4 · Medio · Invalidar antes de persistir: un fallo del store deja la propuesta vigente sin aprobación

`editProposal` invalida (`gate.ts:140`) antes de `saveProposal` (`gate.ts:141`), y `decide` invalida (`gate.ts:170`) antes de `saveApproval` (`gate.ts:181`). La sonda con `saveProposal`/`saveApproval` fallando una vez confirmó:

- fallo en la edición → v1 queda `INVALIDATED` y no existe v2;
- fallo en la decisión → 0 aprobaciones válidas (la anterior se perdió y la nueva no se guardó).

El lock evita el interleaving, no la falta de atomicidad del puerto.

### H5 · Bajo-Medio · `KeyedLock` no borra sus entradas: retención de memoria por documento

`run` guarda en el `Map` `previous.then(() => current)` (`keyed-lock.ts:15`), pero en el `finally` compara el valor con `current` (`keyed-lock.ts:21`), que nunca es el objeto guardado. La entrada no se elimina nunca. Sonda: tras crear y decidir, `chains.size` seguía en `1` para un documento ya terminado. No rompe la serialización; acumula una entrada por clave usada.

### H6 · Bajo · La mutación sí está contenida en las fronteras del store (con un hueco de cobertura)

`InMemoryApprovalStore` clona al guardar y al leer (`store.ts:19-21`, `store.ts:27-73`). La suite cubre la mutación del `Approval` devuelto (`gate.test.ts:144`). La sonda confirmó que mutar el `Proposal` devuelto por `getProposal` no altera el store (`cuentaContable` seguía `6-1-01`), pero ese caso y la mutación de `filaLibro` anidado no tienen test.

## Veredicto

**Parcial.**

- **Mutación:** resiste. El clonado en las fronteras del store está bien hecho y hay al menos un test para `Approval`; faltan tests para `Proposal` y objetos anidados, pero la sonda no encontró una fuga.
- **Concurrencia:** resiste las tres carreras solo dentro de una misma instancia/proceso, y eso lo garantiza el código, no la suite: no hay ningún test de interleaving. Fuera de esa instancia no hay protección (H2), `check()` puede dar un veredicto obsoleto (H3) y la invalidación no es atómica ante fallos (H4).
- Para poder afirmar "la compuerta resiste concurrencia" hace falta: tests deterministas de `create/create`, `decide/decide`, `decide/edit` y `check/edit` con stores instrumentados, una operación atómica en el puerto (CAS o transacción) para multi-instancia, y tests unitarios del `KeyedLock`.
