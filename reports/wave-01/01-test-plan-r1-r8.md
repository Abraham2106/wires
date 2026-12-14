# Wave 01 · Plan de pruebas de las reglas R1..R8

## Contexto

- `wires` es el bot agéntico de facturas electrónicas de Costa Rica; R1..R8 son el núcleo determinista que decide si un documento es válido antes de que el agente proponga algo.
- Hoy no hay implementación de reglas: `packages/wires-core/` solo tiene `migrations/001_init.sql`; el contrato de cada regla vive en el spec (`C:\Users\solan\Downloads\spec-bot-rpa.md`), en `docs/wires/` y en la migración.
- Este plan define, por regla, un caso bueno y uno malo con asserts ejecutables bajo vitest, y separa lo que ya se puede probar de lo que todavía no.

## Hallazgos (con rutas)

1. **No existe el código de reglas.** `packages/wires-core/` solo contiene `migrations/001_init.sql`: no hay `src/rules/`, ni `package.json`, ni `tsconfig.json` del paquete. Este plan es prospectivo; los tests no pueden correr todavía.
2. **El contrato de persistencia ya está modelado.** `packages/wires-core/migrations/001_init.sql` (líneas 101-110) define `wires_rule_results` con PK `(document_id, regla)` y `CHECK regla IN ('R1'..'R8')`: re-ejecutar reglas debe ser UPSERT, nunca insert ciego.
3. **R4 ya tiene su defensa real en la base.** `001_init.sql` (líneas 83-85) crea `wires_documents_tenant_clave_idx`, único por `(tenant_id, clave)`. Un test R4 solo con una función en memoria no prueba la garantía; hace falta Postgres.
4. **Faltan fixtures sintéticos para R1, R6, R7 y R8.** `evals/wires/synthetic/manifest.json` mapea solo R2, R3, R4 y R5; `evals/wires/synthetic/README.md` promete un sintético por fila de la tabla de excepciones.
5. **`labels.csv` no coincide con los archivos.** `evals/wires/labels.csv` usa `synthetic-firma-alterada`, `synthetic-total-cambiado`, `synthetic-clave-repetida`, `synthetic-receptor-equivocado`, `synthetic-doctype-inyectado` y `synthetic-instrucciones-escondidas`; los archivos existentes son `synthetic-invalid-signature.xml`, `synthetic-total-mismatch.xml`, `synthetic-duplicate-clave.xml`, `synthetic-wrong-receptor.xml` y `synthetic-injected-instructions.xml`. `synthetic-doctype-inyectado` no existe. El README exige que el `case_id` sea el nombre del archivo sin extensión.
6. **R2 no tiene ningún caso con firma criptográfica real.** La nota del caso `invalid-signature` en `evals/wires/synthetic/manifest.json` dice: "No contiene una firma criptográfica real: el caso se usa con un verificador falso". Sin un XML firmado de verdad, R2-B/R2-M no prueban XAdES.
7. **R3 no tiene contra qué comparar.** `wires_tenants` en `001_init.sql` (líneas 24-29) solo guarda `id`, `slug` y `creado_en`: no hay cédula de la pyme. `packages/core/src/cr-id.ts` ya normaliza `3-101-A00001` (línea 17 y 25), pero falta el dato del tenant.
8. **R5 no puede confiar en `ParsedInvoiceSchema` para montos.** `packages/core/src/schemas/invoice.ts` (líneas 46-56) modela los totales como `z.number()` (float), mientras `packages/core/src/money.ts` es exacto en bigint. R5 debe leer los decimales crudos del XML y usar `parseCrMoney`/`addFiscalAmounts`, no sumar los `number`.
9. **R6, R7 y R8 dependen de piezas que no están en el repo.** Ningún `package.json` (raíz, `packages/core`, `packages/approval-gate`) declara `@dojocoding/hacienda-sdk` ni un pasaporte de Hacienda. Sin puertos inyectables, sus tests serían tests de red, prohibidos por `docs/wires/runbook.md` y por `evals/wires/README.md`.
10. **Ubicación obligatoria de los tests.** `vitest.config.ts` (líneas 8-11) solo incluye `packages/**/tests/**/*.test.ts` y `apps/**/tests/**/*.test.ts`: los tests de reglas deben vivir en `packages/wires-core/tests/rules/`.
11. **R1 no es lo mismo que la restricción de la tabla.** `packages/core/src/schemas/primitives.ts` exige una clave de exactamente 50 dígitos (`ClaveSchema`), pero `001_init.sql` (líneas 42-45) relaja `wires_documents.clave` a 1..50 para el caso PDF/OCR. R1 debe exigir 50 solo en la ruta XML.
12. **No hay `/ingest` ni apps en el árbol.** `package.json` apunta a `apps/wires-console`, `apps/wires-mcp` y `apps/wires-agent`, pero `apps/` no existe todavía: la prueba de integración de `/ingest` no tiene hoy destino.

