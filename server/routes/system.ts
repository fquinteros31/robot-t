import type { Express } from 'express';
import { z } from 'zod';
import type { ActivationQueue } from '../activation-queue';
import type { Backups } from '../backups';
import { diagnostics } from '../diagnostics';
import type { publicIpReader } from '../public-ip';
import type { Runtime } from '../runtime';
import type { RuntimeHealth } from '../runtime-health';
import type { TelegramAlerts } from '../telegram-alerts';
import type { BackgroundGate } from '../trading-priority';
import { publicAdmissionState } from '../entry-pause';
import type { Store } from '../store';

export interface SystemRoutesDeps {
  readPublicIp: ReturnType<typeof publicIpReader>;
  backups: Backups;
  health: RuntimeHealth;
  activationQueue: ActivationQueue;
  telegram?: TelegramAlerts;
  runtime: Runtime;
  backgroundGate: BackgroundGate;
  store: Store;
}

export function registerSystemRoutes(app: Express, deps: SystemRoutesDeps) {
  const { readPublicIp, backups, health, activationQueue, telegram, runtime, backgroundGate, store } = deps;
  app.get('/api/public-ip', async (_req, res) => {
    try { res.json(await readPublicIp()); }
    catch { res.status(503).json({ error: 'No se pudo verificar la IP pública del servidor' }); }
  });
  app.get('/api/system', async (_req, res) => {
    const storage = await backups.status();
    const admission = publicAdmissionState(store);
    res.json({ storage, ...health.snapshot(), activationQueueFaulted: activationQueue.faulted, telegram: telegram?.deliveryReport(), priority: runtime.priority(), environment: runtime.environment,
      installation: { status: admission.installationBlocked ? 'blocked' : 'accredited', admitted: admission.admitted,
        ...(admission.installationBlocked && admission.installationReason ? { reason: admission.installationReason } : {}),
        ...(admission.installationBlocked && admission.installationAt ? { at: admission.installationAt } : {}),
        ...(admission.installationCheckedAt ? { checkedAt: admission.installationCheckedAt } : {}),
        policyPending: admission.policyPending,
        ...(admission.policyPending && admission.policyReason ? { policyReason: admission.policyReason } : {}),
        ...(admission.policyPending && admission.policyAt ? { policyAt: admission.policyAt } : {}) },
      stream: runtime.get().gateway.streamStatus, denied: runtime.deniedEnvironments(),
      server: { responding: true, time: new Date().toISOString() }, environments: health.environmentSnapshots(runtime, activationQueue.list()) });
  });
  app.post('/api/system/backup', (_req, res) => {
    if (backups.running) return res.status(409).json({ code: 'BACKUP_ALREADY_RUNNING', error: 'Hay una comprobación de respaldo en curso. Revisa el último resultado.' });
    if (!backgroundGate.allowed()) return res.status(409).json({ code: 'TRADING_PRIORITY', error: 'Hay una ejecución prioritaria. Intenta respaldar más tarde.' });
    void backups.run(true);
    res.status(202).json({ accepted: true });
  });
}

export function registerDiagnosticsRoutes(app: Express) {
  app.post('/api/diagnostics/client', (req, res) => { const entries = z.object({ entries: z.array(z.record(z.string(), z.unknown())).max(20) }).strict().parse(req.body).entries; for (const entry of entries) diagnostics.log('warn', 'CLIENT_DIAGNOSTIC', { source: 'browser', client: entry }); res.status(204).end(); });
}
