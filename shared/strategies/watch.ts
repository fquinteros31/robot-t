import type { EntryRule, SignalDecision, StrategyId } from './types';

export interface WatchPolicy {
  sessionMs: number;
  pendingMs: number;
  repeat: boolean;
  maxBuys: number;
  cooldownMs: number;
  lossCooldownMs: number;
  maxConsecutiveLosses: number;
  maxLossPct?: number;
  cooldownAfterUnfilled?: boolean;
}

export function watchPolicy(id: StrategyId, repeat = false): WatchPolicy {
  if(id==='trend-pullback')return {sessionMs:15*60_000,pendingMs:60_000,repeat:false,maxBuys:1,
    cooldownMs:15*60_000,lossCooldownMs:15*60_000,maxConsecutiveLosses:1};
  if(id==='breakout'||id==='support-reclaim')return {sessionMs:10*60_000,pendingMs:60_000,repeat:false,maxBuys:1,
    cooldownMs:10*60_000,lossCooldownMs:10*60_000,maxConsecutiveLosses:1};
  if (id === 'range') return {
    sessionMs: 60 * 60_000, pendingMs: 120_000, repeat, maxBuys: repeat ? 2 : 1,
    cooldownMs: 5 * 60_000, lossCooldownMs: 5 * 60_000, maxConsecutiveLosses: 2,
  };
  const repeatingDowntrend = repeat && id === 'downtrend-rebound';
  return {
    sessionMs: (id === 'flash-rebound' ? 5 : repeatingDowntrend ? 120 : 30) * 60_000,
    pendingMs: id === 'flash-rebound' ? 30_000 : 60_000,
    repeat: repeatingDowntrend, maxBuys: repeatingDowntrend ? 2 : 1,
    cooldownMs: 30 * 60_000, lossCooldownMs: 30 * 60_000, maxConsecutiveLosses: 2,
  };
}

export interface WatchState {
  phase: 'armed' | 'pending' | 'cancel-requested' | 'holding' | 'watching' | 'stopped';
  strategyId: StrategyId;
  revision: 1;
  rule: EntryRule;
  lastAt: number;
  sessionExpiresAt: number;
  proposalExpiresAt: number;
  pendingExpiresAt?: number;
  cooldownUntil: number;
  buys: number;
  consecutiveLosses: number;
  cumulativeNetPct?: number;
  crossedMidpoint: boolean;
  blocked?: string;
  clockOffsetMs?:number;
}

export type WatchEvent =
  | {kind: 'price'; at: number; price: number}
  | {kind: 'minute-close'; at: number; price: number; barAt?:number}
  | {kind: 'clock' | 'data-lost' | 'stop' | 'buy-sent' | 'buy-filled' | 'buy-cancelled'; at: number}
  | {kind: 'position-closed'; at: number; netPct: number}
  | {kind: 'setup'; at: number; decision: SignalDecision};
export type WatchEffect = 'cancel-buy' | 'protect-position';
export interface WatchUpdate {state: WatchState; effect?: WatchEffect}

function usable(proposal: SignalDecision, at: number) {
  return proposal.signal === 'ready' && proposal.rule?.kind === proposal.strategyId &&
    proposal.decidedAt <= at && at < proposal.validUntil;
}

export function startWatch(proposal: SignalDecision, at: number, policy: WatchPolicy, previous?: WatchState): WatchState | undefined {
  if (!usable(proposal, at) || !proposal.rule) return;
  if (previous?.strategyId === proposal.strategyId) {
    if (previous.phase !== 'stopped' || at < previous.cooldownUntil || at < previous.lastAt) return;
    if (previous.rule.kind !== 'range' && proposal.rule.kind !== 'range' && proposal.rule.eventAt <= previous.rule.eventAt) return;
  }
  return {
    phase: 'armed', strategyId: proposal.strategyId, revision: proposal.revision,
    rule: {...proposal.rule}, lastAt: at, sessionExpiresAt: at + policy.sessionMs,
    proposalExpiresAt: proposal.validUntil, cooldownUntil: at, buys: 0,
    consecutiveLosses: 0, crossedMidpoint: false,
    ...(proposal.clockOffsetMs===undefined?{}:{clockOffsetMs:proposal.clockOffsetMs}),
  };
}

function episodeExpiry(rule: EntryRule) {
  if (rule.kind === 'range') return Infinity;
  if(rule.kind==='trend-pullback')return rule.recoverBy;
  if(rule.kind==='breakout'||rule.kind==='support-reclaim')return rule.confirmBy;
  return rule.eventAt + (rule.kind === 'flash-rebound' ? 180_000 : 15 * 60_000);
}

function priceCancellation(state: WatchState, event: Extract<WatchEvent, {price: number}>) {
  const rule = state.rule;
  if (!Number.isFinite(event.price) || event.price <= 0) return 'DATA_LOST';
  if(rule.kind==='breakout'){
    if(event.price>Number(rule.maxEntryPrice))return 'BREAKOUT_EXTENSION';
    if(event.price<=Number(rule.reference)&&(event.kind==='minute-close'||state.phase==='armed'))return 'BREAKOUT_LOST_LEVEL';
    return;
  }
  if(rule.kind==='support-reclaim'){
    if(event.price<Number(rule.low))return 'SUPPORT_NEW_LOW';
    const floor=Number(rule.reference);
    if(event.price<floor||event.kind==='minute-close'&&event.price===floor)return 'SUPPORT_RETEST_FAILED';
    if(event.price>Number(rule.maxEntryPrice))return 'SUPPORT_ENTRY_TOO_HIGH';
    return;
  }
  if(rule.kind==='trend-pullback'){
    if(event.price<Number(rule.support))return 'PULLBACK_SUPPORT';
    if(event.price<Number(rule.low))return 'NEW_LOW';
    if(event.price>=Number(rule.reference))return 'PULLBACK_ROOM_GONE';
    return;
  }
  if (rule.kind !== 'range') return event.price < Number(rule.low) ? 'NEW_LOW' : undefined;
  const lower = Number(rule.floor);
  const upper = Number(rule.ceiling);
  const buffer = rule.breakBufferPct / 100;
  const epsilon = 1e-10;
  if (event.price / lower < 1 - buffer - epsilon || event.price / upper > 1 + buffer + epsilon) return 'RANGE_HARD_BREAK';
  if (event.kind === 'minute-close' && (event.price < lower || event.price > upper)) return 'RANGE_CLOSE_OUTSIDE';
  if (state.phase === 'armed' && (event.price < lower || event.price > Number(rule.zoneTop))) return 'OUTSIDE_ENTRY_ZONE';
}

