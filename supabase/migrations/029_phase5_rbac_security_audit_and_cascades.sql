-- ============================================================================
-- Migration 029 — Fase 5: RBAC estrito no servidor, auditoria append-only,
-- proteção de último admin, revogação de push ao inativar, validação
-- cross-tenant/cross-farm e bloqueio de cascatas destrutivas.
-- Branch/Ambiente alvo: staging (jqdfurmccmshsilwldnh)
-- NÃO EXECUTAR EM PRODUÇÃO SEM RECONFERÊNCIA E AUTORIZAÇÃO SEPARADA
-- ============================================================================

-- 1. Papéis formais por organização e helpers RBAC
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_organization_members_role'
      AND conrelid = 'public.organization_members'::regclass
  ) THEN
    ALTER TABLE public.organization_members
      ADD CONSTRAINT chk_organization_members_role
      CHECK (role IN ('admin', 'veterinarian', 'operator', 'viewer'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_organization_members_status'
      AND conrelid = 'public.organization_members'::regclass
  ) THEN
    ALTER TABLE public.organization_members
      ADD CONSTRAINT chk_organization_members_status
      CHECK (status IN ('active', 'inactive'));
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.get_org_role(p_org_id UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
  SELECT om.role
  FROM public.organization_members om
  WHERE om.organization_id = p_org_id
    AND om.user_id = auth.uid()
    AND om.status = 'active'
  LIMIT 1;
$function$;

CREATE OR REPLACE FUNCTION public.can_write_org(p_org_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
  SELECT COALESCE(public.get_org_role(p_org_id) IN ('admin', 'veterinarian', 'operator'), false);
$function$;

CREATE OR REPLACE FUNCTION public.can_admin_org(p_org_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
  SELECT COALESCE(public.get_org_role(p_org_id) = 'admin', false);
$function$;

CREATE OR REPLACE FUNCTION public.can_adjust_or_reverse(p_org_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
  SELECT COALESCE(public.get_org_role(p_org_id) IN ('admin', 'veterinarian'), false);
$function$;

REVOKE ALL ON FUNCTION public.get_org_role(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.can_write_org(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.can_admin_org(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.can_adjust_or_reverse(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_org_role(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_write_org(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_admin_org(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_adjust_or_reverse(UUID) TO authenticated;

-- 2. Auditoria de segurança append-only
CREATE TABLE IF NOT EXISTS public.security_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL,
  farm_id UUID,
  actor_user_id UUID,
  action VARCHAR(80) NOT NULL,
  entity_table VARCHAR(80) NOT NULL,
  entity_id TEXT,
  before_data JSONB,
  after_data JSONB,
  reason TEXT,
  reference_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_security_audit_org_created
  ON public.security_audit_logs (organization_id, created_at DESC);

ALTER TABLE public.security_audit_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "security_audit_select_admin" ON public.security_audit_logs;
CREATE POLICY "security_audit_select_admin"
  ON public.security_audit_logs
  FOR SELECT
  TO authenticated
  USING (public.can_admin_org(organization_id));

REVOKE ALL ON public.security_audit_logs FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER, REFERENCES ON public.security_audit_logs FROM authenticated;
GRANT SELECT ON public.security_audit_logs TO authenticated;

CREATE OR REPLACE FUNCTION public.fn_block_audit_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $function$
BEGIN
  RAISE EXCEPTION 'security_audit_logs é imutável (append-only).';
END;
$function$;

DROP TRIGGER IF EXISTS trg_security_audit_logs_immutable ON public.security_audit_logs;
CREATE TRIGGER trg_security_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON public.security_audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_block_audit_mutation();

CREATE OR REPLACE FUNCTION public.fn_write_security_audit(
  p_organization_id UUID,
  p_farm_id UUID,
  p_action VARCHAR,
  p_entity_table VARCHAR,
  p_entity_id TEXT,
  p_before JSONB,
  p_after JSONB,
  p_reason TEXT,
  p_reference_id TEXT DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
BEGIN
  INSERT INTO public.security_audit_logs (
    organization_id,
    farm_id,
    actor_user_id,
    action,
    entity_table,
    entity_id,
    before_data,
    after_data,
    reason,
    reference_id
  ) VALUES (
    p_organization_id,
    p_farm_id,
    auth.uid(),
    p_action,
    p_entity_table,
    p_entity_id,
    p_before,
    p_after,
    p_reason,
    p_reference_id
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_write_security_audit(UUID, UUID, VARCHAR, VARCHAR, TEXT, JSONB, JSONB, TEXT, TEXT) FROM PUBLIC, anon, authenticated;

-- 3. Split RBAC nas policies RLS (viewer somente leitura em todas as tabelas!)
DO $$
DECLARE
  v_tbl TEXT;
  v_op_tables TEXT[] := ARRAY[
    'animals', 'animal_categories', 'animal_managements', 'breeds', 'bulls',
    'genetic_centers', 'genetic_material_batches', 'genetic_materials',
    'iatf_lots', 'input_losses', 'management_events', 'properties',
    'semen_tank_canisters', 'semen_tanks', 'tank_nitrogen_measurements',
    'veterinarians'
  ];
  v_admin_del_tables TEXT[] := ARRAY['reproductive_seasons', 'protocols', 'genetic_clients'];
BEGIN
  FOREACH v_tbl IN ARRAY v_op_tables LOOP
    EXECUTE format('DROP POLICY IF EXISTS "tenant_isolation_%I" ON public.%I', v_tbl, v_tbl);
    EXECUTE format('DROP POLICY IF EXISTS "rbac_select_%I" ON public.%I', v_tbl, v_tbl);
    EXECUTE format('DROP POLICY IF EXISTS "rbac_insert_%I" ON public.%I', v_tbl, v_tbl);
    EXECUTE format('DROP POLICY IF EXISTS "rbac_update_%I" ON public.%I', v_tbl, v_tbl);
    EXECUTE format('DROP POLICY IF EXISTS "rbac_delete_%I" ON public.%I', v_tbl, v_tbl);

    EXECUTE format(
      'CREATE POLICY "rbac_select_%I" ON public.%I FOR SELECT TO authenticated USING (organization_id IN (SELECT get_user_org_ids()))',
      v_tbl, v_tbl
    );
    EXECUTE format(
      'CREATE POLICY "rbac_insert_%I" ON public.%I FOR INSERT TO authenticated WITH CHECK (public.can_write_org(organization_id))',
      v_tbl, v_tbl
    );
    EXECUTE format(
      'CREATE POLICY "rbac_update_%I" ON public.%I FOR UPDATE TO authenticated USING (public.can_write_org(organization_id)) WITH CHECK (public.can_write_org(organization_id))',
      v_tbl, v_tbl
    );
    EXECUTE format(
      'CREATE POLICY "rbac_delete_%I" ON public.%I FOR DELETE TO authenticated USING (public.can_write_org(organization_id))',
      v_tbl, v_tbl
    );
  END LOOP;

  FOREACH v_tbl IN ARRAY v_admin_del_tables LOOP
    EXECUTE format('DROP POLICY IF EXISTS "tenant_isolation_%I" ON public.%I', v_tbl, v_tbl);
    EXECUTE format('DROP POLICY IF EXISTS "rbac_select_%I" ON public.%I', v_tbl, v_tbl);
    EXECUTE format('DROP POLICY IF EXISTS "rbac_insert_%I" ON public.%I', v_tbl, v_tbl);
    EXECUTE format('DROP POLICY IF EXISTS "rbac_update_%I" ON public.%I', v_tbl, v_tbl);
    EXECUTE format('DROP POLICY IF EXISTS "rbac_delete_%I" ON public.%I', v_tbl, v_tbl);

    EXECUTE format(
      'CREATE POLICY "rbac_select_%I" ON public.%I FOR SELECT TO authenticated USING (organization_id IN (SELECT get_user_org_ids()))',
      v_tbl, v_tbl
    );
    EXECUTE format(
      'CREATE POLICY "rbac_insert_%I" ON public.%I FOR INSERT TO authenticated WITH CHECK (public.can_write_org(organization_id))',
      v_tbl, v_tbl
    );
    EXECUTE format(
      'CREATE POLICY "rbac_update_%I" ON public.%I FOR UPDATE TO authenticated USING (public.can_write_org(organization_id)) WITH CHECK (public.can_write_org(organization_id))',
      v_tbl, v_tbl
    );
    EXECUTE format(
      'CREATE POLICY "rbac_delete_%I" ON public.%I FOR DELETE TO authenticated USING (public.can_admin_org(organization_id))',
      v_tbl, v_tbl
    );
  END LOOP;
END $$;

-- farms: somente admin cria, edita ou remove fazendas
DROP POLICY IF EXISTS "tenant_isolation_farms" ON public.farms;
DROP POLICY IF EXISTS "rbac_select_farms" ON public.farms;
DROP POLICY IF EXISTS "rbac_insert_farms" ON public.farms;
DROP POLICY IF EXISTS "rbac_update_farms" ON public.farms;
DROP POLICY IF EXISTS "rbac_delete_farms" ON public.farms;
CREATE POLICY "rbac_select_farms" ON public.farms FOR SELECT TO authenticated USING (organization_id IN (SELECT get_user_org_ids()));
CREATE POLICY "rbac_insert_farms" ON public.farms FOR INSERT TO authenticated WITH CHECK (public.can_admin_org(organization_id));
CREATE POLICY "rbac_update_farms" ON public.farms FOR UPDATE TO authenticated USING (public.can_admin_org(organization_id)) WITH CHECK (public.can_admin_org(organization_id));
CREATE POLICY "rbac_delete_farms" ON public.farms FOR DELETE TO authenticated USING (public.can_admin_org(organization_id));

-- iatf_lot_animals (parent: iatf_lots)
DROP POLICY IF EXISTS "tenant_isolation_iatf_lot_animals" ON public.iatf_lot_animals;
DROP POLICY IF EXISTS "rbac_select_iatf_lot_animals" ON public.iatf_lot_animals;
DROP POLICY IF EXISTS "rbac_insert_iatf_lot_animals" ON public.iatf_lot_animals;
DROP POLICY IF EXISTS "rbac_update_iatf_lot_animals" ON public.iatf_lot_animals;
DROP POLICY IF EXISTS "rbac_delete_iatf_lot_animals" ON public.iatf_lot_animals;
CREATE POLICY "rbac_select_iatf_lot_animals" ON public.iatf_lot_animals FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.iatf_lots l WHERE l.id = iatf_lot_animals.lot_id AND l.organization_id IN (SELECT get_user_org_ids())));
CREATE POLICY "rbac_insert_iatf_lot_animals" ON public.iatf_lot_animals FOR INSERT TO authenticated
  WITH CHECK (EXISTS (SELECT 1 FROM public.iatf_lots l WHERE l.id = iatf_lot_animals.lot_id AND public.can_write_org(l.organization_id)));
CREATE POLICY "rbac_update_iatf_lot_animals" ON public.iatf_lot_animals FOR UPDATE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.iatf_lots l WHERE l.id = iatf_lot_animals.lot_id AND public.can_write_org(l.organization_id)))
  WITH CHECK (EXISTS (SELECT 1 FROM public.iatf_lots l WHERE l.id = iatf_lot_animals.lot_id AND public.can_write_org(l.organization_id)));
CREATE POLICY "rbac_delete_iatf_lot_animals" ON public.iatf_lot_animals FOR DELETE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.iatf_lots l WHERE l.id = iatf_lot_animals.lot_id AND public.can_write_org(l.organization_id)));

-- protocol_steps (parent: protocols)
DROP POLICY IF EXISTS "tenant_isolation_protocol_steps" ON public.protocol_steps;
DROP POLICY IF EXISTS "rbac_select_protocol_steps" ON public.protocol_steps;
DROP POLICY IF EXISTS "rbac_insert_protocol_steps" ON public.protocol_steps;
DROP POLICY IF EXISTS "rbac_update_protocol_steps" ON public.protocol_steps;
DROP POLICY IF EXISTS "rbac_delete_protocol_steps" ON public.protocol_steps;
CREATE POLICY "rbac_select_protocol_steps" ON public.protocol_steps FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.protocols p WHERE p.id = protocol_steps.protocol_id AND p.organization_id IN (SELECT get_user_org_ids())));
CREATE POLICY "rbac_insert_protocol_steps" ON public.protocol_steps FOR INSERT TO authenticated
  WITH CHECK (EXISTS (SELECT 1 FROM public.protocols p WHERE p.id = protocol_steps.protocol_id AND public.can_write_org(p.organization_id)));
CREATE POLICY "rbac_update_protocol_steps" ON public.protocol_steps FOR UPDATE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.protocols p WHERE p.id = protocol_steps.protocol_id AND public.can_write_org(p.organization_id)))
  WITH CHECK (EXISTS (SELECT 1 FROM public.protocols p WHERE p.id = protocol_steps.protocol_id AND public.can_write_org(p.organization_id)));
CREATE POLICY "rbac_delete_protocol_steps" ON public.protocol_steps FOR DELETE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.protocols p WHERE p.id = protocol_steps.protocol_id AND public.can_write_org(p.organization_id)));

-- 4. RBAC + autoria real + imutabilidade + auditoria no ledger genético
CREATE OR REPLACE FUNCTION public.fn_enforce_movement_rbac_and_audit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_uid UUID := auth.uid();
  v_role TEXT;
BEGIN
  -- Validação cross-tenant / cross-farm em referências do movimento
  IF NOT EXISTS (SELECT 1 FROM public.farms f WHERE f.id = NEW.farm_id AND f.organization_id = NEW.organization_id) THEN
    RAISE EXCEPTION 'Fazenda não pertence à organização informada.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.genetic_material_batches b WHERE b.id = NEW.batch_id AND b.organization_id = NEW.organization_id) THEN
    RAISE EXCEPTION 'Partida genética não pertence à organização informada.';
  END IF;

  IF NEW.source_tank_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.semen_tanks t WHERE t.id = NEW.source_tank_id AND t.organization_id = NEW.organization_id AND t.farm_id = NEW.farm_id
  ) THEN
    RAISE EXCEPTION 'Botijão de origem inválido para organização/fazenda.';
  END IF;

  IF NEW.destination_tank_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.semen_tanks t WHERE t.id = NEW.destination_tank_id AND t.organization_id = NEW.organization_id AND t.farm_id = NEW.farm_id
  ) THEN
    RAISE EXCEPTION 'Botijão de destino inválido para organização/fazenda.';
  END IF;

  IF NEW.source_canister_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.semen_tank_canisters c WHERE c.id = NEW.source_canister_id AND c.organization_id = NEW.organization_id AND c.farm_id = NEW.farm_id
  ) THEN
    RAISE EXCEPTION 'Caneca de origem inválida para organização/fazenda.';
  END IF;

  IF NEW.destination_canister_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.semen_tank_canisters c WHERE c.id = NEW.destination_canister_id AND c.organization_id = NEW.organization_id AND c.farm_id = NEW.farm_id
  ) THEN
    RAISE EXCEPTION 'Caneca de destino inválida para organização/fazenda.';
  END IF;

  IF NEW.owner_client_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.genetic_clients gc WHERE gc.id = NEW.owner_client_id AND gc.organization_id = NEW.organization_id
  ) THEN
    RAISE EXCEPTION 'Cliente/proprietário não pertence à organização informada.';
  END IF;

  IF v_uid IS NOT NULL THEN
    -- Nunca confiar em created_by livre enviado pelo cliente
    NEW.created_by := v_uid::text;
    v_role := public.get_org_role(NEW.organization_id);

    IF v_role IS NULL OR v_role = 'viewer' THEN
      RAISE EXCEPTION 'Permissão negada: usuário sem permissão de escrita no estoque.';
    END IF;

    IF NEW.movement_type IN ('ADJUSTMENT_POSITIVE', 'ADJUSTMENT_NEGATIVE') AND v_role <> 'admin' THEN
      RAISE EXCEPTION 'Apenas administradores ativos podem executar ajustes de saldo.';
    END IF;

    IF NEW.movement_type = 'REVERSAL' AND v_role NOT IN ('admin', 'veterinarian') THEN
      RAISE EXCEPTION 'Apenas administradores ou veterinários podem executar estornos.';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_audit_movement_after_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
