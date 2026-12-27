import type { ClientAccessMode } from './api';

export function LoginScreen({mode}:{mode?:ClientAccessMode}){
  return <main className="login-screen" aria-label="Acceso privado">
    <section className="login-card">
      <div className="eyebrow">{mode==='vps'?'ACCESO REMOTO SEGURO':'ACCESO CON GOOGLE'}</div>
      <h1>robot-t</h1>
      <p>Inicia sesión con la cuenta de Google autorizada del propietario. Las acciones sensibles se confirmarán con una llave de acceso.</p>
      <a className="button primary" href="/auth/google/start">Continuar con Google</a>
      <p className="hint">Solo el propietario puede entrar. El alta privada se abre desde la consola del servidor con un código de un solo uso; el primer visitante no se convierte en administrador.</p>
    </section>
  </main>;
}
