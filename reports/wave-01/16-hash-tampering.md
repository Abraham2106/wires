# 16 · Integridad del content_hash

- **Repo:** `C:\Users\solan\Documents\Personal\Hacks\wires` (rama `main`, sin commits todavía; todo el árbol está sin trackear, así que revisé el working tree completo).
- **Tarea:** revisión acotada de solo lectura sobre la integridad del `content_hash`. No modifiqué código ni configuración; este informe es el único archivo escrito.
- **Archivos leídos:** `packages/core/src/hash.ts`, `packages/core/src/schemas/{proposal,approval,primitives,audit}.ts`, `packages/core/tests/hash.test.ts`, `packages/approval-gate/src/{gate,store,index}.ts`, `packages/approval-gate/tests/gate.test.ts`, `packages/approval-gate/migrations/001_approval_gate.sql`, `packages/wires-core/migrations/001_init.sql`, `docs/wires/{glosario,runbook,proceso}.md`, `docs/wires/adr/0002-compuerta-aprobacion-typescript.md`, `rpa/power-automate/RegistrarCompra/README.md`.
- **Método:** lectura estática + reproducción en un `node -e` aislado de la canonicalización de `hash.ts` (sin instalar dependencias). No se ejecutaron las pruebas del repo.

## Contexto

El diseño es una compuerta de aprobación atada al contenido exacto de una propuesta: la persona aprueba un hash SHA-256 del JSON canónico de la propuesta y ninguna salida (Hacienda o Power Automate) debería ejecutarse sin una aprobación válida para el hash vigente (ADR 0002, `docs/wires/glosario.md:47-51`, `packages/wires-core/migrations/001_init.sql:284-293`).

La pieza implementada hoy es:

- `sha256CanonicalJson` / `canonicalizeJsonValue` (`packages/core/src/hash.ts`).
- `ApprovalGate` (`packages/approval-gate/src/gate.ts`) con `createProposal`, `editProposal`, `decide` y `check`.
- `InMemoryApprovalStore` (`packages/approval-gate/src/store.ts`) como puerto de persistencia; el schema Postgres está en dos migraciones.
- Los schemas Zod de propuesta/aprobación en `packages/core/src/schemas/`.

La revisión confirma la regla central (el hash se recalcula en `check()`), pero encuentra huecos en la cadena aprobación → ejecución, en la confianza que `decide()` deposita en el hash guardado, en la canonicalización y en la cobertura de pruebas.

## Hallazgos

### Campos que entran exactamente en el hash

`ProposalContentSchema` (`packages/core/src/schemas/proposal.ts:45-55`) define el contenido congelado:

| Campo | ¿Entra? | Nota |
| --- | --- | --- |
| `documentId` | Sí | Ata la aprobación al documento; no entra el `tenantId`. |
| `version` | Sí | Una versión nueva siempre cambia el hash. |
| `action` | Sí | `ACCEPT` / `PARTIAL` / `REJECT`. |
| `cuentaContable` | Sí | |
| `motivo` | Sí | |
| `mensajeReceptorXml` | Sí | El string XML tal cual, no el XML re-serializado. |
| `filaLibro` | Sí | Objeto completo: `fecha`, `emisor`, `cedulaEmisor`, `clave`, `tipoDocumento`, `cuentaContable`, `subtotal`, `impuesto`, `total`, `moneda`. |
| `explicacionAgente` | No | Se muestra a la persona pero no está atada a la aprobación. |
| `modeloUsado` | No | |
| `id` de la propuesta | No | Cambia en cada edición por diseño. |
| `creadoEn` | No | |
| `contentHash` | No | Es el resultado, no la entrada. |

`ApprovalGate.contentHash` parsea con `ProposalContentSchema` (`gate.ts:30-32`), que es `.strict()`: un campo extra hace fallar el parseo en vez de colarse en el hash. `check()` reconstruye el mismo objeto campo por campo (`gate.ts:179-187`).

