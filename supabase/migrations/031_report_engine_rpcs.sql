-- =============================================================================
-- Migration 031: Motor de Relatórios Unificado (Fonte Única no Servidor + RBAC)
-- Ambiente: STAGING ONLY (jqdfurmccmshsilwldnh)
-- =============================================================================
-- Princípios:
-- 1. Uma única fonte de verdade no servidor (alinhada a fn_get_reproductive_metrics).
-- 2. Nenhum truncamento artificial em 100 linhas.
-- 3. RBAC estrito: viewer pode visualizar em tela, mas é BLOQUEADO em exportação
--    (p_for_export = TRUE). Cross-tenant e cross-farm são sempre recusados.
-- 4. Absolutos e denominadores explícitos; ausência = NULL (nunca zero fabricado).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Helper de autorização de relatórios e exportação
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_assert_report_access(
  p_organization_id UUID,
  p_farm_id UUID DEFAULT NULL,
  p_for_export BOOLEAN DEFAULT FALSE
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_uid UUID := auth.uid();
  v_role TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Autenticação obrigatória.' USING ERRCODE = '42501';
  END IF;

  SELECT om.role INTO v_role
  FROM public.organization_members om
  WHERE om.organization_id = p_organization_id
    AND om.user_id = v_uid
    AND om.status = 'active'
  LIMIT 1;

  IF v_role IS NULL THEN
    RAISE EXCEPTION 'Acesso negado: usuário não pertence a esta organização.' USING ERRCODE = '42501';
  END IF;

  IF p_farm_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM public.farms f
    WHERE f.id = p_farm_id
      AND f.organization_id = p_organization_id
  ) THEN
    RAISE EXCEPTION 'Acesso negado: fazenda não pertence à organização.' USING ERRCODE = '42501';
  END IF;

  IF COALESCE(p_for_export, FALSE) IS TRUE AND LOWER(v_role) = 'viewer' THEN
    RAISE EXCEPTION 'Permissão negada: perfil somente leitura (viewer) não pode exportar relatórios.' USING ERRCODE = '42501';
  END IF;

  RETURN v_role;
END;
$function$;

