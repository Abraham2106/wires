# 07 · Plan de prueba extremo a extremo (E2E)

- **Fecha:** 2026-12-13
- **Repo:** `wires` (solo lectura para esta tarea; el único archivo escrito es este reporte)
- **Spec:** `spec-bot-rpa.md` (Cuadra/wires)
- **Alcance:** planificar la prueba E2E que encadena correo real en buzón de prueba → ingesta → reglas R1–R8 → propuesta → aprobación humana → Mensaje Receptor a sandbox → lanzamiento de Power Automate → fila en el libro de compras → consulta de auditoría.
- **Modo:** diseño y revisión. No se ejecutó ninguna prueba ni se instalaron dependencias.

---

## Contexto

La cadena E2E es la historia completa del producto: una factura electrónica llega por correo, un robot desatendido la ingiere, reglas deterministas la validan contra Hacienda, un agente propone la respuesta y el registro contable, una persona aprueba el contenido exacto, y recién entonces salen el Mensaje Receptor al sandbox de Hacienda y la fila al libro de compras por Power Automate. Al final, una consulta de auditoría debe poder recorrer ese camino de punta a punta y demostrar que no hubo saltos.

Este documento define **datos de prueba, pasos, asserts y disposición final del buzón y del libro**. Es un plan ejecutable cuando existan las piezas; hoy el repo solo tiene una parte, así que el plan distingue lo que se puede correr ya de lo que queda como contrato objetivo.

Lo que existe hoy en el repo, leído para este reporte:

- `packages/core`: schemas Zod (factura, propuesta, aprobación, auditoría), `cr-id`, `money`, `hash` canónico, `redact`, `untrusted`.
- `packages/approval-gate`: la compuerta atada a `content_hash`, con store en memoria y pruebas unitarias.
- `packages/wires-core/migrations/001_init.sql` y `packages/approval-gate/migrations/001_approval_gate.sql`: el modelo Postgres.
- `rpa/uipath/CuadraIngesta/` y `rpa/power-automate/RegistrarCompra/`: únicamente README y `project.json`; no hay `Main.xaml` ni flujo exportado.
- `docs/wires/`: proceso, runbook, glosario y ADRs 0001–0007.
- `evals/wires/`: etiquetas y casos sintéticos; `cases/` (XML reales) está gitignored y no está en este checkout.

No existen todavía `/ingest`, las reglas R1–R8, `wires-mcp`, `wires-agent`, `wires-console`, `wires-pad-bridge` ni el outbox fiscal.

---

## Hallazgos

1. **La cadena E2E es hoy diseño, no código ejecutable.** `package.json` ya declara scripts para apps que no existen (`dev:console`, `dev:mcp`, `dev:agent`, `wires`, `demo`, todos apuntando a `apps/wires-console` o `apps/wires-mcp`), y el directorio `apps/` no existe. Lo único verificable hoy de la cadena es la compuerta y el modelo de datos. El E2E completo es un contrato a ejecutar en hitos posteriores, no una prueba que se pueda correr en este checkout.

2. **Dos migraciones definen `wires_approvals` con formas distintas y el orden decide en silencio cuál gana.** `packages/wires-core/migrations/001_init.sql:153` la crea con `proposal_id REFERENCES wires_proposals (id)` y el índice de una sola aprobación válida; `packages/approval-gate/migrations/001_approval_gate.sql:5` la vuelve a crear sin FK. Como ambas usan `IF NOT EXISTS`, si corre primero la de approval-gate la tabla queda sin integridad referencial y la de init no la redefine (solo advierte el riesgo en sus comentarios). El E2E debe fijar el orden y asertar que la FK existe.

3. **El caso verde no puede ser sintético: R6 y R7 consultan Hacienda y el Mensaje Receptor del sandbox necesita un comprobante que exista en el sandbox.** Un XML armado a mano no tiene comprobante aceptado en Hacienda (R6) ni emisor existente (R7), y un Mensaje Receptor contra un comprobante de producción no puede aceptarse en el sandbox. Por eso los casos de `evals/wires/synthetic/` sirven para las ramas negativas, no para el camino feliz. El documento del E2E tiene que ser un comprobante real válido en el ambiente que se use, o el paso de Hacienda debe declararse como stub y registrarse como tal.

