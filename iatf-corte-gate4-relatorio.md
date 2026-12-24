# Relatório — Corte IATF Gate 4: Conflitos de Ciclo (Diagnóstico Somente Leitura)

- **Data:** 24/12/2026
- **Branch Git:** `staging`
- **Commit inicial:** `d8e4aad`
- **Supabase staging (dry-run sintático/colunas somente leitura):** `jqdfurmccmshsilwldnh`
- **Supabase produção (destino dos blocos `SELECT` executados pelo dono):** `skjllqqdhtbrwspwxgqe`
- **Confirmação explícita de isolamento de produção:** **ZERO escrita, migration, `UPDATE`, `DELETE`, `TRUNCATE`, merge ou ajuste de saldo foi executado em produção.** `git diff supabase/` vazio.
- **Compatibilidade de schema:** Todas as 9 queries abaixo usam **exclusivamente colunas do baseline pré-020 (`001`–`019`)**, verificadas no catálogo `information_schema.columns` e contra as migrations `020`–`032`. Nenhuma query referencia colunas adicionadas depois da `019` (`cycle_state`, `is_active_cycle`, `parent_lot_id`, `genetic_material_batch_id`, `ia_executed_at` em `iatf_lot_animals`, `quantity_reserved`, `quantity_in_transit`, `timezone`).
- **Status do Gate 4:** **`AGUARDANDO EXECUÇÃO PELO DONO EM PRODUÇÃO`** *(nenhum dado real de produção foi medido nesta sessão; este documento entrega o instrumento validado, o plano de saneamento e o critério de saída).*

---

## 1. Blocos SQL Diagnósticos (Somente `SELECT` — Rodar Um Bloco por Vez)

Todos os blocos rodam em **Produção (`skjllqqdhtbrwspwxgqe`) → Supabase Dashboard → SQL Editor**, somente leitura (`SELECT`).

### Bloco 1 — Matrizes com mais de 1 ciclo ativo simultâneo em `iatf_lot_animals`
- **Onde roda:** Produção `skjllqqdhtbrwspwxgqe` — SQL Editor (`SELECT` apenas).
- **O que mede:** Matrizes presentes em 2+ lotes não encerrados/cancelados com status `pendente` ou `prenha`, classificadas em `multiplas_prenhas`, `prenha_e_pendente` ou `multiplos_pendentes`.
- **Resultado esperado se limpo:** `0` linhas retornadas.
- **Dry-run staging (`jqdfurmccmshsilwldnh`):** `0` linhas (**OK — sintaxe e colunas validadas**).

```sql
-- BLOCO 1: Matrizes com mais de 1 ciclo ativo/pendente/prenha em iatf_lot_animals (pre-020)
SELECT
  l.organization_id,
  l.farm_id,
  a.id AS animal_id,
  a.tag_number,
  COUNT(*) AS qtd_ciclos_ativos,
  COUNT(*) FILTER (WHERE la.pregnancy_status = 'prenha') AS qtd_prenhas,
  COUNT(*) FILTER (WHERE COALESCE(la.pregnancy_status, 'pendente') = 'pendente') AS qtd_pendentes,
  CASE
    WHEN COUNT(*) FILTER (WHERE la.pregnancy_status = 'prenha') > 1 THEN 'multiplas_prenhas'
    WHEN COUNT(*) FILTER (WHERE la.pregnancy_status = 'prenha') >= 1
     AND COUNT(*) FILTER (WHERE COALESCE(la.pregnancy_status, 'pendente') = 'pendente') >= 1 THEN 'prenha_e_pendente'
    ELSE 'multiplos_pendentes'
  END AS classe_conflito,
  STRING_AGG(
    l.code || ' [' || COALESCE(l.status, 'sem_status') || ' / ' || COALESCE(la.pregnancy_status, 'pendente') || ' / D0=' || COALESCE(l.start_date::text, 'sem_data') || ']',
    ' | ' ORDER BY l.start_date NULLS LAST, la.created_at
  ) AS lotes_em_conflito
FROM public.iatf_lot_animals la
JOIN public.iatf_lots l ON l.id = la.lot_id
JOIN public.animals a ON a.id = la.animal_id
WHERE COALESCE(l.status, '') NOT IN ('cancelado', 'encerrado', 'archived')
  AND COALESCE(la.pregnancy_status, 'pendente') IN ('pendente', 'prenha')
GROUP BY l.organization_id, l.farm_id, a.id, a.tag_number
HAVING COUNT(*) > 1
ORDER BY qtd_ciclos_ativos DESC, a.tag_number;
```

