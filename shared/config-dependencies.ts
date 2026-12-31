import type { BotConfig } from './types';
export function canCancelRise(config:Pick<BotConfig,'loop'|'startDelaySeconds'|'pursuitOnly'|'nearLow'>){
 return !config.loop&&!config.pursuitOnly&&Number.isFinite(config.startDelaySeconds)&&(config.startDelaySeconds??0)>0;
}
export function withoutInactiveRise(config:BotConfig):BotConfig{
 return !canCancelRise(config)?{...config,cancelRisePercent:undefined,cancelOpenDropPercent:undefined}:config;
}
// Hidden values can be retained for switching back, but invalid drafts must not block saving.
const validRange=(value:number|undefined,min:number,max:number)=>typeof value==='number'&&Number.isFinite(value)&&value>=min&&value<=max;
export function repeatReferencePatch(config:BotConfig,mode:NonNullable<BotConfig['loopDropReference']>):Partial<BotConfig>{
 return {loopDropReference:mode,
  ...(mode==='attempt'&&!validRange(config.loopDropWindowMinutes,1/60,1440)?{loopDropWindowMinutes:undefined}:{}),
  ...(mode==='rolling-high'&&!validRange(config.loopEntryTimeoutSeconds,1,86400)?{loopEntryTimeoutSeconds:undefined}:{})};
}
/** Campos que el motor reevalúa en cada chequeo de una ejecución viva (M19). */
export const LIVE_PROPAGATED_FIELDS=[
  'loopMaxBuys','loopMaxLossPercent','loopStopRisePercent','loopBuyWaitMinutes','loopReentry','loopEntryTimeoutSeconds',
  'loopActivationDropPercent','loopDropReference','loopDropWindowMinutes','nearLow','cancelDropPercent',
  'cancelRisePercent','cancelRiseMode','cancelOpenDropPercent','cancelOpenDropMode','weaknessPercent',
  'activationTimeoutSeconds','cancelAfterMinutes','pullback','pursuit',
] as const;
export type LivePropagatedField=typeof LIVE_PROPAGATED_FIELDS[number];
const LOOP_ONLY_FIELDS=new Set<string>(['loopMaxBuys','loopMaxLossPercent','loopStopRisePercent','loopBuyWaitMinutes','loopReentry','loopEntryTimeoutSeconds','loopActivationDropPercent','loopDropReference','loopDropWindowMinutes','nearLow']);
/**
 * Compara el borrador contra la configuración guardada: los campos propagados
 * pueden afectar el intento actual (los de repetición, solo si se cumplen sus
 * condiciones); el resto aplicará en una entrada futura.
 */
export function liveEditEffects(original:BotConfig,draft:BotConfig):Array<{field:string;effect:'current'|'future';conditional?:boolean}>{
  const effects:Array<{field:string;effect:'current'|'future';conditional?:boolean}>=[];
  const propagated=new Set<string>(LIVE_PROPAGATED_FIELDS);
  for(const field of LIVE_PROPAGATED_FIELDS){
    if(JSON.stringify(original[field])!==JSON.stringify(draft[field])){
      effects.push({field,effect:'current',...(LOOP_ONLY_FIELDS.has(field)?{conditional:true}:{})});
    }
  }
  const keys=new Set([...Object.keys(original),...Object.keys(draft)]);
  for(const field of keys){
    if(propagated.has(field))continue;
    if(JSON.stringify((original as unknown as Record<string,unknown>)[field])!==JSON.stringify((draft as unknown as Record<string,unknown>)[field])){
      effects.push({field,effect:'future'});
    }
  }
  return effects;
}

export function repeatDropPatch(config:BotConfig,enabled:boolean):Partial<BotConfig>{
 return {loopActivationDropPercent:enabled?-5:undefined,...(!enabled?{
  ...(!validRange(config.loopEntryTimeoutSeconds,1,86400)?{loopEntryTimeoutSeconds:undefined}:{}),
  ...(!validRange(config.loopDropWindowMinutes,1/60,1440)?{loopDropWindowMinutes:undefined}:{})}: {})};
}