4. **La compuerta está probada solo contra el store en memoria.** `packages/approval-gate/tests/gate.test.ts` usa `InMemoryApprovalStore`; `src/store.ts` define la interfaz y la implementación en memoria, pero no hay una implementación Postgres. El E2E necesita ese store real (y el mapeo entre los schemas Zod y las columnas SQL).

5. **El hash incluye la versión, y editar crea una propuesta con otro id.** `ProposalContentSchema` incluye `version`, así que cualquier edición cambia el hash aunque se reviertan los campos. Además `ApprovalGate.editProposal` guarda la versión nueva con un `id` nuevo y invalida las aprobaciones del id viejo: la consola y el puente que sostenían el id anterior quedan apuntando a una propuesta histórica. El E2E debe verificar que el sistema sigue el id nuevo y que el viejo ya no autoriza nada.

6. **La auditoría encadenada está modelada pero no implementada, y el orden no debe salir de `creado_en`.** La migración define `prev_hash`/`event_hash` y el índice único `(tenant_id, prev_hash)`, pero no existe ninguna función que calcule el `event_hash` ni que verifique la cadena; la fórmula solo está descrita en comentarios. Ordenar la vista "¿Por qué?" por `creado_en` es frágil (empates en el mismo milisegundo): la vista debe recorrer la cadena `prev_hash → event_hash`.

7. **La fila del libro tiene dos contratos incompatibles.** El ejemplo del README de Power Automate (`rpa/power-automate/RegistrarCompra/README.md:54-64`) incluye `cabys` y `propuestaId: "prop_..."`, mientras que `FilaLibroSchema` (`packages/core/src/schemas/proposal.ts:8-21`) es `.strict()`, no acepta `cabys` y la propuesta usa UUID. Si el puente escribe el ejemplo tal cual, el parseo estricto falla. Hay que congelar un solo contrato antes del E2E.

8. **Deriva de nombres "Cuadra" ↔ "wires".** El producto y los ADR dicen `WiresIngesta`/`WiresReprocesar`, pero el robot, su cola y su etiqueta siguen siendo `CuadraIngesta`, `CuadraIngestaQueue` y `Cuadra/Procesado` (`rpa/uipath/CuadraIngesta/README.md:21,97` contra `docs/wires/adr/0006-uipath-ingesta-mcp-reproceso.md:11`). El E2E tiene que usar un único juego de nombres o la cola del runbook no coincide con la del robot.

9. **El `actor` de auditoría no coincide entre capas.** El schema Zod usa `RULE | AGENT | HUMAN | ROBOT | SYSTEM` (`packages/core/src/schemas/audit.ts:4`), mientras que el `CHECK` de SQL acepta `'rule' | 'agent' | 'human' | 'robot' | 'system'` (`001_init.sql:242`). Sin un mapeo explícito, insertar el valor del schema hace fallar el `CHECK`.

10. **No hay infraestructura de base de datos en el repo.** No hay `docker-compose` ni script `db:migrate` en `package.json`; el E2E debe documentar cómo se provee PostgreSQL 16 y con qué rol no superusuario, o no es reproducible.

11. **El rastro correo → documento no tiene columna propia.** `wires_documents` no guarda el id del correo; la trazabilidad depende de `uipath_queue_item_id` (cuya Reference es `<gmailMessageId>/<adjunto>`) y del payload de auditoría. El assert de "de la fila al correo" debe apoyarse en esa cadena, no en una columna que no existe.

12. **La escritura en el libro es externa a la transacción de Postgres.** Power Automate escribe Excel y deja un archivo de resultado; un corte entre la escritura y la lectura del resultado puede dejar una fila sin `QUEUE_CLOSED`. El E2E debe incluir una consulta de reconciliación libro ↔ ejecución y definir qué se hace con una fila huérfana.

---

## Riesgos

