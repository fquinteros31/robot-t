import { canCancelRise } from './config-dependencies';
import type { BacktestRequest, BotConfig } from './types';
import { normalizeSymbol } from './symbol';

const nearLowKeys={nearLowLookbackHours:'lookbackMinutes',nearLowLookbackMinutes:'lookbackMinutes',nearLowDistancePercent:'distancePercent',nearLowWaitSeconds:'waitSeconds'} as const;
const pullbackKeys={pullbackActivationTimeoutSeconds:"activationTimeoutSeconds","pullbackMinRisePercent":"minRisePercent","pullbackMaxRisePercent":"maxRisePercent","pullbackMinDropPercent":"minDropPercent","pullbackMaxDropPercent":"maxDropPercent","pullbackEntryTrailingPercent":"entryTrailingPercent","pullbackExitPercent":"exitPercent","pullbackActivationValue":"activationValue","pullbackWeaknessPercent":"weaknessPercent"} as const;
export const optimizationFields={
loopMaxLossPercent:{label:'Máxima pérdida neta acumulada (%)',min:.01,max:10000},
nearLowLookbackHours:{label:'Mínimo: últimas horas',min:1/60,max:24},
nearLowLookbackMinutes:{label:'Mínimo móvil: ventana anterior (minutos)',min:1,max:1440,integer:true},
nearLowDistancePercent:{label:'Mínimo móvil: cercanía máxima (%)',min:0,max:100},
nearLowWaitSeconds:{label:'Mínimo móvil: espera máxima de cercanía (segundos)',min:0,max:86400,integer:true},
activationTimeoutSeconds:{label:"Tiempo sin compra desde activación (segundos)",min:1,max:86400,integer:true},
pursuitActivationTimeoutSeconds:{label:"Persecución: tiempo sin compra desde activación (segundos)",min:1,max:86400,integer:true},
pullbackActivationTimeoutSeconds:{label:"Pullback: tiempo sin compra desde activación (segundos)",min:1,max:86400,integer:true},
weaknessPercent:{label:"Pérdida de fuerza principal (%)",min:.01,max:99.99},
pursuitWeaknessPercent:{label:"Pérdida de fuerza de persecución (%)",min:.01,max:99.99},
pullbackMinRisePercent:{label:"Pullback: subida mínima (%)",min:0.01,max:10000},
pullbackMaxRisePercent:{label:"Pullback: subida máxima (%)",min:0.01,max:10000},
pullbackMinDropPercent:{label:"Pullback: caída mínima (%)",min:0.01,max:99.99},
pullbackMaxDropPercent:{label:"Pullback: caída máxima (%)",min:0.01,max:99.99},
pullbackEntryTrailingPercent:{label:"Pullback: Trailing BUY (%)",min:0.01,max:99.99},
pullbackExitPercent:{label:"Pullback: salida (%)",min:0.01,max:99.99},
pullbackActivationValue:{label:"Pullback: Activation Price (% o USDT; 0 sin activación)",min:0,max:1000000000},
pullbackWeaknessPercent:{label:"Pullback: pérdida de fuerza (%)",min:0.01,max:99.99},
  entryTrailingPercent:{label:'Trailing BUY (%)',min:.01,max:100},
  exitPercent:{label:'Salida (%)',min:.01,max:99.99},
  activationValue:{label:'Activation Price (% o USDT; 0 sin activación)',min:0,max:1_000_000_000},
  startDelaySeconds:{label:'Esperar inicio (segundos)',min:0,max:86400,integer:true},
  cancelOpenDropPercent:{label:'Caída desde open (%)',min:.01,max:99.99},
  cancelRisePercent:{label:'Subida fuerte desde el open (%)',min:.01,max:10000},
  cancelDropPercent:{label:'Caída para cancelar (%)',min:.01,max:99.99},
  pursuitEntryTrailingPercent:{label:'Trailing BUY de persecución (%)',min:.01,max:100},
  pursuitExitPercent:{label:'Salida de persecución (%)',min:.01,max:99.99},
  pursuitActivationValue:{label:'Activation Price de persecución (% o USDT; 0 sin activación)',min:0,max:1_000_000_000},
  cancelAfterMinutes:{label:'Plazo general (minutos)',min:1,max:525600,integer:true},
  loopStopRisePercent:{label:'Subida máxima desde el inicio de sesión (%)',min:.01,max:10000},
  loopDropWindowMinutes:{label:'Período del máximo (minutos)',min:1/60,max:1440},
  loopEntryTimeoutSeconds:{label:'Espera máxima de caída (minutos)',min:1/60,max:1440},
  loopMaxBuys:{label:'Máximo de compras',min:1,max:1000000,integer:true},
  loopBuyWaitMinutes:{label:'Espera entre compras (minutos)',min:0,max:525600},
  loopActivationDropPercent:{label:'Caída para activar (%)',min:.01,max:99.99}
} as const;
export type OptimizationField=keyof typeof optimizationFields;
export type OptimizationCriterion='profit'|'drawdown'|'win-rate';
export interface OptimizationRequest extends BacktestRequest {
  variations:Partial<Record<OptimizationField,number[]>>;
  exitModes:BotConfig['exitMode'][];
  costPerSidePercent:number;
  validationPercent:number;
  minCompletedTrades:number;
  criterion:OptimizationCriterion;
  exportOnly?:boolean;
  positiveOnly?:boolean;
  symbols?:string[];
}
export interface OptimizationMetrics {
  days:number;daysWithData:number;completedTrades:number;openTrades:number;
  netPnlPercent:number;averageDailyNetPercent:number;closedNetPnlPercent:number;
  winRate:number;worstDayPercent:number;worstTradeDrawdownPercent:number;
  bestTradeMaxGainPercent?:number;bestDayPercent?:number;bestTradeNetPercent?:number;worstTradeNetPercent?:number;
  wins?:number;losses?:number;breakEvenTrades?:number;daysWithEntry?:number;
}
export interface OptimizationMarketDay {
  date:string;openPrice:number;lastPrice:number;highPrice:number;lowPrice:number;
  changePercent:number;maxRiseFromOpenPercent:number;maxFallFromOpenPercent:number;
}
export interface OptimizationCandidate {
  id:number;config:BotConfig;training:OptimizationMetrics;validation?:OptimizationMetrics;
  eligible:boolean;
}
export interface OptimizationResult {
  request:OptimizationRequest;
  candidates:OptimizationCandidate[];combinations:number;eligible:number;
  trainingDates:string[];validationDates:string[];missingDates:string[];
  costPerSidePercent:number;criterion:OptimizationCriterion;
  historySource?:string;
  analysisVersion?:number;marketDays?:OptimizationMarketDay[];
  effectiveDateFrom?:string;effectiveDateTo?:string;
}
export interface OptimizationJob {
  id:string;status:'queued'|'running'|'completed'|'cancelled'|'failed';
  completedUnits:number;totalUnits:number;combinations:number;currentDay?:string;
  createdAt:string;finishedAt?:string;error?:string;result?:OptimizationResult;
  exportOnly?:boolean;currentBlock?:number;totalBlocks?:number;blockDays?:number;
  exportFiles?:{kind:'results'|'market'|'guide';filename:string;bytes:number}[];
  exportSummary?:{symbol:string;dateFrom:string;dateTo:string;startTime:string;endTime:string;days:number;combinations:number;exportedCombinations:number;positiveOnly:boolean;requestedDateFrom?:string;requestedDateTo?:string;missingDates?:string[]};
  coins?:OptimizationCoinJob[];currentSymbol?:string;
}
const OPTIMIZATION_JOB_STATUSES:ReadonlySet<string>=new Set(['queued','running','completed','cancelled','failed']);

