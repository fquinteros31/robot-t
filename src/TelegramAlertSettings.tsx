import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  DEFAULT_TELEGRAM_STEP, MAX_TELEGRAM_STEP, MIN_TELEGRAM_STEP, type TelegramAlertOutcomeKind, type TelegramAlertOutcomeStatus, type TelegramAlertSettings,
} from '../shared/telegram-alerts';
import { api, getClientSession } from './api';
import {
  classifyTelegramTestFailure, maskChatLabel, telegramChatLabel, telegramLastOutcomeLabel,
} from './settings-access';
import { Alert } from './ui-common';

const path = '/settings/telegram';

const outcomeLabels: Record<TelegramAlertOutcomeStatus, string> = {
  confirmed: 'Confirmado',
  uncertain: 'Enviado sin confirmar',
  skipped: 'Omitido',
  'temporary-error': 'Error temporal',
};
const kindLabels: Record<TelegramAlertOutcomeKind, string> = {
  trade: 'aviso de compra/venta',
  level: 'aviso de nivel o tramo',
  test: 'mensaje de prueba',
  health: 'salud de la conexión',
};
const reasonLabels: Record<string, string> = {
  ok: 'Telegram confirmó la entrega.',
  unconfirmed: 'Telegram no confirmó el envío; revisa el chat antes de reenviar a mano.',
  rejected: 'Telegram rechazó el mensaje; se reintentará tras la espera.',
  'rate-limited': 'Telegram limitó el envío; se reintentará tras la espera indicada.',
  'not-monitored': 'La posición ya no se vigila; el aviso no se envió.',
};

