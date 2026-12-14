# 35 · Revisión de ADRs y modelo de amenaza

## Contexto

- Repo revisado: `wires` (working tree local, rama `main`). Tarea de solo lectura: no se editó código ni configuración; el único archivo escrito es este informe.
- Documentos en alcance: `docs/wires/adr/0001` a `0007` y `docs/wires/seguridad.md`.
- Contraste con el código real: `packages/core`, `packages/approval-gate`, `packages/wires-core`, `apps/wires-agent`, `apps/wires-mcp`, `apps/wires-console`, `apps/wires-pad-bridge`, `rpa/uipath/CuadraIngesta`, `rpa/power-automate/RegistrarCompra` y las dos migraciones SQL.
- **Estado del repo:** `git log` no tiene commits y todo el árbol aparece sin trackear. No hay historial para saber si un documento o un archivo de código es más nuevo; esta revisión es una foto del working tree, no una comparación contra un commit.
- No se ejecutó nada (ni tests, ni typechequeo, ni migraciones). Ver la última sección.

## Hallazgos

### 1. ¿Las decisiones están justificadas con alternativas?

Ningún ADR tiene una sección explícita de **alternativas consideradas** ni de trade-offs. Algunos nombran la opción descartada dentro del contexto; otros ni eso:

| ADR | ¿Nombra la alternativa? | Dónde | Observación |
| --- | --- | --- | --- |
| 0001 agente en TypeScript | Sí: UiPath Agent Builder | Contexto | No compara costos, control ni pruebas entre ambas; solo afirma la elección. |
| 0002 compuerta en TypeScript | Sí: llamar a warden por HTTP | Contexto | No registra por qué se descarta (despliegue, latencia, paridad) más allá de "suma otro despliegue" implícito. |
| 0003 datos externos no confiables | No | — | No hay alternativa evaluada (p. ej. confiar en el system prompt o sanitizar en el parser). |
| 0004 salida por outbox y sandbox | No | — | No menciona la alternativa obvia: que el agente envíe directo con un cliente HTTP. |
| 0005 Power Automate por URL | Implícita: disparo desde la nube | Contexto | Explica la limitación de la plataforma, no una decisión entre opciones. |
| 0006 ingesta por horario y MCP de reproceso | Implícita: todo por MCP | Contexto | El límite de 50 llamadas justifica la decisión, pero no se comparan otras salidas. |
| 0007 datos reales gitignored | No | — | No evalúa alternativas (cifrado del set, repo privado, datos de una pyme bajo NDA). |

Problemas estructurales comunes:

- Los siete están en **"Estado: Propuesto"**, sin fecha, autor, supersesión ni enlaces a código o pruebas. Ninguno pasó a "Aceptado" aunque buena parte de lo decidido ya tenga código (0001, 0002, 0003, 0005, 0007).
- No hay `README` índice en `docs/wires/adr/`, ni relación entre ADR y archivos de implementación.
- La justificación suele repetir el spec; falta el registro de **por qué la alternativa perdió**, que es lo único que un ADR aporta frente al spec.

### 2. ¿Algún ADR contradice el código actual?

