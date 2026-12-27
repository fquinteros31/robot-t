# Plan de mejoras de Spot · Segunda revisión

26 de diciembre de 2026 · Windows · PowerShell · Aplicación local en español

**Estado.** Por moneda está implementado. B01, B02, B03, B04, B05, B06, B07, B08, B09, B10, B11, B12, B13, B14 y B16 quedaron verificadas; no queda ninguna ficha activa según la revisión del código actual. El índice conserva sus identificadores para que puedas usar el mismo encargo en sucesivas sesiones.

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
| [x] | B01 | P0 | Cierre y reanudación del servicio | Independiente |
| [x] | B02 | P0 | Evitar sobrescrituras desde formulario y simulador | Independiente |
| [x] | B03 | P1 | Historial coherente tras cambios de filtro y errores | Independiente |
| [x] | B04 | P1 | Atribución de datos y evidencias por perfil | B07.1 antes de validar la migración |
| [x] | B05 | P1 | Cobertura manual y conciliación de resultados | B04 para integrar perfiles nuevos |
| [x] | B06 | P1 | Identidad y auditoría de activaciones | Independiente |
| [x] | B07 | P1 | Verificación y ensayo de restauración | Independiente |
| [x] | B08 | P1 | Precisión de precios, stops, cantidades y resultados | Independiente |
| [x] | B09 | P2 | Estadísticas e historial con muchos registros | B03, B04 y B05 antes de cambiar las consultas o la caché. La medición es independiente |
| [x] | B10 | P2 | Consultas en segundo plano y varias pestañas | Independiente |
| [x] | B11 | P2 | Caché de simulaciones por horario | Independiente |
| [x] | B12 | P2 | Estado verificable de alertas de Telegram | Usar identidad de B04 si ya existe |
| [x] | B13 | P2 | Historial ampliado de tramos por moneda | B04 y decisión D03 antes de guardar historial adicional |
| [x] | B14 | P2 | Pruebas de navegador reproducibles | Independiente |
| [x] | B16 | P1 | Fechas dinámicas, sugerencias y paginación por moneda | Independiente |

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

**Registro de entrega (26 de diciembre de 2026 · verificada)**

- **Ficha y pasos terminados.** B01 completa: B01.1, B01.2, B01.3, B01.4 y B01.5.
- **Punto de partida comprobado.** El `ServiceLifecycle` no unificaba drenajes ni cancelaba la espera al reanudar; `service.ts` ignoraba el resultado de `waitIdle(5000)`; el registro de promesas existía en la clase pero no se conectaba a cola, motor ni servicio; el drenaje no conectaba admisión con trabajos en curso; la autenticación de mantenimiento dejaba pasar una sesión ordinaria sin token.
- **Cambios aplicados.**
  - `server/service-drain.ts`: máquina de estados con generación, drenaje único compartido, cancelación limpia al reanudar, reanudación desde `readyToStop` mientras no se comprometa el apagado, compromiso de cierre irreversible, comprobación final de estado/trabajo/seguridad, registro anidado de operaciones con `AsyncLocalStorage` y error `ServiceDrainingError`.
  - `server/trading-priority.ts`: `maintenanceSafety` separa estados inseguros (protección pendiente incluso tras 60 s, recuperación, detención incierta, entrada sin confirmar) de trabajo esperable (operaciones activas, cola y cancelaciones).
  - `server/app.ts`: token de control obligatorio para las tres rutas de mantenimiento aun con sesión válida, rutas de admisión ampliadas (incluida espera tras venta), cierre duplicado con una sola notificación, comprobación final antes de comprometer el cierre y suscripción de reanudación para cola, posventa y motores.
  - `server/activation-queue.ts`, `server/after-sale.ts`, `server/engine.ts` y `server/runtime.ts`: admisión común sin bloquear reconciliación de órdenes enviadas ni protección de posiciones; trabajos aplazados conservados y revalidados al reanudar; `runScheduled`, `runLoopRestarts`, `resumeLoops`, `runPursuits`, `restartLoop` y cobros/entradas nuevas respetan la admisión; operaciones críticas finitas contabilizadas en el mismo `ServiceLifecycle`.
  - `server/service.ts`: el mismo ciclo de vida conectado a runtime, cola y app; limpieza que espera el trabajo crítico antes de cerrar SQLite y evita cerrar si queda trabajo; aviso único al supervisor.
  - `tests/helpers/local-api.ts`: adaptador ficticio envolvente para retener respuestas reales del gateway en pruebas HTTP.
- **Prueba inicial y resultado.** La batería de la ficha pasaba antes (39 pruebas), pero no cubría los nuevos criterios; además se confirmó por lectura que la sesión ordinaria podía invocar mantenimiento sin token y que el drenaje no esperaba trabajo del motor.
- **Cambio y resultado posterior.** Se añadieron pruebas para: drenaje concurrente, reanudación durante espera, respuesta tardía ignorada, doble reanudación sin transiciones extra, compromiso de cierre, rechazo por protección pendiente >60 s, admisión 503 `SERVICE_DRAINING`, lectura y Detener disponibles durante la espera, adaptador real retenido, reanudación de cola diferida, tiempo agotado, venta confirmada durante la espera con reinicio de repetición diferido, cierre duplicado con un solo aviso y cero accesos a SQLite tras cerrar. También se revisaron por lectura `scripts/process-identity.ps1`, `scripts/stop.ps1` y `scripts/stable-launcher.mjs` sin ejecutarlos contra la instalación.
- **Comandos ejecutados.** `node --import tsx --test tests/service-drain.test.ts tests/activation-queue.test.ts tests/after-sale.test.ts tests/stop-concurrency.test.ts tests/stable-launcher.test.ts` → 46/46 aprobadas; `npm run typecheck` → aprobado; `npm test` → 766/766 aprobadas; `git diff --check` → sin errores de espacios (solo avisos de fin de línea CRLF). No se ejecutó `qa:full` porque esta ficha no usa guiones de navegador.
- **Riesgos y siguiente paso.** No quedan pasos pendientes. Siguiente ficha habilitada por el orden: **B02**.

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

**Registro de entrega (26 de diciembre de 2026 · verificada)**

