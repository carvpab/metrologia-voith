# Supabase — Estrutura, Políticas e Operação

Este diretório existe para versionar o **schema SQL, políticas RLS e funções RPC** do backend Supabase usado pelo aplicativo. O código do app é estático e não contém o schema do banco; por isso, sem estes arquivos, qualquer reconstrução do backend depende de acesso direto ao painel Supabase.

## O que precisa ser versionado aqui

1. **Schema e migrações** (`supabase/migrations/*.sql` ou `supabase/schema.sql`):
   - Tabelas (`voith_instrument_requests`, `voith_panel_settings`, tabelas internas usadas pelas RPCs etc.).
   - Índices, constraints e triggers.
   - Funções RPC: `voith_load_state`, `voith_rpc`, `voith_manage_request`, `voith_save_panel_setting` e demais funções chamadas pelo app.
   - Políticas de Row Level Security (RLS) e grants/revokes.
2. **Função Edge** `voith-ai-proxy` (código-fonte sem os secrets), se ela for mantida no Supabase.
3. **Checklist de segurança**:
   - RLS habilitado em todas as tabelas expostas via PostgREST.
   - `voith_rpc` validando sessão/token e permissões por ação (nunca confiar apenas no cliente).
   - `voith_instrument_requests`: INSERT público apenas com campos permitidos e validação de tamanho; SELECT/UPDATE/DELETE restritos a operadores autenticados.
   - Rate limit/lockout para login e para o formulário público (`solicitar.html`).
   - Chaves `service_role`/secretas **nunca** no repositório (já cobertas por `.gitignore` em `.env*`).
   - Separar projeto de **staging** do projeto de produção antes de testar migrações.

## Como exportar o estado atual (produção) com segurança

Use a Supabase CLI em uma máquina confiável, com a string de conexão do banco em variável de ambiente (não commite a URL com senha):

```powershell
$env:SUPABASE_DB_URL = "postgresql://postgres:<SENHA>@db.<PROJECT_REF>.supabase.co:5432/postgres"

# Estrutura completa (tabelas, funções, policies, triggers)
npx supabase db dump --db-url $env:SUPABASE_DB_URL -f supabase/schema.sql

# Apenas roles/grants (opcional; revise antes de versionar)
npx supabase db dump --db-url $env:SUPABASE_DB_URL --role-only -f supabase/roles.sql
```

Depois, **revise o diff** de `supabase/schema.sql` antes de commitar. Dumps de dados (`*.dump`, backups) não devem ir para o repositório; o `.gitignore` permite apenas `supabase/**/*.sql`.

Se preferir migrações incrementais a partir do schema atual:

```powershell
npx supabase migration new baseline
# copie/ajuste o SQL revisado em supabase/migrations/<timestamp>_baseline.sql
```

## Como validar em staging

1. Crie um projeto Supabase separado para staging (plano gratuito serve para testes).
2. Aplique as migrações com `npx supabase db push` apontando para o projeto de staging.
3. Configure no app local (ou em um build de teste) `SUPABASE_URL`/`SUPABASE_KEY` de staging; nunca aponte testes destrutivos para a produção.
4. Rode os fluxos de leitura e escrita (login, cautela, solicitação pública, RPC de status, telemetria) e confirme que as políticas RLS bloqueiam acessos indevidos.
5. Só então gere uma migração para produção.

## Riscos conhecidos que dependem deste backend

- Sessão/token e senha são validados por RPC; o cliente não deve ser a única barreira de autorização.
- Não há rate limit de login nem CAPTCHA no formulário público enquanto isso não for configurado no servidor/Edge.
- Observabilidade externa (Sentry/telemetria central), Web Push e notificações por e-mail/Teams exigem credenciais e decisão de arquitetura fora do escopo do app estático.
- `version.json` (`webVersion`/`nativeVersion`) e `APP_VERSION` (16.x no `index.html`) são independentes; unificar exige decisão operacional.
- `voith_load_state` retorna o estado completo (instrumentos + histórico + baixas) a cada leitura. Não existe endpoint leve de versão/revisão para polling incremental; o cliente usa Realtime WebSocket + polling de fallback e ressincroniza ao voltar de aba oculta, mas cada checagem de estado ainda baixa o snapshot inteiro. Um endpoint `voith_state_version` (ou parâmetro `since_rev`) exige migração no backend.
