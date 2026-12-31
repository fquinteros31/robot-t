# PLAN_MEJORAS_BOT

**Especificación de producto e implementación para Spot · robot_binance**  
Versión del plan 1.0 · Estado inicial de todas las fichas **pendiente**. Este documento es una guía de desarrollo. Los números de las estrategias son hipótesis de investigación, sin validación de rentabilidad.

## 0. Qué se quiere conseguir

> Escribo FF aunque nunca haya tenido un robot de FF. Obtengo un archivo que muestra cómo se está moviendo en cinco escalas hasta ahora. Lo guardo, lo reviso con el asistente y reunimos ejemplos buenos y malos. Más adelante cargo una lista, el sistema compara estrategias preparadas y me muestra hasta diez monedas. En cada una veo qué robot encaja, por qué, cuándo deja de servir y qué configuración usaría. Puedo revisar el monto, probar la configuración y decidir si le doy Play.

**Primera entrega útil = B01 a B05.** Debe poder terminarse y usarse por sí sola. En la pantalla inicial solo se pide la moneda. El usuario ya descartó como experiencia principal el formulario de días, hora de corte, cuenta, costos, objetivo y stop, junto con las tablas de cierres anteriores. Mantener acceso separado a los informes antiguos. El historial de la cuenta no participa en el informe nuevo.

**Segunda entrega = B06 a B12.** Convertir el estudio de casos en evaluadores reproducibles. Primero una moneda. Después listas y todo el catálogo compatible. Se puede llegar a «Esperar», «Descartar» o «Datos insuficientes» para todas.

**Tercera entrega = B13 a B17.** Incorporar familias visuales de robot, paridad entre simulación y motor, límites de entrada y Play con revisión del capital y confirmaciones existentes. Conservar las protecciones de las posiciones abiertas.

**Ampliación = B18.** Otras tres estrategias. Cada una debe pasar el mismo proceso que las primeras. No condicionar el primer informe a esta ampliación.

### Índice de trabajo para Flash

Leer `AGENTS.md`, esta sección, la sección 1, la ficha correspondiente y las referencias que esa ficha indique. Las letras B identifican los pasos de este archivo, independientemente de `docs/PLAN_MEJORAS.md`. Los títulos y rutas de código son anclas de búsqueda. Los números de línea pueden cambiar.

