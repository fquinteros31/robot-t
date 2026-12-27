import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../server/store';
import { Vault, type VaultKeyring, type VaultKeyProvider } from '../server/security';
import { migrateProfileIdentity, personalAccountFor } from '../server/profile-identity';
import { verifyBackupCopy } from '../server/backup-verifier';
import { hasEncryptedSecrets, verifyEncryptedProfiles } from '../server/backup-restore';
import { TELEGRAM_SETTINGS_KEY } from '../server/telegram-trades';
import { safeLogValue, redactLogText } from '../shared/log-redaction';

function memoryProvider() {
  let keyring: VaultKeyring | undefined;
  const clone = (value: VaultKeyring | undefined): VaultKeyring | undefined => value ? {
    active: value.active,
    versions: value.versions.map(entry => ({ ...entry, key: Buffer.from(entry.key) })),
  } : undefined;
  const provider: VaultKeyProvider & { peek: () => VaultKeyring | undefined } = {
    load: () => clone(keyring),
    save: value => { keyring = clone(value); },
    peek: () => clone(keyring),
  };
  return provider;
}

function legacyEncrypt(key: Buffer, plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64');
}

test('versioned Vault injects key provider, binds profiles by AAD and rotates after read verification', async () => {
  const provider = memoryProvider();
  let now = Date.parse('2026-12-27T12:00:00Z');
  const vaultA = new Vault('', { keyProvider: provider, profileId: 'profile-a', now: () => new Date(now) });
  const vaultB = new Vault('', { keyProvider: provider, profileId: 'profile-b', now: () => new Date(now) });
  assert.equal(vaultA.keyInfo().active, 1);
  assert.equal(vaultA.keyInfo().versions.length, 1);
  const cipherA = vaultA.encryptText('secreto-del-perfil-a');
  assert.match(cipherA, /^v2:1:/);
  assert.equal(new Vault('', { keyProvider: provider, profileId: 'profile-a', allowCreate: false }).decryptText(cipherA), 'secreto-del-perfil-a');
  assert.throws(() => vaultB.decryptText(cipherA), /no se pudo descifrar|unable|auth|bad/i, 'swapping ciphertext between profiles must fail');

  // Legacy unversioned AES-GCM values remain readable until their key version is verified and retired.
  const legacyKey = provider.peek()!.versions[0].key;
  const legacyCipher = legacyEncrypt(legacyKey, 'legacy-secret');
  assert.equal(vaultA.decryptText(legacyCipher), 'legacy-secret');

  // Rotation verifies the new key can be persisted and read; failed verification rolls back.
  await assert.rejects(() => vaultA.rotateKey({ verify: () => false }), /verificaci/);
  assert.equal(vaultA.keyInfo().active, 1);
  assert.equal(vaultA.keyInfo().versions.length, 1);
  assert.equal(provider.peek()!.active, 1);

  now += 86_400_000;
  let verifiedVersion = 0;
  const rotated = await vaultA.rotateKey({ verify: (_vault, version) => { verifiedVersion = version; return true; } });
  assert.equal(verifiedVersion, 2);
  assert.equal(rotated.activeVersion, 2);
  assert.deepEqual(rotated.retiredVersions, []);
  assert.deepEqual(vaultA.keyInfo().versions.map(entry => entry.version), [1, 2]);
  assert.equal(vaultA.keyInfo().versions[0].createdAt, '2026-12-27T12:00:00.000Z');
  assert.equal(vaultA.keyInfo().versions[1].createdAt, '2026-12-28T12:00:00.000Z');
  const newCipher = vaultA.encryptText('despues-de-rotar');
  assert.match(newCipher, /^v2:2:/);
  assert.equal(vaultA.decryptText(cipherA), 'secreto-del-perfil-a', 'previous key remains retained while old data exists');
  assert.equal(vaultA.decryptText(legacyCipher), 'legacy-secret');

  await assert.rejects(() => vaultA.retireVersion(2, () => true), /versión activa/);
  await assert.rejects(() => vaultA.retireVersion(1, () => false), /sin verificar/);
  assert.equal(vaultA.decryptText(legacyCipher), 'legacy-secret');
  await vaultA.retireVersion(1, () => true);
  assert.throws(() => vaultA.decryptText(legacyCipher), /no se pudo descifrar|clave|auth/i);
  assert.throws(() => vaultA.decryptText(cipherA), /no se pudo descifrar|clave|auth/i);
  assert.equal(vaultA.decryptText(newCipher), 'despues-de-rotar');

  // A verified re-encryption migration can retire the previous version atomically.
  const provider2 = memoryProvider();
  const migrating = new Vault('', { keyProvider: provider2, profileId: 'migration' });
  const oldCipher = migrating.encryptText('old-secret');
  let migratedCipher = '';
  const migration = await migrating.rotateKey({ reencrypt: async vault => { migratedCipher = vault.encryptText('old-secret'); } });
  assert.equal(migration.activeVersion, 2);
  assert.deepEqual(migration.retiredVersions, [1]);
  assert.match(migratedCipher, /^v2:2:/);
  assert.equal(migrating.decryptText(migratedCipher), 'old-secret');
  assert.throws(() => migrating.decryptText(oldCipher));
});

