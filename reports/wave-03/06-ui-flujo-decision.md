# 06 · Flujo de decisión de la consola: aprobar, editar y rechazar

- **Fecha:** 2026-12-14
- **Repo:** `wires` (`C:\Users\solan\Documents\Personal\Hacks\wires`)
- **Alcance:** el flujo humano de decisión de `apps/wires-console`: pasos, confirmaciones, qué pasa si el hash cambia en medio, doble clic, cancelación y si la persona entiende que aprobar es un acto legal/contable.
- **Contratos de referencia:** `packages/approval-gate/src/gate.ts`, `apps/wires-console/src/api.ts`, `apps/wires-console/src/server.ts`, `apps/wires-console/public/index.html`, `packages/wires-core/src/proposal-builder.ts`, `packages/wires-core/src/offline-runtime.ts`, `docs/wires/proceso.md`, `docs/wires/runbook.md`, `docs/wires/seguridad.md`, spec `spec-bot-rpa.md` (Flujo 3).
- **Modo:** solo lectura. No se modificó código, no se instalaron dependencias y no se tocó git.
- **Método:** lectura estática del código actual y de la documentación. No se ejecutó la consola, ni pruebas, ni un navegador.

## Contexto

La consola es la superficie humana de la compuerta. Sobre el runtime offline en memoria:

1. `GET /api/documents` devuelve cada documento con sus reglas R1–R8, el plazo y la propuesta vigente (`apps/wires-console/src/api.ts:34-90`).
2. La persona selecciona una factura. El detalle muestra encabezado, reglas, propuesta (acción, versión, cuenta, motivo, explicación del agente, hash) y la sección «Decisión humana» (`apps/wires-console/public/index.html:1394-1599`).
3. «Aprobar» o «Rechazar» exigen actor y justificación de al menos 3 caracteres, primero en el cliente (`index.html:1780-1812`) y otra vez en la API (`api.ts:92-116`).
4. `POST /api/proposals/:id/decision` llama a `ApprovalGate.decide`, que revalida que la propuesta sea la vigente y que su hash almacenado sea íntegro, invalida aprobaciones previas y guarda una nueva con el hash actual (`packages/approval-gate/src/gate.ts:146-184`).
5. «Editar» abre un formulario de acción, cuenta contable y motivo. Guardar crea una versión nueva con id y hash nuevos, e invalida la aprobación anterior (`gate.ts:92-144`).
6. Cada decisión y cada edición se agrega a la bitácora encadenada (`api.ts:125-137`, `api.ts:166-178`).

Lo que esta consola **no** hace hoy: no envía el Mensaje Receptor a Hacienda, no lanza Power Automate y no muestra el estado de ejecución. Sus únicas rutas son documentos, auditoría, decisión y edición (`apps/wires-console/src/server.ts:39-64`); el puente de Power Automate es otra app y no se invoca desde acá. El diseño completo del proceso (`docs/wires/proceso.md:29-38`) sí contempla esas salidas después de la aprobación.

## Resumen

| Severidad | Cantidad | IDs |
|---|---:|---|
| Crítico | 1 | C1 |
| Alto | 6 | A1–A6 |
| Medio | 8 | M1–M8 |
| Bajo | 3 | B1–B3 |

El núcleo de la compuerta está bien: la aprobación se ata al hash recalculado desde la propuesta vigente, y una edición crea otra versión que invalida la anterior (`gate.ts:190-235`). Los problemas están en la interfaz y en lo que la interfaz deja aprobar: semántica ambigua, contenido hasheado que no se muestra, falta de confirmación para un acto legal, campos derivados que no se regeneran al editar y ausencia de identidad, idempotencia y política de plazo.

---

## Hallazgos

### Crítico

#### C1 · Editar la acción o la cuenta no regenera el Mensaje Receptor ni la fila del libro: se puede aprobar un contenido contradictorio