function canRearm(state: WatchState, proposal: SignalDecision, at: number) {
  if (at < state.cooldownUntil || !usable(proposal, at) ||
      proposal.strategyId !== state.strategyId || proposal.revision !== state.revision) return false;
  const next = proposal.rule!;
  const previous = state.rule;
  if (next.kind === 'range' && previous.kind === 'range') {
    return state.crossedMidpoint && next.floor === previous.floor && next.ceiling === previous.ceiling &&
      next.zoneTop === previous.zoneTop && next.breakBufferPct === previous.breakBufferPct;
  }
  return next.kind !== 'range' && previous.kind !== 'range' && next.eventAt > previous.eventAt;
}

// This reducer reports intent only. It never confirms a cancellation or fill on its own.
export function advance(previous: WatchState, event: WatchEvent, policy: WatchPolicy): WatchUpdate {
  if (event.at < previous.lastAt || previous.phase === 'stopped') return {state: previous};
  const state = {...previous, lastAt: event.at};

  if (event.kind === 'buy-filled' && (state.phase === 'pending' || state.phase === 'cancel-requested')) {
    return {state: {...state, phase: 'holding', buys: state.buys + 1}, effect: 'protect-position'};
  }
  if (event.kind === 'buy-cancelled' && (state.phase === 'pending' || state.phase === 'cancel-requested')) {
    return {state: {...state, phase: 'stopped',cooldownUntil:policy.cooldownAfterUnfilled?event.at+policy.cooldownMs:state.cooldownUntil}};
  }
  if (event.kind === 'position-closed' && state.phase === 'holding') {
    const consecutiveLosses = event.netPct < 0 ? state.consecutiveLosses + 1 : 0;
    const cumulativeNetPct=(state.cumulativeNetPct??0)+event.netPct;
    const lossLimit=policy.maxLossPct!==undefined&&cumulativeNetPct<=-policy.maxLossPct;
    const ended = !!state.blocked || event.at >= state.sessionExpiresAt ||
      !policy.repeat || state.buys >= policy.maxBuys || consecutiveLosses >= policy.maxConsecutiveLosses || lossLimit;
    return {state: {...state, phase: ended ? 'stopped' : 'watching', consecutiveLosses,cumulativeNetPct,
      blocked:state.blocked??(lossLimit?'SESSION_LOSS_LIMIT':undefined),
      cooldownUntil: event.at + (event.netPct < 0 ? policy.lossCooldownMs : policy.cooldownMs)}};
  }
  if (state.phase === 'cancel-requested') return {state};

  let blocked: string | undefined;
  if (event.kind === 'stop') blocked = 'USER_STOP';
  else if (event.kind === 'data-lost') blocked = 'DATA_LOST';
  else if (event.at >= state.sessionExpiresAt) blocked = 'SESSION_EXPIRED';
  else if (state.phase === 'pending' && event.at >= (state.pendingExpiresAt ?? Infinity)) blocked = 'BUY_WAIT_EXPIRED';
  else if (state.phase === 'armed' && event.at >= state.proposalExpiresAt) blocked = 'PROPOSAL_EXPIRED';
  else if (event.kind === 'price' || event.kind === 'minute-close') {
    // The episode minimum invalidates an unfilled buy. A filled buy keeps its sale policy.
    if (state.rule.kind === 'range' || state.phase === 'armed' || state.phase === 'pending') blocked = priceCancellation(state, event);
    if (state.rule.kind === 'range' && state.buys > 0 && event.price >= Number(state.rule.rearmAt)) state.crossedMidpoint = true;
  }

  if (blocked) {
    state.blocked = blocked;
    if (state.phase === 'holding') return {state};
    if (state.phase === 'pending') return {state: {...state, phase: 'cancel-requested'}, effect: 'cancel-buy'};
    return {state: {...state, phase: 'stopped',cooldownUntil:policy.cooldownAfterUnfilled?event.at+policy.cooldownMs:state.cooldownUntil}};
  }
  if (event.kind === 'setup' && state.phase === 'watching' && canRearm(state, event.decision, event.at)) {
    return {state: {...state, phase: 'armed', rule: {...event.decision.rule!},
      proposalExpiresAt: event.decision.validUntil, crossedMidpoint: false,clockOffsetMs:event.decision.clockOffsetMs}};
  }
  if (event.kind === 'buy-sent' && state.phase === 'armed') {
    return {state: {...state, phase: 'pending',
      pendingExpiresAt: Math.min(state.sessionExpiresAt, event.at + policy.pendingMs, episodeExpiry(state.rule)+(state.clockOffsetMs??0)),
      crossedMidpoint: false}};
  }
  return {state};
}
