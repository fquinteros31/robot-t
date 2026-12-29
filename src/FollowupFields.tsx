import { CheckboxLabel } from './CheckboxLabel';
import { useId } from 'react';
import type { BotConfig, PursuitConfig, SymbolInfo } from '../shared/types';
import { trailingRange, rangeHint } from '../shared/market-limits';
import { ActivationPriceFields, CancellationDropField } from './EntryOptionsFields';
import { ActivationStrengthFields, ActivationStrengthHelp } from './ActivationStrengthFields';
import { NumericInput } from './NumericInput';

type Kind='pursuit';
export function FollowupFields({config,kind,onChange,info}:{config:BotConfig;kind:Kind;onChange:(patch:Partial<BotConfig>)=>void;info?:SymbolInfo}){
 const id=useId(),uid=id.replace(/[^A-Za-z0-9_-]/g,''),value=config[kind],pursuit=true,title='Persecución por caída';
 const buy=trailingRange(info,'BUY'),sell=trailingRange(info,'SELL');
 const change=(patch:Partial<PursuitConfig>)=>onChange({[kind]:{...value!,...patch}});
 if(config.loop)return null;
 return <section className="followup-section" role="group" aria-label={title}>
  <div className="followup-toggles">
  {pursuit&&<><CheckboxLabel><input type="checkbox" checked={!!config.pursuitOnly} onChange={event=>onChange(event.target.checked?{pursuitOnly:true,cancelDropPercent:config.cancelDropPercent??3,pursuit:value??(config.pullback?undefined:{entryTrailingPercent:1,activationMode:'none',activationValue:0,exitMode:config.exitMode,exitPercent:config.exitPercent}),secondOpportunity:undefined}:{pursuitOnly:undefined})}/>Omitir compra principal (solo rebotes)</CheckboxLabel>{config.pursuitOnly&&<p className="hint">Omite la compra principal y observa las estrategias de rebote habilitadas. Conserva el monto y el plazo general, sin duplicar compras.</p>}</>}
  <CheckboxLabel><input type="checkbox" checked={!!value} disabled={!!config.pursuitOnly&&!config.pullback} onChange={event=>onChange({cancelDropPercent:event.target.checked?(config.cancelDropPercent||3):config.cancelDropPercent,[kind]:event.target.checked?{entryTrailingPercent:1,activationMode:'none',activationValue:0,exitMode:config.exitMode,exitPercent:config.exitPercent}:undefined})}/>Persecución por caída</CheckboxLabel>
  {pursuit&&config.pursuitOnly&&!config.pullback&&<p className="hint">Persecución obligatoria mientras Solo persecución esté marcado.</p>}
</div>
  {value&&<><div className={`compact-fields followup-fields ${pursuit?'pursuit-fields':''}`}>
    <CancellationDropField hideHelp config={config} onChange={onChange}/>
    <label className="field">Trailing BUY (%)<NumericInput data-field="pursuit.entryTrailingPercent" aria-describedby={buy?`${uid}-pursuit-trailing-hint`:undefined} required min={buy?.min??0.01} max={buy?.max??100} step="0.01" value={value.entryTrailingPercent} onChange={e=>change({entryTrailingPercent:e.target.value===''?NaN:Number(e.target.value)})}/>{buy&&<small id={`${uid}-pursuit-trailing-hint`} className="hint">{rangeHint(buy)}</small>}</label>
    <ActivationStrengthFields fieldPrefix="pursuit." config={{...config,...value,weaknessPercent:value.weaknessPercent,activationTimeoutSeconds:value.activationTimeoutSeconds,activationMode:value.activationMode??'none',activationValue:value.activationValue??0}} info={info} onChange={patch=>change(patch)}/>
    <div className="field exit-control"><label htmlFor={id}>Salida (%)</label><div className="exit-input"><NumericInput id={id} data-field="pursuit.exitPercent" aria-describedby={value.exitMode==='trailing'&&sell?`${uid}-pursuit-exit-hint`:undefined} required min={value.exitMode==='trailing'?sell?.min:0.01} max={value.exitMode==='trailing'?sell?.max:99.99} step={value.exitMode==='trailing'?0.01:'any'} value={value.exitPercent} onChange={e=>change({exitPercent:e.target.value===''?NaN:Number(e.target.value)})}/><select aria-label={`Tipo de salida de ${title}`} value={value.exitMode} onChange={e=>change({exitMode:e.target.value as 'stop'|'trailing'})}><option value="trailing">Trailing SELL</option><option value="stop">Stop Loss</option></select></div>{value.exitMode==='trailing'&&sell&&<small id={`${uid}-pursuit-exit-hint`} className="hint">{rangeHint(sell)}</small>}</div>
  </div><ActivationStrengthHelp/><p className="hint followup-explanation">La caída se mide desde el open y habilita un único intento independiente de la espera principal. Antes de cambiar de ruta confirma la cancelación de la BUY anterior sin compras. Conserva el capital, la posición a vender y el plazo general.</p></>}
 </section>;
}
