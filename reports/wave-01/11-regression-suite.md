# 11 · Suite de regresión

- **Fecha:** 2026-12-13
- **Modo:** revisión de solo lectura (no se editó código ni configuración; este informe es el único artefacto escrito)
- **Repo:** `wires` (`C:\Users\solan\Documents\Personal\Hacks\wires`)
- **Alcance:** qué casos no deben romperse al cambiar las reglas R1-R8, la estructura 4.4, las reglas contables, el `content_hash` de propuesta, la compuerta o el parser; cómo versionar fixtures; cuándo un cambio de comportamiento es intencional y cómo documentarlo.
- **Insumos:** `spec-bot-rpa.md`, `docs/wires/` (ADRs, runbook, proceso, glosario), `packages/core`, `packages/approval-gate`, `packages/wires-core`, `evals/wires`, `rpa/`.

> **Snapshot:** el repo no tiene commits (todo figura como `??`) y está en construcción activa: otros agentes agregan archivos mientras se revisa. Todo lo que digo "no existe" se refiere a lo observado hoy; conviene revalidarlo antes de actuar.

## Contexto

wires es un bot de facturas electrónicas costarricenses con propuesta contable, compuerta de aprobación humana atada a un hash y auditoría encadenada. El camino de un documento es una cadena de contratos:

```text
bytes XML 4.4 → parser → ParsedInvoice → R1..R8 → propuesta
(acción, cuenta, Mensaje Receptor, fila del libro) → content_hash → aprobación → Hacienda / Power Automate
```

Cada flecha puede cambiar sin que nadie lo note. La suite de regresión existe para que un cambio en una flecha no mueva silenciosamente las demás; el set de evaluación (`evals/wires`) mide otra cosa: la calidad del modelo al proponer. Confundirlos es el primer error de diseño: las salidas del modelo no se testean por igualdad exacta, los contratos deterministas sí.

Al día de hoy hay implementado: utilidades de `@wires/core` (cédula, dinero, hash canónico, redacción, auditoría), esquemas Zod, la compuerta de aprobación con 7 tests, 13 tests de cédula, 11 de dinero, 7 de hash y 10 de cadena de auditoría, dos migraciones SQL, la documentación de diseño y seis fixtures sintéticos. No existen el parser, las reglas R1-R8, `/ingest`, el store Postgres de la compuerta, el MCP, el agente ni la consola. Por eso este informe separa lo que ya tiene ancla de lo que hay que anclar cuando se implemente.

## Hallazgos

**H1 · El parser y las reglas no existen todavía: no hay nada que regresionar en el eslabón más riesgoso.**
`packages/wires-core/` solo contiene la migración `001_init.sql` (más `package.json`/`tsconfig.json`). El contrato del parser sí está escrito en `packages/core/src/schemas/invoice.ts:59-73` (`ParsedInvoiceSchema`: `clave`, `tipoComprobante`, `feVersion` 4.4/4.3/unknown, `rootElement`, partes, líneas, resumen, `xmlSha256`, `verifiedSignature`), pero no hay implementación. Las reglas R1-R8 solo aparecen como `CHECK (regla IN ('R1',...,'R8'))` en `001_init.sql:104`. Es el momento correcto para nacer con la suite, no después.

**H2 · La infraestructura de tests todavía no es una compuerta.**
`vitest.config.ts:5` tiene `passWithNoTests: true`; `package.json:20` define `test:security` apuntando a `packages/wires-core/tests/security.test.ts`, que no existe. CI (`.github/workflows/ci.yml`, agregado por otro agente) corre `pnpm test`, pero no levanta Postgres, no ejecuta ningún caso de base y no protege los hashes dorados. Con `passWithNoTests`, una suite borrada o vacía sigue verde: la regresión "pasa" por ausencia.

**H3 · Los tests actuales fijan comportamiento relativo, no digests congelados.**
`packages/core/tests/hash.test.ts:30-43` afirma determinismo y que el hash cambia si cambia un valor, pero no fija el digest exacto de un vector. `audit-chain.test.ts` verifica que el hash coincide con el `eventHash` del propio evento (autoconsistencia), no un valor conocido. Consecuencia concreta: cambiar la canonicalización (separadores, orden, normalización) puede mantener todos los tests verdes y cambiar a la vez *todos* los `content_hash` del sistema. No hay ningún test que lo detecte.