/**
 * M42: identificador crítico de una búsqueda del optimizador. Sin un `id`
 * válido (y un `status` conocido cuando viene), la respuesta no permite
 * afirmar qué trabajo respondió; el cliente muestra incertidumbre.
 */
export function decodeOptimizationJobId(value:unknown):string|null{
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  const record=value as Record<string,unknown>;
  if(typeof record.id!=='string'||!record.id.trim())return null;
  if(record.status!==undefined&&(typeof record.status!=='string'||!OPTIMIZATION_JOB_STATUSES.has(record.status)))return null;
  return record.id;
}

export interface OptimizationCoinJob {
  symbol:string;status:OptimizationJob['status'];completedUnits:number;totalUnits:number;
  currentDay?:string;currentBlock?:number;error?:string;finishedAt?:string;
  exportFiles?:OptimizationJob['exportFiles'];exportSummary?:OptimizationJob['exportSummary'];
}
export function optimizationJobProgress(job:Pick<OptimizationJob,'status'|'completedUnits'|'totalUnits'|'exportOnly'>){
  const max=Math.max(1,Number.isFinite(job.totalUnits)?job.totalUnits:1);
  const raw=Math.max(0,Math.min(Number.isFinite(job.completedUnits)?job.completedUnits:0,max));
  const completed=job.status==='completed';
  const active=job.status==='queued'||job.status==='running';
  const finishedUnits=raw>=max;
  // An active job may already have counted every step while it finishes exporting,
  // and a failed/cancelled job may have reached the last step before the error.
  // Neither case may display a completed progress bar.
  const value=!completed&&finishedUnits?Math.max(0,max-1):raw;
  return {
    max,
    value,
    percent:Math.floor(value/max*100),
    preparing:active&&finishedUnits&&job.exportOnly===true,
    activeAtEnd:active&&finishedUnits,
  };
}
export const MAX_OPTIMIZATION_SYMBOLS=10;
export function parseOptimizationSymbols(text:string){
  if(!text.trim())return [];
  const symbols=[...new Set(text.trim().split(/[;,\s]+/).map(normalizeSymbol))];
  if(symbols.some(symbol=>! /^[A-Z0-9]+USDT$/.test(symbol)))throw new Error('Revisa la lista de monedas: usa BTC, ETH o pares como BTCUSDT, separados por punto y coma.');
  if(symbols.length>MAX_OPTIMIZATION_SYMBOLS)throw new Error(`Puedes incluir hasta ${MAX_OPTIMIZATION_SYMBOLS} monedas distintas por reporte.`);
  return symbols;
}
export { MAX_OPTIMIZATION_SAMPLES } from './backtest-work';
export const MAX_OPTIMIZATION_COMBINATIONS=5000;
export const DEFAULT_OPTIMIZATION_PERCENTAGES=Array.from({length:10},(_,index)=>(index+1)/10);
export const DEFAULT_OPTIMIZATION_PERCENTAGE_TEXT=DEFAULT_OPTIMIZATION_PERCENTAGES.join('; ');
export const DEFAULT_ACTIVATION_PERCENTAGES=[0,...DEFAULT_OPTIMIZATION_PERCENTAGES];
export const DEFAULT_ACTIVATION_PERCENTAGE_TEXT=DEFAULT_ACTIVATION_PERCENTAGES.join('; ');

