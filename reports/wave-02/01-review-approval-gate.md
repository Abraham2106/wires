# 01 · Revisión de `@wires/approval-gate`

- **Fecha:** 2026-12-13
- **Alcance:** `packages/approval-gate/src/gate.ts`, `packages/approval-gate/src/store.ts`, `packages/approval-gate/tests/gate.test.ts`.
- **Contratos de referencia:** `packages/core/src/schemas/proposal.ts`, `packages/core/src/schemas/approval.ts`, `packages/core/src/schemas/primitives.ts`, `packages/core/src/hash.ts`, `packages/approval-gate/migrations/001_approval_gate.sql`, `packages/wires-core/migrations/001_init.sql`.
- **Modo:** solo lectura. No se modificó código del repo.
- **Método:** lectura estática + `vitest run packages/approval-gate/tests/gate.test.ts` (9/9 pasan) + una sonda efímera ejecutada con `tsx` fuera del repo para confirmar carreras y mutabilidad.

## Resumen

| Severidad | Cantidad | IDs |
|---|---:|---|
| Crítico | 1 | C1 |
| Alto | 6 | A1–A6 |
| Medio | 9 | M1–M9 |
| Bajo | 6 | B1–B6 |

El núcleo del diseño está bien: `check()` recalcula el hash desde la propuesta almacenada y exige que coincidan el hash de la aprobación y el de la propuesta (`gate.ts:194-209`), y `decide()` verifica integridad antes de aprobar (`gate.ts:137`, `gate.ts:222-235`). Los problemas están en los bordes: identidad y versionado, atomicidad del puerto, referencias mutables del store en memoria y campos que no entran al hash.

> Los casos de prueba describen el comportamiento esperado. Los que usan códigos o campos que hoy no existen (`NOT_FOUND`, `INVALID_CONTENT`, `estado`, `ERR_GATE_ACTOR_TOO_LONG`) asumen el cambio de contrato propuesto en el hallazgo.


### Resultados de la sonda (confirmación empírica)

| Escenario | Resultado observado |
|---|---|
| Mutar el `Approval` rechazado devuelto por `decide` (`decision="approved"`, `valida=true`) | `check()` devuelve `{ allowed: true, approvalId }` |
| Dos `createProposal` concurrentes sobre documento nuevo | ambas versiones son `1`; `latestProposalForDocument` devuelve la primera insertada |
| `decide` concurrente con `editProposal` | queda `1` aprobación `valida=true` sobre la propuesta superada |
| Dos `decide` concurrentes | quedan `2` aprobaciones `valida=true` para la misma propuesta |
| `editProposal` sobre una versión superada | crea otra versión `2` que no es la vigente |
| `editProposal` con patch inválido | lanza `ZodError` y deja la aprobación vigente en `INVALIDATED` |
| `check()` con contenido almacenado inválido y aprobación existente | lanza `ZodError` en vez de devolver veredicto |
| `decide` con `actor` de 300 caracteres | lanza `ZodError`, no un código `ERR_GATE_*` |
| `decide` sobre propuesta superada con actor vacío | devuelve `ERR_GATE_SUPERSEDED_PROPOSAL` (no `ERR_GATE_ACTOR_REQUIRED`) |
| `createProposal({ version: 99 })` en documento nuevo | acepta `99` |
| Cambiar `explicacionAgente` después de aprobar | `check()` sigue devolviendo `allowed: true` |
| `actor: "\u200B"` | se acepta como actor válido |
| Rechazar y luego aprobar la misma propuesta | `check()` devuelve `allowed: true` |
| `createProposal` de v2 con aprobación válida de v1 | la aprobación de v1 sigue `valida=true` (aunque `check(v1)` da `INVALIDATED`) |

---

## Crítico

### C1 · `InMemoryApprovalStore` comparte referencias mutables: un rechazo se convierte en aprobación válida

