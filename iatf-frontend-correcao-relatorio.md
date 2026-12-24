# Relatório — Correção de Frontend do IATF (Apresentação e Linguagem)

- **Data:** 23/12/2026
- **Branch Git:** `staging`
- **Commit inicial:** `c9bd376`
- **Banco Supabase (somente leitura para checagem de regressão):** `jqdfurmccmshsilwldnh` (**STAGING**)
- **Preview Vercel:** `iatf-git-staging-samoel-duarte-lacerda-s-projects.vercel.app`
- **Confirmação de isolamento:** **ZERO migrations, ZERO alterações em RPCs, cálculos, regras ou dados** (`git diff supabase/` vazio). **PRODUÇÃO (`skjllqqdhtbrwspwxgqe`) e branch `main` NÃO foram conectadas, lidas, alteradas, migradas ou promovidas.** Nenhum `npm run build` / `npm run dev` local foi executado (para evitar carregamento de `.env.local`).
- **Veredito honesto:** **PARCIAL** (todas as 7 frentes de código concluídas, `typecheck`, `lint`, `test` 10/10 e regressão numérica no staging PASS; verificação visual ao vivo no Preview Vercel desktop e mobile estreito fica `NOT EXECUTED` aguardando reconferência do Muse).

---

## 1. Resumo das 7 Correções Implementadas

1. **Preparo do curral visível e acessível:**
   - `src/components/Header.tsx`: botão próprio **"Preparar para o curral"** (compacto **"Curral"** no mobile) sempre visível na barra superior, fora de `SyncStatusBadge`.
   - `src/components/offline/CurralPrepModal.tsx`: altura máxima `max-h-[90vh]`, cabeçalho fixo com `X` sempre visível (`aria-label="Fechar"`), corpo com rolagem interna, rodapé fixo e fechamento via tecla **`Escape`** (quando não estiver baixando). Linguagem de campo sem "PWA/cache" (`evaluateCurralPrepChecklist` intacto).
2. **Agenda honesta:**
   - `src/app/agenda/page.tsx`: `effectiveEvents` deriva datas previstas dos lotes (`D0`, `IA`, `DG`) quando ausentes em `management_events`, com guarda para ações de conclusão/exclusão/reagendamento em eventos derivados (`derived-*`). Quando o mês está vazio mas há manejos em outro mês, exibe banner honesto com contagem e botão **"Ir para {data} ({lote})"**. Quando não há lotes/manejos na fazenda, explica em linguagem clara. Título `<h1>` duplicado removido; único botão primário (**"Novo Manejo"**).
3. **Zero jargão na tela:**
   - Tabela completa arquivo/linha antes/depois na seção 2 abaixo, verificada por teste automatizado (`T10` em `tests/critical-rules.test.mjs`).
4. **Sem duplicação:**
   - `<h1>` duplicado removido em Dashboard (`page.tsx`), Agenda (`agenda/page.tsx`), Protocolos (`protocols/page.tsx`), Importação (`import/page.tsx`), Estoque de Sêmen (`estoque-semen/page.tsx`), Relatórios (`reports/page.tsx`) e Equipe (`team/page.tsx`) — o título oficial vive no `Header`.
   - Botões duplicados **"Ressincronizar Vazias"** e **"Ação em Lote"** removidos da barra secundária do detalhe do lote em `src/app/lots/page.tsx` (mantido apenas 1 conjunto no bloco principal do modal).
   - Exportação consolidada em menu único **"Exportar"** (Excel `.xlsx` + Imprimir / PDF A4) em `ReportEngineView.tsx` e nas abas legadas de `reports/page.tsx`.
5. **Navegação com rótulos:**
   - Sidebar expandida com texto no desktop (padrão `collapsed = false`) e novo ícone SVG de bovino (`CowIcon`) para **"Matrizes & Rebanho"** em `src/components/Sidebar.tsx`.
   - Barra inferior fixa no mobile (`md:hidden`) em `src/components/AppShell.tsx` com rótulos visíveis: **Início**, **Lotes**, **Agenda**, **Estoque**, **Relatórios** (`pb-24 md:pb-8` no `<main>`).
   - Seletores de Fazenda e Estação no `Header.tsx` alargados (`max-w-44 lg:max-w-56`) para reduzir truncamento.