BEGIN
  IF NEW.movement_type IN ('ADJUSTMENT_POSITIVE', 'ADJUSTMENT_NEGATIVE', 'LOSS', 'REVERSAL') THEN
    PERFORM public.fn_write_security_audit(
      NEW.organization_id,
      NEW.farm_id,
      'genetic_movement_' || LOWER(NEW.movement_type),
      'genetic_inventory_movements',
      NEW.id::text,
      NULL,
      to_jsonb(NEW),
      NEW.reason,
      COALESCE(NEW.reference_id::text, NEW.idempotency_key)
    );
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_block_movement_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $function$
BEGIN
  RAISE EXCEPTION 'Ledger genético é imutável (append-only). Use estorno ou ajuste compensatório.';
END;
$function$;

DROP TRIGGER IF EXISTS trg_enforce_movement_rbac_and_audit ON public.genetic_inventory_movements;
CREATE TRIGGER trg_enforce_movement_rbac_and_audit
  BEFORE INSERT ON public.genetic_inventory_movements
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_enforce_movement_rbac_and_audit();

DROP TRIGGER IF EXISTS trg_audit_movement_after_insert ON public.genetic_inventory_movements;
CREATE TRIGGER trg_audit_movement_after_insert
  AFTER INSERT ON public.genetic_inventory_movements
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_audit_movement_after_insert();

