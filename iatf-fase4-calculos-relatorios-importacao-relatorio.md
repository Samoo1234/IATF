# Relatório — IATF Fase 4: Cálculos, Datas, Relatórios, Importação e Exportação

- **Fase:** Fase 4 — Cálculos, Datas, Relatórios, Importação e Exportação
- **Branch Git:** `staging`
- **Commit inicial:** `3c91f9c` (`fix(offline): verify curral prep checklist against local IndexedDB and block incomplete ready state`)
- **Commit final:** *(registrado no commit imediatamente seguinte na branch `staging` — `git log -1`)*
- **Data:** `2026-12-23`
- **Ambiente alvo:** Supabase staging **`jqdfurmccmshsilwldnh`** (`us-west-2`, PostgreSQL `17.12.0.012`), Preview Vercel `iatf-git-staging-samoel-duarte-lacerda-s-projects.vercel.app`.
- **Confirmação explícita sobre produção:** **PRODUÇÃO (`skjllqqdhtbrwspwxgqe`) E `main` NÃO FORAM TOCADAS.** O MCP Supabase lista exclusivamente `jqdfurmccmshsilwldnh`. `.env.local` não foi lido nem executado.
- **Achados cobertos:** `C07`, `A11`, `A12`, `A13`, `A14`, `A15`, `A17`, `M03`, `M04`, `M12`, `M13`, `B01`.
- **Fora de escopo:** RBAC final, APIs/push/auditoria da Fase 5, liberação/produção e qualquer toque em produção.
- **Veredito honesto:** **`PARCIAL`** *(migration `028` aplicada no staging, definições únicas no servidor/cliente, datas/fuso `America/Cuiaba`, ECC `1..5` sem default fabricado, perda P4 sem dupla contagem, separação próprio × custódia × embrião, ledger paginado sem truncamento em 100, importação transacional/idempotente de animais e sêmen, impressão isolada, bateria dourada `G1`–`G8` 100% `PASS`, `dateUtils` `PASS`, `tsc`/`eslint` `PASS` com 0 erros e 0 warnings; pendente apenas a reconferência visual/interativa do Muse no Preview Vercel).*

---

## 1. Migration `028` e Arquivos Alterados

### Migration aplicada somente no staging (`jqdfurmccmshsilwldnh`)
- `supabase/migrations/028_phase4_metrics_dates_and_import_rpcs.sql`:
  1. `farms.timezone VARCHAR(64) NOT NULL DEFAULT 'America/Cuiaba'` + constraint `chk_farms_timezone_nonempty`.
  2. Constraints de ECC (`1..5`) em `iatf_lot_animals` e `animal_managements` (`ecc_ia` e `ecc_dg`).
  3. Escopo explícito em `input_losses` (`farm_id`, `season_id`, `step_code`) + `chk_input_losses_quantity_positive CHECK (quantity > 0)` + índice `idx_input_losses_scope`.
  4. `fn_calculate_expected_parturition()` + trigger `trg_calculate_expected_parturition` (`BEFORE INSERT OR UPDATE OF pregnancy_status, ia_executed_at`): preserva integralmente `cycle_state`/`is_active_cycle` da Fase 1/2, resolve `v_ia_date` priorizando `NEW.ia_executed_at` → `animal_managements.ia_executed_at` → `COALESCE(l.ia_planned_date, l.start_date + 11)` para `prenha` (`+295d`), e limpa `expected_parturition_date := NULL` para `vazia`/`pendente`/`NULL`.
  5. Views `public.lot_stats` e `public.organization_metrics` recriadas com `security_invoker = true`, `REVOKE` de `PUBLIC`/`anon`, `GRANT SELECT` para `authenticated`:
     - `inseminated_qty` explícita (`ia_executed_at IS NOT NULL OR cycle_state IN ('inseminada','prenha','vazia_liberada','encerrada')`).
     - `pregnancy_rate = prenhas ÷ diagnosticadas × 100` (`NULL` quando `diagnosticadas = 0`).
     - Perdas P4 somente de `input_losses` (`input_type = 'Implante P4'`), eliminando dupla contagem com `management_events.losses_count`.
     - Novas colunas: `unique_animals_qty`, `farm_timezone`, `p4_losses_qty` em `lot_stats`; `total_participations` em `organization_metrics`.
  6. RPC `public.fn_get_reproductive_metrics(p_organization_id, p_farm_id, p_season_id, p_date_from, p_date_to)`: `SECURITY DEFINER`, valida membership ativa, filtra `l.season_id = p_season_id` estritamente (reportando `unassigned_season_lots_count` à parte), e devolve `summary`, `by_lot`, `by_category`, `by_bull`, `by_inseminator` e `by_ecc_band`.
  7. Tabela `public.import_batches` (RLS `SELECT` por org; escrita revogada de `PUBLIC`/`anon`/`authenticated`) + RPCs `public.fn_import_animals_batch` e `public.fn_import_semen_batch`: validam papel (`admin`/`veterinarian`/`operator`), org, fazenda não congelada, limite de 2.000 linhas, `p_atomic` (se houver erro com `p_atomic=true`, aborta com `0` gravações) e idempotência por `import_key` (e `import_key || ':' || row_index` para sêmen).

