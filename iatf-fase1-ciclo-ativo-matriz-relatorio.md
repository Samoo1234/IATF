# Relatório — IATF Fase 1: Matriz, Lote e Ciclo Ativo Único

- **Fase:** Fase 1 — Matriz, Lote e Ciclo Ativo Único
- **Branch Git:** `staging`
- **Commit inicial:** `c6ff970f5d179ec6be520d8d8fc8131abbcbc3de` (`c6ff970`)
- **Commit final:** *(registrado no commit imediatamente após este arquivo — `git log -1` na branch `staging`)*
- **Data:** `2026-12-23`
- **Ambiente alvo:** Supabase staging **`jqdfurmccmshsilwldnh`** (`us-west-2`, PostgreSQL `17.12.0.012`), Preview Vercel `iatf-git-staging-samoel-duarte-lacerda-s-projects.vercel.app`.
- **Confirmação explícita sobre produção:** **PRODUÇÃO (`skjllqqdhtbrwspwxgqe`) E `main` NÃO FORAM TOCADAS.** O MCP Supabase aponta exclusivamente para `jqdfurmccmshsilwldnh`. `.env.local` local não foi lido nem executado.
- **Achados cobertos:** `C03`, `A07`, `A10`, `A17`, `M05` e parte de `A12`.
- **Fora de escopo:** fonte única de sêmen/IA transacional, reconciliação histórica de saldos, offline idempotente completo, relatórios/dashboard e deploy em produção.
- **Veredito honesto:** **`PARCIAL`** *(todas as invariantes de servidor, RPCs, constraints, triggers e UI foram aplicadas e **10/10 testes SQL de aceitação `PASS`** + `tsc`/`eslint` `PASS`; permanece `NOT EXECUTED` apenas a verificação visual E2E no Preview Vercel autenticado após deploy e teste de concorrência real em 2 sessões HTTP paralelas).*

---

## 1. Máquina de Estados Formal do Ciclo e Regras de Elegibilidade

```mermaid
stateDiagram-v2
    [*] --> em_protocolo: Adição ao lote / início de ciclo (is_active_cycle = true)
    em_protocolo --> inseminada: IA registrada com touro + partida (is_active_cycle = true)
    em_protocolo --> prenha: DG = prenha (is_active_cycle = true, parto = IA + 295d)
    inseminada --> prenha: DG = prenha (is_active_cycle = true, parto = IA + 295d)
    em_protocolo --> vazia_liberada: DG = vazia (is_active_cycle = false, parto = NULL)
    inseminada --> vazia_liberada: DG = vazia (is_active_cycle = false, parto = NULL)
    prenha --> em_protocolo: Reverter DG p/ pendente (sem IA) — parto = NULL
    prenha --> inseminada: Reverter DG p/ pendente (com IA) — parto = NULL
    vazia_liberada --> encerrada: Ressincronizada em lote filho (resynced_to_lot_id = novo_lote)
```

| `cycle_state` | `is_active_cycle` | Elegível p/ novo lote? | Elegível p/ resync a partir do pai? | Status global derivado (`animals.reproductive_status`) |
|---|---|---|---|---|
| `em_protocolo` | `true` | **Não** (conflito ativo) | **Não** | `em_protocolo` |
| `inseminada` | `true` | **Não** (aguardando DG) | **Não** | `inseminada` |
| `prenha` | `true` | **Não** (gestação confirmada) | **Não** | `prenha` |
| `vazia_liberada` | `false` | **Sim** (ou via resync explícito) | **Sim, 1×** (se `resynced_to_lot_id IS NULL`) | `vazia` |
| `encerrada` | `false` | **Sim** (se matriz `status = 'active'`) | **Não** | `vazia` |
| `descarte` | `false` | **Não** (matriz inativa) | **Não** | `vazia` |

- **Sem `UNIQUE(animal_id)`:** usa índice único parcial `uq_iatf_lot_animals_one_active_cycle ON public.iatf_lot_animals (animal_id) WHERE is_active_cycle = true`.
- **Derivação única do status global:** `fn_recompute_animal_reproductive_status` ordena por `is_active_cycle DESC, COALESCE(l.start_date, la.created_at::date) DESC, la.created_at DESC LIMIT 1`.
- **Normalização de brinco:** `normalize_tag_number(tag) = upper(regexp_replace(btrim(COALESCE(tag, '')), '\s+', ' ', 'g'))` (`ABC1` == `abc1` == `'  abc1  '`).
- **Transferência entre lotes:** **não implementada** (sem caso de negócio aprovado).

