import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  normalizeWhatsAppNumber,
  jidToNumber,
  isGroupJid,
  extractMessageText,
  parseWebhookEvent,
  createEvolutionClient,
  EvolutionApiError
} from '../lib/whatsapp/evolution-client.mjs';
import {
  createWhatsappService,
  isWithinBusinessHours,
  defaultBotSettings,
  resolveWhatsappMode,
  WEBHOOK_SECRET_HEADER,
  BOT_REPLY_COOLDOWN_MS
} from '../lib/whatsapp/whatsapp-service.mjs';
import { createWhatsappHttpHandler } from '../lib/http/whatsapp-routes.mjs';
import { createBaileysSession, LOCAL_INSTANCE_STATE_VALUES } from '../lib/whatsapp/baileys-session.mjs';
import { applySafeDefaults } from '../lib/state-migrations.mjs';

console.log('\n===============================================================');
console.log('  AttoCRM — INTEGRAÇÃO WHATSAPP (LOCAL, EVOLUTION, INBOX, BOT)');
console.log('===============================================================\n');

// ------------------------------------------------------------------
// 1. Cliente Evolution: helpers puros
// ------------------------------------------------------------------

assert.equal(normalizeWhatsAppNumber('(51) 99999-8888'), '5551999998888');
assert.equal(normalizeWhatsAppNumber('5551999998888'), '5551999998888');
assert.equal(normalizeWhatsAppNumber('5133334444'), '555133334444');
assert.equal(normalizeWhatsAppNumber(''), '');
assert.equal(normalizeWhatsAppNumber('abc'), '');

assert.equal(jidToNumber('5551999998888@s.whatsapp.net'), '5551999998888');
assert.equal(jidToNumber(''), '');
assert.equal(isGroupJid('120363@g.us'), true);
assert.equal(isGroupJid('5551999998888@s.whatsapp.net'), false);
assert.equal(isGroupJid('5551999998888@lid'), true);

assert.equal(extractMessageText({ conversation: 'olá' }), 'olá');
assert.equal(extractMessageText({ extendedTextMessage: { text: 'com link' } }), 'com link');
assert.equal(extractMessageText({ imageMessage: { caption: 'veja a petição' } }), 'veja a petição');
assert.equal(extractMessageText({ audioMessage: {} }), '[mídia recebida]');
assert.equal(extractMessageText({}), '');

const parsedSingle = parseWebhookEvent({ event: 'messages.upsert', instance: 'atrium', data: { key: {} } });
assert.equal(parsedSingle.event, 'messages.upsert');
assert.equal(parsedSingle.items.length, 1);
const parsedArray = parseWebhookEvent({ event: 'messages.update', data: [{ key: {} }, { key: {} }] });
assert.equal(parsedArray.items.length, 2);
assert.equal(parseWebhookEvent({}), null);
assert.equal(parseWebhookEvent('texto'), null);

// Cliente com fetch falsa: contrato de URL, header e corpo.
{
  const captured = [];
  const fetchFn = async (url, options) => {
    captured.push({ url, options });
    return { ok: true, status: 200, text: async () => JSON.stringify({ key: { id: 'ABC' } }) };
  };
  const client = createEvolutionClient({ baseUrl: 'http://evolution.test/', apiKey: 'global-key', fetchFn });
  await client.sendText({ instance: 'atrium-1', token: 'inst-token', number: '5551999998888', text: 'Olá' });
  assert.equal(captured[0].url, 'http://evolution.test/message/sendText/atrium-1');
  assert.equal(captured[0].options.headers.apikey, 'inst-token');
  assert.deepEqual(JSON.parse(captured[0].options.body), { number: '5551999998888', text: 'Olá' });

  // Sem token de instância, o cliente usa a chave global.
  await client.sendText({ instance: 'atrium-1', number: '5551999998888', text: 'Oi' });
  assert.equal(captured[1].options.headers.apikey, 'global-key');

  const failing = createEvolutionClient({
    baseUrl: 'http://evolution.test',
    apiKey: 'k',
    fetchFn: async () => ({ ok: false, status: 401, text: async () => JSON.stringify({ message: 'unauthorized' }) })
  });
  await assert.rejects(() => failing.connectionState('x'), error => error instanceof EvolutionApiError && /unauthorized/.test(error.message));

  const offline = createEvolutionClient({ baseUrl: 'http://evolution.test', apiKey: 'k', fetchFn: async () => { throw new Error('ECONNREFUSED'); } });
  await assert.rejects(() => offline.fetchQr('x'), error => error.statusCode === 502);
}
console.log('  ✓ Cliente Evolution: normalização, jid, texto e contrato HTTP');

// ------------------------------------------------------------------
// 2. Horário de atendimento do bot
// ------------------------------------------------------------------

