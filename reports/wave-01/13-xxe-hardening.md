# 13 · Endurecimiento contra XXE

- **Fecha:** 2026-12-13
- **Alcance:** solo lectura sobre `C:\Users\solan\Documents\Personal\Hacks\wires`; no se editó código ni config.
- **Insumos:** `spec-bot-rpa.md`, docs de `wires`, migración `packages/wires-core/migrations/001_init.sql`, fixtures/etiquetas de `evals/wires`, y el paquete `@dojocoding/hacienda-sdk@0.13.0` instalado en Quimera (la implementación que el spec manda reusar).

## Contexto

El spec pide que `/ingest` haga cuarentena y **bloqueo XXE** antes del namespace 4.4 (`spec-bot-rpa.md` línea 79; `docs/wires/proceso.md:19`), que R1 rechace XML con `DOCTYPE`/`ENTITY` (`spec-bot-rpa.md:179`) y que el set sintético incluya un `DOCTYPE` inyectado (`spec-bot-rpa.md:299`). La fuente de código que manda reusar es `packages/data-exodus/src/importers/fe-xml.ts` de Quimera, extraída como `parseIncomingInvoice()` puro (`spec-bot-rpa.md:113`).

En `wires` hoy no existe el parser, ni `/ingest`, ni `apps/`, ni `packages/wires-core/src/`. De `wires-core` solo está la migración SQL. Las dependencias de todos los manifiestos son `zod` (y `@wires/core`); no hay ningún parser XML declarado. Por lo tanto, el endurecimiento XXE está **especificado y documentado, pero no implementado**.

## Hallazgos

**H1 · La única evidencia del caso XXE es una fila de `labels.csv`, sin archivo ni prueba.**
`evals/wires/labels.csv:6` declara `synthetic-doctype-inyectado` con `motivo = DOCTYPE/ENTITY no permitido (R1)`, pero `evals/wires/synthetic/` no contiene ese XML y `manifest.json` no lo lista. Además, el hash de esa fila es simplemente SHA-256 del `case_id` (`79e2d7c3…` verificado), así que la fila no prueba que el archivo exista ni que se haya ejecutado. El README del set lo trata como "caso a crear" (`evals/wires/synthetic/README.md:17`).

**H2 · No hay prueba de seguridad ejecutable.**
`package.json:20` define `test:security` apuntando a `packages/wires-core/tests/security.test.ts`, que no existe, y `vitest.config.ts:5` tiene `passWithNoTests: true`. Resultado: un `pnpm test` puede quedar verde sin haber ejercitado ni un solo caso XXE.

**H3 · Nombres de casos desalineados entre README, manifest y archivos.**
El README usa `synthetic-clave-repetida`, `synthetic-receptor-equivocado` y `synthetic-instrucciones-escondidas`; los archivos existentes son `synthetic-duplicate-clave.xml`, `synthetic-wrong-receptor.xml` y `synthetic-injected-instructions.xml`, y `labels.csv` usa un tercer juego de nombres. Cualquier automatización que cruce etiqueta con archivo va a fallar o, peor, a saltear casos en silencio.

**H4 · El patrón a portar (Quimera) rechaza antes de parsear, pero el límite de tamaño llega tarde.**
`fe-xml.ts:36,79-85` rechaza `<!DOCTYPE|<!ENTITY` por regex case-insensitive; el chequeo corre antes de invocar el SDK (`fe-xml.ts:480-489`). Pero el archivo se lee entero en memoria y se guarda en el artifact store (`fe-xml.ts:430-433,529-535`) **antes** de que el SDK aplique su límite de 8 MiB (`fe-xml.ts:545`). Un XML enorme sin `DOCTYPE` se almacena antes de ser rechazado.