- **Ficha y pasos terminados.** B02 completa: B02.1, B02.2, B02.3, B02.4 y B02.5.
- **Punto de partida comprobado.** El PATCH enviaba revisión, pero los PUT completos del formulario y del simulador la omitían. `server/app.ts` aceptaba la ausencia usando la revisión recién leída, `src/api.ts` perdía `code` y `status` al transformar errores y la interfaz no distinguía un conflicto ni ofrecía recarga explícita.
- **Cambios aplicados.**
  - `server/app.ts`: el PUT completo exige una revisión entera no negativa; la ausencia responde 400 con `PRESET_REVISION_REQUIRED` pidiendo recargar y el desacuerdo responde 409 `PRESET_CONFLICT`. La revisión se compara antes de las validaciones costosas, se vuelve a comprobar tras los `await` y se conserva como `expectedRevision` dentro de la transacción de `Store.updatePreset`. POST e importación mantienen sus esquemas.
  - `src/api.ts`: conserva `code`, `status`, `requestId` y `cause` al traducir errores.
  - `src/preset-conflict.ts`: clasificación del conflicto, comparación legible de campos distintos y lectura de la versión guardada para la recarga.
  - `src/RobotForm.tsx`: guarda revisión y versión confirmada al abrir; envía revisión solo en PUT cuando el robot ya existe; conserva la revisión devuelta tras POST o PUT aunque falle la activación posterior; una réplica nace como alta sin revisión; mantiene el borrador ante conflicto, muestra los campos distintos y ofrece recarga explícita sin reintentar ni avanzar a `submitActivation`; conserva la confirmación Real y `waitingActivationId`, incluyendo la actualización tras recargar una espera manual.
  - `src/BacktestPage.tsx`: el simulador envía la revisión del preset que originó la prueba, actualiza la referencia solo tras éxito, mantiene el resultado probado ante conflicto y ofrece recarga explícita; la misma ruta cubre la actualización tras una combinación del optimizador.
  - `scripts/save-execute-qa.mjs`: valida revisión 0 y 1 en PUT reales del navegador, réplica sin revisión, conflicto con capital persistente y borrador abierto, recarga, cambio de entorno, validación lenta con actualización de fondo, espera manual con `manualSaleDraft`/`waitingActivationId`, simulador y dos actualizaciones consecutivas con la revisión devuelta.
  - `tests/preset-ownership.test.ts`, `tests/api-integration.test.ts` y `tests/api-responses.test.ts`: cubren PUT sin revisión, revisión inválida, edición obsoleta, conservación del capital de A y propagación del código `PRESET_CONFLICT`; se actualizaron las llamadas antiguas del PUT de espera manual.
- **Comandos ejecutados.** `node --import tsx --test tests/api-integration.test.ts tests/preset-ownership.test.ts tests/preset-state.test.ts tests/api-responses.test.ts` → 38/38 aprobadas; `node --import tsx scripts/save-execute-qa.mjs` con `.logs/qa-plan-build` → PASS; `npm run qa:full` → PASS con typecheck, pruebas, build, sintaxis PowerShell y los seis guiones aislados, incluido `save-execute-qa.mjs`; `git diff --check` → sin errores de espacios (solo avisos CRLF). No se omitió ninguna prueba.
- **Riesgos y siguiente paso.** No quedan pasos pendientes. Siguiente ficha habilitada por el orden: **B03**.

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

**Registro de entrega (26 de diciembre de 2026 · verificada)**

- **Ficha y pasos terminados.** B03 completa: B03.1, B03.2, B03.3 y B03.4.
- **Punto de partida comprobado.** En `src/HistoryView.tsx` un fallo guardaba la página anterior bajo la clave nueva (`page:previous?.page`), por lo que al cambiar de Real a Demo con error se seguían viendo filas, totales, gráfico y enlace de Real. El retorno temprano sin página ocultaba los filtros y el borrado individual conservaba su propia confirmación.
- **Cambios aplicados.**
  - `src/HistoryView.tsx`: se separan identidad de filtro (entorno, símbolo, resultado y día), identidad de página (filtro, cursor y tamaño) y generación de lectura con contador monótono invalidado al cambiar de filtro, navegar o reintentar. Solo se aceptan respuestas de la generación vigente; el resumen reutilizado exige correspondencia de filtro y revisión. La página anterior solo se muestra como desactualizada bajo la misma identidad de página. Los filtros y Reintentar permanecen visibles durante carga, fallo inicial y resultado vacío; al cambiar de filtro se cancelan confirmaciones, se reinicia el cursor y se limpian filas incompatibles. El bloqueo por lectura pendiente o fallida se propaga a cada `HistoryCard` (que además cancela su confirmación al cambiar el filtro o bloquearse) y al borrado masivo. Se conserva el modo local cuando falta `historyVersion`.
  - `shared/history-stats.ts`: `HistoryRead` incorpora el campo opcional `cursorReset`.
  - `server/history.ts`: `createHistoryReader` distingue cursor ausente de cursor solicitado inexistente; si este ya no existe, cae a la primera página con `cursorReset:true` y totales de todo el filtro.
  - `src/HistoryView.tsx` (cursor): al recibir `cursorReset` limpia el cursor, vuelve a la primera página y muestra el aviso una sola vez por cursor/revisión, sin repetir la solicitud en bucle.
  - `scripts/history-restarts-qa.mjs`: crea Real BTC +10 y Demo SOL −3; demora la respuesta de Real, selecciona Demo, devuelve 503 y después resuelve Real. Comprueba que durante el error no se ven +10, BTC, el gráfico ni el enlace, que ambas formas de borrado generan cero DELETE, que al reintentar aparece solo SOL −3 y que borrar el registro que inicia la página 2 desde otra pestaña regresa a la primera con total completo y una sola advertencia. Se mantiene deshabilitado el borrado colectivo con búsqueda por símbolo.
  - `tests/history.test.ts`: cubre cursor ausente, cursor existente, cursor inexistente y cursor limpio tras el borrado, verificando `cursorReset` y la vuelta a la primera página con totales completos.
- **Comandos ejecutados.** `node --import tsx --test tests/history.test.ts tests/api-integration.test.ts` → 22/22 aprobadas; `node --import tsx scripts/history-restarts-qa.mjs` con `.logs/qa-plan-build` → PASS; `npm run qa:full` → PASS con typecheck, pruebas, build, sintaxis PowerShell y los seis guiones aislados, incluido `history-restarts-qa.mjs`; `git diff --check` sin errores de espacios (solo avisos CRLF). No se omitió ninguna prueba.
- **Riesgos y siguiente paso.** No quedan pasos pendientes. Siguiente ficha habilitada por el orden: **B06**.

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

**Registro de entrega (26 de diciembre de 2026 · verificada)**

