# Relatório — IATF Fase 0: Contenção, Baseline e Verdade Reproduzível

- **Fase:** Fase 0 — Contenção, Baseline e Verdade Reproduzível
- **Branch Git:** `staging`
- **Commit inicial:** `2729f3fea2cb9623b7f17ff5a386240bd5718f24` (`2729f3f`)
- **Commit final:** `da5b4e3c21b5666b384f6477414eedcbeb021f00` (`da5b4e3`) + adendo `021` (consulte `git log -1` na branch `staging`)
- **Data:** `2026-12-23`
- **Ambiente de banco usado:** Supabase staging **`jqdfurmccmshsilwldnh`** (`us-west-2`, PostgreSQL `17.12.0.012`), inicialmente **100% vazio** (`list_tables(public) = []`).
- **Preview Vercel:** `iatf-git-staging-samoel-duarte-lacerda-s-projects.vercel.app` (protegido por login Vercel).
- **Confirmação explícita sobre produção:** **PRODUÇÃO NÃO FOI TOCADA.** O servidor MCP Supabase está apontado exclusivamente para o projeto staging `jqdfurmccmshsilwldnh` (confirmado via `list_projects`). Nenhum comando de escrita, migration, leitura ativa ou promoção de deploy foi executado contra produção (`skjllqqdhtbrwspwxgqe`). No adendo de 23/12/2026 foram utilizadas apenas as definições literais já extraídas por Samoel e coladas no prompt. **Aviso operacional:** `f:\IATF\.env.local` local ainda aponta para `skjllqqdhtbrwspwxgqe.supabase.co` e **não** foi lido nem executado nesta fase (nem `npm run dev` foi rodado).
- **Veredito honesto:** **`PARCIAL`**
  - *Por que não `PASS` completo?* Porque, embora todo o schema staging (`001`–`021`) esteja de pé e fiel à baseline de produção (incluindo `input_losses` alinhada e as 2 triggers/funções literais testadas), com **18/18 testes SQL de segurança `PASS`** e **5/5 testes SQL de triggers `PASS`**, **3 itens permanecem `NOT EXECUTED`** por limites do ambiente/acesso desta sessão:
    1. `ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin` (sem privilégio de superuser no Supabase Cloud; apenas role `postgres` pôde ser corrigida).
    2. Testes E2E interativos em navegador no Preview Vercel (logout com fila pendente, toque em DG, D0/D9 subconjunto e troca de login), pois o Preview exige login Vercel e `.env.local` aponta para produção.
    3. Configuração de Auth Redirect URLs no painel Supabase staging e teste de rollback destrutivo das migrations `020`/`021` (sem acesso ao painel Auth via MCP).

---

## 1. Inventário e Aplicação Ordenada das Migrations no Staging Vazio (`jqdfurmccmshsilwldnh`)

- **Backup/exportação pré-mudança do staging:** O projeto `jqdfurmccmshsilwldnh` nasceu vazio (`0` tabelas em `public`, sem dados). Nenhuma exportação de dados foi necessária.
- **Estado pós-aplicação:** Todas as **21 migrations** (`001`–`009`, `009b`, `010`–`020`) aplicadas em ordem via `apply_migration`, sem pular nenhuma migration quebrada em silêncio.

| Ordem | Arquivo / Migration | Status | Erro Original / Drift em Banco Vazio | Correção Versionada na Branch `staging` |
|---|---|---|---|---|
| 1 | `001_initial_schema.sql` | `APPLIED` | Nenhum | — |
| 2 | `002_fix_rls_dev_policies.sql` | `FIXED -> APPLIED` | Referenciava tabela morta `'inseminator_scores'` (item 3) | Removida `'inseminator_scores'` do array `tables` |
| 3 | `003_add_farm_id_to_lot_stats.sql` | `FIXED -> APPLIED` | `lot_stats` referencia `l.responsible_name`, ausente em `001` | Adicionado `ALTER TABLE public.iatf_lots ADD COLUMN IF NOT EXISTS responsible_name VARCHAR(255);` |
| 4 | `004_reproductive_seasons_mgmt.sql` | `FIXED -> APPLIED` | `INSERT` dev usava `organization_id` hardcoded `'11111111-...'` (FK inexistente em banco vazio) | Guardado com `AND EXISTS (SELECT 1 FROM organizations WHERE id = '11111111-...')` |
| 5 | `005_veterinarians.sql` | `FIXED -> APPLIED` | `INSERT` dev usava `organization_id` hardcoded `'11111111-...'` (FK inexistente em banco vazio) | Guardado com `AND EXISTS (SELECT 1 FROM organizations WHERE id = '11111111-...')` |
| 6 | `006_animal_managements.sql` | `APPLIED` | Nenhum | — |
| 7 | `007_genetic_inventory_module.sql` | `APPLIED` | Nenhum (enviado sem comentários/linhas em branco para respeitar limite de payload MCP; lógica SQL idêntica) | — |
| 8 | `008_team_and_farm_freeze.sql` | `APPLIED` | Nenhum | — |
| 9 | `009_decouple_agenda_from_lots.sql` | `APPLIED` | Nenhum | — |
| 10 | `009b_create_input_losses_baseline.sql` | `NEW -> APPLIED` | `010` falha em banco vazio porque `input_losses` não existia em nenhuma migration do Git | Criada baseline mínima baseada em `010`, `AUDIT-FINAL.md` e `db.ts` (`deleteLot`); **conferir contra produção** |
| 11 | `010_fix_dashboard_metrics_and_lot_stats.sql` | `APPLIED` | Dependia de `009b` (`input_losses`) e `003` (`responsible_name`) | Aplicada após `009b` |
| 12 | `011_clean_registries_and_active_season.sql` | `FIXED -> APPLIED` | `DO` block inseria/atualizava UUID específico `'5dc2196a-cafe-4bcc-a367-8416ad85fb67'` | Guardado com `IF NOT EXISTS (SELECT 1 FROM public.organizations WHERE id = v_org_id) THEN RETURN; END IF;` |
| 13 | `012_security_rls_rbac_hardening.sql` | `APPLIED` | Nenhum (já havia sido alinhada para nomes reais da `007` e `input_losses`) | — |
| 14 | `013_data_integrity_and_main_farm_flag.sql` | `APPLIED` | Nenhum | — |
| 15 | `014_performance_indexes_and_rls_initplan.sql` | `APPLIED` | Nenhum | — |
| 16 | `015_genetic_rpcs_tenant_security.sql` | `APPLIED` | Nenhum (enviado sem comentários/linhas em branco para limite MCP; lógica SQL idêntica) | — |
| 17 | `016_offline_sync_rpcs.sql` | `APPLIED` | Nenhum | — |
| 18 | `017_fix_genetic_balances_on_conflict.sql` | `APPLIED` | Nenhum | — |
| 19 | `018_add_notes_to_animals.sql` | `APPLIED` | Nenhum | — |
| 20 | `019_push_subscriptions.sql` | `APPLIED` | Policies criadas em `{public}` sem validar `organization_id`/membership (corrigido em `020`) | Corrigido pela migration `020` |
| 21 | `020_phase0_security_hardening_and_baseline.sql` | `NEW -> APPLIED` | Hardening completo Fase 0 (grants, default privileges `postgres`, remoção de `{public}`, ledger/saldo/auditoria somente RPC, `push_subscriptions`, helper `has_org_role`, `assert_org_farm_access`) | Nova migration versionada |

