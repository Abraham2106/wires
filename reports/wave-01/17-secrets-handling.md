# 17 · Manejo de secretos

- **Fecha:** 2026-12-13
- **Modo:** revisión de solo lectura (no se editó código ni configuración; el único archivo escrito es este informe)
- **Repo:** `wires` (`C:\Users\solan\Documents\Personal\Hacks\wires`)
- **Spec de referencia:** `spec-bot-rpa.md` (Cuadra / wires)
- **Alcance:** tokens OAuth de Gmail, credenciales de Hacienda de la pyme, certificado `.p12` y PIN, tokens de UiPath, API keys de modelo, token de `/ingest` y cadena de conexión a Postgres. Dónde viven, qué nunca se loguea, redacción, rotación y revisión previa a un commit.

## Contexto

`wires` es un bot de facturas electrónicas costarricenses con compuerta de aprobación humana y auditoría encadenada. El repo es público y está en fase de diseño: **no tiene commits** (todo figura como `??` en `git status`), solo existen `@wires/core`, `@wires/approval-gate` y una migración inicial de Postgres. Varios componentes que van a manejar secretos (el servidor `/ingest`, el agente, el MCP, el puente de Power Automate, el outbox fiscal) todavía no existen; `package.json:21-25` apunta a `apps/wires-*` que aún no están en disco.

Este informe separa dos cosas que suelen mezclarse:

- **Secreto:** credencial que otorga acceso (token, API key, contraseña, `.p12` + PIN, DSN con contraseña). Su pérdida permite suplantar a la pyme, leer su correo o gastar su cuota de modelo.
- **Dato sensible:** PII o información fiscal (cédula, clave de 50 dígitos, montos, XML). No es un secreto, pero comparte las superficies de log y de redacción. Eso se trata en `08-test-data-privacy.md`; acá solo se toca donde se cruza con secretos.

Documentos revisados: `.gitignore`, `packages/core/src/redact.ts`, `packages/core/src/schemas/audit.ts`, `packages/wires-core/migrations/001_init.sql`, `packages/approval-gate/*`, `rpa/uipath/CuadraIngesta/README.md` y `project.json`, `rpa/power-automate/RegistrarCompra/README.md`, `docs/wires/seguridad.md`, los ADR 0001–0007, `evals/wires/README.md` y el spec. Se cruzaron referencias con los informes 08 (privacidad de datos), 18 (autorización MCP) y 25 (frontera sandbox/producción).

## Hallazgos

### H1 · Estado: hay reglas documentadas, casi nada de código

El repo tiene políticas escritas pero no implementación de secretos:

- `.gitignore:6-11` bloquea `.env`, `.env.*`, `*.p12`, `*.pem` y `*.key`.
- `docs/wires/adr/0007-datos-reales-gitignored.md:11` prohíbe commitear `.env`, certificados `.p12`/`.pem`/`.key` y tokens.
- `rpa/uipath/CuadraIngesta/README.md:105-109` manda las credenciales de Gmail y el token de `/ingest` a assets de Orchestrator o a la conexión OAuth de Integration Service, nunca a `project.json`, `Config.xlsx`, argumentos o logs.
- `rpa/power-automate/RegistrarCompra/README.md:30` prohíbe pasar credenciales, tokens o PII por argumento porque la URL queda en el historial de Windows.
- `docs/wires/seguridad.md:52` modela T8 (fuga de secretos en logs) y `:114` deja S8 abierto: "no hay almacén de secretos ni rotación".

No hay, en cambio, código que lea variables de entorno, ningún gestor de secretos, ninguna variable de entorno definida y ninguna prueba de redacción. Un `grep` de `process.env`, `dotenv` o `secret manager` en el código TypeScript no devuelve nada. `project.json` de UiPath no contiene secretos.

### H2 · Inventario: qué secreto es, quién lo usa y dónde debería vivir

