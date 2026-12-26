import { useState, type FormEvent } from 'react';
import { api } from './api';
import { ProtectionTierTable } from './ProtectionTierTable';
import { STOP_PROTECTION_TIER_COUNT, stopProtectionProfileSchema, type ProtectionTier, type StopProtectionProfile } from '../shared/stop-protection';

export type ProfileEvent = (fn:()=>Promise<unknown>,message?:string)=>Promise<void>;
const emptyProfile=():StopProtectionProfile=>({id:crypto.randomUUID(),name:'',tiers:Array(STOP_PROTECTION_TIER_COUNT).fill(null)});

export function StopProfilesSettings({profiles,busy,action}:{profiles:StopProtectionProfile[];busy:boolean;action:ProfileEvent}){
  const [draft,setDraft]=useState<StopProtectionProfile>(emptyProfile);
  const [error,setError]=useState('');
  const update=(index:number,tier:ProtectionTier|null)=>setDraft(current=>({...current,tiers:current.tiers.map((value,i)=>i===index?tier:value)}));
  function save(e:FormEvent){
    e.preventDefault();setError('');
    const validated=stopProtectionProfileSchema.safeParse(draft);
    if(!validated.success){setError(validated.error.issues[0]?.message??'Revisa los tramos');return;}
    void action(()=>api('/stop-protection/profiles/'+draft.id,validated.data,'PUT'),'Perfil de tramos guardado.');
  }
  return <section className="settings-card stop-profiles" id="stop-profiles"><h2>Asegurar tramos</h2>
    <p className="hint">Activa hasta {STOP_PROTECTION_TIER_COUNT} tramos por perfil. Las subidas y los stop fijos se miden desde el precio promedio de compra.</p>
    <form onSubmit={save}><fieldset disabled={busy} className="plain-fields">
      <div className="compact-fields stop-profile-header">
        <label className="field">Perfil guardado<select value={profiles.some(profile=>profile.id===draft.id)?draft.id:''} onChange={e=>{setError('');setDraft(profiles.find(profile=>profile.id===e.target.value)??emptyProfile());}}><option value="">Nuevo perfil</option>{profiles.map(profile=><option key={profile.id} value={profile.id}>{profile?.name??'Observación de venta sin tramos'}</option>)}</select></label>
        <label className="field">Nombre del perfil<input value={draft.name} required maxLength={60} placeholder="Normal, Agresiva…" onChange={e=>setDraft({...draft,name:e.target.value})}/></label>
        <button type="button" className="button secondary" onClick={()=>{setDraft(emptyProfile());setError('');}}>Nuevo perfil</button>
        <button type="button" className="button secondary" disabled={!draft.tiers.some(Boolean)} onClick={()=>{setDraft({...structuredClone(draft),id:crypto.randomUUID(),name:(draft.name+' copia').trim().slice(0,60)});setError('');}}>Duplicar perfil</button>
      </div>
      <ProtectionTierTable tiers={draft.tiers} update={update}/>
      <p className="hint">El trailing de resguardo sigue desde su propia activación. Si el precio recupera la subida del tramo, el robot reintenta el stop fijo cuando mejore la protección activa.</p>
      {error&&<p className="alert" role="alert">{error}</p>}
      <button className="button primary" type="submit">Guardar perfil</button>
    </fieldset></form>
  </section>;
}
