# 22 · Integridad de la cadena de auditoría (`prev_hash` / `event_hash`)

Fecha: 2026-12-13 · Repo: `C:\Users\solan\Documents\Personal\Hacks\wires` · Modo: solo lectura.
Este documento es el único archivo escrito. No se instalaron dependencias, no se ejecutaron migraciones ni pruebas.

## Contexto

`wires` es hoy un esqueleto, no un sistema. El repo no tiene commits (`git log` responde "does not have any commits yet") y todos los archivos están sin trackear. No existe `apps/`, aunque `package.json:21-25` apunta a `apps/wires-console`, `apps/wires-mcp` y `apps/wires-agent`; `test:security` (`package.json:20`) apunta a `packages/wires-core/tests/security.test.ts`, que tampoco existe.

Lo que existe sobre auditoría:

| Pieza | Ubicación | Qué es |
| --- | --- | --- |
| Tabla `wires_audit_events` | `packages/wires-core/migrations/001_init.sql:223-267` | DDL: columnas, CHECKs, índice de cadena |
| Notas de diseño del encadenamiento | `001_init.sql:273-282` | Prosa: cómo se calcula y qué se impide |
| Pendientes "antes de producción" | `001_init.sql:295-308` | RLS, privilegios, retención, anclaje externo |
| Schema Zod | `packages/core/src/schemas/audit.ts:23-47` | `AuditEventSchema` y `AuditEventInputSchema` |
| Hash canónico | `packages/core/src/hash.ts:11-40` | `canonicalJsonString`, `sha256CanonicalJson`, `sha256Hex` |
| Redacción | `packages/core/src/redact.ts:5-13` | `redactAuditText` (regex sobre strings) |
| Métrica del libro | `evals/wires/metrics.md:120-143` | Fórmula en prosa, sin SQL |

Búsquedas hechas: `prev_hash|event_hash|prevHash|eventHash`, `audit|Audit|AUDIT`, `TRIGGER|FUNCTION|advisory|FOR UPDATE|SERIALIZABLE|pgcrypto|digest(`, `wires_audit_events|AuditEvent`. Resultado: no hay ningún TRIGGER, FUNCTION, advisory lock ni `FOR UPDATE` en todo el repo, y **no hay código que escriba, lea, verifique o pruebe eventos de auditoría**. La cadena existe solo como DDL y como intención documentada.

## Hallazgos

Severidad: Crítico / Alto / Medio / Bajo, según impacto sobre la garantía que la cadena promete.

### A. Cómo se calcula

**F-A1 · Alto · El cálculo no está implementado.**
La única definición es un comentario: "event_hash es el sha256 del contenido del evento + prev_hash" (`001_init.sql:251-253`) y "se calcula sobre el contenido del evento MÁS ese prev_hash" (`001_init.sql:275-276`). `AuditEventInputSchema` omite `id`, `prevHash`, `eventHash` y `creadoEn` (`audit.ts:40-45`), pero no hay ninguna función que reciba ese input y devuelva el hash: ningún módulo del repo calcula `event_hash`. `event_hash` es `NOT NULL` (`001_init.sql:249`), así que hoy no hay un camino tipado para insertar un evento.

**F-A2 · Alto · El preimage es ambiguo y no está versionado.**
"Contenido del evento + prev_hash" no define: qué campos entran, en qué orden, si `prev_hash` entra como campo del JSON o concatenado con separador, si hay domain separation, ni si `id`, `tenant_id`, `document_id`, `actor_id` y `creado_en` forman parte del hash. Dos implementaciones razonables producen hashes distintos e incompatibles. Si `creado_en` no entra, la fecha se puede alterar sin romper la cadena; si entra, hay que fijarla en la app antes de hashear, porque el `DEFAULT now()` de la DB (`001_init.sql:250`) no es el mismo valor que ve el writer. Tampoco hay un `hash_version` en la tabla: cambiar el esquema de hash en el futuro invalidaría toda la cadena sin forma de distinguir versiones.