test('encrypted secret detection and offline verification include Telegram token and verified UID', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'spot-vault-profiles-'));
  try {
    const empty = new Store(':memory:');
    assert.equal(hasEncryptedSecrets(empty), false);
    empty.set(TELEGRAM_SETTINGS_KEY, {
      stepPercent: 3, revision: randomUUID(), levelsId: randomUUID(),
      destination: new Vault(join(dir, 'telegram-only')).encryptText('{}'),
    });
    assert.equal(hasEncryptedSecrets(empty), true);
    empty.close();

    const identityOnly = new Store(':memory:');
    migrateProfileIdentity(identityOnly);
    const identityAccount = personalAccountFor(identityOnly.db, 'real')!;
    identityOnly.db.prepare('UPDATE trading_accounts SET verified_uid_ciphertext=? WHERE account_id=?').run('sealed-uid', identityAccount.accountId);
    assert.equal(hasEncryptedSecrets(identityOnly), true);
    identityOnly.close();

    const keyDir = join(dir, 'vault');
    const wrongKeyDir = join(dir, 'wrong-vault');
    const vault = new Vault(keyDir);
    const path = join(dir, 'spot.sqlite');
    const store = new Store(path);
    const token = '123456789:' + 'x'.repeat(35);
    const chatId = '-1001234';
    const uid = '9007199254740993';
    migrateProfileIdentity(store);
    store.set('credentials-real', vault.encrypt({ environment: 'real', apiKey: 'A'.repeat(32), apiSecret: 'B'.repeat(32) }));
    const account = personalAccountFor(store.db, 'real')!;
    store.db.prepare('UPDATE trading_accounts SET verified_uid_ciphertext=? WHERE account_id=?').run(vault.encryptText(uid), account.accountId);
    store.set(TELEGRAM_SETTINGS_KEY, {
      stepPercent: 3, revision: randomUUID(), levelsId: randomUUID(),
      destination: vault.encryptText(JSON.stringify({ token, chatId })),
    });
    store.set('telegram-pairing-challenge', {
      id: randomUUID(), destination: vault.encryptText(JSON.stringify({ token, chatId })),
      codeHash: '0'.repeat(64), expiresAt: Date.now() + 60_000, attempts: 0,
    });
    store.close();

    assert.equal(verifyEncryptedProfiles(path, keyDir), true);
    assert.throws(() => verifyEncryptedProfiles(path, wrongKeyDir));
    const report = verifyBackupCopy(path);
    assert.equal(report.ok, true);
    const serialized = JSON.stringify(report);
    assert.equal(serialized.includes(token), false);
    assert.equal(serialized.includes(uid), false);

    // A swapped encrypted destination from another profile/key fails verification.
    const otherDir = join(dir, 'other-vault');
    const otherVault = new Vault(otherDir);
    const tamperedStore = new Store(path);
    tamperedStore.set(TELEGRAM_SETTINGS_KEY, {
      stepPercent: 3, revision: randomUUID(), levelsId: randomUUID(),
      destination: otherVault.encryptText(JSON.stringify({ token, chatId })),
    });
    tamperedStore.close();
    assert.throws(() => verifyEncryptedProfiles(path, keyDir));
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test('diagnostics and audit values exclude sensitive bodies, cookies, tokens and signed URLs', () => {
  const payload = {
    body: { apiKey: 'body-key', nested: 'body-secret' },
    requestBody: { token: 'body-token' },
    cookies: 'spot_session=cookie-secret',
    headers: { authorization: 'Bearer header-secret', cookie: 'session=header-cookie' },
    token: 'telegram-token-secret',
    chatId: '-100987654321',
    uid: '9007199254740993',
    signedUrl: 'https://api.binance.com/api/v3/order?symbol=BTCUSDT&signature=signed-secret',
    url: 'https://api.telegram.org/bot123456789:telegram-path-secret/sendMessage?parse_mode=HTML',
    nested: { apiSecret: 'nested-secret', signature: 'nested-signature' },
  };
  const safe = JSON.stringify(safeLogValue(payload));
  for (const secret of [
    'body-key', 'body-secret', 'body-token', 'cookie-secret', 'header-secret', 'header-cookie',
    'telegram-token-secret', '-100987654321', '9007199254740993', 'signed-secret',
    'telegram-path-secret', 'nested-secret', 'nested-signature',
  ]) {
    assert.equal(safe.includes(secret), false, `leaked ${secret}`);
  }
  assert.equal(redactLogText('apiKey=abc&signature=def cookie=ghi').includes('abc'), false);
  assert.equal(redactLogText('https://api.binance.com/path?signature=xyz').includes('xyz'), false);
});
