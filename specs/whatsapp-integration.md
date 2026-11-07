# Integração WhatsApp (conexão local + Evolution API)

Status: **CURRENT**

## Purpose

Definir o contrato da caixa de entrada de WhatsApp do escritório: conversas e mensagens persistidas no estado canônico pelo backend, vínculo com Contatos e Processos existentes, bot de triagem supervisionado e conexão ao WhatsApp em um de dois modos: **local** (Baileys embutido no AttoCRM, pareamento por QR sem servidor externo) ou **evolution** (servidor próprio Evolution API em modo Baileys).

## Canonical authority

`lib/whatsapp/whatsapp-service.mjs`, `lib/whatsapp/evolution-client.mjs`, `lib/whatsapp/baileys-session.mjs`, `lib/http/whatsapp-routes.mjs`, `js/features/whatsapp.js` e `tests/whatsapp_integration.mjs`.

## Invariants

- Conversas e mensagens vivem em `state.whatsappConversations` e `state.whatsappMessages`; não existe segundo Store nem coleção paralela de clientes.
- Cliente continua sendo um papel de Contato: vincular conversa grava `contactId`/`contactName` no registro da conversa e não cria Contato automaticamente. Processo vinculado grava `processId`. A gravação passa por `POST /api/whatsapp/conversations/:id/link` (sessão + CSRF), em que o backend valida os IDs e resolve o nome do contato na fonte canônica.
- O backend é a autoridade: o webhook grava mensagens recebidas, mesmo sem navegador aberto, e o envio é resolvido no servidor a partir da conversa persistida; o frontend nunca envia conteúdo judicial ou de terceiro como fonte de verdade.
- A caixa de entrada consome a fatia canônica por `GET /api/whatsapp/inbox` (sessão): a apresentação grava apenas `whatsappConversations`/`whatsappMessages` e nunca usa `store.load()`/`store.save()`, preservando `revision` e a serialização de writes do Store.
- O webhook `/api/whatsapp/webhook` é a única rota sem sessão e exige o segredo compartilhado gerado pelo AttoCRM, comparado em timing-safe; sem segredo válido a resposta é 401.
- Duplicidade de mensagem do WhatsApp é deduplicada por `waMessageId` + direção; mensagens de grupos (`@g.us`, `@lid`, `@broadcast`) são ignoradas.
- O bot de triagem responde somente quando habilitado, com a conversa não pausada e respeitando o cooldown (`BOT_REPLY_COOLDOWN_MS`) da última resposta do bot; resposta de membro da equipe pausa o bot da conversa até reativação explícita.
- Fora do horário de atendimento configurado (seg–sáb) o bot envia a mensagem de ausência; dentro do horário, a saudação. Ambas são textos configurados pelo administrador.
- A conexão usa exclusivamente Baileys em modo não-oficial, em um de dois modos resolvidos por `resolveWhatsappMode(secrets)`: `local` (sessão embutida no AttoCRM, `whatsapp-auth/` por escritório) ou `evolution` (servidor próprio, `WHATSAPP-BAILEYS`); sem modo explícito, URL+ chave definem `evolution` e instalação nova resolve para `local`. QR e instância são gerenciados por rotas administrativas com CSRF.
- No modo local os eventos do socket (conexão, mensagens, status de entrega) são normalizados ao formato do webhook canônico e passam pelo mesmo pipeline de `handleWebhook` (dedup, grupos ignorados, bot); não existe webhook HTTP neste modo e o envio depende de sessão `open` (502 quando desconectada).
- Troca de modo encerra a sessão local ativa (logout + descarte de credenciais) antes de persistir; a troca para `evolution` não deixa um segundo transporte rodando.
- Configuração e segredos (modo, URL, chave global, token da instância, segredo de webhook) ficam cifrados em arquivo privado próprio, nunca no estado exposto ao frontend nem em log; as credenciais da sessão local (`whatsapp-auth/`) ficam sob `data/`, fora do static serving.

## Allowed operations

- Receber eventos da Evolution API por webhook autenticado por segredo (modo `evolution`) ou do socket local (modo `local`) e refleti-los no estado canônico pelo mesmo pipeline.
- Enviar mensagens de texto manualmente pela caixa de entrada com sessão + CSRF, com `actor` derivado da sessão.
- Vincular/desvincular conversa a Contato e Processo por `POST /api/whatsapp/conversations/:id/link` (sessão + CSRF), com validação e resolução dos IDs no backend; a caixa de entrada lê a fatia por `GET /api/whatsapp/inbox`.
- Escolher o modo de conexão e, no modo Evolution, configurar URL/chave; conectar/desconectar instância, ler QR e administrar o bot (admin + CSRF).
- Pausar/reativar o bot e fechar/reabrir conversas por ação explícita.

