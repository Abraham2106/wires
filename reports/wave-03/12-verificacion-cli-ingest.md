# 12 · Verificación de la CLI de ingesta con un fixture XML real

- **Repo:** `wires` (`C:\Users\solan\Documents\Personal\Hacks\wires`).
- **Tarea:** verificación acotada de la CLI `wires ingest` contra un XML de fixture. No se editó código, no se instaló nada y no se tocó git; este informe es el único archivo escrito en el repo.
- **Foco:** que el camino CLI → lectura de archivo → parseo seguro → reglas R1–R8 → propuesta → JSON de salida funcione de punta a punta con un documento real del fixture, y qué parte de eso es evidencia real y qué parte es adaptador de demo.
- **Método:** un solo comando, el autorizado, ejecutado desde la raíz del repo en Windows con `corepack pnpm` (`pnpm@10.33.4`) y `tsx`, sobre `node_modules` ya presentes. La evaluación de lo que la salida significa se hizo por lectura del código involucrado (`cli.ts`, `offline-runtime.ts`, `ingest.ts`, `rules/*`, `proposal-builder.ts`, `deadline.ts`).
- **Fecha de la corrida:** 2026-12-14.

## Comando ejecutado

```text
corepack pnpm wires ingest evals/wires/synthetic/synthetic-valid-baseline.xml
```

Resolución del script: `package.json:24` → `tsx apps/wires-console/src/cli.ts ingest <archivo>` (`apps/wires-console/src/cli.ts:4-21`). Terminó sin error.

## Salida resumida

JSON por stdout con este contenido (se omiten ids aleatorios y el XML completo del Mensaje Receptor):

```json
{
  "estado": "EN_REVISION",
  "documentId": "9d209055-7f4e-48ad-9a25-2e22298f10f7",
  "clave": "50613122600011234056700000000000000000001112345678",
  "securityFlags": [],
  "propuesta": {
    "id": "27786f81-139d-43a3-a32f-1c97b55f10f6",
    "action": "ACCEPT",
    "cuentaContable": "6-1-01",
    "contentHash": "c76ce4a719f1da8ba3ab233a4c9388b533d335c4dada63a70eebf8269c1aaa25",
    "mensajeReceptor": "<MensajeReceptor … NumeroConsecutivoReceptor>PENDIENTE-CONFIG-PYME</…>"
  },
  "plazo": "2026-12-23T06:00:00.000Z"
}
```

Reglas R1–R8 (todas en verde):

| Regla | ok | Detalle devuelto |
| --- | --- | --- |
| R1 | true | XML 4.4 bien formado, sin XXE y con clave de 50 dígitos |
| R2 | true | firma digital válida |
| R3 | true | el receptor es la pyme |
| R4 | true | clave nueva |
| R5 | true | líneas, impuestos y total cuadran |
| R6 | true | Hacienda: aceptada (simulador offline) |
| R7 | true | emisor activo: Proveedor de ejemplo S.A. |
| R8 | true | quedan 7 días hábiles (vence 2026-12-23) |

## Qué prueba

- El cableado de la CLI: el script `wires`, la lectura del archivo desde disco con ruta relativa a la raíz (`cli.ts:16`) y la impresión de un JSON válido e indentado por stdout (`cli.ts:22-45`).
- El camino feliz completo del runtime offline: `createOfflineRuntime()` → `ingestAndPropose()` → `IngestService.ingest()` → parseo seguro → `evaluateAllRules()` → `buildProposalDraft()` → `gate.createProposal()` (`cli.ts:17-21`, `offline-runtime.ts:160-221`).
- Que el fixture base, con namespace 4.4, clave de 50 dígitos, receptor igual a la cédula de la pyme por defecto (`310123456`) y totales coherentes (25 000 neto + 3 250 impuesto = 28 250; líneas 20 000 + 5 000 y 2 600 + 650), produce `EN_REVISION` con propuesta `ACCEPT` y no se autoaprueba: la propuesta es un borrador y no hay herramienta de aprobación en este camino.
- La aritmética del plazo para este caso: 8 días hábiles desde el domingo 2026-12-13 dan el miércoles 2026-12-23, y desde hoy lunes 2026-12-14 quedan 7 (`deadline.ts:124-146`). El `plazo` del JSON coincide con el vencimiento que muestra R8.
- Que el documento se parsea y persiste en el store en memoria con `estado: EN_REVISION`, `securityFlags: []` y un `contentHash` reproducible en la propuesta.

## Qué no prueba

