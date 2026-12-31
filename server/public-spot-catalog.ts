import {
  BinanceRateLimitCoordinator,
  defaultEgressBudget,
  defaultRateLimitCoordinator,
  parseRetryAfterMs,
  publicRateLimitedFetch,
  SharedEgressBudget,
} from './binance-rate-limit';

/**
 * Public Spot catalog and shared public-network helper for the v2 snapshot pipeline.
 *
 * `PublicSpotCatalog` never uses credentials, the Demo/Testnet gateway or account data:
 * it only consumes data-api.binance.vision with the shared public rate-limit controls.
 */

export const PUBLIC_DATA_HOST = 'https://data-api.binance.vision';
export const PUBLIC_DATA_SCOPE = 'public:data-api.binance.vision';
export const PUBLIC_TIMEOUT_MS = 15_000;
export const PUBLIC_RETRY_DELAYS_MS = [1_000, 3_000] as const;
export const CATALOG_WEIGHT = 20;
export const CLOCK_WEIGHT = 1;
export const KLINES_WEIGHT = 2;
export const CATALOG_TTL_MS = 15 * 60_000;
export const CATALOG_STALE_MS = 24 * 60 * 60_000;

export type PublicSleep = (ms: number, signal?: AbortSignal) => Promise<void>;

export const cancellableSleep: PublicSleep = (ms, signal) => {
  if (signal?.aborted) return Promise.reject(signal.reason ?? new DOMException('The operation was aborted', 'AbortError'));
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, Math.max(0, ms));
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException('The operation was aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
};

export class SnapshotSourceError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
    this.name = 'SnapshotSourceError';
  }
}

export class SnapshotRateLimitError extends SnapshotSourceError {
  constructor(readonly retryAt: number, readonly retryAfterMs: number, readonly status = 429) {
    super(
      status === 418
        ? `Binance pausó las consultas públicas por límite (HTTP 418); espera hasta ${new Date(retryAt).toISOString()}.`
        : `Binance pausó las consultas públicas por límite (HTTP 429); espera hasta ${new Date(retryAt).toISOString()}.`,
      status === 418 ? 'RATE_LIMIT_418' : 'RATE_LIMIT_429',
    );
    this.name = 'SnapshotRateLimitError';
  }
}

export class SnapshotBudgetError extends SnapshotSourceError {
  constructor(readonly retryAt: number, readonly retryAfterMs: number) {
    super(
      `Presupuesto compartido de salida a Binance agotado; espera hasta ${new Date(retryAt).toISOString()}.`,
      'EGRESS_BUDGET',
    );
    this.name = 'SnapshotBudgetError';
  }
}

export class SnapshotHttpError extends SnapshotSourceError {
  constructor(readonly status: number, message: string) {
    super(message, `HTTP_${status}`);
    this.name = 'SnapshotHttpError';
  }
}

export class SnapshotNetworkError extends SnapshotSourceError {
  constructor(message: string) {
    super(message, 'NETWORK');
    this.name = 'SnapshotNetworkError';
  }
}

export class SnapshotContractError extends SnapshotSourceError {
  constructor(message: string) {
    super(message, 'INVALID_RESPONSE');
    this.name = 'SnapshotContractError';
  }
}

export interface PublicRequestOptions {
  request: typeof fetch;
  now?: () => number;
  signal?: AbortSignal;
  waitForBackground?: (signal?: AbortSignal) => Promise<void>;
  limiter?: BinanceRateLimitCoordinator;
  budget?: SharedEgressBudget;
  egressKey?: string;
  sleep?: PublicSleep;
  random?: () => number;
  timeoutMs?: number;
  retries?: number;
}

export interface PublicJsonResponse<T> {
  data: T;
  status: number;
  sentAt: number;
  receivedAt: number;
  attempts: number;
  url: string;
}

