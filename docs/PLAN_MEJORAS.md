# Plan de mejora de Spot · Robots Binance

Revisión del 14 de diciembre de 2026 · Windows · Aplicación local en español

**Hallazgo inicial de las fichas 01 y 02.** En Demo, una entrada pendiente de recuperación podía enviarse después de que Detener devolviera `CANCELLED` o después de que venciera la hora máxima. Una prueba adicional mostró que la entrada podía aparecer como inactiva mientras el motor todavía podía enviarla.

El objetivo es que las operaciones coincidan con lo que la persona vio y confirmó, que un reinicio conserve esa intención y que los resultados sean verificables. Los hallazgos de cada ficha describen el código revisado el 14 de diciembre de 2026.

### Avance de la implementación

| Ficha | Cambio aplicado |
|---|---|
| 01 | La recuperación de una compra pendiente comprueba de nuevo la detención y el plazo antes de guardar el envío. |
| 02 | Una entrada recuperable sigue activa durante un error de lectura y bloquea un nuevo intento. |
| 03 | El cierre comprueba los fills de la compra y de cada venta antes de registrar el resultado. Decisión aprobada (opción 1): mantener el comportamiento actual — convertir comisiones de otros activos con `ticker` actual a USDT y marcarlas como completas cuando hay cotización. |
| 04 | Los cambios y eventos de la cola se guardan en una transacción. Si una transición automática falla, la cola se pausa y el diagnóstico muestra el motivo. |
| 05 | La API se compone por separado y dispone de pruebas HTTP en memoria. El arranque reserva el puerto antes de abrir SQLite y la bóveda. |
| 06 | Play, Guardar y ejecutar y las acciones manuales de espera (`after-sale`, `protectAndArm`, `updateWaiting`) en Real usan una propuesta de un solo uso (`/api/activations/prepare` y `/api/after-sale/prepare`) vinculada a configuración, revisión y parámetros exactos. Las rutas directas antiguas rechazan activaciones reales. |
| 07 | La propuesta real muestra el inicio efectivo y se invalida si la venta cambia. Se verifica la configuración después de las esperas asíncronas y se protege el historial de la compra vinculada. |
| 08 | La tabla y el formulario registran un recibo por solicitud. La cola y las esperas guardan la aceptación junto con el recibo. Se pueden recuperar los resultados por robot después de perder la respuesta. |
| 09 | `store.ts` separa `createPreset` (`INSERT`), `updatePreset` (`UPDATE` con revisión monotónica y 409) y `updatePresetState`. `savePresetConfiguration` valida revisión y preserva campos omitidos frente a `null`. `playPreset` y `resumeLoops` respetan `loopStartingActivationId` para impedir carreras con el primer ciclo. |
| 10 | `vite.config.ts` define `server.fs.deny` preservando los valores por defecto de Vite 7 y bloqueando `data/`, `.logs/`, `*.sqlite*`, `*.dpapi`, `*.bak` y `*.tmp`. `stable-launcher.mjs` valida `Host` exacto con puerto antes de servir o reenviar, bloquea rutas sensibles, aplica cabeceras de seguridad y caché (`no-cache` en HTML, `immutable` en `/assets/` con hash). |
| 11 | `trading-priority.ts` separa `maintenanceSafety` (sin expirar protecciones pendientes a los 60 s, cubriendo recuperación, cancelaciones, envíos inciertos y trabajos en curso). `service-drain.ts` implementa `running → draining → readyToStop` con token local autenticado, bloqueo de nuevas admisiones sin bloquear Detener y espera de promesas activas. `stable-launcher.mjs` respeta el cierre coordinado vía IPC y `process-identity.ps1` verifica identidad exacta de procesos en `stop.ps1` y `start-stable.ps1`. |
| 12 | `shared/preset-import.ts` y `server/preset-service.ts` centralizan previsualización, importación atómica (conflicto de entorno, fuente manual, duplicados, límites 500 filas / 512 KiB, revalidación de revisiones/cola/estado dentro de transacción sin `await`), edición rápida `PATCH /api/presets/:id` por revisión y monto masivo que conserva validaciones aplazadas. `RobotCsvImportDialog.tsx` unifica la vista previa para archivo y texto (`Fila 2+`) y `PresetTable.tsx` muestra el resumen antes de «Aplicar a todos». |
| 13 | `server/binance-rate-limit.ts` añade `BinanceRateLimitCoordinator` y `publicRateLimitedFetch` (pausas 429/418 compartidas y separadas por entorno/host, conectadas en `binance.ts`, `probability.ts`, `bstocks.ts` y `backtest.ts`) y `collectVerifiedOrderFills` (valida `orderId`, IDs seguros, solapamiento, desorden y avance de cursor). `server/binance.ts` añade watchdog de protocolo (`ping`/`pong`, timeout de suscripción, descarte por generación y reconexión única) al User Data Stream. |
| 14 | `runtime.ts` guarda credenciales/entorno/evento en una transacción y crea un `Engine` nuevo por gateway (probado también con promesa de saldo en vuelo de A resolviendo después del cambio a B). `app.ts` invalida `unprotectedSpot` al rotar/borrar credenciales. Auditoría `manualPnlScope` documentada (`sha256(env:apiKey)`). |
| 15 | `store.ts` rechaza versiones futuras antes de escribir. `security.ts` añade `allowCreate: false` y `flag: 'wx'`, usado en `server/index.ts` cuando existen perfiles cifrados. `server/backup-verifier.ts` verifica copias offline en solo lectura. `SystemStatus.tsx` muestra antigüedad y tipo (automática/manual). Guía de restauración añadida a `README.md`. |
| 16 | `/api/health` expone `pid`, `instanceId`, `state` y `readyToStop`. `stable-launcher.mjs` rota `api.log`, `api.err.log` y `stable.log` al superar 10 MiB. `process-identity.ps1` y `start-stable.ps1` añaden lock por proyecto (`Mutex`), validación de recursos referenciados por `index.html`, `release-manifest.json`, respaldo `index.html.prev` y comprobación de `pid` del hijo al iniciar. Corregido `README.md` sobre `-ReplaceDevelopment`. |
| 17 | `runBacktest` y `runOptimization` validan sesiones en vivo con `completeHistory`, excluyen días incompletos (`requestedDays`, `missingDates`) y cuentan con prueba de paridad dedicada (`tests/backtest-parity.test.ts`). |
| 18 | `Engine.dashboardFor` agrega posiciones abiertas usando `openPositionValuation` (prorrateando ventas parciales y excluyendo precios ausentes del P/L sin perder la inversión). `Dashboard` y `App.tsx` exponen `openPositionsCount`, `openPositionsUnpriced` y `openPositionsStale` («Sin cotización» / «Parcial»). |
| 19 | `server/app.ts` añade 404 JSON bajo `/api`, contrato `{ code, requestId, error }` y presupuestos separados para telemetría (60/min) y detenciones (300/min). `src/api.ts` renueva/reintenta mutaciones solo ante `LOCAL_SESSION_EXPIRED` explícito y expone `code`/`requestId`/`status`. `useActivations.ts` muestra aviso si falla el sondeo sin borrar la última lista. |
| 20 | `shared/schedule.ts` agrega `isValidChileTime` e `isValidChileSchedule` (horas `00–23`, min/seg `00–59` y fecha calendario real), aplicados en `chileStartTime` y `configSchema`. `README.md` corrige el corte de probabilidad a las `17:00` de Chile y la nota de `-ReplaceDevelopment` (ficha 16). |
| 21 | Creado `scripts/qa-server.mjs` (estáticos en loopback con puerto efímero, sin proxy a 4002), reescritos `reliability-qa.mjs` y `save-execute-qa.mjs` sin `/api/portfolio` y con `csrf`/revisiones/recibos (ambos en verde en Chrome con `qa:smoke`), generado `docs/QA_INVENTARIO.md` y añadidos `typecheck` y `qa:smoke` en `package.json`. |

Las fichas **P0 (01–11)** y **P1 (12–21)** están implementadas y verificadas (incluida la decisión de comisiones de la ficha **03**). Siguen pendientes las fichas **22–26** (P2). El proyecto ya cuenta con repositorio Git conectado. Los recibos de la ficha 08 cubren la tabla y Guardar y ejecutar. Los clientes antiguos sin identificador de solicitud conservan su respuesta anterior. Las pruebas de integración usan SQLite en memoria y adaptadores ficticios.

## Cómo encargar el trabajo a otro modelo

Copiar este bloque y sustituir el número por el de la siguiente ficha pendiente.

> Implementa únicamente la ficha 01 de docs/PLAN_MEJORAS.md. Lee las reglas comunes, los archivos que nombra y sus pruebas actuales. Comprueba primero que el código sigue en el estado descrito. Añade una regresión que falle por el motivo indicado, aplica el cambio mínimo, ejecuta las pruebas vinculadas y valida tipos. No arranques el servicio instalado, no accedas a data/ ni a credenciales y no uses Binance. No cambies estrategias ni el resto del plan. Al terminar indica archivos, prueba que fallaba, resultado posterior, comandos, riesgos pendientes y siguiente ficha. Si encuentras una decisión marcada como pendiente conserva el comportamiento vigente y deja esa parte abierta.

### Reglas para todas las sesiones