export function defaultOptimizationValues(config:BotConfig):Partial<Record<OptimizationField,string>>{
  const values:Partial<Record<OptimizationField,string>>={entryTrailingPercent:DEFAULT_OPTIMIZATION_PERCENTAGE_TEXT,exitPercent:DEFAULT_OPTIMIZATION_PERCENTAGE_TEXT};
  if(config.activationMode==='percent')values.activationValue=DEFAULT_ACTIVATION_PERCENTAGE_TEXT;
  if(config.activationMode==='price')values.activationValue=String(config.activationValue);
  if(config.loop&&config.loopDropReference!=='rolling-high'&&config.loopActivationDropPercent!==undefined&&config.loopEntryTimeoutSeconds!==undefined)values.loopEntryTimeoutSeconds='1; 2; 5';
  if(config.loop&&!config.loopReentry)values.loopBuyWaitMinutes='0; 1; 5';
  if(config.pursuit){
    values.pursuitEntryTrailingPercent=config.pursuitOnly?DEFAULT_OPTIMIZATION_PERCENTAGE_TEXT:String(config.pursuit.entryTrailingPercent);
    values.pursuitExitPercent=config.pursuitOnly?DEFAULT_OPTIMIZATION_PERCENTAGE_TEXT:String(config.pursuit.exitPercent);
    if(config.pursuitOnly)values.cancelDropPercent='1; 2; 3';
    if(config.pursuit.activationMode==='percent')values.pursuitActivationValue=DEFAULT_ACTIVATION_PERCENTAGE_TEXT;
    if(config.pursuit.activationMode==='price')values.pursuitActivationValue=String(config.pursuit.activationValue);
  }
  if(config.pursuitOnly){delete values.entryTrailingPercent;delete values.exitPercent;delete values.activationValue;}
  return values;
}

