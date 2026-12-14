# 03 · Plan de pruebas del parser de XML de Hacienda

- **Repo:** `wires` (`C:\Users\solan\Documents\Personal\Hacks\wires`)
- **Tema:** parser puro de ingesta de XML de Hacienda (`parseIncomingInvoice`) y su regla R1.
- **Fecha:** 2026-12-13
- **Modo:** solo lectura sobre el repo. El único artefacto escrito es este informe.
- **Fuera de alcance:** verificación de firma XAdES (R2), `/ingest` HTTP, UI de consola, UiPath, Power Automate y Hacienda real.

## 1. Contexto

`wires` todavía no tiene parser de XML. `packages/wires-core/` solo contiene
`migrations/001_init.sql`; no hay `apps/` implementadas; y el `package.json` de la raíz ya
declara `test:security` apuntando a `packages/wires-core/tests/security.test.ts`, un archivo
que aún no existe.

El contrato de salida previsto está en `packages/core/src/schemas/invoice.ts`
(`ParsedInvoiceSchema`, estricto): clave de 50 dígitos, `feVersion` `4.4`, `4.3` o
`unknown`, `rootElement`, fecha ISO con offset, emisor, receptor, al menos una línea,
resumen, `xmlSha256` y `verifiedSignature`. La clave se valida aparte con
`ClaveSchema` (`^\d{50}$`, `packages/core/src/schemas/primitives.ts`).

La R1 del spec original exige XML bien formado, sin `DOCTYPE` ni `ENTITY`, namespace 4.4 y
clave de 50 dígitos. La implementación de referencia existe en Quimera
(`packages/data-exodus/src/importers/fe-xml.ts`), pero es un importador con acceso a
Postgres, no una función pura: lo que wires tiene que hacer es extraer de ahí
`parseIncomingInvoice()` sin escrituras a las tablas de Exodus.

El corpus sintético actual de wires son seis XML de una factura 4.4 «feliz» (baseline más
mutaciones de firma, totales, receptor, clave duplicada e instrucciones escondidas). No hay
casos hostiles de parser.

El stack de pruebas es vitest 3.2.4 (`vitest.config.ts` incluye
`packages/**/tests/**/*.test.ts` y `apps/**/tests/**/*.test.ts`). No hay `node_modules`
instalado en este checkout.

## 2. Hallazgos

**H1 · No hay parser ni pruebas de parser todavía.**
`packages/wires-core/` solo tiene `migrations/001_init.sql`. El script
`test:security` (`package.json:20`) apunta a un archivo inexistente. Este plan define el
trabajo antes de que exista código.

**H2 · El guard de la referencia es una regex previa al parseo, no una política del parser.**
`fe-xml.ts:36` define `XXE_PATTERN = /<!DOCTYPE|<!ENTITY/i` y `fe-xml.ts:79-85` lo aplica
antes de llamar al SDK. La seguridad depende de que ninguna ruta llame al SDK sin pasar por
ese guard. Un test tiene que probar el orden de las compuertas con un puerto de parseo
inyectado, no solo el texto del error.

**H3 · La detección de versión es por substring en todo el documento, no por el namespace del raíz.**
`fe-xml.ts:37-38` y `127-131` buscan `/xml-schemas\/v4\.4\//i` en cualquier parte del XML.
Un comentario o un campo de detalle con la URL 4.4 cambia la clasificación. Además, los
fixtures de wires usan `cdn.comprobantelectronico.go.cr`
(`evals/wires/synthetic/synthetic-valid-baseline.xml:2`) mientras los de Quimera usan
`cdn.comprobanteselectronicos.go.cr`
(`fixtures/demo-hvac-1000/fe/FE-001-fe-sample.xml:4`): uno de los dos hosts no es el
oficial, y el regex actual no lo detecta porque ignora el host.

