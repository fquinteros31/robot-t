import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../server/store';
import { configSchema } from '../server/rules';
import { exportPresetsCsv, importPresetsCsv } from '../shared/robot-csv';
import { ROBOT_CSV_HEADERS, REPEAT_CSV_HEADERS, COMBINED_ROBOT_CSV_HEADERS, robotExamplesCsv, robotCsvExamples, exampleCsvText, csvErrorGuideInfo, csvErrorCorrectionRange, filterCsvPreviewRows, csvPreviewBlocksImport } from '../shared/robot-guide';
import { previewPresetImport } from '../shared/preset-import';
import { Demo } from '../server/demo';
import { validatePresetMarkets } from '../server/preset-validation';
import { presetIdentity } from '../shared/robot-kind';
import type { RobotPreset } from '../shared/types';

test('all documented CSV examples validate and round-trip independent pursuit exits',()=>{
  const rows=importPresetsCsv(robotExamplesCsv());assert.equal(rows.length,10);
  rows.forEach(row=>configSchema.parse(row.config));
  const now=new Date().toISOString(),presets=rows.map((row,index)=>({...row,id:String(index),createdAt:now,updatedAt:now}));
  assert.deepEqual(importPresetsCsv(exportPresetsCsv(presets)),rows);
  assert.ok(rows.some(row=>row.config.pursuit?.activationMode==='none'&&row.config.pursuit.exitPercent===2));
  assert.equal(rows[0].config.cancelDropPercent,undefined);assert.ok(rows.some(row=>row.config.cancelAfterMinutes===undefined));
});

const legacyHeaders=['id','numero','entorno','moneda','inicio','modo_capital','monto','reserva_pct','trailing_compra_pct','modo_activacion','valor_activacion','plazo_segundos','persecucion_unica','trailing_segunda_pct','loop','modo_venta','venta_pct','porcentaje_vender','venta_parcial_confirmada'];

test('normal CSV omits reserve and old normal files import with zero reserve',()=>{
  const row=importPresetsCsv(robotExamplesCsv('single'))[0];
  assert.equal(row.config.reservePercent,0);
  const now=new Date().toISOString(),csv=exportPresetsCsv([{...row,id:'fixture',createdAt:now,updatedAt:now}]);
  assert.equal(csv.includes('reserva_pct'),false);
  const old=csv.split('\r\n').map((line,index)=>`${line},"${index?15:'reserva_pct'}"`).join('\r\n');
  assert.equal(importPresetsCsv(old)[0].config.reservePercent,0);
});
test('fixed amount fallback survives CSV export and stays disabled for old files',()=>{
  const row=importPresetsCsv(robotExamplesCsv('single'))[0];
  const now=new Date().toISOString();
  const preset={...row,id:'fixture',createdAt:now,updatedAt:now,config:{...row.config,capitalFallbackPercent:97}};
  const csv=exportPresetsCsv([preset]);
  assert.equal(importPresetsCsv(csv)[0].config.capitalFallbackPercent,97);
  const oldCsv=csv.trimEnd().split('\r\n').map((line,i)=>line.replace(i===0?',"respaldo_saldo_pct"':',"97"','')).join('\r\n');
  assert.equal(importPresetsCsv(oldCsv)[0].config.capitalFallbackPercent,undefined);
  assert.throws(()=>configSchema.parse({...preset.config,capitalMode:'percent'}),/respaldo/);
});

