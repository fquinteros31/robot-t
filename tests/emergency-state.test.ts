import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeEmergencyState, emergencyConfirmedPaused, emergencyErrorRead, emergencyReadFromUnknown } from '../src/emergency-state';

test('M01 decoder requires boolean paused and omits by', () => {
  assert.deepEqual(decodeEmergencyState({ paused: true, reason: 'x', by: 'owner', openEntries: 2 }), { paused: true, reason: 'x', openEntries: 2 });
  assert.equal(decodeEmergencyState({}), null);
  assert.equal(decodeEmergencyState({ paused: 'yes' }), null);
  assert.equal(decodeEmergencyState(null), null);
  assert.equal(decodeEmergencyState([]), null);
});

test('M01 decoder only admits non-negative integer counters', () => {
  assert.deepEqual(decodeEmergencyState({ paused: false, openEntries: -1, queuedActivations: 1.5 }), { paused: false });
  assert.deepEqual(decodeEmergencyState({ paused: false, openEntries: 0, queuedActivations: 3 }), { paused: false, openEntries: 0, queuedActivations: 3 });
});

test('M01 invalid read becomes error and preserves last confirmed value as stale', () => {
  const ready = emergencyReadFromUnknown({ paused: true, openEntries: 1 }, 100);
  assert.equal(emergencyReadFromUnknown({}, 200).phase, 'error');
  const error = emergencyErrorRead(ready, 'falló');
  assert.deepEqual(error, { phase: 'error', last: { paused: true, openEntries: 1 }, readAt: 100, message: 'falló' });
  assert.equal(emergencyConfirmedPaused(error), false);
  assert.equal(emergencyConfirmedPaused(ready), true);
});