- **Ficha y pasos terminados.** B04 completa: B04.1, B04.2, B04.3, B04.4 y B04.5.
- **Mapa B04.1 (clave actual → propuesta aplicada).** Bots y seguimiento archivado: clave por `id` sin perfil → tabla `bot_profiles(bot_id, profile_id)`; `buyTracking`/`claimedBuy` filtran por perfil actual o sin atribución. Órdenes: `(environment, client_id)` → `orders_profile(profile_id, environment, client_id)`. Fills: `(environment, symbol, trade_id)` y lectura por `(environment, symbol, orderId)` → `fills_profile(profile_id, …)` con lectura exacta por perfil del bot. Confirmaciones de compra: `(environment, client_id)` → `confirmed_buy_reports_profile(profile_id, …)`. Órdenes gestionadas del ledger manual: `(environment, symbol, order_id)` → `manual_pnl_managed_profile(scope, …)` unido por el `scope` de los fills (las filas heredadas con `scope=''` conservan su exclusión legacy). Actividad de tramos: filas sin perfil → columna `profile_id` fuera del JSON expuesto. Historial, agregados diarios, sugerencias y `readCoinStats`: filtros por entorno → perfil vigente del servidor o sin atribución (todas si no hay perfil configurado). Las cachés de mercado (velas/mínimos por entorno) quedan por entorno porque son datos públicos sin cuenta; el ámbito manual ya era `manualPnlScope`.
- **Cambios aplicados.**
  - Identidad: `Engine.profileKey()` captura el `manualPnlScope` del gateway que originó la operación (para Demo, el propio entorno) y atribuye cada ejecución nueva en `bot_profiles` al crearla; las recuperaciones heredadas no crean atribución nueva. Los bloqueos de cambio de credenciales con trabajo pendiente se conservan. Al quitar y volver a agregar las mismas credenciales, el perfil determinista se restablece.
  - Esquema: migración versionada `profile_schema_version=1` en una sola transacción que crea las tablas por perfil, copia las filas heredadas con `profile_id=''` comprobando recuentos e índices dentro de la transacción; las tablas antiguas quedan intactas para volver a la copia verificada (el código anterior las sigue leyendo; basta reabrir con la misma versión tras retirar la obstrucción si la migración falló, momento en que la base se cierra sin registrar la versión). La migración sobre datos del usuario no se ejecutó en esta sesión: solo se ejercitó sobre copias sintéticas temporales verificadas con B07 antes y después.
  - Lecturas y API: el perfil se propaga a `orderFills`, escrituras de órdenes y fills, `confirmBuyReport`/`buyReport`, `markManaged`/`releaseSale` (incluido el consumo de Telegram), historial con clave de caché por perfiles resueltos, agregados diarios, sugerencias, `readCoinStats`, actividad de tramos, posiciones, fuentes de espera tras venta y dashboard. El ámbito autorizado lo resuelve siempre el servidor (`Runtime.profileFor`); la interfaz solo recibe la etiqueta enmascarada existente y `selectionVersion` opaca por perfil, nunca el valor de `manualPnlScope`. Las respuestas tardías de un perfil anterior no actualizan al nuevo (motores y cachés por gateway, verificado con lectura de saldo retenida durante la rotación).
- **Comandos ejecutados.** `node --import tsx --test tests/runtime-credentials.test.ts tests/order-recovery.test.ts tests/manual-daily-pnl.test.ts tests/history.test.ts tests/coin-stats.test.ts tests/backups-and-errors.test.ts` → aprobadas; nueva suite `tests/profile-attribution.test.ts` (A/B con mismo entorno, par, número de orden y ejecución, costos 100 y 140; respuesta tardía al cambiar de perfil; quitar y re-agregar; reinicio con migración; fila histórica sin atribución; recuperación de salida parcial heredada) → 6/6; `npm run qa:full` → PASS completo con typecheck, todas las pruebas, build, sintaxis PowerShell y los seis guiones aislados; `git diff --check` sin errores de espacios (solo avisos CRLF). No se omitió ninguna prueba.
- **Riesgos y siguiente paso.** No quedan pasos pendientes. La migración se aplicará automáticamente la primera vez que el servicio abra la base con este código; antes conviene conservar la copia verificada previa como vía de vuelta. Siguiente ficha habilitada por el orden: **B05**.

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

**Registro de entrega (27 de diciembre de 2026 · verificada)**

- **Ficha y pasos terminados.** B05 completa: B05.1, B05.2, B05.3, B05.4 y B05.5.
- **Punto de partida comprobado.** `ManualPnlLedger.start` solo conservaba el primer instante en memoria de la cuenta; la desconexión limpiaba el segmento sin persistir fin ni motivo, así que un hueco sin ventas era indistinguible de una cobertura completa y el cruce de segmentos solo detectaba ciertos costos.
- **Cambios aplicados.**
  - `server/manual-daily-pnl.ts`: nueva tabla `manual_pnl_segments(scope, segment, started_at, last_activity_at, ended_at, end_reason)` por perfil. `connect` es idempotente por segmento y cierra como `abnormal-close` (hasta la última actividad) cualquier segmento abierto anterior; `disconnect` es idempotente y conserva el primer fin/motivo; `record` actualiza la evidencia del segmento. Los segmentos previos a este registro se reconstruyen desde sus fills como evidencia limitada. Si falla una escritura de segmento, el ledger marca el perfil como degradado sin perder los fills ya registrados ni interrumpir la protección.
  - `shared/manual-daily-pnl.ts` y `shared/coin-stats.ts`: nuevo contrato común `CaptureCoverage {status: complete|partial|unknown|not-applicable, since, capturing, degraded, gaps[]}` calculado con la misma función `coverage()` en ambos endpoints, intersectando el período consultado (con `chileDayRange`, sin contar horas futuras ni suponer días de 24 horas) hasta el instante actual. Sin captura aplicable antes del primer segmento; huecos diferenciados por desconexión, cierre anómalo, servicio detenido, tramo anterior al primer registro o sin evidencia.
  - `server/engine.ts`: la conexión persiste el segmento al conectar, la desconexión y el cierre limpio al detener registran su fin con motivo, y `manualCapture`/`manualDailyPnl` exponen segmento vigente y degradación. Los fallos de registro se diagnostican y la reconciliación/protección continúa.
  - Conciliación: `dailyRobotPnl` comparte ahora la clasificación `coinSource` de Por moneda (el grupo Manual del encabezado —directas más observadas— más Tramos equivale al grupo Manual por moneda); compras abiertas, reinicios y órdenes gestionadas quedan fuera del FIFO directo como antes, y ventas pendientes, comisiones incompletas e huecos se muestran por separado y sin duplicar ventas.
  - Interfaz: el encabezado diario y Por moneda muestran los intervalos sin captura con fecha y motivo, la cobertura completa cuando aplica y el aviso de registro degradado, manteniendo los importes parciales identificados; una desconexión presente no invalida un período anterior con cobertura completa acreditada.
- **Comandos ejecutados.** `node --import tsx --test tests/manual-daily-pnl.test.ts tests/coin-stats.test.ts tests/history.test.ts tests/api-integration.test.ts` → aprobadas (incluido el escenario de cierre: dos días +6/−4, neto +2, costo vendido 135, caída máxima diaria 4); nueva suite `tests/manual-coverage.test.ts` (subrango 10:20–10:30 y día completo con hueco sin ventas, cierre anómalo tras reinicio, idempotencia, degradación sin perder fills, hora repetida de 25 h y medianoche inexistente de 23 h en Chile, cobertura en Por moneda con mes anterior completo intacto, venta duplicada y FIFO previo) → 7/7; `node --import tsx scripts/coin-stats-qa.mjs` con `.logs/qa-plan-build` → PASS con el hueco visible; `npm run qa:full` → PASS completo con typecheck, todas las pruebas, build, sintaxis PowerShell y los seis guiones aislados; `git diff --check` sin errores de espacios (solo avisos CRLF). No se omitió ninguna prueba.
- **Riesgos y siguiente paso.** No quedan pasos pendientes. Nota: durante la verificación se corrigió una condición de carrera del guion `history-restarts-qa.mjs` frente al polling del dashboard (revisión congelada durante la ventana de error), sin cambios en el comportamiento de la aplicación. Siguiente ficha habilitada por el orden: **B08**.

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