**F-A3 · Medio · La canonicalización no es determinista para todo JSON.**
`canonicalizeJsonValue` (`hash.ts:11-27`) no define `undefined`, `NaN`, `Infinity`, `-0`, números fuera de precisión segura, `Date` ni `BigInt`; `JSON.stringify` los colapsa o transforma: `{a: undefined}` y `{}` producen el mismo string, `[undefined]` y `[null]` también, `NaN` e `Infinity` se vuelven `null`. `payload_redactado` es `z.record(z.string(), z.unknown())` (`audit.ts:31`), así que admite esos valores. Además la comparación de claves usa `localeCompare` (`hash.ts:21`), que depende del locale/ICU: dos máquinas pueden ordenar distinto claves no ASCII y producir hashes distintos para el mismo evento.

**F-A4 · Medio · jsonb normaliza y puede romper el recálculo.**
`payload_redactado` es `jsonb` (`001_init.sql:245`): Postgres reordena claves, elimina duplicados y normaliza números (`1.0` → `1.0` como numeric, no float). Al leerlo de vuelta, `pg` puede devolver los numeric como string. Si se hashea en TS al insertar y se recalcula desde la fila al verificar, los bytes pueden no coincidir sin que haya tampering. Hay que decidir una autoridad: o se guarda el preimage canónico exacto (texto) y se hashea eso, o se define una representación parseada estable y se prueba el round-trip jsonb ↔ TS.

**F-A5 · Bajo · Sin dominio ni versión.**
El mismo `sha256CanonicalJson` se usa para el `content_hash` de propuestas (`approval-gate/src/gate.ts:30-32`) y para lo que se use en auditoría. Los shapes difieren hoy, pero un prefijo de dominio (`wires.audit.v1`) o un campo `v` en el preimage evita colisiones lógicas entre artefactos y permite migrar.

### B. Cómo se verifica

**F-B1 · Alto · No existe verificador.**
No hay consulta recursiva, CLI, test ni función que recorra la cadena. El índice `(tenant_id, creado_en)` (`001_init.sql:265-267`) está pensado para "recorrido de la cadena completa", pero recorrer por fecha es incorrecto: `creado_en` tiene `DEFAULT now()` (`001_init.sql:250`), que es el timestamp de inicio de la transacción; todos los eventos de una transacción empatan, y un reloj movido puede invertir el orden. La cadena se debe recorrer por `prev_hash`.

**F-B2 · Medio · La DB no calcula ni valida `event_hash`.**
No hay trigger, columna generada ni CHECK contra el contenido: cualquier writer puede insertar un hash arbitrario que cumpla el regex de `event_hash` (`001_init.sql:249`). La única validación posible es posterior, por un verificador que no existe.

**F-B3 · Medio · No hay FK de `prev_hash` a `event_hash`.**
Un evento puede apuntar a un hash inexistente, a un evento de **otro tenant** o a sí mismo, y la DB lo acepta. El índice único `(tenant_id, prev_hash)` (`001_init.sql:257-259`) solo impide dos sucesores con el mismo padre; no valida que el padre exista ni que sea del mismo tenant.

**F-B4 · Alto · El invariante de génesis es falso.**
El comentario dice que el único `prev_hash NULL` por tenant es el del primer evento (`001_init.sql:280-281`), pero el índice es parcial (`WHERE prev_hash IS NOT NULL`). En Postgres los NULL son distintos entre sí en un índice único, y con el predicado quedan fuera: nada impide dos o más génesis por tenant. Cada génesis arranca una cadena paralela; un verificador que empiece por uno solo puede no ver los eventos huérfanos.

**F-B5 · Bajo · El enum de actor no concuerda entre Zod y la DB.**
La DB exige minúsculas: `actor IN ('rule','agent','human','robot','system')` (`001_init.sql:242`). El schema Zod define mayúsculas: `z.enum(["RULE","AGENT","HUMAN","ROBOT","SYSTEM"])` (`audit.ts:4`). No hay mapeo: insertar el objeto parseado por Zod viola el CHECK. Además la DB usa `actor` + `actor_id` y el schema `actorType` + `actorId`.

