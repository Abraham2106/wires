# 08 · Privacidad del set de datos

- **Fecha:** 2026-12-13
- **Modo:** revisión de solo lectura (no se editó código ni configuración)
- **Repo:** `wires` (`C:\Users\solan\Documents\Personal\Hacks\wires`)
- **Alcance:** set de evaluación, etiquetas, artefactos locales, bitácora de auditoría y superficies de log de RPA.

## Contexto

`wires` es un bot de facturas electrónicas costarricenses con una compuerta de aprobación humana y auditoría encadenada. El repo es **público** (ADR-0007, `docs/wires/adr/0007-datos-reales-gitignored.md:7`) y todavía **no tiene commits**: todos los archivos están sin versionar (`git status` muestra todo como `??`). Eso hace que este momento sea el único en que un control de privacidad puede evitar para siempre una fuga, porque una vez commiteado un XML real, reescribir el historial no garantiza su borrado (forks, cachés, clones).

La regla del proyecto ya está escrita en tres lugares:

- `.gitignore:13-15` ignora `evals/wires/cases/` y `evals/wires/out/`.
- `evals/wires/README.md:41-48` lista qué nunca va al repo y cómo se etiqueta.
- `docs/wires/adr/0007-datos-reales-gitignored.md:11` decide que al repo suben solo hashes, etiquetas y métricas.

Además revisé `evals/wires/labels.csv`, los casos sintéticos (`evals/wires/synthetic/`), `packages/core/src/redact.ts`, el esquema de auditoría (`packages/core/src/schemas/audit.ts`), la migración `packages/wires-core/migrations/001_init.sql`, y los README de `rpa/uipath/CuadraIngesta` y `rpa/power-automate/RegistrarCompra`.

## Hallazgos

### H1 · El `.gitignore` cubre el camino previsto, no todos los caminos reales

Evidencia: `.gitignore:6-18`.

Lo que sí cubre: `.env`, `.env.*`, `*.p12`, `*.pem`, `*.key`, `evals/wires/cases/`, `evals/wires/out/`, `rpa/power-automate/out/`.

Lo que **no** cubre y puede aparecer en un repo de este tipo:

- Credenciales OAuth de Gmail descargadas como `credentials.json` / `token.json` (el nombre típico de Google), ni `client_secret*.json`.
- Certificados `.pfx`, `.jks`, `.cer`, `.crt`, ni un `.p12` renombrado.
- Volcados de Postgres (`*.dump`, `*.backup`, `pgdata/`, `*.sql.gz`). `*.sql` no se puede ignorar porque las migraciones son `.sql`.
- Logs (`*.log`) y archivos de Power Automate fuera de `rpa/power-automate/out/` (los logs reales están en `%LOCALAPPDATA%`, fuera del repo, pero alguien puede copiarlos).
- Un XML o PDF real guardado fuera de `evals/wires/cases/` (por ejemplo en la raíz, en `docs/`, o dentro de `synthetic/` por error).
- Un `.envrc` (no lo matchea `.env.*`).

`.gitignore` además se salta con `git add -f`, así que no es un control de seguridad, es una conveniencia.

### H2 · `labels.csv` hoy no tiene PII, pero el hash de la clave no anonimiza

Evidencia: `evals/wires/labels.csv:1-7`; `evals/wires/README.md:26-37`; `evals/wires/synthetic/README.md:41`.

Estado actual: las 6 filas son sintéticas, con `motivo` redactado ("Firma digital invalida (R2)", etc.), sin nombres, correos, cédulas ni montos. El header tampoco tiene columnas de PII. Eso está bien.

El problema es `clave_sha256`. La clave de Hacienda son 50 dígitos con estructura conocida (país, fecha, cédula del emisor, secuencia). Su entropía efectiva es baja: quien tenga un conjunto candidato de cédulas y fechas puede enumerar y comparar hashes. Un SHA-256 de la clave **no es anonimización**, es un pseudónimo verificable por cualquiera que pueda adivinar la entrada. Lo mismo aplica al `case_id` real si se usa "el prefijo del hash" (`evals/wires/README.md:31`) o si se publica `xml_sha256`: cualquiera que tenga el XML original puede confirmar que el caso es ese.

Además el significado del hash es ambiguo: el README de evaluación dice "SHA-256 de la clave del comprobante (o del identificador del caso)" (`evals/wires/README.md:32`), mientras que el README sintético dice que es el SHA-256 del `case_id` (`evals/wires/synthetic/README.md:41`). Verifiqué con Node que las 6 filas actuales son exactamente `sha256(case_id)`; es decir, el campo se llama `clave_sha256` pero no hashea una clave. Para casos reales, si se hashea la clave, cambia el modelo de riesgo sin que nada en el archivo lo indique.

