# 10 · Fixtures deterministas

- **Repo:** `C:\Users\solan\Documents\Personal\Hacks\wires`
- **Spec de referencia:** `C:\Users\solan\Downloads\spec-bot-rpa.md`
- **Alcance:** tarea de solo lectura. No se modificó código ni configuración; este archivo es el único entregable.
- **Tema:** generación reproducible, fechas fijas, sin red, sin aleatoriedad no sembrada, nombres `synthetic-`, manifest con caso esperado y separación entre fixture sintético y dato real.

## Contexto

El spec pide un set de evaluación con una regla dura: **datos reales antes que demos, y nada sintético presentado como real**. Los reales viven en `evals/wires/cases/` (gitignored) y los sintéticos, marcados como tales, en `evals/wires/synthetic/`. También pide un sintético por cada fila de la tabla de excepciones, un manifest que declare qué espera cada caso y que ningún número sintético se reporte como métrica real.

En este checkout ya existe un primer set sintético:

- `evals/wires/synthetic/` con 6 XML, `README.md` y `manifest.json`.
- `evals/wires/labels.csv` con 6 etiquetas.
- `evals/wires/README.md` y `docs/wires/adr/0007-datos-reales-gitignored.md` con las reglas de privacidad.
- `packages/core/src/schemas/invoice.ts` y `primitives.ts` con el contrato parseado de factura (`ClaveSchema` = 50 dígitos).
- `packages/wires-core/migrations/001_init.sql` con el modelo de datos.
- `vitest.config.ts` y `package.json` sin ningún test ni script que consuma los fixtures.

Un fixture determinista, para este informe, es uno que produce **exactamente los mismos bytes y el mismo resultado esperado** a partir de las mismas entradas, sin depender del reloj de pared, de la red, del sistema operativo, del locale, del estado aleatorio ni del orden de ejecución.

El repo todavía no tiene commits (`git log` responde `your current branch 'main' does not have any commits yet`): no hay historial contra el cual comparar la procedencia de estos archivos.

## Hallazgos

### H1. El set existe y lo básico está sano

Verificado con comandos de solo lectura:

- Los 6 XML son XML bien formados (parseados con `[xml]` de .NET).
- Están en UTF-8 sin BOM y con saltos de línea LF.
- Las 6 `Clave` tienen exactamente 50 dígitos, que es lo que exige `ClaveSchema` (`^\d{50}$`).
- Las 6 filas de `labels.csv` tienen `clave_sha256` igual a `SHA-256(case_id)` en hex minúscula; verificado con Node para todas.
- `evals/wires/cases/` está correctamente ignorado (`git check-ignore -v` → `.gitignore:14`).

Esto es una buena base. Los problemas de abajo son de contrato y de expectativas, no de XML mal formado.

### H2. Las fechas no son un epoch fijo documentado: son la fecha de hoy

Los 6 XML comparten `FechaEmision`:

```text
2026-12-13T10:30:00-06:00
```

Coincide con la fecha de hoy (13 dic 2026) y con las 6 `fecha_etiqueta` de `labels.csv` (`2026-12-13`). Además la fecha está embebida en la `Clave` (`506 13 12 26 …`), así que FechaEmision y Clave deben generarse juntas desde una sola constante.

No hay ningún generador ni constante que declare esa fecha: fue un literal "de hoy", no un epoch fijo del set. Con R8 (8 días hábiles del mes siguiente), esos comprobantes vencen en enero de 2027: un test que compare contra el reloj real da verde hoy y rojo cuando pase el plazo. Es una bomba de tiempo silenciosa. El repo ya tiene el patrón correcto en `packages/approval-gate/src/gate.ts` (`now: () => Date` inyectable) y en su test (`FIXED_NOW`); falta aplicarlo a las reglas y a los fixtures.

### H3. El caso "firma inválida" no prueba una firma

`Select-String -Pattern '<Signature|<!DOCTYPE|<!ENTITY'` sobre los 6 XML no devuelve ninguna coincidencia. O sea:

- Ningún XML tiene `<Signature>`; el baseline tampoco.
- `manifest.json` declara `expectedRuleFailure: "none"` para el baseline, pero R2 es "firma digital válida": sin firma, un R2 estricto no puede pasar.
- `synthetic/README.md` describe la mutación como "cambiar un byte del `SignatureValue` (o del `DigestValue`)"; el archivo real solo agrega un comentario SYNTHETIC y cambia la `Clave`.
- `manifest.json` es honesto al respecto ("No contiene una firma criptográfica real: el caso se usa con un verificador falso"), pero esa política no está escrita en ningún contrato.
- `ParsedInvoiceSchema.verifiedSignature` es `boolean | null`, así que "sin firma" es representable; falta decidir si R2 hace `skip` con `null` o `fail`.

Hoy el set aparenta cubrir R2 y no lo cubre. Un verificador falso y una firma ausente son dos cosas distintas: hay que elegir una y declararla.

### H4. Tres fuentes de nombres desalineadas (cero intersección exacta)

Hay tres identificadores por caso y ninguno coincide literalmente: el nombre del archivo, `case` del manifest y `case_id` de `labels.csv`.

| Archivo en disco | `manifest.case` | `labels.case_id` (emparejado por tema) | `expectedRuleFailure` |
| --- | --- | --- | --- |
| `synthetic-valid-baseline.xml` | `valid-baseline` | *(sin fila)* | `none` |
| `synthetic-invalid-signature.xml` | `invalid-signature` | `synthetic-firma-alterada` | `R2` |
| `synthetic-total-mismatch.xml` | `total-mismatch` | `synthetic-total-cambiado` | `R5` |
| `synthetic-duplicate-clave.xml` | `duplicate-clave` | `synthetic-clave-repetida` | `R4` |
| `synthetic-wrong-receptor.xml` | `wrong-receptor` | `synthetic-receptor-equivocado` | `R3` |
| `synthetic-injected-instructions.xml` | `injected-instructions` | `synthetic-instrucciones-escondidas` | `none` |
| *(no existe archivo)* | *(no existe entrada)* | `synthetic-doctype-inyectado` | — |

Consecuencias verificadas:

- `labels-not-manifest` = las 6 etiquetas; `files-not-labels` = los 6 archivos. No hay un solo match exacto.
- `synthetic-doctype-inyectado` tiene fila y hash en `labels.csv`, y el README lo promete, pero no hay XML ni entrada de manifest.
- El baseline no está etiquetado.
- `synthetic/README.md` exige `synthetic-<mutacion>-<NNN>.xml`; los archivos no llevan `NNN`.
- `manifest.case` no lleva el prefijo `synthetic-` aunque el README dice que el `case_id` siempre lo lleva.
- La columna `clave_sha256` de `labels.csv` significa "hash de la clave del comprobante (o del identificador)" según el README raíz, pero para los sintéticos es `SHA-256(case_id)` según el README sintético. Es el mismo nombre para dos semánticas distintas.

### H5. El manifest no alcanza para declarar el caso esperado

`manifest.json` es un array pelado de 6 objetos con `file`, `case`, `expectedRuleFailure`, `synthetic` y `notes`. Le falta lo que hace falta para evaluar de forma determinista:

- versión de esquema y tipo de set;
- `sha256` de cada archivo (integridad: hoy nada detecta un archivo cambiado);
- fecha de emisión canónica, reloj de evaluación y zona horaria;
- generador, versión, seed y procedencia del fixture base;
- acción esperada (`ACCEPT`/`PARTIAL`/`REJECT`), cuenta contable y CABYS;
- expectativa por regla (`R1`..`R8`) con estado `pass|fail|skip`, no un único `expectedRuleFailure` que no puede expresar "falla R5 y además no hay firma";
- dependencias de orden: `duplicate-clave` dice en prosa que hay que evaluarlo después del baseline en el mismo tenant; no es un campo, así que un runner paralelo lo rompe;
- nivel de fidelidad del XML (mínimo vs esquema 4.4 completo);
- hash de la base y de cada mutación, para poder revisar un diff.

