# Relatório — IATF Fase 2: Sêmen com Fonte Única e IA Transacional

- **Fase:** Fase 2 — Sêmen com Fonte Única e IA Transacional
- **Branch Git:** `staging`
- **Commit inicial:** `e68d5c004df0cdcd236850a0109f728b9ddc71fe` (`e68d5c0`)
- **Commit final:** *(registrado no commit imediatamente após este relatório — `git log -1` na branch `staging`)*
- **Data:** `2026-12-23`
- **Ambiente alvo:** Supabase staging **`jqdfurmccmshsilwldnh`** (`us-west-2`, PostgreSQL `17.12.0.012`), Preview Vercel `iatf-git-staging-samoel-duarte-lacerda-s-projects.vercel.app`.
- **Confirmação explícita sobre produção:** **PRODUÇÃO (`skjllqqdhtbrwspwxgqe`) E `main` NÃO FORAM TOCADAS.** O MCP Supabase aponta exclusivamente para `jqdfurmccmshsilwldnh`. `.env.local` local não foi lido nem executado.
- **Achados cobertos:** `C01`, `C02`, `C04`, `C05`, `A01`, `A02`, `A03`, `A04`, `A05`, `A16`, `M01`, `M02`.
- **Fora de escopo:** offline idempotente completo, reconciliação histórica de saldos de produção, relatórios/dashboard além do necessário para provar saldo e qualquer toque em produção.
- **Veredito honesto:** **`PARCIAL`** *(todas as invariantes de servidor, fonte única, identidade anti-fragmentação, reserva, trânsito, estorno/troca atômica, corte da trigger legada `trg_handle_semen_batch_usage`, bateria numérica T1–T11 + extras `PASS` no staging, alinhamento do dashboard via `v_legacy_semen_batches_projection` e `tsc`/`eslint` `PASS` sem erros/warnings; permanecem `NOT EXECUTED` apenas a verificação visual E2E no Preview Vercel autenticado após deploy e teste de concorrência HTTP multi-sessão real).*

---

## 1. Arquitetura da Fonte Única e Corte da Trigger Legada

- **Livro-razão único:** `public.genetic_inventory_movements` + projeção consistente `public.genetic_inventory_balances` + view `public.v_genetic_inventory_available` (`security_invoker = true`) expondo `quantity_physical`, `quantity_reserved`, `quantity_in_transit` e `quantity_free = physical - reserved - in_transit` por organização, fazenda, partida genética, touro, sexagem, proprietário/custódia, botijão e caneca.
- **Identidade única de partida:** `normalize_batch_number` + índices únicos parciais `uq_genetic_materials_semen_identity` e `uq_genetic_material_batches_identity` + RPC `fn_find_or_create_genetic_batch` (evita fragmentação por texto solto; atributos distintos como sexagem/central/rack criam registros explícitos).
- **Fazenda principal por flag/ID único (nunca por nome):** `fn_resolve_main_farm_id` e `fn_assert_main_farm_for_stock` usam exclusivamente `farms.is_main_farm = true`; fallback `.ilike('name', '%principal%')` removido de `geneticInventoryService.ts` e `src/app/estoque-semen/page.tsx`.
- **Projeção somente leitura do legado:** view `public.v_legacy_semen_batches_projection` (`security_invoker = true`) projeta saldos da fonte única; `public.semen_batches` teve policy `ALL` substituída por `SELECT` e privilégios `INSERT/UPDATE/DELETE/TRUNCATE/TRIGGER/REFERENCES` revogados de `anon`/`authenticated`. `getSemenBatches` (online) agora lê exclusivamente `v_legacy_semen_batches_projection`, alinhando o dashboard (`src/app/page.tsx`).
- **Plano de corte da trigger legada `trg_handle_semen_batch_usage`:**
  1. Migrations `023`, `024` e `025` aplicadas primeiro no staging `jqdfurmccmshsilwldnh`.
  2. Bateria numérica T1–T11 executada com rollback automático (**100% `PASS`**), provando 1 IA = 1 baixa única no ledger genético e `semen_batches` intacta (`0` linhas).
  3. Migration `026_phase2_drop_legacy_semen_trigger.sql` executada somente após prova: `DROP TRIGGER IF EXISTS trg_handle_semen_batch_usage ON public.iatf_lot_animals`.
  4. Triggers remanescentes confirmadas via `pg_trigger`: `trg_calculate_expected_parturition` e `trg_sync_animal_reproductive_status`.
  5. A função `public.fn_handle_semen_batch_usage()` foi preservada para rollback explícito caso necessário.

