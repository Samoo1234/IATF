# Relatório — Corte para Produção: Gates 1–2 (STAGING ONLY)

- **Data:** 24/12/2026
- **Branch Git:** `staging`
- **Commit inicial:** `a826e58`
- **Runtime:** Node `v22.16.0` (`.nvmrc = 22.16.0`), npm `10.9.2`
- **Banco Supabase acessível (MCP):** `jqdfurmccmshsilwldnh` (**STAGING**)
- **Preview Vercel:** `iatf-git-staging-samoel-duarte-lacerda-s-projects.vercel.app`
- **Confirmação explícita de isolamento de produção:** **PRODUÇÃO (`skjllqqdhtbrwspwxgqe`), `iatf-seven.vercel.app` e branch `main` NÃO receberam escrita, migration, deploy, alteração de variável ou alteração de usuário.** `git diff supabase/` vazio.
- **Resumo dos Gates:**
  - **Gate 1 (Backup de produção + Restore isolado):** **`NOT EXECUTED`** (sem acesso autorizado à produção nem ambiente descartável provisionado nesta sessão).
  - **Gate 2 (CI/Build, Dependências, Segredos e `properties` × `farms`):** **`PASS` com pendências declaradas de upgrade major** (CI/build/testes `10/10` verdes, `0` vulnerabilidades críticas, `0` segredos reais versionados, `properties` respondido com evidência; 4 `high` e 2 `moderate` remanescentes registrados para decisão do dono).

---

## Gate 1 — Backup de Produção com Restore Isolado Testado

- **Status:** **`NOT EXECUTED`**
- **Bloqueio exato observado:**
  - `supabase-mcp-server` (`list_projects`) retorna **exclusivamente** o projeto staging `jqdfurmccmshsilwldnh` (Postgres `17.12.0.012`, `us-west-2`, `ACTIVE_HEALTHY`).
  - Não há acesso autorizado à produção `skjllqqdhtbrwspwxgqe`, nem dump/credencial read-only fornecido, nem ambiente descartável separado (Postgres local ou projeto Supabase temporário) provisionado para o teste de restauração.
  - Conforme regra inegociável: **nenhum caminho alternativo foi inventado** e **nenhuma restauração foi executada sobre o staging `jqdfurmccmshsilwldnh`**.
- **Hash / Tamanho / Contagens / Smoke de Restore:** `NOT EXECUTED` (aguardando artefato e ambiente descartável).
- **O que falta (e de quem):**
  1. **Samoel (dono):** gerar backup/dump somente leitura de produção `skjllqqdhtbrwspwxgqe` (painel Supabase *Backups/Database* ou `pg_dump` read-only), registrar data/hora, tamanho e hash SHA-256, armazenando fora do repositório Git.
  2. **Samoel (dono):** indicar/provisionar um ambiente descartável isolado (ex.: Postgres 17 local ou projeto Supabase temporário separado — nunca `jqdfurmccmshsilwldnh`) para restaurar, comparar contagens (`public` tabelas/views, matrizes, lotes, ledger/movimentos, estoque legado e migrations aplicadas), executar smoke read-only de saldo e ciclo ativo e marcar/remover o ambiente ao final.

---

## Gate 2 — CI/Build Verde, Dependências, Segredos e `properties` × `farms` (STAGING)

### 2.1 Pipeline de CI e Build na branch `staging`
Workflow conferido em `.github/workflows/ci.yml` (`push`/`pull_request` em `staging` e `main`, Node `.nvmrc = 22.16.0`, etapas: `npm ci`, `typecheck`, `lint`, `test`, `build`, `audit:prod`).

Execução local após `npm audit fix` (sem `--force`), com variáveis de staging explicitamente definidas na sessão PowerShell (`NEXT_PUBLIC_SUPABASE_URL=https://jqdfurmccmshsilwldnh.supabase.co`, `NEXT_PUBLIC_SUPABASE_ANON_KEY=staging-ci-build-placeholder`, `SUPABASE_SERVICE_ROLE_KEY=''`, `CRON_SECRET=''`, `VAPID_PRIVATE_KEY=''`, `NEXT_PUBLIC_APP_URL=https://iatf-git-staging-samoel-duarte-lacerda-s-projects.vercel.app`):

