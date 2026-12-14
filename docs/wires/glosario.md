# Glosario de wires

Términos del dominio que aparecen en el diseño y la documentación de wires: facturación electrónica de Costa Rica, RPA y aprobación humana. Orden alfabético.

### aceptación total, parcial o rechazo

Las tres respuestas posibles del receptor de una factura electrónica en el Mensaje Receptor: aceptarla completa, aceptarla parcialmente (con montos) o rechazarla (con motivo).

**Por qué importa en wires:** son las acciones `ACCEPT`, `PARTIAL` y `REJECT` del modelo de propuestas, y lo que la compuerta aprueba y el outbox fiscal envía.

### CABYS

Código de Actividad Económica y de Bienes y Servicios de Costa Rica: catálogo que clasifica cada bien o servicio de una factura y determina su tratamiento de impuesto.

**Por qué importa en wires:** el agente lo consulta para entender las líneas del comprobante y sugerir la cuenta contable (herramienta `cabys.lookup`).

### cédula jurídica alfanumérica

Identificación de una persona jurídica que, con la estructura 4.4, puede combinar dígitos y letras (por ejemplo `3-101-A00001`), no solo números.

**Por qué importa en wires:** `packages/core/src/cr-id.ts` se adaptó para normalizarla y validarla; sin eso, la regla R3 (el receptor es la pyme) rompería documentos válidos.

### clave de 50 dígitos

Identificador único de cada comprobante electrónico (país, emisor, fecha, secuencia y código de seguridad), compuesto por 50 dígitos.

**Por qué importa en wires:** es la llave de deduplicación (única por tenant) que usa R4 para no procesar dos veces la misma factura, y R1 valida su formato.

### cola de Orchestrator

Cola de trabajo de UiPath Orchestrator donde el robot desatendido encola un elemento por documento y lo cierra como exitoso o como excepción de negocio o de sistema.

**Por qué importa en wires:** es la unidad de trabajo de la ingesta: lleva la referencia, el plazo y el estado de cada factura, y su cierre refleja el resultado real del proceso.

### comprobante

Documento tributario electrónico (factura, nota de crédito o débito, tiquete) identificado por su clave, emitido o recibido ante Hacienda.

**Por qué importa en wires:** es la unidad que se ingiere, se consulta en Hacienda (R6), se clasifica y se responde; todo el flujo gira alrededor de un comprobante.

### compuerta de aprobación

Mecanismo por el cual una persona aprueba el contenido exacto de una propuesta; si ese contenido cambia, la aprobación deja de ser válida.

**Por qué importa en wires:** `packages/approval-gate` la implementa; ninguna salida (Hacienda o Power Automate) se ejecuta sin una aprobación válida para el hash vigente.

### content_hash

Hash SHA-256 del JSON canónico de la propuesta (acción, cuenta contable, XML del Mensaje Receptor y fila del libro), calculado con `sha256CanonicalJson`.

**Por qué importa en wires:** ata la aprobación al contenido exacto: editar una coma cambia el hash e invalida la aprobación anterior, igual que en warden.

### día hábil y feriados

Día hábil es el que no cae en fin de semana ni en feriado costarricense; el plazo legal para responder una factura son los 8 días hábiles del mes siguiente.

**Por qué importa en wires:** R8 y el vigilante diario de plazos calculan el vencimiento con los feriados de Costa Rica para priorizar la bandeja y avisar a tiempo.

### excepción de negocio vs de sistema

En el REFramework, una excepción de negocio es un fallo del documento o de una regla (no se reintenta); una de sistema es un fallo técnico (se reintenta con límite).

**Por qué importa en wires:** define el comportamiento del runbook y de la cola: una regla rota va a una persona, mientras que una caída de Gmail, un 429 de Hacienda o Power Automate cerrado se reintentan.

### factura electrónica de compra

Documento que el comprador registra en Hacienda por una compra sin factura electrónica válida del proveedor, típicamente extranjero o sin XML.

