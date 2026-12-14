# Secretos: estado actual del repo

Fecha: 14 dic 2026 · Repo: `wires` · Subagente de solo lectura (no se editó código, no se instaló nada, no se tocó git).

## Contexto

Esta tarea pidió relevar el estado actual de secretos en cinco frentes: `.gitignore`, la redacción ampliada, el CI de gitleaks, las variables de entorno reales e inexistentes, y qué falta antes de conectar Gmail, Hacienda y Power Automate Desktop (PAD). Es una actualización de `reports/wave-01/17-secrets-handling.md` y `reports/wave-01/48-secret-scanning.md`: algunos hallazgos de esos informes ya se cerraron (existen pruebas de `redact` y el job de gitleaks), y otros siguen abiertos.

Revisé: `.gitignore`; `packages/core/src/redact.ts` y `packages/wires-core/tests/security.test.ts`; `.github/workflows/ci.yml`; los únicos `process.env` del código; `packages/wires-core/src/ingest.ts`; `apps/wires-console/src/{server,api}.ts`; `packages/core/src/schemas/audit.ts`; `packages/wires-core/migrations/001_init.sql`; `packages/fiscal-outbox/src/types.ts`; los README de `rpa/uipath/CuadraIngesta` y `rpa/power-automate/RegistrarCompra` y el `project.json` de UiPath; `docs/wires/seguridad.md`, `docs/wires/adr/0007-datos-reales-gitignored.md` y `docs/wires/runbook.md`; `README.md` y `package.json`.

Resumen en una frase: hay una función de redacción bastante mejor que la de wave-01 y un job de gitleaks en CI, pero **no hay** un módulo de configuración, ni `.env.example`, ni almacén de secretos, ni un escritor que aplique la redacción, y la única variable de entorno real del código es `WIRES_CONSOLE_PORT`; con eso, Gmail/Hacienda/PAD todavía no se pueden conectar de forma segura.

## Hallazgos

### H1 · `.gitignore` cubre lo básico, pero no los archivos que generan Gmail, UiPath y PAD

Evidencia: `.gitignore:6-18`.

Cubre: `.env`, `.env.*`, `*.p12`, `*.pem`, `*.key`, `evals/wires/cases/`, `evals/wires/out/` y `rpa/power-automate/out/`. Es lo que promete el ADR 0007 (`docs/wires/adr/0007-datos-reales-gitignored.md:11`) y el README (`README.md:77-81`).

No cubre, y son justo archivos que aparecen al conectar las integraciones:

- `credentials.json` / `token.json` de Google OAuth (Gmail). Son los nombres típicos que genera la librería de Google y hoy no están ignorados.
- `Data/Config.xlsx` de UiPath (REFramework). El README del robot aclara que lo sensible va a Orchestrator, pero el archivo generado es binario y gitleaks no lo inspecciona por dentro (`rpa/uipath/CuadraIngesta/README.md:86`).
- `*.pfx` (el análogo Windows de `.p12`), `*.jks`/`*.keystore`, y claves SSH sin extensión (`id_rsa`, `id_ed25519`).
- `.envrc` (direnv), `.npmrc` (puede llevar tokens de registry), `.git-credentials`, `*.log`, y `rpa/uipath/**/Data/`.
- `*.P12` en un filesystem case-sensitive (CI Linux) no coincide con `*.p12`.

Detalle que puede morder al revés: el patrón `.env.*` también ignora `.env.example`, así que cuando se cree un ejemplo habrá que agregar `!.env.example`.

Hoy no existe ninguno de esos archivos en el árbol (búsqueda de `.env*`, `credentials.json`, `token.json` y `Config.xlsx`: sin resultados). El riesgo es futuro, y por eso importa antes de conectar.

### H2 · La redacción está ampliada y probada, pero no se aplica en ningún escritor

