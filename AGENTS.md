# Guía para cambios en robot-t

- Empieza con `rg --files` y `rg -n` restringidos al área del cambio. Las búsquedas respetan `.gitignore` por defecto.
- Usa `src/` para la interfaz, `server/` para la API y la ejecución, y `shared/` para contratos y lógica compartida. Abre las pruebas relacionadas en `tests/` y consulta `scripts/` o `docs/` cuando el cambio los requiera.
- Excluye dependencias, compilaciones y resultados de pruebas de las búsquedas de código. Los directorios `data/` y `.logs/` pueden contener datos privados de ejecución. Para investigar un incidente, limita la lectura a los archivos y fragmentos necesarios.

## Implementación y pruebas en solicitudes separadas

- Por defecto, dedica la solicitud de cambios a implementar el código. Puedes leer, crear o actualizar las pruebas relacionadas y revisar el diff. Deja la ejecución de tests, comprobaciones de tipos, lint, compilación, pruebas manuales y QA de navegador para una solicitud posterior. Si el usuario pide validar en la misma solicitud, sigue su indicación.
- Al terminar la implementación, resume brevemente qué cambió, indica qué queda sin validar y deja los comandos o escenarios de prueba recomendados para que otro modelo pueda continuar. No inicies la validación automáticamente ni pidas confirmación para aplazarla.
- Cuando el usuario pida las pruebas, revisa los cambios pendientes y empieza por las pruebas más específicas. Corrige los fallos menores relacionados y repite las comprobaciones afectadas. Amplía la validación según el alcance del cambio y lo que pida el usuario. Si un fallo requiere rediseñar la solución o cambiar el comportamiento esperado, explica el problema antes de ampliar el alcance.
