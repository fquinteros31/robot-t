// Pure helpers for M28: Configuración summary, key-replacement steps,
// session vs. temporary robot permission, and Telegram destination masking.
// No React, network or storage here so the rules can be unit-tested.

export const REPLACEMENT_STEPS = ['Comprobar cuenta', 'Revisar cambios', 'Confirmar'] as const;

/** Mask a chat identifier keeping only the last four characters (mirrors the server mask). */
export function maskChatLabel(value?: string | null): string {
  const text = (value ?? '').trim();
  if (!text) return '';
  if (text.includes('•')) return text;
  return `••••${text.length > 4 ? text.slice(-4) : text.slice(-1)}`;
}

export function telegramChatLabel(settings?: { chatId?: string; chatLabel?: string } | null): string {
  return maskChatLabel(settings?.chatLabel || settings?.chatId || '');
}

/** Mask long digit runs (e.g. a full Binance UID) in an account label, keeping the last four. */
export function maskAccountLabel(value?: string | null): string {
  const text = (value ?? '').trim();
  if (!text) return '';
  return text.replace(/\d{7,}/g, run => `••••${run.slice(-4)}`);
}

export type TelegramTestFailure = 'unconfirmed' | 'rejected' | 'rate-limited' | 'failed';

/** Classify a failed Telegram test by the server message, without exposing tokens or chats. */
export function classifyTelegramTestFailure(message?: string | null): TelegramTestFailure {
  const text = (message ?? '').toLowerCase();
  if (/no confirm|unconfirmed|sin confirmar/.test(text)) return 'unconfirmed';
  if (/limitó|limit|rate-limited|429/.test(text)) return 'rate-limited';
  if (/rechazó|rechaz|rejected|403/.test(text)) return 'rejected';
  return 'failed';
}

export interface TelegramLastOutcome {
  kind?: string;
  status?: string;
  reason?: string;
}

/** Distinct, user-facing label for the last Telegram delivery outcome (M28 point 4). */
export function telegramLastOutcomeLabel(last?: TelegramLastOutcome | null): string {
  if (!last) return 'Todavía no hay resultados de entregas registrados.';
  if (last.status === 'uncertain' || last.reason === 'unconfirmed') {
    return 'Enviado sin confirmar: Telegram no confirmó la entrega; revisa el chat antes de reenviar.';
  }
  if (last.reason === 'rate-limited') {
    return 'Telegram limitó el envío; se reintentará tras la espera indicada.';
  }
  if (last.reason === 'rejected' || (last.status === 'temporary-error' && last.reason === 'rejected')) {
    return 'Telegram rechazó el último mensaje; se reintentará tras la espera.';
  }
  if (last.status === 'confirmed') {
    return last.kind === 'test'
      ? 'Prueba enviada y confirmada por Telegram.'
      : 'Telegram confirmó la entrega.';
  }
  if (last.status === 'skipped') return 'Aviso omitido: la posición ya no se vigila; el aviso no se envió.';
  if (last.status === 'temporary-error') return 'Error temporal al enviar; se reintentará tras la espera.';
  return 'Sin confirmar.';
}

export type SessionKind = 'trusted-device' | 'temporary-remote' | 'local';

export function sessionKind(remote: boolean, remembered?: boolean): SessionKind {
  if (!remote) return 'local';
  return remembered ? 'trusted-device' : 'temporary-remote';
}

/** Session validity — a concept distinct from the temporary robot permission below. */
export function sessionValidityText(remote: boolean, remembered?: boolean): string {
  const kind = sessionKind(remote, remembered);
  if (kind === 'trusted-device') {
    return 'Vigencia de la sesión: se renueva al usar este dispositivo de confianza; tras 180 días sin renovarla deberás iniciar sesión de nuevo.';
  }
  if (kind === 'temporary-remote') {
    return 'Vigencia de la sesión: temporal en este equipo; no se renueva automáticamente. Cierra sesión para olvidarla.';
  }
  return 'Vigencia de la sesión: sesión local de este equipo; no depende de un dispositivo de confianza remoto.';
}

export function sessionTypeLabel(remote: boolean, remembered?: boolean): string {
  const kind = sessionKind(remote, remembered);
  if (kind === 'trusted-device') return 'Dispositivo de confianza';
  if (kind === 'temporary-remote') return 'Sesión temporal';
  return 'Acceso local';
}

/** Temporary operations permission granted by a passkey — distinct from session validity. */
export function robotPermissionText(unlockUntil: number, now: number): string {
  if (unlockUntil > now) {
    return `Permiso temporal de operaciones activo: ${Math.ceil((unlockUntil - now) / 60_000)} min restantes. Es distinto de la vigencia de la sesión.`;
  }
  return 'Permiso temporal de operaciones: sin permiso activo. Al confirmar una acción con tu llave de acceso se activará por 1 hora en esta sesión. Es distinto de la vigencia de la sesión.';
}

export interface SettingsSummaryConnection {
  environment: string;
  configured?: boolean;
  linked?: boolean;
  accountLabel?: string;
}

export interface SettingsSummaryProfile {
  environment: string;
  configured?: boolean;
  selectionVersion?: string | null;
}