- **Evidencia:** el formulario de edición solo expone `action`, `cuentaContable` y `motivo` (`index.html:1618-1676`). La API reenvía únicamente los campos provistos (`api.ts:156-165`). En la compuerta, `mensajeReceptorXml` y `filaLibro` se conservan de la versión anterior salvo que el patch los traiga explícitamente (`gate.ts:110-124`). Ambos campos se derivan de la acción y la cuenta al crear la propuesta (`packages/wires-core/src/proposal-builder.ts:129-164`), pero la consola nunca los recibe ni los muestra (`api.ts:66-78`).
- **Ejemplo concreto:** una propuesta `ACCEPT` con `<Mensaje>1</Mensaje>` y una fila con cuenta `6-1-02`. La persona edita a `REJECT` y cuenta `6-1-05`. La nueva propuesta queda con `action: "REJECT"` y `cuentaContable: "6-1-05"`, pero su `mensajeReceptorXml` sigue diciendo `<Mensaje>1</Mensaje>` (aceptación) y su `filaLibro.cuentaContable` sigue siendo `6-1-02`. La explicación del agente también queda describiendo el estado anterior.
- **Impacto:** la compuerta autoriza exactamente ese hash, así que la aprobación es «correcta» técnicamente pero cubre una respuesta fiscal y un registro contable que se contradicen entre sí. Si se ejecuta la salida, Hacienda recibe una aceptación cuando la persona aprobó un rechazo, o el libro usa la cuenta vieja cuando la persona aprobó la nueva. Hoy no hay ejecución conectada en la consola, por eso el daño es latente; en cuanto se conecte el outbox o el puente, es un error fiscal real.
- **Caso de prueba propuesto:**
  ```ts
  const edited = await api.edit(proposal.id, { action: "REJECT", cuentaContable: "6-1-05" });
  const stored = await runtime.getProposal((edited.propuesta as any).id);
  expect(stored.action).toBe("REJECT");
  expect(stored.mensajeReceptorXml).toContain("<Mensaje>3</Mensaje>"); // hoy: 1
  expect(stored.filaLibro?.cuentaContable).toBe("6-1-05");            // hoy: la vieja
  ```
- **Propuesta:** que el servidor reconstruya los campos derivados (`mensajeReceptorXml`, `filaLibro`, `explicacionAgente`) a partir de la acción, la cuenta y el motivo en cada edición; o que rechace cualquier patch que cambie `action`/`cuentaContable` sin los campos derivados correspondientes. Agregar una invariante en `decide` (defensa en profundidad): `<Mensaje>` del XML debe coincidir con la acción (1↔ACCEPT, 2↔PARTIAL, 3↔REJECT), `filaLibro.cuentaContable` debe coincidir con `cuentaContable` y los montos deben coincidir con el documento. Si no, `ERR_PROPOSAL_INCONSISTENT`.

### Alto

#### A1 · «Aprobar» y «Rechazar» mezclan dos semánticas: aprobar la propuesta vs. responderle a Hacienda

- **Evidencia:** la propuesta fiscal se etiqueta como `Aceptar` / `Aceptar parcial` / `Rechazar` (`index.html:814-823`), pero los botones de la compuerta dicen `Aprobar` y `Rechazar` (`index.html:1577`, `index.html:1592`). Son decisiones distintas: el botón verde «Aprobar» autoriza la propuesta (que puede ser un rechazo fiscal), y el botón rojo «Rechazar» descarta la propuesta (no se responde nada a Hacienda). En la bandeja, una propuesta `REJECT` aprobada se muestra con el chip verde «Aprobada» (`index.html:1173-1175`, `index.html:1408-1411`).
- **Impacto:** con una propuesta `REJECT`, la pantalla muestra un chip rojo «Rechazar» y, debajo, un botón verde «Aprobar» y un botón rojo «Rechazar». La persona que quiere rechazar la factura ante Hacienda puede apretar el botón rojo y no responder nada; la que quiere aceptarla puede apretar el verde sin entender que está aprobando un rechazo. Es la confusión más peligrosa del flujo para un acto legal.
- **Propuesta:** renombrar según el efecto fiscal, no según la compuerta: por ejemplo «Confirmar respuesta a Hacienda: aceptación total / parcial / rechazo» y «Descartar propuesta (no responder)». Mostrar la acción fiscal dentro del área de decisión, con su color y una frase explícita: «Al aprobar, wires queda autorizado a enviar este Mensaje Receptor de RECHAZO a Hacienda». El chip «Aprobada» no debería ser verde cuando la acción aprobada es un rechazo fiscal.