1. Trabajar sobre una copia de desarrollo aislada. En esta carpeta Git respondió que no es un repositorio. Antes de editar, disponer de una copia recuperable del código, sin `data/`, `.logs/`, `.env*`, compilados ni dependencias. No inicializar Git, publicar ni borrar archivos del usuario por cuenta propia. En modo desarrollo, `tsx watch` puede reiniciar la API al editar.
2. Usar `new Store(':memory:')`, `Demo`, reloj inyectado, respuestas HTTP simuladas y carpetas temporales para persistencia. No importar `server/index.ts` en pruebas. Actualmente abre SQLite y el almacén de claves, programa tareas e inicia el servicio. Elegir Demo en la pantalla tampoco aísla la instalación. `Runtime.start()` arranca los motores de todos los perfiles configurados.
3. Una ficha por cambio revisable. Si incluye servidor e interfaz, primero añadir el contrato compartido y las pruebas, después sus consumidores y por último retirar la vía antigua cuando corresponda. Mantener los rechazos seguros para pestañas viejas. Usar los nombres de funciones y eventos para buscar, las líneas se desplazarán.
4. Nunca convertir un fallo de lectura, pérdida de respuesta, reinicio o ausencia en una sola consulta en permiso para repetir una operación. Conservar la intención en SQLite antes del efecto externo, el identificador de cliente y la conciliación por orden. Distinguir una intención aún sin enviar de un envío incierto.
5. Detener bloquea nuevas entradas. Si hay compra parcial o completa, preservar la conciliación, la protección y la comprobación de ventas. Mantener el modo de solo observación sin crear ni modificar ventas. No suprimir supervisión para resolver un bloqueo.
6. Mantener `decimal.js` para importes ejecutables, hora de Chile con `America/Santiago`, campos heredados legibles y los límites vigentes. Conservar el monto de referencia, el respaldo porcentual opcional, ventas parciales confirmadas y la posibilidad de programar más que el saldo. Cambiar cualquiera de esas reglas exige una decisión de producto independiente.
7. No actualizar dependencias, formatear todo el proyecto, reestructurar el motor ni modificar pruebas de otros flujos dentro de una corrección. Si cambia intencionadamente un contrato, documentar qué expectativa reemplaza y probar ambas fronteras. No rebajar aserciones para conseguir pruebas verdes.
8. Si una prueba requiere un proceso externo o un servidor, usar una instancia temporal sin acceso a la base operativa. No ejecutar `start-stable.ps1`, `start.ps1`, `stop.ps1`, migraciones, `npm start` ni `npm run dev` como comprobación rutinaria. No enviar órdenes reales ni de Testnet. No tocar los puertos de la instalación durante las pruebas.

### Punto de partida comprobado

- Node 22.19.0, npm 10.9.3, Vite 7.3.6. `npm test` pasó **674 de 674** en 75 archivos, sin omitidas. El primer intento falló al crear procesos con `EPERM`. Se repitió con permiso de ejecución y terminó correctamente. El nuevo mínimo incluirá las regresiones que se agreguen.
- `npm run build -- --outDir .logs/revision-plan-20261214` pasó TypeScript y Vite sin reemplazar `dist`. Rollup descartó dos anotaciones de comentarios de Zod. El JS principal fue de 345,56 kB y 111,21 kB gzip. No editar `node_modules` para eliminar esos avisos.
- Revisé el arranque, supervisor, API, almacenamiento, operaciones de entrada y salida, esperas, configuración, interfaz, importación, estadísticas, simulación, documentación y pruebas. Las pruebas adicionales descritas abajo se ejecutaron de forma aislada y todavía no forman parte de la suite. No se ejecutaron los 57 guiones de navegador, un despliegue, la recuperación de datos de la instalación ni operaciones contra Binance. Ningún resultado certifica el comportamiento del exchange.
- **Reproducido** significa observado en una prueba aislada. **Código** identifica un recorrido visible en las fuentes con un caso de prueba por escribir. **Mejora** propone un cambio sujeto a medición o decisión. Los objetivos numéricos propuestos en este plan son criterios iniciales de prueba.

### Orden de trabajo

| Prioridad | Fichas | Resultado requerido | Dependencia |
|---|---|---|---|
| P0 | 01–04 | Detención, clasificación, liquidación y cola coherentes | Empezar aquí, en orden |
| P0 | 05–09 | API aislada, confirmación real, esperas y lotes recuperables | 05 habilita pruebas HTTP. 06 precede a 07–09 |
| P0 | 10–11 | Aislamiento de archivos y cierre de servicio sin carrera | 10 independiente. 11 usa 01–05 |
| P1 | 12–16 | Ediciones seguras, red, credenciales, respaldo y operación estable | 12 usa 05–09. Leer 15 antes de toda migración |
| P1 | 17–21 | Simulaciones, interfaz, diagnóstico y QA confiables | 17 independiente. 19–21 usan 05 |
| P2 | 22–26 | Escala, usabilidad, calidad y mantenimiento | Tras las regresiones P0 y P1 |

No desplegar fichas sueltas sobre dinero real. Si una ficha es grande, dividirla por los pasos numerados y completar sus pruebas de integración antes de habilitar el comportamiento nuevo.

---

## P0 · Errores de ejecución y controles imprescindibles

### 01 · Bloquear entradas detenidas o vencidas durante la recuperación

**Reproducido.** En `server/engine.ts`, `reconcileBot` comprueba `cancelExpiredStart` al entrar y después espera `queryEntry`. En la rama `!entry && !bot.entrySubmitted && bot.entryParams`, la última comprobación de detención se hace dentro de `hasCapitalFallback`. Sin respaldo porcentual se llega a `ENTRY_SENT_AFTER_RESTART` con una copia anterior. `Store.save` puede conservar el indicador de detención cuando ya se ha marcado el envío. Eso por sí solo no lo impide.

**Reproducción para convertir en dos pruebas.** Agregar el bloque a `tests/activation-deadline.test.ts`. Usar los imports existentes y añadir `import type { BotConfig } from '../shared/types'` solo si falta. Al ejecutar este bloque aparte en la revisión, las dos pruebas fallaron con `1 !== 0` como se esperaba. La barrera permite controlar el momento exacto sin depender de temporizadores.

```ts
for (const variant of ['stop', 'deadline'] as const) {
  test('recovery rechecks ' + variant + ' after order lookup', async () => {
    const store = new Store(':memory:')
    const gateway = new Demo(store)
    let now = Date.parse('2026-10-14T13:29:58Z')
    const engine = new Engine(store, gateway, () => now)
    const id = randomUUID(), token = id.replaceAll('-', '')
    const createdAt = new Date(now).toISOString()
    const config: BotConfig = {
      symbol: 'SOLUSDT', capitalMode: 'amount', capital: 50, reservePercent: 0,
      entryTrailingPercent: 1, activationMode: 'none', activationValue: 0,
      exitMode: 'trailing', exitPercent: 1, sellPercent: 100, partialConfirmed: false
    }
    store.set('demo-price-SOLUSDT', '100')
    store.save({
      id, config, environment: 'demo', status: 'CREATING',
      entrySubmitted: false, exitSubmitted: false, tradingDisabled: false,
      capitalReserved: '50', entryClientId: 'rb' + token, exitClientId: 'rs' + token,
      entryParams: { newClientOrderId: 'rb' + token, symbol: config.symbol,
        side: 'BUY', type: 'STOP_LOSS', quantity: '0.4', trailingDelta: '100' },
      createdAt, updatedAt: createdAt, startDeadlineAt: new Date(now + 1500).toISOString()
    })
    let release!: () => void, notify!: () => void
    const entered = new Promise<void>(r => { notify = r })
    const wait = new Promise<void>(r => { release = r })
    const lookup = gateway.order.bind(gateway)
    gateway.order = async (...args) => { notify(); await wait; return lookup(...args) }
    const send = gateway.place.bind(gateway)
    let calls = 0
    gateway.place = async params => { calls++; return send(params) }
    const pending = engine.reconcile()
    try {
      await entered
      if (variant === 'stop') assert.equal(engine.requestStop(id).status, 'CANCELLED')
      else now += 2000
      release()
      await pending
      await engine.reconcile()
      assert.equal(calls, 0)
      assert.equal(store.bot(id).status, 'CANCELLED')
      assert.equal(store.bot(id).entrySubmitted, false)
    } finally {
      release()
      await pending.catch(() => {})
      store.close()
    }
  })
}
```

En la revisión, ambas variantes enviaron una orden Demo y acabaron en `ENTRY_PENDING`. Usar un límite de tiempo en la prueba para que un cambio de flujo no deje la barrera esperando indefinidamente.

**Cambio mínimo**

1. En la rama de recuperación sin envío, después del último `await` y antes de marcar `entrySubmitted`, releer `store.findBot(id)`. Si desapareció, se retiró, ya es terminal, cambió el identificador de entrada, ya hay orden o ya se envió, salir sin sobrescribir el estado más reciente. Si hay evidencia de ejecución, continuar por conciliación y protección.
2. Comprobar detención, `tradingDisabled`, cancelación general, plazo general, parada por subida y vigencia de la repetición vinculada. Usar `cancelExpiredStart` con el reloj actual para la hora máxima de inicio. Respetar que una ejecución ya iniciada antes de esa hora tiene otra semántica. No aplicar de nuevo la tolerancia del horario a una estrategia que ya entró en espera válida.
3. Ante bloqueo de una entrada nunca enviada, finalizar con el motivo vigente y limpiar la intención pendiente cuando proceda. No guardar una copia antigua encima de `CANCELLED`. Si procede el envío, preservar los parámetros recién validados, registrar la intención y llamar a `place` sin otras esperas entre la comprobación y el registro. Si falla el registro, cero envíos.
4. Añadir variantes con respaldo porcentual y una lectura lenta del precio. Después revisar por separado `SCHEDULED_ENTRY_SENT`, `DELAYED_ENTRY_SENT`, `DROP_ACTIVATION_ENTRY_SENT`, `PULLBACK_ENTRY_SENT` y `PURSUIT_ENTRY_SENT`. Cada ruta tiene reglas propias. No reemplazarlas todas con un único condicional sin pruebas.