6. **Cards e tabelas de curral + Estoque agrupado:**
   - `src/app/lots/page.tsx`: cards mais largos (`grid-cols-1 lg:grid-cols-2`) com 1 ação primária (**"Manejo Coletivo"**) + ações secundárias (**"Registrar DG"**, **"Abrir Ficha"**).
   - `src/app/estoque-semen/page.tsx`: 10 abas agrupadas em **5 abas** (`Visão Geral`, `Botijões & Inventário` com sub-alternância, `Extrato de Movimentações`, `Clientes (Custódia)`, `Comprovantes & Relatórios` com sub-alternância) + gradiente indicador de rolagem horizontal no mobile + CTA único **"Registrar Movimentação"**.
7. **Microtexto pt-BR único, modelo de importação e confirmações:**
   - Singular/plural pt-BR no Dashboard (`1 prenha / 2 diagnosticadas`, `1 lote`, `1 dose`, vírgula decimal na taxa de perda).
   - Badge de protocolos em `src/app/protocols/page.tsx` exibe a contagem real das etapas (`sortedSteps.length || protocol.number_of_managements`, singular/plural `Etapa`/`Etapas`).
   - Botão **"Baixar modelo (.xlsx)"** adicionado em `src/app/import/page.tsx` (gera planilha modelo conforme modo `Matrizes` ou `Estoque de Sêmen`).
   - Modal de confirmação explícito em `src/app/team/page.tsx` antes de mudar papel ou inativar/reativar colaborador.
   - Versão PWA sincronizada para `2026.12.23-p6.3` (`iatf-pwa-v9`) em `public/sw.js` e `src/lib/offline/syncEngine.ts`.

---

## 2. Varredura de Jargão — Arquivo / Linha (Antes → Depois)