**H-01 (informativo) · Deriva entre documentación e implementación sobre los campos hasheados.**
El glosario (`docs/wires/glosario.md:49`), el ADR 0002 (`:11`) y el comentario de la migración (`001_init.sql:131-132`) dicen que el hash cubre "acción, cuenta contable, XML del Mensaje Receptor y fila del libro". La implementación además incluye `motivo`, `documentId` y `version`. El superconjunto es más seguro (impide reutilizar un hash entre documentos o versiones), pero la documentación debe describir el contrato real; si mañana alguien "alinea" el código con el texto, perdería `version`/`documentId`.

### Canonicalización JSON

`canonicalizeJsonValue` (`hash.ts:11-27`) ordena claves con `Object.keys(value).sort((a, b) => a.localeCompare(b))` y delega el resto a `JSON.stringify` (`hash.ts:29-31`).

**H-02 (medio) · La canonicalización no es una especificación estable ni portable.**
`localeCompare` depende del locale/ICU por defecto, no del orden de code units. Reproducción con Node v24.22.3 (locale por defecto `en-US`):

```text
claves: ['a','B','_x','á','Z','z','A','10','2']
localeCompare: ['_x','10','2','a','A','á','B','z','Z']
code units   : ['10','2','A','B','Z','_x','a','z','á']
'B'.localeCompare('a') === 1   // code unit diría 'B' < 'a'
```

Con el schema actual (claves ASCII en camelCase) ambos órdenes probablemente coinciden hoy, pero el hash queda atado a la versión de ICU/CLDR de Node: una actualización de Node o un locale distinto puede reordenar claves y producir `HASH_MISMATCH` sobre una propuesta legítima. El mismo problema aplica a cualquier otro lenguaje que quiera recalcular el hash (Power Automate/.NET, SQL).

Además `JSON.stringify` no es un validador de JSON; reproduce en el `node -e` de esta revisión:

- `{a: undefined, b: 1}` y `{b: 1}` producen el mismo hash (la clave con `undefined` desaparece).
- `Infinity` y `NaN` se serializan como `null` (mismo hash que `null`).
- `-0` y `0` producen el mismo hash.
- `9007199254740993` y `9007199254740992` producen el mismo hash (pérdida de precisión por double).
- No hay normalización Unicode (NFC/NFD): un acento compuesto y uno descompuesto hashean distinto.

Hoy el schema estricto evita casi todos estos casos, pero la función es genérica y exportada (`@wires/core`), así que la ambigüedad es alcanzable desde cualquier consumidor.

**H-03 (medio) · `filaLibro` usa números flotantes para montos fiscales.**
`FilaLibroSchema` (`proposal.ts:16-18`) declara `subtotal`, `impuesto` y `total` como `z.number().nonnegative()`, aunque el repo ya tiene `packages/core/src/money.ts` justamente para montos exactos. Con doubles: `0.1 + 0.2` no hashea igual que `0.3`; además el valor guardado en `jsonb` y releído puede cambiar de representación textual (por ejemplo escala de `numeric`) y cualquier reimplementación (Power Automate) formatea números distinto. Es el punto más frágil del hash para el caso "una coma cambiada": la coma decimal puede importar o no según cómo se construya el número antes del hash.

### Mutabilidad de objetos en memoria

**H-04 (medio) · El store en memoria devuelve referencias vivas y no congela nada.**
`InMemoryApprovalStore.saveProposal` guarda el objeto por referencia (`store.ts:20-22`), `getProposal` lo devuelve por referencia (`store.ts:24-26`), `latestApproval` también (`store.ts:38-41`) y `invalidateApprovals` muta `approval.valida` in place (`store.ts:43-53`). `createProposal` guarda y retorna el mismo objeto (`gate.ts:69-70`). No hay `Object.freeze`, `structuredClone` ni copia defensiva en `packages/` (verificado por grep). En consecuencia:

