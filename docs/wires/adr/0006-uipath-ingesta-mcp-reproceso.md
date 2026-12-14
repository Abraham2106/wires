# 0006 · UiPath hace la ingesta por horario; el MCP solo reprocesa excepciones

- **Estado:** Propuesto (diseño; aún no implementado)

## Contexto

El servidor MCP de UiPath Community da 50 llamadas al día, insuficiente para procesar cada correo por MCP. La ingesta, en cambio, puede correr con un disparador por horario en Orchestrator y dejar cada documento en una cola con su plazo.

## Decisión

La ingesta la hace el robot desatendido de UiPath (`rpa/uipath/WiresIngesta`) con disparador por horario. Por MCP de UiPath se publica un solo proceso, `WiresReprocesar` (entrada: id del elemento de cola), que vuelve a bajar el correo y llama a `POST /ingest`. El agente lo usa solo cuando una excepción de sistema se resolvió.

## Consecuencias

- Las 50 llamadas diarias alcanzan para reprocesar excepciones, no para la ingesta.
- El flujo normal no depende del MCP de UiPath.
- Hay que verificar en el tenant que el conector de Gmail de Integration Service esté disponible; si no, se usan las actividades de Gmail de `UiPath.GSuite.Activities`.