- **Evidencia:** `packages/approval-gate/src/store.ts:22-24` guarda la referencia del `Proposal`; `store.ts:41-45` hace `push` del mismo objeto `Approval`; `store.ts:47-49` copia solo el array, no los elementos; `store.ts:51-54` y `store.ts:56-66` leen y mutan esos mismos objetos. `packages/approval-gate/src/gate.ts:149-159` devuelve el objeto que acaba de guardar y `gate.ts:180-210` decide con lo que el store entregue.
- **Confirmado:** tras `decide({ decision: "rejected" })`, mutar el objeto devuelto a `decision = "approved"` y `valida = true` hace que `check()` responda `{ allowed: true, approvalId }`. No hace falta llamar de nuevo a la compuerta.
- **Impacto:** cualquiera que reciba el `Approval` (consola, API, test) puede alterar el veredicto sin pasar por `decide()`. El mismo problema existe con `Proposal`: `getProposal()` devuelve la referencia viva y mutar `cuentaContable` se refleja en el store sin `saveProposal()` (confirmado). En Postgres no aplicaría si el mapeo copia filas, pero hoy el único store implementado es el de memoria (usado también por `packages/wires-core/src/offline-runtime.ts:99`).
- **Caso de prueba:**
  ```ts
  it("no permite mutar una aprobación rechazada para volverla válida", async () => {
    const { store, gate, proposal } = await setup();
    const rejected = await gate.decide({
      proposalId: proposal.id,
      decision: "rejected",
      actor: "ana",
      justificacion: "Totales no cuadran",
    });
    rejected.decision = "approved";
    rejected.valida = true;
    const verdict = await gate.check(proposal.id);
    expect(verdict.allowed).toBe(false);
    expect((await store.latestApproval(proposal.id))?.decision).toBe("rejected");
  });
  ```
- **Arreglo sugerido:** clonar en las fronteras del store (`structuredClone` o copia explícita de `Proposal`/`Approval` y de `filaLibro`) y devolver copias; idealmente objetos congelados (`Object.freeze`) en memoria.

---

## Alto

### A1 · `editProposal` no verifica que la propuesta sea la vigente: crea versiones duplicadas o retrocede la versión

- **Evidencia:** `packages/approval-gate/src/gate.ts:94-97` lee la propuesta, invalida sus aprobaciones y calcula `current.version + 1` sin consultar `latestProposalForDocument`; `gate.ts:125` guarda la nueva versión con `id` nuevo. `packages/approval-gate/src/store.ts:30-39` desempata versiones iguales por orden de inserción (estrictamente `>`).
- **Confirmado:** con v1 y v2 existentes, `editProposal(v1.id, …)` devuelve versión `2`, pero `latestProposalForDocument` nunca la devuelve porque ya había otra v2 insertada antes. En Postgres `wires_proposals` tiene `UNIQUE (document_id, version)` (`packages/wires-core/migrations/001_init.sql:136`), así que el mismo flujo explotaría con un `23505` crudo en vez de un error de la compuerta; en memoria se duplica en silencio.
- **Impacto:** la consola que sostiene el id viejo puede crear una propuesta que nunca será aprobable; se rompe la invariante "versión única y creciente por documento" que documenta `gate.ts:45`.
- **Caso de prueba:**
  ```ts
  it("no permite editar una versión ya reemplazada", async () => {
    const { store, gate, proposal: v1 } = await setup();
    const v2 = await gate.createProposal(baseInput());
    await expect(
      gate.editProposal(v1.id, { cuentaContable: "6-1-02" }),
    ).rejects.toThrow("ERR_GATE_SUPERSEDED_PROPOSAL");
    expect((await store.latestProposalForDocument(v1.documentId))?.id).toBe(v2.id);
  });
  ```
- **Arreglo sugerido:** llamar `assertLatest(current)` al inicio de `editProposal` (y de cualquier operación que escriba sobre una propuesta).

### A2 · `editProposal` y `decide` invalidan antes de validar/persistir: un fallo deja la propuesta vigente sin aprobación

- **Evidencia:** `packages/approval-gate/src/gate.ts:94-95` invalida, y recién después valida el patch en `gate.ts:98-109` y guarda en `gate.ts:125`. `gate.ts:147-159` hace lo mismo en `decide`: invalida y luego guarda la aprobación. No hay transacción en el puerto (`store.ts:7-16`).
- **Confirmado:** aprobar v1, luego `editProposal(v1.id, { motivo: "x" })` lanza `ZodError` (no cumple `min(3)`), y `check(v1.id)` pasa a devolver `INVALIDATED` aunque no se creó ninguna versión nueva. Si `saveProposal`/`saveApproval` fallara (Postgres caído, violación de constraint), se pierde igualmente la aprobación anterior.
- **Impacto:** un error de entrada o de infraestructura deja la propuesta vigente sin aprobación (denegación de servicio silenciosa) y el historial muestra una invalidación que nunca correspondió a una edición real.
- **Caso de prueba:**
  ```ts
  it("un patch inválido no invalida la aprobación vigente", async () => {
    const { gate, proposal } = await setup();
    await gate.decide({
      proposalId: proposal.id,
      decision: "approved",
      actor: "ana",
      justificacion: "Revisado",
    });
    await expect(gate.editProposal(proposal.id, { motivo: "x" })).rejects.toThrow();
    expect(await gate.check(proposal.id)).toMatchObject({ allowed: true });
  });
  ```
