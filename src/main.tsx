import { installBrowserDiagnostics } from './diagnostics';
import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ErrorBoundary } from './ErrorBoundary';
import { LoginScreen } from './LoginScreen';
import { getClientSession, refreshClientSession, subscribeClientSession } from './api';
import { currentProfileScope } from './profile-scope';
import './styles.css';
import './styles-layout.css';
import './styles-controls.css';
import './auth.css';
installBrowserDiagnostics();
function Root(){
  const [scope,setScope]=useState(currentProfileScope);
  const session=useSyncExternalStore(subscribeClientSession,getClientSession,getClientSession);
  useEffect(()=>{
    const changed=()=>setScope(currentProfileScope());
    window.addEventListener('spot-profile-changed',changed);
    return()=>window.removeEventListener('spot-profile-changed',changed);
  },[]);
  useEffect(()=>{if(session.status==='unknown')void refreshClientSession().catch(()=>{});},[]);
  if(session.status==='unauthenticated'&&session.mode&&session.mode!=='local')return <ErrorBoundary key='login'><LoginScreen mode={session.mode}/></ErrorBoundary>;
  return <ErrorBoundary key={scope}><App/></ErrorBoundary>;
}
createRoot(document.getElementById('root')!).render(<React.StrictMode><Root/></React.StrictMode>);
