# 13 · Verificación del contrato real de las herramientas MCP de `wires-mcp`

- **Repo:** `wires` (`C:\Users\solan\Documents\Personal\Hacks\wires`).
- **Tarea:** verificación acotada del contrato MCP contra el spec `spec-bot-rpa.md` (secciones «Herramientas de `cuadra-mcp`», «Flujo 2» y «Pruebas»). No se editó código, no se instaló nada y no se tocó git; este informe es el único archivo escrito en el repo.
- **Foco:** superficie de herramientas, `untrustedWrap`, aislamiento por tenant y quién fija la acción de una propuesta.
- **Método:** la suite filtrada de `apps/wires-mcp` más dos sondas de solo lectura ejecutadas con `tsx` sobre archivos temporales fuera del repo (borrados después), y lectura del código involucrado (`tools.ts`, `server.ts`, `main.ts`, `offline-runtime.ts`, `proposal-builder.ts`, `gate.ts`, esquemas de `@wires/core` y la migración `001_init.sql`).
- **Fecha:** 2026-12-14.

## Qué corrí

```text
.\node_modules\.bin\vitest.cmd run apps/wires-mcp
```

Resultado: `apps/wires-mcp/tests/tools.test.ts` (5 tests) en verde, 1 archivo, 5/5, vitest 3.2.7, ~2,9 s. `pnpm` no está en el PATH de esta máquina; se usó el binario local de `node_modules`.

Las dos sondas de solo lectura (en `%TEMP%`, fuera del repo) construyeron `createOfflineRuntime()` + `createToolHandlers(runtime)` y ejercitaron las diez herramientas y varios casos de borde. No son tests del repo: son evidencia de comportamiento del código actual contra el runtime offline (stores en memoria y puertos stub), **no** contra Postgres ni Hacienda reales.

## Qué herramientas expone y cuáles no

Las diez del spec están, con estos nombres exactos y esquemas de entrada declarados (`apps/wires-mcp/src/tools.ts:31-93`):

| # | Herramienta | Argumentos declarados | ¿Envoltorio? | ¿Escribe? |
| --- | --- | --- | --- | --- |
| 1 | `invoice.get` | `documentId` | Sí | No |
| 2 | `invoice.list_pending` | ninguno | Sí | No |
| 3 | `hacienda.consult_status` | `clave` | Sí | No |
| 4 | `hacienda.lookup_taxpayer` | `cedula` | Sí | No |
| 5 | `cabys.lookup` | `codigo` | Sí | No |
| 6 | `deadline.check` | `documentId` | Sí | No |
| 7 | `ledger.suggest_account` | `documentId` | Sí | No |
| 8 | `proposal.create` | `documentId`, `cuentaContable`, `motivo`, `explicacion` | No | Borrador |
| 9 | `approval.status` | `proposalId` | No | No |
| 10 | `exception.explain` | `documentId`, `explicacion` | No | Texto de auditoría |

La matriz de envoltorio se midió llamando a las diez y aplicando `isUntrustedExternalData` sobre el resultado: 7 `wrapped` (`invoice.get`, `invoice.list_pending`, `hacienda.consult_status`, `hacienda.lookup_taxpayer`, `cabys.lookup`, `deadline.check`, `ledger.suggest_account`) y 3 `plain` (`proposal.create`, `approval.status`, `exception.explain`), sin doble envoltorio.

**No expone** ninguna herramienta para aprobar/decidir/editar una propuesta, enviar el Mensaje Receptor a Hacienda, encolar en el outbox fiscal, lanzar Power Automate/PAD, iniciar o reintentar ejecuciones, listar aprobaciones ni leer la auditoría. El servidor declara solo la capacidad `tools` (`apps/wires-mcp/src/server.ts:12-15`), sin `resources`, `prompts` ni `sampling`, y el único transporte implementado es stdio (`main.ts:4`, `server.ts:55-58`); el Streamable HTTP del spec es opcional y no está. El test `no expone herramientas de aprobar, enviar o lanzar` (`tests/tools.test.ts:21-27`) comprueba los 10 nombres y la ausencia de las subcadenas `approve`, `send`, `launch`, `execute`.