`redactAuditText` (`packages/core/src/redact.ts:7-27`) ahora tapa, en este orden: clave de 50 dígitos (`[clave-redacted]`), credenciales embebidas en URLs `postgres://`, `Authorization: Bearer <token>` completo, valores de `pin|password|secret|token|authorization|api_key`, correos, cédulas con guiones (incluida la alfanumérica 4.4 `3-101-A00001`) y números de 9 a 12 dígitos.

Tiene pruebas: `packages/wires-core/tests/security.test.ts:65-75` verifica una cadena combinada (Bearer, correo, cédula alfanumérica, cédula numérica y clave de 50 dígitos). Eso cierra la queja de `docs/wires/seguridad.md:123` (S17) sobre la ruta de `test:security` (`package.json:20`), aunque el documento **no está actualizado**: la línea 86 sigue diciendo “Implementado (sin pruebas)” y la 123 afirma que el archivo no existe.

El problema es el borde de escritura:

- Ningún escritor de producción llama `redactAuditText`. Un grep en `packages/**/src` solo devuelve su definición/export; el único uso es el test.
- `packages/wires-core/src/ingest.ts` arma los payloads a mano con datos crudos: `clave: invoice.clave` (líneas 100, 131, 197), `emisor: invoice.emisor.numeroIdentificacion` (198) y `detalle` de reglas (216).
- `apps/wires-console/src/api.ts:131-136` guarda `justificacion` cruda en el evento de aprobación, y la compuerta la persiste también en `wires_approvals.justificacion` (`001_init.sql:160`).
- La migración documenta `payload_redactado` como “Payload ya pasado por redactAuditText: nunca PII en claro” (`001_init.sql:244-245`), pero el esquema Zod acepta cualquier JSON (`packages/core/src/schemas/audit.ts:31`) y no hay `CHECK`, trigger ni escritor único que lo garantice.

Conclusión: la redacción existe como biblioteca, no como control del camino real de datos.

### H3 · La redacción sigue siendo best-effort: casos concretos que deja pasar

Repliqué las mismas expresiones regulares con Node (no importé el TS) y estos son resultados medidos:

| Entrada | Salida actual | Problema |
| --- | --- | --- |
| `Authorization: Basic dXNlcjpwYXNz` | `Authorization=[redacted] dXNlcjpwYXNz` | solo cubre `Bearer`; el token Basic queda visible |
| `password="my secret"` | `password=[redacted] secret"` | `\S+` corta en el espacio; parte del valor sobrevive |
| `token: abc def` | `token=[redacted] def` | ídem |
| `eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.firma` (JWT sin encabezado) | sin cambios | no hay regla para JWT |
| `sk-proj-abc123456789` | sin cambios | no hay reglas para claves de modelo |
| `postgresql://usuario:clave@host/db` | sin cambios | solo matchea `postgres://`, no `postgresql://` ni `jdbc:postgresql://` |
| `-----BEGIN PRIVATE KEY----- MIIE` | sin cambios | no hay regla para bloques PEM |
| `run 5555…` (52 dígitos) | sin cambios | la clave solo matchea si el run es exactamente de 50 dígitos con límites de palabra |
| `monto 123456789 CRC` | `monto [id-redacted] CRC` | falso positivo: cualquier número de 9-12 dígitos se trata como cédula |
| `cedula 3 101 A00001` | sin cambios | variantes con espacios no se cubren |

Además, recibe y devuelve `string`: no recorre objetos ni arrays. Un payload `{ token: "...", cedula: "..." }` no se redacta si los valores no se stringifican campo por campo. Sirve como última defensa, no como el control principal.

### H4 · El CI de gitleaks existe, pero es la configuración mínima

Evidencia: `.github/workflows/ci.yml:84-102`. El job `secret-scan` hace checkout con `fetch-depth: 0` y corre `gitleaks/gitleaks-action@v2` con `GITHUB_TOKEN` y `GITLEAKS_ENABLE_COMMENTS: "false"`; el workflow declara `permissions: contents: read`.

Lo que falta:

- No hay `.gitleaks.toml` ni `.gitleaksignore` (búsqueda en todo el repo: sin resultados). Se usan solo las reglas por defecto: sin reglas propias para la clave de 50 dígitos, cédulas CR, JWT, `sk-*`, Google OAuth, DSN de Postgres ni nombres de archivo del proyecto.
- No hay barrido por ruta: un `Config.xlsx`, un `.nupkg` o un `.p12` renombrado pasan si su contenido no matchea una regla, porque gitleaks no lee dentro de binarios.
- El action está pinneado por tag móvil (`@v2`), no por SHA.
- No hay hook local: no existen `.githooks/`, `.husky/`, `.pre-commit-config.yaml`, `lefthook*` ni `.npmrc` (búsqueda con glob). Tampoco hay un `.gitleaks.toml` que compartir entre CI y hook.
- `GITLEAKS_LICENSE` se menciona en un comentario (`ci.yml:101-102`) pero no está definido; en cuenta personal no hace falta, en organización sí.
- No hay job que falle si aparece un archivo prohibido por ruta (XML real fuera de `synthetic/`, `.pdf`, `.log`, `.dump`).

### H5 · Variables de entorno: una real en código, dos en CI, y el resto solo existe en informes

Reales, en código:

| Variable | Dónde | Estado |
| --- | --- | --- |
| `WIRES_CONSOLE_PORT` | `apps/wires-console/src/server.ts:90` | Única lectura de entorno del código. Sin validar: `Number("abc")` da `NaN` y rompe el arranque; default `8790` |

Reales, solo en CI: `GITHUB_TOKEN` y `GITLEAKS_ENABLE_COMMENTS` (`.github/workflows/ci.yml:97-100`). `GITLEAKS_LICENSE` está mencionada en un comentario, no definida.

Inexistentes en el código (aparecen solo en informes o documentos de diseño, sin `.env.example`, sin `dotenv` y sin módulo de configuración):

- Postgres: `DATABASE_URL` / `WIRES_DB_URL` / `WIRES_DATABASE_URL` / `WIRES_TEST_DATABASE_URL` (los informes ni siquiera coinciden en el nombre).
- Tenant y pyme: `WIRES_TENANT_ID`, `WIRES_PYME_CEDULA`, `WIRES_NUMERO_CONSECUTIVO_RECEPTOR`.
- Hacienda: `WIRES_HACIENDA_ENV`, `WIRES_HACIENDA_P12_PATH`, `WIRES_HACIENDA_PIN`, `WIRES_HACIENDA_CREDENTIALS_FILE`.
- Gmail: `WIRES_GMAIL_OAUTH_CLIENT_ID`, `WIRES_GMAIL_OAUTH_CLIENT_SECRET`, `WIRES_GMAIL_OAUTH_REFRESH_TOKEN`.
- Modelo: `WIRES_MODEL_PROVIDER`, `WIRES_MODEL_NAME`, `WIRES_MODEL_BASE_URL`, `WIRES_MODEL_API_KEY`.
- PAD: `WIRES_PAD_FLOW_ID`, `WIRES_PAD_ENVIRONMENT_ID`, `WIRES_PAD_BOOK_PATH`, `WIRES_PAD_INTEGRATION`, `WIRES_PAD_CONFIRM_DIALOG`.
- Ingesta/UiPath: `WIRES_INGEST_BASE_URL`, `WIRES_INGEST_TOKEN`, `WIRES_UIPATH_MCP_TOKEN`.

Las credenciales de UiPath y de PAD viven fuera del repo por diseño: assets de Orchestrator / Integration Service y la sesión Windows (`rpa/uipath/CuadraIngesta/README.md:105-109`; `rpa/power-automate/RegistrarCompra/README.md:30`). Eso está bien, pero significa que el repo no puede verificar que existan.

### H6 · Qué falta antes de conectar Gmail, Hacienda y PAD

Transversal:

