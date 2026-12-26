import { useEffect, useState, type FormEvent } from 'react';
import { MAX_CSV_IMPORT_BYTES, MAX_CSV_IMPORT_ROWS, estimateJsonBytes, type CsvImportPreview, type PresetImportInput } from '../shared/preset-import';
import { importPresetsCsv } from '../shared/robot-csv';
import { api } from './api';
import { environmentName } from './ui-common';
import { useDialogFocus } from './useDialogFocus';

interface ImportResult {created:number;updated:number;total:number;deferred?:string[];validationDeferred?:boolean;}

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
  const [previewing,setPreviewing]=useState(false);
  const dialogRef=useDialogFocus(onClose,busy||previewing);

  async function buildPreview(csv:string){
    setError('');setPreview(undefined);setParsed(undefined);
    if(!csv.trim())return;
    setPreviewing(true);
    try{
      const rows=importPresetsCsv(csv) as PresetImportInput[];
      const bytes=estimateJsonBytes({presets:rows});
      if(rows.length>MAX_CSV_IMPORT_ROWS)throw new Error(`El CSV supera el límite de ${MAX_CSV_IMPORT_ROWS} filas (${rows.length}). No se divide automáticamente en lotes parciales.`);
      if(bytes>MAX_CSV_IMPORT_BYTES)throw new Error(`El JSON generado supera el límite de 512 KiB (${Math.ceil(bytes/1024)} KiB). Reduce el tamaño del archivo.`);
      const result=await api<CsvImportPreview>('/presets/import/preview',{presets:rows});
      setParsed(rows);setPreview(result);
    }catch(err){setError((err as Error).message);}
    finally{setPreviewing(false);}
  }

  useEffect(()=>{if(initialText.trim())void buildPreview(initialText);},[initialText]);

  async function confirmImport(){
    if(busy||!preview||!parsed||preview.conflicts>0||preview.limitsExceeded.length>0)return;
    setError('');
    await action(async()=>{
      try{
        const expected=preview.rows.map(row=>({id:row.existingId,revision:row.existingRevision,rowNumber:row.rowNumber}));
        const result=await api<ImportResult>('/presets/import',{presets:parsed,expected});
        onClose();
        return result.validationDeferred&&result.deferred?.length
          ?`CSV importado (${result.created} alta(s), ${result.updated} actualización(es)). Validación aplazada en: ${result.deferred.join(', ')}.`
          :undefined;
      }catch(err){setError((err as Error).message);throw err;}
    },'CSV importado: se agregaron robots nuevos y se actualizaron coincidencias.');
  }

  function submit(event:FormEvent){
    event.preventDefault();
    if(busy||previewing)return;
    if(preview&&parsed){void confirmImport();return;}
    void buildPreview(text);
  }

  const blocked=!preview||preview.conflicts>0||preview.limitsExceeded.length>0;
  return <div className="modal-backdrop"><section ref={dialogRef} tabIndex={-1} className="robot-modal" role="dialog" aria-modal="true" aria-labelledby="csv-import-title">
    <div className="modal-heading"><h2 id="csv-import-title">{sourceLabel?`Revisar CSV · ${sourceLabel}`:'Importar robot desde texto'}</h2><button type="button" className="icon-button" aria-label="Cerrar" disabled={busy||previewing} onClick={onClose}>×</button></div>
    <form onSubmit={submit}>
      <fieldset className="modal-body" disabled={busy||previewing}>
        <p id="csv-import-help" className="hint">Límites: hasta {MAX_CSV_IMPORT_ROWS} filas y 512 KiB sobre el JSON enviado (sin división automática en lotes). El tipo y la tabla se detectan automáticamente; las coincidencias con distinta cuenta o fuente manual se marcan como conflicto.</p>
        {error&&<div className="alert" role="alert">{error}</div>}
        {!sourceLabel&&<><label className="csv-import-label" htmlFor="csv-import-text">Texto CSV con títulos</label>
          <textarea id="csv-import-text" className="csv-import-text" aria-describedby="csv-import-help" rows={8} spellCheck={false} autoCapitalize="off" value={text} onChange={event=>{setText(event.target.value);setPreview(undefined);setParsed(undefined);setError('');}} required/></>}
        {preview&&<div className="csv-preview" aria-live="polite">
          <p className="hint"><strong>Previsualización:</strong> {preview.created} alta(s) · {preview.updated} actualización(es) · {preview.conflicts} conflicto(s) · {Math.ceil(preview.jsonBytes/1024)} KiB / 512 KiB.</p>
          {preview.limitsExceeded.length>0&&<div className="alert" role="alert">{preview.limitsExceeded.join(' ')}</div>}
          <div className="presets-scroll" role="region" aria-label="Previsualización de importación CSV" tabIndex={0}>
            <table className="presets-table">
              <thead><tr><th>Fila</th><th>Acción</th><th>Robot</th><th>Cuenta</th><th>Cambios / Avisos</th></tr></thead>
              <tbody>{preview.rows.map(row=><tr key={`${row.rowNumber}-${row.identity}`}>
                <td>Fila {row.rowNumber}</td>
                <td>{row.action==='create'?'Alta':row.action==='update'?'Actualizar':'Conflicto'}</td>
                <td>{row.identity}</td>
                <td>{environmentName[row.environment]}{row.existingEnvironment&&row.existingEnvironment!==row.environment?` (actual: ${environmentName[row.existingEnvironment]})`:''}</td>
                <td>
                  {row.conflicts.map(msg=><div key={msg} className="negative">{msg}</div>)}
                  {row.changes.map(msg=><div key={msg}>{msg}</div>)}
                  {row.warnings.map(msg=><small key={msg} className="hint">{msg}</small>)}
                </td>
              </tr>)}</tbody>
            </table>
          </div>
        </div>}
      </fieldset>
      <div className="modal-footer">
        <button type="button" className="button secondary" disabled={busy||previewing} onClick={onClose}>Cancelar</button>
        {preview&&!sourceLabel&&<button type="button" className="button secondary" disabled={busy||previewing} onClick={()=>{setPreview(undefined);setParsed(undefined);}}>Editar CSV</button>}
        <button type="submit" className="button primary" disabled={busy||previewing||(!preview?!text.trim():blocked)}>
          {previewing?'Revisando…':busy?'Importando…':preview?'Confirmar importación':'Previsualizar CSV'}
        </button>
      </div>
    </form>
  </section></div>;
}