#### A2 · El hash que se aprueba cubre el XML del Mensaje Receptor y la fila del libro, pero la consola no los muestra

- **Evidencia:** el hash canónico se calcula sobre `documentId`, `version`, `action`, `cuentaContable`, `motivo`, `mensajeReceptorXml`, `filaLibro`, `explicacionAgente` y `modeloUsado` (`gate.ts:238-260`). La consola solo muestra acción, versión, cuenta, motivo, explicación y hash (`api.ts:66-78`, `index.html:1394-1461`). No hay ningún bloque con el XML ni con la fila. El CLI sí imprime el Mensaje Receptor (`apps/wires-console/src/cli.ts:38`), lo que confirma que el dato existe y que la consola lo omite. La spec pide explícitamente que la consola muestre «el XML del Mensaje Receptor» (`spec-bot-rpa.md`, Flujo 3, línea 257).
- **Impacto:** la persona aprueba un hash cuyo contenido fiscal no puede inspeccionar. No puede detectar un total mal copiado en el Mensaje Receptor, un `<Mensaje>` que no corresponde o un consecutivo placeholder como `PENDIENTE-CONFIG-PYME` (`packages/wires-core/src/offline-runtime.ts:94-95`). «Aprobar el hash» queda como un acto de fe en el agente, justo lo que la compuerta busca evitar.
- **Propuesta:** mostrar el XML del Mensaje Receptor y la fila del libro en bloques de solo lectura (con `textContent`, nunca `innerHTML`), con los campos que importan resaltados (clave, mensaje, totales, cuenta). Al editar, mostrar un diff entre la versión anterior y la nueva. Advertir si el consecutivo es un placeholder o si el XML no coincide con la acción.

#### A3 · Aprobar un acto legal/contable no tiene confirmación ni resumen de consecuencias; la justificación mínima es de 3 caracteres

- **Evidencia:** no existe ningún `confirm` ni diálogo de confirmación en la consola (grep sin coincidencias en `apps/wires-console`). El botón «Aprobar» ejecuta la decisión directamente después de validar los campos (`index.html:1577`, `index.html:1780-1848`). La única ayuda es «Aprobar o rechazar exige identificar a quien decide y dejar una justificación de al menos 3 caracteres» (`index.html:1517-1519`). No se mencionan Hacienda, el Mensaje Receptor, el libro de compras, el plazo legal ni la irreversibilidad. El pie solo dice algo técnico sobre el hash (`index.html:799`).
- **Impacto:** un clic (con `ana` + `ok`) es suficiente para dictaminar una respuesta fiscal. La persona no ve un resumen de qué va a pasar, no puede arrepentirse y no hay ninguna fricción proporcional a la gravedad. Para un contador que usa TRIBU-CR a mano, esto puede parecer un simple «guardar».
- **Propuesta:** un paso de confirmación que repita en una frase: acción fiscal, monto, emisor, plazo restante, consecuencia («se enviará el Mensaje Receptor a Hacienda y se escribirá la fila en el libro») y «no se puede deshacer; si algo cambia, la aprobación se invalida». Exigir una confirmación explícita (checkbox o escribir `APROBAR`) para `ACCEPT`/`PARTIAL`, y subir el mínimo de justificación a algo significativo o pedir un código de motivo. Mostrar el plazo vencido o por vencer dentro de esa misma confirmación.

#### A4 · El actor es texto libre sin autenticación: cualquiera puede aprobar en nombre de otro

