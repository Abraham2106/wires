# 09 · Render de datos del XML/agente en la consola: `innerHTML` vs `textContent`

**Fecha:** 14 dic 2026 · **Repo:** `wires` · **Alcance:** `apps/wires-console/public/index.html` (script inline), más `apps/wires-console/src/{api,server,http-utils}.ts` y `packages/wires-core/src/xml/safe-parse.ts` como origen del dato · **Modo:** solo lectura; la única escritura es este informe.

## Veredicto corto

**No hay XSS en la consola al corte.** Todo dato externo (nombre de emisor/receptor, estado, detalle de regla, cuenta contable, motivo, explicación del agente, hash, clave, moneda) se pinta como **nodo de texto** o como **valor de atributo inerte** (`textContent`, `createTextNode`, `setAttribute`), y en el frontend no existe ningún sink de HTML: ni `innerHTML`, ni `insertAdjacentHTML`, ni `outerHTML`, ni `document.write`, ni `eval`/`new Function`, ni `srcdoc`, ni `DOMParser`.

No me quedé en la lectura de código: lo verifiqué en un **Chrome real headless** (por CDP) sirviendo el `index.html` real contra una API en memoria con payloads hostiles en ocho campos, y agregué un **control de mutación** que demuestra que la sonda sí detecta un XSS cuando el sink es HTML. Todos los payloads quedaron como texto y no se creó ningún elemento ni manejador.

Lo que falta es deuda de hardening: sin CSP, `el()` es un sink latente si un call site futuro le pasa datos a `href`/`src`/`on*`, no hay test de frontend que fije el escaping, y el texto hostil ya persistido (actor, justificación, motivo, explicación) espera a la futura vista de auditoría.

## Contexto: de dónde viene el dato y por dónde pasa

```text
XML no confiable (Gmail / adjunto / manual)
  └─ parseIncomingInvoice (safe-parse.ts): rechaza XXE, exige 4.4 y clave de 50 dígitos
       └─ emisor.nombre / receptor.nombre / líneas / resumen
            └─ reglas R1..R8 y propuesta del agente (motivo, explicación, cuenta, hash)
                 └─ createConsoleApi → DocumentDto (api.ts:49-79)
                      └─ GET /api/documents (JSON) → index.html
                           └─ el(...) → textContent / createTextNode / setAttribute
```

- El nombre del emisor sale de `document.invoice?.emisor.nombre` (`api.ts:52`), que viene de `text(emisorNode["Nombre"])` (`safe-parse.ts:241-245`, función `text` en `78-85`).
- El DTO expone además `reglas[].detalle` (`api.ts:61-65`) y `propuesta.motivo`, `explicacionAgente`, `cuentaContable`, `contentHash` (`api.ts:66-78`).
- El frontend es un único `<script>` inline en `index.html:804-1997`; el servidor solo entrega el archivo estático (`server.ts:27-37`) y JSON (`http-utils.ts:16-27`). No hay plantilla del lado servidor que interpole datos en el HTML.

### Cómo lo probé (sin editar el repo)

1. Un servidor `http` de Node, en memoria, sirvió el **`index.html` real leído del disco** y respondió `GET /api/documents` con un DTO sembrado con payloads hostiles (mismo shape que `api.ts`).
2. Lancé **Chrome headless** con `--remote-debugging-port=0` y, por CDP (`Runtime.evaluate`), consulté el DOM ya renderizado (documento seleccionado automáticamente por la consola).
3. **Control de mutación:** la misma página, cambiando solo la línea del sink de `el()` de `createTextNode` a `insertAdjacentHTML`, debe producir XSS; si no, la sonda no vale.
4. Aparte, con `tsx`, llamé `parseIncomingInvoice` sobre el fixture base mutado **en memoria** para ver qué markup puede realmente traer un XML.

Payloads usados (uno por campo):

| Campo | Payload |
| --- | --- |
| `emisor`, `estado`, `reglas[].detalle`, `cuentaContable`, `explicacionAgente` | `<img src=x onerror="document.title='XSS-…'">` |
| `receptor`, `contentHash` (van a atributos `title`) | `" onmouseover="document.title='XSS-ATTR'"` |
| `propuesta.motivo` | `<svg onload="document.title='XSS-MOTIVO'"></svg>` |

## Hallazgos

### H-01 · El render es 100 % textContent/nodos, sin sinks de HTML (OK, evidencia dinámica)

El helper `el()` (`index.html:1023-1041`) hace:

- `text` → `node.textContent = value` (`1028`);
- hijos string → `document.createTextNode(String(child))` (`1038`);
- atributos → `setAttribute(key, String(value))` (`1034`), salvo `class`, `dataset`, `value`, booleanos y `on*` **solo si son funciones** (`1027-1032`).

Los puntos donde se pinta dato externo usan ese helper o `textContent` directo:

| Dato | Dónde | Cómo |
| --- | --- | --- |
| emisor | bandeja `1157`, título del detalle `1316` | hijo de texto + `title` |
| receptor / moneda / plazo | `1339-1343` | hijos de texto |
| clave | `1331` | hijo de texto |
| regla y detalle | `1376`, `1386-1387` | hijos de texto |
| cuenta / motivo | `1427-1428` | hijos de texto |
| explicación del agente | `1437` | hijo de texto |
| hash | `1445` | texto + `title` |
| actor / cuenta / motivo editables | `1532`, `1635`, `1646` | propiedad `value` |
| errores y banners | `1466`, `1472`, `1477`, `1484`, `1494`, `1045` | `textContent` |

Grep sobre todo el repo: cero `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval(`, `new Function`, `srcdoc`, `createContextualFragment` o `DOMParser` en código.

**Resultado medido en Chrome** (el `index.html` real, sin modificar):

```json
{
  "title": "wires · Consola de aprobación",
  "emisorChildTypes": [3],
  "emisorInnerHtml": "&lt;img src=x onerror=\"document.title='XSS-EMISOR'\"&gt;",
  "emisorTitleAttr": "<img src=x onerror=\"document.title='XSS-EMISOR'\">",
  "hashTitleAttr": "x\" onmouseover=\"document.title='XSS-HASH'",
  "hashHasOnmouseover": false,
  "imgCount": 0, "iframeCount": 0, "svgCount": 1, "scriptCount": 1, "eventAttrCount": 0
}
```

`childTypes: [3]` = un único nodo de texto. `innerHTML` serializado aparece escapado (`&lt;img…&gt;`). Los dos atributos `title` guardan el payload crudo (correcto: `setAttribute` no re-parsea), pero **no** se materializó ningún atributo `onmouseover`. `svgCount: 1` es el logo estático (`760-763`) y `scriptCount: 1` es el script propio de la página (`804`). Además, los ocho payloads aparecen literalmente en el `textContent` de los contenedores dinámicos y el título del documento no cambió.

### H-02 · El XML sí puede traer markup crudo: el escaping es load-bearing

`parseIncomingInvoice` sobre el fixture base con el nombre del emisor mutado en memoria:

```json
{"label":"cdata","nombre":"<img src=x onerror=alert(1)>"}
{"label":"entidad","nombre":"&lt;img src=x onerror=alert(1)&gt;"}
```

- **CDATA** entrega el markup literal en `emisor.nombre`. Por eso el `textContent` del H-01 no es un detalle cosmético: es el control que impide que ese nombre se convierta en nodo HTML.
- Una **entidad** `&lt;img…&gt;` queda sin decodificar porque el parser usa `processEntities: false` (`safe-parse.ts:163-171`); se muestra como texto de entidad.
- Markup sin CDATA (`Ferreteria <b>Los Patitos</b> S.A.`) se parsea como elementos hijos y el `text()` del nombre termina siendo `"FerreteriaS.A."`: el path realista para inyectar markup en un campo de texto es CDATA.

### H-03 · La sonda no es vacua: control de mutación (XSS sí detectado)

Cambiando **solo** `index.html:1038` por `node.insertAdjacentHTML("beforeend", String(child))` en la copia servida en memoria, con los mismos payloads:

```json
{"control":{"title":"XSS-RULE","imgCount":7,"eventAttrCount":8},
 "controlChecks":{"titleChangedByPayload":true,"injectedImgElements":true,"injectedEventAttrs":true}}
```

Es decir: la diferencia entre "todo seguro" y "XSS ejecutado" es exactamente el sink que hoy no existe. Si mañana alguien cambia ese helper (o usa `innerHTML` en la vista de auditoría), este mismo arnés lo detecta.

### H-04 · `el()` es un sink latente (medio, no explotable hoy)

`el()` acepta cualquier nombre de atributo: un `on*` en **string** cae en `setAttribute` y se vuelve manejador inline ejecutable, y un `href`/`src`/`srcdoc` con datos aceptaría `javascript:` o HTML crudo. Hoy ningún call site le pasa datos a esos atributos: los únicos con datos son `title` (`1157`, `1445`), `dataset.docId` (`1151`) y `value` (`1532`, `1635`, `1646`), todos inertes. `decisionUrl`/`editUrl` usan `encodeURIComponent` (`811-812`) y `fetch` solo apunta a rutas relativas fijas (`1819`, `1913`, `1960`); no hay `location`, `href`, `src` ni `window.open` dinámicos.

### H-05 · No hay test de frontend que fije el escaping (bajo)

`apps/wires-console/tests/api.test.ts` prueba solo `api.ts`. `vitest.config.ts` no configura entorno DOM y no hay jsdom/happy-dom/Playwright instalados. Mi sonda fue ad hoc (Chrome real + CDP, sin archivos); nada queda en CI. Una regresión como H-03 pasaría sin que nadie la note.