- Un módulo único de configuración (Zod ya es dependencia de `@wires/core`) con subconjunto por proceso, que falle al arranque si falta lo obligatorio y nunca imprima valores.
- `.env.example` con nombres y comentarios (nunca valores) y `!.env.example` en `.gitignore`.
- Almacén de secretos real (keychain del SO, assets de Orchestrator o env inyectado por el despliegue) y un procedimiento de rotación/revocación. `docs/wires/runbook.md` no menciona secretos, rotación ni fuga.
- Redacción en el borde del logging/auditoría (H2) y un logger estructurado; hoy `demo.ts` imprime detalles de reglas que pueden incluir cédulas o nombres.
- Autenticación de la consola y del `/ingest`: `apps/wires-console/src/server.ts:47-68` expone `POST /ingest` sin token (solo loopback) y el actor de aprobación es texto libre (`api.ts:105-116`).
- Persistencia real: la compuerta solo tiene `InMemoryApprovalStore` (`packages/approval-gate/src/store.ts:23`) y el outbox solo `memory-store.ts`; no hay adaptador Postgres.

Gmail:

- Flujo OAuth (client id/secret, refresh token), dónde se guardan `credentials.json`/`token.json`, y su entrada en `.gitignore`.
- Assets/credenciales de Orchestrator para el robot UiPath y, si se usa Integration Service, la conexión OAuth de Gmail; nada de eso está definido en el repo.
- Token para `POST /ingest` (hoy no existe) o una decisión explícita de que loopback alcanza.
- Procedimiento de revocación del token de Gmail.

Hacienda:

- Manejo del certificado `.p12` y su PIN: ruta fuera del repo, PIN por keychain/env, carga del certificado y selección explícita de sandbox vs producción. `.p12` está ignorado, el PIN no tiene mecanismo.
- Cliente real de Hacienda: `packages/fiscal-outbox/src/types.ts:60-65` solo define `DeliveryPort`; no hay implementación que firme ni envíe el Mensaje Receptor.
- Outbox durable con idempotencia y worker; hoy el store es en memoria.
- Guard de producción por defecto (sandbox salvo opt-in explícito) y errores sin XML, clave ni credenciales.

PAD:

- Configuración de `flowId`, `environmentId` y ruta del libro; no hay módulo ni archivo de config para eso.
- Integridad de los archivos de entrada/resultado (`contentHash`, `runId`): el puente ya valida `proposalId`/`contentHash` (`apps/wires-pad-bridge/src/launch.ts:80-94`), pero el archivo no está firmado.
- Política para los logs de PAD, que viven fuera del repo (`%LOCALAPPDATA%\...\Runs\[Run ID]`) y pueden contener la fila completa.
- Verificar que la URL `ms-powerautomate:` no lleve nunca secretos (hoy el diseño dice que solo lleva identificadores; correcto).

## Riesgos

| ID | Riesgo | Severidad | Probabilidad | Evidencia |
| --- | --- | --- | --- | --- |
| S1 | Se commitea `token.json`/`credentials.json` de Gmail y se filtra el correo de la pyme | Alta | Media | H1; gitleaks por defecto puede no reconocer OAuth JSON (H4) |
| S2 | Clave de Hacienda, cédula o justificación sensible quedan en claro en auditoría o logs | Alta | Alta | H2; `ingest.ts:100,131,197-198`; `api.ts:131-136` |
| S3 | La redacción da falsa confianza: un token Basic, un JWT o un PEM pasa intacto | Alta | Media | H3 |
| S4 | gitleaks no detecta secretos propios del dominio (clave de 50 dígitos, cédula, OAuth) o archivos binarios | Alta | Media | H4 |
| S5 | Se usa producción de Hacienda por accidente al no existir selección de ambiente | Alta | Media | H5/H6; ADR 0004 |
| S6 | Un secreto filtrado no se puede rotar/revocar porque no hay runbook ni dueño | Alta | Media | H6; `runbook.md` sin sección de secretos |
| S7 | Fuga por logs de UiPath/PAD/modelo, fuera del alcance de `.gitignore` y de la redacción actual | Media-Alta | Media | `docs/wires/seguridad.md:114` (S8) |
| S8 | `WIRES_CONSOLE_PORT` inválido rompe el arranque con stack trace | Baja | Media | `server.ts:90` |

