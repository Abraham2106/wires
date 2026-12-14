# Índice de ADRs

Estado revisado contra el working tree actual. "Aceptado parcial" significa que
la decisión está tomada y hay código, pero falta una parte.

| ADR | Decisión | Estado real | Dónde está el código |
| --- | --- | --- | --- |
| [0001](./0001-agente-en-typescript.md) | Agente en TypeScript en wires, no en UiPath Agent Builder | Aceptado parcial: el agente usa un toolbox en proceso; falta el adaptador cliente MCP | `apps/wires-agent/` |
| [0002](./0002-compuerta-aprobacion-typescript.md) | Compuerta atada a hash en TypeScript | Aceptado parcial: compuerta y pruebas listas; falta store Postgres en runtime | `packages/approval-gate/` |
| [0003](./0003-datos-externos-no-confiables.md) | Datos externos no confiables | Aceptado parcial: `untrustedWrap` en MCP y allowlist por herramienta; falta cubrir más herramientas | `packages/core/src/untrusted.ts`, `apps/wires-mcp/src/tools.ts` |
| [0004](./0004-salida-hacienda-outbox-sandbox.md) | Salida a Hacienda solo por outbox y sandbox | Propuesto: no existe el outbox en wires | — |
| [0005](./0005-power-automate-url-dialogo.md) | Power Automate lanzado localmente por URL | Aceptado parcial: constructor de URL y guard de aprobación; falta probar en Windows real | `apps/wires-pad-bridge/` |
| [0006](./0006-uipath-ingesta-mcp-reproceso.md) | Ingesta por horario y MCP solo para reproceso | Propuesto: el proyecto UiPath es de diseño | `rpa/uipath/` |
| [0007](./0007-datos-reales-gitignored.md) | Datos reales fuera del repo | Aceptado: `.gitignore`, política de privacidad y CI de escaneo de secretos | `.gitignore`, `evals/wires/` |

## Notas de precisión

- `content_hash` cubre además `documentId`, `version` y `motivo` (más estricto
  que lo que dice el ADR 0002): ver `packages/core/src/schemas/proposal.ts`.
- La versión de una propuesta es única y creciente **por documento**
  (`packages/approval-gate/src/gate.ts`), no por cadena de edición.
- La migración canónica de `wires_approvals` es
  `packages/wires-core/migrations/001_init.sql` (con FK); no hay una segunda.
- El runtime offline (`packages/wires-core/src/offline-runtime.ts`) es solo para
  demo y pruebas: sus puertos falsos nunca deben correr contra una factura real.
