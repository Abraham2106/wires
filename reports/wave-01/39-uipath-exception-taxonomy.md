# 39 · Taxonomía de excepciones de UiPath en la ingesta (`/ingest`)

- **Fecha:** 2026-12-13
- **Alcance:** solo lectura sobre el repo `wires`; el único archivo escrito es este informe. Insumos: `spec-bot-rpa.md`, `docs/wires/{runbook,proceso,glosario,seguridad}.md`, `rpa/uipath/CuadraIngesta/{README,project}.{md,json}`, `packages/wires-core/src/{ingest.ts,xml/safe-parse.ts,rules/*.ts,ports.ts}`, `packages/wires-core/migrations/001_init.sql`, `apps/wires-console/src/server.ts` y `apps/wires-mcp/src/tools.ts`. Del lado UiPath consulté la documentación oficial por URL (la búsqueda web no estaba disponible): *Set Transaction Status*, *Business Exception Vs Application Exception*, *Queue Item Statuses*, *About Queues and Transactions* y *Robotic Enterprise Framework*.
- **Estado:** diseño. No existe la ruta HTTP `POST /ingest` en wires, no existe `Main.xaml` y no hay tenant de Orchestrator ni Studio en esta máquina.
- **Veredicto en una línea:** la separación negocio/sistema está bien enunciada en el runbook, pero el contrato HTTP que la materializa no existe: `IngestService` devuelve estados (`ARCHIVADO`, `DUPLICADO`, `EXCEPCION`) que no distinguen negocio de sistema ni rechazo de éxito, y sin un mapeo explícito un XXE, un receptor ajeno o una clave duplicada pueden terminar reintentándose tres veces o cerrándose como éxito sin que la consola lo explique.

## Contexto

`CuadraIngesta` es el robot desatendido de entrada de wires/Cuadra: se dispara por horario en Orchestrator, lee Gmail, baja cada adjunto XML o PDF, crea un elemento de cola por adjunto con su plazo y llama a `POST /ingest` para que wires corra las reglas R1–R8 y persista el documento (`rpa/uipath/CuadraIngesta/README.md:11-23,37-50`; `docs/wires/adr/0006-uipath-ingesta-mcp-reproceso.md`). La ingesta va por disparador de horario justamente para no gastar las 50 llamadas diarias del MCP de UiPath (informe 23).

UiPath organiza las excepciones de un proceso transaccional en dos clases, y esa distinción no es cosmética: decide si Orchestrator reintenta o no.

- **Business Exception:** el dato o la regla de negocio falló; reintentar no puede cambiar el resultado. El elemento queda `Failed` (business) y **no se reintenta**, sin importar `MaxRetry`.
- **Application/System Exception:** falló un componente técnico (aplicación, red, servicio); sí puede resolverse reintentando. Si la cola tiene **Auto Retry = Yes**, Orchestrator reintenta el elemento hasta `MaxRetry`; después queda `Failed` (application) y necesita una persona.