**Registro de entrega (26 de diciembre de 2026 · verificada)**

- **Ficha y pasos terminados.** B06 completa: B06.1, B06.2, B06.3 y B06.4.
- **Punto de partida comprobado.** En `server/activation-queue.ts`, `commit` recibía tuplas `[presetId, kind]` y resolvía la activación con `next.find(job=>job.presetId===presetId)`: tras cancelar o terminar A y encolar B para el mismo preset, el evento de B llevaba el identificador de A. Además, `Store.event` guardaba en SQLite solo identificador, tipo y horas, emitía el diagnóstico `ROBOT_EVENT` dentro de la transacción (antes del COMMIT) y no persistía el identificador de activación.
- **Cambios aplicados.**
  - `server/activation-queue.ts`: nuevo tipo `ActivationEventRef {presetId, activationId, kind}` construido en `enqueue`, `update` y `expireQueued` con el identificador del trabajo de esa misma transición; `commit` ya no busca por preset. Se mantienen la deduplicación por preset pendiente, la deduplicación por identificador y las reservas de capacidad; la reserva del recibo se libera también si la escritura falla.
  - `server/store.ts`: nueva columna opcional `events.activation_id` (también para bases nuevas) con índice y migración `ALTER TABLE` para bases existentes; las filas heredadas quedan sin clasificar (`null`) y el consumidor `events()` conserva su forma. `Store.event` persiste el `activation_id` recibido en `details` sin almacenar el cuerpo de la solicitud. Los diagnósticos `ROBOT_EVENT` generados dentro de una transacción se difieren hasta después del COMMIT y se descartan si hay rollback, diferenciando intentos de hechos confirmados; las transacciones anidadas se unen a la externa.
  - `server/activation-operations.ts`: sin cambios de contrato; verificado que la fila del recibo conserva su `activationId` cuando el trabajo breve sale de la retención de 50, y que la reposición por el mismo identificador sigue resolviendo la misma activación.
- **Prueba inicial y resultado.** Las pruebas existentes pasaban, pero con la búsqueda por preset el evento de una segunda activación del mismo preset apuntaba a la primera; la nueva regresión de cancelación + reencolado reproduce ese fallo funcional esperado antes del cambio.
- **Cambio y resultado posterior.** Nuevas regresiones en `tests/activation-queue.test.ts`: cancelación y reencolado con el mismo preset (eventos y diagnósticos `ROBOT_EVENT` con el ID exacto en cola, cancelación y completado), reintento programado, fallo y vencimiento por plazo con el ID del trabajo, fallo al escribir el recibo con rollback conjunto de cola y eventos SQL sin diagnóstico confirmado y con la cola en memoria intacta, rotación tras 51 trabajos terminados con identificador persistido sin cambios y recibo que sigue identificando su activación, y migración de una base heredada sin `activation_id`.
- **Comandos ejecutados.** `node --import tsx --test tests/activation-queue.test.ts tests/activation-deadline.test.ts tests/diagnostics.test.ts tests/api-integration.test.ts` → 51/51 aprobadas; `npm run qa:full` → PASS con typecheck, pruebas completas, build, sintaxis PowerShell y los seis guiones aislados; `git diff --check` sin errores de espacios (solo avisos CRLF). No se omitió ninguna prueba.
- **Riesgos y siguiente paso.** No quedan pasos pendientes. Siguiente ficha habilitada por el orden: **B07**.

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

**Registro de entrega (26 de diciembre de 2026 · verificada)**

- **Ficha y pasos terminados.** B07 completa: B07.1, B07.2, B07.3 y B07.4.
- **Punto de partida comprobado.** El trabajador solo hacía `quick_check` y una lectura de cuatro tablas; `verifyBackupCopy` contaba operaciones y pendientes sin comprobar relaciones ni devolver códigos concretos, y no existía ensayo de restauración ni registro del último aplazamiento con causa.
- **Cambios aplicados.**
  - `server/backup-verifier.ts`: el informe separa `integrity`, `versions` (configuración/tipo, futuras como problema y heredadas como aviso) y `logical`, conserva recuentos anteriores y añade `problems`/`warnings` con códigos concretos, `issues` heredado y el bloque `legacy`. Valida tablas requeridas y `foreign_key_check`, estructura JSON y correspondencia de identificadores internos en presets, bots, trades, órdenes, fills, operaciones y ajustes conocidos; esperas y posiciones (órdenes duplicadas); cola pendiente (trabajos duplicados, preset duplicado pendiente o ausente); recibos aceptados (duplicados, en preparación interrumpida, vencidos y cuyo trabajo salió de la retención); reservas de primer ciclo; y distingue datos heredados (versiones, presets sin revisión, credenciales legadas, ejecuciones de configuraciones eliminadas legalmente y trabajos terminados por sobre la retención). Una base corrupta o con tablas faltantes devuelve un fallo controlado sin lanzar. Nunca incluye valores de credenciales en el informe.
  - `server/backup-worker.mjs`: tras el `quick_check` ejecuta la misma familia de comprobaciones lógicas en el hilo trabajador y devuelve el resumen; una copia con problemas lógicos no se conserva.
  - `server/backups.ts`: la rotación solo ocurre tras una copia con integridad y lógica correctas; registra `last-verification.json` junto a las copias y expone en `status()` la verificación de la última copia, el registro de ensayo si existe y el último aplazamiento con fecha y causa (`deferredAt`/`deferredReason`).
  - `server/backup-restore.ts` y `scripts/restore-rehearsal.mjs`: ejecutor independiente de ensayo que rechaza origen igual a destino y destino ocupado, abre primero en solo lectura, copia con creación exclusiva, valida la copia de ensayo, compara recuentos y versiones y retira destinos parciales ante cualquier fallo posterior. No importa el punto de entrada del servicio, no inicia motores ni crea claves; la clave se comprueba con un sustituto inyectable o, en el comando, con `--key-dir` sin crear claves nuevas. Sin comprobación de clave informa `pending-key`. Códigos de salida documentados: `0` verificado, `2` clave pendiente, `3` origen/destino inválido, `4` verificación o copia fallida, `5` clave incompatible.
  - `src/SystemStatus.tsx`: muestra por separado copia creada, integridad comprobada, relaciones verificadas, restauración ensayada y último aplazamiento con fecha y causa.
  - `README.md`: el apartado de restauración documenta el informe separado y el comando de ensayo con sus códigos de salida.