## `untrustedWrap`

- `untrustedWrap` es una etiqueta de forma `{ untrustedExternalData: true, data }` (`packages/core/src/untrusted.ts:11-13`): no sanitiza, no trunca, no congela y no limita campos. La clasificación por herramienta es correcta (los datos externos de correo, XML, Hacienda, padrón, CABYS, historial del libro van envueltos; las respuestas internas de la compuerta y de las escrituras acotadas no).
- `invoice.get` devuelve dentro del envoltorio también campos internos (`documentId`, `estado`, `deadlineAt`), y `deadline.check` envuelve el entero calculado `diasHabilesRestantes`: sobre-envoltura que no filtra nada, pero difumina la frontera «externo vs calculado» que el plan de la ola 1 pedía separar.
- `invoice.get` **no** incluye `securityFlags`, aunque `DocumentRecord` las tiene (`ports.ts:97`) y la ingesta las calcula (`ingest.ts:55, 185`). Un XML con inyección de prompt queda marcado en el documento pero el agente no lo ve por MCP. Claves devueltas medidas: `documentId, estado, clave, emisor, receptor, fechaEmision, resumen, lineas, reglas, deadlineAt`.
- No hay lista de campos permitidos por herramienta ni truncado de `detalle`/`lineas`; el envoltorio es toda la defensa.

## Tenant

- Las herramientas que reciben ids de documento comparan explícitamente `document.tenantId !== runtime.tenantId` y lanzan `ERR_TENANT_MISMATCH` (`tools.ts:103-111`): `invoice.get`, `deadline.check`, `ledger.suggest_account`, `proposal.create` y `exception.explain`.
- `invoice.list_pending` delega en `documentStore.listPending(tenantId)` (`offline-runtime.ts:233`), que filtra por tenant (`store/memory.ts:27-35`). Sonda: un documento guardado con otro tenant no aparece en la lista (sin fuga).
- **`approval.status` no chequea tenant:** llama `runtime.gate.check(proposalId)` directo (`tools.ts:234-236`). Ni `ProposalSchema` ni `ApprovalSchema` llevan `tenantId` (`packages/core/src/schemas/proposal.ts:25-40`, `approval.ts:12-23`) y la propia migración anota que `wires_proposals`, `wires_approvals` y `wires_executions` no tienen `tenant_id` propio (`001_init.sql:295-302`). Sonda con un gate compartido y un handler configurado como `tenant-X`: `approval.status` de una propuesta del tenant A devolvió `{ "allowed": true, "approvalId": "…" }`. Hoy el store en memoria por proceso lo tapa; con el store Postgres compartido es una fuga cross-tenant real.
- `tenantId` no es argumento de ninguna herramienta (bien), pero los argumentos extra se ignoran en silencio en vez de rechazarse: `invoice.get` aceptó `tenantId: "tenant-B"` y respondió el documento del tenant A.

## Acción fijada por las reglas

Cumple. El esquema de entrada de `proposal.create` no acepta `action`, `mensajeReceptorXml` ni `filaLibro` (`tools.ts:68-79`); el handler arma el borrador con `buildProposalDraft` a partir de `document.reglas` y pasa `draft.action` a la compuerta (`tools.ts:209-225`, comentario «La acción la fijan las reglas, nunca el agente»). `buildProposalDraft` decide `ACCEPT` si no falló ninguna regla, `PARTIAL` si la única falla es R5 y `REJECT` en el resto (`proposal-builder.ts:107-127`).

