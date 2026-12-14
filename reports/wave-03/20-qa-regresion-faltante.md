# 20 · QA: pruebas de regresión que faltan

- **Fecha:** 2026-12-14
- **Modo:** revisión de solo lectura. No se editó código, configuración ni fixtures; este informe es el único artefacto escrito.
- **Repo:** `C:\Users\solan\Documents\Personal\Hacks\wires` (árbol en construcción activa: otros agentes agregan archivos mientras se revisa; los números de línea son de este corte).
- **Alcance:** qué pruebas de regresión faltan para que no se vuelva a romper cada uno de estos seis invariantes: (1) hash canónico con digests dorados, (2) versión por documento, (3) invalidación de aprobación, (4) XXE, (5) clave duplicada concurrente, (6) plazos multi-TZ.
- **Insumos:** `packages/core`, `packages/approval-gate`, `packages/wires-core`, `packages/fiscal-outbox`, migraciones SQL, `vitest.config.ts`, `.github/workflows/ci.yml`, `docs/wires/`, e informes previos (`reports/wave-01/09,11,16`, `reports/wave-02/01,02`).
- **Método:** lectura estática de código y pruebas; ejecución de la suite existente; sondas con `tsx` sobre los módulos reales (sin escribir archivos en el repo); `deadline.test.ts` bajo distintas `TZ`.

## Contexto

La línea base de hoy es verde: `corepack pnpm test` da **16 archivos y 147 pruebas que pasan** en este host. Ese verde no demuestra que los invariantes estén cubiertos. Una prueba de regresión sirve solo si **falla cuando el comportamiento cambia**; muchas de las actuales afirman relaciones (determinismo, "cambió", "no es igual") en vez de valores congelados, o prueban una sola forma del ataque.

Los seis temas elegidos son precisamente los contratos de los que cuelga la garantía central del producto ("no se ejecuta nada sin la aprobación exacta") o la corrección fiscal (plazo, duplicado):

```text
XML externo → parser seguro → R1..R8 → propuesta → content_hash → aprobación → Hacienda / PAD
                  (XXE)              (duplicado)   (hash dorado)  (versión + invalidación)
                                                   plazo de 8 días hábiles (TZ)
```

La configuración de pruebas corre secuencialmente (`vitest.config.ts:6-7`, `fileParallelism: false`, `maxWorkers: 1`), así que los casos concurrentes deben escribir `Promise.all` explícito, como ya hace `ingest.test.ts:49-59`. Además `vitest.config.ts:5` mantiene `passWithNoTests: true`: una suite borrada sigue en verde.

## Hallazgos

### H1 · El hash canónico no tiene ni un digest dorado

**Qué hay hoy.** `packages/core/tests/hash.test.ts:8-28` compara entradas entre sí (orden de claves, anidamiento, arrays); `:30-44` afirma que el hash es determinista, con formato de 64 hex y que cambia si cambia un valor. El único valor literal es el SHA-256 estándar de `"abc"` (`hash.test.ts:46-51`), que no pasa por la canonicalización. `audit-chain.test.ts:69-84` verifica autoconsistencia (`hashAuditEvent(evento) === event.eventHash`), no un valor conocido. `gate.test.ts:55` solo usa `not.toBe`. No existe ningún directorio `tests/golden/` ni archivo de vectores en el repo (grep `golden|dorad` sobre `packages/`: sin resultados).

**Por qué importa.** `sha256CanonicalJson` es la raíz del `content_hash` de la compuerta (`packages/approval-gate/src/gate.ts:37-39`) y del hash de auditoría. Un cambio en `packages/core/src/hash.ts` (por ejemplo el orden por `localeCompare` de `hash.ts:21`, o la semántica de `JSON.stringify` de `hash.ts:29-31`) puede mantener toda la suite verde y cambiar a la vez **todos** los hashes del sistema: aprobaciones pendientes que dejan de validar, o peor, dos contenidos distintos colapsando al mismo hash canónico.

