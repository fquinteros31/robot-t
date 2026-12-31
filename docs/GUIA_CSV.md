# Guía del robot Spot y del CSV

Una fila configura un robot. Importar guarda la configuración; Play inicia su ejecución. Cada tipo usa su propio archivo.

## Empieza aquí: cómo completar el CSV

- Descarga el CSV desde la tabla correcta: robot normal o repetición. Una fila configura un robot; el archivo no contiene precios históricos ni resultados.
- Completa identificación, cuenta, inicio y capital. Usa demo para pruebas locales; revisa entorno antes de activar. No se suma reserva adicional.
- Configura compra principal y venta: Trailing BUY, Activation Price, tipo de salida y caída de venta. Usa los límites de la moneda que muestra el formulario.
- Importa el archivo completo, con encabezados. Importar guarda; no envía órdenes. Revisa el resultado y pulsa Play cuando quieras ejecutarlo. Los archivos antiguos siguen siendo importables y las columnas se reconocen por nombre.

## Caminos del robot normal

- Ruta principal: fija el open y espera los segundos configurados. Evalúa cada límite del open en su modo elegido y, si sigue permitida, envía la BUY principal. Su Activation Price y trailing determinan cuándo compra. Tras comprar usa su salida principal y termina después de vender.
- Ruta de persecución: desde ese mismo open observa su propia caída. Puede enviar su BUY antes de finalizar la espera principal. Usa Activation Price, trailing y salida propios. Una vez iniciada esta ruta, no se enviará después la principal.
- Cancelar la principal por subida o caída del open no desactiva la persecución. Si hay una principal pendiente al dispararse la persecución, confirma su cancelación sin fills. Si hubo cualquier compra, protege la posición y no abre otra BUY. Así se evita duplicar compras.
- Solo persecución omite la ruta principal; la espera y los límites del open quedan inactivos. Al vender termina: no hay compras adicionales automáticas en el robot normal.

## Asegurar tramos

- En Configuración → Asegurar tramos puedes crear, renombrar y duplicar perfiles de hasta 25 tramos. Deja desmarcadas las filas que no uses. Ordena las subidas de menor a mayor. En cada robot marca Asegurar tramos y elige un perfil.
- La subida de activación y el precio del stop fijo se calculan desde el promedio ejecutado de la compra, antes de comisiones. Ejemplo: compra a 100, subida 1%, stop de ganancia 0,4%. Al observar 101 se intenta proteger en 100,40. El precio de ejecución puede variar.
- El robot confirma su venta inicial y después avanza al mayor tramo observado. Conserva un stop mejor si el nuevo stop o el trailing estimado lo debilitarían. Un trailing nativo comienza con las operaciones posteriores a su envío y sigue su propio máximo.
- Si se pierde un pico en vivo, el robot recupera el máximo posterior a la compra desde las velas de Binance. El tramo alcanzado aparece en la tabla y el stop se confirma cuando Binance acepta el cambio con la cotización vigente. Si el precio ya cruzó el stop, queda la protección vigente o se aplica el resguardo si la mejora. Un pico histórico por sí solo no dispara una venta a mercado.
- Si el precio invalida el stop fijo, el resguardo puede colocar un trailing SELL permitido por la moneda. Al recuperar la subida del tramo se vuelve a intentar el stop si mejora la venta activa. La venta a mercado al cruzar el stop es una elección expresa por tramo. Un reemplazo incierto se consulta antes de enviar otra venta.
- La tabla Asegurar tramos muestra la posición, el perfil, el máximo desde la compra, la ganancia o pérdida estimada en columnas de porcentaje y USDT, el tramo actual en su propia columna (0 hasta alcanzar el primero) y la venta confirmada. Pulsa un encabezado para ordenar y vuelve a pulsarlo para invertir el orden. Las lecturas actualizan los valores y conservan el orden elegido. En repetición también se muestra el resultado acumulado realizado de la sesión de Play. Detener conserva la última orden de venta y detiene los nuevos ajustes.
- El Trailing BUY entra primero y la protección queda confirmada cuando Binance acepta la venta. El motor usa las ejecuciones confirmadas de la cuenta si están completas, y consulta Binance si falta alguna. Una salida sin confirmar permanece visible como incidencia.
- Si una venta se cancela, se rechaza o vence mientras el seguimiento está activo, el robot verifica las ejecuciones y el saldo de la posición. Vincula una venta compatible si la identifica con certeza, o restaura automáticamente solo la cantidad pendiente. Usa el stop original o el tramo aplicable. Si el stop fijo ya fue cruzado, usa el trailing de resguardo del tramo o uno basado en el porcentaje de salida del robot y ajustado al rango permitido por Binance. El trailing de resguardo sigue el precio desde que se activa.
- La recuperación vuelve a consultar automáticamente si Binance demora o si todavía falta verificar la posición. El seguimiento pausado o detenido expresamente se puede retomar desde la incidencia.
- Para una compra manual, consulta solo su moneda y elige una compra ejecutada. Vincula su stop existente o indica un precio de stop inicial en USDT. Si cambias la venta manualmente, usa Retomar seguimiento. El robot conserva su compra y los tramos confirmados. Si se vendió una parte, comprueba las ejecuciones antes de proteger la cantidad restante.
- Cada Play conserva una copia de los tramos para esa ejecución y sus ciclos de repetición. Editar un perfil afecta nuevos Play. En Probar robot y Buscar combinaciones se usa el perfil elegido con precios históricos; el histórico no puede reproducir rechazos de Binance ni pérdidas de conexión.
- El CSV incluye el perfil completo en perfil_asegurar_stop_json para poder importarlo en otra instalación. Un archivo anterior o una celda vacía deja la función desactivada.

## Cercanía al mínimo y límites de repetición

- El mínimo usa velas de Binance Spot del mismo par. El historial completo se comparte entre robots y se guarda localmente para reanudar tras un reinicio. En ventanas móviles se usan minutos completos en el interior y segundos en los bordes. El robot solicita los huecos y espera datos completos antes de enviar la compra.
- Cercanía al mínimo pertenece exclusivamente al robot de repetición y se valida antes de cada nueva BUY. Los robots normales no usan esta condición; al importar configuraciones normales antiguas con esos campos, se ignoran. Una ejecución normal antigua que aún esperaba cercanía y no envió orden se detiene para reconfigurarla como repetición; no se abre una compra por retirar ese filtro. Las órdenes ya enviadas mantienen su protección. Desactivada por defecto.
- Rango Últimas horas (ventana móvil): 1 hora equivale a los últimos 60 minutos, 1,5 horas a 90 minutos. La ventana avanza y descarta mínimos antiguos. Admite desde 1 minuto (1/60 hora) hasta 24 horas; se redondea la entrada a minutos. El CSV minimo_ventana_minutos conserva minutos para compatibilidad. Rango Desde fecha y hora de Chile: conserva ese inicio y busca el mínimo desde allí hasta ahora, incluyendo nuevos mínimos. Esa fecha debe ser anterior a la ejecución y, en pruebas históricas, anterior al primer día probado.
- Rango Monto específico (USDT): escribe el mínimo inicial o calcula el de los últimos días y guárdalo como monto editable. Desde el inicio de la sesión, los precios más bajos pasan a ser la referencia de las próximas compras. En una prueba, cada día empieza con el monto inicial configurado.
- Cercanía máxima (%) es la distancia permitida por encima del mínimo: con mínimo 100 y 2%, habilita enviar hasta 102 inclusive. 0 exige estar en el mínimo. La condición habilita el envío del trailing BUY; Activation Price y el rebote configurado determinan cuándo compra.
- Por defecto la cercanía espera SIN LÍMITE hasta cumplir o hasta Detener. El plazo general y las demás protecciones siguen vigentes si se habilitan. Limitar espera de cercanía es opcional; al marcarlo, Espera máxima de cercanía (segundos) es el plazo para que se cumpla: con 300 segundos (5 minutos), si cumple al minuto 2, envía al minuto 2. Si ya cumple al empezar el ciclo, puede enviar inmediatamente. No espera los 5 minutos completos. Con 0 evalúa una vez y, si no cumple, detiene la repetición sin comprar. El reloj se conserva al reiniciar el servicio; nuevos mínimos no lo reinician. Cada ciclo posterior a una venta y su pausa empieza otra espera de cercanía.
- Si Activar después de caída está habilitado, exige simultáneamente caída y cercanía antes de enviar la BUY y vuelve a validarlas tras consultar Binance. Con cercanía activa no reinicia por el antiguo tiempo de espera de caída; el plazo de cercanía controla esa espera. Una BUY enviada ya no se cancela por esta cercanía. Tiempo sin compra después de activar y pérdida de fuerza siguen siendo protecciones independientes.
- Máxima pérdida neta acumulada (%) limita la repetición además del número de compras. Introduce un porcentaje positivo: 3 detiene nuevas compras al acumular -3% o menos, aunque queden compras. Suma los porcentajes netos de operaciones con venta completada, sin redondearlos para decidir; ganancias compensan pérdidas. No es caída desde un máximo ni suma exclusiva de operaciones perdedoras. El acumulado incluye las comisiones conocidas. Las comisiones en otro activo se valoran al procesar el cierre; si no se pueden valorar, no inicia otra compra con este límite activo.
- La pérdida acumulada se conserva entre ciclos, pausas y reinicios del servicio; solo un nuevo Play crea una sesión y contador nuevos. Cada operación se contabiliza una vez. El límite decide después de cerrar la venta y no liquida a mercado una posición abierta: mantiene su protección. Detener, plazo general, subida máxima de sesión, número de compras y pérdida acumulada se aplican conjuntamente; el primero que corresponda impide nuevas compras.
- Probar robot y Buscar combinaciones conservan estos parámetros. Cada día histórico representa una nueva sesión. La prueba individual muestra retornos brutos sin comisiones; el buscador aplica sus costes por lado también al decidir el límite de pérdida, y los exporta con la configuración. Se descarga historial anterior al tramo; con fecha fija usa velas completas de horas/minutos y bordes de segundos sin usar mínimos futuros. Si falta historial, la prueba no inventa un mínimo. En Demo los datos son ficticios. El informe único .md y los CSV conservan rango, fecha, cercanía, plazo y pérdida máxima.