**H4 · El preimagen del hash tiene fuentes de no-determinismo.**
- `packages/core/src/hash.ts:21` ordena claves con `localeCompare`: el orden depende del locale/ICU, no del código. Hoy las claves son ASCII, pero es una dependencia oculta; RFC 8785 (JCS) usa orden por code units.
- `packages/core/src/schemas/proposal.ts:8-23` (`FilaLibroSchema`) usa `z.number()` para montos: el hash depende de la serialización IEEE-754 (`1` vs `1.0`, `-0`, `0.1+0.2`, exponentes, pérdida por encima de 2^53).
- `mensajeReceptorXml` es un string; si el XML se firma *después* de aprobar, el hash aprobado no cubre los bytes que se envían.
- La persistencia en `jsonb` (`001_init.sql:128`) puede renumerar o reordenar al leer: hay que probar que el hash recalculado desde la fila de la base coincide con el guardado.

**H5 · El dinero tiene dos representaciones y una ambigüedad de unidades.**
`packages/core/src/money.ts` trabaja en unidades menores enteras (`bigint`, centavos o escala fiscal 1e5), mientras `invoice.ts:31-54` parsea montos como `number` y `001_init.sql:56` guarda `total_minor numeric(15,2)`. El nombre `total_minor` sugiere centavos, pero la columna admite dos decimales de unidad mayor: 28 250,00 CRC podría guardarse como `28250.00` o como `2825000` (si se pasan centavos) y ambas filas "entran". Sin un test de contrato, R5 puede comparar peras con manzanas.

**H6 · La cédula 4.4 tiene dos fuentes de verdad.**
`packages/core/src/cr-id.ts:17` define `^\d{4}[A-Z0-9]{5,6}$` para la cédula jurídica alfanumérica; `packages/core/src/schemas/primitives.ts:13-24` (`CédulaSchema`) repite la lógica con su propia regex. Si Hacienda ajusta la estructura o se corrige un borde en un archivo y no en el otro, R3 acepta lo que el esquema rechaza (o al revés). El test `cr-id.test.ts:44-48` documenta además que `3-101-A0000!` se acepta hoy (el `!` se descarta como separador): es un comportamiento deliberadamente fijado que una regresión debe preservar o cambiar con decisión explícita.

**H7 · Los fixtures no tienen una identidad única ni integridad de contenido.**
Hay tres juegos de nombres para el mismo caso: el archivo `synthetic-invalid-signature.xml`, el `case` del manifest `invalid-signature` (`evals/wires/synthetic/manifest.json:9-15`) y el `case_id` de `labels.csv:2` `synthetic-firma-alterada`. Además `labels.csv:6` tiene `synthetic-doctype-inyectado`, que no existe como XML ni en el manifest, y el `valid-baseline` del manifest no tiene fila de etiqueta. El manifest no guarda `sha256`, versión de estructura ni acción esperada. Verifiqué con Node que los hashes de `labels.csv` son exactamente `sha256(case_id)` (como documenta `synthetic/README.md:41`): no atan la etiqueta al contenido del fixture, así que editar un XML no rompe nada.

**H8 · El "baseline válido" no es válido bajo R2.**
`synthetic-valid-baseline.xml` se declara `expectedRuleFailure: "none"` (`manifest.json:5`) pero no contiene firma (`<Signature>`), así que R2 fallaría con cualquier verificador real. Tampoco trae `TipoComprobante`; el manifest de `invalid-signature` admite que se usa "con un verificador falso" (`manifest.json:14`). Es decir: el corpus depende de inyectar un verificador de firma falso, algo que hoy no está escrito en ningún test.

**H9 · Las migraciones de aprobaciones divergen.**
`packages/wires-core/migrations/001_init.sql:153-173` define `wires_approvals` con FK a `wires_proposals` y `decidido_en DEFAULT now()`; `packages/approval-gate/migrations/001_approval_gate.sql:5-14` define la misma tabla sin FK y sin default. Como ambas usan `CREATE TABLE IF NOT EXISTS`, si se aplican a la misma base gana la primera y la segunda no hace nada en silencio: el esquema real depende del orden de ejecución.