assert.equal(isWithinBusinessHours(new Date('2026-10-22T10:00:00')), true);   // quarta, 10h
assert.equal(isWithinBusinessHours(new Date('2026-10-22T19:30:00')), false);  // quarta, 19h30
assert.equal(isWithinBusinessHours(new Date('2026-10-25T10:00:00')), false);  // domingo
assert.equal(isWithinBusinessHours(new Date('2026-10-24T09:00:00')), true);   // sábado, 09h
assert.equal(isWithinBusinessHours(new Date('2026-10-22T10:00:00'), { start: '08:00', end: '09:00' }), false);
assert.deepEqual(defaultBotSettings().businessHours, { start: '08:00', end: '18:00' });
console.log('  ✓ Política de horário de atendimento');

// ------------------------------------------------------------------
// Harness do serviço: estado em memória + cliente Evolution falso
// ------------------------------------------------------------------

function createHarness({ secrets: initialSecrets, nowValue = new Date('2026-10-22T10:00:00'), client: clientOverride, localClient: localClientOverride } = {}) {
  let state = {
    contacts: [{ id: 'contact-1', name: 'Cliente Teste' }],
    processes: [{ id: 'proc-1', number: '0000000-00.2026.8.21.0000' }],
    whatsappConversations: [],
    whatsappMessages: [],
    whatsappSettings: { instanceName: '', instanceStatus: 'close', qrcodeDataUrl: '', bot: { enabled: false } }
  };
  let secrets = {
    apiBaseUrl: 'http://evolution.test',
    apiKey: 'global-key',
    instanceName: '',
    instanceToken: 'inst-token',
    webhookSecret: 'segredo-webhook-teste',
    ...initialSecrets
  };
  const sent = [];
  const client = clientOverride || {
    sendText: async args => { sent.push(args); return { key: { id: `FAKE-${sent.length}` } }; },
    createInstance: async ({ name }) => ({ instanceName: name, status: 'created', token: 'inst-token', qrDataUrl: 'data:image/png;base64,QRNOVO' }),
    fetchQr: async () => 'data:image/png;base64,QRATUAL',
    connectionState: async () => 'open',
    configureWebhook: async () => ({}),
    logout: async () => ({})
  };
  const localClient = localClientOverride || {
    mode: 'local',
    createInstance: async ({ name }) => ({ instanceName: name || 'atrium-local', status: 'connecting', token: '', qrDataUrl: 'data:image/png;base64,QRLOCAL' }),
    fetchQr: async () => 'data:image/png;base64,QRLOCAL',
    connectionState: async () => 'connecting',
    configureWebhook: async () => ({}),
    sendText: async () => { throw Object.assign(new Error('Sessão local não conectada.'), { statusCode: 502 }); },
    logout: async () => ({})
  };
  let currentNow = nowValue;
  const service = createWhatsappService({
    readState: async () => state,
    mutateState: async mutator => { state = await mutator(state); return state; },
    readSecrets: async () => ({ ...secrets }),
    saveSecrets: async next => { secrets = { ...secrets, ...next }; },
    buildClient: secrets => (String(secrets?.mode || '') === 'local' || (!secrets?.mode && !(secrets?.apiBaseUrl && secrets?.apiKey))) ? localClient : client,
    now: () => currentNow
  });
  return {
    service,
    client,
    localClient,
    sent,
    secrets: () => ({ ...secrets }),
    getState: () => state,
    setNow: value => { currentNow = value; },
    upsertMessage: overrides => ({ event: 'messages.upsert', instance: 'atrium', data: overrides })
  };
}

const incomingPayload = (text, { id = 'WAMSG-1', number = '5551999998888', pushName = 'Cliente Teste' } = {}) => ({
  key: { remoteJid: `${number}@s.whatsapp.net`, fromMe: false, id },
  pushName,
  message: { conversation: text },
  messageTimestamp: Math.floor(Date.now() / 1000)
});

// ------------------------------------------------------------------
// 3. Webhook → estado canônico
// ------------------------------------------------------------------

