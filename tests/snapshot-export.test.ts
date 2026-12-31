import test from 'node:test';
import assert from 'node:assert/strict';
import Decimal from 'decimal.js';
import type { Bar, Gap, Scale, Series, SnapshotV2, SourceInterval } from '../shared/market-snapshot';
import { SCALE_KEYS, bounds } from '../shared/market-bars';
import { chileLocal } from '../shared/schedule';
import {
  formatSnapshotDuration,
  formatSnapshotPct,
  snapshotBaseName,
  snapshotFileName,
  snapshotJson,
  snapshotJsonFileName,
  snapshotMarkdown,
  snapshotMarkdownFileName,
  snapshotSummaryText,
} from '../shared/snapshot-export';
import { summarizeSnapshot } from '../shared/snapshot-summary';

const AS_OF = Date.UTC(2026, 4, 31, 14, 2, 37);
const SNAPSHOT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function sourceFor(key: Scale): SourceInterval {
  if (key === 'micro') return '1s';
  if (key === 'short') return '1m';
  if (key === 'day') return '5m';
  if (key === 'week') return '1h';
  return '4h';
}

function makeBar(time: number, index: number): Bar {
  const open = 100 + (index % 7);
  const close = open + 1;
  return {
    t: time,
    o: String(open),
    h: String(close + 1),
    l: String(open - 1),
    c: String(close),
    baseVolume: '1.5',
    quoteVolume: '150.25',
    trades: 3,
    takerBuyBase: '0.5',
    takerBuyQuote: '40.5',
  };
}

function completeSeries(key: Scale): Series {
  const range = bounds(key, AS_OF);
  const bars = Array.from({length: range.expected}, (_, index) =>
    makeBar(range.from + index * range.stepMs, index));
  return {
    key,
    stepMs: range.stepMs,
    source: sourceFor(key),
    from: range.from,
    toExclusive: range.toExclusive,
    expected: range.expected,
    status: 'complete',
    gaps: [],
    bars,
  };
}

function fullSnapshot(warnings: SnapshotV2['warnings'] = []): SnapshotV2 {
  const series = {} as Record<Scale, Series>;
  for (const key of SCALE_KEYS) series[key] = completeSeries(key);
  return {
    version: 2,
    id: SNAPSHOT_ID,
    source: 'binance-spot-public',
    symbol: 'FFUSDT',
    baseAsset: 'FF',
    quoteAsset: 'USDT',
    asOf: AS_OF,
    generatedAt: AS_OF + 1_234,
    clockSource: 'exchange',
    catalogAt: AS_OF - 60_000,
    series,
    warnings,
  };
}

function parseCsvBlocks(markdown: string): string[][] {
  return [...markdown.matchAll(/```csv\n([\s\S]*?)\n```/g)].map(match => match[1].split('\n'));
}

function utcSeconds(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19) + 'Z';
}

test('JSON export is the complete public v2 contract without raw 1s rows or injected private fields', () => {
  const snapshot = fullSnapshot([{code: 'W1', scale: 'short', message: 'Aviso público'}]);
  const contaminated = {
    ...snapshot,
    profile: 'perfil-privado',
    accountId: 'cuenta-privada',
    apiKey: 'clave-secreta',
    path: 'C:\\Users\\privado\\datos',
    rawSeconds: [[AS_OF, '100', '101', '99', '100']],
  } as SnapshotV2;
  const json = snapshotJson(contaminated);
  const parsed = JSON.parse(json) as SnapshotV2;

  assert.deepEqual(Object.keys(parsed).sort(), [
    'asOf', 'baseAsset', 'catalogAt', 'clockSource', 'generatedAt', 'id', 'quoteAsset',
    'series', 'source', 'symbol', 'version', 'warnings',
  ]);
  assert.equal(parsed.version, 2);
  assert.equal(parsed.id, SNAPSHOT_ID);
  assert.equal(parsed.series.micro.expected, 960);
  assert.equal(parsed.series.short.expected, 720);
  assert.equal(parsed.series.day.expected, 288);
  assert.equal(parsed.series.week.expected, 168);
  assert.equal(parsed.series.macro.expected, 366);
  assert.equal(parsed.series.micro.source, '1s');
  assert.equal(parsed.series.micro.bars.length, 960);
  assert.deepEqual(Object.keys(parsed.series).sort(), [...SCALE_KEYS].sort());

  for (const key of SCALE_KEYS) {
    const series = parsed.series[key];
    assert.deepEqual(Object.keys(series).sort(), [
      'bars', 'expected', 'from', 'gaps', 'key', 'source', 'status', 'stepMs', 'toExclusive',
    ]);
    const first = series.bars[0];
    const last = series.bars[series.bars.length - 1];
    assert.deepEqual(Object.keys(first).sort(), [
      'baseVolume', 'c', 'h', 'l', 'o', 'quoteVolume', 't', 'takerBuyBase', 'takerBuyQuote', 'trades',
    ]);
    assert.equal(first.t, series.from);
    assert.equal(last.t, series.toExclusive - series.stepMs);
    assert.equal(series.status, 'complete');
    assert.deepEqual(series.gaps, []);
  }

  assert.doesNotMatch(json, /perfil-privado|cuenta-privada|clave-secreta|Users\\\\privado|rawSeconds/);
  assert.deepEqual(summarizeSnapshot(parsed), summarizeSnapshot(snapshot), 'the exported JSON alone reproduces the summary');
});

