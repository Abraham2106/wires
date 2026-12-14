# 48 · Privacidad y retención del set de datos

- **Fecha:** 2026-12-14
- **Modo:** revisión de solo lectura. No se editó código, configuración ni datos; este informe es el único archivo escrito.
- **Repo:** `wires` (`C:\Users\solan\Documents\Personal\Hacks\wires`).
- **Insumos:** la spec `spec-bot-rpa.md`; `README.md`; ADR 0007; `docs/wires/seguridad.md`, `runbook.md` y `glosario.md`; `evals/wires/{README.md,labels.csv,metrics.md,synthetic/README.md}`; `packages/wires-core/migrations/001_init.sql`; código de `packages/core`, `packages/wires-core`, `packages/approval-gate` y `packages/fiscal-outbox`; `apps/wires-{console,mcp,agent,pad-bridge}`; los README de `rpa/uipath/CuadraIngesta` y `rpa/power-automate/RegistrarCompra`; `.gitignore` y `.github/workflows/ci.yml`; e informes previos (08, 17, 22, 28, 32, 42, 43).
- **Fuera de alcance:** manejo de secretos en sí (informe 17), integridad criptográfica de la cadena de auditoría (22), esquema Postgres detallado (28).

**Resumen.**

- El `.gitignore` cubre la ruta prevista del set real, pero es una convención evitable (`git add -f`), no un control; y el escaneo de CI solo busca secretos, no datos fiscales.
- No hay cifrado en reposo, ni política de retención ejecutable, ni borrado verificable. Hoy no hay facturas reales en disco: es el momento de definirlo antes de que existan copias.
- El hash protege integridad, no confidencialidad ni anonimización: el contenido sigue guardado en claro al lado del hash, y la clave de Hacienda se guarda completa en la base y en la auditoría.
- Antes de que una pyme entregue sus facturas faltan contrato/DPA, control de acceso real, cifrado, retención y borrado, lista de subencargados y límites de egress al modelo.

## Contexto

`wires` recibe facturas electrónicas costarricenses (XML de Hacienda 4.4), las revisa con reglas deterministas, propone el registro contable y el Mensaje Receptor, y no ejecuta nada hasta que una persona aprueba el hash exacto. Los datos que maneja son fiscales y personales a la vez: clave de comprobante, cédulas y nombres de emisor y receptor, líneas, montos, correo de origen y la respuesta que se envía a Hacienda en nombre de la pyme.

La pregunta de este informe no es solo “¿está `cases/` en `.gitignore`?” sino: **qué copias del dato existen, dónde viven, quién puede leerlas, cuánto tiempo sobreviven y qué se puede borrar sin romper la evidencia.** También qué tiene que ver una pyme real antes de entregar sus facturas.

El estado del repo importa para leer los hallazgos:

- La persistencia Postgres está **solo como migración**; el runtime actual usa stores en memoria (`README.md:32-35`, `packages/wires-core/src/offline-runtime.ts:24-28`).
- Las integraciones reales (Gmail desde UiPath, envío al sandbox de Hacienda, Power Automate, el set real) están **diseñadas pero no implementadas** (`README.md:32-35`).
- No hay facturas reales en esta máquina: los únicos XML del repo son seis sintéticos en `evals/wires/synthetic/`; `evals/wires/cases/`, `evals/wires/out/` y `rpa/power-automate/out/` **no existen**, y no hay `.env`, certificados, logs, volcados ni PDFs (glob sobre el repo, 2026-12-14).

Por eso esto es una revisión de diseño y de superficies latentes: lo que ya está escrito, lo que ya se guarda en claro y lo que va a hacer falta antes del primer XML de una pyme.

## Mapa de datos

Qué se guarda hoy y hacia dónde va:

