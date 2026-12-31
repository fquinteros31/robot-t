import { isActiveRun } from './execution-state';
import type { Bot, RobotPreset } from './types';

export function blocksPresetDeletion(bot:Bot):boolean {
  if(['COMPLETED','CANCELLED','SCHEDULE_MISSED'].includes(bot.status))return false;
  if(!isActiveRun(bot))return false;
  return !(bot.userStopRequested&&bot.tradingDisabled);
}

export type PresetGroup = 'scheduled' | 'immediate' | 'repeat';
export function presetsInGroup<T extends RobotPreset>(presets:T[],group:PresetGroup):T[] {
  return presets.filter(preset=>!preset.config.marketStrategy&&(group==='repeat'?!!preset.config.loop:
    !preset.config.loop&&Boolean(preset.config.scheduledLocal)===(group==='scheduled')));
}

export function applyFixedCapital(presets:RobotPreset[],capital:number):RobotPreset[] {
  if(!Number.isFinite(capital)||capital<=0)throw new Error('El monto masivo debe ser mayor que cero');
  return presets.map(preset=>({...preset,config:{...preset.config,capitalMode:'amount',capital}}));
}