export function optimizationFieldValue(config:BotConfig,field:OptimizationField):number|undefined{
  if(field==='nearLowLookbackHours')return config.nearLow?config.nearLow.lookbackMinutes/60:undefined;
  if(field in nearLowKeys)return config.nearLow?.[nearLowKeys[field as keyof typeof nearLowKeys]];
  if(field in pullbackKeys)return config.pullback?.[pullbackKeys[field as keyof typeof pullbackKeys]];
  if(field==='pursuitActivationTimeoutSeconds')return config.pursuit?.activationTimeoutSeconds;
  if(field==='pursuitWeaknessPercent')return config.pursuit?.weaknessPercent;
  if(field==='pursuitEntryTrailingPercent')return config.pursuit?.entryTrailingPercent;
  if(field==='pursuitExitPercent')return config.pursuit?.exitPercent;
  if(field==='pursuitActivationValue')return config.pursuit?.activationValue??0;
  return field==='loopEntryTimeoutSeconds'?config.loopEntryTimeoutSeconds===undefined?undefined:config.loopEntryTimeoutSeconds/60:config[field as keyof BotConfig] as number|undefined;
}
export function withOptimizationValue(config:BotConfig,field:OptimizationField,value:number):BotConfig{
  if(field in nearLowKeys){if(!config.nearLow)throw new Error('Habilita Cercanía al mínimo para variar sus parámetros');return {...config,nearLow:{...config.nearLow,[nearLowKeys[field as keyof typeof nearLowKeys]]:field==='nearLowLookbackHours'?Math.round(value*60):value}};}
  if(field in pullbackKeys){if(!config.pullback)throw new Error("Habilita el pullback antes de variar sus parámetros");const key=pullbackKeys[field as keyof typeof pullbackKeys];return {...config,pullback:{...config.pullback,[key]:value,...(key==='activationValue'&&value===0?{activationMode:'none' as const}:{})}};}
  if(field.startsWith('pursuit')){
    if(!config.pursuit)throw new Error('Habilita la persecución antes de variar sus parámetros');
    const key=field==='pursuitActivationTimeoutSeconds'?'activationTimeoutSeconds':field==='pursuitWeaknessPercent'?'weaknessPercent':field==='pursuitEntryTrailingPercent'?'entryTrailingPercent':field==='pursuitExitPercent'?'exitPercent':'activationValue';
    return {...config,pursuit:{...config.pursuit,[key]:value,...(key==='activationValue'&&value===0?{activationMode:'none' as const}:{})}};
  }
  return {...config,[field]:field==='loopEntryTimeoutSeconds'?value*60:value,...(field==='activationValue'&&value===0?{activationMode:'none' as const}:{})};
}

