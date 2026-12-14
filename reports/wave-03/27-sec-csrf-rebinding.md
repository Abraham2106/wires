# 27 · CSRF y DNS rebinding después del fix de Host/Origin

- **Repo:** `wires` (`C:\Users\solan\Documents\Personal\Hacks\wires`), commit `b36bf9b`.
- **Tarea:** solo lectura; este informe es el único archivo escrito en el repo. No se instaló nada ni se tocó git.
- **Foco:** ¿el fix de `Host`/`Origin` en `apps/wires-console/src/http-utils.ts` alcanza contra DNS rebinding y CSRF? ¿Qué falta (token CSRF, SameSite, preflight, `Content-Type` obligatorio)? ¿Qué prueba concreta lo demuestra?
- **Método:** lectura estática de la consola (`server.ts`, `api.ts`, `http-utils.ts`, `tests/api.test.ts`, `public/index.html`) y del resto de las apps para confirmar superficies HTTP, más sondas ejecutadas con `tsx` y `curl.exe` contra el servidor real en los puertos 8791/8792 (procesos efímeros, ya detenidos; nada quedó escrito en el repo). Las salidas se citan como «sonda».

## Contexto

La única superficie HTTP del repo es `apps/wires-console` (`server.ts` hace `server.listen(port, "127.0.0.1")`; un grep de `.listen(` en todos los `.ts` no encuentra otro listener). Rutas:

| Método y ruta | Efecto |
| --- | --- |
| `GET /`, `/index.html` | Sirve la UI estática |
| `GET /api/documents` | Lee documentos (clave, emisor, receptor, reglas, propuesta) |
| `GET /api/audit` | Lee la bitácora y su cadena |
| `POST /api/proposals/:id/decision` | Aprueba o rechaza una propuesta |
| `POST /api/proposals/:id/edit` | Edita la propuesta e invalida la aprobación anterior |

No hay cookies, sesión, login ni cabecera `Set-Cookie` en ninguna parte: la consola no autentica, es una herramienta local. El modelo de amenaza que justifica el fix es el **navegador como confused deputy**: una página web maliciosa abierta por el usuario que intenta hablar con `127.0.0.1`.

El estado actual del gate (`apps/wires-console/src/http-utils.ts`):

- `assertLoopback` (líneas 49-62): exige que `req.socket.remoteAddress` sea `127.0.0.1`, `::1` o `::ffff:127.0.0.1`.
- `assertLoopbackRequest` (líneas 64-89): además, `Host` (sin puerto) debe estar en `{127.0.0.1, localhost, ::1, [::1]}` y, **si viene**, `Origin` debe ser exactamente `http://{127.0.0.1|localhost|[::1]}:{port}`.
- `server.ts:23` llama `assertLoopbackRequest(req, port)` como primera línea del handler, antes del ruteo (también antes del 404), así que no hay ruta que lo evite.

Esto es la respuesta al hallazgo H1 de `reports/wave-02/03-review-apps.md`, que pedía justamente validar `Host`/`Origin` y exigir `Content-Type`.

## Hallazgos

### H1 · DNS rebinding: el fix sí alcanza (con reservas)

**Estado: mitigado.** La clave es que en un rebinding el navegador conecta a `127.0.0.1` pero sigue mandando `Host: dominio-del-atacante` (el `Host` sale de la URL, no de la IP resuelta). La allowlist lo corta.

**Evidencia (sonda A):** `curl -H "Host: evil.example:8792" http://127.0.0.1:8792/api/documents` →

```text
HTTP/1.1 403 Forbidden
{"error":"ERR_HOST_NOT_LOOPBACK","message":"Host no permitido"}
```

Reservas: (a) no hay prueba automatizada de esto (H5); (b) solo se valida el hostname, no el puerto (H6); (c) el día que se agregue otro listener o se sirva la API desde otro proceso, la defensa no viaja sola. Para lectura de datos fiscales el rebinding es el único vector realista (la SOP bloquea el resto), y está cubierto.

### H2 · CSRF: `Origin` se valida solo si viene, y eso deja un POST mutante abierto

**Estado: gap residual.** `Origin` ausente no se rechaza:

```ts
const origin = req.headers.origin;
if (origin !== undefined) { /* comparar */ }
```

Los navegadores modernos mandan `Origin` en todo `POST` (Fetch spec lo agrega a métodos distintos de GET/HEAD), así que el hueco se explota con navegadores viejos o entornos que lo quitan (extensiones de privacidad, clientes no-browser, `file://` da `Origin: null` que sí se rechaza). Lo importante es que no hay una segunda barrera: `readJsonBody` parsea JSON con **cualquier** `Content-Type` (líneas 29-46) y un form `text/plain` es una «simple request» sin preflight.

