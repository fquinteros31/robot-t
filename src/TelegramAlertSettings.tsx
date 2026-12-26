import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  DEFAULT_TELEGRAM_STEP, MAX_TELEGRAM_STEP, MIN_TELEGRAM_STEP, type TelegramAlertSettings,
} from '../shared/telegram-alerts';
import { api } from './api';
import { Alert } from './ui-common';

const path = '/settings/telegram';

export function TelegramAlertSettingsCard() {
  const [settings, setSettings] = useState<TelegramAlertSettings>();
  const [token, setToken] = useState('');
  const [chatId, setChatId] = useState('');
  const [step, setStep] = useState(String(DEFAULT_TELEGRAM_STEP));
  const [busy, setBusy] = useState(true);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const applySettings = useCallback((saved: TelegramAlertSettings) => {
    setSettings(saved);
    setChatId(saved.chatId);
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
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const saved = await api<TelegramAlertSettings>(path, {
        stepPercent: Number(step), ...destination,
      }, 'PUT');
      applySettings(saved);
      setToken('');
      setNotice('Configuración guardada.');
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
    try {
      await api(path + '/test', destination);
      setNotice('Mensaje de prueba enviado.');
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const destination = { chatId: chatId.trim(), ...(token.trim() ? { token: token.trim() } : {}) };
  const dirty = Boolean(destination.token || destination.chatId !== settings?.chatId || Number(step) !== settings?.stepPercent);
  const canTest = /^-?[1-9]\d{0,18}$/.test(destination.chatId) && Boolean(settings?.configured || destination.token);
  return <section className="settings-card">
    <h2>Alertas de Telegram</h2>
    <p className="hint">Recibe avisos de compras, ventas, escalones de P/L y cambios de tramo en Binance Real. Se revisa Asegurar tramos y se comparte el escaneo de Saldos Spot sin tramos configurados.</p>
    {(error || settings?.error) && <Alert>{error || settings?.error}</Alert>}
    {notice && <p className="notice" role="status">{notice}</p>}
    {!settings && <button type="button" className="button secondary" disabled={busy} onClick={() => void load()}>
      {busy ? 'Cargando configuración…' : 'Volver a cargar'}
    </button>}
    {settings && <form onSubmit={save}>
      <fieldset disabled={busy}>
        <label className="field">Paso del P/L (%)<input type="number" min={MIN_TELEGRAM_STEP} max={MAX_TELEGRAM_STEP} step="0.01" required value={step} onChange={event => setStep(event.target.value)}/></label>
        <label className="field">Token del bot<input type="password" autoComplete="new-password" spellCheck={false}
          maxLength={121} required={!settings.configured} value={token} onChange={event => setToken(event.target.value)}
          placeholder={settings.configured ? 'Token guardado. Escribe uno nuevo para reemplazarlo.' : 'Token de BotFather'}/></label>
        <label className="field">Chat ID<input type="text" autoComplete="off" spellCheck={false} required
          maxLength={20} pattern="-?[1-9][0-9]{0,18}" value={chatId} onChange={event => setChatId(event.target.value)}/></label>
        <p className="hint">Inicia el chat con tu bot antes de enviar la prueba. Los avisos quedan activos al guardar el token y el Chat ID.</p>
        <div className="settings-actions">
          <button className="button primary" disabled={!dirty}>Guardar alertas</button>
          <button type="button" className="button secondary" disabled={!canTest} onClick={() => void test()}>Enviar mensaje de prueba</button>
        </div>
      </fieldset>
    </form>}
  </section>;
}
