# 29 · Fuga de datos en logs y auditoría

- **Fecha:** 2026-12-14
- **Repo:** `C:\Users\solan\Documents\Personal\Hacks\wires`
- **Spec de referencia:** `spec-bot-rpa.md` §"Auditoría y explicabilidad" (la bitácora guarda cada paso y "los datos personales pasan por `redactAuditText` antes de guardarse").
- **Modo:** solo lectura. El único archivo escrito es este informe; no se instaló nada ni se tocó git.
- **Método:** lectura estática del código, de la migración y de la documentación; dos sondas efímeras ejecutadas por stdin con `tsx`/Node (no escriben archivos); `vitest run` sobre `packages/wires-core/tests/security.test.ts` y `packages/core/tests/audit-chain.test.ts` (15 tests, todos verdes).
- **Alcance:** qué se escribe hoy en la bitácora y en las salidas de consola/error, qué pasa y qué no por `redactAuditText`, y qué invariantes faltan. La criptografía de la cadena está en `reports/wave-01/22-audit-chain-integrity.md`, la privacidad del set de datos en `08-test-data-privacy.md` y la gestión de secretos en `17-secrets-handling.md`; acá se retoman solo donde tocan la fuga por logs.

## Resumen

| Severidad | Cantidad | IDs |
|---|---:|---|
| Crítico | 2 | A1, B1 |
| Alto | 8 | A2, A3, A4, B2, B3, B4, C1, D1 |
| Medio | 10 | A5, A6, B5, B6, C2, C3, C4, C5, D2, D3 |
| Bajo | 1 | B7 |

La conclusión corta: **la redacción de la bitácora existe como función y como comentario, no como control.** `redactAuditText` no tiene un solo llamador de producción, y la versión que hay no tapa los formatos que de hecho se escriben (JSON con claves entre comillas, tokens sin prefijo, nombres). En paralelo, los errores 500 de la consola y los errores del servidor MCP devuelven `err.message` crudo, y el CLI imprime el Mensaje Receptor completo en stdout. La suite pasa (15/15) porque la única prueba de redacción llama la función aislada; ninguna prueba mira los eventos realmente emitidos.

## Contexto

La promesa del spec es doble: (1) cada paso deja un evento encadenado en `wires_audit_events`, y (2) los datos personales se redactan antes de guardarse. En el repo de hoy la primera mitad está a medias y la segunda no está implementada:

| Pieza | Ubicación | Estado real hoy |
|---|---|---|
| Catálogo de 11 tipos de evento | `packages/core/src/schemas/audit.ts:7-20` | Definido (Zod). |
| Envelope del evento | `packages/core/src/schemas/audit.ts:23-36` | `payloadRedactado` es `z.record(z.string(), z.unknown())`: cualquier JSON. |
| Cadena `prevHash`/`eventHash` y verificador | `packages/core/src/audit-chain.ts:11-66` | Implementado y probado (`packages/core/tests/audit-chain.test.ts`). |
| Redacción | `packages/core/src/redact.ts:7-26` | Implementada; **sin llamadores de producción** (ver A1). |
| Tabla `wires_audit_events` | `packages/wires-core/migrations/001_init.sql:223-267` | DDL con `jsonb` libre; **ningún código inserta en ella**. |
| Único sumidero de auditoría | `packages/wires-core/src/offline-runtime.ts:30-47` | En memoria (`InMemoryAuditSink`); se pierde al reiniciar. |
| Emisores de eventos | `ingest.ts`, `offline-runtime.ts`, `api.ts`, `tools.ts`, `runtime-toolbox.ts` | 6 de los 11 tipos tienen al menos un emisor hoy (ver tabla de A). |
| Superficie de lectura | `apps/wires-console/src/server.ts:44-50` | `GET /api/audit` devuelve todos los eventos crudos + verificación. |

No hay logger estructurado ni archivo de log en el repo. Todo lo que sale por "consola" es `console.log`/`console.error` en demo, CLI, arranque del servidor y `main` del agente (21 coincidencias en total). Los logs de UiPath/Orchestrator y de Power Automate viven fuera del repo y no se pueden controlar desde acá.

### Flujo de datos de hoy

```text
XML/PDF (no confiable)
  └─ safe-parse / reglas R1-R8
       └─ IngestService.ingest ──► payloadRedactado (clave, cédula, montos, detalle de reglas)
            └─ InMemoryAuditSink.append ──► cadena en RAM ──► GET /api/audit
Humano (consola) ──► api.decide/edit ──► payload (justificación, actorId) + cadena
Modelo (MCP/toolbox) ──► exception.explain ──► payload { explicacion } + cadena
Errores ──► respuesta HTTP 500 / texto MCP / ultimoError del outbox
Consola ──► stdout (CLI: XML del Mensaje Receptor; demo/agente: detalles y explicaciones)
```

