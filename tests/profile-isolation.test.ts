import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../server/store';
import { Demo } from '../server/demo';
import { Runtime } from '../server/runtime';
import type { Gateway } from '../server/binance';
import type { Credentials } from '../server/security';
import { migrateProfileIdentity, personalAccountFor } from '../server/profile-identity';
import { ProfileDirectoryRegistry } from '../server/profile-directories';
import { createProfileContext } from '../server/profile-context';
import { OptimizationJobs } from '../server/backtest-optimization';
import { OptimizationFiles } from '../server/optimization-files';
import type { OptimizationJob, OptimizationRequest } from '../shared/backtest-optimization';
import { TelegramAlerts, telegramSettingsSchema } from '../server/telegram-alerts';
import { TELEGRAM_SETTINGS_KEY } from '../server/telegram-trades';
import { localApi } from './helpers/local-api';
import type { Bot, Order } from '../shared/types';
import {
  ENGINE_READ_PURPOSE,
  PrivateEngineClient,
  WebProcessBoundary,
  type EngineScope,
} from '../server/worker-access';
import { CachedEngineReader } from '../server/engine-read';

const config={symbol:'BTCUSDT',capitalMode:'amount' as const,capital:50,reservePercent:0,entryTrailingPercent:1,activationMode:'none' as const,activationValue:0,exitMode:'trailing' as const,exitPercent:1,sellPercent:100,partialConfirmed:false};
const fakeVault={
  encrypt:(value:Credentials)=>Buffer.from(JSON.stringify(value)).toString('base64'),
  decrypt:(value:string)=>JSON.parse(Buffer.from(value,'base64').toString()) as Credentials,
  encryptText:(value:string)=>Buffer.from(value).toString('base64'),
  decryptText:(value:string)=>Buffer.from(value,'base64').toString(),
};
function gatewayFactory(store:Store){
  return (credentials:Credentials):Gateway=>{
    const demo=new Demo(store);
    return {
      environment:credentials.environment,streamStatus:'fixture',
      account:demo.account.bind(demo),symbols:demo.symbols.bind(demo),ticker:demo.ticker.bind(demo),
      apiRestrictions:async()=>({enableReading:true,enableSpotAndMarginTrading:true}),
      order:demo.order.bind(demo),fills:demo.fills.bind(demo),cancel:demo.cancel.bind(demo),place:demo.place.bind(demo),
      start:()=>{},stop:()=>{},
    } as Gateway;
  };
}
const completedBot=(id:string,pnl:string):Bot=>({
  id,environment:'real',config,status:'COMPLETED',capitalReserved:'50',entryClientId:'buy-same',exitClientId:'sell-same',
  entrySubmitted:true,exitSubmitted:true,tradingDisabled:true,buyCost:'100',realizedPnl:pnl,realizedPercent:pnl,
  createdAt:'2026-12-10T15:00:00.000Z',updatedAt:'2026-12-10T15:00:00.000Z',finishedAt:'2026-12-10T15:00:00.000Z',
});
const order=(orderId:number,clientOrderId:string,quoteQty:string):Order=>({
  symbol:'BTCUSDT',orderId,clientOrderId,side:'BUY',type:'STOP_LOSS',status:'FILLED',origQty:'1',executedQty:'1',cummulativeQuoteQty:quoteQty,time:Date.parse('2026-12-10T15:00:00.000Z'),
});

