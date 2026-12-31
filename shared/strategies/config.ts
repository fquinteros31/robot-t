import Decimal from 'decimal.js';
import { z } from 'zod';
import type { BotConfig } from '../types';
import type { EntryRule, RangeRule, StrategyId } from './types';
import { breakoutBounds, breakoutDefaults, supportReclaimBounds, supportReclaimDefaults, trendPullbackBounds, validPullbackBounds, type StrategyRequest } from './parameters';
import { watchPolicy } from './watch';

export const strategyLabels: Record<StrategyId, string> = {
  range: 'Rango', 'flash-rebound': 'Caída rápida', 'downtrend-rebound': 'Rebote bajista',
  'trend-pullback':'Retroceso alcista',
  breakout:'Ruptura',
  'support-reclaim':'Recuperación de soporte',
};
const price = z.string().max(80).regex(/^(?:0|[1-9]\d*)(?:\.\d+)?$/).refine(value => Number.isFinite(Number(value)) && Number(value) > 0);
const percent = z.number().finite().gt(0).lt(100);
const common = {version: z.literal(1), maxPendingSeconds: z.number().int().min(5).max(3600),
  sessionMinutes: z.number().int().min(1).max(1440)};
export const marketStrategySchema = z.discriminatedUnion('kind', [
  z.object({...common, kind: z.literal('range'), floor: price, ceiling: price,
    zoneFraction: z.number().gt(0).lt(.5), breakBufferPct: percent}).strict(),
  z.object({...common, kind: z.literal('flash-rebound'), minReboundPct: percent, maxChasePct: percent}).strict(),
  z.object({...common, kind: z.literal('downtrend-rebound'), minReboundPct: percent, maxChasePct: percent,
    requiredCloses: z.number().int().min(2).max(30)}).strict(),
  z.object({...common,kind:z.literal('trend-pullback'),...trendPullbackBounds}).strict(),
  z.object({...common,kind:z.literal('breakout'),...breakoutBounds}).strict(),
  z.object({...common,kind:z.literal('support-reclaim'),...supportReclaimBounds}).strict(),
]).superRefine((strategy, ctx) => {
  if (strategy.kind === 'range' && price.safeParse(strategy.floor).success&&price.safeParse(strategy.ceiling).success&&
      new Decimal(strategy.floor).gte(strategy.ceiling)) {
    ctx.addIssue({code: 'custom', path: ['ceiling'], message: 'El techo debe superar al piso.'});
  }
  if (strategy.kind === 'trend-pullback' && !validPullbackBounds(strategy)) {
    ctx.addIssue({code:'custom',path:['maxDropPct'],message:'La corrección máxima debe superar a la mínima.'});
  }
  if ('minReboundPct' in strategy && strategy.minReboundPct >= strategy.maxChasePct) {
    ctx.addIssue({code: 'custom', path: ['maxChasePct'], message: 'El límite de persecución debe superar el rebote mínimo.'});
  }
});
export type MarketStrategyConfig = z.infer<typeof marketStrategySchema>;

const incompatible = [
  'scheduledLocal', 'nearLow', 'startDelaySeconds', 'pursuit', 'pullback', 'secondOpportunity',
  'activationTimeoutSeconds', 'weaknessPercent', 'cancelRisePercent', 'cancelRiseMode',
  'cancelOpenDropPercent', 'cancelOpenDropMode', 'cancelDropPercent', 'cancelAfterMinutes',
  'loopActivationDropPercent', 'loopDropReference', 'loopDropWindowMinutes', 'loopEntryTimeoutSeconds',
  'loopStopRisePercent', 'loopReentry', 'capitalFallbackPercent',
] as const satisfies readonly (keyof BotConfig)[];

export function marketStrategyIssues(config: BotConfig) {
  const strategy = config.marketStrategy;
  if (!strategy) return [];
  const issues: {field: keyof BotConfig; message: string}[] = [];
  function check(field: keyof BotConfig, ok: boolean, message: string) {
    if (!ok) issues.push({field, message});
  }
  for (const field of incompatible) check(field, config[field] === undefined, 'Este campo es incompatible con la familia de estrategia.');
  check('pursuitOnly', !config.pursuitOnly, 'La estrategia usa su propia señal de entrada.');
  check('capitalMode', config.capitalMode === 'amount', 'Indica un monto fijo en USDT.');
  check('activationMode', config.activationMode === 'none' && config.activationValue === 0, 'La estrategia controla la activación.');
  check('exitMode', config.exitMode === 'stop', 'El robot necesita un stop inicial.');
  check('sellPercent', config.sellPercent === 100 && !config.partialConfirmed, 'La estrategia administra la venta completa.');
  if (config.loop) {
    check('loop', strategy.kind === 'range', 'La repetición operativa solo está prevista para Rango.');
    check('loopMaxBuys', (config.loopMaxBuys ?? 0) > 0, 'Indica el máximo de compras.');
    check('loopBuyWaitMinutes', (config.loopBuyWaitMinutes ?? 0) > 0, 'Indica una pausa positiva entre compras.');
    check('loopMaxLossPercent', (config.loopMaxLossPercent ?? 0) > 0, 'Indica el límite de pérdida de la sesión.');
  }
  return issues;
}