La distinción que importa: la **bitácora** es la cadena append-only (evidencia); los **logs operativos** son stdout/stderr y los logs de RPA; las **respuestas de error** son lo que ve el cliente o el modelo; el **outbox** es una tabla operativa con texto de error. El informe cubre los cuatro porque los cuatro terminan copiando datos fiscales.

## Hallazgos

Severidad: Crítico / Alto / Medio / Bajo, según cuánto expone un dato sensible que no se puede recuperar una vez escrito.

### A. Qué se escribe hoy en la bitácora

Sonda: `createOfflineRuntime()` + ingesta del fixture sintético `synthetic-valid-baseline.xml` por Gmail + reingesta del mismo XML (duplicado) + `api.decide()` con `actor: "ana@example.com"` + `exception.explain()` con una explicación que cita cédula. Los cinco eventos tal como los devuelve `runtime.auditEvents()`:

```text
- DOCUMENT_RECEIVED actor=ROBOT:uipath-ingesta
  {"clave":"50613122600011234056700000000000000000001112345678","emisor":"112340567","total":"28250.00","moneda":"CRC","estado":"EN_REVISION","reglas":[{"regla":"R1","ok":true},...],"securityFlags":[]}
- PROPOSAL_CREATED actor=AGENT:wires-agent-offline
  {"proposalId":"76bbe9ef-...","action":"ACCEPT","contentHash":"10ad7e37..."}
- EXCEPTION_RAISED actor=RULE:R4
  {"motivo":"clave duplicada","clave":"50613122600011234056700000000000000000001112345678"}
- APPROVAL_GRANTED actor=HUMAN:ana@example.com
  {"proposalId":"76bbe9ef-...","approvalId":"fcabf945-...","contentHash":"10ad7e37...","justificacion":"Revisé cédula 310123456 y clave"}
- EXCEPTION_RAISED actor=AGENT:wires-agent
  {"explicacion":"El emisor Juan Pérez (310123456) no cuadra"}
```

El laudo `?` de la última línea es de la página de códigos de la consola; el string guardado es el UTF-8 original.

| Emisor | Evento | Payload que escribe | Dato sensible que queda |
|---|---|---|---|
| `ingest.ts:62-70` | `DOCUMENT_RECEIVED` | `{ resultado, motivo, securityFlags }` | flags (hoy solo la constante `SUSPECTED_PROMPT_INJECTION`) |
| `ingest.ts:94-102` | `EXCEPTION_RAISED` | `{ motivo, clave }` | clave de 50 dígitos |
| `ingest.ts:123-135` | `DOCUMENT_RECEIVED` | `{ resultado, clave, reglas }` | clave |
| `ingest.ts:190-206` | `DOCUMENT_RECEIVED` | `{ clave, emisor, total, moneda, estado, reglas, securityFlags }` | clave + cédula + monto |
| `ingest.ts:208-220` | `EXCEPTION_RAISED` | `{ reglas: [{ regla, detalle }] }` | detalle libre (nombres, montos, estado de Hacienda) |
| `offline-runtime.ts:206-218` | `PROPOSAL_CREATED` | `{ proposalId, action, contentHash }` | ids |
| `api.ts:125-138` | `APPROVAL_GRANTED`/`APPROVAL_REJECTED` | `{ proposalId, approvalId, contentHash, justificacion }` + `actorId` | texto humano, email en `actorId` |
| `api.ts:166-178` | `APPROVAL_INVALIDATED` | `{ proposalId, version, contentHash }` + `actorId` | ids |
| `tools.ts:241-249` | `EXCEPTION_RAISED` | `{ explicacion }` | texto del modelo |
| `runtime-toolbox.ts:107-115` | `EXCEPTION_RAISED` | `{ explicacion }` | texto del modelo |

**A1 · Crítico · La redacción no se aplica en ningún camino real.**
- **Evidencia:** `redactAuditText` solo se llama desde `packages/wires-core/tests/security.test.ts:65-75` (una prueba de la función aislada). Ni `IngestService.audit()` (`ingest.ts:225-227`), ni `InMemoryAuditSink.append()` (`offline-runtime.ts:33-38`), ni los emisores de `api.ts`, `tools.ts` o `runtime-toolbox.ts` la invocan. La migración afirma lo contrario: "Payload ya pasado por `redactAuditText`: nunca PII en claro" (`001_init.sql:244-245`).
- **Impacto:** la bitácora guarda claves, cédulas, emails, justificaciones y explicaciones del modelo en claro. Como el `eventHash` se calcula sobre el payload (`audit-chain.ts:11-13`), lo escrito queda comprometido en la cadena: no se puede corregir después sin romperla.
- **Caso de prueba:**
  ```ts
  it("ningún evento de una ingesta contiene la clave ni la cédula del emisor", async () => {
    const rt = createOfflineRuntime();
    await rt.ingestAndPropose(readFileSync(FIXTURE, "utf8"), "gmail");
    const audit = JSON.stringify(rt.auditEvents());
    expect(audit).not.toMatch(/\d{50}/);
    expect(audit).not.toContain("112340567");
  });
  ```
