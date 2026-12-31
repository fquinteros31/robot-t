# Inventario de guiones QA

Generado automáticamente a partir de `scripts/*-qa.mjs`.

| Guion | Clasificación | Notas |
|---|---|---|
| `activation-layout-qa.mjs` | Vigente (requiere QA_URL) |  |
| `activation-timeout-qa.mjs` | Vigente (requiere QA_URL) |  |
| `backtest-page-qa.mjs` | Vigente (aislado) | Página de prueba histórica con servidor efímero sobre `QA_DIST` y API/backtest sintéticos; layout a 1440, 1024, 768 y 360 px y zoom 200 %, doble clic/Enter con una sola simulación, respuesta tardía descartada tras cancelar y persistencia del informe entre pestañas de modo. |
| `browser-qa.mjs` | Revisar (puerto fijo) | usa 3002/4002 |
| `bstocks-interval-qa.mjs` | Vigente (aislado) | bStocks con servidor efímero sobre `QA_DIST`, reloj fijo de sesión de Chile y retardo controlado de 3 s en el intervalo de 14 días; estadísticas, filtros persistidos, almacenamiento bloqueado y columnas a 360, 390, 768, 1024 y 1440 px. |
| `coin-stats-qa.mjs` | Vigente (aislado) | Estadísticas por moneda con SQLite en memoria. Cubre filtros, entornos, tramos, selección sincronizada de gráficos, aciertos y paginación a 360, 390, 768, 1024 y 1440 px. |
| `drop-reference-qa.mjs` | Vigente (requiere QA_URL) |  |
| `entry-approval-qa.mjs` | Vigente (aislado) | Pantalla de llaves y recuperación, pausa de emergencia con reanudación confirmada por passkey, registro de primera y segunda llave, códigos de recuperación de un uso, revocación por pérdida de dispositivo y diseño móvil sobre build efímero y API simulada. |
| `entry-options-qa.mjs` | Vigente (aislado) | Opciones de entrada con servidor efímero sobre `QA_DIST` y API simulada; Activation Price 0 y exacto por selector de unidad, pérdida de fuerza y tiempo sin compra desactivados por defecto, caída de persecución 3 por defecto y en 0 elimina la persecución con guardado válido, valores existentes, backtest equivalente y anchos 768, 1024 y 390 px. |
| `field-dependencies-qa.mjs` | Vigente (requiere QA_URL) |  |
| `form-order-qa.mjs` | Vigente (requiere QA_URL) |  |
| `history-restarts-qa.mjs` | Vigente (aislado) | Historial por cursor, búsqueda y borrado por cuenta y día con SQLite en memoria. Ejecutar con `node --import tsx scripts/history-restarts-qa.mjs` y un build de QA. |
| `market-snapshots-qa.mjs` | Vigente (aislado) | Capturas públicas v2 sobre build efímero y API simulada: buscador accesible, progreso/cancelación, cinco escalas, gráfico/tabla/zoom, exportaciones JSON/Markdown/copia, estados parcial/vacío, biblioteca y borrado, separación de Anteriores v1, responsive 1920/360 sin desbordamiento, sin llamadas privadas ni órdenes del módulo. |
| `module-split-qa.mjs` | Vigente (aislado) | usa `QA_DIST` o `dist`; carga diferida de guía/optimizador, estilos y recuperación de módulo caído |
| `near-low-qa.mjs` | Vigente (requiere QA_URL) |  |
| `open-guards-qa.mjs` | Vigente (requiere QA_URL) |  |
| `optimization-flow-qa.mjs` | Vigente (aislado) | Flujo del optimizador con servidor efímero sobre `QA_DIST` y API sintética; doble envío, pausa por visibilidad, descarte por `OPTIMIZATION_NOT_FOUND`, respuesta tardía tras cancelar, filas 0/1/50/51/5000 con filtro desde página 2 y `.md` filtrado completo, e informe multi-moneda con una moneda fallida. |
| `optimization-pursuit-qa.mjs` | Vigente (requiere QA_URL) |  |
| `profile-access-qa.mjs` | Vigente (aislado) | Pantalla de acceso remoto, reemplazo de API Key con preparación/confirmación, creación y revocación de invitaciones privadas sin guardar el token en el navegador, rechazo por UID sin filtrar secretos, consulta y pausa autorizada desde móvil con sesión/CSRF, cierre de sesión y diseño móvil sobre build efímero y API simulada. |
| `preset-groups-qa.mjs` | Vigente (aislado) | Grupos de robots con servidor efímero sobre `QA_DIST` y API simulada; P/L por fecha, orden activo primero, hora de apertura configurable, borrado y monto masivos con snapshot obsoleto, Space en casilla de caída y anchos 768, 1024 y 390 px. |
| `probability-qa.mjs` | Vigente (requiere QA_URL) |  |
| `pullback-exit-row-qa.mjs` | Vigente (requiere QA_URL) |  |
| `pullback-qa.mjs` | Vigente (requiere QA_URL) |  |
| `pursuit-only-qa.mjs` | Vigente (requiere QA_URL) |  |
| `real-review-qa.mjs` | Vigente (aislado) | Revisión de ejecución REAL con servidor efímero sobre `QA_DIST` y API simulada; guardado real, `POST /activations/prepare` solo de sesión, foco inicial en Volver, Escape/Volver cancelan sin activar y la confirmación envía una única activación. |
| `release-tracking-qa.mjs` | Vigente (requiere QA_URL) |  |
| `reliability-qa.mjs` | Vigente (aislado) | verifica 410 y cero consultas a cartera retirada |
| `repeat-low-qa.mjs` | Vigente (requiere QA_URL) |  |
| `repeat-robots-qa.mjs` | Vigente (requiere QA_URL) |  |
| `repeat-submitted-order-qa.mjs` | Vigente (requiere QA_URL) |  |
| `robot-csv-text-qa.mjs` | Vigente (aislado) | Importación de CSV de texto con servidor efímero sobre `QA_DIST` y API simulada; validación, borrador conservado ante errores, 409 con recomparación, filtros de vista previa, Escape/foco, guía con copia/descarga y anchos 768, 390 y 1440 px. |
| `robot-fields-layout-qa.mjs` | Vigente (aislado) | Campos de robot con servidor efímero sobre `QA_DIST`, API y backtest simulados; referencias de caída en ambos modos, compatibilidad por defecto, periodo/plazo condicionales, simulación rolling y entradas del optimizador, espera de inicio, persecución obligatoria con compra principal omitida y anchos 768 y 390 px. |
| `robot-form-layout-qa.mjs` | Vigente (aislado) | Formulario compacto con servidor efímero sobre `QA_DIST` y API simulada; parámetros de Activation Price/pérdida de fuerza/tiempo sin compra alineados, diálogo dentro de 1440×900 con scroll interno, ejecución alineada, venta parcial confirmada, persecución y compra principal omitida, guardados normal y de repetición y anchos 768, 1024 y 390 px. |
| `robot-issues-qa.mjs` | Vigente (aislado) | Incidencias de robots con build efímero de QA, API simulada y servidor estático en loopback; sin `QA_URL`. |
| `robot-layout-qa.mjs` | Vigente (aislado) | Layout de la tabla con servidor efímero sobre `QA_DIST` y API simulada; ordenación también con Enter de teclado, valores agrupados de límites del open y plazo general, navegación superior y sin desbordamiento a 1863, 1440, 1024, 768, 390 y 360 px. |
| `robot-live-edit-qa.mjs` | Vigente (aislado) | Edición de robots activos con servidor efímero sobre `QA_DIST` y API simulada; efectos por campo «Puede afectar al intento actual»/«Aplicará en una entrada futura» sin promesa inmediata, y enlace `aria-describedby`/`aria-invalid` en campos anidados (pullback, near-low, venta de repetición, espera de inicio) a 390 px. |
| `robot-table-details-qa.mjs` | Vigente (aislado) | Detalle de la tabla con servidor efímero sobre `QA_DIST` y API simulada; orden por última ejecución en ambos sentidos, detalle de estado omitido y diálogos centrados a 1440 px y móvil a 390 px, sin desbordamiento a 360, 768 y 1024 px. |
| `save-execute-qa.mjs` | Vigente (aislado) | verifica 410 y cero consultas a cartera retirada |
| `session-rise-qa.mjs` | Vigente (requiere QA_URL) |  |
| `start-delay-qa.mjs` | Vigente (requiere QA_URL) |  |
| `stopped-position-qa.mjs` | Vigente (aislado) | Revisión de robots detenidos con build efímero de QA y API simulada; sin `QA_URL`. |
| `stop-protection-qa.mjs` | Vigente (aislado) | Tramos con servidor efímero sobre `QA_DIST`, SQLite en memoria y Demo; sin `QA_URL`. |
| `status-accessibility-qa.mjs` | Vigente (aislado) | usa `QA_DIST` o `dist`; estados, capturas sintéticas y salud por entorno de las fichas 24–25 |