**Aceptación.** Cero llamadas en ambos casos, incluso tras un segundo ciclo. Una recuperación válida todavía envía una vez. Una entrada ya enviada se consulta sin duplicarla. Una compra simultánea a Detener conserva la salida. Ejecutar `activation-deadline`, `stop-concurrency`, `missing-entry-stop`, `schedule` y `order-recovery`.

### 02 · Unificar cuándo un error sigue siendo una ejecución activa

**Reproducido.** Con la misma intención de 01, hacer que la primera consulta `gateway.order` falle. Tras `reconcile()` quedó `ERROR`, con `entryParams` y `entrySubmitted=false`. `isActiveRun` devolvió falso. Al restablecer la lectura y reconciliar antes de vencer el plazo se envió un BUY. El motor aún podía operar mientras los controles lo consideraban libre.

1. En `shared/execution-state.ts` extraer una función pura que identifique una intención de entrada recuperable. Hacer que `isActiveRun` considere activa una ejecución no terminal con parámetros aún susceptibles de envío. Mantener inactivo el error sin orden, intención ni posición. Conservar `isDashboardActiveRun` como regla de presentación.
2. Revisar el filtro de `Engine.reconcile`, `reconciliationFailure`, `resumeLoops`, `server/runtime.ts#hasPendingWork`, `server/preset-state.ts`, `server/history.ts`, `server/immediate-retry.ts` y `shared/robot-issues.ts`. Ninguno debe permitir otro Play, borrar el registro, cambiar credenciales o limpiar la repetición si esa intención puede ejecutarse. Para una intención definitivamente descartada, dejar constancia terminal antes de liberar.
3. En `tests/preset-state.test.ts` conservar el caso de `ERROR` sin parámetros y añadir el opuesto. En `runtime-credentials`, `history` y `repeat-limit` comprobar bloqueo y liberación tras cancelar. La UI debe explicar «Entrada pendiente de verificación» y permitir Detener. Probar también un error posterior a una compra parcial.

### 03 · Confirmar las ejecuciones de compra y de cada venta antes de cerrar

**Reproducido.** `server/engine.ts#monitorExit` comprueba sumas agregadas de ventas y vuelve a leer los fills de compra sin comprobar que estén completos. En el escenario de `tests/after-sale.test.ts#fixture`, la compra manual de 1 SOL a 100 tenía una comisión de 0,001 SOL. Tras simular la venta, devolví `[]` solo para la nueva consulta de compra. El resultado fue `COMPLETED`, `fees={USDT:'0.0999'}`, `feesComplete=true` y una activación en cola. Faltaba la comisión de SOL. Esto demuestra un registro incompleto. No demuestra por sí solo un importe erróneo de P/L en ese ejemplo.

1. Reutilizar `confirmedFills` de `server/protection-positions.ts`. Para compra y cada salida ejecutada usar los fills locales de `store.orderFills` si coinciden en ID de orden, IDs de fill únicos, cantidad e importe Decimal. Si faltan, consultar y validar. Rechazar IDs repetidos entre salidas del mismo símbolo y una salida repetida en el historial. Mantener las verificaciones de símbolo, lado e identidad.
2. En `protect` aplicar la misma comprobación de compra en paralelo con las lecturas actuales. Preservar el camino rápido de compra confirmada por stream. Nunca retrasar la protección por la conversión de comisiones de terceros.
3. Si falta evidencia tanto en caché como en la consulta al cierre, conservar la venta observada, mostrar conciliación pendiente y volver a consultar. No duplicar SELL, marcar `COMPLETED`, acumular P/L, disparar `AfterSaleStarts.tick` o reiniciar el ciclo antes de conciliar. Con caché válida, cerrar una vez incluyendo la comisión aunque falle una lectura redundante.
4. Distinguir en tipos e interfaz la comisión conocida, el equivalente estimado a cotización actual y la valoración faltante. Hoy `monitorExit` usa `ticker` para otros activos en ciertos loops o tramos y puede marcar todo completo. `README.md` describe otro criterio. Mantener la parada conservadora de `checkLoopLoss` ante costes sin valorar. No cambiar el criterio financiero ni recalcular historial sin decisión.
5. Probar compra parcial cancelada, dos ventas, fills de otra orden con iguales sumas, duplicados, caché vacía, comisión en base/USDT/BNB y segundo ciclo de conciliación. Verificar una sola fila de operación, un solo evento de cierre y a lo sumo una activación. Suites `engine`, `after-sale`, `repeat-loss-low`, `order-recovery`, `stop-protection` y `manual-daily-pnl`.

### 04 · Hacer atómicas las transiciones de la cola

**Reproducido.** En `server/activation-queue.ts`, `enqueue` añade a `this.jobs` y registra un evento antes de persistir. Simulé un error solo en `store.set('activation-queue', …)`. La llamada falló, pero `list()` conservó un trabajo y SQLite cero. Otra señal de procesamiento podría consumirlo. También hay cambios de estado en memoria antes de guardar en `cancel`, `expireQueued` y `runJob`.

1. Agregar pruebas de fallo inyectado en `tests/activation-queue.test.ts` para alta, cancelación, paso a `running` y resultado. Forzar después otra alta válida y reconstruir la cola desde la misma base. Una alta rechazada debe tener cero eventos de aceptación, cero callbacks y cero trabajos vivos.
2. Preparar el estado siguiente sin mutar el publicado. Escribir el valor y los eventos SQL mediante una sola `Store.transaction` síncrona. `Store.set` y `Store.event` se pueden usar dentro. No anidar `savePreset`, `save` ni otros métodos que abran otra transacción. Publicar el resultado y programar el trabajo solo tras el commit.
3. Si se reemplazan objetos, `runJob` debe retomar por ID y validar el estado al completar cada espera. Una referencia antigua no puede modificar una lista nueva. Mantener límite de 500 pendientes, últimas 50 finalizadas, captura de configuración y separación de programadas e inmediatas.
4. Fallo antes de guardar `running` implica cero envíos. Fallo al guardar el resultado después de enviar implica detener el consumo afectado, informar y recuperar por el mismo ID con `store.hasBot/findBot`. Nunca borrar la intención, fabricar un ID ni reejecutar directamente. Probar apagado entre ambas escrituras y error del propio registro de eventos. No dejar promesas rechazadas sin manejar.

### 05 · Separar la creación de la API del arranque para probar rutas reales

**Código.** `server/index.ts` abre recursos en el ámbito del módulo, lanza lecturas de bStocks y probabilidad y crea temporizadores antes de completar `listen`. El supervisor pasa `SPOT_API_PORT`, pero la API fija 4002. La prueba de supervisor utiliza un servidor sustituto que sí lee la variable.

1. Crear `server/app.ts` con `createApp(deps)` y mover los manejadores sin alterar su lógica. Recibir almacén, runtime, cola, esperas, trabajos, lecturas, salud, rutas de archivos y orígenes permitidos. Extraer la composición y el ciclo de vida a `server/service.ts`. Dejar en `index.ts` el arranque real, errores fatales y señales. Mover también los efectos de importación de los nuevos módulos.
2. Configuración productiva estricta en loopback 3002/4002. Inyectar puerto 0 y orígenes exactos de prueba solo en la fábrica. No abrir puertos a la red ni usar la cabecera Host para decidir qué origen confiar. Confirmar instancia única antes de tocar claves o migraciones. Iniciar relojes y lectores después de ganar la escucha.
3. Crear `tests/helpers/local-api.ts` y `tests/api-integration.test.ts`. Usar `node:http`, puerto efímero, cookies y CSRF reales del middleware, `Store(':memory:')` y gateway ficticio incluso si el escenario dice «real». Bloquear y registrar todo acceso externo. Cerrar servidor, tareas y almacén en `finally`. El helper no debe importar el arranque.
4. Probar solicitud válida, sesión ausente, CSRF vencido, origen inválido, lectura de settings sin secretos, validación inválida y una activación Demo. Importar `app.ts` solo no crea archivos, temporizadores ni conexiones. Conservar las respuestas antiguas hasta migrarlas en su ficha.

### 06 · Una sola política de confirmación para el dinero real

**Código.** `POST /api/activations` compara `confirmedReal[id]` con `updatedAt`. Las rutas directas de Play y la de creación de bots no exigen esa misma prueba. La interfaz principal pasa por `src/useActivations.ts` y `src/RobotForm.tsx`. Las esperas desde posiciones tienen otros caminos.

| Entrada HTTP en server/app.ts | Tratamiento previsto |
|---|---|
| `POST /api/activations` | Ruta principal para iniciar, reintentar y programar |
| `POST /api/presets/:id/play`, `POST /api/presets/play-many` | Inventariar consumidores. Delegar en el mismo servicio o retirar con 410 y mensaje si se confirma que son obsoletas |
| `POST /api/bots` | Impedir creación real directa sin autorización equivalente. Mantener el contrato de Demo y pruebas compatibles |
| `POST /api/presets/:id/after-sale` | Confirmar el objetivo y la fuente de la futura repetición |
| `POST /api/stop-protection/positions` con `repeatPresetId` | Distinguir la protección manual del permiso para iniciar una repetición |
| `PUT /api/presets/:id` con `waitingActivationId` | Confirmar cambios a la configuración de la espera ya autorizada |