---

## 2. Migration `022`, RPCs Transacionais e Mapa de Invariantes

- **Migration versionada e aplicada em `jqdfurmccmshsilwldnh`:** `supabase/migrations/022_phase1_active_cycle_rpcs_and_constraints.sql` (corrigido `FOR SHARE OF l` no `LEFT JOIN` via `022b_fix_for_share_of_l`, já incorporado no arquivo `022`).
- **Colunas adicionadas:** `iatf_lots.parent_lot_id`; `iatf_lot_animals.cycle_state`, `is_active_cycle`, `resynced_to_lot_id` + `CHECK chk_iatf_lot_animals_cycle_state`.
- **Fila de conflitos históricos:** tabela `public.cycle_conflict_queue` (RLS `SELECT` restrito a `admin`/`veterinarian`, escrita revogada de `authenticated`/`anon`) + `fn_scan_cycle_conflicts(p_org_id)`. No staging atual: `0` conflitos pré-existentes → índice parcial criado imediatamente.
- **Constraints / índices únicos ativos no staging:**
  - `uq_iatf_lot_animals_one_active_cycle` (`(animal_id) WHERE is_active_cycle = true`)
  - `uq_iatf_lots_org_farm_season_code_norm` (`(organization_id, farm_id, season_id, lower(btrim(code)))`)
  - `uq_animals_org_farm_tag_norm` (`(organization_id, farm_id, normalize_tag_number(tag_number))`)
  - `uq_cycle_conflict_queue_pending` (`(animal_id, conflict_type) WHERE status = 'pending_human'`)
- **Triggers ativas em `public.iatf_lot_animals`:**
  - `trg_calculate_expected_parturition` (`BEFORE INSERT OR UPDATE OF pregnancy_status, bull_id, semen_batch_id`) — mantém `cycle_state`, `is_active_cycle` e `expected_parturition_date` consistentes (sem sobrescrever `animals.reproductive_status` diretamente; reverter DG `prenha → pendente` limpa parto e recalcula estado).
  - `trg_sync_animal_reproductive_status` (`AFTER INSERT OR UPDATE ... OR DELETE`) — chama `fn_recompute_animal_reproductive_status`, protegendo ciclo novo contra DG de lote antigo.
  - `trg_handle_semen_batch_usage` — mantida intacta da Fase 0 (fora de escopo desta fase).
- **RPCs transacionais (`SECURITY DEFINER`, `search_path = public, pg_temp`, `FOR UPDATE` ordenado por UUID, `anon`/`PUBLIC` revogados):**
  - `fn_add_animals_to_lot(p_lot_id, p_animal_ids)` — retorno por item (`inserted`, `already_in_lot`, `conflict`, `ineligible`) + `partial`.
  - `fn_create_and_add_animal_to_lot(p_lot_id, p_tag_number, ...)` — normalização de brinco + delegação para `fn_add_animals_to_lot`.
  - `fn_create_resync_lot(...)` — valida lote pai, mesma org/fazenda/estação aberta, DG `vazia` + `cycle_state = 'vazia_liberada'` + `resynced_to_lot_id IS NULL`, marca vínculo pai como `encerrada` + `is_active_cycle = false` + `resynced_to_lot_id = v_new_lot_id` e gera agenda com coluna `title`.
  - `fn_remove_animal_from_lot(p_lot_animal_id)` — bloqueia remoção se já tiver IA, DG (`prenha`/`vazia`) ou `resynced_to_lot_id`.

