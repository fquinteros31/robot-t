import type { BotConfig } from './types';

export const ROBOT_CONFIG_LIMITS={
  capital:{minExclusive:0,percentMax:100},
  capitalFallbackPercent:{min:0.01,max:100},
  entryTrailingPercent:{minExclusive:0,max:100},
  exitPercent:{minExclusive:0,maxExclusive:100},
  sellPercent:{minExclusive:0,max:100},
  cancelAfterMinutes:{min:1,max:525600},
  sortOrder:{min:-999999999,max:999999999},
} as const;

export type RobotConfigLimitField='capital'|'capitalFallbackPercent'|'entryTrailingPercent'|'exitPercent'|'sellPercent'|'cancelAfterMinutes';
export interface RobotConfigIssue{field:RobotConfigLimitField;message:string;}

// Pure field checks shared by the form; server/rules.ts uses the same boundaries.
export function robotConfigIssues(
  config:Pick<BotConfig,'capital'|'capitalMode'|'capitalFallbackPercent'|'entryTrailingPercent'|'exitPercent'|'sellPercent'|'cancelAfterMinutes'>,
  options:{pursuitOnly?:boolean;fallback?:boolean}={},
):RobotConfigIssue[]{
  const issues:RobotConfigIssue[]=[],limits=ROBOT_CONFIG_LIMITS;
  if(!Number.isFinite(config.capital)||config.capital<=limits.capital.minExclusive)issues.push({field:'capital',message:'El capital debe ser mayor que cero'});
  else if(config.capitalMode==='percent'&&config.capital>limits.capital.percentMax)issues.push({field:'capital',message:'El porcentaje de capital debe ser como máximo 100'});
  if(options.fallback&&(config.capitalFallbackPercent===undefined||!Number.isFinite(config.capitalFallbackPercent)||config.capitalFallbackPercent<limits.capitalFallbackPercent.min||config.capitalFallbackPercent>limits.capitalFallbackPercent.max))issues.push({field:'capitalFallbackPercent',message:'El porcentaje de respaldo debe estar entre 0,01 y 100'});
  if(config.cancelAfterMinutes!==undefined&&(!Number.isFinite(config.cancelAfterMinutes)||config.cancelAfterMinutes<limits.cancelAfterMinutes.min))issues.push({field:'cancelAfterMinutes',message:'El plazo general debe ser al menos 1 minuto'});
  if(!Number.isFinite(config.sellPercent)||config.sellPercent<=limits.sellPercent.minExclusive||config.sellPercent>limits.sellPercent.max)issues.push({field:'sellPercent',message:'La posición a vender debe estar entre 0,01 y 100'});
  if(!options.pursuitOnly&&(!Number.isFinite(config.entryTrailingPercent)||config.entryTrailingPercent<=limits.entryTrailingPercent.minExclusive||config.entryTrailingPercent>limits.entryTrailingPercent.max))issues.push({field:'entryTrailingPercent',message:'El Trailing BUY debe estar entre 0,01 y 100'});
  if(!Number.isFinite(config.exitPercent)||config.exitPercent<=limits.exitPercent.minExclusive||config.exitPercent>=limits.exitPercent.maxExclusive)issues.push({field:'exitPercent',message:'La salida debe ser mayor que 0 y menor que 100'});
  return issues;
}