test('profile directories and runtime contexts isolate files, stores and duplicate execution identifiers',async()=>{
  const root=await mkdtemp(join(tmpdir(),'spot-profile-isolation-'));
  const registry=new ProfileDirectoryRegistry(root);
  assert.throws(()=>registry.directoryFor('missing'),/no disponible/);
  assert.throws(()=>registry.registerNew('../escape'),/inválido/);
  const dirA=registry.registerNew('profile-a');
  const dirB=registry.registerNew('profile-b');
  assert.notEqual(dirA,dirB);
  assert.ok(dirA.startsWith(root)&&dirB.startsWith(root));
  assert.throws(()=>registry.register('profile-x',join(root,'..','outside')),/perfil/i);

  const contexts=[];
  try{
    for(const [profileId,name,pnl] of [['profile-a','A','10'],['profile-b','B','20']] as const){
      const directory=registry.directoryFor(profileId);
      const context=await createProfileContext({
        profileId,allowedOrigins:['http://127.0.0.1'],
        openStore:()=>{const store=new Store(join(directory,'spot.sqlite'));migrateProfileIdentity(store,{profileName:name});return store;},
        createRuntime:store=>new Runtime(store,fakeVault,gatewayFactory(store)),
        credentialGateway:gatewayFactory(new Store(':memory:')),
        backupDirectory:registry.backupDirectoryFor(profileId),
        historyDirectory:registry.historyDirectoryFor(profileId),
        optimizationDirectory:registry.optimizationDirectoryFor(profileId),
        request:async()=>{throw new Error('external disabled');},
        backgroundTasks:false,
      });
      contexts.push(context);
      const scope=personalAccountFor(context.store.db,'real')!.ledgerScope;
      const botId='00000000-0000-4000-8000-000000000001';
      const bot=completedBot(botId,pnl);
      context.store.attributeBot(bot.id,scope);
      context.store.save(bot,'ROBOT_CREATED');
      context.store.order('real',order(900,'same-client',pnl),scope);
      context.store.fills('real','BTCUSDT',[{id:555,orderId:900,price:'100',qty:'1',quoteQty:pnl,commission:'0',commissionAsset:'USDT',time:1}],scope);
      context.store.confirmBuyReport('real',order(900,'same-client',pnl),scope);
    }
    const [a,b]=contexts;
    assert.notEqual(a.store.db, b.store.db);
    assert.equal(a.store.bot('00000000-0000-4000-8000-000000000001').realizedPnl,'10');
    assert.equal(b.store.bot('00000000-0000-4000-8000-000000000001').realizedPnl,'20');
    const scopeA=personalAccountFor(a.store.db,'real')!.ledgerScope;
    const scopeB=personalAccountFor(b.store.db,'real')!.ledgerScope;
    assert.notEqual(scopeA,scopeB,'duplicate numeric IDs remain in different profile databases');
    assert.equal(a.store.orderFills('real','BTCUSDT',900,scopeA)[0].quoteQty,'10');
    assert.equal(b.store.orderFills('real','BTCUSDT',900,scopeB)[0].quoteQty,'20');
    assert.equal(a.store.buyReport('real','same-client',scopeA)?.cummulativeQuoteQty,'10');
    assert.equal(b.store.buyReport('real','same-client',scopeB)?.cummulativeQuoteQty,'20');
    assert.equal(await stat(join(dirA,'spot.sqlite')).then(()=>true),true);
    assert.equal(await stat(join(dirB,'spot.sqlite')).then(()=>true),true);
  }finally{
    for(const context of contexts){await context.stop();context.close();}
    await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  }
});