{
  const harness = createHarness();
  await harness.service.handleWebhook(harness.upsertMessage(incomingPayload('Bom dia, preciso de ajuda')));
  let state = harness.getState();
  assert.equal(state.whatsappConversations.length, 1);
  const conversation = state.whatsappConversations[0];
  assert.equal(conversation.number, '5551999998888');
  assert.equal(conversation.unread, 1);
  assert.equal(conversation.lastMessagePreview, 'Bom dia, preciso de ajuda');
  assert.equal(state.whatsappMessages.length, 1);
  assert.equal(state.whatsappMessages[0].direction, 'in');

  // Deduplicação pelo id da mensagem do WhatsApp.
  await harness.service.handleWebhook(harness.upsertMessage(incomingPayload('Bom dia, preciso de ajuda', { id: 'WAMSG-1' })));
  state = harness.getState();
  assert.equal(state.whatsappMessages.length, 1);
  assert.equal(state.whatsappConversations[0].unread, 2);

  // Mensagens enviadas pela própria conta não aumentam não lidas.
  await harness.service.handleWebhook({
    event: 'messages.upsert',
    instance: 'atrium',
    data: { key: { remoteJid: '5551999998888@s.whatsapp.net', fromMe: true, id: 'WAMSG-OUT' }, message: { conversation: 'resposta' } }
  });
  state = harness.getState();
  assert.equal(state.whatsappMessages.filter(m => m.direction === 'out').length, 1);
  assert.equal(state.whatsappConversations[0].unread, 2);

  // Grupos são ignorados.
  await harness.service.handleWebhook({
    event: 'messages.upsert',
    instance: 'atrium',
    data: { key: { remoteJid: '120363@g.us', fromMe: false, id: 'GRP-1' }, message: { conversation: 'grupo' } }
  });
  assert.equal(harness.getState().whatsappConversations.length, 1);

  // Atualização de status de entrega.
  await harness.service.handleWebhook({
    event: 'messages.update',
    instance: 'atrium',
    data: [{ key: { id: 'WAMSG-OUT', remoteJid: 'x@s.whatsapp.net', fromMe: true }, update: { status: 'read' } }]
  });
  const outMessage = harness.getState().whatsappMessages.find(m => m.direction === 'out');
  assert.ok(outMessage, 'mensagem de saída deve existir');
  assert.equal(outMessage.status, 'read');

  // Atualização de conexão reflete no status da instância.
  await harness.service.handleWebhook({ event: 'connection.update', instance: 'atrium', data: { state: 'open' } });
  assert.equal(harness.getState().whatsappSettings.instanceStatus, 'open');
  console.log('  ✓ Webhook: persistência canônica, dedup, grupos e status');
}

// ------------------------------------------------------------------
// 4. Bot de triagem: horário, pausa humana e cooldown
// ------------------------------------------------------------------

{
  const harness = createHarness({ secrets: { instanceName: 'atrium-teste' } });
  await harness.service.updateBotConfig({
    enabled: true,
    greeting: 'Olá! Recebemos sua mensagem.',
    awayMessage: 'Fora do horário.',
    businessHours: { start: '08:00', end: '18:00' }
  });

  // Dentro do horário: primeira mensagem gera resposta automática.
  harness.setNow(new Date('2026-10-22T10:00:00'));
  await harness.service.handleWebhook(harness.upsertMessage(incomingPayload('Alô, alguém aí?')));
  assert.equal(harness.sent.length, 1);
  assert.equal(harness.sent[0].text, 'Olá! Recebemos sua mensagem.');
  assert.equal(harness.sent[0].number, '5551999998888');
  assert.equal(harness.sent[0].token, 'inst-token');
  let conversation = harness.getState().whatsappConversations[0];
  assert.equal(conversation.lastOutgoingBy, 'Bot');
  assert.equal(conversation.botPaused, false);

  // Cooldown: mensagem imediatamente depois não gera segunda resposta.
  harness.setNow(new Date('2026-10-22T10:02:00'));
  await harness.service.handleWebhook(harness.upsertMessage(incomingPayload('Alo?'), { id: 'WAMSG-2' }));
  assert.equal(harness.sent.length, 1);

  // Após o cooldown o bot responde novamente.
  harness.setNow(new Date(new Date('2026-10-22T10:00:00').getTime() + BOT_REPLY_COOLDOWN_MS + 60_000));
  await harness.service.handleWebhook(harness.upsertMessage(incomingPayload('Voltei'), { id: 'WAMSG-3' }));
  assert.equal(harness.sent.length, 2);

  // Resposta de um membro da equipe pausa o bot.
  await harness.service.sendMessage({ conversationId: harness.getState().whatsappConversations[0].id, text: 'Já lhe atendemos por aqui.', actor: 'advogada.teste' });
  assert.equal(harness.sent.length, 3);
  assert.equal(harness.sent[2].text, 'Já lhe atendemos por aqui.');
  conversation = harness.getState().whatsappConversations[0];
  assert.equal(conversation.botPaused, true);
  assert.equal(conversation.lastOutgoingBy, 'advogada.teste');

  harness.setNow(new Date('2026-10-22T15:00:00'));
  await harness.service.handleWebhook(harness.upsertMessage(incomingPayload('Obrigado'), { id: 'WAMSG-4' }));
  assert.equal(harness.sent.length, 3, 'bot pausado não deve responder');

  // Reativar o bot volta a responder.
  await harness.service.setBotPaused(conversation.id, false);
  harness.setNow(new Date('2026-10-22T16:00:00'));
  await harness.service.handleWebhook(harness.upsertMessage(incomingPayload('Alô de novo'), { id: 'WAMSG-5' }));
  assert.equal(harness.sent.length, 4);

  // Fora do horário: mensagem de ausência.
  const late = createHarness({ nowValue: new Date('2026-10-22T20:00:00'), secrets: { instanceName: 'atrium-teste' } });
  await late.service.updateBotConfig({ enabled: true, businessHours: { start: '08:00', end: '18:00' } });
  await late.service.handleWebhook(late.upsertMessage(incomingPayload('Boa noite')));
  assert.equal(late.sent.length, 1);
  assert.equal(late.sent[0].text, defaultBotSettings().awayMessage);

  // Bot desligado não responde.
  const off = createHarness();
  await off.service.handleWebhook(off.upsertMessage(incomingPayload('Oi')));
  assert.equal(off.sent.length, 0);
  console.log('  ✓ Bot de triagem: horário, cooldown, pausa humana e reativação');
}

