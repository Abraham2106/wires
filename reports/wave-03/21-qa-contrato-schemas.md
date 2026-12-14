# Wave 03 · QA de contrato de los schemas Zod de `packages/core`

**Tipo:** revisión de solo lectura (QA de contrato). No se editó código: este informe es el único archivo escrito.
**Fecha:** 2026-12-14.
**Alcance:** `packages/core/src/schemas/{primitives,invoice,proposal,approval,audit}.ts`, `packages/core/src/money.ts`, `packages/core/src/cr-id.ts`, su re-export en `packages/core/src/index.ts`, los consumidores que validan en runtime (`packages/wires-core/src/xml/safe-parse.ts`, `packages/approval-gate/src/gate.ts`, `apps/wires-console/src/api.ts`, `apps/wires-mcp/src/tools.ts`) y los `CHECK` de `packages/wires-core/migrations/001_init.sql`.
**Zod instalado:** 4.6.7 (declarado `^4.6.7` en `packages/core/package.json:17-18`).

**Veredicto corto:** los schemas están bien escritos para el camino feliz y el `.strict()` está aplicado de forma consistente (la única excepción es `MoneySchema`), pero **no tienen pruebas de contrato**. Ya existen desalineaciones reales entre schema, hash, base y consumidores: el contenido que se hashea (`ProposalContentSchema`) es más laxo que la propuesta que se persiste (`ProposalSchema`); el vocabulario de `actorType` de auditoría no coincide con el `CHECK` de la migración; y los mensajes de error son los de Zod, en inglés y sin código de dominio. Con `zod ^4.6.7` y enums cerrados, cualquier evolución (Hacienda 4.5, nuevo tipo de evento, nuevo código de veredicto) rompe en silencio o en compile-time sin una política documentada.

## Resumen priorizado

| ID | Sev. | Área | Hallazgo |
| --- | --- | --- | --- |
| QA-01 | **Alta** | Pruebas | Cero pruebas de contrato sobre los schemas; `MoneySchema` es el único con 2 aserciones |
| QA-02 | **Alta** | Hash / persistencia | `ProposalContentSchema` no comparte los límites de `ProposalSchema`: se hashea contenido que no se puede guardar |
| QA-03 | **Alta** | Auditoría | `AuditEventSchema` nunca se valida en runtime y `actorType` (MAYÚSCULAS) no coincide con el `CHECK` (minúsculas) |
| QA-04 | Media | Errores | Mensajes de Zod por defecto, en inglés y dependientes de la versión; sin códigos estables |
| QA-05 | Media | Fuentes de verdad | Cédula implementada 3 veces, moneda 2 veces, escala decimal 6 vs 5/2, límites de la compuerta duplicados |
| QA-06 | Media | Evolución | Enums cerrados, sin `schemaVersion` ni política de compatibilidad; `.strict()` rechaza campos nuevos de Hacienda |
| QA-07 | Media | Mantenimiento | `z.string().uuid()` y `z.string().datetime()` están deprecados en Zod 4.6.7 |
| QA-08 | Media | Consumidores | `GateVerdictSchema` se exporta pero nunca se aplica en runtime |
| QA-09 | Baja | UUID | `UuidSchema` acepta mayúsculas y UUID nil; los stores comparan strings exactos |
| QA-10 | Baja | Dinero | `MoneySchema` no es `.strict()` y `z.bigint()` no es serializable a JSON |
| QA-11 | Baja | Fila de libro | `FilaLibroSchema` acepta fecha/cédula/clave/textos arbitrarios y floats sin escala |
| QA-12 | Baja | Frontera MCP | Los `inputSchema` de MCP no reutilizan las primitivas (`clave` es `minLength: 1`) |
| QA-13 | Baja | Documentación | `docs/wires/seguridad.md` describe el estado de auditoría al revés y cita una migración que no existe |

---

## Contexto: qué es el "contrato público"

`@wires/core` es la base del grafo de dependencias y el README lo describe como **"contratos Zod, dinero, hash, cédula, auditoría"** (`README.md:53`). El paquete es `private`, exporta TypeScript fuente directamente (`packages/core/package.json:6-12`) y el barrel raíz re-exporta todos los schemas con `export *` (`packages/core/src/index.ts:8-12`). Por lo tanto, **todo nombre exportado es superficie pública** para el resto del workspace: no hay un subpath `schemas` ni una capa "interna". No existe `packages/core/README.md` ni un documento que fije qué es estable y qué puede cambiar.

Quién consume qué (validación en runtime, no solo tipos):