*(Nota: `ROLLBACK_012_014.sql` não é migration sequencial e não foi aplicada.)*

---

## 2. Inventário de Schema, Drift e Destino de Objetos

Comparação entre o staging recém-construído (`jqdfurmccmshsilwldnh`) e a verdade auditada de produção (`AUDIT-FINAL.md` / `RELATORIO-AUDITORIA-INDEPENDENTE.md` / `PROD-PRE-MIGRATION-SNAPSHOT.md`):

- **Tabelas em `public` no staging:** **30 tabelas**, todas com `relrowsecurity = true` (`rls_enabled = true`).
- **Views em `public` no staging:** `lot_stats` e `organization_metrics` (ambas com `security_invoker = true`, somente `SELECT` para `authenticated`, zero privilégio para `anon`).
- **Funções `SECURITY DEFINER` em `public`:** 14 funções, todas com `search_path = public, pg_temp`, `anon_exec = false` (`assert_org_farm_access`, `fn_increment_semen_batch_used`, `fn_process_genetic_adjustment`, `fn_process_genetic_inbound`, `fn_process_genetic_outbound`, `fn_process_genetic_reversal`, `fn_process_genetic_transfer`, `fn_process_genetic_usage_iatf`, `fn_record_nitrogen_measurement`, `freeze_farm`, `get_user_org_ids`, `handle_new_user_onboarding` com `auth_exec = false`, `has_org_role`, `is_org_admin`, `unfreeze_farm`). *(Nota: `has_org_role` foi adicionada em `020`, totalizando 15 funções.)*
- **Triggers atuais no staging:** apenas `auth.users -> on_auth_user_created -> handle_new_user_onboarding()`.
- **Policies `{public}` / duplicadas:** **0** após migration `020`.
- **Privilégios `anon` em tabelas/views/sequências/funções de `public`:** **0** após migration `020`.
- **Privilégios `TRUNCATE`, `TRIGGER`, `REFERENCES` para `authenticated`:** **0** em todas as 30 tabelas e 2 views após migration `020`.

### Tabela de Drift e Destino

| Objeto | Estado em Produção (Auditoria) | Estado no Staging | Destino na Fase 0 |
|---|---|---|---|
| `public.input_losses` | 10 colunas (`id`, `organization_id`, `lot_id`, `animal_id`, `input_type`, `quantity`, `reason`, `loss_date`, `recorded_by`, `created_at`) — sem `farm_id` | Criada em `009b` (com `farm_id` extra); corrigida em `021` (`DROP COLUMN IF EXISTS farm_id`) | **Alinhada literalmente com produção** via migration `021` (sem reescrever `009b`) |
| `public.inseminator_scores` | Não existe em produção | Não existe; zero ocorrências em `src/` | **Referência morta removida** de `002_fix_rls_dev_policies.sql` |
| `iatf_lots.responsible_name` | Existe no live, ausente em `001` | Adicionada via `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` em `003` | **Versionada** na migration `003` |
| `trg_handle_semen_batch_usage` e `fn_handle_semen_batch_usage` | Existem em produção (`AFTER INSERT OR DELETE OR UPDATE ON iatf_lot_animals`) | **Versionada literalmente em `021`** e aplicada em staging (`anon_exec = false`, `auth_exec = true`) | **Baseline fiel reproduzida e testada (5/5 `PASS` com `trg_calculate_expected_parturition`)** — correção de lógica fica para fase posterior |
| `trg_calculate_expected_parturition` e `fn_calculate_expected_parturition` | Existem em produção (`BEFORE INSERT OR UPDATE OF pregnancy_status ON iatf_lot_animals`) | **Versionada literalmente em `021`** e aplicada em staging (`anon_exec = false`, `auth_exec = true`) | **Baseline fiel reproduzida e testada** |
| `public.push_subscriptions` | `anon` com privilégios completos; policies sem checar org/membership | Revogado `anon` e `TRUNCATE/TRIGGER/REFERENCES`; policies exigem `auth.uid() = user_id AND organization_id IN (SELECT get_user_org_ids())` | **Corrigido no staging** via `020` |
| `genetic_inventory_movements`, `genetic_inventory_balances`, `genetic_audit_logs` | Membro comum com escrita ampla | `INSERT/UPDATE/DELETE` revogados de `authenticated`; somente `SELECT` via PostgREST (audit logs restrito a `admin`/`veterinarian`); escrita só via RPC | **Corrigido no staging** via `020` |
| `pg_default_acl` (`postgres` vs `supabase_admin`) | Defaults abertos para `anon` e `authenticated` | `postgres` corrigido (`anon` removido; `Dxt` removido de `authenticated`). `supabase_admin` **inalterado** (sem privilégio superuser) | **Parcial** — objetos criados pela role `postgres` nascem seguros; `supabase_admin` é gerenciado pela plataforma Supabase Cloud |
| Dois livros de sêmen (`semen_batches` × `genetic_inventory_*`) | Divergentes (405 doses, 4 partidas negativas) | Ambos preservados sem reescrita de saldo | **Fora de escopo da Fase 0** — nenhuma escrita nova nem terceiro saldo criado |

### Comandos SQL somente leitura para o Samoel extrair o drift literal de produção

```sql
-- 1) Definição exata de input_losses (colunas, tipos, defaults, nullability)
SELECT column_name, data_type, character_maximum_length, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'input_losses'
ORDER BY ordinal_position;

-- 2) Triggers legadas e suas funções reais
SELECT tg.tgname, c.relname AS table_name, pg_get_triggerdef(tg.oid) AS trigger_def,
       p.proname AS func_name, pg_get_functiondef(p.oid) AS func_def
FROM pg_trigger tg
JOIN pg_class c ON c.oid = tg.tgrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN pg_proc p ON p.oid = tg.tgfoid
WHERE n.nspname = 'public'
  AND NOT tg.tgisinternal
ORDER BY c.relname, tg.tgname;
```

---

## 3. Achados Tratados por ID

