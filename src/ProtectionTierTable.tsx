import { CheckboxLabel } from './CheckboxLabel';
import { NumericInput } from './NumericInput';
import type { ProtectionTier, StopProtectionProfile } from '../shared/stop-protection';

export function ProtectionTierTable({tiers,update,locked=-1,readOnly=false}:{tiers:StopProtectionProfile['tiers'];update?:(index:number,tier:ProtectionTier|null)=>void;locked?:number;readOnly?:boolean}){
  return <div className="presets-scroll" role="region" aria-label="Tramos de protección"><table className="stop-table stop-profile-table"><thead><tr><th>Tramo</th><th>Activar al subir (%)</th><th>Tipo de venta</th><th>Ganancia del stop o trailing (%)</th><th>Si falla el stop</th><th>Trailing de resguardo (%)</th></tr></thead><tbody>{tiers.map((tier,index)=>{
    const id=index+1,disabled=readOnly||!update||index<=locked;
    const fallback=tier?.mode==='stop'?tier.fallback:undefined;
    return <tr key={id}>
      <td><CheckboxLabel><input type="checkbox" checked={!!tier} disabled={disabled} onChange={e=>{
        const preceding=tiers.slice(0,index).reverse().find(Boolean);
        update?.(index,e.target.checked?{rise:preceding?preceding.rise+1:1,mode:'stop',gain:preceding?.mode==='stop'?preceding.gain:0.4,fallback:{mode:'trailing',percent:0.5}}:null);
      }}/>Tramo {id}</CheckboxLabel>{index<=locked&&tier&&<small>Alcanzado</small>}</td>
      <td><NumericInput aria-label={'Subida del tramo '+id+' (%)'} min="0.01" max="10000" step="any" required={!!tier} disabled={disabled||!tier} value={tier?.rise??''} onChange={e=>tier&&update?.(index,{...tier,rise:e.target.value===''?NaN:Number(e.target.value)})}/></td>
      <td><select aria-label={'Tipo de venta del tramo '+id} disabled={disabled||!tier} value={tier?.mode??'stop'} onChange={e=>tier&&update?.(index,e.target.value==='stop'?{rise:tier.rise,mode:'stop',gain:0}:{rise:tier.rise,mode:'trailing',percent:1})}><option value="stop">Stop fijo</option><option value="trailing">Trailing SELL</option></select></td>
      <td><NumericInput aria-label={(tier?.mode==='trailing'?'Trailing':'Ganancia del stop')+' del tramo '+id+' (%)'} min={tier?.mode==='trailing'?'0.01':'0'} max={tier?.mode==='trailing'?'99.99':'10000'} step={tier?.mode==='trailing'?'0.01':'any'} required={!!tier} disabled={disabled||!tier} value={tier?(tier.mode==='stop'?tier.gain:tier.percent):''} onChange={e=>{
        if(!tier)return;
        const percent=e.target.value===''?NaN:Number(e.target.value);
        update?.(index,tier.mode==='stop'?{...tier,gain:percent}:{...tier,percent});
      }}/></td>
      <td><select aria-label={'Resguardo del tramo '+id} disabled={disabled||tier?.mode!=='stop'} value={fallback?.mode??''} onChange={e=>tier?.mode==='stop'&&update?.(index,{...tier,fallback:e.target.value==='trailing'?{mode:'trailing',percent:0.5}:e.target.value==='market'?{mode:'market'}:undefined})}><option value="">Conservar o restaurar anterior</option><option value="trailing">Trailing SELL de resguardo</option><option value="market">Vender a mercado si cruzó el stop</option></select></td>
      <td><NumericInput aria-label={'Trailing de resguardo del tramo '+id+' (%)'} min="0.01" max="99.99" step="0.01" disabled={disabled||fallback?.mode!=='trailing'} required={fallback?.mode==='trailing'} value={fallback?.mode==='trailing'?fallback.percent:''} onChange={e=>tier?.mode==='stop'&&update?.(index,{...tier,fallback:{mode:'trailing',percent:e.target.value===''?NaN:Number(e.target.value)}})}/></td>
    </tr>;
  })}</tbody></table></div>;
}