**Sonda (módulo real, `tsx`, Node v24.22.3).** Un vector con claves que discriminan `localeCompare` de orden por code units:

```text
entrada:            { a: 1, B: 2, "á": 3, Z: 4, _x: 5 }
canónico hoy:       {"_x":5,"a":1,"á":3,"B":2,"Z":4}   → 2a2c2600f6172cb1629b544325a757989671d21bf269d858f76c1f8fc314b824
orden por code units{"B":2,"Z":4,"_x":5,"a":1,"á":3}   → 5e514bfb94227dcf0daa24311685cd0441aa50589e86b85bcae362a09a75d245
```

Hoy ninguna prueba distingue esos dos strings.

**Vectores candidatos, calculados con el módulo real** (sirven de borrador para `hash-vectors.v1.json`; hay que revisarlos y commitearlos, no copiarlos a ciegas):

| id | entrada | string canónico | SHA-256 |
| --- | --- | --- | --- |
| A-order | `{b:2,a:1,c:3}` | `{"a":1,"b":2,"c":3}` | `e6a3385fb77c287a712e7f406a451727f0625041823ecf23bea7ef39b2e39805` |
| B-nested | `{outer:{z:1,a:{y:true,x:null}}, first:"v"}` | `{"first":"v","outer":{"a":{"x":null,"y":true},"z":1}}` | `9ce9fd73f63975251a8b600c8d3141461521ac0c64dc33ed6f97a6729de32112` |
| C-nfc / C-nfd | `{s:"é"}` compuesto / descompuesto | `{"s":"é"}` / `{"s":"é"}` (mismo texto visible) | `86028b41ba792eaf82aa26a45b218f6734f7f1096a86f1746c8296e088a0ccb4` / `1fc0bd7cc93fca8092a2041d7d01842876422aa7e2838acf42c14578e9f2be05` |
| D-float-sum / D-float-03 | `{n:0.1+0.2}` / `{n:0.3}` | `{"n":0.30000000000000004}` / `{"n":0.3}` | `1d8a8e16d9ee625f1fb5ef505413efa212cc020b272ed0f9b3d3d81acf593fde` / `399299ae7e87ca72e1e92fa63506ae95c4c338e80135e2069edb3594e72715c5` |
| E-null / E-absent | `{a:null,b:1}` / `{b:1}` | `{"a":null,"b":1}` / `{"b":1}` | `c0bf82ad036cb0a5a03d6759c1b7b8b1f70a39b32dd96ed3977c7f2831ee3b56` / `eb8ed3ccb5023093b56f490a46501e88d09736687e609fdbc1c71b3df8b9ccd3` |
| F-undefined | `{a:undefined,b:1}` | `{"b":1}` (idéntico a E-absent) | `eb8ed3ccb5023093b56f490a46501e88d09736687e609fdbc1c71b3df8b9ccd3` |
| G-big1 / G-big2 | `{n:9007199254740993}` / `{n:9007199254740992}` | `{"n":9007199254740992}` (ambos) | `66c87d9cb3014e05a11baa97df62282d89d425f22ee15816577c84534e2ef1bb` |
| H-array / H-array-rev | `[1,2]` / `[2,1]` | `[1,2]` / `[2,1]` | `49a64717d5d4cb19952e6eac2946415cf6879adacf9908e7d872332d32c6e684` / `af1a1fc110b6094c48582b0ef83553cb7908d7a4365424eef28e76ef6c88d630` |
| I-emoji | `{s:"💸"}` | `{"s":"💸"}` | `09ec03410a44026131024737ff13a9ee07589fe2e21cf1a51afdbcc13cf33b42` |
| J-comma / J-comma2 / J-space | `{xml:"<Total>1300</Total>"}` y variantes | `{"xml":"<Total>1300</Total>"}` / `…1,300…` / `…1300 …` | `95faedea135984abd39dbab2cc113d5e8d3c2f4e1bf65e6ce90ca406931502fc` / `a7410eaffa11b0c49160cafe95c4b91c10d30ebb0a9538e62a4c768443b85317` / `bee54eb3fabd133ec0654bc837d6a1dc64ed1bc2b208f3848270a17e72754799` |
| K-locale-keys | `{a:1,B:2,"á":3,Z:4,_x:5}` | `{"_x":5,"a":1,"á":3,"B":2,"Z":4}` | `2a2c2600f6172cb1629b544325a757989671d21bf269d858f76c1f8fc314b824` |