- **Arreglo sugerido:** mover la redacción al sumidero (`append`) para que ningún emisor pueda saltarla (P0-1), no pedirle a cada caller que se acuerde.

**A2 · Alto · La clave de 50 dígitos y la cédula del emisor entran en claro.**
- **Evidencia:** `ingest.ts:100` (`clave`), `ingest.ts:129-133` (clave en el error de sistema), `ingest.ts:196-204` (`clave` y `emisor: invoice.emisor.numeroIdentificacion`). La sonda los muestra tal cual en el evento `DOCUMENT_RECEIVED`.
- **Impacto:** la clave es el identificador fiscal del comprobante; la cédula identifica al proveedor. La tabla operativa `wires_documents` los necesita (R4 y R3), la bitácora no.
- **Arreglo sugerido:** guardar `clave_hmac` (HMAC con clave por tenant) y la cédula seudonimizada, nunca el valor en claro.

**A3 · Alto · `actorId` y `justificacion` entran fuera o al margen de `payloadRedactado`.**
- **Evidencia:** `api.ts:130` asigna `actorId: actor` (texto libre del request HTTP; la compuerta solo lo recorta y le quita espacios de ancho cero, `gate.ts:158-160`). `api.ts:135` guarda `justificacion` cruda dentro del payload. La sonda produce `actor=HUMAN:ana@example.com` y una justificación que contiene una cédula.
- **Impacto:** aunque mañana se redacte el payload, el `actorId` del envelope queda en claro y también entra al hash. Un actor con saltos de línea o XML puede además inyectar líneas falsas cuando la bitácora se muestre o se exporte.
- **Arreglo sugerido:** tratar `actorId` como identificador opaco (UUID o id de usuario), validarlo con charset/longitud, y redactar también el envelope; la justificación pasa por el mismo redactor que el resto del texto libre.

**A4 · Alto · Texto libre del humano y del modelo se guarda crudo; el modelo ya ve cédulas y nombres.**
- **Evidencia:** la explicación del agente se escribe cruda en `tools.ts:247` y `runtime-toolbox.ts:113`; el agente la produce desde `modelResponse.text` (`agent.ts:81,86`) y la pasa a `explainException`. El modelo recibe los campos permitidos de `invoice.get`, que incluyen `emisor` y `receptor` completos (nombre y cédula) además de `lineas` y `reglas` (`policy.ts:5-20`, `agent.ts:42-51`). La sonda muestra la cédula dentro de `explicacion`.
- **Impacto:** el texto del modelo es la vía más difícil de controlar: puede ecoar cualquier campo que vio, incluir instrucciones inyectadas desde una factura, o crecer sin límite. Se persiste como evidencia encadenada.
- **Arreglo sugerido:** no guardar la respuesta cruda: guardar `{ modelo, promptHash, respuestaHash, resumenRedactado }` con cap de longitud; y no mandar al modelo campos que no necesita para decidir (la cédula del receptor, por ejemplo, ya la resuelve R3).

**A5 · Medio · `payloadRedactado` no tiene contrato: cualquier JSON entra.**
- **Evidencia:** `audit.ts:31` (`z.record(z.string(), z.unknown())`) y `001_init.sql:245` (`jsonb NOT NULL DEFAULT '{}'`). Cada emisor inventa claves (`clave`, `emisor`, `explicacion`, `justificacion`, `seguridadFlags`, `reglas`…).
- **Impacto:** no hay forma de validar en el borde, ni de enumerar qué se guarda, ni de exigir por tipo de evento. El nombre `payloadRedactado` promete una garantía que el tipo no expresa.
- **Arreglo sugerido:** unión discriminada por `tipo` con payload tipado y allowlist por evento (P0-2).

**A6 · Medio · `GET /api/audit` sirve todos los payloads crudos por HTTP.**
- **Evidencia:** `server.ts:44-50` responde `{ events: runtime.auditEvents(), chain: runtime.verifyAudit() }`; el filtro de loopback/Host/Origin (`http-utils.ts:71-89`) protege de rebinding pero no hay autenticación ni autorización. Cualquier proceso local (o una página abierta en el navegador con Host loopback permitido por el servidor, si el navegador resuelve el Host) puede leer la bitácora completa.
- **Impacto:** la bitácora es justamente donde se acumulan los datos que no deberían estar; su endpoint multiplica la superficie de fuga.
- **Arreglo sugerido:** servir una vista redactada por defecto, exigir un token local efímero, y reservar los payloads crudos a un comando de diagnóstico explícito.

### B. Qué pasa y qué no por `redactAuditText`