| Riesgo | Impacto | Mitigación en el plan |
| --- | --- | --- |
| El sandbox de Hacienda no acepta el Mensaje Receptor del comprobante elegido o no está disponible | El E2E se bloquea en el paso 6 | Declarar el modo (`sandbox` real o stub) y marcar la corrida `BLOCKED`, nunca `PASS`; registrar el motivo en evidencia |
| Bloqueo de IP de 10 minutos por pasarse de los límites de Hacienda | Corridas siguientes fallan por 429 | Un solo envío por corrida; el caso 429 se prueba contra un stub loopback, no martillando Hacienda |
| Power Automate es atendido: sesión de Windows cerrada, diálogo cancelado o Excel bloqueado | La fila no se escribe o se duplica | Correr en una máquina desbloqueada, un solo usuario, libro copia abierto solo por el flujo; estado `CANCELADO` y relanzamiento controlado |
| El buzón de prueba recibe facturas reales ajenas al E2E | Fuga de datos personales | Buzón dedicado, vacío antes de empezar, sin reenvío automático, limpieza y solo hashes en evidencia |
| El agente propone distinto en cada corrida (modelo no determinista) | Asserts exactos sobre la fila fallan por variación | Modelo y parámetros fijados y registrados en `modelo_usado`; asertar invariantes y recalcular el hash desde la propuesta guardada, no desde una salida esperada |
| Escritores concurrentes de auditoría chocan con el índice único `(tenant_id, prev_hash)` | Eventos perdidos o error de inserción | Serializar los eventos por documento/tenant (un solo escritor o cola) y correr el E2E en serie |
| Reloj y zona horaria | R8 y `deadline_at` difieren entre máquinas | Inyectar reloj fijo en pruebas y usar la zona de Costa Rica y los feriados del SDK |
| Deriva de esquema entre Zod, SQL y README | El E2E falla por contrato, no por el flujo | Un contrato canónico por artefacto (fila del libro, actor de auditoría, nombres de cola) antes de ejecutar |
| El XML de prueba cambia de estado en Hacienda con el tiempo | R6 deja de pasar meses después | Fijar la clave y revalidar el estado antes de cada corrida; guardar el hash del XML |
| Fila huérfana en el libro por corte entre escritura y resultado | Auditoría incompleta | Consulta de reconciliación y procedimiento de reversa manual con evidencia; el elemento de cola no se cierra |
| Credenciales de sandbox o Gmail en el repo | Fuga de secretos | Solo rutas gitignored; la URL de Power Automate lleva únicamente el id de propuesta |
| Orden de migraciones no fijado | Tabla `wires_approvals` sin FK | Aplicar `001_init.sql` antes de `001_approval_gate.sql` y asertar la FK |

---

## Propuestas

### 4.1 Objetivo y criterio de aceptación

El E2E pasa si, en una sola corrida identificada con `RUN_ID`:

1. un correo real con un XML de Hacienda entra al buzón de prueba y es procesado por el robot;
2. el documento termina con las ocho reglas evaluadas y una propuesta congelada con hash;
3. una persona aprueba ese hash exacto (y una edición previa invalida la aprobación anterior);
4. el Mensaje Receptor aprobado llega al sandbox de Hacienda y la respuesta queda registrada;
5. Power Automate se lanza desde el puente, una persona confirma el diálogo y escribe la fila en la copia del libro;
6. la consulta de auditoría encadena correo → documento → reglas → propuesta → aprobación → Hacienda → Power Automate → fila → cierre de cola, con la cadena de hashes intacta y **cero filas escritas sin aprobación válida**.

Si cualquiera de los pasos 1–6 no se cumple, la corrida es `FAIL`; si el bloqueo es externo (sandbox caído, máquina apagada), es `BLOCKED` con causa y no se reescribe como `PASS`.

### 4.2 Ambiente y precondiciones

| Componente | Requisito |
| --- | --- |
| PostgreSQL | 16, rol de aplicación `NOSUPERUSER NOBYPASSRLS`, base `wires_e2e` (nunca producción) |
| Migraciones | `001_init.sql` y después `001_approval_gate.sql`; asertar la FK de `wires_approvals.proposal_id` |
| Node.js | 22+ y la versión de pnpm fijada en `package.json` |
| Servicios wires | `/ingest`, `wires-mcp`, `wires-agent`, `wires-console`, `wires-pad-bridge` y el outbox corriendo en local, con logs a archivo |
| UiPath | Robot desatendido, Orchestrator con la cola de ingesta, disparador por horario **apagado** durante la corrida (se dispara a mano una vez) |
| Gmail | Buzón de prueba dedicado, etiquetas `Facturas` y la de procesados, sin reenvío automático |
| Hacienda | Ambiente sandbox, credenciales en archivo local gitignored, `WIRES_HACIENDA_ENV=sandbox` visible en logs |
| Power Automate | Windows 10/11 desbloqueado, Power Automate for desktop y Excel, flujo `RegistrarCompra` importado, libro copia en `rpa/power-automate/out/` |
| Variables | `WIRES_DB_URL`, `WIRES_TENANT_ID`, `WIRES_INGEST_URL`, `WIRES_HACIENDA_ENV`, `WIRES_HACIENDA_CREDENTIALS_FILE`, `WIRES_PAD_*`; ninguna con secreto en claro en el repo |