Y para la propuesta completa (contenido del `setup` de `gate.test.ts:10-19`), vía `ApprovalGate.contentHash`:

| id | variación | digest |
| --- | --- | --- |
| P-v1 | contenido base, versión 1 | `5a82dc9e9cc2c8316ff38511c0f236596f4dc5c410be889f9bf880e29aed6fa0` |
| P-xml-space | un espacio final dentro de `mensajeReceptorXml` | `edbcd5e5051f2c0808b7fc6746e72dd7b3235c6b515f818ddb6dc2959c65fed6` |
| P-v2 | `version: 2` | `74d90f697aaa2892b612e5f99414d3f31b52f8d85e854d0e22950d310a73aaa8` |
| P-otro-doc | `documentId` distinto | `960cb56b7c53ccd9217966765e3f844e19df001f90b4ec67a818c506ec14b71f` |

**Falta además:** pruebas de mutación mínima campo por campo de `ProposalContent` (hoy solo hay un tamper de `cuentaContable` en `gate.test.ts:127-142`), ida y vuelta por `jsonb` (guardar, releer, rehashear), y vectores compartidos con la reimplementación de Power Automate o SQL (si existe).

### H2 · La versión por documento no está probada más allá del camino feliz de una sola instancia

**Qué hay hoy.** `createProposal` deriva la versión de la propuesta vigente bajo un lock en proceso (`gate.ts:51-53`); `editProposal` calcula `current.version + 1` (`gate.ts:109`); `assertLatest` impide operar sobre una versión superada (`gate.ts:283-289`). El store en memoria desempata versiones iguales por orden de inserción (`store.ts:36-45`, comparación estricta `>`). La migración sí declara unicidad: `version > 0` (`001_init.sql:123`), `UNIQUE (document_id, version)` (`:136`) e índice `(document_id, version DESC)` (`:142`).

**Qué prueban hoy.** `gate.test.ts:45-62` (editar crea v2), `:79-90` (no aprobar la vieja), `:159-175` (no editar una reemplazada). Nada más.

**Sonda (dos instancias de `ApprovalGate` compartiendo un store, como dos procesos):**

```text
GATE dos instancias: versiones = [ 1, 1 ] | ids distintos = true | vigente = 1
```

Es decir: la invariante "versión única y creciente por documento" la garantiza hoy el índice de Postgres, no la compuerta ni el store de memoria; `latestProposalForDocument` devuelve la primera insertada cuando hay empate.

**Casos que faltan:**

1. Dos documentos distintos mantienen secuencias independientes (el documento B empieza en 1 aunque A esté en 5).
2. Secuencia create → edit → create → edit: 1, 2, 3, 4 sin huecos ni retrocesos.
3. Dos `createProposal` concurrentes sobre el mismo documento: o se serializan (2 y 1) o la segunda recibe un error explícito, nunca dos v1.
4. El store en memoria rechaza `(documentId, version)` repetida igual que Postgres (o la divergencia está documentada y probada como tal).
5. Integración Postgres: violación `23505` mapeada a un código de la compuerta, no un error crudo.
6. `version` entra al hash: cambiar solo `version` cambia el digest (ya hay valor en H1, P-v2) y una aprobación de v1 no autoriza v2.

### H3 · La invalidación de aprobación se prueba con una aserción débil y sin carreras

**Qué hay hoy.** `gate.test.ts:45-62` edita después de aprobar, pero la aserción acepta **dos** códigos:

```ts
expect(["INVALIDATED", "NO_APPROVAL"]).toContain(verdict.code);   // gate.test.ts:60
```