export function TelegramAlertSettingsCard() {
  const [settings, setSettings] = useState<TelegramAlertSettings>();
  const [token, setToken] = useState('');
  const [chatId, setChatId] = useState('');
  const [step, setStep] = useState(String(DEFAULT_TELEGRAM_STEP));
  const [busy, setBusy] = useState(true);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const mode=getClientSession().mode;
  const remote=mode==='vps'||mode==='local-google';
  const [pairing,setPairing]=useState<{pairingId:string;chatLabel:string}>();
  const [code,setCode]=useState('');
  const [deleting, setDeleting] = useState(false);

  const applySettings = useCallback((saved: TelegramAlertSettings) => {
    setSettings(saved);
    // The summary never shows the full chat: keep only the masked label.
    setChatId(telegramChatLabel(saved));
    setStep(String(saved.stepPercent));
  }, []);

  const load = useCallback(async (signal?: AbortSignal) => {
    setBusy(true);
    setError('');
    try {
      const saved = await api<TelegramAlertSettings>(path);
      if (!signal?.aborted) applySettings(saved);
    } catch (failure) {
      if (!signal?.aborted) setError((failure as Error).message);
    } finally {
      if (!signal?.aborted) setBusy(false);
    }
  }, [applySettings]);

  useEffect(() => {
    const controller = new AbortController();
    // Entering Configuración only reads settings (GET); it never sends a test.
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  // Token, typed chat and pairing code are sensitive: clear them on unmount
  // or profile change so they never linger in another profile's page.
  useEffect(() => {
    const clear = () => { setToken(''); setChatId(''); setCode(''); setPairing(undefined); };
    window.addEventListener('spot-profile-changed', clear);
    return () => { window.removeEventListener('spot-profile-changed', clear); clear(); };
  }, []);

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setNotice('');
    setError('');
    try {
      if(remote&&!pairing){
        const pending=await api<{pairingId:string;chatLabel:string}>(path+'/pair',destination);
        setPairing(pending);
        setToken('');
        setChatId('');
        setCode('');
        return;
      }
      const saved = pairing
        ? await api<TelegramAlertSettings>(path+'/pair/confirm',{pairingId:pairing.pairingId,code,stepPercent:Number(step)})
        : await api<TelegramAlertSettings>(path, {
        stepPercent: Number(step), ...destination,
      }, 'PUT');
      applySettings(saved);
      setToken('');
      setPairing(undefined);
      setCode('');
      setNotice('Alertas activadas para tu perfil.');
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function test() {
    setBusy(true);
    setNotice('');
    setError('');
    const wasConfigured = !!settings?.configured;
    try {
      await api(path + '/test', settings?.configured?{}:destination);
      setNotice('Prueba enviada y confirmada por Telegram.');
      clearSensitiveAfterTest();
      // Refresh the delivery report (read-only GET) so the last test outcome
      // is classified in the summary; this does not send another test. Only
      // for a saved destination, so typed local fields are not discarded.
      if (wasConfigured) await load();
    } catch (failure) {
      const message = (failure as Error).message;
      const kind = classifyTelegramTestFailure(message);
      const classified = kind === 'unconfirmed'
        ? 'Prueba enviada sin confirmar: Telegram no confirmó el envío. Revisa el chat antes de volver a enviar.'
        : kind === 'rejected'
          ? 'Prueba rechazada por Telegram. Revisa el token, el Chat ID y el acceso del bot al chat.'
          : kind === 'rate-limited'
            ? 'Prueba limitada por Telegram temporalmente; espera un momento antes de reintentar.'
            : `La prueba falló sin confirmar: ${message}`;
      clearSensitiveAfterTest();
      if (wasConfigured) await load();
      setError(classified);
    } finally {
      setBusy(false);
    }
  }

  function clearSensitiveAfterTest() {
    // A sent test keeps the saved destination; typed secrets are not retained.
    setToken('');
  }

  async function remove() {
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const saved = await api<TelegramAlertSettings>(path, undefined, 'DELETE');
      applySettings(saved);
      setToken('');
      setDeleting(false);
      setNotice('Configuración de Telegram eliminada. Ya puedes agregar una nueva.');
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const destination = { chatId: chatId.trim(), ...(token.trim() ? { token: token.trim() } : {}) };
  const dirty = Boolean(destination.token || destination.chatId !== settings?.chatId || Number(step) !== settings?.stepPercent);
  const canTest = /^-?[1-9]\d{0,18}$/.test(destination.chatId) && Boolean(settings?.configured || destination.token);
  return <section className="settings-card" aria-label="Alertas de Telegram">
    <h2>Alertas de Telegram</h2>
    <p className="hint">Recibe avisos de compras, ventas, ganancias y pérdidas, y cambios de tramo de tu cuenta Real.</p>
    <p className="hint"><strong>Conexión a Binance · Real y Testnet</strong><br/>
      Al vincular Telegram recibirás avisos de acceso, bloqueos, límites y errores de órdenes.
      Un corte de red se avisa tras dos comprobaciones fallidas y la recuperación tras dos correctas.
      Si Binance rechaza tu clave, el aviso puede incluir la IPv4 pública del servidor para que la verifiques.
      También recibirás la dirección anterior y la nueva cuando cambie la IPv4 de salida del equipo que ejecuta el robot.
    </p>
    {(error || settings?.error) && <Alert>{error || settings?.error}</Alert>}
    {notice && <p className="notice" role="status">{notice}</p>}
    {!settings && <button type="button" className="button secondary" disabled={busy} onClick={() => void load()}>
      {busy ? 'Cargando configuración…' : 'Volver a cargar'}
    </button>}
    {settings?.configured ? <>
      <div className="configured active-connection telegram-active" role="status" aria-label="Telegram activo">
        <strong className="active-badge">✓ Telegram activo</strong>
        <span>Destino vinculado <strong>{telegramChatLabel(settings)}</strong></span>
        <span>Bot <strong>Token ingresado (oculto)</strong></span>
        <span>Paso del P/L <strong>{settings.stepPercent}%</strong></span>
      </div>
      <p className="hint">Este destino está vinculado solo a tu perfil actual; cambiar de perfil no comparte este chat ni este bot.</p>
      <p className="hint">Ya hay una configuración de Telegram ingresada y activa. Para agregar una nueva, elimina primero la configuración actual.</p>
      {deleting ? <div className="inline-confirm"><span>¿Eliminar la configuración de Telegram?</span><button className="button danger" disabled={busy} onClick={() => void remove()}>Confirmar eliminación</button><button className="button secondary" disabled={busy} onClick={() => setDeleting(false)}>Volver</button></div>
        : <div className="settings-actions"><button type="button" className="button secondary" disabled={busy} onClick={() => void test()}>Enviar mensaje de prueba</button><button type="button" className="text-danger" disabled={busy} onClick={() => setDeleting(true)}>Eliminar configuración de Telegram</button></div>}
    </> : pairing ? <form onSubmit={save}>
      <fieldset disabled={busy}>
        <p className="hint">Enviamos un código al chat {maskChatLabel(pairing.chatLabel)}. Tienes 5 minutos para confirmar el destino de los avisos.</p>
        <label className="field">Código de Telegram<input autoComplete="one-time-code" inputMode="numeric" required pattern="[0-9]{6}" maxLength={6} value={code} onChange={event=>setCode(event.target.value)}/></label>
        <div className="settings-actions">
          <button className="button primary" disabled={code.length!==6}>Confirmar y activar alertas</button>
          <button type="button" className="button secondary" onClick={()=>{setPairing(undefined);setCode('');setError('');}}>Volver a ingresar el destino</button>
        </div>
      </fieldset>
    </form> : settings && <form onSubmit={save}>
      <fieldset disabled={busy}>
        <label className="field">Paso del P/L (%)<input type="number" min={MIN_TELEGRAM_STEP} max={MAX_TELEGRAM_STEP} step="0.01" required value={step} onChange={event => setStep(event.target.value)}/></label>
        <label className="field">Token del bot<input type="password" autoComplete="new-password" spellCheck={false}
          maxLength={121} required value={token} onChange={event => setToken(event.target.value)}
          placeholder="Token de BotFather"/></label>
        <label className="field">Chat ID<input type="text" autoComplete="off" spellCheck={false} required
          maxLength={20} pattern="-?[1-9][0-9]{0,18}" value={chatId} onChange={event => setChatId(event.target.value)}/></label>
        <p className="hint">Abre el chat con tu bot y pulsa Iniciar. {remote?'Te enviaremos un código para comprobar que el chat es tuyo.':'Guarda el token y el Chat ID para activar los avisos.'}</p>
        <div className="settings-actions">
          <button className="button primary" disabled={!dirty}>{remote?'Enviar código a Telegram':'Guardar alertas'}</button>
          {!remote&&<button type="button" className="button secondary" disabled={!canTest} onClick={() => void test()}>Enviar mensaje de prueba</button>}
        </div>
      </fieldset>
    </form>}
    {settings?.delivery && <div className="telegram-delivery-report" aria-label="Resultado de las entregas de Telegram">
      <p><strong>Destino:</strong> {settings.configured ? <>vinculado a tu perfil · {telegramChatLabel(settings)} (oculto)</> : 'sin vincular'} · <strong>Token:</strong> {settings.configured ? 'ingresado (oculto)' : 'sin ingresar'}</p>
      {settings.delivery.last ? <>
        <p><strong>Último resultado:</strong> {settings.delivery.last.kind === 'test' ? 'Prueba de Telegram: ' : ''}{telegramLastOutcomeLabel(settings.delivery.last)} ({outcomeLabels[settings.delivery.last.status]} · {kindLabels[settings.delivery.last.kind]}) · {new Date(settings.delivery.last.at).toLocaleString('es-CL', { timeZone: 'America/Santiago' })} Chile</p>
        <p className="hint">{reasonLabels[settings.delivery.last.reason] ?? settings.delivery.last.reason}</p>
      </> : <p className="hint">Todavía no hay resultados de entregas registrados.</p>}
      {settings.delivery.total > 0 && <>
        <p className="hint">Confirmados: {settings.delivery.counts.confirmed} · Enviados sin confirmar: {settings.delivery.counts.uncertain} · Omitidos: {settings.delivery.counts.skipped} · Errores temporales: {settings.delivery.counts['temporary-error']}</p>
        {settings.delivery.oldestAt && <p className="hint">Registro desde el {new Date(settings.delivery.oldestAt).toLocaleString('es-CL', { timeZone: 'America/Santiago' })} Chile ({settings.delivery.total} resultados guardados).</p>}
      </>}
    </div>}
  </section>;
}