### Bloco 2 — Matrizes com mais de 1 manejo em andamento em `animal_managements`
- **Onde roda:** Produção `skjllqqdhtbrwspwxgqe` — SQL Editor (`SELECT` apenas).
- **O que mede:** Registros simultâneos ativos (`pendente`/`prenha` em manejo não encerrado) na tabela `animal_managements`.
- **Resultado esperado se limpo:** `0` linhas retornadas.
- **Dry-run staging (`jqdfurmccmshsilwldnh`):** `0` linhas (**OK**).

```sql
-- BLOCO 2: Matrizes com mais de 1 manejo em andamento em animal_managements (pre-020)
SELECT
  am.organization_id,
  am.farm_id,
  a.id AS animal_id,
  a.tag_number,
  COUNT(*) AS qtd_manejos_ativos,
  STRING_AGG(
    'id=' || am.id::text || ' lote=' || COALESCE(l.code, 'avulso') || ' status=' || COALESCE(am.status, 'null') || ' preg=' || COALESCE(am.pregnancy_status, 'pendente'),
    ' | ' ORDER BY am.start_date NULLS LAST, am.created_at
  ) AS manejos
FROM public.animal_managements am
JOIN public.animals a ON a.id = am.animal_id
LEFT JOIN public.iatf_lots l ON l.id = am.lot_id
WHERE COALESCE(am.status, 'em_andamento') NOT IN ('encerrado', 'cancelado', 'finalizado', 'concluido')
  AND COALESCE(am.pregnancy_status, 'pendente') IN ('pendente', 'prenha')
GROUP BY am.organization_id, am.farm_id, a.id, a.tag_number
HAVING COUNT(*) > 1
ORDER BY qtd_manejos_ativos DESC, a.tag_number;
```

### Bloco 3 — Integridade estrutural (ciclos sem lote, lotes sem fazenda/org/estação, manejos sem lote/fazenda/org)
- **Onde roda:** Produção `skjllqqdhtbrwspwxgqe` — SQL Editor (`SELECT` apenas).
- **O que mede:** Vínculos estruturais quebrados ou lotes fora de estação reprodutiva.
- **Resultado esperado se limpo:** `total = 0` em todas as 7 linhas.
- **Dry-run staging (`jqdfurmccmshsilwldnh`):** todas as 7 linhas com `total = 0` (**OK**).

```sql
-- BLOCO 3: Integridade estrutural (ciclos sem lote, lotes sem fazenda/org/estacao, manejos sem lote/fazenda/org)
SELECT 'iatf_lot_animals_sem_lote' AS verificacao, COUNT(*)::bigint AS total
FROM public.iatf_lot_animals la
LEFT JOIN public.iatf_lots l ON l.id = la.lot_id
WHERE la.lot_id IS NULL OR l.id IS NULL
UNION ALL
SELECT 'iatf_lots_sem_fazenda', COUNT(*)::bigint
FROM public.iatf_lots l
LEFT JOIN public.farms f ON f.id = l.farm_id
WHERE l.farm_id IS NULL OR f.id IS NULL
UNION ALL
SELECT 'iatf_lots_sem_organizacao', COUNT(*)::bigint
FROM public.iatf_lots l
LEFT JOIN public.organizations o ON o.id = l.organization_id
WHERE l.organization_id IS NULL OR o.id IS NULL
UNION ALL
SELECT 'iatf_lots_sem_estacao', COUNT(*)::bigint
FROM public.iatf_lots
WHERE season_id IS NULL
UNION ALL
SELECT 'animal_managements_sem_lote', COUNT(*)::bigint
FROM public.animal_managements
WHERE lot_id IS NULL
UNION ALL
SELECT 'animal_managements_sem_fazenda', COUNT(*)::bigint
FROM public.animal_managements am
LEFT JOIN public.farms f ON f.id = am.farm_id
WHERE am.farm_id IS NULL OR f.id IS NULL
UNION ALL
SELECT 'animal_managements_sem_organizacao', COUNT(*)::bigint
FROM public.animal_managements am
LEFT JOIN public.organizations o ON o.id = am.organization_id
WHERE am.organization_id IS NULL OR o.id IS NULL
ORDER BY verificacao;
```