| ID (Prompt) | Descrição | Status Fase 0 | Onde foi imposto |
|---|---|---|---|
| **C08** | `anon` com privilégios em tabelas de negócio e `push_subscriptions` | **Contido no staging** | Banco (`020`): `REVOKE ALL ... FROM PUBLIC, anon` + `ALTER DEFAULT PRIVILEGES` (`postgres`) |
| **C09** | `authenticated` com `TRUNCATE`, `TRIGGER`, `REFERENCES` em 32 tabelas | **Contido no staging** | Banco (`020`): `REVOKE TRUNCATE, TRIGGER, REFERENCES` + default privileges (`postgres`) |
| **C10** | Escrita direta de membro comum em ledger, saldo e auditoria genéticos | **Contido no staging** | Banco (`020`): `REVOKE INSERT, UPDATE, DELETE` + policies apenas `FOR SELECT` + RPCs `SECURITY DEFINER` com `has_org_role` |
| **A06** | `push_subscriptions` sem checar org/membership ativa | **Contido no staging** | Banco (`020`): policies `TO authenticated` exigindo `auth.uid() = user_id AND organization_id IN (SELECT get_user_org_ids())` |
| **A08** | Policies `{public}` / duplicadas e drift de migrations (`input_losses`, `inseminator_scores`, `responsible_name`, triggers legadas) | **Contido no staging (baseline fiel)** | Banco (`020` removeu todas as `{public}`/duplicadas; `002`, `003`, `004`, `005`, `009b`, `011` corrigidas; **`021` alinhou `input_losses` e versionou literalmente as 2 triggers/funções de produção**) |
| **A18** | Cache offline compartilhado entre usuários/organizações no mesmo aparelho | **Contido no código** | Cliente (`offlineDb.ts`, `AppShell.tsx`, `db.ts`): IndexedDB com nome escopado `IATF_Master_Offline_DB__<userId>__<orgId>` via `Proxy` + limpeza de `localStorage`/caches na troca de `iatf_last_user_id` |
| **C06 (contenção)** | Logout apagando fila offline pendente em silêncio | **Contido no código** | Cliente (`Sidebar.tsx`): verifica `sync_queue` (`pending`/`processing`/`failed`) e abre modal com *Sincronizar agora e sair*, *Exportar JSON*, *Sair mantendo fila salva para este usuário*, *Cancelar* |
| **C07 (contenção)** | Checkbox de DG fabricando prenhez em massa; salvar D0/D9 em subconjunto desmarcando matrizes fora da seleção; zero selecionados gravando sucesso | **Contido no código** | Cliente/Camada de dados (`db.ts`, `lots/page.tsx`, `BatchLotManagementModal.tsx`): `toggleLotAnimalStepCheck` bloqueia `DG`/`DG1`/`DG2`; UI redireciona para modal explícito de DG; D0/D9 exigem ≥1 matriz e não desmarcam não-selecionadas |

---

## 4. Arquivos e Migrations Alterados + Onde Cada Invariante É Imposta

### Migrations (`supabase/migrations/`)
- `002_fix_rls_dev_policies.sql` — removida referência morta `inseminator_scores`.
- `003_add_farm_id_to_lot_stats.sql` — adicionada `iatf_lots.responsible_name`.
- `004_reproductive_seasons_mgmt.sql` — insert dev guardado por `EXISTS`.
- `005_veterinarians.sql` — insert dev guardado por `EXISTS`.
- `009b_create_input_losses_baseline.sql` *(novo)* — baseline mínima de `input_losses`.
- `011_clean_registries_and_active_season.sql` — bloco do UUID específico guardado por `EXISTS`.
- `020_phase0_security_hardening_and_baseline.sql` *(novo)* — hardening de grants, default privileges (`postgres`), `has_org_role`, `assert_org_farm_access`, remoção de `{public}`, ledger/saldo/auditoria somente RPC e `push_subscriptions` por org/membership ativa.

### Código Aplicação (`src/`)
- `src/lib/offline/offlineDb.ts` — escopo por `(userId, orgId)` via `Proxy`, `setOfflineDbScope`, `resetOfflineDbScope`.
- `src/components/AppShell.tsx` — limpeza na troca de `iatf_last_user_id` e atualização/reset de escopo offline.
- `src/lib/db.ts` — atualização de escopo offline em `getCurrentOrgId` e bloqueio de `DG`/`DG1`/`DG2` em `toggleLotAnimalStepCheck`.
- `src/components/Sidebar.tsx` — modal de proteção de fila offline pendente no logout (sincronizar / exportar JSON / sair mantendo fila / cancelar).
- `src/app/lots/page.tsx` — cliques individuais e em massa em `DG`/`DG1`/`DG2` abrem o modal explícito (`setBatchModalStep('DG'); setBatchModalOpen(true)`).
- `src/components/BatchLotManagementModal.tsx` — D0/D9 exigem ≥1 matriz selecionada e removida chamada que desmarcava matrizes fora da seleção; removido import não usado `toggleLotAnimalStepCheck`.

### Mapa de Invariantes (Servidor vs Cliente)
| Invariante | Camada de Imposição |
|---|---|
| `anon` sem acesso a tabelas/views/funções/push | **Servidor (PostgreSQL Grants + RLS)** |
| `authenticated` sem `TRUNCATE`/`TRIGGER`/`REFERENCES` | **Servidor (PostgreSQL Grants)** |
| Ledger/saldo/auditoria genéticos somente leitura direta; escrita só via RPC | **Servidor (PostgreSQL Grants + RLS + SECURITY DEFINER)** |
| Isolamento multi-tenant e bloqueio de `viewer`/inativo em RPCs genéticas | **Servidor (`get_user_org_ids`, `has_org_role`, `assert_org_farm_access`)** |
| `push_subscriptions` exige dono + membership ativa na org | **Servidor (PostgreSQL RLS)** |
| Bloqueio de autopromoção em `organization_members` | **Servidor (PostgreSQL RLS `is_org_admin`)** |
| Logout não apaga fila offline pendente | **Cliente (`Sidebar.tsx`)** |
| DG exige resultado explícito (`Prenha`/`Vazia`), não checkbox booleano | **Cliente/Facade (`db.ts` + `lots/page.tsx`)** *(enforcement server-side de ciclo fica fora de escopo da Fase 0)* |
| D0/D9 em subconjunto não altera outras matrizes; zero selecionados falha | **Cliente (`BatchLotManagementModal.tsx`)** |
| Isolamento de cache offline por usuário e organização | **Cliente (`offlineDb.ts` + `AppShell.tsx` + `db.ts`)** |

---

## 5. Testes Executados e Critérios de Aceitação

### Fixtures controladas no staging `jqdfurmccmshsilwldnh` (criadas via bootstrap explícito com `skip_onboarding: true`, sem senhas no relatório)
- `Org Staging Alpha`: `aaaaaaaa-aaaa-4aaa-8aaa-000000000001` | Fazenda: `aaaaaaaa-aaaa-4aaa-8aaa-000000000010` | Animal: `aaaaaaaa-aaaa-4aaa-8aaa-000000000091` (`STG-A01`) | Botijão: `aaaaaaaa-aaaa-4aaa-8aaa-000000000070` | Caneca: `aaaaaaaa-aaaa-4aaa-8aaa-000000000080` | Partida: `aaaaaaaa-aaaa-4aaa-8aaa-000000000060`
- `Org Staging Beta`: `bbbbbbbb-bbbb-4bbb-8bbb-000000000001` | Fazenda: `bbbbbbbb-bbbb-4bbb-8bbb-000000000010` | Animal: `bbbbbbbb-bbbb-4bbb-8bbb-000000000091` (`STG-B01`)
- Usuários: `admin_alpha` (`10000000-0000-4000-8000-000000000001`, `admin`/`active`), `op_alpha` (`10000000-0000-4000-8000-000000000002`, `operator`/`active`), `viewer_alpha` (`10000000-0000-4000-8000-000000000003`, `viewer`/`active`), `inact_alpha` (`10000000-0000-4000-8000-000000000004`, `operator`/`inactive`), `admin_beta` (`20000000-0000-4000-8000-000000000001`, `admin`/`active`).

### Bateria SQL no Staging (18/18 `PASS` — executada em transação com rollback ao final)

