# Relatório — IATF Fase 3: Offline Idempotente, Sincronização e Reconciliação Histórica Assistida

- **Fase:** Fase 3 — Offline Idempotente, Sincronização e Reconciliação Histórica Assistida
- **Branch Git:** `staging`
- **Commit inicial:** `e42496a01cad79df1e1f2b7f9acc87e7cdcf783d` (`e42496a`)
- **Commit final:** *(registrado no commit imediatamente após este relatório — `git log -1` na branch `staging`)*
- **Data:** `2026-12-23`
- **Ambiente alvo:** Supabase staging **`jqdfurmccmshsilwldnh`** (`us-west-2`, PostgreSQL `17.12.0.012`), Preview Vercel `iatf-git-staging-samoel-duarte-lacerda-s-projects.vercel.app`.
- **Confirmação explícita sobre produção:** **PRODUÇÃO (`skjllqqdhtbrwspwxgqe`) E `main` NÃO FORAM TOCADAS.** O MCP Supabase aponta exclusivamente para `jqdfurmccmshsilwldnh`. `.env.local` local não foi lido nem executado. A reconciliação histórica desta fase foi executada **somente sobre os dados do staging**; produção figura exclusivamente no plano documental futuro (Seção 5).
- **Achados cobertos:** `C06`, `A09`, `A10`, `A18`, `M09` e reconciliação de `C01`/`C03`.
- **Fora de escopo:** cálculos/relatórios/importação da Fase 4, qualquer ajuste histórico aplicado em produção e qualquer toque em produção.
- **Veredito honesto:** **`PARCIAL`** *(migration `027`, deduplicação/dependência/conflito no servidor, tombstones com proteção de pendências, isolamento por lote/usuário/organização, checklist real de curral, PWA sem `skipWaiting()` automático, backup/restore idempotente, reconciliação somente leitura real do staging, bateria `A1`–`A7` 100% `PASS` e `tsc`/`eslint` `PASS` com 0 erros/0 warnings; permanecem `NOT EXECUTED` apenas o E2E visual no Preview Vercel com aba fechada no navegador e o teste entre 2 aparelhos físicos simultâneos).*

---

## 1. Arquivos, Migration `027` e Mapa de Invariantes

### Migration aplicada no staging (`jqdfurmccmshsilwldnh`)
- `supabase/migrations/027_phase3_offline_idempotency_and_reconciliation.sql`:
  - Revoga `EXECUTE` da RPC legada `public.fn_increment_semen_batch_used(UUID, INT)` de `PUBLIC`, `anon` e `authenticated`.
  - Cria tabela `public.offline_sync_events` (`event_id UUID PK`, `organization_id`, `user_id`, `device_id`, `operation_type`, `entity_table`, `record_id`, `depends_on_event_id`, `expected_updated_at`, `payload_hash`, `status IN ('applied','conflict','rejected')`, `response_json`, `created_at`), com RLS `SELECT` por `get_user_org_ids()` e escrita revogada de `PUBLIC`/`anon`/`authenticated`.
  - Cria RPC transacional `public.fn_process_offline_sync_event(...)`:
    - Deduplicação por `event_id` + verificação de `payload_hash` (mesmo `event_id` + payload igual = `duplicate`; payload divergente = `rejected`).
    - Dependência causal (`depends_on_event_id` exige evento pai `'applied'`; senão retorna `dependency_pending`).
    - Concorrência otimista (`expected_updated_at` vs `updated_at` com `FOR UPDATE`): retorna `conflict` com `server_snapshot` e `client_payload`.
    - Reúsa diretamente as RPCs transacionais das Fases 1–2 (`fn_execute_lot_ia_batch`, `fn_execute_individual_ia`, `fn_add_animals_to_lot`, `fn_create_and_add_animal_to_lot`, `fn_remove_animal_from_lot`) e isola DG/D0/D9 estritamente ao registro/lote alvo.
  - Cria RPCs de reconciliação somente leitura:
    - `public.fn_reconcile_semen_inventory(p_organization_id, p_physical_counts)`
    - `public.fn_reconcile_animal_conflicts(p_organization_id)`
  - Cria RPC administrativa para ajuste compensatório explícito:
    - `public.fn_apply_approved_reconciliation_adjustment(...)` (`admin` somente, exige `p_physical_count_ref`, `p_reason` e `p_idempotency_key`, delegando para `fn_process_genetic_adjustment`).

