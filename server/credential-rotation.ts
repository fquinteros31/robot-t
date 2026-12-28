import { randomUUID } from 'node:crypto';
import type { Credentials } from './security';
import type { AccountClaimGuard } from './account-registry';
import type { Gateway } from './binance';
import type { Runtime } from './runtime';
import type { Store } from './store';
import { checkSpotAccess } from './spot-access';
import {
  canonicalUid,
  canReplace,
  CredentialRotationError,
  maskedAccountLabel,
  personalAccountFor,
  personalProfileRecord,
} from './profile-identity';

export type CredentialIntent = 'initial' | 'replace' | 'recover';
export type CredentialEnvironment = 'testnet' | 'real';

export interface CredentialProposalInput {
  environment: CredentialEnvironment;
  intent: CredentialIntent;
  apiKey: string;
  apiSecret: string;
}

export interface CredentialProposalView {
  proposalId: string;
  status: 'prepared';
  accountLabel: string;
  expiresAt: string;
}

export interface CredentialApprovalContext {
  action: 'binance-credential';
  proposalId: string;
  profileId: string;
  accountId: string;
  environment: CredentialEnvironment;
  intent: CredentialIntent;
  credentialVersion: number;
  accountLabel: string;
  expiresAt: string;
}

export type CredentialApprovalVerifier = (context: CredentialApprovalContext, proof?: unknown) => Promise<boolean> | boolean;

interface StoredProposal {
  proposalId: string;
  profileId: string;
  accountId: string;
  environment: CredentialEnvironment;
  intent: CredentialIntent;
  credentialVersion: number;
  accountLabel: string;
  candidateCiphertext: string;
  uidCiphertext: string;
  createdAt: number;
  expiresAt: number;
}

export interface CredentialRotationOptions {
  store: Store;
  runtime: Runtime;
  createGateway: (credentials: Credentials) => Gateway;
  verifyApproval?: CredentialApprovalVerifier;
  accountRegistry?: AccountClaimGuard;
  registryProfileId?: string;
  now?: () => number;
  ttlMs?: number;
}

export const CREDENTIAL_PROPOSALS_KEY = 'credential-rotation-proposals';
export const CREDENTIAL_PROPOSAL_TTL_MS = 2 * 60_000;

export class CredentialRotation {
  private readonly store: Store;
  private readonly runtime: Runtime;
  private readonly createGateway: (credentials: Credentials) => Gateway;
  private readonly verifyApproval?: CredentialApprovalVerifier;
  private readonly accountRegistry?: AccountClaimGuard;
  private readonly registryProfileId?: string;
  private readonly now: () => number;
  private readonly ttlMs: number;

  constructor(options: CredentialRotationOptions) {
    this.store = options.store;
    this.runtime = options.runtime;
    this.createGateway = options.createGateway;
    this.verifyApproval = options.verifyApproval;
    this.accountRegistry = options.accountRegistry;
    this.registryProfileId = options.registryProfileId;
    this.now = options.now ?? Date.now;
    this.ttlMs = options.ttlMs ?? CREDENTIAL_PROPOSAL_TTL_MS;
  }

  private proposals(): StoredProposal[] {
    const value = this.store.get<unknown>(CREDENTIAL_PROPOSALS_KEY);
    if (value === undefined) return [];
    if (!Array.isArray(value)) throw new Error('El registro de propuestas de credenciales está dañado.');
    return value as StoredProposal[];
  }

  private saveProposals(proposals: StoredProposal[]) {
    if (proposals.length) this.store.set(CREDENTIAL_PROPOSALS_KEY, proposals);
    else this.store.remove(CREDENTIAL_PROPOSALS_KEY);
  }

  private removeProposal(proposalId: string) {
    const remaining = this.proposals().filter(proposal => proposal.proposalId !== proposalId);
    this.store.transaction(() => this.saveProposals(remaining));
  }

  private removeAccountProposals(accountId: string) {
    const remaining = this.proposals().filter(proposal => proposal.accountId !== accountId);
    this.store.transaction(() => this.saveProposals(remaining));
  }

  /** Deletes expired proposals and their encrypted candidates. Returns removed count. */
  expire(now = this.now()): number {
    const current = this.proposals();
    const alive = current.filter(proposal => proposal.expiresAt > now);
    const removed = current.length - alive.length;
    if (removed) this.store.transaction(() => this.saveProposals(alive));
    return removed;
  }

