// Serviço de negócio do WhatsApp — fonte única das conversas e mensagens.
//
// O backend é a autoridade: o webhook da Evolution API grava o estado canônico
// mesmo sem navegador aberto, e o bot de triagem responde somente por decisão
// do servidor. O frontend nunca fornece conteúdo enviado como autoridade.

import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
  normalizeWhatsAppNumber,
  jidToNumber,
  isGroupJid,
  extractMessageText,
  parseWebhookEvent
} from './evolution-client.mjs';

export const WHATSAPP_WEBHOOK_EVENTS = ['MESSAGES_UPSERT', 'MESSAGES_UPDATE', 'CONNECTION_UPDATE', 'QRCODE_UPDATED'];
export const WEBHOOK_SECRET_HEADER = 'x-atrium-webhook-secret';
export const BOT_REPLY_COOLDOWN_MS = 10 * 60 * 1000;

export const DEFAULT_BOT_GREETING = 'Olá! Recebemos a sua mensagem e a nossa equipe retornará em breve.';
export const DEFAULT_BOT_AWAY_MESSAGE = 'Estamos fora do horário de atendimento. Retornaremos no próximo dia útil.';

const MAX_TEXT_LENGTH = 4000;
const STATUS_VALUES = new Set(['pending', 'sent', 'delivered', 'read', 'played', 'received']);

