-- ----------------------------------------------------------------------------
-- 8. RPCS TRANSACIONAIS DE IA (LOTE, INDIVIDUAL E ESTORNO/REMOÇÃO)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_execute_lot_ia_batch(
  p_lot_id UUID,
  p_execution_date DATE,
  p_default_inseminator_name VARCHAR DEFAULT NULL,
  p_notes TEXT DEFAULT NULL,
  p_items JSONB DEFAULT '[]'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_lot RECORD;
  v_main_farm_id UUID;
  v_item JSONB;
  v_results JSONB := '[]'::jsonb;
  v_consumed_count INT := 0;
  v_idempotent_count INT := 0;
  v_blocked_count INT := 0;

  v_animal_id UUID;
  v_lot_animal_id UUID;
  v_bull_id UUID;
  v_batch_id UUID;
  v_tank_id UUID;
  v_canister_id UUID;
  v_owner_client_id UUID;
  v_event_id UUID;
  v_transit_id UUID;
  v_reservation_id UUID;
  v_inseminator VARCHAR(255);
  v_ecc_ia NUMERIC;
  v_item_notes TEXT;

  v_la RECORD;
  v_batch RECORD;
  v_old_mov RECORD;
  v_existing_event RECORD;
  v_bal RECORD;
  v_tr RECORD;
  v_res RECORD;
  v_new_mov_id UUID;
  v_rev_mov_id UUID;
  v_mgmt_id UUID;
  v_free INT;
  v_ia_worked_count INT;
  v_stock_farm_id UUID;
  v_is_swap BOOLEAN;
  v_err_msg TEXT;
BEGIN
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RETURN jsonb_build_object(
      'success', false,
      'partial', false,
      'consumed_count', 0,
      'idempotent_count', 0,
      'blocked_count', 0,
      'error', 'Nenhum item informado para IA.',
      'items', '[]'::jsonb
    );
  END IF;

  SELECT * INTO v_lot FROM public.iatf_lots WHERE id = p_lot_id;
  IF v_lot.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'partial', false, 'consumed_count', 0, 'idempotent_count', 0, 'blocked_count', 0, 'error', 'Lote não encontrado.', 'items', '[]'::jsonb);
  END IF;

  IF NOT public.has_org_role(v_lot.organization_id, ARRAY['admin', 'veterinarian', 'operator']) THEN
    RAISE EXCEPTION 'Acesso negado ou permissão insuficiente para registrar IA neste lote.';
  END IF;

  v_main_farm_id := public.fn_resolve_main_farm_id(v_lot.organization_id);

  -- Processar itens ordenados por animal_id para evitar deadlock em concorrência
  FOR v_item IN
    SELECT value
    FROM jsonb_array_elements(p_items)
    ORDER BY COALESCE(value->>'animal_id', ''), COALESCE(value->>'lot_animal_id', '')
  LOOP
    v_animal_id := NULLIF(v_item->>'animal_id', '')::uuid;
    v_lot_animal_id := NULLIF(v_item->>'lot_animal_id', '')::uuid;
    v_bull_id := NULLIF(v_item->>'bull_id', '')::uuid;
    v_batch_id := NULLIF(v_item->>'genetic_material_batch_id', '')::uuid;
    v_tank_id := NULLIF(v_item->>'tank_id', '')::uuid;
    v_canister_id := NULLIF(v_item->>'canister_id', '')::uuid;
    v_owner_client_id := NULLIF(v_item->>'owner_client_id', '')::uuid;
    v_event_id := COALESCE(NULLIF(v_item->>'event_id', '')::uuid, gen_random_uuid());
    v_transit_id := NULLIF(v_item->>'transit_id', '')::uuid;
    v_reservation_id := NULLIF(v_item->>'reservation_id', '')::uuid;
    v_inseminator := COALESCE(NULLIF(btrim(v_item->>'inseminator_name'), ''), p_default_inseminator_name);
    v_ecc_ia := NULLIF(v_item->>'ecc_ia', '')::numeric;
    v_item_notes := NULLIF(v_item->>'notes', '');
    v_is_swap := false;
    v_new_mov_id := NULL;
    v_rev_mov_id := NULL;

    BEGIN
      -- 1. Validar obrigatoriedade da referência direta da fonte única
      IF v_batch_id IS NULL OR v_tank_id IS NULL OR v_canister_id IS NULL THEN
        RAISE EXCEPTION 'INELIGIBLE:Partida genética, botijão e caneca são obrigatórios.';
      END IF;

      -- 2. Travar vínculo da matriz no lote
      SELECT la.*, a.tag_number, a.status AS animal_status
      INTO v_la
      FROM public.iatf_lot_animals la
      JOIN public.animals a ON a.id = la.animal_id
      WHERE la.lot_id = p_lot_id
        AND (la.id = v_lot_animal_id OR (v_lot_animal_id IS NULL AND la.animal_id = v_animal_id))
      FOR UPDATE OF la;

      IF v_la.id IS NULL THEN
        RAISE EXCEPTION 'INELIGIBLE:Matriz não pertence a este lote.';
      END IF;
      v_animal_id := v_la.animal_id;
      v_lot_animal_id := v_la.id;

      IF v_la.animal_status <> 'active' THEN
        RAISE EXCEPTION 'INELIGIBLE:Matriz inativa/descartada.';
      END IF;

      IF NOT v_la.is_active_cycle OR v_la.cycle_state NOT IN ('em_protocolo', 'inseminada') THEN
        RAISE EXCEPTION 'CONFLICT:Matriz fora de ciclo elegível para IA (estado: %).', v_la.cycle_state;
      END IF;

      -- 3. Validar idempotência por ia_event_id
      SELECT * INTO v_existing_event
      FROM public.genetic_inventory_movements
      WHERE ia_event_id = v_event_id
        AND movement_type = 'USAGE'
      LIMIT 1;

      IF v_existing_event.id IS NOT NULL THEN
        IF v_existing_event.lot_animal_id IS DISTINCT FROM v_lot_animal_id THEN
          RAISE EXCEPTION 'CONFLICT:event_id já utilizado em outra matriz.';
        END IF;

        v_idempotent_count := v_idempotent_count + 1;
        v_results := v_results || jsonb_build_object(
          'animal_id', v_animal_id,
          'lot_animal_id', v_lot_animal_id,
          'tag_number', v_la.tag_number,
          'status', 'idempotent',
          'movement_id', v_existing_event.id,
          'event_id', v_event_id,
          'reason', 'Evento de IA já processado anteriormente (nenhuma dose adicional baixada).'
        );
        CONTINUE;
      END IF;

      -- 4. Validar partida genética e touro
      SELECT gmb.id, gmb.organization_id, gmb.farm_id, gm.type, gm.sire_id
      INTO v_batch
      FROM public.genetic_material_batches gmb
      JOIN public.genetic_materials gm ON gm.id = gmb.material_id
      WHERE gmb.id = v_batch_id
        AND gmb.active = true
        AND gm.active = true;

      IF v_batch.id IS NULL OR v_batch.organization_id <> v_lot.organization_id THEN
        RAISE EXCEPTION 'INELIGIBLE:Partida genética não encontrada nesta organização.';
      END IF;

      IF v_batch.type <> 'SEMEN' THEN
        RAISE EXCEPTION 'INELIGIBLE:Material selecionado não é sêmen.';
      END IF;

      IF v_bull_id IS NOT NULL AND v_batch.sire_id IS NOT NULL AND v_batch.sire_id <> v_bull_id THEN
        RAISE EXCEPTION 'INELIGIBLE:Partida genética não corresponde ao touro selecionado.';
      END IF;
      v_bull_id := COALESCE(v_bull_id, v_batch.sire_id);

      v_stock_farm_id := v_batch.farm_id;
      IF v_stock_farm_id <> v_lot.farm_id AND (v_main_farm_id IS NULL OR v_stock_farm_id <> v_main_farm_id) THEN
        RAISE EXCEPTION 'INELIGIBLE:Partida pertence a outra fazenda não centralizadora.';
      END IF;

      PERFORM public.fn_assert_genetic_position_coherence(
        v_lot.organization_id, v_stock_farm_id, v_batch_id, v_tank_id, v_canister_id, v_owner_client_id
      );

      -- 5. Mesmo vínculo de estoque já consumido = idempotente (apenas atualiza metadados)
      IF v_la.ia_usage_movement_id IS NOT NULL
         AND v_la.genetic_material_batch_id = v_batch_id
         AND v_la.genetic_tank_id = v_tank_id
         AND v_la.genetic_canister_id = v_canister_id
         AND v_la.genetic_owner_client_id IS NOT DISTINCT FROM v_owner_client_id THEN

        UPDATE public.iatf_lot_animals
        SET inseminator_name = COALESCE(v_inseminator, inseminator_name),
            ecc_ia = COALESCE(v_ecc_ia, ecc_ia),
            notes = COALESCE(v_item_notes, notes),
            ia_executed_at = COALESCE(p_execution_date, ia_executed_at),
            updated_at = NOW()
        WHERE id = v_lot_animal_id;

        v_idempotent_count := v_idempotent_count + 1;
        v_results := v_results || jsonb_build_object(
          'animal_id', v_animal_id,
          'lot_animal_id', v_lot_animal_id,
          'tag_number', v_la.tag_number,
          'status', 'idempotent',
          'movement_id', v_la.ia_usage_movement_id,
          'event_id', v_la.ia_event_id,
          'reason', 'IA já registrada com esta mesma partida/posição/proprietário (nenhuma dose adicional baixada).'
        );
        CONTINUE;
      END IF;

      -- 6. Troca de partida/posição/proprietário (A -> B): debita B primeiro, depois estorna A
      IF v_la.ia_usage_movement_id IS NOT NULL THEN
        v_is_swap := true;
      END IF;

      -- 7. Baixa de 1 dose (trânsito, reserva ou saldo livre) — proprietário EXATO
      IF v_transit_id IS NOT NULL THEN
        SELECT * INTO v_tr
        FROM public.genetic_field_transits
        WHERE id = v_transit_id
          AND organization_id = v_lot.organization_id
          AND batch_id = v_batch_id
          AND tank_id = v_tank_id
          AND canister_id = v_canister_id
          AND owner_client_id IS NOT DISTINCT FROM v_owner_client_id
        FOR UPDATE;

        IF v_tr.id IS NULL OR (v_tr.quantity_dispatched - v_tr.quantity_consumed - v_tr.quantity_returned) < 1 THEN
          RAISE EXCEPTION 'NO_STOCK:Saldo em trânsito insuficiente ou incompatível com a partida/proprietário.';
        END IF;

        SELECT * INTO v_bal
        FROM public.genetic_inventory_balances
        WHERE organization_id = v_lot.organization_id
          AND farm_id = v_stock_farm_id
          AND batch_id = v_batch_id
          AND tank_id = v_tank_id
          AND canister_id = v_canister_id
          AND owner_client_id IS NOT DISTINCT FROM v_owner_client_id
        FOR UPDATE;

        IF v_bal.id IS NULL OR v_bal.quantity_in_transit < 1 OR v_bal.quantity_available < 1 THEN
          RAISE EXCEPTION 'NO_STOCK:Saldo físico/em trânsito inconsistente para baixa.';
        END IF;

        UPDATE public.genetic_inventory_balances
        SET quantity_available = quantity_available - 1,
            quantity_in_transit = quantity_in_transit - 1,
            last_movement_at = NOW(),
            version = version + 1,
            updated_at = NOW()
        WHERE id = v_bal.id;

        UPDATE public.genetic_field_transits
        SET quantity_consumed = quantity_consumed + 1,
            status = CASE WHEN quantity_consumed + 1 + quantity_returned >= quantity_dispatched THEN 'settled' ELSE 'in_transit' END,
            settled_at = CASE WHEN quantity_consumed + 1 + quantity_returned >= quantity_dispatched THEN NOW() ELSE settled_at END,
            updated_at = NOW()
        WHERE id = v_tr.id;

      ELSIF v_reservation_id IS NOT NULL THEN
        SELECT * INTO v_res
        FROM public.genetic_inventory_reservations
        WHERE id = v_reservation_id
          AND organization_id = v_lot.organization_id
          AND batch_id = v_batch_id
          AND tank_id = v_tank_id
          AND canister_id = v_canister_id
          AND owner_client_id IS NOT DISTINCT FROM v_owner_client_id
        FOR UPDATE;

        IF v_res.id IS NULL OR v_res.status <> 'active'
           OR (v_res.expires_at IS NOT NULL AND v_res.expires_at <= NOW())
           OR (v_res.quantity_reserved - v_res.quantity_consumed - v_res.quantity_released) < 1 THEN
          RAISE EXCEPTION 'NO_STOCK:Reserva inválida, expirada ou sem saldo disponível.';
        END IF;

        SELECT * INTO v_bal
        FROM public.genetic_inventory_balances
        WHERE organization_id = v_lot.organization_id
          AND farm_id = v_stock_farm_id
          AND batch_id = v_batch_id
          AND tank_id = v_tank_id
          AND canister_id = v_canister_id
          AND owner_client_id IS NOT DISTINCT FROM v_owner_client_id
        FOR UPDATE;

        IF v_bal.id IS NULL OR v_bal.quantity_reserved < 1 OR v_bal.quantity_available < 1 THEN
          RAISE EXCEPTION 'NO_STOCK:Saldo físico/reservado inconsistente para baixa.';
        END IF;

        UPDATE public.genetic_inventory_balances
        SET quantity_available = quantity_available - 1,
            quantity_reserved = quantity_reserved - 1,
            last_movement_at = NOW(),
            version = version + 1,
            updated_at = NOW()
        WHERE id = v_bal.id;

        UPDATE public.genetic_inventory_reservations
        SET quantity_consumed = quantity_consumed + 1,
            status = CASE WHEN quantity_consumed + 1 + quantity_released >= quantity_reserved THEN 'consumed' ELSE 'active' END,
            updated_at = NOW()
        WHERE id = v_res.id;

      ELSE
        SELECT * INTO v_bal
        FROM public.genetic_inventory_balances
        WHERE organization_id = v_lot.organization_id
          AND farm_id = v_stock_farm_id
          AND batch_id = v_batch_id
          AND tank_id = v_tank_id
          AND canister_id = v_canister_id
          AND owner_client_id IS NOT DISTINCT FROM v_owner_client_id
        FOR UPDATE;

        v_free := COALESCE(v_bal.quantity_available - v_bal.quantity_reserved - v_bal.quantity_in_transit, 0);
        IF v_bal.id IS NULL OR v_free < 1 THEN
          RAISE EXCEPTION 'NO_STOCK:Saldo livre insuficiente para esta partida/posição/proprietário (disponível: %).', v_free;
        END IF;

        UPDATE public.genetic_inventory_balances
        SET quantity_available = quantity_available - 1,
            last_movement_at = NOW(),
            version = version + 1,
            updated_at = NOW()
        WHERE id = v_bal.id;
      END IF;

      -- 8. Registrar USAGE no livro-razão
      INSERT INTO public.genetic_inventory_movements (
        organization_id, farm_id, movement_type, material_type,
        batch_id, quantity, owner_client_id,
        source_tank_id, source_canister_id,
        occurred_at, reason, notes,
        reference_type, reference_id,
        animal_id, lot_animal_id, ia_event_id,
        idempotency_key, created_by, created_by_user_id
      ) VALUES (
        v_lot.organization_id, v_stock_farm_id, 'USAGE', 'SEMEN',
        v_batch_id, 1, v_owner_client_id,
        v_tank_id, v_canister_id,
        NOW(),
        CASE WHEN v_is_swap THEN 'IA (IATF) — troca de partida' ELSE 'IA (IATF)' END,
        COALESCE(v_item_notes, p_notes, '') || CASE WHEN v_inseminator IS NOT NULL THEN ' | Inseminador: ' || v_inseminator ELSE '' END,
        'iatf_lots', p_lot_id,
        v_animal_id, v_lot_animal_id, v_event_id,
        'ia_event:' || v_event_id::text,
        COALESCE(v_inseminator, auth.uid()::text, 'Sistema'),
        auth.uid()
      ) RETURNING id INTO v_new_mov_id;

      -- 9. Se for troca A -> B, estornar movimento antigo A atomicamente
      IF v_is_swap THEN
        SELECT * INTO v_old_mov
        FROM public.genetic_inventory_movements
        WHERE id = v_la.ia_usage_movement_id
        FOR UPDATE;

        IF v_old_mov.id IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM public.genetic_inventory_movements WHERE reversed_movement_id = v_old_mov.id) THEN
          INSERT INTO public.genetic_inventory_balances (
            organization_id, farm_id, batch_id, tank_id, canister_id,
            owner_client_id, quantity_available, last_movement_at, version, updated_at
          ) VALUES (
            v_old_mov.organization_id, v_old_mov.farm_id, v_old_mov.batch_id,
            v_old_mov.source_tank_id, v_old_mov.source_canister_id,
            v_old_mov.owner_client_id, v_old_mov.quantity, NOW(), 1, NOW()
          )
          ON CONFLICT (farm_id, batch_id, tank_id, canister_id, owner_client_id)
          DO UPDATE SET
            quantity_available = public.genetic_inventory_balances.quantity_available + v_old_mov.quantity,
            last_movement_at = NOW(),
            version = public.genetic_inventory_balances.version + 1,
            updated_at = NOW();

          INSERT INTO public.genetic_inventory_movements (
            organization_id, farm_id, movement_type, material_type,
            batch_id, quantity, owner_client_id,
            destination_tank_id, destination_canister_id,
            reversed_movement_id, reference_type, reference_id,
            animal_id, lot_animal_id,
            occurred_at, reason, notes, created_by, created_by_user_id
          ) VALUES (
            v_old_mov.organization_id, v_old_mov.farm_id, 'REVERSAL', v_old_mov.material_type,
            v_old_mov.batch_id, v_old_mov.quantity, v_old_mov.owner_client_id,
            v_old_mov.source_tank_id, v_old_mov.source_canister_id,
            v_old_mov.id, 'iatf_lots', p_lot_id,
            v_animal_id, v_lot_animal_id,
            NOW(), 'Compensação por troca de partida na IA',
            'Estorno automático da partida anterior referente ao novo evento ' || v_event_id::text,
            COALESCE(v_inseminator, auth.uid()::text, 'Sistema'), auth.uid()
          ) RETURNING id INTO v_rev_mov_id;
        END IF;
      END IF;

      -- 10. Atualizar iatf_lot_animals (fonte única; zera referência legada semen_batch_id)
      UPDATE public.iatf_lot_animals
      SET bull_id = v_bull_id,
          genetic_material_batch_id = v_batch_id,
          genetic_tank_id = v_tank_id,
          genetic_canister_id = v_canister_id,
          genetic_owner_client_id = v_owner_client_id,
          semen_batch_id = NULL,
          ia_executed_at = p_execution_date,
          ia_usage_movement_id = v_new_mov_id,
          ia_event_id = v_event_id,
          ia_stock_status = 'consumed',
          inseminator_name = v_inseminator,
          ecc_ia = COALESCE(v_ecc_ia, ecc_ia),
          notes = COALESCE(v_item_notes, notes),
          updated_at = NOW()
      WHERE id = v_lot_animal_id;

      -- 11. Upsert/sincronizar animal_managements
      SELECT id INTO v_mgmt_id
      FROM public.animal_managements
      WHERE lot_id = p_lot_id AND animal_id = v_animal_id
      ORDER BY created_at DESC
      LIMIT 1;

      IF v_mgmt_id IS NOT NULL THEN
        UPDATE public.animal_managements
        SET ia_executed_at = p_execution_date,
            bull_id = v_bull_id,
            genetic_material_batch_id = v_batch_id,
            genetic_tank_id = v_tank_id,
            genetic_canister_id = v_canister_id,
            genetic_owner_client_id = v_owner_client_id,
            semen_batch_id = NULL,
            ia_usage_movement_id = v_new_mov_id,
            ia_event_id = v_event_id,
            inseminator_name = v_inseminator,
            ecc_ia = COALESCE(v_ecc_ia, ecc_ia),
            ia_notes = COALESCE(v_item_notes, p_notes, ia_notes),
            updated_at = NOW()
        WHERE id = v_mgmt_id;
      ELSE
        INSERT INTO public.animal_managements (
          organization_id, farm_id, animal_id, season_id, protocol_id, lot_id,
          start_date, ia_date, ia_executed_at, bull_id,
          genetic_material_batch_id, genetic_tank_id, genetic_canister_id, genetic_owner_client_id,
          ia_usage_movement_id, ia_event_id,
          inseminator_name, ecc_ia, ia_notes, status, pregnancy_status
        ) VALUES (
          v_lot.organization_id, v_lot.farm_id, v_animal_id, v_lot.season_id, v_lot.protocol_id, p_lot_id,
          COALESCE(v_lot.start_date, p_execution_date), v_lot.ia_planned_date, p_execution_date, v_bull_id,
          v_batch_id, v_tank_id, v_canister_id, v_owner_client_id,
          v_new_mov_id, v_event_id,
          v_inseminator, v_ecc_ia, COALESCE(v_item_notes, p_notes), 'em_andamento', 'pendente'
        );
      END IF;

      v_consumed_count := v_consumed_count + 1;
      v_results := v_results || jsonb_build_object(
        'animal_id', v_animal_id,
        'lot_animal_id', v_lot_animal_id,
        'tag_number', v_la.tag_number,
        'status', CASE WHEN v_is_swap THEN 'swapped' ELSE 'consumed' END,
        'movement_id', v_new_mov_id,
        'reversed_movement_id', v_rev_mov_id,
        'event_id', v_event_id
      );

    EXCEPTION WHEN OTHERS THEN
      v_err_msg := SQLERRM;
      v_blocked_count := v_blocked_count + 1;
      v_results := v_results || jsonb_build_object(
        'animal_id', v_animal_id,
        'lot_animal_id', v_lot_animal_id,
        'status', CASE
          WHEN v_err_msg LIKE 'NO_STOCK:%' THEN 'insufficient_stock'
          WHEN v_err_msg LIKE 'CONFLICT:%' THEN 'conflict'
          ELSE 'ineligible'
        END,
        'event_id', v_event_id,
        'reason', regexp_replace(v_err_msg, '^(NO_STOCK|CONFLICT|INELIGIBLE):', '')
      );
    END;
  END LOOP;

  -- Atualizar contagem real do evento IA na agenda
  SELECT COUNT(*)::int INTO v_ia_worked_count
  FROM public.iatf_lot_animals
  WHERE lot_id = p_lot_id
    AND (genetic_material_batch_id IS NOT NULL OR ia_usage_movement_id IS NOT NULL);

  UPDATE public.management_events
  SET status = CASE WHEN v_ia_worked_count > 0 THEN 'concluido' ELSE 'pendente' END,
      execution_date = CASE WHEN v_ia_worked_count > 0 THEN p_execution_date ELSE execution_date END,
      animals_worked_count = v_ia_worked_count,
      responsible_name = COALESCE(p_default_inseminator_name, responsible_name),
      updated_at = NOW()
  WHERE lot_id = p_lot_id
    AND upper(step_code) = 'IA';

  IF v_consumed_count > 0 AND v_lot.status = 'planejado' THEN
    UPDATE public.iatf_lots SET status = 'em_andamento', updated_at = NOW() WHERE id = p_lot_id;
  END IF;

  RETURN jsonb_build_object(
    'success', (v_consumed_count > 0 OR v_idempotent_count > 0),
    'partial', ((v_consumed_count > 0 OR v_idempotent_count > 0) AND v_blocked_count > 0),
    'consumed_count', v_consumed_count,
    'idempotent_count', v_idempotent_count,
    'blocked_count', v_blocked_count,
    'ia_worked_total', v_ia_worked_count,
    'items', v_results
  );
