# Cartera heredada y caminos retirados

La **cartera** era el antiguo panel de activos de la billetera Spot: listaba todos los saldos, los valorizaba con precios de mercado y consultaba el historial de compras para estimar costo y P/L. Ese panel ya se había retirado de la interfaz; el saldo USDT y los robots ocupan su lugar. Quedaban módulos, pruebas, estilos y rutas de compatibilidad que ya no usaba la aplicación.

## Retirado en esta limpieza

- Eliminados `server/portfolio.ts`, `shared/portfolio-prices.ts`, `tests/portfolio.test.ts` y `tests/portfolio-prices.test.ts`.
- Eliminados los guiones Legacy de QA que mockeaban `/api/portfolio` y no formaban parte de `npm test`, `qa:smoke` ni `qa:full`; el inventario vigente queda en `docs/QA_INVENTARIO.md`.
- Eliminados los estilos `.portfolio-panel`, `.portfolio-summary`, `.portfolio-scroll`, `.portfolio-table` y `.portfolio-footnote`. La clase de texto secundario que usaba `App.tsx` se renombró a `.price-updated`.
- Retirados los tipos `Holding` y `Portfolio` de `shared/types.ts`.

## Conservado a propósito

- `inventoryCost` se movió a `server/inventory-cost.ts` y mantiene su prueba en `tests/inventory-cost.test.ts`. Lo usan `server/telegram-alerts.ts` y `server/telegram-trades.ts` para estimar el costo promedio de una posición; no es el panel de cartera.
- `AccountTrade` sigue siendo el contrato de historial de operaciones de `server/binance.ts`, `server/demo.ts` y protección de posiciones.
- `GET /api/portfolio` y `GET /api/portfolio/prices` siguen respondiendo `410` desde `server/app.ts` para que una pestaña antigua reciba una explicación en lugar de un 404 ambiguo. La prueba `tests/legacy-compat.test.ts` verifica el contrato.
- Las pruebas de confiabilidad y guardado (`scripts/reliability-qa.mjs`, `scripts/save-execute-qa.mjs`) siguen exigiendo cero consultas a esas rutas.

## Segunda oportunidad retirada

- `secondOpportunityOf` se rechaza al crear una ejecución en `server/engine.ts`; las órdenes hijas antiguas ya enviadas siguen en `liveBots` y conservan su protección y monitoreo de salida.
- `secondOpportunityBots()` en `server/store.ts` solo sirve para retirar marcas pendientes antiguas. No se reactiva la creación de nuevas entradas.
- `secondOpportunityConfig()` en `shared/config-migration.ts` y las columnas históricas de CSV se conservan solo para leer archivos anteriores. Los CSV nuevos no exportan esa columna.
- La cobertura obligatoria permanece en `tests/second-opportunity.test.ts` y `tests/robot-guide.test.ts`.
