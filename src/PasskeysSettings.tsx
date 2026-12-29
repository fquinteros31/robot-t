import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api, getClientSession } from './api';
import { emergencyConfirmedPaused } from './emergency-state';
import { robotPermissionText, sessionValidityText } from './settings-access';
import type { EmergencyStateController } from './useEmergencyState';
import { Alert, Icon } from './ui-common';

interface PasskeyView {
  id: string;
  label: string;
  createdAt: string;
  deviceType?: string;
  backedUp?: boolean;
  lastUsedAt?: string;
}

export function EmergencyPauseCard({ state }: { state: EmergencyStateController }) {
  const { read, busy, pause, resume, reload: load } = state;
  const confirmedPaused = emergencyConfirmedPaused(read);
  const lastValue = read.phase === 'ready' ? read.value : read.phase === 'error' ? read.last : undefined;
  const lastReadAt = read.phase === 'ready' ? read.readAt : read.phase === 'error' ? read.readAt : undefined;
  const statusText = read.phase === 'loading'
    ? 'Consultando pausa…'
    : read.phase === 'error'
      ? 'No se pudo confirmar el estado de las entradas'
      : read.value.paused ? 'Entradas nuevas pausadas' : 'Entradas nuevas habilitadas';
  return <section className="settings-card emergency-card" aria-label="Pausa de emergencia de entradas">
    <h2><Icon name="shield"/>Pausa de emergencia</h2>
    <p className="hint">Pausa de entradas de este perfil. Bloquea nuevas entradas y compras en cola. No liquida posiciones ni cancela stops; las salidas, protecciones y conciliación siguen funcionando. Pausar solo requiere tu sesión; reanudar exige confirmación con llave de acceso cuando hay una registrada. Este estado no confirma conectividad ni disponibilidad para operar.</p>
    <p role="status"><strong>{statusText}</strong>
      {read.phase === 'ready' && read.value.paused && read.value.reason ? ` · ${read.value.reason}` : ''}
      {read.phase === 'error' && lastValue ? <> · Último valor conocido: {lastValue.paused ? 'pausadas' : 'habilitadas'} · Sin actualizar{lastReadAt ? ` · ${new Date(lastReadAt).toLocaleString('es-CL', { timeZone: 'America/Santiago' })}` : ''}</> : ''}
    </p>
    {read.phase === 'error' && <p className="hint">{read.message}. Puedes solicitar una pausa aunque la lectura haya fallado; no se repetirá una solicitud ya enviada.</p>}
    {confirmedPaused && <p className="hint">Órdenes de entrada ya enviadas que aún pueden ejecutarse: {lastValue?.openEntries ?? 'Sin información'} · Activaciones en cola: {lastValue?.queuedActivations ?? 'Sin información'}.</p>}
    <div className="settings-actions">
      {read.phase === 'error' && <button type="button" className="button secondary" disabled={busy} onClick={() => void load()}>Reintentar consulta</button>}
      {confirmedPaused
        ? <button type="button" className="button primary" disabled={busy} onClick={() => void resume()}>Reanudar entradas</button>
        : <button type="button" className="button danger" disabled={busy} onClick={() => void pause()}>Pausar nuevas entradas</button>}
    </div>
  </section>;
}

interface InvitationView {
  invitationId: string;
  recipient: string;
  profileName?: string;
  status: 'pending' | 'accepted' | 'revoked' | 'expired';
  createdAt: string;
  expiresAt: string;
  acceptedAt?: string;
  revokedAt?: string;
}

