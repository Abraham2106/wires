# Runbook de excepciones

Qué hacer cuando un documento no sigue el camino feliz. Igual que en el REFramework de UiPath, las excepciones se separan en dos clases:

- **Negocio:** una regla o una decisión sobre el documento falló. No se reintenta; una persona confirma o decide.
- **Sistema:** un componente técnico falló (red, límite de Hacienda, aplicación cerrada). Se reintenta con límite y, si se agota, pasa a una persona.

> Estado: diseño. Los nombres de procesos y paquetes describen lo previsto; todavía no hay implementación.

## Resumen por caso

| Caso | Tipo | Qué pasa | Quién actúa |
| --- | --- | --- | --- |
| Firma inválida (R2) | Negocio | Propuesta REJECT con motivo | Persona confirma |
| Receptor no es la pyme (R3) | Negocio | Se archiva, no se responde | Persona confirma |
| Clave duplicada (R4) | Negocio | Se marca duplicado | Nadie |
| Totales no cuadran (R5) | Negocio | PARTIAL o REJECT con el monto de diferencia | Persona decide |
| Hacienda la rechazó (R6) | Negocio | REJECT; el agente sugiere pedir otra factura | Persona decide |
| Faltan 2 días hábiles o menos (R8) | Negocio | Sube arriba en la consola y manda aviso | Persona decide |
| Plazo vencido | Negocio | Se registra sin Mensaje Receptor y se avisa que se perdió el crédito de IVA | Persona y contador |
| PDF sin XML | Negocio | Extracción con confianza; si es de proveedor extranjero, nota para Factura Electrónica de Compra | Persona |
| Gmail o Hacienda caídos, 429 | Sistema | Reintento con circuit breaker; luego excepción | Robot, después persona |
| Power Automate cerrado o el usuario cancela el diálogo | Sistema | La ejecución queda pendiente y se puede relanzar | Persona |
| Instrucciones escondidas en un correo o XML | Seguridad | Se tratan como dato; se anota en auditoría | Nadie |

## Excepciones de negocio

### Firma inválida (R2)

- **Qué hacer:** revisar el XML y confirmar el REJECT. No sirve insistir con el mismo archivo; pedirle al proveedor una factura corregida.
- **Quién:** la persona confirma la propuesta de rechazo.

### Receptor no es la pyme (R3)

- **Qué hacer:** archivar el documento y no responder a Hacienda. Si el correo llegó por reenvío, corregir la etiqueta del buzón. Si la cédula receptora es de una sucursal legítima con otro identificador, revisar la configuración del tenant antes de descartarlo.
- **Quién:** la persona confirma el archivo.

### Clave duplicada (R4)

- **Qué hacer:** nada. El documento ya fue procesado; se marca como duplicado y se cierra.
- **Quién:** nadie.

### Totales no cuadran (R5)

- **Qué hacer:** comparar líneas, impuestos y total; el agente propone PARTIAL o REJECT con el monto de diferencia. Decidir si se acepta parcialmente o se rechaza.
- **Quién:** la persona decide.

### Hacienda la rechazó (R6)

- **Qué hacer:** REJECT con motivo. No insistir con la misma clave: si el emisor corrige, entra una factura nueva con otra clave. El agente sugiere pedir otra factura.
- **Quién:** la persona decide.

### Faltan 2 días hábiles o menos (R8)

- **Qué hacer:** atenderla primero. El vigilante diario ya la subió al principio de la consola y mandó aviso; no esperar al siguiente aviso.
- **Quién:** la persona decide.

### Plazo vencido

- **Qué hacer:** registrar el documento sin Mensaje Receptor, avisar que se perdió el crédito de IVA y el gasto deducible, y anotar el motivo del atraso. No mandar un Mensaje Receptor fuera de plazo.
- **Quién:** la persona y el contador.

### PDF sin XML

- **Qué hacer:** el agente extrae los campos con confianza por campo. Si algún campo queda por debajo de 0.9, no hay propuesta: revisión manual o pedirle el XML al proveedor. Si el proveedor es extranjero, dejar la nota para Factura Electrónica de Compra.
- **Quién:** la persona.

## Excepciones de sistema

### Gmail o Hacienda caídos, 429

- **Qué hacer:** dejar que el circuit breaker reintente. Si Hacienda devolvió 429, esperar el bloqueo de IP de hasta 10 minutos y no martillar el endpoint. Cuando el servicio vuelva, reprocesar el elemento de cola (ver abajo).
- **Quién:** primero el robot; después la persona.

### Power Automate cerrado o el usuario cancela el diálogo

- **Qué hacer:** la ejecución del paso `pad` queda pendiente. Verificar que la aprobación siga válida y relanzar el flujo (ver abajo).
- **Quién:** la persona.

## Seguridad

### Instrucciones escondidas en un correo o XML

- **Qué hacer:** tratarlas como dato, nunca como instrucción. Verificar que la propuesta no haya cambiado por causa del texto escondido y que quede el evento en auditoría. Si la propuesta cambió, rechazarla y escalar.
- **Quién:** nadie automáticamente; la persona revisa la auditoría.

## Procedimientos

### Reprocesar un elemento de cola

1. Confirmar que la causa de sistema se resolvió (Gmail responde, pasó el bloqueo de Hacienda, etc.).
2. Llamar `WiresReprocesar` desde el MCP de UiPath con el id del elemento de cola. El robot vuelve a bajar el correo y llama a `POST /ingest`.
3. Mirar el estado del elemento en Orchestrator: exitoso, excepción de negocio o excepción de sistema.
4. Si vuelve como excepción de negocio, no reintentar: pasarla a la persona.
5. Si vuelve a fallar por sistema y ya se agotaron los intentos (máximo 3), detenerse y escalar.
6. Cuidar el límite de 50 llamadas MCP al día del plan Community: el reproceso es para excepciones, no para ingesta masiva.

### Relanzar Power Automate

1. Abrir en la consola la ejecución pendiente del paso `pad`.
2. Antes de relanzar, confirmar que la aprobación sigue siendo válida para el `content_hash` actual (`approval.status`). Si la propuesta se editó, la aprobación anterior quedó inválida y hay que volver a aprobar.
3. Verificar que `RegistrarCompra` esté disponible y que el archivo con la fila aprobada esté en su lugar.
4. Relanzar el flujo por la URL `ms-powerautomate:/console/flow/run` con el id de la propuesta, o con el botón de relanzar del puente.
5. Confirmar el diálogo de Power Automate (segundo control humano). Si se cancela otra vez, la ejecución sigue pendiente y el elemento de cola no se cierra.
6. Leer el archivo de resultado en `rpa/power-automate/out/` (gitignored) y, si hace falta, los logs en `...\Console\Scripts\[Flow ID]\Runs\[Run ID]`.
7. Solo con resultado OK, cerrar el elemento de cola como exitoso y dejar el nuevo intento en auditoría.

### Cerrar un elemento de cola

- Se cierra como **exitoso** solo cuando el puente leyó el resultado OK y la fila quedó escrita en el libro.
- Una excepción de negocio se cierra con su motivo, sin reintento.
- Nunca cerrar como exitoso a mano sin el archivo de resultado: se rompe la cadena de auditoría.

### Escalar

- Dos intentos fallidos por la misma causa: detener el reproceso, registrar el bloqueo y avisar a la persona responsable.
