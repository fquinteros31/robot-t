export interface BStock {symbol:string;name:string;status:string;}
export const classification=(value:number)=>value>=80?'MUY FAVORABLE':value>=72?'FAVORABLE':value>=60?'NORMAL':'DÉBIL';
export interface BStockStats {
  version?:number;retorno_1d?:number;retorno_3d?:number;movimiento_fuerte_5d?:boolean;probabilityReason?:string;
  at:string;price:number;low?:number;distance?:number;warning?:string;
  returnPercent?:number;fromPrice?:number;toPrice?:number;fromAt?:string;toAt?:string;
  redStreak:number;greenStreak:number;streakComplete:boolean;probability?:number;volume:number;
}
export interface BStockComparison {at:string;version?:number;returnPercent:number;fromPrice:number;toPrice:number;fromAt:string;toAt:string;lowDistance?:number;peakRise?:number;retracement?:number;}
export function visibleRetracement(peakRise:number|undefined,retracement:number|undefined,threshold:number){
  return peakRise!==undefined&&peakRise-threshold>1e-9?retracement:undefined;
}
export type BStockSessionState='live'|'closed'|'out-of-session'|'pending'|'error'|'paused';
export interface BStockMetric {
  stats?:BStockStats;error?:string;pending:boolean;
  session?:BStockComparison;sessionState?:BStockSessionState;sessionPending?:boolean;sessionError?:string;price?:number;priceAt?:string;
  lowPending?:boolean;lowError?:string;
  comparison?:BStockComparison;comparisonError?:string;comparisonPending:boolean;
  historical?:BStockHistory;historyPending?:boolean;historyError?:string;
}
export interface BStockHistory {high:number;low:number;firstOpen:number;lastOpen:number;at:string;}
export function historyDistances(history?:BStockHistory,price?:number){
  if(!history)return;
  const current=price!==undefined&&Number.isFinite(price)&&price>0?price:undefined;
  const high=Math.max(history.high,current??history.high),low=Math.min(history.low,current??history.low);
  return {high,low,highDistance:current===undefined?undefined:(current/high-1)*100,lowDistance:current===undefined?undefined:(current/low-1)*100};
}
export interface BStocksSnapshot {at?:number;rows:BStock[];warning?:string;}
export type RobotKind='scheduled'|'now'|'repeat';
export interface BStockRobotGroups<T>{scheduled:T[];now:T[];repeat:T[];}
export function buildRobotIndex<T extends {config:{symbol:string;loop?:boolean;scheduledLocal?:string}}>(presets:readonly T[]):Map<string,BStockRobotGroups<T>>{
  const index=new Map<string,BStockRobotGroups<T>>();
  for(const preset of presets){
    const symbol=preset.config.symbol;if(!symbol)continue;
    let groups=index.get(symbol);
    if(!groups){groups={scheduled:[],now:[],repeat:[]};index.set(symbol,groups);}
    groups[preset.config.loop?'repeat':preset.config.scheduledLocal?'scheduled':'now'].push(preset);
  }
  return index;
}
export function hasAnyRobot<T>(groups:BStockRobotGroups<T>|undefined):boolean{
  return !!groups&&(groups.scheduled.length>0||groups.now.length>0||groups.repeat.length>0);
}
export interface BStockFilters{days:string;day:string;start:string;end:string;now:boolean;peakThreshold:string;}
export const isValidBStockDays=(value:string)=>Number.isInteger(Number(value))&&Number(value)>=1&&Number(value)<=90;
export const isValidBStockThreshold=(value:string)=>value.trim()!==''&&Number.isFinite(Number(value))&&Number(value)>=0;
export const isValidBStockTime=(value:string)=>/^([01]\d|2[0-3]):[0-5]\d$/.test(value);
export function parseBStockFilters(raw:{days?:string|null;start?:string|null;end?:string|null;now?:string|null;peakThreshold?:string|null},today:string):BStockFilters{
  return {days:raw.days&&isValidBStockDays(raw.days)?raw.days:'7',day:today,
    start:raw.start&&isValidBStockTime(raw.start)?raw.start:'10:30',
    end:raw.end&&isValidBStockTime(raw.end)?raw.end:'18:00',
    now:raw.now!=='false',
    peakThreshold:raw.peakThreshold&&isValidBStockThreshold(raw.peakThreshold)?raw.peakThreshold:'3'};
}
export interface BStockFilterStorageBackend{getItem(key:string):string|null;setItem(key:string,value:string):void;}
export const BSTOCK_FILTER_STORAGE_KEYS={days:'bstocks-days',start:'bstocks-start',end:'bstocks-end',now:'bstocks-until-now',peakThreshold:'bstocks-peak-threshold'} as const;
export function createBStockFilterStore(backend:BStockFilterStorageBackend,keyFor:(key:string)=>string,today:()=>string){
  const memory=new Map<string,string>();let unavailable=false;
  const read=(field:keyof typeof BSTOCK_FILTER_STORAGE_KEYS)=>{
    const key=keyFor(BSTOCK_FILTER_STORAGE_KEYS[field]);
    if(memory.has(key))return memory.get(key)!;
    try{return backend.getItem(key);}catch{unavailable=true;return null;}
  };
  return {
    get storageUnavailable(){return unavailable;},
    load(){
      return {filters:parseBStockFilters({days:read('days'),start:read('start'),end:read('end'),now:read('now'),peakThreshold:read('peakThreshold')},today()),storageUnavailable:unavailable};
    },
    save(filters:BStockFilters){
      const entries:[keyof typeof BSTOCK_FILTER_STORAGE_KEYS,string][]=[['days',filters.days],['start',filters.start],['end',filters.end],['now',String(filters.now)],['peakThreshold',filters.peakThreshold]];
      for(const [field,value] of entries){
        const key=keyFor(BSTOCK_FILTER_STORAGE_KEYS[field]);memory.set(key,value);
        try{backend.setItem(key,value);}catch{unavailable=true;}
      }
      return !unavailable;
    },
  };
}
export type BStockFilterStore=ReturnType<typeof createBStockFilterStore>;
export const isMissingBStockSortValue=(value:string|number|undefined)=>value===undefined||typeof value==='number'&&!Number.isFinite(value);
export function compareBStockSortValues(x:string|number|undefined,y:string|number|undefined,direction:1|-1){
  const xMissing=isMissingBStockSortValue(x),yMissing=isMissingBStockSortValue(y);
  if(xMissing!==yMissing)return xMissing?1:-1;
  if(xMissing)return 0;
  const difference=typeof x==='string'&&typeof y==='string'?x.localeCompare(y,'es',{numeric:true}):Number(x)-Number(y);
  return difference*direction;
}
export function formatBStockDataAge(at:string|number|undefined,nowMs:number):string|undefined{
  if(at===undefined)return;
  const time=typeof at==='number'?at:Date.parse(at);
  if(!Number.isFinite(time)||!Number.isFinite(nowMs))return;
  const seconds=Math.max(0,Math.floor((nowMs-time)/1000));
  if(seconds<60)return seconds<10?'hace pocos segundos':`hace ${seconds} s`;
  const minutes=Math.floor(seconds/60);if(minutes<60)return `hace ${minutes} min`;
  const hours=Math.floor(minutes/60);if(hours<24)return `hace ${hours} h`;
  return `hace ${Math.floor(hours/24)} d`;
}
