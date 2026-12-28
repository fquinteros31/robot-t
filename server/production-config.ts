import { isAbsolute } from 'node:path';
import { z } from 'zod';
import { MAX_POLICY_USDT } from './trading-policy';
import { entryPauseState, setEntryPause } from './entry-pause';
import type { Store } from './store';

export const productionConfigSchema = z.object({
  formatVersion: z.literal(1),
  installation: z.literal('vps'),
  accessMode: z.literal('vps'),
  publicOrigin: z.string().url(),
  google: z.object({
    issuer: z.string().url(),
    redirectUri: z.string().url(),
  }).strict(),
  tls: z.object({
    mode: z.literal('reverse-proxy'),
    certificatePath: z.string().min(1),
    privateKeyPath: z.string().min(1),
  }).strict(),
  network: z.object({
    bindAddress: z.string().min(1),
    apiPort: z.number().int().min(1).max(65535),
    publicPort: z.number().int().min(1).max(65535),
    proxyAddress: z.string().min(1),
  }).strict(),
  directories: z.object({
    data: z.string().min(1),
    logs: z.string().min(1),
  }).strict(),
  keyProvider: z.object({
    type: z.enum(['external', 'file']),
    reference: z.string().min(1),
  }).strict(),
  limits: z.object({
    maxOrderUsdt: z.number().finite().positive().max(MAX_POLICY_USDT),
    maxExposureUsdt: z.number().finite().positive().max(MAX_POLICY_USDT),
  }).strict(),
  rehearsal: z.object({
    dataClassification: z.enum(['synthetic', 'rehearsal']),
    realOrderActivationRequiresOwnerApproval: z.literal(true),
  }).strict(),
}).strict();
export type ProductionConfig = z.infer<typeof productionConfigSchema>;

export const REQUIRED_PRODUCTION_ENV = [
  'SPOT_GOOGLE_CLIENT_ID',
  'SPOT_GOOGLE_CLIENT_SECRET',
  'SPOT_VAULT_KEY_PROVIDER_TOKEN',
  'SPOT_CONTROL_TOKEN',
] as const;

const DEV_PORTS = new Set([3000, 3002, 5173, 5174]);
const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

function publicDomain(origin: URL): string {
  return origin.hostname.toLowerCase();
}

function forbiddenSecretKeys(value: unknown, path = ''): string[] {
  if (Array.isArray(value)) return value.flatMap((item, index) => forbiddenSecretKeys(item, `${path}[${index}]`));
  if (!value || typeof value !== 'object') return [];
  const allowedPaths = new Set(['tls.privateKeyPath']);
  const failures: string[] = [];
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    const child = path ? `${path}.${key}` : key;
    if (/^(?:api[_-]?key|api[_-]?secret|client[_-]?secret|bot[_-]?token|master[_-]?key|password|control[_-]?token|session[_-]?secret)$/i.test(key) && !allowedPaths.has(child)) {
      failures.push(child);
    }
    failures.push(...forbiddenSecretKeys(item, child));
  }
  return failures;
}

