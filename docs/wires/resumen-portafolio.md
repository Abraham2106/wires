# wires · Revisión de facturas electrónicas de Costa Rica

**Portafolio de RPA y sistemas agénticos | Prototipo offline en TypeScript**

Una pyme recibe facturas por correo. Antes de responder al proveedor y registrar una compra, alguien debe comprobar el receptor, detectar duplicados, cuadrar importes y revisar el plazo. wires reúne esas comprobaciones y prepara una propuesta contable y un borrador del Mensaje Receptor para Hacienda.

**La decisión que vale la pena demostrar** es qué ocurre si cambia la cuenta contable después de aprobar. La versión anterior pierde su autorización. La nueva necesita otra revisión, aunque la factura de origen sea idéntica.

## Del documento a la decisión

Las flechas continuas representan operaciones locales. Las punteadas indican conexiones pendientes. La demo de consola, el agente y el outbox se prueban por separado.

```mermaid
flowchart TD
  G[Gmail] -.-> U[UiPath y cola de Orchestrator]
  U -.-> I[Ingesta de wires]
  X[XML sintético 4.4] --> I
  I --> R[Reglas R1 a R8]
  R --> P[Propuesta versionada]
  R --> T[Herramientas locales]
  A[Agente con modelo simulado] --> T
  A -.-> M[Servidor wires-mcp por stdio]
  T --> P
  P --> C[Revisión en consola]
  C -->|Editar| P
  C -->|Rechazar| B[Salida bloqueada]
  C -->|Aprobar| V{Versión y hash vigentes}
  V -->|No| B
  V -->|Sí| O[Outbox fiscal en memoria]
  O --> S[Entrega simulada]
  O -.-> H[Hacienda sandbox]
  H -.->|Respuesta aceptada| D[Puente local de Windows]
  D -.-> F[Power Automate Desktop atendido]
  F -.-> L[(Libro de compras)]
```

## Qué se puede verificar

| Etapa | Evidencia en el repositorio | Límite actual |
| --- | --- | --- |
| Entrada | [Ingesta y reglas](../../packages/wires-core/tests/) sobre XML, receptor, duplicados, montos y plazo. R2, R6 y R7 consumen resultados de firma, estado fiscal y emisor. | El entorno offline simula esas tres verificaciones. [UiPath](../../rpa/uipath/CuadraIngesta/README.md) incluye un adaptador de Gmail probado con transporte simulado. Falta el flujo de Studio. |
| Propuesta | [Agente](../../apps/wires-agent/tests/agent.test.ts) con modelo determinista y herramientas en proceso. Propone aceptar un caso válido y explica un rechazo. [MCP](../../apps/wires-mcp/src/tools.ts) expone diez herramientas de consulta y borrador. | La ejecución local del agente usa un adaptador directo. Falta validar el recorrido por transporte MCP con un modelo real. |
| Revisión | [Consola local](../../apps/wires-console/tests/) y [compuerta](../../packages/approval-gate/tests/gate.test.ts) para aprobar, editar o rechazar. | Memoria por defecto y [PostgreSQL opcional](integraciones.md) para documentos y aprobaciones. La auditoría sigue en memoria. |
| Salida fiscal | [Pruebas del outbox](../../packages/fiscal-outbox/tests/outbox.test.ts) cubren duplicados, invalidación en cola, respuesta 429 y resultado incierto. | El SDK se probó contra loopback. Faltan la firma con certificado y la entrega en sandbox externo. |
| Registro contable | [Puente PAD](../../apps/wires-pad-bridge/tests/) con pruebas de URL y lanzamiento. | [RegistrarCompra](../../rpa/power-automate/RegistrarCompra/README.md) describe el flujo atendido. Falta comprobar la confirmación humana y la fila escrita en Excel. |

## Controles y excepciones

- **Separar recomendación y autoridad.** El agente consulta y propone. MCP carece de herramientas para aprobar, enviar o lanzar el robot. Rechazar un borrador en consola bloquea su salida. Aprobar una propuesta de acción `REJECT` autorizaría una respuesta fiscal de rechazo.
- **Vincular la decisión al contenido.** La [compuerta](../../packages/approval-gate/src/gate.ts) exige actor y justificación. Recalcula `content_hash` con SHA-256 sobre JSON canónico del documento referenciado por ID, versión, acción, cuenta, motivo, XML de respuesta, fila, explicación y modelo. Comprueba también que la versión siga vigente.
- **Limitar la entrada.** Se rechazan declaraciones `DOCTYPE` y `ENTITY`. Los datos externos se marcan como no confiables y una [lista de campos permitidos](../../apps/wires-agent/src/policy.ts) restringe lo que recibe el modelo. La consola escucha en loopback.
- **Distinguir errores.** Una diferencia de totales requiere revisión de negocio. Ante un 429, el outbox espera antes de reintentar y vuelve a consultar la aprobación antes de entregar. Un resultado `INCIERTO` requiere conciliación para evitar duplicados.
- **Conservar evidencia.** La cadena de hashes permite comprobar la integridad de los eventos disponibles. La demo valida su cadena local. La trazabilidad completa desde Gmail hasta Excel sigue pendiente.

## Demo reproducible sin servicios externos

Desde la raíz, con Node.js 22+ y Corepack. Para preparar las dependencias ejecutá `corepack pnpm install --frozen-lockfile` con acceso al registro o con la caché completa. Después podés trabajar sin credenciales ni conexión externa.

| Comando | Qué observar |
| --- | --- |
| `corepack pnpm demo` | Con el [XML sintético](../../evals/wires/synthetic/synthetic-valid-baseline.xml), la demo simula las decisiones humanas. Buscá `NO_APPROVAL`, autorización, cambio de cuenta a `6-1-02`, `INVALIDATED`, nueva aprobación y auditoría con `ok: true`. |
| `corepack pnpm dev:agent` | Inspeccioná la propuesta del modelo simulado en una ejecución independiente. |
| `corepack pnpm dev:console` | Abrí [la consola local](http://127.0.0.1:8790) para revisar la interfaz. |
| `corepack pnpm test` y `corepack pnpm typecheck` | Ejecutá los casos de Vitest y comprobá los tipos de los proyectos del monorepo. |

## Próximos pasos y criterios de aceptación

1. **Entrada reproducible.** Conectar UiPath a un buzón de prueba y persistir en PostgreSQL. Reprocesar el mismo correo y verificar que quede un documento por clave y empresa.
2. **Salida controlada.** Validar firma y Mensaje Receptor en sandbox con autorización. Tras una respuesta aceptada, ejecutar PAD sobre una copia del libro y conciliar la fila con la versión aprobada y el identificador de ejecución.
3. **Evaluación con permiso.** Etiquetar acción y cuenta antes de ejecutar el agente sobre [casos privados](../../evals/wires/README.md). Medir coincidencia con las etiquetas, tiempo de revisión manual frente al asistido y filas sin aprobación vigente. Publicar tamaño de muestra, fecha y resultados agregados.

El alcance demostrado es técnico y offline. Quedan por medir la precisión y el ahorro de tiempo con facturas reales. Las pruebas locales no acreditan aceptación fiscal ni certificación oficial de Hacienda, UiPath o Microsoft.

[Mapa del proceso](proceso.md) · [Decisiones de arquitectura](adr/README.md) · [Seguridad](seguridad.md) · [Operación y excepciones](runbook.md)