### H3 · `redactAuditText` deja pasar PII que el propio proyecto va a manejar

Evidencia: `packages/core/src/redact.ts:5-13`.

Probé las mismas expresiones con Node (sin importar el TS) y el comportamiento es:

| Entrada | Resultado | Problema |
| --- | --- | --- |
| `Ana Perez <ana.perez@example.com>` | sin cambios | no hay regla de correos |
| `3-101-A00001` | sin cambios | cédula 4.4 alfanumérica con guiones no matchea `\b\d{9,12}\b` |
| `5060101234...` (50 dígitos) | sin cambios | la clave de Hacienda no se redacta |
| `Authorization: Bearer abc.def.ghi` | `Authorization=[redacted] abc.def.ghi` | solo tapa la palabra `Bearer`, el token queda visible |
| `123456789` (un monto) | `[id-redacted]` | falso positivo: cualquier número de 9-12 dígitos se trata como cédula |

Además `redactAuditText` recibe y devuelve un `string`: no recorre objetos ni arrays. Un payload de auditoría con `{ email: "...", cedula: "..." }` no se redacta si se pasan los valores sin stringificar campo por campo.

### H4 · La redacción de la bitácora es una convención, no una garantía

Evidencia: `packages/core/src/schemas/audit.ts:23-36`; `packages/wires-core/migrations/001_init.sql:244-245`.

`payloadRedactado` es `z.record(z.string(), z.unknown())`: acepta cualquier JSON. La columna es `jsonb` sin `CHECK` ni trigger que detecte PII, y el comentario de la migración ("Payload ya pasado por redactAuditText") confía en el llamador. No hay una única función de escritura obligatoria ni una prueba que falle si un evento contiene una cédula o un correo en claro.

### H5 · Hay PII por diseño fuera del payload de auditoría

Evidencia: `packages/wires-core/migrations/001_init.sql:45,58-61,101-110,119-139,295-308`.

- `wires_documents.clave` guarda la clave de 50 dígitos en claro (necesaria para R4/unicidad) y `artifact_ref` apunta al XML real.
- `wires_rule_results.detalle` es texto libre: una explicación de R3 puede citar la cédula del receptor; una de R5, montos exactos.
- `wires_proposals.motivo`, `explicacion_agente` y `fila_libro_json` contienen nombres de proveedor, cédula, clave y montos (la fila del libro los necesita).
- La propia migración deja pendiente "cifrado en reposo y gestión de claves para los artefactos XML/PDF" (`001_init.sql:308`).

Para un sistema local-first esto puede ser aceptable, pero significa que la bitácora no es la única superficie: la base local es un concentrador de datos fiscales y personales.

### H6 · Los artefactos locales de Power Automate tienen datos identificables y retención indefinida

Evidencia: `rpa/power-automate/RegistrarCompra/README.md:30,46-68,86-89`.

El JSON de entrada en `rpa/power-automate/out/` llevará `emisor`, `cedulaEmisor`, `clave`, montos y `aprobadoPor`. La carpeta está gitignored (bien), pero no hay política de borrado ni de permisos, y los logs de `%LOCALAPPDATA%\...\Runs\[Run ID]` viven fuera del repo sin control alguno. El README ya acierta en pasar solo identificadores por argumento porque la URL queda en el historial de Windows.

### H7 · La cola de UiPath transporta clave y `gmailMessageId`, y la regla de logs no los nombra

Evidencia: `rpa/uipath/CuadraIngesta/README.md:29-35,107-109`.

El README dice que los logs no deben imprimir el correo completo ni el token, y que las credenciales van en assets de Orchestrator (correcto). No menciona la clave de 50 dígitos, la cédula, el nombre del emisor ni los montos, que también viajan en el elemento de cola y pueden terminar en logs de Orchestrator o en capturas de pantalla.

### H8 · Los ejemplos sintéticos usan cédulas plausibles, no imposibles

Evidencia: `evals/wires/synthetic/manifest.json:7,35`; `evals/wires/synthetic/README.md:25,38-40`.

Los XML versionados usan nombres ficticios ("Ferretería Los Patitos S.A.", "Pyme Demo del Fixture S.R.L."), pero cédulas de 9 dígitos como `310123456` y `400012345`. Una cédula física de Costa Rica tiene 9 dígitos sin dígito verificador reservado: "ficticia pero válida según el formato" no garantiza que no exista una persona real con ese número. No es una fuga, pero sí una colisión posible. `0-000-000000` sí es un relleno inequívoco.

### H9 · No hay controles automáticos: el único guardián es el `.gitignore`

