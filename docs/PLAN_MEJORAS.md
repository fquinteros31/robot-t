# Plan de mejoras de Spot · Segunda revisión

26 de diciembre de 2026 · Windows · PowerShell · Aplicación local en español

**Estado.** Por moneda está implementado. Quedan 15 fichas activas según la revisión del código actual. El índice conserva sus identificadores para que puedas usar el mismo encargo en sucesivas sesiones.

## Encargo para Flash

Usa el mismo encargo en cada sesión. Para elegir una ficha concreta agrega «Trabaja B02». Para resolver un solo paso agrega «Trabaja B01.1».

> Lee AGENTS.md y docs/PLAN_MEJORAS.md. Elige la primera ficha pendiente del orden de ejecución cuyas dependencias estén resueltas. Si te doy un identificador, trabaja únicamente esa ficha o ese paso.
>
> Comprueba qué sigue pendiente en el código y las pruebas. Reproduce el problema o toma la medición que pide la ficha. Si un paso ya está resuelto, compruébalo y regístralo sin volver a implementarlo. Si dejó de aplicar, anota el motivo con evidencia concreta y retíralo de los pendientes.
>
> Implementa únicamente el trabajo pendiente de la ficha elegida. Conserva los cambios locales y usa datos de prueba. Ejecuta las verificaciones de la ficha y npm run typecheck con los sustitutos locales que indica el plan. Actualiza esa ficha con los pasos completados, las pruebas ejecutadas y cualquier bloqueo.
>
> Cierra la ficha cuando todos sus criterios aplicables estén verificados. Si no puedes terminarla, déjala abierta e indica el paso exacto que falta. Resume el resultado y termina la sesión sin iniciar otra ficha.

## Índice de ejecución

Marca `[x]` al verificar todos los criterios aplicables de la ficha. Si queda trabajo, conserva `[ ]` y anota el paso pendiente o el bloqueo en su registro. Si una ficha entera dejó de aplicar, retírala del índice y del orden de ejecución y conserva una nota breve con la evidencia.

| Estado | Ficha | Prioridad | Alcance | Dependencia |
|---|---|---|---|---|
| [ ] | B01 | P0 | Cierre y reanudación del servicio | Independiente |
| [ ] | B02 | P0 | Evitar sobrescrituras desde formulario y simulador | Independiente |
| [ ] | B03 | P1 | Historial coherente tras cambios de filtro y errores | Independiente |
| [ ] | B04 | P1 | Atribución de datos y evidencias por perfil | B07.1 antes de validar la migración |
| [ ] | B05 | P1 | Cobertura manual y conciliación de resultados | B04 para integrar perfiles nuevos |
| [ ] | B06 | P1 | Identidad y auditoría de activaciones | Independiente |
| [ ] | B07 | P1 | Verificación y ensayo de restauración | Independiente |
| [ ] | B08 | P1 | Precisión de precios, cantidades y P/L | Independiente |
| [ ] | B09 | P2 | Estadísticas e historial con muchos registros | B03, B04 y B05 antes de cambiar las consultas o la caché. La medición es independiente |
| [ ] | B10 | P2 | Consultas en segundo plano y varias pestañas | Independiente |
| [ ] | B11 | P2 | Caché de simulaciones por horario | Independiente |
| [ ] | B12 | P2 | Estado verificable de alertas de Telegram | Usar identidad de B04 si ya existe |
| [ ] | B13 | P2 | Historial ampliado de tramos por moneda | B04 y decisión D03 antes de guardar historial adicional |
| [ ] | B14 | P2 | Pruebas de navegador reproducibles | Independiente |
| [ ] | B16 | P1 | Fechas dinámicas, sugerencias y paginación por moneda | Independiente |

**Orden de ejecución** — B01 → B02 → B03 → B06 → B07 → B04 → B05 → B08 → B16 → B14 → B10 → B09 → B11 → B12 → B13. Si una ficha queda bloqueada, registra cuál es el paso que falta. En la siguiente sesión puedes elegir la primera ficha habilitada.

## Comportamiento vigente de Por moneda

- **Por moneda** abre desde el menú y desde el gráfico de Mi cuenta, Robots, Historial, bStocks, posiciones, tenencias sin tramos y actividad. La flecha externa conserva el enlace a Binance. El entorno consultado puede diferir de la cuenta operativa. Buscar `BTC`, `BTCUSDT` o `BTC/USDT` identifica el mismo par. No reconstruir la cartera retirada.
- **Rango y gráficos.** Del primer día del mes a hoy en Chile al entrar, fechas inclusivas, navegación mensual, gráficos diario y acumulado sobre días con resultados, indicadores y tabla de 25 filas. Las métricas corresponden al período entero. El estado vigente muestra las ejecuciones, la cola, configuraciones y tramos aunque el período sea anterior.
- **Origen.** Robot agrupa compras automáticas, incluso con tramos. Manual agrupa ventas directas, compras manuales protegidas y ventas observadas. Ambos suma los dos grupos. En el registro directo cada ejecución de venta con costo conocido cuenta una vez. En el motor cuenta cada cierre conciliado. La cantidad aún abierta queda aparte.
- **Límites vigentes.** Las ventas manuales dependen de la captura local. Los cierres del motor están separados por entorno. El histórico de avisos de tramos solo conserva 20 eventos globales. B04, B05 y B13 cubren estas limitaciones.

## Reglas comunes y comandos