- **Evidencia:** `actor` es un input de texto (`index.html:1525-1549`) y la API solo valida que no esté vacío (`api.ts:105-116`). No hay sesión, login, MFA ni roles. `docs/wires/seguridad.md:107` (S1) ya lo reconoce: «La consola no define login, MFA ni roles; `actor` es texto libre. La suplantación de la persona (T3/T4/T9) no está cubierta».
- **Impacto:** la aprobación es un acto legalmente atribuido a una persona, pero el registro no prueba quién fue. Cualquiera con acceso a la máquina puede escribir «ana» y aprobar. No hay no-repudio, y el historial de auditoría hereda esa debilidad.
- **Propuesta:** derivar el actor de una fuente local de confianza (usuario de Windows, PIN de la pyme, sesión con roles separados `aprobador`/`editor`) en vez de un campo libre. Mientras no exista, marcarlo en la UI como «identidad auto-declarada, no verificada» y no presentarlo como evidencia legal. Probar que un header no puede pisar el actor.

#### A5 · Sin idempotencia ni política de re-decisión: el último clic reemplaza en silencio la aprobación o el rechazo anterior

- **Evidencia:** la UI sigue mostrando los botones de decisión aunque la propuesta ya esté aprobada; solo agrega una nota informativa (`index.html:1521-1523`). Cada `decide` invalida las aprobaciones previas y guarda una nueva (`gate.ts:170-181`). No hay clave idempotente en el body (`api.ts:179-183` en la UI, `api.ts:92-143` en el servidor) ni un estado terminal para una propuesta rechazada. El índice único parcial `wires_approvals_one_valid_idx` (`packages/wires-core/migrations/001_init.sql:171-173`) solo protege si la invalidación y la inserción son atómicas en Postgres; el store en memoria de la consola no lo impone. `docs/wires/seguridad.md:110` (S4) ya documenta la falta de claves idempotentes.
- **Impacto:** una segunda aprobación crea otro `approvalId` y otro evento de auditoría, y deja la primera inválida. Un rechazo posterior puede revertir una aprobación sin que la persona lo sepa, y una aprobación posterior puede revertir un rechazo. Dos pestañas abiertas producen decisiones encadenadas que ninguna de las dos ve. Si la respuesta HTTP se pierde y la persona reintenta, se duplica la decisión. El caso CA-DEC-22 del plan de pruebas de la consola ya pedía una política idempotente definida (`reports/wave-01/06-test-plan-console-api.md:133`).
- **Propuesta:** definir una política explícita: una decisión terminal por propuesta, o un modo «Re-decidir» que exija motivo y muestre la decisión anterior (actor, fecha, justificación). Enviar una clave idempotente (por ejemplo `proposalId + contentHash + decision + actor`) y responder 409 `ALREADY_DECIDED` ante un duplicado. Deshabilitar los botones cuando exista una aprobación válida.

#### A6 · Se puede aprobar una aceptación con el plazo legal vencido, contra lo que dice el runbook

- **Evidencia:** el plazo se muestra como adorno (`index.html:954-977`, `index.html:1343`) pero no participa de la decisión: `decide` no consulta `deadlineAt` ni `diasHabilesRestantes` (`api.ts:92-143`, `gate.ts:146-184`). El runbook dice: «Plazo vencido: registrar el documento sin Mensaje Receptor, avisar que se perdió el crédito de IVA y el gasto deducible... No mandar un Mensaje Receptor fuera de plazo» (`docs/wires/runbook.md:58-61`). La consola permite aprobar un `ACCEPT` vencido sin advertencia adicional a la etiqueta «Vencida».
- **Impacto:** la persona puede autorizar un Mensaje Receptor fuera de plazo, que es exactamente lo que el procedimiento prohíbe. Además el documento queda con una aprobación válida que un consumidor podría ejecutar. Se pierde el crédito de IVA igual, pero se agrega una respuesta fiscal indebida.
- **Propuesta:** bloquear `ACCEPT`/`PARTIAL` (y cualquier envío de Mensaje Receptor) cuando el plazo esté vencido, o exigir un flujo separado «Registrar sin Mensaje Receptor» con su propio motivo y auditoría. Mostrar el plazo y la consecuencia en la confirmación de A3. Si se permite un `REJECT` fuera de plazo, que sea una excepción explícita y auditada.

### Medio

#### M1 · El estado «Aprobada» puede quedar obsoleto: sin refresco automático ni sello de verificación

