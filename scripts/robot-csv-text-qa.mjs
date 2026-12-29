import { expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { robotExamplesCsv, configurationGuideMarkdown } from '../shared/robot-guide.ts';
import { importPresetsCsv } from '../shared/robot-csv.ts';
import { buildCsvImportBody, estimateJsonBytes, MAX_CSV_IMPORT_BYTES, MAX_CSV_IMPORT_ROWS } from '../shared/preset-import.ts';
import { captureQaFailure, installQaExternalGuard, launchQaBrowser, startQaStaticServer } from './qa-server.mjs';

// Isolated: ephemeral loopback static build (QA_DIST) + mocked API; no QA_URL, real service or fixed ports.
const server=await startQaStaticServer();
let browser,pageForFailure;
try{
  browser=await launchQaBrowser();
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[],imports=[],rejected=[];
  pageForFailure=page;
  await installQaExternalGuard(page,server.url,rejected,{allowHosts:['fonts.googleapis.com','fonts.gstatic.com']});
  page.setDefaultTimeout(10_000);
  await page.addInitScript(()=>{window.__copiedText=null;Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.__copiedText=text;}}});});
  let rejectImport=false,conflictImport=false,previewConflict=false,previewHits=0;
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/api/**',async route=>{
    const path=new URL(route.request().url()).pathname;
    let data=[];
    if(path==='/api/session')data={csrf:'qa'};
    else if(path==='/api/emergency')data={paused:false,openEntries:0,queuedActivations:0};
    else if(path==='/api/daily-pnl/robots')data={robot:{net:'0',cost:'0',completed:0,wins:0,losing:0,flat:0,missing:0,unverifiedFees:0},tramos:{net:'0',cost:'0',completed:0},observed:{net:'0',cost:'0',completed:0}};
    else if(path==='/api/settings')data={environment:'demo',profiles:[],availableModes:{demo:true,testnet:false,real:false}};
    else if(path==='/api/dashboard')data={environment:'demo',stream:'Demo',usdtTotal:'1000',bots:[]};
    else if(path.includes('/portfolio'))data={environment:'demo',holdings:[]};
    else if(path==='/api/presets/state')data={version:'qa-1',presets:[]};
    else if(path==='/api/presets')data=[];
    else if(path==='/api/activations'||path==='/api/activation-operations')data=[];
    else if(path==='/api/stop-protection/activity')data={entries:[],stepPercent:2};
    else if(path==='/api/stop-protection/positions')data=[];
    else if(path==='/api/stop-protection/unprotected')data={rows:[],pending:false,paused:false};
    else if(path==='/api/stop-protection/history')data={entries:[],count:0,coverage:{truncated:false}};
    else if(path==='/api/daily-pnl/manual')data=null;
    else if(path==='/api/public-ip')data={ip:'127.0.0.1',checkedAt:Date.now()};
    else if(path==='/api/presets/import/preview'){
      previewHits++;
      const body=route.request().postDataJSON();
      const previewRows=body.presets.map((preset,index)=>{
        const row={
          rowNumber:index+2,identity:preset.config.symbol,symbol:preset.config.symbol,environment:preset.environment,
          existingId:index===0?'11111111-1111-4111-8111-111111111111':undefined,
          existingRevision:index===0?3:undefined,
          action:index===0?'update':'create',changes:[],conflicts:[],warnings:[],
        };
        if(previewConflict&&index===1)return {...row,action:'conflict',existingEnvironment:'real',conflicts:['Conflicto de cuenta: el robot existente está en real y el CSV indica demo.']};
        if(previewConflict&&index===2)return {...row,warnings:['Aviso de prueba']};
        return row;
      });
      data={
        rows:previewRows,
        created:previewRows.filter(row=>row.action==='create').length,updated:previewRows.filter(row=>row.action==='update').length,conflicts:previewRows.filter(row=>row.action==='conflict').length,jsonBytes:0,limitsExceeded:[],
      };
    }
    else if(path==='/api/presets/import'){
      const body=route.request().postDataJSON();
      imports.push(body);
      if(conflictImport){await route.fulfill({status:409,json:{code:'PRESET_CONFLICT',error:'La configuración cambió durante la validación.'}});return;}
      if(rejectImport){await route.fulfill({status:400,json:{error:'Fila 2: monto no permitido'}});return;}
      data={created:Math.max(0,body.presets.length-1),updated:1,total:body.presets.length,deferred:['SOLUSDT','ETHUSDT'],validationDeferred:true};
    }
    await route.fulfill({json:data});
  });
  await page.goto(server.url,{waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Robots',exact:true}).click();
  const open=page.getByRole('button',{name:'Importar robot desde texto',exact:true});
  await open.click();
  const dialog=page.getByRole('dialog'),text=dialog.getByLabel('Texto CSV con títulos');
  const previewBtn=()=>dialog.getByRole('button',{name:'Previsualizar CSV',exact:true});
  const confirmBtn=()=>dialog.getByRole('button',{name:'Confirmar importación',exact:true});
  assert.equal(await previewBtn().isDisabled(),true);
  await text.fill('moneda,monto\nBTCUSDT,100');await previewBtn().click();
  await dialog.getByRole('alert').waitFor();assert.equal(imports.length,0);assert.equal(previewHits,0,'invalid CSV must not reach preview');
  assert.equal(await text.inputValue(),'moneda,monto\nBTCUSDT,100');
  // M29: Ver regla opens the exact field rule in-place; the draft and the URL stay free of user CSV.
  const ruleLink=dialog.getByRole('link',{name:'Ver regla',exact:true});
  await expect(ruleLink).toBeVisible();
  await ruleLink.click();
  await expect(dialog.locator('#guia-campo-id')).toBeVisible();
  assert.match(await dialog.locator('#guia-campo-id').innerText(),/Texto; obligatorio/);
  assert.equal(await text.inputValue(),'moneda,monto\nBTCUSDT,100','draft is kept after Ver regla');
  assert.ok(page.url().endsWith('#guia-campo-id'),page.url());
  assert.ok(!page.url().includes('BTCUSDT'),'user CSV must not be put in the URL');
  const correctErrorRow=dialog.getByRole('button',{name:'Corregir fila',exact:true});
  await expect(correctErrorRow).toBeVisible();
  await correctErrorRow.click();
  const errorSelection=await text.evaluate(node=>({start:node.selectionStart,end:node.selectionEnd}));
  assert.equal(errorSelection.start,'moneda,monto\n'.length);
  assert.equal(errorSelection.end,'moneda,monto\nBTCUSDT,100'.length);
  const single=robotExamplesCsv().split('\r\n').slice(0,2).join('\n');
  const singleRows=importPresetsCsv(single);
  await text.fill(single);await previewBtn().click();
  await expect(dialog.getByText(/tamaño final con la revisión de cada fila/)).toBeVisible();
  const correctPreviewRow=dialog.getByRole('button',{name:'Corregir fila',exact:true});
  await expect(correctPreviewRow).toBeVisible();
  await correctPreviewRow.click();
  const rowSelection=await text.evaluate(node=>({start:node.selectionStart,end:node.selectionEnd}));
  assert.equal(rowSelection.start,single.indexOf('\n')+1);
  assert.equal(rowSelection.end,single.length);
  await confirmBtn().click();await dialog.waitFor({state:'hidden'});
  const partsText=[
    singleRows.length>1?`${singleRows.length-1} ${singleRows.length-1===1?'alta':'altas'}`:null,
    '1 actualización',
  ].filter(Boolean).join(' y ');
  await expect(page.getByText(new RegExp(`CSV importado · ${partsText}\\. Falta validar SOLUSDT, ETHUSDT\\.`))).toBeVisible();
  assert.deepEqual(imports.at(-1).presets,JSON.parse(JSON.stringify(singleRows)));
  assert.deepEqual(imports.at(-1).expected[0],{id:'11111111-1111-4111-8111-111111111111',revision:3,rowNumber:2});
  assert.equal(imports.at(-1).expected.length,singleRows.length);
  await open.click();assert.equal(await text.inputValue(),'');
  await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
  assert.equal(await open.evaluate(node=>node===document.activeElement),true);
  // Server error keeps the draft; a retry after fixing the mock succeeds.
  await open.click();await text.fill(single);await previewBtn().click();
  rejectImport=true;await confirmBtn().click();
  await dialog.getByRole('alert').filter({hasText:'Fila 2: monto no permitido'}).waitFor();
  assert.equal(await text.inputValue(),single);
  rejectImport=false;await confirmBtn().click();await dialog.waitFor({state:'hidden'});
  // M05 conflict: preview stays, confirm is blocked until recompare, then a fresh confirm succeeds.
  await open.click();await text.fill(single);await previewBtn().click();
  const previewsBeforeConflict=previewHits;
  conflictImport=true;await confirmBtn().click();
  await dialog.getByText(/Tu importación no se aplicó/).waitFor();
  await expect(dialog.getByRole('button',{name:'Volver a comparar',exact:true})).toBeVisible();
  const conflictBody=imports.at(-1);
  await dialog.getByRole('button',{name:'Volver a comparar',exact:true}).click();
  await expect.poll(()=>previewHits,{timeout:5000}).toBe(previewsBeforeConflict+1);
  await expect(confirmBtn()).toBeVisible();
  conflictImport=false;await confirmBtn().click();await dialog.waitFor({state:'hidden'});
  assert.deepEqual(imports.at(-1),conflictBody,'the resent body is the rebuilt final body from the new preview');
  await page.setViewportSize({width:768,height:1000});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true,'CSV import page must fit at 768px');
  await page.setViewportSize({width:390,height:844});await open.click();
  const repeat=robotExamplesCsv('repeat');await text.fill(repeat);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  await previewBtn().click();await confirmBtn().click();await dialog.waitFor({state:'hidden'});
  assert.equal(imports.at(-1).presets.every(p=>p.config.loop),true);
  // M29 preview filters: presentation only; a hidden conflict still blocks the whole batch.
  previewConflict=true;
  await open.click();
  const threeRows=robotExamplesCsv().split('\r\n').slice(0,4).join('\n');
  await text.fill(threeRows);await previewBtn().click();
  await dialog.getByText(/Mostrando 3 de 3 filas/).waitFor();
  assert.equal(await confirmBtn().isDisabled(),true);
  await dialog.getByRole('button',{name:'Conflictos',exact:true}).click();
  await expect(dialog.getByText(/Mostrando 1 de 3 filas/)).toBeVisible();
  await dialog.getByText('Fila 3',{exact:true}).waitFor();
  await expect(dialog.getByText('Fila 2',{exact:true})).toBeHidden();
  assert.equal(await confirmBtn().isDisabled(),true,'a conflict hidden by the filter still blocks confirmation');
  await dialog.getByRole('button',{name:'Saltar a la primera fila afectada',exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>document.activeElement?.id)).toBe('csv-preview-row-3');
  await dialog.getByRole('button',{name:'Cambios de cuenta',exact:true}).click();
  await dialog.getByText('Fila 3',{exact:true}).waitFor();
  assert.equal(await confirmBtn().isDisabled(),true);
  await dialog.getByRole('button',{name:'Avisos',exact:true}).click();
  await dialog.getByText('Fila 4',{exact:true}).waitFor();
  assert.equal(await confirmBtn().isDisabled(),true);
  await dialog.getByRole('button',{name:'Todos',exact:true}).click();
  await dialog.getByText('Fila 2',{exact:true}).waitFor();
  previewConflict=false;
  await dialog.getByRole('button',{name:'Cancelar',exact:true}).click();
  await dialog.waitFor({state:'hidden'});
  // M05 too-large: 501 distinct rows are rejected before preview/import.
  await page.setViewportSize({width:1440,height:1000});
  await open.click();
  const header=single.split('\n')[0].split(',');
  const baseRow=single.split('\n')[1].split(',');
  assert.equal(baseRow.length,header.length,'example row must split cleanly for the oversized fixture');
  const fieldIndex=name=>header.indexOf(name);
  const cycleSymbols=['SOLUSDT','ETHUSDT','BTCUSDT','XRPUSDT','ADAUSDT'];
  const bigCsv=[header.join(','),...Array.from({length:501},(_,i)=>{
    const fields=[...baseRow];const symbol=cycleSymbols[i%cycleSymbols.length];
    const start=36000+i;
    const inicio=`${String(Math.floor(start/3600)).padStart(2,'0')}:${String(Math.floor(start%3600/60)).padStart(2,'0')}:${String(start%60).padStart(2,'0')}`;
    if(fieldIndex('numero')>=0)fields[fieldIndex('numero')]=String(i+1);
    if(fieldIndex('moneda')>=0)fields[fieldIndex('moneda')]=symbol;
    if(fieldIndex('inicio')>=0)fields[fieldIndex('inicio')]=inicio;
    if(fieldIndex('id')>=0)fields[fieldIndex('id')]=`${symbol}|${inicio}`;
    return fields.join(',');
  })].join('\n');
  const importsBefore=imports.length,previewsBefore=previewHits;
  await text.fill(bigCsv);
  await previewBtn().click();
  await dialog.getByRole('alert').first().waitFor();
  assert.equal(imports.length,importsBefore,'oversized CSV must not be imported');
  assert.equal(previewHits,previewsBefore,'oversized CSV must not reach preview');
  await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
  // M05 final-size only: a 500-row batch that fits without `expected` but exceeds 512 KiB once it is added must show the final KiB and send no import.
  await open.click();
  const rawHeader=header.map(name=>name.replaceAll('"',''));
  const paddedFieldIndex=name=>rawHeader.indexOf(name);
  assert.ok(paddedFieldIndex('moneda')>=0&&paddedFieldIndex('inicio')>=0&&paddedFieldIndex('id')>=0&&paddedFieldIndex('numero')>=0,'final-size fixture fields must exist in the example header');
  const buildPaddedCsv=symbolPad=>[header.join(','),...Array.from({length:MAX_CSV_IMPORT_ROWS},(_,i)=>{
    const fields=[...baseRow];
    const baseSymbol=cycleSymbols[i%cycleSymbols.length];
    const symbol=`${baseSymbol.slice(0,-4)}${'A'.repeat(symbolPad)}USDT`;
    const start=36000+i;
    const inicio=`${String(Math.floor(start/3600)).padStart(2,'0')}:${String(Math.floor(start%3600/60)).padStart(2,'0')}:${String(start%60).padStart(2,'0')}`;
    fields[paddedFieldIndex('numero')]=String(i+1);
    fields[paddedFieldIndex('moneda')]=symbol;
    fields[paddedFieldIndex('inicio')]=inicio;
    fields[paddedFieldIndex('id')]=`${symbol}|${inicio}`;
    return fields.join(',');
  })].join('\n');
  // Mirrors the mocked preview route above: only row 1 carries existingId/existingRevision.
  const mockPreviewRowsFor=count=>Array.from({length:count},(_,index)=>({rowNumber:index+2,existingId:index===0?'11111111-1111-4111-8111-111111111111':undefined,existingRevision:index===0?3:undefined}));
  const unpaddedRows=importPresetsCsv(buildPaddedCsv(0));
  const unpaddedBytes=estimateJsonBytes({presets:unpaddedRows});
  const expectedOverhead=estimateJsonBytes(buildCsvImportBody(unpaddedRows,mockPreviewRowsFor(unpaddedRows.length)))-unpaddedBytes;
  const symbolPad=Math.max(0,Math.ceil((MAX_CSV_IMPORT_BYTES-Math.ceil(expectedOverhead/2)-unpaddedBytes)/unpaddedRows.length));
  const finalOnlyCsv=buildPaddedCsv(symbolPad);
  const finalOnlyRows=importPresetsCsv(finalOnlyCsv);
  assert.equal(finalOnlyRows.length,MAX_CSV_IMPORT_ROWS);
  assert.ok(finalOnlyRows.length<=500,'final-size fixture must stay within 500 rows');
  const bytesWithoutExpected=estimateJsonBytes({presets:finalOnlyRows});
  const finalBytesExpected=estimateJsonBytes(buildCsvImportBody(finalOnlyRows,mockPreviewRowsFor(finalOnlyRows.length)));
  assert.ok(bytesWithoutExpected<=MAX_CSV_IMPORT_BYTES,`fixture must fit without expected (${bytesWithoutExpected} bytes)`);
  assert.ok(finalBytesExpected>MAX_CSV_IMPORT_BYTES,`fixture must exceed the limit with expected (${finalBytesExpected} bytes)`);
  const finalKiB=Math.ceil(finalBytesExpected/1024);
  const importsBeforeFinalOnly=imports.length,previewsBeforeFinalOnly=previewHits;
  await text.fill(finalOnlyCsv);
  await previewBtn().click();
  await expect(dialog.getByText(new RegExp(`${finalKiB} KiB / 512 KiB \\(tamaño final con la revisión de cada fila\\)`))).toBeVisible();
  await expect(dialog.getByText(new RegExp(`El JSON final de ${finalKiB} KiB supera el límite de 512 KiB`))).toBeVisible();
  await expect(dialog.getByText(new RegExp(`El JSON final supera el límite de 512 KiB \\(${finalKiB} KiB\\)`))).toBeVisible();
  assert.equal(previewHits,previewsBeforeFinalOnly+1,'a batch that only fits without expected must reach preview');
  assert.equal(await confirmBtn().isDisabled(),true,'final-size overflow must block confirmation');
  assert.equal(imports.length,importsBeforeFinalOnly,'final-size overflow must not send the import request');
  await dialog.getByRole('button',{name:'Cancelar',exact:true}).click();
  await dialog.waitFor({state:'hidden'});
  // M29 guide: section index, accent-insensitive search by modality, literal example CSV and full copy/download.
  await page.getByRole('button',{name:'Guía y CSV',exact:true}).click();
  await page.getByRole('heading',{name:'Guía del robot y del CSV'}).waitFor();
  await page.getByRole('link',{name:'Diccionario del CSV · Robots normales'}).click();
  await page.locator('#guia-diccionario-normal').waitFor();
  const guideSearch=page.getByLabel('Buscar en la guía');
  await guideSearch.fill('activacion_sin_compra_segundos');
  await expect(page.getByText(/Robots normales: 1 columna\(s\) · Robots de repetición: 1 columna\(s\)/)).toBeVisible();
  await page.locator('#guia-campo-activacion_sin_compra_segundos-single').waitFor();
  await page.locator('#guia-campo-activacion_sin_compra_segundos-repeat').waitFor();
  await guideSearch.fill('ACTIVACIÓN');
  await page.locator('#guia-campo-activacion_sin_compra_segundos-single').waitFor();
  await guideSearch.fill('');
  const exampleArticle=page.locator('article.guide-example').filter({hasText:'1. Compra única sin cancelaciones'});
  await exampleArticle.getByRole('button',{name:'Copiar CSV: 1. Compra única sin cancelaciones'}).click();
  await expect.poll(()=>page.evaluate(()=>window.__copiedText)).toBeTruthy();
  const copiedExample=await page.evaluate(()=>window.__copiedText);
  assert.equal(importPresetsCsv(copiedExample).length,1);
  assert.equal(copiedExample.split('\r\n')[0],robotExamplesCsv().split('\r\n')[0],'copied example starts with the literal header');
  await page.getByRole('button',{name:'Copiar guía para LLM',exact:true}).click();
  assert.equal(await page.evaluate(()=>window.__copiedText),configurationGuideMarkdown(),'copy still delivers the full guide');
  const downloadPromise=page.waitForEvent('download');
  await page.getByRole('button',{name:'Descargar guía .md',exact:true}).click();
  const download=await downloadPromise;
  assert.equal(download.suggestedFilename(),'guia-robot-y-csv.md');
  assert.equal(readFileSync(await download.path(),'utf8'),configurationGuideMarkdown(),'download still delivers the full guide');
  assert.deepEqual(errors,[]);
  assert.deepEqual(rejected,[],'external requests must be rejected');
  console.log('CSV text import QA passed:validation, retained text on server errors, final body with expected, faithful result message, 409 recompare flow, single and multiple robots, repetition, Escape/focus, mobile layout, Ver regla/Corregir fila without losing the draft or putting CSV in the URL, preview filters with hidden-conflict blocking and first-affected jump, 501-row rejection before preview/import, 500-row batch that only fits without expected showing the final KiB and sending no import, and guide index/search/example-copy/full copy-download.');
}catch(error){await captureQaFailure(pageForFailure,{script:'robot-csv-text-qa.mjs',error}).catch(()=>{});throw error;}finally{await browser?.close();await server.close();}