---

## 2. Mapa de Invariantes (Servidor × Cliente)

| Invariante | Camada de Imposição |
|---|---|
| Ledger genético é fonte única; sem saldo negativo (`reserved + in_transit <= physical`) | **Servidor:** CHECKs em `genetic_inventory_balances` + `FOR UPDATE` nas RPCs |
| Identidade única de partida (normalização + atributos explícitos) | **Servidor:** `normalize_batch_number`, índices `uq_genetic_materials_semen_identity` / `uq_genetic_material_batches_identity`, `fn_find_or_create_genetic_batch` |
| Fazenda principal por `is_main_farm = true` (renomear não altera destino) | **Servidor:** `fn_resolve_main_farm_id` / `fn_assert_main_farm_for_stock` + **Cliente:** `validateMainFarmSemenLock` e `estoque-semen/page.tsx` |
| Idempotência por UUID de evento (`ia_event_id` e `idempotency_key`) | **Servidor:** `uq_gen_mov_ia_event_usage`, `idx_gen_mov_idempotency`, `uq_gen_res_idempotency`, `uq_gen_transit_idempotency` |
| Isolamento estrito de custódia (próprio vs cliente) | **Servidor:** `owner_client_id IS NOT DISTINCT FROM` em todas as RPCs |
| Retirada para campo em trânsito não baixa físico em dobro | **Servidor:** `fn_dispatch_genetic_to_field`, `fn_return_genetic_from_field`, baixa combinada em `fn_execute_lot_ia_batch` (`physical -= 1`, `in_transit -= 1`) |
| Troca A → B e remoção de IA com compensação auditável (`REVERSAL`) | **Servidor:** `fn_execute_lot_ia_batch` (debita B antes de estornar A), `fn_execute_individual_ia`, `fn_remove_lot_ia` |
| Perda positiva recusada; estorno de transferência por `transfer_group_id` 1× apenas | **Servidor:** `fn_process_genetic_adjustment`, `fn_process_genetic_reversal` + `uq_gen_mov_reversed_transfer_group` |
| RBAC ativo (`admin`/`veterinarian`/`operator`) e autoria `auth.uid()` | **Servidor:** `has_org_role` + `created_by_user_id = auth.uid()` + `genetic_audit_logs` + `REVOKE` de `PUBLIC`/`anon` |
| Seletor IA sem cache stale e sem engolir erro PostgREST | **Cliente:** `getAvailableGeneticStockForIA` consulta `v_genetic_inventory_available` sem cache e retorna `{ data, error }` explícito exibido na UI |
| Retorno parcial/bloqueado honesto por matriz | **Servidor + Cliente:** `fn_execute_lot_ia_batch` retorna `{ success, partial, consumed_count, idempotent_count, blocked_count, items }` + tratamento explícito em `BatchLotManagementModal.tsx` |

---

## 3. Migrations e Arquivos Alterados

### Migrations (aplicadas no staging `jqdfurmccmshsilwldnh`)
- `supabase/migrations/023_phase2_single_source_schema.sql`
- `supabase/migrations/024_phase2_ledger_and_transit_rpcs.sql`
- `supabase/migrations/025_phase2_transactional_ia_rpcs.sql`
- `supabase/migrations/026_phase2_drop_legacy_semen_trigger.sql`

