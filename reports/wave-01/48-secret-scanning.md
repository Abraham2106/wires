# 48 · Escaneo de secretos

- **Fecha:** 2026-12-13
- **Modo:** revisión de solo lectura (no se editó código ni configuración; el único archivo escrito es este informe)
- **Repo:** `wires` (`C:\Users\solan\Documents\Personal\Hacks\wires`)
- **Spec de referencia:** `spec-bot-rpa.md` (Cuadra / wires)
- **Alcance:** `.gitignore`, el job `secret-scan` del CI, qué patrones deben cubrirse (`.env`, `.p12`, `token.json`, `credentials.json`, `Config.xlsx` de UiPath, claves de modelo), `gitleaks` vs `trufflehog`, hook local de pre-commit y qué hacer si un secreto ya está en el historial.

## Contexto

`wires` es un bot de facturas electrónicas costarricenses con compuerta de aprobación humana y auditoría encadenada, y el repo es público (`origin https://github.com/Abraham2106/wires.git`). Hoy **no tiene ningún commit**: `git log` responde "your current branch 'main' does not have any commits yet", `git status --short` muestra todo como `??` y la única rama es la remota implícita. No hay historial que contenga una fuga previa, y esa es justamente la ventana para instalar los controles antes del primer push.

Este informe cubre la **detección**: cómo impedir que un secreto entre, cómo escanear lo que ya está, cómo elegir herramienta y qué hacer si aparece uno. El manejo de secretos en sí (dónde viven, redacción, rotación) está en `17-secrets-handling.md`, y los datos personales/fiscales en `08-test-data-privacy.md`; acá solo se referencian.

Un detalle de estado: `17-secrets-handling.md` H8 decía que no había CI ni hooks. El CI ya existe (`.github/workflows/ci.yml`, con un job de gitleaks), pero **nunca se ejecutó** porque no hay commits; lo demás de H8 sigue vigente (no hay pre-commit ni hook local). Este informe actualiza ese punto.

## Hallazgos

### H1 · `.gitignore` cubre los nombres clásicos, no los nombres reales

Evidencia: `.gitignore:1-18`, probado con `git check-ignore --no-index -v -n` (no hay índice, así que se usa `--no-index`).

| Ruta | ¿Ignorada hoy? |
| --- | --- |
| `.env` | Sí (`.gitignore:7`) |
| `.env.example` | **Sí** (lo atrapa `.env.*`; no se podría versionar el contrato sin una negación) |
| `cert.p12`, `cert.pem`, `private.key` | Sí |
| `credentials.json`, `token.json`, `client_secret_123.json`, `oauth-token.json` | **No** |
| `cert.pfx`, `cert.crt`, `cert.cer`, `id_rsa` | **No** |
| `Config.xlsx`, `rpa/uipath/CuadraIngesta/Data/Config.xlsx` | **No** |
| `uipath.token`, `secrets.yaml`, `model-key.json`, `.npmrc`, `run.log` | **No** |
| `evals/wires/cases/factura.xml` | Sí (`.gitignore:14`) |

Dos consecuencias:

1. El caso más probable de fuga no es un `.p12` sino el par `credentials.json`/`token.json` que genera cualquier script de Gmail, o el `Config.xlsx` que crea REFramework al abrir el proyecto en Studio.
2. `.gitignore` es una conveniencia, no un control de seguridad: `git add -f` la salta. Y para los portadores **binarios** (`Config.xlsx` es un ZIP, `.p12` es DER, `.nupkg` es un ZIP) el escaneo de texto no sirve de nada: la única defensa práctica es una lista de rutas prohibidas.

### H2 · El job de CI existe y está bien orientado, pero tiene huecos

Evidencia: `.github/workflows/ci.yml:84-102`. El job `secret-scan` corre en paralelo (no instala dependencias), con `fetch-depth: 0` para tener historial completo, `GITLEAKS_ENABLE_COMMENTS: "false"` para no pedir escritura sobre PRs, y permisos globales de solo lectura (`ci.yml:18-20`).