### C. Qué pasa si alguien borra o altera una fila

**F-C1 · Crítico · Nada impide UPDATE ni DELETE.**
La tabla no tiene trigger, política ni privilegio revocado. El comentario "Un evento nunca se actualiza ni se borra: la tabla es de solo inserción" (`001_init.sql:282`) es una intención, y "rol de aplicación sin UPDATE/DELETE" está en la lista de pendientes (`001_init.sql:303`). Hoy cualquier rol con escritura (empezando por el dueño de la tabla) puede editar o borrar. La detección dependería de un verificador que no existe.

**F-C2 · Alto · Borrar la cola no se detecta.**
Si se borran los últimos N eventos, o toda la cadena de un tenant, no queda successor que delate el hueco. La propia migración reconoce que falta un anclaje externo (`001_init.sql:305-307`). Lo mismo aplica a un restore de backup viejo: la cadena "retrocede" y sigue siendo internamente consistente.

**F-C3 · Alto · Reescritura completa.**
Un atacante con escritura puede borrar un evento del medio, recalcular el `event_hash` de todos los sucesores e insertar una cadena consistente otra vez. Sin un ancla externa (o una firma con clave que el atacante no tenga) no hay forma de distinguir la cadena original de la reescrita. La cadena sola prueba integridad accidental, no resistencia a un actor con acceso a la DB.

**F-C4 · Medio · `ON DELETE SET NULL` altera la evidencia.**
`document_id` referencia `wires_documents` con `ON DELETE SET NULL` (`001_init.sql:227-228`). Si se borra un documento, sus eventos quedan sin vínculo y la vista "¿Por qué?" se rompe aunque los hashes sigan bien. Además el SET NULL es un UPDATE disparado por la FK: un trigger naive que rechace todo UPDATE bloquearía el borrado del documento o exigiría manejarlo explícitamente.

**F-C5 · Medio · Sin RLS ni aislamiento de la cadena.**
La migración lo dice: no hay RLS (`001_init.sql:295-302`). Un tenant puede leer la cadena de otro; y si `tenant_id` viene del cliente, puede insertar eventos con el `prev_hash` de otro tenant (no hay FK que lo ate al mismo tenant) o crear un génesis paralelo.

**F-C6 · Bajo · Un génesis borrado deja huérfanos invisibles.**
Si se borra el evento con `prev_hash NULL` y el resto queda, un verificador que solo recorra desde NULL no encuentra nada y podría reportar "cadena vacía" en vez de "rota". Hay que comparar el conjunto de ids alcanzados contra el total de filas del tenant.

### D. Concurrencia al encadenar

**F-D1 · Alto · No hay protocolo de append ni retry.**
Con dos transacciones concurrentes, ambas leen el mismo head `H`, ambas calculan `prev_hash = H` e insertan. El índice único `(tenant_id, prev_hash)` hace fallar una con `23505`. Eso preserva la linealidad, pero sin un retry que relea el head el evento se pierde o se revierte la transacción. No existe ese retry.

**F-D2 · Medio · La lectura del head no está serializada.**
`ORDER BY creado_en DESC LIMIT 1` no es correcto: timestamps empatados, reloj movido y, en READ COMMITTED, el head no confirmado de otra transacción no se ve. Opciones: advisory lock por tenant (`pg_advisory_xact_lock`), una tabla de head con `SELECT ... FOR UPDATE`, o INSERT + retry por `23505`. Cualquiera necesita prueba de concurrencia real.

**F-D3 · Bajo · Una sola cadena por tenant serializa las escrituras.**
Es aceptable para el volumen de facturas de una pyme, pero conviene documentarlo como cuello de botella. Checkpoints periódicos o un árbol de Merkle quitarían la serialización global (a costa de más complejidad).

