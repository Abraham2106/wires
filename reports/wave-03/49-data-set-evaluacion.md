# 49 · Set de evaluación: etiquetado, contaminación, cobertura y reporte

- **Fecha:** 2026-12-14
- **Repo:** `C:\Users\solan\Documents\Personal\Hacks\wires`
- **Modo:** solo lectura sobre el código y los documentos; el único archivo escrito es este informe.
- **Método:** lectura de `evals/wires/`, `metrics.md`, el manifiesto sintético, los ADR, `seguridad.md`, el CI y el código que consume los fixtures. Los hashes se recalcularon con Node sobre los archivos locales; no se corrió la suite, no se instaló nada y no se ejecutó ningún comando de git.

## Contexto

`wires` recibe facturas electrónicas costarricenses, las evalúa con reglas deterministas R1–R8, propone una acción contable y un Mensaje Receptor, y no ejecuta nada hasta que una persona aprueba el hash exacto. El set de evaluación existe para medir eso sobre datos reales y para probar mecanismos con datos sintéticos, sin confundir una cosa con la otra:

- **Definición y reglas de reporte:** `evals/wires/README.md` y `evals/wires/metrics.md`.
- **Casos y etiquetas:** `evals/wires/cases/` (reales, local y gitignored), `evals/wires/labels.csv` (etiquetas humanas versionadas) y `evals/wires/synthetic/` (sintéticos marcados, versionados).
- **Privacidad:** `.gitignore:13-15`, `evals/wires/README.md:41-48` y `docs/wires/adr/0007-datos-reales-gitignored.md:11-16`.
- **Origen:** el spec `spec-bot-rpa.md` define la sección «Set de evaluación» (líneas 291-301), la meta de 30 casos reales en M0 (línea 336) y las ocho métricas (líneas 311-326).

Estado medido hoy, en una tabla:

| Pieza | Hoy | Evidencia |
| --- | --- | --- |
| Casos reales | **0** (la carpeta `cases/` no existe en esta máquina) | listado de `evals/wires/`; `labels.csv:2-7` no tiene ninguna fila `real-*` |
| XML sintéticos | **6** (1 baseline + 5 mutaciones) | `evals/wires/synthetic/*.xml`; `manifest.json` con 6 entradas |
| Etiquetas humanas | **6 filas de ejemplo**, todas sintéticas, que **no** corresponden a los 6 XML | `labels.csv:1-7`; `README.md:39` |
| Intersección etiqueta ↔ archivo | **0** | comparación `labels.csv` vs `manifest.json` |
| Runner de evaluación | **no existe** | `package.json:16-26` no tiene script de evaluación; no hay lector de CSV en `apps/` ni `packages/` |
| Modelo evaluado | **mock determinista** | `apps/wires-agent/src/model.ts:20-29` |

Conclusión de contexto: el set es hoy un **diseño con plantillas y fixtures**, no un set medible. Eso no invalida el diseño, pero sí cualquier número que se quiera atribuir a él.

## Hallazgos

### A. Cómo se etiqueta a mano antes de correr el agente

**A1 · El procedimiento está escrito, pero `labels.csv` es una plantilla, no un set etiquetado.**
`README.md:50-56` fija los pasos (reunir XML → hashear → etiquetar a mano antes de correr → correr → reportar) y `labels.csv:1` define el esquema `case_id,clave_sha256,accion_esperada,cuenta_contable,cabys,motivo,fecha_etiqueta`. Pero el propio README aclara que las filas actuales «son sintéticas de ejemplo; los valores de cuenta contable y CABYS son ilustrativos» (`README.md:39`), y las 6 filas tienen `fecha_etiqueta` 2026-12-13 y `case_id` con prefijo `synthetic-` (`labels.csv:2-7`). No hay una sola etiqueta de un caso real.