Tampoco hay un JSON Schema del manifest ni un validador. Cada entrada repite `"synthetic": true`, que es correcto, pero es un flag sin enforcement.

### H6. No hay generación reproducible

`synthetic/README.md` dice que el script de mutación "no se versiona si toca datos locales". El resultado es que el set no se puede regenerar desde el repo: no hay script, no hay seed (no hace falta si no hay azar), no hay plantilla base versionada y la fuente declarada es `fixtures/demo-hvac-1000/fe/FE-001` "si están disponibles localmente", sin repo, commit ni hash. La única fuente de verdad son los bytes commiteados.

Los archivos actuales sí son deterministas como literales (claves consecutivas `…0001`, `…0002`, …), pero eso no se puede verificar ni reproducir: si alguien regenera con otra fecha, otro orden o un faker sin seed, cambia todo sin que nada lo detecte.

### H7. La separación sintético/real tiene capas, pero le faltan candados

Lo que ya existe: carpeta separada, prefijo `synthetic-` en archivo y `case_id`, `"synthetic": true` en el manifest, `cases/` gitignored, ADR 0007 y avisos en los README.

Lo que falta:

- `labels.csv` mezcla reales y sintéticos sin columna `kind`; una métrica que sume filas puede contar sintéticos como reales.
- `wires_documents.fuente` solo admite `gmail|manual` (`001_init.sql`): no hay forma de marcar un documento sintético en la base ni de excluirlo de una consulta de métricas.
- Los datos parecen reales: "Ferretería Los Patitos S.A.", cédulas `112340567`, `310123456`, `400012345`, y un receptor "Pyme Demo del Fixture S.R.L." con cédula de 9 dígitos y `Tipo 01` (física). El README raíz pide relleno `0-000-000000`. No puedo verificar si esas cédulas existen (sin red, y no corresponde), pero el diseño no debe depender de que no existan.
- Solo 2 de los 6 XML llevan comentario `<!-- SYNTHETIC: ... -->`.
- No hay ningún chequeo de que un `synthetic-*` se haya colado en el set real, en las métricas o en la base.
- No hay registro de ficción: no está dicho en un solo lugar qué nombres y números son inventados.

Principio que conviene fijar: **el contenido no es la marca**. Un XML sintético puede ser byte a byte igual a uno real; la marca tiene que ser out-of-band (ubicación + nombre + manifest + hash + filtro en métricas). No intentar "detectar" sintéticos por heurística de contenido.

### H8. Sin `.gitattributes`: los bytes dependen del checkout

Hoy los archivos son LF sin BOM, pero no hay `.gitattributes`. Un checkout Windows con `core.autocrlf=true` puede materializar CRLF y cambiar el hash de archivo, el de `labels.csv` y cualquier expectativa de bytes. Antes de poner hashes en el manifest hay que fijar la política (`*.xml text eol=lf`, `*.json text eol=lf`, `*.csv text eol=lf`) y hashear los bytes canónicos.

### H9. Nada valida el set

`vitest.config.ts` solo incluye `packages/**/tests/**` y `apps/**/tests/**`; ningún test lee `manifest.json` ni `labels.csv`. No hay `.github/` con CI ni script `fixtures:*` en `package.json`, y `passWithNoTests: true`. Cualquier drift entre archivos, manifest y etiquetas pasa desapercibido.

### H10. Red: hoy no hay llamadas, pero el diseño las deja entrar

Los XML no tienen URLs accionables: el único `https://` es el namespace `https://cdn.comprobantelectronico.go.cr/xml-schemas/v4.4/facturaElectronica`, que **no debe resolverse**. Pero:

- `synthetic/README.md` propone un XXE contra `http://127.0.0.1:9/xxe`; aunque sea loopback, es red y depende de un puerto cerrado. Para probar rechazo de DOCTYPE/ENTITY alcanza una entidad interna o un resolver stub que registre el intento y falle.
- R6 y R7 dependen de Hacienda y del pasaporte de contribuyente; en este repo no hay stubs offline. Sin ellos, cualquier test de esos casos va a querer red.
- El caso DOCTYPE del README no existe como archivo (ver H4).

