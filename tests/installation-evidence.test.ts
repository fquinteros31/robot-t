import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { evaluateProductionReadiness, parseProductionConfig, REQUIRED_PRODUCTION_ENV, type ProductionInstallationEvidence } from '../server/production-config';

const execFileAsync = promisify(execFile);
const PY = process.platform === 'win32' ? 'python' : 'python3';
const SCRIPT = join(process.cwd(), 'deploy', 'vps', 'installation-evidence.py');
const SENTINEL = 'sentinel-secret-value-that-must-not-leak';

async function runProducer(args: string[], extraEnv: Record<string, string> = {}) {
  try {
    const { stdout } = await execFileAsync(PY, [SCRIPT, ...args], {
      timeout: 60_000,
      env: { ...process.env, ...extraEnv },
    });
    return { code: 0, stdout };
  } catch (error) {
    const failed = error as { code?: number; stdout?: string };
    return { code: typeof failed.code === 'number' ? failed.code : 1, stdout: failed.stdout ?? '' };
  }
}

function exampleConfig() {
  return JSON.parse(readFileSync('config/production.example.json', 'utf8')) as Record<string, unknown>;
}

test('synthetic rehearsal evidence has the production format but is rejected by the production evaluator', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'installation-evidence-'));
  try {
    const config = exampleConfig();
    const configPath = join(directory, 'production.json');
    const outputPath = join(directory, 'installation-evidence.json');
    writeFileSync(configPath, JSON.stringify(config));
    const result = await runProducer(
      ['--synthetic', '--config', configPath, '--output', outputPath],
      {
        SPOT_GOOGLE_CLIENT_ID: SENTINEL,
        SPOT_GOOGLE_CLIENT_SECRET: SENTINEL,
        SPOT_VAULT_KEY_PROVIDER_TOKEN: SENTINEL,
        SPOT_CONTROL_TOKEN: SENTINEL,
      },
    );
    assert.equal(result.code, 0, result.stdout);
    const raw = readFileSync(outputPath, 'utf8');
    assert.ok(!raw.includes(SENTINEL), 'evidence must never contain secret values');
    assert.ok(!raw.includes(directory), 'evidence must not contain private filesystem paths');
    const evidence = JSON.parse(raw) as ProductionInstallationEvidence;
    for (const name of REQUIRED_PRODUCTION_ENV) assert.equal(evidence.env[name], 'present', name);
    assert.equal(evidence.provenance?.source, 'installation-verifier');
    assert.equal(evidence.provenance?.synthetic, true);
    assert.equal(evidence.provenance?.result, 'pass');
    assert.ok(evidence.tls && evidence.permissions?.users?.length && evidence.isolation && evidence.singleInstance && evidence.backupRestore);

    const report = evaluateProductionReadiness({ config: parseProductionConfig(config), evidence });
    assert.equal(report.ok, false, 'synthetic evidence must never accredit production');
    assert.equal(report.checks.length, 12);
    assert.ok(report.checks.some(check => check.name === 'provenance' && !check.ok), 'rejected for provenance');
    assert.ok(report.checks.filter(check => check.name !== 'provenance').every(check => check.ok),
      `all substantive readings pass: ${report.checks.filter(c => c.name !== 'provenance' && !c.ok).map(c => c.name).join(',')}`);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('real mode against a temporary install layout writes fail-closed evidence without touching the system', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'installation-evidence-real-'));
  try {
    const dataDir = join(directory, 'data');
    const logsDir = join(directory, 'logs');
    const backupsDir = join(dataDir, 'backups');
    mkdirSync(backupsDir, { recursive: true });
    mkdirSync(logsDir, { recursive: true });
    // A zero-byte SQLite file is a valid empty database: integrity_check passes.
    writeFileSync(join(backupsDir, 'spot-2026-01-01.sqlite'), '');
    const config = exampleConfig();
    config.directories = { data: dataDir, logs: logsDir };
    const configPath = join(directory, 'production.json');
    const outputPath = join(directory, 'installation-evidence.json');
    writeFileSync(configPath, JSON.stringify(config));

    const result = await runProducer(
      ['--config', configPath, '--output', outputPath, '--backup-dir', backupsDir],
      {
        SPOT_GOOGLE_CLIENT_ID: SENTINEL,
        SPOT_GOOGLE_CLIENT_SECRET: SENTINEL,
        SPOT_VAULT_KEY_PROVIDER_TOKEN: SENTINEL,
        SPOT_CONTROL_TOKEN: SENTINEL,
      },
    );
    // No TLS terminator, API listener or POSIX users exist in this sandbox:
    // the producer must fail closed (exit 1, result fail), never crash.
    assert.equal(result.code, 1, result.stdout);
    const raw = readFileSync(outputPath, 'utf8');
    assert.ok(!raw.includes(SENTINEL), 'no secret values in real-mode evidence either');
    assert.ok(!raw.includes(directory), 'no private paths in real-mode evidence');
    const evidence = JSON.parse(raw) as ProductionInstallationEvidence;
    assert.equal(evidence.provenance?.source, 'installation-verifier');
    assert.notEqual(evidence.provenance?.synthetic, true);
    assert.equal(evidence.provenance?.result, 'fail');
    assert.ok(evidence.tls && evidence.network && evidence.permissions && evidence.keyProvider && evidence.policy);
    assert.equal(evidence.backupRestore?.restorable, true, 'the integrity-checked local copy is recognized');
    assert.equal(evidence.policy?.maxOrderUsdt, 1000);
    if (process.platform !== 'win32') {
      assert.equal(statSync(outputPath).mode & 0o022, 0, 'evidence file is not group/world-writable');
      assert.equal(evidence.singleInstance?.lockHeld, false, 'POSIX lock slot probe reports the sandbox state honestly');
    } else {
      assert.equal(evidence.singleInstance?.lockHeld, false, 'non-POSIX lock probe fails closed');
    }

    const report = evaluateProductionReadiness({ config: parseProductionConfig(config), evidence });
    assert.equal(report.ok, false);
    assert.ok(report.checks.some(check => check.name === 'provenance' && !check.ok), 'fail result is not accreditable');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('installer ships the evidence producer and documents renewal by regeneration plus restart', async () => {
  const install = readFileSync('deploy/vps/install.sh', 'utf8');
  assert.match(install, /installation-evidence\.py/, 'install.sh points the operator at the producer');
  assert.match(install, /deploy\/vps\/\*\.py/, 'the producer is installed with the other .py components');
  const guide = readFileSync('docs/GUIA_VPS.md', 'utf8');
  assert.match(guide, /installation-evidence\.py/);
  assert.match(guide, /Renovación/, 'guide documents renewal');
  assert.match(guide, /reiniciar el servicio/, 'renewal is regenerate + restart (no periodic re-evaluation)');
  assert.match(guide, /--synthetic/, 'guide documents the rehearsal mode');
});
