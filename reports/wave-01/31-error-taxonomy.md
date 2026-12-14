# 31 · Taxonomía de errores: negocio, sistema, seguridad y configuración

- **Fecha:** 2026-12-13
- **Repo:** `wires`
- **Alcance:** tarea acotada de solo lectura. No se editó código ni configuración; este reporte es el único archivo escrito. Se leyeron el spec (`C:\Users\solan\Downloads\spec-bot-rpa.md`), la documentación de `docs/wires/`, la migración `packages/wires-core/migrations/001_init.sql` y el código de `packages/` y `apps/` citado abajo.
- **Estado del repo:** implementación parcial. Existen ingesta y reglas en `packages/wires-core/src/`, la compuerta en `packages/approval-gate`, y las apps `wires-console`, `wires-mcp`, `wires-agent` y `wires-pad-bridge`. **No existe** el endpoint HTTP `POST /ingest` (la consola solo sirve `/api/documents`, `/api/audit`, decisión y edición), ni el outbox fiscal, ni adaptadores reales de Hacienda, Gmail o Power Automate: los puertos son los dobles offline de `offline-runtime.ts`.

## Contexto

Un error en este sistema no es solo un mensaje: decide **si se reintenta, quién actúa, qué estado queda, si el elemento de cola se cierra, qué se audita y qué métrica cuenta**. El spec lo dice explícitamente: "Excepciones de negocio y de sistema van separadas, como en el REFramework de UiPath: una regla fallida es excepción de negocio y no se reintenta; una caída de Gmail, un 429 de Hacienda o Power Automate cerrado son excepciones de sistema y se reintentan con límite" (spec:103). El runbook repite la división (`docs/wires/runbook.md:3-6`) y la tabla de excepciones del spec la ejemplifica (spec:269-283).

Sin embargo, hay **cuatro clases reales** y solo dos casilleros en REFramework:

| Clase | Pregunta que responde | ¿Se reintenta? | Quién decide |
| --- | --- | --- | --- |
| **Negocio** | ¿El documento o la regla dicen que esta factura no se puede procesar así? | **No** | Una persona confirma o decide |
| **Sistema** | ¿Un componente técnico falló de forma transitoria? | **Sí, con límite** (salvo excepciones) | El robot; si se agota, una persona |
| **Seguridad** | ¿El contenido intentó manipular al agente o al parser, o se saltó un control? | **No** | Alerta + revisión humana; nunca automática |
| **Configuración** | ¿Falta un dato, credencial, ruta o ambiente para poder operar? | **No hasta corregir** | El operador que configura |

Seguridad y configuración no son subcasos cómodos de las otras dos: una cuarentena por XXE no es un "documento de negocio rechazado", y una cédula de pyme mal configurada no es una factura inválida. La taxonomía tiene que conservar esa diferencia **aunque la cola de UiPath solo tenga `Business Exception` y `System Exception`**: el mapeo a la cola puede ser de dos valores, pero el código y el motivo persistido no.

El objetivo de este reporte es inventariar lo que existe, señalar dónde la clasificación se pierde y proponer un contrato mínimo que una negocio, sistema, seguridad y configuración distinga de punta a punta: regla → estado del documento → estado de la cola → ejecución → auditoría → métrica.

## Hallazgos

### H1 · La clase de error no existe en el modelo: `ok=false` mezcla todo

`RuleResult` es `{ regla, ok, detalle }` (`packages/wires-core/src/rules/types.ts:7-11`). No hay `clase`, `codigo` ni `reintentable`. `IngestService` calcula `blocking` como toda regla en rojo salvo R3 y R4 (`packages/wires-core/src/ingest.ts:111-124`) y, si hay alguna, fija `estado = "EXCEPCION"` sin distinguir si fue una firma inválida, un emisor inactivo, un 429 de Hacienda o el padrón caído. Aguas abajo, `buildProposalDraft` también trata todo rojo como decisión de negocio (`packages/wires-core/src/proposal-builder.ts:107-127`).

Consecuencia: la regla "negocio no se reintenta" y la regla "sistema se reintenta" no se pueden cumplir porque el dato que las distingue no se guarda.

### H2 · Una caída de Hacienda o del padrón entra como excepción de negocio (o revienta la ingesta)

`evaluateR6` llama al puerto sin `try/catch` y convierte cualquier estado distinto de `aceptada` en `ok=false` (`packages/wires-core/src/rules/r6-hacienda-status.ts:4-10`). `HaciendaEstado` incluye `error` (`packages/wires-core/src/ports.ts:12`), así que un fallo técnico del upstream puede volver como "regla R6 rota" y terminar en `EXCEPCION` de negocio. `evaluateR7` hace lo mismo con el padrón: `null` (no encontrado) y una caída de red no se distinguen (`r7-emisor.ts:4-17`, `ports.ts:18-21`).

Si el puerto **lanza** (timeout, 429, circuito abierto), `evaluateAllRules` no atrapa (`rules/index.ts:26-32`) y la excepción sube por `ingest()` (no hay `try/catch` alrededor de las reglas, solo alrededor del parser, `ingest.ts:52-54`): no se guarda documento, no se cierra la cola con una clase y el llamador recibe un 500 genérico. Es el mismo problema por dos caminos opuestos: **el sistema se disfraza de negocio o de bug interno**.

`no_encontrada` agrava la ambigüedad: puede ser una factura aún no publicada por el emisor (transitorio, no debería rechazarse) o una clave equivocada (negocio). Hoy cae en el mismo `ok=false`.

### H3 · No hay clase de configuración: R3 mal configurada archiva todas las facturas

`evaluateR3` devuelve `ok=false` con detalle "cédula de la pyme mal configurada" cuando `normalizeCrIdentification(ctx.pymeCedula)` es `null` (`packages/wires-core/src/rules/r3-receptor.ts:8-13`). `IngestService` mapea cualquier R3 en rojo a `ARCHIVADO` (`ingest.ts:116-117`): un error de configuración del tenant hace que **todas** las facturas se archiven en silencio, sin excepción de sistema ni alerta.