| Invariante | Camada de Imposição |
|---|---|
| Ciclo ativo único por matriz | **Servidor:** índice único parcial + `FOR UPDATE` em `fn_add_animals_to_lot` / `fn_create_resync_lot` |
| Resync único a partir de lote pai após DG vazia | **Servidor:** `fn_create_resync_lot` (`resynced_to_lot_id`, `vazia_liberada`, `FOR UPDATE`) |
| Cross-tenant / cross-farm / matriz inativa bloqueados | **Servidor:** `has_org_role` + validações em todas as RPCs |
| Código de lote único por `(org, fazenda, estação)` | **Servidor:** `uq_iatf_lots_org_farm_season_code_norm` |
| Brinco único normalizado por `(org, fazenda)` | **Servidor:** `uq_animals_org_farm_tag_norm` + `normalize_tag_number` |
| DG de lote antigo não sobrescreve ciclo novo | **Servidor:** `trg_sync_animal_reproductive_status` + `fn_recompute_animal_reproductive_status` |
| Busca escapa `%` e `_` | **Cliente/Query (`db.ts`):** `escapeIlikePattern` em `getAvailableAnimalsForLot` e `getAnimalsPaginated` |
| Badges de conflito + bloqueio visual + Estação Ativa vs Histórico | **Cliente (`lots/page.tsx`):** badges `"Já no Lote X — estado"`, seleção bloqueada, toast parcial honesto e toggle Estação Ativa / Histórico |

---

## 3. Arquivos e Migrations Alterados
- `supabase/migrations/022_phase1_active_cycle_rpcs_and_constraints.sql` *(novo)* — aplicado no staging como `022` + patch `022b_fix_for_share_of_l` (consolidado em `022`).
- `src/lib/db.ts` — `escapeIlikePattern`, integração online de `addAnimalsToLot`, `createAndAddAnimalToLot`, `removeAnimalFromLot` e `createResyncLot` às RPCs transacionais com retorno por item, e enriquecimento de `getAvailableAnimalsForLot` com `active_lot_code` / `active_cycle_state`.
- `src/app/lots/page.tsx` — badges de conflito `"Já no Lote X — estado"`, bloqueio de seleção incompatível (inclusive em "Selecionar Todos"), tratamento honesto de inclusão parcial/recusada e separação **Estação Ativa** vs **Histórico / Todas as Estações**.
- `iatf-fase1-ciclo-ativo-matriz-relatorio.md` *(novo)*.

---

## 4. Testes de Aceitação no Staging (`jqdfurmccmshsilwldnh`)

### Bateria SQL em transação com rollback automático (**10/10 `PASS`**)
Fixtures temporárias criadas em `Org Staging Alpha` (`FIX-LOTE-A`, `FIX-LOTE-B`, `F1-PEND`, `F1-PREG`, `F1-VAZIA`), executadas como `op_alpha` (`authenticated`) e `admin_alpha`, com rollback ao final.

| Teste | Ação | Esperado | Obtido | Status |
|---|---|---|---|---|
| `T1_add_3_to_lot_a` | `fn_add_animals_to_lot(FIX-LOTE-A, [F1-PEND, F1-PREG, F1-VAZIA])` | `inserted_count = 3` | `inserted = 3` | **PASS** |
| `T2_pending_blocked_lot_b` | `fn_add_animals_to_lot(FIX-LOTE-B, [F1-PEND])` | `success=false`, `conflict_count=1`, nomeia `FIX-LOTE-A` | `Já no Lote "FIX-LOTE-A" — em_protocolo (em_andamento).` | **PASS** |
| `T3_pregnant_blocked_lot_b` | `fn_add_animals_to_lot(FIX-LOTE-B, [F1-PREG])` | `success=false`, `conflict_cycle_state='prenha'` | `Já no Lote "FIX-LOTE-A" — prenha (em_andamento).` | **PASS** |
| `T4_cross_tenant_blocked` | `op_alpha` tenta adicionar UUID de matriz da `Org Beta` | `success=false`, `ineligible_count=1` | `Matriz pertence a outra organização.` | **PASS** |
| `T5_resync_once_no_dup` | `fn_create_resync_lot` 2× para `F1-VAZIA` | 1ª sucesso, 2ª recusada sem duplicar | 1ª `lot_id = 0690491b-d811-406c-be1b-74ee62d0675f`, 2ª recusada (`DG atual: vazia / ciclo: encerrada`) | **PASS** |
| `T6_unique_active_cycle_index` | `INSERT` direto de 2º ciclo ativo para `F1-PEND` | `unique_violation` | `duplicate key value violates unique constraint "uq_iatf_lot_animals_one_active_cycle"` | **PASS** |
| `T7_dup_lot_code_blocked` | `INSERT` de lote `'  fix-lote-a  '` no mesmo escopo | `unique_violation` | `duplicate key value violates unique constraint "uq_iatf_lots_org_farm_season_code_norm"` | **PASS** |
| `T8_tag_normalization_no_dup` | `fn_create_and_add_animal_to_lot(FIX-LOTE-B, 'ABC1')` e `'  abc1  '` | `count(animals) = 1`, 2ª `already_existed = true` | `tag_count = 1`, `second_item_status = 'already_in_lot'` | **PASS** |
| `T9_old_dg_preserves_new_cycle_and_revert_clears_pp` | Atualizar DG antigo (`FIX-LOTE-A`) de `F1-VAZIA` e reverter `F1-PREG` de `prenha → pendente` | `F1-VAZIA` segue `em_protocolo`; parto de `F1-PREG` = `NULL` | `vazia_global_status = 'em_protocolo'`, `preg_reverted_pp = null` | **PASS** |
| `T10_scan_conflicts_admin` | `op_alpha` recusado (erro de permissão antes); `admin_alpha` executa `fn_scan_cycle_conflicts` | `conflict_count = 0` | `conflict_count = 0` | **PASS** |

