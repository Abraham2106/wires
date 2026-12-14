# 25 · Frontera sandbox/producción de Hacienda

- **Fecha:** 2026-12-13
- **Repo:** `wires`
- **Alcance:** tarea acotada de solo lectura. No se editó código ni configuración; este reporte es el único archivo escrito. Se leyó `wires` completo a nivel de documentación, esquema y paquetes existentes, y se usó como contexto el repo hermano Quimera (que el spec manda reusar).
- **Estado del repo:** diseño. En `wires` todavía no hay cliente de Hacienda ni `fiscal-outbox` implementados; existen documentación, el esquema SQL y dos paquetes (`@wires/core`, `@wires/approval-gate`).

## Contexto

El Mensaje Receptor es un acto en nombre de la pyme: acepta total o parcialmente, o rechaza, una factura ante Hacienda, con las credenciales y la firma de ella. Por eso el proyecto dibuja una frontera deliberada:

- **Sandbox por defecto.** Mientras se desarrolla, toda salida va al ambiente de pruebas de Hacienda. Está escrito en la [decisión 0004](../../docs/wires/adr/0004-salida-hacienda-outbox-sandbox.md) (líneas 11 y 16-17), en el [glosario](../../docs/wires/glosario.md) (líneas 101-105), en el [proceso](../../docs/wires/proceso.md) (líneas 32 y 45) y en el spec (§ "Lo que no se toca sin la pyme").
- **Un solo camino de salida.** Toda comunicación hacia Hacienda pasa por el outbox fiscal transaccional; el agente no habla con Hacienda directamente ([ADR 0004](../../docs/wires/adr/0004-salida-hacienda-outbox-sandbox.md):11; [ADR 0001](../../docs/wires/adr/0001-agente-en-typescript.md):11; spec § "Herramientas de `cuadra-mcp`").
- **Producción es decisión de la pyme.** Enviar en producción requiere una decisión explícita y las credenciales de la pyme ([ADR 0004](../../docs/wires/adr/0004-salida-hacienda-outbox-sandbox.md):11; spec:379-381). "Esa decisión y esa firma son de ella."
- **El ambiente debe verse.** Consecuencia explícita de la ADR 0004 (línea 17): "El ambiente de destino debe ser configuración visible, no un valor por defecto silencioso."

La pregunta de esta tarea es si esa frontera está bien definida en el diseño actual, dónde se puede romper y cómo se prueba del lado seguro.

## Hallazgos

### H1 · La frontera está escrita, pero no está modelada en el dato

La intención se repite en documentos, pero el esquema de `wires` no tiene ninguna columna de ambiente:

- `wires_executions` guarda `paso (hacienda|pad)`, `estado`, `intento`, `respuesta_ref`, `pad_run_id` y timestamps, pero no el ambiente de destino ([001_init.sql](../../packages/wires-core/migrations/001_init.sql):181-206).
- `wires_documents`, `wires_proposals` y `wires_approvals` tampoco lo tienen ([001_init.sql](../../packages/wires-core/migrations/001_init.sql):38-173).
- El hash que ata la aprobación se calcula sobre `documentId`, `version`, `action`, `cuentaContable`, `motivo`, `mensajeReceptorXml` y `filaLibro`: **no incluye el ambiente** ([proposal.ts](../../packages/core/src/schemas/proposal.ts):45-55; [gate.ts](../../packages/approval-gate/src/gate.ts):30-32).
- El evento de auditoría `HACIENDA_RESPONSE` existe, pero su payload es un `record` libre: nada obliga a registrar allí el ambiente ni el endpoint ([audit.ts](../../packages/core/src/schemas/audit.ts):7-19, 31).

Conclusión: hoy el ambiente solo podría vivir en configuración externa. La ADR 0004 pide que sea "visible"; el modelo no lo hace verificable.

### H2 · Una aprobación de sandbox no está atada al destino

Consecuencia directa de H1: si el mismo XML de Mensaje Receptor se genera igual para sandbox y producción (el ambiente lo determina el endpoint, no el XML), una aprobación hecha para sandbox seguiría siendo "válida" después de cambiar la configuración a producción. La compuerta solo compara el hash del contenido ([gate.ts](../../packages/approval-gate/src/gate.ts):160-196); no sabe a dónde va.

Esto es una inferencia de diseño, no un incidente observado: todavía no hay cliente que envíe nada. Pero es exactamente el tipo de "valor por defecto silencioso" que la ADR 0004 quiere evitar.

### H3 · El actor de la aprobación es texto libre, sin identidad