**F-D4 · Bajo · `creado_en` no sirve para ordenar dentro de una transacción.**
`DEFAULT now()` es el timestamp de inicio de la transacción. Todos los eventos de una misma transacción comparten fecha. La vista "¿Por qué?" debe ordenar por la cadena (o por una secuencia monotónica), no por fecha.

### E. La consulta "filas del libro escritas sin aprobación válida = 0"

**F-E1 · Alto · La consulta no existe.**
Solo está la fórmula en prosa en `evals/wires/metrics.md:120-143`. No hay SQL ni código que la ejecute, y el documento mismo exige verificar la cadena antes de contar (`metrics.md:17,140`), cosa que hoy es imposible (F-B1).

**F-E2 · Alto · `a.valida` es mutua y hace la métrica retroactiva.**
La aprobación se crea con `valida = true` (`gate.ts:150`) y `editProposal` la invalida (`gate.ts:90`, `store.ts:43-53`). Si una fila se escribió con una aprobación válida y después alguien edita la propuesta, la aprobación histórica pasa a `false` y la fila se cuenta como "sin aprobación" aunque en el momento de escribir sí la tenía. Al revés, `valida` se puede volver a poner en `true` a mano (no hay trigger), blanqueando una escritura inválida. Además `wires_approvals_one_valid_idx` es por propuesta, no por documento: versiones distintas del mismo documento pueden tener cada una su aprobación válida, y una ejecución con una aprobación vieja puede escribir una fila obsoleta si la invalidación no ocurrió (no es una sola transacción en el store en memoria; en Postgres habría que probar el aislamiento). La métrica debe basarse en un hecho inmutable guardado al lanzar la escritura, no en el estado actual de `valida`.

**F-E3 · Alto · `prop(r)` no está definido y la igualdad puede ser trivial.**
Si `r` se mapea por `execution.approval_id → approval.proposal_id → proposal`, entonces `a.content_hash = prop(r).content_hash` se cumple por construcción para la propuesta que la aprobación aprobó; no valida que la fila realmente escrita corresponda a ese contenido. La fila la escribe Power Automate leyendo un archivo que dejó el puente: si el archivo se altera, el libro puede tener otra fila y la consulta no lo ve. Falta guardar el hash de la fila entregada a PAD y exigir que PAD devuelva el mismo hash.

**F-E4 · Medio · `estado = 'ok'` no coincide con la DB.**
`metrics.md:140` usa `estado = 'ok'` en minúscula, pero el CHECK de `wires_executions` solo admite `'OK'` mayúscula (`001_init.sql:187-193`). Una consulta literal con `'ok'` devuelve 0 filas y la métrica daría **0 por vacío**, no por corrección. Es exactamente el falso positivo que la métrica tiene que evitar.

**F-E5 · Medio · La comparación temporal no es confiable.**
`a.decidido_en < t_r` depende de timestamps provistos por la app (`ApprovalSchema.decididoEn`, `gate.ts:149`; `terminado_en` del PAD). No son monotónicos, pueden empatar o backdatearse. Mejor comparar ids/eventos encadenados, o guardar un booleano `approved_before_launch` calculado por la compuerta.

**F-E6 · Medio · No ve las filas escritas fuera del sistema.**
La consulta solo mira filas que el sistema cree haber escrito (ejecuciones PAD OK). No ve filas escritas a mano en el libro de Excel ni escrituras del puente sin ejecución registrada. Para que "0" signifique algo hay que reconciliar el libro real: cada fila debe casar con una ejecución/propuesta por hash, y las que no casen son el hallazgo verdadero.

**F-E7 · Bajo · "0" sin denominador es engañoso.**
Con tablas vacías también da 0. Hay que reportar `sin_aprobación / total_filas` y `n` (como la fórmula de `metrics.md:135`), y exigir `n > 0` para declarar la meta cumplida.

**F-E8 · Medio · La métrica es indecidible por su propia definición.**
`metrics.md:17,140` exige verificar la cadena antes de contar. Sin verificador (F-B1), la única respuesta honesta hoy es `no concluyente`, no `0`.

