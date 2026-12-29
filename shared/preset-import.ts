import { presetIdentity } from './robot-kind';
import type { BotConfig, Environment, RobotPreset } from './types';

export const MAX_CSV_IMPORT_ROWS=500;
export const MAX_CSV_IMPORT_BYTES=512*1024;

export interface PresetImportInput {
  sortOrder:number;
  environment:Environment;
  config:BotConfig;
  afterSalePositionId?:string|null;
  afterSaleExternal?:RobotPreset['afterSaleExternal'];
}

export interface CsvImportRowPreview {
  rowNumber:number;
  identity:string;
  symbol:string;
  environment:Environment;
  existingEnvironment?:Environment;
  existingId?:string;
  existingRevision?:number;
  action:'create'|'update'|'conflict';
  changes:string[];
  conflicts:string[];
  warnings:string[];
}

export interface CsvImportPreview {
  rows:CsvImportRowPreview[];
  created:number;
  updated:number;
  conflicts:number;
  jsonBytes:number;
  limitsExceeded:string[];
}

function formatCapital(config:BotConfig){
  return config.capitalMode==='percent'?`${config.capital} %`:`${config.capital} USDT`;
}

function formatStart(config:BotConfig){
  return config.scheduledLocal?`${config.scheduledLocal} Chile`:'Ahora';
}

function describeChanges(existing:RobotPreset,incoming:PresetImportInput):{changes:string[];warnings:string[]}{
  const changes:string[]=[];
  const warnings:string[]=[];
  if(existing.sortOrder!==incoming.sortOrder)changes.push(`N.º ${existing.sortOrder} → ${incoming.sortOrder}`);
  if(existing.config.capitalMode!==incoming.config.capitalMode||existing.config.capital!==incoming.config.capital){
    changes.push(`Capital ${formatCapital(existing.config)} → ${formatCapital(incoming.config)}`);
    if(existing.config.capitalMode==='percent'&&incoming.config.capitalMode==='amount'){
      warnings.push('Convierte porcentaje a monto fijo en USDT');
    }
  }
  if((existing.config.scheduledLocal??'')!==(incoming.config.scheduledLocal??'')){
    changes.push(`Inicio ${formatStart(existing.config)} → ${formatStart(incoming.config)}`);
  }
  if(existing.config.entryTrailingPercent!==incoming.config.entryTrailingPercent){
    changes.push(`Trailing BUY ${existing.config.entryTrailingPercent}% → ${incoming.config.entryTrailingPercent}%`);
  }
  if(existing.config.exitMode!==incoming.config.exitMode||existing.config.exitPercent!==incoming.config.exitPercent){
    changes.push(`Salida ${existing.config.exitMode} ${existing.config.exitPercent}% → ${incoming.config.exitMode} ${incoming.config.exitPercent}%`);
  }
  if(existing.config.activationMode!==incoming.config.activationMode||existing.config.activationValue!==incoming.config.activationValue){
    changes.push(`Activación ${existing.config.activationMode}:${existing.config.activationValue} → ${incoming.config.activationMode}:${incoming.config.activationValue}`);
  }
  if(!changes.length&&JSON.stringify(existing.config)!==JSON.stringify(incoming.config)){
    changes.push('Actualiza otros parámetros de configuración');
  }
  return {changes,warnings};
}

export function estimateJsonBytes(value:unknown):number{
  const json=JSON.stringify(value);
  return new TextEncoder().encode(json).length;
}

export interface CsvImportBody {
  presets: PresetImportInput[];
  expected: Array<{id?:string;revision?:number;rowNumber:number}>;
}

/** Construye una sola vez el cuerpo final del envío, incluyendo `expected`. */
export function buildCsvImportBody(
  rows: PresetImportInput[],
  previewRows: ReadonlyArray<Pick<CsvImportRowPreview,'existingId'|'existingRevision'|'rowNumber'>>,
): CsvImportBody {
  return {
    presets: rows,
    expected: previewRows.map(row=>({id:row.existingId,revision:row.existingRevision,rowNumber:row.rowNumber})),
  };
}

export function hasManualSaleSource(preset:Pick<RobotPreset,'afterSalePositionId'|'afterSaleExternal'>):boolean{
  return Boolean(preset.afterSalePositionId||preset.afterSaleExternal);
}

