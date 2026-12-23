-- ============================================================================
-- MIGRATION 023: FASE 2 — SÊMEN COM FONTE ÚNICA, RESERVAS, TRÂNSITO E IA TRANSACIONAL
-- ============================================================================
-- Ambiente alvo: STAGING (jqdfurmccmshsilwldnh) — nunca aplicar em produção sem aprovação.
-- Preserva histórico: não apaga registros nem altera saldos históricos existentes.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. RESOLUÇÃO DA FAZENDA PRINCIPAL POR FLAG ÚNICA (NUNCA POR NOME)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_resolve_main_farm_id(p_organization_id UUID)
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT f.id
  FROM public.farms f
  WHERE f.organization_id = p_organization_id
    AND f.is_main_farm = true
  ORDER BY f.created_at ASC
  LIMIT 1;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_resolve_main_farm_id(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_resolve_main_farm_id(UUID) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_assert_main_farm_for_stock(p_organization_id UUID, p_farm_id UUID)
RETURNS VOID
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_main_farm_id UUID;
BEGIN
  IF p_farm_id IS NULL THEN
    RAISE EXCEPTION 'Fazenda obrigatória para operação de estoque genético.';
  END IF;

  v_main_farm_id := public.fn_resolve_main_farm_id(p_organization_id);
  IF v_main_farm_id IS NOT NULL AND p_farm_id <> v_main_farm_id THEN
    RAISE EXCEPTION 'Operação de estoque genético permitida apenas na fazenda principal da organização (ID: %).', v_main_farm_id;
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_assert_main_farm_for_stock(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_assert_main_farm_for_stock(UUID, UUID) TO authenticated, service_role;

-- Helper de coerência estrutural de posição e proprietário
CREATE OR REPLACE FUNCTION public.fn_assert_genetic_position_coherence(
  p_organization_id UUID,
  p_farm_id UUID,
  p_batch_id UUID,
  p_tank_id UUID,
  p_canister_id UUID,
  p_owner_client_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM public.genetic_material_batches b
    WHERE b.id = p_batch_id
      AND b.organization_id = p_organization_id
      AND b.farm_id = p_farm_id
      AND b.active = true
  ) THEN
    RAISE EXCEPTION 'Partida genética inválida, inativa ou pertencente a outra organização/fazenda.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.semen_tanks t
    WHERE t.id = p_tank_id
      AND t.organization_id = p_organization_id
      AND t.farm_id = p_farm_id
      AND t.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Botijão inválido, excluído ou pertencente a outra organização/fazenda.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.semen_tank_canisters c
    WHERE c.id = p_canister_id
      AND c.tank_id = p_tank_id
      AND c.organization_id = p_organization_id
      AND c.farm_id = p_farm_id
      AND c.active = true
  ) THEN
    RAISE EXCEPTION 'Caneca inválida ou não pertence ao botijão/fazenda informados.';
  END IF;

  IF p_owner_client_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM public.genetic_clients gc
    WHERE gc.id = p_owner_client_id
      AND gc.organization_id = p_organization_id
      AND gc.active = true
  ) THEN
    RAISE EXCEPTION 'Proprietário/cliente inválido, inativo ou pertence a outra organização.';
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_assert_genetic_position_coherence(UUID, UUID, UUID, UUID, UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_assert_genetic_position_coherence(UUID, UUID, UUID, UUID, UUID, UUID) TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 2. IDENTIDADE ÚNICA DE PARTIDA GENÉTICA
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.normalize_batch_number(p_batch TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT upper(regexp_replace(btrim(COALESCE(p_batch, '')), '\s+', ' ', 'g'));
$$;

-- Impede fragmentação de material SEMEN com mesmos atributos explícitos
CREATE UNIQUE INDEX IF NOT EXISTS uq_genetic_materials_semen_identity
  ON public.genetic_materials (organization_id, farm_id, type, sire_id, sexing, package_type, cryopreservation)
  WHERE type = 'SEMEN' AND active = true AND sire_id IS NOT NULL;

-- Impede fragmentação de partida com mesmos atributos explícitos e número normalizado
CREATE UNIQUE INDEX IF NOT EXISTS uq_genetic_material_batches_identity
  ON public.genetic_material_batches (
    organization_id,
    farm_id,
    material_id,
    public.normalize_batch_number(batch_number),
    COALESCE(center_id, '00000000-0000-0000-0000-000000000000'::uuid),
    COALESCE(upper(btrim(rack_code)), '')
  )
  WHERE active = true;

-- RPC para reutilizar ou criar material + partida sem fragmentação por texto solto
CREATE OR REPLACE FUNCTION public.fn_find_or_create_genetic_batch(
  p_organization_id UUID,
  p_farm_id UUID,
  p_material_type VARCHAR,
  p_batch_number VARCHAR,
  p_sire_id UUID DEFAULT NULL,
  p_donor_id UUID DEFAULT NULL,
  p_donor_name VARCHAR DEFAULT NULL,
  p_donor_rgd VARCHAR DEFAULT NULL,
  p_breed_id UUID DEFAULT NULL,
  p_sexing VARCHAR DEFAULT 'convencional',
  p_package_type VARCHAR DEFAULT 'palheta_025',
  p_cryopreservation VARCHAR DEFAULT 'nao_aplicavel',
  p_center_id UUID DEFAULT NULL,
  p_rack_code VARCHAR DEFAULT NULL,
  p_cost_per_unit NUMERIC DEFAULT 0,
  p_supplier_name VARCHAR DEFAULT NULL,
  p_manufactured_at DATE DEFAULT NULL,
  p_expires_at DATE DEFAULT NULL,
  p_material_code VARCHAR DEFAULT NULL,
  p_description TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_norm_batch TEXT;
  v_rack_norm TEXT;
  v_material_id UUID;
  v_batch_id UUID;
  v_breed_id UUID := p_breed_id;
  v_reused_material BOOLEAN := false;
  v_reused_batch BOOLEAN := false;
  v_sexing VARCHAR(30) := COALESCE(NULLIF(btrim(p_sexing), ''), 'convencional');
  v_package VARCHAR(50) := COALESCE(NULLIF(btrim(p_package_type), ''), 'palheta_025');
  v_cryo VARCHAR(30) := COALESCE(NULLIF(btrim(p_cryopreservation), ''), 'nao_aplicavel');
BEGIN
  IF NOT public.has_org_role(p_organization_id, ARRAY['admin', 'veterinarian', 'operator']) THEN
    RAISE EXCEPTION 'Acesso negado ou permissão insuficiente para cadastrar partida genética.';
  END IF;

  PERFORM public.assert_org_farm_access(p_organization_id, p_farm_id);
  PERFORM public.fn_assert_main_farm_for_stock(p_organization_id, p_farm_id);

  v_norm_batch := public.normalize_batch_number(p_batch_number);
  IF v_norm_batch = '' THEN
    RAISE EXCEPTION 'Número da partida/lote é obrigatório.';
  END IF;

  IF p_material_type NOT IN ('SEMEN', 'EMBRYO') THEN
    RAISE EXCEPTION 'Tipo de material inválido: %', p_material_type;
  END IF;

  IF p_material_type = 'SEMEN' AND p_sire_id IS NULL THEN
    RAISE EXCEPTION 'Touro (sire_id) é obrigatório para partida de sêmen.';
  END IF;

  IF p_sire_id IS NOT NULL THEN
    SELECT b.breed_id INTO v_breed_id
    FROM public.bulls b
    WHERE b.id = p_sire_id AND b.organization_id = p_organization_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Touro inválido ou pertence a outra organização.';
    END IF;
    v_breed_id := COALESCE(p_breed_id, v_breed_id);
  END IF;

  IF p_donor_id IS NOT NULL THEN
    SELECT a.breed_id INTO v_breed_id
    FROM public.animals a
    WHERE a.id = p_donor_id AND a.organization_id = p_organization_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Doadora inválida ou pertence a outra organização.';
    END IF;
    v_breed_id := COALESCE(p_breed_id, v_breed_id);
  END IF;

  IF p_center_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.genetic_centers gc WHERE gc.id = p_center_id AND gc.organization_id = p_organization_id
  ) THEN
    RAISE EXCEPTION 'Central genética inválida ou pertence a outra organização.';
  END IF;

  v_rack_norm := NULLIF(upper(btrim(COALESCE(p_rack_code, ''))), '');

  -- 1. Reutilizar ou criar genetic_materials
  IF p_material_type = 'SEMEN' AND p_sire_id IS NOT NULL THEN
    SELECT id INTO v_material_id
    FROM public.genetic_materials
    WHERE organization_id = p_organization_id
      AND farm_id = p_farm_id
      AND type = 'SEMEN'
      AND sire_id = p_sire_id
      AND sexing = v_sexing
      AND package_type = v_package
      AND cryopreservation = v_cryo
      AND active = true
    LIMIT 1;

    IF v_material_id IS NOT NULL THEN
      v_reused_material := true;
    ELSE
      INSERT INTO public.genetic_materials (
        organization_id, farm_id, type, sire_id, breed_id,
        sexing, package_type, cryopreservation, material_code, description, active
      ) VALUES (
        p_organization_id, p_farm_id, 'SEMEN', p_sire_id, v_breed_id,
        v_sexing, v_package, v_cryo, NULLIF(btrim(p_material_code), ''), p_description, true
      )
      ON CONFLICT (organization_id, farm_id, type, sire_id, sexing, package_type, cryopreservation)
        WHERE type = 'SEMEN' AND active = true AND sire_id IS NOT NULL
      DO NOTHING
      RETURNING id INTO v_material_id;

      IF v_material_id IS NULL THEN
        v_reused_material := true;
        SELECT id INTO v_material_id
        FROM public.genetic_materials
        WHERE organization_id = p_organization_id
          AND farm_id = p_farm_id
          AND type = 'SEMEN'
          AND sire_id = p_sire_id
          AND sexing = v_sexing
          AND package_type = v_package
          AND cryopreservation = v_cryo
          AND active = true
        LIMIT 1;
      END IF;
    END IF;
  ELSE
    INSERT INTO public.genetic_materials (
      organization_id, farm_id, type, sire_id, donor_id, donor_name, donor_rgd,
      breed_id, sexing, package_type, cryopreservation, material_code, description, active
    ) VALUES (
      p_organization_id, p_farm_id, p_material_type, p_sire_id, p_donor_id,
      NULLIF(btrim(p_donor_name), ''), NULLIF(btrim(p_donor_rgd), ''),
      v_breed_id, v_sexing, v_package, v_cryo, NULLIF(btrim(p_material_code), ''), p_description, true
    )
    RETURNING id INTO v_material_id;
  END IF;

  -- 2. Reutilizar ou criar genetic_material_batches
  SELECT id INTO v_batch_id
  FROM public.genetic_material_batches
  WHERE organization_id = p_organization_id
    AND farm_id = p_farm_id
    AND material_id = v_material_id
    AND public.normalize_batch_number(batch_number) = v_norm_batch
    AND COALESCE(center_id, '00000000-0000-0000-0000-000000000000'::uuid) = COALESCE(p_center_id, '00000000-0000-0000-0000-000000000000'::uuid)
    AND COALESCE(upper(btrim(rack_code)), '') = COALESCE(v_rack_norm, '')
    AND active = true
  LIMIT 1;

  IF v_batch_id IS NOT NULL THEN
    v_reused_batch := true;
  ELSE
    INSERT INTO public.genetic_material_batches (
      organization_id, farm_id, material_id, center_id, batch_number,
      rack_code, cost_per_unit, supplier_name, manufactured_at, expires_at, active
    ) VALUES (
      p_organization_id, p_farm_id, v_material_id, p_center_id, v_norm_batch,
      v_rack_norm, COALESCE(p_cost_per_unit, 0), NULLIF(btrim(p_supplier_name), ''),
      p_manufactured_at, p_expires_at, true
    )
    ON CONFLICT (
      organization_id,
      farm_id,
      material_id,
      public.normalize_batch_number(batch_number),
      COALESCE(center_id, '00000000-0000-0000-0000-000000000000'::uuid),
      COALESCE(upper(btrim(rack_code)), '')
    ) WHERE active = true
    DO NOTHING
    RETURNING id INTO v_batch_id;

    IF v_batch_id IS NULL THEN
      v_reused_batch := true;
      SELECT id INTO v_batch_id
      FROM public.genetic_material_batches
      WHERE organization_id = p_organization_id
        AND farm_id = p_farm_id
        AND material_id = v_material_id
        AND public.normalize_batch_number(batch_number) = v_norm_batch
        AND COALESCE(center_id, '00000000-0000-0000-0000-000000000000'::uuid) = COALESCE(p_center_id, '00000000-0000-0000-0000-000000000000'::uuid)
        AND COALESCE(upper(btrim(rack_code)), '') = COALESCE(v_rack_norm, '')
        AND active = true
      LIMIT 1;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'material_id', v_material_id,
    'batch_id', v_batch_id,
    'normalized_batch_number', v_norm_batch,
    'reused_material', v_reused_material,
    'reused_batch', v_reused_batch
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_find_or_create_genetic_batch(UUID, UUID, VARCHAR, VARCHAR, UUID, UUID, VARCHAR, VARCHAR, UUID, VARCHAR, VARCHAR, VARCHAR, UUID, VARCHAR, NUMERIC, VARCHAR, DATE, DATE, VARCHAR, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_find_or_create_genetic_batch(UUID, UUID, VARCHAR, VARCHAR, UUID, UUID, VARCHAR, VARCHAR, UUID, VARCHAR, VARCHAR, VARCHAR, UUID, VARCHAR, NUMERIC, VARCHAR, DATE, DATE, VARCHAR, TEXT) TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 3. RESERVA, TRÂNSITO E COLUNAS DE AUDITORIA NO SALDO E NO LIVRO-RAZÃO
-- ----------------------------------------------------------------------------
ALTER TABLE public.genetic_inventory_balances
  ADD COLUMN IF NOT EXISTS quantity_reserved INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS quantity_in_transit INT NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_genetic_balances_reserved_nonneg'
  ) THEN
    ALTER TABLE public.genetic_inventory_balances
      ADD CONSTRAINT chk_genetic_balances_reserved_nonneg CHECK (quantity_reserved >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_genetic_balances_transit_nonneg'
  ) THEN
    ALTER TABLE public.genetic_inventory_balances
      ADD CONSTRAINT chk_genetic_balances_transit_nonneg CHECK (quantity_in_transit >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_genetic_balances_available_ge_committed'
  ) THEN
    ALTER TABLE public.genetic_inventory_balances
      ADD CONSTRAINT chk_genetic_balances_available_ge_committed
      CHECK (quantity_reserved + quantity_in_transit <= quantity_available);
  END IF;
END $$;

ALTER TABLE public.genetic_inventory_movements
  ADD COLUMN IF NOT EXISTS created_by_user_id UUID,
  ADD COLUMN IF NOT EXISTS animal_id UUID REFERENCES public.animals(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS lot_animal_id UUID REFERENCES public.iatf_lot_animals(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS ia_event_id UUID,
  ADD COLUMN IF NOT EXISTS reversed_transfer_group_id UUID;

ALTER TABLE public.genetic_inventory_movements
  DROP CONSTRAINT IF EXISTS genetic_inventory_movements_movement_type_check;

ALTER TABLE public.genetic_inventory_movements
  ADD CONSTRAINT genetic_inventory_movements_movement_type_check
  CHECK ((movement_type)::text = ANY (ARRAY[
    'INBOUND',
    'OUTBOUND',
    'TRANSFER_OUT',
    'TRANSFER_IN',
    'USAGE',
    'LOSS',
    'ADJUSTMENT_POSITIVE',
    'ADJUSTMENT_NEGATIVE',
    'REVERSAL',
    'RESERVATION',
    'RESERVATION_RELEASE',
    'TRANSIT_OUT',
    'TRANSIT_RETURN'
  ]::text[]));

CREATE UNIQUE INDEX IF NOT EXISTS uq_gen_mov_ia_event_usage
  ON public.genetic_inventory_movements (ia_event_id)
  WHERE movement_type = 'USAGE' AND ia_event_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_gen_mov_reversed_transfer_group
  ON public.genetic_inventory_movements (reversed_transfer_group_id)
  WHERE reversed_transfer_group_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_gen_mov_animal ON public.genetic_inventory_movements(animal_id);
CREATE INDEX IF NOT EXISTS idx_gen_mov_lot_animal ON public.genetic_inventory_movements(lot_animal_id);

-- Tabelas de Reserva e Trânsito de Campo (escrita somente via RPC)
CREATE TABLE IF NOT EXISTS public.genetic_inventory_reservations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  farm_id UUID NOT NULL REFERENCES public.farms(id) ON DELETE CASCADE,
  lot_id UUID REFERENCES public.iatf_lots(id) ON DELETE SET NULL,
  batch_id UUID NOT NULL REFERENCES public.genetic_material_batches(id) ON DELETE RESTRICT,
  tank_id UUID NOT NULL REFERENCES public.semen_tanks(id) ON DELETE RESTRICT,
  canister_id UUID NOT NULL REFERENCES public.semen_tank_canisters(id) ON DELETE RESTRICT,
  owner_client_id UUID REFERENCES public.genetic_clients(id) ON DELETE SET NULL,
  quantity_reserved INT NOT NULL CHECK (quantity_reserved > 0),
  quantity_consumed INT NOT NULL DEFAULT 0 CHECK (quantity_consumed >= 0),
  quantity_released INT NOT NULL DEFAULT 0 CHECK (quantity_released >= 0),
  status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'consumed', 'released', 'expired')),
  expires_at TIMESTAMPTZ,
  reason VARCHAR(255),
  idempotency_key VARCHAR(255),
  created_by_user_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (quantity_consumed + quantity_released <= quantity_reserved)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_gen_res_idempotency
  ON public.genetic_inventory_reservations (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.genetic_field_transits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  farm_id UUID NOT NULL REFERENCES public.farms(id) ON DELETE CASCADE,
  lot_id UUID REFERENCES public.iatf_lots(id) ON DELETE SET NULL,
  batch_id UUID NOT NULL REFERENCES public.genetic_material_batches(id) ON DELETE RESTRICT,
  tank_id UUID NOT NULL REFERENCES public.semen_tanks(id) ON DELETE RESTRICT,
  canister_id UUID NOT NULL REFERENCES public.semen_tank_canisters(id) ON DELETE RESTRICT,
  owner_client_id UUID REFERENCES public.genetic_clients(id) ON DELETE SET NULL,
  quantity_dispatched INT NOT NULL CHECK (quantity_dispatched > 0),
  quantity_consumed INT NOT NULL DEFAULT 0 CHECK (quantity_consumed >= 0),
  quantity_returned INT NOT NULL DEFAULT 0 CHECK (quantity_returned >= 0),
  status VARCHAR(20) NOT NULL DEFAULT 'in_transit' CHECK (status IN ('in_transit', 'settled', 'returned')),
  recipient_name VARCHAR(255),
  reason VARCHAR(255),
  dispatched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  settled_at TIMESTAMPTZ,
  idempotency_key VARCHAR(255),
  created_by_user_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (quantity_consumed + quantity_returned <= quantity_dispatched)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_gen_transit_idempotency
  ON public.genetic_field_transits (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE public.genetic_inventory_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.genetic_field_transits ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.genetic_inventory_reservations FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.genetic_field_transits FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.genetic_inventory_reservations TO authenticated;
GRANT SELECT ON TABLE public.genetic_field_transits TO authenticated;

DROP POLICY IF EXISTS genetic_reservations_select_org ON public.genetic_inventory_reservations;
CREATE POLICY genetic_reservations_select_org ON public.genetic_inventory_reservations
  FOR SELECT TO authenticated
  USING (organization_id IN (SELECT public.get_user_org_ids()));

DROP POLICY IF EXISTS genetic_transits_select_org ON public.genetic_field_transits;
CREATE POLICY genetic_transits_select_org ON public.genetic_field_transits
  FOR SELECT TO authenticated
  USING (organization_id IN (SELECT public.get_user_org_ids()));

-- View de saldo disponível real da fonte única
CREATE OR REPLACE VIEW public.v_genetic_inventory_available
WITH (security_invoker = true) AS
SELECT
  bal.id AS balance_id,
  bal.organization_id,
  bal.farm_id,
  bal.batch_id,
  gmb.batch_number,
  gmb.rack_code,
  gm.id AS material_id,
  gm.type AS material_type,
  gm.sire_id,
  b.name AS bull_name,
  b.code AS bull_code,
  br.name AS breed_name,
  gm.sexing,
  gm.package_type,
  gm.cryopreservation,
  bal.tank_id,
  t.number AS tank_number,
  t.name AS tank_name,
  bal.canister_id,
  c.position_number AS canister_position,
  c.nickname AS canister_nickname,
  bal.owner_client_id,
  gc.name AS owner_client_name,
  bal.quantity_available AS quantity_physical,
  bal.quantity_reserved,
  bal.quantity_in_transit,
  (bal.quantity_available - bal.quantity_reserved - bal.quantity_in_transit) AS quantity_free,
  bal.last_movement_at,
  bal.updated_at
FROM public.genetic_inventory_balances bal
JOIN public.genetic_material_batches gmb ON gmb.id = bal.batch_id
JOIN public.genetic_materials gm ON gm.id = gmb.material_id
JOIN public.semen_tanks t ON t.id = bal.tank_id
JOIN public.semen_tank_canisters c ON c.id = bal.canister_id
LEFT JOIN public.bulls b ON b.id = gm.sire_id
LEFT JOIN public.breeds br ON br.id = COALESCE(gm.breed_id, b.breed_id)
LEFT JOIN public.genetic_clients gc ON gc.id = bal.owner_client_id
WHERE gmb.active = true
  AND gm.active = true
  AND t.deleted_at IS NULL;

GRANT SELECT ON public.v_genetic_inventory_available TO authenticated;

-- ----------------------------------------------------------------------------
-- 4. COLUNAS DA FONTE ÚNICA EM iatf_lot_animals E animal_managements
-- ----------------------------------------------------------------------------
ALTER TABLE public.iatf_lot_animals
  ADD COLUMN IF NOT EXISTS genetic_material_batch_id UUID REFERENCES public.genetic_material_batches(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS genetic_tank_id UUID REFERENCES public.semen_tanks(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS genetic_canister_id UUID REFERENCES public.semen_tank_canisters(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS genetic_owner_client_id UUID REFERENCES public.genetic_clients(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS ia_executed_at DATE,
  ADD COLUMN IF NOT EXISTS ia_usage_movement_id UUID REFERENCES public.genetic_inventory_movements(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS ia_event_id UUID,
  ADD COLUMN IF NOT EXISTS ia_stock_status VARCHAR(30) NOT NULL DEFAULT 'none';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_iatf_lot_animals_ia_stock_status'
  ) THEN
    ALTER TABLE public.iatf_lot_animals
      ADD CONSTRAINT chk_iatf_lot_animals_ia_stock_status
      CHECK (ia_stock_status IN ('none', 'consumed', 'pending_stock', 'reversed'));
  END IF;
END $$;

ALTER TABLE public.animal_managements
  ADD COLUMN IF NOT EXISTS genetic_material_batch_id UUID REFERENCES public.genetic_material_batches(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS genetic_tank_id UUID REFERENCES public.semen_tanks(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS genetic_canister_id UUID REFERENCES public.semen_tank_canisters(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS genetic_owner_client_id UUID REFERENCES public.genetic_clients(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS ia_usage_movement_id UUID REFERENCES public.genetic_inventory_movements(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS ia_event_id UUID;

-- Atualizar trigger de ciclo e remoção de matriz para reconhecer genetic_material_batch_id
CREATE OR REPLACE FUNCTION public.fn_calculate_expected_parturition()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_ia_date DATE;
BEGIN
  IF NEW.pregnancy_status = 'prenha' THEN
    SELECT COALESCE(NEW.ia_executed_at, l.ia_planned_date, l.start_date + INTERVAL '11 days')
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
    NEW.expected_parturition_date := NULL;
    IF NEW.cycle_state NOT IN ('encerrada', 'descarte') THEN
      IF NEW.bull_id IS NOT NULL AND (NEW.genetic_material_batch_id IS NOT NULL OR NEW.semen_batch_id IS NOT NULL) THEN
        NEW.cycle_state := 'inseminada';
      ELSE
        NEW.cycle_state := 'em_protocolo';
      END IF;
      NEW.is_active_cycle := true;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_calculate_expected_parturition ON public.iatf_lot_animals;
CREATE TRIGGER trg_calculate_expected_parturition
  BEFORE INSERT OR UPDATE OF pregnancy_status, bull_id, semen_batch_id, genetic_material_batch_id, ia_executed_at
  ON public.iatf_lot_animals
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_calculate_expected_parturition();

DROP TRIGGER IF EXISTS trg_sync_animal_reproductive_status ON public.iatf_lot_animals;
CREATE TRIGGER trg_sync_animal_reproductive_status
  AFTER INSERT OR DELETE OR UPDATE OF pregnancy_status, cycle_state, is_active_cycle, bull_id, semen_batch_id, genetic_material_batch_id
  ON public.iatf_lot_animals
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_trg_sync_animal_reproductive_status();

CREATE OR REPLACE FUNCTION public.fn_remove_animal_from_lot(p_lot_animal_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_la RECORD;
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

  IF NOT public.has_org_role(v_la.organization_id, ARRAY['admin', 'veterinarian', 'operator']) THEN
    RAISE EXCEPTION 'Acesso negado ou permissão insuficiente para remover matriz do lote.';
  END IF;

  IF v_la.bull_id IS NOT NULL
     OR v_la.semen_batch_id IS NOT NULL
     OR v_la.genetic_material_batch_id IS NOT NULL
     OR v_la.ia_usage_movement_id IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Não é possível remover matriz já inseminada neste lote. Estorne a IA primeiro.');
  END IF;

  IF lower(COALESCE(v_la.pregnancy_status, 'pendente')) IN ('prenha', 'vazia') THEN
    RETURN jsonb_build_object('success', false, 'error', format('Não é possível remover matriz com diagnóstico (%s) já registrado no lote "%s".', v_la.pregnancy_status, v_la.lot_code));
  END IF;

  IF v_la.resynced_to_lot_id IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Não é possível remover vínculo já ressincronizado.');
  END IF;

  DELETE FROM public.iatf_lot_animals WHERE id = p_lot_animal_id;
  RETURN jsonb_build_object('success', true, 'animal_id', v_la.animal_id, 'lot_id', v_la.lot_id);
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. LEGADO SOMENTE LEITURA + PROJEÇÃO DERIVADA DA FONTE ÚNICA
-- ----------------------------------------------------------------------------
CREATE OR REPLACE VIEW public.v_legacy_semen_batches_projection
WITH (security_invoker = true) AS
SELECT
  gmb.id,
  gmb.organization_id,
  gmb.farm_id,
  gm.sire_id AS bull_id,
  gmb.batch_number,
  gmb.supplier_name AS supplier_central,
  COALESCE(SUM(bal.quantity_available) FILTER (WHERE bal.owner_client_id IS NULL), 0)::int AS own_quantity_physical,
  COALESCE(SUM(bal.quantity_available - bal.quantity_reserved - bal.quantity_in_transit) FILTER (WHERE bal.owner_client_id IS NULL), 0)::int AS own_quantity_free,
  COALESCE(SUM(bal.quantity_available) FILTER (WHERE bal.owner_client_id IS NOT NULL), 0)::int AS client_custody_quantity,
  COALESCE(SUM(bal.quantity_available), 0)::int AS total_quantity_physical,
  COALESCE(SUM(bal.quantity_available - bal.quantity_reserved - bal.quantity_in_transit), 0)::int AS total_quantity_free
FROM public.genetic_material_batches gmb
JOIN public.genetic_materials gm ON gm.id = gmb.material_id
LEFT JOIN public.genetic_inventory_balances bal ON bal.batch_id = gmb.id
WHERE gm.type = 'SEMEN' AND gmb.active = true
GROUP BY gmb.id, gmb.organization_id, gmb.farm_id, gm.sire_id, gmb.batch_number, gmb.supplier_name;

GRANT SELECT ON public.v_legacy_semen_batches_projection TO authenticated;

-- Bloqueia escrita direta de authenticated em semen_batches durante transição
DROP POLICY IF EXISTS tenant_isolation_semen_batches ON public.semen_batches;
DROP POLICY IF EXISTS semen_batches_select_org ON public.semen_batches;
CREATE POLICY semen_batches_select_org ON public.semen_batches
  FOR SELECT TO authenticated
  USING (organization_id IN (SELECT public.get_user_org_ids()));

REVOKE INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER, REFERENCES ON TABLE public.semen_batches FROM anon, authenticated;

