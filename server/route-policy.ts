export type RouteAccess = 'public' | 'control' | 'session' | 'approval' | 'approval-real' | 'security';

export interface RoutePolicy {
  method: string;
  path: string;
  access: RouteAccess;
  description: string;
}

const session = (method: string, path: string, description: string): RoutePolicy => ({ method, path, access: 'session', description });
const approval = (method: string, path: string, description: string): RoutePolicy => ({ method, path, access: 'approval', description });
const approvalReal = (method: string, path: string, description: string): RoutePolicy => ({ method, path, access: 'approval-real', description });
const security = (method: string, path: string, description: string): RoutePolicy => ({ method, path, access: 'security', description });

/** Complete inventory for every method and route declared in server/app.ts and server/routes/. */
export const ROUTE_POLICIES: readonly RoutePolicy[] = [
  { method: 'GET', path: '/auth/google/start', access: 'public', description: 'Iniciar acceso con Google' },
  { method: 'GET', path: '/auth/google/callback', access: 'public', description: 'Retorno de Google OIDC' },
  session('GET', '/api/session', 'Consultar sesión actual'),
  session('POST', '/api/logout', 'Cerrar la sesión actual'),
  session('POST', '/api/logout-all', 'Cerrar todas las sesiones del usuario'),
  session('GET', '/api/invitations', 'Consultar invitaciones privadas'),
  approval('POST', '/api/invitations', 'Crear invitaci\u00f3n privada'),
  approval('POST', '/api/invitations/:id/revoke', 'Revocar invitaci\u00f3n privada'),
  session('GET', '/api/public-ip', 'Consultar IP pública del servidor'),
  session('GET', '/api/system', 'Consultar estado del sistema y respaldos'),
  approval('POST', '/api/system/backup', 'Iniciar copia de respaldo'),
  { method: 'POST', path: '/api/service/drain', access: 'control', description: 'Drenar mantenimiento' },
  { method: 'POST', path: '/api/service/resume', access: 'control', description: 'Reanudar mantenimiento' },
  { method: 'POST', path: '/api/service/shutdown', access: 'control', description: 'Apagar el servicio' },
  session('GET', '/api/health', 'Consultar salud del servicio'),
  session('POST', '/api/diagnostics/client', 'Registrar diagnóstico del cliente'),
  session('GET', '/api/bstocks', 'Consultar datos públicos bStocks'),
  session('GET', '/api/settings', 'Consultar configuración'),
  session('GET', '/api/settings/telegram', 'Consultar configuración de Telegram'),
  approval('PUT', '/api/settings/telegram', 'Cambiar destino o reglas de Telegram'),
  approval('DELETE', '/api/settings/telegram', 'Retirar configuración de Telegram'),
  approval('POST', '/api/settings/telegram/test', 'Enviar mensaje de prueba de Telegram'),
  approval('POST', '/api/settings/telegram/pair', 'Iniciar emparejamiento de Telegram'),
  approval('POST', '/api/settings/telegram/pair/confirm', 'Confirmar emparejamiento de Telegram'),
  session('PUT', '/api/settings/market-session', 'Ajustar hora de apertura de mercado'),
  session('GET', '/api/stop-protection/profiles', 'Consultar perfiles de tramos'),
  approval('PUT', '/api/stop-protection/profiles/:id', 'Guardar perfil de tramos'),
  session('GET', '/api/stop-protection/positions', 'Consultar posiciones protegidas'),
  session('GET', '/api/stop-protection/activity', 'Consultar actividad de tramos'),
  session('PUT', '/api/stop-protection/activity', 'Ajustar paso de avisos de tramos'),
  session('GET', '/api/stop-protection/history', 'Consultar historial de tramos'),
  session('GET', '/api/stop-protection/unprotected', 'Consultar saldos sin protección'),
  session('GET', '/api/stop-protection/choices', 'Consultar compras y ventas candidatas'),
  session('GET', '/api/after-sale/sources', 'Consultar fuentes de espera tras venta'),
  approvalReal('POST', '/api/stop-protection/positions', 'Proteger compra manual y armar espera'),
  approvalReal('POST', '/api/stop-protection/positions/:id/resume', 'Reanudar seguimiento de posición'),
  approvalReal('POST', '/api/stop-protection/positions/:id/pause', 'Pausar seguimiento de posición'),
  approvalReal('POST', '/api/stop-protection/positions/:id/manual-stop', 'Modificar stop manual'),
  approvalReal('PUT', '/api/stop-protection/positions/:id/profile', 'Cambiar perfil de tramos de la posición'),
  approval('POST', '/api/settings/test', 'Probar credenciales de Binance'),
  approval('POST', '/api/settings/binance/prepare', 'Preparar cambio de credenciales de Binance'),
  approval('POST', '/api/settings/binance/confirm', 'Confirmar cambio de credenciales de Binance'),
  approval('POST', '/api/settings/binance/cancel', 'Cancelar cambio de credenciales de Binance'),
  approval('PUT', '/api/settings', 'Guardar o reemplazar conexión de Binance'),
  approval('DELETE', '/api/settings', 'Eliminar conexión de Binance'),
  session('POST', '/api/environment', 'Cambiar cuenta mostrada'),
  session('GET', '/api/dashboard', 'Consultar panel'),
  session('GET', '/api/history', 'Consultar historial'),
  session('GET', '/api/coin-symbols', 'Consultar símbolos con historial'),
  session('GET', '/api/coin-stats', 'Consultar estadísticas por moneda'),
  session('GET', '/api/daily-pnl/robots', 'Consultar P/L diario de robots'),
  session('GET', '/api/daily-pnl/manual', 'Consultar P/L manual diario'),
  session('GET', '/api/portfolio', 'Ruta retirada de cartera'),
  session('GET', '/api/portfolio/prices', 'Ruta retirada de precios de cartera'),
  session('GET', '/api/symbols', 'Consultar símbolos Spot'),
  session('GET', '/api/price/:symbol', 'Consultar precio'),
  session('GET', '/api/market-minimum/:symbol', 'Consultar mínimo histórico'),
  session('POST', '/api/backtest', 'Simular backtest'),
  session('POST', '/api/backtest/optimizations', 'Simular optimización'),
  session('GET', '/api/backtest/optimizations/:id', 'Consultar optimización'),
  session('GET', '/api/backtest/optimizations/:id/progress', 'Consultar progreso de optimización'),
  session('GET', '/api/backtest/optimizations/:id/files/:kind', 'Descargar informe de optimización'),
  session('GET', '/api/backtest/optimizations/:id/coins/:symbol/files/:kind', 'Descargar informe por moneda'),
  session('POST', '/api/backtest/optimizations/:id/cancel', 'Cancelar simulación de optimización'),
  session('GET', '/api/activations', 'Consultar cola de activaciones'),
  session('GET', '/api/activation-operations', 'Consultar recibos recientes'),
  session('GET', '/api/activation-operations/:id', 'Consultar recibo de activación'),
  session('POST', '/api/activation-operations/:id/close-missing', 'Cerrar recibo ausente'),
  session('POST', '/api/after-sale/prepare', 'Preparar espera tras venta'),
  approvalReal('POST', '/api/presets/:id/after-sale', 'Armar espera tras venta'),
  session('POST', '/api/presets/:id/after-sale/cancel', 'Cancelar espera tras venta'),
  session('POST', '/api/activations/prepare', 'Preparar plan de activación'),
  approvalReal('POST', '/api/activations', 'Activar robots'),
  approvalReal('POST', '/api/activations/:id/cancel', 'Cancelar activación en cola'),
  approvalReal('POST', '/api/presets/:id/play', 'Activar robot'),
  approvalReal('POST', '/api/presets/:id/stop', 'Detener robot'),
  session('GET', '/api/presets/state', 'Consultar estado resumido de robots'),
  session('GET', '/api/presets', 'Consultar configuraciones de robots'),
  approvalReal('POST', '/api/presets/play-many', 'Activar varios robots'),
  approvalReal('PUT', '/api/presets/capital', 'Cambiar capital de configuraciones'),
  approvalReal('DELETE', '/api/presets', 'Eliminar configuraciones por grupo'),
  session('POST', '/api/presets/import/preview', 'Previsualizar importación de configuraciones'),
  approvalReal('POST', '/api/presets/import', 'Importar configuraciones'),
  approvalReal('PATCH', '/api/presets/:id', 'Editar orden o capital de un robot'),
  approvalReal('POST', '/api/presets', 'Crear borrador de configuración de robot'),
  approvalReal('PUT', '/api/presets/:id', 'Guardar configuración de robot'),
  approvalReal('DELETE', '/api/presets/:id', 'Eliminar configuración de robot'),
  session('POST', '/api/bots/preview', 'Simular compra'),
  approvalReal('POST', '/api/bots', 'Crear robot inmediato'),
  approvalReal('POST', '/api/bots/:id/cancel', 'Detener o cancelar robot'),
  approvalReal('POST', '/api/bots/:id/reprotect', 'Volver a proteger posición'),
  approvalReal('POST', '/api/bots/:id/remove-tracking', 'Retirar seguimiento local'),
  approval('DELETE', '/api/bots/history/cancelled', 'Borrar historial cancelado'),
  approval('DELETE', '/api/bots/:id/history', 'Borrar ejecución del historial'),
  session('GET', '/api/events', 'Consultar eventos'),
  session('POST', '/api/demo/:id/event', 'Simular evento de compra o venta Demo'),
  session('GET', '/api/emergency', 'Consultar pausa de nuevas entradas'),
  session('POST', '/api/emergency/pause', 'Pausar nuevas entradas de emergencia'),
  approval('POST', '/api/emergency/resume', 'Reanudar nuevas entradas'),
  session('GET', '/api/trading-policy', 'Consultar límites del motor'),
  approval('PUT', '/api/trading-policy', 'Cambiar límites de orden y exposición'),
  session('GET', '/api/approvals/:id', 'Consultar recibo de confirmación'),
  session('POST', '/api/security/lock', 'Bloquear operaciones de robots en esta sesión'),
  security('GET', '/api/security/passkeys', 'Consultar llaves de acceso y recuperación'),
  security('POST', '/api/security/passkeys/options', 'Preparar registro de llave de acceso'),
  security('POST', '/api/security/passkeys', 'Registrar llave de acceso'),
  security('POST', '/api/security/passkeys/:id/revoke', 'Retirar llave de acceso'),
  security('POST', '/api/security/recovery-codes', 'Generar códigos de recuperación'),
  security('POST', '/api/security/recovery-codes/redeem', 'Consumir código de recuperación'),
  { method: 'GET', path: '/{*path}', access: 'public', description: 'Recursos estáticos y pantalla de acceso' },
];

function pattern(path: string): RegExp {
  if (path === '/{*path}') return /^\/(?!api(?:\/|$)).*/;
  const escaped = path
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/:([A-Za-z0-9_]+)/g, '[^/]+');
  return new RegExp(`^${escaped}$`);
}

export function routePolicy(method: string, path: string): RoutePolicy | undefined {
  const upper = method.toUpperCase();
  const cleanPath = path.split('?')[0];
  return ROUTE_POLICIES.find(policy => policy.method === upper && pattern(policy.path).test(cleanPath));
}
