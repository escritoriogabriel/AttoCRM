# Arquitetura

O navegador chama apenas a API do AttoCRM. A API persiste o domínio em PostgreSQL e envia operações lentas para BullMQ/Redis. O adaptador `@attocrm/whatsapp-provider` é a única camada que conhece WA-AKG; outro gateway pode ser implementado pelo mesmo contrato.

Webhooks são recebidos em `POST /api/webhooks/wa-akg`, validados por HMAC em produção, gravados em `RawWebhookEvent` com chave de idempotência e processados na fila. Mensagens de saída são criadas como `QUEUED`; o worker chama o gateway e atualiza o status.
