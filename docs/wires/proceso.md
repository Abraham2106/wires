# Proceso de wires

El producto es **wires**. Este documento reproduce el diagrama de flujo del proceso del spec original, donde el nombre provisional del producto era "Cuadra", y explica qué sale por cada rama.

> Estado: diseño. Nada de este flujo está implementado todavía; el diagrama describe lo que se quiere construir.

## Diagrama de flujo

```mermaid
flowchart TD
  A([Disparador por horario en Orchestrator]) --> B[Robot lee Gmail: etiqueta Facturas, no leídos]
  B --> C{¿Trae adjunto XML?}
  C -- no --> C1{¿Trae PDF?}
  C1 -- no --> Z1[Archivar: no es factura] --> FIN([Fin])
  C1 -- sí --> X1[Agente extrae del PDF con confianza por campo] --> X2{¿Confianza >= 0.9 en todos los campos?}
  X2 -- no --> EXC
  X2 -- sí --> P
  C -- sí --> D[Bajar adjuntos, SHA-256, crear elemento de cola con plazo]
  D --> E[POST /ingest: cuarentena, bloqueo XXE, namespace 4.4]
  E --> F{¿Clave ya registrada?}
  F -- sí --> Z2[Marcar duplicado] --> FIN
  F -- no --> G[Reglas deterministas R1 a R8]
  G --> H{¿Pasan todas?}
  H -- no --> EXC[Bandeja de excepciones: el agente explica qué falló y propone aceptar parcial o rechazar]
  H -- sí --> P[Agente propone cuenta contable y Mensaje Receptor de aceptación]
  EXC --> P2[Propuesta con motivo]
  P --> Q[Congelar propuesta y calcular hash]
  P2 --> Q
  Q --> R{Persona decide en la consola}
  R -- edita --> Q
  R -- rechaza la propuesta --> EXC
  R -- aprueba este hash --> S[Enviar Mensaje Receptor a Hacienda sandbox por fiscal-outbox]
  S --> T{¿Hacienda responde aceptado?}
  T -- no o 429 --> T1[Reintento con circuit breaker; si agota, excepción de sistema] --> EXC
  T -- sí --> U[Lanzar Power Automate por URL con el id de la propuesta]
  U --> V{¿Persona confirma el diálogo y el flujo escribe la fila?}
  V -- no --> EXC
  V -- sí --> W[Leer archivo de resultado, cerrar elemento de cola como exitoso, auditar] --> FIN
```

## Los cuatro destinos de un documento

Cada documento termina en uno de cuatro lugares; ninguno sale por la puerta de atrás.

1. **Aceptado y registrado.** Pasó las reglas R1 a R8, la persona aprobó el hash exacto de la propuesta, Hacienda sandbox aceptó el Mensaje Receptor y Power Automate escribió la fila en el libro de compras. El elemento de cola se cierra como exitoso y la auditoría encadena correo, propuesta, aprobación, respuesta de Hacienda y corrida de Power Automate.
2. **Rechazado con motivo.** La propuesta es REJECT (o PARTIAL) y queda registrada con su explicación. La persona confirma la decisión; si corresponde, se responde a Hacienda y se le pide al proveedor una factura corregida o una nota de crédito.
3. **Archivado como "no es factura".** El adjunto no traía XML ni PDF. No se responde a Hacienda y no se registra en el libro. La clave duplicada también termina acá: se marca como duplicado, sin volver a procesarse.
4. **En la bandeja de excepciones con una explicación.** Una regla falló, el PDF no alcanzó la confianza mínima, se agotaron los reintentos de un fallo de sistema o la persona canceló Power Automate. El agente explica qué pasó y propone aceptar parcial, rechazar o pedir un documento nuevo; una persona decide.

## Vigilante diario de plazos

Además del flujo principal corre un vigilante diario: recorre los documentos que siguen sin decisión y, si a alguno le quedan **2 días hábiles o menos** para el vencimiento, lo sube al principio de la consola y manda un aviso.

- El plazo legal para responder una factura recibida son los **8 días hábiles del mes siguiente** (Resolución DGT-R-063-2018). Si vence, la pyme pierde el crédito de IVA y el gasto deducible.
- El vigilante no decide por la persona: solo prioriza y avisa.
- Es un proceso programado del diseño; todavía no está implementado.