| Secreto | Lo usa | Dónde debe vivir | Estado documentado en wires |
| --- | --- | --- | --- |
| **OAuth de Gmail** (client secret + access/refresh token) | Robot de ingesta (Integration Service o actividades GSuite) | Conexión OAuth de Integration Service o asset de tipo credential en Orchestrator; en desarrollo local, llavero del SO, nunca un archivo en el repo | `CuadraIngesta/README.md:107` lo dice para UiPath. No hay historia para desarrollo local ni para el nombre típico de Google (`credentials.json` / `token.json`). |
| **Credenciales de Hacienda de la pyme** (`.p12`, PIN, usuario/clave de TRIBU-CR, token IdP) | Firma del Mensaje Receptor y envío por el outbox fiscal (a crear) | Bóveda de la pyme o gestor de credenciales; el PIN nunca en texto plano ni en argumentos | ADR 0004:11: producción requiere decisión y credenciales de la pyme, sandbox por defecto. `docs/wires/seguridad.md:34` las lista como activo. No hay bóveda, transporte ni endpoint. |
| **Token de `/ingest`** | Robot UiPath → API HTTP de wires | Asset credential de Orchestrator en el robot; gestor de secretos o env del servidor | `CuadraIngesta/README.md:98,107` (la URL va "sin token"; el token sería un asset). El endpoint y su autenticación no existen. |
| **Tokens de UiPath** (PAT de Orchestrator, token de usuario de Integration Service para MCP) | Agente, robot y operador | Assets/credenciales de Orchestrator o el flujo OAuth interactivo; el proceso del agente recibe solo el suyo | No está documentado en wires. El spec (línea 27) aclara que Integration Service pide token de usuario OAuth, no PAT. Ver `18-mcp-authorization.md`. |
| **API key del modelo** | Adaptador del modelo en `wires-agent` (a crear) | Variable de entorno o gestor de secretos del proceso del agente, con permisos mínimos | No existe adaptador ni variable definida. La tabla de propuestas solo guarda `modelo_usado` (nombre), no la key (`001_init.sql:130`). |
| **DSN de Postgres** (usuario/contraseña) | Servicios TypeScript, MCP, worker del outbox | Env o llavero; rol de aplicación `NOSUPERUSER NOBYPASSRLS`, no el rol de migraciones | `redact.ts:7` intenta tapar `postgres://user:pass@`; no hay configuración ni rol definido. |

Además hay una credencial ambiental que no es un secreto del repo pero sí del entorno: la **sesión de Windows** donde corre Power Automate. Cualquiera con acceso a esa sesión puede lanzar la URL `ms-powerautomate:`; el README ya limita los argumentos a identificadores (`RegistrarCompra/README.md:30`), pero el control real es el diálogo de confirmación y el acceso físico a la máquina.

### H3 · `.gitignore` cubre los nombres clásicos, no los reales

Evidencia: `.gitignore:6-18`; probado con `git check-ignore --no-index` (el repo no tiene índice/commits, así que se usa `--no-index`).

| Ruta | ¿Ignorada? |
| --- | --- |
| `.env`, `.env.local` | Sí (`.env` y `.env.*`) |
| `.env.example` | **Sí** (por `.env.*`; no se puede versionar sin una negación) |
| `cert.p12`, `cert.pem`, `private.key` | Sí |
| `credentials.json`, `token.json`, `client_secret_123.json`, `oauth-token.json` | **No** |
| `cert.pfx`, `cert.crt`, `cert.cer`, `id_rsa` | **No** |
| `Config.xlsx` y `rpa/uipath/CuadraIngesta/Data/Config.xlsx` | **No** |
| `uipath.token`, `secrets.yaml`, `appsettings.json`, `model-key.json`, `.npmrc` | **No** |
| `run.log` | **No** |
| `evals/wires/cases/*.xml`, `evals/wires/out/*`, `rpa/power-automate/out/*` | Sí |

El caso más probable de fuga no es un `.p12`: es el par `credentials.json`/`token.json` que descarga cualquier script de Gmail, o un `Config.xlsx` generado por REFramework. `.gitignore` además se salta con `git add -f`, así que es una conveniencia, no un control de seguridad. Se solapa con `08-test-data-privacy.md` H1; acá se agregan los nombres específicos de secretos y el problema de `.env.example`.

### H4 · La redacción existe pero no cubre los formatos reales de fuga

Evidencia: `packages/core/src/redact.ts:5-13`. Es una cadena de tres regex sobre `string`; no recorre objetos. No tiene pruebas y **no la llama nadie** en el repo (solo se exporta en `packages/core/src/index.ts:4`).