Evidencia de sonda: sobre `synthetic-total-mismatch.xml` (estado `EXCEPCION`), `proposal.create` invocado con el argumento extra `action: "ACCEPT"` devolvió `action: "PARTIAL"`. El argumento fue ignorado. Además, `proposal.create` se niega a crear otra propuesta si la última tiene aprobación válida (`ERR_MCP_APPROVAL_ACTIVE`, `tools.ts:204-208`), y `approval.status` solo mapea a `check()`, nunca a `decide()`/`editProposal()`.

Matiz estructural: `createToolHandlers` recibe el `OfflineRuntime` completo, que expone `gate.decide`, `gate.editProposal` y `approvalStore` (`offline-runtime.ts:73-88, 223-238`). Que hoy no haya herramienta peligrosa es nominal; no hay una interfaz mínima inyectada que lo haga imposible por construcción.

## Hallazgos

### H1 · `approval.status` sin aislamiento por tenant

**Prioridad: Alta.** El handler no compara tenant y las tablas de propuestas/aprobaciones no lo llevan. Con un store compartido, un agente de un tenant puede leer si una propuesta ajena está aprobada y obtener su `approvalId`. Recomendación: resolver la propuesta a su documento y comparar `tenantId` antes de responder (o `NOT_FOUND`), y denormalizar `tenant_id` en las tablas de la compuerta.

### H2 · Los `inputSchema` declarados no se aplican

**Prioridad: Alta.** El `Server` de bajo nivel no valida argumentos y `requireString` solo exige string no vacío (`tools.ts:95-101`). Sonda: `hacienda.consult_status({clave:"abc"})` y `cabys.lookup({codigo:"x"})` respondieron normalmente; un `documentId` que no es UUID devolvió `ERR_DOCUMENT_NOT_FOUND`, no `INVALID_INPUT`; `additionalProperties: false` es decorativo (campos extra ignorados). Con un adaptador real, una clave o un CABYS inválidos llegan al upstream. Recomendación: validar con Zod (los esquemas ya existen en `@wires/core`) en el borde de cada handler.

### H3 · `exception.explain` guarda la explicación sin redactar

**Prioridad: Alta.** Escribe `payloadRedactado: { explicacion }` en la auditoría (`tools.ts:238-251`) sin llamar a `redactAuditText`, que existe y ya cubre clave de 50 dígitos, correos y cédulas (`packages/core/src/redact.ts:7-26`). Sonda: el evento almacenado quedó como `{"explicacion":"cedula 310123456 clave 506140…50 dígitos"}` en claro. La cadena de auditoría se conserva intacta (`verifyAudit()` da `ok`), pero el dato sensible queda encadenado, no oculto. Recomendación: redactar antes de `append` y probarlo con clave, cédula y correo.

### H4 · `proposal.create` por MCP no deja evento de auditoría

**Prioridad: Media.** El handler crea la propuesta en la compuerta (`tools.ts:215-225`) pero no agrega ningún evento. Sonda: `auditEvents()` antes/después del handler → delta `0`. El camino `ingestAndPropose()` sí audita (`offline-runtime.ts:206-218`), así que la omisión es específica del camino MCP. El spec pide que cada paso deje un evento; el plan de la ola 1 lo fijaba como `PROPOSAL_CREATED` encadenado.

### H5 · `ERR_TENANT_MISMATCH` revela la existencia de documentos ajenos

**Prioridad: Media.** Sonda: un documento de otro tenant en el store devuelve `ERR_TENANT_MISMATCH`, mientras un id inexistente devuelve `ERR_DOCUMENT_NOT_FOUND`. La diferencia confirma que el id existe. Recomendación: responder `ERR_DOCUMENT_NOT_FOUND` en ambos casos y registrar el mismatch solo del lado servidor.

### H6 · `invoice.get` no expone `securityFlags`

**Prioridad: Media.** El agente recibe reglas y líneas pero no la marca `SUSPECTED_PROMPT_INJECTION` que la ingesta calculó. La defensa contra instrucciones escondidas queda incompleta en el único punto donde el agente lee el documento.