1. Extraer `server/activation-service.ts`. Separar preparación de acciones, comprobación de versión y ejecución. En la primera entrega exigir al menos la misma versión actual para todas las rutas con preset real. Una ruta sin forma de validar debe rechazar antes de producir efectos. El CSRF acredita una sesión local, no qué operación confirmó la persona.
2. Generar una propuesta de inicio con ID opaco breve, vencimiento y asociación a sesión, perfil configurado, versiones de presets y perfiles de protección, modo efectivo, fuente, importe, plazo y conjunto exacto. Para creación directa sin preset vincular la configuración normalizada y el ID de la solicitud. Guardarla en servidor y consumirla una vez. Invalidarla si cambia cualquier dato relevante. No usar un booleano del navegador como autorización. El identificador durable de la ficha 08 resuelve la entrega repetida de la misma confirmación.
3. En `src/confirmExecution.ts`, `RobotForm`, `useActivations`, `RepeatAfterSale` y `StopProtection`, mostrar el resultado de la preparación. Para Guardar y ejecutar, confirmar lo efectivamente guardado antes de activar. Si se cancela esta segunda acción, explicar que el guardado persiste. Incluir todas las filas reales en un resumen revisable, porcentajes separados de montos fijos, respaldo, límite de ciclos, horario chileno o espera y cuenta enmascarada. No recortar la revisión a seis filas.
4. Una compra ya confirmada debe conservar sus salidas, protección, cancelaciones y conciliación sin pedir una confirmación interactiva durante la recuperación. Los ciclos automáticos y ventas previamente armadas usan su autorización persistida, no un token de pantalla que vence. No invalidar órdenes existentes al actualizar la aplicación.
5. Pruebas HTTP por ruta con confirmación ausente, antigua, ajena, repetida y válida. Medir cambios en cola, espera, bot y contador del gateway. Una modificación entre preparación y ejecución da 409 y cero efectos nuevos. Verificar también `/bots/preview` y cada GET de consulta sin iniciaciones.

### 07 · Mostrar y confirmar el inicio efectivo tras una venta manual

**Código y prueba existente.** `AfterSaleStarts.prepareStart` puede quitar la fuente y hora de una posición guardada ya vendida y convertirla en inmediata si no queda otra compra manual activa. `tests/after-sale.test.ts` lo exige y `src/RepeatSaleSourceFields.tsx` lo explica. `README.md` cerca de las líneas 303–305 dice que Play la rechaza. La tabla puede seguir diciendo «Al vender compra manual». El diálogo global no recibe esa transición.

1. Mantener la regla vigente mientras se decide si se desea prohibir ese inicio. La propuesta de 06 debe devolver `effectiveStart` con valores `now`, `scheduled`, `afterSale` y, cuando corresponda, `reason: linkedSaleAlreadyCompleted`. En este último caso mostrar **«La compra vinculada ya se vendió. Si confirmas, el robot iniciará ahora»**. Volver a preparar si la venta cambia entre la vista y Play. No convertir una espera confirmada en una entrada inmediata de forma silenciosa.
2. En `server/after-sale.ts#armConfigured`, guardar versión, fuente y cuenta antes de `await watchExternal`. Comparar de nuevo antes de `arm`. En `protectAndArm`, si cambia el preset durante `await protect()`, conservar la protección lograda y usar `repeatAfterSaleError`. El botón de reintento solo debe intentar la espera y solicitar la versión vigente.
3. En `server/history.ts#protectedHistory` comprobar referencias guardadas `afterSalePositionId`, además de `afterSale.positionId`. Ahora puede eliminarse una posición terminada que una configuración aún referencia. Rechazar el borrado indicando qué robot hay que desvincular primero. Si ya falta la posición histórica, mostrar «Vuelve a seleccionar la compra» y bloquear Play hasta resolverlo.
4. Probar posición abierta, parcial, vendida con y sin otra manual, stop cancelado, venta durante confirmación, edición durante lectura externa y relación huérfana. Tras reinicio, una sola activación por `activationId`. En modo observación contar cero ventas creadas, canceladas o reemplazadas. Actualizar README y guía.

### 08 · Recuperar solicitudes inciertas y resultados parciales por robot

**Código.** `server/index.ts` arma las esperas en serie y después encola el resto. Si falla la segunda espera o falta espacio en la cola, la primera puede estar guardada aunque la solicitud falle. La respuesta actual solo lista trabajos. `useActivations` retira las reservas al fallar, y `RobotForm` puede anunciar que no se activó algo cuya respuesta se perdió.

1. Añadir un contrato versionado en `shared/activations.ts`. Generar un `operationId` por gesto y un ID estable por elemento. Guardar en un registro durable el ID, huella de la intención normalizada, hora, estado por preset y referencias a trabajo, espera o bot. La identificación HTTP de diagnóstico `X-Request-Id` cumple otra función. No almacenar tokens, secretos ni cabeceras.
2. Antes de cualquier efecto validar duplicados, capacidad, versiones, cuenta, estado y hora de todas las filas. Reservar las implicadas para que edición, cambio de clave, borrado, reinicio de loop y otro Play no se interpongan. No mantener una transacción durante I/O. Para operaciones puramente locales confirmar el lote en una transacción. Para pasos externos persistir el avance y releer al volver.
3. Mismo ID y contenido devuelve el recibo existente sin repetir efectos. Mismo ID con otra intención devuelve 409. Si caducó la propuesta de 06 pero ya hay recibo válido, solo devolver su estado a la sesión autorizada. Mantener recibos separados de los 50 trabajos visibles y del historial borrable. Definir retención y una marca mínima que impida reutilizar IDs retirados.
4. Propuesta de respuesta por fila con `presetId`, `state` (`queued`, `waitingSale`, `existing`, `rejected`, `checking`), referencias y código de motivo. Exponer consulta por ID. En `src/useActivations.ts`, `ActivationQueuePanel.tsx`, `RobotForm.tsx` y `App.tsx` conservar el recibo pendiente y consultar ante desconexión. Si se recarga, recuperar pendientes del servicio. No hacer otro POST automático. Ofrecer reintento manual solo de filas inequívocamente rechazadas.
5. Probar dos pestañas, respuesta cortada después del commit, un lote con dos esperas y un inmediato, cola a 499/500, configuración editada mientras otra fila espera, reinicio tras la primera fila, cancelación y limpieza de historial. No revertir una venta ya colocada para simular atomicidad del lote.

### 09 · Impedir sustituciones de configuración y carreras con el primer ciclo

**Código y prueba aislada.** `POST /api/presets` acepta un UUID del navegador y comprueba identidad de negocio. `Store.savePreset` usa `INSERT OR REPLACE`. Con el mismo UUID y otra identidad comprobé en memoria que el almacén sustituyó BTCUSDT por ETHUSDT. No ejecuté esa ruta sobre la instalación. Además `playPreset` guarda `loopEnabled` antes de crear el primer bot. Si se interrumpe ahí, la cola recuperada y `resumeLoops` pueden interpretar el indicador de maneras distintas.

1. Separar creación, modificación y actualizaciones internas en `server/store.ts`. Crear por `INSERT` con rechazo de ID o identidad repetida. Modificar por `UPDATE ... WHERE id=?` comprobando una fila. Evitar que una actualización tardía resucite un robot eliminado. No hacer un reemplazo global de todas las escrituras SQLite.
2. Añadir revisión monotónica de configuración, distinta de la hora de presentación y de cambios operativos como `loopRetryAt`. Para registros antiguos iniciar en cero. Comprobar revisión dentro del commit, después de validar mercado, y devolver 409 si cambió. Preservar la actualización selectiva de `savePresetConfiguration`. Si falta un campo de fuente conservarlo, si llega `null` aplicar la desvinculación validada. Probar dos cambios en el mismo milisegundo.
3. En un cambio independiente registrar a qué activación pertenece el primer ciclo en preparación. `resumeLoops` debe respetar ese dueño y no reiniciar desde un ciclo antiguo mientras la activación se recupera. Resolver una activación ya persistida por su bot y mismo ID. Si no existe bot y el plazo sigue vigente, reanudar la preparación por la cola. Si venció, limpiar solo la reserva de ese ID. Detener prevalece siempre.
4. Cortar el proceso simulado tras guardar el indicador, tras crear el bot y tras enviar. Probar con y sin una sesión anterior completada. Verificar como máximo un primer BUY, un solo contador de compras, y ausencia de activaciones detenidas que vuelven a arrancar. Suites `preset-state`, `presets`, `repeat-limit`, `activation-queue`, `after-sale`.

### 10 · Aislar los archivos locales y validar el acceso en el supervisor

**Código.** El proyecto contiene datos sensibles bajo la raíz donde se ejecuta Vite. `vite.config.ts` no añade exclusiones específicas para `data` ni `.logs`. En estable, `scripts/stable-launcher.mjs` sirve estáticos directamente y sustituye Host antes de pasar a Express. El control de Host de la API solo ve el valor sustituido. No se intentó descargar ningún dato privado.

