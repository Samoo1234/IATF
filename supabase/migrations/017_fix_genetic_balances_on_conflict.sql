-- ============================================================================
-- MIGRATION 017: ALINHAR ON CONFLICT DAS RPCS GENÉTICAS AO ÍNDICE uq_genetic_balances
-- ============================================================================

CREATE UNIQUE INDEX IF NOT EXISTS uq_genetic_balances
  ON public.genetic_inventory_balances (farm_id, batch_id, tank_id, canister_id, owner_client_id)
  NULLS NOT DISTINCT;

-- A. Entrada de Material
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
    PERFORM public.assert_org_farm_access(p_organization_id, p_farm_id);

    IF p_quantity <= 0 THEN
        RAISE EXCEPTION 'A quantidade para entrada deve ser estritamente positiva.';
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
        occurred_at, reason, notes, idempotency_key, created_by
    ) VALUES (
        p_organization_id, p_farm_id, 'INBOUND', p_material_type,
        p_batch_id, p_quantity, p_owner_client_id,
        p_tank_id, p_canister_id,
        COALESCE(p_occurred_at, NOW()), p_reason, p_notes, p_idempotency_key, p_created_by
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

    RETURN v_movement_id;
END;
$$;

-- C. Transferência Atômica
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
    p_occurred_at TIMESTAMPTZ DEFAULT NOW()
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_transfer_group_id UUID := gen_random_uuid();
    v_source_balance_id UUID;
    v_source_qty INT;
    v_client_uuid UUID;
BEGIN
    PERFORM public.assert_org_farm_access(p_organization_id, p_farm_id);

    IF p_quantity <= 0 THEN
        RAISE EXCEPTION 'A quantidade para transferência deve ser maior que zero.';
    END IF;

    IF p_source_tank_id = p_dest_tank_id AND p_source_canister_id = p_dest_canister_id THEN
        RAISE EXCEPTION 'A localização de origem não pode ser idêntica à de destino.';
    END IF;

    v_client_uuid := COALESCE(p_owner_client_id, '00000000-0000-0000-0000-000000000000'::uuid);

    SELECT id, quantity_available INTO v_source_balance_id, v_source_qty
    FROM public.genetic_inventory_balances
    WHERE organization_id = p_organization_id
      AND farm_id = p_farm_id
      AND batch_id = p_batch_id
      AND tank_id = p_source_tank_id
      AND canister_id = p_source_canister_id
      AND COALESCE(owner_client_id, '00000000-0000-0000-0000-000000000000'::uuid) = v_client_uuid
    FOR UPDATE;

    IF v_source_balance_id IS NULL THEN
        RAISE EXCEPTION 'Origem não possui registro de saldo para este lote.';
    END IF;

    IF v_source_qty < p_quantity THEN
        RAISE EXCEPTION 'Saldo insuficiente na origem para transferir. Disponível: %, Solicitado: %', v_source_qty, p_quantity;
    END IF;

    UPDATE public.genetic_inventory_balances
    SET quantity_available = quantity_available - p_quantity,
        last_movement_at = COALESCE(p_occurred_at, NOW()),
        version = version + 1,
        updated_at = NOW()
    WHERE id = v_source_balance_id;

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
        transfer_group_id, occurred_at, reason, notes, created_by
    ) VALUES
    (
        p_organization_id, p_farm_id, 'TRANSFER_OUT', p_material_type,
        p_batch_id, p_quantity, p_owner_client_id,
        p_source_tank_id, p_source_canister_id,
        p_dest_tank_id, p_dest_canister_id,
        v_transfer_group_id, COALESCE(p_occurred_at, NOW()), p_reason, p_notes, p_created_by
    ),
    (
        p_organization_id, p_farm_id, 'TRANSFER_IN', p_material_type,
        p_batch_id, p_quantity, p_owner_client_id,
        p_source_tank_id, p_source_canister_id,
        p_dest_tank_id, p_dest_canister_id,
        v_transfer_group_id, COALESCE(p_occurred_at, NOW()), p_reason, p_notes, p_created_by
    );

    RETURN v_transfer_group_id;
END;
$$;