### Bloco 4 — DG registrada sem evidência de IA e previsão de parto inconsistente
- **Onde roda:** Produção `skjllqqdhtbrwspwxgqe` — SQL Editor (`SELECT` apenas).
- **O que mede:** Diagnósticos (`prenha`/`vazia`) sem touro/partida ou sem `ia_executed_at`, e datas de parto ausentes em prenhas ou fantasmas em vazias/pendentes.
- **Resultado esperado se limpo:** `total = 0` em todas as 5 linhas.
- **Dry-run staging (`jqdfurmccmshsilwldnh`):** `animal_managements_dg_sem_ia_executada = 2`, `lot_animals_dg_sem_touro_nem_partida = 2` (corresponde às fixtures `STG-001` e `STG-002` diagnosticadas na Fase 0 antes da IA transacional); demais `0` (**OK**).

```sql
-- BLOCO 4: DG registrada sem evidencia de IA e previsao de parto inconsistente (pre-020)
SELECT 'lot_animals_dg_sem_touro_nem_partida' AS verificacao, COUNT(*)::bigint AS total
FROM public.iatf_lot_animals
WHERE pregnancy_status IN ('prenha', 'vazia')
  AND bull_id IS NULL
  AND semen_batch_id IS NULL
UNION ALL
SELECT 'lot_animals_prenha_sem_parto_previsto', COUNT(*)::bigint
FROM public.iatf_lot_animals
WHERE pregnancy_status = 'prenha'
  AND expected_parturition_date IS NULL
UNION ALL
SELECT 'lot_animals_vazia_ou_pendente_com_parto', COUNT(*)::bigint
FROM public.iatf_lot_animals
WHERE COALESCE(pregnancy_status, 'pendente') IN ('vazia', 'pendente')
  AND expected_parturition_date IS NOT NULL
UNION ALL
SELECT 'animal_managements_dg_sem_ia_executada', COUNT(*)::bigint
FROM public.animal_managements
WHERE pregnancy_status IN ('prenha', 'vazia')
  AND ia_executed_at IS NULL
UNION ALL
SELECT 'animal_managements_vazia_ou_pendente_com_parto', COUNT(*)::bigint
FROM public.animal_managements
WHERE COALESCE(pregnancy_status, 'pendente') IN ('vazia', 'pendente')
  AND expected_parturition_date IS NOT NULL
ORDER BY verificacao;
```

### Bloco 5 — IA sem dose/baixa correspondente e divergência legado × vínculos × ledger genético
- **Onde roda:** Produção `skjllqqdhtbrwspwxgqe` — SQL Editor (`SELECT` apenas).
- **O que mede:** Registros com touro/IA executada sem partida vinculada, partidas legadas com `used_quantity` divergente da contagem de vínculos em `iatf_lot_animals`, e total de baixas `USAGE` já presentes no ledger genético.
- **Resultado esperado se limpo:** `0` nas 3 primeiras linhas; linha 4 é informativa para comparar com o total de IAs reais.
- **Dry-run staging (`jqdfurmccmshsilwldnh`):** todas `0` (**OK**).