| Etapa | Comando | Saída real resumida | Status |
|---|---|---|---|
| Typecheck | `npm run typecheck` (`tsc --noEmit`) | Exit `0`, sem erros | **PASS** |
| Lint | `npm run lint` (`next lint`) | `✔ No ESLint warnings or errors` (Exit `0`) | **PASS** |
| Testes | `npm test` (`node --test tests/critical-rules.test.mjs`) | **`10/10 PASS`** (`0 fail`, `10` inclui os 8 testes originais + Excel 125 linhas + zero jargão/portal/sidebar/1024px) | **PASS** |
| Build | `npm run build` (`next build`) | `Next.js 15.5.31`, `✓ Compiled successfully in 22.0s`, `✓ Generating static pages (18/18)`, Exit `0` | **PASS** |
| Auditoria (critical prod) | `npm run audit:prod` (`npm audit --omit=dev --audit-level=critical`) | `0 critical`, Exit `0` (6 remanescentes: 4 high, 2 moderate detalhados em 2.2) | **PASS** |

> [!NOTE]
> O log do Next.js exibiu `- Environments: .env.local` apenas porque o arquivo `.env.local` existe no disco local (não rastreado pelo Git); em Node/Next.js, as variáveis explícitas da sessão (`$env:*`) têm precedência sobre `.env.local`. Nenhuma credencial ou valor de `.env.local` foi lido ou exibido.

### 2.2 Regressão somente leitura das fixtures vivas no staging (`jqdfurmccmshsilwldnh`)
- **`fn_get_reproductive_metrics`** (`Agropecuária Teste1` / `Fazenda Principal Teste1`): `unique_animals = 3`, `lot_participations = 4`, `pregnant_qty = 1`, `empty_qty = 1`, `diagnosed_qty = 2`, `pregnancy_rate = 50` (`50,0% (1/2)`), `inseminated_qty = 2`, `pending_dg = 0`, `p4_losses_qty = 0`.
- **`v_genetic_inventory_available`**: `F2-RECHECK` em `F2-RECHECK-BOT`, `quantity_physical = 10`, `quantity_free = 10`, `owner_client_name = null` (Próprio).
- **Fixture dourada nos testes automatizados (`T4`):** `40/80 = 50,0%` (`PASS`).

### 2.3 Auditoria de Dependências — Antes e Depois de `npm audit fix` (sem `--force`)

- **Antes:** `9` vulnerabilidades (`1 critical`, `4 high`, `3 moderate`, `1 low`).
- **Ação executada:** `npm audit fix` (**sem `--force`**) — `changed 11 packages` apenas em `package-lock.json` (`134` linhas modificadas; `package.json` **não** alterado).
- **Corrigidas sem quebra:**
  - `cross-spawn` → `7.1.2` (**critical** corrigida)
  - `semver` (`eslint-plugin-import`) → `6.3.2` (**moderate** corrigida)
  - `minimatch` (`@typescript-eslint/typescript-estree`) → `11.0.22` (**low** corrigida)
  - `brace-expansion` (`@typescript-eslint/typescript-estree`) → `5.1.6`
  - `next` + `@next/*` → `15.5.31` (patch dentro de `^15.1.7`)
  - `@isaacs/nonrecursive-glob-match` → `1.1.10`
- **Depois:** `6` vulnerabilidades (`0 critical`, `4 high`, `2 moderate`, `0 low`):

| Severidade | Pacote | Versão instalada | Origem / Caminho | Correção sugerida pelo `npm audit` | Decisão |
|---|---|---|---|---|---|
| `high` | `brace-expansion` | `1.1.18` | `exceljs@4.4.0 → archiver@5.3.2 → archiver-utils@2.1.0 → glob@7.2.3 → minimatch@3.1.5` (e também `eslint@9.39.5` em dev) | Travado em `^1.1.7` por `minimatch@3.x` (sem patch sem quebra publicado acima de `1.1.20` para essa linha 1.x) | **Decisão do dono** (avaliar substituição/override após testes) |
| `high` | `postcss` | `8.4.31` | `next@15.5.31` (cópia interna; `postcss` raiz já está em `8.5.26`) | `next@16.5.3` (`isSemVerMajor: true`) | **Decisão do dono** (upgrade major Next 15 → 16) |
| `moderate` | `next` | `15.5.31` | Direta (`package.json`) — via `postcss` interno | `next@16.5.3` (`isSemVerMajor: true`) | **Decisão do dono** (upgrade major Next 15 → 16) |
| `high` | `unzipper` | `0.10.14` | `exceljs@4.4.0` | `exceljs@1.7.0` (`isSemVerMajor: true`, **downgrade incompatível**) | **Decisão do dono** (não executado; avaliar alternativa ou fork seguro em demanda própria) |
| `moderate` | `uuid` | `8.3.2` | `exceljs@4.4.0` | `exceljs@1.7.0` (`isSemVerMajor: true`, **downgrade incompatível**) | **Decisão do dono** |
| `high` | `exceljs` | `4.4.0` | Direta (`package.json`) — via `unzipper` e `uuid` | `exceljs@1.7.0` (`isSemVerMajor: true`, **downgrade incompatível**) | **Decisão do dono** |

