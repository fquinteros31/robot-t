import type { BotConfig } from './types';

// Only used for records/CSV from the former seconds-based configuration.
export function migrateLegacyConfig(value:unknown):BotConfig {
  const old=value as BotConfig & {entryTimeoutSeconds?:number;pursuit?:BotConfig['pursuit'] & {seconds?:number;activationMode?:string;activationValue?:number}};
  const {entryTimeoutSeconds:ignored,pursuit,...config}=old;
  return {...config,reservePercent:0,cancelDropPercent:config.cancelDropPercent??2,cancelAfterMinutes:config.cancelAfterMinutes??120,
    pursuit:pursuit?{entryTrailingPercent:pursuit.entryTrailingPercent,exitMode:pursuit.exitMode??config.exitMode,exitPercent:pursuit.exitPercent??config.exitPercent}:undefined};
}

export function effectiveEntryConfig(config:BotConfig,pursuitUsed?:boolean,pullbackUsed=false):BotConfig {
  if((pullbackUsed||(config.pursuitOnly&&!config.pursuit))&&config.pullback)return {...config,...config.pullback,activationMode:config.pullback.activationMode??'none',activationValue:config.pullback.activationValue??0,weaknessPercent:config.pullback.weaknessPercent,activationTimeoutSeconds:config.pullback.activationTimeoutSeconds};
  return (pursuitUsed||config.pursuitOnly)&&config.pursuit?{...config,...config.pursuit,activationMode:config.pursuit.activationMode??'none',activationValue:config.pursuit.activationValue??0,weaknessPercent:config.pursuit.weaknessPercent,activationTimeoutSeconds:config.pursuit.activationTimeoutSeconds}:config;
}

// LEGACY: compatibility conversion only; retired opportunity settings never create entries.
export function secondOpportunityConfig(config:BotConfig,capital=config.capital):BotConfig {
 const next=config.secondOpportunity!;
 return {...config,...next,activationMode:next.activationMode??'none',activationValue:next.activationValue??0,capitalMode:'amount',capital,reservePercent:0,scheduledLocal:undefined,startDelaySeconds:undefined,cancelRisePercent:undefined,loop:undefined,pursuitOnly:undefined,pursuit:undefined,secondOpportunity:undefined,cancelDropPercent:undefined};
}
