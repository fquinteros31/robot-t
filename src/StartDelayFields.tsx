import { useEffect, useId } from 'react';
import type { BotConfig, OpenGuardMode } from '../shared/types';
import { canCancelRise } from '../shared/config-dependencies';
import { CheckboxLabel } from './CheckboxLabel';
import { NumericInput, mergeDescribedBy } from './NumericInput';

type Props={
  config:BotConfig;
  simulation?:boolean;
  onChange:(patch:Partial<BotConfig>)=>void;
};

export function StartDelayFields({config,onChange,simulation=false}:Props){
  const uid=useId().replace(/[^A-Za-z0-9_-]/g,'');
  const waitNeededId=`${uid}-bt-wait-needed`,delayHintId=`${uid}-start-delay-hint`;
  const allowed=canCancelRise(config);
  // In a simulation the draft may have guards before the user chooses a delay.
  // The form requires a positive delay and the request strips inactive guards.
  const canPrepare=simulation&&!config.loop&&!config.pursuitOnly;
  const editable=allowed||canPrepare;
  const hasGuard=config.cancelRisePercent!==undefined||config.cancelOpenDropPercent!==undefined;
  const needsWait=canPrepare&&!allowed&&hasGuard;
  useEffect(()=>{
    if(!editable&&hasGuard)onChange({cancelRisePercent:undefined,cancelOpenDropPercent:undefined});
  },[editable,hasGuard,onChange]);

  function setDelay(seconds:number){
    const clear=seconds===0||(!canPrepare&&(!Number.isFinite(seconds)||seconds<0));
    onChange({
      startDelaySeconds:seconds,
      ...(clear?{cancelRisePercent:undefined,cancelOpenDropPercent:undefined}:{}),
    });
  }

  function guard(kind:'rise'|'drop'){
    const rise=kind==='rise';
    const percent=rise?config.cancelRisePercent:config.cancelOpenDropPercent;
    const mode=rise?config.cancelRiseMode:config.cancelOpenDropMode;
    const enabled=editable&&percent!==undefined;
    const descriptionId=`${uid}-${kind}-description`;
    const setPercent=(value?:number)=>onChange(rise?{cancelRisePercent:value}:{cancelOpenDropPercent:value});
    const setMode=(value:OpenGuardMode)=>onChange(rise?{cancelRiseMode:value}:{cancelOpenDropMode:value});
    function description(){
      if(config.pursuitOnly)return 'La compra principal está omitida. Este límite no se aplica a los rebotes.';
      if(!editable)return 'Esperar inicio debe ser mayor que 0 segundos.';
      if(!enabled)return canPrepare?'Marca la casilla para configurar este límite.':'Desactivado.';
      if(needsWait)return 'El límite está preparado. Falta elegir una espera mayor que cero.';
      if(mode==='at-start')return 'Solo comprueba el precio al enviar la principal después de la espera. Un cruce anterior que se recuperó no cancela.';
      return 'Cancela la principal en cuanto observa el límite, aunque después el precio se recupere. La persecución sigue independiente.';
    }
    return <div className="robot-setting">
      <div className="robot-setting-heading">
        <CheckboxLabel>
          <input type="checkbox" disabled={!editable} checked={enabled} aria-describedby={descriptionId}
            onChange={event=>setPercent(event.target.checked?3:undefined)}/>
          {rise?'Cancelar por subida fuerte':'Cancelar principal por caída desde open'}
        </CheckboxLabel>
      </div>
      <div className="open-guard-fields">
        <label className="field"><span>{rise?'Subida fuerte desde el open (%)':'Caída desde open (%)'}</span>
          <NumericInput data-field={rise?'cancelRisePercent':'cancelOpenDropPercent'} aria-describedby={descriptionId} disabled={!enabled} required={enabled} min="0.01" max={rise?'10000':'99.99'}
            step="any" value={percent??3}
            onChange={event=>setPercent(event.target.value===''?NaN:Number(event.target.value))}/>
        </label>
        <label className="field"><span>{rise?'Cuándo cancelar por subida':'Cuándo cancelar por caída'}</span>
          <select data-field={rise?'cancelRiseMode':'cancelOpenDropMode'} aria-describedby={descriptionId} disabled={!enabled} value={mode??'touch'} onChange={event=>setMode(event.target.value as OpenGuardMode)}>
            <option value="touch">Al tocar el límite</option>
            <option value="at-start">Al terminar la espera</option>
          </select>
        </label>
      </div>
      <p id={descriptionId} className="hint">{description()}</p>
    </div>;
  }

  return <div className="start-delay-settings">
    <div className="robot-settings-grid start-delay-grid">
      <div className="robot-setting">
        <div className="robot-setting-heading">Inicio de la compra principal</div>
        <div className="open-guard-fields">
          <label className="field"><span>Esperar inicio (segundos)</span>
            <NumericInput data-field="startDelaySeconds" disabled={!!config.pursuitOnly} min={needsWait?1:0} max="86400" step="1"
              aria-describedby={mergeDescribedBy(delayHintId,needsWait?waitNeededId:undefined)}
              required={!config.pursuitOnly} value={config.startDelaySeconds??0}
              onChange={event=>setDelay(event.target.value===''?NaN:Number(event.target.value))}/>
          </label>
        </div>
        {canPrepare&&<div className="bt-shortcuts" role="group" aria-label="Esperas rápidas">
          {[5,15,30,60].map(seconds=><button key={seconds} type="button"
            aria-pressed={config.startDelaySeconds===seconds} onClick={()=>setDelay(seconds)}>{seconds} s</button>)}
        </div>}
        <p id={delayHintId} className="hint">Con 0 segundos la principal empieza de inmediato. La espera y los límites del open solo afectan a la principal. La persecución puede arrancar antes.</p>
      </div>
      {guard('rise')}
      {guard('drop')}
    </div>
    {needsWait&&<p className="bt-wait-needed" id={waitNeededId} role="status">
      Elige una espera de al menos 1 segundo para aplicar los límites marcados o desmárcalos para iniciar de inmediato.
    </p>}
    <p className="hint robot-settings-explanation">El open es el precio al inicio programado o inmediato. Cada límite incluye el valor exacto. Los límites no cancelan una persecución ni una compra ya realizada.</p>
  </div>;
}
