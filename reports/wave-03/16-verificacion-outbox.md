# 16 · Verificación del outbox fiscal (`packages/fiscal-outbox`)

- **Repo:** `wires` (`C:\Users\solan\Documents\Personal\Hacks\wires`).
- **Tarea:** verificación acotada del paquete `packages/fiscal-outbox`. No se editó código, no se instaló nada y no se tocó git; este informe es el único archivo escrito.
- **Foco:** qué garantiza hoy el outbox en idempotencia, cancelación por compuerta, 429 e incierto, y qué no.
- **Método:** el comando autorizado de vitest filtrado, usando el vitest `3.2.7` ya presente en `node_modules`, más lectura de `packages/fiscal-outbox/src/{outbox,types,memory-store}.ts`, `tests/outbox.test.ts`, `migrations/001_outbox.sql`, `packages/approval-gate/src/gate.ts` y `packages/wires-core/src/offline-runtime.ts`.
- **Fecha de la corrida:** 2026-12-14.

## Comando ejecutado

```text
npx vitest run packages/fiscal-outbox --reporter=verbose
```

Resultado: `1` archivo de test, `8/8` tests pasaron (vitest `3.2.7`; 153 ms de tests, 2,79 s en total). Los 8 tests, y lo que cada uno prueba:

| Test (`tests/outbox.test.ts`) | Garantía que ejercita |
| --- | --- |
| `no encola sin aprobación válida` (:42-61) | El encolado exige veredicto `allowed` de la compuerta; si no, lanza `ERR_OUTBOX_NOT_APPROVED`. |
| `encola una sola vez por clave (idempotencia)` (:63-79) | Un segundo encolado de la misma `(tenant, clave)` devuelve el mismo ítem con `deduped: true`. |
| `envía y marca RESPONDIDO cuando Hacienda acepta` (:81-99) | Una respuesta `aceptado` termina en `RESPONDIDO` con la respuesta guardada. |
| `cancela si la aprobación se invalidó después de encolar` (:101-120) | Tras `editProposal`, el procesamiento cancela y **no** llama al delivery. |
| `un 429 espera al menos 10 minutos y reintenta` (:122-153) | Un `rate_limited` programa el reintento con un piso de 10 minutos y deja el ítem `PENDIENTE` con `intento = 1`. |
| `un error no reintentable queda INCIERTO` (:155-178) | Un error con `retryable: false` no se reintenta: queda `INCIERTO` con el detalle. |
| `una caída del delivery deja INCIERTO, nunca PENDIENTE` (:180-207) | Una excepción del delivery deja el ítem `INCIERTO` (no vuelve a `PENDIENTE`). |
| `sin pendientes devuelve empty` (:209-214) | El worker sin ítems pendientes devuelve `{ kind: "empty" }`. |

## Qué garantiza hoy

### Idempotencia

- **Encolado secuencial por unidad fiscal.** `enqueueApprovedMensajeReceptor` calcula `dedupeKey = sha256({tenantId, clave, tipo: "MENSAJE_RECEPTOR"})` y, si ya existe un ítem con esa llave, lo devuelve sin crear otro (`outbox.ts:44-52`). Está probado en el test de idempotencia.
- **Nada se encola sin aprobación vigente.** El primer paso es `gate.check(proposalId)` (`outbox.ts:39-42`), y la compuerta recalcula el hash canónico del contenido actual y lo compara con el aprobado (`gate.ts:190-235`).

### Cancelación por compuerta

- **Re-verificación antes de cada envío.** `processNextOutboxItem` vuelve a llamar `gate.check(item.proposalId)`; si no está permitido, marca el ítem `CANCELADO` con el código de la compuerta y retorna sin tocar el delivery (`outbox.ts:127-137`). Es lo que prueba el test de `editProposal` (la edición invalida la aprobación anterior).

### 429

- **Piso de espera de 10 minutos.** Para `rate_limited`, la espera es `max(retryAfterMs, RATE_LIMIT_MIN_WAIT_MS)` con `RATE_LIMIT_MIN_WAIT_MS = 10 min` (`outbox.ts:11, 181-184`), y el ítem vuelve a `PENDIENTE` con `proximoIntentoAt` (`outbox.ts:200-208`). El test verifica el piso y el incremento de `intento`.
- **Tope de intentos.** Con el default de 3 (`outbox.ts:12`), un 429 en el tercer intento pasa a `INCIERTO` (`outbox.ts:190-198`).

