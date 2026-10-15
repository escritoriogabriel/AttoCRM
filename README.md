# AttoCRM

CRM local para atendimento por WhatsApp, oportunidades, tarefas, agenda e controle financeiro operacional. O AttoCRM é a fonte definitiva dos dados de negócio; o WA-AKG é somente o gateway de WhatsApp.

## Execução recomendada sem Docker

O modo nativo roda o AttoCRM diretamente com Node.js, PostgreSQL e Redis instalados no sistema. O Docker continua disponível para o ambiente completo, mas não é necessário para desenvolver o CRM.

### Requisitos

- Node.js 22+
- pnpm 10.18.3
- PostgreSQL 16+
- Redis 7+
- WA-AKG opcional no modo CRM; necessário apenas para WhatsApp real

### Inicialização Ubuntu/Debian

```bash
sudo apt update
sudo apt install postgresql redis-server
sudo systemctl enable --now postgresql redis-server
sudo -u postgres createuser --pwprompt attocrm
sudo -u postgres createdb -O attocrm attocrm
```

Crie o ambiente e inicie:

```bash
cp .env.example .env
# troque os segredos JWT e a senha administrativa
pnpm install
pnpm dev:local
```

O script local verifica PostgreSQL/Redis, aplica as migrations, executa o seed e inicia Web/API:

- Web: http://localhost:3000
- API: http://localhost:3001
- Login inicial: valores de `ADMIN_EMAIL` e `ADMIN_PASSWORD`

Para executar manualmente:

```bash
pnpm --filter @attocrm/api prisma:generate
pnpm --filter @attocrm/api exec prisma migrate deploy
pnpm db:seed
pnpm dev
```

### WA-AKG sem Docker

O CRM permanece utilizável sem o gateway. Para WhatsApp real, clone o commit fixado do WA-AKG em uma pasta separada, configure o MySQL exigido por ele e inicie-o conforme a documentação do próprio projeto. Depois, ajuste no `.env`:

```env
WA_AKG_URL=http://localhost:3002
WA_AKG_CALLBACK_URL=http://localhost:3001/api/webhooks/wa-akg
```

O AttoCRM nunca acessa o banco do gateway e nunca chama WA-AKG pelo navegador.

## Comandos

```bash
pnpm install
pnpm dev:local
pnpm dev
pnpm test
pnpm lint
pnpm typecheck
pnpm db:validate
pnpm db:migrate
pnpm db:seed
pnpm build
```

## Docker opcional

O `docker-compose.yml` continua disponível para o ambiente completo, incluindo PostgreSQL, Redis, MySQL e WA-AKG:

```bash
docker compose up --build
docker compose down
```

## Arquitetura e segurança

A API NestJS persiste o domínio em PostgreSQL e envia operações de WhatsApp para BullMQ/Redis. O pacote `@attocrm/whatsapp-provider` isola o contrato do gateway. Webhooks são validados por HMAC em produção, persistidos com idempotência e processados em fila.

- Senhas usam bcrypt.
- JWT de acesso expira em 15 minutos; refresh token é armazenado somente em hash.
- PostgreSQL e Redis não são expostos pelo Compose.
- Segredos ficam no `.env` e não chegam ao navegador.
- Migrations estão em `apps/api/prisma/migrations`.
- Dados do gateway devem ser incluídos no backup separado do PostgreSQL.

Consulte `docs/architecture.md`, `docs/local-setup.md`, `docs/api.md` e `docs/wa-akg-integration.md`.