1. Desde la raíz, usar `rg --files` y `rg -n` limitados a los archivos de la ficha. Revisar `git status --short` y conservar cambios locales, también los archivos nuevos sin seguimiento. No descartar trabajo de otras sesiones ni reformatear archivos enteros por un cambio local.
2. La columna de dependencia indica qué comprobar. Si la función ya existe, añadir o ejecutar la prueba de aceptación antes de duplicarla. Para una regresión anotar el fallo funcional esperado. Un fallo del navegador, permisos o entorno no demuestra el defecto.
3. Reutilizar `tests/helpers/local-api.ts` con puerto efímero, `Store(':memory:')`, adaptadores falsos y relojes controlados. Para archivos, usar directorios temporales propios y cerrarlos en `finally`. No leer `data/`, credenciales, bases reales ni registros privados. No ejecutar `npm run dev`, el lanzador estable, scripts de parada, despliegues ni restauraciones sobre la instalación. No enviar órdenes o mensajes reales.
4. Mantener `decimal.js` para importes y `America/Santiago` para calendario. Conservar identidad global de robots, selección de cuenta, propuestas para Real, estrategia, plazos, ventas parciales confirmadas, capital de referencia, respaldo porcentual y programación por encima del saldo. Conservar las comisiones actuales, incluida la estimación por cotización vigente cuando corresponda. No revalorar el pasado.
5. Hay dos archivos nuevos previstos en los comandos de validación. Crear `tests/format-number.test.ts` en B08.1 y `scripts/benchmark-history.mjs` en B09.1 antes de ejecutar sus comandos. Para cada ficha correr además `npm run typecheck` y revisar `git diff --check`. Revisar también los archivos nuevos, que Git aún puede omitir del diff.
6. Para los guiones de navegador indicados en cada ficha, compilar una sola vez tras el cambio y configurar la carpeta de QA en la misma consola. Usar una carpeta de salida exclusiva para pruebas.

```powershell
npm run build -- --outDir .logs/qa-plan-build
$env:QA_DIST = '.logs/qa-plan-build'
```

Ejecutar después la línea `node --import tsx scripts/…` de la ficha. Solo usar este procedimiento con guiones aislados. Para cerrar cada prioridad y al terminar el ciclo ejecutar `npm run qa:full`. Consultar el resultado generado por esa ejecución en `.logs/qa-full-report.json`. No afirmar que pasó una prueba omitida.

## P0 · Ejecución y configuración

### B01 · Cierre coordinado con trabajo real en curso

**Punto de partida** — Abrir `server/service-drain.ts`, `server/service.ts`, `server/app.ts` y `server/trading-priority.ts`. Buscar `track(`, `waitIdle`, `checkMaintenance`, `admission` y `resume()`. El registro de promesas aparece en las pruebas, pero falta conectarlo al servicio. El cierre ignora el booleano de `waitIdle(5000)`. Un drenaje satisfactorio termina en `readyToStop` y la reanudación solo cambia `draining`.

**B01.1** **Máquina de estados.** En `tests/service-drain.test.ts` simular una promesa controlada y dos solicitudes de drenaje concurrentes. Unificar el drenaje en curso. Definir qué ocurre si se reanuda durante la espera. Una respuesta tardía del drenaje anterior no debe devolver el servicio a `readyToStop`. Permitir volver a `running` desde `readyToStop` mientras no se haya comprometido el apagado. Dos reanudaciones no deben duplicar temporizadores.

**B01.2** **Admisión.** Inventariar en `server/app.ts` las rutas de Play, activación individual y masiva, alta directa y espera tras venta. Separar en `protectAndArm` la protección necesaria de una compra futura. Definir el control común de admisión en `server/activation-queue.ts` (`process`, `processScheduled`), `server/after-sale.ts` (`tick`) y `server/engine.ts` (`runScheduled`, `runLoopRestarts`, `resumeLoops`, `runPursuits`). Distinguir una compra nueva de la conciliación de una enviada. Conservar los trabajos aplazados y revalidar plazo, detención y propiedad al continuar.

**B01.3** **Contabilidad.** Conectar el mismo `ServiceLifecycle` creado en `startService` con las promesas finitas de operaciones críticas. Registrarlas antes de ceder el control y liberarlas al terminar la persistencia, también en rechazo. No contabilizar el propio drenaje, intervalos permanentes ni consultas de estado. Evitar que `maintenanceSafety` rechace de entrada todo trabajo que debería poder terminar durante la espera. Diferenciar estado inseguro de trabajo que se puede esperar.

**B01.4** **Cierre.** Antes de informar que está listo, comprobar otra vez estado, trabajo activo y seguridad. Evitar nuevas admisiones entre comprobación y cierre. En `service.ts` revisar también el `finally` que cierra SQLite. Ante agotamiento del tiempo, conservar el servicio operativo, indicar el motivo y evitar una confirmación falsa de cierre. Preservar Detener y la protección de posiciones compradas.

**B01.5** **Control local.** Revisar las tres rutas de mantenimiento, `scripts/process-identity.ps1`, `scripts/stop.ps1` y `scripts/stable-launcher.mjs` sin ejecutarlos contra la instalación. Probar que el token de control es obligatorio para el mantenimiento, incluso con sesión ordinaria válida. Mantener la validación de origen y host. Usar exclusivamente valores ficticios.

**Criterios de cierre** — En una prueba HTTP retener la respuesta del adaptador, no una promesa creada solo en el test de la clase. Mientras espera, intentar una nueva activación y comprobar 503 con `SERVICE_DRAINING`, lectura disponible y Detener operativo. Liberar el adaptador y comprobar una sola transición. Forzar tiempo agotado, venta confirmada durante la espera, protección pendiente de más de 60 s y cierre duplicado. Verificar cero compras extra, ningún acceso a SQLite tras cerrar y un solo aviso al supervisor.

```powershell
node --import tsx --test tests/service-drain.test.ts tests/activation-queue.test.ts tests/after-sale.test.ts tests/stop-concurrency.test.ts tests/stable-launcher.test.ts
```

### B02 · Edición simultánea y Guardar y ejecutar

**Punto de partida** — Comparar `src/PresetTable.tsx` con `src/RobotForm.tsx` y `src/BacktestPage.tsx`. El PATCH envía revisión. Los dos PUT completos la omiten. En `server/app.ts`, `requestedRevision ?? (current.revision ?? 0)` puede validar una edición antigua contra la versión recién leída. La protección transaccional ya existe en `Store.updatePreset`.

**B02.1** **Prueba HTTP.** Crear un preset con revisión 0, abrir dos copias A y B. Guardar A con capital 75 y B con capital 30. Probar por separado el PUT sin revisión y el PUT con revisión 0 obsoleta. El segundo caso ya puede estar protegido. El primero reproduce la omisión del cliente.