- **Estado pós-execução:** `cycle_conflict_queue` = `0` linhas; fixtures `STG-001/002/003` em `STG-LOTE-TESTE` preservadas.
- **Verificações estáticas:** `npx tsc --noEmit` + `npx eslint src/lib/db.ts src/app/lots/page.tsx` = **`PASS`** (exit code `0`, 0 erros e 0 warnings).

### Itens `NOT EXECUTED` e Motivo
| Item | Status | Motivo |
|---|---|---|
| Teste visual E2E no Preview Vercel autenticado (badges `"Já no Lote X"`, toast parcial, filtro Estação Ativa/Histórico) | `NOT EXECUTED` | Preview protegido por login Vercel; `.env.local` local aponta para produção e não foi utilizado. |
| Teste de 2 transações HTTP realmente simultâneas contra o mesmo brinco/matriz | `NOT EXECUTED` | MCP executa SQL sequencial; a atomicidade está garantida por `FOR UPDATE` + índice único parcial `uq_iatf_lot_animals_one_active_cycle` (provado em `T6`). |

---

## 5. Rollback, Riscos Restantes e Veredito

- **Rollback (somente staging):** `git revert` do commit da Fase 1; no banco, dropar `trg_sync_animal_reproductive_status`, as 4 RPCs `fn_add_animals_to_lot` / `fn_create_and_add_animal_to_lot` / `fn_create_resync_lot` / `fn_remove_animal_from_lot`, os índices `uq_iatf_lot_animals_one_active_cycle`, `uq_iatf_lots_org_farm_season_code_norm`, `uq_animals_org_farm_tag_norm`, `cycle_conflict_queue`, e restaurar `fn_calculate_expected_parturition` da migration `021`.
- **Riscos restantes / próximos passos:**
  - Fluxo offline (`isSystemOffline()`) ainda usa lógica local simplificada (offline idempotente completo está fora de escopo desta fase).
  - Em produção futura, **não** criar `uq_iatf_lot_animals_one_active_cycle` antes de o humano resolver a fila `cycle_conflict_queue` (a migration `022` já adia automaticamente o índice se `conflict_count > 0`).
- **Veredito honesto da Fase 1:** **`PARCIAL`** *(núcleo de servidor/RPCs/constraints/UI concluído e validado no staging; aguardando validação visual do Muse no Preview Vercel após deploy de `staging` antes de iniciar Fase 2).*

---

## 6. Correção Curta — Badge Prévio de Conflito (23/12/2026)

- **Branch / Commit base da correção:** `staging` / `4d8fc2d11fc499e57b49397b6a4a915094798f0f` (`4d8fc2d`)
- **Commit da correção:** *(registrado no commit imediatamente após esta atualização — `git log -1` na branch `staging`)*
- **Ambiente executado:** exclusivamente Supabase staging **`jqdfurmccmshsilwldnh`** (`us-west-2`) e branch Git `staging`. **Produção (`skjllqqdhtbrwspwxgqe`) e `main` seguem intocadas.** `.env.local` local não foi lido nem executado.
- **RPCs / constraints da Fase 1 alteradas:** **nenhuma** — os dados de `is_active_cycle` e `cycle_state` já estavam corretos no servidor e as policies `tenant_isolation_iatf_lot_animals` e `tenant_isolation_iatf_lots` já permitem leitura por `{authenticated}` dentro de `get_user_org_ids()`.