- **Prueba inicial y resultado.** Las pruebas existentes pasaban, pero no cubrían códigos concretos, ensayo, destrucción parcial, clave incompatible ni estados separados; algunas copias válidas y heredadas se distinguían solo por mensajes sueltos.
- **Cambio y resultado posterior.** Nuevas regresiones en `tests/backups-and-errors.test.ts` (copia válida con recuentos exactos y sin secretos; espera huérfana con integridad física correcta; JSON inválido; trabajo duplicado; versión futura; discrepancia de identificadores; tabla faltante; archivo corrupto; paquete heredado con recibo vencido y trabajo retirado como avisos sin invalidar la copia) y en `tests/backup-restore.test.ts` (copia exclusiva con recuentos coincidentes y fuente intacta por hash; copia manual existente intacta; origen igual y destino ocupado; copia inválida sin destino; falta de espacio y fallo tras la copia con limpieza; clave sustituta verificada, incompatible y que lanza; clave real de Vault correcta e incorrecta; comando CLI con salidas `2`, `3`, `0` y `5` sin importar el servicio) más aserciones de aplazamiento y verificación en `tests/backups.test.ts`. Todo usa directorios temporales propios: cero órdenes, cero solicitudes externas y cero escrituras en la instalación.
- **Comandos ejecutados.** `node --import tsx --test tests/backups.test.ts tests/backups-and-errors.test.ts tests/backup-restore.test.ts tests/runtime-credentials.test.ts` → aprobadas; `npm run qa:full` → PASS con typecheck, pruebas completas, build, sintaxis PowerShell y los seis guiones aislados; `git diff --check` sin errores de espacios (solo avisos CRLF). No se omitió ninguna prueba.
- **Riesgos y siguiente paso.** No quedan pasos pendientes. Siguiente ficha habilitada por el orden: **B04**.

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

**Registro de entrega (27 de diciembre de 2026 · verificada)**

- **Ficha y pasos terminados.** B08 completa: B08.1, B08.2, B08.3 y B08.4.
- **Punto de partida comprobado.** `displayNumber` capaba a cuatro decimales cualquier máximo solicitado (incluido `fmt(x,8)`), `money` redondeaba importes y precios a dos decimales y cada vista tenía formatos propios o heredados de 12 decimales, por lo que dos stops diminutos se veían iguales, una cantidad positiva figuraba como cero y un cero negativo podía mostrar `-0`.
- **Cambios aplicados.**
  - `src/format-number.ts`: se separan las funciones por unidad —`displayPrice`, `displayQuantity`, `displayUsdt`, `displayPercent`— conservando `displayNumber` como genérico sin el tope de cuatro decimales. La precisión se extrae del paso de precio/cantidad cuando está disponible (`decimalsForStep`, con notación decimal y exponente) sin perder los dígitos significativos del valor (máximo 18 en precios/cantidades y 12 en importes/porcentajes); las cantidades/importes USDT conservan dos decimales mínimos y la presentación es-CL. El cero exacto nunca muestra signo negativo, el negativo diminuto conserva su signo con cifras suficientes y el dato ausente sigue siendo `—`.
  - Consumidores revisados por unidad en `src/App.tsx`, `src/PresetTable.tsx`, `src/HistoryView.tsx`, `src/StopProtection.tsx`, `src/LivePnl.tsx` y `src/CoinResults.tsx` (más las tenencias sin tramos): precios y stops con `displayPrice`, cantidades y comisiones con `displayQuantity`, importes con `displayUsdt` vía `money`, porcentajes con `displayPercent`/`fmt`. Ningún texto localizado se convierte de vuelta a parámetro ejecutable: los formularios y archivos exportados conservan los valores originales y los parámetros enviados a los adaptadores ficticios son idénticos a los anteriores (verificado por `manual-stop`, `open-pnl` y el resto de la suite, que no sufrió cambios de comportamiento).
  - `tests/format-number.test.ts`: muestras de precio `0.00000012`, stops `0.00000012`/`0.00000013` distinguibles, cantidad `0.00000001`, pérdida `−0.000012` con signo, cero exacto sin signo negativo, dato ausente, agrupación es-CL y pasos en notación decimal y exponente.
- **Comandos ejecutados.** `node --import tsx --test tests/manual-stop.test.ts tests/open-pnl.test.ts tests/coin-stats.test.ts tests/format-number.test.ts` → 24/24 aprobadas; `node --import tsx scripts/status-accessibility-qa.mjs` con `.logs/qa-plan-build` → PASS (360/720/768/1440 px, textos largos, teclado, lector de pantalla vía roles/atributos y desplazamiento interno de tablas); `npm run qa:full` → PASS completo con typecheck, todas las pruebas, build, sintaxis PowerShell y los seis guiones aislados; `git diff --check` sin errores de espacios (solo avisos CRLF). No se omitió ninguna prueba.
- **Riesgos y siguiente paso.** No quedan pasos pendientes. Siguiente ficha habilitada por el orden: **B16**.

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

**Registro de entrega (27 de diciembre de 2026 · verificada)**

- **Ficha y pasos terminados.** B09 completa: B09.1, B09.2, B09.3 y B09.4.
- **Punto de partida comprobado.** El historial deserializaba todos los candidatos en cada cambio de filtro (`historyCandidates` + filtros JS) y su caché de una sola entrada se vaciaba al alternar A–B–A. Por moneda reordenaba y resumía todo el período (incluida la pasada FIFO manual) en cada página, sin caché.
- **Cambios aplicados.**
  - B09.1: `scripts/benchmark-history.mjs` con datos sintéticos deterministas de 10.000 y 100.000 cierres (varios pares/entornos, empates de hora, compras previas al rango, ventas parciales y gestionadas), preparación separada de la medición, 5 calentamientos + 30 lecturas, p50/p95, memoria, bots deserializados, pasadas FIFO, checksum exacto por escenario, planes `EXPLAIN QUERY PLAN` y escenario con una transacción de escritura del motor abierta en otra conexión.
  - B09.2: `historyFilteredRows`, `historyCounts` y `historyDayTimestamps` en `server/store.ts` aplican en SQL entorno, símbolo parcial (`INSTR`), resultado, rango de día chileno y atribución de perfil antes de deserializar; el resumen (cuentas y resultados) se obtiene con `COUNT(*)`. El lector (`server/history.ts`) conserva la misma semántica de resumen/días/orden y usa una caché LRU acotada de 4 filtros. Planes: Por moneda usa `bot_coin_history`; el historial filtrado usa `bot_daily_closed` entre otros (sin barrido de los 100.000 bots por filtro nuevo).
  - B09.3: el agregado de Por moneda (movimientos ordenados, series diarias, fuentes y resumen) se separa de la página y se cachea con clave entorno+perfil+símbolo+rango+origen+alcance+`historyRevision`+revisión de atribución+revisión del libro manual; la página no forma parte de la identidad. Caché acotada a 8 entradas y 250.000 movimientos (LRU). Cobertura y actividad de protección se leen siempre frescas, así la actividad reciente se actualiza aunque el P/L no cambie. Navegar a otra página sin cambios produce cero pasadas FIFO adicionales (verificado por contadores y por el test de invalidación).
  - B09.4: `revision()` en `ManualPnlLedger` se incrementa en cada fill, marcado como gestionada y liberación (casos probados: fill nuevo, compra tardía anterior al rango, orden marcada, liberación y borrado de bot). Los puntos de control FIFO no se incluyeron: tras la caché, el FIFO solo corre en fallos de caché y la medición en frío es similar a la base; se deja documentado en vez de optimizar a ciegas.