| Arquivo | Linha (antes) | Antes | Depois |
|---|---:|---|---|
| `src/app/layout.tsx` | 10 | `...e inteligência reprodutiva baseada em Supabase.` | `...e indicadores reprodutivos.` |
| `src/app/page.tsx` | 183 | `Carregando dados do Supabase...` | `Carregando dados do sistema...` |
| `src/app/page.tsx` | 272 | `Supabase Live` | `Conectado` |
| `src/app/page.tsx` | 322 | `Erro ao consultar métricas reprodutivas do servidor (fn_get_reproductive_metrics):` | `Não foi possível carregar os indicadores reprodutivos:` |
| `src/app/page.tsx` | 412 | `...% taxa de perda (fonte única)` | `...% taxa de perda` (vírgula pt-BR) |
| `src/app/page.tsx` | 527 | `Workflow Ativo no Painel` / `Abrir Workflow desta Fazenda` | `Acompanhamento Ativo no Painel` / `Abrir Acompanhamento desta Fazenda` |
| `src/app/page.tsx` | 598 | `Ver Workflow` | `Ver Acompanhamento` |
| `src/app/page.tsx` | 616 | `Workflow Ativo` | `Em Acompanhamento` |
| `src/app/lots/page.tsx` | 1460 | `Carregando lotes do Supabase...` | `Carregando lotes...` |
| `src/app/lots/page.tsx` | 3194 | `Datas Calculadas Automaticamente (RN-04)` | `Datas Calculadas pelo Protocolo` |
| `src/app/protocols/page.tsx` | 340 | `cronogramas de manejos (RN-04)` | `cronogramas de manejos` |
| `src/app/registries/page.tsx` | 1203 | `Carregando cadastros do Supabase...` | `Carregando cadastros...` |
| `src/app/import/page.tsx` | 436–439 | `Importador Transacional & Idempotente (.xlsx)` / `Validação no servidor (org, fazenda, papel e atomicidade)` | `Validação automática de fazenda e permissão` (título único no Header) |
| `src/app/import/page.tsx` | 485 | `Modo atômico (se houver erro em qualquer linha, nada é gravado)` | `Gravação segura (se houver erro em qualquer linha, nada é gravado)` |
| `src/app/import/page.tsx` | 535–536 | `Chave idempotente:` / `é idempotente e não duplica` | `Código da planilha:` / `é seguro e não duplica` |
| `src/app/import/page.tsx` | 681–683 | `Importação abortada atomicamente` / `Reimportação idempotente:` | `Importação cancelada (nenhum registro gravado)` / `Planilha já importada anteriormente` |
| `src/app/estoque-semen/page.tsx` | 269, 446 | `livro razão imutável` / `Movimentações (Ledger)` | `extrato completo de movimentações` / `Extrato de Movimentações` |
| `src/app/reports/page.tsx` | 528, 584 | `Motor de Relatórios (Fonte Única)` | `Central de Relatórios` |
| `src/components/AgendaPushAlertButton.tsx` | 19 | `Dispositivo PWA` | `Este dispositivo` |
| `src/components/offline/CurralPrepModal.tsx` | 241, 319, 328, 334, 353 | `Rotas PWA em cache` / `Base Local Pronta!` / `base local` / `Versão do app` | `Telas prontas sem internet` / `Pronto para o Curral!` / `salvos(as) no aparelho` / `Versão do sistema` |
| `src/components/reports/ReportEngineView.tsx` | 296, 560, 622, 767 | `Filtros Universais do Motor de Relatórios` / `(viewer)` / `Consultando fonte única no servidor...` | `Filtros dos Relatórios` / `Perfil Somente Leitura` / `Carregando relatório...` |
| `src/lib/services/reportEngineService.ts` | 440 | `Org:` | `Empresa:` |
| `src/components/BatchLotManagementModal.tsx` | 905 | `idempotente(s)` | `já registrada(s)` |
| `src/components/genetic-inventory/GeneticDashboardView.tsx` | 58, 186, 285 | `Nova Entrada` / `Operações no ledger` / `Movimentações Recentes do Livro Razão` | `Entrada de Doses` / `Operações registradas` / `Movimentações Recentes` |
| `src/components/genetic-inventory/MovementsLedgerView.tsx` | 80, 182, 212 | `livro razão completo` / `Exportar Livro Razão` / `no livro razão` | `extrato completo` / `Exportar Extrato` / `no extrato` |
| `src/components/genetic-inventory/MovementWizard.tsx` | 455 | `Registro auditável no livro razão imutável com validação atômica de saldo` | `Registro com conferência automática de saldo e histórico` |

---

## 3. Verificação de Regressão e Integridade

- **Banco / RPCs intocados:** `git diff supabase/` retornou vazio (`SUPABASE_DIFF=EMPTY`).
- **Regressão numérica somente leitura no staging (`jqdfurmccmshsilwldnh`):**
  - `fn_get_reproductive_metrics` (`Agropecuária Teste1` / `Fazenda Principal Teste1`): `unique_animals = 3`, `lot_participations = 4`, `pregnant_qty = 1`, `empty_qty = 1`, `diagnosed_qty = 2`, `pregnancy_rate = 50` (`50,0% (1/2)`), `p4_losses_qty = 0`.
  - `v_genetic_inventory_available`: `F2-RECHECK` em `F2-RECHECK-BOT`, `quantity_physical = 10`, `quantity_free = 10`, `owner_client_name = null` (Próprio).
- **Verificações locais:**
  - `npm run typecheck`: **PASS** (`TYPECHECK=0`, após tipar `farms: { id, name }` e remover campos extras em eventos derivados de `agenda/page.tsx`).
  - `npm run lint`: **PASS** (`No ESLint warnings or errors`, após remover imports não usados `LogOut` e `ArrowRightLeft` em `estoque-semen/page.tsx`).
  - `npm test`: **10/10 PASS** (incluindo novo teste `Correcao de frontend: zero jargao nas telas, modal Escape/rolagem e nav mobile com rotulos` em `tests/critical-rules.test.mjs`).