DROP TRIGGER IF EXISTS trg_block_movement_mutation ON public.genetic_inventory_movements;
CREATE TRIGGER trg_block_movement_mutation
  BEFORE UPDATE OR DELETE ON public.genetic_inventory_movements
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_block_movement_mutation();

-- 5. Proteção de último admin, anti-autopromoção, revogação de push e auditoria em organization_members
CREATE OR REPLACE FUNCTION public.fn_org_members_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_uid UUID := auth.uid();
  v_other_admins INT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF v_uid IS NOT NULL AND NOT public.can_admin_org(NEW.organization_id) THEN
      RAISE EXCEPTION 'Autopromoção ou inclusão de membro não autorizada.';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF v_uid IS NOT NULL AND NOT public.can_admin_org(OLD.organization_id) THEN
      RAISE EXCEPTION 'Autopromoção ou alteração de equipe não autorizada.';
    END IF;

    IF OLD.role = 'admin' AND OLD.status = 'active'
       AND (NEW.role <> 'admin' OR NEW.status <> 'active' OR NEW.organization_id <> OLD.organization_id) THEN
      SELECT COUNT(*)::int INTO v_other_admins
      FROM public.organization_members om
      WHERE om.organization_id = OLD.organization_id
        AND om.role = 'admin'
        AND om.status = 'active'
        AND om.id <> OLD.id;

      IF v_other_admins = 0 THEN
        RAISE EXCEPTION 'Não é possível rebaixar ou inativar o último administrador ativo da organização.';
      END IF;
    END IF;

    -- Ao inativar membro, revoga imediatamente suas assinaturas push nesta organização
    IF OLD.status = 'active' AND NEW.status = 'inactive' THEN
      DELETE FROM public.push_subscriptions
      WHERE user_id = NEW.user_id
        AND organization_id = NEW.organization_id;
    END IF;

    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF v_uid IS NOT NULL AND NOT public.can_admin_org(OLD.organization_id) THEN
      RAISE EXCEPTION 'Remoção de membro não autorizada.';
    END IF;

    IF OLD.role = 'admin' AND OLD.status = 'active' THEN
      SELECT COUNT(*)::int INTO v_other_admins
      FROM public.organization_members om
      WHERE om.organization_id = OLD.organization_id
        AND om.role = 'admin'
        AND om.status = 'active'
        AND om.id <> OLD.id;

      IF v_other_admins = 0 THEN
        RAISE EXCEPTION 'Não é possível remover o último administrador ativo da organização.';
      END IF;
    END IF;

    DELETE FROM public.push_subscriptions
    WHERE user_id = OLD.user_id
      AND organization_id = OLD.organization_id;

    RETURN OLD;
  END IF;

  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_org_members_audit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM public.fn_write_security_audit(
      NEW.organization_id, NULL, 'member_added', 'organization_members', NEW.id::text,
      NULL, to_jsonb(NEW), 'Inclusão de membro', NEW.user_id::text
    );
  ELSIF TG_OP = 'UPDATE' THEN
    PERFORM public.fn_write_security_audit(
      NEW.organization_id, NULL, 'member_updated', 'organization_members', NEW.id::text,
      to_jsonb(OLD), to_jsonb(NEW), 'Alteração de papel/status de membro', NEW.user_id::text
    );
  ELSIF TG_OP = 'DELETE' THEN
    PERFORM public.fn_write_security_audit(
      OLD.organization_id, NULL, 'member_deleted', 'organization_members', OLD.id::text,
      to_jsonb(OLD), NULL, 'Remoção de membro', OLD.user_id::text
    );
  END IF;
  RETURN NULL;