**B02.2** **Formulario.** Guardar la revisión de la configuración al abrir el editor. Enviar `revision` en el cuerpo del PUT cuando `persisted` sea verdadero. Tras POST o PUT válido conservar la revisión devuelta, incluso si el paso posterior de activación falla. Una réplica comienza como alta sin revisión del original. Una actualización de fondo no debe sustituir la revisión del borrador.

**B02.3** **Simulador.** En `updatePreset` de `src/BacktestPage.tsx`, enviar la revisión del preset que originó la prueba. Actualizar la referencia solo tras éxito. Mantener los resultados probados ante conflicto. Verificar la misma ruta al aplicar una combinación del optimizador.

**B02.4** **API y conflicto.** Exigir revisión entera no negativa en el PUT completo. Mantener POST e importación con sus esquemas. Ante ausencia, responder de forma explícita pidiendo recargar el cliente. Ante desacuerdo, devolver 409 con `PRESET_CONFLICT`. Comparar antes de validaciones costosas y conservar `expectedRevision` dentro de la transacción al volver de los await. Revisar `savePresetConfiguration` y `src/api.ts` para no perder el código al transformar el error.

**B02.5** **Interfaz.** Conservar el borrador y mostrar campos distintos entre la versión abierta y la guardada. Ofrecer recarga explícita. No reintentar automáticamente ni avanzar a `submitActivation` después del conflicto. Preservar la confirmación de Real y el vínculo `waitingActivationId`.

**Criterios de cierre** — En `scripts/save-execute-qa.mjs` interceptar el PUT real del navegador, comprobar revisión 0 y luego 1. Forzar un conflicto desde una segunda pestaña. Debe persistir el capital de A, seguir abierto el borrador B y registrarse cero altas o activaciones nuevas. Repetir con simulador, cambio de entorno, espera manual y validación lenta. Actualizar las llamadas antiguas de prueba que pretendan guardar válidamente.

Aplicar la preparación de navegador de las reglas comunes antes de ejecutar los guiones.

```powershell
node --import tsx --test tests/api-integration.test.ts tests/preset-ownership.test.ts tests/preset-state.test.ts tests/api-responses.test.ts
node --import tsx scripts/save-execute-qa.mjs
```

## P1 · Datos y recuperación

### B03 · Historial sin filas cruzadas ni borrado sobre datos antiguos

**Punto de partida** — En `src/HistoryView.tsx` buscar `remoteKey`, `lastOverview`, `previous?.page`, `locked` y `HistoryCard`. Un fallo puede asociar la página anterior con la clave nueva. El retorno temprano sin página oculta los filtros. El borrado individual usa su propio estado.

**B03.1** En `scripts/history-restarts-qa.mjs` crear dos operaciones distinguibles, Real BTC +10 y Demo SOL −3. Demorar la respuesta de Real, seleccionar Demo, devolver 503 y luego resolver Real. Registrar qué filas, totales y botones permanecen visibles.

**B03.2** Separar identidad del filtro (entorno, símbolo, resultado y día), identidad de página (filtro, cursor y tamaño) y generación de lectura. Aceptar respuestas solo de la generación vigente. Reutilizar el resumen únicamente si corresponden filtro y revisión. Una página anterior puede mostrarse como desactualizada solo bajo la misma identidad de página.

**B03.3** Mantener filtros y Reintentar visibles durante carga, fallo inicial y resultado vacío. Al cambiar de filtro cancelar confirmaciones, reiniciar cursor y limpiar filas incompatibles. Propagar el bloqueo por lectura pendiente o fallida a cada `HistoryCard` y al borrado masivo. Conservar el modo local cuando falte `historyVersion`.

**B03.4** En `server/history.ts` distinguir cursor ausente de cursor solicitado que ya no existe. Si cae a la primera página, indicar esa circunstancia con un campo opcional en `shared/history-stats.ts`. Limpiar el cursor en la interfaz y mostrar un aviso sin repetir la solicitud indefinidamente.

**Criterios de cierre** — Durante el error de Demo no se ven +10, BTC, su gráfico ni su enlace. Las dos formas de borrado generan cero DELETE. Al reintentar aparece solo SOL −3. Borrar el registro que inicia una página desde otra pestaña y verificar regreso a la primera, total completo y una sola advertencia. Mantener deshabilitado el borrado colectivo con búsqueda por símbolo.

Aplicar la preparación de navegador de las reglas comunes antes de ejecutar los guiones.

```powershell
node --import tsx --test tests/history.test.ts tests/api-integration.test.ts
node --import tsx scripts/history-restarts-qa.mjs
```

### B04 · Atribución de ejecuciones y evidencias por perfil

**Punto de partida** — Inspeccionar `server/runtime.ts`, `server/binance.ts`, `server/store.ts`, `server/engine.ts`, `server/manual-daily-pnl.ts` y `server/protection-positions.ts`. El registro directo usa `manualPnlScope`. El motor nuevo aísla el saldo, pero varias claves persistidas incluyen solo entorno, par e ID. Hay que verificar qué consultas pueden mezclar perfiles.

**B04.1** **Mapa y regresión.** Documentar para cada lectura y escritura de bots, órdenes, fills, confirmaciones de compra, órdenes gestionadas y seguimientos retirados la clave actual y la propuesta. En una base sintética crear A y B del mismo entorno con BTCUSDT, mismo número de orden y ejecución, costos 100 y 140. Cambiar de perfil con una respuesta de A aún pendiente.

**B04.2** **Identidad.** Introducir un identificador opaco local de perfil y capturarlo con el gateway que originó la operación. El identificador del entorno puede seguir usándose para Demo. Resolver rotaciones y registros heredados según la evidencia descrita en D02. Preservar los bloqueos existentes de cambio de cuenta con trabajo pendiente.

