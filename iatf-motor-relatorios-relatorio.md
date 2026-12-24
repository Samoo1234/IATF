# Relatório — Motor de Relatórios Unificado do IATF

- **Data:** 23/12/2026
- **Branch Git:** `staging`
- **Commit inicial:** `96e63b5`
- **Banco Supabase (execução):** `jqdfurmccmshsilwldnh` (**STAGING**)
- **Preview Vercel:** `iatf-git-staging-samoel-duarte-lacerda-s-projects.vercel.app`
- **Confirmação de isolamento de produção:** **PRODUÇÃO (`skjllqqdhtbrwspwxgqe`) e branch `main` NÃO foram conectadas, lidas, alteradas, migradas ou promovidas.** Nenhum `npm run build` / `npm run dev` local foi executado (para evitar carregamento de `.env.local`).
- **Veredito honesto:** **PARCIAL** (todas as RPCs, fonte única, RBAC de exportação, testes SQL `M1`–`M5`, privilégios `anon`/`authenticated`, exportação Excel 125 linhas sem truncar, `typecheck`, `lint` e `test` passaram no staging; verificação visual/interativa no Preview Vercel e diálogo de impressão PDF A4 no navegador ficam marcados como `NOT EXECUTED` aguardando reconferência do Muse).

---

## 1. Arquitetura de Fonte Única e Invariantes

Um único motor no servidor (migration `031_report_engine_rpcs.sql`) abastece tela, PDF A4 (`#printable-report-engine`) e Excel (`.xlsx` via `ExcelJS`), usando exatamente a mesma definição de escopo e taxa de prenhez de `fn_get_reproductive_metrics`:

- **Taxa de prenhez/concepção:** `prenhas ÷ diagnosticadas × 100`, exibida sempre com absoluto `(prenhas/diagnosticadas)`. Sem diagnosticadas → `— (0/0)` (nunca `0,0%` fabricado).
- **Ausência como ausência:** campos ausentes (ex.: `gestation_days` quando a IA derivada é futura em relação a `CURRENT_DATE`, touro ausente, ECC não medido) retornam `NULL` no servidor e `—` na tela/PDF/Excel.
- **Sem truncamento em 100 linhas:** todas as RPCs retornam o conjunto completo do escopo; o exportador Excel grava todas as linhas recebidas + linha de rodapé com totais.
- **RBAC e isolamento impostos no servidor (`fn_assert_report_access`):**
  - Exige sessão autenticada (`auth.uid()`) e membership `active` em `organization_members` para `p_organization_id`.
  - Valida que `p_farm_id` (quando informado) pertence a `p_organization_id`.
  - Bloqueia perfil `viewer` quando `p_for_export = TRUE` (`Permissão negada: perfil somente leitura (viewer) não pode exportar relatórios.`), mantendo leitura em tela permitida (`p_for_export = FALSE`).
  - `REVOKE ALL ... FROM PUBLIC, anon;` e `GRANT EXECUTE ... TO authenticated;` nas 6 funções criadas.
  - Na UI, os botões **Exportar Excel (.xlsx)** e **Imprimir / PDF A4** também ficam desabilitados com aviso explícito para `viewer`, e ainda disparam checagem `p_for_export: true` no servidor antes de gerar o arquivo ou chamar `window.print()`.

---

## 2. Arquivos Criados e Alterados

| Arquivo | Tipo | Finalidade |
|---|---|---|
| `supabase/migrations/031_report_engine_rpcs.sql` | Novo (aplicado no staging) | Cria `fn_assert_report_access`, `fn_report_matrices`, `fn_report_animal_history`, `fn_report_lots`, `fn_report_farms` e `fn_report_semen` + grants estritos |
| `supabase/migrations/ROLLBACK_031.sql` | Novo | Rollback limpo removendo apenas as 6 RPCs da migration 031 (sem alterar tabelas ou dados) |
| `src/lib/services/reportEngineService.ts` | Novo | Contratos TypeScript, wrappers RPC com propagação explícita de erro (`{ data, error }`) e `buildReportExcelBuffer`/`exportReportToExcel` (ExcelJS, cabeçalho oficial, sem truncamento, linha de totais) |
| `src/components/reports/ReportEngineView.tsx` | Novo | Barra de filtros universais, 4 famílias com sub-abas, modal de ficha individual da matriz ao clicar, rodapés conferindo com dashboard, bloqueio visual + servidor para `viewer`, container isolado `#printable-report-engine` |
| `src/app/reports/page.tsx` | Editado | Adiciona aba padrão `motor_relatorios` ("Motor de Relatórios (Fonte Única)"), oculta barras legadas duplicadas quando o Motor está ativo e mantém abas legadas acessíveis |
| `src/app/globals.css` | Editado | Isola `#printable-report-engine` em `@media print` (fundo branco, texto preto, cabeçalho e bordas A4 nítidos) |
| `public/sw.js` | Editado | Bump `SW_VERSION = '2026.12.23-p6.2'` e `CACHE_NAME = 'iatf-pwa-v8'` |
| `src/lib/offline/syncEngine.ts` | Editado | Sincroniza `APP_VERSION = '2026.12.23-p6.2'` |
| `tests/critical-rules.test.mjs` | Editado | Adiciona teste 9: gera `.xlsx` para as 4 famílias com **125 linhas** (>100) e relê com `ExcelJS` confirmando linhas 1..125 e rodapé íntegro |