Probé las mismas expresiones con Node (sin importar el TS). Resultado:

| Entrada | Salida actual | Problema |
| --- | --- | --- |
| `Authorization: Bearer eyJhbGciOi...` | `Authorization=[redacted] eyJhbGciOi...` | solo tapa la palabra `Bearer`; el JWT queda visible |
| `{"access_token": "ya29...", "refresh_token": "1//..."}` | sin cambios | la comilla entre la clave y `:` impide el match |
| `"Authorization": "Bearer ..."` | sin cambios | mismo caso con clave JSON entrecomillada |
| `postgresql://u:p@host/db` | sin cambios | la regla solo matchea `postgres://` |
| `jdbc:postgresql://u:p@host/db` | sin cambios | ídem |
| `Set-Cookie: sid=abc; HttpOnly` | sin cambios | no hay regla de cookies |
| `Cookie: session=abc; csrftoken=def` | solo `csrftoken` | redacción parcial |
| Bloque `-----BEGIN PRIVATE KEY----- ...` | sin cambios | no hay regla para PEM |
| `token=...`, `pin=...`, `password: ...`, `api_key=...`, `X-Api-Key: ...`, `GMAIL_OAUTH_CLIENT_SECRET=...` | redactados | funciona cuando el valor no tiene comillas ni espacios |
| `postgres://u:p@host/db` | `postgres://[redacted]@host/db` | funciona solo para ese esquema |

A esto se suma que `\b\d{9,12}\b` redacta cualquier número de 9 a 12 dígitos (falsos positivos operativos) y no redacta cédulas con guiones ni la cédula 4.4 alfanumérica (`3-101-A00001`), que es justamente el formato que el proyecto va a manejar.

### H5 · La redacción de la bitácora es una convención, no una garantía

Evidencia: `packages/core/src/schemas/audit.ts:31`; `packages/wires-core/migrations/001_init.sql:244-245`.

`payloadRedactado` es `z.record(z.string(), z.unknown())`: acepta cualquier JSON. El comentario de la migración dice "Payload ya pasado por redactAuditText", pero no hay un escritor único, ni un `CHECK`, ni un trigger, ni una prueba que falle si un evento contiene un token. Cualquier llamador futuro puede insertar un secreto en claro. Lo mismo vale para `actor_id`, `wires_approvals.actor` y `justificacion`, `wires_proposals.motivo`/`explicacion_agente`/`mensaje_receptor_xml`: son texto libre y nadie los redacta al escribir. Se solapa con `08-test-data-privacy.md` H4-H5, pero acá el riesgo incluye tokens pegados por accidente en una justificación o en una explicación del agente.

### H6 · Superficies de log: hay reglas parciales y ninguna para el lado TypeScript

- **Robot UiPath / Orchestrator:** `CuadraIngesta/README.md:109` prohíbe el correo completo y el token, y pide enmascarar identificadores. No nombra la clave de 50 dígitos, la cédula, el nombre del emisor ni los montos que viajan en el elemento de cola (`README.md:29-35`), ni las capturas de pantalla de Orchestrator. Se solapa con `08-test-data-privacy.md` H7.
- **Power Automate:** el README limita los argumentos a IDs (`RegistrarCompra/README.md:30`), pero los logs de corrida viven en `%LOCALAPPDATA%\...\Runs\[Run ID]` y el archivo de entrada en `out/` contiene la fila con cédula, clave y montos. No hay política de borrado.
- **Apps TypeScript (agente, MCP, consola, puente):** no existe código de logging ni una lista de "nunca loguear". El día que se escriba, un `console.error(error)` puede imprimir el DSN de Postgres, un header `Authorization` o el cuerpo de una respuesta de Hacienda.
- **Subprocesos MCP por stdio:** heredan el entorno del proceso padre. Si el agente tiene la API key del modelo y lanza un subproceso UiPath/MCP, el hijo la hereda sin necesitarla. `18-mcp-authorization.md` R9 ya señala que el subproceso hereda credenciales más amplias de lo necesario.
- **Modelo:** el prompt y la respuesta pueden contener datos de factura; nunca deben contener tokens. La lista de campos permitidos por herramienta (ADR 0003) es la que lo hace cumplir.
- **Historial de Windows:** la URL `ms-powerautomate:` queda visible; el README ya lo resuelve pasando solo IDs. Correcto.