END;
$function$;

DROP TRIGGER IF EXISTS trg_org_members_guard ON public.organization_members;
CREATE TRIGGER trg_org_members_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.organization_members
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_org_members_guard();

DROP TRIGGER IF EXISTS trg_org_members_audit ON public.organization_members;
CREATE TRIGGER trg_org_members_audit
  AFTER INSERT OR UPDATE OR DELETE ON public.organization_members
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_org_members_audit();

-- 6. Validação cross-tenant e cross-farm em lotes, vínculos e canecas
CREATE OR REPLACE FUNCTION public.fn_validate_lot_refs()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.farms f WHERE f.id = NEW.farm_id AND f.organization_id = NEW.organization_id) THEN
    RAISE EXCEPTION 'Fazenda do lote não pertence à organização informada.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.reproductive_seasons rs WHERE rs.id = NEW.season_id AND rs.organization_id = NEW.organization_id) THEN
    RAISE EXCEPTION 'Estação reprodutiva não pertence à organização informada.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.protocols pr WHERE pr.id = NEW.protocol_id AND pr.organization_id = NEW.organization_id) THEN
    RAISE EXCEPTION 'Protocolo não pertence à organização informada.';
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_validate_lot_refs ON public.iatf_lots;
CREATE TRIGGER trg_validate_lot_refs
  BEFORE INSERT OR UPDATE ON public.iatf_lots
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_validate_lot_refs();