END;
$$;

-- IA individual (delegando para a mesma garantia transacional se vinculada a lote, ou executando direto em animal_managements)
CREATE OR REPLACE FUNCTION public.fn_execute_individual_ia(
  p_management_id UUID,
  p_animal_id UUID,
  p_execution_date DATE,
  p_bull_id UUID,
  p_genetic_material_batch_id UUID,
  p_tank_id UUID,
  p_canister_id UUID,
  p_owner_client_id UUID DEFAULT NULL,
  p_inseminator_name VARCHAR DEFAULT NULL,
  p_ecc_ia NUMERIC DEFAULT NULL,
  p_notes TEXT DEFAULT NULL,
  p_event_id UUID DEFAULT NULL,
  p_transit_id UUID DEFAULT NULL,
  p_reservation_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_mgmt RECORD;
  v_la_id UUID;
  v_event_id UUID := COALESCE(p_event_id, gen_random_uuid());
  v_main_farm_id UUID;
  v_batch RECORD;
  v_stock_farm_id UUID;
  v_bal RECORD;
  v_old_mov RECORD;
  v_existing_event RECORD;
  v_new_mov_id UUID;
  v_rev_mov_id UUID;
  v_free INT;
  v_is_swap BOOLEAN := false;
BEGIN
  SELECT * INTO v_mgmt FROM public.animal_managements WHERE id = p_management_id FOR UPDATE;
  IF v_mgmt.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'status', 'ineligible', 'error', 'Manejo não encontrado.');
  END IF;

  IF NOT public.has_org_role(v_mgmt.organization_id, ARRAY['admin', 'veterinarian', 'operator']) THEN
    RAISE EXCEPTION 'Acesso negado para registrar IA individual.';
  END IF;

  -- Se o manejo está vinculado a um lote, reutilizar exatamente a RPC de lote
  IF v_mgmt.lot_id IS NOT NULL THEN
    SELECT id INTO v_la_id
    FROM public.iatf_lot_animals
    WHERE lot_id = v_mgmt.lot_id AND animal_id = v_mgmt.animal_id
    LIMIT 1;

    IF v_la_id IS NOT NULL THEN
      RETURN public.fn_execute_lot_ia_batch(
        v_mgmt.lot_id,
        p_execution_date,
        p_inseminator_name,
        p_notes,
        jsonb_build_array(jsonb_build_object(
          'animal_id', v_mgmt.animal_id,
          'lot_animal_id', v_la_id,
          'bull_id', p_bull_id,
          'genetic_material_batch_id', p_genetic_material_batch_id,
          'tank_id', p_tank_id,
          'canister_id', p_canister_id,
          'owner_client_id', p_owner_client_id,
          'inseminator_name', p_inseminator_name,
          'ecc_ia', p_ecc_ia,
          'notes', p_notes,
          'event_id', v_event_id,
          'transit_id', p_transit_id,
          'reservation_id', p_reservation_id
        ))
      );
    END IF;
  END IF;

  -- Fluxo individual avulso (sem lote)
  IF p_genetic_material_batch_id IS NULL OR p_tank_id IS NULL OR p_canister_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'status', 'ineligible', 'error', 'Partida genética, botijão e caneca são obrigatórios.');
  END IF;

  SELECT * INTO v_existing_event
  FROM public.genetic_inventory_movements
  WHERE ia_event_id = v_event_id AND movement_type = 'USAGE' LIMIT 1;

  IF v_existing_event.id IS NOT NULL THEN
    RETURN jsonb_build_object('success', true, 'status', 'idempotent', 'movement_id', v_existing_event.id, 'event_id', v_event_id);
  END IF;

  v_main_farm_id := public.fn_resolve_main_farm_id(v_mgmt.organization_id);

  SELECT gmb.id, gmb.organization_id, gmb.farm_id, gm.type, gm.sire_id
  INTO v_batch
  FROM public.genetic_material_batches gmb
  JOIN public.genetic_materials gm ON gm.id = gmb.material_id
  WHERE gmb.id = p_genetic_material_batch_id AND gmb.active = true AND gm.active = true;

  IF v_batch.id IS NULL OR v_batch.organization_id <> v_mgmt.organization_id OR v_batch.type <> 'SEMEN' THEN
    RETURN jsonb_build_object('success', false, 'status', 'ineligible', 'error', 'Partida genética inválida.');
  END IF;

  v_stock_farm_id := v_batch.farm_id;
  IF v_stock_farm_id <> v_mgmt.farm_id AND (v_main_farm_id IS NULL OR v_stock_farm_id <> v_main_farm_id) THEN
    RETURN jsonb_build_object('success', false, 'status', 'ineligible', 'error', 'Partida pertence a outra fazenda não centralizadora.');
  END IF;

  PERFORM public.fn_assert_genetic_position_coherence(
    v_mgmt.organization_id, v_stock_farm_id, p_genetic_material_batch_id, p_tank_id, p_canister_id, p_owner_client_id
  );

  IF v_mgmt.ia_usage_movement_id IS NOT NULL
     AND v_mgmt.genetic_material_batch_id = p_genetic_material_batch_id
     AND v_mgmt.genetic_tank_id = p_tank_id
     AND v_mgmt.genetic_canister_id = p_canister_id
     AND v_mgmt.genetic_owner_client_id IS NOT DISTINCT FROM p_owner_client_id THEN
    RETURN jsonb_build_object('success', true, 'status', 'idempotent', 'movement_id', v_mgmt.ia_usage_movement_id);
  END IF;

  v_is_swap := (v_mgmt.ia_usage_movement_id IS NOT NULL);

  SELECT * INTO v_bal
  FROM public.genetic_inventory_balances
  WHERE organization_id = v_mgmt.organization_id
    AND farm_id = v_stock_farm_id
    AND batch_id = p_genetic_material_batch_id
    AND tank_id = p_tank_id
    AND canister_id = p_canister_id
    AND owner_client_id IS NOT DISTINCT FROM p_owner_client_id
  FOR UPDATE;

  v_free := COALESCE(v_bal.quantity_available - v_bal.quantity_reserved - v_bal.quantity_in_transit, 0);
  IF v_bal.id IS NULL OR v_free < 1 THEN
    RETURN jsonb_build_object('success', false, 'status', 'insufficient_stock', 'error', format('Saldo livre insuficiente (%s).', v_free));
  END IF;

  UPDATE public.genetic_inventory_balances
  SET quantity_available = quantity_available - 1,
      last_movement_at = NOW(),
      version = version + 1,
      updated_at = NOW()
  WHERE id = v_bal.id;

  INSERT INTO public.genetic_inventory_movements (
    organization_id, farm_id, movement_type, material_type,
    batch_id, quantity, owner_client_id,
    source_tank_id, source_canister_id,
    occurred_at, reason, notes, reference_type, reference_id,
    animal_id, ia_event_id, idempotency_key, created_by, created_by_user_id
  ) VALUES (
    v_mgmt.organization_id, v_stock_farm_id, 'USAGE', 'SEMEN',
    p_genetic_material_batch_id, 1, p_owner_client_id,
    p_tank_id, p_canister_id,
    NOW(), 'IA Individual', p_notes, 'animal_managements', p_management_id,
    v_mgmt.animal_id, v_event_id, 'ia_event:' || v_event_id::text,
    COALESCE(p_inseminator_name, auth.uid()::text, 'Sistema'), auth.uid()
  ) RETURNING id INTO v_new_mov_id;

  IF v_is_swap THEN
    SELECT * INTO v_old_mov FROM public.genetic_inventory_movements WHERE id = v_mgmt.ia_usage_movement_id FOR UPDATE;
    IF v_old_mov.id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.genetic_inventory_movements WHERE reversed_movement_id = v_old_mov.id) THEN
      INSERT INTO public.genetic_inventory_balances (
        organization_id, farm_id, batch_id, tank_id, canister_id,
        owner_client_id, quantity_available, last_movement_at, version, updated_at
      ) VALUES (
        v_old_mov.organization_id, v_old_mov.farm_id, v_old_mov.batch_id,
        v_old_mov.source_tank_id, v_old_mov.source_canister_id,
        v_old_mov.owner_client_id, v_old_mov.quantity, NOW(), 1, NOW()
      )
      ON CONFLICT (farm_id, batch_id, tank_id, canister_id, owner_client_id)
      DO UPDATE SET
        quantity_available = public.genetic_inventory_balances.quantity_available + v_old_mov.quantity,
        last_movement_at = NOW(),
        version = public.genetic_inventory_balances.version + 1,
        updated_at = NOW();

      INSERT INTO public.genetic_inventory_movements (
        organization_id, farm_id, movement_type, material_type,
        batch_id, quantity, owner_client_id,
        destination_tank_id, destination_canister_id,
        reversed_movement_id, reference_type, reference_id, animal_id,
        occurred_at, reason, created_by, created_by_user_id
      ) VALUES (
        v_old_mov.organization_id, v_old_mov.farm_id, 'REVERSAL', v_old_mov.material_type,
        v_old_mov.batch_id, v_old_mov.quantity, v_old_mov.owner_client_id,
        v_old_mov.source_tank_id, v_old_mov.source_canister_id,
        v_old_mov.id, 'animal_managements', p_management_id, v_mgmt.animal_id,
        NOW(), 'Compensação por troca de partida na IA individual',
        COALESCE(p_inseminator_name, auth.uid()::text, 'Sistema'), auth.uid()
      ) RETURNING id INTO v_rev_mov_id;
    END IF;
  END IF;

  UPDATE public.animal_managements
  SET ia_executed_at = p_execution_date,
      bull_id = COALESCE(p_bull_id, v_batch.sire_id),
      genetic_material_batch_id = p_genetic_material_batch_id,
      genetic_tank_id = p_tank_id,
      genetic_canister_id = p_canister_id,
      genetic_owner_client_id = p_owner_client_id,
      semen_batch_id = NULL,
      ia_usage_movement_id = v_new_mov_id,
      ia_event_id = v_event_id,
      inseminator_name = p_inseminator_name,
      ecc_ia = COALESCE(p_ecc_ia, ecc_ia),
      ia_notes = COALESCE(p_notes, ia_notes),
      updated_at = NOW()
  WHERE id = p_management_id;

  UPDATE public.animals SET reproductive_status = 'inseminada', updated_at = NOW()
  WHERE id = v_mgmt.animal_id;

  RETURN jsonb_build_object('success', true, 'status', CASE WHEN v_is_swap THEN 'swapped' ELSE 'consumed' END, 'movement_id', v_new_mov_id, 'reversed_movement_id', v_rev_mov_id, 'event_id', v_event_id);