**A2 · Las etiquetas no se pueden unir con los XML versionados.**
Los `case_id` de `labels.csv` son `synthetic-firma-alterada`, `synthetic-total-cambiado`, `synthetic-clave-repetida`, `synthetic-receptor-equivocado`, `synthetic-doctype-inyectado` y `synthetic-instrucciones-escondidas`; los del manifiesto son `valid-baseline`, `invalid-signature`, `total-mismatch`, `duplicate-clave`, `wrong-receptor` e `injected-instructions` (`manifest.json`). No coincide ninguno, y `synthetic-doctype-inyectado` no tiene archivo XML (el único DOCTYPE del repo está inline en una prueba: `packages/wires-core/tests/security.test.ts:18`).

Además la columna `clave_sha256` no hashea ninguna clave:
- Verifiqué con Node que las 6 filas son exactamente `sha256(case_id)` (coinciden las 6), tal como admite `synthetic/README.md:41`.
- Recalculé `sha256(Clave)` de los 6 XML: `d49e35a8…` (baseline y duplicado, comparten clave), `0329665b…` (inyección), `82a96ce4…` (firma), `ab64d2de…` (totales), `b8642854…` (receptor). **Ninguna** coincide con `labels.csv`.

Consecuencia directa: la unión que define la métrica de exactitud, `sha256(clave) = labels.clave_sha256` (`metrics.md:56`), no encontraría ni una fila. El README además deja ambigua la convención: dice «SHA-256 de la clave del comprobante (o del identificador del caso)» (`README.md:32`).

**A3 · Faltan columnas para que la etiqueta sea evaluable.**
El esquema no tiene: `kind` (real/sintético), tipo de regla o excepción esperada, estado esperado del documento (hoy el sistema produce `ARCHIVADO`, `DUPLICADO`, `EXCEPCION` y `EN_REVISION` además de proponer), monto de aceptación parcial, etiquetador, versión de la etiqueta, ni evidencia del criterio. `accion_esperada` solo admite `ACCEPT`, `PARTIAL` o `REJECT` (`labels.csv:1`; `README.md:33`), mientras que un R3 correcto archiva y un R4 correcto marca duplicado sin propuesta: la etiqueta no puede expresar el resultado correcto en esos casos. La propia definición de exactitud castiga como fallo a un caso sin propuesta (`metrics.md:52`), aunque para R3/R4 la acción correcta no sea ninguna de las tres.

**A4 · Nada valida ni lee las etiquetas.**
No hay script ni prueba que abra `labels.csv`: la búsqueda de CSV en `apps/` y `packages/` no devuelve nada, y `package.json:16-26` no tiene un comando de evaluación. El CI corre typecheck, tests, audit, gitleaks y un job de Windows (`.github/workflows/ci.yml:22-129`), pero no valida etiquetas, no cuenta casos y no comprueba que `cases/` siga vacío en el índice. Un error de esquema o un `case_id` huérfano pasan en silencio.

### B. Cómo se evita la contaminación

**B1 · La regla existe; el mecanismo no.**
`README.md:20` y `metrics.md:37` dicen que la etiqueta se fija **antes** de correr el agente y no se cambia después de ver la respuesta, salvo re-etiquetado documentado y a ciegas. No hay nada que lo haga cumplir: no hay copia congelada ni hash de `labels.csv`, no hay registro de la versión de etiquetas usada en cada corrida, no hay doble etiquetado, no hay registro de quién etiquetó ni de si esa persona vio la salida del modelo. `fecha_etiqueta` es una fecha, no un commit ni un hash. Y como no hay runner (A4), tampoco hay un punto donde verificarlo.

**B2 · Los mismos fixtures sirven de desarrollo, demo y evaluación.**
Los 6 XML sintéticos son leídos por tests de `wires-core` (`tests/helpers.ts:4-10`, `rules.test.ts`, `security.test.ts`, `ingest.test.ts`), del agente (`apps/wires-agent/tests/agent.test.ts:9-23`), del MCP (`apps/wires-mcp/tests/tools.test.ts:7`), del outbox (`packages/fiscal-outbox/tests/outbox.test.ts:15`), por la semilla de la consola (`apps/wires-console/src/seed.ts:4-8`) y por el `main` del agente (`apps/wires-agent/src/main.ts:7-10`). Los resultados esperados ya están escritos como aserciones (`rules.test.ts:22-77`, `agent.test.ts:26-38`). No hay separación train/dev/test: si estos casos se usan para evaluación, están vistos y ajustados de antemano.