| Dato | Dónde vive hoy | Quién accede | Retención actual |
| --- | --- | --- | --- |
| XML/PDF reales, metadatos mínimos | `evals/wires/cases/` (gitignored; hoy no existe) | Usuario local y cualquier proceso con acceso al disco | Indefinida por defecto; `evals/wires/README.md:45` dice “se borra cuando termina la evaluación”, sin mecanismo |
| Etiquetas humanas | `evals/wires/labels.csv` (versionado) | Público (repo público, ADR 0007) | Permanente en git |
| Métricas agregadas | `evals/wires/metrics.md` (versionado) | Público | Permanente |
| Documentos | `wires_documents` (Postgres, solo migración) — `001_init.sql:38-81` | Rol de aplicación (sin RLS definida) | Sin política (`001_init.sql:304`) |
| Resultados de reglas | `wires_rule_results.detalle` (`001_init.sql:101-110`) | Mismo rol | `ON DELETE CASCADE` desde el documento |
| Propuestas | `wires_proposals` — Mensaje Receptor XML, fila del libro, explicación, motivo (`001_init.sql:119-139`) | Mismo rol | `ON DELETE CASCADE` desde el documento |
| Aprobaciones | `wires_approvals` — actor, justificación, hash (`001_init.sql:153-173`) | Mismo rol | `ON DELETE RESTRICT` |
| Ejecuciones | `wires_executions` — `respuesta_ref`, `pad_run_id` (`001_init.sql:181-215`) | Mismo rol | `ON DELETE RESTRICT` |
| Auditoría encadenada | `wires_audit_events.payload_redactado` + `prev_hash`/`event_hash` (`001_init.sql:223-267`) | Mismo rol | Append-only en diseño; retención pendiente; `ON DELETE SET NULL` del documento |
| Outbox fiscal | En memoria hoy (`packages/fiscal-outbox/src/types.ts:17-35`); XML completo y clave | Proceso que entrega | Sin purga |
| Artefactos y logs de Power Automate | `rpa/power-automate/out/` (gitignored; hoy no existe) y `%LOCALAPPDATA%\...\Runs\[Run ID]` (`RegistrarCompra/README.md:84-89`) | Usuario Windows | Indefinida |
| Cola de Orchestrator | UiPath Cloud: clave, `gmailMessageId`, adjunto, hash (`CuadraIngesta/README.md:25-35`) | Tenant UiPath y sus usuarios | La define UiPath, no el repo |
| Correo | Buzón Gmail de la pyme | Google, la pyme y quien tenga el token | La define Google/la pyme |
| Vista para el modelo | Allowlist por herramienta: partes, cédulas, líneas, resumen, reglas (`apps/wires-agent/src/policy.ts:5-20`) | Proveedor del modelo | Depende del contrato; hoy el modelo es un mock local (`apps/wires-agent/src/model.ts:20-29`) |
| Consola / MCP | `127.0.0.1:8790` y stdio | Cualquier proceso local del equipo | Mientras corra el proceso |

## Hallazgos con evidencia

### H1 · El “gitignored real” cubre el camino previsto, no todos los caminos, y no es un control

`.gitignore:13-18` ignora `evals/wires/cases/`, `evals/wires/out/` y `rpa/power-automate/out/`; `.gitignore:6-11` cubre `.env`, `.env.*`, `.p12`, `.pem` y `.key`. No cubre nombres reales de credenciales OAuth (`credentials.json`, `token.json`, `client_secret*.json`), `*.pfx`, `*.jks`, `*.cer`, `*.crt`, volcados (`*.dump`, `*.backup`, `pgdata/`, `*.sql.gz`), logs (`*.log`), `.envrc`, ni un XML/PDF real guardado fuera de `cases/` (por ejemplo en la raíz, en `docs/` o por error dentro de `synthetic/`). Es la misma brecha que el informe 08 documentó y sigue abierta.

