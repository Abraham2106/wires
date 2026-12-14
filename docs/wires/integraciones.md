# Integraciones de wires

## PostgreSQL

La consola usa memoria por defecto. Para habilitar persistencia aplicar en orden [001_init.sql](../../packages/wires-core/migrations/001_init.sql) y [002_runtime.sql](../../packages/wires-core/migrations/002_runtime.sql) en una base de desarrollo. El segundo script añade campos para la factura parseada, indicadores de seguridad, estado de error y orden de decisiones. Las filas previas sin factura parseada siguen con `invoice: null`.

Registrar la organización en `wires_tenants` con su UUID y slug propios. Configurar `WIRES_STORE=postgres`, `DATABASE_URL`, `WIRES_TENANT_ID` y `WIRES_PYME_CEDULA` en el proceso de `corepack pnpm dev:console`. El perfil evita cargar ejemplos. `POST /ingest` persiste documentos y reglas, sin generar propuestas automáticamente. La consola permite revisar propuestas ya creadas en el mismo tenant.

En TypeScript, `createPostgresRuntime(url, { tenantId, pymeCedula })` conecta ambos stores al servicio de ingesta y a la compuerta. Cerrar con `await runtime.close()`. Persisten documentos, reglas, versiones y decisiones. Las consultas de firma, contribuyente y estado fiscal siguen simuladas. La auditoría y la cola de entrega permanecen en memoria. Los bloqueos de la compuerta son locales al proceso. Usar un solo escritor por tenant. La factura parseada contiene datos privados y requiere permisos restringidos.

La [prueba de integración](../../packages/wires-core/tests/postgres.test.ts) requiere `DATABASE_URL` de una base de pruebas con permiso CREATE SCHEMA. Crea un esquema aleatorio dentro de una transacción y la revierte. Sin URL se omite. No ejecutar la suite con una URL de producción.

## Mensaje Receptor

[HaciendaDelivery](../../packages/fiscal-outbox/src/hacienda.ts) es un adaptador explícito para el outbox. Ni la consola ni la demo disparan envíos. La instancia recibe el runtime como fuente de documento, propuesta y compuerta. Usar `await enqueueFromProposal(runtime, store, proposalId)` para extraer la clave, el hash y el XML de una propuesta aprobada. Para procesar un elemento aprobado usar `processNextOutboxItem({ store, gate: runtime.gate, delivery: new HaciendaDelivery(runtime) })` en el proceso responsable de la cola.

- El XML aprobado debe incluir la clave original, las cédulas y el consecutivo real asignado al mensaje. El marcador de la demo no es válido. Configurar `numeroConsecutivoReceptor` al construir el runtime para un documento, respetando el tipo de mensaje y la secuencia de la organización. No reutilizarlo en un lote.
- El SDK obtiene los tipos de identificación de la factura, verifica la correspondencia del mensaje, firma con PKCS#12, valida la estructura, autentica y consulta la respuesta por clave y consecutivo. El XML aprobado se conserva y la firma se genera para el transporte.
- Inyectar `HACIENDA_USERNAME`, `HACIENDA_PASSWORD`, `HACIENDA_P12_PATH` y `HACIENDA_P12_PIN` de sandbox desde un almacén de secretos. Mantener el certificado fuera del repositorio.
- `WIRES_HACIENDA_ENV` ausente o `sandbox` selecciona pruebas. Producción requiere simultáneamente `WIRES_HACIENDA_ENV=production` y `WIRES_HACIENDA_ALLOW_LIVE=1`. El adaptador bloquea la red fiscal en CI y Vitest. No habilitar producción con los puertos de demo.
- Un 429 al enviar activa la espera del outbox. Si se pierde la respuesta o falla la consulta posterior, reconciliar por clave y consecutivo antes de otro POST. Una respuesta HTTP 202 no equivale a aceptación fiscal.

Las [pruebas de transporte](../../packages/fiscal-outbox/tests/hacienda.test.ts) utilizan recepción y consulta HTTP en loopback con token simulado. No prueban certificados, OAuth real ni aceptación del sandbox externo.

[Entrada de Gmail y UiPath](../../rpa/uipath/CuadraIngesta/README.md) · [Registro en PAD](../../rpa/power-automate/RegistrarCompra/README.md) · [Evaluación](../../evals/wires/README.md)
