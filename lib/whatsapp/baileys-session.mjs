// Sessão WhatsApp local (Baileys) — pareamento por QR dentro do próprio AttoCRM,
// sem servidor Evolution API separado.
//
// A sessão expõe a mesma superfície do cliente Evolution (createInstance,
// fetchQr, connectionState, configureWebhook, sendText, logout) para que o
// serviço consuma os dois modos sem ramificação nova. Os eventos do socket são
// normalizados para o formato do webhook canônico ({ event, instance, data }) e
// entregues a `onEvent`; no servidor esse callback encaminha para
// `whatsappService.handleWebhook`, reaproveitando o pipeline único de dedup,
// grupos ignorados, bot de triagem e limite de mensagens.
//
// Modo não-oficial (WhatsApp Web via Baileys): o escritório assume o risco de
// restrição da conta pelo WhatsApp. O AttoCRM não contorna CAPTCHA nem 2FA e não
// pratica ato processual por este canal.

import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import QRCode from 'qrcode';
import { numberToJid } from './evolution-client.mjs';

const SILENT_LOGGER = {
  level: 'silent',
  child() { return SILENT_LOGGER; },
  trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {}
};

// Baileys MessageStatus numérico → status textual do estado canônico.
const NUMERIC_MESSAGE_STATUS = { 0: 'pending', 1: 'sent', 2: 'delivered', 3: 'read', 4: 'played' };