Además `.gitignore` se salta con `git add -f`, y el repo público no tiene forma de despublicar algo ya commiteado: forks y clones sobreviven. El CI tiene `gitleaks` sobre todo el historial (`.github/workflows/ci.yml:84-102`), pero gitleaks busca **secretos**, no claves de 50 dígitos, cédulas, correos ni XML; el informe 48 de wave-01 ya nota que la clave de Hacienda daría falsos positivos constantes (`reports/wave-01/48-secret-scanning.md:77,83`). No hay hook de pre-commit ni job que falle si aparece un `.xml` fuera de `synthetic/`, un PDF, un `.dump` o una fila de `labels.csv` con PII.

El estado actual es bueno por ausencia: no hay datos reales en el repo. Pero “gitignored” describe una intención del desarrollador, no una garantía del sistema.

### H2 · No hay cifrado en reposo en ninguna capa

La migración deja explícito que falta “Cifrado en reposo y gestión de claves para los artefactos XML/PDF” (`packages/wires-core/migrations/001_init.sql:295-308`). El modelo de amenaza lo registra como límite aceptado para desarrollo: “`evals/wires/cases/` está gitignored, pero no cifrado” (`docs/wires/seguridad.md:120`, S14). No hay mención de BitLocker/EFS, cifrado del volumen de Postgres, de los backups ni de las carpetas de `out/` en ningún documento del repo (búsqueda de `cifrad|encrypt`). Los dumps de Postgres, cuando existan, tampoco están cubiertos por `.gitignore` (H1).

Para una factura real, “está en una carpeta gitignored” no es cifrado: cualquier proceso del usuario, un backup de Windows, un antivirus o un sync a la nube puede leerla.

### H3 · La retención es una intención, no un mecanismo

- `evals/wires/README.md:45`: “`cases/` es local y gitignored. Se guarda con el permiso correspondiente y se borra cuando termina la evaluación.” No hay script, fecha, checklist ni verificación (el informe 08 lo marcó como H10 y sigue igual).
- `001_init.sql:304`: “Retención/particionado de auditoría y ejecuciones” está entre los pendientes explícitos antes de producción.
- El outbox conserva `payloadXml` completo y la clave en el ítem (`packages/fiscal-outbox/src/types.ts:25,27`); no hay purga de ítems `RESPONDIDO`, `CANCELADO` o `INCIERTO` (`outbox.ts` no borra nada del store).
- `rpa/power-automate/out/` y sus logs no tienen política de borrado (`RegistrarCompra/README.md:84-89`); los runs de Power Automate viven en `%LOCALAPPDATA%`, fuera del repo.
- La cola y los logs de Orchestrator, el buzón de Gmail y el proveedor del modelo tienen retención **externa**: el repo no puede borrarlos ni garantizarlos.
- En memoria, los datos se liberan solo cuando el proceso termina; no hay TTL.

Retención indefinida no es neutral: aumenta la superficie de fuga, el costo de un incidente y el alcance de un eventual descubrimiento judicial o de un pedido de acceso.

### H4 · Borrar hoy rompería la evidencia o dejaría huérfanos

Las FKs mezclan tres políticas distintas sobre el mismo dato:

- `wires_rule_results` y `wires_proposals` cuelgan de `wires_documents` con `ON DELETE CASCADE` (`001_init.sql:103,122`): borrar un documento sin aprobaciones elimina reglas y propuestas sin dejar rastro.
- `wires_approvals` y `wires_executions` usan `ON DELETE RESTRICT` (`001_init.sql:156,184`): con una aprobación o una ejecución, el documento ya no se puede borrar.
- `wires_audit_events.document_id` usa `ON DELETE SET NULL` (`001_init.sql:227-228`): los eventos sobreviven, pero la vista “¿Por qué?” pierde el vínculo correo→documento.

La tabla de auditoría es de solo inserción por diseño (`001_init.sql:282`) y la cadena no tiene ancla externa (`001_init.sql:305-307`): si se borra un evento, la cadena se rompe en ese punto; si se borra la cola, no hay sucesor que delate el hueco. El informe 22 ya recomienda anclar el último `event_hash` del día antes de implementar retención (`reports/wave-01/22-audit-chain-integrity.md:208`), y el 28 propone `RESTRICT` o borrado lógico en vez de `CASCADE` (`reports/wave-01/28-postgres-schema-review.md:383-384`).