test('A11 JSON, Markdown CSV tables and summary match rows, order, UTC times and totals for every scale', () => {
  const snapshot = fullSnapshot();
  const exported = JSON.parse(snapshotJson(snapshot)) as SnapshotV2;
  const markdown = snapshotMarkdown(snapshot);
  const blocks = parseCsvBlocks(markdown);
  assert.equal(blocks.length, 5);
  const summary = summarizeSnapshot(snapshot);

  for (const key of SCALE_KEYS) {
    const series = exported.series[key];
    const summaryScale = summary.series[key];
    const expectedHeader = [
      'openTimeUTC', 'open', 'high', 'low', 'close',
      'baseVolume_FF', 'quoteVolume_USDT', 'trades', 'takerBuyBase_FF', 'takerBuyQuote_USDT',
    ];
    const index = SCALE_KEYS.indexOf(key);
    const lines = blocks[index];
    assert.deepEqual(lines[0].split(','), expectedHeader);
    assert.equal(lines.length - 1, series.bars.length);
    assert.equal(series.bars.length, series.expected);
    assert.equal(lines[1].split(',')[0], utcSeconds(series.bars[0].t));
    assert.equal(lines[lines.length - 1].split(',')[0], utcSeconds(series.bars[series.bars.length - 1].t));

    let previousTime = -Infinity;
    let quoteSum = new Decimal(0);
    let baseSum = new Decimal(0);
    let takerQuoteSum = new Decimal(0);
    let takerBaseSum = new Decimal(0);
    let trades = 0;
    for (let rowIndex = 0; rowIndex < series.bars.length; rowIndex++) {
      const row = lines[rowIndex + 1].split(',');
      const bar = series.bars[rowIndex];
      assert.equal(row.length, expectedHeader.length);
      assert.equal(row[0], utcSeconds(bar.t));
      assert.equal(Date.parse(row[0]), bar.t);
      assert.ok(bar.t > previousTime);
      previousTime = bar.t;
      assert.deepEqual(row.slice(1), [
        bar.o, bar.h, bar.l, bar.c, bar.baseVolume, bar.quoteVolume,
        String(bar.trades), bar.takerBuyBase, bar.takerBuyQuote,
      ]);
      quoteSum = quoteSum.plus(bar.quoteVolume);
      baseSum = baseSum.plus(bar.baseVolume);
      takerQuoteSum = takerQuoteSum.plus(bar.takerBuyQuote);
      takerBaseSum = takerBaseSum.plus(bar.takerBuyBase);
      trades += bar.trades;
    }
    // Totals derived from JSON and CSV rows agree with the shared summary and Markdown table.
    assert.equal(summaryScale.quoteVolume, quoteSum.toFixed());
    assert.equal(summaryScale.baseVolume, baseSum.toFixed());
    assert.equal(summaryScale.takerBuyQuote, takerQuoteSum.toFixed());
    assert.equal(summaryScale.takerBuyBase, takerBaseSum.toFixed());
    assert.equal(summaryScale.trades, trades);
    assert.ok(markdown.includes(`| ${summaryScale.quoteVolume} | ${summaryScale.baseVolume} | ${summaryScale.trades} |`));
    assert.ok(markdown.includes(utcSeconds(series.from)));
    assert.ok(markdown.includes(utcSeconds(series.toExclusive)));
  }
});