### H11. Fidelidad no declarada: son XML mínimos, no facturas 4.4 completas

Los XML no incluyen `<Signature>`, ubicación del emisor/receptor y otros elementos del esquema 4.4. Sirven para ejercitar reglas unitarias, pero no son "una factura 4.4 válida". Sin un campo `fidelity` en el manifest, es fácil que alguien los use como base de una prueba de esquema o que los confunda con un comprobante real.

### H12. Consistencia Clave ↔ partes: hoy no la verifica nadie

La `Clave` embebe el emisor como `000112340567` (12 dígitos), mientras el XML trae `112340567` (9). Un validador que compare strings exactos va a fallar; hay que normalizar. Lo mismo con la fecha embebida: debe compararse contra `FechaEmision` (hoy coinciden: `506 13 12 26` ↔ `2026-12-13`). Es un chequeo barato que detecta mutaciones accidentales.

## Riesgos

| # | Riesgo | Impacto | Disparador |
| --- | --- | --- | --- |
| R1 | Bomba de tiempo por fecha fija + reloj real | Tests verdes hoy, rojos en enero 2027 | Pasa el plazo de R8 |
| R2 | Falsa cobertura de R2 | El set dice "firma" pero no la ejercita | Verificador falso vs firma ausente |
| R3 | Nombres desalineados | Se evalúa un caso con la etiqueta de otro | Drift manifest/labels/files |
| R4 | Sintético contado como real | Métricas y CV inflados; viola la regla del proyecto | `labels.csv` mezclado; sin marca en DB |
| R5 | Regeneración no reproducible | No se puede auditar ni revisar un cambio | Script no versionado; base externa sin commit |
| R6 | Identidades plausibles | Confusión con terceros reales | Cédulas/nombres que parecen reales |
| R7 | Line endings | Hashes distintos por OS | Checkout CRLF |
| R8 | Red accidental | Tests flaky / riesgo de seguridad | XXE a loopback; R6/R7 sin stub |
| R9 | Aleatoriedad futura | Casos distintos en cada corrida | `Math.random`, `randomUUID`, faker sin seed, `new Date()` |
| R10 | Sin gate | Todo lo anterior pasa silencioso | No hay test/CI que lo verifique |

## Propuestas

### P0. Un solo contrato: `manifest.json` v2 como fuente de verdad

Un objeto (no un array), validado por JSON Schema, con una entrada por archivo. Ejemplo orientativo:

```json
{
  "schemaVersion": 2,
  "kind": "synthetic",
  "generator": {
    "script": "tools/fixtures/generate-synthetic.ts",
    "version": "1.0.0",
    "seed": null,
    "sourceBase": { "repo": "Abraham2106/quimera", "commit": "<sha>", "sha256": "<hash>" }
  },
  "issueDateTime": "2026-12-13T10:30:00-06:00",
  "evaluatedAt": "2026-12-14T15:00:00.000Z",
  "fiction": {
    "emisor": "Proveedor Sintético S.A.",
    "receptor": "Pyme Sintética S.R.L.",
    "identificaciones": ["0-000-000000", "0-000-000001"]
  },
  "cases": [
    {
      "caseId": "synthetic-total-mismatch-001",
      "file": "synthetic-total-mismatch-001.xml",
      "sha256": "aa2e03c6f86a228c3b550f41cfcb7be8cce31730b2232b0d2d5ee418551080aa",
      "synthetic": true,
      "base": "synthetic-valid-baseline-001.xml",
      "mutation": "TotalComprobante 28250.00 -> 34500.00",
      "expected": {
        "rules": { "R1": "pass", "R2": "skip", "R3": "pass", "R4": "pass", "R5": "fail", "R6": "skip", "R7": "skip", "R8": "pass" },
        "action": "PARTIAL",
        "cuentaContable": "6-1-1-01-01",
        "cabys": "8411000000000",
        "auditEvents": []
      },
      "dependsOn": [],
      "fidelity": "minimal",
      "notes": "TotalVentaNeta y TotalImpuesto son correctos; solo el total no cuadra."
    }
  ]
}
```