```sql
-- BLOCO 5: IA sem dose/baixa correspondente e divergencia legado x vinculos x ledger genetico (pre-020)
SELECT 'lot_animals_com_touro_sem_partida_legada' AS verificacao, COUNT(*)::bigint AS total
FROM public.iatf_lot_animals
WHERE bull_id IS NOT NULL
  AND semen_batch_id IS NULL
UNION ALL
SELECT 'animal_managements_ia_executada_sem_partida_legada', COUNT(*)::bigint
FROM public.animal_managements
WHERE ia_executed_at IS NOT NULL
  AND semen_batch_id IS NULL
UNION ALL
SELECT 'semen_batches_legado_divergente_vs_vinculos', COUNT(*)::bigint
FROM (
  SELECT sb.id
  FROM public.semen_batches sb
  LEFT JOIN public.iatf_lot_animals la ON la.semen_batch_id = sb.id
  GROUP BY sb.id, sb.used_quantity
  HAVING COALESCE(sb.used_quantity, 0) <> COUNT(la.id)
) d
UNION ALL
SELECT 'movimentos_usage_genetico_total', COUNT(*)::bigint
FROM public.genetic_inventory_movements
WHERE movement_type = 'USAGE';
```

### Bloco 6 — Saldos negativos e partidas fragmentadas (legado e genético)
- **Onde roda:** Produção `skjllqqdhtbrwspwxgqe` — SQL Editor (`SELECT` apenas).
- **O que mede:** Saldos negativos/excesso de baixa em `semen_batches` ou `genetic_inventory_balances`, e partidas duplicadas por texto normalizado (`UPPER(BTRIM(batch_number))`) no mesmo escopo.
- **Resultado esperado se limpo:** `total = 0` em todas as 4 linhas.
- **Dry-run staging (`jqdfurmccmshsilwldnh`):** todas `0` (**OK**).

```sql
-- BLOCO 6: Saldos negativos e partidas fragmentadas (legado e genetico, pre-020)
SELECT 'semen_batches_saldo_negativo_ou_excesso' AS verificacao, COUNT(*)::bigint AS total
FROM public.semen_batches
WHERE (COALESCE(initial_quantity, 0) - COALESCE(used_quantity, 0) - COALESCE(lost_quantity, 0)) < 0
   OR COALESCE(used_quantity, 0) < 0
   OR COALESCE(lost_quantity, 0) < 0
   OR COALESCE(initial_quantity, 0) < 0
UNION ALL
SELECT 'semen_batches_partidas_fragmentadas', COUNT(*)::bigint
FROM (
  SELECT organization_id, bull_id, UPPER(BTRIM(batch_number)) AS norm_batch
  FROM public.semen_batches
  GROUP BY organization_id, bull_id, UPPER(BTRIM(batch_number))
  HAVING COUNT(*) > 1
) x
UNION ALL
SELECT 'genetic_balances_negativo', COUNT(*)::bigint
FROM public.genetic_inventory_balances
WHERE COALESCE(quantity_available, 0) < 0
UNION ALL
SELECT 'genetic_material_batches_fragmentadas', COUNT(*)::bigint
FROM (
  SELECT organization_id, farm_id, material_id, UPPER(BTRIM(batch_number)) AS norm_batch
  FROM public.genetic_material_batches
  GROUP BY organization_id, farm_id, material_id, UPPER(BTRIM(batch_number))
  HAVING COUNT(*) > 1
) y
ORDER BY verificacao;
```

### Bloco 7 — Duplicidade de brinco e código de lote normalizado
- **Onde roda:** Produção `skjllqqdhtbrwspwxgqe` — SQL Editor (`SELECT` apenas).
- **O que mede:** Brincos duplicados por caixa/espaço dentro da mesma fazenda e códigos de lote duplicados dentro da mesma organização/fazenda/estação.
- **Resultado esperado se limpo:** `total = 0` em ambas as linhas.
- **Dry-run staging (`jqdfurmccmshsilwldnh`):** ambas `0` (**OK**).