### Código TypeScript / React / PWA
- `src/lib/offline/offlineDb.ts`: `SyncQueueItem` com `event_id`, `user_id`, `device_id`, `operation_type`, `depends_on_event_id`, `expected_updated_at` e status `'conflict'`; tabelas `genetic_stock_available` e `sync_conflicts` no Dexie `version(6)`.
- `src/lib/offline/syncEngine.ts`: `APP_VERSION = '2026.12.23-p3'`, `device_id` persistido, recuperação de `processing` mantendo `event_id`, bloqueio de ultrapassagem de dependentes/mesmo `record_id`, sync-down com **tombstone/expurgo** protegendo registros com pendência local, leitura da fonte única `v_genetic_inventory_available`, métodos isolados por lote (`recordOfflineLotIAItem`, `recordOfflineStepIA`, `recordOfflineStepDG`, `recordOfflineLotAnimalDG`), gerenciamento de fila/conflitos (`retryQueueItem`, `discardQueueItem`, `resolveConflict`) e **`importBlackboxBackup`** validando org e deduplicando por `event_id`.
- `src/lib/db.ts`: branch offline de `executeBatchLotManagementIA` e `executeStepIA` direcionado às RPCs transacionais via `syncEngine.recordOfflineLotIAItem` / `recordOfflineStepIA` (com aviso de pendência caso saldo local insuficiente; sem tocar `semen_batches`).
- `public/sw.js` e `src/components/PWARegistration.tsx`: `CACHE_NAME = 'iatf-pwa-v6'`, `SW_VERSION = '2026.12.23-p3'`, pré-cache de `/`, `/lots`, `/animals`, `/agenda`, `/estoque-semen`, remoção de `skipWaiting()` automático no `install` e ativação adiada caso haja fila/sync pendente.
- `src/components/offline/CurralPrepModal.tsx`: checklist real (fazenda, estação, rotas PWA, lotes, matrizes, saldos únicos e versão do app); exibe `"Preparo Parcial"` com lista explícita de pendências se faltar qualquer item.
- `src/components/offline/SyncStatusBadge.tsx`: contadores `Pendentes`/`Falhos`/`Conflitos`, lista de itens falhos/em conflito com motivo, ações **Reenviar**, **Descartar (com confirmação)**, **Manter servidor / Reenviar local**, e **Restaurar Backup Local (JSON)**.

| Invariante | Camada de Imposição |
|---|---|
| Deduplicação de evento offline e rejeição de payload divergente | **Servidor:** `offline_sync_events` PK `event_id` + `payload_hash` em `fn_process_offline_sync_event` |
| Dependência causal (pai antes de filho; sem ultrapassagem) | **Servidor + Cliente:** `depends_on_event_id` em `fn_process_offline_sync_event` e `blockedEventIds`/`blockedRecordKeys` em `syncEngine.syncNow()` |
| Conflito entre aparelhos explícito (nunca sobrescreve silencioso) | **Servidor + Cliente:** `expected_updated_at` vs `updated_at` (`FOR UPDATE`) + `offlineDb.sync_conflicts` + UI em `SyncStatusBadge.tsx` |
| Tombstone sem ressuscitar registro removido e sem apagar pendência | **Cliente:** `reconcileTable` em `syncDownAllData()` / `downloadFarmDataForCurral()` |
| IA/DG offline isolados ao ciclo/lote alvo, sem RPC legada | **Servidor + Cliente:** `fn_increment_semen_batch_used` revogada + `fn_process_offline_sync_event` por `lot_animal_id`/`management_id` |
| Isolamento por usuário e organização / logout seguro | **Cliente:** `setOfflineDbScope(userId, orgId)` (Fases 0–3) + validação `organizationId` em `importBlackboxBackup` |
| Reconciliação aritmética somente leitura + ajuste compensatório | **Servidor:** `fn_reconcile_semen_inventory`, `fn_reconcile_animal_conflicts`, `fn_apply_approved_reconciliation_adjustment` (`admin`) |