**B04.3** **Esquema.** Preparar una migración versionada en una copia sintética. Para claves primarias compuestas crear tablas nuevas, copiar y comprobar recuentos, índices y unicidad dentro de una transacción. Inventariar también los índices parciales y disparadores de revisión. Mantener las filas antiguas sin atribución separadas. Si una ejecución heredada sigue activa, probar su recuperación antes de habilitar la migración. No crear una entrada nueva para resolver su perfil.

**B04.4** **Lecturas y API.** Propagar el perfil a `orderFills`, las escrituras de órdenes y ejecuciones, `markManaged`, `releaseSale`, el historial, los agregados diarios, sugerencias y `readCoinStats`. Incluirlo en claves de caché y descartar lecturas tardías. Resolver el ámbito autorizado en el servidor. La respuesta de la interfaz solo necesita una etiqueta y una versión opaca de la selección.

**B04.5** **Comprobación.** Usar B07.1 para verificar la copia antes y después. Simular fallo intermedio y reapertura de la base con la misma versión. Documentar cómo volver a la copia verificada. La ejecución de la migración sobre datos del usuario queda fuera de la ficha.

**Criterios de cierre** — A no aporta costos, órdenes gestionadas, resultados ni sugerencias a B. Una respuesta tardía de A no actualiza B. Repetir al quitar y volver a agregar el perfil, reiniciar, consultar una fila histórica sin atribución y recuperar una salida parcial. Verificar que el cliente nunca recibe el valor interno de `manualPnlScope`.

```powershell
node --import tsx --test tests/runtime-credentials.test.ts tests/order-recovery.test.ts tests/manual-daily-pnl.test.ts tests/history.test.ts tests/coin-stats.test.ts tests/backups-and-errors.test.ts
```

### B05 · Intervalos sin captura y conciliación del P/L

**Punto de partida** — En `server/engine.ts` seguir `manualPnlSegment`, conexión, desconexión, `stop()` y errores de registro. `ManualPnlLedger.start` conserva el primer instante. El cruce entre segmentos detecta ciertos costos estimados, pero no demuestra cobertura continua. Revisar también `src/App.tsx` (`DailyPnl`), `src/CoinResults.tsx` y `shared/history-stats.ts`.

**B05.1** **Regresión.** Simular una conexión de 10:00 a 10:15, desconexión hasta las 10:45 y reconexión sin operaciones. Consultar 10:20–10:30 y el día completo. Ambos deben reconocer el hueco aunque falten ventas. Repetir dejando un intervalo abierto antes de reiniciar.

**B05.2** **Registro.** Persistir por perfil el inicio de segmento, última evidencia de actividad, fin conocido y motivo. Hacer idempotentes los avisos repetidos de conexión y desconexión. Ante cierre anormal, marcar el tramo desconocido desde la última evidencia fiable. Si falla una escritura, exponer degradación sin interrumpir la protección de órdenes.

**B05.3** **Contrato.** Añadir información opcional de cobertura a `shared/manual-daily-pnl.ts` y `shared/coin-stats.ts`. Diferenciar completa, parcial, desconocida y sin captura aplicable. Calcular la intersección con el período consultado hasta el instante actual usando `chileDayRange`. No contar horas futuras ni inferir que todos los días duran 24 horas. Usar la misma función en ambos endpoints.

**B05.4** **Conciliación.** Compartir la clasificación de orígenes entre el encabezado y el detalle. Por moneda Manual suma directas, observadas y tramos manuales. En el encabezado, Manual más Tramos equivale a ese grupo. Excluir compras abiertas, reinicios y órdenes gestionadas del FIFO directo. Mostrar ventas pendientes, comisiones incompletas y huecos por separado sin sumar dos veces la misma venta.

**B05.5** **Interfaz.** Indicar los intervalos afectados, la fecha de inicio y el motivo de la estimación. Mantener los importes parciales identificados. Una desconexión actual no debe invalidar automáticamente un mes anterior cuya cobertura completa sí esté acreditada.

**Criterios de cierre** — Usar el escenario existente de `tests/coin-stats.test.ts`. Los dos días suman +6 y −4, el neto es +2, el costo vendido 135 y la caída máxima diaria 4. Robot aporta +1 y Manual +1. Comprobar ventas duplicadas, FIFO previo, perfil distinto, interrupción sin ventas, hora repetida y medianoche inexistente. No añadir importaciones externas.

Aplicar la preparación de navegador de las reglas comunes antes de ejecutar los guiones.

```powershell
node --import tsx --test tests/manual-daily-pnl.test.ts tests/coin-stats.test.ts tests/history.test.ts tests/api-integration.test.ts
node --import tsx scripts/coin-stats-qa.mjs
```

### B06 · Correlación correcta entre la cola, el recibo y los eventos

**Punto de partida** — En `server/activation-queue.ts`, `commit` recibe pares de preset y tipo de evento. Busca con `next.find` el primer trabajo de ese preset, que puede haber terminado. En `server/store.ts`, `event` envía los detalles al diagnóstico y guarda en SQLite solo identificador, tipo y horas.

**B06.1** Crear una activación A, terminarla o cancelarla y encolar otra B para el mismo preset. Capturar los argumentos de `Store.event` y el diagnóstico `ROBOT_EVENT`. Comprobar que el evento de B lleva el ID de B aunque A siga entre las últimas 50.

**B06.2** Reemplazar las tuplas por un tipo con `presetId`, `activationId` y `kind`. Construirlo en `enqueue`, `update` y `expireQueued` con el ID del trabajo de esa transición. Eliminar la búsqueda por preset en `commit`. Mantener la deduplicación de solicitudes repetidas y las reservas de capacidad.

**B06.3** Guardar el identificador de activación como columna opcional específica o asociación por ID de evento. Mantener compatibilidad de filas antiguas y del consumidor de `events()`. Conservar dentro de la misma transacción la cola, los eventos persistidos y la escritura del recibo. No almacenar el cuerpo completo de una solicitud. Diferenciar los mensajes de intento de los hechos confirmados tras COMMIT.

**B06.4** En `server/activation-operations.ts` comprobar que un recibo permite identificar su activación cuando ya se retiró el trabajo breve. Conservar las reglas de vencimiento y reserva de identificadores.