// ------------------------------------------------------------------
// 5. Conexão, envio e segredos
// ------------------------------------------------------------------

{
  const harness = createHarness();
  // Instalação nova sem URL/chave pareia por QR no modo local, sem servidor externo.
  const freshConnect = await createHarness({ secrets: { apiBaseUrl: '', apiKey: '' } }).service.connect({});
  assert.equal(freshConnect.ok, true);
  // Modo Evolution explícito sem URL/chave continua falhando fechado.
  const missingEvolution = createHarness({ secrets: { mode: 'evolution', apiBaseUrl: '', apiKey: '' } });
  await assert.rejects(() => missingEvolution.service.connect(), error => error.statusCode === 400, 'modo Evolution sem URL/chave deve falhar');

  const connected = await harness.service.connect({ publicUrl: 'http://127.0.0.1:4173' });
  assert.equal(connected.qrDataUrl, 'data:image/png;base64,QRNOVO');
  const state = harness.getState();
  assert.equal(state.whatsappSettings.instanceName, connected.instanceName);
  assert.equal(state.whatsappSettings.instanceStatus, 'connecting');
  const secrets = harness.secrets();
  assert.ok(secrets.webhookSecret.length > 20);
  assert.equal(secrets.instanceName, connected.instanceName);

  // Status reflete configuração e instância.
  const status = await harness.service.status();
  assert.equal(status.configured, true);
  assert.equal(status.instanceName, connected.instanceName);
  assert.equal(status.conversations, 0);

  // Envio normaliza o número e grava a mensagem de saída.
  await harness.service.handleWebhook(harness.upsertMessage(incomingPayload('Oi, tudo bem?')));
  const conversationId = harness.getState().whatsappConversations[0].id;
  const result = await harness.service.sendMessage({ conversationId, text: 'Tudo bem! Como posso ajudar?', actor: 'advogada.teste' });
  assert.equal(result.ok, true);
  assert.equal(harness.sent.at(-1).number, '5551999998888');
  assert.equal(harness.sent.at(-1).instance, connected.instanceName);
  const outMessages = harness.getState().whatsappMessages.filter(m => m.direction === 'out');
  assert.equal(outMessages.at(-1).text, 'Tudo bem! Como posso ajudar?');
  assert.equal(outMessages.at(-1).by, 'advogada.teste');

  // Erros de validação.
  await assert.rejects(() => harness.service.sendMessage({ conversationId, text: '   ' }), error => error.statusCode === 400);
  await assert.rejects(() => harness.service.sendMessage({ number: '', text: 'oi' }), error => error.statusCode === 400);

  // Vínculo e ciclo de vida da conversa.
  await harness.service.markConversationRead(conversationId);
  assert.equal(harness.getState().whatsappConversations[0].unread, 0);
  await harness.service.closeConversation(conversationId);
  assert.equal(harness.getState().whatsappConversations[0].status, 'closed');
  await assert.rejects(() => harness.service.closeConversation('nao-existe'), error => error.statusCode === 404);

  // Segredo do webhook: timing-safe, correto aceito, errado rejeitado.
  assert.equal(await harness.service.verifyWebhookSecret({ [WEBHOOK_SECRET_HEADER]: secrets.webhookSecret }), true);
  assert.equal(await harness.service.verifyWebhookSecret({ [WEBHOOK_SECRET_HEADER]: 'errado' }), false);
  assert.equal(await harness.service.verifyWebhookSecret({}), false);
  assert.equal(await harness.service.verifyWebhookSecret({ apikey: secrets.webhookSecret }), true);
  assert.equal(await harness.service.verifyWebhookSecret({ apikey: 'invasor' }), false);

  // Configuração: chave vazia preserva a chave existente e URL inválida falha.
  await harness.service.configure({ apiBaseUrl: 'http://evolution.test', apiKey: '' });
  assert.equal(harness.secrets().apiKey, 'global-key');
  await assert.rejects(() => harness.service.configure({ apiBaseUrl: 'ftp://errado', apiKey: 'x' }), error => error.statusCode === 400);
  console.log('  ✓ Conexão, envio, ciclo de vida e segredos');
}

// ------------------------------------------------------------------
// 6. Rotas HTTP: sessão, CSRF, admin e webhook
// ------------------------------------------------------------------