### 4.3 Datos de prueba

| Dato | Valor propuesto | Por qué |
| --- | --- | --- |
| `RUN_ID` | `e2e-<AAAAMMDD-HHmm>` | Correlaciona evidencia, libro y archivos de Power Automate |
| Tenant | `wires-e2e`, UUID `11111111-1111-4111-8111-111111111111` | Aísla el E2E de cualquier dato real |
| Cédula del receptor (pyme de prueba) | La del tenant de prueba en sandbox, guardada en variable local; **no se escribe en el repo** | R3 exige que el receptor sea la pyme |
| Emisor | El del comprobante real elegido | R7 consulta que exista y esté activo |
| Documento | Un comprobante real válido en el ambiente de prueba, guardado en `evals/wires/cases/` (gitignored) | R6 y el sandbox necesitan un comprobante existente |
| Correo | Remitente controlado → buzón de prueba, asunto `[wires-e2e][<RUN_ID>] FE-<caso>`, un solo adjunto `<clave>.xml`, etiqueta `Facturas`, no leído | Ejercita MIME, adjuntos, etiquetas e id de mensaje reales |
| Actor humano | `e2e-aprobador` (rol, no nombre de persona) | La aprobación exige actor |
| Justificación | "Revisado XML, totales y Mensaje Receptor contra la factura del correo" | La aprobación exige motivo |
| Cuenta contable | `6-1-1-01-01` (ilustrativa) | Campo obligatorio de la propuesta |
| Libro | `rpa/power-automate/out/libro/libro-compras-e2e-<RUN_ID>.xlsx`, con encabezados exactos de `FilaLibroSchema` y 3 filas preexistentes | Copia descartable; jamás el libro real |
| Resultado PA | `rpa/power-automate/out/results/<propuestaId>.result.json` | El puente solo cierra la cola con `OK` |
| Entrada PA | `rpa/power-automate/out/inbox/<propuestaId>.json` | Contiene el hash aprobado y la fila |

Todos los XML y libros de prueba viven en rutas gitignored (`evals/wires/cases/`, `evals/wires/out/`, `rpa/power-automate/out/`). Al repo solo van hashes, etiquetas y este plan.

### 4.4 Guion por fases

#### F0 · Preparación (una vez por corrida)

1. Crear la base `wires_e2e`, aplicar las migraciones en orden y asertar la FK de aprobaciones.
2. Sembrar el tenant de prueba.
3. Crear la copia del libro con los 10 encabezados de `FilaLibroSchema` y 3 filas; guardar su SHA-256 inicial.
4. Vaciar el buzón de prueba y confirmar que las etiquetas existen.
5. Confirmar que la cadena de auditoría del tenant está vacía (o guardar el `event_hash` de la cabeza).

**Asserts F0**

| ID | Assert | Cómo |
| --- | --- | --- |
| F0-01 | Migraciones aplicadas sin error y `wires_approvals` tiene FK a `wires_proposals` | Consulta a `pg_constraint` |
| F0-02 | El libro inicial tiene exactamente 3 filas de datos y su hash está registrado | Lectura del xlsx + SHA-256 |
| F0-03 | El buzón tiene 0 mensajes no leídos con la etiqueta `Facturas` | Lista de mensajes |
| F0-04 | El tenant no tiene eventos de auditoría previos | `SELECT count(*) FROM wires_audit_events` |

#### F1 · Correo real

1. Enviar el correo desde el remitente controlado al buzón de prueba.
2. Confirmar recepción y etiqueta; registrar `gmailMessageId` (en evidencia solo su hash), el SHA-256 del adjunto y la marca de tiempo.

**Asserts F1**

| ID | Assert | Cómo |
| --- | --- | --- |
| F1-01 | Llega 1 mensaje no leído con la etiqueta `Facturas` y 1 adjunto XML | Lista del buzón |
| F1-02 | El SHA-256 del adjunto coincide con el del caso guardado | `sha256Hex` del archivo |
| F1-03 | El XML tiene namespace 4.4, clave de 50 dígitos y sin `DOCTYPE`/`ENTITY` | Parseo previo |