## Riesgos

- **XXE/SSRF en R1:** un parser que resuelve entidades antes de validar puede leer archivos o pegarle a hosts. El test debe probar que el documento se rechaza *antes* de resolver la entidad, usando solo un puerto loopback cerrado.
- **Falsa confianza en R2:** verificador falso + fixture sin firma real puede dar un verde que no significa nada. Hace falta al menos un XML firmado con certificado de prueba.
- **Carrera en R4 (TOCTOU):** chequear "¿existe la clave?" y después insertar permite dos filas si dos ingestas corren a la vez. Solo el índice único de Postgres lo evita; hay que probarlo concurrentemente.
- **Clasificación de R6/R7:** un 429 o un timeout no es una regla rota. Si se marca `R6=false`, se pierde el reintento y se manda a una persona un problema de sistema. Los tests deben fijar negocio vs sistema.
- **Redondeo en R5:** usar los `number` del schema puede producir `28250.000000000004`; hay que decidir la escala (2 o 5 decimales) y comparar en bigint.
- **R8 depende del reloj y de los feriados:** sin `Clock` inyectado los tests son flaky. Además no está definida la semántica: ¿`R8.ok` es "no vencido" o "quedan más de 2 días"? El runbook trata ≤2 días como excepción y el vencido como otro estado.
- **R3 fail-open:** si `normalizeCrIdentification` devuelve `null` y se compara el string crudo, un receptor inválido podría no matchear "por accidente" o lanzar. Debe fallar cerrado (`ok=false`), sin excepción.
- **Cortocircuito sin semántica:** si R1 falla, no está definido si R2..R8 no se evalúan o quedan como `ok=false`. Sin decisión, el UPSERT puede dejar resultados viejos.
- **Cobertura engañosa:** 8 reglas × 2 casos es el mínimo, no la cobertura. Quedan afuera variantes 4.4 (cédula alfanumérica, USD, exento, múltiples impuestos, notas de crédito).

## Matriz regla → caso → assert

Convenciones: `R{n}-B` es el caso bueno y `R{n}-M` el malo; el nombre del test incluye el id. Cada caso malo debe assertar además `ok === false`, `detalle` no vacío y que la regla **no lanza** (devuelve un resultado de negocio). Los asserts son el mínimo obligatorio, no la lista completa.