1. En `vite.config.ts` definir `server.fs.deny` preservando la lista predeterminada de la versión instalada y añadiendo `**/data/**`, `**/.logs/**`, `**/*.sqlite*`, `**/*.dpapi`, `**/*.bak` y archivos temporales de respaldo. Mantener host de loopback, `strictPort` y `public/` solo para activos públicos. No usar enlaces simbólicos a datos. [Vite explica que definir deny reemplaza la lista y no cubre public](https://vite.dev/config/server-options#server-fs-deny).
2. Antes de servir archivos o reenviar, validar Host con lista exacta y puerto de la instancia. Conservar validación de Origin, sesión y CSRF del backend. Aplicar cabeceras de protección también a HTML servido por el supervisor. Probar compatibilidad de CSS, imágenes, descargas y módulos. HTML revalidable y caché larga solo en activos con hash.
3. En pruebas usar solo un proyecto temporal con archivos señuelo inocuos, nunca rutas privadas de la instalación. Verificar que los señuelos no aparecen en respuestas ni compilados, Host no admitido no llega al hijo y las solicitudes válidas siguen funcionando. Mantener el único intento de reenvío del proxy.
4. Documentar el límite de confianza local. La cookie y el token compartidos por proceso no identifican usuarios de Windows. No abrir la aplicación en LAN. Separar en el futuro el directorio de datos del código mediante migración explícita y verificada, nunca creando una base vacía al cambiar de ruta.

### 11 · Cerrar y reiniciar sin perder el control del motor

**Código.** `scripts/start-stable.ps1` hace comprobaciones útiles, pero entre la última y `Stop-Process` puede entrar otra activación. `stop.ps1` también termina procesos. `Engine.stop` y `ActivationQueue.stop` limpian temporizadores sin esperar todos los trabajos vivos. `shutdown` espera respaldos y optimizaciones, pero no toda la actividad del motor. El supervisor reintenta cuando el hijo sale.

1. Separar en `server/trading-priority.ts` la pausa de lecturas secundarias de la autorización de mantenimiento. Incluir trabajos en curso, cambios de protección pendientes o en recuperación, cancelaciones y envíos inciertos. No considerar segura una sustitución solo por superar 60 segundos. Mostrar el motivo que bloquea.
2. Diseñar un estado de servicio `running → draining → readyToStop`. Solicitarlo por un canal local autenticado con propietario e ID de instancia, nunca por GET. El supervisor debe conocer la intención y suprimir relanzamientos durante el cierre coordinado. Mantener comprobación de SQLite de solo lectura y comprobación en vivo. Un proceso antiguo sin protocolo no autoriza una parada forzada.
3. Al entrar en mantenimiento, cerrar nuevas admisiones y evitar nuevos ciclos. No bloquear Detener, conciliación ni protección. Si hay inicio próximo o trabajo crítico que no se puede terminar, cancelar el mantenimiento y volver a servicio, sin perder horarios ni colas. Registrar promesas de ejecución y esperar su resolución. No cerrar SQLite mientras haya callbacks que puedan escribir.
4. Al confirmar reposo, detener lectores, trabajos y streams, cerrar HTTP, SQLite y diagnóstico en orden. En Windows usar un canal de control explícito para esta salida. No suponer que finalizar a la fuerza ejecuta los manejadores de señales. Ante timeout informar y no matar por defecto. El supervisor solo debe relanzar una caída inesperada.
5. En los dos PS1 verificar en el último momento PID, hora de creación, ruta canónica, rol exacto y relación padre/hijo. El filtro amplio de `$projectNodes` puede incluir Vite de QA en 3012. Limitar el alcance a los procesos registrados y comprobados de la instancia. Si hay duda, no detener nada. Compartir la función entre scripts.
6. Pruebas con procesos ficticios y puertos efímeros en `tests/stable-launcher.test.ts` y un nuevo `tests/service-drain.test.ts`. Simular operación entre controles, respuesta tardía, PID reutilizado, otra instancia de QA, cierre voluntario, caída imprevista y timeout. El servicio debe quedar activo si se rechaza el mantenimiento. Conservar el test que exige una sola mutación tras caída del hijo.

---

## P1 · Datos, operación y experiencia de uso

### 12 · Proteger la importación CSV, la edición rápida y los cambios masivos

**Código.** `shared/robot-kind.ts#presetIdentity` usa símbolo, hora y tipo, sin entorno. La importación busca por esa identidad y mezcla el registro previo con la fila. Una coincidencia puede cambiar de cuenta. Tras `await validatePresets` se omiten algunas comprobaciones de versión, cola y existencia. El CSV tampoco representa por completo la fuente de venta manual. El cambio masivo de capital descarta la lista de validaciones aplazadas.

1. Centralizar en `server/preset-service.ts` las validaciones de POST, PUT, importación y capital. Conservar por ahora la identidad global. Mostrar conflicto cuando el entorno difiera, sin cambiarlo automáticamente. Para importar sobre un registro con fuente manual exigir revisión individual. Nunca inferir «Ahora» a partir de la ausencia de columnas. Rechazar combinaciones incompatibles con `afterSaleStarts.validateSelection`.
2. En `src/PresetTable.tsx` y `RobotCsvImportDialog.tsx` añadir previsualización común de archivo y texto. Mostrar altas, modificaciones, conflictos, entorno, diferencias de capital/modo/horario, advertencias y número original de fila. Mantener BOM, coma decimal, acentos, columnas heredadas y orden de filas. Informar los límites de 500 filas y 512 KiB sobre el JSON enviado. Evitar dividir automáticamente una importación en lotes parciales.
3. Al aplicar, comparar IDs y revisiones capturados, grupo, cuenta, reservas, activación, loop y espera. Si una fila desapareció, apareció otra con igual identidad o cambió mientras se validaba, devolver conflicto para todo el lote. Recargar registros una vez en mapas. Guardar únicamente campos editables en una transacción sin `await`. Impedir que una copia anterior restaure estado operativo.
4. La edición rápida de número o capital debe enviar solo el cambio y la revisión. «Aplicar a todos» debe mostrar alcance y conversión de porcentajes a montos fijos, cuántos son reales y qué ciclos futuros cambiarían. Mantener el bloqueo actual cuando hay filtros o selección. Usar conteo real del servidor y detallar validaciones aplazadas. Distinguir configuración guardada de la copia de ejecución ya en cola.
5. Probar importación demo sobre real, dos ediciones simultáneas, eliminar durante validación, esperar venta, cola en curso, identidad duplicada, archivo grande y confirmación cancelada. Verificar que la fila 2 del archivo no aparezca como fila 1 por el encabezado. Ejecutar `robot-csv`, `preset-state`, `preset-groups`, `market-limits` y `robot-guide`.

### 13 · Coordinar las lecturas de Binance y detectar conexiones estancadas

**Código.** `Binance.requestAttempt` controla 429/418 en cada instancia. `server/probability.ts`, `bstocks.ts` y `backtest.ts` también descargan datos por su cuenta. `Binance.fills` avanza con el último ID sin comprobar progreso. El stream de cuenta tiene rotación y reconexión, pero no el mismo control de inactividad que `protection-prices.ts`.

1. Introducir un coordinador inyectable de presupuestos de lectura y de pausas compartidas por servicio y ámbito de límite. Integrar primero las lecturas públicas. Separar Real, Testnet y otros servicios. No enviar cabeceras firmadas al proveedor de datos públicos. Tras 429/418 registrar el mayor vencimiento aplicable, respetar `Retry-After` y no lanzar nuevas solicitudes afectadas durante la pausa. Dar prioridad a la conciliación al reanudar y evitar una ráfaga de consultas simultáneas. [Límites oficiales de Binance Spot](https://developers.binance.com/en/docs/products/spot/rest-api#limits).
2. Conservar `withReadBudget` y propagar cancelación a lecturas que la soporten. Una espera local abandonada no debe consumir todo el presupuesto futuro. Distinguir cancelación del consumidor frente a una descarga compartida. Una escritura de resultado incierto se resuelve por stream y consulta. Preservar el caso acotado de rechazo explícito de reloj, sin extenderlo a 5xx, timeout o reemplazo parcial. [Binance documenta ejecución incierta y resultados parciales](https://developers.binance.com/en/docs/products/spot/rest-api#http-return-codes).
3. Validar que cada página de fills pertenece a la orden, que los IDs son representables y que el cursor avanza. Si se repite una página completa o llega un ID inseguro, detener lectura, informar conciliación incompleta y no autorizar otro envío. Probar 999, 1000 y 1001 filas, solapamiento, datos desordenados y página estancada.
4. En el stream privado observar actividad de protocolo, confirmación de suscripción y cierre. No deducir desconexión por una cuenta sin operaciones. Usar reloj y socket sustituibles. Descartar callbacks de generaciones anteriores, una sola reconexión con espera gradual, conciliación al volver y captura manual por segmentos. Suites `binance`, `binance-clock`, `binance-read-recovery`, `timeout-recovery`, `stop-protection` y `trading-priority`.

### 14 · Separar el saldo y los datos por perfil de cuenta

**Reproducido en el motor.** `Runtime.save` reutiliza el motor con `old.stop(); old.gateway=gateway; old.start()`. `balanceReader` conserva la clave `usdt` por 15 segundos. Después de leer 1000 en Demo, detener y cambiar el gateway por uno con saldo 42, la siguiente lectura seguía mostrando 1000. Fue un ensayo de caché, sin cambio de credenciales reales.

1. Reproducir con la fábrica falsa de `tests/runtime-credentials.test.ts`. Completar una lectura de A, guardar perfil B y comprobar el primer dashboard. Repetir dejando una promesa de A sin resolver hasta después del cambio. El panel de B debe devolver saldo pendiente y luego 42, nunca 1000.
2. Tras comprobar dos veces que no hay trabajo pendiente, crear un motor nuevo para el nuevo gateway o reiniciar explícitamente todos los lectores dependientes de cuenta con una generación. Capturar el gateway al iniciar lecturas y descartar respuestas tardías. Invalidar datos privados en `unprotected-spot`, selectores de compras y UI. No basta con `BackgroundRead.expire` porque conserva el valor anterior.
3. En `server/runtime.ts` escribir perfil, entorno y evento en un solo commit. Si falla la preparación, conservar perfil y lector previos. Probar guardado, eliminación, sustitución durante una activación y respuesta del stream anterior. Nunca entregar credenciales al navegador.
4. Auditar por separado el alcance de `manualPnlScope` (derivado de clave), `manual_pnl_managed_orders` (por entorno, símbolo, orden), fuentes manuales, fills y resultados. En una rotación no asumir que dos claves representan a la misma cuenta ni que son cuentas distintas. Mostrar procedencia desconocida del historial heredado y evitar mezclar estadísticas sin vínculo comprobado. Cualquier cambio de claves primarias requiere 15 y una decisión sobre identidad de cuenta.

### 15 · Poder restaurar y migrar sin activar robots antiguos

**Código.** `Backups` ya usa un worker, copia consistente, `quick_check`, control de espacio y tres copias automáticas. `Vault` crea una clave si falta el archivo. El respaldo SQLite no contiene el archivo de clave. El constructor de `Store` ejecuta migraciones al abrir y compara versiones por desigualdad.

1. Antes de cualquier cambio de esquema, crear pruebas con bases temporales vacías, de versión anterior, vigente, futura y con migración interrumpida. Rechazar versión futura antes de cualquier escritura. Migraciones numeradas, idempotentes y transaccionales con recuentos y restricciones comprobados. Reabrir dos veces y comparar contenido. No quitar las migraciones históricas.
2. En `server/security.ts` y el arranque, si existen perfiles cifrados y la clave falta o no abre, detener el arranque antes de crear otra y mostrar un error sin secretos. En instalación nueva usar creación exclusiva y comprobar longitud. Preservar DPAPI CurrentUser en Windows. No incluir material de descifrado en archivos exportables, capturas ni diagnósticos.
3. Añadir un verificador fuera de línea que solo admita una copia y un destino nuevo. Abrir primero en modo lectura, comprobar integridad, esquema, JSON, recuentos de bots, relaciones de espera, pendientes e identificadores de ejecución. No importar el servicio. El informe omite datos privados. Probar corrupción, falta de espacio y clave incompatible con sustitutos de prueba.
4. Documentar en README el procedimiento de restauración supervisada. Detener coordinadamente, preservar el conjunto actual de base, WAL, SHM y claves, trabajar en otra carpeta y nunca mezclar WAL de generaciones distintas. Arrancar la copia en modo de revisión sin tareas automáticas. Contrastar órdenes que pudieron cambiar desde el respaldo antes de habilitar nuevas entradas. Una vuelta atrás del código no revierte órdenes externas.
5. Mostrar en `SystemStatus` antigüedad del último respaldo verificado, fecha automática y manual por separado, error y aplazamiento. Si un respaldo manual se aplazó, distinguirlo de uno completado. No eliminar copias manuales sin decisión. Ampliar `tests/backups.test.ts`. La prueba de restauración no debe instanciar `Runtime`.

### 16 · Publicar versiones estables identificables y recuperables

**Código.** `start-stable.ps1` prepara un candidato, copia activos y cambia `dist/index.html` antes de comprobar la nueva API. El supervisor levanta TypeScript desde el árbol de trabajo. El chequeo final solo comprueba sesión, salud y modo. El final del README contradice al script sobre `-ReplaceDevelopment`.

1. Mantener los controles previos y la compilación separada. Serializar dos inicios simultáneos mediante exclusión por proyecto. Preparar una versión identificada con manifiesto de UI, servidor y dependencias compatibles. Verificar que el HTML apunta a recursos presentes. La versión previa debe seguir completa hasta superar la comprobación final.
2. Coordinar el intercambio con 11. Identificar en `/api/health` la compilación, instancia, PID y preparación. El script debe reconocer a su hijo, no cualquier servicio en el puerto. Diferenciar servicio vivo, base lista, conciliación pendiente y autorización para aceptar entradas. Impedir un segundo motor sobre la misma base.
3. Ante fallo conservar la versión anterior sin mezclar activos nuevos con servidor viejo. Solo recuperar automáticamente código compatible con la base y sin duplicar motores. Con migración irreversible o estado dudoso pasar a revisión. `-SkipBuild` exige artefactos compatibles. Mantener por ahora `-ReplaceDevelopment` para sustituir desarrollo en 3002 y corregir el README.
4. Probar build fallido, archivo ausente, arranque simultáneo, hijo que cae, ocupante ajeno, PID antiguo, falla al escribir `processes.json` y recursos abiertos por una pestaña anterior. Probar que 3000, 3001 y un Vite de QA quedan intactos. Rotar `api.log`, `api.err.log` y `stable.log` con límites y avisos de espacio. `server/diagnostics.ts` ya rota sus JSONL.

### 17 · Excluir históricos incompletos y alinear simulador y optimizador

**Reproducido.** Solicité en memoria 1 y 2 de octubre de 2026, de 10:30:00 a 10:30:03 de Chile. El proveedor simulado devolvió una sola vela el primer día y ninguna el segundo. `runBacktest` informó dos días `no-entry` con 0 %. `runOptimization` sí excluye días incompletos. `completeHistory` impide guardar ciertas descargas parciales, pero recibirlas en vivo todavía permite simularlas.

1. Reutilizar la validación de `server/backtest-history-cache.ts#completeHistory` en `server/backtest.ts` y `server/backtest-optimization.ts`. Comprobar secuencia, resolución, OHLC, cierre de cada vela y calentamiento de mínimos. Asegurar que el límite de almacenamiento no se confunda con una regla temporal. No rellenar huecos. Conservar los ensayos sintéticos dispersos de `simulateBacktestDay` que prueban la estrategia directamente.
2. Separar `requestedDays`, días válidos y `missingDates` con motivo en el resultado compartido. Excluir faltantes del denominador, gráficos y ranking. Si ninguno es válido, mensaje explícito sin resultados inventados. Una sesión íntegra sin operación sí cuenta como cero. Actualizar `BacktestPage`, `BacktestOptimizer`, `OptimizationHistoryNotice` y exportaciones.
3. Documentar el corte cronológico real de entrenamiento y validación cuando hay huecos intermedios o finales. Mostrar porcentaje pedido y recuentos efectivos. No presentar validación vacía como aprobada. Si se desea dividir por días completos en vez de calendario, tratarlo como decisión independiente y conservar el corte global a través de los bloques.
4. Añadir una prueba de paridad con mismas fechas, coste cero, configuración y datos. Contrastar entradas, ventas, límites, reloj, mínimos y P/L bruto. Separar en UI coste estimado por lado, P/L bruto y neto, posición abierta al final y aproximación intrasegundo. No etiquetar el ranking como predicción.
5. Probar el ejemplo reproducido, otra sesión íntegra de tres velas, salto interno, cierre incorrecto, datos duplicados y cambio de horario. Ejecutar `backtest`, `backtest-history-cache`, `backtest-optimization`, `optimization-available-history`, `optimization-export` y `optimization-multi-symbol`.

### 18 · Hacer que el total de P/L abierto coincida con las posiciones

**Reproducido.** `Engine.dashboardFor` usa coste y cantidad originales y sustituye precio faltante por promedio o cero. `shared/open-pnl.ts#openPositionValuation` resta las ventas parciales y prorratea el coste. Con una unidad, coste 100, precio 110 y venta parcial de 0,4, el panel devolvió invertido 100 y P/L 10. La posición devolvió 60 y 6.

1. En `server/engine.ts` agregar con Decimal las valoraciones de `openPositionValuation` del entorno correcto. El ejemplo debe retornar invertido 60, valor 66, P/L 6 y 10 %. Para varias posiciones calcular porcentaje sobre la suma de los costes valorados, no el promedio de porcentajes. Revisar también el denominador de utilización.
2. Inversión sin cotización sigue siendo inversión. Devolver conteo de posiciones sin precio y con precio anterior. Con ninguna cotización válida y posiciones abiertas, indicar «Sin cotización». Con cobertura parcial mostrar subtotal, denominador comparable y aviso. Sin posición abierta sí corresponde cero. Evitar `?? 0` para representar lo desconocido.
3. Revisar `shared/types.ts#Dashboard`, `src/App.tsx`, `LivePnl`, `AccountOverview` y `StopProtection`. Alinear el entorno de los contadores con el del saldo o etiquetarlos como globales. Mantener visible la supervisión de otras cuentas con su distintivo. No cambiar la gestión de órdenes ni el P/L realizado en esta ficha.
4. En `tests/open-pnl.test.ts` y `usdt-display` comparar tarjeta y panel, con dos ventas anteriores, cantidad agotada, precio ausente y entornos mezclados. El total no debe incluir la parte ya vendida.

### 19 · Contratos de error, límites y actualización de pantallas

**Código.** `src/api.ts` renueva ante cualquier 401 y solo algunos 403. `server/index.ts` aplica un contador para todas las escrituras, incluidos diagnósticos. La ruta comodín de la SPA puede devolver HTML a un GET de API desconocido. En el optimizador se busca un texto de error para decidir si retirar el ID.

1. Introducir errores públicos con `code`, `error`, `requestId`, campos inválidos si aplica y `retryAfterMs` opcional. Mantener `error` para compatibilidad. Agregar 404 JSON bajo `/api` antes de servir la SPA. Diferenciar 400, 401/403, 404, 409, 413, 422, 429, 500 y 503. No devolver mensajes internos de disco, SQL o secretos. Validar respuestas exitosas de sesión, dashboard, activaciones y ajustes por esquema.
2. Para mutaciones renovar y reintentar una vez solo ante 401/403 con código explícito `LOCAL_SESSION_EXPIRED` emitido antes de ejecutar. Mantener un único refresco concurrente y recuperación de lecturas. Actualizar deliberadamente la expectativa actual de dos POST en 401 genérico en `tests/session-recovery.test.ts`. Ante resultado ambiguo aplicar 08. En `BacktestOptimizer` sustituir comparación de mensajes por código.
3. Separar presupuestos de telemetría, lecturas, acciones ordinarias y detención. Reservar capacidad limitada para acciones de seguridad sin omitir autenticación. Aplicar límites antes de procesar cuerpos grandes. Limitar diagnósticos por bytes y contenido, no solo entradas. Probar que saturar telemetría no impide detener un bot Demo.
4. En `useActivations` no ocultar indefinidamente el error de sondeo. Conservar última lista, indicar antigüedad, impedir que un GET antiguo reemplace una cancelación y reconciliar al recuperar foco. En `App`, `usePresetState` y `BStocksPage` programar una lectura posterior si se solicitó refresco durante una consulta. Cancelar lecturas obsoletas al desmontar o cambiar cuenta, sin repetir mutaciones. Conservar avisos y sonidos habilitados.
5. Probar 204, HTML, JSON truncado, 401 genérico, 403 de sesión, 429, mutación con respuesta perdida, dos pestañas y GET anterior a un guardado que termina después. No dar un mensaje definitivo de fracaso cuando el estado está pendiente.

### 20 · Validar horarios y explicar correctamente las métricas

**Reproducido.** `configSchema.safeParse` aceptó `scheduledLocal='28:72:99'`. `chileStartTime` valida forma y no rangos. `chileToUtc` sí detecta problemas después. Además, `probabilitySession` y `tests/probability.test.ts` cambian a la sesión siguiente a las 17:00. El README todavía describe las 09:00.

1. Unificar validación de HH:mm y HH:mm:ss en `shared/schedule.ts`, `server/rules.ts`, `activation-deadline.ts` y CSV. Validar horas 00–23 y minutos/segundos 00–59. Conservar segundos predeterminados y compatibilidad con fecha heredada válida. Rechazar fechas imposibles y aplicar ambigüedad DST al resolver una fecha concreta. Mantener rechazo de inicio pasado para hoy.
2. Conservar tres conceptos. La hora de inicio del robot, la sesión configurable de mercado de `shared/market-session.ts` y la ventana de probabilidad de `server/probability.ts` son distintas. Actualizar ayuda de Robots y bStocks con hora de corte, fecha objetivo, muestra provisional, disponibilidad y última lectura. Indicar que es un puntaje heurístico. No alterar pesos ni cambiar el 17:00 para que calce con el texto antiguo.
3. Probar 23:59:59, 24:00, 28:72:99, día inválido, horas repetidas e inexistentes, 16:59:59/17:00 y 10:29:59/10:30. En bStocks conservar mínimos de intervalos completos y mostrar «sin historial suficiente» cuando falten datos. Verificar `schedule`, `probability`, `bstocks`, `bstocks-history` y `robot-csv`.

### 21 · Recuperar las pruebas de navegador y automatizar la verificación

**Código.** `npm test` solo incluye `tests/*.test.ts`. `scripts/reliability-qa.mjs` espera `.portfolio-panel` y precios de una cartera retirada. Las rutas devuelven 410. `scripts/save-execute-qa.mjs` inicia respuestas con `[]` y no proporciona el `csrf` de sesión requerido. Estos son desajustes de fuentes. No se han contado como fallos de navegador ejecutados.

1. Inventariar los 57 guiones y clasificarlos en vigentes, duplicados y referidos a funcionalidades retiradas. Crear un helper de Playwright con HTML del build de prueba servido solo en loopback y puerto efímero, sesión ficticia, dashboard válido, estados versionados y rechazo de toda API inesperada y origen externo. Sin proxy hacia 4002, sin cargar una instalación activa y sin credenciales. Reutilizar los patrones de `stop-protection-qa.mjs` con Demo.
2. Reescribir la prueba de confiabilidad para saldo USDT, error de saldo con precio vigente, recuperación de sesión y render. Exigir cero consultas a cartera retirada. Reparar `save-execute` con `csrf`, respuesta de guardado con versión y cola realista. Probar Guardar sin ejecución, Guardar y ejecutar, confirmación cancelada y respuesta incierta.
3. Añadir scripts de npm para tipos, pruebas unitarias existentes, QA breve y QA completa. Proponer `npm run qa:smoke` y `npm run qa:full` solo después de crearlos. El grupo breve cubrirá 01–09, protección, CSV, P/L y pérdida de conexión. Guardar trazas de fallos con datos sintéticos. Los scripts que importan TypeScript deben ejecutarse con `node --import tsx`.
4. En una copia limpia ejecutar `npm ci` con lockfile y Node compatible, pruebas y build. Incluir una verificación Windows para PowerShell. Si se configura integración continua, no compartir datos ni secretos de producción. Registrar navegador y versión de Node. No marcar verde si un caso se omitió o faltó el navegador.

---

## P2 · Escala, usabilidad y mantenimiento

### 22 · Evitar releer años de historial en cada actualización

**Código.** `Store.liveBots` ya utiliza un índice parcial. Sin embargo, `viewSnapshot` reconstruye todos los bots al cambiar la revisión. `dashboardSnapshot`, `presetStateViews` y la versión de `/presets/state` pueden procesar el historial completo. `HistoryView` pagina después de descargarlo. `resumeLoops` lee y ordena todas las ejecuciones de cada preset activo cada segundo.

1. Medir primero con 100, 10 000 y 100 000 ejecuciones sintéticas y 50 activas. Anotar duración p50/p95, filas decodificadas, bytes, memoria, demora del event loop y retraso de un inicio simulado mientras cambia un precio. Comparar en el mismo equipo. No usar datos reales.
2. Añadir consultas indexadas para última ejecución por preset y entorno, última iniciada y tres resultados completos. Conservar desempates de `newestRunFirst`. Examinar `EXPLAIN QUERY PLAN` en la base temporal. Separar revisión de configuración, ejecución, historial y mercado. No calcular un hash de todas las configuraciones cada dos segundos si no cambiaron.
3. Añadir una ruta paginada de historial por cursor estable con filtros de cuenta, símbolo, fecha chilena y resultado. Mantener totales y métricas de todo el conjunto filtrado. Comparar contra `shared/history-stats.ts` antes de cambiar `HistoryView`. Borrado masivo debe previsualizar total real, protegidos y revisión, no solo la página.
4. Migrar `App`, sonidos y paneles a un resumen de activos, registros para revisar y novedades terminales por secuencia. No perder el sonido de una venta final que desaparezca de activos. Conservar `since` y reinicio de época. Retirar cargas completas solo tras migrar todos los consumidores.
5. Aceptación propuesta con 10 000 filas, cero decodificaciones históricas en consulta sin cambios y respuesta incremental sin crecer con los años conservados. Verificar `history`, `preset-state`, `schedule-latency`, `protection-performance` y `trading-priority`.

### 23 · Limitar simulaciones sin afectar la ejecución prioritaria

**Código.** `runBacktest` procesa cuatro días en paralelo por solicitud y no recibe señal desde `POST /backtest`. Se permite hasta 95 meses y tramos de hasta 12 horas. `OptimizationJobs` ya limita la cola, admite cancelación y cede el turno. `simulateBacktestDay` y la expansión de combinaciones siguen ejecutando trabajo síncrono. El modo solo informe tiene reglas distintas del modo tabla.

1. Estimar días, muestras, calentamiento, monedas y combinaciones antes de iniciar. Mostrar el tamaño y límites al usuario. Añadir presupuesto global de trabajo, cola y botón de cancelar también para la prueba simple. Propagar señal a `waitForBackground`, descargas, preparación y simulación. Si sigue siendo una petición HTTP sin recibo, cancelar al desconectarse el cliente. Un trabajo persistente solo se cancela mediante su contrato explícito.
2. Medir el efecto con caché fría y caliente. Si interfiere con 22 o con horarios, aislar cálculo puro en `worker_threads` con cola acotada. Mantener lecturas, caché, límites y decisiones de prioridad coordinadas por el servidor. No enviar SQLite, credenciales ni gateway al worker. No abrir un worker por combinación.
3. En `server/optimization-files.ts` asegurar limpieza de temporales de trabajos fallidos o interrumpidos solo cuando se compruebe su propietario. Mostrar si un trabajo en memoria se perdió al reiniciar. No prometer reanudación de cálculos si solo se recuperó la caché de velas.
4. Probar cancelación durante descarga compartida, cálculo y exportación, puerta de prioridad activada en mitad del día, misma salida numérica y progreso que nunca llegue a completo por error. Conservar la separación entrenamiento/validación y las restricciones de la tabla.

### 24 · Aclarar los estados y facilitar el uso en escritorio y móvil

**Mejora.** Priorizar qué requiere atención y qué acción está disponible. Reutilizar los componentes y estilos actuales.

1. En `App.tsx`, `RobotIssuesPanel`, `ActivationQueuePanel` y `SystemStatus`, diferenciar «Validando», «Programado», «Orden enviada sin confirmar», «Compra parcial», «Protección pendiente», «Solo observación», «Salida por revisar» y «Detención solicitada». Cada alerta debe incluir entorno, par, última comprobación y acción válida. Nunca ofrecer Reintentar si el estado aún puede enviar o conciliar. Evitar duplicar la misma alerta en tres lugares.
2. En `RobotForm` hoy se elige Real para un alta nueva si está disponible aunque esté seleccionada otra cuenta. Propuesta para aprobación de producto, usar la cuenta seleccionada o Demo si no hay selección fiable. Conservar cuenta explícita del preset, plantilla o posición. Mientras se decide, destacar desde el inicio el entorno actual y qué cambia al guardar. No modificar automáticamente robots guardados.
3. Agrupar el formulario por cuenta y capital, inicio, condiciones, salida y revisión. Mantener el resumen antes de confirmar, teclado, `useDialogFocus`, retorno de foco, Escape seguro y decimales con coma o punto. Vincular errores a campos y mover el foco al primero inválido. No apoyar decisiones solo en color, iconos o texto al pasar el mouse.
4. En tabla y tramos mantener par, cuenta, estado y Detener accesibles a 360, 768 y 1440 px. Desplazar horizontalmente solo la tabla si lo necesita. Comprobar zoom 200 %, navegación por teclado, lectores de pantalla, nombres de controles repetidos y datos extensos. Describir resultados de QA con capturas sintéticas. No ocultar botones críticos en menús secundarios.

### 25 · Hacer el diagnóstico útil para recuperar una incidencia

**Mejora.** `RuntimeHealth` ya mide retraso y uso del event loop. `DiagnosticLogger` tiene cola, rotación y ocultación de campos. `/api/events` expone los últimos 100 eventos y algunas escrituras de preset usan ID nulo.

1. Propagar identificadores de operación, activación, ejecución y fase en eventos de dominio. Separar hora del evento de la de recepción. Registrar duración de validación, espera, envío, confirmación, protección y próxima comprobación. No guardar cuerpos firmados, query completa, API keys, cookies, credenciales, saldos detallados ni tokens.
2. Mostrar por entorno la última conciliación correcta, antigüedad de stream, último saldo, lecturas pausadas con causa, trabajos pendientes, ventas sin confirmar y último respaldo. Separar «servidor responde» de «motor listo». Reutilizar `src/SystemStatus.tsx` y `server/runtime-health.ts`. Evitar lecturas externas al abrir diagnóstico.
3. Sustituir capturas silenciosas de `engine.cancel(...).catch(()=>{})` en rutas por diagnóstico contextual cuando el error no esté ya registrado. Mantener el 202 para una solicitud guardada y mostrar el desenlace por estado. Probar errores repetidos sin inundar registros y entrada sensible también en mensajes anidados y excepciones. Revisar `shared/log-redaction.ts` y `src/diagnostics.ts`.
4. Actualizar `DIAGNOSTICOS.md` con tres recorridos, entrada incierta, salida sin confirmar y perfil rechazado. Comenzar por identificar entorno y orden, conservar evidencia y evitar reenvío. No recomendar borrar SQLite o reiniciar repetidamente.

### 26 · Reducir el tamaño de los módulos sin reescribir la aplicación

**Mejora posterior a las regresiones.** `server/engine.ts` reúne más de 1700 líneas. `server/index.ts`, `src/App.tsx`, `PresetTable.tsx`, `StopProtection.tsx` y `styles.css` mezclan varias responsabilidades.

1. Extraer primero funciones puras de valoración, elegibilidad y horarios. Después los servicios de presets y activación definidos en 05–09. Por último separar lectura de entrada, programación, repetición y cierre manteniendo en el motor el control de concurrencia hasta probar equivalencia. Una extracción por cambio, sin cambiar a la vez estados, SQL y orden de llamadas.
2. En React separar lectores, formularios y tablas por dominio. Deduplicar validación y contratos mediante `shared/`, sin importar módulos de Node en el bundle. Consolidar declaraciones extendidas de `Bot` en grupos compatibles con JSON histórico. Mantener el modo estricto. No introducir una biblioteca de estado o cambiar framework sin una necesidad medida.
3. Medir antes de dividir estilos y carga diferida. Comparar tamaño inicial con el punto de partida, peticiones por minuto y tiempos de apertura. Cargar guía y optimizador solo cuando se necesiten. Preservar recuperación ante fallo de un módulo y comprobar la hoja de estilos tras cada extracción.
4. Marcar como legado los caminos inaccesibles posteriores al rechazo de `secondOpportunityOf`. No reactivar la segunda oportunidad ni quitar la protección de hijos ya enviados o la lectura de CSV históricos. Mantener `tests/second-opportunity.test.ts`. Inventariar módulos de cartera y consumidores antes de retirarlos. Mantener 410 para pestañas antiguas.
5. Consolidar README, `OPTIMIZADOR.md`, `DIAGNOSTICOS.md` y ayuda en pantalla. Al modificar CSV cambiar primero `shared/robot-csv-schema.ts`, `shared/robot-csv.ts` y `shared/robot-guide.ts` según corresponda. En la copia de desarrollo regenerar con `node --import tsx scripts/export-robot-guide.mjs`, revisar los tres archivos generados y ejecutar `robot-guide` y `robot-csv`. No editar a mano únicamente la copia generada.

---

## Verificación y entrega

### Comandos existentes para PowerShell

Ejecutar desde la raíz de la copia de desarrollo. Los nombres abreviados de suites en las fichas se refieren a `tests/<nombre>.test.ts`. Estos comandos no levantan la API operativa. Si Windows impide crear procesos, registrar `EPERM` como bloqueo de ejecución y usar un entorno autorizado. No clasificarlo como fallo funcional ni desactivar controles del equipo.

```powershell
node --version
npm --version
node --import tsx --test tests/activation-deadline.test.ts tests/stop-concurrency.test.ts tests/missing-entry-stop.test.ts tests/schedule.test.ts tests/order-recovery.test.ts
node --import tsx --test tests/preset-state.test.ts tests/runtime-credentials.test.ts tests/history.test.ts tests/repeat-limit.test.ts
node --import tsx --test tests/engine.test.ts tests/after-sale.test.ts tests/repeat-loss-low.test.ts tests/stop-protection.test.ts tests/manual-daily-pnl.test.ts
node --import tsx --test tests/activation-queue.test.ts tests/trading-priority.test.ts tests/stable-launcher.test.ts
node .\node_modules\typescript\bin\tsc --noEmit
npm test
npm run build -- --outDir .logs/plan-build-check
```

Usar una salida de compilación exclusiva para pruebas y comprobar que no contiene archivos propios antes de reutilizarla. Revisar el código de salida de cada comando. Para una ficha correr su grupo primero, luego tipos. Al cerrar cada bloque ejecutar también la suite completa, build y los guiones de navegador aislados que cubran lo modificado. Las futuras pruebas de HTTP, restauración y cierre se agregan a `tests/*.test.ts` para que las descubra `npm test`.

### Matriz mínima para impedir regresiones

| Caso simulado | Resultado que permite cerrar la tarea |
|---|---|
| Detener mientras se consulta una intención sin enviar | Cero BUY nuevos, incluso tras reconciliar otra vez |
| Hora máxima alcanzada justo al resolver una lectura | Cero BUY si no había iniciado. Mantener el ya enviado |
| ERROR con entrada recuperable | No hay segundo Play, cambio de perfil ni borrado |
| Corte después de registrar envío y antes de recibir respuesta | Se consulta el mismo ID. Ningún reenvío ciego |
| Compra parcial durante una cancelación | Cantidad realmente comprada conciliada y protegida |
| Reemplazo de stop con respuesta parcial o incierta | Consultar ambas órdenes. No crear otra salida sin resolverlas |
| Venta final con datos faltantes | Reconstrucción válida desde caché o conciliación pendiente, sin doble cierre |
| Fallo de disco al encolar o confirmar | Estado recuperable y coherente. Ningún trabajo fantasma |
| Espera armada, venta completa y reinicio | Una activación por vínculo. Cero órdenes en modo solo observación antes de la venta |
| Cambio de cuenta, configuración o fuente al confirmar | Revisión nueva o rechazo, nunca inicio con datos distintos |
| Cambio de perfil con respuesta antigua en vuelo | Ningún saldo anterior bajo el nuevo perfil |
| CSV con conflicto o borrado concurrente | Ninguna fila aplicada ni resucitada |
| Venta parcial y cotización ausente | Misma valoración en todos los componentes y cobertura explícita |
| Histórico parcial y sesión íntegra sin operación | Solo la íntegra entra en promedios |
| Inicio programado durante respaldo u optimización | Trabajo secundario aplazado, sin inicio tardío fuera de tolerancia |
| Fallo de versión, proceso ajeno o cierre rechazado | Servicio protegido, sin doble motor ni procesos ajenos detenidos |

### Decisiones que no debe tomar el modelo implementador por su cuenta

- Si una venta ya completada debe prohibir siempre Play. Conservar por ahora el comportamiento cubierto por las pruebas, informar del inicio efectivo y requerir confirmación coherente.
- Si se permiten identidades repetidas por entorno. Conservar la identidad global y rechazar conflictos de cuenta en la importación hasta definir migración.
- Si cambia la cuenta predeterminada para nuevos robots, el efecto de editar un loop activo en ciclos futuros o la política de valorar comisiones en otros activos. Documentar lo vigente y evitar cambios silenciosos.
- Si se desea limitar capital agregado, alterar estrategia, incorporar otra fuente de precios o cambiar entrenamiento y validación. Ninguna corrección de infraestructura autoriza esos cambios.
- Cualquier despliegue real, migración sobre datos existentes o restauración de la instalación requiere una operación separada con verificación y plan de recuperación.

### Plantilla para dejar el traspaso

```text
Ficha y alcance completado
Archivos modificados
Regresión que falló antes y resultado después
Pruebas ejecutadas, recuento, tipos, build y QA
Compatibilidad con datos y clientes anteriores
Qué pasó con operaciones que ya estaban en curso
Cómo volver a la versión anterior sin sobrescribir datos
Riesgos pendientes y siguiente ficha habilitada
```

**Criterio final.** Ninguna corrección se da por terminada solo porque compila. Debe demostrar el caso que motivó el cambio, el caso válido que debe conservarse y la recuperación ante el fallo más cercano. Las pruebas en Demo no garantizan disponibilidad, ejecución ni rentabilidad en Binance.