---

## 4. Itens `NOT EXECUTED`

| Item | Status | Motivo |
|---|---|---|
| Conferência visual no Preview Vercel (`desktop` e `mobile estreito`) | `NOT EXECUTED` | Requer navegação autenticada no Preview para confirmar visualmente botões, truncamento de badges/números, rolagem de abas e barra inferior mobile |
| Teste interativo no browser de fechar `CurralPrepModal` com `Escape` e clique no `X` | `NOT EXECUTED` | Coberto por asserção estática em `tests/critical-rules.test.mjs`; validação em runtime fica para reconferência do Muse no Preview |
| `npm run build` local | `NOT EXECUTED` | Evitado localmente porque `.env.local` aponta para produção |

---

## 5. Rollback

Reverter o commit desta correção na branch `staging` (não há migration de banco para reverter). **Promoção para produção não executada.**

---

## 6. Correção Curta Pós-Reconferência p6.3 (p6.4)

### Causas Raiz Encontradas e Corrigidas
1. **Modal "Preparar para o Curral" cortado no topo em altura baixa (`src/components/offline/CurralPrepModal.tsx`):**
   - **Causa raiz:** o modal era renderizado dentro de `<header className="sticky top-0 z-30 h-16 ... backdrop-blur-xl">` em `Header.tsx`. Em CSS, `backdrop-filter` cria um novo *containing block* para `position: fixed`, prendendo o overlay à faixa de 64px do `<header>` e jogando o cabeçalho/botão `X` para fora da viewport.
   - **Correção:** renderizar o modal via `createPortal(modalContent, document.body)`, overlay com `fixed inset-0 z-50 flex items-start sm:items-center justify-center p-3 sm:p-4 overflow-y-auto`, container `max-h-[calc(100dvh-1.5rem)] sm:max-h-[90dvh] my-auto flex flex-col`, cabeçalho `shrink-0` com `X` destacado e clicável (`aria-label="Fechar"`), corpo `flex-1 min-h-0 overflow-y-auto`, rodapé `shrink-0`, e fechamento via `Escape`.
2. **Sidebar abrindo só com ícones (`src/components/AppShell.tsx` e `src/components/Sidebar.tsx`):**
   - **Causa raiz:** `Sidebar.tsx` não possui recolhimento automático por breakpoint; a leitura da chave antiga `iatf_sidebar_collapsed` no `localStorage` permitia que um valor salvo `'true'` em sessões anteriores recolhesse a barra logo na primeira carga.
   - **Correção:** migrar a chave de preferência para `iatf_sidebar_collapsed_v2` (preservando `useState(false)` como padrão expandido com rótulos no desktop) e atualizar os filtros de limpeza de `localStorage` em `AppShell.tsx` e `Sidebar.tsx`.
3. **Títulos duplicados em Lotes/Matrizes e cabeçalho espremido em 1024px (`src/app/lots/page.tsx`, `src/app/animals/page.tsx`, `src/components/Header.tsx`):**
   - Removido `<h1>Gestão de Lotes de IATF</h1>` duplicado em `src/app/lots/page.tsx` (mantidos contagem, abas Estação Ativa / Histórico, busca, ordenação e `Novo Lote`).
   - Removido `<h1>Matrizes & Rebanho Bovino</h1>` duplicado em `src/app/animals/page.tsx` (mantidos contagem, filtros e ações).
   - `Header.tsx`: bloco esquerdo com `min-w-0 flex-1 pr-2` e `truncate`; bloco direito com `shrink-0`, seletores `max-w-28 lg:max-w-36 xl:max-w-52`, botão do curral compacto (`Curral`) abaixo de `xl` e texto completo (`Preparar para o curral`) a partir de `xl`, atalhos redundantes `Agenda`/`Novo Lote` ocultos abaixo de `xl`/`2xl` (já presentes na sidebar).