| Schema | Consumidor runtime | Evidencia |
| --- | --- | --- |
| `ParsedInvoiceSchema` | `parseIncomingInvoice()` | `packages/wires-core/src/xml/safe-parse.ts:265-271` |
| `ProposalSchema` | `ApprovalGate.createProposal/editProposal` | `packages/approval-gate/src/gate.ts:65-78, 126-139` |
| `ProposalContentSchema` | `ApprovalGate.contentHash/contentOf` | `packages/approval-gate/src/gate.ts:37-39, 248-259` |
| `ApprovalSchema` | `ApprovalGate.decide` | `packages/approval-gate/src/gate.ts:171-180` |
| `AuditEventSchema` / `AuditEventInputSchema` | **Ninguno** (solo `import type`) | `packages/core/src/audit-chain.ts:3`; `packages/wires-core/src/ports.ts:1` |
| `GateVerdictSchema` | **Ninguno** (solo tipo en `fiscal-outbox`) | `packages/fiscal-outbox/src/types.ts:1, 46-48` |
| `MoneySchema` / `CedulaSchema` / `TipoComprobanteSchema` | `MoneySchema` solo en `money.test.ts`; `CedulaSchema` en ningún lado; `TipoComprobanteSchema` dentro de `ParsedInvoiceSchema` | `grep` sobre el repo |

## Cómo se verificó

1. Lectura estática de los seis archivos de schemas, `money.ts`, `cr-id.ts`, los consumidores y la migración.
2. Sondas ejecutables con el `tsx` ya instalado contra el `zod 4.6.7` del repo (script temporal fuera del repo, sin instalar nada). Los resultados que aparecen abajo son salida literal de esas sondas, salvo lo marcado como lectura estática.
3. No se corrió la suite completa ni Postgres; ver "Qué no verifiqué".

---

## Hallazgos con evidencia

### QA-01 · No hay pruebas de contrato de los schemas · **Alta**

**Dónde:** `packages/core/tests/` solo contiene `audit-chain.test.ts`, `cr-id.test.ts`, `hash.test.ts`, `money.test.ts`.

**Evidencia:** el único test que toca un schema son dos aserciones de `MoneySchema` (`packages/core/tests/money.test.ts:60-66`). Búsqueda de `ParsedInvoiceSchema|ProposalSchema|ApprovalSchema|GateVerdictSchema|AuditEventSchema|CedulaSchema|ClaveSchema|DecimalStringSchema` en `*.test.ts`: sin coincidencias fuera de esas dos. Búsqueda de `toMatchSnapshot|toMatchInlineSnapshot|toMatchFileSnapshot` en `*.ts`: cero. La cobertura existente es indirecta: `safe-parse.test.ts` ejercita `ParsedInvoiceSchema` a través del parser y `gate.test.ts` ejercita `ProposalSchema`/`ApprovalSchema` en caminos felices y errores de dominio, pero ningún test afirma la **forma** del schema, el **rechazo de campos extra** ni los **mensajes**.

**Implicación:** los drifts de QA-02, QA-03, QA-05 y QA-11 ya existen con la suite en verde. Un cambio de campo, un nuevo enum o un upgrade de Zod no lo detecta nada.

**Prueba propuesta:** `packages/core/tests/schemas.test.ts` (ver Propuestas P1).

---

### QA-02 · El contrato hasheado es más laxo que el contrato persistido · **Alta**

**Dónde:** `packages/core/src/schemas/proposal.ts:25-40` (`ProposalSchema`) y `:48-60` (`ProposalContentSchema`); `packages/approval-gate/src/gate.ts:37-39, 248-259`; `packages/wires-core/migrations/001_init.sql:125-138`.

**Evidencia (ejecutada):**

| Entrada | `ProposalContentSchema` | `ProposalSchema` |
| --- | --- | --- |
| `cuentaContable` de 100 caracteres | **OK** | **FAIL** `cuentaContable[too_big]: Too big: expected string to have <=64 characters` |
| `motivo` de 2001 caracteres | **OK** | **FAIL** `motivo[too_big]: Too big: expected string to have <=2000 characters` |

Además, `ProposalContentSchema` no tiene máximos para `explicacionAgente` ni `modeloUsado`, mientras `ProposalSchema` exige 4000 y 200 (`proposal.ts:35-36, 57-58`) y la migración repite esos límites (`001_init.sql:125-130`). La gente escribe `contentHash` sobre el contenido parseado por `ProposalContentSchema`; la fila persistida se valida después con `ProposalSchema` y con el `CHECK` de Postgres.