{
  const harness = createHarness({ secrets: { instanceName: 'atrium-teste' } });
  const authCalls = [];
  const handler = createWhatsappHttpHandler({
    service: harness.service,
    assertAuthenticated: (req, requireCsrf = false) => {
      authCalls.push(['authenticated', requireCsrf]);
      if (!req.session) throw Object.assign(new Error('Sessão exigida.'), { statusCode: 401 });
      return req.session;
    },
    assertAdmin: (req, requireCsrf = false) => {
      authCalls.push(['admin', requireCsrf]);
      if (!req.session) throw Object.assign(new Error('Sessão exigida.'), { statusCode: 401 });
      if (!['admin', 'master_admin'].includes(req.session.role)) throw Object.assign(new Error('Sem permissão.'), { statusCode: 403 });
      return req.session;
    },
    readJson: async req => req.body || {},
    json: (res, status, payload) => { res.status = status; res.payload = payload; }
  });
  const call = async ({ method = 'GET', path, headers = {}, body, session } = {}) => {
    const res = {};
    const handled = await handler({ method, headers, body, session }, res, new URL(`http://127.0.0.1${path}`));
    return { handled, res };
  };

  // Rota de outro domínio não é engolida.
  const foreign = await call({ path: '/api/registry/status' });
  assert.equal(foreign.handled, false);

  // Webhook sem segredo é 401; com segredo grava a mensagem.
  const denied = await call({ method: 'POST', path: '/api/whatsapp/webhook', body: { event: 'messages.upsert', data: {} } });
  assert.equal(denied.handled, true);
  assert.equal(denied.res.status, 401);
  const allowed = await call({
    method: 'POST',
    path: '/api/whatsapp/webhook',
    headers: { [WEBHOOK_SECRET_HEADER]: harness.secrets().webhookSecret },
    body: { event: 'messages.upsert', data: { key: { remoteJid: '5551999998888@s.whatsapp.net', fromMe: false, id: 'R1' }, message: { conversation: 'pelo webhook' } } }
  });
  assert.equal(allowed.res.status, 200);
  assert.equal(harness.getState().whatsappMessages.length, 1);

  // Status exige sessão; envio exige CSRF; actor vem da sessão.
  authCalls.length = 0;
  await assert.rejects(() => call({ path: '/api/whatsapp/status' }), error => error.statusCode === 401);
  const statusOk = await call({ path: '/api/whatsapp/status', session: { username: 'advogada.teste', role: 'admin' } });
  assert.equal(statusOk.res.status, 200);
  assert.equal(statusOk.res.payload.configured, true);

  authCalls.length = 0;
  await call({
    method: 'POST',
    path: '/api/whatsapp/messages/send',
    session: { username: 'advogada.teste', role: 'admin' },
    body: { conversationId: harness.getState().whatsappConversations[0].id, text: 'Resposta da equipe' }
  });
  assert.deepEqual(authCalls, [['authenticated', true]]);
  const sentMessage = harness.getState().whatsappMessages.filter(m => m.direction === 'out').at(-1);
  assert.equal(sentMessage.by, 'advogada.teste');

  // Somente admin configura bot/instância.
  await assert.rejects(() => call({ method: 'POST', path: '/api/whatsapp/bot', session: { username: 'equipe', role: 'user' }, body: {} }), error => error.statusCode === 403);
  const botOk = await call({ method: 'POST', path: '/api/whatsapp/bot', session: { username: 'master', role: 'master_admin' }, body: { enabled: true } });
  assert.equal(botOk.res.status, 200);
  assert.equal((await harness.service.status()).bot.enabled, true);

  // Rotas de conversa e 404 estável.
  const readOk = await call({ method: 'POST', path: `/api/whatsapp/conversations/${harness.getState().whatsappConversations[0].id}/read`, session: { username: 'advogada.teste', role: 'user' }, body: {} });
  assert.equal(readOk.res.status, 200);
  const missing = await call({ path: '/api/whatsapp/nao-existe', session: { username: 'x', role: 'admin' } });
  assert.equal(missing.res.status, 404);

  // Inbox: fatia canônica da caixa de entrada, somente com sessão.
  await assert.rejects(() => call({ path: '/api/whatsapp/inbox' }), error => error.statusCode === 401);
  const inboxOk = await call({ path: '/api/whatsapp/inbox', session: { username: 'advogada.teste', role: 'user' } });
  assert.equal(inboxOk.res.status, 200);
  assert.equal(inboxOk.res.payload.ok, true);
  assert.ok(Array.isArray(inboxOk.res.payload.conversations));
  assert.ok(Array.isArray(inboxOk.res.payload.messages));

  // Vínculo cliente/processo: o backend é a autoridade — valida e resolve os IDs.
  const waConversationId = harness.getState().whatsappConversations[0].id;
  await assert.rejects(() => call({ method: 'POST', path: `/api/whatsapp/conversations/${waConversationId}/link`, body: { contactId: 'contact-1' } }), error => error.statusCode === 401);
  await assert.rejects(() => call({ method: 'POST', path: '/api/whatsapp/conversations/nao-existe/link', session: { username: 'advogada.teste', role: 'user' }, body: {} }), error => error.statusCode === 404);
  await assert.rejects(() => call({ method: 'POST', path: `/api/whatsapp/conversations/${waConversationId}/link`, session: { username: 'advogada.teste', role: 'user' }, body: { contactId: 'fantasma' } }), error => error.statusCode === 400);
  await assert.rejects(() => call({ method: 'POST', path: `/api/whatsapp/conversations/${waConversationId}/link`, session: { username: 'advogada.teste', role: 'user' }, body: { contactId: 'contact-1', processId: 'fantasma' } }), error => error.statusCode === 400);
  const linkOk = await call({ method: 'POST', path: `/api/whatsapp/conversations/${waConversationId}/link`, session: { username: 'advogada.teste', role: 'user' }, body: { contactId: 'contact-1', processId: 'proc-1' } });
  assert.equal(linkOk.res.status, 200);
  const linked = harness.getState().whatsappConversations[0];
  assert.equal(linked.contactId, 'contact-1');
  assert.equal(linked.contactName, 'Cliente Teste');
  assert.equal(linked.processId, 'proc-1');
  console.log('  ✓ Rotas: sessão, CSRF, RBAC, webhook com segredo, inbox e vínculo autoritativo');
}

