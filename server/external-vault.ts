import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Vault, type AsyncVaultKeyProvider, type VaultKeyring, type VaultOptions } from './security';

/**
 * External custody contract (M47).
 *
 * A custody reference identifies where a profile's key version lives, e.g.
 * `fake://profile-a/v2`. It is an opaque, non-secret identifier: it must never
 * carry credentials, tokens or key material, and callers record it only so a
 * restore can ask the right custodian again. The actual provider credential
 * stays with the operator/provider account and is out of scope for this delivery.
 *
 * Two provider shapes are compatible with the existing local `Vault`:
 * - Unwrap providers ({@link AsyncVaultKeyProvider}): they return the versioned
 *   keyring to an async open performed outside the order cycle; afterwards the
 *   vault works synchronously from memory and staged rotations persist back
 *   through the same async boundary (see `Vault.openAsync`).
 * - Non-exporting providers ({@link ExternalEnvelopeProvider}): keys never leave
 *   the provider. Callers only ask it to protect/open envelopes per profile and
 *   version. `ExternalEnvelopeVault` models that contract with `ext1:` envelopes.
 *
 * Neither shape may block the event loop with synchronous remote calls nor dump
 * plaintext or keys into a temporary file. Provider errors are classified
 * without copying provider payloads (which could contain sensitive detail)
 * into application errors or logs.
 */
export type ExternalVaultAccessKind = 'temporary-unavailable' | 'wrong-key' | 'access-lost' | 'denied';

export class ExternalVaultError extends Error {
  readonly code = 'EXTERNAL_VAULT';
  readonly kind: ExternalVaultAccessKind;
  readonly retryable: boolean;
  readonly profileId?: string;
  readonly reference?: string;
  constructor(kind: ExternalVaultAccessKind, message: string, detail: { profileId?: string; reference?: string; retryable?: boolean } = {}) {
    super(message);
    this.name = 'ExternalVaultError';
    this.kind = kind;
    this.retryable = detail.retryable ?? kind === 'temporary-unavailable';
    if (detail.profileId !== undefined) this.profileId = detail.profileId;
    if (detail.reference !== undefined) this.reference = detail.reference;
  }
}

export function isExternalVaultError(error: unknown): error is ExternalVaultError {
  return error instanceof ExternalVaultError
    || (error instanceof Error && (error as { code?: unknown }).code === 'EXTERNAL_VAULT' && typeof (error as { kind?: unknown }).kind === 'string');
}

export interface ExternalCustodyReference {
  provider: string;
  profileId: string;
  /** Opaque non-secret reference, e.g. `fake://profile-a/v2`. */
  reference: string;
  version: number;
}

export interface ExternalCustodyRecord {
  profileId: string;
  scope: string;
  provider: string;
  activeVersion: number;
  versions: Array<{ version: number; reference: string; createdAt: string; active: boolean }>;
  operationsRequired: string[];
}

export interface EnvelopeProtectInput {
  profileId: string;
  /** Full reference for the version, or empty to use the profile's active version. */
  reference?: string;
  version?: number;
  plaintext: string | Buffer;
  aad?: string;
}

export interface EnvelopeOpenInput {
  profileId: string;
  reference?: string;
  version?: number;
  sealed: string;
  aad?: string;
}

/** Non-exporting envelope custody: protect/open plus staged version preparation. */
export interface ExternalEnvelopeProvider {
  readonly name: string;
  protect(input: EnvelopeProtectInput): Promise<string>;
  open(input: EnvelopeOpenInput): Promise<Buffer>;
  prepareVersion(input: { profileId: string; referenceBase?: string }): Promise<ExternalCustodyReference>;
  activateVersion(input: { profileId: string; version: number }): Promise<ExternalCustodyReference>;
  custodyRecord(profileId: string): Promise<ExternalCustodyRecord>;
}

function assertSafeId(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 200 || /[\s\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new ExternalVaultError('wrong-key', `La referencia de custodia (${label}) no es un identificador válido`);
  }
  return trimmed;
}

const delay = (ms: number) => ms > 0 ? new Promise<void>(resolve => setTimeout(resolve, ms)) : Promise.resolve();

interface FakeProfileState {
  keys: Map<number, Buffer>;
  createdAt: Map<number, string>;
  active: number;
  referenceBase: string;
}

export interface FakeExternalVaultOptions {
  providerName?: string;
  latencyMs?: number;
  now?: () => Date;
  /** Profiles the fake provider always denies (policy denial, not retryable). */
  denyProfiles?: Iterable<string>;
  /** Profiles the fake provider reports as temporarily unavailable. */
  unavailableProfiles?: Iterable<string>;
}