### Código Frontend / Serviços
- `src/lib/dateUtils.ts`: padrão operacional `America/Cuiaba`, `DEFAULT_PROTOCOL_OFFSETS` (`d7=7, d9=9, ia=11, dg=44, parturitionDays=295`), `calculateProtocolDates`, `calculateExpectedParturition`, `formatPregnancyRate` (`'— (0/0)'` quando `diagnosed <= 0`, `'50,0% (40/80)'` caso contrário).
- `src/lib/db.ts`: offsets DG unificados de `41` para `44`; removido fallback fabricado `+250` dias de parto; `pregnancy_rate: number | null`; `getLotCategoryReports` e `getCategorySummaryReports` corrigidos para usar `diagnosed_qty`, `ia_executed_at`/`cycle_state` e média ponderada de ECC apenas pelos `ecc_ia_measured_count`; adicionadas `getReproductiveMetrics`, `importAnimalsBatch` e `importSemenBatch`.
- `src/components/AnimalManagementModal.tsx` e `src/components/BatchLotManagementModal.tsx`: removidos defaults fabricados `'3.00'` de `eccIa`, `eccDg` e `iaDefaultEcc` (padrão `''` → gravado como `null` quando não medido).
- `src/app/lots/page.tsx`: offsets DG ajustados (`44`, e `43` para protocolo 10 dias); exibição unificada com `formatPregnancyRate`.
- `src/app/page.tsx`: filtro estrito pela estação ativa (`l.season_id === activeSeason.id`), aviso de lotes sem estação fora do recorte, separação explícita `Matrizes Únicas` × `participações`, perda P4 da fonte única e `formatPregnancyRate` em KPIs, fazendas e lotes.
- `src/app/reports/page.tsx`: todas as abas e exportações Excel usam `diagnosed_qty` e `formatPregnancyRate`; novos painéis consumindo `fn_get_reproductive_metrics` (**Prenhez por Touro**, **Prenhez por Inseminador**, **Prenhez por Faixa de ECC** com média somente dos medidos e **Perdas P4**); erro de consulta exibido explicitamente.
- `src/components/FichaRelatorioFinalView.tsx`: removidos fallbacks inventados (`'MULTÍPARA'`, `'SEDE'`, `'Rep. Touro'`, `'N.E'`, `'SN'`); estatísticas e exportação XLSX usam `diagnosticadas` e `formatPregnancyRate`.
- `src/lib/types/genetic-inventory.ts`, `src/lib/services/geneticInventoryService.ts`, `src/components/genetic-inventory/GeneticDashboardView.tsx`, `src/components/genetic-inventory/MovementsLedgerView.tsx`, `src/app/estoque-semen/page.tsx`:
  - Separação explícita no dashboard de sêmen/embriões **Próprio** vs **Custódia de Cliente**.
  - Nova função `getAllMovementHistory(farmId, filters)` paginando em blocos de `1000` via `.range()` sem limite oculto de 100.
  - `MovementsLedgerView.tsx` paginado na tela (`50`/página) e botão **Exportar Livro Razão** buscando 100% dos movimentos via `getAllMovementHistory`.
