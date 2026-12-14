# Wave 03 · 17 · Verificación de plazos (`deadline`) con TZ=UTC y TZ=Asia/Tokyo

**Tipo:** verificación acotada de solo lectura. No se editó código, no se tocó git y no se instaló nada (se usó el vitest 3.2.7 ya presente en `node_modules`).
**Fecha:** 2026-12-14.
**Alcance:** `packages/wires-core/src/deadline.ts`, `packages/wires-core/tests/deadline.test.ts`, `packages/wires-core/src/rules/r8-deadline.ts` y `packages/wires-core/src/offline-runtime.ts` (`holidaysAround`, solo lectura).
**Pregunta:** ¿el cálculo de vencimientos en días hábiles de Costa Rica da lo mismo cuando el host corre en `UTC` que cuando corre en `Asia/Tokyo` (UTC+9)?

## Snapshot verificado

SHA-256 de los archivos tal como se leyeron y probaron:

```text
6ddf1bf50e13d2ea9c2e0f0000199afcc752f8f0e12fd00f0f774cc1c0bc70b9  packages/wires-core/src/deadline.ts
88ada8314fd0eeb954723beda3d5e664bbbf4ece1838e3072fd6d64ff92273a1  packages/wires-core/tests/deadline.test.ts
d908f89ab69181f96cb034b50296197c19dd40d13e0ff4e1d56e5c3f8114736e  packages/wires-core/src/rules/r8-deadline.ts
a4ef780c849b7dce7845149a4e8776a3329766efbdfc917a8e725b9df6ee38bf  packages/wires-core/src/offline-runtime.ts
```

Comparado con el snapshot de `reports/wave-02/02-review-wires-core.md`: `deadline.ts` y `deadline.test.ts` cambiaron; `r8-deadline.ts` y `offline-runtime.ts` siguen idénticos. Es decir, la corrección de zona horaria se hizo en el módulo de plazos y sus pruebas, no en sus consumidores.

## Comandos ejecutados

```powershell
# workdir: C:\Users\solan\Documents\Personal\Hacks\wires
$env:TZ = 'UTC'; node ./node_modules/vitest/vitest.mjs run packages/wires-core/tests/deadline.test.ts --reporter=verbose
$env:TZ = 'Asia/Tokyo'; node ./node_modules/vitest/vitest.mjs run packages/wires-core/tests/deadline.test.ts --reporter=verbose
```

## Resultados

| `TZ` | Archivo | Tests | Fallos | Skips | Duración | "Start at" que imprime vitest |
| --- | --- | --- | --- | --- | --- | --- |
| `UTC` | `deadline.test.ts` | 26 | 0 | 0 | 1.24 s | 06:07:37 |
| `Asia/Tokyo` | `deadline.test.ts` | 26 | 0 | 0 | 1.06 s | 15:07:48 |

Distribución (idéntica en ambas corridas): `addBusinessDays` 7, `deadlineFor` 4, `businessDaysBetween` 6, `businessDaysRemaining` 5, `getObservedHolidaysForYear` 4 = **26/26 en verde**.

Las horas de inicio difieren en 9 h exactas (06:07:37 vs 15:07:48), que es el offset UTC+9 de Tokio: confirma que `TZ` sí fue respetado por Node en ambas corridas y no se ejecutó dos veces la misma zona.

## Qué demuestra la independencia de zona horaria

- La suite combina fechas construidas como instantes UTC (`d()` = `Date.UTC(año, mes-1, día, 6)` = medianoche de Costa Rica) con fechas construidas en hora local del host (`new Date(2025, 2, 14, 18, 45)`, `new Date(2025, 11, 31, 23, 59)`, `new Date(2026, 0, 2, 1, 0)`, etc.). Pasar 26/26 con un offset de 0 (`UTC`) y con uno de +9 (`Asia/Tokyo`) demuestra que, para esas entradas, el resultado no depende del calendario local del proceso.
- La razón es de diseño: `deadline.ts` normaliza todo instante al día civil de Costa Rica con offset fijo de −6 h (`civilOf`, líneas 29-34), opera con marcadores UTC (`Date.UTC`, `getUTC*`, `shiftDays`) y devuelve medianoche de CR (`instantOf`, líneas 37-39). Nunca usa getters locales (`getFullYear`, `getMonth`, `getDay`). Costa Rica no aplica horario de verano, así que el offset fijo es correcto.
- Lo que **no** demuestra:
  - No cubre cualquier offset del host. El único test que assertea un resultado a partir de una fecha en hora local (`ignora la hora y devuelve medianoche local`, entrada 18:45) solo cae en el día civil buscado para offsets del host dentro de un rango de aproximadamente (−12:45, +12:15]. `UTC` y `Asia/Tokyo` están dentro; un host en `Pacific/Kiritimati` (+14) quedaría fuera. El resto de las fechas locales se usa solo en pruebas de no-mutación.
  - No fija la regresión exacta de W2-03 (emisión a las 20:00 CR, que en UTC/Tokio cae al día siguiente). La implementación debería manejarla por `civilOf`, pero ninguna prueba lo assertea.
  - No cubre `holidaysAround` de `offline-runtime.ts`, que elige los años de feriados con `date.getFullYear()` (hora local del host): cerca del cambio de año el set de feriados puede cambiar según `TZ` (por lectura de código, no ejecutado en esta verificación).