Lo que está bien: escanea historial completo en push a `main`, corre también en PRs, no comenta (no necesita permisos peligrosos) y el comentario del YAML ya aclara la licencia (gratis para cuentas personales; `GITLEAKS_LICENSE` si el repo pasa a una organización).

Huecos:

- **No hay `.gitleaks.toml`.** Se usan solo las reglas por defecto. No hay reglas propias para Google OAuth, UiPath, DSN de Postgres ni para los nombres de archivo típicos de este proyecto.
- **Nunca se ejecutó.** No hay commits, así que el primer run ocurre después del primer push: el CI puede detectar la fuga, pero no impedir que el secreto ya esté en el historial. El único control que bloquea antes es push protection de GitHub (o un hook local).
- **No hay barrido por ruta.** Un `Config.xlsx`, un `.nupkg` o un `.p12` renombrado pasan aunque su contenido tenga credenciales, porque gitleaks no los inspecciona por dentro.
- **No hay canario.** Nada demuestra que el escáner esté vivo: un allowlist demasiado amplio o un cambio de configuración pueden dejarlo en verde para siempre.
- **No hay política de triaje ni baseline.** Las reglas genéricas por entropía dan falsos positivos (fixtures sintéticos, hashes del lockfile). Sin una política, el primer impulso será apagar el job o allowlistear de más.
- **El pin es flotante.** `gitleaks/gitleaks-action@v2` (y `actions/checkout@v4`) se resuelven por tag móvil; para un control de seguridad conviene fijar el commit SHA.
- **El alcance en PRs no está verificado.** Según la versión del action, en un PR puede escanear solo los commits del rango (no todo el historial); el escaneo completo quedaría solo en el push a `main`. No lo probé.
- **Posible falta de permiso `pull-requests: read`.** Al fijar `permissions: contents: read` a nivel de workflow, el resto queda en `none`. Si el action necesita leer metadata del PR para armar el rango, el job fallaría en PRs. No lo verifiqué.
- **No hay escaneo programado** ni segunda opinión con verificación de credenciales.

### H3 · No hay pre-commit local

Evidencia: `.git/hooks` solo contiene archivos `*.sample`; `core.hooksPath` no está configurado; no existe `.husky/`, `lefthook*`, `.pre-commit-config.yaml` ni `.gitleaks.toml`. `pre-commit` (Python) está instalado en esta máquina; `gitleaks` y `trufflehog` no. Hoy el único guardián antes del commit es `.gitignore` más la disciplina de quien commitea.

Un hook local es conveniencia, no frontera de seguridad: se salta con `git commit --no-verify`. El CI es la autoridad; push protection es el muro previo al historial.

### H4 · Qué patrones cubrir

La tabla separa **secreto** (otorga acceso) de **dato sensible** (PII/fiscal, sin poder de acceso), porque mezclarlos en un mismo job hace que todo sea ruido.

