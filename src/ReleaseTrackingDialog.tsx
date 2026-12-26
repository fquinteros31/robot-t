import { useState } from 'react';
import type { Bot } from '../shared/types';
import { api } from './api';
import { useDialogFocus } from './useDialogFocus';

export function ReleaseTrackingDialog({bot,busy,action,onClose}:{bot:Bot;busy:boolean;action:(fn:()=>Promise<unknown>,message?:string)=>Promise<void>;onClose:()=>void}){
  const [error,setError]=useState('');
  const dialogRef=useDialogFocus(onClose,busy);
  async function release(){
    if(busy)return;
    setError('');
    await action(async()=>{
      try{await api(`/bots/${bot.id}/remove-tracking`,{acknowledgeLocalRemoval:true});onClose();}
      catch(error){setError((error as Error).message);throw error;}
    },'Configuración liberada. Puedes iniciar otra ejecución con Play. Las órdenes en Binance siguen intactas.');
  }
  return <div className="modal-backdrop"><section ref={dialogRef} tabIndex={-1} className="robot-modal" role="dialog" aria-modal="true" aria-labelledby="release-tracking-title">
    <div className="modal-heading"><h2 id="release-tracking-title">Liberar configuración · {bot.config.symbol}</h2><button type="button" className="icon-button" aria-label="Cerrar" disabled={busy} onClick={onClose}>×</button></div>
    <div className="modal-body">
      <p>Se dejará de seguir la ejecución anterior y se habilitará Play para una nueva operación. Se conserva un registro de auditoría local.</p>
      <p>Tu posición y las órdenes que modificaste manualmente en Binance quedan intactas y bajo tu gestión. Esta acción no compra, vende ni cancela órdenes.</p>
      <p>La nueva ejecución será independiente de la anterior. Limpiar una alerta de incidencias solo oculta su aviso; no realiza esta liberación.</p>
      {error&&<div className="alert" role="alert">{error}</div>}
    </div>
    <div className="modal-footer"><button type="button" className="button secondary" disabled={busy} onClick={onClose}>Volver</button><button type="button" className="button primary" disabled={busy} onClick={()=>void release()}>{busy?'Liberando…':'Sí, liberar configuración'}</button></div>
  </section></div>;
}