- **Evidencia:** la bandeja y el detalle se cargan una vez al inicio y solo se refrescan con el botón manual (`index.html:1993-1995`). Después de decidir, la UI muta el objeto local `prop.aprobada = ...` (`index.html:1829`) sin volver a consultar la compuerta. Si otro proceso edita o rechaza la propuesta, nada se actualiza hasta que la persona refresque.
- **Impacto:** una persona puede ver «Aprobada» en verde y creer que su aprobación sigue vigente cuando ya fue invalidada. En el sentido inverso, una propuesta rechazada por otro puede parecer pendiente. Para un acto legal, el estado mostrado no es confiable como prueba.
- **Propuesta:** refrescar al volver al foco de la ventana o con polling suave; mostrar «Verificado hace X» con el `approvalId` y la fecha; si el hash cambió, marcar la vista como obsoleta y pedir revalidación antes de cualquier clic.

#### M2 · Los errores de conflicto (409) se muestran como códigos crudos, sin acción de recuperación, y los tres hints existentes no matchean los códigos reales

- **Evidencia:** el cliente mapea solo tres códigos: `ERR_GATE_ACTOR_REQUIRED`, `ERR_GATE_JUSTIFICATION_REQUIRED` y `ERR_GATE_PROPOSAL_NOT_FOUND` (`index.html:826-830`). El servidor devuelve `ERR_ACTOR_REQUIRED`, `ERR_JUSTIFICATION_REQUIRED` y `ERR_PROPOSAL_NOT_FOUND` (`api.ts:107-116`, `api.ts:202-204`), así que ningún hint coincide: incluso esos tres casos muestran el código crudo. Los 409 de `ERR_GATE_SUPERSEDED_PROPOSAL` y `ERR_GATE_PROPOSAL_TAMPERED` no tienen hint ni botón de refrescar (`api.ts:205-217`).
- **Impacto:** cuando el hash cambió en medio (la propuesta fue editada o reemplazada), la persona ve `ERR_GATE_SUPERSEDED_PROPOSAL` en un recuadro rojo y no sabe que debe actualizar la bandeja, revisar la versión nueva y volver a aprobar. Es el momento exacto donde más necesita una explicación.
- **Propuesta:** mapear los códigos reales del API a mensajes en español, con un botón de acción: «La propuesta cambió desde que la abrió. Se creó una versión nueva; actualizá la bandeja y revisá el nuevo hash antes de aprobar». Hacer lo mismo para tampering, propuesta inexistente y errores de red. Corregir los tres hints muertos y agregar un test que los verifique.

#### M3 · No se muestra la aprobación vigente ni su historial: actor, fecha y justificación desaparecen

- **Evidencia:** el DTO de propuesta solo expone `aprobada: boolean` (`api.ts:66-78`). La UI muestra un chip «Aprobada» (`index.html:1408-1411`) y, tras decidir, un banner con `approvalId` (`index.html:1836`). Al refrescar, el `approvalId` se pierde porque no viene en el DTO. No hay lista de aprobaciones ni vista «¿Por qué?», aunque el servidor expone `GET /api/audit` (`server.ts:44-50`) y la spec la pide.
- **Impacto:** una segunda persona no puede ver quién aprobó antes, cuándo ni con qué justificación; solo ve un booleano. Tampoco puede distinguir «aprobada por ana ayer» de «aprobada por mí hace un segundo». La trazabilidad legal existe en la base, pero no en la superficie donde se decide.
- **Propuesta:** exponer la aprobación vigente (actor, fecha, justificación, hash, `approvalId`) y el historial de versiones/aprobaciones en el detalle. Enlazar la vista «¿Por qué?» con la cadena de auditoría del documento. Mantener el `approvalId` visible después del refresco.

#### M4 · La edición no pide actor ni motivo de la edición y se audita como «consola»

