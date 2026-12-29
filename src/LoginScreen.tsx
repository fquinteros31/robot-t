import { useState } from 'react';
import type { ClientAccessMode } from './api';

export function LoginScreen({mode}:{mode?:ClientAccessMode}){
  const [remember,setRemember]=useState(false);
  return <main className="login-screen" aria-label="Acceso privado">
    <section className="login-card">
      <div className="eyebrow">SPOT · {mode==='vps'?'ACCESO PRIVADO':'ACCESO CON GOOGLE'}</div>
      <h1>Tu espacio de trading</h1>
      <p>Usa la cuenta de Google con la que activaste tu perfil para acceder a tus robots, conexiones e historial.</p>
      <label className="device-check"><input type="checkbox" checked={remember} onChange={event=>setRemember(event.target.checked)}/>Mantener mi sesión en este dispositivo</label>
      <p className="hint">Solo en un equipo personal. Tras 180 días sin renovar la sesión tendrás que entrar de nuevo. Esta vigencia de la sesión es distinta del permiso temporal de operaciones: para operar en Real necesitarás tu llave de acceso, que autoriza durante 1 hora.</p>
      <a className="button primary" href={remember?'/auth/google/start?remember=1':'/auth/google/start'}>Continuar con Google</a>
      <p className="hint">Si acabas de recibir una invitación, abre primero el enlace privado. Para operar en Real necesitarás tu llave de acceso.</p>
    </section>
  </main>;
}