### H7 · Rotación: no hay política, ni siquiera un lugar donde escribirla

Un `grep` de `rotac|rotar|revoc|expira|renovar` en wires no encuentra ninguna política. Lo único cercano es la fila "Token o credencial vencida" del README de UiPath (`:68`), que la trata como excepción de sistema a reintentar con intervención. `25-sandbox-vs-production-boundary.md` menciona el chequeo de vencimiento a 30 días de Quimera, pero eso es de otro repo y no está en wires. No hay:

- dueño de cada credencial,
- frecuencia de rotación ni disparadores (fuga, cambio de personal, vencimiento),
- procedimiento de revocación (revocar el refresh token de Gmail, rotar el PAT de UiPath, reemitir el `.p12`, cambiar el PIN, rotar la key del modelo y el token de `/ingest`),
- qué hacer si un secreto se commiteó.

### H8 · No hay controles automáticos antes del commit

No hay `.github/`, ni CI, ni hooks (se verificó `.git/hooks` sin archivos distintos de `.sample` y `core.hooksPath` sin configurar), ni `gitleaks`/`trufflehog`/`secretlint`, ni pre-commit. El script `test:security` apunta a `packages/wires-core/tests/security.test.ts`, que no existe (`package.json:20`; también `docs/wires/seguridad.md:123` S17). Hoy el único guardián es `.gitignore` más la disciplina de quien commitea.

### H9 · Lo positivo, para no perderlo

- No hay secretos en el repo hoy: una búsqueda de patrones `AKIA`, `ghp_`, `sk-`, `xox`, `ya29.`, `1//0`, `AIza`, `eyJhbGciOi` y `-----BEGIN` no encontró nada; tampoco correos.
- `project.json` de UiPath no contiene credenciales ni datos personales.
- La URL de Power Automate lleva solo identificadores.
- `.p12`, `.pem`, `.key`, `.env`, los casos reales y las salidas de Power Automate están ignorados.
- No hay historial de git que pueda contener una fuga previa; el primer commit es el momento de instalar los controles.

## Riesgos

| # | Riesgo | Impacto | Probabilidad | Evidencia |
| --- | --- | --- | --- | --- |
| S-01 | Se commitea `credentials.json` / `token.json` de Gmail | Muy alto: lectura del correo de la pyme | Media | No están en `.gitignore` (H3); es el nombre estándar que genera Google |
| S-02 | Un token o PIN entra en la bitácora o en un campo de texto libre | Alto: suplantación y contaminación permanente de la auditoría | Media-alta | Redacción incompleta y no aplicada (H4-H5) |
| S-03 | La API key del modelo se filtra por logs o por herencia de entorno a subprocesos | Alto: costo y acceso al proveedor | Media | No hay aislamiento por proceso (H6) |
| S-04 | El `.p12`/PIN de Hacienda se copia al repo, a `out/` o a un argumento de línea de comandos | Muy alto: aceptar/rechazar facturas en nombre de la pyme | Media | No hay bóveda ni reglas de PIN (H2, H7); ver 25 |
| S-05 | Un token de UiPath termina en `Config.xlsx`, en un elemento de cola o en un log | Alto: acceso a Orchestrator/MCP | Media | `Config.xlsx` no está ignorado; no hay regla de logs completa (H3, H6) |
| S-06 | Un secreto filtrado no se rota porque no hay dueño ni runbook | Alto: la fuga sigue viva aunque se borre el archivo | Alta | H7 |
| S-07 | Se confía en `.gitignore` y se usa `git add -A`/`git add -f` | Muy alto | Media | H3, H8 |
| S-08 | El modelo o los logs de RPA guardan el correo/XML completo | Medio-alto: PII y datos fiscales | Media-alta | H6; ver 08 |
| S-09 | Un DSN con contraseña aparece en un stack trace | Medio | Media | La redacción no cubre `postgresql://` ni JDBC (H4) |
| S-10 | La sesión compartida de Windows permite lanzar Power Automate | Medio | Media | 25 S13; el diálogo es el único control |