export function previewPresetImport(
  incoming:PresetImportInput[],
  existing:RobotPreset[],
  options:{
    activePresetIds?:ReadonlySet<string>;
    queuedPresetIds?:ReadonlySet<string>;
    waitingPresetIds?:ReadonlySet<string>;
    busyPresetIds?:ReadonlySet<string>;
    jsonBytes?:number;
  }={},
):CsvImportPreview{
  const jsonBytes=options.jsonBytes??estimateJsonBytes({presets:incoming});
  const limitsExceeded:string[]=[];
  if(incoming.length>MAX_CSV_IMPORT_ROWS)limitsExceeded.push(`El archivo supera el límite de ${MAX_CSV_IMPORT_ROWS} filas (${incoming.length}).`);
  if(jsonBytes>MAX_CSV_IMPORT_BYTES)limitsExceeded.push(`El JSON supera el límite de 512 KiB (${Math.ceil(jsonBytes/1024)} KiB).`);

  const byIdentity=new Map(existing.map(preset=>[presetIdentity(preset.config),preset]));
  const identityCounts=new Map<string,number>();
  for(const row of incoming){
    const identity=presetIdentity(row.config);
    identityCounts.set(identity,(identityCounts.get(identity)??0)+1);
  }

  const rows:CsvImportRowPreview[]=incoming.map((row,index)=>{
    const rowNumber=index+2;
    const identity=presetIdentity(row.config);
    const current=byIdentity.get(identity);
    const conflicts:string[]=[];
    const warnings:string[]=[];
    let changes:string[]=[];

    if((identityCounts.get(identity)??0)>1){
      conflicts.push(`Identidad duplicada dentro del CSV (${identity}).`);
    }
    if(current){
      if(current.environment!==row.environment){
        conflicts.push(`Conflicto de cuenta: el robot existente está en ${current.environment} y el CSV indica ${row.environment}. No se cambia automáticamente.`);
      }
      if(hasManualSaleSource(current)){
        conflicts.push('Tiene una fuente de venta manual vinculada; revísalo individualmente antes de importar.');
      }
      if(current.afterSale||options.waitingPresetIds?.has(current.id)){
        conflicts.push('Tiene una espera de venta activa; cancélala antes de importar.');
      }
      if(current.loopEnabled||options.activePresetIds?.has(current.id)){
        conflicts.push('Tiene una ejecución activa; detenla antes de importar.');
      }
      if(options.queuedPresetIds?.has(current.id)){
        conflicts.push('Tiene una activación en cola; cancélala antes de importar.');
      }
      if(options.busyPresetIds?.has(current.id)){
        conflicts.push('Hay otra solicitud preparando este robot.');
      }
      if(!conflicts.length){
        const diff=describeChanges(current,row);
        changes=diff.changes;
        warnings.push(...diff.warnings);
        if(!changes.length)warnings.push('Sin cambios respecto a la configuración guardada.');
      }
    }else if(hasManualSaleSource(row)){
      warnings.push('Incluye vínculo de venta manual; se validará al confirmar.');
    }

    const action=conflicts.length?'conflict':current?'update':'create';
    return {
      rowNumber,
      identity,
      symbol:row.config.symbol,
      environment:row.environment,
      existingEnvironment:current?.environment,
      existingId:current?.id,
      existingRevision:current?(current.revision??0):undefined,
      action,
      changes,
      conflicts,
      warnings,
    };
  });

  return {
    rows,
    created:rows.filter(row=>row.action==='create').length,
    updated:rows.filter(row=>row.action==='update').length,
    conflicts:rows.filter(row=>row.action==='conflict').length,
    jsonBytes,
    limitsExceeded,
  };
}

/**
 * M42: resultado portable de importar configuraciones y previsualización.
 * Solo conteos y nombres de validación diferida: ningún robot interno,
 * ruta ni credencial viaja en estos cuerpos.
 */
export interface PresetImportResult {
  created:number;
  updated:number;
  total:number;
  deferred?:string[];
  validationDeferred?:boolean;
}