## Casos borde que faltan

### 1. Cambio de año

- `deadlineFor` cruza año (`lunes 22 dic 2025` → `1 ene 2026`) pero **sin feriados**: el 1 de enero es feriado y el test espera que el cálculo lo ignore. Fija como correcto un resultado fiscalmente erróneo (ya marcado como test #8 en wave-02).
- No hay test que pase feriados de **dos años** (2025+2026) y verifique un vencimiento que cruza el 31 de diciembre. Como la API recibe un solo `Set`, el caller debe unir los años; `getObservedHolidaysForYear` devuelve uno solo.
- No hay test de `businessDaysRemaining` cruzando año con feriados.
- `holidaysAround` (offline-runtime) toma `[año de la fecha, año+1]`: para un vencimiento del año anterior (documento vencido que cruzó el año) se pierden los feriados de diciembre y los días hábiles restantes se desvían en 1 (W2-28 sigue abierto; el archivo no cambió desde wave-02). Además el año se elige en hora local del host, así que el set puede cambiar con `TZ` cerca de medianoche.
- Falta un caso de **año bisiesto** (29 feb).

### 2. Feriado trasladado

- `getObservedHolidaysForYear` (`deadline.ts:171-181`) usa una lista fija de fechas y solo agrega Viernes Santo. No aplica el **traslado a lunes** que hace el calendario oficial de Costa Rica para varios feriados, ni incluye todos los feriados: faltan al menos 12 de octubre y Jueves Santo (wave-02 W2-07 también marcó el 29 de junio). El comentario "aproximados" es honesto, pero R8 depende de esto.
- Las pruebas de feriados solo verifican la presencia de la misma lista hardcodeada que implementa la función, así que no pueden detectar faltantes ni discrepancias contra el calendario oficial.
- Los tests con feriados usan sets ad hoc (`new Set(["2025-03-17"])`): prueban el mecanismo, no el calendario real. No existe el caso "feriado trasladado" (un feriado que oficialmente se observa un lunes aunque la fecha calendario sea otro día).
- Consecuencia: R8 y el vigilante diario pueden contar como hábiles días oficialmente feriados (plazo optimista, riesgo de perder el crédito de IVA) o al revés si se traslada.

### 3. Otros bordes de fecha/hora

- Frontera del día civil: instante justo antes y después de `06:00Z` (medianoche de CR), y el caso de las 20:00 CR.
- `businessDaysRemaining` con vencimiento en sábado, domingo o feriado: el caso especial (0 el mismo día, −1 si ya pasó) no está testeado.
- `addBusinessDays` con `days` negativos (documentado como soportado) y con `days` no entero (`RangeError`): sin test.
- Emisión en fin de semana o feriado (el día de partida no se cuenta): sin test explícito más allá del caso `days = 0`.
- No-mutación de entradas: cubierta; no así la pureza frente a objetos `Date` compartidos entre llamadas.

## Hallazgos

| ID | Sev. | Hallazgo |
| --- | --- | --- |
| H-01 | Alto (a favor) | La dependencia de `TZ` del host señalada en W2-03 parece corregida en `deadline.ts`: 26/26 en UTC y en Asia/Tokyo, con la lógica del día civil de CR explícita. Falta una prueba de regresión con el instante exacto de W2-03 para cerrarlo formalmente. |
| H-02 | Medio | Calendario de feriados aproximado e incompleto (W2-07 sigue abierto): sin traslados oficiales, sin 12 oct ni Jueves Santo. R8 puede quedar optimista. |
| H-03 | Medio | Ventana de años de `holidaysAround` (W2-28 sigue abierto) y selección de año en hora local del host: desvío en documentos vencidos que cruzaron el año y posible efecto de `TZ`. |
| H-04 | Bajo | `deadlineFor` "cruza mes y año" fija como esperado un vencimiento el 1 de enero sin tratar ese feriado. |
| H-05 | Bajo | El test "devuelve medianoche local" en realidad assertea medianoche de Costa Rica (`06:00Z`); bajo Asia/Tokyo eso son las 15:00 JST. Nombre engañoso. |
| H-06 | Bajo | La matriz de TZ se limita a dos offsets; las entradas construidas con hora local solo son seguras dentro de un rango acotado de offsets. |

## Veredicto

**PASS acotado.** Bajo `TZ=UTC` y `TZ=Asia/Tokyo` la suite filtrada de plazos da **26/26 en verde** en ambas corridas: para las entradas probadas, el cálculo de días hábiles es independiente de la zona horaria del host, tanto por diseño (`deadline.ts` trabaja con el día civil de CR a offset fijo) como por ejecución. No se editó código ni se tocó git; este reporte es el único archivo escrito.

Pendientes no bloqueantes para cerrar del todo: agregar la regresión con emisión a las 20:00 CR bajo dos TZ, completar el calendario oficial (feriados trasladados) y cubrir el cambio de año con feriados de dos años concatenados.