### H7 · `invoice.list_pending`: plazo nulo primero y clave completa

**Prioridad: Media.** `InMemoryDocumentStore.listPending` ordena con `(deadlineAt ?? "").localeCompare(...)` (`store/memory.ts:34`), así que los documentos sin plazo van primero; sonda: `[null, "2026-12-23T06:00:00.000Z"]`. Eso contradice «lista la bandeja ordenada por plazo» y el índice SQL `deadline_at ASC NULLS LAST` (`001_init.sql:89`). Además la lista devuelve la clave de 50 dígitos completa de cada documento; el plan de la ola 1 pedía no exponerla.

### H8 · `proposal.create` no valida el estado del documento

**Prioridad: Media.** `requireDocument` solo verifica existencia y tenant, y el handler solo rechaza si `invoice === null` (`tools.ts:199-203`). Un documento `ARCHIVADO` (receptor ajeno) o `DUPLICADO` con factura parseada admite una propuesta nueva; `ingestAndPropose()` sí los saltea (`offline-runtime.ts:169-176`). Recomendación: rechazar `ARCHIVADO`/`DUPLICADO` en el handler.

### H9 · Separación de poderes solo nominal

**Prioridad: Media.** No hay referencia a `.decide(`/`editProposal` en `apps/wires-mcp/src` (grep) y las dependencias no incluyen `fiscal-outbox` ni el puente de PAD, pero el handler recibe el runtime completo con la compuerta entera y el `approvalStore`. Un test estructural de métodos permitidos por archivo (o una interfaz mínima `{ createProposal, check }`) cerraría el riesgo que el informe 04 de la ola 1 marcó como alto.

### H10 · Sobre de error plano, sin códigos estructurados

**Prioridad: Baja.** Los handlers lanzan `Error("ERR_…")` y el servidor devuelve `err.message` como texto con `isError: true` (`server.ts:39-49`). No hay `code`/`retryable`/`retryAfterMs` ni `structuredContent`; si un adaptador real lanza el cuerpo crudo del upstream, ese texto llega al agente. Los resultados exitosos son JSON serializado en `content[0].text` (`server.ts:36-38`).

### H11 · Sin anotaciones MCP de lectura/escritura

**Prioridad: Baja.** Ninguna herramienta declara `readOnlyHint`/`destructiveHint`; `proposal.create` y `exception.explain` escriben y las otras ocho no, pero el cliente no puede distinguirlas sin una tabla externa.

### H12 · Cobertura de pruebas muy por debajo del contrato verificado

**Prioridad: Media.** Los 5 tests cubren: inventario nominal de nombres, envoltorio de `list_pending` e `invoice.get`, hash/negación de `approval.status` y evento de auditoría de `exception.explain`. No hay tests de aislamiento cross-tenant (el caso H1 no habría fallado), de redacción (H3), de auditoría de `proposal.create` (H4), de validación de entradas (H2), de `securityFlags` (H6), de orden de la bandeja (H7), ni de protocolo `tools/list`/`tools/call`. Los 5 verdes no cubren los hallazgos de arriba.

## Veredicto

**Superficie conforme; contrato de seguridad incompleto.** Las diez herramientas del spec existen con los nombres exactos, no hay herramientas de aprobar/enviar/lanzar, la acción de la propuesta la fijan las reglas (verificado con un intento de forzar `ACCEPT`), y el envoltorio `untrustedWrap` se aplica a las siete herramientas externas sin doble envoltura. Pero el contrato declarado no se cumple en tres puntos bloqueantes para producción: los esquemas de entrada no se validan (H2), `approval.status` no aísla por tenant (H1) y la explicación de excepción se audita sin redactar (H3); a eso se suman la falta de auditoría en `proposal.create` (H4) y una suite de 5 tests que no ejercita ninguna de esas garantías (H12). Los tests filtrados de `apps/wires-mcp` pasan (5/5), pero no demuestran el contrato completo.