- **Evidencia:** el formulario de edición no tiene campo de actor (`index.html:1601-1702`), y el body del `POST …/edit` solo lleva el patch (`index.html:1913-1917`). El evento de auditoría `APPROVAL_INVALIDATED` usa `actorId: "consola"` cuando no hay actor (`api.ts:171`). El «motivo» que se edita es el de la propuesta, no la razón por la que se edita.
- **Impacto:** invalidar una aprobación vigente es una acción tan sensible como aprobar, y queda sin responsable humano identificable. La cadena de auditoría no puede responder «¿quién cambió la cuenta y por qué?».
- **Propuesta:** exigir actor y motivo de edición (reusar el campo de actor de la decisión), incluirlos en el evento de auditoría y mostrarlos en el historial. Si la propuesta ya estaba aprobada, pedir confirmación explícita antes de invalidarla.

#### M5 · Cancelación y resultado desconocido: si la respuesta se pierde, la persona no sabe si aprobó, y reintentar crea otra aprobación

- **Evidencia:** el `fetch` no tiene `AbortController` ni timeout (grep sin coincidencias; `index.html:1819-1823`). Si la promesa falla, solo se muestra una alerta (`index.html:1842-1843`); no se consulta el estado real. La API de decisión no es idempotente (`api.ts:92-143`).
- **Impacto:** un corte de red después de que el servidor guardó la aprobación deja a la persona con un mensaje de error y una aprobación registrada (o al revés). Si reintenta, se crea otra aprobación y se invalida la anterior. Es el clásico «resultado desconocido» en un acto irreversible.
- **Propuesta:** tras un error de red, no permitir reintentar a ciegas: refrescar el estado de la propuesta y mostrar «no sabemos si la decisión se registró; estado consultado: …». Añadir timeout y cancelación cooperativa, y una clave idempotente (ver A5).

#### M6 · «Actualizar bandeja» no respeta la decisión en vuelo: puede re-renderizar y contradecir el resultado

- **Evidencia:** `selectDocument` se bloquea mientras `state.busy` está activo (`index.html:1242`), pero `loadDocuments` no (`index.html:1949-1989`). Si una persona aprueba y hace clic en refrescar antes de que llegue la respuesta, `state.documents` se reemplaza (`index.html:1970`) y luego el `decide` viejo muta el objeto anterior y vuelve a renderizar (`index.html:1829-1841`). El banner puede decir «aprobada» mientras el chip recién cargado dice «No aprobada», o al revés.
- **Impacto:** estados contradictorios justo después de una decisión legal; la persona no sabe cuál creer.
- **Propuesta:** bloquear o encolar el refresco mientras haya una decisión en vuelo; al terminar, recargar desde el servidor en lugar de mutar el objeto local.

#### M7 · Los cambios sin guardar se pierden sin aviso

- **Evidencia:** al seleccionar otra factura se resetea `editOpen` y el detalle (`index.html:1241-1248`); un refresco re-renderiza todo (`index.html:1986-1987`); «Cancelar» descarta lo escrito (`index.html:1683-1695`). No hay `beforeunload` ni confirmación (grep sin coincidencias).
- **Impacto:** una edición a medio escribir o una justificación larga desaparecen por un clic accidental. En una edición que invalida una aprobación, peor: la persona puede creer que guardó cuando no lo hizo.
- **Propuesta:** detectar cambios sucios y pedir confirmación antes de navegar, refrescar o cancelar; conservar el borrador por documento.

#### M8 · La aprobación no está conectada a ninguna ejecución ni muestra su estado posterior

- **Evidencia:** el servidor no tiene rutas de ejecución (`server.ts:39-64`) y la UI no muestra nada después del banner de aprobación. El runbook, en cambio, habla de «abrir en la consola la ejecución pendiente del paso `pad`» y de un «botón de relanzar del puente» (`docs/wires/runbook.md:100-101`), que no existen en esta consola.
- **Impacto:** la persona aprueba y el flujo termina; no sabe si el Mensaje Receptor se envió, si Hacienda lo aceptó o si Power Automate escribió la fila. Puede creer que la factura ya quedó respondida cuando no pasó nada. O, en la dirección opuesta, puede creer que aprobar no tuvo efecto legal.
- **Propuesta:** mostrar el estado de ejecución por documento (pendiente, enviado a Hacienda, aceptado/rechazado, PAD pendiente, registrado) y una acción de relanzar cuando corresponda. Si la consola es solo de aprobación en esta etapa, decirlo explícitamente en la UI: «Aprobar autoriza la salida; el envío se ejecuta en otro paso».