```sql
-- BLOCO 7: Duplicidade de brinco e codigo de lote normalizado (pre-020)
SELECT 'animals_brinco_duplicado_na_fazenda' AS verificacao, COUNT(*)::bigint AS total
FROM (
  SELECT organization_id, farm_id, UPPER(BTRIM(tag_number)) AS norm_tag
  FROM public.animals
  GROUP BY organization_id, farm_id, UPPER(BTRIM(tag_number))
  HAVING COUNT(*) > 1
) a
UNION ALL
SELECT 'iatf_lots_codigo_duplicado_no_escopo', COUNT(*)::bigint
FROM (
  SELECT organization_id, farm_id, season_id, UPPER(BTRIM(code)) AS norm_code
  FROM public.iatf_lots
  GROUP BY organization_id, farm_id, season_id, UPPER(BTRIM(code))
  HAVING COUNT(*) > 1
) l
ORDER BY verificacao;
```

### Bloco 8 — Registros órfãos e divergência cross-tenant / cross-farm
- **Onde roda:** Produção `skjllqqdhtbrwspwxgqe` — SQL Editor (`SELECT` apenas).
- **O que mede:** Órfãos entre `iatf_lot_animals`, `animals`, `iatf_lots`, `bulls`, `semen_batches`, `animal_managements` e `genetic_inventory_balances`, e vínculos cruzando organização ou fazenda.
- **Resultado esperado se limpo:** `total = 0` em todas as 6 linhas.
- **Dry-run staging (`jqdfurmccmshsilwldnh`):** todas `0` (**OK**).

```sql
-- BLOCO 8: Registros orfaos e divergencia cross-tenant/cross-farm (pre-020)
SELECT 'lot_animals_animal_inexistente' AS verificacao, COUNT(*)::bigint AS total
FROM public.iatf_lot_animals la
LEFT JOIN public.animals a ON a.id = la.animal_id
WHERE a.id IS NULL
UNION ALL
SELECT 'lot_animals_org_ou_fazenda_divergente', COUNT(*)::bigint
FROM public.iatf_lot_animals la
JOIN public.iatf_lots l ON l.id = la.lot_id
JOIN public.animals a ON a.id = la.animal_id
WHERE l.organization_id <> a.organization_id
   OR l.farm_id <> a.farm_id
UNION ALL
SELECT 'lot_animals_bull_org_divergente', COUNT(*)::bigint
FROM public.iatf_lot_animals la
JOIN public.iatf_lots l ON l.id = la.lot_id
JOIN public.bulls b ON b.id = la.bull_id
WHERE l.organization_id <> b.organization_id
UNION ALL
SELECT 'lot_animals_semen_batch_inexistente_ou_outra_org', COUNT(*)::bigint
FROM public.iatf_lot_animals la
JOIN public.iatf_lots l ON l.id = la.lot_id
LEFT JOIN public.semen_batches sb ON sb.id = la.semen_batch_id
WHERE la.semen_batch_id IS NOT NULL
  AND (sb.id IS NULL OR sb.organization_id <> l.organization_id)
UNION ALL
SELECT 'animal_managements_animal_ou_lote_divergente', COUNT(*)::bigint
FROM public.animal_managements am
LEFT JOIN public.animals a ON a.id = am.animal_id
LEFT JOIN public.iatf_lots l ON l.id = am.lot_id
WHERE a.id IS NULL
   OR (am.lot_id IS NOT NULL AND (l.id IS NULL OR l.organization_id <> am.organization_id OR l.farm_id <> am.farm_id))
UNION ALL
SELECT 'genetic_balances_batch_inexistente_ou_outra_org', COUNT(*)::bigint
FROM public.genetic_inventory_balances gib
LEFT JOIN public.genetic_material_batches gmb ON gmb.id = gib.batch_id
WHERE gmb.id IS NULL OR gmb.organization_id <> gib.organization_id
ORDER BY verificacao;
```