| Ficha | Trabajo acotado | Depende de | Estado |
|---|---|---|---|
| [B01](#b01) | Contrato y cinco escalas | — | Validada |
| [B02](#b02) | Catálogo Spot, reloj y descarga | B01 | Validada |
| [B03](#b03) | Generación, progreso y API | B02 | Validada |
| [B04](#b04) | Carpeta, reapertura, limpieza y exportaciones | B03 | Validada |
| [B05](#b05) | Pantalla Informes, responsive y accesibilidad | B04 | Validada |
| [B06](#b06) | Casos, etiquetas y mediciones reproducibles | B05 | Validada · B-A, B-B y borrado |
| [B07](#b07) | Registro y contratos de estrategias | B06 | Validada · `npm test` 1258/1258 |
| [B08](#b08) | Rango lateral y ruptura | B07 | Validada · `npm test` 1258/1258 |
| [B09](#b09) | Caída rápida y rebote bajista | B07 | Validada · `npm test` 1258/1258 |
| [B10](#b10) | Simulación automática y selección temporal | B08 y B09 | Validada · `npm test` 1258/1258 |
| [B11](#b11) | Puntuación, abstención y explicación por moneda | B10 | Validada · `npm test` 1258/1258 |
| [B12](#b12) | Explorador por lista, todas y hasta diez opciones | B11 | Pruebas pasadas (`npm test` 1258/1258) · QA navegador pendiente |
| [B13](#b13) | Configuración tipada y compatibilidad de robots | B11 | Pruebas pasadas (`npm test` 1258/1258) · QA navegador pendiente |
| [B14](#b14) | Estado persistente, límites y cancelaciones en el motor | B13 | Pruebas pasadas (`npm test` 1258/1258) · QA navegador pendiente |
| [B15](#b15) | Paridad con Probar robot y ensayo sin órdenes | B14 | Pruebas pasadas (`npm test` 1258/1258) · ensayo real/Demo pendiente |
| [B16](#b16) | Editor simple, revisión del monto y Play | B12 y B15 | Pruebas pasadas (`npm test` 1258/1258) · activación cerrada · QA navegador pendiente |
| [B17](#b17) | Compatibilidad de despliegue, observabilidad y retirada | B16 | Pruebas pasadas (`npm test` 1258/1258) · ensayo real/Demo pendiente |
| [B18](#b18) | Retroceso alcista, ruptura y recuperación de soporte | B11 y B15 | Pruebas pasadas (`npm test` 1258/1258) · pendiente datos etiquetados y C14 |
| [Aceptación](#aceptacion) | Casos por entrega y comandos para una solicitud de validación | Según ficha | `npm test` 1258/1258 y `market-snapshots-qa` PASS · pendiente QA navegador B12/B16, ensayo real/Demo y C14 |

### Cómo encargar una ficha

Copiar el siguiente texto sustituyendo B01 por la ficha deseada. Empezar por B01.

> Lee AGENTS.md y PLAN_MEJORAS_BOT.md, secciones 0, 1, B01 y sus casos de aceptación. Implementa solo B01 en el árbol de trabajo actual. Empieza con rg --files y rg -n limitados a las rutas relevantes. Lee los archivos y pruebas indicados. Conserva los cambios ajenos y los informes v1. Si un nombre ya existe integra la solución allí. Escribe o actualiza las pruebas de la ficha. No ejecutes tests, typecheck, lint, compilación, la aplicación, QA ni llamadas reales a Binance. Revisa el diff y los archivos nuevos. Al terminar anota en la fila «Implementada · por validar» solo si cubriste todo el alcance. Si falta algo, deja la fila parcial e indica el pendiente preciso. Resume los archivos y comandos para la validación posterior. Detente al terminar la ficha.

Los fragmentos de código muestran la lógica central. Adaptar importaciones y tipos al árbol actual. Mantener TypeScript estricto. Los casos de aceptación mandan en caso de duda. No programar la fase siguiente para resolver un detalle de la actual. Los pasos posteriores pueden apoyarse en código implementado pendiente de validación. Mantener los controles de órdenes reales deshabilitados para las familias nuevas hasta verificar paridad, recuperación y autorizaciones.

### Qué entregar en cada pasada corta

| Si la ficha es grande | Primera pasada | Segunda pasada | Última pasada |
|---|---|---|---|
| B02 | Catálogo y reloj | Descarga y normalización | Caché, huecos y límites |
| B05 | Buscador y progreso | Gráfico y tabla | Biblioteca, v1 y móvil |
| B09 | Detector compartido | Caída rápida | Rebote bajista |
| B10 | Plan, cortes y mediciones | Reproducción de una configuración | Selección y archivo de evidencia |
| B12 | Listas y estimación | Cola, pausa y recuperación | Ranking, vigencia y detalle |
| B14 | Estado y reductor puros | Admisión y conciliación en motor simulado | Reinicio, cancelación y exposición parcial |
| B16 | Borrador y resumen | Confirmación e integración con cola | Vías alternativas y recuperación de recibos |

Al dividir una ficha conservar el estado «Parcial» y anotar el último entregable terminado. Dejar al siguiente modelo los tipos públicos creados, los archivos nuevos, un ejemplo de entrada y el siguiente caso de aceptación pendiente. Ningún paso intermedio debe habilitar operaciones reales.

## 1. Mapa del proyecto y límites

| Área existente | Qué leer y qué preservar |
|---|---|
| `src/App.tsx` | `SECTIONS`, pestaña `reports`, carga diferida, navegación, estado de plantilla y apertura de `RobotForm`. Conservar el identificador de pestaña. |
| `src/MarketReportsPage.tsx`, `src/MarketReportView.tsx`, `src/market-reports.css` | Implementación inicial de informes. La lista de sugerencias usa presets. Separar el visor antiguo. Reutilizar controles visuales, cancelación y descargas que sirvan. |
| `shared/market-report.ts`, `shared/market-analysis.ts`, `shared/market-report-export.ts` | Contrato v1, estudios de rebote e historial. Mantener lectura y descarga de los casos viejos. Separar los cálculos futuros de los de v1. |
| `server/market-reports.ts`, `server/routes/market-reports.ts` | API v1, `MarketReportLibrary`, archivos atómicos, scopes y cola. El generador actual consulta `coinHistory` y acota los días. B01–B05 no lo invocan para v2. |
| `server/app.ts`, `server/profile-context.ts`, `server/service.ts` | Inyección por perfil, registro de rutas y cierre de servicios. `reportDirectory` ya se construye con `join(options.backupDirectory, 'informes-mercado')`. |
| `server/backtest.ts`, `server/backtest-history-cache.ts` | `fetchCandles`, `completeHistory`, `HistorySession`, `simulateBacktestDay`. En la versión revisada el parser añade volumen solo a 1 min. El validador usa duraciones específicas y tope de 43.200 velas por consulta. |
| `shared/types.ts`, `server/backtest-validation.ts`, `shared/backtest-work.ts` | `BacktestPrecision` admite `1s / 1m / 1h`. La prueba manual limita cada tramo a 12 h. Preservar contrato y presupuestos. |
| `server/binance-rate-limit.ts`, `server/trading-priority.ts`, `server/backtest-work.ts` | `publicRateLimitedFetch`, `BackgroundGate.wait` y `BacktestWorkQueue`. Las órdenes y la protección tienen prioridad. |
| `shared/backtest-optimization.ts`, `server/backtest-optimization.ts`, `server/optimization-files.ts`, `server/routes/backtest.ts` | El optimizador actual permite hasta diez símbolos en modo de exportación y rangos de parámetros. Reutilizar piezas concretas. El explorador tiene otro contrato. |
| `shared/robot-kind.ts`, `shared/bstocks.ts` | Existen dos tipos llamados `RobotKind`. El primero distingue `single / repeat`. El de bStocks distingue `scheduled / now / repeat`. Conservar ambos. |
| `server/rules.ts`, `server/preset-validation.ts`, `server/store.ts` | Esquema Zod estricto, filtros, identidad, revisiones y persistencia. Nunca descartar un campo de estrategia al guardar, copiar o ejecutar. |
| `server/engine.ts`, `server/activation-queue.ts`, `server/activation-service.ts`, `server/activation-operations.ts` | Motor, exclusión por bot, intención durable antes de enviar, conciliación y recibos. Solo B14 en adelante toca el comportamiento de órdenes. |
| `server/route-policy.ts`, `shared/vps-operations.ts`, `server/separated-routes.ts`, `server/worker-access.ts` | Declarar cada método y ruta de ambos lados del inventario. Distinguir modo local y motor separado. Ninguna ruta puede evadir sesión, perfil, CSRF o aprobación. |

### Decisiones que se aplican en todas las fichas

1. La fuente de los informes es **Binance Spot público**. El catálogo no depende de las monedas operadas, del saldo, de los presets ni del gateway Demo. Se prioriza USDT. Se pueden consultar otros pares Spot públicos, identificados con su cotización real. Los robots actuales admiten símbolos USDT compatibles con `configSchema`. Otro par queda como «Solo análisis».
2. Las cinco escalas se generan juntas con un único reloj de referencia. El informe es una instantánea actualizable a petición. Cada actualización genera una versión independiente. Sin sondeo permanente de mercado por tener la pestaña abierta.
3. Primer parámetro propuesto para «últimas horas» de alta resolución, **4 horas**. «Dos meses» significa dos meses calendario en UTC, con ajuste al último día válido. Si se adopta 60 días fijos en el futuro, renombrar la ventana y versionar el contrato.
4. Cálculos en UTC y en milisegundos Unix. Presentación en `America/Santiago` mediante `shared/schedule.ts`, con segundos cuando correspondan. Exportar también ISO UTC. Una marca de apertura identifica cada vela. El límite derecho de un rango es exclusivo.
5. Solo precios observados y velas cerradas. Un cero de volumen confirmado es válido. Un campo ausente, un precio ficticio o una vela interpolada son datos distintos. Mostrar faltantes y bloquear cualquier decisión que dependa de ellos.
6. Investigación, evaluación, simulación y ejecución son pasos independientes. Generar, abrir, etiquetar, puntuar o escanear nunca guarda robots, encola entradas ni cancela órdenes. Ningún archivo descargado confiere permiso de ejecución.
7. El asistente analiza los archivos que el usuario decida compartir. No se necesita una cuenta de IA ni una clave nueva. No enviar informes a terceros, ni incorporar un proveedor de IA automáticamente.
8. Conservar el árbol de trabajo, incluidos archivos nuevos todavía sin seguimiento. No leer `data/` ni `.logs/` para desarrollar. Usar fixtures, carpetas temporales y adaptadores de prueba. No modificar `docs/PLAN_MEJORAS.md`.

<a id="b01"></a>
## B01 · Contrato público y agregación de velas

**Crear** `shared/market-snapshot.ts`, `shared/market-bars.ts` y `tests/market-bars.test.ts`. Mantener `MarketReport` v1 intacto. Usar `decimal.js`, ya disponible, para sumas y comparaciones de importes. La primera versión del informe nuevo llevará `version: 2`.

### Ventanas obligatorias

| Clave | Ventana visible | Velas entregadas | Fuente | Cantidad esperada |
|---|---|---|---|---:|
| `micro` | 4 h · cada 15 s | 15 s | 14.400 velas de 1 s, en grupos de 15 | 960 |
| `short` | 12 h · cada 1 min | 1 min | 1 min nativo | 720 |
| `day` | 24 h · cada 5 min | 5 min | 5 min nativo | 288 |
| `week` | 7 días · cada 1 h | 1 h | 1 h nativo | 168 |
| `macro` | 2 meses · cada 4 h | 4 h | 4 h nativo | 354 a 372 |

Binance publica `1s`, `1m`, `5m`, `1h` y `4h`. El intervalo `15s` se construye localmente. Está prohibido partir una vela de un minuto en cuatro valores artificiales. Usar `klines` normales. Ver [documentación oficial de velas, intervalos y campos](https://developers.binance.com/en/docs/catalog/core-trading-spot-trading/api/rest-api/market).

```ts
export type Scale = 'micro' | 'short' | 'day' | 'week' | 'macro'
export type SourceInterval = '1s' | '1m' | '5m' | '1h' | '4h'
export type Bar = {
  t: number
  o: string
  h: string
  l: string
  c: string
  baseVolume: string
  quoteVolume: string
  trades: number
  takerBuyBase: string
  takerBuyQuote: string
}
export type Gap = {
  from: number
  toExclusive: number
  reason: 'missing' | 'invalid' | 'conflict' | 'unavailable' | 'beforeListing'
}
export interface Series {
  key: Scale
  stepMs: number
  source: SourceInterval
  from: number
  toExclusive: number
  expected: number
  status: 'complete' | 'partial' | 'unavailable'
  gaps: Gap[]
  bars: Bar[]
}
export interface SnapshotV2 {
  version: 2
  id: string
  source: 'binance-spot-public'
  symbol: string
  baseAsset: string
  quoteAsset: string
  asOf: number
  generatedAt: number
  clockSource: 'exchange' | 'local-estimate'
  catalogAt: number
  series: Record<Scale, Series>
  warnings: { code: string, scale?: Scale, message: string }[]
}
```

Guardar importes como cadenas decimales canónicas positivas para precios y no negativas para volúmenes. Normalizar con `Decimal.toFixed()`. Usar números finitos en métricas derivadas y dibujo. `trades` es un entero seguro no negativo. Al exportar, identificar la moneda de cada volumen. El número de operaciones corresponde al mercado completo.

### Bordes exactos

```ts
const H = 3_600_000
const floorTo = (t: number, step: number) => Math.floor(t / step) * step

function twoMonthsBeforeUTC(end: number) {
  const d = new Date(end)
  const day = d.getUTCDate()
  d.setUTCDate(1)
  d.setUTCMonth(d.getUTCMonth() - 2)
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()
  d.setUTCDate(Math.min(day, lastDay))
  return d.getTime()
}

export function bounds(key: Scale, asOf: number) {
  const stepMs = {micro: 15_000, short: 60_000, day: 300_000, week: H, macro: 4 * H}[key]
  const toExclusive = floorTo(asOf, stepMs)
  const from = key === 'macro'
    ? twoMonthsBeforeUTC(toExclusive)
    : toExclusive - {micro: 4, short: 12, day: 24, week: 168}[key] * H
  return {from, toExclusive, stepMs, expected: (toExclusive - from) / stepMs}
}
```

Ejemplo de corte `2026-05-31T14:02:37Z`. Los fines exclusivos son `14:02:30`, `14:02:00`, `14:00:00`, `14:00:00` y `12:00:00` UTC respectivamente. La escala macro empieza el 31 de marzo a las 12 UTC. El 30 de abril de 2024 a las 12 UTC retrocede al 29 de febrero de 2024 a las 12 UTC. El informe debe enseñar hasta qué hora llega cada serie. Un dato en vivo posterior puede mostrarse separado, jamás dentro de la última vela cerrada.

### Algoritmo para 15 segundos

```ts
import Decimal from 'decimal.js'

// Recibe filas validadas, ordenadas y únicas, ya agrupadas por su apertura UTC.
export function aggregate15s(start: number, rows: readonly Bar[]): Bar | undefined {
  if (start % 15_000 !== 0 || rows.length !== 15) return
  if (rows.some((r, i) => r.t !== start + i * 1000)) return
  const sum = (key: 'baseVolume' | 'quoteVolume' | 'takerBuyBase' | 'takerBuyQuote') =>
    rows.reduce((n, r) => n.plus(r[key]), new Decimal(0)).toFixed()
  const trades = rows.reduce((n, r) => n + r.trades, 0)
  if (!Number.isSafeInteger(trades)) return
  return {
    t: start, o: rows[0].o, c: rows[14].c,
    h: Decimal.max(...rows.map(r => r.h)).toFixed(),
    l: Decimal.min(...rows.map(r => r.l)).toFixed(),
    baseVolume: sum('baseVolume'), quoteVolume: sum('quoteVolume'),
    takerBuyBase: sum('takerBuyBase'), takerBuyQuote: sum('takerBuyQuote'), trades
  }
}
```

- Agrupar por `floorTo(t, 15_000)`. Completar un grupo que cruza páginas antes de agregarlo. Un salto en el segundo 7 no desplaza los grupos siguientes.
- Iterar la cuadrícula esperada completa, incluso en extremos sin respuesta. Ante un grupo inválido omitir solo esa vela y añadir un hueco de 15 s. Unir huecos contiguos de la misma razón. Una vela con cero operaciones recibida de la fuente cuenta para cobertura.
- Invariante por serie. `bars.length + suma((gap.toExclusive - gap.from) / stepMs) === expected`. Orden estricto, sin solapamientos entre barras y huecos. `complete` exige cero huecos. `unavailable` exige cero barras. Los demás casos son `partial`.
- Contratos de lectura desconocidos o archivos dañados se rechazan con error recuperable. Crear decodificador de límites, llaves, precios, orden, tamaño y cobertura. No fiarse de un cast `as SnapshotV2` ni de una respuesta parcial con HTTP 200.

**Terminado** cuando sea posible construir y verificar las cinco series a partir de fixtures, sin interfaz, cuenta ni red.

<a id="b02"></a>
## B02 · Catálogo independiente y adquisición de datos

**Crear** `server/public-spot-catalog.ts`, `server/snapshot-source.ts`, `server/snapshot-cache.ts` y `tests/snapshot-source.test.ts`. Leer `server/symbol-reader.ts`, `server/backtest.ts`, `server/backtest-history-cache.ts` y `server/binance-rate-limit.ts`. Inyectar `request: typeof fetch`, `now: () => number`, `AbortSignal` y el control de prioridad. Evitar conexiones independientes en el navegador.

### Catálogo y reloj

1. Consumir `https://data-api.binance.vision/api/v3/exchangeInfo` con `permissions=SPOT`. Filtrar pares con `status === 'TRADING'` e `isSpotTradingAllowed === true`. Devolver `symbol, baseAsset, quoteAsset, robotCompatible`. Para la compatibilidad preliminar exigir cotización USDT y la sintaxis que soporta el motor. La aceptación de una orden se comprueba después con los filtros reales. Fuente [API pública de datos de mercado](https://developers.binance.com/en/docs/products/spot/faqs/market_data_only) y [catálogo y reloj](https://developers.binance.com/en/docs/catalog/core-trading-spot-trading/api/rest-api/general).
2. Conservar el símbolo exacto del catálogo al enviar la consulta. Escribir `ff` debe sugerir `FF/USDT` primero si existe. Aceptar `FFUSDT` y `FF/USDT`. Un par explícito como `ETH/BTC` no puede terminar como `ETHBTCUSDT`. Usar `normalizeSymbol` únicamente para abreviaturas compatibles. Si varias opciones coinciden y ninguna es la cotización preferida, pedir selección explícita. Resolver siempre de nuevo en servidor por pertenencia exacta al catálogo. Admitir búsquedas por texto Unicode sin convertir ese texto en ruta de disco.
3. Reutilizar en memoria una petición en curso. Caché del catálogo de 15 min, con respaldo de hasta 24 h marcado «Catálogo anterior» si falla la actualización. Permitir generar un informe de solo lectura con catálogo anterior, impedir Play, reevaluar al refrescar. Ante catálogo ausente permitir escribir y reintentar la resolución exacta en servidor. `/api/symbols` depende de `runtime.get(env).gateway`, por lo que Demo puede devolver un conjunto distinto.
4. Tomar `asOf` de `GET /api/v3/time` una vez al comenzar el trabajo efectivo. Para grupos medir desfase con el punto medio entre envío y respuesta, registrar latencia y renovar cada 60 s. Si falla el reloj usar hora local con aviso y `clockSource='local-estimate'` solo para lectura. Si la última vela recién cerrada tarda en aparecer, repetir una vez el tramo final sin desplazar `asOf`. Caducidad de señales en B11.

### Descarga paginada

Usar `GET /api/v3/klines` en el mismo host, sin credenciales. `startTime` inclusivo, `endTime = toExclusive - 1`, `limit=1000`, `timeZone` omitido para UTC. En la primera captura completa se necesitan 15 páginas de segundos y cuatro páginas para el resto de las series, más reloj y catálogo si corresponde. No multiplicar las descargas por estrategia.

```ts
// sourceMs es el paso de la fuente. Para micro equivale a 1000.
for (let cursor = from; cursor < toExclusive; ) {
  signal.throwIfAborted()
  await backgroundGate.wait(signal)
  const edge = Math.min(toExclusive, cursor + 1000 * sourceMs)
  const query = new URLSearchParams({
    symbol, interval, startTime: String(cursor),
    endTime: String(edge - 1), limit: '1000'
  })
  const response = await publicRateLimitedFetch(
    request, 'https://data-api.binance.vision/api/v3/klines?' + query,
    { signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) },
    undefined, undefined, { cost: 2 }
  )
  // parsePage comprueba HTTP, contrato, OHLC, volúmenes, registros y fechas.
  yield await parsePage(response, cursor, edge, sourceMs)
  cursor = edge
}
```

Este extracto pertenece a un generador `async function*`. El cursor avanza por tramos solicitados. Una primera página vacía de una moneda reciente no implica que las páginas más recientes estén vacías. Ante un error de transporte conservar la información del tramo que falló. Las respuestas HTTP de límite cancelan el ciclo de peticiones hasta que se libere el presupuesto.

| Índice de kline | Destino | Regla |
|---|---|---|
| 0, 6 | `t` y tiempo final de fuente | Apertura alineada, fin igual a `t + sourceMs - 1`, dentro de la petición. |
| 1, 2, 3, 4 | `o, h, l, c` | Números finitos positivos. `l ≤ min(o,c) ≤ max(o,c) ≤ h`. |
| 5, 7 | `baseVolume, quoteVolume` | Finitos no negativos. No sustituir volumen en cotización por precio final multiplicado por cantidad. |
| 8 | `trades` | Entero seguro no negativo. |
| 9, 10 | `takerBuyBase, takerBuyQuote` | No negativos, acotados por sus respectivos totales, conservar unidades. |

Descartar duplicados idénticos. Dos filas distintas para una misma apertura producen `conflict` y un reintento acotado. Tras fallar, marcar hueco. Solo usar `beforeListing` con evidencia verificable del alta. Un hueco al comienzo por sí solo se rotula «Sin cobertura al inicio».

**Caché específica v2.** El parser antiguo omite columnas y el validador histórico deduce el paso de tres intervalos. No enviarle `5m` o `4h` mediante un cast ni cambiar la precisión de Probar robot. Reutilizar el control de red y el patrón de consultas compartidas. Guardar únicamente bloques públicos completos de v2, clave por versión, fuente, símbolo, intervalo, inicio y fin. Para micro se pueden guardar barras de 15 s terminadas en bloques de 15 min UTC. Pedir solo extremos faltantes al actualizar. Conservar el modo de descarga por páginas en frío. Usar caché en memoria con máximo inicial 32 MiB, expulsión por menor uso reciente y deduplicación de peticiones simultáneas. Cancelar una petición compartida solo cuando no queden consumidores. El histórico de simulación de 1 s de B10 usa su propia caché existente.

**Límites.** Usar el presupuesto compartido de salida, contabilizar el peso de cada ruta según documentación vigente, actualmente 2 por klines, 20 por catálogo y 1 por reloj. Comprobar que el máximo por reserva de la instalación admita el peso de catálogo. Respetar `Retry-After` para 429 y 418, sin cambiar de host para saltar la pausa. Para 5xx o desconexión, hasta dos reintentos con espera cancelable de 1 y 3 s más variación aleatoria pequeña. Para 4xx de parámetros, fallo explícito. No registrar claves ni respuestas completas. Ver [límites oficiales](https://developers.binance.com/en/docs/products/spot/rest-api).

**Terminado** cuando una moneda sin operaciones pueda producir las cinco series, la caché mantenga las unidades y los datos faltantes sigan visibles. Sin cambios funcionales en las consultas de Probar robot.

<a id="b03"></a>
## B03 · Trabajo cancelable y API del informe

**Crear** `shared/snapshot-api.ts`, `server/snapshot-jobs.ts`, `server/routes/market-snapshots.ts` y `tests/market-snapshots-api.test.ts`. **Editar** `server/profile-context.ts`, `server/app.ts`, `server/route-policy.ts` y `shared/vps-operations.ts`. Inyectar una instancia de trabajos por contexto de perfil y compartir `backtestQueue` ya creada. En el cierre del contexto abortar, esperar el trabajo en curso y soltar referencias. Leer `server/routes/backtest.ts` como patrón de progreso.

### API nueva

Las rutas de la tabla incluyen `/api`. El cliente `api<T>` de `src/api.ts` ya incorpora ese prefijo. Los objetos de entrada son estrictos. Rechazar parámetros desconocidos, rutas de disco, URL, `environment`, cuentas y claves.

| Método y ruta | Entrada | Respuesta |
|---|---|---|
| `GET /api/market-snapshots/catalog` | Ninguna | `{at, stale, items, warning?}`. Catálogo público de B02. |
| `POST /api/market-snapshots/jobs` | `{requestId, symbol, save}` | 202 y `{jobId, status}`. UUID generado una vez por intención en el cliente. |
| `GET /api/market-snapshots/jobs/:id` | UUID del trabajo | Estado liviano, sin barras. |
| `POST /api/market-snapshots/jobs/:id/cancel` | `{}` | Estado resultante, idempotente. |
| `GET /api/market-snapshots/jobs/:id/result` | UUID del trabajo | `{snapshot, saved, fileName?, saveError?}` al terminar. |
| `POST /api/market-snapshots/jobs/:id/save` | `{}` | B04. Guarda el resultado temporal exacto, idempotente. |
| `GET /api/market-snapshots/files` | `cursor?`, `limit?` de 1 a 100, `symbol?` | B04. `{items, nextCursor?, total}`. Orden descendente por creación e ID. |
| `GET /api/market-snapshots/files/:id` | UUID del informe | B04. `{snapshot, saved:true, fileName}` validado. |
| `DELETE /api/market-snapshots/files` | `{ids:string[]}` de 1 a 500 UUID | B04. `{deleted, missing, failed}` con listas de IDs. |

Para B03 definir `SnapshotRepository` con `save(snapshot, signal)` y adaptador temporal de pruebas. Antes de B04, si se solicita guardar sin repositorio devolver un aviso honesto y el resultado temporal. La interfaz pública v2 se conecta en B05.

```ts
type JobStatus = 'queued' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled'
interface SnapshotProgress {
  jobId: string
  symbol: string
  status: JobStatus
  phase: 'catalog' | 'clock' | Scale | 'assemble' | 'save' | 'done'
  ready: Scale[]
  pagesRead: number
  pagesPlanned: number
  reason?: 'TRADING_PRIORITY' | 'RATE_LIMIT' | 'QUEUE'
  retryAt?: number
  snapshotId?: string
  error?: {code: string, message: string}
}
```

**Secuencia de servidor**

1. Validar `requestId` y símbolo. Si se repite la misma petición del mismo perfil devolver el mismo trabajo. Si cambia el contenido para el mismo ID devolver 409. Aceptar un generador activo y dos en espera por perfil. Rechazar exceso con 429 y un mensaje de cola, distinto del límite del proveedor.
2. Entrar en `backtestQueue.run(signal, work)` una sola vez por unidad de trabajo. No adquirir la misma cola dentro de `work`. Cargar catálogo y reloj, congelar corte y calcular todos los rangos. Descargar en serie `micro → short → day → week → macro`. Ceder el turno entre páginas y durante cálculos largos. La cancelación nunca libera una plaza antes de que el trabajo salga.
3. Si un tramo falla, marcar cobertura, conservar los demás y mostrar motivo. Si no hay ninguna vela válida, terminar `failed`, sin publicar archivo. Si existe al menos una, permitir un informe explícitamente parcial. Abortar detiene descargas y no publica un informe nuevo. Si el archivo ya se publicó antes de cancelar, devolver el estado guardado.
4. Fijar `generatedAt` al ensamblar. El cliente no define el corte, los datos, el nombre de archivo ni las métricas. Si falla solo el disco, devolver el informe temporal con aviso y opción de descargar.
5. Conservar resultados temporales 30 min desde su último acceso y hasta cinco por perfil. Expulsar primero el terminal más antiguo. Tras reinicio conservar solo informes publicados. Responder `410 RESULT_EXPIRED` si se conoce la expiración y `404` si el recurso no pertenece al perfil o no existe. Estado todavía no terminal al pedir resultado, `409 RESULT_NOT_READY`. No guardar JSON de mercado en almacenamiento del navegador.
6. El cliente consulta el estado cada 1,5 s mientras haya trabajo, con una sola petición en vuelo. Al ocultar pestaña espaciar a 10 s. Al volver consultar de inmediato. Desmontar aborta el sondeo. El botón Cancelar hace el POST de cancelación porque abortar el GET no cancela un trabajo aceptado. Guardar solo `jobId` y contexto de perfil en `sessionStorage` si se necesita recuperar el seguimiento. Limpiar al salir de sesión.

**Acceso y diagnóstico.** Registrar literalmente cada ruta en `server/routes/market-snapshots.ts`. El inventario de pruebas detecta llamadas `app.get/post/delete`. Añadir política de sesión y dueño, efectos, datos y recuperación en el inventario VPS. Aplicar el aislamiento y política de las familias actuales de informes y archivos. En modo separado mantener bloqueada cualquier operación todavía sin transporte autorizado. UUID ajeno devuelve 404 aunque exista en otro perfil. Errores con `code, error, requestId`. Registrar duración, páginas, huecos, reintentos y cancelación sin volcar velas o datos privados.

**Terminado** cuando una generación lenta sobreviva al cambio de pestaña, pueda cancelarse en cola y en descarga, y nunca requiera una petición HTTP larga del navegador.

<a id="b04"></a>
## B04 · Archivo que se puede pasar al asistente

**Crear** `server/snapshot-library.ts`, `shared/snapshot-export.ts`, `tests/snapshot-library.test.ts` y `tests/snapshot-export.test.ts`. Completar las rutas de B03. Proporcionar una biblioteca por perfil de aplicación independiente del entorno real, Demo o Testnet seleccionado.

### Ubicación y ciclo de vida

- Guardar las capturas directamente en `reportDirectory` (`data/informes-mercado/` en local). La biblioteca migra las capturas de la antigua subcarpeta `v2/` y conserva sus identificadores. Si se comparte la raíz, separar con un subdirectorio opaco por perfil.
- Un solo archivo canónico `<UUID>.json` por captura. La UI enseña el símbolo, corte, calidad y nombre exacto seleccionable. Generar el nombre de descarga legible a partir de un alias seguro y fecha UTC, por ejemplo `FFUSDT_2026-05-31T140237Z_<id-corto>.json`. El nombre descargado no se usa para resolver rutas en el servidor.
- Confirmar carpeta y archivo regular sin enlaces simbólicos ni puntos de redirección. Aceptar solo UUID válidos. Escribir temporal exclusivo en la misma carpeta, comprobar cancelación y renombrar atómicamente. No sobrescribir otra captura. Validar tamaño antes de leer, máximo propuesto 16 MiB por informe. Un ID repetido con distinto contenido es conflicto.
- Lista de metadatos ligera `{id, symbol, baseAsset, quoteAsset, asOf, generatedAt, quality, counts, fileName}`. Índice regenerable por perfil. Al inicio o al pulsar Actualizar, comparar nombres y metadatos del disco, incorporar archivos válidos y retirar faltantes. Leer modificados de uno en uno. Un archivo dañado debe mostrar «No se pudo abrir» y permitir borrar solo ese ID con confirmación. Ignorar otros nombres y temporales.
- «Guardar en biblioteca» marcado por defecto. Desmarcado deja un informe temporal descargable. «Guardar ahora» conserva el contenido y el corte exactos aunque hayan pasado minutos. Al abrir uno guardado mostrar «Captura del …» y «Generar actualizado». Nunca cambiar una captura archivada en el sitio.
- «Eliminar» confirma el símbolo y la fecha. «Limpiar» especifica filtro, número y alcance. Si hay más de una página, reunir una lista congelada de IDs antes de pedir confirmación. Enviar lotes de 500 como máximo. Los creados posteriormente sobreviven. No borrar el directorio, caché de precios, robots, informes v1, notas ajenas ni otras cuentas. Si hay fallos parciales mostrar conteo, refrescar y permitir reintentar solo esos IDs.

### Contenido de las descargas

**JSON completo**, formato recomendado para un análisis exhaustivo. Incluir todas las velas de las cinco series, tiempos, unidades, origen, versión, avisos y huecos. Poder reproducir el resumen solo con este archivo. No adjuntar las 14.400 filas crudas de segundos ni suponer que una vela de 15 s permite conocer el orden exacto de sus extremos.

**Markdown**, legible y útil sin depender de la aplicación. Incluir título, corte Chile/UTC, par, última cotización cerrada con antigüedad, tabla de cobertura, resumen por ventana, movimientos destacados y todas las filas en bloques CSV ordenados bajo cada ventana. Ofrecer también «Copiar resumen» sin las filas largas. Limitar los datos copiados al resumen explícitamente seleccionado. Generar las descargas desde la instantánea abierta. Ninguna de las dos necesita volver a consultar Binance.

```text
# FF/USDT · Movimiento de mercado
Corte UTC 2026-05-31T14:02:37Z · Hora en Chile calculada por la aplicación
Origen Binance Spot público · Versión 2 · Datos de ejemplo

Ventana           Velas         Fin UTC     Cambio    Mínimo    Máximo
4 h / 15 s        960 de 960    14:02:30    …         …         …
12 h / 1 min      720 de 720    14:02:00    …         …         …
24 h / 5 min      288 de 288    14:00:00    …         …         …
7 días / 1 h      168 de 168    14:00:00    …         …         …
2 meses / 4 h     366 de 366    12:00:00    …         …         …

## 4 horas · 15 segundos
openTimeUTC,open,high,low,close,baseVolume,quoteVolume,trades,takerBuyBase,takerBuyQuote
2026-05-31T10:02:30Z,100,102,99,101,8,804,23,4,402
```

El ejemplo está abreviado. Cada escala exportada llega hasta su última fila válida. Escapar texto libre y nombres al generar Markdown o CSV. Usar punto decimal en datos y formato `es-CL` en pantalla. Prohibido incluir claves, saldos, identificadores de cuenta, órdenes, P/L, operaciones privadas, rutas absolutas o nombres de perfiles en el archivo público.

**Terminado** cuando se pueda pedir «revisa el último JSON de FF» indicando carpeta y archivo, sin ambigüedad con otra generación ni necesidad de copiar las tablas.

<a id="b05"></a>
## B05 · Pantalla final de la primera entrega

**Editar** `src/App.tsx`, `src/MarketReportsPage.tsx` y `src/market-reports.css`. **Crear** `src/LegacyMarketReports.tsx`, `src/SnapshotView.tsx`, `src/SnapshotChart.tsx`, `src/SnapshotLibrary.tsx`, `src/useSnapshotJob.ts`, `shared/snapshot-summary.ts` y `tests/snapshot-summary.test.ts`. Mantener `src/MarketReportView.tsx` como visor v1. La pestaña principal continúa llamándose **Informes** y usa la estética oscura, tipografía, bordes y acento menta del resto de Spot.

### Estado inicial y resultado de escritorio

```text
Informes                                         [Biblioteca 12] [Anteriores]
Elige un par para ver cómo se está moviendo ahora.

[ Buscar moneda o par    FF / USDT          ▾ ]  [ Generar informe ]
[x] Guardar en la biblioteca                     Binance Spot · Mercado público

FF/USDT                   Corte 10:02:37 Chile · 5 de 5 ventanas completas
Último cierre 101,00 USDT · hace 7 s              [Generar actualizado]

[ 4 h · 15 s ] [ 12 h · 1 min ] [ 24 h · 5 min ] [ 7 d · 1 h ] [ 2 meses · 4 h ]
┌───────────────────────────────────────────────────────────────────────────┐
│ 4 horas     Cambio +… %     Mínimo …     Máximo …     Volumen … USDT     │
│                 Gráfico de velas con ejes de precio y tiempo              │
│                 Barras de volumen alineadas y cursor compartido           │
│ 06:02:30                      Hora de Chile                     10:02:30  │
└───────────────────────────────────────────────────────────────────────────┘
[Ver datos de la vela]   [Ver tabla de 960 velas]   [Restablecer zoom]

Cómo se movió                    Cambio   Mínimo   Máximo   Volumen   Cobertura
4 horas · 15 segundos             …        …        …        …        960/960
12 horas · 1 minuto               …        …        …        …        720/720
24 horas · 5 minutos              …        …        …        …        288/288
7 días · 1 hora                   …        …        …        …        168/168
2 meses · 4 horas                 …        …        …        …        366/366

[Descargar JSON completo] [Descargar Markdown] [Copiar resumen] [Guardar ahora]
Guardado como …json                                         [Copiar nombre]
```

- Al entrar mostrar solo buscador, acción, preferencia y biblioteca reciente. `Guardar ahora` se muestra únicamente para un informe temporal. Los indicadores económicos del encabezado general de la aplicación no condicionan la carga del módulo.
- Buscador accesible con texto libre, lista filtrada, teclado arriba/abajo, Enter, Escape y selección por clic. Mostrar el par completo y cuál está seleccionado. Las sugerencias salen del catálogo. Cambiar el texto no modifica el informe abierto. Al generar otro indicar qué símbolo se está descargando y mantener visible la identidad del resultado anterior.
- En progreso mostrar «FF/USDT · 2 de 5 ventanas · Descargando 24 h» y Cancelar. En pausa «Los robots tienen prioridad. Se reanudará automáticamente». Desactivar doble envío. Si falla conservar el resultado anterior con su fecha, distinguirlo del que falló y ofrecer Reintentar.
- En parcial mostrar ámbar, «Faltan 3 de 960 velas de 15 s», fines reales por escala y huecos visibles en el gráfico. En una serie vacía conservar la pestaña con motivo. Archivo abierto no equivale a dato vivo. Nunca usar «ahora» como etiqueta de un informe guardado sin mostrar su edad.
- Un clic en cualquier fila de la tabla cambia la escala del gráfico sin otra solicitud. Primera pestaña disponible por defecto, preferir micro. Al cambiar de escala reiniciar cursor y zoom. Tabla de velas paginada de 100 filas, filtros de fecha dentro de los límites disponibles, orden y unidades explícitos. Ningún recorte de la descarga.
- En móvil de 360 px, controles apilados, botón a todo el ancho, pestañas deslizable horizontalmente, gráfico de al menos 220 px de alto y selector de vela por toque o teclado. La tabla tiene desplazamiento propio. Sin scroll horizontal en la página. Biblioteca en panel desplegable con botones de abrir y eliminar independientes.
- Mantener `ErrorBoundary`, `Alert`, `StatusMessage`, `displayExactPrice` y variables CSS existentes. Acotar estilos a `.market-reports`. Preferir SVG o canvas con una capa de interacción y tabla accesible. No crear miles de nodos React por movimiento de puntero. Separar huecos con cortes del trazado. Etiquetas y texto además de color.
- «Anteriores» abre solo la biblioteca y el visor v1 con selector de entorno para esos archivos. Conservar lectura, descargas y eliminación confirmada. Quitar el generador viejo del recorrido principal. No hacer peticiones privadas para mostrar la vista pública. Evitar que cambiar de entorno remonte la vista pública por `selectionVersion` en `App.tsx`. Reiniciar si cambia el perfil de aplicación.

### Ejemplo de cableado del cliente

```tsx
// En useSnapshotJob.ts. Conservar la misma intención si solo se perdió la respuesta.
type Intent = { requestId: string, symbol: string, save: boolean }
async function createSnapshotJob(intent: Intent, signal: AbortSignal) {
  const raw = await api<unknown>('/market-snapshots/jobs', intent, 'POST', undefined, signal)
  return decodeJobAccepted(raw) // validar jobId y status en shared/snapshot-api.ts
}

// En SnapshotView.tsx. El cambio de escala solo selecciona datos de la captura.
function ScaleButtons({snapshot, active, select}: {
  snapshot: SnapshotV2
  active: Scale
  select: (key: Scale) => void
}) {
  const labels = {micro:'4 h · 15 s', short:'12 h · 1 min', day:'24 h · 5 min',
    week:'7 días · 1 h', macro:'2 meses · 4 h'} satisfies Record<Scale, string>
  return <div role="group" aria-label="Escala del gráfico">
    {(Object.keys(labels) as Scale[]).map(key => (
      <button type="button" key={key} aria-pressed={active === key} onClick={() => select(key)}>
        {labels[key]}{snapshot.series[key].status !== 'complete' && ' · Incompleta'}
      </button>
    ))}
  </div>
}
```

En el hook crear `crypto.randomUUID()` una vez por clic de generación y conservar el cuerpo de la intención para reintentar. Al cambiar de trabajo guardar el ID vigente en una referencia. Antes de actualizar React comprobar que coincide y que el controlador sigue activo. Mostrar un `role="status"` para el progreso y desactivar confirmaciones duplicadas. Las descargas y el gráfico reciben el mismo objeto `snapshot`.

### Resumen calculado para cada escala

Tomar apertura inicial, último cierre, máximo y mínimo, cambio `100 × (cierre / apertura - 1)`, amplitud `100 × (máximo / mínimo - 1)`, suma de volúmenes, cantidad de trades, proporción de compras agresoras `100 × suma(takerBuyQuote) / suma(quoteVolume)` y peor caída entre cierres desde el mayor cierre anterior incluyendo apertura inicial. Si el denominador es cero mostrar raya. Describir la mayor subida y caída de cierre a cierre con hora y duración del paso. Para 15 s incluir variación más pronunciada en 1, 3 y 5 min mediante cierres contiguos separados por 4, 12 y 20 pasos. No cruzar huecos ni sumar ventanas solapadas. Si faltan barras mostrar solo extremos observados y cobertura, ocultar totales, retornos y récords de la ventana completa.

**Puerta de entrega 1.** El usuario debe poder escribir una moneda nunca operada, obtener cinco vistas, guardar, descargar y limpiar. Ni historial de robots, ni selección de estrategia, ni costos, ni parámetros técnicos son requisito para llegar a ese resultado. Al completar B05 parar y entregar este módulo si esa fue la etapa encargada.

<a id="b06"></a>
## B06 · Casos para aprender de ejemplos concretos

**Implementación disponible para validar.** En Informes, «Marcar caso» usa la vela seleccionada. «Fijar inicio de tramo» permite abarcar más de una vela. La captura debe estar guardada para registrar el caso. Desde una segunda captura guardada del mismo par, «Usar esta captura» completa el seguimiento mediante `POST /api/market-cases/:id/follow-up`. «Casos guardados» conserva el acceso a las notas incluso después de eliminar su captura. El formulario propone un objetivo y stop de 1 % con costos de referencia en 0 %, todos editables. Validar los escenarios B-A y B-B, más el borrado con y sin notas vinculadas. Las pruebas B-A, B-B y de borrado con o sin notas vinculadas se añadieron en `tests/market-cases.test.ts` y se ejecutaron correctamente.

**Crear** `shared/market-features.ts`, `shared/market-case.ts`, `server/market-cases.ts`, `src/MarketCasePanel.tsx` y `tests/market-features.test.ts`. Conectar desde `SnapshotView` mediante «Marcar caso». Usar rutas de sesión por perfil `GET /api/market-cases?captureId=…`, `POST /api/market-cases` y `DELETE /api/market-cases/:id` con los mismos inventarios de B03.

**Flujo.** Seleccionar un tramo del gráfico o una vela. Guardar etiqueta, hora de decisión, inicio del tramo, nota opcional de hasta 1.000 caracteres y referencia al informe. Etiquetas iniciales «rango respetado», «ruptura», «caída y rebote», «siguió cayendo», «rebote tardío», «sin oportunidad» y «por revisar». Un ejemplo de FF puede ser una caída donde el primer rebote perdió impulso y el precio volvió a marcar mínimos. Incluir casos negativos y monedas tranquilas para medir falsas alarmas.

- Mantener las notas en un archivo separado por perfil bajo `cases/`. No modificar el JSON del mercado. Descarga opcional «Exportar caso» con etiqueta, nota e ID. Antes de eliminar una captura con casos vinculados mostrar el número afectado y ofrecer conservar notas huérfanas o eliminarlas explícitamente. La limpieza general conserva notas por defecto.
- Para cada `decisionAt` usar solo velas con `t + stepMs <= decisionAt` en las cinco escalas. Si un informe reciente carece del inicio suficiente para reconstruir el contexto de una decisión anterior, devolver `INSUFFICIENT_WARMUP` o cargar datos previos por separado. Jamás rellenar con el resto de la captura.
- Separar `featuresAtDecision` de `outcome`. El resultado observado después mide a 1, 5, 15, 30 y 60 min el mejor y peor recorrido, cierre, tiempo hasta cada extremo y orden de toque de dos niveles. Faltantes se marcan `pending` o `unavailable`. Una segunda captura puede completar resultados si coincide par, fuente, resolución y período, sin duplicar el evento.
- Clasificar un doble toque dentro de una vela sin orden verificable como `ambiguous`. Resolver con datos más finos solo si cubren el intervalo completo. La apertura que ya cruzó un nivel se evalúa antes que los extremos. No asignar una victoria por conveniencia.
- Identificar un episodio por símbolo, familia, inicio de la señal y versión de la regla. Un mismo desplome en cinco capturas no debe sumar cinco éxitos. Agrupar temporalmente episodios solapados de la misma familia para las estadísticas. Conservar cada observación original para inspección.
- Registrar la hipótesis antes de medirla. Ejemplo «Esperar recuperación desde mínimo local mejora el resultado frente a perseguir toda caída». Comparar contra la regla actual, una alternativa sencilla y la opción sin operar. Documentar fechas y muestras usadas para definir umbrales. Si un caso ya guió un cambio queda en desarrollo, fuera del conjunto final de evaluación.

### Mediciones compartidas con definiciones únicas

| Identificador | Definición |
|---|---|
| `ret(n)` | `100 × (C[t] / C[t-n] - 1)`. Requiere n+1 cierres contiguos. |
| `amplitude` | `100 × (maxHigh / minLow - 1)` en una ventana explícita. |
| `position` | `(últimoCierre - piso) / (techo - piso)`. Puede ser menor que cero o mayor que uno. Si la banda es plana, resultado ausente. |
| `drop(n)` | En n barras, comparar el mínimo de la última con el máximo de su apertura y los altos de las n-1 anteriores. Magnitud positiva `100 × (1 - últimoMínimo / referencia)`. Se conoce al cierre. |
| `bounce` | `100 × (cierre / menorMínimoDesdeElEvento - 1)`. Registrar también el tiempo de ese mínimo. |
| `volumeRatio` | Volumen cotizado de la última barra dividido por la mediana de las 20 anteriores de igual duración, excluyendo la actual. Denominador cero significa sin referencia. |
| `lowerLows` | Dividir las últimas 24 h completas de barras de 5 min en seis grupos consecutivos de 48. Contar cuántos mínimos son menores que el anterior, de 0 a 5. Inverso para `higherHighs`. |
| `costFloorPct` | `100 × ((1 + cEntrada/100) / (1 - cSalida/100) - 1)`. Cada costo suma una sola vez comisiones, spread imputado y deslizamiento del lado correspondiente. |

Versionar estas definiciones. Guardar en cada evaluación los valores de entrada y ventanas utilizadas, junto con los motivos de rechazo. Una medida ausente no se convierte en cero.

<a id="b07"></a>
## B07 · Registro de estrategias y contrato de decisión

**Crear** `shared/strategies/types.ts`, `shared/strategies/registry.ts`, `shared/strategies/guards.ts`, `shared/strategies/parameters.ts` y `tests/strategy-registry.test.ts`. Evitar dependencias de React, almacenamiento, reloj global o gateway dentro de estas funciones.

```ts
export type StrategyId = 'range' | 'flash-rebound' | 'downtrend-rebound'
export type Signal = 'ready' | 'watch' | 'reject' | 'insufficient'
export type Reason = {
  code: string
  label: string
  observed?: number
  threshold?: number
  unit?: '%' | 's' | 'bars' | 'ratio' | 'price'
}
export type EntryRule =
  | {kind:'range', floor:string, ceiling:string, zoneTop:string,
     breakBufferPct:number, rearmAt:string}
  | {kind:'flash-rebound', eventAt:number, low:string, reference:string,
     minReboundPct:number, maxChasePct:number}
  | {kind:'downtrend-rebound', eventAt:number, low:string, reference:string,
     minReboundPct:number, maxChasePct:number, requiredCloses:number}

export type SignalDecision = {
  signal: Signal
  setupFit: number         // 0..1, explicar cada componente
  reasons: Reason[]
  rule?: EntryRule
  decidedAt: number
  validUntil: number
}
export interface ReadContext {
  symbol: string
  at: number
  closed: Record<Scale, readonly Bar[]>
  costFloorPct: number
}
export interface Strategy<P> {
  id: StrategyId
  revision: number
  requiredBars: Partial<Record<Scale, number>>
  parameters(): readonly P[]
  evaluate(input: ReadContext, params: P): SignalDecision
}
```

- Usar un registro discriminado por ID y versión. El ID y `rule.kind` deben coincidir. El resolver valida parámetros antes de invocar una estrategia. Evaluar no genera órdenes. No cargar código ejecutable desde informes, texto del asistente ni archivos CSV.
- Mantener la función pura `evaluate` y un reductor independiente `advance(previous, event, policy)` para el estado de vigilancia. El tiempo viene de `input.at`. El simulador y el servidor llaman a las mismas funciones. Trabajar con cursores crecientes o ventanas acotadas. Evitar filtrar 60 días de datos completos en cada paso de 15 s.
- Estados comunes. `insufficient` si faltan datos o contexto indispensable. `reject` si existe una invalidación. `watch` si encaja el contexto y falta el disparador. `ready` si hay una condición válida para armar la entrada. Una entrada armada puede quedar sin ejecutar.
- Interfaz de motivos en castellano. Ejemplos «El precio salió por debajo de 0,0820», «Sigue marcando mínimos nuevos», «Faltan 12 minutos de datos», «El rebote ya consumió el margen estimado». Mostrar observación, umbral, hora y regla. Prohibir un único texto genérico «La IA dice comprar».
- Para cada familia fijar una versión de parámetros, condiciones obligatorias y conjunto de variantes. Los valores iniciales B08–B11 son propuestas para experimentos de simulación. No usarlos como configuración automática de dinero real sin validación separada.

<a id="b08"></a>
## B08 · Estrategia 1, rango lateral

**Crear** `shared/strategies/range.ts` y `tests/strategy-range.test.ts`. Leer `channelAtCutoff` en `shared/market-analysis.ts`. Reutilizar ideas, conservar la semántica de la versión antigua para sus informes.

### Detección causal en cada cierre de 1 minuto

1. Requerir 255 velas contiguas de 1 min, 288 de 5 min para tendencia y al menos 20 de 15 s para confirmación reciente. Separar 240 minutos de formación y 15 minutos de comprobación. Fijar `floor=min(low)`, `ceiling=max(high)` y `span=ceiling-floor` en la formación.
2. Si `span <= 0`, rechazar. Contar visitas por cierres en el 15 % inferior y 15 % superior del intervalo. Una visita se rearma después de cruzar el punto medio hacia el lado opuesto. Exigir al menos dos visitas a cada extremo. Una permanencia de diez velas cerca del piso cuenta una vez.
3. Exigir `abs(últimoCierreFormación - primeraApertura) / span <= 0,35`. Si hay cuatro o más mínimos descendentes de cinco comparaciones y retorno de 24 h negativo, rechazar el rango en la primera versión. Regla simétrica para máximos ascendentes con retorno positivo. Registrar el veto aunque otra condición ya haya fallado.
4. Comprobar los 15 cierres de validación con los límites congelados. Un cierre por debajo del piso o por encima del techo invalida ese rango. Medir margen de entrada hasta la zona alta `floor + 0,85 × span`. Exigir recorrido bruto mayor que `costFloorPct + 0,30` puntos porcentuales desde el máximo precio de entrada admitido. Si falta margen marcar `COST_EXCEEDS_ROOM`.
5. Zona de entrada `[floor, floor + zoneFraction × span]`. Si el último precio está dentro, el mínimo no sigue descendiendo en los dos últimos cierres de 15 s y el último cierre de 15 s supera al anterior, `ready`. En el interior fuera de zona, `watch`. Fuera de banda, `reject`. El BUY que se arma es trailing. La recuperación previa no cuenta como el trailing que exige Binance después de enviar.
6. `setupFit` es el promedio de cuatro términos entre 0 y 1. Usar `min(1, min(visitasPiso, visitasTecho)/4)`, `clamp01(1-drift/0,35)`, `clamp01(1-abs(position-0,1)/0,5)` y `clamp01((margenBrutoPct-costFloorPct)/2)`. Los vetos son independientes de la puntuación.

### Condiciones de ejecución y finalización

- Congelar piso, techo, zona, punto medio, hora y versión al armar la sesión. No desplazar el piso junto con la caída. Vigencia de propuesta antes de confirmar, 60 s. Vigencia máxima propuesta de la sesión ya aceptada, 60 min. El motor vuelve a comprobar la formación al renovar. Renovar requiere otra revisión cuando se agotó la sesión.
- Antes de enviar BUY se exige seguir en zona. Una vez enviado, la recuperación que dispara el trailing puede superar la zona de entrada. Condiciones de invalidación de un BUY pendiente, primer precio observado fuera del límite duro `floor × (1 - bufferPct/100)` o `ceiling × (1 + bufferPct/100)`, primer cierre de 1 min fuera de la banda, pérdida de datos según B14, tiempo excedido o detención manual. Se solicita cancelar y se reconcilia el resultado. Una cancelación no es instantánea ni garantiza evitar un fill.
- Con una posición ya comprada, impedir reentradas y conservar SELL, stop y tramos. La ruptura no implica liquidación automática. Con repetición activa, tras vender exigir que se cumpla la espera y que el precio haya vuelto a pasar por el punto medio desde la entrada anterior antes de reevaluar la zona baja.
- La zona alta es referencia para estimar recorrido. El motor actual usa salida `stop` o `trailing` con protección por tramos. No presentar una venta límite exacta en el techo hasta implementar y simular ese tipo de salida explícitamente.

**Ejemplo numérico de fixture.** Piso 100, techo 104, fracción de entrada 0,20, zona hasta 100,80, punto medio 102, referencia de recorrido 103,40. Con buffer de 0,20 % los límites duros son 99,80 y 104,208. Un precio 103 dentro del rango da espera. Un cierre de un minuto a 99,95 invalida aunque no traspase el límite duro. Dos visitas a cada extremo y todos los demás criterios se simulan por separado.

**Variantes iniciales.** `zoneFraction=[0.15,0.20]`, `entryTrailingPercent=[0.3,0.5]`, `exitPercent=[0.8,1.2]`. Ocho combinaciones. Fijar `breakBufferPct=0.2`, espera de 5 min, un máximo de dos compras si se habilita repetición. Para el primer ensayo comparar con una compra única como referencia separada. No abrir posiciones simultáneas del mismo ciclo.

<a id="b09"></a>
## B09 · Estrategias 2 y 3, caídas y rebotes

**Crear** `shared/strategies/drop-event.ts`, `shared/strategies/flash-rebound.ts`, `shared/strategies/downtrend-rebound.ts`, `tests/strategy-flash.test.ts` y `tests/strategy-downtrend.test.ts`. Leer `shared/entry-strategies.ts`, `shared/near-low.ts`, `tests/drop-activation.test.ts` y `tests/loop-window.test.ts` para distinguir las reglas ya disponibles.

### 2. Caída rápida

- Evaluar cada 15 s. Requerir 21 barras micro continuas y 48 barras de 5 min para contexto. Reglas iniciales `drop(4) >= 2` o `drop(12) >= 3` en porcentaje. Si coinciden usar la de mayor exceso relativo y conservar las dos razones. Exigir `volumeRatio >= 1,5` al detectar. El volumen es un filtro experimental, nunca una garantía.
- Congelar la referencia y la hora del cierre que detecta la caída. Registrar el mínimo y actualizarlo mientras dure la espera. Exigir como mínimo una vela posterior al evento. Reiniciar la confirmación si aparece un mínimo nuevo. Expirar a los 180 s desde la primera señal, sin prolongar al caer de nuevo.
- Exigir que una vela posterior cierre por encima del cierre previo, sin nuevo mínimo y con recuperación igual o superior a `minReboundPct`. Abandonar si `bounce > maxChasePct`, si el mínimo cae otro 1,5 % respecto al mínimo inicial o si el margen hasta la referencia no supera costo más 0,30 puntos. Una mecha con recuperación completa en la misma vela puede quedar sin oportunidad.
- `setupFit` es la media de `clamp01(drop/umbral/2)`, `clamp01(volumeRatio/3)`, `clamp01(bounce/minReboundPct)` y `clamp01((margenPct-costFloorPct)/2)`. Conservar los vetos.
- Propuesta vigente hasta el primero entre el final del evento y 15 s desde la decisión. Para pasar a motor exigir precio fresco y misma señal. Tras armar, un nuevo mínimo por debajo del mínimo confirmado invalida el BUY pendiente. Una sola compra por episodio. Esperar que la caída deje de cumplir la regla y al menos 30 min desde el evento anterior antes de contar otro episodio independiente.
- Variantes `minReboundPct=[0.4,0.7]`, `entryTrailingPercent=[0.2,0.4]`, `exitPercent=[0.8,1.2]`, `maxChasePct=1.5`. Ocho combinaciones. Si una combinación no deja margen tras el trailing, descartarla antes de simular.

### 3. Rebote dentro de tendencia bajista

- Requerir 288 barras de 5 min, 60 de 1 min y 20 de 15 s. Evaluar cada minuto. Exigir `lowerLows >= 4` y retorno negativo de 24 h según B06. La tendencia por sí sola permite clasificar, nunca dispara la compra.
- Detectar una caída adicional `drop(15) >= 3` sobre velas de 1 min. Congelar referencia y mínimo inicial. Desde el último mínimo exigir 3 o 5 cierres completos sin mínimos nuevos y dos cierres consecutivos crecientes. Un mínimo nuevo reinicia la cuenta. Invalidar si rompe el mínimo inicial en un 1,5 % adicional. Expirar tras 15 min de espera desde el disparo original.
- Exigir `bounce >= minReboundPct` y `bounce <= 2`. Estimar una resistencia con el máximo de las 15 velas de 1 min inmediatamente anteriores al evento. Descartar si hasta esa referencia queda menos que costo más 0,50 puntos una vez considerado el trailing. Si aparece otra caída rápida activa, priorizar esperar estabilización y explicar la coincidencia. No emitir dos propuestas activables para el mismo evento.
- `setupFit` es la media de `lowerLows/5`, `clamp01(cierresSinMínimo/5)`, `clamp01(bounce/minReboundPct)` y `clamp01((margenPct-costFloorPct)/2)`. Propuesta por 30 s, una compra por episodio. Tras pérdida exigir 30 min de pausa y un episodio nuevo. Una sesión de repetición debe finalizar tras dos pérdidas consecutivas, aunque haya capital.
- Variantes `requiredCloses=[3,5]`, `minReboundPct=[0.8,1.2]`, `entryTrailingPercent=[0.3,0.5]`, `exitPercent=1.3`. Ocho combinaciones.

### Configuración común y casos de rechazo

Usar `exitMode='stop'` inicial con un perfil de protección simulado y reproducible. Para el experimento base, primer tramo al +1,00 % con stop de ganancia bruta +0,25 %, segundo al +1,80 % con trailing de 0,60 %. Validar viabilidad, cobertura de costos y filtros del par. Un stop fijo de pérdida sin ningún mecanismo de salida positiva no puede evaluarse como toma de ganancias. Si no hay perfil aplicable a la configuración real, exigir mapear y volver a simular el perfil elegido antes de habilitar Play. Toda comparación debe declarar el perfil utilizado.

La primera versión de ambas estrategias usa recuperación confirmada **antes** de enviar la orden trailing y después exige su propio movimiento desde que la orden queda en seguimiento. Registrar por separado mínimo del episodio, precio de confirmación, referencia real de la orden y ejecución. Ejemplo de prueba, mínimo 100, confirmación a 100,70 y trailing de 0,40 %. Si la referencia posterior permanece en 100,70, el umbral idealizado es 101,1028 antes del ajuste de filtros. No simular compra a 100 ni a 100,40. Consultar [semántica de trailing de Binance](https://developers.binance.com/en/docs/products/spot/faqs/trailing-stop-faq).

**Terminado** cuando los fixtures de rango, caída y tendencia distingan un desencadenante, una entrada armable, una señal vencida, una invalidación y datos insuficientes, sin tocar ninguna orden.

<a id="b10"></a>
## B10 · Probar configuraciones automáticamente

El estudio usa bloques de descarga y reproducción de 3 h. La posición y los indicadores continúan entre bloques de descarga dentro de cada etapa. La simulación compara dos recorridos intravela por escenario y utiliza un patrimonio inicial de dos montos de referencia con tamaño fijo por entrada. Una repetición del estudio se puede iniciar con otro corte UTC desde «Preparar evidencia». El detalle indica cuándo ambos períodos se solapan. Las pruebas de estas fichas quedaron escritas y pendientes de ejecución.

**Crear** `shared/strategies/research-plan.ts`, `shared/strategies/metrics.ts`, `server/strategy-replay.ts`, `server/strategy-research.ts`, `server/strategy-evidence.ts` y `tests/strategy-research.test.ts`. Leer `server/backtest.ts`, `server/backtest-optimization.ts`, `server/backtest-history-cache.ts`, `shared/backtest-work.ts` y `tests/backtest-parity.test.ts`. Mantener la optimización manual y sus contratos.

### Tres niveles de evidencia

1. **Lectura actual.** Una captura de B05 permite describir el entorno y detectar señales. Cuatro horas de microdatos no demuestran una ventaja repetible. Una vela de 4 h no permite reconstruir en qué segundo se activó un stop.
2. **Estudio histórico.** Proceso explícito iniciado por el usuario, independiente de abrir el informe. Acumular series detalladas entre capturas o descargar intervalos de investigación faltantes con el presupuesto y controles de B02. Elegir un período que tenga datos suficientes. No reemplazar 1 s con 1 h. Si faltan datos comunicar exactamente qué falta y ofrecer «Preparar evidencia».
3. **Paridad operativa.** Para una propuesta apta para Play exigir reproducción con datos de 1 s en intervalos de ejecución, reglas exactas de la configuración, validación temporal y ensayos B15. Si solo existe preselección aproximada, mostrar «Experimental». No generar una propuesta activable.

### Diseño inicial del experimento

- Usar los últimos 28 días completos UTC anteriores al día de evaluación como ventana propuesta, más el calentamiento necesario para cada indicador. Incluir fines de semana. Grupos ordenados sin mezclar aleatoriamente. Días 1–14 para ajuste, 15–21 para selección y 22–28 para verificación final. Si se cambia el período, registrar el rango exacto y los cortes. Hacer al menos una repetición del experimento con corte posterior para estudiar estabilidad.
- Mantener candidatos y filtros congelados antes de evaluar el último grupo. Elegir **una** configuración por familia y símbolo con ajuste y selección. Si falla la verificación, descartar esa propuesta. No buscar una segunda en ese mismo grupo. Si se cambian umbrales después de ver el resultado, documentar una nueva versión y reservar otro período todavía sin usar.
- Utilizar datos anteriores a cada corte solo para calentar indicadores. No trasladar compras entre bloques de evaluación. Mantener continuidad dentro de cada bloque, incluidas posiciones abiertas de un día al siguiente. No admitir entradas durante los últimos 60 minutos de cada bloque, ni eventos cuyo horizonte de observación posterior cruce el corte. Si queda una posición abierta al final, valorar a mercado con costo de salida y registrar por separado. No computarla como operación cerrada o ganadora.
- Generar los ocho candidatos de cada familia en orden determinista. Validar y eliminar duplicados después de aplicar precisión y filtros. Incluir las referencias B06/B08 aparte. Rechazar candidatos que dependan de parámetros ignorados. No variar capital para optimizar porcentajes.
- Presupuesto por unidad de trabajo `min(MAX_OPTIMIZATION_SAMPLES, límiteConfigurado)`. Estimar barras de contexto, simulación por combinación y calentamiento. Rechazar o trocear explícitamente, nunca saltarse el límite mediante `exportOnly`. Descargar cada tramo una sola vez, con intervalos de hasta 12 h para la caché de 1 s. Liberar memoria entre bloques, pausar en trabajo prioritario y permitir cancelar. No retener todas las velas de todas las monedas en memoria.
- Un mes de detalle por segundo tiene millones de observaciones. Mostrar estimación de páginas, muestras, espacio y cobertura antes de descargar. No disparar dicha descarga al generar un informe, al abrir un detalle o al escanear todas. Conservar la evidencia de cada versión y reutilizarla si se mantienen condiciones y huella de datos.

### Reproducción y métricas

1. Recorrer barras ordenadas. El evento de cierre de `[t, t+paso)` es observable en `t+paso`. Decidir a partir de la última información disponible de cada escala. La simulación de una orden comienza con un evento elegible posterior a su envío simulado. Nunca llenar al mínimo anterior a la decisión. Aplicar latencia declarada, filtros, tamaño mínimo, máximos de compras, pausas, activación, cancelación, comisiones y cambios de tramo.
2. `simulateBacktestDay` aproxima un recorrido intravela y reinicia ciertas variables por tramo. Para estrategias nuevas extraer funciones de transición comunes y admitir un estado de continuación entre trozos. No invocar la función antigua con barras gruesas y presentar el resultado como precisión de un segundo. Hasta B15, usar solo modo de investigación, claramente etiquetado.
3. Si dos resultados dependen del orden interno de una vela de 1 s, guardar la incertidumbre. Calcular escenario conservador con el desenlace desfavorable admisible y escenario favorable solo como sensibilidad. Reportar proporción ambigua. Una operación ambigua no incrementa el recuento de éxitos inequívocos. Si la elegibilidad depende de elegir el mejor orden, rechazar.
4. Calcular rendimiento neto por operación completa, con el mismo convenio del optimizador. El ejemplo supone que el costo ya incluye los componentes que no se modelaron en el precio ejecutado.

```ts
export function netPct(buy: number, sell: number, buyCostPct: number, sellCostPct: number) {
  if (![buy, sell, buyCostPct, sellCostPct].every(Number.isFinite) ||
      buy <= 0 || sell <= 0 || buyCostPct < 0 || sellCostPct < 0 ||
      buyCostPct >= 100 || sellCostPct >= 100) throw new Error('Costos o precios inválidos')
  return 100 * (sell * (1 - sellCostPct / 100) / (buy * (1 + buyCostPct / 100)) - 1)
}
```

5. Registrar por bloque operaciones cerradas, abiertas, pérdidas, neutros, ganadoras, tasa de acierto, media y mediana netas por operación, peor operación, mayor racha negativa, días con entradas, días positivos, episodios distintos, operaciones ambiguas y exposición temporal. Capital inicial normalizado, monto fijo de referencia, sin apalancamiento. Para caída máxima de patrimonio usar máximo acumulado de la curva incluyendo valor neto de posiciones abiertas. Guardar la magnitud positiva en porcentaje. No mezclar caída de una sola operación con caída del patrimonio.
6. Modelo inicial editable en ajustes de investigación. Como simulación ilustrativa usar un costo total de 0,10 % por lado, explicitando que es un supuesto. Repetir con costo multiplicado por 1,5 y con 1 segundo adicional de demora. No restar el mismo deslizamiento dos veces. Si el tamaño de orden cambia sustancialmente el impacto o los filtros, repetir la simulación con ese monto.
7. En ajuste exigir al menos 20 episodios cerrados independientes y expectativa media neta positiva. En selección exigir al menos 10 y resultado medio positivo después de costos. Entre candidatos que pasan, ordenar por mayor media neta del escenario adverso de selección, luego menor caída máxima, más cierres independientes y finalmente ID estable. Ejemplo de ID `range-v1-z20-buy050-stop120`. Sin candidato admisible devolver el motivo.
8. Guardar `EvidenceRecord` con ID, símbolo, familia, versiones de estrategia, parámetros y simulador, firma normalizada de configuración y protección, período, costos, filtros, cobertura, procedencia, referencia de capital, métricas de cada bloque y fecha de generación. La huella de investigación contiene parámetros **relativos**. Los precios absolutos de un rango histórico se recalculan en ese instante. La propuesta de ejecución sí fija precios concretos. Si cambian código de reglas, datos, filtro o supuestos, conservar evidencia anterior como histórica e invalidar su uso operativo.

**Terminado** cuando se pueda reproducir la misma elección con los mismos insumos, alterar los datos posteriores al corte sin cambiar la decisión anterior y fallar la verificación sin seleccionar otro candidato en ese bloque.

<a id="b11"></a>
## B11 · Puntuación explicable y propuesta individual

**Crear** `shared/strategies/score.ts`, `shared/opportunities.ts`, `server/opportunity-evaluator.ts`, `server/routes/opportunities.ts`, `src/OpportunityDetail.tsx`, `src/StrategyComparison.tsx` y `tests/strategy-score.test.ts`. Conectar desde el informe con «Comparar robots». Compartir el trabajo con B12. Las funciones de puntuar nunca modifican el motor.

**Límite B11/B12.** Implementar en B11 las rutas de trabajo de la tabla B12 para `snapshot` y `research` de una sola moneda, incluido el cálculo de presupuesto. Crear en esta ficha el esqueleto de `server/opportunity-jobs.ts`. En B12 extenderlo con `list`, `all` e investigación de varias monedas. Mantener un único contrato y un solo registro por método y ruta.

### Reglas previas y prioridad

Aplicar en orden y conservar **todos** los motivos. Si hay rechazo determinista aunque falten métricas, mostrar el motivo de rechazo y las métricas faltantes. Mostrar «Sin puntuación» en vez de convertir datos faltantes en un 0 de calidad.

| Situación | Resultado | Play |
|---|---|---|
| Banda rota, señal definitivamente vencida, caída sin freno que ya invalidó el evento, par incompatible con la estrategia o margen insuficiente | Descartar esta señal | Bloqueado |
| Cobertura requerida incompleta, reloj incierto, histórico insuficiente, evidencia ausente, versión o costos desactualizados | Datos insuficientes o actualizar | Bloqueado |
| Contexto válido, falta disparador, señal en espera de nuevo cierre o calidad intermedia | Esperar | Bloqueado |
| Criterios válidos, condición lista, evaluación robusta y precio reciente | Candidata para revisar | Requiere B14–B16 |

Mostrar la compatibilidad descriptiva `100 × setupFit` por separado cuando falte evidencia. La **puntuación final** solo aparece tras comprobar la evidencia. Nunca rotular como porcentaje de probabilidad de ganancia.

### Fórmula inicial v1 para experimentación

Usar datos del bloque de verificación conservador para las variables de resultado. `stressMean` es la menor media neta entre costo aumentado y demora adicional. `positiveDays` y `activeDays` cuentan días de cierre con resultado neto conocido. `independent` cuenta episodios cerrados distintos. `maxDrawdown` se expresa como magnitud positiva. Los pesos y límites se versionan en un solo módulo.

```ts
type ScoreInput = {
  fit: number
  netMean: number
  stressMean: number
  maxDrawdown: number
  activeDays: number
  positiveDays: number
  independent: number
}
const clamp01 = (x: number) => Math.min(1, Math.max(0, x))

export function scoreV1(m: ScoreInput) {
  if (!Object.values(m).every(Number.isFinite) || m.activeDays <= 0 ||
      m.positiveDays < 0 || m.positiveDays > m.activeDays || m.maxDrawdown < 0 ||
      m.independent <= 0 || m.fit < 0 || m.fit > 1) return null
  const parts = {
    currentFit: 30 * m.fit,
    netEdge: 20 * clamp01(m.netMean / 0.5),
    stressed: 15 * clamp01(m.stressMean / 0.3),
    risk: 15 * clamp01(1 - m.maxDrawdown / 5),
    stability: 10 * m.positiveDays / m.activeDays,
    evidence: 10 * clamp01(m.independent / 30)
  }
  return {parts, score: Math.round(Object.values(parts).reduce((a, b) => a + b, 0))}
}
```

- Antes de usar la puntuación final, exigir al menos 10 episodios independientes cerrados en verificación y tres días con cierres. Si no hay suficiente muestra, el estado se mantiene en «Datos insuficientes», incluso si las pocas operaciones fueron ganadoras.
- Veto si media neta conservadora o media con estrés ≤ 0, caída máxima ≥ 5 %, más del 10 % de operaciones ambiguas, posición sin resolver que cambia el veredicto, cotización desactualizada, filtros incumplidos o una regla de seguridad activa. Si faltan métricas no evaluar su comparación aritmética.
- Con evidencia suficiente y sin veto, ≥ 75 puntos y `ready` significa «Candidata». Entre 55 y 74, «Esperar». Menos de 55, «Descartar». Si solo falta el disparador y da ≥ 75 mostrar «Esperar señal». Un puntaje alto nunca supera un veto. Los límites son parámetros de versión y deben calibrarse con casos nuevos antes de usarlos para decidir.
- Ejemplo de control. `fit=0.8`, `netMean=0.4`, `stressMean=0.2`, `maxDrawdown=2`, `positiveDays=4`, `activeDays=5`, `independent=24` producen `24 + 16 + 10 + 9 + 8 + 8 = 75`. El mismo ejemplo con banda rota sigue descartado.
- Propuesta válida hasta `min(decidedAt + TTL de la familia, fin del episodio, fin de la sesión aplicable)`. Descontar tiempo transcurrido desde el corte de mercado, no desde que se dibuja la pantalla. Al vencer cambiar a «Actualizar señal». Si faltan comprobaciones de cuenta, mostrar «Revisar cuenta» en el paso de ejecución.
- La evidencia permanece asociada a su corte temporal. Propuesta inicial de vigencia de investigación, hasta el siguiente cierre diario UTC más un máximo de 24 h de gracia, si las versiones siguen idénticas. Pasado ese plazo mostrar «Evidencia anterior». Al renovar, mantener un registro de ventanas reutilizadas y no contarlas como ensayos independientes.

### Interfaz de una moneda

```text
FF/USDT · Comparar robots                 Corte …   [Actualizar señal]
Estrategia             Encaje hoy     Puntos    Estado           Motivo principal
Rango lateral            80/100       75/100    Candidata        Cerca del piso
Caída rápida             68/100           —     Sin evidencia    4 de 10 episodios
Rebote bajista           32/100           —     Descartar        Nuevo mínimo

Rango lateral · Señal vigente durante … s
Por qué encaja         Qué lo invalida            Riesgo observado
2 visitas por lado     Cierre fuera del rango    Caída máxima … %
Precio en zona baja    Límite duro inferior …    Peor racha …
[Ver cálculo] [Ver configuración] [Ver simulación] [Revisar monto y Play]
```

Datos ficticios para maquetar. «Ver cálculo» enseña las seis contribuciones, vetos, número de casos, fechas y desglose ajuste/selección/verificación. «Ver configuración» identifica BUY, salida, tramos, condiciones de espera, pausa y expiración. Ocultar acción de ejecución hasta B16. Si ninguna familia califica, explicar en lenguaje sencillo qué falta para reconsiderar. Una captura guardada se puede estudiar «a la fecha del informe». Para operar hay que generar una señal actual con evidencia autorizada y vigente.

<a id="b12"></a>
## B12 · Explorador para una lista o todas las monedas

La primera versión reserva hasta 900 páginas de velas finas por exploración, además de la preselección y la actualización de las candidatas. Cuando se agota el cupo se conservan los pares pendientes en la tabla con el motivo. Al continuar después de un reinicio se recuperan los símbolos terminados. Si el proceso se interrumpió dentro del estudio de un símbolo, ese símbolo se reproduce de nuevo y reutiliza los tramos históricos que sigan en caché.

**Crear** `shared/opportunity-list.ts`, `src/OpportunitiesPage.tsx`, `src/OpportunityTable.tsx`, `tests/opportunity-jobs.test.ts` y `tests/opportunity-ranking.test.ts`. **Editar** `server/opportunity-jobs.ts`, `src/App.tsx` y la API de B11. Entrada como subpestaña «Explorar oportunidades» dentro de Informes. Compartir `OpportunityDetail` con B11.

### Trabajo unificado

| Ruta | Comportamiento |
|---|---|
| `POST /api/opportunities/jobs` | 202. `{requestId, mode:'snapshot'|'list'|'all'|'research', snapshotId?, symbols?, strategyIds, researchProfileId?}` con unión estricta por modo. |
| `GET /api/opportunities/jobs/:id` | Progreso, estado de la cola, motivo de pausa, procesados, pendientes, descartados, fallidos, cobertura y resumen de las diez candidatas. |
| `GET /api/opportunities/jobs/:id/results` | Filtros, cursor y límite. Incluye fallos y razones aun cuando no haya diez opciones. |
| `GET /api/opportunities/jobs/:id/results/:resultId` | Evidencia y configuración de la evaluación, sin autorización para operar. |
| `POST /api/opportunities/jobs/:id/cancel` | Detiene el resto y conserva los resultados terminados marcados como parciales. |
| `POST /api/opportunities/jobs/:id/results/:resultId/refresh` | Nueva evaluación del símbolo actual con ID y vencimiento nuevos. Sin efecto sobre órdenes. |

`snapshot` acepta un ID archivado o temporal que siga disponible. `list` recibe símbolos ya resueltos. `all` toma el catálogo Spot USDT compatible en servidor. `research` exige símbolos, perfil de prueba y una estimación previa aceptada, con coste en páginas y muestras. Exponer `POST /api/opportunities/estimate` para la estimación sin iniciar el trabajo. Son rutas nuevas, aplicar registro, sesión e inventarios de B03. Para gestionar los perfiles de investigación iniciales usar plantillas versionadas en servidor con identificadores fijos, sin aceptar funciones o código del cliente.

### Del listado al ranking

1. Permitir pegar texto, cargar `.txt` o CSV de una columna `symbol` y elegir «Todos los pares Spot USDT». Aceptar espacios, comas, punto y coma y saltos de línea. Normalizar abreviaturas, eliminar repetidos conservando orden, identificar fila inválida. Mostrar vista previa y cantidad aceptada. Límite inicial de 500 elementos por lista y archivo de 256 KiB. «Todas» pagina internamente el catálogo, sin cortar las primeras 500. Un listado explícito de 50 o 100 debe ser válido. No cambiar `MAX_OPTIMIZATION_SYMBOLS` del optimizador clásico.
2. Estimar trabajo antes de iniciar. Congelar el universo de símbolos y versión del registro. Para cada par indicar «evaluado», «sin evidencia», «no elegible», «sin datos» o «error». Nunca excluir silenciosamente una moneda. Procesar una a una. Comprobar cancelación y prioridad entre símbolos. Reutilizar evidencia previa. No generar un archivo permanente por símbolo salvo petición expresa de guardar su informe.
3. Paso económico de preselección por par, estado del catálogo y velas de 5 min/1 min para vetos demostrables y disponibilidad de evidencia. Si una familia puede seguir vigente, cargar los datos finos requeridos. Un filtro de rango no puede descartar por sí solo un rebote rápido. Si se usa un subconjunto por presupuesto, anunciar «Exploración parcial» y sus exclusiones. Número de procesados y número de evaluados con detalle deben distinguirse.
4. Calcular todas las familias aplicables. Conservar la mejor elegible por símbolo y mostrar las restantes en el detalle. Orden por puntuación descendente, menor caída máxima, mayor muestra independiente y símbolo ascendente. Seleccionar como máximo diez **símbolos distintos**. Mostrar «0 candidatas» si procede. Tener una tabla aparte de espera, descartes, falta de evidencia y fallos.
5. El análisis de todas puede durar más que una señal. Conservar el corte de cada moneda, edad y estado. Al cerrar la pasada refrescar en orden las candidatas provisionales, reutilizando bloques completos y consultando solo datos faltantes. Las vencidas dejan de ser activables. Separar «Mejor encaje observado en la pasada» de «Señales vigentes ahora». No prometer una foto simultánea de todo el mercado. Si el presupuesto impide refrescar, mostrar «Pendiente de actualización».
6. Una tarea por perfil ejecutándose. Colas limitadas, unidades pequeñas y turnos compartidos para no monopolizar `BacktestWorkQueue`. Trabajo suspendido durante prioridad de trading y al llegar a límites. Un error en FF permite continuar con la siguiente. Fallos de cuota compartida pausan el conjunto. Guardar en disco por perfil solo resumen, cursores y referencias a evidencia, con caducidad explícita de resultados de 24 h. Tras reinicio marcar «Interrumpida», ofrecer continuar manualmente y recalcular edades. Reanudar no activa robots.
7. Prohibido pedir 14.400 segundos a cada símbolo en un bucle paralelo sin presupuesto. En frío 100 informes completos requerirían unas 1.900 solicitudes de velas más servicios auxiliares. Informar el coste real del modo elegido. No iniciar un estudio histórico masivo implícitamente para llenar la tabla.

```text
Informes    [Por moneda] [Explorar oportunidades]
(•) Mi lista   ( ) Todos los pares Spot USDT         [Cargar archivo]
[ FF, SOL, BTC, …                                                   ]
100 pares válidos · 2 repetidos · 1 inválido           [Ver problemas]
[x] Rango   [x] Caída rápida   [x] Rebote bajista       [Analizar]

37 de 100 revisadas · 3 candidatas · 6 sin evidencia       [Cancelar]
[Ahora] [En espera] [Descartadas] [Sin datos] [Errores]

Par       Estrategia     Puntos   Muestra   Caída máx.   Edad    Acción
…         Rango           81       26         1,9 %        8 s    Ver propuesta
…         Rebote          78       18         2,4 %       47 s    Actualizar
```

**Puerta de entrega 2.** Es posible comparar una sola moneda y una lista, ver toda la evidencia y entender la abstención. La ausencia de diez buenas opciones no se rellena con apuestas de menor calidad. No existe Play masivo.

<a id="b13"></a>
## B13 · Familias de robot, parámetros y compatibilidad

**Objetivo de producto.** Ofrecer al usuario formularios sencillos para «Programado o inmediato», «Repetición», «Rango», «Caída rápida» y «Rebote bajista». Internamente separar la familia, el modo de repetición y la protección. Por ejemplo un rango puede ejecutar una sola compra o repetir dentro de la misma banda. Reutilizar el motor y las pantallas de seguimiento.

### Separación de responsabilidades

| Concepto | Dónde vive | Regla |
|---|---|---|
| Plantilla elegida en pantalla | `src/RobotForm.tsx` y nuevo `src/StrategyFields.tsx` | Decide los campos visibles. Al cambiar de familia limpiar campos incompatibles y avisar de cambios sin guardar. |
| Reglas persistentes | `BotConfig.marketStrategy?` en `shared/types.ts` | Configuración tipada, versionada y validada en servidor. Ausencia conserva el camino actual. |
| Modo de ejecución | `loop`, `scheduledLocal` y campos de repetición existentes | El nuevo tipo de estrategia no sustituye `RobotKind` ni `EntryStrategy='main'|'pursuit'|'pullback'`. |
| Protección | `exitMode`, `exitPercent` y `stopProtection` | Reusar los tramos y sus validadores, no inventar un segundo motor de venta. |
| Autorización de arranque | Propuesta y operación de activación aceptada por servidor | Identifica versión de preset, perfil, entorno, monto, evidencia y límites aprobados. No es parte editable del CSV. |
| Estado en vivo | `Bot.marketStrategyState?` | Evoluciona por ejecución. Guardar lo necesario para recuperar después de reiniciar. |

**Crear** `shared/strategies/config.ts` con unión discriminada de Zod y tipo inferido. Añadir el campo opcional en el esquema estricto de `server/rules.ts` antes de las transformaciones que eliminan opciones. Validar sobre el cuerpo recibido que una combinación incompatible se rechaza explícitamente, incluso si una transformación habitual la quitaría.

```ts
import Decimal from 'decimal.js'
import { z } from 'zod'

const price = z.string().regex(/^(?:0|[1-9]\d*)(?:\.\d+)?$/)
  .refine(x => Number.isFinite(Number(x)) && Number(x) > 0)
const percent = z.number().finite().gt(0).lt(100)
const common = {
  version: z.literal(1),
  maxPendingSeconds: z.number().int().min(5).max(3600),
  sessionMinutes: z.number().int().min(1).max(1440)
}
export const marketStrategySchema = z.discriminatedUnion('kind', [
  z.object({
    ...common, kind: z.literal('range'), floor: price, ceiling: price,
    zoneFraction: z.number().gt(0).lt(0.5), breakBufferPct: percent
  }).strict(),
  z.object({
    ...common, kind: z.literal('flash-rebound'),
    minReboundPct: percent, maxChasePct: percent
  }).strict(),
  z.object({
    ...common, kind: z.literal('downtrend-rebound'),
    minReboundPct: percent, maxChasePct: percent,
    requiredCloses: z.number().int().min(2).max(30)
  }).strict()
]).superRefine((s, ctx) => {
  if (s.kind === 'range' && new Decimal(s.floor).gte(s.ceiling))
    ctx.addIssue({code:'custom', path:['ceiling'], message:'El techo debe superar al piso'})
  if (s.kind !== 'range' && s.minReboundPct >= s.maxChasePct)
    ctx.addIssue({code:'custom', path:['maxChasePct'], message:'El límite de persecución debe superar al rebote mínimo'})
})
export type MarketStrategyConfig = z.infer<typeof marketStrategySchema>
```

Al extender `shared/types.ts` usar `import type` para evitar circularidad. Precios y porcentajes deben respetar además las reglas de mercado centralizadas.

### Configuración derivada y límites iniciales

- Entrada base obligatoria `entryTrailingPercent`. Salida base `exitMode='stop'` y `exitPercent` con `sellPercent=100`, `partialConfirmed=false`. `activationMode='none'`, `activationValue=0`, `reservePercent=0`. Capital fijo introducido por el usuario. No inventar saldo, capital de respaldo, perfil de tramos ni credenciales.
- Propuesta inicial de plazos para simular. Rango, BUY pendiente 120 s y sesión de 60 min. Caída rápida, pendiente 30 s y sesión de 5 min. Rebote bajista, pendiente 60 s y sesión de 30 min. El plazo de sesión limita nuevas entradas. El fin del evento de rebote puede acortar el plazo del BUY. Configurar idénticos valores en replay y motor.
- Solo entradas inmediatas para la primera versión de estas tres familias. Sin `scheduledLocal`, `afterSale`, `startDelaySeconds`, espera de mínimo antigua, `pursuit`, `pursuitOnly`, `pullback`, segunda oportunidad, cancelaciones relativas al open o vías de disparo duplicadas. Validar `afterSalePositionId` y `afterSaleExternal` en el envoltorio del preset. Rechazar campos inactivos con mensaje específico. El programado clásico y la repetición clásica siguen funcionando.
- Rango admite compras únicas o repetición acotada. En la primera entrega operativa los dos rebotes utilizan compra única por evento. El enfriamiento posterior cruza sesiones para impedir relanzar el mismo episodio. Para habilitar repetición en rebotes exigir la regla de racha y la reevaluación de B09. Toda repetición nueva requiere `loopMaxBuys`, `loopBuyWaitMinutes` y `loopMaxLossPercent` positivos y mostrados al usuario. Validar la combinación elegida con evidencia de ese mismo modo. Nunca convertir automáticamente una compra única en repetición.
- Resolver la protección efectiva con la misma precedencia de perfil por moneda y perfil general que usa `Engine.createRun`. Si cambia el perfil entre simulación, revisión y ejecución, invalidar la propuesta. Los tramos se validan con `shared/stop-protection.ts` y `stopProtectionProfileSchema`. Respetar UUID, estructura y número de posiciones, incluidas vacías. Una simulación con tramos hipotéticos no crea perfiles reales en segundo plano.

### Archivos y migración

1. `shared/robot-kind.ts`. Mantener sin cambios la identidad de presets existentes. Ampliar el tipo del argumento de `presetIdentity` con el campo opcional y añadir a la identidad nueva un sufijo determinista, por ejemplo `|ESTRATEGIA=range`. Preservar el tratamiento existente de símbolo, hora y repetición. No añadir los precios a la identidad. Un segundo rango igual ofrece revisar el existente, nunca lo sobrescribe por defecto. Revisar consumidores en `server/store.ts`, `shared/preset-import.ts` y `src/RobotForm.tsx`.
2. `shared/config-dependencies.ts`, `shared/config-migration.ts`, `shared/market-limits.ts`, `server/preset-validation.ts`, `server/preset-service.ts` y `server/routes/presets.ts`. Conservar la estrategia al editar, clonar y cambiar capital. Cambiar parámetros de estrategia solo para futuras sesiones tras detener entradas. Prohibido propagar a mitad de una orden una banda distinta.
3. `shared/robot-csv.ts`, `shared/robot-csv-schema.ts`, `src/RobotCsvImportDialog.tsx` y `src/GuidePage.tsx`. Mantener CSV clásicos byte a byte en sus columnas anteriores. Para una familia nueva ofrecer formato versionado con campos explícitos. Hasta implementarlo, impedir exportar como CSV clásico e identificar los presets afectados. Nunca reconstruir como robot normal una fila cuyo campo de estrategia se perdió. Propuestas, señales vigentes y permisos no se exportan.
4. `src/PresetTable.tsx`, `src/preset-rows.ts`, `src/preset-details.ts`, `src/RobotSummary.tsx`, `src/HistoryView.tsx` y `shared/robot-guide.ts`. Mostrar familia y modo de ejecución separados. Mantener filtros clásicos. Un preset con versión desconocida es «Requiere actualización». Bloquear nuevas compras y conservar seguimiento de posiciones.
5. Revisar los lectores de `configSchema` en `server/engine-commands.ts`, `server/separated-routes.ts` y `server/worker-access.ts`. Mientras el motor no implemente la familia, todas las rutas deben rechazar su activación. B13 únicamente habilita representación y validación.

<a id="b14"></a>
## B14 · Ciclo de ejecución y cancelación segura

**Crear** `shared/strategies/transition.ts`, `server/strategy-monitor.ts`, `server/strategy-admission.ts` y `tests/strategy-engine.test.ts`. **Integrar** en `server/engine.ts`, `shared/execution-state.ts`, `shared/engine-policy.ts`, `server/activation-queue.ts` y `server/store.ts`. Aislar el camino opcional para que un bot sin `marketStrategy` mantenga el comportamiento anterior. Inicialmente habilitar solo con gateway simulado en una solicitud de validación.

### Estado persistido y transiciones

Usar un subestado en `Bot`. Reutilizar `WAITING_SIGNAL` únicamente con una rama explícita antes de la gestión de persecución antigua. Registrar estado al cambiar de fase y al mover un límite necesario, no en cada tick.

| Fase nueva | Hecho observado | Próxima acción |
|---|---|---|
| `watching` | Criterio listo, política válida y precio reciente | Revalidar al final de las esperas asíncronas. Preparar un solo BUY. |
| `watching` | Banda rota, señal vencida, sesión detenida o datos no fiables | Bloquear entradas, desactivar repetición y cerrar sin orden si nunca se envió. |
| `submitting` | Intención persistida con `entryClientId` | Esperar confirmación o reconciliar el mismo ID ante incertidumbre. |
| `pending` | BUY activo y señal válida | Vigilar invalidación, vencimiento del pendiente, fills y detención. |
| `pending` | Ruptura o vencimiento | Persistir motivo y `cancelRequested`, impedir otra entrada y solicitar cancelación. |
| `cancelRequested` | Cancelación confirmada sin ejecución | Finalizar sin compra. Registrar causa. No rearmar automáticamente esa señal. |
| `cancelRequested` | Compra total o parcial simultánea | Conciliar cantidad ejecutada, protegerla y deshabilitar nuevas compras. |
| `holding` | Posición abierta, incluso con señal invalidada | Mantener venta, tramos, recuperación y alertas. Actualizar prohibición de reentrada. |
| `cooldown` | Venta confirmada, sesión vigente y repetición permitida | Respetar pausa, máximos, pérdidas y condición de rearme. Si se cumplen evaluar otra entrada. |
| `closed` | Fin de sesión | Sin nuevas órdenes de entrada. Conservar historial y motivo. |

Persistir `strategyId, revision, sessionId, eventId, phase, armedAt, sessionExpiresAt, pendingExpiresAt, lastProcessedBarAt, frozenRule, lowWatermark, rearmed, cooldownUntil, consecutiveLosses, entryBlockedReason, cancelRequestedAt` según corresponda. Asociar el ID de operación y referencia de evidencia a la ejecución aceptada. Usar `loopSessionId` cuando exista. Contadores y enfriamiento entre intentos se guardan por perfil, entorno, símbolo y familia. Una entrada sin ejecución no aumenta el número de compras. Una parcial ejecutada solo incrementa una vez.

### Integración precisa con Engine

1. En `preview` y `createRun` validar soporte de la familia, versión, política, perfil y plazos antes de cualquier bifurcación de entrada. Mantener `assertEntryAllowed`, acceso Spot, `assertTradingLimit`, `assertActivationDeadline`, control de capital y exclusión por bot. Si es una sesión nueva de estrategia, inicializar y persistir el estado antes del camino que actualmente envía el BUY inmediato. Ningún error de lectura puede derivar al caso normal.
2. En `observeMarketTrade`, `observeProtectionPrice`, `entryQuote` y `pollStopProtection` revisar la lista `entryPriceSymbols`. Actualmente privilegia casos específicos de cercanía al mínimo. Incluir símbolos de estrategias vigiladas y pendientes con suscripción compartida. Usar eventos en tiempo de intercambio, ignorar duplicados y datos antiguos para abrir órdenes. Conservar cualquier cruce de límites invalidante observado entre dos ciclos. El último precio por sí solo puede ocultar una ruptura.
3. El flujo de ticks aporta límites duros. Para cierres de 15 s y 1 min usar un proveedor de velas cerradas validado, con recuperación de tramos perdidos. No usar una muestra de `ticker` como sustituto de todos los máximos y mínimos. Al desconectarse bloquear nuevas entradas inmediatamente. Como valor inicial, cotización de más de 2 s requiere refrescar. Si supera 5 s de incertidumbre con un BUY pendiente, solicitar cancelación, conciliar y mostrar el riesgo restante. Comprobar tiempos en moneda ilíquida y ajustar únicamente con evidencia. Los controles locales requieren que la aplicación esté conectada.
4. En `reconcileBot` procesar primero obligaciones ya enviadas y posiciones existentes. Desviar el subestado de estrategia sin interferir con `manageEntryStrategies`, `waitForDrop` o `waitForStart` de los clásicos. En `runPursuits` o en el coordinador equivalente registrar el seguimiento dedicado. No duplicar temporizadores por símbolo. En el último punto antes de envío releer el bot, cancelaciones y perfil, pausa, filtros, precio, vencimiento y presupuesto. No mantener un bloqueo de motor mientras se descarga el histórico de investigación.
5. Usar la construcción de `entryParams` de `server/rules.ts` y el patrón vigente de persistir intención y `entrySubmitted` antes de `gateway.place`. No introducir un cliente de órdenes en el módulo de informes. Si la respuesta es desconocida, pasar por `queryEntry`, `settleMissingEntry` y conciliación existentes. No reintentar con otro ID ni duplicar por reinicio.
6. Para una invalidación reutilizar el patrón de `settleUserStop`, conservando el motivo automático y reconciliación de fills. Evitar llamar indiscriminadamente a `requestStop`, que tiene efectos de detención manual sobre protección. Si hay cantidad ejecutada conservar `protect` y `monitorExit`. Una salida ya enviada se consulta antes de crear otra. Si queda una fracción no protegible por mínimos, activar el procedimiento normal de revisión y alerta. Nunca marcar toda la posición como cancelada por una respuesta de cancelación sin comprobar fills.
7. En `restartLoopOnce` y `resumeLoops` recuperar límites congelados, señal, compra previa y contadores. Volver a resolver `loopEnabled`, expiración, pausa, pérdida, elegibilidad y nuevas compras pendientes. Una sesión no se perpetúa reiniciando el proceso. Si se perdió información necesaria, mantener bloqueadas nuevas entradas y conciliar las existentes.
8. Si una espera de confirmación, cola o reinicio excede la vigencia de la propuesta inicial, exigir nueva revisión antes del primer envío. Separar esa vigencia del plazo de BUY ya enviado y del plazo de sesión autorizada. Una repetición dentro de la sesión usa la política congelada y una señal nueva válida. Ninguna expiración debe impedir vender o proteger una compra existente.

```ts
// Ejemplo puro. La prioridad evita cancelar una salida por una señal vieja.
type GuardAction = 'protect' | 'reconcile' | 'cancel-buy' | 'stop-unsent' | 'continue'
function nextGuardAction(s: {
  hasExposure: boolean
  orderUnknown: boolean
  buyOpen: boolean
  invalid: boolean
}): GuardAction {
  if (s.orderUnknown) return 'reconcile'
  if (s.invalid && s.buyOpen) return 'cancel-buy'
  if (s.hasExposure) return 'protect'
  if (s.invalid) return 'stop-unsent'
  return 'continue'
}
```

Este ejemplo decide la acción principal de entrada. El seguimiento de una exposición parcial persiste en paralelo a la reconciliación. La cancelación de la parte pendiente debe terminar en comprobación de cantidad y protección. El servidor es responsable de aplicar cada transición una sola vez incluso si llegan eventos duplicados. No asumir que un límite vigilado por software garantiza un precio de salida.

<a id="b15"></a>
## B15 · Paridad entre Probar robot y el motor

**Editar** `server/strategy-replay.ts`, `server/backtest.ts`, `server/backtest-validation.ts`, `shared/backtest-work.ts`, `src/BacktestPage.tsx`, `src/BacktestReport.tsx` y `src/BacktestOptimizer.tsx`. **Crear** `tests/strategy-parity.test.ts` y `tests/strategy-recovery.test.ts`. Revisar `tests/engine-trace.test.ts`, `tests/engine.test.ts` y `tests/missing-entry-stop.test.ts`.

- Desde una propuesta abrir Probar robot con la configuración en memoria, sin persistir preset ni simular que ya existe. Conservar el origen para volver al mismo resultado. Si el editor manual ignora un campo de estrategia, bloquear esa modalidad y explicar el campo pendiente.
- Crear una entrada única de simulación que despache por ausencia o presencia de `marketStrategy`. Los robots clásicos continúan con `simulateBacktestDay`. Estrategias utilizan `strategy-replay` y el reductor de B14. Validar el soporte también en `server/backtest-optimization.ts`. No permitir a optimización clásica variar campos inactivos ni ejecutar un robot nuevo como si fuera normal.
- Diferenciar «Reproducir esta señal» con banda fijada en el instante original, y «Evaluar la estrategia» recalculando niveles históricos en cada decisión. El segundo modo jamás proyecta el piso y el techo de hoy sobre un período pasado. Para una señal de hoy sin resultado posterior, mostrar seguimiento pendiente.
- Incluir calentamiento de 24 h para tendencia y datos de formación de rango además de la ventana de operaciones. Usar historial de contexto de 5 min/1 min y micro/1 s según la decisión. Presupuestar también el calentamiento. No rebajar requisitos para hacer pasar una simulación.
- Con un reloj inyectable, gateway de pruebas y secuencia idéntica de eventos, contrastar espera, razón de activación, referencia del trailing, primera entrada admisible, cancelación, fill, protección, venta, pausa, reentrada y fin. La igualdad se exige sobre la misma secuencia simulada. Para OHLC con orden desconocido reportar sensibilidad en vez de asegurar equivalencia con el mercado real.
- Ensayo sin órdenes. Alimentar el evaluador con datos grabados o fixtures y guardar las decisiones que habría tomado. No llamar a la API de órdenes, no reservar saldo y no marcar compras ejecutadas. El gateway Demo actual puede usar símbolos y movimientos sintéticos distintos a Spot. No confundir el ensayo de precios públicos con una ejecución Demo real o Testnet.
- Para liberar una familia registrar casos positivos, negativos y de fallo de red, correspondencia simulador/motor, métricas fuera de muestra y evidencia de que activar el bloqueo permite seguir protegiendo posiciones previas. Si falla cualquiera, dejar la familia visible solo para investigación.

<a id="b16"></a>
## B16 · Editor de la propuesta y Play revisado

**Editar** `src/App.tsx`, `src/RobotForm.tsx`, `src/confirmExecution.ts`, `src/activation-receipts.ts`, `src/useActivations.ts`, `shared/activations.ts`, `server/app.ts`, `server/activation-service.ts`, `server/activation-operations.ts` y `server/activation-queue.ts`. Crear `src/StrategyReview.tsx` y `tests/strategy-activation.test.ts`. Conservar las rutas de guardado y confirmación existentes.

### Presentación

```text
Nuevo robot
[Programado o inmediato] [Repetición] [Rango] [Caída rápida] [Rebote bajista]

FF/USDT · Rango                                  75/100 · Revisar condiciones
Cuenta de ejecución     [Elegir entorno y cuenta ▾]       Saldo disponible …
Monto por compra        [                  ] USDT        Cantidad estimada …
Modo                    (•) Una compra  ( ) Repetir
Si repite               Máx. compras […]  Espera […] min  Pérdida de sesión […] %

Dónde puede entrar                          Cuándo se detiene
Piso fijo             100,00                Fuera de banda al cierre de 1 min
Techo fijo            104,00                Límites duros 99,80 / 104,208
Zona permitida        100,00 – 100,80       Tiempo máximo del BUY 120 s
Trailing BUY          0,50 %                Fin de sesión …

Cómo se protege                             Qué mostró la simulación
Stop inicial          …                     Casos y fechas …
Perfil y tramos       [Ver detalle]         Neto y peor caída …
Venta administrada    100 %                 Costos considerados …

[Volver] [Editar] [Probar robot] [Guardar sin activar] [Revisar y activar ▶]
```

Los precios de esta maqueta son ficticios. En caída rápida reemplazar el bloque de piso/techo por caída medida, duración, mínimo, rebote requerido y límite de persecución. En bajista añadir estabilización, mínimos descendentes y pausa por pérdidas. Mostrar solo opciones válidas. El monto inicia vacío y requiere entrada explícita, sin heredar silenciosamente un monto de ejemplo. Mostrar el entorno de ejecución destacado. No cambiar automáticamente a Binance Real. Si el usuario revisa una propuesta desde una cuenta real, exigir que esa cuenta aparezca claramente en la confirmación.

### De propuesta a activación

1. El servidor resuelve `resultId`, símbolo, familia, evidencia, configuración y precios. Para borradores del editor manual usar el mismo compilador de reglas y revisión del servidor. No aceptar `score`, `eligible` ni `validUntil` del navegador como fuente de autoridad. Si la estrategia procede de otro informe, otro perfil o distintas versiones, invalidar y explicar.
2. Permitir editar el monto y revisar estimación de cantidad, filtros, saldo libre y tope por operación. Al cambiar un parámetro de estrategia, repetición, protección, par o supuesto de costos quitar la etiqueta de propuesta validada y compararla de nuevo. Si cambia la cantidad, comprobar viabilidad y efecto sobre costos. El resultado previo no autoriza un monto distinto. Los resultados se asocian a la firma efectiva del borrador.
3. `Guardar sin activar` usa `POST /api/presets` para crear o `PUT /api/presets/:id` con revisión para editar. Ofrecer crear una configuración nueva y resolver conflictos explícitamente. No sobrescribir presets por compartir símbolo ni copiar IDs de otro robot. Al rechazar activación después de guardar mostrar que el preset quedó guardado. Un preset guardado no conserva permiso de compra.
4. `Revisar y activar` reutiliza el patrón de `RobotForm.submit` y `prepareAndConfirmActivation`. Extender la preparación del servidor para recalcular señal, niveles y vigencia actualizados, recuperar la estrategia persistida y resolver protección efectiva. Incorporar estos datos al contenido congelado de `ActivationProposals.issue/consume` y a la revisión humana. Comprobar también en Demo/Testnet aunque la confirmación reforzada se reserve para Real. Conservar `confirmedReal`, `updatedAt`, revisión, controles de perfil, sesión y llave de acceso cuando correspondan.
5. Enviar por `submitActivation` y la operación registrada en el sistema actual. Vincular el recibo con `operationId`, `presetId`, revisión, contexto, familia, límites, monto, tiempo de expiración y propuesta del servidor. La cola debe conservar esa evidencia al recuperarse tras reinicio. El camino de preparación para las familias nuevas puede requerir una referencia adicional por preset. Usar una referencia opaca de servidor. No crear `/buy-now` ni delegar un permiso permanente al cliente.
6. Revalidar tanto al preparar como al consumir y en el último punto antes de enviar desde `Engine`. Verificar señal, modalidad, cuenta, revisión de configuración, estado negociable, filtros, monto, precio, políticas, exposición previa, saldo, capital reservado, entradas pausadas, hora límite y admisión del servicio. Si el precio salió de zona o la propuesta venció durante la confirmación, mostrar «Cambió la señal. Actualiza y vuelve a revisar». No sustituir parámetros ni aprobar otra señal sin intervención.
7. Cerrar vías alternativas. El Play de la tabla, acciones en grupo, reintentos, importación, clonación, API de ejecución directa, después de venta y worker deben aplicar la misma admisión o rechazar explícitamente una familia no soportada. Si existe una ejecución o activación pendiente del mismo preset impedir duplicados. Bloquear una segunda propuesta estratégica para la misma cuenta y símbolo si implica una exposición simultánea no evaluada. Seguir conciliando una petición de resultado incierto por ID.
8. La pantalla debe separar «En cola», «Vigilando», «BUY pendiente», «Comprado con protección en revisión», «Protegido», «Esperando reentrada», «Cancelación por confirmar» y «Finalizado». Mostrar el último motivo y la hora. Un HTTP 202 significa solicitud aceptada, nunca compra confirmada.

**Filtros de mercado.** Aplicar `configMarketErrors`, `entryParams`, reglas de cantidad y precio y la validación de salida existentes sobre el gateway del entorno elegido. Comprobar `STOP_LOSS`, `allowTrailingStop`, `TRAILING_DELTA` según lado/tipo, `PRICE_FILTER`, `LOT_SIZE`, `MARKET_LOT_SIZE` si aplica, `MIN_NOTIONAL` o `NOTIONAL` y demás filtros vigentes. Si un redondeo cambiaría el riesgo mostrar el resultado y volver a revisar. Consultar [filtros oficiales de Binance Spot](https://developers.binance.com/en/docs/products/spot/filters). Un monto positivo por sí solo no basta.

**Terminado** cuando el recorrido inicia una única activación revisada, respeta la caducidad, conserva recibos y se puede cancelar antes de activar sin generar una orden. El primer borrador de esta pantalla se entrega con Real deshabilitado para estrategias nuevas.

<a id="b17"></a>
## B17 · Integración, despliegue y retirada

**Revisar** `server/profile-context.ts`, `server/service.ts`, `server/route-policy.ts`, `shared/vps-operations.ts`, `server/worker-access.ts`, `server/separated-routes.ts`, `server/engine-commands.ts`, `server/engine-read-handlers.ts`, `tests/action-approval.test.ts`, `tests/vps-operations.test.ts`, `tests/worker-access.test.ts`, `tests/separated-web.test.ts` y `tests/profile-isolation.test.ts`.

### Capacidades de lanzamiento independientes

| Capacidad | Primer estado | Para habilitar |
|---|---|---|
| Informes v2 | Disponible tras B05 en local | Lectura pública, archivos por perfil, aislamiento y cancelación verificados. |
| Investigación y explorador | Solo evaluación | Contratos B06–B12, calidad, límites y consumo de recursos comprobados. |
| Familias de estrategia en simulación | Por familia | Registro, transiciones y métricas comprobadas. |
| Ejecución de estrategias en Demo o Testnet | Deshabilitada inicialmente | Soporte del gateway correspondiente, pruebas de eventos y recuperación de B15. |
| Ejecución de estrategias en Real | Deshabilitada inicialmente | Validación separada de autorización, paridad, límites, reinicio, cancelación, protección y decisión explícita del propietario. |
| Modo separado | Solo operaciones migradas | Transporte privado explícito, esquema estricto, autorización y pruebas por ruta. |

- Distinguir `canReadReports`, `canResearch`, `canSimulateStrategy` y `canActivateStrategy` por versión, entorno y modo. Resolver capacidades del lado servidor y mostrarlas en la UI. No cambiar el estado de robots clásicos, los controles generales del despliegue ni otras tareas de VPS.
- En modo separado se puede alojar en web el análisis exclusivamente público solo si el diseño de ese despliegue permite red pública y almacenamiento propio por perfil. Si el propietario es el motor, implementar comandos cerrados por operación y alcance. No marcar `migrated` por añadir una ruta. No abrir un proxy de URL, una ruta de archivo genérica ni acceso alternativo al motor local. Informar «Disponible solo en modo local» cuando corresponda.
- Registrar métricas por familia y versión, latencia del informe, llamadas evitadas, huecos, antigüedad de señal, carga de cola, rechazos, cancelaciones pendientes y tiempo hasta protección. No volcar cuerpos de informes o datos personales. Limitar retención de tareas y caché. Nunca eliminar automáticamente las capturas guardadas del usuario por vencer la caché.
- Deshabilitar una estrategia detiene nuevas entradas y reentradas, revisa BUY pendientes y permite cancelar de forma controlada. El motor compatible continúa conciliando y protegiendo posiciones. Una versión antigua que desconozca la estrategia no puede tomar control y ejecutarla como robot clásico. No revertir a un binario incompatible con posiciones abiertas. Mantener el lector y la protección hasta su cierre.
- Documentar formato, unidades, vigencias, archivos, errores frecuentes y cómo interpretar una puntuación en `src/GuidePage.tsx` y `shared/robot-guide.ts`. Incluir una explicación breve en la propia interfaz. Antes de declarar una familia disponible registrar fecha, versión y comprobaciones efectivamente realizadas, sin inferir resultados.

### Estado de validación de B13–B17

- En modo local se pueden guardar configuraciones, simular una ventana histórica o reproducir una señal archivada. El editor incluye «Observar señal en vivo», que usa operaciones públicas y velas cerradas de Binance Spot. Carga contexto histórico, agrega las velas de 1 s a 15 s y recupera huecos antes de volver a mostrar señales. La observación carece de permiso de compra.
- El proveedor se inicia al observar un par y libera la suscripción cuando deja de consultarse. La repetición de `tests/strategy-live-market.test.ts` reportada por el usuario pasó las tres pruebas del proveedor, incluida la agregación de velas desordenadas y la recuperación tras desconexión. El ensayo con el flujo público real y la comparación extremo a extremo con Demo siguen pendientes. El flujo de observación todavía no autoriza al motor a operar.
- La vigilancia distingue el tiempo de intercambio del reloj del motor. Si durante una ejecución aparecen cierres de un minuto con un hueco, el motor bloquea las entradas y solicita la cancelación de un BUY pendiente aunque vuelva a recibir precios. La conciliación de compras y salidas permanece a cargo del motor.
- La admisión está cerrada en Demo, Testnet y Real por defecto. La revisión exige evidencia del monto, la configuración y la protección vigentes. Una repetición de rango requiere evidencia propia antes de habilitar Play. El worker separado rechaza la activación de estas familias.
- Si una familia se deshabilita con exposición viva, conservar el motor compatible hasta conciliar los BUY pendientes y cerrar las posiciones protegidas. Supervisar el estado de cancelación y las órdenes SELL antes de considerar la retirada del motor.
- La primera ejecución conjunta reportada por el usuario pasó 9 de 10 pruebas. El fallo correspondía a la caducidad de la suscripción en el caso de velas desordenadas. Tras renovar la suscripción en ese caso, el archivo del proveedor pasó 3 de 3 en la repetición.
- Actualización **2026-12-30**: el usuario ejecutó `npm test` completo (**1.258/1.258 pruebas aprobadas**, 0 fallos, 0 omitidas, 179,6 s; incluye los ajustes del catálogo público no ASCII y la retención de solo el último informe por par) y `node --import tsx scripts/market-snapshots-qa.mjs` (**PASS** en B05: buscador/teclado, progreso/cancelación, 5 escalas, gráfico/tabla/zoom, JSON/Markdown/copiar, parcial/vacío, borrado en biblioteca, separación v1, responsive 1920/360, cero órdenes y cero llamadas privadas). El usuario también indicó que los comandos anteriores salieron bien (sin salida en bruto adjunta de `typecheck`/`build`). Queda pendiente: QA de navegador de B12/B16 (confirmación visual), ensayo con flujo público real y comparación extremo a extremo con Demo.

<a id="b18"></a>
## B18 · Ampliaciones de estrategia

Implementar una familia por solicitud, en el orden de la tabla. Solo tras disponer de ejemplos y contraejemplos etiquetados. Cada alta implica módulo de `shared/strategies/`, esquema, registro, plantilla del editor, simulación, presentación, riesgos, invalidaciones, tests, guía y habilitación independiente. Los valores siguientes son hipótesis para empezar a recolectar y simular casos.

| Familia e ID | Contexto y condición propuesta | Invalidación y prueba negativa |
|---|---|---|
| Retroceso alcista `trend-pullback` | Mínimo cuatro máximos ascendentes en cinco bloques, cambio de 24 h positivo. Desde máximo confirmado de 60 min buscar retroceso de 1–3 %, luego dos cierres de 1 min crecientes. Comparar con `observePullback` antes de crear otra implementación. | Perforar el mínimo de la estructura previa, retroceder más de 3 % o vencer 15 min sin recuperación. Ejemplo negativo, tendencia que se revierte al romper soporte. |
| Ruptura `breakout` | Techo de cuatro horas congelado antes de la señal. Dos cierres de 1 min por encima, volumen relativo ≥ 1,5 y retroceso de comprobación que respeta el techo como nuevo soporte. | Cierre de vuelta bajo el nivel, extensión excesiva o ausencia de comprobación en 10 min. Ejemplo negativo, mecha que cruza el techo y cierra dentro del rango. |
| Recuperación de soporte `support-reclaim` | Piso de cuatro horas formado con visitas verificadas. Barrido bajo el piso de hasta 1 %, recuperación en tres cierres de 1 min y una prueba posterior sin volver a perderlo. | Nuevo mínimo tras recuperar, ruptura mayor del 1 % o vencimiento a 10 min. Ejemplo negativo, rebote que se agota antes de recuperar el nivel. |

Empezar con simulación de compra única. Comparar contra la alternativa existente más cercana y contra no entrar. Si dos familias producen la misma decisión con el mismo comportamiento, preferir una plantilla sobre el motor común. No añadir opciones vacías en producción.

### Retroceso alcista v1

- Usa los cinco bloques de cuatro horas más recientes del contexto de 24 h. El máximo debe ser el mayor de 60 minutos y contar con una vela posterior cerrada. El soporte es el menor precio de las cinco velas de un minuto previas al máximo. El primer retroceso que alcanza el mínimo configurado inicia la ventana de 15 minutos.
- Queda disponible desde el editor de estrategias y como familia opcional en Informes. Usa el simulador común para compra única y expone la referencia de 0 operaciones al abstenerse. Los casos sintéticos etiquetados verifican la diferencia de señal con el pullback clásico, que puede armarse al alcanzar la corrección sin esperar los dos cierres.
- Está fuera de las candidatas de activación y de las capacidades de compra del monitor. Faltan ejemplos y contraejemplos de mercado etiquetados y una comparación histórica fuera de muestra antes de reconsiderar esos permisos.
- La simulación y los casos de recuperación, soporte roto y caducidad están escritos en `tests/strategy-trend-pullback.test.ts`. Completar también la validación de las pruebas pendientes de B06–B09 y B14.

### Ruptura v1

- Congela el máximo de las 240 velas de un minuto previas al primer cierre que supera el nivel. El primer cierre exige volumen de cotización de al menos 1,5 veces la mediana de las veinte velas anteriores. Un segundo cierre superior y una vela posterior que se acerca al nivel y lo respeta confirman la entrada.
- La comprobación vence a los diez minutos desde el primer cierre. La tolerancia inicial sobre el techo es 0,20 % y la extensión máxima 2 %. El precio máximo de compra reserva margen para el trailing, los costos y la holgura. Una mecha sin cierre superior, un cierre bajo el nivel o una comprobación que perfora el soporte quedan fuera.
- Disponible desde el editor y como familia opcional en Informes. La simulación usa una compra única y muestra la referencia de abstención. Los casos sintéticos comparan la ruptura confirmada con la invalidación del mismo techo en Rango y cubren falta de volumen, falsa ruptura, vencimiento y extensión excesiva.
- Ruptura queda fuera de las candidatas de activación. Para reconsiderarlo faltan casos de mercado etiquetados y validación histórica fuera de muestra.

### Recuperación de soporte v1

- Fija el mínimo y el máximo de las 240 velas de un minuto anteriores al barrido. Exige dos visitas al piso separadas por un cierre en la mitad superior. La tolerancia inicial para las visitas y la comprobación es 0,20 % por encima del piso.
- El barrido admite hasta 1 % por debajo del nivel. Los tres cierres consecutivos empiezan a contarse después de la vela del barrido. Una vela posterior debe acercarse al piso sin perforarlo y cerrar por encima. El plazo de diez minutos cuenta desde el cierre del barrido.
- Un nuevo mínimo tras la recuperación, otra pérdida del piso o un precio que deja margen insuficiente hasta el techo priva a la señal de entrada. El replay usa compra única y conserva la referencia de abstención. Las pruebas sintéticas comparan la señal con Rango, que habría invalidado el piso durante el barrido.
- Las tres familias de B18 permanecen experimentales. Actualización **2026-12-30**: sus pruebas unitarias pasaron dentro de `npm test` (**1.258/1.258**). Quedan pendientes los ejemplos de mercado etiquetados, la comparación histórica fuera de muestra y C14.

<a id="aceptacion"></a>
## 2. Matriz de aceptación para la solicitud de pruebas

Ninguna fila de este documento acredita que se hayan ejecutado pruebas. Escribir los casos junto con la implementación. La ejecución de comandos, mediciones, comprobaciones manuales y navegador corresponde a una solicitud de validación separada según `AGENTS.md`. Usar `tests/helpers/local-api.ts`, reloj simulado, respuestas de mercado inventadas y directorios temporales. Las llamadas a Binance, cuentas privadas, webhooks y órdenes reales quedan fuera de esta matriz.

### A. Capturas y experiencia de usuario

| ID | Ficha | Preparación y acción | Resultado verificable |
|---|---|---|---|
| A01 | B01 | Crear 15 filas de 1 s con aperturas 100 a 114, alto igual a apertura +2, bajo igual a apertura −1, cierre igual a apertura +1, volumen base 1, cotizado 100, 2 trades y compras agresoras 0,4 / 40 por fila. | Una vela de 15 s, apertura 100, máximo 116, mínimo 99, cierre 115, volúmenes 15 y 1500, 30 trades y compras 6 y 600. |
| A02 | B01 | Eliminar el segundo 7 y conservar el siguiente bloque completo. Repetir con duplicado idéntico y duplicado contradictorio. | Primer grupo faltante si incompleto o contradictorio. Segundo inicia en segundo 15. Duplicado idéntico no altera totales. |
| A03 | B01 | Usar el reloj de ejemplo de B01 y repetir en fin de mes, febrero bisiesto y cambio de hora de Chile. | 960, 720, 288, 168 y 366 velas en el primer ejemplo. Aperturas y cierres UTC correctos en los demás. Nunca se incluye la vela en curso. |
| A04 | B02 | Sin presets, sin credenciales, Demo con catálogo diferente. Catálogo público con FFUSDT y ETHBTC. Buscar ff, FF/USDT y ETH/BTC. | Coincidencia exacta esperada. ETH/BTC queda en solo análisis. No consultar historial, saldo ni gateway privado. |
| A05 | B02 | Simular páginas de 1.000 segundos que cortan grupos y 400 segundos finales. Repetir con primeras páginas vacías para una moneda nueva. | 15 páginas micro en frío, combinación correcta al cruzar página y conservación de los tramos disponibles. |
| A06 | B02 | Probar vela futura, precio negativo, alto inferior al cierre, volumen ausente, cero operaciones legítimas y fila desalineada. | Invalidar solo lo incorrecto, sin inventar velas. Cobertura y huecos exactos. |
| A07 | B02–03 | Proveedor con 429, 418, 5xx y corte de red. Activar prioridad de trading a mitad de descarga. | Respetar espera compartida, liberar o pausar trabajo, reintentos limitados y ninguna ráfaga. Sin perder trabajo terminado. |
| A08 | B03 | Enviar el mismo requestId dos veces, después cambiar el símbolo con el mismo ID. Cancelar antes de empezar y durante la página 7. | Un solo trabajo idéntico, conflicto al cambiar contenido, cancelación sin publicación parcial ni cola bloqueada. |
| A09 | B03–04 | Vencer temporal, fallar escritura, reiniciar servidor y abrir captura guardada. | Temporal expirado da aviso. Fallo de disco permite descarga. Guardado válido conserva datos y corte originales. |
| A10 | B04 | Dos perfiles, archivo ajeno, ruta relativa, enlace simbólico, UUID malformado, archivo dañado y nueva captura entre confirmación y borrado. | Eliminar solo IDs válidos confirmados del perfil. Los demás archivos y capturas nuevas sobreviven. |
| A11 | B04 | Comparar JSON, tablas CSV de Markdown y gráfico para cada escala. | Mismas filas, orden, zona y totales, sin campos privados. La primera y última vela coinciden en cada exportación. |
| A12 | B05 | Escritorio 1.366 y 1.920 px, móvil 360 px, teclado, lector de etiquetas, cambio rápido de símbolo y de pestaña. | Sin desbordamiento global ni respuesta antigua sobre el par nuevo. Controles alcanzables, progreso cancelable y nombre copiable. |
| A13 | B05 | Abrir v1 y generar v2. Descargar ambos, cambiar cuenta y abrir desde otro perfil. | v1 conserva su separación. v2 está disponible para el perfil creador en los distintos entornos y nunca para otro usuario. |
| A14 | B05 | Una escala sin datos, otra con huecos y otra completa. | Gráfico interrumpido donde corresponde. Sin sumar totales parciales como completos. Descargar sigue disponible. |

### B. Investigación, puntuación y explorador

| ID | Ficha | Escenario | Resultado verificable |
|---|---|---|---|
| B-A | B06–07 | Cambiar todas las velas posteriores a una decisión y una etiqueta humana futura. | Misma evaluación hasta ese instante. Solo cambia el desenlace observado. |
| B-B | B06 | Dos capturas del mismo desplome y una tercera sin seguimiento suficiente. | Un episodio estadístico, referencias a ambas capturas y horizonte pendiente donde corresponde. |
| B-C | B08 | Rango 100–104, oscilación con visitas al centro, diez cierres seguidos abajo, luego ruptura. | Visitas independientes, límites estables, salida de banda invalida, sin redibujar un piso más bajo. |
| B-D | B08 | Canal menor que costos, perfecto en el resto. | Veto por margen insuficiente. No llega a candidata. |
| B-E | B09 | Caída 100 a 96 con rebote confirmado, otra que continúa a 90 y otra que recupera todo en la vela de caída. | Solo la primera puede pasar si cumple volumen y margen. Ninguna se compra en el mínimo histórico. |
| B-F | B09 | Seis mínimos bajistas por bloque y un nuevo mínimo en el último cierre de estabilización. | Reiniciar contador. No comprar antes de los cierres exigidos. Respetar enfriamiento y veto al segundo intento del mismo episodio. |
| B-G | B10 | A 100 de compra y 100 de venta, 0,10 % por lado. Otra operación toca stop y objetivo en un segundo. | Neto de la primera aproximadamente −0,1998 %. La segunda es ambigua si la apertura no resuelve el orden. |
| B-H | B10 | Configuración ganadora en ajuste que pierde en verificación. Introducir una segunda que solo gana en la verificación. | No reemplazar al ganador después de conocer el bloque final. Resultado descartado. |
| B-I | B10 | Interrumpir una sesión a mitad de una compra abierta, trocear histórico y recomponer. | Coinciden los resultados con el recorrido continuo. Una posición abierta no figura como victoria. |
| B-J | B11 | Ejemplo de 75 puntos. Repetir con banda rota, 9 episodios, costo adverso negativo y datos obsoletos. | Solo el ejemplo válido puede ser candidato. Explicación concreta en las otras cuatro variantes. |
| B-K | B12 | Lista con FF, ff/usdt, par desconocido, error del proveedor y cien símbolos válidos. | Una evaluación por símbolo válido, rechazo visible del desconocido, continuidad ante error aislado y progreso exacto. |
| B-L | B12 | Trece elegibles con empates, dos familias del mismo par. Después repetir con tres y con cero. | Máximo diez símbolos únicos, desempate determinista, luego tres y cero. Sin relleno. |
| B-M | B12 | Señal de 15 s caduca durante el análisis de otra moneda. Cancelar después de cinco y reiniciar. | Aparece vencida y exige actualización. Conservar resultados completados y rechazar entradas automáticas. |

### C. Motor, formularios y compatibilidad

| ID | Ficha | Escenario | Resultado verificable |
|---|---|---|---|
| C01 | B13 | Guardar clásico, repetición y rango del mismo par. Importar un CSV antiguo y duplicar un rango. | Identidades antiguas idénticas, familia separada, conflicto explícito al duplicar y ningún campo perdido. |
| C02 | B13 | Configuración incompatible, versión desconocida o intento de eliminar el campo de estrategia al editar. | Rechazo identificando el campo. La ejecución existente conserva su protección y su familia. |
| C03 | B14 | Romper piso antes de enviar y durante validación de saldo. | Cero BUY. Registrar causa y detener ciclo. |
| C04 | B14 | Romper techo con BUY pendiente y cancelación confirmada sin fills. | Una solicitud lógica de cancelación, conciliación terminal, cero reentradas y sin venta ficticia. |
| C05 | B14 | Fill parcial o total simultáneo con cancelación. Repetir con fallo de consulta y reinicio. | Resolver orden por ID, proteger cantidad ejecutada y evitar BUY o SELL duplicados. |
| C06 | B14 | Ruptura con SELL activo, perfil por tramos y pausa de entradas. | Mantener protección, no liquidar por la ruptura ni permitir otra compra. |
| C07 | B14 | Vuelve al piso sin pasar por mitad de rango, supera compras máximas o alcanza pérdida acumulada. | Bloqueo por el motivo adecuado. Reiniciar servidor no restablece el cupo. |
| C08 | B14–15 | Desconexión, cotización desordenada y cruce breve del límite entre sondeos. | Suspender entradas, conservar invalidación, conciliar pendientes y no perder protección. |
| C09 | B15 | Mismo flujo temporal y configuración en replay y gateway simulado. | Coinciden transiciones, señales, condiciones de compra y motivos. Describir límites de granularidad. |
| C10 | B16 | Doble Play, cambio de cuenta o monto, revisión caducada, perfil de tramos cambiado y confirmación rechazada. | Cero órdenes nuevas no autorizadas, una sola activación válida como máximo y aviso si el preset ya quedó guardado. |
| C11 | B16 | Cantidad menor al mínimo, escala no representable, saldo insuficiente o filtros cambiados. | Error antes de enviar. No corregir el riesgo sin confirmación. |
| C12 | B16–17 | Intento directo por API, grupo, reintento, importación, después de venta y modo separado no soportado. | Mismas restricciones o rechazo. Sin fallback a motor clásico ni salto de confirmaciones. |
| C13 | B17 | Desactivar una familia con exposición viva y cola pendiente. | Ninguna compra nueva. Conciliación y protección continúan. |
| C14 | B18 | Probar cada ejemplo y contraejemplo de la tabla B18 y una señal vencida. | Cada familia se habilita de forma independiente solo al superar sus casos y C03–C13. |

### Sugerencias de comandos para OpenCode o una solicitud posterior

Usar únicamente archivos que ya existan para las fichas implementadas. Los nombres de las nuevas pruebas son los propuestos en este documento. Leer antes `package.json` y `AGENTS.md` vigentes. Ejecutar primero el comando que corresponda al cambio. Separar los comandos de pruebas específicas y la comprobación general.

```powershell
npx tsx --test tests/market-bars.test.ts tests/snapshot-source.test.ts
npx tsx --test tests/market-snapshots-api.test.ts tests/snapshot-library.test.ts tests/snapshot-export.test.ts tests/snapshot-summary.test.ts
npx tsx --test tests/market-reports.test.ts tests/symbol-reader.test.ts tests/backtest-history-cache.test.ts
npx tsx --test tests/market-features.test.ts tests/strategy-registry.test.ts tests/strategy-range.test.ts tests/strategy-flash.test.ts tests/strategy-downtrend.test.ts
npx tsx --test tests/strategy-research.test.ts tests/strategy-score.test.ts tests/opportunity-jobs.test.ts tests/opportunity-ranking.test.ts
npx tsx --test tests/strategy-trend-pullback.test.ts
npx tsx --test tests/strategy-breakout.test.ts tests/strategy-engine.test.ts
npx tsx --test tests/strategy-support-reclaim.test.ts
npx tsx --test tests/strategy-engine.test.ts tests/strategy-parity.test.ts tests/strategy-recovery.test.ts tests/strategy-activation.test.ts
npx tsx --test tests/strategy-live-market.test.ts
npx tsx --test tests/backtest-parity.test.ts tests/backtest-limits.test.ts tests/optimization-multi-symbol.test.ts tests/drop-activation.test.ts tests/repeat-limit.test.ts tests/missing-entry-stop.test.ts
npx tsx --test tests/activation-queue.test.ts tests/activation-receipts.test.ts tests/action-approval.test.ts tests/vps-operations.test.ts tests/separated-web.test.ts tests/profile-isolation.test.ts
npm run typecheck
npm run build
npm test
```

Para QA de pantalla crear un escenario aislado con Playwright y datos simulados, siguiendo los scripts existentes de `scripts/`. Abrir solo la instancia temporal. Verificar las tres maquetas y las transiciones de error a éxito. Confirmar desde las solicitudes interceptadas que B01–B12 jamás consultan una cuenta privada por iniciativa del módulo ni envían órdenes. Distinguir las lecturas del encabezado global. Medir primero en la máquina objetivo y anotar tiempo de primera captura, actualización con caché, memoria al explorar cien monedas, cola, tiempo de cancelación y latencia del seguimiento de órdenes durante el trabajo. Si el motor pierde prioridad, reducir la unidad de trabajo o aislar cálculo antes de ampliar el catálogo.

### Prompt de validación independiente

> Lee AGENTS.md y la ficha BXX de PLAN_MEJORAS_BOT.md. Revisa los cambios pendientes y ejecuta únicamente las pruebas solicitadas relacionadas con esta ficha y sus casos de aceptación. Usa un entorno temporal, reloj y gateways simulados. No accedas a cuentas, datos privados ni servicios reales. Corrige fallos menores relacionados y repite lo afectado. Si cambia una regla de producto o el diseño del motor, explica el problema antes de ampliar alcance. Informa comandos, resultados y casos omitidos. Marca «Validada» solo la ficha cuya aceptación hayas cubierto. Conserva la especificación para las siguientes fases.

## 3. Criterio final de entrega

Al terminar las fichas, una persona que nunca haya operado FF debe poder encontrar el par, entender sus cinco escalas, compartir el archivo y estudiar por qué una estrategia encaja o falla. La lista puede producir cero candidatas. Si hay una elegible y la ejecución está habilitada, la configuración visible, la simulada y la confirmada deben coincidir. El usuario decide el monto y la activación. Ninguna puntuación garantiza una rentabilidad futura.
