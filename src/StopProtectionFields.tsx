import { useId } from 'react';
import { CheckboxLabel } from './CheckboxLabel';
import type { StopProtectionProfile } from '../shared/stop-protection';
import type { BotConfig } from '../shared/types';

export function StopProtectionFields({config,profiles,onChange}:{config:BotConfig;profiles:StopProtectionProfile[];onChange:(profile?:StopProtectionProfile)=>void}){
  const uid=useId().replace(/[^A-Za-z0-9_-]/g,''),hintId=`${uid}-stop-protection-hint`;
  const selected=config.stopProtection;
  const choices=selected&&!profiles.some(profile=>profile.id===selected.id)?[...profiles,selected]:profiles;
  return <section className="form-section stop-protection-fields">
    <CheckboxLabel><input type="checkbox" aria-describedby={hintId} checked={!!selected} disabled={!choices.length} onChange={e=>onChange(e.target.checked?choices[0]:undefined)}/>Asegurar tramos</CheckboxLabel>
    {selected&&<label className="field">Perfil de tramos<select data-field="stopProtection" value={selected.id} onChange={e=>onChange(choices.find(profile=>profile.id===e.target.value))}>{choices.map(profile=><option key={profile.id} value={profile.id}>{profile?.name??'Observación de venta sin tramos'}</option>)}</select></label>}
    <p id={hintId} className="hint">{choices.length?'Aplica el perfil a la salida después de una compra.':'Crea un perfil en Configuración → Asegurar tramos.'}</p>
  </section>;
}