- **Arreglo sugerido:** validar y persistir la nueva versión antes de invalidar, o exponer una operación atómica en el puerto (`editProposalAtomically`, `decideAtomically`) que el store Postgres implemente en una transacción.

### A3 · Carreras `decide` vs `editProposal` y `decide` vs `decide`: quedan aprobaciones válidas sobre propuestas superadas o duplicadas

- **Evidencia:** `packages/approval-gate/src/gate.ts:135-159`: `requireProposal` → `assertLatest` → `assertIntegrity` → `invalidateApprovals` → `saveApproval`, cada paso con `await` y sin compare-and-swap. El puerto no ofrece transacción ni escritura condicional (`store.ts:7-16`); el índice único parcial `wires_approvals_one_valid_idx` (`packages/approval-gate/migrations/001_approval_gate.sql:20-22`) solo protege si la invalidación y la inserción ocurren en la misma transacción, cosa que la compuerta no puede garantizar hoy.
- **Confirmado:** con un store que retiene `saveApproval`, lanzar `decide` (aprobación), ejecutar `editProposal` (crea v2), liberar `saveApproval`: queda `1` aprobación `valida=true` sobre v1, que ya está superada. Con dos `decide` concurrentes quedan `2` aprobaciones `valida=true` para el mismo `proposalId` (el índice SQL las rechazaría, el store en memoria no).
- **Impacto:** cualquier consumidor que lea `valida` directamente (el comentario de `001_approval_gate.sql:1-3` sugiere que la fila autoriza) puede ejecutar una versión superada o una decisión que la compuerta consideraría rechazada. Además el estado del store difiere entre memoria y Postgres.
- **Caso de prueba:**
  ```ts
  it("no deja una aprobación válida sobre una propuesta superada por una edición concurrente", async () => {
    // store de prueba que demora saveApproval hasta después de la edición
    const store = new DelayedSaveApprovalStore();
    const gate = new ApprovalGate(store, () => FIXED_NOW);
    const p = await gate.createProposal(baseInput());
    const deciding = gate.decide({
      proposalId: p.id,
      decision: "approved",
      actor: "ana",
      justificacion: "Revisado",
    });
    await tick();
    const edited = await gate.editProposal(p.id, { cuentaContable: "6-1-02" });
    store.release();
    await deciding;
    const approvals = await store.listApprovals(p.id);
    expect(approvals.filter((a) => a.valida)).toHaveLength(0);
    expect((await store.latestProposalForDocument(p.documentId))?.id).toBe(edited.id);
  });
  ```
- **Arreglo sugerido:** decidir en una sola operación del store que revalide `latest` y el hash dentro de la transacción; `INSERT` condicionado a que la propuesta siga siendo la vigente y el hash coincida, con el índice único como red de seguridad.

### A4 · `createProposal` y `editProposal` hacen read-then-write sin unicidad efectiva en el puerto: versiones duplicadas

- **Evidencia:** `packages/approval-gate/src/gate.ts:46-50` lee `latestProposalForDocument` y calcula la versión; `gate.ts:74` guarda. `editProposal` hace lo mismo en `gate.ts:94-97` y `gate.ts:125`. El store en memoria no impone unicidad (`store.ts:22-24`, `store.ts:30-39`); el SQL sí `UNIQUE (document_id, version)` (`packages/wires-core/migrations/001_init.sql:136`) pero la compuerta no traduce el `23505` ni reintenta.
- **Confirmado:** dos `createProposal` concurrentes sobre un documento nuevo producen dos propuestas con `version: 1` e ids distintos; `latestProposalForDocument` devuelve la primera y la segunda queda huérfana (no aprobable). Dos `editProposal` concurrentes desde v1 producen dos v2.
- **Impacto:** propuestas inalcanzables, aprobaciones imposibles de aplicar y comportamiento distinto entre memoria y Postgres (donde una de las dos escrituras falla con un error crudo).
- **Caso de prueba:**
  ```ts
  it("no crea dos versiones iguales para el mismo documento en concurrencia", async () => {
    const { gate } = await setup();
    const [a, b] = await Promise.all([
      gate.createProposal(baseInput()),
      gate.createProposal(baseInput()),
    ]);
    expect(new Set([a.version, b.version]).size).toBe(2);
  });
  ```
