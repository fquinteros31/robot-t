import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const browser=await chromium.launch({channel:'chrome',headless:true});
try{
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[],requests=[];let jobs=[],releaseFirst;
  const presets=['BTCUSDT','ETHUSDT','SOLUSDT'].map((symbol,index)=>({id:randomUUID(),sortOrder:index+1,environment:'demo',changes:{},config:{symbol,capitalMode:'amount',capital:50,reservePercent:2,entryTrailingPercent:2,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false}}));
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/**',async route=>{
    const path=new URL(route.request().url()).pathname,method=route.request().method();let data=[];
    if(path==='/api/activations'&&method==='POST'){
      const ids=route.request().postDataJSON().ids;requests.push(ids);
      const accepted=ids.map(id=>{const p=presets.find(p=>p.id===id);return {id:randomUUID(),presetId:id,symbol:p.config.symbol,environment:'demo',status:jobs.length?'queued':'running',createdAt:new Date().toISOString()};});jobs.push(...accepted);
      if(requests.length===1)await new Promise(resolve=>{releaseFirst=resolve;});
      return route.fulfill({status:202,json:accepted});
    }
    if(path.startsWith('/api/activations/')&&method==='POST'){
      const job=jobs.find(j=>j.id===path.split('/')[3]);assert.equal(job.status,'queued');job.status='cancelled';job.finishedAt=new Date().toISOString();return route.fulfill({json:job});
    }
    if(method!=='GET')assert.fail(`Unexpected mutation: ${method} ${path}`);
    if(path==='/api/activations')data=jobs;
    else if(path==='/api/presets')data=presets;
    else if(path==='/api/settings')data={environment:'demo',availableModes:{demo:true},profiles:[]};
    else if(path==='/api/dashboard')data={environment:'demo',connected:true,stream:'Demo',usdtTotal:'1000',usdtLocked:'0',reserved:'0',invested:'0',available:'1000',openPnl:'0',openPnlPercent:'0',utilization:0,bots:[]};
    else if(path.startsWith('/api/portfolio'))data={environment:'demo',updatedAt:new Date().toISOString(),holdings:[],valuedTotal:'0',unpricedAssets:0,knownCostValue:'0',knownCostPnl:'0',costedAssets:0};
    return route.fulfill({json:data});
  });
  await page.goto(process.env.QA_URL??'http://127.0.0.1:3012',{waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Robots',exact:true}).click();
  const row=symbol=>page.locator('tr').filter({has:page.getByRole('rowheader').filter({hasText:symbol})});
  await row('BTCUSDT').getByRole('button',{name:'▶ Play',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('.activation-queue'));
  assert.equal(await row('ETHUSDT').getByRole('button',{name:'▶ Play',exact:true}).isEnabled(),true);
  assert.equal(await row('ETHUSDT').getByRole('button',{name:'Configurar',exact:true}).isEnabled(),true);
  // The first POST is still waiting: another Play and navigation remain usable.
  await row('ETHUSDT').getByRole('button',{name:'▶ Play',exact:true}).click();
  await row('ETHUSDT').getByRole('button',{name:'Cancelar cola',exact:true}).waitFor();assert.equal(requests.length,2);
  await page.getByRole('button',{name:/Programados/}).click();await page.getByRole('button',{name:/Ahora/}).click();
  releaseFirst();await row('BTCUSDT').getByRole('button',{name:'Activando…',exact:true}).waitFor();
  await row('SOLUSDT').getByRole('button',{name:'▶ Play',exact:true}).click();await row('SOLUSDT').getByRole('button',{name:'Cancelar cola',exact:true}).waitFor();
  assert.equal(requests.length,3);assert.equal(requests.flat().filter(id=>id===presets[0].id).length,1);
  await row('ETHUSDT').getByRole('button',{name:'Cancelar cola',exact:true}).click();await row('ETHUSDT').getByRole('button',{name:'▶ Play',exact:true}).waitFor();
  assert.equal(jobs.find(j=>j.symbol==='ETHUSDT').status,'cancelled');
  jobs[0].status='failed';jobs[0].error='Binance no respondió';jobs[0].finishedAt=new Date().toISOString();jobs[2].status='running';
  await page.getByRole('region',{name:'Cola de activaciones'}).getByText('Binance no respondió').waitFor({timeout:10_000});
  assert.equal(await row('ETHUSDT').getByRole('button',{name:'▶ Play',exact:true}).isEnabled(),true);assert.deepEqual(errors,[]);
  console.log('PASS: concurrent Play, navigation, per-row state, queue cancellation and visible failure without blocking.');
}finally{await browser.close();}
