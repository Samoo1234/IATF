import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const root = process.cwd();

function loadTsModule(relPath, extraRequires = {}) {
  const fullPath = path.join(root, relPath);
  const src = fs.readFileSync(fullPath, 'utf8');
  const transpiled = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  const customRequire = (spec) => {
    if (spec in extraRequires) return extraRequires[spec];
    return require(spec);
  };
  new Function('exports', 'require', transpiled)(mod.exports, customRequire);
  return mod.exports;
}

const dateUtils = loadTsModule('src/lib/dateUtils.ts');
const apiSecurity = loadTsModule('src/lib/apiSecurity.ts', {
  'next/server': { NextResponse: { json: (body, init) => ({ body, init }) } },
});

function loadEvaluateCurralPrepChecklist() {
  const src = fs.readFileSync(path.join(root, 'src/lib/offline/syncEngine.ts'), 'utf8');
  const start = src.indexOf('export function evaluateCurralPrepChecklist');
  const end = src.indexOf('\ntype SyncListener', start);
  assert.ok(start > -1 && end > start, 'evaluateCurralPrepChecklist deve existir em syncEngine.ts');
  const snippet = src.slice(start, end);
  const transpiled = ts.transpileModule(snippet, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', transpiled)(mod.exports);
  return mod.exports.evaluateCurralPrepChecklist;
}

const evaluateCurralPrepChecklist = loadEvaluateCurralPrepChecklist();

test('Datas e fusos: virada de meia-noite respeita America/Cuiaba e America/Rio_Branco', () => {
  const instant = new Date('2026-12-24T04:30:00Z');
  assert.equal(dateUtils.getTodayDateString(instant, 'America/Cuiaba'), '2026-12-24');
  assert.equal(dateUtils.getTodayDateString(instant, 'America/Rio_Branco'), '2026-12-23');
});

test('Protocolo IATF: offsets padrao D0, D7(+7), D9(+9), IA(+11), DG(+44/IA+33)', () => {
  const dates = dateUtils.calculateProtocolDates('2026-12-01');
  assert.deepEqual(dates, {
    d0: '2026-12-01',
    d7: '2026-12-08',
    d9: '2026-12-10',
    ia: '2026-12-12',
    dg: '2027-01-14',
  });
});

test('Previsao de parto: IA+295 somente para prenha; nula para vazia/pendente/sem IA', () => {
  assert.equal(dateUtils.calculateExpectedParturition('2026-12-12', 'prenha'), '2027-10-03');
  assert.equal(dateUtils.calculateExpectedParturition('2026-12-12', 'vazia'), null);
  assert.equal(dateUtils.calculateExpectedParturition('2026-12-12', 'pendente'), null);
  assert.equal(dateUtils.calculateExpectedParturition(null, 'prenha'), null);
});

test('Denominadores e formatacao pt-BR: prenhas/diagnosticadas e ausencia como — (0/0)', () => {
  assert.equal(dateUtils.formatPregnancyRate(40, 80), '50,0% (40/80)');
  assert.equal(dateUtils.formatPregnancyRate(1, 2), '50,0% (1/2)');
  assert.equal(dateUtils.formatPregnancyRate(0, 0), '— (0/0)');
  assert.equal(dateUtils.formatPregnancyRate(null, null), '— (0/0)');
});

test('Checklist offline do curral: pronto somente quando completo e sem divergencia servidor x local', () => {
  const base = {
    farmLoaded: true,
    seasonLoaded: true,
    routesCached: true,
    lotsError: null,
    serverLotsCount: 2,
    localLotsCount: 2,
    animalsError: null,
    serverAnimalsCount: 4,
    localAnimalsCount: 4,
    stockError: null,
    serverBatchesCount: 1,
    localBatchesCount: 1,
    reservationsError: null,
    serverReservationsCount: 0,
    localReservationsCount: 0,
    protocolsError: null,
    protocolsLoaded: true,
    extraErrors: [],
  };

  assert.deepEqual(evaluateCurralPrepChecklist(base), { ready: true, missingItems: [], errors: [] });

  const missingLocalBatches = evaluateCurralPrepChecklist({ ...base, localBatchesCount: 0 });
  assert.equal(missingLocalBatches.ready, false);
  assert.ok(missingLocalBatches.missingItems.some((m) => m.includes('partidas de sêmen não baixadas')));

  const queryError = evaluateCurralPrepChecklist({ ...base, stockError: 'permission denied' });
  assert.equal(queryError.ready, false);
  assert.equal(queryError.errors.length, 1);
});

test('Seguranca API: anti-SSRF em push, timingSafeSecretEqual e rate limit', () => {
  const blocked = [
    'http://127.0.0.1/push',
    'http://169.254.169.254/latest/meta-data',
    'https://192.168.1.1/push',
    'https://evil.internal/push',
    'https://user:pass@fcm.googleapis.com/fcm/send/abc',
  ];
  for (const url of blocked) {
    assert.equal(apiSecurity.validatePushEndpoint(url).ok, false, `Deveria bloquear ${url}`);
  }

  assert.equal(apiSecurity.validatePushEndpoint('https://fcm.googleapis.com/fcm/send/abc123').ok, true);
  assert.equal(apiSecurity.validatePushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/xyz').ok, true);

  assert.equal(apiSecurity.timingSafeSecretEqual('segredo-abc', 'segredo-abc'), true);
  assert.equal(apiSecurity.timingSafeSecretEqual('segredo-errado', 'segredo-abc'), false);
  assert.equal(apiSecurity.timingSafeSecretEqual('', 'segredo-abc'), false);

  const key = `ci-test-${Date.now()}`;
  assert.equal(apiSecurity.checkRateLimit(key, 3, 60_000).allowed, true);
  assert.equal(apiSecurity.checkRateLimit(key, 3, 60_000).allowed, true);
  assert.equal(apiSecurity.checkRateLimit(key, 3, 60_000).allowed, true);
  assert.equal(apiSecurity.checkRateLimit(key, 3, 60_000).allowed, false);
});

test('Migrations 020..030 presentes e sem policies USING (true) abertas', () => {
  const dir = path.join(root, 'supabase/migrations');
  const files = fs.readdirSync(dir).sort();
  for (const prefix of ['020_', '021_', '022_', '023_', '024_', '025_', '026_', '027_', '028_', '029_', '030_']) {
    const found = files.find((f) => f.startsWith(prefix) && f.endsWith('.sql'));
    assert.ok(found, `Migration ${prefix}* nao encontrada`);
    const content = fs.readFileSync(path.join(dir, found), 'utf8');
    assert.equal(/USING\s*\(\s*true\s*\)/i.test(content), false, `Migration ${found} contem USING (true)`);
    assert.equal(/^\s*TRUNCATE\s+TABLE/im.test(content), false, `Migration ${found} contem TRUNCATE TABLE`);
  }
});

test('Copy invite-only em /team e sincronismo de versao PWA (sw.js x syncEngine.ts)', () => {
  const header = fs.readFileSync(path.join(root, 'src/components/Header.tsx'), 'utf8');
  const team = fs.readFileSync(path.join(root, 'src/app/team/page.tsx'), 'utf8');
  assert.equal(/cadastro direto|senha direta/i.test(header), false, 'Header.tsx contem copy antiga');
  assert.equal(/cadastro direto|senha direta/i.test(team), false, 'team/page.tsx contem copy antiga');
  assert.ok(header.includes('Convite de colaboradores por e-mail e controle de permissões'));

  const sw = fs.readFileSync(path.join(root, 'public/sw.js'), 'utf8');
  const syncEngine = fs.readFileSync(path.join(root, 'src/lib/offline/syncEngine.ts'), 'utf8');
  const swMatch = sw.match(/SW_VERSION\s*=\s*'([^']+)'/);
  const appMatch = syncEngine.match(/APP_VERSION\s*=\s*'([^']+)'/);
  assert.ok(swMatch && appMatch, 'Versoes SW_VERSION e APP_VERSION devem estar definidas');
  assert.equal(swMatch[1], appMatch[1], `Versao SW (${swMatch[1]}) diverge de APP_VERSION (${appMatch[1]})`);
});