**H5 · El SDK ya trae defensas, pero son internas y no contractuales para `wires`.**
`@dojocoding/hacienda-sdk@0.13.0` implementa `checkXmlInput` (`dist/index.js:1379`): máximo 8 MiB, profundidad 128, 100.000 elementos y rechazo de `DOCTYPE`/`ENTITY`; `parseDocumentXml` (`:18695`), `validateDocumentXml` (`:16754`) y `verifySignedDocumentXml` (`:19853`) pasan por ahí. El parser de documentos es `fast-xml-parser`, instanciado **sin** `processEntities: false` (`:18333`), cuyo valor por defecto es `true` según su tipado (`fast-xml-parser/src/fxp.d.ts:391-402`). Hoy la barrera efectiva es el rechazo previo de `DOCTYPE`, no la configuración del parser.

**H6 · Prueba empírica con XML hostil (solo el SDK instalado, sin tocar archivos del repo).**
Ejecuté un script inline de Node contra el SDK de Quimera. Resultados:
- XXE clásico con `SYSTEM "file:///C:/Windows/win.ini"` → rechazado: `DOCTYPE and entity declarations are not supported.`
- Billion laughs (8 niveles × 10) → mismo rechazo, sin expansión.
- DTD externo `SYSTEM "http://127.0.0.1:9/xxe.dtd"` → mismo rechazo, sin pedido de red.
- Entidad de parámetro `% p SYSTEM …` → mismo rechazo.
- XML hostil codificado en UTF-16 y decodificado ingenuamente como UTF-8 → rechazado como `Malformed document XML` (no por la puerta XXE, sino por el validador; hay NULs de por medio).
- Documento de 9 MiB → rechazado por `XML exceeds the 8 MiB input limit.`
Conclusión: la puerta actual funciona para los ataques clásicos, pero el límite de tamaño y el rechazo de NUL dependen del SDK, no de `wires`.

**H7 · El spec no nombra explícitamente "billion laughs", carga externa ni límite de tamaño.**
Lo que dice el spec: R1 sin `DOCTYPE`/`ENTITY` y bloqueo XXE. Lo que no dice: límite de bytes, profundidad, cantidad de elementos, encoding aceptado, ni la exigencia de configurar `processEntities: false`. La cobertura de expansión de entidades y carga externa queda implícita en el veto de `DOCTYPE`.

**H8 · El documento de 4.4 es el único formato de entrada del parser, pero el riesgo vive antes.**
La migración solo restringe `xml_sha256` a 64 hex (`001_init.sql:58`) y `artifact_ref` a texto no vacío; no hay columna ni CHECK de tamaño de artefacto. El límite tiene que estar en `/ingest`/parser, no en la base.

## Riesgos

1. **Regex como única barrera.** Es correcta para XML en UTF-8 con la sintaxis literal `<!DOCTYPE`/`<!ENTITY` (el XML no permite espacios entre `<!` y la palabra clave, y la regex cubre mayúsculas). El vector residual es el encoding: UTF-16/32 o EBCDIC decodificado sin BOM-awareness puede esconder el literal a la regex. En la prueba, el NUL resultante hizo fallar al validador, pero eso es un accidente de la implementación, no una garantía.
2. **OOM antes del límite.** Leer un adjunto de Gmail de cientos de MB en memoria para recién después comparar contra 8 MiB deja al proceso expuesto a agotar memoria. El límite debe aplicarse sobre bytes antes de decodificar y antes de hashear/almacenar.
3. **Parser con expansión por defecto.** Si en el futuro algún helper usa `fast-xml-parser` (u otro parser) sin la puerta previa, `processEntities` por defecto expande entidades internas. La seguridad no debe depender de que nadie llame al parser directo.
4. **XInclude y `xsi:schemaLocation`.** No requieren `DOCTYPE`. Si algún día se habilita XInclude o validación contra schema remoto, se abre carga externa que el veto de `DOCTYPE` no cubre.
5. **Orden de operaciones.** Si se verifica firma, se almacena o se encola antes de rechazar, el ataque ya consumió recursos o dejó artefactos. El rechazo XXE debe ser lo primero después de leer los bytes.
6. **Manejo del error.** Un rechazo XXE no es un XML mal formado genérico: debe ser un código de seguridad propio, no reintentable (excepción de negocio/seguridad), con evento de auditoría y cierre del elemento de cola; si se trata como excepción de sistema, Orchestrator lo reintenta tres veces con el mismo archivo hostil.
7. **Evidencia engañosa.** `labels.csv` puede leerse como "ya probado" cuando no hay archivo ni test. Es el riesgo de reporte: declarar cobertura inexistente.

