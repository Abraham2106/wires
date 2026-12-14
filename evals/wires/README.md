# Set de evaluación de wires

Casos y etiquetas humanas para medir qué tan bien wires clasifica facturas electrónicas costarricenses y propone una acción (`ACCEPT`, `PARTIAL` o `REJECT`), una cuenta contable y un código CABYS.

La regla del proyecto: **datos reales antes que demos, y nada sintético presentado como real**. Los números solo se reportan cuando están medidos sobre casos reales.

> **Aviso:** este set es material de prueba. No constituye certificación oficial del Ministerio de Hacienda de Costa Rica ni de ninguna herramienta de RPA.

## Importación privada

Desde la raíz, ejecutar `corepack pnpm cases` para crear y validar la carpeta local vacía o revisar sus XML. Con `corepack pnpm cases "ruta/a/carpeta-autorizada"` se copian únicamente los XML legibles del primer nivel que pasan el parser de wires. Los archivos se guardan con el SHA-256 de sus bytes como nombre, sin sobrescribir y sin imprimir rutas, claves ni contribuyentes.

Se excluyen duplicados por clave, nombres marcados como sintéticos y fixtures conocidos por hash o clave. El parser verifica estructura, versión y límites de XML. La procedencia, el permiso de uso y la firma requieren verificación independiente. La importación no crea etiquetas ni calcula métricas. El código de salida 1 indica archivos inválidos, sintéticos o un error de importación. Revisar los contadores antes de evaluar.

## Estructura

```text
evals/wires/
├── README.md          # este archivo
├── labels.csv         # etiquetas humanas (se versiona)
├── cases/             # XML reales (gitignored; nunca se versiona)
└── synthetic/         # casos sintéticos marcados como tales (se versionan)
```

- **`cases/`**: XML de facturas reales que ya recibiste en tu Gmail, o de una pyme que dio permiso por escrito. Está en `.gitignore` (`evals/wires/cases/`): al repo solo suben hashes, etiquetas y métricas. En esta carpeta local también se pueden guardar PDF y metadatos mínimos, nunca credenciales.
- **`labels.csv`**: una fila por caso, etiquetada **a mano antes** de correr el agente, para que la etiqueta no se contamine con la respuesta del modelo.
- **`synthetic/`**: casos construidos a partir de fixtures sintéticos, con `synthetic` en el nombre del archivo y en el `case_id`. Ver `synthetic/README.md`.

## Formato de `labels.csv`

```text
case_id,clave_sha256,accion_esperada,cuenta_contable,cabys,motivo,fecha_etiqueta
```

| Columna | Qué lleva |
| --- | --- |
| `case_id` | Identificador del caso. Reales: `real-<n>` o el prefijo del hash. Sintéticos: **siempre** empiezan con `synthetic-`. |
| `clave_sha256` | SHA-256 de la clave del comprobante (o del identificador del caso). **Nunca** la clave en claro. |
| `accion_esperada` | `ACCEPT`, `PARTIAL` o `REJECT`; `NO_RESPONDER` cuando no debe emitirse Mensaje Receptor (duplicado, receptor ajeno). |
| `cuenta_contable` | Cuenta que un humano considera correcta. |
| `cabys` | Código CABYS esperado (13 dígitos) cuando aplique. |
| `motivo` | Explicación corta y sin datos personales. |
| `fecha_etiqueta` | Fecha ISO 8601 (`AAAA-MM-DD`) en que se etiquetó. |

Las filas actuales corresponden a los XML sintéticos de `synthetic/` (una por archivo, `case_id` = nombre del archivo) y están marcadas como sintéticas; los valores de cuenta contable y CABYS son ilustrativos y no una recomendación contable. `clave_sha256` es un seudónimo verificable de la clave, no anonimización: no se comparte fuera del equipo.

## Reglas de privacidad

1. **Nunca al repo:** XML reales, PDF, nombres, cédulas, correos, montos identificables, claves en claro ni capturas con datos de la pyme o de sus proveedores.
2. **Solo suben** hashes, etiquetas, métricas agregadas y la documentación del proceso.
3. **`cases/` es local y gitignored.** Se guarda con el permiso correspondiente y se borra cuando termina la evaluación.
4. **No se usan datos personales reales** en ejemplos, tests, README ni mensajes de commit. Los ejemplos usan identificadores de relleno (`0-000-000000`) y proveedores ficticios.
5. **Sin secretos:** nada de `.p12`, tokens de Hacienda, credenciales de Gmail ni contraseñas.
6. El agente no ve el correo completo: el modelo recibe solo los campos permitidos por herramienta. La evaluación tampoco debe copiar correos completos a los prompts.

## Cómo se etiqueta

1. Reunir los XML en `cases/` (local).
2. Calcular el hash de cada caso.
3. Antes de correr el agente, completar `labels.csv` a mano: acción correcta, cuenta, CABYS y motivo.
4. Correr el agente y comparar las propuestas contra la etiqueta.
5. Reportar métricas **medidas** (exactitud de la acción, excepciones detectadas por tipo, plazos, ediciones humanas, filas sin aprobación válida, costo por factura). Si no hay medición, no hay número.

## Meta inicial (no un resultado)

Una meta razonable para la primera versión es al menos **30 casos reales** y **un sintético por cada fila de la tabla de excepciones**. El número que se reporte es el que se haya medido, no esta meta.