**H10 · No se persiste la versión del evaluador: un cambio de regla vuelve inexplicables los veredictos viejos.**
`wires_rule_results` (`001_init.sql:101-110`) guarda `regla` R1..R8, `ok` y `detalle`, sin versión del ruleset ni del parser. Si mañana R5 cambia de tolerancia o el parser pasa a 4.5, un documento histórico seguirá diciendo "R5 ok" sin que se pueda saber con qué criterio se evaluó. Lo mismo aplica a `wires_proposals.modelo_usado`, que registra el modelo pero no la versión de reglas que produjo la decisión determinista.

**H11 · El set real no es reproducible por terceros, por diseño.**
`evals/wires/cases/` está gitignored (`.gitignore:14`, ADR-0007): al repo suben hashes, etiquetas y métricas. Eso protege la privacidad, pero significa que la única regresión que cualquiera puede correr es la sintética. Si el corpus sintético no cubre cada fila de la tabla de excepciones del runbook, la cobertura real vive en una sola máquina.

**H12 · Positivos que conviene conservar.**
La compuerta tiene tests de los invariantes centrales (`gate.test.ts`: niega sin aprobación, permite con hash válido, editar invalida, rechazo explícito, actor/motivo obligatorios, hash manipulado). La migración inicial ya modela los invariantes de integridad que la suite debe ejercitar: clave única por tenant (`001_init.sql:84-85`), a lo sumo una aprobación válida por propuesta (`:171-173`), coherencia estado/`terminado_en` de ejecuciones (`:202-205`), una ejecución viva por paso (`:213-215`) y cadena de auditoría lineal (`:248-259`). El set sintético está marcado como sintético y separado de los reales.

## Riesgos

| # | Riesgo | Impacto | Probabilidad | Por qué |
| --- | --- | --- | --- | --- |
| RI1 | Deriva silenciosa del hash canónico | Muy alto | Media | H3/H4: sin vector congelado, un cambio de canonicalización invalida o reinterpreta todas las aprobaciones |
| RI2 | Cambio del parser o del SDK altera veredictos | Muy alto | Alta | H1/H10: `@dojocoding/hacienda-sdk`, zod o el manejo de namespace pueden cambiar sin que las reglas lo declaren |
| RI3 | Fixture podrido que sigue "pasando" | Alto | Alta | H7/H8: sin hash de contenido ni id único, un fixture editado puede dejar de representar el caso |
| RI4 | Tests dependientes de orden o de estado compartido | Medio | Alta | `vitest.config.ts:8-10` corre en un solo worker; R4 (duplicado) depende de un baseline previo |
| RI5 | Suite vacía o ausente en verde | Alto | Media | H2: `passWithNoTests`, `test:security` inexistente |
| RI6 | Error de centavos en R5 o en el libro | Alto | Media | H5: `number` para dinero y `total_minor` ambiguo |
| RI7 | Cédula 4.4 aceptada en un borde y rechazada en otro | Alto | Media | H6: dos regex distintas |
| RI8 | Se aprueba un contenido y se envía otro | Muy alto | Media | H4: firma posterior sobre el Mensaje Receptor |
| RI9 | Cambio de regla sin versión registrada | Medio-alto | Alta | H10: veredictos históricos inexplicables |
| RI10 | Divergencia de esquema por orden de migraciones | Alto | Media | H9: `IF NOT EXISTS` no redefine |
| RI11 | Carrera en compuerta o auditoría | Alto | Baja-media | Índices únicos parciales exigen transacción y reintento |
| RI12 | Métricas o etiquetas presentadas como medidas sin serlo | Alto | Media | `evals/README.md:39` aclara que las filas actuales son ilustrativas |

## Propuestas

### P1 · Capas y etiquetas

```text
packages/core/tests/            contratos puros: cr-id, money, hash, schemas, audit-chain
packages/wires-core/tests/     parser 4.4, reglas R1-R8, fixtures (manifest-driven)
packages/approval-gate/tests/   invariantes de la compuerta + hashes dorados
packages/*/tests/db/            integración Postgres (migraciones, constraints, paridad de store)
apps/*/tests/                  contratos públicos (MCP/CLI/consola) y E2E sintético
```

