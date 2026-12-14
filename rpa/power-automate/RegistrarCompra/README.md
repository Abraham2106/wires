# RegistrarCompra (flujo de escritorio de Power Automate)

Flujo **atendido** de Power Automate for desktop que corre en la computadora Windows de la pyme. Escribe en el libro de compras la fila que una persona ya aprobó y deja un archivo de resultado con `OK` o el error.

> **Estado:** documentación inicial. El flujo se arma en Power Automate for desktop; esta carpeta no incluye binarios.
>
> **Aviso:** nada de esto constituye certificación oficial del Ministerio de Hacienda de Costa Rica ni de Microsoft/Power Automate. Correr el flujo contra una copia del libro no valida nada fiscalmente.

## Qué hace

1. Recibe por argumento el **id de la propuesta aprobada**.
2. Lee el archivo de entrada con la fila aprobada (lo escribe `cuadra-pad-bridge`; nunca se edita a mano).
3. Verifica que el `propuestaId` y el `contentHash` del archivo coincidan con lo que recibió.
4. **Muestra el diálogo de confirmación de Power Automate**, que queda encendido a propósito: es el **segundo control humano** después de la aprobación en la consola. Si la persona cancela, no se escribe nada.
5. Abre el libro de compras, ubica la próxima fila libre y escribe los campos aprobados.
6. Guarda y cierra el libro.
7. Deja un **archivo de resultado** con `OK` o `ERROR` (más el mensaje y el id de corrida).

Corre solo en Windows y en modo atendido: el plan gratuito de Power Automate for desktop no permite dispararlo desde la nube ni ejecutarlo desatendido. Eso es una limitación asumida del diseño, no un pendiente.

## Argumentos

| Nombre | Dirección | Tipo | Obligatorio | Descripción |
| --- | --- | --- | --- | --- |
| `PropuestaId` | Entrada | Texto | Sí | Id de la propuesta aprobada. Es el único argumento que arma el puente. |
| `RutaEntrada` | Entrada | Texto | No | Ruta del JSON con la fila aprobada. Por defecto, `rpa/power-automate/out/inbox/<PropuestaId>.json`. |
| `RutaResultado` | Entrada | Texto | No | Ruta del JSON de resultado. Por defecto, `rpa/power-automate/out/results/<PropuestaId>.result.json`. |
| `RutaLibroCompras` | Entrada | Texto | No | Ruta del libro de compras (Excel o la aplicación que use la pyme). Se configura localmente. |

No se pasan credenciales, tokens ni datos personales por argumento. La URL y los argumentos quedan visibles en el historial de Windows, así que solo llevan identificadores.

## Cómo se lanza por URL

`cuadra-pad-bridge` (proceso local en Windows) arma y abre una URL con el esquema `ms-powerautomate:` después de que Hacienda sandbox aceptó el Mensaje Receptor y la aprobación es válida para el hash actual:

```text
ms-powerautomate:/console/flow/run?environmentId=<ENV>&flowId=<FLOW>&PropuestaId=<ID>
```

- Los valores se codifican con `encodeURIComponent` (o equivalente) y `<ID>` es el único dato de negocio.
- **Los nombres exactos de los parámetros los define Microsoft** en la documentación "Run desktop flows from a URL"; el puente los copia de ahí y no se fijan en este README.
- Power Automate pide confirmación para cada ejecución externa. El diálogo se deja encendido: si la persona cancela, el flujo no escribe y el resultado queda como `CANCELADO`.

## Archivo de entrada (fila aprobada)

Lo escribe el puente a partir de la propuesta aprobada. Ejemplo ilustrativo, sin datos reales:

```json
{
  "propuestaId": "prop_00000000-0000-0000-0000-000000000000",
  "contentHash": "<sha256 canónico de la propuesta>",
  "aprobadoPor": "<actor enmascarado>",
  "aprobadoEn": "2026-12-13T10:00:00-06:00",
  "fila": {
    "fecha": "2026-12-10",
    "emisor": "Proveedor Sintético S.A.",
    "cedulaEmisor": "0-000-000000",
    "clave": "5060...",
    "cuentaContable": "6-1-1-01-01",
    "cabys": "8411000000000",
    "subtotal": 10000,
    "iva": 1300,
    "total": 11300
  }
}
```

Reglas: el archivo se genera en la carpeta local `rpa/power-automate/out/` (ignorada por git), se sobrescribe por propuesta y no se versiona. Si el hash no coincide, el flujo aborta con `ERROR` y no escribe.

## Archivo de resultado

```json
{
  "propuestaId": "prop_00000000-0000-0000-0000-000000000000",
  "estado": "OK",
  "runId": "<id de corrida de Power Automate>",
  "mensaje": "Fila escrita en el libro de compras",
  "terminadoEn": "2026-12-13T10:05:00-06:00"
}
```

`estado` es `OK`, `ERROR` o `CANCELADO`. El puente lee este archivo y cierra el elemento de cola como exitoso **solo** si es `OK`.

## Rutas de logs

- **Logs de corrida de Power Automate** (los que documenta Microsoft):
  `%LOCALAPPDATA%\Microsoft\Power Automate Desktop\Console\Scripts\[Flow ID]\Runs\[Run ID]`
- **Log propio del flujo:** `rpa/power-automate/out/logs/<PropuestaId>.log` (no se versiona).
- **Trazabilidad en wires:** el `runId` y el resultado se guardan en la auditoría de la propuesta, así que cada fila del libro se puede rastrear hasta el correo que la originó.

## Límites conocidos

- Solo Windows y solo atendido; no hay disparo desde la nube en el plan gratuito.
- El diálogo de confirmación es obligatorio por diseño: la automatización no reemplaza la decisión humana.
- El flujo escribe únicamente lo que ya está aprobado; no calcula la cuenta, no decide la acción y no habla con Hacienda.
- No se declara certificación de Hacienda, UiPath ni Microsoft.
