# Decisões

- O WA-AKG não é banco de dados nem interface operacional do CRM.
- Todos os valores usam `Decimal(14,2)` no PostgreSQL.
- A atribuição de conversa usa a coluna `version` e `updateMany` condicional como bloqueio otimista.
- Contatos anonimizados preservam auditoria e bloqueiam novos envios.
