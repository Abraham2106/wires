# 10 · Preferencias de la consola: tema, movimiento, densidad y última factura

- **Repo:** `C:\Users\solan\Documents\Personal\Hacks\wires`
- **Fecha:** 14 dic 2026
- **Tipo de tarea:** revisión de solo lectura; el único archivo escrito es este informe.
- **Veredicto corto:** hoy no hay ninguna preferencia persistida. Movimiento reducido ya se respeta por señal del sistema y no necesita interruptor. Tema oscuro no es un toggle: es una migración de tokens (hay 31 líneas con colores fijos fuera de `:root`, más `rgba()`), y además el anillo de foco actual no sirve sobre fondo oscuro. Densidad aporta poco frente al zoom del navegador. Lo único que vale la pena ya es **recordar la última factura**, con dos guardas: la urgencia manda y hay que recordar por `clave`, no por el `id` efímero del documento.

## 1. Contexto

La consola es la única UI del repo: `apps/wires-console/public/index.html`, 1999 líneas, CSS y JS inline, un solo IIFE (`index.html:805-1996`). El servidor la sirve en loopback (`apps/wires-console/src/server.ts:13-14,27-37`) y no hay bundler, framework de frontend ni hoja de estilos separada.

Esto condiciona todo el tema de preferencias:

- **No hay identidad de usuario.** `actor` es texto libre y la consola no tiene login, MFA ni roles (brecha S1 documentada en `docs/wires/seguridad.md:107`). Una preferencia "del usuario" solo puede vivir en el navegador, no en el servidor.
- **El runtime es en memoria y se siembra en cada arranque** (`apps/wires-console/src/seed.ts:21-30`). Los documentos reciben `randomUUID()` al ingerirse (`packages/wires-core/src/ingest.ts:162`), así que un mismo comprobante cambia de `id` cuando el servidor reinicia.
- **La consola ya expone la `clave` del comprobante** en el DTO (`apps/wires-console/src/api.ts:49-60`), que es el identificador estable de la factura.
- **La bandeja se ordena por urgencia** (días hábiles restantes, luego plazo, luego emisor: `index.html:989-997`) y, si no hay selección, se abre la primera (`index.html:1971-1977`).

Método: lectura estática de `index.html`, del servidor/API/semilla de la consola, del store en memoria, de las pruebas y de la configuración de vitest; cálculo de contraste con un script de Node sobre los tokens. **No abrí un navegador ni ejecuté la consola.**

## 2. Qué existe hoy

| Preferencia | ¿Existe? | Evidencia | Qué falta |
| --- | --- | --- | --- |
| Tema oscuro | **No** | `color-scheme: light` (`index.html:12`); paleta clara en `:root` (11-42); sin `prefers-color-scheme`; 31 líneas con hex fuera de `:root` (conteo propio) más `rgba()`; inputs y botones en `#ffffff` (540, 601, 609, 612) | Tokens con pares claro/oscuro, `color-scheme` por tema, foco visible, contraste medido |
| Movimiento reducido | **Sí, por señal del sistema** | Media query global (`index.html:739-746`); el scroll consulta `matchMedia("(prefers-reduced-motion: reduce)")` (1255-1258) | Nada esencial. Un interruptor propio sería redundante |
| Densidad | **No** | Espaciados fijos en `.doc-item` (219-234) y `.panel-section` (412-416); sin atributo ni variable de densidad | Solo si se mide necesidad; el zoom del navegador ya cubre el caso general |
| Recordar última factura | **No** | `state.selectedId` en memoria (`index.html:836`); al cargar se elige la primera (1971-1977); grep de `localStorage/sessionStorage/cookie/indexedDB` en `index.html`: **0 coincidencias** | Persistencia con TTL, resolución por `clave`, guarda de urgencia |
| Recordar actor | **No entre recargas** | `state.lastActor` (840) se llena desde el input (1532, 1536-1539) y tras decidir (1814); no se guarda | Decidir si conviene persistirlo (ver PREF-08) |

No hay estado en URL, cookies ni preferencias del lado del servidor: el servidor solo tiene `/`, `/api/documents`, `/api/audit`, decisión y edición (`server.ts:27-66`).

## 3. Hallazgos con evidencia

### PREF-01 · No hay capa de persistencia: recargar pierde selección y actor