- Quien reciba la propuesta de `createProposal` o `getProposal` puede mutarla y cambia lo que la compuerta hashea después.
- La prueba `detecta hash manipulado en el store` (`gate.test.ts:114-129`) depende exactamente de esa aliasing: `{ ...proposal, cuentaContable: "9-9-99" }` se guarda con el mismo `id` y pisa la entrada. En Postgres eso sería un `UPDATE`, no un overwrite silencioso.
- La semántica del store de pruebas difiere de la del store real, así que las pruebas no reproducen lo que pasará en producción.

`editProposal` hace un spread superficial de `current` (`gate.ts:106-119`), pero luego sobreescribe `filaLibro` con el valor parseado por Zod, así que la versión editada no comparte ese objeto con la anterior. No obstante, el resto del flujo sigue expuesto mientras `getProposal` retorne la referencia interna.

### Comparación timing-safe

**H-05 (bajo) · La comparación de hashes no es timing-safe.**
`gate.ts:188` compara con `!==` (`approval.contentHash !== currentHash || proposal.contentHash !== currentHash`). No hay `crypto.timingSafeEqual` en el repo. Los hashes no son secretos (se derivan de contenido que el atacante puede conocer), así que la explotación práctica exige un oráculo de prefijo muy preciso; aun así, un `!==` de strings cortocircuita y filtra cuántos caracteres iniciales coinciden. Es defensa en profundidad de arreglo barato: `timingSafeEqual` sobre dos `Buffer` de 32 bytes (previo chequeo de longitud, que el schema ya fija en 64 hex). La igualdad en SQL (`WHERE content_hash = ...`) queda fuera de este alcance y no debería usarse como oráculo externo.

### Recalcular siempre en check()

**Bien:** `check()` (`gate.ts:160-196`) no confía en el hash almacenado: recalcula `currentHash` desde los campos de la propuesta vigente y exige que coincidan **tanto** `approval.contentHash` como `proposal.contentHash` (`gate.ts:179-194`). También rechaza propuestas inexistentes, sin aprobación, rechazadas e invalidadas. La prueba de hash manipulado en el store pasa por este camino.

**H-06 (alto) · `decide()` no recalcula: confía en `proposal.contentHash` del store.**
En `gate.ts:130-145` se lee la propuesta y la aprobación se guarda con `contentHash: proposal.contentHash`, sin volver a derivarlo del contenido. Si la fila del store fue alterada (contenido cambiado y hash viejo, o al revés), una persona puede aprobar un hash que no corresponde al contenido que vio en la consola. `check()` después lo niega (fail-safe), pero la fila de aprobación queda registrada como evidencia engañosa y puede ocupar el índice único de "una aprobación válida por propuesta" (`wires_approvals_one_valid_idx`) bloqueando una aprobación nueva hasta invalidarla. `decide()` debería recalcular y lanzar `ERR_GATE_HASH_MISMATCH` si no coincide.

**H-07 (alto) · TOCTOU entre `check()` y la ejecución; la ejecución no queda atada al hash.**
`check()` hace dos `await` separados (`getProposal`, luego `latestApproval`, `gate.ts:161-165`) sin transacción ni bloqueo, y devuelve solo `{ allowed: true, approvalId }`, no el hash verificado. Si una edición ocurre entre la verificación y el uso, o después de que `check()` retorna, el llamador puede ejecutar contenido viejo con un `approvalId` que ya no autoriza la versión vigente. La tabla de ejecuciones (`001_init.sql:181-206`) referencia `approval_id` pero **no guarda `content_hash`**, así que el momento de escribir la fila del libro no puede re-verificar que la ejecución corresponde al hash aprobado. Es el hueco de integridad más serio de la cadena: la compuerta decide bien en un instante, pero la salida no está obligada a demostrar que sigue siendo el mismo instante. Se cierra con una transacción con `SELECT ... FOR UPDATE` (o verificación al insertar la ejecución) y con `content_hash` en `wires_executions` + trigger/constraint que lo compare con la propuesta vigente.

