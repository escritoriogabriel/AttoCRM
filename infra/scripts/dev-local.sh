#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
command -v node >/dev/null || { echo 'Node.js 22+ é obrigatório.'; exit 1; }
command -v pnpm >/dev/null || { echo 'pnpm 10.18.3 é obrigatório.'; exit 1; }
if command -v systemctl >/dev/null; then
  sudo systemctl start postgresql redis-server 2>/dev/null || true
fi
pg_isready -h localhost -p 5432 >/dev/null 2>&1 || { echo 'PostgreSQL não está disponível em localhost:5432.'; exit 1; }
redis-cli ping >/dev/null 2>&1 || { echo 'Redis não está disponível em localhost:6379.'; exit 1; }
[ -f .env ] || cp .env.example .env
ln -sf ../../.env apps/api/.env
pnpm --filter @attocrm/api prisma:generate
pnpm --filter @attocrm/api exec prisma migrate deploy
pnpm db:seed
exec pnpm dev