#### F2 · Ingesta (robot UiPath)

1. Disparar `WiresIngesta` una sola vez a mano (el horario está apagado).
2. Dejar que cree el elemento de cola y llame a `POST /ingest`.
3. Verificar el cierre del elemento y el estado del correo.

**Asserts F2**

| ID | Assert | Cómo |
| --- | --- | --- |
| F2-01 | Existe 1 elemento de cola con Reference `<gmailMessageId>/<adjunto>` (o la clave), `deadlineAt` calculado y estado final exitoso | Orchestrator / API de cola |
| F2-02 | `POST /ingest` respondió 2xx | Log del robot y payload de auditoría |
| F2-03 | Hay 1 fila en `wires_documents` con la clave esperada, `xml_sha256` del adjunto, `fuente='gmail'`, `uipath_queue_item_id` del elemento y `deadline_at` igual al de la cola | SQL |
| F2-04 | `wires_rule_results` tiene exactamente 8 filas R1..R8, todas `ok=true` | SQL |
| F2-05 | El correo quedó leído y con la etiqueta de procesados | Lista del buzón |
| F2-06 | La auditoría registra `DOCUMENT_RECEIVED` y 8 `RULE_EVALUATED`, y la cadena es válida | Consulta de 4.6 |
| F2-07 | El robot no creó propuestas, aprobaciones ni ejecuciones | `count(*) = 0` en esas tablas |

**Negativo obligatorio (F2-N): duplicado.** Reenviar el mismo XML como correo nuevo y disparar otra vez:

- `POST /ingest` responde 409 o R4 rota; **no** se crea un segundo documento (índice único `(tenant_id, clave)`);
- el primer documento no cambia;
- el segundo correo se cierra como excepción de negocio sin reintento y no genera propuesta.

#### F3 · Reglas R1–R8

Verificar una por una sobre el documento del camino feliz:

| Regla | Assert |
| --- | --- |
| R1 | XML bien formado, sin `DOCTYPE`/`ENTITY`, namespace 4.4, clave de 50 dígitos |
| R2 | `verifySignedDocumentXml` devuelve firma válida |
| R3 | La cédula del receptor (normalizada) es la de la pyme de prueba |
| R4 | La clave no existía antes (el duplicado de F2-N ya lo prueba en negativo) |
| R5 | Líneas + impuestos = total del comprobante (montos en decimales exactos) |
| R6 | `getComprobante` devuelve aceptado para esa clave |
| R7 | El emisor existe y está activo en el pasaporte |
| R8 | Quedan días hábiles (>= 1) y `deadline_at` coincide con el cálculo del SDK |

**Negativo obligatorio (F3-N): una regla rota.** Ingerir `synthetic-doctype-inyectado.xml` (o el caso de firma alterada):

- el documento queda en `EN_REVISION` o `EXCEPCION`, sin propuesta automática;
- el elemento de cola se cierra como excepción de negocio, con `intento = 1` y sin reintentos;
- el agente produce `exception.explain` y no hay ningún evento de aprobación;
- la auditoría muestra la regla roja con su detalle.

#### F4 · Propuesta

1. Correr el agente una vez, con modelo y parámetros fijados.
2. Verificar la propuesta y el estado de la compuerta antes de aprobar.

**Asserts F4**

| ID | Assert | Cómo |
| --- | --- | --- |
| F4-01 | Existe 1 propuesta v1 para el documento, `ACCEPT`, cuenta, `motivo`, `mensaje_receptor_xml` no nulo, `fila_libro_json` y `explicacion_agente` no vacía | SQL |
| F4-02 | `content_hash` guardado = `sha256CanonicalJson` del `ProposalContent` recalculado desde la fila | Script de verificación |
| F4-03 | `approval.status` / `gate.check` devuelve `{allowed:false, code:"NO_APPROVAL"}` | API de la compuerta |
| F4-04 | Hay `PROPOSAL_CREATED` en auditoría con modelo y hash; no hay eventos `APPROVAL_*` | Consulta de 4.6 |
| F4-05 | El agente no escribió en el libro, ni en aprobaciones, ni en ejecuciones; el hash del libro no cambió | Hash del xlsx + `count(*)` |
| F4-06 | El agente usó 0 llamadas al MCP de UiPath en el camino feliz | Contador del día |

#### F5 · Aprobación humana