/**
 * Controllable fake custodian: no network, no files, per-profile isolation.
 * Faults (latency, denial, unavailability, failed load/save/prepare/activate)
 * are injectable per call so rotation and restore paths can be rehearsed.
 * It implements both contract shapes: envelope protect/open (keys stay inside)
 * and, for local `Vault` compatibility rehearsals only, keyring unwrap/save
 * through {@link FakeExternalVaultProvider.keyProviderFor}.
 */
export class FakeExternalVaultProvider implements ExternalEnvelopeProvider {
  readonly name: string;
  private readonly profiles = new Map<string, FakeProfileState>();
  private readonly denied = new Set<string>();
  private readonly unavailable = new Set<string>();
  private latencyMs: number;
  private readonly now: () => Date;
  private failNextLoad = 0;
  private failNextSave = 0;
  private failNextProtect = 0;
  private failNextOpen = 0;
  private denyNext = 0;
  private unavailableNext = 0;
  failPrepareVersion = false;
  failActivateVersion = false;

  constructor(options: FakeExternalVaultOptions = {}) {
    this.name = options.providerName ?? 'fake-external';
    this.latencyMs = options.latencyMs ?? 0;
    this.now = options.now ?? (() => new Date());
    for (const profileId of options.denyProfiles ?? []) this.denied.add(profileId);
    for (const profileId of options.unavailableProfiles ?? []) this.unavailable.add(profileId);
  }

  setLatencyMs(ms: number): void { this.latencyMs = ms; }
  denyProfile(profileId: string): void { this.denied.add(profileId); }
  allowProfile(profileId: string): void { this.denied.delete(profileId); this.unavailable.delete(profileId); }
  setUnavailable(profileId: string, unavailable: boolean): void { if (unavailable) this.unavailable.add(profileId); else this.unavailable.delete(profileId); }
  failNextLoads(count: number): void { this.failNextLoad = count; }
  failNextSaves(count: number): void { this.failNextSave = count; }
  failNextProtects(count: number): void { this.failNextProtect = count; }
  failNextOpens(count: number): void { this.failNextOpen = count; }
  denyNextCalls(count: number): void { this.denyNext = count; }
  unavailableNextCalls(count: number): void { this.unavailableNext = count; }

  private referenceFor(profileId: string, state: FakeProfileState, version: number): string {
    return `${state.referenceBase}/v${version}`;
  }

  private ensureProfile(profileId: string, referenceBase?: string): FakeProfileState {
    const id = assertSafeId(profileId, 'perfil');
    let state = this.profiles.get(id);
    if (!state) {
      state = {
        keys: new Map([[1, randomBytes(32)]]),
        createdAt: new Map([[1, this.now().toISOString()]]),
        active: 1,
        referenceBase: assertSafeId(referenceBase ?? `fake://${id}`, 'referencia'),
      };
      this.profiles.set(id, state);
    } else if (referenceBase) {
      state.referenceBase = assertSafeId(referenceBase, 'referencia');
    }
    return state;
  }

  private async gate(profileId: string, reference?: string): Promise<void> {
    await delay(this.latencyMs);
    const detail = { profileId, ...(reference ? { reference } : {}) };
    if (this.denyNext > 0) { this.denyNext--; throw new ExternalVaultError('denied', 'El proveedor externo denegó el acceso a la custodia del perfil', detail); }
    if (this.unavailableNext > 0) { this.unavailableNext--; throw new ExternalVaultError('temporary-unavailable', 'El proveedor externo no está disponible temporalmente', detail); }
    if (this.denied.has(profileId)) throw new ExternalVaultError('denied', 'El proveedor externo denegó el acceso a la custodia del perfil', detail);
    if (this.unavailable.has(profileId)) throw new ExternalVaultError('temporary-unavailable', 'El proveedor externo no está disponible temporalmente', detail);
  }

  private aad(profileId: string, reference: string, version: number, extra?: string): Buffer {
    return Buffer.from(`robot-t-ext|${this.name}|${profileId}|${reference}|v${version}|${extra ?? ''}`, 'utf8');
  }