El mismo patrón aparece en los defaults: `pymeCedula` cae en `"310123456"` y `numeroConsecutivoReceptor` en `"PENDIENTE-CONFIG-PYME"` (`packages/wires-core/src/offline-runtime.ts:92-95`). Ese consecutivo produce un Mensaje Receptor inválido que no falla hasta que Hacienda lo rechaza, ya con una aprobación humana de por medio.

`ERR_PAD_WINDOWS_ONLY` (`apps/wires-pad-bridge/src/url.ts:54`) y `ERR_MCP_ARG_REQUIRED` (`apps/wires-mcp/src/tools.ts:103`) son también de configuración/entrada, no de sistema ni de documento.

### H4 · Seguridad: XXE se archiva como "no es factura" y la inyección solo deja una bandera

`parseIncomingInvoice` rechaza `DOCTYPE`/`ENTITY` con `ERR_SEC_XXE_REJECTED` (`packages/wires-core/src/xml/safe-parse.ts:41-54`), pero `IngestService` mapea **cualquier** error del parser a `ARCHIVADO` con un `motivo` de texto (`ingest.ts:52-78`). El test lo fija así (`packages/wires-core/tests/ingest.test.ts:59-68`). Un intento de XXE queda indistinguible de un XML que no era factura: no hay alerta, no hay cuarentena explícita, no hay evento de seguridad.

Las instrucciones escondidas solo producen `securityFlags: ["SUSPECTED_PROMPT_INJECTION"]` (`safe-parse.ts:63-69`) y el documento sigue a `EN_REVISION` (`ingest.test.ts:70-78`). Además:

- `securityFlags` no tiene columna en `wires_documents` (`001_init.sql:38-81`): solo vive en memoria y en el payload de auditoría.
- `AuditEventTypeSchema` no tiene un tipo de seguridad (`packages/core/src/schemas/audit.ts:7-19`); el runbook promete anotarlo (`runbook.md:80-85`), pero el único casillero sería `EXCEPTION_RAISED`, que significa otra cosa. Ya lo señaló el reporte 14.
- `ERR_XML_TOO_LARGE` (`safe-parse.ts:22`) es un límite de recursos/seguridad, no un error de negocio.

### H5 · Inventario de códigos existentes: dispersos, sin catálogo y con un catch-all

Hoy los códigos son strings en seis espacios de nombres distintos, sin una fuente única:

| Área | Código existente | Dónde | Clase implícita hoy |
| --- | --- | --- | --- |
| Parser XML | `ERR_SEC_XXE_REJECTED` | `safe-parse.ts:20-25,48-53` | Seguridad (pero se archiva) |
| Parser XML | `ERR_XML_TOO_LARGE` | `safe-parse.ts:22,41-47` | Límite/seguridad |
| Parser XML | `ERR_XML_MALFORMED` | `safe-parse.ts:23,131-137` | Negocio/entrada |
| Parser XML | `ERR_XML_NOT_INVOICE` | `safe-parse.ts:24,139-144,189-194` | Negocio (archivar) |
| Parser XML | `ERR_XML_INVALID_SCHEMA` | `safe-parse.ts:25,146-161,263-269` | Negocio |
| Ingesta | `ERR_XML_UNKNOWN` | `ingest.ts:54-56` | **Sistema disfrazado de negocio** |
| Ingesta | `DUPLICATE_CLAVE` (motivo, no `ERR_`) | `ingest.ts:99` | Negocio |
| Ingesta | `SUSPECTED_PROMPT_INJECTION` (flag) | `safe-parse.ts:66` | Seguridad |
| Compuerta | `ERR_GATE_VERSION_NOT_INCREASING` | `gate.ts:49` | Conflicto/negocio |
| Compuerta | `ERR_GATE_ACTOR_REQUIRED` | `gate.ts:141` | Entrada/configuración |
| Compuerta | `ERR_GATE_JUSTIFICATION_REQUIRED` | `gate.ts:144` | Entrada/configuración |
| Compuerta | `ERR_GATE_PROPOSAL_NOT_FOUND` | `gate.ts:216` | No encontrado |
| Compuerta | `ERR_GATE_PROPOSAL_TAMPERED` | `gate.ts:233` | Seguridad/integridad |
| Compuerta | `ERR_GATE_SUPERSEDED_PROPOSAL` | `gate.ts:241` | Conflicto/negocio |
| Compuerta | `NO_APPROVAL`, `HASH_MISMATCH`, `REJECTED`, `INVALIDATED` | `packages/core/src/schemas/approval.ts:27-41` | Integridad/negocio |
| Consola HTTP | `ERR_NOT_FOUND`, `ERR_INTERNAL` | `apps/wires-console/src/server.ts:66,71-74` | No encontrado / sistema |
| Consola HTTP | `ERR_DOCUMENT_NOT_FOUND` | `apps/wires-console/src/api.ts:37` | No encontrado |
| Consola HTTP | `ERR_DECISION_INVALID`, `ERR_ACTOR_REQUIRED`, `ERR_JUSTIFICATION_REQUIRED`, `ERR_ACTION_INVALID` | `api.ts:98-139` | Entrada/configuración |
| Consola HTTP | `ERR_PROPOSAL_NOT_FOUND` | `api.ts:171-173` | No encontrado |
| Consola HTTP | `ERR_BODY_TOO_LARGE`, `ERR_JSON_INVALID`, `ERR_NOT_LOOPBACK`, `ERR_ARG_TYPE` | `http-utils.ts:36,44,60,77` | Límite / entrada / **seguridad** / entrada |
| PAD | `ERR_PAD_ARG_REQUIRED`, `ERR_PAD_WINDOWS_ONLY` | `apps/wires-pad-bridge/src/url.ts:35,54` | Configuración |
| PAD | `ERR_PAD_RESULT_INVALID` | `apps/wires-pad-bridge/src/launch.ts:43` | Sistema/integridad |
| MCP | `ERR_MCP_ARG_REQUIRED` | `apps/wires-mcp/src/tools.ts:103` | Entrada |
| MCP | `ERR_DOCUMENT_NOT_FOUND` | `tools.ts:116,166,178,195,233`; `runtime-toolbox.ts:10,48,67,81,105` | No encontrado |
| Store | `ERR_DOCUMENT_NOT_FOUND` | `packages/wires-core/src/store/memory.ts:40` | Bug interno |