Conclusión: **no se puede definir una política de retención después; hay que definirla antes de borrar la primera fila**, y separar “evidencia fiscal que se conserva” de “copias operativas que se purgan”.

### H5 · La PII entra en claro al payload de auditoría: la redacción no está en el borde de escritura

`redactAuditText` existe y está probado en aislamiento (`packages/wires-core/tests/security.test.ts:65-75`), pero **ningún escritor lo llama** (búsqueda de `redactAuditText`: solo `redact.ts` y el test). El sink de auditoría del runtime simplemente encadena el borrador tal cual (`packages/wires-core/src/offline-runtime.ts:33-38`).

Ejemplos concretos de PII en claro dentro de `payload_redactado`:

- Ingesta: `clave: invoice.clave` (`packages/wires-core/src/ingest.ts:100`, `:131`) y, en el evento `DOCUMENT_RECEIVED`, `clave`, `emisor` (cédula) y `total` (`ingest.ts:196-200`).
- Consola: la justificación libre que escribe la persona (`apps/wires-console/src/api.ts:125-138`, campo `justificacion` en `:135`).
- MCP: la explicación libre del agente (`apps/wires-mcp/src/tools.ts:241-249`, `payloadRedactado: { explicacion: ... }`).

La migración afirma “Payload ya pasado por redactAuditText: nunca PII en claro” (`001_init.sql:244-245`), pero el esquema acepta cualquier `record<string, unknown>` (`packages/core/src/schemas/audit.ts:31`) y no hay `CHECK`, trigger ni función única que lo obligue. La defensa es una convención que hoy no se cumple en tres de los caminos revisados.

### H6 · `redactAuditText` es best-effort, solo strings y no reemplaza un control estructural

La función (`packages/core/src/redact.ts:7-26`) aplica regex sobre un `string`: tapa clave de 50 dígitos, URLs de Postgres, `Authorization: Bearer`, `pin/password/secret/token/authorization/api_key`, correos, cédulas con guiones y números de 9 a 12 dígitos. No cubre nombres propios, direcciones, CABYS, texto libre del XML, ni objetos/arrays anidados; un `payload` con `{ email, cedula }` no se redacta si se pasan los valores sin stringificar campo por campo (informe 08, H3). También tiene falsos positivos: cualquier monto de 9 a 12 dígitos se convierte en `[id-redacted]`.

Sirve como última barrera, no como la única. La barrera correcta es estructural: payloads por esquema (campos permitidos por tipo de evento), no texto libre, y una sola función de escritura que redacte por nombre de campo y por valor.

### H7 · Hash no es anonimización ni confidencialidad: el contenido sigue guardado

Los hashes del sistema son buenos anclas de integridad, pero no reducen la exposición:

- `content_hash` es SHA-256 canónico de la propuesta (acción, cuenta, motivo, XML del Mensaje Receptor, fila del libro, explicación y modelo) (`packages/core/src/hash.ts:33-36`, `packages/core/src/schemas/proposal.ts:44-60`, `packages/approval-gate/src/gate.ts:37-39`). El contenido hasheado **también se guarda**: `mensajeReceptorXml`, `filaLibro` y `explicacionAgente` en la propuesta (`gate.ts:65-78`), y la fila del libro lleva `emisor`, `cedulaEmisor` y `clave` (`schemas/proposal.ts:8-21`).
- `wires_documents.clave` guarda la clave de 50 dígitos en claro (`001_init.sql:45`), necesaria para R4/unicidad. El outbox guarda clave y `payloadXml` completo (`fiscal-outbox/src/types.ts:25,27`).
- `xml_sha256` identifica el XML, pero quien tenga un XML candidato puede confirmar si es ese; y el hash sobrevive aunque el XML se borre.
- `labels.csv` usa `clave_sha256`; la clave de Hacienda tiene estructura conocida (país, fecha, cédula, secuencia) y baja entropía efectiva: un SHA-256 no es anonimización, es un pseudónimo verificable por quien pueda enumerar candidatos (informe 08, H2; formato en `evals/wires/README.md:32`).
- La cadena de auditoría sella el payload con `event_hash`: cuanto más PII lleva el payload, más difícil es borrarla sin romper la cadena (H4).