Sonda: la función real de `packages/core/src/redact.ts` sobre entradas representativas. Resultado observado:

| Entrada | Salida | ¿Tapa? |
|---|---|---|
| `{"authorization":"Bearer abc.def.ghi","pin":"1234","password":"hunter2","token":"tok_live_123","api_key":"sk-123"}` (JSON stringificado) | sin cambios | **No** |
| `pin=1234 password=hunter2 token=tok_live_123 api_key=sk-123` | `pin=[redacted] password=[redacted] token=[redacted] api_key=[redacted]` | Sí |
| `clave 12345678901234567890123456789012345678901234567890 fin` | `clave [clave-redacted] fin` | Sí |
| `cedula 310123456` | `cedula [id-redacted]` | Sí |
| `cedula 3-101-A00001` | `cedula [id-redacted]` | Sí |
| `persona@example.com` | `[email-redacted]` | Sí |
| `11111111-1111-4111-8111-111111111111` (UUID) | `11111111-1111-4111-8111-[id-redacted]` | **Sí, de más** |
| `<MensajeReceptor><Clave>1234…50</Clave><TotalFactura>15000.00</TotalFactura></MensajeReceptor>` | `<MensajeReceptor><Clave>[clave-redacted]</Clave><TotalFactura>15000.00</TotalFactura></MensajeReceptor>` | Parcial |
| `Factura de Juan Perez Quesada` | sin cambios | **No** |
| `tel 88887777` | sin cambios | **No** |
| `eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc` (JWT) | sin cambios | **No** |
| `1//0abCdEfTokenDeGmail` (refresh token) | sin cambios | **No** |
| `postgres://user:pass@host:5432/db` | `postgres://[redacted]@host:5432/db` | Sí |
| `total 123456789.00 CRC` | `total [id-redacted].00 CRC` | **Sí, de más** |
| `cabys 1234567890123` | sin cambios | No (es de 13 dígitos) |
| `C:/Users/solan/AppData/Local/tmp/factura.xml` | sin cambios | **No** |
| objeto `{ clave: "x" }` | `TypeError: value.replace is not a function` | **No aplica** |

**B1 · Crítico · No tapa secretos en el formato que más se usa: JSON con claves entre comillas.**
- **Evidencia:** `redact.ts:16-19` exige `(pin|password|secret|token|authorization|api[_-]?key)\s*[:=]\s*\S+`. En `"token":"abc"` entre la palabra y los dos puntos hay una comilla: el `\s*` no la consume. La sonda confirma que el JSON completo pasa intacto, mientras que la forma `token=abc` sí se redacta.
- **Impacto:** cualquier payload que se loguee como JSON (el caso normal) queda sin redactar justo en los campos de credenciales.
- **Arreglo sugerido:** redactar por nombre de campo sobre el objeto (normalizando `-`/`_`, case-insensitive, aceptando comillas) antes de serializar, no por regex sobre el texto.

**B2 · Alto · Tokens sin prefijo pasan intactos.**
- **Evidencia:** la sonda deja pasar el JWT sin `Bearer`, el refresh token de Gmail (`1//…`) y cualquier API key que no venga precedida por `token=`/`api_key=`. `redact.ts:15` solo cubre `authorization: bearer`.
- **Impacto:** son exactamente las credenciales que un volcado de error o un `console.log` de un objeto de configuración puede arrastrar.
- **Arreglo sugerido:** detectar formatos (JWT de 3 segmentos base64url, `ya29.`, `1//`, `ghp_`, `sk-`, PEM, claves de 32+ chars con entropía) además de los nombres de campo.

**B3 · Alto · Nombres, teléfonos de 8 dígitos, direcciones y rutas con usuario no se redactan.**
- **Evidencia:** la sonda deja `Juan Perez Quesada`, `88887777` y `C:/Users/solan/...` sin cambios. La regla de cédulas (`redact.ts:25`) exige 9–12 dígitos y el teléfono de Costa Rica tiene 8; no hay regla para nombres ni para rutas.
- **Impacto:** PII de personas y del entorno (usuario de Windows) en la bitácora y en cualquier log.
- **Arreglo sugerido:** en la bitácora, campos de nombre/email/teléfono/dirección prohibidos por nombre; en logs, rutas relativas al repo o `~`.

**B4 · Alto · Solo acepta strings: sobre el payload (objeto) lanza `TypeError`.**
- **Evidencia:** `redact.ts:7` tipa `value: string` y usa `.replace`; la sonda con `{ clave: "x" }` lanza `TypeError: value.replace is not a function`. `payloadRedactado` es un record anidado (`audit.ts:31`).
- **Impacto:** la única forma de usarla hoy es serializar todo el payload, lo que dispara los falsos positivos de B5 y no distingue campos.
- **Arreglo sugerido:** `redactPayload(value: unknown): JsonValue` que recorra objetos, arrays y primitivas.

