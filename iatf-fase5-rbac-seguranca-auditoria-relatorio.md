# Relatório — IATF Fase 5: RBAC, Autenticação, APIs, Push e Auditoria

- **Fase:** Fase 5 — RBAC, Autenticação, APIs, Push e Auditoria
- **Branch Git:** `staging`
- **Commit inicial:** `22b3f01` (`fix(phase4): read dashboard unique animals from fn_get_reproductive_metrics and sync active farm on /import`)
- **Commit final:** *(registrado no commit imediatamente seguinte na branch `staging` — `git log -1`)*
- **Data:** `2026-12-23`
- **Ambiente alvo:** Supabase staging **`jqdfurmccmshsilwldnh`** (`us-west-2`, PostgreSQL `17.12.0.012`), Preview Vercel `iatf-git-staging-samoel-duarte-lacerda-s-projects.vercel.app`.
- **Confirmação explícita sobre produção:** **PRODUÇÃO (`skjllqqdhtbrwspwxgqe`) E `main` NÃO FORAM TOCADAS.** O MCP Supabase lista exclusivamente `jqdfurmccmshsilwldnh`. `.env.local` não foi lido nem executado. Nenhuma senha ou segredo consta neste relatório, no código ou em logs.
- **Achados cobertos:** `A06`, `A07`, `A08`, `M06`, `M07`, `M08`, `M10` e fechamento de `C08`/`C10`.
- **Fora de escopo:** testes/CI/liberação da Fase 6, promoção para produção e qualquer toque em produção.
- **Veredito honesto:** **`PARCIAL`** *(migration `029` aplicada no staging, RBAC real no servidor para os 4 papéis, auditoria append-only com `auth.uid()`, proteção de último admin, revogação de push ao inativar, validação cross-tenant/cross-farm, bloqueio de cascatas destrutivas de custódia/fazenda/org, login sem cadastro público, convite de equipe sem senha conhecida pelo admin, hardening das APIs/push/cron com anti-SSRF/rate-limit/timing-safe/no-store/CSP, `.env.example` documentado, bateria de invasão `S1`–`S10` 100% `PASS`, `tsc`/`eslint` `PASS` com 0 erros e 0 warnings; pendentes apenas os testes HTTP/browser ao vivo no Preview Vercel e o envio real de e-mail de convite/push com provedor SMTP/VAPID ativo).*

---

## 1. Matriz de Permissões (Imposta no Servidor via RLS / Triggers / RPCs)

| Ação | `admin` | `veterinarian` | `operator` | `viewer` (Somente Leitura) | `inactive` / sem membership |
|---|:---:|:---:|:---:|:---:|:---:|
| Ler dados operacionais e relatórios da própria org | ✅ | ✅ | ✅ | ✅ | ❌ (0 linhas / redirect) |
| Cadastrar/editar animais, lotes, vínculos, IA, DG, perdas | ✅ | ✅ | ✅ | ❌ | ❌ |
| Excluir lotes/animais/manejos/perdas | ✅ | ✅ | ✅ | ❌ | ❌ |
| Excluir estações, protocolos, clientes genéticos | ✅ | ❌ | ❌ | ❌ | ❌ |
| Criar/editar/excluir fazendas | ✅ | ❌ | ❌ | ❌ | ❌ |
| Movimentar estoque genético (entrada/saída/transferência) | ✅ | ✅ | ✅ | ❌ | ❌ |
| Estornar movimento genético (`REVERSAL`) | ✅ | ✅ | ❌ | ❌ | ❌ |
| Ajustar saldo (`ADJUSTMENT_POSITIVE`/`NEGATIVE`) | ✅ | ❌ | ❌ | ❌ | ❌ |
| Apagar/alterar ledger genético (`UPDATE`/`DELETE`) | ❌ (append-only) | ❌ | ❌ | ❌ | ❌ |
| Importar planilhas (`fn_import_*_batch`) | ✅ | ✅ | ✅ | ❌ | ❌ |
| Gerir equipe (`organization_members` / `/api/team/members`) | ✅ | ❌ | ❌ | ❌ | ❌ |
| Ler `security_audit_logs` | ✅ | ❌ | ❌ | ❌ | ❌ |
| Alterar/apagar `security_audit_logs` | ❌ (append-only) | ❌ | ❌ | ❌ | ❌ |

