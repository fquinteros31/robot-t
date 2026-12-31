import { gainPrice, reachedTier, trailingFloor, type ProtectionAction } from '../shared/stop-protection';
import { nearLowPrice, RollingLow, nearLowStart } from '../shared/near-low';
import { observePullback, hasEntryStrategyFeatures, type PullbackState } from '../shared/entry-strategies';
import { simulatedOpenGuard } from '../shared/open-guards';
import { updateDropWindow, type DropSample } from '../shared/drop-window';
import type { EntryStrategy, BacktestDay, BacktestEvent, BacktestPoint, BacktestPrecision, BacktestRequest, BacktestResult, BacktestSummary, BacktestTrade, BotConfig } from '../shared/types';
import { effectiveEntryConfig } from '../shared/config-migration';
import { chileLocal, chileToUtc } from '../shared/schedule';
import { maxBacktestEnd } from '../shared/backtest-range';
import { publicRateLimitedFetch } from './binance-rate-limit';
import { BacktestHistoryCache, completeHistory, historyCacheFor, type HistorySession } from './backtest-history-cache';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { BacktestBudgetError, estimateBacktestWork, selectedBacktestDays, backtestSampleCount } from '../shared/backtest-work';

export { selectedBacktestDays, backtestSampleCount };

type KlineRow=[number,string,string,string,string,string,number,...unknown[]];
export interface Candle extends BacktestPoint {
  closeTime:number;
  quoteVolume?:number;
  takerBuyQuote?:number;
  trades?:number;
}

const DATA_URL='https://data-api.binance.vision/api/v3/klines';

function localMs(day:string,time:string){return Date.parse(chileToUtc(`${day}T${time}`));}
function candle(row:KlineRow):Candle{
  const result:Candle={time:Number(row[0]),open:Number(row[1]),high:Number(row[2]),low:Number(row[3]),close:Number(row[4]),closeTime:Number(row[6])};
  // Minute reports also use flow. Older cached prices may lack these columns.
  if(result.closeTime-result.time===59_999){
    const volume=Number(row[7]),trades=Number(row[8]),buys=Number(row[10]);
    if(row[7]!=null&&Number.isFinite(volume)&&volume>=0){
      result.quoteVolume=volume;
      if(row[10]!=null&&Number.isFinite(buys)&&buys>=0&&buys<=volume)result.takerBuyQuote=buys;
    }
    if(row[8]!=null&&Number.isSafeInteger(trades)&&trades>=0)result.trades=trades;
  }
  return result;
}

export async function fetchCandles(symbol:string,interval:BacktestPrecision,start:number,end:number,requestHistory:typeof fetch,signal?:AbortSignal,history?:HistorySession,waitForBackground:(signal?:AbortSignal)=>Promise<void>=async()=>{}):Promise<Candle[]> {
  signal?.throwIfAborted();
  await waitForBackground(signal);
  const session=history??await historyCacheFor(requestHistory).session(chileLocal(new Date(start),true).slice(11),chileLocal(new Date(end),true).slice(11));
  return session.read({symbol,interval,start,end},downloadSignal=>downloadCandles(symbol,interval,start,end,requestHistory,downloadSignal,waitForBackground),signal);
}