**H4 · La decodificación es UTF-8 forzada y con pérdida; no hay límite de tamaño ni de profundidad.**
`fe-xml.ts:123-125` hace `Buffer.toString("utf8")` sin modo estricto: un XML declarado
ISO-8859-1 se convierte en U+FFFD en silencio. `fe-xml.ts:430-470` lee el archivo completo
antes de cualquier límite. No hay tope de bytes, profundidad, elementos ni líneas.

**H5 · La ruta 4.3 extrae con regex sobre texto crudo.**
`fe-xml.ts:39` define `CLAVE_PATTERN = /<Clave>\s*(\d{50})\s*<\/Clave>/i` y
`fe-xml.ts:214-255` extrae emisor, receptor y totales con regex. Gana la primera
`<Clave>` del documento, aunque esté en un comentario o aunque haya una segunda. La ruta
4.4 depende del SDK (`fe-xml.ts:378-411`).

**H6 · El corpus sintético no cubre este plan y está desalineado.**
No existe `synthetic-doctype-inyectado.xml`, aunque lo referencian
`evals/wires/synthetic/README.md:17` y `evals/wires/labels.csv:6`. Los `case_id` de
`labels.csv` (`synthetic-firma-alterada`, `synthetic-total-cambiado`,
`synthetic-clave-repetida`, `synthetic-receptor-equivocado`,
`synthetic-instrucciones-escondidas`) no coinciden con los `case` del
`manifest.json` ni con los nombres de archivo (`synthetic-invalid-signature`,
`synthetic-total-mismatch`, `synthetic-duplicate-clave`, `synthetic-wrong-receptor`,
`synthetic-injected-instructions`), y el baseline no tiene fila en `labels.csv`. No hay
casos de billion laughs, namespace 4.3 o spoof, clave inválida, XML mal formado,
encoding, tamaño ni «no es factura».

**H7 · El contrato no define qué comprobantes soporta.**
`ParsedInvoiceSchema` exige `receptor`, pero un tiquete electrónico (TE) puede no llevarlo.
`TipoComprobanteSchema` incluye TE, NC, ND, FEC, FEE y OTRO, así que la ambigüedad es real:
hay que decidir si M1 soporta solo `FacturaElectronica` o varios raíces.

**H8 · Los montos del contrato son `number`, no unidades menores.**
`invoice.ts:31-55` usa `z.number()` para precios, impuestos y totales, mientras
`packages/core/src/money.ts` ya tiene `parseCrMoney` (decimal exacto a `bigint`) y
`addFiscalAmounts`. Un parser que haga `Number("28250.00")` mete coma flotante antes de R5.

**H9 · `MensajeHacienda` se detecta por regex en cualquier parte del documento.**
`fe-xml.ts:40` y `274` evalúan `/<MensajeHacienda\b/i` antes que todo: un
`<MensajeHacienda>` anidado o comentado convierte una factura en «respuesta de Hacienda».

**H10 · Los errores del SDK se copian a `rawPayload`.**
`fe-xml.ts:394-410` guarda `parseFailure: message` con el mensaje crudo del parser, que
puede contener fragmentos del XML del atacante y terminar en logs o auditoría sin redacción.

## 3. Riesgos

