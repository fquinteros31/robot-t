# Historial ampliado de tramos por moneda (B13)

**Decisión D03 (27 de diciembre de 2026, del usuario): retención de 180 días por
fecha de recepción y máximo de 100.000 eventos por perfil.**

## Estado actual

La actividad de tramos vive en `protection_activity` y conserva solo los últimos
`PROTECTION_ACTIVITY_LIMIT` (20) eventos **globales**: `ProtectionActivity.record`
borra todo lo anterior a los 20 más recientes (`server/protection-activity.ts`).
La regresión de B13.1 (`tests/protection-history.test.ts`) lo demuestra: un evento
de SOL seguido de 21 de BTC deja la lista breve sin SOL. La consulta de Por moneda
(`server/coin-stats.ts`) filtra esa lista global ya recortada, así que un par con
pocos eventos pierde su historial en cuanto otros pares generan actividad.

## Medición de tamaño (datos sintéticos, 2026-12-27)

- JSON por evento: precio ≈123 B, tramo ≈161 B, venta ≈194 B.
- Fila histórica con columnas de consulta (perfil, entorno, símbolo, bot, secuencia,
  instantes, clase, tramo, orden, día y JSON): ≈274 B/fila en SQLite en memoria.
- Referencia: 100.000 eventos ≈ 26 MiB; 500.000 ≈ 130 MiB (más índices).

## Puntos de emisión actuales

| Clase propuesta | Dónde nace hoy | Datos disponibles en ese instante | Hoy se guarda |
|---|---|---|---|
| `price` (nivel observado) | `ProtectionActivity.observe()` desde `server/protection-orders.ts` (paso del precio) | precio, nivel %, dirección, instante; bot, símbolo, entorno | Sí, en la lista breve (con tope de 20 por ráfaga) |
| `reached` (tramo alcanzado, observado) | `ProtectionOrders.recordPeak()` | precio máximo observado y su instante, índice alcanzado, precio de compra; **sin orden** | No: solo queda en `bot.stopProtection.reached/peakPrice/peakAt` |
| `tier` (tramo aplicado/confirmado) | `Store.save()` con `STOP_PROTECTION_EXIT_CONFIRMED` | orderId, precio del stop o trailing, `fallback`, instante de confirmación | Sí, en la lista breve |
| `paused` | `Engine.pauseProtection()` (`STOP_PROTECTION_PAUSED_BY_USER`) | instante, motivo fijo en el estado | No como actividad |
| `resumed` | `Engine.resumeProtection()` → `activateProtection()` | orden resultante si se confirma en ese acto | Solo vía el evento `tier` resultante |
| `sale` (venta/protección ejecutada) | `Store.save()` con `SELL_FILLED_COMPLETED` | orderId, precio medio, P/L y %, comisiones completas, trailing/mercado | Sí, en la lista breve |

Notas de fidelidad:

- Un máximo de precio solo acredita el **nivel observado** (`reached`/`price`):
  nunca debe presentarse como tramo aplicado. `reachedViaHistory` distingue el
  nivel acreditado por velas históricas del observado en vivo.
- Al confirmar un tramo no se conoce todavía la cantidad restante vendible como
  campo del movimiento (se puede derivar de `exitOrder.origQty - executedQty` en
  ese instante y conviene fijarla en el registro histórico).
- La pausa del usuario y la pausa automática (`state.paused`) son distinguibles:
  la primera nace en `pauseProtection`; la segunda ya quedó registrada como
  motivo en el estado del bot.

## Registro histórico propuesto (B13.3, tras D03)

Tabla `protection_history_events` en la misma SQLite, escrita dentro de la
transacción de cada transición (`Store.save()` ya agrupa bot + actividad):

- Columnas: `id`, `profile_id`, `environment`, `symbol`, `bot_id`, `seq`
  (secuencia por ejecución asignada al emitir), `at` (instante del evento),
  `received_at` (instante de persistencia), `day` (día chileno del evento),
  `kind`, `tier_index`, `order_id`, `dedupe_key`, `data` (JSON acotado con los
  campos propios de cada clase: nivel/precio, cantidad restante, P/L en ventas).
- Idempotencia: `UNIQUE(profile_id, dedupe_key)` con claves deterministas por
  emisión, p. ej. `price:<bot>:<at>:<level>:<dir>`, `reached:<bot>:<tier>:<peakAt>`,
  `tier:<bot>:<orderId>:<tierIndex>`, `sale:<bot>:<orderId>`,
  `paused:<bot>:<at>`. Repetir la misma transición no duplica filas.
- Índices: `(profile_id, symbol, at, id)`, `(profile_id, bot_id, id)`,
  `(profile_id, day, id)`.
- Retención (decisión D03): plazo en días y/o máximo de filas por perfil,
  aplicado en la misma transacción al insertar y de forma independiente del
  límite breve de 20. Un contador de filas podadas permite declarar la cobertura:
  `oldestAt` conservado y bandera `truncated` cuando se podó algo; el intervalo
  anterior se señala como desconocido.
- La lista breve y el sonido no cambian: `GET /api/stop-protection/activity`
  sigue sirviendo los últimos 20 globales por perfil y los avisos sonoros se
  alimentan de esa lista, no del histórico.

## Consulta e interfaz propuestas (B13.4)

- `GET /api/stop-protection/history` con entorno, símbolo exacto, rango de días
  chilenos, cursor por `(at, id)` y tamaño de página; el servidor resuelve el
  perfil autorizado (nunca viaja en la respuesta el alcance crudo).
- Respuesta: entradas paginadas, total del filtro y cobertura
  (`oldestAt`/`truncated`) para mostrar "historial disponible desde …".
- Por moneda: puntos de tramo sobre el gráfico diario y una cronología textual
  navegable por teclado en una sección independiente de las fechas del resumen
  (como el seguimiento vigente), sin contar las ventas otra vez en el P/L.