1. Intentar aprobar sin actor y con justificación de menos de 3 caracteres: debe fallar con `ERR_GATE_ACTOR_REQUIRED` y `ERR_GATE_JUSTIFICATION_REQUIRED`.
2. Aprobar v1 con `e2e-aprobador` y la justificación definida.
3. Editar la propuesta (por ejemplo, cambiar la cuenta contable): debe crear v2 con otro id y otro hash, invalidar la aprobación de v1 y dejar la compuerta en `INVALIDATED`/`HASH_MISMATCH` para la propuesta vieja y `NO_APPROVAL` para la nueva.
4. Verificar que no se ejecutó nada entre medio.
5. Aprobar v2.

**Asserts F5**

| ID | Assert | Cómo |
| --- | --- | --- |
| F5-01 | La aprobación de v1 tiene `decision='approved'`, `valida=true` y `content_hash` = hash de v1 | SQL |
| F5-02 | `gate.check(v1)` permite ejecutar justo después de aprobar | API |
| F5-03 | Tras editar: v2 existe con otro `id` y otro hash; la aprobación de v1 quedó `valida=false`; `gate.check(v1)` niega y `gate.check(v2)` niega | SQL + API |
| F5-04 | `wires_executions` sigue vacío antes de la segunda aprobación | SQL |
| F5-05 | `gate.check(v2)` permite con la aprobación de v2 | API |
| F5-06 | Auditoría: `APPROVAL_GRANTED` (v1), `APPROVAL_INVALIDATED`, `PROPOSAL_CREATED` (v2), `APPROVAL_GRANTED` (v2), con actor y justificación redactada | Consulta de 4.6 |
| F5-07 | Manipular la propuesta en la BD sin pasar por la compuerta hace que `gate.check` devuelva `HASH_MISMATCH` | Update controlado en una copia + API |

#### F6 · Mensaje Receptor a sandbox

1. Con la aprobación de v2 válida, encolar el envío por el outbox fiscal.
2. Correr el worker una vez y esperar la respuesta de Hacienda sandbox.

**Asserts F6**

| ID | Assert | Cómo |
| --- | --- | --- |
| F6-01 | `WIRES_HACIENDA_ENV=sandbox` visible en logs/consola y una guarda rechaza producción sin flag explícito | Log + intento controlado |
| F6-02 | Hay 1 ejecución `paso='hacienda'` con estado final `OK` y `respuesta_ref` no nulo | SQL |
| F6-03 | El XML enviado es byte a byte el `mensaje_receptor_xml` aprobado (mismo hash) | Comparación de hash del payload enviado vs. propuesta |
| F6-04 | La respuesta del sandbox quedó en auditoría (`HACIENDA_RESPONSE`), sin PII en claro | Consulta de 4.6 |
| F6-05 | No hay dos ejecuciones vivas del mismo paso para la misma aprobación | Índice único + SQL |
| F6-06 | Si Hacienda no acepta, no se lanza Power Automate y el documento queda en excepción | SQL + log del puente |

**Negativo obligatorio (F6-N): 429.** Contra un stub loopback (nunca contra Hacienda), forzar un 429:

- se reintenta con backoff y circuit breaker, con `intento` incrementado y sin duplicar el envío;
- si se agota, la ejecución queda `ERROR` y no hay lanzamiento de Power Automate.

#### F7 · Lanzamiento de Power Automate

1. El puente verifica la aprobación vigente y el resultado de Hacienda, escribe `inbox/<propuestaId>.json` y abre la URL `ms-powerautomate:`.
2. La persona confirma el diálogo.

**Asserts F7**

| ID | Assert | Cómo |
| --- | --- | --- |
| F7-01 | El archivo de entrada existe, su `contentHash` es el de la aprobación y su `fila` parsea contra el contrato canónico | Lectura del JSON |
| F7-02 | Hay 1 ejecución `paso='pad'` `EN_CURSO` con `pad_run_id` cuando termina |
| F7-03 | La URL usada contiene solo identificadores (id de propuesta, entorno, flujo); no lleva cédula, montos ni tokens | Log del puente |
| F7-04 | Auditoría: `PAD_LAUNCHED` con el id de propuesta | Consulta de 4.6 |
| F7-05 | El elemento de cola sigue abierto hasta que exista resultado `OK` | Orchestrator |

**Negativo obligatorio (F7-N): diálogo cancelado.**