## Pullback y pérdida de fuerza

- Cancelar por tiempo sin compra es opcional para cada entrada: principal, persecución por caída, pullback y cada ciclo de repetición. Cuenta segundos desde la activación del seguimiento del Trailing BUY, no desde guardar, Play, el open ni la espera de inicio. Si Activation Price es positivo, espera alcanzarlo antes de iniciar el plazo; con 0, cuenta desde que comienza el trailing al enviar la entrada. La hora de activación se conserva al reiniciar el servicio; los segundos continúan pasando aunque se cierre la página o se apague el servicio. Binance puede comprar durante una desconexión: al volver, siempre comprueba la orden antes de cancelar o proteger lo comprado.
- Ejemplo: Activation Price alcanzado a las 10:30:12 y plazo de 30 segundos. A las 10:30:42 o después, si la BUY sigue pendiente, solicita cancelarla. Encontrar nuevos mínimos o alcanzar nuevos máximos no reinicia el reloj. Si la compra se confirma al mismo tiempo que la cancelación, protege la compra y no duplica entradas. Si compró parcialmente, cancela el resto pendiente y protege la cantidad comprada. Después de una compra completa este plazo no limita la venta.
- El tiempo sin compra no obliga a habilitar pérdida de fuerza: ambas protecciones se pueden usar separadas o juntas y prevalece la primera condición alcanzada, además de Detener, plazo general y las protecciones existentes. La expiración retira solo esa ruta del robot normal y permite observar rebotes alternativos no intentados; si expira el pullback, puede esperar el rebote profundo desde apertura. En repetición detiene nuevas compras de la sesión y conserva cualquier protección de venta; no reinicia automáticamente otra BUY después de esta cancelación. Cada ruta inicia su propio reloj al activarse.
- El check Cancelar por tiempo sin compra está junto a Activation Price. Desmarcado por defecto; al marcar propone 30 segundos editables, entero entre 1 y 86400. Vacío en CSV o columna ausente desactiva, 0 es inválido. Simulaciones, buscador de combinaciones y el informe único .md conservan los valores independientes de cada ruta. Guardar no cambia los robots ya activos: configura antes de otro Play.
- Rebote desde máximo (pullback) es opcional y exclusivo del robot normal. Observa el mismo open fijo que la persecución por caída, independientemente de Esperar inicio. Exige una subida mínima desde el open y después una caída mínima desde el máximo observado. Alcanzar esa caída solo envía su trailing BUY: no compra inmediatamente. Tiene Activation Price, Trailing BUY y salida propios; si sigue bajando, el trailing sigue los nuevos mínimos.
- Ejemplo: open 100, subida mínima 3%, subida máxima 10%, caída mínima 2%, caída máxima 8%. Después de subir a 106, tocar 103,88 habilita el pullback. Su máximo de corrección queda fijo en 106 desde ese momento. Si alcanza 97,52 antes de comprar, invalida la ruta. Superar 110 antes de comprar también la invalida. La subida máxima se supera estrictamente; los límites de caída incluyen igualdad. Cada ruta alternativa tiene un único intento por Play.
- Persecución desde apertura y pullback pueden observarse simultáneamente. Omitir compra principal (solo rebotes) permite usar una o ambas sin principal; el CSV conserva el nombre solo_persecucion. Si ambos disparan juntos, tiene prioridad la persecución desde apertura. Antes de cambiar de ruta confirma que la BUY anterior está cancelada y sin compras. Si no puede confirmar su estado, no abre otra. Cualquier compra parcial o completa conserva la salida de la ruta que compró. Al iniciar una alternativa ya no se envía la principal.
- Si el pullback se invalida o pierde fuerza sin comprar, la persecución profunda desde apertura puede seguir esperando su propia caída. La referencia continúa siendo el open original. Invalidar el pullback no lo rearma. Si no queda ninguna ruta disponible, termina sin compra. Detener y el plazo general siguen prevaleciendo.
- Cancelar por pérdida de fuerza es opcional e independiente para principal, persecución, pullback y repetición. Después de alcanzar Activation Price fija el precio observado al activar el seguimiento: no cambia con máximos posteriores. Si cae el porcentaje configurado antes de comprar, cancela la BUY pendiente. Con Activation Price 0 se permite igualmente y fija la referencia al comenzar el seguimiento del Trailing BUY. No exige un plazo ni depende de Esperar inicio. Una compra ya ejecutada conserva su protección. En repetición esta cancelación detiene nuevas compras de esa sesión.
- Ejemplo de pérdida de fuerza: Activation Price alcanzado a 105 y protección 2% fijan 102,90. Subir después a 110 no mueve ese umbral. Con Activation Price 0 y seguimiento iniciado a 100, el mismo 2% fija 98. Las comprobaciones usan precios observados con el backend conectado; no reconstruyen movimientos no observados.
- Las nuevas opciones parten desactivadas. Probar robot y Buscar combinaciones comparten esta lógica y permiten variar los umbrales, trailing, activación, salida y pérdida de fuerza de cada ruta habilitada. El informe único .md incluye la configuración completa y los resultados. Las columnas nuevas son opcionales al importar CSV anteriores; con pullback_activo=1 deben completarse sus parámetros. Los controles deshabilitados de la principal no se aplican al omitirla.

## Valores iniciales del formulario

- Repetición nueva: monto 50 USDT, Trailing BUY 2%, Activation Price 0, Trailing SELL 1%, máximo de 2 compras y plazo por intento de 2 minutos activados. Espera entre compras 0 y plazo general desactivado; al habilitarlo propone 240 minutos.
- Ambos tipos parten con inicio inmediato. Al programar se propone 10:29:50 de Chile. Si el servicio llega con más de un minuto de atraso, omite el inicio. Mantén el servicio y el equipo encendidos.
- Estos son valores del formulario NUEVO. Las filas de ejemplo muestran otras estrategias y no reemplazan automáticamente sus valores. Un campo vacío en CSV NO adopta el valor del formulario: sigue la regla de su columna.

## Número: grupos de prioridad según las pruebas

- La columna numero del CSV representa el grupo de prioridad que asignas según qué tan bien resultó cada configuración en tus pruebas.
- Grupo 1: resultados más favorables en las pruebas; mayor prioridad para revisar y considerar su activación.
- Grupo 2: resultados intermedios; prioridad media.
- Grupo 3: resultados más o menos o menos favorables; menor prioridad.
- Puedes asignar el mismo número a varios robots: todos pertenecen al mismo grupo. Ordénalos por N.º de menor a mayor para ver primero el grupo 1, después el 2 y luego el 3. El ID normal se forma con moneda e inicio; el de repetición añade |REPETICION.
- El grupo se asigna manualmente a partir de tus pruebas y puede actualizarse al obtener nuevos resultados. Sirve para organizar la tabla; no modifica el horario, las condiciones de compra, el monto ni la ejecución automática de los robots.

## Activation Price: porcentaje o precio USDT

- Guardar o importar una configuración no envía órdenes. Si Binance no responde por un fallo temporal de conexión, reloj o límite de consultas, se puede guardar y completar la validación al ejecutar. Los errores conocidos de parámetros, símbolos y credenciales se siguen rechazando. Antes de enviar cualquier compra, Play comprueba permisos, saldo, cotización y filtros vigentes; una activación pendiente por desconexión se muestra en la cola y puede cancelarse.
- Activation Price es una condición para empezar a seguir el precio con Trailing BUY. Alcanzar la activación no compra automáticamente: después Binance debe observar el rebote indicado en trailing_compra_pct.
- none: sin activación. Binance sigue el mínimo desde que recibe la orden. Activation Price está siempre visible en el formulario, con 0 por defecto. valor_activacion=0 desactiva esta condición también si el CSV indica percent o price; no hace falta habilitar una casilla.
- percent: valor_activacion es un porcentaje positivo. percent con 0.3 significa +0,3% sobre el open fijo con Esperar inicio; sin esa opción, sobre el precio al enviar la entrada. Si el precio de inicio es 100 USDT, el objetivo es 100,30 USDT; si es 200 USDT, es 200,60 USDT. Se redondea hacia arriba al paso de precio permitido. Escribe 0.3 para 0,3%, no 0.003 ni 30.
- price: valor_activacion es un precio absoluto en USDT por moneda. price con 65000 significa 65.000 USDT por BTC, no un 65.000% ni un capital de 65.000 USDT. Ese objetivo no cambia al variar la cotización. Al ejecutar debe superar el precio de inicio; al crear o importar solo se validan el valor positivo y los límites y pasos permitidos.
- En un robot programado, la activación porcentual se calcula con el precio al llegar la hora de inicio, no con el precio al importar ni al pulsar Play antes de esa hora. El modo exacto conserva los USDT configurados. inicio es la hora en America/Santiago; modo_activacion y valor_activacion definen la condición de precio.
- modo_capital=percent y modo_activacion=percent son opciones independientes: el primero indica qué porcentaje del saldo usar; el segundo indica cuánto debe subir el precio para activar el seguimiento.