La documentación oficial de UiPath lo dice así: *"If the Set Transaction Status activity fails the transaction with an Application Exception and the Auto Retry option in the Create Queue page is set to Yes … the queue item is retried. By default, Orchestrator does not retry transactions which are failed due to Business Exceptions"* ([Business Exception Vs Application Exception](https://docs.uipath.com/orchestrator/standalone/2023.4/user-guide/business-exception-vs-application-exception)). El estado del elemento lo fija `Set Transaction Status` con `ErrorType = Business | Application` ([Set Transaction Status](https://docs.uipath.com/activities/other/latest/workflow/set-transaction-status)). Los estados posibles de un elemento son `New`, `In Progress`, `Failed`, `Successful`, `Retried`, `Abandoned` (tras ~24 h en progreso) y `Deleted` ([Queue Item Statuses](https://docs.uipath.com/orchestrator/automation-cloud/latest/user-guide/queue-item-statuses)).

Un detalle que suele perderse: **Business Exception no es "éxito"**. El elemento igual queda `Failed`; lo que no hace es reintentarse. Si la bandeja de excepciones del producto es la consola de wires, marcar como `Failed` en Orchestrator todo lo que una persona va a mirar en la consola duplica la bandeja y ensucia el tablero.

En el repo, la pieza que decide es `IngestService.ingest()` (`packages/wires-core/src/ingest.ts`), en proceso: recibe `{ tenantId, xml, fuente?, uipathQueueItemId?, artifactRef? }` y devuelve `{ estado, documentId, clave, reglas, securityFlags, motivo? }`. La capa HTTP no existe: `apps/wires-console/src/server.ts:27-66` solo enruta `GET /`, `GET /api/documents`, `GET /api/audit`, `POST /api/proposals/:id/decision` y `POST /api/proposals/:id/edit`. El único "contrato" de `/ingest` es el resumen del README del robot (`CuadraIngesta/README.md:52-58`), que es una suposición del robot, no una especificación de wires (ya lo señaló el informe 36 §9).

Este informe no repite el armado del proyecto REFramework (informe 36), la observabilidad completa (informe 32), las claves de idempotencia (informe 30) ni el endurecimiento XXE (informe 13): los cruza solo donde tocan la clasificación de excepciones.

## Hallazgos

### H1 · El mapeo HTTP que hay que clasificar todavía no existe en wires

- `IngestService` es una llamada en proceso; no hay ruta `POST /ingest`, ni autenticación, ni cuerpo HTTP, ni límite de tamaño, ni timeout (`apps/wires-console/src/server.ts:27-66`; `packages/wires-core/src/ingest.ts:17-23`).
- El README del robot asume `2xx`, `4xx`, `409`, `429` y `5xx` (`CuadraIngesta/README.md:47-49,52-58`), pero eso es diseño del robot. wires no lo acordó ni lo implementó.
- Por lo tanto, la tabla de códigos de este informe es una **propuesta de contrato**, no una descripción de comportamiento existente.

### H2 · `IngestService` no devuelve un resultado clasificable por sí solo

El campo `estado` mezcla resultados que UiPath necesita separar:

| Situación | `estado` | `documentId` | `motivo` | ¿Distingue negocio de sistema? |
| --- | --- | --- | --- | --- |
| XXE, XML mal formado, 4.3, no factura, demasiado grande | `ARCHIVADO` | `null` | `ERR_*` de `XmlIngestError` | No |
| Receptor ajeno (R3) | `ARCHIVADO` | uuid | ausente | No: mismo estado que el parse error |
| Clave ya registrada (R4) | `DUPLICADO` | uuid del documento viejo | `DUPLICATE_CLAVE` | Parcial: es una respuesta, no un estado persistido |
| Reglas bloqueantes (en la práctica R2, R5, R6, R7, R8) | `EXCEPCION` | uuid | ausente | No: todo va al mismo estado |
| Todas las reglas pasan | `EN_REVISION` | uuid | ausente | Sí |

Evidencia: `packages/wires-core/src/ingest.ts:52-78` (parse error → `ARCHIVADO`), `:80-101` (duplicado), `:111-124` (`R3` → `ARCHIVADO`; `R4` → `DUPLICADO`; resto bloqueante → `EXCEPCION`), `:152` (guardado). Además, el vocabulario de estados no coincide entre TypeScript y SQL: `ports.ts:65-73` tiene `EJECUTADO`/`ERROR` y el `CHECK` de `001_init.sql:66-79` tiene `PROPUESTO`/`EJECUTANDO`/`REGISTRADO`/`RECHAZADO`/`VENCIDO` sin `EJECUTADO`/`ERROR` (informe 32 H-A5; informe 34 F2). Un cierre de cola que dependa de `estado` queda parado sobre un contrato inestable.

Consecuencia: la capa HTTP debe mapear sobre `(estado, motivo, documentId, reglas)` y aun así no puede saber si un `EXCEPCION` por R6 fue una regla de negocio o una caída de Hacienda.

### H3 · La clasificación oficial de UiPath: solo se reintenta la excepción de aplicación

Lo que dicen las fuentes oficiales, y que conviene fijar como invariante:

1. **Business Exception: nunca se reintenta.** No importa `MaxRetry`; Orchestrator no reintenta las transacciones fallidas por business exception ([Business Exception Vs Application Exception](https://docs.uipath.com/orchestrator/standalone/2023.4/user-guide/business-exception-vs-application-exception)).
2. **Application Exception: se reintenta solo si Auto Retry = Yes**, hasta `MaxRetry` ([Set Transaction Status](https://docs.uipath.com/activities/other/latest/workflow/set-transaction-status)).
3. **El tipo lo declara el robot**, no el código HTTP: el robot traduce la respuesta a `ErrorType = Business` o `Application` al llamar `Set Transaction Status`.
4. **La cola no es la bandeja de excepciones del negocio.** `Failed` (business) y `Failed` (application) se ven igual en el tablero de Orchestrator; lo que cambia es si se reintenta.
5. **`Abandoned`** aparece cuando el elemento quedó `In Progress` ~24 h sin que nadie lo cierre. Un robot que se cae a mitad de la transacción no deja `Failed`: deja `Abandoned` (o `In Progress` hasta que Orchestrator lo marque).
6. **REFramework agrega su propia capa interna** (`RetryCurrentTransaction` + `MaxRetryNumber` de `Config.xlsx`), además de la cola. Las dos capas se multiplican (informe 36 §6).

### H4 · El mapeo que hoy asume el README es demasiado grueso y tiene huecos

El README del robot documenta este mapeo (`CuadraIngesta/README.md:47-49,60-71`):

| Respuesta asumida | Tipo | ¿Reintenta? |
| --- | --- | --- |
| `2xx` | Éxito | No |
| `4xx` de regla rota (R1–R8), XML inválido o `409` duplicado | Negocio | No |
| `429`, `5xx`, timeout o fallo de Gmail/red | Sistema | Sí, máximo 3 |
| Token o credencial vencida | Sistema | Sí, pero requiere intervención |

Huecos concretos:

- **`4xx` no es sinónimo de negocio.** Un `401/403` (token vencido), un `404` (URL o tenant mal configurado) o un `400` (cuerpo mal armado por el robot) son problemas técnicos o de configuración, no del documento. Marcarlos como negocio cierra el correo como procesado y pierde la factura.
- **Un `2xx` puede traer `EXCEPCION` o `DUPLICADO`**, y el README lo cierra como éxito. Eso puede ser lo correcto (ver H10) o puede esconder una regla rota, según qué se decida.
- **`409` tiene dos significados**: reintento del mismo elemento tras un timeout, o llegada distinta de la misma clave. No deberían cerrarse igual.
- **`408`, `425`, `413`, `415`, `3xx`** no están clasificados.
- **`429` sin `Retry-After`** no dice cuánto esperar; reintentar en el mismo job es martillear.
- **Token vencido no se arregla reintentando tres veces**: hay que refrescar la credencial y, si no se puede, fallar rápido.

### H5 · Reintentar un caso determinista no lo reintenta: lo convierte en duplicado

Como `IngestService` guarda el documento antes de devolver `EXCEPCION` o `ARCHIVADO` (R3), un segundo intento del mismo archivo ya no vuelve a evaluar R3/R2/R5: el prechequeo `findByClave` encuentra la fila y devuelve `DUPLICADO` (`packages/wires-core/src/ingest.ts:80-101,152`). Es decir, si un caso de negocio se clasifica por error como sistema y se reintenta:

- no obtiene una segunda oportunidad: obtiene un "duplicado" engañoso;
- deja otro evento de auditoría (`EXCEPTION_RAISED` con R4) sin relación aparente con el primero;
- si además se marca el correo como procesado al segundo intento, el operador ve "duplicado" cuando en realidad había una firma inválida.

Peor: un XML corregido con la misma clave también queda bloqueado como duplicado, aunque el primero esté `ARCHIVADO` o `EXCEPCION` (informe 30 H4). Reintentar no solo es inútil: contamina la evidencia.

### H6 · XXE: no se reintenta jamás, y hoy se cierra como `ARCHIVADO` sin rastro

- El rechazo es `ERR_SEC_XXE_REJECTED`, producido por `assertSafeXml` antes de parsear (`packages/wires-core/src/xml/safe-parse.ts:12,41-54`); `IngestService` lo captura y devuelve `ARCHIVADO` con `documentId: null` (`ingest.ts:52-78`; prueba en `tests/ingest.test.ts:59-68`).
- Es determinista: el mismo archivo hostil va a fallar siempre. Reintentarlo tres veces es gastar intentos y volver a procesar el mismo contenido malicioso.
- El riesgo de tratarlo como `ARCHIVADO`/éxito es de visibilidad: si el HTTP lo mapea a `200`, el robot lo cierra `Successful`, marca el correo como procesado y en Orchestrator no queda nada. La consola tampoco lo ve si no se emite el evento con el id de cola y el hash (informe 32 H-A2).
- Lo correcto es un `4xx` de rechazo (propuesta: `422`), con código propio de seguridad, `reintentable: false`, evento de auditoría y etiqueta en el correo. El informe 13 ya lo pide: "no reintentable (excepción de negocio/seguridad), con evento de auditoría y cierre del elemento de cola; si se trata como excepción de sistema, Orchestrator lo reintenta tres veces con el mismo archivo hostil" (`13-xxe-hardening.md`, riesgo 6 y P4).

### H7 · Receptor ajeno (R3): negocio determinista, se archiva y no se responde

- R3 compara la cédula normalizada del receptor con la de la pyme (`packages/wires-core/src/rules/r3-receptor.ts:5-21`); si no coincide, `IngestService` guarda el documento como `ARCHIVADO` (`ingest.ts:111-117`).
- El runbook es explícito: se archiva, no se responde a Hacienda y una persona confirma (`docs/wires/runbook.md:33-36`).
- Reintentar no puede cambiar la cédula del XML. Si la cédula es de una sucursal legítima, el problema es de configuración del tenant, y se corrige ahí, no consumiendo reintentos.
- Debe clasificarse como negocio/no reintentable. Si se reintenta, el segundo intento devuelve `DUPLICADO` (H5) y el operador pierde la pista del receptor ajeno.

### H8 · Clave duplicada (R4/`409`): no se reintenta nunca; el debate es si "negocio" o "éxito"

- El índice `UNIQUE (tenant_id, clave)` (`001_init.sql:84-85`) y el prechequeo (`ingest.ts:80-101`) hacen que un duplicado sea determinista. Reintentar no lo va a desbloquear.
- El README y el runbook lo ponen como negocio (`CuadraIngesta/README.md:48,65`; `runbook.md:38-41`), pero el runbook también dice "no hace nada, se marca duplicado y se cierra" y "quién actúa: nadie". El informe 36 §7 argumenta que un `BusinessException` de duplicado solo ensucia la bandeja y propone cerrarlo `Successful` con `Output { estado: "DUPLICADO" }`.
- Mi posición: **el invariante es cero reintentos, no el color del elemento**. Si se cierra como `Successful`, la cola queda limpia; si se cierra como `Business`, aparece en revisión alguien que no tiene nada que revisar. Recomiendo `Successful` con output, y reservar `Business` para documentos rechazados de verdad (H10).
- Hay una carrera: si dos ingestas pasan el prechequeo a la vez, la segunda viola el índice único en `saveDocument` (`ingest.ts:152`) y hoy sale como `500` → excepción de sistema → reintento. Debe traducirse a `DUPLICADO`, nunca a `5xx` (informe 30 H5/H8).

### H9 · "Máximo 3 reintentos" está indefinido: tres intentos o tres reintentos, y sobre cuántas capas

Las fuentes dicen cosas distintas:

| Fuente | Qué dice | Efecto práctico |
| --- | --- | --- |
| `CuadraIngesta/README.md:21` | Cola con `MaxRetry = 3` | En Orchestrator `MaxRetry` es la cantidad de **reintentos**: 1 intento inicial + 3 reintentos = hasta 4 llamadas a `/ingest` (semántica no verificada en un tenant) |
| `CuadraIngesta/README.md:49` / `spec-bot-rpa.md:244` | "Orchestrator reintenta hasta 3 veces" | Ambiguo: ¿3 intentos o 3 reintentos? |
| `docs/wires/runbook.md:95` | "máximo 3" | Igual de ambiguo |
| `docs/wires/runbook.md:114-116` | "Dos intentos fallidos por la misma causa: detener" | Corta antes que la cola, si se aplica a los reintentos automáticos |
| REFramework (`Config.xlsx`, `RetryCurrentTransaction`) | Su propio `MaxRetryNumber` | Si también vale 3, se multiplica (informe 36 §6) |

Recomendación: una sola capa activa (la cola), `MaxRetryNumber` interno en 0 (o 1 como mucho para lecturas idempotentes), y escribir en el README y en el runbook qué significa el número: "1 intento + 3 reintentos" o "3 intentos en total". Además:

- **429:** no reintentar inmediatamente; respetar `Retry-After`, posponer el elemento (`Postpone`) y dejar que la próxima corrida lo tome.
- **Token/credencial vencida:** fallar rápido en `Init`, sin consumir un elemento de cola ni quemar los 3 intentos.
- **Timeout HTTP:** debe cubrir el peor caso de `/ingest`, que puede incluir llamadas a Hacienda dentro de R6/R7.
- El reintento corre en otro job: el adjunto temporal puede no existir. `Process` debe poder volver a bajarlo con `gmailMessageId` + nombre (informe 36 §5).

### H10 · Hay dos "cierres" incompatibles del mismo elemento de cola

- El README del robot cierra el elemento inmediatamente después de `/ingest` (`CuadraIngesta/README.md:45-50`).
- El runbook dice que se cierra como exitoso **solo** cuando el puente leyó el resultado `OK` y la fila quedó escrita en el libro (`docs/wires/runbook.md:108-112`), y el diagrama del proceso lo confirma (`docs/wires/proceso.md:38`; `spec-bot-rpa.md:98`).
- No puede ser el mismo elemento: entre `/ingest` y la escritura en el libro pasan la propuesta, la aprobación humana, Hacienda y Power Automate, normalmente días. Un elemento que se queda `In Progress` todo ese tiempo termina `Abandoned` a las ~24 h, y no hay robot vivo que lo mantenga.

Recomendación: **son dos ciclos de vida distintos**. El elemento de la cola de ingesta se cierra cuando `/ingest` dio un resultado definitivo; el ciclo de vida de la factura (propuesta → aprobación → Hacienda → PAD → libro) lo lleva wires con sus estados, eventos y la consola. Si se quiere ver el final en Orchestrator, que sea otro elemento u otra cola escrita por el puente, no el de ingesta. Mezclarlos hace que ni la cola ni la consola reflejen la verdad.

### H11 · Lo que se registra hoy no alcanza para que la consola explique

- El evento de ingesta fallida (`DOCUMENT_RECEIVED` con `documentId: null`) no lleva `uipathQueueItemId`, ni hash del XML, ni clave, ni id del correo (`ingest.ts:57-69`; informe 32 H-A2). Cada reintento agrega otro evento huérfano indistinguible.
- El evento de duplicado apunta al documento viejo, no a la nueva llegada (`ingest.ts:82-90`; informe 32 H-A3).
- `QUEUE_CLOSED` está en el catálogo SQL (`001_init.sql:229-241`) pero **ningún código lo emite** (informe 32, tabla A; informe 34 G1).
- `RULE_EVALUATED` tampoco se emite: las reglas solo aparecen resumidas dentro de `DOCUMENT_RECEIVED`.
- La consola no tiene vista "¿Por qué?" por factura; `GET /api/audit` devuelve todo (`apps/wires-console/src/server.ts:44-50`; informe 32 H-B3).
- `exception.explain` existe en MCP y escribe `EXCEPTION_RAISED` con actor `AGENT` (`apps/wires-mcp/src/tools.ts:230-244`), pero el bucle del agente solo lo llama cuando hay reglas en rojo (`apps/wires-agent/src/agent.ts:72-75`). Para una excepción de sistema de UiPath no hay agente en el camino: la explicación tiene que venir del robot y de wires.
- Orchestrator es una caja negra desde wires: el único vínculo es `wires_documents.uipath_queue_item_id` y su índice (`001_init.sql:63,92-94`; informe 32 H-C4), y hoy solo se guarda en el camino exitoso (`ingest.ts:144`), no en el rechazo de parseo ni en el duplicado.

### H12 · El reintento no es idempotente de punta a punta

- Un `5xx` o un timeout después de que wires ya guardó el documento produce un reintento sobre el mismo trabajo. El prechequeo devuelve `DUPLICADO`, pero no hay un recibo de llegada que devuelva el **mismo resultado** de la primera llamada (informe 30 P1).
- `uipath_queue_item_id` no es único en `wires_documents` (informe 30 H9): el mismo elemento puede quedar asociado a dos documentos.
- Un reintento y una llegada nueva del mismo correo son indistinguibles. Sin `Idempotency-Key` (por elemento de cola) y un recibo persistido, la clasificación de la segunda respuesta no puede ser correcta.

## Riesgos

| # | Riesgo | Impacto | Señal temprana |
| --- | --- | --- | --- |
| 1 | Reintentar XXE, R3 o R4 | Alto: 3 llamadas extra por adjunto, ruido de auditoría y, si el segundo intento se cierra mal, el archivo hostil vuelve a procesarse | Mismo `xmlSha256` en varios intentos; eventos `EXCEPTION_RAISED` R4 encadenados |
| 2 | Tratar todo `4xx` como negocio | Alto: token vencido o URL mala se cierran como "excepción de negocio" y el correo se marca procesado; factura perdida | `Failed (business)` con motivo de auth/config |
| 3 | Tratar todo `5xx` como sistema después de un commit parcial | Alto: duplicado o cierre engañoso; el índice único aparece como `500` | `500` con clave ya existente; reintentos del mismo elemento |
| 4 | Doble capa de reintentos (REFramework × cola) | Alto: hasta 16 intentos por adjunto (informe 36 §6), más carga y más cuota si se encadena el reproceso | Varias filas por `queueItemId` en logs |
| 5 | `429` sin `Retry-After`/espera | Medio-alto: martilleo, bloqueo más largo, cuota MCP si el reproceso se dispara | Ráfaga de `429` seguidos |
| 6 | Cerrar un rechazo de seguridad como éxito | Medio-alto: invisible en Orchestrator y en la consola si no se emite evento | Correo `Procesado` sin documento |
| 7 | Dejar el elemento `In Progress` hasta que PAD escriba | Alto: `Abandoned` a las ~24 h, o cierre manual sin evidencia (prohibido por el runbook) | Elementos viejos en progreso; cierres sin archivo de resultado |
| 8 | Marcar el correo leído en el momento equivocado | Alto: pérdida del correo o reproceso infinito | Correos no leídos reprocesados; o facturas que nunca entran |
| 9 | Sin correlación `queueItemId` → `documentId` | Medio: la consola no puede explicar; eventos huérfanos por reintento | Varios `DOCUMENT_RECEIVED` con `documentId: null` sin vínculo |
| 10 | Meter el XML o el correo en `SpecificContent`/`Output` | Medio: `403 Payload Too Large` (el límite verificado para Specific Data es 256.000 caracteres o 512.000 bytes) y elemento trabado | Elemento que no se puede agregar/cerrar |
| 11 | Vocabulario de estados inconsistente entre TS y SQL | Medio: el robot cierra según un estado que la base no puede persistir | `EJECUTADO`/`ERROR` contra el `CHECK` de la migración (informe 34 R-A) |
| 12 | "3" ambiguo | Medio: la operación cree que hay 3 intentos cuando hay 4, o al revés | Diferencias entre lo documentado y lo observado en Orchestrator |

## Propuestas

### P0 · Congelar el contrato HTTP de `/ingest` antes de M2

Una tabla única, escrita en `rpa/uipath/CuadraIngesta/README.md` y en el futuro ADR/OpenAPI de `/ingest`. El robot clasifica por el cuerpo (`resultado` y `reintentable`), no solo por el status; el status es el transporte.

| HTTP | `error` estable | Causa | Clasificación | ¿Reintenta? | Cierre en UiPath |
| --- | --- | --- | --- | --- | --- |
| `200` | `OK` | Documento persistido: `EN_REVISION` | Éxito | No | `Successful` · `{estado:"EN_REVISION"}` |
| `200` | `OK` | Documento persistido: `EXCEPCION` por regla bloqueante (R1, R2, R5–R8; R3 y R4 tienen su fila) | Éxito | No | `Successful` · `{estado:"EXCEPCION", reglas:[…]}` |
| `200` | `OK` | `ARCHIVADO` por R3 (receptor ajeno) | Éxito | No | `Successful` · `{estado:"ARCHIVADO", motivo:"R3"}` |
| `200` | `DUPLICATE_CLAVE` | Clave ya registrada (misma llegada o distinta) | Éxito | No | `Successful` · `{estado:"DUPLICADO", documentId}` |
| `409` | `DUPLICATE_CLAVE` | Variante si se mantiene el `409` del README | Éxito (o Negocio) | **No** | `Successful`/`Business`, **nunca** `Application` |
| `413` | `XML_TOO_LARGE` | Supera el límite | Negocio | No | `Business` |
| `415` | `UNSUPPORTED_MEDIA` | PDF u otro tipo no soportado | Negocio | No | `Business` |
| `422` | `SEC_XXE_REJECTED` | `DOCTYPE`/`ENTITY` | Negocio (seguridad) | **No** | `Business` · etiqueta de rechazo |
| `422` | `XML_MALFORMED` | XML inválido | Negocio | No | `Business` |
| `422` | `XML_NOT_INVOICE` | `MensajeHacienda` u otra raíz | Negocio | No | `Business` |
| `422` | `XML_INVALID_SCHEMA` | 4.3, namespace ausente, clave inválida | Negocio | No | `Business` |
| `400` | `REQUEST_INVALID` | Faltan tenant/archivo; JSON mal armado | Sistema (config) | No hasta corregir | `Application`; correo sin marcar |
| `401`/`403` | `AUTH_FAILED` | Token vencido o sin permiso | Sistema | Refrescar y **un** intento; si no, fallar rápido | `Application`; correo sin marcar |
| `404` | `NOT_FOUND` | URL/tenant mal configurado | Sistema (config) | No hasta corregir | `Application` |
| `408` | `REQUEST_TIMEOUT` | Timeout del servidor | Sistema | Sí | `Application` |
| `425` | `TOO_EARLY` | Todavía no | Sistema | Sí | `Application` |
| `429` | `RATE_LIMITED` | Límite | Sistema | Sí, con `Retry-After` | `Application` + `Postpone` |
| `500` | `INTERNAL` | Fallo de wires/DB | Sistema | Sí | `Application` |
| `502`/`503`/`504` | `UNAVAILABLE` | Caída, red, DB | Sistema | Sí | `Application` |
| `3xx` | `UNEXPECTED_REDIRECT` | URL mal | Sistema (config) | No | `Application` |
| sin respuesta | `NETWORK_ERROR`/`TIMEOUT` | DNS, TLS, red | Sistema | Sí | `Application` |

Reglas de fallback:

- Un `2xx` con cuerpo ilegible: **Sistema** (no se sabe si se persistió) → reintento; la idempotencia (P6) evita el duplicado.
- Un `4xx` desconocido: **Negocio** (no reintentar), salvo `408`, `425` y `429`.
- Un `5xx` desconocido: **Sistema**.
- El cuerpo manda sobre el status solo cuando trae `resultado`/`reintentable` válidos; si no, manda la tabla.

Cuerpo mínimo (ejemplo de rechazo):

```json
{
  "resultado": "RECHAZADO",
  "error": "SEC_XXE_REJECTED",
  "reintentable": false,
  "documentId": null,
  "estado": null,
  "motivo": "ERR_SEC_XXE_REJECTED",
  "reglas": [],
  "ingestAttemptId": "…"
}
```

Ejemplo de éxito con regla rota:

```json
{
  "resultado": "PROCESADO",
  "error": null,
  "reintentable": false,
  "documentId": "0d5e…",
  "estado": "EXCEPCION",
  "motivo": "R2",
  "reglas": [{ "regla": "R2", "ok": false, "detalle": "firma inválida" }],
  "ingestAttemptId": "…"
}
```

Ejemplo de error de sistema:

```json
{
  "resultado": "ERROR",
  "error": "HACIENDA_UNAVAILABLE",
  "reintentable": true,
  "retryAfterSeconds": 600,
  "documentId": null,
  "ingestAttemptId": "…"
}
```

### P0 · Un solo procedimiento de cierre en el robot

```text
1. SetTransactionProgress("POST /ingest · intento N")
2. POST /ingest con Idempotency-Key = <queueItemId> y X-Correlation-Id
3. Leer status + cuerpo. Si el cuerpo no trae resultado/reintentable, usar la tabla de P0.
4. Si resultado = PROCESADO:
     Set Transaction Status: Successful
     Output: { documentId, estado, motivo, httpStatus, intento, ingestAttemptId }
     Etiquetar el correo como procesado.
5. Si resultado = RECHAZADO:
     Set Transaction Status: Failed, ErrorType = Business,
       Reason = <error>, Details = <motivo + reglas>
     Output con lo mismo.
     Etiquetar el correo como rechazado (no borrarlo).
6. Si resultado = ERROR:
     Set Transaction Status: Failed, ErrorType = Application,
       Reason = <error>, Details = <httpStatus + intento>
     NO marcar el correo como procesado.
     Si viene Retry-After, Postpone = ahora + Retry-After.
```

Principio: **el elemento de cola mide si wires tomó posesión del documento, no el destino final de la factura.** Si wires lo tomó (cualquier `2xx`, incluido `EXCEPCION`/`ARCHIVADO`/`DUPLICADO`), el ítem de ingesta terminó y la persona trabaja en la consola. Si lo rechazó definitivamente, es negocio. Si el sistema no pudo, es aplicación y se reintenta.

Alternativa consciente: si el equipo prefiere que todo lo que no sea camino feliz quede `Failed (Business)` para verlo en Orchestrator, es válido, pero entonces la consola y Orchestrator comparten bandeja y hay que aceptar el ruido. Lo que no es aceptable es que un caso de negocio se cierre como `Application` y se reintente.

### P0 · Política de reintentos única y contada

1. Una sola capa: cola con `MaxRetry = 3`; REFramework `MaxRetryNumber = 0` (o 1 solo para lecturas idempotentes). Si se quiere "3 intentos en total", configurar `MaxRetry = 2` y decirlo.
2. Solo se reintentan `408`, `425`, `429`, `5xx`, timeout y error de red. Nunca un `4xx` distinto de esos.
3. `429`: `Postpone` por `Retry-After` (con tope y jitter) y excepción de sistema; no reintentar en el mismo job.
4. Credencial/token/URL/tenant: fallar en `Init` antes de consumir el elemento, con mensaje claro. No se arregla reintentando.
5. Timeout del cliente HTTP mayor al peor caso de `/ingest` (que puede incluir Hacienda por R6/R7).
6. Tras agotar los reintentos, el elemento queda `Failed (Application)` y se escala a una persona; no se cierra a mano como exitoso.
7. El runbook debe aclarar si "dos intentos fallidos" se refiere a los reintentos automáticos o a los reprocesos manuales por `WiresReprocesar`; hoy compite con "máximo 3".

### P0 · Lista de "nunca reintentar" como invariante

No se reintenta, aunque el código HTTP sea dudoso:

- **XXE** (`DOCTYPE`/`ENTITY`, `ERR_SEC_XXE_REJECTED`).
- **Receptor ajeno** (R3).
- **Clave duplicada** (R4 / `409` / `DUPLICADO`).
- Firma inválida (R2), XML mal formado, estructura 4.3, raíz que no es factura, archivo demasiado grande, tipo no soportado.
- `401/403/404/400` de petición o configuración, hasta que alguien corrija la causa.
- `3xx`.
- Cualquier respuesta con `reintentable: false`.

Por qué: son deterministas (el mismo archivo da lo mismo), el reintento no los arregla, consume intentos y contamina la auditoría. Qué hacer en su lugar: cerrar con motivo, etiquetar el correo, avisar a la persona o al proveedor y, si aplica, pedir un archivo corregido.

### P1 · Qué se registra para que la consola explique

**En el robot (Orchestrator Log Fields, estructurados, sin secretos):**

| Campo | Ejemplo | Para qué |
| --- | --- | --- |
| `evento` | `INGEST_RESPONSE` | Agrupar |
| `correlationId` | uuid | Unir robot ↔ wires |
| `queueItemId` | uuid | Unir con el documento |
| `reference` | clave o `gmailId/adjunto` | Rastrear |
| `gmailMessageId` | enmascarado/hash | Rastrear el correo sin PII |
| `adjuntoNombre` / `xmlSha256` | `FE-0001.xml` / 64 hex | Integridad |
| `intento` / `maxRetry` | 1 / 3 | Reintentos |
| `httpStatus` / `error` / `reintentable` | 422 / `SEC_XXE_REJECTED` / false | Clasificar |
| `estado` / `motivo` / `reglas` | `EXCEPCION` / `R2` / `R2:false` | Explicar |
| `documentId` | uuid | Enlace |
| `retryAfterSeconds` | 600 | Espera |
| `duracionMs` | 1234 | Latencia |

Nunca: token, XML completo, cuerpo del correo, PII sin redactar. La clave se enmascara o se hashea según la política de datos (informe 32 H-D1).

**En wires (auditoría encadenada):**

- `DOCUMENT_RECEIVED` en **toda** llegada, incluido el rechazo de parseo: `queueItemId`, `xmlSha256`, `ingestAttemptId`, `motivo`, `securityFlags`. Hoy el camino de rechazo no lleva nada de eso (`ingest.ts:57-69`).
- `EXCEPTION_RAISED` con `tipo: NEGOCIO | SISTEMA`, `regla`, `motivo`, `documentId`, `queueItemId`, `ingestAttemptId`. En duplicado, referenciar la llegada nueva además del documento viejo.
- `QUEUE_CLOSED` (ya está en el catálogo SQL, nunca se emite): `{ queueItemId, resultado: SUCCESS | BUSINESS | SYSTEM, motivo, httpStatus, intento, documentId }`, actor `ROBOT`.
- `RULE_EVALUATED` por regla, para no depender del resumen.
- Persistir `uipath_queue_item_id` también en rechazos y duplicados, no solo en el éxito (`ingest.ts:144`).

**En la consola:**

- Bandeja de excepciones agrupada por llegada/documento con: clase (negocio/sistema), motivo, regla, intentos, último HTTP, ¿reintentable?, plazo y enlace al elemento de Orchestrator.
- Vista "¿Por qué?": `DOCUMENT_RECEIVED` → `RULE_EVALUATED` → `EXCEPTION_RAISED` → `PROPOSAL_CREATED` → `APPROVAL_*` → `QUEUE_CLOSED`, con actor y hora.
- Mostrar la explicación del agente como "explicación del agente" y el motivo determinista como "resultado del sistema": no son lo mismo.

### P1 · Idempotencia de la llegada

- `Idempotency-Key: <queueItemId>` (no por intento) y recibo persistido por `(tenant, fuente, messageId, attachmentId/hash)` (informe 30 P1). Un reintento devuelve el mismo resultado, sin volver a correr reglas ni emitir otro evento.
- Distinguir en la respuesta "misma llegada reintentada" de "otra llegada con la misma clave": la primera es éxito/duplicado; la segunda también es duplicado pero con otro `ingestAttemptId`.
- Hacer único `uipath_queue_item_id` o eliminarlo si no se va a poblar (informe 30 H9).
- Traducir la violación `23505` del índice único a `DUPLICADO`, nunca a `500` (informe 30 H5).

### P2 · Pruebas

- **Test Cases de Studio** con un `/ingest` falso: `200 EN_REVISION`, `200 EXCEPCION`, `409`, `422 SEC_XXE_REJECTED`, `422 R3`, `500` tres veces y después `200`, `429` con `Retry-After`, timeout.
- Aserciones: una excepción de negocio no vuelve a llamar a `/ingest`; una de sistema se reintenta exactamente 3 veces (o las que se definan); el correo se marca procesado solo en el cierre definitivo; el `Output` queda completo; no se loguea XML ni token.
- **Integración en wires** (cuando exista `/ingest`): una prueba por fila de la tabla de P0, más `2xx` con cuerpo ilegible, `4xx` desconocido y `5xx` desconocido.
- Actualizar `docs/wires/runbook.md` con la tabla de clasificación y la de "nunca reintentar", y `rpa/uipath/CuadraIngesta/README.md` con el contrato.

### Invariantes que deberían quedar escritos

1. Un adjunto = un elemento de cola = una llegada; el XML nunca viaja en la cola.
2. Una excepción de negocio nunca se reintenta; una de sistema se reintenta como máximo 3 veces en una sola capa.
3. XXE, R3, R4 y todo `reintentable: false` cierran sin reintento.
4. El correo se marca procesado solo con un cierre definitivo (`Successful` o `Business`), nunca tras una excepción de sistema pendiente.
5. `Successful` si wires tomó posesión del documento (o ya lo conocía); `Business` si lo rechazó definitivamente; `Application` si el sistema no pudo.
6. Todo cierre deja `Output` con `documentId`, `estado`, `motivo`, `httpStatus`, `error`, `intento` e `ingestAttemptId`.
7. La consola es la bandeja de excepciones de negocio; Orchestrator es la de fallos técnicos.
8. Nada de secretos, XML completo ni correo en logs, `SpecificContent` u `Output`.

## Qué no verifiqué

- **No corrí el robot**: no hay UiPath Studio, `Main.xaml`, Orchestrator ni tenant en esta máquina. Todo lo que digo del comportamiento de REFramework y de la cola viene de la documentación oficial consultada y del README del repo, no de una observación.
- **La semántica exacta de `Max # of retries`**: no la verifiqué en un tenant. La documentación confirma que solo se reintentan application exceptions con Auto Retry, pero no conté intentos reales.
- **El tope de `Output`**: verifiqué el límite de Specific Data (256.000 caracteres / 512.000 bytes), no el de Output.
- **El límite de longitud de `Reference`**: el informe 36 menciona ~128 caracteres de memoria; no lo verifiqué en este tenant.
- **`Set Transaction Status` en ejecución**: solo leí su documentación; no observé `ErrorType = Business` vs `Application` en Orchestrator.
- **Si Orchestrator reusa el mismo elemento o crea uno nuevo al reintentar**: la doc habla de un elemento previo que falló y del estado `Retried`; no lo verifiqué en un tenant.
- **El contrato `/ingest`**: no existe; la tabla de códigos de este informe es una propuesta. No probé ningún código HTTP real.
- **El conector de Gmail / GSuite.Activities**: fuera de este informe; no verificado.
- **No corrí la suite del repo** ni ejecuté nada de wires: no instalé dependencias y no toqué otros archivos. Este informe es el único artefacto escrito por esta tarea.
