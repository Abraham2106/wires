# 45 · Lint y typecheck

- **Fecha de lectura:** 13 dic 2026
- **Alcance:** configuración de TypeScript, scripts de la raíz y de cada paquete, CI y ausencia de lint en `wires` (solo lectura). Se ejecutaron únicamente comandos de chequeo de tipos (`tsc --noEmit`), que no escriben archivos.
- **Restricción respetada:** no se editó código ni configuración, no se instaló nada y no se tocó ningún otro archivo. El único archivo escrito es este informe.
- **Entorno de ejecución:** Node v24.22.3 local (`engines` declara `>=22`; CI usa Node 22) y TypeScript 5.9.3 desde `node_modules`. `pnpm` no está disponible en este shell, así que los comandos que lo usan se simularon ejecutando exactamente el `tsc` subyacente.

## Contexto

`wires` es un monorepo pnpm (`pnpm-workspace.yaml`: `packages/*` y `apps/*`) con 68 archivos `.ts` (67 bajo `packages/` y `apps/`, más `vitest.config.ts` en la raíz). No hay archivos `.js`, `.mjs`, `.jsx` ni `.tsx` de código: es TypeScript puro.

La configuración de tipos es centralizada:

| Pieza | Estado |
| --- | --- |
| `tsconfig.base.json` | `target`/`lib` ES2022, `module`/`moduleResolution` NodeNext, `strict: true`, `noUncheckedIndexedAccess: true`, `verbatimModuleSyntax: true`, `isolatedModules: true`, `noEmit: true`, `skipLibCheck: true`, `types: ["node"]` |
| `tsconfig.json` (raíz) | extiende la base; `include: ["packages/**/*.ts", "apps/**/*.ts"]` |
| `tsconfig.json` por paquete (7) | todos idénticos: extienden la base e incluyen `src/**/*.ts` y `tests/**/*.ts` |
| `package.json` (raíz) | `typecheck`: `pnpm -r --if-present run typecheck`; `test`: `vitest run` |
| CI (`.github/workflows/ci.yml`) | typecheck en `ubuntu-latest` y `windows-latest`, tests en Ubuntu, `pnpm audit --audit-level=high` y gitleaks |
| Lint | **no existe**: sin ESLint, Prettier, Biome u oxlint (ni configuración ni dependencia), sin script `lint` y sin paso de lint en CI |

## Hallazgos

### 1. No hay lint de ninguna clase

- Búsqueda de `eslint.config.*`, `.eslintrc*`, `biome.json*`, `oxlint*`, `prettier*` y `.prettierrc*`: sin resultados.
- `pnpm-lock.yaml` no contiene `eslint`, `prettier`, `biome` ni `oxlint`.
- Ningún `package.json` tiene script `lint`, y `.github/workflows/ci.yml` no tiene paso de lint.
- Los únicos gates automáticos hoy son `tsc --noEmit` (por paquete), `vitest`, `pnpm audit` y gitleaks.

### 2. El typecheck raíz cubre hoy los 7 paquetes, pero por opt-in

`pnpm typecheck` ejecuta `pnpm -r --if-present run typecheck` (`package.json:17`). Los 7 paquetes del workspace declaran exactamente `"typecheck": "tsc --noEmit -p tsconfig.json"`, así que hoy no queda ninguno afuera. Ejecuté ese mismo comando por paquete con TypeScript 5.9.3:

```text
packages/core exit=0       packages/approval-gate exit=0   packages/wires-core exit=0
apps/wires-agent exit=0     apps/wires-console exit=0       apps/wires-mcp exit=0
apps/wires-pad-bridge exit=0
```

El problema es `--if-present`: si mañana se agrega un paquete (o un script con otro nombre), se omite en silencio y el typecheck sigue en verde. No hay ninguna verificación de que todos los paquetes del workspace tengan el script. No pude correr el comando literal `pnpm typecheck` porque `pnpm` no está instalado en este shell; corrí los 7 `tsc` idénticos más el `tsc` de la raíz.

### 3. El `tsconfig.json` de la raíz lo ejecuta nadie, y `vitest.config.ts` no tiene tipos

- `tsc --noEmit -p tsconfig.json` en la raíz pasa (exit 0) y cubre los 67 archivos de `packages/` y `apps/`.
- Ningún script ni documento lo referencia: el typecheck real va por paquete. Es configuración muerta.
- `vitest.config.ts` (raíz) no cae en el `include` del tsconfig raíz (`tsconfig.json:3` solo lista `packages/**` y `apps/**`) ni en el de ningún paquete. **No lo typechequea nada.** Lo mismo pasaría con futuros `scripts/*.ts`, `evals/*.ts` o `rpa/*.ts`.

### 4. Strictness efectiva

