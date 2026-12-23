-- ============================================================================
-- Migration 028 — Fase 4: Definições únicas de cálculos, datas/fuso, relatórios
-- e importação idempotente/transacional
-- Branch/Ambiente alvo: staging (jqdfurmccmshsilwldnh)
-- NÃO EXECUTAR EM PRODUÇÃO SEM RECONFERÊNCIA E AUTORIZAÇÃO SEPARADA
-- ============================================================================

-- 1. Fuso operacional por fazenda (padrão America/Cuiaba)
ALTER TABLE public.farms
  ADD COLUMN IF NOT EXISTS timezone VARCHAR(64) NOT NULL DEFAULT 'America/Cuiaba';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_farms_timezone_nonempty'
      AND conrelid = 'public.farms'::regclass
  ) THEN
    ALTER TABLE public.farms
      ADD CONSTRAINT chk_farms_timezone_nonempty CHECK (btrim(timezone) <> '');
  END IF;
END $$;

-- 2. Constraints de ECC (1 a 5) em iatf_lot_animals e animal_managements
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_iatf_lot_animals_ecc_ia'
      AND conrelid = 'public.iatf_lot_animals'::regclass
  ) THEN
    ALTER TABLE public.iatf_lot_animals
      ADD CONSTRAINT chk_iatf_lot_animals_ecc_ia
      CHECK (ecc_ia IS NULL OR (ecc_ia >= 1 AND ecc_ia <= 5));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_iatf_lot_animals_ecc_dg'
      AND conrelid = 'public.iatf_lot_animals'::regclass
  ) THEN
    ALTER TABLE public.iatf_lot_animals
      ADD CONSTRAINT chk_iatf_lot_animals_ecc_dg
      CHECK (ecc_dg IS NULL OR (ecc_dg >= 1 AND ecc_dg <= 5));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_animal_managements_ecc_ia'
      AND conrelid = 'public.animal_managements'::regclass
  ) THEN
    ALTER TABLE public.animal_managements
      ADD CONSTRAINT chk_animal_managements_ecc_ia
      CHECK (ecc_ia IS NULL OR (ecc_ia >= 1 AND ecc_ia <= 5));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_animal_managements_ecc_dg'
      AND conrelid = 'public.animal_managements'::regclass
  ) THEN
    ALTER TABLE public.animal_managements
      ADD CONSTRAINT chk_animal_managements_ecc_dg
      CHECK (ecc_dg IS NULL OR (ecc_dg >= 1 AND ecc_dg <= 5));
  END IF;
END $$;

