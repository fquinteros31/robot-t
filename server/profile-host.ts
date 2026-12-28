import { diagnostics } from './diagnostics';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AuthService } from './auth';
import type { AccessMode } from './access-mode';
import type { ProfileContext } from './profile-context';

function cookieValue(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() === name) return part.slice(separator + 1).trim();
  }
  return undefined;
}

export interface ProfileHostOptions {
  primaryProfileId: string;
  accessMode: AccessMode;
  auth?: AuthService;
  createPrimary: () => Promise<ProfileContext>;
  createProfile: (profile: { profileId: string; name: string }) => Promise<ProfileContext>;
}

/**
 * Routes each authenticated session to its own isolated profile context.
 * Unauthenticated and primary-profile requests keep using the initial context;
 * existing profiles also start independently of browser logins.
 */
export class ProfileHost {
  private readonly contexts = new Map<string, ProfileContext>();
  private readonly unavailable = new Set<string>();

  get ready(){return this.contexts.has(this.options.primaryProfileId)&&this.unavailable.size===0;}

  private priorityUntil=0;
  private busy=false;
  priority(){
    const now=performance.now();
    if(now>=this.priorityUntil){
      this.busy=Array.from(this.contexts.values()).some(context=>context.runtime.priority().paused);
      this.priorityUntil=now+100;
    }
    return this.busy?{paused:true,reason:'El servidor está priorizando las operaciones de trading.'}:{paused:false};
  }
  private readonly pending = new Map<string, Promise<ProfileContext>>();

  constructor(private readonly options: ProfileHostOptions) {}

  get primary(): ProfileContext {
    const context = this.contexts.get(this.options.primaryProfileId);
    if (!context) throw new Error('Perfil principal no disponible');
    return context;
  }

  async start(): Promise<ProfileContext> {
    const primary = await this.options.createPrimary();
    this.contexts.set(this.options.primaryProfileId, primary);
    if (this.options.accessMode !== 'local' && this.options.auth) {
      for (const profile of this.options.auth.activeProfiles()) {
        if (profile.profileId === this.options.primaryProfileId) continue;
        try { await this.contextFor(profile.profileId); }
        catch (error) {
          diagnostics.log('error', 'PROFILE_START_FAILED', { profileId: profile.profileId }, error);
        }
      }
    }
    return primary;
  }

  context(profileId: string): ProfileContext | undefined {
    return this.contexts.get(profileId);
  }

  private selectedProfileId(req: IncomingMessage): string {
    if (this.options.accessMode === 'local' || !this.options.auth) return this.options.primaryProfileId;
    const token = cookieValue(req.headers.cookie, this.options.auth.cookieName);
    const session = this.options.auth.validateSession(token);
    return session?.profileId ?? this.options.primaryProfileId;
  }

  async contextFor(profileId: string): Promise<ProfileContext> {
    const existing = this.contexts.get(profileId);
    if (existing) return existing;
    const inFlight = this.pending.get(profileId);
    if (inFlight) return inFlight;
    const profile = this.options.auth?.profile(profileId);
    if (!profile) throw new Error('Perfil no disponible');
    const created = this.options.createProfile(profile).then(context => {
      this.contexts.set(profileId, context);
      this.unavailable.delete(profileId);
      return context;
    }).catch(error=>{this.unavailable.add(profileId);throw error;})
      .finally(() => { this.pending.delete(profileId); });
    this.pending.set(profileId, created);
    return created;
  }

  async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let profileId = this.options.primaryProfileId;
    try {
      profileId = this.selectedProfileId(req);
    } catch {
      profileId = this.options.primaryProfileId;
    }
    let context: ProfileContext;
    try {
      context = profileId === this.options.primaryProfileId
        ? this.primary
        : await this.contextFor(profileId);
    } catch {
      if (!res.headersSent) {
        res.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      }
      res.end(JSON.stringify({ code: 'PROFILE_UNAVAILABLE', error: 'El perfil no está disponible en esta instalación.' }));
      return;
    }
    context.app(req, res);
  }

  async stop(): Promise<void> {
    await Promise.allSettled(this.pending.values());
    const contexts = [...this.contexts.values()];
    const results = await Promise.allSettled(contexts.map(context => context.stop()));
    const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
    if (failure) throw failure.reason;
  }

  close(): void {
    for (const context of this.contexts.values()) {
      try { context.close(); } catch { /* Best effort during shutdown. */ }
    }
    this.contexts.clear();
  }
}