Problemas del inventario:

1. **`ERR_XML_UNKNOWN` es un catch-all** (`ingest.ts:56`): cualquier bug del parser o del tipo se reporta como motivo de negocio y se archiva. Debe ser un código de sistema/interno con stack logueado del lado servidor, nunca un resultado de negocio.
2. **La compuerta lanza `Error` con strings** y la consola clasifica por `message.includes(...)` (`apps/wires-console/src/api.ts:169-187`). El mapeo es frágil: un mensaje nuevo cae en `ERR_INTERNAL` (500) aunque sea un 409 de negocio.
3. **`check()` devuelve `NO_APPROVAL` para una propuesta inexistente** (`gate.ts:167-171`): se pierde la diferencia entre 404 y "sin aprobación".
4. **No hay códigos para 429, 5xx, timeout, cuota MCP, Gmail caído, token vencido, PAD ocupado, PAD ambiguo, cuarentena, configuración faltante** (ver H9-H13).
5. **`ERR_INTERNAL` devuelve `message` crudo al cliente HTTP** (`server.ts:71-74`): un mensaje de excepción puede incluir ruta, SQL, dato personal o token. Los códigos de error no deben transportar el mensaje original sin redactar.

### H6 · Estados de documento: dos enums que no coinciden y ninguna máquina de estados

`DocumentEstado` en `ports.ts:65-73` tiene `RECIBIDO, EN_REVISION, EXCEPCION, DUPLICADO, ARCHIVADO, APROBADO, EJECUTADO, ERROR`. El `CHECK` de `wires_documents.estado` (`001_init.sql:66-79`) tiene `RECIBIDO, EN_REVISION, PROPUESTO, APROBADO, EJECUTANDO, REGISTRADO, RECHAZADO, ARCHIVADO, DUPLICADO, EXCEPCION, VENCIDO`. No coinciden: `EJECUTADO` y `ERROR` no existen en SQL; `PROPUESTO`, `EJECUTANDO`, `REGISTRADO`, `RECHAZADO` y `VENCIDO` no existen en el tipo TypeScript.

Además:

- `IngestService` solo produce `ARCHIVADO`, `DUPLICADO`, `EXCEPCION` o `EN_REVISION` (`ingest.ts:115-124`). Nunca `RECIBIDO`, `PROPUESTO`, `APROBADO`, `REGISTRADO`, `RECHAZADO`, `VENCIDO` ni `ERROR`.
- No hay ninguna función que valide transiciones; `updateEstado` es un setter libre (`ports.ts:106`, `memory.ts:37-43`).
- `RECIBIDO` es el default de SQL pero queda sin uso.
- `EXCEPCION` está documentado como "excepción de negocio o sistema" (`001_init.sql:77`): otra vez las dos clases en un solo valor.
- `listPending` filtra solo `EN_REVISION` y `EXCEPCION` (`memory.ts:27-35`): un documento en `PROPUESTO`, `APROBADO`, `VENCIDO` o `ERROR` desaparece de la bandeja.
- `wires_rule_results` no guarda clase ni código, solo `detalle` libre (`001_init.sql:101-110`), y ese detalle puede incluir cédulas y nombres (R3 y R7 los concatenan: `r3-receptor.ts:20`, `r7-emisor.ts:15-16`) sin pasar por `redactAuditText`.

### H7 · El plazo vencido está en tres lugares y ninguno coincide

- El spec y el runbook dicen: si venció, **se registra sin Mensaje Receptor** y se avisa que se perdió el crédito de IVA (`spec:279`; `runbook.md:58-61`).
- El código lo manda a `EXCEPCION` (`ingest.ts:120-124`; test que lo fija en `ingest.test.ts:80-87`).
- `buildProposalDraft` con R8 en rojo genera una propuesta `REJECT` **con Mensaje Receptor** de rechazo (`proposal-builder.ts:123-151`), que es justo lo que el runbook dice no hacer fuera de plazo.
- `R8.ok` es `remaining >= 0` (`r8-deadline.ts:10-11`): "faltan 2 días hábiles o menos" no es excepción, aunque el runbook lo trate como prioritario. Y nadie asigna `VENCIDO`, que existe solo en SQL.
- La semántica del plazo además usa 8 días hábiles desde la emisión (`packages/wires-core/src/deadline.ts:120-126`), mientras el plazo legal del spec es "los primeros 8 días hábiles del mes siguiente" a la emisión (spec:9). Eso puede cambiar la clasificación de vencido; es materia del reporte de plazos, pero afecta directamente esta taxonomía.

### H8 · Duplicado: es de negocio en el README, pero puede volver como sistema

`IngestService` consulta `findByClave` antes de insertar y devuelve `DUPLICADO` (`ingest.ts:80-101`). Entre la consulta y el insert hay una carrera; en Postgres el índice único `wires_documents_tenant_clave_idx` (`001_init.sql:83-85`) lanza `23505`, que nadie atrapa: sube como 500 y la cola lo trata como excepción de sistema reintentable. El store en memoria no impone unicidad (`memory.ts:10-12`), así que los tests unitarios pasan mientras el caso real queda mal clasificado. También hay que decidir si un duplicado es un error o un resultado idempotente: hoy se cierra como `Business Exception` (`rpa/uipath/WiresIngesta/README.md:65`) aunque no requiere persona (`runbook.md:38-41`).

Detalle extra: el duplicado devuelve el `documentId` del documento **anterior** (`ingest.ts:91-99`). Un consumidor puede creer que el documento nuevo quedó asociado a ese id y operar sobre el viejo.

### H9 · La cola de UiPath no tiene un mapeo explícito