### Bajo

#### B1 · Faltan CSP/`nosniff` y no hay ninguna prueba del frontend

- **Evidencia:** el servidor sirve el HTML solo con `content-type` (`server.ts:27-37`); no hay `Content-Security-Policy` ni `X-Content-Type-Options: nosniff` (grep sin coincidencias). El script de la consola es inline (`index.html:804`) y no hay tests de `index.html`; `apps/wires-console/tests/api.test.ts` solo cubre `api.ts` (5 casos).
- **Impacto:** una defensa en profundidad barata falta, y el flujo de decisión de la UI (que es la parte más delicada) no tiene cobertura automática: un cambio de comportamiento pasaría desapercibido.
- **Propuesta:** agregar headers de seguridad y un test de DOM (o extraer `decide`/`saveEdit`/`normalizeDoc` a módulos testeables) que simule aprobar, editar y recibir un 409.

#### B2 · La UI ignora `totalExacto` y formatea montos desde `Number(total)`

- **Evidencia:** el API manda `total` numérico y `totalExacto` como string decimal (`api.ts:14-16`, `api.ts:55-56`); `index.html` usa `Number(value)` en `fmtMoney` (`index.html:875-880`) y no menciona `totalExacto` (grep sin coincidencias).
- **Impacto:** el contrato ya tiene la versión exacta y la decisión legal se muestra con la versión flotante. Para CRC es poco probable que falle, pero es una inconsistencia evitable entre lo que se guarda y lo que se ve.
- **Propuesta:** formatear desde `totalExacto` (string decimal) y reservar el número para ordenar.

#### B3 · La consola de demo no se identifica como demo y siembra datos sintéticos

- **Evidencia:** `seed.ts` siembra tres fixtures sintéticos y su comentario dice «ninguna real» (`apps/wires-console/src/seed.ts:21-30`), pero la UI no muestra ninguna etiqueta de demostración: el encabezado solo dice «Consola de aprobación de facturas» (`index.html:757-773`).
- **Impacto:** una persona que abre la consola puede creer que está viendo facturas reales y aprobar sobre datos de juguete. Es un problema de honestidad, menor porque el runtime es offline y no ejecuta nada.
- **Propuesta:** un banner fijo «Datos sintéticos de demostración — no es una factura real» cuando el runtime sea el sembrado, y no permitir aprobar sobre fixtures sin esa marca.

---

## Riesgos

| Riesgo | Consecuencia | Hallazgos que lo cubren |
|---|---|---|
| Respuesta fiscal equivocada (aceptar cuando se quería rechazar, o al revés) | Mensaje Receptor incorrecto ante Hacienda; pérdida de crédito o rechazo indebido | A1, C1, A2, A3 |
| Aprobación de contenido que la persona no vio | El hash cubre XML/fila ocultos; no se detecta un error fiscal | A2, C1 |
| Acto legal sin no-repudio | No se puede probar quién aprobó; suplantación local | A4, M4 |
| Decisión duplicada o revocada en silencio | Dos aprobaciones, última gana; ejecución doble o sobre contenido ya reemplazado | A5, M5, M6 |
| Plazo vencido | Envío de Mensaje Receptor fuera de plazo, contra el runbook | A6 |
| Estado mostrado no confiable | «Aprobada» obsoleto; la persona cree que hay una aprobación vigente cuando no | M1, M2, M6 |
| Pérdida de trabajo humano | Justificación o edición descartada sin aviso | M7 |
| Falsa sensación de cierre | Aprobar sin ejecución ni estado posterior | M8 |
| Superficie local sin identidad | Cualquier proceso local puede aprobar | A4 (S1 de `seguridad.md`) |

## Propuestas priorizadas

