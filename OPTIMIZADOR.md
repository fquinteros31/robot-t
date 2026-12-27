# Buscar combinaciones en Probar robot

> Documentación relacionada: [README](README.md) para operación y respaldo, [DIAGNOSTICOS.md](DIAGNOSTICOS.md) para incidentes y [docs/GUIA_CSV.md](docs/GUIA_CSV.md) para la guía y CSV del robot.

## Persecución por caída y Solo persecución

El buscador incluye **Incluir persecución por caída en la búsqueda** y **Solo persecución por caída (omitir compra principal)**. Puedes activarlas directamente en Buscar combinaciones, aunque no las hayas elegido en la configuración de la izquierda.

En Solo persecución se omiten los parámetros de la principal. Introduce listas como **Caídas para iniciar persecución: `1; 2; 3`**, **Trailing BUY de persecución: `0.5; 1`** y **Trailing SELL de persecución: `1; 2`**. Se probarán las 12 combinaciones (3 × 2 × 2). Cada una espera su caída desde el precio inicial y después aplica el trailing y la activación de persecución. La salida puede ser Trailing SELL o Stop Loss Market, con parámetros propios.

El Activation Price de persecución también admite listas y modos sin activación, porcentaje o precio exacto. Un valor 0 compara la variante sin activación. Los campos vacíos conservan su valor fijo. El botón de valores automáticos propone BUY y salida de 0,1% a 1%, y caídas de 1%, 2% y 3% en Solo persecución. Se mantiene el límite de 5.000 combinaciones; cada lista adicional multiplica el total.

La tabla permite ver, ordenar y filtrar las caídas. En Solo persecución, BUY, salida y activación muestran los valores efectivos de persecución. Si se incluye también la principal, los parámetros de persecución aparecen en columnas independientes. Los CSV de tabla y Solo archivos guardan la caída, el modo Solo persecución y los parámetros propios de cada alternativa. **Probar esta combinación** conserva esa configuración en la prueba individual; no guarda ni activa un robot real.

## Uso general

1. Abre **Probar robot** o carga una configuración con **Probar** desde la tabla de robots.
2. Elige moneda, fechas, horario de Chile y modo normal o repetición.
3. Selecciona **Buscar combinaciones**.
4. Los campos Trailing BUY, salida y Activation Price porcentual proponen `0.1; 0.2; 0.3; 0.4; 0.5; 0.6; 0.7; 0.8; 0.9; 1` (Activation Price agrega `0` al comienzo). Puedes editarlos o restaurarlos con **Generar valores automáticamente**. El separador es punto y coma; los decimales aceptan coma o punto. Un campo vacío conserva el valor fijo de la búsqueda.
5. Elige **Trailing SELL** o **Stop Loss Market** en **Tipo de salida a probar**. Define el costo estimado por compra y venta, la proporción de días para comprobación y el criterio para ordenar los resultados. Generar los valores iniciales conserva el tipo de salida elegido.
6. En **Destino del reporte**, elige **Mostrar tabla y descargar informe .md** o **Solo informe .md (períodos largos)**. Pulsa **Buscar mejores combinaciones** o **Generar informe .md en segundo plano**. El progreso muestra las pruebas completadas; puedes cancelar una búsqueda.
7. En la tabla puedes filtrar cada columna por mínimo y máximo, elegir el tipo de salida o activación y ordenar pulsando los títulos. Se muestran **todas las filas filtradas, sin paginación**. La ordenación se aplica a todas ellas, incluidas las que quedan fuera de la vista al desplazar la tabla. **Descargar informe completo (.md)** exporta todas las filas filtradas en el orden elegido. **Probar esta combinación** carga sus parámetros y ejecuta la prueba individual. Desliza la tabla horizontalmente para ver todas las columnas y acciones. Guardar en un robot cargado sigue siendo una acción explícita desde el resultado individual.

La lista inicial contiene **10 valores** para BUY y salida, de 0,1% a 1% en pasos de 0,1%. En un robot normal con Activation Price porcentual, BUY × salida × activación producen **1.100 combinaciones para la salida elegida** (10 BUY × 10 salidas × 11 activaciones, incluido 0). El selector **Activation Price de la búsqueda** permite elegir porcentaje, precio exacto o ninguna activación sin tener que habilitarlo primero en el formulario de la izquierda. Se aplica a la búsqueda y se conserva al cargar una combinación; no guarda ni activa el robot automáticamente. Los robots de repetición siguen utilizando su propia caída de activación; si habilitas caída de activación y su espera máxima, tres tiempos y tres esperas generan **900 combinaciones**. Es una lista inicial editable, no una predicción del mercado ni una búsqueda mediante un modelo de IA.