- **Arreglo sugerido:** reintento acotado ante conflicto de unicidad, `saveProposal` con versión esperada (optimistic locking) o una secuencia por documento en el store.

### A5 · El hash de contenido no cubre `explicacionAgente` ni `modeloUsado`: el texto que sustenta la decisión humana se puede cambiar después de aprobar

- **Evidencia:** `ProposalContentSchema` solo incluye `documentId`, `version`, `action`, `cuentaContable`, `motivo`, `mensajeReceptorXml` y `filaLibro` (`packages/core/src/schemas/proposal.ts:44-55`); `ApprovalGate.contentHash` hashea exactamente eso (`gate.ts:30-32`), y `check()`/`assertIntegrity()` reconstruyen lo mismo (`gate.ts:194-202`, `gate.ts:222-231`). `explicacionAgente` se muestra al humano pero queda fuera del hash.
- **Confirmado:** aprobar una propuesta, luego `store.saveProposal({ ...proposal, explicacionAgente: "texto completamente distinto" })`; `check()` sigue devolviendo `allowed: true`.
- **Impacto:** el humano aprueba leyendo una explicación que puede ser reemplazada después sin invalidar la aprobación. La aprobación queda atada al contenido fiscal, pero no a la justificación que el humano vio. Es el mismo problema que `mensajeReceptorXml` ya evita por estar hasheado.
- **Caso de prueba:**
  ```ts
  it("un cambio de explicación posterior a la aprobación invalida el veredicto", async () => {
    const { store, gate, proposal } = await setup();
    await gate.decide({
      proposalId: proposal.id,
      decision: "approved",
      actor: "ana",
      justificacion: "Revisado",
    });
    await store.saveProposal({ ...proposal, explicacionAgente: "Otra explicación" });
    expect(await gate.check(proposal.id)).toMatchObject({ allowed: false });
  });
  ```
- **Arreglo sugerido:** incluir `explicacionAgente` y `modeloUsado` en el preimage, o guardar una "instantánea aprobada" inmutable y mostrar siempre esa.

### A6 · Crear una versión nueva no invalida la aprobación válida de la versión anterior

- **Evidencia:** `createProposal` (`gate.ts:34-76`) no llama a `invalidateApprovals`; solo lo hace `editProposal` (`gate.ts:95`) y `decide` (`gate.ts:147`). El índice único es por `proposal_id` (`packages/approval-gate/migrations/001_approval_gate.sql:19-22`, `packages/wires-core/migrations/001_init.sql:171-173`), no por documento.
- **Confirmado:** aprobar v1, `createProposal` de v2; `listApprovals(v1.id)` sigue mostrando `1` aprobación `valida=true` aunque `check(v1.id)` devuelva `INVALIDATED`.
- **Impacto:** la protección depende exclusivamente de que todo consumidor use `check()`. La fila `valida=true` sigue existiendo y el índice parcial permite que v1 y v2 tengan aprobaciones válidas simultáneas.
- **Caso de prueba:**
  ```ts
  it("crear una versión nueva invalida la aprobación válida de la anterior", async () => {
    const { store, gate, proposal: v1 } = await setup();
    await gate.decide({
      proposalId: v1.id,
      decision: "approved",
      actor: "ana",
      justificacion: "Revisado",
    });
    await gate.createProposal(baseInput());
    expect((await store.listApprovals(v1.id)).filter((a) => a.valida)).toHaveLength(0);
  });
  ```
- **Arreglo sugerido:** invalidar por documento al crear una versión, o hacer que `check` sea el único lector de `valida` y marcar las filas como `superseded` en la misma transacción que crea la versión.

---

## Medio

### M1 · `check()` lanza `ZodError` si el contenido almacenado no pasa el schema, en vez de devolver un veredicto