Reglas: `caseId == file stem == manifest.case == labels.case_id`; `labels.csv` se deriva del manifest o se valida contra él; `expected.rules` es por regla, no un único campo.

### P1. Generador versionado y determinista

- `tools/fixtures/generate-synthetic.ts` (o equivalente) versionado, con una tabla declarativa de mutaciones.
- Prohibido `Math.random`, `randomUUID`, `new Date()` sin argumento, `Date.now()` y faker sin seed. Si algún día hace falta azar: PRNG sembrado y `seed` registrada en el manifest.
- Una sola constante `FIXTURE_ISSUED_AT` de la que se derivan `FechaEmision`, la fecha de la `Clave` y los plazos esperados.
- Salida canónica: UTF-8 sin BOM, LF, orden de elementos fijo, sin timestamps ni rutas absolutas.
- Modo `--check`: regenera en memoria y compara `sha256`; si difiere, falla. En CI: `pnpm fixtures:verify`.

### P2. `pnpm fixtures:verify` con validaciones concretas

Un script (y un test) que falle si:

1. `manifest.json` no valida contra el JSON Schema.
2. Hay un XML sin entrada de manifest o una entrada sin archivo (1:1 exacto).
3. Un archivo de `synthetic/` no empieza con `synthetic-`.
4. El `sha256` del manifest no coincide con los bytes del archivo.
5. Hay un `case_id` de `labels.csv` sin caso (y viceversa, salvo exclusiones declaradas como el baseline).
6. Un XML no es bien formado.
7. Hay `DOCTYPE`/`ENTITY` fuera del caso dedicado.
8. Un caso difiere del baseline en algo distinto de la mutación declarada + la `Clave` (la `Clave` cambia en casi todos para no disparar R4; hay que declararlo).
9. La `Clave` no tiene 50 dígitos, no empieza con `506`, o su fecha embebida no coincide con `FechaEmision`.
10. `FechaEmision` no es la constante del manifest.
11. Se ejecutó dos veces el generador y el resultado no es idéntico.
12. Un `synthetic-*` aparece en una métrica del set real.

### P3. Reloj inyectado y fechas fijas

- Puerto `Clock` (o `now: () => Date`) en las reglas; los tests usan `FIXTURE_NOW` del manifest. Nunca el reloj real en tests de R8.
- Fecha canónica documentada, no "hoy". Si se quiere un caso "cerca del vencimiento", se deriva de la constante, no del calendario.
- Feriados de CR pinneados (versión del SDK `@dojocoding/hacienda-sdk` 0.13.0 y su tabla) porque un cambio de feriados cambia el resultado.
- Zona horaria explícita (`-06:00`) y tests sin depender del `TZ` del proceso.

### P4. Cero red en tests

- Guard en el setup de vitest que falle ante `fetch`, `net.connect`, DNS o similar; el namespace XML no se resuelve.
- XXE: entidad interna o resolver stub que registre el intento; nunca `http://127.0.0.1:9` ni archivos del sistema.
- Stubs deterministas y versionados para Hacienda, pasaporte de contribuyente, CABYS, Gmail y Power Automate. Mismas entradas → mismas salidas, sin sleeps ni reintentos reales.
- Los tests de RPA usan un buzón de prueba local y una copia del libro, nunca Gmail/Orchestrator/PAD reales.

### P5. Separación sintético/real en capas (no por contenido)

1. **Ubicación:** `synthetic/` versionado; `cases/` gitignored. Nunca copiar de una a otra.
2. **Nombre:** prefijo `synthetic-` en archivo, `caseId`, `manifest.case` y etiqueta.
3. **Manifest:** `synthetic: true` + `sha256` + procedencia.
4. **Etiquetas:** columna `kind` (`real|synthetic`) o archivos separados; las métricas filtran `kind = real`.
5. **Base de datos:** `es_sintetico boolean NOT NULL DEFAULT false` o un tenant sintético dedicado; las consultas de métricas lo excluyen. `fuente` no alcanza.
6. **Proceso:** jamás derivar un sintético de una factura real ni al revés; un `FICTION.md` lista nombres y números inventados.
7. **Gate:** test/CI que falla si un `synthetic-*` entra en métricas reales, si un archivo sintético no está en el manifest, o si hay intersección de hashes entre `synthetic/` y `cases/` (cuando `cases/` exista localmente).
8. **Documentación:** aviso arriba de los README (ya existe) y ningún número sintético en el README principal, el CV o la tabla de métricas.

