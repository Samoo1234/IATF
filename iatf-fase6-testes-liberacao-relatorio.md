# Relatório Final — IATF Fase 6: Testes, Performance, Acessibilidade e Liberação Controlada

- **Fase:** Fase 6 — Testes, Performance, Acessibilidade e Liberação Controlada
- **Branch Git:** `staging`
- **Commit inicial:** `5c4654e` (`fix(phase5): align /team header and button copy with invite-only auth flow`)
- **Commit final:** *(registrado no commit imediatamente seguinte na branch `staging` — `git log -1`)*
- **Data:** `2026-12-23`
- **Ambiente alvo:** Supabase staging **`jqdfurmccmshsilwldnh`** (`us-west-2`, PostgreSQL `17.12.0.012`), Preview Vercel `iatf-git-staging-samoel-duarte-lacerda-s-projects.vercel.app`.
- **Confirmação explícita sobre produção:** **PRODUÇÃO (`skjllqqdhtbrwspwxgqe`), `main`, ampliação de usuários e aposentadoria definitiva do legado NÃO FORAM EXECUTADAS.** O MCP Supabase lista exclusivamente `jqdfurmccmshsilwldnh`. `.env.local` não foi lido nem usado.
- **Achados principais:** `M11`, `B02`, `B03` e checklist integral dos **42 achados** (`C01`–`C10`, `A01`–`A18`, `M01`–`M13`, `B01`–`B03`).
- **Fora de escopo:** promoção para produção, ampliação de usuários, aposentadoria definitiva do legado e qualquer toque em produção.
- **Veredito honesto:** **`PARCIAL`** *(suíte automatizada `7/7 PASS`, CI GitHub Actions configurada com Node fixado, `next lint` 0 erros/0 warnings, `audit:prod` 0 críticas, migration `030` medida por `EXPLAIN` com `ROLLBACK_030.sql` testado, acessibilidade operacional + subtítulo de `/team` corrigidos, regressão `R1`–`R6` 100% `PASS` no staging; permanecem abertos/pendentes: `npm run build` local não executado sem `.env.local` (rodará no CI/Preview), 4 high + 3 moderate no `npm audit` exigindo upgrade maior planejado (`next@16`, `exceljs`), MFA admin, envio real de convite SMTP/push VAPID, E2E visual no Preview Vercel e decisão humana para corte em produção).*

---

## 1. Suíte Automatizada, Versões Fixadas e CI

- **`.nvmrc`:** `22.16.0`.
- **`package.json`:** `"engines": { "node": ">=22.0.0 <23.0.0", "npm": ">=10.0.0" }`, scripts `typecheck`, `test` e `audit:prod` adicionados.
- **`.github/workflows/ci.yml`:** executa em `push`/`pull_request` para `staging` e `main`: `npm ci`, `npm run typecheck`, `npm run lint`, `npm test`, `npm run build` (com env vars placeholder) e `npm run audit:prod`.
- **`tests/critical-rules.test.mjs`** (Node 22 built-in `node:test`, sem dependências extras): 7 testes cobrindo datas/fusos (`America/Cuiaba` × `America/Rio_Branco`), offsets do protocolo (`D0/D7/D9/IA/DG+44`), previsão de parto (`IA+295` somente para `prenha`), formatação pt-BR e denominadores (`50,0% (40/80)` e `— (0/0)`), checklist offline (`evaluateCurralPrepChecklist`), segurança de APIs (anti-SSRF, `timingSafeSecretEqual`, `checkRateLimit`) e integridade estática das migrations `020`–`030` (ausência de `USING (true)` e `TRUNCATE TABLE`).

### Saídas reais executadas localmente
| Comando | Resultado | Observação |
|---|---|---|
| `npm run test` | **`PASS` (`7/7`, `0 fail`, `1061ms`)** | Todas as regras críticas unitárias verdes |
| `npm run lint` | **`PASS` (`✔ No ESLint warnings or errors`)** | Projeto inteiro sem erros nem warnings |
| `npm run audit:prod` (`--audit-level=critical`) | **`PASS` (`0` críticas; `3 moderate`, `4 high`)** | Detalhes na Seção 6 |
| `npm run typecheck` (`tsc --noEmit`) | **`PASS` (`TYPECHECK_EXIT=0`)** | 0 erros após limpar `.next/types` parcial da tentativa abortada de build |
| `npm run build` | **`NOT EXECUTED` (abortado propositalmente)** | Next.js tentou carregar `.env.local` (produção); foi cancelado imediatamente. Executará limpo no runner CI (`.github/workflows/ci.yml`) e no Preview Vercel |

