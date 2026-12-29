import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCsvImportBody, estimateJsonBytes, MAX_CSV_IMPORT_BYTES, MAX_CSV_IMPORT_ROWS,
  type CsvImportRowPreview, type PresetImportInput,
} from '../shared/preset-import';

function rows(count: number, padding = ''): PresetImportInput[] {
  return Array.from({ length: count }, (_, index) => ({
    sortOrder: index + 1,
    environment: 'demo',
    config: { symbol: `SYM${index}USDT${padding}` },
  } as unknown as PresetImportInput));
}

function preview(count: number): CsvImportRowPreview[] {
  return Array.from({ length: count }, (_, index) => ({
    rowNumber: index + 2,
    existingId: index === 0 ? '11111111-1111-4111-8111-111111111111' : undefined,
    existingRevision: index === 0 ? 4 : undefined,
  } as CsvImportRowPreview));
}

test('M05 final body carries expected with id, revision and rowNumber exactly once', () => {
  const input = rows(2);
  const body = buildCsvImportBody(input, preview(2));
  assert.deepEqual(body.presets, input);
  assert.deepEqual(body.expected, [
    { id: '11111111-1111-4111-8111-111111111111', revision: 4, rowNumber: 2 },
    { id: undefined, revision: undefined, rowNumber: 3 },
  ]);
  // Creates serialize without id/revision, like the previous manual construction.
  assert.equal(JSON.stringify(body.expected[1]), '{"rowNumber":3}');
});

test('M05 size is measured on the final body including expected', () => {
  const input = rows(500);
  const withoutExpected = estimateJsonBytes({ presets: input });
  const withExpected = estimateJsonBytes(buildCsvImportBody(input, preview(500)));
  assert.ok(withExpected > withoutExpected, 'expected must increase the measured size');
  assert.equal(input.length, MAX_CSV_IMPORT_ROWS);
  assert.equal(rows(MAX_CSV_IMPORT_ROWS + 1).length, 501);
});

test('M05 multibyte text is measured in UTF-8 bytes, not characters', () => {
  const body = buildCsvImportBody(rows(1, 'áéíóú'.repeat(20)), preview(1));
  const json = JSON.stringify(body);
  assert.ok(estimateJsonBytes(body) > json.length, 'multibyte characters must count more than one byte');
  assert.ok(estimateJsonBytes(body) <= MAX_CSV_IMPORT_BYTES || body.presets.length === 1);
});
