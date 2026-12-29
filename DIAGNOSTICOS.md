# Logs de diagnóstico

> Documentación relacionada: [README](README.md) para operación y respaldo, [OPTIMIZADOR.md](OPTIMIZADOR.md) para búsquedas históricas y [docs/GUIA_CSV.md](docs/GUIA_CSV.md) para la guía y CSV del robot.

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

El servicio escribe en `.logs/diagnostics/AAAA-MM-DD.jsonl`. Cada línea es un registro JSON con fecha del evento (`eventAt`), fecha de recepción (`receivedAt`), nivel, evento, proceso y contexto (`requestId`, `operationId`, `activationId`, `executionId`, `presetId`, `botId`, entorno, par y fase cuando aplica). Los registros nuevos se añaden al archivo; no hace falta mantener el navegador abierto para registrar fallos del servicio. Los fallos idénticos repetidos se agrupan durante 30 segundos para no inundar el archivo; los eventos `ENTRY_TIMING` y de activación incluyen duración y `nextCheckAt`.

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

## Recorridos para recuperar una incidencia

Antes de actuar identifica el **entorno** (Prueba local, Binance Testnet o Binance Real), el **par**, el **ID de ejecución/robot** y, si existe, el **ID de operación o activación**. Conserva `X-Request-Id`, el estado visible y los registros; no borres `data/spot.sqlite`, no reinicies repetidamente y no repitas una acción cuyo resultado sea incierto.

### 1. Entrada incierta (orden enviada sin confirmar)

1. Revisa el estado del robot y `/api/events`; debe aparecer como «Orden enviada sin confirmar» o una alerta equivalente, nunca como disponible para otro Play.
2. Busca en `.logs/diagnostics` por `botId`/`executionId`, `presetId`, par y `requestId`. Revisa `ENTRY_TIMING` (fase `validation`, `wait`, `send` o `confirmation`), `ROBOT_STATE`, `ENTRY_SENT`, `SCHEDULE_START_FAILED` y los errores de red; cada entrada separa `eventAt` y `receivedAt`.
3. Comprueba en Binance la orden por su `clientOrderId`/ID antes de concluir. Si la respuesta se perdió, la orden pudo aceptarse: no envíes otra compra ni pulses Play de nuevo. El motor debe conciliar por ID y, si no existe, cancelar la intención sin reenviar.
4. Si la orden quedó pendiente, permite la conciliación o solicita Detener; conserva el registro y el estado final. Si no hubo orden confirmada, corrige la causa y crea una nueva activación solo tras confirmar que no hay compra pendiente.

### 2. Salida sin confirmar o protección pendiente

1. Verifica entorno, par, ID de robot y si la alerta muestra «Protección pendiente» o «Salida por revisar». No supongas que la posición está desprotegida por un fallo temporal de lectura.
2. Busca `EXIT_SENT`, `EXIT_ERROR`, `ROBOT_EXIT_ERROR`, `EXIT_ACCEPTED_ROBOT_DISABLED`, `RECONCILIATION_ERROR` y `ENTRY_TIMING` de fases `send`/`confirmation`/`protection` en el diagnóstico. La fase de protección incluye duración y próxima comprobación; `eventAt` indica cuándo ocurrió y `receivedAt` cuándo se registró.
3. Confirma en Binance la venta por `clientOrderId`/ID. Si la respuesta fue incierta no crees otra SELL: espera la reconciliación. Si la venta fue cancelada o rechazada, usa «Revisar y volver a proteger» o «Volver a proteger» y verifica el resultado.
4. Conserva la evidencia del error y el estado de la orden; no borres el historial ni reinicies el servicio repetidamente. Un reinicio no reenvía una venta incierta.

### Saldo ausente con el motor operativo

1. En **Estado del sistema → Requieren atención** debe aparecer «Saldo ausente o pendiente» para el entorno, junto al detalle por entorno («Motor listo: Sí», última lectura de saldo o error). Si el motor está listo, las protecciones y conciliaciones continúan aunque el saldo no se lea.
2. Busca por entorno y `requestId` los errores de lectura de cuenta/saldo; no compartas saldos, claves ni cabeceras. El botón **Copiar diagnóstico** de Estado del sistema genera un texto seguro (código, horas, modo, entorno y `requestId`).
3. Revisa en Binance la cuenta y los permisos de lectura. No repitas activaciones que dependan del saldo hasta que vuelva una lectura correcta; la recuperación se ve cuando «Último saldo» muestra fecha reciente sin error.