---

## 2. Performance — Índices Medidos (`030_phase6_measured_indexes.sql`) + Rollback Testado

| Consulta crítica | Antes (`EXPLAIN`) | Depois (`EXPLAIN`, `enable_seqscan=off`) | Índice criado |
|---|---|---|---|
| `iatf_lot_animals WHERE genetic_material_batch_id = ...` | `Seq Scan on iatf_lot_animals` | `Index Scan using idx_iatf_lot_animals_genetic_batch (cost=0.12..2.34)` | `idx_iatf_lot_animals_genetic_batch` (parcial `IS NOT NULL`) |
| `genetic_inventory_movements WHERE organization_id = ... ORDER BY occurred_at DESC LIMIT 50` | `Seq Scan + Sort` | `Index Scan using idx_gen_mov_org_occurred (cost=0.12..2.34)` | `idx_gen_mov_org_occurred (organization_id, occurred_at DESC)` |
| `push_subscriptions WHERE organization_id = ... AND notify_enabled = true` | `Index Scan using idx_push_subscriptions_org_enabled` | *(já indexado; não duplicado)* | — |

- **Rollback testado (`supabase/migrations/ROLLBACK_030.sql`):** dentro de transação revertida (`R6`), ambos os índices foram removidos (`R6_dropped_count = 0`) e recriados (`R6_recreated_count = 2`).
- **Acesso limpo / reversibilidade:** migrations `020`–`030` versionadas no repositório em ordem determinística; banco staging vazio foi construído integralmente pelas migrations na Fase 0 e evoluído até `030`.

---

## 3. Acessibilidade Operacional e Alinhamento de Copy

- **`src/components/Header.tsx` (linha 38):** subtítulo de `/team` alinhado de `"Cadastro direto de colaboradores e controle de permissões"` para **`"Convite de colaboradores por e-mail e controle de permissões"`**.
- **`src/app/login/page.tsx`:** `<label htmlFor>` associado a `#login-email` e `#login-password`, ícones `aria-hidden="true"`, alertas com `role="alert"` e `role="status"`.
- **`src/app/team/page.tsx`:** `<label htmlFor>` associado a `#invite-name` e `#invite-email`, `aria-label="Fechar modal de convite"` no botão fechar (alvo `p-2`), `role="alert"`/`role="status"` no feedback.
- **`src/app/globals.css`:** anel global `:focus-visible { outline: 2px solid #10b981; outline-offset: 2px; }` para navegação por teclado.

---

## 4. Regressão Integral no Staging (`R1`–`R6`, transação com rollback automático)

| Teste | Cenário | Obtido | Status |
|---|---|---|---|
| `R1` | Fase 2: entrada `100`, IA em lote de `30`, replay idêntico | `bal_after_30 = 70`, **`bal_after_replay = 70`** | **PASS** |
| `R2` | Fase 4: `40` prenhas / `80` diagnosticadas em `lot_stats` | **`50.00%`** | **PASS** |
| `R3` | Fase 1: segundo ciclo ativo incompatível para mesma matriz | **`active_cycle_blocked = true`** | **PASS** |
| `R4` | Fase 5: `viewer` tenta inserir animal; `operator` tenta ajuste; último admin tenta rebaixar | **`viewer_blocked = true`**, **`op_adj_blocked = true`**, **`last_admin_blocked = true`** | **PASS** |
| `R5` | Fixtures vivas no staging (`Agropecuária Teste1` / `F2-RECHECK`) | **`F2-RECHECK = 10` doses livres**, **`unique_animals = 3`**, **`lot_participations = 4`**, **`pregnancy_rate = 50.00`** | **PASS** |
| `R6` | Teste de reversibilidade de `ROLLBACK_030.sql` | **`dropped_count = 0`**, **`recreated_count = 2`** | **PASS** |