test('Motor de Relatorios Excel: gera .xlsx de 4 familias com 125 linhas sem truncar em 100', async () => {
  const ExcelJS = require('exceljs');
  const reportSvc = loadTsModule('src/lib/services/reportEngineService.ts', {
    '@/lib/supabase/client': { createClient: () => ({ rpc: async () => ({ data: null, error: null }) }) },
    '@/lib/db': { getCurrentOrgId: async () => 'org-test' },
  });

  const rows125 = Array.from({ length: 125 }, (_, i) => ({
    col1: `ITEM-${String(i + 1).padStart(3, '0')}`,
    col2: i + 1,
    col3: i % 2 === 0 ? 'Prenha' : 'Vazia',
  }));

  const families = [
    { name: 'Matrizes', footer: { col1: 'TOTAL: 125 únicas', col2: 125, col3: '50,4% (63/125)' } },
    { name: 'Por_Lote', footer: { col1: 'TOTAL (125 lotes)', col2: 125, col3: '50,4% (63/125)' } },
    { name: 'Por_Fazenda', footer: { col1: 'TOTAL (125 faz.)', col2: 125, col3: '10 próprio / 0 custódia' } },
    { name: 'Semen_Extrato', footer: { col1: 'TOTAL (125 mov.)', col2: 125, col3: 'Saldo: 10' } },
  ];

  for (const fam of families) {
    const buf = await reportSvc.buildReportExcelBuffer({
      title: `Relatório ${fam.name}`,
      sheetName: fam.name,
      fileName: `${fam.name}.xlsx`,
      metadata: {
        organization: 'Org Teste',
        farmLabel: 'Fazenda Teste',
        periodLabel: 'Estação 2026',
        emittedAt: '23/12/2026 21:00',
        emittedBy: 'tester@staging.test',
      },
      columns: [
        { key: 'col1', header: 'Item', width: 20 },
        { key: 'col2', header: 'Qtd', width: 10, align: 'right' },
        { key: 'col3', header: 'Status/Resumo', width: 22 },
      ],
      rows: rows125,
      footerRow: fam.footer,
    });

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    const ws = wb.worksheets[0];
    assert.ok(ws, `Aba deve existir para ${fam.name}`);
    assert.equal(ws.getRow(6).getCell(1).value, 'ITEM-001');
    assert.equal(ws.getRow(130).getCell(1).value, 'ITEM-125', `${fam.name} não deve truncar em 100 linhas`);
    assert.equal(ws.getRow(131).getCell(1).value, fam.footer.col1);
    assert.equal(ws.getRow(131).getCell(2).value, fam.footer.col2);
    assert.equal(ws.getRow(131).getCell(3).value, fam.footer.col3);
  }
});