- **Evidencia:** `gate.ts:194-202` llama a `ApprovalGate.contentHash`, que hace `ProposalContentSchema.parse` (`gate.ts:30-32`). El store no valida al leer (`store.ts:26-28`). `GateVerdictSchema` no tiene un código para contenido inválido (`packages/core/src/schemas/approval.ts:27-41`).
- **Confirmado:** con una aprobación existente, guardar `{ ...proposal, motivo: "x" }` y llamar `check()`: lanza `ZodError` (si no hay aprobación, en cambio, devuelve `NO_APPROVAL` antes de hashear).
- **Impacto:** la API/consola recibe una excepción en vez de `{ allowed: false, code, detail }`; si algún caller captura y continúa, el comportamiento deja de ser explícito.
- **Caso de prueba:**
  ```ts
  it("devuelve INVALID_CONTENT en vez de lanzar si el contenido no pasa el schema", async () => {
    const { store, gate, proposal } = await setup();
    await gate.decide({
      proposalId: proposal.id,
      decision: "approved",
      actor: "ana",
      justificacion: "Revisado",
    });
    await store.saveProposal({ ...proposal, motivo: "x" });
    await expect(gate.check(proposal.id)).resolves.toMatchObject({
      allowed: false,
      code: "INVALID_CONTENT",
    });
  });
  ```

### M2 · `decide` valida actor/justificación después de vigencia e integridad: el error reportado es el equivocado

- **Evidencia:** `gate.ts:135-137` hace `requireProposal`, `assertLatest` y `assertIntegrity`; recién `gate.ts:138-145` recorta y valida actor/justificación.
- **Confirmado:** propuesta superada + `actor: "  "` devuelve `ERR_GATE_SUPERSEDED_PROPOSAL`, no `ERR_GATE_ACTOR_REQUIRED`.
- **Impacto:** mensajes engañosos para la consola y para quien depura; además se hace trabajo de store (dos lecturas) antes de una validación barata.
- **Caso de prueba:**
  ```ts
  it("valida actor y justificación antes de vigencia", async () => {
    const { gate, proposal: v1 } = await setup();
    await gate.createProposal(baseInput());
    await expect(
      gate.decide({ proposalId: v1.id, decision: "approved", actor: "  ", justificacion: "motivo" }),
    ).rejects.toThrow("ERR_GATE_ACTOR_REQUIRED");
  });
  ```

### M3 · Los límites de `ApprovalSchema` salen como `ZodError`, no como códigos `ERR_GATE_*`

- **Evidencia:** `gate.ts:149-158` parsea con `ApprovalSchema`; `packages/core/src/schemas/approval.ts:18-19` limita `actor` a 256 y `justificacion` a 2000. No hay traducción del error.
- **Confirmado:** `actor` de 300 caracteres lanza `ZodError`.
- **Impacto:** taxonomía de errores inconsistente: unos casos usan `ERR_GATE_*` y otros exponen el error crudo de Zod, que puede filtrar detalles internos y es difícil de mapear a HTTP.
- **Caso de prueba:**
  ```ts
  it("traduce los límites de ApprovalSchema a códigos del gate", async () => {
    const { gate, proposal } = await setup();
    await expect(
      gate.decide({
        proposalId: proposal.id,
        decision: "approved",
        actor: "a".repeat(300),
        justificacion: "motivo",
      }),
    ).rejects.toThrow("ERR_GATE_ACTOR_TOO_LONG");
  });
  ```

### M4 · `latestApproval` difiere entre memoria y SQL: orden de inserción vs `decidido_en DESC`, sin desempate estable

- **Evidencia:** `store.ts:51-54` devuelve el último insertado; el índice SQL ordena por `decidido_en DESC` (`packages/approval-gate/migrations/001_approval_gate.sql:16-17`; `packages/wires-core/migrations/001_init.sql:165-166`). El reloj es inyectable (`gate.ts:26-28`) y los tests lo fijan (`gate.test.ts:5`).
- **Impacto:** con relojes que retroceden, timestamps iguales o inserciones fuera de orden, "la última" aprobación puede ser otra en memoria que en Postgres. En `check` puede producir un rechazo falso o leer una aprobación distinta de la decisión más reciente.
- **Caso de prueba:**
  ```ts
  it("latestApproval ordena por decididoEn con desempate estable", async () => {
    const store = new InMemoryApprovalStore();
    await store.saveApproval(approval({ id: A1, decididoEn: "2026-12-14T15:00:02Z" }));
    await store.saveApproval(approval({ id: A2, decididoEn: "2026-12-14T15:00:01Z" }));
    expect((await store.latestApproval(proposalId))?.id).toBe(A1);
  });
  ```

### M5 · Modelo de estados pobre: `valida` mezcla "afirmativa" y "vigente"; un rechazo es indistinguible de una aprobación anulada y se puede revertir