| Teste | Ator / Ação | Esperado | Obtido | Status |
|---|---|---|---|---|
| `anon_select_farms` | `anon` `SELECT count(*) FROM farms` | `permission denied` | `permission denied for table farms` | **PASS** |
| `anon_select_push` | `anon` `SELECT count(*) FROM push_subscriptions` | `permission denied` | `permission denied for table push_subscriptions` | **PASS** |
| `anon_insert_push` | `anon` `INSERT INTO push_subscriptions` | `permission denied` | `permission denied for table push_subscriptions` | **PASS** |
| `anon_truncate_animals` | `anon` `TRUNCATE animals` | `permission denied` | `permission denied for table animals` | **PASS** |
| `op_truncate_animals` | `op_alpha` `TRUNCATE animals` | `permission denied` | `permission denied for table animals` | **PASS** |
| `op_direct_insert_balance` | `op_alpha` `INSERT INTO genetic_inventory_balances` | `permission denied` | `permission denied for table genetic_inventory_balances` | **PASS** |
| `op_direct_insert_movement` | `op_alpha` `INSERT INTO genetic_inventory_movements` | `permission denied` | `permission denied for table genetic_inventory_movements` | **PASS** |
| `op_direct_insert_audit` | `op_alpha` `INSERT INTO genetic_audit_logs` | `permission denied` | `permission denied for table genetic_audit_logs` | **PASS** |
| `op_read_org_beta_animals` | `op_alpha` `SELECT FROM animals WHERE org = Beta` | `0` linhas | `0` linhas | **PASS** |
| `op_read_org_alpha_animals` | `op_alpha` `SELECT FROM animals WHERE org = Alpha` | `1` linha | `1` linha | **PASS** |
| `op_self_promote_admin` | `op_alpha` `UPDATE organization_members SET role='admin'` | `0` linhas alteradas | `0` linhas alteradas | **PASS** |
| `op_rpc_inbound_alpha` | `op_alpha` chama `fn_process_genetic_inbound` (Alpha, qty `+10`) | Sucesso, saldo `0 -> 10` | `mov_id = 9385d24c-78c5-4155-93f7-e1c2585e731c`, `qty_after = 10` (revertido no rollback do teste) | **PASS** |
| `op_rpc_inbound_beta_blocked` | `op_alpha` chama `fn_process_genetic_inbound` (Beta) | Exceção de acesso negado | `Acesso negado à organização.` | **PASS** |
| `op_push_insert_alpha` | `op_alpha` `INSERT` push na `Org Alpha` | Sucesso | Sucesso | **PASS** |
| `op_push_insert_beta_blocked` | `op_alpha` `INSERT` push na `Org Beta` | Bloqueado por RLS | `new row violates row-level security policy for table "push_subscriptions"` | **PASS** |
| `viewer_rpc_inbound_blocked` | `viewer_alpha` chama `fn_process_genetic_inbound` (Alpha) | Bloqueado por papel | `Permissão insuficiente para executar operação na organização.` | **PASS** |
| `inactive_read_animals_blocked` | `inact_alpha` `SELECT FROM animals WHERE org = Alpha` | `0` linhas | `0` linhas | **PASS** |
| `inactive_push_insert_blocked` | `inact_alpha` `INSERT` push na `Org Alpha` | Bloqueado por RLS | `new row violates row-level security policy for table "push_subscriptions"` | **PASS** |

### Verificações Estáticas / Build
- `npx tsc --noEmit`: **PASS** (exit code `0`, 0 erros).
- `npx eslint src/lib/offline/offlineDb.ts src/components/AppShell.tsx src/components/Sidebar.tsx src/components/BatchLotManagementModal.tsx src/app/lots/page.tsx src/lib/db.ts`: **PASS** (exit code `0`, 0 erros; warning `toggleLotAnimalStepCheck` não utilizado corrigido em seguida).

### Testes `NOT EXECUTED` e Motivo
| Item | Status | Motivo |
|---|---|---|
| Extração literal de `trg_handle_semen_batch_usage` e `trg_calculate_expected_parturition` de produção | `NOT EXECUTED` | Produção (`skjllqqdhtbrwspwxgqe`) não está conectada no MCP desta sessão (somente staging `jqdfurmccmshsilwldnh`). Regra 2 proíbe inventar definição. |
| Conferência de colunas/constraints literais de `public.input_losses` contra produção | `NOT EXECUTED` | Mesmo motivo acima (`009b` foi reconstruída a partir de `010`, `AUDIT-FINAL.md` e `db.ts`). |
| Alteração de `pg_default_acl` da role `supabase_admin` | `NOT EXECUTED` | Sem privilégio de superuser no Supabase Cloud (`insufficient_privilege`); defaults de `postgres` foram corrigidos. |
| Testes E2E em navegador no Preview Vercel (logout com fila pendente, toque em DG, D0/D9 subconjunto, troca de login com cache offline isolado) | `NOT EXECUTED` | Preview Vercel (`iatf-git-staging-...vercel.app`) exige login Vercel e `.env.local` local aponta para produção (não utilizado por segurança). |
| Configuração de Auth Redirect URLs para Preview staging | `NOT EXECUTED` | Sem ferramenta MCP para editar configurações de Auth do projeto Supabase. Deve ser conferido manualmente no painel Supabase staging. |
| Teste de rollback destrutivo da migration `020` | `NOT EXECUTED` | Priorizado manter o staging endurecido; script de reversão documentado na Seção 7. |

---

## 6. Regressões, Riscos Restantes e Decisões Humanas Necessárias

### Regressões Verificadas
- Nenhuma regressão de tipagem (`tsc --noEmit` = 0 erros) ou lint nos arquivos modificados.
- Fluxo de escrita via RPC genérica (`fn_process_genetic_inbound`) permanece funcional para `operator`/`admin`/`veterinarian` ativos após revogar escrita direta em tabelas de ledger/saldo.

### Riscos Restantes (esperados fora de escopo ou `NOT EXECUTED`)
1. **Dois livros de sêmen e triggers de produção:** `trg_handle_semen_batch_usage` continua ativa apenas em produção; nesta fase não foi desligada nem alterada.
2. **Contenções de UI (DG, D0/D9, logout, cache offline):** validadas por compilação/lint; precisam de validação manual no Preview Vercel assim que o Samoel estiver logado na Vercel.
3. **`.env.local` local:** ainda aponta para `skjllqqdhtbrwspwxgqe.supabase.co` — recomenda-se separar `.env.staging.local` ou trocar antes de rodar testes locais.
4. **RBAC em tabelas de domínio não-genéticas (ex.: `animals`, `iatf_lots`):** nesta fase as policies `tenant_isolation_*` isolam por organização e bloqueiam inativos; restrição fina de escrita para `viewer` nessas tabelas fica pendente para fase futura se necessário.
5. **Segurança no servidor para `DG` e ciclo único de matriz:** fora de escopo da Fase 0.