### F. Hallazgos laterales del mismo subsistema

**F-F1 · Medio · La compuerta no emite eventos de auditoría.**
`decide` (`gate.ts:124-154`) y `editProposal` (`gate.ts:77-122`) no escriben `APPROVAL_GRANTED`, `APPROVAL_REJECTED` ni `APPROVAL_INVALIDATED`, aunque existen en el enum (`audit.ts:12-14`). La cadena no tiene nada que encadenar en el flujo real.

**F-F2 · Bajo · Dos migraciones crean `wires_approvals` con shapes distintos.**
`001_init.sql:153-163` la crea con `decidido_en DEFAULT now()`; `packages/approval-gate/migrations/001_approval_gate.sql:5-14` la crea sin default. Como ambas usan `IF NOT EXISTS`, el shape final depende del orden de ejecución.

**F-F3 · Bajo · La redacción no es un invariante estructural.**
`redactAuditText` (`redact.ts:5-13`) es una lista de regex sobre strings; no recorre el payload anidado ni garantiza que no quede PII en nombres, montos o claves no previstas. La DB acepta cualquier `jsonb` (`001_init.sql:245`). Si "nunca PII en claro" es un invariante de la bitácora, debe aplicarse estructuralmente antes del insert y probarse.

## Riesgos

| # | Riesgo | Impacto | Probabilidad hoy | Mitigación propuesta |
| --- | --- | --- | --- | --- |
| R1 | No hay writer ni verificador: la cadena es decorativa | La garantía "nadie borró una fila" no se puede afirmar | Alta (es el estado actual) | Implementar append + verifier + tests (P0-3, P0-4) |
| R2 | Hash sin contrato definido | Dos implementaciones incompatibles; verificación imposible | Alta | Contrato v1 con preimage explícito y vectores dorados (P0-1) |
| R3 | UPDATE/DELETE permitidos | Evidencia alterable o borrable | Alta | Trigger de inmutabilidad + privilegios (P0-2) |
| R4 | Truncado de cola o reescritura total | Pérdida silenciosa de evidencia | Media | Ancla externa periódica (P0-5) |
| R5 | Concurrencia sin retry | Pérdida de eventos o transacciones fallidas | Media | Lock por tenant + retry probado (P0-3) |
| R6 | Métrica del libro ambigua o mutua | Reportar 0 cuando no corresponde (o viceversa) | Alta | Snapshot inmutable + reconciliación del libro (P0-6) |
| R7 | Sin RLS | Fuga entre tenants y escritura cruzada | Media | RLS + rol NOSUPERUSER NOBYPASSRLS (P1-1) |
| R8 | jsonb/locale rompen el recálculo | Falsos positivos de tampering o hashes distintos entre máquinas | Media | Canonicalizador determinista + round-trip probado (P0-1) |

## Propuestas

### P0 · Antes de escribir el primer evento

**P0-1 · Contrato de hash v1 explícito y probado.**
Definir un schema `AuditEventHashInputV1` con todos los campos que se quieren proteger (`v`, `tenantId`, `eventId`, `documentId`, `tipo`, `actorType`, `actorId`, `payloadRedactado`, `creadoEn`, `prevHash`), canonicalizarlo con una función determinista y hashear con `sha256Hex`. Ordenar claves por code unit (`a < b ? -1 : a > b ? 1 : 0`), no por `localeCompare`. Rechazar `undefined`, `NaN`, `Infinity` y no-finitos en el payload antes de hashear (o definirlos explícitamente). Guardar `hash_version` en la tabla. Publicar 3-5 vectores dorados (preimage + hash esperado) como test.

**P0-2 · Invariantes en la base, no solo en comentarios.**

