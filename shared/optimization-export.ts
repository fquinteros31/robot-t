import type { OptimizationCandidate, OptimizationJob, OptimizationMetrics, OptimizationResult } from './backtest-optimization';
import { optimizationPeriodTotal, type OptimizationFilters, type OptimizationSortColumn } from './optimization-results';
import { effectiveEntryConfig } from './config-migration';

export interface OptimizationExportView {
  filters:OptimizationFilters;sort:{column:OptimizationSortColumn;direction:1|-1};
}
type Cell=string|number|boolean|undefined|null;
type Column={name:string;meaning:string;value:(candidate:OptimizationCandidate)=>Cell};
const csvCell=(value:Cell)=>{const text=value===undefined||value===null?'':typeof value==='number'?String(Number(value.toPrecision(12))):String(value);return /[;"\r\n]/.test(text)?`"${text.replaceAll('"','""')}"`:text;};
const csv=(headers:string[],rows:Cell[][])=>'\uFEFF'+[headers,...rows].map(row=>row.map(csvCell).join(';')).join('\r\n');
export function optimizationExportBasename(result:OptimizationResult){
  const r=result.request;
  const from=result.effectiveDateFrom??r.dateFrom,to=result.effectiveDateTo??r.dateTo;
  return `combinaciones_${r.config.symbol}_${from}${from===to?'':`_a_${to}`}_${r.startTime.replaceAll(':','')}-${r.endTime.replaceAll(':','')}`.replace(/[^a-zA-Z0-9_.-]/g,'_');
}
function columns(result:OptimizationResult,job?:OptimizationJob):Column[]{
  const r=result.request,ranks=new Map(result.candidates.map((c,i)=>[c.id,i+1]));
  const list:Column[]=[];
  const add=(name:string,meaning:string,value:Column['value'])=>list.push({name,meaning,value});
  const fixed=(name:string,meaning:string,value:Cell)=>add(name,meaning,()=>value);
  add('puesto','Ranking original calculado solo con días de selección, sin mínimo de operaciones cerradas.',c=>ranks.get(c.id));
  fixed('moneda','Par negociado en Binance Spot (no solo el activo base).',r.config.symbol);
  fixed('desde','Primera fecha realmente analizada, inclusiva, en Chile.',result.effectiveDateFrom??r.dateFrom);
  fixed('hasta','Última fecha realmente analizada, inclusiva, en Chile.',result.effectiveDateTo??r.dateTo);
  fixed('hora_inicial_chile','Inicio diario de la simulación.',r.startTime);
  fixed('hora_final_chile','Fin diario de la simulación, exclusivo.',r.endTime);
  fixed('costo_por_lado','Porcentaje supuesto de comisión + spread/deslizamiento por cada compra y venta.',r.costPerSidePercent);
  add('tipo_robot','normal o repeticion.',c=>c.config.loop?'repeticion':'normal');
  const configFields:[keyof OptimizationCandidate['config'],string,string][]=[
    ['activationTimeoutSeconds','activacion_sin_compra_segundos','Segundos desde activar el trailing sin comprar; AP 0 desde inicio de seguimiento. Opcional e independiente de pérdida de fuerza.'],
    ['weaknessPercent','perdida_fuerza_pct','Caída desde la referencia fija al activar el trailing; AP 0 desde el inicio del seguimiento. Opcional, sin plazo obligatorio.'],
    ['entryTrailingPercent','trailing_buy','Rebote de compra en %.'],['exitMode','tipo_salida','trailing = Trailing SELL; stop = Stop Loss Market.'],
    ['exitPercent','salida_porcentaje','Distancia porcentual de salida.'],['activationMode','modo_activacion','none = sin activación; percent = porcentaje; price = precio exacto.'],
    ['activationValue','activacion','Valor según modo_activacion; en modo none no se aplica.'],
    ['startDelaySeconds','esperar_inicio_segundos','Segundos desde el open inicial antes de enviar la BUY; 0 sin espera.'],['cancelRisePercent','cancelacion_subida_pct','Subida desde el open fijo que cancela mientras no haya compra. Requiere esperar_inicio_segundos mayor que 0.'],
    ['cancelRiseMode','modo_cancelacion_subida','touch = cancela al tocar; at-start = solo al enviar la principal después de esperar. Vacío equivale a touch.'],['cancelOpenDropPercent','cancelacion_caida_open_pct','Caída desde el open que cancela solo la principal; independiente de la persecución.'],['cancelOpenDropMode','modo_cancelacion_caida_open','touch o at-start; límite inferior de la principal.'],
    ['cancelDropPercent','cancelacion_caida','Caída porcentual desde el inicio: dispara la persecución en modo Solo persecución; de lo contrario cancela la principal pendiente.'],['cancelAfterMinutes','plazo_general_min','Plazo general de cancelación en minutos.'],
    ['loopMaxLossPercent','perdida_max_acumulada_pct','Detiene repetición por suma de retornos netos cerrados: valor positivo 3 limita a -3%.'],
    ['loopMaxBuys','maximo_compras','Límite de compras en repetición.'],['loopBuyWaitMinutes','espera_min','Espera entre compras en minutos.'],
    ['loopReentry','rearme','lower-low = espera una ruptura del mínimo del trailing BUY anterior después de vender.'],
    ['loopStopRisePercent','detener_subida_sesion_pct','Detiene nuevas compras al observar esta subida desde el precio inicial fijo de sesión, incluso con BUY pendiente o durante la pausa. Conserva la salida y no se reanuda al bajar.'],
    ['loopDropReference','referencia_caida','attempt = precio inicial de cada intento; rolling-high = máximo observado de ventana móvil, sin reinicio por tiempo.'],['loopDropWindowMinutes','periodo_maximo_minutos','Ventana del máximo móvil, en minutos; predeterminado 5 si no se define. Solo usa precios desde el inicio de la espera.'],
    ['loopActivationDropPercent','caida_activacion','Caída porcentual que activa la repetición.']
  ];
  for(const [key,name,meaning] of configFields)if(['entryTrailingPercent','exitMode','exitPercent','activationMode','activationValue'].includes(key)||result.candidates.some(c=>c.config[key]!==undefined))add(name,meaning,c=>(['entryTrailingPercent','exitMode','exitPercent','activationMode','activationValue'].includes(key)?effectiveEntryConfig(c.config):c.config)[key] as Cell);
  if(r.config.nearLow||result.candidates.some(c=>!!c.config.nearLow)){add('minimo_referencia','rolling = últimas horas; since = fecha inicial fija; manual = monto inicial.',c=>c.config.nearLow?.mode??'rolling');add('minimo_desde_chile','Inicio elegido en hora de Chile.',c=>c.config.nearLow?.sinceLocal);add('minimo_inicial_usdt','Monto inicial en USDT para el modo manual.',c=>c.config.nearLow?.initialPrice);add('minimo_ventana_minutos','Ventana móvil anterior para cada compra de repetición.',c=>c.config.nearLow?.lookbackMinutes);add('minimo_cercania_pct','Distancia máxima sobre el mínimo móvil (%).',c=>c.config.nearLow?.distancePercent);add('minimo_espera_maxima_segundos','Plazo máximo de cercanía: activa al cumplir antes, no espera fija.',c=>c.config.nearLow?.waitSeconds);}
  if(r.config.pullback||result.candidates.some(c=>!!c.config.pullback)){
    add('solo_rebotes','1 omite la principal.',c=>c.config.pursuitOnly?1:0);
    add('pullbackMinRisePercent','Parámetro propio del pullback: minRisePercent.',c=>c.config.pullback?.minRisePercent);
    add('pullbackMaxRisePercent','Parámetro propio del pullback: maxRisePercent.',c=>c.config.pullback?.maxRisePercent);
    add('pullbackMinDropPercent','Parámetro propio del pullback: minDropPercent.',c=>c.config.pullback?.minDropPercent);
    add('pullbackMaxDropPercent','Parámetro propio del pullback: maxDropPercent.',c=>c.config.pullback?.maxDropPercent);
    add('pullbackEntryTrailingPercent','Parámetro propio del pullback: entryTrailingPercent.',c=>c.config.pullback?.entryTrailingPercent);
    add('pullbackExitPercent','Parámetro propio del pullback: exitPercent.',c=>c.config.pullback?.exitPercent);
    add('pullbackActivationValue','Parámetro propio del pullback: activationValue.',c=>c.config.pullback?.activationValue);
    add('pullbackWeaknessPercent','Parámetro propio del pullback: weaknessPercent.',c=>c.config.pullback?.weaknessPercent);
    add('pullbackActivationTimeoutSeconds','Plazo propio del pullback desde su activación, en segundos; vacío desactiva.',c=>c.config.pullback?.activationTimeoutSeconds);
    add('pullbackActivationMode','Modo del Activation Price propio.',c=>c.config.pullback?.activationMode);
    add('pullbackExitMode','Estrategia de venta propia.',c=>c.config.pullback?.exitMode);
  }
  if(r.config.pursuit||result.candidates.some(c=>!!c.config.pursuit)){
    add('solo_persecucion','1 omite la compra principal; la caída inicia la única persecución. 0 permite la entrada principal.',c=>c.config.pursuitOnly?1:0);
    add('persecucion_activacion_sin_compra_segundos','Plazo propio de la persecución desde su activación, en segundos; vacío desactiva.',c=>c.config.pursuit?.activationTimeoutSeconds);
    add('persecucion_perdida_fuerza_pct','Protección propia desde activación; vacía desactiva.',c=>c.config.pursuit?.weaknessPercent);
    add('trailing_buy_persecucion','Trailing BUY propio de la persecución (%).',c=>c.config.pursuit?.entryTrailingPercent);
    add('tipo_salida_persecucion','trailing o stop: salida propia de la persecución.',c=>c.config.pursuit?.exitMode);
    add('salida_persecucion_porcentaje','Distancia porcentual de la salida de persecución.',c=>c.config.pursuit?.exitPercent);
    add('modo_activacion_persecucion','none, percent o price para la persecución.',c=>c.config.pursuit?.activationMode??'none');
    add('activacion_persecucion','Valor de Activation Price propio de persecución; 0 sin activación.',c=>c.config.pursuit?.activationValue??0);
  }
  if(r.config.loop) add('tiempo_intento_min','Espera máxima de caída en minutos, solo antes de enviar la BUY. No cancela ni reinicia una orden enviada; sin espera de caída o en modo máximo móvil no se utiliza.',c=>c.config.loopEntryTimeoutSeconds===undefined?undefined:c.config.loopEntryTimeoutSeconds/60);
  add('resultado_total_periodo','Suma de retornos netos de selección y comprobación en puntos porcentuales; incluye abiertas.',optimizationPeriodTotal);
  const metricFields:[keyof OptimizationMetrics,string,string][]=[
    ['daysWithEntry','dias_con_entrada','Días con al menos una compra.'],
    ['netPnlPercent','resultado_total','Suma de retornos netos por operación (%), incluidas abiertas.'],['averageDailyNetPercent','resultado_diario','Resultado total dividido por días (%/día).'],
    ['closedNetPnlPercent','resultado_cerrado','Suma de retornos netos de operaciones cerradas (%).'],['completedTrades','operaciones','Cantidad de operaciones cerradas.'],['openTrades','operaciones_abiertas','Compras que siguen abiertas al terminar el horario diario.'],
    ['wins','ganadoras','Operaciones cerradas con resultado neto positivo.'],['losses','perdedoras','Operaciones cerradas con resultado neto negativo.'],['breakEvenTrades','neutras','Operaciones cerradas con resultado neto exactamente cero.'],
    ['winRate','acierto','Porcentaje de operaciones cerradas ganadoras después de costos.'],['bestDayPercent','mejor_dia','Mayor resultado neto diario (%).'],['worstDayPercent','peor_dia','Menor resultado neto diario (%).'],
    ['bestTradeNetPercent','mejor_operacion','Mayor resultado neto por operación, incluye abiertas (%).'],['worstTradeNetPercent','peor_operacion','Menor resultado neto por operación, incluye abiertas (%).'],
    ['bestTradeMaxGainPercent','mayor_subida_desde_entrada','Máxima subida observada desde el precio de una compra mientras estuvo abierta, antes de costos (%). No es ganancia realizada.'],
    ['worstTradeDrawdownPercent','mayor_caida_desde_entrada','Mayor caída observada desde el precio de una compra mientras estuvo abierta, antes de costos (% <= 0). No es caída desde un máximo ni drawdown de cartera.']
  ];
  for(const group of (result.validationDates.length?['seleccion','comprobacion']:['seleccion']) as ('seleccion'|'comprobacion')[])for(const [key,name,meaning] of metricFields)add(`${name}_${group}`,`${meaning} Grupo: ${group}.`,c=>(group==='seleccion'?c.training:c.validation)?.[key]);
  return list;
}
export function* optimizationResultsCsvRows(result:OptimizationResult,candidates:OptimizationCandidate[]){
  const fields=columns(result);
  yield '\uFEFF'+fields.map(f=>csvCell(f.name)).join(';')+'\r\n';
  for(const candidate of candidates)yield fields.map(f=>csvCell(f.value(candidate))).join(';')+'\r\n';
}
export function optimizationResultsCsv(result:OptimizationResult,candidates:OptimizationCandidate[],_job?:OptimizationJob,_view?:OptimizationExportView){
  return [...optimizationResultsCsvRows(result,candidates)].join('');
}
export function optimizationMarketCsv(result:OptimizationResult){
  const r=result.request;
  return csv(['moneda','fecha_chile','hora_inicial_chile','hora_final_chile','grupo','precio_inicial','precio_final','precio_maximo','precio_minimo','cambio_final_porcentaje','mayor_subida_desde_inicio_porcentaje','mayor_caida_desde_inicio_porcentaje'],(result.marketDays??[]).map(d=>[r.config.symbol,d.date,r.startTime,r.endTime,result.trainingDates.includes(d.date)?'seleccion':'comprobacion',d.openPrice,d.lastPrice,d.highPrice,d.lowPrice,d.changePercent,d.maxRiseFromOpenPercent,d.maxFallFromOpenPercent]));
}
export function* optimizationMarkdownRows(result:OptimizationResult,candidates:OptimizationCandidate[],view:OptimizationExportView,job?:OptimizationJob){
  yield optimizationAnalysisGuide(result,candidates,view,job);
  yield '\n## Resultados completos de las combinaciones\n\nTodas las filas seleccionadas, en el orden indicado. Los datos tabulares se incluyen aquí con separador punto y coma y decimales con punto.\n\n```csv\n';
  for(const row of optimizationResultsCsvRows(result,candidates))yield row.replace(/^\uFEFF/,'');
  yield '\n```\n\n## Datos diarios del mercado\n\nUna fila por fecha analizada. Se incluyen todos los días disponibles del período, independientemente de los filtros de combinaciones.\n\n```csv\n';
  yield optimizationMarketCsv(result).replace(/^\uFEFF/,'');
  yield '\n```\n';
}
export function optimizationMarkdown(result:OptimizationResult,candidates:OptimizationCandidate[],view:OptimizationExportView,job?:OptimizationJob){return [...optimizationMarkdownRows(result,candidates,view,job)].join('');}
export function optimizationAnalysisGuide(result:OptimizationResult,candidates:OptimizationCandidate[],view:OptimizationExportView,job?:OptimizationJob){
  const r=result.request;
  return `# Datos para analizar combinaciones de un robot Binance Spot

Par: ${r.config.symbol}. Período seleccionado: ${r.dateFrom} a ${r.dateTo}, inclusivo. Horario diario: ${r.startTime} a ${r.endTime} (fin exclusivo). Zona: America/Santiago, con horario de verano. Fines de semana: ${r.includeWeekends?'incluidos':'excluidos'}.
Período con datos analizados: ${result.effectiveDateFrom??r.dateFrom} a ${result.effectiveDateTo??r.dateTo}. Días analizados: ${result.trainingDates.length+result.validationDates.length}. Días omitidos sin historial completo en ese horario: ${result.missingDates.join(', ')||'ninguno'}. No se sustituyeron por resultados cero ni se simularon tramos incompletos. El nombre del archivo y las columnas desde/hasta reflejan las fechas efectivas; puede haber días omitidos entre ellas.
Creada UTC: ${job?.createdAt??'no disponible'}. Terminada UTC: ${job?.finishedAt??'no disponible'}.
Archivo único: ${optimizationExportBasename(result)}.md. Contiene esta guía, los resultados completos y los datos diarios del mercado. Los bloques tabulares usan separador punto y coma y decimales con punto; codificación UTF-8. Celdas vacías: dato no disponible o no aplicable; nunca asumir cero. Exportadas ${candidates.length} de ${result.combinations} combinaciones.
Filtros y orden aplicados: ${JSON.stringify(view)}. El puesto conserva el ranking original, aunque las filas exportadas estén reordenadas. No se da prioridad por cantidad de operaciones cerradas: ese dato se puede filtrar por separado.
Filtro previo del reporte: ${r.positiveOnly?'solo combinaciones con resultado total del período estrictamente mayor que 0%, después de costos estimados (selección + comprobación, incluidas posiciones abiertas valoradas al precio final). Se excluyen los totales cero y negativos; el CSV no representa todas las opciones probadas.':'todas las combinaciones, sin filtro previo por resultado positivo.'} Se calcularon ${result.combinations} combinaciones y ${result.candidates.length} quedaron en el reporte antes de los filtros de tabla.
Los datos comunes, filtros y configuración completa están en esta guía para no repetirlos en cada fila del CSV. Las cifras del CSV usan hasta 12 dígitos significativos.
Historial: ${result.historySource??'fuente no registrada'}. Resolución: velas de 1 segundo. Versión de estadísticas: ${result.analysisVersion??'antigua; ejecutar otra búsqueda para obtener todas las estadísticas nuevas'}.

## Selección (antes entrenamiento) y comprobación (antes validación)
Selección: primeras fechas usadas para comparar y ordenar las combinaciones: ${result.trainingDates.join(', ')}.
Comprobación: últimas fechas reservadas para evaluar las mismas combinaciones: ${result.validationDates.join(', ')||'ninguna; no hay validación fuera de los días de selección'}.
La separación cronológica se fija al encontrar el primer día completo, sobre las fechas seleccionadas restantes. Los días posteriores sin historial completo se omiten de su grupo; por ello el porcentaje efectivo de comprobación puede variar respecto al solicitado (${r.validationPercent}%). Los promedios usan solo días realmente analizados, incluidos los días con datos pero sin operaciones. Si solo queda un día, se usa para selección y no hay comprobación separada.
No se entrena una IA: son dos grupos cronológicos de una simulación. El ranking usa únicamente selección y el criterio ${r.criterion}; no exige un mínimo de operaciones cerradas. Comprobación no influye en ese ranking. Elegir repetidamente parámetros mirando comprobación también puede sobreajustar; para una evaluación independiente hacen falta fechas nuevas.

## Cálculo y límites
Todas las métricas de rendimiento son porcentajes o sumas de porcentajes, no importes monetarios. Resultado total del período = selección + comprobación; no es promedio ni capital compuesto. Ejemplo: +3% y -0.5% dan +2.5%. Cada operación usa una referencia constante; cada día reinicia la simulación, sin arrastrar posiciones al día siguiente.
Costo supuesto por lado: ${r.costPerSidePercent}%. Neto = ((1 + retorno_bruto/100) * (1 - costo/100) / (1 + costo/100) - 1) * 100. No se consultan las comisiones reales de una cuenta. Las posiciones abiertas se valoran al último precio e incluyen un costo hipotético de venta; el resultado cerrado permite analizarlas por separado.
Mayor subida/caída desde entrada describe precios observados mientras una operación estuvo abierta, antes de costos. La caída es respecto al precio de compra, no respecto a un máximo posterior; no equivale al drawdown de una cartera. No confundir mayor subida con beneficio cobrado.
El CSV del mercado aporta una fila por fecha y horario: precio inicial/final/máximo/mínimo, cambio final y extremos respecto al precio inicial de ese día. No mezclar estos extremos del mercado con los extremos de una operación ni sumarlos entre días. Estos precios están expresados en el activo cotizado del par.
El simulador aproxima el recorrido dentro de cada vela: open-low-high-close si cierra al alza y open-high-low-close si cierra a la baja. No reproduce libro de órdenes, liquidez, latencia, fills parciales, filtros de tamaño ni fallos de red. Capital y porcentaje de venta se conservan como contexto de configuración; el rendimiento exportado no modela saldos reales ni gestión de cartera. No contiene todas las operaciones individuales ni una curva de capital. Una búsqueda histórica no garantiza resultados futuros.
${result.analysisVersion===2?'Estadísticas adicionales disponibles.':'Resultado antiguo: algunas estadísticas y los datos diarios de mercado no están disponibles. Ejecutar una nueva búsqueda para completarlos.'}

## Procesamiento del reporte
${r.exportOnly?'Reporte solo de archivos: procesamiento secuencial por bloques de hasta 10 días, manteniendo un acumulado único del rango. No se reinician la selección/comprobación ni las estadísticas entre bloques.':'Reporte de tabla.'}
Días de selección: ${result.trainingDates.length}. Días de comprobación: ${result.validationDates.length}. Todos tienen datos completos.

## Parámetros explorados
Valores variables: ${JSON.stringify(r.variations)}.
Tipos de salida: ${JSON.stringify(r.exitModes)}. El resto conserva la configuración base: ${JSON.stringify(r.config)}.
Modo de entrada: ${r.config.pursuitOnly?'solo rebotes, sin principal; cada ruta conserva su activación, trailing y salida. Los parámetros de pullback y persecución se exportan por separado.':'entrada principal, con persecución adicional si está configurada; sus parámetros se exportan por separado.'}
Activation Price none significa sin activación adicional; el trailing de compra sigue activo. Cuando se probaron valores de activación 0 y positivos, 0 produce modo none y los demás conservan percent o price.

## Diccionario del CSV de combinaciones
${columns(result,job).map(f=>`- ${f.name}: ${f.meaning}`).join('\n')}

## Solicitud sugerida para la IA
Analiza los dos bloques tabulares incluidos en este mismo documento junto a las explicaciones anteriores. Compara rendimiento neto total y cerrado, resultados diarios, selección frente a comprobación, tamaño de muestra, acierto, posiciones abiertas y excursiones de precio. Busca regiones estables de parámetros cercanos y sensibilidad a costos, no solo el mayor beneficio. Señala resultados con pocas operaciones o sin comprobación. Explica los compromisos entre rentabilidad y caída desde entrada, sin llamarla drawdown de cartera. Propón una lista corta razonada y datos o pruebas adicionales necesarios. No inventes métricas ausentes ni garantías de rentabilidad.
`;
}