function abortReason(signal?: AbortSignal): unknown {
  return signal?.reason ?? new DOMException('The operation was aborted', 'AbortError');
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function retryJitter(random: () => number): number {
  const value = random();
  if (!Number.isFinite(value)) return 0;
  return Math.floor(Math.min(1, Math.max(0, value)) * 250);
}

/**
 * Fetches JSON from the public data host with the shared weight budget, shared throttle
 * coordinator, 15 s timeout, bounded transport retries (1 s / 3 s + small jitter) and
 * explicit 4xx failures. It never changes host to bypass a 429/418 pause.
 */
export async function requestPublicJson<T>(url: string, options: PublicRequestOptions): Promise<PublicJsonResponse<T>> {
  const {
    request,
    now = Date.now,
    signal,
    waitForBackground = async () => {},
    limiter = defaultRateLimitCoordinator,
    budget = defaultEgressBudget,
    egressKey = 'default-egress',
    sleep = cancellableSleep,
    random = Math.random,
    timeoutMs = PUBLIC_TIMEOUT_MS,
    retries = 2,
  } = options;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw new Error('Tiempo de espera público inválido');

  let retryCount = 0;
  for (;;) {
    signal?.throwIfAborted();
    const pausedMs = limiter.remainingMs(PUBLIC_DATA_SCOPE);
    if (pausedMs > 0) {
      throw new SnapshotRateLimitError(limiter.pausedUntil(PUBLIC_DATA_SCOPE) || now() + pausedMs, pausedMs);
    }
    await waitForBackground(signal);
    signal?.throwIfAborted();
    // Re-check after the priority wait: another request may have recorded a pause meanwhile.
    const pausedAfterWait = limiter.remainingMs(PUBLIC_DATA_SCOPE);
    if (pausedAfterWait > 0) {
      throw new SnapshotRateLimitError(limiter.pausedUntil(PUBLIC_DATA_SCOPE) || now() + pausedAfterWait, pausedAfterWait);
    }

    const sentAt = now();
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const requestSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
    let response: Response;
    try {
      response = await publicRateLimitedFetch(
        request,
        url,
        { signal: requestSignal },
        PUBLIC_DATA_SCOPE,
        limiter,
        { cost: optionsWeight(url), budget, egressKey },
      );
    } catch (error) {
      if (signal?.aborted) throw abortReason(signal);
      const paused = limiter.remainingMs(PUBLIC_DATA_SCOPE);
      if (paused > 0) {
        throw new SnapshotRateLimitError(limiter.pausedUntil(PUBLIC_DATA_SCOPE) || now() + paused, paused);
      }
      const message = errorMessage(error);
      if (message.includes('pausadas por límite')) {
        throw new SnapshotRateLimitError(limiter.pausedUntil(PUBLIC_DATA_SCOPE) || now(), 0);
      }
      if (message.includes('Presupuesto compartido de salida')) {
        throw new SnapshotBudgetError(now(), 0);
      }
      if (retryCount < retries) {
        const delayMs = PUBLIC_RETRY_DELAYS_MS[Math.min(retryCount, PUBLIC_RETRY_DELAYS_MS.length - 1)];
        retryCount++;
        await sleep(delayMs + retryJitter(random), signal);
        continue;
      }
      throw new SnapshotNetworkError('No se pudo conectar con los datos públicos de Binance. Revisa la conexión e inténtalo nuevamente.');
    }

    if (response.status === 429 || response.status === 418) {
      // publicRateLimitedFetch has already recorded Retry-After in the shared coordinator.
      const retryAt = limiter.pausedUntil(PUBLIC_DATA_SCOPE) || now() + parseRetryAfterMs(response.headers.get('retry-after'), now());
      const retryAfterMs = Math.max(0, retryAt - now());
      throw new SnapshotRateLimitError(retryAt, retryAfterMs, response.status);
    }
    if (response.status >= 400 && response.status < 500) {
      let detail = '';
      try {
        const body = (await response.json()) as { msg?: unknown };
        if (body && typeof body.msg === 'string') detail = body.msg;
      } catch {
        // Explicit HTTP status is enough; never include the full response body in logs/errors.
      }
      throw new SnapshotHttpError(response.status, detail ? `Binance: ${detail}` : `Binance rechazó la consulta pública (HTTP ${response.status}).`);
    }
    if (response.status >= 500) {
      if (retryCount < retries) {
        const delayMs = PUBLIC_RETRY_DELAYS_MS[Math.min(retryCount, PUBLIC_RETRY_DELAYS_MS.length - 1)];
        retryCount++;
        await sleep(delayMs + retryJitter(random), signal);
        continue;
      }
      throw new SnapshotHttpError(response.status, `Binance no respondió correctamente (HTTP ${response.status}) tras ${retries + 1} intentos.`);
    }
    if (!response.ok) throw new SnapshotHttpError(response.status, `Respuesta pública inesperada de Binance (HTTP ${response.status}).`);

    try {
      const data = (await response.json()) as T;
      const receivedAt = now();
      return { data, status: response.status, sentAt, receivedAt, attempts: retryCount + 1, url };
    } catch (error) {
      if (signal?.aborted) throw abortReason(signal);
      if (retryCount < retries) {
        const delayMs = PUBLIC_RETRY_DELAYS_MS[Math.min(retryCount, PUBLIC_RETRY_DELAYS_MS.length - 1)];
        retryCount++;
        await sleep(delayMs + retryJitter(random), signal);
        continue;
      }
      throw new SnapshotNetworkError('Binance devolvió una respuesta pública ilegible. Inténtalo nuevamente.');
    }
  }
}

function optionsWeight(url: string): number {
  try {
    const path = new URL(url).pathname;
    if (path.endsWith('/exchangeInfo')) return CATALOG_WEIGHT;
    if (path.endsWith('/time')) return CLOCK_WEIGHT;
    if (path.endsWith('/klines')) return KLINES_WEIGHT;
    if (path.endsWith('/depth')) {
      const limit = Number(new URL(url).searchParams.get('limit') ?? 100);
      return limit <= 100 ? 5 : limit <= 500 ? 25 : limit <= 1000 ? 50 : limit <= 5000 ? 250 : 500;
    }
  } catch {
    // Fall through to the conservative default weight.
  }
  return 1;
}

export interface CatalogItem {
  symbol: string;
  baseAsset: string;
  quoteAsset: string;
  /** Preliminary engine compatibility only; real order filters are checked later. */
  robotCompatible: boolean;
}

export interface CatalogSnapshot {
  at: number;
  stale: boolean;
  items: CatalogItem[];
  warning?: string;
}

export interface SymbolResolutionResolved {
  status: 'resolved';
  query: string;
  item: CatalogItem;
  analysisOnly: boolean;
}

export interface SymbolResolutionAmbiguous {
  status: 'ambiguous';
  query: string;
  matches: CatalogItem[];
  message: string;
}

export interface SymbolResolutionNotFound {
  status: 'not-found';
  query: string;
  message: string;
}

export type SymbolResolution = SymbolResolutionResolved | SymbolResolutionAmbiguous | SymbolResolutionNotFound;

const ENGINE_SYMBOL = /^[A-Z0-9]+USDT$/;
const CATALOG_SYMBOL_PATTERN = /^[A-Z0-9]{1,40}$/;
const CATALOG_BASE_PATTERN = /^[A-Z0-9]{1,30}$/;
const CATALOG_QUOTE_PATTERN = /^[A-Z0-9]{1,20}$/;

function cleanSearchText(value: string): string {
  if (typeof value !== 'string') return '';
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ');
}

function upperText(value: string): string {
  return cleanSearchText(value).toUpperCase();
}

export function formatCatalogPair(item: Pick<CatalogItem, 'baseAsset' | 'quoteAsset'>): string {
  return `${item.baseAsset}/${item.quoteAsset}`;
}

/** Parses exchangeInfo without trusting partial HTTP 200 payloads. */
export function parseSpotExchangeInfo(data: unknown): CatalogItem[] {
  if (!data || typeof data !== 'object' || !Array.isArray((data as { symbols?: unknown }).symbols)) {
    throw new SnapshotContractError('Binance no entregó un catálogo Spot válido.');
  }
  const items: CatalogItem[] = [];
  const seen = new Set<string>();
  for (const raw of (data as { symbols: unknown[] }).symbols) {
    if (!raw || typeof raw !== 'object') continue;
    const symbol = (raw as Record<string, unknown>).symbol;
    const baseAsset = (raw as Record<string, unknown>).baseAsset;
    const quoteAsset = (raw as Record<string, unknown>).quoteAsset;
    const status = (raw as Record<string, unknown>).status;
    const spotAllowed = (raw as Record<string, unknown>).isSpotTradingAllowed;
    if (typeof symbol !== 'string' || typeof baseAsset !== 'string' || typeof quoteAsset !== 'string') continue;
    if (!symbol || !baseAsset || !quoteAsset || seen.has(symbol)) continue;
    if (status !== 'TRADING' || spotAllowed !== true) continue;
    // Match the v2 snapshot/API contract so non-ASCII or mismatched Binance Spot entries
    // (e.g. UTF-8 meme pairs) are skipped instead of invalidating the entire catalog.
    if (!CATALOG_SYMBOL_PATTERN.test(symbol)
      || !CATALOG_BASE_PATTERN.test(baseAsset)
      || !CATALOG_QUOTE_PATTERN.test(quoteAsset)) continue;
    if (symbol !== `${baseAsset}${quoteAsset}`) continue;
    const robotCompatible = quoteAsset === 'USDT' && ENGINE_SYMBOL.test(symbol);
    items.push({ symbol, baseAsset, quoteAsset, robotCompatible });
    seen.add(symbol);
  }
  if (!items.length) throw new SnapshotContractError('El catálogo Spot público quedó vacío o no contiene pares operables.');
  return items.sort((a, b) => a.symbol.localeCompare(b.symbol));
}

function sortMatches(items: readonly CatalogItem[]): CatalogItem[] {
  return [...items].sort((a, b) => {
    if (a.robotCompatible !== b.robotCompatible) return a.robotCompatible ? -1 : 1;
    if (a.quoteAsset === 'USDT' && b.quoteAsset !== 'USDT') return -1;
    if (b.quoteAsset === 'USDT' && a.quoteAsset !== 'USDT') return 1;
    return a.symbol.localeCompare(b.symbol);
  });
}

/** Text search for UI suggestions; results prefer USDT and compatible pairs. */
export function searchCatalogItems(items: readonly CatalogItem[], input: string): CatalogItem[] {
  const text = upperText(input);
  if (!text) return sortMatches(items);
  const compact = text.replace(/\s+/g, '');
  const matches = items.filter(item => {
    const haystacks = [
      item.symbol.toUpperCase(),
      item.baseAsset.toUpperCase(),
      item.quoteAsset.toUpperCase(),
      formatCatalogPair(item).toUpperCase(),
      `${item.baseAsset}${item.quoteAsset}`.toUpperCase(),
    ];
    return haystacks.some(value => value.includes(compact));
  });
  return sortMatches(matches);
}

function preferredExactBase(matches: readonly CatalogItem[]): CatalogItem | SymbolResolutionAmbiguous | undefined {
  if (!matches.length) return undefined;
  if (matches.length === 1) return matches[0];
  const preferred = matches.filter(item => item.quoteAsset === 'USDT');
  if (preferred.length === 1) return preferred[0];
  if (preferred.length > 1) {
    return {
      status: 'ambiguous',
      query: '',
      matches: sortMatches(matches),
      message: `Varias opciones coinciden: ${sortMatches(matches).map(formatCatalogPair).join(', ')}. Escribe el par explícito, por ejemplo ${formatCatalogPair(sortMatches(matches)[0])}.`,
    };
  }
  const ordered = sortMatches(matches);
  return {
    status: 'ambiguous',
    query: '',
    matches: ordered,
    message: `Varias opciones coinciden y ninguna es USDT: ${ordered.map(formatCatalogPair).join(', ')}. Escribe el par explícito, por ejemplo ${formatCatalogPair(ordered[0])}.`,
  };
}

/**
 * Resolves a free-text symbol against an already loaded catalog. Explicit pairs are never
 * concatenated with USDT; the returned item always comes from exact catalog membership.
 */
export function resolveCatalogSymbol(items: readonly CatalogItem[], input: string): SymbolResolution {
  const query = cleanSearchText(input ?? '');
  if (!query) return { status: 'not-found', query, message: 'Escribe una moneda o un par Spot.' };
  if (query.length > 64) return { status: 'not-found', query, message: 'El texto de búsqueda es demasiado largo.' };
  const upper = query.toUpperCase();

  const separator = /[/_]/.test(upper) ? upper.match(/[/_]/) : null;
  if (separator || upper.includes('/')) {
    const parts = upper.split(/[/_]/);
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      return { status: 'not-found', query, message: 'El par explícito debe tener la forma MONEDA/COTIZACIÓN.' };
    }
    const [base, quote] = parts;
    const exact = items.find(item => item.baseAsset.toUpperCase() === base && item.quoteAsset.toUpperCase() === quote);
    if (!exact) {
      return { status: 'not-found', query, message: `El par ${base}/${quote} no está en el catálogo Spot público.` };
    }
    return { status: 'resolved', query, item: exact, analysisOnly: !exact.robotCompatible };
  }

  const exactSymbol = items.find(item => item.symbol.toUpperCase() === upper);
  if (exactSymbol) {
    return { status: 'resolved', query, item: exactSymbol, analysisOnly: !exactSymbol.robotCompatible };
  }

  const exactBase = items.filter(item => item.baseAsset.toUpperCase() === upper);
  if (exactBase.length) {
    const selected = preferredExactBase(exactBase);
    if (!selected) return { status: 'not-found', query, message: `No se encontró ${query} en el catálogo Spot público.` };
    if ('status' in selected) return { ...selected, query };
    return { status: 'resolved', query, item: selected, analysisOnly: !selected.robotCompatible };
  }

  // Prefix suggestions help when the user writes part of a base asset. They still resolve
  // only to an exact catalog item, or ask for explicit selection when ambiguous.
  if (upper.length >= 2) {
    const prefix = sortMatches(items.filter(item => item.baseAsset.toUpperCase().startsWith(upper)));
    if (prefix.length) {
      const distinctBase = new Set(prefix.map(item => item.baseAsset));
      if (distinctBase.size > 1) {
        return {
          status: 'ambiguous',
          query,
          matches: prefix,
          message: `Varias monedas coinciden con ${query}: ${prefix.map(formatCatalogPair).join(', ')}. Escribe el par explícito.`,
        };
      }
      const selected = preferredExactBase(prefix);
      if (selected && !('status' in selected)) {
        return { status: 'resolved', query, item: selected, analysisOnly: !selected.robotCompatible };
      }
      if (selected) return { ...selected, query };
    }
  }

  return { status: 'not-found', query, message: `No se encontró ${query} en el catálogo Spot público.` };
}