| ID | Riesgo | Impacto | Prob. | Cómo se cubre |
| --- | --- | --- | --- | --- |
| R-01 | XXE: lectura de archivos locales o SSRF si el guard se saltea o el SDK resuelve entidades | Alto | Media | S01–S11; canario temporal; spy del puerto de parseo |
| R-02 | Billion laughs o expansión cuadrática: OOM o cuelgue del worker | Alto | Media | S12–S14; spy; proceso hijo con tope de memoria |
| R-03 | Namespace spoofing: 4.3 o XML ajeno tratado como 4.4 | Alto | Alta | N03–N09, N12–N13 |
| R-04 | Clave ambigua o spoofeada: se procesa otro documento o se salta R4 | Alto | Media | K05–K08 |
| R-05 | Encoding: mojibake silencioso de nombres o montos; hash que no corresponde | Medio | Alta | E01–E09 |
| R-06 | DoS por tamaño, profundidad o cantidad de líneas | Medio | Media | T01–T06 |
| R-07 | «No es factura» tratado como factura (`MensajeHacienda`, NC, HTML) | Alto | Media | N10–N11, X01–X09 |
| R-08 | Campos faltantes con defaults silenciosos (total 0, receptor vacío) | Alto | Media | F01–F09 |
| R-09 | Float antes de `money.ts`: diferencias de centavos en R5 | Medio | Alta | F12; contrato de montos |
| R-10 | Drift de fixtures y etiquetas: tests verdes sobre casos que no existen | Medio | Alta (ya ocurre) | P11 |
| R-11 | Fuga de PII en mensajes de error o auditoría | Medio | Media | Criterio de mensajes de P1; P12 |
| R-12 | Bypass futuro: otra ruta llama al SDK sin el guard | Alto | Baja | P1 como única puerta; revisión de imports |

## 4. Propuestas

### 4.1 Contrato, códigos y compuertas

Resultado discriminado, sin excepciones para fallos esperados:

```ts
type InvoiceParseResult =
  | { kind: "invoice"; invoice: ParsedInvoice }
  | { kind: "hacienda_response"; clave: string | null; feVersion: "4.4" | "4.3" | "unknown" }
  | { kind: "unsupported_comprobante"; rootElement: string }
  | { kind: "rejected"; code: XmlParseErrorCode; field?: string; line?: number; column?: number };
```

| Código | Cuándo | Clase de excepción |
| --- | --- | --- |
| `ERR_XML_TOO_LARGE` | bytes, elementos o líneas sobre el límite | Negocio |
| `ERR_XML_TOO_DEEP` | profundidad de anidamiento sobre el límite | Negocio |
| `ERR_PARSE_EMPTY_OR_BINARY` | vacío, solo BOM/espacios o NUL en la muestra | Negocio |
| `ERR_XML_ENCODING` | encoding no soportado o bytes inválidos | Negocio |
| `ERR_SEC_XXE_REJECTED` | `DOCTYPE` o `ENTITY` | Seguridad / Negocio |
| `ERR_XML_MALFORMED` | no es XML bien formado | Negocio |
| `ERR_XML_NOT_INVOICE` | raíz que no es un comprobante |
| `ERR_XML_UNSUPPORTED_COMPROBANTE` | TE, NC, ND, FEC o FEE no soportados en M1 | Negocio |
| `ERR_XML_UNSUPPORTED_VERSION` | namespace 4.3, ausente o desconocido | Negocio |
| `ERR_XML_CLAVE_INVALID` | clave ausente, no numérica o de longitud distinta de 50 | Negocio |
| `ERR_XML_INVALID_SCHEMA` | campo faltante o inválido; `field` indica la ruta Zod | Negocio |

Ninguno de estos códigos es una excepción de sistema: no se reintentan. Los errores de
I/O, red o base siguen la taxonomía del runbook y son otra capa.

**Precedencia de compuertas (se fija y se prueba):**

1. tamaño (`bytes.length`)
2. vacío/binario (NUL)
3. encoding (solo UTF-8; BOM UTF-8 tolerado)
4. pre-scan de `DOCTYPE`/`ENTITY`
5. bien formado + parseo
6. raíz/comprobante
7. namespace/versión
8. clave
9. campos + `ParsedInvoiceSchema`
10. `xmlSha256`

La precedencia importa porque un XML puede violar varias a la vez: S10 (UTF-16 + XXE) debe
dar `ERR_XML_ENCODING`, S11 (3 MiB + XXE) debe dar `ERR_XML_TOO_LARGE`, y ambos casos se
prueban para que el resultado no dependa del orden accidental del código.

**Límites propuestos** (heurísticos; hay que confirmarlos con el corpus real):

