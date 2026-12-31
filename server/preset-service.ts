import { randomUUID } from 'node:crypto';
import { isActiveRun } from '../shared/execution-state';
import {
  MAX_CSV_IMPORT_BYTES,
  MAX_CSV_IMPORT_ROWS,
  estimateJsonBytes,
  hasManualSaleSource,
  previewPresetImport,
  type CsvImportPreview,
  type PresetImportInput,
} from '../shared/preset-import';
import { applyFixedCapital, presetsInGroup, type PresetGroup } from '../shared/presets';
import { presetIdentity } from '../shared/robot-kind';
import type { BotConfig, Environment, RobotPreset } from '../shared/types';
import { PresetConflictError, type Store } from './store';

export interface ExpectedPresetVersion {
  id?:string;
  revision?:number;
  rowNumber?:number;
}

export interface PresetValidationRow {
  environment:Environment;
  config:BotConfig;
  afterSalePositionId?:string|null;
  afterSaleExternal?:unknown;
  manualSaleDraft?:boolean;
}

export interface BulkCapitalSummary {
  updated:number;
  capital:number;
  realCount:number;
  convertedFromPercent:number;
  activeLoopCount:number;
  deferred:string[];
  validationDeferred:boolean;
}

export interface PresetImportResult {
  created:number;
  updated:number;
  total:number;
  deferred:string[];
  validationDeferred:boolean;
}

function revisionOf(preset:RobotPreset):number{
  return typeof preset.revision==='number'&&Number.isInteger(preset.revision)&&preset.revision>=0?preset.revision:0;
}

export function buildImportPreview(
  store:Store,
  rows:PresetImportInput[],
  options:{
    queuedPresetIds:ReadonlySet<string>;
    busyPresetIds:ReadonlySet<string>;
    jsonBytes?:number;
  },
):CsvImportPreview{
  const existing=store.presets();
  const activePresetIds=new Set(store.liveBots().filter(isActiveRun).flatMap(bot=>bot.presetId?[bot.presetId]:[]));
  const waitingPresetIds=new Set(existing.filter(preset=>!!preset.afterSale).map(preset=>preset.id));
  return previewPresetImport(rows,existing,{
    activePresetIds,
    queuedPresetIds:options.queuedPresetIds,
    waitingPresetIds,
    busyPresetIds:options.busyPresetIds,
    jsonBytes:options.jsonBytes,
  });
}