**H-08 (bajo) · `check()` puede lanzar en vez de devolver veredicto.**
`ApprovalGate.contentHash` hace `ProposalContentSchema.parse(...)`. Si una fila de Postgres tiene `fila_libro_json` con una clave extra o un tipo inválido, `check()` lanza una excepción en lugar de devolver `{ allowed: false, code }`. Conviene capturarla y devolver un código explícito (`INVALID_CONTENT`), para que la consola muestre el motivo y no un 500.

**H-09 (bajo) · `latestApproval` no garantiza orden temporal.**
`store.ts:38-41` devuelve el último insertado en memoria; el índice SQL sugiere `decidido_en DESC` (`001_approval_gate.sql:16-17`), pero el puerto no lo exige. Con relojes corridos o inserciones fuera de orden, la "última" aprobación puede ser la equivocada. Ordenar explícitamente por `(decidido_en, id)` en ambas implementaciones.

**H-10 (bajo) · Asignación de `version` a cargo del llamador y edición no transaccional.**
`createProposal` usa `version ?? 1` (`gate.ts:45`); dos propuestas para el mismo documento con versión 1 chocan en Postgres pero no en memoria. `editProposal` invalida aprobaciones antes de guardar la versión nueva (`gate.ts:90`): si el guardado falla, la persona queda sin aprobación válida (denegación de servicio) sin que exista la versión nueva. Debería ser una transacción única.

### Frontera de confianza de la base

**H-11 (medio) · Las aprobaciones son mutables y el hash aprobado vive en la misma tabla que se puede editar.**
`wires_approvals` (`001_init.sql:153-173`) tiene `content_hash` y `valida` como columnas actualizables. El índice único parcial evita dos aprobaciones válidas simultáneas, pero no evita que alguien con `UPDATE` ponga `valida = true` y `content_hash = <hash vigente>`. La compuerta recalcula y compara, pero confía en la fila de aprobación: una escritura directa en la DB forja la aprobación. Mitigación: tabla append-only (sin `UPDATE`/`DELETE` para el rol de aplicación), invalidación por evento/trigger, RLS por tenant, y opcionalmente firma de la aprobación con la identidad del actor. Las notas de la migración solo mencionan privilegios para la auditoría (`001_init.sql:295-308`).

**H-12 (medio) · Dos migraciones divergentes crean la misma tabla.**
`packages/approval-gate/migrations/001_approval_gate.sql` crea `wires_approvals` **sin** FK a `wires_proposals` y con `decidido_en` sin `DEFAULT now()`; `packages/wires-core/migrations/001_init.sql:153-163` la crea **con** FK `ON DELETE RESTRICT` y con default. Como ambas usan `CREATE TABLE IF NOT EXISTS`, la primera que corra define el shape y la segunda no lo corrige en silencio (el header de `001_init.sql:4-6` advierte exactamente de esto). Si gana la de `approval-gate`, la aprobación puede apuntar a una propuesta inexistente. Debe haber una sola fuente de migraciones.

### Pruebas de "una coma cambiada"

**H-13 (medio) · No existen pruebas de mutación mínima del contenido.**
La cobertura actual es:

- `hash.test.ts:38-43`: cambia `total: 1000 → 1001` (número, no string) y verifica que el hash cambia.
- `gate.test.ts:114-129`: cambia `cuentaContable` en el store y verifica `HASH_MISMATCH`.
- `gate.test.ts:45-62`: editar invalida la aprobación anterior (caso feliz).

No hay ninguna prueba de:

- una coma o un espacio en `mensajeReceptorXml` (`<Total>1300</Total>` vs `<Total>1,300</Total>` o `<Total>1300 </Total>`);
- mutar `filaLibro.total` en 0.01 o `filaLibro.clave`;
- mutar `motivo`, `version` o `documentId` y ver que el hash cambia;
- que `decide()` rechace una propuesta cuyo `contentHash` no corresponde al contenido;
- que `check()` detecte una fila con hash recalculado coincidente con la aprobación pero contenido distinto (el ataque "actualizo los dos campos");
- vectores dorados de canonicalización (string canónico exacto + hash) compartidos con Power Automate/SQL;
- ida y vuelta `jsonb` de `filaLibro` (guardar en Postgres, releer, rehashear);
- concurrencia (editar entre `check()` y decidir/ejecutar).

Mi reproducción inline de la canonicalización muestra que una coma en el XML sí cambia el hash (hash base `e993d4ff…f69aae` vs `cae439e3…16e245`), pero eso debe estar en vitest con el módulo real, no en un informe.

### Consistencia del contrato de salida

**H-14 (bajo) · La fila documentada para Power Automate no valida contra `FilaLibroSchema`.**
`rpa/power-automate/RegistrarCompra/README.md:48-65` muestra `fila` con `cabys` e `iva`; `FilaLibroSchema` es `.strict()`, exige `tipoDocumento` e `impuesto` y no admite `cabys` ni `iva`. O el README está desactualizado o el flujo va a recibir una fila distinta de la que se hasheó. Además, el README (`:13`) dice que el flujo verifica `propuestaId` y `contentHash` "del archivo contra lo que recibió", pero el único argumento es `PropuestaId`: o falta documentar de dónde sale el hash esperado, o la verificación es más débil de lo que dice. Cualquier reimplementación del hash en Power Automate debe compartir vectores dorados con TypeScript (H-02, H-03).

## Riesgos

Ordenados por impacto × probabilidad:

1. **Alto · Reutilización de una aprobación obsoleta por carrera** (H-07): una edición entre `check()` y la escritura en el libro o el envío a Hacienda permite ejecutar contenido no aprobado. Es el único riesgo que rompe la garantía central, no es fail-safe y no está cubierto por el índice único.
2. **Alto/Medio · Aprobación forjada o mal atada** (H-06, H-11): si `decide()` no recalcula, la aprobación puede quedar atada a un hash que no corresponde a lo mostrado; si el rol de aplicación puede `UPDATE` aprobaciones, la compuerta se salta sin tocar la lógica.
3. **Medio · Divergencia de hash entre implementaciones** (H-02, H-03, H-14): un cambio de Node/ICU, de representación numérica o una reimplementación en Power Automate produce `HASH_MISMATCH` sobre contenido legítimo (disponibilidad) o, peor, dos contenidos distintos con el mismo hash canónico por ambigüedades de `JSON.stringify` (integridad).
4. **Medio · Silencios mutables en memoria** (H-04): en pruebas y en cualquier store que devuelva referencias, el contenido hasheado puede cambiar sin pasar por `editProposal` ni invalidar la aprobación.
5. **Bajo · Oráculo de tiempo** (H-05): no da un bypass directo, pero es gratuito de cerrar.
6. **Bajo · Errores operativos** (H-08, H-09, H-10): veredictos que explotan, aprobaciones equivocadas o bloqueos por fallas parciales.

Nota: ninguno de los hallazgos permite hoy un bypass demostrado de la compuerta en el código revisado; `check()` es fail-safe salvo la carrera H-07. La mayoría son riesgos de corrección/operación que se vuelven de seguridad cuando la salida real (Hacienda, libro de compras) se conecte.

## Propuestas

Priorizadas; son cambios de diseño, no los implementé (tarea de solo lectura).

**P0 · Cerrar la cadena aprobación → ejecución (H-07, H-06, H-11).**