Aceptar `NO_APPROVAL` deja pasar una regresión en la que la aprobación vieja desaparece en vez de quedar invalidada como evidencia. `gate.test.ts:64-77` solo compara hashes; `:144-157` muta la aprobación rechazada devuelta por el store (ya cubierto porque el store clona); `:177-190` edita la explicación.

**Qué falta:**

1. Afirmar el código exacto `INVALIDATED` y que `store.latestApproval(v1.id).valida === false` (la fila queda como evidencia, no se borra).
2. Aprobar v1 → `createProposal` v2 → `check(v1)` negado y `check(v2)` sin aprobación; aprobar v2 → `check(v2)` permitido (re-aprobación feliz).
3. Dos `decide` seguidos sobre la misma propuesta: solo la última aprobación queda válida; dos `decide` concurrentes en **dos instancias** de la compuerta no pueden dejar dos `valida = true` (hoy el lock es por instancia, `gate.ts:30`; la sonda de `reports/wave-02/01-review-approval-gate.md` A3 ya confirmó la carrera).
4. `decide` concurrente con `editProposal`: ninguna aprobación válida puede quedar sobre una propuesta superada.
5. Una aprobación de la propuesta A (incluso con contenido idéntico) nunca autoriza B ni otra versión: el hash incluye `documentId` y `version`.
6. Rechazar → editar → la nueva versión no hereda el rechazo ni la aprobación.
7. `latestApproval` ordena por fecha/id, no por orden de inserción (`store.ts:57-61` devuelve el último insertado).
8. Ida y vuelta por el store Postgres (cuando exista): `valida` persistida y `check` tras "reinicio".

### H4 · XXE: una sola forma del ataque y ninguna prueba de "no hubo I/O"

**Qué hay hoy.** `safe-parse.ts:12` define `XXE_PATTERN = /<!DOCTYPE|<!ENTITY/i`; `:41-54` lo rechaza antes de parsear; `:129` es la primera línea de `parseIncomingInvoice`; el parser se configura con `processEntities: false` y `htmlEntities: false` (`:163-171`). Pruebas: `safe-parse.test.ts:26-30` (DOCTYPE con ENTITY a `file:///c:/windows/win.ini`), `:48-51` (versión y tamaño), `security.test.ts:14-23` (billion laughs dentro del runtime), `ingest.test.ts:71-80` (se archiva sin crear documento).

**Qué falta:**

1. `<!DOCTYPE foo SYSTEM "http://127.0.0.1:puerto/x.dtd">` **sin** `<!ENTITY` en el documento (la entidad vendría del DTD externo).
2. Casos con mayúsculas mezcladas (`<!doctype`, `<!Entity`) y entidades parámetro (`<!ENTITY % x SYSTEM …>`).
3. Prueba de **no I/O**: un servidor loopback que cuente pedidos y un espía de `fs`, afirmando cero accesos para cada variante; hoy solo se verifica que la función lanza.
4. Que el parser **no se invoque** sobre un XML rechazado (orden guard → validate → parse), y que con la guarda desactivada `processEntities:false` sigue sin resolver entidades (defensa en profundidad).
5. Código exacto `ERR_SEC_XXE_REJECTED` en `parseIncomingInvoice` (hoy `safe-parse.test.ts:29` compara el mensaje `/DOCTYPE|ENTITY/`, no el código).
6. Un XML con namespace 4.4 y clave válida pero DOCTYPE: debe rechazarse por XXE y no por otra razón (aislar la causa).
7. Falsos positivos documentados: `<!-- <!DOCTYPE foo> -->` y texto `&lt;!ENTITY` en un comentario (el informe `wave-02/02-review-wires-core.md` W2-19 ya confirmó que hoy se rechazan como XXE).
8. Límite de tamaño exacto (`MAX_XML_BYTES` justo y +1) y con multibyte (un string de emojis cuya longitud en caracteres no supera el límite pero en bytes sí); `assertSafeXml` acepta un `byteLength` externo que hoy nadie prueba.
9. Codificaciones: XML UTF-16 decodificado como latin1 (NULs entre caracteres) no debe saltarse la guarda ni llegar al parser en un estado inseguro; BOM al inicio.
10. Entidades anidadas (billion laughs) al nivel de `parseIncomingInvoice`, no solo del runtime.

