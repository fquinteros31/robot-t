export type AccessMode = 'local' | 'local-google' | 'vps';
export type Installation = 'pc' | 'vps';

/** Policy depends on the installation launcher. An HTTP request can never change it. */
export function accessMode(value: unknown, installation: Installation): AccessMode {
  if (installation === 'vps' && value === 'vps') return value;
  if (installation === 'pc' && (value === 'local' || value === 'local-google')) return value;
  throw new Error('Modo de acceso incompatible con la instalación');
}

export interface RemoteAccessConfig {
  mode: Exclude<AccessMode, 'local'>;
  issuer: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  publicOrigin: string;
}

function required(env: NodeJS.ProcessEnv, key: string): string {
  const value = env[key]?.trim();
  if (!value) throw new Error(`Falta la configuración obligatoria ${key}`);
  return value;
}

export function resolveAccessConfig(env: NodeJS.ProcessEnv = process.env): {
  installation: Installation;
  mode: AccessMode;
  remote?: RemoteAccessConfig;
} {
  const installationValue = env.SPOT_INSTALLATION?.trim() || 'pc';
  if (installationValue !== 'pc' && installationValue !== 'vps') throw new Error('Instalación desconocida: usa pc o vps');
  const installation: Installation = installationValue;
  const mode = accessMode(env.SPOT_ACCESS_MODE?.trim(), installation);
  if (mode === 'local') return { installation, mode };
  const issuer = env.SPOT_GOOGLE_ISSUER?.trim() || 'https://accounts.google.com';
  const clientId = required(env, 'SPOT_GOOGLE_CLIENT_ID');
  const clientSecret = required(env, 'SPOT_GOOGLE_CLIENT_SECRET');
  const redirectUri = required(env, 'SPOT_GOOGLE_REDIRECT_URI');
  const redirect = new URL(redirectUri);
  if (redirect.pathname !== '/auth/google/callback') throw new Error('SPOT_GOOGLE_REDIRECT_URI debe apuntar a /auth/google/callback');
  let publicOrigin: string;
  if (mode === 'vps') {
    if (redirect.protocol !== 'https:') throw new Error('El VPS exige HTTPS para la redirección de Google');
    publicOrigin = env.SPOT_PUBLIC_ORIGIN?.trim() || redirect.origin;
    const origin = new URL(publicOrigin);
    if (origin.protocol !== 'https:' || origin.origin !== publicOrigin.replace(/\/$/, '') || origin.origin !== redirect.origin) {
      throw new Error('SPOT_PUBLIC_ORIGIN debe coincidir con el origen HTTPS de la redirección');
    }
    publicOrigin = origin.origin;
  } else {
    if (redirect.hostname !== '127.0.0.1' && redirect.hostname !== 'localhost') throw new Error('Google local solo admite redirecciones de localhost o 127.0.0.1');
    if (redirect.protocol !== 'http:' && redirect.protocol !== 'https:') throw new Error('Redirección local inválida');
    publicOrigin = (env.SPOT_PUBLIC_ORIGIN?.trim() || redirect.origin).replace(/\/$/, '');
    if (new URL(publicOrigin).origin !== publicOrigin) throw new Error('SPOT_PUBLIC_ORIGIN local debe ser un origen sin ruta');
  }
  return { installation, mode, remote: { mode, issuer, clientId, clientSecret, redirectUri: redirect.toString(), publicOrigin } };
}