test('optimization files and jobs stay inside their profile directory and unknown IDs reveal no owner',async()=>{
  const root=await mkdtemp(join(tmpdir(),'spot-optimization-isolation-'));
  const request:OptimizationRequest={config:{...config,symbol:'FILEOPTUSDT'},dateFrom:'2026-10-01',dateTo:'2026-10-03',startTime:'10:30:00',endTime:'10:30:06',includeWeekends:true,variations:{exitPercent:[1,2]},exitModes:['trailing'],costPerSidePercent:.1,validationPercent:0,minCompletedTrades:0,criterion:'profit'};
  const prices=[100,101,102,101,100,101];
  const history:typeof fetch=async input=>{const start=Number(new URL(String(input)).searchParams.get('startTime'));return Response.json(prices.map((p,i)=>[start+i*1000,String(p),String(p),String(p),String(p),'1',start+i*1000+999]));};
  async function waitFor(jobs:OptimizationJobs,id:string){
    const deadline=Date.now()+20_000;
    while(Date.now()<deadline){const job=jobs.get(id);if(!['queued','running'].includes(job.status))return job;await new Promise(resolve=>setTimeout(resolve,10));}
    throw new Error('fixture did not finish');
  }
  const dirA=join(root,'a'),dirB=join(root,'b');
  const jobsA=new OptimizationJobs(history,undefined,undefined,dirA),jobsB=new OptimizationJobs(history,undefined,undefined,dirB);
  try{
    const {mkdir}=await import('node:fs/promises');
    await mkdir(dirA,{recursive:true});await mkdir(dirB,{recursive:true});
    const jobA=await waitFor(jobsA,jobsA.create({...request,exportOnly:true,config:{...request.config,symbol:'FILEAAUSDT'}}).id);
    const jobB=await waitFor(jobsB,jobsB.create({...request,exportOnly:true,config:{...request.config,symbol:'FILEBBUSDT'}}).id);
    assert.equal(jobA.status,'completed',jobA.error);assert.equal(jobB.status,'completed',jobB.error);
    const fileA=jobsA.file(jobA.id,'guide'),fileB=jobsB.file(jobB.id,'guide');
    assert.ok(fileA.path.startsWith(dirA));assert.ok(fileB.path.startsWith(dirB));
    assert.throws(()=>jobsA.get(jobB.id),/Búsqueda no encontrada/);
    assert.throws(()=>jobsA.cancel(jobB.id),/Búsqueda no encontrada/);
    assert.throws(()=>jobsA.file(jobB.id,'guide'),/no están disponibles/);
    assert.throws(()=>jobsA.file('00000000-0000-4000-8000-000000000000','guide'),/no están disponibles/);

    // Orphan cleanup is bounded to the profile directory and leaves the other profile untouched.
    const orphanA=join(dirA,`${'spot-optimization-'}orphan-a`);
    const orphanB=join(dirB,`${'spot-optimization-'}orphan-b`);
    await (await import('node:fs/promises')).mkdir(orphanA,{recursive:true});
    await (await import('node:fs/promises')).mkdir(orphanB,{recursive:true});
    const marker=(name:string)=>({version:1,directory:name,owner:randomUUID(),files:[]});
    const {writeFile}=await import('node:fs/promises');
    await writeFile(join(orphanA,'.spot-optimization-owner'),JSON.stringify(marker('spot-optimization-orphan-a')));
    await writeFile(join(orphanB,'.spot-optimization-owner'),JSON.stringify(marker('spot-optimization-orphan-b')));
    await OptimizationFiles.cleanupOrphans(dirA,{maxAgeMs:0,now:()=>Date.now()+10_000});
    const remainingA=await readdir(dirA),remainingB=await readdir(dirB);
    assert.equal(remainingA.some(name=>name.includes('orphan-a')),false);
    assert.equal(remainingB.some(name=>name.includes('orphan-b')),true);
    assert.equal(await stat(fileB.path).then(()=>true),true);
  }finally{
    await jobsA.stop().catch(()=>{});await jobsB.stop().catch(()=>{});
    await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  }
});