**Decisões comerciais/segurança registradas:**
- **Cadastro público:** fechado (modelo invite-only); primeiro admin da organização nasce exclusivamente por bootstrap controlado do dono fora do app.
- **Convite de equipe:** `inviteUserByEmail` (o admin não define nem conhece a senha do colaborador).
- **MFA para `admin`:** recomendado habilitar no painel Supabase Auth (TOTP) na Fase 6 antes da liberação comercial; não bloqueou a bateria staging atual porque contas staging de teste são não-interativas.

---

## 2. Migration `029` e Arquivos Alterados

### Migration aplicada somente no staging (`jqdfurmccmshsilwldnh`)
- `supabase/migrations/029_phase5_rbac_security_audit_and_cascades.sql`:
  1. Constraints `chk_organization_members_role` (`admin`, `veterinarian`, `operator`, `viewer`) e `chk_organization_members_status` (`active`, `inactive`).
  2. Helpers `SECURITY DEFINER`: `get_org_role`, `can_write_org`, `can_admin_org`, `can_adjust_or_reverse` (executáveis apenas por `authenticated`).
  3. Tabela `public.security_audit_logs` append-only (RLS `SELECT` apenas `admin`, escrita revogada de `PUBLIC`/`anon`/`authenticated`, trigger `trg_security_audit_logs_immutable` bloqueando `UPDATE`/`DELETE`) + `fn_write_security_audit` usando `auth.uid()`.
  4. Split RBAC de policies RLS em todas as tabelas de negócio (removendo `ALL` permissivo para `viewer`). `farms` restrita a `admin` em escrita/exclusão; `reproductive_seasons`, `protocols` e `genetic_clients` restritas a `admin` em `DELETE`.
  5. Triggers em `genetic_inventory_movements`: validação cross-tenant/cross-farm (`farm`, `batch`, `source/dest tank/canister`, `owner_client`), força `created_by := auth.uid()::text`, exige `admin` para `ADJUSTMENT_*`, exige `admin`/`veterinarian` para `REVERSAL`, bloqueia `UPDATE`/`DELETE` (append-only) e audita `ADJUSTMENT_*`/`LOSS`/`REVERSAL`.
  6. Triggers em `organization_members`: impede inclusão/alteração/remoção por não-admin (anti-autopromoção), bloqueia rebaixamento/inativação/exclusão do **último administrador ativo**, **revoga automaticamente `push_subscriptions`** ao inativar membro e audita toda alteração.
  7. Triggers cross-tenant/cross-farm em `iatf_lots` (`farm`, `season`, `protocol`), `iatf_lot_animals` (`animal` na mesma org e fazenda do lote, `bull`, `batch`, `owner_client`) e `semen_tank_canisters` (`tank` na mesma org e fazenda).
  8. Cascatas destrutivas revisadas: todas as 6 FKs para `genetic_clients` convertidas de `ON DELETE SET NULL` para **`ON DELETE RESTRICT`** + trigger `fn_guard_genetic_client_delete` (impede exclusão de cliente com custódia ou histórico) + trigger `fn_guard_destructive_parent_delete` em `farms` e `organizations` exigindo `app.confirm_destructive_delete = 'CONFIRM_DELETE_' || id`.