  async prepare(input: CredentialProposalInput): Promise<CredentialProposalView> {
    if (!this.store.usesProfileIdentity()) throw new CredentialRotationError('IDENTITY_PENDING', 'La identidad de perfiles todavía no está migrada.');
    this.expire();
    const environment = input.environment;
    if (environment !== 'testnet' && environment !== 'real') throw new CredentialRotationError('INVALID_ENVIRONMENT', 'Entorno de credenciales inválido.');
    if (!['initial', 'replace', 'recover'].includes(input.intent)) throw new CredentialRotationError('INVALID_INTENT', 'Intención de cambio inválida.');
    if (!input.apiKey || !input.apiSecret) throw new CredentialRotationError('INVALID_CREDENTIALS', 'Introduce API Key y API Secret válidos para ese entorno.');
    const profile = personalProfileRecord(this.store.db);
    if (!profile) throw new CredentialRotationError('PROFILE_UNAVAILABLE', 'Perfil no disponible.');
    const account = personalAccountFor(this.store.db, environment);
    if (!account) throw new CredentialRotationError('ACCOUNT_UNAVAILABLE', 'Cuenta no disponible.');
    const existingCredentials = this.runtime.credentials(environment);
    if (input.intent === 'initial' && (account.verifiedUidCiphertext || account.credentialVersion > 0 || existingCredentials)) {
      throw new CredentialRotationError('ACCOUNT_ALREADY_LINKED', 'La cuenta ya está vinculada o tiene credenciales. Usa «Reemplazar clave».');
    }
    if (input.intent !== 'initial' && !account.verifiedUidCiphertext) {
      throw new CredentialRotationError('UID_MISSING', 'No hay un UID verificado registrado para esta cuenta; no se puede acreditar la continuidad del historial.');
    }
    let previousUid: string | undefined;
    if (account.verifiedUidCiphertext) {
      try { previousUid = canonicalUid(this.runtime.unsealText(account.verifiedUidCiphertext)); }
      catch { throw new CredentialRotationError('ACCOUNT_CHANGED', 'El vínculo verificado de la cuenta no se pudo abrir.'); }
    }
    if (input.intent !== 'recover' && this.runtime.hasPendingWork(environment)) {
      throw new CredentialRotationError('PENDING_WORK', 'Hay robots pendientes, programados o activaciones en cola en ese entorno: no se pueden cambiar sus credenciales');
    }
    const credentials: Credentials = { environment, apiKey: input.apiKey, apiSecret: input.apiSecret };
    const gateway = this.createGateway(credentials);
    if (gateway.environment !== environment) throw new CredentialRotationError('INVALID_ENVIRONMENT', 'El adaptador de credenciales no corresponde al entorno solicitado.');
    let candidateUid: string;
    try {
      const accountResult = await checkSpotAccess(gateway);
      candidateUid = canonicalUid(accountResult.uid);
    } catch (error) {
      if (error instanceof CredentialRotationError) throw error;
      throw error;
    }
    if (previousUid !== undefined && !canReplace({ environment, uid: previousUid }, { environment, uid: candidateUid })) {
      throw new CredentialRotationError('UID_MISMATCH', 'La nueva clave pertenece a otra cuenta de Binance. Se conserva la cuenta actual y su historial.');
    }
    if (this.accountRegistry?.available && !this.accountRegistry.available({
      environment, uid: candidateUid, profileId: this.registryProfileId ?? profile.profileId, accountId: account.accountId,
    })) {
      throw new CredentialRotationError('ACCOUNT_IN_USE', 'Esta cuenta de Binance ya est\u00e1 asignada a otro perfil.');
    }
    if (input.intent !== 'recover' && this.runtime.hasPendingWork(environment)) {
      throw new CredentialRotationError('PENDING_WORK', 'Hay robots pendientes, programados o activaciones en cola en ese entorno: no se pueden cambiar sus credenciales');
    }
    const createdAt = this.now();
    const expiresAt = createdAt + this.ttlMs;
    const accountLabel = maskedAccountLabel(environment, candidateUid);
    const proposal: StoredProposal = {
      proposalId: randomUUID(),
      profileId: profile.profileId,
      accountId: account.accountId,
      environment,
      intent: input.intent,
      credentialVersion: account.credentialVersion,
      accountLabel,
      candidateCiphertext: this.runtime.sealText(JSON.stringify(credentials)),
      uidCiphertext: this.runtime.sealText(candidateUid),
      createdAt,
      expiresAt,
    };
    this.store.transaction(() => {
      this.saveProposals([...this.proposals(), proposal]);
      this.store.event(null, 'CREDENTIAL_CHANGE_PREPARED', { environment, intent: input.intent, proposalId: proposal.proposalId });
    });
    return { proposalId: proposal.proposalId, status: 'prepared', accountLabel, expiresAt: new Date(expiresAt).toISOString() };
  }

