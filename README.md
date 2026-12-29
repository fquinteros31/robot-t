# Spot · Robots Binance

Aplicación local en español: React + TypeScript + Vite, Express + TypeScript y SQLite. El puerto 3002 es fijo (`strictPort`); el backend escucha solamente en 127.0.0.1:4002. No utiliza ni detiene servicios en 3000 o 3001.

## Documentación

El [plan único de mejoras](docs/PLAN_MEJORAS.md) contiene las tareas y pruebas pendientes. Retira cada ficha una vez validada.

Para instalar, trasladar perfiles y recuperar copias en Contabo, consulta la [guía del VPS](docs/GUIA_VPS.md). El primer arranque es de ensayo.

- **Este README:** instalación, operación, respaldo, restauración y límites del servicio local.
- **[OPTIMIZADOR.md](OPTIMIZADOR.md):** búsqueda de combinaciones, informes `.md` y límites de simulación.
- **[DIAGNOSTICOS.md](DIAGNOSTICOS.md):** registros, redacción y recorridos para recuperar una incidencia.
- **[docs/GUIA_CSV.md](docs/GUIA_CSV.md):** ayuda en pantalla y CSV; se genera desde `shared/robot-guide.ts` con `node --import tsx scripts/export-robot-guide.mjs`.

## Ejecutar

Para dejar robots programados, usa el modo estable en Windows:

```powershell
.\scripts\start-stable.ps1
```

Compila antes de iniciar y mantiene la aplicación en **http://127.0.0.1:3002**, sin reinicios por cambios de archivos. Si ya está abierto el modo desarrollo de este proyecto, usa `.\scripts\start-stable.ps1 -ReplaceDevelopment`. El script comprueba que no haya una fase crítica y verifica los procesos antes de sustituirlos. Antes de activar el candidato guarda la versión anterior completa de `dist` en `.logs/stable-previous`; si la nueva API no supera la comprobación de inicio, restaura esa versión y deja el servicio detenido para revisión. Con `-SkipBuild` exige un `release-manifest.json` compatible con `dist`. `scripts/stop.ps1` detiene el supervisor y su backend. Si el backend falla, el supervisor lo vuelve a iniciar con espera progresiva; no reenvía solicitudes de compra ni cancelación. Los robots y las intenciones persistidas se recuperan desde SQLite.

El modo estable requiere mantener el computador encendido y conectado. No evita una suspensión manual, un corte de energía ni una caída de Internet. `npm run dev` queda disponible para desarrollar, con recarga automática.

Durante los 90 segundos anteriores al horario, cada robot muestra **Comprobando preparación**, **Preparado** o **Revisar preparación**, con el motivo de error. Se comprueban acceso, reglas y precio sin enviar órdenes. Al llegar la hora se valida nuevamente: estar preparado no garantiza aceptación de Binance. La validación de inicio tiene un presupuesto de lectura de 25 segundos; la preparación previa dispone de 8 segundos. Se conserva el minuto de tolerancia original y no se envían compras tardías.

Las entradas y el monitoreo se coordinan por robot: una solicitud lenta de otra ejecución no retiene todo el lote. Las compras confirmadas pasan a protección sin esperar el envío de las demás. Las comprobaciones frecuentes consultan las ejecuciones vigentes y conservan íntegro el historial.

## Probar robot

Selecciona una configuración guardada o usa **Prueba independiente**. Arriba se ajustan la estrategia y el período en hora de Chile. Debajo se muestra el informe. Elige una fecha para revisar sus operaciones y eventos. Con un solo día puedes recorrer el precio segundo a segundo. **Descargar resumen CSV** incluye todos los días del informe.

En modo normal, con la compra principal habilitada, puedes marcar **Cancelar por subida fuerte**, **Cancelar principal por caída desde open** o ambas. Si la espera está en 0, elige al menos 1 segundo antes de simular. Hay atajos de 5, 15, 30 y 60 segundos. Volver a 0 desactiva ambas condiciones. La repetición y la omisión de la principal tienen otras reglas.

**Buscar combinaciones** abre el [buscador](OPTIMIZADOR.md). Probar una fila carga sus parámetros y ejecuta una simulación individual. Para guardar en un robot cargado, revisa la comparación y confirma la actualización explícitamente. La prueba individual calcula cambios brutos de precio. El buscador permite configurar costes por lado.

El historial de estas pruebas se conserva comprimido en `data/backtest-history/`, con un límite de 256 MiB. Repetir moneda, fecha y horario utiliza la caché local, incluso tras reiniciar. Las velas descargadas se conservan entre horarios de sesión bajo un límite global de 256 MiB (se expulsan las entradas menos usadas); cambiar solo parámetros o fechas conserva los días reutilizables. La caché no contiene credenciales ni órdenes.

Requiere Node.js 22.19 o posterior compatible con `node:sqlite`.

```powershell
npm install
npm run dev
```

Abrir **http://127.0.0.1:3002**. Alternativa Windows en segundo plano:

```powershell
.\scripts\start.ps1
.\scripts\stop.ps1
```

Los registros y los PID propios quedan en `.logs/`. `stop.ps1` comprueba que cada PID corresponde a un proceso Node de este proyecto antes de detenerlo. No detiene otras aplicaciones por puerto.

```powershell
npm test
npm run build
npm run qa:smoke
npm run qa:full
npm start
```

`npm run qa:full` ejecuta tipos, pruebas, compilación temporal, verificación de sintaxis PowerShell y todos los guiones de navegador aislados sobre el build de prueba; exige Chrome disponible, no arranca la API operativa y escribe el resumen en `.logs/qa-full-report.json`.

`npm start` sirve la versión compilada desde http://127.0.0.1:4002. El modo desarrollo mantiene el frontend en 3002.

## Decisión sobre capital y Market

El monto USDT es una **referencia**, no un límite absoluto. No se agrega reserva adicional en ningún tipo de robot. La cantidad inicial considera activación, trailing, margen de ejecución y comisiones, y se redondea hacia abajo con `decimal.js`.

La compra es `STOP_LOSS BUY` con `quantity` y `trailingDelta`; no acepta `quoteOrderQty`. Por tanto, un gap o slippage puede superar el monto de referencia. No existe una garantía de gasto máximo con esta modalidad. No se sustituyó por Stop Limit.

`Saldo libre actual` muestra directamente el saldo libre informado por Binance. Se pueden guardar y activar robots cuyos montos sumen más que ese saldo. Las primeras compras que se ejecuten consumen el capital; una entrada posterior rechazada o expirada por Binance se marca como cancelada y muestra que una causa posible es saldo insuficiente. Cuando una posición se vende, el saldo liberado vuelve a quedar disponible para las demás entradas que todavía no se hayan activado. Las posiciones vendidas parcialmente quedan fuera del capital administrado por el robot y se muestran en el historial como saldo restante.

## Configuraciones reutilizables


`Nueva configuración` guarda el robot sin enviar una orden. La tabla permite ordenar cualquier columna y editar directamente el número, el símbolo y el monto. `Configurar` abre todos los campos y `Play` crea una ejecución independiente. Mientras espera la compra puede detenerse; después de comprar, la salida permanece alojada en Binance y no se ofrece una cancelación que deje la posición sin protección.

Cada fila muestra acción, momento de inicio, capital, trailing, Activation Price, persecución, salida, estado, resultado de la última ejecución y variación de mercado de 12, 24, 48 y 72 horas. Las ejecuciones terminadas siguen apareciendo en Historial y la configuración queda disponible para volver a usarla.

Si modificaste o reemplazaste manualmente el stop loss en Binance, la salida original puede quedar cancelada y aparecer **Revisar salida**, aunque el robot indique que no está ejecutándose. Quitar su alerta solo oculta el aviso. En la tabla de Robots, **Liberar configuración** permite dejar de seguir esa ejecución tras confirmar y habilita Play para otra operación. Conserva una auditoría local y no compra, vende ni cancela órdenes en Binance; la posición y las órdenes manuales anteriores quedan bajo tu gestión. Una repetición o activación pendiente debe detenerse antes de liberar.

## Probar sin dinero

La primera ejecución utiliza **Prueba local**, con 1.000 USDT ficticios y cuatro símbolos ficticios. No hay precios reales ni simulador local de trailing. Sus botones inyectan eventos de prueba manuales en un adaptador persistente:

1. Crear un robot; al pulsar el botón final se ejecuta inmediatamente.
2. Pulsar `Compra parcial`: no debe existir una SELL.
3. Pulsar `Compra completa`: se crea una única SELL y aparece `Robot desactivado`.
4. Pulsar `Precio +2%`: actualiza estadísticas sin modificar órdenes.
5. Pulsar `Ejecutar venta`: aparece en Historial y no se crea otra operación.
6. Repetir con Stop Loss Market, ventas del 50% y cancelación de entrada.
7. Reiniciar el backend entre eventos: SQLite conserva robots, órdenes y fills.

No se incluyen los símbolos NVDABUSDT ni NBISBUSDT como supuestos pares reales. Al elegir Testnet o Real en el formulario, el buscador procede exclusivamente de `exchangeInfo` de ese entorno y solo ofrece pares USDT Spot con estado TRADING.

