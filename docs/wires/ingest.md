# Ingesta local de XML desde UiPath

`POST http://127.0.0.1:8790/ingest` · `Content-Type: application/json; charset=utf-8`

El robot y la consola se ejecutan en la misma máquina. El servidor acepta conexiones locales, valida Host y, si existe, Origin. El cuerpo JSON completo admite hasta 1 MiB. El tenant proviene del entorno de ejecución de wires.

| Campo | Tipo | Uso |
| --- | --- | --- |
| `xml` | Texto obligatorio, con contenido | XML completo serializado como cadena JSON UTF-8. Los PDF quedan fuera del endpoint. |
| `fuente` | Texto opcional | Usar `gmail` para el robot. Cualquier otro valor se interpreta como `manual`. |
| `uipathQueueItemId` | Texto opcional | ID del elemento de Orchestrator. Si se omite o llega como número se almacena como nulo. |

## Prueba en PowerShell

Iniciá `corepack pnpm dev:console` y ejecutá desde la raíz en otra terminal.

```powershell
$body = @{
  xml = Get-Content -Raw -Encoding UTF8 evals/wires/synthetic/synthetic-valid-baseline.xml
  fuente = 'gmail'
  uipathQueueItemId = 'Q-42'
} | ConvertTo-Json -Compress
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:8790/ingest -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($body))
```

La consola precarga ejemplos. Si la clave ya existe, incluso en el primer envío manual, se devuelve el ID previo. La deduplicación usa tenant y clave durante la vida del proceso en memoria o entre reinicios con [PostgreSQL](integraciones.md). El ID de cola sirve para correlación.

## Decisión de la transacción

La respuesta de negocio incluye `estado`, `documentId` y `clave` (ambos pueden ser nulos), `reglas` con `regla`, `ok` y `detalle`, y `securityFlags`. Puede incluir `motivo` y `reintentable`. Conservar la relación entre elemento de cola y documento sin registrar XML ni clave en los logs.

| HTTP | Resultado | Acción propuesta en Orchestrator |
| --- | --- | --- |
| 200 | `EN_REVISION` | Cerrar la ingesta con éxito. La aprobación sigue pendiente. |
| 200 | `DUPLICADO` | Conciliar con el documento existente por ID. Cerrar sin reintento. |
| 200 | `ARCHIVADO` o `EXCEPCION` | Clasificar como excepción de negocio. Revisar motivo, indicadores de seguridad y reglas fallidas. |
| 503 | `ERROR`, `reintentable: true` | Excepción de sistema. Reintentar hasta tres veces, igual que ante timeout u otro 5xx. |
| 400, 403, 413, 415 | Objeto con `error` y `message` | Revisar JSON y XML obligatorio, acceso local, tamaño o tipo de contenido, respectivamente. Corregir antes de reenviar. |

Ante un estado desconocido, detener la transacción para revisión. El endpoint ingiere el documento y devuelve las reglas. No crea una propuesta ni ejecuta salidas fiscales.

[Pruebas HTTP](../../apps/wires-console/tests/server.test.ts) · [Diseño del robot](../../rpa/uipath/CuadraIngesta/README.md)
