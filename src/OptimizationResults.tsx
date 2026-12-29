import { Pager } from './BacktestReport';
import { useMemo, useRef, useState } from 'react';
import type { BotConfig } from '../shared/types';
import { optimizationFields, type OptimizationCandidate, type OptimizationField, type OptimizationResult } from '../shared/backtest-optimization';
import { emptyOptimizationFilters, optimizationPeriodTotal, optimizationResultsView, type OptimizationNumericColumn, type OptimizationSortColumn } from '../shared/optimization-results';
import { NumericInput } from './NumericInput';
import type { OptimizationExportView } from '../shared/optimization-export';
import { optimizationFieldValue } from '../shared/backtest-optimization';
import { effectiveEntryConfig } from '../shared/config-migration';

const formatter=new Intl.NumberFormat('es-CL',{minimumFractionDigits:2,maximumFractionDigits:2});
const number=(value:number)=>formatter.format(value);
const percent=(value:number)=>`${value>0?'+':''}${number(value)}%`;
const baseColumns:{key:OptimizationSortColumn;label:string}[]=[
  {key:'rank',label:'Puesto'},{key:'total',label:'Resultado total del período (%)'},{key:'buy',label:'Trailing BUY (%)'},{key:'sell',label:'Salida (%)'},
  {key:'activation',label:'Activation Price'},{key:'exitMode',label:'Tipo de salida'},
  {key:'training',label:'Resultado diario · días de selección'},{key:'validation',label:'Resultado diario · días de comprobación'},
  {key:'trainingTrades',label:'Ops. cerradas · selección'},{key:'validationTrades',label:'Ops. cerradas · comprobación'},
  {key:'drawdown',label:'Retroceso por operación'},{key:'winRate',label:'Acierto neto'},{key:'totalTrades',label:'Operaciones cerradas · período completo'}
];
interface Props {
  result:OptimizationResult;running:boolean;currentConfig:BotConfig;
  onSelect:(candidate:OptimizationCandidate)=>void;onExport:(candidates:OptimizationCandidate[],view:OptimizationExportView)=>void;
}
export function OptimizationResults({result,running,currentConfig,onSelect,onExport}:Props){
  const [filters,setFilters]=useState(emptyOptimizationFilters),[sort,setSort]=useState<{column:OptimizationSortColumn;direction:1|-1}>({column:'rank',direction:1});
  const view=useMemo(()=>optimizationResultsView(result.candidates,filters,sort),[result.candidates,filters,sort]);
  const [page,setPage]=useState(0);
  const scroll=useRef<HTMLDivElement>(null);
  const pageSize=50;
  function changePage(value:number){setPage(value);if(scroll.current)scroll.current.scrollTop=0;}
  const rows=view.candidates.slice(page*pageSize,(page+1)*pageSize);
  const mismatch=result.request.config.symbol!==currentConfig.symbol||!!result.request.config.loop!==!!currentConfig.loop;
  const pager=<Pager page={page} count={view.candidates.length} size={pageSize} onPage={changePage}/>;
  const hasDrop=result.candidates.some(candidate=>candidate.config.cancelDropPercent!==undefined);
  const hasPursuit=result.candidates.some(candidate=>!!candidate.config.pursuit&&!candidate.config.pursuitOnly);
  const columns=[...baseColumns.slice(0,6),...(hasDrop?[{key:'drop' as const,label:'Caída (%)'}]:[]),...(hasPursuit?[{key:'pursuitBuy' as const,label:'BUY persecución (%)'},{key:'pursuitSell' as const,label:'Salida persecución (%)'},{key:'pursuitActivation' as const,label:'Activación persecución'}]:[]),...baseColumns.slice(6)];
  const range=(column:OptimizationNumericColumn,label:string)=>{
    const value=filters.ranges[column]??{min:'',max:''};
    return <div className="optimizer-column-range">{(['min','max'] as const).map(bound=><NumericInput key={bound} aria-label={`${bound==='min'?'Mínimo':'Máximo'} ${label}`} placeholder={bound==='min'?'Mín.':'Máx.'} step="any" value={value[bound]} onChange={event=>{const text=event.target.value;changePage(0);setFilters(previous=>({...previous,ranges:{...previous.ranges,[column]:{...value,[bound]:text}}}));}}/>)}</div>;
  };
  return <>
    <div className="optimizer-results-controls">
      <button type="button" className="button secondary" onClick={()=>{changePage(0);setFilters(emptyOptimizationFilters());}}>Limpiar filtros</button>
      <button type="button" className="button secondary" disabled={view.invalid} onClick={()=>onExport(view.candidates,{filters,sort})}>Descargar informe completo (.md)</button>
    </div>
    <p className="hint" role="status">{view.candidates.length} de {result.candidates.length} combinaciones coinciden con los filtros. Ordenar y descargar incluye todas las coincidencias, incluso las de otras páginas.</p>
    {view.invalid&&<p className="alert" role="alert">Revisa los filtros: los límites deben ser números y el mínimo no puede superar al máximo.</p>}
    {mismatch&&<p className="notice">Esta búsqueda corresponde a otra moneda o modalidad. Carga la configuración de origen para probar una fila.</p>}
    {pager}
    <div className="optimizer-table-scroll" ref={scroll} tabIndex={0} role="region" aria-label="Clasificación de combinaciones"><table className="backtest-table optimizer-results-table"><caption className="sr-only">Resultados de combinaciones con filtros y orden por columna</caption><thead><tr><th scope="col">Acción</th>{columns.map(column=><th key={column.key} scope="col" aria-sort={sort.column===column.key?sort.direction===1?'ascending':'descending':'none'}><button type="button" className="sort-button" onClick={()=>{changePage(0);setSort(previous=>({column:column.key,direction:previous.column===column.key&&previous.direction===1?-1:1}));}}>{column.label}{sort.column===column.key?sort.direction===1?' ↑':' ↓':''}</button></th>)}</tr>
      <tr className="optimizer-filter-row"><td/>{columns.map(column=><td key={column.key}>{column.key==='exitMode'?<select aria-label="Filtrar tipo de salida" value={filters.exitMode} onChange={event=>{changePage(0);setFilters(previous=>({...previous,exitMode:event.target.value as typeof previous.exitMode}));}}><option value="all">Todas</option><option value="trailing">Trailing SELL</option><option value="stop">Stop Loss</option></select>:<>{column.key==='activation'&&<select aria-label="Filtrar modo de Activation Price" value={filters.activationMode} onChange={event=>{changePage(0);setFilters(previous=>({...previous,activationMode:event.target.value as typeof previous.activationMode}));}}><option value="all">Todos</option><option value="percent">Porcentaje</option><option value="price">Precio USDT</option><option value="none">Sin activación</option></select>}{range(column.key,column.label)}</>}</td>)}</tr></thead>
      <tbody>{rows.map(candidate=>{const c=candidate.config,entry=effectiveEntryConfig(c),total=optimizationPeriodTotal(candidate);return <tr key={candidate.id}>
        <td><button type="button" className="button secondary" disabled={running||mismatch||c.symbol!==currentConfig.symbol||!!c.loop!==!!currentConfig.loop} onClick={()=>onSelect(candidate)}>Probar esta combinación</button></td>
        <td>{view.ranks.get(candidate.id)}</td>
        <td className={total<0?'negative':total>0?'positive':''}><strong>{percent(total)}</strong><small>{candidate.training.completedTrades+(candidate.validation?.completedTrades??0)} cerradas · {candidate.training.openTrades+(candidate.validation?.openTrades??0)} abiertas</small></td>
        <td><strong>{number(entry.entryTrailingPercent)}%</strong>{c.pullback&&<small>Pullback: subida {number(c.pullback.minRisePercent)}–{number(c.pullback.maxRisePercent)}% · caída {number(c.pullback.minDropPercent)}–{number(c.pullback.maxDropPercent)}% · BUY {number(c.pullback.entryTrailingPercent)}% · {c.pullback.exitMode} {number(c.pullback.exitPercent)}%</small>}{c.pursuitOnly&&<small>Solo rebotes</small>}<small>{(Object.keys(result.request.variations) as OptimizationField[]).filter(field=>!['entryTrailingPercent','exitPercent','activationValue','cancelDropPercent','pursuitEntryTrailingPercent','pursuitExitPercent','pursuitActivationValue'].includes(field)).map(field=>`${optimizationFields[field].label}: ${optimizationFieldValue(c,field)??'—'}`).join(' · ')}</small></td>
        <td>{number(entry.exitPercent)}%</td><td>{entry.activationMode==='none'?'Sin activación':entry.activationMode==='percent'?`${number(entry.activationValue)}%`:`${number(entry.activationValue)} USDT`}</td>
        <td>{entry.exitMode==='stop'?'Stop Loss':'Trailing SELL'}</td>
        {hasDrop&&<td>{c.cancelDropPercent===undefined?'—':`${number(c.cancelDropPercent)}%`}</td>}
        {hasPursuit&&<><td>{c.pursuit?`${number(c.pursuit.entryTrailingPercent)}%`:'—'}</td><td>{c.pursuit?<>{number(c.pursuit.exitPercent)}%<small>{c.pursuit.exitMode==='stop'?'Stop Loss':'Trailing SELL'}</small></>:'—'}</td><td>{!c.pursuit?'—':(c.pursuit.activationMode??'none')==='none'?'Sin activación':`${number(c.pursuit.activationValue??0)}${c.pursuit.activationMode==='price'?' USDT':'%'}`}</td></>}
        <td className={candidate.training.averageDailyNetPercent<0?'negative':'positive'}>{percent(candidate.training.averageDailyNetPercent)}<small>Total: {percent(candidate.training.netPnlPercent)} · Abiertas: {candidate.training.openTrades}</small></td>
        <td className={(candidate.validation?.averageDailyNetPercent??0)<0?'negative':'positive'}>{candidate.validation?percent(candidate.validation.averageDailyNetPercent):'—'}{candidate.validation&&<small>Total: {percent(candidate.validation.netPnlPercent)} · Abiertas: {candidate.validation.openTrades}</small>}</td>
        <td>{candidate.training.completedTrades}</td><td>{candidate.validation?.completedTrades??'—'}</td><td className="negative">{percent(candidate.training.worstTradeDrawdownPercent)}</td><td>{number(candidate.training.winRate)}%</td><td>{candidate.training.completedTrades+(candidate.validation?.completedTrades??0)}</td>
      </tr>;})}{!rows.length&&<tr><td colSpan={columns.length+1}>No hay combinaciones que coincidan con los filtros.</td></tr>}</tbody></table></div>{pager}
    <p className="hint">Puedes usar el mínimo de la columna «Operaciones cerradas · período completo» si quieres excluir pocas operaciones. Las compras abiertas siguen contando en el resultado total. El informe incluye todas las filas filtradas en el orden elegido. El puesto conserva el ranking original de los días de selección; filtrar y ordenar no vuelve a ejecutar la búsqueda.</p>
    <p className="hint">El único archivo .md reúne resultados, datos diarios del mercado y guía de interpretación, con los filtros usados y los límites de la simulación.</p>
  </>;
}