| Categoría | Archivos típicos | Patrones de contenido | Cómo cubrirlo |
| --- | --- | --- | --- |
| **Entorno** | `.env`, `.env.*`, `.envrc`, `env.local` | `*_TOKEN=`, `*_SECRET=`, `*_KEY=`, `PASSWORD=`, `PIN=`, `DATABASE_URL=` | Ruta (con `!.env.example`) + regla genérica con allowlist para el ejemplo |
| **Certificados y claves** | `*.p12`, `*.pfx`, `*.pem`, `*.key`, `*.jks`, `*.keystore`, `*.cer`, `*.crt`, `*.der`, `id_rsa*`, `*.gpg` | `-----BEGIN ... PRIVATE KEY-----` | Ruta (los binarios no se escanean) + regla PEM por defecto |
| **Gmail / Google OAuth** | `credentials.json`, `token.json`, `client_secret*.json`, `*apps.googleusercontent.com.json`, `oauth-token*.json` | `GOCSPX-`, `ya29.`, `1//0`, `"refresh_token"`, `"client_secret"`, `AIza[0-9A-Za-z_-]{35}` | Ruta + reglas propias (no asumir que las default los conocen) |
| **Hacienda / pyme** | `.p12` + PIN, `.env`, `Config.xlsx` | PIN corto (no detectable por regex), `Bearer` del IdP, usuario/clave de TRIBU | Ruta + bóveda: el PIN nunca se guarda en un archivo que pueda commitearse |
| **UiPath** | `Data/Config.xlsx`, `*.nupkg`, `uipath.token`, exports de assets | `X-UiPath-Token`, JWT `eyJ...`, PAT en texto | Ruta + regla de header; revisar el `.nupkg` antes de commitear porque puede empaquetar `Config.xlsx` |
| **Modelo** | `.env`, `model-key*.json`, scripts de prueba | `sk-`, `sk-ant-`, `sk-or-v1-`, `gsk_`, `xai-`, `hf_`, `AIza`, `OPENAI_API_KEY=`, `ANTHROPIC_API_KEY=` | Ruta + reglas por prefijo |
| **Postgres / base** | `.env`, `.pgpass`, `*.dump`, `*.sql.gz`, `pgdata/` | `postgres(ql)://usuario:clave@`, `PGPASSWORD=`, `password=` | Ruta + regla de DSN |
| **Genéricos** | cualquier archivo | `Authorization: Bearer`, JWT, `Cookie`/`Set-Cookie`, `password=`, `api_key=`, `secret=`, `token=` | Reglas default + propias; allowlist para fixtures |
| **Datos reales (privacidad, no secreto)** | `evals/wires/cases/`, `labels.csv`, `out/` | clave de 50 dígitos, cédula, correo, nombre del emisor | ADR 0007 e informe 08; allowlist para `synthetic/`. No mezclar con el job de secretos |

Notas:

- Las claves de modelo y los client secrets se reconocen por prefijo; el resto depende del contexto.
- Un PIN de 4-8 dígitos no lo detecta ningún escáner: se resuelve con bóveda y con no escribirlo nunca en un archivo versionable.
- La clave de Hacienda de 50 dígitos es dato legítimo de una factura: como regla de secreto daría falsos positivos constantes. Va como regla de privacidad separada, con allowlist para `evals/wires/synthetic/**`.
- Los `.robin`/`.txt` exportados de Power Automate y los logs de corrida también son portadores: si el flujo hardcodea credenciales, no las va a ver un escáner de texto de forma confiable.

### H5 · `gitleaks` vs `trufflehog`

| Criterio | `gitleaks` | `trufflehog` |
| --- | --- | --- |
| Detección | Regex + entropía + keywords, reglas declarativas | Cientos de detectores específicos por proveedor |
| Verificación | **No** verifica: reporta candidatos | **Sí**: valida la credencial contra la API del proveedor (por defecto; se apaga con `--no-verification`) |
| Falsos positivos | Más; se manejan con allowlist/baseline | Menos en proveedores soportados; los "unknown" siguen siendo ruido |
| Velocidad / red | Rápido y offline | Más pesado; la verificación necesita red, puede chocar con rate limits y deja rastro en el audit del proveedor |
| Configuración | TOML: reglas propias, allowlists por ruta/regex, baseline | YAML de detectores, `--exclude-detectors`, `--results=verified`; menos cómodo para regex propios |
| Pre-commit | Tiene modo de archivos staged | Posible pero pesado para un hook |
| Historial | Sí | Sí |
| CI | Action oficial; licencia para organizaciones | Action oficial |
| Punto fuerte | Gate rápido y configurable | Segunda opinión: dice si el hallazgo está vivo |

Recomendación: **gitleaks como gate obligatorio** (ya está en CI; sumarle `.gitleaks.toml` y pre-commit) y **trufflehog como verificación bajo demanda o programada** (semanal, o antes de hacer público algo), con `--results=verified` para no inundar. No pondría trufflehog verificado en pre-commit: hace red en cada commit y es lento. Ninguna de las dos herramientas lee dentro de `.xlsx`/`.p12`/`.nupkg` de forma confiable, así que el deny-list de rutas no es opcional.

Alternativas menores: `detect-secrets` (baseline orientado a adopción incremental, pero un baseline mal usado esconde secretos nuevos), `secretlint` (Node, encaja con pnpm) y el propio secret scanning + push protection de GitHub (del lado del proveedor).