- **No verifica la firma.** El fixture no tiene ningún elemento `<Signature>` (`synthetic-valid-baseline.xml:1-61`), pero R2 salió en verde porque el adaptador offline devuelve `{valid:true}` salvo que el texto contenga «firma alterada» (`offline-runtime.ts:103-111`, `r2-signature.ts:4-12`). La leyenda «firma digital válida» describe al adaptador, no una verificación criptográfica XAdES.
- **No consulta a Hacienda ni al padrón reales.** R6 devuelve siempre «aceptada» (`offline-runtime.ts:112-116`) y R7 devuelve un nombre fijo («Proveedor de ejemplo S.A.») que ni siquiera coincide con el emisor del XML («Ferretería Los Patitos S.A.», cédula `112340567`) (`offline-runtime.ts:117-124`).
- **No prueba deduplicación entre corridas.** Cada invocación crea un runtime nuevo con store en memoria vacío (`cli.ts:17`, `offline-runtime.ts:97`); por eso R4 dice «clave nueva» siempre. La barrera entre procesos sería el índice único de Postgres, que acá no participa (`ingest.ts:46-48, 92-111`).
- **No prueba rechazos.** Solo se corrió el fixture válido. No se ejercitaron firma alterada, total cambiado, clave repetida, receptor equivocado, DOCTYPE inyectado, XML malformado ni archivo inexistente; un camino feliz no demuestra que las reglas puedan fallar.
- **No prueba el `/ingest` HTTP, Postgres, multi-tenant, la compuerta de aprobación humana, el envío a Hacienda ni el puente de Power Automate.** El Mensaje Receptor es una plantilla de desarrollo con `NumeroConsecutivoReceptor` placeholder `PENDIENTE-CONFIG-PYME` (`offline-runtime.ts:94-95`, `proposal-builder.ts:35-42`), no un documento listo para enviar.
- **No prueba al agente/LLM.** La propuesta la generan las reglas deterministas (`modeloUsado: "reglas-deterministas-offline"`, `offline-runtime.ts:203`); esta CLI no pasa por `wires-agent` ni por MCP.
- **No prueba el build compilado ni otro sistema operativo:** corre con `tsx` sobre fuentes TypeScript.

## Hallazgos

### H1 · R2 en verde sin firma en el XML

**Prioridad: Media.** El fixture base no está firmado y aun así pasa R2, porque el adaptador de demo solo busca el texto «firma alterada». Consecuencia: el fixture base no sirve como evidencia de validación de firma, y cualquier XML sin firma pasa R2 en modo offline. Recomendación: que el detalle del adaptador diga «firma no verificada (offline)» en vez de «firma digital válida», y reservar el fixture firmado para la prueba con el SDK real de Hacienda.

### H2 · R7 muestra un emisor que no es el del documento

**Prioridad: Media.** La salida afirma «emisor activo: Proveedor de ejemplo S.A.» mientras el XML identifica a «Ferretería Los Patitos S.A.». Es un stub por diseño (`offline-runtime.ts:117-124`), pero en una demo o en una captura de pantalla el nombre visible es falso. Recomendación: que el stub derive el nombre del XML o se marque explícitamente como simulado.

### H3 · R6 siempre «aceptada»

**Prioridad: Media.** El estado de Hacienda no depende de la clave: cualquier documento sale aceptado. La corrida no aporta nada sobre R6 más allá del cableado.

### H4 · R4 no discrimina duplicados fuera del proceso

**Prioridad: Media.** La corrida dice «clave nueva» por construcción. Correr dos veces el mismo comando daría el mismo resultado; el caso de duplicado del fixture (`synthetic-duplicate-clave.xml`) tampoco serviría por sí solo sin un store persistente entre corridas.

### H5 · La salida de la CLI es un subconjunto y los ids no son reproducibles

**Prioridad: Baja.** Imprime estado, ids, flags, reglas, un resumen de la propuesta y el plazo, pero no el `motivo`, la fila del libro ni la explicación. `documentId` y `proposalId` son UUID aleatorios: solo `contentHash` es estable entre corridas. Además vuelca el XML completo del Mensaje Receptor a stdout, aceptable con el fixture sintético pero a tener en cuenta con datos fiscales reales.

### H6 · Cobertura negativa ausente

**Prioridad: Baja.** No hay corrida con un fixture mutado ni con entrada inválida; el manejo de errores de la CLI (archivo inexistente, XML malformado) queda sin verificar.

## Veredicto

**PASA como prueba de humo de la CLI de ingesta offline**: el comando lee el fixture, ejecuta R1–R8, calcula el plazo correcto para este caso, arma una propuesta `ACCEPT` con hash y Mensaje Receptor borrador, y devuelve JSON estructurado sin aprobar nada.

**NO PASA como evidencia de verificación de firma, integración con Hacienda/padrón, deduplicación persistente ni comportamiento ante documentos inválidos.** Para eso hace falta correr los fixtures mutados, repetir la ingesta contra un store persistente y verificar la firma con el SDK real.