| ADR / doc | Lo que dice | Lo que hay en el código | Severidad |
| --- | --- | --- | --- |
| 0001 | El agente habla "por MCP con `wires-mcp`" | `apps/wires-agent/src/main.ts` usa `createRuntimeToolbox(runtime)`: llamadas directas en proceso. `apps/wires-mcp` existe como servidor independiente, pero `wires-agent` no tiene cliente MCP. | Media (decisión no implementada tal como está escrita) |
| 0002 | La compuerta persiste propuesta, aprobación, actor, motivo y hash; "ninguna salida se ejecuta sin aprobación válida" | Solo existe `InMemoryApprovalStore` (`packages/approval-gate/src/store.ts`) y SQL. No hay driver de Postgres en ningún `package.json`. `apps/wires-pad-bridge/src/launch.ts` no consulta la compuerta antes de lanzar; no hay emisor de Hacienda. | Alta |
| 0002 / 001_init | Un store Postgres único | Dos migraciones crean `wires_approvals`: `packages/approval-gate/migrations/001_approval_gate.sql` (sin FK) y `packages/wires-core/migrations/001_init.sql` (con FK a `wires_proposals`). Por `CREATE TABLE IF NOT EXISTS`, si corre primero la de approval-gate, la FK y el resto de restricciones de 001_init **nunca se aplican**. | Alta |
| 0004 | Toda salida a Hacienda por `packages/fiscal-outbox` y solo sandbox | No existe `packages/fiscal-outbox` en wires. El puerto `haciendaStatus` del runtime offline (`packages/wires-core/src/offline-runtime.ts:112-116`) devuelve siempre `aceptada`; no hay configuración de ambiente visible. | Media (el ADR dice "a crear", pero no aclara dueño ni repo) |
| 0005 | El puente lanza con **un solo argumento**: el id de la propuesta | `apps/wires-pad-bridge/src/url.ts:25-42` arma `flowId`, `proposalId` y `resultFile`. Además `readPadResult` (`launch.ts:38-51`) espera `{ ok: true, runId... }`, mientras `rpa/power-automate/RegistrarCompra/README.md:72-79` documenta `{ estado: "OK", runId... }`: un resultado conforme al README se lee como fallo. | Alta (contrato roto entre docs y código) |
| 0006 | Procesos `WiresIngesta` y `WiresReprocesar` | El proyecto real (de diseño) es `rpa/uipath/CuadraIngesta`, `project.json` declara `"name": "CuadraIngesta"`, y `docs/wires/runbook.md:92` sigue diciendo `WiresReprocesar`. | Media (nomenclatura inconsistente) |
| 0003 | "Todo dato externo vuelve de `wires-mcp` envuelto con `untrustedWrap`" | `apps/wires-mcp/src/tools.ts` envuelve la mayoría, pero `deadline.check`, `proposal.create` y `exception.explain` devuelven objetos sin envolver. La allowlist (`apps/wires-agent/src/policy.ts`) se aplica solo a `invoice.get` en `agent.ts:30-33`. | Media |
| 0007 | Nunca se commitean secretos; datos reales gitignored | Consistente: `.gitignore` cubre `.env*`, `*.p12`, `*.pem`, `*.key`, `evals/wires/cases/` y `evals/wires/out/`. Los tokens no se cubren por extensión; eso lo cubre gitleaks en CI. | Sin contradicción relevante |
| 0002 / seguridad T5 | `content_hash` sobre acción, cuenta, XML del Mensaje Receptor y fila del libro | `packages/core/src/schemas/proposal.ts:45-55` hashea además `documentId`, `version` y `motivo`. Es más estricto, pero el contrato documentado no coincide con el implementado. | Baja (documentación incompleta) |

Además, los siete ADR declaran "aún no implementado" aunque haya código para 0001, 0002, 0003, 0005 y 0007: el campo de estado está desactualizado en todos.

### 3. ¿Falta un ADR?

- **Compuerta atada a hash: no falta.** Existe el ADR 0002 y la implementación (`packages/approval-gate/src/gate.ts`, con pruebas en `tests/gate.test.ts`). Lo que falta dentro del 0002 es el versionado, el store Postgres y la resolución de la migración duplicada.
- **Runtime offline: sí falta.** `packages/wires-core/src/offline-runtime.ts` es una decisión de arquitectura de facto usada por demo, consola, agente y MCP: stores en memoria, puertos falsos (`signatures.verify` es un regex sobre "firma alterada", `haciendaStatus` siempre acepta, `taxpayer` es ficticio), cédula de pyme por defecto `310123456` y `numeroConsecutivoReceptor` por defecto `PENDIENTE-CONFIG-PYME`. No hay ADR que fije su alcance (demo/pruebas), qué stubs reemplaza cada adaptador real ni la regla de que nunca debe correr como producción. Es el mayor hueco de decisión del set.
- **Versión por documento: sí falta.** `gate.ts:45-49` decide que la versión es única y creciente **por documento**, no por cadena de edición; `editProposal` crea una propuesta nueva con otro `id` e invalida solo las aprobaciones de la propuesta vieja; `check` declara inválida cualquier propuesta que no sea la última del documento; `001_init.sql` impone `UNIQUE (document_id, version)`. Nada de eso está en un ADR: no se registra por qué ese modelo (en vez de versionar por `proposal_id`), qué pasa con dos ediciones concurrentes (el store en memoria no bloquea; ambas pueden leer la misma versión) ni qué pasa con aprobaciones viejas que en Postgres pueden quedar `valida = true` porque el índice parcial es por `proposal_id`, no por documento.

