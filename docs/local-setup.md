# Ambiente local sem Docker

O caminho recomendado para desenvolvimento é o modo nativo:

1. Instale Node.js 22, pnpm 10.18.3, PostgreSQL e Redis.
2. Crie o banco `attocrm` e o usuário `attocrm`.
3. Copie `.env.example` para `.env` e substitua os segredos.
4. Execute `pnpm install`.
5. Execute `pnpm dev:local`.

O script inicia PostgreSQL/Redis via systemd quando disponível, cria um link de ambiente para os comandos Prisma, gera o cliente, aplica `migrate deploy`, executa o seed e inicia Web/API.

O WA-AKG é opcional para desenvolver CRM, tarefas, agenda e financeiro. Para WhatsApp real, execute-o em processo separado com o MySQL e os volumes dele, sempre no commit fixado em `docs/wa-akg-integration.md`.

## Diagnóstico

```bash
pg_isready -h localhost -p 5432
redis-cli ping
pnpm db:validate
pnpm typecheck
pnpm test
pnpm lint
```

## Produção local

Não use as credenciais de exemplo. Faça backup do PostgreSQL e, separadamente, dos volumes/dados do WA-AKG. Não exponha PostgreSQL ou Redis à rede pública.
