# 40 · DevOps: lint mínimo viable

- **Fecha:** 14 dic 2026 · **Repo:** `wires` · **Tarea acotada:** solo lectura.
- **Restricción respetada:** no se editó código ni configuración, no se instaló nada, no se tocó git. El único archivo escrito es este informe.
- **Entorno:** Node v24.22.3 local (CI usa Node 22), pnpm 10.33.4 vía corepack, TypeScript 5.9.3 desde `node_modules`.

## Contexto

`wires` es un monorepo pnpm (`packages/*` + `apps/*`) con **8 paquetes del workspace** (4 librerías: `core`, `approval-gate`, `wires-core`, `fiscal-outbox`; 4 apps: `wires-agent`, `wires-console`, `wires-mcp`, `wires-pad-bridge`) y **73 archivos `.ts` / 5 467 líneas** fuera de `node_modules` (51 archivos y 3 853 líneas en `packages/`, 22 y 1 614 en `apps/`; queda `vitest.config.ts` en la raíz).

TypeScript ya es estricto (`tsconfig.base.json`: `strict`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`, `isolatedModules`, `noEmit`), pero **no hay ninguna herramienta de lint**: ni ESLint, ni Biome, ni oxlint, ni Prettier. Los únicos gates automáticos son `tsc --noEmit` por paquete, `vitest`, `pnpm audit` y gitleaks.

El objetivo de este informe es una adopción corta y de alto valor: reglas type-aware que atrapen bugs que `tsc` no ve, sin reglas de estilo y sin ahogar el repo.

## Hallazgos (con evidencia)

1. **No hay lint de ninguna clase.**
   - Glob/búsqueda de `eslint.config.*`, `.eslintrc*`, `biome.json*`, `oxlint*`, `prettier*`, `.prettierrc*`: sin resultados fuera de `reports/`.
   - `pnpm-lock.yaml` no contiene entradas de `eslint`, `@eslint/js`, `typescript-eslint`, `biome`, `oxlint` ni `prettier`.
   - `node_modules/.bin` solo tiene `tsc`, `tsserver`, `tsx`, `vite`, `vitest`.
   - Ningún `package.json` (raíz ni paquetes) tiene script `lint`; `.github/workflows/ci.yml` no tiene paso de lint (jobs: `verify`, `audit`, `secret-scan`, `windows-pad`).

2. **El hueco real de `tsc` son las promesas mal usadas.** TypeScript permite pasar `async (req, res) => {…}` donde se espera un callback `void`; la promesa devuelta se descarta y una excepción asíncrona queda como *unhandled rejection* (con Node 22, por defecto el proceso termina). `no-floating-promises` y `no-misused-promises` cubren exactamente esa clase de bug, que el typecheck no puede ver por diseño.

3. **Hay al menos un hit real de `no-misused-promises` en el árbol actual:** `apps/wires-console/src/server.ts:21` pasa un callback `async` a `http.createServer`. El cuerpo tiene `try/catch`, pero la promesa sigue flotando: si el `catch` vuelve a lanzar (por ejemplo al escribir la respuesta en un socket ya cerrado) o si un refactor mueve una línea fuera del `try`, la caída es un unhandled rejection. No hay test del servidor HTTP (los tests de la consola cubren `api.ts`).

4. **Línea base heurística de `no-floating-promises` casi limpia** (sin poder correr ESLint): 0 expresiones `void`, 0 `.then(` en posición de sentencia (el único `.then` está asignado al `Map` en `packages/core/src/keyed-lock.ts:15`), 0 `forEach/map/filter(async …)`, 0 `setTimeout/setInterval(async …)`, y los entrypoints usan top-level `await` (`apps/wires-agent/src/main.ts:13,19`, `apps/wires-mcp/src/main.ts:5`, `apps/wires-console/src/cli.ts:7,9`, `demo.ts:22`, `server.ts:90`). La cantidad exacta de violaciones es desconocida porque ESLint no está instalado y no se puede instalar.

5. **`no-misused-promises` no debería generar ruido en tests ni en MCP:** los callbacks de `it(…, async …)` de vitest aceptan promesas, y `server.setRequestHandler(…)` (`apps/wires-mcp/src/server.ts:17,25`) espera callbacks que devuelven promesa. El caso de `http.createServer` es el patrón a corregir, no a silenciar.

6. **`only-throw-error` nace limpio:** los 68 sitios de `throw` lanzan `Error`, `HttpError`, `XmlIngestError` o `RangeError` (subclases de `Error`); ninguno lanza strings u objetos sueltos.

7. **`switch-exhaustiveness-check` hoy no tiene dónde lucirse:** el único `switch` (`packages/wires-core/src/xml/safe-parse.ts:92`) discrimina por `string | null`, no por una unión de literales. Es barata de mantener y protege los `switch` futuros sobre uniones de estados (`OutboxEstado`, `DocumentEstado`, códigos de regla), donde olvidar un caso sí es un bug.

8. **Requisito para `projectService`:** cada archivo `.ts` tiene que pertenecer a un `tsconfig`. Los 8 paquetes incluyen `src/**/*.ts` + `tests/**/*.ts`, y el tsconfig raíz cubre `packages/**` + `apps/**`. La excepción es `vitest.config.ts`, que no cae en ningún `include`: con `projectService: true` ESLint fallaría al parsearlo. Hay que agregarlo al tsconfig raíz (cierra además un hueco de typecheck ya señalado en `reports/wave-01/45-lint-typecheck.md`) o usar `allowDefaultProject`.

9. **`react-hooks/exhaustive-deps` no aplica:** no hay `react` ni `react-dom` en el lockfile ni en ningún `package.json`; la consola es HTML estático servido por `node:http`. Si algún día entra React, ese plugin se agrega aparte, no ahora.

10. **`eslint .` desde la raíz evita el problema de `--if-present`:** el typecheck actual es opt-in por paquete (`pnpm -r --if-present run typecheck`), así que un paquete nuevo sin script se omite en silencio. Unlint a nivel raíz con ignores explícitos cubre automáticamente cualquier paquete o carpeta futura.

11. **`no-unused-vars` puede duplicarse con `tsc`:** `tsc --noEmit -p tsconfig.json --noUnusedLocals --noUnusedParameters` hoy da `exit=0` (lo corrí, es solo lectura). Si se activan esas banderas en `tsconfig.base.json` (propuesta de wave-01), conviene apagar `@typescript-eslint/no-unused-vars` para tener una sola fuente de verdad.

12. **Límite esperable del lint:** no reemplaza tests ni revisión. Ejemplo actual fuera de su alcance: `keyed-lock.ts:15` guarda en el `Map` el resultado de `previous.then(…)`, pero `:21` compara contra `current`, así que la entrada nunca se borra (fuga por clave). Ninguna regla propuesta lo detecta.

## Riesgos

1. **Ruido por el preset completo `recommendedTypeChecked`:** `no-unsafe-*` y compañía sobre `JSON.parse`/`unknown` generarían decenas de hallazgos poco accionables. Usar `recommended` (sin tipos) + 5 reglas type-aware elegidas.
2. **Lentitud si se configura mal:** `parserOptions.project` con todos los tsconfig a la vez es el antipatrón clásico. `projectService: true` resuelve el tsconfig más cercano por archivo y es la forma recomendada.
3. **Reglas de estilo:** sin Prettier, cualquier regla de formato/orden de imports produce un diff masivo que no aporta. No incluirlas.
4. **Doble fuente de verdad con `tsc`:** `no-unused-vars`, extensión `.js` en imports o `consistent-type-imports` ya los cubren `noUnused*` y `verbatimModuleSyntax`/`moduleResolution: NodeNext`. Duplicarlos suma mantenimiento.
5. **Promesas “a propósito”:** si hay fire-and-forget legítimo, exigir `void promesa;` explícito (la regla lo permite por defecto) y un comentario del porqué; nunca apagar la regla globalmente.
6. **Archivos TS huérfanos:** cualquier `scripts/*.ts` o `evals/*.ts` futuro fuera de un tsconfig rompe el parseo de ESLint. Es un recordatorio útil, pero hay que documentarlo.
7. **`no-console` es preferencia, no bug:** si molesta, es la primera regla a sacar; en librerías es razonable, en entrypoints se exceptúa.
8. **Deriva de versiones:** ESLint 9 flat config y typescript-eslint v8 son compatibles con lo propuesto; si al instalar hay versiones mayores, hay que leer su guía de migración antes de copiar el config.
9. **Lint sin CI se pudre:** si se agrega el script pero no el paso en `verify`, en dos semanas hay violaciones nuevas.
10. **Falsa sensación de seguridad:** un lint verde no prueba corrección; los hallazgos 3 y 12 son la muestra.

## Propuestas

### A. Elección de herramienta

**ESLint 9 (flat config) + `typescript-eslint`.** Es la única combinación conocida que da reglas type-aware como `no-floating-promises` y `no-misused-promises`, que son el motivo principal de adoptar lint acá.

- **Biome:** rápido y sin configuración, pero (según su estado conocido) su lint no usa el programa de tipos; no puede detectar promesas flotantes ni callbacks `async` en posiciones `void`. Si al momento de adoptar ya soporta reglas type-aware equivalentes, reevaluarlo.
- **oxlint:** excelente velocidad para reglas sintácticas, pero tampoco cubre type-aware (misma advertencia: verificar el estado actual antes de descartarlo).
- **Prettier:** no es lint. Si se quiere formato uniforme, va como herramienta aparte, después, con `eslint-config-prettier` para desactivar las reglas de estilo de ESLint.

### B. Archivo de configuración propuesto

`eslint.config.js` (en la raíz; es JS para no sumarlo al typecheck):

```js
// eslint.config.js
import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  // 1. Qué no se lintea.
  {
    ignores: ["node_modules/**", "**/dist/**", "coverage/**", "reports/**"],
  },

  // 2. Todo el código TS del repo (paquetes, apps y config raíz).
  {
    files: ["**/*.ts"],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: {
      parserOptions: {
        // Usa el tsconfig más cercano a cada archivo. Requiere que
        // vitest.config.ts esté en el include del tsconfig raíz.
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // Las dos que atrapan bugs que tsc no ve:
      // promesas olvidadas y callbacks async donde se espera void.
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",

      // Baratas una vez que el programa de TS ya está cargado:
      "@typescript-eslint/await-thenable": "error",
      "@typescript-eslint/only-throw-error": "error",
      "@typescript-eslint/switch-exhaustiveness-check": "error",

      // Estilo mínimo que evita bugs. Nada de formato: eso no es lint.
      eqeqeq: ["error", "always"],
      "no-var": "error",
      "prefer-const": "error",
      "no-eval": "error",
      "no-implied-eval": "error",
      "no-new-func": "error",
    },
  },

  // 3. Los entrypoints de terminal imprimen; el resto del código no.
  {
    files: ["**/*.ts"],
    ignores: [
      "apps/wires-console/src/server.ts",
      "apps/wires-console/src/cli.ts",
      "apps/wires-console/src/demo.ts",
      "apps/wires-agent/src/main.ts",
    ],
    rules: { "no-console": "error" },
  },
);
```

Instalación (raíz, como devDependencies) y scripts:

```sh
pnpm add -D eslint @eslint/js typescript-eslint
```

```json
"scripts": {
  "lint": "eslint . --max-warnings=0",
  "lint:fix": "eslint . --fix"
}
```

Y en `tsconfig.json` raíz, para que `projectService` encuentre `vitest.config.ts`:

```json
"include": ["packages/**/*.ts", "apps/**/*.ts", "vitest.config.ts"]
```

### C. Integración al CI

Un solo paso en el job `verify` (Ubuntu), **después del typecheck y antes de los tests** para fallar temprano:

```yaml
      - name: Lint
        run: pnpm lint