| Constante | Valor | Razón |
| --- | --- | --- |
| `MAX_XML_BYTES` | 2 MiB | una FE firmada real suele ser decenas o cientos de KB; 2 MiB da holgura |
| `MAX_XML_DEPTH` | 64 | un comprobante real no pasa de ~15 niveles |
| `MAX_XML_ELEMENTS` | 10 000 | evita el XML «gordo» sin líneas |
| `MAX_LINE_ITEMS` | 1 000 | una factura normal no llega a eso |
| Encodings aceptados | UTF-8 (con o sin BOM) | v1 explícita: nada de ISO-8859-1 ni UTF-16 |

**Montos.** El parser debe conservar el texto decimal de cada monto (o convertirlo con
`parseCrMoney`) y no pasarlo por `Number` antes de R5. Si `ParsedInvoiceSchema` sigue con
`z.number()`, hay que documentar la cota de precisión y probar los casos de F12; la
recomendación es agregar un campo `raw` decimal o cambiar el schema a unidades menores.

### 4.2 Matriz mínima de casos

Shorthand: `XXE` = `ERR_SEC_XXE_REJECTED` **y** el puerto de parseo no se invoca.
`MALF` = `ERR_XML_MALFORMED`. `ENC` = `ERR_XML_ENCODING`. `CLAVE` =
`ERR_XML_CLAVE_INVALID`. `SCHEMA(field)` = `ERR_XML_INVALID_SCHEMA` con esa ruta.

**Seguridad: DOCTYPE, ENTITY, XXE y expansión**

| # | Caso | Esperado |
| --- | --- | --- |
| S01 | XXE clásica: `<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///<canario temporal>">]>` y `&xxe;` en un campo | XXE; el canario no se lee |
| S02 | SSRF: entidad externa a `http://127.0.0.1:9/xxe` (loopback, puerto cerrado) | XXE; no se abre conexión |
| S03 | DTD externo sin `ENTITY`: `<!DOCTYPE foo SYSTEM "http://127.0.0.1:9/evil.dtd">` | XXE |
| S04 | Entidad de parámetro: `<!ENTITY % p SYSTEM "...">%p;` | XXE |
| S05 | Variantes de caja: `<!doctype`, `<!DoCtYpE`, `<!EnTiTy` | XXE |
| S06 | `DOCTYPE` dentro de un comentario XML | XXE (falso positivo aceptado y documentado) |
| S07 | `DOCTYPE` dentro de CDATA | XXE (ídem) |
| S08 | Texto escapado `&lt;!DOCTYPE` en `<Detalle>` | factura válida: no es markup |
| S09 | `DOCTYPE` después del nodo raíz | XXE (gana el pre-scan) — se fija una sola respuesta |
| S10 | UTF-16LE con la XXE de S01 | ENC; nunca se parsea |
| S11 | XML de 3 MiB con XXE al final | `ERR_XML_TOO_LARGE`; nunca se parsea |
| S12 | Billion laughs de 10 niveles | XXE; menos de 100 ms; sin invocar el parser |
| S13 | Expansión cuadrática: una entidad repetida 100 000 veces | XXE; ídem |
| S14 | Entidad externa usada dentro de un atributo | XXE |
| S15 | `<!ENTITY>` sin `DOCTYPE` (mal formado) | MALF o XXE; se fija la precedencia |

**Namespace y versión**

