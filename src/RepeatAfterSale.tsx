import {useState} from 'react';
import type {Bot,RobotPresetView} from '../shared/types';
import {api} from './api';
import {confirmExecution} from './confirmExecution';

export function RepeatAfterSale({position,presets,onEdit,onUpdated}:{position:Bot;presets:RobotPresetView[];onEdit:(preset:RobotPresetView)=>void;onUpdated:()=>void}){
  const [open,setOpen]=useState(false),[selected,setSelected]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const waiting=presets.find(p=>p.afterSale?.positionId===position.id);
  const choices=presets.filter(p=>p.config.loop&&p.environment===position.environment&&p.config.symbol===position.config.symbol&&!p.afterSale&&!p.loopEnabled&&!p.activeRun&&!p.activationPending);
  const target=selected||choices[0]?.id;
  async function save(cancel=false){
    const chosen=choices.find(preset=>preset.id===target);
    if(!cancel&&!chosen)return;
    setBusy(true);setError('');
    try{
      if(!cancel&&chosen&&!(await confirmExecution([chosen],false,true)))return;
      if(cancel&&waiting)await api(`/presets/${waiting.id}/after-sale/cancel`,{});
      else if(chosen){
        const confirmedVersion=chosen.environment==='real'?chosen.updatedAt:undefined;
        const proposal=chosen.environment==='real'?await api<{id:string}>('/after-sale/prepare',{kind:'afterSale',presetId:chosen.id,positionId:position.id,confirmedVersion}):undefined;
        await api(`/presets/${chosen.id}/after-sale`,{positionId:position.id,confirmedVersion,...(proposal?{proposalId:proposal.id}:{})});
      }
      setOpen(false);onUpdated();
    }catch(error){setError((error as Error).message);}finally{setBusy(false);}
  }
  return <div className="repeat-after-sale">
    {waiting?<><strong>Repetición #{waiting.sortOrder}: esperando venta completa</strong><small>No comprará hasta confirmar la venta. La espera se conserva al reiniciar el servicio.</small>{waiting.afterSale?.error&&<small className="negative">{waiting.afterSale.error}</small>}
      <div className="guide-actions">
        <button type="button" className="button secondary" disabled={busy} onClick={()=>onEdit(waiting)}>Editar robot en espera</button>
        <button type="button" className="button secondary" disabled={busy} onClick={()=>void save(true)}>Cancelar inicio tras venta</button>
      </div>
    </>:!open?<button type="button" className="button secondary" onClick={()=>{setOpen(true);setError('');}}>Repetir cuando se venda</button>:<>
      {choices.length?<><label className="field">Robot de repetición al vender<select value={target} disabled={busy} onChange={e=>setSelected(e.target.value)}>{choices.map(p=><option key={p.id} value={p.id}>#{p.sortOrder} · {p.config.symbol} · {p.config.capitalMode==='percent'?p.config.capital+'% del saldo':p.config.capital+' USDT'}</option>)}</select></label><p className="hint">Conserva la venta y los tramos actuales. Al confirmarse la venta completa, inicia este robot con los parámetros guardados ahora. La compra manual no cuenta en el límite de compras de la repetición. El horario de inicio se reemplaza por «después de la venta».</p><button type="button" className="button primary" disabled={busy||!choices.some(p=>p.id===target)} onClick={()=>void save()}>Confirmar inicio después de vender</button></>:<p className="hint">Crea primero un robot de repetición de esta moneda y cuenta en Robots. Debe estar detenido y sin activaciones pendientes.</p>}
      <button type="button" className="button secondary" disabled={busy} onClick={()=>setOpen(false)}>Cerrar</button>
    </>}{error&&<p className="negative" role="alert">{error}</p>}
  </div>;
}