- `src/app/import/page.tsx`: reescrito com modos **Matrizes (Animais)** e **Estoque de Sêmen (Partidas)**, limites (5 MB, 20 abas, 2.000 linhas, 50 cols, 500 chars/célula), aviso explícito de colunas não suportadas, hash SHA-256 determinístico (`import_key`), modo atômico padrão (`p_atomic = true`) e chamada exclusiva às RPCs do servidor.
- `src/app/globals.css`: `@media print` isola `#printable-ficha-final` e `#printable-receipt`.

---

## 2. Mapa de Invariantes

| Invariante | Camada de Imposição |
|---|---|
| Taxa = `prenhas ÷ diagnosticadas × 100`; `0/0` → `— (0/0)` | **Servidor + Cliente:** `lot_stats`, `organization_metrics`, `fn_get_reproductive_metrics` (`NULL` em `0/0`) + `formatPregnancyRate` |
| Escopo estrito por org/fazenda/estação/período | **Servidor + Cliente:** `fn_get_reproductive_metrics` + filtro estrito em `src/app/page.tsx` |
| Matrizes únicas ≠ participações em lotes | **Servidor + Cliente:** `unique_animals` × `lot_participations` |
| ECC entre 1 e 5, sem default `3.00` fabricado | **Servidor + Cliente:** `CHECK` constraints em `iatf_lot_animals` e `animal_managements` + inputs vazios nos modais |
| Perda de P4 em fonte única (sem dupla contagem) | **Servidor:** `input_losses` apenas (`quantity > 0`), sem somar `management_events.losses_count` |
| Parto = `ia_executed_at + 295` somente para `prenha` | **Servidor + Cliente:** `fn_calculate_expected_parturition` + `calculateExpectedParturition` |
| Fuso operacional `America/Cuiaba` (sobrescrevível por fazenda) | **Servidor + Cliente:** `farms.timezone` + `DEFAULT_OPERATIONAL_TIMEZONE` em `dateUtils.ts` |
| Importação atômica, idempotente e validada no servidor | **Servidor + Cliente:** `import_batches` + `fn_import_animals_batch` / `fn_import_semen_batch` |
| Ledger completo sem truncamento silencioso em 100 | **Cliente/Consulta:** `getAllMovementHistory` com `.range()` em blocos de 1000 |

---

## 3. Aceitação — Fixture Dourada (`G1`–`G8`) no Staging (`jqdfurmccmshsilwldnh`)

Executada em transação com **rollback automático** (`RAISE EXCEPTION 'PHASE4_GOLDEN_REPORT=...'`) usando JWT `authenticated` de `admin.alpha` (`10000000-0000-4000-8000-000000000001`) em `Org Staging Alpha`, sem alterar nenhuma fixture viva.