// ------------------------------------------------------------------
// 7. Defaults seguros de estado (migração não destrutiva)
// ------------------------------------------------------------------

{
  const migrated = applySafeDefaults({});
  assert.ok(Array.isArray(migrated.whatsappConversations));
  assert.ok(Array.isArray(migrated.whatsappMessages));
  assert.equal(migrated.whatsappSettings.instanceStatus, 'close');
  assert.equal(migrated.whatsappSettings.bot.enabled, false);
  assert.match(migrated.whatsappSettings.bot.businessHours.start, /^\d{2}:\d{2}$/);

  const preserved = applySafeDefaults({
    whatsappConversations: [{ id: 'wa-5551999998888', number: '5551999998888' }],
    whatsappMessages: [{ id: 'm1', conversationId: 'wa-5551999998888' }],
    whatsappSettings: { instanceStatus: 'open', bot: { enabled: true, businessHours: { start: '09:30', end: '17:00' } } }
  });
  assert.equal(preserved.whatsappConversations.length, 1);
  assert.equal(preserved.whatsappMessages.length, 1);
  assert.equal(preserved.whatsappSettings.instanceStatus, 'open');
  assert.equal(preserved.whatsappSettings.bot.enabled, true);
  assert.equal(preserved.whatsappSettings.bot.businessHours.start, '09:30');
  console.log('  ✓ applySafeDefaults: aditivo e não destrutivo');
}

// ------------------------------------------------------------------
// 8. Sessão local (Baileys embutido): QR, eventos e ciclo de vida
// ------------------------------------------------------------------

