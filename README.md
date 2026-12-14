# wires

![wires · automatización de facturas electrónicas](docs/wires/banner.svg)

Bot agéntico de facturas electrónicas de Costa Rica. Recibe una factura (XML de
Hacienda 4.4), la revisa con reglas deterministas, propone el registro contable y
el Mensaje Receptor, y **no ejecuta nada hasta que una persona aprueba el
contenido exacto**.

**[Resumen de portafolio · RPA y agentes](docs/wires/resumen-portafolio.md)** ·
[Banner SVG en HTML](docs/wires/banner.html) · [Ingesta HTTP](docs/wires/ingest.md) ·
[Proceso](docs/wires/proceso.md) · [Guía de excepciones](docs/wires/runbook.md)

La demo usa XML sintético y servicios simulados. El diseño original (Cuadra)
reutiliza patrones de [Quimera](https://github.com/Abraham2106/quimera).

**Integraciones**: lectura de Gmail desde UiPath, envío a Hacienda sandbox,
flujo de Power Automate Desktop y evaluación con facturas reales (el set no se
versiona por privacidad). El merge de la rama de integración está en curso.

## Estado actual

Implementado y verificado con pruebas offline:

- `@wires/core`: cédula CR (incluye jurídica alfanumérica 4.4 como
  `3-101-A00001`), dinero exacto en enteros, hash canónico, redacción de datos
  sensibles, envoltorio de dato no confiable y cadena de auditoría.
- `@wires/approval-gate`: compuerta atada a `content_hash`, a la versión vigente
  del documento y con actor + justificación obligatorios.
- `@wires/wires-core`: parser XML seguro (rechaza XXE antes de parsear), reglas
  R1–R8, ingesta, armado de propuesta, Mensaje Receptor borrador y runtime
  offline para demo/pruebas.
- `@wires/mcp`: servidor MCP `stdio` con 10 herramientas. **No** hay herramienta
  para aprobar, enviar a Hacienda ni lanzar Power Automate.
- `@wires/agent`: bucle del agente con puerto de modelo, allowlist de campos por
  herramienta y modelo mock determinista.
- `@wires/console`: API local en `127.0.0.1:8790` y consola web para aprobar,
  editar y rechazar propuestas.
- `@wires/fiscal-outbox`: cola en memoria con control de aprobación, deduplicación
  y reintentos probados con entregas simuladas.
- `@wires/pad-bridge`: constructor de la URL `ms-powerautomate:` y lectura del
  archivo de resultado (solo Windows para lanzar).

**[Integraciones y configuración](docs/wires/integraciones.md)**

| Pieza | Qué hay implementado | Qué falta para decir "real" |
| --- | --- | --- |
| Gmail + UiPath | Lector de Gmail (`rpa/uipath/CuadraIngesta/gmail.mjs`), contrato `/ingest` y pruebas | Credenciales OAuth, `Main.xaml` y robot publicado en Orchestrator |
| Hacienda sandbox | Adaptador `HaciendaDelivery` sobre el SDK, sandbox por defecto y doble opt-in para producción | Certificado `.p12`, credenciales de la pyme y una corrida contra el sandbox real |
| Power Automate Desktop | Puente, URL `ms-powerautomate:` y correlación del resultado | Importar el flujo en PAD (Windows) y escribir en una copia del libro |
| PostgreSQL | Stores de documentos y aprobaciones, migraciones `001`/`002` | Una base configurada en runtime y el test de integración con `DATABASE_URL` |
| Facturas reales | Estructura de evaluación y etiquetado | Casos reales en `evals/wires/cases/`: hoy está vacío porque es gitignored |

Las pruebas externas se limitan a PostgreSQL de prueba y HTTP local. El
[set real](evals/wires/README.md) está vacío: no se presentan datos sintéticos
como reales.

## Arranque

Requiere Node.js 22+ y pnpm 10 (`corepack enable`).

```sh
corepack pnpm install
corepack pnpm test      # pruebas offline
corepack pnpm typecheck # comprobación de tipos del monorepo
corepack pnpm demo      # flujo completo: ingesta → propuesta → compuerta → auditoría
corepack pnpm dev:console  # consola en http://127.0.0.1:8790
corepack pnpm dev:mcp      # servidor MCP stdio
corepack pnpm dev:agent    # bucle del agente sobre un fixture
```

## Arquitectura

```text
@wires/core          contratos Zod, dinero, hash, cédula, auditoría
  ├── @wires/approval-gate   la compuerta: hash + versión + actor + justificación
  └── @wires/wires-core      parser seguro, R1-R8, ingesta, propuestas, runtime offline
        ├── @wires/mcp       herramientas MCP (solo lectura y borradores)
        ├── @wires/agent     bucle del agente (nunca toca DB ni Hacienda directo)
        └── @wires/console   API local + UI de aprobación

@wires/fiscal-outbox     cola de salida fiscal con entrega simulada
@wires/pad-bridge        puente local para Power Automate Desktop
```

Dirección de dependencias: `core ← approval-gate/wires-core ← apps`. Ningún
paquete de dominio importa una app.

## Invariantes de seguridad

- El XML externo se rechaza si trae `DOCTYPE`/`ENTITY`; nunca se resuelven
  entidades.
- Todo dato externo se trata como dato, no instrucción. El modelo solo ve los
  campos de la allowlist por herramienta, nunca el correo ni el XML crudo.
- Una aprobación vale solo para el hash exacto aprobado y la última versión de
  la propuesta. Editar invalida la anterior.
- La consola escucha solo en loopback.
- El Mensaje Receptor va solo al sandbox mientras se desarrolla; producción es
  decisión de la pyme dueña de las credenciales.
- La bitácora encadena `prev_hash`/`event_hash`.

## Privacidad

Las facturas reales viven en `evals/wires/cases/` (gitignored). Al repo solo
suben hashes, etiquetas y métricas. Nunca se commitean `.env`, certificados
`.p12`, PINs ni datos de contribuyentes reales.

## Límites

Esto es un proyecto de desarrollo: **no** es certificación oficial del
Ministerio de Hacienda, ni de UiPath, ni de Microsoft. Pasar las pruebas del
simulador no constituye aceptación fiscal. Ver el [modelo de amenazas](docs/wires/seguridad.md).