CREATE OR REPLACE FUNCTION public.fn_validate_lot_animal_refs()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_org UUID;
  v_farm UUID;
BEGIN
  SELECT organization_id, farm_id INTO v_org, v_farm
  FROM public.iatf_lots WHERE id = NEW.lot_id;

  IF v_org IS NULL THEN
    RAISE EXCEPTION 'Lote informado não encontrado.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.animals a
    WHERE a.id = NEW.animal_id AND a.organization_id = v_org AND a.farm_id = v_farm
  ) THEN
    RAISE EXCEPTION 'Matriz não pertence à mesma organização/fazenda do lote.';
  END IF;

  IF NEW.bull_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.bulls b WHERE b.id = NEW.bull_id AND b.organization_id = v_org
  ) THEN
    RAISE EXCEPTION 'Touro não pertence à organização do lote.';
  END IF;

  IF NEW.genetic_material_batch_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.genetic_material_batches gmb WHERE gmb.id = NEW.genetic_material_batch_id AND gmb.organization_id = v_org
  ) THEN
    RAISE EXCEPTION 'Partida genética não pertence à organização do lote.';
  END IF;

  IF NEW.genetic_owner_client_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.genetic_clients gc WHERE gc.id = NEW.genetic_owner_client_id AND gc.organization_id = v_org
  ) THEN
    RAISE EXCEPTION 'Cliente/proprietário não pertence à organização do lote.';
  END IF;

  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_validate_lot_animal_refs ON public.iatf_lot_animals;