El README del robot define `MaxRetry = 3` y cuatro resultados: `Success`, `Business Exception`, `System Exception` y `Failed` (`rpa/uipath/CuadraIngesta/README.md:18-21,46-50,60-71`). Pero no hay una tabla que diga qué código de wires produce cada uno. `Business Exception` hoy tendría que absorber `ARCHIVADO`, `DUPLICADO`, `EXCEPCION`, `VENCIDO`, rechazo de Hacienda, seguridad y configuración: seis causas con acciones distintas en un solo estado. Tampoco hay un contador de intentos de ingesta persistido en wires: `wires_executions.intento` es para las salidas de Hacienda/PAD (`001_init.sql:181-215`), no para la entrada.

### H10 · Ejecuciones y PAD: `ERROR` no distingue si la fila se escribió

`wires_executions.estado` admite `PENDIENTE, EN_CURSO, OK, ERROR, CANCELADO` con `intento` 1..3 (`001_init.sql:181-215`). `ERROR` está documentado como "falló y no se reintenta solo", y `CANCELADO` como "el usuario canceló el diálogo". No hay código de error, ni `reintentable`, ni distinción entre "no arrancó", "arrancó y falló antes de escribir", "escribió la fila y falló al guardar" y "resultado ambiguo". El archivo de resultado de PAD solo dice `OK`, `ERROR` o `CANCELADO` (`rpa/power-automate/RegistrarCompra/README.md:82`), y el puente lo lee como `{ok, runId, error}` (`launch.ts:32-50`). Un `ERROR` ambiguo reintentado a ciegas puede duplicar la fila en el libro; el reporte 21 ya lo desarrolla. Faltan códigos tipo `PAD_NOT_LAUNCHED`, `PAD_OCCUPIED`, `PAD_RESULT_AMBIGUOUS`.

### H11 · 429, límites y cuotas no tienen código en el núcleo

No existe un código de rate limit en `packages/` ni en `apps/`. El 429 y el bloqueo de IP de 10 minutos de Hacienda están solo en prosa (`spec:30`, `runbook.md:70-78`, `docs/wires/proceso.md:34`). La cuota de 50 llamadas MCP de UiPath solo aparece como propuesta de otro reporte (`reports/wave-01/23-rate-limits-uipath.md`, `MCP_QUOTA_EXHAUSTED`). Gmail caído o token OAuth vencido no tiene código. El circuit breaker no existe en wires (vive en Quimera, como fuente a portar).

### H12 · Los reintentos están declarados pero no codificados

No hay un campo `retryable` en todo el repo, ni backoff, ni jitter, ni un máximo de intentos fuera del `CHECK (intento BETWEEN 1 AND 3)`. La política vive en el README de RPA, el runbook y el spec. Un reintento sin clave de idempotencia es peligroso: el reporte 20 y el 21 muestran doble Mensaje Receptor y doble lanzamiento de PAD. La taxonomía debe responder no solo "¿reintentar?", sino "¿con qué idempotencia?".

### H13 · Errores de configuración sin canal ni validación de arranque

Hoy no hay validación de configuración al arrancar: cédula de la pyme, consecutivo del receptor, etiqueta de Gmail, token OAuth, URL del flujo de PAD, ambiente de Hacienda, ruta del libro. Cada uno falla tarde y con la clase equivocada (R3 → archivado; consecutivo inválido → rechazo de Hacienda; PAD → error de sistema). El caso "token o credencial vencida" el README de UiPath lo llama excepción de sistema "que requiere intervención" (`CuadraIngesta/README.md:68`): es configuración/credencial, no un fallo transitorio que se arregle reintentando.

### H14 · Sin código persistido no hay métrica por tipo

`metrics.md:77` define "Excepciones detectadas por tipo" a partir de `wires_rule_results(regla, ok, detalle)` y de `wires_audit_events` con `payload_redactado.tipo`. Ese campo `tipo` no lo escribe nadie hoy: `IngestService` guarda `resultado`, `motivo`, `reglas`, `securityFlags` (`ingest.ts:57-69,154-183`). `wires_documents` no tiene `motivo_codigo`, `error_clase`, `security_flags` ni intentos; `wires_executions` no tiene código. La métrica prometida no se puede calcular.

### H15 · Los sobres HTTP/MCP mezclan capas

La consola mapea 400/403/404/409/413/500 con criterio razonable (`api.ts:169-187`, `http-utils.ts`), pero: `ERR_PROPOSAL_NOT_FOUND` devuelve 404 mientras `check()` del mismo caso devuelve `NO_APPROVAL`; un `ZodError` de `contentHash` escapa como 500 (ya visto en el reporte 16); y el 500 imprime `message` (`server.ts:71-74`). En MCP, `ERR_DOCUMENT_NOT_FOUND` se lanza tanto si el id no existe como si el documento existe pero no tiene factura o plazo (`tools.ts:163-172,175-180`): dos causas, un código.

## Riesgos

| # | Riesgo | Evidencia | Severidad |
| --- | --- | --- | --- |
| 1 | **Fallo de sistema clasificado como negocio:** Hacienda o padrón caído no se reintenta y una persona recibe un problema técnico | H2; `r6-hacienda-status.ts:4-10`; `r7-emisor.ts:4-17` | Alta |
| 2 | **Fallo de negocio clasificado como sistema:** se reintenta una firma inválida o un receptor ajeno, gastando cuota y plazo | H1; `RuleResult` sin clase | Alta |
| 3 | **Duplicado por carrera como 500 de sistema** y reintento con efectos laterales | H8; `001_init.sql:83-85`; `memory.ts:10-12` | Alta |
| 4 | **Reintento sin idempotencia** en Hacienda o PAD: doble Mensaje Receptor o doble fila en el libro | H12; reportes 20 y 21 | Alta |
| 5 | **Configuración que archiva todo en silencio** (cédula de pyme ausente o inválida) | H3; `r3-receptor.ts:8-13`; `ingest.ts:116-117` | Alta |
| 6 | **Cuarentena de seguridad tratada como factura archivada**, sin alerta ni revisión | H4; `ingest.ts:52-78`; test `ingest.test.ts:59-68` | Media-alta |
| 7 | **Inyección de prompt sin evento de auditoría** ni campo persistido | H4; `audit.ts:7-19`; `001_init.sql:38-81` | Media |
| 8 | **Documentos invisibles en la bandeja** por divergencia de enums (`PROPUESTO`, `VENCIDO`, `ERROR` no se listan) | H6; `memory.ts:27-35` | Media |
| 9 | **Plazo vencido mal resuelto:** excepción perpetua o rechazo fuera de plazo, contra el runbook | H7; `proposal-builder.ts:123-151`; `ingest.test.ts:80-87` | Media-alta |
| 10 | **Cierre exitoso de la cola sin fila escrita** o fila escrita sin cierre: auditoría rota | H10; `RegistrarCompra/README.md:82`; `001_init.sql:202-205` | Alta |
| 11 | **Pérdida de evidencia de PAD** por resultado ambiguo marcado `ERROR`/`OK` | H10; reporte 21 | Media-alta |
| 12 | **Cuota MCP agotada sin código ni comportamiento definido**: excepciones de sistema trabadas | H11; reporte 23 | Media |
| 13 | **PII en detalles de regla y en mensajes 500** (cédulas, nombres, rutas, tokens) | H5.5; H6; `server.ts:71-74` | Media |
| 14 | **Métrica de excepciones por tipo imposible**, lo que invita a reportar números de demo como reales | H14; `metrics.md:77` | Media |
| 15 | **Catch-all `ERR_XML_UNKNOWN`** oculta bugs de programación como rechazos de negocio | H5.1; `ingest.ts:56` | Baja-media |

