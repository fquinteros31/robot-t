import { installBrowserDiagnostics } from './diagnostics';
import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ErrorBoundary } from './ErrorBoundary';
import { LoginScreen } from './LoginScreen';
import { getClientSession, refreshClientSession, subscribeClientSession } from './api';
import { currentProfileScope, installProfileScopeStorageSync } from './profile-scope';
import './tokens.css';
import './styles.css';
import './styles-layout.css';
import './styles-controls.css';
import './workspace.css';
installBrowserDiagnostics();
installProfileScopeStorageSync();
function Root(){
  const [failed,setFailed]=useState(false);
  const [scope,setScope]=useState(currentProfileScope);
  const session=useSyncExternalStore(subscribeClientSession,getClientSession,getClientSession);
  useEffect(()=>{
    const changed=()=>setScope(currentProfileScope());
    window.addEventListener('spot-profile-changed',changed);
    return()=>window.removeEventListener('spot-profile-changed',changed);
  },[]);
  function connect(){
    setFailed(false);
    void refreshClientSession().catch(()=>setFailed(true));
  }
  useEffect(()=>{if(session.status==='unknown')connect();},[]);
  if(session.status==='unknown')return <main className="login-screen"><section className="login-card" role="status">
    <div className="eyebrow">SPOT</div>
    {failed?<><h1>Sin conexión</h1><p>El servidor no respondió. Comprueba la conexión e inténtalo de nuevo.</p><button className="button primary" onClick={connect}>Reintentar</button></>:<h1>Abriendo tu espacio…</h1>}
  </section></main>;
  if(session.status==='unauthenticated'&&session.mode&&session.mode!=='local')return <ErrorBoundary key='login'><LoginScreen mode={session.mode}/></ErrorBoundary>;
  return <ErrorBoundary key={scope}><App/></ErrorBoundary>;
}
createRoot(document.getElementById('root')!).render(<React.StrictMode><Root/></React.StrictMode>);
