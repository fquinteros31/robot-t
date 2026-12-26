import type { Bot, BotConfig, PullbackConfig } from './types';
export type PullbackState=NonNullable<Bot['pullbackState']>;
export function observePullback(config:PullbackConfig,open:number,current:number,state:PullbackState):boolean{
 if(state.invalidated)return false;
 state.high=Math.max(state.high,current);
 if(state.high*100>open*(100+config.maxRisePercent)){state.invalidated=true;state.reason='La subida superó el máximo permitido desde apertura';return false;}
 if(state.armedHigh!==undefined){if(current*100<=state.armedHigh*(100-config.maxDropPercent)){state.invalidated=true;state.reason='La corrección superó la caída máxima del pullback';return false;}return !state.attempted;}
 if(state.high*100>=open*(100+config.minRisePercent)&&current*100<=state.high*(100-config.minDropPercent)){
  state.armedHigh=state.high;
  if(current*100<=state.high*(100-config.maxDropPercent)){state.invalidated=true;state.reason='La caída excede la corrección permitida';return false;}
  return !state.attempted;
 }
 return false;
}
export function hasEntryStrategyFeatures(config:BotConfig,includeNearLow=true){return !!(includeNearLow&&config.nearLow||config.pullback||config.weaknessPercent||config.pursuit?.weaknessPercent||config.activationTimeoutSeconds||config.pursuit?.activationTimeoutSeconds);}