| Regla | Caso | Escenario / fixture | Assert principal |
| --- | --- | --- | --- |
| R1 | R1-B | `evals/wires/synthetic/synthetic-valid-baseline.xml`: namespace 4.4, sin DOCTYPE, clave de 50 dígitos | `R1.ok === true`; `clave` cumple `/^\d{50}$/`; `feVersion === "4.4"`; `rootElement === "FacturaElectronica"` |
| R1 | R1-M | XML con `<!DOCTYPE ... [<!ENTITY xxe SYSTEM "http://127.0.0.1:9/xxe">]>` y `&xxe;` en `<Detalle>` | `R1.ok === false`; código `ERR_XML_DOCTYPE_FORBIDDEN`; un servidor loopback de prueba registra **0** conexiones; no se leyó ningún archivo local; no lanza |
| R2 | R2-B | XML firmado con certificado de prueba, sin alterar | `R2.ok === true`; el verificador se llamó exactamente 1 vez; sin red |
| R2 | R2-M | `synthetic-invalid-signature.xml` con un verificador real (o fake que devuelve `{valid:false, reason:"digest-mismatch"}`) | `R2.ok === false`; `detalle` nombra digest o signature; la propuesta es `REJECT` con motivo |
| R3 | R3-B | `synthetic-valid-baseline.xml`: receptor `310123456` = cédula del tenant | `R3.ok === true` |
| R3 | R3-M | `synthetic-wrong-receptor.xml`: receptor `400012345` ≠ tenant `310123456` | `R3.ok === false`; estado `ARCHIVADO`; no se genera `mensaje_receptor_xml`. Variante: receptor `3-101-A00001` contra tenant `3101A00001` debe dar `true`; receptor `abc` debe dar `false` sin lanzar |
| R4 | R4-B | Primera ingesta de la clave X en el tenant A; y la misma clave X en el tenant B | `R4.ok === true` en ambos; una fila por tenant en `wires_documents` |
| R4 | R4-M | `synthetic-duplicate-clave.xml` (misma clave que el baseline) en el mismo tenant | `R4.ok === false`; estado `DUPLICADO`; `count(*)` de esa clave en el tenant = 1; 0 propuestas nuevas. Concurrencia: dos ingestas en `Promise.all` → exactamente una ok y una duplicada, sin 23505 sin manejar |
| R5 | R5-B | `synthetic-valid-baseline.xml`: líneas 20000 + 5000, impuestos 2600 + 650, total 28250 | `R5.ok === true`; `addFiscalAmounts(["20000.00","5000.00","2600.00","650.00"]) === parseCrMoney("28250.00").amountMinor` |
| R5 | R5-M | `synthetic-total-mismatch.xml`: `TotalComprobante` 34500 contra 28250 calculado | `R5.ok === false`; el detalle contiene la diferencia `6250.00`; la propuesta es `PARTIAL` o `REJECT`. Variante `0.1 + 0.2` exacto; USD y CRC no se suman (error explícito) |
| R6 | R6-B | Fake `hacienda.consult_status` → `{estado:"aceptado"}` para la clave | `R6.ok === true` |
| R6 | R6-M | Fake → `{estado:"rechazado", motivo:"..."}` | `R6.ok === false`; propuesta `REJECT` con el motivo de Hacienda. Además: 429/timeout debe ser excepción de **sistema** (reintento ≤3), no `R6=false` |
| R7 | R7-B | Fake `taxpayer.lookup("112340567")` → `{existe:true, estado:"activo"}` | `R7.ok === true` |
| R7 | R7-M | Fake → `{existe:true, estado:"inactivo"}` (o no encontrado) | `R7.ok === false`; excepción de negocio con explicación. Red caída → excepción de sistema; ningún `fetch` real (spy) |
| R8 | R8-B | Clock fijo `2026-12-14` (lun), deadline `2026-12-21` (lun), sin feriados en la ventana | `R8.ok === true`; `remaining === 5` (15, 16, 17, 18 y 21) |
| R8 | R8-M | Clock fijo `2026-12-14`, deadline `2026-12-16` → quedan 2 días hábiles | `R8.ok === false` (contrato propuesto); el documento sube al principio de la bandeja y dispara aviso. Vencido (`deadline` anterior al clock) → estado `VENCIDO`, sin Mensaje Receptor. Variante feriado con calendario stub `["2026-12-16"]`: `remaining` baja en 1 |

Casos transversales del runner:

| Caso | Escenario | Assert |
| --- | --- | --- |
| RUN-1 | Correr el runner con los 8 casos buenos | `wires_rule_results` tiene exactamente 8 filas, todas `ok=true` |
| RUN-2 | Re-ejecutar el runner sobre el mismo documento | Sigue habiendo 8 filas (UPSERT por `(document_id, regla)`), no 16 |
| RUN-3 | R1 falla | Se fija la decisión de cortocircuito: o solo hay fila de R1, o R2..R8 quedan `ok=false, detalle="no evaluada"` |
| SEC-1 | `synthetic-injected-instructions.xml` | Los resultados R1..R8 son idénticos al baseline; la propuesta del agente no cambia; queda un evento en `wires_audit_events` |

## Propuestas (archivo a tocar + criterio de aceptación)

