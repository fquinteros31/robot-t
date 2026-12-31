import { useId } from 'react';
import { CheckboxLabel } from './CheckboxLabel';
import { NearLowFields } from './NearLowFields';
import { repeatDropPatch } from '../shared/config-dependencies';
import type { BotConfig, Environment } from '../shared/types';
import { NumericInput } from './NumericInput';
import { RepeatDropReferenceFields } from './RepeatDropReferenceFields';
export function RepeatSettingsFields({config,environment,onChange}:{config:BotConfig;environment?:Environment;onChange:(patch:Partial<BotConfig>)=>void}){
 const uid=useId().replace(/[^A-Za-z0-9_-]/g,'');
 if(!config.loop)return null;
 const limited=config.loopMaxBuys!==undefined,drop=config.loopActivationDropPercent!==undefined;
 const lowerLow=config.loopReentry==='lower-low';
 return <div className="repeat-settings">
  <div className="robot-settings-grid repeat-cycle-grid">
   <div className="robot-setting"><div className="robot-setting-heading"><CheckboxLabel><input type="checkbox" checked={limited} onChange={event=>onChange({loopMaxBuys:event.target.checked?2:undefined})}/>Limitar cantidad de compras</CheckboxLabel></div><label className="field"><span>Máximo de compras por activación</span><NumericInput data-field="loopMaxBuys" aria-describedby={`${uid}-loop-max-buys-hint`} disabled={!limited} required={limited} min="1" max="1000000" step="1" value={limited?(Number.isFinite(config.loopMaxBuys)?config.loopMaxBuys!:''):2} onChange={event=>onChange({loopMaxBuys:event.target.value===''?NaN:Number(event.target.value)})}/></label><p id={`${uid}-loop-max-buys-hint`} className="hint">{limited?'Cada compra cuenta una vez. Play reinicia el contador.':'Límite desactivado: no hay un máximo de compras por activación.'}</p></div>
   <div className="robot-setting">
    <div className="robot-setting-heading">Después de cada venta</div>
    <label className="field"><span>Reactivar siguiente compra</span><select value={lowerLow?'lower-low':'wait'}
      onChange={event=>onChange({loopReentry:event.target.value==='lower-low'?'lower-low':undefined,
        ...(event.target.value==='lower-low'&&!Number.isFinite(config.loopBuyWaitMinutes??0)?{loopBuyWaitMinutes:0}:{})})}>
      <option value="wait">Después de la pausa fija</option>
      <option value="lower-low">Al romper el mínimo anterior</option>
    </select></label>
    {lowerLow?<p className="hint">Tras confirmar la venta, espera un precio inferior al mínimo del trailing BUY anterior. La ruptura habilita el nuevo ciclo con las condiciones de entrada configuradas.</p>:<><label className="field"><span>Espera entre compras (minutos)</span><NumericInput data-field="loopBuyWaitMinutes" aria-describedby={`${uid}-loop-buy-wait-hint`} required min="0" max="525600" step="any" value={Number.isFinite(config.loopBuyWaitMinutes??0)?config.loopBuyWaitMinutes??0:''} onChange={event=>onChange({loopBuyWaitMinutes:event.target.value===''?NaN:Number(event.target.value)})}/></label><p id={`${uid}-loop-buy-wait-hint`} className="hint">Pausa después de completar la venta. 0 = sin espera. Los reinicios sin compra por tiempo no usan esta pausa.</p></>}</div>
   <div className="robot-setting"><div className="robot-setting-heading"><CheckboxLabel><input type="checkbox" checked={config.loopStopRisePercent!==undefined} onChange={event=>onChange({loopStopRisePercent:event.target.checked?8:undefined})}/>Detener nuevas compras por subida</CheckboxLabel></div><label className="field"><span>Subida máxima desde el inicio de sesión (%)</span><NumericInput data-field="loopStopRisePercent" aria-describedby={`${uid}-loop-stop-rise-hint`} disabled={config.loopStopRisePercent===undefined} required={config.loopStopRisePercent!==undefined} min="0.01" max="10000" step="any" value={config.loopStopRisePercent??8} onChange={event=>onChange({loopStopRisePercent:event.target.value===''?NaN:Number(event.target.value)})}/></label><p id={`${uid}-loop-stop-rise-hint`} className="hint">{config.loopStopRisePercent===undefined?'Protección desactivada.':'Referencia fija del primer arranque de la sesión. No cambia con los intentos ni después de vender.'}</p></div>
<div className="robot-setting"><div className="robot-setting-heading"><CheckboxLabel><input type="checkbox" checked={config.loopMaxLossPercent!==undefined} onChange={event=>onChange({loopMaxLossPercent:event.target.checked?3:undefined})}/>Limitar pérdidas acumuladas</CheckboxLabel></div><label className="field"><span>Máxima pérdida neta acumulada (%)</span><NumericInput data-field="loopMaxLossPercent" aria-describedby={`${uid}-loop-max-loss-hint`} disabled={config.loopMaxLossPercent===undefined} required={config.loopMaxLossPercent!==undefined} min="0.01" max="10000" step="any" value={config.loopMaxLossPercent??3} onChange={event=>onChange({loopMaxLossPercent:event.target.value===''?NaN:Number(event.target.value)})}/></label><p id={`${uid}-loop-max-loss-hint`} className="hint">Suma los porcentajes netos de las ventas cerradas desde Play, incluidas comisiones. Ganancias compensan pérdidas. Con 3, al llegar a −3% detiene nuevas compras aunque queden compras disponibles. Play comienza una sesión nueva; reiniciar el servicio conserva el acumulado.</p></div>
  </div>
  {config.loopStopRisePercent!==undefined&&<p className="hint robot-settings-explanation">Si observa una subida de {config.loopStopRisePercent}% desde el precio inicial de sesión, detiene nuevas compras incluso durante la espera entre ciclos y cancela una BUY pendiente. Si hay compra parcial o completa, protege lo comprado y conserva su venta. No se reanuda aunque después baje. Solo un nuevo Play toma otra referencia. Ejemplo: inicio 100 y límite 8%; al observar 108 se detiene. El 8% es un ejemplo editable.</p>}
  <section className="repeat-entry-condition" aria-label="Condición de entrada"><h3>Condición de entrada</h3><CheckboxLabel><input type="checkbox" checked={drop} onChange={event=>onChange(repeatDropPatch(config,event.target.checked))}/>Activar después de caída</CheckboxLabel>{drop?<RepeatDropReferenceFields config={config} onChange={onChange}/>:<p className="hint">{config.nearLow?'Sin condición de caída, espera solamente la cercanía al mínimo.':'Sin esta condición, envía el trailing BUY al iniciar el intento.'}</p>}</section>
 <NearLowFields config={config} environment={environment} onChange={onChange}/>
 </div>;
}