### Bloco 9 — Resumo consolidado (1 linha por indicador)
- **Onde roda:** Produção `skjllqqdhtbrwspwxgqe` — SQL Editor (`SELECT` apenas).
- **O que mede:** Consolida os 9 indicadores principais para decisão rápida do Gate 4.
- **Resultado esperado se limpo:** `0` em todos os indicadores.
- **Dry-run staging (`jqdfurmccmshsilwldnh`):** `4_dg_sem_touro_ou_partida_lot_animals = 2` (fixtures Fase 0); todos os demais `0` (**OK**).

```sql
-- BLOCO 9: Resumo consolidado Gate 4 (1 linha por indicador, pre-020)
SELECT indicador, total
FROM (
  SELECT 1 AS ord, '1_matrizes_conflito_ciclo_ativo_lot_animals' AS indicador, COUNT(*)::bigint AS total
  FROM (
    SELECT la.animal_id
    FROM public.iatf_lot_animals la
    JOIN public.iatf_lots l ON l.id = la.lot_id
    WHERE COALESCE(l.status, '') NOT IN ('cancelado', 'encerrado', 'archived')
      AND COALESCE(la.pregnancy_status, 'pendente') IN ('pendente', 'prenha')
    GROUP BY l.organization_id, l.farm_id, la.animal_id
    HAVING COUNT(*) > 1
  ) t1
  UNION ALL
  SELECT 2, '2_matrizes_conflito_animal_managements', COUNT(*)::bigint
  FROM (
    SELECT am.animal_id
    FROM public.animal_managements am
    WHERE COALESCE(am.status, 'em_andamento') NOT IN ('encerrado', 'cancelado', 'finalizado', 'concluido')
      AND COALESCE(am.pregnancy_status, 'pendente') IN ('pendente', 'prenha')
    GROUP BY am.organization_id, am.farm_id, am.animal_id
    HAVING COUNT(*) > 1
  ) t2
  UNION ALL
  SELECT 3, '3_lotes_sem_fazenda_ou_org', COUNT(*)::bigint
  FROM public.iatf_lots l
  LEFT JOIN public.farms f ON f.id = l.farm_id
  LEFT JOIN public.organizations o ON o.id = l.organization_id
  WHERE f.id IS NULL OR o.id IS NULL
  UNION ALL
  SELECT 4, '4_dg_sem_touro_ou_partida_lot_animals', COUNT(*)::bigint
  FROM public.iatf_lot_animals
  WHERE pregnancy_status IN ('prenha', 'vazia') AND bull_id IS NULL AND semen_batch_id IS NULL
  UNION ALL
  SELECT 5, '5_ia_com_touro_sem_partida_legada', COUNT(*)::bigint
  FROM public.iatf_lot_animals
  WHERE bull_id IS NOT NULL AND semen_batch_id IS NULL
  UNION ALL
  SELECT 6, '6_saldos_negativos_legado_ou_genetico',
    (SELECT COUNT(*)::bigint FROM public.semen_batches WHERE (COALESCE(initial_quantity,0) - COALESCE(used_quantity,0) - COALESCE(lost_quantity,0)) < 0)
    + (SELECT COUNT(*)::bigint FROM public.genetic_inventory_balances WHERE COALESCE(quantity_available,0) < 0)
  UNION ALL
  SELECT 7, '7_partidas_fragmentadas_legado_ou_genetico',
    (SELECT COUNT(*)::bigint FROM (SELECT 1 FROM public.semen_batches GROUP BY organization_id, bull_id, UPPER(BTRIM(batch_number)) HAVING COUNT(*) > 1) s)
    + (SELECT COUNT(*)::bigint FROM (SELECT 1 FROM public.genetic_material_batches GROUP BY organization_id, farm_id, material_id, UPPER(BTRIM(batch_number)) HAVING COUNT(*) > 1) g)
  UNION ALL
  SELECT 8, '8_brincos_ou_codigos_lote_duplicados',
    (SELECT COUNT(*)::bigint FROM (SELECT 1 FROM public.animals GROUP BY organization_id, farm_id, UPPER(BTRIM(tag_number)) HAVING COUNT(*) > 1) a)
    + (SELECT COUNT(*)::bigint FROM (SELECT 1 FROM public.iatf_lots GROUP BY organization_id, farm_id, season_id, UPPER(BTRIM(code)) HAVING COUNT(*) > 1) l)
  UNION ALL
  SELECT 9, '9_orfaos_ou_cross_farm_org',
    (SELECT COUNT(*)::bigint FROM public.iatf_lot_animals la JOIN public.iatf_lots l ON l.id = la.lot_id JOIN public.animals a ON a.id = la.animal_id WHERE l.organization_id <> a.organization_id OR l.farm_id <> a.farm_id)
    + (SELECT COUNT(*)::bigint FROM public.iatf_lot_animals la LEFT JOIN public.animals a ON a.id = la.animal_id WHERE a.id IS NULL)
) resumo
ORDER BY ord;
```