/** Exact symbol membership lookup, suitable for re-validating a client-provided symbol. */
export function resolveExactCatalogSymbol(items: readonly CatalogItem[], symbol: string): CatalogItem | undefined {
  if (typeof symbol !== 'string') return undefined;
  const exact = symbol.normalize('NFKC').trim().toUpperCase();
  return items.find(item => item.symbol.toUpperCase() === exact);
}

export interface PublicSpotCatalogOptions extends Omit<PublicRequestOptions, 'signal'> {
  cacheTtlMs?: number;
  staleMs?: number;
}

interface CatalogFlight {
  controller: AbortController;
  consumers: number;
  settled: boolean;
  promise: Promise<CatalogSnapshot>;
}

export class PublicSpotCatalog {
  private cache?: { at: number; items: CatalogItem[] };
  private pending?: CatalogFlight;
  private readonly now: () => number;
  private readonly cacheTtlMs: number;
  private readonly staleMs: number;
  private readonly requestOptions: PublicRequestOptions;
  private readonly sleep: PublicSleep;
  private readonly random: () => number;

  constructor(private options: PublicSpotCatalogOptions) {
    this.now = options.now ?? Date.now;
    this.cacheTtlMs = options.cacheTtlMs ?? CATALOG_TTL_MS;
    this.staleMs = options.staleMs ?? CATALOG_STALE_MS;
    this.sleep = options.sleep ?? cancellableSleep;
    this.random = options.random ?? Math.random;
    this.requestOptions = { ...options, now: this.now };
  }