- **Evidencia:** `ApprovalSchema` solo tiene `decision` y `valida` booleanos (`packages/core/src/schemas/approval.ts:12-23`); `decide` guarda `valida = decision === "approved"` (`gate.ts:157`), pero `invalidateApprovals` solo pone `valida=false` (`store.ts:56-66`), igual que un rechazo. `check` prioriza `decision === "rejected"` sobre `valida` (`gate.ts:184-193`). No hay estado terminal: `decide` se puede llamar de nuevo sobre la misma propuesta (`gate.ts:147-159`).
- **Confirmado:** rechazar y luego aprobar la misma propuesta deja `check()` en `allowed: true` sin marca explícita de anulación del rechazo.
- **Impacto:** la auditoría no puede distinguir "rechazada" de "aprobada pero anulada por edición", y una política de "el rechazo es terminal" no es expresable. El schema además admite `decision: "rejected"` con `valida: true` (no hay `refine`).
- **Caso de prueba:**
  ```ts
  it("un rechazo no se convierte en aprobación sin registrar la anulación", async () => {
    const { store, gate, proposal } = await setup();
    await gate.decide({ proposalId: proposal.id, decision: "rejected", actor: "ana", justificacion: "No cuadra" });
    await gate.decide({ proposalId: proposal.id, decision: "approved", actor: "ana", justificacion: "Revisado de nuevo" });
    const history = await store.listApprovals(proposal.id);
    expect(history.map((a) => a.estado)).toEqual(["rechazada", "anulada", "aprobada"]);
  });
  ```
- **Arreglo sugerido:** reemplazar `valida` por un estado (`pendiente | aprobada | rechazada | anulada | superada`) y una política explícita de re-decisión.

### M6 · `check()` de una propuesta inexistente devuelve `NO_APPROVAL`: el veredicto no distingue "no existe" de "sin aprobación"

- **Evidencia:** `gate.ts:167-171` devuelve `{ allowed: false, code: "NO_APPROVAL", detail: "propuesta inexistente" }`; el enum no tiene `NOT_FOUND` (`packages/core/src/schemas/approval.ts:27-41`).
- **Impacto:** un id mal pasado o una propuesta borrada se trata como un caso normal de "falta aprobar"; la consola no puede dar un 404 correcto y los tests no pueden distinguir ambos caminos por código.
- **Caso de prueba:**
  ```ts
  it("distingue propuesta inexistente de falta de aprobación", async () => {
    const { gate } = await setup();
    await expect(gate.check(randomUUID())).resolves.toMatchObject({
      allowed: false,
      code: "NOT_FOUND",
    });
  });
  ```

### M7 · El preimage se reconstruye a mano en cuatro lugares: riesgo de desincronización silenciosa

- **Evidencia:** `gate.ts:51-59` (create), `gate.ts:98-109` (edit), `gate.ts:194-202` (check) y `gate.ts:222-231` (assertIntegrity). `ProposalContentSchema` es la única fuente, pero cada sitio enumera los campos.
- **Impacto:** si `ProposalContentSchema` cambia, un sitio puede quedar desactualizado. Un campo requerido faltante daría error de tipos; uno opcional, en cambio, produciría hashes distintos entre `create` y `check` (denegación total) o entre `decide` y `check` (aprobaciones que nunca aplican).
- **Caso de prueba:**
  ```ts
  it("el hash de check coincide con el de create y edit", async () => {
    const { gate, proposal } = await setup();
    expect(ApprovalGate.contentHash(toContent(proposal))).toBe(proposal.contentHash);
    const edited = await gate.editProposal(proposal.id, { cuentaContable: "6-1-02" });
    expect(ApprovalGate.contentHash(toContent(edited))).toBe(edited.contentHash);
  });
  ```
- **Arreglo sugerido:** un único helper `toProposalContent(proposal)` usado por los cuatro sitios.

### M8 · `sha256CanonicalJson` ordena claves con `localeCompare`: determinismo dependiente del locale/ICU

- **Evidencia:** `packages/core/src/hash.ts:21` usa `Object.keys(value).sort((a, b) => a.localeCompare(b))`.
- **Impacto:** para claves no ASCII, el orden puede variar entre entornos o versiones de ICU, produciendo hashes distintos del mismo objeto. Hoy los preimages usan claves ASCII, así que es latente, pero el hash canónico es un contrato compartido (también auditoría).
- **Caso de prueba:**
  ```ts
  it("el orden canónico es por code point, no por locale", () => {
    expect(canonicalJsonString({ "ä": 1, z: 2 })).toBe('{"z":2,"ä":1}');
  });
  ```
- **Arreglo sugerido:** `a < b ? -1 : a > b ? 1 : 0` (comparación por code unit) o un RFC 8785 (JCS) explícito.