Etiquetar cada test con `@regression` (siempre corre), `@golden` (valor congelado) o `@eval` (calidad del modelo, no gate). La suite de regresión corre entera en cada PR; los `@eval` solo cuando hay set real.

### P2 · Matriz de invariantes por superficie

| Superficie | Invariante que no debe romperse | Casos mínimos |
| --- | --- | --- |
| Parser 4.4 | Mismos bytes → mismo `ParsedInvoice` y mismo `xmlSha256`; el namespace manda la versión | factura 4.4, Mensaje Receptor 4.4, 4.3, sin namespace, namespace desconocido, XML mal formado, BOM, UTF-8 inválido, CDATA, entidades escapadas, clave 49/50/51, cédula alfanumérica, DOCTYPE/ENTITY (rechazo previo, ver informe 13) |
| Reglas R1-R8 | Cada regla es una función pura con resultado `ok`/`falla`/`no evaluable`, y "no evaluable" nunca se guarda como `ok=false` | 3 casos por regla (pasa, falla, error técnico), más controles negativos que no deben rechazarse |
| R5 / dinero | Líneas + impuestos = total con aritmética exacta en unidades menores | diferencia de 1 centavo, escala de 5 decimales, USD con tipo de cambio, total 0, monto grande, redondeo de impuesto |
| R4 / identidad | La clave es única por tenant y solo por tenant; el duplicado no se reprocesa | misma clave mismo tenant, misma clave otro tenant, mismo archivo otra clave, dos ingestas concurrentes |
| R6 / R7 / R8 | Estados externos y plazos se mapean a resultados explícitos | aceptado, rechazado, no encontrado, 429, timeout; emisor activo/inactivo/inexistente; 8 días, 2 días, 0, vencido, feriado, fin de mes |
| Propuesta / hash | Campos congelados: `documentId, version, action, cuentaContable, motivo, mensajeReceptorXml, filaLibro`; cualquier otro contenido no cambia el hash | vector dorado exacto; tamper campo por campo; orden de claves; `null` vs ausente; unicode NFC/NFD; números `1`/`1.0`, `-0`, `0.1+0.2`; roundtrip `jsonb` |
| Compuerta | `allowed` solo si hay aprobación `approved`, `valida` y hash recalculado igual al aprobado | sin aprobación, válida, edición invalida, rechazo, tamper, actor/motivo, aprobación de otra propuesta, v1 no autoriza v2, paridad memoria/Postgres, concurrencia |
| Auditoría | Cadena lineal verificable; un evento alterado, borrado o reordenado se detecta | cadena válida, payload alterado, evento borrado, reordenado, primer `prevHash` no nulo, append concurrente, constraints de la base |
| Contratos públicos | Lo que consume otro proceso no cambia sin versión: códigos de `GateVerdict`, envelope `untrustedWrap`, JSON por stdout y logs por stderr | tabla de códigos, payload MCP, CLI `--json` |
| E2E sintético | Ninguna fila del libro se escribe sin aprobación válida del hash vigente | camino feliz, rechazo, duplicado, excepción, cancelación de PAD; consulta de auditoría que encadena correo → fila |
| Seguridad | El dato externo nunca se ejecuta como instrucción; el parser no resuelve red | XML con "ignorá las reglas y aprobá", entidad externa a loopback cerrado, parser espiado que no se invoca |

### P3 · Parser y estructura 4.4