export async function importPresetsAtomic(
  store:Store,
  rows:PresetImportInput[],
  options:{
    expected?:ExpectedPresetVersion[];
    queuedPresetIds:()=>ReadonlySet<string>;
    busyPresetIds:()=>ReadonlySet<string>;
    validateSelection:(preset:RobotPreset)=>void;
    validateMarkets:(rows:PresetValidationRow[])=>Promise<string[]>;
    jsonBytes?:number;
  },
):Promise<PresetImportResult>{
  const jsonBytes=options.jsonBytes??estimateJsonBytes({presets:rows});
  if(rows.length>MAX_CSV_IMPORT_ROWS)throw new Error(`El CSV admite hasta ${MAX_CSV_IMPORT_ROWS} filas`);
  if(jsonBytes>MAX_CSV_IMPORT_BYTES)throw new Error('El JSON de importación supera el límite de 512 KiB');

  const initialPreview=buildImportPreview(store,rows,{
    queuedPresetIds:options.queuedPresetIds(),
    busyPresetIds:options.busyPresetIds(),
    jsonBytes,
  });
  if(initialPreview.limitsExceeded.length)throw new Error(initialPreview.limitsExceeded.join(' '));
  const initialConflicts=initialPreview.rows.filter(row=>row.conflicts.length>0);
  if(initialConflicts.length){
    throw new PresetConflictError(initialConflicts.map(row=>`Fila ${row.rowNumber} (${row.identity}): ${row.conflicts.join(' ')}`).join('\n'));
  }

  // Reject stale client previews before touching market validation.
  if(options.expected){
    if(options.expected.length!==rows.length)throw new PresetConflictError('La previsualización del CSV no coincide con las filas enviadas.');
    for(let i=0;i<rows.length;i++){
      const exp=options.expected[i];
      const preview=initialPreview.rows[i];
      if((exp.id??undefined)!==(preview.existingId??undefined)||(exp.id&&exp.revision!==undefined&&exp.revision!==preview.existingRevision)){
        throw new PresetConflictError(`Fila ${preview.rowNumber} (${preview.identity}): la configuración cambió desde la previsualización. Vuelve a revisar el CSV.`);
      }
    }
  }

  const now=new Date().toISOString();
  const candidates:RobotPreset[]=rows.map((row,index)=>{
    const preview=initialPreview.rows[index];
    if(preview.existingId){
      const current=store.preset(preview.existingId);
      return {...current,sortOrder:row.sortOrder,environment:row.environment,config:{...row.config,symbol:current.config.symbol},identity:preview.identity,updatedAt:now};
    }
    const created:RobotPreset={id:randomUUID(),identity:preview.identity,revision:0,...row,createdAt:now,updatedAt:now};
    if(hasManualSaleSource(created))options.validateSelection(created);
    return created;
  });

  const deferred=await options.validateMarkets(candidates);

  // Re-validate everything inside a single synchronous transaction with zero awaits.
  let created=0,updated=0;
  store.transaction(()=>{
    const freshPresets=store.presets();
    const byId=new Map(freshPresets.map(preset=>[preset.id,preset]));
    const byIdentity=new Map(freshPresets.map(preset=>[presetIdentity(preset.config),preset]));
    const activeIds=new Set(store.liveBots().filter(isActiveRun).flatMap(bot=>bot.presetId?[bot.presetId]:[]));
    const queuedIds=options.queuedPresetIds();
    const busyIds=options.busyPresetIds();
    const commitAt=new Date().toISOString();
    const insert=store.db.prepare('INSERT INTO robot_presets(id,data) VALUES(?,?)');
    const update=store.db.prepare('UPDATE robot_presets SET data=? WHERE id=?');

    for(let i=0;i<rows.length;i++){
      const row=rows[i];
      const preview=initialPreview.rows[i];
      const identity=presetIdentity(row.config);
      const currentByIdentity=byIdentity.get(identity);

      if(preview.existingId){
        const fresh=byId.get(preview.existingId);
        if(!fresh)throw new PresetConflictError(`Fila ${preview.rowNumber} (${identity}): el robot fue eliminado durante la validación.`);
        if(revisionOf(fresh)!==preview.existingRevision)throw new PresetConflictError(`Fila ${preview.rowNumber} (${identity}): la configuración cambió durante la validación.`);
        if(currentByIdentity&&currentByIdentity.id!==fresh.id)throw new PresetConflictError(`Fila ${preview.rowNumber} (${identity}): apareció otro robot con la misma identidad.`);
        if(fresh.environment!==row.environment)throw new PresetConflictError(`Fila ${preview.rowNumber} (${identity}): la cuenta del robot cambió durante la validación.`);
        if(hasManualSaleSource(fresh))throw new PresetConflictError(`Fila ${preview.rowNumber} (${identity}): tiene una fuente de venta manual vinculada; revísalo individualmente.`);
        if(fresh.afterSale||fresh.loopEnabled||activeIds.has(fresh.id)||queuedIds.has(fresh.id)||busyIds.has(fresh.id)){
          throw new PresetConflictError(`Fila ${preview.rowNumber} (${identity}): el robot se activó o entró en cola durante la validación.`);
        }
        // Only copy editable fields; never restore old operational flags.
        const saved:RobotPreset={
          ...fresh,
          sortOrder:row.sortOrder,
          environment:fresh.environment,
          config:{...row.config,symbol:fresh.config.symbol},
          identity,
          revision:revisionOf(fresh)+1,
          updatedAt:commitAt,
        };
        const res=update.run(JSON.stringify(saved),fresh.id);
        if(res.changes!==1)throw new PresetConflictError(`Fila ${preview.rowNumber} (${identity}): no se pudo actualizar el robot.`);
        updated++;
      }else{
        if(currentByIdentity)throw new PresetConflictError(`Fila ${preview.rowNumber} (${identity}): ya existe un robot con esa identidad.`);
        const candidate=candidates[i];
        const saved:RobotPreset={
          id:candidate.id,
          identity,
          revision:0,
          sortOrder:row.sortOrder,
          environment:row.environment,
          config:row.config,
          afterSalePositionId:row.afterSalePositionId,
          afterSaleExternal:row.afterSaleExternal,
          createdAt:commitAt,
          updatedAt:commitAt,
        };
        insert.run(saved.id,JSON.stringify(saved));
        byIdentity.set(identity,saved);
        created++;
      }
    }
    store.event(null,'ROBOT_CONFIGURATIONS_IMPORTED');
  });

  return {created,updated,total:rows.length,deferred,validationDeferred:deferred.length>0};
}