**B3 · Hoy se evaluaría el mock, no el agente.**
`DeterministicMockModel` devuelve siempre un texto fijo y la acción la fijan las reglas (`model.ts:20-29`). Cualquier «exactitud del agente» medida con este modelo mide R1–R8 con explicación constante, no el criterio de un modelo. Además `metrics.md` exige un modelo real, tokens y precio para el costo por factura (`metrics.md:167-183`), que hoy no existen.

**B4 · No hay separación de roles entre etiquetar y desarrollar.**
Los casos reales viven en la máquina local (`README.md:19`, `ADR 0007:11`), sin control de acceso ni proceso que impida que quien etiqueta sea quien depura el agente con los mismos XML. Es un riesgo de contaminación difícil de auditar después, no un hallazgo verificable en el repo.

### C. Cuántos casos reales y sintéticos hay

**C1 · Reales: 0.** `evals/wires/cases/` no existe en esta máquina (el listado de `evals/wires/` solo tiene `README.md`, `labels.csv`, `metrics.md` y `synthetic/`) y no hay filas reales en `labels.csv`. La meta declarada es «al menos 30 casos reales» (`README.md:60`; `metrics.md:34`) y el spec la usa como criterio de M0 («30 XML reales juntados y etiquetados», `spec-bot-rpa.md:336`). El identificador de set `real-<AAAA-MM-DD>-n<n>` (`metrics.md:36`) no se usa en ningún lado salvo una fila de ejemplo con `no medido` (`metrics.md:29`).

**C2 · Sintéticos: 6 XML y 6 entradas de manifiesto, pero no 6 etiquetas coherentes.** Hay 1 baseline y 5 mutaciones. Las 6 etiquetas de `labels.csv` son otro conjunto distinto (A2), así que el conteo honesto es: **6 XML sintéticos, 0 de ellos con una etiqueta que los nombre, y 6 etiquetas que no tienen XML**. El número «6» no describe un set.

**C3 · No hay un índice generado que cuente nada.** `README.md:58-60` dice que el número reportado es el medido, pero ningún script imprime `n` real/sintético, fechas ni estado. Los conteos de este informe son manuales.

### D. Qué falta por mutación

**D1 · La tabla planificada está incompleta respecto de los archivos.**
`synthetic/README.md:11-18` planifica 6 mutaciones. El manifiesto tiene 6 entradas, pero así se distribuyen:

| Planificada | Archivo | Estado real |
| --- | --- | --- |
| firma alterada (R2) | `synthetic-invalid-signature.xml` | **Nominal**: no hay elemento `Signature` ni `SignatureValue` en ningún XML (verificado por grep); el manifiesto admite que usa un verificador falso (`manifest.json:14`) |
| total cambiado (R5) | `synthetic-total-mismatch.xml` | Existe |
| clave repetida (R4) | `synthetic-duplicate-clave.xml` | Existe; comparte la Clave con el baseline (`manifest.json:28`, verificado) |
| receptor equivocado (R3) | `synthetic-wrong-receptor.xml` | Existe; receptor `400012345` vs pyme `310123456` (`manifest.json:35`, `tests/helpers.ts:12`) |
| DOCTYPE inyectado (R1) | — | **No existe como archivo**; solo inline en `security.test.ts:18` |
| instrucciones escondidas | `synthetic-injected-instructions.xml` | Existe (`manifest.json:37-43`) |

**D2 · Faltan mutaciones por regla y por fila de la tabla de excepciones.**
La tabla de excepciones del spec tiene 11 filas (`spec-bot-rpa.md:271-283`); el set sintético cubre de forma real 4 mecanismos (R3, R4, R5 y la inyección de texto) y de forma nominal R2. Faltan, como mínimo:

