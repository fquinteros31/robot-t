import { randomUUID } from 'node:crypto';
import {
  ENGINE_READ_PURPOSE,
  ENGINE_UNAVAILABLE_MESSAGE,
  EngineCommandError,
  sameEngineScope,
  type EngineConfigurationRead,
  type EngineDashboardRead,
  type EnginePositionsRead,
  type EngineQueueRead,
  type EngineScope,
  type VerifiedEngineActor,
} from './worker-access';
import type { Environment } from '../shared/types';

/** Cliente tipado inyectable: basta el `send` de PrivateEngineClient (o un fake sintético). */
export interface EngineSendClient {
  send(input: unknown): Promise<unknown>;
}

/**
 * M45 web-side read facade. The scope is resolved from the server on every
 * call (never from page input). A transport failure, a superseded request or
 * a credential rotation during the read discards the late answer and serves
 * the previous cached data flagged stale with its fetch time — it never
 * suggests that positions were closed or that the data is fresh.
 */

export class EngineUnavailableError extends EngineCommandError {
  constructor(message: string = ENGINE_UNAVAILABLE_MESSAGE) {
    super('ENGINE_UNAVAILABLE', message, 503);
  }
}

export interface EngineReadOutcome<T> {
  data: T;
  stale: boolean;
  fetchedAt: string;
  error?: string;
}

interface CacheEntry {
  data: unknown;
  fetchedAtMs: number;
}

export class CachedEngineReader {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly latestSeq = new Map<string, number>();

  constructor(
    private readonly client: EngineSendClient,
    private readonly resolveScope: (environment?: Environment) => EngineScope,
    private readonly now: () => number = Date.now,
  ) {}

  readPositions(input: { actor: VerifiedEngineActor; scope?: EngineScope; limit?: number; cursor?: string }): Promise<EngineReadOutcome<EnginePositionsRead>> {
    const scope = input.scope ?? this.resolveScope('demo');
    return this.run(ENGINE_READ_PURPOSE.positions, scope, async () => this.client.send({
      type: 'engine.read.positions',
      scope,
      actor: input.actor,
      purpose: ENGINE_READ_PURPOSE.positions,
      correlationId: randomUUID(),
      ...(input.limit !== undefined ? { limit: input.limit } : {}),
      ...(input.cursor !== undefined ? { cursor: input.cursor } : {}),
    }) as Promise<EnginePositionsRead>);
  }

  readDashboard(input: { actor: VerifiedEngineActor; scope?: EngineScope }): Promise<EngineReadOutcome<EngineDashboardRead>> {
    const scope = input.scope ?? this.resolveScope();
    return this.run(ENGINE_READ_PURPOSE.dashboard, scope, async () => this.client.send({
      type: 'engine.read.dashboard',
      scope,
      actor: input.actor,
      purpose: ENGINE_READ_PURPOSE.dashboard,
      correlationId: randomUUID(),
    }) as Promise<EngineDashboardRead>);
  }

  readQueue(input: { actor: VerifiedEngineActor; scope?: EngineScope; limit?: number; cursor?: string }): Promise<EngineReadOutcome<EngineQueueRead>> {
    const scope = input.scope ?? this.resolveScope();
    return this.run(ENGINE_READ_PURPOSE.queue, scope, async () => this.client.send({
      type: 'engine.read.queue',
      scope,
      actor: input.actor,
      purpose: ENGINE_READ_PURPOSE.queue,
      correlationId: randomUUID(),
      ...(input.limit !== undefined ? { limit: input.limit } : {}),
      ...(input.cursor !== undefined ? { cursor: input.cursor } : {}),
    }) as Promise<EngineQueueRead>);
  }

  readConfiguration(input: { actor: VerifiedEngineActor; scope?: EngineScope; limit?: number; cursor?: string }): Promise<EngineReadOutcome<EngineConfigurationRead>> {
    const scope = input.scope ?? this.resolveScope();
    return this.run(ENGINE_READ_PURPOSE.configuration, scope, async () => this.client.send({
      type: 'engine.read.configuration',
      scope,
      actor: input.actor,
      purpose: ENGINE_READ_PURPOSE.configuration,
      correlationId: randomUUID(),
      ...(input.limit !== undefined ? { limit: input.limit } : {}),
      ...(input.cursor !== undefined ? { cursor: input.cursor } : {}),
    }) as Promise<EngineConfigurationRead>);
  }

  private staleOutcome<T>(key: string, error: string): EngineReadOutcome<T> | undefined {
    const cached = this.cache.get(key);
    if (!cached) return undefined;
    return { data: cached.data as T, stale: true, fetchedAt: new Date(cached.fetchedAtMs).toISOString(), error };
  }

  private cacheKey(purpose: string, scope: EngineScope): string {
    return `${scope.profileId}:${scope.environment}:${purpose}`;
  }

  private async run<T>(purpose: string, scopeAtStart: EngineScope, send: () => Promise<T>): Promise<EngineReadOutcome<T>> {
    const key = this.cacheKey(purpose, scopeAtStart);
    const seq = (this.latestSeq.get(key) ?? 0) + 1;
    this.latestSeq.set(key, seq);
    const superseded = () => this.latestSeq.get(key) !== seq;
    const rotated = () => !sameEngineScope(this.resolveScope(scopeAtStart.environment), scopeAtStart);
    try {
      const data = await send();
      if (superseded() || rotated()) {
        // Late answer from an older request or a previous credential version:
        // discard it; only the previously cached data may be shown, as stale.
        const stale = this.staleOutcome<T>(key, ENGINE_UNAVAILABLE_MESSAGE);
        if (stale) return stale;
        throw new EngineUnavailableError();
      }
      const fetchedAtMs = this.now();
      this.cache.set(key, { data, fetchedAtMs });
      return { data, stale: false, fetchedAt: new Date(fetchedAtMs).toISOString() };
    } catch (error) {
      if (error instanceof EngineUnavailableError) throw error;
      // Only transport/rotation failures may fall back to previous data;
      // programming or validation errors (bad cursor, protocol) surface as-is.
      const staleEligible = error instanceof EngineCommandError &&
        (error.code === 'ENGINE_UNAVAILABLE' || error.code === 'TOO_MANY_PENDING_CALLS' || error.code === 'OUT_OF_SCOPE');
      if (!staleEligible) throw error;
      const cached = this.cache.get(key);
      if (cached) {
        return { data: cached.data as T, stale: true, fetchedAt: new Date(cached.fetchedAtMs).toISOString(), error: ENGINE_UNAVAILABLE_MESSAGE };
      }
      throw new EngineUnavailableError();
    }
  }
}