export const LOCAL_INSTANCE_STATE_VALUES = ['open', 'connecting', 'close'];

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export function createBaileysSession({
  authDir,
  onEvent,
  loadBaileys,
  reconnectBaseMs = 2_500,
  reconnectMaxMs = 30_000
} = {}) {
  if (!authDir) throw new TypeError('Diretório de autenticação da sessão local é obrigatório.');
  if (onEvent && typeof onEvent !== 'function') throw new TypeError('onEvent deve ser uma função.');

  let socket = null;
  let instanceState = 'close';
  let currentQrString = '';
  let stopping = false;
  let startPromise = null;
  let reconnectAttempts = 0;
  let reconnectTimer = null;

  function emit(event, data) {
    try { onEvent?.({ event, instance: 'local', data }); } catch { /* observador nunca derruba o socket */ }
  }

  function setInstanceState(next) {
    if (!LOCAL_INSTANCE_STATE_VALUES.includes(next) || next === instanceState) return;
    instanceState = next;
    emit('connection.update', { state: next });
  }

  function clearReconnectTimer() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function detachSocket() {
    try { socket?.removeAllListeners?.(); } catch { /* socket já descartado */ }
    socket = null;
  }

  function scheduleReconnect() {
    if (stopping) return;
    clearReconnectTimer();
    detachSocket();
    reconnectAttempts += 1;
    const delay = Math.min(reconnectBaseMs * reconnectAttempts, reconnectMaxMs);
    setInstanceState('connecting');
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      start().catch(() => scheduleReconnect());
    }, delay);
    reconnectTimer.unref?.();
  }

  function handleConnectionUpdate(update = {}, disconnectReasons = {}) {
    if (typeof update.qr === 'string' && update.qr) {
      currentQrString = update.qr;
      if (instanceState !== 'open') setInstanceState('connecting');
    }
    if (update.connection === 'open') {
      clearReconnectTimer();
      currentQrString = '';
      reconnectAttempts = 0;
      setInstanceState('open');
      return;
    }
    if (update.connection === 'close') {
      const code = update.lastDisconnectError?.output?.statusCode ?? update.lastDisconnectError?.statusCode;
      const loggedOut = code === disconnectReasons.loggedOut || code === 401;
      if (stopping) { setInstanceState('close'); return; }
      if (loggedOut) {
        // Sessão invalidada pelo aparelho: descarta credenciais locais para que
        // o próximo connect gere um QR novo em vez de repetir a falha.
        clearReconnectTimer();
        detachSocket();
        currentQrString = '';
        setInstanceState('close');
        rm(authDir, { recursive: true, force: true }).catch(() => {});
        return;
      }
      scheduleReconnect();
      return;
    }
    if (update.connection === 'connecting' && instanceState !== 'open') {
      setInstanceState('connecting');
    }
  }

  async function resolveBaileys() {
    if (loadBaileys) return await loadBaileys();
    return await import('@whiskeysockets/baileys');
  }

  async function start() {
    if (socket) return;
    if (startPromise) return await startPromise;
    startPromise = (async () => {
      try {
        const baileys = await resolveBaileys();
        const makeWASocket = baileys.default || baileys.makeWASocket;
        const { useMultiFileAuthState, DisconnectReason, Browsers } = baileys;
        if (typeof makeWASocket !== 'function' || typeof useMultiFileAuthState !== 'function') {
          throw Object.assign(new Error('Módulo Baileys indisponível no runtime local.'), { statusCode: 502 });
        }
        await mkdir(authDir, { recursive: true });
        const { state: authState, saveCreds } = await useMultiFileAuthState(authDir);
        const browser = typeof Browsers?.ubuntu === 'function' ? Browsers.ubuntu('Chrome') : ['Ubuntu', 'Chrome', '120.0'];
        const sock = makeWASocket({
          auth: authState,
          browser,
          logger: SILENT_LOGGER,
          markOnlineOnConnect: false,
          syncFullHistory: false
        });
        socket = sock;
        stopping = false;
        sock.ev.on('creds.update', saveCreds);
        sock.ev.on('connection.update', update => handleConnectionUpdate(update || {}, DisconnectReason || {}));
        // Somente 'notify' (mensagens novas): 'append' carrega histórico offline
        // que não deve entrar como se tivesse acabado de chegar.
        sock.ev.on('messages.upsert', payload => {
          if (payload?.type !== 'notify') return;
          const messages = Array.isArray(payload.messages) ? payload.messages : [];
          if (messages.length) emit('messages.upsert', messages);
        });
        sock.ev.on('messages.update', updates => {
          const list = (Array.isArray(updates) ? updates : [])
            .map(item => {
              const status = NUMERIC_MESSAGE_STATUS[Number(item?.update?.status)];
              if (!status || !item?.key?.id) return null;
              return { key: item.key, update: { status } };
            })
            .filter(Boolean);
          if (list.length) emit('messages.update', list);
        });
      } finally {
        startPromise = null;
      }
    })();
    return await startPromise;
  }

  const session = {
    mode: 'local',

    async createInstance({ name } = {}) {
      const instanceName = String(name || 'attocrm-local');
      await start();
      const qrDataUrl = await session.fetchQr({ waitMs: 8_000 });
      return { instanceName, status: instanceState === 'open' ? 'open' : 'connecting', token: '', qrDataUrl };
    },

    async fetchQr({ waitMs = 0 } = {}) {
      if (instanceState === 'open') return '';
      if (!socket) await start().catch(() => null);
      const deadline = Date.now() + Math.max(0, Number(waitMs) || 0);
      while (!currentQrString && instanceState !== 'open' && Date.now() < deadline) {
        await sleep(200);
      }
      if (!currentQrString) return '';
      return await QRCode.toDataURL(currentQrString);
    },

    async connectionState() {
      return instanceState;
    },

    // Eventos chegam pelo próprio socket; o webhook HTTP não existe neste modo.
    async configureWebhook() {
      return {};
    },

    async sendText({ number = '', text = '' } = {}) {
      if (!socket || instanceState !== 'open') {
        throw Object.assign(
          new Error('WhatsApp local não está conectado. Conecte pelo QR Code antes de enviar.'),
          { statusCode: 502 }
        );
      }
      return await socket.sendMessage(numberToJid(number), { text: String(text || '') });
    },

    async logout() {
      stopping = true;
      clearReconnectTimer();
      try { await socket?.logout?.(); } catch { /* desconexão local segue mesmo sem ack */ }
      detachSocket();
      currentQrString = '';
      reconnectAttempts = 0;
      await rm(authDir, { recursive: true, force: true }).catch(() => {});
      stopping = false;
      setInstanceState('close');
    }
  };

  return session;
}
