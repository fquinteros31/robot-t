import test from 'node:test';
import assert from 'node:assert/strict';
import { assertContextUnchanged, snapshotContext } from '../src/api';
import { setProfileContextVersion, updateProfileScope } from '../src/profile-scope';

test('M10 unchanged context passes the approval gate', () => {
  updateProfileScope('profile-a');
  setProfileContextVersion('ctx-a');
  const base = snapshotContext();
  assert.doesNotThrow(() => assertContextUnchanged(base, 'req-1'));
});

test('M10 profile change invalidates the approval with an identifiable error', () => {
  updateProfileScope('profile-a');
  setProfileContextVersion('ctx-a');
  const base = snapshotContext();
  updateProfileScope('profile-b');
  assert.throws(
    () => assertContextUnchanged(base, 'req-2'),
    (error: unknown) => {
      if (!(error instanceof Error)) return false;
      const coded = error as Error & { code?: string; status?: number; requestId?: string };
      return error.name === 'Error'
        && coded.code === 'SESSION_CONTEXT_CHANGED'
        && coded.status === 409
        && coded.requestId === 'req-2'
        && error.message === 'Cambió la sesión. Revisa la operación y vuelve a confirmar';
    },
  );
});

test('M10 context version change with the same profile also invalidates', () => {
  updateProfileScope('profile-a');
  setProfileContextVersion('ctx-a');
  const base = snapshotContext();
  setProfileContextVersion('ctx-b');
  assert.throws(
    () => assertContextUnchanged(base, undefined),
    (error: unknown) => error instanceof Error && (error as { code?: string }).code === 'SESSION_CONTEXT_CHANGED',
  );
  setProfileContextVersion('ctx-a');
});

test('M10 aborted signal wins over the context comparison', () => {
  updateProfileScope('profile-a');
  const base = snapshotContext();
  const controller = new AbortController();
  controller.abort();
  assert.throws(
    () => assertContextUnchanged(base, undefined, controller.signal),
    (error: unknown) => error instanceof Error && error.name === 'AbortError',
  );
});
