import { publicIpReader } from './public-ip';
import type { BStocksReader } from './bstocks';
import type { UnprotectedSpotReader } from './unprotected-spot';
import { AfterSaleStarts } from './after-sale';
import { diagnosticContext, diagnosticFields, diagnostics, wasDiagnosticErrorLogged, withDiagnosticContext } from './diagnostics';
import { prepareImmediateRetry } from './immediate-retry';
import { retryDeadline } from './activation-deadline';
import { isActiveRun } from '../shared/execution-state';
import { presetMarketVersion, presetStateViews, protectedPositions, protectionPositionsVersion, stopProtectionPositionView, type PresetMarketIdentitySource, type PresetMarketRow } from './preset-state';
import { ActivationQueue } from './activation-queue';
import { ActivationOperationConflict, ActivationOperations } from './activation-operations';
import { ActivationProposals, ExecutionConfirmationError, requirePresetConfirmation } from './activation-service';
import { activationPending, type ActivationProposal, type ActivationReceipt } from '../shared/activations';
import { createHistoryReader, deleteCancelledHistory, deleteFinishedHistory, removeStoppedTracking } from './history';
import { registerHistoryRoutes } from './routes/history';
import { registerMarketReports } from './routes/market-reports';
import { registerMarketSnapshotRoutes } from './routes/market-snapshots';
import { registerMarketCaseRoutes } from './routes/market-cases';
import { registerOpportunityRoutes } from './routes/opportunities';
import type { OpportunityJobs } from './opportunity-jobs';
import { MarketCases } from './market-cases';
import { registerDiagnosticsRoutes, registerSystemRoutes } from './routes/system';
import { registerBacktestRoutes } from './routes/backtest';
import { strategyOriginSchema } from './backtest-validation';
import { StrategyAdmission, assertStrategyAuthorization, assertStrategyEnabled } from './strategy-admission';
import { researchSignature } from './strategy-evidence';
import { STRATEGY_IDS } from '../shared/strategies/research-plan';
import { strategyFromProposal, marketStrategySchema, strategyRequest, strategyRule } from '../shared/strategies/config';
import { strategyRequestSchema } from '../shared/strategies/parameters';
import { STRATEGY_DISABLED, type StrategyAuthorization, type StrategyCapabilities } from '../shared/strategies/transition';
import { registerPresetRoutes } from './routes/presets';
import express from 'express';
import helmet from 'helmet';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { z } from 'zod';
import { PresetConflictError, type Store } from './store';
import type { Credentials } from './security';
import { sessionWindow, type Gateway } from './binance';
import { Demo } from './demo';
import type { Runtime } from './runtime';
import { checkSpotAccess } from './spot-access';
import { vpsInfo } from './vps';
import { withoutInactiveRise } from '../shared/config-dependencies';
import { configSchema, D } from './rules';
import { chileStartTime, chileToUtc, todayChileSchedule } from '../shared/schedule';
import { applyFixedCapital, presetsInGroup } from '../shared/presets';
import type { Bot, BotConfig, Environment, RobotPreset, RobotPresetView } from '../shared/types';
import { BacktestQueueFullError, type BacktestWorkQueue } from './backtest-work';
import { BacktestBudgetError } from '../shared/backtest-work';
import { OptimizationNotFoundError, type OptimizationJobs } from './backtest-optimization';
import type { BacktestHistoryCache } from './backtest-history-cache';
import { probabilitySession, type ProbabilityReader } from './probability';
import { BackgroundRead } from './background-read';
import { requestErrorMessage } from '../shared/request-errors';
import { validatePresetMarkets } from './preset-validation';
import { SymbolReader, marketErrorStatus, type SymbolSnapshot } from './symbol-reader';
import { BackgroundPausedError, maintenanceSafety, type BackgroundGate } from './trading-priority';
import { ServiceDrainingError, type ServiceLifecycle } from './service-drain';
import type { Backups } from './backups';
import type { RuntimeHealth } from './runtime-health';
import { coinProtectionKey, expandProtectionTiers, manualStopChangeSchema, positionProfileSelectionSchema, STOP_PROFILES_KEY, stopProtectionProfileSchema, type StopProtectionProfile } from '../shared/stop-protection';
import { MIN_PROTECTION_ALERT_PERCENT, MAX_PROTECTION_ALERT_PERCENT } from '../shared/protection-activity';
import { normalizeSymbol } from '../shared/symbol';
import { ReadBudgetError, withReadBudget } from './read-budget';
import { MAX_NEAR_LOW_HISTORY_DAYS } from '../shared/near-low';
import { DEFAULT_MARKET_OPENING_TIME, isMarketOpeningTime } from '../shared/market-session';
import { telegramSettingsSchema, telegramTestSchema, type TelegramAlerts } from './telegram-alerts';
import { MAX_TELEGRAM_STEP, MIN_TELEGRAM_STEP } from '../shared/telegram-alerts';
import type { CredentialRotation } from './credential-rotation';
import { CredentialRotationError, canonicalUid, maskedAccountLabel, personalAccountFor, personalProfileRecord } from './profile-identity';
import { AuthError, AUTH_MAX_AGE_MS, DEVICE_COOKIE_NAME, DEVICE_MAX_AGE_MS, type AuthService, type AuthSession } from './auth';
import type { AccessMode } from './access-mode';
import { ActionApproval, ActionApprovalError, approvalRequestDigest } from './action-approval';
import { MAX_POLICY_USDT, TradingPolicyError, defaultTradingPolicy, readTradingPolicy, updateTradingPolicy } from './trading-policy';
import { routePolicy } from './route-policy';
import { isAdmissionBlockedError, isEntryPauseError, publicAdmissionState, resumeEntries, setEntryPause } from './entry-pause';
import { registerEarlySeparatedRoutes, registerLateSeparatedRoutes, separatedModeGuard } from './separated-routes';
import type { EngineSendClient } from './engine-read';
import type { EngineScope } from './worker-access';
import type { SnapshotJobs } from './snapshot-jobs';


export interface AppDependencies {
  store: Store;
  runtime: Runtime;
  health: RuntimeHealth;
  backups: Backups;
  backgroundGate: BackgroundGate;
  bstocksReader: BStocksReader;
  probabilityReader: ProbabilityReader;
  historyCache: BacktestHistoryCache;
  reportDirectory: string;
  snapshotJobs: SnapshotJobs;
  opportunityJobs: OpportunityJobs;
  optimizationJobs: OptimizationJobs;
  backtestQueue: BacktestWorkQueue;
  request: typeof fetch;
  credentialGateway: (credentials: Credentials) => Gateway;
  allowedOrigins: readonly string[];
  staticDirectory?: string;
  lifecycle?: ServiceLifecycle;
  telegram?: TelegramAlerts;
  unprotectedSpot: UnprotectedSpotReader;
  credentialRotation: CredentialRotation;
  accessMode?: AccessMode;
  auth?: AuthService;
  registryProfileId?: string;
  actionApproval: ActionApproval;
  onShutdown?: () => Promise<void>;
  /**
   * Modo web separado (M44/M45/M46): si es true (o SPOT_SEPARATED_WEB=1/true
   * cuando no se pasa la opción), las rutas migradas del catálogo se sirven
   * solo por `privateEngineClient` y las no migradas se bloquean fail-closed.
   * Sin esta opción el modo local conserva el motor incrustado intacto.
   */
  separatedMode?: boolean;
  privateEngineClient?: EngineSendClient;
  /** Scope perfil/entorno/cuenta/versión resuelto en servidor; nunca desde la página. */
  resolveEngineScope?: (environment: Environment) => EngineScope;
}