## Cancelación por caída y plazo general en minutos

- El plazo general cancelacion_minutos no reinicia el reloj al cambiar de principal a persecución ni en ciclos de repetición. Al vencer, detiene entradas pendientes y conserva la salida si ya compró.
- Compra principal: Esperar inicio (segundos) conserva el open de la hora programada o del inicio inmediato, y retrasa solamente el envío de la principal. 0 envía sin espera y deshabilita sus límites del open. Los límites Subida fuerte desde el open (%) y Caída desde open (%) son opcionales, independientes y exclusivos de la principal. Con open 100 y subida 2%, el límite superior es 102; con caída 2%, el inferior es 98. La igualdad alcanza el límite.
- Cada límite ofrece dos modos. Al tocar el límite (CSV touch; predeterminado): cancela la principal al observar el precio superior o más, o inferior o menos, aunque luego se recupere. Mientras una BUY principal esté pendiente sin compra, el modo touch sigue vigilando. Al terminar la espera (CSV at-start): solo comprueba el precio actual inmediatamente antes de enviar la BUY principal, después de esperar y validar; no cancela por cruces anteriores y deja de evaluarse después del envío. Ejemplo: open 100, subida 2%, espera 30 segundos; sube a 102,50 y vuelve a 101,50 antes del envío. touch cancela; at-start permite la principal. Si al enviar sigue en 102 o más, ambos cancelan. Para caída 2%, bajar a 97,50 y recuperar 98,50 funciona de forma simétrica.
- Los límites del open cancelan SOLO la principal. Si hay persecución por caída configurada, permanece armada; no se cancela por esos límites. Su disparador cancelacion_caida_pct es independiente del nuevo cancelacion_caida_open_pct. La persecución puede activarse y enviar su trailing BUY antes de terminar Esperar inicio, para seguir los rebotes fuertes. Si inicia persecución, ya no se enviará después la principal. Si había una BUY principal pendiente, primero confirma su cancelación sin fills. Una compra parcial o completa se protege y no abre otra compra por persecución. La salida de una compra existente se conserva.
- Solo persecución omite la principal y por eso no aplica ni Esperar inicio ni sus límites del open. La persecución mantiene su Activation Price, Trailing BUY y salida propios. Tocar un límite o alcanzar la caída no equivale a una compra: Binance debe observar el rebote del trailing. La cancelación general y Detener siguen deteniendo ambas rutas. Solo se evalúan precios observados; no se reconstruyen cruces durante una desconexión.
- La opción Segunda oportunidad tras vender la compra principal fue eliminada: un robot normal termina después de su venta. No genera compras automáticas adicionales, tampoco si una configuración o CSV anterior la tenía marcada. Sus columnas antiguas se aceptan al importar y se ignoran; no aparecen en nuevas exportaciones. Las órdenes ya enviadas por versiones anteriores conservan su seguimiento y protección. Las tareas antiguas aún no enviadas se retiran sin enviar órdenes.
- En Buscar combinaciones solo aparecen parámetros activos. Para variar Esperar inicio incluyendo 0 debes desactivar Cancelar por subida fuerte; con esa cancelación marcada todos los tiempos de espera de la búsqueda deben ser positivos. Una configuración de compra principal omitida no permite variar sus parámetros; la búsqueda usa los parámetros propios de persecución.
- Detener nuevas compras por subida es una protección opcional exclusiva de repetición. Fija el precio del primer inicio de cada sesión de Play; si está programado, usa el open del segundo programado. Al observar la subida configurada desde esa referencia, desactiva la repetición: cancela la BUY pendiente sin comprar otra vez. Si hubo compra parcial, cancela el resto pendiente y protege lo comprado; si ya hay una venta, la conserva. También vigila durante la pausa entre compras. Funciona con ambas referencias de caída y sin condición de caída. No reinicia la referencia al vencer un intento, cambiar el máximo móvil, vender, empezar otro ciclo o reiniciar el servicio. Una bajada posterior no reanuda las compras; solo un nuevo Play toma un precio inicial nuevo.
- Ejemplo de protección de sesión: inicio a 100 y límite de subida 8%. Si observa 108 o más se detiene, aunque después caiga a 104,50 y cumpla la condición de caída desde un máximo. Alcanzar el límite detiene la sesión completa; no es un precio máximo temporal de compra. La comprobación usa cotizaciones observadas, no garantiza detectar movimientos entre consultas o con el servicio apagado. Durante una desconexión no abre otro ciclo sin validar el precio. Se conservan el precio y la marca de detención guardados al reiniciar. Desactivada por defecto; el 8% propuesto al marcar es un ejemplo editable. Campo CSV detener_subida_sesion_pct: vacío/ausente desactiva; un porcentaje positivo lo habilita. Disponible en Probar robot, Buscar combinaciones y el informe .md. Una prueba histórica crea una sesión por día. Guardar cambios no modifica la ejecución que ya está activa; configura antes de un nuevo Play.
- Referencia de la caída permite elegir dos modos en repetición, solo al activar Activar después de caída. Precio al comenzar cada intento (CSV referencia_caida=inicio_intento; predeterminado para configuraciones antiguas): referencia fija. Ejemplo: inicio 100, caída 5%, habilita en 95. Si pasa el plazo_loop_minutos sin caída, toma el precio de ese momento y comienza otra espera. Sin plazo conserva la referencia. Máximo de una ventana móvil (CSV referencia_caida=maximo_movil): compara el precio actual con el máximo observado en los últimos periodo_maximo_minutos; por defecto 5. No crea intentos nuevos por tiempo ni usa plazo_loop_minutos. La ventana avanza y descarta precios vencidos. Ejemplo: sube de 100 a 110 y cae 5% desde ese máximo a 104,50; habilita la BUY aunque siga sobre 100, si 110 todavía está dentro de la ventana.
- La ventana móvil solo reúne cotizaciones desde que comienza cada espera, también después de vender y cumplir la pausa entre compras. Durante los primeros minutos usa el período parcial disponible; no consulta precios anteriores a esa espera. Conserva las observaciones al reiniciar el servicio y descarta las vencidas, pero no reconstruye movimientos mientras estuvo apagado. El máximo corresponde a precios observados por el robot, no a todos los trades de Binance. Al salir un pico de la ventana, una caída desde ese pico ya no activa. Alcanzar la caída solo envía el trailing BUY; necesita su rebote para comprar, luego conserva la salida y no repite hasta vender. Se aplican plazo general, Detener y máximo de compras. La selección y el período están también en Probar robot y Buscar combinaciones; el informe .md y el CSV conservan el modo elegido.
- activar_despues_caida_pct es opcional y exclusiva de repetición: vacío desactiva la espera por caída; usa la magnitud de la caída, mayor que 0 y menor que 100. Por defecto se propone 5. Se admiten valores negativos en CSV anteriores. Con referencia Precio al comenzar cada intento (predeterminada), fija el precio inicial y espera esa caída antes de enviar el trailing BUY. El tiempo por intento solo limita esta espera antes del envío; si vence, comienza otra espera con referencia nueva, sin consumir cupo. Una vez enviada la BUY, ese plazo deja de aplicarse: espera Activation Price, rebote, compra y venta, aunque pasen más minutos. Después de vender y cumplir la espera entre compras comienza otro ciclo. Conserva máximo de compras, Detener y plazo general. Disponible también en Probar robot.
- espera_entre_compras_minutos es opcional y exclusiva de repetición. Vacío o 0 reinicia sin pausa; acepta minutos decimales. Por ejemplo, con 3 compras y espera 5, después de cada venta completada espera 5 minutos antes del siguiente intento. Reinicios sin compra por tiempo reinician sin esa pausa. La espera se conserva al reiniciar el servicio y no reinicia el plazo general; Detener o alcanzar el máximo impide nuevas entradas.
- En el robot normal con Esperar inicio, la referencia queda fija en el open del inicio; sin esa opción, cuando se envía la primera entrada, por ejemplo a las 10:30. No cambia al alcanzar Activation Price, al seguir un mínimo ni al iniciar la persecución. En repetición con referencia de inicio, se fija al comenzar cada intento; con máximo móvil sigue el máximo observado que todavía pertenezca a la ventana. En un inicio programado se usa el precio al llegar la hora, no al guardar o pulsar Play.
- El plazo general detiene nuevas compras y ciclos. Si hay una entrada pendiente, cancela y confirma el resultado; no inicia una persecución por vencimiento. Si ya compró, conserva su salida en Binance. Una compra parcial se protege al confirmar la cancelación del saldo pendiente.
- En el robot normal, la caída solo aplica a la primera entrada sin compra. Una compra parcial o completa impide la persecución. La persecución espera su propio Activation Price (si es positivo), el rebote y el plazo general; no vuelve a aplicar cancelación por caída.
- Estas cancelaciones requieren el backend encendido y conexión. La caída se comprueba mediante cotizaciones observadas, aproximadamente cada segundo; no garantiza capturar movimientos entre lecturas. Si falla una lectura, no se cancela usando un precio viejo.
- Solo los archivos del formato antiguo con plazo_segundos se migran a caída 2% y plazo general 120 minutos; los archivos actuales conservan 0 y vacíos. La salida antigua se copia a la persecución. Se elimina el antiguo plazo de la primera compra; la ventana opcional ahora se configura en minutos y es exclusiva del loop.

