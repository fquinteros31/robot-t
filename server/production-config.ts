import { isAbsolute } from 'node:path';
import { z } from 'zod';
import { MAX_POLICY_USDT } from './trading-policy';
import { entryPauseState, setEntryPause, setInstallationAccredited, setInstallationBlocked, effectiveAdmission } from './entry-pause';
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

/**
 * Evidencia emitida por el componente autorizado de la instalación (p. ej.
 * su verificador ejecutado como root), nunca por la web: la procedencia
 * declara origen, antigüedad máxima y resultado. El camino de producción
 * solo acepta `source: 'installation-verifier'` con `result: 'pass'` y
 * rechaza cualquier evidencia marcada como sintética o con otro origen.
 */
export interface ProductionEvidenceProvenance {
  source: string;
  synthetic?: boolean;
  checkedAt: string;
  maxAgeMs?: number;
  result?: string;
}

export const PRODUCTION_EVIDENCE_SOURCE = 'installation-verifier';
export const DEFAULT_EVIDENCE_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
export const MAX_EVIDENCE_MAX_AGE_MS = 90 * 24 * 60 * 60_000;
const EVIDENCE_FUTURE_SKEW_MS = 5 * 60_000;

export interface ProductionInstallationEvidence {
  env: Record<string, string | undefined>;
  provenance?: ProductionEvidenceProvenance;
  tls?: {
    hostname: string;
    valid: boolean;
    protocol: 'https' | string;
    notAfter: string;
    certificateReadable: boolean;
    /** El terminador (proxy inverso) sirve el certificado; la web nunca lee su clave privada. */
    terminatedByProxy: boolean;
    privateKeyAccessibleToWeb: boolean;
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
    /** Permisos comprobados por cada usuario del sistema implicado. */
    users?: Array<{ user: string; ownerOnly: boolean; writable: boolean }>;
  };
  isolation?: {
    separateOperatingSystemUsers: boolean;
    separateDataDirectories: boolean;
    webCannotReadPrivateKey: boolean;
  };
  singleInstance?: {
    lockHeld: boolean;
    verifiedAt?: string;
  };
  backupRestore?: {
    restorable: boolean;
    verifiedAt: string;
    profiles?: number;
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
  name: 'config' | 'domain' | 'secrets' | 'tls' | 'permissions' | 'key-provider' | 'limits' | 'network'
    | 'provenance' | 'isolation' | 'single-instance' | 'backup-restore';
  ok: boolean;
  message: string;
}

export interface ProductionReadinessReport {
  ok: boolean;
  checks: ProductionCheck[];
  failures: number;
  checkedAt: string;
  lockedUntilReady: true;
  evidenceCheckedAt?: string;
  evidenceExpiresAt?: string;
  evidenceSource?: string;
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
    // TLS lo termina el proxy: se exige certificado vigente leído por el
    // terminador y que la clave privada NO sea accesible desde la web.
    const ok = tls.valid && tls.protocol === 'https' && tls.hostname === expectedHost && tls.certificateReadable
      && tls.terminatedByProxy === true && tls.privateKeyAccessibleToWeb === false
      && Number.isFinite(notAfter) && notAfter > now();
    checks.push({ name: 'tls', ok, message: ok ? `Certificado HTTPS vigente para ${expectedHost}, servido por el terminador.` : 'TLS inválido, vencido, no corresponde al dominio o la clave no está aislada de la web.' });
  } else checks.push({ name: 'tls', ok: false, message: 'No se aportó evidencia TLS verificable.' });

  const permissions = evidence.permissions;
  const usersOk = !!permissions?.users && permissions.users.length > 0
    && permissions.users.every(user => !!user.user?.trim() && user.ownerOnly === true && user.writable === true);
  const permissionsOk = !!permissions && permissions.dataDirectoryOwnerOnly && permissions.logsDirectoryOwnerOnly &&
    permissions.configFileOwnerOnly && permissions.dataDirectoryWritable && permissions.logsDirectoryWritable && usersOk;
  checks.push({ name: 'permissions', ok: permissionsOk, message: permissionsOk ? 'Directorios, configuración y permisos por usuario restringidos al propietario.' : 'Permisos de archivos, directorios o usuarios inseguros o sin comprobar.' });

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

  // Procedencia: solo el verificador autorizado de la instalación puede
  // acreditar evidencia, con resultado favorable y dentro de su ventana de
  // antigüedad. La evidencia sintética o de otro origen se rechaza siempre
  // en este camino de producción.
  const provenance = evidence.provenance;
  const checkedAtMs = provenance ? Date.parse(provenance.checkedAt) : NaN;
  const declaredMaxAge = provenance?.maxAgeMs;
  const maxAgeMs = declaredMaxAge === undefined ? DEFAULT_EVIDENCE_MAX_AGE_MS : declaredMaxAge;
  const provenanceOk = !!provenance && provenance.source === PRODUCTION_EVIDENCE_SOURCE && provenance.synthetic !== true
    && provenance.result === 'pass' && Number.isFinite(checkedAtMs)
    && Number.isFinite(maxAgeMs) && maxAgeMs > 0 && maxAgeMs <= MAX_EVIDENCE_MAX_AGE_MS
    && checkedAtMs <= now() + EVIDENCE_FUTURE_SKEW_MS && now() - checkedAtMs <= maxAgeMs;
  checks.push({
    name: 'provenance', ok: provenanceOk,
    message: provenanceOk ? 'Evidencia emitida por el verificador de la instalación y dentro de su vigencia.'
      : 'Evidencia ausente, sintética, de otro origen, con resultado no favorable o vencida.',
  });