test('Telegram destination versions, masked chat views, pairing challenges and outcome scopes stay per profile',async()=>{
  const stores:Store[]=[];const alertsList:TelegramAlerts[]=[];
  const token='123456789:'+'x'.repeat(35);
  const configuredChatId='-1001234';
  const input=telegramSettingsSchema.parse({stepPercent:3,chatId:configuredChatId,token});
  try{
    const fixture=(profileName:string)=>{
      const store=new Store(':memory:');stores.push(store);
      migrateProfileIdentity(store,{profileName});
      const scope=personalAccountFor(store.db,'real')!.ledgerScope;
      const gateway:Gateway={environment:'real',manualPnlScope:scope,streamStatus:'fixture',
        account:async()=>({canTrade:true,balances:[]}),prices:async()=>[],tradeHistory:async()=>({trades:[],complete:true}),
        symbols:async()=>[],ticker:async()=>'1',order:async()=>undefined,place:async()=>{throw new Error('no');},cancel:async()=>{throw new Error('no');},fills:async()=>[],start:()=>{},stop:()=>{}};
      const messages:Array<{chatId:string;text:string}>=[];
      let now=Date.now();
      const request:typeof fetch=async (url,options)=>{
        const body=JSON.parse(String(options?.body)) as {chat_id:string;text:string};
        const chatId=String(url).split('/bot')[1]?.split('/')[0] ?? '';
        void chatId;
        messages.push({chatId:body.chat_id,text:body.text});
        return Response.json({ok:true});
      };
      const vault={encryptText:(text:string)=>Buffer.from(text).toString('base64'),decryptText:(text:string)=>Buffer.from(text,'base64').toString()};
      let stored:unknown;
      const memoryStore={
        get:(key:string)=>{const value=store.get(key);if(value!==undefined)return value;if(key===TELEGRAM_SETTINGS_KEY)return stored;return undefined;},
        set:(key:string,value:unknown)=>{if(key===TELEGRAM_SETTINGS_KEY)stored=structuredClone(value);store.set(key,value);},
        remove:(key:string)=>{if(key===TELEGRAM_SETTINGS_KEY)stored=undefined;store.remove(key);},
        liveBots:()=>[],telegramTrades:store.telegramTrades,
      };
      void memoryStore;
      const alerts=new TelegramAlerts(store as never,vault,()=>gateway,()=>true,request,{snapshot:()=>({at:new Date(now).toISOString(),rows:[],pending:false,paused:false,unverified:0})} as never,()=>now);
      alertsList.push(alerts);
      return {store,scope,gateway,alerts,messages,advance:(ms:number)=>{now+=ms;},vault};
    };
    const a=fixture('A'),b=fixture('B');
    const savedA=a.alerts.save(input),savedB=b.alerts.save(input);
    assert.equal(savedA.configured,true);assert.equal(savedB.configured,true);
    for(const saved of [savedA,savedB]){
      const json=JSON.stringify(saved);
      assert.equal(json.includes(configuredChatId),false,'full Chat ID never returns to the client');
      assert.equal(json.includes(token),false,'bot token never returns to the client');
      assert.ok(saved.chatId.startsWith('••••'));
    }
    assert.equal(JSON.stringify(a.store.get(TELEGRAM_SETTINGS_KEY)).includes(token),false,'destination is stored encrypted');
    // Saving with the masked label and a new step keeps the original chat.
    const kept=a.alerts.save({...input,chatId:savedA.chatId,stepPercent:4,token:undefined as never});
    assert.equal(kept.stepPercent,4);assert.ok(kept.destinationVersion);

    // Same numeric order id in both profiles produces isolated pending rows and outcomes.
    const ago=Date.now()-60_000;
    const trade:Order={symbol:'ETHUSDT',orderId:77,clientOrderId:'same-order',side:'SELL',type:'MARKET',status:'FILLED',origQty:'1',executedQty:'1',cummulativeQuoteQty:'100',time:ago};
    a.store.telegramTrades.record(a.scope,trade);b.store.telegramTrades.record(b.scope,trade);
    assert.equal(a.store.telegramTrades.pending(a.scope,ago-1000).length,1);
    assert.equal(b.store.telegramTrades.pending(b.scope,ago-1000).length,1);
    assert.equal(a.store.telegramTrades.pending(b.scope,ago-1000).length,0,'other profile scope has no pending rows here');
    assert.equal(a.store.telegramTrades.report(a.scope).total,0);
    // Changing destination makes old pending trades skippable instead of sending them to the new chat.
    a.alerts.save({...input,chatId:'-1009999',token});
    const before=a.messages.length;
    a.advance(61_000);
    await a.alerts.tick();
    assert.equal(a.messages.length,before,'old pending trade is not sent to the new destination');
    const reportA=a.store.telegramTrades.report(a.scope);
    assert.equal(reportA.last?.status,'skipped');
    assert.equal(reportA.last?.reason,'destination-changed');
    assert.equal(b.store.telegramTrades.pending(b.scope,ago-1000).length,1,'profile B pending work is untouched');

    // Pairing challenge expires, limits attempts and activates the new destination only with the code.
    const pair=await b.alerts.requestPairing({token,chatId:'-1008888'});
    const codeMessage=b.messages.at(-1)!;
    const code=/(\d{6})/.exec(codeMessage.text)?.[1];
    assert.ok(code,'pairing challenge sends a six digit code');
    b.advance(5*60_000+1);
    assert.throws(()=>b.alerts.confirmPairing(pair.pairingId,code!),/venció/);
    const second=await b.alerts.requestPairing({token,chatId:'-1008888'});
    const secondCode=/(\d{6})/.exec(b.messages.at(-1)!.text)![1];
    for(let attempt=0;attempt<3;attempt++)assert.throws(()=>b.alerts.confirmPairing(second.pairingId,secondCode==='000000'?'999999':'000000'),/incorrecto/);
    assert.throws(()=>b.alerts.confirmPairing(second.pairingId,secondCode),/no existe|utilizado|intentos/i);
    const third=await b.alerts.requestPairing({token,chatId:'-1008888'});
    const thirdCode=/(\d{6})/.exec(b.messages.at(-1)!.text)![1];
    const paired=b.alerts.confirmPairing(third.pairingId,thirdCode,4);
    assert.equal(paired.configured,true);assert.equal(paired.stepPercent,4);
    assert.equal(JSON.stringify(paired).includes('-1008888'),false);
    assert.equal(b.messages.filter(message=>message.chatId==='-1008888').length>=2,true);
  }finally{
    for(const store of stores)store.close();
  }
});