**Evidencia (ejecutada, invariante cruzado):** `ProposalSchema` acepta `action: "ACCEPT"` con `mensajeReceptorXml: null` (`true`), pero la base lo rechaza: `CHECK (accion = 'REJECT' OR mensaje_receptor_xml IS NOT NULL)` (`001_init.sql:137-138`). En el contrato de factura pasa algo análogo (lectura estática): `ResumenFacturaSchema` permite `codigoMoneda: "USD"` con `tipoCambio: null`, y `LineaDetalleSchema.impuesto` acepta un array vacío (sin `min(1)` ni refine cruzado).

**Implicación:** el hash de aprobación puede cubrir una propuesta que nunca se podrá persistir, o una propuesta persistible puede violar la invariante que la base sí exige. El error aparece tarde (insert de Postgres) en vez de en la compuerta, y el `contentHash` no distingue ambos mundos.

**Prueba propuesta:** test que recorra los límites de ambos schemas y exija que todo `ProposalContent` aceptado sea aceptable como `ProposalSchema` (y viceversa en los campos compartidos), más un `superRefine` de la invariante del Mensaje Receptor.

---

### QA-03 · Auditoría: schema no aplicado y vocabulario incompatible con la base · **Alta**

**Dónde:** `packages/core/src/schemas/audit.ts:4, 23-45`; `packages/core/src/audit-chain.ts:3`; `packages/wires-core/src/ports.ts:1`; `packages/wires-core/migrations/001_init.sql:229-242`.

**Evidencia (lectura estática):** `AuditEventSchema` solo se importa como tipo. Nadie ejecuta `.parse()`/`.safeParse()` sobre un evento de auditoría: `appendAuditEvent()` recibe un draft tipado y calcula el hash sin validar (`audit-chain.ts:19-29`).

**Evidencia (ejecutada):** un evento con `actorType: "human"` falla:
`actorType[invalid_value]: Invalid option: expected one of "RULE"|"AGENT"|"HUMAN"|"ROBOT"|"SYSTEM"`.
El `CHECK` de la migración acepta exactamente lo contrario: `actor IN ('rule', 'agent', 'human', 'robot', 'system')` (`001_init.sql:242`). Los 11 valores de `tipo` sí coinciden entre Zod (`audit.ts:7-19`) y SQL (`001_init.sql:229-241`).

**Evidencia (ejecutada):** `payloadRedactado` es `z.record(z.string(), z.unknown())`: acepta `{ clave: "1".repeat(50) }` sin objeción. La redacción es responsabilidad del escritor, y el informe de wave-02 (W2-08) ya mostró que ningún escritor llama `redactAuditText`.

**Implicación:** el tipo Zod promete `RULE|AGENT|...` y la base solo acepta minúsculas; el primer escritor que mapee `actorType` directo al `CHECK` fallará con `23514`. Como no hay validación runtime, la única defensa es el `CHECK`, y su vocabulario no está alineado con el schema.

**Prueba propuesta:** parsear el evento en `appendAuditEvent`; test que compare los enums Zod contra el SQL de la migración (mismo patrón que el W2-16 sugerido para `DocumentEstado`).

---

### QA-04 · Mensajes de error de Zod como contrato de facto · **Media**

**Dónde:** `packages/core/src/schemas/*`; `packages/wires-core/src/xml/safe-parse.ts:267-270`; `apps/wires-console/src/api.ts:197-200`.

**Evidencia (ejecutada):** solo hay un mensaje propio en todos los schemas (`primitives.ts:22`, `"identificación costarricense inválida"`). El resto es texto de Zod:

```text
uuid:      invalid_format | Invalid UUID
clave:     invalid_format | Invalid string: must match pattern /^\d{50}$/
datetime:  invalid_format | Invalid ISO datetime
motivo:    Too small: expected string to have >=3 characters
extra key: Unrecognized key: "extra"
```

`safe-parse.ts:269` concatena `path: message` dentro de `ERR_XML_INVALID_SCHEMA` (texto que viaja al detalle del documento), y `api.ts:198-199` colapsa **cualquier** `ZodError` a un `400 ERR_VALIDATION` genérico, sin decir qué campo falló.

**Implicación:** con `zod ^4.6.7` (caret), un upgrade menor puede cambiar el texto; cualquier consumidor o log que dependa del mensaje se rompe. Además los mensajes están en inglés en un dominio en español y no hay `code` estable de dominio (`ERR_INVOICE_*`, `ERR_PROPOSAL_*`) que la consola pueda mapear.