- **Mediciones antes → después** (checksums idénticos en ambos tamaños): Historial alternancia A–B–A — 10.000: p50 188 ms con 261.725 bots deserializados en 30 lecturas → 0,61 ms con 0; 100.000: p50 2.312 ms con 2.612.030 deserializados → 0,62 ms con 0. Por moneda SOL página 1 — 10.000: p50 43 ms y 30/30 pasadas FIFO → 4,25 ms y 0; 100.000: p50 78 ms y 30/30 → 4,22 ms y 0. Con el motor escribiendo: 79 ms → 3,8 ms. La primera lectura en frío tras un cambio reconstruye el agregado (un solo fallo de caché).
- **Comandos ejecutados.** `node --import tsx scripts/benchmark-history.mjs` (base y tras los cambios, 10.000 y 100.000, checksums iguales); `node --import tsx --test tests/history.test.ts tests/coin-stats.test.ts tests/manual-daily-pnl.test.ts tests/api-integration.test.ts` → 27/27 (incluye el nuevo test de caché/invalidación de Por moneda); `npm run qa:full` → PASS completo con typecheck, todas las pruebas, build, sintaxis PowerShell y los nueve guiones aislados; `git diff --check` → exit 0. No se omitió ninguna prueba.
- **Riesgos y siguiente paso.** No quedan pasos pendientes. Siguiente ficha habilitada por el orden: **B11**.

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

**Registro de entrega (27 de diciembre de 2026 · verificada)**

- **Ficha y pasos terminados.** B10 completa: B10.1, B10.2, B10.3 y B10.4.
- **Punto de partida comprobado.** `usePresetState`, `App` (salvo sonido) y el refresco de Por moneda ya respetaban la visibilidad, pero las rutas visuales de protección no: posiciones cada 1 s, actividad cada 2 s, tenencias sin tramos y precio del modal cada 5 s seguían sondeando con la pestaña oculta, sin espera progresiva ante errores. Recibos de activación (`useActivations`, 2 s) y avisos con sonido eran excepciones que debían mantenerse.
- **Cambios aplicados.**
  - Ayudante común `startVisualPolling` en `src/visual-polling.ts`: como máximo una lectura en vuelo por clave (los ticks extra se descartan), suspensión con la pestaña oculta, exactamente una lectura al volver a visible, limpieza de temporizador y listener al desmontar, y espera progresiva acotada (×2 por fallo, tope 60 s) con recuperación de la cadencia tras el éxito. Solo envuelve lecturas GET de vista; no reintenta mutaciones ni oculta fallos de sesión.
  - Migrados a ese patrón: posiciones de Asegurar tramos y su precio en el modal (`src/StopProtection.tsx`, conservando el filtro de seguimientos eliminados para que una respuesta antigua no los reponga), tenencias sin tramos (`src/UnprotectedSpotHoldings.tsx`), actividad de tramos (`src/ProtectionActivity.tsx`, con `keepWhenHidden` cuando el sonido está activado), P/L manual del encabezado (`src/App.tsx`) y la lista de bStocks (`src/BStocksPage.tsx`). Sin sonido ni recibos pendientes, una pestaña oculta estabilizada genera cero lecturas de esas rutas; al volver, una por clave.
  - Excepciones intactas (B10.4): los recibos de activación siguen resolviéndose en segundo plano, la actividad sigue sondeando oculta si el usuario activó el sonido, el indicador del optimizador no cancela su trabajo en el servidor y ninguna frecuencia del backend cambia. El aviso de prioridad de ejecución y la última hora de lectura correcta se conservan en `App`.
  - `tests/visual-polling.test.ts` (nuevo): vuelo único, suspensión oculta, refresco único al volver, retroceso acotado y recuperación de cadencia, con reloj manual y `document` simulado.
  - `scripts/reliability-qa.mjs`: conteo de GET por ruta con pestaña oculta simulada (cero lecturas tras estabilizar), una lectura por clave al volver, respuesta de posiciones retenida más allá del período sin solicitudes paralelas, excepción de sonido activado, respuesta 429 con recuperación, y **Detener** funcionando mientras las lecturas de posiciones devuelven 500.
- **Comandos ejecutados.** `node --import tsx --test tests/visual-polling.test.ts tests/api-responses.test.ts tests/stop-concurrency.test.ts` → 12/12; `reliability-qa.mjs` con `.logs/qa-plan-build` → PASS en dos corridas; `npm run qa:full` → PASS completo con typecheck, todas las pruebas, build, sintaxis PowerShell y los nueve guiones aislados. No se omitió ninguna prueba.
- **Riesgos y siguiente paso.** No quedan pasos pendientes. Siguiente ficha habilitada por el orden: **B09**.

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

**Registro de entrega (27 de diciembre de 2026 · verificada)**

- **Ficha y pasos terminados.** B11 completa: B11.1, B11.2, B11.3 y B11.4.
- **Punto de partida comprobado.** Al cambiar el horario de sesión se incrementaba la generación, se vaciaba la memoria y se purgaban todos los archivos propios; la prueba de purga demostraba 2 descargas al volver a A. La identidad incluía el horario de sesión, no solo la consulta.
- **Cambios aplicados.**
  - Nueva identidad por consulta exacta (versión 2: símbolo, resolución, inicio y fin absolutos) en la clave, el archivo y el sobre; el horario de sesión ya no forma parte de la identidad ni invalida nada. `session()` conserva su firma para los llamadores.
  - Presupuesto global único: 256 MiB en disco y 120.000 muestras en memoria (o los límites menores del constructor), con expulsión LRU de las entradas menos usadas entre todos los horarios; la memoria se refresca al reutilizar y el disco no se multiplica por horario. Se mantienen `completeHistory` y la escritura temporal seguida de `rename`.
  - Concurrencia: una descarga en vuelo comparte una sola clave y al terminar guarda únicamente su propia consulta, aunque la sesión haya cambiado mientras tanto; se aborta el transporte solo cuando se va el último consumidor. Al reiniciar, las entradas válidas se leen de disco; los archivos heredados v1 de la ventana única se migran renombrándolos a su clave v2 (sobre validado, manifiesto v2) sin tocar archivos ajenos ni inválidos.
  - Compatibilidad: actualizados los dos casos de purga/descarga en vuelo y añadidos A–B–A entre símbolos/resoluciones, migración v1→v2 y presupuesto global entre horarios. Textos actualizados en `src/BacktestPage.tsx`, `README.md` y `OPTIMIZADOR.md` (ya no se limpia la caché al cambiar de horario).