```

- No hace falta duplicarlo en `windows-pad`: el lint es independiente de la plataforma y ese job ya valida instalación + typecheck en Windows. Duplicarlo solo gasta minutos.
- No hace falta un job separado: el `verify` ya instala dependencias y tiene el cache de pnpm caliente. Si el lint creciera a minutos, se separa; hoy no.
- Con 73 archivos y 8 tsconfig no se justifica `--cache`. Si el árbol crece, `eslint . --cache --cache-location node_modules/.cache/eslint` y agregar `.eslintcache` al `.gitignore` (hoy no está).
- `--max-warnings=0` deja la puerta cerrada a que una regla “temporalmente en warning” se quede para siempre.

### D. Migración sin ahogar el repo

1. **Fase 0 (un solo PR):** instalar dependencias, agregar `eslint.config.js`, los dos scripts y `vitest.config.ts` al tsconfig raíz. Corregir `apps/wires-console/src/server.ts:21` envolviendo el handler:

   ```ts
   const handleRequest = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
     // …cuerpo actual con su try/catch…
   };
   const server = http.createServer((req, res) => {
     handleRequest(req, res).catch((err: unknown) => {
       // Último recurso: nunca un unhandled rejection.
       if (!res.headersSent) res.writeHead(500);
       res.end();
       console.error(err);
     });
   });
   ```

2. **Fase 1 (mismo PR o el siguiente):** correr `pnpm lint` y arreglar lo que salga. La expectativa es baja (1 hit confirmado por heurística; el resto desconocido). Si hay más de ~20 hallazgos: no deshabilitar reglas en masa; mantener las 5 type-aware en `error`, bajar temporalmente el preset `recommended` a `warning` (o usar `--max-warnings=<n>` como ratchet) y limpiar por paquete. Si la versión de ESLint instalada soporta *bulk suppressions*, usarlas como ratchet temporal en vez de docenas de `eslint-disable`.
3. **Fase 2:** agregar el paso de CI y exigir el job `verify` en la protección de rama. A partir de acá, cada PR paga el costo.
4. **Fase 3 (opcional):** activar las banderas extra de `tsconfig` de `reports/wave-01/45-lint-typecheck.md` y apagar `@typescript-eslint/no-unused-vars`; evaluar `no-unnecessary-condition` recién cuando el código esté limpio.

**Qué evitar para no ahogar el repo:** el preset `recommendedTypeChecked` completo; reglas de formato/orden; `eslint-plugin-import`; reglas en `warning` permanentes; `eslint-disable` por archivo sin justificación; lint por paquete (rompe la cobertura automática); y sumar React/JSX hoy, que no existe.

## Qué no verifiqué

- **No corrí ESLint:** no está instalado y la tarea prohíbe instalar. Los conteos exactos de violaciones son desconocidos; solo verifiqué patrones indirectos y el chequeo `tsc --noUnusedLocals --noUnusedParameters` (`exit=0`).
- **No validé el `eslint.config.js` propuesto en ejecución:** es sintaxis flat config estándar + helper de typescript-eslint, pero no se ejecutó.
- **No verifiqué versiones publicadas actuales** de ESLint, `@typescript-eslint`/`typescript-eslint`, `@eslint/js`, Biome u oxlint al 14 dic 2026; el rango de compatibilidad asumido es ESLint 9 + typescript-eslint 8+.
- **No corrí `pnpm lint`, `pnpm typecheck` ni `pnpm test`** como comandos (aunque pnpm está disponible): no hay script de lint y el resto está fuera de alcance. El chequeo de tipos de la raíz lo usé solo con banderas extra.
- **No probé `projectService` con este repo:** asumí que cada tsconfig de paquete resuelve sus archivos, verificado leyendo los `include`; `vitest.config.ts` es el único huérfano.
- **No verifiqué los jobs de GitHub Actions en una corrida real**, solo el YAML; tampoco la protección de rama.
- **No verifiqué el comportamiento de ESLint en Windows** ni la integración con el editor (extensión de VS Code).
- **No corrí los tests**, así que no sé si algún callback `async` de test produce un hit que no preví.