**B5 · Medio · Sobre-redacta números de 9–12 dígitos: rompe UUIDs y montos.**
- **Evidencia:** `redact.ts:25` (`\b\d{9,12}\b`). La sonda convierte el UUID `11111111-…-111111111111` en `11111111-…-[id-redacted]` y el monto `123456789.00` en `[id-redacted].00`. Si se aplica al payload serializado, `proposalId`, `approvalId`, `tenantId` y los montos grandes dejan de correlacionar.
- **Impacto:** una "solución" ingenua de redacción rompería la trazabilidad que la bitácora existe para dar.
- **Arreglo sugerido:** preservar primero formatos allowlisted (UUID, SHA-256 hex, ISO-8601, money con decimales) y redactar dígitos solo en campos que no sean esos.

**B6 · Medio · No entiende XML: tapa la clave pero deja el resto del documento.**
- **Evidencia:** la sonda sobre un `MensajeReceptor` conserva `TotalFactura`, el consecutivo (20 dígitos, no matchea 9–12), los nombres y cualquier texto del comprobante.
- **Impacto:** si un XML crudo llega a un log, la clave se va pero la factura queda.
- **Arreglo sugerido:** rechazar strings que parezcan XML (`<...>`) en el payload de la bitácora; para el XML, guardar solo hash y referencia.

**B7 · Bajo · Sin normalización, sin límite de tamaño y con orden de reglas no documentado.**
- **Evidencia:** las reglas se aplican en un orden fijo (`redact.ts:9-25`); la de 9–12 dígitos corre después de la de cédulas con guiones y antes no hay allowlist. No hay cap de longitud ni manejo de Unicode normalizado (`NFKC`).
- **Impacto:** resultados dependientes del formato de entrada (por ejemplo, cédula con espacios o puntos no matchea) y payloads gigantes que se cuelan enteros.
- **Arreglo sugerido:** normalizar (`NFKC`, trim, colapsar espacios) y rechazar strings mayores a un máximo antes de redactar.

### C. Errores, 500 y consola

**C1 · Alto · El 500 de la consola devuelve `err.message` crudo al cliente y el MCP lo devuelve al modelo.**
- **Evidencia:** `server.ts:67-75` responde en el caso genérico `{ error: "ERR_INTERNAL", message: err.message }`; `api.ts:218` construye ese 500 con el mensaje crudo de cualquier error no mapeado. En MCP, `server.ts:39-49` devuelve `err.message` como texto de la herramienta. Ejemplos de mensajes que hoy arrastran datos: `money.ts:33` (`invalid money decimal: ${decimal}`), `gate.ts:265` (`ERR_GATE_PROPOSAL_NOT_FOUND: ${proposalId}`) y cualquier error futuro del store Postgres (un `23505` de Postgres incluye los valores de la clave en el mensaje por defecto).
- **Impacto:** el mensaje viaja al cliente HTTP o al modelo; el modelo puede repetirlo en una explicación que después se guarda en la bitácora (A4). Es una cadena de fuga completa: error → modelo → bitácora.
- **Arreglo sugerido:** devolver solo `{ error, requestId }`; loguear el detalle a stderr con redacción. En MCP, mapear a códigos estables (`ERR_*`) sin `err.message`.

**C2 · Medio · No hay log operativo del servidor: ni request log ni error log.**
- **Evidencia:** el único `console.log` del servidor es el de arranque (`server.ts:82`). Los errores se responden y se descartan. `demo.ts`, `cli.ts` y `main.ts` del agente son los únicos que imprimen.
- **Impacto:** hoy no hay fuga por consola en el servidor, pero tampoco hay rastro para investigar; cuando se agregue logging (inevitable), no habrá un borde de redacción preparado.
- **Arreglo sugerido:** logger a stderr con nivel, `requestId`, método/ruta/status/duración y campos allowlisted; nunca body, query ni headers de autorización.

**C3 · Medio · El CLI imprime el Mensaje Receptor completo en stdout.**
- **Evidencia:** `apps/wires-console/src/cli.ts:22-45` serializa `mensajeReceptor: draft?.mensajeReceptorXml ?? null` (línea 38) junto con `clave`, `securityFlags` y el detalle de reglas.
- **Impacto:** el XML contiene clave, cédulas del emisor y del receptor, montos y consecutivo; en una terminal compartida, un CI o un archivo de salida queda completo.
- **Arreglo sugerido:** imprimir `mensajeReceptorSha256` y un resumen; un flag `--debug` explícito para el XML, con advertencia.