END;
$$;

-- Remoção/Estorno auditável de IA registrada no lote (devolve 1 dose via REVERSAL)
CREATE OR REPLACE FUNCTION public.fn_remove_lot_ia(
  p_lot_animal_id UUID,
  p_reason VARCHAR DEFAULT 'Remoção/correção de IA'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_la RECORD;
  v_old_mov RECORD;
  v_rev_mov_id UUID;
  v_ia_worked_count INT;
BEGIN
  SELECT la.*, l.organization_id
  INTO v_la
  FROM public.iatf_lot_animals la
  JOIN public.iatf_lots l ON l.id = la.lot_id
  WHERE la.id = p_lot_animal_id
  FOR UPDATE OF la;

  IF v_la.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Vínculo matriz/lote não encontrado.');
  END IF;

  IF NOT public.has_org_role(v_la.organization_id, ARRAY['admin', 'veterinarian', 'operator']) THEN
    RAISE EXCEPTION 'Acesso negado para remover/estornar IA.';
  END IF;

  IF lower(COALESCE(v_la.pregnancy_status, 'pendente')) IN ('prenha', 'vazia') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Reverta o diagnóstico de gestação (DG) para pendente antes de remover a IA.');
  END IF;

  IF v_la.ia_usage_movement_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Esta matriz não possui consumo de IA ativo para estornar.');
  END IF;

  SELECT * INTO v_old_mov
  FROM public.genetic_inventory_movements
  WHERE id = v_la.ia_usage_movement_id
  FOR UPDATE;

  IF v_old_mov.id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.genetic_inventory_movements WHERE reversed_movement_id = v_old_mov.id
  ) THEN
    INSERT INTO public.genetic_inventory_balances (
      organization_id, farm_id, batch_id, tank_id, canister_id,
      owner_client_id, quantity_available, last_movement_at, version, updated_at
    ) VALUES (
      v_old_mov.organization_id, v_old_mov.farm_id, v_old_mov.batch_id,
      v_old_mov.source_tank_id, v_old_mov.source_canister_id,
      v_old_mov.owner_client_id, v_old_mov.quantity, NOW(), 1, NOW()
    )
    ON CONFLICT (farm_id, batch_id, tank_id, canister_id, owner_client_id)
    DO UPDATE SET
      quantity_available = public.genetic_inventory_balances.quantity_available + v_old_mov.quantity,
      last_movement_at = NOW(),
      version = public.genetic_inventory_balances.version + 1,
      updated_at = NOW();

    INSERT INTO public.genetic_inventory_movements (
      organization_id, farm_id, movement_type, material_type,
      batch_id, quantity, owner_client_id,
      destination_tank_id, destination_canister_id,
      reversed_movement_id, reference_type, reference_id,
      animal_id, lot_animal_id,
      occurred_at, reason, created_by, created_by_user_id
    ) VALUES (
      v_old_mov.organization_id, v_old_mov.farm_id, 'REVERSAL', v_old_mov.material_type,
      v_old_mov.batch_id, v_old_mov.quantity, v_old_mov.owner_client_id,
      v_old_mov.source_tank_id, v_old_mov.source_canister_id,
      v_old_mov.id, 'iatf_lots', v_la.lot_id,
      v_la.animal_id, v_la.id,
      NOW(), COALESCE(NULLIF(btrim(p_reason), ''), 'Remoção/correção de IA'),
      COALESCE(auth.uid()::text, 'Sistema'), auth.uid()
    ) RETURNING id INTO v_rev_mov_id;
  END IF;

  UPDATE public.iatf_lot_animals
  SET bull_id = NULL,
      genetic_material_batch_id = NULL,
      genetic_tank_id = NULL,
      genetic_canister_id = NULL,
      genetic_owner_client_id = NULL,
      semen_batch_id = NULL,
      ia_executed_at = NULL,
      ia_usage_movement_id = NULL,
      ia_event_id = NULL,
      ia_stock_status = 'reversed',
      updated_at = NOW()
  WHERE id = v_la.id;

  UPDATE public.animal_managements
  SET bull_id = NULL,
      genetic_material_batch_id = NULL,
      genetic_tank_id = NULL,
      genetic_canister_id = NULL,
      genetic_owner_client_id = NULL,
      semen_batch_id = NULL,
      ia_executed_at = NULL,
      ia_usage_movement_id = NULL,
      ia_event_id = NULL,
      updated_at = NOW()
  WHERE lot_id = v_la.lot_id AND animal_id = v_la.animal_id;

  SELECT COUNT(*)::int INTO v_ia_worked_count
  FROM public.iatf_lot_animals
  WHERE lot_id = v_la.lot_id
    AND (genetic_material_batch_id IS NOT NULL OR ia_usage_movement_id IS NOT NULL);

  UPDATE public.management_events
  SET status = CASE WHEN v_ia_worked_count > 0 THEN 'concluido' ELSE 'pendente' END,
      animals_worked_count = v_ia_worked_count,
      updated_at = NOW()
  WHERE lot_id = v_la.lot_id AND upper(step_code) = 'IA';

  RETURN jsonb_build_object(
    'success', true,
    'lot_animal_id', v_la.id,
    'animal_id', v_la.animal_id,
    'reversal_movement_id', v_rev_mov_id
  );