---

## 2. Reconciliação Histórica Somente Leitura no Staging Real (`dae99a7a-fda3-45ac-8938-a323bb4a8a79`)

Executada via `fn_reconcile_semen_inventory` e `fn_reconcile_animal_conflicts` (nenhuma mutação aplicada).

| Posição | Partida | Proprietário | Entradas | Saídas/Perdas | USAGE | Ledger Net | Físico | Reservado | Em Trânsito | Livre | Diff Ledger×Saldo | IAs Vinculadas |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| `F2-RECHECK-BOT` / Caneca `1` | `F2-RECHECK` (`bb0a1abb-...`) | Próprio (`NULL`) | `10` | `0` | `0` | **`10`** | **`10`** | `0` | `0` | **`10`** | **`0`** | `0` |

- **`legacy_comparison`:** `[]` (nenhuma linha legada em `semen_batches`).
- **`fragmented_batches`:** `[]` (nenhuma partida fragmentada).
- **`conflicts`:** `[]` (zero conflitos ativos).
- **`probable_resyncs`:** `[{ tag_number: "STG-002", from_lot_code: "STG-LOTE-TESTE", from_state: "vazia_liberada", to_lot_code: "F1-RECHECK", to_state: "em_protocolo" }]` — detectado corretamente em modo leitura, sem alterar histórico.

---

## 3. Bateria de Aceitação no Staging (`jqdfurmccmshsilwldnh`) — `A1`–`A7`

Executada em transação com rollback automático (`PHASE3_TEST_REPORT`) usando JWT `authenticated` de `admin.alpha` (`10000000-0000-4000-8000-000000000001`) e `op.alpha` (`...0002`) em `Org Staging Alpha`. Fixtures vivas (`STG-001/002/003` e `F2-RECHECK` = `10`) permaneceram intactas.

| Teste | Cenário (antes → ação → depois) | Obtido | Status |
|---|---|---|---|
| `A1` | Dois aparelhos editam DG da mesma matriz com `expected_updated_at = t0` (`dev-A` = `prenha`, `dev-B` = `vazia`) | `A1_dg1_status='applied'`, `A1_dg2_status='conflict'`, `A1_dg2_has_snapshots=true` | **PASS** |
| `A2` | Replay de IA offline com mesmo `event_id` (simula queda de aba) + tentativa com mesmo `event_id` e `ecc_ia` alterado (`3.0 -> 4.5`) | 1ª: `applied` (saldo `10 -> 9`); 2ª: `duplicate` (saldo permanece **`9`**); divergente: `rejected` | **PASS** |
| `A3` | Evento filho com `depends_on_event_id` não aplicado → aplica pai → reenvia filho | Antes: `dependency_pending`; após pai: `applied` | **PASS** |
| `A4` | IA/DG no `F3-LOTE-A` com `F3-MAT-01` também vinculada em `F3-LOTE-B` (`vazia_liberada`) | `F3-LOTE-B` inalterado: `cycle_state='vazia_liberada'`, `pregnancy_status='vazia'` | **PASS** |
| `A5` | `fn_reconcile_semen_inventory` (`physical_count=8` informado com saldo `9`) + `fn_reconcile_animal_conflicts` | `inbound=10`, `usage=1`, `ledger_net=9`, `balance_physical=9`, `ledger_vs_balance_diff=0`, `ia_executed_count=1`, `physical_informed=8`, `diff_vs_physical=-1`, `conflicts=0` | **PASS** |
| `A6` | `fn_apply_approved_reconciliation_adjustment` (`-1`, ref `INV-F3-2026-12-23`) como `admin` e tentativa como `operator` | `admin`: `success=true`, saldo `9 -> 8` (novo movimento preservando histórico); `operator`: bloqueado (`Apenas administradores ativos...`) | **PASS** |
| `A7` | Chamada direta de `authenticated` à RPC legada `fn_increment_semen_batch_used` | Bloqueada: `permission denied for function fn_increment_semen_batch_used` | **PASS** |