-- E. Ajuste / Perda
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
    p_created_by VARCHAR
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_movement_id UUID;
    v_mov_type VARCHAR(30);
    v_balance_id UUID;
    v_current_qty INT;
    v_client_uuid UUID;
BEGIN
    PERFORM public.assert_org_farm_access(p_organization_id, p_farm_id);

    IF p_quantity <= 0 THEN
        RAISE EXCEPTION 'A quantidade deve ser estritamente positiva.';
    END IF;

    IF p_reason IS NULL OR TRIM(p_reason) = '' THEN
        RAISE EXCEPTION 'O motivo do ajuste/perda é obrigatório.';
    END IF;

    IF p_is_loss THEN
        v_mov_type := 'LOSS';
    ELSIF p_is_positive THEN
        v_mov_type := 'ADJUSTMENT_POSITIVE';
    ELSE
        v_mov_type := 'ADJUSTMENT_NEGATIVE';
    END IF;

    v_client_uuid := COALESCE(p_owner_client_id, '00000000-0000-0000-0000-000000000000'::uuid);

    IF NOT p_is_positive THEN
        SELECT id, quantity_available INTO v_balance_id, v_current_qty
        FROM public.genetic_inventory_balances
        WHERE organization_id = p_organization_id
          AND farm_id = p_farm_id
          AND batch_id = p_batch_id
          AND tank_id = p_tank_id
          AND canister_id = p_canister_id
          AND COALESCE(owner_client_id, '00000000-0000-0000-0000-000000000000'::uuid) = v_client_uuid
        FOR UPDATE;

        IF v_balance_id IS NULL OR v_current_qty < p_quantity THEN
            RAISE EXCEPTION 'Saldo insuficiente para ajuste negativo/perda. Disponível: %, Solicitado: %', COALESCE(v_current_qty, 0), p_quantity;
        END IF;

        UPDATE public.genetic_inventory_balances
        SET quantity_available = quantity_available - p_quantity,
            last_movement_at = NOW(),
            version = version + 1,
            updated_at = NOW()
        WHERE id = v_balance_id;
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
        occurred_at, reason, notes, created_by
    ) VALUES (
        p_organization_id, p_farm_id, v_mov_type, p_material_type,
        p_batch_id, p_quantity, p_owner_client_id,
        CASE WHEN NOT p_is_positive THEN p_tank_id ELSE NULL END,
        CASE WHEN NOT p_is_positive THEN p_canister_id ELSE NULL END,
        CASE WHEN p_is_positive THEN p_tank_id ELSE NULL END,
        CASE WHEN p_is_positive THEN p_canister_id ELSE NULL END,
        NOW(), p_reason, p_notes, p_created_by
    ) RETURNING id INTO v_movement_id;

    RETURN v_movement_id;
END;
$$;