### M9 · `editProposal` crea un `id` nuevo por versión: la identidad de la propuesta cambia y `Approval` no guarda documento/versión

- **Evidencia:** `gate.ts:113` asigna `id: randomUUID()` a la versión editada; `ApprovalSchema` guarda `proposalId` pero no `documentId` ni `version` (`packages/core/src/schemas/approval.ts:12-23`).
- **Impacto:** consola, puente y aprobaciones quedan atados al id viejo; no se puede consultar "aprobaciones válidas de este documento" sin un join. Un consumidor que retiene el id anterior opera sobre una propuesta histórica sin saberlo (el caso ya se menciona en `reports/wave-01/07-test-plan-e2e.md:40`).
- **Caso de prueba:**
  ```ts
  it("la nueva versión es consultable desde el documento", async () => {
    const { store, gate, proposal } = await setup();
    const edited = await gate.editProposal(proposal.id, { cuentaContable: "6-1-02" });
    expect(await store.listApprovals(edited.id)).toHaveLength(0);
    // y no existe una consulta por documento/versión:
    // await store.listApprovalsForDocument(edited.documentId) // pendiente en el puerto
  });
  ```
- **Arreglo sugerido:** conservar el id de cadena o agregar `documentId`/`version` a `Approval` y un método de consulta por documento.

---

## Bajo

### B1 · Mensajes de error inconsistentes y sin tipo estructurado

- **Evidencia:** códigos sueltos (`gate.ts:49` `ERR_GATE_VERSION_NOT_INCREASING`, `gate.ts:141`, `gate.ts:145`, `gate.ts:233`, `gate.ts:241`) frente a `ERR_GATE_PROPOSAL_NOT_FOUND: ${proposalId}` (`gate.ts:216`). No hay clase de error con `code`/contexto.
- **Impacto:** mapear errores a HTTP o a la UI exige parsing de strings; algunos errores pierden el id/versión que los causó.
- **Caso de prueba:**
  ```ts
  it("expone códigos tipados con contexto", async () => {
    const { gate } = await setup();
    await expect(gate.decide({ proposalId: randomUUID(), decision: "approved", actor: "ana", justificacion: "motivo" }))
      .rejects.toMatchObject({ code: "ERR_GATE_PROPOSAL_NOT_FOUND" });
  });
  ```

### B2 · `createProposal` acepta huecos y versiones explícitas arbitrarias

- **Evidencia:** `gate.ts:46-50`: si no hay `latest`, se acepta cualquier `input.version`; si hay `latest`, solo se exige `>` (confirmado con `version: 99` en un documento nuevo).
- **Impacto:** un importador o un caller puede crear versiones 99 sin 2–98; luego `latest.version + 1` produce huecos permanentes y las consultas "versión anterior" no existen.
- **Caso de prueba:**
  ```ts
  it("exige versiones contiguas por documento", async () => {
    const { gate } = await setup();
    await expect(gate.createProposal({ ...baseInput(), version: 99 }))
      .rejects.toThrow("ERR_GATE_VERSION_NOT_INCREASING");
  });
  ```

### B3 · Espacios Unicode de ancho cero pasan la validación de actor

- **Evidencia:** `gate.ts:138-145` recorta con `trim()` y exige longitud > 0; `trim()` no elimina `U+200B`. `ApprovalSchema.actor` solo exige `min(1)` (`packages/core/src/schemas/approval.ts:18`).
- **Confirmado:** `actor: "\u200B"` se acepta y se guarda.
- **Impacto:** un actor "vacío" visualmente pasa la compuerta y rompe la trazabilidad de quién aprobó.
- **Caso de prueba:**
  ```ts
  it("rechaza actores compuestos solo por espacios Unicode", async () => {
    const { gate, proposal } = await setup();
    await expect(gate.decide({ proposalId: proposal.id, decision: "approved", actor: "\u200B", justificacion: "motivo" }))
      .rejects.toThrow("ERR_GATE_ACTOR_REQUIRED");
  });
  ```

### B4 · `check()` no verifica que la aprobación pertenezca a la propuesta consultada