-- 3. Fonte única de perdas de P4 / insumos (escopo explícito + quantidade positiva)
ALTER TABLE public.input_losses
  ADD COLUMN IF NOT EXISTS farm_id UUID REFERENCES public.farms(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS season_id UUID REFERENCES public.reproductive_seasons(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS step_code VARCHAR(20);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_input_losses_quantity_positive'
      AND conrelid = 'public.input_losses'::regclass
  ) THEN
    ALTER TABLE public.input_losses
      ADD CONSTRAINT chk_input_losses_quantity_positive CHECK (quantity > 0);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_input_losses_scope
  ON public.input_losses (organization_id, farm_id, season_id, lot_id);

-- 4. Previsão de parto baseada na data real da IA executada + 295 dias
--    Preserva integralmente a manutenção de cycle_state e is_active_cycle da Fase 1/2.
CREATE OR REPLACE FUNCTION public.fn_calculate_expected_parturition()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_ia_date DATE;
  v_mgmt_ia_date DATE;
BEGIN
  IF NEW.pregnancy_status = 'prenha' THEN
    SELECT am.ia_executed_at
      INTO v_mgmt_ia_date
    FROM public.animal_managements am
    WHERE am.lot_id = NEW.lot_id
      AND am.animal_id = NEW.animal_id
      AND am.ia_executed_at IS NOT NULL
    ORDER BY am.updated_at DESC NULLS LAST
    LIMIT 1;

    SELECT COALESCE(NEW.ia_executed_at, v_mgmt_ia_date, l.ia_planned_date, l.start_date + INTERVAL '11 days')
      INTO v_ia_date
    FROM public.iatf_lots l
    WHERE l.id = NEW.lot_id;

    IF v_ia_date IS NOT NULL THEN
      NEW.expected_parturition_date := v_ia_date + INTERVAL '295 days';
    ELSE
      NEW.expected_parturition_date := NULL;
    END IF;

    NEW.cycle_state := 'prenha';
    NEW.is_active_cycle := true;
  ELSIF NEW.pregnancy_status = 'vazia' THEN
    NEW.expected_parturition_date := NULL;
    NEW.cycle_state := CASE
      WHEN NEW.cycle_state IN ('encerrada', 'descarte') THEN NEW.cycle_state
      ELSE 'vazia_liberada'
    END;
    NEW.is_active_cycle := false;
  ELSE
    NEW.expected_parturition_date := NULL;
    IF NEW.cycle_state NOT IN ('encerrada', 'descarte') THEN
      IF NEW.ia_executed_at IS NOT NULL THEN
        NEW.cycle_state := 'inseminada';
      ELSIF NEW.bull_id IS NOT NULL AND (NEW.genetic_material_batch_id IS NOT NULL OR NEW.semen_batch_id IS NOT NULL) THEN
        NEW.cycle_state := 'inseminada';
      ELSE
        NEW.cycle_state := 'em_protocolo';
      END IF;
      NEW.is_active_cycle := true;
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_calculate_expected_parturition ON public.iatf_lot_animals;
CREATE TRIGGER trg_calculate_expected_parturition
  BEFORE INSERT OR UPDATE OF pregnancy_status, ia_executed_at
  ON public.iatf_lot_animals
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_calculate_expected_parturition();

-- 5. Recriar views lot_stats e organization_metrics com definições únicas:
--    - inseminated_qty explícita (sem inferir por touro/partida/inseminador/evento do lote)
--    - pregnancy_rate = prenhas / diagnosticadas * 100 (NULL quando diagnosticadas = 0)
--    - P4 losses de fonte única (input_losses apenas, sem soma duplicada com management_events)
DROP VIEW IF EXISTS public.lot_stats;
CREATE VIEW public.lot_stats
WITH (security_invoker = true) AS
SELECT
  l.id,
  l.code,
  l.farm_id,
  l.season_id,
  rs.name AS season_name,
  l.start_date,
  l.ia_planned_date,
  l.dg_planned_date,
  l.responsible_name,
  l.status,
  l.organization_id,
  p.name AS property_name,
  pr.name AS protocol_name,
  TRIM(BOTH FROM f.name) AS farm_name,
  COUNT(la.id) AS worked_qty,
  COUNT(la.id) FILTER (
    WHERE la.ia_executed_at IS NOT NULL
       OR la.cycle_state IN ('inseminada', 'prenha', 'vazia_liberada', 'encerrada')
  ) AS inseminated_qty,
  COUNT(la.id) FILTER (
    WHERE la.pregnancy_status IN ('prenha', 'vazia')
  ) AS diagnosed_qty,
  COUNT(la.id) FILTER (
    WHERE la.pregnancy_status = 'prenha'
  ) AS pregnancies,
  COUNT(la.id) FILTER (
    WHERE la.pregnancy_status = 'vazia'
  ) AS empty_count,
  COUNT(la.id) FILTER (
    WHERE (la.ia_executed_at IS NOT NULL OR la.cycle_state = 'inseminada')
      AND (la.pregnancy_status IS NULL OR la.pregnancy_status = 'pendente')
  ) AS pending_dg,
  CASE
    WHEN COUNT(la.id) FILTER (WHERE la.pregnancy_status IN ('prenha', 'vazia')) > 0 THEN
      ROUND(
        (COUNT(la.id) FILTER (WHERE la.pregnancy_status = 'prenha'))::numeric
        / (COUNT(la.id) FILTER (WHERE la.pregnancy_status IN ('prenha', 'vazia')))::numeric
        * 100::numeric,
        2
      )
    ELSE NULL::numeric
  END AS pregnancy_rate,
  l.notes,
  COUNT(DISTINCT la.animal_id) AS unique_animals_qty,
  COALESCE(f.timezone, 'America/Cuiaba') AS farm_timezone,
  COALESCE(il_lot.loss_qty, 0::bigint) AS p4_losses_qty
FROM public.iatf_lots l
LEFT JOIN public.properties p ON l.property_id = p.id
LEFT JOIN public.protocols pr ON l.protocol_id = pr.id
LEFT JOIN public.farms f ON l.farm_id = f.id
LEFT JOIN public.reproductive_seasons rs ON l.season_id = rs.id
LEFT JOIN public.iatf_lot_animals la ON la.lot_id = l.id
LEFT JOIN (
  SELECT lot_id, SUM(quantity)::bigint AS loss_qty
  FROM public.input_losses
  WHERE input_type = 'Implante P4'
    AND lot_id IS NOT NULL
  GROUP BY lot_id
) il_lot ON il_lot.lot_id = l.id
GROUP BY
  l.id, l.farm_id, l.season_id, rs.name, p.name, pr.name, f.name, f.timezone, il_lot.loss_qty;

DROP VIEW IF EXISTS public.organization_metrics;
CREATE VIEW public.organization_metrics
WITH (security_invoker = true) AS
WITH lot_summary AS (
  SELECT
    l.organization_id,
    COUNT(DISTINCT l.id) FILTER (
      WHERE l.status IN ('em_andamento', 'planejado', 'ativo')
    ) AS active_lots,
    COUNT(DISTINCT la.animal_id) AS total_animals,
    COUNT(la.id) AS total_participations,
    COUNT(la.id) FILTER (
      WHERE la.ia_executed_at IS NOT NULL
         OR la.cycle_state IN ('inseminada', 'prenha', 'vazia_liberada', 'encerrada')
    ) AS total_inseminations,
    COUNT(la.id) FILTER (WHERE la.pregnancy_status = 'prenha') AS total_pregnancies,
    COUNT(la.id) FILTER (WHERE la.pregnancy_status = 'vazia') AS total_empty,
    COUNT(la.id) FILTER (WHERE la.pregnancy_status IN ('prenha', 'vazia')) AS total_diagnoses
  FROM public.iatf_lots l
  LEFT JOIN public.iatf_lot_animals la ON la.lot_id = l.id
  GROUP BY l.organization_id
),
losses_summary AS (
  SELECT
    il.organization_id,
    SUM(il.quantity)::bigint AS total_device_losses
  FROM public.input_losses il
  WHERE il.input_type = 'Implante P4'
  GROUP BY il.organization_id
)
SELECT
  ls.organization_id,
  ls.active_lots,
  ls.total_animals,
  ls.total_inseminations,
  ls.total_pregnancies,
  ls.total_empty,
  ls.total_diagnoses,
  COALESCE(los.total_device_losses, 0::bigint) AS total_device_losses,
  CASE
    WHEN ls.total_diagnoses > 0 THEN
      ROUND((ls.total_pregnancies::numeric / ls.total_diagnoses::numeric) * 100::numeric, 2)
    ELSE NULL::numeric
  END AS overall_pregnancy_rate,
  ls.total_participations
FROM lot_summary ls
LEFT JOIN losses_summary los ON los.organization_id = ls.organization_id;

REVOKE ALL ON public.lot_stats FROM PUBLIC, anon;
REVOKE ALL ON public.organization_metrics FROM PUBLIC, anon;
GRANT SELECT ON public.lot_stats TO authenticated;
GRANT SELECT ON public.organization_metrics TO authenticated;

-- 6. RPC compartilhada de métricas reprodutivas com escopo estrito e breakdowns
CREATE OR REPLACE FUNCTION public.fn_get_reproductive_metrics(
  p_organization_id UUID,
  p_farm_id UUID DEFAULT NULL,
  p_season_id UUID DEFAULT NULL,
  p_date_from DATE DEFAULT NULL,
  p_date_to DATE DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_uid UUID := auth.uid();
  v_unassigned_lots INT := 0;
  v_summary JSONB;
  v_by_lot JSONB;
  v_by_category JSONB;
  v_by_bull JSONB;
  v_by_inseminator JSONB;
  v_by_ecc_band JSONB;
  v_p4_losses BIGINT := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Autenticação obrigatória.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.organization_members om
    WHERE om.organization_id = p_organization_id
      AND om.user_id = v_uid
      AND om.status = 'active'
  ) THEN
    RAISE EXCEPTION 'Acesso negado à organização informada.';
  END IF;

  SELECT COUNT(*)::int INTO v_unassigned_lots
  FROM public.iatf_lots l
  WHERE l.organization_id = p_organization_id
    AND (p_farm_id IS NULL OR l.farm_id = p_farm_id)
    AND l.season_id IS NULL;

  SELECT COALESCE(SUM(il.quantity), 0)::bigint INTO v_p4_losses
  FROM public.input_losses il
  LEFT JOIN public.iatf_lots l ON l.id = il.lot_id
  WHERE il.organization_id = p_organization_id
    AND il.input_type = 'Implante P4'
    AND (p_farm_id IS NULL OR COALESCE(il.farm_id, l.farm_id) = p_farm_id)
    AND (p_season_id IS NULL OR COALESCE(il.season_id, l.season_id) = p_season_id)
    AND (p_date_from IS NULL OR il.loss_date >= p_date_from)
    AND (p_date_to IS NULL OR il.loss_date <= p_date_to);

  WITH scoped AS (
    SELECT
      la.id AS lot_animal_id,
      la.lot_id,
      la.animal_id,
      la.bull_id,
      COALESCE(NULLIF(BTRIM(b.name), ''), 'Não informado') AS bull_name,
      COALESCE(NULLIF(BTRIM(la.inseminator_name), ''), 'Não informado') AS inseminator_name,
      la.ecc_ia,
      la.ecc_dg,
      la.pregnancy_status,
      la.cycle_state,
      la.ia_executed_at,
      l.code AS lot_code,
      l.name AS lot_name,
      l.farm_id,
      TRIM(BOTH FROM f.name) AS farm_name,
      COALESCE(f.timezone, 'America/Cuiaba') AS farm_timezone,
      l.season_id,
      rs.name AS season_name,
      l.start_date,
      l.ia_planned_date,
      l.dg_planned_date,
      COALESCE(NULLIF(BTRIM(pr.name), ''), 'Não informado') AS protocol_name,
      p.name AS property_name,
      a.category_id,
      COALESCE(NULLIF(BTRIM(ac.name), ''), 'Não definida') AS category_name,
      (la.ia_executed_at IS NOT NULL OR la.cycle_state IN ('inseminada', 'prenha', 'vazia_liberada', 'encerrada')) AS is_inseminated,
      (la.pregnancy_status IN ('prenha', 'vazia')) AS is_diagnosed,
      (la.pregnancy_status = 'prenha') AS is_pregnant,
      (la.pregnancy_status = 'vazia') AS is_empty,
      ((la.ia_executed_at IS NOT NULL OR la.cycle_state = 'inseminada') AND (la.pregnancy_status IS NULL OR la.pregnancy_status = 'pendente')) AS is_pending_dg
    FROM public.iatf_lots l
    JOIN public.iatf_lot_animals la ON la.lot_id = l.id
    JOIN public.animals a ON a.id = la.animal_id
    LEFT JOIN public.farms f ON f.id = l.farm_id
    LEFT JOIN public.reproductive_seasons rs ON rs.id = l.season_id
    LEFT JOIN public.protocols pr ON pr.id = l.protocol_id
    LEFT JOIN public.properties p ON p.id = l.property_id
    LEFT JOIN public.animal_categories ac ON ac.id = a.category_id
    LEFT JOIN public.bulls b ON b.id = la.bull_id
    WHERE l.organization_id = p_organization_id
      AND (p_farm_id IS NULL OR l.farm_id = p_farm_id)
      AND (p_season_id IS NULL OR l.season_id = p_season_id)
      AND (p_date_from IS NULL OR COALESCE(la.ia_executed_at, l.ia_planned_date, l.start_date) >= p_date_from)
      AND (p_date_to IS NULL OR COALESCE(la.ia_executed_at, l.ia_planned_date, l.start_date) <= p_date_to)
  )
  SELECT
    jsonb_build_object(
      'unique_animals', COUNT(DISTINCT animal_id),
      'lot_participations', COUNT(*),
      'inseminated_qty', COUNT(*) FILTER (WHERE is_inseminated),
      'diagnosed_qty', COUNT(*) FILTER (WHERE is_diagnosed),
      'pregnant_qty', COUNT(*) FILTER (WHERE is_pregnant),
      'empty_qty', COUNT(*) FILTER (WHERE is_empty),
      'pending_dg', COUNT(*) FILTER (WHERE is_pending_dg),
      'pregnancy_rate', CASE
        WHEN COUNT(*) FILTER (WHERE is_diagnosed) > 0 THEN
          ROUND((COUNT(*) FILTER (WHERE is_pregnant))::numeric / (COUNT(*) FILTER (WHERE is_diagnosed))::numeric * 100::numeric, 2)
        ELSE NULL
      END,
      'avg_ecc_ia', CASE
        WHEN COUNT(ecc_ia) > 0 THEN ROUND(AVG(ecc_ia)::numeric, 2)
        ELSE NULL
      END,
      'ecc_ia_measured_count', COUNT(ecc_ia),
      'avg_ecc_dg', CASE
        WHEN COUNT(ecc_dg) > 0 THEN ROUND(AVG(ecc_dg)::numeric, 2)
        ELSE NULL
      END,
      'ecc_dg_measured_count', COUNT(ecc_dg),
      'p4_losses_qty', v_p4_losses,
      'p4_loss_rate', CASE
        WHEN COUNT(*) > 0 THEN ROUND(v_p4_losses::numeric / COUNT(*)::numeric * 100::numeric, 2)
        ELSE NULL
      END
    )
  INTO v_summary
  FROM scoped;

  WITH scoped AS (
    SELECT
      la.lot_id,
      la.animal_id,
      l.code AS lot_code,
      l.name AS lot_name,
      l.farm_id,
      TRIM(BOTH FROM f.name) AS farm_name,
      COALESCE(f.timezone, 'America/Cuiaba') AS farm_timezone,
      l.season_id,
      l.start_date,
      l.ia_planned_date,
      l.dg_planned_date,
      la.ecc_ia,
      la.ecc_dg,
      (la.ia_executed_at IS NOT NULL OR la.cycle_state IN ('inseminada', 'prenha', 'vazia_liberada', 'encerrada')) AS is_inseminated,
      (la.pregnancy_status IN ('prenha', 'vazia')) AS is_diagnosed,
      (la.pregnancy_status = 'prenha') AS is_pregnant,
      (la.pregnancy_status = 'vazia') AS is_empty,
      ((la.ia_executed_at IS NOT NULL OR la.cycle_state = 'inseminada') AND (la.pregnancy_status IS NULL OR la.pregnancy_status = 'pendente')) AS is_pending_dg
    FROM public.iatf_lots l
    LEFT JOIN public.iatf_lot_animals la ON la.lot_id = l.id
    LEFT JOIN public.farms f ON f.id = l.farm_id
    WHERE l.organization_id = p_organization_id
      AND (p_farm_id IS NULL OR l.farm_id = p_farm_id)
      AND (p_season_id IS NULL OR l.season_id = p_season_id)
      AND (p_date_from IS NULL OR COALESCE(la.ia_executed_at, l.ia_planned_date, l.start_date) >= p_date_from)
      AND (p_date_to IS NULL OR COALESCE(la.ia_executed_at, l.ia_planned_date, l.start_date) <= p_date_to)
  ),
  lot_losses AS (
    SELECT lot_id, SUM(quantity)::bigint AS loss_qty
    FROM public.input_losses
    WHERE organization_id = p_organization_id
      AND input_type = 'Implante P4'
      AND lot_id IS NOT NULL
    GROUP BY lot_id
  )
  SELECT COALESCE(jsonb_agg(row_obj ORDER BY row_obj->>'lot_code'), '[]'::jsonb)
  INTO v_by_lot
  FROM (
    SELECT jsonb_build_object(
      'lot_id', s.lot_id,
      'lot_code', s.lot_code,
      'lot_name', s.lot_name,
      'farm_id', s.farm_id,
      'farm_name', s.farm_name,
      'farm_timezone', s.farm_timezone,
      'season_id', s.season_id,
      'start_date', s.start_date,
      'ia_planned_date', s.ia_planned_date,
      'dg_planned_date', s.dg_planned_date,
      'unique_animals', COUNT(DISTINCT s.animal_id),
      'lot_participations', COUNT(s.animal_id),
      'inseminated_qty', COUNT(*) FILTER (WHERE s.is_inseminated),
      'diagnosed_qty', COUNT(*) FILTER (WHERE s.is_diagnosed),
      'pregnant_qty', COUNT(*) FILTER (WHERE s.is_pregnant),
      'empty_qty', COUNT(*) FILTER (WHERE s.is_empty),
      'pending_dg', COUNT(*) FILTER (WHERE s.is_pending_dg),
      'pregnancy_rate', CASE
        WHEN COUNT(*) FILTER (WHERE s.is_diagnosed) > 0 THEN
          ROUND((COUNT(*) FILTER (WHERE s.is_pregnant))::numeric / (COUNT(*) FILTER (WHERE s.is_diagnosed))::numeric * 100::numeric, 2)
        ELSE NULL
      END,
      'avg_ecc_ia', CASE WHEN COUNT(s.ecc_ia) > 0 THEN ROUND(AVG(s.ecc_ia)::numeric, 2) ELSE NULL END,
      'ecc_ia_measured_count', COUNT(s.ecc_ia),
      'p4_losses_qty', COALESCE(ll.loss_qty, 0)
    ) AS row_obj
    FROM scoped s
    LEFT JOIN lot_losses ll ON ll.lot_id = s.lot_id
    GROUP BY s.lot_id, s.lot_code, s.lot_name, s.farm_id, s.farm_name, s.farm_timezone, s.season_id, s.start_date, s.ia_planned_date, s.dg_planned_date, ll.loss_qty
  ) t;

  WITH scoped AS (
    SELECT
      a.category_id,
      COALESCE(NULLIF(BTRIM(ac.name), ''), 'Não definida') AS category_name,
      la.lot_id,
      la.ecc_ia,
      (la.ia_executed_at IS NOT NULL OR la.cycle_state IN ('inseminada', 'prenha', 'vazia_liberada', 'encerrada')) AS is_inseminated,
      (la.pregnancy_status IN ('prenha', 'vazia')) AS is_diagnosed,
      (la.pregnancy_status = 'prenha') AS is_pregnant,
      (la.pregnancy_status = 'vazia') AS is_empty
    FROM public.iatf_lots l
    JOIN public.iatf_lot_animals la ON la.lot_id = l.id
    JOIN public.animals a ON a.id = la.animal_id
    LEFT JOIN public.animal_categories ac ON ac.id = a.category_id
    WHERE l.organization_id = p_organization_id
      AND (p_farm_id IS NULL OR l.farm_id = p_farm_id)
      AND (p_season_id IS NULL OR l.season_id = p_season_id)
      AND (p_date_from IS NULL OR COALESCE(la.ia_executed_at, l.ia_planned_date, l.start_date) >= p_date_from)
      AND (p_date_to IS NULL OR COALESCE(la.ia_executed_at, l.ia_planned_date, l.start_date) <= p_date_to)
  )
  SELECT COALESCE(jsonb_agg(row_obj ORDER BY row_obj->>'category_name'), '[]'::jsonb)
  INTO v_by_category
  FROM (
    SELECT jsonb_build_object(
      'category_id', category_id,
      'category_name', category_name,
      'lot_participations', COUNT(*),
      'inseminated_qty', COUNT(*) FILTER (WHERE is_inseminated),
      'diagnosed_qty', COUNT(*) FILTER (WHERE is_diagnosed),
      'pregnant_qty', COUNT(*) FILTER (WHERE is_pregnant),
      'empty_qty', COUNT(*) FILTER (WHERE is_empty),
      'pregnancy_rate', CASE
        WHEN COUNT(*) FILTER (WHERE is_diagnosed) > 0 THEN
          ROUND((COUNT(*) FILTER (WHERE is_pregnant))::numeric / (COUNT(*) FILTER (WHERE is_diagnosed))::numeric * 100::numeric, 2)
        ELSE NULL
      END,
      'avg_ecc_ia', CASE WHEN COUNT(ecc_ia) > 0 THEN ROUND(AVG(ecc_ia)::numeric, 2) ELSE NULL END,
      'ecc_ia_measured_count', COUNT(ecc_ia),
      'lots_count', COUNT(DISTINCT lot_id)
    ) AS row_obj
    FROM scoped
    GROUP BY category_id, category_name
  ) t;

  WITH scoped AS (
    SELECT
      la.bull_id,
      COALESCE(NULLIF(BTRIM(b.name), ''), 'Não informado') AS bull_name,
      (la.ia_executed_at IS NOT NULL OR la.cycle_state IN ('inseminada', 'prenha', 'vazia_liberada', 'encerrada')) AS is_inseminated,
      (la.pregnancy_status IN ('prenha', 'vazia')) AS is_diagnosed,
      (la.pregnancy_status = 'prenha') AS is_pregnant,
      (la.pregnancy_status = 'vazia') AS is_empty
    FROM public.iatf_lots l
    JOIN public.iatf_lot_animals la ON la.lot_id = l.id
    LEFT JOIN public.bulls b ON b.id = la.bull_id
    WHERE l.organization_id = p_organization_id
      AND (p_farm_id IS NULL OR l.farm_id = p_farm_id)
      AND (p_season_id IS NULL OR l.season_id = p_season_id)
      AND (p_date_from IS NULL OR COALESCE(la.ia_executed_at, l.ia_planned_date, l.start_date) >= p_date_from)
      AND (p_date_to IS NULL OR COALESCE(la.ia_executed_at, l.ia_planned_date, l.start_date) <= p_date_to)
  )
  SELECT COALESCE(jsonb_agg(row_obj ORDER BY row_obj->>'bull_name'), '[]'::jsonb)
  INTO v_by_bull
  FROM (
    SELECT jsonb_build_object(
      'bull_id', bull_id,
      'bull_name', bull_name,
      'lot_participations', COUNT(*),
      'inseminated_qty', COUNT(*) FILTER (WHERE is_inseminated),
      'diagnosed_qty', COUNT(*) FILTER (WHERE is_diagnosed),
      'pregnant_qty', COUNT(*) FILTER (WHERE is_pregnant),
      'empty_qty', COUNT(*) FILTER (WHERE is_empty),
      'pregnancy_rate', CASE
        WHEN COUNT(*) FILTER (WHERE is_diagnosed) > 0 THEN
          ROUND((COUNT(*) FILTER (WHERE is_pregnant))::numeric / (COUNT(*) FILTER (WHERE is_diagnosed))::numeric * 100::numeric, 2)
        ELSE NULL
      END
    ) AS row_obj
    FROM scoped
    GROUP BY bull_id, bull_name
  ) t;

  WITH scoped AS (
    SELECT
      COALESCE(NULLIF(BTRIM(la.inseminator_name), ''), 'Não informado') AS inseminator_name,
      (la.ia_executed_at IS NOT NULL OR la.cycle_state IN ('inseminada', 'prenha', 'vazia_liberada', 'encerrada')) AS is_inseminated,
      (la.pregnancy_status IN ('prenha', 'vazia')) AS is_diagnosed,
      (la.pregnancy_status = 'prenha') AS is_pregnant,
      (la.pregnancy_status = 'vazia') AS is_empty
    FROM public.iatf_lots l
    JOIN public.iatf_lot_animals la ON la.lot_id = l.id
    WHERE l.organization_id = p_organization_id
      AND (p_farm_id IS NULL OR l.farm_id = p_farm_id)
      AND (p_season_id IS NULL OR l.season_id = p_season_id)
      AND (p_date_from IS NULL OR COALESCE(la.ia_executed_at, l.ia_planned_date, l.start_date) >= p_date_from)
      AND (p_date_to IS NULL OR COALESCE(la.ia_executed_at, l.ia_planned_date, l.start_date) <= p_date_to)
  )
  SELECT COALESCE(jsonb_agg(row_obj ORDER BY row_obj->>'inseminator_name'), '[]'::jsonb)
  INTO v_by_inseminator
  FROM (
    SELECT jsonb_build_object(
      'inseminator_key', LOWER(inseminator_name),
      'inseminator_name', inseminator_name,
      'lot_participations', COUNT(*),
      'inseminated_qty', COUNT(*) FILTER (WHERE is_inseminated),
      'diagnosed_qty', COUNT(*) FILTER (WHERE is_diagnosed),
      'pregnant_qty', COUNT(*) FILTER (WHERE is_pregnant),
      'empty_qty', COUNT(*) FILTER (WHERE is_empty),
      'pregnancy_rate', CASE
        WHEN COUNT(*) FILTER (WHERE is_diagnosed) > 0 THEN
          ROUND((COUNT(*) FILTER (WHERE is_pregnant))::numeric / (COUNT(*) FILTER (WHERE is_diagnosed))::numeric * 100::numeric, 2)
        ELSE NULL
      END
    ) AS row_obj
    FROM scoped
    GROUP BY LOWER(inseminator_name), inseminator_name
  ) t;

  WITH scoped AS (
    SELECT
      CASE
        WHEN la.ecc_ia IS NULL THEN 'Não medido'
        WHEN la.ecc_ia < 2.5 THEN '< 2.5'
        WHEN la.ecc_ia <= 3.0 THEN '2.5 - 3.0'
        WHEN la.ecc_ia <= 3.5 THEN '3.0 - 3.5'
        ELSE '> 3.5'
      END AS ecc_band,
      CASE
        WHEN la.ecc_ia IS NULL THEN 5
        WHEN la.ecc_ia < 2.5 THEN 1
        WHEN la.ecc_ia <= 3.0 THEN 2
        WHEN la.ecc_ia <= 3.5 THEN 3
        ELSE 4
      END AS sort_order,
      (la.ia_executed_at IS NOT NULL OR la.cycle_state IN ('inseminada', 'prenha', 'vazia_liberada', 'encerrada')) AS is_inseminated,
      (la.pregnancy_status IN ('prenha', 'vazia')) AS is_diagnosed,
      (la.pregnancy_status = 'prenha') AS is_pregnant,
      (la.pregnancy_status = 'vazia') AS is_empty
    FROM public.iatf_lots l
    JOIN public.iatf_lot_animals la ON la.lot_id = l.id
    WHERE l.organization_id = p_organization_id
      AND (p_farm_id IS NULL OR l.farm_id = p_farm_id)
      AND (p_season_id IS NULL OR l.season_id = p_season_id)
      AND (p_date_from IS NULL OR COALESCE(la.ia_executed_at, l.ia_planned_date, l.start_date) >= p_date_from)
      AND (p_date_to IS NULL OR COALESCE(la.ia_executed_at, l.ia_planned_date, l.start_date) <= p_date_to)
  )
  SELECT COALESCE(jsonb_agg(row_obj ORDER BY sort_order), '[]'::jsonb)
  INTO v_by_ecc_band
  FROM (
    SELECT
      sort_order,
      jsonb_build_object(
        'ecc_band', ecc_band,
        'lot_participations', COUNT(*),
        'inseminated_qty', COUNT(*) FILTER (WHERE is_inseminated),
        'diagnosed_qty', COUNT(*) FILTER (WHERE is_diagnosed),
        'pregnant_qty', COUNT(*) FILTER (WHERE is_pregnant),
        'empty_qty', COUNT(*) FILTER (WHERE is_empty),
        'pregnancy_rate', CASE
          WHEN COUNT(*) FILTER (WHERE is_diagnosed) > 0 THEN
            ROUND((COUNT(*) FILTER (WHERE is_pregnant))::numeric / (COUNT(*) FILTER (WHERE is_diagnosed))::numeric * 100::numeric, 2)
          ELSE NULL
        END
      ) AS row_obj
    FROM scoped
    GROUP BY sort_order, ecc_band
  ) t;

  RETURN jsonb_build_object(
    'scope', jsonb_build_object(
      'organization_id', p_organization_id,
      'farm_id', p_farm_id,
      'season_id', p_season_id,
      'date_from', p_date_from,
      'date_to', p_date_to,
      'unassigned_season_lots_count', v_unassigned_lots
    ),
    'summary', v_summary,
    'by_lot', v_by_lot,
    'by_category', v_by_category,
    'by_bull', v_by_bull,
    'by_inseminator', v_by_inseminator,
    'by_ecc_band', v_by_ecc_band
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_get_reproductive_metrics(UUID, UUID, UUID, DATE, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_get_reproductive_metrics(UUID, UUID, UUID, DATE, DATE) TO authenticated;

-- 7. Auditoria de importações e RPCs transacionais/idempotentes
CREATE TABLE IF NOT EXISTS public.import_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  farm_id UUID NOT NULL REFERENCES public.farms(id) ON DELETE CASCADE,
  import_type VARCHAR(40) NOT NULL CHECK (import_type IN ('animals', 'semen')),
  import_key VARCHAR(200) NOT NULL,
  status VARCHAR(30) NOT NULL CHECK (status IN ('completed', 'partial', 'aborted')),
  total_rows INTEGER NOT NULL DEFAULT 0,
  inserted_count INTEGER NOT NULL DEFAULT 0,
  existing_count INTEGER NOT NULL DEFAULT 0,
  error_count INTEGER NOT NULL DEFAULT 0,
  result_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by_user_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (organization_id, farm_id, import_type, import_key)
);

ALTER TABLE public.import_batches ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "import_batches_select_org" ON public.import_batches;
CREATE POLICY "import_batches_select_org"
  ON public.import_batches
  FOR SELECT
  TO authenticated
  USING (organization_id IN (SELECT get_user_org_ids()));

REVOKE ALL ON public.import_batches FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER, REFERENCES ON public.import_batches FROM authenticated;
GRANT SELECT ON public.import_batches TO authenticated;

CREATE OR REPLACE FUNCTION public.fn_import_animals_batch(
  p_organization_id UUID,
  p_farm_id UUID,
  p_import_key TEXT,
  p_rows JSONB,
  p_atomic BOOLEAN DEFAULT TRUE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_uid UUID := auth.uid();
  v_role TEXT;
  v_farm_status TEXT;
  v_existing_batch public.import_batches%ROWTYPE;
  v_row JSONB;
  v_idx INT := 0;
  v_row_num INT;
  v_raw_tag TEXT;
  v_norm_tag TEXT;
  v_cat_name TEXT;
  v_breed_name TEXT;
  v_prop_name TEXT;
  v_notes TEXT;
  v_cat_id UUID;
  v_breed_id UUID;
  v_prop_id UUID;
  v_seen_tags TEXT[] := ARRAY[]::TEXT[];
  v_errors JSONB := '[]'::jsonb;
  v_inserted INT := 0;
  v_existing INT := 0;
  v_total INT := 0;
  v_result JSONB;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Autenticação obrigatória.';
  END IF;

  SELECT om.role INTO v_role
  FROM public.organization_members om
  WHERE om.organization_id = p_organization_id
    AND om.user_id = v_uid
    AND om.status = 'active';

  IF v_role IS NULL OR v_role NOT IN ('admin', 'veterinarian', 'operator') THEN
    RAISE EXCEPTION 'Permissão insuficiente para importar matrizes.';
  END IF;

  IF p_import_key IS NULL OR BTRIM(p_import_key) = '' THEN
    RAISE EXCEPTION 'Chave de idempotência (import_key) obrigatória.';
  END IF;

  SELECT f.status INTO v_farm_status
  FROM public.farms f
  WHERE f.id = p_farm_id
    AND f.organization_id = p_organization_id;

  IF v_farm_status IS NULL THEN
    RAISE EXCEPTION 'Fazenda não encontrada na organização informada.';
  END IF;

  IF v_farm_status = 'frozen' THEN
    RAISE EXCEPTION 'Fazenda congelada não permite importação.';
  END IF;

  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
    RAISE EXCEPTION 'Payload de linhas inválido (esperado array JSON).';
  END IF;

  v_total := jsonb_array_length(p_rows);
  IF v_total = 0 THEN
    RETURN jsonb_build_object(
      'success', false,
      'atomic_aborted', false,
      'idempotent_replay', false,
      'total_rows', 0,
      'inserted', 0,
      'existing', 0,
      'errors', jsonb_build_array(jsonb_build_object('row_number', 0, 'error', 'Nenhuma linha enviada.'))
    );
  END IF;

  IF v_total > 2000 THEN
    RAISE EXCEPTION 'Limite excedido: máximo de 2000 linhas por importação.';
  END IF;

  -- Idempotência por chave do lote de importação
  SELECT * INTO v_existing_batch
  FROM public.import_batches
  WHERE organization_id = p_organization_id
    AND farm_id = p_farm_id
    AND import_type = 'animals'
    AND import_key = BTRIM(p_import_key);

  IF FOUND THEN
    RETURN v_existing_batch.result_json || jsonb_build_object('idempotent_replay', true);
  END IF;

  -- Passagem 1: validação completa antes de qualquer escrita
  FOR v_row IN SELECT * FROM jsonb_array_elements(p_rows) LOOP
    v_idx := v_idx + 1;
    v_row_num := COALESCE((v_row->>'row_number')::int, v_idx);
    v_raw_tag := BTRIM(COALESCE(v_row->>'tag_number', ''));
    v_norm_tag := UPPER(v_raw_tag);

    IF v_raw_tag = '' THEN
      v_errors := v_errors || jsonb_build_array(jsonb_build_object('row_number', v_row_num, 'tag_number', v_raw_tag, 'error', 'Brinco obrigatório.'));
      CONTINUE;
    END IF;

    IF LENGTH(v_raw_tag) > 100 THEN
      v_errors := v_errors || jsonb_build_array(jsonb_build_object('row_number', v_row_num, 'tag_number', LEFT(v_raw_tag, 40), 'error', 'Brinco excede 100 caracteres.'));
      CONTINUE;
    END IF;

    IF v_norm_tag = ANY(v_seen_tags) THEN
      v_errors := v_errors || jsonb_build_array(jsonb_build_object('row_number', v_row_num, 'tag_number', v_raw_tag, 'error', 'Brinco duplicado dentro da planilha.'));
      CONTINUE;
    END IF;

    v_seen_tags := array_append(v_seen_tags, v_norm_tag);
  END LOOP;

  IF p_atomic AND jsonb_array_length(v_errors) > 0 THEN
    RETURN jsonb_build_object(
      'success', false,
      'atomic_aborted', true,
      'idempotent_replay', false,
      'total_rows', v_total,
      'inserted', 0,
      'existing', 0,
      'errors', v_errors
    );
  END IF;

  -- Passagem 2: gravação idempotente
  v_idx := 0;
  v_seen_tags := ARRAY[]::TEXT[];
  FOR v_row IN SELECT * FROM jsonb_array_elements(p_rows) LOOP
    v_idx := v_idx + 1;
    v_row_num := COALESCE((v_row->>'row_number')::int, v_idx);
    v_raw_tag := BTRIM(COALESCE(v_row->>'tag_number', ''));
    v_norm_tag := UPPER(v_raw_tag);

    IF v_raw_tag = '' OR LENGTH(v_raw_tag) > 100 OR v_norm_tag = ANY(v_seen_tags) THEN
      CONTINUE;
    END IF;
    v_seen_tags := array_append(v_seen_tags, v_norm_tag);

    IF EXISTS (
      SELECT 1 FROM public.animals a
      WHERE a.organization_id = p_organization_id
        AND a.farm_id = p_farm_id
        AND UPPER(BTRIM(a.tag_number)) = v_norm_tag
    ) THEN
      v_existing := v_existing + 1;
      CONTINUE;
    END IF;

    v_cat_id := NULL;
    v_breed_id := NULL;
    v_prop_id := NULL;
    v_cat_name := NULLIF(BTRIM(COALESCE(v_row->>'category_name', '')), '');
    v_breed_name := NULLIF(BTRIM(COALESCE(v_row->>'breed_name', '')), '');
    v_prop_name := NULLIF(BTRIM(COALESCE(v_row->>'property_name', '')), '');
    v_notes := NULLIF(LEFT(BTRIM(COALESCE(v_row->>'notes', '')), 500), '');

    IF v_cat_name IS NOT NULL THEN
      SELECT id INTO v_cat_id FROM public.animal_categories
      WHERE organization_id = p_organization_id AND LOWER(BTRIM(name)) = LOWER(v_cat_name)
      LIMIT 1;
    END IF;

    IF v_breed_name IS NOT NULL THEN
      SELECT id INTO v_breed_id FROM public.breeds
      WHERE organization_id = p_organization_id AND LOWER(BTRIM(name)) = LOWER(v_breed_name)
      LIMIT 1;
    END IF;

    IF v_prop_name IS NOT NULL THEN
      SELECT id INTO v_prop_id FROM public.properties
      WHERE organization_id = p_organization_id AND farm_id = p_farm_id AND LOWER(BTRIM(name)) = LOWER(v_prop_name)
      LIMIT 1;
    END IF;

    INSERT INTO public.animals (
      organization_id, farm_id, property_id, tag_number, sex, breed_id, category_id,
      status, reproductive_status, notes
    ) VALUES (
      p_organization_id, p_farm_id, v_prop_id, v_norm_tag, 'F', v_breed_id, v_cat_id,
      'active', 'vazia', v_notes
    );
    v_inserted := v_inserted + 1;
  END LOOP;

  v_result := jsonb_build_object(
    'success', jsonb_array_length(v_errors) = 0,
    'atomic_aborted', false,
    'idempotent_replay', false,
    'total_rows', v_total,
    'inserted', v_inserted,
    'existing', v_existing,
    'errors', v_errors
  );

  INSERT INTO public.import_batches (
    organization_id, farm_id, import_type, import_key, status,
    total_rows, inserted_count, existing_count, error_count, result_json, created_by_user_id
  ) VALUES (
    p_organization_id, p_farm_id, 'animals', BTRIM(p_import_key),
    CASE WHEN jsonb_array_length(v_errors) = 0 THEN 'completed' ELSE 'partial' END,
    v_total, v_inserted, v_existing, jsonb_array_length(v_errors), v_result, v_uid
  );

  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_import_semen_batch(
  p_organization_id UUID,
  p_farm_id UUID,
  p_import_key TEXT,
  p_rows JSONB,
  p_atomic BOOLEAN DEFAULT TRUE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_uid UUID := auth.uid();
  v_role TEXT;
  v_farm_status TEXT;
  v_existing_batch public.import_batches%ROWTYPE;
  v_row JSONB;
  v_idx INT := 0;
  v_row_num INT;
  v_bull_name TEXT;
  v_batch_number TEXT;
  v_tank_number TEXT;
  v_canister_pos INT;
  v_quantity INT;
  v_sexing TEXT;
  v_client_name TEXT;
  v_bull_id UUID;
  v_material_id UUID;
  v_batch_id UUID;
  v_tank_id UUID;
  v_canister_id UUID;
  v_owner_client_id UUID;
  v_idem_key TEXT;
  v_errors JSONB := '[]'::jsonb;
  v_inserted INT := 0;
  v_existing INT := 0;
  v_total INT := 0;
  v_result JSONB;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Autenticação obrigatória.';
  END IF;

  SELECT om.role INTO v_role
  FROM public.organization_members om
  WHERE om.organization_id = p_organization_id
    AND om.user_id = v_uid
    AND om.status = 'active';

  IF v_role IS NULL OR v_role NOT IN ('admin', 'veterinarian', 'operator') THEN
    RAISE EXCEPTION 'Permissão insuficiente para importar sêmen.';
  END IF;

  IF p_import_key IS NULL OR BTRIM(p_import_key) = '' THEN
    RAISE EXCEPTION 'Chave de idempotência (import_key) obrigatória.';
  END IF;

  SELECT f.status INTO v_farm_status
  FROM public.farms f
  WHERE f.id = p_farm_id
    AND f.organization_id = p_organization_id;

  IF v_farm_status IS NULL THEN
    RAISE EXCEPTION 'Fazenda não encontrada na organização informada.';
  END IF;

  IF v_farm_status = 'frozen' THEN
    RAISE EXCEPTION 'Fazenda congelada não permite importação.';
  END IF;

  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
    RAISE EXCEPTION 'Payload de linhas inválido (esperado array JSON).';
  END IF;

  v_total := jsonb_array_length(p_rows);
  IF v_total = 0 THEN
    RETURN jsonb_build_object(
      'success', false,
      'atomic_aborted', false,
      'idempotent_replay', false,
      'total_rows', 0,
      'inserted', 0,
      'existing', 0,
      'errors', jsonb_build_array(jsonb_build_object('row_number', 0, 'error', 'Nenhuma linha enviada.'))
    );
  END IF;

  IF v_total > 2000 THEN
    RAISE EXCEPTION 'Limite excedido: máximo de 2000 linhas por importação.';
  END IF;

  SELECT * INTO v_existing_batch
  FROM public.import_batches
  WHERE organization_id = p_organization_id
    AND farm_id = p_farm_id
    AND import_type = 'semen'
    AND import_key = BTRIM(p_import_key);

  IF FOUND THEN
    RETURN v_existing_batch.result_json || jsonb_build_object('idempotent_replay', true);
  END IF;

  -- Passagem 1: validação completa
  FOR v_row IN SELECT * FROM jsonb_array_elements(p_rows) LOOP
    v_idx := v_idx + 1;
    v_row_num := COALESCE((v_row->>'row_number')::int, v_idx);
    v_bull_name := BTRIM(COALESCE(v_row->>'bull_name', ''));
    v_batch_number := BTRIM(COALESCE(v_row->>'batch_number', ''));
    v_tank_number := BTRIM(COALESCE(v_row->>'tank_number', ''));
    v_sexing := LOWER(BTRIM(COALESCE(NULLIF(v_row->>'sexing', ''), 'convencional')));

    BEGIN
      v_canister_pos := NULLIF(BTRIM(COALESCE(v_row->>'canister_position', '')), '')::int;
    EXCEPTION WHEN OTHERS THEN
      v_canister_pos := NULL;
    END;

    BEGIN
      v_quantity := NULLIF(BTRIM(COALESCE(v_row->>'quantity', '')), '')::int;
    EXCEPTION WHEN OTHERS THEN
      v_quantity := NULL;
    END;

    IF v_bull_name = '' THEN
      v_errors := v_errors || jsonb_build_array(jsonb_build_object('row_number', v_row_num, 'error', 'Nome do touro obrigatório.'));
    END IF;
    IF v_batch_number = '' THEN
      v_errors := v_errors || jsonb_build_array(jsonb_build_object('row_number', v_row_num, 'error', 'Número da partida obrigatório.'));
    END IF;
    IF v_tank_number = '' THEN
      v_errors := v_errors || jsonb_build_array(jsonb_build_object('row_number', v_row_num, 'error', 'Número do botijão obrigatório.'));
    END IF;
    IF v_canister_pos IS NULL OR v_canister_pos <= 0 THEN
      v_errors := v_errors || jsonb_build_array(jsonb_build_object('row_number', v_row_num, 'error', 'Posição da caneca inválida (> 0).'));
    END IF;
    IF v_quantity IS NULL OR v_quantity <= 0 THEN
      v_errors := v_errors || jsonb_build_array(jsonb_build_object('row_number', v_row_num, 'error', 'Quantidade deve ser inteiro positivo.'));
    END IF;
    IF v_sexing NOT IN ('convencional', 'sexado_femea', 'sexado_macho') THEN
      v_errors := v_errors || jsonb_build_array(jsonb_build_object('row_number', v_row_num, 'error', 'Sexagem inválida (use convencional, sexado_femea ou sexado_macho).'));
    END IF;

    IF v_tank_number <> '' AND v_canister_pos IS NOT NULL AND v_canister_pos > 0 THEN
      SELECT t.id INTO v_tank_id
      FROM public.semen_tanks t
      WHERE t.organization_id = p_organization_id
        AND t.farm_id = p_farm_id
        AND LOWER(BTRIM(t.number)) = LOWER(v_tank_number)
        AND t.deleted_at IS NULL
      LIMIT 1;
      IF v_tank_id IS NULL THEN
        v_errors := v_errors || jsonb_build_array(jsonb_build_object('row_number', v_row_num, 'error', 'Botijão não encontrado na fazenda: ' || v_tank_number));
      ELSE
        SELECT c.id INTO v_canister_id
        FROM public.semen_tank_canisters c
        WHERE c.tank_id = v_tank_id
          AND c.position_number = v_canister_pos
        LIMIT 1;
        IF v_canister_id IS NULL THEN
          v_errors := v_errors || jsonb_build_array(jsonb_build_object('row_number', v_row_num, 'error', 'Caneca não encontrada no botijão ' || v_tank_number || ': #' || v_canister_pos));
        END IF;
      END IF;
    END IF;
  END LOOP;

  IF p_atomic AND jsonb_array_length(v_errors) > 0 THEN
    RETURN jsonb_build_object(
      'success', false,
      'atomic_aborted', true,
      'idempotent_replay', false,
      'total_rows', v_total,
      'inserted', 0,
      'existing', 0,
      'errors', v_errors
    );
  END IF;

  -- Passagem 2: entrada idempotente no ledger genético
  v_idx := 0;
  FOR v_row IN SELECT * FROM jsonb_array_elements(p_rows) LOOP
    v_idx := v_idx + 1;
    v_row_num := COALESCE((v_row->>'row_number')::int, v_idx);
    v_bull_name := BTRIM(COALESCE(v_row->>'bull_name', ''));
    v_batch_number := BTRIM(COALESCE(v_row->>'batch_number', ''));
    v_tank_number := BTRIM(COALESCE(v_row->>'tank_number', ''));
    v_sexing := LOWER(BTRIM(COALESCE(NULLIF(v_row->>'sexing', ''), 'convencional')));
    v_client_name := NULLIF(BTRIM(COALESCE(v_row->>'owner_client_name', '')), '');

    BEGIN
      v_canister_pos := NULLIF(BTRIM(COALESCE(v_row->>'canister_position', '')), '')::int;
      v_quantity := NULLIF(BTRIM(COALESCE(v_row->>'quantity', '')), '')::int;
    EXCEPTION WHEN OTHERS THEN
      CONTINUE;
    END;

    IF v_bull_name = '' OR v_batch_number = '' OR v_tank_number = '' OR v_canister_pos IS NULL OR v_canister_pos <= 0 OR v_quantity IS NULL OR v_quantity <= 0 OR v_sexing NOT IN ('convencional', 'sexado_femea', 'sexado_macho') THEN
      CONTINUE;
    END IF;

    SELECT t.id INTO v_tank_id
    FROM public.semen_tanks t
    WHERE t.organization_id = p_organization_id
      AND t.farm_id = p_farm_id
      AND LOWER(BTRIM(t.number)) = LOWER(v_tank_number)
      AND t.deleted_at IS NULL
    LIMIT 1;

    IF v_tank_id IS NULL THEN
      CONTINUE;
    END IF;

    SELECT c.id INTO v_canister_id
    FROM public.semen_tank_canisters c
    WHERE c.tank_id = v_tank_id
      AND c.position_number = v_canister_pos
    LIMIT 1;

    IF v_canister_id IS NULL THEN
      CONTINUE;
    END IF;

    v_idem_key := BTRIM(p_import_key) || ':' || v_idx::text;
    IF EXISTS (
      SELECT 1 FROM public.genetic_inventory_movements m
      WHERE m.organization_id = p_organization_id
        AND m.idempotency_key = v_idem_key
    ) THEN
      v_existing := v_existing + 1;
      CONTINUE;
    END IF;

    SELECT id INTO v_bull_id FROM public.bulls
    WHERE organization_id = p_organization_id AND LOWER(BTRIM(name)) = LOWER(v_bull_name)
    LIMIT 1;
    IF v_bull_id IS NULL THEN
      INSERT INTO public.bulls (organization_id, name, status)
      VALUES (p_organization_id, v_bull_name, 'active')
      RETURNING id INTO v_bull_id;
    END IF;

    SELECT id INTO v_material_id FROM public.genetic_materials
    WHERE organization_id = p_organization_id
      AND farm_id = p_farm_id
      AND type = 'SEMEN'
      AND sire_id = v_bull_id
      AND sexing = v_sexing
    LIMIT 1;
    IF v_material_id IS NULL THEN
      INSERT INTO public.genetic_materials (organization_id, farm_id, type, sire_id, sexing, package_type, cryopreservation, active)
      VALUES (p_organization_id, p_farm_id, 'SEMEN', v_bull_id, v_sexing, 'palheta_025', 'nao_aplicavel', true)
      RETURNING id INTO v_material_id;
    END IF;

    SELECT id INTO v_batch_id FROM public.genetic_material_batches
    WHERE organization_id = p_organization_id
      AND farm_id = p_farm_id
      AND material_id = v_material_id
      AND UPPER(BTRIM(batch_number)) = UPPER(v_batch_number)
    LIMIT 1;
    IF v_batch_id IS NULL THEN
      INSERT INTO public.genetic_material_batches (organization_id, farm_id, material_id, batch_number, active)
      VALUES (p_organization_id, p_farm_id, v_material_id, v_batch_number, true)
      RETURNING id INTO v_batch_id;
    END IF;

    v_owner_client_id := NULL;
    IF v_client_name IS NOT NULL THEN
      SELECT id INTO v_owner_client_id FROM public.genetic_clients
      WHERE organization_id = p_organization_id AND farm_id = p_farm_id AND LOWER(BTRIM(name)) = LOWER(v_client_name)
      LIMIT 1;
      IF v_owner_client_id IS NULL THEN
        INSERT INTO public.genetic_clients (organization_id, farm_id, name, active)
        VALUES (p_organization_id, p_farm_id, v_client_name, true)
        RETURNING id INTO v_owner_client_id;
      END IF;
    END IF;

    PERFORM public.fn_process_genetic_inbound(
      p_organization_id,
      p_farm_id,
      v_batch_id,
      'SEMEN',
      v_tank_id,
      v_canister_id,
      v_owner_client_id,
      v_quantity,
      'Importação de planilha (' || LEFT(BTRIM(p_import_key), 60) || ')',
      NULLIF(LEFT(BTRIM(COALESCE(v_row->>'notes', '')), 500), ''),
      v_uid::text,
      now(),
      v_idem_key
    );
    v_inserted := v_inserted + 1;
  END LOOP;

  v_result := jsonb_build_object(
    'success', jsonb_array_length(v_errors) = 0,
    'atomic_aborted', false,
    'idempotent_replay', false,
    'total_rows', v_total,
    'inserted', v_inserted,
    'existing', v_existing,
    'errors', v_errors
  );

  INSERT INTO public.import_batches (
    organization_id, farm_id, import_type, import_key, status,
    total_rows, inserted_count, existing_count, error_count, result_json, created_by_user_id
  ) VALUES (
    p_organization_id, p_farm_id, 'semen', BTRIM(p_import_key),
    CASE WHEN jsonb_array_length(v_errors) = 0 THEN 'completed' ELSE 'partial' END,
    v_total, v_inserted, v_existing, jsonb_array_length(v_errors), v_result, v_uid
  );

  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_import_animals_batch(UUID, UUID, TEXT, JSONB, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_import_animals_batch(UUID, UUID, TEXT, JSONB, BOOLEAN) TO authenticated;
REVOKE ALL ON FUNCTION public.fn_import_semen_batch(UUID, UUID, TEXT, JSONB, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_import_semen_batch(UUID, UUID, TEXT, JSONB, BOOLEAN) TO authenticated;