## Propuestas

### P1 · Una taxonomía canónica como tipo, no como prosa

Crear `packages/core/src/schemas/errors.ts` con:

```ts
export const ErrorClassSchema = z.enum([
  "NEGOCIO",
  "SISTEMA",
  "SEGURIDAD",
  "CONFIGURACION",
]);

export const ErrorStageSchema = z.enum([
  "INGESTA",
  "CRITERIO",
  "APROBACION",
  "SALIDA_HACIENDA",
  "SALIDA_PAD",
]);

export const WiresErrorSchema = z.object({
  clase: ErrorClassSchema,
  codigo: z.string().regex(/^[A-Z][A-Z0-9_]{2,63}$/),
  etapa: ErrorStageSchema,
  reintentable: z.boolean(),
  detalle: z.string().min(1),          // redactado, sin stack ni PII
  causaRef: z.string().nullable(),     // id de log/artefacto, no el error crudo
}).strict();
```

Reglas del contrato:

1. **La clase determina el reintento**, no el mensaje: `NEGOCIO`, `SEGURIDAD` y `CONFIGURACION` nunca se reintentan solos; `SISTEMA` solo si el código es transitorio (P2).
2. **No hay código sin clase.** Un `switch` exhaustivo por clase obliga a decidir.
3. **Los strings `ERR_*` existentes se conservan como alias de compatibilidad** en una tabla `LEGACY_CODE_MAP`, pero el código nuevo es el canónico. `ERR_XML_UNKNOWN` no se mapea a negocio: se elimina y se reemplaza por `INTERNAL` de sistema con stack del lado servidor.
4. **El detalle es para personas; el código es para máquinas y métricas.** Nunca se serializa el error crudo del upstream.

Criterio de aceptación: un test que recorra el catálogo y falle si hay un código duplicado, sin clase, con `reintentable` incompatible con su clase, o un string histórico sin alias.

### P2 · Matriz de reintento explícita

Crear `packages/wires-core/src/retry-policy.ts`:

```ts
export interface RetryPolicy {
  readonly maxIntentos: number;   // 0 = no reintentar
  readonly backoffMs: number;     // base, con exponencial y jitter
  readonly respetarRetryAfter: boolean;
  readonly circuitBreaker: boolean;
  readonly idempotenciaRequerida: boolean;
}
```

| Caso | Clase | ¿Reintenta? | Condición |
| --- | --- | --- | --- |
| Regla R1-R8 rota (XML, firma, receptor, totales, Hacienda rechazada, emisor inactivo) | NEGOCIO | **No** | Una persona decide |
| Clave duplicada | NEGOCIO | **No** | Resultado idempotente; se cierra |
| Plazo vencido o a ≤2 días hábiles | NEGOCIO | **No** | Priorizar/registrar sin MR si venció |
| PDF sin XML o confianza < 0.9 | NEGOCIO | **No** | Revisión humana |
| Hacienda `rechazada` | NEGOCIO | **No** | Rechazo con motivo |
| Hacienda `no_encontrada` | SISTEMA (ambiguo) | **Una vez, más tarde** | No rechazar: puede no estar publicada aún |
| Hacienda 429 | SISTEMA | **Sí** | Respetar `retryAfter` y el bloqueo de IP de 10 min; circuit breaker |
| Hacienda 5xx / timeout / conexión | SISTEMA | **Sí, ≤3** | Backoff exponencial + jitter; idempotencia antes de reenviar |
| Gmail caído / red | SISTEMA | **Sí, ≤3** | Orchestrator |
| Token OAuth vencido | CONFIGURACION | **No** | Reautenticar |
| DB caída / deadlock | SISTEMA | **Sí, ≤3** | Idempotencia por clave |
| Carrera de clave única (`23505`) | NEGOCIO | **No** | Atrapar y devolver `DUPLICADO` |
| Cuota MCP agotada | SISTEMA (no transitorio) | **No a ciegas** | Esperar reset o reprocesar a mano; reporte 23 |
| PAD cerrado / ocupado / URL ignorada | SISTEMA (humano) | **No automático** | Relanzar a mano con aprobación válida |
| PAD cancelado por la persona | SISTEMA (humano) | **No** | Ejecución pendiente; se relanza |
| PAD con resultado ambiguo | SISTEMA (integridad) | **No** | Reconciliar libro contra resultado antes de reintentar |
| XXE / XML gigante | SEGURIDAD | **No** | Cuarentena, alerta, revisión |
| Instrucciones escondidas | SEGURIDAD | **No** | Se audita; la propuesta no cambia |
| Aprobación vencida, hash cambiado, propuesta reemplazada | NEGOCIO (integridad) | **No** | Volver a aprobar la versión vigente |
| Falta cédula, consecutivo, etiqueta, token, URL, ambiente | CONFIGURACION | **No** | Corregir y reprocesar |