### Incierto

- **Nunca se reenvía en silencio dentro de este worker.** Una excepción del delivery (`outbox.ts:148-163`), un error no reintentable o el agotamiento de intentos (`outbox.ts:190-198`) dejan el ítem `INCIERTO`; el worker solo toma ítems `PENDIENTE` (`outbox.ts:114`), así que un `INCIERTO` no se reenvía sola. Los dos tests de `INCIERTO` lo comprueban.

## Qué no garantiza

- **Exactamente-una-vez bajo concurrencia.** No hay claim, lease ni fencing: `processNextOutboxItem` lista `PENDIENTE`, ordena y toma el primero (`outbox.ts:114-117`), y recién después lo marca `ENVIADO` (`outbox.ts:139-146`). Dos workers concurrentes pueden leer el mismo ítem y ambos llamar al delivery. El puerto `OutboxStore` no ofrece compare-and-swap, transacción ni reclamo atómico (`types.ts:37-43`), y el único store implementado es en memoria (`memory-store.ts:3-28`).
- **Persistencia.** La migración `migrations/001_outbox.sql` existe (con `UNIQUE` de `dedupe_key`, `CHECK` de clave de 50 dígitos e índice de ítem activo por documento, `001_outbox.sql:5-34`), pero **ningún código la usa**: no hay adaptador Postgres de `OutboxStore` y la búsqueda de `wires_fiscal_outbox`/`001_outbox` en código, config y docs no devuelve referencias.
- **Recuperación de una caída real.** El comentario de `processNextOutboxItem` dice que una caída deja rastro `INCIERTO` (`outbox.ts:101-108`), pero eso vale solo para una excepción capturada en proceso. Si el proceso muere después de persistir `ENVIADO` (`outbox.ts:139-146`) y antes de la respuesta, el ítem queda `ENVIADO` para siempre: nada lo vuelve a listar ni lo reconcilia.
- **Salida de `INCIERTO`.** No hay `GET` por clave, ni `requeue`, ni `confirm`, ni API de resolución manual: el puerto del store solo tiene `findByDedupeKey`, `get`, `save`, `update` y `listByEstado` (`types.ts:37-43`). `INCIERTO` es terminal por omisión.
- **Atadura entre lo aprobado y lo enviado.** El encolado usa el veredicto solo para `allowed`/`code`; ignora `verdict.approvalId` y no compara el `contentHash` ni el `payloadXml` recibidos con los de la propuesta aprobada (`outbox.ts:39-72`). Los propios tests encolan `payloadXml: "<MensajeReceptor/>"`, que no es el Mensaje Receptor de la propuesta, y la compuerta lo permite.
- **Idempotencia atómica.** El `findByDedupeKey` → `save` es check-then-act sin restricción de unicidad en el store en memoria (`outbox.ts:49-72`). Además, la deduplicación no filtra por estado: un ítem `CANCELADO`, `RESPONDIDO` o `INCIERTO` bloquea para siempre un nuevo encolado de la misma clave (`outbox.ts:49-52`), y la llave no incluye ambiente (`types.ts:17-35`), así que sandbox y producción comparten ítem.
- **Reintento seguro de errores retryables.** Un `{ kind: "error", retryable: true }` vuelve a `PENDIENTE` y se reenvía (`outbox.ts:180, 190-208`) aunque el envío anterior pueda haberse consumado en Hacienda; el contrato de `DeliveryResult` no define que `retryable` implique "no se envió" (`types.ts:50-58`).
- **Circuit breaker compartido, jitter, `Retry-After` real.** El 429 solo produce una espera local por ítem; no hay breaker global entre workers, ni jitter, ni parsing del header (depende de un adaptador que no existe en el repo). Un 429 consume intento, al revés de la regla 6 del diseño del informe 29.
- **Resto del camino fiscal.** El worker no filtra por tenant, no evalúa el plazo de 8 días hábiles antes de enviar, no emite eventos de auditoría, no firma el XML y el ítem no tiene campo de ambiente. `DeliveryPort` es una abstracción sin adaptador real de Hacienda en el repo.

## Hallazgos

### H1 · El XML que se envía no está atado a lo que la persona aprobó

