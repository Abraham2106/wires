# 0005 · Power Automate se lanza localmente por URL y con el diálogo de confirmación

- **Estado:** Propuesto (diseño; aún no implementado)

## Contexto

Power Automate for desktop gratis corre atendido en Windows y no se puede disparar desde la nube. Sí se puede lanzar por la URL `ms-powerautomate:/console/flow/run` con argumentos de texto, número o booleano, y por defecto pide confirmar cada ejecución externa.

## Decisión

`apps/wires-pad-bridge` arma la URL y lanza `RegistrarCompra` después de la aprobación, con un solo argumento: el id de la propuesta. El diálogo de confirmación de Power Automate queda encendido como segundo control humano.

## Consecuencias

- La salida depende de una máquina Windows encendida y de una persona que confirme.
- No hay registro desatendido ni disparo desde la nube; las corridas pendientes se pueden relanzar.
- El puente debe leer el archivo de resultado antes de cerrar el elemento de cola como exitoso.