`strict: true` (`tsconfig.base.json:8`) ya activa `strictNullChecks`, `noImplicitAny`, `useUnknownInCatchVariables`, `strictFunctionTypes`, etc. Además está `noUncheckedIndexedAccess: true` (más estricto que el default). Faltan las banderas "de familia estricta" que `strict` no incluye.

### 5. Banderas estrictas candidatas, medidas contra el árbol actual

Corrí el tsconfig raíz con cada bandera extra por CLI (los 68 archivos menos `vitest.config.ts`):

| Bandera | Errores hoy |
| --- | --- |
| `noImplicitOverride` | 0 |
| `noFallthroughCasesInSwitch` | 0 |
| `noImplicitReturns` | 0 |
| `noUnusedLocals` | 0 |
| `noUnusedParameters` | 0 |
| `noPropertyAccessFromIndexSignature` | 0 |
| `allowUnreachableCode: false` | 0 |
| `allowUnusedLabels: false` | 0 |
| `noUncheckedSideEffectImports` | 0 |
| `exactOptionalPropertyTypes` | **1** (`apps/wires-console/src/api.ts:142`, TS2379: un `motivo?: string | undefined` no es asignable a `motivo?: string`) |
| `erasableSyntaxOnly` (TS 5.8) | **6** (parameter properties en `approval-gate/src/gate.ts:26-27`, `console/src/http-utils.ts:7-8`, `wires-core/src/ingest.ts:45` y `wires-core/src/xml/safe-parse.ts:29`) |

`erasableSyntaxOnly` no es urgente porque el proyecto corre con `tsx`, no con el type stripping de Node; solo importa si algún día se ejecuta `node archivo.ts` directamente.

### 6. Imports `.js`

- 100 imports relativos estáticos, **100 con extensión `.js`**; 0 con `.ts`.
- 2 imports dinámicos relativos (`apps/wires-console/src/cli.ts:4` y `:6`), ambos con `.js`.
- `moduleResolution: NodeNext` ya obliga a esto a nivel de `tsc`; no hace falta una regla de lint para cuidarlo.

### 7. `verbatimModuleSyntax`

Está activo (`tsconfig.base.json:14`) y `tsc` ya rechaza un tipo importado sin `type` (TS1484). El código lo respeta (p. ej. `approval-gate/src/gate.ts:7-13` mezcla valores y `type` en el mismo import). Una regla de lint tipo `consistent-type-imports` sería redundante.

### 8. Scripts por paquete

- `typecheck`: en los 7 paquetes.
- `test`: solo en `packages/core`, `packages/approval-gate` y `packages/wires-core`. Las 4 apps tienen tests (`apps/*/tests/*.test.ts`) pero no script `test`; `pnpm test` desde la raíz sí los corre por el `include` de `vitest.config.ts`, pero `pnpm --filter @wires/console test` no existe.
- `lint`: en ninguno.

### 9. Estado del código frente a un lint mínimo

Búsquedas sobre los 68 archivos: 0 `any` explícitos, 0 `@ts-ignore`/`@ts-expect-error`/`@ts-nocheck`, 0 aserciones no-nulas (`!`), 0 `==`/`!=`, 0 `var`, 0 `void expr`, 0 `.then(`. Los `console.*` aparecen solo en entrypoints y demo de apps (`wires-agent/src/main.ts`, `wires-console/src/{server,demo,cli}.ts`), no en paquetes de librería. Un baseline de lint razonable nace casi limpio.

## Riesgos

1. **Paquete nuevo invisible al typecheck:** `--if-present` convierte un script faltante en verde silencioso; el gate no garantiza cobertura total.
2. **Archivos TS fuera de paquetes sin tipos:** `vitest.config.ts` hoy, y cualquier `scripts/`, `evals/` o `rpa/` en TypeScript mañana, no los revisa nadie.
3. **Configuración duplicada:** los 7 `tsconfig.json` son idénticos; una carpeta nueva (`scripts/`) obliga a tocar 8 configs o queda afuera.
4. **Deriva de strictness:** las 9 banderas que hoy dan 0 errores van a acumular violaciones con cada feature; activarlas después cuesta más que ahora.
5. **Clases de bug que `tsc` no ve y el lint sí:** promesas flotantes (crítico en la compuerta y el outbox), promesas usadas como callbacks, `switch` no exhaustivo sobre uniones, imports sin uso (si no se activan las banderas), `console` en librerías, `throw` de no-errores.
6. **Adopción de ESLint con type-checking:** mal scoped puede volver el CI lento y ruidoso; hay que limitarlo a reglas de alto valor.
7. **Reglas de estilo:** sin Prettier, agregar reglas estilísticas de ESLint generaría un diff masivo que no aporta; conviene evitarlas.
8. **`exactOptionalPropertyTypes`:** hoy falla en un solo lugar; dejarlo para después multiplica los lugares a corregir.
9. **`skipLibCheck: true`:** oculta errores de tipos de dependencias (trade-off consciente de velocidad; no se recomienda cambiar ahora).
10. **`types: ["node"]` y `lib: ES2022`:** la consola no tiene tipos de DOM; si algún día se agrega UI de navegador habrá que separar un tsconfig para eso.