export function strategyLabel(strategy: MarketStrategyConfig | undefined) {
  return strategy && (strategy.version === 1 && strategyLabels[strategy.kind] || 'Requiere actualización');
}

export function strategyDefaults(kind: StrategyId): MarketStrategyConfig {
  const common = {version: 1 as const, maxPendingSeconds: watchPolicy(kind).pendingMs / 1000,
    sessionMinutes: watchPolicy(kind).sessionMs / 60_000};
  if (kind === 'range') return {...common, kind, floor: '', ceiling: '', zoneFraction: .2, breakBufferPct: .2};
  if (kind === 'flash-rebound') return {...common, kind, minReboundPct: .7, maxChasePct: 1.5};
  if (kind === 'trend-pullback') return {...common,kind,minDropPct:1,maxDropPct:3};
  if (kind === 'breakout') return {...common,kind,...breakoutDefaults};
  if (kind === 'support-reclaim') return {...common,kind,...supportReclaimDefaults};
  return {...common, kind, minReboundPct: .8, maxChasePct: 2, requiredCloses: 3};
}

export function strategyRule(config: MarketStrategyConfig): RangeRule | undefined {
  if (config.kind !== 'range') return;
  const span = new Decimal(config.ceiling).minus(config.floor);
  return {kind: 'range', floor: new Decimal(config.floor).toFixed(), ceiling: new Decimal(config.ceiling).toFixed(),
    zoneTop: span.mul(config.zoneFraction).plus(config.floor).toFixed(), breakBufferPct: config.breakBufferPct,
    rearmAt: span.div(2).plus(config.floor).toFixed()};
}

export function strategyRequest(config:Pick<BotConfig,'marketStrategy'|'entryTrailingPercent'|'exitPercent'>): StrategyRequest | undefined {
  const family = config.marketStrategy;
  if (!family) return;
  const limits = {entryTrailingPercent: config.entryTrailingPercent, exitPercent: config.exitPercent};
  if (family.kind === 'range') return {id: family.kind, revision: 1, params: {...limits,
    zoneFraction: family.zoneFraction, breakBufferPct: family.breakBufferPct}};
  if (family.kind === 'flash-rebound') return {id: family.kind, revision: 1, params: {...limits,
    minReboundPct: family.minReboundPct, maxChasePct: family.maxChasePct}};
  if(family.kind==='trend-pullback')return {id:family.kind,revision:1,params:{...limits,minDropPct:family.minDropPct,maxDropPct:family.maxDropPct}};
  if(family.kind==='breakout')return {id:family.kind,revision:1,params:{...limits,minVolumeRatio:family.minVolumeRatio,
    retestTolerancePct:family.retestTolerancePct,maxExtensionPct:family.maxExtensionPct}};
  if(family.kind==='support-reclaim')return {id:family.kind,revision:1,params:{...limits,maxSweepPct:family.maxSweepPct,
    retestTolerancePct:family.retestTolerancePct}};
  return {id: family.kind, revision: 1, params: {...limits, minReboundPct: family.minReboundPct,
    maxChasePct: family.maxChasePct, requiredCloses: family.requiredCloses}};
}

export function strategyFromProposal(request: StrategyRequest, rule?: EntryRule): MarketStrategyConfig {
  const template = strategyDefaults(request.id);
  if(request.id==='breakout')return marketStrategySchema.parse({...template,minVolumeRatio:request.params.minVolumeRatio,
    retestTolerancePct:request.params.retestTolerancePct,maxExtensionPct:request.params.maxExtensionPct});
  if(request.id==='support-reclaim')return marketStrategySchema.parse({...template,maxSweepPct:request.params.maxSweepPct,
    retestTolerancePct:request.params.retestTolerancePct});
  if(request.id==='trend-pullback')return marketStrategySchema.parse({...template,
    minDropPct:request.params.minDropPct,maxDropPct:request.params.maxDropPct});
  if (request.id === 'range' && template.kind === 'range') {
    if (rule?.kind !== 'range') throw new Error('La propuesta no trae un rango observado.');
    return {...template, floor: rule.floor, ceiling: rule.ceiling,
      zoneFraction: request.params.zoneFraction, breakBufferPct: request.params.breakBufferPct};
  }
  return marketStrategySchema.parse({...template, minReboundPct: 'minReboundPct' in request.params ? request.params.minReboundPct : undefined,
    maxChasePct: 'maxChasePct' in request.params ? request.params.maxChasePct ?? 2 : undefined,
    ...('requiredCloses' in request.params ? {requiredCloses: request.params.requiredCloses} : {})});
}

export function configuredWatchPolicy(config: BotConfig) {
  const family = config.marketStrategy!;
  const defaults = watchPolicy(family.kind, !!config.loop);
  return {...defaults, sessionMs: family.sessionMinutes * 60_000, pendingMs: family.maxPendingSeconds * 1000,
    maxBuys: config.loop ? config.loopMaxBuys! : 1,
    cooldownMs: config.loop ? config.loopBuyWaitMinutes! * 60_000 : defaults.cooldownMs,
    cooldownAfterUnfilled: family.kind!=='range',
    maxLossPct: config.loop ? config.loopMaxLossPercent : undefined};
}