**Prueba propuesta:** asersionar `issue.path` y `issue.code` (no `issue.message`) y/o definir un `errorMap` propio con códigos estables; test de que la consola distingue, por ejemplo, `cuentaContable` inválida de `motivo` corto.

---

### QA-05 · Cuatro fuentes de verdad duplicadas · **Media**

**Dónde y evidencia:**

1. **Cédula, tres veces:** `cr-id.ts:10-17` (regex + normalización), `schemas/primitives.ts:17-28` (regex duplicada + normalización propia), y `ParteFacturaSchema.numeroIdentificacion: z.string().min(9).max(20)` (`invoice.ts:24`) / `FilaLibroSchema.cedulaEmisor: z.string().min(1)` (`proposal.ts:12`) sin usar ninguna de las dos. `CedulaSchema` no se usa en ningún lado del repo.
   Divergencia ejecutada: `"3--1--0--1--A--0--0--0--0--1"` → `normalizeCrIdentification` devuelve `3101A00001` (válido), pero `CedulaSchema` lo rechaza por `max(20)` sobre el string crudo.
2. **Moneda, dos veces:** `CrCurrencySchema` (`primitives.ts:3`) y `z.enum(["CRC","USD"])` literal en `FilaLibroSchema.moneda` (`proposal.ts:19`).
3. **Escala decimal:** `DecimalStringSchema` acepta hasta 6 decimales (`primitives.ts:14`), pero `parseCrMoney`/`addFiscalAmounts` rechazan más de 5 en escala fiscal y más de 2 en centavos. Ejecutado con `"1.123456"`: schema `true`; `parseCrMoney` centavos lanza `too many decimal places (max 2)`; escala fiscal y `addFiscalAmounts` lanzan `max 5`.
4. **Límites de la compuerta:** `ACTOR_MAX = 256` y `JUSTIFICATION_MAX = 2000` están hardcodeados en `gate.ts:19-20` y otra vez en `ApprovalSchema` (`approval.ts:18-19`).

**Implicación:** cada arreglo de cédula (por ejemplo el de la estructura 4.4 alfanumérica) hay que hacerlo en tres lugares; el que se olvide queda como contrato "válido" en un borde y "inválido" en otro. Ya pasó con la longitud cruda vs normalizada.

**Prueba propuesta:** test de propiedad que compare `CedulaSchema` contra `normalizeCrIdentification` para un corpus de entradas; y que `DecimalStringSchema` aceptado implique `parseCrMoney(..., FISCAL_MINOR_SCALE)` sin lanzar (o documentar explícitamente por qué 6 > 5).

---

### QA-06 · Evolución de versiones sin política · **Media**

**Dónde:** `invoice.ts:66` (`feVersion: z.enum(["4.4","4.3","unknown"])`), `.strict()` en todos los objetos, `package.json:17-18`, ausencia de changelog/ADR de versionado (`docs/wires` no tiene documento de compatibilidad; `grep CHANGELOG|semver|compatibilidad|breaking` en `docs/`: sin coincidencias).

**Evidencia (lectura estática):** `parseIncomingInvoice` rechaza todo lo que no sea 4.4 (`safe-parse.ts:146-155`), así que los miembros `"4.3"` y `"unknown"` del enum son inalcanzables por la única ruta que construye un `ParsedInvoice` (`safe-parse.ts:238`). No hay campo `schemaVersion` en ningún objeto; la versión del paquete es `0.1.0` y el paquete es privado.

**Implicación:** los enums (`feVersion`, `tipoComprobante`, `ProposalAction`, `ApprovalDecision`, `GateVerdict.code`, `AuditEventType`, `AuditActorType`) son listas cerradas replicadas en la base (algunas) y en docs. Un 4.5 de Hacienda con campos nuevos será rechazado por `.strict()` en el primer parser que lo vea; agregar un miembro a un enum es aditivo en runtime pero potencialmente breaking para switches exhaustivos. Sin política escrita, no se sabe si eso es intencional (rechazar hasta actualizar) o un bug.

**Prueba propuesta:** documentar la política (por ejemplo "strict + subir versión menor del paquete por cada cambio de schema; agregar 4.5 solo con fixture y test") y un test de contrato por cada enum contra sus espejos SQL. Ver P5.

---

### QA-07 · APIs de Zod deprecadas · **Media**

**Dónde:** `primitives.ts:6` (`z.string().uuid()`) y `:7` (`z.string().datetime({ offset: true })`).

