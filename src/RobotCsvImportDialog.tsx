import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { buildCsvImportBody, decodeCsvImportPreview, decodePresetImportResult, MAX_CSV_IMPORT_BYTES, MAX_CSV_IMPORT_ROWS, estimateJsonBytes, type CsvImportBody, type CsvImportPreview, type PresetImportInput } from '../shared/preset-import';
import { CSV_FIELD_DEFINITIONS, CSV_PREVIEW_FILTERS, csvErrorCorrectionRange, csvErrorGuideInfo, csvRowSourceRange, csvRowSourceRanges, csvPreviewBlocksImport, fieldGuideModalities, filterCsvPreviewRows, firstAffectedCsvPreviewRow, type CsvPreviewFilter } from '../shared/robot-guide';
import { importPresetsCsv } from '../shared/robot-csv';
import { api } from './api';
import { environmentName } from './ui-common';
import { useDialogFocus } from './useDialogFocus';

export function RobotCsvImportDialog({
  busy,action,onClose,initialText='',sourceLabel,
}:{
  busy:boolean;
  action:(fn:()=>Promise<unknown>,message?:string)=>Promise<void>;
  onClose:()=>void;
  initialText?:string;
  sourceLabel?:string;
}){
  const [text,setText]=useState(initialText);
  const [error,setError]=useState('');
  const [preview,setPreview]=useState<CsvImportPreview>();
  const [parsed,setParsed]=useState<PresetImportInput[]>();
  const [importBody,setImportBody]=useState<CsvImportBody>();
  const [needsRecompare,setNeedsRecompare]=useState(false);
  const [previewing,setPreviewing]=useState(false);
  const [previewFilter,setPreviewFilter]=useState<CsvPreviewFilter>('all');
  const [ruleOpen,setRuleOpen]=useState(false);
  const [jumpedRowNumber,setJumpedRowNumber]=useState<number>();
  const csvTextRef=useRef<HTMLTextAreaElement>(null);
  const rulePanelRef=useRef<HTMLDivElement>(null);
  const dialogRef=useDialogFocus(onClose,busy||previewing);

  async function buildPreview(csv:string){
    setError('');setPreview(undefined);setParsed(undefined);setImportBody(undefined);setNeedsRecompare(false);setRuleOpen(false);setPreviewFilter('all');setJumpedRowNumber(undefined);
    if(!csv.trim())return;
    setPreviewing(true);
    try{
      const rows=importPresetsCsv(csv) as PresetImportInput[];
      const bytes=estimateJsonBytes({presets:rows});
      if(rows.length>MAX_CSV_IMPORT_ROWS)throw new Error(`El CSV supera el límite de ${MAX_CSV_IMPORT_ROWS} filas (${rows.length}). No se divide automáticamente en lotes parciales.`);
      if(bytes>MAX_CSV_IMPORT_BYTES)throw new Error(`El JSON generado supera el límite de 512 KiB (${Math.ceil(bytes/1024)} KiB). Reduce el tamaño del archivo.`);
      const result=decodeCsvImportPreview(await api<unknown>('/presets/import/preview',{presets:rows}));
      if(!result)throw new Error('La previsualización no llegó en un formato válido. No se enviará ninguna fila.');
      const body=buildCsvImportBody(rows,result.rows);
      const finalBytes=estimateJsonBytes(body);
      setParsed(rows);setPreview(result);setImportBody(body);setPreviewFilter('all');setJumpedRowNumber(undefined);
      if(finalBytes>MAX_CSV_IMPORT_BYTES)setError(`El JSON final de ${Math.ceil(finalBytes/1024)} KiB supera el límite de 512 KiB. Reduce el tamaño del archivo; no se envía ninguna fila.`);
    }catch(err){setError((err as Error).message);}
    finally{setPreviewing(false);}
  }

  useEffect(()=>{if(initialText.trim())void buildPreview(initialText);},[initialText]);

  async function confirmImport(){
    if(busy||!preview||!parsed||!importBody||needsRecompare||preview.conflicts>0||preview.limitsExceeded.length>0||blocked)return;
    setError('');
    await action(async()=>{
      try{
        const result=decodePresetImportResult(await api<unknown>('/presets/import',importBody));
        if(!result)throw new Error('La importación no pudo confirmarse. Revisa la tabla antes de repetirla.');
        onClose();
        const parts=[
          result.created?`${result.created} ${result.created===1?'alta':'altas'}`:null,
          result.updated?`${result.updated} ${result.updated===1?'actualización':'actualizaciones'}`:null,
        ].filter(Boolean);
        return `CSV importado · ${parts.length?parts.join(' y '):'sin cambios'}.${result.validationDeferred&&result.deferred?.length?` Falta validar ${result.deferred.join(', ')}.`:''}`;
      }catch(err){
        const failure=err as Error&{status?:number};
        if(failure.status===409){
          setNeedsRecompare(true);
          setError('La configuración cambió desde la previsualización. Tu importación no se aplicó. Pulsa «Volver a comparar» y confirma de nuevo.');
        }else setError(failure.message);
        throw err;
      }
    },'CSV importado.');
  }

  function submit(event:FormEvent){
    event.preventDefault();
    if(busy||previewing)return;
    if(preview&&parsed&&importBody&&!needsRecompare){void confirmImport();return;}
    void buildPreview(text);
  }

  function focusCsvRange(range:{start:number;end:number}|undefined){
    const textarea=csvTextRef.current;if(!textarea||!range)return;
    textarea.focus();textarea.setSelectionRange(range.start,range.end);
  }
  function focusCsvRow(rowNumber:number){focusCsvRange(csvRowSourceRange(text,rowNumber));}
  // El analizador local no siempre informa la fila: se localiza probando cada fila lógica con el mismo encabezado.
  const errorCorrectionRange=useMemo(()=>{
    if(!error||sourceLabel)return undefined;
    const direct=csvErrorCorrectionRange(text,error);if(direct)return direct;
    const info=csvErrorGuideInfo(error);if(!info.field)return undefined;
    const ranges=csvRowSourceRanges(text);if(ranges.length<2)return undefined;
    const header=text.slice(ranges[0].start,ranges[0].end);
    for(let index=1;index<ranges.length;index++){
      try{importPresetsCsv(`${header}\r\n${text.slice(ranges[index].start,ranges[index].end)}`);}
      catch(err){if(csvErrorGuideInfo((err as Error).message).field===info.field)return ranges[index];}
    }
    return undefined;
  },[error,text,sourceLabel]);
  function openRule(event:{preventDefault():void}){
    event.preventDefault();
    const info=csvErrorGuideInfo(error);if(!info.field||!info.anchor)return;
    setRuleOpen(true);
    try{window.history.pushState(null,'',`#${info.anchor}`);}catch{/* la URL es opcional; el borrador queda en el diálogo */}
    requestAnimationFrame(()=>requestAnimationFrame(()=>rulePanelRef.current?.focus({preventScroll:false})));
  }
  function jumpToFirstAffected(){
    const row=preview?firstAffectedCsvPreviewRow(preview.rows,previewFilter):undefined;if(!row)return;
    setJumpedRowNumber(row.rowNumber);
    requestAnimationFrame(()=>{const target=document.getElementById(`csv-preview-row-${row.rowNumber}`);target?.scrollIntoView({block:'nearest'});target?.focus({preventScroll:true});});
  }
  const finalBytes=importBody?estimateJsonBytes(importBody):preview?.jsonBytes??0;
  const finalTooLarge=finalBytes>MAX_CSV_IMPORT_BYTES;
  const blocked=!preview||!importBody||needsRecompare||finalTooLarge||csvPreviewBlocksImport(preview);
  const errorInfo=error?csvErrorGuideInfo(error):undefined;
  const filteredPreviewRows=preview?filterCsvPreviewRows(preview.rows,previewFilter):[];
  const firstAffected=preview?firstAffectedCsvPreviewRow(preview.rows,previewFilter):undefined;
  return <div className="modal-backdrop"><section ref={dialogRef} tabIndex={-1} className="robot-modal" role="dialog" aria-modal="true" aria-labelledby="csv-import-title">
    <div className="modal-heading"><h2 id="csv-import-title">{sourceLabel?`Revisar CSV · ${sourceLabel}`:'Importar robot desde texto'}</h2><button type="button" className="icon-button" aria-label="Cerrar" disabled={busy||previewing} onClick={onClose}>×</button></div>
    <form onSubmit={submit}>
      <fieldset className="modal-body" disabled={busy||previewing}>
        <p id="csv-import-help" className="hint">Límites: hasta {MAX_CSV_IMPORT_ROWS} filas y 512 KiB sobre el JSON enviado (sin división automática en lotes). El tipo y la tabla se detectan automáticamente; las coincidencias con distinta cuenta o fuente manual se marcan como conflicto.</p>
        {error&&<div className="alert" role="alert">{error}
          {errorInfo?.field&&errorInfo.anchor&&<div className="csv-error-actions">
            <a href={`#${errorInfo.anchor}`} onClick={openRule}>Ver regla</a>
            {errorCorrectionRange&&<button type="button" className="button secondary" onClick={()=>focusCsvRange(errorCorrectionRange)}>Corregir fila{errorInfo.rowNumber?` ${errorInfo.rowNumber}`:''}</button>}
          </div>}
          {errorInfo?.field&&errorInfo.anchor&&ruleOpen&&<div ref={rulePanelRef} id={errorInfo.anchor} tabIndex={-1} className="csv-rule-panel" aria-label={`Regla de la columna ${errorInfo.field}`}>
            <strong>Regla: <code>{errorInfo.field}</code></strong> <span>{CSV_FIELD_DEFINITIONS[errorInfo.field][0]}</span>
            <p>{CSV_FIELD_DEFINITIONS[errorInfo.field][1]}</p>
            <p className="hint">Modalidad: {fieldGuideModalities(errorInfo.field).map(modality=>modality==='single'?'Robots normales':'Robots de repetición').join(' · ')}</p>
          </div>}
        </div>}
        {!sourceLabel&&<><label className="csv-import-label" htmlFor="csv-import-text">Texto CSV con títulos</label>
          <textarea ref={csvTextRef} id="csv-import-text" className="csv-import-text" aria-describedby="csv-import-help" rows={8} spellCheck={false} autoCapitalize="off" value={text} onChange={event=>{setText(event.target.value);setPreview(undefined);setParsed(undefined);setImportBody(undefined);setNeedsRecompare(false);setError('');setRuleOpen(false);}} required/></>}
        {preview&&<div className="csv-preview" aria-live="polite">
          <p className="hint"><strong>Previsualización:</strong> {preview.created} alta(s) · {preview.updated} actualización(es) · {preview.conflicts} conflicto(s) · {Math.ceil(finalBytes/1024)} KiB / 512 KiB (tamaño final con la revisión de cada fila).</p>
          {preview.limitsExceeded.length>0&&<div className="alert" role="alert">{preview.limitsExceeded.join(' ')}</div>}
          {finalTooLarge&&<div className="alert" role="alert">El JSON final supera el límite de 512 KiB ({Math.ceil(finalBytes/1024)} KiB). Reduce el archivo; no se enviará ninguna fila.</div>}
          {needsRecompare&&<div className="alert" role="alert">La previsualización quedó obsoleta. Pulsa «Volver a comparar» para revisar las revisiones actuales; deberás confirmar de nuevo.</div>}
          <div className="csv-preview-filters" role="group" aria-label="Filtrar previsualización">
            {CSV_PREVIEW_FILTERS.map(([value,label])=><button key={value} type="button" className={`button ${previewFilter===value?'primary':'secondary'}`} aria-pressed={previewFilter===value} onClick={()=>{setPreviewFilter(value);setJumpedRowNumber(undefined);}}>{label}</button>)}
            <button type="button" className="button secondary" disabled={!firstAffected} onClick={jumpToFirstAffected}>Saltar a la primera fila afectada</button>
            <span className="hint">Mostrando {filteredPreviewRows.length} de {preview.rows.length} filas. El filtro solo cambia la presentación: se conserva el total y el bloqueo del lote completo.</span>
          </div>
          <div className="presets-scroll" role="region" aria-label="Previsualización de importación CSV" tabIndex={0}>
            <table className="presets-table">
              <thead><tr><th>Fila</th><th>Acción</th><th>Robot</th><th>Cuenta</th><th>Cambios / Avisos</th></tr></thead>
              <tbody>{filteredPreviewRows.map(row=><tr key={`${row.rowNumber}-${row.identity}`} id={`csv-preview-row-${row.rowNumber}`} tabIndex={-1} className={jumpedRowNumber===row.rowNumber?'csv-preview-row-target':undefined}>
                <td>Fila {row.rowNumber}</td>
                <td>{row.action==='create'?'Alta':row.action==='update'?'Actualizar':'Conflicto'}</td>
                <td>{row.identity}</td>
                <td>{environmentName[row.environment]}{row.existingEnvironment&&row.existingEnvironment!==row.environment?` (actual: ${environmentName[row.existingEnvironment]})`:''}</td>
                <td>
                  {row.conflicts.map(msg=><div key={msg} className="negative">{msg}</div>)}
                  {row.changes.map(msg=><div key={msg}>{msg}</div>)}
                  {row.warnings.map(msg=><small key={msg} className="hint">{msg}</small>)}
                  {!sourceLabel&&<button type="button" className="button secondary csv-correct-row" onClick={()=>focusCsvRow(row.rowNumber)}>Corregir fila</button>}
                </td>
              </tr>)}{filteredPreviewRows.length===0&&<tr><td colSpan={5}>Sin filas para este filtro. El total del lote es {preview.rows.length} fila(s).</td></tr>}</tbody>
            </table>
          </div>
        </div>}
      </fieldset>
      <div className="modal-footer">
        <button type="button" className="button secondary" disabled={busy||previewing} onClick={onClose}>Cancelar</button>
        {preview&&!sourceLabel&&<button type="button" className="button secondary" disabled={busy||previewing} onClick={()=>{setPreview(undefined);setParsed(undefined);setImportBody(undefined);setNeedsRecompare(false);setError('');}}>Editar CSV</button>}
        <button type="submit" className="button primary" disabled={busy||previewing||(!preview?!text.trim():blocked&&!needsRecompare)}>
          {previewing?'Revisando…':busy?'Importando…':needsRecompare?'Volver a comparar':preview?'Confirmar importación':'Previsualizar CSV'}
        </button>
      </div>
    </form>
  </section></div>;
}