### Decisões Humanas Necessárias antes da Fase 1
1. Rodar os 2 comandos SQL somente leitura da Seção 2 em produção e anexar o resultado para versionarmos o DDL literal de `input_losses`, `trg_handle_semen_batch_usage` e `trg_calculate_expected_parturition`.
2. Confirmar no painel Supabase staging (`jqdfurmccmshsilwldnh`) os **Auth Redirect URLs** apontando somente para `https://iatf-git-staging-samoel-duarte-lacerda-s-projects.vercel.app/**`.
3. Validar manualmente no Preview Vercel os 4 fluxos de contenção (logout com fila pendente, clique em DG, salvar D0/D9 em subconjunto de 2 matrizes, troca de usuário no mesmo aparelho).
4. Reconferência do Muse e aprovação do Samoel antes de iniciar qualquer fase posterior.

---

## 7. Rollback

Caso seja necessário reverter a Fase 0 **no staging**:
- **Código Git:** reverter o commit da Fase 0 na branch `staging` (`git revert <commit_final_fase0>`).
- **Banco de dados (somente `jqdfurmccmshsilwldnh`):**
  - Reverter migration `020` restaurando policies `FOR ALL` em `genetic_inventory_*` e `push_subscriptions`, re-concedendo `INSERT/UPDATE/DELETE` em `genetic_inventory_*` para `authenticated` e revertendo `assert_org_farm_access` para a versão da `015`. *(Não recomendado em ambiente compartilhado, pois reabre C08/C09/C10/A06.)*
  - Para reset limpo completo do staging: dropar schema `public` e reaplicar apenas as migrations desejadas a partir do repositório.
- **Produção:** não há rollback necessário porque **produção não foi tocada**.

---

## 8. Adendo da Fase 0 — Baseline Literal de Produção no Staging (`2026-12-23`)

- **Escopo:** alinhar `public.input_losses` e versionar literalmente `fn_calculate_expected_parturition` + `trg_calculate_expected_parturition` e `fn_handle_semen_batch_usage` + `trg_handle_semen_batch_usage` conforme extração somente leitura de produção (`skjllqqdhtbrwspwxgqe`) colada por Samoel. **Nenhuma conexão, leitura ou escrita foi feita em produção neste adendo.**
- **Migration nova (sem reescrever `009b` já aplicada):** `supabase/migrations/021_phase0_prod_baseline_triggers_and_input_losses.sql` — aplicada **somente** em `jqdfurmccmshsilwldnh`.

### 8.1 Comparação `009b` × Produção (`public.input_losses`)
| Coluna | `009b` (antes da `021`) | Produção real | Pós-`021` no Staging |
|---|---|---|---|
| `id` | `uuid NOT NULL DEFAULT gen_random_uuid()` | `uuid NOT NULL DEFAULT gen_random_uuid()` | `uuid NOT NULL DEFAULT gen_random_uuid()` |
| `organization_id` | `uuid NOT NULL` | `uuid NOT NULL` | `uuid NOT NULL` |
| `farm_id` | `uuid NULL` *(divergência extra)* | **não existe** | **removida** (`DROP COLUMN IF EXISTS farm_id`) |
| `lot_id` | `uuid NULL` | `uuid NULL` | `uuid NULL` |
| `animal_id` | `uuid NULL` | `uuid NULL` | `uuid NULL` |
| `input_type` | `varchar(100) NOT NULL` | `varchar(100) NOT NULL` | `character varying(100) NOT NULL` |
| `quantity` | `integer NOT NULL DEFAULT 1` | `integer NOT NULL DEFAULT 1` | `integer NOT NULL DEFAULT 1` |
| `reason` | `text NULL` | `text NULL` | `text NULL` |
| `recorded_by` | `varchar(255) NULL` | `varchar(255) NULL` | `character varying(255) NULL` |
| `loss_date` | `date NOT NULL DEFAULT CURRENT_DATE` | `date NOT NULL DEFAULT CURRENT_DATE` | `date NOT NULL DEFAULT CURRENT_DATE` |
| `created_at` | `timestamptz NOT NULL DEFAULT now()` | `timestamptz NOT NULL DEFAULT now()` | `timestamptz NOT NULL DEFAULT now()` |

### 8.2 Triggers e Funções Versionadas Literalmente (`021`)
- `public.fn_calculate_expected_parturition()` + `trg_calculate_expected_parturition` (`BEFORE INSERT OR UPDATE OF pregnancy_status ON public.iatf_lot_animals`) — `anon_exec = false`, `auth_exec = true`.
- `public.fn_handle_semen_batch_usage()` + `trg_handle_semen_batch_usage` (`AFTER INSERT OR DELETE OR UPDATE ON public.iatf_lot_animals`) — `anon_exec = false`, `auth_exec = true`.
- **Sem alteração de comportamento:** `fn_handle_semen_batch_usage` continua reproduzindo exatamente produção (baixa/devolve legado por vínculo) para servir de baseline de teste; correção de lógica é fase posterior.

### 8.3 Bateria de Testes em Fixture no Staging (`5/5 PASS` — revertida via rollback automático ao final)
- **Fixtures base:** `Org Staging Alpha` (`aaaaaaaa-aaaa-4aaa-8aaa-000000000001`), fazenda `...0010`, estação `...0020`, protocolo `...0030`, touro `...0040`, animal `STG-A01` (`aaaaaaaa-aaaa-4aaa-8aaa-000000000091`).
- **Registros temporários da transação de teste:** lote `LOTE-TESTE-021` (`aaaaaaaa-aaaa-4aaa-8aaa-000000000101`, `start_date = 2026-12-09`, `ia_planned_date = 2026-12-20`), partidas `SB-FIX-01` (`aaaaaaaa-aaaa-4aaa-8aaa-000000000201`), `SB-FIX-02` (`aaaaaaaa-aaaa-4aaa-8aaa-000000000202`), vínculo `iatf_lot_animals.id = 40799452-ec38-4f94-a7d2-f34e505f0345`.

| Teste | Ação | Esperado | Obtido (antes → depois) | Status |
|---|---|---|---|---|
| `T1_insert_link_decrements_sb1` | `INSERT` em `iatf_lot_animals` com `semen_batch_id = SB-FIX-01` (`pendente`) | `SB-FIX-01.used_quantity` `0 → 1` | `sb1_used_before = 0`, `sb1_used_after = 1` | **PASS** |
| `T2_prenha_calc_pp_and_animal_status` | `UPDATE pregnancy_status = 'prenha'` | `expected_parturition_date = 2027-10-11` (`2026-12-20 + 295d`) e `animals.reproductive_status = 'prenha'` | `expected_parturition_date = 2027-10-11`, `animal_status: 'vazia' → 'prenha'` | **PASS** |
| `T3_vazia_clears_pp_and_animal_status` | `UPDATE pregnancy_status = 'vazia'` | `expected_parturition_date = NULL` e `animals.reproductive_status = 'vazia'` | `expected_parturition_date = null`, `animal_status: 'prenha' → 'vazia'` | **PASS** |
| `T4_swap_batch_returns_sb1_debits_sb2` | `UPDATE semen_batch_id` de `SB-FIX-01` para `SB-FIX-02` | `SB-FIX-01` `1 → 0`, `SB-FIX-02` `0 → 1` | `sb1: 1 → 0`, `sb2: 0 → 1` | **PASS** |
| `T5_delete_link_returns_sb2` | `DELETE FROM iatf_lot_animals` | `SB-FIX-02` `1 → 0` | `sb2: 1 → 0` | **PASS** |