{
  function createFakeBaileys() {
    const handlers = new Map();
    const socket = {
      ev: { on: (type, handler) => handlers.set(type, handler) },
      removeAllListeners: () => handlers.clear(),
      logout: async () => { socket.loggedOut = true; },
      sendMessage: async (jid, content) => { socket.sent.push({ jid, content }); return { key: { id: `LOC-${socket.sent.length}` } }; },
      sent: [],
      loggedOut: false,
      fire: (type, payload) => handlers.get(type)?.(payload)
    };
    const module = {
      default: options => {
        socket.options = options;
        // O Baileys real emite o QR pouco depois da criação do socket.
        queueMicrotask(() => socket.fire('connection.update', { qr: '2@teste,qr-fake' }));
        return socket;
      },
      useMultiFileAuthState: async () => ({ state: { creds: {} }, saveCreds: async () => {} }),
      DisconnectReason: { loggedOut: 401, restartRequired: 515 },
      Browsers: { ubuntu: browser => ['Ubuntu', browser, '1.0'] },
      socket
    };
    return module;
  }

  assert.deepEqual(LOCAL_INSTANCE_STATE_VALUES, ['open', 'connecting', 'close']);
  assert.equal(resolveWhatsappMode({}), 'local', 'instalação nova pareia por QR sem servidor externo');
  assert.equal(resolveWhatsappMode({ apiBaseUrl: 'http://evo', apiKey: 'k' }), 'evolution');
  assert.equal(resolveWhatsappMode({ mode: 'local', apiBaseUrl: 'http://evo', apiKey: 'k' }), 'local', 'modo explícito prevalece');

  // Sessão real com módulo Baileys falso: QR, eventos normalizados, envio e logout.
  const events = [];
  const fake = createFakeBaileys();
  const session = createBaileysSession({
    authDir: '/tmp/atrium-test-whatsapp-auth-1',
    onEvent: payload => events.push(payload),
    loadBaileys: async () => fake,
    reconnectBaseMs: 5
  });

  const created = await session.createInstance({ name: 'atrium-local' });
  assert.equal(created.instanceName, 'atrium-local');
  assert.equal(created.token, '');
  assert.match(created.qrDataUrl, /^data:image\/png;base64,/);
  assert.equal(await session.connectionState(), 'connecting');

  fake.socket.fire('connection.update', { connection: 'open' });
  assert.equal(await session.connectionState(), 'open');
  assert.ok(events.some(item => item.event === 'connection.update' && item.instance === 'local' && item.data.state === 'open'));

  // Mensagens 'notify' viram eventos no formato do webhook canônico; 'append' (histórico) não.
  fake.socket.fire('messages.upsert', { type: 'notify', messages: [{ key: { remoteJid: '5551999998888@s.whatsapp.net', fromMe: false, id: 'L1' }, message: { conversation: 'ola' } }] });
  const upsert = events.find(item => item.event === 'messages.upsert');
  assert.ok(upsert, 'mensagens notify devem emitir messages.upsert');
  assert.equal(upsert.data.length, 1);
  fake.socket.fire('messages.upsert', { type: 'append', messages: [{ key: { id: 'H1' }, message: { conversation: 'historico' } }] });
  assert.equal(events.filter(item => item.event === 'messages.upsert').length, 1, 'histórico não pode virar mensagem nova');

  // Status numérico do Baileys é normalizado para o texto canônico.
  fake.socket.fire('messages.update', [{ key: { id: 'L1', fromMe: true }, update: { status: 3 } }]);
  const update = events.find(item => item.event === 'messages.update');
  assert.equal(update.data[0].update.status, 'read');

  // Envio usa o jid normalizado.
  const sentResult = await session.sendText({ number: '(51) 99999-8888', text: 'resposta' });
  assert.equal(fake.socket.sent[0].jid, '5551999998888@s.whatsapp.net');
  assert.equal(sentResult.key.id, 'LOC-1');

  // Sessão desconectada recusa envio com 502 estável.
  const offlineSession = createBaileysSession({ authDir: '/tmp/atrium-test-whatsapp-auth-off', loadBaileys: async () => createFakeBaileys(), reconnectBaseMs: 5 });
  await assert.rejects(() => offlineSession.sendText({ number: '5551999998888', text: 'oi' }), error => error.statusCode === 502);

  // Logout encerra, emite close e descarta as credenciais locais.
  await session.logout();
  assert.equal(await session.connectionState(), 'close');
  assert.equal(fake.socket.loggedOut, true);

  // Integração do serviço no modo local: sem URL/chave, QR e eventos no pipeline canônico.
  const fake2 = createFakeBaileys();
  let serviceRef = null;
  const localSession = createBaileysSession({
    authDir: '/tmp/atrium-test-whatsapp-auth-2',
    onEvent: payload => { serviceRef?.handleWebhook(payload).catch(() => {}); },
    loadBaileys: async () => fake2,
    reconnectBaseMs: 5
  });
  const harness = createHarness({ secrets: { apiBaseUrl: '', apiKey: '', mode: 'local' }, localClient: localSession });
  serviceRef = harness.service;

  const localStatus = await harness.service.status();
  assert.equal(localStatus.configured, true, 'modo local não depende de URL/chave');
  assert.equal(localStatus.mode, 'local');

  const connected = await harness.service.connect({});
  assert.match(connected.qrDataUrl, /^data:image\/png;base64,/);
  assert.equal(harness.getState().whatsappSettings.instanceStatus, 'connecting');
  assert.equal((await harness.service.status()).qrAvailable, true);

  // Conexão aberta chega pelo socket e reflete no estado canônico.
  fake2.socket.fire('connection.update', { connection: 'open' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(harness.getState().whatsappSettings.instanceStatus, 'open');
  assert.equal(harness.getState().whatsappSettings.qrcodeDataUrl, '');

  // Mensagem recebida pelo socket grava conversa; envio local é registrado.
  fake2.socket.fire('messages.upsert', { type: 'notify', messages: [{ key: { remoteJid: '5551999998888@s.whatsapp.net', fromMe: false, id: 'L2' }, message: { conversation: 'pelo socket local' } }] });
  await new Promise(resolve => setImmediate(resolve));
  const conversationId = harness.getState().whatsappConversations[0].id;
  await harness.service.sendMessage({ conversationId, text: 'resposta local', actor: 'advogada.teste' });
  assert.equal(fake2.socket.sent[0].jid, '5551999998888@s.whatsapp.net');
  const outLocal = harness.getState().whatsappMessages.filter(m => m.direction === 'out').at(-1);
  assert.equal(outLocal.text, 'resposta local');
  assert.equal(outLocal.by, 'advogada.teste');

  // Troca para o modo Evolution encerra a sessão local e limpa a instância.
  await harness.service.configure({ mode: 'evolution', apiBaseUrl: 'http://evolution.test', apiKey: 'global-key' });
  assert.equal(fake2.socket.loggedOut, true, 'troca de modo deve encerrar a sessão local');
  assert.equal(harness.secrets().mode, 'evolution');
  assert.equal(harness.getState().whatsappSettings.instanceStatus, 'close');

  // configure sem modo explícito preserva o modo atual.
  await harness.service.configure({ mode: '', apiBaseUrl: 'http://evolution.test', apiKey: '' });
  assert.equal(harness.secrets().mode, 'evolution');
  assert.equal(harness.secrets().apiKey, 'global-key', 'chave vazia preserva a chave existente');

  console.log('  ✓ Sessão local (Baileys): QR, eventos normalizados, pipeline canônico e troca de modo');
}

// ------------------------------------------------------------------
// 9. Guards de código-fonte (convenções da casa)
// ------------------------------------------------------------------

{
  const featureSource = fs.readFileSync(new URL('../js/features/whatsapp.js', import.meta.url), 'utf8');
  for (const forbidden of ['console.log', 'XMLHttpRequest', 'WebSocket', "from '../portal.js'", 'fetch(']) {
    assert.equal(featureSource.includes(forbidden), false, `whatsapp.js não pode conter ${forbidden}`);
  }
  assert.ok(featureSource.includes('whatsappModeSelect'), 'configuração deve expor o modo de conexão');
  assert.match(featureSource, /^import \{ Store \} from '\.\.\/core\/store\.js';/m);
  assert.ok(featureSource.includes('secureFetch'), 'feature deve usar secureFetch injetado');
  // Apresentação nunca recarrega nem salva o estado inteiro do Store: a
  // caixa de entrada consome a fatia canônica e a revision global fica intacta.
  assert.equal(featureSource.includes('store.load('), false, 'apresentação não pode chamar store.load');
  assert.equal(featureSource.includes('store.save('), false, 'apresentação não pode chamar store.save');
  assert.ok(featureSource.includes('/api/whatsapp/inbox'), 'caixa de entrada deve consumir a fatia canônica');

  const portalSource = fs.readFileSync(new URL('../js/portal.js', import.meta.url), 'utf8');
  assert.match(portalSource, /import \{ createWhatsappFeature \} from '\.\/features\/whatsapp\.js';/);
  assert.ok(portalSource.includes("if (view === 'whatsapp') this.activateWhatsapp();"), 'portal deve ativar a view de WhatsApp na troca de view');
  assert.ok(portalSource.includes('renderWhatsapp() { return getWhatsappFeature().render(); }'), 'renderAll deve usar render puro, sem reload de estado');

  const htmlSource = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(htmlSource.includes('id="view-whatsapp"'));
  assert.ok(htmlSource.includes('data-view="whatsapp"'));
  assert.ok(htmlSource.includes('id="whatsappComposer"'));
  assert.ok(htmlSource.includes('id="whatsappLinkForm"'));

  const shellSource = fs.readFileSync(new URL('../js/views/ui-v2/shell.js', import.meta.url), 'utf8');
  assert.ok(shellSource.includes("whatsapp: 'relationship'"), 'view deve participar do agrupamento v2');
  assert.ok(shellSource.includes("'whatsapp'"), 'ordem de navegação deve incluir whatsapp');

  const serverSource = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  assert.ok(serverSource.includes('handleWhatsappRequest(req, res, url)'), 'servidor deve despachar as rotas de WhatsApp');
  assert.ok(serverSource.includes('whatsapp-secrets.json'), 'segredos devem ficar em arquivo cifrado próprio');
  assert.ok(!serverSource.includes('EVOLUTION_API_KEY='), 'nunca hardcodear chave da Evolution');

  const routesSource = fs.readFileSync(new URL('../lib/http/whatsapp-routes.mjs', import.meta.url), 'utf8');
  assert.ok(routesSource.includes('assertAdmin(req, true)'), 'ações sensíveis exigem admin + CSRF');
  assert.ok(routesSource.includes("'/api/whatsapp/inbox'"), 'rota do inbox deve estar registrada');
  assert.ok(routesSource.includes('(read|close|bot|link)'), 'ações de conversa devem incluir vínculo');
  assert.ok(!/apikey\s*[:=]\s*['"][^'"]+['"]/.test(routesSource), 'rotas não podem conter chave de API literal');

  const baileysSource = fs.readFileSync(new URL('../lib/whatsapp/baileys-session.mjs', import.meta.url), 'utf8');
  assert.ok(baileysSource.includes("import('@whiskeysockets/baileys')"), 'Baileys deve ser importado de forma lazy no módulo da sessão');
  assert.ok(baileysSource.includes('syncFullHistory: false'), 'histórico completo não pode ser sincronizado por padrão');
  assert.ok(!baileysSource.includes("level: 'info'"), 'logger do Baileys não pode vazar conversas em log');
  console.log('  ✓ Guards de código-fonte: frontend, servidor, rotas, navegação e sessão local');
}

console.log('\n===============================================================');
console.log('  INTEGRAÇÃO WHATSAPP — TODAS AS VERIFICAÇÕES APROVADAS');
console.log('===============================================================\n');