test('Correcao de frontend: zero jargao nas telas, modal Escape/rolagem e nav mobile com rotulos', () => {
  const uiFiles = [
    'src/app/layout.tsx',
    'src/app/page.tsx',
    'src/app/agenda/page.tsx',
    'src/app/lots/page.tsx',
    'src/app/protocols/page.tsx',
    'src/app/registries/page.tsx',
    'src/app/import/page.tsx',
    'src/app/estoque-semen/page.tsx',
    'src/app/reports/page.tsx',
    'src/app/team/page.tsx',
    'src/components/AgendaPushAlertButton.tsx',
    'src/components/offline/CurralPrepModal.tsx',
    'src/components/reports/ReportEngineView.tsx',
    'src/components/genetic-inventory/GeneticDashboardView.tsx',
    'src/components/genetic-inventory/MovementsLedgerView.tsx',
    'src/components/genetic-inventory/MovementWizard.tsx',
  ];
  const forbidden = [
    /Supabase Live/i,
    /Carregando dados do Supabase/i,
    /Carregando lotes do Supabase/i,
    /Carregando cadastros do Supabase/i,
    /RN-04/,
    /Movimentações \(Ledger\)/i,
    /Importador Transacional/i,
    /Rotas PWA em cache/i,
    /Workflow Ativo/i,
    /Ver Workflow/i,
    /Abrir Workflow/i,
    /Dispositivo PWA/i,
    /livro razão/i,
  ];
  for (const rel of uiFiles) {
    const content = fs.readFileSync(path.join(root, rel), 'utf8');
    for (const rx of forbidden) {
      assert.equal(rx.test(content), false, `Jargao proibido (${rx}) encontrado em ${rel}`);
    }
  }

  const prep = fs.readFileSync(path.join(root, 'src/components/offline/CurralPrepModal.tsx'), 'utf8');
  assert.ok(prep.includes("e.key === 'Escape'"), 'CurralPrepModal deve fechar com Escape');
  assert.ok(prep.includes('createPortal'), 'CurralPrepModal deve usar createPortal em document.body');
  assert.ok(prep.includes('100dvh'), 'CurralPrepModal deve respeitar altura da viewport (100dvh)');

  const lotsSrc = fs.readFileSync(path.join(root, 'src/app/lots/page.tsx'), 'utf8');
  const animalsSrc = fs.readFileSync(path.join(root, 'src/app/animals/page.tsx'), 'utf8');
  assert.equal(/Gestão de Lotes de IATF/.test(lotsSrc), false, 'lots/page.tsx nao deve duplicar titulo do Header');
  assert.equal(/Matrizes & Rebanho Bovino/.test(animalsSrc), false, 'animals/page.tsx nao deve duplicar titulo do Header');

  const shell = fs.readFileSync(path.join(root, 'src/components/AppShell.tsx'), 'utf8');
  assert.ok(shell.includes('iatf_sidebar_collapsed_v2'), 'AppShell deve usar chave v2 para padrao expandido');
  assert.ok(shell.includes('useState(false)'), 'AppShell deve iniciar com sidebar expandida');
  for (const label of ['Início', 'Lotes', 'Agenda', 'Estoque', 'Relatórios']) {
    assert.ok(shell.includes(`label: '${label}'`), `Nav mobile deve incluir rotulo ${label}`);
  }

  const headerSrc = fs.readFileSync(path.join(root, 'src/components/Header.tsx'), 'utf8');
  assert.ok(headerSrc.includes('flex-col xl:flex-row'), 'Header deve quebrar em 2 faixas abaixo de xl para nao truncar em 1024px');
  assert.equal(/<h1[^>]*truncate/.test(headerSrc), false, 'Titulo principal do Header nao deve truncar');
});