## Robots normales y robots de repetición

- Persecución por caída es una ruta independiente del robot normal. Al habilitarla aparece Caída para iniciar persecución (%), medida desde el open inicial. Con open 100 y caída 4%, 96 habilita la persecución, incluso si todavía faltan segundos para la principal. Se vuelven a comprobar permisos, filtros y precio antes de enviar. Usa los parámetros de su propio bloque; no los límites del open ni la espera de la principal.
- Solo persecución permite omitir la principal por completo. La compra principal, su salida, Esperar inicio y los límites del open quedan inactivos. Si compra por principal o por persecución, protege la posición con la salida correspondiente y termina después de vender. No existe segunda oportunidad.
- En Probar robot → Buscar combinaciones puedes activar Solo persecución directamente en el buscador y comparar listas de caídas, Trailing BUY y Trailing SELL de persecución. Por ejemplo, caídas 1; 2; 3, BUY 0.5; 1 y SELL 1; 2 prueban 12 alternativas. También puedes variar su Activation Price o seleccionar Stop Loss. En Solo persecución se omite la principal; la tabla y el informe .md identifican la caída y los parámetros realmente probados. Probar esta combinación conserva el modo y sus valores sin activar un robot real.
- Persecución por caída: solo existe en robots normales y requiere cancelación por caída. Puede usarse con none, percent o price. Al alcanzar la caída sin compra, confirma la cancelación de la primera entrada antes de enviar un único segundo intento.
- La persecución tiene Activation Price propio: modo_activacion_persecucion y valor_activacion_persecucion (0 = sin activación). Tiene su propio trailing_segunda_pct y su propia salida: modo_venta_persecucion (stop o trailing) y venta_persecucion_pct. Si compra el primer intento, se usa la salida principal; si compra la persecución, se usa la salida de persecución. El capital y el porcentaje destinado a vender se conservan.
- Robot de repetición: se crea con su botón propio y aparece en una tabla separada. Usa el mismo Trailing BUY y Stop Loss o Trailing SELL en cada ciclo, con Activation Price opcional (0 = sin activación) y sin persecución por caída. Repite después de vender o de reiniciar por tiempo por intento. Sin protección de pérdida de fuerza no cancela el trailing BUY por una bajada de precio. La cancelación general detiene todos los intentos.
- La repetición inicia otro ciclo después de una venta completada, hasta alcanzar el máximo de compras, Detener o el plazo general. La hora programada solo aplica al primer ciclo. Activar después de caída sigue disponible: espera la bajada antes de enviar el trailing, y una bajada posterior no reinicia el intento.
- maximo_compras es opcional y exclusivo de repetición: entero positivo hasta 1000000, vacío sin límite de compras. Con 2, permite dos órdenes que compran por activación con Play. Cancelar un intento sin compra no consume cupo. Una orden con varios fills o compra parcial cuenta una sola vez. Al alcanzar el máximo, conserva la salida de esa compra y no abre nuevas entradas, aunque aún quede plazo general. Play posterior inicia una serie nueva y reinicia este contador; un reinicio del servidor conserva el progreso.
- plazo_loop_minutos es opcional y exclusivo de repetición: minutos decimales desde 1 segundo (1/60 minuto) hasta 1440; vacío sin límite. Por defecto, 2 minutos. Solo limita la espera de caída ANTES de enviar la BUY; no cancela ni reinicia una orden ya enviada. Ejemplo: inicia a las 10:30 con 5 minutos y envía la BUY a las 10:34; puede comprar después de las 10:35 y mantiene su salida hasta vender. Si no hay espera de caída o se eligió Máximo de una ventana móvil, no se utiliza este plazo. Detener y el plazo general siguen pudiendo cancelar una entrada pendiente; una compra confirmada conserva su protección. No se reinicia el plazo general. Los CSV antiguos mantienen sus valores, con esta nueva regla.
- Detener apaga el loop y la persecución. Si aún no compró, cancela la entrada. Si ya compró, conserva exactamente la salida alojada en Binance. Una compra parcial se protege después de confirmar la cancelación del saldo pendiente.

## Reglas de importación y archivos anteriores

- Archivo UTF-8 separado por comas, con nombres de columna en la primera línea. Los encabezados deben conservar su escritura exacta; los archivos antiguos y otro orden de columnas siguen siendo compatibles porque se leen por nombre.
- Escribe decimales con punto: 0.3 = 0,3%. No agregues % ni unidades al valor. Los booleanos usan 1 (sí) o 0 (no). La coma del CSV separa columnas, no decimales.
- Un ID ya existente actualiza la configuración; uno nuevo crea otro robot. No dupliques IDs en el archivo. No se cambia la moneda ni el tipo de un robot existente. Detén su ejecución antes de actualizarlo desde CSV.
- Los campos de un bloque desactivado se ignoran. Al activarlo, completa sus campos requeridos. Usa none con valor 0 como forma clara de indicar que no quieres Activation Price.
- Solo los CSV del antiguo formato con plazo_segundos se migran a caída 2% y plazo general 120 minutos. Los CSV actuales conservan los ceros y vacíos según el diccionario. reserva_pct de archivos antiguos se ignora.
- Los CSV antiguos de repetición con plazo_loop_segundos mantienen su duración: 120 segundos equivale a 2 minutos. No mezcles plazo_loop_segundos y plazo_loop_minutos en un mismo archivo.

## Rangos permitidos y cómo corregir un valor inválido

- Los porcentajes de Trailing BUY, Trailing BUY de segunda entrada y Trailing SELL admiten como máximo dos decimales, en pasos de 0,01%. Por ejemplo, 0,22% y 0,23% respetan la precisión; 0,225% se rechaza y no se redondea automáticamente. Además deben estar dentro del rango de la moneda. En CSV escribe 0.22 o 0.23, nunca 0.225. Esta regla corresponde al trailing: un precio exacto de Activation Price en USDT usa el paso de precio de su moneda y puede requerir más decimales.
- Trailing BUY y Trailing SELL son porcentajes de movimiento, no precios en USDT. El mínimo y máximo dependen de la moneda, del entorno y del lado BUY o SELL. El formulario consulta estos límites y los muestra debajo de cada campo.
- Ejemplo: si Trailing BUY permite de 0,10% a 20%, en pasos de 0,01%, puedes usar 0,10%, 0,11%, 0,12% y hasta 20%. No puedes usar 0,05% porque queda por debajo del mínimo; tampoco 0,105% porque no respeta el paso. Este rango es un ejemplo: revisa el de tu moneda.
- La segunda entrada de persecución respeta los mismos límites BUY. La salida Trailing SELL usa sus propios límites: no copies automáticamente el rango BUY. El formulario bloquea Guardar cuando hay un trailing inválido y explica el motivo; los valores no se corrigen silenciosamente.
- Activation Price en precio exacto se expresa en USDT: al guardar debe ser positivo y respetar el mínimo, máximo y paso de precio de la moneda. Se permite guardarlo aunque no supere la cotización actual: esa comparación se hace al ejecutar. Con Activation Price activado, el porcentaje debe ser mayor que 0%; 0 desactiva la condición en los tres tipos de entrada; por ejemplo, percent con 0.3 significa +0,3% sobre el precio al iniciar la ejecución, no un precio fijo de 0,3 USDT. El precio calculado se redondea hacia arriba al paso permitido para que el redondeo no elimine la subida. Stop Loss no es un trailing: su porcentaje debe ser mayor que 0 y menor que 100; el formulario permite de 0,01% a 99,99%.
- Al crear, editar o importar un CSV se comprueban los rangos de los trailings, los límites estáticos del precio exacto y las cantidades estimadas de compra y venta con la cotización actual, sin exigir que Activation Price ya sea ejecutable. La segunda entrada también se valida. Un CSV con errores indica todas las filas y monedas afectadas y no guarda ninguna configuración. El cambio de monto para todos también se valida antes de guardar. Al pulsar Play y al iniciar una ejecución programada se comprueban la activación y los filtros con los precios, saldos y permisos de ese momento. Si una configuración antigua tiene 0,05% y el mínimo del trailing es 0,10%, edítala y elige un valor permitido antes de activarla.
- En el CSV usa punto decimal y escribe porcentajes como números: 0.10 significa 0,10%, no 10%. No agregues el signo %. Los CSV con valores fuera del rango de la moneda se rechazan antes de guardar las configuraciones.

## Informes y robots de estrategia