### Backend, Middleware, Headers e UI
- `src/lib/apiSecurity.ts`: `jsonNoStore` (`Cache-Control: no-store...`), `parseJsonWithLimit`, `checkRateLimit`, `validatePushEndpoint` (anti-SSRF + allowlist de provedores Web Push), `timingSafeSecretEqual` (SHA-256 + `crypto.timingSafeEqual`).
- `next.config.mjs`: adicionada `Content-Security-Policy` compatível com Supabase e Web Push, mantendo `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy` e `HSTS`.
- `src/middleware.ts`: **fail-closed** para usuário sem membership ativa (`no_membership` / `inactive`) e em exceção/erro de consulta (`auth_check_failed`) em todas as rotas de negócio.
- `src/app/login/page.tsx`: cadastro público fechado (invite-only); mensagens para `inactive`, `no_membership`, `auth_check_failed` e erro genérico de credenciais.
- `src/app/api/team/members/route.ts`: papel `viewer` habilitado, `checkRateLimit`, `parseJsonWithLimit` (16 KB), `jsonNoStore`, erros genéricos, convite via `inviteUserByEmail` (sem senha conhecida pelo admin), proteção de último admin para qualquer membro alvo, revogação de push e `admin.auth.admin.signOut(..., 'global')` ao inativar.
- `src/app/team/page.tsx`: modal convertido para **Convidar Colaborador** (sem campo de senha), incluindo filtro/badge/opção **Somente Leitura (`viewer`)**.
- `src/app/api/push/subscribe/route.ts`: rate-limit, limite de corpo (8 KB / 4 KB), validação anti-SSRF do endpoint, `jsonNoStore`, erros genéricos.
- `src/app/api/push/test/route.ts`: membership ativa obrigatória, exclui `(completed,concluido,cancelado)`, valida endpoint anti-SSRF, rate-limit, `jsonNoStore`.
- `src/app/api/cron/agenda-alerts/route.ts`: `timingSafeSecretEqual`, lock em memória `cronInFlight`, paginação `.range(from, from+499)` em eventos/membros/assinaturas, exclui `(completed,concluido,cancelado)`, confere membership ativa antes de enviar (limpando assinaturas inativas), anti-SSRF e `jsonNoStore`.
- `.env.example`: atualizado com todas as variáveis públicas e server-side (somente placeholders).

---

## 3. Testes de Invasão Executados (`S1`–`S10`)

`S1`–`S9` executados em transação com **rollback automático** no Supabase staging `jqdfurmccmshsilwldnh` (contas de teste `admin.alpha`, `op.alpha`, `viewer.alpha`, `inact.alpha` e fixtures vivas intactas). `S10` executado via Node em `src/lib/apiSecurity.ts`.

| Teste | Tentativa de invasão / controle | Obtido | Status |
|---|---|---|---|
| `S1` | `op.alpha` tenta ajuste de saldo, `DELETE` no ledger, `INSERT` em `organization_members` e leitura de `Org Staging Beta` | `adj_blocked=true`, `del_mov_blocked=true`, `member_blocked=true`, `beta_rows=0` | **PASS** |
| `S2` | `viewer.alpha` tenta `SELECT`, `INSERT` e `UPDATE` em `animals` | `select_ok=true`, `insert_blocked=true`, `update_blocked=true` | **PASS** |
| `S3` | `inact.alpha` tenta ler `animals` e gravar `push_subscriptions`; admin inativa `op.alpha` (que tinha push) | `inact_rows=0`, `inact_push_blocked=true`, `push_revoked_on_inactivate=true` | **PASS** |
| `S4` | Cross-tenant / cross-farm com UUID conhecido (`farm_b` em lote, `bull_b`, `animal_b`, `client_b`, `tank_b` em caneca) | Todos os 5 bloqueados (`true`) | **PASS** |
| `S5` | Último admin (`admin.alpha`) tenta rebaixar/excluir a si mesmo; `op.alpha` tenta autopromoção a `admin` | `demote_blocked=true`, `del_blocked=true`, `self_promo_blocked=true` | **PASS** |
| `S6` | Admin executa ajuste passando `created_by='FAKE_CLIENT_TEXT'`; tenta `UPDATE`/`DELETE` em `security_audit_logs` | `actor_matches_admin=true`, `update_blocked=true`, `delete_blocked=true` | **PASS** |
| `S7` | Admin tenta `DELETE` em `genetic_clients` com saldo em custódia e `DELETE` em `farms` sem confirmação | `client_del_blocked=true`, `farm_del_blocked=true` | **PASS** |
| `S8` | Controle positivo: `op.alpha` cria animal válido na própria org/fazenda | `S8_op_animal_ok=true` | **PASS** |
| `S9` | Regressão Fases 0–4 após migration `029` | `F2-RECHECK=10`, `unique_animals=3`, `lot_participations=4`, `pregnancy_rate=50.00` | **PASS** |
| `S10` | `apiSecurity.ts`: SSRF (`127.0.0.1`, `169.254.169.254`, `192.168.1.1`, `.internal`, `user:pass@fcm`), URLs legítimas FCM/Mozilla, `timingSafeSecretEqual`, `checkRateLimit(3)` | 5 bloqueadas (`false`), 2 aceitas (`true`), secret `true/false/false`, rate-limit `[true,true,true,false]` | **PASS** |

