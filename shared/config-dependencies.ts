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
export function repeatDropPatch(config:BotConfig,enabled:boolean):Partial<BotConfig>{
 return {loopActivationDropPercent:enabled?-5:undefined,...(!enabled?{
  ...(!validRange(config.loopEntryTimeoutSeconds,1,86400)?{loopEntryTimeoutSeconds:undefined}:{}),
  ...(!validRange(config.loopDropWindowMinutes,1/60,1440)?{loopDropWindowMinutes:undefined}:{})}: {})};
}