Los demás campos disponibles dependen de la configuración. Para variar cancelación por caída, plazo general, máximo de compras, caída de activación o espera máxima de caída, habilita primero esa opción en la configuración de la izquierda. Los robots normales abren la búsqueda con activación porcentual y los 11 valores iniciales, incluido 0. Si eliges precio exacto y el robot cargado utiliza ese modo, se recupera su precio como valor inicial. Capital, reserva y porcentaje de posición a vender se conservan; no se optimizan. Los parámetros de persecución se pueden variar con los controles propios del buscador.

En la lista de **Activation Price**, **0 significa sin activación adicional**. Escribe `0; 0.1; 0.2` para comparar la entrada sin activación con las activaciones de 0,1% y 0,2% en una única búsqueda. Cada opción se combina con todos los valores de BUY y salida, usando el tipo de venta elegido. El `0` ya está incluido por defecto; junto a 0,1% hasta 1% genera **1.100 combinaciones** con los valores iniciales de BUY y salida. La tabla muestra esas filas como **Sin activación**, el filtro de modo permite separarlas y la prueba individual conserva `activationMode: none`; no se convierte el cero en un precio de activación de cero. El cero solo tiene este significado en Activation Price: BUY y salida siguen exigiendo valores positivos.

## Cómo leer los resultados

**Resultado diario** significa ganancia o pérdida promedio por día después de descontar los costos estimados, incluidos los días sin operaciones. Las posiciones abiertas se valoran al último precio disponible.

**Resultado total del período (%)** suma el resultado acumulado de los días de selección y el de los días de comprobación. Por ejemplo, +3% en selección y −0,5% en comprobación dan **+2,5% total** para todo el rango. No suma los promedios diarios ni calcula interés compuesto. Si no hay días de comprobación separados, utiliza el acumulado de selección. La columna permite filtrar y ordenar y se incluye en el CSV como `resultado_total_periodo`. Las posiciones abiertas se siguen valorando al último precio disponible.

**Días de selección** (antes «entrenamiento») son los primeros días del período, utilizados para elegir y ordenar las combinaciones. **Días de comprobación** (antes «validación») son los últimos días reservados para probar esas mismas opciones en otras fechas; no influyen en el orden del ranking. Con 10 días y 30% para comprobación, se usan 7 días para elegir y 3 para comprobar. Un resultado de +0,50% diario es un promedio de +0,50% por día en ese grupo.

Con un único día no puede existir una comprobación separada. Al elegir opciones después de mirar los días de comprobación, estos dejan de ser una comprobación independiente: para una prueba posterior, usa otras fechas que no hayas utilizado al elegir.

Puedes ordenar por resultado medio diario después de costos, menor retroceso observado por operación o tasa de acierto neta. No se exige un mínimo de operaciones cerradas ni se les da prioridad en el ranking. Las posiciones abiertas se valoran al último precio y cuentan en el resultado total. Si quieres excluir combinaciones con pocas ventas completas, usa el filtro mínimo de **Operaciones cerradas · período completo** en la tabla; filtrar no cambia la simulación.

El costo por lado es un supuesto de comisión y spread/deslizamiento; el valor inicial de 0,1% no consulta las tarifas de tu cuenta. Se aplica al resultado porcentual mediante `(1 + retorno/100) × (1 - costo/100) / (1 + costo/100) - 1`. Una posición abierta incluye un costo hipotético de venta al último precio. El ranking suma retornos con una referencia constante y no simula un saldo compuesto. El retroceso mostrado es el peor desde la entrada de una operación, antes de costos; no es el drawdown de toda una cartera.

La prueba individual conserva su presentación habitual de P/L bruto y explicita que excluye costos. Por eso sus cifras pueden diferir del ranking neto. Seleccionar una combinación no guarda ni activa operaciones.

## Exportar para analizar con una IA

Antes de generar puedes marcar **Solo combinaciones con resultado total del período positivo**. Se calcula todo el rango y solo se incluyen combinaciones cuyo total neto (selección + comprobación) sea **mayor que 0%**, después de costos e incluyendo posiciones abiertas valoradas al precio final. No basta con que selección sea positiva: se considera el acumulado completo. Los resultados cero y negativos se excluyen tanto de la tabla como del CSV, y la guía deja constancia del filtro y de cuántas opciones se calcularon y conservaron. El CSV del mercado conserva todas las fechas con historial completo, para dar contexto al análisis; las fechas omitidas se detallan en la guía. Si ninguna combinación queda positiva, el modo de archivos ofrece un CSV de resultados con solo cabeceras, más el mercado y la guía. El filtro reduce el archivo; todas las combinaciones deben calcularse antes de aplicarlo.