Huecos adicionales que ameritan decisión escrita (aunque no estaban en la pregunta): el contrato del archivo de resultado de PAD (0005 lo menciona pero no lo define) y la propiedad de las migraciones SQL de `wires_approvals`.

### 4. `docs/wires/seguridad.md`

El modelo de amenaza es sólido como estructura (activos, T1-T12, S1-S17, taxonomía de estados), pero el estado declarado quedó desactualizado frente al árbol actual:

| Línea / ítem | Dice | Realidad en el repo |
| --- | --- | --- |
| Nota de nombres (l. 5) | "la única creada hoy: `wires_approvals`" | `001_init.sql` crea 7 tablas (`wires_tenants`, `wires_documents`, `wires_rule_results`, `wires_proposals`, `wires_approvals`, `wires_executions`, `wires_audit_events`). |
| Resumen (l. 128) | "El repo solo tiene `@wires/core` y `approval-gate`" | Existen `packages/wires-core` y cuatro apps (`wires-agent`, `wires-mcp`, `wires-console`, `wires-pad-bridge`). |
| S3 | Cadena de auditoría: "sin tabla, escritor ni verificador" | `packages/core/src/audit-chain.ts` tiene escritor y verificador, con `tests/audit-chain.test.ts`; la tabla `wires_audit_events` existe en `001_init.sql`. |
| S4 | "no hay unicidad por `(aprobación, paso)`" | `wires_executions_one_live_idx` en `001_init.sql` la define para ejecuciones vivas. |
| S6 | El parser "no fija tamaño máximo" | `MAX_XML_BYTES = 2 MB` en `packages/wires-core/src/xml/safe-parse.ts:10`; profundidad y tiempo siguen sin límite. |
| S17 | `pnpm test:security` apunta a un archivo "que no existe"; sin pruebas de `redact` ni `cr-id` | `packages/wires-core/tests/security.test.ts` existe; hay prueba de `redactAuditText` ahí y `packages/core/tests/cr-id.test.ts`. |
| T2 | `untrustedWrap`: "falta que las herramientas MCP la apliquen" | `apps/wires-mcp/src/tools.ts` la aplica en la mayoría de las herramientas. |
| T8 | `redact`: "Implementado (sin pruebas)" | Hay prueba unitaria de redacción en `security.test.ts`. |
| T9 | `cr-id`: "Implementado (sin pruebas en wires)" | Existe `packages/core/tests/cr-id.test.ts` (incluye cédula alfanumérica). |
| S2 | "no hay FK `proposal_id → propuestas`" | `001_init.sql` la define; la de approval-gate no. El problema real es la ambigüedad de cuál corre primero. |

Siguen siendo válidos, y son los más importantes: S1 (identidad del aprobador: `actor` es texto libre y no hay auth/MFA), S2 (compuerta como librería sin punto único de enforcement; store Postgres inexistente), S5 (archivos de PAD sin firmar ni atar a `run_id`), S7/S8 (allowlist y secretos/logs), S12 (sin RLS), S14 (datos reales sin cifrar ni retención) y S16 (ruta PDF sin sandbox).

El texto que atribuye la falta de la FK o de la unicidad a que "no existe" ya no es cierto: ahora existen en SQL, pero no están probadas contra Postgres. La diferencia importa para priorizar: la brecha pasó de "esquema ausente" a "esquema duplicado y sin verificar".

## Riesgos