**Evidencia (sonda C):** con un cuerpo JSON válido enviado como `text/plain` y sin `Origin`:

```text
POST /api/proposals/48b7c4fc-.../decision   Content-Type: text/plain
HTTP/1.1 200 OK
{"ok":true,"approvalId":"72d984aa-..."}
```

La mutación se aplicó de verdad (la propuesta quedó decidida). El cuerpo se puede producir desde un `<form enctype="text/plain">` con `name='{"decision":"rejected","actor":"csrf","justificacion":"drive-by","pad":"'` y `value='"}'`: el encoding del form es `name=value\r\n`, que resulta JSON válido.

**Evidencia (sonda B):** el mismo POST con `Origin: http://evil.example` sí se rechaza: `403 ERR_ORIGIN_NOT_LOOPBACK`.

**Por qué el riesgo práctico es acotado hoy:** el atacante necesita el `proposalId` (UUID), y no puede leer `/api/documents` cross-origin (no hay cabeceras CORS) ni por rebinding (H1 lo corta). Es una defensa basada en un identificador no adivinable, no en el control de acceso; no debería ser la única.

### H3 · No se exige `Content-Type` ni se mira `Sec-Fetch-*`

`POST /decision` y `/edit` aceptan `text/plain`, `application/x-www-form-urlencoded`, `multipart/form-data` o nada: `readJsonBody` solo intenta `JSON.parse`. Son precisamente los content-types «safelisted» que no disparan preflight. Tampoco se usa `Sec-Fetch-Site` (disponible en todos los navegadores actuales, se manda aun cuando `Origin` no), que distinguiría `cross-site` de `same-origin`/`none` sin depender de `Origin`.

### H4 · No hay cabeceras CORS (bien) y el preflight falla (bien)

Un grep de `Access-Control` no encuentra nada en el repo. La sonda D (`OPTIONS` con `Origin: http://evil.example` y `Access-Control-Request-Method: POST`) devuelve `403` (por el chequeo de Origin), no un `204` con `Access-Control-Allow-*`. Es decir: aunque un atacante mandara un content-type no simple, el navegador nunca completaría el preflight. La postura es correcta; solo se anota que no es una respuesta CORS explícita.

### H5 · El fix no tiene pruebas

`apps/wires-console/tests/api.test.ts` prueba `createConsoleApi` directamente, nunca `startServer` ni `http-utils.ts` (un grep de `Host|Origin|host|origin|403` en los tests no da nada). Un cambio futuro en la allowlist puede romper la defensa en silencio. La wave-02 ya había propuesto `server.test.ts`; sigue faltando.

### H6 · El puerto del allowlist de `Origin` es el pedido, no el ligado (menor)

`assertLoopbackRequest(req, port)` recibe el `port` del argumento de `startServer`, no `server.address().port`. Con `startServer(0)` (puerto efímero, lo que hace cualquier test) el allowlist sería `:0` y rechazaría el `Origin` real del navegador (`http://127.0.0.1:<real>`): falla cerrado, no es bypass, pero hace que el gate no se pueda probar bien con puerto efímero. Además `Host` no compara el puerto (`host?.replace(/:\d+$/, "")`), así que `Host: 127.0.0.1:9999` pasa.

### H7 · SameSite no aplica hoy; si se agrega sesión, no alcanzaría sola

No hay cookies, así que no hay nada que marcar `SameSite`. Si más adelante se agrega autenticación por cookie, `SameSite=Strict` + `HttpOnly` ayuda contra CSRF clásico, pero no protege contra DNS rebinding ni contra ataques desde subdominios del mismo sitio; se necesita además token y el chequeo de `Host`.

### H8 · Loopback no es autorización

Cualquier proceso local puede llamar la API y aprobar propuestas; el gate solo defiende del navegador. Es coherente con una herramienta local sin login, pero conviene que el threat model lo diga: la compuerta de aprobación confía en que la consola corre en la máquina del usuario.

## Riesgos

| Riesgo | Probabilidad | Impacto | Estado |
| --- | --- | --- | --- |
| Rebinding lee datos fiscales o muta la API | Baja tras el fix | Alto | Mitigado por `Host`; sin regresión automatizada |
| CSRF sin `Origin` + `proposalId` conocido | Baja (requiere navegador/entorno sin `Origin` y el UUID) | Alto (aprobar/rechazar/editar una decisión fiscal) | Abierto; lo cierra `Content-Type`/`Sec-Fetch-Site`/token |
| Regresión futura del gate (nueva ruta, otro listener, refactor) | Media | Alto | Sin pruebas (H5) |
| Extensión o cliente que quita `Origin` | Baja | Medio | Igual que CSRF |

## Propuestas (de menor a mayor esfuerzo)