- En Informes puedes buscar un par Spot aunque nunca lo hayas operado. Las capturas usan velas de 15 s, 1 min, 5 min, 1 h y 4 h, con cortes y cobertura propios. Guarda la captura desde Informes para abrirla o exportarla desde la biblioteca.
- Rango usa precios en USDT para el piso y el techo. La zona de compra es una fracción de esa banda. Una ruptura del límite duro, un cierre fuera de banda, datos perdidos o el plazo del BUY pueden iniciar una cancelación. Las compras ya ejecutadas conservan su protección por tramos.
- Caída rápida y Rebote bajista usan un evento y su mínimo como referencia. El rebote y el límite de persecución se indican en porcentajes. Las propuestas caducan. Actualiza la señal cuando cambie el precio, la cuenta o el perfil de tramos.
- Desde Probar robot puedes evaluar parámetros con bandas recalculadas, reproducir una señal con sus niveles originales u observar decisiones. El simulador de 1 s compara recorridos intravela y costos. Un historial incompleto detiene la evaluación.
- En el editor, Observar señal en vivo usa el mercado público de Binance Spot. Comprueba que haya una operación reciente y velas cerradas consecutivas. Tras una desconexión espera a recuperar el contexto antes de mostrar la señal. La observación está disponible en modo local y no tiene permiso para crear órdenes.
- La puntuación resume el encaje y las métricas de una muestra histórica. Revisa cuántos casos independientes hay, la sensibilidad a costos y demoras y la peor caída antes de comparar resultados.
- Retroceso alcista requiere cuatro máximos ascendentes en cinco bloques de cuatro horas y retorno positivo en 24 h. Busca una corrección de 1 a 3 % desde un máximo confirmado de 60 min y exige dos cierres crecientes de un minuto. El soporte previo, el margen después de costos y el plazo de 15 min limitan la señal.
- Ruptura congela el techo de las cuatro horas anteriores al primer cierre por encima del nivel. Exige un segundo cierre y una comprobación posterior que respete el techo como soporte dentro de diez minutos. Se descarta si falta volumen, el precio pierde el nivel o supera la extensión permitida. El volumen relativo se expresa como múltiplo, por ejemplo 1,5×.
- Recuperación de soporte parte de un piso de cuatro horas con al menos dos visitas independientes. Busca un barrido de hasta 1 % bajo el piso, tres cierres consecutivos de un minuto por encima y una comprobación posterior que lo respete. La ventana dura diez minutos y el techo previo limita cuánto se puede pagar por la entrada simulada.
- Las familias disponibles se pueden guardar y simular en modo local. Retroceso alcista, Ruptura y Recuperación de soporte son experimentales y utilizan compra única simulada. Demo, Testnet y Real mantienen la activación deshabilitada mientras se valida la recuperación de órdenes. Las configuraciones de estrategia quedan fuera del CSV clásico.

## Qué significa 0 y cuándo dejar vacío

| Campo | Valor | Significado |
| --- | --- | --- |
| Activation Price principal o repetición | valor_activacion=0 | Sin Activation Price, incluso con modo percent o price. |
| Activation Price de persecución | valor_activacion_persecucion=0 | Sin Activation Price de persecución, incluso con modo percent o price. |
| Caída de persecución | cancelacion_caida_pct=0 o vacío | Ignorada sin persecución; con persecución activa debe ser positiva. |
| Espera de repetición | espera_entre_compras_minutos=0 o vacío | Sin pausa entre una venta y la próxima entrada. |
| Plazos, máximo de compras y espera por caída | Vacío = sin límite o condición; 0 es inválido | Aplica a cancelacion_minutos, plazo_loop_minutos, maximo_compras y activar_despues_caida_pct. |
| Trailing BUY y salida | 0 es inválido | No se pueden desactivar con 0: deben respetar su rango permitido. |

## Combinaciones permitidas

| Activación | Plazo | Persecución por caída | Tipo | Permitida | Qué ocurre |
| --- | --- | --- | --- | --- | --- |
| none, percent o price | Opcional | 0 | Normal | Sí | Principal con espera y límites del open opcionales; compra, vende y termina. |
| none, percent o price | Opcional | 1 | Normal | Sí | Caída de persecución independiente; puede adelantarse a la principal y conserva su propia salida. |
| none, percent o price | Opcional | 0 | Repetición | Sí | Cada ciclo admite Activation Price. Repite tras vender o vencer el intento; respeta máximo de compras y plazo general. |

## Diccionario del CSV · Robots normales

### 1. Identificación y cuenta

| Columna | Formato y vacíos | Qué configura |
| --- | --- | --- |
| id | Texto; obligatorio | Identidad del robot: MONEDA\|INMEDIATO o MONEDA\|HH:mm:ss. Repetición añade \|REPETICION. Ejemplos: BTCUSDT\|INMEDIATO y BTCUSDT\|10:29:50\|REPETICION. Debe coincidir con moneda, inicio y tipo. |
| numero | Entero; obligatorio | Prioridad manual para ordenar la tabla. Recomendación: 1 = mejores resultados en tus pruebas, 2 = intermedios, 3 = menores. Puede repetirse; no activa robots automáticamente. |
| entorno | demo, testnet o real; obligatorio | Cuenta donde se ejecutará. demo usa fondos ficticios; testnet y real requieren credenciales. real puede enviar órdenes con dinero real. |
| moneda | Par USDT; obligatorio | Por ejemplo BTCUSDT. También admite BTC o BTC_USDT y los normaliza a BTCUSDT; usa la forma normalizada en id. La moneda queda fija después de crear el robot. |

### 2. Inicio, capital y límites comunes

| Columna | Formato y vacíos | Qué configura |
| --- | --- | --- |
| inicio | HH:mm:ss o vacío | Hora diaria de Chile (America/Santiago), por ejemplo 10:29:50. Vacío = iniciar al procesar Play. No es un Activation Price. Play debe pulsarse antes de la hora de hoy. |
| modo_capital | amount o percent; obligatorio | amount = monto fijo en USDT. percent = porcentaje del saldo USDT Spot total al procesar Play; queda fijado para esa ejecución. No es el porcentaje de activación. |
| monto | Número positivo; obligatorio | Capital según modo_capital. amount con 100 = 100 USDT; percent con 10 = 10% del saldo Spot. En percent no puede superar 100. No se añade reserva adicional. |
| respaldo_saldo_pct | De 0,01 a 100; opcional | Solo con modo_capital=amount. Si el monto supera el saldo libre al enviar, usa este porcentaje del saldo total USDT Spot, limitado al saldo libre. Una columna ausente o vacía conserva el monto fijo. |
| porcentaje_vender | Mayor que 0 y hasta 100; obligatorio | Porción de la posición que venderá la salida: 100 = toda la posición administrada. Si es menor que 100, la parte restante queda sin administrar. Se conserva en persecución y segunda oportunidad. |
| venta_parcial_confirmada | 1 o 0; obligatorio | Usa 1 para confirmar una venta menor que 100%. Con porcentaje_vender=100 puedes usar 0. No habilita la segunda oportunidad. |
| cancelacion_minutos | Entero de 1 a 525600 o vacío | Plazo general desde el inicio real de la primera entrada. Vacío = sin plazo; 0 es inválido. Persecución, segunda oportunidad, repetición y esperas no reinician el reloj. Al vencer, no abre nuevas compras y conserva la salida si ya compró. |

### 3. Compra principal y su venta

| Columna | Formato y vacíos | Qué configura |
| --- | --- | --- |
| trailing_compra_pct | Rango BUY de la moneda; obligatorio | Rebote desde el mínimo observado que dispara la compra. 0.5 = 0,5%, no 50%. Admite hasta 2 decimales y pasos de 0,01%; además debe respetar el rango BUY de esa moneda. 0 no desactiva el trailing: es inválido. |
| modo_activacion | none, percent o price; obligatorio | Modo del Activation Price principal o de cada ciclo. none = sin condición de activación; percent = subida porcentual desde el open con Esperar inicio; sin esa opción, desde el precio al enviar la entrada; price = precio exacto en USDT. La activación inicia el seguimiento; todavía debe ocurrir el rebote del Trailing BUY. |
| valor_activacion | 0 o valor positivo; obligatorio | 0 = sin Activation Price, incluso si modo_activacion indica percent o price. Con percent, 0.3 = +0,3%; desde 100 USDT activa en 100,30 USDT. Con price, 65000 = 65.000 USDT por moneda. El precio exacto debe respetar los pasos de Binance y superar la cotización al enviar la entrada. |
| modo_venta | stop o trailing; obligatorio | Salida de la compra principal o de cada ciclo. stop = Stop Loss Market desde el precio promedio de compra. trailing = Trailing SELL que sigue el máximo después de comprar. |
| venta_pct | Porcentaje positivo; obligatorio | Caída que dispara la salida. En stop: mayor que 0 y menor que 100. En trailing: rango SELL de la moneda, hasta 2 decimales y pasos de 0,01%. 0 no desactiva la salida: es inválido. |
| cancelacion_caida_pct | Mayor que 0 y menor que 100 con persecución activa | Disparador independiente de persecución desde el open inicial. Con open 100 y 4%, 96 habilita su trailing BUY, incluso antes de terminar esperar_inicio_segundos. Si no hay persecución, se ignora. No es el límite cancelacion_caida_open_pct de la compra principal. |
| esperar_inicio_segundos | Entero de 0 a 86400; opcional | Solo robot normal. Fija el open a la hora programada (o al iniciar Ahora) y espera estos segundos antes de enviar una BUY. 0 = sin espera. No cambia el open ni los cálculos de caída/subida. El trailing de Binance comienza al recibir la orden; no reconstruye mínimos previos. Columna ausente o vacía conserva el comportamiento anterior. |
| cancelacion_subida_pct | Mayor que 0 y hasta 10000; opcional | Solo robot normal con esperar_inicio_segundos mayor que 0. Con 0, vacío o columna ausente no se permite habilitar esta cancelación. Cancela si observa esta subida desde el open fijo mientras no haya comprado, durante la espera o la principal pendiente. Las rutas de rebote siguen independientes; no altera una venta existente. Vacío = desactivado. |
| modo_cancelacion_subida | touch o at-start; opcional | Solo con cancelacion_subida_pct activo. touch (predeterminado) cancela la principal al observar el límite, aunque luego se recupere; at-start comprueba solo el precio al enviar la principal después de la espera. No limita la persecución. |
| cancelacion_caida_open_pct | Mayor que 0 y menor que 100; opcional | Límite inferior de la compra principal desde el open fijo. Requiere esperar_inicio_segundos mayor que 0 y principal habilitada. Ejemplo: open 100 y 2% fijan 98. Independiente de cancelacion_caida_pct, que pertenece a persecución. Vacío = desactivado. |
| modo_cancelacion_caida_open | touch o at-start; opcional | touch cancela la principal al observar el precio inferior o menos. at-start permite recuperaciones anteriores y comprueba solo al enviar la principal tras esperar. El límite incluye la igualdad. La persecución sigue independiente. |
| perdida_fuerza_pct | Opcional; completar si el bloque está activo | Opcional en principal y repetición. Caída desde el precio al activar el trailing; con Activation Price 0, desde el comienzo de seguimiento. No necesita tiempo. Vacío desactiva. |
| activacion_sin_compra_segundos | Entero de 1 a 86400; opcional | Plazo propio de principal o cada ciclo de repetición: segundos desde que activa el Trailing BUY sin comprar. Con Activation Price 0, desde el inicio del seguimiento; antes de una activación positiva no cuenta. Al vencer confirma cancelación y protege cualquier compra. Independiente de pérdida de fuerza y plazo general. Vacío o columna ausente = desactivado; 0 es inválido. |