| # | Caso | Esperado |
| --- | --- | --- |
| N01 | Raíz `FacturaElectronica` con namespace 4.4 exacto | invoice, `feVersion: "4.4"` |
| N02 | Raíz con prefijo `fe:` ligado al namespace 4.4 | invoice 4.4 (namespace-aware) |
| N03 | Raíz con namespace 4.3 | `feVersion: "4.3"`, R1 falla, no hay propuesta |
| N04 | Raíz sin namespace | `unknown`, R1 falla |
| N05 | Raíz con namespace v4.2 | `unknown`, R1 falla |
| N06 | Raíz con `http://` en vez de `https://` | `unknown`, R1 falla |
| N07 | URL 4.4 solo en un comentario, raíz 4.3 | 4.3, nunca 4.4 |
| N08 | URL 4.4 solo en `<Detalle>` | `unknown`, nunca 4.4 |
| N09 | URL 4.4 en un hijo, raíz sin namespace | `unknown` |
| N10 | Raíz `MensajeHacienda` | `hacienda_response`, nunca invoice |
| N11 | Raíz `NotaCreditoElectronica` | `unsupported_comprobante` en M1 |
| N12 | Raíz 4.4 con host distinto al oficial | R1 falla hasta confirmar el namespace canónico |
| N13 | Namespace con barra final o mayúsculas | R1 falla (match exacto) |

**Clave**

| # | Caso | Esperado |
| --- | --- | --- |
| K01 | 50 dígitos | válida |
| K02 | 49 y 51 dígitos | CLAVE |
| K03 | Letras, espacios, guiones o saltos de línea | CLAVE |
| K04 | Dígitos full-width (`５０６…`) | CLAVE |
| K05 | Dos `<Clave>` con valores distintos | CLAVE (ambigüedad), no «la primera gana» |
| K06 | `<Clave>` solo dentro de un comentario | SCHEMA(clave) |
| K07 | Dígitos como entidades (`&#53;`) | válida si se valida el texto ya parseado |
| K08 | `<fe:Clave>` con atributos | válida en la ruta DOM; documentar |
| K09 | 50 dígitos con estructura `parseClave` inválida (mes 13, tipo desconocido) | R1 falla con detalle, o warning; se decide |
| K10 | 50 dígitos con ceros a la izquierda | válida |
| K11 | Clave dentro de `MensajeHacienda` | `response.clave`, no invoice |

**XML mal formado**

| # | Caso | Esperado |
| --- | --- | --- |
| M01 | Archivo vacío, solo BOM o solo espacios | `ERR_PARSE_EMPTY_OR_BINARY` |
| M02 | Truncado a mitad de un tag | MALF |
| M03 | Tag sin cerrar o cierre incorrecto | MALF |
| M04 | Dos elementos raíz | MALF |
| M05 | Prefijo sin declarar | MALF |
| M06 | NUL o carácter de control inválido | `EMPTY_OR_BINARY` (NUL) o MALF |
| M07 | Declaración XML duplicada o fuera del inicio | MALF |
| M08 | Atributo duplicado | MALF |
| M09 | 10 000 anidamientos | `ERR_XML_TOO_DEEP` |
| M10 | Bucle determinista: XML válido truncado en cada posición | siempre error tipado, nunca excepción no capturada |

**Campos faltantes o inválidos**

| # | Caso | Esperado |
| --- | --- | --- |
| F01 | Sin `Emisor` | SCHEMA(emisor) |
| F02 | Sin `Receptor` en FE | SCHEMA(receptor) |
| F03 | `DetalleServicio` vacío o sin `LineaDetalle` | SCHEMA(lineas) |
| F04 | Sin `ResumenFactura` | SCHEMA(resumen) |
| F05 | Sin `TotalComprobante` | SCHEMA(resumen.totalComprobante) |
| F06 | Sin `CodigoMoneda` | SCHEMA(resumen.codigoMoneda) |
| F07 | Moneda USD sin `TipoCambio` | SCHEMA (decisión) |
| F08 | Total negativo o no numérico (`abc`) | SCHEMA |
| F09 | Línea sin `MontoTotal` | SCHEMA(lineas.0.montoTotal) |
| F10 | Campos extra de Hacienda (`OtrosCargos`, `InformacionReferencia`) | se ignoran; no aparecen en `ParsedInvoice` |
| F11 | `Tipo` de identificación `1` en vez de `01` | normaliza o SCHEMA; se fija |
| F12 | Montos `0.1`, `0.2` y totales con 5 decimales | R5 exacto con `parseCrMoney`, sin deriva de float |
| F13 | Cédula jurídica alfanumérica `3-101-A00001` | aceptada por `cr-id` y por el schema |

