import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ExternalEnvelopeVault,
  ExternalVaultError,
  FakeExternalVaultProvider,
  isExternalVaultError,
  openVaultWithExternalCustody,
} from '../server/external-vault';
import { classifyRestoreKeyError } from '../server/backup-restore';

test('fake provider seals envelopes per profile and version; B never opens A material', async () => {
  const provider = new FakeExternalVaultProvider();
  const vaultA = new ExternalEnvelopeVault(provider, { profileId: 'profile-a', referenceBase: 'fake://profile-a' });
  const vaultB = new ExternalEnvelopeVault(provider, { profileId: 'profile-b', referenceBase: 'fake://profile-b' });

  const sealed = await vaultA.encryptText('material-del-perfil-a');
  assert.match(sealed, /^ext1:1:/);
  assert.equal(await vaultA.decryptText(sealed), 'material-del-perfil-a');
  await vaultB.encryptText('material-del-perfil-b');
  await assert.rejects(() => vaultB.decryptText(sealed), (error: unknown) => {
    assert.ok(isExternalVaultError(error));
    assert.equal(error.kind, 'wrong-key');
    assert.equal(error.message.includes('material-del-perfil-a'), false);
    return true;
  });

  // A wrong custody reference for the same profile is also a wrong-key failure.
  await assert.rejects(
    () => provider.open({ profileId: 'profile-a', reference: 'fake://profile-b/v1', sealed }),
    /no se pudo abrir|no corresponde/i,
  );

  const recordA = await provider.custodyRecord('profile-a');
  assert.equal(recordA.activeVersion, 1);
  assert.deepEqual(recordA.versions.map(entry => entry.reference), ['fake://profile-a/v1']);
  assert.equal(JSON.stringify(recordA).includes('material-del-perfil-a'), false);
  assert.equal(JSON.stringify(recordA).includes(sealed), false);
});

test('fake provider prepare/activate stages versions without moving the active reference early', async () => {
  const provider = new FakeExternalVaultProvider();
  const vault = new ExternalEnvelopeVault(provider, { profileId: 'profile-a', referenceBase: 'fake://profile-a' });
  const first = await vault.encryptText('secreto-v1');

  const prepared = await provider.prepareVersion({ profileId: 'profile-a' });
  assert.equal(prepared.version, 2);
  assert.equal(prepared.reference, 'fake://profile-a/v2');
  let record = await provider.custodyRecord('profile-a');
  assert.equal(record.activeVersion, 1, 'preparing a version does not activate it');

  await provider.activateVersion({ profileId: 'profile-a', version: 2 });
  record = await provider.custodyRecord('profile-a');
  assert.equal(record.activeVersion, 2);
  const second = await vault.encryptText('secreto-v2');
  assert.match(second, /^ext1:2:/);
  assert.equal(await vault.decryptText(first), 'secreto-v1', 'previous version stays readable after activation');
  assert.equal(await vault.decryptText(second), 'secreto-v2');

  provider.failPrepareVersion = true;
  await assert.rejects(() => provider.prepareVersion({ profileId: 'profile-a' }), (error: unknown) => {
    assert.ok(isExternalVaultError(error));
    assert.equal(error.kind, 'temporary-unavailable');
    assert.equal(error.retryable, true);
    return true;
  });
  provider.failPrepareVersion = false;
  provider.failActivateVersion = true;
  await assert.rejects(() => provider.activateVersion({ profileId: 'profile-a', version: 2 }), /no pudo activar/i);
});

test('fake provider latency, denial and temporary unavailability are classified without leaking detail', async () => {
  const provider = new FakeExternalVaultProvider({ latencyMs: 30 });
  const started = Date.now();
  await provider.custodyRecord('profile-a');
  assert.ok(Date.now() - started >= 25, 'configured latency is applied');

  provider.denyProfile('profile-a');
  await assert.rejects(() => provider.custodyRecord('profile-a'), (error: unknown) => {
    assert.ok(error instanceof ExternalVaultError);
    assert.equal(error.kind, 'denied');
    assert.equal(error.retryable, false);
    assert.equal(classifyRestoreKeyError(error), 'access-lost');
    return true;
  });
  provider.allowProfile('profile-a');
  provider.setUnavailable('profile-a', true);
  await assert.rejects(() => provider.protect({ profileId: 'profile-a', plaintext: 'x-secret' }), (error: unknown) => {
    assert.ok(isExternalVaultError(error));
    assert.equal(error.kind, 'temporary-unavailable');
    assert.equal(classifyRestoreKeyError(error), 'temporary-unavailable');
    assert.equal(error.message.includes('x-secret'), false);
    return true;
  });
  provider.setUnavailable('profile-a', false);
  provider.unavailableNextCalls(1);
  await assert.rejects(() => provider.custodyRecord('profile-a'), /no está disponible temporalmente/i);
  assert.equal((await provider.custodyRecord('profile-a')).provider, 'fake-external');
});

test('external custody opens a compatible Vault outside the order cycle and isolates profiles', async () => {
  const provider = new FakeExternalVaultProvider();
  const vaultA = await openVaultWithExternalCustody(provider, { profileId: 'profile-a' });
  const cipherA = vaultA.encryptText('secreto-a');
  assert.match(cipherA, /^v2:1:/);

  const reopenedA = await openVaultWithExternalCustody(provider, { profileId: 'profile-a', allowCreate: false });
  assert.equal(reopenedA.decryptText(cipherA), 'secreto-a');

  // Profile B has no custody yet on the fake provider: opening without create fails.
  await assert.rejects(() => openVaultWithExternalCustody(provider, { profileId: 'profile-b', allowCreate: false }), /No se creó una clave nueva/);
  const vaultB = await openVaultWithExternalCustody(provider, { profileId: 'profile-b' });
  assert.throws(() => vaultB.decryptText(cipherA), 'B must never open A material');

  // A failed save injection does not replace the custodied keyring.
  provider.failNextSaves(1);
  await assert.rejects(() => vaultA.rotateKeyStaged(), /no pudo guardar la custodia/i);
  const afterFailure = await openVaultWithExternalCustody(provider, { profileId: 'profile-a', allowCreate: false });
  assert.equal(afterFailure.keyInfo().active, 1);
  assert.equal(afterFailure.decryptText(cipherA), 'secreto-a');
});