No hay pre-commit, gitleaks/secretlint, job de CI, ni hook de ninguna clase (busqué `.husky`, `pre-commit-config.yaml`, `gitleaks.toml`, `secretlintrc*` y no existen). `redactAuditText` no tiene pruebas: los tests del repo son `money`, `hash`, `cr-id` y la compuerta. `labels.csv` no tiene validador de esquema. Nada verifica que `evals/wires/cases/` siga vacío en el índice de git.

### H10 · La borrado del set real está documentado pero no es ejecutable

Evidencia: `evals/wires/README.md:45`.

"Se borra cuando termina la evaluación" es una intención, no un proceso: no hay script, checklist ni fecha de retención. Lo mismo para los artefactos de `out/` y los logs locales.

### H11 · Lo positivo, para no perderlo

- `labels.csv` no tiene columnas de identidad y sus filas actuales son sintéticas.
- Los sintéticos se marcan en el nombre, el `case_id` y el README, y no se mezclan con `cases/`.
- `cases/` no existe hoy en la máquina (el glob solo devolvió `labels.csv`, `README.md` y `synthetic/`): no hay datos reales presentes.
- Credenciales de Gmail/Hacienda van a assets de Orchestrator, no al repo; Power Automate recibe solo ids.
- La auditoría encadenada por hash es una buena base para detectar borrado o edición de eventos.

## Riesgos

| # | Riesgo | Impacto | Probabilidad | Por qué |
| --- | --- | --- | --- | --- |
| R1 | Un XML/PDF real se commitea en el repo público | Muy alto, irreversible | Media | Un `git add -A` o `git add -f` alcanza; no hay hook |
| R2 | Reidentificación de un caso por hash de clave o de XML | Alto | Media | Clave de baja entropía; hashes verificables por quien tiene la factura |
| R3 | PII en `payload_redactado`, `detalle`, `motivo` o `explicacion_agente` | Alto | Media-alta | Texto libre y redacción incompleta (H3-H5) |
| R4 | Secreto commiteado (`token.json`, `.pfx`, URL de Postgres) | Muy alto | Media | `.gitignore` no cubre los nombres reales (H1) |
| R5 | Cédula sintética coincide con una persona real | Medio | Baja-media | Números de 9 dígitos plausibles (H8) |
| R6 | Logs/artefactos locales compartidos (Power Automate, Orchestrator) | Medio-alto | Media | Viven fuera del repo y sin retención (H6-H7) |
| R7 | Un volcado de la base local termina en el repo | Alto | Baja-media | No está ignorado (H1) |
| R8 | Creer que reescribir historial borra la fuga | Alto | Media | Forks, clones y cachés de GitHub sobreviven |

## Propuestas

### P0 · Antes del primer commit

1. **Ampliar `.gitignore`** con, como mínimo: `credentials.json`, `token.json`, `client_secret*.json`, `*.pfx`, `*.jks`, `*.cer`, `*.crt`, `*.dump`, `*.backup`, `pgdata/`, `*.log`, `*.sql.gz`, `.envrc`, y PDFs/XML bajo `evals/` fuera de `synthetic/` (por ejemplo `evals/**/*.pdf`). Mantener `evals/wires/cases/` como está.
2. **Cambiar el esquema de pseudonimización de `labels.csv`**: una sola regla documentada para reales y sintéticos. Opción recomendada: `case_hash = HMAC-SHA256(pepper_local, case_id_aleatorio)`, con el pepper fuera del repo (variable de entorno o keychain) y el mapeo `case_id → archivo` solo local. Si no se quiere HMAC, hashear un UUID aleatorio por caso, nunca la clave ni el XML. Renombrar `clave_sha256` a algo que no prometa lo que no hace y documentar qué se hashea.
3. **Endurecer `redactAuditText`** y agregarle tests de tabla (incluyendo casos negativos): correos, cédulas con separadores y alfanuméricas, runs de 20+ dígitos (clave), `Bearer <token>` completo, JWT (`eyJ...`), `postgres://`, `password=`, `api_key=`, `-----BEGIN ... PRIVATE KEY-----`. Revisar el falso positivo de 9-12 dígitos: redactar por contexto (campo `cedula`/`emisor`/`receptor`) antes que por cualquier número.
4. **Redacción recursiva en el borde de escritura**: una sola función `appendAuditEvent()` que reciba `unknown`, recorra objetos/arrays y aplique redacción por nombre de campo y por valor; prueba que falle si un evento de ejemplo contiene PII en claro. No confiar en que cada llamador se acuerde.
5. **No guardar detalle crudo**: `wires_rule_results.detalle` debería ser estructurado (regla, campo, esperado/actual en unidades menores, referencia al documento), no un fragmento del XML. `motivo`/`explicacion_agente` se redactan antes del `INSERT`.
6. **Validador de `labels.csv`** (script + CI): header exacto, `case_id` único, `accion_esperada` en el enum, `motivo` sin `@`, sin runs de 9-12 o 50 dígitos, sin nombres de proveedor, `fecha_etiqueta` ISO.
7. **Hook de pre-commit + job de CI** con gitleaks/secretlint y un regex propio de PII costarricense (50 dígitos, cédula con y sin guiones, correo, `Bearer`, `postgres://`). Que el CI falle si aparece un `.xml` fuera de `synthetic/`, un `.pdf`, un `.log`, un `.dump` o un `.json` bajo `out/`.
8. **Política de retención local**: script que borre `evals/wires/cases/`, `evals/wires/out/` y `rpa/power-automate/out/` al terminar una evaluación; documentar ACLs de esas carpetas y no sincronizarlas a la nube.