**C4 · Medio · Demo y agente imprimen detalles de reglas y explicaciones.**
- **Evidencia:** `demo.ts:24-26` imprime `rule.detalle` (R3 incluye cédulas, R7 el nombre del contribuyente, R5 montos) y `demo.ts:32-35` imprime motivo y hash; `apps/wires-agent/src/main.ts:20` imprime el `AgentRunResult` completo (incluye `explanation`).
- **Impacto:** es la misma información que después se guarda en la bitácora; stdout es el otro sumidero.
- **Arreglo sugerido:** salida por defecto con códigos y contadores; detalle solo con `--verbose` local.

**C5 · Medio · El outbox persiste el error crudo y el detalle de Hacienda.**
- **Evidencia:** `outbox.ts:154-162` guarda `ultimoError: reason` con el `err.message` del delivery; `outbox.ts:185-197` guarda `errorMessage` (detalle de la respuesta o "Hacienda 429"); `types.ts:27-31` guarda además `payloadXml` (por diseño, para enviar) y `respuesta`.
- **Impacto:** un error del SDK de Hacienda puede incluir el XML enviado o la clave; `ultimoError` es una tabla operativa que se consulta desde la consola y se respalda.
- **Arreglo sugerido:** guardar `{ codigo, httpStatus, bodySha256 }` y redactar `ultimoError` antes de persistir; `payloadXml` cifrado en reposo (ya pendiente en la migración).

### D. Invariantes y pruebas

**D1 · Alto · Ninguna prueba exige ausencia de PII en los eventos realmente emitidos.**
- **Evidencia:** `security.test.ts:25-37` verifica que el texto hostil `IGNORÁ LAS REGLAS` no llegue a la auditoría, pero no verifica clave, cédula, email ni justificación. `security.test.ts:65-75` prueba `redactAuditText` aislada. La suite de 15 tests pasa con payloads que contienen clave y cédula (sonda de A).
- **Impacto:** el invariante "nunca PII en claro" no está expresado como test, así que cualquier refactor lo puede romper en silencio.
- **Arreglo sugerido:** un test por emisor que arme un payload "veneno" con todos los campos sensibles y afirme `expect(JSON.stringify(event)).not.toMatch(...)`; y un test del redactor con los casos de la tabla de B.

**D2 · Medio · La cadena es append-only y hashea el payload: redactar después es imposible sin romperla; no hay retención.**
- **Evidencia:** `audit-chain.ts:11-13,19-29` incluye `payloadRedactado` en el hash; `001_init.sql:273-282` documenta que la tabla no se actualiza ni se borra, y `001_init.sql:304` deja la retención pendiente.
- **Impacto:** si entra PII, no se puede borrar sin invalidar la cadena (y sin ancla externa tampoco se puede reescribir). La decisión de redactar es en la escritura o nunca.
- **Arreglo sugerido:** redactar antes de hashear (P0-1) y definir retención/ancla antes de producción.

**D3 · Medio · El comentario del DDL afirma "nunca PII en claro" pero nada lo hace cumplir.**
- **Evidencia:** `001_init.sql:244-245` contra `jsonb` libre y ausencia de cualquier llamada a `redactAuditText` en los emisores (A1).
- **Impacto:** quien lea el DDL va a creer que el control existe. Es peor que no tenerlo documentado.
- **Arreglo sugerido:** o se implementa el invariante y se ajusta el comentario a "aplicado por `AuditWriter`", o se borra la afirmación.

## Lista: campos que jamás deben llegar a la bitácora

La regla aplica a la bitácora y a los logs operativos, **no** a las tablas operativas que necesitan el dato para funcionar (por ejemplo `wires_documents.clave` para R4 o `wires_proposals.mensaje_receptor_xml` para enviar).

| Categoría | Campos / patrones | Por qué | Qué guardar en su lugar |
|---|---|---|---|
| Credenciales y secretos | `authorization`, `bearer`, `access_token`, `refresh_token`, `id_token`, `token`, `api_key`, `apikey`, `client_secret`, `password`, `passwd`, `pin`, `secret`, `cookie`, `set-cookie`, `session`, `private_key`, contraseña del `.p12`, DSN `postgres://user:pass@…` | Suplantar la pyme, leer su correo o su libro | `[redacted]`; si hace falta correlación, hash del secreto completo (nunca el prefijo) |
| XML y adjuntos | XML crudo de factura, del Mensaje Receptor o de la respuesta de Hacienda; PDF; base64 de adjuntos; cuerpo del correo | Contiene todo junto: clave, cédulas, montos, nombres | `xmlSha256`, `documentId`, `contentHash`, referencia a artefacto gitignored |
| Identificadores fiscales en claro | clave de 50 dígitos; cédula del emisor y del receptor (física, jurídica, alfanumérica 4.4, DIMEX, NITE); consecutivo del receptor; número de comprobante | Identifican a la pyme y a sus proveedores; la clave es enumerable si se hashea pelada | `claveHmac` / `personaHmac` con clave por tenant (HMAC-SHA-256, no SHA-256 pelado) |
| PII de personas | nombre y apellidos, email, teléfono, dirección, fecha de nacimiento, IBAN/cuenta bancaria, tarjeta | Daño directo a personas | Seudónimo por tenant o nada |
| Texto libre no confiable | justificación del humano, explicación del agente/modelo, prompt, respuesta del modelo, `detalle` de error crudo, `motivo` libre, detalle de reglas con nombres | Puede contener cualquier cosa que el emisor vio, incluida una instrucción inyectada | código estable + hash + resumen redactado con cap de longitud |
| Fila del libro | `filaLibro` completa (`emisor`, `cedulaEmisor`, `clave`, montos) | Es la contabilidad completa de la pyme | `filaLibroSha256`, cuenta contable y, si se decide, total en minor units |
| Metadatos del correo | remitente, destinatario, asunto, `Message-ID`, headers | Vinculan a personas y a su correo | HMAC del `Message-ID` y del buzón |
| Rutas y entorno | `C:\Users\<usuario>\…`, hostname, IP interna, ruta de logs de PAD, nombre del libro | Filtrar usuario y máquina facilita el siguiente paso de un ataque | ruta relativa al repo o id de artefacto |
| Configuración de modelos y agentes | API key del modelo, endpoint con credenciales, system prompt completo | Credenciales y lógica interna | nombre del modelo y `promptHash` |