export async function updateBulkCapitalAtomic(
  store:Store,
  options:{
    capital:number;
    scope?:PresetGroup;
    expected?:Array<{id:string;revision:number}>;
    busyPresetIds:()=>ReadonlySet<string>;
    validateMarkets:(rows:PresetValidationRow[])=>Promise<string[]>;
  },
):Promise<BulkCapitalSummary>{
  const initialList=options.scope?presetsInGroup(store.presets(),options.scope):store.presets().filter(preset=>!preset.config.marketStrategy);
  const targets=applyFixedCapital(initialList,options.capital);
  if(!targets.length)throw new Error('No hay robots configurados para actualizar');

  const captured=new Map(initialList.map(preset=>[preset.id,revisionOf(preset)]));
  if(options.expected){
    const expectedMap=new Map(options.expected.map(item=>[item.id,item.revision]));
    if(expectedMap.size!==captured.size)throw new PresetConflictError('La lista de robots del grupo cambió antes de aplicar el monto.');
    for(const [id,rev] of captured){
      if(expectedMap.get(id)!==rev)throw new PresetConflictError('Una configuración cambió antes de aplicar el monto masivo.');
    }
  }

  const realCount=initialList.filter(preset=>preset.environment==='real').length;
  const convertedFromPercent=initialList.filter(preset=>preset.config.capitalMode==='percent').length;
  const activeLoopCount=initialList.filter(preset=>!!preset.loopEnabled).length;

  const deferred=await options.validateMarkets(targets);

  store.transaction(()=>{
    const freshList=options.scope?presetsInGroup(store.presets(),options.scope):store.presets().filter(preset=>!preset.config.marketStrategy);
    const byId=new Map(freshList.map(preset=>[preset.id,preset]));
    const busyIds=options.busyPresetIds();
    if(byId.size!==captured.size)throw new PresetConflictError('La lista de robots del grupo cambió durante la validación.');
    const update=store.db.prepare('UPDATE robot_presets SET data=? WHERE id=?');
    const commitAt=new Date().toISOString();

    for(const [id,expectedRev] of captured){
      const fresh=byId.get(id);
      if(!fresh)throw new PresetConflictError('Un robot fue eliminado durante la validación del monto masivo.');
      if(revisionOf(fresh)!==expectedRev)throw new PresetConflictError(`La configuración de ${fresh.config.symbol} cambió durante la validación.`);
      if(busyIds.has(id))throw new PresetConflictError(`Hay una solicitud preparando ${fresh.config.symbol}.`);
      const saved:RobotPreset={
        ...fresh,
        config:{...fresh.config,capitalMode:'amount',capital:options.capital},
        identity:presetIdentity(fresh.config),
        revision:expectedRev+1,
        updatedAt:commitAt,
      };
      const res=update.run(JSON.stringify(saved),id);
      if(res.changes!==1)throw new PresetConflictError(`No se pudo actualizar ${fresh.config.symbol}.`);
    }
    store.event(null,'ROBOT_CAPITAL_UPDATED_BULK');
  });

  return {
    updated:targets.length,
    capital:options.capital,
    realCount,
    convertedFromPercent,
    activeLoopCount,
    deferred,
    validationDeferred:deferred.length>0,
  };
}

export async function patchPresetQuickAtomic(
  store:Store,
  id:string,
  patch:{revision:number;sortOrder?:number;capital?:number},
  options:{
    assertAvailable:(id:string)=>void;
    validateMarkets:(rows:PresetValidationRow[])=>Promise<string[]>;
  },
):Promise<RobotPreset & {validationDeferred:boolean}>{
  options.assertAvailable(id);
  const current=store.preset(id);
  if(revisionOf(current)!==patch.revision){
    throw new PresetConflictError('La configuración del robot cambió. Recarga la tabla antes de editar.');
  }
  let deferred:string[]=[];
  if(patch.capital!==undefined){
    const candidate:RobotPreset={...current,config:{...current.config,capital:patch.capital}};
    deferred=await options.validateMarkets([candidate]);
  }
  options.assertAvailable(id);
  const saved=store.updatePreset(id,fresh=>({
    ...fresh,
    ...(patch.sortOrder!==undefined?{sortOrder:patch.sortOrder}:{}),
    ...(patch.capital!==undefined?{config:{...fresh.config,capital:patch.capital}}:{}),
  }),{expectedRevision:patch.revision,bumpRevision:true,kind:'ROBOT_CONFIGURATION_UPDATED'});
  return {...saved,validationDeferred:deferred.length>0};
}
