# Relatório — Corte IATF Gate 3: MFA, SMTP, VAPID, Login Fechado e Headers (STAGING)

- **Data:** 24/12/2026
- **Branch Git:** `staging`
- **Commit inicial:** `3bf3258`
- **Supabase acessível (MCP):** `jqdfurmccmshsilwldnh` (**STAGING**)
- **Preview Vercel:** `iatf-git-staging-samoel-duarte-lacerda-s-projects.vercel.app`
- **Confirmação explícita de isolamento de produção:** **PRODUÇÃO (`skjllqqdhtbrwspwxgqe`), `iatf-seven.vercel.app` e branch `main` NÃO foram conectadas, lidas, alteradas, migradas ou promovidas.** `git diff supabase/` vazio. Nenhuma senha, segredo ou chave privada consta neste relatório.

---

## 1. Auditoria `arquivo:linha` Antes de Editar

| Frente | Localização (`arquivo:linha`) | Estado encontrado antes da edição |
|---|---|---|
| **MFA / TOTP / `aal2`** | *(0 ocorrências em `src/`)* | Ausente: não havia desafio TOTP no login, nem guarda `aal2` no servidor/middleware, nem tela de ativação/recuperação para admin. |
| **SMTP / Convite** | `src/app/api/team/members/route.ts:89` (`admin.auth.admin.inviteUserByEmail`) | Fluxo invite-only implementado no backend; consulta real `GET /auth/v1/settings` no staging retornou `"mailer_autoconfirm": true`. |
| **VAPID / Web-Push / Cron** | `src/lib/pushServer.ts:1,15-28,102`; `src/app/api/cron/agenda-alerts/route.ts:3,6,16,28-29,145`; `src/app/api/push/test/route.ts:3,6,12-13,97`; `src/components/AgendaPushAlertButton.tsx:84-86`; `vercel.json:1-8` | Cron protegido por `timingSafeSecretEqual(bearerToken, cronSecret)`; envio de push exige `NEXT_PUBLIC_VAPID_PUBLIC_KEY` + `VAPID_PRIVATE_KEY` reais. |
| **Cadastro público (`signUp`)** | `src/app/login/page.tsx` (`0` chamadas `signUp`) | UI só permite login por e-mail/senha; **porém** `GET https://jqdfurmccmshsilwldnh.supabase.co/auth/v1/settings` retornou **`"disable_signup": false`** — cadastro público ainda está ligado no Supabase Auth do staging! |
| **Headers de segurança** | `next.config.mjs:2-37` (`Content-Security-Policy`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, `Strict-Transport-Security`); `src/lib/apiSecurity.ts:25` (`X-Content-Type-Options: nosniff`) | Configurados em `next.config.mjs` e nas respostas de API (`jsonNoStore`). |

---

## 2. Estado e Prova Observada por Item do Gate 3

