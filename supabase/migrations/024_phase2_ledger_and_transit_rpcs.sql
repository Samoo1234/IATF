-- ----------------------------------------------------------------------------
-- 6. HARDENING DAS RPCS DO LIVRO-RAZÃO (AUTH, RBAC, IDEMPOTÊNCIA, COERÊNCIA)
-- ----------------------------------------------------------------------------
-- Drop assinaturas antigas que ganharão parâmetro p_idempotency_key (evita ambiguidade PostgREST)
DROP FUNCTION IF EXISTS public.fn_process_genetic_transfer(UUID, UUID, UUID, VARCHAR, UUID, UUID, UUID, UUID, UUID, INT, VARCHAR, TEXT, VARCHAR, TIMESTAMPTZ);
DROP FUNCTION IF EXISTS public.fn_process_genetic_adjustment(UUID, UUID, UUID, VARCHAR, UUID, UUID, UUID, INT, BOOLEAN, BOOLEAN, VARCHAR, TEXT, VARCHAR);
DROP FUNCTION IF EXISTS public.fn_process_genetic_reversal(UUID, UUID, UUID, VARCHAR, VARCHAR);

-- A. Inbound
CREATE OR REPLACE FUNCTION public.fn_process_genetic_inbound(
  p_organization_id UUID,
  p_farm_id UUID,
  p_batch_id UUID,
  p_material_type VARCHAR,
  p_tank_id UUID,
  p_canister_id UUID,
  p_owner_client_id UUID,
  p_quantity INT,
  p_reason VARCHAR,
  p_notes TEXT,
  p_created_by VARCHAR,
  p_occurred_at TIMESTAMPTZ DEFAULT NOW(),
  p_idempotency_key VARCHAR DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_movement_id UUID;
BEGIN
  IF NOT public.has_org_role(p_organization_id, ARRAY['admin', 'veterinarian', 'operator']) THEN
    RAISE EXCEPTION 'Acesso negado ou permissão insuficiente para entrada de estoque.';
  END IF;

  PERFORM public.assert_org_farm_access(p_organization_id, p_farm_id);
  PERFORM public.fn_assert_main_farm_for_stock(p_organization_id, p_farm_id);
  PERFORM public.fn_assert_genetic_position_coherence(p_organization_id, p_farm_id, p_batch_id, p_tank_id, p_canister_id, p_owner_client_id);

  IF p_quantity <= 0 THEN
    RAISE EXCEPTION 'A quantidade para entrada deve ser estritamente positiva.';
  END IF;

  IF p_reason IS NULL OR btrim(p_reason) = '' THEN
    RAISE EXCEPTION 'O motivo da entrada é obrigatório.';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT id INTO v_movement_id
    FROM public.genetic_inventory_movements
    WHERE idempotency_key = p_idempotency_key
      AND organization_id = p_organization_id;
    IF v_movement_id IS NOT NULL THEN
      RETURN v_movement_id;
    END IF;
  END IF;

  INSERT INTO public.genetic_inventory_movements (
    organization_id, farm_id, movement_type, material_type,
    batch_id, quantity, owner_client_id,
    destination_tank_id, destination_canister_id,
    occurred_at, reason, notes, idempotency_key, created_by, created_by_user_id
  ) VALUES (
    p_organization_id, p_farm_id, 'INBOUND', p_material_type,
    p_batch_id, p_quantity, p_owner_client_id,
    p_tank_id, p_canister_id,
    COALESCE(p_occurred_at, NOW()), p_reason, p_notes, p_idempotency_key, p_created_by, auth.uid()
  ) RETURNING id INTO v_movement_id;

  INSERT INTO public.genetic_inventory_balances (
    organization_id, farm_id, batch_id, tank_id, canister_id,
    owner_client_id, quantity_available, last_movement_at, version, updated_at
  ) VALUES (
    p_organization_id, p_farm_id, p_batch_id, p_tank_id, p_canister_id,
    p_owner_client_id, p_quantity, COALESCE(p_occurred_at, NOW()), 1, NOW()
  )
  ON CONFLICT (farm_id, batch_id, tank_id, canister_id, owner_client_id)
  DO UPDATE SET
    quantity_available = public.genetic_inventory_balances.quantity_available + p_quantity,
    last_movement_at = COALESCE(p_occurred_at, NOW()),
    version = public.genetic_inventory_balances.version + 1,
    updated_at = NOW();

  INSERT INTO public.genetic_audit_logs (organization_id, farm_id, user_id, user_name, action, entity, entity_id, new_values)
  VALUES (p_organization_id, p_farm_id, auth.uid(), p_created_by, 'INBOUND', 'genetic_inventory_movements', v_movement_id,
    jsonb_build_object('batch_id', p_batch_id, 'quantity', p_quantity, 'owner_client_id', p_owner_client_id, 'tank_id', p_tank_id, 'canister_id', p_canister_id));

  RETURN v_movement_id;
END;
$$;

-- B. Outbound
CREATE OR REPLACE FUNCTION public.fn_process_genetic_outbound(
  p_organization_id UUID,
  p_farm_id UUID,
  p_batch_id UUID,
  p_material_type VARCHAR,
  p_tank_id UUID,
  p_canister_id UUID,
  p_owner_client_id UUID,
  p_quantity INT,
  p_reason VARCHAR,
  p_notes TEXT,
  p_reference_type VARCHAR,
  p_reference_id UUID,
  p_recipient_name VARCHAR,
  p_recipient_document VARCHAR,
  p_created_by VARCHAR,
  p_occurred_at TIMESTAMPTZ DEFAULT NOW(),
  p_idempotency_key VARCHAR DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_balance public.genetic_inventory_balances%ROWTYPE;
  v_free INT;
  v_movement_id UUID;
  v_receipt_id UUID;
  v_receipt_number VARCHAR(100);
BEGIN
  IF NOT public.has_org_role(p_organization_id, ARRAY['admin', 'veterinarian', 'operator']) THEN
    RAISE EXCEPTION 'Acesso negado ou permissão insuficiente para saída de estoque.';
  END IF;

  PERFORM public.assert_org_farm_access(p_organization_id, p_farm_id);
  PERFORM public.fn_assert_main_farm_for_stock(p_organization_id, p_farm_id);
  PERFORM public.fn_assert_genetic_position_coherence(p_organization_id, p_farm_id, p_batch_id, p_tank_id, p_canister_id, p_owner_client_id);

  IF p_quantity <= 0 THEN
    RAISE EXCEPTION 'A quantidade para retirada deve ser maior que zero.';
  END IF;

  IF p_reason IS NULL OR btrim(p_reason) = '' THEN
    RAISE EXCEPTION 'O motivo da saída é obrigatório.';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT id INTO v_movement_id
    FROM public.genetic_inventory_movements
    WHERE idempotency_key = p_idempotency_key
      AND organization_id = p_organization_id;
    IF v_movement_id IS NOT NULL THEN
      SELECT id, receipt_number INTO v_receipt_id, v_receipt_number
      FROM public.genetic_withdrawal_receipts WHERE movement_id = v_movement_id;
      RETURN jsonb_build_object('movement_id', v_movement_id, 'receipt_number', v_receipt_number, 'receipt_id', v_receipt_id, 'idempotent', true);
    END IF;
  END IF;

  SELECT * INTO v_balance
  FROM public.genetic_inventory_balances
  WHERE organization_id = p_organization_id
    AND farm_id = p_farm_id
    AND batch_id = p_batch_id
    AND tank_id = p_tank_id
    AND canister_id = p_canister_id
    AND owner_client_id IS NOT DISTINCT FROM p_owner_client_id
  FOR UPDATE;

  IF v_balance.id IS NULL THEN
    RAISE EXCEPTION 'Não existe saldo registrado para esta partida/posição/proprietário.';
  END IF;

  v_free := v_balance.quantity_available - v_balance.quantity_reserved - v_balance.quantity_in_transit;
  IF v_free < p_quantity THEN
    RAISE EXCEPTION 'Saldo livre insuficiente. Livre: % (Físico: %, Reservado: %, Em trânsito: %). Solicitado: %.',
      v_free, v_balance.quantity_available, v_balance.quantity_reserved, v_balance.quantity_in_transit, p_quantity;
  END IF;

  UPDATE public.genetic_inventory_balances
  SET quantity_available = quantity_available - p_quantity,
      last_movement_at = COALESCE(p_occurred_at, NOW()),
      version = version + 1,
      updated_at = NOW()
  WHERE id = v_balance.id;

  INSERT INTO public.genetic_inventory_movements (
    organization_id, farm_id, movement_type, material_type,
    batch_id, quantity, owner_client_id,
    source_tank_id, source_canister_id,
    occurred_at, reason, notes, reference_type, reference_id,
    idempotency_key, created_by, created_by_user_id
  ) VALUES (
    p_organization_id, p_farm_id, 'OUTBOUND', p_material_type,
    p_batch_id, p_quantity, p_owner_client_id,
    p_tank_id, p_canister_id,
    COALESCE(p_occurred_at, NOW()), p_reason, p_notes, p_reference_type, p_reference_id,
    p_idempotency_key, p_created_by, auth.uid()
  ) RETURNING id INTO v_movement_id;

  v_receipt_number := 'REC-' || TO_CHAR(NOW(), 'YYYYMMDD') || '-' || UPPER(SUBSTRING(gen_random_uuid()::text, 1, 8));

  INSERT INTO public.genetic_withdrawal_receipts (
    organization_id, farm_id, movement_id, receipt_number,
    recipient_name, recipient_document, generated_at, generated_by
  ) VALUES (
    p_organization_id, p_farm_id, v_movement_id, v_receipt_number,
    p_recipient_name, p_recipient_document, NOW(), p_created_by
  ) RETURNING id INTO v_receipt_id;

  INSERT INTO public.genetic_audit_logs (organization_id, farm_id, user_id, user_name, action, entity, entity_id, new_values)
  VALUES (p_organization_id, p_farm_id, auth.uid(), p_created_by, 'OUTBOUND', 'genetic_inventory_movements', v_movement_id,
    jsonb_build_object('batch_id', p_batch_id, 'quantity', p_quantity, 'owner_client_id', p_owner_client_id, 'receipt_number', v_receipt_number));

  RETURN jsonb_build_object(
    'movement_id', v_movement_id,
    'receipt_number', v_receipt_number,
    'receipt_id', v_receipt_id,
    'remaining_quantity', v_balance.quantity_available - p_quantity
  );
END;
$$;

-- C. Transferência Atômica (com idempotência)
CREATE OR REPLACE FUNCTION public.fn_process_genetic_transfer(
  p_organization_id UUID,
  p_farm_id UUID,
  p_batch_id UUID,
  p_material_type VARCHAR,
  p_source_tank_id UUID,
  p_source_canister_id UUID,
  p_dest_tank_id UUID,
  p_dest_canister_id UUID,
  p_owner_client_id UUID,
  p_quantity INT,
  p_reason VARCHAR,
  p_notes TEXT,
  p_created_by VARCHAR,
  p_occurred_at TIMESTAMPTZ DEFAULT NOW(),
  p_idempotency_key VARCHAR DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_transfer_group_id UUID := gen_random_uuid();
  v_source_balance public.genetic_inventory_balances%ROWTYPE;
  v_free INT;
BEGIN
  IF NOT public.has_org_role(p_organization_id, ARRAY['admin', 'veterinarian', 'operator']) THEN
    RAISE EXCEPTION 'Acesso negado ou permissão insuficiente para transferência.';
  END IF;

  PERFORM public.assert_org_farm_access(p_organization_id, p_farm_id);
  PERFORM public.fn_assert_main_farm_for_stock(p_organization_id, p_farm_id);
  PERFORM public.fn_assert_genetic_position_coherence(p_organization_id, p_farm_id, p_batch_id, p_source_tank_id, p_source_canister_id, p_owner_client_id);
  PERFORM public.fn_assert_genetic_position_coherence(p_organization_id, p_farm_id, p_batch_id, p_dest_tank_id, p_dest_canister_id, p_owner_client_id);

  IF p_quantity <= 0 THEN
    RAISE EXCEPTION 'A quantidade para transferência deve ser maior que zero.';
  END IF;

  IF p_reason IS NULL OR btrim(p_reason) = '' THEN
    RAISE EXCEPTION 'O motivo da transferência é obrigatório.';
  END IF;

  IF p_source_tank_id = p_dest_tank_id AND p_source_canister_id = p_dest_canister_id THEN
    RAISE EXCEPTION 'A localização de origem não pode ser idêntica à de destino.';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT transfer_group_id INTO v_transfer_group_id
    FROM public.genetic_inventory_movements
    WHERE idempotency_key = p_idempotency_key || ':OUT'
      AND organization_id = p_organization_id;
    IF v_transfer_group_id IS NOT NULL THEN
      RETURN v_transfer_group_id;
    END IF;
    v_transfer_group_id := gen_random_uuid();
  END IF;

  SELECT * INTO v_source_balance
  FROM public.genetic_inventory_balances
  WHERE organization_id = p_organization_id
    AND farm_id = p_farm_id
    AND batch_id = p_batch_id
    AND tank_id = p_source_tank_id
    AND canister_id = p_source_canister_id
    AND owner_client_id IS NOT DISTINCT FROM p_owner_client_id
  FOR UPDATE;

  IF v_source_balance.id IS NULL THEN
    RAISE EXCEPTION 'Origem não possui registro de saldo para esta partida/proprietário.';
  END IF;

  v_free := v_source_balance.quantity_available - v_source_balance.quantity_reserved - v_source_balance.quantity_in_transit;
  IF v_free < p_quantity THEN
    RAISE EXCEPTION 'Saldo livre insuficiente na origem. Livre: % (Físico: %, Reservado: %, Em trânsito: %). Solicitado: %.',
      v_free, v_source_balance.quantity_available, v_source_balance.quantity_reserved, v_source_balance.quantity_in_transit, p_quantity;
  END IF;

  UPDATE public.genetic_inventory_balances
  SET quantity_available = quantity_available - p_quantity,
      last_movement_at = COALESCE(p_occurred_at, NOW()),
      version = version + 1,
      updated_at = NOW()
  WHERE id = v_source_balance.id;

  INSERT INTO public.genetic_inventory_balances (
    organization_id, farm_id, batch_id, tank_id, canister_id,
    owner_client_id, quantity_available, last_movement_at, version, updated_at
  ) VALUES (
    p_organization_id, p_farm_id, p_batch_id, p_dest_tank_id, p_dest_canister_id,
    p_owner_client_id, p_quantity, COALESCE(p_occurred_at, NOW()), 1, NOW()
  )
  ON CONFLICT (farm_id, batch_id, tank_id, canister_id, owner_client_id)
  DO UPDATE SET
    quantity_available = public.genetic_inventory_balances.quantity_available + p_quantity,
    last_movement_at = COALESCE(p_occurred_at, NOW()),
    version = public.genetic_inventory_balances.version + 1,
    updated_at = NOW();

  INSERT INTO public.genetic_inventory_movements (
    organization_id, farm_id, movement_type, material_type,
    batch_id, quantity, owner_client_id,
    source_tank_id, source_canister_id,
    destination_tank_id, destination_canister_id,
    transfer_group_id, occurred_at, reason, notes, idempotency_key, created_by, created_by_user_id
  ) VALUES
  (
    p_organization_id, p_farm_id, 'TRANSFER_OUT', p_material_type,
    p_batch_id, p_quantity, p_owner_client_id,
    p_source_tank_id, p_source_canister_id,
    p_dest_tank_id, p_dest_canister_id,
    v_transfer_group_id, COALESCE(p_occurred_at, NOW()), p_reason, p_notes,
    CASE WHEN p_idempotency_key IS NOT NULL THEN p_idempotency_key || ':OUT' ELSE NULL END,
    p_created_by, auth.uid()
  ),
  (
    p_organization_id, p_farm_id, 'TRANSFER_IN', p_material_type,
    p_batch_id, p_quantity, p_owner_client_id,
    p_source_tank_id, p_source_canister_id,
    p_dest_tank_id, p_dest_canister_id,
    v_transfer_group_id, COALESCE(p_occurred_at, NOW()), p_reason, p_notes,
    CASE WHEN p_idempotency_key IS NOT NULL THEN p_idempotency_key || ':IN' ELSE NULL END,
    p_created_by, auth.uid()
  );

  INSERT INTO public.genetic_audit_logs (organization_id, farm_id, user_id, user_name, action, entity, entity_id, new_values)
  VALUES (p_organization_id, p_farm_id, auth.uid(), p_created_by, 'TRANSFER', 'genetic_inventory_movements', v_transfer_group_id,
    jsonb_build_object('batch_id', p_batch_id, 'quantity', p_quantity, 'owner_client_id', p_owner_client_id, 'from_tank', p_source_tank_id, 'to_tank', p_dest_tank_id));

  RETURN v_transfer_group_id;
END;
$$;

-- D. Ajuste / Perda (perda positiva proibida; idempotente)
CREATE OR REPLACE FUNCTION public.fn_process_genetic_adjustment(
  p_organization_id UUID,
  p_farm_id UUID,
  p_batch_id UUID,
  p_material_type VARCHAR,
  p_tank_id UUID,
  p_canister_id UUID,
  p_owner_client_id UUID,
  p_quantity INT,
  p_is_positive BOOLEAN,
  p_is_loss BOOLEAN,
  p_reason VARCHAR,
  p_notes TEXT,
  p_created_by VARCHAR,
  p_idempotency_key VARCHAR DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_movement_id UUID;
  v_mov_type VARCHAR(30);
  v_balance public.genetic_inventory_balances%ROWTYPE;
  v_free INT;
BEGIN
  IF NOT public.has_org_role(p_organization_id, ARRAY['admin', 'veterinarian', 'operator']) THEN
    RAISE EXCEPTION 'Acesso negado ou permissão insuficiente para ajuste/perda.';
  END IF;

  PERFORM public.assert_org_farm_access(p_organization_id, p_farm_id);
  PERFORM public.fn_assert_main_farm_for_stock(p_organization_id, p_farm_id);
  PERFORM public.fn_assert_genetic_position_coherence(p_organization_id, p_farm_id, p_batch_id, p_tank_id, p_canister_id, p_owner_client_id);

  IF p_quantity <= 0 THEN
    RAISE EXCEPTION 'A quantidade deve ser estritamente positiva.';
  END IF;

  IF p_is_loss AND p_is_positive THEN
    RAISE EXCEPTION 'Perda não pode ser positiva.';
  END IF;

  IF p_reason IS NULL OR btrim(p_reason) = '' THEN
    RAISE EXCEPTION 'O motivo do ajuste/perda é obrigatório.';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT id INTO v_movement_id
    FROM public.genetic_inventory_movements
    WHERE idempotency_key = p_idempotency_key
      AND organization_id = p_organization_id;
    IF v_movement_id IS NOT NULL THEN
      RETURN v_movement_id;
    END IF;
  END IF;

  IF p_is_loss THEN
    v_mov_type := 'LOSS';
  ELSIF p_is_positive THEN
    v_mov_type := 'ADJUSTMENT_POSITIVE';
  ELSE
    v_mov_type := 'ADJUSTMENT_NEGATIVE';
  END IF;

  IF NOT p_is_positive THEN
    SELECT * INTO v_balance
    FROM public.genetic_inventory_balances
    WHERE organization_id = p_organization_id
      AND farm_id = p_farm_id
      AND batch_id = p_batch_id
      AND tank_id = p_tank_id
      AND canister_id = p_canister_id
      AND owner_client_id IS NOT DISTINCT FROM p_owner_client_id
    FOR UPDATE;

    IF v_balance.id IS NULL THEN
      RAISE EXCEPTION 'Saldo não encontrado para ajuste negativo/perda nesta posição/proprietário.';
    END IF;

    v_free := v_balance.quantity_available - v_balance.quantity_reserved - v_balance.quantity_in_transit;
    IF v_free < p_quantity THEN
      RAISE EXCEPTION 'Saldo livre insuficiente para ajuste negativo/perda. Livre: %, Solicitado: %.', v_free, p_quantity;
    END IF;

    UPDATE public.genetic_inventory_balances
    SET quantity_available = quantity_available - p_quantity,
        last_movement_at = NOW(),
        version = version + 1,
        updated_at = NOW()
    WHERE id = v_balance.id;
  ELSE
    INSERT INTO public.genetic_inventory_balances (
      organization_id, farm_id, batch_id, tank_id, canister_id,
      owner_client_id, quantity_available, last_movement_at, version, updated_at
    ) VALUES (
      p_organization_id, p_farm_id, p_batch_id, p_tank_id, p_canister_id,
      p_owner_client_id, p_quantity, NOW(), 1, NOW()
    )
    ON CONFLICT (farm_id, batch_id, tank_id, canister_id, owner_client_id)
    DO UPDATE SET
      quantity_available = public.genetic_inventory_balances.quantity_available + p_quantity,
      last_movement_at = NOW(),
      version = public.genetic_inventory_balances.version + 1,
      updated_at = NOW();
  END IF;

  INSERT INTO public.genetic_inventory_movements (
    organization_id, farm_id, movement_type, material_type,
    batch_id, quantity, owner_client_id,
    source_tank_id, source_canister_id,
    destination_tank_id, destination_canister_id,
    occurred_at, reason, notes, idempotency_key, created_by, created_by_user_id
  ) VALUES (
    p_organization_id, p_farm_id, v_mov_type, p_material_type,
    p_batch_id, p_quantity, p_owner_client_id,
    CASE WHEN NOT p_is_positive THEN p_tank_id ELSE NULL END,
    CASE WHEN NOT p_is_positive THEN p_canister_id ELSE NULL END,
    CASE WHEN p_is_positive THEN p_tank_id ELSE NULL END,
    CASE WHEN p_is_positive THEN p_canister_id ELSE NULL END,
    NOW(), p_reason, p_notes, p_idempotency_key, p_created_by, auth.uid()
  ) RETURNING id INTO v_movement_id;

  INSERT INTO public.genetic_audit_logs (organization_id, farm_id, user_id, user_name, action, entity, entity_id, new_values)
  VALUES (p_organization_id, p_farm_id, auth.uid(), p_created_by, v_mov_type, 'genetic_inventory_movements', v_movement_id,
    jsonb_build_object('batch_id', p_batch_id, 'quantity', p_quantity, 'owner_client_id', p_owner_client_id, 'reason', p_reason));

  RETURN v_movement_id;
END;
$$;

-- E. Estorno Seguro (par atômico por transfer_group_id, recusa 2º estorno em qualquer perna)
CREATE OR REPLACE FUNCTION public.fn_process_genetic_reversal(
  p_organization_id UUID,
  p_farm_id UUID,
  p_movement_id UUID,
  p_reason VARCHAR,
  p_created_by VARCHAR,
  p_idempotency_key VARCHAR DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_orig public.genetic_inventory_movements%ROWTYPE;
  v_reversal_id UUID;
  v_balance public.genetic_inventory_balances%ROWTYPE;
  v_free INT;
BEGIN
  IF NOT public.has_org_role(p_organization_id, ARRAY['admin', 'veterinarian', 'operator']) THEN
    RAISE EXCEPTION 'Acesso negado ou permissão insuficiente para estorno.';
  END IF;

  PERFORM public.assert_org_farm_access(p_organization_id, p_farm_id);
  PERFORM public.fn_assert_main_farm_for_stock(p_organization_id, p_farm_id);

  IF p_reason IS NULL OR btrim(p_reason) = '' THEN
    RAISE EXCEPTION 'A justificativa do estorno é obrigatória.';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT id INTO v_reversal_id
    FROM public.genetic_inventory_movements
    WHERE idempotency_key = p_idempotency_key
      AND organization_id = p_organization_id;
    IF v_reversal_id IS NOT NULL THEN
      RETURN v_reversal_id;
    END IF;
  END IF;

  SELECT * INTO v_orig
  FROM public.genetic_inventory_movements
  WHERE id = p_movement_id
    AND organization_id = p_organization_id
    AND farm_id = p_farm_id
  FOR UPDATE;

  IF v_orig.id IS NULL THEN
    RAISE EXCEPTION 'Movimentação não encontrada para esta organização/fazenda.';
  END IF;

  IF v_orig.movement_type IN ('REVERSAL', 'RESERVATION', 'RESERVATION_RELEASE', 'TRANSIT_OUT', 'TRANSIT_RETURN') THEN
    RAISE EXCEPTION 'Movimentação do tipo % não pode ser estornada por esta RPC.', v_orig.movement_type;
  END IF;

  IF EXISTS (SELECT 1 FROM public.genetic_inventory_movements WHERE reversed_movement_id = p_movement_id) THEN
    RAISE EXCEPTION 'Esta movimentação já foi estornada anteriormente.';
  END IF;

  IF v_orig.movement_type IN ('INBOUND', 'ADJUSTMENT_POSITIVE') THEN
    SELECT * INTO v_balance
    FROM public.genetic_inventory_balances
    WHERE organization_id = p_organization_id
      AND farm_id = p_farm_id
      AND batch_id = v_orig.batch_id
      AND tank_id = v_orig.destination_tank_id
      AND canister_id = v_orig.destination_canister_id
      AND owner_client_id IS NOT DISTINCT FROM v_orig.owner_client_id
    FOR UPDATE;

    v_free := COALESCE(v_balance.quantity_available - v_balance.quantity_reserved - v_balance.quantity_in_transit, 0);
    IF v_balance.id IS NULL OR v_free < v_orig.quantity THEN
      RAISE EXCEPTION 'Não é possível estornar entrada: saldo livre insuficiente (%).', v_free;
    END IF;

    UPDATE public.genetic_inventory_balances
    SET quantity_available = quantity_available - v_orig.quantity,
        last_movement_at = NOW(),
        version = version + 1,
        updated_at = NOW()
    WHERE id = v_balance.id;

  ELSIF v_orig.movement_type IN ('OUTBOUND', 'USAGE', 'LOSS', 'ADJUSTMENT_NEGATIVE') THEN
    INSERT INTO public.genetic_inventory_balances (
      organization_id, farm_id, batch_id, tank_id, canister_id,
      owner_client_id, quantity_available, last_movement_at, version, updated_at
    ) VALUES (
      p_organization_id, p_farm_id, v_orig.batch_id, v_orig.source_tank_id, v_orig.source_canister_id,
      v_orig.owner_client_id, v_orig.quantity, NOW(), 1, NOW()
    )
    ON CONFLICT (farm_id, batch_id, tank_id, canister_id, owner_client_id)
    DO UPDATE SET
      quantity_available = public.genetic_inventory_balances.quantity_available + v_orig.quantity,
      last_movement_at = NOW(),
      version = public.genetic_inventory_balances.version + 1,
      updated_at = NOW();

  ELSIF v_orig.movement_type IN ('TRANSFER_OUT', 'TRANSFER_IN') THEN
    IF v_orig.transfer_group_id IS NULL THEN
      RAISE EXCEPTION 'Transferência sem transfer_group_id não pode ser estornada com segurança.';
    END IF;

    -- Travar todas as pernas do transfer_group_id
    PERFORM 1
    FROM public.genetic_inventory_movements
    WHERE transfer_group_id = v_orig.transfer_group_id
      AND organization_id = p_organization_id
    FOR UPDATE;

    IF EXISTS (
      SELECT 1 FROM public.genetic_inventory_movements
      WHERE reversed_transfer_group_id = v_orig.transfer_group_id
    ) THEN
      RAISE EXCEPTION 'Este grupo de transferência (%) já foi estornado anteriormente.', v_orig.transfer_group_id;
    END IF;

    SELECT * INTO v_balance
    FROM public.genetic_inventory_balances
    WHERE organization_id = p_organization_id
      AND farm_id = p_farm_id
      AND batch_id = v_orig.batch_id
      AND tank_id = v_orig.destination_tank_id
      AND canister_id = v_orig.destination_canister_id
      AND owner_client_id IS NOT DISTINCT FROM v_orig.owner_client_id
    FOR UPDATE;

    v_free := COALESCE(v_balance.quantity_available - v_balance.quantity_reserved - v_balance.quantity_in_transit, 0);
    IF v_balance.id IS NULL OR v_free < v_orig.quantity THEN
      RAISE EXCEPTION 'Não é possível estornar transferência: saldo livre insuficiente no destino (%).', v_free;
    END IF;

    UPDATE public.genetic_inventory_balances
    SET quantity_available = quantity_available - v_orig.quantity,
        last_movement_at = NOW(),
        version = version + 1,
        updated_at = NOW()
    WHERE id = v_balance.id;

    INSERT INTO public.genetic_inventory_balances (
      organization_id, farm_id, batch_id, tank_id, canister_id,
      owner_client_id, quantity_available, last_movement_at, version, updated_at
    ) VALUES (
      p_organization_id, p_farm_id, v_orig.batch_id, v_orig.source_tank_id, v_orig.source_canister_id,
      v_orig.owner_client_id, v_orig.quantity, NOW(), 1, NOW()
    )
    ON CONFLICT (farm_id, batch_id, tank_id, canister_id, owner_client_id)
    DO UPDATE SET
      quantity_available = public.genetic_inventory_balances.quantity_available + v_orig.quantity,
      last_movement_at = NOW(),
      version = public.genetic_inventory_balances.version + 1,
      updated_at = NOW();
  END IF;

  INSERT INTO public.genetic_inventory_movements (
    organization_id, farm_id, movement_type, material_type,
    batch_id, quantity, owner_client_id,
    source_tank_id, source_canister_id,
    destination_tank_id, destination_canister_id,
    reversed_movement_id, reversed_transfer_group_id,
    occurred_at, reason, notes, idempotency_key, created_by, created_by_user_id
  ) VALUES (
    p_organization_id, p_farm_id, 'REVERSAL', v_orig.material_type,
    v_orig.batch_id, v_orig.quantity, v_orig.owner_client_id,
    v_orig.destination_tank_id, v_orig.destination_canister_id,
    v_orig.source_tank_id, v_orig.source_canister_id,
    p_movement_id,
    CASE WHEN v_orig.movement_type IN ('TRANSFER_OUT', 'TRANSFER_IN') THEN v_orig.transfer_group_id ELSE NULL END,
    NOW(), p_reason, 'Estorno referente ao movimento ' || p_movement_id::text,
    p_idempotency_key, p_created_by, auth.uid()
  ) RETURNING id INTO v_reversal_id;

  INSERT INTO public.genetic_audit_logs (organization_id, farm_id, user_id, user_name, action, entity, entity_id, new_values)
  VALUES (p_organization_id, p_farm_id, auth.uid(), p_created_by, 'REVERSAL', 'genetic_inventory_movements', v_reversal_id,
    jsonb_build_object('reversed_movement_id', p_movement_id, 'reversed_transfer_group_id', v_orig.transfer_group_id, 'quantity', v_orig.quantity));

  RETURN v_reversal_id;
END;
$$;

-- F. Endurecer fn_process_genetic_usage_iatf (respeita reserva/trânsito e auth.uid)
CREATE OR REPLACE FUNCTION public.fn_process_genetic_usage_iatf(
  p_organization_id UUID,
  p_farm_id UUID,
  p_batch_id UUID,
  p_tank_id UUID,
  p_canister_id UUID,
  p_owner_client_id UUID,
  p_quantity INT,
  p_reference_type VARCHAR,
  p_reference_id UUID,
  p_inseminator_name VARCHAR,
  p_notes TEXT,
  p_created_by VARCHAR,
  p_idempotency_key VARCHAR
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_movement_id UUID;
  v_balance public.genetic_inventory_balances%ROWTYPE;
  v_free INT;
BEGIN
  IF NOT public.has_org_role(p_organization_id, ARRAY['admin', 'veterinarian', 'operator']) THEN
    RAISE EXCEPTION 'Acesso negado ou permissão insuficiente para consumo em IATF.';
  END IF;

  PERFORM public.assert_org_farm_access(p_organization_id, p_farm_id);
  PERFORM public.fn_assert_genetic_position_coherence(p_organization_id, p_farm_id, p_batch_id, p_tank_id, p_canister_id, p_owner_client_id);

  IF p_quantity <= 0 THEN
    RAISE EXCEPTION 'A quantidade utilizada deve ser positiva.';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT id INTO v_movement_id
    FROM public.genetic_inventory_movements
    WHERE idempotency_key = p_idempotency_key
      AND organization_id = p_organization_id;
    IF v_movement_id IS NOT NULL THEN
      RETURN v_movement_id;
    END IF;
  END IF;

  SELECT * INTO v_balance
  FROM public.genetic_inventory_balances
  WHERE organization_id = p_organization_id
    AND farm_id = p_farm_id
    AND batch_id = p_batch_id
    AND tank_id = p_tank_id
    AND canister_id = p_canister_id
    AND owner_client_id IS NOT DISTINCT FROM p_owner_client_id
  FOR UPDATE;

  v_free := COALESCE(v_balance.quantity_available - v_balance.quantity_reserved - v_balance.quantity_in_transit, 0);
  IF v_balance.id IS NULL OR v_free < p_quantity THEN
    RAISE EXCEPTION 'Saldo livre insuficiente para IATF. Livre: %, Solicitado: %.', v_free, p_quantity;
  END IF;

  UPDATE public.genetic_inventory_balances
  SET quantity_available = quantity_available - p_quantity,
      last_movement_at = NOW(),
      version = version + 1,
      updated_at = NOW()
  WHERE id = v_balance.id;

  INSERT INTO public.genetic_inventory_movements (
    organization_id, farm_id, movement_type, material_type,
    batch_id, quantity, owner_client_id,
    source_tank_id, source_canister_id,
    occurred_at, reason, notes, reference_type, reference_id,
    idempotency_key, created_by, created_by_user_id
  ) VALUES (
    p_organization_id, p_farm_id, 'USAGE', 'SEMEN',
    p_batch_id, p_quantity, p_owner_client_id,
    p_tank_id, p_canister_id,
    NOW(), 'Inseminação Artificial (IATF)',
    COALESCE(p_notes, '') || CASE WHEN p_inseminator_name IS NOT NULL THEN ' | Inseminador: ' || p_inseminator_name ELSE '' END,
    p_reference_type, p_reference_id,
    p_idempotency_key, p_created_by, auth.uid()
  ) RETURNING id INTO v_movement_id;

  RETURN v_movement_id;
END;
$$;

-- ----------------------------------------------------------------------------
-- 7. RPCS DE RESERVA E TRÂNSITO DE CAMPO
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_reserve_genetic_doses(
  p_organization_id UUID,
  p_farm_id UUID,
  p_lot_id UUID,
  p_batch_id UUID,
  p_tank_id UUID,
  p_canister_id UUID,
  p_owner_client_id UUID,
  p_quantity INT,
  p_expires_at TIMESTAMPTZ DEFAULT (NOW() + INTERVAL '72 hours'),
  p_reason VARCHAR DEFAULT 'Reserva para lote IATF',
  p_idempotency_key VARCHAR DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_res_id UUID;
  v_balance public.genetic_inventory_balances%ROWTYPE;
  v_free INT;
BEGIN
  IF NOT public.has_org_role(p_organization_id, ARRAY['admin', 'veterinarian', 'operator']) THEN
    RAISE EXCEPTION 'Acesso negado ou permissão insuficiente para reservar doses.';
  END IF;

  PERFORM public.assert_org_farm_access(p_organization_id, p_farm_id);
  PERFORM public.fn_assert_genetic_position_coherence(p_organization_id, p_farm_id, p_batch_id, p_tank_id, p_canister_id, p_owner_client_id);

  IF p_quantity <= 0 THEN
    RAISE EXCEPTION 'A quantidade reservada deve ser positiva.';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT id INTO v_res_id FROM public.genetic_inventory_reservations
    WHERE idempotency_key = p_idempotency_key AND organization_id = p_organization_id;
    IF v_res_id IS NOT NULL THEN
      RETURN jsonb_build_object('reservation_id', v_res_id, 'idempotent', true);
    END IF;
  END IF;

  SELECT * INTO v_balance
  FROM public.genetic_inventory_balances
  WHERE organization_id = p_organization_id
    AND farm_id = p_farm_id
    AND batch_id = p_batch_id
    AND tank_id = p_tank_id
    AND canister_id = p_canister_id
    AND owner_client_id IS NOT DISTINCT FROM p_owner_client_id
  FOR UPDATE;

  v_free := COALESCE(v_balance.quantity_available - v_balance.quantity_reserved - v_balance.quantity_in_transit, 0);
  IF v_balance.id IS NULL OR v_free < p_quantity THEN
    RAISE EXCEPTION 'Saldo livre insuficiente para reserva. Livre: %, Solicitado: %.', v_free, p_quantity;
  END IF;

  UPDATE public.genetic_inventory_balances
  SET quantity_reserved = quantity_reserved + p_quantity,
      version = version + 1,
      updated_at = NOW()
  WHERE id = v_balance.id;

  INSERT INTO public.genetic_inventory_reservations (
    organization_id, farm_id, lot_id, batch_id, tank_id, canister_id,
    owner_client_id, quantity_reserved, expires_at, reason, idempotency_key, created_by_user_id
  ) VALUES (
    p_organization_id, p_farm_id, p_lot_id, p_batch_id, p_tank_id, p_canister_id,
    p_owner_client_id, p_quantity, p_expires_at, p_reason, p_idempotency_key, auth.uid()
  ) RETURNING id INTO v_res_id;

  INSERT INTO public.genetic_inventory_movements (
    organization_id, farm_id, movement_type, material_type, batch_id, quantity, owner_client_id,
    source_tank_id, source_canister_id, reference_type, reference_id, reason, idempotency_key,
    created_by, created_by_user_id
  ) VALUES (
    p_organization_id, p_farm_id, 'RESERVATION', 'SEMEN', p_batch_id, p_quantity, p_owner_client_id,
    p_tank_id, p_canister_id, 'genetic_inventory_reservations', v_res_id, p_reason,
    CASE WHEN p_idempotency_key IS NOT NULL THEN 'res:' || p_idempotency_key ELSE NULL END,
    COALESCE(auth.uid()::text, 'Sistema'), auth.uid()
  );

  RETURN jsonb_build_object('reservation_id', v_res_id, 'quantity_free_after', v_free - p_quantity);
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_release_genetic_reservation(
  p_reservation_id UUID,
  p_reason VARCHAR DEFAULT 'Liberação de reserva'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_res public.genetic_inventory_reservations%ROWTYPE;
  v_remaining INT;
BEGIN
  SELECT * INTO v_res FROM public.genetic_inventory_reservations WHERE id = p_reservation_id FOR UPDATE;
  IF v_res.id IS NULL THEN
    RAISE EXCEPTION 'Reserva não encontrada.';
  END IF;

  IF NOT public.has_org_role(v_res.organization_id, ARRAY['admin', 'veterinarian', 'operator']) THEN
    RAISE EXCEPTION 'Acesso negado para liberar reserva.';
  END IF;

  v_remaining := v_res.quantity_reserved - v_res.quantity_consumed - v_res.quantity_released;
  IF v_remaining <= 0 OR v_res.status <> 'active' THEN
    RETURN jsonb_build_object('reservation_id', v_res.id, 'released', 0, 'status', v_res.status);
  END IF;

  UPDATE public.genetic_inventory_balances
  SET quantity_reserved = GREATEST(0, quantity_reserved - v_remaining),
      version = version + 1,
      updated_at = NOW()
  WHERE organization_id = v_res.organization_id
    AND farm_id = v_res.farm_id
    AND batch_id = v_res.batch_id
    AND tank_id = v_res.tank_id
    AND canister_id = v_res.canister_id
    AND owner_client_id IS NOT DISTINCT FROM v_res.owner_client_id;

  UPDATE public.genetic_inventory_reservations
  SET quantity_released = quantity_released + v_remaining,
      status = CASE WHEN v_res.expires_at IS NOT NULL AND v_res.expires_at <= NOW() THEN 'expired' ELSE 'released' END,
      updated_at = NOW()
  WHERE id = v_res.id;

  INSERT INTO public.genetic_inventory_movements (
    organization_id, farm_id, movement_type, material_type, batch_id, quantity, owner_client_id,
    destination_tank_id, destination_canister_id, reference_type, reference_id, reason,
    created_by, created_by_user_id
  ) VALUES (
    v_res.organization_id, v_res.farm_id, 'RESERVATION_RELEASE', 'SEMEN', v_res.batch_id, v_remaining, v_res.owner_client_id,
    v_res.tank_id, v_res.canister_id, 'genetic_inventory_reservations', v_res.id, COALESCE(p_reason, 'Liberação de reserva'),
    COALESCE(auth.uid()::text, 'Sistema'), auth.uid()
  );

  RETURN jsonb_build_object('reservation_id', v_res.id, 'released', v_remaining);
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_dispatch_genetic_to_field(
  p_organization_id UUID,
  p_farm_id UUID,
  p_lot_id UUID,
  p_batch_id UUID,
  p_tank_id UUID,
  p_canister_id UUID,
  p_owner_client_id UUID,
  p_quantity INT,
  p_recipient_name VARCHAR DEFAULT NULL,
  p_reason VARCHAR DEFAULT 'Retirada para campo (em trânsito)',
  p_idempotency_key VARCHAR DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_transit_id UUID;
  v_balance public.genetic_inventory_balances%ROWTYPE;
  v_free INT;
BEGIN
  IF NOT public.has_org_role(p_organization_id, ARRAY['admin', 'veterinarian', 'operator']) THEN
    RAISE EXCEPTION 'Acesso negado para retirada em trânsito.';
  END IF;

  PERFORM public.assert_org_farm_access(p_organization_id, p_farm_id);
  PERFORM public.fn_assert_genetic_position_coherence(p_organization_id, p_farm_id, p_batch_id, p_tank_id, p_canister_id, p_owner_client_id);

  IF p_quantity <= 0 THEN
    RAISE EXCEPTION 'A quantidade para retirada em trânsito deve ser positiva.';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT id INTO v_transit_id FROM public.genetic_field_transits
    WHERE idempotency_key = p_idempotency_key AND organization_id = p_organization_id;
    IF v_transit_id IS NOT NULL THEN
      RETURN jsonb_build_object('transit_id', v_transit_id, 'idempotent', true);
    END IF;
  END IF;

  SELECT * INTO v_balance
  FROM public.genetic_inventory_balances
  WHERE organization_id = p_organization_id
    AND farm_id = p_farm_id
    AND batch_id = p_batch_id
    AND tank_id = p_tank_id
    AND canister_id = p_canister_id
    AND owner_client_id IS NOT DISTINCT FROM p_owner_client_id
  FOR UPDATE;

  v_free := COALESCE(v_balance.quantity_available - v_balance.quantity_reserved - v_balance.quantity_in_transit, 0);
  IF v_balance.id IS NULL OR v_free < p_quantity THEN
    RAISE EXCEPTION 'Saldo livre insuficiente para retirada em trânsito. Livre: %, Solicitado: %.', v_free, p_quantity;
  END IF;

  -- Estado em trânsito NÃO baixa físico; apenas reduz disponível livre
  UPDATE public.genetic_inventory_balances
  SET quantity_in_transit = quantity_in_transit + p_quantity,
      version = version + 1,
      updated_at = NOW()
  WHERE id = v_balance.id;

  INSERT INTO public.genetic_field_transits (
    organization_id, farm_id, lot_id, batch_id, tank_id, canister_id,
    owner_client_id, quantity_dispatched, recipient_name, reason, idempotency_key, created_by_user_id
  ) VALUES (
    p_organization_id, p_farm_id, p_lot_id, p_batch_id, p_tank_id, p_canister_id,
    p_owner_client_id, p_quantity, p_recipient_name, p_reason, p_idempotency_key, auth.uid()
  ) RETURNING id INTO v_transit_id;

  INSERT INTO public.genetic_inventory_movements (
    organization_id, farm_id, movement_type, material_type, batch_id, quantity, owner_client_id,
    source_tank_id, source_canister_id, reference_type, reference_id, reason, idempotency_key,
    created_by, created_by_user_id
  ) VALUES (
    p_organization_id, p_farm_id, 'TRANSIT_OUT', 'SEMEN', p_batch_id, p_quantity, p_owner_client_id,
    p_tank_id, p_canister_id, 'genetic_field_transits', v_transit_id, p_reason,
    CASE WHEN p_idempotency_key IS NOT NULL THEN 'tr_out:' || p_idempotency_key ELSE NULL END,
    COALESCE(p_recipient_name, auth.uid()::text, 'Sistema'), auth.uid()
  );

  RETURN jsonb_build_object(
    'transit_id', v_transit_id,
    'quantity_physical', v_balance.quantity_available,
    'quantity_in_transit', v_balance.quantity_in_transit + p_quantity,
    'quantity_free_after', v_free - p_quantity
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_return_genetic_from_field(
  p_transit_id UUID,
  p_quantity_return INT,
  p_reason VARCHAR DEFAULT 'Devolução de doses não usadas em campo',
  p_idempotency_key VARCHAR DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_tr public.genetic_field_transits%ROWTYPE;
  v_remaining INT;
  v_mov_id UUID;
BEGIN
  IF p_quantity_return <= 0 THEN
    RAISE EXCEPTION 'Quantidade de devolução deve ser positiva.';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT id INTO v_mov_id FROM public.genetic_inventory_movements
    WHERE idempotency_key = 'tr_ret:' || p_idempotency_key;
    IF v_mov_id IS NOT NULL THEN
      RETURN jsonb_build_object('transit_id', p_transit_id, 'movement_id', v_mov_id, 'idempotent', true);
    END IF;
  END IF;

  SELECT * INTO v_tr FROM public.genetic_field_transits WHERE id = p_transit_id FOR UPDATE;
  IF v_tr.id IS NULL THEN
    RAISE EXCEPTION 'Registro de trânsito não encontrado.';
  END IF;

  IF NOT public.has_org_role(v_tr.organization_id, ARRAY['admin', 'veterinarian', 'operator']) THEN
    RAISE EXCEPTION 'Acesso negado para devolução de trânsito.';
  END IF;

  v_remaining := v_tr.quantity_dispatched - v_tr.quantity_consumed - v_tr.quantity_returned;
  IF v_remaining < p_quantity_return THEN
    RAISE EXCEPTION 'Quantidade a devolver (%) excede saldo em trânsito (%).', p_quantity_return, v_remaining;
  END IF;

  UPDATE public.genetic_inventory_balances
  SET quantity_in_transit = quantity_in_transit - p_quantity_return,
      version = version + 1,
      updated_at = NOW()
  WHERE organization_id = v_tr.organization_id
    AND farm_id = v_tr.farm_id
    AND batch_id = v_tr.batch_id
    AND tank_id = v_tr.tank_id
    AND canister_id = v_tr.canister_id
    AND owner_client_id IS NOT DISTINCT FROM v_tr.owner_client_id;

  UPDATE public.genetic_field_transits
  SET quantity_returned = quantity_returned + p_quantity_return,
      status = CASE
        WHEN quantity_consumed + quantity_returned + p_quantity_return >= quantity_dispatched AND quantity_consumed = 0 THEN 'returned'
        WHEN quantity_consumed + quantity_returned + p_quantity_return >= quantity_dispatched THEN 'settled'
        ELSE 'in_transit'
      END,
      settled_at = CASE
        WHEN quantity_consumed + quantity_returned + p_quantity_return >= quantity_dispatched THEN NOW()
        ELSE settled_at
      END,
      updated_at = NOW()
  WHERE id = v_tr.id;

  INSERT INTO public.genetic_inventory_movements (
    organization_id, farm_id, movement_type, material_type, batch_id, quantity, owner_client_id,
    destination_tank_id, destination_canister_id, reference_type, reference_id, reason, idempotency_key,
    created_by, created_by_user_id
  ) VALUES (
    v_tr.organization_id, v_tr.farm_id, 'TRANSIT_RETURN', 'SEMEN', v_tr.batch_id, p_quantity_return, v_tr.owner_client_id,
    v_tr.tank_id, v_tr.canister_id, 'genetic_field_transits', v_tr.id, COALESCE(p_reason, 'Devolução de campo'),
    CASE WHEN p_idempotency_key IS NOT NULL THEN 'tr_ret:' || p_idempotency_key ELSE NULL END,
    COALESCE(auth.uid()::text, 'Sistema'), auth.uid()
  ) RETURNING id INTO v_mov_id;

  RETURN jsonb_build_object('transit_id', v_tr.id, 'returned', p_quantity_return, 'remaining_in_transit', v_remaining - p_quantity_return, 'movement_id', v_mov_id);
END;
$$;

