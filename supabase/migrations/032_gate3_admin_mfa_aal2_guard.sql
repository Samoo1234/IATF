-- =============================================================================
-- Migration 032: Gate 3 — Guarda server-side MFA (aal2) para ações administrativas
-- Ambiente: STAGING ONLY (jqdfurmccmshsilwldnh)
-- =============================================================================

CREATE OR REPLACE FUNCTION public.fn_assert_admin_mfa_aal2()
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth'
AS $function$
DECLARE
  v_uid UUID := auth.uid();
  v_aal TEXT := COALESCE(auth.jwt() ->> 'aal', 'aal1');
BEGIN
  IF v_uid IS NULL THEN
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM auth.mfa_factors mf
    WHERE mf.user_id = v_uid
      AND mf.status = 'verified'
  ) AND v_aal <> 'aal2' THEN
    RAISE EXCEPTION 'Autenticação em dois fatores (MFA/aal2) obrigatória para ações administrativas.'
      USING ERRCODE = '42501';
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_trg_enforce_org_members_admin_mfa()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth'
AS $function$
BEGIN
  PERFORM public.fn_assert_admin_mfa_aal2();
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_enforce_org_members_admin_mfa ON public.organization_members;
CREATE TRIGGER trg_enforce_org_members_admin_mfa
  BEFORE INSERT OR UPDATE OR DELETE ON public.organization_members
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_trg_enforce_org_members_admin_mfa();

CREATE OR REPLACE FUNCTION public.fn_enforce_movement_rbac_and_audit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE v_uid UUID := auth.uid(); v_role TEXT;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.farms f WHERE f.id = NEW.farm_id AND f.organization_id = NEW.organization_id) THEN RAISE EXCEPTION 'Fazenda não pertence à organização informada.'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.genetic_material_batches b WHERE b.id = NEW.batch_id AND b.organization_id = NEW.organization_id) THEN RAISE EXCEPTION 'Partida genética não pertence à organização informada.'; END IF;
  IF NEW.source_tank_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.semen_tanks t WHERE t.id = NEW.source_tank_id AND t.organization_id = NEW.organization_id AND t.farm_id = NEW.farm_id) THEN RAISE EXCEPTION 'Botijão de origem inválido para organização/fazenda.'; END IF;
  IF NEW.destination_tank_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.semen_tanks t WHERE t.id = NEW.destination_tank_id AND t.organization_id = NEW.organization_id AND t.farm_id = NEW.farm_id) THEN RAISE EXCEPTION 'Botijão de destino inválido para organização/fazenda.'; END IF;
  IF NEW.source_canister_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.semen_tank_canisters c WHERE c.id = NEW.source_canister_id AND c.organization_id = NEW.organization_id AND c.farm_id = NEW.farm_id) THEN RAISE EXCEPTION 'Caneca de origem inválida para organização/fazenda.'; END IF;
  IF NEW.destination_canister_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.semen_tank_canisters c WHERE c.id = NEW.destination_canister_id AND c.organization_id = NEW.organization_id AND c.farm_id = NEW.farm_id) THEN RAISE EXCEPTION 'Caneca de destino inválida para organização/fazenda.'; END IF;
  IF NEW.owner_client_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.genetic_clients gc WHERE gc.id = NEW.owner_client_id AND gc.organization_id = NEW.organization_id) THEN RAISE EXCEPTION 'Cliente/proprietário não pertence à organização informada.'; END IF;
  IF v_uid IS NOT NULL THEN
    NEW.created_by := v_uid::text;
    v_role := public.get_org_role(NEW.organization_id);
    IF v_role IS NULL OR v_role = 'viewer' THEN RAISE EXCEPTION 'Permissão negada: usuário sem permissão de escrita no estoque.'; END IF;
    IF NEW.movement_type IN ('ADJUSTMENT_POSITIVE', 'ADJUSTMENT_NEGATIVE') THEN
      IF v_role <> 'admin' THEN RAISE EXCEPTION 'Apenas administradores ativos podem executar ajustes de saldo.'; END IF;
      PERFORM public.fn_assert_admin_mfa_aal2();
    END IF;
    IF NEW.movement_type = 'REVERSAL' AND v_role NOT IN ('admin', 'veterinarian') THEN RAISE EXCEPTION 'Apenas administradores ou veterinários podem executar estornos.'; END IF;
  END IF;
  RETURN NEW;
END; $function$;

REVOKE ALL ON FUNCTION public.fn_assert_admin_mfa_aal2() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_assert_admin_mfa_aal2() TO authenticated;

REVOKE ALL ON FUNCTION public.fn_trg_enforce_org_members_admin_mfa() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_trg_enforce_org_members_admin_mfa() TO authenticated;
