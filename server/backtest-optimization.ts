import { randomUUID } from 'node:crypto';
import type { BacktestWorkQueue } from './backtest-work';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { z } from 'zod';
import type { BacktestDay, BotConfig } from '../shared/types';
import { MAX_OPTIMIZATION_COMBINATIONS, MAX_OPTIMIZATION_SYMBOLS, availableOptimizationFields, optimizationCombinationCount, optimizationFields, parseOptimizationValues, withOptimizationValue, type OptimizationCandidate, type OptimizationJob, type OptimizationMetrics, type OptimizationRequest, type OptimizationResult } from '../shared/backtest-optimization';
import { estimateOptimizationWork } from '../shared/backtest-work';
import { normalizeSymbol } from '../shared/symbol';
import { chileToUtc } from '../shared/schedule';
import { backtestSchema } from './backtest-validation';
import { nearLowStart } from '../shared/near-low';
import { completeLowWarmup, fetchLowWarmup, fetchCandles, selectedBacktestDays, simulateBacktestDay } from './backtest';
import { configSchema } from './rules';
import { BacktestHistoryCache, completeHistory, historyCacheFor } from './backtest-history-cache';
import { OptimizationFiles, sanitizedCleanupId, type PinnedOptimizationFile } from './optimization-files';
import { optimizationPeriodTotal } from '../shared/optimization-results';
import { diagnostics } from './diagnostics';

export const optimizationSchema=backtestSchema.safeExtend({
  variations:z.record(z.string(),z.array(z.number().finite()).min(1).max(20)),
  exitModes:z.array(z.enum(['stop','trailing'])).min(1).max(2),
  costPerSidePercent:z.number().finite().min(0).max(5),
  validationPercent:z.number().int().min(0).max(50),
  minCompletedTrades:z.number().int().min(0).max(1000000).default(0),
  exportOnly:z.boolean().default(false),
  positiveOnly:z.boolean().default(false),
  symbols:z.array(z.preprocess(v=>typeof v==='string'?normalizeSymbol(v):v,z.string().regex(/^[A-Z0-9]+USDT$/))).min(1).max(MAX_OPTIMIZATION_SYMBOLS).optional(),
  criterion:z.enum(['profit','drawdown','win-rate'])
});

export function optimizationPlan(input:unknown){
  const request=optimizationSchema.parse(input) as OptimizationRequest;
  if(request.symbols&&!request.exportOnly)throw new Error('La lista de monedas está disponible únicamente en Solo informe .md.');
  if(request.symbols)request.symbols=[...new Set(request.symbols)];
  const allowed=new Set(availableOptimizationFields(request.config));
  for(const [key,values] of Object.entries(request.variations)){
    if(!allowed.has(key as keyof typeof optimizationFields))throw new Error(`No se puede variar ${key} en este robot; habilita primero ese parámetro en la configuración`);
    request.variations[key as keyof typeof optimizationFields]=parseOptimizationValues(values!.join(';'),key as keyof typeof optimizationFields);
  }
  request.exitModes=[...new Set(request.exitModes)];
  const count=optimizationCombinationCount(request.variations,request.exitModes);
  if(count<2)throw new Error('Selecciona al menos dos combinaciones diferentes');
  if(count>MAX_OPTIMIZATION_COMBINATIONS)throw new Error(`La búsqueda admite hasta ${MAX_OPTIMIZATION_COMBINATIONS} combinaciones; reduce los valores seleccionados`);
  const dates=selectedBacktestDays(request.dateFrom,request.dateTo,request.includeWeekends);
  if(!dates.length)throw new Error('El período solo contiene fines de semana; incluye fines de semana o elige días hábiles');
  const estimate=estimateOptimizationWork({
    config:request.config,dateFrom:request.dateFrom,dateTo:request.dateTo,startTime:request.startTime,endTime:request.endTime,
    includeWeekends:request.includeWeekends,variations:request.variations,exitModes:request.exitModes,symbols:request.symbols,exportOnly:request.exportOnly,
  });
  if(!request.exportOnly&&!estimate.withinLimit)throw new Error(`La búsqueda supera el límite de la tabla (${estimate.work.toLocaleString('es-CL')} muestras frente a ${estimate.limit.toLocaleString('es-CL')}). Elige «Solo informe .md» para procesar el período por bloques, o reduce las combinaciones, los días o el horario.`);
  // Daily timezone validation happens inside the asynchronous job so a long
  // date range cannot block order monitoring while this request is accepted.
  const configs:BotConfig[]=[];
  function expand(config:BotConfig,entries:[string,number[]][],index=0){
    if(index===entries.length){configs.push(configSchema.parse(config));return;}
    const [key,values]=entries[index];
    for(const value of values)expand(withOptimizationValue(config,key as keyof typeof optimizationFields,value),entries,index+1);
  }
  for(const exitMode of request.exitModes)expand(request.config.pursuitOnly?(request.config.pursuit?{...request.config,pursuit:{...request.config.pursuit,exitMode}}:{...request.config,pullback:{...request.config.pullback!,exitMode}}):{...request.config,exitMode},Object.entries(request.variations) as [string,number[]][]);
  const validationCount=request.validationPercent&&dates.length>1?Math.min(dates.length-1,Math.max(1,Math.ceil(dates.length*request.validationPercent/100))):0;
  return {request,configs,trainingDates:dates.slice(0,dates.length-validationCount),validationDates:validationCount?dates.slice(-validationCount):[],dates};
}