test('repeat CSV exports minutes, imports old seconds unchanged and discards former drop resets',()=>{
  const row=importPresetsCsv(robotExamplesCsv('repeat'))[0],now=new Date().toISOString();row.config.loopEntryTimeoutSeconds=150;
  const csv=exportPresetsCsv([{...row,id:'fixture',createdAt:now,updatedAt:now}]);
  assert.ok(csv.includes('plazo_loop_minutos'));assert.equal(csv.includes('plazo_loop_segundos'),false);assert.equal(csv.includes('cancelacion_caida_pct'),false);
  const imported=importPresetsCsv(csv)[0];assert.equal(imported.config.loopEntryTimeoutSeconds,150);configSchema.parse(imported.config);
  const older=csv.replace('plazo_loop_minutos','plazo_loop_segundos').replace('"2.5"','"150"');
  assert.equal(importPresetsCsv(older)[0].config.loopEntryTimeoutSeconds,150);
  const legacyDrop=older.split('\r\n').map((line,i)=>`${line},${i?'"1"':'"cancelacion_caida_pct"'}`).join('\r\n');
  assert.equal(importPresetsCsv(legacyDrop)[0].config.cancelDropPercent,undefined);
  assert.ok(importPresetsCsv(robotExamplesCsv()).some(row=>row.config.pursuit&&row.config.cancelDropPercent===2));
});

test('repetition CSV preserves decimal cooldown and imports earlier CSVs without that column',()=>{
  const rows=importPresetsCsv(robotExamplesCsv('repeat')),now=new Date().toISOString();rows[0].config.loopBuyWaitMinutes=1.5;
  const presets=rows.map((row,index)=>({...row,id:String(index),createdAt:now,updatedAt:now})),csv=exportPresetsCsv(presets);
  assert.equal(importPresetsCsv(csv)[0].config.loopBuyWaitMinutes,1.5);
  const column=REPEAT_CSV_HEADERS.indexOf('espera_entre_compras_minutos');
  const previous=csv.split('\r\n').map(line=>line.split(',').filter((_value,index)=>index!==column).join(',')).join('\r\n');
  const imported=importPresetsCsv(previous);assert.equal(imported[0].config.loopBuyWaitMinutes,undefined);imported.forEach(row=>configSchema.parse(row.config));
  assert.equal(ROBOT_CSV_HEADERS.includes('espera_entre_compras_minutos' as never),false);
});
test('former CSV with seconds migrates to 2% and 120 minutes and copies former exit',()=>{
  const csv=[legacyHeaders.join(','),'BTCUSDT|INMEDIATO,1,demo,BTCUSDT,,amount,100,1,0.3,percent,0.3,90,1,0.6,0,trailing,1.6,100,0'].join('\n');
  const [row]=importPresetsCsv(csv);configSchema.parse(row.config);assert.equal(row.config.cancelDropPercent,2);assert.equal(row.config.cancelAfterMinutes,120);assert.deepEqual(row.config.pursuit,{entryTrailingPercent:.6,exitMode:'trailing',exitPercent:1.6});assert.equal('entryTimeoutSeconds' in row.config,false);
});

test('CSV rejects missing columns, malformed quoting, missing numbers and invalid booleans',()=>{
  const csv=robotExamplesCsv();assert.throws(()=>importPresetsCsv(csv.replace('"cancelacion_minutos"','"other"')),/Falta la columna/);
  assert.throws(()=>importPresetsCsv(csv+'"'),/comillas/);
  assert.throws(()=>importPresetsCsv(csv.replace('"100"','""')),/Falta el valor/);
  const rows=csv.split('\r\n'),fields=rows[1].split(',');fields[ROBOT_CSV_HEADERS.indexOf('persecucion_unica')]='"maybe"';rows[1]=fields.join(',');assert.throws(()=>importPresetsCsv(rows.join('\n')),/Booleano/);
});