- **Evidencia:** `gate.ts:180-210` usa `latestApproval(proposalId)` y compara hashes, pero no comprueba `approval.proposalId === proposal.id`. Confía por completo en el contrato del store (`store.ts:14`).
- **Impacto:** un store defectuoso (mapeo SQL equivocado, datos cruzados) podría devolver una aprobación de otra propuesta con el mismo hash y `check` la aceptaría. Defensa en profundidad barata.
- **Caso de prueba:**
  ```ts
  it("rechaza una aprobación que no pertenece a la propuesta", async () => {
    const store = new WrongApprovalStore(); // devuelve la aprobación de otra propuesta
    const gate = new ApprovalGate(store, () => FIXED_NOW);
    // …crear propuesta y aprobación ajena con el mismo hash…
    expect(await gate.check(proposal.id)).toMatchObject({ allowed: false });
  });
  ```

### B5 · Pruebas actuales débiles o engañosas

- **Evidencia:** `gate.test.ts:60` acepta dos códigos (`["INVALIDATED", "NO_APPROVAL"]`) cuando el camino es determinista; `gate.test.ts:64-77` se llama "aunque se vuelva a la propuesta original" pero no revierte nada: solo comprueba que el hash viejo era el original; no se prueba `listApprovals` ni el conteo que devuelve `invalidateApprovals` (`store.ts:56-66`); el reloj fijo (`gate.test.ts:5`) oculta problemas de orden temporal.
- **Impacto:** los tests pueden seguir verdes con regresiones de estado o de orden; el nombre del test sugiere una cobertura que no existe.
- **Caso de prueba:**
  ```ts
  it("tras editar, la aprobación anterior queda inválida y el veredicto es INVALIDATED", async () => {
    const { store, gate, proposal } = await setup();
    await gate.decide({ proposalId: proposal.id, decision: "approved", actor: "ana", justificacion: "Revisado" });
    await gate.editProposal(proposal.id, { cuentaContable: "6-1-02" });
    expect((await store.listApprovals(proposal.id)).every((a) => !a.valida)).toBe(true);
    expect(await gate.check(proposal.id)).toMatchObject({ allowed: false, code: "INVALIDATED" });
  });
  ```

### B6 · `latestProposalForDocument` escanea todas las propuestas y el puerto no ofrece búsqueda indexada

- **Evidencia:** `store.ts:30-39` itera todo el `Map` para cada llamada; se invoca en `createProposal` (`gate.ts:46`), `editProposal` (indirectamente vía assert, no hoy), `decide` (`gate.ts:239`) y `check` (`gate.ts:172`).
- **Impacto:** O(n) por operación; en memoria hoy es irrelevante, pero el puerto no obliga a un índice por documento y el store Postgres deberá implementar la consulta correcta (`document_id, version DESC`).
- **Caso de prueba:**
  ```ts
  it("latestProposalForDocument no depende del orden de inserción", async () => {
    const store = new InMemoryApprovalStore();
    await store.saveProposal(proposal({ id: P2, version: 2 }));
    await store.saveProposal(proposal({ id: P1, version: 1 }));
    expect((await store.latestProposalForDocument(DOC))?.id).toBe(P2);
  });
  ```

---

## Pruebas faltantes (prioridad de escritura)

1. **C1**: mutación de `Approval`/`Proposal` devueltos por el store.
2. **A1/A4**: edición de versión superada y creación concurrente de versiones.
3. **A3**: interleaving `decide`/`editProposal` con un store que demora `saveApproval`; dos `decide` concurrentes.
4. **A2**: patch inválido y fallo de persistencia no deben invalidar la aprobación vigente.
5. **A5**: cambio de `explicacionAgente` posterior a la aprobación.
6. **M1/M3**: contenido inválido y límites de longitud deben devolver códigos, no `ZodError`.
7. **M4/M5**: orden de `latestApproval` con relojes no monótonos y política de re-decisión.
8. **M2/M6/B2/B3**: orden de validaciones, `NOT_FOUND`, huecos de versión y actor de ancho cero.

## Lo que está bien

- `check()` no confía en el hash almacenado de la aprobación: recalcula el preimage desde la propuesta y exige que coincidan aprobación, propuesta y recálculo (`gate.ts:194-209`).
- `decide()` verifica integridad antes de crear la aprobación (`gate.ts:137`, `gate.ts:222-235`) y rechaza propuestas superadas (`gate.ts:238-243`).
- La versión entra en el hash (`packages/core/src/schemas/proposal.ts:48`), así que revertir campos no reutiliza una aprobación vieja.
- Los schemas son estrictos y las primitivas (UUID, SHA-256 hex, fecha ISO) acotan el contrato (`packages/core/src/schemas/primitives.ts:6-8`).
- La suite actual pasa: 9/9 tests (`vitest run packages/approval-gate/tests/gate.test.ts`).