La consola guarda todo en un objeto en memoria (`index.html:834-843`). `state.lastActor` se actualiza al escribir y al decidir (1536-1539, 1814), y `state.selectedId` se reasigna al cargar (1971-1977). No hay ninguna llamada a almacenamiento del navegador en todo el HTML (grep sin coincidencias).

Consecuencia: una recarga de página pierde la factura abierta y el nombre del actor. Una aprobación de varias facturas obliga a reescribir el actor cada vez. Nota: el botón "Actualizar bandeja" **sí** conserva la selección mientras la página vive (`loadDocuments` mantiene `selectedId` si sigue existiendo, 1971-1972); lo que se pierde es la recarga completa, una pestaña nueva o un reinicio del servidor.

### PREF-02 · Tema oscuro: no es un interruptor, es una migración de tokens

`color-scheme: light` fija la apariencia nativa (`index.html:12`). La paleta clara está en `:root` (11-42), pero hay **31 líneas con colores hex fuera de `:root`** (conteo con script sobre el archivo), por ejemplo:

- superficies y formularios: `#ffffff` (540, 601, 609, 612, 627);
- chips y plazos: `#eef0ed`, `#3c4640`, `#dde1dc` (284, 299-300);
- urgencia y crítico: `#fffaf0`, `#c47a00`, `#fff6f5` (236-237, 243);
- reglas en rojo: `#fffafa` (450);
- banners y estados: `#0a4f2b`, `#7f1616`, `#173a5e`, `#6d2a2a` (641-643, 668, 676, 694-695);
- skeleton: `#eceae3`, `#f7f5f0` (719).

Además hay `rgba()` fuera de tokens (header 106-107, hover 660, spinner 711) y `--focus-on-dark` (36-37) solo cubre el header, que ya es oscuro (96-98).

Los pares del tema claro actual, calculados (no renderizados), están sanos:

| Par | Contraste |
| --- | --- |
| `--muted` sobre `--bg` | 5.66 |
| `--muted` sobre `--surface` | 6.46 |
| `--ink` sobre `--surface` | 15.92 |
| blanco sobre `--brand` | 8.15 |
| `--brand` sobre `--brand-tint` | 7.05 |

Eso muestra que la paleta clara es razonable y que una inversión ciega no conserva esas relaciones. Peor: `--focus` (`#0b57d0`) da **2.57:1** contra una superficie oscura de ejemplo (`#1a211c`), por debajo del 3:1 que WCAG pide para componentes y foco; el anillo actual da 5.60 sobre el fondo claro. Un tema oscuro sin cambiar el token de foco queda con foco casi invisible.

Si se agrega solo `@media (prefers-color-scheme: dark)` cambiando `--bg` y `--surface`, quedan inputs blancos, chips claros y texto oscuro sobre fondo oscuro. Es peor que no tener tema oscuro.

### PREF-03 · Movimiento reducido: ya existe y está bien resuelto por el sistema

La media query global (`index.html:739-746`) reduce animaciones y transiciones a `.01ms`, deja una iteración y desactiva el scroll suave. El JS consulta la misma señal para elegir `auto` en vez de `smooth` (1255-1258). El spinner y el skeleton (708-727) quedan efectivamente estáticos por esa regla.

No falta nada esencial. Un interruptor en la app duplicaría la preferencia del sistema y podría contradecirla: alguien activa "sin movimiento" en la consola y después cambia el sistema a "movimiento normal" (o al revés) y ya no sabe cuál manda. La preferencia del SO es la fuente correcta.

### PREF-04 · "Última factura" por `id` no sobrevive al reinicio del servidor

`documentId = randomUUID()` (`packages/wires-core/src/ingest.ts:162`) y el runtime se vuelve a sembrar en cada arranque (`apps/wires-console/src/seed.ts:21-30`), sobre un store en memoria (`packages/wires-core/src/store/memory.ts:7-44`). El `id` se mantiene mientras el proceso vive; tras reiniciar, la misma factura tiene otro `id`.

Consecuencia: guardar solo el UUID sirve para recargar la página con el servidor vivo, pero no entre sesiones. La `clave` sí es estable y ya llega al cliente (`apps/wires-console/src/api.ts:49-60`). La preferencia debería guardar `id` **y** `clave`, y resolver primero por `id`, después por `clave`.

### PREF-05 · Restaurar la última factura puede tapar una urgente