test('repetition CSV round-trips purchase limits with optional activation and no pursuit columns',()=>{
  const rows=importPresetsCsv(robotExamplesCsv('repeat'));assert.equal(rows.length,5);rows.forEach(row=>configSchema.parse(row.config));
  assert.equal(rows[0].config.loopMaxBuys,3);assert.equal(rows[2].config.loopMaxBuys,2);assert.equal(rows[1].config.loopMaxBuys,undefined);
  const now=new Date().toISOString(),presets=rows.map((row,index)=>({...row,id:String(index),createdAt:now,updatedAt:now}));const csv=exportPresetsCsv(presets);
  assert.deepEqual(importPresetsCsv(csv),rows);assert.equal(csv.includes('modo_activacion'),true);assert.equal(csv.includes('persecucion_unica'),false);assert.equal(csv.includes('"loop"'),false);
  assert.equal(ROBOT_CSV_HEADERS.includes('maximo_compras' as never),false);assert.equal(REPEAT_CSV_HEADERS.includes('modo_activacion' as never),true);
  assert.throws(()=>exportPresetsCsv([...presets,{...presets[0],config:{...presets[0].config,loop:false}}]),/archivos separados/);
  assert.throws(()=>importPresetsCsv(csv.replace('"maximo_compras"','"persecucion_unica"')),/Falta la columna/);
});

test('former combined CSV retains repetition type while adopting its own identity',()=>{
  const values:Record<string,string>={id:'BTCUSDT|INMEDIATO',numero:'1',entorno:'demo',moneda:'BTCUSDT',inicio:'',modo_capital:'amount',monto:'100',reserva_pct:'1',trailing_compra_pct:'1',modo_activacion:'none',valor_activacion:'0',cancelacion_caida_pct:'2',persecucion_unica:'0',trailing_segunda_pct:'',modo_venta_persecucion:'',venta_persecucion_pct:'',loop:'1',plazo_loop_segundos:'30',modo_venta:'trailing',venta_pct:'2',porcentaje_vender:'100',venta_parcial_confirmada:'0',cancelacion_minutos:'120'};
  const csv=[COMBINED_ROBOT_CSV_HEADERS.join(','),COMBINED_ROBOT_CSV_HEADERS.map(key=>values[key]).join(',')].join('\n');const [row]=importPresetsCsv(csv);configSchema.parse(row.config);assert.equal(row.config.loop,true);assert.equal(row.config.loopEntryTimeoutSeconds,30);assert.equal(presetIdentity(row.config),'BTCUSDT|INMEDIATO|REPETICION');
  const now=new Date().toISOString();assert.equal(importPresetsCsv(exportPresetsCsv([{...row,id:'test',createdAt:now,updatedAt:now}]))[0].config.loop,true);
});

test('persistent migration backs up original database and runs only once',()=>{
  const directory=mkdtempSync(join(tmpdir(),'robot-migration-')),path=join(directory,'spot.sqlite');
  try{
    const initial=new Store(path);initial.remove('robot_config_version');const now=new Date().toISOString();
    const old={id:'legacy',sortOrder:1,environment:'demo',config:{symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:1,entryTrailingPercent:.3,activationMode:'none',activationValue:0,entryTimeoutSeconds:90,exitMode:'trailing',exitPercent:1.6,sellPercent:100,partialConfirmed:false,pursuit:{seconds:90,entryTrailingPercent:.6,activationMode:'none',activationValue:0}},createdAt:now,updatedAt:now};
    initial.db.prepare('INSERT INTO robot_presets VALUES(?,?)').run(old.id,JSON.stringify(old));initial.close();
    const migrated=new Store(path);const c=migrated.preset('legacy').config;assert.equal(c.cancelDropPercent,2);assert.equal(c.cancelAfterMinutes,120);assert.equal(c.pursuit?.exitPercent,1.6);assert.equal('seconds' in c.pursuit!,false);configSchema.parse(c);
    const preset=migrated.preset('legacy');preset.config.cancelDropPercent=undefined;preset.config.cancelAfterMinutes=undefined;migrated.savePreset(preset);migrated.close();
    const backups=readdirSync(directory).filter(name=>name.endsWith('.bak'));assert.equal(backups.length,1);const backup=new DatabaseSync(join(directory,backups[0]),{readOnly:true});assert.equal(JSON.parse(String(backup.prepare('SELECT data FROM robot_presets').get()!.data)).config.entryTimeoutSeconds,90);backup.close();
    const reopened=new Store(path);assert.equal(reopened.preset('legacy').config.cancelDropPercent,undefined);assert.equal(reopened.preset('legacy').config.cancelAfterMinutes,undefined);reopened.close();assert.equal(readdirSync(directory).filter(name=>name.endsWith('.bak')).length,1);
  }finally{rmSync(directory,{recursive:true,force:true});}
});