-- -----------------------------------------------------------------------------
-- 2. Relatório de Matrizes (Prenhas / Vazias / Pendentes / Completo)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_report_matrices(
  p_organization_id UUID,
  p_farm_id UUID DEFAULT NULL,
  p_season_id UUID DEFAULT NULL,
  p_lot_id UUID DEFAULT NULL,
  p_date_from DATE DEFAULT NULL,
  p_date_to DATE DEFAULT NULL,
  p_status_filter TEXT DEFAULT 'all',
  p_search TEXT DEFAULT NULL,
  p_for_export BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_status TEXT := LOWER(COALESCE(NULLIF(BTRIM(p_status_filter), ''), 'all'));
  v_search TEXT;
  v_summary JSONB;
  v_rows JSONB;
BEGIN
  PERFORM public.fn_assert_report_access(p_organization_id, p_farm_id, p_for_export);

  IF v_status NOT IN ('all', 'prenha', 'vazia', 'pendente') THEN
    RAISE EXCEPTION 'Filtro de status inválido: %', p_status_filter USING ERRCODE = '22023';
  END IF;

  IF p_search IS NOT NULL AND BTRIM(p_search) <> '' THEN
    v_search := '%' || replace(replace(replace(BTRIM(p_search), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  END IF;

  WITH org_cycle_counts AS (
    SELECT
      x.animal_id,
      COUNT(*)::int AS cycles_attempted,
      BOOL_OR(x.is_active_cycle) AS has_active_cycle
    FROM public.iatf_lot_animals x
    JOIN public.iatf_lots lx ON lx.id = x.lot_id
    WHERE lx.organization_id = p_organization_id
    GROUP BY x.animal_id
  ),
  lot_pending_stage AS (
    SELECT DISTINCT ON (me.lot_id)
      me.lot_id,
      me.step_code
    FROM public.management_events me
    WHERE me.organization_id = p_organization_id
      AND COALESCE(me.status, 'pendente') <> 'concluido'
    ORDER BY me.lot_id, me.planned_date ASC NULLS LAST, me.step_code ASC
  ),
  lot_dg_date AS (
    SELECT
      me.lot_id,
      MAX(me.execution_date) AS dg_executed_date
    FROM public.management_events me
    WHERE me.organization_id = p_organization_id
      AND UPPER(me.step_code) = 'DG'
      AND me.execution_date IS NOT NULL
    GROUP BY me.lot_id
  ),
  filtered AS (
    SELECT
      la.id AS lot_animal_id,
      la.animal_id,
      a.tag_number,
      l.farm_id,
      TRIM(BOTH FROM f.name) AS farm_name,
      l.id AS lot_id,
      l.code AS lot_code,
      l.name AS lot_name,
      l.season_id,
      rs.name AS season_name,
      la.cycle_state,
      COALESCE(NULLIF(BTRIM(la.pregnancy_status), ''), 'pendente') AS pregnancy_status,
      COALESCE(la.is_active_cycle, FALSE) AS is_active_cycle,
      CASE
        WHEN la.pregnancy_status IN ('prenha', 'vazia') THEN 'DG'
        WHEN la.cycle_state = 'inseminada' OR la.ia_executed_at IS NOT NULL THEN 'Aguardando DG'
        WHEN lps.step_code IS NOT NULL THEN UPPER(lps.step_code)
        ELSE 'Em Protocolo'
      END AS current_stage,
      COALESCE(la.ia_executed_at, l.ia_planned_date) AS ia_date,
      la.ia_executed_at,
      COALESCE(ldg.dg_executed_date, l.dg_planned_date) AS dg_date,
      NULLIF(BTRIM(b.name), '') AS bull_name,
      CASE WHEN la.pregnancy_status = 'prenha' THEN la.expected_parturition_date ELSE NULL END AS expected_parturition_date,
      CASE
        WHEN la.pregnancy_status = 'prenha' THEN
          CASE
            WHEN COALESCE(
              la.ia_executed_at,
              CASE WHEN la.expected_parturition_date IS NOT NULL THEN (la.expected_parturition_date - 295) ELSE NULL END,
              l.ia_planned_date
            ) IS NULL THEN NULL
            WHEN CURRENT_DATE < COALESCE(
              la.ia_executed_at,
              CASE WHEN la.expected_parturition_date IS NOT NULL THEN (la.expected_parturition_date - 295) ELSE NULL END,
              l.ia_planned_date
            ) THEN NULL
            ELSE (
              CURRENT_DATE - COALESCE(
                la.ia_executed_at,
                CASE WHEN la.expected_parturition_date IS NOT NULL THEN (la.expected_parturition_date - 295) ELSE NULL END,
                l.ia_planned_date
              )
            )::int
          END
        ELSE NULL
      END AS gestation_days,
      COALESCE(occ.cycles_attempted, 1) AS cycles_attempted,
      (
        la.pregnancy_status = 'vazia'
        AND NOT COALESCE(occ.has_active_cycle, FALSE)
      ) AS ready_for_resync,
      la.ecc_ia,
      la.ecc_dg,
      l.start_date
    FROM public.iatf_lots l
    JOIN public.iatf_lot_animals la ON la.lot_id = l.id
    JOIN public.animals a ON a.id = la.animal_id
    JOIN public.farms f ON f.id = l.farm_id
    LEFT JOIN public.reproductive_seasons rs ON rs.id = l.season_id
    LEFT JOIN public.bulls b ON b.id = la.bull_id
    LEFT JOIN org_cycle_counts occ ON occ.animal_id = la.animal_id
    LEFT JOIN lot_pending_stage lps ON lps.lot_id = l.id
    LEFT JOIN lot_dg_date ldg ON ldg.lot_id = l.id
    WHERE l.organization_id = p_organization_id
      AND (p_farm_id IS NULL OR l.farm_id = p_farm_id)
      AND (p_season_id IS NULL OR l.season_id = p_season_id)
      AND (p_lot_id IS NULL OR l.id = p_lot_id)
      AND (p_date_from IS NULL OR COALESCE(la.ia_executed_at, l.ia_planned_date, l.start_date) >= p_date_from)
      AND (p_date_to IS NULL OR COALESCE(la.ia_executed_at, l.ia_planned_date, l.start_date) <= p_date_to)
      AND (
        v_status = 'all'
        OR (v_status = 'prenha' AND la.pregnancy_status = 'prenha')
        OR (v_status = 'vazia' AND la.pregnancy_status = 'vazia')
        OR (v_status = 'pendente' AND (la.pregnancy_status IS NULL OR la.pregnancy_status = 'pendente'))
      )
      AND (
        v_search IS NULL
        OR a.tag_number ILIKE v_search ESCAPE '\'
        OR COALESCE(b.name, '') ILIKE v_search ESCAPE '\'
        OR l.code ILIKE v_search ESCAPE '\'
        OR COALESCE(l.name, '') ILIKE v_search ESCAPE '\'
      )
  )
  SELECT
    jsonb_build_object(
      'unique_animals', COUNT(DISTINCT animal_id),
      'lot_participations', COUNT(*),
      'prenhas', COUNT(*) FILTER (WHERE pregnancy_status = 'prenha'),
      'vazias', COUNT(*) FILTER (WHERE pregnancy_status = 'vazia'),
      'pendentes', COUNT(*) FILTER (WHERE pregnancy_status = 'pendente'),
      'diagnosed_qty', COUNT(*) FILTER (WHERE pregnancy_status IN ('prenha', 'vazia')),
      'pregnancy_rate', CASE
        WHEN COUNT(*) FILTER (WHERE pregnancy_status IN ('prenha', 'vazia')) > 0 THEN
          ROUND(
            (COUNT(*) FILTER (WHERE pregnancy_status = 'prenha'))::numeric /
            (COUNT(*) FILTER (WHERE pregnancy_status IN ('prenha', 'vazia')))::numeric * 100::numeric,
            2
          )
        ELSE NULL
      END
    ),
    COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'lot_animal_id', lot_animal_id,
          'animal_id', animal_id,
          'tag_number', tag_number,
          'farm_id', farm_id,
          'farm_name', farm_name,
          'lot_id', lot_id,
          'lot_code', lot_code,
          'lot_name', lot_name,
          'season_id', season_id,
          'season_name', season_name,
          'cycle_state', cycle_state,
          'pregnancy_status', pregnancy_status,
          'is_active_cycle', is_active_cycle,
          'current_stage', current_stage,
          'ia_date', ia_date,
          'ia_executed_at', ia_executed_at,
          'dg_date', dg_date,
          'bull_name', bull_name,
          'expected_parturition_date', expected_parturition_date,
          'gestation_days', gestation_days,
          'cycles_attempted', cycles_attempted,
          'ready_for_resync', ready_for_resync,
          'ecc_ia', ecc_ia,
          'ecc_dg', ecc_dg
        )
        ORDER BY tag_number ASC, start_date DESC, lot_code ASC
      ),
      '[]'::jsonb
    )
  INTO v_summary, v_rows
  FROM filtered;

  RETURN jsonb_build_object(
    'summary', v_summary,
    'rows', v_rows
  );
END;
$function$;

-- -----------------------------------------------------------------------------
-- 3. Ficha Individual da Matriz (Histórico completo de ciclos, IAs, DGs, partos)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_report_animal_history(
  p_organization_id UUID,
  p_animal_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_animal JSONB;
  v_cycles JSONB;
BEGIN
  PERFORM public.fn_assert_report_access(p_organization_id, NULL, FALSE);

  SELECT jsonb_build_object(
    'id', a.id,
    'tag_number', a.tag_number,
    'farm_id', a.farm_id,
    'farm_name', TRIM(BOTH FROM f.name),
    'reproductive_status', a.reproductive_status,
    'status', a.status,
    'birth_date', a.birth_date,
    'notes', a.notes
  )
  INTO v_animal
  FROM public.animals a
  JOIN public.farms f ON f.id = a.farm_id
  WHERE a.id = p_animal_id
    AND a.organization_id = p_organization_id;

  IF v_animal IS NULL THEN
    RAISE EXCEPTION 'Matriz não encontrada nesta organização.' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'lot_animal_id', la.id,
        'lot_id', l.id,
        'lot_code', l.code,
        'lot_name', l.name,
        'farm_name', TRIM(BOTH FROM f.name),
        'season_name', rs.name,
        'protocol_name', pr.name,
        'start_date', l.start_date,
        'ia_date', COALESCE(la.ia_executed_at, l.ia_planned_date),
        'ia_executed_at', la.ia_executed_at,
        'dg_date', COALESCE(ldg.dg_executed_date, l.dg_planned_date),
        'bull_name', NULLIF(BTRIM(b.name), ''),
        'batch_number', gmb.batch_number,
        'cycle_state', la.cycle_state,
        'is_active_cycle', COALESCE(la.is_active_cycle, FALSE),
        'pregnancy_status', COALESCE(NULLIF(BTRIM(la.pregnancy_status), ''), 'pendente'),
        'expected_parturition_date', CASE WHEN la.pregnancy_status = 'prenha' THEN la.expected_parturition_date ELSE NULL END,
        'ecc_ia', la.ecc_ia,
        'ecc_dg', la.ecc_dg,
        'inseminator_name', NULLIF(BTRIM(la.inseminator_name), '')
      )
      ORDER BY l.start_date DESC NULLS LAST, la.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_cycles
  FROM public.iatf_lot_animals la
  JOIN public.iatf_lots l ON l.id = la.lot_id
  JOIN public.farms f ON f.id = l.farm_id
  LEFT JOIN public.reproductive_seasons rs ON rs.id = l.season_id
  LEFT JOIN public.protocols pr ON pr.id = l.protocol_id
  LEFT JOIN public.bulls b ON b.id = la.bull_id
  LEFT JOIN public.genetic_material_batches gmb ON gmb.id = la.genetic_material_batch_id
  LEFT JOIN (
    SELECT lot_id, MAX(execution_date) AS dg_executed_date
    FROM public.management_events
    WHERE organization_id = p_organization_id
      AND UPPER(step_code) = 'DG'
      AND execution_date IS NOT NULL
    GROUP BY lot_id
  ) ldg ON ldg.lot_id = l.id
  WHERE la.animal_id = p_animal_id
    AND l.organization_id = p_organization_id;

  RETURN jsonb_build_object(
    'animal', v_animal,
    'cycles', v_cycles
  );
END;
$function$;

-- -----------------------------------------------------------------------------
-- 4. Relatório Por Lote (Individual e Comparativo)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_report_lots(
  p_organization_id UUID,
  p_farm_id UUID DEFAULT NULL,
  p_season_id UUID DEFAULT NULL,
  p_lot_id UUID DEFAULT NULL,
  p_date_from DATE DEFAULT NULL,
  p_date_to DATE DEFAULT NULL,
  p_search TEXT DEFAULT NULL,
  p_for_export BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_search TEXT;
  v_summary JSONB;
  v_rows JSONB;
  v_unique_global BIGINT := 0;
  v_p4_global BIGINT := 0;
BEGIN
  PERFORM public.fn_assert_report_access(p_organization_id, p_farm_id, p_for_export);

  IF p_search IS NOT NULL AND BTRIM(p_search) <> '' THEN
    v_search := '%' || replace(replace(replace(BTRIM(p_search), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  END IF;

  SELECT COUNT(DISTINCT la.animal_id)::bigint
  INTO v_unique_global
  FROM public.iatf_lots l
  JOIN public.iatf_lot_animals la ON la.lot_id = l.id
  LEFT JOIN public.bulls b ON b.id = la.bull_id
  WHERE l.organization_id = p_organization_id
    AND (p_farm_id IS NULL OR l.farm_id = p_farm_id)
    AND (p_season_id IS NULL OR l.season_id = p_season_id)
    AND (p_lot_id IS NULL OR l.id = p_lot_id)
    AND (p_date_from IS NULL OR COALESCE(la.ia_executed_at, l.ia_planned_date, l.start_date) >= p_date_from)
    AND (p_date_to IS NULL OR COALESCE(la.ia_executed_at, l.ia_planned_date, l.start_date) <= p_date_to)
    AND (
      v_search IS NULL
      OR l.code ILIKE v_search ESCAPE '\'
      OR COALESCE(l.name, '') ILIKE v_search ESCAPE '\'
      OR COALESCE(b.name, '') ILIKE v_search ESCAPE '\'
    );

  WITH scoped_lots AS (
    SELECT
      l.id AS lot_id,
      l.code AS lot_code,
      l.name AS lot_name,
      l.farm_id,
      TRIM(BOTH FROM f.name) AS farm_name,
      l.season_id,
      rs.name AS season_name,
      COALESCE(NULLIF(BTRIM(pr.name), ''), 'Não informado') AS protocol_name,
      l.status,
      l.start_date AS d0_date,
      CASE WHEN l.start_date IS NOT NULL THEN (l.start_date + 7) ELSE NULL END AS d7_date,
      CASE WHEN l.start_date IS NOT NULL THEN (l.start_date + 9) ELSE NULL END AS d9_date,
      COALESCE(l.ia_planned_date, CASE WHEN l.start_date IS NOT NULL THEN (l.start_date + 11) ELSE NULL END) AS ia_date,
      COALESCE(l.dg_planned_date, CASE WHEN l.start_date IS NOT NULL THEN (l.start_date + 44) ELSE NULL END) AS dg_date,
      la.id AS lot_animal_id,
      la.animal_id,
      la.ecc_ia,
      la.pregnancy_status,
      la.cycle_state,
      la.ia_executed_at,
      CASE
        WHEN NULLIF(BTRIM(b.name), '') IS NOT NULL AND gmb.batch_number IS NOT NULL THEN BTRIM(b.name) || ' (' || gmb.batch_number || ')'
        WHEN NULLIF(BTRIM(b.name), '') IS NOT NULL THEN BTRIM(b.name)
        WHEN gmb.batch_number IS NOT NULL THEN 'Partida ' || gmb.batch_number
        ELSE NULL
      END AS bull_batch_label
    FROM public.iatf_lots l
    JOIN public.farms f ON f.id = l.farm_id
    LEFT JOIN public.reproductive_seasons rs ON rs.id = l.season_id
    LEFT JOIN public.protocols pr ON pr.id = l.protocol_id
    LEFT JOIN public.iatf_lot_animals la ON la.lot_id = l.id
    LEFT JOIN public.bulls b ON b.id = la.bull_id
    LEFT JOIN public.genetic_material_batches gmb ON gmb.id = la.genetic_material_batch_id
    WHERE l.organization_id = p_organization_id
      AND (p_farm_id IS NULL OR l.farm_id = p_farm_id)
      AND (p_season_id IS NULL OR l.season_id = p_season_id)
      AND (p_lot_id IS NULL OR l.id = p_lot_id)
      AND (p_date_from IS NULL OR COALESCE(la.ia_executed_at, l.ia_planned_date, l.start_date) >= p_date_from)
      AND (p_date_to IS NULL OR COALESCE(la.ia_executed_at, l.ia_planned_date, l.start_date) <= p_date_to)
      AND (
        v_search IS NULL
        OR l.code ILIKE v_search ESCAPE '\'
        OR COALESCE(l.name, '') ILIKE v_search ESCAPE '\'
        OR COALESCE(b.name, '') ILIKE v_search ESCAPE '\'
        OR COALESCE(gmb.batch_number, '') ILIKE v_search ESCAPE '\'
      )
  ),
  lot_losses AS (
    SELECT
      il.lot_id,
      COALESCE(SUM(il.quantity), 0)::bigint AS loss_qty
    FROM public.input_losses il
    WHERE il.organization_id = p_organization_id
      AND il.input_type = 'Implante P4'
      AND il.lot_id IS NOT NULL
      AND (p_date_from IS NULL OR il.loss_date >= p_date_from)
      AND (p_date_to IS NULL OR il.loss_date <= p_date_to)
    GROUP BY il.lot_id
  ),
  lot_agg AS (
    SELECT
      s.lot_id,
      s.lot_code,
      s.lot_name,
      s.farm_id,
      s.farm_name,
      s.season_id,
      s.season_name,
      s.protocol_name,
      s.status,
      s.d0_date,
      s.d7_date,
      s.d9_date,
      s.ia_date,
      s.dg_date,
      COUNT(DISTINCT s.animal_id)::int AS unique_animals,
      COUNT(s.lot_animal_id)::int AS lot_participations,
      COUNT(s.lot_animal_id) FILTER (
        WHERE s.ia_executed_at IS NOT NULL
           OR s.cycle_state IN ('inseminada', 'prenha', 'vazia_liberada', 'encerrada')
      )::int AS inseminated_qty,
      COUNT(s.lot_animal_id) FILTER (WHERE s.pregnancy_status IN ('prenha', 'vazia'))::int AS diagnosed_qty,
      COUNT(s.lot_animal_id) FILTER (WHERE s.pregnancy_status = 'prenha')::int AS prenhas,
      COUNT(s.lot_animal_id) FILTER (WHERE s.pregnancy_status = 'vazia')::int AS vazias,
      COUNT(s.lot_animal_id) FILTER (WHERE s.pregnancy_status IS NULL OR s.pregnancy_status = 'pendente')::int AS pendentes,
      CASE
        WHEN COUNT(s.lot_animal_id) FILTER (WHERE s.pregnancy_status IN ('prenha', 'vazia')) > 0 THEN
          ROUND(
            (COUNT(s.lot_animal_id) FILTER (WHERE s.pregnancy_status = 'prenha'))::numeric /
            (COUNT(s.lot_animal_id) FILTER (WHERE s.pregnancy_status IN ('prenha', 'vazia')))::numeric * 100::numeric,
            2
          )
        ELSE NULL
      END AS pregnancy_rate,
      CASE WHEN COUNT(s.ecc_ia) > 0 THEN ROUND(AVG(s.ecc_ia)::numeric, 2) ELSE NULL END AS avg_ecc_ia,
      COUNT(s.ecc_ia)::int AS measured_ecc_count,
      COALESCE(ll.loss_qty, 0)::bigint AS p4_losses_qty,
      STRING_AGG(DISTINCT s.bull_batch_label, ', ' ORDER BY s.bull_batch_label) AS bulls_summary
    FROM scoped_lots s
    LEFT JOIN lot_losses ll ON ll.lot_id = s.lot_id
    GROUP BY
      s.lot_id, s.lot_code, s.lot_name, s.farm_id, s.farm_name,
      s.season_id, s.season_name, s.protocol_name, s.status,
      s.d0_date, s.d7_date, s.d9_date, s.ia_date, s.dg_date, ll.loss_qty
  )
  SELECT
    COALESCE(SUM(p4_losses_qty), 0)::bigint,
    jsonb_build_object(
      'lots_count', COUNT(*),
      'unique_animals', v_unique_global,
      'lot_participations', COALESCE(SUM(lot_participations), 0),
      'inseminated_qty', COALESCE(SUM(inseminated_qty), 0),
      'diagnosed_qty', COALESCE(SUM(diagnosed_qty), 0),
      'prenhas', COALESCE(SUM(prenhas), 0),
      'vazias', COALESCE(SUM(vazias), 0),
      'pendentes', COALESCE(SUM(pendentes), 0),
      'pregnancy_rate', CASE
        WHEN COALESCE(SUM(diagnosed_qty), 0) > 0 THEN
          ROUND((COALESCE(SUM(prenhas), 0))::numeric / (COALESCE(SUM(diagnosed_qty), 0))::numeric * 100::numeric, 2)
        ELSE NULL
      END,
      'p4_losses_qty', COALESCE(SUM(p4_losses_qty), 0)
    ),
    COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'lot_id', lot_id,
          'lot_code', lot_code,
          'lot_name', lot_name,
          'farm_id', farm_id,
          'farm_name', farm_name,
          'season_id', season_id,
          'season_name', season_name,
          'protocol_name', protocol_name,
          'status', status,
          'd0_date', d0_date,
          'd7_date', d7_date,
          'd9_date', d9_date,
          'ia_date', ia_date,
          'dg_date', dg_date,
          'unique_animals', unique_animals,
          'lot_participations', lot_participations,
          'inseminated_qty', inseminated_qty,
          'diagnosed_qty', diagnosed_qty,
          'prenhas', prenhas,
          'vazias', vazias,
          'pendentes', pendentes,
          'pregnancy_rate', pregnancy_rate,
          'avg_ecc_ia', avg_ecc_ia,
          'measured_ecc_count', measured_ecc_count,
          'p4_losses_qty', p4_losses_qty,
          'bulls_summary', bulls_summary
        )
        ORDER BY d0_date DESC NULLS LAST, lot_code ASC
      ),
      '[]'::jsonb
    )
  INTO v_p4_global, v_summary, v_rows
  FROM lot_agg;

  RETURN jsonb_build_object(
    'summary', v_summary,
    'rows', v_rows
  );
END;
$function$;

-- -----------------------------------------------------------------------------
-- 5. Relatório Por Fazenda (Individual e Completo lado a lado sem dupla contagem)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_report_farms(
  p_organization_id UUID,
  p_farm_id UUID DEFAULT NULL,
  p_season_id UUID DEFAULT NULL,
  p_date_from DATE DEFAULT NULL,
  p_date_to DATE DEFAULT NULL,
  p_for_export BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_unique_global BIGINT := 0;
  v_summary JSONB;
  v_rows JSONB;
BEGIN
  PERFORM public.fn_assert_report_access(p_organization_id, p_farm_id, p_for_export);

  SELECT COUNT(DISTINCT la.animal_id)::bigint
  INTO v_unique_global
  FROM public.iatf_lots l
  JOIN public.iatf_lot_animals la ON la.lot_id = l.id
  WHERE l.organization_id = p_organization_id
    AND (p_farm_id IS NULL OR l.farm_id = p_farm_id)
    AND (p_season_id IS NULL OR l.season_id = p_season_id)
    AND (p_date_from IS NULL OR COALESCE(la.ia_executed_at, l.ia_planned_date, l.start_date) >= p_date_from)
    AND (p_date_to IS NULL OR COALESCE(la.ia_executed_at, l.ia_planned_date, l.start_date) <= p_date_to);

  WITH farm_repro AS (
    SELECT
      f.id AS farm_id,
      TRIM(BOTH FROM f.name) AS farm_name,
      COALESCE(f.is_main_farm, FALSE) AS is_main_farm,
      COALESCE(f.timezone, 'America/Cuiaba') AS timezone,
      COUNT(DISTINCT l.id)::int AS lots_count,
      COUNT(DISTINCT la.animal_id)::int AS unique_animals,
      COUNT(la.id)::int AS lot_participations,
      COUNT(la.id) FILTER (WHERE la.pregnancy_status = 'prenha')::int AS prenhas,
      COUNT(la.id) FILTER (WHERE la.pregnancy_status = 'vazia')::int AS vazias,
      COUNT(la.id) FILTER (WHERE la.pregnancy_status IS NULL OR la.pregnancy_status = 'pendente')::int AS pendentes,
      COUNT(la.id) FILTER (WHERE la.pregnancy_status IN ('prenha', 'vazia'))::int AS diagnosed_qty,
      COUNT(la.id) FILTER (
        WHERE la.pregnancy_status = 'prenha'
          AND la.expected_parturition_date IS NOT NULL
      )::int AS expected_parturitions_count
    FROM public.farms f
    LEFT JOIN public.iatf_lots l
      ON l.farm_id = f.id
     AND l.organization_id = p_organization_id
     AND (p_season_id IS NULL OR l.season_id = p_season_id)
    LEFT JOIN public.iatf_lot_animals la
      ON la.lot_id = l.id
     AND (p_date_from IS NULL OR COALESCE(la.ia_executed_at, l.ia_planned_date, l.start_date) >= p_date_from)
     AND (p_date_to IS NULL OR COALESCE(la.ia_executed_at, l.ia_planned_date, l.start_date) <= p_date_to)
    WHERE f.organization_id = p_organization_id
      AND (p_farm_id IS NULL OR f.id = p_farm_id)
    GROUP BY f.id, f.name, f.is_main_farm, f.timezone
  ),
  farm_semen AS (
    SELECT
      v.farm_id,
      COALESCE(SUM(v.quantity_physical) FILTER (WHERE v.owner_client_id IS NULL), 0)::bigint AS own_semen_doses,
      COALESCE(SUM(v.quantity_physical) FILTER (WHERE v.owner_client_id IS NOT NULL), 0)::bigint AS client_custody_doses
    FROM public.v_genetic_inventory_available v
    WHERE v.organization_id = p_organization_id
      AND (p_farm_id IS NULL OR v.farm_id = p_farm_id)
    GROUP BY v.farm_id
  ),
  combined AS (
    SELECT
      fr.farm_id,
      fr.farm_name,
      fr.is_main_farm,
      fr.timezone,
      fr.lots_count,
      fr.unique_animals,
      fr.lot_participations,
      fr.prenhas,
      fr.vazias,
      fr.pendentes,
      fr.diagnosed_qty,
      CASE
        WHEN fr.diagnosed_qty > 0 THEN
          ROUND((fr.prenhas::numeric / fr.diagnosed_qty::numeric) * 100::numeric, 2)
        ELSE NULL
      END AS pregnancy_rate,
      COALESCE(fs.own_semen_doses, 0)::bigint AS own_semen_doses,
      COALESCE(fs.client_custody_doses, 0)::bigint AS client_custody_doses,
      fr.expected_parturitions_count
    FROM farm_repro fr
    LEFT JOIN farm_semen fs ON fs.farm_id = fr.farm_id
  )
  SELECT
    jsonb_build_object(
      'farms_count', COUNT(*),
      'lots_count', COALESCE(SUM(lots_count), 0),
      'unique_animals', v_unique_global,
      'lot_participations', COALESCE(SUM(lot_participations), 0),
      'prenhas', COALESCE(SUM(prenhas), 0),
      'vazias', COALESCE(SUM(vazias), 0),
      'pendentes', COALESCE(SUM(pendentes), 0),
      'diagnosed_qty', COALESCE(SUM(diagnosed_qty), 0),
      'pregnancy_rate', CASE
        WHEN COALESCE(SUM(diagnosed_qty), 0) > 0 THEN
          ROUND((COALESCE(SUM(prenhas), 0))::numeric / (COALESCE(SUM(diagnosed_qty), 0))::numeric * 100::numeric, 2)
        ELSE NULL
      END,
      'own_semen_doses', COALESCE(SUM(own_semen_doses), 0),
      'client_custody_doses', COALESCE(SUM(client_custody_doses), 0),
      'expected_parturitions_count', COALESCE(SUM(expected_parturitions_count), 0)
    ),
    COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'farm_id', farm_id,
          'farm_name', farm_name,
          'is_main_farm', is_main_farm,
          'timezone', timezone,
          'lots_count', lots_count,
          'unique_animals', unique_animals,
          'lot_participations', lot_participations,
          'prenhas', prenhas,
          'vazias', vazias,
          'pendentes', pendentes,
          'diagnosed_qty', diagnosed_qty,
          'pregnancy_rate', pregnancy_rate,
          'own_semen_doses', own_semen_doses,
          'client_custody_doses', client_custody_doses,
          'expected_parturitions_count', expected_parturitions_count
        )
        ORDER BY is_main_farm DESC, farm_name ASC
      ),
      '[]'::jsonb
    )
  INTO v_summary, v_rows
  FROM combined;

  RETURN jsonb_build_object(
    'summary', v_summary,
    'rows', v_rows
  );
