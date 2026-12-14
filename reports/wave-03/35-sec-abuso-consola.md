# 35 · Abuso de la consola local

Fecha: 14 dic 2026 · Repo: `wires` · Subagente de seguridad (solo lectura) · Tema: otro usuario del mismo host, malware local, falta de autenticación del aprobador, textarea libre, rate limiting y el control mínimo para que una aprobación signifique algo.

## Contexto

La consola (`apps/wires-console`) es la superficie humana de decisión del Flujo 3 del spec: lista la bandeja, muestra la propuesta con su `content_hash` y permite aprobar, editar o rechazar. Hoy corre como API HTTP en `127.0.0.1:8790`, sirve el HTML y usa un runtime en memoria sembrado con tres fixtures sintéticas (`seed.ts:4-8,22-30`); no hay Postgres en el runtime de la consola.

El modelo de amenaza ya nombra la brecha: la persona que aprueba es «confiable en el diseño, pero sin autenticación definida» (`docs/wires/seguridad.md:25`), S1 la marca como brecha (`:107`) y S13 acepta la sesión Windows compartida para el MVP (`:119`). Este informe profundiza esos puntos con evidencia del árbol actual y responde cuatro preguntas concretas: qué puede hacer otro usuario del host, qué puede hacer malware local, qué implica que el actor y el motivo sean texto libre, y qué control mínimo haría falta para que una aprobación signifique algo.

**Método:** lectura estática de todo el código de la consola, la compuerta, los esquemas de `@wires/core`, el runtime offline, la migración SQL y la documentación de seguridad, más la lectura de los informes previos `wave-01/06` y `wave-02/03` para no repetir hallazgos ya cubiertos. No se ejecutó el servidor ni las pruebas; no se instaló nada; no se tocó git.

**Lo que ya está defendido (leído en el árbol actual):** el servidor escucha solo en `127.0.0.1` (`server.ts:13`), valida la IP del socket y además `Host` y `Origin` (`http-utils.ts:48-89`). Eso cierra la parte de DNS rebinding/CSRF del H1 de `wave-02`, pero **no autentica a nadie**: cualquier proceso local que pase esos filtros entra. Esa es la distinción central de este informe: loopback es una frontera de red, no una frontera de identidad.

## Superficie revisada

| Archivo | Qué se miró |
| --- | --- |
| `apps/wires-console/src/server.ts` | binding, rutas, ausencia de credenciales, arranque |
| `apps/wires-console/src/http-utils.ts` | loopback, `Host`/`Origin`, límite de body, parseo JSON |
| `apps/wires-console/src/api.ts` | actor/justificación, decisión, edición, escritura de auditoría |
| `apps/wires-console/public/index.html` | formularios de decisión y edición, input de actor, textarea, POST que arman |
| `packages/approval-gate/src/gate.ts`, `store.ts` | validaciones, ciclo de vida de la aprobación, store en memoria |
| `packages/core/src/schemas/approval.ts`, `audit.ts` | campos de la aprobación y del evento de auditoría |
| `packages/wires-core/src/offline-runtime.ts` | sink de auditoría, stores, runtime de la consola |
| `packages/wires-core/migrations/001_init.sql` | constraints de aprobaciones y auditoría |
| `docs/wires/seguridad.md` | modelo de amenaza previo (S1, S2, S13) |

## Hallazgos

### H1 · Alta · Loopback no es autorización: otro usuario del mismo host entra

**Evidencia.** `isLoopbackAddress` solo mira `req.socket.remoteAddress` (`http-utils.ts:49-56`) y `assertLoopbackRequest` agrega `Host` y `Origin` (`http-utils.ts:64-89`). Ninguna ruta pide credencial, cookie, sesión ni certificado (`server.ts:39-65`): `GET /api/documents` devuelve clave, emisor, receptor, total, hash y reglas (`api.ts:49-79`), `GET /api/audit` devuelve todos los eventos y la cadena (`server.ts:44-50`), y `POST /api/proposals/:id/decision` y `/edit` escriben la decisión (`server.ts:52-64`). Busqué código de autenticación en la consola y no existe.