**Evidencia (lectura estática de `node_modules/zod/v4/classic/schemas.d.ts` de 4.6.7):**

```text
/** @deprecated Use `z.uuid()` instead. */        uuid(...)
/** @deprecated Use `z.iso.datetime()` instead. */ datetime(...)
```

**Implicación:** son APIs que Zod planea retirar; un upgrade mayor del rango permitido (`^4.6.7` no cubre 5, pero sí futuros 4.x) puede eliminarlas. El reemplazo además puede cambiar el comportamiento por defecto (por ejemplo, opciones de offset), así que conviene migrarlas con tests de equivalencia.

**Prueba propuesta:** migrar a `z.uuid()`/`z.iso.datetime({ offset: true })` y fijar con tests los mismos casos aceptados/rechazados que hoy.

---

### QA-08 · `GateVerdictSchema` es contrato declarado pero no aplicado · **Media**

**Dónde:** `approval.ts:27-41`; `gate.ts:190-235`; `fiscal-outbox/src/types.ts:46-48`.

**Evidencia:** `grep GateVerdictSchema` en todo el repo: solo `approval.ts`. `ApprovalGate.check()` devuelve literales tipados, nunca `GateVerdictSchema.parse(...)`. El discriminante está bien modelado:

| Entrada | Resultado (ejecutado) |
| --- | --- |
| `{allowed:true, approvalId:uuid, detail:"x"}` | FAIL `Unrecognized key: "detail"` |
| `{allowed:false, code:"NO_APPROVAL", detail:"x", approvalId:uuid}` | FAIL `Unrecognized key: "approvalId"` |
| `{allowed:false, code:"OTRO", detail:"x"}` | FAIL `expected one of "NO_APPROVAL"|"HASH_MISMATCH"|"REJECTED"|"INVALIDATED"` |

**Implicación:** el tipo TS protege en compile-time, pero un store o un adaptador que devuelva un objeto con forma distinta (por ejemplo `code` nuevo) no se detecta en runtime. `fiscal-outbox` consume el tipo confiado.

**Prueba propuesta:** parsear el veredicto en el borde de `check()` (o en el puerto de outbox) y un test de las dos ramas del discriminante.

---

### QA-09 · `UuidSchema` acepta mayúsculas y UUID nil · **Baja**

**Dónde:** `primitives.ts:6`; stores en memoria con `Map<string, ...>` (`approval-gate/src/store.ts:24-33`).

**Evidencia (ejecutada):**

```text
"123e4567-e89b-42d3-a456-426614174000"          true
"123E4567-E89B-42D3-A456-426614174000"          true
"00000000-0000-0000-0000-000000000000"          true
"123e4567-e89b-12d3-a456-426614174000" (v1)     true
"no-uuid"                                      false
```

**Implicación:** el schema acepta un UUID en mayúsculas, pero Postgres normaliza a minúsculas y los `Map` de los stores comparan el string exacto: `getProposal("123E...")` no encuentra `"123e..."` y devuelve `NO_APPROVAL`/`PROPOSAL_NOT_FOUND` en vez de resolver el id. No es un agujero de seguridad, pero sí un contrato ambiguo ("un UUID válido" no es "el mismo id").

**Prueba propuesta:** decidir si se normaliza a minúsculas en el schema (`z.uuid().transform(v => v.toLowerCase())`) o en el store, y testear búsqueda con mayúsculas.

---

### QA-10 · `MoneySchema`: único objeto no estricto y BigInt no serializable · **Baja**

**Dónde:** `money.ts:13-16`.

**Evidencia (ejecutada):** `MoneySchema.safeParse({amountMinor:100n, currency:"CRC", extra:1})` → **OK** y el dato resultante es `{"amountMinor":100n,"currency":"CRC"}` (el campo extra se descarta en silencio; el modo por defecto de `z.object` es *strip*, no *strict*). `JSON.stringify` del resultado lanza `TypeError: Do not know how to serialize a BigInt`.

**Implicación:** es el único schema de objeto sin `.strict()` y el único con `bigint`. Si un `Money` cruza un borde JSON (MCP, consola, outbox) se rompe en serialización; y un campo extra mal escrito se pierde sin error en vez de avisar.

**Prueba propuesta:** `.strict()` + test de que `MoneySchema` rechaza un campo extra; decidir la representación serializable (string decimal o `{amountMinor: string, currency}`) si `Money` va a cruzar MCP/HTTP.

---

### QA-11 · `FilaLibroSchema` valida la forma pero no el contenido · **Baja**