### H5 · Clave duplicada concurrente: el lock es por instancia y el índice único no se ejercita

**Qué hay hoy.** `IngestService` serializa por `tenantId:clave` con un `KeyedLock` **de instancia** (`ingest.ts:50,81-83`), hace el pre-chequeo con `store.findByClave` (`:92-111`) y recién después (con reglas de por medio, todas con `await`) guarda el documento (`:162-188`). El store en memoria no tiene unicidad (`store/memory.ts:10-12`), el puerto no la exige (`ports.ts:101-107`) y la migración sí crea `UNIQUE (tenant_id, clave)` (`001_init.sql:83-85`). No hay `catch` de la violación `23505` en `ingest.ts` (grep: solo hay catch del parser y de reglas).

**Qué prueban hoy.** `ingest.test.ts:49-59`: dos ingestas concurrentes con la **misma instancia** de servicio (el lock las serializa); `:61-69`: reingesta secuencial. `KeyedLock` no tiene ni una prueba propia (grep sobre el repo: solo se importa y usa).

**Sonda (dos `IngestService` compartiendo el store, como dos robots o dos procesos):**

```text
INGEST dos instancias: estados = [ 'EN_REVISION', 'EN_REVISION' ] | ids distintos = true | pendientes = 2
```

En memoria se duplica el documento en silencio; contra Postgres la segunda inserción explotaría con `23505` sin evento de auditoría ni traducción a `DUPLICADO` (el estado que el runbook espera: `docs/wires/runbook.md:38-40`).

**Casos que faltan:**

1. Dos instancias concurrentes: un solo documento y estados `EN_REVISION` + `DUPLICADO`.
2. Misma clave, **otro tenant**: ambos se aceptan (la unicidad es por tenant).
3. Duplicado con XML distinto (mismo `Clave`, otro contenido, como `synthetic-duplicate-clave.xml`): devuelve el documento existente sin pisar `xmlSha256` ni reglas.
4. Excepción de sistema no persiste y el reintento de la misma clave sí procesa (`ingest.test.ts:92-104` ya verifica que no quedó fila, no que el reintento funcione).
5. `KeyedLock` como unidad: misma clave se serializa en orden FIFO, claves distintas corren en paralelo, una función que rechaza libera el lock, y el `Map` no retiene cadenas terminadas.
6. Integración Postgres del índice único: la segunda inserción se traduce a resultado de negocio, con un solo asiento de auditoría por documento.
7. La rama R4-rojo no debe crear un documento nuevo (hoy `ingest.ts:146-188` sigue hasta `saveDocument`; ya reportado como W2-04).

### H6 · Plazos multi-TZ: el código es TZ-independiente, pero la suite no corre en varias TZ y un test depende del host

**Qué hay hoy.** `deadline.ts` está escrito para no depender del host: offset fijo de Costa Rica (`-6h`, `:13`), `civilOf`/`instantOf` (`:29-39`) y todos los cálculos con getters UTC (`:42-62`). `deadline.test.ts` tiene 26 casos. La mayoría construye las fechas con `d()` en UTC (`:14-16`), pero `:48-52` usa el constructor local:

```ts
it("ignora la hora y devuelve medianoche local", () => {
  expect(addBusinessDays(new Date(2025, 2, 14, 18, 45), 1)).toEqual(d(2025, 3, 17));
});
```

El CI corre la suite una sola vez, en `ubuntu-latest` (`ci.yml:52-53`), sin matriz de zona horaria.

**Sonda (ejecutada hoy):**