La bandeja se ordena por días hábiles restantes (989-997) y sin selección se abre la primera (1973-1974). El plazo de 8 días hábiles es el problema de negocio central (`docs/wires/proceso.md:52`): si la última abierta era una factura sin urgencia y entró una a 1 día hábil, restaurar la anterior esconde justo la que importa.

La regla debe ser explícita: **la urgencia gana**. Si hay facturas urgentes (2 días hábiles o menos) y la recordada no lo es, se abre la urgente y se ofrece "abrir la última" en un aviso descartable. Restaurar en silencio no es aceptable.

### PREF-06 · Densidad: poca ganancia frente a más superficie que mantener

Los espaciados son fijos (`.doc-item` 219-234, `.panel-section` 412-416) y el layout ya colapsa a una columna a 900 px (135-137). No hay señal del sistema para densidad, y el zoom del navegador ya ajusta el tamaño general.

Un toggle que solo cambia padding agrega estado, pruebas y un control más para un beneficio marginal. Y una "densidad compacta" que oculte reglas, hash o explicación sería peligrosa: es exactamente la información que se revisa antes de aprobar. Si se hace, que cambie solo espaciado, nunca contenido, y mantenga la base de 16 px.

### PREF-07 · Sin pruebas de frontend, la lógica de preferencias quedaría sin red

`apps/wires-console/tests/api.test.ts` prueba solo la API (19-80). Vitest corre en Node sin entorno DOM (`vitest.config.ts:3-11`) y no hay dependencias de UI (raíz `package.json:27-32`; `apps/wires-console/package.json:11-15`).

Cualquier lógica inline en el IIFE (805-1996) no se puede probar sin jsdom. Las opciones son: una función pura pequeña con `Storage` inyectado y sus pruebas, o aceptar una checklist manual. Para ~40 líneas de preferencias no críticas, la checklist manual es razonable; un error de preferencias debe degradar al default, no romper la consola.

### PREF-08 · Privacidad y atribución: qué se guarda importa

El actor es texto libre que queda en la aprobación y en la auditoría (`apps/wires-console/src/api.ts:105-138`); la justificación también se guarda en el evento de auditoría (131-136). `localStorage` es legible por cualquiera con el perfil del navegador y está atado al origen (esquema + host + puerto): `http://127.0.0.1:8790` (`server.ts:13-14`). Si cambia el puerto, las preferencias guardadas no aparecen.

Reglas mínimas: **nunca** persistir la justificación ni borradores de edición; persistir el actor solo en `sessionStorage` o con una confirmación visible (auto-completarlo entre personas distintas puede atribuir una decisión a quien no la tomó); documentar cómo olvidar los datos.

### PREF-09 · No hay UI de preferencias (y no hace falta una página)

El header solo tiene "Actualizar bandeja" (`index.html:770-773`). No hay router ni vistas; el servidor solo sirve `/` e `/index.html` (`server.ts:27-37`). Si se agrega un control, debe ser un `dialog` nativo montado sobre la misma página, con nombre accesible, y el mínimo es **cero controles** (todo automático por el sistema o por defecto).

## 4. Riesgos

| Riesgo | Impacto | Probabilidad | Mitigación propuesta |
| --- | --- | --- | --- |
| Tema oscuro a medias (solo `--bg`/`--surface`) | Alto: texto o inputs ilegibles; foco invisible | Alta si se implementa como un toggle rápido | Tokenizar todo primero; `color-scheme` por tema; medir cada par; no publicar sin revisar chips, banners y foco |
| Restaurar la última factura esconde una urgente | Alto: plazo vencido, pérdida de crédito de IVA y gasto deducible | Media | "La urgencia gana" + aviso con "abrir la última" |
| Persistir el actor y atribuir mal una decisión | Alto: aprobación con nombre equivocado | Media en máquina compartida | `sessionStorage` o confirmación visible; nunca persistir justificación |
| Guardar datos fiscales o personales de más | Medio: exposición local | Media si se guarda el detalle completo | Guardar solo `clave`, `id`, `seenAt`, tema y densidad; botón "olvidar" |
| `localStorage` lanza (modo privado, cuota, política) | Medio: la consola no carga si no se atrapa | Media | `try/catch` en lectura y escritura; degradar a memoria; nunca lanzar al inicio |
| Preferencia perdida al cambiar el puerto | Bajo: confusión ("se olvidó") | Baja | Documentar; mantener 8790 como default |
| Interruptor de movimiento que contradice al SO | Medio: movimiento inesperado para quien lo pidió | Media | No agregar interruptor; usar la señal del sistema |
| Toggle de densidad que oculta información crítica | Alto: se aprueba sin ver reglas/hash | Baja si se diseña mal | Densidad solo de espaciado; nunca contenido |
| Sobrecarga de controles y estados sin pruebas | Medio: deuda y regresiones | Alta al sumar 4 toggles | Máximo 2-3 controles en un diálogo; defaults automáticos |
| Varias pestañas sobrescriben la preferencia | Bajo | Media | "Última escritura gana"; no sincronizar en v1 |