**Criterios de cierre** — Repetir con cancelación, vencimiento, reintento y error. Crear 51 resultados terminados y verificar que el identificador persistido no cambia. Forzar excepción al escribir el recibo. La cola y los eventos SQL deben revertirse juntos y la cola en memoria debe conservar el estado anterior.

```powershell
node --import tsx --test tests/activation-queue.test.ts tests/activation-deadline.test.ts tests/diagnostics.test.ts tests/api-integration.test.ts
```

### B07 · Verificación lógica y restauración de ensayo

**Punto de partida** — Leer `server/backup-worker.mjs`, `server/backup-verifier.ts`, `server/backups.ts`, `server/security.ts`, `src/SystemStatus.tsx` y el apartado de restauración de `README.md`. El trabajador verifica integridad rápida y algunas tablas. `verifyBackupCopy` cuenta operaciones y pendientes sin comprobar todas sus relaciones.

**B07.1** **Validador de solo lectura.** Ampliar `verifyBackupCopy` para informar por separado integridad física, versiones y coherencia lógica. Validar estructura de JSON y correspondencia de IDs internos con claves. Comprobar esperas, posiciones, colas pendientes, recibos aceptados y reservas de primer ciclo. Distinguir datos heredados, recibos vencidos, configuraciones eliminadas legalmente y trabajos terminados que salieron de la retención.

**B07.2** **Pruebas negativas.** Construir copias en directorios temporales con `quick_check` correcto y una anomalía por copia. Incluir una espera huérfana, JSON inválido, un trabajo duplicado y una versión futura. Verificar códigos de problema concretos, recuentos y ausencia de secretos. Una base corrupta o con tablas faltantes debe producir un fallo controlado.

**B07.3** **Ensayo fuera de línea.** Crear un ejecutor independiente que reciba una copia y un destino nuevo. Rechazar origen igual al destino y destino ocupado. Abrir primero en modo de lectura. Copiar con creación exclusiva, validar la copia de ensayo y comparar recuentos. No importar `server/index.ts`, iniciar motores, crear claves ni modificar la fuente. Probar la disponibilidad de la clave con un sustituto. Sin verificación de clave, informar pendiente.

**B07.4** **Estado y documentación.** Separar “copia creada”, “integridad comprobada”, “relaciones verificadas” y “restauración ensayada”. Mostrar fecha y causa del último aplazamiento. Mantener validación pesada fuera del hilo del motor y rotación solo de copias automáticas correctas. Documentar el comando de ensayo y sus códigos de salida.

**Criterios de cierre** — Verificar que la fuente no cambia y que una copia manual existente permanece intacta. Simular falta de espacio, prioridad del motor, clave incompatible, destino ocupado y fallo tras la copia. La prueba debe terminar con cero órdenes, cero solicitudes externas y cero escrituras en la instalación.

```powershell
node --import tsx --test tests/backups.test.ts tests/backups-and-errors.test.ts tests/runtime-credentials.test.ts
```

### B08 · Precisión de precios, stops, cantidades y resultados

**Punto de partida** — En `src/format-number.ts`, `displayNumber` aplica un máximo de cuatro decimales. `fmt` de `src/ui-common.tsx` puede pedir ocho. `src/CoinResults.tsx` y `src/StopProtection.tsx` tienen formatos propios.

**B08.1** Crear `tests/format-number.test.ts`. Especificar muestras de precio 0.00000012, dos stops 0.00000012 y 0.00000013, cantidad 0.00000001, pérdida −0.000012, cero exacto y dato ausente. Usar la presentación es-CL.

**B08.2** Separar funciones de visualización para precio, cantidad, importe USDT y porcentaje. Cuando esté disponible, extraer la precisión del paso de precio o cantidad sin perder dígitos significativos. Para valores muy pequeños, presentar suficientes cifras o un límite explícito con signo y acceso al valor completo. Mantener el guion para ausentes y evitar el cero negativo.

**B08.3** Revisar los consumidores en `src/App.tsx`, `src/PresetTable.tsx`, `src/HistoryView.tsx`, `src/StopProtection.tsx`, `src/LivePnl.tsx` y `src/CoinResults.tsx`. Cambiar cada llamada según su unidad. Nunca convertir el texto localizado de vuelta a parámetro ejecutable. Conservar los valores originales en formularios y archivos exportados.

**B08.4** Probar a 360, 768 y 1440 px los textos largos, acceso por teclado, lector de pantalla y desplazamiento interno de tablas.

**Criterios de cierre** — Los dos stops se distinguen, la cantidad positiva no figura como cero, el resultado negativo mantiene el signo y el dato ausente permanece diferenciado. Comparar los parámetros enviados a adaptadores ficticios antes y después. Deben ser idénticos.

Aplicar la preparación de navegador de las reglas comunes antes de ejecutar los guiones.

```powershell
node --import tsx --test tests/manual-stop.test.ts tests/open-pnl.test.ts tests/coin-stats.test.ts tests/format-number.test.ts
node --import tsx scripts/status-accessibility-qa.mjs
```

## P2 · Rendimiento y operación

### B09 · Historial y estadísticas con 100.000 cierres

**Punto de partida** — Revisar `createHistoryReader` en `server/history.ts`, `historyCandidates`, `historyRevision` y `coinHistory` en `server/store.ts`, `readCoinStats` en `server/coin-stats.ts` y `coinMovements` en `server/manual-daily-pnl.ts`. El historial general conserva una sola selección. Por moneda vuelve a ordenar y resumir los movimientos de todo el período en cada página.

**B09.1** **Medición.** Crear `scripts/benchmark-history.mjs` con datos sintéticos deterministas de 10.000 y 100.000 cierres, varios pares y entornos, empates de hora, compras anteriores al rango y ventas parciales. Separar preparación y medición. Ejecutar 5 calentamientos y 30 lecturas por escenario. Medir primera consulta, página 2, alternancia A–B–A y nuevo cierre. Registrar p50, p95, memoria, filas leídas, pasadas FIFO y demora del bucle con pausas entre iteraciones.

