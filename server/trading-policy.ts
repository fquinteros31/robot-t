import Decimal from 'decimal.js';
import { entryCapital } from '../shared/engine-policy';
import { isActiveRun } from '../shared/execution-state';
import type { Environment } from '../shared/types';
import type { Store } from './store';

export const TRADING_POLICY_KEY='engine-trading-policy';
export const DEFAULT_MAX_ORDER_USDT=10_000;
export const DEFAULT_MAX_EXPOSURE_USDT=50_000;
export const MAX_POLICY_USDT=1_000_000_000;

export interface TradingPolicy {
  version:1;
  maxOrderUsdt:number;
  maxExposureUsdt:number;
  updatedAt:string;
  updatedBy?:string;
}

export class TradingPolicyError extends Error {
  constructor(readonly code:string,message:string,readonly status=409){
    super(message);
  }
}

const D=(value:Decimal.Value)=>new Decimal(value);
function validLimit(value:unknown):value is number {
  return typeof value==='number'&&Number.isFinite(value)&&value>0&&value<=MAX_POLICY_USDT;
}

export function defaultTradingPolicy():TradingPolicy {
  return {version:1,maxOrderUsdt:DEFAULT_MAX_ORDER_USDT,maxExposureUsdt:DEFAULT_MAX_EXPOSURE_USDT,updatedAt:new Date(0).toISOString()};
}

type Limits=Pick<TradingPolicy,'maxOrderUsdt'|'maxExposureUsdt'>;
const installationLimits=new WeakMap<object,Limits>();

export function applyInstallationLimits(store:Store,limits:Limits){
  if(!validLimit(limits.maxOrderUsdt)||!validLimit(limits.maxExposureUsdt)||limits.maxOrderUsdt>limits.maxExposureUsdt){
    throw new TradingPolicyError('INVALID_POLICY','Topes de instalación inválidos.');
  }
  installationLimits.set(store,{maxOrderUsdt:limits.maxOrderUsdt,maxExposureUsdt:limits.maxExposureUsdt});
}

export function readTradingPolicy(store:Pick<Store,'get'>):TradingPolicy {
  const policy=storedPolicy(store);
  const limits=installationLimits.get(store);
  if(!limits)return policy;
  return {...policy,maxOrderUsdt:Math.min(policy.maxOrderUsdt,limits.maxOrderUsdt),
    maxExposureUsdt:Math.min(policy.maxExposureUsdt,limits.maxExposureUsdt)};
}

function storedPolicy(store:Pick<Store,'get'>):TradingPolicy {
  const raw=store.get<unknown>(TRADING_POLICY_KEY);
  if(raw===undefined)return defaultTradingPolicy();
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new TradingPolicyError('TRADING_POLICY_INVALID','La política de límites del motor está dañada; no se permiten entradas nuevas.');
  const record=raw as Record<string,unknown>;
  if(record.version!==1||!validLimit(record.maxOrderUsdt)||!validLimit(record.maxExposureUsdt)||typeof record.updatedAt!=='string'||!record.updatedAt){
    throw new TradingPolicyError('TRADING_POLICY_INVALID','La política de límites del motor es inválida; no se permiten entradas nuevas.');
  }
  return {version:1,maxOrderUsdt:record.maxOrderUsdt,maxExposureUsdt:record.maxExposureUsdt,updatedAt:record.updatedAt,...(typeof record.updatedBy==='string'&&record.updatedBy?{updatedBy:record.updatedBy}:{})};
}

export function updateTradingPolicy(store:Store,input:{maxOrderUsdt:number;maxExposureUsdt:number},options:{confirmedByPasskey?:boolean;actorUserId?:string;now?:number}={}):TradingPolicy {
  if(!validLimit(input.maxOrderUsdt)||!validLimit(input.maxExposureUsdt))throw new TradingPolicyError('INVALID_POLICY','Los límites deben ser montos positivos y finitos en USDT.',400);
  const current=readTradingPolicy(store);
  const limits=installationLimits.get(store);
  if(limits&&(input.maxOrderUsdt>limits.maxOrderUsdt||input.maxExposureUsdt>limits.maxExposureUsdt)){
    throw new TradingPolicyError('INSTALLATION_LIMIT','Los límites superan los topes aprobados del servidor.',403);
  }
  const raising=input.maxOrderUsdt>current.maxOrderUsdt||input.maxExposureUsdt>current.maxExposureUsdt;
  if(raising&&options.confirmedByPasskey!==true){
    throw new TradingPolicyError('POLICY_ELEVATION_REQUIRES_APPROVAL','Para elevar los límites de una orden o de exposición se requiere confirmación con llave de acceso. No se modificó la política.');
  }
  const policy:TradingPolicy={
    version:1,maxOrderUsdt:input.maxOrderUsdt,maxExposureUsdt:input.maxExposureUsdt,
    updatedAt:new Date(options.now??Date.now()).toISOString(),
    ...(options.actorUserId?{updatedBy:options.actorUserId}:{}),
  };
  store.transaction(()=>{
    store.set(TRADING_POLICY_KEY,policy);
    store.event(null,'TRADING_POLICY_UPDATED',{maxOrderUsdt:policy.maxOrderUsdt,maxExposureUsdt:policy.maxExposureUsdt});
  });
  return policy;
}

export function currentExposure(
  store:Pick<Store,'liveBots'|'usesProfileIdentity'|'profileVisible'>,
  input:{environment:Environment;excludeBotId?:string;profileId?:string;reserved?:Iterable<Decimal.Value>},
):Decimal {
  let total=D(0);
  for(const bot of store.liveBots()){
    if(bot.environment!==input.environment||bot.id===input.excludeBotId)continue;
    if(input.profileId&&store.usesProfileIdentity()&&!store.profileVisible(bot.id,input.profileId))continue;
    if(!isActiveRun(bot))continue;
    if(bot.buyCost)total=total.add(D(bot.buyCost));
    else if(bot.capitalReserved){
      const filled=D(bot.entryOrder?.cummulativeQuoteQty??0);
      total=total.add(Decimal.max(0,entryCapital(bot).sub(filled)));
    }
  }
  if(input.reserved)for(const amount of input.reserved)total=total.add(D(amount));
  return total;
}

export function assertTradingOrderAllowed(
  store:Pick<Store,'get'|'liveBots'|'usesProfileIdentity'|'profileVisible'>,
  input:{environment:Environment;orderUsdt:Decimal.Value;excludeBotId?:string;reserved?:Iterable<Decimal.Value>;profileId?:string;policy?:TradingPolicy},
):TradingPolicy {
  const policy=input.policy??readTradingPolicy(store);
  const order=D(input.orderUsdt);
  if(!order.isFinite()||order.lte(0))throw new TradingPolicyError('INVALID_ORDER_AMOUNT','El monto de la orden debe ser positivo.',400);
  if(order.gt(policy.maxOrderUsdt)){
    throw new TradingPolicyError('ORDER_LIMIT_EXCEEDED',`La orden de ${order.toFixed(2)} USDT supera el límite máximo por orden de ${D(policy.maxOrderUsdt).toFixed(2)} USDT.`);
  }
  const exposure=currentExposure(store,{environment:input.environment,excludeBotId:input.excludeBotId,profileId:input.profileId,reserved:input.reserved});
  if(exposure.add(order).gt(policy.maxExposureUsdt)){
    throw new TradingPolicyError('EXPOSURE_LIMIT_EXCEEDED',`La exposición de ${exposure.add(order).toFixed(2)} USDT supera el límite máximo de ${D(policy.maxExposureUsdt).toFixed(2)} USDT.`);
  }
  return policy;
}