## 5. Propuestas

### 5.1 Alcance: primero sin UI nueva

| Preferencia | Veredicto | Por qué |
| --- | --- | --- |
| Tema oscuro | **Automático por `prefers-color-scheme`, sin toggle en v1**; el toggle recién después de tokenizar | Comodidad, no tarea; el costo real está en los tokens |
| Movimiento reducido | **Dejar como está** | Ya cubierto por el sistema; duplicarlo sobra |
| Densidad | **No implementar por ahora** | El zoom del navegador cubre; poca ganancia frente a más UI |
| Recordar última factura | **Sí**, con urgencia-primero, TTL y match por `clave` | Ahorra re-navegación en recargas; costo bajo |
| Recordar actor | **Sí, en `sessionStorage`** (o con confirmación visible) | Útil, pero es un campo de auditoría |

Fase 1 no agrega ningún control: tema según el sistema, última factura y actor guardados con guardas. Fase 2, solo si alguien lo pide, un diálogo de preferencias con tema (Automático/Claro/Oscuro) y "olvidar datos guardados".

### 5.2 Almacenamiento

Una sola clave versionada, por ejemplo `wires.console.prefs.v1`:

```json
{
  "theme": "auto",
  "density": "comfortable",
  "actor": "ana",
  "lastDocument": { "clave": "506010...", "id": "5f0c...", "seenAt": 1765730000000 }
}
```

Reglas:

- `try/catch` en cada acceso; si falla, usar defaults en memoria y seguir.
- Validar forma y longitud de cada campo; un campo inválido se descarta sin perder los demás.
- TTL de 24 h para `lastDocument` (o `sessionStorage` si se prefiere que no cruce sesiones).
- `clearPreferences()` expuesto para el botón "olvidar".
- Nunca guardar justificación, XML, montos ni borradores de edición.

### 5.3 Tema

1. **Tokenizar primero.** Llevar a `:root` los colores hoy fijos: header, chips neutros, plazo, fondos de urgencia y crítico, regla en rojo, notas del agente, banners de éxito/error/info, estados de error, inputs, botones, skeleton y foco.
2. **Definir pares claro/oscuro** en `:root` y `:root[data-theme="dark"]`, con `color-scheme` correspondiente (`light` / `dark`). El header puede seguir siendo oscuro en ambos temas.
3. **Borrador de paleta oscura para discutir, no final** (contraste calculado contra `#1a211c`): `--ink: #e8ede8` (13.86), `--muted: #a8b3aa` (7.58), `--brand: #4caf82` (6.07), `--warn: #ffc266` (10.30), `--bad: #ff8f8f` (7.49). El fondo de página podría ser más oscuro que la superficie; cada chip y banner necesita su propio par medido.
4. **Foco:** redefinir `--focus` en oscuro; `#0b57d0` da 2.57:1 contra `#1a211c` y no alcanza.
5. **Sin flash:** aplicar `data-theme` en un script mínimo en `<head>`, antes de pintar, no al final del IIFE.
6. **Automático:** resolver `auto` con `matchMedia("(prefers-color-scheme: dark)")` y escuchar cambios mientras esté en `auto`.
7. **No** usar `filter: invert()` ni un toggle antes de que existan los tokens.

### 5.4 Movimiento

No cambiar nada. Si se agrega un diálogo de preferencias, la regla global (739-746) ya lo cubre; probar con la emulación de movimiento reducido de DevTools. No agregar interruptor.

### 5.5 Densidad

No en v1. Si más adelante se mide una necesidad real:

- `data-density="compact"` en `<html>`, persistido en la misma clave.
- Solo reduce padding y gaps de la bandeja y de las secciones; mantiene la base de 16 px.
- Nunca oculta reglas, hash, explicación ni la sección de decisión.
- Un solo control etiquetado, y prueba a 200 % de zoom.
- Alternativa sin preferencia: compactar automáticamente en ventanas bajas (`max-height`), sin sumar UI.

### 5.6 Recordar la última factura

Comportamiento propuesto:

1. Al seleccionar una factura, guardar `{clave, id, seenAt}`.
2. Al cargar, si hubo error o la bandeja está vacía, no restaurar.
3. Descartar si `seenAt` tiene más de 24 h (o usar `sessionStorage`).
4. Resolver por `id`; si no existe, por `clave`; si tampoco, comportamiento actual (primera ordenada).
5. **Guarda de urgencia:** si hay documentos urgentes y el recordado no lo es, abrir el más urgente y mostrar un aviso con un enlace "Abrir la última que revisé". No sobrescribir la preferencia hasta que la persona abra esa factura.
6. Si se restaura, anunciarlo en la región viva (`announce`, ya existe) y hacer scroll del ítem de la bandeja a la vista (`block: "nearest"`), con movimiento `auto` si el sistema pide movimiento reducido. Hoy `updateSelection` (1232-1239) no asegura que el ítem elegido sea visible en la bandeja.

Esbozo de la parte pura:

```js
function resolveLastDocument(documents, saved, now = Date.now()) {
  if (!saved || now - saved.seenAt > 24 * 60 * 60 * 1000) return null;
  return documents.find((d) => d.id === saved.id)
      ?? documents.find((d) => d.clave && d.clave === saved.clave)
      ?? null;
}
```

### 5.7 UI, solo si se justifica

Un `dialog` nativo con como máximo tres cosas:

- **Tema:** Automático / Claro / Oscuro.
- **Recordar la última factura que abrí:** checkbox.
- **Olvidar datos guardados:** botón con confirmación.

Sin densidad ni movimiento (el movimiento es del sistema). Botón "Preferencias" con texto visible o ícono con `aria-label`; al cerrar, el foco vuelve al botón. No crear una ruta ni una página nueva.

### 5.8 Pruebas y criterios de aceptación

Manuales (sin instalar nada):

- [ ] Recargar con la última factura abierta la restaura (si no hay urgentes).
- [ ] Si entra una urgente, se abre la urgente y se ofrece la última, no al revés.
- [ ] Si la factura recordada ya no existe, cae a la primera sin error.
- [ ] Si `localStorage` está bloqueado, la consola carga igual.
- [ ] El actor se conserva solo donde se decidió y se puede corregir antes de aprobar.
- [ ] Tema automático sigue al SO; al cambiarlo en caliente, la consola acompaña si está en `auto`.
- [ ] En oscuro, foco, chips, banners y texto alcanzan contraste AA (medido, no estimado).
- [ ] Con movimiento reducido no hay animación que oculte contenido.
- [ ] A 200 % de zoom y 320 px no se pierde contenido.
- [ ] La justificación no aparece en `localStorage`.

Automáticas (si se decide invertir): extraer `resolveLastDocument`, validación del JSON, TTL y resolución de tema como funciones puras con un `Storage` falso en vitest. No hace falta jsdom ni dependencias nuevas. La opción de menor costo hoy es la checklist manual, porque el peor fallo de una preferencia es volver al default, no una aprobación incorrecta.

## 6. Qué no verifiqué

- **No abrí un navegador ni ejecuté la consola:** no probé el tema oscuro, el modo claro/oscuro del SO, el zoom, el reflow ni la emulación de movimiento reducido.
- **No medí contraste renderizado:** los ratios de este informe se calcularon sobre valores hex con un script, no sobre píxeles en pantalla; la paleta oscura es un borrador.
- **No probé `localStorage` en modo privado, con cuota llena ni con almacenamiento bloqueado:** el comportamiento del `try/catch` es una propuesta, no una medición.
- **No corrí pruebas ni instalé nada:** la tarea era de solo lectura.
- **No evalué máquinas compartidas ni autenticación:** la brecha de identidad del aprobador (S1) sigue abierta y este informe no la resuelve.
- **No revisé apps fuera de la consola** (UiPath, Power Automate, Gmail, Hacienda): quedan fuera del alcance.
- **No implementé ningún cambio:** este informe es el único archivo escrito.