Regla práctica: un hash sirve para **demostrar que algo no cambió**, no para **ocultar qué es** ni para **poder borrarlo**.

### H8 · `artifact_ref` por defecto no es recuperable: el hash sobrevive, el contenido puede no

En la ingesta, `artifactRef` cae a `sha256:<hash>` cuando el robot no manda una ruta (`packages/wires-core/src/ingest.ts:178`), y la migración solo lo declara “ruta gitignored, objeto de storage, etc.” como texto (`001_init.sql:59-61`). No hay almacén de artefactos, ni política de custodia, ni checksum de restauración. Si el XML original se pierde, quedan `xml_sha256` y la propuesta, pero no se puede recalcular el hash, re-parsear ni explicar una decisión pasada (ya lo señaló `reports/wave-01/32-observability.md:79`).

Lo mismo aplica a PDF y metadatos: `evals/wires/README.md:19` permite PDF en `cases/`, pero `IngestRequest` solo transporta un string XML (`ingest.ts:17-23`): no hay ruta ni almacenamiento definidos para el PDF.

### H9 · La superficie de acceso es amplia para datos fiscales

- **Consola:** `GET /api/documents` devuelve clave, nombre del emisor y receptor, total, detalle de reglas, motivo y explicación de la propuesta (`apps/wires-console/src/api.ts:49-78`); `GET /api/audit` devuelve todos los eventos y la verificación de cadena (`apps/wires-console/src/server.ts:44-50`). Solo escucha en loopback (`server.ts:13-14`) y valida Host/Origin (`http-utils.ts:71-89`), pero **no hay autenticación, roles ni sesión**: cualquier proceso o usuario del mismo equipo puede leer mientras corra.
- **MCP:** `invoice.get` devuelve `clave`, emisor, receptor, líneas y resumen (`apps/wires-mcp/src/tools.ts:119-133`); `invoice.list_pending` devuelve clave y montos (`:135-147`); `hacienda.lookup_taxpayer` acepta cualquier cédula (`:155-159`). El chequeo de tenant es en proceso (`:103-110`), no hay autenticación de cliente.
- **Base de datos:** sin RLS ni autenticación por tenant; el aislamiento multi-tenant es una brecha reconocida (`docs/wires/seguridad.md:118`, S12; `001_init.sql:295-302`).
- **Modelo:** la allowlist de `invoice.get` excluye la clave, pero incluye `emisor`, `receptor`, `lineas`, `resumen` y `reglas` (`apps/wires-agent/src/policy.ts:5-20`), y esos objetos llevan nombre y cédula de ambas partes y montos (`agent.ts:42-51`). Hoy el modelo es un mock determinista (`model.ts:20-29`); con cualquier modelo real, eso es egress a un tercero.
- **Power Automate:** el JSON de entrada lleva la fila con emisor, cédula, clave y montos, más `aprobadoPor` (`RegistrarCompra/README.md:44-68`).

### H10 · Hay copias fuera del repo con retención ajena

Aunque `cases/` se borre, quedan copias en: la cola y los logs de Orchestrator (clave, `gmailMessageId`, adjunto, hash), el buzón de Gmail, los logs de Power Automate en `%LOCALAPPDATA%`, el historial de Windows de la URL `ms-powerautomate:`, los backups de Postgres (si existen) y el proveedor del modelo. El repo no tiene control sobre ellas, y ninguna política de retención local las alcanza. Para una pyme, “borré la carpeta del repo” no significa “borré mis facturas”.

### H11 · Lo que está bien y conviene no perder