### H6 · No hay historial hoy, y ese es el momento más barato

Evidencia: `git log` sin commits, `git rev-parse --is-shallow-repository` → `false`, `origin` configurado. Si un secreto entra en el primer commit y se empuja, limpiarlo es caro: reescribir historial, forzar push de todas las ramas y tags, cerrar PRs, revisar forks y pedir a GitHub que purgue objetos. Prevenirlo ahora cuesta un `.gitignore` y un hook; limpiarlo después cuesta rotar credenciales y coordinar a todos.

## Riesgos

| # | Riesgo | Impacto | Probabilidad | Evidencia |
| --- | --- | --- | --- | --- |
| SC-01 | Se commitea `credentials.json`/`token.json` de Gmail | Muy alto: lectura del correo de la pyme | Media | No están en `.gitignore` (H1); gitleaks puede no reconocerlos (H2/H4) |
| SC-02 | `Config.xlsx` de UiPath con credenciales entra al repo | Alto: acceso a Orchestrator/Gmail | Media | No está ignorado; es binario y el escáner no ve adentro (H1/H4) |
| SC-03 | `.p12`/`.pfx`/`id_rsa` se commitea (aunque se llame distinto) | Muy alto: firma y suplantación fiscal | Baja-media | Solo `.p12/.pem/.key` están cubiertos (H1) |
| SC-04 | API key del modelo en un script, fixture o `model-key.json` | Alto: costo y acceso al proveedor | Media | `model-key.json` no está ignorado (H1) |
| SC-05 | El job de gitleaks da falsos positivos y se desactiva o se allowlistea de más | Alto: se pierde el control en silencio | Media | Sin baseline ni política de triaje (H2) |
| SC-06 | Un secreto entra en el primer commit y se empuja antes de que el CI exista en `main` | Muy alto: historial permanente | Media | No hay push protection ni hook (H2/H3/H6) |
| SC-07 | Un secreto viejo del historial no se ve en el escaneo de PR (solo en push a `main`) | Medio | Baja-media | Alcance del action por verificar (H2) |
| SC-08 | `git add -f` o `git add -A` salta `.gitignore` | Muy alto | Media | `.gitignore` no es un control (H1) |
| SC-09 | Se detecta el secreto pero no se rota | Alto: la fuga sigue viva | Alta | No hay runbook de respuesta (Propuestas) |
| SC-10 | Tras reescribir el historial quedan copias en forks, refs de PR o caché de GitHub | Medio | Media | El runbook lo debe cubrir |
| SC-11 | Tag flotante del action comprometido o movido | Alto | Baja | `ci.yml:95` usa `@v2` |

## Propuestas

### P0 · Antes del primer commit y del primer push

1. **Ampliar `.gitignore`** (mantener lo actual y agregar lo real; `!.env.example` después de `.env.*`):
   ```text
   .env
   .env.*
   !.env.example
   *.env
   .envrc
   credentials.json
   token.json
   client_secret*.json
   oauth-token*.json
   *.token
   secrets*.yaml
   model-key*.json
   .npmrc

   *.p12
   *.pfx
   *.pem
   *.key
   *.jks
   *.keystore
   *.cer
   *.crt
   *.der
   id_rsa*
   *.gpg

   **/Config.xlsx
   **/*.nupkg
   rpa/**/out/
   *.log
   *.dump
   *.sql.gz
   pgdata/
   ```
   `Config.xlsx` se puede mantener como `**/Config.xlsx` con una excepción puntual si alguna vez se versiona una plantilla sin valores (`!**/Config.example.xlsx`).