1. `check()` debe devolver además `contentHash` y `proposalId`, y la capa de ejecución debe exigir ese hash al insertar `wires_executions` (`content_hash` en la tabla, con FK/trigger a `wires_proposals` vigente).
2. Ejecutar `check()` + inserción de la ejecución en una sola transacción con `SELECT ... FOR UPDATE` sobre la propuesta y la aprobación.
3. Hacer las versiones de propuesta inmutables (`REVOKE UPDATE` o trigger que rechace cambios de contenido/hash) y `decide()` recalcular el hash del contenido, lanzando si no coincide con el almacenado.
4. Aprobaciones append-only: rol de aplicación sin `UPDATE`/`DELETE`, invalidación por evento/trigger auditado, RLS por tenant.

**P1 · Canonicalización y pruebas (H-02, H-03, H-13, H-14).**

5. Adoptar RFC 8785 (JCS) o documentar una forma canónica propia: orden por code units (no `localeCompare`), rechazo de `undefined`/no finitos, normalización Unicode explícita si aplica, montos como enteros en unidad menor o strings decimales canónicos.
6. Publicar vectores dorados (JSON de entrada → string canónico → hash) versionados y usarlos desde vitest, desde SQL y desde Power Automate.
7. Matriz de pruebas de una mutación mínima por campo hasheado: coma/espacio en XML, `filaLibro.total ± 0.01`, `clave`, `motivo`, `version`, `documentId`; más pruebas de `decide()` con hash inconsistente, ida y vuelta por `jsonb` y concurrencia edición/check.
8. Unificar el contrato de `fila` entre `FilaLibroSchema` y el README de `RegistrarCompra`, y aclarar cómo verifica el hash el flujo.

**P2 · Robustez (H-04, H-05, H-08, H-09, H-10, H-12).**

9. `InMemoryApprovalStore`: clonar en lectura/escritura (`structuredClone`), congelar lo devuelto (`Object.freeze` profundo) y no permitir `saveProposal` sobre un id existente con contenido distinto.
10. Comparación con `crypto.timingSafeEqual` sobre buffers de longitud fija, para ambas comparaciones.
11. `check()` captura errores de schema y devuelve un código (`INVALID_CONTENT`); `latestApproval` ordena explícitamente por `(decidido_en, id)`.
12. `editProposal` en una transacción; `createProposal` deriva la versión del store (o exige unicidad).
13. Borrar la migración duplicada de `approval-gate` y dejar una sola fuente (`wires-core/migrations`), o convertirla en `ALTER TABLE` aditivo.

## Qué no verifiqué

- **No corrí las pruebas ni el typecheck**: no hay `node_modules` en el repo y la tarea prohíbe instalar dependencias. No puedo confirmar que `pnpm test` pase en este estado del árbol.
- **No ejecuté el módulo TypeScript real** de `hash.ts`/`gate.ts` (requiere `tsx` o compilación con dependencias). La demostración de canonicalización y hashes es una réplica inline en JavaScript de la misma lógica; los valores de hash citados no salen del módulo compilado.
- **No probé el round-trip por Postgres/jsonb** (`fila_libro_json`, `numeric`) ni la representación de números al releer; no hay Postgres levantado y no lo levanté.
- **No verifiqué el comportamiento de clonado de Zod en runtime** (asumí que `.parse` devuelve objetos nuevos para objetos/arrays, según la semántica conocida de Zod 4); sin dependencias instaladas no lo pude ejecutar.
- **No revisé la implementación real del store Postgres, del outbox de Hacienda, del puente PAD ni de la auditoría**: no existen todavía en el repo (`wires-core` solo tiene migraciones; no hay `apps/`). Por eso la atadura ejecución↔hash es un análisis de diseño contra la migración, no de código ejecutable.
- **No revisé el flujo `RegistrarCompra` de Power Automate**: es documentación, no hay export ni binarios en `rpa/power-automate/RegistrarCompra/`.
- **No hay historial de git** (rama `main` sin commits), así que no pude comparar la intención de diseño con versiones anteriores ni atribuir cambios.