function emptyMetrics():OptimizationMetrics{return {days:0,daysWithData:0,completedTrades:0,openTrades:0,netPnlPercent:0,averageDailyNetPercent:0,closedNetPnlPercent:0,winRate:0,worstDayPercent:0,worstTradeDrawdownPercent:0,bestTradeMaxGainPercent:0,bestDayPercent:0,wins:0,losses:0,breakEvenTrades:0,daysWithEntry:0};}
function collect(metrics:OptimizationMetrics,day:BacktestDay,hasData:boolean,cost:number,wins:{count:number}){
  metrics.days++;if(hasData)metrics.daysWithData++;
  if(day.trades.length)metrics.daysWithEntry!++;
  let pnl=0;
  for(const trade of day.trades){
    // Open positions include a hypothetical exit cost at their final mark.
    const net=((1+trade.pnlPercent/100)*(1-cost/100)/(1+cost/100)-1)*100;
    pnl+=net;
    metrics.bestTradeMaxGainPercent=Math.max(metrics.bestTradeMaxGainPercent!,trade.maxGainPercent);
    metrics.bestTradeNetPercent=metrics.bestTradeNetPercent===undefined?net:Math.max(metrics.bestTradeNetPercent,net);
    metrics.worstTradeNetPercent=metrics.worstTradeNetPercent===undefined?net:Math.min(metrics.worstTradeNetPercent,net);
    metrics.worstTradeDrawdownPercent=Math.min(metrics.worstTradeDrawdownPercent,trade.maxDrawdownPercent);
    if(trade.status==='completed'){metrics.completedTrades++;metrics.closedNetPnlPercent+=net;if(net>0){wins.count++;metrics.wins!++;}else if(net<0)metrics.losses!++;else metrics.breakEvenTrades!++;}
    else metrics.openTrades++;
  }
  metrics.netPnlPercent+=pnl;metrics.worstDayPercent=Math.min(metrics.worstDayPercent,pnl);
  // First day initializes extrema; profitable-only periods must not report a fictitious zero loss day.
  metrics.bestDayPercent=metrics.days===1?pnl:Math.max(metrics.bestDayPercent!,pnl);
  metrics.worstDayPercent=metrics.days===1?pnl:metrics.worstDayPercent;
  metrics.averageDailyNetPercent=metrics.netPnlPercent/metrics.days;
  metrics.winRate=metrics.completedTrades?wins.count/metrics.completedTrades*100:0;
}
export function rankOptimizationCandidates(candidates:OptimizationCandidate[],criterion:OptimizationRequest['criterion']){
  return [...candidates].sort((a,b)=>{
    const primary=criterion==='drawdown'?b.training.worstTradeDrawdownPercent-a.training.worstTradeDrawdownPercent:criterion==='win-rate'?b.training.winRate-a.training.winRate:b.training.averageDailyNetPercent-a.training.averageDailyNetPercent;
    return primary||b.training.averageDailyNetPercent-a.training.averageDailyNetPercent||b.training.completedTrades-a.training.completedTrades||a.id-b.id;
  });
}

