import type { OptimizationCandidate } from './backtest-optimization';
import { effectiveEntryConfig } from './config-migration';

export type OptimizationNumericColumn='rank'|'buy'|'sell'|'activation'|'drop'|'pursuitBuy'|'pursuitSell'|'pursuitActivation'|'total'|'training'|'validation'|'trainingTrades'|'validationTrades'|'drawdown'|'winRate'|'totalTrades';
export type OptimizationSortColumn=OptimizationNumericColumn|'exitMode';
export interface OptimizationFilters {
  ranges:Partial<Record<OptimizationNumericColumn,{min:string;max:string}>>;
  text:string;exitMode:'all'|'trailing'|'stop';activationMode:'all'|'none'|'percent'|'price';eligible:'all'|'yes'|'no';
}
export const emptyOptimizationFilters=():OptimizationFilters=>({ranges:{},text:'',exitMode:'all',activationMode:'all',eligible:'all'});
export function optimizationPeriodTotal(candidate:OptimizationCandidate){return candidate.training.netPnlPercent+(candidate.validation?.netPnlPercent??0);}
export function optimizationColumnValue(candidate:OptimizationCandidate,column:OptimizationSortColumn,rank:number):number|string|undefined{
  const {config,training,validation}=candidate;
  const entry=effectiveEntryConfig(config);
  switch(column){
    case 'rank':return rank;
    case 'buy':return entry.entryTrailingPercent;
    case 'sell':return entry.exitPercent;
    case 'activation':return entry.activationMode==='none'?0:entry.activationValue;
    case 'exitMode':return entry.exitMode;
    case 'drop':return config.cancelDropPercent;
    case 'pursuitBuy':return config.pursuit?.entryTrailingPercent;
    case 'pursuitSell':return config.pursuit?.exitPercent;
    case 'pursuitActivation':return !config.pursuit?undefined:(config.pursuit.activationMode??'none')==='none'?0:config.pursuit.activationValue;
    case 'total':return optimizationPeriodTotal(candidate);
    case 'training':return training.averageDailyNetPercent;
    case 'validation':return validation?.averageDailyNetPercent;
    case 'trainingTrades':return training.completedTrades;
    case 'validationTrades':return validation?.completedTrades;
    case 'totalTrades':return training.completedTrades+(validation?.completedTrades??0);
    case 'drawdown':return training.worstTradeDrawdownPercent;
    case 'winRate':return training.winRate;
  }
}
function bound(value:string){return value.trim()?Number(value.trim().replace(',','.')):undefined;}
export function optimizationResultsView(candidates:OptimizationCandidate[],filters:OptimizationFilters,sort:{column:OptimizationSortColumn;direction:1|-1}){
  const ranks=new Map(candidates.map((candidate,index)=>[candidate.id,index+1]));
  const ranges=Object.entries(filters.ranges).map(([column,range])=>({column:column as OptimizationNumericColumn,min:bound(range!.min),max:bound(range!.max)}));
  const invalid=ranges.some(({min,max})=>min!==undefined&&!Number.isFinite(min)||max!==undefined&&!Number.isFinite(max)||min!==undefined&&max!==undefined&&min>max);
  if(invalid)return {candidates:[],ranks,invalid:true};
  const search=filters.text.trim().toLocaleLowerCase('es');
  const rows=candidates.filter(candidate=>{
    const entry=effectiveEntryConfig(candidate.config);
    if(filters.eligible!=='all'&&candidate.eligible!==(filters.eligible==='yes'))return false;
    if(filters.exitMode!=='all'&&entry.exitMode!==filters.exitMode)return false;
    if(filters.activationMode!=='all'&&entry.activationMode!==filters.activationMode)return false;
    if(search&&!JSON.stringify(candidate.config).toLocaleLowerCase('es').includes(search))return false;
    return ranges.every(({column,min,max})=>{
      if(min===undefined&&max===undefined)return true;
      const value=optimizationColumnValue(candidate,column,ranks.get(candidate.id)!);
      return typeof value==='number'&&(min===undefined||value>=min)&&(max===undefined||value<=max);
    });
  }).sort((a,b)=>{
    const av=optimizationColumnValue(a,sort.column,ranks.get(a.id)!),bv=optimizationColumnValue(b,sort.column,ranks.get(b.id)!);
    // Missing validation or activation data always sorts last, in either direction.
    if(av===undefined||bv===undefined)return av===bv?ranks.get(a.id)!-ranks.get(b.id)!:av===undefined?1:-1;
    const compared=typeof av==='number'&&typeof bv==='number'?av-bv:String(av).localeCompare(String(bv),'es');
    return compared*sort.direction||ranks.get(a.id)!-ranks.get(b.id)!;
  });
  return {candidates:rows,ranks,invalid:false};
}