export function InvitationsSettings() {
  const [invitations, setInvitations] = useState<InvitationView[]>([]);
  const [unavailable, setUnavailable] = useState(false);
  const [email, setEmail] = useState('');
  const [profileName, setProfileName] = useState('');
  const [created, setCreated] = useState<{ recipient: string; url: string } | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const value = await api<{ invitations?: unknown }>('/invitations');
      if (value && typeof value === 'object' && Array.isArray(value.invitations)) {
        setInvitations(value.invitations.filter((item): item is InvitationView => !!item && typeof item === 'object' && typeof (item as InvitationView).invitationId === 'string'));
      }
    } catch (failure) {
      if ((failure as { code?: string }).code === 'INVITATIONS_UNAVAILABLE') setUnavailable(true);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  // The one-time invitation link lives only in memory: never in the internal
  // navigation URL, storage, analytics or diagnostics. Drop it on unmount
  // or profile change.
  useEffect(() => {
    const clear = () => setCreated(undefined);
    window.addEventListener('spot-profile-changed', clear);
    return () => { window.removeEventListener('spot-profile-changed', clear); clear(); };
  }, []);
  if (unavailable) return null;

  async function create(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setNotice(''); setError(''); setCreated(undefined);
    try {
      const result = await api<{ recipient: string; acceptPath: string }>('/invitations', {
        email: email.trim(),
        ...(profileName.trim() ? { profileName: profileName.trim() } : {}),
      }, 'POST');
      const url = `${window.location.origin}${result.acceptPath}`;
      setCreated({ recipient: result.recipient, url });
      setEmail(''); setProfileName('');
      setNotice(`Invitación creada para ${result.recipient}. El enlace se muestra una sola vez; compártelo por un canal seguro.`);
      await load();
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }

  async function revoke(id: string) {
    setBusy(true); setNotice(''); setError('');
    try {
      await api(`/invitations/${encodeURIComponent(id)}/revoke`, {}, 'POST');
      setCreated(undefined);
      setNotice('Invitación revocada. Cualquier acceso pendiente con ese enlace queda invalidado.');
      await load();
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }

  return <section className="settings-card invitations-card" aria-label="Invitaciones privadas">
    <h2><Icon name="shield"/>Invitaciones privadas</h2>
    <p className="hint">El enlace dura 24 horas y se usa una sola vez. Al aceptarlo, la persona obtiene un perfil sin fecha de vencimiento con sus propios robots, historial y conexiones a Binance y Telegram. El enlace se muestra una sola vez en esta página: no se guarda en la URL de navegación, en analítica ni en diagnósticos; compártelo por un canal seguro y ocúltalo al terminar.</p>
    {error && <Alert onClose={() => setError('')}>{error}</Alert>}
    {notice && <p className="test-result" role="status">{notice}</p>}
    {created && <div className="test-result" role="status">
      <label className="field">Enlace de invitación para {created.recipient} (se muestra una sola vez)
        <input readOnly value={created.url} aria-label="Enlace de invitación" onFocus={event => event.currentTarget.select()}/>
      </label>
      <div className="settings-actions">
        <button type="button" className="button secondary" onClick={async()=>{
          try{await navigator.clipboard.writeText(created.url);setNotice('Enlace copiado. Compártelo solo con el destinatario.');}
          catch{setError('Selecciona y copia el enlace desde el campo de arriba.');}
        }}>Copiar enlace</button>
        <button type="button" className="button secondary" onClick={()=>{setCreated(undefined);setNotice('');}}>Ocultar enlace</button>
      </div>
    </div>}
    <ul className="check-list">
      {invitations.length === 0 ? <li>Sin invitaciones.</li> : invitations.map(invitation =>
        <li key={invitation.invitationId}>
          <strong>{invitation.recipient}</strong>{invitation.profileName ? ` · ${invitation.profileName}` : ''} · {invitation.status === 'pending'
            ? 'Enlace pendiente hasta el '+new Date(invitation.expiresAt).toLocaleString('es-CL', { timeZone: 'America/Santiago' })+' (Chile)'
            : invitation.status === 'accepted' ? 'Invitación aceptada · Perfil sin vencimiento' : invitation.status === 'revoked' ? 'Invitación revocada' : 'Enlace vencido'}
          {invitation.status === 'pending' && <button type="button" className="button secondary" disabled={busy} onClick={() => void revoke(invitation.invitationId)}>Revocar invitación</button>}
        </li>)}
    </ul>
    <form onSubmit={create} aria-label="Crear invitación privada">
      <label className="field">Correo Google del destinatario<input type="email" value={email} onChange={event => setEmail(event.target.value)} maxLength={254} required placeholder="persona@ejemplo.com" disabled={busy}/></label>
      <label className="field">Nombre del perfil (opcional)<input value={profileName} onChange={event => setProfileName(event.target.value)} maxLength={80} placeholder="Perfil de la persona invitada" disabled={busy}/></label>
      <div className="settings-actions"><button className="button primary" disabled={busy}>Crear invitación</button></div>
    </form>
  </section>;
}

export function PasskeysSettings() {
  const [passkeys, setPasskeys] = useState<PasskeyView[]>([]);
  const [unlockUntil,setUnlockUntil]=useState(0);
  const [now,setNow]=useState(Date.now);
  const [remaining, setRemaining] = useState(0);
  const [label, setLabel] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [codes, setCodes] = useState<string[]>([]);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // Availability of the passkey endpoint must be confirmed before offering
  // controls — especially in local mode, where a failed check must not
  // present register/revoke/recovery actions as if keys were manageable.
  const [availability, setAvailability] = useState<'loading'|'ready'|'unavailable'>('loading');
  const [loadError, setLoadError] = useState('');
  const clientSession = getClientSession();
  const remote = clientSession.mode === 'vps' || clientSession.mode === 'local-google';

  const load = useCallback(async () => {
    try {
      const value = await api<{ passkeys?: unknown; recoveryCodesRemaining?: unknown; robotUnlockUntil?:number }>('/security/passkeys');
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('No se pudo comprobar la disponibilidad de llaves.');
      setUnlockUntil(value.robotUnlockUntil??0);
      setNow(Date.now());
      setPasskeys(Array.isArray(value.passkeys) ? value.passkeys.filter((item): item is PasskeyView => !!item && typeof item === 'object' && typeof (item as PasskeyView).id === 'string') : []);
      setRemaining(typeof value.recoveryCodesRemaining === 'number' ? value.recoveryCodesRemaining : 0);
      setAvailability('ready');
      setLoadError('');
    } catch (failure) {
      setAvailability('unavailable');
      setLoadError((failure as Error).message || 'No se pudo comprobar la disponibilidad de llaves.');
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  // Recovery codes and the recovery-code field are sensitive one-time values
  // kept only in memory: clear them on unmount or profile change.
  useEffect(() => {
    const clear = () => { setCodes([]); setRecoveryCode(''); };
    window.addEventListener('spot-profile-changed', clear);
    return () => { window.removeEventListener('spot-profile-changed', clear); clear(); };
  }, []);

  async function register(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setNotice(''); setError(''); setCodes([]);
    try {
      const prepared = await api<{ registrationId: string; options: unknown }>('/security/passkeys/options', { ...(label.trim() ? { label } : {}) }, 'POST');
      const { startRegistration } = await import('@simplewebauthn/browser');
      const response = await startRegistration({ optionsJSON: prepared.options as never });
      const created = await api<PasskeyView>('/security/passkeys', { registrationId: prepared.registrationId, response, ...(label.trim() ? { label } : {}) }, 'POST');
      setNotice(`Llave registrada: ${created.label}.`);
      setLabel('');
      await load();
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }

  async function revoke(id: string) {
    setBusy(true); setNotice(''); setError('');
    try {
      const usedRecovery=!!recoveryCode.trim();
      await api(`/security/passkeys/${encodeURIComponent(id)}/revoke`, { ...(usedRecovery ? { recoveryCode } : {}) }, 'POST');
      setNotice(usedRecovery?'Llave retirada con código de recuperación. En acceso remoto se cierran las sesiones abiertas; registra una llave nueva antes de operar.':'Llave retirada. Las confirmaciones pendientes de esa llave quedan invalidadas.');
      setRecoveryCode('');
      await load();
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }
  async function generateRecovery() {
    setBusy(true); setNotice(''); setError('');
    try {
      const result = await api<{ codes?: unknown }>('/security/recovery-codes', { count: 8 }, 'POST');
      const generated = Array.isArray(result?.codes) ? result.codes.filter((item): item is string => typeof item === 'string') : [];
      setCodes(generated);
      setNotice(generated.length ? 'Guarda estos códigos fuera del VPS. Se muestran una sola vez y cada uno sirve un solo uso.' : '');
      await load();
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }

  useEffect(()=>{
    if(!unlockUntil)return;
    const timer=setInterval(()=>setNow(Date.now()),10_000);
    const refresh=()=>void load();
    window.addEventListener('focus',refresh);
    window.addEventListener('spot-robot-lock',refresh);
    return ()=>{
      clearInterval(timer);
      window.removeEventListener('focus',refresh);
      window.removeEventListener('spot-robot-lock',refresh);
    };
  },[unlockUntil,load]);
  async function lock(){
    setBusy(true);
    try{await api('/security/lock',{},'POST');setUnlockUntil(0);setNotice('Las próximas operaciones volverán a pedir tu llave. Los robots activos siguen funcionando.');}
    catch(failure){setError((failure as Error).message);}
    finally{setBusy(false);}
  }
  return <section className="settings-card passkeys-card" aria-label="Llaves de acceso y recuperación">
    <h2><Icon name="shield"/>Llaves de acceso y recuperación</h2>
    <p className="hint">Tu llave de acceso (passkey) permite crear, editar, activar y detener robots reales durante una hora en esta sesión. Cambiar conexiones, límites o llaves requiere una verificación aparte.</p>
    <p className="hint">{sessionValidityText(remote, clientSession.remembered)}</p>
    {availability === 'loading' && <p className="test-result" role="status">Comprobando disponibilidad de llaves…</p>}
    {availability === 'unavailable' && <>
      <Alert>{loadError}{remote ? '' : ' En modo local se comprueba la disponibilidad de llaves antes de ofrecer controles.'}</Alert>
      <div className="settings-actions"><button type="button" className="button secondary" disabled={busy} onClick={() => void load()}>Reintentar comprobación</button></div>
    </>}
    {availability === 'ready' && <>
    <div className="robot-grant">
      <strong>{robotPermissionText(unlockUntil, now)}</strong>
      {unlockUntil>now&&<button type="button" className="button secondary" disabled={busy} onClick={()=>void lock()}>Bloquear ahora</button>}
    </div>
    {passkeys.length === 1 && <p className="hint">Solo tienes una llave. Registra una segunda en otro dispositivo para no depender de un solo equipo.</p>}
    {passkeys.length === 0 && remaining > 0 && <p className="hint">Puedes retirar una llave perdida con un código de recuperación y registrar una nueva llave antes de operar.</p>}
    {error && <Alert onClose={() => setError('')}>{error}</Alert>}
    {notice && <p className="test-result" role="status">{notice}</p>}
    <ul className="check-list">
      {passkeys.length === 0 ? <li>Sin llaves registradas. Registra tu primera llave de acceso en este dispositivo para proteger las operaciones.</li> : passkeys.map(passkey =>
        <li key={passkey.id}><strong>{passkey.label}</strong> · {new Date(passkey.createdAt).toLocaleString('es-CL', { timeZone: 'America/Santiago' })}{passkey.lastUsedAt ? ` · Último uso ${new Date(passkey.lastUsedAt).toLocaleString('es-CL', { timeZone: 'America/Santiago' })}` : ''} <button type="button" className="button secondary" disabled={busy} onClick={() => void revoke(passkey.id)}>Retirar</button></li>)}
    </ul>
    <form onSubmit={register} aria-label="Registrar llave de acceso">
      <label className="field">Nombre de la llave<input value={label} onChange={event => setLabel(event.target.value)} maxLength={60} placeholder="Teléfono, PC, llave física…" disabled={busy}/></label>
      <div className="settings-actions"><button className="button primary" disabled={busy}>Registrar llave de acceso</button></div>
    </form>
    <label className="field">Código de recuperación de un uso (solo si perdiste el dispositivo)<input type="password" value={recoveryCode} onChange={event => setRecoveryCode(event.target.value)} autoComplete="off" spellCheck={false} placeholder="XXXX-XXXX-XXXX-XXXX" disabled={busy}/></label>
    <p className="hint">Para retirar una llave perdida, llena este campo antes de pulsar «Retirar». Al usar un código se cierran las sesiones abiertas y deberás registrar una llave nueva antes de operar.</p>
    <p className="hint">Códigos de recuperación disponibles: {remaining}. Al generar códigos nuevos se revocan los anteriores. Los códigos se muestran solo en esta página: no se guardan en la URL, en analítica ni en diagnósticos.</p>
    <div className="settings-actions"><button type="button" className="button secondary" disabled={busy} onClick={() => void generateRecovery()}>Generar códigos de recuperación</button></div>
    {codes.length > 0 && <div className="test-result" role="status"><strong>Guárdalos ahora en un lugar privado. Solo se muestran una vez.</strong><pre>{codes.join('\n')}</pre><button type="button" className="button secondary" onClick={()=>setCodes([])}>Ocultar códigos</button></div>}
    </>}
  </section>;
}