CREATE TRIGGER trg_validate_lot_animal_refs
  BEFORE INSERT OR UPDATE ON public.iatf_lot_animals
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_validate_lot_animal_refs();

CREATE OR REPLACE FUNCTION public.fn_validate_canister_refs()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.semen_tanks t
    WHERE t.id = NEW.tank_id AND t.organization_id = NEW.organization_id AND t.farm_id = NEW.farm_id
  ) THEN
    RAISE EXCEPTION 'Botijão não pertence à mesma organização/fazenda da caneca.';
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_validate_canister_refs ON public.semen_tank_canisters;
CREATE TRIGGER trg_validate_canister_refs
  BEFORE INSERT OR UPDATE ON public.semen_tank_canisters
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_validate_canister_refs();

-- 7. Revisão de cascatas destrutivas (impedir custódia virar estoque próprio!)
ALTER TABLE public.genetic_inventory_balances
  DROP CONSTRAINT IF EXISTS genetic_inventory_balances_owner_client_id_fkey,
  ADD CONSTRAINT genetic_inventory_balances_owner_client_id_fkey
    FOREIGN KEY (owner_client_id) REFERENCES public.genetic_clients(id) ON DELETE RESTRICT;

ALTER TABLE public.genetic_inventory_movements
  DROP CONSTRAINT IF EXISTS genetic_inventory_movements_owner_client_id_fkey,
  ADD CONSTRAINT genetic_inventory_movements_owner_client_id_fkey
    FOREIGN KEY (owner_client_id) REFERENCES public.genetic_clients(id) ON DELETE RESTRICT;