/** Structural and security validation of the non-secret production configuration. */
export function parseProductionConfig(value: unknown): ProductionConfig {
  const config = productionConfigSchema.parse(value);
  const origin = new URL(config.publicOrigin);
  const redirect = new URL(config.google.redirectUri);
  const issuer = new URL(config.google.issuer);
  const domain = publicDomain(origin);
  if (origin.protocol !== 'https:') throw new Error('El dominio de producción debe usar HTTPS');
  if (!domain.includes('.') || LOOPBACK.has(domain) || /\.(?:local|localhost)$/i.test(domain)) throw new Error('Dominio de producción inválido; no se permite localhost ni red local');
  if (origin.origin !== config.publicOrigin.replace(/\/$/, '') || origin.port !== '' && origin.port !== '443') throw new Error('SPOT_PUBLIC_ORIGIN debe ser un origen HTTPS sin ruta');
  if (redirect.protocol !== 'https:' || redirect.origin !== origin.origin || redirect.pathname !== '/auth/google/callback') throw new Error('La redirección de Google debe usar el dominio de producción y /auth/google/callback');
  if (issuer.protocol !== 'https:') throw new Error('El emisor de Google debe usar HTTPS');
  if (config.network.publicPort !== 443) throw new Error('El puerto público de producción debe ser 443 con TLS');
  if (!LOOPBACK.has(config.network.bindAddress) || !LOOPBACK.has(config.network.proxyAddress)) throw new Error('La API y el proxy deben escuchar solo en loopback');
  if (DEV_PORTS.has(config.network.apiPort) || config.network.apiPort === config.network.publicPort) throw new Error('El puerto de la API no puede reutilizar un puerto de desarrollo o el público');
  if (!isAbsolute(config.directories.data) || !isAbsolute(config.directories.logs)) throw new Error('Los directorios de producción deben ser rutas absolutas');
  if (config.directories.data === config.directories.logs || config.directories.data.startsWith(config.directories.logs + '/') || config.directories.logs.startsWith(config.directories.data + '/')) throw new Error('Los directorios de datos y registros deben estar separados');
  if (config.tls.certificatePath === config.tls.privateKeyPath) throw new Error('El certificado y la clave TLS deben ser archivos distintos');
  if (config.limits.maxExposureUsdt < config.limits.maxOrderUsdt) throw new Error('El límite de exposición debe ser mayor o igual que el límite por orden');
  if (forbiddenSecretKeys(config).length) throw new Error('La configuración de producción no debe contener secretos embebidos');
  return config;
}

export interface ProductionInstallationEvidence {
  env: Record<string, string | undefined>;
  tls?: {
    hostname: string;
    valid: boolean;
    protocol: 'https' | string;
    notAfter: string;
    certificateReadable: boolean;
    privateKeyReadable: boolean;
  };
  keyProvider?: {
    reference: string;
    available: boolean;
    readWriteVerified: boolean;
  };
  permissions?: {
    dataDirectoryOwnerOnly: boolean;
    logsDirectoryOwnerOnly: boolean;
    configFileOwnerOnly: boolean;
    dataDirectoryWritable: boolean;
    logsDirectoryWritable: boolean;
  };
  policy?: {
    maxOrderUsdt: number;
    maxExposureUsdt: number;
  };
  network?: {
    listeningAddresses: string[];
    publicPortHttps: boolean;
    devServerPortsClosed: boolean;
    proxyLoopbackOnly: boolean;
  };
}

export interface ProductionCheck {
  name: 'config' | 'domain' | 'secrets' | 'tls' | 'permissions' | 'key-provider' | 'limits' | 'network';
  ok: boolean;
  message: string;
}

export interface ProductionReadinessReport {
  ok: boolean;
  checks: ProductionCheck[];
  failures: number;
  checkedAt: string;
  lockedUntilReady: true;
}