- No hay datos reales en el repo: seis XML sintéticos, sin `cases/`, `out/`, certificados, `.env`, logs ni dumps.
- `.gitignore` cubre las rutas de datos previstas y los secretos más comunes; el CI corre gitleaks sobre todo el historial.
- `labels.csv` no tiene columnas de identidad y sus filas actuales son sintéticas; los casos sintéticos se marcan en nombre y `case_id`.
- La consola es local-first, en loopback, con chequeo de Host/Origin contra DNS rebinding y CSRF.
- La compuerta ata la aprobación al `content_hash` y la cadena de auditoría es verificable; la redacción existe y tiene prueba unitaria en aislamiento.
- La migración **documenta** lo que falta (RLS, privilegios, retención, ancla, cifrado) en vez de esconderlo.
- El envío a producción de Hacienda queda como decisión de la pyme dueña de las credenciales (`docs/wires/seguridad.md:121`, S15).

## Qué exige una pyme real antes de dar sus facturas

Una pyme no entrega facturas por una demo bonita: entrega cuando entiende **quién**, **para qué**, **dónde**, **por cuánto** y **qué pasa si algo sale mal**. Checklist mínimo, en el orden en que suele preguntarlo:

| Requisito | Qué significa en concreto | Estado en wires hoy |
| --- | --- | --- |
| Contrato, NDA y responsabilidad | Quién es el responsable y quién el encargado del tratamiento, finalidad, alcance, límite de responsabilidad, indemnidad, qué pasa si hay una brecha | No hay contrato ni DPA en el repo; la licencia MIT (`package.json:6`) no cubre datos de terceros |
| Permiso escrito y propósito limitado | La pyme autoriza por escrito usar sus facturas solo para aceptar/registrar y medir; nada de uso secundario ni entrenamiento | `evals/wires/README.md:19` y `metrics.md:207` mencionan “permiso escrito”, pero no hay plantilla, registro ni finalidad declarada |
| Subencargados declarados | Google (Gmail), UiPath (Orchestrator), Microsoft (Power Automate), el proveedor del modelo y cualquier hosting/backup | No hay lista; el modelo es un mock local, la cola y PAD son externos |
| Minimización y local-first | No copiar el correo completo, no mandar el XML crudo al modelo, procesar en la máquina de la pyme, pedir el mínimo scope de Gmail | El diseño evita el correo completo (`001_init.sql:59-61`) y la allowlist excluye la clave, pero manda partes, cédulas y montos al modelo; los scopes de Gmail no están definidos en el repo |
| Cifrado en reposo y en tránsito | Disco cifrado, volumen y backups de Postgres cifrados, claves gestionadas, TLS en cada salto | No existe (H2) |
| Control de acceso real | Usuarios nombrados, MFA, roles, mínimo privilegio, bloqueo de pantalla, máquina dedicada, sin sesión compartida | Consola sin auth y `actor` libre (S1); PAD corre en sesión de una persona (S13) |
| Retención y borrado verificable | Plazo por tipo de dato, borrado automático, recibo de borrado, backups incluidos, qué se conserva por obligación fiscal y dónde | No existe (H3/H4) |
| Auditoría de acceso y de decisiones | Quién vio, quién aprobó, quién ejecutó; log inmutable y consultable | Hay auditoría de decisiones en diseño; no hay auditoría de acceso; el payload lleva PII en claro (H5) |
| No uso secundario / no entrenamiento | Compromiso escrito de no entrenar, no compartir, no vender; qué retiene el proveedor del modelo | No declarado; depende del proveedor |
| Seguridad operativa | Cuenta separada, EDR, backups cifrados, rotación de secretos, respuesta a incidentes, notificación de brechas | Parcial: credenciales en assets de Orchestrator (`CuadraIngesta/README.md:105-109`); no hay runbook de incidentes ni backups |
| Evidencia y piloto | Empezar con sintéticos o facturas propias del desarrollador, luego un piloto acotado con permiso, métricas y borrado al final | Set sintético y demo offline existen; el set real no |
| Cumplimiento legal costarricense | Ley 8968 de protección de datos personales y su Reglamento (Decreto Ejecutivo 37554-JP), secreto fiscal y conservación contable; revisión con abogado y contador | No se menciona en el repo; es trabajo pendiente fuera del código |