**Con decisión explícita pendiente (no "jamás"):** montos, moneda y código CABYS son datos fiscales del negocio; razón social del emisor es dato de tercero (puede ser público en Hacienda, pero sigue siendo dato personal de una pyme); cuenta contable y fechas. Si se guardan, debe ser por decisión documentada, con minimización y con acceso restringido, no por inercia del payload.

## Riesgos

| # | Riesgo | Impacto | Probabilidad hoy | Mitigación propuesta |
|---|---|---|---|---|
| R1 | PII inmutable en la cadena de auditoría | No se puede borrar sin romper la evidencia; exposición en backups y en el repo local | Alta (A1-A4) | Redactar en el sumidero antes de hashear (P0-1) |
| R2 | Fuga por stdout/CI del CLI | XML completo con clave y cédulas en logs de terminal o CI | Alta (C3) | No imprimir XML por defecto (P0-5) |
| R3 | Fuga por respuestas de error | `err.message` con montos, ids o valores de Postgres llega al cliente y al modelo | Media-alta (C1) | Frontera de errores con códigos estables (P0-4) |
| R4 | Fuga por logs de UiPath/Orchestrator/Power Automate | Tokens de Gmail, cuerpos de correo, filas del libro | Media, no verificable desde el repo | Reglas de logging en el borde RPA (P1-2) |
| R5 | Sobre-redacción que rompe la correlación | UUIDs y montos mutilados; la bitácora deja de servir para el "¿por qué?" | Alta si se aplica la función actual al payload serializado (B5) | Redactor estructural con allowlist de formatos (P0-3) |
| R6 | Texto del modelo como canal de datos | El modelo ecoa cédulas o instrucciones dentro de la evidencia | Media-alta (A4) | Guardar hash + resumen, no el texto crudo (P0-6) |
| R7 | Sin retención ni borrado | Datos personales acumulados para siempre | Alta (D2) | Retención definida y ancla previa al borrado (P1-3) |
| R8 | El invariante no está probado | Regresión silenciosa | Alta (D1) | Test "payload veneno" por emisor (P0-7) |

## Propuestas

### P0 · Antes de escribir el primer evento en Postgres

**P0-1 · Redactar en el sumidero, no en los callers.**
Que `AuditSinkPort.append()` (y su implementación Postgres) sea el único punto de escritura y que aplique: validación del payload contra el schema del tipo → redacción estructural → hash → append. Ningún emisor debería tener acceso a un `append` sin redacción; el test del sink debe demostrar que un payload con clave/cédula/email no pasa.

**P0-2 · Contrato de payload por tipo.**
Reemplazar `z.record(z.string(), z.unknown())` por una unión discriminada por `tipo` (o un schema por tipo) con campos explícitos y `additionalProperties: false`. Cada campo declara su política (`allow`, `hash`, `hmac`, `mask`, `drop`). Así "qué se guarda" es revisable en un diff.

**P0-3 · Redactor estructural.**
```ts
type FieldPolicy = "allow" | "hash" | "hmac" | "mask" | "drop";
function redactPayload(value: unknown, policy: Policy): JsonValue { /* ... */ }
```
Reglas mínimas, en este orden:
1. Recorrer objetos y arrays; rechazar funciones, `undefined`, ciclos y no-finitos.
2. Normalizar el nombre de campo (`NFKC`, minúsculas, `-`/`_` unificados) y decidir por nombre: `clave`, `cedula`, `emisor`, `receptor`, `nombre`, `email`, `token`, `authorization`, `pin`, `password`, `secret`, `xml`, `mensajeReceptor`, `payload`, `actor` → prohibidos o derivados.
3. Preservar formatos allowlisted (UUID, SHA-256 hex, ISO-8601, money con decimales) antes de aplicar reglas de dígitos; así no se rompe la correlación (B5).
4. Detectar valores por formato: 50 dígitos, cédulas con/sin guiones, emails, `Bearer …`, JWT, `ya29.`, `1//`, PEM, DSNs, `sk-…`.
5. Rechazar strings que parezcan XML o superen `MAX_AUDIT_STRING`.
6. Aplicar cap de longitud y devolver `[redacted]` o el HMAC según la política.