### 8.4 Rollback do Adendo `021` (somente staging)
- `DROP TRIGGER IF EXISTS trg_calculate_expected_parturition ON public.iatf_lot_animals;`
- `DROP TRIGGER IF EXISTS trg_handle_semen_batch_usage ON public.iatf_lot_animals;`
- `DROP FUNCTION IF EXISTS public.fn_calculate_expected_parturition();`
- `DROP FUNCTION IF EXISTS public.fn_handle_semen_batch_usage();`
- `ALTER TABLE public.input_losses ADD COLUMN IF NOT EXISTS farm_id UUID REFERENCES public.farms(id) ON DELETE SET NULL;` *(apenas se precisar reverter ao estado da `009b`, não recomendado pois diverge de produção).*

### 8.5 Status Atualizado de `NOT EXECUTED` e Veredito
- **Passou a executado (`PASS`):** baseline literal de `input_losses`, `trg_calculate_expected_parturition` e `trg_handle_semen_batch_usage` + 5/5 testes em fixture.
- **Continuam `NOT EXECUTED`:** testes E2E interativos no Preview Vercel (login Vercel obrigatório; `.env.local` aponta para produção), configuração de Auth Redirect URLs no painel Supabase staging, `ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin` (sem privilégio superuser no Supabase Cloud) e teste de rollback destrutivo das migrations `020`/`021`.
- **Veredito final da Fase 0 + Adendo:** **`PARCIAL`** *(nenhuma Fase 1 iniciada; aguardando reconferência do Muse e validação manual no Preview por Samoel).*

---

## 9. Correção dos Bugs Reproduzidos no E2E da Fase 0 (`2026-12-23`)

- **Ambientes:** somente branch `staging` + Supabase `jqdfurmccmshsilwldnh` + Preview Vercel `iatf-git-staging-samoel-duarte-lacerda-s-projects.vercel.app`. **Produção (`skjllqqdhtbrwspwxgqe`) e `main` intocadas.**
- **Descoberta importante do pré-voo:** os commits `da5b4e3` e `71946f4` ainda estavam apenas locais (2 commits à frente de `origin/staging`), portanto o Preview Vercel ainda executava o commit anterior (`2729f3f`) quando os bugs foram reproduzidos.

### 9.1 Causas Raiz Encontradas e Correções Aplicadas

| Bug E2E (`STG-LOTE-TESTE`) | Causas Raiz | Correções Aplicadas |
|---|---|---|
| **Bug 1 — DG "Marcar" em `STG-001` fabricou prenhez (`25/10/2027`, 100%) sem abrir modal** | 1. Preview rodava commit anterior a `da5b4e3`. 2. `BatchLotManagementModal.tsx` ainda expunha `"Marcar Todas Prenhas"` e `"Marcar Todas Vazias"`. 3. `AnimalManagementModal.tsx` inicializava `pregnancyStatus` como `'prenha'` por padrão. 4. `lots/page.tsx` exibia botão genérico `"Marcar"` na coluna DG. | - `BatchLotManagementModal.tsx`: removidos `"Marcar Todas Prenhas"` e `"Marcar Todas Vazias"` (mantido apenas `"Limpar p/ Pendente"`).<br>- `AnimalManagementModal.tsx`: `pregnancyStatus` inicia vazio (`''`) quando não há DG prévio e exige escolha explícita antes de salvar (botão desabilitado).<br>- `lots/page.tsx`: coluna `DG`/`DG1`/`DG2` exibe `"Registrar DG"` / `"Editar DG"` e sempre abre modal explícito `DG`.<br>- `db.ts`: `toggleLotAnimalStepCheck` segue bloqueando `DG`/`DG1`/`DG2`. |
| **Bug 2 — Manejo Coletivo IA com 0 matrizes e 0 touros salvou sucesso e marcou `IA 3/3` (inclusive `STG-003`)** | 1. `BatchLotManagementModal.tsx` enviava todas as `iaRows` sem filtrar `bull_id && semen_batch_id` e sem validar seleção > 0. 2. `db.ts` (`executeBatchLotManagementIA`) gravava `saveLocalLotStepChecks(..., 'IA', activeItems, true)` para todas as linhas recebidas. 3. `db.ts` (`getLotAnimalStepChecks`) usava `localAnimal['IA'] \|\| hasDbIa`, permitindo que lixo em `localStorage` sobrescrevesse o banco real (`ia_executed_at = null`). 4. Botão `"Salvar Informações do Lote"` não era bloqueado com 0 selecionados. | - `BatchLotManagementModal.tsx`: envia **somente** `validIaItems` (`!skipped && bull_id && semen_batch_id`); calcula `activeSelectionCount` para `D0`, `D9`, `IA` e `DG`; exibe aviso visível e bloqueia (`disabled`) o botão `"Salvar Informações do Lote"` quando `0` selecionados; `await onSuccess()` antes de `onClose()`.<br>- `db.ts`: `executeBatchLotManagementD0`, `D9`, `IA` e `DG` rejeitam (`success: false`) com `0` itens válidos **sem** tocar banco nem `localStorage`; `executeBatchLotManagementIA` processa e salva check apenas para itens com touro+partida; `getLotAnimalStepChecks` online usa o banco real (`hasDbIa`) como fonte de verdade para `IA`. |
| **Bug 3 — D9 em 2 matrizes só refletiu após reload** | 1. `lots/page.tsx` chamava `loadLots()` com `forceRefresh = false` e o modal fechava antes de `await onSuccess()`. 2. `executeBatchLotManagementD9` filtrava `management_events` apenas por `step_code` exato (`D9` vs `D8`) e não garantia `animal_managements` prévio via `ensureLotAnimalManagementsOnline`. | - `lots/page.tsx`: `loadLots(forceRefresh = false)` e chamada `await loadLots(true)` no `onSuccess` do modal coletivo.<br>- `BatchLotManagementModal.tsx`: `onSuccess` tipado como `() => void \| Promise<void>` com `await`.<br>- `db.ts` (`executeBatchLotManagementD9`): chama `ensureLotAnimalManagementsOnline` para as matrizes selecionadas e atualiza `management_events` com `.in('step_code', ['D8', 'D9'])` quando aplicável. |

### 9.2 Arquivos Alterados
- `src/components/BatchLotManagementModal.tsx`
- `src/components/AnimalManagementModal.tsx`
- `src/app/lots/page.tsx`
- `src/lib/db.ts`
- `iatf-fase0-contencao-baseline-relatorio.md`

### 9.3 Evidências de Banco no Staging (`jqdfurmccmshsilwldnh`) — `STG-LOTE-TESTE`
- **Estado encontrado antes do reset:**
  - `STG-001` (`719d199e-2a88-49d9-beb0-121130c39423`, `lot_animal_id = 79d2de3b-8be2-457e-89c4-614391abe25f`): `pregnancy_status = 'prenha'`, `expected_parturition_date = '2027-10-25'`, `d0_executed_at = '2026-12-23'`, `d9_executed_at = '2026-12-23'`, `dg_executed_at = '2026-12-23'`.
  - `STG-002`: `d0 = '2026-12-23'`, `d9 = '2026-12-23'`, `pregnancy_status = 'pendente'`.
  - `STG-003`: `d0 = null`, `d9 = null`, `ia = null`, `dg = null`, `pregnancy_status = 'pendente'`.