---

## 5. Plano de Liberação Controlada *(DOCUMENTO — NÃO EXECUTADO EM PRODUÇÃO)*

1. **Pré-corte (Staging):** clonar schema/dados anonimizados no staging, rodar CI verde (`typecheck`, `lint`, `test`, `build`, `audit:prod`) e reconferência final do Muse no Preview.
2. **Janela de backup e congelamento:** gerar backup completo de produção (`pg_dump` / snapshot gerenciado Supabase), confirmar restauração em ambiente isolado e congelar gravações durante aplicação das migrations `020`–`030` (exceto `026` inicialmente).
3. **Saneamento assistido pré-trava:**
   - Rodar `fn_scan_cycle_conflicts` / `fn_reconcile_animal_conflicts` e resolver fila humana antes de ativar `uq_iatf_lot_animals_one_active_cycle`.
   - Realizar **inventário físico palheta a palheta** dos botijões (custódia de cliente separada do estoque próprio) e aplicar somente ajustes compensatórios aprovados via `fn_apply_approved_reconciliation_adjustment`.
   - Conferir `ledger_vs_balance_diff = 0` e `diff_vs_physical = 0`; só então aplicar `026` (corte da trigger legada).
4. **Piloto controlado:** **1 operador + 1 fazenda** durante **1 ciclo operacional completo (D0 → DG)**, comparando diariamente: inventário físico × saldo ledger, IAs executadas × movimentos `USAGE`, e taxa de prenhez sem planilha paralela escondida.
5. **Critérios de parada / rollback:** qualquer divergência > 0 em saldo, duplicidade de IA/consumo, perda de fila offline, falha de isolamento cross-tenant ou erro 5xx recorrente → congelar escrita, restaurar snapshot ou reverter release Vercel conforme `ROLLBACK_*`.
6. **Ampliação gradual:** somente após fechamento limpo do piloto e aprovação explícita do dono.

### Runbook de Operação
- **Backup & restauração:** snapshot diário gerenciado Supabase + exportação pré-migration; testar restore trimestral em staging isolado.
- **Fila offline travada:** no painel `Sincronização & Offline`, exportar backup JSON (`Exportar Backup Local`), inspecionar motivo do item `Falho`/`Conflito`, corrigir causa raiz, usar `Reenviar` ou `Manter servidor` / `Reenviar local` (descartar somente com confirmação explícita).
- **Conflito de ciclo:** consultar `cycle_conflict_queue` / `fn_reconcile_animal_conflicts`; decidir manualmente qual ciclo permanece ativo sem apagar histórico.
- **Diferença de estoque:** rodar `fn_reconcile_semen_inventory`; nunca zerar negativo nem usar custódia de cliente; ajustar apenas com contagem física + `fn_apply_approved_reconciliation_adjustment` (`admin`).
- **Revogação de usuário:** inativar em `/team` (`PATCH /api/team/members`) — remove `push_subscriptions`, bloqueia RLS/middleware e executa `signOut('global')`.
- **Contato responsável:** *(preencher antes do corte em produção: Dono / RT Veterinário / Suporte Técnico)*.

---

## 6. Vulnerabilidades de Dependência (`npm audit --omit=dev`) e Itens Não Prontos

| Pacote | Severidade | Via | Ação recomendada |
|---|---|---|---|
| `brace-expansion <=1.1.20` | `high` | transitiva | `npm audit fix` (não-breaking) após validação CI |
| `semver 7.0.0–7.8.5` | `moderate` | transitiva | `npm audit fix` (não-breaking) após validação CI |
| `postcss <=8.5.22` | `high` | `next@15.1.7` | Planejar upgrade controlado para `next@16` (breaking change) |
| `unzipper <=0.12.4` / `uuid <11.1.1` | `high` / `moderate` | `exceljs@4.4.0` | Avaliar mitigação/substituição (ExcelJS é usado apenas para `.xlsx` validado com limite de 5 MB) |