### P1 · Antes de correr la primera evaluación real

9. **Checklist de revisión antes de commit** (manual, en este orden):

   ```sh
   git status --short                      # solo lo esperado
   git diff --cached --name-only            # allowlist de archivos
   git check-ignore -v evals/wires/cases/<archivo>   # debe decir .gitignore:14
   git ls-files --cached evals/wires/cases  # debe salir vacío
   git diff --cached | rg -n "\b\d{50}\b|[\w.+-]+@[\w-]+\.[\w.]+|Bearer|token|password|-----BEGIN|postgres://|\b\d{9,10}\b"
   ```

   Y a ojo: ningún `.xml` fuera de `synthetic/`, ningún binario nuevo, `labels.csv` solo con filas sintéticas u opacas, `motivo` sin nombres propios, ningún `git add -f`.

10. **Regla de respuesta a incidentes**: si un secreto o un XML real ya se commiteó, primero rotar/revocar (certificado, token, contraseña), después limpiar el historial. Asumir que el dato ya es público.
11. **Logs de RPA**: extender las reglas de `CuadraIngesta/README.md` a clave, cédula, nombre del emisor/receptor y montos, no solo correo y token. En Power Automate, borrar `out/` y los runs viejos después de cada prueba.
12. **Cédulas sintéticas**: usar siempre `0-000-000000` salvo cuando la prueba sea específicamente de formato; si se necesita una válida, documentar en el manifest que es ficticia y que puede colisionar, y nunca presentarla como real.

### P2 · Endurecimiento posterior

13. Cifrado en reposo y gestión de claves para DB y artefactos (ya listado como pendiente en `001_init.sql:295-308`).
14. Política de retención/particionado de auditoría y ejecuciones.
15. Anclaje externo del último `event_hash` del día para detectar truncado total de la cadena.
16. Un test de seguridad que intente inyectar PII en cada tabla de texto libre y espere que el borde la redacte.

### Qué nunca debe subir al repo

XML/PDF reales o sus capturas; nombres, cédulas, correos, teléfonos, direcciones o montos identificables de la pyme o de sus proveedores; claves de comprobante en claro; `labels.csv` con hashes reversibles de claves o con `motivo` que repita datos del proveedor; tokens OAuth de Gmail, credenciales de Hacienda, `.p12`/`.pem`/`.key`/`.pfx`; URLs de Postgres con contraseña; volcados de la base; logs de Orchestrator o Power Automate; prompts o respuestas del modelo que citen el correo o el XML; y cualquier archivo de `evals/wires/cases/`, `evals/wires/out/` o `rpa/power-automate/out/`.

## Qué no verifiqué

- No corrí la suite (`pnpm test` / `pnpm typecheck`): el repo no tiene dependencias instaladas y la tarea era de solo lectura.
- No importé `redactAuditText` como función TS; probé las expresiones equivalentes con Node. Puede haber diferencias de comportamiento por el resto del código que la use.
- No inspeccioné `evals/wires/cases/` porque no existe en esta máquina; no pude confirmar qué contiene ni sus permisos NTFS.
- No revisé historial de git: no hay commits.
- No probé `/ingest`, el agente, el MCP, la consola, UiPath ni Power Automate: esos componentes aún no existen en el repo o requieren un entorno Windows/tenant que no tengo.
- No verifiqué los logs reales de Orchestrator ni de Power Automate, ni contra el sandbox de Hacienda.
- No validé los XML sintéticos contra el XSD de Hacienda; solo grepeé sus campos principales.
- No medí la entropía real de las claves de Hacienda ni ejecuté un ataque de diccionario: el riesgo de R2 es analítico, basado en la estructura conocida de la clave.
- No revisé dependencias de terceros ni su cadena de suministro.
- No revisé código de prompts del agente porque no existe aún; la superficie de fuga hacia el modelo queda pendiente.