test('existing loop presets and runs migrate once without losing orders or purchase progress',()=>{
  const directory=mkdtempSync(join(tmpdir(),'robot-repeat-migration-')),path=join(directory,'spot.sqlite');
  try{
    const store=new Store(path);store.remove('robot_type_version');const now='2026-10-08T13:30:00Z';
    const preset={id:'old-repeat',identity:'BTCUSDT|INMEDIATO',sortOrder:2,environment:'demo',loopEnabled:true,config:importPresetsCsv(robotExamplesCsv('repeat'))[2].config,createdAt:now,updatedAt:now};
    preset.config.loopMaxBuys=undefined;store.db.prepare('INSERT INTO robot_presets VALUES(?,?)').run(preset.id,JSON.stringify(preset));
    for(let i=0;i<3;i++){
      const bot={id:`old-${i}`,presetId:preset.id,config:preset.config,environment:'demo',status:i===2?'ENTRY_PENDING':'COMPLETED',entryOrder:{executedQty:i===2?'0':'1',clientOrderId:`entry-${i}`},exitOrder:i===2?undefined:{clientOrderId:`sell-${i}`},generalStartedAt:now,createdAt:new Date(Date.parse(now)+i*1000).toISOString(),updatedAt:now};
      store.db.prepare('INSERT INTO bots VALUES(?,?)').run(bot.id,JSON.stringify(bot));if(i<2)store.db.prepare('INSERT INTO trades VALUES(?,?)').run(bot.id,JSON.stringify(bot));
    }
    store.close();const migrated=new Store(path);
    assert.equal(migrated.preset(preset.id).identity,'BTCUSDT|INMEDIATO|REPETICION');assert.equal(migrated.preset(preset.id).loopEnabled,true);assert.equal(migrated.preset(preset.id).config.loopMaxBuys,undefined);
    assert.deepEqual(migrated.bots().map(bot=>bot.loopBuyCount),[1,2,2]);assert(migrated.bots().every(bot=>bot.loopSessionId==='old-0'));
    assert.equal(migrated.bot('old-2').loopPurchaseCounted,false);assert.equal(migrated.bot('old-1').exitOrder?.clientOrderId,'sell-1');
    assert.equal(JSON.parse(String(migrated.db.prepare('SELECT data FROM trades WHERE bot_id=?').get('old-1')!.data)).loopBuyCount,2);migrated.close();
    assert.equal(readdirSync(directory).filter(name=>name.includes('before-repeat-types')).length,1);
    const reopened=new Store(path);assert.equal(reopened.bot('old-2').loopBuyCount,2);reopened.close();assert.equal(readdirSync(directory).filter(name=>name.endsWith('.bak')).length,1);
  }finally{rmSync(directory,{recursive:true,force:true});}
});

 test('repeat CSV preserves activation modes and accepts older files without activation columns',()=>{
  const [base]=importPresetsCsv(robotExamplesCsv('repeat')),now=new Date().toISOString();
  for(const activationMode of ['none','percent','price'] as const){
    const config={...base.config,activationMode,activationValue:activationMode==='none'?0:activationMode==='percent'?1:70000};
    const csv=exportPresetsCsv([{...base,id:'repeat',config,createdAt:now,updatedAt:now}]);
    assert.equal(configSchema.parse(importPresetsCsv(csv)[0].config).activationMode,activationMode);
    assert.equal(importPresetsCsv(csv)[0].config.activationValue,config.activationValue);
    const rows=csv.split('\r\n').map(row=>row.split(','));
    const excluded=rows[0].map((v,i)=>['"modo_activacion"','"valor_activacion"'].includes(v)?i:-1);
    const legacy=rows.map(row=>row.filter((_,i)=>!excluded.includes(i)).join(',')).join('\r\n');
    assert.equal(importPresetsCsv(legacy)[0].config.activationMode,'none');
    assert.equal(importPresetsCsv(legacy)[0].config.activationValue,0);
  }
 });

