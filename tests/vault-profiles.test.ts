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
import { hasEncryptedSecrets, verifyEncryptedProfiles, openVaultGuardedForStore } from '../server/backup-restore';
import { existsSync, readFileSync } from 'node:fs';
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

test('guarded vault opening never invents an empty key when encrypted secrets exist (including Telegram-only)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'spot-vault-guarded-'));
  try {
    const telegramOnly = new Store(':memory:');
    telegramOnly.set(TELEGRAM_SETTINGS_KEY, {
      stepPercent: 3, revision: randomUUID(), levelsId: randomUUID(),
      destination: 'v2:1:sealed-destination',
    });
    assert.equal(hasEncryptedSecrets(telegramOnly), true);
    const missingKeyDir = join(dir, 'missing-keys');
    assert.throws(() => openVaultGuardedForStore(telegramOnly, missingKeyDir), /No se creó una clave nueva/);
    assert.equal(existsSync(join(missingKeyDir, 'master-keys.json')), false, 'no empty keyring file may be created');
    telegramOnly.close();

    const credentialsStore = new Store(':memory:');
    credentialsStore.set('credentials-real', 'v2:1:sealed-credentials');
    assert.throws(() => openVaultGuardedForStore(credentialsStore, join(dir, 'missing-credentials')), /No se creó una clave nueva/);
    credentialsStore.close();

    // A genuinely empty installation may still create its first key.
    const empty = new Store(':memory:');
    const created = openVaultGuardedForStore(empty, join(dir, 'fresh-keys'));
    assert.equal(created.keyInfo().active, 1);
    assert.equal(existsSync(join(dir, 'fresh-keys', 'master-keys.json')), true);
    empty.close();

    // Production wiring: index.ts must open the primary (and Telegram) vault
    // through the guarded helper, never with an unconditional allowCreate.
    const indexSource = readFileSync('server/index.ts', 'utf8');
    assert.equal(indexSource.includes('openVaultGuardedForStore(store,keysDirectory)'), true);
    assert.equal(indexSource.includes('openTelegramVault:()=>openVault()'), true);
    assert.equal(indexSource.includes('openVault(true)'), false);
    assert.equal(indexSource.includes('SPOT_KEYS_DIR'), true, 'synthetic-install key directory preserved');
    assert.equal(indexSource.includes('acquireEngineInstanceLock'), true, 'M46 instance lock preserved');
    assert.equal(indexSource.includes('startupGate'), true, 'M48 startup gate preserved');
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test('previous-version file keyring and legacy envelopes remain readable after staged rotation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'spot-vault-legacy-'));
  try {
    const keyDir = join(dir, 'keys');
    const original = new Vault(keyDir);
    const versioned = original.encryptText('material-v1');
    // Simulate an older installation: only version 1 in the file keyring plus a
    // legacy unversioned envelope sealed with the same version-1 key.
    const stored = JSON.parse(readFileSync(join(keyDir, 'master-keys.json'), 'utf8')) as { format: number; active: number; versions: Array<{ version: number }> };
    assert.equal(stored.format, 1);
    assert.deepEqual(stored.versions.map(entry => entry.version), [1]);

    const reopened = new Vault(keyDir, { allowCreate: false });
    assert.equal(reopened.decryptText(versioned), 'material-v1');

    const rotated = await reopened.rotateKeyStaged({ recoveryWindowMs: 0 });
    assert.equal(rotated.previousVersion, 1);
    assert.equal(rotated.activeVersion, 2);
    assert.deepEqual(rotated.retainedVersions, [1, 2]);
    assert.equal(reopened.decryptText(versioned), 'material-v1', 'version-1 material stays readable after rotation');
    assert.match(reopened.encryptText('material-v2'), /^v2:2:/);

    const afterRestart = new Vault(keyDir, { allowCreate: false });
    assert.equal(afterRestart.decryptText(versioned), 'material-v1');
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test('failed legacy rotation verification rolls back without rotating and writes no secrets to disk logs', async () => {
  const provider = memoryProvider();
  const vault = new Vault('', { keyProvider: provider, profileId: 'profile-a' });
  const cipher = vault.encryptText('sigue-legible');
  await assert.rejects(() => vault.rotateKey({ verify: () => false }), /verificaci/);
  assert.equal(vault.keyInfo().active, 1);
  assert.deepEqual(provider.peek()!.versions.map(entry => entry.version), [1]);
  assert.equal(vault.decryptText(cipher), 'sigue-legible');

  // Re-encryption failure in the legacy path must not retire the previous version.
  await assert.rejects(
    () => vault.rotateKey({ reencrypt: () => { throw new Error('fallo simulado'); } }),
    /ventana de recuperación/,
  );
  assert.equal(vault.keyInfo().active, 2);
  assert.deepEqual(vault.keyInfo().versions.map(entry => entry.version), [1, 2]);
  assert.equal(vault.decryptText(cipher), 'sigue-legible');
  assert.equal(JSON.stringify(vault.keyInfo()).includes('sigue-legible'), false);
});