test('staged rotation through external custody verifies, retains the previous version, then completes after the window', async () => {
  const provider = new FakeExternalVaultProvider();
  const t0 = Date.parse('2026-12-27T12:00:00Z');
  let now = t0;
  const vault = await openVaultWithExternalCustody(provider, { profileId: 'profile-a', now: () => new Date(now) });
  const oldCipher = vault.encryptText('material-antiguo');
  let migratedCipher = '';
  const stages: string[] = [];

  const rotated = await vault.rotateKeyStaged({
    now: () => new Date(now),
    recoveryWindowMs: 60_000,
    onStage: stage => { stages.push(stage); },
    verify: (candidate, version, gate, probe) => {
      assert.equal(version, 2);
      assert.equal(candidate.decryptText(probe), 'vault-rotation-probe', `probe opens at ${gate}`);
      assert.equal(candidate.decryptText(oldCipher), 'material-antiguo', `expected old material opens at ${gate}`);
      return true;
    },
    reencrypt: async active => { migratedCipher = active.encryptText('material-antiguo'); },
  });
  assert.deepEqual(stages, ['prepared', 'verified-prepared', 'committed', 'reopened', 'reencrypting', 'ready']);
  assert.equal(rotated.previousVersion, 1);
  assert.equal(rotated.activeVersion, 2);
  assert.deepEqual(rotated.retainedVersions, [1, 2]);
  assert.deepEqual(rotated.retiredVersions, []);
  assert.equal(rotated.previousRetainedUntil, new Date(t0 + 60_000).toISOString());
  assert.match(migratedCipher, /^v2:2:/);
  assert.equal(vault.decryptText(oldCipher), 'material-antiguo', 'previous version retained during the window');

  await assert.rejects(
    () => vault.completeStagedRotation({ verify: () => true, recoveryWindowMs: 60_000, now: () => new Date(now) }),
    /ventana de recuperación.*todavía no venció/,
  );
  assert.deepEqual(vault.keyInfo().versions.map(entry => entry.version), [1, 2]);

  now = t0 + 60_000;
  const completed = await vault.completeStagedRotation({
    recoveryWindowMs: 60_000,
    now: () => new Date(now),
    verify: candidate => candidate.decryptText(migratedCipher) === 'material-antiguo',
  });
  assert.deepEqual(completed.retiredVersions, [1]);
  assert.deepEqual(completed.retainedVersions, [2]);
  assert.throws(() => vault.decryptText(oldCipher));
  assert.equal(vault.decryptText(migratedCipher), 'material-antiguo');

  const reopened = await openVaultWithExternalCustody(provider, { profileId: 'profile-a', allowCreate: false, now: () => new Date(now) });
  assert.equal(reopened.keyInfo().active, 2);
  assert.equal(reopened.decryptText(migratedCipher), 'material-antiguo');
});

test('interrupted rotation keeps both versions readable and can roll back during the window', async () => {
  const provider = new FakeExternalVaultProvider();
  const vault = await openVaultWithExternalCustody(provider, { profileId: 'profile-a' });
  const oldCipher = vault.encryptText('material-previo');
  let newCipher = '';

  await assert.rejects(
    () => vault.rotateKeyStaged({
      reencrypt: async active => {
        newCipher = active.encryptText('material-previo');
        throw new Error('interrupción simulada');
      },
    }),
    /ventana de recuperación/,
  );
  assert.equal(vault.keyInfo().active, 2);
  assert.deepEqual(vault.keyInfo().versions.map(entry => entry.version), [1, 2]);
  assert.equal(vault.decryptText(oldCipher), 'material-previo');
  assert.equal(vault.decryptText(newCipher), 'material-previo');

  const reopened = await openVaultWithExternalCustody(provider, { profileId: 'profile-a', allowCreate: false });
  assert.equal(reopened.decryptText(oldCipher), 'material-previo', 'restart reopening keeps retained versions readable');

  const rolledBack = await reopened.rollbackRotation({
    toVersion: 1,
    verify: candidate => candidate.decryptText(oldCipher) === 'material-previo' && candidate.decryptText(newCipher) === 'material-previo',
  });
  assert.equal(rolledBack.activeVersion, 1);
  assert.deepEqual(rolledBack.retainedVersions, [1, 2]);
  assert.match(reopened.encryptText('tras-revertir'), /^v2:1:/);
  assert.equal(reopened.decryptText(newCipher), 'material-previo', 'rolled-back version is retained, not deleted');
});

test('denied external custody prevents opening and never invents a local empty key', async () => {
  const provider = new FakeExternalVaultProvider({ denyProfiles: ['profile-a'] });
  await assert.rejects(() => openVaultWithExternalCustody(provider, { profileId: 'profile-a' }), (error: unknown) => {
    assert.ok(isExternalVaultError(error));
    assert.equal(error.kind, 'denied');
    return true;
  });
  provider.allowProfile('profile-a');
  const vault = await openVaultWithExternalCustody(provider, { profileId: 'profile-a' });
  assert.equal(vault.keyInfo().active, 1);
});