test('repeat CSV omits reserve and ignores the former column on import',()=>{
 const [row]=importPresetsCsv(robotExamplesCsv('repeat')),now=new Date().toISOString();
 const csv=exportPresetsCsv([{...row,id:'repeat',config:{...row.config,reservePercent:25},createdAt:now,updatedAt:now}]);
 assert.equal(csv.includes('reserva_pct'),false);
 assert.equal(importPresetsCsv(csv)[0].config.reservePercent,0);
 const legacy=csv.split('\r\n').map((line,i)=>`${line},"${i?25:'reserva_pct'}"`).join('\r\n');
 assert.equal(importPresetsCsv(legacy)[0].config.reservePercent,0);
});

test('pasted guide example with an invalid trailing step is detected in its row and mapped to its rule',async()=>{
  const example=robotCsvExamples.find(item=>item.title==='1. Compra única sin cancelaciones')!;
  const pasted=exampleCsvText(example).replace('"0.3"','"0.225"');
  assert.equal(pasted.split('\r\n')[1],example.csv.replace('"0.3"','"0.225"'));
  const rows=importPresetsCsv(pasted).map(row=>({...row,config:configSchema.parse(row.config)}));
  assert.equal(rows.length,1);
  const store=new Store(':memory:'),gateway=new Demo(store);
  try{
    await assert.rejects(()=>validatePresetMarkets(rows,()=>gateway.symbols(),{ticker:(_environment,symbol)=>gateway.ticker(symbol),usdtTotal:async()=>'1000'}),(err:unknown)=>{
      const message=(err as Error).message;
      assert.match(message,/Trailing BUY/);
      const info=csvErrorGuideInfo(message);
      assert.equal(info.field,'trailing_compra_pct');assert.equal(info.anchor,'guia-campo-trailing_compra_pct');
      const range=csvErrorCorrectionRange(pasted,message)!;
      assert.ok(pasted.slice(range.start,range.end).includes('"0.225"'),'correction range points at the pasted data row');
      return true;
    });
  }finally{store.close();}
});

test('filtering a real preview away from conflicts still blocks the whole batch import',()=>{
  const now=new Date().toISOString();
  const repeatConfig=importPresetsCsv(robotExamplesCsv('repeat'))[0].config;
  const singleConfig=importPresetsCsv(robotExamplesCsv('single'))[0].config;
  const existing:RobotPreset={id:'existing-repeat',sortOrder:1,environment:'real',config:repeatConfig,createdAt:now,updatedAt:now,revision:1};
  const preview=previewPresetImport([
    {sortOrder:1,environment:'demo',config:repeatConfig},
    {sortOrder:2,environment:'demo',config:singleConfig},
  ],[existing]);
  assert.equal(preview.rows[0].action,'conflict');
  assert.match(preview.rows[0].conflicts[0],/Conflicto de cuenta/);
  assert.equal(preview.conflicts,1);
  assert.equal(preview.rows.length,2,'the full total is preserved');
  assert.deepEqual(filterCsvPreviewRows(preview.rows,'conflicts').map(row=>row.rowNumber),[2]);
  assert.deepEqual(filterCsvPreviewRows(preview.rows,'account').map(row=>row.rowNumber),[2]);
  assert.ok(!filterCsvPreviewRows(preview.rows,'warnings').some(row=>row.action==='conflict'),'filtering to warnings hides the conflict');
  assert.equal(csvPreviewBlocksImport(preview),true,'the hidden conflict still blocks importing the batch');
  assert.deepEqual(filterCsvPreviewRows(preview.rows,'all').map(row=>row.rowNumber),[2,3]);
});