**Encoding**

| # | Caso | Esperado |
| --- | --- | --- |
| E01 | UTF-8 con acentos, emoji y chino | se preservan |
| E02 | UTF-8 con BOM | válido; BOM removido |
| E03 | UTF-16LE y UTF-16BE con BOM | ENC (v1) |
| E04 | ISO-8859-1 declarado con `é` = 0xE9 | ENC; nunca U+FFFD silencioso |
| E05 | Bytes UTF-8 inválidos | ENC |
| E06 | Declaración `encoding="UTF-16"` con bytes UTF-8 | ENC |
| E07 | Sin declaración, bytes UTF-8 | válido |
| E08 | NUL en los primeros 4096 bytes | `EMPTY_OR_BINARY` |
| E09 | Declara UTF-8 pero contiene 0xFF | ENC |

**Tamaño y complejidad**

| # | Caso | Esperado |
| --- | --- | --- |
| T01 | Exactamente `MAX_XML_BYTES` y XML válido | válido |
| T02 | `MAX_XML_BYTES` + 1 | `ERR_XML_TOO_LARGE` |
| T03 | Archivo de 100 MB | `ERR_XML_TOO_LARGE` (la capa de lectura usa `stat` antes de leer; el parser valida `bytes.length`) |
| T04 | 1 MB de `<a>` anidados | `ERR_XML_TOO_DEEP` |
| T05 | 10 001 elementos | `ERR_XML_TOO_LARGE` o código de complejidad; se fija |
| T06 | 1 001 `LineaDetalle` | SCHEMA o límite explícito; se fija |

**XML que no es factura**

| # | Caso | Esperado |
| --- | --- | --- |
| X01 | HTML | `ERR_XML_NOT_INVOICE` |
| X02 | JSON | MALF (no es XML) |
| X03 | PDF o ZIP renombrado `.xml` | `EMPTY_OR_BINARY` |
| X04 | SVG | `ERR_XML_NOT_INVOICE` |
| X05 | `<foo/>` bien formado | `ERR_XML_NOT_INVOICE` |
| X06 | `MensajeHacienda` | `hacienda_response` |
| X07 | Tiquete electrónico | `unsupported_comprobante` en M1 |
| X08 | Solo la declaración XML | MALF |
| X09 | `FacturaElectronica` sin namespace | `unknown`; R1 falla |

### 4.3 Archivos propuestos

**P1 · `packages/wires-core/src/xml/parse-invoice.ts`**

- **Archivo:** parser puro, única puerta de entrada de XML al dominio.
- **Criterio de aceptación:**
  - Exporta `parseIncomingInvoice(input: Uint8Array, options?: ParseOptions): InvoiceParseResult`.
  - `options.parser` es inyectable (por defecto `parseDocumentXml` del SDK) y `options.limits` permite bajar los topes en tests; las constantes por defecto están exportadas y congeladas.
  - No importa `fs`, `http`, `https`, `net`, `postgres` ni acceso a base. El hash usa `node:crypto` (o un `sha256` inyectado).
  - Aplica las compuertas en el orden de 4.1; ningún rechazo previo al parseo invoca `options.parser`.
  - El namespace se compara exacto contra un allowlist; no se usa `includes` ni regex de substring.
  - `xmlSha256` es el SHA-256 de `input` sin normalizar.
  - `verifiedSignature` es siempre `null`; no verifica firma.
  - Ningún mensaje de error contiene el XML crudo: solo `code`, `field`, `line`, `column`.

**P2 · `packages/wires-core/src/rules/r1-xml.ts`**