function isRecord(value:unknown):value is Record<string,unknown>{
  return !!value&&typeof value==='object'&&!Array.isArray(value);
}
function nonNegativeInt(value:unknown):number|undefined{
  return typeof value==='number'&&Number.isInteger(value)&&value>=0?value:undefined;
}
function stringList(value:unknown):string[]|undefined{
  return Array.isArray(value)&&value.every(item=>typeof item==='string')?[...value as string[]]:undefined;
}
const IMPORT_ENVIRONMENTS:ReadonlySet<string>=new Set(['demo','testnet','real']);
const IMPORT_ACTIONS:ReadonlySet<string>=new Set(['create','update','conflict']);

function decodeImportPreviewRow(value:unknown):CsvImportRowPreview|undefined{
  if(!isRecord(value))return undefined;
  const rowNumber=nonNegativeInt(value.rowNumber);
  if(rowNumber===undefined||rowNumber<2)return undefined;
  if(typeof value.identity!=='string'||!value.identity.trim())return undefined;
  if(typeof value.symbol!=='string'||!value.symbol.trim())return undefined;
  if(typeof value.environment!=='string'||!IMPORT_ENVIRONMENTS.has(value.environment))return undefined;
  if(!IMPORT_ACTIONS.has(value.action as string))return undefined;
  const changes=stringList(value.changes),conflicts=stringList(value.conflicts),warnings=stringList(value.warnings);
  if(!changes||!conflicts||!warnings)return undefined;
  const existingEnvironment=typeof value.existingEnvironment==='string'&&IMPORT_ENVIRONMENTS.has(value.existingEnvironment)
    ?value.existingEnvironment as Environment:undefined;
  const existingId=typeof value.existingId==='string'&&value.existingId.trim()?value.existingId:undefined;
  const existingRevision=nonNegativeInt(value.existingRevision);
  return {
    rowNumber,
    identity:value.identity,
    symbol:value.symbol,
    environment:value.environment as Environment,
    ...(existingEnvironment?{existingEnvironment}:{}),
    ...(existingId?{existingId}:{}),
    ...(existingRevision!==undefined?{existingRevision}:{}),
    action:value.action as CsvImportRowPreview['action'],
    changes,conflicts,warnings,
  };
}

/** Adaptador runtime de la previsualización; null si el cuerpo no la describe. */
export function decodeCsvImportPreview(value:unknown):CsvImportPreview|null{
  if(!isRecord(value)||!Array.isArray(value.rows))return null;
  const rows:CsvImportRowPreview[]=[];
  for(const entry of value.rows){
    const row=decodeImportPreviewRow(entry);
    if(!row)return null;
    rows.push(row);
  }
  const created=nonNegativeInt(value.created),updated=nonNegativeInt(value.updated),conflicts=nonNegativeInt(value.conflicts);
  const jsonBytes=nonNegativeInt(value.jsonBytes);
  const limitsExceeded=stringList(value.limitsExceeded);
  if(created===undefined||updated===undefined||conflicts===undefined||jsonBytes===undefined||!limitsExceeded)return null;
  if(created!==rows.filter(row=>row.action==='create').length
    ||updated!==rows.filter(row=>row.action==='update').length
    ||conflicts!==rows.filter(row=>row.action==='conflict').length)return null;
  return {rows,created,updated,conflicts,jsonBytes,limitsExceeded};
}

/**
 * Adaptador runtime del resultado de importación. `total` debe ser la suma
 * de altas y actualizaciones; un cuerpo sin esos campos no es un éxito.
 */
export function decodePresetImportResult(value:unknown):PresetImportResult|null{
  if(!isRecord(value))return null;
  const created=nonNegativeInt(value.created),updated=nonNegativeInt(value.updated),total=nonNegativeInt(value.total);
  if(created===undefined||updated===undefined||total===undefined||total!==created+updated)return null;
  const deferred=value.deferred===undefined?undefined:stringList(value.deferred);
  if(value.deferred!==undefined&&!deferred)return null;
  const validationDeferred=typeof value.validationDeferred==='boolean'?value.validationDeferred:undefined;
  if(value.validationDeferred!==undefined&&validationDeferred===undefined)return null;
  if(validationDeferred&&(!deferred||!deferred.length))return null;
  return {
    created,updated,total,
    ...(deferred?{deferred}:{}),
    ...(validationDeferred!==undefined?{validationDeferred}:{}),
  };
}