END;
$$;

-- Permissões de execução das RPCs da Fase 2
REVOKE EXECUTE ON FUNCTION public.fn_process_genetic_inbound(UUID, UUID, UUID, VARCHAR, UUID, UUID, UUID, INT, VARCHAR, TEXT, VARCHAR, TIMESTAMPTZ, VARCHAR) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_process_genetic_inbound(UUID, UUID, UUID, VARCHAR, UUID, UUID, UUID, INT, VARCHAR, TEXT, VARCHAR, TIMESTAMPTZ, VARCHAR) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.fn_process_genetic_outbound(UUID, UUID, UUID, VARCHAR, UUID, UUID, UUID, INT, VARCHAR, TEXT, VARCHAR, UUID, VARCHAR, VARCHAR, VARCHAR, TIMESTAMPTZ, VARCHAR) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_process_genetic_outbound(UUID, UUID, UUID, VARCHAR, UUID, UUID, UUID, INT, VARCHAR, TEXT, VARCHAR, UUID, VARCHAR, VARCHAR, VARCHAR, TIMESTAMPTZ, VARCHAR) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.fn_process_genetic_transfer(UUID, UUID, UUID, VARCHAR, UUID, UUID, UUID, UUID, UUID, INT, VARCHAR, TEXT, VARCHAR, TIMESTAMPTZ, VARCHAR) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_process_genetic_transfer(UUID, UUID, UUID, VARCHAR, UUID, UUID, UUID, UUID, UUID, INT, VARCHAR, TEXT, VARCHAR, TIMESTAMPTZ, VARCHAR) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.fn_process_genetic_adjustment(UUID, UUID, UUID, VARCHAR, UUID, UUID, UUID, INT, BOOLEAN, BOOLEAN, VARCHAR, TEXT, VARCHAR, VARCHAR) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_process_genetic_adjustment(UUID, UUID, UUID, VARCHAR, UUID, UUID, UUID, INT, BOOLEAN, BOOLEAN, VARCHAR, TEXT, VARCHAR, VARCHAR) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.fn_process_genetic_reversal(UUID, UUID, UUID, VARCHAR, VARCHAR, VARCHAR) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_process_genetic_reversal(UUID, UUID, UUID, VARCHAR, VARCHAR, VARCHAR) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.fn_process_genetic_usage_iatf(UUID, UUID, UUID, UUID, UUID, UUID, INT, VARCHAR, UUID, VARCHAR, TEXT, VARCHAR, VARCHAR) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_process_genetic_usage_iatf(UUID, UUID, UUID, UUID, UUID, UUID, INT, VARCHAR, UUID, VARCHAR, TEXT, VARCHAR, VARCHAR) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.fn_reserve_genetic_doses(UUID, UUID, UUID, UUID, UUID, UUID, UUID, INT, TIMESTAMPTZ, VARCHAR, VARCHAR) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_reserve_genetic_doses(UUID, UUID, UUID, UUID, UUID, UUID, UUID, INT, TIMESTAMPTZ, VARCHAR, VARCHAR) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.fn_release_genetic_reservation(UUID, VARCHAR) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_release_genetic_reservation(UUID, VARCHAR) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.fn_dispatch_genetic_to_field(UUID, UUID, UUID, UUID, UUID, UUID, UUID, INT, VARCHAR, VARCHAR, VARCHAR) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_dispatch_genetic_to_field(UUID, UUID, UUID, UUID, UUID, UUID, UUID, INT, VARCHAR, VARCHAR, VARCHAR) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.fn_return_genetic_from_field(UUID, INT, VARCHAR, VARCHAR) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_return_genetic_from_field(UUID, INT, VARCHAR, VARCHAR) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.fn_execute_lot_ia_batch(UUID, DATE, VARCHAR, TEXT, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_execute_lot_ia_batch(UUID, DATE, VARCHAR, TEXT, JSONB) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.fn_execute_individual_ia(UUID, UUID, DATE, UUID, UUID, UUID, UUID, UUID, VARCHAR, NUMERIC, TEXT, UUID, UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_execute_individual_ia(UUID, UUID, DATE, UUID, UUID, UUID, UUID, UUID, VARCHAR, NUMERIC, TEXT, UUID, UUID, UUID) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.fn_remove_lot_ia(UUID, VARCHAR) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_remove_lot_ia(UUID, VARCHAR) TO authenticated, service_role;