export async function runOptimization(plan:ReturnType<typeof optimizationPlan>,signal:AbortSignal,onProgress:(completed:number,total:number,day:string)=>void,requestHistory:typeof fetch=fetch,historyCache:BacktestHistoryCache=historyCacheFor(requestHistory),waitForBackground:(signal?:AbortSignal)=>Promise<void>=async()=>{}):Promise<OptimizationResult>{
  const {request,configs,dates}=plan;
  const trainingDates:string[]=[],validationDates:string[]=[];let trainingEndIndex:number|undefined;
  const candidates:OptimizationCandidate[]=configs.map((config,index)=>({id:index+1,config,training:emptyMetrics(),validation:undefined,eligible:false}));
  const counts=configs.map(()=>({training:{count:0},validation:{count:0}})),missingDates:string[]=[];
  const total=dates.length*configs.length;let completed=0;
  const history=await historyCache.session(request.startTime,request.endTime);
  const marketDays:NonNullable<OptimizationResult['marketDays']>=[];
  // Blocks preserve a single global split and accumulators. Only one day's candles
  // and one candidate's simulation are held at a time, even for file-only jobs.
  for(let blockStart=0;blockStart<dates.length;blockStart+=10){
  for(let dayIndex=blockStart;dayIndex<Math.min(blockStart+10,dates.length);dayIndex++){
    signal.throwIfAborted();await waitForBackground(signal);const day=dates[dayIndex];onProgress(completed,total,day);
    const start=Date.parse(chileToUtc(`${day}T${request.startTime}`)),end=Date.parse(chileToUtc(`${day}T${request.endTime}`));
    const rows=await fetchCandles(request.config.symbol,'1s',start,end,requestHistory,signal,history,waitForBackground);
    const lowConfigs=configs.filter(c=>c.loop&&c.nearLow&&c.nearLow.mode!=='manual'),widest=lowConfigs.sort((a,b)=>nearLowStart(a.nearLow!,start)-nearLowStart(b.nearLow!,start))[0];
    const warmup=widest?await fetchLowWarmup(widest,start,requestHistory,signal,history,waitForBackground):[];
    // Skip unavailable/incomplete days entirely: never count them as zero-return days.
    const complete=(!widest||completeLowWarmup(warmup,nearLowStart(widest.nearLow!,start),start))&&completeHistory({symbol:request.config.symbol,interval:'1s',start,end},rows);
    if(!complete){
      missingDates.push(day);completed+=configs.length;onProgress(completed,total,day);await yieldTurn();continue;
    }
    if(trainingEndIndex===undefined){
      const remaining=dates.length-dayIndex;
      const validationCount=request.validationPercent&&remaining>1?Math.min(remaining-1,Math.max(1,Math.ceil(remaining*request.validationPercent/100))):0;
      trainingEndIndex=dates.length-validationCount;
    }
    const training=dayIndex<trainingEndIndex;
    (training?trainingDates:validationDates).push(day);
    {
      const openPrice=rows[0].open,lastPrice=rows.at(-1)!.close;
      let highPrice=openPrice,lowPrice=openPrice;
      for(const row of rows){highPrice=Math.max(highPrice,row.high);lowPrice=Math.min(lowPrice,row.low);}
      const change=(price:number)=>(price/openPrice-1)*100;
      marketDays.push({date:day,openPrice,lastPrice,highPrice,lowPrice,changePercent:change(lastPrice),maxRiseFromOpenPercent:change(highPrice),maxFallFromOpenPercent:change(lowPrice)});
    }
    for(let index=0;index<candidates.length;index++){
      signal.throwIfAborted();
      await waitForBackground(signal);
      const candidate=candidates[index];if(!training)candidate.validation??=emptyMetrics();
      const result=simulateBacktestDay(candidate.config,rows,day,start,end,candidate.config.nearLow?warmup.filter(row=>row.time>=nearLowStart(candidate.config.nearLow!,start)):[],request.costPerSidePercent,signal);
      collect(training?candidate.training:candidate.validation!,result,complete,request.costPerSidePercent,training?counts[index].training:counts[index].validation);
      completed++;onProgress(completed,total,day);
      // Let order monitoring, HTTP requests and cancellation run between simulations.
      await yieldTurn();
    }
  }
  await yieldTurn();signal.throwIfAborted();
  }
  for(const candidate of candidates)candidate.eligible=candidate.training.completedTrades>=request.minCompletedTrades&&candidate.training.daysWithData===candidate.training.days;
  if(!marketDays.length)throw new Error(`No se encontró ningún día con historial completo de 1 segundo para ${request.config.symbol} entre ${request.dateFrom} y ${request.dateTo}. Se revisaron ${dates.length} días; no se generaron archivos para esta moneda.`);
  const reported=request.positiveOnly?candidates.filter(candidate=>optimizationPeriodTotal(candidate)>0):candidates;
  return {request,candidates:rankOptimizationCandidates(reported,request.criterion),combinations:configs.length,eligible:reported.filter(candidate=>candidate.eligible).length,trainingDates,validationDates,missingDates,costPerSidePercent:request.costPerSidePercent,criterion:request.criterion,historySource:history.description(),analysisVersion:2,marketDays,effectiveDateFrom:marketDays[0].date,effectiveDateTo:marketDays.at(-1)!.date};
}