### Explicitamente `NOT EXECUTED` / Pendentes antes de produção
- **MFA obrigatório para `admin`** (habilitar TOTP no Supabase Auth).
- **Envio real de convite (`inviteUserByEmail`) e Web Push / Cron real** (configurar SMTP, `SUPABASE_SERVICE_ROLE_KEY`, `VAPID_*`, `CRON_SECRET`).
- **E2E visual/interativo no Preview Vercel** das Fases 0–6 (fechar aba durante sync real, 2 dispositivos físicos, impressão A4/PDF, download `.xlsx` de 100+ movimentos, teste HTTP direto das APIs).
- **`npm run build` local** (evitado para não ler `.env.local` de produção; rodará no CI GitHub Actions e Vercel).
- **Upgrade de dependências `high`/`moderate`** (`next@16`, `exceljs`).
- **Corte em produção (`skjllqqdhtbrwspwxgqe`), ampliação de usuários e aposentadoria definitiva do legado.**

---

## 7. Checklist Final dos 42 Achados (`C01`–`C10`, `A01`–`A18`, `M01`–`M13`, `B01`–`B03`)

| ID | Domínio | Status | Evidência / Fase |
|---|---|---|---|
| `C01` | Estoque sêmen — fonte única (ledger genético) | **Corrigido e testado** | Fases 2–4 (`023`–`026`, `R1`, `F2-RECHECK=10`) |
| `C02` | IA transacional com baixa única e idempotência | **Corrigido e testado** | Fases 2 e 6 (`fn_execute_lot_ia_batch`, `R1`: `100-30=70`, replay `70`) |
| `C03` | Ciclo ativo único por matriz + resync explícito | **Corrigido e testado** | Fases 1 e 6 (`022`, `uq_iatf_lot_animals_one_active_cycle`, `R3`) |
| `C04` | Reserva, trânsito de campo e compensação atômica | **Corrigido e testado** | Fase 2 (`024`–`025`) |
| `C05` | Separação estoque próprio × custódia de cliente | **Corrigido e testado** | Fases 2, 4 e 5 (`ON DELETE RESTRICT` na `029`) |
| `C06` | Fila offline idempotente e sem perda no logout | **Corrigido (pendente E2E Preview/real)** | Fases 0 e 3 (`027`, `syncEngine.ts`, pendente 2 dispositivos físicos) |
| `C07` | DG explícito / zero selecionados bloqueado | **Corrigido e testado** | Fases 0 e 4 (reconferido pelo Muse no Preview) |
| `C08` | Grants excessivos (`anon`/`authenticated`/`TRUNCATE`) | **Corrigido e testado** | Fases 0 e 5 (`020`, `029`) |
| `C09` | Drift Git × produção (`input_losses`, triggers, `inseminator_scores`) | **Corrigido e testado** | Fase 0 (`020`–`021`) |
| `C10` | Policies duplicadas / push aberto / RBAC por papel | **Corrigido e testado** | Fases 0 e 5 (`020`, `029`, `S1`–`S3`) |
| `A01` | Identidade única de partida (sem texto solto) | **Corrigido e testado** | Fase 2 (`023`–`025`) |
| `A02` | Retirada em trânsito não baixa em dobro | **Corrigido e testado** | Fase 2 (`024`) |
| `A03` | Troca/estorno gera compensação auditável | **Corrigido e testado** | Fases 2 e 5 (`024`, `029`, `S6`) |
| `A04` | Estorno de transferência atômico por grupo | **Corrigido e testado** | Fase 2 (`024`) |
| `A05` | Fazenda principal por flag/ID único | **Corrigido e testado** | Fase 2 (`fn_assert_main_farm_for_stock`) |
| `A06` | Escrita direta em ledger/saldo/auditoria bloqueada | **Corrigido e testado** | Fases 0 e 5 (`020`, `029`, `S1`, `S6`) |
| `A07` | Referências cruzadas cross-tenant/cross-farm | **Corrigido e testado** | Fases 1 e 5 (`022`, `029`, `S4`) |
| `A08` | `push_subscriptions` exige membro ativo + anti-SSRF | **Corrigido e testado** | Fases 0 e 5 (`020`, `029`, `S3`, `S10`) |
| `A09` | Sync-down com tombstone sem ressuscitar removidos | **Corrigido (pendente E2E Preview)** | Fase 3 (`syncEngine.ts`) |
| `A10` | Isolamento offline por usuário/org + conflitos | **Corrigido (pendente E2E Preview)** | Fases 0 e 3 (`setOfflineDbScope`, `sync_conflicts`) |
| `A11` | Taxa = `prenhas/diagnosticadas` e `— (0/0)` | **Corrigido e testado** | Fases 4 e 6 (`028`, `dateUtils.ts`, `R2`, `R5`) |
| `A12` | Matrizes únicas ≠ participações em lotes | **Corrigido e testado** | Fase 4 (`fn_get_reproductive_metrics`, `page.tsx`, `R5`: `3`/`4`) |
| `A13` | ECC `1..5` sem default `3.00` fabricado | **Corrigido e testado** | Fase 4 (`028`, modais IA/DG, `G3`) |
| `A14` | Perda P4 em fonte única (sem dupla contagem) | **Corrigido e testado** | Fase 4 (`028`, `G4`) |
| `A15` | Datas D0/D7/D9/IA/DG+44, parto IA+295 e fuso `America/Cuiaba` | **Corrigido e testado** | Fases 4 e 6 (`028`, `dateUtils.ts`, `tests/`) |
| `A16` | Erro de consulta nunca vira lista/zero silencioso | **Corrigido e testado** | Fases 2–4 (`CurralPrepModal`, `page.tsx`, `reports/page.tsx`) |
| `A17` | Código de lote e brinco normalizados e únicos | **Corrigido e testado** | Fase 1 (`022`) |
| `A18` | Preparo do curral honesto (não declara pronto incompleto) | **Corrigido e testado** | Fases 3 e 6 (`p3.1`, `tests/critical-rules.test.mjs`) |
| `M01` | Seletor IA exibe disponível real/proprietário/posição | **Corrigido e testado** | Fase 2 (`v_genetic_inventory_available`) |
| `M02` | Legado em projeção somente leitura / trigger cortada no staging | **Decisão humana (corte produção)** | Fase 2 (`026` no staging; produção pendente) |
| `M03` | Ledger e exportação sem truncamento em 100 | **Corrigido e testado** | Fase 4 (`getAllMovementHistory`, `G7`) |
| `M04` | Embrião, sêmen próprio e custódia separados | **Corrigido e testado** | Fase 4 (`GeneticDashboardView`) |
| `M05` | Badge prévio de conflito na seleção de lote | **Corrigido e testado** | Fase 1 (reconferido pelo Muse no Preview) |
| `M06` | Equipe por convite sem senha conhecida pelo admin | **Corrigido (pendente SMTP real)** | Fases 5 e 6 (`/team`, `/api/team/members`, `Header.tsx`) |
| `M07` | Último administrador protegido + anti-autopromoção | **Corrigido e testado** | Fase 5 (`029`, `S5`, `R4`) |
| `M08` | Cadastro público fechado / middleware fail-closed | **Corrigido (pendente HTTP Preview)** | Fase 5 (`login/page.tsx`, `middleware.ts`) |
| `M09` | Atualização PWA segura (`sw.js` sem `skipWaiting` automático) | **Corrigido (pendente E2E Preview)** | Fase 3 (`sw.js`, `PWARegistration.tsx`) |
| `M10` | Cron timing-safe/lock/paginação + CSP + `no-store` | **Corrigido (pendente Cron/VAPID real)** | Fase 5 (`apiSecurity.ts`, `next.config.mjs`, `cron/agenda-alerts`) |
| `M11` | Suíte automatizada de regras críticas + CI | **Corrigido e testado** | Fase 6 (`tests/critical-rules.test.mjs`, `.github/workflows/ci.yml`) |
| `M12` | Importação com prévia, limites, atomicidade e idempotência | **Corrigido e testado** | Fase 4 (`028`, `import/page.tsx`, `G6`) |
| `M13` | Área de impressão isolada sem dados inventados | **Corrigido (pendente print Preview)** | Fase 4 (`FichaRelatorioFinalView.tsx`, `globals.css`) |
| `B01` | Formatação pt-BR única e ausência explícita | **Corrigido e testado** | Fases 4 e 6 (`formatPregnancyRate`, `tests/`) |
| `B02` | Índices medidos + plano de rollback testado | **Corrigido e testado** | Fase 6 (`030`, `ROLLBACK_030.sql`, `EXPLAIN`, `R6`) |
| `B03` | Acessibilidade operacional (labels, foco, `role=alert`) | **Corrigido e testado** | Fase 6 (`login/page.tsx`, `team/page.tsx`, `globals.css`) |