### 4. Persecución por caída

| Columna | Formato y vacíos | Qué configura |
| --- | --- | --- |
| persecucion_unica | 1 o 0; obligatorio | Nombre técnico conservado por compatibilidad: en pantalla es Persecución por caída. 1 = un único intento alternativo tras cancelar la entrada principal por caída; requiere cancelacion_caida_pct positivo. 0 = desactivada y los campos de este bloque se ignoran. Si compra por esta vía, vende con su salida y termina SIN segunda oportunidad. |
| solo_persecucion | 1 o 0; opcional | 1 omite la compra principal. Requiere persecución por caída o pullback habilitados; pueden observarse ambos. Nombre CSV antiguo conservado. |
| trailing_segunda_pct | Rango BUY; vacío usa 1 si persecucion_unica=1 | Trailing BUY propio de la persecución por caída. El 1% por defecto también debe ser admitido por la moneda. No es el trailing de segunda oportunidad. Ignorado con persecucion_unica=0. |
| modo_activacion_persecucion | none, percent o price; vacío = none | Activation Price propio de la persecución por caída. El porcentaje se calcula al enviar ese intento, no al iniciar la entrada principal. Ignorado con persecucion_unica=0. |
| valor_activacion_persecucion | 0 o positivo; vacío = 0 | 0 = sin Activation Price de persecución, incluso con modo percent o price. Positivo: porcentaje o USDT según modo_activacion_persecucion, con las mismas reglas que la entrada principal. Ignorado con persecucion_unica=0. |
| modo_venta_persecucion | stop o trailing si persecucion_unica=1 | Salida propia de la compra por caída. No usa modo_venta principal. Si persecucion_unica=0, puede quedar vacío: se ignora. |
| venta_persecucion_pct | Porcentaje positivo si persecucion_unica=1 | Caída de la salida de persecución. Respeta las reglas stop o el rango SELL según modo_venta_persecucion. Si persecucion_unica=0, puede quedar vacío: se ignora. |
| persecucion_perdida_fuerza_pct | Opcional; completar si el bloque está activo | Protección opcional propia de la persecución. Referencia fija al activar; con Activation Price 0, desde el inicio del trailing. |
| persecucion_activacion_sin_compra_segundos | Entero de 1 a 86400; opcional | Plazo propio de persecución por caída: segundos desde que activa el Trailing BUY sin comprar. Con Activation Price 0, desde el inicio del seguimiento; antes de una activación positiva no cuenta. Al vencer confirma cancelación y protege cualquier compra. Independiente de pérdida de fuerza y plazo general. Vacío o columna ausente = desactivado; 0 es inválido. |

### 5. Rebote desde máximo (pullback)

| Columna | Formato y vacíos | Qué configura |
| --- | --- | --- |
| pullback_activo | 1 o 0; opcional | Habilita el rebote desde máximo (1/0; ausente = desactivado). |
| pullback_subida_min_pct | Opcional; completar si el bloque está activo | Subida mínima desde el open para habilitar el pullback. |
| pullback_subida_max_pct | Opcional; completar si el bloque está activo | Subida máxima permitida desde el open; superar el límite invalida esta ruta. |
| pullback_caida_min_pct | Opcional; completar si el bloque está activo | Corrección mínima desde el máximo observado; comienza el trailing, todavía no compra. |
| pullback_caida_max_pct | Opcional; completar si el bloque está activo | Caída máxima desde el máximo que habilitó la corrección; alcanzarla invalida la BUY pendiente. |
| pullback_trailing_buy_pct | Opcional; completar si el bloque está activo | Rebote de Trailing BUY propio del pullback. |
| pullback_activacion_modo | Opcional; completar si el bloque está activo | none, percent o price: Activation Price propio. |
| pullback_activacion_valor | Opcional; completar si el bloque está activo | 0 sin Activation Price; positivo según el modo. |
| pullback_venta_modo | Opcional; completar si el bloque está activo | stop o trailing: salida propia del pullback. |
| pullback_venta_pct | Opcional; completar si el bloque está activo | Porcentaje de salida propio. |
| pullback_perdida_fuerza_pct | Opcional; completar si el bloque está activo | Caída desde la referencia fija al activar el trailing; opcional. |
| pullback_activacion_sin_compra_segundos | Entero de 1 a 86400; opcional | Plazo propio de pullback: segundos desde que activa el Trailing BUY sin comprar. Con Activation Price 0, desde el inicio del seguimiento; antes de una activación positiva no cuenta. Al vencer confirma cancelación y protege cualquier compra. Independiente de pérdida de fuerza y plazo general. Vacío o columna ausente = desactivado; 0 es inválido. |

### 6. Asegurar tramos

| Columna | Formato y vacíos | Qué configura |
| --- | --- | --- |
| perfil_asegurar_stop_json | JSON de perfil o vacío | Incluye el ID, nombre y las 25 filas de Asegurar tramos. Los perfiles anteriores de 10 filas se completan con 15 vacías. Las filas sin usar se guardan como null. Vacío o columna ausente desactiva la protección por tramos. |

## Diccionario del CSV · Robots de repetición

### 1. Identificación y cuenta

| Columna | Formato y vacíos | Qué configura |
| --- | --- | --- |
| id | Texto; obligatorio | Identidad del robot: MONEDA\|INMEDIATO o MONEDA\|HH:mm:ss. Repetición añade \|REPETICION. Ejemplos: BTCUSDT\|INMEDIATO y BTCUSDT\|10:29:50\|REPETICION. Debe coincidir con moneda, inicio y tipo. |
| numero | Entero; obligatorio | Prioridad manual para ordenar la tabla. Recomendación: 1 = mejores resultados en tus pruebas, 2 = intermedios, 3 = menores. Puede repetirse; no activa robots automáticamente. |
| entorno | demo, testnet o real; obligatorio | Cuenta donde se ejecutará. demo usa fondos ficticios; testnet y real requieren credenciales. real puede enviar órdenes con dinero real. |
| moneda | Par USDT; obligatorio | Por ejemplo BTCUSDT. También admite BTC o BTC_USDT y los normaliza a BTCUSDT; usa la forma normalizada en id. La moneda queda fija después de crear el robot. |

### 2. Inicio, capital y límites comunes

| Columna | Formato y vacíos | Qué configura |
| --- | --- | --- |
| inicio | HH:mm:ss o vacío | Hora diaria de Chile (America/Santiago), por ejemplo 10:29:50. Vacío = iniciar al procesar Play. No es un Activation Price. Play debe pulsarse antes de la hora de hoy. |
| modo_capital | amount o percent; obligatorio | amount = monto fijo en USDT. percent = porcentaje del saldo USDT Spot total al procesar Play; queda fijado para esa ejecución. No es el porcentaje de activación. |
| monto | Número positivo; obligatorio | Capital según modo_capital. amount con 100 = 100 USDT; percent con 10 = 10% del saldo Spot. En percent no puede superar 100. No se añade reserva adicional. |
| respaldo_saldo_pct | De 0,01 a 100; opcional | Solo con modo_capital=amount. Si el monto supera el saldo libre al enviar, usa este porcentaje del saldo total USDT Spot, limitado al saldo libre. Una columna ausente o vacía conserva el monto fijo. |
| porcentaje_vender | Mayor que 0 y hasta 100; obligatorio | Porción de la posición que venderá la salida: 100 = toda la posición administrada. Si es menor que 100, la parte restante queda sin administrar. Se conserva en persecución y segunda oportunidad. |
| venta_parcial_confirmada | 1 o 0; obligatorio | Usa 1 para confirmar una venta menor que 100%. Con porcentaje_vender=100 puedes usar 0. No habilita la segunda oportunidad. |
| cancelacion_minutos | Entero de 1 a 525600 o vacío | Plazo general desde el inicio real de la primera entrada. Vacío = sin plazo; 0 es inválido. Persecución, segunda oportunidad, repetición y esperas no reinician el reloj. Al vencer, no abre nuevas compras y conserva la salida si ya compró. |