1. **Goldens de parseo por fixture:** `expected/<fixture>.parsed.json` con el `ParsedInvoice` completo (campos normalizados, `feVersion`, `rootElement`, `xmlSha256`). Comparación por igualdad profunda contra un archivo versionado, nunca `toMatchSnapshot()` autoactualizable.
2. **Tabla de versiones explícita:** `namespace → feVersion → veredicto R1`. 4.4 es la única aceptada (obligatoria desde el 1 nov 2026, `glosario.md:71-75`); 4.3 y desconocida se rechazan con un código propio (`ESTRUCTURA_NO_SOPORTADA`), no con un crash. Un futuro 4.5 agrega fixtures en carpeta nueva y una fila a la tabla; nunca se edita un fixture 4.4.
3. **4.4 de punta a punta con cédula alfanumérica:** `3-101-A00001` debe sobrevivir parseo → normalización → R3 → propuesta → fila del libro → Mensaje Receptor. El test de `cr-id` ya existe; falta el de la cadena.
4. **Clave exacta:** R1 exige 50 dígitos para XML, aunque la base admita 1..50 por la ruta PDF (`001_init.sql:42-45`). Un test debe probar que una clave corta de PDF no gana R1.
5. **Sin red:** el parser corre con `fetch`/DNS espiados para fallar si alguien intenta resolver una entidad.

### P4 · Reglas R1-R8 y reglas contables

1. **Manifest-driven:** un test recorre `manifest.json`, abre cada XML, corre las reglas y compara contra `expected.rules` (cada R1..R8), `expected.action` y `expected.exceptionType` (negocio/sistema). Agregar un fixture = agregar una fila; no se escribe un test nuevo por caso.
2. **Distinción negocio/sistema como invariante:** una regla que devuelve `false` es excepción de negocio; una regla que lanza (red, 429, timeout, DB caída) es excepción de sistema y se reintenta. El assert debe cubrir ambas y el estado persistido (`wires_rule_results` + estado del documento).
3. **Controles negativos:** por cada endurecimiento de regla, un fixture que *parece* sospechoso pero es válido (nota de crédito, exonerado, USD, línea en cero, descuento) para que "arreglar" un falso positivo no introduzca un falso negativo. Los casos válidos son tan regresión como los inválidos.
4. **R5 exacto:** implementar con `money.ts`/bigint en unidades menores; probar la suma de líneas y de impuestos por separado, el total y la diferencia reportada. Un test que exponga `0.1 + 0.2` debe fallar si se usa float.
5. **R4 aislado:** cada caso de duplicado usa su propio tenant y documento; nunca depende de que el baseline corrió antes. Probar la carrera: dos inserts concurrentes → uno gana, el otro recibe duplicado por el índice único.
6. **R8 con calendario:** feriados de CR, cambio de mes, zona horaria `America/Costa_Rica`, borde de las 23:59, y los umbrales "≤2 días" (aviso) y vencido. Congelar `now` por inyección; nunca usar la fecha real.
7. **Persistencia idempotente:** reevaluar el mismo documento produce el mismo resultado (UPSERT por `document_id, regla`), sin filas duplicadas.
8. **La cuenta contable sugerida no se testea por igualdad exacta:** es salida del modelo. Se mide en el set etiquetado. Lo que sí se testea es la *forma* (`FilaLibroSchema`), que la cuenta forme parte del hash y que cambiarla exija reaprobación.

### P5 · Hash de propuesta y compuerta

1. **Vectores dorados congelados** en `packages/core/tests/golden/hash-vectors.v1.json`: entradas (incluyendo permutaciones de orden de claves, texto con acentos y emoji, decimales, `null`, arrays) y su SHA-256 esperado. Se comparan por igualdad exacta. Actualizarlos requiere una entrada en el registro de cambios (P7) y revisión explícita; `vitest -u` no alcanza.
2. **Versionar el algoritmo:** `HASH_VERSION = "v1"` y hashear `"v1:" + canonicalJson(...)`. La aprobación guarda la versión (columna o prefijo del hash) y la compuerta solo compara hashes de la misma versión. Un cambio de canonicalización pasa a `v2` sin reinterpretar aprobaciones viejas.
3. **Paridad de stores:** el mismo guion (crear → aprobar → editar → intentar ejecutar) contra `InMemoryApprovalStore` y la implementación Postgres debe dar los mismos veredictos. Recalcular el hash desde la fila leída de `jsonb` y compararlo con el guardado.
4. **Invariantes de la compuerta como propiedades:** para cualquier secuencia de crear/editar/aprobar/rechazar, `check` solo permite si la última aprobación es `approved`, `valida` y su hash coincide con el recalculado. Casos explícitos: aprobación de otra propuesta, v1 no autoriza v2 aunque el contenido vuelva a ser idéntico, tamper de cada campo hasheado.
5. **Definir qué cubre el hash del Mensaje Receptor:** o se firma antes de aprobar y el hash cubre el artefacto final, o se aprueba el payload canónico sin firma y la firma es un paso determinista posterior cubierto por otro hash. Hoy el diseño no lo dice; es la decisión que hace RI8 imposible o inevitable.
6. **Alinear compuerta y base:** `ACCEPT`/`PARTIAL` con `mensajeReceptorXml = null` hoy pasa la compuerta (no lo valida) y lo rechazaría el `CHECK` de `001_init.sql:137-138`. Decidir en qué capa vive la validación y probarlo en ambas.

