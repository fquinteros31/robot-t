export const OPPORTUNITY_MAX_SYMBOLS = 500;
export const OPPORTUNITY_MAX_BYTES = 256 * 1024;

export interface OpportunityList {
  symbols: string[];
  duplicates: number;
  invalid: string[];
  excess: number;
}

export function parseOpportunityList(text: string, catalog?: readonly {symbol: string; robotCompatible: boolean}[]): OpportunityList {
  const supported = catalog ? new Set(catalog.filter(item => item.robotCompatible).map(item => item.symbol)) : undefined;
  const symbols: string[] = [], invalid: string[] = [];
  const seen = new Set<string>();
  let duplicates = 0, excess = 0;
  const tokens = text.replace(/^\uFEFF/, '').trim().split(/[\s,;]+/).filter(Boolean);
  if (tokens[0]?.replaceAll('"', '').toLowerCase() === 'symbol') tokens.shift();
  for (const token of tokens) {
    const raw = token.replace(/^"([^"]+)"$/, '$1').toUpperCase();
    const symbol = raw.endsWith('/USDT') ? raw.slice(0, -5) + 'USDT' : raw.endsWith('USDT') ? raw : raw + 'USDT';
    if (!/^[A-Z0-9]{1,36}USDT$/.test(symbol) || supported && !supported.has(symbol)) {
      invalid.push(token);
      continue;
    }
    if (seen.has(symbol)) { duplicates++; continue; }
    seen.add(symbol);
    if (symbols.length >= OPPORTUNITY_MAX_SYMBOLS) { excess++; continue; }
    symbols.push(symbol);
  }
  return {symbols, duplicates, invalid, excess};
}