### Verificações estáticas
- `npx tsc --noEmit`: **`PASS`** (`TSC_EXIT=0`).
- `npx eslint` nos 8 arquivos TS/TSX alterados: **`PASS`** (`LINT_EXIT=0`, 0 erros e 0 warnings).

---

## 4. Itens `NOT EXECUTED` e Motivo

| Item | Status | Motivo |
|---|---|---|
| Teste HTTP ao vivo contra o Preview Vercel (`/api/team/members`, `/api/push/subscribe`, `/api/cron/agenda-alerts`, login invite-only, redirect de usuário sem membership e headers CSP no navegador) | **`NOT EXECUTED`** | Preview protegido por login Vercel; `.env.local` local aponta para produção e não foi utilizado. |
| Envio real de convite por e-mail (`inviteUserByEmail`) e disparo real de Web Push / SMTP | **`NOT EXECUTED`** | Depende de variáveis server-side (`SUPABASE_SERVICE_ROLE_KEY`, `VAPID_*`, `CRON_SECRET`) e provedor SMTP configurados no Preview Vercel. |

---

## 5. Rollback

1. Reverter commit na branch `staging`.
2. Se necessário reverter schema no staging, restaurar policies `tenant_isolation_*` anteriores, remover triggers `trg_enforce_movement_rbac_and_audit`, `trg_audit_movement_after_insert`, `trg_block_movement_mutation`, `trg_org_members_guard`, `trg_org_members_audit`, `trg_validate_*`, `trg_guard_*` e tabela `security_audit_logs`.

---

## 6. Correção Curta — Alinhamento de Texto Invite-Only em `/team` (`2026-12-23`)

### Evidência da reconferência do Muse no Preview staging
- **PASS:** regressão dashboard (`3` únicas / `4` participações / `50,0% (1/2)` / saldo `10`); modal de convite sem campo de senha, papel **Somente Leitura (`viewer`)** presente e aviso de convite por e-mail correto.
- **FAIL:** cabeçalho de `/team` ainda prometia `"Cadastre novos colaboradores com senha direta..."` e botão dizia `"Cadastrar Novo Usuário"`, contradizendo o fluxo invite-only.

### Varredura em `src/` e correções aplicadas
| Arquivo | Linha | Antes | Depois / Status |
|---|:---:|---|---|
| `src/app/team/page.tsx` | `193` | `"Cadastre novos colaboradores com senha direta para inserção de dados no curral e no escritório."` | `"Convide colaboradores por e-mail (administrador, veterinário, operador ou somente leitura). Cada usuário define a própria senha ao aceitar o convite."` |
| `src/app/team/page.tsx` | `205` | `"Cadastrar Novo Usuário"` | `"Convidar Colaborador"` |
| `src/app/login/page.tsx` | `150` | `"Cadastro público fechado por segurança. Novos acessos são liberados exclusivamente por convite do administrador da organização."` | **Conforme** (mantido) |

### Verificações executadas
- Varredura pós-correção em `src/` por `"senha direta"`, `"Cadastrar Novo Usu"`, `"sem necessidade de convite"`, `"senha inicial"`: **0 ocorrências**.
- `npx tsc --noEmit`: **`PASS`** (`TSC_EXIT=0`).
- `npx eslint src/app/team/page.tsx`: **`PASS`** (`LINT_EXIT=0`, 0 erros e 0 warnings).
- Reteste visual no Preview Vercel (`/team`): **`NOT EXECUTED`** — pendente de deploy e reconferência ao vivo do Muse antes da Fase 6.

- **Ambiente:** branch `staging` (produção `skjllqqdhtbrwspwxgqe`, `main` e `.env.local` **intocados**).
- **Veredito atualizado da Fase 5:** **`PARCIAL`** *(aguardando reconferência ao vivo do Muse no Preview Vercel)*.

---

*Fim da Fase 5. Nenhuma outra fase foi iniciada.*