**B09.2** **Historial.** Aplicar filtros e índices antes de deserializar bots cuando la medición muestre un barrido. Verificar con `EXPLAIN QUERY PLAN`. Mantener búsqueda parcial en Historial y coincidencia exacta en Por moneda. Preservar el orden ante empates, cuentas, días, totales y exclusión de intentos reiniciados. No limitar los totales al tamaño de la página.

**B09.3** **Por moneda.** Separar la página del cálculo del resumen. Proponer una caché acotada por entradas y memoria o una proyección paginada. La clave incluye entorno, perfil, símbolo, fechas, origen y versiones de los datos. La página no forma parte de la identidad del agregado. La actividad reciente debe actualizarse aunque no cambie el P/L.

**B09.4** **Invalidación.** Probar nuevos fills manuales, llegada tardía de compra anterior, orden marcada como gestionada, liberación de venta y borrado. `historyRevision` por sí sola no cubre el registro manual. Si siguen dominando los costos FIFO, evaluar puntos de control de lotes e invalidarlos desde la primera ejecución afectada. Medir antes de incluir esta optimización.

**Criterios de cierre** — Comparar resultados exactos contra el cálculo anterior en ambos tamaños. Navegar entre dos páginas consecutivas sin cambios debe producir cero pasadas FIFO adicionales. Documentar mediciones antes y después, incluido un escenario con prioridad del motor. Si la mejora de tiempo no es reproducible, conservar la medición y dejar pendiente esa parte. Ejecutar también `node --import tsx scripts/benchmark-history.mjs` tras crearlo.

```powershell
node --import tsx --test tests/history.test.ts tests/coin-stats.test.ts tests/manual-daily-pnl.test.ts tests/api-integration.test.ts
```

### B10 · Consultas visuales en pestañas ocultas y respuestas tardías

**Punto de partida** — Inventariar intervalos en `src/StopProtection.tsx` (1 y 5 s), `src/ProtectionActivity.tsx` (2 s), `src/UnprotectedSpotHoldings.tsx` (5 s), `src/useActivations.ts` (2 s), `src/App.tsx`, `src/BStocksPage.tsx`, `src/BacktestOptimizer.tsx` y `src/CoinStatsPage.tsx`. Usar `src/usePresetState.ts` como referencia de visibilidad y trabajo pendiente.

**B10.1** **Base.** Instrumentar un recorrido aislado de 60 s con tres pestañas, una visible. Contar GET por ruta y pestaña con sonido desactivado y activado. Simular tardanza superior al período de sondeo y una respuesta 429. Separar lecturas puramente visuales de recibos de activación, avisos y tareas del servidor.

**B10.2** **Primer cambio.** Empezar por posiciones y tenencias. Mantener como máximo una consulta simultánea por clave, suspender el sondeo visual al ocultar la pestaña, refrescar una vez al volver y limpiar manejadores y temporizadores al desmontar. Reutilizar los controles que ya existan. Ampliar a otros lectores solo si la medición detecta consultas redundantes o respuestas tardías que alteran la vista. Para Por moneda, coordinar con el refresco de fecha y sugerencias de B16.

**B10.3** **Errores.** Reintentar solo lecturas con espera progresiva acotada y recuperar la cadencia tras éxito. Mantener el aviso de prioridad de ejecución y el último dato identificado con su hora. No reintentar mutaciones ni ocultar fallos de sesión. Respetar los límites de peticiones del servidor.

**B10.4** **Excepciones.** Mantener resolución de recibos pendientes y avisos solicitados aunque la vista esté oculta. No cancelar un trabajo del optimizador por pausar su indicador. No cambiar la frecuencia de conciliación, protección o ejecución del backend.

**Criterios de cierre** — Tras estabilizarse en segundo plano, cada pestaña oculta sin sonido ni recibos debe generar cero lecturas de las rutas visuales migradas. Al volver, una lectura inmediata por clave. Comprobar que una respuesta antigua no repone un seguimiento eliminado, que Detener funciona durante el error y que el montaje doble de React no duplica temporizadores. Añadir el escenario a `scripts/reliability-qa.mjs`.

Aplicar la preparación de navegador de las reglas comunes antes de ejecutar los guiones.

```powershell
node --import tsx --test tests/api-responses.test.ts tests/stop-concurrency.test.ts
node --import tsx scripts/reliability-qa.mjs
```

### B11 · Reutilizar velas entre horarios sin mezclar datos

**Punto de partida** — En `server/backtest-history-cache.ts` revisar `session`, `current`, `key`, `fromDisk`, `persist`, `prune` y `flights`. Hoy cambia la generación y se purgan los archivos del horario anterior. Hay dos pruebas que exigen expresamente esa política. La propuesta modifica la reutilización de precios históricos.

**B11.1** **Demostración.** Usar un cargador falso con contador y velas cerradas completas. Solicitar A 10:00–11:00, B 11:00–12:00 y A otra vez. Registrar llamadas antes del cambio y repetir con otro símbolo y resolución. Continuar con los cambios de caché si la purga provoca descargas repetidas para las mismas claves.

**B11.2** **Diseño.** Mantener la identidad de cada entrada por versión, ventana, par, resolución e intervalo exacto. Conservar varias ventanas bajo un presupuesto global de 256 MiB y 120.000 muestras, o los límites menores recibidos por constructor. Descartar las menos utilizadas. No multiplicar el presupuesto por horario. Mantener las validaciones de `completeHistory` y la escritura temporal seguida de sustitución.

**B11.3** **Concurrencia y reinicio.** Una descarga antigua solo puede completar su propia clave. Compartir descargas idénticas y abortar el transporte únicamente al irse el último consumidor. Leer entradas válidas tras reiniciar. Tratar el manifiesto antiguo de una sola ventana de forma compatible. No eliminar archivos ajenos.