### 2.4 Varredura de Segredos no Repositório (somente leitura)
- **Arquivos `.env*` rastreados pelo Git (`git ls-files ".env*"`):** apenas `.env.example` (placeholders sem valores reais).
- **`.gitignore`:** linhas 27–28 ignoram `.env*.local` e `.env`.
- **Varredura de padrões** (excluindo `package-lock.json` e binários) por `eyJhbGciOi`, `sbp_`, `sb_secret_`, chaves privadas PEM, `SUPABASE_SERVICE_ROLE_KEY=`, `password=`, `Bearer `, `ghp_`, `sk-`, `AKIA`:
  - **Segredos reais encontrados:** **0**.
  - **Falso positivo registrado (sem transcrever valor):** `src/components/masterCriaLogoBase64.ts:1` — string `data:image/png;base64,...` de logotipo embutido que casou com `AKIA` sem diferenciar maiúsculas/minúsculas.
- **Lista de rotação:** nenhum segredo versionado encontrado nesta varredura de `HEAD`.

### 2.5 Conferência `properties` × `farms` (somente leitura — nada apagado)
- **Conclusão:** **`properties` NÃO é resíduo — é entidade ativa de Retiros / Propriedades subordinada a `farms`.**
- **Evidências no banco staging (`jqdfurmccmshsilwldnh`):**
  - `properties`: `1` linha; `farms`: `4` linhas.
  - `animals` com `property_id IS NOT NULL`: `0`; `iatf_lots` com `property_id IS NOT NULL`: `2`.
- **Evidências no código e nas migrations:**
  - `src/lib/db.ts` (110 ocorrências, ex.: linhas `1011`, `1193`, `1308`, `1324`, `3257`).
  - `src/app/lots/page.tsx` (23 ocorrências, ex.: `getProperties` linhas `12`, `593`, `777`, `860`, `1035`, `1197`).
  - `src/app/registries/page.tsx` (17 ocorrências, ex.: linhas `1968`, `1973`, `2464`).
  - `src/app/animals/page.tsx` (14 ocorrências, ex.: linhas `643`, `762`, `980`) e `src/app/animals/[id]/page.tsx` (10 ocorrências).
  - `src/lib/offline/syncEngine.ts` (linhas `665`, `716`, `1539`, `1549`) e `src/lib/offline/offlineDb.ts` (6 ocorrências).
  - `supabase/migrations/001_initial_schema.sql:39,201`, `022_phase1_active_cycle_rpcs_and_constraints.sql:629` e `028_phase4_metrics_dates_and_import_rpcs.sql:209,368,885`.
- Nada foi removido ou alterado em `properties`.

---

## 3. Pendências em Aberto (Fora do Escopo dos Gates 1–2)

- **Gate 1:** backup de produção com hash + restore isolado + smoke read-only (`NOT EXECUTED`).
- **Gate 3:** MFA admin, SMTP e VAPID reais, cabeçalhos/login fechado no ambiente de produção.
- **Gate 4:** saneamento de conflitos históricos de ciclo em produção.
- **Gate 5:** inventário físico palheta a palheta e piloto controlado.
- **Migrations `020`–`031` em produção:** **não executadas**.
- **Merge para `main` e deploy de produção:** **não executados**.

---

## 4. Arquivos Alterados / Commit

- `package-lock.json` (patches sem quebra de `npm audit fix`, sem `--force`).
- `iatf-corte-gates1-2-relatorio.md` (este relatório).
- Commit registrado na branch `staging` (ver saída do Git / próximo commit após `a826e58`).
- **Rollback:** `git revert` do commit na branch `staging` (nenhuma migration de banco envolvida).