2. **Crear `.gitleaks.toml`** con las reglas default extendidas y las propias del proyecto. Esbozo:
   ```toml
   [extend]
   useDefault = true

   [[rules]]
   id = "google-oauth-client-secret"
   description = "Google OAuth client secret"
   regex = '''GOCSPX-[0-9A-Za-z_-]{20,}'''
   keywords = ["GOCSPX-"]

   [[rules]]
   id = "google-oauth-access-token"
   regex = '''ya29\.[0-9A-Za-z_-]{20,}'''
   keywords = ["ya29."]

   [[rules]]
   id = "google-oauth-refresh-token"
   regex = '''1//0[0-9A-Za-z_-]{20,}'''
   keywords = ["1//0"]

   [[rules]]
   id = "postgres-dsn-password"
   regex = '''postgres(ql)?://[^:\s/]+:[^@\s/]+@'''
   keywords = ["postgres://", "postgresql://"]

   [[rules]]
   id = "uipath-token-header"
   regex = '''(?i)x-uipath-token\s*[:=]\s*\S+'''
   keywords = ["x-uipath-token"]

   [allowlist]
   paths = [
     '''\.env\.example$''',
     '''evals/wires/synthetic/''',
     '''pnpm-lock\.yaml$''',
   ]
   ```
   Ajustar tras probar contra los fixtures; cada allowlist necesita justificación escrita.
3. **Agregar un chequeo de rutas prohibidas** (en CI y en el hook local), porque los binarios no se escanean. Ejemplo de regex sobre `git ls-files`:
   ```text
   (^|/)(\.env(\..*)?|credentials\.json|token\.json|client_secret.*\.json|oauth-token.*\.json|Config\.xlsx|.*\.(p12|pfx|pem|key|jks|keystore|cer|crt|der|token|nupkg|log))$
   ```
   Con excepción de `.env.example` y de fixtures explícitos. Sumar: falla si `git ls-files evals/wires/cases` no está vacío.
4. **Activar en GitHub** secret scanning y **push protection** para el repo (gratis en repos públicos). Es el único control que bloquea antes de que el secreto entre al historial. Revisar que la lista de actores que pueden saltar push protection sea mínima. Es un cambio de configuración del servidor, no del repo: no lo hice.
5. **Canario en CI.** Generar un token falso en tiempo de ejecución y pasarlo por `gitleaks stdin` con la configuración del repo; el job falla si el escáner no lo detecta. Así una configuración rota no queda en verde.
6. **Hook local de pre-commit.** La opción más portable (Windows, sin dependencias nuevas) es un `.githooks/pre-commit` en Node:
   - bloquea rutas del deny-list (siempre, sin depender de binarios externos),
   - si `gitleaks` está en el PATH, corre el modo de staged (`gitleaks git --pre-commit --staged` en versiones nuevas; `gitleaks protect --staged` en las viejas),
   - si no está, avisa y deja pasar solo el chequeo de rutas (el CI sigue siendo la autoridad); no fallar en silencio.
   Instalación con un script versionado: `git config core.hooksPath .githooks`. Alternativas cuando se permitan dependencias: `pre-commit` (ya instalado en esta máquina) o `husky` + `lint-staged`; ambas requieren un `gitleaks` instalado aparte o un hook `language: system`.
7. **Fijar el action por SHA** en vez de `@v2` y, si se quiere historial completo en PRs también, pasar `GITLEAKS_LOG_OPTS` explícito o agregar un paso `gitleaks git` propio. Verificar si el job necesita `pull-requests: read`.
8. **Escaneo de pre-vuelo antes del primer push:** `gitleaks dir . --redact` y `trufflehog filesystem . --results=verified,unknown`. Cero hallazgos reales antes de `git push`.
9. **Runbook corto de respuesta** (siguiente subsección) y la regla "no se usa `git add -f`, no se allowlistea un secreto real, si el escáner falla se arregla la causa".

### P1 · Antes de conectar Gmail, Hacienda, UiPath y el modelo

10. **TruffleHog verificado** en un job programado (semanal) o manual antes de publicar/demostrar: `trufflehog git file://. --results=verified`. No en pre-commit.
11. **Subir el reporte SARIF** de gitleaks a code scanning (requiere `security-events: write` en ese job; hoy el workflow es solo `contents: read`, así que es un trade-off explícito).
12. **Baseline con vencimiento**: si hay falsos positivos legítimos, un baseline o allowlist acotado, con dueño y fecha de revisión. Nunca un `paths` global tipo `.*`.
13. **`.env.example` con nombres y comentarios, sin valores**, y una prueba de que no contiene nada que parezca un valor real.
14. **Actualizar `docs/wires/seguridad.md`** (S8, S17) y `17-secrets-handling.md` H8 con el estado nuevo del CI. Corregir el script `test:security` (apunta a un archivo que no existe) y poner ahí el canario si corresponde.
15. **Documentar la instalación de gitleaks** para cada SO (winget/scoop/choco en Windows) o un script que baje una versión fija a `.tools/` (gitignored). Sin eso, el hook local no existe en la práctica.