### H-06 · Falta defensa en profundidad: CSP y `nosniff` (medio, hardening)

El HTML se sirve solo con `content-type` (`server.ts:30`) y el JSON tampoco manda `X-Content-Type-Options` (`http-utils.ts:16-27`). Con un script inline (`index.html:804`) y estilos inline, una CSP estricta exige hashes o moverlos a archivos. Sin CSP, cualquier sink futuro ejecuta con toda la autoridad de la consola (aprobar/editar propuestas, leer todas las facturas). Tampoco hay `frame-ancestors` (clickjacking de la compuerta).

### H-07 · Texto hostil ya persistido esperando la vista de auditoría (bajo/futuro)

`decide()` guarda `actor` y `justificacion` crudos en auditoría (`api.ts:125-137`) y `GET /api/audit` ya los devuelve (`server.ts:44-50`). La UI actual no consume la auditoría, pero la vista "¿Por qué?" del spec es el lugar natural para un `innerHTML` "bonito" y sería el próximo sink. Igual aplica a `propuesta.motivo`/`explicacionAgente`, que hoy se pintan seguros pero se persisten sin neutralizar (correcto: son evidencia; se neutraliza al mostrar).

## Riesgos

1. **Un XSS en la consola no es un `alert`:** hereda la autoridad humana. Puede leer todas las facturas pendientes (clave, emisor, receptor, montos) y aprobar/editar una propuesta fraudulenta con `actor` y justificación arbitrarios, que la compuerta registraría como decisión humana.
2. **La deuda se paga al agregar la vista "¿Por qué?"** con texto hostil ya almacenado.
3. **Sin CSP, un descuido futuro es ejecución completa**, no un error bloqueado.
4. **`el()` sin allowlist** hace que el descuido sea una línea (`href: dato`, `onclick: dato`).
5. **Sin test, el escaping correcto no está congelado.**

## Propuestas

- **P0 · Test DOM permanente** (jsdom o Playwright) que monte `index.html` con un DTO sembrado con el set de payloads de este informe y afirme: `textContent` igual al payload, `querySelectorAll("img,iframe,script:not(:first-of-type),*[onerror],*[onload],*[onmouseover]").length === 0`, título intacto. Reutilizar el control de mutación como meta-test (debe fallar si se cambia el sink a `insertAdjacentHTML`).
- **P0 · Endurecer `el()`**: allowlist de atributos; lanzar `ERR_UNSAFE_ATTR` para `on*` en string, `srcdoc`, `innerHTML`; validar esquema en `href`/`src`/`formaction` (solo `http:`, `https:`, `mailto:`, relativos y `#`).
- **P0 · CSP + `nosniff` + `Referrer-Policy`** en todas las respuestas; `frame-ancestors 'none'`. Idealmente mover el script y el CSS a archivos servidos y usar `script-src 'self'; style-src 'self'`.
- **P1 · Regla de lint/CI** que falle si aparece `innerHTML|outerHTML|insertAdjacentHTML|document.write|eval|new Function|srcdoc` bajo `apps/wires-console`, más una regla de estilo: la auditoría se pinta nodo por nodo con `textContent`, nunca con markup.
- **P1 · Documentar XSS de consola en el modelo de amenaza** (`docs/wires/seguridad.md`) como superficie de ejecución con autoridad de aprobación.
- **P2 · Trusted Types** (`require-trusted-types-for 'script'`) para que un `innerHTML` futuro lance en vez de ejecutar.

## Qué no verifiqué

- **No usé el servidor real de la consola ni el runtime sembrado**: serví el `index.html` real en memoria contra una API falsa con el DTO exacto que arma `api.ts`. No ejercité el HTTP server, la compuerta, la auditoría ni la persistencia en ese camino.
- **No probé la vista "¿Por qué?"**: no existe en la UI.
- **No corrí `pnpm test` ni typecheck**, y no agregué el test permanente propuesto (la tarea era solo lectura).
- **No probé la CSP propuesta** ni `nosniff` en un navegador; son recomendaciones de hardening, no hechos medidos.
- **Un solo navegador**: Chrome headless. No probé Firefox/Safari ni navegadores viejos.
- **No hice un análisis exhaustivo de DOM clobbering**: revisé que `id`/`name`/clases actuales sean literales o derivados de valores fijos, no un fuzzer.
- **No probé entidades numéricas** ni otros casos del parser XML: solo CDATA, `&lt;` y markup plano.
- **No probé el 404 que refleja `pathname`** en un navegador (queda percent-encoded en `application/json`), ni superficies UiPath/Power Automate (no son HTML de la consola).
- **No toqué git** ni modifiqué ningún archivo del repo fuera de este informe.
