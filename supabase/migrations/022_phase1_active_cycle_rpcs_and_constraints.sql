-- ============================================================================
-- MIGRATION 022: FASE 1 — MATRIZ, LOTE E CICLO ATIVO ÚNICO
-- ============================================================================
-- Regras:
--   - NÃO usa UNIQUE(animal_id). Usa índice único parcial apenas para ciclos ativos.
--   - NÃO apaga nem escolhe vencedor em conflitos históricos: envia para cycle_conflict_queue.
--   - Impõe invariantes no servidor via constraints, triggers e RPCs transacionais com FOR UPDATE.
--   - Transferência entre lotes NÃO criada (sem caso de negócio aprovado).

-- 1. Colunas estruturais
ALTER TABLE public.iatf_lots
  ADD COLUMN IF NOT EXISTS parent_lot_id UUID REFERENCES public.iatf_lots(id) ON DELETE SET NULL;

ALTER TABLE public.iatf_lot_animals
  ADD COLUMN IF NOT EXISTS cycle_state VARCHAR(30) NOT NULL DEFAULT 'em_protocolo',
  ADD COLUMN IF NOT EXISTS is_active_cycle BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS resynced_to_lot_id UUID REFERENCES public.iatf_lots(id) ON DELETE SET NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_iatf_lot_animals_cycle_state'
      AND conrelid = 'public.iatf_lot_animals'::regclass
  ) THEN
    ALTER TABLE public.iatf_lot_animals
      ADD CONSTRAINT chk_iatf_lot_animals_cycle_state
      CHECK (cycle_state IN ('em_protocolo', 'inseminada', 'prenha', 'vazia_liberada', 'encerrada', 'descarte'));
  END IF;
END $$;