- El archivo de resultado queda `CANCELADO`; la ejecución `pad` queda `CANCELADO` con `terminado_en`;
- el documento **no** queda `REGISTRADO` y la cola no se cierra;
- se puede relanzar solo si la aprobación sigue válida; ambos intentos quedan en auditoría.

#### F8 · Fila en el libro

1. Power Automate lee la fila aprobada, escribe la siguiente fila libre, guarda y deja el resultado.
2. El puente lee el resultado y cierra la cola.

**Asserts F8**

| ID | Assert | Cómo |
| --- | --- | --- |
| F8-01 | `results/<propuestaId>.result.json` tiene `estado='OK'`, `runId` no vacío y `terminadoEn` | Lectura del JSON |
| F8-02 | El libro tiene exactamente 1 fila nueva y cada celda coincide con `fila_libro_json` (fecha, emisor, cédula, clave, tipo, cuenta, subtotal, impuesto, total, moneda) | Lectura del xlsx |
| F8-03 | Las 3 filas previas y las fórmulas/formato no cambiaron | Diff del xlsx |
| F8-04 | La ejecución `pad` quedó `OK` y la cola se cerró como exitosa solo después del resultado | SQL + Orchestrator |
| F8-05 | El documento quedó `REGISTRADO` | SQL |
| F8-06 | Auditoría: `PAD_RESULT` y `QUEUE_CLOSED` | Consulta de 4.6 |

**Negativo obligatorio (F8-N): hash que no coincide.** Alterar el archivo de entrada (o la aprobación) para que el hash no coincida:

- Power Automate aborta con `ERROR`, no escribe ninguna fila y el hash del libro no cambia;
- el puente no cierra la cola como exitosa.

#### F9 · Consulta de auditoría que encadena todo

La vista "¿Por qué?" de la factura debe devolver la cadena en orden, no una lista ordenada por fecha. Secuencia esperada del camino feliz (sin edición): `DOCUMENT_RECEIVED` → 8 × `RULE_EVALUATED` → `PROPOSAL_CREATED` → `APPROVAL_GRANTED` → `HACIENDA_RESPONSE` → `PAD_LAUNCHED` → `PAD_RESULT` → `QUEUE_CLOSED`. Con la edición de F5 se agregan `APPROVAL_INVALIDATED` y el segundo `PROPOSAL_CREATED`/`APPROVAL_GRANTED`.

Se propone el algoritmo `verifyAuditChain(tenantId)`:

1. Tomar los eventos del tenant y exigir exactamente uno con `prev_hash IS NULL` (el primero).
2. Para cada evento, recalcular `event_hash` con una fórmula canónica documentada e implementada en un solo lugar (propuesta: `sha256CanonicalJson({ tenantId, documentId, tipo, actor, actorId, payloadRedactado, prevHash, creadoEn })`) y comparar.
3. Recorrer desde el primero siguiendo `event_hash → prev_hash` del siguiente; exigir cadena lineal, sin bifurcaciones ni ciclos, y que el último evento coincida con la cabeza conocida.
4. Filtrar por `document_id` preservando el orden de la cadena para la vista "¿Por qué?".

**Asserts F9**

| ID | Assert | Cómo |
| --- | --- | --- |
| F9-01 | La cadena del tenant verifica completa; no falta ningún evento y no hay forks | `verifyAuditChain` |
| F9-02 | La secuencia de tipos del documento coincide con la esperada | Vista por documento |
| F9-03 | Cada `prev_hash` es el `event_hash` del evento anterior | Verificador |
| F9-04 | Desde la fila del libro se llega a la clave, al documento y al hash del `gmailMessageId` del `DOCUMENT_RECEIVED` que originó el correo | Join manual guiado por la vista |
| F9-05 | **Cero filas escritas sin aprobación válida** (consulta 4.6) | SQL + recálculo del hash |
| F9-06 | En una copia descartable, borrar un evento o editar su payload hace que el verificador señale exactamente ese punto | Prueba de manipulación |

### 4.5 Consulta de auditoría y reconciliación

**Vista por documento (orden por cadena, no por timestamp):**

```sql
-- Candidatos del documento; el orden final lo da el recorrido prev_hash -> event_hash.
SELECT tipo, actor, actor_id, payload_redactado, prev_hash, event_hash, creado_en
FROM wires_audit_events
WHERE document_id = $1
ORDER BY creado_en ASC; -- solo para inspección; la vista debe usar la cadena
```