**Consecuencia.** El puerto de loopback es alcanzable por cualquier proceso o cuenta del mismo host (propiedad de plataforma: loopback no es por usuario; no la medí en este entorno). La cadena de abuso completa no necesita ningún secreto:

1. `GET /api/documents` → ids de propuesta, hashes y datos fiscales.
2. `POST /api/proposals/<id>/decision` con `{decision:"approved", actor:"ana", justificacion:"ok"}`.
3. La aprobación queda escrita y la auditoría dice que aprobó «ana».

En un equipo compartido, un servidor RDP, un jump host o una máquina de CI con varias cuentas, cualquier usuario local puede aprobar, rechazar, editar o leer facturas. La única prueba de la consola es `tests/api.test.ts`, que no cubre `server.ts` ni `http-utils.ts`.

### H2 · Alta · El aprobador es texto libre y la auditoría guarda lo que el cliente declara

**Evidencia.** `api.decide` exige `actor` y `justificacion` desde el body (`api.ts:105-116`); la compuerta solo hace `trim` y quita caracteres invisibles del actor (`gate.ts:18,158-160`). En la UI, `actor` es un `<input type=text>` con el texto de ayuda «Persona que toma la decisión (nombre o usuario)» (`index.html:1525-1547`). No hay uso de identidad del sistema operativo en ninguna parte de la consola (grep de `userInfo`, `USERNAME`, `whoami`: sin coincidencias). El esquema `ApprovalSchema` no tiene principal, sesión ni método de autenticación (`approval.ts:12-23`), y el evento de auditoría guarda `actorId` con el string declarado (`api.ts:129-130`; `audit.ts:30`).

**Consecuencia.** No hay no-repudio: «aprobó ana» significa «alguien escribió ana». Cualquier persona (o proceso) puede aprobar como cualquier otra; no hay forma de distinguir a la contadora real de un compañero, de un usuario del host o de un script. Peor: la edición **no exige actor**; si el body no lo trae, la auditoría de la invalidación queda como `actorId: "consola"` (`api.ts:166-171`). Es decir, se puede invalidar una aprobación sin dejar siquiera un nombre declarado.

### H3 · Alta · La aprobación no prueba que la persona vio ese hash, y no vence ni se consume

**Evidencia.** La UI muestra el `contentHash` (`index.html:1441-1460`) y dice que «la aprobación queda atada al hash mostrado» (`index.html:1506`), pero el POST de decisión manda solo `decision`, `actor` y `justificacion` (`index.html:1819-1823`): no manda el hash ni la versión que la persona vio. La compuerta decide sobre la propuesta vigente (`gate.ts:146-184`), y `check` no consume la aprobación (`gate.ts:190-235`); `ApprovalSchema` no tiene `expiraEn`, `consumidaEn` ni equivalente (`approval.ts:12-23`).

Lo que sí está bien: editar crea una propuesta nueva con otro id y otro hash (`gate.ts:92-144`; prueba `gate.test.ts:79-90`), y `check` recalcula el hash y lo compara con el aprobado (`gate.ts:217-233`). Eso protege contra contenido que cambia *después* de aprobar, pero no demuestra que la persona haya visto el contenido *antes*.

**Consecuencia.** Una aprobación válida queda vigente indefinidamente hasta que se edite o se vuelva a decidir, y puede autorizar más de una ejecución. Una aprobación de hace días sirve para una corrida de hoy; un llamador puede aprobar un id sin haber renderizado nunca la factura. Se solapa con S4 (exactamente una vez) del modelo de amenaza.

### H4 · Media · Sin rate limiting ni lockout: el spam degrada la consola y la evidencia

