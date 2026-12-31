import Decimal from 'decimal.js';
import { z } from 'zod';
import type { Bot, Environment } from './types';

const percent = z.number().finite().positive().max(10000);
const trailing = z.number().finite().positive().lt(100).refine(value => new Decimal(value).mul(100).isInteger(), 'Usa pasos de 0,01% para el trailing');
const exitOrderId = z.number().int().positive();
export const manualStopChangeSchema = z.union([
  z.object({exitOrderId,mode:z.literal('stop').optional(),stopPercent:z.number().gt(-100).max(10000)}).strict(),
  z.object({exitOrderId,mode:z.literal('trailing'),trailingPercent:trailing}).strict(),
]);
export type ManualStopChange = z.infer<typeof manualStopChangeSchema>;
export const protectionTierSchema = z.discriminatedUnion('mode', [
  z.object({rise: percent, mode: z.literal('stop'), gain: z.number().finite().min(0).max(10000), fallback: z.discriminatedUnion('mode', [
    z.object({mode: z.literal('trailing'), percent: trailing}).strict(),
    z.object({mode: z.literal('market')}).strict(),
  ]).optional()}).strict(),
  z.object({rise: percent, mode: z.literal('trailing'), percent: trailing}).strict(),
]);
export const STOP_PROTECTION_TIER_COUNT = 25;

export function expandProtectionTiers<T>(tiers: readonly (T|null)[]): (T|null)[] {
  return [...tiers, ...Array<null>(Math.max(0, STOP_PROTECTION_TIER_COUNT - tiers.length)).fill(null)];
}

export const stopProtectionProfileSchema = z.object({
  id: z.uuid(), name: z.string().trim().min(1).max(60),
  tiers: z.array(protectionTierSchema.nullable()).min(10).max(STOP_PROTECTION_TIER_COUNT).transform(expandProtectionTiers),
}).strict().superRefine((profile, context) => {
  let rise = 0;
  let gain = -1;
  profile.tiers.forEach((tier, index) => {
    if (!tier) return;
    const issue = (message: string) => context.addIssue({code:'custom', path:['tiers', index], message:`Tramo ${index + 1}: ${message}`});
    if (tier.rise <= rise) issue('la subida debe superar la del tramo anterior');
    rise = tier.rise;
    if (tier.mode !== 'stop') return;
    if (tier.gain >= tier.rise) issue('el stop debe quedar por debajo de la subida que lo activa');
    if (tier.gain < gain) issue('el stop fijo no puede quedar por debajo de un stop anterior');
    gain = tier.gain;
  });
  if (!profile.tiers.some(Boolean)) context.addIssue({code:'custom', path:['tiers'], message:'Completa al menos un tramo'});
});

export type StopProtectionProfile = z.infer<typeof stopProtectionProfileSchema>;
export const positionProfileSelectionSchema = z.object({
  profileId: z.uuid(),
  expectedProfileId: z.uuid(),
}).strict();
export type PositionProfileSelection = z.infer<typeof positionProfileSelectionSchema>;
export type ProtectionTier = z.infer<typeof protectionTierSchema>;
export type ProtectionAction = {mode:'stop'; level:string} | {mode:'trailing'; percent:number} | {mode:'market'};
export const STOP_PROFILES_KEY = 'stop-protection-profiles';
export const coinProtectionKey=(environment:Environment,symbol:string)=>`stop-protection-coin:${environment}:${symbol}`;
export const lockedProtectionTier=(bot:Bot)=>Math.max(bot.stopProtection?.applied??-1,bot.stopProtection?.reached??-1,bot.stopProtection?.manualStopTier??-1,bot.stopProtection?.profileSwitchTier??-1);
export function nextProtectionTier(bot:Bot){
  const tiers=bot.config.stopProtection?.tiers;
  const locked=lockedProtectionTier(bot);
  const index=tiers?.findIndex((tier,i)=>!!tier&&i>locked)??-1;
  const tier=tiers?.[index];
  return tier?{index,tier}:undefined;
}

export const UNPROTECTED_MIN_USDT=15;
export interface UnprotectedHolding {
  symbol:string;withoutTiersQuantity:string;withoutTiersValue:string;free:string;
  hasStop:boolean;canLinkStop:boolean;existingExitId?:number;position?:Bot;
}
export interface UnprotectedSnapshot {
  at?:string;rows:UnprotectedHolding[];unverified:number;pending:boolean;paused:boolean;error?:string;
  progress?:{checked:number;total:number};
}

export function canSetManualStop(bot:Bot){
  const state=bot.stopProtection,order=bot.exitOrder;
  return !!(bot.config.stopProtection&&bot.averageBuyPrice&&bot.tradingDisabled&&bot.status==='MONITORING_ONLY'&&
    !bot.manualSaleWatch&&!state?.pending&&!state?.recovering&&!state?.paused&&!state?.userPaused&&
    (!bot.userStopRequested||state?.resumedAfterStop)&&order?.status==='NEW'&&
    ['STOP_LOSS','STOP_LOSS_LIMIT'].includes(order.type)&&(order.orderListId??-1)<0);
}

export function gainPrice(buy: Decimal.Value, percent: number) {
  return new Decimal(buy).mul(new Decimal(percent).div(100).add(1));
}

export function trailingFloor(high: Decimal.Value, percent: number) {
  return new Decimal(high).mul(new Decimal(1).sub(new Decimal(percent).div(100)));
}

export function reachedTier(profile: StopProtectionProfile, buy: string, market: string) {
  for (let index = profile.tiers.length - 1; index >= 0; index--) {
    const tier = profile.tiers[index];
    if (tier && gainPrice(buy, tier.rise).lte(market)) return index;
  }
  return -1;
}