## Inicio programado en hora de Chile

El selector acepta segundos (`HH:mm:ss`) y propone **10:29:50**: hoy si todavía es futura, o mañana si ya pasó. Las programaciones antiguas sin segundos se conservan como `:00`. Las tarjetas muestran segundos. El programador sigue revisando cada segundo; el envío depende de validaciones y latencia y no garantiza precisión exacta.

En Nuevo robot elegir `Programar inicio` y seleccionar la fecha y hora (por ejemplo 10:29:50). Se usa **America/Santiago**, independiente de la zona horaria del navegador o del servidor, con el cambio de horario estacional. Las horas inexistentes o repetidas durante cambios de horario se rechazan para evitar interpretaciones ambiguas.

Cada Play de una configuración programada con monto fijo registra la ejecución inmediatamente en SQLite, sin esperar a Binance ni enviar una orden. A la hora seleccionada el backend valida permisos, cuenta, símbolo, filtros y precio antes de intentar **enviar la entrada trailing**; no implica que Binance compre en ese instante. La condición de activación y el trailing siguen siendo los que deciden la compra. Guardar la configuración no reserva saldo ni envía órdenes. Si la hora de hoy ya pasó, Play muestra un error inmediato.

El programador revisa cada segundo y persiste la hora como UTC en SQLite. Durante los 90 segundos anteriores comprueba el acceso a la cuenta y prepara los filtros y precios de las monedas programadas, con cuatro lecturas de monedas simultáneas como máximo; esta preparación no envía órdenes ni autoriza compras. Al llegar la hora inicia en paralelo la comprobación de permisos/cuenta y las lecturas de precio/filtros, sin esperar primero el turno para modificar ejecuciones. Permisos de la clave y cuenta se consultan en paralelo. Cada moneda tiene su cotización independiente, para que una lectura lenta no retenga todas las demás. Una cotización que tenga más de cinco segundos al utilizarse se vuelve a consultar. Se mantiene un máximo de ocho trabajadores por lote y se comprueba el plazo justo antes de registrar y enviar cada entrada.

