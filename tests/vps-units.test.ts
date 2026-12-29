import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

async function text(path: string): Promise<string> { return readFile(path, 'utf8'); }

const envKeys = (path: string, source: string): string[] =>
  source.split(/\r?\n/).filter(line => /^[A-Z_]+=/.test(line)).map(line => line.split('=')[0]);

test('M46 rehearsal units split web and engine users, env files and data dirs', async () => {
  const [webUnit, engineUnit, monolith, webEnvPath, engineEnvPath] = await Promise.all([
    text('deploy/vps/robot-t-web.service'),
    text('deploy/vps/robot-t-engine.service'),
    text('deploy/vps/robot-t.service'),
    text('deploy/vps/web.env.example'),
    text('deploy/vps/engine.env.example'),
  ]);
  // Production default is untouched: monolith, its own user and panel.env.
  assert.match(monolith, /^User=robot-t$/m);
  assert.match(monolith, /EnvironmentFile=\/etc\/robot-t\/panel\.env/);
  assert.doesNotMatch(monolith, /robot-t-web|robot-t-engine/);

  // Web rehearsal role: own user, only its env file, manual (no [Install]).
  assert.match(webUnit, /^User=robot-t-web$/m);
  assert.match(webUnit, /EnvironmentFile=\/etc\/robot-t\/web\.env/);
  assert.doesNotMatch(webUnit, /^EnvironmentFile=.*(?:panel\.env|engine\.env)$/m);
  assert.doesNotMatch(webUnit, /^LoadCredential=google-secret:\/etc\/robot-t\/panel\.env$/m);
  assert.match(webUnit, /server\/index\.ts/);
  assert.match(webUnit, /^Conflicts=robot-t\.service$/m);
  assert.doesNotMatch(webUnit, /WantedBy=/);
  assert.match(webUnit, /StateDirectory=robot-t-web/);

  // Engine rehearsal role: own user, only its env file, private worker entry.
  assert.match(engineUnit, /^User=robot-t-engine$/m);
  assert.match(engineUnit, /EnvironmentFile=\/etc\/robot-t\/engine\.env/);
  assert.doesNotMatch(engineUnit, /^EnvironmentFile=.*(?:panel\.env|web\.env)$/m);
  assert.doesNotMatch(engineUnit, /^LoadCredential=/m);
  assert.match(engineUnit, /server\/engine-worker\.ts/);
  assert.match(engineUnit, /^Conflicts=robot-t\.service$/m);
  assert.doesNotMatch(engineUnit, /WantedBy=/);
  assert.match(engineUnit, /StateDirectory=robot-t-engine/);
  assert.match(engineUnit, /ReadWritePaths=\/var\/lib\/robot-t-engine/);

  // Environment templates are disjoint by role (channel secret + mode are
  // the only shared keys): the web never sees scope/data of the engine and
  // the engine never sees panel/Google configuration.
  const webKeys = envKeys(webEnvPath, webEnvPath);
  const engineKeys = envKeys(engineEnvPath, engineEnvPath);
  for (const forbidden of ['SPOT_OWNER_EMAIL', 'SPOT_GOOGLE_CLIENT_ID', 'SPOT_PUBLIC_ORIGIN', 'SPOT_GOOGLE_REDIRECT_URI']) {
    assert.ok(!engineKeys.includes(forbidden), `engine env must not carry ${forbidden}`);
  }
  assert.ok(engineKeys.includes('SPOT_ENGINE_DATA_DIR'), 'engine env carries only its own data dir');
  for (const forbidden of ['SPOT_ENGINE_SCOPE_JSON', 'SPOT_ENGINE_DATA_DIR']) {
    assert.ok(!webKeys.includes(forbidden), `web env must not carry ${forbidden}`);
  }
  assert.ok(webKeys.includes('SPOT_GOOGLE_CLIENT_ID') && webKeys.includes('SPOT_ENGINE_CHANNEL_SECRET'));
  assert.ok(engineKeys.includes('SPOT_ENGINE_CHANNEL_SECRET') && engineKeys.includes('SPOT_ENGINE_SCOPE_JSON'));
  assert.ok(webKeys.includes('SPOT_ENGINE_INSTANCE_LOCK_PATH') && engineKeys.includes('SPOT_ENGINE_INSTANCE_LOCK_PATH'));
});

test('M46 install creates role users/dirs and per-role env files; release drains every unit and cleans old versions', async () => {
  const [install, release] = await Promise.all([text('deploy/vps/install.sh'), text('deploy/vps/release.sh')]);
  assert.match(install, /robot-t-web robot-t-engine/);
  assert.match(install, /\/var\/lib\/robot-t-web/);
  assert.match(install, /\/var\/lib\/robot-t-engine/);
  assert.match(install, /cp deploy\/vps\/web\.env\.example \/etc\/robot-t\/web\.env/);
  assert.match(install, /cp deploy\/vps\/engine\.env\.example \/etc\/robot-t\/engine\.env/);
  assert.match(install, /chmod 0640 \/etc\/robot-t\/web\.env \/etc\/robot-t\/engine\.env/);
  // The generic unit install also picks up the new rehearsal units.
  assert.match(install, /deploy\/vps\/\*\.service/);

  assert.match(release, /for unit in robot-t\.service robot-t-web\.service robot-t-engine\.service/);
  assert.match(release, /Detén y drena/);
  assert.match(release, /current_target=\$\(readlink -f "\$base\/current"\)/);
  assert.match(release, /rm -rf -- "\$resolved"/);
  assert.match(release, /rollback\.sh/);
});

test('M46 rollback only swaps after drain, ownership, compatibility and order checks pass', async () => {
  const rollback = await text('deploy/vps/rollback.sh');
  assert.match(rollback, /robot-t-web\.service robot-t-engine\.service/);
  assert.match(rollback, /inspectEngineInstanceLock/);
  assert.match(rollback, /engine_command_operations/);
  assert.match(rollback, /CURRENT_ROBOT_CONFIG_VERSION/);
  assert.match(rollback, /entradas enviadas sin recibo acreditado|sin resultado acreditado/);
  assert.match(rollback, /Conservar las entradas pausadas y escalar/);
  assert.match(rollback, /process\.exit\(3\)/);
  // The swap is the last step after the read-only verification block.
  assert.ok(rollback.indexOf('ln -s') > rollback.indexOf('process.exit(3)'), 'swap happens only after checks');
  assert.match(rollback, /DatabaseSync\(dbPath, \{ readOnly: true \}\)/);
});

test('M46 single ownership is acquired before opening the runtime in worker, service and index', async () => {
  const [worker, service, index] = await Promise.all([
    text('server/engine-worker.ts'), text('server/service.ts'), text('server/index.ts'),
  ]);
  assert.ok(worker.indexOf('acquireEngineInstanceLock') < worker.indexOf('new Store'), 'engine-worker locks before the store');
  assert.ok(worker.indexOf('acquireEngineInstanceLock') < worker.indexOf('runtime.start()'), 'engine-worker locks before timers');
  assert.ok(service.indexOf('instanceLock?.assertOwned()') < service.indexOf('host.start()'), 'service asserts before profiles start');
  assert.ok(service.indexOf('host?.close()') < service.indexOf('instanceLock?.release()'), 'service releases lock only after closing contexts');
  assert.ok(index.indexOf('acquireEngineInstanceLock') < index.indexOf('startService({'), 'index locks before startService');
  assert.ok(index.indexOf('accountIdsForProfile') > index.indexOf('acquireEngineInstanceLock') - 400, 'index binds verified account claims');
});