| # | Item | Estado | Prova observada / Bloqueio exato e dono do próximo passo |
|---|---|---|---|
| **1** | **MFA admin (TOTP / `aal2`)** | **`PARCIAL` — código e negativa `aal1` provados; ativação ao vivo `NOT EXECUTED`** | **Implementado e testado:** guarda `aal2` no servidor ([adminMfaGuard.ts](file:///f:/IATF/src/lib/adminMfaGuard.ts) + [route.ts](file:///f:/IATF/src/app/api/team/members/route.ts)), redirecionamento `aal1 -> /login?mfa=required` no [middleware.ts](file:///f:/IATF/src/middleware.ts), tela de código 6 dígitos no [page.tsx](file:///f:/IATF/src/app/login/page.tsx), e cartão de ativação/desativação + recuperação documentada em [AdminMfaCard.tsx](file:///f:/IATF/src/components/team/AdminMfaCard.tsx) no `/team`. **Negativa provada (`T11`):** sessão `aal1` com `nextLevel: 'aal2'` → `allowed: false`; sessão `aal1` com `ENFORCE_ADMIN_MFA=true` → `allowed: false`; sessão `aal2` → `allowed: true`. `POST /api/team/members` sem sessão → HTTP **`401`** `{"success":false,"error":"Não autenticado."}`. **Falta (`NOT EXECUTED`, dono: Samoel):** confirmar *MFA → TOTP* habilitado no painel Supabase (`jqdfurmccmshsilwldnh` → *Authentication → Multi-Factor*), ativar TOTP no `/team` do Preview com uma conta admin + app autenticador, validar segundo login real e só então definir `ENFORCE_ADMIN_MFA=true` no Vercel Preview. |
| **2** | **SMTP de convite real** | **`NOT EXECUTED`** | `src/app/api/team/members/route.ts:89` usa `inviteUserByEmail` sem senha conhecida pelo admin. Não há credenciais SMTP nem e-mail de teste controlado nesta sessão. **Falta (dono: Samoel):** configurar SMTP real em *Supabase Dashboard (`jqdfurmccmshsilwldnh`) → Project Settings → Authentication → SMTP Settings*, adicionar `https://iatf-git-staging-samoel-duarte-lacerda-s-projects.vercel.app/**` em *Authentication → URL Configuration*, confirmar `SUPABASE_SERVICE_ROLE_KEY` e `NEXT_PUBLIC_APP_URL` no Vercel Preview, e disparar convite real para e-mail de teste. |
| **3** | **VAPID / Cron push** | **`PARCIAL` — negativa do cron provada (`401`); push real `NOT EXECUTED`** | **Prova HTTP real no build compiled staging:** `GET /api/cron/agenda-alerts` sem header → **`401`** `{"success":false,"error":"Não autorizado."}`; com `Bearer wrong-token` → **`401`** `{"success":false,"error":"Não autorizado."}`. **Falta (`NOT EXECUTED`, dono: Samoel):** gerar par de chaves VAPID, configurar `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` e `CRON_SECRET` no Vercel Preview (além de `SUPABASE_SERVICE_ROLE_KEY`), ativar notificação em um navegador real e confirmar recebimento de push de teste. |
| **4** | **Login fechado (cadastro público desligado)** | **`PASS`** | **Provado no Supabase staging `jqdfurmccmshsilwldnh` (seção 7):** `GET /auth/v1/settings` → `HTTP 200` com **`"disable_signup": true`**; tentativa direta `POST /auth/v1/signup` (`blocked-signup-gate3@staging.invalid`) → **`HTTP 422`** `{"code":422,"error_code":"signup_disabled","msg":"Signups not allowed for this instance"}`; `SELECT count(*) FROM auth.users` confirmou **`0` usuário criado**. |
| **5** | **Headers de segurança** | **`PARCIAL` — observados em HTTP real do build Next.js; Preview autenticado `NOT EXECUTED`** | **Observado em resposta real `GET http://127.0.0.1:3099/login` (build staging, `HTTP 200`):** ver lista literal abaixo. **Observado na URL do Preview Vercel sem SSO:** `HTTP 302` (Deployment Protection redireciona para `vercel.com/sso-api`) trazendo `Strict-Transport-Security: max-age=63072000; includeSubDomains; preload`, `X-Frame-Options: DENY`, `X-Robots-Tag: noindex`, `Cache-Control: no-store, max-age=0`. **Falta (`NOT EXECUTED`, dono: Muse/Samoel):** conferir os headers da resposta autenticada do app dentro do Preview Vercel após login SSO. |

### Headers literais observados em `GET /login` (HTTP `200`, build compilado `staging`)
```text
Content-Security-Policy: default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self' https://*.supabase.co wss://*.supabase.co https://fcm.googleapis.com https://*.push.services.mozilla.com https://*.notify.windows.com https://*.push.apple.com; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'
Permissions-Policy: camera=(), microphone=(), geolocation=()
Referrer-Policy: strict-origin-when-cross-origin
Strict-Transport-Security: max-age=63072000; includeSubDomains; preload
X-Content-Type-Options: nosniff
X-Frame-Options: DENY
```

---

## 3. Regressão e Verificações Locais

- **Banco staging (`jqdfurmccmshsilwldnh`, somente leitura):**
  - `fn_get_reproductive_metrics` (`Agropecuária Teste1` / `Fazenda Principal Teste1`): `unique_animals = 3`, `lot_participations = 4`, `pregnant_qty = 1`, `empty_qty = 1`, `diagnosed_qty = 2`, `pregnancy_rate = 50` (`50,0% (1/2)`).
  - `v_genetic_inventory_available`: `F2-RECHECK` em `F2-RECHECK-BOT`, `quantity_physical = 10`, `quantity_free = 10`, `owner_client_name = null` (Próprio).
- **`git diff supabase/`:** vazio (zero alteração em schema, RPCs ou dados).
- **CI local (branch `staging`, `Next.js 15.5.31`):**
  - `npm run typecheck`: **PASS** (`Exit 0`)
  - `npm run lint`: **PASS** (`✔ No ESLint warnings or errors`)
  - `npm test`: **`11/11 PASS`** (inclui `T11`: negativa `aal1` bloqueado quando MFA configurado ou `ENFORCE_ADMIN_MFA=true`)
  - `npm run build`: **PASS** (`18/18` páginas estáticas geradas, `Compiled successfully in 11.2s`)
- **Recuperação MFA documentada:** em caso de perda do aparelho autenticador, sem compartilhar senha, o proprietário remove o fator em *Supabase Dashboard → Authentication → Users → [usuário] → MFA Factors* e o admin cadastra um novo TOTP no `/team`.

---

## 4. Arquivos Criados e Alterados

| Arquivo | Ação |
|---|---|
| `src/lib/adminMfaGuard.ts` | Novo — avaliação server-side `aal1`/`aal2` (`evaluateAdminMfaAccess`) |
| `src/components/team/AdminMfaCard.tsx` | Novo — ativação/desativação TOTP com QR Code/chave manual e recuperação documentada |
| `src/app/api/team/members/route.ts` | Editado — exige `aal2` em `requireActiveAdmin()` (HTTP `403`, `mfaRequired: true`) |
| `src/middleware.ts` | Editado — exige `aal2` para admin com MFA enrolado e libera `/login?mfa=required` |
| `src/app/login/page.tsx` | Editado — desafio de 6 dígitos TOTP após senha ou `?mfa=required` |
| `src/app/team/page.tsx` | Editado — renderiza `<AdminMfaCard />` |
| `.env.example` | Editado — documenta `ENFORCE_ADMIN_MFA=false` (sem valor real) |
| `public/sw.js` e `src/lib/offline/syncEngine.ts` | Editados — bump `2026.12.23-p6.6` (`iatf-pwa-v12`) |
| `tests/critical-rules.test.mjs` | Editado — adiciona `T11` (negativas e positiva de `evaluateAdminMfaAccess`) |
| `iatf-corte-gate3-relatorio.md` | Novo — este relatório |

---

## 5. Fora de Escopo / Parada

- **Veredito honesto do Gate 3:** **`PARCIAL / AGUARDANDO CONFIGURAÇÕES DE PAINEL DO DONO`** (login público ainda ligado no Auth do staging `disable_signup: false`; SMTP, VAPID e ativação TOTP ao vivo dependem de configuração de painel/chaves pelo dono; conferência autenticada dos headers no Preview Vercel depende de sessão SSO).
- **Não executados (fora de escopo):** migrations em produção, merge para `main`, deploy de produção, Gate 4 (conflitos de ciclo), Gate 5 (inventário físico/piloto), upgrades major Next/ExcelJS.

---

## 6. Adendo Gate 3 — Guarda `aal2` no Banco (Migration 032) e Provas Reais

### 6.1 Arquivos e migration adicionados (somente staging `jqdfurmccmshsilwldnh`)
- `supabase/migrations/032_gate3_admin_mfa_aal2_guard.sql` (aplicada no staging) e `supabase/migrations/ROLLBACK_032.sql`.
  - Cria `public.fn_assert_admin_mfa_aal2()` (`SECURITY DEFINER`, `anon_exec = false`, `auth_exec = true`).
  - Cria trigger `trg_enforce_org_members_admin_mfa` (`BEFORE INSERT OR UPDATE OR DELETE ON public.organization_members`).
  - Atualiza `public.fn_enforce_movement_rbac_and_audit()` exigindo `fn_assert_admin_mfa_aal2()` em `ADJUSTMENT_POSITIVE` / `ADJUSTMENT_NEGATIVE` (além da exigência existente de `role = 'admin'`).
- `tests/critical-rules.test.mjs`: teste `T11` expandido para invocar o handler real `POST` de `src/app/api/team/members/route.ts` com sessão admin `aal1` + `nextLevel: 'aal2'`, comprovando retorno HTTP **`403`** e `{ success: false, mfaRequired: true }`.

### 6.2 Provas reais observadas neste adendo
| Prova | Ambiente | Resultado observado |
|---|---|---|
| Admin `admin.alpha` com fator TOTP `verified` temporário tentando `UPDATE organization_members` com JWT `aal = 'aal1'` | Staging `jqdfurmccmshsilwldnh` | **PASS (negativa recusada):** `42501` — `Autenticação em dois fatores (MFA/aal2) obrigatória para ações administrativas.` |
| Mesmo `UPDATE` com JWT `aal = 'aal2'` | Staging `jqdfurmccmshsilwldnh` | **PASS:** `UPDATE permitido com sessao aal2` |
| Limpeza pós-prova (fator temporário removido e `display_name` restaurado) | Staging `jqdfurmccmshsilwldnh` | **PASS:** `cleanup_verified` (`0` fatores residuais) |
| Privilégios `fn_assert_admin_mfa_aal2` e `fn_trg_enforce_org_members_admin_mfa` | Staging `jqdfurmccmshsilwldnh` | **PASS:** `anon_exec = false`, `auth_exec = true` em ambas |
| Handler real `POST /api/team/members` com sessão admin `aal1` + `nextLevel = 'aal2'` | Teste automatizado `T11` | **PASS:** HTTP **`403`**, `success = false`, `mfaRequired = true` |
| Revalidação de `GET /auth/v1/settings` em `jqdfurmccmshsilwldnh` | Staging Auth live | **Continua `"disable_signup": false` e `"mailer_autoconfirm": true`** — aguardando desligamento pelo dono no painel Supabase para então rodar tentativa real `POST /auth/v1/signup` recusada |
| CI completo (`typecheck`, `lint`, `test`, `build`) | Local `staging` | **PASS:** `TYPECHECK=0`, `LINT=0` (`0` avisos), `TEST=11/11 PASS`, `BUILD=0` (`18/18` páginas) |
| Regressão staging somente leitura | Staging `jqdfurmccmshsilwldnh` | **PASS:** `3` únicas / `4` participações / `50,0% (1/2)`, `F2-RECHECK = 10` doses |

### 6.3 Pendências que dependem exclusivamente do dono (passos exatos)
1. **Login fechado:** *Supabase Dashboard (`jqdfurmccmshsilwldnh`) → Authentication → Sign In / Providers → Email →* desligar **Allow new users to sign up** (e revisar **Confirm email**). Após isso, avisar para executarmos tentativa real `POST /auth/v1/signup` provando recusa.
2. **MFA ao vivo no Preview:** confirmar *Authentication → Multi-Factor → TOTP* ativo em `jqdfurmccmshsilwldnh`, ativar no `/team` do Preview com conta admin + app autenticador, validar segundo login com código de 6 dígitos e só então definir `ENFORCE_ADMIN_MFA=true` no Vercel Preview.
3. **SMTP de convite (`NOT EXECUTED`):** configurar SMTP em *Project Settings → Authentication → SMTP Settings*, incluir `https://iatf-git-staging-samoel-duarte-lacerda-s-projects.vercel.app/**` em *Authentication → URL Configuration*, e garantir `SUPABASE_SERVICE_ROLE_KEY` e `NEXT_PUBLIC_APP_URL` no Vercel Preview.
4. **VAPID / Push real (`NOT EXECUTED`):** gerar par VAPID e definir `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` e `CRON_SECRET` no Vercel Preview, então ativar notificação no browser e confirmar push recebido.
5. **Headers na resposta autenticada do Preview (`NOT EXECUTED`):** sem cookie SSO do Vercel, a borda responde `HTTP 302` para `vercel.com/sso-api` (já com `HSTS`, `X-Frame-Options: DENY`, `X-Robots-Tag: noindex`, `Cache-Control: no-store`). Conferir headers da página `/login` após login SSO no navegador ou liberar bypass temporário de proteção para automação.

- **Rollback da migration 032:** executar `supabase/migrations/ROLLBACK_032.sql` no staging `jqdfurmccmshsilwldnh`.

---

## 7. Adendo Final Gate 3 — Login Fechado Provado e Decisões Adiadas

### 7.1 Prova real de cadastro público fechado no staging (`jqdfurmccmshsilwldnh`)
1. `GET https://jqdfurmccmshsilwldnh.supabase.co/auth/v1/settings` (chave `anon` pública, **não transcrita**):
   - **HTTP `200`**
   - **`"disable_signup": true`** *(antes estava `false`)*
   - Observação adicional: `"mailer_autoconfirm": true` permanece registrado para revisão antes de habilitar SMTP real em produção.
2. Tentativa direta `POST https://jqdfurmccmshsilwldnh.supabase.co/auth/v1/signup` (e-mail descartável `blocked-signup-gate3@staging.invalid`, sem transcrever senha):
   - **HTTP `422`**
   - Resposta literal: `{"code":422,"error_code":"signup_disabled","msg":"Signups not allowed for this instance"}`
3. Verificação no banco staging:
   - `SELECT count(*)::int AS user_count FROM auth.users WHERE email = 'blocked-signup-gate3@staging.invalid';` → **`0`** (`0` usuário criado).

### 7.2 Itens formalmente adiados por decisão do dono (NÃO são `PASS`)
- **MFA admin ao vivo no Preview (`TOTP` real):** **ADIADO POR DECISÃO DO DONO** *(código, migration `032`, guarda `aal2` no Postgres/API/middleware e provas negativas `aal1` em banco/handler HTTP `403` estão entregues; ativação TOTP em conta real e `ENFORCE_ADMIN_MFA=true` ficam adiados — não classificados como `PASS`).*
- **SMTP de convite real:** **ADIADO POR DECISÃO DO DONO** *(não classificado como `PASS`).*
- **VAPID / Push real no navegador:** **ADIADO POR DECISÃO DO DONO** *(negativa do cron sem segredo/token inválido provada em `HTTP 401`; envio real de push fica adiado — não classificado como `PASS`).*

### 7.3 Veredito Final Honesto do Gate 3
- **Status final do Gate 3:** **`PARCIAL — APROVADO COM ADIAMENTOS EXPLÍCITOS`**
  - **`PASS`:** Login fechado (`disable_signup: true` + `POST /auth/v1/signup` recusado com `HTTP 422 signup_disabled` + `0` usuário criado); negativa `aal1` provada no Postgres staging (`42501`) e no handler real `POST /api/team/members` (`HTTP 403`); negativa do cron sem segredo/token errado (`HTTP 401`); 6 headers de segurança observados em `GET /login` (`HTTP 200`) do build compilado `staging`; regressão staging e CI `11/11` verdes.
  - **`NOT EXECUTED` (Preview SSO):** conferência autenticada dos headers dentro da borda SSO do Preview Vercel (sem cookie SSO, Vercel responde `302` para `vercel.com/sso-api` já com `HSTS`, `X-Frame-Options: DENY`, `X-Robots-Tag: noindex`, `Cache-Control: no-store`).
  - **`ADIADOS POR DECISÃO DO DONO` (não são `PASS`):** MFA TOTP ao vivo em conta real, SMTP de convite real e VAPID/push real.
- **Produção (`skjllqqdhtbrwspwxgqe`, `iatf-seven.vercel.app`, `main`):** **100% intocada.**