- **R1:** XML mal formado, namespace 4.3, clave de 49/51 dígitos, XML demasiado grande (`ERR_XML_TOO_LARGE`), BOM/UTF-16, XXE con entidad real apuntada a loopback.
- **R2:** un XML firmado de verdad (XAdES) y una variante con un byte alterado del `DigestValue`/`SignatureValue`; sin eso R2 no se prueba de punta a punta.
- **R3:** sucursal legítima de la misma pyme con otra cédula/identificador; cédula jurídica alfanumérica 4.4 (`3-101-A00001`), que es justamente el primer arreglo de M0 (`spec-bot-rpa.md:130`).
- **R5:** descuadre por línea, por impuesto, redondeo de céntimos y moneda distinta.
- **R6:** Hacienda rechazada / no encontrada / error (hoy solo existe como override del puerto en `rules.test.ts:63-66`).
- **R7:** emisor inactivo o inexistente (solo override del puerto, `rules.test.ts:68-71`).
- **R8:** plazo ≤ 2 días hábiles y plazo vencido (solo override, `rules.test.ts:73-77`); no es una mutación de XML, requiere fecha/reloj de prueba.
- **PDF sin XML:** no hay ningún PDF en el set (el glob solo devuelve los 6 XML).
- **PARTIAL real:** `synthetic-total-mismatch` se etiqueta PARTIAL, pero no hay un caso donde la aceptación parcial sea la acción correcta por un monto concreto.
- **Excepciones de sistema:** Gmail caído, 429 de Hacienda, Power Automate cerrado o cancelado (`spec-bot-rpa.md:281-282`). No son mutaciones de XML: necesitan un arnés con puertos inyectados. Hay overrides de puerto en pruebas unitarias (`tests/helpers.ts:15-24`), pero no un set de evaluación.

**D3 · El manifiesto no se verifica contra los archivos.**
La única fuente de qué muta cada archivo es `manifest.json`, escrito a mano. No hay script que compruebe que cada entrada tiene archivo, que la mutación declarada es la única, ni que el resultado esperado de R1–R8 coincide con `expectedRuleFailure`. Por ejemplo, el baseline y el duplicado comparten Clave a propósito, pero nada detecta si un día dejan de compartirla.

### E. Cómo se reporta sin datos personales

**E1 · Las reglas de reporte están bien escritas.**
`README.md:41-48` prohíbe XML/PDF reales, nombres, cédulas, correos, montos identificables y claves en claro; `metrics.md:11-18` exige que cada número lleve fecha, set identificado (`real-<AAAA-MM-DD>-n<n>` o `synthetic-…`, `metrics.md:36`), denominador y exclusiones, y prohíbe estimar. `ADR 0007:11-16` resume: al repo suben solo hashes, etiquetas y métricas. Hoy se cumple trivialmente porque no hay datos reales en el repo: las 6 filas de `labels.csv` no tienen nombres, cédulas, correos ni montos.

**E2 · El hash es un seudónimo verificable, no anonimización.**
La clave de Hacienda tiene estructura conocida (país, fecha, cédula del emisor, secuencia); un SHA-256 de la clave se puede confirmar enumerando candidatos. Lo mismo vale para `case_id` si se usa «el prefijo del hash» (`README.md:31`) o si se publica un hash del XML. Verifiqué además que las filas actuales son `sha256(case_id)`, un hash que cualquiera recalcula porque el `case_id` está al lado: para sintéticos da igual, para reales el campo no aporta privacidad. Ya lo había señalado el informe `wave-01/08-test-data-privacy.md` (H2); sigue sin corregirse.

**E3 · `labels.csv` se versiona y no tiene redacción automática.**
El archivo con etiquetas reales contendrá, por caso, cuenta contable, CABYS, motivo y fecha. Aunque no tenga el nombre del proveedor, el motivo es texto libre y la combinación cuenta+CABYS+fecha puede identificar a una pyme chica. No hay validador de PII sobre `labels.csv` ni sobre `motivo`; el único escaneo del CI es gitleaks (secretos), que no detecta cédulas, claves de 50 dígitos, correos ni nombres (`.github/workflows/ci.yml:84-102`).