**Evidencia.** No hay límite de intentos en la consola (grep de `rate`, `limit`, `throttle`, `429`: solo aparece el backoff de Hacienda en `packages/fiscal-outbox/src/outbox.ts:11,180-186`, no en la consola). Cada `decide` invalida la aprobación anterior y agrega un evento de auditoría (`gate.ts:170-181`; `api.ts:118-138`); cada `edit` crea una versión nueva que el store en memoria conserva para siempre (`gate.ts:126-141`; `store.ts:27-51`); el arreglo de auditoría en memoria no tiene tope (`offline-runtime.ts:31`). El único límite de recursos es el cuerpo de 1 MB (`http-utils.ts:3,35-37`).

**Consecuencia.** Cualquiera con acceso local puede aprobar todo en masa, rechazar todo (denegación), alternar decisiones para invalidar aprobaciones legítimas, o inflar memoria y ruido de auditoría con peticiones repetidas. Un límite por IP no sirve acá: todos los clientes son `127.0.0.1`; tendría que ser por principal autenticado. Tampoco hay idempotencia: repetir la misma decisión crea otra aprobación (ya señalado como CA-DEC-22 en `wave-01/06`).

### H5 · Media · Textarea libre sin semántica, y el texto se guarda sin redactar

**Evidencia.** La justificación es un `<textarea>` de 3 a 2000 caracteres (`index.html:1551-1568`); la compuerta solo valida longitud (`gate.ts:162-168`). No hay código de motivo, ni verificación de que el texto se relacione con la propuesta, ni separación de funciones entre quien edita y quien aprueba. Además `api.decide` guarda `justificacion` tal cual dentro de `payloadRedactado` (`api.ts:131-136`), el sink de auditoría no redacta (`offline-runtime.ts:30-38`) y `redactAuditText` no tiene ningún llamador en la consola (grep). Esto se solapa con `wave-01/17` y `wave-02/02` (W2-08), pero acá el vector es la caja de texto de la consola.

**Consecuencia.** La justificación invita a sellar con «ok» o a pegar el texto de la propuesta; no es evidencia revisable. Un PIN, token o dato personal pegado por accidente queda para siempre en una bitácora encadenada por hash: borrarlo rompería la cadena. El actor se limpia de caracteres invisibles, pero la justificación solo se hace `trim`, así que puede llevar texto bidi o invisible a la auditoría.

### H6 · Media/Baja · La aprobación vive en memoria y los activos se sirven del working tree

**Evidencia.** Stores y auditoría son en memoria (`offline-runtime.ts:97-100,30-38`) y se siembran de nuevo en cada arranque (`seed.ts:22-30`): reaprobar después de reiniciar es la única opción, y la aprobación no queda como evidencia durable (ya visto en `wave-02/03` H3). El HTML se lee del disco en cada request (`server.ts:27-36`) y tiene script inline (`index.html:804`), sin CSP ni `nosniff` (H14 de `wave-02`). El puerto es fijo y `listen` no maneja error (H13 de `wave-02`): si otro proceso lo ocupa primero, la consola real no arranca y el navegador puede terminar en una página impostora.

**Consecuencia.** Otro usuario o proceso con permiso de escritura sobre el repo puede inyectar script que capture actor/justificación o apruebe solo. No verifiqué las ACL de los archivos. El puerto fijo permite suplantación de la UI en un host compartido. Y como la aprobación no sobrevive al reinicio, hoy «aprobar» es un estado efímero, no un registro.

### H7 · Baja · Deriva documental sobre la migración de la compuerta

El modelo de amenaza cita `packages/approval-gate/migrations/001_approval_gate.sql` (`seguridad.md:73`), pero ese archivo no existe en el árbol: los únicos `.sql` son `packages/wires-core/migrations/001_init.sql` y `packages/fiscal-outbox/migrations/001_outbox.sql`. El índice único de aprobación válida está en `001_init.sql:171-173`. No es central para el abuso de la consola, pero afecta la afirmación de qué control está «implementado».

## Riesgos