export function availableOptimizationFields(config:BotConfig):OptimizationField[]{
  return (Object.keys(optimizationFields) as OptimizationField[]).filter(field=>{
    if(field in nearLowKeys)return !!config.nearLow&&!!config.loop&&field!=='nearLowLookbackMinutes'&&(field!=='nearLowWaitSeconds'||config.nearLow.waitSeconds!==undefined)&&(field!=='nearLowLookbackHours'||(config.nearLow.mode===undefined||config.nearLow.mode==='rolling'));
    if(field in pullbackKeys)return !!config.pullback&&!config.loop&&(field!=='pullbackActivationValue'||config.pullback.activationMode!=='none')&&(field!=='pullbackWeaknessPercent'||config.pullback.weaknessPercent!==undefined)&&(field!=='pullbackActivationTimeoutSeconds'||config.pullback.activationTimeoutSeconds!==undefined);
    if(field==='activationTimeoutSeconds')return !config.pursuitOnly&&config.activationTimeoutSeconds!==undefined;
    if(field==='pursuitActivationTimeoutSeconds')return !!config.pursuit&&!config.loop&&config.pursuit.activationTimeoutSeconds!==undefined;
    if(field==='weaknessPercent')return !config.pursuitOnly&&config.weaknessPercent!==undefined;
    if(field==='pursuitWeaknessPercent')return !!config.pursuit&&!config.loop&&config.pursuit.weaknessPercent!==undefined;
    if(field.startsWith('pursuit'))return !!config.pursuit&&!config.loop&&(field!=='pursuitActivationValue'||(config.pursuit.activationMode??'none')!=='none');
    if(config.pursuitOnly&&['entryTrailingPercent','exitPercent','activationValue'].includes(field))return false;
    if(field==='startDelaySeconds')return !config.loop&&!config.pursuitOnly;
    if(field==='cancelOpenDropPercent')return canCancelRise(config)&&config.cancelOpenDropPercent!==undefined;
    if(field==='cancelRisePercent')return canCancelRise(config)&&config.cancelRisePercent!==undefined;
    if(field==='activationValue')return config.activationMode!=='none';
    if(field==='cancelDropPercent')return !config.loop&&!!config.pursuit&&config.cancelDropPercent!==undefined;
    if(field==='loopDropWindowMinutes')return !!config.loop&&config.loopActivationDropPercent!==undefined&&config.loopDropReference==='rolling-high';
    if(field==='loopEntryTimeoutSeconds')return !!config.loop&&config.loopDropReference!=='rolling-high'&&config.loopActivationDropPercent!==undefined&&config.loopEntryTimeoutSeconds!==undefined;
    if(field==='loopBuyWaitMinutes')return !!config.loop&&!config.loopReentry;
    if(field.startsWith('loop'))return !!config.loop&&config[field as keyof BotConfig]!==undefined;
    return field!=='cancelAfterMinutes'||config.cancelAfterMinutes!==undefined;
  });
}
export function parseOptimizationValues(text:string,field:OptimizationField):number[]{
  if(!text.trim())throw new Error(`Introduce valores para ${optimizationFields[field].label}`);
  // Semicolons separate values and permit Spanish decimal commas.
  const parsed=text.split(';').map(value=>Number(value.trim().replace(',','.')));
  const values=[...new Set(field==='loopActivationDropPercent'?parsed.map(Math.abs):parsed)];
  const spec=optimizationFields[field];
  if(values.length>20)throw new Error('Cada parámetro admite hasta 20 valores distintos');
  if(text.split(';').some(value=>!value.trim())||values.some(value=>!Number.isFinite(value)||value<spec.min||value>spec.max||('integer' in spec&&!Number.isInteger(value))))throw new Error(`Valores inválidos para ${spec.label}; rango ${spec.min} a ${spec.max}${'integer' in spec?', solo enteros':''}`);
  return field==='loopActivationDropPercent'?values.map(value=>-value):values;
}
export function optimizationCombinationCount(variations:OptimizationRequest['variations'],exitModes:BotConfig['exitMode'][]){
  return Object.values(variations).reduce((count,values)=>count*(values?.length??1),new Set(exitModes).size);
}