---

## 3. Evidências de Aceitação no Staging (`jqdfurmccmshsilwldnh`)

### Fixtures vivas avaliadas (sem alterar nenhum dado histórico)
- Organização: `Agropecuária Teste1` (`dae99a7a-fda3-45ac-8938-a323bb4a8a79`)
- Fazenda: `Fazenda Principal Teste1` (`4481065a-51de-4ced-afe7-eb8541034d0f`, `is_main_farm = true`)
- Admin simulado via `request.jwt.claims`: `teste1@fazenda.com` (`1ae74fe5-8a6c-41bc-8204-959bae03768b`)

### M1 — Matrizes (`fn_report_matrices` + `fn_report_animal_history`)
| Sub-relatório | Resultado observado |
|---|---|
| `all` (Completo) | `unique_animals = 3`, `lot_participations = 4`, `prenhas = 1`, `vazias = 1`, `pendentes = 2`, `diagnosed_qty = 2`, `pregnancy_rate = 50` (`50,0% (1/2)`) |
| `prenha` | `STG-001` em `STG-LOTE-TESTE`, `expected_parturition_date = 2027-10-25`, `gestation_days = null` (data IA derivada `2027-01-03` é futura; exibido como `—`, sem negativo fabricado) |
| `vazia` | `STG-002` em `STG-LOTE-TESTE`, `cycles_attempted = 2`, `ready_for_resync = false` (possui ciclo ativo em `F1-RECHECK`) |
| `pendente` | `STG-002` em `F1-RECHECK` (`stage = D0`) e `STG-003` em `STG-LOTE-TESTE` (`stage = IA`) |
| Ficha individual `STG-002` | `fn_report_animal_history` retornou `2` ciclos |

### M2 — Por Lote (`fn_report_lots`) × Dashboard (`fn_get_reproductive_metrics`)
| Fonte | `unique_animals` | `lot_participations` | `diagnosed_qty` | `prenhas` | `vazias` | `pregnancy_rate` | `p4_losses_qty` |
|---|---:|---:|---:|---:|---:|---:|---:|
| `fn_report_lots` (summary) | 3 | 4 | 2 | 1 | 1 | `50` (`50,0% (1/2)`) | 0 |
| `fn_get_reproductive_metrics` (summary) | 3 | 4 | 2 | 1 | 1 | `50` (`50,0% (1/2)`) | 0 |

Linhas por lote:
- `STG-LOTE-TESTE`: `part = 3`, `diag = 2`, `p = 1`, `rate = 50` (`50,0% (1/2)`)
- `F1-RECHECK`: `part = 1`, `diag = 0`, `p = 0`, `rate = null` (`— (0/0)`)

### M3 — Por Fazenda (`fn_report_farms`)
- `Fazenda Principal Teste1`: `lots_count = 2`, `unique_animals = 3`, `lot_participations = 4`, `prenhas = 1`, `vazias = 1`, `pendentes = 2`, `diagnosed_qty = 2`, `pregnancy_rate = 50`, `own_semen_doses = 10`, `client_custody_doses = 0`, `expected_parturitions_count = 1`.
- `summary` (total global com `COUNT(DISTINCT animal_id)`): exatamente igual à soma das linhas (`farms_count = 1`, `unique_animals = 3`, `lot_participations = 4`, `own_semen_doses = 10`, `client_custody_doses = 0`, `expected_parturitions_count = 1`).