### P2 · Endurecimiento posterior

16. Escaneo de contenedores/artefactos y de los logs que viven fuera del repo (`out/`, `%LOCALAPPDATA%` de Power Automate, Orchestrator) antes de borrarlos.
17. Rotación periódica de todas las credenciales y revisión de accesos (ver informe 17).
18. Regla de proveedor: cada credencial tiene dueño, lugar de revocación y contacto.
19. Educar al equipo en la regla corta: un secreto que tocó el disco de git se considera público.

### Runbook · Si ya hay un secreto en el historial

Hoy no hay historial, así que no aplica; queda escrito para el primer incidente futuro.

1. **Rotar/revocar primero, limpiar después.** El secreto ya es público desde el push (los bots barren commits nuevos en segundos). Por tipo: refresh token de Gmail → revocar en la cuenta de Google; `.p12`/PIN → reemitir certificado y cambiar el PIN en Hacienda/TRIBU-CR; PAT de UiPath → revocar en Orchestrator; API key del modelo → revocar en el proveedor; contraseña de Postgres → `ALTER ROLE`; token de `/ingest` → rotar el asset.
2. **Medir la exposición:** público o privado, cuánto tiempo estuvo, qué logs del proveedor muestran uso (correos leídos, envíos a Hacienda, consumo del modelo), y quién más tuvo acceso al archivo.
3. **Limpiar el historial** con `git filter-repo --replace-text` (o `--path <archivo> --invert-paths`), alternativa BFG. Un commit posterior que borra el archivo **no** lo saca del historial: gitleaks con `fetch-depth: 0` lo va a seguir viendo.
4. **Forzar push de todas las ramas y tags**, cerrar/borrar PRs afectados, avisar que hay que reclonar y revisar forks. Pedir a GitHub que purgue los objetos inalcanzables si el repo es público.
5. **Si fue solo local y nunca se empujó:** reescribir antes del primer push; aun así rotar si el valor pasó por logs o por una máquina compartida.
6. **Registrar el incidente** (qué, cuándo, qué se rotó, quién) y ajustar `.gitignore`, reglas o allowlist solo si era un falso positivo.
7. **Verificar el cierre:** `gitleaks git` limpio, trufflehog verificado sin hallazgos y confirmación de revocación del proveedor.

## Qué no verifiqué

- No corrí `gitleaks` ni `trufflehog`: no están instalados en esta máquina y no instalé nada.
- No corrí el CI: no hay commits ni push, así que el job `secret-scan` nunca se ejecutó.
- No verifiqué el comportamiento exacto de `gitleaks-action@v2` en PRs (rango de commits escaneado) ni si con `contents: read` alcanza o hace falta `pull-requests: read`.
- No verifiqué las reglas default de gitleaks contra los formatos de Google OAuth, UiPath o DSN de Postgres; la comparación de herramientas es de conocimiento y no re-leí la documentación en vivo ni fijé versiones.
- No verifiqué si trufflehog inspecciona `.xlsx`, `.p12` o `.nupkg`; asumí que no lo hace de forma confiable.
- No toqué la configuración del repo en GitHub (secret scanning, push protection, actores que pueden saltarla): no tengo acceso al servidor; solo lo propongo.
- No probé `git check-ignore` contra un índice real: no hay commits y usé `--no-index`.
- No instalé ni probé hooks de pre-commit en Windows.
- No verifiqué tenants ni credenciales reales (Gmail, UiPath, Hacienda, proveedor del modelo) ni sus formatos.
- No revisé historial (no existe) ni pasé `pnpm-lock.yaml` por gitleaks para medir falsos positivos.
- No edité código ni configuración; escribí únicamente este informe.