async function downloadCandles(symbol:string,interval:BacktestPrecision,start:number,end:number,requestHistory:typeof fetch,signal:AbortSignal,waitForBackground:(signal?:AbortSignal)=>Promise<void>):Promise<Candle[]> {
  const rows:Candle[]=[];let cursor=start;const step=interval==='1s'?1_000:interval==='1h'?3600_000:60_000;
  while(cursor<end){
    signal?.throwIfAborted();
    await waitForBackground(signal);
    const query=new URLSearchParams({symbol,interval,startTime:String(cursor),endTime:String(end-1),limit:'1000'});
    let response:Response;try{const timeout=AbortSignal.timeout(15_000);response=await publicRateLimitedFetch(requestHistory,`${DATA_URL}?${query}`,{signal:signal?AbortSignal.any([signal,timeout]):timeout});}catch(error){signal?.throwIfAborted();if(error instanceof Error&&error.message.includes('pausadas por límite'))throw error;throw new Error('No se pudo descargar el historial público de Binance. Revisa tu conexión e inténtalo nuevamente.');}
    const data=await response.json().catch(()=>undefined) as KlineRow[]|{msg?:string}|undefined;
    signal?.throwIfAborted();
    if(!response.ok||!Array.isArray(data))throw new Error(typeof data==='object'&&data&&'msg' in data&&data.msg?`Binance: ${data.msg}`:'Binance no entregó datos históricos válidos');
    const batch=data.map(candle).filter(row=>row.time>=start&&row.time<end&&[row.open,row.high,row.low,row.close].every(Number.isFinite));rows.push(...batch);
    if(data.length<1000)break;const next=Number(data.at(-1)?.[0])+step;if(!Number.isFinite(next)||next<=cursor)break;cursor=next;
  }
  signal.throwIfAborted();
  return [...new Map(rows.map(row=>[row.time,row])).values()].sort((a,b)=>a.time-b.time);
}

function samples(row:Candle){const duration=Math.max(1,row.closeTime-row.time);const rising=row.close>=row.open;const prices=rising?[row.open,row.low,row.high,row.close]:[row.open,row.high,row.low,row.close];return prices.map((price,index)=>({time:row.time+duration*index/3,price}));}
const pct=(price:number,base:number)=>(price/base-1)*100;
export function completeLowWarmup(rows:Candle[],from:number,to:number){
 let cursor=from;for(const row of rows){if(row.time!==cursor||row.closeTime<row.time||row.closeTime>=to||!Number.isFinite(row.low)||row.low<=0)return false;cursor=row.closeTime+1;}return cursor===to&&from<to;
}
export async function fetchLowWarmup(config:BotConfig,start:number,requestHistory:typeof fetch,signal?:AbortSignal,history?:HistorySession,waitForBackground:(signal?:AbortSignal)=>Promise<void>=async()=>{}){
 const setting=config.nearLow!;
 if(setting.mode==='manual')return [];
 let cursor=nearLowStart(setting,start);if(cursor>=start)throw new Error('La fecha del mínimo debe ser anterior al inicio de la simulación');
 if(setting.mode!=='since')return fetchCandles(config.symbol,'1s',cursor,start,requestHistory,signal,history,waitForBackground);
 const rows:Candle[]=[];while(cursor<start){const remaining=start-cursor,step=cursor%3600000===0&&remaining>=3600000?3600000:cursor%60000===0&&remaining>=60000?60000:1000;
  const edge=step===3600000?start:step===60000?Math.min(start,Math.floor(cursor/3600000)*3600000+3600000):Math.min(start,Math.floor(cursor/60000)*60000+60000);
  const end=cursor+Math.floor((edge-cursor)/step)*step;rows.push(...await fetchCandles(config.symbol,step===3600000?'1h':step===60000?'1m':'1s',cursor,end,requestHistory,signal,history,waitForBackground));cursor=end;
 }return rows;
}