-- F. Estorno Seguro
CREATE OR REPLACE FUNCTION public.fn_process_genetic_reversal(
    p_organization_id UUID,
    p_farm_id UUID,
    p_movement_id UUID,
    p_reason VARCHAR,
    p_created_by VARCHAR
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_orig public.genetic_inventory_movements%ROWTYPE;
    v_reversal_id UUID;
    v_balance_id UUID;
    v_current_qty INT;
    v_client_uuid UUID;
BEGIN
    PERFORM public.assert_org_farm_access(p_organization_id, p_farm_id);

    IF p_reason IS NULL OR TRIM(p_reason) = '' THEN
        RAISE EXCEPTION 'A justificativa do estorno é obrigatória.';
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

    IF v_orig.movement_type = 'REVERSAL' THEN
        RAISE EXCEPTION 'Não é possível estornar um estorno.';
    END IF;

    IF EXISTS (SELECT 1 FROM public.genetic_inventory_movements WHERE reversed_movement_id = p_movement_id) THEN
        RAISE EXCEPTION 'Esta movimentação já foi estornada anteriormente.';
    END IF;

    v_client_uuid := COALESCE(v_orig.owner_client_id, '00000000-0000-0000-0000-000000000000'::uuid);

    IF v_orig.movement_type IN ('INBOUND', 'ADJUSTMENT_POSITIVE') THEN
        SELECT id, quantity_available INTO v_balance_id, v_current_qty
        FROM public.genetic_inventory_balances
        WHERE organization_id = p_organization_id
          AND farm_id = p_farm_id
          AND batch_id = v_orig.batch_id
          AND tank_id = v_orig.destination_tank_id
          AND canister_id = v_orig.destination_canister_id
          AND COALESCE(owner_client_id, '00000000-0000-0000-0000-000000000000'::uuid) = v_client_uuid
        FOR UPDATE;

        IF v_balance_id IS NULL OR v_current_qty < v_orig.quantity THEN
            RAISE EXCEPTION 'Não é possível estornar: as doses já foram utilizadas ou movimentadas (saldo remanescente: %).', COALESCE(v_current_qty, 0);
        END IF;

        UPDATE public.genetic_inventory_balances
        SET quantity_available = quantity_available - v_orig.quantity,
            last_movement_at = NOW(),
            version = version + 1,
            updated_at = NOW()
        WHERE id = v_balance_id;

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
        SELECT id, quantity_available INTO v_balance_id, v_current_qty
        FROM public.genetic_inventory_balances
        WHERE organization_id = p_organization_id
          AND farm_id = p_farm_id
          AND batch_id = v_orig.batch_id
          AND tank_id = v_orig.destination_tank_id
          AND canister_id = v_orig.destination_canister_id
          AND COALESCE(owner_client_id, '00000000-0000-0000-0000-000000000000'::uuid) = v_client_uuid
        FOR UPDATE;

        IF v_balance_id IS NULL OR v_current_qty < v_orig.quantity THEN
            RAISE EXCEPTION 'Não é possível estornar transferência: saldo no destino insuficiente (%).', COALESCE(v_current_qty, 0);
        END IF;

        UPDATE public.genetic_inventory_balances
        SET quantity_available = quantity_available - v_orig.quantity,
            last_movement_at = NOW(),
            version = version + 1,
            updated_at = NOW()
        WHERE id = v_balance_id;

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
        reversed_movement_id, occurred_at, reason, notes, created_by
    ) VALUES (
        p_organization_id, p_farm_id, 'REVERSAL', v_orig.material_type,
        v_orig.batch_id, v_orig.quantity, v_orig.owner_client_id,
        v_orig.destination_tank_id, v_orig.destination_canister_id,
        v_orig.source_tank_id, v_orig.source_canister_id,
        p_movement_id, NOW(), p_reason, 'Estorno referente ao movimento ' || p_movement_id::text, p_created_by
    ) RETURNING id INTO v_reversal_id;

    RETURN v_reversal_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_process_genetic_inbound(UUID, UUID, UUID, VARCHAR, UUID, UUID, UUID, INT, VARCHAR, TEXT, VARCHAR, TIMESTAMPTZ, VARCHAR) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_process_genetic_inbound(UUID, UUID, UUID, VARCHAR, UUID, UUID, UUID, INT, VARCHAR, TEXT, VARCHAR, TIMESTAMPTZ, VARCHAR) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.fn_process_genetic_transfer(UUID, UUID, UUID, VARCHAR, UUID, UUID, UUID, UUID, UUID, INT, VARCHAR, TEXT, VARCHAR, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_process_genetic_transfer(UUID, UUID, UUID, VARCHAR, UUID, UUID, UUID, UUID, UUID, INT, VARCHAR, TEXT, VARCHAR, TIMESTAMPTZ) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.fn_process_genetic_adjustment(UUID, UUID, UUID, VARCHAR, UUID, UUID, UUID, INT, BOOLEAN, BOOLEAN, VARCHAR, TEXT, VARCHAR) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_process_genetic_adjustment(UUID, UUID, UUID, VARCHAR, UUID, UUID, UUID, INT, BOOLEAN, BOOLEAN, VARCHAR, TEXT, VARCHAR) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.fn_process_genetic_reversal(UUID, UUID, UUID, VARCHAR, VARCHAR) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_process_genetic_reversal(UUID, UUID, UUID, VARCHAR, VARCHAR) TO authenticated, service_role;
