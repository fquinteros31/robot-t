# Guía para cambios en robot-t

- Empieza con `rg --files` y `rg -n` restringidos al área del cambio. Las búsquedas respetan `.gitignore` por defecto.
- Usa `src/` para la interfaz, `server/` para la API y la ejecución, y `shared/` para contratos y lógica compartida. Abre las pruebas relacionadas en `tests/` y consulta `scripts/` o `docs/` cuando el cambio los requiera.
- Excluye dependencias, compilaciones y resultados de pruebas de las búsquedas de código. Los directorios `data/` y `.logs/` pueden contener datos privados de ejecución. Para investigar un incidente, limita la lectura a los archivos y fragmentos necesarios.