  proposalEnvironment(id: unknown) {
    return this.proposals().find(proposal => proposal.proposalId === id)?.environment;
  }

  async confirm(proposalId: string, proof?: unknown, ownerProfileId?: string, verifiedByServer = false): Promise<{ proposalId: string; status: 'applied'; environment: CredentialEnvironment; intent: CredentialIntent; credentialVersion: number }> {
    this.expire();
    const proposal = this.proposals().find(item => item.proposalId === proposalId);
    if (!proposal) throw new CredentialRotationError('PROPOSAL_NOT_FOUND', 'La propuesta no existe o ya fue consumida.');
    const profile = personalProfileRecord(this.store.db);
    if (!profile || proposal.profileId !== profile.profileId || (ownerProfileId !== undefined && ownerProfileId !== proposal.profileId)) {
      throw new CredentialRotationError('PROPOSAL_NOT_FOUND', 'La propuesta no existe o ya fue consumida.');
    }
    const expiresAt = new Date(proposal.expiresAt).toISOString();
    const context: CredentialApprovalContext = {
      action: 'binance-credential',
      proposalId: proposal.proposalId,
      profileId: proposal.profileId,
      accountId: proposal.accountId,
      environment: proposal.environment,
      intent: proposal.intent,
      credentialVersion: proposal.credentialVersion,
      accountLabel: proposal.accountLabel,
      expiresAt,
    };
    if (!this.verifyApproval && !verifiedByServer) throw new CredentialRotationError('APPROVAL_UNAVAILABLE', 'La verificación adicional para cambiar la clave todavía no está disponible.');
    let approved = false;
    try { approved = this.verifyApproval ? await this.verifyApproval(context, proof) : verifiedByServer; }
    catch (error) { throw new CredentialRotationError('APPROVAL_REJECTED', error instanceof Error ? error.message : 'No se pudo verificar la confirmación.'); }
    if (approved !== true) throw new CredentialRotationError('APPROVAL_REJECTED', 'Confirmación rechazada o vencida. No se cambió ninguna credencial.');
    let credentials: Credentials;
    let uid: string;
    try {
      const parsed = JSON.parse(this.runtime.unsealText(proposal.candidateCiphertext)) as Partial<Credentials>;
      if (!parsed || parsed.environment !== proposal.environment || typeof parsed.apiKey !== 'string' || typeof parsed.apiSecret !== 'string') throw new Error('invalid');
      credentials = { environment: parsed.environment, apiKey: parsed.apiKey, apiSecret: parsed.apiSecret };
      uid = canonicalUid(this.runtime.unsealText(proposal.uidCiphertext));
    } catch {
      this.removeProposal(proposalId);
      throw new CredentialRotationError('PROPOSAL_CORRUPT', 'La propuesta guardada no es válida. Prepárala de nuevo.');
    }
    try {
      await this.runtime.save(credentials, {
        intent: proposal.intent,
        expectedVersion: proposal.credentialVersion,
        expectedUid: uid,
        expectedAccountId: proposal.accountId,
      });
    } catch (error) {
      if (error instanceof CredentialRotationError && ['UID_MISMATCH', 'STALE_VERSION', 'ACCOUNT_CHANGED', 'ACCOUNT_ALREADY_LINKED', 'UID_MISSING', 'ACCOUNT_IN_USE'].includes(error.code)) {
        this.removeProposal(proposalId);
      }
      throw error;
    }
    this.removeAccountProposals(proposal.accountId);
    const updated = personalAccountFor(this.store.db, proposal.environment);
    return { proposalId, status: 'applied', environment: proposal.environment, intent: proposal.intent, credentialVersion: updated?.credentialVersion ?? proposal.credentialVersion + 1 };
  }

  cancel(proposalId: string, ownerProfileId?: string): { proposalId: string; status: 'cancelled' } {
    this.expire();
    const proposal = this.proposals().find(item => item.proposalId === proposalId);
    if (proposal) {
      const profile = personalProfileRecord(this.store.db);
      if (!profile || proposal.profileId !== profile.profileId || (ownerProfileId !== undefined && ownerProfileId !== proposal.profileId)) {
        throw new CredentialRotationError('PROPOSAL_NOT_FOUND', 'La propuesta no existe o ya fue consumida.');
      }
      this.removeProposal(proposalId);
      this.store.event(null, 'CREDENTIAL_CHANGE_CANCELLED', { environment: proposal.environment, intent: proposal.intent, proposalId });
    }
    return { proposalId, status: 'cancelled' };
  }
}