4. **Versão PWA atualizada:** `SW_VERSION = '2026.12.23-p6.4'`, `CACHE_NAME = 'iatf-pwa-v10'` (`public/sw.js`) e `APP_VERSION = '2026.12.23-p6.4'` (`src/lib/offline/syncEngine.ts`).

### Verificação p6.4
- `git diff supabase/`: **vazio** (`ZERO` mudança em banco, RPCs, cálculos ou dados).
- `npm run typecheck`, `npm run lint`, `npm test` (teste 10 ampliado para `createPortal`, `100dvh`, ausência de títulos duplicados em Lotes/Matrizes e `iatf_sidebar_collapsed_v2`): **PASS** (10/10).
- Conferência visual no Preview Vercel (`iatf-git-staging-samoel-duarte-lacerda-s-projects.vercel.app`) em altura baixa, 1024px e primeira carga da sidebar: **`NOT EXECUTED`** neste turno — aguardando reconferência do Muse.
- **Veredito honesto:** **PARCIAL** (código e suíte `PASS`, aguardando reconferência visual do Muse na p6.4).

---

## 7. Adendo Curto p6.5 — Cabeçalho Íntegro em 1024px

### Causa Raiz (Matemática em 1024px)
- Com sidebar expandida (`w-64 = 256px`), o `<header>` em `1024px` dispõe de `768px` totais (`~720px` úteis após padding).
- Em 1 linha única, Fazenda (`~195px`) + Estação (`~195px`) + Curral (`~88px`) + badge Online (`~92px`) + ThemeToggle (`~36px`) consumiam `~638px`, sobrando apenas `~82px` para o título (`"Gestão de ..."`, `"Rebanho..."`).

### Correção Aplicada (`src/components/Header.tsx`)
- Layout responsivo em **2 faixas abaixo de `xl`** (`flex flex-col xl:flex-row xl:items-center xl:justify-between gap-2 py-2.5 xl:py-0 xl:h-16`):
  - **Faixa 1 (`< xl`) / Esquerda (`xl+`):** título `<h1>` **sem `truncate`** (`text-base sm:text-lg font-bold leading-snug`), garantindo `720px` livres para `"Gestão de Lotes de IATF"` e `"Rebanho de Matrizes"` inteiros em `1024px`.
  - **Faixa 2 (`< xl`) / Direita (`xl+`):** Fazenda (`max-w-48 xl:max-w-40 2xl:max-w-52`), Estação (`max-w-44 xl:max-w-36 2xl:max-w-48`), botão **"Preparar para o curral"** completo já a partir de `md:` (`Curral` apenas em `< md`), `SyncStatusBadge` e `ThemeToggle`, sem espremer nenhum item. Atalhos `Agenda` e `Novo Lote` exibidos somente em `2xl:flex`.
- **Versão PWA atualizada:** `SW_VERSION = '2026.12.23-p6.5'`, `CACHE_NAME = 'iatf-pwa-v11'` (`public/sw.js`) e `APP_VERSION = '2026.12.23-p6.5'` (`src/lib/offline/syncEngine.ts`).
- **Teste 10 ampliado (`tests/critical-rules.test.mjs`):** garante `flex-col xl:flex-row` e ausência de `truncate` no `<h1>` do `Header.tsx`.

### Verificação p6.5
- `git diff supabase/`: **vazio** (`ZERO` mudança em banco, RPCs, cálculos ou dados).
- `npm run typecheck`, `npm run lint`, `npm test` (10/10): **PASS**.
- Reconferência visual no Preview Vercel (`1024px` com sidebar expandida em `/lots` e `/animals`): **`NOT EXECUTED`** neste turno — aguardando reconferência do Muse na p6.5.
- **Veredito honesto:** **PARCIAL** (código e suíte `PASS`, aguardando reconferência visual do Muse na p6.5).