-- 2. Normalização imutável de brinco (ABC1 == abc1 == '  abc1  ')
CREATE OR REPLACE FUNCTION public.normalize_tag_number(p_tag TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT upper(regexp_replace(btrim(COALESCE(p_tag, '')), '\s+', ' ', 'g'));
$$;

-- 3. Backfill seguro de cycle_state e is_active_cycle (sem apagar ou escolher vencedor)
UPDATE public.iatf_lot_animals la
SET
  cycle_state = CASE
    WHEN lower(COALESCE(la.pregnancy_status, 'pendente')) = 'prenha' THEN 'prenha'
    WHEN lower(COALESCE(la.pregnancy_status, 'pendente')) = 'vazia' THEN 'vazia_liberada'
    WHEN la.bull_id IS NOT NULL AND la.semen_batch_id IS NOT NULL THEN 'inseminada'
    ELSE 'em_protocolo'
  END,
  is_active_cycle = CASE
    WHEN lower(COALESCE(la.pregnancy_status, 'pendente')) = 'vazia' THEN false
    ELSE true
  END;

-- 4. Fila de conflitos históricos (decisão humana, nunca escolhe vencedor automaticamente)
CREATE TABLE IF NOT EXISTS public.cycle_conflict_queue (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  animal_id UUID NOT NULL REFERENCES public.animals(id) ON DELETE CASCADE,
  conflict_type VARCHAR(40) NOT NULL CHECK (conflict_type IN ('prenha_e_pendente', 'multiplas_prenhas', 'multiplos_pendentes')),
  conflicting_lot_animal_ids UUID[] NOT NULL,
  conflicting_lot_codes TEXT[] NOT NULL,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  status VARCHAR(20) NOT NULL DEFAULT 'pending_human' CHECK (status IN ('pending_human', 'resolved', 'ignored')),
  detected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ,
  resolved_by UUID
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_cycle_conflict_queue_pending
  ON public.cycle_conflict_queue (animal_id, conflict_type)
  WHERE status = 'pending_human';

ALTER TABLE public.cycle_conflict_queue ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.cycle_conflict_queue FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.cycle_conflict_queue TO authenticated;

DROP POLICY IF EXISTS cycle_conflict_queue_select_admin_vet ON public.cycle_conflict_queue;
CREATE POLICY cycle_conflict_queue_select_admin_vet ON public.cycle_conflict_queue
  FOR SELECT TO authenticated
  USING (public.has_org_role(organization_id, ARRAY['admin', 'veterinarian']));

CREATE OR REPLACE FUNCTION public.fn_scan_cycle_conflicts(p_org_id UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_rec RECORD;
  v_inserted INT := 0;
  v_conflict_type VARCHAR(40);
  v_conflicts JSONB := '[]'::jsonb;
BEGIN
  IF p_org_id IS NOT NULL AND auth.uid() IS NOT NULL AND NOT public.has_org_role(p_org_id, ARRAY['admin', 'veterinarian']) THEN
    RAISE EXCEPTION 'Permissão insuficiente para escanear conflitos desta organização.';
  END IF;

  FOR v_rec IN
    SELECT
      a.organization_id,
      la.animal_id,
      a.tag_number,
      array_agg(la.id ORDER BY la.created_at) AS la_ids,
      array_agg(l.code ORDER BY la.created_at) AS lot_codes,
      count(*) FILTER (WHERE la.cycle_state = 'prenha') AS prenha_cnt,
      count(*) FILTER (WHERE la.cycle_state IN ('em_protocolo', 'inseminada')) AS pending_cnt,
      count(*) AS active_cnt
    FROM public.iatf_lot_animals la
    JOIN public.iatf_lots l ON l.id = la.lot_id
    JOIN public.animals a ON a.id = la.animal_id
    WHERE la.is_active_cycle = true
      AND (p_org_id IS NULL OR a.organization_id = p_org_id)
    GROUP BY a.organization_id, la.animal_id, a.tag_number
    HAVING count(*) > 1
  LOOP
    IF v_rec.prenha_cnt > 1 THEN
      v_conflict_type := 'multiplas_prenhas';
    ELSIF v_rec.prenha_cnt >= 1 AND v_rec.pending_cnt >= 1 THEN
      v_conflict_type := 'prenha_e_pendente';
    ELSE
      v_conflict_type := 'multiplos_pendentes';
    END IF;

    INSERT INTO public.cycle_conflict_queue (
      organization_id, animal_id, conflict_type, conflicting_lot_animal_ids, conflicting_lot_codes, details
    ) VALUES (
      v_rec.organization_id,
      v_rec.animal_id,
      v_conflict_type,
      v_rec.la_ids,
      v_rec.lot_codes,
      jsonb_build_object(
        'tag_number', v_rec.tag_number,
        'active_count', v_rec.active_cnt,
        'prenha_count', v_rec.prenha_cnt,
        'pending_count', v_rec.pending_cnt
      )
    )
    ON CONFLICT (animal_id, conflict_type) WHERE status = 'pending_human'
    DO UPDATE SET
      conflicting_lot_animal_ids = EXCLUDED.conflicting_lot_animal_ids,
      conflicting_lot_codes = EXCLUDED.conflicting_lot_codes,
      details = EXCLUDED.details,
      detected_at = NOW();

    v_inserted := v_inserted + 1;
    v_conflicts := v_conflicts || jsonb_build_object(
      'animal_id', v_rec.animal_id,
      'tag_number', v_rec.tag_number,
      'conflict_type', v_conflict_type,
      'lot_codes', v_rec.lot_codes
    );
  END LOOP;

  RETURN jsonb_build_object('conflict_count', v_inserted, 'conflicts', v_conflicts);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_scan_cycle_conflicts(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_scan_cycle_conflicts(UUID) TO authenticated, service_role;

-- Executar scan antes do índice único parcial (nunca escolhe vencedor automaticamente)
DO $$
DECLARE
  v_scan JSONB;
  v_cnt INT;
BEGIN
  v_scan := public.fn_scan_cycle_conflicts(NULL);
  v_cnt := COALESCE((v_scan->>'conflict_count')::int, 0);
  IF v_cnt = 0 THEN
    CREATE UNIQUE INDEX IF NOT EXISTS uq_iatf_lot_animals_one_active_cycle
      ON public.iatf_lot_animals (animal_id)
      WHERE is_active_cycle = true;
  ELSE
    RAISE NOTICE 'Foram detectados % conflitos históricos; enfileirados em cycle_conflict_queue. Índice parcial uq_iatf_lot_animals_one_active_cycle adiado até saneamento humano.', v_cnt;
  END IF;
END $$;

-- 5. Índices únicos de código de lote e brinco normalizado
CREATE UNIQUE INDEX IF NOT EXISTS uq_iatf_lots_org_farm_season_code_norm
  ON public.iatf_lots (organization_id, farm_id, season_id, lower(btrim(code)));

CREATE UNIQUE INDEX IF NOT EXISTS uq_animals_org_farm_tag_norm
  ON public.animals (organization_id, farm_id, public.normalize_tag_number(tag_number));

-- 6. Derivação única do status global da matriz + proteção contra DG de lote antigo
CREATE OR REPLACE FUNCTION public.fn_recompute_animal_reproductive_status(p_animal_id UUID)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_cycle_state TEXT;
  v_new_status TEXT;
BEGIN
  IF p_animal_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT la.cycle_state INTO v_cycle_state
  FROM public.iatf_lot_animals la
  LEFT JOIN public.iatf_lots l ON l.id = la.lot_id
  WHERE la.animal_id = p_animal_id
  ORDER BY
    la.is_active_cycle DESC,
    COALESCE(l.start_date, la.created_at::date) DESC,
    la.created_at DESC
  LIMIT 1;

  v_new_status := CASE
    WHEN v_cycle_state = 'prenha' THEN 'prenha'
    WHEN v_cycle_state = 'inseminada' THEN 'inseminada'
    WHEN v_cycle_state = 'em_protocolo' THEN 'em_protocolo'
    ELSE 'vazia'
  END;

  -- Só altera se o animal existir e o status mudar (evita loop/writes desnecessários)
  UPDATE public.animals
  SET reproductive_status = v_new_status,
      updated_at = NOW()
  WHERE id = p_animal_id
    AND reproductive_status IS DISTINCT FROM v_new_status;

  RETURN v_new_status;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_recompute_animal_reproductive_status(UUID) FROM PUBLIC, anon, authenticated;

-- Trigger BEFORE: mantém cycle_state, is_active_cycle e expected_parturition_date consistentes
-- NÃO altera animals.reproductive_status diretamente (delegado ao trigger AFTER por ciclo vigente!)
CREATE OR REPLACE FUNCTION public.fn_calculate_expected_parturition()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
DECLARE
  v_ia_date DATE;
BEGIN
  IF NEW.pregnancy_status = 'prenha' THEN
    SELECT COALESCE(l.ia_planned_date, l.start_date + INTERVAL '11 days')
      INTO v_ia_date
    FROM public.iatf_lots l
    WHERE l.id = NEW.lot_id;
    IF v_ia_date IS NOT NULL THEN
      NEW.expected_parturition_date := v_ia_date + INTERVAL '295 days';
    END IF;
    NEW.cycle_state := 'prenha';
    NEW.is_active_cycle := true;
  ELSIF NEW.pregnancy_status = 'vazia' THEN
    NEW.expected_parturition_date := NULL;
    NEW.cycle_state := CASE WHEN NEW.cycle_state IN ('encerrada', 'descarte') THEN NEW.cycle_state ELSE 'vazia_liberada' END;
    NEW.is_active_cycle := false;
  ELSE
    -- Voltar DG para pendente/NULL limpa parto e recalcula estado conforme IA vinculada
    NEW.expected_parturition_date := NULL;
    IF NEW.cycle_state NOT IN ('encerrada', 'descarte') THEN
      IF NEW.bull_id IS NOT NULL AND NEW.semen_batch_id IS NOT NULL THEN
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
  BEFORE INSERT OR UPDATE OF pregnancy_status, bull_id, semen_batch_id
  ON public.iatf_lot_animals
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_calculate_expected_parturition();

CREATE OR REPLACE FUNCTION public.fn_trg_sync_animal_reproductive_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM public.fn_recompute_animal_reproductive_status(OLD.animal_id);
    RETURN OLD;
  END IF;
  PERFORM public.fn_recompute_animal_reproductive_status(NEW.animal_id);
  IF TG_OP = 'UPDATE' AND OLD.animal_id IS DISTINCT FROM NEW.animal_id THEN
    PERFORM public.fn_recompute_animal_reproductive_status(OLD.animal_id);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_animal_reproductive_status ON public.iatf_lot_animals;
CREATE TRIGGER trg_sync_animal_reproductive_status
  AFTER INSERT OR UPDATE OF pregnancy_status, cycle_state, is_active_cycle, bull_id, semen_batch_id OR DELETE
  ON public.iatf_lot_animals
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_trg_sync_animal_reproductive_status();

REVOKE EXECUTE ON FUNCTION public.fn_calculate_expected_parturition() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.fn_trg_sync_animal_reproductive_status() FROM PUBLIC, anon, authenticated;

-- 7. RPC transacional: adicionar matrizes existentes ao lote (com FOR UPDATE e retorno por item)
CREATE OR REPLACE FUNCTION public.fn_add_animals_to_lot(
  p_lot_id UUID,
  p_animal_ids UUID[]
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_lot RECORD;
  v_animal RECORD;
  v_active RECORD;
  v_aid UUID;
  v_items JSONB := '[]'::jsonb;
  v_inserted INT := 0;
  v_already INT := 0;
  v_conflict INT := 0;
  v_ineligible INT := 0;
  v_new_la_id UUID;
BEGIN
  IF p_animal_ids IS NULL OR array_length(p_animal_ids, 1) IS NULL THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'Nenhuma matriz informada.',
      'inserted_count', 0,
      'already_in_lot_count', 0,
      'conflict_count', 0,
      'ineligible_count', 0,
      'items', '[]'::jsonb
    );
  END IF;

  SELECT l.*, rs.status AS season_status
    INTO v_lot
  FROM public.iatf_lots l
  LEFT JOIN public.reproductive_seasons rs ON rs.id = l.season_id
  WHERE l.id = p_lot_id
  FOR SHARE OF l;

  IF v_lot.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Lote não encontrado.', 'items', '[]'::jsonb);
  END IF;

  IF NOT public.has_org_role(v_lot.organization_id, ARRAY['admin', 'veterinarian', 'operator']) THEN
    RAISE EXCEPTION 'Acesso negado ou permissão insuficiente para adicionar matrizes a este lote.';
  END IF;

  IF v_lot.status IN ('concluido', 'cancelado', 'encerrado') THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', format('Lote "%s" está com status "%s" e não aceita novas matrizes.', v_lot.code, v_lot.status),
      'items', '[]'::jsonb
    );
  END IF;

  IF v_lot.season_status = 'closed' THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'A estação reprodutiva deste lote está encerrada.',
      'items', '[]'::jsonb
    );
  END IF;

  -- Ordena UUIDs para evitar deadlock em chamadas concorrentes com conjuntos sobrepostos
  FOR v_aid IN
    SELECT DISTINCT x FROM unnest(p_animal_ids) AS x WHERE x IS NOT NULL ORDER BY x
  LOOP
    SELECT * INTO v_animal
    FROM public.animals
    WHERE id = v_aid
    FOR UPDATE;

    IF v_animal.id IS NULL THEN
      v_ineligible := v_ineligible + 1;
      v_items := v_items || jsonb_build_object('animal_id', v_aid, 'status', 'ineligible', 'reason', 'Matriz não encontrada.');
      CONTINUE;
    END IF;

    IF v_animal.organization_id <> v_lot.organization_id THEN
      v_ineligible := v_ineligible + 1;
      v_items := v_items || jsonb_build_object('animal_id', v_aid, 'status', 'ineligible', 'reason', 'Matriz pertence a outra organização.');
      CONTINUE;
    END IF;

    IF v_animal.farm_id <> v_lot.farm_id THEN
      v_ineligible := v_ineligible + 1;
      v_items := v_items || jsonb_build_object('animal_id', v_aid, 'tag_number', v_animal.tag_number, 'status', 'ineligible', 'reason', 'Matriz pertence a outra fazenda.');
      CONTINUE;
    END IF;

    IF v_animal.status <> 'active' THEN
      v_ineligible := v_ineligible + 1;
      v_items := v_items || jsonb_build_object('animal_id', v_aid, 'tag_number', v_animal.tag_number, 'status', 'ineligible', 'reason', format('Matriz com status "%s" (inativa/descarte).', v_animal.status));
      CONTINUE;
    END IF;

    IF EXISTS (SELECT 1 FROM public.iatf_lot_animals WHERE lot_id = p_lot_id AND animal_id = v_aid) THEN
      v_already := v_already + 1;
      v_items := v_items || jsonb_build_object('animal_id', v_aid, 'tag_number', v_animal.tag_number, 'status', 'already_in_lot', 'reason', format('Já estava no lote "%s".', v_lot.code));
      CONTINUE;
    END IF;

    -- Verifica ciclo ativo incompatível em outro lote
    SELECT la.id, la.cycle_state, la.pregnancy_status, l.id AS lot_id, l.code AS lot_code, l.status AS lot_status
      INTO v_active
    FROM public.iatf_lot_animals la
    JOIN public.iatf_lots l ON l.id = la.lot_id
    WHERE la.animal_id = v_aid
      AND la.is_active_cycle = true
    LIMIT 1;

    IF v_active.id IS NOT NULL THEN
      v_conflict := v_conflict + 1;
      v_items := v_items || jsonb_build_object(
        'animal_id', v_aid,
        'tag_number', v_animal.tag_number,
        'status', 'conflict',
        'conflict_lot_id', v_active.lot_id,
        'conflict_lot_code', v_active.lot_code,
        'conflict_lot_status', v_active.lot_status,
        'conflict_cycle_state', v_active.cycle_state,
        'reason', format('Já no Lote "%s" — %s (%s).', v_active.lot_code, v_active.cycle_state, v_active.lot_status)
      );
      CONTINUE;
    END IF;

    IF lower(COALESCE(v_animal.reproductive_status, 'vazia')) = 'prenha' THEN
      v_conflict := v_conflict + 1;
      v_items := v_items || jsonb_build_object(
        'animal_id', v_aid,
        'tag_number', v_animal.tag_number,
        'status', 'conflict',
        'conflict_cycle_state', 'prenha',
        'reason', 'Matriz está com status global "prenha" e não pode iniciar novo protocolo.'
      );
      CONTINUE;
    END IF;

    BEGIN
      INSERT INTO public.iatf_lot_animals (lot_id, animal_id, pregnancy_status, cycle_state, is_active_cycle)
      VALUES (p_lot_id, v_aid, 'pendente', 'em_protocolo', true)
      RETURNING id INTO v_new_la_id;

      v_inserted := v_inserted + 1;
      v_items := v_items || jsonb_build_object(
        'animal_id', v_aid,
        'tag_number', v_animal.tag_number,
        'lot_animal_id', v_new_la_id,
        'status', 'inserted'
      );
    EXCEPTION WHEN unique_violation THEN
      SELECT la.cycle_state, l.code AS lot_code, l.status AS lot_status
        INTO v_active
      FROM public.iatf_lot_animals la
      JOIN public.iatf_lots l ON l.id = la.lot_id
      WHERE la.animal_id = v_aid AND la.is_active_cycle = true
      LIMIT 1;

      v_conflict := v_conflict + 1;
      v_items := v_items || jsonb_build_object(
        'animal_id', v_aid,
        'tag_number', v_animal.tag_number,
        'status', 'conflict',
        'conflict_lot_code', v_active.lot_code,
        'conflict_cycle_state', v_active.cycle_state,
        'reason', format('Conflito concorrente: já no Lote "%s" — %s.', COALESCE(v_active.lot_code, 'desconhecido'), COALESCE(v_active.cycle_state, 'ativo'))
      );
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'success', v_inserted > 0,
    'partial', v_inserted > 0 AND (v_conflict > 0 OR v_ineligible > 0 OR v_already > 0),
    'inserted_count', v_inserted,
    'already_in_lot_count', v_already,
    'conflict_count', v_conflict,
    'ineligible_count', v_ineligible,
    'items', v_items
  );
END;
$$;

-- 8. RPC transacional: cadastrar e adicionar por brinco (normalização sem duplicar por caixa)
CREATE OR REPLACE FUNCTION public.fn_create_and_add_animal_to_lot(
  p_lot_id UUID,
  p_tag_number TEXT,
  p_property_id UUID DEFAULT NULL,
  p_rfid_number TEXT DEFAULT NULL,
  p_breed_id UUID DEFAULT NULL,
  p_category_id UUID DEFAULT NULL,
  p_birth_date DATE DEFAULT NULL,
  p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_lot RECORD;
  v_norm_tag TEXT;
  v_clean_tag TEXT;
  v_animal_id UUID;
  v_already_existed BOOLEAN := false;
  v_add_res JSONB;
  v_first_item JSONB;
BEGIN
  v_clean_tag := btrim(COALESCE(p_tag_number, ''));
  v_norm_tag := public.normalize_tag_number(v_clean_tag);
  IF v_norm_tag = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Número do brinco não pode ser vazio.');
  END IF;

  SELECT l.* INTO v_lot FROM public.iatf_lots l WHERE l.id = p_lot_id FOR SHARE;
  IF v_lot.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Lote não encontrado.');
  END IF;

  IF NOT public.has_org_role(v_lot.organization_id, ARRAY['admin', 'veterinarian', 'operator']) THEN
    RAISE EXCEPTION 'Acesso negado ou permissão insuficiente para cadastrar matriz neste lote.';
  END IF;

  SELECT id INTO v_animal_id
  FROM public.animals
  WHERE organization_id = v_lot.organization_id
    AND farm_id = v_lot.farm_id
    AND public.normalize_tag_number(tag_number) = v_norm_tag
  FOR UPDATE;

  IF v_animal_id IS NOT NULL THEN
    v_already_existed := true;
  ELSE
    INSERT INTO public.animals (
      organization_id, farm_id, property_id, tag_number, rfid_number,
      breed_id, category_id, birth_date, status, reproductive_status, notes
    ) VALUES (
      v_lot.organization_id, v_lot.farm_id, COALESCE(p_property_id, v_lot.property_id),
      v_norm_tag, NULLIF(btrim(COALESCE(p_rfid_number, '')), ''),
      p_breed_id, p_category_id, p_birth_date, 'active', 'vazia',
      NULLIF(btrim(COALESCE(p_notes, '')), '')
    ) RETURNING id INTO v_animal_id;
  END IF;

  v_add_res := public.fn_add_animals_to_lot(p_lot_id, ARRAY[v_animal_id]);
  v_first_item := COALESCE(v_add_res->'items'->0, '{}'::jsonb);

  IF COALESCE((v_add_res->>'inserted_count')::int, 0) = 1 AND NULLIF(btrim(COALESCE(p_notes, '')), '') IS NOT NULL THEN
    UPDATE public.iatf_lot_animals
    SET notes = btrim(p_notes), updated_at = NOW()
    WHERE lot_id = p_lot_id AND animal_id = v_animal_id;
  END IF;

  RETURN jsonb_build_object(
    'success', COALESCE((v_add_res->>'success')::boolean, false),
    'already_existed', v_already_existed,
    'animal_id', v_animal_id,
    'normalized_tag', v_norm_tag,
    'item_status', v_first_item->>'status',
    'error', CASE WHEN COALESCE((v_add_res->>'success')::boolean, false) THEN NULL ELSE COALESCE(v_first_item->>'reason', v_add_res->>'error') END,
    'details', v_add_res
  );
END;
$$;

-- 9. RPC transacional: criar lote de ressincronização (resync) a partir de lote pai
CREATE OR REPLACE FUNCTION public.fn_create_resync_lot(
  p_parent_lot_id UUID,
  p_code TEXT,
  p_property_id UUID,
  p_protocol_id UUID,
  p_start_date DATE,
  p_responsible_name TEXT,
  p_season_id UUID DEFAULT NULL,
  p_notes TEXT DEFAULT NULL,
  p_animal_ids UUID[] DEFAULT ARRAY[]::UUID[]
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_parent RECORD;
  v_season_id UUID;
  v_season_status TEXT;
  v_prop_farm_id UUID;
  v_clean_code TEXT;
  v_existing_lot_id UUID;
  v_new_lot_id UUID;
  v_ia_date DATE;
  v_dg_date DATE;
  v_step RECORD;
  v_aid UUID;
  v_parent_la RECORD;
  v_animal RECORD;
  v_items JSONB := '[]'::jsonb;
  v_inserted INT := 0;
  v_conflict INT := 0;
  v_ineligible INT := 0;
BEGIN
  IF p_animal_ids IS NULL OR array_length(p_animal_ids, 1) IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Nenhuma matriz informada para ressincronização.', 'items', '[]'::jsonb);
  END IF;

  v_clean_code := btrim(COALESCE(p_code, ''));
  IF v_clean_code = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Informe o código do lote de ressincronização.', 'items', '[]'::jsonb);
  END IF;

  SELECT * INTO v_parent FROM public.iatf_lots WHERE id = p_parent_lot_id FOR SHARE;
  IF v_parent.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Lote pai não encontrado.', 'items', '[]'::jsonb);
  END IF;

  IF NOT public.has_org_role(v_parent.organization_id, ARRAY['admin', 'veterinarian', 'operator']) THEN
    RAISE EXCEPTION 'Acesso negado ou permissão insuficiente para criar ressincronização.';
  END IF;

  SELECT farm_id INTO v_prop_farm_id FROM public.properties WHERE id = p_property_id AND organization_id = v_parent.organization_id;
  IF v_prop_farm_id IS NULL OR v_prop_farm_id <> v_parent.farm_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Retiro/propriedade inválido ou de outra fazenda.', 'items', '[]'::jsonb);
  END IF;

  v_season_id := COALESCE(p_season_id, v_parent.season_id);
  SELECT status INTO v_season_status FROM public.reproductive_seasons WHERE id = v_season_id AND organization_id = v_parent.organization_id;
  IF v_season_status IS NULL OR v_season_status = 'closed' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Estação reprodutiva inválida ou encerrada.', 'items', '[]'::jsonb);
  END IF;

  -- Idempotência / bloqueio de código duplicado no mesmo escopo (org, fazenda, estação)
  SELECT id INTO v_existing_lot_id
  FROM public.iatf_lots
  WHERE organization_id = v_parent.organization_id
    AND farm_id = v_parent.farm_id
    AND season_id = v_season_id
    AND lower(btrim(code)) = lower(v_clean_code);

  IF v_existing_lot_id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'success', false,
      'already_exists', true,
      'existing_lot_id', v_existing_lot_id,
      'error', format('Já existe um lote com o código "%s" nesta fazenda e estação.', v_clean_code),
      'items', '[]'::jsonb
    );
  END IF;

  -- Validar elegibilidade de cada matriz com FOR UPDATE antes de criar o lote
  SELECT p_start_date + day_offset INTO v_ia_date FROM public.protocol_steps WHERE protocol_id = p_protocol_id AND upper(code) = 'IA' ORDER BY step_order LIMIT 1;
  SELECT p_start_date + day_offset INTO v_dg_date FROM public.protocol_steps WHERE protocol_id = p_protocol_id AND upper(code) IN ('DG', 'DG1') ORDER BY step_order LIMIT 1;

  INSERT INTO public.iatf_lots (
    organization_id, season_id, farm_id, property_id, protocol_id, parent_lot_id,
    code, start_date, ia_planned_date, dg_planned_date, responsible_name, status, notes
  ) VALUES (
    v_parent.organization_id, v_season_id, v_parent.farm_id, p_property_id, p_protocol_id, p_parent_lot_id,
    v_clean_code, p_start_date, COALESCE(v_ia_date, p_start_date + 11), COALESCE(v_dg_date, p_start_date + 44),
    p_responsible_name, 'planejado',
    COALESCE(NULLIF(btrim(COALESCE(p_notes, '')), ''), format('Ressincronização gerada a partir do lote %s.', v_parent.code))
  ) RETURNING id INTO v_new_lot_id;

  FOR v_aid IN SELECT DISTINCT x FROM unnest(p_animal_ids) AS x WHERE x IS NOT NULL ORDER BY x LOOP
    SELECT * INTO v_animal FROM public.animals WHERE id = v_aid FOR UPDATE;
    IF v_animal.id IS NULL OR v_animal.organization_id <> v_parent.organization_id OR v_animal.farm_id <> v_parent.farm_id OR v_animal.status <> 'active' THEN
      v_ineligible := v_ineligible + 1;
      v_items := v_items || jsonb_build_object('animal_id', v_aid, 'status', 'ineligible', 'reason', 'Matriz inexistente, inativa ou de outra organização/fazenda.');
      CONTINUE;
    END IF;

    SELECT * INTO v_parent_la FROM public.iatf_lot_animals WHERE lot_id = p_parent_lot_id AND animal_id = v_aid FOR UPDATE;
    IF v_parent_la.id IS NULL THEN
      v_ineligible := v_ineligible + 1;
      v_items := v_items || jsonb_build_object('animal_id', v_aid, 'tag_number', v_animal.tag_number, 'status', 'ineligible', 'reason', format('Matriz não pertence ao lote pai "%s".', v_parent.code));
      CONTINUE;
    END IF;

    IF lower(COALESCE(v_parent_la.pregnancy_status, 'pendente')) <> 'vazia' OR v_parent_la.cycle_state <> 'vazia_liberada' THEN
      v_conflict := v_conflict + 1;
      v_items := v_items || jsonb_build_object('animal_id', v_aid, 'tag_number', v_animal.tag_number, 'status', 'conflict', 'reason', format('Matriz não está elegível para resync (DG atual: %s / ciclo: %s).', COALESCE(v_parent_la.pregnancy_status, 'pendente'), v_parent_la.cycle_state));
      CONTINUE;
    END IF;

    IF v_parent_la.resynced_to_lot_id IS NOT NULL THEN
      v_conflict := v_conflict + 1;
      v_items := v_items || jsonb_build_object('animal_id', v_aid, 'tag_number', v_animal.tag_number, 'status', 'conflict', 'reason', 'Matriz já foi ressincronizada a partir deste lote pai.');
      CONTINUE;
    END IF;

    BEGIN
      INSERT INTO public.iatf_lot_animals (lot_id, animal_id, pregnancy_status, cycle_state, is_active_cycle)
      VALUES (v_new_lot_id, v_aid, 'pendente', 'em_protocolo', true);

      UPDATE public.iatf_lot_animals
      SET resynced_to_lot_id = v_new_lot_id,
          cycle_state = 'encerrada',
          is_active_cycle = false,
          updated_at = NOW()
      WHERE id = v_parent_la.id;

      v_inserted := v_inserted + 1;
      v_items := v_items || jsonb_build_object('animal_id', v_aid, 'tag_number', v_animal.tag_number, 'status', 'inserted');
    EXCEPTION WHEN unique_violation THEN
      v_conflict := v_conflict + 1;
      v_items := v_items || jsonb_build_object('animal_id', v_aid, 'tag_number', v_animal.tag_number, 'status', 'conflict', 'reason', 'Matriz já possui outro ciclo ativo.');
    END;
  END LOOP;

  IF v_inserted = 0 THEN
    DELETE FROM public.iatf_lots WHERE id = v_new_lot_id;
    RETURN jsonb_build_object(
      'success', false,
      'error', 'Nenhuma matriz elegível para criar o lote de ressincronização.',
      'inserted_count', 0,
      'conflict_count', v_conflict,
      'ineligible_count', v_ineligible,
      'items', v_items
    );
  END IF;

  -- Gera eventos na agenda usando a coluna real 'title'
  IF EXISTS (SELECT 1 FROM public.protocol_steps WHERE protocol_id = p_protocol_id) THEN
    FOR v_step IN SELECT code, name, day_offset FROM public.protocol_steps WHERE protocol_id = p_protocol_id ORDER BY step_order LOOP
      INSERT INTO public.management_events (organization_id, farm_id, lot_id, step_code, title, planned_date, responsible_name, status, event_type)
      VALUES (v_parent.organization_id, v_parent.farm_id, v_new_lot_id, v_step.code, COALESCE(v_step.name, v_step.code), p_start_date + v_step.day_offset, p_responsible_name, 'pendente', 'lote');
    END LOOP;
  ELSE
    INSERT INTO public.management_events (organization_id, farm_id, lot_id, step_code, title, planned_date, responsible_name, status, event_type)
    VALUES
      (v_parent.organization_id, v_parent.farm_id, v_new_lot_id, 'D0', 'D0 - Início do Protocolo', p_start_date, p_responsible_name, 'pendente', 'lote'),
      (v_parent.organization_id, v_parent.farm_id, v_new_lot_id, 'D9', 'D9 - Retirada de Implante', p_start_date + 9, p_responsible_name, 'pendente', 'lote'),
      (v_parent.organization_id, v_parent.farm_id, v_new_lot_id, 'IA', 'IA - Inseminação Artificial', p_start_date + 11, p_responsible_name, 'pendente', 'lote'),
      (v_parent.organization_id, v_parent.farm_id, v_new_lot_id, 'DG', 'DG - Diagnóstico de Gestação', p_start_date + 44, p_responsible_name, 'pendente', 'lote');
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'partial', (v_conflict > 0 OR v_ineligible > 0),
    'lot_id', v_new_lot_id,
    'inserted_count', v_inserted,
    'conflict_count', v_conflict,
    'ineligible_count', v_ineligible,
    'items', v_items
  );
END;
$$;

-- 10. RPC transacional: remover vínculo ainda removível (bloqueia IA/DG/resync)
CREATE OR REPLACE FUNCTION public.fn_remove_animal_from_lot(p_lot_animal_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_la RECORD;
  v_org_id UUID;
  v_lot_code TEXT;
BEGIN
  SELECT la.*, l.organization_id, l.code AS lot_code
    INTO v_la
  FROM public.iatf_lot_animals la
  JOIN public.iatf_lots l ON l.id = la.lot_id
  WHERE la.id = p_lot_animal_id
  FOR UPDATE;

  IF v_la.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Vínculo não encontrado.');
  END IF;

  v_org_id := v_la.organization_id;
  v_lot_code := v_la.lot_code;

  IF NOT public.has_org_role(v_org_id, ARRAY['admin', 'veterinarian', 'operator']) THEN
    RAISE EXCEPTION 'Acesso negado ou permissão insuficiente para remover matriz do lote.';
  END IF;

  IF v_la.bull_id IS NOT NULL OR v_la.semen_batch_id IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Não é possível remover matriz já inseminada neste lote.');
  END IF;

  IF lower(COALESCE(v_la.pregnancy_status, 'pendente')) IN ('prenha', 'vazia') THEN
    RETURN jsonb_build_object('success', false, 'error', format('Não é possível remover matriz com diagnóstico (%s) já registrado no lote "%s".', v_la.pregnancy_status, v_lot_code));
  END IF;

  IF v_la.resynced_to_lot_id IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Não é possível remover vínculo já ressincronizado.');
  END IF;

  DELETE FROM public.iatf_lot_animals WHERE id = p_lot_animal_id;

  RETURN jsonb_build_object('success', true, 'animal_id', v_la.animal_id, 'lot_id', v_la.lot_id);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_add_animals_to_lot(UUID, UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_add_animals_to_lot(UUID, UUID[]) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.fn_create_and_add_animal_to_lot(UUID, TEXT, UUID, TEXT, UUID, UUID, DATE, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_create_and_add_animal_to_lot(UUID, TEXT, UUID, TEXT, UUID, UUID, DATE, TEXT) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.fn_create_resync_lot(UUID, TEXT, UUID, UUID, DATE, TEXT, UUID, TEXT, UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_create_resync_lot(UUID, TEXT, UUID, UUID, DATE, TEXT, UUID, TEXT, UUID[]) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.fn_remove_animal_from_lot(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_remove_animal_from_lot(UUID) TO authenticated, service_role;