END;
$function$;

-- -----------------------------------------------------------------------------
-- 6. Relatório de Sêmen (Extrato movimento a movimento / Proprietário / Botijão)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_report_semen(
  p_organization_id UUID,
  p_farm_id UUID DEFAULT NULL,
  p_batch_id UUID DEFAULT NULL,
  p_owner_filter TEXT DEFAULT 'all',
  p_date_from DATE DEFAULT NULL,
  p_date_to DATE DEFAULT NULL,
  p_search TEXT DEFAULT NULL,
  p_for_export BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_owner_filter TEXT := COALESCE(NULLIF(BTRIM(p_owner_filter), ''), 'all');
  v_owner_uuid UUID := NULL;
  v_search TEXT;
  v_by_tank JSONB;
  v_by_owner JSONB;
  v_statement JSONB;
  v_summary JSONB;
  v_owners JSONB;
BEGIN
  PERFORM public.fn_assert_report_access(p_organization_id, p_farm_id, p_for_export);

  IF v_owner_filter NOT IN ('all', 'own', 'client') THEN
    BEGIN
      v_owner_uuid := v_owner_filter::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'Filtro de proprietário inválido: %', p_owner_filter USING ERRCODE = '22023';
    END;
  END IF;

  IF p_search IS NOT NULL AND BTRIM(p_search) <> '' THEN
    v_search := '%' || replace(replace(replace(BTRIM(p_search), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object('id', gc.id, 'name', gc.name)
      ORDER BY gc.name ASC
    ),
    '[]'::jsonb
  )
  INTO v_owners
  FROM public.genetic_clients gc
  WHERE gc.organization_id = p_organization_id
    AND COALESCE(gc.active, TRUE) = TRUE;

  -- Saldo por botijão/caneca/partida/proprietário
  WITH tank_rows AS (
    SELECT
      v.balance_id,
      v.farm_id,
      TRIM(BOTH FROM f.name) AS farm_name,
      v.tank_id,
      v.tank_number,
      v.tank_name,
      v.canister_id,
      v.canister_position,
      v.canister_nickname,
      v.batch_id,
      v.batch_number,
      v.material_type,
      v.bull_name,
      v.breed_name,
      v.sexing,
      v.owner_client_id,
      CASE WHEN v.owner_client_id IS NULL THEN 'Próprio' ELSE COALESCE(v.owner_client_name, 'Cliente não identificado') END AS owner_label,
      (v.owner_client_id IS NULL) AS is_own,
      v.quantity_physical,
      v.quantity_reserved,
      v.quantity_in_transit,
      v.quantity_free,
      CASE
        WHEN v.quantity_free <= 0 THEN 'ZERADO'
        WHEN v.quantity_free < 10 THEN 'BAIXO'
        ELSE 'OK'
      END AS stock_alert,
      v.last_movement_at
    FROM public.v_genetic_inventory_available v
    JOIN public.farms f ON f.id = v.farm_id
    WHERE v.organization_id = p_organization_id
      AND (p_farm_id IS NULL OR v.farm_id = p_farm_id)
      AND (p_batch_id IS NULL OR v.batch_id = p_batch_id)
      AND (
        v_owner_filter = 'all'
        OR (v_owner_filter = 'own' AND v.owner_client_id IS NULL)
        OR (v_owner_filter = 'client' AND v.owner_client_id IS NOT NULL)
        OR (v_owner_uuid IS NOT NULL AND v.owner_client_id = v_owner_uuid)
      )
      AND (
        v_search IS NULL
        OR v.batch_number ILIKE v_search ESCAPE '\'
        OR COALESCE(v.bull_name, '') ILIKE v_search ESCAPE '\'
        OR COALESCE(v.tank_number, '') ILIKE v_search ESCAPE '\'
        OR COALESCE(v.tank_name, '') ILIKE v_search ESCAPE '\'
        OR COALESCE(v.owner_client_name, 'Próprio') ILIKE v_search ESCAPE '\'
      )
  )
  SELECT
    COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'balance_id', balance_id,
          'farm_id', farm_id,
          'farm_name', farm_name,
          'tank_id', tank_id,
          'tank_number', tank_number,
          'tank_name', tank_name,
          'canister_id', canister_id,
          'canister_position', canister_position,
          'canister_nickname', canister_nickname,
          'batch_id', batch_id,
          'batch_number', batch_number,
          'material_type', material_type,
          'bull_name', bull_name,
          'breed_name', breed_name,
          'sexing', sexing,
          'owner_client_id', owner_client_id,
          'owner_label', owner_label,
          'is_own', is_own,
          'quantity_physical', quantity_physical,
          'quantity_reserved', quantity_reserved,
          'quantity_in_transit', quantity_in_transit,
          'quantity_free', quantity_free,
          'stock_alert', stock_alert,
          'last_movement_at', last_movement_at
        )
        ORDER BY tank_number ASC, canister_position ASC, bull_name ASC NULLS LAST, batch_number ASC, owner_label ASC
      ),
      '[]'::jsonb
    ),
    jsonb_build_object(
      'total_physical', COALESCE(SUM(quantity_physical), 0),
      'total_reserved', COALESCE(SUM(quantity_reserved), 0),
      'total_in_transit', COALESCE(SUM(quantity_in_transit), 0),
      'total_free', COALESCE(SUM(quantity_free), 0),
      'own_physical', COALESCE(SUM(quantity_physical) FILTER (WHERE is_own), 0),
      'own_free', COALESCE(SUM(quantity_free) FILTER (WHERE is_own), 0),
      'custody_physical', COALESCE(SUM(quantity_physical) FILTER (WHERE NOT is_own), 0),
      'custody_free', COALESCE(SUM(quantity_free) FILTER (WHERE NOT is_own), 0),
      'low_stock_count', COUNT(*) FILTER (WHERE stock_alert = 'BAIXO'),
      'zero_stock_count', COUNT(*) FILTER (WHERE stock_alert = 'ZERADO'),
      'batches_positions_count', COUNT(*)
    )
  INTO v_by_tank, v_summary
  FROM tank_rows;

  -- Agrupamento estrito por proprietário (sem misturar dono)
  WITH owner_rows AS (
    SELECT
      v.owner_client_id,
      CASE WHEN v.owner_client_id IS NULL THEN 'Próprio' ELSE COALESCE(v.owner_client_name, 'Cliente não identificado') END AS owner_label,
      (v.owner_client_id IS NULL) AS is_own,
      COUNT(DISTINCT v.batch_id)::int AS batches_count,
      COALESCE(SUM(v.quantity_physical), 0)::bigint AS quantity_physical,
      COALESCE(SUM(v.quantity_reserved), 0)::bigint AS quantity_reserved,
      COALESCE(SUM(v.quantity_in_transit), 0)::bigint AS quantity_in_transit,
      COALESCE(SUM(v.quantity_free), 0)::bigint AS quantity_free
    FROM public.v_genetic_inventory_available v
    WHERE v.organization_id = p_organization_id
      AND (p_farm_id IS NULL OR v.farm_id = p_farm_id)
      AND (p_batch_id IS NULL OR v.batch_id = p_batch_id)
      AND (
        v_owner_filter = 'all'
        OR (v_owner_filter = 'own' AND v.owner_client_id IS NULL)
        OR (v_owner_filter = 'client' AND v.owner_client_id IS NOT NULL)
        OR (v_owner_uuid IS NOT NULL AND v.owner_client_id = v_owner_uuid)
      )
      AND (
        v_search IS NULL
        OR v.batch_number ILIKE v_search ESCAPE '\'
        OR COALESCE(v.bull_name, '') ILIKE v_search ESCAPE '\'
        OR COALESCE(v.tank_number, '') ILIKE v_search ESCAPE '\'
        OR COALESCE(v.tank_name, '') ILIKE v_search ESCAPE '\'
        OR COALESCE(v.owner_client_name, 'Próprio') ILIKE v_search ESCAPE '\'
      )
    GROUP BY v.owner_client_id, v.owner_client_name
  )
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'owner_client_id', owner_client_id,
        'owner_label', owner_label,
        'is_own', is_own,
        'batches_count', batches_count,
        'quantity_physical', quantity_physical,
        'quantity_reserved', quantity_reserved,
        'quantity_in_transit', quantity_in_transit,
        'quantity_free', quantity_free
      )
      ORDER BY is_own DESC, owner_label ASC
    ),
    '[]'::jsonb
  )
  INTO v_by_owner
  FROM owner_rows;

  -- Extrato movimento a movimento (SEM limite de 100 linhas; saldo acumulado sobre histórico completo da partida/dono)
  WITH ledger_signed AS (
    SELECT
      m.id AS movement_id,
      m.occurred_at,
      m.created_at,
      m.movement_type,
      m.material_type,
      m.batch_id,
      gmb.batch_number,
      NULLIF(BTRIM(b.name), '') AS bull_name,
      m.farm_id,
      TRIM(BOTH FROM f.name) AS farm_name,
      m.owner_client_id,
      CASE WHEN m.owner_client_id IS NULL THEN 'Próprio' ELSE COALESCE(gc.name, 'Cliente não identificado') END AS owner_label,
      COALESCE(dt.number, st.number) AS tank_number,
      COALESCE(dt.name, st.name) AS tank_name,
      COALESCE(dc.position_number, sc.position_number) AS canister_position,
      COALESCE(dc.nickname, sc.nickname) AS canister_nickname,
      m.quantity AS raw_quantity,
      CASE
        WHEN m.movement_type IN ('INBOUND', 'ADJUSTMENT_POSITIVE', 'TRANSFER_IN') THEN m.quantity
        WHEN m.movement_type IN ('OUTBOUND', 'USAGE', 'LOSS', 'ADJUSTMENT_NEGATIVE', 'TRANSFER_OUT') THEN -m.quantity
        WHEN m.movement_type = 'REVERSAL' THEN
          CASE
            WHEN orig.movement_type IN ('OUTBOUND', 'USAGE', 'LOSS', 'ADJUSTMENT_NEGATIVE', 'TRANSFER_OUT') THEN m.quantity
            WHEN orig.movement_type IN ('INBOUND', 'ADJUSTMENT_POSITIVE', 'TRANSFER_IN') THEN -m.quantity
            WHEN m.destination_tank_id IS NOT NULL AND m.source_tank_id IS NULL THEN m.quantity
            WHEN m.source_tank_id IS NOT NULL AND m.destination_tank_id IS NULL THEN -m.quantity
            ELSE 0
          END
        ELSE 0
      END AS signed_qty,
      m.reason,
      m.notes,
      a.tag_number AS animal_tag,
      m.transfer_group_id,
      m.reversed_movement_id,
      SUM(
        CASE
          WHEN m.movement_type IN ('INBOUND', 'ADJUSTMENT_POSITIVE', 'TRANSFER_IN') THEN m.quantity
          WHEN m.movement_type IN ('OUTBOUND', 'USAGE', 'LOSS', 'ADJUSTMENT_NEGATIVE', 'TRANSFER_OUT') THEN -m.quantity
          WHEN m.movement_type = 'REVERSAL' THEN
            CASE
              WHEN orig.movement_type IN ('OUTBOUND', 'USAGE', 'LOSS', 'ADJUSTMENT_NEGATIVE', 'TRANSFER_OUT') THEN m.quantity
              WHEN orig.movement_type IN ('INBOUND', 'ADJUSTMENT_POSITIVE', 'TRANSFER_IN') THEN -m.quantity
              WHEN m.destination_tank_id IS NOT NULL AND m.source_tank_id IS NULL THEN m.quantity
              WHEN m.source_tank_id IS NOT NULL AND m.destination_tank_id IS NULL THEN -m.quantity
              ELSE 0
            END
          ELSE 0
        END
      ) OVER (
        PARTITION BY m.batch_id, COALESCE(m.owner_client_id, '00000000-0000-0000-0000-000000000000'::uuid)
        ORDER BY m.occurred_at ASC, m.created_at ASC, m.id ASC
        ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
      ) AS running_balance
    FROM public.genetic_inventory_movements m
    JOIN public.genetic_material_batches gmb ON gmb.id = m.batch_id
    JOIN public.genetic_materials gm ON gm.id = gmb.material_id
    JOIN public.farms f ON f.id = m.farm_id
    LEFT JOIN public.bulls b ON b.id = gm.sire_id
    LEFT JOIN public.genetic_clients gc ON gc.id = m.owner_client_id
    LEFT JOIN public.semen_tanks dt ON dt.id = m.destination_tank_id
    LEFT JOIN public.semen_tanks st ON st.id = m.source_tank_id
    LEFT JOIN public.semen_tank_canisters dc ON dc.id = m.destination_canister_id
    LEFT JOIN public.semen_tank_canisters sc ON sc.id = m.source_canister_id
    LEFT JOIN public.animals a ON a.id = m.animal_id
    LEFT JOIN public.genetic_inventory_movements orig ON orig.id = m.reversed_movement_id
    WHERE m.organization_id = p_organization_id
      AND (p_farm_id IS NULL OR m.farm_id = p_farm_id)
  ),
  filtered_statement AS (
    SELECT *
    FROM ledger_signed ls
    WHERE (p_batch_id IS NULL OR ls.batch_id = p_batch_id)
      AND (
        v_owner_filter = 'all'
        OR (v_owner_filter = 'own' AND ls.owner_client_id IS NULL)
        OR (v_owner_filter = 'client' AND ls.owner_client_id IS NOT NULL)
        OR (v_owner_uuid IS NOT NULL AND ls.owner_client_id = v_owner_uuid)
      )
      AND (p_date_from IS NULL OR ls.occurred_at::date >= p_date_from)
      AND (p_date_to IS NULL OR ls.occurred_at::date <= p_date_to)
      AND (
        v_search IS NULL
        OR ls.batch_number ILIKE v_search ESCAPE '\'
        OR COALESCE(ls.bull_name, '') ILIKE v_search ESCAPE '\'
        OR COALESCE(ls.tank_number, '') ILIKE v_search ESCAPE '\'
        OR COALESCE(ls.tank_name, '') ILIKE v_search ESCAPE '\'
        OR COALESCE(ls.owner_label, '') ILIKE v_search ESCAPE '\'
        OR COALESCE(ls.animal_tag, '') ILIKE v_search ESCAPE '\'
      )
  )
  SELECT
    COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'movement_id', movement_id,
          'occurred_at', occurred_at,
          'movement_type', movement_type,
          'material_type', material_type,
          'batch_id', batch_id,
          'batch_number', batch_number,
          'bull_name', bull_name,
          'farm_id', farm_id,
          'farm_name', farm_name,
          'owner_client_id', owner_client_id,
          'owner_label', owner_label,
          'tank_label', CASE WHEN tank_number IS NOT NULL THEN tank_number || CASE WHEN tank_name IS NOT NULL AND tank_name <> tank_number THEN ' (' || tank_name || ')' ELSE '' END ELSE NULL END,
          'canister_label', CASE WHEN canister_position IS NOT NULL THEN 'Caneca ' || LPAD(canister_position::text, 2, '0') || CASE WHEN canister_nickname IS NOT NULL THEN ' (' || canister_nickname || ')' ELSE '' END ELSE NULL END,
          'raw_quantity', raw_quantity,
          'quantity', signed_qty,
          'running_balance', running_balance,
          'reason', reason,
          'notes', notes,
          'animal_tag', animal_tag,
          'transfer_group_id', transfer_group_id,
          'reversed_movement_id', reversed_movement_id
        )
        ORDER BY occurred_at ASC, created_at ASC, movement_id ASC
      ),
      '[]'::jsonb
    ),
    v_summary || jsonb_build_object('movements_count', COUNT(*))
  INTO v_statement, v_summary
  FROM filtered_statement;

  RETURN jsonb_build_object(
    'summary', v_summary,
    'owners', v_owners,
    'by_tank', v_by_tank,
    'by_owner', v_by_owner,
    'statement_rows', v_statement
  );