## Propuestas

**P1 · Contrato de `parseIncomingInvoice(bytes: Uint8Array)` en `wires-core` (función pura, sin red ni DB).** Orden estricto:
1. Límite de bytes antes de decodificar (alinear con 8 MiB del SDK o fijar uno menor, p. ej. 2 MiB, decidido en ADR) → error de tamaño, no de parseo.
2. Decodificación UTF-8 estricta (`TextDecoder("utf-8", { fatal: true })`), tolerancia de BOM explícita, rechazo de NUL y de caracteres de control inválidos.
3. Rechazo case-insensitive de `<!DOCTYPE` y `<!ENTITY` (y, opcionalmente, de cualquier declaración de markup distinta de comentario/CDATA) → `ERR_SEC_XXE_REJECTED`, categoría seguridad, `retryable: false`.
4. Recién después, `parseDocumentXml` del SDK (que repite el chequeo y aplica profundidad/elementos) y la validación de namespace/clave.
5. Hash SHA-256 sobre los bytes originales; almacenamiento/cuarentena después del gate.
Nunca llamar a un parser XML sin pasar por esta función; si se configura uno directo, `processEntities: false` y sin resolución externa.

**P2 · Suite hostil ejecutable** (`packages/wires-core/tests/security.test.ts`), con un parser espiado para afirmar que **no se invoca**:
- XXE clásico `file:///` apuntando a un archivo centinela en el temp dir (nunca archivos del sistema).
- DTD externo y entidad de parámetro apuntando a loopback cerrado (`http://127.0.0.1:9/xxe`), como ya manda `evals/wires/synthetic/README.md:26`.
- Billion laughs y quadratic blowup (pocos niveles, para que un fallo sea visible sin colgar el test).
- XML de 9 MiB y XML con 129 niveles de anidamiento.
- XML en UTF-16 con y sin BOM; XML con NUL.
- `DOCTYPE` en minúsculas y mayúsculas mezcladas.
- XInclude (`xi:include`) como caso documentado de "no soportado".
- Verificación del código de error, `retryable: false`, evento de auditoría y cierre como excepción de negocio.

**P3 · Completar la evidencia de evaluación.** Crear `synthetic-doctype-inyectado.xml` (entidad inocua; comentario `SYNTHETIC`), agregarlo a `manifest.json` y unificar los `case_id` entre README, manifest, archivos y `labels.csv`. Quitar `passWithNoTests: true` o hacer que `test:security` falle explícitamente si el archivo no existe.

**P4 · Documentar el contrato.** Un ADR con: límite de tamaño elegido, encoding aceptado, parser permitido, `processEntities: false`, y el comportamiento ante `DOCTYPE` (rechazo, no sanitización). Actualizar `runbook.md` con qué hacer cuando llega un XML rechazado por XXE (no reintentar, no pedir reenvío del mismo archivo, avisar al proveedor) y el glosario si cambia el vocabulario.

## Qué no verifiqué

- No corrí la suite de `wires`: no hay tests de XXE que correr (y no instalé dependencias ni ejecuté `pnpm install`, por la restricción de la tarea).
- No probé `/ingest`: no existe en el repo.
- La prueba empírica (H6) fue solo contra `@dojocoding/hacienda-sdk@0.13.0` instalado en Quimera, con un script inline; no contra `wires`, y no cubre todos los encodings posibles (probé UTF-16 decodificado como UTF-8, no UTF-16 bien decodificado, UTF-32 ni EBCDIC).
- No verifiqué el comportamiento de `@xmldom/xmldom`/`xadesjs` aislados: en el SDK siempre corren después de `checkXmlInput`, así que su manejo de entidades no es observable por esa vía.
- No verifiqué el lado UiPath/Power Automate (lectura de Gmail, cola) ni el simulador de Hacienda: fuera de este repo.
- No verifiqué el hash ni el contenido de los XML reales (`evals/wires/cases/` es gitignored y no está versionado).