---

## 2. Plano de Saneamento por Classe de Conflito (Sem Apagar Histórico)

| Classe | Regra de decisão (qual vence e por quê) | Ação compensatória (futura, pós-aprovação) | O que o veterinário precisa confirmar | Se não sanear antes das migrations `020`–`032` |
|---|---|---|---|---|
| **1. `multiplas_prenhas`** | Vence **somente** a prenhez confirmada pela palpação/US mais recente (com idade fetal compatível); nunca escolher por script. | Encerrar explicitamente o ciclo perdedor (`is_active_cycle = false`, `cycle_state = 'encerrada'`, nota com motivo/autor/data) preservando o registro histórico. | Qual gestação é real no campo (data de cobertura/touro/feto). | O índice único parcial de ciclo ativo (`migration 022`) falha ou precisa manter conflitos fora do índice até decisão humana. |
| **2. `prenha_e_pendente`** | A gestação confirmada (`prenha`) prevalece sobre qualquer lote pendente sem IA/DG, salvo aborto confirmado pelo RT. | Se não houve aborto: encerrar o ciclo pendente (`is_active_cycle = false`, `cycle_state = 'encerrada'`, motivo). Se houve aborto: encerrar o ciclo prenha antigo como perda gestacional com motivo antes de ativar o pendente. | Se a vaca está realmente prenha ou se abortou/entrou em ressincronização. | Risco de status global inconsistente (`prenha` vs `em_protocolo`) e bloqueio do índice único parcial de ciclo ativo. |
| **3. `multiplos_pendentes`** | Vence o ciclo mais recente com IA/D0 comprovado; o anterior sem avanço vira encerrado. | Marcar o ciclo antigo como `encerrada` / `is_active_cycle = false` com motivo (`saneamento Gate 4`). | Em qual lote físico a matriz está no pasto/curral hoje. | Índice único parcial de ciclo ativo recusa criação/backfill ou deixa duplicidade no dashboard/agenda. |
| **4. Ciclos / lotes / manejos sem fazenda, org ou estação** | Nenhum registro órfão de escopo pode entrar em estação ativa por chute. | Atribuir `farm_id`/`organization_id`/`season_id` real após conferência do dono; registros sem dono ficam isolados em estação histórica ou encerrados. | A qual fazenda e estação pertence cada lote. | Lote sem estação fica oculto do dashboard ativo e relatórios divergem entre recortes. |
| **5. DG sem IA executada / parto fantasma** | Prenhez real exige IA/data de referência; vazia/pendente não mantém data prevista de parto. | Para `vazia`/`pendente` com parto: limpar `expected_parturition_date` com registro de motivo. Para `prenha` sem IA: preencher data real confirmada ou manter pendência explícita. | Data real da IA e touro utilizado na gestação (se existir no caderno de campo). | Relatório de gestação/previsão de partos exibe `—` ou datas imprecisas; taxa de concepção pode contar DG sem IA comprovada. |
| **6. IA sem dose / divergência legado × vínculos × ledger** | **Não ajustar histórico retroativamente.** Saldo verdadeiro vem do inventário físico (Gate 5) + movimentos compensatórios no ledger genético. | Registrar ajuste compensatório (`ADJUSTMENT_POSITIVE`/`ADJUSTMENT_NEGATIVE` com motivo, autor e contagem física no Gate 5); nunca apagar vínculo/movimento antigo. | Quantas doses físicas existem hoje em cada botijão/caneca por proprietário. | Saldo divergente entre legado e genético gera bloqueios de IA ou falsos negativos/positivos de estoque. |
| **7. Saldos negativos / partidas fragmentadas** | Saldo negativo **nunca é zerado por decreto**. Partida fragmentada mantém mapa `origem → destino` e soma conferida; custódia de cliente **nunca** cobre diferença de estoque próprio. | Unificação assistida preservando IDs de origem em trilha de auditoria + movimento compensatório após inventário físico (Gate 5). | Identidade correta do touro/partida e dono (próprio vs cliente). | Regras da Fase 2 recusam débito com saldo negativo ou fragmentam a busca por partida. |
| **8. Duplicidade de brinco / código de lote / órfãos cross-tenant** | Cadastro principal com histórico mais completo vence; nunca apagar matriz com histórico reprodutivo sem decisão explícita. | Renomear duplicata (`-DUP` + motivo) ou encerrar/inativar registro duplicado; para cross-tenant, corrigir `farm_id`/`organization_id` somente com confirmação formal do dono. | Qual ficha/brinco representa o animal físico no rebanho. | Índices únicos normalizados (brinco na fazenda / código de lote no escopo) nas migrations `022`+ falham ao criar. |