END;
$function$;

-- -----------------------------------------------------------------------------
-- 7. Privilégios estritos
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.fn_assert_report_access(UUID, UUID, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_assert_report_access(UUID, UUID, BOOLEAN) TO authenticated;

REVOKE ALL ON FUNCTION public.fn_report_matrices(UUID, UUID, UUID, UUID, DATE, DATE, TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_report_matrices(UUID, UUID, UUID, UUID, DATE, DATE, TEXT, TEXT, BOOLEAN) TO authenticated;

REVOKE ALL ON FUNCTION public.fn_report_animal_history(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_report_animal_history(UUID, UUID) TO authenticated;

REVOKE ALL ON FUNCTION public.fn_report_lots(UUID, UUID, UUID, UUID, DATE, DATE, TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_report_lots(UUID, UUID, UUID, UUID, DATE, DATE, TEXT, BOOLEAN) TO authenticated;

REVOKE ALL ON FUNCTION public.fn_report_farms(UUID, UUID, UUID, DATE, DATE, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_report_farms(UUID, UUID, UUID, DATE, DATE, BOOLEAN) TO authenticated;

REVOKE ALL ON FUNCTION public.fn_report_semen(UUID, UUID, UUID, TEXT, DATE, DATE, TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_report_semen(UUID, UUID, UUID, TEXT, DATE, DATE, TEXT, BOOLEAN) TO authenticated;
