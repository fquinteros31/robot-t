export function netPct(buy: number, sell: number, buyCost: number, sellCost: number) {
  if (![buy, sell, buyCost, sellCost].every(Number.isFinite) || buy <= 0 || sell <= 0 ||
      buyCost < 0 || buyCost >= 100 || sellCost < 0 || sellCost >= 100) throw new Error('Costos o precios inválidos.');
  return 100 * (sell * (1 - sellCost / 100) / (buy * (1 + buyCost / 100)) - 1);
}

export interface SimulatedTrade {
  episode: number;
  buy: number;
  sell?: number;
  entryAt: number;
  exitAt?: number;
  netPct: number;
}

export function replayMetrics(trades: SimulatedTrade[], reference: SimulatedTrade[], maxDrawdown: number, from: number, to: number) {
  const closed = trades.filter(row => row.exitAt !== undefined);
  const referenceByEpisode = new Map(reference.map(row => [row.episode, row]));
  const aligned = (row: SimulatedTrade) => {
    const other = referenceByEpisode.get(row.episode);
    return other && row.entryAt === other.entryAt && row.exitAt === other.exitAt &&
      Math.abs(row.netPct - other.netPct) < 1e-8;
  };
  const closedEpisodes = new Set(closed.map(row => row.episode));
  const disputed = new Set(closed.filter(row => !aligned(row)).map(row => row.episode));
  reference.filter(row => row.exitAt !== undefined && !closedEpisodes.has(row.episode)).forEach(row => disputed.add(row.episode));
  const totalCompared = new Set([...closedEpisodes, ...reference.filter(row => row.exitAt !== undefined).map(row => row.episode)]).size;
  const days = new Map<number, number>();
  let streak = 0, longestLossStreak = 0;
  for (const row of closed) {
    const day = Math.floor(row.exitAt! / 86_400_000);
    days.set(day, (days.get(day) ?? 0) + row.netPct);
    streak = row.netPct < -1e-8 ? streak + 1 : 0;
    longestLossStreak = Math.max(longestLossStreak, streak);
  }
  const sorted = closed.map(row => row.netPct).sort((a, b) => a - b);
  const net = sorted.reduce((sum, value) => sum + value, 0);
  const wins = closed.filter(row => row.netPct > 1e-8 && aligned(row)).length;
  const losses = closed.filter(row => row.netPct < -1e-8).length;
  const open = trades.filter(row => row.exitAt === undefined);
  const openNet = open.reduce((sum, row) => sum + row.netPct, 0);
  return {
    closed: closed.length, open: open.length, wins, losses, flat: closed.filter(row => Math.abs(row.netPct) <= 1e-8).length,
    winRatePct: closed.length ? 100 * wins / closed.length : null,
    netMean: closed.length ? net / closed.length : null, net, openNet,
    median: sorted.length ? (sorted[Math.floor(sorted.length / 2)] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2 : null,
    worstTrade: sorted[0] ?? null, longestLossStreak, maxDrawdown,
    activeDays: days.size, positiveDays: [...days.values()].filter(value => value > 0).length,
    entryDays: new Set(trades.map(row => Math.floor(row.entryAt / 86_400_000))).size,
    independent: closedEpisodes.size, ambiguous: disputed.size, ambiguousRatio: totalCompared ? disputed.size / totalCompared : 0,
    exposurePct: to > from ? 100 * trades.reduce((sum, row) => sum + ((row.exitAt ?? to) - row.entryAt), 0) / (to - from) : 0,
  };
}

export type ReplayMetrics = ReturnType<typeof replayMetrics>;