## Forbidden operations

- Não enviar mensagens automaticamente fora do bot de triagem configurado; nenhum disparo em massa (broadcast) neste contrato.
- Não automatizar prática de ato processual, ciência, protocolo ou prazo pelo WhatsApp; a integração é canal de atendimento, nunca ato jurídico.
- Não armazenar a chave da Evolution, o token da instância ou o segredo de webhook no estado, em log, fixture ou repositório.
- Não aceitar webhook sem segredo válido, não enfraquecer sessão/CSRF/RBAC das demais rotas, não criar transporte paralelo para mensagens.
- Não inferir prazo jurídico a partir de conteúdo de mensagem.

## State model

- `state.whatsappConversations[]`: `id`, `jid`, `number`, `name`, `contactId`, `contactName`, `processId`, `status` (`open`/`closed`), `unread`, `lastMessageAt`, `lastMessagePreview`, `lastOutgoingBy`, `botRepliedAt`, `botPaused`, `createdAt`.
- `state.whatsappMessages[]`: `id`, `conversationId`, `waMessageId`, `direction` (`in`/`out`), `text`, `status` (`pending`/`sent`/`delivered`/`read`/`played`/`received`), `at`, `by`.
- `state.whatsappSettings`: `instanceName`, `instanceStatus` (`open`/`connecting`/`close`), `qrcodeDataUrl`, `bot { enabled, greeting, awayMessage, businessHours { start, end } }`. O status é comum aos dois modos; no modo local ele é alimentado pelos eventos do socket.
- Segredos do WhatsApp (arquivo cifrado próprio): `mode`, `apiBaseUrl`, `apiKey`, `instanceName`, `instanceToken`, `webhookSecret`.
- O limite de 5000 mensagens retidas é aplicado no webhook; remoção antecipada acontece apenas nesse corte.

## Security boundary

Somente `admin`/`master_admin` podem configurar a integração, conectar/desconectar instância e administrar o bot; envio e ações de conversa exigem sessão + CSRF. O segredo do webhook nunca é exposto em resposta. Os segredos usam o mesmo cofre cifrado (AES-256-GCM) e escrita atômica privada do restante do produto. A caixa de entrada lê apenas o estado já autenticado do escritório (multi-workspace herda o isolamento do estado).

## Failure semantics

- Evolution inacessível ou recusando: `EvolutionApiError` com statusCode 502 e mensagem `{ message }` estável; nenhuma escrita falsa de sucesso.
- Modo Evolution sem URL/chave: 400 `WhatsApp não configurado...` (o modo local não depende de configuração); conversa inexistente: 404; vínculo com contato ou processo inexistente: 400; webhook com segredo errado: 401.
- Sessão local desconectada ao enviar: 502 estável `WhatsApp local não está conectado...`; logout do aparelho (sessão invalidada) descarta credenciais locais e volta a `close` para novo pareamento por QR; quedas de conexão agendam reconexão com backoff e cap.
- Falha no envio do bot é engolido apenas no caminho automático (a conversa não é afetada); envio humano propaga o erro à UI via toast.
- Falha ao configurar webhook durante a conexão não impede o pareamento por QR (melhor esforço registrado em contrato); no modo local o webhook HTTP não existe e os eventos chegam pelo próprio socket.

## Persistence semantics

Escritas passam por `mutateRuntime` (mesma fila e cifragem do estado do produto), preservando `revision` e serialização de writes; `applySafeDefaults` garante as coleções em instalações antigas sem migração destrutiva. Mensagens são imutáveis após gravação, exceto atualização de `status` de entrega vinda do webhook. As credenciais da sessão local (Baileys) ficam em `whatsapp-auth/` dentro do diretório de dados do escritório, com escrita e remoção pelo próprio módulo da sessão; o token de sessão local não é persistido como segredo (`token: ''`).

## Relevant tests

`tests/whatsapp_integration.mjs` (cliente, serviço, bot, rotas, defaults, sessão local Baileys com módulo falso e guards), registrado em `tests/run-all.mjs`, além de `tests/spec_contracts.mjs` e `tests/state_migrations.mjs`.