function isoNow(now) {
  const value = typeof now === 'function' ? now() : new Date();
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

function uid(prefix) {
  return `${prefix}-${randomBytes(6).toString('hex')}`;
}

// Seg–Sáb dentro do horário configurado. Horário inválido assume atendimento.
export function isWithinBusinessHours(date, { start = '08:00', end = '18:00' } = {}) {
  const day = date.getDay();
  if (day === 0) return false;
  const [sh, sm] = String(start).split(':').map(Number);
  const [eh, em] = String(end).split(':').map(Number);
  if (!Number.isFinite(sh) || !Number.isFinite(eh)) return true;
  const startMinutes = sh * 60 + (Number.isFinite(sm) ? sm : 0);
  const endMinutes = eh * 60 + (Number.isFinite(em) ? em : 0);
  if (endMinutes <= startMinutes) return true;
  const current = date.getHours() * 60 + date.getMinutes();
  return current >= startMinutes && current < endMinutes;
}

export function defaultBotSettings() {
  return {
    enabled: false,
    greeting: DEFAULT_BOT_GREETING,
    awayMessage: DEFAULT_BOT_AWAY_MESSAGE,
    businessHours: { start: '08:00', end: '18:00' }
  };
}

function botSettingsOf(state) {
  const defaults = defaultBotSettings();
  const stored = state?.whatsappSettings?.bot;
  const businessHours = stored?.businessHours && typeof stored.businessHours === 'object' ? stored.businessHours : {};
  return {
    enabled: Boolean(stored?.enabled),
    greeting: typeof stored?.greeting === 'string' && stored.greeting.trim() ? stored.greeting.trim() : defaults.greeting,
    awayMessage: typeof stored?.awayMessage === 'string' && stored.awayMessage.trim() ? stored.awayMessage.trim() : defaults.awayMessage,
    businessHours: {
      start: /^\d{2}:\d{2}$/.test(String(businessHours.start || '')) ? String(businessHours.start) : defaults.businessHours.start,
      end: /^\d{2}:\d{2}$/.test(String(businessHours.end || '')) ? String(businessHours.end) : defaults.businessHours.end
    }
  };
}

// Modo de conexão: 'local' (Baileys embutido, pareamento por QR) ou
// 'evolution' (servidor próprio Evolution API). Sem modo explícito, a
// compatibilidade preserva instalações já configuradas (URL + chave = evolution)
// e uma instalação nova pareia por QR sem servidor externo.
export function resolveWhatsappMode(secrets) {
  const explicit = String(secrets?.mode || '').trim().toLowerCase();
  if (explicit === 'local' || explicit === 'evolution') return explicit;
  return secrets?.apiBaseUrl && secrets?.apiKey ? 'evolution' : 'local';
}

function settingsOf(state) {
  const stored = state?.whatsappSettings && typeof state.whatsappSettings === 'object' ? state.whatsappSettings : {};
  return {
    instanceName: typeof stored.instanceName === 'string' ? stored.instanceName : '',
    instanceStatus: typeof stored.instanceStatus === 'string' ? stored.instanceStatus : 'close',
    qrcodeDataUrl: typeof stored.qrcodeDataUrl === 'string' ? stored.qrcodeDataUrl : ''
  };
}

function conversationsOf(state) {
  return Array.isArray(state?.whatsappConversations) ? state.whatsappConversations : [];
}

function messagesOf(state) {
  return Array.isArray(state?.whatsappMessages) ? state.whatsappMessages : [];
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));
  if (left.length === 0 || left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export function createWhatsappService({
  readState,
  mutateState,
  readSecrets,
  saveSecrets,
  buildClient,
  now = () => new Date()
} = {}) {
  if (typeof readState !== 'function' || typeof mutateState !== 'function') {
    throw new TypeError('Dependências de estado do serviço WhatsApp são obrigatórias.');
  }
  if (typeof readSecrets !== 'function' || typeof saveSecrets !== 'function') {
    throw new TypeError('Dependências de segredo do serviço WhatsApp são obrigatórias.');
  }
  if (typeof buildClient !== 'function') {
    throw new TypeError('Construção do cliente Evolution é obrigatória.');
  }

  function httpError(statusCode, message) {
    return Object.assign(new Error(message), { statusCode });
  }

  async function clientContext() {
    const secrets = await readSecrets();
    const mode = resolveWhatsappMode(secrets);
    if (mode === 'local') {
      return { secrets, mode, client: buildClient(secrets) };
    }
    if (!secrets?.apiBaseUrl || !secrets?.apiKey) {
      throw httpError(400, 'WhatsApp não configurado. Informe a URL e a chave da Evolution API.');
    }
    return { secrets, mode, client: buildClient(secrets) };
  }

  async function status() {
    const state = await readState();
    const secrets = await readSecrets();
    const mode = resolveWhatsappMode(secrets);
    const settings = settingsOf(state);
    const conversations = conversationsOf(state);
    return {
      mode,
      configured: mode === 'local' ? true : Boolean(secrets?.apiBaseUrl && secrets?.apiKey),
      apiBaseUrl: String(secrets?.apiBaseUrl || ''),
      instanceName: settings.instanceName,
      instanceStatus: settings.instanceStatus,
      qrAvailable: Boolean(settings.qrcodeDataUrl),
      bot: botSettingsOf(state),
      conversations: conversations.length,
      unread: conversations.reduce((sum, item) => sum + (Number(item.unread) > 0 ? Number(item.unread) : 0), 0)
    };
  }

  async function configure({ mode, apiBaseUrl = '', apiKey = '' } = {}) {
    const current = await readSecrets();
    const currentMode = resolveWhatsappMode(current);
    const requested = String(mode || '').trim().toLowerCase();
    const nextMode = requested === 'local' || requested === 'evolution' ? requested : currentMode;
    const url = String(apiBaseUrl || '').trim().replace(/\/+$/, '');
    const key = String(apiKey || '').trim();
    if (nextMode === 'evolution' && url && !/^https?:\/\/.+/i.test(url)) {
      throw httpError(400, 'A URL da Evolution API deve começar com http:// ou https://.');
    }
    const modeChanged = nextMode !== currentMode;
    const connectionChanged = Boolean(current.instanceName) && (modeChanged || url !== (current.apiBaseUrl || '') || (key && key !== (current.apiKey || '')));

    // Troca de modo encerra a sessão local ativa antes de persistir; a troca
    // para o modo remoto não pode deixar um segundo transporte rodando.
    if (currentMode === 'local' && nextMode !== 'local') {
      try { await buildClient(current).logout(String(current.instanceName || '')); } catch { /* melhor esforço */ }
    }

    await saveSecrets({
      mode: nextMode,
      apiBaseUrl: url,
      apiKey: key || String(current.apiKey || ''),
      instanceName: connectionChanged ? '' : String(current.instanceName || ''),
      instanceToken: connectionChanged ? '' : String(current.instanceToken || ''),
      webhookSecret: String(current.webhookSecret || '')
    });
    if (connectionChanged) {
      await mutateState(state => ({
        ...state,
        whatsappSettings: { ...settingsOf(state), instanceStatus: 'close', qrcodeDataUrl: '' }
      }));
    }
    return { ok: true, mode: nextMode, configured: nextMode === 'local' ? true : Boolean(url && (key || current.apiKey)) };
  }

  async function connect({ publicUrl = '' } = {}) {
    const { secrets, client, mode } = await clientContext();
    const state = await readState();
    const settings = settingsOf(state);
    let instanceName = settings.instanceName || String(secrets.instanceName || '');
    let instanceToken = String(secrets.instanceToken || '');
    let webhookSecret = String(secrets.webhookSecret || '');
    let qrDataUrl = '';

    if (!webhookSecret) {
      webhookSecret = randomBytes(24).toString('base64url');
    }

    if (!instanceName) {
      instanceName = `atrium-${Date.now().toString(36)}`;
      const created = await client.createInstance({ name: instanceName });
      instanceName = created.instanceName || instanceName;
      instanceToken = created.token || '';
      qrDataUrl = created.qrDataUrl || '';
    }

    const trimmedPublicUrl = mode === 'local' ? '' : String(publicUrl || '').replace(/\/+$/, '');
    if (trimmedPublicUrl) {
      try {
        await client.configureWebhook(instanceName, {
          url: `${trimmedPublicUrl}/api/whatsapp/webhook`,
          events: WHATSAPP_WEBHOOK_EVENTS,
          headers: { [WEBHOOK_SECRET_HEADER]: webhookSecret }
        });
      } catch {
        // Webhook é melhor esforço nesta etapa; a conexão por QR continua válida.
      }
    }

    await saveSecrets({
      apiBaseUrl: secrets.apiBaseUrl,
      apiKey: secrets.apiKey,
      instanceName,
      instanceToken,
      webhookSecret
    });

    if (!qrDataUrl) {
      qrDataUrl = await client.fetchQr(instanceName);
    }

    // Sem QR (por exemplo, sessão local já aberta), o estado real da conexão
    // vira a autoridade em vez de travar a UI em 'connecting'.
    let finalStatus = 'connecting';
    if (!qrDataUrl) {
      try {
        const stateValue = String(await client.connectionState(instanceName)).toLowerCase();
        if (['open', 'connecting', 'close'].includes(stateValue)) finalStatus = stateValue;
      } catch { /* sem estado disponível: connecting permanece */ }
    }

    await mutateState(stateValue => ({
      ...stateValue,
      whatsappSettings: {
        ...settingsOf(stateValue),
        instanceName,
        instanceStatus: finalStatus,
        qrcodeDataUrl: qrDataUrl || (finalStatus === 'open' ? '' : settingsOf(stateValue).qrcodeDataUrl)
      }
    }));

    return { ok: true, instanceName, qrDataUrl };
  }

  async function refreshQr() {
    const { secrets, client } = await clientContext();
    const state = await readState();
    const settings = settingsOf(state);
    const instanceName = settings.instanceName || String(secrets.instanceName || '');
    if (!instanceName) throw httpError(400, 'Conecte o WhatsApp antes de solicitar o QR Code.');
    const qrDataUrl = await client.fetchQr(instanceName);
    // QR vazio não apaga um pareamento exibido: preserva o anterior até haver
    // um novo (o Baileys rotaciona o QR; a Evolution retorna o atual).
    await mutateState(stateValue => ({
      ...stateValue,
      whatsappSettings: { ...settingsOf(stateValue), qrcodeDataUrl: qrDataUrl || settingsOf(stateValue).qrcodeDataUrl }
    }));
    return { ok: true, qrDataUrl: qrDataUrl || settingsOf(state).qrcodeDataUrl };
  }

  async function disconnect() {
    const { secrets, client } = await clientContext();
    const state = await readState();
    const instanceName = settingsOf(state).instanceName || String(secrets.instanceName || '');
    if (instanceName) {
      await client.logout(instanceName).catch(() => null);
    }
    await mutateState(stateValue => ({
      ...stateValue,
      whatsappSettings: { ...settingsOf(stateValue), instanceStatus: 'close', qrcodeDataUrl: '' }
    }));
    return { ok: true };
  }

  async function sendMessage({ conversationId = '', number = '', text = '', actor = 'Equipe' } = {}) {
    const messageText = String(text || '').trim().slice(0, MAX_TEXT_LENGTH);
    if (!messageText) throw httpError(400, 'A mensagem não pode ser vazia.');

    const state = await readState();
    const conversation = conversationsOf(state).find(item => item.id === String(conversationId));
    let target = '';
    if (conversation) {
      target = jidToNumber(conversation.jid) || normalizeWhatsAppNumber(conversation.number);
    } else {
      target = normalizeWhatsAppNumber(number);
    }
    if (!target) throw httpError(400, 'Informe um número de WhatsApp válido ou selecione uma conversa.');

    const { secrets, client } = await clientContext();
    const settings = settingsOf(state);
    const instanceName = settings.instanceName || String(secrets.instanceName || '');
    if (!instanceName) throw httpError(400, 'Conecte o WhatsApp antes de enviar mensagens.');

    const response = await client.sendText({ instance: instanceName, token: secrets.instanceToken, number: target, text: messageText });
    const outgoing = await recordOutgoing({ state, conversation, target, text: messageText, waMessageId: String(response?.key?.id || ''), actor });
    return { ok: true, message: outgoing };
  }

  async function recordOutgoing({ state, conversation, target, text, waMessageId, actor }) {
    const timestamp = isoNow(now);
    let createdMessage = null;
    await mutateState(stateValue => {
      const conversations = [...conversationsOf(stateValue)];
      const index = conversation ? conversations.findIndex(item => item.id === conversation.id) : -1;
      const jid = conversation?.jid || `${target}@s.whatsapp.net`;
      const base = conversation || {
        id: `wa-${target}`,
        jid,
        number: target,
        name: '',
        contactId: '',
        contactName: '',
        processId: '',
        status: 'open',
        unread: 0,
        botPaused: false,
        botRepliedAt: null,
        createdAt: timestamp
      };
      createdMessage = {
        id: uid('wamsg'),
        conversationId: base.id,
        waMessageId,
        direction: 'out',
        text,
        status: 'sent',
        at: timestamp,
        by: String(actor || 'Equipe')
      };
      const updated = {
        ...base,
        jid,
        number: base.number || target,
        status: 'open',
        lastMessageAt: timestamp,
        lastMessagePreview: text,
        lastOutgoingBy: String(actor || 'Equipe'),
        botRepliedAt: String(actor || 'Equipe') === 'Bot' ? timestamp : base.botRepliedAt,
        botPaused: String(actor || 'Equipe') === 'Bot' ? Boolean(base.botPaused) : true
      };
      if (index >= 0) conversations[index] = updated; else conversations.unshift(updated);
      const messages = [...messagesOf(stateValue), createdMessage];
      return { ...stateValue, whatsappConversations: conversations, whatsappMessages: messages.slice(-5000) };
    });
    return createdMessage;
  }

  async function inbox() {
    const state = await readState();
    return {
      conversations: conversationsOf(state),
      messages: messagesOf(state)
    };
  }

  async function linkConversation(id, { contactId = '', processId = '' } = {}) {
    const state = await readState();
    const conversation = conversationsOf(state).find(item => item.id === String(id));
    if (!conversation) throw httpError(404, 'Conversa não encontrada.');
    const resolvedContactId = String(contactId || '');
    const resolvedProcessId = String(processId || '');
    let contactName = '';
    if (resolvedContactId) {
      const contact = (Array.isArray(state.contacts) ? state.contacts : []).find(item => item.id === resolvedContactId);
      if (!contact) throw httpError(400, 'Contato selecionado não encontrado.');
      contactName = String(contact.name || '');
    }
    if (resolvedProcessId) {
      const processItem = (Array.isArray(state.processes) ? state.processes : []).find(item => item.id === resolvedProcessId);
      if (!processItem) throw httpError(400, 'Processo selecionado não encontrado.');
    }
    let updated = null;
    await mutateState(stateValue => ({
      ...stateValue,
      whatsappConversations: conversationsOf(stateValue).map(item => {
        if (item.id !== String(id)) return item;
        updated = { ...item, contactId: resolvedContactId, contactName, processId: resolvedProcessId };
        return updated;
      })
    }));
    return { ok: true, conversation: updated };
  }

  async function handleWebhook(payload) {
    const parsed = parseWebhookEvent(payload);
    if (!parsed) return { ok: true, ignored: true };
    const { event, items } = parsed;

    if (event === 'messages.upsert') {
      for (const item of items) await ingestMessage(item);
      return { ok: true, processed: items.length };
    }
    if (event === 'messages.update') {
      for (const item of items) await applyMessageUpdate(item);
      return { ok: true, processed: items.length };
    }
    if (event === 'connection.update') {
      for (const item of items) await applyConnectionUpdate(item);
      return { ok: true, processed: items.length };
    }
    return { ok: true, ignored: true };
  }

  async function ingestMessage(data) {
    const key = data?.key;
    const jid = String(key?.remoteJid || '');
    if (!jid || isGroupJid(jid)) return null;
    const number = jidToNumber(jid);
    if (!number) return null;
    const text = extractMessageText(data?.message);
    if (!text) return null;
    const fromMe = Boolean(key?.fromMe);
    const waMessageId = String(key?.id || '');
    const timestamp = Number(data?.messageTimestamp);
    const at = Number.isFinite(timestamp) && timestamp > 0
      ? new Date(timestamp * 1000).toISOString()
      : isoNow(now);
    const pushName = typeof data?.pushName === 'string' ? data.pushName.trim() : '';

    let conversationId = `wa-${number}`;
    let created = null;
    await mutateState(state => {
      const conversations = [...conversationsOf(state)];
      const index = conversations.findIndex(item => item.jid === jid || jidToNumber(item.jid) === number);
      const existing = index >= 0 ? conversations[index] : null;
      conversationId = existing?.id || `wa-${number}`;
      const messages = [...messagesOf(state)];
      const duplicated = waMessageId && messages.some(item => item.waMessageId === waMessageId && item.direction === (fromMe ? 'out' : 'in'));
      const base = existing || {
        id: conversationId,
        jid,
        number,
        name: pushName,
        contactId: '',
        contactName: '',
        processId: '',
        status: 'open',
        unread: 0,
        botPaused: false,
        botRepliedAt: null,
        createdAt: at
      };
      const conversation = {
        ...base,
        name: base.name || pushName,
        status: 'open',
        lastMessageAt: at,
        lastMessagePreview: text,
        unread: fromMe ? Number(base.unread || 0) : Number(base.unread || 0) + 1
      };
      if (index >= 0) conversations[index] = conversation; else conversations.unshift(conversation);
      created = conversation;
      if (!duplicated) {
        messages.push({
          id: uid('wamsg'),
          conversationId,
          waMessageId,
          direction: fromMe ? 'out' : 'in',
          text,
          status: fromMe ? 'sent' : 'received',
          at,
          by: fromMe ? 'Equipe' : ''
        });
      }
      return { ...state, whatsappConversations: conversations, whatsappMessages: messages.slice(-5000) };
    });

    if (!fromMe && created) {
      await maybeAutoReply(created.id);
    }
    return created;
  }

  async function maybeAutoReply(conversationId) {
    const state = await readState();
    const conversation = conversationsOf(state).find(item => item.id === conversationId);
    if (!conversation || conversation.botPaused) return null;
    const bot = botSettingsOf(state);
    if (!bot.enabled) return null;
    const currentDate = now() instanceof Date ? now() : new Date(now());
    const repliedAt = Date.parse(String(conversation.botRepliedAt || ''));
    if (Number.isFinite(repliedAt) && currentDate.getTime() - repliedAt < BOT_REPLY_COOLDOWN_MS) return null;
    const replyText = isWithinBusinessHours(currentDate, bot.businessHours) ? bot.greeting : bot.awayMessage;
    try {
      return await sendViaService({ conversation, text: replyText, actor: 'Bot' });
    } catch {
      return null;
    }
  }

  async function sendViaService({ conversation, text, actor }) {
    const state = await readState();
    const { secrets, client } = await clientContext();
    const settings = settingsOf(state);
    const instanceName = settings.instanceName || String(secrets.instanceName || '');
    const target = jidToNumber(conversation.jid) || normalizeWhatsAppNumber(conversation.number);
    const response = await client.sendText({ instance: instanceName, token: secrets.instanceToken, number: target, text });
    return recordOutgoing({ state, conversation, target, text, waMessageId: String(response?.key?.id || ''), actor });
  }

  async function applyMessageUpdate(data) {
    const waMessageId = String(data?.key?.id || '');
    const status = String(data?.update?.status || data?.status || '').toLowerCase();
    if (!waMessageId || !STATUS_VALUES.has(status)) return;
    await mutateState(state => {
      const messages = messagesOf(state).map(item => (item.waMessageId === waMessageId && item.direction === 'out' ? { ...item, status } : item));
      return { ...state, whatsappMessages: messages };
    });
  }

  async function applyConnectionUpdate(item) {
    const stateValue = String(item?.state || item?.instance?.state || '').toLowerCase();
    if (!['open', 'close', 'connecting'].includes(stateValue)) return;
    await mutateState(state => ({
      ...state,
      whatsappSettings: {
        ...settingsOf(state),
        instanceStatus: stateValue,
        qrcodeDataUrl: stateValue === 'open' ? '' : settingsOf(state).qrcodeDataUrl
      }
    }));
  }

  async function updateBotConfig({ enabled, greeting, awayMessage, businessHours } = {}) {
    await mutateState(state => {
      const current = botSettingsOf(state);
      const next = {
        enabled: enabled === undefined ? current.enabled : Boolean(enabled),
        greeting: greeting === undefined ? current.greeting : String(greeting).trim().slice(0, 500) || current.greeting,
        awayMessage: awayMessage === undefined ? current.awayMessage : String(awayMessage).trim().slice(0, 500) || current.awayMessage,
        businessHours: {
          start: /^\d{2}:\d{2}$/.test(String(businessHours?.start || '')) ? String(businessHours.start) : current.businessHours.start,
          end: /^\d{2}:\d{2}$/.test(String(businessHours?.end || '')) ? String(businessHours.end) : current.businessHours.end
        }
      };
      return { ...state, whatsappSettings: { ...settingsOf(state), bot: next } };
    });
    return { ok: true, bot: botSettingsOf(await readState()) };
  }

  async function mutateConversation(id, patch) {
    let found = null;
    await mutateState(state => {
      const conversations = conversationsOf(state).map(item => {
        if (item.id !== String(id)) return item;
        found = { ...item, ...patch };
        return found;
      });
      return { ...state, whatsappConversations: conversations };
    });
    if (!found) throw httpError(404, 'Conversa não encontrada.');
    return found;
  }

  async function markConversationRead(id) {
    const conversation = await mutateConversation(id, { unread: 0 });
    return { ok: true, conversation };
  }

  async function closeConversation(id) {
    const conversation = await mutateConversation(id, { status: 'closed', unread: 0 });
    return { ok: true, conversation };
  }

  async function setBotPaused(id, paused) {
    const conversation = await mutateConversation(id, { botPaused: Boolean(paused) });
    return { ok: true, conversation };
  }

  async function verifyWebhookSecret(headers = {}) {
    const secrets = await readSecrets();
    const provided = String(headers?.[WEBHOOK_SECRET_HEADER] || '');
    if (provided && safeEqual(provided, secrets?.webhookSecret)) return true;
    const apikey = String(headers?.apikey || headers?.ApiKey || '');
    if (apikey && (safeEqual(apikey, secrets?.webhookSecret) || safeEqual(apikey, secrets?.instanceToken) || safeEqual(apikey, secrets?.apiKey))) return true;
    return false;
  }

  return {
    status,
    inbox,
    configure,
    connect,
    refreshQr,
    disconnect,
    sendMessage,
    handleWebhook,
    verifyWebhookSecret,
    updateBotConfig,
    markConversationRead,
    closeConversation,
    linkConversation,
    setBotPaused
  };
}
