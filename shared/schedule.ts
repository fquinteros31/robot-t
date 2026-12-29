export const CHILE_ZONE='America/Santiago';
const formatter=new Intl.DateTimeFormat('en-CA',{timeZone:CHILE_ZONE,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
export function chileLocal(date:Date,seconds=false):string {
  const p=Object.fromEntries(formatter.formatToParts(date).map(v=>[v.type,v.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}${seconds?`:${p.second}`:''}`;
}
export function defaultChileSchedule(now=new Date()):string {
  const day=chileLocal(now).slice(0,10);const today=`${day}T10:29:50`;
  if(Date.parse(chileToUtc(today))>now.getTime())return today;
  const next=new Date(`${day}T12:00:00Z`);next.setUTCDate(next.getUTCDate()+1);
  return `${next.toISOString().slice(0,10)}T10:29:50`;
}
export const DEFAULT_CHILE_START_TIME='10:29:50';
export function isValidChileTime(value:string):boolean {
  const match=/^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value);
  if(!match)return false;
  const hour=Number(match[1]),minute=Number(match[2]),second=match[3]===undefined?0:Number(match[3]);
  return hour>=0&&hour<=23&&minute>=0&&minute<=59&&second>=0&&second<=59;
}
export function isValidChileSchedule(value:string):boolean {
  if(!value.includes('T'))return isValidChileTime(value);
  const parts=value.split('T');
  if(parts.length!==2||!/^\d{4}-\d{2}-\d{2}$/.test(parts[0])||!isValidChileTime(parts[1]))return false;
  const [year,month,day]=parts[0].split('-').map(Number);
  const date=new Date(Date.UTC(year,month-1,day));
  return date.getUTCFullYear()===year&&date.getUTCMonth()===month-1&&date.getUTCDate()===day;
}
export function chileStartTime(value:string):string {
  const time=value.includes('T')?value.split('T')[1]:value;
  if(!isValidChileTime(time))throw new Error('Selecciona una hora válida de Chile');
  return time.length===5?`${time}:00`:time;
}
export function todayChileSchedule(time:string,now=new Date()):string {return `${chileLocal(now,true).slice(0,10)}T${chileStartTime(time)}`;}
export function chileToUtc(local:string):string {
  if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(local))throw new Error('Selecciona una fecha y hora válidas de Chile');
  const normalized=local.length===16?`${local}:00`:local;
  const nominal=Date.parse(`${normalized}Z`);if(!Number.isFinite(nominal))throw new Error('Fecha inválida');
  // Match against the IANA zone instead of assuming a fixed UTC-3/UTC-4 offset.
  const matches:string[]=[];
  for(let offset=-14*60;offset<=14*60;offset+=15){const candidate=new Date(nominal+offset*60_000);if(chileLocal(candidate,true)===normalized)matches.push(candidate.toISOString());}
  if(matches.length===0)throw new Error('Esa hora no existe en Chile por el cambio de horario o la fecha es inválida');
  if(matches.length>1)throw new Error('Esa hora se repite por el cambio de horario de Chile. Selecciona otra hora');
  return matches[0];
}
export const START_GRACE_MS=60_000;
/** Etiqueta completa en Chile para un inicio programado: «30 dic 2026 · 10:29:50 Chile». */
export function chileScheduleLabel(value:string,now=new Date()):string {
  const local=value.includes('T')?value:todayChileSchedule(value,now);
  const instant=new Date(chileToUtc(local));
  const day=new Intl.DateTimeFormat('es-CL',{timeZone:CHILE_ZONE,day:'numeric',month:'short',year:'numeric'}).format(instant).replace(/\./g,'');
  const time=new Intl.DateTimeFormat('es-CL',{timeZone:CHILE_ZONE,hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).format(instant);
  return `${day} · ${time} Chile`;
}