**B11.4** **Compatibilidad.** En `tests/backtest-history-cache.test.ts` actualizar los dos casos sobre purga por horario y descarga en vuelo para verificar aislamiento, límites y reutilización. Mantener las comprobaciones de archivos ajenos, corrupción y cancelación. Revisar la ayuda de `src/BacktestPage.tsx`, `OPTIMIZADOR.md` y las menciones del README.

**Criterios de cierre** — Con capacidad suficiente, A–B–A produce dos descargas y las tres respuestas correctas. Con capacidad reducida hay expulsión controlada. La misma configuración entrega resultados idénticos con caché fría y caliente. Ningún día incompleto se convierte en sesión válida.

```powershell
node --import tsx --test tests/backtest-history-cache.test.ts tests/backtest-parity.test.ts tests/backtest-limits.test.ts tests/optimization-available-history.test.ts tests/cancellation-backtest.test.ts
```

### B12 · Trazabilidad de las alertas de Telegram

**Punto de partida** — Seguir `tick`, `deliver`, `sameConfig`, `retryAt` y la rama `error.uncertain` en `server/telegram-alerts.ts`. `server/telegram-trades.ts` guarda una marca de finalización por perfil, símbolo y orden. Una finalización puede corresponder a envío confirmado, incertidumbre u omisión.

**B12.1** Probar con el transporte ficticio de `tests/telegram-alerts.test.ts` una respuesta correcta, rechazo temporal, pérdida de respuesta tras el envío, operación fuera de seguimiento y cambio de configuración durante una espera. Registrar el número de intentos esperado según la política actual.

**B12.2** Separar el desenlace para el usuario de la decisión de reintentar. Proponer estados pendiente, confirmado, incierto, omitido y error temporal. Guardar hora, clase de aviso y código de motivo acotado. Para avisos de nivel sin fila de operación, mantener contadores equivalentes. Preservar la deduplicación entre stream y confirmación del motor.

**B12.3** Guardar el desenlace junto con la transición local cuando corresponda. Respetar `sameConfig` antes de escribir tras una espera. Un resultado incierto no debe presentarse como confirmado ni reenviarse por el solo hecho de reiniciar. Las filas heredadas terminadas sin evidencia quedan sin clasificación.

**B12.4** Extender el contrato de lectura de configuración en `shared/telegram-alerts.ts`, `server/app.ts` y `src/TelegramAlertSettings.tsx`. Mostrar último resultado, contadores y alcance temporal. Limitar el almacenamiento y omitir mensajes, saldos, destino, tokens, URLs y errores sin depurar del nuevo informe.

**Criterios de cierre** — Cada caso genera el estado correcto, se respeta la espera tras límite temporal y una entrega incierta permanece distinguible después del reinicio. Comprobar que cambiar el perfil no expone resultados del anterior. Usar exclusivamente sustitutos de transporte, sin ejecutar el botón de envío contra Telegram.

```powershell
node --import tsx --test tests/telegram-alerts.test.ts tests/diagnostics.test.ts tests/api-integration.test.ts
```

### B13 · Historial ampliado de tramos por moneda

**Punto de partida** — En `server/protection-activity.ts`, `record` elimina eventos que exceden `PROTECTION_ACTIVITY_LIMIT`. `server/coin-stats.ts` filtra después de leer esa lista global. `shared/protection-activity.ts` define los eventos de precio, tramo y venta. La posición actual y el listado breve ya funcionan.

**B13.1** **Regresión.** Registrar un evento de SOL, luego 21 de BTC y consultar SOL. Conservar el test de los 20 avisos globales. Definir la prueba de una segunda consulta histórica que siga encontrando el evento de SOL. Determinar qué datos existen realmente al alcanzar un nivel y al confirmar la orden.

**B13.2** **Diseño antes de D03.** Definir el registro histórico con perfil, entorno, símbolo, ID de ejecución, secuencia, instante del evento y de recepción, tipo, índice de tramo, cantidad restante y orden si existe. Diferenciar alcanzar, aplicar, pausar, reanudar y vender. Un máximo de precio solo acredita el nivel observado. Identificar los puntos de emisión en `server/store.ts`, `server/protection-orders.ts` y `server/engine.ts`.

**B13.3** **Después de D03.** Guardar eventos idempotentes ligados a la transición de estado en la misma transacción. Indexar por perfil, par, fecha y secuencia. Aplicar la retención acordada independientemente de los avisos breves. Mantener `GET /api/stop-protection/activity` y el comportamiento de sonido. Mostrar la primera fecha de cobertura fiable y señalar intervalos anteriores desconocidos.

**B13.4** **Consulta e interfaz.** Proponer lectura paginada por fecha e ID con filtros exactos y días chilenos. Integrar en `src/CoinStatsPage.tsx` y `src/CoinResults.tsx` una cronología con puntos de tramo y una alternativa textual navegable por teclado. Mostrar cantidad y hora disponibles. Mantener la sección actual independiente de las fechas. Evitar contar ventas otra vez en el P/L.

**Criterios de cierre** — Un par con pocos eventos conserva su historial dentro de la retención acordada. Validar empates, dos ejecuciones del mismo par, dos perfiles, pausa y reanudación, reemplazo incierto, venta parcial, evento repetido y un día sin cierres. Los avisos globales siguen limitados a 20 y la consulta histórica no dispara sonidos.

Aplicar la preparación de navegador de las reglas comunes antes de ejecutar los guiones.

```powershell
node --import tsx --test tests/coin-stats.test.ts tests/stop-protection.test.ts tests/protection-performance.test.ts tests/stop-concurrency.test.ts
node --import tsx scripts/coin-stats-qa.mjs
```

### B14 · Pruebas de navegador aisladas y reproducibles

**Punto de partida** — Contrastar [inventario](QA_INVENTARIO.md), `scripts/qa-suite.mjs`, `scripts/qa-full.mjs` y `tests/qa-runner.test.ts`. El ejecutor incluye `history-restarts-qa.mjs` y el inventario lo clasifica como “Vigente” sin la marca de aislado. La prueba actual comprueba solo que los aislados del documento aparezcan en el ejecutor.

