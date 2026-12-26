import test from 'node:test';
import assert from 'node:assert/strict';
import { optimizationAnalysisGuide, optimizationExportBasename, optimizationMarketCsv, optimizationResultsCsv, optimizationMarkdown, optimizationMarkdownRows } from '../shared/optimization-export';
import { emptyOptimizationFilters } from '../shared/optimization-results';
import { optimizationPlan, runOptimization } from '../server/backtest-optimization';
import type { OptimizationRequest } from '../shared/backtest-optimization';

const request:OptimizationRequest={config:{symbol:'EXPORTUSDT',capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:1,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false},dateFrom:'2026-10-05',dateTo:'2026-10-06',startTime:'10:30:00',endTime:'10:30:08',includeWeekends:false,variations:{exitPercent:[1,2]},exitModes:['trailing'],costPerSidePercent:2,validationPercent:30,minCompletedTrades:1,criterion:'profit'};
const prices=[100,99,100,104,103,101,100,100];
const history:typeof fetch=async input=>{const start=Number(new URL(String(input)).searchParams.get('startTime'));return Response.json(prices.map((p,i)=>[start+i*1000,String(p),String(p),String(p),String(p),'1',start+i*1000+999]));};
test('one Markdown includes guide, all selected rows and the full daily market without losing values',async()=>{
 const result=await runOptimization(optimizationPlan(request),new AbortController().signal,()=>{},history),selected=[result.candidates[1]],view={filters:emptyOptimizationFilters(),sort:{column:'buy' as const,direction:-1 as const}};
 const report=optimizationMarkdown(result,selected,view),blocks=[...report.matchAll(/```csv\n([\s\S]*?)\n```/g)];
 assert.equal(blocks.length,2);assert.match(report,/Archivo único: .*\.md/);assert.match(report,/Exportadas 1 de 2 combinaciones/);assert.ok(report.includes(JSON.stringify(view)));
 assert.equal(blocks[0][1],optimizationResultsCsv(result,selected).replace(/^\uFEFF/,''));assert.equal(blocks[1][1],optimizationMarketCsv(result).replace(/^\uFEFF/,''));
 assert.equal([...optimizationMarkdownRows(result,selected,view)].join(''),report);
 const empty=optimizationMarkdown(result,[],view);assert.match(empty,/Exportadas 0 de 2/);assert.equal([...empty.matchAll(/```csv\n([\s\S]*?)\n```/g)][0][1].trim().split('\r\n').length,1);
 assert.equal([...empty.matchAll(/```csv\n([\s\S]*?)\n```/g)][1][1],blocks[1][1]);
});
function parseCsv(content:string){
  const rows:string[][]=[];let row:string[]=[],cell='',quoted=false;
  const text=content.replace(/^\uFEFF/,'');
  for(let i=0;i<text.length;i++){
    const ch=text[i];
    if(ch==='"'){if(quoted&&text[i+1]==='"'){cell+='"';i++;}else quoted=!quoted;}
    else if(ch===';'&&!quoted){row.push(cell);cell='';}
    else if(ch==='\n'&&!quoted){row.push(cell.replace(/\r$/,''));rows.push(row);row=[];cell='';}
    else cell+=ch;
  }
  row.push(cell);rows.push(row);return rows;
}
test('compact CSV keeps snapshot essentials and metrics; common context stays in the guide',async()=>{
  const result=await runOptimization(optimizationPlan(request),new AbortController().signal,()=>{},history);
  assert.equal(result.analysisVersion,2);
  const c=result.candidates.find(c=>c.config.exitPercent===1)!;
  assert.ok(Math.abs(c.training.bestTradeMaxGainPercent!-4)<1e-10);
  assert.equal(c.training.worstTradeDrawdownPercent,0);
  assert.equal(c.training.wins,0);assert.equal(c.training.losses,1);assert.equal(c.training.daysWithEntry,1);
  assert.equal(c.training.bestDayPercent,c.training.netPnlPercent);assert.equal(c.training.worstDayPercent,c.training.netPnlPercent);
  const rows=parseCsv(optimizationResultsCsv(result,[c]));
  assert.equal(rows[0].length,rows[1].length);
  const cells=Object.fromEntries(rows[0].map((h,i)=>[h,rows[1][i]]));
  assert.equal(cells.moneda,'EXPORTUSDT');assert.equal(cells.desde,request.dateFrom);assert.equal(cells.hasta,request.dateTo);
  assert.ok(Math.abs(Number(cells.mayor_subida_desde_entrada_seleccion)-4)<1e-10);assert.equal(cells.mayor_caida_desde_entrada_seleccion,'0');
  assert.ok(Math.abs(Number(cells.resultado_total_periodo)-(c.training.netPnlPercent+c.validation!.netPnlPercent))<1e-8);
  for(const removed of ['combinacion_id','busqueda_id','configuracion_completa_json','filtros_y_orden_json','filas_exportadas','capital_configurado','version_analisis'])assert.equal(rows[0].includes(removed),false);
  assert.ok(rows[0].length<55);
  const market=parseCsv(optimizationMarketCsv(result));assert.equal(market.length,3);
  const m=Object.fromEntries(market[0].map((h,i)=>[h,market[1][i]]));
  assert.equal(m.precio_maximo,'104');assert.equal(m.precio_minimo,'99');assert.ok(Math.abs(Number(m.mayor_subida_desde_inicio_porcentaje)-4)<1e-10);
  assert.ok(Math.abs(Number(m.mayor_caida_desde_inicio_porcentaje)+1)<1e-10);
  assert.equal(m.grupo,'seleccion');assert.equal(market[2][4],'comprobacion');
  assert.equal(optimizationExportBasename(result),'combinaciones_EXPORTUSDT_2026-10-05_a_2026-10-06_103000-103008');
  assert.equal(optimizationExportBasename({...result,effectiveDateTo:request.dateFrom,request:{...request,dateTo:request.dateFrom}}),'combinaciones_EXPORTUSDT_2026-10-05_103000-103008');
  const guide=optimizationAnalysisGuide(result,[c],{filters:{...emptyOptimizationFilters(),eligible:'yes'},sort:{column:'total',direction:-1}});
  for(const phrase of ['Selección (antes entrenamiento)','comprobación (antes validación)','no es promedio ni capital compuesto','no respecto a un máximo posterior','"eligible":"yes"','2026-10-06','resultado_total_periodo:'])assert.ok(guide.includes(phrase),phrase);
});
test('old results leave unavailable metrics blank and guide requests a new search',async()=>{
  const result=await runOptimization(optimizationPlan(request),new AbortController().signal,()=>{},history);
  delete result.analysisVersion;delete result.marketDays;
  const c=result.candidates[0];delete c.training.bestTradeMaxGainPercent;
  const rows=parseCsv(optimizationResultsCsv(result,[c])),index=rows[0].indexOf('mayor_subida_desde_entrada_seleccion');
  assert.equal(rows[1][index],'');
  assert.match(optimizationAnalysisGuide(result,[c],{filters:emptyOptimizationFilters(),sort:{column:'rank',direction:1}}),/Resultado antiguo/);
});