test('simultaneous profile processes keep the same operation identifiers isolated in their own databases',async()=>{
  const root=await mkdtemp(join(tmpdir(),'spot-profile-processes-'));
  const waitFor=async(path:string)=>{const deadline=Date.now()+10_000;while(Date.now()<deadline){try{await access(path);return;}catch{}await new Promise(resolve=>setTimeout(resolve,10));}throw new Error(`fixture timeout: ${path}`);};
  const run=(args:string[])=>new Promise<{code:number|null;stdout:string;stderr:string}>((resolveProcess,rejectProcess)=>{
    const child=spawn(process.execPath,['--import','tsx','tests/helpers/profile-process-worker.ts',...args],{cwd:process.cwd(),windowsHide:true,stdio:['ignore','pipe','pipe']});
    let stdout='',stderr='';child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
    child.stdout.on('data',chunk=>{stdout+=chunk;});child.stderr.on('data',chunk=>{stderr+=chunk;});
    child.once('error',rejectProcess);
    child.once('close',code=>resolveProcess({code,stdout,stderr}));
  });
  try{
    const botId='00000000-0000-4000-8000-000000000001';
    const startFile=join(root,'start');
    const jobs=[
      {profileId:'profile-a',name:'A',pnl:'10'},
      {profileId:'profile-b',name:'B',pnl:'20'},
    ].map(job=>{
      const directory=join(root,job.profileId);
      const readyFile=join(root,`${job.profileId}.ready`);
      return {job,directory,readyFile,promise:run([directory,job.profileId,job.name,botId,job.pnl,readyFile,startFile])};
    });
    await Promise.all(jobs.map(item=>waitFor(item.readyFile)));
    await writeFile(startFile,'go','utf8');
    const results=await Promise.all(jobs.map(item=>item.promise));
    for(const result of results)assert.equal(result.code,0,result.stderr);
    const parsed=results.map(result=>JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1)!) as {profileId:string;scope:string;botPnl:string;fillQuoteQty:string;reportQuoteQty:string;totalBots:number});
    const a=parsed.find(item=>item.profileId==='profile-a')!,b=parsed.find(item=>item.profileId==='profile-b')!;
    assert.equal(a.botPnl,'10');assert.equal(b.botPnl,'20');
    assert.equal(a.fillQuoteQty,'10');assert.equal(b.fillQuoteQty,'20');
    assert.equal(a.reportQuoteQty,'10');assert.equal(b.reportQuoteQty,'20');
    assert.notEqual(a.scope,b.scope);
    assert.equal(a.totalBots,1);assert.equal(b.totalBots,1);
    assert.equal(await stat(join(root,'profile-a','spot.sqlite')).then(()=>true),true);
    assert.equal(await stat(join(root,'profile-b','spot.sqlite')).then(()=>true),true);
  }finally{
    await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  }
});