test('MFA admin (aal2): sessao aal1 bloqueada no guard e no handler HTTP POST /api/team/members', async () => {
  const mfa = loadTsModule('src/lib/adminMfaGuard.ts');
  // Negativa 1: admin com MFA enrolado (nextLevel=aal2) tentando agir com aal1 -> BLOQUEADO
  const r1 = mfa.evaluateAdminMfaAccess({ currentLevel: 'aal1', nextLevel: 'aal2', enforceAlways: false });
  assert.equal(r1.allowed, false);
  assert.equal(r1.mfaRequired, true);

  // Negativa 2: admin sem MFA quando ENFORCE_ADMIN_MFA=true -> BLOQUEADO
  const r2 = mfa.evaluateAdminMfaAccess({ currentLevel: 'aal1', nextLevel: 'aal1', enforceAlways: true });
  assert.equal(r2.allowed, false);
  assert.equal(r2.mfaRequired, true);

  // Positiva: admin com aal2 verificado -> PERMITIDO
  const r3 = mfa.evaluateAdminMfaAccess({ currentLevel: 'aal2', nextLevel: 'aal2', enforceAlways: true });
  assert.equal(r3.allowed, true);
  assert.equal(r3.mfaRequired, false);

  // Negativa 3 (handler real POST /api/team/members): admin com sessao aal1 + nextLevel=aal2 -> HTTP 403
  const teamRoute = loadTsModule('src/app/api/team/members/route.ts', {
    '@supabase/supabase-js': { createClient: () => ({}) },
    '@/lib/apiSecurity': apiSecurity,
    '@/lib/adminMfaGuard': mfa,
    '@/lib/supabase/server': {
      createClient: async () => ({
        auth: {
          getUser: async () => ({ data: { user: { id: 'admin-mfa-test-user' } }, error: null }),
          mfa: {
            getAuthenticatorAssuranceLevel: async () => ({
              data: { currentLevel: 'aal1', nextLevel: 'aal2' },
            }),
          },
        },
        from: () => ({
          select: () => ({
            eq: () => ({
              eq: () => ({
                limit: () => ({
                  maybeSingle: async () => ({
                    data: { id: 'm1', organization_id: 'org1', role: 'admin', status: 'active' },
                    error: null,
                  }),
                }),
              }),
            }),
          }),
        }),
      }),
    },
  });

  const resp = await teamRoute.POST(
    new Request('http://127.0.0.1/api/team/members', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Teste', email: 'teste@example.com', role: 'operator' }),
    })
  );
  assert.equal(resp.init.status, 403, 'POST /api/team/members deve recusar admin aal1 com HTTP 403');
  assert.equal(resp.body.success, false);
  assert.equal(resp.body.mfaRequired, true);
});