| Teste | Fixture / Cenário | Obtido | Status |
|---|---|---|---|
| `G1` | 100 inseminadas, 80 diagnosticadas (40 prenhas, 40 vazias, 20 pendentes) + lote de outra estação | `fn_get_reproductive_metrics`: `unique_animals=100`, `lot_participations=100`, `inseminated_qty=100`, `diagnosed_qty=80`, `pregnant_qty=40`, `empty_qty=40`, `pending_dg=20`, **`pregnancy_rate=50.00`**; `lot_stats`: `diagnosed_qty=80`, **`pregnancy_rate=50.00`** | **PASS** |
| `G2` | 4 matrizes únicas em 7 participações (`G2-LOTE-A` 4 vazias + `G2-LOTE-B` 3 ativas); sub-recorte de fevereiro sem DG | **`unique_animals=4`**, **`lot_participations=7`**, **`G2_zero_diag_rate=null`** (`— (0/0)`) | **PASS** |
| `G3` | ECC medido somente em 2 matrizes (`2.5` e `3.5`, outras 98 `NULL`); tentativa de inserir `ecc_ia = 5.5` | `avg_ecc_ia=3.00`, **`ecc_ia_measured_count=2`**, `avg_ecc_dg=null`, `ecc_dg_measured_count=0`, **`G3_ecc_5_5_blocked=true`** | **PASS** |
| `G4` | Perda P4 de `3` em `input_losses` + `losses_count=99` em `management_events` | `p4_losses_qty=3`, `p4_loss_rate=3.00`, `lot_stats.p4_losses_qty=3`, `organization_metrics.total_device_losses=3` (zero dupla contagem) | **PASS** |
| `G5` | `ia_executed_at='2026-11-12'` marcada `prenha` e depois alterada para `vazia` + fuso `America/Cuiaba` vs `America/Rio_Branco` | DB: **`G5_parto_prenha='2027-09-03'`** (`+295d`), **`G5_parto_after_vazia=null`**; `dateUtils`: `2026-12-24T04:30:00Z` → `America/Cuiaba='2026-12-24'`, `America/Rio_Branco='2026-12-23'`; `PROTO`: `D0=2026-12-01, D7=2026-12-08, D9=2026-12-10, IA=2026-12-12, DG=2027-01-14` (`D0+44`/`IA+33`); `formatPregnancyRate(40,80)='50,0% (40/80)'`, `(0,0)='— (0/0)'` | **PASS** |
| `G6` | Importação de animais e sêmen: lote com erro (`atomic=true`), lote válido e reimportação idêntica | Animais: `err_aborted=true`, `ok_inserted=2`, `replay=true`. Sêmen (na fazenda principal; fazenda secundária foi corretamente barrada por `fn_assert_main_farm_for_stock`): `err_aborted=true`, `ok_inserted=1`, `replay=true` | **PASS** |
| `G7` | 125 movimentos inseridos no ledger genético (`> 100`) | `G7_movements_count=125` (e `getAllMovementHistory` pagina em blocos de `1000` sem limite de 100) | **PASS** |
| `G8` | Regressão das fixtures vivas após rollback | **`F2-RECHECK` = `10` doses livres**; `STG-001` (`prenha`), `STG-002` (`vazia_liberada` em `STG-LOTE-TESTE` / `em_protocolo` em `F1-RECHECK`), `STG-003` (`em_protocolo`) intactas; `4` fazendas no staging com `timezone='America/Cuiaba'` | **PASS** |

### Verificações estáticas
- `npx tsc --noEmit`: **`PASS`** (`TSC_EXIT=0`, após corrigir `src/app/estoque-semen/page.tsx` e os 3 pontos de `lot.pregnancy_rate` possivelmente `null` em `src/app/lots/page.tsx`).
- `npx eslint` nos 15 arquivos alterados: **`PASS`** (`LINT_EXIT=0`, 0 erros e 0 warnings).

---

## 4. Itens `NOT EXECUTED` e Motivo

| Item | Status | Motivo |
|---|---|---|
| Reteste visual/interativo no Preview Vercel autenticado (telas `/`, `/reports`, `/lots`, `/estoque-semen`, `/import`, impressão A4/PDF e download `.xlsx` de 100+ movimentos) | **`NOT EXECUTED`** | Preview protegido por login Vercel; `.env.local` local aponta para produção e não foi utilizado. |

---

## 5. Rollback

1. Reverter commit na branch `staging`.
2. Se necessário reverter schema no staging, restaurar `lot_stats`/`organization_metrics` da migration `010`/`022`, restaurar `fn_calculate_expected_parturition` da `025`, remover `fn_get_reproductive_metrics`, `fn_import_animals_batch`, `fn_import_semen_batch`, `import_batches` e colunas/constraints criadas na `028`.

---

## 6. Riscos Restantes e Próximos Passos

- A validação visual do Preview Vercel (`staging`) fica pendente de reconferência do Muse antes de iniciar a **Fase 5** (RBAC final / APIs / push / auditoria).
- Em `src/app/reports/page.tsx`, a aba `lotes_geral` continua consumindo `getLots(...)` (mesma view `lot_stats` atualizada na migration `028`), portanto alinhada com `fn_get_reproductive_metrics`.
- Nota: `iatf_lots.season_id` já possui constraint `NOT NULL` no staging; lotes antigos sem estação em produção precisarão de saneamento assistido antes da Fase 5/corte.

---

## 7. Correção Curta — Matrizes Únicas no Dashboard e Fazenda Ativa em `/import` (`2026-12-23`)