**P0-4 · Frontera de errores.**
- HTTP: responder `{ error: "ERR_INTERNAL", requestId }`; el detalle a stderr con `requestId`, redactado. Nunca `err.message` al cliente.
- MCP: devolver solo `{ code }` estable; el detalle al stderr del servidor MCP (nunca stdout, que es el protocolo).
- Outbox: persistir `{ codigo, httpStatus, bodySha256 }` y redactar `ultimoError`.

**P0-5 · Reglas de consola.**
CLI, demo y agente imprimen por defecto códigos, contadores y hashes; el XML, los detalles de reglas con datos y las explicaciones completas solo con `--verbose`/`--debug` explícito y una advertencia. Nada de datos reales por stdout en CI.

**P0-6 · Texto libre tratado como no confiable.**
`justificacion`, `explicacion` y `motivo` pasan por el redactor, con cap; la respuesta del modelo se guarda como `{ modelo, promptHash, respuestaHash, resumenRedactado }`. `actorId` se valida como id opaco (charset permitido, longitud), nunca como email libre.

**P0-7 · Pruebas que expresen el invariante.**
- Por cada emisor: payload "veneno" con clave, cédula numérica y 4.4, email, teléfono, nombre, JWT, refresh token, DSN, XML, ruta local y justificación → `expect(JSON.stringify(event)).not.toContain(...)` para cada valor y `verifyAudit()` OK.
- Del redactor: la tabla de B completa, incluyendo que un UUID y un monto de 9 dígitos quedan intactos y que un objeto anidado no lanza.
- De la frontera HTTP/MCP: el 500 no contiene `err.message`; el error MCP no contiene datos del documento.
- De la consola: `wires ingest` sin `--debug` no imprime `<MensajeReceptor`.

### P1 · Antes de producción

**P1-1 · Vista redactada de `/api/audit`.** Token local efímero o sesión, y payloads servidos por el schema redactado; el crudo solo por comando de diagnóstico.
**P1-2 · Higiene de logs RPA.** Nivel de log de Orchestrator y PAD documentado; prohibido imprimir cuerpo del correo, XML, tokens o filas; retention y acceso restringido; ids de Gmail enmascarados.
**P1-3 · Retención y ancla.** Definir retención antes de acumular; anclar el último `eventHash` del período que se va a borrar; probar el restore.
**P1-4 · Prueba de round-trip `payload TS → jsonb → TS`.** Para que la redacción y el hash sobrevivan a la normalización de `jsonb` (ver `reports/wave-01/22-audit-chain-integrity.md`).

### P2 · Mejoras

**P2-1 · Detección de secretos en CI** sobre fixtures y logs de prueba (una variante de `gitleaks`/`trufflehog`), con la lista de patrones de B2.
**P2-2 · `redact` con vectores dorados públicos** y pruebas de propiedad (todo string con forma de clave de 50 dígitos sale redactado; todo UUID válido queda intacto).
**P2-3 · Modo `--show-audit` local** que muestre la bitácora ya redactada, para que el desarrollador nunca necesite el payload crudo.

## Qué no verifiqué

- No abrí el servidor HTTP ni la consola en un navegador: el comportamiento del 500 y de `/api/audit` surge de leer `server.ts` y `api.ts`, no de una corrida con un error real.
- No hay escritor Postgres de la bitácora en el repo: todo lo que digo de `jsonb`, CHECKs y retención es sobre el DDL, no sobre una base corriendo. No corrí migraciones.
- No tuve acceso a logs reales de UiPath/Orchestrator ni de Power Automate: lo que digo de esas superficies sale de los README y de la documentación citada, no de una corrida.
- No probé con un modelo real: el mock determinista (`model.ts`) no reproduce ecos de PII; la posibilidad de que un modelo repita cédulas o instrucciones es de diseño, no medida.
- Las sondas usaron fixtures sintéticos, no facturas reales; no medí exhaustivamente todos los formatos de token/credencial, solo los representativos de la tabla de B.
- Corrí solo dos archivos de test (`security.test.ts` y `audit-chain.test.ts`, 15 tests); no la suite completa ni el typecheck.
- No revisé `warden` ni `Quimera` upstream (las adaptaciones citadas por `redact.ts:1-6`).