**Dónde:** `proposal.ts:8-21`.

**Evidencia (ejecutada):** esto pasa el schema:

```json
{"fecha":"no-es-fecha","emisor":"=cmd","cedulaEmisor":"abc","clave":"x","tipoDocumento":"???",
 "cuentaContable":"=","subtotal":1.5,"impuesto":0.1,"total":1e308,"moneda":"CRC"}
```

`Infinity`, `NaN` y `"EUR"` sí se rechazan (`z.number()` de Zod 4 exige finito; el enum de moneda está cerrado). Pero no se reutilizan `IsoDateTimeSchema`, `CedulaSchema`, `ClaveSchema`, `TipoComprobanteSchema` ni `CrCurrencySchema`, y los montos son `number` (float) mientras `MoneySchema` usa bigint en unidad menor.

**Implicación:** la fila que se congela en el hash y se escribe en el libro puede tener cédula/clave/tipo incoherentes y aritmética de coma flotante (`subtotal + impuesto !== total`); es la contracara del W2-26 y del W2-14 (fórmulas Excel) a nivel de contrato.

**Prueba propuesta:** reutilizar primitivas en `FilaLibroSchema` y un test con los peores casos (`=cmd`, `1.005`, fechas inválidas).

---

### QA-12 · La frontera MCP no reutiliza las primitivas · **Baja**

**Dónde:** `apps/wires-mcp/src/tools.ts:11-15, 45, 50, 55, 95-101`.

**Evidencia (lectura estática):** `inputSchema` es JSON Schema escrito a mano: `str()` solo pone `type: "string", minLength: 1`. `hacienda.consult_status.clave` acepta cualquier string no vacío (no los 50 dígitos de `ClaveSchema`); `lookup_taxpayer.cedula` acepta cualquier string; `cabys.lookup.codigo` no exige 13 caracteres. El handler solo revalida con `requireString` (no vacío).

**Implicación:** la validación fuerte vive solo en el paquete de dominio; un cliente MCP puede mandar `clave: "x"` y el error aparece recién en la regla o en Hacienda. Además hay dos definiciones del mismo contrato (Zod y JSON Schema manual) que pueden divergir sin test.

**Prueba propuesta:** generar el JSON Schema de las herramientas desde los schemas Zod (Zod 4 tiene `z.toJSONSchema`; no lo verifiqué en la versión instalada) o, como mínimo, un test que compare los campos requeridos/patrones del `inputSchema` contra las primitivas.

---

### QA-13 · Documentación que describe el contrato al revés · **Baja**

**Dónde:** `docs/wires/seguridad.md:73, 77`; `packages/approval-gate/migrations/` (vacío).

**Evidencia (lectura estática):**

- T5 dice de la bitácora: **"Diseñado (solo el esquema Zod; sin tabla, escritor ni verificador)"** (`seguridad.md:77`). Pero la tabla existe (`001_init.sql:223-267`), el verificador existe (`packages/core/src/audit-chain.ts:36-66`) y hay tests (`packages/core/tests/audit-chain.test.ts`).
- T4 cita `packages/approval-gate/migrations/001_approval_gate.sql` (`seguridad.md:73`), pero ese directorio está **vacío**; el ADR README aclara que la migración canónica es `packages/wires-core/migrations/001_init.sql` (`docs/wires/adr/README.md:22-23`).

**Implicación:** quien lea la documentación para saber qué contrato está probado se lleva la impresión contraria a la realidad; el estado "Implementado/Diseñado" no es confiable para decidir qué falta.

**Prueba propuesta:** corregir ambos bullets en el mismo PR que agregue los tests de contrato.

---

## Riesgos