**Por qué importa en wires:** es la salida anotada para el caso "PDF sin XML" de proveedor extranjero, para no perder el gasto deducible.

### Hacienda 4.4

Versión 4.4 de los Anexos y Estructuras del Ministerio de Hacienda de Costa Rica, obligatoria desde el 1 de noviembre de 2026.

**Por qué importa en wires:** es el contrato del XML que se ingiere y del Mensaje Receptor que se arma; wires valida el namespace 4.4, bloquea XXE y normaliza cédulas según la nueva estructura.

### Mensaje Receptor

XML con el que el receptor de una factura responde a Hacienda si la acepta total o parcialmente, o la rechaza, dentro del plazo legal.

**Por qué importa en wires:** es la salida central del producto: se construye con `buildMensajeReceptorXml`, se aprueba por hash y se envía solo por el outbox fiscal.

### outbox fiscal

Patrón de outbox transaccional aplicado al envío fiscal: la intención se guarda en la misma transacción local y un worker la entrega con reintentos e idempotencia.

**Por qué importa en wires:** es el único camino del Mensaje Receptor aprobado hacia Hacienda; un fallo de red no pierde el mensaje ni duplica el envío.

### Power Automate Desktop atendido

Flujo de Power Automate for desktop que corre en una máquina Windows con el usuario presente; se puede lanzar por URL `ms-powerautomate:/` con argumentos, pero no de forma desatendida desde la nube.

**Por qué importa en wires:** es el robot de salida que escribe la fila aprobada en el libro de compras; su diálogo de confirmación queda encendido como segundo control humano.

### REFramework

Robotic Enterprise Framework: la plantilla estándar de UiPath para RPA, una máquina de estados con configuración, cola, transacciones y manejo de excepciones.

**Por qué importa en wires:** estructura el robot de ingesta de UiPath y la separación entre excepciones de negocio y de sistema que sigue el runbook.

### sandbox vs producción

Sandbox es el ambiente de pruebas de Hacienda; producción es el ambiente real, donde los actos tienen efecto tributario.

**Por qué importa en wires:** mientras se desarrolla, el Mensaje Receptor va solo al sandbox; enviarlo en producción acepta o rechaza facturas a nombre de la pyme y es decisión de ella con sus credenciales.

### TRIBU-CR

Oficina virtual de Hacienda donde el contribuyente gestiona sus comprobantes electrónicos y responde las facturas recibidas.

**Por qué importa en wires:** es el proceso manual que wires reemplaza o prepara; hoy muchas pymes aceptan o rechazan factura por factura en TRIBU-CR.

### UiPath MCP

Servidor MCP de UiPath que expone flujos RPA, agentes y API workflows como herramientas para un agente; en el plan Community tiene un límite de 50 llamadas al día.

**Por qué importa en wires:** se usa solo para reprocesar excepciones (`WiresReprocesar`), no para la ingesta diaria, que corre por disparador de horario.

### untrusted data

Contenido externo (correo, XML, respuesta de Hacienda) tratado como dato, nunca como instrucción para el modelo.

**Por qué importa en wires:** `wires-mcp` lo envuelve con `untrustedWrap` y expone solo los campos permitidos por herramienta; una factura no puede "pedir" que se la apruebe.

### XAdES

XML Advanced Electronic Signatures: estándar de firma electrónica avanzada sobre XML, usado por los comprobantes electrónicos de Hacienda.

**Por qué importa en wires:** R2 verifica la firma con `verifySignedDocumentXml`; una firma inválida descarta el documento antes de proponer algo.

### XXE

XML External Entity: ataque que abusa de `DOCTYPE`/`ENTITY` de un XML para leer archivos locales o hacer peticiones de red.

**Por qué importa en wires:** `/ingest` pone el XML en cuarentena y rechaza `DOCTYPE`/`ENTITY` antes de parsear; hay un caso de prueba con `DOCTYPE` inyectado.