  const isolation = evidence.isolation;
  const isolationOk = !!isolation && isolation.separateOperatingSystemUsers === true
    && isolation.separateDataDirectories === true && isolation.webCannotReadPrivateKey === true;
  checks.push({ name: 'isolation', ok: isolationOk, message: isolationOk ? 'Usuarios, directorios de datos y clave privada del proxy aislados.' : 'El aislamiento entre web, motor y proxy no está acreditado.' });

  const singleInstance = evidence.singleInstance;
  const singleInstanceOk = !!singleInstance && singleInstance.lockHeld === true;
  checks.push({ name: 'single-instance', ok: singleInstanceOk, message: singleInstanceOk ? 'La instancia única está acreditada por la instalación.' : 'La propiedad única de la instancia no está acreditada.' });

  const backupRestore = evidence.backupRestore;
  const backupCheckedAt = backupRestore ? Date.parse(backupRestore.verifiedAt) : NaN;
  const backupRestoreOk = !!backupRestore && backupRestore.restorable === true && Number.isFinite(backupCheckedAt)
    && backupCheckedAt <= now() + EVIDENCE_FUTURE_SKEW_MS && now() - backupCheckedAt <= MAX_EVIDENCE_MAX_AGE_MS;
  checks.push({ name: 'backup-restore', ok: backupRestoreOk, message: backupRestoreOk ? 'La copia de respaldo es restaurable según el ensayo acreditado.' : 'Falta un ensayo de restauración acreditable y vigente.' });

  const failures = checks.filter(check => !check.ok).length;
  const evidenceExpiresAt = Number.isFinite(checkedAtMs) && Number.isFinite(maxAgeMs) && maxAgeMs > 0
    ? new Date(checkedAtMs + Math.min(maxAgeMs, MAX_EVIDENCE_MAX_AGE_MS)).toISOString() : undefined;
  return {
    ok: failures === 0, checks, failures, checkedAt: new Date(now()).toISOString(), lockedUntilReady: true,
    ...(Number.isFinite(checkedAtMs) ? { evidenceCheckedAt: new Date(checkedAtMs).toISOString() } : {}),
    ...(evidenceExpiresAt ? { evidenceExpiresAt } : {}),
    ...(provenance?.source ? { evidenceSource: provenance.source } : {}),
  };
}

export const STARTUP_LOCK_REASON = 'Motor bloqueado hasta superar las comprobaciones de instalación';

/**
 * Mantiene las entradas bloqueadas por la acreditación de la instalación
 * durante las comprobaciones del arranque. Un resultado favorable acredita
 * la instalación, pero nunca levanta una pausa manual ni una política
 * pendiente; un resultado desfavorable conserva el bloqueo de instalación
 * sin tocar las tareas que protegen y concilian posiciones.
 */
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
    setInstallationBlocked(this.store, { reason: this.lockReason, source: 'startup-lock', now: this.now() });
  }

  get isLocked() { return this.locked; }
  get lastReport() { return this.report; }

  async start(): Promise<ProductionReadinessReport> {
    try {
      this.report = await this.evaluate();
    } catch {
      this.report = {
        ok: false,
        checks: [{ name: 'config', ok: false, message: 'No se pudo completar la comprobación de la instalación.' }],
        failures: 1, checkedAt: new Date(this.now()).toISOString(), lockedUntilReady: true,
      };
    }
    if (this.report.ok) {
      setInstallationAccredited(this.store, {
        checkedAt: this.report.evidenceCheckedAt ?? this.report.checkedAt,
        expiresAt: this.report.evidenceExpiresAt,
        source: this.report.evidenceSource ?? PRODUCTION_EVIDENCE_SOURCE,
        now: this.now(),
      });
      // Pausa heredada del antiguo bloqueo de arranque: la sustituía la
      // acreditación anterior; se retira solo si sigue siendo esa pausa.
      const legacy = entryPauseState(this.store);
      if (legacy.paused && legacy.by === 'startup-lock') setEntryPause(this.store, false, { by: 'startup-lock', now: this.now() });
      if (effectiveAdmission(this.store, this.now()).admitted) {
        this.locked = false;
        this.activationQueue.resume();
        this.runtime.resumeAdmissions();
      }
    } else {
      const failed = this.report.checks.find(check => !check.ok);
      setInstallationBlocked(this.store, {
        reason: failed ? `La instalación no está acreditada: ${failed.message}` : this.lockReason,
        source: 'startup-lock', now: this.now(),
      });
    }
    return this.report;
  }
}