**B14.1** Comparar en ambos sentidos los nombres del inventario clasificados como aislados y los de `isolatedQaScripts`. Verificar además existencia física y ausencia de duplicados. Auditar primero `scripts/history-restarts-qa.mjs` y corregir su categoría. Añadir un test con una entrada extra de cada lado para demostrar que el detector falla en ambos sentidos.

**B14.2** Extraer de `scripts/qa-server.mjs` y `scripts/coin-stats-qa.mjs` una preparación reutilizable con puerto efímero, `QA_DIST`, navegador `SPOT_QA_BROWSER`, cierre en `finally`, datos ficticios e interceptación local. Rechazar solicitudes externas y rutas API no simuladas. Hacer configurable el navegador de los guiones que aún fuerzan Chrome.

**B14.3** Migrar de uno en uno `scripts/stopped-position-qa.mjs`, `scripts/robot-issues-qa.mjs` y `scripts/stop-protection-qa.mjs`. Inspeccionarlos como texto hasta quitar toda dependencia del servicio real. Conservar las aserciones originales. Añadir al inventario y al ejecutor solo después de demostrar aislamiento.

**B14.4** En caso de error guardar paso, ruta de prueba y captura sintética en carpeta exclusiva de QA. No incluir información de cuenta. Mantener visible el primer fallo útil en el informe final.

**Criterios de cierre** — Ejecutar sin una API instalada en los puertos habituales y simular que esos puertos están ocupados sin detener procesos. Un guion listado de más, un archivo ausente o una llamada externa deben fallar de forma explícita. Finalizar con `npm run qa:full`.

Aplicar la preparación de navegador de las reglas comunes antes de ejecutar los guiones.

```powershell
node --import tsx --test tests/qa-runner.test.ts tests/module-boundaries.test.ts
node --import tsx scripts/history-restarts-qa.mjs
node --import tsx scripts/module-split-qa.mjs
```

## P1 · Seguimiento del módulo entregado

### B16 · Mantener actualizado el período de Por moneda y su navegación

**Punto de partida** — En `src/CoinStatsPage.tsx`, `useState(()=>thisMonth())` inicializa las fechas al montar. El temporizador de 60 s vuelve a pedir la misma clave. La sugerencia de símbolos no depende de `historyVersion`. El servidor puede devolver una página menor que la pedida al desaparecer registros. En `src/CoinResults.tsx` revisar la selección por índice del gráfico.

**B16.1** **Fecha automática.** Añadir en `scripts/coin-stats-qa.mjs` un reloj controlado con hora de Santiago al final de un día y de un mes. Introducir una distinción explícita entre período automático y fechas personalizadas. Al cargar y al pulsar Mes actual activar el modo automático. Modificar Desde o Hasta o navegar a otro mes conserva el rango elegido hasta volver a Mes actual.

**B16.2** **Cambio de día.** Comprobar el día chileno al recuperar visibilidad y durante el refresco normal. Si cambia en modo automático, actualizar ambas fechas y volver a página 1 sin perder par, entorno u origen. En modo personalizado conservar las fechas exactas. Usar aritmética de calendario, incluida la transición de diciembre a enero y febrero bisiesto.

**B16.3** **Sugerencias.** Con la pantalla abierta, añadir un cierre de un par que todavía no figura en la búsqueda. Actualizar las sugerencias del entorno al cambiar la versión del historial con `GET /api/coin-symbols`. Reutilizar el abortado de lecturas y el botón Actualizar. Como regresión del refresco, retener una respuesta de SOL, cambiar a BTC y resolver SOL al final. La respuesta antigua debe quedar descartada.

**B16.4** **Página y gráfico.** Crear 26 cierres, ir a página 2 y retirar dos desde el sustituto. Sincronizar la página solicitada con la devuelta por la API sin bucles. En un nuevo filtro reiniciar la selección del gráfico o anclarla por día válido. Si el resultado está vacío, no conservar puntos, importes ni filas anteriores. Mantener visible el seguimiento vigente de esa moneda.

**Criterios de cierre** — El 31 de diciembre a las 23:59 en Chile se ve 01/12–31/12. Tras pasar a 1 de enero se ve 01/01–01/01 en modo automático. Un rango personalizado de noviembre no cambia. Confirmar ausencia de consultas duplicadas, página 1 de 24 registros después de la reducción, mismos totales en todas las páginas y selector operativo superior intacto. Probar con teclado y a 360, 768 y 1440 px.

Aplicar la preparación de navegador de las reglas comunes antes de ejecutar los guiones.

```powershell
node --import tsx --test tests/coin-stats.test.ts tests/history.test.ts tests/manual-daily-pnl.test.ts
node --import tsx scripts/coin-stats-qa.mjs
```

## Decisiones que permanecen abiertas

| ID | Decisión pendiente | Qué puede hacer Flash mientras tanto |
|---|---|---|
| D02 | Vincular dos credenciales al mismo perfil o atribuir datos heredados | B04 puede avanzar con perfiles separados y datos heredados sin atribución. Si se plantea vincularlos, pedir evidencia de que pertenecen a la misma cuenta. La coincidencia de entorno, símbolo o saldo es insuficiente. |
| D03 | Plazo y límite de almacenamiento del historial ampliado de tramos | B13.1 y B13.2 pueden avanzar con datos sintéticos. Medir el tamaño antes de elegir la retención. La decisión habilita B13.3 y B13.4. |

Si una decisión cambia el comportamiento vigente, documentar la decisión del usuario antes de aplicarla. Las decisiones de despliegue, restauración de una instalación y migración de datos reales se gestionan por separado.

## Registro de entrega por ficha

Copiar bajo la ficha trabajada. Cuando queden pasos sin verificar, conservar la casilla abierta y anotar el paso exacto que falta.

```text
Ficha y pasos terminados
Fecha y estado (pendiente, parcial, bloqueada por decisión, verificada)
Archivos cambiados
Prueba inicial o medición y resultado anterior
Cambio aplicado y resultado posterior
Comandos ejecutados, aprobados, fallidos y omitidos
Riesgos, decisión pendiente y siguiente paso habilitado
```
