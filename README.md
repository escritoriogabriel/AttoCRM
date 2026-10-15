# AttoCRM

CRM local para atendimento por WhatsApp, oportunidades, tarefas, agenda e controle financeiro operacional. O AttoCRM é a fonte definitiva dos dados de negócio; o WA-AKG 1.6.4 é usado apenas como gateway local.

## Início rápido

1. Copie `.env.example` para `.env` e substitua todos os segredos de exemplo.
2. Execute `docker compose up --build`.
3. Abra `http://localhost:3000` e entre com `ADMIN_EMAIL` e `ADMIN_PASSWORD`.

Serviços expostos: AttoCRM Web (`3000`), API (`3001`) e WA-AKG (`3002`). PostgreSQL, Redis e MySQL do gateway permanecem na rede interna Docker.

## Desenvolvimento

```bash
pnpm install
pnpm dev
pnpm test
pnpm lint
pnpm format
pnpm db:migrate
pnpm db:seed
docker compose up --build
docker compose down
```

## Segurança operacional

Não reutilize os segredos de `.env.example` em produção. Faça backup de `postgres_data`, `wa_akg_mysql`, `wa_akg_data` e `wa_akg_uploads`. As credenciais e os segredos do WA-AKG não chegam ao navegador.
