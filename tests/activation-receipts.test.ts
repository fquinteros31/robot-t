import test from 'node:test';
import assert from 'node:assert/strict';
import {
  forgetActivation, pendingActivationsDetailed, remember, validPendingActivation,
  type PendingActivation,
} from '../src/activation-receipts';

class FakeStorage {
  values = new Map<string, string>();
  failSet = false;
  failEnumerate = false;
  get length() {
    if (this.failEnumerate) throw new Error('enumeración no disponible');
    return this.values.size;
  }
  key(index: number) {
    return [...this.values.keys()][index] ?? null;
  }
  getItem(key: string) {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    if (this.failSet) throw new Error('cuota agotada');
    this.values.set(key, value);
  }
  removeItem(key: string) {
    this.values.delete(key);
  }
}

function install(fake: FakeStorage) {
  (globalThis as unknown as { localStorage: FakeStorage }).localStorage = fake;
  return fake;
}

function operation(id: string, symbol = 'SOLUSDT'): PendingActivation {
  return {
    id,
    createdAt: '2026-01-02T00:00:00.000Z',
    rows: [{ presetId: `preset-${id}`, symbol, environment: 'demo' }],
  };
}

test('M06 broken receipt does not hide valid ones and other profiles are never read', () => {
  const fake = install(new FakeStorage());
  const prefix = 'spot.activation.profile-a.';
  fake.values.set(`${prefix}op-a`, JSON.stringify(operation('op-a')));
  fake.values.set(`${prefix}op-b`, '{roto');
  fake.values.set(`${prefix}op-c`, JSON.stringify(operation('op-c', 'ETHUSDT')));
  fake.values.set('spot.activation.profile-b.op-d', '{tampoco importa}');
  const read = pendingActivationsDetailed('profile-a');
  assert.deepEqual(read.operations.map(item => item.id), ['op-a', 'op-c']);
  assert.equal(read.incomplete, true);
  assert.equal(read.memoryOnly, false);
  assert.equal(fake.getItem(`${prefix}op-b`), '{roto', 'broken data must not be deleted');
});

test('M06 validation requires suffix match, valid date and well-formed rows', () => {
  const good = operation('op-x');
  assert.deepEqual(validPendingActivation(good, 'op-x'), good);
  assert.equal(validPendingActivation(good, 'otro-id'), undefined);
  assert.equal(validPendingActivation({ ...good, createdAt: 'no-es-fecha' }, 'op-x'), undefined);
  assert.equal(validPendingActivation({ ...good, rows: [] }, 'op-x'), undefined);
  assert.equal(validPendingActivation({ ...good, rows: [{ presetId: '', symbol: 'SOLUSDT', environment: 'demo' }] }, 'op-x'), undefined);
  assert.equal(validPendingActivation({ ...good, rows: [{ presetId: 'p', symbol: 'SOLUSDT', environment: 'marte' }] }, 'op-x'), undefined);
  assert.equal(validPendingActivation(null, 'op-x'), undefined);
  assert.equal(validPendingActivation([], 'op-x'), undefined);
});

test('M06 quota failure keeps the receipt in memory and flags memoryOnly', () => {
  const fake = install(new FakeStorage());
  fake.failSet = true;
  remember(operation('op-q'), 'profile-q');
  const read = pendingActivationsDetailed('profile-q');
  assert.deepEqual(read.operations.map(item => item.id), ['op-q']);
  assert.equal(read.memoryOnly, true);
});

test('M06 enumeration failure does not purge in-memory receipts', () => {
  const fake = install(new FakeStorage());
  remember(operation('op-e'), 'profile-e');
  fake.failEnumerate = true;
  const read = pendingActivationsDetailed('profile-e');
  assert.equal(read.incomplete, true);
  assert.deepEqual(read.operations.map(item => item.id), ['op-e']);
});

test('M06 forget with the captured old scope does not touch the new profile', () => {
  const fake = install(new FakeStorage());
  remember(operation('op-s'), 'profile-old');
  remember(operation('op-s'), 'profile-new');
  forgetActivation('op-s', 'profile-old');
  assert.deepEqual(pendingActivationsDetailed('profile-old').operations, []);
  assert.deepEqual(pendingActivationsDetailed('profile-new').operations.map(item => item.id), ['op-s']);
  assert.ok(fake.getItem('spot.activation.profile-new.op-s'));
});