Descarga **Descargar informe completo (.md)** y adjunta ese único archivo a la IA. Reúne la guía, la configuración y filtros utilizados, todas las filas de resultados seleccionadas y todos los datos diarios de mercado. Los datos se incluyen íntegros en dos bloques tabulares dentro del Markdown, sin truncar filas ni generar CSV separados.

Los bloques tabulares del Markdown son compactos: no incluye identificadores internos, JSON por fila, aliases de métricas repetidas ni columnas de comprobación cuando no existen esos días. Los parámetros opcionales ausentes en todas las combinaciones se omiten. Las cifras usan hasta 12 dígitos significativos para evitar decimales residuales innecesarios. La configuración común completa, filtros, orden, fechas de cada grupo y explicaciones se conservan **una sola vez en la guía**.

La guía descargada explica todas las columnas, enumera las fechas exactas de selección y comprobación, conserva los parámetros explorados y detalla el cálculo y los límites de la simulación. Incluye una solicitud sugerida para comparar opciones con una IA. La caída desde entrada no equivale a una caída desde el máximo ni al drawdown de una cartera. Estos archivos no contienen todas las operaciones individuales ni una curva de capital.

El nombre se genera desde el resultado realizado, aunque después se edite el formulario. Ejemplo: `combinaciones_BTCUSDT_2026-10-05_a_2026-10-09_103000-104000.md`. No se generan archivos adicionales de guía o mercado. Si se elige un único día, se incluye una sola fecha.

Al recuperar una búsqueda, la página identifica el último resultado y muestra su moneda, rango, horario y fecha de finalización. **Limpiar resultado** retira ese resultado de la pestaña sin borrar la caché de precios. Un resultado anterior a estas estadísticas debe volver a ejecutarse para completarlas; sus datos ausentes se exportan vacíos, sin inventar ceros.

## Procesamiento y límites

En **Solo informe .md**, el campo **Monedas para el informe .md** admite hasta **10 monedas distintas**, por ejemplo `BTC; ETH; SOL; BNB; XRP`. También acepta pares como `BTCUSDT`, comas o espacios; elimina duplicados y conserva el orden. Vacío utiliza la moneda del formulario de la izquierda. Todas usan las mismas fechas, horario, costos, parámetros y filtro de resultados positivos.

La lista se ejecuta en el servicio **una moneda a la vez**. Cada moneda publica su único informe .md inmediatamente después de completar su rango; puedes descargarlos mientras se procesan las siguientes. El archivo de cada moneda conserva su propio símbolo y período. Un error de historial afecta solo a esa moneda y la lista continúa. **Cancelar búsqueda** cancela la moneda actual y las pendientes, conservando los archivos ya terminados. La lista se puede recuperar en la misma pestaña al volver al buscador, incluso si la moneda del formulario cambió; reiniciar el servicio elimina los trabajos y sus archivos temporales.