| Escenario | Quién | Qué necesita | Impacto | Control actual | Residual |
| --- | --- | --- | --- | --- | --- |
| Aprobar/rechazar/leer facturas ajenas | Otro usuario del mismo host | Conectarse a `127.0.0.1:8790`; ningún secreto | Alto: actos fiscales a nombre de la pyme + confidencialidad | `Host`/`Origin` (no aplican a un cliente local) | **Alto** |
| Suplantar al aprobador | Cualquier usuario o proceso local | Escribir un nombre en `actor` | Alto: sin no-repudio | Ninguno | **Alto** |
| Aprobar sin ver / reutilizar aprobación vieja | Cualquiera con acceso a la API o una UI rancia | Un `proposalId` | Alto: se ejecuta lo que la persona no aprobó | Hash server-side; edición invalida | Medio-alto |
| Malware como el mismo usuario | Proceso malicioso en la sesión | Nada: llama a la API o lee memoria/archivos | Alto: la compuerta entera queda comprometida | Ninguno posible en el host | **Alto** |
| Sellado accidental / fuga de secretos en justificación | Usuario legítimo apurado | La caja de texto | Medio: evidencia inútil y secretos permanentes | Mínimo de 3 caracteres | Medio |
| Spam de decisiones/ediciones | Cualquier usuario o proceso local | Repetir POST | Medio: DoS, ruido, invalidaciones | Tope de body 1 MB | Medio |
| Suplantación de la UI | Otro usuario que ligue el puerto 8790 primero | Correr antes que la consola | Medio: captura de datos o de la decisión | Ninguno | Medio |

## Propuestas

### Qué significaría que una aprobación «signifique algo»

Cuatro propiedades, y cómo está hoy cada una:

| Propiedad | Pregunta | Estado hoy |
| --- | --- | --- |
| **Quién** | ¿Sabemos quién aprobó? | No: `actor` es texto libre (H2) |
| **Qué** | ¿Aprobó exactamente lo que vio? | A medias: el hash ata al servidor, no al visto (H3) |
| **Cuándo/cuántas** | ¿Vale por un rato y una sola vez? | No: sin TTL ni consumo (H3) |
| **No fabricable** | ¿Puede cualquiera producirla? | No: cualquier proceso local puede (H1) |

### El mínimo, si solo se puede hacer un control

**Un principal autenticado del que el servidor derive el actor**, con una credencial que el cliente no pueda inventar y que otro usuario del host no pueda leer. Para este MVP de escritorio:

- token aleatorio de 256 bits por instalación, guardado en un archivo con ACL de solo el usuario que corre la consola, exigido en cada request (o, mejor, sesión local con WebAuthn/Windows Hello);
- `actor` se toma del principal autenticado, **nunca** del body;
- para la API entre procesos, evaluar un named pipe de Windows o un Unix socket con permisos `0600` en vez de TCP (el navegador de la UI seguiría necesitando el puerto HTTP con token).

Eso convierte «alguien escribió ana» en «la sesión de ana». Es lo mínimo porque sin identidad no hay nada que atar: ni roles, ni límites, ni no-repudio.

### El conjunto mínimo para que valga de punta a punta

1. **Identidad verificada** (arriba) y registrada en la aprobación y en la auditoría.
2. **Aprobación atada al hash que se mostró:** el POST de decisión incluye `expectedContentHash` (y versión); si no coincide con la propuesta vigente, 409. Hoy el hash existe pero no viaja en la decisión.
3. **Validez corta y de un solo uso:** TTL de minutos, y la ejecución marca la aprobación como consumida (la tabla `wires_executions` ya referencia `approval_id`, `001_init.sql:181-215`). Cualquier cambio exige re-aprobar.

### Modelo por capas