- **R1 · Deriva documental.** ADRs y seguridad.md mezclan estado real con diseño; un lector puede creer que no hay control cuando sí existe (o al revés). Sin fecha ni commit de referencia, la deriva vuelve a ocurrir en la próxima ola.
- **R2 · Sin baseline.** Todo está sin commitear; no se puede auditar qué cambió, ni comparar documentos con código histórico.
- **R3 · Garantía no aplicada.** El ADR 0002 afirma que ninguna salida corre sin aprobación válida, pero el único camino de salida implementado (el puente de PAD) no consulta la compuerta. Si alguien lo conecta a una cola real, el control queda en proceso humano.
- **R4 · Migraciones en conflicto.** Dos `001` sobre `wires_approvals` pueden dejar la tabla sin FK según el orden de aplicación; y no hay store Postgres que las ejerza.
- **R5 · Runtime offline tomado por real.** La verificación de firma falsa y el estado de Hacienda siempre "aceptada" son seguros solo si se usan en demo/pruebas. No hay ADR ni guarda técnica que lo impida.
- **R6 · Versión por documento sin concurrencia.** El store en memoria no bloquea ediciones concurrentes; el único freno sería la restricción SQL, que no se maneja como error de reintento. Las aprobaciones viejas pueden seguir marcadas válidas a nivel de fila.
- **R7 · Contrato de resultado de PAD roto.** El formato documentado y el que lee el código no coinciden; el puente puede cerrar (o no cerrar) un elemento de cola por leer un resultado viejo o con otro formato.

## Propuestas

1. **Plantilla mínima de ADR**: Contexto con fuerzas, Alternativas consideradas (al menos la descartada y por qué), Decisión, Consecuencias negativas, Estado (`Propuesto`/`Aceptado`/`Superseded`) con fecha, dueño y enlaces a código y pruebas. Agregar `docs/wires/adr/README.md` como índice.
2. **Actualizar los estados de los siete ADR** contra el árbol actual; los que ya tienen implementación parcial pasan a "Aceptado (implementación parcial: ...)" en vez de "Propuesto (aún no implementado)".
3. **Nuevo ADR de runtime offline**: alcance demo/pruebas, lista de puertos falsos, regla de que todo adaptador real debe reemplazarlos antes de tocar una factura real, y prohibición de usarlo como producción. Mientras no exista, poner la advertencia en el propio módulo y en el README del paquete.
4. **Nuevo ADR de versionado por documento**: por qué la versión es por documento y creciente, qué define "propuesta vigente", cómo se manejan ediciones concurrentes y qué pasa con aprobaciones de versiones viejas (invalidarlas también por documento o documentar que la compuerta las rechaza por no ser la última).
5. **Resolver la migración duplicada**: una sola migración dueña de `wires_approvals` (con FK y índice parcial), y la otra convertida en delta o eliminada. Agregar un test de integración contra Postgres que aplique el orden real.
6. **Cerrar el circuito del ADR 0002**: que el único punto de lanzamiento (puente de PAD y futuro outbox) consulte `approval.status` antes de ejecutar, o cambiar la consecuencia del ADR a "Diseñado, no aplicado".
7. **Alinear 0005 con el código**: definir el contrato exacto de la URL y del archivo de resultado (campos `estado` u `ok`, `propuestaId`, `runId`, `contentHash`), y hacer que el puente verifique que el resultado corresponde a la propuesta y a la corrida antes de cerrar la cola.
8. **Alinear 0006 y runbook** con el nombre real `CuadraIngesta` (o renombrar el proyecto, pero una sola vez y en todos lados).
9. **Refrescar seguridad.md** con una línea "revisado contra el working tree del <fecha>" y corregir S3, S4, S6, S17, T2, T8, T9 y la nota de nombres; mantener S1, S2, S5, S7, S8, S12, S14 y S16 como brechas reales.

## Qué no verifiqué

- No corrí `pnpm test`, `pnpm typecheck`, `pnpm audit` ni ningún test individual. No sé si la suite actual pasa.
- No apliqué las migraciones a PostgreSQL ni probé el índice parcial, los `CHECK` o la FK; no hay driver de Postgres en el repo para hacerlo desde código.
- No ejecuté los flujos de UiPath ni de Power Automate (requieren Windows, el tenant y el cliente de PAD); no probé la URL `ms-powerautomate:` contra la plataforma.
- No verifiqué el SDK de Hacienda ni la firma XAdES real: el runtime offline usa un stub.
- No comparé la paridad con `decide_approval` de warden (vive en otro proyecto, `alaira-warden`, fuera de este repo).
- No leí exhaustivamente todos los archivos de reglas R1-R8, la UI de la consola, los fixtures de evaluación ni `labels.csv`; me concentré en los archivos que respaldan las afirmaciones de los ADRs y de seguridad.md.
- No hay historial de git que revisar: el repo no tiene commits.
