import { api } from './api';
import type { BotConfig, Environment, ExternalSaleSource, RobotPresetView } from '../shared/types';

export interface PresetDraft {
  environment:Environment;
  sortOrder:number;
  config:BotConfig;
  afterSalePositionId?:string|null;
  afterSaleExternal?:ExternalSaleSource|null;
}
export interface PresetFieldDifference {field:string;label:string;draft:string;saved:string;}
export interface PresetConflictState {message:string;saved?:RobotPresetView;differences:PresetFieldDifference[];}

const fieldLabels:Record<string,string>={
  environment:'Entorno / cuenta',
  sortOrder:'Número para ordenar',
  afterSalePositionId:'Compra manual vinculada',
  afterSaleExternal:'Venta observada vinculada',
  symbol:'Par Spot USDT',
  capitalMode:'Unidad del capital',
  capital:'Monto de referencia',
  capitalFallbackPercent:'Porcentaje de respaldo',
  entryTrailingPercent:'Trailing BUY',
  activationMode:'Modo de Activation Price',
  activationValue:'Activation Price',
  cancelDropPercent:'Caída para persecución',
  cancelAfterMinutes:'Plazo general',
  sellPercent:'Posición a vender',
  partialConfirmed:'Venta parcial confirmada',
  scheduledLocal:'Hora de Chile',
  exitMode:'Tipo de salida',
  exitPercent:'Salida',
  stopProtection:'Protección por tramos',
  startDelaySeconds:'Espera inicial desde el open',
  cancelRisePercent:'Cancelar por subida fuerte',
  cancelOpenDropPercent:'Cancelar por caída desde el open',
  cancelRiseMode:'Modo de cancelación por subida',
  cancelOpenDropMode:'Modo de cancelación por caída',
  loop:'Repetición',
  loopMaxBuys:'Máximo de compras',
  loopBuyWaitMinutes:'Espera entre compras',
  loopReentry:'Rearme por ruptura del mínimo',
  loopEntryTimeoutSeconds:'Ventana de entrada',
  loopActivationDropPercent:'Caída para activar',
  loopDropReference:'Referencia de caída',
  loopDropWindowMinutes:'Ventana de máximo móvil',
  loopStopRisePercent:'Límite de subida de sesión',
  loopMaxLossPercent:'Pérdida máxima de sesión',
  pursuit:'Persecución por caída',
  pursuitOnly:'Solo persecución',
  pullback:'Pullback',
  weaknessPercent:'Pérdida de fuerza',
  nearLow:'Cercanía al mínimo',
};

function labelFor(field:string,draft:PresetDraft,saved:PresetDraft){
  if(field==='capital')return draft.config.capitalMode==='percent'&&saved.config.capitalMode==='percent'?'Porcentaje del saldo Spot':'Monto de referencia';
  return fieldLabels[field]??field;
}
function display(value:unknown){
  if(value===undefined||value===null||value==='')return 'Sin definir';
  if(typeof value==='boolean')return value?'Sí':'No';
  if(typeof value==='number')return String(value).replace('.',',');
  if(typeof value==='string')return value;
  try{return JSON.stringify(value);}catch{return String(value);}
}
export function describePresetDifferences(draft:PresetDraft,saved:PresetDraft):PresetFieldDifference[]{
  const differences:PresetFieldDifference[]=[];
  const add=(field:string,label:string,left:unknown,right:unknown)=>{
    if(JSON.stringify(left??null)===JSON.stringify(right??null))return;
    differences.push({field,label,draft:display(left),saved:display(right)});
  };
  add('environment',labelFor('environment',draft,saved),draft.environment,saved.environment);
  add('sortOrder',labelFor('sortOrder',draft,saved),draft.sortOrder,saved.sortOrder);
  add('afterSalePositionId',labelFor('afterSalePositionId',draft,saved),draft.afterSalePositionId??null,saved.afterSalePositionId??null);
  add('afterSaleExternal',labelFor('afterSaleExternal',draft,saved),draft.afterSaleExternal??null,saved.afterSaleExternal??null);
  const keys=new Set([...Object.keys(draft.config??{}),...Object.keys(saved.config??{})]);
  for(const key of keys){
    const field=`config.${key}`;
    add(field,`${labelFor(key,draft,saved)}`, (draft.config as unknown as Record<string,unknown>)[key], (saved.config as unknown as Record<string,unknown>)[key]);
  }
  return differences;
}
export function isPresetConflict(error:unknown):error is Error&{code?:string;status?:number}{
  if(!(error instanceof Error))return false;
  const code=(error as {code?:unknown}).code;
  return code==='PRESET_CONFLICT'&&/cambió|cambio/i.test(error.message)||/configuración del robot cambió/i.test(error.message);
}
export async function buildPresetConflict(id:string,draft:PresetDraft,message:string):Promise<PresetConflictState>{
  try{
    const state=await api<{presets?:RobotPresetView[]}>('/presets/state');
    const saved=state?.presets?.find(preset=>preset.id===id);
    if(saved)return {message,saved,differences:describePresetDifferences(draft,saved)};
  }catch{/* The conflict message is still useful if the read fails. */}
  return {message,differences:[]};
}
