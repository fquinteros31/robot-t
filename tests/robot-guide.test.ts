import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { configSchema } from '../server/rules';
import { validatePresetMarkets } from '../server/preset-validation';
import { Store } from '../server/store';
import { Demo } from '../server/demo';
import { importPresetsCsv, exportPresetsCsv } from '../shared/robot-csv';
import { ROBOT_CSV_HEADERS, REPEAT_CSV_HEADERS, NORMAL_CSV_GROUPS, REPEAT_CSV_GROUPS, CSV_FIELD_DEFINITIONS, configurationGuideMarkdown, robotExamplesCsv } from '../shared/robot-guide';

test('exported columns are grouped by purchase path and every column has a complete dictionary entry',()=>{
  for(const headers of [ROBOT_CSV_HEADERS,REPEAT_CSV_HEADERS]){
    assert.equal(new Set(headers).size,headers.length);
    for(const name of headers){const [format,meaning]=CSV_FIELD_DEFINITIONS[name];assert.ok(format.length>5&&meaning.length>20);}
  }
  assert.ok(ROBOT_CSV_HEADERS.indexOf('modo_venta')<ROBOT_CSV_HEADERS.indexOf('persecucion_unica'));
  assert.deepEqual(NORMAL_CSV_GROUPS[3].fields,['persecucion_unica','solo_persecucion','trailing_segunda_pct','modo_activacion_persecucion','valor_activacion_persecucion','modo_venta_persecucion','venta_persecucion_pct','persecucion_perdida_fuerza_pct','persecucion_activacion_sin_compra_segundos']);
  assert.ok(!REPEAT_CSV_HEADERS.some(name=>name.includes('persecucion')||name.includes('oportunidad')||name.includes('reserva')));
  assert.ok(REPEAT_CSV_GROUPS.some(group=>group.fields.includes('modo_activacion' as never)));
});

test('CSV remains importable in the former column order or any other order',()=>{
  const all=robotExamplesCsv('single').split('\r\n').map(row=>row.split(','));
  const pullbackIndex=all[0].indexOf('"pullback_activo"'),nearLowIndex=all[0].indexOf('"cercania_minimo_activa"');
  // The former schema can represent only examples without the newly added route.
  const rows=all.filter((row,index)=>index===0||(row[pullbackIndex]!=='"1"'&&row[nearLowIndex]!=='"1"')),original=rows.map(row=>row.join(',')).join('\r\n');
  const previousOrder=['id','numero','entorno','moneda','inicio','modo_capital','monto','trailing_compra_pct','modo_activacion','valor_activacion','cancelacion_caida_pct','persecucion_unica','trailing_segunda_pct','modo_venta_persecucion','venta_persecucion_pct','modo_venta','venta_pct','porcentaje_vender','venta_parcial_confirmada','cancelacion_minutos','modo_activacion_persecucion','valor_activacion_persecucion','segunda_oportunidad','trailing_segunda_oportunidad_pct','modo_activacion_segunda_oportunidad','valor_activacion_segunda_oportunidad','modo_venta_segunda_oportunidad','venta_segunda_oportunidad_pct'];
  previousOrder.push('solo_persecucion','esperar_inicio_segundos','cancelacion_subida_pct','modo_cancelacion_subida','cancelacion_caida_open_pct','modo_cancelacion_caida_open');
  const indices=previousOrder.filter(name=>!name.includes('segunda_oportunidad')).map(name=>rows[0].indexOf(`"${name}"`));assert.ok(indices.every(index=>index>=0));
  const old=rows.map(row=>indices.map(index=>row[index]).join(',')).join('\r\n');
  assert.deepEqual(importPresetsCsv(old),importPresetsCsv(original));
  const reversed=rows.map(row=>row.slice().reverse().join(',')).join('\r\n');
  assert.deepEqual(importPresetsCsv(reversed),importPresetsCsv(original));
});

test('zero activation in all documented modes and paths agrees with server validation',()=>{
  const [base]=importPresetsCsv(robotExamplesCsv('single'));
  for(const activationMode of ['none','percent','price'] as const){
    const next={entryTrailingPercent:1,activationMode,activationValue:0,exitMode:'trailing' as const,exitPercent:1};
    const parsed=configSchema.parse({...base.config,cancelDropPercent:3,activationMode,activationValue:0,pursuit:next,secondOpportunity:next});
    assert.equal(parsed.activationMode,'none');assert.equal(parsed.pursuit?.activationMode,'none');assert.equal(parsed.secondOpportunity,undefined);
    assert.equal(configSchema.parse({...base.config,loop:true,startDelaySeconds:undefined,cancelRisePercent:undefined,cancelRiseMode:undefined,cancelOpenDropPercent:undefined,cancelOpenDropMode:undefined,activationMode,activationValue:0}).activationMode,'none');
  }
});

test('all published example files are valid, round-trip, and match the generated documentation',()=>{
  assert.equal(readFileSync('docs/GUIA_CSV.md','utf8'),configurationGuideMarkdown());
  for(const kind of ['single','repeat'] as const){
    const filename=kind==='single'?'docs/robots-normales-ejemplos.csv':'docs/robots-repeticion-ejemplos.csv';
    const csv=readFileSync(filename,'utf8');assert.equal(csv.replace(/^\uFEFF/,''),robotExamplesCsv(kind));
    const rows=importPresetsCsv(csv);for(const row of rows)configSchema.parse(row.config);
    assert.equal(new Set(rows.map(row=>`${row.config.symbol}|${row.config.scheduledLocal??''}`)).size,rows.length);
    const now=new Date().toISOString(),presets=rows.map((row,i)=>({...row,id:String(i),createdAt:now,updatedAt:now}));
    assert.deepEqual(importPresetsCsv(exportPresetsCsv(presets,kind)),rows);
  }
});

test('downloaded guide explains alternate paths and zero while excluding obsolete restrictions',()=>{
  const guide=configurationGuideMarkdown();
  for(const field of [...ROBOT_CSV_HEADERS,...REPEAT_CSV_HEADERS])assert.ok(guide.includes(`| ${field} |`));
  for(const rule of ['valor_activacion=0','valor_activacion_persecucion=0','Al tocar el límite','Al terminar la espera','no reinicia el reloj','No se añade reserva adicional'])assert.ok(guide.includes(rule),rule);
  for(const obsolete of ['La repetición no admite Activation Price','no incluyen campos de activación','segundo intento sin Activation Price','reserva 0% en robots normales y 1%'])assert.ok(!guide.includes(obsolete),obsolete);
});

test('all examples can pass the actual demo import market validation',async()=>{
  const store=new Store(':memory:'),gateway=new Demo(store);
  try{
    for(const kind of ['single','repeat'] as const){
      const rows=importPresetsCsv(robotExamplesCsv(kind)).map(row=>({...row,config:configSchema.parse(row.config)}));
      assert.ok(rows.every(row=>row.environment==='demo'));
      await validatePresetMarkets(rows,()=>gateway.symbols(),{ticker:(_environment,symbol)=>gateway.ticker(symbol),usdtTotal:async()=>'1000'});
    }
  }finally{store.close();}
});