export class OptimizationNotFoundError extends Error {
  readonly code='OPTIMIZATION_NOT_FOUND';
  constructor(){
    super('Búsqueda no encontrada. El servicio pudo reiniciarse o la búsqueda ya fue retirada. Los precios guardados se conservan por separado. Puedes iniciar una nueva búsqueda.');
  }
}

export interface OptimizationResultSummary {
  combinations:number;eligible:number;candidateCount:number;
  trainingDates:string[];validationDates:string[];missingDates:string[];
  costPerSidePercent:number;criterion:OptimizationRequest['criterion'];
  historySource?:string;analysisVersion?:number;marketDays?:number;
  effectiveDateFrom?:string;effectiveDateTo?:string;
}

// Light polling view: same progress/export metadata as OptimizationJob but
// never the candidate list, expanded configs or the result request. Fetch the
// full result once with get() after the job reaches a terminal state.
export interface OptimizationProgress extends Omit<OptimizationJob,'result'> {
  hasResult:boolean;
  resultSummary?:OptimizationResultSummary;
}

export interface OptimizationMemorySnapshot {
  retainedJobs:number;activeJobs:number;terminalJobs:number;
  planBytes:number;activePlanBytes:number;terminalPlanBytes:number;
  resultBytes:number;manifestBytes:number;estimatedRetainedBytes:number;
  pinnedDownloads:number;pendingCleanups:{cleanupId:string;attempts:number}[];
}

type OptimizationPlan=ReturnType<typeof optimizationPlan>;
// Active entries own the expanded plan and controller. Terminal entries keep
// only the public job (result/manifest) so downloads keep working after the
// plan and controller are released.
interface OptimizationJobEntry {
  job:OptimizationJob;
  defaultSymbol:string;
  plan?:OptimizationPlan;
  controller?:AbortController;
  files:Map<string,OptimizationFiles>;
  terminal:boolean;
}
interface PendingCleanup {files:OptimizationFiles;attempts:number;inFlight?:Promise<void>;}

export const MAX_RETAINED_OPTIMIZATION_JOBS=10;
export const MAX_ACTIVE_OPTIMIZATION_JOBS=3;
const MAX_CLEANUP_ATTEMPTS=3;

function jsonBytes(value:unknown){try{return Buffer.byteLength(JSON.stringify(value)??'');}catch{return 0;}}