test('Markdown includes title, Chile and UTC cut, origin, version, coverage, summary, movements and CSV units', () => {
  const snapshot = fullSnapshot([{code: 'W|1', scale: 'micro', message: 'aviso | con\nsalto <script> *x* `y` \\ fin'}]);
  const markdown = snapshotMarkdown(snapshot);
  assert.match(markdown, /^# FF\/USDT · Movimiento de mercado/);
  assert.ok(markdown.includes(`Corte UTC ${utcSeconds(AS_OF)}`));
  assert.ok(markdown.includes(`Hora en Chile calculada por la aplicación: ${chileLocal(new Date(AS_OF), true)}`));
  assert.ok(markdown.includes('Par FF/USDT · Origen Binance Spot público · Versión 2'));
  assert.ok(markdown.includes('Unidades: precios en USDT; baseVolume y takerBuyBase en FF; quoteVolume y takerBuyQuote en USDT.'));
  assert.ok(markdown.includes('Último cierre '));
  assert.ok(markdown.includes('antigüedad al corte'));
  assert.ok(markdown.includes('| 4 h / 15 s | Completa | 960 de 960 |'));
  assert.ok(markdown.includes('| 12 h / 1 min | Completa | 720 de 720 |'));
  assert.ok(markdown.includes('| 2 meses / 4 h | Completa | 366 de 366 |'));
  assert.ok(markdown.includes('## Resumen por ventana'));
  assert.ok(markdown.includes('## Movimientos destacados'));
  assert.ok(markdown.includes('### 4 horas · 15 segundos'));
  assert.ok(markdown.includes('Mayor subida de cierre a cierre'));
  assert.ok(markdown.includes('1 min (4 pasos contiguos)'));
  assert.ok(markdown.includes('3 min (12 pasos contiguos)'));
  assert.ok(markdown.includes('5 min (20 pasos contiguos)'));
  assert.ok(markdown.includes('openTimeUTC,open,high,low,close,baseVolume_FF,quoteVolume_USDT,trades,takerBuyBase_FF,takerBuyQuote_USDT'));

  // Free text is escaped and never splits the Markdown bullet or table.
  assert.ok(markdown.includes('aviso \\| con salto \\<script\\> \\*x\\* \\`y\\`'));
  assert.doesNotMatch(markdown, /aviso \| con/);
  assert.doesNotMatch(markdown, /\n<script>/);
  assert.ok(markdown.includes('W\\|1'));
});

test('A14 partial and empty scales keep download available, show coverage and never print partial totals as complete', () => {
  const snapshot = fullSnapshot();
  const micro = snapshot.series.micro;
  snapshot.series.micro = {
    ...micro,
    status: 'unavailable',
    bars: [],
    gaps: [{from: micro.from, toExclusive: micro.toExclusive, reason: 'unavailable'}],
  };
  const short = snapshot.series.short;
  const keptShortBars = short.bars.filter((_, index) => index !== 100 && index < short.bars.length - 2);
  const gaps: Gap[] = [
    {from: short.from + 100 * short.stepMs, toExclusive: short.from + 101 * short.stepMs, reason: 'missing'},
    {from: short.toExclusive - 2 * short.stepMs, toExclusive: short.toExclusive, reason: 'missing'},
  ];
  snapshot.series.short = {
    ...short,
    status: 'partial',
    bars: keptShortBars,
    gaps,
  };

  const summary = summarizeSnapshot(snapshot);
  assert.equal(summary.series.micro.quoteVolume, null);
  assert.equal(summary.series.micro.trades, null);
  assert.equal(summary.series.short.quoteVolume, null);
  assert.equal(summary.series.short.changePct, null);
  assert.equal(summary.series.short.worstDrawdownPct, null);
  assert.equal(summary.series.short.maxRise, null);
  assert.equal(summary.series.day.trades !== null, true);

  const markdown = snapshotMarkdown(snapshot);
  assert.ok(markdown.includes('| 4 h / 15 s | Sin datos | 0 de 960 | 0 % |'));
  assert.ok(markdown.includes('| 12 h / 1 min | Parcial | 717 de 720 | 99.5833 % |'));
  assert.ok(markdown.includes('Ventana parcial: faltan 3 de 720 velas.'));
  assert.ok(markdown.includes('se omiten totales, retornos y récords de la ventana completa.'));
  assert.ok(markdown.includes('Sin velas observadas (cobertura 0 de 960).'));
  assert.ok(markdown.includes('Cobertura parcial: 717 de 720 velas; faltan 3.'));
  const lastShortBar = keptShortBars[keptShortBars.length - 1];
  assert.ok(markdown.includes(utcSeconds(lastShortBar.t + short.stepMs)));
  assert.equal(markdown.includes(`| 12 h / 1 min | Parcial | 717 de 720 | 99.5833 % | 2026-05-31T02:02:00Z | ${utcSeconds(short.toExclusive)} |`), false);

  const blocks = parseCsvBlocks(markdown);
  assert.equal(blocks.length, 5);
  assert.equal(blocks[0].length, 1, 'empty scale still exposes its CSV header and no fake rows');
  assert.equal(blocks[1].length, 1 + 717);
  assert.equal(blocks[1][1].split(',')[0], utcSeconds(keptShortBars[0].t));
  assert.equal(blocks[1][blocks[1].length - 1].split(',')[0], utcSeconds(lastShortBar.t));
  assert.equal(blocks[2].length, 1 + 288);

  const json = JSON.parse(snapshotJson(snapshot)) as SnapshotV2;
  assert.equal(json.series.micro.status, 'unavailable');
  assert.equal(json.series.micro.bars.length, 0);
  assert.equal(json.series.micro.gaps.length, 1);
  assert.equal(json.series.short.status, 'partial');
  assert.equal(json.series.short.bars.length, 717);
  assert.deepEqual(json.series.short.gaps, gaps);
});

test('copy summary omits long CSV rows while keeping the explicitly selected summary', () => {
  const snapshot = fullSnapshot();
  const full = snapshotMarkdown(snapshot);
  const summary = snapshotSummaryText(snapshot);
  assert.ok(full.indexOf('```csv') > full.indexOf('## Datos por ventana'));
  assert.equal(summary.includes('```csv'), false);
  assert.equal(summary.includes('openTimeUTC'), false);
  assert.equal(summary.includes('## Datos por ventana'), false);
  assert.ok(summary.includes('# FF/USDT · Movimiento de mercado'));
  assert.ok(summary.includes('## Cobertura'));
  assert.ok(summary.includes('## Resumen por ventana'));
  assert.ok(summary.includes('## Movimientos destacados'));
  assert.ok(summary.includes('| 4 h / 15 s | Completa | 960 de 960 |'));
});

test('readable download filenames are safe, use UTC, and never resolve paths', () => {
  const snapshot = fullSnapshot();
  assert.equal(snapshotBaseName(snapshot), 'FFUSDT_2026-05-31T140237Z_aaaaaaaa');
  assert.equal(snapshotFileName(snapshot, 'json'), 'FFUSDT_2026-05-31T140237Z_aaaaaaaa.json');
  assert.equal(snapshotFileName(snapshot, 'md'), 'FFUSDT_2026-05-31T140237Z_aaaaaaaa.md');
  assert.equal(snapshotJsonFileName(snapshot), 'FFUSDT_2026-05-31T140237Z_aaaaaaaa.json');
  assert.equal(snapshotMarkdownFileName(snapshot), 'FFUSDT_2026-05-31T140237Z_aaaaaaaa.md');

  const unsafe = snapshotBaseName({
    id: '../../evil-path',
    symbol: '..\\..\\FF/USDT <x>',
    asOf: AS_OF,
  });
  assert.match(unsafe, /^[A-Z0-9]+_\d{4}-\d{2}-\d{2}T\d{6}Z_[0-9A-Za-z]+$/);
  assert.equal(unsafe.includes('/'), false);
  assert.equal(unsafe.includes('\\'), false);
  assert.equal(unsafe.includes('..'), false);
  assert.equal(unsafe.startsWith('FFUSDT_'), true);

  assert.equal(formatSnapshotPct(null), '—');
  assert.equal(formatSnapshotPct(0), '0 %');
  assert.equal(formatSnapshotPct(1.23456), '+1.2346 %');
  assert.equal(formatSnapshotPct(-25), '-25 %');
  assert.equal(formatSnapshotDuration(15_000), '15 s');
  assert.equal(formatSnapshotDuration(60_000), '1 min');
  assert.equal(formatSnapshotDuration(4 * 3_600_000), '4 h');
  assert.equal(formatSnapshotDuration(0), '0 s');
});
