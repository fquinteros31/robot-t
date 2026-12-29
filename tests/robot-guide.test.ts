import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { configSchema } from '../server/rules';
import { validatePresetMarkets } from '../server/preset-validation';
import { Store } from '../server/store';
import { Demo } from '../server/demo';
import { importPresetsCsv, exportPresetsCsv } from '../shared/robot-csv';
import { ROBOT_CSV_HEADERS, REPEAT_CSV_HEADERS, NORMAL_CSV_GROUPS, REPEAT_CSV_GROUPS, CSV_FIELD_DEFINITIONS, configurationGuideMarkdown, robotExamplesCsv, robotCsvExamples, robotCsvHeader, repeatCsvHeader, ROBOT_GUIDE_SECTIONS, normalizeGuideSearchText, searchGuideFields, guideFieldAnchor, fieldGuideModalities, exampleCsvText, csvErrorGuideInfo, csvRowSourceRange, csvRowSourceRanges, csvErrorCorrectionRange, filterCsvPreviewRows, firstAffectedCsvPreviewRow, csvPreviewBlocksImport } from '../shared/robot-guide';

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

test('guide search finds a CSV column in both modalities, ignoring accents and case',()=>{
  assert.equal(normalizeGuideSearchText('Cercanía PERSecución'), 'cercania persecucion');
  for(const query of ['activacion_sin_compra_segundos','ACTIVACIÓN_SIN_COMPRA_SEGUNDOS']){
    const hits=searchGuideFields(query);
    assert.deepEqual(hits.single.map(hit=>hit.field),['activacion_sin_compra_segundos'],query);
    assert.deepEqual(hits.repeat.map(hit=>hit.field),['activacion_sin_compra_segundos'],query);
    assert.equal(hits.single[0].anchor,'guia-campo-activacion_sin_compra_segundos-single');
    assert.equal(hits.repeat[0].anchor,'guia-campo-activacion_sin_compra_segundos-repeat');
    assert.match(hits.single[0].format,/1 a 86400/);assert.match(hits.single[0].meaning,/sin comprar/);
  }
  const byTerms=searchGuideFields('activacion sin compra segundos');
  assert.ok(byTerms.single.some(hit=>hit.field==='activacion_sin_compra_segundos'));
  assert.ok(byTerms.repeat.some(hit=>hit.field==='activacion_sin_compra_segundos'));
  assert.deepEqual(searchGuideFields('maximo_compras').single.map(hit=>hit.field),[]);
  assert.deepEqual(searchGuideFields('maximo_compras').repeat.map(hit=>hit.field),['maximo_compras']);
  assert.deepEqual(fieldGuideModalities('activacion_sin_compra_segundos'),['single','repeat']);
  assert.deepEqual(fieldGuideModalities('maximo_compras'),['repeat']);
  assert.deepEqual(fieldGuideModalities('trailing_segunda_pct'),['single']);
  assert.equal(guideFieldAnchor('monto'),'guia-campo-monto');
  const pursuit=searchGuideFields('persecucion');
  assert.ok(pursuit.single.some(hit=>hit.field==='persecucion_unica'));
  assert.ok(!pursuit.repeat.some(hit=>hit.field==='persecucion_unica'));
  assert.equal(new Set(ROBOT_GUIDE_SECTIONS.map(([id])=>id)).size,ROBOT_GUIDE_SECTIONS.length);
});

test('guide page renders every indexed section title and modality field anchors',()=>{
  const page=readFileSync('src/GuidePage.tsx','utf8');
  assert.ok(page.includes('ROBOT_GUIDE_SECTIONS'));
  assert.ok(page.includes('guideFieldAnchor(name,modality)'));
  for(const [id,title] of ROBOT_GUIDE_SECTIONS)assert.ok(page.includes(title),`${id}: ${title}`);
});

test('copied example CSV carries the literal header and its row and pastes back as one robot',()=>{
  for(const example of robotCsvExamples){
    const copied=exampleCsvText(example),lines=copied.split('\r\n');
    assert.equal(lines.length,2,example.title);
    assert.equal(lines[0],example.kind==='repeat'?repeatCsvHeader:robotCsvHeader);
    assert.equal(lines[1],example.csv);
    const [row]=importPresetsCsv(copied);configSchema.parse(row.config);
    assert.equal(Boolean(row.config.loop),example.kind==='repeat',example.title);
  }
  const example=robotCsvExamples[0],[copiedRow]=importPresetsCsv(exampleCsvText(example));
  assert.ok(importPresetsCsv(robotExamplesCsv(example.kind)).some(row=>JSON.stringify(row)===JSON.stringify(copiedRow)));
});