```sql
-- Un solo génesis por tenant (hoy el índice parcial no lo impide).
CREATE UNIQUE INDEX wires_audit_one_genesis_idx
  ON wires_audit_events (tenant_id)
  WHERE prev_hash IS NULL;

-- prev_hash debe existir en el mismo tenant (requiere este unique).
ALTER TABLE wires_audit_events
  ADD CONSTRAINT wires_audit_tenant_event_hash_key UNIQUE (tenant_id, event_hash);
ALTER TABLE wires_audit_events
  ADD CONSTRAINT wires_audit_prev_fk
  FOREIGN KEY (tenant_id, prev_hash)
  REFERENCES wires_audit_events (tenant_id, event_hash)
  DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE wires_audit_events
  ADD CONSTRAINT wires_audit_no_self_loop CHECK (prev_hash IS DISTINCT FROM event_hash);
```

Nota: la FK compuesta con `prev_hash NULL` pasa por MATCH SIMPLE (el génesis es válido). Un CHECK de self-loop no evita ciclos de 2+ eventos; el verificador sí.

**P0-3 · Append serializado con retry.**

```ts
await db.tx(async (tx) => {
  await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [tenantId]);
  // Head = evento sin sucesor (la cadena es lineal por el índice único).
  const head = await tx.maybeOne(`
    SELECT e.event_hash
    FROM wires_audit_events e
    WHERE e.tenant_id = $1
      AND NOT EXISTS (
        SELECT 1 FROM wires_audit_events s
        WHERE s.tenant_id = e.tenant_id AND s.prev_hash = e.event_hash
      )`, [tenantId]);
  // Si no hay head: prev = NULL (génesis). Si hay más de uno: cadena rota, abortar.
  const eventHash = sha256AuditEvent({ ...event, prevHash: head?.event_hash ?? null });
  await tx.query("INSERT INTO wires_audit_events (...) VALUES (...)", [...]);
});
```

Con el advisory lock no hace falta retry por `23505`, pero igual hay que manejar el error como alarma (indica un writer que no respetó el lock). Probar con N escrituras concurrentes que la cadena resultante tenga N eventos y un solo head.

**P0-4 · Verificador reproducible.**
Un comando `wires audit verify --tenant <id>` que recorra desde el génesis por `prev_hash` con CTE recursiva, detecte ciclos (array de ids visitados o límite de profundidad), recalcule cada `event_hash` y compare:
- `prev_hash` del evento = `event_hash` del anterior,
- hash recalculado = `event_hash` guardado,
- cantidad de eventos alcanzados = cantidad total de filas del tenant (detecta huérfanos y génesis múltiples),
- último `event_hash` = ancla externa (P0-5).

Matriz de tests mínima: cadena limpia → OK; borrar del medio → roto en el sucesor; editar payload → mismatch; borrar la cola → roto solo con ancla; insertar génesis paralelo → huérfano detectado; `prev_hash` de otro tenant o self-loop → rechazado por la FK/CHECK; 10 appends concurrentes → cadena lineal.

**P0-5 · Ancla externa de la cadena.**
Guardar periódicamente (por ejemplo al cerrar el día) el último `event_hash` por tenant en un lugar que el rol de la app no pueda reescribir: un archivo firmado en un bucket WORM, un commit en un repo, o una tabla `wires_audit_anchors` con privilegios distintos y trigger de inmutabilidad. El verificador compara contra el ancla más reciente: detecta truncado de cola y reescritura completa. Antes de implementar retención/particionado, anclar lo que se va a borrar.

**P0-6 · Métrica del libro v2: capturar el hecho, no inferirlo.**

Agregar a `wires_executions` (o al payload de eventos `PAD_LAUNCHED`/`PAD_RESULT`) un snapshot inmutable al lanzar:
`approval_id`, `approval_content_hash`, `approval_valid_at_launch boolean`, `fila_libro_sha256`, `pad_result_sha256`.

