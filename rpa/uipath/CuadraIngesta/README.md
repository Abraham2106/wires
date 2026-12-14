# CuadraIngesta · Gmail → Orchestrator → wires

El [adaptador Node.js 22](gmail.mjs) usa la API REST de Gmail. [project.json](project.json) es una plantilla Windows para Studio. El proyecto requiere crear `Main.xaml` desde REFramework y configurar la cola en el tenant antes de publicarlo. Las pruebas usan un transporte simulado.

## Conexión y permisos

1. Habilitar Gmail API en el proyecto de Google de la organización. Configurar OAuth de usuario para el buzón autorizado. Usar [scopes de Gmail](https://developers.google.com/workspace/gmail/api/auth/scopes) `https://www.googleapis.com/auth/gmail.readonly` para lectura y `https://www.googleapis.com/auth/gmail.modify` para etiquetar y quitar UNREAD. En modo de solo lectura omitir `ack`.
2. En Studio obtener el token vigente mediante la conexión OAuth autorizada o el proveedor de credenciales del robot. El adaptador consume un access token temporal y no lo renueva. Inyectar `WIRES_GMAIL_ACCESS_TOKEN` únicamente en el entorno del proceso hijo. No usar argumentos, logs ni campos de cola para secretos.
3. Crear etiquetas Facturas y Cuadra/Procesado. Guardar sus **IDs** como assets de texto. Configurar la cola `CuadraIngestaQueue` con referencias únicas y hasta tres reintentos de sistema. Programar el dispatcher por horario en Orchestrator.
4. Ejecutar la consola local y el robot en la misma máquina. La consola por defecto precarga ejemplos y simula verificaciones fiscales. Para almacenamiento persistente usar el [perfil PostgreSQL](../../../docs/wires/integraciones.md).

## Actividades en Studio

Usar Invoke Code con `System.Diagnostics.ProcessStartInfo`, `FileName` apuntando a Node, `WorkingDirectory` en esta carpeta y `UseShellExecute=False`. Agregar cada argumento con `ArgumentList.Add`, redirigir stdout y stderr, leer ambos asincrónicamente y esperar la salida. Deserializar stdout solo si el código es 0. No construir comandos de shell con datos del buzón.

| Fase | Argumentos de Node | Salida y transición |
| --- | --- | --- |
| Init / dispatcher | `gmail.mjs list <labelId>` | Recorre mensajes no leídos, páginas y partes MIME. Devuelve un array JSON. Por cada XML usar Add Queue Item con Reference = `reference` y SpecificContent = `messageId`, `partId`, `sha256`. Si `manual: true`, derivar a revisión manual. |
| Get Transaction Data | Get Transaction Item | Recuperar la referencia y el ID del elemento como texto. |
| Process Transaction | `gmail.mjs ingest <messageId> <reference> <queueItemId>` | Vuelve a descargar el adjunto, verifica la referencia y llama al [contrato local](../../../docs/wires/ingest.md). Devuelve `reference`, `estado`, `documentId` y `fallos`. |
| Cierre por mensaje | `gmail.mjs ack <messageId> <processedLabelId>` | Solo después de conciliar todos los adjuntos con estados definitivos. Añade la etiqueta y quita UNREAD mediante [messages.modify](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/modify). |

La referencia es SHA-256 de la serialización JSON UTF-8 del array `[messageId, partId, sha256]`. El último valor es el SHA-256 hexadecimal de los bytes originales. Si falta el ID MIME se usa attachmentId o root. Dos adjuntos homónimos conservan identidades distintas. Una referencia repetida requiere consultar el estado de la transacción existente. La deduplicación fiscal adicional usa tenant y clave.

## Errores

- Código 0 indica que el comando terminó. En ingesta, `EN_REVISION` es éxito, `DUPLICADO` requiere conciliación y `ARCHIVADO` o `EXCEPCION` son excepciones de negocio sin reintento.
- Código 2 requiere revisar permisos, argumentos, tamaño, referencia o contrato. No marcar el mensaje como procesado.
- Código 3 indica error transitorio de transporte, cuota o servicio. Usar System Exception con espera y límite de la cola. Si se agota, conservar el correo sin leer y avisar.
- Los adjuntos XML se procesan en memoria. Ni el XML ni los encabezados OAuth se devuelven a Studio. Los PDF sin XML quedan fuera de la automatización.