export function simulateBacktestDay(config:BotConfig,rows:Candle[],day:string,start:number,end:number,warmup:Candle[]=[],costPerSidePercent=0,signal?:AbortSignal):BacktestDay {
  signal?.throwIfAborted();
  config={...config,nearLow:config.loop?config.nearLow:undefined,secondOpportunity:undefined,cancelDropPercent:config.pursuit?config.cancelDropPercent:undefined};
  const events:BacktestEvent[]=[];const trades:BacktestTrade[]=[];const first=rows[0];
  if(!first)return {date:day,status:'no-entry',pnlPercent:0,trades,events};
  const lowConfig=config.loop?config.nearLow:undefined;const rollingLow=new RollingLow();
  if(lowConfig?.mode==='manual')rollingLow.add(start,Number(lowConfig.initialPrice));
  else if(lowConfig){const from=nearLowStart(lowConfig,start);if(!completeLowWarmup(warmup,from,start))throw new Error('Falta historial previo completo para validar cercanía al mínimo');for(const row of warmup)rollingLow.add(row.time,row.low);}
  const opening=first.open,sendAt=start+(config.startDelaySeconds??0)*1000;let delayed=!lowConfig&&!config.loop&&!config.pursuitOnly&&(config.startDelaySeconds??0)>0,mainCancelled=false;
  let strategy:EntryStrategy='main',weaknessReference:number|undefined,activationStartedAt:number|undefined,pendingSent=!lowConfig&&!config.pursuitOnly&&!delayed&&config.loopActivationDropPercent===undefined,pursuitFailed=false;
  const pullbackState:PullbackState={high:opening};
  let dropWindow:DropSample[]=[{time:start,price:first.open}];
  const rolling=config.loopDropReference==='rolling-high';
  let attempt=1,cycleStart=start,reference=first.open,tracking=config.activationMode==='none',low=first.open,activationTarget=config.activationMode==='price'?config.activationValue:config.activationMode==='percent'?first.open*(1+config.activationValue/100):first.open;
  let waitingForDrop=config.loopActivationDropPercent!==undefined;tracking=tracking&&!waitingForDrop;
  if(config.pursuitOnly)tracking=false;
  if(pendingSent&&tracking)activationStartedAt=start;
  let cancelled=false;let position:BacktestTrade|undefined;let resumeAt:number|undefined;let high=0;let last=first.open;let reentryLow:number|undefined;
  let secured:ProtectionAction|undefined,securedTier=-1,exitPeak=0;
  if(waitingForDrop)events.push({time:start,kind:'tracking',label:`Espera caída de ${config.loopActivationDropPercent}% antes del trailing BUY`,price:first.open});
  if(config.pursuitOnly)events.push({time:start,kind:'tracking',label:`Solo rebotes: observa las rutas habilitadas sin compra principal`,price:first.open});
  if(delayed)events.push({time:start,kind:'tracking',label:`Open fijado; espera ${config.startDelaySeconds} segundos antes de enviar la BUY`,price:opening});
  if(tracking&&!delayed&&pendingSent)events.push({time:start,kind:'tracking',label:'Trailing BUY comenzó a seguir el precio',price:first.open});
  const deadline=config.cancelAfterMinutes?start+config.cancelAfterMinutes*60_000:undefined;let deadlineReached=false,sessionRiseStopped=false,sessionLossStopped=false,cumulativeNet=0;
  const restart=(time:number,price:number)=>{strategy='main';weaknessReference=undefined;activationStartedAt=undefined;pendingSent=!lowConfig&&config.loopActivationDropPercent===undefined;attempt=1;cycleStart=time;reference=price;dropWindow=[{time,price}];waitingForDrop=config.loopActivationDropPercent!==undefined;tracking=!waitingForDrop&&config.activationMode==='none';activationStartedAt=pendingSent&&tracking?time:undefined;low=price;activationTarget=config.activationMode==='price'?config.activationValue:config.activationMode==='percent'?price*(1+config.activationValue/100):price;events.push({time,kind:'tracking',label:waitingForDrop?`Loop: espera caída de ${config.loopActivationDropPercent}% antes del trailing BUY`:'Loop: comenzó una nueva entrada',price});};
  for(const row of rows){
    signal?.throwIfAborted();
    for(const point of samples(row)){
      if(point.time<start||point.time>=end)continue;last=point.price;
      if(lowConfig)rollingLow.add(point.time,point.price);
      if(deadline&&!deadlineReached&&point.time>=deadline){deadlineReached=true;events.push({time:deadline,kind:'timeout',label:`Plazo general de ${config.cancelAfterMinutes} minutos agotado`});if(!position){cancelled=true;events.push({time:deadline,kind:'cancelled',label:'Entrada cancelada por plazo general'});}}
      if(config.loop&&config.loopStopRisePercent&&!sessionRiseStopped&&!cancelled&&point.price>=opening*(1+config.loopStopRisePercent/100)){sessionRiseStopped=true;events.push({time:point.time,kind:'cancelled',label:`Nuevas compras detenidas por subida de ${config.loopStopRisePercent}% desde el inicio de sesión`,price:point.price});if(!position)cancelled=true;}
      if(position){
        high=Math.max(high,point.price);position.maxGainPercent=Math.max(position.maxGainPercent,pct(high,position.entryPrice));position.maxDrawdownPercent=Math.min(position.maxDrawdownPercent,pct(point.price,position.entryPrice));
        const exitConfig=effectiveEntryConfig(config,position.pursuitUsed,position.strategy==='pullback');
        exitPeak=Math.max(exitPeak,point.price);
        const trigger=secured?.mode==='stop'?Number(secured.level):secured?.mode==='trailing'?trailingFloor(exitPeak,secured.percent).toNumber():exitConfig.exitMode==='stop'?position.entryPrice*(1-exitConfig.exitPercent/100):high*(1-exitConfig.exitPercent/100);
        if(point.price<=trigger){const exitPrice=point.price;position.exitTime=point.time;position.exitPrice=exitPrice;position.pnlPercent=pct(exitPrice,position.entryPrice);position.status='completed';cumulativeNet+=((1+position.pnlPercent/100)*(1-costPerSidePercent/100)/(1+costPerSidePercent/100)-1)*100;if(config.loopMaxLossPercent&&cumulativeNet<=-config.loopMaxLossPercent+1e-10){sessionLossStopped=true;events.push({time:point.time,kind:'cancelled',label:`Límite de pérdida acumulada alcanzado: ${cumulativeNet.toFixed(4)}%; no abre más compras`,price:point.price});}events.push({time:point.time,kind:'exit',label:secured?'Venta por Asegurar tramos · tramo '+(securedTier+1):exitConfig.exitMode==='stop'?'Venta por Stop Loss':'Venta por Trailing Stop',price:exitPrice});position=undefined;if(config.loop&&!deadlineReached&&!sessionRiseStopped&&!sessionLossStopped&&(!config.loopMaxBuys||trades.length<config.loopMaxBuys)){if(config.loopReentry==='lower-low'){reentryLow=low;events.push({time:point.time,kind:'tracking',label:'Espera un precio por debajo del mínimo del trailing BUY anterior',price:low});}else if(config.loopBuyWaitMinutes){resumeAt=point.time+config.loopBuyWaitMinutes*60_000;events.push({time:point.time,kind:'tracking',label:`Espera de ${config.loopBuyWaitMinutes} minutos antes de la siguiente compra`});}else restart(point.time+1,exitPrice);}else cancelled=true;}
        if(position&&config.stopProtection){
          const activeTier=reachedTier(config.stopProtection,String(position.entryPrice),String(point.price));
          const tier=config.stopProtection.tiers[activeTier];
          if(tier&&activeTier>securedTier){
            const nextFloor=tier.mode==='stop'?gainPrice(position.entryPrice,tier.gain):trailingFloor(point.price,tier.percent);
            if(nextFloor.gt(trigger)&&nextFloor.lt(point.price)){
              secured=tier.mode==='stop'?{mode:'stop',level:nextFloor.toFixed()}:{mode:'trailing',percent:tier.percent};
              securedTier=activeTier;exitPeak=point.price;
              events.push({time:point.time,kind:'tracking',label:'Asegurar tramos · tramo '+(activeTier+1)+(tier.mode==='stop'?' · stop fijo':' · trailing SELL'),price:nextFloor.toNumber()});
            }
          }
        }
        continue;
      }
      if(cancelled)continue;
      if(reentryLow!==undefined){
        if(point.price>=reentryLow)continue;
        reentryLow=undefined;
        events.push({time:point.time,kind:'tracking',label:'Ruptura del mínimo anterior. Nuevo ciclo de repetición.',price:point.price});
        restart(point.time,point.price);
      }
      if(resumeAt!==undefined){if(point.time<resumeAt)continue;resumeAt=undefined;restart(point.time,point.price);}
      let pullbackReady=false;
      if(config.pullback&&!config.loop){const wasInvalid=pullbackState.invalidated;pullbackReady=observePullback(config.pullback,opening,point.price,pullbackState);if(!wasInvalid&&pullbackState.invalidated)events.push({time:point.time,kind:'cancelled',label:pullbackState.reason??'Pullback invalidado',price:point.price});}
      const active=effectiveEntryConfig(config,strategy==='pursuit',strategy==='pullback');
      if(pendingSent&&(active.weaknessPercent||active.activationTimeoutSeconds)){
        if(!tracking&&point.price>=activationTarget){tracking=true;activationStartedAt??=point.time;weaknessReference??=point.price;low=point.price;events.push({time:point.time,kind:'activation',label:'Activation Price alcanzado; comenzó el trailing',price:point.price});}
        if(tracking){weaknessReference??=point.price;activationStartedAt??=point.time;}
      }
      const lostStrength=pendingSent&&!!active.weaknessPercent&&weaknessReference!==undefined&&point.price*100<=weaknessReference*(100-active.weaknessPercent);
      const activationTimedOut=pendingSent&&!!active.activationTimeoutSeconds&&activationStartedAt!==undefined&&point.time>=activationStartedAt+active.activationTimeoutSeconds*1000;
      if(lostStrength||activationTimedOut||(strategy==='pullback'&&pendingSent&&pullbackState.invalidated)){
        events.push({time:point.time,kind:'cancelled',label:activationTimedOut?'Entrada cancelada por tiempo sin compra desde la activación':lostStrength?'Entrada cancelada por pérdida de fuerza desde la activación':'Pullback cancelado por corrección excesiva',price:point.price});
        if(strategy==='pullback'){pullbackState.invalidated=true;pullbackReady=false;}else if(strategy==='pursuit')pursuitFailed=true;
        mainCancelled=true;pendingSent=false;weaknessReference=undefined;activationStartedAt=undefined;
        if(config.loop||(!config.pursuit&&!config.pullback)){cancelled=true;continue;}
      }
      const deepReady:boolean=!config.loop&&!!config.pursuit&&!pursuitFailed&&(strategy as EntryStrategy)!=='pursuit'&&point.price<=opening*(1-config.cancelDropPercent!/100);
      const nextStrategy:EntryStrategy|undefined=deepReady?'pursuit':pullbackReady&&((strategy as EntryStrategy)!=='pursuit'||pursuitFailed)&&(strategy as EntryStrategy)!=='pullback'?'pullback':undefined;
      if(nextStrategy){
        strategy=nextStrategy;attempt=nextStrategy==='pursuit'?2:3;mainCancelled=true;delayed=false;pendingSent=true;weaknessReference=undefined;activationStartedAt=undefined;
        if(nextStrategy==='pullback')pullbackState.attempted=true;
        const next=effectiveEntryConfig(config,nextStrategy==='pursuit',nextStrategy==='pullback');tracking=next.activationMode==='none';weaknessReference=tracking?point.price:undefined;activationStartedAt=tracking?point.time:undefined;low=point.price;activationTarget=next.activationMode==='price'?next.activationValue:next.activationMode==='percent'?point.price*(1+next.activationValue/100):point.price;
        events.push({time:point.time,kind:'pursuit',label:nextStrategy==='pullback'?'Pullback habilitado: busca rebote desde los nuevos mínimos':'Caída de persecución alcanzada; compra principal omitida y persecución habilitada sin esperar el inicio principal',price:point.price});
      }
      if(!config.loop&&attempt===1){
        const reason=simulatedOpenGuard(config,opening,point.price,'touch')??(delayed&&point.time>=sendAt?simulatedOpenGuard(config,opening,point.price,'at-start'):undefined);
        if(reason&&!mainCancelled){mainCancelled=true;events.push({time:point.time,kind:'cancelled',label:reason==='rise'?'Compra principal cancelada por subida desde el open':'Compra principal cancelada por caída desde el open',price:point.price});if(!config.pursuit&&!config.pullback)cancelled=true;}
        if(mainCancelled||config.pursuitOnly)continue;
        if(delayed){if(point.time<sendAt)continue;delayed=false;pendingSent=true;low=point.price;tracking=config.activationMode==='none';weaknessReference=tracking?point.price:undefined;activationStartedAt=tracking?point.time:undefined;events.push({time:point.time,kind:'tracking',label:'Espera finalizada; entrada principal habilitada para envío',price:point.price});}
      }
      if(!config.loop&&strategy!=='main'&&!pendingSent)continue;
      if(config.loop&&!lowConfig&&!rolling&&waitingForDrop&&config.loopEntryTimeoutSeconds&&point.time>=cycleStart+config.loopEntryTimeoutSeconds*1000){
        events.push({time:cycleStart+config.loopEntryTimeoutSeconds*1000,kind:'timeout',label:`Loop: ${config.loopEntryTimeoutSeconds/60} minutos sin alcanzar la caída; reinicia la espera`});restart(point.time,point.price);
      }
      if(lowConfig&&!pendingSent){
        if(rolling&&waitingForDrop)reference=updateDropWindow(dropWindow,point.time,point.price,(config.loopDropWindowMinutes??5)*60_000);
        const deadline=(lowConfig.waitSeconds===undefined?Infinity:cycleStart+lowConfig.waitSeconds*1000),lowNow=rollingLow.minimum(nearLowStart(lowConfig,point.time,start))!;
        const ready=nearLowPrice(point.price,lowNow,lowConfig.distancePercent)&&(config.loopActivationDropPercent===undefined||point.price<=reference*(1+config.loopActivationDropPercent/100));
        if(point.time>deadline||!ready&&point.time>=deadline){cancelled=true;events.push({time:point.time,kind:'cancelled',label:'Espera máxima de cercanía agotada; repetición detenida',price:point.price});continue;}
        if(!ready)continue;
        waitingForDrop=false;pendingSent=true;tracking=config.activationMode==='none';low=point.price;activationTarget=config.activationMode==='price'?config.activationValue:config.activationMode==='percent'?point.price*(1+config.activationValue/100):point.price;weaknessReference=tracking?point.price:undefined;activationStartedAt=tracking?point.time:undefined;
        events.push({time:point.time,kind:'tracking',label:'Cercanía al mínimo alcanzada; compra de repetición habilitada inmediatamente',price:point.price});
      }
      if(waitingForDrop){
        if(rolling)reference=updateDropWindow(dropWindow,point.time,point.price,(config.loopDropWindowMinutes??5)*60_000);
        if(point.price>reference*(1+config.loopActivationDropPercent!/100))continue;
        waitingForDrop=false;pendingSent=true;tracking=config.activationMode==='none';weaknessReference=tracking?point.price:undefined;activationStartedAt=tracking?point.time:undefined;reference=point.price;low=point.price;activationTarget=config.activationMode==='price'?config.activationValue:config.activationMode==='percent'?point.price*(1+config.activationValue/100):point.price;
        events.push({time:point.time,kind:'activation',label:`Caída de ${config.loopActivationDropPercent}% alcanzada desde ${rolling?'máximo de ventana móvil':'inicio del intento'}; entrada habilitada`,price:point.price});
      }
      if(config.pursuitOnly&&attempt===1)continue;
      if(!tracking&&point.price>=activationTarget){tracking=true;activationStartedAt??=point.time;weaknessReference??=point.price;low=point.price;events.push({time:point.time,kind:'activation',label:'Activation Price alcanzado; comenzó el trailing',price:point.price});}
      if(!tracking)continue;
      low=Math.min(low,point.price);const entryTrailing=effectiveEntryConfig(config,strategy==='pursuit',strategy==='pullback').entryTrailingPercent;const entryTrigger=low*(1+entryTrailing/100);
      if(point.price>=entryTrigger){pendingSent=false;position={entryTime:point.time,entryPrice:point.price,pnlPercent:0,maxGainPercent:0,maxDrawdownPercent:0,pursuitUsed:strategy==='pursuit',...(hasEntryStrategyFeatures(config)?{strategy}:{}),status:'open'};trades.push(position);if(config.loop&&config.loopMaxBuys&&trades.length>=config.loopMaxBuys)events.push({time:point.time,kind:'tracking',label:`Límite de ${config.loopMaxBuys} compras alcanzado; conserva la salida y no abre más entradas`,price:point.price});high=point.price;secured=undefined;securedTier=-1;exitPeak=point.price;events.push({time:point.time,kind:'entry',label:`Compra por rebote de ${entryTrailing}%${attempt===2?' en persecución':''}`,price:point.price});}
    }
  }
  if(position){position.pnlPercent=pct(last,position.entryPrice);position.maxGainPercent=Math.max(position.maxGainPercent,pct(high,position.entryPrice));position.maxDrawdownPercent=Math.min(position.maxDrawdownPercent,pct(last,position.entryPrice));events.push({time:end-1,kind:'open',label:'La prueba terminó con la posición abierta',price:last});}
  const pnlPercent=trades.reduce((sum,trade)=>sum+trade.pnlPercent,0);const status=position?'open':trades.some(trade=>trade.status==='completed')?'completed':cancelled?'cancelled':'no-entry';
  return {date:day,status,pnlPercent,trades,events};
}

