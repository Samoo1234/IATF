-- ============================================================================
-- MIGRATION 027: FASE 3 — OFFLINE IDEMPOTENTE, SYNC E RECONCILIAÇÃO ASSISTIDA
-- ============================================================================
-- Ambiente alvo: STAGING (jqdfurmccmshsilwldnh) — nunca aplicar em produção sem aprovação.
-- ============================================================================

-- 1. REVOGAR RPC LEGADA DE BAIXA OFFLINE DE SÊMEN
REVOKE EXECUTE ON FUNCTION public.fn_increment_semen_batch_used(UUID, INT) FROM PUBLIC, anon, authenticated;

-- 2. TABELA DE DEDUPLICAÇÃO E TRILHA DE EVENTOS OFFLINE
CREATE TABLE IF NOT EXISTS public.offline_sync_events (
  event_id UUID PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  user_id UUID NOT NULL,
  device_id VARCHAR(120) NOT NULL,
  operation_type VARCHAR(60) NOT NULL,
  entity_table VARCHAR(80) NOT NULL,
  record_id UUID,
  depends_on_event_id UUID,
  expected_updated_at TIMESTAMPTZ,
  payload_hash VARCHAR(64) NOT NULL,
  status VARCHAR(30) NOT NULL CHECK (status IN ('applied', 'conflict', 'rejected')),
  response_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_offline_sync_events_org_created
  ON public.offline_sync_events (organization_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_offline_sync_events_record
  ON public.offline_sync_events (entity_table, record_id);

ALTER TABLE public.offline_sync_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.offline_sync_events FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.offline_sync_events TO authenticated;

DROP POLICY IF EXISTS offline_sync_events_select_org ON public.offline_sync_events;
CREATE POLICY offline_sync_events_select_org ON public.offline_sync_events
  FOR SELECT TO authenticated
  USING (organization_id IN (SELECT public.get_user_org_ids()));

-- 3. RPC TRANSACIONAL DE SINCRONIZAÇÃO OFFLINE COM DEDUPLICAÇÃO, DEPENDÊNCIA E CONFLITO
CREATE OR REPLACE FUNCTION public.fn_process_offline_sync_event(
  p_event_id UUID,
  p_organization_id UUID,
  p_device_id VARCHAR,
  p_operation_type VARCHAR,
  p_entity_table VARCHAR,
  p_record_id UUID,
  p_payload JSONB,
  p_depends_on_event_id UUID DEFAULT NULL,
  p_expected_updated_at TIMESTAMPTZ DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_payload JSONB := COALESCE(p_payload, '{}'::jsonb);
  v_payload_hash VARCHAR(64);
  v_existing public.offline_sync_events%ROWTYPE;
  v_response JSONB;
  v_status VARCHAR(30) := 'applied';
  v_la RECORD;
  v_mgmt RECORD;
  v_preg VARCHAR(30);
  v_ecc NUMERIC;
  v_notes TEXT;
  v_exec_date DATE;
  v_lot_id UUID;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Autenticação obrigatória para sincronização offline.';
  END IF;

  IF p_event_id IS NULL THEN
    RAISE EXCEPTION 'event_id é obrigatório para sincronização idempotente.';
  END IF;

  IF NOT public.has_org_role(p_organization_id, ARRAY['admin', 'veterinarian', 'operator']) THEN
    RAISE EXCEPTION 'Acesso negado ou permissão insuficiente para sincronizar na organização.';
  END IF;

  v_payload_hash := md5(v_payload::text);

  -- 3.1 Deduplicação por event_id
  SELECT * INTO v_existing
  FROM public.offline_sync_events
  WHERE event_id = p_event_id;

  IF v_existing.event_id IS NOT NULL THEN
    IF v_existing.organization_id <> p_organization_id THEN
      RETURN jsonb_build_object(
        'status', 'rejected',
        'event_id', p_event_id,
        'error', 'event_id pertence a outra organização.'
      );
    END IF;

    IF v_existing.payload_hash <> v_payload_hash THEN
      RETURN jsonb_build_object(
        'status', 'rejected',
        'event_id', p_event_id,
        'error', 'event_id já utilizado com payload divergente.'
      );
    END IF;

    RETURN jsonb_build_object(
      'status', 'duplicate',
      'event_id', p_event_id,
      'original_status', v_existing.status,
      'response', v_existing.response_json
    );
  END IF;

  -- 3.2 Dependência causal
  IF p_depends_on_event_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM public.offline_sync_events
    WHERE event_id = p_depends_on_event_id
      AND organization_id = p_organization_id
      AND status = 'applied'
  ) THEN
    RETURN jsonb_build_object(
      'status', 'dependency_pending',
      'event_id', p_event_id,
      'depends_on_event_id', p_depends_on_event_id,
      'error', 'Evento pai ainda não foi aplicado no servidor.'
    );
  END IF;

  -- 3.3 Dispatch para as RPCs transacionais das Fases 1-2 / updates isolados por ciclo
  IF p_operation_type = 'lot_ia_item' THEN
    v_lot_id := NULLIF(v_payload->>'lot_id', '')::uuid;
    v_exec_date := COALESCE(NULLIF(v_payload->>'execution_date', '')::date, CURRENT_DATE);
    IF v_lot_id IS NULL THEN
      RETURN jsonb_build_object('status', 'rejected', 'event_id', p_event_id, 'error', 'lot_id obrigatório para lot_ia_item.');
    END IF;

    v_response := public.fn_execute_lot_ia_batch(
      v_lot_id,
      v_exec_date,
      NULLIF(v_payload->>'inseminator_name', ''),
      NULLIF(v_payload->>'notes', ''),
      jsonb_build_array(v_payload || jsonb_build_object('event_id', p_event_id))
    );

    IF NOT COALESCE((v_response->>'success')::boolean, false) THEN
      RETURN jsonb_build_object(
        'status', 'rejected',
        'event_id', p_event_id,
        'error', COALESCE(v_response->'items'->0->>'reason', v_response->>'error', 'IA bloqueada pelo servidor.'),
        'response', v_response
      );
    END IF;

  ELSIF p_operation_type = 'individual_ia' THEN
    v_response := public.fn_execute_individual_ia(
      NULLIF(v_payload->>'management_id', '')::uuid,
      NULLIF(v_payload->>'animal_id', '')::uuid,
      COALESCE(NULLIF(v_payload->>'execution_date', '')::date, CURRENT_DATE),
      NULLIF(v_payload->>'bull_id', '')::uuid,
      NULLIF(v_payload->>'genetic_material_batch_id', '')::uuid,
      NULLIF(v_payload->>'tank_id', '')::uuid,
      NULLIF(v_payload->>'canister_id', '')::uuid,
      NULLIF(v_payload->>'owner_client_id', '')::uuid,
      NULLIF(v_payload->>'inseminator_name', ''),
      NULLIF(v_payload->>'ecc_ia', '')::numeric,
      NULLIF(v_payload->>'notes', ''),
      p_event_id,
      NULLIF(v_payload->>'transit_id', '')::uuid,
      NULLIF(v_payload->>'reservation_id', '')::uuid
    );

    IF NOT COALESCE((v_response->>'success')::boolean, false) THEN
      RETURN jsonb_build_object(
        'status', 'rejected',
        'event_id', p_event_id,
        'error', COALESCE(v_response->>'error', v_response->'items'->0->>'reason', 'IA individual bloqueada pelo servidor.'),
        'response', v_response
      );
    END IF;

  ELSIF p_operation_type = 'lot_animal_dg' THEN
    v_preg := lower(COALESCE(NULLIF(btrim(v_payload->>'pregnancy_status'), ''), ''));
    IF v_preg NOT IN ('prenha', 'vazia', 'pendente') THEN
      RETURN jsonb_build_object('status', 'rejected', 'event_id', p_event_id, 'error', 'Resultado de DG inválido. Informe prenha, vazia ou pendente.');
    END IF;

    SELECT la.*, l.organization_id, l.code AS lot_code
    INTO v_la
    FROM public.iatf_lot_animals la
    JOIN public.iatf_lots l ON l.id = la.lot_id
    WHERE la.id = p_record_id
      AND l.organization_id = p_organization_id
    FOR UPDATE OF la;

    IF v_la.id IS NULL THEN
      RETURN jsonb_build_object('status', 'rejected', 'event_id', p_event_id, 'error', 'Vínculo matriz/lote não encontrado.');
    END IF;

    IF p_expected_updated_at IS NOT NULL
       AND v_la.updated_at > (p_expected_updated_at + INTERVAL '1 millisecond')
       AND v_la.pregnancy_status IS DISTINCT FROM v_preg THEN
      v_status := 'conflict';
      v_response := jsonb_build_object(
        'reason', format('Conflito de versão: DG do lote "%s" já foi alterado em outro aparelho.', v_la.lot_code),
        'server_snapshot', to_jsonb(v_la),
        'client_payload', v_payload
      );
    ELSE
      v_ecc := NULLIF(v_payload->>'ecc_dg', '')::numeric;
      v_notes := NULLIF(v_payload->>'notes', '');

      UPDATE public.iatf_lot_animals
      SET pregnancy_status = v_preg,
          ecc_dg = COALESCE(v_ecc, ecc_dg),
          notes = COALESCE(v_notes, notes),
          updated_at = NOW()
      WHERE id = v_la.id;

      -- Sincroniza apenas animal_managements deste mesmo lote/matriz
      UPDATE public.animal_managements
      SET pregnancy_status = v_preg,
          dg_executed_at = CASE WHEN v_preg = 'pendente' THEN NULL ELSE COALESCE(NULLIF(v_payload->>'executed_at', '')::date, CURRENT_DATE) END,
          ecc_dg = COALESCE(v_ecc, ecc_dg),
          dg_notes = COALESCE(v_notes, dg_notes),
          status = CASE WHEN v_preg = 'pendente' THEN 'em_andamento' ELSE 'concluido' END,
          updated_at = NOW()
      WHERE lot_id = v_la.lot_id
        AND animal_id = v_la.animal_id;

      v_response := jsonb_build_object('lot_animal_id', v_la.id, 'lot_id', v_la.lot_id, 'animal_id', v_la.animal_id, 'pregnancy_status', v_preg);
    END IF;

  ELSIF p_operation_type IN ('management_dg', 'management_d0', 'management_d9') THEN
    SELECT * INTO v_mgmt
    FROM public.animal_managements
    WHERE id = p_record_id
      AND organization_id = p_organization_id
    FOR UPDATE;

    IF v_mgmt.id IS NULL THEN
      RETURN jsonb_build_object('status', 'rejected', 'event_id', p_event_id, 'error', 'Manejo não encontrado.');
    END IF;

    IF p_expected_updated_at IS NOT NULL
       AND v_mgmt.updated_at > (p_expected_updated_at + INTERVAL '1 millisecond') THEN
      v_status := 'conflict';
      v_response := jsonb_build_object(
        'reason', 'Conflito de versão: este manejo já foi atualizado em outro aparelho.',
        'server_snapshot', to_jsonb(v_mgmt),
        'client_payload', v_payload
      );
    ELSIF p_operation_type = 'management_dg' THEN
      v_preg := lower(COALESCE(NULLIF(btrim(v_payload->>'pregnancy_status'), ''), ''));
      IF v_preg NOT IN ('prenha', 'vazia', 'inconclusivo', 'pendente') THEN
        RETURN jsonb_build_object('status', 'rejected', 'event_id', p_event_id, 'error', 'Resultado de DG inválido.');
      END IF;
      UPDATE public.animal_managements
      SET pregnancy_status = v_preg,
          dg_executed_at = CASE WHEN v_preg = 'pendente' THEN NULL ELSE COALESCE(NULLIF(v_payload->>'executed_at', '')::date, CURRENT_DATE) END,
          ecc_dg = COALESCE(NULLIF(v_payload->>'ecc_dg', '')::numeric, ecc_dg),
          dg_notes = COALESCE(NULLIF(v_payload->>'notes', ''), dg_notes),
          status = CASE WHEN v_preg = 'pendente' THEN 'em_andamento' ELSE 'concluido' END,
          updated_at = NOW()
      WHERE id = v_mgmt.id;

      IF v_mgmt.lot_id IS NOT NULL AND v_preg IN ('prenha', 'vazia', 'pendente') THEN
        UPDATE public.iatf_lot_animals
        SET pregnancy_status = v_preg,
            ecc_dg = COALESCE(NULLIF(v_payload->>'ecc_dg', '')::numeric, ecc_dg),
            updated_at = NOW()
        WHERE lot_id = v_mgmt.lot_id
          AND animal_id = v_mgmt.animal_id;
      END IF;
      v_response := jsonb_build_object('management_id', v_mgmt.id, 'pregnancy_status', v_preg);

    ELSIF p_operation_type = 'management_d0' THEN
      UPDATE public.animal_managements
      SET d0_executed_at = COALESCE(NULLIF(v_payload->>'executed_at', '')::date, d0_executed_at, CURRENT_DATE),
          d0_responsible = COALESCE(NULLIF(v_payload->>'responsible', ''), d0_responsible),
          d0_notes = COALESCE(NULLIF(v_payload->>'notes', ''), d0_notes),
          updated_at = NOW()
      WHERE id = v_mgmt.id;
      v_response := jsonb_build_object('management_id', v_mgmt.id, 'step', 'D0');

    ELSE
      UPDATE public.animal_managements
      SET d9_executed_at = COALESCE(NULLIF(v_payload->>'executed_at', '')::date, d9_executed_at, CURRENT_DATE),
          d9_responsible = COALESCE(NULLIF(v_payload->>'responsible', ''), d9_responsible),
          d9_device_loss = COALESCE((v_payload->>'device_loss')::boolean, d9_device_loss),
          d9_notes = COALESCE(NULLIF(v_payload->>'notes', ''), d9_notes),
          updated_at = NOW()
      WHERE id = v_mgmt.id;
      v_response := jsonb_build_object('management_id', v_mgmt.id, 'step', 'D9');
    END IF;

  ELSIF p_operation_type = 'add_animal_to_lot' THEN
    v_response := public.fn_add_animals_to_lot(
      NULLIF(v_payload->>'lot_id', '')::uuid,
      ARRAY(SELECT jsonb_array_elements_text(COALESCE(v_payload->'animal_ids', '[]'::jsonb))::uuid)
    );
    IF NOT COALESCE((v_response->>'success')::boolean, false) THEN
      RETURN jsonb_build_object('status', 'rejected', 'event_id', p_event_id, 'error', COALESCE(v_response->>'error', 'Falha ao adicionar matriz ao lote.'), 'response', v_response);
    END IF;

  ELSIF p_operation_type = 'create_and_add_animal_to_lot' THEN
    v_response := public.fn_create_and_add_animal_to_lot(
      NULLIF(v_payload->>'lot_id', '')::uuid,
      v_payload->>'tag_number',
      NULLIF(v_payload->>'property_id', '')::uuid,
      NULLIF(v_payload->>'rfid_number', ''),
      NULLIF(v_payload->>'breed_id', '')::uuid,
      NULLIF(v_payload->>'category_id', '')::uuid,
      COALESCE(NULLIF(v_payload->>'reproductive_status', ''), 'vazia'),
      NULLIF(v_payload->>'birth_date', '')::date,
      NULLIF(v_payload->>'notes', '')
    );
    IF NOT COALESCE((v_response->>'success')::boolean, false) THEN
      RETURN jsonb_build_object('status', 'rejected', 'event_id', p_event_id, 'error', COALESCE(v_response->>'error', 'Falha ao cadastrar/vincular matriz.'), 'response', v_response);
    END IF;

  ELSIF p_operation_type = 'remove_animal_from_lot' THEN
    v_response := public.fn_remove_animal_from_lot(p_record_id);
    IF NOT COALESCE((v_response->>'success')::boolean, false) THEN
      RETURN jsonb_build_object('status', 'rejected', 'event_id', p_event_id, 'error', COALESCE(v_response->>'error', 'Falha ao remover vínculo.'), 'response', v_response);
    END IF;

  ELSE
    RETURN jsonb_build_object(
      'status', 'rejected',
      'event_id', p_event_id,
      'error', format('operation_type desconhecido: %s', p_operation_type)
    );
  END IF;

  INSERT INTO public.offline_sync_events (
    event_id, organization_id, user_id, device_id,
    operation_type, entity_table, record_id, depends_on_event_id,
    expected_updated_at, payload_hash, status, response_json
  ) VALUES (
    p_event_id, p_organization_id, v_user_id, COALESCE(NULLIF(btrim(p_device_id), ''), 'unknown'),
    p_operation_type, p_entity_table, p_record_id, p_depends_on_event_id,
    p_expected_updated_at, v_payload_hash, v_status, v_response
  );

  RETURN jsonb_build_object(
    'status', v_status,
    'event_id', p_event_id,
    'response', v_response
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_process_offline_sync_event(UUID, UUID, VARCHAR, VARCHAR, VARCHAR, UUID, JSONB, UUID, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_process_offline_sync_event(UUID, UUID, VARCHAR, VARCHAR, VARCHAR, UUID, JSONB, UUID, TIMESTAMPTZ) TO authenticated, service_role;

-- 4. RECONCILIAÇÃO HISTÓRICA ASSISTIDA (SOMENTE LEITURA)
CREATE OR REPLACE FUNCTION public.fn_reconcile_semen_inventory(
  p_organization_id UUID,
  p_physical_counts JSONB DEFAULT '[]'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_positions JSONB;
  v_legacy_comparison JSONB;
  v_fragmented JSONB;
BEGIN
  IF NOT public.has_org_role(p_organization_id, ARRAY['admin', 'veterinarian']) THEN
    RAISE EXCEPTION 'Acesso negado: reconciliação exige perfil admin ou veterinarian.';
  END IF;

  WITH legs AS (
    -- Entradas / créditos de destino
    SELECT
      m.farm_id,
      m.batch_id,
      m.owner_client_id,
      m.destination_tank_id AS tank_id,
      m.destination_canister_id AS canister_id,
      CASE WHEN m.movement_type = 'INBOUND' THEN m.quantity ELSE 0 END AS inbound_qty,
      0 AS outbound_qty,
      0 AS loss_qty,
      CASE WHEN m.movement_type = 'ADJUSTMENT_POSITIVE' THEN m.quantity ELSE 0 END AS adj_pos_qty,
      0 AS adj_neg_qty,
      CASE WHEN m.movement_type = 'TRANSFER_IN' THEN m.quantity ELSE 0 END AS transfer_in_qty,
      0 AS transfer_out_qty,
      0 AS usage_qty,
      CASE WHEN m.movement_type = 'REVERSAL' THEN m.quantity ELSE 0 END AS reversal_net_qty
    FROM public.genetic_inventory_movements m
    WHERE m.organization_id = p_organization_id
      AND m.destination_tank_id IS NOT NULL
      AND m.destination_canister_id IS NOT NULL
      AND m.movement_type IN ('INBOUND', 'ADJUSTMENT_POSITIVE', 'TRANSFER_IN', 'REVERSAL')

    UNION ALL

    -- Saídas / débitos de origem
    SELECT
      m.farm_id,
      m.batch_id,
      m.owner_client_id,
      m.source_tank_id AS tank_id,
      m.source_canister_id AS canister_id,
      0 AS inbound_qty,
      CASE WHEN m.movement_type = 'OUTBOUND' THEN m.quantity ELSE 0 END AS outbound_qty,
      CASE WHEN m.movement_type = 'LOSS' THEN m.quantity ELSE 0 END AS loss_qty,
      0 AS adj_pos_qty,
      CASE WHEN m.movement_type = 'ADJUSTMENT_NEGATIVE' THEN m.quantity ELSE 0 END AS adj_neg_qty,
      0 AS transfer_in_qty,
      CASE WHEN m.movement_type = 'TRANSFER_OUT' THEN m.quantity ELSE 0 END AS transfer_out_qty,
      CASE WHEN m.movement_type = 'USAGE' THEN m.quantity ELSE 0 END AS usage_qty,
      CASE WHEN m.movement_type = 'REVERSAL' THEN -m.quantity ELSE 0 END AS reversal_net_qty
    FROM public.genetic_inventory_movements m
    WHERE m.organization_id = p_organization_id
      AND m.source_tank_id IS NOT NULL
      AND m.source_canister_id IS NOT NULL
      AND m.movement_type IN ('OUTBOUND', 'LOSS', 'ADJUSTMENT_NEGATIVE', 'TRANSFER_OUT', 'USAGE', 'REVERSAL')
  ),
  ledger_agg AS (
    SELECT
      farm_id, batch_id, owner_client_id, tank_id, canister_id,
      SUM(inbound_qty)::int AS inbound,
      SUM(outbound_qty)::int AS outbound,
      SUM(loss_qty)::int AS loss,
      SUM(adj_pos_qty)::int AS adjustment_pos,
      SUM(adj_neg_qty)::int AS adjustment_neg,
      SUM(transfer_in_qty)::int AS transfer_in,
      SUM(transfer_out_qty)::int AS transfer_out,
      SUM(usage_qty)::int AS usage,
      SUM(reversal_net_qty)::int AS reversal_net,
      (SUM(inbound_qty) + SUM(adj_pos_qty) + SUM(transfer_in_qty)
       - SUM(outbound_qty) - SUM(loss_qty) - SUM(adj_neg_qty) - SUM(transfer_out_qty) - SUM(usage_qty)
       + SUM(reversal_net_qty))::int AS ledger_net
    FROM legs
    GROUP BY farm_id, batch_id, owner_client_id, tank_id, canister_id
  ),
  ia_agg AS (
    SELECT
      la.genetic_material_batch_id AS batch_id,
      la.genetic_tank_id AS tank_id,
      la.genetic_canister_id AS canister_id,
      la.genetic_owner_client_id AS owner_client_id,
      COUNT(*)::int AS ia_executed_count
    FROM public.iatf_lot_animals la
    JOIN public.iatf_lots l ON l.id = la.lot_id
    WHERE l.organization_id = p_organization_id
      AND la.genetic_material_batch_id IS NOT NULL
    GROUP BY la.genetic_material_batch_id, la.genetic_tank_id, la.genetic_canister_id, la.genetic_owner_client_id
  ),
  phys_input AS (
    SELECT
      NULLIF(elem->>'batch_id', '')::uuid AS batch_id,
      NULLIF(elem->>'tank_id', '')::uuid AS tank_id,
      NULLIF(elem->>'canister_id', '')::uuid AS canister_id,
      NULLIF(elem->>'owner_client_id', '')::uuid AS owner_client_id,
      (elem->>'physical_count')::int AS physical_informed
    FROM jsonb_array_elements(COALESCE(p_physical_counts, '[]'::jsonb)) elem
  )
  SELECT COALESCE(jsonb_agg(row_json ORDER BY batch_number, tank_number, canister_position), '[]'::jsonb)
  INTO v_positions
  FROM (
    SELECT
      gmb.batch_number,
      t.number AS tank_number,
      c.position_number AS canister_position,
      jsonb_build_object(
        'farm_id', bal.farm_id,
        'farm_name', f.name,
        'batch_id', bal.batch_id,
        'batch_number', gmb.batch_number,
        'tank_id', bal.tank_id,
        'tank_number', t.number,
        'canister_id', bal.canister_id,
        'canister_position', c.position_number,
        'owner_client_id', bal.owner_client_id,
        'owner_client_name', gc.name,
        'is_client_custody', (bal.owner_client_id IS NOT NULL),
        'inbound', COALESCE(la.inbound, 0),
        'outbound', COALESCE(la.outbound, 0),
        'loss', COALESCE(la.loss, 0),
        'adjustment_pos', COALESCE(la.adjustment_pos, 0),
        'adjustment_neg', COALESCE(la.adjustment_neg, 0),
        'transfer_in', COALESCE(la.transfer_in, 0),
        'transfer_out', COALESCE(la.transfer_out, 0),
        'usage', COALESCE(la.usage, 0),
        'reversal_net', COALESCE(la.reversal_net, 0),
        'ledger_net', COALESCE(la.ledger_net, 0),
        'balance_physical', bal.quantity_available,
        'balance_reserved', bal.quantity_reserved,
        'balance_in_transit', bal.quantity_in_transit,
        'balance_free', (bal.quantity_available - bal.quantity_reserved - bal.quantity_in_transit),
        'ledger_vs_balance_diff', (COALESCE(la.ledger_net, 0) - bal.quantity_available),
        'ia_executed_count', COALESCE(ia.ia_executed_count, 0),
        'physical_informed', pi.physical_informed,
        'diff_vs_physical', CASE WHEN pi.physical_informed IS NOT NULL THEN pi.physical_informed - bal.quantity_available ELSE NULL END
      ) AS row_json
    FROM public.genetic_inventory_balances bal
    JOIN public.farms f ON f.id = bal.farm_id
    JOIN public.genetic_material_batches gmb ON gmb.id = bal.batch_id
    JOIN public.semen_tanks t ON t.id = bal.tank_id
    JOIN public.semen_tank_canisters c ON c.id = bal.canister_id
    LEFT JOIN public.genetic_clients gc ON gc.id = bal.owner_client_id
    LEFT JOIN ledger_agg la
      ON la.farm_id = bal.farm_id
     AND la.batch_id = bal.batch_id
     AND la.tank_id = bal.tank_id
     AND la.canister_id = bal.canister_id
     AND la.owner_client_id IS NOT DISTINCT FROM bal.owner_client_id
    LEFT JOIN ia_agg ia
      ON ia.batch_id = bal.batch_id
     AND ia.tank_id = bal.tank_id
     AND ia.canister_id = bal.canister_id
     AND ia.owner_client_id IS NOT DISTINCT FROM bal.owner_client_id
    LEFT JOIN phys_input pi
      ON pi.batch_id = bal.batch_id
     AND pi.tank_id = bal.tank_id
     AND pi.canister_id = bal.canister_id
     AND pi.owner_client_id IS NOT DISTINCT FROM bal.owner_client_id
    WHERE bal.organization_id = p_organization_id
  ) q;

  -- Comparação legado semen_batches x livro genético (somente leitura)
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'legacy_batch_id', sb.id,
    'batch_number', sb.batch_number,
    'legacy_initial', sb.initial_quantity,
    'legacy_used', sb.used_quantity,
    'legacy_lost', sb.lost_quantity,
    'legacy_balance', (sb.initial_quantity - COALESCE(sb.used_quantity, 0) - COALESCE(sb.lost_quantity, 0)),
    'genetic_own_physical', COALESCE(proj.own_quantity_physical, 0),
    'genetic_client_custody', COALESCE(proj.client_custody_quantity, 0),
    'diff_legacy_vs_genetic_own', (sb.initial_quantity - COALESCE(sb.used_quantity, 0) - COALESCE(sb.lost_quantity, 0)) - COALESCE(proj.own_quantity_physical, 0)
  )), '[]'::jsonb)
  INTO v_legacy_comparison
  FROM public.semen_batches sb
  LEFT JOIN public.v_legacy_semen_batches_projection proj
    ON proj.organization_id = sb.organization_id
   AND public.normalize_batch_number(proj.batch_number) = public.normalize_batch_number(sb.batch_number)
  WHERE sb.organization_id = p_organization_id;

  -- Partidas potencialmente fragmentadas (mesmo número normalizado na mesma org/fazenda)
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'farm_id', farm_id,
    'normalized_batch_number', norm_batch,
    'batch_count', cnt,
    'batch_ids', batch_ids
  )), '[]'::jsonb)
  INTO v_fragmented
  FROM (
    SELECT
      gmb.farm_id,
      public.normalize_batch_number(gmb.batch_number) AS norm_batch,
      COUNT(*)::int AS cnt,
      jsonb_agg(gmb.id ORDER BY gmb.created_at) AS batch_ids
    FROM public.genetic_material_batches gmb
    WHERE gmb.organization_id = p_organization_id
      AND gmb.active = true
    GROUP BY gmb.farm_id, public.normalize_batch_number(gmb.batch_number)
    HAVING COUNT(*) > 1
  ) frag;

  RETURN jsonb_build_object(
    'organization_id', p_organization_id,
    'read_only', true,
    'generated_at', NOW(),
    'positions', v_positions,
    'legacy_comparison', v_legacy_comparison,
    'fragmented_batches', v_fragmented
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_reconcile_semen_inventory(UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_reconcile_semen_inventory(UUID, JSONB) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_reconcile_animal_conflicts(p_organization_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_conflicts JSONB;
  v_probable_resync JSONB;
BEGIN
  IF NOT public.has_org_role(p_organization_id, ARRAY['admin', 'veterinarian']) THEN
    RAISE EXCEPTION 'Acesso negado: reconciliação exige perfil admin ou veterinarian.';
  END IF;

  SELECT COALESCE(jsonb_agg(row_json), '[]'::jsonb)
  INTO v_conflicts
  FROM (
    SELECT jsonb_build_object(
      'animal_id', a.id,
      'tag_number', a.tag_number,
      'conflict_type', CASE
        WHEN COUNT(*) FILTER (WHERE la.cycle_state = 'prenha') > 1 THEN 'multiple_pregnant'
        WHEN COUNT(*) FILTER (WHERE la.cycle_state = 'prenha') >= 1
             AND COUNT(*) FILTER (WHERE la.cycle_state IN ('em_protocolo', 'inseminada')) >= 1 THEN 'pregnant_and_pending'
        ELSE 'multiple_pending'
      END,
      'cycles', jsonb_agg(jsonb_build_object(
        'lot_animal_id', la.id,
        'lot_id', la.lot_id,
        'lot_code', l.code,
        'cycle_state', la.cycle_state,
        'is_active_cycle', la.is_active_cycle,
        'pregnancy_status', la.pregnancy_status
      ) ORDER BY la.created_at)
    ) AS row_json
    FROM public.animals a
    JOIN public.iatf_lot_animals la ON la.animal_id = a.id
    JOIN public.iatf_lots l ON l.id = la.lot_id
    WHERE a.organization_id = p_organization_id
      AND la.cycle_state IN ('prenha', 'em_protocolo', 'inseminada')
    GROUP BY a.id, a.tag_number
    HAVING COUNT(*) > 1
  ) c;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'animal_id', a.id,
    'tag_number', a.tag_number,
    'from_lot_code', l1.code,
    'to_lot_code', l2.code,
    'from_state', la1.cycle_state,
    'to_state', la2.cycle_state
  )), '[]'::jsonb)
  INTO v_probable_resync
  FROM public.iatf_lot_animals la1
  JOIN public.iatf_lots l1 ON l1.id = la1.lot_id
  JOIN public.iatf_lot_animals la2 ON la2.animal_id = la1.animal_id AND la2.created_at > la1.created_at AND la2.lot_id <> la1.lot_id
  JOIN public.iatf_lots l2 ON l2.id = la2.lot_id
  JOIN public.animals a ON a.id = la1.animal_id
  WHERE a.organization_id = p_organization_id
    AND la1.cycle_state = 'vazia_liberada'
    AND la1.resynced_to_lot_id IS NULL;

  RETURN jsonb_build_object(
    'organization_id', p_organization_id,
    'read_only', true,
    'generated_at', NOW(),
    'conflicts', v_conflicts,
    'probable_resyncs', v_probable_resync
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_reconcile_animal_conflicts(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_reconcile_animal_conflicts(UUID) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_apply_approved_reconciliation_adjustment(
  p_organization_id UUID,
  p_farm_id UUID,
  p_batch_id UUID,
  p_tank_id UUID,
  p_canister_id UUID,
  p_owner_client_id UUID,
  p_quantity INT,
  p_is_positive BOOLEAN,
  p_reason VARCHAR,
  p_physical_count_ref VARCHAR,
  p_idempotency_key VARCHAR
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_mov_id UUID;
BEGIN
  IF NOT public.has_org_role(p_organization_id, ARRAY['admin']) THEN
    RAISE EXCEPTION 'Apenas administradores ativos podem aplicar ajuste compensatório de reconciliação.';
  END IF;

  IF p_physical_count_ref IS NULL OR btrim(p_physical_count_ref) = '' THEN
    RAISE EXCEPTION 'Referência do inventário físico aprovado é obrigatória.';
  END IF;

  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN
    RAISE EXCEPTION 'idempotency_key é obrigatória para ajuste de reconciliação.';
  END IF;

  v_mov_id := public.fn_process_genetic_adjustment(
    p_organization_id,
    p_farm_id,
    p_batch_id,
    'SEMEN',
    p_tank_id,
    p_canister_id,
    p_owner_client_id,
    p_quantity,
    p_is_positive,
    false,
    p_reason,
    'Ajuste compensatório de reconciliação aprovado | Inventário: ' || p_physical_count_ref,
    COALESCE(auth.uid()::text, 'admin'),
    p_idempotency_key
  );

  RETURN jsonb_build_object(
    'success', true,
    'movement_id', v_mov_id,
    'applied_by_user_id', auth.uid(),
    'physical_count_ref', p_physical_count_ref
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_apply_approved_reconciliation_adjustment(UUID, UUID, UUID, UUID, UUID, UUID, INT, BOOLEAN, VARCHAR, VARCHAR, VARCHAR) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_apply_approved_reconciliation_adjustment(UUID, UUID, UUID, UUID, UUID, UUID, INT, BOOLEAN, VARCHAR, VARCHAR, VARCHAR) TO authenticated, service_role;
