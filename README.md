<div align="center">

# AttoCRM

### Gestão jurídica local-first para escritórios que precisam transformar informação em operação.

[![Node.js 24](https://img.shields.io/badge/Node.js-24%2B-3c873a?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![License MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Local-first](https://img.shields.io/badge/arquitetura-local--first-344955)](#arquitetura-e-princípios)
[![AES-256-GCM](https://img.shields.io/badge/dados-AES--256--GCM-5d6b73)](#segurança-e-governança)

</div>

O **AttoCRM** é um workspace jurídico para escritórios brasileiros. Ele conecta processos, publicações, clientes, relacionamento, tarefas, agenda, documentos, financeiro e integrações supervisionadas em um único ambiente operacional.

A plataforma foi desenhada para preservar contexto, reduzir retrabalho e manter o profissional no controle. Recursos de automação e inteligência artificial apoiam a rotina, mas não substituem a conferência humana nem praticam atos jurídicos em nome do escritório.

## O que o AttoCRM resolve

Um escritório costuma distribuir informações entre planilhas, mensagens, calendários, pastas e sistemas isolados. O AttoCRM organiza esses elementos em relações canônicas:

- um processo pode se relacionar ao cliente, às partes, às publicações, às tarefas e aos documentos correspondentes;
- uma publicação pode originar uma tarefa explicitamente revisada pelo profissional;
- uma oportunidade de atendimento pode evoluir para um relacionamento de cliente sem duplicar cadastros;
- dados externos podem enriquecer registros sem apagar silenciosamente informações curadas pelo escritório.

## Módulos principais

| Área | Capacidades |
| --- | --- |
| **Dashboard** | Indicadores operacionais, agenda, prioridades, publicações e pendências relevantes. |
| **Processos** | Cadastro por número CNJ, partes, classe, assunto, órgão, comarca, movimentos e vínculos. |
| **Publicações** | Leitura integral, filtros, triagem, tratamento e criação explícita de tarefas. |
| **Contatos e clientes** | Cadastro unificado, papéis, vínculos, reconciliação assistida e histórico. |
| **CRM** | Oportunidades, etapas de atendimento, origem, responsáveis e acompanhamento. |
| **Tarefas e Kanban** | Fluxo visual, responsáveis, datas, apontamentos e relação com processos. |
| **Agenda** | Compromissos, tarefas, prazos confirmados e calendário externo opcional. |
| **Documentos** | Acervo privado, upload, download, preview, extração de texto e OCR local configurável. |
| **Financeiro** | Honorários, despesas, custas, reembolsos, RPV/alvarás e vínculos processuais. |
| **Busca global** | Pesquisa rápida sobre entidades e conteúdos textuais indexáveis com `Ctrl + K` ou `Cmd + K`. |
| **Auditoria** | Registro de ações relevantes, filtros e exportação local. |
| **Assistência por IA** | Contexto minimizado, biblioteca de prompts e integração opcional com modelo configurado pelo administrador. |
| **Integrações** | DJEN, DataJud, portais, certificado A1, PJeOffice, TOTP, SMTP e calendário externo. |

## Arquitetura e princípios

### Interface operacional

A interface V2 é a única interface oferecida ao usuário. A camada Classic permanece interna e atende somente a contratos de compatibilidade do código.

### Local-first

O ambiente local é o modo principal de operação. O escritório controla o diretório de dados, os backups e a disponibilidade do runtime, sem depender de um serviço web para acessar o núcleo da informação.

### Fonte única de verdade:

Entidades e relações são mantidas em um Store canônico. Índices de busca, enriquecimentos e visualizações são derivados e reconstruíveis; não devem criar cópias funcionais concorrentes.

### Supervisão humana

Importações, reconciliações, enriquecimentos, sugestões da IA e consultas judiciais são apresentadas para revisão. O sistema não transforma uma hipótese em fato nem uma correspondência em identidade confirmada sem autoridade suficiente.

### Integrações judiciais conservadoras

As integrações podem apoiar autenticação supervisionada, verificação de saúde, descoberta e leitura de publicações ou movimentos. Ciência, assinatura, peticionamento, protocolo e confirmação automática de prazos não fazem parte do fluxo automatizado.

## Primeiros passos

### Windows

Baixe o código ou uma release, extraia-o para uma pasta local e execute:

```powershell
AttoCRM.bat
```

O inicializador verifica Node.js 24+, Corepack, pnpm e Chromium e abre `http://127.0.0.1:4173`. Para executar um diagnóstico sem alterar dados:

```powershell
AttoCRM.bat --doctor
```


### Instalação manual

```bash
git clone https://github.com/escritoriogabriel/AttoCRM.git
cd AttoCRM
corepack pnpm install --frozen-lockfile
corepack pnpm exec playwright install chromium
corepack pnpm start
```

Abra `http://127.0.0.1:4173`, crie o primeiro administrador e configure a identidade do escritório. Para uma validação rápida, cadastre um contato, registre um processo por CNJ, consulte Publicações e crie uma tarefa vinculada.

## Segurança e governança

O AttoCRM foi estruturado para reduzir exposição de dados jurídicos sensíveis:

- estado persistido com gravação atômica e proteção criptográfica;
- backups cifrados com checksum SHA-256 e snapshot de segurança antes da restauração;
- sessões protegidas por cookie HttpOnly/SameSite, CSRF e RBAC;
- blobs documentais privados, sem publicação como arquivos estáticos;
- credenciais judiciais, certificados, tokens e chaves de IA fora do Store jurídico do frontend;
- auditoria de ações relevantes e diagnóstico operacional;
- nenhum segredo real deve ser armazenado no Git, em screenshots ou em issues.

Leia [`SECURITY.md`](.github/SECURITY.md) e [`specs/security-boundaries.md`](specs/security-boundaries.md) antes de configurar integrações ou preparar uma demonstração.

## Inteligência artificial

A IA é opcional e assistiva. Quando configurada, pode apoiar respostas, minutas, classificação e enriquecimento contextual, sempre com minimização de contexto e revisão profissional.

O AttoCRM não deve ser usado para aceitar automaticamente uma conclusão jurídica, confirmar prazo, definir identidade de uma pessoa, enviar uma manifestação ou praticar qualquer ato oficial. A responsabilidade pela decisão e pela conferência permanece com o profissional.

## Limitações conhecidas

- DJEN, DataJud, BrasilAPI, ViaCEP, Gemini, SMTP e portais dependem de serviços externos.
- Portais podem exigir login, consentimento, certificado, TOTP, CAPTCHA ou intervenção humana.
- Consulta externa de identidade por CPF não é configurada por padrão.
- Integrações judiciais são orientadas a leitura e descoberta supervisionadas.
- Colaboração simultânea, assinatura digital, editor DOCX completo e versionamento jurídico automático podem não estar disponíveis em todas as áreas do produto.

## Desenvolvimento e validação

Requisitos principais:

- Node.js 24 ou superior;
- Corepack e pnpm 11.19.0;
- Chromium instalado pelo Playwright para os fluxos que exigem navegador.

Comandos úteis:

```bash
corepack pnpm install --frozen-lockfile
corepack pnpm check
corepack pnpm test:smoke
corepack pnpm test:security
corepack pnpm test
```

A checagem de sintaxe validada nesta revisão aprovou **344 arquivos JavaScript/MJS**. O repositório também contém testes de contrato, segurança, integração, acessibilidade e verificação visual.

## Estrutura do repositório

```text
├── server.mjs              # runtime HTTP local
├── index.html              # shell da aplicação
├── js/                     # interface e módulos de produto
├── css/                    # estilos e sistema visual
├── lib/                    # serviços, segurança, Store e integrações
├── collector/              # coletores e sidecars supervisionados
├── scripts/                # instalação, migrações e diagnósticos
├── docs/                   # instalação, manual e arquitetura
├── specs/                  # contratos canônicos do produto
└── tests/                  # testes unitários, integração e UI
```

## Documentação

- [`docs/QUICK_START.md`](docs/QUICK_START.md) — primeiros 10 minutos
- [`docs/INSTALLATION.md`](docs/INSTALLATION.md) — instalação, atualização e integrações
- [`docs/USER_MANUAL.md`](docs/USER_MANUAL.md) — operação diária
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — arquitetura técnica
- [`specs/README.md`](specs/README.md) — contratos do produto
- [`docs/CHANGELOG.md`](docs/CHANGELOG.md) — histórico de mudanças
- [`.github/SECURITY.md`](.github/SECURITY.md) — comunicação de segurança

## Licença

Distribuído sob a [licença MIT](LICENSE).