**Mínimo no negociable para un piloto con una pyme:** permiso escrito con finalidad y plazo, contrato/DPA con subencargados, cifrado en reposo, acceso nominal con MFA, retención y borrado escritos y probados, y un ambiente separado que no se mezcle con otros datos. Sin eso, la respuesta honesta de la pyme debería ser no.

## Riesgos

| # | Riesgo | Impacto | Probabilidad | Por qué |
| --- | --- | --- | --- | --- |
| R1 | Un XML/PDF real se commitea al repo público | Muy alto, irreversible | Media | `git add -f` o un archivo fuera de `cases/`; CI no escanea PII (H1) |
| R2 | Reidentificación de casos por hash de clave o de XML | Alto | Media | Clave de baja entropía y hash verificable (H7) |
| R3 | PII en `payload_redactado`, `detalle`, `motivo` o `explicacion_agente` | Alto | Alta | Escritores no redactan y el esquema no lo impide (H5/H6) |
| R4 | Secreto commiteado (`token.json`, `.pfx`, URL de Postgres) | Muy alto | Media | `.gitignore` no cubre los nombres reales (H1) |
| R5 | Retención indefinida de copias locales, outbox y logs | Alto | Alta | No hay mecanismo de borrado (H3) |
| R6 | Borrado incompleto o que rompe la auditoría | Alto | Media | CASCADE/RESTRICT/SET NULL mezclados, sin ancla (H4) |
| R7 | Egress de datos a un proveedor de modelo sin DPA | Alto | Media | Allowlist manda nombres, cédulas y montos (H9/H10) |
| R8 | Acceso local indebido a consola, MCP o DB | Medio-alto | Media | Sin auth, sin RLS, sesión compartida (H9) |
| R9 | Volcado o backup de la base termina en el repo o en la nube personal | Alto | Media-baja | No está ignorado ni cifrado (H1/H2) |
| R10 | La pyme confía en una promesa que el repo no cumple | Alto | Media | No hay contrato, retención ni evidencia de borrado (tabla anterior) |

## Propuestas

### P0 · Antes de tocar la primera factura real

1. **Permiso y contrato:** plantilla de autorización escrita + DPA con finalidad, alcance, subencargados, no entrenamiento, retención, borrado, notificación de incidentes y responsabilidad. Registrar la firma y la fecha fuera del repo.
2. **Ampliar `.gitignore`** con `credentials.json`, `token.json`, `client_secret*.json`, `*.pfx`, `*.jks`, `*.cer`, `*.crt`, `*.dump`, `*.backup`, `pgdata/`, `*.log`, `*.sql.gz`, `.envrc`, y `evals/**/*.pdf` fuera de `synthetic/`.
3. **Hook de pre-commit + job de CI de PII** (además de gitleaks): regex de clave de 50 dígitos, cédula con y sin guiones, correo, `Bearer`, `postgres://`; fallar si hay un `.xml` fuera de `synthetic/`, un PDF, un log o un dump; validar `labels.csv` (header, `case_id` único, `motivo` sin PII).
4. **Cifrado en reposo:** BitLocker/EFS para las carpetas de datos, volumen y backups de Postgres cifrados, y claves fuera del repo. Documentar el procedimiento de restore.
5. **Redacción estructural en un único borde:** una `appendAuditEvent()` que reciba `unknown`, valide un esquema por tipo de evento y redacte por nombre de campo y por valor; prohibir `clave`, nombres y cédulas en el payload (o guardar solo un pseudónimo). Test que falle si un evento de ejemplo lleva PII.
6. **Retención y borrado:** tabla por tipo de dato con plazo, ubicación, responsable y método; script de purga para `cases/`, `out/`, logs locales, outbox y tablas operativas; recibo de borrado (lista de archivos/ids + hash del manifiesto antes de borrar). Definir qué evidencia fiscal se conserva y por qué.
7. **Acceso:** auth con usuarios nombrados y roles en consola y MCP, o al menos ACL de Windows + token efímero; no correr en una sesión compartida; MFA en Gmail, UiPath y Microsoft.
8. **Minimizar el egress al modelo:** pseudonimizar nombre y cédula antes del prompt, o usar un modelo local; si hay nube, DPA con no entrenamiento y retención cero. La allowlist actual no alcanza (manda partes completas).
9. **Cola de Orchestrator:** no poner XML/PDF ni PII en `SpecificContent`; clave enmascarada o hash; retención y acceso documentados.
10. **Power Automate:** ACL en `out/`, log a nivel mínimo sin fila completa, purga de runs viejos y de `%LOCALAPPDATA%` al terminar cada prueba.