- **Verificações estáticas:**
  - `npx tsc --noEmit`: **`PASS`** (exit code `0`).
  - `npx eslint` nos 6 arquivos alterados: **`PASS`** (exit code `0`, 0 erros e 0 warnings, após remover o import não usado `OfflineSemenBatch`).

---

## 4. Itens `NOT EXECUTED` e Motivo

| Item | Status | Motivo |
|---|---|---|
| Teste visual E2E no Preview Vercel autenticado (fechar aba durante sync real no navegador, trocar usuário com fila pendente no browser, validar checklist `CurralPrepModal`, tombstone de matriz removida e restaurar JSON pela UI) | `NOT EXECUTED` | Preview protegido por login Vercel; `.env.local` local aponta para produção e não foi utilizado. |
| Teste com dois aparelhos físicos offline sincronizando em ordens opostas pela UI | `NOT EXECUTED` | Sem dispositivos físicos disponíveis; protocolo de detecção otimista provado via SQL em `A1`. |

---

## 5. Plano de Corte para Produção Futura *(DOCUMENTO — NÃO EXECUTADO EM PRODUÇÃO)*

> **Atenção:** nenhuma etapa abaixo foi executada em produção (`skjllqqdhtbrwspwxgqe`). Exige autorização explícita do dono e reconferência prévia do Muse.

1. **Backup e janela de congelamento curto:** exportar snapshot completo de produção (`pg_dump` / backup gerenciado Supabase) e pausar novas gravações de IA/estoque por janela acordada.
2. **Aplicar migrations `020`–`027` (exceto `026` inicialmente):**
   - Rodar `fn_scan_cycle_conflicts` e `fn_reconcile_animal_conflicts`; resolver conflitos humanos antes de habilitar `uq_iatf_lot_animals_one_active_cycle`.
   - Executar `fn_reconcile_semen_inventory` em modo somente leitura para mapear todas as diferenças `semen_batches × genetic_inventory_balances × partidas fragmentadas`.
3. **Inventário físico dos botijões (com custódia separada):**
   - Contar fisicamente palheta por palheta (botijão/caneca/partida/proprietário). **Nunca usar estoque de cliente para cobrir diferença do estoque próprio.**
   - Aprovar mapa `origem → destino` para eventuais partidas fragmentadas e validar soma total antes/depois.
4. **Ajustes compensatórios aprovados:**
   - Para cada diferença aprovada pelo administrador, aplicar movimento novo via `fn_apply_approved_reconciliation_adjustment` (com `physical_count_ref`, motivo, autor `auth.uid()` e `idempotency_key`), preservando integralmente o histórico anterior. Nunca zerar saldo negativo por decreto.
5. **Conferência pós-ajuste e corte da trigger legada:**
   - Reexecutar `fn_reconcile_semen_inventory`: confirmar `ledger_vs_balance_diff = 0` e `diff_vs_physical = 0` em todas as posições inventariadas.
   - Somente então aplicar `026_phase2_drop_legacy_semen_trigger.sql` (desligando `trg_handle_semen_batch_usage`), promover `staging -> main` e acompanhar as primeiras IAs reais em produção.
6. **Rollback:** restaurar snapshot, reativar `trg_handle_semen_batch_usage` usando `public.fn_handle_semen_batch_usage()` preservada e reverter release na Vercel.

---

## 6. Veredito Honesto

