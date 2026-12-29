import { displayNumber, displayUsdt } from './format-number';
import type { StopProtectionProfile } from '../shared/stop-protection';
import { isActiveRun } from '../shared/execution-state';
import type { Bot, BotConfig, Environment } from '../shared/types';
import { chileStartTime } from '../shared/schedule';
import { apiErrorCode, presentationForApiCode } from '../shared/request-errors';

export const fmt=(v:string|number|undefined,digits=2)=>displayNumber(v,digits,digits);
export const money=(v:string|number|undefined)=>`${displayUsdt(v)} USDT`;
export const date=(v:string)=>new Date(v).toLocaleString('es-CL',{dateStyle:'short',timeStyle:'medium',timeZone:'America/Santiago'});
export const state:Record<Bot['status'],string>={SCHEDULED:'Programado',SCHEDULE_MISSED:'Inicio omitido',CREATING:'Validando',ENTRY_PENDING:'Orden enviada sin confirmar',ENTRY_PARTIALLY_FILLED:'Compra parcial',ENTRY_FILLED:'Compra confirmada',EXIT_CREATING:'Protección pendiente',MONITORING_ONLY:'Solo observación',COMPLETED:'Finalizado',ERROR:'Requiere atención',CANCELLED:'Cancelado',ATTEMPT_RESTARTED:'Reinicio de intento',WAITING_SIGNAL:'Observando rebotes',WAITING_START:'Esperando envío',WAITING_DROP:'Esperando caída'};
export const compactState:Record<Bot['status'],string>={WAITING_SIGNAL:'Observando rebotes',WAITING_START:'Esperando envío',SCHEDULED:'Programado',SCHEDULE_MISSED:'Omitido',CREATING:'Validando',ENTRY_PENDING:'Sin confirmar',ENTRY_PARTIALLY_FILLED:'Compra parcial',ENTRY_FILLED:'Comprado',EXIT_CREATING:'Protección pendiente',MONITORING_ONLY:'Solo observación',COMPLETED:'Finalizado',ERROR:'Atención',CANCELLED:'Cancelado',ATTEMPT_RESTARTED:'Reinicio de intento',WAITING_DROP:'Esperando caída'};
export const environmentName:Record<Environment,string>={demo:'Prueba local',testnet:'Binance Testnet',real:'Binance Real'};
export function Icon({name,size=20}:{name:string;size?:number}){const paths:Record<string,React.ReactNode>={grid:<><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></>,chart:<><path d="M4 19V5M4 19h16"/><path d="m7 15 4-4 3 2 5-7"/></>,clock:<><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></>,settings:<><path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="3"/><circle cx="16" cy="17" r="3"/></>,book:<><path d="M4 5a3 3 0 0 1 3-3h5v18H7a3 3 0 0 0-3 3z"/><path d="M20 5a3 3 0 0 0-3-3h-5v18h5a3 3 0 0 1 3 3z"/></>,plus:<path d="M12 5v14M5 12h14"/>,arrow:<path d="M5 12h14m-5-5 5 5-5 5"/>,shield:<><path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6z"/><path d="m8 12 3 3 5-6"/></>,close:<path d="m6 6 12 12M6 18 18 6"/>,wallet:<><rect x="3" y="5" width="18" height="15" rx="3"/><path d="M3 9h18m-5 5h2"/></>,bot:<><rect x="4" y="7" width="16" height="13" rx="4"/><path d="M12 3v4M8 12v2m8-2v2M9 17h6"/></>,alert:<><path d="M12 4 21 20H3z"/><path d="M12 10v5m0 2.5v.5"/></>,info:<><circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10v.5"/></>,check:<path d="m4 12.5 5 5L20 6.5"/>};return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]??paths.bot}</svg>;}
export function Alert({children,onClose}:{children:React.ReactNode;onClose?:()=>void}){return <div className={`alert ${onClose?'dismissible-alert':''}`} role="alert"><div><Icon name="alert" size={15}/> {children}</div>{onClose&&<button type="button" className="icon-button" aria-label="Cerrar error" onClick={onClose}><Icon name="close" size={16}/></button>}</div>;}

/**
 * M42: el texto visible en español se conserva tal como llega; el código
 * estable solo aporta una presentación canónica cuando no hay texto. La
 * decisión ante el fallo nunca se toma comparando este texto.
 */
export function apiErrorPresentation(error:unknown):string{
  const serverText=error instanceof Error?error.message:'';
  if(serverText)return serverText;
  return presentationForApiCode(apiErrorCode(error))??'No se pudo completar la solicitud';
}
export function StatusMessage({variant,title,description,action,updatedAt}:{variant:'loading'|'empty'|'error'|'stale';title:string;description?:React.ReactNode;action?:React.ReactNode;updatedAt?:string}){
  const icon=variant==='error'?'alert':variant==='stale'?'clock':variant==='empty'?'info':'clock';
  return <div className={`${variant==='error'?'alert':''} status-message status-message-${variant}`.trim()} role={variant==='error'?'alert':'status'}>
    <Icon name={icon} size={16}/> <strong>{title}</strong>
    {description&&<div>{description}</div>}
    {updatedAt&&<small className="hint">Última lectura válida: {updatedAt}</small>}
    {action&&<div className="status-message-action">{action}</div>}
  </div>;
}
export interface Profile {environment:'testnet'|'real';configured:boolean;apiKey:string|null;activeBots:boolean;selectionVersion?:string|null;}
export interface ConnectionInfo {environment:Environment;configured:boolean;linked?:boolean;accountLabel:string;selectionVersion:string;}
export interface Settings {
  stopProtectionProfiles?:StopProtectionProfile[];
  marketOpeningTime?:string;
  environment:Environment;
  configured:boolean;
  profiles:Profile[];
  availableModes:Record<Environment,boolean>;
  profile?:{profileId:string;name:string;role:'owner'};
  connections?:ConnectionInfo[];
  vps?:{realEnabled:boolean;maxOrderUsdt?:number;maxExposureUsdt?:number};
}
export const finished=(b:Bot)=>!isActiveRun(b);
export const defaultConfig:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:200,reservePercent:0,startDelaySeconds:0,entryTrailingPercent:0.5,activationMode:'none',activationValue:0,cancelDropPercent:3,cancelAfterMinutes:120,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false};
export const repeatDefaultConfig:BotConfig={...defaultConfig,startDelaySeconds:undefined,cancelRisePercent:undefined,reservePercent:0,loop:true,loopBuyWaitMinutes:0,loopMaxBuys:2,loopEntryTimeoutSeconds:120,capital:50,entryTrailingPercent:2,activationValue:0,cancelDropPercent:undefined,exitPercent:1,cancelAfterMinutes:undefined};
export const configuredStart=(value?:string)=>value?chileStartTime(value):undefined;
export const chileDayFormatter=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Santiago',year:'numeric',month:'2-digit',day:'2-digit'});
export function chileDay(value:string){const parts=Object.fromEntries(chileDayFormatter.formatToParts(new Date(value)).map(p=>[p.type,p.value]));return `${parts.year}-${parts.month}-${parts.day}`;}