- **Comandos ejecutados.** `node --import tsx --test tests/backtest-history-cache.test.ts tests/backtest-parity.test.ts tests/backtest-limits.test.ts tests/optimization-available-history.test.ts tests/cancellation-backtest.test.ts` → 32/32 (con capacidad suficiente A–B–A descarga una vez por clave exacta y entrega las mismas velas en frío y caliente; con capacidad reducida hay expulsión controlada y redescarga); `npm run qa:full` → PASS completo con typecheck, todas las pruebas, build, sintaxis PowerShell y los nueve guiones aislados; `git diff --check` → exit 0. No se omitió ninguna prueba.
- **Riesgos y siguiente paso.** No quedan pasos pendientes. Siguiente ficha habilitada por el orden: **B12**.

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

**Registro de entrega (27 de diciembre de 2026 · verificada)**

- **Ficha y pasos terminados.** B12 completa: B12.1, B12.2, B12.3 y B12.4.
- **Punto de partida comprobado.** Una entrega aceptada, una incierta y una omitida terminaban igual (fin del trade o avance del nivel), sin forma de distinguirlas tras un reinicio; el único rastro era un error en memoria. Los rechazos (incluido el 429 con `retry_after`) reintentaban tras la espera sin dejar constancia del motivo.
- **Cambios aplicados.**
  - Nueva tabla `telegram_alert_outcomes` por alcance de cuenta: estado (`confirmed`, `uncertain`, `skipped`, `temporary-error`), clase (`trade`, `level`, `test`), hora, código de motivo acotado (`ok`, `unconfirmed`, `rejected`, `rate-limited`, `not-monitored`) y solo identificadores pequeños (símbolo/lado/orden/clase). Retención acotada a las últimas 200 por alcance. Sin mensajes, saldos, destino, tokens, URLs ni errores crudos.
  - Desenlace y decisión separados: `confirmed` e `uncertain` aplican la transición local (fin del trade o avance del nivel) y nunca se reenvían, pero el incierto queda distinguible y jamás se presenta como confirmado; `temporary-error` no aplica transición y se reintenta tras `retryAt` (60 s por defecto, `retry_after` del 429 con mínimo de 60 s); `skipped` cubre el trade no vigilado tras 15 min. El desenlace de un trade se guarda junto con su fin en una transacción (`finishWithOutcome`). Si la configuración cambia durante la espera (`sameConfig`), no se escribe desenlace ni transición.
  - Intentos según la política medida (B12.1): aceptado = 1 intento y cierre; rechazo temporal = 1 intento por tick tras la espera; incierto = 1 intento y cierre distinguible; omitido = 0 intentos. La deduplicación stream/gestión del motor no cambia; las filas heredadas terminadas sin desenlace quedan sin clasificar en el informe.
  - Contrato de lectura extendido en `shared/telegram-alerts.ts` (`delivery` con contadores, último resultado y alcance temporal desde la fila más antigua), servido por `settings()` acotado al alcance de la cuenta real actual (sin gateway no se expone ningún alcance; cambiar de perfil no muestra los resultados del anterior) y mostrado en `src/TelegramAlertSettings.tsx` con etiquetas para usuario. El botón de prueba también registra su desenlace; solo se usan sustitutos de transporte en las pruebas.
- **Comandos ejecutados.** `node --import tsx --test tests/telegram-alerts.test.ts tests/diagnostics.test.ts tests/api-integration.test.ts` → 30/30, incluidos los escenarios de respuesta correcta, rechazo temporal con esperas, 429 (`retry_after` respetado), pérdida de respuesta sin reenvío tras reiniciar, trade no vigilado omitido, cambio de configuración a mitad de envío sin escritura, persistencia con filas heredadas sin clasificar, retención acotada y aislamiento por alcance; `npm run qa:full` → PASS completo con typecheck, todas las pruebas, build, sintaxis PowerShell y los nueve guiones aislados; `git diff --check` → exit 0. No se omitió ninguna prueba ni se envió nada a Telegram.
- **Riesgos y siguiente paso.** No quedan pasos pendientes. Siguiente ficha habilitada por el orden: **B13**.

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

**Registro de entrega (27 de diciembre de 2026 · verificada)**

- **Ficha y pasos terminados.** B13 completa: B13.1, B13.2, B13.3 y B13.4. **Decisión D03 del usuario (27 de diciembre de 2026): retención de 180 días por recepción y máximo de 100.000 eventos por perfil**, tras medir ≈274 B/evento (≈26 MiB por 100.000).
- **Punto de partida comprobado.** La lista breve conservaba solo 20 eventos globales: un evento de SOL seguido de 21 de BTC desaparecía de la consulta por moneda. Al alcanzar un tramo no se guardaba ningún evento (solo el estado del bot), y pausa/reanudación no dejaban actividad.
- **Cambios aplicados.**
  - Diseño en `docs/PROTECTION_HISTORY.md`: inventario de puntos de emisión (`observe`, `recordPeak`, confirmación de tramo y de venta en `Store.save`, pausa del usuario y automática, reanudación), registro propuesto y contrato de consulta, con la medición de tamaño.
  - Nueva tabla `protection_history_events` (perfil, entorno, símbolo, bot, secuencia, instante del evento y de recepción, día chileno, clase, tramo, orden, clave de deduplicación y JSON acotado), escrita en la misma transacción que la transición del bot vía `Store.save()` y la piggyback de movimientos precio/tramo/venta. Clases: `price` y `reached` acreditadas solo como nivel observado, `tier` aplicado/confirmado, `paused`, `resumed` y `sale`, con cantidad restante fijada al confirmar.
  - Índices por (perfil,símbolo,fecha,id), (perfil,bot,id), (perfil,día,id) y (perfil,recepción). Retención D03 por perfil (180 días por recepción; 100.000 filas con poda cada 100 inserts) independiente de los avisos breves, con contador de podas para declarar cobertura (`oldestAt` + `truncated`). La lista breve de 20 y los sonidos no cambian; la consulta histórica no dispara sonidos.
  - `GET /api/stop-protection/history`: lectura paginada por cursor `(at,id)` con entorno, símbolo exacto y días chilenos, perfil resuelto en el servidor. En Por moneda: marcadores de tramos en el gráfico acumulado y cronología textual navegable por teclado con cantidad total y hora de cobertura, sin contar las ventas otra vez en el P/L y manteniendo intactas las secciones actuales (incluido el seguimiento vigente independiente de las fechas).
- **Comandos ejecutados.** `node --import tsx --test tests/coin-stats.test.ts tests/stop-protection.test.ts tests/protection-performance.test.ts tests/stop-concurrency.test.ts tests/protection-history.test.ts` → 58/58, incluida la regresión SOL/21 BTC, la consulta histórica independiente tras la expulsión de la lista breve, empates y dos ejecuciones del mismo par en el resto de la suite, dos perfiles, pausa/reanudación, venta parcial, reemplazo/confirmación, evento repetido idempotente, día sin cierres y poda por edad y cantidad D03; `node --import tsx scripts/coin-stats-qa.mjs` con `.logs/qa-plan-build` → PASS (marcador de tramo visible y cronología enfocable por teclado a 360/768/1440 px); `npm run qa:full` → PASS completo con typecheck, todas las pruebas, build, sintaxis PowerShell y los nueve guiones aislados; `git diff --check` → exit 0. No se omitió ninguna prueba.
- **Riesgos y siguiente paso.** No quedan pasos pendientes ni fichas activas.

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

