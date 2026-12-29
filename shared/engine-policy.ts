import Decimal from 'decimal.js';
import { effectiveEntryConfig } from './config-migration';
import { entryBudget, hasCapitalFallback } from './entry-capital';
import { openGuardEnabled } from './open-guards';
import type { Account, Bot, BotConfig, Fill } from './types';

const D=(value:Decimal.Value)=>new Decimal(value);

export const TERMINAL_ORDER_STATUSES:ReadonlySet<string>=new Set(['FILLED','CANCELED','REJECTED','EXPIRED','EXPIRED_IN_MATCH']);
export const FINAL_BOT_STATUSES:ReadonlySet<string>=new Set(['COMPLETED','CANCELLED','SCHEDULE_MISSED','ATTEMPT_RESTARTED']);
export const isTerminalOrderStatus=(status:string)=>TERMINAL_ORDER_STATUSES.has(status);
export const isFinalBotStatus=(status:string)=>FINAL_BOT_STATUSES.has(status);

export const initialEntryConfig=(config:BotConfig)=>{
  const entry=effectiveEntryConfig(config,undefined,!!config.pursuitOnly&&!config.pursuit&&!!config.pullback);
  return config.pursuitOnly||(config.loop&&config.nearLow)||(!config.loop&&config.startDelaySeconds!==undefined)
    ?{...entry,activationMode:'none' as const,activationValue:0}
    :entry;
};

export function sumFills(fills:Fill[],field:'qty'|'quoteQty'){return fills.reduce((total,fill)=>total.add(D(fill[field])),D(0));}

// Recover the original capital from runs stored before additional reserve was removed.
// New runs always store reservePercent=0; existing orders retain their original quantities.
export const entryCapital=(bot:Pick<Bot,'capitalReserved'|'config'>)=>D(bot.capitalReserved).div(D(1).add(D(bot.config.reservePercent??0).div(100)));

export function accountEntryBudget(config:BotConfig,account:Account){
  const usdt=account.balances.find(balance=>balance.asset==='USDT');
  const free=D(usdt?.free??0);
  return entryBudget(config,free,free.add(usdt?.locked??0));
}

export const pendingEntryBudget=(bot:Bot,account:Account)=>hasCapitalFallback(bot.config)
  ?accountEntryBudget(bot.config,account):entryCapital(bot);

export function activationDeadline(bot:Bot){
  if(!bot.entrySubmitted)return;
  const seconds=effectiveEntryConfig(bot.config,bot.pursuitUsed,bot.entryStrategy==='pullback').activationTimeoutSeconds;
  const nativeAt=bot.entryOrder?.trailingTime;
  const at=nativeAt&&nativeAt>0?nativeAt:Date.parse(bot.entryTrackingAt??bot.weaknessActivatedAt??'');
  return seconds&&Number.isFinite(at)?at+seconds*1000:undefined;
}

export const isActivationTimeoutDue=(bot:Bot,now:number)=>{
  const deadline=activationDeadline(bot);
  return deadline!==undefined&&now>=deadline;
};

export const isGeneralDeadlineDue=(bot:Bot,now:number)=>{
  const minutes=bot.config.cancelAfterMinutes;
  const started=bot.generalStartedAt??bot.startedAt;
  return !!minutes&&!!started&&now>=Date.parse(started)+minutes*60_000;
};

export const isPursuitDropDue=(bot:Bot,current:string)=>
  !!bot.config.pursuit&&!bot.pursuitUsed&&!!bot.config.cancelDropPercent
  &&D(current).lte(D(bot.openingPrice??bot.dropReferencePrice??bot.cancellationReferencePrice!).mul(D(1).sub(D(bot.config.cancelDropPercent).div(100))));

export const isDropCancellationDue=(bot:Bot)=>
  !bot.config.loop&&bot.entryStrategy!=='pullback'&&!bot.pursuitUsed&&!!bot.config.cancelDropPercent&&!bot.entryMarketError
  &&!!bot.cancellationReferencePrice&&!!bot.entryCurrentPrice
  &&D(bot.entryCurrentPrice).lte(D(bot.cancellationReferencePrice).mul(D(1).sub(D(bot.config.cancelDropPercent).div(100))));

export function openCancellationReason(bot:Bot,phase:'touch'|'at-start'):'rise'|'open-drop'|undefined{
  if(bot.pursuitUsed||bot.entryStrategy==='pullback'||bot.mainEntryCancelled||bot.entryMarketError||!bot.openingPrice||!bot.entryCurrentPrice)return;
  const current=D(bot.entryCurrentPrice).mul(100),open=D(bot.openingPrice);
  if(openGuardEnabled(bot.config,'rise',phase)&&current.gte(open.mul(D(100).add(bot.config.cancelRisePercent!))))return 'rise';
  if(openGuardEnabled(bot.config,'open-drop',phase)&&current.lte(open.mul(D(100).sub(bot.config.cancelOpenDropPercent!))))return 'open-drop';
}

// Pure session-rise math only (M40 phase 1): has the current price reached
// reference*(1+percent/100)? Decimal comparison, equality at the limit counts.
// Engine keeps the already-stopped case, modality/threshold/reference guards,
// timestamp, message, persistence and loop disabling around this predicate.
export const sessionRiseReached=(current:Decimal.Value,reference:Decimal.Value,percent:Decimal.Value)=>
  D(current).gte(D(reference).mul(D(1).add(D(percent).div(100))));

export const loopRiseMessage=(bot:Pick<Bot,'config'|'loopSessionStartPrice'>)=>
  `Nuevas compras detenidas: subida de ${bot.config.loopStopRisePercent}% desde el precio inicial de sesión ${bot.loopSessionStartPrice}. No se reanuda automáticamente; una compra existente conserva su salida.`;

export const nextCheckAt=(now:number,delayMs=15_000)=>new Date(now+delayMs).toISOString();