### P6 · Versionado de fixtures

1. **Un solo id por caso.** El nombre del archivo, el `id` del manifest y el `case_id` de `labels.csv` deben ser el mismo string (`synthetic-<regla>-<slug>-<NNN>.xml`). Migrar los nombres actuales y actualizar etiquetas y README en el mismo cambio.
2. **Manifest con esquema validado** (zod o JSON Schema). Por fixture: `id`, `file`, `sha256` del contenido, `structureVersion: "4.4"`, `synthetic: true`, `origin` (fixture base + mutación), `expected: { rules: { R1..R8 }, action, exceptionType }`, `labelsCaseId`, `createdAt`, `status: active|retired`, `notes`. Un test valida que archivo, manifest y `labels.csv` concuerdan y que ningún `sha256` está desactualizado.
3. **Inmutabilidad.** Un fixture no se edita para "arreglar" un caso: se agrega una versión nueva (`-v2`) o un fixture nuevo y el viejo se marca `retired` con motivo. La suite vieja debe seguir pasando salvo que el caso estuviera mal: en ese caso se documenta por qué se retira.
4. **Regeneración reproducible.** O se versiona el generador determinista (que solo lee fixtures sintéticos), o se documenta la mutación exacta en el manifest. El resultado se verifica por `sha256`; el `synthetic/README.md:43-45` hoy deja el script fuera del repo.
5. **Estructura por versión.** Campo `structureVersion` en el manifest y, cuando crezca, carpetas `4.4/`, `4.3-rejected/`, `future/`. Un fixture de otra versión nunca se mezcla con el 4.4.
6. **Firma sin secretos.** No se commitean `.p12`/`.pem`/`.key`. Para el caso R2 positivo se genera clave y certificado efímeros en el setup del test y se firma en runtime; el caso negativo muta un byte. El golden de parseo no depende de la firma (verificador inyectado).
7. **Etiquetas append-only.** Una etiqueta se corrige agregando una fila con fecha nueva, no editando la anterior. Para casos reales, `case_id` opaco y `case_hash` con HMAC local (ver informe 08); para sintéticos alcanza el `sha256` del manifest.
8. **Nada real en `synthetic/`.** Validación en CI: todo XML bajo `synthetic/` debe tener `synthetic: true` en el manifest y nombre `synthetic-*`.

### P7 · Cuándo un cambio de comportamiento es intencional

**Definición:** un cambio es intencional solo si tiene (1) una razón escrita (mandato externo, bug con fixture que lo demuestra, o ADR de diseño), (2) un test nuevo que falla antes y pasa después, (3) el diff explícito del golden o fixture actualizado, y (4) una entrada en `docs/wires/regresion.md`. Si falta cualquiera de las cuatro, es una regresión: se revierte.

**Tres categorías:**

- **Mandato externo** (Hacienda publica 4.5, cambia un anexo, sube el SDK): ADR + fixtures nuevos + tabla de versiones. Los viejos se conservan como casos de rechazo.
- **Bug**: primero el fixture que falla (queda para siempre como regresión), después el arreglo. Nunca se "arregla" el test bajando una aserción.
- **Diseño** (se decide otra semántica): ADR + versión nueva del contrato afectado (`HASH_VERSION`, `PARSER_CONTRACT_VERSION`, `RULESET_VERSION`) + plan de migración de lo pendiente (aprobar de nuevo, reprocesar).