- **Veredito da Fase 3:** **`PARCIAL`** *(núcleo servidor/cliente da fila idempotente, deduplicação, dependências, conflito entre aparelhos, tombstone com proteção de pendências, checklist de curral, PWA seguro, restore de backup e reconciliação assistida concluídos e provados no staging via `A1`–`A7` + reconciliação real de `F2-RECHECK`; pendente apenas a reconferência visual/offline E2E do Muse no Preview Vercel antes de avançar para a Fase 4).*

---

## 7. Correção Curta — Checklist Real de Preparo do Curral (`2026-12-23`)

### Evidência da reconferência do Muse no Preview staging
- **PASS:** saldo `F2-RECHECK` permanece `10` no estoque e dashboard; painel `"Sincronização & Offline"` com pendentes `0` e último sync; badge Fase 1 e seletor IA Fase 2 sem regressão.
- **FAIL:** `"Preparar para o Curral (Offline)"` declarou `"Base Local Pronta!"` e `"Pronto para o Campo!"` com `Lotes = 2`, `Matrizes = 4`, **`Partidas Sêmen = 0`** (mesmo existindo `F2-RECHECK` com 10 doses em `v_genetic_inventory_available`). Antes do download exibia `"Todos os lotes ativos (0)"` mesmo com 2 lotes existentes. Faltavam status de reservas, rotas PWA e versão do app no checklist, e o banner não emitia `"Preparo Parcial"`.

### Causa raiz identificada
1. **`CurralPrepModal.tsx`:** chamava `getLots(false, activeFarmId)` (cache local possivelmente vazio/desatualizado) e renderizava `lots.length` como `(0)` durante carregamento ou erro; não exibia `totalFreeDoses`, reservas ativas nem erros de consulta.
2. **`syncEngine.ts` (`downloadFarmDataForCurral`):**
   - Contava `downloadedLots.length`, `downloadedLotAnimalsCount` e `downloadedBatches.length` a partir da resposta da rede, em vez de re-ler diretamente o **IndexedDB (`offlineDb`)** após `bulkPut`.
   - Não baixava nem conferia `genetic_inventory_reservations`.
   - Não expunha `errors` de todas as consultas (`farms`, `reproductive_seasons`, `breeds`, `animal_categories`, `properties`, `iatf_lots`, `iatf_lot_animals`, `animals`, `protocols`, `bulls`, `v_genetic_inventory_available`, `genetic_inventory_reservations`, `animal_managements`), permitindo falso zero silencioso.
   - Não diferenciava `serverBatchesCount > 0 && localBatchesCount === 0` com a mensagem `"Preparo Parcial — partidas de sêmen não baixadas"`.
3. **Possível defasagem de deploy:** o commit `cbd31ef` já havia corrigido parte do modal, mas o reteste ocorreu próximo ao push anterior; esta correção sobe `APP_VERSION` para **`2026.12.23-p3.1`** para identificação inequívoca na tela e no painel de sync.

### Arquivos alterados
- `src/lib/offline/offlineDb.ts`: interface `OfflineGeneticReservation` e store `genetic_reservations` no Dexie **`version(7)`**.
- `src/lib/offline/syncEngine.ts`:
  - `APP_VERSION = '2026.12.23-p3.1'`.
  - Função pura exportada `evaluateCurralPrepChecklist(...)` avaliando `farmLoaded`, `seasonLoaded`, `routesCached`, lotes, matrizes, partidas/saldos de sêmen (`serverBatchesCount > 0 && localBatchesCount === 0` ou `stockError` → `"Preparo Parcial — partidas de sêmen não baixadas"`), reservas ativas, protocolos e `errors`.
  - `downloadFarmDataForCurral(...)` checa `{ error }` em todas as consultas Supabase, baixa `genetic_inventory_reservations` (`status = 'active'`), executa tombstone e **re-lê diretamente do IndexedDB (`offlineDb`)** para retornar `CurralPrepResult` com `cachedRoutesCount`, `requiredRoutesCount`, `totalFreeDoses`, `reservationsCount`, `reservationsLoaded`, `missingItems` e `errors`.