### 3. Compra y venta de cada ciclo

| Columna | Formato y vacíos | Qué configura |
| --- | --- | --- |
| trailing_compra_pct | Rango BUY de la moneda; obligatorio | Rebote desde el mínimo observado que dispara la compra. 0.5 = 0,5%, no 50%. Admite hasta 2 decimales y pasos de 0,01%; además debe respetar el rango BUY de esa moneda. 0 no desactiva el trailing: es inválido. |
| modo_activacion | none, percent o price; obligatorio | Modo del Activation Price principal o de cada ciclo. none = sin condición de activación; percent = subida porcentual desde el open con Esperar inicio; sin esa opción, desde el precio al enviar la entrada; price = precio exacto en USDT. La activación inicia el seguimiento; todavía debe ocurrir el rebote del Trailing BUY. |
| valor_activacion | 0 o valor positivo; obligatorio | 0 = sin Activation Price, incluso si modo_activacion indica percent o price. Con percent, 0.3 = +0,3%; desde 100 USDT activa en 100,30 USDT. Con price, 65000 = 65.000 USDT por moneda. El precio exacto debe respetar los pasos de Binance y superar la cotización al enviar la entrada. |
| modo_venta | stop o trailing; obligatorio | Salida de la compra principal o de cada ciclo. stop = Stop Loss Market desde el precio promedio de compra. trailing = Trailing SELL que sigue el máximo después de comprar. |
| venta_pct | Porcentaje positivo; obligatorio | Caída que dispara la salida. En stop: mayor que 0 y menor que 100. En trailing: rango SELL de la moneda, hasta 2 decimales y pasos de 0,01%. 0 no desactiva la salida: es inválido. |
| perdida_fuerza_pct | Opcional; completar si el bloque está activo | Opcional en principal y repetición. Caída desde el precio al activar el trailing; con Activation Price 0, desde el comienzo de seguimiento. No necesita tiempo. Vacío desactiva. |
| activacion_sin_compra_segundos | Entero de 1 a 86400; opcional | Plazo propio de principal o cada ciclo de repetición: segundos desde que activa el Trailing BUY sin comprar. Con Activation Price 0, desde el inicio del seguimiento; antes de una activación positiva no cuenta. Al vencer confirma cancelación y protege cualquier compra. Independiente de pérdida de fuerza y plazo general. Vacío o columna ausente = desactivado; 0 es inválido. |

### 4. Repetición y espera entre compras

| Columna | Formato y vacíos | Qué configura |
| --- | --- | --- |
| maximo_compras | Entero de 1 a 1000000 o vacío | Solo repetición. Número máximo de órdenes que compran por cada Play; 0 es inválido y vacío = sin límite. Una compra parcial cuenta una vez; intentos sin compra no cuentan. Al llegar al máximo conserva la última salida. |
| plazo_loop_minutos | Minutos decimales entre 1/60 y 1440 o vacío | Solo repetición. Espera máxima de caída antes de enviar la BUY. Vacío = sin límite; 0 es inválido. Al enviar la orden deja de aplicarse: espera compra y venta sin reinicios por este plazo. Sin espera de caída no se usa. No modifica Detener ni el plazo general. |
| espera_entre_compras_minutos | Minutos decimales entre 0 y 525600 o vacío | Solo repetición. Pausa después de una venta completada. 5 = esperar 5 minutos antes de la próxima entrada; 0 o vacío = sin pausa. Los intentos sin compra se reinician sin esta pausa. |
| rearme_por_minimo | 1 o 0; opcional | Solo repetición. 1 espera una cotización inferior al mínimo del trailing BUY anterior después de vender. Vacío o 0 aplica la pausa fija. |
| activar_despues_caida_pct | Mayor que 0 y menor que 100, o vacío | Solo repetición. 5 = esperar una caída del 5% desde el precio inicial del intento ANTES de enviar la entrada. Después aplica Activation Price si está configurado, y luego el Trailing BUY. Vacío = sin espera; 0 es inválido. No es una cancelación por caída. |
| referencia_caida | inicio_intento o maximo_movil; opcional | Solo repetición con activar_despues_caida_pct. Vacío/ausente/inicio_intento conserva el precio fijo al comenzar cada intento; plazo_loop_minutos puede reiniciar esa espera con referencia nueva. maximo_movil compara con el máximo observado dentro de periodo_maximo_minutos, sin reiniciar por tiempo por intento. En ambos casos habilita una BUY pendiente de rebote; después espera compra y venta. |
| periodo_maximo_minutos | De 1/60 a 1440; opcional | Solo se usa con referencia_caida=maximo_movil. Por defecto 5 minutos; acepta decimales. Ventana móvil de precios observados desde el comienzo de cada espera. No descarga precios anteriores ni cuenta picos previos a esa espera. Un máximo caduca cuando sale de la ventana; no reinicia el robot. Al reiniciar el servicio conserva las observaciones guardadas y descarta las vencidas; no reconstruye movimientos ocurridos con el servicio apagado. |
| detener_subida_sesion_pct | Mayor que 0 y hasta 10000; opcional | Solo repetición. Al observar esta subida desde el precio fijo del primer inicio de la sesión, detiene nuevas compras y cancela la parte pendiente de una BUY. Protege lo comprado y conserva su salida. Se aplica a ambos modos de caída, al BUY pendiente y a las pausas entre ciclos. La referencia sobrevive a intentos, ventas y reinicios del servicio. No se reanuda al bajar; un nuevo Play crea otra sesión. Vacío/columna ausente = desactivado. |
| perdida_max_acumulada_pct | Mayor que 0 y hasta 10000; opcional | Solo repetición: suma de porcentajes netos realizados desde Play, ganancias compensan pérdidas. Con 3 detiene nuevas compras al llegar a -3% o menos, aunque queden compras. Conserva ventas y progreso tras reiniciar. Play reinicia sesión. Vacío o columna ausente desactiva. |

### 5. Cercanía al mínimo

| Columna | Formato y vacíos | Qué configura |
| --- | --- | --- |
| cercania_minimo_activa | 1 o 0; opcional | Habilita la cercanía al mínimo antes de cada compra de repetición. Si también activa caída, exige ambas condiciones. No se aplica en normales. Ausente = desactivada. |
| minimo_ventana_minutos | Entero de 1 a 1440 | Ventana móvil de minutos anteriores. Usa mínimos de velas cerradas de 1 segundo y la cotización actual. Necesita historial completo; no limita posiciones ya compradas. |
| minimo_cercania_pct | De 0 a 100; opcional si filtro desactivado | Distancia máxima por encima del mínimo. Mínimo 100 y 2% permiten enviar la compra de repetición hasta 102 inclusive. 0 exige estar en el mínimo. |
| minimo_espera_maxima_segundos | Vacío o entero de 0 a 86400 | Vacío o columna ausente = espera sin límite. Un número activa la espera máxima, nunca demora fija. Si cumple antes, envía en ese momento. 300 segundos = 5 minutos: si cumple al minuto 2, envía al minuto 2. 0 valida una vez y detiene la repetición si no cumple. No se reinicia el plazo al cambiar el mínimo. |
| minimo_referencia | rolling, since o manual; opcional | rolling = últimas horas. since = desde minimo_desde_chile. manual = monto inicial y nuevos mínimos desde el inicio de la ejecución. Ausente conserva rolling. Solo repetición. |
| minimo_desde_chile | AAAA-MM-DDTHH:mm:ss; opcional | Fecha y hora local de Chile anterior al inicio de la ejecución o prueba. Solo se usa con minimo_referencia=since. Incluye los nuevos mínimos posteriores sin mover el inicio. |
| minimo_inicial_usdt | Decimal positivo | Monto inicial en USDT para minimo_referencia=manual. |

### 6. Asegurar tramos

| Columna | Formato y vacíos | Qué configura |
| --- | --- | --- |
| perfil_asegurar_stop_json | JSON de perfil o vacío | Incluye el ID, nombre y las 25 filas de Asegurar tramos. Los perfiles anteriores de 10 filas se completan con 15 vacías. Las filas sin usar se guardan como null. Vacío o columna ausente desactiva la protección por tramos. |

## Ejemplos de configuraciones CSV

Los ejemplos usan entorno demo para pruebas y cada uno indica su tipo. Descarga e importa cada tipo en un CSV separado con su propio encabezado. Los campos vacíos de caída y plazo general desactivan esas cancelaciones.

Valores elegidos solo para estos ejemplos, no valores por defecto del formulario: referencia 100 USDT, Trailing BUY 0,3%, Trailing SELL principal 1,6%, caída 2%, plazo general 120 minutos y venta del 100%. En CSV los decimales llevan punto y los booleanos son 1/0. numero representa el grupo de prioridad.

Encabezado de robots normales (en el orden del diccionario):