test('session exposes an opaque profile context and rejects stale context versions on mutations',async()=>{
  const api=await localApi();
  try{
    const session=await api.call('/session');
    assert.ok(session.body.profileId);assert.ok(session.body.contextVersion);
    const auth={cookie:session.cookie!,'x-csrf-token':session.body.csrf};
    const stale=await api.call('/environment','POST',{environment:'demo'},{...auth,'x-spot-context':'stale-context'});
    assert.equal(stale.status,409);
    assert.equal(stale.body.code,'PROFILE_CONTEXT_CHANGED');
    const fresh=await api.call('/environment','POST',{environment:'demo'},{...auth,'x-spot-context':session.body.contextVersion});
    assert.equal(fresh.status,200);
  }finally{await api.close();}
});

test('two profiles answer the same history and coin-stats query with their own data',async()=>{
  const apis=[await localApi(),await localApi()];
  try{
    const botId='00000000-0000-4000-8000-000000000001';
    const nets=['10','20'];
    for(const [index,api] of apis.entries()){
      api.store.save({...completedBot(botId,nets[index]!),environment:'demo'});
    }
    const results=[];
    for(const api of apis){
      const session=await api.call('/session');
      const auth={cookie:session.cookie!,'x-csrf-token':session.body.csrf};
      const history=await api.call('/history?environment=demo&result=completed','GET',undefined,auth);
      const stats=await api.call('/coin-stats?environment=demo&symbol=BTCUSDT&from=2026-12-10&to=2026-12-10','GET',undefined,auth);
      const symbols=await api.call('/coin-symbols?environment=demo','GET',undefined,auth);
      const daily=await api.call('/daily-pnl/robots?environment=demo&day=2026-12-10','GET',undefined,auth);
      results.push({history,stats,symbols,daily});
    }
    for(const [index,result] of results.entries()){
      assert.equal(result.history.status,200);
      assert.equal(result.history.body.overview.total.net,Number(nets[index]));
      assert.equal(result.stats.status,200);
      assert.equal(result.stats.body.count,1);
      assert.equal(result.stats.body.summary.net,Number(nets[index]));
      assert.deepEqual(result.symbols.body,['BTCUSDT']);
      assert.equal(result.daily.body.robot.net,Number(nets[index]));
    }
    assert.equal(results[0]!.history.body.groups[0].bots[0].realizedPnl,'10');
    assert.equal(results[1]!.history.body.groups[0].bots[0].realizedPnl,'20');
  }finally{
    for(const api of apis)await api.close();
  }
});