export function evaluateProductionReadiness(input: {
  config: unknown;
  evidence: ProductionInstallationEvidence;
  now?: () => number;
}): ProductionReadinessReport {
  const now = input.now ?? Date.now;
  const checks: ProductionCheck[] = [];
  let config: ProductionConfig | undefined;
  try {
    config = parseProductionConfig(input.config);
    checks.push({ name: 'config', ok: true, message: 'Configuración de instalación válida.' });
    checks.push({ name: 'domain', ok: true, message: `Dominio HTTPS: ${new URL(config.publicOrigin).hostname}` });
  } catch (error) {
    checks.push({ name: 'config', ok: false, message: error instanceof Error ? error.message : 'Configuración inválida.' });
    checks.push({ name: 'domain', ok: false, message: 'Dominio no verificable sin configuración válida.' });
  }
  const evidence = input.evidence;
  const missingEnv = REQUIRED_PRODUCTION_ENV.filter(key => !evidence.env[key]?.trim());
  checks.push({
    name: 'secrets', ok: missingEnv.length === 0,
    message: missingEnv.length ? `Faltan variables de entorno obligatorias: ${missingEnv.join(', ')}` : 'Secretos inyectados por entorno mediante el gestor privado.',
  });
  if (config && evidence.tls) {
    const tls = evidence.tls;
    const expectedHost = new URL(config.publicOrigin).hostname;
    const notAfter = Date.parse(tls.notAfter);
    const ok = tls.valid && tls.protocol === 'https' && tls.hostname === expectedHost && tls.certificateReadable && tls.privateKeyReadable && Number.isFinite(notAfter) && notAfter > now();
    checks.push({ name: 'tls', ok, message: ok ? `Certificado HTTPS vigente para ${expectedHost}.` : 'TLS inválido, vencido o no corresponde al dominio.' });
  } else checks.push({ name: 'tls', ok: false, message: 'No se aportó evidencia TLS verificable.' });

  const permissions = evidence.permissions;
  const permissionsOk = !!permissions && permissions.dataDirectoryOwnerOnly && permissions.logsDirectoryOwnerOnly &&
    permissions.configFileOwnerOnly && permissions.dataDirectoryWritable && permissions.logsDirectoryWritable;
  checks.push({ name: 'permissions', ok: permissionsOk, message: permissionsOk ? 'Directorios y configuración restringidos al propietario.' : 'Permisos de archivos o directorios inseguros.' });

  const provider = evidence.keyProvider;
  const providerOk = !!provider && provider.available && provider.readWriteVerified && !!config && provider.reference === config.keyProvider.reference;
  checks.push({ name: 'key-provider', ok: providerOk, message: providerOk ? 'Proveedor de claves disponible y lectura/escritura verificadas.' : 'Proveedor de claves no disponible o referencia incorrecta.' });

  const policy = evidence.policy;
  const limitsOk = !!config && !!policy && policy.maxOrderUsdt > 0 && policy.maxExposureUsdt >= policy.maxOrderUsdt &&
    policy.maxOrderUsdt <= config.limits.maxOrderUsdt && policy.maxExposureUsdt <= config.limits.maxExposureUsdt;
  checks.push({ name: 'limits', ok: limitsOk, message: limitsOk ? 'Límites de orden y exposición dentro de la política de producción.' : 'La política persistida falta o supera los límites de producción.' });

  const network = evidence.network;
  const networkOk = !!config && !!network && network.publicPortHttps && network.devServerPortsClosed && network.proxyLoopbackOnly &&
    network.listeningAddresses.length > 0 && network.listeningAddresses.every(address => LOOPBACK.has(address)) &&
    !network.listeningAddresses.some(address => DEV_PORTS.has(Number(address)));
  checks.push({ name: 'network', ok: networkOk, message: networkOk ? 'Solo loopback interno detrás del proxy HTTPS; sin servidor de desarrollo.' : 'Política de red inválida o servidor de desarrollo expuesto.' });

  const failures = checks.filter(check => !check.ok).length;
  return { ok: failures === 0, checks, failures, checkedAt: new Date(now()).toISOString(), lockedUntilReady: true };
}

export const STARTUP_LOCK_REASON = 'Motor bloqueado hasta superar las comprobaciones de instalación';

/** Keeps entries locked during asynchronous startup checks and only unlocks when they pass. */
export class ProductionStartupGate {
  private report?: ProductionReadinessReport;
  private locked = true;
  private readonly store: Store;
  private readonly runtime: { resumeAdmissions(): void };
  private readonly activationQueue: { resume(): void };
  private readonly evaluate: () => Promise<ProductionReadinessReport> | ProductionReadinessReport;
  private readonly now: () => number;
  private readonly lockReason: string;

  constructor(options: {
    store: Store;
    runtime: { resumeAdmissions(): void };
    activationQueue: { resume(): void };
    evaluate: () => Promise<ProductionReadinessReport> | ProductionReadinessReport;
    now?: () => number;
    lockReason?: string;
  }) {
    this.store = options.store;
    this.runtime = options.runtime;
    this.activationQueue = options.activationQueue;
    this.evaluate = options.evaluate;
    this.now = options.now ?? Date.now;
    this.lockReason = options.lockReason ?? STARTUP_LOCK_REASON;
    if(!entryPauseState(this.store).paused)setEntryPause(this.store, true, { reason: this.lockReason, by: 'startup-lock', now: this.now() });
  }

  get isLocked() { return this.locked; }
  get lastReport() { return this.report; }

  async start(): Promise<ProductionReadinessReport> {
    this.report = await this.evaluate();
    if (this.report.ok) {
      const state = entryPauseState(this.store);
      if (state.paused && state.by === 'startup-lock' && state.reason === this.lockReason) {
        setEntryPause(this.store, false, { by: 'startup-lock', now: this.now() });
        this.locked = false;
        this.activationQueue.resume();
        this.runtime.resumeAdmissions();
      }
    }
    return this.report;
  }
}
