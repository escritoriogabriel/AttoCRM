# Integração WA-AKG

Versão fixada: commit `c7dd01a04339e4363b549beb3a41fe02cf131acb` (1.6.4). A implementação foi conferida no código local dessa versão: `POST /api/sessions`, `GET /api/sessions/{sessionId}/qr`, `POST /api/webhooks/{sessionId}`, `POST /api/messages/{sessionId}/{jid}/send` e `POST /api/sessions/{sessionId}/logout`.

O cadastro de webhook inclui `name`, `url`, `secret` e eventos. O gateway envia HMAC SHA-256 no cabeçalho `X-Webhook-Signature` no formato `sha256=<hash>`. Eventos de mensagem usam `event: "message.received"`, `sessionId`, `timestamp`, e dados da mensagem com chave/remetente. A camada de mapeamento aceita o formato verificado e mantém o payload original para depuração.