ALTER TABLE public.genetic_inventory_reservations
  DROP CONSTRAINT IF EXISTS genetic_inventory_reservations_owner_client_id_fkey,
  ADD CONSTRAINT genetic_inventory_reservations_owner_client_id_fkey
    FOREIGN KEY (owner_client_id) REFERENCES public.genetic_clients(id) ON DELETE RESTRICT;

ALTER TABLE public.genetic_field_transits
  DROP CONSTRAINT IF EXISTS genetic_field_transits_owner_client_id_fkey,
  ADD CONSTRAINT genetic_field_transits_owner_client_id_fkey
    FOREIGN KEY (owner_client_id) REFERENCES public.genetic_clients(id) ON DELETE RESTRICT;

ALTER TABLE public.iatf_lot_animals
  DROP CONSTRAINT IF EXISTS iatf_lot_animals_genetic_owner_client_id_fkey,
  ADD CONSTRAINT iatf_lot_animals_genetic_owner_client_id_fkey
    FOREIGN KEY (genetic_owner_client_id) REFERENCES public.genetic_clients(id) ON DELETE RESTRICT;

ALTER TABLE public.animal_managements
  DROP CONSTRAINT IF EXISTS animal_managements_genetic_owner_client_id_fkey,
  ADD CONSTRAINT animal_managements_genetic_owner_client_id_fkey
    FOREIGN KEY (genetic_owner_client_id) REFERENCES public.genetic_clients(id) ON DELETE RESTRICT;

CREATE OR REPLACE FUNCTION public.fn_guard_genetic_client_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
BEGIN
  IF EXISTS (SELECT 1 FROM public.genetic_inventory_balances WHERE owner_client_id = OLD.id AND quantity_available > 0) THEN
    RAISE EXCEPTION 'Cliente possui saldo em custódia. Não é permitido excluir (isso preservaria custódia sem dono).';
  END IF;
  IF EXISTS (SELECT 1 FROM public.genetic_inventory_movements WHERE owner_client_id = OLD.id) THEN
    RAISE EXCEPTION 'Cliente possui histórico no ledger genético. Inative o cadastro em vez de excluir.';
  END IF;

  PERFORM public.fn_write_security_audit(
    OLD.organization_id, OLD.farm_id, 'genetic_client_deleted', 'genetic_clients', OLD.id::text,
    to_jsonb(OLD), NULL, 'Exclusão administrativa de cliente sem custódia/histórico', NULL
  );
  RETURN OLD;
END;
$function$;

DROP TRIGGER IF EXISTS trg_guard_genetic_client_delete ON public.genetic_clients;
CREATE TRIGGER trg_guard_genetic_client_delete
  BEFORE DELETE ON public.genetic_clients
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_guard_genetic_client_delete();

CREATE OR REPLACE FUNCTION public.fn_guard_destructive_parent_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_confirm TEXT := current_setting('app.confirm_destructive_delete', true);
BEGIN
  IF v_confirm IS DISTINCT FROM ('CONFIRM_DELETE_' || OLD.id::text) THEN
    RAISE EXCEPTION 'Exclusão em cascata de % bloqueada sem confirmação administrativa explícita.', TG_TABLE_NAME;
  END IF;

  PERFORM public.fn_write_security_audit(
    CASE WHEN TG_TABLE_NAME = 'organizations' THEN OLD.id ELSE OLD.organization_id END,
    CASE WHEN TG_TABLE_NAME = 'farms' THEN OLD.id ELSE NULL END,
    TG_TABLE_NAME || '_deleted',
    TG_TABLE_NAME,
    OLD.id::text,
    to_jsonb(OLD),
    NULL,
    'Exclusão destrutiva confirmada explicitamente',
    NULL
  );
  RETURN OLD;
END;
$function$;

DROP TRIGGER IF EXISTS trg_guard_farm_delete ON public.farms;
CREATE TRIGGER trg_guard_farm_delete
  BEFORE DELETE ON public.farms
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_guard_destructive_parent_delete();

DROP TRIGGER IF EXISTS trg_guard_org_delete ON public.organizations;
CREATE TRIGGER trg_guard_org_delete
  BEFORE DELETE ON public.organizations
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_guard_destructive_parent_delete();