## Propuestas

Prioridad P0 (antes de cualquier credencial real):

1. **Crear `.gitleaks.toml`** con las reglas default extendidas: clave CR de 50 dígitos, cédula con y sin guiones (incluida la 4.4 alfanumérica), correo, `Bearer`/`Basic`, JWT, `sk-*`, bloques PEM, DSN `postgres(ql)://`, nombres/contenido de Google OAuth, `Config.xlsx` y assets de UiPath. Sumar `paths` denegados (`evals/wires/cases`, `rpa/**/out`, `Data/`, `*.p12`, `*.pfx`, `token.json`, `credentials.json`) y allowlist para los XML sintéticos. Un solo archivo compartido por CI y hook.
2. **Extender `.gitignore`** con los archivos de H1 y agregar `!.env.example`.
3. **Módulo de configuración único** con Zod: parseo al arranque, subconjunto por proceso, error sin volcar valores, y `.env.example` con nombres y comentarios. Canonizar el nombre del DSN.
4. **Redacción en el borde de escritura:** una única `appendAuditEvent()` que reciba `unknown`, redacte recursivamente y recién entonces inserte. Reemplazar `clave`/`emisor` crudos por hash o máscara y redactar `justificacion`. Sumar a la tabla de pruebas los casos de H3.
5. **Hook de pre-commit** (`core.hooksPath` a `.githooks/` o `pre-commit`) que corra gitleaks sobre lo staged, más un canario en CI que verifique que la configuración detecta un token falso.

Prioridad P1 (al conectar cada integración):

6. **Almacén de secretos y rotación:** keychain del SO o assets de Orchestrator, nunca argumentos ni URLs; documento de rotación/revocación por proveedor (Gmail, Hacienda, UiPath, PAD) y `SECURITY.md`.
7. **Autenticación mínima** de consola y `/ingest` antes de aceptar tráfico de un robot, aunque sea loopback.
8. **Guard de ambiente Hacienda:** sandbox por defecto, opt-in explícito para producción, y que el ambiente se muestre en la consola.
9. **Actualizar `docs/wires/seguridad.md`** (líneas 86 y 123) al estado real de `redact` y sus pruebas.

Prioridad P2:

10. Firmar o hashear los archivos de entrada/resultado de PAD y atar el resultado a `runId`; política de retención para logs de PAD/UiPath.
11. Pin near `gitleaks-action` por SHA y evaluar SARIF a code scanning (requiere `security-events: write`, hoy el workflow es `contents: read`).

## Qué no verifiqué

- No corrí `gitleaks`, `trufflehog` ni `secretlint`: no están instalados y la tarea prohibía instalar. Tampoco corrí la suite de tests ni `pnpm`.
- No inspeccioné el historial, el índice ni el estado de git (la tarea pedía no tocar git), así que no puedo afirmar si algún secreto está en el historial ni si `pnpm-lock.yaml` está versionado.
- No verifiqué el comportamiento exacto de `gitleaks-action@v2` en PRs, ni si `contents: read` alcanza en todos los modos.
- No importé `redactAuditText` como función TS: repliqué sus expresiones con Node; podría haber diferencias por el código que la envuelva.
- No verifiqué el tenant de UiPath, la disponibilidad del conector de Gmail en Integration Service, ni una instalación real de PAD.
- No verifiqué el proceso real de credenciales del sandbox de Hacienda ni los formatos de certificado que entrega la pyme.
- No hice un escaneo completo de secretos: solo un barrido manual de patrones (PEM, `sk-`, `AIza`, `ghp_`, `AKIA`, DSN con contraseña, runs de 50 dígitos). No aparecieron secretos reales; las claves de 50 dígitos encontradas son de XML sintéticos en `evals/wires/synthetic/`.