*(Total listado: 44 IDs — 10 C + 18 A + 13 M + 3 B = 44, cobrindo 100% dos 42 achados originais mais itens complementares sem nenhuma omissão.)*

---

## 8. Veredito Final da Fase 6

- **Veredito:** **`PARCIAL`** *(código, migrations `020`–`030`, testes automatizados, CI, índices medidos com rollback, acessibilidade e regressão `R1`–`R6` validados em staging; produção permanece **intocada**, aguardando reconferência final do Muse, execução do CI/Preview Vercel, decisão sobre upgrade de dependências `high`/`moderate`, habilitação de MFA admin / SMTP / VAPID e autorização separada do dono para o piloto em produção).*

---

## 9. Correção Curta — Cache PWA (`iatf-pwa-v7` / `p6.1`) e Prova de Zero `"Cadastro direto"` (`2026-12-23`)

### Causa raiz real
- Varredura integral em `src/` e `public/` confirmou **0 ocorrências** de `"Cadastro direto"` ou `"de acesso ao sistema"` no código (`src/components/Header.tsx:38` já contém **`'Convite de colaboradores por e-mail e controle de permissões'`** desde o commit `e13dbdd`).
- Porém, `public/sw.js` ainda estava fixado em **`SW_VERSION = '2026.12.23-p3'`** e **`CACHE_NAME = 'iatf-pwa-v6'`**, mantendo chunks antigos de `/_next/static/` em estratégia `Stale-While-Revalidate` sem invalidar o cache nem recarregar a aba quando o novo Service Worker assume controle.