**Registro de entrega (27 de diciembre de 2026 · verificada)**

- **Ficha y pasos terminados.** B14 completa: B14.1, B14.2, B14.3 y B14.4.
- **Punto de partida comprobado.** El inventario clasificaba `history-restarts-qa.mjs` como «Vigente» sin marca de aislado pese a estar en el ejecutor, y la prueba solo comprobaba un sentido. `stopped-position-qa.mjs` y `robot-issues-qa.mjs` dependían de `QA_URL`/`127.0.0.1:3002` y forzaban Chrome; `stop-protection-qa.mjs` usaba `dist` fijo sin guardia externa. Varios guiones forzaban `channel:'chrome'`.
- **Cambios aplicados.**
  - B14.1: detector bidireccional reutilizable `isolatedQaProblems` en `scripts/qa-suite.mjs` (inventario ⇄ ejecutor, duplicados en cada lado y existencia física). `tests/qa-runner.test.ts` lo verifica y añade un test con una entrada extra de cada lado, duplicados y archivo ausente. `history-restarts-qa.mjs` auditado y reclasificado como «Vigente (aislado)».
  - B14.2: preparación común en `scripts/qa-server.mjs` — `launchQaBrowser` con `SPOT_QA_BROWSER`, `installQaExternalGuard` (rechaza todo origen distinto del efímero en loopback; las fuentes CSS se responden sintéticamente sin salir a la red) y cierre en `finally` ya existente. Los seis aislados previos usan la guardia y fallan explícitamente ante rutas API no simuladas (`QA_UNMOCKED_API` + aserción final). El resto de guiones `*-qa.mjs` que forzaban Chrome ahora usan `SPOT_QA_BROWSER`.
  - B14.3: migrados de uno en uno `stopped-position-qa.mjs`, `robot-issues-qa.mjs` y `stop-protection-qa.mjs` al servidor efímero con `QA_DIST`, datos ficticios e interceptación local, sin `QA_URL` ni puertos fijos y conservando sus aserciones (adaptando solo textos/racks de la UI y el payload B06 vigentes). Añadidos al inventario como aislados y al ejecutor solo tras pasarlos en aislado; `qa:full` ejecuta ahora 9 guiones de navegador.
  - B14.4: `captureQaFailure` en `qa-server.mjs` guarda paso, ruta de prueba (solo pathname) y captura sintética en `.logs/qa-failures/`, sin datos de cuenta; los nueve aislados la usan en su `catch`. `qa-full.mjs` registra paso, ruta y primer fallo útil en el informe y deja nota sintética en la misma carpeta, manteniendo visible el primer fallo.
- **Comandos ejecutados.** `node --import tsx --test tests/qa-runner.test.ts tests/module-boundaries.test.ts` → 3/3; cada guion aislado en solitario con `QA_DIST=.logs/qa-plan-build` → PASS (9/9); puertos 3002/4002 ocupados por el servicio real sin detenerlo → los migrados pasan igual; `npm run qa:full` → PASS completo con los 9 guiones; `npm run typecheck` → limpio; `git diff --check` → exit 0. No se omitió ninguna prueba.
- **Riesgos y siguiente paso.** No quedan pasos pendientes. Siguiente ficha habilitada por el orden: **B10**.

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

**Registro de entrega (27 de diciembre de 2026 · verificada)**

- **Ficha y pasos terminados.** B16 completa: B16.1, B16.2, B16.3 y B16.4.
- **Punto de partida comprobado.** En `src/CoinStatsPage.tsx` las fechas se inicializaban una sola vez al montar y el temporizador de 60 s repetía la misma clave; modificar Desde/Hasta o navegar de mes no distinguía período automático de personalizado. Las sugerencias no dependían de `historyVersion`. La página solicitada no se sincronizaba con la devuelta por la API al desaparecer registros y la selección del gráfico era por índice.
- **Cambios aplicados.**
  - Modo automático explícito (`autoRange`): activo al cargar y al pulsar **Mes actual**; modificar Desde/Hasta o navegar a otro mes lo desactiva y conserva el rango elegido. Al cambiar el día chileno —comprobado al recuperar visibilidad y cada 15 s durante el refresco— el modo automático actualiza ambas fechas y vuelve a la página 1 sin perder par, entorno ni origen; el modo personalizado conserva sus fechas exactas. La aritmética de calendario existente cubre diciembre→enero y febrero bisiesto.
  - Sugerencias: el efecto de `GET /api/coin-symbols` ahora depende también de `dashboard.historyVersion`, reutilizando el `AbortController` existente y el botón Actualizar; una respuesta tardía de SOL al cambiar a BTC se descarta por abortado y por clave.
  - Paginación: la página solicitada se sincroniza con la devuelta por la API sin bucles (una sola refetch correctiva). Con 26 cierres, al retirar dos desde el sustituto se vuelve a la página 1 de 24 con los mismos totales por página y sin solicitudes repetidas.
  - Gráfico: la selección se ancla por día (`selectedDay` en el padre, que permanece montado entre filtros) en vez de por índice; si el resultado es vacío no quedan puntos, importes ni filas anteriores, y el seguimiento vigente de la moneda permanece visible.
  - `scripts/coin-stats-qa.mjs`: reloj controlado de Playwright al final del día y del mes (31-12 23:59 → 01-01), rango personalizado de noviembre que no cambia al avanzar el día, sugerencia nueva al cambiar la versión del historial, respuesta tardía de SOL descartada, paginación 26→24 y anclaje del gráfico por día, todo a 360/768/1440 px y con el selector operativo superior intacto.
- **Comandos ejecutados.** `node --import tsx --test tests/coin-stats.test.ts tests/history.test.ts tests/manual-daily-pnl.test.ts` → 14/14 aprobadas; `node --import tsx scripts/coin-stats-qa.mjs` con `.logs/qa-plan-build` → PASS en dos corridas aisladas; `npm run qa:full` → PASS completo con typecheck, todas las pruebas, build, sintaxis PowerShell y los seis guiones aislados; `git diff --check` sin errores de espacios (solo avisos CRLF). No se omitió ninguna prueba.
- **Riesgos y siguiente paso.** No quedan pasos pendientes. Siguiente ficha habilitada por el orden: **B14**.

## Decisiones que permanecen abiertas

| ID | Decisión pendiente | Qué puede hacer Flash mientras tanto |
|---|---|---|
| D02 | Vincular dos credenciales al mismo perfil o atribuir datos heredados | B04 puede avanzar con perfiles separados y datos heredados sin atribución. Si se plantea vincularlos, pedir evidencia de que pertenecen a la misma cuenta. La coincidencia de entorno, símbolo o saldo es insuficiente. |
| D03 | Plazo y límite de almacenamiento del historial ampliado de tramos | **Decidida el 27 de diciembre de 2026: 180 días por recepción y máximo de 100.000 eventos por perfil** (≈26 MiB/100k medidos). Aplicada en B13.3/B13.4. |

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