- **Archivo:** adaptador de R1 sobre el parser.
- **Criterio de aceptación:**
  - Devuelve `{ ok: boolean; detalle: string }` y nunca lanza.
  - Todo código de 4.1 se clasifica como excepción de negocio (sin reintento); ningún código de parser se mapea a excepción de sistema.
  - 4.3, namespace desconocido y `DOCTYPE` producen un detalle legible para la bandeja de excepciones.
  - No llama al parser dos veces ni hace I/O.

**P3 · `packages/wires-core/tests/xml/payloads.ts`**

- **Archivo:** builders de payloads de prueba.
- **Criterio de aceptación:**
  - Un builder por caso de la matriz, nombrado con su `case_id`.
  - Billion laughs, oversize y anidamiento profundo se generan en runtime; no se commitean archivos gigantes.
  - Las rutas canario son temporales y se crean en el test; nunca apuntan a archivos del sistema.
  - Las entidades externas usan solo loopback (`127.0.0.1`), nunca hosts reales.
  - Sin cédulas, correos, nombres ni claves reales; identificadores de relleno.

**P4 · `packages/wires-core/tests/xml/parse-invoice.test.ts`**

- **Archivo:** pruebas funcionales y de contrato.
- **Criterio de aceptación:**
  - Implementa N01–N13, K01–K11, M01–M10, F01–F13, E01–E09, T01–T06 y X01–X09.
  - Cada rechazo asserta el código exacto y, cuando aplica, `field`.
  - Los casos que deben llegar al parser usan un parser real de fixture; los que se rechazan antes usan un spy y assertan `not.toHaveBeenCalled()`.
  - No toca red, base ni escribe fuera de un directorio temporal.
  - Corre en menos de 10 s y no usa snapshots del XML completo.

**P5 · `packages/wires-core/tests/security.test.ts`**

- **Archivo:** pruebas de seguridad (es el archivo que ya referencia `test:security`).
- **Criterio de aceptación:**
  - Implementa S01–S15 y los cruces de precedencia S10/S11, más N07/N08, E03/E04/E09 y T04.
  - En todos los casos hostiles: el puerto de parseo no se invoca, el canario no se lee y no se abre ninguna conexión.
  - Si se corre con el SDK real, cada caso hostil corre en un proceso hijo con tope de memoria (64 MB) y timeout de 5 s.
  - Quitar el pre-scan de `DOCTYPE`/`ENTITY` hace fallar al menos un test de este archivo.

**P6 · `evals/wires/synthetic/synthetic-doctype-inyectado.xml`**

- **Archivo:** el caso que README y labels ya referencian y que no existe.
- **Criterio de aceptación:**
  - Contiene un `DOCTYPE` con una entidad inocua; si se prueba XXE, solo a `http://127.0.0.1:9/xxe`.
  - El parser responde `ERR_SEC_XXE_REJECTED`; no se resuelve la entidad.
  - Se agrega a `manifest.json` con `expectedRuleFailure: "R1"`.

**P7 · `evals/wires/synthetic/synthetic-billion-laughs.xml`**

- **Archivo:** expansión de entidades.
- **Criterio de aceptación:**
  - Diez niveles con entidades internas; el archivo es chico (no contiene la expansión).
  - El parser responde XXE en menos de 100 ms y no hay expansión.
  - Entra al manifest con `expectedRuleFailure: "R1"`.

**P8 · `evals/wires/synthetic/synthetic-namespace-v43.xml`, `synthetic-namespace-spoof.xml`, `synthetic-namespace-ausente.xml`**

- **Archivo:** casos de namespace.
- **Criterio de aceptación:**
  - `v43`: raíz 4.3, `feVersion: "4.3"`, R1 falla.
  - `spoof`: raíz 4.3 con la URL 4.4 metida en un comentario; se clasifica 4.3, no 4.4.
  - `ausente`: sin `xmlns`; `unknown`, R1 falla.
  - Los tres entran al manifest y a `labels.csv` como `REJECT` por R1.

**P9 · `evals/wires/synthetic/synthetic-clave-*.xml`**