| TZ del proceso | `deadline.test.ts` |
| --- | --- |
| host por defecto | 26/26 pasan |
| `Asia/Tokyo` | 26/26 pasan |
| `Pacific/Auckland` | **1 falla**: `expected 2025-03-14T06:00:00.000Z to deeply equal 2025-03-17T06:00:00.000Z` (test `ignora la hora y devuelve medianoche local`) |

La causa es la entrada del test, no la implementación: a las 18:45 locales de Auckland (UTC+13 en marzo) el instante cae todavía el 14 de marzo en hora de Costa Rica, así que "el siguiente día hábil" es distinto. Es exactamente la clase de error que una matriz de TZ detectaría.

**Casos que faltan:**

1. Matriz de CI: `TZ=UTC`, `America/Costa_Rica`, `Pacific/Auckland`, `Pacific/Kiritimati` (UTC+14) y `America/Los_Angeles`, sobre `deadline.test.ts` y `hash.test.ts`.
2. Reescribir las entradas con instantes UTC (`new Date("…Z")`) y nunca `new Date(y, m, d, h, m)`.
3. Frontera de medianoche de Costa Rica: `05:59:59.999Z` y `06:00:00.000Z` son días civiles distintos.
4. Borde de las 23:59 en CR y cambio de mes/año en esa frontera.
5. La misma factura con `fechaEmision` en `Z`, `-06:00` y `+09:00` (mismo instante) produce el mismo `deadline`.
6. Umbrales de R8: 2 días hábiles restantes (aviso), 0 (vence hoy), -1 (vencido), y `businessDaysRemaining` con feriado colocado en el día civil de CR.
7. Feriados calculados sobre fecha civil CR, no sobre la fecha local del host.
8. Fecha de emisión inválida o vacía: `ingest.ts:163-165` hace `new Date("").toISOString()` y lanzaría `RangeError` sin auditoría (hueco adyacente al plazo; conviene un test de que se archive/excepcione limpio).

## Riesgos

| # | Riesgo | Impacto | Probabilidad | Por qué |
| --- | --- | --- | --- | --- |
| R1 | Deriva silenciosa del hash canónico | Muy alto | Media | H1: sin digest dorado, cambiar `localeCompare`/serialización mantiene verde la suite y mueve todos los `content_hash` |
| R2 | Aprobación válida sobre versión superada o duplicada | Muy alto | Media | H2/H3: versiones y aprobaciones concurrentes solo las protege el índice SQL, sin store Postgres ni pruebas de carrera |
| R3 | Doble registro de la misma factura | Alto | Alta | H5: dos instancias crean dos documentos (confirmado); en Postgres la segunda muere con `23505` sin manejar |
| R4 | Lectura de archivo/secreto por XXE o regresión del parser | Muy alto | Baja | H4: solo una forma del ataque y ninguna prueba de no-I/O; la configuración del parser es la única segunda barrera |
| R5 | Plazo fiscal calculado distinto según dónde corre el proceso | Alto | Media | H6: implementación TZ-independiente pero suite dependiente del host; sin matriz, una regresión vuelve sin aviso |
| R6 | Suite vacía o ausente en verde | Alto | Media | `vitest.config.ts:5` `passWithNoTests: true`; no hay meta-test de existencia/mínimos por capa |
| R7 | Divergencia memoria ↔ Postgres | Alto | Alta | H2/H3/H5: los stores en memoria no imponen unicidad ni índices; ningún test ejecuta las migraciones |

## Propuestas

Priorizadas; son pruebas a escribir, no las escribí (tarea de solo lectura).

### P0 · Antes de conectar la salida real

