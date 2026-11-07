<div align="center">

# ATRIUM

### O workspace jurídico local-first para operar um escritório com clareza, segurança e supervisão humana.

[![Node.js 24](https://img.shields.io/badge/Node.js-24%2B-3c873a?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![License MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Local-first](https://img.shields.io/badge/arquitetura-local--first-344955)](#princípios)
[![AES-256-GCM](https://img.shields.io/badge/dados-AES--256--GCM-5d6b73)](#segurança)

</div>

O **ATRIUM** reúne a operação de um escritório de advocacia brasileiro em um único ambiente: processos, publicações, clientes, CRM, tarefas, agenda, documentos, financeiro, auditoria e integrações judiciais supervisionadas. A plataforma foi desenhada para manter o escritório no controle: a IA apoia o trabalho, mas não pratica atos jurídicos nem substitui a revisão profissional.

## Por que ATRIUM

- **Contexto conectado:** processos, contatos, publicações, tarefas e documentos permanecem relacionados à mesma fonte canônica.
- **Local-first:** o escritório controla o diretório de dados, os backups e a operação local.
- **Supervisão por padrão:** importações, enriquecimentos, IA e consultas judiciais possuem revisão explícita.
- **Leitura judicial conservadora:** DJEN, DataJud e portais podem apoiar descoberta e consulta; ciência, assinatura, protocolo e confirmação de prazos continuam humanos.

## Funcionalidades

| Área | Entrega |
| --- | --- |
| Operação | Dashboard, agenda, notificações, tarefas, Kanban e busca global (`Ctrl/Cmd + K`) |
| Núcleo jurídico | Processos por CNJ, partes, movimentos, publicações, intimações e relações com clientes |
| Relacionamento | Contatos, CRM, oportunidades, responsáveis e histórico de atendimento |
| Documentos | Acervo privado, upload/download, preview, OCR local, extração de texto e busca full-text |
| Financeiro | Honorários, despesas, custas, reembolsos, RPV/alvarás e vínculos processuais |
| Assistência | Gemini opcional, biblioteca de prompts e contexto minimizado, sempre com revisão humana |
| Integrações | DJEN, DataJud, portais, A1, PJeOffice, TOTP, SMTP e calendário externo |
| Governança | RBAC, auditoria, backups cifrados e diagnóstico operacional |

## Comece em poucos minutos

### Windows

Baixe o código ou uma release, extraia em uma pasta local e execute `ATRIUM.bat`. O inicializador verifica Node.js 24+, Corepack, pnpm e Chromium e abre `http://127.0.0.1:4173`. Para um diagnóstico sem alterar dados, use `ATRIUM.bat --doctor`.

### Instalação manual

```bash
git clone https://github.com/escritoriogabriel/AttoCRM.git
cd AttoCRM
corepack pnpm install --frozen-lockfile
corepack pnpm exec playwright install chromium
corepack pnpm start
```

Abra `http://127.0.0.1:4173`, crie o administrador e siga o onboarding. Para a primeira validação, cadastre um contato, um processo por CNJ, uma tarefa e confira a publicação no workspace.

## Dados e segurança

O estado jurídico usa armazenamento canônico com gravação atômica e proteção criptográfica; sessões usam cookies HttpOnly/SameSite, CSRF e RBAC; backups `.atrium-backup` incluem checksum e snapshot de segurança antes da restauração. Blobs documentais, credenciais judiciais e chaves de IA não são expostos ao frontend como dados públicos.

**Nunca** coloque credenciais, certificados, chaves Gemini, TOTP ou dados de clientes em commits, screenshots, issues ou READMEs. Consulte [`SECURITY.md`](.github/SECURITY.md) e [`specs/security-boundaries.md`](specs/security-boundaries.md).

## Limites importantes

O ATRIUM não dá ciência, assina, peticiona, protocola, contorna CAPTCHA/2FA ou confirma prazos automaticamente. Serviços externos podem exigir autenticação, consentimento, TOTP, certificado ou intervenção humana. A disponibilidade de DJEN, DataJud, BrasilAPI, ViaCEP, Gemini, SMTP e portais não é controlada pelo projeto.

## Desenvolvimento e validação

```bash
corepack pnpm check
corepack pnpm test:smoke
corepack pnpm test:security
corepack pnpm test
```

O repositório inclui testes de contrato, segurança, integração, acessibilidade e verificações visuais. A linha de base desta revisão passou no `pnpm check`, com **344 arquivos JavaScript/MJS** aprovados na checagem sintática.

## Documentação

- [`docs/QUICK_START.md`](docs/QUICK_START.md) — primeiros 10 minutos
- [`docs/INSTALLATION.md`](docs/INSTALLATION.md) — instalação, atualização e integrações
- [`docs/USER_MANUAL.md`](docs/USER_MANUAL.md) — operação diária
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — arquitetura
- [`specs/README.md`](specs/README.md) — contratos do produto
- [`docs/CHANGELOG.md`](docs/CHANGELOG.md) — histórico de mudanças

## Licença

Distribuído sob a [licença MIT](LICENSE).
