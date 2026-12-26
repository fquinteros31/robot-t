import { chromium, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const server=createServer(async(req,res)=>{
  const path=new URL(req.url,'http://127.0.0.1').pathname;
  const file=path==='/'?'/index.html':/^\/assets\/[\w.-]+\.(js|css)$/.test(path)?path:undefined;
  if(!file){res.writeHead(404).end();return;}
  const type=file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html';
  try{const body=await readFile(new URL('../dist'+file,import.meta.url));res.writeHead(200,{'Content-Type':type}).end(body);}
  catch{res.writeHead(404).end();}
});
await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
let browser;
try{
  browser=await chromium.launch({headless:true,channel:'msedge'});
  const page=await browser.newPage(),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.clock.setFixedTime(new Date('2026-12-02T15:00:00Z'));
  await page.route('**/api/**',async route=>{
    const url=new URL(route.request().url());
    let data=[];
    if(url.pathname==='/api/session')data={csrf:'fixture'};
    else if(url.pathname==='/api/settings')data={environment:'demo',profiles:[],availableModes:{demo:true,testnet:false,real:false}};
    else if(url.pathname==='/api/dashboard')data={environment:'demo',available:'1000',usdtTotal:'1000',usdtLocked:'0',reserved:'0',invested:'0',openPnl:'0',openPnlPercent:'0',utilization:0,bots:[]};
    else if(url.pathname==='/api/presets/state')data={presets:[]};
    else if(url.pathname==='/api/bstocks'){
      const days=Number(url.searchParams.get('days')),from=url.searchParams.get('from'),to=url.searchParams.get('to');
      const future=(to??from)>'2026-12-02T12:00',lowPending=days===14;
      const stats={at:'2026-12-02T15:00:00Z',price:105,low:lowPending?undefined:98,probability:61,retorno_1d:5,retorno_3d:7,volume:1234};
      const comparison=from&&!future?{fromAt:from,toAt:to??'2026-12-02T12:00',fromPrice:100,toPrice:105,returnPercent:5,lowDistance:7,peakRise:4,retracement:50}:undefined;
      const session={fromPrice:100,toPrice:103,returnPercent:3,lowDistance:6,peakRise:5,retracement:60};
      data={rows:[{symbol:'TSLABUSDT',name:'Tesla',status:'TRADING'}],opening:'10:29',metrics:{TSLABUSDT:{stats,session,lowPending,comparison,comparisonPending:false}}};
    }
    await route.fulfill({json:data});
  });
  const open=()=>page.getByRole('button',{name:'bStocks',exact:true}).click();
  const apply=()=>page.getByRole('button',{name:'Aplicar',exact:true}).click();
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await open();
  const row=page.locator('.bstocks-table tbody tr').first(),comparison=row.locator('.bstock-comparison');
  const days=page.getByLabel('Días para el mínimo'),day=page.getByLabel('Día (Chile)'),start=page.getByLabel('Desde',{exact:true});
  const probability=row.locator('.bstock-probability');
  const threshold=page.getByLabel('Subida mínima para retroceso (%)');
  const sessionRetracement=row.locator('.bstock-session-retracement'),intervalRetracement=row.locator('.bstock-interval-retracement');
  const intervalLow=row.locator('.bstock-interval-low');
  await expect(row.getByRole('link',{name:/TSLABUSDT/})).toHaveAttribute('href',/binance\.com\/es\/trade\/TSLAB_USDT/);
  await expect(page.getByRole('checkbox',{name:'Comparar un intervalo'})).toHaveCount(0);
  await expect(day).toHaveValue('2026-12-02');
  await expect(start).toHaveValue('10:30');
  await expect(page.getByText('Horario de sesión (Chile) 10:29–18:00 · lunes a viernes')).toBeVisible();
  await expect(comparison).toContainText('+5.00%');
  for(const title of ['Retorno 1 día','Retorno 3 días','Al mínimo de sesión','Al mínimo del intervalo'])await expect(page.getByRole('columnheader',{name:'Ordenar por '+title,exact:true})).toBeVisible();
  for(const title of ['Mínimo USDT','Mínimo histórico USDT','Máximo histórico USDT'])await expect(page.getByRole('button',{name:'Ordenar por '+title,exact:true})).toHaveCount(0);
  await expect(threshold).toHaveValue('3');
  await expect(sessionRetracement).toContainText('60.00%');
  await expect(intervalRetracement).toContainText('50.00%');
  await expect(intervalLow).toHaveText('+7.00%');
  await threshold.fill('4');
  await apply();
  await expect(sessionRetracement).toContainText('60.00%');
  await expect(intervalRetracement).toHaveText('—');

  await days.fill('14');
  await start.fill('13:45');
  await apply();
  await expect(probability).toContainText('61%');
  await expect(row).toContainText('Calculando mínimo');
  await expect(comparison).toHaveText('—');
  await expect(intervalLow).toHaveText('—');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await day.fill('2026-12-01');
  await apply();
  await expect(comparison).toContainText('+5.00%');

  const reloadRequest=page.waitForRequest(request=>{
    const url=new URL(request.url());
    return url.pathname==='/api/bstocks'&&url.searchParams.get('days')==='14'&&url.searchParams.get('from')==='2026-12-02T13:45';
  });
  await page.reload();
  await open();
  await reloadRequest;
  await expect(day).toHaveValue('2026-12-02');
  await expect(days).toHaveValue('14');
  await expect(start).toHaveValue('13:45');
  await expect(threshold).toHaveValue('4');
  await expect(probability).toContainText('61%');
  await expect(comparison).toHaveText('—');
  expect(errors).toEqual([]);
  console.log('bStocks conserva las estadísticas y los filtros aplicados al recargar.');
}finally{
  await browser?.close();
  server.close();
}