  async protect(input: EnvelopeProtectInput): Promise<string> {
    const profileId = assertSafeId(input.profileId, 'perfil');
    await this.gate(profileId, input.reference);
    if (this.failNextProtect > 0) { this.failNextProtect--; throw new ExternalVaultError('temporary-unavailable', 'El proveedor externo no pudo proteger el sobre', { profileId }); }
    const state = this.ensureProfile(profileId);
    const version = input.version ?? state.active;
    const key = state.keys.get(version);
    if (!key) throw new ExternalVaultError('access-lost', 'La versión de custodia indicada no está custodiada', { profileId, reference: input.reference });
    const reference = this.referenceFor(profileId, state, version);
    if (input.reference && assertSafeId(input.reference, 'referencia') !== reference) {
      throw new ExternalVaultError('wrong-key', 'La referencia de custodia no corresponde al perfil ni a la versión', { profileId, reference: input.reference });
    }
    const plaintext = Buffer.isBuffer(input.plaintext) ? input.plaintext : Buffer.from(input.plaintext, 'utf8');
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(this.aad(profileId, reference, version, input.aad));
    const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return `ext1:${version}:${Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64')}`;
  }

  async open(input: EnvelopeOpenInput): Promise<Buffer> {
    const profileId = assertSafeId(input.profileId, 'perfil');
    await this.gate(profileId, input.reference);
    if (this.failNextOpen > 0) { this.failNextOpen--; throw new ExternalVaultError('temporary-unavailable', 'El proveedor externo no pudo abrir el sobre', { profileId }); }
    const match = /^ext1:(\d+):([A-Za-z0-9+/=]+)$/.exec(input.sealed.trim());
    if (!match) throw new ExternalVaultError('wrong-key', 'El sobre externo no es válido para este perfil', { profileId, reference: input.reference });
    const version = input.version ?? Number(match[1]);
    const state = this.profiles.get(profileId);
    if (!state) throw new ExternalVaultError('access-lost', 'El perfil no tiene custodia externa', { profileId, reference: input.reference });
    const key = state.keys.get(version);
    if (!key) throw new ExternalVaultError('access-lost', 'La versión de custodia del sobre no está custodiada', { profileId, reference: input.reference });
    const reference = this.referenceFor(profileId, state, version);
    if (input.reference && assertSafeId(input.reference, 'referencia') !== reference) {
      throw new ExternalVaultError('wrong-key', 'La referencia de custodia no corresponde al perfil ni a la versión', { profileId, reference: input.reference });
    }
    try {
      const data = Buffer.from(match[2], 'base64');
      if (data.length < 28) throw new Error('short');
      const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
      decipher.setAAD(this.aad(profileId, reference, version, input.aad));
      decipher.setAuthTag(data.subarray(12, 28));
      return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]);
    } catch {
      throw new ExternalVaultError('wrong-key', 'El sobre externo no se pudo abrir con la custodia de este perfil', { profileId, reference: input.reference });
    }
  }

  async prepareVersion(input: { profileId: string; referenceBase?: string }): Promise<ExternalCustodyReference> {
    const profileId = assertSafeId(input.profileId, 'perfil');
    await this.gate(profileId, input.referenceBase);
    if (this.failPrepareVersion) throw new ExternalVaultError('temporary-unavailable', 'El proveedor externo no pudo preparar la nueva versión de custodia', { profileId });
    const state = this.ensureProfile(profileId, input.referenceBase);
    const version = Math.max(...state.keys.keys()) + 1;
    state.keys.set(version, randomBytes(32));
    state.createdAt.set(version, this.now().toISOString());
    return { provider: this.name, profileId, reference: this.referenceFor(profileId, state, version), version };
  }

  async activateVersion(input: { profileId: string; version: number }): Promise<ExternalCustodyReference> {
    const profileId = assertSafeId(input.profileId, 'perfil');
    await this.gate(profileId);
    if (this.failActivateVersion) throw new ExternalVaultError('temporary-unavailable', 'El proveedor externo no pudo activar la versión de custodia', { profileId });
    const state = this.profiles.get(profileId);
    if (!state || !state.keys.has(input.version)) throw new ExternalVaultError('access-lost', 'La versión de custodia indicada no está custodiada', { profileId });
    state.active = input.version;
    return { provider: this.name, profileId, reference: this.referenceFor(profileId, state, input.version), version: input.version };
  }

  async custodyRecord(profileId: string): Promise<ExternalCustodyRecord> {
    const id = assertSafeId(profileId, 'perfil');
    await this.gate(id);
    const state = this.profiles.get(id);
    if (!state) {
      return { profileId: id, scope: `profile:${id}`, provider: this.name, activeVersion: 0, versions: [], operationsRequired: ['protect', 'open', 'prepare-version', 'activate-version'] };
    }
    return {
      profileId: id,
      scope: `profile:${id}`,
      provider: this.name,
      activeVersion: state.active,
      versions: [...state.keys.keys()].sort((a, b) => a - b).map(version => ({
        version,
        reference: this.referenceFor(id, state, version),
        createdAt: state.createdAt.get(version) ?? '',
        active: version === state.active,
      })),
      operationsRequired: ['protect', 'open', 'prepare-version', 'activate-version'],
    };
  }

  /** Exporter-mode unwrap used only to rehearse the local Vault compatibility path. */
  async loadKeyringAsync(profileId: string): Promise<VaultKeyring | undefined> {
    const id = assertSafeId(profileId, 'perfil');
    await this.gate(id);
    if (this.failNextLoad > 0) { this.failNextLoad--; throw new ExternalVaultError('temporary-unavailable', 'El proveedor externo no pudo cargar la custodia', { profileId: id }); }
    const state = this.profiles.get(id);
    if (!state) return undefined;
    return {
      active: state.active,
      versions: [...state.keys.entries()].sort(([a], [b]) => a - b).map(([version, key]) => ({
        version, key: Buffer.from(key), createdAt: state.createdAt.get(version) ?? this.now().toISOString(),
      })),
    };
  }

  /** Exporter-mode persistence; a failed save leaves the previous custody untouched. */
  async saveKeyringAsync(profileId: string, keyring: VaultKeyring): Promise<void> {
    const id = assertSafeId(profileId, 'perfil');
    await this.gate(id);
    if (this.failNextSave > 0) { this.failNextSave--; throw new ExternalVaultError('temporary-unavailable', 'El proveedor externo no pudo guardar la custodia', { profileId: id }); }
    if (!keyring.versions.length || !keyring.versions.some(entry => entry.version === keyring.active)
      || keyring.versions.some(entry => entry.key.length !== 32)) {
      throw new ExternalVaultError('wrong-key', 'La custodia recibida no es un llavero válido', { profileId: id });
    }
    const state = this.ensureProfile(id);
    state.keys = new Map(keyring.versions.map(entry => [entry.version, Buffer.from(entry.key)]));
    state.createdAt = new Map(keyring.versions.map(entry => [entry.version, entry.createdAt]));
    state.active = keyring.active;
  }

  /** Binds the async keyring contract to one profile, as a remote adapter would. */
  keyProviderFor(profileId: string): AsyncVaultKeyProvider {
    const id = assertSafeId(profileId, 'perfil');
    return {
      loadAsync: () => this.loadKeyringAsync(id),
      saveAsync: keyring => this.saveKeyringAsync(id, keyring),
    };
  }
}