---

## 3. Critério de Saída do Gate 4

O Gate 4 só fecha quando **todos** os 9 indicadores do Bloco 9 (e detalhamentos dos Blocos 1–8) atingirem **uma das duas condições**:
1. Contagem **`0`** confirmada pela saída real colada de produção (`skjllqqdhtbrwspwxgqe`); **OU**
2. Cada linha remanescente (> `0`) estiver listada com **decisão individual assinada** pelo dono (Samoel) e médico veterinário responsável (lote vencedor, motivo, ação compensatória aprovada e data).

### Tabela de preenchimento após execução em produção (pelo dono)
| Indicador (Bloco 9) | Produção (`skjllqqdhtbrwspwxgqe`) | Status / Decisão assinada |
|---|---:|---|
| `1_matrizes_conflito_ciclo_ativo_lot_animals` | `NOT EXECUTED` | Aguardando dono rodar SQL Editor |
| `2_matrizes_conflito_animal_managements` | `NOT EXECUTED` | Aguardando dono rodar SQL Editor |
| `3_lotes_sem_fazenda_ou_org` | `NOT EXECUTED` | Aguardando dono rodar SQL Editor |
| `4_dg_sem_touro_ou_partida_lot_animals` | `NOT EXECUTED` | Aguardando dono rodar SQL Editor |
| `5_ia_com_touro_sem_partida_legada` | `NOT EXECUTED` | Aguardando dono rodar SQL Editor |
| `6_saldos_negativos_legado_ou_genetico` | `NOT EXECUTED` | Aguardando dono rodar SQL Editor |
| `7_partidas_fragmentadas_legado_ou_genetico` | `NOT EXECUTED` | Aguardando dono rodar SQL Editor |
| `8_brincos_ou_codigos_lote_duplicados` | `NOT EXECUTED` | Aguardando dono rodar SQL Editor |
| `9_orfaos_ou_cross_farm_org` | `NOT EXECUTED` | Aguardando dono rodar SQL Editor |

---

## 4. Fora de Escopo e Confirmação Final

- **Não executados:** saneamento efetivo em produção, migrations `020`–`032` em produção, merge para `main`, deploy de produção, inventário físico palheta a palheta (Gate 5), upgrades major de dependências.
- **Produção (`skjllqqdhtbrwspwxgqe`):** **0 escritas, 0 migrations, 0 alterações.**