```csv
"id","numero","entorno","moneda","inicio","modo_capital","monto","respaldo_saldo_pct","porcentaje_vender","venta_parcial_confirmada","cancelacion_minutos","trailing_compra_pct","modo_activacion","valor_activacion","modo_venta","venta_pct","cancelacion_caida_pct","esperar_inicio_segundos","cancelacion_subida_pct","modo_cancelacion_subida","cancelacion_caida_open_pct","modo_cancelacion_caida_open","perdida_fuerza_pct","activacion_sin_compra_segundos","persecucion_unica","solo_persecucion","trailing_segunda_pct","modo_activacion_persecucion","valor_activacion_persecucion","modo_venta_persecucion","venta_persecucion_pct","persecucion_perdida_fuerza_pct","persecucion_activacion_sin_compra_segundos","pullback_activo","pullback_subida_min_pct","pullback_subida_max_pct","pullback_caida_min_pct","pullback_caida_max_pct","pullback_trailing_buy_pct","pullback_activacion_modo","pullback_activacion_valor","pullback_venta_modo","pullback_venta_pct","pullback_perdida_fuerza_pct","pullback_activacion_sin_compra_segundos","perfil_asegurar_stop_json"
```

Encabezado de robots de repetición:

```csv
"id","numero","entorno","moneda","inicio","modo_capital","monto","respaldo_saldo_pct","porcentaje_vender","venta_parcial_confirmada","cancelacion_minutos","trailing_compra_pct","modo_activacion","valor_activacion","modo_venta","venta_pct","perdida_fuerza_pct","activacion_sin_compra_segundos","maximo_compras","plazo_loop_minutos","espera_entre_compras_minutos","rearme_por_minimo","activar_despues_caida_pct","referencia_caida","periodo_maximo_minutos","detener_subida_sesion_pct","perdida_max_acumulada_pct","cercania_minimo_activa","minimo_ventana_minutos","minimo_cercania_pct","minimo_espera_maxima_segundos","minimo_referencia","minimo_desde_chile","minimo_inicial_usdt","perfil_asegurar_stop_json"
```

### Límites del open al tocar

```csv
"BTCUSDT|10:30:10","1","demo","BTCUSDT","10:30:10","amount","100","","100","0","120","0.3","none","0","trailing","1.6","","30","2","touch","2","touch","","","0","0","","none","0","","","","","0","","","","","","","","","","","",""
```

- Con open 100, cancela la principal al observar 102 o más o 98 o menos. No permite recuperaciones posteriores.

### Límites del open al finalizar la espera

```csv
"BTCUSDT|10:30:11","1","demo","BTCUSDT","10:30:11","amount","100","","100","0","120","0.3","none","0","trailing","1.6","","30","2","at-start","2","at-start","","","0","0","","none","0","","","","","0","","","","","","","","","","","",""
```

- Si al enviar la principal el precio está estrictamente entre 98 y 102, la permite aunque haya cruzado antes.

### Persecución durante la espera principal

```csv
"BTCUSDT|10:30:12","1","demo","BTCUSDT","10:30:12","amount","100","","100","0","120","0.3","none","0","trailing","1.6","4","30","2","touch","","","","","1","0","0.5","none","0","trailing","1","","","0","","","","","","","","","","","",""
```

- La principal espera 30 segundos. Una caída de 4% puede enviar antes la persecución, con BUY 0,5% y SELL 1%. Si la subida cancela la principal, la persecución continúa armada.

### 1. Compra única sin cancelaciones

```csv
"BTCUSDT|INMEDIATO","1","demo","BTCUSDT","","amount","100","","100","0","","0.3","none","0","trailing","1.6","","","","","","","","","0","0","","none","0","","","","","0","","","","","","","","","","","",""
```

- Sin activación ni cancelaciones: sigue el mínimo y compra al rebotar 0,3%. Después vende y termina.

### 2. Compra con caída desde open de 2% y plazo general

```csv
"BTCUSDT|10:29:50","2","demo","BTCUSDT","10:29:50","amount","100","","100","0","120","0.3","none","0","trailing","1.6","","30","","","2","touch","","","0","0","","none","0","","","","","0","","","","","","","","","","","",""
```

- Si no compra y cae 2% desde el precio inicial, cancela sin persecución. El plazo general es de 120 minutos.

### 3. Activation Price por porcentaje

```csv
"BTCUSDT|10:29:51","3","demo","BTCUSDT","10:29:51","amount","100","","100","0","120","0.3","percent","0.3","trailing","1.6","","","","","","","","","0","0","","none","0","","","","","0","","","","","","","","","","","",""
```

- Primero espera +0,3% y después un rebote de 0,3%. La caída se mide desde el inicio, aunque no alcance la activación.

### 4. Activation Price exacto

```csv
"BTCUSDT|10:29:52","1","demo","BTCUSDT","10:29:52","amount","100","","100","0","120","0.3","price","65000","trailing","1.6","","","","","","","","","0","0","","none","0","","","","","0","","","","","","","","","","","",""
```

- Espera BTC a 65.000 USDT y luego sigue su mínimo. El precio exacto debe superar la cotización al ejecutar.

### 5. Compra de ETH: porcentaje y persecución por caída

```csv
"ETHUSDT|10:29:50","2","demo","ETHUSDT","10:29:50","amount","100","","100","0","120","0.3","percent","0.3","trailing","1.6","2","","","","","","","","1","0","0.6","none","0","stop","1","","","0","","","","","","","","","","","",""
```

- Si cae 2% sin compra, cancela y comienza una persecución sin activación con Trailing BUY de 0,6% y Stop Loss de 1%. Si compra el primer intento, usa Trailing SELL de 1,6%. El plazo total sigue siendo de 120 minutos.

### 6. Persecución sin Activation Price

```csv
"BTCUSDT|10:29:53","2","demo","BTCUSDT","10:29:53","amount","100","","100","0","120","0.3","none","0","trailing","1.6","2","","","","","","","","1","0","0.6","none","0","trailing","2","","","0","","","","","","","","","","","",""
```

- La primera compra usa solo trailing. Si cae 2%, comienza la persecución con compra de 0,6% y Trailing SELL propio de 2%. No hay un tercer intento.

### 7. Repetición con ventana de 2 minutos y máximo de tres compras

```csv
"BTCUSDT|10:29:54|REPETICION","1","demo","BTCUSDT","10:29:54","amount","100","","100","0","120","0.3","none","0","trailing","1.6","","","3","2","5","","","","","","","0","","","","","","",""
```

- Después de cada venta completada espera 5 minutos antes de comenzar otra entrada. Cada entrada espera un rebote de 0,3%; los 2 minutos solo se aplican antes de enviar la compra si se configuró espera de caída. El plazo solo limita la espera previa de caída; no cancela un trailing BUY enviado. Si compra, conserva la salida; después de vender vuelve a comprar. Después de la tercera compra detiene nuevas entradas y conserva su salida. Los 120 minutos generales también detienen los intentos pendientes.

### 8. Repetición sin límites

```csv
"BTCUSDT|10:29:55|REPETICION","3","demo","BTCUSDT","10:29:55","amount","100","","100","0","","0.3","none","0","trailing","1.6","","","","","","","","","","","","0","","","","","","",""
```

- Repite solo después de vender hasta Detener. No configura máximo de compras ni plazo por intento.

### 9. Repetición limitada a dos compras

```csv
"BTCUSDT|INMEDIATO|REPETICION","1","demo","BTCUSDT","","amount","100","","100","0","","0.3","none","0","trailing","1.6","","","2","","","","","","","","","0","","","","","","",""
```

- Permite dos compras por activación con Play. Los intentos sin compra no cuentan. Después de la segunda compra conserva su venta y detiene nuevas entradas.

### Pullback y rebote profundo simultáneos

```csv
"BTCUSDT|10:30:15","1","demo","BTCUSDT","10:30:15","amount","100","","100","0","120","0.3","none","0","trailing","1.6","10","","","","","","","","1","1","1","none","0","stop","2","","","1","3","10","2","8","0.5","none","0","trailing","1","3","30",""
```

- Sin principal. Tras una subida y corrección válidas busca el rebote del pullback. Si falla sin compra, puede esperar la caída profunda de 10% desde el open. Solo una BUY activa.

### Repetición con cercanía y pérdida máxima

```csv
"BTCUSDT|10:30:16|REPETICION","1","demo","BTCUSDT","10:30:16","amount","100","","100","0","120","0.3","none","0","trailing","1.6","","","","","","","","","","","3","1","60","2","300","rolling","","",""
```

- Busca cercanía al mínimo móvil de los últimos 60 minutos. Si cumple al minuto 2 de un máximo de 5 minutos, envía en ese momento; no espera los 5 completos.

### 13. Repetición con Activation Price

```csv
"BTCUSDT|10:29:59|REPETICION","1","demo","BTCUSDT","10:29:59","amount","100","","100","0","120","0.3","percent","0.2","trailing","1.6","","","2","2","1","","","","","","","0","","","","","","",""
```

- Cada intento espera +0,2% y luego el rebote de 0,3%. Tras vender, espera 1 minuto antes de otro intento. Permite 2 compras; las esperas vencidas sin enviar una compra no consumen cupo.

## Uso con datos históricos

El CSV contiene configuraciones, no precios ni resultados. Adjunta los datos históricos por separado e indica zona horaria, fechas, intervalo y fuente. La simulación aproxima el recorrido de cada vela y no garantiza la ejecución real. No trates el rendimiento pasado como garantía.