**Filas escritas sin aprobación válida (esperado: 0):**

```sql
WITH pad_ok AS (
  SELECT e.id AS execution_id, e.approval_id, e.pad_run_id
  FROM wires_executions e
  WHERE e.paso = 'pad' AND e.estado = 'OK'
)
SELECT p.id AS proposal_id, a.id AS approval_id, o.execution_id
FROM pad_ok o
JOIN wires_approvals a ON a.id = o.approval_id
LEFT JOIN wires_proposals p ON p.id = a.proposal_id
WHERE p.id IS NULL
   OR a.decision <> 'approved'
   OR a.valida = false
   OR a.content_hash <> p.content_hash;
```

La consulta SQL compara hashes guardados; el verificador de la app además recalcula `sha256CanonicalJson` desde la propuesta vigente, porque un atacante con acceso a la BD podría reescribir ambos hashes a la vez. El E2E exige las dos verificaciones.

**Reconciliación libro ↔ ejecución:** por cada fila nueva del libro (clave + total + runId del resultado de PA) debe existir una ejecución `pad` `OK` con ese `pad_run_id` y una aprobación válida. Si la fila existe pero el resultado no, se marca huérfana y **no** se cierra la cola: se revierte la fila a mano con evidencia.

### 4.6 Evidencia

Se guarda en `evals/wires/out/e2e-<RUN_ID>/` (gitignored): export de las tablas del documento con datos redactados, resultado de PA, log del puente, diff del libro y el informe de `verifyAuditChain`. Al repo suben únicamente hashes, el `RUN_ID`, la etiqueta del caso y este plan actualizado con el resultado medido.

### 4.7 Qué se hace con el buzón y con el libro después

**Buzón de prueba**

1. Capturar la evidencia (hash del mensaje y del adjunto, etiquetas, marcas de tiempo) antes de tocar nada.
2. Borrar los mensajes del E2E (o moverlos a una carpeta temporal y vaciarla al terminar la corrida).
3. Quitar las etiquetas creadas para el E2E y desactivar cualquier reenvío que se haya habilitado.
4. Si llegó una factura real ajena al E2E: no procesarla, aislarla, no commitearla y borrarla conforme a la ADR 0007; anotar el incidente.
5. Nunca reenviar el buzón real de la pyme al buzón de prueba.

**Libro de compras**

1. Se usa solo la copia en `rpa/power-automate/out/`; el libro real de la pyme queda fuera del alcance.
2. Al terminar, calcular el hash final, comparar el diff y guardar la copia junto con el resultado y los logs bajo `out/e2e-<RUN_ID>/`.
3. Mantener la copia congelada (solo lectura) hasta que el reporte se firme; después archivarla con el `RUN_ID` o borrarla.
4. Nunca commitearla; nunca "corregirla" a mano si algo no cuadra: primero se investiga, porque es evidencia.
5. Si en el futuro se corre contra el libro real: permiso escrito de la pyme, respaldo antes y después, hash de ambos, y una persona mirando.

---

## Qué no verifiqué

- No ejecuté ninguna prueba, no instalé dependencias y no corrí migraciones contra PostgreSQL.
- No pude comprobar que el sandbox de Hacienda acepte el Mensaje Receptor de un comprobante concreto: requiere credenciales y un caso válido en sandbox.
- No verifiqué el tenant de UiPath (conector de Gmail de Integration Service, cola, robot desatendido) ni que Power Automate for desktop y Excel estén instalados.
- No verifiqué los nombres exactos de los parámetros de la URL de Power Automate: los define Microsoft y el README del repo lo dice explícitamente.
- No inspeccioné XML reales: `evals/wires/cases/` está gitignored y no está en este checkout; no validé firmas, claves ni totales de ningún comprobante.
- No validé el comportamiento del SDK de Hacienda 0.13.0 contra el sandbox ni el bloqueo de IP de 10 minutos.
- No hay código de `/ingest`, reglas R1–R8, MCP, agente, consola, puente ni outbox en el checkout: no pude probar su comportamiento, solo leer el diseño.
- No confirmé el límite real de 50 llamadas MCP diarias del plan Community ni la disponibilidad del conector de Gmail.
- No verificé la existencia del buzón de prueba, del libro de compras ni de la máquina Windows con Power Automate.