### Código TypeScript / React
- `src/lib/types/genetic-inventory.ts` — `GeneticIAStockOption` e `idempotencyKey` nos payloads.
- `src/lib/services/geneticInventoryService.ts` — `validateMainFarmSemenLock` exclusivamente por `is_main_farm`, `processInbound` via `fn_find_or_create_genetic_batch` (sem espelhar `semen_batches`), `idempotencyKey` nas operações, `getAvailableGeneticStockForIA` (sem cache stale e sem engolir erro) e wrappers `reserveGeneticDoses`, `releaseGeneticReservation`, `dispatchGeneticToField`, `returnGeneticFromField`.
- `src/lib/db.ts` — `Farm.is_main_farm`, campos da fonte única em `LotAnimal`/`AnimalManagement`, `getSemenBatches` (online) projetando de `v_legacy_semen_batches_projection`, `deductGeneticInventoryForSemenBatch` desativada, `removeLotAnimalIA`, `executeStepIA` via `fn_execute_individual_ia` e `executeBatchLotManagementIA` via `fn_execute_lot_ia_batch`.
- `src/app/estoque-semen/page.tsx` — resolução de `mainFarm` exclusivamente por `Boolean(f.is_main_farm)`.
- `src/components/BatchLotManagementModal.tsx` — seletor da fonte única com `Partida • Disp (Fís) • Proprietário • B/C`, erro visível se consulta falhar, envio de `(genetic_material_batch_id, tank_id, canister_id, owner_client_id, event_id)` e alerta explícito para IA parcial/bloqueada.
- `src/components/AnimalManagementModal.tsx` — mesmo seletor da fonte única sem cache stale, erro visível, chamada transacional e correção do warning `react-hooks/exhaustive-deps` (`farmId`).
- `iatf-fase2-semen-fonte-unica-ia-relatorio.md` *(novo)*.

---

## 4. Aceitação Numérica no Staging (`jqdfurmccmshsilwldnh`)

Executada em transação com rollback automático (`PHASE2_TEST_REPORT` / `PHASE2_EXTRA_TESTS`) usando JWT `authenticated` de `admin.alpha` (`10000000-0000-4000-8000-000000000001`), `viewer.alpha` (`...0003`) e `inact.alpha` (`...0004`) em `Org Staging Alpha` (`aaaaaaaa-aaaa-4aaa-8aaa-000000000001`). Fixtures `STG-001/002/003` em `STG-LOTE-TESTE`/`F1-RECHECK` não foram alteradas.

