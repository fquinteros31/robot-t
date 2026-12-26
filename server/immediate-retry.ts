import { activationPending, type ActivationJob } from '../shared/activations';
import { isActiveRun } from '../shared/execution-state';
import type { Bot, RobotPreset } from '../shared/types';

export function prepareImmediateRetry(preset:RobotPreset,runs:Bot[],jobs:ActivationJob[]):RobotPreset{
  if(preset.loopEnabled||runs.some(run=>run.presetId===preset.id&&isActiveRun(run))||jobs.some(job=>job.presetId===preset.id&&activationPending(job)))
    throw new Error(`${preset.config.symbol} tiene una ejecución, una orden por revisar o un reintento pendiente. No se puede iniciar otra compra.`);
  return {...preset,config:{...preset.config,scheduledLocal:undefined}};
}