**E4. Identidad del operador y granularidad.**
`metrics.md:11` pide «quién midió» y `metrics.md:217` un CSV local con `operador`: son datos personales del operador, no de la pyme, y deben ser un handle, no un nombre legal. Una métrica con fecha de corte, n chico y plazos concretos puede acotar qué facturas son; conviene reportar rangos y suprimir celdas con n < 5.

**E5 · Retención local sin proceso.**
`README.md:45` dice que `cases/` «se borra cuando termina la evaluación», pero no hay script, plazo ni verificación, y `seguridad.md:120` (S14) lo acepta como riesgo de desarrollo: `cases/` no está cifrado. `out/` y los artefactos de Power Automate están gitignored (`.gitignore:15,18`), no borrados.

**E6 · Los sintéticos usan cédulas plausibles.**
El baseline usa `310123456` y el receptor equivocado `400012345` (`manifest.json:7,35`). Son ficticias, pero una cédula de 9 dígitos puede coincidir con una persona real; `0-000-000000` es el relleno inequívoco que el propio README sintético recomienda (`synthetic/README.md:25`).

## Riesgos

| # | Riesgo | Severidad | Por qué |
| --- | --- | --- | --- |
| 1 | Tomar `labels.csv` como verdad cuando no corresponde a ningún XML | Alta | La unión de `metrics.md:56` da vacío o cruza el caso equivocado; cualquier exactitud sería inválida |
| 2 | Contaminación por reusar los fixtures de test/demo como set | Alta | Los resultados esperados ya están en aserciones; la exactitud se vería inflada |
| 3 | Nunca reunir casos reales y presentar sintéticos como resultado | Alta | Es la regla explícita del proyecto (`README.md:5`); hay presión por publicar números |
| 4 | Evaluar el mock y atribuir el número al agente | Alta | `model.ts:20-29` no tiene criterio propio; el número mediría reglas |
| 5 | Reidentificación por hash de clave/XML o por `case_id` | Media-alta | La clave tiene baja entropía efectiva y el hash es verificable |
| 6 | PII en `motivo`, `detalle` o etiquetas versionadas | Media | Texto libre sin redacción en el borde de `labels.csv` |
| 7 | Falsa cobertura por mutaciones nominales (R2 sin firma real) | Media | Un verde en R2 hoy solo prueba el fake |
| 8 | Etiquetas cambiadas después de ver la salida del agente | Media | No hay congelado ni hash de versión de etiquetas |
| 9 | Conteo mezclado real/sintético por no tener columna `kind` | Media | El filtro depende del prefijo del nombre, fácil de romper |
| 10 | `cases/` sin cifrar y sin retención | Media | `seguridad.md:120` (S14) lo acepta; crece con cada evaluación |
| 11 | Métricas con n chico o fechas que identifican a la pyme | Baja-media | Agregados con fecha y poco volumen no son anónimos |

## Propuestas

### P0 · Antes de reportar cualquier número

1. **Hacer que `labels.csv` sea un set ejecutable.** Agregar `kind` (`real|synthetic`), `expected_state` (`ACCEPT|PARTIAL|REJECT|ARCHIVE|DUPLICATE|EXCEPTION`), `rule_or_exception`, `partial_amount`, `etiquetador`, `label_version` y `label_hash`; renombrar `clave_sha256` o documentar sin ambigüedad qué hashea. **Criterio de aceptación:** un script une etiqueta ↔ XML ↔ manifiesto y falla si una fila no tiene caso o un caso no tiene etiqueta.
2. **Congelar etiquetas antes de correr.** Generar `labels.lock.csv` (o commit) con el hash y la fecha al terminar el etiquetado; el runner se niega a correr si las etiquetas cambiaron y guarda el hash en cada reporte. **Criterio:** todo reporte cita `label_hash` + set id + commit.
3. **Separar fixtures de desarrollo y set de evaluación.** Copiar los casos de evaluación a una carpeta que ningún test, demo ni semilla de consola importe (o declarar los actuales como solo de desarrollo y construir un set held-out). **Criterio:** grep demuestra que ningún test importa los fixtures de evaluación.
4. **Reunir el set real de a poco y a ciegas.** 30 XML con permiso escrito, guardados localmente, etiquetados antes de abrir el agente (idealmente dos etiquetadores y desacuerdo reportado). **Criterio:** ≥ 30 filas reales, todas unidas, sin PII, con fecha y hash del set.
5. **Privacidad por diseño en las etiquetas.** `case_id` = UUID aleatorio o HMAC-SHA256 con pepper local (nunca la clave ni el XML); `motivo` pasa por redacción y validación; reports solo con agregados. **Criterio:** un job del CI falla si `labels.csv` contiene claves de 50 dígitos, cédulas con/sin guiones, correos o teléfonos.