test('M45 same bot id in two profiles: rotation during read discards the late answer and the web boundary cannot open the operational directory', async () => {
  const root = await mkdtemp(join(tmpdir(), 'spot-m45-profile-read-'));
  const botId = '00000000-0000-4000-8000-000000000001';
  const bot = (price: string): Bot => ({
    id: botId, environment: 'demo',
    config: { ...config, stopProtection: {} as Bot['config']['stopProtection'] },
    status: 'MONITORING_ONLY', capitalReserved: '50', entryClientId: 'buy', exitClientId: 'sell',
    entrySubmitted: true, exitSubmitted: true, tradingDisabled: true, manualPosition: true,
    buyCost: '100', sellableQty: '1', averageBuyPrice: '100', price,
    createdAt: '2026-12-27T11:00:00.000Z', updatedAt: '2026-12-27T11:00:00.000Z',
  } as Bot);
  const positionView = (b: Bot) => ({
    id: b.id, environment: 'demo', config: { symbol: 'BTCUSDT' }, status: b.status,
    createdAt: b.createdAt, updatedAt: b.updatedAt, price: b.price, buyCost: b.buyCost,
  });
  // Fake transports per profile: each echoes only its own installation's bot,
  // and profile A's next answer can be held until after a credential rotation.
  let releaseLate: (() => void) | undefined;
  let latePrice = '999';
  const fakeTransport = (profileName: string, price: () => string) => async (raw: string) => {
    const envelope = JSON.parse(raw) as { id: string; command: { correlationId: string; scope: EngineScope; actor: { userId: string } } };
    if (profileName === 'profile-a' && releaseLate) await new Promise<void>(resolveGate => { releaseLate = resolveGate; });
    return JSON.stringify({
      id: envelope.id, ok: true,
      result: {
        correlationId: envelope.command.correlationId, purpose: ENGINE_READ_PURPOSE.positions,
        scope: envelope.command.scope, actorUserId: envelope.command.actor.userId,
        generatedAt: '2026-12-27T12:00:00.000Z',
        positions: [positionView(bot(price()))], nextCursor: null, total: 1,
      },
    });
  };
  const scopeFor = (profileId: string, credentialVersion: number): EngineScope =>
    ({ profileId, environment: 'demo', accountId: `account-${profileId}`, credentialVersion });
  try {
    const boundary = new WebProcessBoundary({ dataDirectory: join(root, 'profile-a'), staticDirectory: join(root, 'dist') });
    assert.throws(() => boundary.assertCanOpen(join(root, 'profile-a', 'spot.sqlite'), 'read'), /no puede abrir/);
    assert.throws(() => boundary.assertCanOpen(join(root, 'profile-a', 'master-keys.json'), 'read'), /no puede abrir/);
    assert.doesNotThrow(() => boundary.assertCanOpen(join(root, 'dist', 'index.html'), 'read'));

    let currentA = scopeFor('profile-a', 3);
    const readerA = new CachedEngineReader(
      new PrivateEngineClient({ secret: 'engine-secret-profile-a-0123456', transport: fakeTransport('profile-a', () => latePrice) }),
      () => currentA,
    );
    const readerB = new CachedEngineReader(
      new PrivateEngineClient({ secret: 'engine-secret-profile-b-0123456', transport: fakeTransport('profile-b', () => '202') }),
      () => scopeFor('profile-b', 1),
    );
    const actor = { userId: 'owner', verified: true as const };
    latePrice = '101';
    const firstA = await readerA.readPositions({ actor });
    assert.equal(firstA.data.positions[0].price, '101');
    const readB = await readerB.readPositions({ actor });
    assert.equal(readB.data.positions[0].price, '202', 'same bot id, own profile data');

    // Rotate A's credential while its next read is in flight; the late answer
    // (price 999, old version) must be discarded in favour of the cached one.
    latePrice = '999';
    const pendingGate = new Promise<void>(resolveGate => { releaseLate = resolveGate; });
    void pendingGate;
    const pending = readerA.readPositions({ actor });
    currentA = scopeFor('profile-a', 4);
    releaseLate!();
    const rotated = await pending;
    assert.equal(rotated.stale, true);
    assert.equal(rotated.data.scope.credentialVersion, 3);
    assert.equal(rotated.data.positions[0].price, '101', 'late rotated answer discarded');
    assert.equal(rotated.fetchedAt, firstA.fetchedAt);

    // Channel disconnected afterwards: previous data with its time, no closure claim.
    const readerDown = new CachedEngineReader(
      new PrivateEngineClient({ secret: 'engine-secret-profile-b-0123456', transport: async () => { throw new Error('ipc closed'); } }),
      () => scopeFor('profile-b', 1),
    );
    await assert.rejects(() => readerDown.readPositions({ actor }), /Motor no disponible/);
    const stillB = await readerB.readPositions({ actor });
    assert.equal(stillB.stale, false, 'profile B keeps answering fresh after A rotated and a channel died');
    assert.equal(stillB.data.positions[0].price, '202');
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