export function createApp({
  store, runtime, health, backups, backgroundGate, bstocksReader, probabilityReader,
  historyCache, reportDirectory, snapshotJobs, opportunityJobs, optimizationJobs, backtestQueue, request, credentialGateway, allowedOrigins, staticDirectory,
  lifecycle, onShutdown, telegram, unprotectedSpot, credentialRotation, accessMode='local', auth, registryProfileId='personal', actionApproval,
  separatedMode: separatedModeOption, privateEngineClient, resolveEngineScope: resolveEngineScopeOption,
}: AppDependencies) {
  const remoteAccess=accessMode!=='local';
  if(remoteAccess&&!auth)throw new Error('El modo de acceso remoto requiere el servicio de autenticación');
  const validatePresets=(rows:{environment:Environment;config:BotConfig;afterSalePositionId?:string|null;afterSaleExternal?:unknown;manualSaleDraft?:boolean}[])=>{
    // Saving performs best-effort market checks within one short budget.
    // The execution path independently validates the live market before a BUY.
    const deadline=performance.now()+4000;
    const read=<T>(work:()=>Promise<T>)=>{
      if(!backgroundGate.allowed())throw new BackgroundPausedError();
      const remaining=deadline-performance.now();
      if(remaining<=0)throw new ReadBudgetError();
      return withReadBudget(remaining,work);
    };
    return validatePresetMarkets(rows,environment=>{
      const gateway=runtime.get(environment).gateway;
      const cached=store.get<SymbolSnapshot>('public-symbols-'+environment);
      if(cached&&Date.now()-cached.at<60_000)return Promise.resolve(cached.symbols);
      return read(()=>gateway.symbols());
    },{
      ticker:(environment,symbol)=>read(()=>runtime.get(environment).gateway.ticker(symbol)),
      usdtTotal:environment=>read(async()=>{const account=await runtime.get(environment).gateway.account();const usdt=account.balances.find(balance=>balance.asset==='USDT');return D(usdt?.free??0).add(usdt?.locked??0).toFixed();}),
    },true);
  };
  const environmentSchema=z.enum(['demo','testnet','real']);
  const externalEnvironmentSchema=z.enum(['testnet','real']);
  const configuredStart=(value?:string)=>value?chileStartTime(value):undefined;

  const storedConfig=(config:BotConfig):BotConfig=>({...withoutInactiveRise(config),reservePercent:0,cancelDropPercent:config.loop?undefined:config.cancelDropPercent,scheduledLocal:configuredStart(config.scheduledLocal)});
  const executionConfig=(config:BotConfig):BotConfig=>({...storedConfig(config),scheduledLocal:config.scheduledLocal?todayChileSchedule(config.scheduledLocal):undefined});
  const finalStatus=new Set(['COMPLETED','CANCELLED','SCHEDULE_MISSED','ATTEMPT_RESTARTED']);
  const probabilitySnapshots=new BackgroundRead<NonNullable<RobotPresetView['probability']>>(Date.now,1,backgroundGate.allowed);
  const sessionSnapshots=new BackgroundRead<{change?:string;distanceToLow?:string}>(Date.now,2,backgroundGate.allowed);
  function selected(value:unknown){return value===undefined?runtime.environment:environmentSchema.parse(value);}
  const marketOpeningKey='market-opening-time';
  function marketOpeningTime(){
    const value=store.get<unknown>(marketOpeningKey);
    return isMarketOpeningTime(value)?value:DEFAULT_MARKET_OPENING_TIME;
  }
  // M35: M04 market complement built only from the preset rows plus the shared
  // market snapshots (same cadence as before). It never computes run history,
  // so ?view=market does not repeat the summaries already fetched from
  // /presets/state. The legacy /presets response overlays these rows on the
  // operational views exactly as before.
  function presetMarketRows(presets:readonly PresetMarketIdentitySource[]):PresetMarketRow[] {
    const now=new Date(),day=probabilitySession(now),openingTime=marketOpeningTime(),window=sessionWindow(now,openingTime);
    const probabilities=new Set<string>(),sessions=new Set<string>();
    const rows=presets.map(preset=>{
      const {environment,config}=preset,symbol=config.symbol;
      const identity={id:preset.id,environment,revision:preset.revision,updatedAt:preset.updatedAt,config:{symbol,...(config.loop?{loop:true as const}:{})}};
      if(config.loop)return {...identity,changes:{}};
      const probabilityKey=`${symbol}:${day}`,sessionKey=`${environment}:${symbol}:${window.day}:${openingTime}`;
      probabilities.add(probabilityKey);
      sessions.add(sessionKey);
      const probability=probabilitySnapshots.read(probabilityKey,()=>probabilityReader.get(symbol),15_000,store.probability(symbol,day));
      const session=sessionSnapshots.read(sessionKey,()=>{
        if(marketOpeningTime()!==openingTime)throw new BackgroundPausedError();
        const gateway=runtime.get(environment).gateway;
        return gateway.sessionStats?.(symbol,window)??gateway.sessionChange?.(symbol,window).then(change=>({change}))??Promise.resolve({});
      },window.live?60_000:5*60_000);
      return {...identity,changes:{session:session.value?.change,sessionLowDistance:session.value?.distanceToLow},
        marketOpeningTime:openingTime,probability:probability.value,probabilityError:probability.error?requestErrorMessage(new Error(probability.error)):probability.pending&&!probability.value?'Consultando historial de Binance':undefined,
        marketError:session.error?requestErrorMessage(new Error(session.error)):session.pending&&!session.value?'Actualizando datos de mercado':undefined};
    });
    probabilitySnapshots.retain(probabilities);
    sessionSnapshots.retain(sessions);
    return rows;
  }
  async function presetViews():Promise<RobotPresetView[]> {
    const views=presetStateViews(store,activationQueue.list(),undefined,environment=>runtime.profileFor(environment));
    const market=new Map(presetMarketRows(views).map(row=>[row.id,row]));
    return views.map(fresh=>{
      if(fresh.config.loop)return {...fresh,config:storedConfig(fresh.config)};
      const row=market.get(fresh.id)!;
      return {...fresh,config:storedConfig(fresh.config),changes:row.changes,marketOpeningTime:row.marketOpeningTime,probability:row.probability,probabilityError:row.probabilityError,marketError:row.marketError};
    });
  }
  async function playPreset(preset:RobotPreset,requestId:string=randomUUID(),prepared=false,startDeadlineAt?:string){
    if(preset.config.marketStrategy){
      const engine=runtime.get(preset.environment), current=store.preset(preset.id);
      assertStrategyEnabled(!separatedMode&&engine.strategyMonitor.canActivate(preset.environment,preset.config.marketStrategy.kind));
      assertStrategyAuthorization(preset.strategyAuthorization,current,engine.effectiveStrategyConfig(current.config),engine.profileKey(),Date.now());
    }
    if(preset.afterSalePositionId||preset.afterSaleExternal)throw new Error('Este robot está configurado para esperar una venta. Inícialo mediante su opción de espera');
    const activate=async()=>{
      const waiting=store.preset(preset.id).afterSale;
      if(waiting&&waiting.activationId!==requestId)throw new Error('Este robot espera la venta de una compra manual. Cancela la espera antes de otro Play');
      const pending=activationQueue.pending(preset.id);
      if(pending&&pending.id!==requestId)throw new Error('Este robot ya tiene una activación en cola');
      if(store.preset(preset.id).loopEnabled||store.liveBots().some(b=>b.presetId===preset.id&&isActiveRun(b)))throw new Error('Este robot ya tiene una ejecución o repetición activa; detén el robot antes de otro Play');
      store.event(preset.id,'PRESET_PLAY_REQUESTED');
      if(preset.config.loop)store.updatePresetState(preset.id,current=>({...current,loopEnabled:true,loopStartingActivationId:requestId,loopRetryAt:undefined,loopRetryCount:undefined,loopError:undefined}),'ROBOT_LOOP_ENABLED');
      try{
        const created=await runtime.get(preset.environment).create(configSchema.parse(prepared?withoutInactiveRise(preset.config):executionConfig(preset.config)),requestId,preset.id,undefined,undefined,startDeadlineAt,undefined,preset.strategyAuthorization);
        if(preset.config.loop&&store.findBot(requestId))store.updatePresetState(preset.id,current=>current.loopStartingActivationId===requestId?{...current,loopStartingActivationId:undefined}:current);
        return created;
      }catch(e){
        if(preset.config.loop&&!store.findBot(requestId)){
          try{store.updatePresetState(preset.id,current=>current.loopStartingActivationId===requestId?{...current,loopEnabled:false,loopStartingActivationId:undefined}:current,'ROBOT_LOOP_START_FAILED');}catch{}
        }
        store.event(preset.id,'PRESET_PLAY_FAILED');throw e;
      }
    };
    return withDiagnosticContext({presetId:preset.id,environment:preset.environment,symbol:preset.config.symbol,executionId:requestId,phase:'activation'},()=>
      preset.config.scheduledLocal&&preset.config.capitalMode==='amount'?activate():runtime.exclusive(activate));
  }
  function trackCancel(pending:Promise<Bot>,details:{botId:string;presetId?:string;environment:Environment;symbol:string}){
    void pending.then(updated=>diagnostics.log('info','ROBOT_CANCEL_COMPLETED',{
      ...details,executionId:details.botId,phase:'cancel',status:updated.status,userStopRequested:updated.userStopRequested,
      tradingDisabled:updated.tradingDisabled,nextCheckAt:new Date(Date.now()+15_000).toISOString(),
    })).catch(error=>{
      if(wasDiagnosticErrorLogged(error))return;
      diagnostics.log('warn','ROBOT_CANCEL_FAILED',{...details,executionId:details.botId,phase:'cancel',nextCheckAt:new Date(Date.now()+15_000).toISOString()},error);
    });
  }
  const activationQueue=new ActivationQueue(store,async(preset,requestId,startDeadlineAt)=>{
    const recovered=store.findBot(requestId);if(recovered)return recovered;
    store.preset(preset.id); // A removed configuration cannot create an orphan run.
    return playPreset(preset,requestId,true,startDeadlineAt);
  },lifecycle);
  const afterSaleStarts=new AfterSaleStarts(store,activationQueue,(preset,source)=>runtime.get(preset.environment).watchManualSale({symbol:preset.config.symbol,buyOrderId:source.buyOrderId,existingExitId:source.exitOrderId,acceptExistingQuantity:source.acceptExistingQuantity}),lifecycle,environment=>runtime.profileFor(environment));
  const admissionSubscription=lifecycle?.subscribe(state=>{
    if(state!=='running')return;
    activationQueue.resume();
    afterSaleStarts.tick();
    runtime.resumeAdmissions();
  });
  const waitsForSale=(preset:RobotPreset)=>!!(preset.afterSalePositionId||preset.afterSaleExternal);
  const app=express();app.disable('x-powered-by');
  app.use('/api',(req,res,next)=>{
    const requestId=randomUUID(),started=performance.now();res.setHeader('X-Request-Id',requestId);
    diagnosticContext.run({requestId,source:'server',method:req.method,path:req.path,environment:req.query.environment},()=>{
      res.on('finish',()=>{if(res.statusCode>=400)diagnostics.log('warn','API_HTTP_FAILURE',{requestId,method:req.method,path:req.path,status:res.statusCode,durationMs:Math.round(performance.now()-started)});});
      res.on('close',()=>{if(!res.writableFinished)diagnostics.log('warn','API_CLIENT_DISCONNECTED',{requestId,method:req.method,path:req.path,durationMs:Math.round(performance.now()-started)});});
      next();
    });
  });
  app.use(helmet());app.use(express.json({limit:'512kb'}));
  const localSessions=new Map<string,{csrf:string;screenId:string;expires:number}>();
  const deviceOptions={httpOnly:true,secure:true,sameSite:'strict',path:'/'} as const;
  const setAuthCookies=(res:express.Response,result:{token:string;deviceToken?:string})=>{
    res.cookie(auth!.cookieName,result.token,{httpOnly:true,secure:true,sameSite:'lax',path:'/',maxAge:AUTH_MAX_AGE_MS});
    if(result.deviceToken)res.cookie(DEVICE_COOKIE_NAME,result.deviceToken,{...deviceOptions,maxAge:DEVICE_MAX_AGE_MS});
    else res.clearCookie(DEVICE_COOKIE_NAME,deviceOptions);
  };
  const contextVersionKey='profile_context_version';
  if(!store.get<string>(contextVersionKey))store.set(contextVersionKey,randomUUID());
  const currentProfileId=()=>store.usesProfileIdentity()?personalProfileRecord(store.db)?.profileId??'personal':'personal';
  const currentProfileName=()=>store.usesProfileIdentity()?personalProfileRecord(store.db)?.name??'Personal':'Personal';
  const currentContextVersion=()=>store.get<string>(contextVersionKey)!;
  const separatedMode=separatedModeOption??(process.env.SPOT_SEPARATED_WEB==='1'||process.env.SPOT_SEPARATED_WEB==='true');
  const resolveEngineScope=resolveEngineScopeOption??((environment:Environment):EngineScope=>{
    const account=store.usesProfileIdentity()?personalAccountFor(store.db,environment):undefined;
    return {
      profileId:currentProfileId(),environment,
      accountId:account?.accountId??`account:${environment}`,
      credentialVersion:account?.credentialVersion??0,
    };
  });
  const origins=new Set(allowedOrigins);
  const hosts=new Set(allowedOrigins.map(origin=>new URL(origin).host));
  const cookieValue=(req:express.Request,name:string)=>{
    for(const part of (req.headers.cookie??'').split(';')){
      const separator=part.indexOf('=');
      if(separator<0)continue;
      if(part.slice(0,separator).trim()===name)return part.slice(separator+1).trim();
    }
    return undefined;
  };
  const currentAuthSession=(req:express.Request)=>(req as express.Request&{authSession?:AuthSession}).authSession;
  const contextRejected=(req:express.Request,res:express.Response)=>{
    if(!remoteAccess&&(req.method==='GET'||req.method==='HEAD'))return false;
    const sentContext=req.headers['x-spot-context'];
    if(typeof sentContext==='string'&&sentContext!==currentContextVersion()){
      res.status(409).json({code:'PROFILE_CONTEXT_CHANGED',error:'El contexto del perfil cambió. Recarga los datos antes de repetir la acción.',requestId:res.getHeader('X-Request-Id')});
      return true;
    }
    return false;
  };
  let requests=0,readRequests=0,telemetryRequests=0,stopRequests=0,windowStart=Date.now();
  const profileRateLimit=(req:express.Request,res:express.Response)=>{
    if(Date.now()-windowStart>60_000){requests=0;readRequests=0;telemetryRequests=0;stopRequests=0;windowStart=Date.now();}
    const isTelemetry=req.method==='POST'&&req.path==='/diagnostics/client';
    const isSafety=req.method==='POST'&&(req.path==='/emergency/pause'||/^\/bots\/[^/]+\/cancel$/.test(req.path)||/^\/presets\/[^/]+\/stop$/.test(req.path)||/^\/activations\/[^/]+\/cancel$/.test(req.path));
    if(isTelemetry){if(++telemetryRequests>60)return res.status(429).json({code:'RATE_LIMIT_TELEMETRY',error:'Demasiados eventos de diagnóstico; espera un minuto',requestId:res.getHeader('X-Request-Id')});}
    else if(isSafety){if(++stopRequests>300)return res.status(429).json({code:'RATE_LIMIT_SAFETY',error:'Demasiadas solicitudes de detención; espera unos segundos',requestId:res.getHeader('X-Request-Id')});}
    else if(req.method==='GET'?++readRequests>1200:++requests>180)return res.status(429).json({code:'RATE_LIMIT_EXCEEDED',error:'Demasiadas solicitudes; espera un minuto',requestId:res.getHeader('X-Request-Id')});
  };
  app.use('/api',(req,res,next)=>{
    if(!hosts.has(req.headers.host??''))return res.status(403).json({code:'INVALID_HOST',error:'Host no autorizado',requestId:res.getHeader('X-Request-Id')});
    if(req.headers.origin&&!origins.has(req.headers.origin))return res.status(403).json({code:'INVALID_ORIGIN',error:'Origen no autorizado',requestId:res.getHeader('X-Request-Id')});
    res.setHeader('Cache-Control','no-store');
    if(!remoteAccess&&profileRateLimit(req,res))return;
    const isControlRoute=req.method==='POST'&&(req.path==='/service/drain'||req.path==='/service/resume'||req.path==='/service/shutdown');
    if(isControlRoute){
      if(accessMode==='vps')return res.sendStatus(404);
      if(!lifecycle)return res.status(501).json({error:'Control de mantenimiento no disponible en esta instancia.'});
      const token=typeof req.headers['x-spot-control-token']==='string'?req.headers['x-spot-control-token']:undefined;
      if(!lifecycle.verifyToken(token)){
        diagnostics.log('warn','CONTROL_TOKEN_REJECTED',{path:req.path,status:401});
        return res.status(401).json({code:'INVALID_CONTROL_TOKEN',error:'Token de control local inválido o ausente.'});
      }
      return next();
    }
    if(remoteAccess){
      const token=cookieValue(req,auth!.cookieName);
      const current=auth!.validateSession(token);
      if(!current){
        // Only the session endpoint can exchange a device token for a fresh session.
        if(req.method==='GET'&&req.path==='/session'&&(!req.headers['sec-fetch-site']||req.headers['sec-fetch-site']==='same-origin')){
          const renewed=auth!.resumeDevice(cookieValue(req,DEVICE_COOKIE_NAME));
          if(renewed){
            setAuthCookies(res,renewed);
            // Route again with the new cookie so the profile host selects the correct store.
            return res.redirect(307,'/api/session');
          }
        }
        diagnostics.log('warn','REMOTE_SESSION_REJECTED',{reason:'missing-or-invalid',status:401,path:req.path});
        return res.status(401).json({code:'AUTH_REQUIRED',error:'Inicia sesión con Google para continuar.',mode:accessMode,requestId:res.getHeader('X-Request-Id')});
      }
      if(current.profileId!==registryProfileId)return res.status(403).json({code:'PROFILE_MISMATCH',error:'La sesión no corresponde a este perfil.'});
      const mutating=req.method!=='GET'&&req.method!=='HEAD'&&req.method!=='OPTIONS';
      if(mutating&&!auth!.verifyCsrf(current,typeof req.headers['x-csrf-token']==='string'?req.headers['x-csrf-token']:undefined)){
        diagnostics.log('warn','REMOTE_SESSION_REJECTED',{reason:'invalid-csrf',status:403,path:req.path});
        return res.status(403).json({code:'INVALID_CSRF',error:'Token CSRF inválido. Recarga la página antes de repetir la acción.',requestId:res.getHeader('X-Request-Id')});
      }
      if(contextRejected(req,res))return;
      if(profileRateLimit(req,res))return;
      if(mutating&&!auth!.touchSession(current.tokenHash)){
        return res.status(401).json({code:'SESSION_EXPIRED',error:'La sesión venció. Vuelve a iniciar sesión con Google.',requestId:res.getHeader('X-Request-Id')});
      }
      (req as express.Request&{authSession?:AuthSession}).authSession=current;
      return next();
    }
    if(req.path==='/session'&&req.method==='GET')return next();
    const local=localSessions.get(cookieValue(req,'spot_session')??'');
    if(!local||local.expires<=Date.now()){diagnostics.log('warn','LOCAL_SESSION_REJECTED',{reason:'missing-or-expired-cookie',status:401});return res.status(401).json({error:'La sesión local venció. Se intentará restablecer automáticamente.',code:'LOCAL_SESSION_EXPIRED'});}
    if(req.method!=='GET'&&req.headers['x-csrf-token']!==local.csrf){diagnostics.log('warn','LOCAL_SESSION_REJECTED',{reason:'stale-csrf',status:403});return res.status(403).json({error:'La sesión local cambió. Se intentará restablecer automáticamente.',code:'LOCAL_SESSION_EXPIRED'});}
    if(contextRejected(req,res))return;
    next();
  });
  // M44/M45/M46: tras sesión/CSRF/contexto, la guarda del catálogo bloquea
  // las rutas no migradas antes de tocar datos; las migradas continúan hacia
  // aprobación/drenaje y sus handlers separados. En local no se registra.
  if(separatedMode)app.use('/api',separatedModeGuard({client:privateEngineClient}));
  if(remoteAccess){
    const authHostGuard=(req:express.Request,res:express.Response)=>{
      if(hosts.has(req.headers.host??''))return true;
      res.status(403).json({code:'INVALID_HOST',error:'Host no autorizado'});
      return false;
    };
    app.get('/auth/google/start',async(req,res)=>{
      if(!authHostGuard(req,res))return;
      res.setHeader('Cache-Control','no-store');
      try{
        const enrollment=typeof req.query.enrollment==='string'?req.query.enrollment:undefined;
        const invitation=typeof req.query.invitation==='string'?req.query.invitation:undefined;
        const started=await auth!.startLogin({enrollmentCode:enrollment,invitationToken:invitation,remember:req.query.remember==='1'});
        res.redirect(302,started.url);
      }catch(error){
        if(error instanceof AuthError)return res.status(error.status).json({code:error.code,error:error.message});
        diagnostics.log('warn','AUTH_START_FAILED',{path:req.path},error);
        res.status(503).json({code:'AUTH_PROVIDER_UNAVAILABLE',error:'No se pudo iniciar sesión con Google.'});
      }
    });
    app.get('/auth/google/callback',async(req,res)=>{
      if(!authHostGuard(req,res))return;
      res.setHeader('Cache-Control','no-store');
      try{
        const base=new URL(auth!.redirectUri);
        base.search=new URL(req.originalUrl,'http://localhost').search;
        const result=await auth!.completeLogin(base.toString(),{expectedRedirectUri:auth!.redirectUri});
        auth!.logout(cookieValue(req,auth!.cookieName));
        setAuthCookies(res,result);
        res.redirect(303,'/');
      }catch(error){
        if(error instanceof AuthError)return res.status(error.status).json({code:error.code,error:error.message});
        diagnostics.log('warn','AUTH_CALLBACK_FAILED',{path:req.path},error);
        res.status(503).json({code:'AUTH_PROVIDER_UNAVAILABLE',error:'No se pudo completar el acceso con Google.'});
      }
    });
  }
  app.get('/api/session',(req,res)=>{
    if(remoteAccess){
      const current=currentAuthSession(req);
      if(!current)return res.status(401).json({code:'AUTH_REQUIRED',error:'Inicia sesión con Google para continuar.'});
      return res.json({csrf:current.csrf,canInvite:auth!.canInvite(current),remembered:auth!.remembersDevice(current),screenId:current.screenId,profileId:current.profileId,profile:{profileId:current.profileId,name:current.profileName},email:current.email,contextVersion:currentContextVersion(),mode:accessMode});
    }
    const maxAge=24*60*60*1000;
    const now=Date.now();
    for(const [token,entry] of localSessions)if(entry.expires<=now)localSessions.delete(token);
    let token=cookieValue(req,'spot_session')??'';
    let local=localSessions.get(token);
    if(!local){
      if(localSessions.size>=256)localSessions.delete(localSessions.keys().next().value!);
      token=randomBytes(32).toString('hex');
      local={csrf:randomBytes(32).toString('hex'),screenId:randomUUID(),expires:now+maxAge};
      localSessions.set(token,local);
    }
    res.cookie('spot_session',token,{httpOnly:true,sameSite:'strict',path:'/',maxAge:local.expires-now});
    res.json({csrf:local.csrf,profileId:currentProfileId(),profile:{profileId:currentProfileId(),name:currentProfileName()},screenId:local.screenId,contextVersion:currentContextVersion(),mode:accessMode});
  });
  app.post('/api/logout',(req,res)=>{
    if(!remoteAccess)return res.json({ok:true,revoked:0});
    const current=currentAuthSession(req)!;
    actionApproval.lockRobots(current.screenId);
    const revoked=auth!.logout(cookieValue(req,auth!.cookieName));
    res.clearCookie(DEVICE_COOKIE_NAME,deviceOptions);
    res.clearCookie(auth!.cookieName,{httpOnly:true,secure:true,sameSite:'lax',path:'/'});
    res.json({ok:true,revoked,userId:current.userId});
  });
  app.post('/api/logout-all',(req,res)=>{
    if(!remoteAccess)return res.json({ok:true,revoked:0});
    const current=currentAuthSession(req)!;
    actionApproval.lockRobots();
    const revoked=auth!.logoutAll(current.userId);
    res.clearCookie(DEVICE_COOKIE_NAME,deviceOptions);
    res.clearCookie(auth!.cookieName,{httpOnly:true,secure:true,sameSite:'lax',path:'/'});
    res.json({ok:true,revoked});
  });
  const currentActor=(req:express.Request)=>{
    const remote=currentAuthSession(req);
    return remote
      ?{sessionId:remote.screenId,userId:remote.userId,profileId:remote.profileId,userName:remote.email}
      :{sessionId:localSessions.get(cookieValue(req,'spot_session')??'')!.screenId,userId:'local-owner',profileId:currentProfileId(),userName:'local-owner'};
  };
  const requestOrigin=(req:express.Request)=>{
    const header=typeof req.headers.origin==='string'?req.headers.origin:undefined;
    if(header&&origins.has(header))return header;
    const byHost=[...origins].find(origin=>new URL(origin).host===req.headers.host);
    return byHost??allowedOrigins[0];
  };
  const approvalContextFor=(req:express.Request,environment:Environment)=>{
    const actor=currentActor(req);
    const account=store.usesProfileIdentity()?personalAccountFor(store.db,environment):undefined;
    const origin=requestOrigin(req);
    return {
      sessionId:actor.sessionId,userId:actor.userId,profileId:actor.profileId,userName:actor.userName,
      accountId:account?.accountId??`account:${environment}`,environment,
      credentialVersion:account?.credentialVersion??0,origin,rpID:new URL(origin).hostname,
    };
  };
  const environmentValue=(value:unknown):Environment|undefined=>value==='demo'||value==='testnet'||value==='real'?value:undefined;
  const findResourceEnvironment=(id:unknown):Environment|undefined=>{
    if(typeof id!=='string'||!id)return undefined;
    try{return store.preset(id).environment;}catch{}
    try{const bot=store.findBot(id);if(bot)return bot.environment;}catch{}
    try{return store.bot(id).environment;}catch{}
    const job=activationQueue.list().find(item=>item.id===id);if(job)return job.environment;
    return undefined;
  };
  const collectActionPresets=(req:express.Request,policyPath:string,body:Record<string,unknown>):RobotPreset[]=>{
    const found=new Map<string,RobotPreset>();
    const addId=(id:unknown)=>{
      if(typeof id!=='string')return;
      try{const preset=store.preset(id);found.set(preset.id,preset);}catch{}
    };
    for(const match of req.path.matchAll(/\/presets\/([^/]+)/g)){
      let id=match[1];try{id=decodeURIComponent(id);}catch{}
      addId(id);
    }
    for(const list of [body.ids,body.presets,body.expected]){
      if(!Array.isArray(list))continue;
      for(const item of list){
        if(typeof item==='string')addId(item);
        else if(item&&typeof item==='object'&&typeof (item as {id?:unknown}).id==='string')addId((item as {id:string}).id);
      }
    }
    for(const key of ['presetId','repeatPresetId','requestId']){
      if(typeof body[key]==='string')addId(body[key]);
    }
    if((policyPath==='/api/presets/capital'||(req.method==='DELETE'&&policyPath==='/api/presets'))&&!(Array.isArray(body.expected)&&body.expected.length)){
      const rawScope=typeof req.query.scope==='string'?req.query.scope:undefined;
      const scope=rawScope==='scheduled'||rawScope==='immediate'||rawScope==='repeat'?rawScope:undefined;
      const list=scope?presetsInGroup(store.presets(),scope):store.presets();
      for(const preset of list)found.set(preset.id,preset);
    }
    return [...found.values()];
  };
  const resolveActionEnvironment=(req:express.Request,policyPath:string):Environment|undefined=>{
    const body=req.body&&typeof req.body==='object'&&!Array.isArray(req.body)?req.body as Record<string,unknown>:{};
    const candidates:Environment[]=[];
    const addEnv=(value:unknown)=>{const environment=environmentValue(value);if(environment&&!candidates.includes(environment))candidates.push(environment);};
    for(const preset of collectActionPresets(req,policyPath,body))addEnv(preset.environment);
    for(const match of req.path.matchAll(/\/(?:bots|positions|activations)\/([^/]+)/g)){
      let id=match[1];try{id=decodeURIComponent(id);}catch{}
      addEnv(findResourceEnvironment(id));
    }
    for(const key of ['presetId','repeatPresetId','requestId','botId','positionId','activationId']){
      if(typeof body[key]==='string')addEnv(findResourceEnvironment(body[key]));
    }
    if(Array.isArray(body.presets)){
      for(const item of body.presets){
        if(item&&typeof item==='object')addEnv((item as Record<string,unknown>).environment);
      }
    }
    if(body.environment==='all')addEnv('real');
    if(body.preset&&typeof body.preset==='object')addEnv((body.preset as Record<string,unknown>).environment);
    if(policyPath==='/api/settings/binance/confirm')addEnv(credentialRotation.proposalEnvironment(body.proposalId));
    addEnv(body.environment);
    if(candidates.includes('real'))return 'real';
    return candidates[0];
  };
  const redactApproval=(value:unknown,depth=0):unknown=>{
    if(value===null||value===undefined||typeof value!=='object')return value;
    if(depth>=3)return '…';
    if(Array.isArray(value))return value.slice(0,20).map(item=>redactApproval(item,depth+1));
    const result:Record<string,unknown>={};
    for(const [key,item] of Object.entries(value as Record<string,unknown>)){
      if(/secret|token|apikey|password|chatid|uid|response|code/i.test(key))result[key]='••••';
      else result[key]=redactApproval(item,depth+1);
    }
    return result;
  };
  const timedRobotActions=new Set([
    'POST /api/presets','PUT /api/presets/:id','PATCH /api/presets/:id','POST /api/presets/:id/after-sale',
    'POST /api/presets/:id/play','POST /api/presets/:id/stop','POST /api/presets/play-many',
    'POST /api/activations','POST /api/activations/:id/cancel','POST /api/bots',
    'POST /api/bots/:id/cancel','POST /api/bots/:id/reprotect',
  ]);
  app.use('/api',async(req,res,next)=>{
    const method=req.method.toUpperCase();
    if(method==='GET'||method==='HEAD'||method==='OPTIONS')return next();
    const routePath=`${req.baseUrl}${req.path}`;
    const policy=routePolicy(method,routePath);
    if(!policy)return res.status(404).json({code:'UNKNOWN_ACTION',error:'Acción no disponible.'});
    if(policy.path.startsWith('/api/invitations')&&remoteAccess&&!auth!.canInvite(currentAuthSession(req)!)){
      return res.status(403).json({code:'INVITATION_FORBIDDEN',error:'Solo el administrador puede gestionar invitaciones.'});
    }
    if(policy.path==='/api/emergency/pause')actionApproval.lockRobots();
    if(policy.access==='session'||policy.access==='control'||policy.access==='public')return next();
    let environment=resolveActionEnvironment(req,policy.path)??runtime.environment;
    if(policy.access==='approval-real'&&environment!=='real')return next();
    const actor=currentActor(req);
    const owner={userId:actor.userId,profileId:actor.profileId};
    const hasKeys=actionApproval.hasActivePasskeys(owner);
    const enrolled=actionApproval.hasEnrolledPasskeys(owner);
    if(!hasKeys&&!remoteAccess&&!enrolled)return next();
    const body=req.body&&typeof req.body==='object'&&!Array.isArray(req.body)?req.body as Record<string,unknown>:{};
    if(policy.access==='security'){
      const registrationOptions=req.path==='/security/passkeys/options';
      const bootstrapRegistration=req.path==='/security/passkeys'&&!hasKeys;
      const recovery=req.path==='/security/recovery-codes/redeem'||(req.path.endsWith('/revoke')&&typeof body.recoveryCode==='string'&&body.recoveryCode.length>0);
      if(registrationOptions||bootstrapRegistration||recovery)return next();
    }
    const context=approvalContextFor(req,environment);
    const action=`${method} ${policy.path}`;
    const {approvalId,approvalResponse,...actionBody}=body;
    const timed=policy.access==='approval-real'&&timedRobotActions.has(action);
    if(timed&&hasKeys&&approvalId===undefined&&approvalResponse===undefined&&actionApproval.robotUnlockUntil(context)){
      return next();
    }
    const snapshot={method,path:policy.path,environment};
    const collectedResources=collectActionPresets(req,policy.path,actionBody);
    const params=approvalRequestDigest({target:routePath,query:req.query,body:actionBody,resources:collectedResources});
    const resources=collectedResources.slice(0,100).map((preset):Record<string,unknown>=>{
      const config=preset.config;
      return {
        id:preset.id,symbol:config.symbol,environment:preset.environment,
        capital:config.capital,capitalMode:config.capitalMode,
        ...(config.capitalFallbackPercent!==undefined?{capitalFallbackPercent:config.capitalFallbackPercent}:{}),
        ...(config.loop?{loop:true,loopMaxBuys:config.loopMaxBuys??null,unlimitedRepetition:!config.loopMaxBuys,loopMaxLossPercent:config.loopMaxLossPercent??null}:{loop:false}),
        ...(config.scheduledLocal?{scheduledLocal:config.scheduledLocal}:{}),
        ...(preset.afterSale?{afterSale:true}:{}),
        updatedAt:preset.updatedAt,
      };
    });
    const warnings:string[]=[];
    if(timed)warnings.push('También autorizarás la creación, edición, activación y detención de robots reales durante 1 hora en esta sesión. Puedes bloquearlas en Configuración.');
    if(policy.path==='/api/activations'||policy.path==='/api/presets/play-many'){
      if(resources.some(row=>row.environment==='real'&&row.loop&&row.unlimitedRepetition))warnings.push('Hay repetición sin límite de compras.');
      if(typeof actionBody.maxStartTime==='string')warnings.push(`Hora máxima de inicio: ${actionBody.maxStartTime} (Chile).`);
      if(actionBody.retryNow===true)warnings.push('Reintento inmediato de un robot.');
    }
    if(policy.path==='/api/presets/:id/after-sale'||policy.path==='/api/stop-protection/positions')warnings.push('La activación o repetición quedará armada para después de confirmar la venta.');
    const summary={
      action:policy.description,method,path:policy.path,environment,
      ...(resources.length?{resources,resourcesTotal:collectedResources.length}:{}),
      ...(warnings.length?{warnings}:{}),
      details:redactApproval(actionBody),
    };
    try{
      if(typeof approvalId!=='string'||approvalResponse===undefined){
        const approval=await actionApproval.prepare({context,action,params,snapshot,summary});
        return res.status(428).json({code:'APPROVAL_REQUIRED',error:'Confirma esta acción con una llave de acceso.',approval});
      }
      const confirmation=await actionApproval.confirm(approvalId,approvalResponse,context,()=>undefined,{action,params,snapshot});
      if(!confirmation.replayed){
        if(remoteAccess&&!auth!.validateSession(cookieValue(req,auth!.cookieName)))return res.status(401).json({code:'AUTH_REQUIRED',error:'Sesión vencida.'});
        if(timed)actionApproval.unlockRobots(context);
        if(['/api/settings','/api/settings/binance/confirm','/api/trading-policy'].includes(policy.path))actionApproval.lockRobots();
      }
      if(confirmation.replayed)return res.status(409).json({code:'APPROVAL_ALREADY_USED',error:'Esta confirmación ya fue utilizada. La acción no se repitió; consulta el recibo con el mismo ID.',receipt:confirmation.receipt,requestId:res.getHeader('X-Request-Id')});
    }catch(error){
      if(error instanceof ActionApprovalError)return res.status(error.status).json({code:error.code,error:error.message,requestId:res.getHeader('X-Request-Id')});
      throw error;
    }
    delete (req.body as Record<string,unknown>).approvalId;
    delete (req.body as Record<string,unknown>).approvalResponse;
    (res.locals as Record<string,unknown>).actionApproved=true;
    return next();
  });
  if(separatedMode)registerEarlySeparatedRoutes(app,{
    client:privateEngineClient,resolveScope:resolveEngineScope,
    actorFor:req=>currentActor(req),defaultEnvironment:()=>runtime.environment,
    selectedEnvironment:value=>selected(value),executionConfig,
  });
  const invitationOwner=(req:express.Request,res:express.Response)=>{
    if(!remoteAccess||!auth){
      res.status(409).json({code:'INVITATIONS_UNAVAILABLE',error:'Las invitaciones requieren acceso con Google.'});
      return undefined;
    }
    if(!auth.canInvite(currentAuthSession(req)!)){
      res.status(403).json({code:'INVITATION_FORBIDDEN',error:'Solo el administrador puede gestionar invitaciones.'});
      return undefined;
    }
    const actor=currentActor(req);
    return {userId:actor.userId,profileId:actor.profileId};
  };
  app.get('/api/invitations',(req,res)=>{
    const owner=invitationOwner(req,res);
    if(!owner)return;
    res.json({invitations:auth!.listInvitations(owner)});
  });
  app.post('/api/invitations',(req,res)=>{
    const owner=invitationOwner(req,res);
    if(!owner)return;
    const body=z.object({
      email:z.string().max(254),
      ttlMs:z.number().int().min(1000).max(7*24*60*60_000).optional(),
      profileName:z.string().trim().min(1).max(80).optional(),
    }).strict().parse(req.body??{});
    try{
      const created=auth!.createInvitation(owner,body);
      res.status(201).json({...created,acceptPath:`/auth/google/start?invitation=${encodeURIComponent(created.token)}`});
    }catch(error){
      if(error instanceof AuthError)return res.status(error.status).json({code:error.code,error:error.message});
      throw error;
    }
  });
  app.post('/api/invitations/:id/revoke',(req,res)=>{
    const owner=invitationOwner(req,res);
    if(!owner)return;
    const id=z.uuid().parse(req.params.id);
    try{
      res.json(auth!.revokeInvitation(owner,id));
    }catch(error){
      if(error instanceof AuthError)return res.status(error.status).json({code:error.code,error:error.message});
      throw error;
    }
  });
  app.get('/api/trading-policy',(_req,res)=>res.json({policy:readTradingPolicy(store),defaults:defaultTradingPolicy(),maximums:{maxOrderUsdt:MAX_POLICY_USDT,maxExposureUsdt:MAX_POLICY_USDT}}));
  app.put('/api/trading-policy',(req,res)=>{
    const body=z.object({
      maxOrderUsdt:z.number().finite().positive().max(MAX_POLICY_USDT),
      maxExposureUsdt:z.number().finite().positive().max(MAX_POLICY_USDT),
    }).strict().parse(req.body);
    const policy=updateTradingPolicy(store,body,{
      confirmedByPasskey:(res.locals as Record<string,unknown>).actionApproved===true,
      actorUserId:currentActor(req).userId,
    });
    res.json(policy);
  });
  const emergencyState=()=>{
    const openEntries=store.liveBots().filter(bot=>bot.entrySubmitted&&!bot.buyCost&&(!bot.entryOrder||!['FILLED','CANCELED','REJECTED','EXPIRED','EXPIRED_IN_MATCH'].includes(bot.entryOrder.status))).length;
    // M42: solo el contrato público viaja al navegador; el actor interno
    // (`by`) queda en el almacenamiento y no se expone en la respuesta.
    // M48: `paused` cubre pausa manual y política pendiente (reanudables con
    // llave); el bloqueo de instalación va aparte y nunca lo levanta resume.
    return {
      ...publicAdmissionState(store),
      openEntries,
      queuedActivations:activationQueue.list().filter(activationPending).length,
    };
  };
  app.get('/api/emergency',(_req,res)=>res.json(emergencyState()));
  app.post('/api/emergency/pause',(req,res)=>{
    const body=z.object({reason:z.string().max(300).optional()}).strict().parse(req.body??{});
    setEntryPause(store,true,{reason:body.reason,by:currentActor(req).userId});
    res.json(emergencyState());
  });
  app.post('/api/emergency/resume',(req,res)=>{
    // M48: la reanudación levanta solo la pausa manual y la política
    // pendiente; un bloqueo de instalación permanece y se informa tal cual.
    const admission=resumeEntries(store,{by:currentActor(req).userId});
    activationQueue.resume();
    afterSaleStarts.tick();
    runtime.resumeAdmissions();
    res.json({...emergencyState(),queueResumed:admission.admitted,installationBlocked:admission.installationBlocked});
  });
  app.get('/api/approvals/:id',(req,res)=>{
    const id=z.uuid().parse(req.params.id);
    for(const env of ['demo','testnet','real'] as const){
      const receipt=actionApproval.receipt(id,approvalContextFor(req,env));
      if(receipt){res.json(receipt);return;}
    }
    res.status(404).json({code:'APPROVAL_NOT_FOUND',error:'La confirmación no existe o no corresponde a esta sesión.'});
  });
  const passkeyOwner=(req:express.Request)=>{
    const actor=currentActor(req);const origin=requestOrigin(req);
    return {sessionId:actor.sessionId,userId:actor.userId,profileId:actor.profileId,userName:actor.userName,origin,rpID:new URL(origin).hostname};
  };
  app.post('/api/security/lock',(req,res)=>{
    actionApproval.lockRobots(currentActor(req).sessionId);
    res.json({ok:true});
  });
  app.get('/api/security/passkeys',(req,res)=>{
    const owner={userId:currentActor(req).userId,profileId:currentActor(req).profileId};
    res.json({robotUnlockUntil:actionApproval.robotUnlockUntil(approvalContextFor(req,'real')),passkeys:actionApproval.listPasskeys(owner),recoveryCodesRemaining:actionApproval.recoveryCodeCount(owner)});
  });
  app.post('/api/security/passkeys/options',async(req,res)=>{
    const body=z.object({label:z.string().trim().max(60).optional()}).strict().parse(req.body??{});
    res.json(await actionApproval.beginRegistration(passkeyOwner(req)));
  });
  app.post('/api/security/passkeys',async(req,res)=>{
    const body=z.object({registrationId:z.uuid(),response:z.unknown(),label:z.string().trim().max(60).optional()}).strict().parse(req.body);
    res.json(await actionApproval.finishRegistration(body.registrationId,body.response,passkeyOwner(req),body.label));
  });
  app.post('/api/security/passkeys/:id/revoke',(req,res)=>{
    const body=z.object({recoveryCode:z.string().min(1).max(80).optional()}).strict().parse(req.body??{});
    const actor=currentActor(req);
    const result=actionApproval.revokePasskey(req.params.id,{userId:actor.userId,profileId:actor.profileId},{recoveryCode:body.recoveryCode});
    if(body.recoveryCode&&auth&&currentAuthSession(req)){
      auth.logoutAll(actor.userId);
      res.clearCookie(DEVICE_COOKIE_NAME,deviceOptions);
      res.clearCookie(auth.cookieName,{httpOnly:true,secure:true,sameSite:'lax',path:'/'});
    }
    res.json(result);
  });
  app.post('/api/security/recovery-codes',(req,res)=>{
    const body=z.object({count:z.number().int().min(1).max(10).optional()}).strict().parse(req.body??{});
    const actor=currentActor(req);
    res.json({codes:actionApproval.generateRecoveryCodes({userId:actor.userId,profileId:actor.profileId},body.count)});
  });
  app.post('/api/security/recovery-codes/redeem',(req,res)=>{
    const body=z.object({code:z.string().min(4).max(80)}).strict().parse(req.body);
    const actor=currentActor(req);
    res.json(actionApproval.consumeRecoveryCode({userId:actor.userId,profileId:actor.profileId},body.code));
  });
  const readPublicIp=publicIpReader(request);
  registerSystemRoutes(app,{readPublicIp,backups,health,activationQueue,telegram,runtime,backgroundGate,store});
  const checkMaintenance=()=>maintenanceSafety(store.liveBots(),Date.now(),{
    runningJobs:activationQueue.list().filter(job=>job.status==='running').length,
    activeWork:lifecycle?.activeWork??0,
  });
  app.use('/api',(req,res,next)=>{
    if(!lifecycle||lifecycle.acceptingAdmissions)return next();
    const admission=req.method==='POST'&&(req.path==='/activations'||req.path==='/activations/prepare'||req.path==='/presets/play-many'||req.path==='/bots'||req.path==='/after-sale/prepare'||/^\/presets\/[^/]+\/play$/.test(req.path)||/^\/presets\/[^/]+\/after-sale$/.test(req.path));
    if(admission)return res.status(503).json({code:'SERVICE_DRAINING',error:'El servicio está en mantenimiento. Inténtalo de nuevo al terminar.'});
    next();
  });
  if(separatedMode)registerLateSeparatedRoutes(app,{
    client:privateEngineClient,resolveScope:resolveEngineScope,
    actorFor:req=>currentActor(req),defaultEnvironment:()=>runtime.environment,
    selectedEnvironment:value=>selected(value),executionConfig,
  });
  app.post('/api/service/drain',async(req,res)=>{
    if(!lifecycle)return res.status(501).json({error:'Control de mantenimiento no disponible en esta instancia.'});
    const timeoutMs=z.object({timeoutMs:z.number().int().min(100).max(30_000).optional()}).strict().parse(req.body??{}).timeoutMs??5000;
    const result=await lifecycle.drain(checkMaintenance,timeoutMs);
    res.status(result.accepted?200:409).json(result);
  });
  app.post('/api/service/resume',(_req,res)=>{
    if(!lifecycle)return res.status(501).json({error:'Control de mantenimiento no disponible en esta instancia.'});
    const result=lifecycle.resume();
    res.status(result.accepted?200:409).json(result);
  });
  app.post('/api/service/shutdown',async(req,res)=>{
    if(!lifecycle)return res.status(501).json({error:'Control de mantenimiento no disponible en esta instancia.'});
    const timeoutMs=z.object({timeoutMs:z.number().int().min(100).max(30_000).optional()}).strict().parse(req.body??{}).timeoutMs??5000;
    const drained=await lifecycle.drain(checkMaintenance,timeoutMs);
    if(!drained.accepted)return res.status(409).json(drained);
    const result=lifecycle.commitShutdown(checkMaintenance);
    if(!result.accepted)return res.status(409).json(result);
    if(!result.duplicate){
      res.once('finish',()=>{if(onShutdown)void onShutdown();});
    }
    res.status(202).json(result);
  });
  app.get('/api/health',(_req,res)=>res.json({ok:true,environment:runtime.environment,priority:runtime.priority(),...(lifecycle?{instanceId:lifecycle.instanceId,state:lifecycle.state,readyToStop:lifecycle.state==='readyToStop'}:{}),...health.snapshot()}));
  registerDiagnosticsRoutes(app);
  // Short responses let form polls retry later without holding a connection or contacting Binance.
  app.use('/api',(req,res,next)=>{
    const optionalRead=req.method==='GET'&&(['/symbols','/coin-stats','/coin-symbols'].includes(req.path)||req.path.startsWith('/price/')||req.path.startsWith('/market-minimum/'))||req.method==='POST'&&['/settings/test','/bots/preview'].includes(req.path);
    if(optionalRead&&!backgroundGate.allowed())return res.status(503).json({code:'TRADING_PRIORITY',error:new BackgroundPausedError().message});
    next();
  });
  app.get('/api/bstocks',async(req,res)=>{
    const days=z.coerce.number().int().min(1).max(90).default(7).parse(req.query.days);
    const local=z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
    const from=req.query.from===undefined?undefined:chileToUtc(local.parse(req.query.from));
    const to=req.query.to===undefined?undefined:chileToUtc(local.parse(req.query.to));
    if(to&&(!from||Date.parse(to)<=Date.parse(from)))return res.status(422).json({error:'El fin del intervalo debe ser posterior al inicio.'});
    void bstocksReader.refresh();
    const snapshot=bstocksReader.snapshot(),opening=marketOpeningTime();
    const search=z.string().max(100).default('').parse(req.query.search).trim().toLowerCase();
    bstocksReader.prioritize(search?snapshot.rows.filter(row=>(row.symbol+' '+row.name).toLowerCase().includes(search)).map(row=>row.symbol):[]);
    const metrics=Object.fromEntries(snapshot.rows.filter(row=>row.status==='TRADING').map(row=>{const metric=bstocksReader.stats(row.symbol,days,opening,from,to);return [row.symbol,{...metric,...bstocksReader.history(row.symbol,metric.price)}];}));
    res.json({...snapshot,metrics,paused:!backgroundGate.allowed(),opening});
  });
  app.get('/api/settings',(_req,res)=>res.json({...runtime.settings(),vps:vpsInfo(store),marketOpeningTime:marketOpeningTime(),stopProtectionProfiles:stopProfiles()}));
  if(telegram){
    app.get('/api/settings/telegram',(_req,res)=>res.json(telegram.settings()));
    app.put('/api/settings/telegram',(req,res)=>{
      const parsed=telegramSettingsSchema.parse(req.body);
      const current=telegram.settings();
      const sameDestination=!parsed.token&&(!parsed.chatId||parsed.chatId===current.chatId);
      if(remoteAccess){
        if(!current.configured||!sameDestination)return res.status(409).json({code:'TELEGRAM_PAIRING_REQUIRED',error:'Verifica el chat con el código de Telegram antes de activar las alertas.'});
        res.json(telegram.savePreferences({stepPercent:parsed.stepPercent,summaryWindows:parsed.summaryWindows}));
        return;
      }
      res.json(telegram.save(parsed));
    });
    app.delete('/api/settings/telegram',(_req,res)=>res.json(telegram.remove()));
    app.post('/api/settings/telegram/test',async(req,res)=>res.json(await telegram.test(telegramTestSchema.parse(req.body??{}))));
    app.post('/api/settings/telegram/pair',async(req,res)=>res.json(await telegram.requestPairing(telegramTestSchema.parse(req.body??{}))));
    app.post('/api/settings/telegram/pair/confirm',(req,res)=>{
      const body=z.object({pairingId:z.uuid(),code:z.string().regex(/^\d{6}$/),stepPercent:z.number().min(MIN_TELEGRAM_STEP).max(MAX_TELEGRAM_STEP).multipleOf(0.01).optional()}).strict().parse(req.body);
      res.json(telegram.confirmPairing(body.pairingId,body.code,body.stepPercent));
    });
  }
  app.put('/api/settings/market-session',(req,res)=>{
    const {openingTime}=z.object({openingTime:z.string().refine(isMarketOpeningTime,'La hora de apertura debe ser anterior a las 18:00 de Chile')}).strict().parse(req.body);
    store.set(marketOpeningKey,openingTime);
    res.json({marketOpeningTime:openingTime});
  });

  const stopProfiles=()=>(store.get<StopProtectionProfile[]>(STOP_PROFILES_KEY)??[]).map(profile=>({...profile,tiers:expandProtectionTiers(profile.tiers)}));
  const protectionSymbol=z.string().transform(normalizeSymbol).pipe(z.string().regex(/^[A-Z0-9]+USDT$/));
  const positionExitSchema=z.object({existingExitId:z.number().int().positive().optional(),initialStop:z.string().regex(/^\d+(?:\.\d+)?$/).max(30).optional(),initialStopPercent:z.number().gt(-100).max(10000).optional(),acceptExistingQuantity:z.boolean().optional(),replaceExistingExit:z.boolean().optional()});
  const profileFor=(id:string)=>{
    const profile=stopProfiles().find(item=>item.id===id);
    if(!profile)throw new Error('El perfil de tramos ya no está disponible');
    return profile;
  };
  app.get('/api/stop-protection/profiles',(_req,res)=>res.json(stopProfiles()));
  app.put('/api/stop-protection/profiles/:id',(req,res)=>{
    const profile=stopProtectionProfileSchema.parse({...req.body,id:req.params.id});
    const profiles=stopProfiles();
    const index=profiles.findIndex(row=>row.id===profile.id);
    if(index<0&&profiles.length>=50)throw new Error('Puedes guardar hasta 50 perfiles de tramos');
    if(profiles.some(row=>row.id!==profile.id&&row.name.toLowerCase()===profile.name.toLowerCase()))throw new Error('Ya hay un perfil con ese nombre');
    if(index<0)profiles.push(profile);else profiles[index]=profile;
    store.set(STOP_PROFILES_KEY,profiles);
    res.json(profile);
  });
  const currentActivityProfiles=()=>(['demo','testnet','real'] as const).map(environment=>runtime.profileFor(environment)).filter((profile):profile is string=>profile!==undefined);
  // M35: optional versioned read. Without `view` the legacy bare array is
  // returned unchanged. The version is opaque and instance-bound (epoch,
  // bots revision, attribution and operational profile identity), so a
  // restart/profile change never matches a held client version.
  const positionsEpoch=randomUUID();
  app.get('/api/stop-protection/positions',(req,res)=>{
    const query=z.object({view:z.literal('versioned').optional(),since:z.string().min(1).max(256).optional()}).strict()
      .refine(q=>q.view!==undefined||q.since===undefined,'since requiere view=versioned').parse(req.query);
    const resolveProfile=(environment:Environment)=>runtime.profileFor(environment);
    if(query.view===undefined)return res.json(protectedPositions(store,resolveProfile));
    const version=protectionPositionsVersion(store,positionsEpoch,resolveProfile);
    if(query.since===version)return res.json({version});
    res.json({version,positions:protectedPositions(store,resolveProfile).map(stopProtectionPositionView)});
  });
  app.get('/api/stop-protection/activity',(_req,res)=>res.json(store.protectionActivity.snapshot(currentActivityProfiles())));
  app.put('/api/stop-protection/activity',(req,res)=>{
    const {stepPercent}=z.object({stepPercent:z.number().min(MIN_PROTECTION_ALERT_PERCENT).max(MAX_PROTECTION_ALERT_PERCENT)}).strict().parse(req.body);
    store.protectionActivity.setStep(stepPercent);
    res.json(store.protectionActivity.snapshot(currentActivityProfiles()));
  });
  app.get('/api/stop-protection/history',(req,res)=>{
    const parsed=z.object({environment:environmentSchema,symbol:protectionSymbol,from:z.iso.date().optional(),to:z.iso.date().optional(),cursor:z.string().regex(/^\d+:\d+$/).refine(value=>value.split(':').every(part=>Number.isSafeInteger(Number(part))),'Cursor de historial inválido').max(64).optional(),markers:z.enum(['1','true']).optional(),size:z.coerce.number().int().min(1).max(200).default(50)})
      .refine(q=>!q.from||!q.to||q.from<=q.to,'Selecciona un intervalo de fechas válido').parse(req.query);
    const {markers,...historyQuery}=parsed;
    res.json(store.protectionActivity.history(currentActivityProfiles(),{...historyQuery,markers:markers!==undefined}));
  });
  app.get('/api/stop-protection/unprotected',(req,res)=>{
    res.json(unprotectedSpot.snapshot(runtime.get(selected(req.query.environment)).gateway,req.query.refresh==='true'));
  });
  app.get('/api/stop-protection/choices',async(req,res)=>{
    const parsed=z.object({environment:environmentSchema,symbol:protectionSymbol}).parse(req.query);
    res.json(await runtime.get(parsed.environment).protectionChoices(parsed.symbol));
  });
  app.get('/api/after-sale/sources',async(req,res)=>{
    const {environment,symbol}=z.object({environment:environmentSchema,symbol:protectionSymbol}).parse(req.query);
    const profile=runtime.profileFor(environment);
    const positions=store.liveBots().filter(p=>p.environment===environment&&p.config.symbol===symbol&&p.manualPosition&&p.buyCost&&p.exitOrder&&['NEW','PARTIALLY_FILLED'].includes(p.exitOrder.status)&&store.profileVisible(p.id,profile));
    const choices=await runtime.get(environment).protectionChoices(symbol);
    const owned=new Set(store.liveBots().filter(p=>p.environment===environment&&p.config.symbol===symbol&&store.profileVisible(p.id,profile)).flatMap(p=>p.exitOrder?[p.exitOrder.orderId]:[]));
    res.json({positions,buys:choices.buys.filter(b=>!store.claimedBuy(environment,symbol,b.orderId,profile)),exits:choices.exits.filter(o=>!owned.has(o.orderId))});
  });
  app.post('/api/stop-protection/positions',async(req,res)=>{
    const body=positionExitSchema.extend({environment:environmentSchema,symbol:protectionSymbol,buyOrderId:z.number().int().positive(),profileId:z.uuid(),repeatPresetId:z.uuid().optional(),confirmedRepeatVersion:z.string().optional(),proposalId:z.uuid().optional()}).strict().parse(req.body);
    if(body.repeatPresetId){
      assertPresetAvailable(body.repeatPresetId);
      const repeatPreset=store.preset(body.repeatPresetId);
      requirePresetConfirmation(repeatPreset,body.confirmedRepeatVersion);
      if(repeatPreset.environment==='real'||body.proposalId){
        proposals.consume(body.proposalId,{kind:'protectAndArm',presetId:repeatPreset.id,environment:body.environment,symbol:body.symbol,buyOrderId:body.buyOrderId,profileId:body.profileId,revision:repeatPreset.revision??0,updatedAt:repeatPreset.updatedAt,config:repeatPreset.config});
      }
    }
    const engine=runtime.get(body.environment);
    const position=await afterSaleStarts.protectAndArm(body.environment,body.symbol,body.repeatPresetId,()=>engine.addManualProtection({...body,profile:profileFor(body.profileId)}));
    unprotectedSpot.invalidate(engine.gateway);
    res.status(201).json(position);
  });
  app.post('/api/stop-protection/positions/:id/resume',async(req,res)=>{
    const id=z.uuid().parse(req.params.id);
    const body=positionExitSchema.extend({profileId:z.uuid().optional()}).strict().parse(req.body);
    const engine=runtime.botEngine(id);
    const position=await engine.resumeProtection(id,{...body,profile:body.profileId?profileFor(body.profileId):undefined});
    unprotectedSpot.invalidate(engine.gateway);
    res.json(position);
  });
  app.post('/api/stop-protection/positions/:id/pause',async(req,res)=>{
    const id=z.uuid().parse(req.params.id);
    res.json(await runtime.botEngine(id).pauseProtection(id));
  });
  app.post('/api/stop-protection/positions/:id/manual-stop',async(req,res)=>{
    const id=z.uuid().parse(req.params.id);
    res.json(await runtime.botEngine(id).setManualProtectionStop(id,manualStopChangeSchema.parse(req.body)));
  });
  app.put('/api/stop-protection/positions/:id/profile',async(req,res)=>{
    const id=z.uuid().parse(req.params.id);
    const change=z.union([positionProfileSelectionSchema,stopProtectionProfileSchema]).parse(req.body);
    const engine=runtime.botEngine(id);
    res.json('profileId' in change
      ?await engine.selectPositionProtectionProfile(id,change)
      :await engine.setPositionProtectionProfile(id,change));
  });
  const credentialSchema=z.object({apiKey:z.string().min(16).max(256).regex(/^[A-Za-z0-9]+$/),apiSecret:z.string().min(16).max(256).regex(/^[A-Za-z0-9]+$/),environment:z.enum(['testnet','real'])}).strict();
  const binanceChangeSchema=credentialSchema.extend({intent:z.enum(['initial','replace','recover'])}).strict();
  async function check(c:Credentials){
    const account=await checkSpotAccess(credentialGateway(c));
    let identity='';
    if(store.usesProfileIdentity()){
      let uid:string;
      try{uid=canonicalUid(account?.uid);}
      catch(error){throw new Error(error instanceof Error?error.message:'UID de Binance inválido');}
      identity=` Cuenta verificada: ${maskedAccountLabel(c.environment,uid)}.`;
    }
    return {ok:true,message:(c.environment==='real'?'Conexión correcta · API Key con lectura y trading Spot habilitados; cuenta Spot habilitada y balances disponibles. No se realizó ninguna operación.':'Conexión correcta · Cuenta Spot Testnet habilitada y balances disponibles. Testnet no ofrece la consulta de permisos de la API Key. No se realizó ninguna operación.')+identity};
  }
  app.post('/api/settings/test',async(req,res)=>{const parsed=credentialSchema.safeParse(req.body);const stored=z.object({environment:externalEnvironmentSchema}).strict().safeParse(req.body);const c=parsed.success?parsed.data:stored.success?runtime.credentials(stored.data.environment):undefined;if(!c)throw new Error('Introduce API Key y API Secret válidos para ese entorno');res.json(await check(c));});
  app.post('/api/settings/binance/prepare',async(req,res)=>{const body=binanceChangeSchema.parse(req.body);if(operations.environmentBusy(body.environment))throw new ActivationOperationConflict('Hay una activación preparando esta cuenta.');res.json(await credentialRotation.prepare(body));});
  app.post('/api/settings/binance/confirm',async(req,res)=>{const body=z.object({proposalId:z.uuid()}).passthrough().parse(req.body);res.json(await credentialRotation.confirm(body.proposalId,body,undefined,res.locals.actionApproved===true));});
  app.post('/api/settings/binance/cancel',(req,res)=>{const body=z.object({proposalId:z.uuid()}).strict().parse(req.body);res.json(credentialRotation.cancel(body.proposalId));});
  app.put('/api/settings',async(req,res)=>{
    const parsed=credentialSchema.safeParse(req.body);
    if(parsed.success&&operations.environmentBusy(parsed.data.environment))throw new ActivationOperationConflict('Hay una activación preparando esta cuenta.');
    if(!parsed.success)throw new Error('API Key y API Secret deben ser alfanuméricos válidos');
    if(store.usesProfileIdentity()){
      const account=personalAccountFor(store.db,parsed.data.environment);
      if(!account)throw new CredentialRotationError('ACCOUNT_UNAVAILABLE','Cuenta no disponible');
      if(account.verifiedUidCiphertext||account.credentialVersion>0||runtime.credentials(parsed.data.environment)){
        throw new CredentialRotationError('REPLACEMENT_REQUIRES_APPROVAL','Ya existe una cuenta vinculada en ese entorno. Usa «Reemplazar clave» para verificar la nueva API Key.');
      }
    }
    let previousGateway:Gateway|undefined;try{previousGateway=runtime.get(parsed.data.environment).gateway;}catch{}
    await runtime.save(parsed.data,store.usesProfileIdentity()?{intent:'initial'}:undefined);
    if(previousGateway)unprotectedSpot.invalidate(previousGateway);
    res.json({ok:true});
  });
  app.delete('/api/settings',async(req,res)=>{
    const environment=externalEnvironmentSchema.parse(req.body.environment);
    if(operations.environmentBusy(environment))throw new ActivationOperationConflict('Hay una activación preparando esta cuenta.');
    let previousGateway:Gateway|undefined;try{previousGateway=runtime.get(environment).gateway;}catch{}
    await runtime.remove(environment);
    if(previousGateway)unprotectedSpot.invalidate(previousGateway);
    const account=store.usesProfileIdentity()?personalAccountFor(store.db,environment):undefined;
    res.json({ok:true,...(account?{accountRetained:true,credentialVersion:account.credentialVersion}: {})});
  });
  app.post('/api/environment',async(req,res)=>{runtime.select(environmentSchema.parse(req.body.environment));res.json({ok:true});});
  const dashboardEpoch=randomUUID();
  const readHistory=createHistoryReader(store,environment=>runtime.profileFor(environment));
  app.get('/api/dashboard',(req,res)=>{
    const compact=req.query.view==='active';
    const botsVersion=dashboardEpoch+'-'+(compact?'active-':'')+store.botRevision();
    const active=store.activeBots().filter(bot=>store.profileVisible(bot.id,runtime.profileFor(bot.environment)));
    const dashboard=runtime.get(selected(req.query.environment)).dashboardSnapshot([...active,...store.dashboardPositions()]);
    const priority=runtime.priority();
    const unchanged=req.query.since===botsVersion||req.query.summary==='1';
    const historyRevision=compact?store.historyRevision():undefined;
    const historyVersion=historyRevision===undefined?undefined:`${dashboardEpoch}:${historyRevision}`;
    const [priorEpoch,priorRevision]=typeof req.query.historySince==='string'?req.query.historySince.split(':'):[];
    const terminalBots=historyRevision!==undefined&&priorEpoch===dashboardEpoch&&/^\d+$/.test(priorRevision??'')&&Number(priorRevision)<historyRevision
      ?store.terminalChanges(Number(priorRevision)).filter(bot=>store.profileVisible(bot.id,runtime.profileFor(bot.environment))):undefined;
    res.json({...dashboard,backgroundPaused:priority.paused,backgroundPauseReason:priority.reason,
      deniedEnvironments:runtime.deniedEnvironments(),botsVersion,bots:unchanged?undefined:compact?active:store.viewSnapshot().bots.filter(bot=>store.profileVisible(bot.id,runtime.profileFor(bot.environment))),
      historyVersion,historyRevision,historyCount:historyRevision===undefined?undefined:store.historyCount(historyRevision,store.usesProfileIdentity()?{demo:runtime.profileFor('demo'),testnet:runtime.profileFor('testnet'),real:runtime.profileFor('real')}:undefined),terminalBots});
  });
  registerHistoryRoutes(app,{store,readHistory,profileFor:environment=>runtime.profileFor(environment),manualCapture:environment=>runtime.manualCapture(environment),manualDailyPnl:(environment,day)=>runtime.manualDailyPnl(environment,day),environmentSchema,protectionSymbol});
  // Older open tabs must not keep launching wallet/history scans after this update.
  // Older wallet tabs expect HTTP 410. See tests/legacy-compat.test.ts.
  app.get(['/api/portfolio','/api/portfolio/prices'],(_req,res)=>res.status(410).json({error:'La consulta de activos fue retirada. Recarga la página para ver únicamente el saldo USDT y tus robots.'}));
  const symbolReaders=new Map<Environment,SymbolReader>();
  app.get('/api/symbols',async(req,res)=>{
    const env=selected(req.query.environment);let reader=symbolReaders.get(env);
    if(!reader){reader=new SymbolReader(store.get<SymbolSnapshot>(`public-symbols-${env}`),snapshot=>store.set(`public-symbols-${env}`,snapshot));symbolReaders.set(env,reader);}
    const result=await reader.read(runtime.get(env).gateway);
    if(result.warning)res.setHeader('X-Spot-Market-Warning',encodeURIComponent(result.warning));
    res.json(result.symbols);
  });
  app.get('/api/price/:symbol',async(req,res)=>{const symbol=z.string().regex(/^[A-Z0-9]+USDT$/).parse(req.params.symbol);res.json({price:await runtime.get(selected(req.query.environment)).gateway.ticker(symbol)});});
  app.get('/api/market-minimum/:symbol',async(req,res)=>{
    const symbol=z.string().regex(/^[A-Z0-9]+USDT$/).parse(req.params.symbol);
    const days=z.coerce.number().int().min(1).max(MAX_NEAR_LOW_HISTORY_DAYS).parse(req.query.days);
    const price=await runtime.get(selected(req.query.environment)).historicalMinimum(symbol,days);
    res.json({price});
  });
  registerBacktestRoutes(app,{backtestQueue,optimizationJobs,request,historyCache,backgroundGate,
    async simulateStrategy(body,signal){
      if(separatedMode)throw new Error('Disponible solo en modo local.');
      const config=runtime.get(body.environment).effectiveStrategyConfig(body.config);
      if(!config.marketStrategy)throw new Error('Selecciona una familia de estrategia.');
      let fixed;
      if(body.mode==='signal'){
        if(!body.origin)throw new Error('Selecciona una señal guardada.');
        const {result}=await opportunityJobs.detail(body.origin.jobId,body.origin.resultId);
        const assessment=result.assessments.find(row=>row.strategyId===body.origin!.family);
        if(result.symbol!==config.symbol||!assessment?.configuration||assessment.decision?.signal!=='ready'||
          researchSignature(strategyFromProposal(assessment.configuration,assessment.decision.rule))!==researchSignature(config.marketStrategy)||
          assessment.configuration.params.entryTrailingPercent!==config.entryTrailingPercent||
          assessment.configuration.params.exitPercent!==config.exitPercent)
          throw new Error('La configuración cambió. Usa Evaluar la estrategia para simular los parámetros editados.');
        fixed=assessment.decision;
      }
      return opportunityJobs.simulate(config,body.from,body.end,body.costPerSidePct,body.delaySeconds,signal,fixed,body.mode==='shadow');
    }});
  registerMarketReports(app,{store,reportDirectory,backtestQueue,request,historyCache,backgroundGate,profileFor:environment=>runtime.profileFor(environment)});
  const marketCases=new MarketCases(reportDirectory,snapshotJobs);
  registerMarketSnapshotRoutes(app,{snapshotJobs,marketCases});
  registerMarketCaseRoutes(app,marketCases);
  registerOpportunityRoutes(app,opportunityJobs);
  const strategyAdmission=new StrategyAdmission();
  app.get('/api/market-strategies/capabilities',(_req,res)=>{
    const enabled=(environment:Environment)=>separatedMode?[]:STRATEGY_IDS.filter(family=>
      runtime.get(environment).strategyMonitor.canActivate(environment,family));
    const capabilities:StrategyCapabilities={canReadReports:!separatedMode,canResearch:!separatedMode,
      canSimulateStrategy:!separatedMode,canObserveLive:!separatedMode,canActivateStrategy:{demo:enabled('demo'),testnet:[],real:[]},
      reason:separatedMode?'Disponible solo en modo local.':STRATEGY_DISABLED};
    res.json(capabilities);
  });
  app.post('/api/market-strategies/observe',(req,res)=>{
    if(separatedMode)throw new Error('Disponible solo en modo local.');
    const body=z.object({symbol:z.string().regex(/^[A-Z0-9]{1,36}USDT$/),marketStrategy:marketStrategySchema,
      entryTrailingPercent:z.number(),exitPercent:z.number(),costPerSidePct:z.number().min(0).max(5)}).strict().parse(req.body);
    const selection=strategyRequestSchema.parse(strategyRequest(body));
    res.setHeader('Cache-Control','no-store');
    res.json(opportunityJobs.observeLive(body.symbol,selection,body.costPerSidePct,strategyRule(body.marketStrategy)));
  });
  app.post('/api/market-strategies/review',async(req,res)=>{
    const {presetId,origin}=z.object({presetId:z.uuid(),origin:strategyOriginSchema}).strict().parse(req.body);
    const preset=store.preset(presetId), engine=runtime.get(preset.environment), family=preset.config.marketStrategy;
    if(!family||family.kind!==origin.family)throw new ExecutionConfirmationError('La familia cambió. Vuelve a revisar.');
    assertStrategyEnabled(!separatedMode&&engine.strategyMonitor.canActivate(preset.environment,family.kind));
    assertPresetAvailable(preset.id);
    const {result,evidence}=await opportunityJobs.detail(origin.jobId,origin.resultId);
    const candidate=result.assessments.find(row=>row.strategyId===family.kind&&row.status==='candidate');
    const proof=evidence.find(row=>row.id===candidate?.evidenceId);
    const effective=engine.effectiveStrategyConfig(preset.config);
    if(!candidate?.configuration||!candidate.decision?.rule||!proof?.candidate||!proof.verification||result.symbol!==effective.symbol||
      effective.loop||proof.profile.capitalUsdt!==effective.capital||
      researchSignature(expandProtectionTiers(proof.protection.tiers))!==researchSignature(expandProtectionTiers(effective.stopProtection!.tiers))||
      researchSignature(strategyFromProposal(candidate.configuration,candidate.decision.rule))!==researchSignature(family)||
      candidate.configuration.params.entryTrailingPercent!==effective.entryTrailingPercent||
      candidate.configuration.params.exitPercent!==effective.exitPercent)
      throw new ExecutionConfirmationError('La evidencia debe corresponder al par, monto, parámetros y tramos vigentes.');
    const preview=await engine.preview(effective);
    const decision=engine.strategySignal(effective);
    if(!decision||preview.marketDigest!==proof.filterSignature||
      researchSignature(decision.rule)!==researchSignature(candidate.decision.rule))
      throw new ExecutionConfirmationError('Cambió la señal o los filtros. Actualiza el resultado y vuelve a revisar.');
    const review=strategyAdmission.issue({preset,effectiveConfig:effective,marketDigest:preview.marketDigest,
      ledgerScope:engine.profileKey(),decision,evidenceId:proof.id,quantity:preview.quantity});
    res.json({reviewId:review.reviewId,expiresAt:review.expiresAt,quantity:preview.quantity});
  });
  const operations=new ActivationOperations(store,activationQueue);
  runtime.activationPreparing=environment=>operations.environmentBusy(environment);
  app.get('/api/activations',(_req,res)=>res.json(activationQueue.list()));
  app.get('/api/activation-operations',(_req,res)=>res.json(operations.recent()));
  app.get('/api/activation-operations/:id',(req,res)=>{
    const receipt=operations.get(z.uuid().parse(req.params.id));
    if(!receipt){res.status(404).json({code:'ACTIVATION_OPERATION_NOT_FOUND',error:'La solicitud todavía no figura en el servicio.'});return;}
    res.json(receipt);
  });
  app.post('/api/activation-operations/:id/close-missing',(req,res)=>{
    res.json(operations.closeMissing(z.uuid().parse(req.params.id)));
  });
  const assertPresetAvailable=(id:string)=>{
    if(operations.busy(id))throw new ActivationOperationConflict('Hay una solicitud de activación preparando este robot.');
  };
  const afterSalePrepareSchema=z.discriminatedUnion('kind',[
    z.object({kind:z.literal('afterSale'),presetId:z.uuid(),positionId:z.uuid(),confirmedVersion:z.string().optional()}).strict(),
    z.object({kind:z.literal('protectAndArm'),presetId:z.uuid(),environment:environmentSchema,symbol:protectionSymbol,buyOrderId:z.number().int().positive(),profileId:z.uuid(),confirmedVersion:z.string().optional()}).strict(),
    z.object({kind:z.literal('updateWaiting'),presetId:z.uuid(),waitingActivationId:z.uuid(),config:configSchema,confirmedVersion:z.string().optional()}).strict(),
  ]);
  app.post('/api/after-sale/prepare',(req,res)=>{
    const body=afterSalePrepareSchema.parse(req.body);
    const preset=store.preset(body.presetId);
    assertPresetAvailable(preset.id);
    requirePresetConfirmation(preset,body.confirmedVersion);
    const snapshot=body.kind==='afterSale'
      ?{kind:'afterSale',presetId:preset.id,positionId:body.positionId,environment:preset.environment,revision:preset.revision??0,updatedAt:preset.updatedAt,config:preset.config}
      :body.kind==='protectAndArm'
      ?{kind:'protectAndArm',presetId:preset.id,environment:body.environment,symbol:body.symbol,buyOrderId:body.buyOrderId,profileId:body.profileId,revision:preset.revision??0,updatedAt:preset.updatedAt,config:preset.config}
      :{kind:'updateWaiting',presetId:preset.id,waitingActivationId:body.waitingActivationId,environment:preset.environment,revision:preset.revision??0,updatedAt:preset.updatedAt,config:storedConfig(body.config)};
    res.json(proposals.issue({rows:[],account:preset.environment==='real'?runtime.profiles().find(p=>p.environment==='real')?.apiKey??null:null},snapshot));
  });
  app.post('/api/presets/:id/after-sale',(req,res)=>{
    const {positionId,confirmedVersion,proposalId}=z.object({positionId:z.uuid(),confirmedVersion:z.string().optional(),proposalId:z.uuid().optional()}).strict().parse(req.body);
    const preset=store.preset(z.uuid().parse(req.params.id));
    assertPresetAvailable(preset.id);
    requirePresetConfirmation(preset,confirmedVersion);
    if(preset.environment==='real'||proposalId){
      proposals.consume(proposalId,{kind:'afterSale',presetId:preset.id,positionId,environment:preset.environment,revision:preset.revision??0,updatedAt:preset.updatedAt,config:preset.config});
    }
    res.status(202).json(afterSaleStarts.arm(positionId,preset.id));
  });
  app.post('/api/presets/:id/after-sale/cancel',(req,res)=>res.json(afterSaleStarts.cancel(z.uuid().parse(req.params.id))));
  const activationSchema=z.object({ids:z.array(z.uuid()).min(1).max(500),confirmedReal:z.record(z.uuid(),z.string()).optional(),retryNow:z.literal(true).optional(),maxStartTime:z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/).optional(),strategyReviewId:z.uuid().optional()}).strict();
  const proposals=new ActivationProposals();
  function prepareActivation(body:z.infer<typeof activationSchema>){
    if(body.maxStartTime&&!body.retryNow)throw new Error('La hora máxima solo se aplica a Reintentar ahora');
    const startDeadlineAt=retryDeadline(body.maxStartTime);
    if(body.retryNow&&body.ids.length!==1)throw new Error('Reintentar ahora admite un robot por solicitud');
    const ids=[...new Set(body.ids)];
    const presets=ids.map(id=>store.preset(id));
    let authorization:StrategyAuthorization|undefined;
    if(presets.some(preset=>preset.config.marketStrategy)||body.strategyReviewId){
      const preset=presets[0],family=preset.config.marketStrategy;
      if(presets.length!==1||body.ids.length!==1||!family||body.retryNow||waitsForSale(preset))
        throw new ExecutionConfirmationError('Las estrategias requieren una revisión individual.');
      const engine=runtime.get(preset.environment);
      assertStrategyEnabled(!separatedMode&&engine.strategyMonitor.canActivate(preset.environment,family.kind));
      authorization=strategyAdmission.read(body.strategyReviewId,preset,engine.effectiveStrategyConfig(preset.config),engine.profileKey());
      const current=engine.strategySignal(preset.config);
      if(current?.signal!=='ready'||researchSignature(current.rule)!==researchSignature(authorization.decision.rule))
        throw new ExecutionConfirmationError('Cambió la señal. Actualiza y vuelve a revisar.');
      if(store.liveBots().some(bot=>bot.environment===preset.environment&&engine.visibleBot(bot)&&bot.config.symbol===preset.config.symbol&&isActiveRun(bot))||
        activationQueue.list().some(job=>job.presetId!==preset.id&&job.environment===preset.environment&&job.symbol===preset.config.symbol&&activationPending(job)))
        throw new ExecutionConfirmationError('Ya hay una ejecución o activación pendiente para este par.');
    }
    for(const preset of presets)assertPresetAvailable(preset.id);
    for(const preset of presets){
      const confirmed=body.confirmedReal?.[preset.id];
      requirePresetConfirmation(preset,confirmed);
      if(preset.environment!=='real'&&confirmed!==undefined)throw new ExecutionConfirmationError();
    }
    if(presets.some(preset=>preset.afterSale))throw new Error('Cancela la espera de venta antes de iniciar este robot');
    const activeIds=new Set(store.liveBots().filter(isActiveRun).map(bot=>bot.presetId));
    for(const preset of presets)if(!activationQueue.pending(preset.id)&&(preset.loopEnabled||activeIds.has(preset.id)))throw new Error(`${preset.config.symbol} ya tiene una ejecución o repetición activa; detén el robot antes de otro Play`);
    const startPresets=presets.map(preset=>afterSaleStarts.prepareStart(preset));
    const waitingForSale=startPresets.filter(waitsForSale);
    if(body.retryNow&&waitingForSale.length)throw new Error('Este robot espera una compra manual; usa Play para confirmar la espera');
    for(const preset of waitingForSale)afterSaleStarts.validateSelection(preset);
    const prepared=startPresets.filter(preset=>!waitsForSale(preset)).map(preset=>body.retryNow?prepareImmediateRetry(preset,store.bots(),activationQueue.list()):({...preset,config:executionConfig(preset.config),...(authorization?{strategyAuthorization:authorization}:{})}));
    for(const preset of prepared)if(preset.config.scheduledLocal&&Date.parse(chileToUtc(preset.config.scheduledLocal))<=Date.now())throw new Error(`La hora programada de ${preset.config.symbol} ya pasó hoy en Chile. Ajusta el horario antes de Play.`);
    const waitingIds=new Set(waitingForSale.map(preset=>preset.id));
    const perPreset=new Map([...waitingForSale,...prepared].map(preset=>[preset.id,preset]));
    const rows:ActivationProposal['rows']=presets.map(original=>{
      const preset=perPreset.get(original.id)!;
      return {
        id:preset.id,environment:preset.environment,config:authorization?runtime.get(preset.environment).effectiveStrategyConfig(preset.config):preset.config,updatedAt:original.updatedAt,
        ...(authorization?{strategy:{family:authorization.decision.strategyId,revision:authorization.revision,expiresAt:authorization.expiresAt,
          capital:preset.config.capital,rule:authorization.decision.rule!,evidenceId:authorization.evidenceId,quantity:authorization.quantity}}:{}),
        effectiveStart:waitingIds.has(preset.id)?'afterSale':preset.config.scheduledLocal?'scheduled':'now',
        linkedSaleAlreadyCompleted:waitsForSale(original)&&!waitingIds.has(preset.id)?true:undefined,
      };
    });
    const real=presets.filter(preset=>preset.environment==='real');
    function accountSnapshot(){
      return [store.get('credentials-real'),store.get(STOP_PROFILES_KEY),
        real.map(preset=>store.get(coinProtectionKey('real',preset.config.symbol)))];
    }
    const accountState=JSON.stringify(accountSnapshot());
    return {
      presets,prepared,waitingForSale,startDeadlineAt,real,authorization,
      proposal:{rows,startDeadlineAt,maxStartTime:body.maxStartTime,account:real.length?runtime.profiles().find(profile=>profile.environment==='real')?.apiKey??null:null},
      snapshot:[presets,rows,startDeadlineAt,!!body.retryNow,accountState,authorization],
      validateRemaining(remaining:RobotPreset[]){
        if(JSON.stringify(accountSnapshot())!==accountState)throw new ExecutionConfirmationError();
        for(const preset of remaining){
          if(JSON.stringify(store.preset(preset.id))!==JSON.stringify(preset))throw new ExecutionConfirmationError();
        }
      },
    };
  }
  app.post('/api/activations/prepare',(req,res)=>{
    const plan=prepareActivation(activationSchema.parse(req.body));
    res.json(proposals.issue(plan.proposal,plan.snapshot,plan.authorization?.expiresAt));
  });
  app.post('/api/activations',async(req,res)=>{
    const {proposalId,operationId,...body}=activationSchema.extend({
      proposalId:z.uuid().optional(),operationId:z.uuid().optional(),
    }).parse(req.body);
    diagnosticFields({phase:'activation',...(operationId?{operationId}:{}),...(body.ids.length===1?{presetId:body.ids[0]}:{})});
    if(operationId){
      const existing=operations.replay(operationId,body,proposalId);
      if(existing){res.status(202).json(existing);return;}
      const presets=[...new Set(body.ids)].map(id=>store.preset(id));
      const existingJobs=new Map(presets.flatMap(preset=>{
        const job=activationQueue.pending(preset.id);
        return job?[[preset.id,job] as const]:[];
      }));
      let plan:ReturnType<typeof prepareActivation>|undefined;
      let preflightError:unknown;
      try{
        plan=prepareActivation(body);
        if(plan.real.length||proposalId||plan.authorization)proposals.consume(proposalId,plan.snapshot);
        if(plan.authorization)strategyAdmission.consume(plan.authorization.reviewId);
        activationQueue.reserve(operationId,plan.prepared.filter(preset=>!existingJobs.has(preset.id)).length);
      }catch(error){preflightError=error;}

      let receipt:ActivationReceipt|undefined;
      try{
        receipt=operations.begin(operationId,body,proposalId,presets);
        const reject=(rows:ActivationReceipt['rows'],error:unknown)=>{
          const reason=error instanceof Error?error.message:'No se pudo preparar la activación.';
          operations.write(operationId,rows.map(row=>({...row,state:'rejected',reasonCode:'NOT_ACCEPTED',reason})));
        };
        if(preflightError||!plan)reject(receipt.rows,preflightError);
        else{
          const rows=new Map(receipt.rows.map(row=>[row.presetId,row]));
          const byId=new Map(plan.presets.map(preset=>[preset.id,preset]));
          for(const preset of plan.waitingForSale){
            const row=rows.get(preset.id)!;
            try{
              plan.validateRemaining([byId.get(preset.id)!]);
              await afterSaleStarts.armConfigured(preset.id,byId.get(preset.id)!,{
                activationId:row.activationId,
                write:positionId=>operations.write(operationId,[{...row,state:'waitingSale',positionId}]),
              });
            }catch(error){reject([row],error);}
          }
          const prepared=plan.prepared.filter(preset=>!existingJobs.has(preset.id));
          operations.write(operationId,plan.prepared.flatMap(preset=>{
            const existing=existingJobs.get(preset.id);
            return existing?[{...rows.get(preset.id)!,state:'existing',activationId:existing.id}]:[];
          }));
          if(prepared.length){
            try{
              plan.validateRemaining(prepared.map(preset=>byId.get(preset.id)!));
              activationQueue.enqueue(prepared,plan.startDeadlineAt,undefined,{
                ids:new Map(prepared.map(preset=>[preset.id,rows.get(preset.id)!.activationId])),
                reservation:operationId,
                write:jobs=>operations.write(operationId,jobs.map(job=>{
                  const row=rows.get(job.presetId)!;
                  const strategy=plan.proposal.rows.find(entry=>entry.id===row.presetId)?.strategy;
                  return {...row,activationId:job.id,state:job.id===row.activationId?'queued':'existing',...(strategy?{strategy}:{})};
                })),
              });
            }catch(error){reject(prepared.map(preset=>rows.get(preset.id)!),error);}
          }
        }
      }finally{
        if(receipt)operations.finish(operationId);
        activationQueue.release(operationId);
      }
      res.status(202).json(operations.get(operationId));
      return;
    }
    const plan=prepareActivation(body);
    const {prepared,waitingForSale,startDeadlineAt}=plan;
    if(plan.authorization)throw new ExecutionConfirmationError('La activación de estrategias requiere un recibo de operación.');
    if(plan.real.length||proposalId)proposals.consume(proposalId,plan.snapshot);
    if(body.retryNow)store.event(prepared[0].id,'PRESET_IMMEDIATE_RETRY_REQUESTED');
    for(const preset of waitingForSale){
      const original=plan.presets.find(candidate=>candidate.id===preset.id)!;
      if(plan.real.length)plan.validateRemaining([original]);
      await afterSaleStarts.armConfigured(preset.id,original);
    }
    if(plan.real.length)plan.validateRemaining(plan.presets.filter(preset=>prepared.some(candidate=>candidate.id===preset.id)));
    res.status(202).json(activationQueue.enqueue(prepared,startDeadlineAt));
  });
  app.post('/api/activations/:id/cancel',(req,res)=>{
    const id=z.uuid().parse(req.params.id);
    diagnosticFields({activationId:id,phase:'activation_cancel'});
    const job=activationQueue.list().find(item=>item.id===id);
    if(job)diagnosticFields({presetId:job.presetId,environment:job.environment,symbol:job.symbol});
    res.json(activationQueue.cancel(id));
  });
  app.get('/api/presets/state',(req,res)=>{
    const jobs=activationQueue.list();
    const version=createHash('sha256').update(JSON.stringify([
      dashboardEpoch,store.botRevision(),store.presetRevision(),jobs.filter(activationPending).map(job=>job.presetId)
    ])).digest('hex');
    if(req.query.since===version)return res.json({version});
    res.json({version,presets:presetStateViews(store,jobs,undefined,environment=>runtime.profileFor(environment))});
  });
  app.get('/api/presets',async(req,res)=>{
    const query=z.object({view:z.literal('market').optional(),since:z.string().min(1).max(256).optional()}).strict()
      .refine(q=>q.view!==undefined||q.since===undefined,'since requiere view=market').parse(req.query);
    if(query.view===undefined)return res.json(await presetViews());
    const rows=presetMarketRows(store.presets());
    const version=presetMarketVersion(dashboardEpoch,rows);
    if(query.since===version)return res.json({version});
    res.json({version,presets:rows});
  });
  const queuedPresetIds=()=>new Set(activationQueue.list().filter(activationPending).map(j=>j.presetId));
  const busyPresetIds=()=>new Set(store.presets().filter(p=>operations.busy(p.id)).map(p=>p.id));
  registerPresetRoutes(app,{store,storedConfig,validatePresets,assertPresetAvailable,queuedPresetIds,busyPresetIds,afterSaleStarts,activationQueue,proposals,playPreset,waitsForSale,runtime,trackCancel});
  app.post('/api/bots/preview',async(req,res)=>{const body=z.object({config:configSchema,environment:environmentSchema}).strict().parse(req.body);res.json(await runtime.get(body.environment).preview(executionConfig(body.config)));});
  app.post('/api/bots',async(req,res)=>{const body=z.object({requestId:z.uuid(),config:configSchema,environment:environmentSchema}).strict().parse(req.body);if(body.environment==='real')throw new ExecutionConfirmationError('Para crear y activar un robot real, guarda primero su configuración y confirma desde la tabla de robots.');res.status(201).json(await runtime.exclusive(()=>runtime.get(body.environment).create(executionConfig(body.config),body.requestId)));});
  app.post('/api/bots/:id/cancel',(req,res)=>{
    const id=z.uuid().parse(req.params.id),bot=store.bot(id),engine=runtime.botEngine(id);
    diagnosticFields({presetId:bot.presetId,botId:id,executionId:id,environment:bot.environment,symbol:bot.config.symbol,phase:'cancel'});
    const requested=engine.requestStop(id);
    trackCancel(engine.cancel(id),{botId:id,presetId:bot.presetId,environment:bot.environment,symbol:bot.config.symbol});
    res.status(202).json(requested);
  });
  app.post('/api/bots/:id/reprotect',async(req,res)=>{const id=z.uuid().parse(req.params.id);res.json(await runtime.botEngine(id).reprotect(id));});
  app.post('/api/bots/:id/remove-tracking',async(req,res)=>{
    z.object({acknowledgeLocalRemoval:z.literal(true)}).strict().parse(req.body);
    const id=z.uuid().parse(req.params.id);
    if(!store.trackingRemoved(id)){
      const engine=runtime.botEngine(id);
      await engine.exclusiveBot(id,async()=>removeStoppedTracking(store,id,activationQueue.list()));
      unprotectedSpot.invalidate(engine.gateway);
    }
    res.json({ok:true});
  });
  app.delete('/api/bots/history/cancelled',(req,res)=>{
    const {revision,presetRevision,...filter}=z.object({environment:z.enum(['all','demo','testnet','real']),day:z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),revision:z.number().int().nonnegative().optional(),presetRevision:z.string().optional()}).strict().parse(req.body);
    if((revision!==undefined&&revision!==store.historyRevision())||(presetRevision!==undefined&&presetRevision!==store.presetRevision()))
      return res.status(409).json({code:'HISTORY_CHANGED',error:'Cambió el historial o sus vínculos. Vuelve a revisar la cantidad antes de eliminar.'});
    res.json(deleteCancelledHistory(store,filter,environment=>runtime.profileFor(environment)));
  });
  app.delete('/api/bots/:id/history',(req,res)=>{deleteFinishedHistory(store,z.uuid().parse(req.params.id),environment=>runtime.profileFor(environment));res.json({ok:true});});
  app.get('/api/events',(_req,res)=>res.json(store.events(runtime.profileFor(runtime.environment))));
  app.post('/api/demo/:id/event',async(req,res)=>{const body=z.object({event:z.enum(['partial','filled','sell','price']),price:z.string().optional()}).strict().parse(req.body);const engine=runtime.get('demo');await engine.exclusive(async()=>{if(!(engine.gateway instanceof Demo))throw new Error('Los eventos de prueba solo existen en modo local');const bot=store.bot(z.uuid().parse(req.params.id));if(bot.environment!=='demo'||!store.profileVisible(bot.id,runtime.profileFor('demo')))throw new Error('Robot externo');const id=body.event==='sell'?bot.exitClientId:bot.entryClientId;await engine.gateway.inject(id,body.event,body.price);});await engine.reconcile();res.json({ok:true});});
  app.use('/api',(req,res)=>res.status(404).json({code:'API_NOT_FOUND',error:'Ruta de API no encontrada',requestId:res.getHeader('X-Request-Id'),path:req.path}));
  if(staticDirectory){
    app.use(express.static(staticDirectory));
    app.get('/{*path}',(_req,res)=>res.sendFile(resolve(staticDirectory,'index.html')));
  }
  app.use((error:unknown,req:express.Request,res:express.Response,_next:express.NextFunction)=>{
    diagnostics.log('error','API_ERROR',{method:req.method,path:req.path,environment:req.query.environment??req.body?.environment,botId:req.params.id,config:req.body?.config??req.body?.preset?.config},error);
    const payloadTooLarge=(error as {type?:unknown})?.type==='entity.too.large'||(error as {status?:unknown})?.status===413;
    const status=payloadTooLarge?413:error instanceof OptimizationNotFoundError?404:error instanceof ServiceDrainingError?503:isAdmissionBlockedError(error)?423:isEntryPauseError(error)?423:error instanceof ActionApprovalError?error.status:error instanceof TradingPolicyError?error.status:error instanceof ExecutionConfirmationError||error instanceof ActivationOperationConflict||error instanceof PresetConflictError?409:error instanceof CredentialRotationError?(['PROPOSAL_NOT_FOUND'].includes(error.code)?404:['APPROVAL_REJECTED','APPROVAL_UNAVAILABLE'].includes(error.code)?403:['UID_MISMATCH','STALE_VERSION','ACCOUNT_CHANGED','ACCOUNT_ALREADY_LINKED','PENDING_WORK','REPLACEMENT_REQUIRES_APPROVAL','ACCOUNT_IN_USE'].includes(error.code)?409:400):error instanceof BacktestQueueFullError?429:error instanceof BacktestBudgetError?422:error instanceof z.ZodError?400:marketErrorStatus(error);
    const code=payloadTooLarge?'PAYLOAD_TOO_LARGE':error instanceof OptimizationNotFoundError?error.code:error instanceof ServiceDrainingError?'SERVICE_DRAINING':isAdmissionBlockedError(error)?error.code:isEntryPauseError(error)?'ENTRY_PAUSED':error instanceof ActionApprovalError?error.code:error instanceof TradingPolicyError?error.code:error instanceof ExecutionConfirmationError?'REAL_CONFIRMATION_REQUIRED':error instanceof PresetConflictError?error.code:error instanceof CredentialRotationError?error.code:error instanceof ActivationOperationConflict?'ACTIVATION_CONFLICT':error instanceof BacktestQueueFullError||error instanceof BacktestBudgetError?error.code:error instanceof z.ZodError?'VALIDATION_ERROR':'REQUEST_ERROR';
    res.status(status).json({
      code,
      requestId:res.getHeader('X-Request-Id'),
      error:payloadTooLarge?'El cuerpo de la solicitud supera el límite de 512 KiB. Reduce el tamaño del archivo e inténtalo de nuevo.':error instanceof z.ZodError?error.issues.map(i=>i.path[0]==='presets'&&typeof i.path[1]==='number'?`Fila ${i.path[1]+1} · ${i.path.slice(2).join('.')}: ${i.message}`:i.message).join('\n'):error instanceof Error?error.message:'Error interno',
    });
  });
  return { app, activationQueue, afterSaleStarts, dispose:()=>{admissionSubscription?.(); snapshotJobs.dispose();} };
}