### M4 — Sêmen (`fn_report_semen`)
- `summary`: `total_physical = 10`, `total_reserved = 0`, `total_in_transit = 0`, `total_free = 10`, `own_physical = 10`, `own_free = 10`, `custody_physical = 0`, `custody_free = 0`, `low_stock_count = 0`, `zero_stock_count = 0`, `batches_positions_count = 1`, `movements_count = 1`.
- `by_owner`: `[{ owner_label: "Próprio", is_own: true, batches_count: 1, quantity_physical: 10, quantity_reserved: 0, quantity_in_transit: 0, quantity_free: 10 }]`.
- `by_tank`: `[{ tank: "F2-RECHECK-BOT", can: 1, batch: "F2-RECHECK", owner: "Próprio", phys: 10, res: 0, tr: 0, free: 10, alert: "OK" }]`.
- `statement_rows`: `[{ type: "INBOUND", batch: "F2-RECHECK", owner: "Próprio", qty: 10, bal: 10 }]`.

### M5 — RBAC, Cross-Tenant e Privilégios `anon`/`authenticated`
| Teste | Resultado | Detalhe observado |
|---|---|---|
| `viewer.alpha` em `fn_report_matrices(..., p_for_export := FALSE)` | **PASS** | Leitura em tela liberada |
| `viewer.alpha` em `fn_report_matrices(..., p_for_export := TRUE)` | **PASS** | Recusado: `Permissão negada: perfil somente leitura (viewer) não pode exportar relatórios.` |
| `admin.beta` em `fn_report_semen` com org `Agropecuária Teste1` | **PASS** | Recusado: `Acesso negado: usuário não pertence a esta organização.` |
| `viewer.alpha` em `fn_report_matrices` com fazenda de outra org | **PASS** | Recusado: `Acesso negado: fazenda não pertence à organização.` |
| Privilégios das 6 RPCs | **PASS** | `anon_exec = false` e `auth_exec = true` em todas (`fn_assert_report_access`, `fn_report_matrices`, `fn_report_animal_history`, `fn_report_lots`, `fn_report_farms`, `fn_report_semen`) |

### M6 / M7 — Testes Automatizados e Verificações Locais
- `npm run test`: **9/9 PASS** (`tests/critical-rules.test.mjs`, incluindo geração e releitura de `.xlsx` com **125 linhas** para `Matrizes`, `Por_Lote`, `Por_Fazenda` e `Semen_Extrato`, confirmando `ITEM-001` na linha 6, `ITEM-125` na linha 130 e totais na linha 131).
- `npm run typecheck`: **PASS** (`TYPECHECK=0`, após ajuste pontual de `found.name` → `found.protocol_name` em `ReportEngineView.tsx` conforme interface `LotStat`).
- `npm run lint`: **PASS** (`No ESLint warnings or errors`).

---

## 4. Itens `NOT EXECUTED`

| Item | Status | Motivo |
|---|---|---|
| Validação visual interativa no Preview Vercel (`iatf-git-staging-samoel-duarte-lacerda-s-projects.vercel.app`) | `NOT EXECUTED` | Requer login autenticado no navegador do Preview e reconferência do Muse |
| Impressão / exportação visual PDF A4 via diálogo nativo do browser | `NOT EXECUTED` | Não executada em browser headless/real neste turno; CSS isolado (`#printable-report-engine`) pronto para validação do Muse |
| `npm run build` local | `NOT EXECUTED` | Proibido localmente porque `.env.local` aponta para produção; build roda na CI / Vercel Preview |
| Teste com múltiplas fazendas contendo a mesma matriz em paralelo | `NOT EXECUTED` | Staging `Agropecuária Teste1` possui 1 fazenda viva; lógica de `COUNT(DISTINCT animal_id)` global implementada em `fn_report_farms` |

---

## 5. Rollback

Caso necessário reverter apenas o motor de relatórios no staging:
1. Executar `supabase/migrations/ROLLBACK_031.sql` no staging `jqdfurmccmshsilwldnh` (remove apenas as 6 funções RPC sem alterar tabelas ou dados).
2. Reverter o commit na branch `staging`.

---

## 6. Riscos Restantes e Pendências para Decisão Humana

- Abas legadas (`ficha_final`, `lote_categoria`, `comparativo_categoria`, `lotes_geral`, `semen`) continuam preservadas em `/reports` para não causar regressão abrupta; seus botões superiores antigos ficam ocultos na aba do Motor de Relatórios. Avaliar após validação do Muse se as abas legadas devem receber a mesma trava de exportação para `viewer` ou serem descontinuadas.
- Promoção para produção **NÃO executada** — depende exclusivamente de reconferência do Muse no Preview e decisão separada do Samoel.