- **Archivo:** clave de 49 y 51 dígitos, con letras y con dos elementos `Clave`.
- **Criterio de aceptación:**
  - Cada archivo falla R1 con `ERR_XML_CLAVE_INVALID`.
  - El caso de dos `Clave` no elige una arbitrariamente.
  - Sin claves reales; todas de relleno.

**P10 · `evals/wires/synthetic/synthetic-malformed-*.xml`, `synthetic-not-invoice.xml`, `synthetic-encoding-utf16le.xml`**

- **Archivo:** representantes de mal formado, no-factura y encoding.
- **Criterio de aceptación:**
  - Cada caso documenta en el manifest el código esperado, no solo «falla».
  - `synthetic` en el nombre y en el `case_id`; sin datos personales.

**P11 · `evals/wires/synthetic/manifest.json` y `evals/wires/labels.csv`**

- **Archivo:** corpus y etiquetas.
- **Criterio de aceptación:**
  - Correspondencia 1:1 entre `case_id` de `labels.csv`, archivo en `synthetic/` y entrada del manifest.
  - `synthetic-doctype-inyectado` existe en los tres lugares.
  - El baseline está etiquetado o explícitamente fuera del set.
  - `clave_sha256` es el SHA-256 del `case_id` (regla del README), nunca de una clave real.

**P12 · `docs/wires/adr/0008-limites-parser-xml.md`**

- **Archivo:** ADR de límites y política del parser.
- **Criterio de aceptación:**
  - Documenta `MAX_XML_BYTES`, profundidad, elementos, encoding aceptado, política 4.3 vs 4.4, namespace exacto y precedencia de compuertas.
  - Cada valor coincide con las constantes del código y con la matriz de este plan.
  - Estado «Propuesto» y una sección de consecuencias.

**P13 · `apps/wires-console/tests/ingest.test.ts` (integración, cuando exista `/ingest`)**

- **Archivo:** prueba de ingesta HTTP.
- **Criterio de aceptación:**
  - Por cada payload hostil representativo, `POST /ingest` responde 4xx con el código y no inserta en `cuadra_documents`.
  - La excepción queda como negocio, sin reintento.
  - El XML queda en cuarentena/artifact store y no se pasa al agente como documento válido.

**Criterio global de aceptación del plan**

- La matriz completa está implementada o cada fila pendiente está listada con motivo.
- Quitar el guard XXE, el match exacto de namespace o el límite de tamaño hace fallar al menos un test cada uno.
- Ningún test toca red, datos reales ni escribe fuera de un directorio temporal.
- Los tests del parser corren sin Postgres; el paquete se puede probar con `pnpm -r test`.

## 5. Qué no verifiqué

- No ejecuté tests, typecheck ni lint: no hay parser todavía y no hay `node_modules` en el checkout; la tarea no permite instalar dependencias.
- No inspeccioné el código interno de `@dojocoding/hacienda-sdk` (`parseDocumentXml`, `validateDocumentXml`, `verifySignedDocumentXml`): no está instalado en wires ni en Quimera en esta máquina. Cómo maneja entidades, namespaces, encoding y profundidad es una suposición; el plan lo trata como caja a verificar con spies.
- No confirmé el namespace oficial 4.4 contra el XSD de Hacienda. Solo comparé fixtures: wires y Quimera usan hosts distintos, así que al menos uno está mal.
- No probé con XML reales: `evals/wires/cases/` no tiene archivos.
- No medí tiempos ni memoria de ningún payload; los límites propuestos son heurísticos.
- No revisé `/ingest`, la consola, MCP, UiPath, Power Automate ni el sandbox de Hacienda: no existen en wires todavía o están fuera de esta tarea.
- No verifiqué si el equipo prefiere `@dojocoding/hacienda-sdk` u otro parser XML para wires; el `package.json` de wires no declara esa dependencia.
- No corrí la implementación de referencia de Quimera; la leí como fuente de patrones.