- Hasta **5.000 combinaciones**, con un máximo de 20 valores distintos por parámetro.
- El modo de **tabla** admite hasta **25 millones de segundos × combinaciones**. Para búsquedas mayores, elige **Solo informe .md**.
- **Solo informe .md** permite rangos de hasta **95 meses calendario**, con tramos diarios de hasta **12 horas**. Procesa días seleccionados en bloques de hasta 10; conserva solo el historial del día actual y los acumulados de cada combinación. La separación selección/comprobación se fija desde el primer día con datos completos sobre las fechas seleccionadas restantes, y no se reinicia entre bloques. Los días posteriores omitidos se excluyen de su grupo; el porcentaje efectivo de comprobación puede variar. Los CSV contienen **un resultado final por combinación para todo el rango**, no resultados separados por bloque. El tiempo de procesamiento depende del tamaño solicitado y de las descargas.
- En modo de archivos el navegador recibe únicamente progreso y enlaces de descarga; nunca recibe ni dibuja la lista de combinaciones. Los archivos se escriben en el servicio y se habilitan al completar todo el reporte. Una cancelación no publica archivos de una moneda sin terminar. Una fecha sin historial completo se omite y la moneda sigue procesando los días siguientes. Puedes salir de la pantalla mientras el servicio continúa trabajando; debes mantenerlo encendido.
- Descarga los archivos antes de reiniciar el servicio o de que el reporte sea retirado entre búsquedas antiguas. Son temporales; se eliminan al cerrar el servicio normalmente o al retirar el trabajo. **Limpiar resultado** solo retira la referencia de la pestaña, sin eliminar precios guardados ni cancelar otros trabajos.
- Las combinaciones comparten una única descarga por día y se prueban con resolución de un segundo. El orden intrasegundo sigue la aproximación OHLC de la simulación existente.
- El historial completo se guarda comprimido en `data/backtest-history/` y se reutiliza entre el optimizador y las pruebas individuales, incluso después de reiniciar. Moneda, fecha, horario y resolución identifican cada descarga. Cambiar los parámetros del robot o los costos no obliga a descargar los mismos precios otra vez.
- Al **ejecutar** con otro horario inicial o final se conservan las velas de consultas exactas ya descargadas, dentro del límite global de la caché. Editar el formulario sin ejecutar no borra datos. Cambiar las fechas con el mismo horario conserva los días ya descargados y consulta solo los que faltan. Una descarga ya iniciada puede terminar y guardar solo su propia consulta exacta.
- La caché tiene un límite de 256 MiB de archivos comprimidos y retira las entradas menos usadas si lo supera. Los datos vacíos, incompletos, inconsistentes o todavía abiertos no se guardan. Un archivo local dañado se sustituye por una nueva descarga; una falla al guardar permite continuar con caché en memoria.
- Las solicitudes simultáneas del mismo historial comparten una descarga. Cancelar una búsqueda no cancela otra consulta que todavía necesite esos mismos precios. Los resultados indican cuántos días se obtuvieron desde la caché, cuántos se descargaron y cuántas consultas se compartieron.
- La búsqueda se procesa en segundo plano y cede ejecución entre simulaciones para permitir las consultas y el monitoreo de robots. Hasta tres búsquedas pueden estar pendientes; se procesan una a una.
- Solo se simulan días con historial completo de un segundo en el horario seleccionado. Los días vacíos o incompletos se omiten y se continúa buscando: no cuentan como resultados cero ni entran en los promedios. El reporte indica desde qué fecha se encontraron datos y permite ver las fechas omitidas. Los nombres de archivos y columnas desde/hasta usan la primera y última fecha realmente analizada; la guía conserva también el rango solicitado y todas las fechas omitidas. Si ningún día tiene datos completos, esa moneda informa que no se pudo generar su reporte, y la lista sigue con las demás. Los errores de conexión o del API no se convierten en días sin datos.
- La página puede recuperar el estado de la última búsqueda de esa moneda y tipo en la misma pestaña. Las búsquedas y resultados se mantienen en memoria del servicio, hasta diez trabajos; un reinicio del backend los elimina, pero conserva el historial de precios guardado en disco.
- El informe exportado contiene parámetros, período, costos y estadísticas de las combinaciones que coinciden con los filtros; el criterio y la configuración común están en la guía. Conserva el puesto original del ranking. Es una tabla de resultados; no es el CSV de importación de robots. El reporte Solo archivos exporta todas las combinaciones, sin filtros de tabla.

## Validación del desarrollo

Las pruebas cubren el optimizador, Activation Price igual a 0, filtros, ordenación y exportación. La prueba de navegador verifica el selector de una sola salida, las 1.100 combinaciones iniciales, la tabla sin paginación y la ordenación de todas las filas (también las que quedan fuera de la vista), las explicaciones del resultado diario, filtros, exportación, reutilización de precios, restauración, cancelación y diseño móvil con historial simulado. `scripts/optimization-total-qa.mjs` verifica también los totales, la descarga única, sus nombres, la recuperación y la limpieza del resultado. `scripts/optimization-files-qa.mjs` verifica el modo Solo archivos con el gestor de trabajos real y un historial de prueba, progreso por bloques, descargas, CSV compacto, separación global, recuperación y cancelación.

```powershell
npm test
npm run build
npm run dev:web -- --port 3012 --strictPort
```

Con esa interfaz de prueba abierta, en otra terminal:

```powershell
node --import tsx scripts/optimization-qa.mjs
```

La prueba intercepta las consultas API y utiliza el optimizador real con precios de prueba. No utiliza credenciales, base de datos de operaciones ni órdenes. Las capturas quedan en `.logs/qa/optimization-desktop.png` y `.logs/qa/optimization-mobile.png`.

## Plazo de repetición después de enviar la orden

La espera máxima por intento solo limita el tiempo ANTES de enviar la BUY tras la caída. Una vez enviada, la simulación y el robot mantienen esa misma orden esperando activación y compra; no se reinicia por vencer esos minutos. El ciclo siguiente requiere comprar y vender, respetando la pausa entre compras. Detener y el plazo general siguen vigentes. El buscador solo ofrece variar la espera máxima cuando está habilitada la caída de activación. Los resultados históricos anteriores deben calcularse nuevamente para usar esta regla.