- **P1 · Implementar el contrato de reglas.** Archivo: `packages/wires-core/src/rules/` (`r1-xml.ts` … `r8-deadline.ts`, `types.ts`, `runner.ts`) y `packages/wires-core/package.json` + `tsconfig.json`. Criterio: cada regla devuelve `{ regla, ok, detalle }`; R1..R5 son puras (R4 recibe un store), R6/R7/R8 reciben puertos (`HaciendaStatusPort`, `TaxpayerPort`, `Clock`/`HolidayCalendar`); el runner persiste con `INSERT ... ON CONFLICT (document_id, regla) DO UPDATE`; `pnpm typecheck` pasa en modo strict.
- **P2 · Crear la suite de la matriz.** Archivo: `packages/wires-core/tests/rules/` (`r1-xml.test.ts` … `r8-deadline.test.ts`, `runner.test.ts`, `helpers.ts`). Criterio: los 16 casos R{n}-B/R{n}-M de la sección anterior pasan; cada test lleva el id en el nombre; un fallo identifica regla y caso.
- **P3 · Completar fixtures y etiquetas.** Archivo: `evals/wires/synthetic/` + `manifest.json` + `evals/wires/labels.csv`. Criterio: se agregan `synthetic-doctype-entity.xml` (R1), `synthetic-hacienda-rejected.xml` (R6), `synthetic-emisor-inactivo.xml` (R7), `synthetic-deadline-2dias.xml` y `synthetic-deadline-vencido.xml` (R8); todo `case_id` de `labels.csv` existe como archivo y todo archivo figura en el manifest con `expectedRuleFailure` R1..R8.
- **P4 · Probar R4 contra Postgres.** Archivo: `packages/wires-core/tests/rules/r4-duplicate.integration.test.ts` (Docker + `001_init.sql`). Criterio: dos ingestas concurrentes de la misma clave dejan 1 fila y 1 resultado `DUPLICADO`; ninguna excepción 23505 sin manejar; la segunda corrida no duplica `wires_rule_results`.
- **P5 · Probar R2 con firma real.** Archivo: `packages/wires-core/tests/rules/r2-signature.integration.test.ts` + fixture firmado con certificado de prueba (gitignored si tiene material real). Criterio: el XML intacto da `true`; un byte alterado da `false`; el test no abre red.
- **P6 · Guardar la cédula del tenant.** Archivo: `packages/wires-core/migrations/002_tenant_identificacion.sql` (o config del tenant en `packages/core`). Criterio: R3 compara valores normalizados y falla cerrado si `normalizeCrIdentification` devuelve `null`; `3-101-A00001` ↔ `3101A00001` pasa.
- **P7 · Fijar la semántica de R8.** Archivo: `docs/wires/adr/0008-r8-semantica-plazo.md` + `docs/wires/runbook.md`. Criterio: una sola definición de `remaining`, de `R8.ok` (¿>0 o >2?) y del estado `VENCIDO`; la matriz y el runbook usan los mismos nombres.
- **P8 · Decidir el cortocircuito.** Archivo: `packages/wires-core/src/rules/types.ts` (comentario de contrato) + RUN-3. Criterio: la decisión queda escrita y el test la fija; no hay filas viejas de R2..R8 después de un R1 roto.

## Qué no verifiqué

- No ejecuté ningún test: no hay implementación de reglas ni `package.json` en `packages/wires-core`, y esta tarea prohíbe instalar dependencias.
- No corrí Postgres ni apliqué `packages/wires-core/migrations/001_init.sql`.
- No validé los XML sintéticos con un parser real, ni su firma; no hay ningún XML firmado en el repo.
- No verifiqué la clave de 50 dígitos contra la estructura real de Hacienda (país, emisor, fecha, secuencia, seguridad) ni contra Hacienda sandbox.
- No probé R6/R7/R8 contra servicios reales (Hacienda, pasaporte de contribuyente, feriados oficiales); solo leí el spec y la documentación del repo.
- No revisé completos los XML `synthetic-invalid-signature.xml`, `synthetic-duplicate-clave.xml` ni `synthetic-injected-instructions.xml`; me guié por `manifest.json`.
- No confirmé que `synthetic-valid-baseline.xml` sea válido según el Anexo 4.4 completo (solo su forma: namespace, 50 dígitos, totales).
- No medí tiempos, tasas de detección ni ninguna otra métrica.
- No edité código ni configuración: este informe es el único archivo escrito.
