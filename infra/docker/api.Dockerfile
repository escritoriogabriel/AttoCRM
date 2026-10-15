FROM node:22-alpine
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/package.json
COPY packages/whatsapp-provider/package.json packages/whatsapp-provider/package.json
COPY packages/types/package.json packages/types/package.json
RUN pnpm install --no-frozen-lockfile
COPY . .
RUN pnpm --filter @attocrm/api prisma:generate && pnpm --filter @attocrm/api build
EXPOSE 3001
CMD ["sh", "-c", "pnpm --filter @attocrm/api prisma:push && pnpm --filter @attocrm/api prisma:seed && node apps/api/dist/main.js"]
