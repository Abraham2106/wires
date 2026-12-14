# Verificación: demo end-to-end de la consola

Fecha: 14 dic 2026 · Repo: `wires` · Subagente de verificación (sin edición de código)

## Qué corrí

Un solo comando acotado, en la raíz del repo:

```sh
corepack pnpm demo
# → tsx apps/wires-console/src/demo.ts
```

Salió con código 0 y sin errores. Salida resumida:

1. **Ingesta y reglas:** estado `EN_REVISION`, R1–R8 en verde (XML 4.4 sin XXE, clave de 50 dígitos, firma válida, receptor = pyme, clave nueva, totales cuadran, Hacienda aceptada, emisor activo, 7 días hábiles restantes, vence 2026-12-23).
2. **Propuesta congelada:** acción `ACCEPT`, `content_hash: 9c24db09…04d3`.
3. **Ejecutar sin aprobación:** `{"allowed":false,"code":"NO_APPROVAL"}`.
4. **Aprobación humana:** aprobación registrada con el mismo hash → `{"allowed":true,…}`.
5. **Editar después de aprobar:** nueva versión 2 con hash `5ecd1fae…990e` → la aprobación vieja queda `{"allowed":false,"code":"INVALIDATED"}`.
6. **Aprobar la versión nueva:** `{"allowed":true,…}`.
7. **Auditoría encadenada:** 2 eventos, `{"ok":true}`.
8. Cierra con: “La demo terminó: nada se ejecutó sin aprobación válida.”

## Qué prueba de verdad

- El flujo completo offline del runtime (`createOfflineRuntime`): parseo del XML sintético → reglas R1–R8 → armado y congelado de la propuesta con hash canónico → compuerta que **niega por defecto** → aprobación válida atada al hash → **invalidación al editar** → re-aprobación → verificación de la cadena de auditoría.
- Que el diseño de la compuerta (aprobación ligada a `content_hash`, versión nueva mata la aprobación anterior) funciona tal como se describe en la spec.
- Que el repo queda ejecutable de punta a punta sin red, sin servicios externos.

## Qué NO prueba

- **No es la consola real:** no levanta el servidor HTTP (`dev:console`), no toca la UI (`public/index.html`) ni la API (`server.ts`/`api.ts`). Es un script de terminal.
- **Integraciones reales:** no habla con Hacienda, Gmail, UiPath ni Power Automate; los puertos son stubs en memoria (firma digital simulada, Hacienda siempre “aceptada”, contribuyente/CABYS/cuenta fijos), tal como el propio runtime documenta.
- **Persistencia:** stores en memoria; no prueba Postgres, migraciones ni `fiscal-outbox` con entrega real.
- **Firma XAdES real:** el adaptador offline solo detecta el texto “firma alterada”; no verifica criptografía.
- **Auditoría completa:** la cadena valida, pero solo tiene 2 eventos (`PROPOSAL_CREATED`); las decisiones de aprobación/edición no se agregan a la cadena en este camino, así que no demuestra la trazabilidad “correo → fila” de la spec.
- **Sin aserciones:** el script imprime resultados; si la compuerta hubiera respondido `allowed:true` en el paso 3, la demo igual habría terminado “bien”. Es demostración, no test con asserts.

## Hallazgos

1. La demo corre limpia y muestra exactamente el guion esperado de la compuerta (negar → aprobar → editar invalida → re-aprobar).
2. Honestidad de alcance: el nombre “e2e” aplica solo al e2e *offline*; no cubre consola web ni integraciones. Conviene que el README lo diga con la misma claridad que el comentario de `demo.ts`.
3. La auditoría en la demo cubre solo la creación de propuestas; si se quiere mostrar la vista “¿Por qué?” encadenada (ingesta, reglas, aprobación, ejecución), habría que auditar también las decisiones de la compuerta.
4. Al ser un script sin asserts, conviene complementarlo con un test (vitest) que verifique los mismos pasos, para que no pase en silencio una regresión.

## Veredicto

**Funciona** (en su alcance declarado: demo offline del flujo ingesta → reglas → propuesta → compuerta → invalidación → re-aprobación → auditoría). No funciona como prueba del e2e real con consola web e integraciones externas, que aún no está demostrado por este comando.
