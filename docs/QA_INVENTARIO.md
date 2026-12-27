# Inventario de guiones QA

Generado automáticamente a partir de `scripts/*-qa.mjs`.

| Guion | Clasificación | Notas |
|---|---|---|
| `activation-layout-qa.mjs` | Vigente (requiere QA_URL) |  |
| `activation-timeout-qa.mjs` | Vigente (requiere QA_URL) |  |
| `browser-qa.mjs` | Revisar (puerto fijo) | usa 3002/4002 |
| `bstocks-interval-qa.mjs` | Vigente (requiere QA_URL) |  |
| `coin-stats-qa.mjs` | Vigente (aislado) | Estadísticas por moneda con SQLite en memoria. Cubre filtros, entornos, tramos, selección sincronizada de gráficos, aciertos y paginación a 360, 390, 768, 1024 y 1440 px. |
| `drop-reference-qa.mjs` | Vigente (requiere QA_URL) |  |
| `entry-options-qa.mjs` | Revisar (puerto fijo) | usa 3002/4002 |
| `field-dependencies-qa.mjs` | Vigente (requiere QA_URL) |  |
| `form-order-qa.mjs` | Vigente (requiere QA_URL) |  |
| `history-restarts-qa.mjs` | Vigente (aislado) | Historial por cursor, búsqueda y borrado por cuenta y día con SQLite en memoria. Ejecutar con `node --import tsx scripts/history-restarts-qa.mjs` y un build de QA. |
| `module-split-qa.mjs` | Vigente (aislado) | usa `QA_DIST` o `dist`; carga diferida de guía/optimizador, estilos y recuperación de módulo caído |
| `near-low-qa.mjs` | Vigente (requiere QA_URL) |  |
| `open-guards-qa.mjs` | Vigente (requiere QA_URL) |  |
| `optimization-pursuit-qa.mjs` | Vigente (requiere QA_URL) |  |
| `preset-groups-qa.mjs` | Vigente (requiere QA_URL) |  |
| `probability-qa.mjs` | Vigente (requiere QA_URL) |  |
| `pullback-exit-row-qa.mjs` | Vigente (requiere QA_URL) |  |
| `pullback-qa.mjs` | Vigente (requiere QA_URL) |  |
| `pursuit-only-qa.mjs` | Vigente (requiere QA_URL) |  |
| `release-tracking-qa.mjs` | Vigente (requiere QA_URL) |  |
| `reliability-qa.mjs` | Vigente (aislado) | verifica 410 y cero consultas a cartera retirada |
| `repeat-low-qa.mjs` | Vigente (requiere QA_URL) |  |
| `repeat-robots-qa.mjs` | Vigente (requiere QA_URL) |  |
| `repeat-submitted-order-qa.mjs` | Vigente (requiere QA_URL) |  |
| `robot-csv-text-qa.mjs` | Vigente (requiere QA_URL) |  |
| `robot-fields-layout-qa.mjs` | Vigente (requiere QA_URL) |  |
| `robot-form-layout-qa.mjs` | Revisar (puerto fijo) | usa 3002/4002 |
| `robot-issues-qa.mjs` | Vigente (aislado) | Incidencias de robots con build efímero de QA, API simulada y servidor estático en loopback; sin `QA_URL`. |
| `robot-layout-qa.mjs` | Revisar (puerto fijo) | usa 3002/4002 |
| `robot-table-details-qa.mjs` | Revisar (puerto fijo) | usa 3002/4002 |
| `save-execute-qa.mjs` | Vigente (aislado) | verifica 410 y cero consultas a cartera retirada |
| `session-rise-qa.mjs` | Vigente (requiere QA_URL) |  |
| `start-delay-qa.mjs` | Vigente (requiere QA_URL) |  |
| `stopped-position-qa.mjs` | Vigente (aislado) | Revisión de robots detenidos con build efímero de QA y API simulada; sin `QA_URL`. |
| `stop-protection-qa.mjs` | Vigente (aislado) | Tramos con servidor efímero sobre `QA_DIST`, SQLite en memoria y Demo; sin `QA_URL`. |
| `status-accessibility-qa.mjs` | Vigente (aislado) | usa `QA_DIST` o `dist`; estados, capturas sintéticas y salud por entorno de las fichas 24–25 |
