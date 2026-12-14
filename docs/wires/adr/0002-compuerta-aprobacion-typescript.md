# 0002 · Compuerta de aprobación en TypeScript, atada al content_hash

- **Estado:** Propuesto (diseño; aún no implementado)

## Contexto

warden ya resuelve la aprobación atada a un hash en Python (`decide_approval`). wires puede portar esa lógica o llamar al servicio de warden por HTTP. La propuesta que aprueba una persona incluye acción, cuenta contable, XML del Mensaje Receptor y fila del libro; si cualquiera de esos campos cambia, la aprobación anterior no debe servir.

## Decisión

Portar la compuerta a TypeScript en `packages/approval-gate`. Recibe una propuesta, calcula su `content_hash` con `sha256CanonicalJson`, guarda la aprobación con actor, motivo y hash, y responde "permitido" solo si el hash actual coincide con el aprobado. Editar la propuesta crea una versión nueva y deja la aprobación anterior como inválida.

## Consecuencias

- Todo queda en un solo proceso TypeScript, sin un despliegue adicional de warden.
- Hay que mantener paridad de comportamiento con warden y probar: aprobar, editar invalida, negar sin aprobación, actor y motivo obligatorios.
- Ninguna salida (Hacienda o Power Automate) se ejecuta sin una aprobación válida para el hash vigente.