- `src/components/offline/CurralPrepModal.tsx`:
  - Usa `getLots(true, activeFarmId)` e reseta estados ao abrir.
  - Nunca exibe `(0)` falso durante carregamento/erro (`"Consultando lotes ativos..."` / `"Lotes a conferir no download"` + alerta de erro visível).
  - Checklist completo antes e depois do download: **Fazenda**, **Estação reprodutiva**, **Rotas PWA (`x/5`)**, **Lotes na base local**, **Matrizes na base local**, **Partidas/Saldos de sêmen (`X partida(s) (Y doses)`)**, **Reservas ativas** e **Versão do app**.
  - Exibe `"Base Local Pronta!"` / `"Pronto para o Campo!"` **somente** quando `ready === true`; caso contrário `"Preparo Parcial"` listando todas as pendências e erros.
- `src/components/offline/SyncStatusBadge.tsx`: cabeçalho explícito `"Sincronização & Offline"` com status e `v2026.12.23-p3.1`, mantendo contadores rotulados **Pendentes**, **Falhos** e **Conflitos** sempre visíveis mesmo quando `0`.

### Antes / Depois e Verificações Executadas
| Verificação | Antes | Depois / Obtido | Status |
|---|---|---|---|
| SQL staging `jqdfurmccmshsilwldnh` (`v_genetic_inventory_available`, org `dae99a7a-fda3-45ac-8938-a323bb4a8a79`, `SEMEN`) | — | `stock_rows = 1`, `total_free_doses = 10`, `batch_number = 'F2-RECHECK'` (confirmado também com role `authenticated` + JWT de membro ativo: `stock_rows = 1`, `total_free_doses = 10`, `active_reservations = 0`) | **PASS** |
| `evaluateCurralPrepChecklist` — Controle positivo (`F2-RECHECK`: 2 lotes, 4 matrizes, 1 partida, 0 reservas, tudo OK) | Não existia helper puro | `{"ready":true,"missingItems":[],"errors":[]}` | **PASS** |
| `evaluateCurralPrepChecklist` — Negativa A (servidor tem 1 partida, base local ficou 0) | Não distinguia divergência servidor×local | `{"ready":false,"missingItems":["Preparo Parcial — partidas de sêmen não baixadas"],"errors":[]}` | **PASS** |
| `evaluateCurralPrepChecklist` — Negativa B (erro de consulta em `v_genetic_inventory_available`) | Risco de falso zero | `{"ready":false,"missingItems":["Preparo Parcial — partidas de sêmen não baixadas (erro de consulta)"],"errors":["Estoque genético (v_genetic_inventory_available): permission denied"]}` | **PASS** |
| `npx tsc --noEmit` | — | `TSC_EXIT=0` (0 erros) | **PASS** |
| `npx eslint` nos 4 arquivos alterados | — | `LINT_EXIT=0` (0 erros e 0 warnings) | **PASS** |
| Reteste visual no Preview Vercel (`iatf-git-staging-...`) com `APP_VERSION 2026.12.23-p3.1` | FAIL no build anterior (`Partidas Sêmen = 0` declarado pronto) | Pendente de deploy e reteste pelo Muse no Preview autenticado | **`NOT EXECUTED`** |

### Confirmação de ambiente e novo veredito
- **Ambiente:** executado exclusivamente na branch `staging` e conferido no Supabase staging `jqdfurmccmshsilwldnh`. Produção (`skjllqqdhtbrwspwxgqe`), `main` e `.env.local` permaneceram **intocados**.
- **Commit da correção:** *(commit imediatamente seguinte na branch `staging` — `git log -1`)*
- **Veredito atualizado da Fase 3:** **`PARCIAL`** *(correção do checklist implementada e provada em nível de SQL staging, lógica pura, TypeScript e ESLint; aguardando reconferência ao vivo do Muse no Preview Vercel após deploy para fechamento antes da Fase 4).*

---

*Fim da Fase 3. Nenhuma outra fase foi iniciada.*