| Riesgo | Escenario concreto | Se apoya en |
| --- | --- | --- |
| **R1 · Aprobación sobre contenido no persistible** | El agente arma una propuesta con `motivo` de 2001 caracteres; `contentHash` se calcula y una persona aprueba; el insert en Postgres falla por el `CHECK` de 2000. Queda una aprobación válida en memoria sobre algo que nunca existió en la base. | QA-02 |
| **R2 · Auditoría que no cuadra con la base** | Un escritor mapea `actorType` a `actor`; el primer evento `HUMAN` viola el `CHECK` de minúsculas y la ingesta muere sin evento (o el evento se pierde). | QA-03 |
| **R3 · Cambio de Zod cambia el contrato** | Un `pnpm update` de `zod` 4.6.7 a 4.x siguiente cambia el texto de un mensaje que un log o test compara; o elimina las APIs deprecadas. No hay tests que lo detecten. | QA-04, QA-07 |
| **R4 · Hacienda 4.5 rompe la ingesta** | Un comprobante 4.5 con un campo nuevo es rechazado por `.strict()` como `ERR_XML_INVALID_SCHEMA`; el enum `feVersion` no lo representa y no hay plan escrito. | QA-06 |
| **R5 · Dos definiciones de la misma identidad** | El arreglo de cédula alfanumérica se hace en `cr-id.ts` pero `ParteFacturaSchema` sigue aceptando cualquier string de 9-20; R3 normaliza y el schema no. | QA-05, QA-11 |
| **R6 · Id no encontrado por mayúsculas** | Un cliente externo manda el UUID en mayúsculas; el store en memoria no lo encuentra y la compuerta responde "no aprobada" aunque la aprobación exista. | QA-09 |
| **R7 · `Money` en MCP** | Si se expone `Money` por una herramienta MCP, `JSON.stringify` lanza y el request se cae. | QA-10 |
| **R8 · Falsa sensación de validación** | `GateVerdictSchema` y `AuditEventSchema` parecen contratos ejecutables pero nadie los ejecuta; un cambio de forma solo lo detecta TypeScript, y solo si el productor y el consumidor están en el mismo build. | QA-03, QA-08 |

## Propuestas

### P1 · Suite de contrato (prioridad Alta)

Archivo nuevo `packages/core/tests/schemas.test.ts`, table-driven por schema:

```ts
const contract = [
  { name: "ParsedInvoice", schema: ParsedInvoiceSchema, valid: invoiceFixture, extra: { extra: 1 } },
  { name: "Proposal", schema: ProposalSchema, valid: proposalFixture, extra: { extra: 1 } },
  // ...
] as const;

it.each(contract)("$name rechaza campos extra en la raíz", ({ schema, valid, extra }) => {
  expect(schema.safeParse({ ...valid, ...extra }).success).toBe(false);
});
```

Casos mínimos:

1. **Snapshot de forma:** `expect(Object.keys(Schema.shape)).toMatchInlineSnapshot()` por cada schema (y de cada objeto anidado). Detecta campos agregados/renombrados/eliminados. Alternativa a evaluar: `z.toJSONSchema(Schema)` como artefacto versionado.
2. **Rechazo de campos extra:** en raíz y en cada objeto anidado (`emisor`, `resumen`, `lineas[0].impuesto`, `filaLibro`, variantes de `GateVerdict`). La sonda ya demostró que la mayoría lo hace; el test lo fija.
3. **Golden valid fixture** por schema, incluyendo `GateVerdict` en sus dos ramas y `AuditEvent`/`AuditEventInput`.
4. **Límites espejo:** cada máximo/mínimo de `ProposalSchema` debe estar también en `ProposalContentSchema` (o derivarse de una base común).
5. **Invariantes cruzados:** `ACCEPT`/`PARTIAL` ⇒ `mensajeReceptorXml != null` (la misma regla del `CHECK`); moneda USD ⇒ `tipoCambio != null`.
6. **Mensajes estables:** asersionar `issue.code` + `issue.path`, nunca `issue.message`; si se define `errorMap`, asersionar el código de dominio.

### P2 · Un solo origen por primitiva (prioridad Media)

- `CedulaSchema` debe llamar a `normalizeCrIdentification` (importar de `cr-id.ts`) y `ParteFacturaSchema.numeroIdentificacion`/`FilaLibroSchema.cedulaEmisor` deben usar `CedulaSchema`.
- `FilaLibroSchema` debe reutilizar `IsoDateTimeSchema`, `ClaveSchema`, `TipoComprobanteSchema` y `CrCurrencySchema`.
- `ProposalContentSchema` debe derivarse de `ProposalSchema` con `.pick(...)` o de una base compartida, para que los límites no puedan divergir.
- `gate.ts` debe importar los máximos del schema en vez de redefinirlos.

### P3 · Contrato de errores (prioridad Media)

Definir un `errorMap` de Zod (o una función `toDomainError(issue)`) que devuelva códigos estables (`ERR_INVOICE_FECHA`, `ERR_PROPOSAL_MOTIVO_CORTO`, ...) y usar esos códigos en `safe-parse.ts` y en `api.ts` en vez de concatenar el mensaje de Zod. Test que garantice que el texto de Zod no se filtra al payload público.

### P4 · Validación en los bordes que hoy no la tienen (prioridad Media)