**Prioridad: Alta.** `enqueueApprovedMensajeReceptor` confía en `payloadXml`, `contentHash`, `approvalId`, `documentId` y `clave` que le pasa el llamador; la compuerta solo autoriza `proposalId` (`outbox.ts:39-72`). Con una aprobación válida se puede encolar un Mensaje Receptor distinto del aprobado, y el worker lo enviaría tal cual. El test oficial lo hace sin querer (`outbox.test.ts:56`). Recomendación: que el encolado reciba solo `proposalId` y derive el XML, el hash y la clave de la propuesta/documento, y que el worker revalide el hash antes del envío.

### H2 · Sin claim atómico, el doble envío es posible

**Prioridad: Alta.** No hay lease ni fencing; dos `processNextOutboxItem` concurrentes sobre el mismo store pueden enviar el mismo ítem dos veces (`outbox.ts:114-146`). No lo ejecuté (no hay test de concurrencia), lo afirmo por lectura del código. Recomendación: claim con `FOR UPDATE SKIP LOCKED` o compare-and-swap en el store, con lease y fencing, como propone el diseño del informe 29.

### H3 · `ENVIADO` e `INCIERTO` no tienen salida

**Prioridad: Alta.** Un crash tras marcar `ENVIADO` deja el ítem colgado; un `INCIERTO` no se puede reconciliar ni reencolar (`types.ts:37-43`, `outbox.ts:139-163`). Recomendación: `GET` por clave antes de cualquier reenvío y una operación explícita de resolución.

### H4 · La idempotencia no es atómica ni persistente, y la deduplicación es permanente

**Prioridad: Media.** Check-then-act en memoria (`outbox.ts:49-72`); el `UNIQUE` de la migración no está cableado (`001_outbox.sql:7, 32-34`); un `CANCELADO`/`INCIERTO` bloquea el re-encolado de la misma clave para siempre. Recomendación: `INSERT ... ON CONFLICT DO NOTHING` en Postgres y política explícita por estado.

### H5 · El 429 agota intentos y no comparte breaker

**Prioridad: Media.** Tras 3 429 el ítem queda `INCIERTO` aunque Hacienda solo estaba limitando tasa (`outbox.ts:190-198`); no hay estado de breaker compartido ni `GET` previo al reenvío. Además, si el ítem más viejo está en backoff, `processNextOutboxItem` devuelve `backoff` y no procesa ningún otro pendiente (`outbox.ts:114-125`): bloqueo de cabeza de fila.

### H6 · Un error retryable se reintenta a ciegas

**Prioridad: Media.** Si el delivery devuelve `retryable: true` después de que la petición pudo llegar a Hacienda, el worker la reenvía. El contrato (`types.ts:50-58`) no aclara esa semántica. Recomendación: documentar `retryable ⇒ no enviado` o llevar esos casos a `INCIERTO` + reconciliación.

### H7 · Faltan piezas de contexto fiscal

**Prioridad: Baja.** El worker no filtra por tenant (`outbox.ts:114`), no mira el plazo antes de enviar, no audita el encolado/cancelación/envío, no firma el MR y no distingue ambiente (`types.ts:17-35`). Son requisitos del diseño del informe 29, no del esqueleto actual.

### H8 · Cobertura de tests incompleta sobre las ramas que sí existen

**Prioridad: Baja.** No hay test de la rama `backoff` (`outbox.ts:122-125`), del reintento por error retryable, del agotamiento de intentos, de una respuesta `rechazado`, de deduplicación entre tenants/estados, ni de que un `INCIERTO` no se reenvíe. Un 8/8 no cubre el estado machine completo.

## Veredicto

**PASA como esqueleto en memoria del outbox:** los 8 tests pasan y el código garantiza lo esencial del flujo feliz y de los estados peligrosos simples: no se encola sin aprobación vigente, se re-verifica la compuerta antes de enviar y se cancela si cambió, un 429 espera al menos 10 minutos, y una excepción o un error no reintentable terminan en `INCIERTO` sin reenvío silencioso.

**NO PASA como outbox fiscal listo para producción ni como implementación del diseño del informe 29:** no hay store Postgres (la migración no está cableada), no hay claim atómico que evite el doble envío concurrente, el payload enviado no está atado a la aprobación, y `ENVIADO`/`INCIERTO` no tienen recuperación ni reconciliación. Es una base correcta para el state machine; lo que falta es exactamente lo que hace que el Mensaje Receptor no se pierda ni se duplique.