### 6.1 Causas-raiz identificadas
1. **Erro silencioso `PGRST201` (FK ambígua no PostgREST) em `getAvailableAnimalsForLot` (`src/lib/db.ts`):** a migration `022` criou uma segunda FK entre `iatf_lot_animals` e `iatf_lots` (`iatf_lot_animals_resynced_to_lot_id_fkey`, além de `iatf_lot_animals_lot_id_fkey`). O embed `.select('animal_id, cycle_state, iatf_lots!inner(code, status)')` falhava com `PGRST201` e retornava `data: null`; como `error` não era verificado, `conflictMap` chegava vazio. Por isso `STG-001` só era bloqueada pelo fallback `!isConflict && isPregnant` e `STG-003` aparecia livre/selecionável.
2. **Mesmo risco `PGRST201` em outros dois embeds de `iatf_lot_animals → iatf_lots` (`src/lib/db.ts`):** `getAnimalHistory` (linha ~3331) e `getLotCategoryReports` (linha ~8521) usavam `iatf_lots` sem desambiguar a FK `iatf_lot_animals_lot_id_fkey`.
3. **Status exibido stale + estado do botão "Selecionar Todos" (`src/app/lots/page.tsx`):**
   - O pill de status à direita exibia `animal.reproductive_status` mesmo quando havia conflito ativo em outro lote (podendo exibir `vazia`).
   - O rótulo `Selecionar Todos` / `Desmarcar Todos` comparava `selectedAnimalIds.length === availableAnimals.length` em vez da quantidade de matrizes **elegíveis** (não bloqueadas), e não desabilitava quando havia 0 elegíveis.
4. **Dado stale pré-`022` no staging:** `STG-003` (`859bfa9f-4636-472e-8f39-e3fc83d6274d`) ainda tinha `animals.reproductive_status = 'vazia'` (backfill da `022` rodou antes da criação de `trg_sync_animal_reproductive_status`), embora seu vínculo ativo em `STG-LOTE-TESTE` já tivesse `cycle_state = 'em_protocolo'`, `is_active_cycle = true`.

### 6.2 Arquivos alterados
- `src/lib/db.ts`:
  - `getAvailableAnimalsForLot` (online): substituiu o embed ambíguo `iatf_lots!inner(code, status)` por **2 queries diretas e imunes a ambiguidade de FK** (`iatf_lot_animals` filtrando `is_active_cycle = true` e `lot_id != lotId`, depois `iatf_lots` por `id`), com `console.error` em caso de falha, cobrindo `em_protocolo`, `inseminada` e `prenha`, e garantindo que `reproductive_status` retornado para exibição nunca caia para `'vazia'` quando houver conflito ativo.
  - `getAvailableAnimalsForLot` (offline): passou a enriquecer também conflitos de outros lotes a partir de `offlineDb.lot_animals` e `offlineDb.lots`.
  - `getAnimalHistory` e `getLotCategoryReports`: desambiguaram o embed para `iatf_lots!iatf_lot_animals_lot_id_fkey` e `iatf_lots!iatf_lot_animals_lot_id_fkey!inner`, respectivamente (nomes confirmados via `pg_constraint` no staging).
- `src/app/lots/page.tsx`:
  - Adicionou critério único `isAnimalBlockedForLot` (`Boolean(ext.active_lot_code) || reproductive_status === 'prenha'`) e `eligibleAvailableAnimals`.
  - Badge prévio no formato **`Já no Lote {active_lot_code} — {active_cycle_state}`** para todo ciclo ativo incompatível (`em_protocolo`, `inseminada`, `prenha`).
  - Pill de status à direita exibe `ext.active_cycle_state || 'em_protocolo'` quando `isConflict === true` (nunca cai para `'vazia'`).
  - Clique bloqueado com toast nomeando lote e estado; `"Selecionar Todos"` exclui bloqueadas, compara contra `eligibleAvailableAnimals.length` e fica desabilitado quando `0` elegíveis. Matrizes livres/vazias sem ciclo ativo seguem selecionáveis normalmente.

### 6.3 Evidências antes/depois no Staging (`jqdfurmccmshsilwldnh`)