  private snapshot(stale: boolean, warning?: string): CatalogSnapshot {
    const cache = this.cache!;
    return {
      at: cache.at,
      stale,
      items: cache.items.map(item => ({ ...item })),
      ...(warning ? { warning } : {}),
    };
  }

  private async fetchCatalog(signal: AbortSignal): Promise<CatalogItem[]> {
    const url = `${PUBLIC_DATA_HOST}/api/v3/exchangeInfo?permissions=SPOT`;
    const response = await requestPublicJson<unknown>(url, {
      ...this.requestOptions,
      signal,
      sleep: this.sleep,
      random: this.random,
    });
    return parseSpotExchangeInfo(response.data);
  }

  async read(signal?: AbortSignal): Promise<CatalogSnapshot> {
    signal?.throwIfAborted();
    const now = this.now();
    if (this.cache && now - this.cache.at < this.cacheTtlMs) return this.snapshot(false);
    if (this.pending) return this.join(this.pending, signal);
    const controller = new AbortController();
    let flight!: CatalogFlight;
    const created: CatalogFlight = {
      controller,
      consumers: 0,
      settled: false,
      promise: Promise.resolve(undefined as unknown as CatalogSnapshot),
    };
    flight = created;
    created.promise = (async () => {
      try {
        const items = await this.fetchCatalog(controller.signal);
        controller.signal.throwIfAborted();
        this.cache = { at: this.now(), items };
        return this.snapshot(false);
      } catch (error) {
        if (controller.signal.aborted) throw abortReason(controller.signal);
        const failedAt = this.now();
        if (this.cache && failedAt - this.cache.at < this.staleMs) {
          const rawWarning = `Catálogo anterior: ${errorMessage(error)}. Se reintentará automáticamente; no habilita Play hasta refrescar el catálogo.`;
          const warning = rawWarning.length > 500 ? `${rawWarning.slice(0, 497)}...` : rawWarning;
          return this.snapshot(true, warning);
        }
        throw error;
      }
    })().finally(() => {
      created.settled = true;
      if (this.pending === created) this.pending = undefined;
    });
    void created.promise.catch(() => {});
    this.pending = created;
    return this.join(flight, signal);
  }