/**
 * Async envelope vault for non-exporting providers. Every operation goes
 * through the provider asynchronously and outside the order cycle; plaintext
 * exists only for the duration of the call in memory.
 */
export class ExternalEnvelopeVault {
  constructor(
    private readonly provider: ExternalEnvelopeProvider,
    private readonly custody: { profileId: string; referenceBase?: string; referenceFor?: (version: number) => string; aad?: string },
  ) {}

  private referenceFor(version: number): string | undefined {
    if (this.custody.referenceFor) return this.custody.referenceFor(version);
    if (this.custody.referenceBase) return `${this.custody.referenceBase}/v${version}`;
    return undefined;
  }

  async encryptText(value: string): Promise<string> {
    // No reference is forced: the provider seals under its active version and
    // the returned envelope carries that version for a later derived reference.
    return this.provider.protect({
      profileId: this.custody.profileId,
      plaintext: value,
      aad: this.custody.aad,
    });
  }

  async decryptText(sealed: string): Promise<string> {
    const match = /^ext1:(\d+):/.exec(sealed.trim());
    const version = match ? Number(match[1]) : 0;
    const opened = await this.provider.open({
      profileId: this.custody.profileId,
      reference: this.referenceFor(version),
      sealed,
      aad: this.custody.aad,
    });
    return opened.toString('utf8');
  }
}

/** Opens a local `Vault` whose keyring is custodied by the (fake or real) external provider. */
export async function openVaultWithExternalCustody(
  provider: FakeExternalVaultProvider,
  input: { profileId: string; allowCreate?: boolean; now?: () => Date; scope?: string },
): Promise<Vault> {
  const options: VaultOptions & { asyncKeyProvider: AsyncVaultKeyProvider } = {
    profileId: input.profileId,
    asyncKeyProvider: provider.keyProviderFor(input.profileId),
    ...(input.allowCreate !== undefined ? { allowCreate: input.allowCreate } : {}),
    ...(input.now ? { now: input.now } : {}),
    ...(input.scope ? { scope: input.scope } : {}),
  };
  return Vault.openAsync(options);
}