`ApprovalSchema.actor` es `z.string().min(1).max(256)` ([approval.ts](../../packages/core/src/schemas/approval.ts):18) y la base solo exige longitud > 0 ([001_approval_gate.sql](../../packages/approval-gate/migrations/001_approval_gate.sql):10). La compuerta se limita a hacer `trim()` y rechazar vacío ([gate.ts](../../packages/approval-gate/src/gate.ts):131-138).

En sandbox da igual. En producción significa que cualquiera que pueda llamar a `decide()` puede escribir "pyme" como actor, sin prueba de que sea la pyme. No hay rol, tenant, emisor ni vencimiento de la aprobación.

### H4 · El agente está estructuralmente fuera de la frontera (fortaleza)

El spec define las herramientas MCP de `wires-mcp` y cierra: "No hay herramienta para aprobar, ni para mandar a Hacienda, ni para lanzar Power Automate. Eso lo hace el sistema después de que una persona aprueba, y el agente no lo puede saltar porque no tiene cómo" (spec § "Herramientas de `cuadra-mcp`"). La ADR 0001 lo repite (línea 11). Es la mejor defensa existente: el modelo no tiene una capacidad que no existe en su catálogo de herramientas.

### H5 · Las reglas de secretos ya existen, pero no hay bóveda ni transporte en wires

Lo que ya está decidido:

- `.p12` está en `.gitignore` ([.gitignore](../../.gitignore):9).
- Nunca se commitean `.env`, `.p12`, `.pem`, `.key` ni tokens ([ADR 0007](../../docs/wires/adr/0007-datos-reales-gitignored.md):11).
- Los casos reales y sus credenciales viven fuera del repo ([evals/wires/README.md](../../evals/wires/README.md):19, 43-48).
- En UiPath, las credenciales de Gmail y el token de `/ingest` van a assets de Orchestrator, nunca a `project.json`, `Config.xlsx`, argumentos ni logs ([rpa/uipath/CuadraIngesta/README.md](../../rpa/uipath/CuadraIngesta/README.md):107-109).
- Power Automate recibe solo identificadores por URL, nunca credenciales ([rpa/power-automate/RegistrarCompra/README.md](../../rpa/power-automate/RegistrarCompra/README.md):30).

Lo que falta: en `wires`, `fiscal-outbox` está "a crear" ([ADR 0004](../../docs/wires/adr/0004-salida-hacienda-outbox-sandbox.md):11). No hay bóveda, transporte, endpoint ni variable de ambiente definidos. La frontera de credenciales es hoy una convención documental, no un mecanismo.

### H6 · El repo hermano Quimera ya tiene el patrón de "doble llave" que pide esta frontera

Quimera es la fuente de código que el spec manda reusar. Allí:

- Las credenciales fiscales se guardan por ambiente: `environment IN ('sandbox','production')`, y el emisor tiene `active_environment` con **default `sandbox`** ([0003_fob_fiscal_credentials.sql](../../../quimera/packages/fiscal-outbox/drizzle/0003_fob_fiscal_credentials.sql):6, 19-20).
- Promover a producción exige tres condiciones simultáneas: al menos una aceptación previa en sandbox, certificado de producción vigente y confirmación de un ADMIN ([certificate-policy.ts](../../../quimera/packages/fiscal-outbox/src/vault/certificate-policy.ts):26-43; [promote-to-production.ts](../../../quimera/packages/fiscal-outbox/src/config/promote-to-production.ts):21-43; QG-07).
- Para las APIs públicas, el modo por defecto es `fixture`; `live` exige `--mode live`, las herramientas MCP ni siquiera exponen `live`, y el servidor requiere además `QUIMERA_PASSPORT_ALLOW_LIVE=1` ([cr-api-passport/README.md](../../../quimera/packages/cr-api-passport/README.md):25, 62).
- La prueba E2E contra sandbox real no corre por defecto: solo con `HACIENDA_SANDBOX_E2E=1` ([staging-and-hacienda-sandbox.md](../../../quimera/docs/deploy/staging-and-hacienda-sandbox.md):45-53; [hacienda-sandbox.mjs](../../../quimera/scripts/hacienda-sandbox.mjs):3-8).

Ese es el precedente concreto para "sandbox por defecto, opt-in explícito y doble para producción".

### H7 · Qué puede y qué no puede hacer el desarrollador

Del spec (líneas 32, 42, 228 y 379-381), de la ADR 0004 y del runbook se desprende:

| Acción | ¿Puede el desarrollador? | Por qué |
| --- | --- | --- |
| Construir, probar y demostrar contra el simulador loopback | Sí | Es local y determinista; no toca Hacienda. |
| Ingerir XML reales de la pyme con permiso escrito | Sí, solo lectura, fuera del repo | Reglas de datos reales: gitignored y con permiso. |
| Correr pruebas E2E contra sandbox con credenciales de sandbox | Sí, con opt-in explícito | Es el ambiente de pruebas. |
| Preparar la propuesta exacta y el XML del Mensaje Receptor | Sí | El agente solo lee y propone. |
| Aprobar la propuesta en nombre de la pyme | **No** | La aprobación es de una persona de la pyme. |
| Mandar el Mensaje Receptor en producción | **No** | Es decisión de la pyme, con sus credenciales ([spec:379-381]). |
| Firmar con el certificado de producción de la pyme | **No** | "Esa decisión y esa firma son de ella" ([spec:381]). |
| Cargar el PIN o las credenciales de producción de la pyme | **No** sin autorización de la pyme | La bóveda y el p12 son de ella. |
| Promover el ambiente a producción | **No** por sí solo | En Quimera exige ADMIN; acá debe ser la pyme. |
| Escribir en el libro de compras real | Solo lo aprobado, con el diálogo como segundo control | Power Automate está atendido y pide confirmación. |
| Presentar sandbox como aceptación fiscal o certificación | **No** | Los READMEs ya lo advierten; el sandbox no tiene efecto tributario. |

Matiz importante: la firma que se verifica en R2 es la del **emisor** de la factura (documento entrante). La firma del **Mensaje Receptor** saliente es la de la pyme. Son dos firmas distintas y no hay que confundirlas en la documentación ni en el código.

## Riesgos

| # | Riesgo | Evidencia | Severidad |
| --- | --- | --- | --- |
| 1 | Flip de ambiente después de aprobar: la misma aprobación autoriza sandbox y producción | H1, H2 | Alta |
| 2 | Suplantación del actor: "pyme" como texto libre | H3 | Alta |
| 3 | Fuga de p12/PIN/IdP a repo, logs, URL o argumentos | H5 | Alta |
| 4 | Llamada accidental a producción desde una prueba o demo por un default | H1, ADR 0004:17 | Alta |
| 5 | Overclaim: tratar "sandbox aceptado" como aceptación fiscal o certificación | proceso.md:45; READMEs | Media |
| 6 | Certificado vencido o PIN incorrecto en plena salida | Quimera ya evalúa vencimiento a 30 días | Media |
| 7 | 429 / bloqueo de IP de 10 minutos martillando el endpoint | spec:30; runbook.md:72 | Media |
| 8 | Uso de datos reales de la pyme sin permiso escrito | evals README:19, 43-45 | Media |
| 9 | Inconsistencia tras aceptación de Hacienda: la fila del libro no se escribe (PAD cancelado) | runbook "Relanzar Power Automate" | Media |
| 10 | Aprobación sin vencimiento ni separación de funciones: una aprobación vieja sigue valiendo | gate.ts:124-196 | Media |

## Propuestas

### P1 · El ambiente como dato obligatorio y visible (cierra H1)

Agregar `environment` con `CHECK (environment IN ('sandbox','production'))` en la intención del outbox y en `wires_executions` (o una tabla de ejecución fiscal), sin default silencioso en código. Regla: el código de desarrollo y de test **no contiene el host de producción**; se inyecta solo en el despliegue de producción. Al arrancar, si el ambiente no está definido o no se reconoce, fallar cerrado. Registrar el ambiente y el host en el payload de `HACIENDA_RESPONSE`.

### P2 · Atar la aprobación al destino (cierra H2)

Dos opciones, preferible la primera:

1. Incluir `environment` en `ProposalContentSchema` y por lo tanto en el `content_hash`: cambiar de ambiente invalida la aprobación.
2. Mantener el hash como está, pero exigir una aprobación de producción separada, con su propio registro, para la misma propuesta.

En cualquiera de las dos, `ApprovalGate.check()` no debería ser el único chequeo: el ejecutor debe verificar `aprobación.contentHash == hash actual` **y** `aprobación.environment == execution.environment`.

### P3 · Doble llave de producción, con la pyme como segunda llave (cierra H3 y H6)

Modelo tomado de QG-07 de Quimera, adaptado:

1. **Llave técnica:** al menos una ejecución `ACEPTADO` en sandbox para ese emisor y ese tipo de documento.
2. **Llave de credencial:** certificado de producción vigente y cargado en la bóveda por la pyme (no por el desarrollador).
3. **Llave humana:** confirmación autenticada de un usuario ADMIN de la pyme, registrada con actor, fecha, emisor y motivo.
4. **Llave por ejecución:** aprobación de la propuesta exacta por la persona de la pyme, para ese `content_hash` y ese ambiente.

Sin las cuatro, el outbox se niega a encolar en producción. El "doble" del pedido queda así: no alcanza con una variable de entorno; hacen falta la promoción por emisor y la aprobación por ejecución.

### P4 · Bóveda y secretos (cierra H5)

Reusar el patrón de Quimera (`FiscalCredentialVaultPort`) cuando se cree `fiscal-outbox` en wires:

- Credenciales separadas por ambiente; `active_environment` por emisor con default sandbox.
- p12 cifrado, PIN e IdP password nunca en logs, URL, argumentos ni en el repo.
- Chequeo de vencimiento al cargar (Quimera rechaza vencido y avisa si vence en 30 días).
- Redacción obligatoria en cualquier mensaje de error.
- Nunca reutilizar el certificado de producción para pruebas de sandbox.

### P5 · Identidad real en la compuerta

Para producción, `actor` no puede ser texto libre: debe ser un principal autenticado, con tenant, rol y emisor. Agregar a la aprobación (o a una tabla de autorización) `actor_id`, `actor_role`, `issuer_id`, `environment` y `expira_en`. El desarrollador no debe poder aprobar como pyme ni aunque tenga acceso técnico a la consola.

### P6 · Cómo se prueba sin tocar producción

Suite por defecto, 100 % offline:

1. **Simulador loopback** de `factura-ci` (determinista) para el Mensaje Receptor y las respuestas de Hacienda.
2. **Fixtures sintéticos** y Postgres local para reglas, outbox y compuerta.
3. **Pruebas de guardia de producción** (las más importantes):
   - con `HACIENDA_ENVIRONMENT` sin definir → el sistema se niega a arrancar o a enviar;
   - con una aprobación de sandbox → el ejecutor rechaza producción;
   - cambiar el ambiente después de aprobar → `HASH_MISMATCH` o `ENVIRONMENT_MISMATCH`;
   - intentar usar el p12 de producción en test → la bóveda lo rechaza;
   - un test que afirme que el host de producción no está configurado en CI.
4. **Sandbox E2E**, solo con opt-in explícito (por ejemplo `HACIENDA_SANDBOX_E2E=1`) y credenciales de sandbox, nunca en CI por defecto.
5. **Demo**: siempre contra el simulador o sandbox. Nunca un Mensaje Receptor de producción en vivo; si se muestra producción, que sea la pyme haciéndolo, o una vista de solo lectura.

### P7 · Documentar el límite en el producto, no solo en el ADR

Una sección corta "sandbox vs producción" en el runbook y en el README con: qué significa "aceptado" en sandbox (nada fiscal), quién firma, quién decide, qué no puede hacer el desarrollador, y cómo se ve el ambiente activo en la consola. El aviso que ya está en los READMEs de RPA y evals debería estar también donde se muestra el resultado.

## Qué no verifiqué

- Los endpoints/hosts reales de Hacienda para sandbox y producción, el esquema de autenticación (usuario ATV, token IdP, certificado) y si el Mensaje Receptor debe ir firmado con el mismo p12 en sandbox que en producción.
- Cómo se obtienen credenciales de sandbox (certificado de pruebas, cédula de pruebas, cuenta de TRIBU-CR de pruebas) y si la regla R3 (receptor = cédula de la pyme) se puede cumplir en sandbox con la cédula real.
- Si el sandbox tiene los mismos límites de tasa y el mismo bloqueo de IP de 10 minutos que producción.
- Si `@dojocoding/hacienda-sdk` 0.13.0 ofrece selección de ambiente o firma del Mensaje Receptor: no hay `node_modules` instalado y no se instaló nada (la tarea prohíbe instalar).
- Si una aceptación en sandbox tiene algún efecto legal (se asume que ninguno; no se verificó contra una fuente oficial).
- Si Hacienda valida la firma del receptor al recibir el Mensaje Receptor, y qué pasa si el certificado está vencido.
- El estado real de la configuración de Quimera: leí esquema y política de promoción, no un despliegue vivo ni su transporte.
- El lado UiPath/Power Automate, salvo lo que dicen sus READMEs.
- No corrí código ni pruebas: en `wires` no hay implementación del flujo que correr. Todo el análisis es a nivel de diseño, documentación y esquema.