- `appendAuditEvent`: `AuditEventInputSchema.parse(draft)` antes de hashear.
- `ApprovalGate.check`: `GateVerdictSchema.parse(verdict)` antes de devolver.
- `MoneySchema.strict()` y decidir su representación JSON.

### P5 · Política de evolución (prioridad Media)

- Documento corto en `packages/core/README.md`: qué es contrato estable, qué es interno, cómo se agrega un enum, cómo se depreca.
- Exportar los enums como arrays `as const` (`TIPOS_COMPROBANTE`, `AUDIT_EVENT_TYPES`, `AUDIT_ACTOR_TYPES`) y testearlos contra el SQL de la migración.
- Para Hacienda: decidir explícitamente entre (a) mantener `.strict()` y subir versión del paquete por cada versión soportada, o (b) aceptar campos desconocidos en el sobre exterior con un registro de auditoría. Cualquiera sea, fijarlo con un fixture 4.5 sintético y un test.
- Eliminar los miembros inalcanzables de `feVersion` o hacer que el parser los produzca/documentarlos.

### P6 · Deuda de API de Zod (prioridad Baja)

Migrar `z.string().uuid()` → `z.uuid()` y `z.string().datetime(...)` → `z.iso.datetime(...)` con tests de equivalencia sobre la tabla de casos ya relevada.

### Prioridad sugerida

1. P1 (sin tests, todo lo demás es opinión).
2. P3 + P4 (errores y bordes sin validar).
3. P2 + P5 (duplicación y política de versión).
4. P6.

## Qué no verifiqué

- **No corrí la suite completa** (`pnpm test`) ni el typecheck: la tarea es de solo lectura y las sondas alcanzaron para el contrato de schemas. Los resultados de tests citados de wave-02 son de informes previos, no re-ejecutados acá.
- **No hay Postgres** en esta revisión: la interacción `actorType`↔`CHECK`, los `23514`/`23505` y el `CHECK` del Mensaje Receptor son por lectura de `001_init.sql`, no por ejecución.
- **No hay XSD oficial de Hacienda 4.4 ni 4.5** en el repo ni red para bajarlo: no pude confirmar qué campos trae un comprobante real y cuántos de ellos rechazaría `.strict()`. Los fixtures sintéticos no cubren TE/NC/ND (no existen en `evals/wires/synthetic`).
- **No probé `z.toJSONSchema`** en 4.6.7: la propuesta de snapshot por JSON Schema queda a evaluar.
- **No verifiqué versiones de Zod distintas de 4.6.7**: los mensajes y el comportamiento de `z.number()` con `Infinity`/`NaN` pueden cambiar entre minors.
- **No revisé todos los consumidores** (UI de la consola, demás apps) campo por campo: miré los que importan schemas de `@wires/core` según `grep`.
- **No toqué git**: el snapshot es el working tree tal como se leyó; los hashes de abajo lo fijan.

## Snapshot de archivos revisados (SHA-256)

```text
d317c2df7b67a87c23fecab5d5d2bc7faa61f36298e6e97da56b4df84a24b332  packages/core/src/schemas/primitives.ts
c6053f68e4070fe493fc8ee140d12525bf54e676eaab1c4e5c879402f79264a9  packages/core/src/schemas/invoice.ts
7035570866261d3865bc5697fc3391f11416dba5844d61976a91a9ee1724c4de  packages/core/src/schemas/proposal.ts
efed9a0a8147e3963638b9e75584b90c891bcbe1079f59588b29ada3ad15c2ae  packages/core/src/schemas/approval.ts
c0e3e2522abba87e628575bf84a47dd099c4daf6021a583b02587d0302f89dda  packages/core/src/schemas/audit.ts
efc2d14d46370adf91e15a4e0ffd54866eb4bb30f48980fba50cfbd676bc43ec  packages/core/src/money.ts
fa97e5d49263ea7acc003802cdc84c224de05fd8d9f1892b01905dc9a94cc1cd  packages/core/src/cr-id.ts
e42471f64b0bf57d5360fef6f07dcaead2d29c96069903cdbb877049a573bd6f  packages/core/src/index.ts
849c643be393b7efca775311b5a98c8178413fd219c76a3cf8918d1cc6aaa4bb  packages/approval-gate/src/gate.ts
8a9035d8ab3fbd3bd705dcc1a8a8501e5d80352b4bdf9fa20bbd2e08c3d2797d  apps/wires-mcp/src/tools.ts
1af4fda4d05c3b72d771a9563784d30d4dcf52afde8d7e88d8ff432ba0aec7cf  packages/wires-core/migrations/001_init.sql
```