test('a pasted example with an invalid value reports its field and its correctable row',()=>{
  const example=robotCsvExamples.find(item=>item.title.startsWith('1. Compra única'))!;
  const pasted=exampleCsvText(example).replace('"0.3"','"abc"');
  let message='';try{importPresetsCsv(pasted);}catch(err){message=(err as Error).message;}
  assert.match(message,/Valor inválido en trailing_compra_pct/);
  const info=csvErrorGuideInfo(message);
  assert.equal(info.field,'trailing_compra_pct');assert.equal(info.anchor,'guia-campo-trailing_compra_pct');assert.equal(info.rowNumber,undefined);
  const range=csvErrorCorrectionRange(pasted,message)!;
  assert.equal(range.start,pasted.indexOf('\r\n')+2);
  assert.ok(pasted.slice(range.start,range.end).includes('"abc"'));
  assert.deepEqual(csvErrorGuideInfo('Fila 4: el id debe ser BTCUSDT|INMEDIATO'),{field:'id',rowNumber:4,anchor:'guia-campo-id'});
  assert.equal(csvErrorGuideInfo('Valor inválido en persecucion_activacion_sin_compra_segundos').field,'persecucion_activacion_sin_compra_segundos');
  assert.equal(csvErrorGuideInfo('Trailing BUY debe estar entre 0,10% y 20% en pasos de 0,01%').field,'trailing_compra_pct');
  assert.equal(csvErrorGuideInfo('Falta la columna maximo_compras').field,'maximo_compras');
});

test('CSV row ranges respect quoted line breaks, blank lines and empty records',()=>{
  const text='h1,h2\r\n"a","x\r\ny"\r\n\r\n"",""\n"b","z"';
  const ranges=csvRowSourceRanges(text);
  assert.equal(ranges.length,3);
  assert.equal(text.slice(ranges[1].start,ranges[1].end),'"a","x\r\ny"');
  assert.equal(text.slice(ranges[2].start,ranges[2].end),'"b","z"');
  assert.deepEqual(csvRowSourceRange(text,2),ranges[1]);
  assert.deepEqual(csvRowSourceRange(text,3),ranges[2]);
  assert.equal(csvRowSourceRange(text,4),undefined);
});

test('preview filters only change presentation and never unblock a hidden conflict',()=>{
  const rows=[
    {rowNumber:2,action:'create',environment:'demo',changes:[],conflicts:[],warnings:[]},
    {rowNumber:3,action:'conflict',environment:'demo',existingEnvironment:'real',changes:[],conflicts:['Conflicto de cuenta'],warnings:[]},
    {rowNumber:4,action:'update',environment:'demo',changes:[],conflicts:[],warnings:['Sin cambios respecto a la configuración guardada.']},
  ];
  assert.deepEqual(filterCsvPreviewRows(rows,'all').map(row=>row.rowNumber),[2,3,4]);
  assert.deepEqual(filterCsvPreviewRows(rows,'conflicts').map(row=>row.rowNumber),[3]);
  assert.deepEqual(filterCsvPreviewRows(rows,'account').map(row=>row.rowNumber),[3]);
  assert.deepEqual(filterCsvPreviewRows(rows,'warnings').map(row=>row.rowNumber),[4]);
  assert.equal(rows.length,3,'filtering does not mutate the full preview');
  assert.equal(firstAffectedCsvPreviewRow(rows)?.rowNumber,3);
  assert.equal(firstAffectedCsvPreviewRow(rows,'conflicts')?.rowNumber,3);
  assert.equal(firstAffectedCsvPreviewRow(rows,'account')?.rowNumber,3);
  assert.equal(firstAffectedCsvPreviewRow(rows,'warnings')?.rowNumber,4);
  assert.equal(csvPreviewBlocksImport({conflicts:1,limitsExceeded:[]}),true,'a conflict hidden by the warnings filter still blocks');
  assert.equal(csvPreviewBlocksImport({conflicts:0,limitsExceeded:[]}),false);
  assert.equal(csvPreviewBlocksImport({conflicts:0,limitsExceeded:['límite']}),true);
});
