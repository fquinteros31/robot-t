import { Component, type ErrorInfo, type ReactNode } from 'react';
import { reportDiagnostic } from './diagnostics';

export class ErrorBoundary extends Component<{children:ReactNode},{failed:boolean}> {
  state={failed:false};
  static getDerivedStateFromError(){return {failed:true};}
  componentDidCatch(error:Error,info:ErrorInfo){
    reportDiagnostic('REACT_RENDER_ERROR',{componentStack:info.componentStack},error);
  }
  render(){
    if(!this.state.failed)return this.props.children;
    return <main className="recovery-screen"><section className="settings-card" role="alert">
      <h1>No se pudo mostrar la aplicación</h1>
      <p>Ocurrió un error en la pantalla. Recarga para volver a consultar el estado de tus robots.</p>
      <p>Recargar esta página no cancela ni vuelve a enviar órdenes. El servicio continúa trabajando si sigue encendido.</p>
      <button type="button" className="button primary" onClick={()=>window.location.reload()}>Recargar aplicación</button>
    </section></main>;
  }
}
