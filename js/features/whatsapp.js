import { Store } from '../core/store.js';

const defaultEscapeHtml = value => String(value ?? '').replace(/[&<>'"]/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);

const STATUS_LABELS = {
  open: 'Conectado',
  connecting: 'Conectando…',
  close: 'Desconectado',
  unknown: 'Sem status'
};

function formatPhone(number) {
  const digits = String(number || '').replace(/\D/g, '');
  if (digits.length === 13 && digits.startsWith('55')) {
    const local = digits.slice(2);
    return `+55 (${local.slice(0, 2)}) ${local.slice(2, 7)}-${local.slice(7)}`;
  }
  return digits || String(number || '');
}

function formatTime(isoValue) {
  const date = new Date(isoValue);
  if (Number.isNaN(date.getTime())) return '';
  const sameDay = date.toDateString() === new Date().toDateString();
  return sameDay
    ? date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
}

export function createWhatsappFeature({
  documentRef = globalThis.document,
  windowRef = globalThis.window,
  secureFetch = (...args) => windowRef?.KellerAuth?.secureFetch(...args),
  store = Store,
  escapeHtml = defaultEscapeHtml,
  showToast = () => {},
  getCurrentUser = () => windowRef?.KellerAuth?.currentUser,
  getCurrentUserName = () => windowRef?.KellerAuth?.currentUser?.username || 'Equipe',
  getContacts = () => [],
  getProcesses = () => [],
  confirmFn = message => windowRef?.confirm?.(message) ?? false
} = {}) {
  let initialized = false;
  let selectedConversationId = null;
  let statusCache = null;
  let pollTimer = null;
  let qrPollTimer = null;

  const byId = id => documentRef?.getElementById(id);
  const conversations = () => Array.isArray(store.state?.whatsappConversations) ? store.state.whatsappConversations : [];
  const messagesFor = id => (Array.isArray(store.state?.whatsappMessages) ? store.state.whatsappMessages : [])
    .filter(item => item.conversationId === id);
  const settings = () => store.state?.whatsappSettings && typeof store.state.whatsappSettings === 'object' ? store.state.whatsappSettings : {};
  const isAdmin = () => ['admin', 'master_admin'].includes(getCurrentUser()?.role);
  const findConversation = id => conversations().find(item => item.id === id) || null;

  async function api(path, options = {}) {
    const response = await secureFetch(path, {
      method: options.method || 'GET',
      headers: { Accept: 'application/json', ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) },
      ...(options.body ? { body: JSON.stringify(options.body) } : {})
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(payload?.message || `Falha na requisição do WhatsApp (${response.status}).`);
    }
    return payload;
  }

  async function reload() {
    // Projeção pura da fatia do WhatsApp: busca o slice no servidor e grava
    // apenas whatsappConversations/whatsappMessages — nunca recarrega nem
    // salva o estado inteiro via Store, para não tocar na revision global nem
    // transformar navegação/apresentação em mutação de estado inteiro.
    try {
      const data = await api('/api/whatsapp/inbox');
      if (data && Array.isArray(data.conversations)) {
        store.state.whatsappConversations = data.conversations;
        store.state.whatsappMessages = Array.isArray(data.messages) ? data.messages : [];
      }
    } catch { /* mantém o estado atual */ }
  }

  const feature = {
    get status() { return statusCache; },
    get selectedConversationId() { return selectedConversationId; },

    init() {
      if (initialized) return false;
      initialized = true;

      byId('whatsappSearch')?.addEventListener('input', () => this.renderConversationList());
      byId('whatsappConversationList')?.addEventListener('click', event => {
        const item = event.target.closest('[data-conversation-id]');
        if (item) this.openConversation(item.dataset.conversationId);
      });
      byId('whatsappComposer')?.addEventListener('submit', event => { event.preventDefault(); this.send(); });
      byId('whatsappMessageInput')?.addEventListener('keydown', event => {
        if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault();
          this.send();
        }
      });

      byId('whatsappConfigButton')?.addEventListener('click', () => this.openConfigModal());
      byId('whatsappBotButton')?.addEventListener('click', () => this.openBotModal());
      byId('whatsappConnectButton')?.addEventListener('click', () => this.openConnectModal());

      byId('whatsappConfigClose')?.addEventListener('click', () => this.closeModal('whatsappConfigBackdrop'));
      byId('whatsappConfigCancel')?.addEventListener('click', () => this.closeModal('whatsappConfigBackdrop'));
      byId('whatsappConfigForm')?.addEventListener('submit', event => this.submitConfig(event));
      byId('whatsappModeSelect')?.addEventListener('change', () => this.toggleEvolutionFields());

      byId('whatsappBotClose')?.addEventListener('click', () => this.closeModal('whatsappBotBackdrop'));
      byId('whatsappBotCancel')?.addEventListener('click', () => this.closeModal('whatsappBotBackdrop'));
      byId('whatsappBotForm')?.addEventListener('submit', event => this.submitBot(event));

      byId('whatsappQrClose')?.addEventListener('click', () => this.closeConnectModal());
      byId('whatsappQrRefresh')?.addEventListener('click', () => this.refreshQr());
      byId('whatsappQrDisconnect')?.addEventListener('click', () => this.disconnect());

      byId('whatsappLinkClose')?.addEventListener('click', () => this.closeModal('whatsappLinkBackdrop'));
      byId('whatsappLinkCancel')?.addEventListener('click', () => this.closeModal('whatsappLinkBackdrop'));
      byId('whatsappLinkForm')?.addEventListener('submit', event => this.submitLink(event));

      byId('whatsappThread')?.addEventListener('click', event => {
        const action = event.target.closest('[data-thread-action]');
        if (!action || !selectedConversationId) return;
        const kind = action.dataset.threadAction;
        if (kind === 'close') this.closeSelectedConversation();
        if (kind === 'link') this.openLinkModal();
        if (kind === 'bot') this.toggleSelectedBot();
      });

      if (!pollTimer && windowRef?.setInterval) {
        pollTimer = windowRef.setInterval(() => this.tick(), 8000);
      }
      return true;
    },

    async tick() {
      const view = documentRef?.getElementById('view-whatsapp');
      if (!view || !view.classList.contains('active')) return;
      await reload();
      this.render();
    },

    async activate() {
      this.init();
      await this.refreshStatus();
      await reload();
      this.render();
    },

    render() {
      this.renderStatus();
      this.renderConversationList();
      this.renderThread();
    },

    renderStatus() {
      const chip = byId('whatsappStatusChip');
      if (chip) {
        const state = String(settings().instanceStatus || statusCache?.instanceStatus || 'close');
        chip.textContent = STATUS_LABELS[state] || state;
        chip.classList.toggle('connected', state === 'open');
        chip.classList.toggle('attention', state !== 'open');
      }
      const configButton = byId('whatsappConfigButton');
      if (configButton) configButton.classList.toggle('hidden', !isAdmin());
      const botButton = byId('whatsappBotButton');
      if (botButton) {
        botButton.classList.toggle('hidden', !isAdmin());
        const botEnabled = Boolean(statusCache?.bot?.enabled ?? settings().bot?.enabled);
        botButton.classList.toggle('gold', botEnabled);
      }
    },

    renderConversationList() {
      const list = byId('whatsappConversationList');
      if (!list) return;
      const query = String(byId('whatsappSearch')?.value || '').trim().toLowerCase();
      const items = [...conversations()]
        .filter(item => {
          if (!query) return true;
          return `${item.name || ''} ${item.number || ''} ${item.contactName || ''}`.toLowerCase().includes(query);
        })
        .sort((a, b) => String(b.lastMessageAt || '').localeCompare(String(a.lastMessageAt || '')));

      if (!items.length) {
        list.innerHTML = '<li class="whatsapp-empty">Nenhuma conversa ainda. Conecte o WhatsApp e aguarde as mensagens chegarem.</li>';
        return;
      }

      list.innerHTML = items.map(item => {
        const unread = Number(item.unread) > 0 ? `<span class="whatsapp-unread">${Number(item.unread)}</span>` : '';
        const name = item.name || formatPhone(item.number);
        const linked = item.contactName ? `<small>${escapeHtml(item.contactName)}</small>` : '';
        const closed = item.status === 'closed' ? '<span class="whatsapp-closed-chip">Fechada</span>' : '';
        const active = item.id === selectedConversationId ? ' active' : '';
        return `<li class="whatsapp-conversation${active}" role="option" aria-selected="${item.id === selectedConversationId}" tabindex="0" data-conversation-id="${escapeHtml(item.id)}">
          <div class="whatsapp-conversation-head"><strong>${escapeHtml(name)}</strong>${unread}${closed}</div>
          ${linked}
          <p>${escapeHtml(item.lastMessagePreview || '')}</p>
          <time>${escapeHtml(formatTime(item.lastMessageAt))}</time>
        </li>`;
      }).join('');
    },

    renderThread() {
      const header = byId('whatsappThreadHeader');
      const body = byId('whatsappMessages');
      const composer = byId('whatsappComposer');
      if (!header || !body || !composer) return;
      const conversation = findConversation(selectedConversationId);
      if (!conversation) {
        header.innerHTML = '<p class="whatsapp-thread-empty-title">Selecione uma conversa</p>';
        body.innerHTML = '<p class="whatsapp-empty">As mensagens do WhatsApp aparecem aqui, centralizadas por cliente.</p>';
        composer.classList.add('hidden');
        return;
      }

      const name = conversation.name || formatPhone(conversation.number);
      const links = [];
      if (conversation.contactName) links.push(`Cliente: ${conversation.contactName}`);
      if (conversation.processId) links.push(`Processo: ${conversation.processId}`);
      const botLabel = conversation.botPaused ? 'Reativar bot' : 'Pausar bot';

      header.innerHTML = `<div>
          <strong>${escapeHtml(name)}</strong>
          <small>${escapeHtml(formatPhone(conversation.number))}${links.length ? ` · ${escapeHtml(links.join(' · '))}` : ''}</small>
        </div>
        <div class="whatsapp-thread-actions">
          <button type="button" class="button ghost" data-thread-action="link">Vincular cliente/processo</button>
          <button type="button" class="button ghost" data-thread-action="bot">${botLabel}</button>
          <button type="button" class="button ghost" data-thread-action="close">Fechar conversa</button>
        </div>`;

      const messages = [...messagesFor(conversation.id)].sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));
      body.innerHTML = messages.length
        ? messages.map(message => {
            const outgoing = message.direction === 'out';
            const by = outgoing && message.by ? `<small>${escapeHtml(message.by)}</small>` : '';
            return `<div class="whatsapp-message${outgoing ? ' out' : ' in'}">
              <p>${escapeHtml(message.text)}</p>
              <time>${escapeHtml(formatTime(message.at))}${by}</time>
            </div>`;
          }).join('')
        : '<p class="whatsapp-empty">Nenhuma mensagem nesta conversa.</p>';
      body.scrollTop = body.scrollHeight;
      composer.classList.remove('hidden');
    },

    async openConversation(id) {
      selectedConversationId = String(id);
      this.render();
      const conversation = findConversation(selectedConversationId);
      if (conversation && Number(conversation.unread) > 0) {
        try {
          const result = await api(`/api/whatsapp/conversations/${encodeURIComponent(selectedConversationId)}/read`, { method: 'POST', body: {} });
          const local = findConversation(selectedConversationId);
          if (local && result?.conversation) Object.assign(local, result.conversation);
          this.renderStatus();
          this.renderConversationList();
        } catch (error) {
          showToast(error.message, 'error');
        }
      }
    },

    async send() {
      const input = byId('whatsappMessageInput');
      const text = String(input?.value || '').trim();
      if (!text || !selectedConversationId) return;
      try {
        await api('/api/whatsapp/messages/send', { method: 'POST', body: { conversationId: selectedConversationId, text } });
        if (input) input.value = '';
        await reload();
        this.render();
      } catch (error) {
        showToast(error.message, 'error');
      }
    },

    async refreshStatus() {
      try {
        statusCache = await api('/api/whatsapp/status');
      } catch {
        statusCache = null;
      }
      return statusCache;
    },

    // ----- Conexão / configuração -----

    openConfigModal() {
      if (!isAdmin()) return;
      const modeSelect = byId('whatsappModeSelect');
      const urlInput = byId('whatsappUrlInput');
      const keyInput = byId('whatsappKeyInput');
      if (modeSelect) modeSelect.value = String(statusCache?.mode || 'local');
      if (urlInput) urlInput.value = String(statusCache?.apiBaseUrl || '');
      if (keyInput) keyInput.value = '';
      if (urlInput && statusCache?.configured && statusCache?.mode !== 'local') urlInput.placeholder = 'Configurado — mantenha para preservar a URL atual';
      this.toggleEvolutionFields();
      this.openModal('whatsappConfigBackdrop');
    },

    toggleEvolutionFields() {
      const mode = String(byId('whatsappModeSelect')?.value || 'local');
      byId('whatsappEvolutionFields')?.classList.toggle('hidden', mode !== 'evolution');
    },

    async submitConfig(event) {
      event.preventDefault();
      try {
        const result = await api('/api/whatsapp/config', {
          method: 'POST',
          body: {
            mode: String(byId('whatsappModeSelect')?.value || 'local'),
            apiBaseUrl: String(byId('whatsappUrlInput')?.value || '').trim(),
            apiKey: String(byId('whatsappKeyInput')?.value || '').trim()
          }
        });
        await this.refreshStatus();
        this.closeModal('whatsappConfigBackdrop');
        this.renderStatus();
        showToast(result?.message || (result?.configured ? 'Conexão configurada.' : 'Configuração salva.'), 'success');
      } catch (error) {
        showToast(error.message, 'error');
      }
    },

    syncQrFromSettings() {
      const img = byId('whatsappQrImage');
      const dataUrl = String(settings().qrcodeDataUrl || '');
      if (!img || !dataUrl || statusCache?.instanceStatus === 'open') return;
      if (img.src !== dataUrl) img.src = dataUrl;
      img.classList.remove('hidden');
    },

    openConnectModal() {
      this.openModal('whatsappQrBackdrop');
      this.renderConnect();
      this.syncQrFromSettings();
      if (!statusCache?.instanceName) {
        this.connect();
      } else if (statusCache?.instanceStatus !== 'open') {
        this.refreshQr();
      }
      this.startQrPolling();
    },

    async connect() {
      try {
        const result = await api('/api/whatsapp/connect', { method: 'POST', body: {} });
        if (result?.qrDataUrl) {
          const img = byId('whatsappQrImage');
          if (img) { img.src = result.qrDataUrl; img.classList.remove('hidden'); }
        }
        await this.refreshStatus();
        this.renderConnect();
      } catch (error) {
        showToast(error.message, 'error');
      }
    },

    async refreshQr() {
      try {
        const result = await api('/api/whatsapp/qr');
        const img = byId('whatsappQrImage');
        if (img && result?.qrDataUrl) { img.src = result.qrDataUrl; img.classList.remove('hidden'); }
      } catch (error) {
        showToast(error.message, 'error');
      }
    },

    async disconnect() {
      if (!confirmFn('Desconectar o WhatsApp? O pareamento atual será encerrado.')) return;
      try {
        await api('/api/whatsapp/disconnect', { method: 'POST', body: {} });
        await this.refreshStatus();
        this.renderConnect();
        this.renderStatus();
        showToast('WhatsApp desconectado.', 'success');
      } catch (error) {
        showToast(error.message, 'error');
      }
    },

    renderConnect() {
      const status = byId('whatsappQrStatus');
      if (status) {
        const state = String(statusCache?.instanceStatus || 'close');
        status.textContent = state === 'open'
          ? 'WhatsApp conectado. As mensagens já aparecem na caixa de entrada.'
          : state === 'connecting'
            ? 'Aguardando o pareamento: leia o QR Code com o WhatsApp do escritório (Aparelhos conectados → Conectar aparelho).'
            : (statusCache?.mode === 'evolution' ? 'Configure a Evolution API e clique em Conectar.' : 'Clique em Conectar para gerar o QR Code.');
      }
      const img = byId('whatsappQrImage');
      if (img) {
        const connected = statusCache?.instanceStatus === 'open';
        img.classList.toggle('hidden', connected || !statusCache?.qrAvailable);
        if (!connected && settings().qrcodeDataUrl) img.src = settings().qrcodeDataUrl;
      }
    },

    startQrPolling() {
      if (qrPollTimer || !windowRef?.clearInterval) return;
      qrPollTimer = windowRef.setInterval(async () => {
        const backdrop = byId('whatsappQrBackdrop');
        if (!backdrop || backdrop.classList.contains('hidden')) {
          windowRef.clearInterval(qrPollTimer);
          qrPollTimer = null;
          return;
        }
        await this.refreshStatus();
        this.renderConnect();
        this.syncQrFromSettings();
        if (statusCache?.instanceStatus === 'open') {
          showToast('WhatsApp conectado.', 'success');
          this.closeConnectModal();
          await reload();
          this.render();
        }
      }, 4000);
    },

    closeConnectModal() {
      if (qrPollTimer && windowRef?.clearInterval) {
        windowRef.clearInterval(qrPollTimer);
        qrPollTimer = null;
      }
      this.closeModal('whatsappQrBackdrop');
      this.render();
    },

    // ----- Bot de triagem -----

    openBotModal() {
      if (!isAdmin()) return;
      const bot = statusCache?.bot || settings().bot || {};
      const hours = bot.businessHours || {};
      const toggle = byId('whatsappBotEnabled');
      if (toggle) toggle.checked = Boolean(bot.enabled);
      if (byId('whatsappBotGreeting')) byId('whatsappBotGreeting').value = String(bot.greeting || '');
      if (byId('whatsappBotAway')) byId('whatsappBotAway').value = String(bot.awayMessage || '');
      if (byId('whatsappBotStart')) byId('whatsappBotStart').value = String(hours.start || '08:00');
      if (byId('whatsappBotEnd')) byId('whatsappBotEnd').value = String(hours.end || '18:00');
      this.openModal('whatsappBotBackdrop');
    },

    async submitBot(event) {
      event.preventDefault();
      try {
        const result = await api('/api/whatsapp/bot', {
          method: 'POST',
          body: {
            enabled: Boolean(byId('whatsappBotEnabled')?.checked),
            greeting: String(byId('whatsappBotGreeting')?.value || ''),
            awayMessage: String(byId('whatsappBotAway')?.value || ''),
            businessHours: {
              start: String(byId('whatsappBotStart')?.value || '08:00'),
              end: String(byId('whatsappBotEnd')?.value || '18:00')
            }
          }
        });
        statusCache = { ...(statusCache || {}), bot: result?.bot || statusCache?.bot };
        if (store.state?.whatsappSettings) store.state.whatsappSettings.bot = result?.bot || store.state.whatsappSettings.bot;
        this.closeModal('whatsappBotBackdrop');
        this.renderStatus();
        showToast('Bot de triagem atualizado.', 'success');
      } catch (error) {
        showToast(error.message, 'error');
      }
    },

    // ----- Vínculo cliente / processo -----

    openLinkModal() {
      const conversation = findConversation(selectedConversationId);
      if (!conversation) return;
      const contactSelect = byId('whatsappLinkContact');
      const processSelect = byId('whatsappLinkProcess');
      const contacts = [...getContacts()].sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
      const processes = [...getProcesses()].sort((a, b) => String(a.number || '').localeCompare(String(b.number || '')));
      if (contactSelect) {
        contactSelect.innerHTML = '<option value="">Sem cliente vinculado</option>' + contacts.map(item =>
          `<option value="${escapeHtml(item.id)}" ${item.id === conversation.contactId ? 'selected' : ''}>${escapeHtml(item.name)}</option>`
        ).join('');
      }
      if (processSelect) {
        processSelect.innerHTML = '<option value="">Sem processo vinculado</option>' + processes.map(item =>
          `<option value="${escapeHtml(item.id)}" ${item.id === conversation.processId ? 'selected' : ''}>${escapeHtml(item.number || item.id)}</option>`
        ).join('');
      }
      this.openModal('whatsappLinkBackdrop');
    },

    async submitLink(event) {
      event.preventDefault();
      const conversation = findConversation(selectedConversationId);
      if (!conversation) return;
      const contactId = String(byId('whatsappLinkContact')?.value || '');
      const processId = String(byId('whatsappLinkProcess')?.value || '');
      try {
        // O backend é a autoridade do vínculo: valida e resolve contato e
        // processo na fonte canônica antes de gravar a associação.
        await api(`/api/whatsapp/conversations/${encodeURIComponent(conversation.id)}/link`, {
          method: 'POST',
          body: { contactId, processId }
        });
        this.closeModal('whatsappLinkBackdrop');
        await reload();
        this.render();
        showToast('Conversa vinculada.', 'success');
      } catch (error) {
        showToast(error.message, 'error');
      }
    },

    async closeSelectedConversation() {
      if (!confirmFn('Fechar esta conversa? Ela sai da fila ativa da caixa de entrada.')) return;
      try {
        await api(`/api/whatsapp/conversations/${encodeURIComponent(selectedConversationId)}/close`, { method: 'POST', body: {} });
        await reload();
        this.render();
        showToast('Conversa fechada.', 'success');
      } catch (error) {
        showToast(error.message, 'error');
      }
    },

    async toggleSelectedBot() {
      const conversation = findConversation(selectedConversationId);
      if (!conversation) return;
      try {
        await api(`/api/whatsapp/conversations/${encodeURIComponent(selectedConversationId)}/bot`, {
          method: 'POST',
          body: { paused: !conversation.botPaused }
        });
        await reload();
        this.render();
      } catch (error) {
        showToast(error.message, 'error');
      }
    },

    openModal(id) {
      const backdrop = byId(id);
      if (backdrop) backdrop.classList.remove('hidden');
      backdrop?.querySelector('input, select, textarea, button')?.focus?.();
    },

    closeModal(id) {
      byId(id)?.classList.add('hidden');
    },

    async refresh() {
      await this.refreshStatus();
      await reload();
      this.render();
    }
  };

  return feature;
}