| Teste | Cenário (antes → ação → depois) | Obtido | Status |
|---|---|---|---|
| `T1_batch30` | Entrada `100` (`PART-T1-A`) → IA em lote de `30` de uma vez | `consumed=30`, `blocked=0`, `bal_physical=70`, `view_free=70`, `ledger_net=70` | **PASS** |
| `T2_one_by_one30` | Entrada `100` (`PART-T2-ONE`) → `30` salvas 1 a 1 | `consumed=30`, `bal_after=70` | **PASS** |
| `T3_replay30` | Reenvio das mesmas `30` com mesmo `event_id` | `consumed=0`, `idempotent=30`, `bal_after=70` | **PASS** |
| `T4_low10_try15` | Entrada `10` (`PART-T4-LOW`) → tentar IA em `15` | `partial=true`, `consumed=10`, `blocked=5`, `bal_after=0` | **PASS** |
| `T5_custody` | Mesmo lote textual (`PART-T5-CUSTODY`): próprio `5` + cliente `100` → IA própria de `10` | `partial=true`, `consumed=5`, `blocked=5`, `own_after=0`, `client_after=100` | **PASS** |
| `T6_transit30` | Entrada `100` (`PART-T6-TRANSIT`) → retirar `30` p/ campo → IA `30` com `transit_id` (+ retorno integral de lote extra `10`) | `consumed=30`, `bal_physical=70`, `in_transit_after=0`, `free_after=70`, `return_status='returned'` | **PASS** |
| `T7_swap_A_to_B` | Troca partida A (`70`) → B (`10`) em 1 matriz | `status='swapped'`, `A_after=71`, `B_after=9` | **PASS** |
| `T8_remove_IA` | Remoção/estorno da IA na partida B (`9`) | `success=true`, `B_after=10`, `has_reversal=true`, `cycle_state_after='em_protocolo'` | **PASS** |
| `T9_50` | `50` IAs com saldo `50` e `50` IAs com saldo `20` | `suf_consumed=50`/`suf_bal=0`; `insuf_consumed=20`/`insuf_blocked=30`/`insuf_bal=0` | **PASS** |
| `T10_no_fragment` | Duas entradas `'  part-t10-dup  '` (`40`) e `'PART-T10-DUP'` (`60`) | `same_batch_id=true`, `reused_batch=true`, `bal_after=100` | **PASS** |
| `T11_rules` | Transf `15` Caneca 1→2, estorno perna 1, 2º estorno perna 2, perda positiva, renomear fazenda principal, RBAC viewer/inativo | `c1_after_rev=100`, `c2_after_rev=0`, 2º estorno recusado (`grupo 8d32e1b3-... já foi estornado`), perda positiva recusada (`Perda não pode ser positiva.`), `main_farm_same_after_rename=true`, viewer/inativo negados, `legacy_semen_batches_count=0` | **PASS** |
| `Extras` | Reserva `4` de `10` → IA individual avulsa → liberar `4`; `INSERT` direto em `semen_batches` por `authenticated`; `SELECT` em `v_genetic_inventory_available` por `anon` | `reserve_free_after=6`, `indiv_ia_status='consumed'`, `released=4`, `final_bal_phys=9`, `final_bal_res=0`, `legacy_write_err='permission denied for table semen_batches'`, `anon_view_err='permission denied for view v_genetic_inventory_available'` | **PASS** |

- **Regressão Fases 0/1 (fixtures preservadas):**
  - `STG-001`: `prenha` em `STG-LOTE-TESTE` (`is_active_cycle = true`).
  - `STG-002`: `em_protocolo` em `F1-RECHECK` (`is_active_cycle = true`) e `vazia_liberada` em `STG-LOTE-TESTE` (`is_active_cycle = false`).
  - `STG-003`: `em_protocolo` em `STG-LOTE-TESTE` (`is_active_cycle = true`).

---

## 5. Itens `NOT EXECUTED`, Riscos Restantes e Rollback

| Item | Status | Motivo |
|---|---|---|
| Teste visual E2E no Preview Vercel autenticado (seletor da fonte única, erro visível, IA em lote/individual, dashboard e regressão Fases 0/1) | `NOT EXECUTED` | Preview protegido por login Vercel; `.env.local` local aponta para produção e não foi utilizado. |
| Teste de 50 requisições HTTP realmente paralelas/simultâneas contra o mesmo saldo | `NOT EXECUTED` | MCP executa SQL em conexão única; atomicidade garantida no banco por `FOR UPDATE` + `CHECK (quantity_reserved + quantity_in_transit <= quantity_available)` + `CHECK (quantity_available >= 0)`. |

- **Riscos restantes / pendências fora do escopo desta fase:**
  - Fluxo offline (`isSystemOffline()`) ainda opera sobre IndexedDB legado (offline idempotente completo pertence à fase seguinte).
  - `insertSemenBatch` permanece declarada em `src/lib/db.ts` sem nenhum caller em `src/` (a tabela `semen_batches` já bloqueia escrita direta de `authenticated` no servidor).
  - Na promoção futura para produção, reconciliar saldos históricos e executar `026` somente após conferir divergências entre `semen_batches` e o ledger genético.
- **Rollback (somente staging):** `git revert` do commit da Fase 2; no banco, recriar `trg_handle_semen_batch_usage` usando a função preservada `public.fn_handle_semen_batch_usage()`, restaurar `semen_batches` policy se necessário, e reverter views/RPCs/colunas das migrations `023`–`026`.

---

*Fim da Fase 2. Nenhuma outra fase foi iniciada.*