**Recompute do status derivado de `STG-003` (`859bfa9f-4636-472e-8f39-e3fc83d6274d`):**
- **Antes:** `animals.reproductive_status = 'vazia'`; vínculo em `STG-LOTE-TESTE` (`f647b1be-32bf-4db5-a50e-94a151aaad2f`) já estava `cycle_state = 'em_protocolo'`, `is_active_cycle = true`, `pregnancy_status = 'pendente'`.
- **Ação:** `SELECT public.fn_recompute_animal_reproductive_status('859bfa9f-4636-472e-8f39-e3fc83d6274d');` → retornou `'em_protocolo'`.
- **Depois:** `animals.reproductive_status = 'em_protocolo'` (alinhado ao ciclo ativo em `STG-LOTE-TESTE`).

**Simulação SQL equivalente às 2 queries de `getAvailableAnimalsForLot`:**

| Cenário / Matriz | UUID | `reproductive_status` | `active_lot_code` | `active_cycle_state` | Resultado esperado na UI | Status |
|---|---|---|---|---|---|---|
| Abrindo `F1-RECHECK`: `STG-001` | `719d199e-2a88-49d9-beb0-121130c39423` | `prenha` | `STG-LOTE-TESTE` | `prenha` | Badge `Já no Lote STG-LOTE-TESTE — prenha`, bloqueada, fora do Selecionar Todos | **PASS (SQL)** |
| Abrindo `F1-RECHECK`: `STG-003` | `859bfa9f-4636-472e-8f39-e3fc83d6274d` | `em_protocolo` | `STG-LOTE-TESTE` | `em_protocolo` | Badge `Já no Lote STG-LOTE-TESTE — em_protocolo`, bloqueada, fora do Selecionar Todos | **PASS (SQL)** |
| Abrindo novo lote hipotético: `STG-002` | `8ef3df72-09cf-418d-bb55-a69c45308048` | `em_protocolo` | `F1-RECHECK` | `em_protocolo` | Badge `Já no Lote F1-RECHECK — em_protocolo`, bloqueada, fora do Selecionar Todos | **PASS (SQL)** |
| Controle positivo (matriz livre): `STG-A01` (`Org Staging Alpha`) | `aaaaaaaa-aaaa-4aaa-8aaa-000000000091` | `vazia` | `null` | `null` | Sem badge de conflito, selecionável normalmente | **PASS (SQL)** |

- **Verificações estáticas:**
  - `npx tsc --noEmit`: **`PASS`** (exit code `0`)
  - `npx eslint src/lib/db.ts src/app/lots/page.tsx`: **`PASS`** (exit code `0`, 0 erros, 0 warnings)
- **Políticas RLS confirmadas (`pg_policies`):**
  - `iatf_lot_animals`: `tenant_isolation_iatf_lot_animals` (`ALL`, `{authenticated}`, `l.organization_id IN (SELECT get_user_org_ids())`)
  - `iatf_lots`: `tenant_isolation_iatf_lots` (`ALL`, `{authenticated}`, `organization_id IN (SELECT get_user_org_ids())`)

### 6.4 Itens `NOT EXECUTED` e Veredito Atualizado

| Item | Status | Motivo |
|---|---|---|
| Reteste visual E2E no Preview Vercel autenticado (`STG-003` com badge `"Já no Lote STG-LOTE-TESTE — em_protocolo"`, bloqueio ao clicar, `"Selecionar Todos"` desabilitado/excluindo bloqueadas, matriz livre selecionável e sem regressão em inclusão parcial/DG/Manejo Coletivo) | `NOT EXECUTED` | Aguarda deploy automático do push na branch `staging` no Preview protegido por login Vercel e reconferência do Muse; `.env.local` local aponta para produção e não foi utilizado. |

- **Veredito honesto atualizado da Fase 1:** **`PARCIAL`** *(causa raiz `PGRST201` eliminada nos 3 pontos de `src/lib/db.ts`, badge/bloqueio/botão corrigidos em `src/app/lots/page.tsx`, status stale de `STG-003` sincronizado no staging, `tsc`/`eslint` `PASS` e consultas SQL `PASS`; pendente apenas a reconferência visual do Muse no Preview Vercel após deploy de `staging`).*

---

*Fim da correção curta da Fase 1. Nenhuma outra fase foi iniciada.*
