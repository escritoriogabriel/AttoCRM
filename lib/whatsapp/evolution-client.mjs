// Cliente HTTP da Evolution API — modo Baileys (WHATSAPP-BAILEYS).
//
// Contratos verificados na documentação oficial v2 (doc.evolution-api.com):
//   POST   /instance/create                  (apikey global)
//   GET    /instance/connect/:instance       (QR para pareamento)
//   GET    /instance/connectionState/:instance
//   POST   /instance/logout/:instance
//   DELETE /instance/delete/:instance
//   POST   /webhook/instance                 (configuração de webhook por instância)
//   POST   /message/sendText/:instance       (aceita o token da instância em `apikey`)
//
// Modo não-oficial (Baileys/WhatsApp Web): o escritório assume o risco de
// restrição da conta pelo WhatsApp. ARIUM não contorna CAPTCHA nem 2FA.

export class EvolutionApiError extends Error {
  constructor(message, { statusCode = 502, cause = null } = {}) {
    super(message);
    this.name = 'EvolutionApiError';
    this.statusCode = statusCode;
    if (cause) this.cause = cause;
  }
}

// Normaliza para o formato usado pela Evolution: apenas dígitos, com DDI 55.
export function normalizeWhatsAppNumber(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('55') && digits.length >= 12) return digits;
  if (digits.length === 10 || digits.length === 11) return `55${digits}`;
  return digits;
}

export function jidToNumber(jid) {
  const value = String(jid || '').split('@')[0].split(':')[0];
  return value.replace(/\D/g, '');
}

export function isGroupJid(jid) {
  return /@(g\.us|broadcast|newsletter|lid)$/i.test(String(jid || ''));
}

export function numberToJid(number) {
  return `${normalizeWhatsAppNumber(number)}@s.whatsapp.net`;
}

const MEDIA_KINDS = ['imageMessage', 'videoMessage', 'audioMessage', 'documentMessage', 'stickerMessage'];

export function extractMessageText(message) {
  const candidates = [
    message?.conversation,
    message?.extendedTextMessage?.text,
    message?.imageMessage?.caption,
    message?.videoMessage?.caption,
    message?.documentMessage?.caption,
    message?.buttonsResponseMessage?.selectedDisplayText,
    message?.listResponseMessage?.title
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  if (message && typeof message === 'object' && MEDIA_KINDS.some(kind => message[kind])) {
    return '[mídia recebida]';
  }
  return '';
}

// Normaliza o payload do webhook em { event, instance, items[] }.
// A Evolution envia `data` como objeto ou array dependendo do evento.
export function parseWebhookEvent(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const event = String(payload.event || '').trim().toLowerCase();
  if (!event) return null;
  const raw = payload.data;
  const items = Array.isArray(raw) ? raw.filter(Boolean) : raw && typeof raw === 'object' ? [raw] : [];
  return { event, instance: String(payload.instance || ''), items };
}

function toDataUrl(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return '';
  if (text.startsWith('data:')) return text;
  if (/^https?:\/\//i.test(text)) return text;
  return `data:image/png;base64,${text}`;
}

function qrFromPayload(payload) {
  const qr = payload?.qrcode ?? payload?.qrcode?.base64 ?? payload?.base64 ?? payload?.code ?? '';
  if (typeof qr === 'string') return toDataUrl(qr);
  return toDataUrl(qr?.base64 || qr?.code || '');
}

export function createEvolutionClient({ baseUrl, apiKey, fetchFn = globalThis.fetch, timeoutMs = 15_000 } = {}) {
  const root = String(baseUrl || '').replace(/\/+$/, '');
  if (!root) throw new EvolutionApiError('URL da Evolution API ausente.', { statusCode: 400 });

  async function request(method, pathname, { body, token } = {}) {
    let response;
    try {
      response = await fetchFn(`${root}${pathname}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          apikey: String(token || apiKey || '')
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(timeoutMs) : undefined
      });
    } catch (error) {
      throw new EvolutionApiError('Evolution API inacessível. Verifique a URL e se o serviço está em execução.', { statusCode: 502, cause: error });
    }
    const text = await response.text();
    let payload = null;
    if (text) {
      try { payload = JSON.parse(text); } catch { payload = null; }
    }
    if (!response.ok) {
      const detail = payload?.error || payload?.message || `HTTP ${response.status}`;
      throw new EvolutionApiError(`Evolution API recusou a operação (${detail}).`, { statusCode: 502 });
    }
    return payload;
  }

  return {
    baseUrl: root,

    async createInstance({ name, groupsIgnore = true } = {}) {
      const payload = await request('POST', '/instance/create', {
        body: {
          instanceName: String(name),
          integration: 'WHATSAPP-BAILEYS',
          qrcode: true,
          groupsIgnore: Boolean(groupsIgnore),
          alwaysOnline: false,
          readMessages: false,
          readStatus: false
        }
      });
      return {
        instanceName: payload?.instance?.instanceName || String(name),
        status: String(payload?.instance?.status || 'created'),
        token: String(payload?.hash || ''),
        qrDataUrl: qrFromPayload(payload)
      };
    },

    async fetchQr(name) {
      const payload = await request('GET', `/instance/connect/${encodeURIComponent(name)}`);
      return qrFromPayload(payload);
    },

    async connectionState(name) {
      const payload = await request('GET', `/instance/connectionState/${encodeURIComponent(name)}`);
      return String(payload?.instance?.state || payload?.state || 'unknown');
    },

    async configureWebhook(name, { url, events = [], headers = {} } = {}) {
      return request('POST', '/webhook/instance', {
        body: {
          enabled: true,
          url: String(url),
          webhook_by_events: false,
          webhook_base64: false,
          events: Array.isArray(events) ? events : [],
          headers: headers && typeof headers === 'object' ? headers : {}
        }
      });
    },

    async sendText({ instance, token, number, text, delay } = {}) {
      return request('POST', `/message/sendText/${encodeURIComponent(instance)}`, {
        token,
        body: {
          number: String(number),
          text: String(text),
          ...(Number(delay) > 0 ? { delay: Number(delay) } : {})
        }
      });
    },

    async logout(name) {
      return request('POST', `/instance/logout/${encodeURIComponent(name)}`);
    },

    async deleteInstance(name) {
      return request('DELETE', `/instance/delete/${encodeURIComponent(name)}`);
    }
  };
}