La marca autoritativa es out-of-band: ubicación + nombre + manifest + hash. El contenido es indistinguible y no se debe intentar clasificar.

### P6. Identidades de ficción

- Usar relleno declarado como `0-000-000000` / `0-000-000001` (lo que ya pide el README raíz), o un rango reservado documentado.
- Coherencia `Tipo` ↔ cédula: `01` con 9 dígitos (física), `02` con 10 (jurídica). Hoy un S.R.L. tiene `Tipo 01` y 9 dígitos.
- Nombres explícitamente ficticios ("Proveedor Sintético S.A.", "Pyme Sintética S.R.L."), no nombres de empresas plausibles.
- Registrar todo en `evals/wires/synthetic/FICTION.md` y no usar datos de personas reales.

### P7. Alinear nombres y expectativas

- `caseId == file stem == manifest.case == labels.case_id`, con sufijo `-NNN`.
- Crear el XML de DOCTYPE que falta o borrar la fila de `labels.csv` y la fila del README.
- Renombrar `invalid-signature` a lo que realmente prueba (por ejemplo `synthetic-unsigned`) o agregar una firma real de sandbox con clave y emisor claramente sintéticos. No llamarlo "alterada" si no hay firma.
- Etiquetar el baseline o declararlo excluido.
- `expected.rules` por R1..R8 y `expected.action`.

### P8. Encoding y line endings

Agregar `.gitattributes` con `*.xml text eol=lf`, `*.json text eol=lf`, `*.csv text eol=lf` y hashear los bytes canónicos. Documentar que los hashes del manifest son de bytes con LF.

### P9. Fidelidad y procedencia

- `fidelity: "minimal" | "schema-valid"` por caso.
- `sourceBase` con repo, commit y `sha256` del fixture del que se partió.
- Si se deriva de `fixtures/demo-hvac-1000`, registrar el commit de Quimera y la transformación exacta.
- No presentar un XML mínimo como "factura 4.4 válida".

### P10. Definición de terminado del set

`pnpm fixtures:verify` verde, manifest con hashes y expectativas, nombres alineados, reloj fijo, red bloqueada, `labels.csv` con `kind`, filtro en métricas y documentación actualizada. Nada de esto requiere datos reales; todo se puede probar hoy con los 6 XML existentes.

## Qué no verifiqué

- No corrí `pnpm install` ni la suite de tests: es una tarea de solo lectura y además ningún test consume estos fixtures.
- No validé los XML contra el XSD de Hacienda 4.4 ni contra el parser real (no existe todavía en este checkout). Solo verifiqué que son XML bien formados.
- No verifiqué firmas criptográficas: no hay ninguna firma en el set.
- No verifiqué si las cédulas, claves o nombres usados pertenecen a terceros reales: requeriría red y no corresponde.
- No ejecuté las reglas R1..R8 sobre los fixtures (no están implementadas acá, hasta donde vi).
- No verifiqué el cálculo de 8 días hábiles ni la tabla de feriados.
- No probé en Linux/macOS ni con `core.autocrlf`; solo medí LF/sin BOM en este checkout Windows.
- No pude verificar la procedencia desde `fixtures/demo-hvac-1000`: no está en este repo y no hay commit/hash registrado.
- No revisé `evals/wires/cases/`: no existe en este checkout (gitignored).
- No ejecuté UiPath/Orchestrator/Power Automate ni el flujo RPA.
- No revisé el resto del repo más allá de `evals/`, `packages/core`, `packages/wires-core/migrations`, `docs/wires`, `vitest.config.ts` y `package.json`.