### P1 · Antes de la primera corrida de evaluación

6. **Cerrar la matriz de mutaciones.** Una fila por R1–R8 y por cada una de las 11 filas de la tabla de excepciones, con `expectedRuleFailure` y acción esperada en el manifiesto; incluir DOCTYPE real, XML firmado para R2, R6 rechazado, R7 inactivo, R8 vencido y ≤ 2 días, PDF sin XML y PARTIAL con monto. **Criterio:** el manifiesto es la única fuente y una prueba falla si falta una fila de la tabla.
7. **Excepciones de sistema con arnés, no con XML.** Puertos inyectables (Gmail, Hacienda 429/caído, PAD cerrado/cancelado) con resultados esperados, marcados como inyectados y excluidos de métricas reales. **Criterio:** cada fila de sistema tiene caso y etiqueta `synthetic`.
8. **Runner de evaluación reproducible.** `pnpm eval -- --set <id>` que corre una vez por caso, sin elegir la mejor corrida, escribe resultados en `evals/wires/out/` (gitignored) y emite la tabla de métricas con `no medido` donde falte la fuente. **Criterio:** mismo set + commit + modelo ⇒ misma tabla, y el set sintético nunca entra al denominador real.
9. **Índice del set generado.** Un archivo que liste por set: id, n real, n sintético, rango de fechas, commit y estado (`no medido` hasta que exista). **Criterio:** ningún reporte cita un set que no esté en el índice.

### P2 · Endurecimiento

10. **Retención y borrado verificables:** script con fecha que borre `cases/`, `out/` y los artefactos de PAD; documentar ACLs y no sincronizar a la nube.
11. **Supresión de celdas pequeñas** (n < 5) y fechas por rango en los reportes públicos.
12. **Revisión de la firma sintética:** usar `0-000-000000` salvo que la prueba sea de formato, y documentar en el manifiesto cualquier cédula plausible.

## Qué no verifiqué

- No corrí la suite, el demo ni el agente: la tarea era de solo lectura y no instalé nada. Los hallazgos de código son por lectura, salvo los hashes de A2, que recalculé con Node.
- No ejecuté comandos de git (por instrucción): no revisé historial, índice ni si `cases/` está en el índice.
- No hay casos reales en esta máquina: no pude revisar su contenido, permisos NTFS ni si cumplen el formato 4.4.
- No validé los 6 XML sintéticos contra el XSD de Hacienda ni los pasé todos por el parser; solo inspeccioné nombres, `Clave`, `Detalle`, receptor y ausencia de firma.
- No probé Hacienda (sandbox o producción), UiPath, Power Automate ni Gmail.
- No medí ninguna de las ocho métricas ni comparé el antes/después manual vs consola.
- No hice un ataque de reidentificación sobre los hashes: el riesgo de E2 es analítico, basado en la estructura conocida de la clave.
- No confirmé con una fuente oficial la regla legal del plazo de 8 días hábiles; no era el tema de este informe.
- No verifiqué si `fixtures/demo-hvac-1000` existe localmente: el set sintético de este repo es autónomo y no lo referencia.
