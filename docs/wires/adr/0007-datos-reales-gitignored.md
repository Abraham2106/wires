# 0007 · Datos reales de facturas fuera del repo: solo hashes, etiquetas y métricas

- **Estado:** Propuesto (diseño; aún no implementado)

## Contexto

Los XML reales de facturas contienen datos fiscales y personales. El repo es público y las credenciales o certificados nunca deben subirse.

## Decisión

Los casos reales viven en `evals/wires/cases/`, que está en `.gitignore`. Al repo suben solo los hashes, las etiquetas humanas (`labels.csv`) y las métricas medidas. Los casos sintéticos van marcados como sintéticos en el nombre y en el README de la carpeta. Nunca se commitean `.env`, certificados `.p12`/`.pem`/`.key` ni tokens.

## Consecuencias

- El set real se puede citar y auditar por hash y etiqueta sin exponer datos.
- Quien no tenga los XML no puede reproducir el set exacto, solo los sintéticos.
- Las métricas del README son solo las medidas sobre el set real, con fecha.