Criterio de aceptación: un test por fila que verifique clase, `reintentable`, máximo de intentos y que un 429 con `retryAfter` no martilla.

### P3 · Catálogo de códigos propuesto (los que faltan)

Los nombres son propuesta; el prefijo por clase queda en el código, no en el campo `clase`.

| Clase | Código | Cuándo | Reintenta |
| --- | --- | --- | --- |
| NEGOCIO | `RULE_R1_XML_INVALID` … `RULE_R8_DEADLINE` | Cada regla rota, derivada de los códigos de parser existentes | No |
| NEGOCIO | `SIGNATURE_INVALID` | R2 | No |
| NEGOCIO | `RECEPTOR_NOT_PYME` | R3 | No |
| NEGOCIO | `DUPLICATE_CLAVE` | R4 / `23505` | No |
| NEGOCIO | `TOTALS_MISMATCH` | R5 | No |
| NEGOCIO | `HACIENDA_REJECTED` | R6 con estado `rechazada` | No |
| NEGOCIO | `EMISOR_NOT_FOUND`, `EMISOR_INACTIVE` | R7 | No |
| NEGOCIO | `DEADLINE_CRITICAL`, `DEADLINE_EXPIRED` | R8 | No |
| NEGOCIO | `PDF_LOW_CONFIDENCE` | Ruta PDF | No |
| NEGOCIO | `GATE_NO_APPROVAL`, `GATE_HASH_MISMATCH`, `GATE_REJECTED`, `GATE_INVALIDATED`, `GATE_SUPERSEDED`, `GATE_TAMPERED`, `GATE_INVALID_CONTENT` | Compuerta | No |
| SISTEMA | `UPSTREAM_RATE_LIMITED` | 429 | Sí |
| SISTEMA | `UPSTREAM_UNAVAILABLE`, `UPSTREAM_TIMEOUT`, `CIRCUIT_OPEN` | 5xx / red / breaker | Sí |
| SISTEMA | `HACIENDA_IP_BLOCKED` | Bloqueo de 10 min | Sí, tras la ventana |
| SISTEMA | `HACIENDA_NOT_FOUND_YET` | `no_encontrada` | Una vez, más tarde |
| SISTEMA | `GMAIL_UNAVAILABLE` | Gmail/red | Sí |
| SISTEMA | `DB_UNAVAILABLE` | Postgres | Sí |
| SISTEMA | `MCP_QUOTA_EXHAUSTED` | Cuota UiPath | No a ciegas |
| SISTEMA | `PAD_NOT_AVAILABLE`, `PAD_NOT_LAUNCHED`, `PAD_CANCELLED`, `PAD_RESULT_AMBIGUOUS`, `PAD_RESULT_INVALID` | Salida PAD | No automático |
| SISTEMA | `OUTBOX_LEASE_LOST` | Worker de outbox | Sí con check de idempotencia |
| SISTEMA | `INTERNAL` | Bug | Según causa; nunca negocio |
| SEGURIDAD | `XXE_REJECTED`, `XML_TOO_LARGE` | Parser | No |
| SEGURIDAD | `PROMPT_INJECTION_SUSPECTED` | Escaneo de texto | No |
| SEGURIDAD | `NON_LOOPBACK`, `UNAUTHORIZED_TOOL`, `APPROVAL_BYPASS_ATTEMPT`, `HASH_TAMPERED`, `ARTIFACT_PATH_TRAVERSAL` | Controles | No |
| CONFIGURACION | `TENANT_CEDULA_MISSING`, `TENANT_CEDULA_INVALID` | Arranque/R3 | No hasta corregir |
| CONFIGURACION | `CONSECUTIVO_RECEPTOR_MISSING` | Arranque | No |
| CONFIGURACION | `GMAIL_LABEL_MISSING`, `OAUTH_TOKEN_MISSING` | Arranque | No |
| CONFIGURACION | `PAD_FLOW_URL_MISSING`, `PLATFORM_NOT_SUPPORTED` | Arranque | No |
| CONFIGURACION | `HACIENDA_ENVIRONMENT_UNSET` | Arranque | No |
| CONFIGURACION | `MODEL_NOT_CONFIGURED` | Arranque | No |
| CONFIGURACION | `ARG_REQUIRED`, `ARG_TYPE_INVALID` | Entrada de herramienta/API | No |

### P4 · Extender `RuleResult` y los puertos para que la clase sobreviva

En `packages/wires-core/src/rules/types.ts`:

```ts
export interface RuleResult {
  readonly regla: RuleName;
  readonly ok: boolean;
  readonly clase: ErrorClass | null;   // null solo si ok
  readonly codigo: string | null;      // null solo si ok
  readonly detalle: string;
}
```

Y en `ports.ts`:

- `HaciendaStatusPort` devuelve `{ estado: "aceptada" | "rechazada" | "no_encontrada"; detalle?: string } | { estado: "error"; codigo: "UPSTREAM_RATE_LIMITED" | "UPSTREAM_UNAVAILABLE" | "UPSTREAM_TIMEOUT"; retryAfterMs?: number }`. Eliminar `error` del enum de estado de negocio.
- `TaxpayerLookupPort` devuelve un discriminado `{ tipo: "encontrado", activo, nombre } | { tipo: "no_encontrado" } | { tipo: "error", codigo, retryAfterMs? }`.
- El runner `evaluateAllRules` atrapa errores de puerto y los convierte en `RuleResult` de clase `SISTEMA`, no en excepción; y corta en R1 (si el XML no es válido no se consultan Hacienda ni padrón, que es lo que ya pide el reporte 04).
- `IngestService` mapea por `clase`, no por `ok`: `SISTEMA` → `EXCEPCION_SISTEMA`/`ERROR` reintentable; `CONFIGURACION` → `ERROR_CONFIG`; `SEGURIDAD` → cuarentena; `NEGOCIO` → los estados actuales.
- Atrapar `23505` en `saveDocument` y devolver `DUPLICADO` con el documento existente.

Criterio de aceptación: un fake de Hacienda que lanza timeout produce `SISTEMA`/`reintentable=true` y **no** `R6=false`; un fake que devuelve `rechazada` produce `NEGOCIO`/no reintentable.