La comprobación de cuenta usa `omitZeroBalances=true`, admitido por la [API oficial de Binance](https://github.com/binance/binance-spot-api-docs/blob/master/rest-api.md#account-information-user_data), para reducir el cuerpo de la respuesta sin consultar historiales ni valorar la cartera. No se reutiliza el saldo guardado para mostrar en el panel como autorización de una compra. Si el capital se indicó como porcentaje, se conserva el monto de referencia reservado al programar; no aumenta automáticamente si cambia el saldo. La activación porcentual se calcula desde el precio al iniciar, y la activación exacta debe seguir siendo válida entonces. Se puede cancelar la programación antes de que se envíe la entrada.

**Prioridad temporal de ejecución:** desde 30 segundos antes del inicio programado, mientras se valida/envía una entrada, se resuelve una entrada incierta o se protege una compra confirmada, se suspenden las nuevas consultas secundarias. Incluye saldo del panel, precios visuales/P&L, probabilidades, estadísticas de sesión, consultas de pares/precios del formulario y pruebas históricas. Los controles de los robots y sus datos locales siguen disponibles; el panel muestra el motivo de la pausa. La prioridad se comparte entre cuentas Real, Testnet y demo para no competir desde otra pestaña o cuenta seleccionada.

El envío, consulta y cancelación de órdenes, los permisos/saldos/filtros necesarios para operar y la protección de compras siguen activos. Una entrada aceptada esperando su trailing no mantiene la pausa por sí sola. Las consultas secundarias que ya estaban en curso terminan; no se abortan solicitudes que podrían estar compartidas con una validación de trading. Las tareas con varias páginas o bloques comprueban la prioridad antes del siguiente bloque. El optimizador conserva su progreso y puede cancelarse durante la espera. Cuando deja de haber trabajo crítico, las búsquedas continúan automáticamente y los sondeos del panel retoman sus lecturas, conservando la fecha de los datos durante la pausa.

El equipo debe permanecer encendido, sin suspensión, con el backend e Internet disponibles. Puede cerrarse el navegador. El envío depende de la latencia y la disponibilidad del backend y Binance: no se garantiza precisión de reloj ni ejecución inmediata. Si se reinicia dentro de los 60 segundos posteriores al inicio, se recupera la programación sin duplicar una compra. Una desconexión temporal antes de enviar la entrada se reintenta dentro de ese minuto; si transcurre, se marca `Inicio omitido`, se libera la reserva y no se envía una compra tardía. Los errores definitivos de permisos o configuración se muestran sin reintento automático. Si la entrada llegó a enviarse y su resultado es incierto, se mantiene la reconciliación sin duplicarla.

## Binance Testnet y Real

La identificación de la cuenta Spot acepta `accountType: "SPOT"` o `permissions` con `SPOT`. Un campo `permissions` vacío o ausente no se interpreta por sí solo como una cuenta deshabilitada. Si ninguno permite confirmar Spot, el error muestra el tipo y los permisos recibidos, sin incluir credenciales ni balances. En Real se exigen además lectura y trading Spot en los permisos de la clave; en ambos entornos se exige `canTrade: true`.

En Configuración existen dos perfiles independientes: **Binance Testnet** y **Binance Real**. Introducir una API Key **HMAC** y su Secret en cada perfil que se desee usar y guardar. La prueba de conexión realiza únicamente consultas de tiempo y cuenta; comprueba permiso SPOT, `canTrade` y acceso a balances. No envía órdenes, ni siquiera órdenes de prueba. Binance agrupa algunos errores de clave/IP/permisos; la aplicación no atribuye una causa concreta cuando no puede distinguirla.

Cada Nuevo robot tiene un selector `Prueba o compra real`: Prueba local (siempre disponible), Binance Testnet (requiere su perfil), o Compra real (requiere el perfil Real). La opción inicial es Compra real cuando ese perfil está configurado; si no lo está, se usa Prueba local. Un robot conserva su modo, credenciales, reservas y órdenes aunque cambie la cuenta mostrada. Pueden coexistir robots de los tres modos; el backend los monitorea con motores independientes. Las credenciales antiguas de instalaciones previas se migran automáticamente a su perfil correspondiente.

El selector `Cuenta mostrada` cambia únicamente los balances y P/L de la cuenta visible. Los robots y el historial muestran todos los modos con su etiqueta correspondiente; las reservas y el saldo de una prueba nunca consumen la cuenta real. Para probar operaciones nativas se necesitan credenciales de Testnet: las credenciales Real no se reutilizan en Testnet.

`Probar conexión` vacía el campo Secret por seguridad. Si quieres guardar después de probar, vuelve a introducirlo. `Guardar y conectar` también prueba las credenciales antes de almacenarlas.

Testnet usa `https://testnet.binance.vision` y `wss://ws-api.testnet.binance.vision/ws-api/v3`, con fondos virtuales. Los tipos de orden, filtros y símbolos se validan en cada operación. Puede reiniciar balances y órdenes: si desaparece una orden, el sistema muestra un error y no la recrea a ciegas.

El mismo adaptador admite Real en `https://api.binance.com`. Guardar configuración no envía órdenes; Play inicia la ejecución real o su programación. Mantener deshabilitados los retiros y habilitar únicamente los permisos necesarios para Spot. No se ejecutaron operaciones Testnet ni Real durante el desarrollo: no se proporcionaron credenciales. Las pruebas automatizadas validan el protocolo, las firmas y el ciclo interno con respuestas controladas; no certifican liquidez, slippage, disponibilidad regional ni el comportamiento del motor de Binance.

Para una validación externa: probar conexión Testnet, verificar filtros del símbolo, enviar una entrada con activación opcional, observar fills reales, comprobar que la SELL está en Binance, reiniciar el backend y comprobar que el ID no cambia. No cambiar al entorno Real hasta completar esta validación.

## Flujo y recuperación

La hora usada para firmar solicitudes se sincroniza automáticamente con Binance y avanza con un reloj monotónico, independiente de ajustes de la hora de Windows. Un rechazo explícito de timestamp fuerza una sincronización y un único reintento con firma nueva y el mismo ID de orden. Las respuestas inciertas, fallos de red y errores de servidor no provocan reenvíos de órdenes. La conexión WebSocket también renueva la sincronización si Binance rechaza la hora.

Una lectura fallida del saldo no bloquea guardar configuraciones con monto fijo ni navegar por las tablas. Los datos públicos de la moneda se cargan independientemente; el saldo se reintenta cada cinco segundos sin perder los valores del formulario. Los avisos de lectura se retiran al recuperarse. El saldo y los permisos se siguen validando al ejecutar; guardar porcentajes de saldo requiere que el backend pueda consultar el saldo para validar su cantidad estimada.

`SCHEDULED (opcional) → CREATING → ENTRY_PENDING → [cancelación por persecución → segunda ENTRY_PENDING] → ENTRY_FILLED → EXIT_CREATING → MONITORING_ONLY → COMPLETED`.

Hay dos tipos de robot, con botones de creación y formularios propios. Los normales aparecen en Ahora o Programados y conservan activación y persecución opcionales. Los de repetición aparecen en su propia tabla y utilizan Trailing BUY y Stop Loss o Trailing SELL, con Activation Price opcional (0 = sin activación) y sin persecución. Repetición admite inicio inmediato o programado. Ambos tipos pueden coexistir para la misma moneda y hora; el ID de repetición añade `|REPETICION`.

Replicar abre una nueva configuración con los mismos parámetros, entorno, prioridad e inicio del robot original y permite cambiar la moneda. No guarda ni activa nada hasta pulsar Guardar configuración o Guardar y ejecutar. La copia recibe un identificador nuevo y no hereda ejecuciones ni contadores.

Al crear o editar puedes elegir Guardar configuración o Guardar y ejecutar. La segunda opción guarda primero y encola la activación con las mismas reglas de Play, incluida la hora programada. Si falla la activación, la configuración queda guardada y puedes corregir el problema y reintentar.

Play y Activar todos agregan las solicitudes a la cola del servicio sin bloquear las otras filas ni la navegación. Los robots programados con monto fijo se registran sin esperar las activaciones inmediatas ni las lecturas de Binance; las inmediatas siguen procesándose por orden. La cola aparece debajo de la tabla y muestra las activaciones pendientes, procesadas y sus errores. Puedes retirar una solicitud que todavía esté en cola; una vez iniciada, se detiene desde la ejecución del robot. No se encola dos veces la misma configuración mientras tenga una activación pendiente. Cada solicitud conserva los parámetros guardados al encolarla; cambios posteriores se aplican al próximo Play. La cola se guarda en SQLite y continúa con el backend aunque cierres el navegador. Después de reiniciar el servicio se recupera la ejecución mediante el mismo ID, sin reenviar una compra incierta. Una activación fallida no bloquea las siguientes. El plazo general y la ventana por intento empiezan al iniciar realmente la entrada, no al entrar en la cola.

Los nuevos robots de repetición tienen máximo de 2 compras y ventana de 2 minutos activados, monto 50 USDT, Trailing BUY 2%, sin reinicio por caída, Trailing SELL 1% y plazo general de 240 minutos desactivado. Estos valores iniciales no sobrescriben robots existentes. Los campos numéricos se editan como texto sin flechas ni cambios por scroll; admiten punto o coma decimal y mantienen los límites y requisitos de enteros.

En robots normales, **Cancelación primera compra** está siempre visible, sin casilla para habilitarla, con **3% por defecto** en configuraciones nuevas. **0 desactiva** la cancelación; en CSV también se admite una celda vacía. Fija el precio cuando se envía la primera entrada (en un robot programado, al llegar su hora). Con 3% y precio inicial de 100 USDT, cancela la primera compra al observar 97 USDT o menos si no hubo ejecución. La referencia no sigue máximos ni mínimos y no cambia con Activation Price. Una compra parcial o completa impide la persecución. Las cotizaciones se comprueban aproximadamente cada segundo, requieren el backend y pueden omitir caídas entre lecturas; una lectura fallida no cancela usando datos viejos.

**Activation Price** también está siempre visible, sin casilla, con **0 por defecto**, que significa sin activación adicional. Un valor positivo aplica el modo seleccionado: porcentaje desde el precio inicial o precio exacto USDT. Volver a 0 desactiva la condición y conserva el trailing de compra. Ambos campos usan el mismo comportamiento en **Probar robot**; las configuraciones existentes conservan sus valores. Desactivar la cancelación con 0 también retira la persecución que depende de ella. El CSV acepta valor_activacion=0 como sin activación, incluso si modo_activacion indica percent o price.

La persecución por caída es opcional y requiere caída configurada; funciona con o sin Activation Price. Confirma la cancelación antes de enviar un único segundo intento con Activation Price propio opcional, con su propio Trailing BUY y su propia salida Stop Loss o Trailing SELL. Conserva capital y porcentaje destinado a vender. La caída no vuelve a cancelar este segundo intento. El estado persiste para recuperar cancelaciones y respuestas perdidas sin duplicar órdenes.

El robot de repetición tiene una **espera máxima de caída** opcional (`plazo_loop_minutos` en CSV), con 2 minutos por defecto. Solo cuenta antes de enviar la BUY: si no llega a enviar la entrada dentro del plazo, inicia otra espera con una referencia nueva. **Una BUY enviada no se cancela ni se reinicia por ese plazo**, aunque siga esperando Activation Price o el rebote. El siguiente ciclo comienza después de comprar y completar la venta, respetando la espera entre compras. Si no está habilitada la espera de caída, este plazo no se aplica. Detener y el plazo general siguen vigentes. Los CSV anteriores conservan sus valores con esta nueva regla; no se cambian cantidades, condiciones ni salidas de órdenes ya enviadas.

La repetición admite un máximo opcional de compras (`maximo_compras`): con 2 o 3 se detienen nuevas entradas al alcanzar esa cantidad, conservando la salida de la última compra. Cuenta órdenes con ejecución real, una vez por orden aunque tenga varios fills o compra parcial. Cancelar sin comprar no consume cupo. El contador corresponde a cada activación con Play; reiniciar el servidor o eliminar historia anterior conserva su progreso. Un nuevo Play inicia una serie nueva. Vacío significa sin límite de compras. Los loops existentes se migran a repetición sin imponer un máximo, con respaldo `data/spot.sqlite.before-repeat-types-*.bak`.

`Espera entre compras (minutos)` pausa la repetición después de completar cada venta, antes del siguiente intento de compra. Con máximo de 3 compras y espera de 5 minutos: compra → venta → espera 5 minutos → segunda compra → venta → espera 5 minutos → tercera compra → venta → fin. Admite decimales; 0 o vacío significa sin espera y los robots existentes conservan ese comportamiento. Los intentos cancelados sin compra se reinician sin esta pausa. La hora de reanudación se guarda, sobrevive al reinicio del servicio y aparece en la tabla como `Esperando siguiente compra`. Detener impide la reanudación y el plazo general incluye la espera. Las pruebas históricas también respetan esta pausa y comienzan el nuevo trailing con el precio al reanudar. El CSV de repetición incluye `espera_entre_compras_minutos`; se siguen admitiendo CSV anteriores sin esa columna. El CSV normal conserva sus columnas.

En repetición, reiniciar una compra pendiente por tiempo termina únicamente ese intento, con estado `ATTEMPT_RESTARTED`: el robot sigue activo, conserva el contador de compras y el plazo general, y comienza una referencia nueva cuando Binance confirma que la entrada anterior quedó cerrada sin compra. Estos intentos no aparecen como operaciones ni cancelaciones en Historial y no generan avisos de robot cancelado. Los intentos registrados por versiones anteriores también se reconocen y se excluyen de esa vista. Detener el robot o vencer el plazo general sí produce una cancelación del robot. El historial filtrado por **Cancelados** ofrece **Eliminar todos**, con confirmación, para borrar los registros de la cuenta y día seleccionados. Conserva cualquier último estado necesario para reanudar una repetición activa y no modifica órdenes ni movimientos de Binance.

**Probar robot** carga y permite editar la espera entre compras en minutos decimales, el máximo de compras y el tiempo por intento. La prueba y la actualización posterior conservan esos valores. Al cambiar una prueba independiente de repetición a normal se retiran los parámetros exclusivos de repetición. El capital y el porcentaje de posición a vender del robot cargado se muestran como referencia y se conservan al actualizarlo; la simulación calcula cambios porcentuales del precio y no modela el saldo disponible ni la parte que permanece sin administrar tras una venta parcial.

**Activar después de caída** es opcional en repetición y propone **5% de caída** al habilitarse. Cada intento guarda su precio inicial y espera observar esa caída antes de enviar el trailing BUY nativo. Mientras espera no hay orden de compra en Binance. La espera por caída y el trailing comparten el tiempo por intento; al vencer, comienza otro intento con una referencia nueva, sin consumir cupo de compras. Después de activar la entrada, las bajadas de precio no reinician el trailing BUY. Después de vender y cumplir la espera entre compras vuelve a esperar otra caída. Se conservan máximo de compras, plazo general y estado tras reiniciar el servicio. Se incluye en Probar robot y en el CSV de repetición como `activar_despues_caida_pct`; vacío desactiva la opción y se siguen admitiendo CSV anteriores sin esa columna. Los robots existentes mantienen la opción desactivada. La caída se detecta mediante las lecturas de precio del servicio, aproximadamente cada segundo según la conexión.

**Detener** registra la solicitud y desactiva nuevas repeticiones inmediatamente, sin esperar a las consultas de Binance ni bloquear otros botones Detener. El servicio confirma la cancelación de una entrada pendiente en segundo plano; si hubo una compra simultánea, protege lo comprado y conserva cualquier salida existente. Las comprobaciones se serializan por robot para atender una detención entre ellas; una respuesta lenta no puede sobrescribir la solicitud guardada. La tabla muestra arriba las detenciones pendientes y su motivo, y ofrece **Reintentar detención** mientras falta confirmación. Una ejecución todavía en preparación sin registro aparece como Activando; se explica arriba cuándo estará disponible Detener. Los controles de configuración pueden quedar bloqueados durante su propio guardado, con un aviso visible, sin bloquear Detener en ejecuciones registradas.

Al final del formulario aparece la cancelación general opcional en minutos. Se cuenta desde el primer inicio real, no desde guardar o programar; no se reinicia con persecución ni con nuevos ciclos del loop. Al vencer cancela la entrada pendiente e impide nuevas compras. Si ya compró, conserva la salida alojada en Binance; si compró parcialmente, cancela el saldo pendiente y protege lo comprado después de confirmar los fills.

La primera apertura de la base con esta versión crea un respaldo SQLite `data/spot.sqlite.before-drop-v2-*.bak` y migra los robots existentes: caída 2%, plazo general 120 minutos y salida anterior copiada a la persecución. No se modifican órdenes de salida ya aceptadas. También se puede aplicar la migración sin iniciar motores mediante `node --import tsx scripts/migrate-config-v2.ts`. La migración corre una sola vez y respeta después las cancelaciones desactivadas.

Cada tabla exporta su propio CSV: los normales incluyen activación y persecución; los de repetición incluyen `plazo_loop_minutos` y `maximo_compras`, sin columnas de activación ni persecución. Ambos terminan con `cancelacion_minutos`; solo el CSV normal incluye `cancelacion_caida_pct`. Los campos opcionales vacíos desactivan sus límites. No mezcles tipos en los archivos nuevos. Se admiten los CSV combinados anteriores con `loop` y se migran los antiguos `plazo_segundos` a 2% / 120 minutos. La guía visible, copiable y descargable contiene ambos diccionarios y nueve ejemplos importables. La prueba histórica respeta también el máximo de compras.

La columna **Ejecución** de las tres tablas se consulta al servicio cada dos segundos, sin esperar los cálculos de mercado. **Sí** incluye activaciones en cola, programación, órdenes activas, espera entre compras y reintentos de repetición. **No** indica que el robot está detenido o sin ejecución; una salida conservada tras Detener puede seguir alojada en Binance. Play usa ese mismo estado y permanece deshabilitado si hay una entrada o posición pendiente de resolver. Una salida cancelada aparece como **Revisar salida**, sin reemplazarla automáticamente. Guardar configuración conserva el estado actual de ejecución incluso si hubo un Play o Detener durante la validación.

En **Mi cuenta**, una ejecución desactivada cuya salida fue cancelada, rechazada o vencida ya no se cuenta en **Ejecuciones activas**. Se conserva en **Robots detenidos · posiciones por revisar**, una sección plegada inicialmente, incluso si su configuración fue eliminada. Eliminar la configuración no confirma la venta de una compra anterior. Se mantienen su registro, la reconciliación y los controles contra entradas duplicadas; abrir la sección no envía órdenes y volver a proteger requiere la acción explícita del usuario. Una salida que sigue vigente permanece en las ejecuciones activas hasta cerrarse.

La opción **Eliminar del seguimiento** quita del panel y del monitoreo local una ejecución detenida con salida cancelada, rechazada o vencida. En **Asegurar tramos** también está disponible para una posición pausada con una orden de venta abierta. Esa orden sigue en Binance y puedes vincularla al agregar la compra de nuevo. Antes de quitar el seguimiento, detén cualquier repetición que dependa de la posición y cancela sus activaciones pendientes. La app archiva la ejecución en `removed_bot_tracking` y conserva los registros de órdenes y ejecuciones. La eliminación persiste al reiniciar el servicio.

**Última ejecución** muestra el inicio real más reciente en hora de Chile. Al pulsar su encabezado ordena primero los más recientes; otra pulsación invierte el orden. Una programación que nunca empezó muestra **Nunca inició**. El detalle al pasar sobre Estado incluye estado, motivo, última ejecución, solicitud, hora programada y finalización. Los cuadros de importación y configuración se abren centrados y amplios.

Arriba de **Robots** y **Mi cuenta**, el panel **Robots con incidencias** muestra solo errores de ejecución, con moneda, entorno, motivo y hora. Incluye fallos de activación, inicios omitidos, órdenes que requieren revisión y errores de conexión con su próximo reintento. Excluye cancelaciones por caída, plazo general, máximo de reintento y decisiones del usuario. Se actualiza cada dos segundos; un nuevo intento exitoso retira el problema anterior. Muestra inicialmente seis filas, con una opción para ver todas. **Quitar** oculta una incidencia y **Limpiar todos** oculta las existentes sin modificar órdenes, robots ni historial. La limpieza se conserva en este navegador al recargar; una nueva ejecución con error genera una nueva alerta. Las actualizaciones repetidas de una misma incidencia no la vuelven a mostrar.

**Reintentar ahora** crea una activación nueva con la configuración actual y sin la hora programada, únicamente para esa ejecución; la hora guardada y el ID de la configuración se conservan. Por ejemplo, si el inicio de 10:29:30 falló y pulsas el botón a las 10:29:45, no exige volver a elegir una hora futura. Vuelve a validar precio, filtros y permisos; la condición del trailing sigue definiendo cuándo se compra. El botón y el servicio bloquean otra compra si existe una ejecución, repetición, orden incierta o activación pendiente. No reenvía una BUY cuya aceptación se desconoce.

Los reintentos automáticos de un inicio programado siguen limitados al minuto de tolerancia desde su hora original (10:29:30 permite intentar hasta 10:30:30). En el panel puedes activar **Usar hora máxima para reintentar**, elegir una hora de hoy en Chile con segundos y pulsar **Reintentar ahora**. La hora máxima se fija para esa solicitud y se conserva al reiniciar el servicio; se comprueba en la cola y antes de enviar la compra, incluso después de la validación o de esperar otro trabajo. Si vence sin iniciar, el reintento pasa a **Cancelado por hora máxima** en la cola; no genera una nueva incidencia porque es una cancelación esperada. También impide recuperar y enviar una intención persistida que todavía no se había iniciado. Una ejecución ya iniciada a tiempo conserva su orden y su salida; el límite no exige que la condición del trailing se cumpla antes de esa hora.

Sin hora máxima, el reintento manual puede seguir intentando ante fallos temporales anteriores al envío, con su próxima hora visible y la opción de cancelar mientras está en cola. La hora original del robot se omite para ese intento y no se cambia en su configuración. Las preferencias de límite quedan guardadas en este navegador y se aplican a nuevas solicitudes, no a reintentos ya aceptados. Los errores conocidos de parámetros requieren corregir la configuración; una compra de aceptación incierta nunca se reenvía.

Para un inicio programado, guarda la hora de Chile y pulsa **Play** o **Activar todos con inicio** antes de esa hora; comprueba que el estado sea **Programado**. Importar o guardar no activa el robot. Mantén el servicio y el computador funcionando, sin suspensión, con conexión a Binance. Los inicios simultáneos comparten permisos, filtros y cotizaciones; se envían hasta ocho entradas en paralelo, sin esperar el monitoreo de cada una para iniciar la siguiente. Cada intención de compra se persiste antes de enviarla; una respuesta incierta se reconcilia sin reenviar. Las compras se protegen mediante el reconciliador después del envío del lote. Se mantiene un minuto de tolerancia y se vuelve a validar antes de enviar: si el servicio se recupera demasiado tarde, omite la entrada en vez de comprar fuera de horario. El detalle conserva el último error y el atraso cuando se conoce. Para volver a activar un omitido, elige una hora futura y pulsa Play nuevamente.

Las consultas de saldo, configuración y mercado se actualizan por separado: una lectura lenta no demora las otras. El listado devuelve el estado actual de ejecución sin esperar el historial de Binance; probabilidades y variaciones se calculan en segundo plano, con consultas compartidas por moneda y sesión. Si falla una actualización se conserva la última lectura disponible y se muestra el error en el detalle. Las consultas de lectura que exceden el tiempo o fallan por conexión se reintentan una vez y continúan con el sondeo periódico. El aviso muestra un mensaje en español en lugar de `signal timed out`; guardar, Play y las órdenes no se reenvían automáticamente ante una respuesta incierta.

Los fallos temporales de conexión, reloj o límites de consultas durante la preparación de una activación o repetición se reintentan con pausas de 5 a 60 segundos. Otros robots pueden seguir entrando en la cola y se puede cancelar un reintento pendiente. Esto solo aplica antes de guardar la intención de compra: un envío sin respuesta se reconcilia con Binance y nunca se repite a ciegas. En repetición, si vence la ventana del intento, una entrada nunca confirmada puede cerrarse tras las verificaciones completas de ausencia descritas abajo; solo entonces empieza otro intento. Detener, el máximo de compras y el plazo general prevalecen sobre los reintentos.

Guardar, editar o importar configuraciones puede diferir las comprobaciones de mercado ante fallos temporales de Binance. Los errores conocidos de parámetros, pares o credenciales siguen rechazándose. Antes de comprar, la ejecución valida permisos, saldo, precio y filtros. El formulario reintenta consultas de pares y precio automáticamente, conserva las configuraciones introducidas y consulta precios solo para pares reconocidos, tras una breve pausa al escribir. El servicio comparte las lecturas de pares y conserva sus filtros durante un minuto para reducir consultas repetidas; las lecturas de red pueden reintentarse una vez, sin reenviar compras ni cancelaciones inciertas.

El trailing se ejecuta exclusivamente en Binance. El backend firma y envía una entrada nativa y después una salida `STOP_LOSS SELL`, con `stopPrice` para Stop Loss Market o `trailingDelta` para trailing. El porcentaje de venta es independiente del porcentaje de stop/trailing. La cantidad vendible descuenta comisiones en el activo base y se redondea hacia abajo con LOT_SIZE; el saldo libre debe cubrir esos lotes vendibles. Las fracciones menores que el paso del símbolo permanecen como residuo.

Cuando Binance confirma la salida, se guardan su ID y `tradingDisabled=true` de forma atómica. A partir de ahí solo se consultan órdenes, precios, fills y estadísticas. Si esa venta termina cancelada, rechazada o expirada, el usuario puede pulsar **Volver a proteger**. Antes de crear otra venta, el servicio confirma el estado anterior, sus ejecuciones, el saldo libre y la ausencia de otras ventas abiertas en la moneda. La repetición permanece detenida.

Después de una compra, la protección consulta las reglas del símbolo concreto, evitando descargar todo el catálogo. Si una venta protectora creada desde Binance ya bloquea exactamente los lotes comprados después de comisiones, el robot reconoce su ID y la vigila sin crear otra SELL. La pantalla avisa que es una orden externa y muestra su tipo y precio. Una `STOP_LOSS_LIMIT` externa no se presenta como el Stop Loss Market configurado. Si la venta externa se cancela, **Volver a proteger** puede crear la salida configurada tras confirmar que no queda otra venta abierta; nunca cancela ni reemplaza una venta externa activa por sí solo.

Los eventos `executionReport` del User Data Stream por `userDataStream.subscribe.signature` disparan reconciliación prioritaria. Los avisos se conservan individualmente y se revisa la prioridad entre robots; primero se atienden compras conocidas sin salida confirmada, luego avisos pendientes y finalmente el monitoreo ordinario. También se consulta cada 15 segundos y al iniciar el servidor. La suscripción reconecta y rota antes de las 24 horas. El navegador consulta el panel cada 5 segundos.

Las reglas de cada moneda se reutilizan durante un minuto y las consultas simultáneas del mismo par comparten una solicitud. Los fallos no se guardan como respuestas válidas. Para proteger una compra se consultan sus fills y reglas en paralelo, y después el saldo libre. El Stop Loss fijo se calcula desde el precio medio comprado sin esperar una cotización adicional. Una compra `FILLED` ya confirmada y persistida se reutiliza al recuperar su salida, incluso después de reiniciar; no se vuelve a consultar esa BUY completa antes de protegerla.

Se usan client IDs deterministas y se persiste la intención **antes** de enviar. Si se pierde la respuesta, se consulta ese ID aunque la orden ya esté FILLED. Si Binance no lo encuentra, se consulta el `orderId` guardado y el historial de la moneda, aceptando solo una coincidencia exacta del client ID. Nunca se adopta una orden por compartir símbolo ni se reenvía una intención de resultado incierto: Binance permite reutilizar client IDs de órdenes ya ejecutadas, de modo que usarlos por sí solos no basta para evitar duplicados. Si la salida inicial fue rechazada inequívocamente, se puede reintentar la protección con el mismo ID. Si no se puede confirmar, el robot muestra `POSICIÓN SIN PROTECCIÓN` y necesita revisión manual en Binance. No se oculta esta condición ni se libera su reserva automáticamente.

Una entrada parcialmente ejecutada no se sustituye por persecución por caída; Detener o el plazo general cancela su saldo pendiente y protege lo comprado. Si se cancela o expira parcialmente en Binance, el robot detiene la repetición, verifica fills y saldo, y protege solo lo comprado. Una salida cancelada, rechazada o expirada deja el robot desactivado y una alerta visible; no se reemplaza automáticamente. **Volver a proteger** usa un ID nuevo solo después de confirmar el estado de la venta anterior. Si su envío queda incierto, se busca ese ID nuevo y no se duplica la venta.

Al detener una entrada cuyo envío quedó sin respuesta, el sistema consulta su ID y el historial de órdenes, incluidas las ejecutadas. Si nunca se confirmó una orden ni una compra, cierra la ejecución y libera la reserva después de tres verificaciones satisfactorias separadas por al menos 30 segundos, una vez transcurrido un minuto desde el envío. Un fallo de consulta reinicia esa verificación; un historial truncado no confirma ausencia. Esta recuperación automática requiere una entrada de menos de tres días. Si aparece una compra, conserva su protección. Los rechazos explícitos de hora, firma, permisos o filtros cierran una entrada que no llegó a aceptarse; no dejan una compra pendiente ficticia ni reinician la repetición.

Cerrar el navegador no afecta al backend. Si el backend está apagado durante BUY FILLED, no puede colocar la salida hasta reiniciar; la entrada alojada en Binance sigue operando. Una salida ya aceptada sigue alojada en Binance aunque ambos se cierren.

## Modos de acceso y contratos con el servidor

La misma interfaz puede hablar con el servicio de tres maneras. Lo que cambia es dónde corre el proceso y cómo se abre la sesión; los robots, la cola y los contratos de respuesta son los mismos.

| Modo | Dónde está el servicio | Sesión que ve la persona | Renovación visible |
|---|---|---|---|
| Local | Este mismo computador (`127.0.0.1:3002` en desarrollo, `127.0.0.1:4002` compilado) | Sesión local automática del equipo | Si vence, se restablece sola antes de ejecutar la acción rechazada (`LOCAL_SESSION_EXPIRED`) |
| Local con Google | Otro dispositivo o red, contra el servicio de este equipo | Inicio de sesión con Google; puede recordar el dispositivo | Un dispositivo recordado renueva solo lecturas. Una mutación remota nunca se reenvía sola tras renovar: la pantalla pide revisar los datos y reconfirmar |
| VPS | Un servidor VPS (ver la [guía del VPS](docs/GUIA_VPS.md)) | Inicio de sesión con Google, igual que el modo anterior | Igual que el modo con Google; algunas superficies solo locales no están disponibles |

Los contratos portables de emergencia, importación, diagnóstico público y códigos de error viven en `shared/` y se validan en tiempo de ejecución al llegar (los tipos de TypeScript no validan el JSON recibido). La respuesta pública de emergencia no incluye quién la activó ni rutas internas, y el texto copiable de **Copiar diagnóstico** solo lleva código estable, `requestId`, modo, entorno y horas.

Flujo visible cuando una respuesta no basta para afirmar el resultado:

- Una respuesta vacía válida (`204`) se acepta como vacía; un cuerpo inválido (por ejemplo, el HTML de un proxy) nunca se toma como éxito de una acción: se muestra incertidumbre y se consulta el estado antes de repetirla.
- `OPTIMIZATION_NOT_FOUND` al consultar una búsqueda significa que ese trabajo ya no existe (reinicio o rotación): solo se descarta ese identificador guardado y se puede iniciar una búsqueda nueva.
- `ACTIVATION_OPERATION_NOT_FOUND` al consultar un recibo conserva la operación pendiente: se seguirá consultando por su identificador y la activación no se reenvía. Cerrar una operación incierta solo ocurre con la confirmación explícita «Cerrar si no llegó».
- `APPROVAL_ALREADY_USED` no repite la acción: se conserva el identificador de la confirmación para consultar su recibo.
- El texto en español que acompaña a cada código es solo presentación: si el servidor tradujera el mismo código con otras palabras, la decisión del cliente sería la misma, porque nace del código estable.

Ejemplos sintéticos (sin secretos):

```http
GET /api/activation-operations/00000000-0000-4000-8000-000000000001
```
```http
HTTP 404
{"code":"ACTIVATION_OPERATION_NOT_FOUND","error":"La solicitud todavía no figura en el servicio."}
```
La pantalla conserva «Comprobando la solicitud» y vuelve a consultar ese mismo identificador; no envía otra activación.

```http
GET /api/backtest/optimizations/00000000-0000-4000-8000-000000000002
```
```http
HTTP 404
{"code":"OPTIMIZATION_NOT_FOUND","error":"Búsqueda no encontrada. El servicio pudo reiniciarse o la búsqueda ya fue retirada."}
```
Solo se descarta ese identificador de búsqueda; el historial de precios no se toca.

```http
GET /api/emergency
```
```http
HTTP 200
{"paused":true,"reason":"Pausa de entradas","at":"2026-01-02T03:04:05.000Z","openEntries":0,"queuedActivations":0}
```
Sin actor, rutas ni materiales de autenticación.

```http
POST /api/presets/import
{"presets":[...],"expected":[...]}
```
```http
HTTP 200
{"created":1,"updated":2,"total":3,"deferred":[],"validationDeferred":false}
```
Si este cuerpo no trae esos conteos (o no suman el total), la importación no se presenta como completada.

## Seguridad y almacenamiento

- Secret transitorio en el formulario únicamente para enviarlo al backend local; sin valores incrustados en el bundle, localStorage, sessionStorage, URLs ni logs. La API nunca devuelve el Secret.
- Credenciales cifradas con AES-256-GCM en SQLite. En Windows la clave de cifrado se protege con DPAPI CurrentUser; en otros sistemas se usa un archivo con permisos 0600.
- Sesión local con cookie HttpOnly/SameSite Strict, token CSRF, validación de Origin y Host, límites de solicitudes y Helmet. No está diseñado para exponerse en Internet ni en la LAN.
- Las credenciales de un perfil no se pueden cambiar ni eliminar con robots pendientes o programados en ese mismo entorno. Cambiar la cuenta mostrada no detiene ni transforma los robots.
- Carpeta `data/`: base SQLite, WAL y clave protegida. No versionar ni compartir. DPAPI requiere el mismo usuario Windows para abrir la clave después de reiniciar.
- Tablas: settings, bots, orders, fills, trades y events; tablas auxiliares separadas para el adaptador de pruebas.

## Por moneda

Abre **Por moneda** o pulsa el gráfico junto a un par en Mi cuenta, Robots, Historial, bStocks o Asegurar tramos. El enlace con flecha sigue abriendo Binance. Puedes buscar `BTC`, `BTCUSDT` o `BTC/USDT`. El selector del análisis permite revisar otro entorno sin cambiar la cuenta de operación.

La consulta inicial cubre desde el día 1 del mes hasta hoy en Chile. Ambas fechas son inclusivas. Las flechas cambian de mes y **Mes actual** restablece el intervalo automático. **7 días** y **30 días** fijan un período que termina hoy. En pantallas pequeñas abre **Filtros** para cambiar moneda, entorno o fechas.

La línea muestra el acumulado del período y las barras muestran el resultado de cada día con cierres calculados. Mueve el puntero, toca un gráfico o usa las flechas del selector de fecha para consultar ambos valores a la vez. Los puntos dorados indican eventos de tramos disponibles. El resumen conserva los totales de todo el período. Abre **Cómo se calculan los resultados** para revisar los importes con mayor precisión.

- **Manual** agrupa compras manuales con tramos, ventas observadas y ventas directas registradas. El costo de las directas se asigna a las compras registradas más antiguas, incluso si son anteriores al período.
- **Robot** incluye cierres de entradas automáticas normales y de repetición, aunque utilicen tramos.
- **Ambos** reúne los dos orígenes. El retorno divide el P/L neto por el costo vendido. Cada ejecución de venta directa cuenta como un resultado y cada operación cerrada por el motor cuenta como otro. La caída máxima se calcula sobre el acumulado al cierre de cada día.

Las órdenes gestionadas se excluyen del cálculo directo. El registro manual pertenece al perfil conectado y puede tener interrupciones. Los cierres del motor se conservan por entorno y pueden incluir perfiles anteriores. La pantalla consulta datos locales y muestra advertencias si faltan costos, comisiones o cobertura. Eliminar una ejecución del historial también la retira de estas estadísticas.

**Robots y tramos actuales** muestra las ejecuciones, la cola y las configuraciones de la moneda en el entorno consultado, incluso al revisar meses anteriores. El P/L abierto se presenta aparte. La actividad reciente se filtra por fechas entre los últimos 20 avisos globales que conserva el servicio.

## P/L

Antes de comprar, la tarjeta del robot muestra precio actual, variación desde su referencia inicial, activación configurada y última lectura. Cuando Binance informa `trailingTime`, muestra hora de activación, precio de referencia aproximado, mínimo observado, rebote y nivel estimado de compra. La referencia intenta usar el primer trade agregado del milisegundo de activación; si no está disponible, usa el precio al detectarla y lo indica. Las lecturas se realizan aproximadamente cada 15 segundos y pueden omitir extremos entre muestras; las referencias de trailing mostradas no modifican el trailing nativo; la cancelación por caída utiliza su referencia inicial fija. Un fallo al leer el precio se muestra por separado y no convierte una orden pendiente en error.

El botón **Activar sonido** habilita avisos para entrada aceptada, activación de trailing, compra parcial/completa, salida aceptada, venta completa, cancelación y errores. El navegador requiere ese clic en cada sesión para habilitar audio. El primer listado de robots no reproduce acciones antiguas; las actualizaciones de precios son silenciosas. Los avisos necesitan la página abierta y audio permitido por el navegador; pueden demorarse por el sondeo o si el navegador suspende la pestaña. El estado de trading no depende de los sonidos.

**Mi cuenta** muestra el saldo USDT disponible y las operaciones de los robots. Se retiró el listado de activos de la billetera y sus consultas de precios e historial de compras. Los endpoints antiguos de cartera responden 410 para que una pestaña sin actualizar tampoco continúe esas consultas.

El saldo USDT del panel se actualiza en segundo plano, con un intervalo mínimo de 15 segundos después de terminar cada lectura. La pantalla responde sin esperar a Binance; antes de la primera lectura muestra un guion, y ante un fallo conserva el último saldo con su fecha y un aviso de que puede estar desactualizado. Esta lectura visual no se utiliza para autorizar compras: los inicios siguen comprobando permisos y cuenta actuales. Las consultas simultáneas de cuenta, permisos y precio de una misma moneda comparten la solicitud en curso, sin conservar esos resultados como caché para validaciones posteriores.

El motor revisa únicamente las órdenes de los robots y ya no consulta la cuenta al terminar cada reconciliación. Los inicios programados consultan filtros y cotizaciones individuales de los pares programados, en lugar de descargar todo el mercado o esperar una cotización común para el lote. Un fallo en una moneda no impide validar las demás; se conserva el minuto de tolerancia y la reconciliación de órdenes inciertas sin reenviarlas.

La columna **P/L abierto · Últimas 3** en Robots muestra el P/L de la posición comprada en USDT y porcentaje, seguido de los tres resultados cerrados. La tarjeta de Mi cuenta muestra el mismo P/L abierto. Utiliza el precio que el motor ya consulta aproximadamente cada 15 segundos; no agrega consultas de cartera. Muestra la fecha del precio y, si falla la cotización, conserva la última cifra con un aviso sin modificar la protección de venta. Si todavía no hay precio, muestra un guion en vez de suponer que no hay ganancia ni pérdida.

El P/L abierto es estimado sobre la cantidad neta que queda sin vender y su coste proporcional de compra; excluye la comisión de una venta todavía no ejecutada. El realizado asigna el coste proporcionalmente a la cantidad efectivamente vendida y descuenta comisiones conocidas. Por decisión de producto vigente, las comisiones en otros activos (por ejemplo BNB) se convierten al precio actual (`ticker`) en USDT cuando está disponible y se marcan como completas (estimado en USDT); si falta cotización, quedan registradas por activo. Los máximos, mínimos y drawdown son observaciones periódicas, no los extremos exactos del exchange, y nunca controlan órdenes.

## Documentación oficial revisada (1 octubre 2026)

- [Trailing Stop FAQ](https://developers.binance.com/en/docs/products/spot/faqs/trailing-stop-faq): BIPS, tipos soportados, stopPrice opcional y límites por lado.
- [Trade REST](https://developers.binance.com/en/docs/catalog/core-trading-spot-trading/api/rest-api/trade): creación y cancelación, parámetros y ejecución MARKET de STOP_LOSS.
- [Account REST](https://developers.binance.com/en/docs/catalog/core-trading-spot-trading/api/rest-api/account): cuenta, estado de órdenes y myTrades con paginación.
- [General REST](https://developers.binance.com/en/docs/catalog/core-trading-spot-trading/api/rest-api/general): exchangeInfo y server time.
- [Market REST](https://developers.binance.com/en/docs/catalog/core-trading-spot-trading/api/rest-api/market): ticker/price.
- [Filters](https://developers.binance.com/en/docs/products/spot/filters): LOT_SIZE, PRICE_FILTER, NOTIONAL y TRAILING_DELTA. Binance valida además filtros dinámicos, de cuenta y límites de órdenes; sus rechazos se muestran al usuario.
- [WebSocket API oficial](https://github.com/binance/binance-spot-api-docs/blob/master/web-socket-api.md): firma HMAC y userDataStream.subscribe.signature.
- [Testnet](https://developers.binance.com/en/docs/products/spot/testnet/general-info): URLs, fondos virtuales y reinicios periódicos.
## Probabilidad por sesión en Robots

Los robots normales muestran la sesión de mercado, la distancia al mínimo, los retornos, la racha roja y la probabilidad. En Configuración → Sesión de mercado puedes ajustar la hora de apertura de Chile para calcular la variación de sesión y la distancia al mínimo. El horario inicial es 10:29 y la sesión cierra a las 18:00. En Repetición se muestran las métricas de ejecución y se omiten las lecturas de sesión y probabilidad.

La columna Probabilidad usa la fórmula configurada (base 68, ajustes +12/+7/+3/-7, límites 40–90) y se ordena de mayor a menor con el primer clic. El detalle aparece al pasar el mouse. retorno_1d, retorno_3d, racha_roja y movimiento_fuerte_5d reemplazan las columnas 12h, 24h, 48h y 72h.

El historial público de Binance se agrupa en sesiones de America/Santiago, desde las 10:30 hasta antes de las 10:30 del día siguiente, incluyendo cambios de horario. El retorno diario compara apertura y cierre; el de tres sesiones se compone multiplicativamente. La racha se consulta hacia atrás hasta encontrar una sesión no negativa. Movimiento fuerte significa retorno absoluto de al menos 4%, no rango intradiario.

Desde las 17:00 de Chile hasta antes de las 10:30 del día siguiente, el backend muestra una probabilidad provisional para la sesión que comenzará a las 10:30. Se actualiza cada minuto usando el último minuto cerrado de Binance: el retorno de la sesión anterior sigue siendo parcial y se incluye así en los cuatro indicadores. A las 10:30 se confirma con el cierre completo y queda fija durante la sesión. Antes de las 17:00 se muestra la sesión del día. La columna identifica fecha de sesión, estado provisional/definitivo y hora de actualización; el detalle indica hasta qué momento se usaron datos. La tarea se revisa cada 15 segundos y el navegador consulta cada 5 segundos. Se reintenta cada minuto si falla Binance; con datos incompletos se muestra un guion y el error, sin inventar una probabilidad. Mantener el backend ejecutándose para la actualización automática.

Cada cálculo se guarda en SQLite: session_probabilities mantiene la última versión por moneda y fecha de sesión, y probability_history conserva las actualizaciones, incluyendo estado provisional y corte de datos. Se comparte entre robots de la misma moneda en todos los entornos y se recupera después de reiniciar. Esta cifra aplica la heurística solicitada para el objetivo +1,5%; no mide una frecuencia histórica calibrada.



En repetición, el tiempo por intento se configura en minutos (2 por defecto) y se exporta como `plazo_loop_minutos`. Los valores existentes y CSV con `plazo_loop_segundos` conservan su duración. El reinicio por caída queda eliminado del loop, incluso en ejecuciones con configuraciones antiguas. Activar después de caída sigue disponible; tras enviar el trailing BUY, las bajadas no reinician el intento. El robot normal conserva su cancelación por caída.

El selector de pares conserva el último catálogo público válido por entorno, incluso tras reiniciar el servicio. Si Binance falla temporalmente, puede usarlo durante hasta 24 horas; la respuesta incluye `X-Spot-Market-Warning`. La ejecución valida directamente con Binance antes de comprar. Sin un catálogo anterior, una desconexión se informa como HTTP 503 y se reintenta; 422 queda para errores de configuración, símbolos o permisos.




Ejemplos completos en cuenta demo: [robots normales](docs/robots-normales-ejemplos.csv) y [robots de repetición](docs/robots-repeticion-ejemplos.csv). Activation Price en **0** desactiva la condición en todas las entradas; no implica comprar inmediatamente ni desactiva el Trailing BUY. El diccionario explica cada campo, los bloques opcionales y qué significa 0 o vacío en cada caso.

Para actualizar estos archivos después de cambiar las definiciones compartidas: `node --import tsx scripts/export-robot-guide.mjs`. Las pruebas comprueban que los ejemplos, la guía generada y los importadores sigan coincidiendo.

El robot normal permite **Esperar inicio (segundos)**, de 0 a 86400. A las 10:30 fija el open de ese segundo; con espera 30 no envía una BUY antes de las 10:30:30. Caída, subida y Activation Price porcentual de la principal conservan ese open. En Binance consulta solo la vela de ese segundo para ese símbolo; si falta la referencia no compra sin validar. El trailing comienza al recibir Binance la orden, sin reconstruir mínimos previos. **Cancelar por subida fuerte** requiere Esperar inicio mayor que 0; con 0 queda desmarcada y deshabilitada y la API/CSV rechazan un porcentaje activo. Cancela al observar el porcentaje desde el open mientras no haya compra; las posiciones parciales/completas conservan su protección. La caída durante la espera cancela sin persecución o prepara únicamente la persecución para enviarla al finalizar la espera. Se conserva Detener y plazo general desde el inicio original. Disponible también en simulación, combinaciones, guía y CSV (`esperar_inicio_segundos`, `cancelacion_subida_pct`). Los robots existentes sin estos campos y sus órdenes no se modifican.

En repetición, **Referencia de la caída** ofrece **Precio al comenzar cada intento** (predeterminado; al vencer la espera opcional toma una nueva referencia) y **Máximo de una ventana móvil** (máximo observado durante el período configurable, por defecto 5 min; no reinicia por bloques ni usa el plazo por intento). Por ejemplo, un máximo de 110 y caída de 5% habilitan la BUY en 104,50 mientras el máximo siga en la ventana. Empieza a reunir precios al comenzar la espera, conserva los guardados al reiniciar el servicio y caduca los vencidos; no reconstruye precios anteriores ni picos durante desconexiones. Una BUY enviada espera su compra y venta antes de repetir. El simulador, combinaciones y CSV conservan el modo (`referencia_caida` y `periodo_maximo_minutos`).

Repetición incluye **Detener nuevas compras por subida**, opcional y desactivado por defecto. Usa el precio fijo del primer arranque de la sesión (open del segundo programado si corresponde), sin moverlo en los siguientes intentos, ciclos ni reinicios del servicio. Si observa el porcentaje de subida configurado, detiene la repetición, cancela una BUY pendiente y protege cualquier cantidad comprada, conservando la salida. Se aplica también durante la pausa entre ciclos; no se reanuda al bajar. Solo un nuevo Play inicia otra sesión con referencia nueva. CSV `detener_subida_sesion_pct`; también en simulación, combinaciones e informes. No reconstruye picos no observados durante desconexiones y no habilita esta opción en configuraciones existentes.

El robot normal separa **Esperar inicio** (solo principal) de la **Persecución por caída**, que puede enviar su trailing BUY antes de acabar la espera. Los límites **Subida fuerte desde open** y **Caída desde open** solo cancelan la principal y cada uno permite **Al tocar el límite** (`touch`) o **Al terminar la espera** (`at-start`). Touch registra el cruce observado aunque se recupere; at-start mira el precio vigente al enviar, no las excursiones anteriores. Una principal cancelada deja armada la persecución si está configurada. No se envían dos BUY simultáneas: se confirma la cancelación sin compra de la principal, o se protege cualquier compra parcial/completa. La antigua segunda oportunidad posterior a la venta fue eliminada; las órdenes ya enviadas siguen monitoreadas y las tareas pendientes se retiran sin crear nuevas órdenes. La guía y los CSV documentan cada modo.
# Vista bStocks y reinicio estable

En **Asegurar tramos → Agregar compra manual**, consultar una moneda selecciona
la compra más reciente y muestra su precio promedio, la cotización y el P/L porcentual
sin comisiones. El stop fijo se puede indicar en USDT o como porcentaje desde la compra.
Por ejemplo, con compra a 100 y precio actual de 98, un stop en −3% equivale a 97;
−1% y −2% se rechazan porque el stop debe quedar estrictamente bajo el precio actual.
El servidor vuelve a comprobarlo con una cotización nueva y aplica el paso de precio
de Binance antes de enviar la orden.

Si ya hay una venta protectora abierta, **Protección inicial → Ya tengo stop**
permite asociarla sin crear ni cancelar órdenes al agregar la posición. Cuando la
cantidad supera ligeramente el neto recibido por una comisión o redondeo, se muestra
la diferencia y se exige marcar **Aceptar la cantidad del stop existente**. Solo se
admite un extra menor a un paso de `LOT_SIZE`, dentro de la cantidad comprada, con
saldo bloqueado confirmado y sin que la orden pertenezca a otra posición. Los tramos
conservan la cantidad de esa orden. El saldo extra se incorpora al coste estimado al
precio promedio de la compra; no se inventa una ejecución histórica para ese saldo.

En la fila de la compra manual, **Repetir cuando se venda** permite elegir un robot
de repetición detenido de la misma moneda y cuenta. **Confirmar inicio después de
vender** guarda la espera y una copia de sus parámetros. Conserva la protección
actual y no envía compras mientras la venta siga abierta, parcial, cancelada o sin
confirmación completa de sus ejecuciones. Cuando el motor confirma la venta completa,
se encola una sola activación con un identificador persistente. La espera sobrevive a
reinicios y puede cancelarse desde la posición o con **Cancelar espera** en Robots.
La compra manual no consume el límite de compras ni el P/L de la nueva repetición.
El robot usa su capital configurado, no necesariamente todo el producto de la venta;
su horario inicial se reemplaza por el momento de la venta confirmada. Hay que mantener
el servicio encendido para detectar la venta e iniciar el robot; si estaba apagado,
se reanuda la comprobación al levantarlo.

La misma espera puede prepararse en **Configurar robot de repetición → Cuándo iniciar
→ Al vender compra manual**, seleccionando una posición de la misma moneda y cuenta.
**Guardar configuración** guarda la selección. Al pulsar **Play** o **Guardar y
ejecutar** con una venta pendiente, se programa la espera. Si la compra vinculada ya se
vendió y queda otra compra manual activa de la misma moneda y cuenta, el formulario
pide que selecciones esa compra. Si no queda otra compra activa, el inicio será inmediato.
Para una activación real, la confirmación muestra cuál de los dos inicios se aplicará.
Si la venta termina durante la confirmación, vuelve a pulsar Play para revisar la propuesta
actualizada. Para cambiar manualmente a **Ahora**, cancela primero cualquier espera activa.

Las activaciones reales desde la tabla y **Guardar y ejecutar** requieren una
propuesta del servidor que se puede usar una sola vez y vence a los dos minutos.
Si cancelas la propuesta después de guardar, la configuración queda disponible en Robots.

La cola muestra los resultados recientes de cada solicitud de activación. Si se pierde
la respuesta, conserva la referencia y consulta el resultado al recuperar la conexión.
**Consultar y cerrar si no llegó** revisa el registro y, si el servicio aún no recibió
la solicitud, cierra su identificador para que una entrega tardía no pueda activarla.
Las solicitudes aceptadas conservan su curso. Si un lote tiene resultados parciales,
puedes revisar cada robot y volver a activar los que figuran como rechazados. Los
detalles se conservan al menos 30 días y el servicio mantiene los identificadores
retirados para impedir su reutilización.

En **Agregar compra manual**, el campo obligatorio **Acción después de vender**
permite elegir explícitamente **Solo proteger** o **Iniciar robot de repetición al
vender**. La segunda opción protege y programa la espera en la misma solicitud,
con una confirmación del robot seleccionado y un panel persistente **Robots activos
esperando una venta**. Si la protección se guardó pero la espera falló, se informa
como un resultado parcial y **Reintentar solo la espera** evita agregar otra vez la
misma compra. Las ventas anteriores sin una espera registrada no disparan compras
retroactivas.

**Al vender compra manual** también consulta directamente las compras recientes y los
stops individuales abiertos de Binance de la moneda y cuenta seleccionadas. No exige
un perfil ni incorporar la compra a **Asegurar tramos**. Guardar conserva los IDs;
Play verifica las ejecuciones y la venta y crea solo un seguimiento de observación.
Ese seguimiento no crea, cancela, reemplaza ni restaura ventas. Si el stop se cancela,
la espera muestra el problema y no inicia compras. Solo la venta completa confirmada
activa la repetición. Las posiciones que ya tienen tramos siguen disponibles como
otra opción del mismo selector.

Una compra en **solo observación** aparece también en **Asegurar tramos** con el
botón **Activar tramos sin perder la espera**. El formulario carga la compra y su
stop automáticamente; solo hay que elegir el perfil. Se conserva el identificador
de la posición y la vinculación con la repetición, incluso si después un tramo
reemplaza el stop. No se agrega la compra de nuevo ni se programa otra espera.

En bStocks, **Al máximo histórico** y **Al mínimo histórico** muestran la distancia
porcentual al extremo. Usan máximos y mínimos de las velas diarias
desde la primera vela disponible del par en Binance; no incluyen la acción antes de
ese listado. La lectura tiene su propia cola y caché en SQLite, se actualiza cada hora
releyendo el último día y conserva avances por páginas si se interrumpe. Mientras se
calcula, las otras columnas permanecen disponibles. Los nuevos extremos observados en
el precio actual se conservan también. Los encabezados ordenan por distancia porcentual.

Abre **bStocks** en el menú. El catálogo público de Binance se filtra por la etiqueta
`bStocks`, se guarda en SQLite y se renueva cada 24 horas mientras la API está encendida.
Incluye todos los pares USDT publicados con esa etiqueta y separa los robots programados,
inmediatos y de repetición. Los botones Configurar e Iniciar usan el formulario y la cola
de activaciones existentes; consultar esta página no ejecuta operaciones.

El mínimo permite elegir entre 1 y 90 días corridos. Las estadísticas se calculan en
una cola de baja prioridad y se guardan con su hora de lectura; la primera carga puede
tardar varios minutos. Si falta historial suficiente, no se publica un mínimo parcial
como si cubriera todo el período. Las sesiones usan la apertura configurada y cierran a
las 18:00 de Chile, de lunes a viernes, sin calendario de festivos. La probabilidad usa
la fórmula heurística existente sobre sesiones cerradas; no es una frecuencia de éxito
validada. La comparación horaria usa precios de apertura de velas de un minuto, sin
comisiones; hasta ahora usa el último precio disponible.

La tabla separa los retornos de 1 y 3 días y muestra las distancias al mínimo de sesión
y del intervalo. El retroceso indica cuánto se devolvió de la subida desde el precio
inicial hasta el máximo. Si abre en 100, sube a 105 y vuelve a 102, el retroceso es 60 %.
Ambas columnas usan el mismo umbral de subida máxima, configurable en los filtros y
guardado en el navegador. Por defecto, la subida debe superar el 3 %.

La tabla muestra probabilidad y retornos de 1 y 3 sesiones al comienzo, con colores
para las variaciones y enlaces al par de Binance. Los intervalos se calculan y guardan
por separado: cambiarlos o consultar una hora sin historial no borra las estadísticas
del activo. La búsqueda da prioridad a los símbolos coincidentes en las colas de lectura.

Para reconstruir y reiniciar el proyecto:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\start-stable.ps1
```

El script comprueba el motor, reemplaza los procesos identificados del servicio,
espera que los puertos 3002 y 4002 queden libres e inicia el supervisor oculto.
Después espera una respuesta de la API. Conserva los datos y no cierra aplicaciones
ajenas. Se mantiene el bloqueo de reinicios durante fases críticas de ejecución.
`-SkipBuild` reutiliza la compilación disponible; si el modo desarrollo sigue activo en el puerto 3002, usa `-ReplaceDevelopment` para sustituirlo.

## Restauración supervisada de respaldos

1. Detén el servicio de forma coordinada con `.\scripts\stop.ps1` (espera que no haya operaciones críticas ni cierres pendientes).
2. Conserva una copia completa de la carpeta `data/` actual (`spot.sqlite`, `-wal`, `-shm` y `master.dpapi`/`master.key`) en un lugar aparte. Nunca mezcles archivos `-wal`/`-shm` de generaciones distintas ni borres la clave original si existen perfiles cifrados.
3. Verifica la copia elegida en modo solo lectura con `verifyBackupCopy(ruta)` (`server/backup-verifier.ts`): el informe separa integridad física (`quickCheck`/`integrity`), versiones (`versions`: futuras son problema; anteriores se avisan como heredadas) y coherencia lógica (`logical` con `problems` por código —esperas huérfanas, JSON inválido, identificadores que no coinciden, trabajos duplicados, tablas faltantes— y `warnings` para datos heredados, recibos vencidos o trabajos retirados de la retención), además de recuentos. No toca la base viva ni expone credenciales.
4. Antes de restaurar, ensaya la copia fuera de línea en un destino nuevo y vacío (nunca sobre la instalación):

   ```powershell
   node --import tsx scripts/restore-rehearsal.mjs <copia.sqlite> <destino.sqlite> [--key-dir <carpeta-de-la-clave>] [--record <ruta-json>]
   ```

   El ensayo abre primero la copia en solo lectura, la copia con creación exclusiva (rechaza origen igual a destino y destino ocupado, sin sobrescribir nada), verifica la copia de ensayo y compara recuentos y versiones; si algo falla después de copiar, retira el destino parcial. No inicia motores, no crea claves y no modifica la fuente. Sin `--key-dir` la clave queda pendiente (`pending-key`); con `--key-dir` comprueba que esa clave abre los perfiles cifrados de la copia sin crear una nueva. Códigos de salida: `0` copia ensayada y verificada (con clave comprobada cuando se pidió), `2` copia verificada con clave pendiente, `3` origen ausente, origen igual a destino o destino ocupado, `4` la copia no superó la verificación, los recuentos no coinciden o falló la copia, `5` clave incompatible. El panel **Estado del sistema y respaldos** muestra por separado la última copia creada, la integridad y las relaciones verificadas (registradas tras cada respaldo correcto), el último ensayo de restauración si se guardó con `--record` y el último aplazamiento con su fecha y causa.
5. Restaura en una carpeta de trabajo limpia con su clave correspondiente y revisa en el panel cualquier orden que haya podido cambiar en Binance después de la fecha del respaldo antes de habilitar nuevas entradas. Una reversión de código no revierte órdenes externas.

## Límite de confianza local

La cookie de sesión y el token CSRF se comparten por proceso en loopback (`127.0.0.1`) y no distinguen usuarios de Windows. No expongas la aplicación en LAN. Mantén `data/` y `.logs/` fuera de `public/` y nunca uses enlaces simbólicos hacia datos privados.

El supervisor sirve la interfaz compilada directamente incluso mientras la API se
recupera. Los fallos de la API siguen mostrándose en las lecturas; no se repiten
automáticamente las acciones de compra o activación. Diagnóstico en `.logs/stable.log`
y `.logs/api.err.log`.

## Compatibilidad de datos antiguos

Las rutas `GET /api/portfolio` y `GET /api/portfolio/prices` responden 410 a pestañas antiguas. La interfaz no las consulta. Telegram utiliza `server/inventory-cost.ts` para estimar costes. `AccountTrade` también se utiliza en el historial y la protección de posiciones.

La segunda oportunidad se admite al leer configuraciones y CSV antiguos. El motor rechaza nuevas ejecuciones con `secondOpportunityOf` y sigue protegiendo las órdenes hijas ya enviadas. Los CSV nuevos omiten esa columna.