async function mapLimited<T,R>(items:T[],limit:number,fn:(item:T)=>Promise<R>){const output=new Array<R>(items.length);let next=0;await Promise.all(Array.from({length:Math.min(limit,items.length)},async()=>{for(;;){const index=next++;if(index>=items.length)return;output[index]=await fn(items[index]);}}));return output;}

export function summarizeBacktestDays(days:BacktestDay[]):BacktestSummary {const trades=days.flatMap(day=>day.trades);const completed=trades.filter(trade=>trade.status==='completed');const pnl=days.map(day=>day.pnlPercent);const average=(values:number[])=>values.length?values.reduce((a,b)=>a+b,0)/values.length:0;const compounded=pnl.reduce((value,item)=>value*(1+item/100),1);const wins=completed.filter(trade=>trade.pnlPercent>0).length;return {days:days.length,daysWithEntry:days.filter(day=>day.trades.length).length,completedTrades:completed.length,openTrades:trades.length-completed.length,wins,losses:completed.filter(trade=>trade.pnlPercent<0).length,winRate:completed.length?wins/completed.length*100:0,averageDailyPnlPercent:average(pnl),averageTradePnlPercent:average(trades.map(trade=>trade.pnlPercent)),totalPnlPercent:pnl.reduce((a,b)=>a+b,0),compoundedPnlPercent:(compounded-1)*100,averageMaxGainPercent:average(trades.map(trade=>trade.maxGainPercent)),averageMaxDrawdownPercent:average(trades.map(trade=>trade.maxDrawdownPercent))};}