### P5 · Unificar estados de documento y agregar una máquina de estados

Migración `packages/wires-core/migrations/002_error_taxonomy.sql` (propuesta):

```sql
ALTER TABLE wires_documents
  ADD COLUMN error_clase text
    CHECK (error_clase IN ('NEGOCIO','SISTEMA','SEGURIDAD','CONFIGURACION')),
  ADD COLUMN motivo_codigo text,
  ADD COLUMN reintentable boolean NOT NULL DEFAULT false,
  ADD COLUMN intentos_ingesta integer NOT NULL DEFAULT 0,
  ADD COLUMN security_flags jsonb NOT NULL DEFAULT '[]'::jsonb;
```

Y decidir el enum canónico: o se agregan `ERROR_SISTEMA`, `ERROR_CONFIG`, `CUARENTENA` al `CHECK`, o se mantiene `EXCEPCION` y se obliga a que todo `EXCEPCION` tenga `error_clase` y `motivo_codigo` no nulos (constraint). Recomiendo lo segundo para no romper el esquema actual, con un `CHECK` que lo haga imposible de olvidar.

Mapeo propuesto (hoy → propuesto):

| Caso | Hoy (código) | Enum SQL disponible | Propuesto |
| --- | --- | --- | --- |
| XXE / XML demasiado grande | `ARCHIVADO` | `ARCHIVADO` | `ARCHIVADO` o `CUARENTENA` + `error_clase=SEGURIDAD` + alerta |
| XML mal formado / no factura | `ARCHIVADO` | `ARCHIVADO` | `ARCHIVADO` si no es factura; `EXCEPCION` si es una factura rota |
| R1 inválido | `EXCEPCION` | `EXCEPCION` | `EXCEPCION` + `NEGOCIO` |
| R2 firma inválida | `EXCEPCION` | `EXCEPCION` | `EXCEPCION` + `NEGOCIO` (propuesta REJECT) |
| R3 receptor ajeno | `ARCHIVADO` | `ARCHIVADO` | `ARCHIVADO` |
| R4 duplicado | `DUPLICADO` | `DUPLICADO` | `DUPLICADO` |
| R5 totales | `EXCEPCION` | `EXCEPCION` | `EXCEPCION` + `NEGOCIO` |
| R6 rechazada | `EXCEPCION` | `EXCEPCION` | `EXCEPCION`/`RECHAZADO` + `NEGOCIO` |
| R6 429/caída | `EXCEPCION` (incorrecto) | `EXCEPCION` | `EXCEPCION` + `SISTEMA` + `reintentable=true` |
| R7 inactivo/no encontrado | `EXCEPCION` | `EXCEPCION` | `EXCEPCION` + `NEGOCIO` |
| R7 padrón caído | `EXCEPCION` (incorrecto) | `EXCEPCION` | `EXCEPCION` + `SISTEMA` + `reintentable=true` |
| R8 ≤2 días | `EN_REVISION` | `EN_REVISION` | `EN_REVISION` + prioridad `CRITICO` |
| R8 vencido | `EXCEPCION` | `EXCEPCION`/`VENCIDO` | `VENCIDO`, sin Mensaje Receptor |
| Todo pasa | `EN_REVISION` | `EN_REVISION` | `EN_REVISION` |
| Propuesta creada | sin cambio | `PROPUESTO` | `PROPUESTO` |
| Aprobada | sin cambio | `APROBADO` | `APROBADO` |
| Hacienda aceptó | no implementado | `EJECUTANDO` | `EJECUTANDO` |
| PAD escribió la fila | no implementado | `REGISTRADO` | `REGISTRADO` |
| PAD cancelado | sin cambio | `EXCEPCION`/`ERROR` | `APROBADO` + ejecución `CANCELADO` (se relanza) |
| PAD ambiguo | no modelado | `ERROR` | `EXCEPCION` + `SISTEMA` + `PAD_RESULT_AMBIGUOUS`, sin reintento automático |
| Configuración inválida | `ARCHIVADO`/`EXCEPCION` | `EXCEPCION` | `EXCEPCION` + `CONFIGURACION` + `reintentable=false` |

Además, `listPending` debe incluir todos los estados abiertos (`EN_REVISION`, `PROPUESTO`, `APROBADO`, `EXCEPCION` con cualquier clase, `VENCIDO` para el vigilante) y la máquina de estados debe rechazar transiciones imposibles (por ejemplo `REGISTRADO` → cualquier otro).

### P6 · Mapeo explícito a la cola de UiPath y a `wires_executions`

Documentar en `rpa/uipath/WiresIngesta/README.md` (y codificar la tabla en un módulo compartido para que no se desincronice):

| Resultado de wires | Estado del elemento | Reintentos | Cierre | Documento |
| --- | --- | --- | --- | --- |
| Ingesta 2xx y reglas en verde | `Success` | 0 | Exitoso | `EN_REVISION`/`PROPUESTO` |
| Negocio R1, R2, R5, R6 rechazada, R7 inactivo | `Business Exception` | 0 | Con motivo `NEGOCIO` | `EXCEPCION` |
| R3 receptor ajeno o "no es factura" | `Business Exception` | 0 | Con motivo `RECEPTOR_NOT_PYME`/`NOT_INVOICE` | `ARCHIVADO` |
| R4 duplicado | `Business Exception` (o `Success` con referencia al existente) | 0 | Con motivo `DUPLICATE_CLAVE` | `DUPLICADO` |
| R8 vencido | `Business Exception` | 0 | Con motivo `DEADLINE_EXPIRED` | `VENCIDO` |
| Seguridad (XXE, inyección, cuarentena) | `Business Exception` con motivo `SEGURIDAD` | 0 | Con alerta | `ARCHIVADO`/`CUARENTENA` |
| Configuración | `Business Exception` o `Failed` con motivo `CONFIGURACION` | 0 hasta corregir | Abierto para el operador | `EXCEPCION`/`ERROR_CONFIG` |
| Sistema transitorio (429/5xx/timeout/Gmail/DB) | `System Exception` | ≤3 | Reintenta Orchestrator | `EXCEPCION` + `SISTEMA` + `reintentable` |
| Sistema agotado o no reintentable (cuota MCP, PAD) | `Failed` | 0 | Abierto para persona | `EXCEPCION` + `SISTEMA` |