### P1 · Antes del piloto con una pyme

11. **Piloto acotado y reversible:** 3–5 facturas reales con permiso escrito, en una máquina dedicada, con fecha de borrado pactada; medir antes/después y borrar al terminar, con recibo.
12. **Probar el borrado y el restore:** restaurar un backup, verificar la cadena de auditoría y comparar contra un ancla; borrar y demostrar que no quedan copias en las rutas acordadas.
13. **Aviso de privacidad y mapa de datos** para la pyme: qué se guarda, dónde, quién lo ve, cuánto, cómo se borra y qué subencargados intervienen.
14. **Runbook de incidentes:** qué hacer si se commitea un XML, si se pierde una laptop, si se rompe la cadena o si un proveedor tiene una brecha; rotar/revocar primero, limpiar después.

### P2 · Antes de producción

15. RLS por tenant, autenticación de la aplicación y de la consola, y un único punto de enforcement de la compuerta.
16. Gestión de claves (KMS o equivalente), backups cifrados, restore probado, anclaje externo del `event_hash` y retención particionada.
17. Revisión legal de Ley 8968/Reglamento 37554-JP, secreto fiscal y conservación contable con abogado y contador de la pyme.
18. Definir el seguro o la garantía, el límite de responsabilidad y el proceso de devolución de datos al terminar la relación.

## Qué no verifiqué

- No ejecuté comandos de git (la tarea lo prohíbe): no comprobé con `git check-ignore` ni `git ls-files` el estado real del índice, ni la visibilidad del repo. La afirmación sobre `.gitignore` es textual sobre sus patrones; la de “repo público” viene del ADR 0007 y del README.
- No corrí tests ni el demo; no modifiqué nada. La suite existe, pero no la ejecuté en esta tarea.
- No apliqué las migraciones ni probé Postgres: no hay servidor en esta tarea. Los hallazgos sobre tablas, FKs y RLS son lectura del SQL, no comportamiento observado.
- No probé la consola, el MCP ni el agente de punta a punta; leí su código y sus README.
- No ejecuté un ataque de diccionario contra `clave_sha256` ni medí entropía: el riesgo de reidentificación es analítico, basado en la estructura conocida de la clave.
- No probé `redactAuditText` contra un payload real del sistema: verifiqué por lectura que ningún escritor la llama y por el test unitario que la función existe.
- No inspeccioné permisos NTFS de `cases/` ni de `out/` porque esas carpetas no existen.
- No verifiqué la retención real de UiPath Orchestrator, Gmail, Power Automate Desktop, Windows ni del proveedor del modelo: son políticas externas, fuera del repo.
- No revisé un backup ni un restore de Postgres: no existen en el repo.
- No hice revisión legal: las menciones a Ley 8968, su Reglamento y al secreto fiscal son un punto de partida para abogado y contador, no asesoría.
- No verifiqué las versiones ni los planes de las herramientas RPA (UiPath Community, Power Automate Desktop): lo que cambie en sus planes o sus límites de retención puede cambiar este análisis.