```sql
-- Filas escritas por PAD cuyo lanzamiento no tenía aprobación válida
-- para el hash exacto del contenido entregado a PAD.
SELECT
  count(*) FILTER (
    WHERE NOT approval_valid_at_launch
       OR approval_content_hash IS DISTINCT FROM fila_libro_sha256
  ) AS sin_aprobacion,
  count(*) AS total
FROM wires_executions
WHERE paso = 'pad' AND estado = 'OK';  -- 'OK' mayúscula, como el CHECK
```

Complementos obligatorios:
- Reconciliar el libro real: cada fila del Excel debe casar por hash con una ejecución/propuesta; las filas del libro sin ejecución son `sin_aprobacion` por definición.
- Exigir `total > 0` para declarar la meta; reportar también el porcentaje.
- Si la cadena de auditoría no verifica, reportar `no concluyente` (regla de `metrics.md:17`).
- Corregir `metrics.md:140` (`'ok'` → `'OK'`) y reemplazar `a.valida` por el snapshot.

### P1 · Antes de producción

**P1-1 · RLS y privilegios.** Habilitar RLS en `wires_audit_events` con política por `tenant_id` de sesión, rol de aplicación `NOSUPERUSER NOBYPASSRLS`, y roles separados: writer solo INSERT, reader solo SELECT, ningún rol de aplicación con UPDATE/DELETE. Trigger `BEFORE UPDATE OR DELETE` que lance excepción (con manejo explícito del `SET NULL` de `document_id` o cambiando esa FK a `RESTRICT`).

**P1-2 · Integrar la auditoría al flujo real.** La compuerta debe emitir `APPROVAL_GRANTED`/`APPROVAL_REJECTED`/`APPROVAL_INVALIDATED`; la ingesta `DOCUMENT_RECEIVED` y `RULE_EVALUATED`; las salidas `HACIENDA_RESPONSE`, `PAD_LAUNCHED`, `PAD_RESULT`, `QUEUE_CLOSED`. Mapear `actorType` mayúscula del schema a minúscula de la DB (o cambiar el CHECK). Redactar el payload de forma estructural antes del insert.

**P1-3 · Orden correcto de la vista "¿Por qué?".** Ordenar por la cadena (o por una secuencia monotónica agregada a la tabla), no por `creado_en`.

**P1-4 · Retención con ancla.** Si se particiona o se borra auditoría vieja, anclar primero el último hash de cada partición; si no, el verificador reportará una cadena truncada para siempre.

**P1-5 · Restore probado.** Un restore de backup debe pasar el verificador y comparar contra el ancla. Probar el caso "backup viejo": debe detectarse como cadena corta, no como cadena válida.

### P2 · Mejoras

**P2-1 · Checkpoints/Merkle** para quitar la serialización por tenant y permitir verificación incremental.
**P2-2 · Firma de la cadena** con una clave fuera de la DB (HSM o similar), o anclaje a un servicio externo de transparencia.
**P2-3 · Alerta operativa** cuando el verificador falla o cuando el conteo de eventos no coincide con el ancla.
**P2-4 · Prueba de round-trip** `payload TS → jsonb → TS` para cada tipo de valor admitido, integrada a la suite.

## Qué no verifiqué

- No ejecuté Postgres, ni las migraciones, ni SQL alguno: no validé empíricamente el comportamiento de jsonb, numeric, ni de la FK compuesta propuesta.
- No corrí tests (no hay tests de la cadena; los únicos de hash son `packages/core/tests/hash.test.ts`) ni instalé dependencias.
- No existe `apps/`, así que no hay flujo real de ingesta, propuesta, aprobación o PAD que auditar; el análisis es sobre DDL, schemas y documentación.
- No revisé el libro de compras real ni Power Automate: la parte de reconciliación del libro es una propuesta, no algo comprobado contra archivos.
- No revisé `warden` ni `quimera` upstream; solo lo citado en este repo.
- No hay historial git (el repo no tiene commits), así que no pude comparar cambios ni atribuir archivos a tareas previas.
- No verifiqué backups, retención ni configuraciones de despliegue: no existen en el repo.
- No probé la concurrencia ni el rendimiento del verificador propuesto; son diseños, no mediciones.
