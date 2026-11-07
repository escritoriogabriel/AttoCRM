// Rotas internas do módulo WhatsApp — contrato não versionado e privado.
//
//   GET    /api/whatsapp/status                 sessão
//   GET    /api/whatsapp/inbox                  sessão
//   GET    /api/whatsapp/qr                     sessão
//   POST   /api/whatsapp/config                 admin + CSRF
//   POST   /api/whatsapp/connect                admin + CSRF
//   POST   /api/whatsapp/disconnect             admin + CSRF
//   POST   /api/whatsapp/bot                    admin + CSRF
//   POST   /api/whatsapp/messages/send          sessão + CSRF
//   POST   /api/whatsapp/conversations/:id/read sessão + CSRF
//   POST   /api/whatsapp/conversations/:id/close sessão + CSRF
//   POST   /api/whatsapp/conversations/:id/bot  sessão + CSRF
//   POST   /api/whatsapp/conversations/:id/link sessão + CSRF
//   POST   /api/whatsapp/webhook[/evento]       segredo compartilhado (sem sessão)
//
// O endpoint de webhook é a única rota sem sessão: ele recebe eventos da
// Evolution API e exige o segredo enviado pelo próprio AttoCRM na configuração.

export function createWhatsappHttpHandler({
  service,
  assertAuthenticated,
  assertAdmin,
  readJson,
  json
} = {}) {
  if (!service || typeof assertAuthenticated !== 'function' || typeof json !== 'function') {
    throw new TypeError('Dependências das rotas de WhatsApp são obrigatórias.');
  }

  function publicOrigin(req) {
    const origin = String(req.headers?.origin || '').trim();
    if (/^https?:\/\//i.test(origin)) return origin;
    const host = String(req.headers?.host || '').trim();
    if (host) {
      const proto = String(req.headers?.['x-forwarded-proto'] || '').split(',')[0].trim() || 'http';
      return `${proto}://${host}`;
    }
    return '';
  }

  async function bodyOf(req) {
    if (typeof readJson !== 'function') return {};
    try { return await readJson(req); } catch { return {}; }
  }

  return async function handleWhatsappRequest(req, res, url) {
    if (!url.pathname.startsWith('/api/whatsapp/')) return false;

    // Webhook externo: sem sessão, com segredo compartilhado em timing-safe.
    if (req.method === 'POST' && /^\/api\/whatsapp\/webhook(\/|$)/.test(url.pathname)) {
      const authorized = await service.verifyWebhookSecret(req.headers || {});
      if (!authorized) {
        json(res, 401, { message: 'Segredo de webhook inválido.' });
        return true;
      }
      const body = await readJson(req, 2_000_000).catch(() => ({}));
      const result = await service.handleWebhook(body);
      json(res, 200, { ok: true, ...result });
      return true;
    }

    if (req.method === 'GET' && url.pathname === '/api/whatsapp/status') {
      assertAuthenticated(req);
      json(res, 200, await service.status());
      return true;
    }

    if (req.method === 'GET' && url.pathname === '/api/whatsapp/inbox') {
      assertAuthenticated(req);
      json(res, 200, { ok: true, ...(await service.inbox()) });
      return true;
    }

    if (req.method === 'GET' && url.pathname === '/api/whatsapp/qr') {
      assertAuthenticated(req);
      json(res, 200, await service.refreshQr());
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/whatsapp/config') {
      assertAdmin(req, true);
      const body = await bodyOf(req);
      json(res, 200, await service.configure(body));
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/whatsapp/connect') {
      assertAdmin(req, true);
      json(res, 200, await service.connect({ publicUrl: publicOrigin(req) }));
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/whatsapp/disconnect') {
      assertAdmin(req, true);
      json(res, 200, await service.disconnect());
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/whatsapp/bot') {
      assertAdmin(req, true);
      const body = await bodyOf(req);
      json(res, 200, await service.updateBotConfig(body));
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/whatsapp/messages/send') {
      const session = assertAuthenticated(req, true);
      const body = await bodyOf(req);
      json(res, 200, await service.sendMessage({
        conversationId: String(body.conversationId || ''),
        number: String(body.number || ''),
        text: String(body.text || ''),
        actor: String(session?.username || 'Equipe')
      }));
      return true;
    }

    const conversationMatch = url.pathname.match(/^\/api\/whatsapp\/conversations\/([^/]+)\/(read|close|bot|link)$/);
    if (req.method === 'POST' && conversationMatch) {
      assertAuthenticated(req, true);
      const [, conversationId, action] = conversationMatch;
      if (action === 'read') {
        json(res, 200, await service.markConversationRead(conversationId));
        return true;
      }
      if (action === 'close') {
        json(res, 200, await service.closeConversation(conversationId));
        return true;
      }
      if (action === 'link') {
        const body = await bodyOf(req);
        json(res, 200, await service.linkConversation(conversationId, {
          contactId: String(body.contactId || ''),
          processId: String(body.processId || '')
        }));
        return true;
      }
      const body = await bodyOf(req);
      json(res, 200, await service.setBotPaused(conversationId, body.paused !== false));
      return true;
    }

    json(res, 404, { message: 'Recurso de WhatsApp não encontrado.' });
    return true;
  };
}
