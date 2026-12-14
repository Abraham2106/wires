# 0001 · Agente en TypeScript dentro de wires, no en UiPath Agent Builder

- **Estado:** Propuesto (diseño; aún no implementado)

## Contexto

El bucle del agente puede vivir en UiPath Agent Builder o en TypeScript dentro de wires. La lógica que wires necesita reusar (reglas deterministas, hash canónico, montos en colones, normalización de cédulas, pasaporte de APIs) ya está en TypeScript en este repo. Además, el plan Community de UiPath tiene créditos mensuales de agentes y su servidor MCP limita a 50 llamadas al día.

## Decisión

Implementar el agente en TypeScript en `apps/wires-agent`, con cualquier modelo detrás de un puerto, hablando por MCP con `wires-mcp` y con el servidor MCP de UiPath. El agente solo lee y propone: no toca la base de datos ni Hacienda directamente.

## Consecuencias

- Las evaluaciones y las pruebas corren localmente, sin gastar créditos de UiPath.
- No se suma "Agent Builder" a la demo de RPA; la parte agéntica se demuestra con herramientas MCP y la compuerta.
- Hay que mantener el contrato del puerto del modelo y las herramientas MCP.