export async function runBacktest(request:BacktestRequest,requestHistory:typeof fetch=fetch,historyCache:BacktestHistoryCache=historyCacheFor(requestHistory),waitForBackground:(signal?:AbortSignal)=>Promise<void>=async()=>{},signal?:AbortSignal):Promise<BacktestResult> {
  if(request.config.marketStrategy)throw new Error('La estrategia requiere su simulador de señales.');
  signal?.throwIfAborted();
  await waitForBackground(signal);
  signal?.throwIfAborted();
  if(request.dateTo<request.dateFrom)throw new Error('La fecha final debe ser igual o posterior a la inicial');
  if(request.dateTo>maxBacktestEnd(request.dateFrom))throw new Error('El rango puede incluir como máximo 95 meses');
  const days=selectedBacktestDays(request.dateFrom,request.dateTo,request.includeWeekends);if(!days.length)throw new Error('El período seleccionado solo contiene fines de semana. Activa “Incluir fines de semana” o elige días hábiles.');const precision:BacktestPrecision='1s';
  const estimate=estimateBacktestWork(request);
  if(!estimate.withinLimit)throw new BacktestBudgetError(estimate.work,estimate.limit);
  const single=request.dateFrom===request.dateTo;
  const history=await historyCache.session(request.startTime,request.endTime);
  signal?.throwIfAborted();
  const results=await mapLimited(days,4,async day=>{
    signal?.throwIfAborted();
    await waitForBackground(signal);
    signal?.throwIfAborted();
    const start=localMs(day,request.startTime),end=localMs(day,request.endTime);
    const rows=await fetchCandles(request.config.symbol,precision,start,end,requestHistory,signal,history,waitForBackground);
    signal?.throwIfAborted();
    await waitForBackground(signal);
    signal?.throwIfAborted();
    if(!completeHistory({symbol:request.config.symbol,interval:precision,start,end},rows)){
      await yieldTurn();
      return {day:undefined,missingDate:day,rows:[] as Candle[]};
    }
    const warmup=request.config.loop&&request.config.nearLow?await fetchLowWarmup(request.config,start,requestHistory,signal,history,waitForBackground):[];
    signal?.throwIfAborted();
    const dayResult=simulateBacktestDay(request.config,rows,day,start,end,warmup,0,signal);
    // Let order monitoring, priority changes and cancellation run between simulated days.
    await yieldTurn();
    return {rows:single?rows:[],missingDate:undefined,day:dayResult};
  });
  signal?.throwIfAborted();
  const missingDates=results.flatMap(result=>result.missingDate?[result.missingDate]:[]);
  const validResults=results.filter((result):result is {rows:Candle[];missingDate:undefined;day:BacktestDay}=>!!result.day);
  if(!validResults.length)throw new Error('Binance no entregó sesiones completas de 1 segundo para la moneda y el período seleccionados');
  const backtestDays=validResults.map(result=>result.day);
  return {symbol:request.config.symbol,dateFrom:request.dateFrom,dateTo:request.dateTo,startTime:request.startTime,endTime:request.endTime,includeWeekends:request.includeWeekends,precision,points:single?validResults[0].rows.map(({closeTime:_,...point})=>point):[],days:backtestDays,summary:summarizeBacktestDays(backtestDays),requestedDays:days.length,missingDates,source:`Binance Spot · datos públicos de mercado. ${history.description()}`,assumptions:[...(missingDates.length?[`Se excluyeron ${missingDates.length} día(s) sin historial completo de 1 segundo (${missingDates.join(', ')}).`]:[]),...(request.config.stopProtection?['Los tramos se simulan con reemplazo confirmado en la muestra observada. El historial no reproduce rechazos, desconexiones ni el resguardo por fallos de Binance.']:[]),request.includeWeekends?'El rango incluye sábados y domingos.':'Los sábados y domingos se excluyen del rango y de todos los promedios.','Cada fecha usa la misma resolución de 1 segundo; el orden interno OHLC de cada segundo se aproxima.','P/L bruto sin comisiones, spread ni deslizamiento de una orden Market.','La compra y la venta se estiman al precio observado que cruza el disparador.','Una posición que sigue abierta al terminar se valora con el último precio disponible.']};
}