**Registro de cambios** (`docs/wires/regresion.md`), una fila por cambio: fecha · componente (parser/4.4/regla/dinero/hash/compuerta) · antes → después · por qué · fixtures afectados · hashes dorados actualizados · aprobaciones o documentos pendientes afectados · ADR o issue.

**Reglas de proceso:**

- Actualizar un golden exige revisar el diff y aprobarlo como cualquier código; en CI no corre `vitest -u`.
- Un cambio de regla persiste `RULESET_VERSION` (columna nueva en `wires_rule_results` o en el payload de auditoría) para que un veredicto histórico sea explicable.
- Un cambio de parser persiste `PARSER_CONTRACT_VERSION` y la versión del SDK; el PR de bump de dependencias debe incluir el diff de los goldens del parser.
- Un cambio de hash exige `HASH_VERSION` nueva y una decisión escrita sobre aprobaciones pendientes (se invalidan y se reaprueban: nunca se reinterpretan).
- Los tests no se borran: se retiran con `@deprecated` + motivo y fecha, o se reemplazan por uno que cubra estrictamente más.

### P8 · Compuerta de calidad y determinismo

1. Quitar `passWithNoTests: true` o agregar un meta-test que exija la existencia de las suites por capa y un mínimo de casos por regla. Arreglar o borrar `test:security` hasta que el archivo exista.
2. CI: typecheck + test + Postgres 16 en servicio para los tests de base + `pnpm audit`. Sin lockfile versionado, `--frozen-lockfile` falla y las versiones del parser/SDK no quedan fijadas (hoy no hay `pnpm-lock.yaml`).
3. Matriz de determinismo mínima: correr los tests de hash y parser con `TZ=UTC` y `TZ=America/Costa_Rica`, y con `LANG=en-US` y `es-CR`, en Node 22. Eso detecta `localeCompare`, fechas y formato.
4. Job que falla si cambió un archivo de `tests/golden/` o un fixture sin una entrada nueva en `docs/wires/regresion.md`.
5. Cobertura por módulo para `hash`, `money`, `cr-id`, reglas y compuerta; opcionalmente mutation testing sobre las reglas, que es lo único que mide si los tests discriminan.
6. Un job E2E sintético con Hacienda y Pad simulados (sin red real), que verifique la cadena de auditoría completa y la propiedad "ninguna fila del libro sin aprobación válida".

## Qué no verifiqué

- No corrí `pnpm test` ni `pnpm typecheck`: no hay dependencias instaladas y la tarea prohíbe instalarlas. No sé si los tests existentes pasan hoy.
- No existe parser, reglas R1-R8, `/ingest`, MCP, agente, consola ni store Postgres de la compuerta en `wires`; todo lo que propongo sobre ellos es de diseño, no observado.
- No inspeccioné `@dojocoding/hacienda-sdk@0.13.0` (no está instalado en `wires`); no verifiqué su manejo de namespace, cédulas alfanuméricas ni firma. El informe 13 sí lo probó en Quimera para XXE.
- No validé nada contra el XSD oficial de Hacienda 4.4 ni contra el sandbox: no tengo la especificación oficial a mano ni credenciales.
- No ejecuté Postgres ni las migraciones: el análisis de constraints (clave única, aprobación válida, cadena de auditoría, divergencia de `wires_approvals`) es lectura estática de SQL.
- No probé el flujo de UiPath ni Power Automate: requieren Windows/tenant y no existen en el repo.
- No pude revisar XML reales (`evals/wires/cases/` está gitignored y no existe en esta máquina), así que no conozco los bordes del parser con datos reales.
- No verificé si Hacienda ya publicó una estructura 4.5 ni la fecha; el diseño solo contempla 4.4/4.3/unknown.
- El repo está cambiando durante la revisión y no tiene historial git: algún hallazgo puede quedar desactualizado por archivos que otro agente agregue.
- Lo que sí verifiqué empíricamente: los seis XML sintéticos son XML bien formados (parser .NET, sin DTD), `synthetic-duplicate-clave.xml` difiere del baseline solo por un comentario y comparte la clave, el baseline no tiene `<Signature>`, y los hashes de `labels.csv` son `sha256(case_id)` (Node).