1. **Cerrar C1 en el dominio:** reconstruir `mensajeReceptorXml`, `filaLibro` y `explicacionAgente` en cada edición, o rechazar patches que los dejen inconsistentes; agregar la invariante en `decide`. Con test.
2. **Rediseñar la semántica de la decisión (A1, A3):** botones por efecto fiscal, resumen de consecuencias y confirmación explícita antes de aprobar; distinguir «descartar propuesta» de «rechazar ante Hacienda».
3. **Mostrar lo que se aprueba (A2):** XML del Mensaje Receptor y fila del libro en solo lectura, con diff al editar y advertencias de placeholder.
4. **Atar la decisión a lo que la persona vio (M1, M2, M6):** `expectedVersion` + `expectedContentHash` en decision y edit, 409 amigable con botón de refresco, y estado verificado con timestamp.
5. **Política de decisión e idempotencia (A5, M5):** decisión terminal o modo «Re-decidir» explícito, clave idempotente y bloqueo de reintentos a ciegas.
6. **Identidad (A4, M4):** actor derivado de una fuente confiable, roles y actor obligatorio también en ediciones; mientras tanto, marcar el campo como auto-declarado.
7. **Plazo (A6):** bloquear el Mensaje Receptor vencido y ofrecer el flujo «registrar sin MR» que indica el runbook.
8. **Historial y ejecución (M3, M8):** mostrar aprobación vigente, historial y estado de ejecución; enlazar la vista «¿Por qué?» con `/api/audit`.
9. **Hidratación de estado (M7):** proteger cambios sucios y conservar borradores.
10. **Pruebas y headers (B1, B2):** test de DOM del flujo de decisión, casos de 409/stale/doble decisión/edición desincronizada y CSP/`nosniff`.

## Lo que está bien

- La compuerta protege el núcleo: `decide` revalida vigencia e integridad antes de guardar (`gate.ts:153-156`), y `check` recalcula el hash desde la propuesta vigente en vez de confiar en el hash guardado (`gate.ts:190-235`).
- Una edición crea una versión nueva con id nuevo; no se puede aprobar una versión vieja (`gate.ts:126-143`, prueba en `packages/approval-gate/tests/gate.test.ts:79-90`).
- El `KeyedLock` por documento serializa `decide` y `editProposal` dentro del proceso (`gate.ts:30`, `gate.ts:105`, `gate.ts:153`), lo que evita las carreras más obvias entre dos pestañas.
- La UI tiene detalles de accesibilidad y de error bastante cuidados: `aria-invalid`, `aria-describedby`, `role="alert"`, región `aria-live`, foco al primer campo inválido o al banner, botones de 44 px, skip link y `prefers-reduced-motion` (`index.html:57-71`, `index.html:1464-1496`, `index.html:1730-1749`).
- El servidor valida loopback, `Host` y `Origin` (`http-utils.ts:64-89`), construye el DOM con `textContent` (sin `innerHTML`) y redacta la auditoría con eventos encadenados (`api.ts:125-137`).

## Qué no verifiqué

- **No ejecuté la consola, los tests ni un navegador.** Todo es lectura estática; no probé clics, teclado, lector de pantalla ni el flujo real en `http://127.0.0.1:8790`.
- **No probé concurrencia real.** El razonamiento sobre `KeyedLock`, dos pestañas y refresco concurrente es estático. La sonda de concurrencia de `reports/wave-02/01-review-approval-gate.md` fue sobre un corte anterior; no la repetí.
- **No revisé el store Postgres en runtime.** La consola usa `InMemoryApprovalStore`; la migración `001_init.sql` existe, pero no hay implementación de store SQL en runtime, así que el comportamiento del índice único parcial no está medido.
- **No verifiqué la ejecución fiscal.** La consola no envía a Hacienda ni lanza Power Automate; no probé el outbox, el puente PAD ni el diálogo de Power Automate.
- **No validé la firma XAdES ni la corrección fiscal del Mensaje Receptor.** El XML de `proposal-builder.ts` es un borrador de desarrollo, según su propio comentario (`proposal-builder.ts:35-42`).
- **No audité el resto de la consola** fuera del flujo de decisión (ingesta, R1–R8, estilos, servidor en general) ni los demás reportes de la ola.
- **No comparé con commits anteriores ni con el historial de git** (no se tocó git).
- **No instalé dependencias** ni corrí `pnpm`.
