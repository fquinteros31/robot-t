# Logs de diagnóstico

La preparación previa registra `SCHEDULE_PREFLIGHT`, además de las etapas de lectura y envío. Un estado preparado describe una comprobación anterior; la autorización de compra se vuelve a consultar al iniciar.

`SPOT_ACCESS_READ` separa inicio y resultado de las lecturas de cuenta y permisos, sin registrar sus valores. `BINANCE_READ_BUDGET_EXHAUSTED` identifica el endpoint de una lectura cuyo presupuesto terminó. Cada GET dispone de un límite total de 25 segundos, incluyendo sincronización, reintento y cuerpo; puede ser menor si la validación que lo inició tiene menos tiempo. Esto permite liberar una lectura compartida atascada y volver a consultar en el siguiente intento. Las operaciones POST/DELETE no se reenvían por esta recuperación.

Las consultas frecuentes de ejecuciones vigentes y segundas oportunidades usan índices parciales. Su caché solo se invalida al cambiar robots; las escrituras de probabilidades, preferencias y cola no fuerzan una nueva lectura del historial. Las escrituras externas y los rollbacks se reflejan mediante una revisión transaccional en SQLite.

`BACKEND_EVENT_LOOP_DELAY` señala pausas del proceso local, con utilización y retraso del bucle de eventos. `/api/health`, con sesión local, informa modo de ejecución, PID, tiempo activo, prioridad de trading y métricas del bucle. En modo estable, `.logs/stable.log` registra los reinicios del backend. El supervisor espera progresivamente entre fallos y nunca repite una solicitud HTTP cuyo resultado sea incierto.

Para separar latencia externa y respuesta local sin usar credenciales ni enviar órdenes:

```powershell
node scripts/connection-diagnostics.mjs
```

El informe queda en `.logs/connection-diagnostics.json`. Mide DNS, conexión, TLS y respuesta de endpoints públicos oficiales. Una respuesta local 401 sin sesión es esperable y permite medir la capacidad de respuesta HTTP.

En las mediciones del 21 de octubre de 2026, Binance respondió aproximadamente en 0,3–0,6 segundos mientras una consulta local llegó a superar 3 segundos. Tras reducir las lecturas repetidas de 3.181 ejecuciones históricas, otra medición local respondió en 44 ms. Son muestras de diagnóstico, no una garantía de latencia futura. Se conservó el endpoint principal.

El servicio escribe en `.logs/diagnostics/AAAA-MM-DD.jsonl`. Cada línea es un registro JSON con fecha UTC, nivel, evento, proceso y contexto. Los registros nuevos se añaden al archivo; no hace falta mantener el navegador abierto para registrar fallos del servicio.

- `API_ERROR` y `API_HTTP_FAILURE`: operación, código HTTP, duración, configuración relevante y excepción con stack.
- `BINANCE_NETWORK_ERROR` y `BINANCE_HTTP_ERROR`: entorno, endpoint, moneda, ID de orden, código Binance, latencia, causa de red, reintentos y si el resultado de una orden es incierto.
- `ROBOT_STATE`, `ROBOT_EVENT`, errores de entrada, salida, repetición y activación: robot/configuración, transición de estado, órdenes pendientes, compra parcial, solicitud de detención y progreso del loop.
- `CLIENT_DIAGNOSTIC`: errores del navegador y consultas fallidas, con identificador de la solicitud original.
- Eventos de inicio, cierre y fallos fatales del proceso; errores y cierres de la conexión de eventos de Binance.
- `SCHEDULE_METADATA_PREPARED` y `SCHEDULE_PREPARATION_ERROR`: preparación de filtros antes del horario, sin órdenes.
- `SCHEDULE_READ`: etapa de lectura (permisos/cuenta, filtros o precio), moneda, duración y éxito/error. `SCHEDULE_DISPATCH` mide la espera del turno del motor. `SCHEDULE_READY` registra demora y validación antes de enviar; `SCHEDULE_START_FAILED` indica la etapa y si existió intención de envío.
- `BINANCE_SLOW_READ`: respuestas GET correctas que tardaron al menos tres segundos, separando espera de headers y lectura del cuerpo. Complementa los errores de timeout; no incluye claves, firmas ni balances.
- `TRADING_PRIORITY_CHANGED`: inicio y fin de la pausa de trabajo secundario, con el motivo. Las consultas compartidas ya iniciadas terminan; los sondeos y bloques posteriores esperan o se difieren sin considerarlo una desconexión de Binance.

La respuesta del servicio incluye `X-Request-Id`. Busca ese ID en los archivos para relacionar el navegador y el backend. También puedes buscar una moneda o ID de robot:

```powershell
rg 'ALGOUSDT' .logs/diagnostics
rg 'BINANCE_NETWORK_ERROR|API_ERROR' .logs/diagnostics
```

Si Estado del sistema indica que la cola de activaciones está pausada, busca `ACTIVATION_QUEUE_STORAGE_ERROR` y revisa el espacio libre y los permisos de escritura de SQLite. Al reiniciar el servicio, los trabajos guardados se recuperan por su ID original. Comprueba el estado de la activación y de su orden antes de volver a pulsar Play.

Se conservan aproximadamente 14 días. Cada archivo rota al alcanzar 5 MB, con dos respaldos `.1` y `.2` por día. La cola de escritura está limitada; si se satura registra `LOG_QUEUE_OVERFLOW`. Un fallo al escribir logs no impide operar al robot.

No se registran headers de autenticación ni cuerpos de credenciales. Claves, secretos, firmas, cookies y tokens se ocultan también en mensajes y estructuras. Los errores externos de Binance se traducen antes de registrarse, sin guardar su mensaje original. Los logs pueden contener configuración financiera, moneda, cantidades e IDs de órdenes: son archivos locales y no se publican.

Recarga la página después de actualizar para habilitar el diagnóstico del navegador. Sus avisos repetidos se agrupan durante 30 segundos y se envían al mismo servicio local. Si el servicio está desconectado, conserva hasta 50 avisos en memoria e intenta enviarlos al restablecerse una consulta o sesión; cerrar la página antes de recuperar conexión pierde esos avisos. El diagnóstico no reenvía compras ni cancelaciones.

Los fallos anteriores a esta actualización no se reconstruyen. Las advertencias de extensiones que solo se escriben en su propia consola no quedan capturadas por la aplicación.