- **Hoy, un solo usuario en su máquina:** mantener loopback + `Host`/`Origin`, agregar token con ACL + actor del sistema + TTL/one-shot + `Content-Type: application/json` obligatorio + CSP/`nosniff`, y redactar antes de auditar. Documentar en el README que un host comprometido equivale a aprobaciones comprometidas.
- **Varios usuarios o host compartido:** login real (contraseña + MFA o WebAuthn), roles (ver, editar, aprobar), separación de funciones (quien edita no aprueba), límite de intentos y lockout por principal, sesiones por usuario. No compartir la cuenta de Windows.
- **Alta garantía:** que la aprobación sea una **firma sobre el `contentHash`** con una llave que el malware no pueda usar (TPM con presencia del usuario, token de hardware o teléfono). La consola solo muestra el hash a firmar. Es el único control que sobrevive a malware con los mismos privilegios del usuario.

### Rate limiting y justificación, en concreto

- Límite por principal (por ejemplo 5 decisiones por minuto), backoff exponencial y lockout temporal; auditar los intentos fallidos. Nunca por IP: en loopback todos son la misma.
- Justificación estructurada: código de motivo de una lista fija + comentario opcional; redactar con `redactAuditText` (o mejor, guardar solo hash cuando el texto pueda tener secretos) antes de escribir la bitácora.
- Registrar en el evento `principal`, `sesión` y `fuente`; si se quiere conservar el nombre declarado, guardarlo aparte como `actorDeclarado` y no como `actorId`.

### Pruebas concretas que faltan

- `server.test.ts`: `GET /api/documents` y `POST .../decision` sin token → 401; con token de otro principal → 403 si el rol no aprueba.
- Decisión con `expectedContentHash` viejo → 409; aprobación vencida → rechazo; segunda ejecución con la misma aprobación → rechazo.
- Ráfaga de decisiones → 429 y lockout; los intentos quedan auditados.
- Justificación con un token/PIN → el payload de auditoría no lo contiene en claro.
- Cuatro ojos: el mismo principal que editó intenta aprobar → 403.
- `Content-Type: text/plain` en POST → 415.
- Manual/de integración: servidor corriendo como usuario A, cliente como usuario B → no puede conectar si se usa socket con ACL (o 401 sin token si es TCP).

## Qué no verifiqué

- **No ejecuté el servidor ni las pruebas:** no hay sondas dinámicas; todo es lectura estática. No agregué `server.test.ts` (sería escribir código, fuera de esta tarea).
- **No probé el acceso desde otra cuenta del sistema operativo:** que loopback sea alcanzable por cualquier usuario del host es una propiedad de plataforma que afirmo de conocimiento, no medida acá.
- **No revisé ACL de archivos** del repo, del HTML ni de una eventual carpeta de tokens; tampoco la configuración de la sesión Windows.
- **No verifiqué el store Postgres de la compuerta:** la consola usa memoria; la migración existe pero no la probé contra una base.
- **No verifiqué sniffing de loopback, port squatting ni malware real;** son escenarios de riesgo, no reproducciones.
- **No toqué git** (por instrucción), así que no comparé con commits anteriores.
- **No revisé la UI fuera de los formularios de decisión/edición** ni el comportamiento visual completo.
- **No verifiqué el consumo de la aprobación en la salida a Hacienda/PAD** más allá de `launch.ts` (que exige `authorization.allowed` pero no correlaciona la aprobación con la propuesta: `launch.ts:24-34,80-94`).

## Conclusión

Con un solo usuario en su máquina, loopback + `Host`/`Origin` + la compuerta atada al hash es un diseño coherente para una demo local. Pero frente a otro usuario del host o a malware, «aprobación» hoy es un checkbox con nombre declarado: no autentica a nadie, no vence, no se consume, no limita intentos y guarda texto libre sin redactar. El control mínimo es identidad verificada derivada por el servidor; el conjunto mínimo es identidad + hash mostrado + TTL/one-shot. Contra malware con los privilegios del usuario no hay control posible en el host: solo una firma con llave fuera de su alcance (TPM, token externo) hace que la aprobación signifique algo, y el modelo de amenaza debería decirlo así de explícito.