## Propuestas

### P0 · Antes del primer commit

1. **Escribir el inventario de secretos** en `docs/wires/secretos.md` (o ADR 0008): por cada secreto, dueño, dónde vive en desarrollo/CI/producción, quién lo lee, qué nunca se loguea y cómo se rota/revoca. Las tablas de H2 y la lista de H6 son el punto de partida.
2. **Ampliar `.gitignore`** con, como mínimo:
   ```text
   credentials.json
   token.json
   client_secret*.json
   oauth-token*.json
   *.token
   *.pfx
   *.crt
   *.cer
   *.der
   *.jks
   *.keystore
   id_rsa*
   secrets*.yaml
   appsettings*.json
   model-key*.json
   .npmrc
   *.log
   rpa/**/Data/Config.xlsx
   ```
   Mantener las entradas actuales. Agregar `!.env.example` (o llamar al ejemplo `env.example`) si se quiere versionar el contrato de variables.
3. **Crear `.env.example` con nombres y comentarios, nunca valores**: `DATABASE_URL`, `WIRES_INGEST_TOKEN`, `WIRES_MODEL_API_KEY`, `WIRES_HACIENDA_P12_PATH`, `WIRES_HACIENDA_PIN`, `WIRES_UIPATH_MCP_TOKEN`, `WIRES_GMAIL_OAUTH_CLIENT_ID`/`SECRET`/`REFRESH_TOKEN`. Un módulo de configuración que falle si falta lo obligatorio y que nunca vuelque el valor en el error.
4. **Reemplazar o endurecer `redactAuditText`**: redactor recursivo (objetos y arrays), por nombre de campo y por valor, que cubra al menos:
   - `Authorization`, `Proxy-Authorization`, `Cookie`, `Set-Cookie` (incluido `Bearer <token>` completo),
   - claves JSON entrecomilladas (`"access_token":`, `"refresh_token":`, `"api_key":`),
   - bloques PEM (`-----BEGIN ... PRIVATE KEY-----` … `-----END ...`),
   - DSN `postgres://`, `postgresql://`, `jdbc:postgresql://` y formato `host=... password=...`,
   - tokens de Gmail (`ya29.`, `1//0`), UiPath, JWT (`eyJ...`), GitHub (`ghp_`), OpenAI (`sk-`), AWS (`AKIA`).
   Agregar tests de tabla con casos positivos y negativos, y una prueba que falle si un evento de ejemplo contiene un token en claro.
5. **Aplicar la redacción en el borde de escritura**, no en cada llamador: una única función `appendAuditEvent()` (y un logger estructurado) que reciba `unknown`, redacte y recién entonces inserte. `payloadRedactado` no debería aceptar texto libre sin pasar por ahí.
6. **Instalar un escáner de secretos**: `gitleaks`/`trufflehog` como hook de pre-commit y job de CI, más un regex propio de Costa Rica (50 dígitos, cédula con y sin guiones, correo, `Bearer`, `postgres://`). Se solapa con la propuesta 7 de `08-test-data-privacy.md`; conviene una sola configuración compartida.
7. **Checklist antes de cada commit** (manual o script):
   ```sh
   git status --short
   git diff --cached --name-only          # allowlist de archivos
   git check-ignore --no-index -v .env credentials.json token.json Data/Config.xlsx cert.pfx
   git ls-files --cached | rg -i "(^|/)(\.env|credentials\.json|token\.json|client_secret|.*\.(p12|pfx|pem|key|jks|cer|crt|token))$"
   git diff --cached | rg -n "Bearer|ya29\.|1//0|-----BEGIN|postgres(ql)?://|password|api[_-]?key|X-UiPath-Token|ghp_|sk-"
   ```
   Y a ojo: ningún `git add -f`, ningún binario nuevo, ningún `out/`, ningún `Config.xlsx`, ningún `.env`, ningún XML real, ningún log.

### P1 · Antes de conectar Gmail, Hacienda, UiPath y el modelo