export class OptimizationJobs {
  private jobs=new Map<string,OptimizationJobEntry>();
  private pendingCleanups=new Map<string,PendingCleanup>();
  private running=false;
  private processing?:Promise<void>;
  private stopped=false;
  constructor(private requestHistory:typeof fetch=fetch,private historyCache:BacktestHistoryCache=historyCacheFor(requestHistory),private waitForBackground:(signal?:AbortSignal)=>Promise<void>=async()=>{},private filesDirectory?:string,private sharedQueue?:BacktestWorkQueue){}
  create(input:unknown):OptimizationJob{
    if(this.stopped)throw new Error('El servicio está cerrando; inicia la búsqueda cuando vuelva a estar disponible.');
    void this.retryPendingCleanups();
    const plan=optimizationPlan(input);
    if([...this.jobs.values()].filter(({job})=>job.status==='queued'||job.status==='running').length>=MAX_ACTIVE_OPTIMIZATION_JOBS)throw new Error('Ya hay tres búsquedas pendientes; espera o cancela alguna');
    while(this.jobs.size>=MAX_RETAINED_OPTIMIZATION_JOBS&&this.evictOldestTerminal()){}
    const job:OptimizationJob={id:randomUUID(),status:'queued',completedUnits:0,totalUnits:plan.dates.length*plan.configs.length,combinations:plan.configs.length,createdAt:new Date().toISOString(),exportOnly:plan.request.exportOnly,blockDays:10,totalBlocks:Math.ceil(plan.dates.length/10),currentBlock:0};
    if(plan.request.symbols){job.coins=plan.request.symbols.map(symbol=>({symbol,status:'queued',completedUnits:0,totalUnits:job.totalUnits}));job.totalUnits*=job.coins.length;}
    this.jobs.set(job.id,{job,defaultSymbol:plan.request.config.symbol,plan,controller:new AbortController(),files:new Map(),terminal:false});
    if(!this.processing)this.processing=this.process().finally(()=>{this.processing=undefined;});
    return structuredClone(job);
  }
  // Full view, including results. Intended once at completion; polling should
  // use progress(), which never clones candidates/configs.
  get(id:string):OptimizationJob{const entry=this.jobs.get(id);if(!entry)throw new OptimizationNotFoundError();return structuredClone(entry.job);}
  progress(id:string):OptimizationProgress{
    const entry=this.jobs.get(id);if(!entry)throw new OptimizationNotFoundError();
    const {result,...rest}=entry.job;
    return {...structuredClone(rest),hasResult:!!result,...(result?{resultSummary:{
      combinations:result.combinations,eligible:result.eligible,candidateCount:result.candidates.length,
      trainingDates:[...result.trainingDates],validationDates:[...result.validationDates],missingDates:[...result.missingDates],
      costPerSidePercent:result.costPerSidePercent,criterion:result.criterion,historySource:result.historySource,
      analysisVersion:result.analysisVersion,marketDays:result.marketDays?.length,
      effectiveDateFrom:result.effectiveDateFrom,effectiveDateTo:result.effectiveDateTo,
    }}:{})};
  }
  getProgress(id:string):OptimizationProgress{return this.progress(id);}
  // Diagnostic estimate (JSON serialized bytes, not exact heap). It serializes
  // plans/results, so it is for maintenance/tests, never for request polling.
  memorySnapshot():OptimizationMemorySnapshot{
    let activeJobs=0,terminalJobs=0,planBytes=0,activePlanBytes=0,resultBytes=0,manifestBytes=0,pinnedDownloads=0;
    for(const entry of this.jobs.values()){
      if(entry.terminal)terminalJobs++;else activeJobs++;
      if(entry.plan){const bytes=jsonBytes(entry.plan.request)+jsonBytes(entry.plan.configs)+jsonBytes(entry.plan.dates)+jsonBytes(entry.plan.trainingDates)+jsonBytes(entry.plan.validationDates);planBytes+=bytes;if(!entry.terminal)activePlanBytes+=bytes;}
      if(entry.job.result)resultBytes+=jsonBytes(entry.job.result);
      for(const files of entry.files.values()){manifestBytes+=jsonBytes(files.manifest);pinnedDownloads+=files.pinnedDownloads;}
    }
    return {retainedJobs:this.jobs.size,activeJobs,terminalJobs,planBytes,activePlanBytes,terminalPlanBytes:planBytes-activePlanBytes,resultBytes,manifestBytes,estimatedRetainedBytes:planBytes+resultBytes+manifestBytes,pinnedDownloads,pendingCleanups:[...this.pendingCleanups.values()].map(record=>({cleanupId:record.files.cleanupId,attempts:record.attempts}))};
  }
  private evictOldestTerminal(){
    const oldest=[...this.jobs.entries()].find(([,entry])=>entry.terminal);
    if(!oldest)return false;
    this.jobs.delete(oldest[0]);
    for(const files of oldest[1].files.values())void this.scheduleCleanup(files);
    return true;
  }
  private evictOverflow(){while(this.jobs.size>MAX_RETAINED_OPTIMIZATION_JOBS&&this.evictOldestTerminal()){}}
  private releaseActive(entry:OptimizationJobEntry){
    if(entry.terminal)return;
    entry.terminal=true;entry.plan=undefined;entry.controller=undefined;
    this.evictOverflow();
  }
  private scheduleCleanup(files:OptimizationFiles){
    const existing=this.pendingCleanups.get(files.cleanupId);
    if(existing)return existing.inFlight??Promise.resolve();
    const record:PendingCleanup={files,attempts:0};
    this.pendingCleanups.set(files.cleanupId,record);
    return this.attemptCleanup(record);
  }
  private attemptCleanup(record:PendingCleanup){
    if(record.inFlight)return record.inFlight;
    record.inFlight=(async()=>{
      record.attempts++;
      try{await record.files.remove();this.pendingCleanups.delete(record.files.cleanupId);}
      catch(error){
        diagnostics.log('warn','OPTIMIZATION_CLEANUP_FAILED',{cleanupId:sanitizedCleanupId(record.files.cleanupId),attempts:record.attempts},error);
        if(record.attempts>=MAX_CLEANUP_ATTEMPTS)this.pendingCleanups.delete(record.files.cleanupId);
      }
    })().finally(()=>{record.inFlight=undefined;});
    return record.inFlight;
  }
  // Bounded maintenance cycle: retry each failed removal, at most
  // MAX_CLEANUP_ATTEMPTS times in total. Pinned downloads defer the retry
  // without consuming an attempt. Nothing is persisted to disk.
  async retryPendingCleanups(){
    for(const record of [...this.pendingCleanups.values()]){
      if(record.files.pinnedDownloads>0)continue;
      if(record.inFlight)await record.inFlight;
      if(this.pendingCleanups.has(record.files.cleanupId)&&record.attempts<MAX_CLEANUP_ATTEMPTS&&record.files.pinnedDownloads===0)await this.attemptCleanup(record);
    }
  }
  async maintain(){this.evictOverflow();await this.retryPendingCleanups();}
  private entryForFile(id:string,kind:'results'|'market'|'guide',symbol?:string){
    const entry=this.jobs.get(id);
    const selected=symbol??(entry?.job.coins?.length?entry.job.coins.length===1?entry.job.coins[0].symbol:undefined:entry?.defaultSymbol);
    const files=selected?entry?.files.get(selected):undefined;
    if(!files)throw new Error('Los archivos no están disponibles; espera a que termine esa moneda o genera otra búsqueda.');
    return files;
  }
  file(id:string,kind:'results'|'market'|'guide',symbol?:string){return this.entryForFile(id,kind,symbol).file(kind);}
  acquireFile(id:string,kind:'results'|'market'|'guide',symbol?:string):PinnedOptimizationFile{return this.entryForFile(id,kind,symbol).acquire(kind);}
  cancel(id:string){
    const entry=this.jobs.get(id);if(!entry)throw new OptimizationNotFoundError();
    if(['queued','running'].includes(entry.job.status)){
      const wasQueued=entry.job.status==='queued';
      entry.controller?.abort();entry.job.status='cancelled';entry.job.finishedAt=new Date().toISOString();
      for(const coin of entry.job.coins??[])if(['queued','running'].includes(coin.status)){coin.status='cancelled';coin.finishedAt=entry.job.finishedAt;}
      // A never-started job uses no promise, so release it now. A running job
      // is released by process() once its promise has unwound.
      if(wasQueued){const cancelled=structuredClone(entry.job);this.releaseActive(entry);return cancelled;}
    }
    return this.get(id);
  }
  async stop(){
    this.stopped=true;
    for(const id of [...this.jobs.keys()])this.cancel(id);
    await this.processing;
    const removals=[...this.jobs.values()].flatMap(entry=>[...entry.files.values()].map(files=>files.remove()));
    const pending=[...this.pendingCleanups.values()].map(record=>record.inFlight).filter((value):value is Promise<void>=>!!value);
    await Promise.allSettled([...removals,...pending]);
  }
  private async process(){
    if(this.running)return;this.running=true;
    try{for(;;){
      const entry=[...this.jobs.values()].find(({job})=>job.status==='queued');if(!entry)break;
      const {job,plan,controller}=entry;
      if(!plan||!controller){this.releaseActive(entry);continue;}
      let release:(()=>void)|undefined;
      const dayBlocks=new Map(plan.dates.map((date,index)=>[date,Math.floor(index/10)+1]));
      let offset=0;
      try{
        if(this.sharedQueue)release=await this.sharedQueue.acquire(controller.signal);
        controller.signal.throwIfAborted();
        job.status='running';
        const symbols=plan.request.symbols??[plan.request.config.symbol];
        for(const symbol of symbols){
          controller.signal.throwIfAborted();
          const coin=job.coins?.find(item=>item.symbol===symbol);
          if(coin)coin.status='running';job.currentSymbol=symbol;job.currentDay=undefined;job.currentBlock=0;
          let prepared:OptimizationFiles|undefined;
          try{
            const currentPlan={...plan,request:{...plan.request,symbols:undefined,config:{...plan.request.config,symbol}},configs:plan.configs.map(config=>({...config,symbol}))};
            const result=await runOptimization(currentPlan,controller.signal,(completed,_total,day)=>{
              job.completedUnits=offset+completed;job.currentDay=day;job.currentBlock=dayBlocks.get(day);
              if(coin){coin.completedUnits=completed;coin.currentDay=day;coin.currentBlock=job.currentBlock;}
            },this.requestHistory,this.historyCache,this.waitForBackground);
            controller.signal.throwIfAborted();
            if(plan.request.exportOnly){
              prepared=await OptimizationFiles.create(result,{...job,finishedAt:new Date().toISOString()},controller.signal,this.filesDirectory,this.waitForBackground);
              controller.signal.throwIfAborted();
              const r=currentPlan.request;
              const summary={symbol:r.config.symbol,dateFrom:result.effectiveDateFrom??r.dateFrom,dateTo:result.effectiveDateTo??r.dateTo,startTime:r.startTime,endTime:r.endTime,days:result.trainingDates.length+result.validationDates.length,requestedDateFrom:r.dateFrom,requestedDateTo:r.dateTo,missingDates:result.missingDates,combinations:plan.configs.length,exportedCombinations:result.candidates.length,positiveOnly:!!r.positiveOnly};
              entry.files.set(symbol,prepared);
              if(coin){coin.exportFiles=prepared.manifest;coin.exportSummary=summary;}
              else{job.exportFiles=prepared.manifest;job.exportSummary=summary;}
              prepared=undefined;
            }else job.result=result;
            if(coin)coin.status='completed';
          }catch(error){
            if(prepared)await this.scheduleCleanup(prepared);
            if(controller.signal.aborted)throw error;
            if(!coin)throw error;
            coin.status='failed';coin.error=error instanceof Error?error.message:'No se pudo completar esta moneda';
          }
          if(coin)coin.finishedAt=new Date().toISOString();
          offset=job.completedUnits;
          // Completed files are published before starting the next symbol.
          await yieldTurn();
        }
        controller.signal.throwIfAborted();
        if(job.coins?.every(coin=>coin.status==='failed')){job.status='failed';job.error='Ninguna moneda pudo completar el reporte. Revisa los errores por moneda.';}
        else job.status='completed';
      }catch(error){
        if(controller.signal.aborted)job.status='cancelled';
        else{job.status='failed';job.error=error instanceof Error?error.message:'No se pudo completar la búsqueda';}
      }
      finally{release?.();}
      job.finishedAt=new Date().toISOString();
      // Terminal: release plan/controller now that no promise uses them.
      // job.result and entry.files stay for the download contract.
      this.releaseActive(entry);
    }}finally{this.running=false;}
  }
}