## Propuestas

### Typecheck (sin dependencias nuevas)

1. **Hacer autoritativo el tsconfig raíz:** cambiar el script raíz a `"typecheck": "tsc --noEmit -p tsconfig.json"` (un proceso, cubre automáticamente paquetes futuros) y conservar `"typecheck:packages": "pnpm -r --if-present run typecheck"` para la corrida por paquete. Si se prefiere no cambiar el actual, agregar el `tsc` raíz como paso adicional de CI.
2. **Ampliar el `include` raíz:** `["packages/**/*.ts", "apps/**/*.ts", "vitest.config.ts", "scripts/**/*.ts"]` para que `vitest.config.ts` y futuros scripts tengan tipos.
3. **Activar en `tsconfig.base.json` las 9 banderas que hoy dan 0 errores:** `noImplicitOverride`, `noFallthroughCasesInSwitch`, `noImplicitReturns`, `noUnusedLocals`, `noUnusedParameters`, `noPropertyAccessFromIndexSignature`, `allowUnreachableCode: false`, `allowUnusedLabels: false`, `noUncheckedSideEffectImports`.
4. **Corregir `apps/wires-console/src/api.ts:142` y activar `exactOptionalPropertyTypes`** (1 error hoy).
5. **Opcional:** `erasableSyntaxOnly` solo si se quiere garantizar compatibilidad con el type stripping nativo de Node; hoy implicaría sacar 6 parameter properties.

### Lint (mínimo, sin ahogar)

6. **ESLint 9 flat config** en `eslint.config.js` (JS, para no sumarle un archivo más al typecheck) con `@eslint/js`, `typescript-eslint` y `eslint` como devDependencies de la raíz. Script raíz: `"lint": "eslint . --max-warnings=0"`. Un solo paso en CI (Ubuntu, después del typecheck).
7. **Set mínimo de reglas:**
   - `typescript-eslint` `recommended` (sin el preset type-checked completo).
   - Type-aware, con `parserOptions.projectService: true`: `@typescript-eslint/no-floating-promises`, `no-misused-promises`, `await-thenable` y `switch-exhaustiveness-check` (útil con las uniones de reglas/estados).
   - Core: `eqeqeq`, `no-var`, `prefer-const`, `no-eval`, `no-implied-eval`, `no-new-func`.
   - `no-console` desactivado en `apps/wires-console/src/{demo,cli,server}.ts` y `apps/wires-agent/src/main.ts`, activado en `packages/`.
   - Nada estilístico: sin reglas de formato, comillas, indentación ni orden de imports. Si entra Prettier, sumar `eslint-config-prettier`.
   - No duplicar `no-unused-vars` si se activan `noUnusedLocals`/`noUnusedParameters` de `tsc` (una sola fuente de verdad; `tsc` ya ignora parámetros con prefijo `_`).
8. **Alternativa más liviana:** oxlint con la categoría `correctness` (un solo paquete, cero config). Trade-off: no cubre reglas type-aware como `no-floating-promises`. Si se elige una sola herramienta, recomiendo ESLint por ese motivo.
9. **Unificar scripts `test`:** agregar `"test": "vitest run"` a las 4 apps (o documentar explícitamente que los tests se corren solo desde la raíz).
10. **Orden sugerido:** (a) tsconfig raíz + banderas + `exactOptionalPropertyTypes`; (b) baseline de ESLint con las 4 reglas type-aware; (c) limpiar hallazgos; (d) recién después evaluar reglas adicionales.

## Qué no verifiqué

- **No corrí el comando literal `pnpm typecheck` ni `pnpm test`:** `pnpm` no está instalado en este shell. Corrí los 7 `tsc -p <paquete>/tsconfig.json` y el `tsc -p tsconfig.json` raíz, que son exactamente lo que ejecutan esos scripts.
- **No corrí ESLint:** no existe ni está instalado, y la tarea prohíbe instalar dependencias. Los conteos de violaciones de las reglas propuestas (`no-floating-promises`, `no-misused-promises`, `switch-exhaustiveness-check`, etc.) son desconocidos; solo verifiqué patrones indirectos (0 `void`, 0 `.then(`, 0 `any`, 0 aserciones no-nulas).
- **No corrí los tests** (fuera de alcance).
- **No verifiqué el typecheck bajo Node 22:** localmente hay Node v24.22.3; el CI fija Node 22 y no lo simulé.
- **No verifiqué el comportamiento del editor (VS Code):** qué tsconfig usa para `vitest.config.ts` no lo comprobé.
- **No evalué formato ni estilo** (líneas, comillas, orden de imports): no hay herramienta que los defina hoy.
- **No verifiqué los 4 jobs de CI en GitHub Actions:** leí el YAML, no una corrida real.
