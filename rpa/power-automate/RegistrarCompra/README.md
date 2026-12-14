# RegistrarCompra · Power Automate Desktop

El [puente TypeScript](../../../apps/wires-pad-bridge/src/registrar.ts) prepara la ejecución local atendida. El flujo debe crearse en PAD en la sesión Windows del operador. No se distribuye una exportación de escritorio.

## Invocación

`registrarCompra(runtime, item, { flowId, directory, dryRun: true })` toma el elemento del outbox ya respondido y una carpeta local privada. Exige aceptación fiscal, propuesta distinta de REJECT, fila y hash coincidentes y la misma aprobación vigente. En modo de prueba escribe la entrada y devuelve la URL sin abrir PAD. Para uso atendido omitir dryRun y conservar el diálogo de confirmación.

La [URL de ejecución de Microsoft](https://learn.microsoft.com/en-us/power-automate/desktop-flows/run-desktop-flows-url-shortcuts) usa `workflowId`, `runId` e `inputArguments` con JSON codificado. Declarar tres variables externas de texto en PAD.

| Variable | Validación |
| --- | --- |
| `proposalId` | ID exacto de la propuesta aprobada |
| `runId` | UUID nuevo por intento, compartido con los logs de PAD |
| `resultFile` | Ruta absoluta local bajo la raíz configurada, exactamente `<raíz>/<runId>/result.json` |

## Acciones de escritorio

1. Validar el directorio del intento contra la raíz privada configurada en PAD. Rechazar rutas UNC, enlaces y redirecciones. Leer `input.json` del mismo directorio como UTF-8 y convertir JSON a objeto personalizado.
2. Comparar `proposalId` y `runId` con las variables de entrada y comprobar que `contentHash` sea hexadecimal minúsculo de 64 caracteres. La propiedad `fila` contiene fecha, emisor, cedulaEmisor, clave, tipoDocumento, cuentaContable, subtotal, impuesto, total y moneda. No reconstruir importes.
3. Abrir una copia de prueba del libro con Excel. Buscar la clave como texto en la hoja Compras. Si existe la misma clave con otro hash, detener y conciliar. Si clave, propuesta y hash ya coinciden, verificar la fila y devolver éxito sin insertar de nuevo.
4. Escribir identificadores y texto externo como texto literal, sin evaluar fórmulas. Guardar también propuesta y hash. Guardar el libro, releer y comparar todas las columnas antes de cerrar.
5. Escribir JSON UTF-8 sin BOM en `result.tmp` y renombrarlo a `result.json`. Copiar los tres identificadores desde la entrada. En error usar `ok: false` y un código corto sin datos de la factura.

```json
{"ok":true,"runId":"<UUID del intento>","proposalId":"<ID de entrada>","contentHash":"<SHA-256 de entrada>","error":null}
```

El llamador espera el archivo y ejecuta `await attempt.readResult()`. Cerrar la cola únicamente si devuelve `ok === true`. Si hay cancelación, timeout, error o falta de coincidencia, conciliar el libro antes de relanzar. La apertura de la URL no acredita escritura. Proteger el directorio por ACL y retirar los archivos según la política de retención.