  private async join(flight: CatalogFlight, signal?: AbortSignal): Promise<CatalogSnapshot> {
    signal?.throwIfAborted();
    flight.consumers++;
    try {
      return await new Promise<CatalogSnapshot>((resolve, reject) => {
        const onAbort = () => reject(abortReason(signal));
        signal?.addEventListener('abort', onAbort, { once: true });
        if (signal?.aborted) onAbort();
        flight.promise.then(
          value => {
            signal?.removeEventListener('abort', onAbort);
            resolve(value);
          },
          error => {
            signal?.removeEventListener('abort', onAbort);
            reject(error);
          },
        );
      });
    } finally {
      if (--flight.consumers === 0 && !flight.settled) {
        // Only abort the shared request when no consumer remains interested.
        flight.controller.abort(abortReason(signal));
        if (this.pending === flight) this.pending = undefined;
      }
    }
  }

  /** Reads the cached/fresh catalog and resolves the input against exact membership. */
  async resolve(input: string, signal?: AbortSignal): Promise<{ catalog: CatalogSnapshot; resolution: SymbolResolution }> {
    const catalog = await this.read(signal);
    return { catalog, resolution: resolveCatalogSymbol(catalog.items, input) };
  }

  peek(): CatalogSnapshot | undefined {
    return this.cache ? this.snapshot(false) : undefined;
  }
}