1. **Vectores dorados del hash** (`packages/core/tests/golden/hash-vectors.v1.json` + `hash-golden.test.ts`): los de H1 con `id`, `input`, `canonical` y `sha256` exactos, incluido `K-locale-keys` y un `ProposalContent` completo (`P-v1`, `P-xml-space`, `P-v2`, `P-otro-doc`). Actualizar un vector exige un cambio de `HASH_VERSION` y revisión explícita; nunca `vitest -u`.
2. **Matriz de TZ en CI** y reescritura de `deadline.test.ts:48-52` con instantes UTC; sumar los bordes 06:00Z, 23:59 CR, offsets y umbrales de R8 (H6).
3. **Concurrencia real de duplicados**: test de dos instancias de `IngestService` y de dos de `ApprovalGate` (los escenarios de H2/H5 que hoy fallan), más la traducción de `23505` a resultado de negocio cuando exista el store Postgres.
4. **Invalidación exacta**: afirmar `INVALIDATED` y `valida === false`, secuencia aprobar → editar → re-aprobar → permitido, doble `decide` y `decide`/`edit` concurrentes (H3).
5. **XXE tabulado con no-I/O**: tabla de variantes (DOCTYPE sin ENTITY, DTD externo, minúsculas, entidad parámetro, UTF-16/NUL) con servidor loopback y espía de `fs` en cero; código exacto y límite de bytes exacto (H4).

### P1 · Robustez de la suite

6. **`KeyedLock` unitario**: FIFO, paralelismo entre claves, liberación en rechazo y limpieza del `Map`.
7. **Integración Postgres** (cuando exista el adaptador): aplicar migraciones en CI, probar `UNIQUE (tenant_id, clave)`, `UNIQUE (document_id, version)` y el índice parcial de una aprobación válida por propuesta; recalcular el hash desde `jsonb` y compararlo con el guardado.
8. **Matriz de mutación mínima del contenido hasheado**: por cada campo de `ProposalContent`, mutar un carácter y exigir digest distinto; incluir coma/espacio en el XML del Mensaje Receptor y un roundtrip JSON.
9. **Quitar `passWithNoTests`** o agregar un meta-test que exija las suites por capa y mínimos por regla.
10. **Manifest-driven de fixtures** con `sha256` de contenido (ya propuesto en `reports/wave-01/11-regression-suite.md`): hoy `synthetic-duplicate-clave.xml` no lo usa ningún test de ingesta.

**Criterio de aceptación para cada prueba nueva:** revertir el comportamiento que protege debe ponerla en rojo (verificación por mutación del código, no solo del test).

## Qué no verifiqué

- No escribí ni modifiqué ninguna prueba: todo es propuesta. No toqué git (ni `status`), por indicación de la tarea.
- Corrí la suite completa una vez en este host: **147/147 en 16 archivos**. No corrí la suite completa bajo otras TZ; solo `deadline.test.ts` en `Asia/Tokyo` (pasa) y `Pacific/Auckland` (falla 1). El CI es Ubuntu y podría comportarse distinto del Node v24.22.3 de este Windows aunque `TZ` se respetó acá (offsets verificados).
- Los digests de H1 se generaron hoy con `tsx` sobre el árbol actual; congelan el comportamiento actual, no una especificación revisada. Si el árbol cambió después de este corte, hay que regenerarlos y revisarlos antes de commitearlos. `localeCompare` depende de ICU: justamente por eso el vector `K-locale-keys` debe congelarse.
- No levanté Postgres ni ejecuté las migraciones: el comportamiento de `23505`, de los índices únicos y de la persistencia de `valida` es lectura estática del SQL. No existe un store Postgres de la compuerta en el repo.
- No ejecuté el parser contra una entidad externa con la guarda desactivada ni monté el espía de red/fs: la prueba de no-I/O es una propuesta, no una verificación. No probé UTF-16 ni billion laughs a nivel de `parseIncomingInvoice`.
- La sonda de concurrencia usa el store en memoria; no reproduce el proceso real de Postgres. Las carreras del gate ya estaban confirmadas en `reports/wave-02/01-review-approval-gate.md`; las volví a confirmar para la versión por documento con el código de hoy.
- No revisé el flujo real de UiPath, Power Automate ni el sandbox de Hacienda: no existen en este entorno.
- El árbol se está editando mientras reviso; algún hallazgo puede quedar desactualizado por cambios de otros agentes.