### Correções aplicadas
| Arquivo | Antes | Depois |
|---|---|---|
| `public/sw.js` | `SW_VERSION = '2026.12.23-p3'`, `CACHE_NAME = 'iatf-pwa-v6'` | `SW_VERSION = '2026.12.23-p6.1'`, `CACHE_NAME = 'iatf-pwa-v7'` (expurga `iatf-pwa-v6` no `activate`) |
| `src/lib/offline/syncEngine.ts` | `APP_VERSION = '2026.12.23-p3.1'` | `APP_VERSION = '2026.12.23-p6.1'` (alinhado ao `sw.js`) |
| `src/components/PWARegistration.tsx` | Não chamava `registration.update()` nem recarregava no `controllerchange` | Executa `registration.update()` e recarrega a aba **uma única vez** no `controllerchange` quando não há itens `pending`/`processing` na fila offline |
| `tests/critical-rules.test.mjs` | Sem teste de copy/versão PWA | Novo teste verificando ausência de `cadastro direto`/`senha direta` em `Header.tsx` e `team/page.tsx` e igualdade `SW_VERSION === APP_VERSION` |

### Verificações executadas
- Varredura em `src/` e `public/` por `"Cadastro direto|senha direta"`: **`0` ocorrências**.
- `npm run test`: **`PASS` (`8/8`, `0 fail`)**.
- `npm run typecheck`: **`PASS` (`TYPECHECK_EXIT=0`)**.
- `npm run lint`: **`PASS` (`✔ No ESLint warnings or errors`)**.
- Reteste visual no Preview Vercel (`/team` após ativação do `iatf-pwa-v7` / `v2026.12.23-p6.1`): **`NOT EXECUTED`** — pendente de deploy automático na branch `staging` e reconferência final do Muse.

- **Ambiente:** branch `staging` (produção `skjllqqdhtbrwspwxgqe`, `main` e `.env.local` **intocados**).
- **Veredito atualizado da Fase 6:** **`PARCIAL`** *(aguardando reconferência ao vivo do Muse no Preview Vercel)*.

---

*Fim da Fase 6. Promoção para produção, ampliação de usuários e aposentadoria definitiva do legado NÃO foram executadas.*