- **Teste SQL em transação com rollback em `STG-001`:**
  - `explicit_vazia`: `prenha -> vazia`, `expected_parturition_date: '2027-10-25' -> null` — **`PASS`**
  - `explicit_prenha`: `vazia -> prenha`, `expected_parturition_date: null -> '2027-10-25'` — **`PASS`**
- **Reset pós-bug aplicado em `STG-001` (pronto para reteste no Preview):**
  - `STG-001`: `reproductive_status = 'em_protocolo'`, `pregnancy_status = 'pendente'`, `expected_parturition_date = null`, `d0 = '2026-12-23'`, `d9 = '2026-12-23'`, `ia = null`, `dg = null`.
  - `STG-002`: preservado (`d0 = '2026-12-23'`, `d9 = '2026-12-23'`, `pendente`).
  - `STG-003`: preservado (`d0/d9/ia/dg = null`, `pendente`).

### 9.4 Verificações Estáticas
- `npx tsc --noEmit`: **`PASS`** (exit code `0`, 0 erros).
- `npx eslint src/components/BatchLotManagementModal.tsx src/components/AnimalManagementModal.tsx src/app/lots/page.tsx src/lib/db.ts`: **`PASS`** (exit code `0`, 0 erros e 0 warnings).

### 9.5 Status de Reteste e Veredito
- **Push para `origin/staging`:** realizado neste passo para atualizar o Preview Vercel `iatf-git-staging-samoel-duarte-lacerda-s-projects.vercel.app` com os commits `da5b4e3`, `71946f4` e a correção E2E.
- **Pendente (`NOT EXECUTED` nesta sessão):** reteste interativo em navegador autenticado na Vercel pelo Samoel para confirmar visualmente os 6 cenários no Preview (cancelar DG sem alteração, DG Prenha explícito, DG Vazia explícito, 0 selecionados em D0/D9/IA/DG bloqueado sem escrita/toast, subconjunto 2 de 3 e D9 refletindo sem reload). *(Obs.: limpar `localStorage` do site no primeiro acesso ao Preview após o deploy para descartar o check antigo de `IA 3/3` gravado pelo bug anterior.)*
- **Veredito atualizado da Fase 0:** **`PARCIAL`** *(aguardando reteste manual no Preview Vercel atualizado + reconferência do Muse antes de qualquer Fase 1).*

---

## 10. Reteste de Manejo Coletivo, Agenda e Badge Stale da Fase 0 (`2026-12-23`)

- **Ambientes:** somente branch `staging` + Supabase `jqdfurmccmshsilwldnh` + Preview Vercel `iatf-git-staging-samoel-duarte-lacerda-s-projects.vercel.app`. **Produção (`skjllqqdhtbrwspwxgqe`) e `main` intocadas.**
- **Baseline já confirmada pelo Muse no reteste:** DG individual corrigido — cancelar sem escolha não altera; `Vazia` explícito salva; `Prenha` explícito salva com parto `25/10/2027`; botões `"Marcar Todas Prenhas"` / `"Marcar Todas Vazias"` removidos.

### 10.1 Causas Raiz e Correções Aplicadas

| Defeito / Bloqueio | Causa Raiz | Correção Aplicada |
|---|---|---|
| **1a. Agenda vazia (`0` manejos em dez/2026–fev/2027 para `STG-LOTE-TESTE`)** | `src/lib/db.ts` enviava a coluna inexistente **`step_name`** nos `INSERT`/`SELECT` de `management_events` (`createStandaloneManagementEvent`, `createLot`, `updateLotProtocol`, `createResyncLot`), quando a tabela real possui `title` e `event_type`. Cada `INSERT` falhava silenciosamente (`PGRST204`), deixando `STG-LOTE-TESTE` com `event_count = 0`. | - `src/lib/db.ts`: substituído `step_name` por `title` + `event_type` em todos os `INSERT`/`SELECT` de `management_events`, com log de erro em `createLot` e fallback seguro de etapas padrão (`D0`/`D9`/`IA`/`DG`, offsets `0/9/11/44`) caso o protocolo não tenha `protocol_steps`.<br>- `getManagementEvents`: lê `e.step_name \|\| e.title \|\| e.step_code \|\| ''`.<br>- Staging DB (`jqdfurmccmshsilwldnh`): backfill dos 4 eventos reais de `STG-LOTE-TESTE` (`D0`, `D9`, `IA`, `DG`). |
| **1b. Card `STG-LOTE-TESTE` em `/lots` sem acesso direto a Manejo Coletivo / DG** | O card de lote em `src/app/lots/page.tsx` redirecionava os chips `D0/D9/IA/DG` para `/agenda` e não possuía botões visíveis de `Manejo Coletivo` nem `Registrar DG`. | - `src/app/lots/page.tsx`: criado `handleOpenLotBatchStep(lotId, step)`; chips `D0/D9/IA/DG` abrem diretamente o modal de **Manejo Coletivo** na respectiva etapa (cabeçalho `"Manejo Atual:"` segue abrindo `/agenda`); adicionada barra de ações no rodapé do card com **`Abrir Lote`**, **`Manejo Coletivo`** e **`Registrar DG`**. |
| **2. Badge do cabeçalho de `STG-001` ficou `"Vazia"` enquanto lista/timeline estavam `"Prenha"` sem reload** | Em `src/app/animals/page.tsx`, o `onSuccess` de `AnimalManagementModal` chamava `selectAnimal(selectedAnimal)` com o objeto **`selectedAnimal` stale** (não buscava `getAnimalById`), enquanto `fetchAnimals(..., true)` atualizava apenas a lista `animals`. Além disso, `AnimalManagementModal.tsx` chamava `onSuccess(); onClose();` sem `await`. | - `src/app/animals/page.tsx`: no `onSuccess`, busca `freshAnimal = await getAnimalById(selectedAnimal.id)` em paralelo com `fetchAnimals(..., true)`, e atualiza `setSelectedAnimal(updated)` + `await selectAnimal(updated)`.<br>- `src/components/AnimalManagementModal.tsx`: `onSuccess` tipado como `() => void \| Promise<void>` com `await` antes de `onClose()`. |

### 10.2 Arquivos Alterados
- `src/lib/db.ts`
- `src/app/lots/page.tsx`
- `src/app/animals/page.tsx`
- `src/components/AnimalManagementModal.tsx`
- `iatf-fase0-contencao-baseline-relatorio.md`

