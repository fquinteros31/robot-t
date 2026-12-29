import { Component, type ErrorInfo, type ReactNode } from 'react';
import { reportDiagnostic } from './diagnostics';

interface ErrorBoundaryProps {
  children: ReactNode;
  resetKey?: string;
  onReset?: () => void;
  fallbackTitle?: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error, info: ErrorInfo) {
    reportDiagnostic('REACT_RENDER_ERROR', { componentStack: info.componentStack }, error);
  }
  componentDidUpdate(previous: ErrorBoundaryProps) {
    if (this.state.failed && previous.resetKey !== this.props.resetKey) {
      this.setState({ failed: false });
    }
  }
  reset = () => {
    this.setState({ failed: false });
    this.props.onReset?.();
  };
  render() {
    if (!this.state.failed) return this.props.children;
    return <section className="recovery-screen settings-card" role="alert">
      <h1>{this.props.fallbackTitle ?? 'No se pudo mostrar la aplicación'}</h1>
      <p>Ocurrió un error en la pantalla. Puedes reintentar mostrarla sin recargar; tus robots y órdenes no se ven afectados.</p>
      <p>Recargar esta página no cancela ni vuelve a enviar operaciones. El servicio continúa trabajando si sigue encendido.</p>
      <button type="button" className="button secondary" onClick={this.reset}>Reintentar</button>{' '}
      <button type="button" className="button primary" onClick={() => window.location.reload()}>Recargar aplicación</button>
    </section>;
  }
}
