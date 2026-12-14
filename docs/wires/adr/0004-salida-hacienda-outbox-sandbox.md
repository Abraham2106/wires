# 0004 · Salida a Hacienda solo por el outbox fiscal y solo sandbox por defecto

- **Estado:** Propuesto (diseño; aún no implementado)

## Contexto

El Mensaje Receptor acepta o rechaza facturas a nombre de la pyme con sus credenciales. Enviarlo en producción es una decisión de la pyme. Hacienda además puede bloquear la IP 10 minutos si se pasan los límites, así que conviene un único punto con reintentos y circuit breaker.

## Decisión

Toda salida a Hacienda pasa por el outbox fiscal transaccional (`packages/fiscal-outbox`, a crear) y, mientras se desarrolla, solo contra el sandbox de Hacienda. El agente no habla con Hacienda directamente. Enviar en producción requiere una decisión explícita y las credenciales de la pyme.

## Consecuencias

- Los reintentos, el circuit breaker y el registro de la respuesta quedan en un solo lugar.
- Ninguna prueba ni demo manda Mensajes Receptores reales a producción.
- El ambiente de destino debe ser configuración visible, no un valor por defecto silencioso.