### 10.3 Evidências de Banco no Staging (`jqdfurmccmshsilwldnh`) — `STG-LOTE-TESTE` (`f647b1be-32bf-4db5-a50e-94a151aaad2f`)
- **Antes:** `event_count = 0` (`management_events` vazio).
- **Depois (backfill real dos 4 eventos do lote):**
  - `D0` (`aa6286dc-7931-4cb5-8083-2c81c1ddd3ea`): `planned_date = 2026-12-23`, `execution_date = 2026-12-23`, `animals_worked_count = 2`, `status = 'concluido'`, `event_type = 'lote'`.
  - `D9` (`d87324e5-8899-4f53-967d-ed04d632e31d`): `planned_date = 2027-01-01`, `execution_date = 2026-12-23`, `animals_worked_count = 2`, `status = 'concluido'`, `event_type = 'lote'`.
  - `IA` (`7ddf55ce-be18-4ca0-b7cd-1f115539172f`): `planned_date = 2027-01-03`, `execution_date = null`, `animals_worked_count = 0`, `status = 'pendente'`, `event_type = 'lote'`.
  - `DG` (`63b3cd50-42b4-4d95-957b-9ca2b8981fd3`): `planned_date = 2027-02-05`, `execution_date = null`, `animals_worked_count = 0`, `status = 'pendente'`, `event_type = 'lote'`.
- **Estado das matrizes conferido (consistente):**
  - `STG-001`: `reproductive_status = 'prenha'`, `pregnancy_status = 'prenha'`, `expected_parturition_date = '2027-10-25'`, `d0 = '2026-12-23'`, `d9 = '2026-12-23'`, `ia = null`, `dg = '2027-02-05'`.
  - `STG-002`: `reproductive_status = 'em_protocolo'`, `pregnancy_status = 'pendente'`, `d0 = '2026-12-23'`, `d9 = '2026-12-23'`, `ia = null`, `dg = null`.
  - `STG-003`: `reproductive_status = 'vazia'`, `pregnancy_status = 'pendente'`, `d0/d9/ia/dg = null`.

### 10.4 Verificações e Veredito
- `npx tsc --noEmit` + `npx eslint src/lib/db.ts src/app/lots/page.tsx src/app/animals/page.tsx src/components/AnimalManagementModal.tsx`: **`PASS`** (exit code `0`, 0 erros e 0 warnings).
- **Pendente (`NOT EXECUTED` nesta sessão):** reteste visual final no Preview Vercel autenticado após deploy deste commit (card `/lots` → Manejo Coletivo / Registrar DG, Agenda dez/2026–fev/2027, 0 selecionados em D0/D9/IA/DG, subconjunto 2 de 3, D9 e badge DG de `STG-001` sem reload).
- **Veredito atualizado da Fase 0:** **`PARCIAL`** *(aguardando reteste manual do Muse/Samoel no Preview Vercel atualizado; nenhuma Fase 1 iniciada).*

---

## 11. Correção Final da Fase 0 — Zero Selecionados (Somente Nova Seleção) e Toast Real da Etapa (`2026-12-23`)

- **Ambientes:** somente branch `staging` + Supabase `jqdfurmccmshsilwldnh` + Preview Vercel `iatf-git-staging-samoel-duarte-lacerda-s-projects.vercel.app`. **Produção (`skjllqqdhtbrwspwxgqe`) e `main` intocadas.**
- **Baseline já confirmada pelo Muse no staging:** card `/lots`, agenda dez/2026–fev/2027, chips `D0/D9/IA/DG`, badge DG de `STG-001` sem reload e bloqueio de IA com zero selecionados = **`PASS`**.

### 11.1 Causas Raiz e Correções Aplicadas

| Defeito | Causa Raiz | Correção Aplicada |
|---|---|---|
| **D0/D9/DG habilitavam Salvar e disparavam toast sem nova seleção** | Na abertura de `BatchLotManagementModal.tsx`, `d0SelectedIds`, `d9SelectedIds`, `iaRows` e `dgRows` eram pré-populados com registros **já salvos no banco**. Como `activeSelectionCount` contava o total preenchido (incluindo o já gravado), o botão `"Salvar Informações do Lote"` ficava habilitado mesmo sem nenhuma nova marcação nesta abertura do modal. | Adicionados 4 sets de seleção ativa desta abertura (`d0ActiveIds`, `d9ActiveIds`, `iaActiveIds`, `dgActiveIds`), todos **resetados para `new Set()`** na abertura. Apenas IDs explicitamente marcados/alterados pelo usuário nesta sessão contam em `activeSelectionCount` e são enviados para gravação (`d0ToSaveIds`, `d9ToSaveIds`, `iaToSaveRows`, `dgToSaveRows`). Se `activeSelectionCount === 0` em `D0`, `D9`, `IA` ou `DG`, o botão fica `disabled` + aviso visível e `handleSubmit` aborta sem escrita nem `onSuccess`. |
| **Toast em DG exibia `"Manejo coletivo (IA)"`** | Em `src/app/lots/page.tsx`, `onSuccess` usava `batchModalStep` (aba inicial ao abrir o modal) em vez da aba realmente salva (`activeTab`). | `onSuccess` em `BatchLotManagementModal.tsx` passa a receber `(savedStep?: 'D0' \| 'D9' \| 'IA' \| 'DG')`, enviado como `activeTab` em `handleSubmit`, `'IA'` em `handleSaveSingleIaRow` e `'DG'` em `handleSaveSingleDgRow`. `src/app/lots/page.tsx` usa `savedStep \|\| batchModalStep` no toast. |

### 11.2 Arquivos Alterados
- `src/components/BatchLotManagementModal.tsx`
- `src/app/lots/page.tsx`
- `iatf-fase0-contencao-baseline-relatorio.md`

### 11.3 Snapshot do Banco Staging (`jqdfurmccmshsilwldnh`) — `STG-LOTE-TESTE` (`f647b1be-32bf-4db5-a50e-94a151aaad2f`)
*(Nenhuma mutação feita pelo agente nesta etapa — banco preservado exatamente para reteste do Muse.)*
- `STG-001`: `reproductive_status = 'prenha'`, `pregnancy_status = 'prenha'`, `expected_parturition_date = '2027-10-25'`, `d0 = '2026-12-23'`, `d9 = '2026-12-23'`, `ia = null`, `dg = '2027-02-05'`.
- `STG-002`: `reproductive_status = 'em_protocolo'`, `pregnancy_status = 'pendente'`, `d0 = '2026-12-23'`, `d9 = '2026-12-23'`, `ia = null`, `dg = null`.
- `STG-003`: `reproductive_status = 'vazia'`, `pregnancy_status = 'pendente'`, `d0/d9/ia/dg = null`.
- `management_events`: `D0` (`concluido`, 2), `D9` (`concluido`, 2), `IA` (`pendente`, 0), `DG` (`concluido`, 1).

### 11.4 Verificações e Veredito
- `npx tsc --noEmit` + `npx eslint src/components/BatchLotManagementModal.tsx src/app/lots/page.tsx`: **`PASS`** (exit code `0`, 0 erros e 0 warnings).
- **Pendente (`NOT EXECUTED` nesta sessão):** reteste visual final no Preview Vercel autenticado (abrir `D0`/`D9`/`IA`/`DG`, confirmar botão desabilitado com 0 novas seleções e sem toast; marcar 2 de 3 e salvar só essas; confirmar toast `"Manejo coletivo (DG)"` ao salvar DG).
- **Veredito atualizado da Fase 0:** **`PARCIAL`** *(aguardando reteste manual do Muse/Samoel no Preview Vercel atualizado; nenhuma Fase 1 iniciada).*

---

*Fim da Fase 0 (atualizada em 23/12/2026). Nenhuma Fase 1 foi iniciada.*