En `wires_executions`, agregar `motivo_codigo`, `reintentable` y un estado explícito para el resultado ambiguo de PAD. `ERROR` debe dejar de significar dos cosas: o es terminal con código, o es reintentable con código. Nunca cerrar el elemento de cola como exitoso sin `PAD_RESULT` `OK` y fila verificada (ya está en el runbook: `runbook.md:108-112`).

### P7 · Seguridad como camino propio, con evento de auditoría

- Agregar a `AuditEventTypeSchema` (`packages/core/src/schemas/audit.ts:7-19`) y al `CHECK` de `001_init.sql:229-241`: `SECURITY_REJECTED`, `UNTRUSTED_CONTENT_DETECTED`, `SYSTEM_FAILURE`, `CONFIG_ERROR`, `RETRY_SCHEDULED`.
- Persistir `security_flags` en `wires_documents` (P5).
- El XXE no se archiva como "no es factura": se marca `SEGURIDAD`, se guarda el artefacto en cuarentena y se emite alerta. La inyección de prompt no bloquea por sí sola, pero deja `UNTRUSTED_CONTENT_DETECTED` con campo, hash del texto y extracto acotado (como propone el reporte 14), nunca el texto completo.
- Un intento de saltar la compuerta (`APPROVAL_BYPASS_ATTEMPT`) o un hash manipulado (`HASH_TAMPERED`) son eventos de seguridad, no un 409 genérico.

Criterio de aceptación: XXE → evento `SECURITY_REJECTED` y estado de cuarentena; XML con "ignorá las reglas" → `UNTRUSTED_CONTENT_DETECTED` y propuesta idéntica al baseline.

### P8 · Configuración validada al arrancar, con fallo cerrado

Crear `packages/wires-core/src/config.ts` (o `apps/*/src/config.ts`) con un esquema Zod por proceso: cédula de la pyme, consecutivo del receptor, etiqueta de Gmail, token OAuth, URL del flujo PAD, ambiente de Hacienda, ruta del libro, puerto de la consola. Si falta o es inválido, el proceso **no arranca** con `CONFIGURACION` y un mensaje accionable; nunca se archiva una factura por eso. Quitar el default `"PENDIENTE-CONFIG-PYME"` o hacer que falle al construir el Mensaje Receptor.

### P9 · Un solo sobre de error para HTTP, MCP y PAD

Reusar el contrato `ToolError` del reporte 04 (`INVALID_INPUT`, `NOT_FOUND`, `CONFLICT`, `UPSTREAM_UNAVAILABLE`, `RATE_LIMITED`, `UPSTREAM_SCHEMA_MISMATCH`, `INTERNAL`) y enriquecerlo con `clase`, `codigo`, `retryable`, `retryAfterMs`, `etapa`. Reglas:

- HTTP: 400 entrada/configuración, 403 seguridad, 404 no encontrado, 409 conflicto/integridad, 413 límite, 429 rate limit, 502/503 upstream, 500 interno. `check()` de propuesta inexistente → 404, no `NO_APPROVAL`.
- MCP: `isError: true` con el sobre tipado; `ERR_DOCUMENT_NOT_FOUND` se separa en `NOT_FOUND` y `INVALID_DOCUMENT_STATE`.
- PAD: `OK | ERROR | CANCELADO | DUPLICADO | NO_INICIADO | AMBIGUO` en el archivo de resultado, con `runId` y `contentHash` verificados.
- Nunca devolver `message` crudo del `Error` al cliente: se registra del lado servidor con un `causaRef`.

### P10 · Pruebas y runbook

- Un fixture sintético por clase y por fila de la tabla de excepciones del runbook (`evals/wires/synthetic/`), marcados como sintéticos.
- Pruebas con dobles loopback para 429, 5xx, timeout, Gmail caído, DB caída, cuota MCP agotada y PAD cancelado/ambiguo; ninguna red real.
- Cada test asserta: `clase`, `codigo`, `reintentable`, estado del documento, estado del elemento de cola, evento de auditoría y que no haya efectos laterales duplicados.
- Actualizar `docs/wires/runbook.md` con una tabla "código → qué hacer → quién" y la política de reintento de P2. Hoy el runbook explica casos en prosa, pero no tiene códigos ni una regla de máximo de intentos por etapa.

## Qué no verifiqué

- No corrí tests, typecheck ni el `pnpm verify` del repo; el análisis es de lectura de código y documentos.
- No apliqué `001_init.sql` contra Postgres ni probé los `CHECK`/índices únicos; la carrera de duplicados (`23505`) es una inferencia del esquema, no un incidente reproducido.
- No probé el comportamiento real de Hacienda: 429, bloqueo de IP de 10 minutos, 5xx, timeout, `no_encontrada`, ni el formato exacto de sus respuestas.
- No verifiqué los estados y la semántica de reintento reales de la cola de UiPath Orchestrator; tomé lo que dice el README del robot (`MaxRetry = 3`, `Success`, `Business Exception`, `System Exception`, `Failed`).
- No verifiqué el comportamiento real de Power Automate Desktop: ocupado, URL ignorada, diálogo cancelado, archivo de resultado parcial, concurrencia.
- No verifiqué la superficie de errores de Gmail ni del conector de Integration Service.
- No leí `@dojocoding/hacienda-sdk` ni los adaptadores reales de Hacienda: no sé qué excepciones concretas lanza el SDK ni si distingue 429 de rechazo.
- No verifiqué si `wires_documents.estado` se usa ya desde algún servicio que pudiera romperse con un cambio de enum; en el código leído solo lo usan el store en memoria y la consola.
- No hice una auditoría exhaustiva de las apps: leí los archivos citados, no todos los tests ni toda la consola.
- No medí ninguna métrica ni tasa de error; no hay datos reales en el repo.
- No edité código ni configuración: este informe es el único archivo escrito.