export interface SettingsSummaryRow {
  label: string;
  value: string;
}

const envLabel: Record<string, string> = {
  demo: 'Prueba local',
  testnet: 'Binance Testnet',
  real: 'Binance Real',
};

/**
 * Initial Configuración summary (M28 point 1): profile, session type,
 * emergency-pause status and Binance connections. Connection labels are
 * masked client-side as a defence in depth.
 */
export function buildSettingsSummaryRows(input: {
  profileName?: string;
  email?: string;
  remote: boolean;
  remembered?: boolean;
  emergencyPaused?: boolean;
  connections?: SettingsSummaryConnection[];
  profiles?: SettingsSummaryProfile[];
}): SettingsSummaryRow[] {
  const rows: SettingsSummaryRow[] = [
    { label: 'Perfil', value: input.profileName?.trim() ? input.profileName.trim() : 'Personal' },
  ];
  if (input.email?.trim()) rows.push({ label: 'Correo', value: input.email.trim() });
  rows.push({ label: 'Tipo de sesión', value: sessionTypeLabel(input.remote, input.remembered) });
  rows.push({
    label: 'Pausa de emergencia',
    value: input.emergencyPaused === undefined
      ? 'Sin confirmar'
      : input.emergencyPaused ? 'Entradas nuevas pausadas' : 'Entradas nuevas habilitadas',
  });
  const byEnv = new Map<string, SettingsSummaryConnection>();
  for (const profile of input.profiles ?? []) {
    byEnv.set(profile.environment, { environment: profile.environment, configured: !!profile.configured });
  }
  for (const connection of input.connections ?? []) {
    const previous = byEnv.get(connection.environment);
    byEnv.set(connection.environment, {
      ...previous,
      ...connection,
      // A linked-but-not-configured account still counts as a known connection.
      configured: connection.configured ?? previous?.configured ?? connection.linked ?? false,
    });
  }
  const parts: string[] = [];
  for (const env of ['testnet', 'real']) {
    const connection = byEnv.get(env);
    const name = envLabel[env] ?? env;
    if (!connection) {
      parts.push(`${name}: sin configurar`);
    } else if (connection.configured) {
      const label = maskAccountLabel(connection.accountLabel);
      parts.push(label ? `${name}: activa · ${label}` : `${name}: activa`);
    } else if (connection.linked) {
      const label = maskAccountLabel(connection.accountLabel);
      parts.push(label ? `${name}: vinculada, clave por reconectar · ${label}` : `${name}: vinculada, clave por reconectar`);
    } else {
      parts.push(`${name}: sin configurar`);
    }
  }
  rows.push({ label: 'Conexiones Binance', value: parts.join(' · ') });
  return rows;
}

export interface SettingsNavLink {
  href: string;
  label: string;
}

/**
 * Anchors shown in the Configuración nav. Only sections that will actually
 * be rendered get a link: invitations exist only for profiles that can invite
 * (owner); a guest never sees a dead invitations link (M28 point 1).
 */
export function settingsNavLinks(canInvite: boolean): SettingsNavLink[] {
  const links: SettingsNavLink[] = [
    { href: '#summary', label: 'Resumen' },
    { href: '#security', label: 'Llaves de acceso' },
    { href: '#connections', label: 'Binance' },
    { href: '#emergency', label: 'Pausa de emergencia' },
    { href: '#stop-profiles', label: 'Tramos' },
    { href: '#telegram', label: 'Telegram' },
  ];
  if (canInvite) links.splice(2, 0, { href: '#invitations', label: 'Invitaciones' });
  links.push({ href: '#status-and-backups', label: 'Estado y copias' });
  return links;
}

export interface ReplacementProposalSnapshot {
  proposalId: string;
  expiresAt: string;
  environment: string;
  intent?: string;
  activeBots?: boolean;
  selectionVersion?: string | null;
}

export type ProposalInvalidation = 'expired' | 'pending-work' | 'changed';

/**
 * A prepared proposal must be withdrawn when it expires, when pending work
 * appears/changes after preparation (except the recovery intent), or when
 * the account selection that produced it changes (M28 point 2).
 */
export function proposalInvalidationReason(
  proposal: ReplacementProposalSnapshot | null,
  current: { activeBots?: boolean; selectionVersion?: string | null },
  now: number,
): ProposalInvalidation | null {
  if (!proposal) return null;
  const expires = Date.parse(proposal.expiresAt);
  if (!Number.isNaN(expires) && expires <= now) return 'expired';
  if (proposal.intent !== 'recover' && current.activeBots && !proposal.activeBots) return 'pending-work';
  if (proposal.selectionVersion && current.selectionVersion && current.selectionVersion !== proposal.selectionVersion) {
    return 'changed';
  }
  return null;
}

/** Current replacement step index (0-based) for the «Comprobar → Revisar → Confirmar» stepper. */
export function replacementStepIndex(input: {
  replacing: boolean;
  proposal: ReplacementProposalSnapshot | null;
  now: number;
}): number {
  if (input.proposal && proposalInvalidationReason(input.proposal, {}, input.now) !== 'expired') return 1;
  return 0;
}