### Evidência da reconferência do Muse no Preview staging
- **PASS:** dashboard taxa `"50,0% (1/2)"`, lotes `"— (0/0)"` sem zero fabricado, relatórios por touro/inseminador/ECC/P4 batendo, importação atômica com limites, estoque próprio `10` × custódia `0`.
- **FAIL:** dashboard exibia `"MATRIZES ÚNICAS 4"` e `"PARTICIPAÇÕES 4"`, divergindo da verdade do staging (**3 matrizes únicas**: `STG-001/002/003`, **4 participações**) e da tela de relatórios (`"3 matrizes únicas • 4 participações"`). Ressalva menor: `/import` avisava `"nenhuma fazenda selecionada"` enquanto o cabeçalho exibia `"Fazenda Principal Teste1"`.

### Causa raiz
1. **`src/app/page.tsx`:** `totalUnique` era calculado somando `l.unique_animals_qty` lote a lote (`3 + 1 = 4` porque `STG-002` participa de `STG-LOTE-TESTE` e `F1-RECHECK`), em vez de ler `COUNT(DISTINCT animal_id)` da fonte única compartilhada `fn_get_reproductive_metrics`.
2. **`src/app/import/page.tsx`:** exibia imediatamente `'nenhuma fazenda selecionada'` sem aguardar `loading` do `FarmContext` nem resolver fallback para `farms[0]` / sincronizar `setActiveFarmId`.

### Arquivos alterados
- `src/app/page.tsx`: passa a consumir diretamente `getReproductiveMetrics({ farmId, seasonId })` (recarregado quando `viewScope`, `activeFarmId` ou `activeSeason?.id` mudam). Todos os KPIs (`unique_animals`, `lot_participations`, `inseminated_qty`, `diagnosed_qty`, `pregnant_qty`, `pending_dg`, `p4_losses_qty`, `by_lot.length`, `unassigned_season_lots_count`) vêm da mesma fonte do servidor usada por `/reports`. Removida a soma paralela `totalUnique`. Erro de consulta exibido em banner vermelho visível (nunca zero silencioso).
- `src/app/import/page.tsx`: usa `{ farms, activeFarmId, activeFarm, setActiveFarmId, loading: farmLoading } = useActiveFarm()`, sincroniza `resolvedFarmId`, exibe `'Carregando fazenda ativa...'` durante o carregamento, mostra `resolvedFarm.name` assim que disponível e usa `resolvedFarmId` na validação/importação.

### Antes / Depois e Verificações Executadas
| Verificação | Antes | Depois / Obtido | Status |
|---|---|---|---|
| SQL staging (`fn_get_reproductive_metrics`, role `authenticated`, org `dae99a7a-...`, farm `4481065a-...`) | — | `unique_animals = 3`, `lot_participations = 4`, `inseminated_qty = 2`, `diagnosed_qty = 2`, `pregnant_qty = 1`, `empty_qty = 1`, `pregnancy_rate = 50` (`50,0% (1/2)`) | **PASS** |
| Regressão `F2-RECHECK` | `10` doses livres | `f2_recheck_free = 10` | **PASS** |
| `npx tsc --noEmit` | — | `TSC_EXIT=0` (0 erros) | **PASS** |
| `npx eslint src/app/page.tsx src/app/import/page.tsx` | — | `LINT_EXIT=0` (0 erros e 0 warnings) | **PASS** |
| Reteste visual no Preview Vercel (`/` e `/import`) | Dashboard `4` únicas / `4` part.; `/import` aviso contraditório | Pendente de deploy e reconferência do Muse no Preview autenticado | **`NOT EXECUTED`** |

### Ambiente e veredito atualizado
- **Ambiente:** branch `staging`, Supabase staging `jqdfurmccmshsilwldnh`. Produção (`skjllqqdhtbrwspwxgqe`), `main` e `.env.local` **intocados**.
- **Commit da correção:** *(commit imediatamente seguinte na branch `staging` — `git log -1`)*
- **Veredito atualizado da Fase 4:** **`PARCIAL`** *(divergência de matrizes únicas corrigida na fonte compartilhada e aviso de fazenda em `/import` corrigido; aguardando reconferência ao vivo do Muse no Preview Vercel antes da Fase 5).*

---

*Fim da Fase 4. Nenhuma outra fase foi iniciada.*