### Pausa no confirmada (pausa de entradas vs. lecturas en pausa)

1. Distingue tres estados: la **pausa de entradas** del perfil (tarjeta «Pausa de emergencia» y franja persistente «Entradas pausadas»), las **lecturas secundarias en pausa** por prioridad de ejecución («Lecturas secundarias en pausa») y una lectura de estado fallida («No se pudo confirmar el estado de las entradas», con el último valor conocido marcado «Sin actualizar»).
2. Si la tarjeta no confirma, pulsa «Reintentar consulta». Solicitar una pausa sigue siendo posible con la lectura fallida; reanudar solo se ofrece con pausa confirmada y nunca se repite un POST ya enviado: tras un envío incierto se consulta el estado una vez.
3. Busca `ENTRY_PAUSE_ENABLED`/`DISABLED` y el `requestId` del error. La recuperación se confirma cuando la tarjeta muestra el estado vigente recibido del servidor, no el último valor conocido.

### Optimización interrumpida (buscador de combinaciones)

1. Identifica el perfil, robot, par y modo del trabajo, y el `operationId`/error visible. Un `OPTIMIZATION_NOT_FOUND` al consultar significa que el trabajo ya no existe en el servidor (reinicio o rotación): solo en ese caso se descarta el identificador guardado.
2. Busca en el diagnóstico el inicio del trabajo y la cancelación; no reintentes el POST automáticamente. «Dejar de consultar sin cancelar» detiene solo las consultas de esta pestaña; el trabajo puede seguir en el servidor.
3. Comparte solo el texto de **Copiar diagnóstico** (código, `requestId` y horas). La recuperación es una nueva búsqueda iniciada manualmente; los resultados anteriores solo vuelven si el trabajo sigue existiendo para el mismo perfil, robot, modo y par.

### Recibo de activación todavía no presentado

1. `ACTIVATION_OPERATION_NOT_FOUND` al consultar un recibo significa que esa solicitud aún no figura en el servicio: la operación sigue pendiente en la cola y se vuelve a consultar por su `operationId`. A diferencia del optimizador, aquí el identificador no se descarta: todavía puede llegar el resultado de la activación ya enviada.
2. No repitas Play ni envíes otra activación para esos robots mientras la solicitud siga «Comprobando». «Cerrar si no llegó» solo se confirma tras la acción explícita de la persona; el temporizador nunca lo invoca solo.
3. Las decisiones de la pantalla nacen del código estable (`OPTIMIZATION_NOT_FOUND`, `ACTIVATION_OPERATION_NOT_FOUND`, `APPROVAL_ALREADY_USED`), no del texto traducido: dos mensajes distintos con el mismo código producen la misma acción. El texto copiable de **Copiar diagnóstico** conserva ese código y el `requestId` para correlacionar el fallo.

### 3. Perfil rechazado (permisos, clave o cuenta)

1. Identifica la cuenta y el entorno; los datos del perfil están enmascarados. En Real, revisa en Binance que la API Key tenga lectura y trading Spot, restricciones de IP correctas y saldo/cuenta Spot habilitados. En Testnet no se usan endpoints SAPI de producción.
2. Busca `SPOT_ACCESS_READ`, `BINANCE_HTTP_ERROR` (código `-2014`, `-2015`, `-1022` o `-1021`), `API_ERROR` y `API_HTTP_FAILURE`. La consulta completa y las credenciales no se guardan; busca por `requestId`, entorno y par, nunca por secretos.
3. No reintentes una compra ni cambies credenciales mientras haya robots pendientes, programados o activaciones en cola en ese entorno: la aplicación bloquea el cambio para no perder la conciliación. Corrige primero la causa (permisos, IP, reloj o cuenta) y vuelve a comprobar la conexión desde Configuración.
4. Conserva el error y el `requestId`; si el perfil queda rechazado, las operaciones deben permanecer detenidas o en revisión y nunca reenviarse automáticamente. No borres SQLite ni reinicies en bucle.

Recarga la página después de actualizar para habilitar el diagnóstico del navegador. Sus avisos repetidos se agrupan durante 30 segundos y se envían al mismo servicio local. Si el servicio está desconectado, conserva hasta 50 avisos en memoria e intenta enviarlos al restablecerse una consulta o sesión; cerrar la página antes de recuperar conexión pierde esos avisos. El diagnóstico no reenvía compras ni cancelaciones.

Los fallos anteriores a esta actualización no se reconstruyen. Las advertencias de extensiones que solo se escriben en su propia consola no quedan capturadas por la aplicación.
