import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSettingsSummaryRows,
  classifyTelegramTestFailure,
  maskAccountLabel,
  maskChatLabel,
  proposalInvalidationReason,
  REPLACEMENT_STEPS,
  robotPermissionText,
  sessionValidityText,
  settingsNavLinks,
  telegramChatLabel,
  telegramLastOutcomeLabel,
} from '../src/settings-access';

test('M28 summary rows cover profile, session type, pause and masked connections', () => {
  const rows = buildSettingsSummaryRows({
    profileName: 'Personal',
    email: 'owner@example.test',
    remote: true,
    remembered: true,
    emergencyPaused: true,
    connections: [
      { environment: 'testnet', configured: true, accountLabel: 'Binance Testnet · UID 9007199254740993' },
    ],
    profiles: [
      { environment: 'testnet', configured: true },
      { environment: 'real', configured: false },
    ],
  });
  const byLabel = Object.fromEntries(rows.map(row => [row.label, row.value]));
  assert.equal(byLabel['Perfil'], 'Personal');
  assert.equal(byLabel['Correo'], 'owner@example.test');
  assert.equal(byLabel['Tipo de sesión'], 'Dispositivo de confianza');
  assert.equal(byLabel['Pausa de emergencia'], 'Entradas nuevas pausadas');
  assert.match(byLabel['Conexiones Binance'], /Binance Testnet: activa/);
  assert.match(byLabel['Conexiones Binance'], /Binance Real: sin configurar/);
  assert.equal(byLabel['Conexiones Binance'].includes('9007199254740993'), false, 'full UID never appears in the summary');
  assert.match(byLabel['Conexiones Binance'], /••••0993/);

  const local = buildSettingsSummaryRows({ remote: false, emergencyPaused: undefined });
  const localByLabel = Object.fromEntries(local.map(row => [row.label, row.value]));
  assert.equal(localByLabel['Tipo de sesión'], 'Acceso local');
  assert.equal(localByLabel['Pausa de emergencia'], 'Sin confirmar');
});

test('M28 session validity and temporary robot permission are distinct concepts', () => {
  assert.match(sessionValidityText(true, true), /dispositivo de confianza/);
  assert.match(sessionValidityText(true, true), /180 días/);
  assert.match(sessionValidityText(true, false), /temporal/);
  assert.match(sessionValidityText(false), /local/);
  const now = Date.parse('2026-12-27T12:00:00Z');
  assert.match(robotPermissionText(now + 25 * 60_000, now), /25 min restantes/);
  assert.match(robotPermissionText(now + 25 * 60_000, now), /distinto de la vigencia de la sesión/);
  assert.match(robotPermissionText(0, now), /sin permiso activo/);
  assert.match(robotPermissionText(0, now), /1 hora/);
});

test('M28 nav links hide dead sections: guests get no invitations link, owners do', () => {
  const guest = settingsNavLinks(false).map(link => link.href);
  assert.equal(guest.includes('#invitations'), false);
  for (const href of ['#connections', '#security', '#emergency', '#telegram', '#stop-profiles', '#status-and-backups']) {
    assert.ok(guest.includes(href), `${href} stays linked when rendered`);
  }
  const owner = settingsNavLinks(true).map(link => link.href);
  assert.ok(owner.includes('#invitations'));
  assert.deepEqual(REPLACEMENT_STEPS, ['Comprobar cuenta', 'Revisar cambios', 'Confirmar']);
});

test('M28 a prepared proposal is invalidated by expiry, pending work or selection change (not for recovery)', () => {
  const now = Date.parse('2026-12-27T12:00:00Z');
  const proposal = {
    proposalId: 'p1',
    expiresAt: new Date(now + 60_000).toISOString(),
    environment: 'testnet',
    intent: 'replace',
    activeBots: false,
    selectionVersion: 'sel-1',
  };
  assert.equal(proposalInvalidationReason(proposal, { activeBots: false, selectionVersion: 'sel-1' }, now), null);
  assert.equal(proposalInvalidationReason(proposal, { activeBots: true, selectionVersion: 'sel-1' }, now), 'pending-work');
  assert.equal(proposalInvalidationReason(proposal, { activeBots: false, selectionVersion: 'sel-2' }, now), 'changed');
  assert.equal(proposalInvalidationReason({ ...proposal, expiresAt: new Date(now - 1).toISOString() }, { activeBots: false }, now), 'expired');
  assert.equal(
    proposalInvalidationReason({ ...proposal, intent: 'recover' }, { activeBots: true, selectionVersion: 'sel-1' }, now),
    null,
    'recovery may proceed with pending work',
  );
  assert.equal(proposalInvalidationReason(null, { activeBots: true }, now), null);
});

test('M28 Telegram masking and outcome classification never expose the full chat', () => {
  assert.equal(maskChatLabel('-100123456789'), '••••6789');
  assert.equal(maskChatLabel('••••6789'), '••••6789');
  assert.equal(maskChatLabel(''), '');
  assert.equal(telegramChatLabel({ chatId: '12344321' }), '••••4321');
  assert.equal(telegramChatLabel({ chatId: '••••4321', chatLabel: '••••4321' }), '••••4321');
  assert.equal(maskAccountLabel('Binance Real · UID 9007199254740993'), 'Binance Real · UID ••••0993');

  assert.equal(classifyTelegramTestFailure('Telegram no confirmó el envío.'), 'unconfirmed');
  assert.equal(classifyTelegramTestFailure('Telegram rechazó el mensaje.'), 'rejected');
  assert.equal(classifyTelegramTestFailure('rate-limited'), 'rate-limited');
  assert.equal(classifyTelegramTestFailure('otro fallo'), 'failed');

  assert.match(telegramLastOutcomeLabel({ kind: 'test', status: 'confirmed', reason: 'ok' }), /Prueba enviada y confirmada/);
  assert.match(telegramLastOutcomeLabel({ kind: 'test', status: 'uncertain', reason: 'unconfirmed' }), /sin confirmar/);
  assert.match(telegramLastOutcomeLabel({ kind: 'trade', status: 'temporary-error', reason: 'rejected' }), /rechazó/);
  assert.match(telegramLastOutcomeLabel({ kind: 'trade', status: 'confirmed', reason: 'ok' }), /confirmó la entrega/);
  assert.match(telegramLastOutcomeLabel(undefined), /Todavía no hay/);
});