1. **Exigir `Content-Type: application/json` en los POST** (si no, `415 ERR_CONTENT_TYPE`). Fuerza preflight para cualquier intento cross-origin; como no hay CORS, el navegador no manda el POST real.
2. **Rechazar la ausencia de `Origin` en métodos mutantes** (o exigir `Referer` loopback como respaldo). Es un cambio de una línea en `assertLoopbackRequest`: en vez de `if (origin !== undefined)`, hacer `if (origin === undefined || !allowed.has(origin))` para POST.
3. **Chequear `Sec-Fetch-Site`** en mutaciones: aceptar `same-origin` y `none`; rechazar `cross-site` y `same-site`. Cubre el caso sin `Origin` y es barato.
4. **Header antic-CSRF**: token por arranque embebido en `index.html` + header `X-Wires-Token` en los fetch, o al menos un header custom fijo (`X-Wires-Console: 1`) que obligue a preflight. La UI ya manda `Content-Type: application/json` (`public/index.html:1821`, `1915`), así que 1 y 2 no la rompen.
5. **`Host` exacto**: comparar contra `127.0.0.1:<puerto real>` / `localhost:<puerto real>` usando `server.address().port`.
6. **Test de regresión server-level** (ver abajo) que fije los cuatro casos.
7. **SameSite/token recién cuando exista sesión**; documentar que no cubre rebinding.

## Prueba concreta que lo demuestra

Reproducción manual ya ejecutada (sonda), con el servidor en `8792`:

```powershell
# gap: POST mutante sin Origin y con content-type simple
'{"decision":"rejected","actor":"csrf","justificacion":"drive-by","pad":""}' | Set-Content -NoNewline body.json
curl.exe -i -X POST -H "Content-Type: text/plain" --data-binary "@body.json" `
  http://127.0.0.1:8792/api/proposals/<id>/decision
# hoy: 200 OK {"ok":true,...}   esperado tras el fix: 415 ERR_CONTENT_TYPE
```

Test propuesto para `apps/wires-console/tests/http-security.test.ts` (vitest, sobre el servidor real):

```ts
import type http from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startServer } from "../src/server.js";

let server: http.Server;
let base: string;
let proposalId: string;

beforeAll(async () => {
  server = await startServer(0); // requiere el fix de H6 para que Origin case con el puerto real
  const { port } = server.address() as { port: number };
  base = `http://127.0.0.1:${port}`;
  const docs = (await (await fetch(`${base}/api/documents`)).json()) as {
    documents: { propuesta: { id: string } }[];
  };
  proposalId = docs.documents[0]!.propuesta.id;
});
afterAll(() => server.close());

const decision = (headers: Record<string, string>, body = '{"decision":"rejected","actor":"x","justificacion":"abc"}') =>
  fetch(`${base}/api/proposals/${proposalId}/decision`, { method: "POST", headers, body });

describe("gate HTTP", () => {
  it("bloquea Host de rebinding", async () => {
    const res = await fetch(`${base}/api/documents`, { headers: { Host: "evil.example" } });
    expect(res.status).toBe(403); // hoy pasa
  });

  it("bloquea Origin cross-site", async () => {
    const res = await decision({ Origin: "http://evil.example", "Content-Type": "application/json" });
    expect(res.status).toBe(403); // hoy pasa
  });

  it("exige application/json", async () => {
    const res = await decision({ "Content-Type": "text/plain" });
    expect(res.status).toBe(415); // hoy da 200 (gap)
  });

  it("bloquea cross-site sin Origin", async () => {
    const res = await decision({ "Content-Type": "application/json", "Sec-Fetch-Site": "cross-site" });
    expect(res.status).toBe(403); // hoy da 200 (gap)
  });

  it("acepta Origin loopback con JSON (control positivo)", async () => {
    const res = await decision({ Origin: base, "Content-Type": "application/json" });
    expect(res.status).toBe(200); // hoy pasa
  });
});
```

Nota: `fetch` de Node/undici no permite mandar `Host` como header normal; para el primer caso hay que usar `node:http` con `headers: { Host: ... }` o `curl` desde un helper. El resto funciona con `fetch`.

## Qué no verifiqué

- No hice un PoC en navegador real (HTML + form servido desde otro origen ni rebinding con DNS real); la evidencia es `curl` contra el servidor, no un navegador.
- No probé qué navegadores/extensiones omiten `Origin` hoy; el análisis de H2 se apoya en la especificación y en el comportamiento histórico, no en una matriz medida.
- No corrí la suite completa (`pnpm verify`) ni typecheck; solo las sondas puntuales descritas.
- No revisé en esta tarea el resto de `wires-mcp`/`wires-pad-bridge` más allá de confirmar que no abren listeners HTTP; sus riesgos están en los informes de wave-01/wave-02.
- No evalué hardening adicional del HTML (`CSP`, `X-Content-Type-Options`), que es otro tema (H14 de wave-02).
