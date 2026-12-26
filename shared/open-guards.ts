import type { BotConfig, OpenGuardMode } from './types';
import { canCancelRise } from './config-dependencies';
export function openGuardEnabled(config:BotConfig,kind:'rise'|'open-drop',phase:OpenGuardMode){
 const percent=kind==='rise'?config.cancelRisePercent:config.cancelOpenDropPercent;
 const mode=kind==='rise'?config.cancelRiseMode:config.cancelOpenDropMode;
 return canCancelRise(config)&&percent!==undefined&&(mode??'touch')===phase;
}
export function simulatedOpenGuard(config:BotConfig,open:number,current:number,phase:OpenGuardMode):'rise'|'open-drop'|undefined{
 if(openGuardEnabled(config,'rise',phase)&&current*100>=open*(100+config.cancelRisePercent!))return 'rise';
 if(openGuardEnabled(config,'open-drop',phase)&&current*100<=open*(100-config.cancelOpenDropPercent!))return 'open-drop';
}