8. **Definir el almacén por ambiente:** desarrollo local en llavero del SO o `.env` gitignored; CI en secretos del CI; producción en gestor de secretos o assets credential de Orchestrator. Nunca en `Config.xlsx`, en un argumento de línea de comandos, en un elemento de cola o en la URL.
9. **Mínimo privilegio por proceso:** el agente recibe la API key del modelo y el token de UiPath que necesita; el robot recibe Gmail y el token de `/ingest`; el worker del outbox recibe Hacienda y la base. Al lanzar subprocesos MCP, pasar un entorno allowlist, no `process.env` completo.
10. **Diseñar la autenticación de `/ingest`:** bearer en header (nunca en la URL), comparación en tiempo constante, token por consumidor, rate limit y rotación. Hoy no existe el endpoint.
11. **Runbook de rotación y respuesta a incidentes:** quién rota qué, con qué frecuencia, y qué hacer ante una fuga (primero revocar/rotar, después limpiar historial; asumir que el dato ya es público). Incluir el vencimiento del certificado de Hacienda y el aviso anticipado.
12. **Política de logs por superficie:** qué se registra en Orchestrator, Power Automate, MCP, agente, consola y modelo. Regla corta: IDs, hashes y estados sí; tokens, headers, cuerpos de correo, XML completos, PIN y claves en claro no. Enmascarar siempre cédula, correo, nombre y clave. Borrar `out/` y los runs locales al terminar una prueba.
13. **Bóveda para Hacienda:** el firmante recibe una referencia, no el PIN; el PIN y el `.p12` no salen de la bóveda; se audita el serial y el vencimiento del certificado, nunca el PIN; sandbox y producción separados. Reusar el patrón `FiscalCredentialVaultPort` que propone `25-sandbox-vs-production-boundary.md` P4.
14. **UiPath:** conexión OAuth de Integration Service para Gmail; PAT o token de consumidor para el MCP de Orchestrator según lo que ofrezca el tenant; nada de secretos en el elemento de cola; `Data/Config.xlsx` ignorado.

### P2 · Endurecimiento posterior

15. **API key del modelo:** el adaptador la lee solo de su propio entorno, nunca se pasa al prompt, no se guarda en `wires_proposals` ni en la auditoría (`modelo_usado` es solo el identificador del modelo, `001_init.sql:130`), y se limpia de cualquier mensaje de error.
16. **Base de datos:** rol de aplicación de mínimo privilegio, `.pgpass` o llavero para el DSN, RLS cuando exista multi-tenant (`001_init.sql:295-308`), cifrado en reposo de artefactos.
17. **Actualizar `docs/wires/seguridad.md`** con los hallazgos de este informe (S8) y agregar un `SECURITY.md` con cómo reportar una fuga.
18. **Canario de fuga:** un archivo de prueba con un token falso que el escáner deba detectar; si el escáner no lo ve, el CI falla.

## Qué no verifiqué

- No corrí la suite (`pnpm test`/`pnpm typecheck`): no hay dependencias instaladas y la tarea era de solo lectura.
- No importé `redactAuditText` como función TS; repliqué sus expresiones con Node. Puede haber diferencias si otro código la envuelve.
- No probé `git check-ignore` contra un índice real: el repo no tiene commits y usé `--no-index`. El resultado con el índice vacío puede diferir en casos borde.
- No revisé historial de git: no hay commits.
- No verifiqué ningún tenant real: assets de Orchestrator, conexión de Integration Service, app OAuth de Gmail, token del MCP de UiPath, proveedor del modelo, sandbox de Hacienda ni entorno de Power Automate.
- No leí el SQL de `fiscal-outbox` de Quimera citado por el informe 25; la bóveda y el PIN son, en wires, una propuesta, no código.
- No corrí `gitleaks`/`trufflehog` (no están instalados ni los ejecuté); el escaneo de patrones fue manual.
- No verifiqué el contenido real de los logs de Orchestrator, Power Automate o del modelo, ni las capturas de pantalla.
- No verifiqué las opciones de Windows Credential Manager ni las ACL de las carpetas locales.
- No re-verifiqué en vivo la documentación de UiPath, Microsoft o Hacienda: lo que cito de ellas viene del spec o de los README del repo.
- No edité código ni configuración; escribí únicamente este informe.
