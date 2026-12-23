-- ============================================================================
-- MIGRATION 020: FASE 0 — HARDENING DE SEGURANÇA, GRANTS, DEFAULT PRIVILEGES,
-- LEDGER/SALDO/AUDITORIA GENÉTICOS SOMENTE VIA RPC E PUSH_SUBSCRIPTIONS
-- ============================================================================
-- ATENÇÃO: NÃO ALTERA SALDO HISTÓRICO NEM REESCREVE MOVIMENTOS.
-- NÃO CRIA/INVENTA CORPO DE TRIGGERS LEGADAS (trg_handle_semen_batch_usage e
-- trg_calculate_expected_parturition devem ser extraídas de produção via
-- pg_get_functiondef/pg_get_triggerdef antes de versionamento literal).

-- 1. Helper de papel ativo na organização (RBAC)
CREATE OR REPLACE FUNCTION public.has_org_role(p_org_id UUID, p_roles TEXT[])
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.organization_members
    WHERE organization_id = p_org_id
      AND user_id = (SELECT auth.uid())
      AND role = ANY(p_roles)
      AND COALESCE(status, 'active') = 'active'
  );
$$;

REVOKE EXECUTE ON FUNCTION public.has_org_role(UUID, TEXT[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_org_role(UUID, TEXT[]) TO authenticated, service_role;

-- Endurecer assert_org_farm_access para recusar viewer e membros inativos
CREATE OR REPLACE FUNCTION public.assert_org_farm_access(p_org_id UUID, p_farm_id UUID)
RETURNS VOID
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT (p_org_id IN (SELECT public.get_user_org_ids())) THEN
    RAISE EXCEPTION 'Acesso negado à organização.';
  END IF;

  IF NOT public.has_org_role(p_org_id, ARRAY['admin', 'veterinarian', 'operator']) THEN
    RAISE EXCEPTION 'Permissão insuficiente para executar operação na organização.';
  END IF;

  IF p_farm_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.farms WHERE id = p_farm_id AND organization_id = p_org_id
  ) THEN
    RAISE EXCEPTION 'Fazenda não pertence à organização informada.';
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.assert_org_farm_access(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.assert_org_farm_access(UUID, UUID) TO authenticated, service_role;

-- 2. Revogar privilégios excessivos de PUBLIC e anon em todo o schema public
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, anon;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, anon;

-- 3. Revogar privilégios perigosos (TRUNCATE, TRIGGER, REFERENCES) de authenticated
REVOKE TRUNCATE, TRIGGER, REFERENCES ON ALL TABLES IN SCHEMA public FROM authenticated, PUBLIC, anon;

-- Garantir privilégios mínimos em push_subscriptions (sem anon, sem TRUNCATE/TRIGGER/REFERENCES)
REVOKE ALL ON TABLE public.push_subscriptions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.push_subscriptions TO authenticated;

-- Garantir que views fiquem somente leitura para authenticated
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER, REFERENCES ON TABLE public.lot_stats FROM authenticated, PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER, REFERENCES ON TABLE public.organization_metrics FROM authenticated, PUBLIC, anon;
GRANT SELECT ON TABLE public.lot_stats TO authenticated;
GRANT SELECT ON TABLE public.organization_metrics TO authenticated;

-- 4. Corrigir Default Privileges para futuras tabelas/sequências/funções no schema public
DO $$
DECLARE
  r TEXT;
BEGIN
  FOREACH r IN ARRAY ARRAY['postgres', current_user] LOOP
    BEGIN
      EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC, anon', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE TRUNCATE, TRIGGER, REFERENCES ON TABLES FROM authenticated', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON SEQUENCES FROM PUBLIC, anon', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM PUBLIC, anon', r);
    EXCEPTION WHEN insufficient_privilege THEN
      RAISE NOTICE 'Ignorado ALTER DEFAULT PRIVILEGES para role % (sem privilégio)', r;
    END;
  END LOOP;
END $$;

-- 5. Garantir remoção de qualquer policy duplicada / {public} legada no schema public
DO $$
DECLARE
  pol RECORD;
BEGIN
  FOR pol IN
    SELECT schemaname, tablename, policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND (
        policyname ILIKE '%_dev_policy'
        OR policyname ILIKE 'Dev full access%'
        OR 'public' = ANY(roles)
      )
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I.%I', pol.policyname, pol.schemaname, pol.tablename);
  END LOOP;
END $$;

-- 6. Impedir escrita direta de membro comum em ledger, saldo e auditoria genéticos
-- Somente SELECT permitido via PostgREST; escrita exclusivamente por RPC SECURITY DEFINER autorizada.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER, REFERENCES ON TABLE public.genetic_inventory_movements FROM authenticated, PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER, REFERENCES ON TABLE public.genetic_inventory_balances FROM authenticated, PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER, REFERENCES ON TABLE public.genetic_audit_logs FROM authenticated, PUBLIC, anon;

GRANT SELECT ON TABLE public.genetic_inventory_movements TO authenticated;
GRANT SELECT ON TABLE public.genetic_inventory_balances TO authenticated;
GRANT SELECT ON TABLE public.genetic_audit_logs TO authenticated;

ALTER TABLE public.genetic_inventory_movements ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_genetic_inventory_movements ON public.genetic_inventory_movements;
DROP POLICY IF EXISTS genetic_movements_select_org ON public.genetic_inventory_movements;
CREATE POLICY genetic_movements_select_org ON public.genetic_inventory_movements
  FOR SELECT TO authenticated
  USING (organization_id IN (SELECT public.get_user_org_ids()));

ALTER TABLE public.genetic_inventory_balances ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_genetic_inventory_balances ON public.genetic_inventory_balances;
DROP POLICY IF EXISTS genetic_balances_select_org ON public.genetic_inventory_balances;
CREATE POLICY genetic_balances_select_org ON public.genetic_inventory_balances
  FOR SELECT TO authenticated
  USING (organization_id IN (SELECT public.get_user_org_ids()));

ALTER TABLE public.genetic_audit_logs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_genetic_audit_logs ON public.genetic_audit_logs;
DROP POLICY IF EXISTS genetic_audit_logs_select_admin ON public.genetic_audit_logs;
CREATE POLICY genetic_audit_logs_select_admin ON public.genetic_audit_logs
  FOR SELECT TO authenticated
  USING (public.has_org_role(organization_id, ARRAY['admin', 'veterinarian']));

-- 7. Blindar push_subscriptions: exige auth.uid() = user_id E membership ativa na organização
ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users can view own push subscriptions" ON public.push_subscriptions;
DROP POLICY IF EXISTS "Users can insert own push subscriptions" ON public.push_subscriptions;
DROP POLICY IF EXISTS "Users can update own push subscriptions" ON public.push_subscriptions;
DROP POLICY IF EXISTS "Users can delete own push subscriptions" ON public.push_subscriptions;
DROP POLICY IF EXISTS push_subscriptions_select_own_active ON public.push_subscriptions;
DROP POLICY IF EXISTS push_subscriptions_insert_own_active ON public.push_subscriptions;
DROP POLICY IF EXISTS push_subscriptions_update_own_active ON public.push_subscriptions;
DROP POLICY IF EXISTS push_subscriptions_delete_own_active ON public.push_subscriptions;

CREATE POLICY push_subscriptions_select_own_active ON public.push_subscriptions
  FOR SELECT TO authenticated
  USING (
    (SELECT auth.uid()) = user_id
    AND organization_id IN (SELECT public.get_user_org_ids())
  );

CREATE POLICY push_subscriptions_insert_own_active ON public.push_subscriptions
  FOR INSERT TO authenticated
  WITH CHECK (
    (SELECT auth.uid()) = user_id
    AND organization_id IN (SELECT public.get_user_org_ids())
  );

CREATE POLICY push_subscriptions_update_own_active ON public.push_subscriptions
  FOR UPDATE TO authenticated
  USING (
    (SELECT auth.uid()) = user_id
    AND organization_id IN (SELECT public.get_user_org_ids())
  )
  WITH CHECK (
    (SELECT auth.uid()) = user_id
    AND organization_id IN (SELECT public.get_user_org_ids())
  );

CREATE POLICY push_subscriptions_delete_own_active ON public.push_subscriptions
  FOR DELETE TO authenticated
  USING (
    (SELECT auth.uid()) = user_id
    AND organization_id IN (SELECT public.get_user_org_ids())
  );

-- 8. Garantir EXECUTE explícito das funções auxiliares e RPCs somente para authenticated/service_role
REVOKE EXECUTE ON FUNCTION public.get_user_org_ids() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_user_org_ids() TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.is_org_admin(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_org_admin(UUID) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.handle_new_user_onboarding() FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
  fn_name TEXT;
  fn_names TEXT[] := ARRAY[
    'fn_process_genetic_inbound',
    'fn_process_genetic_outbound',
    'fn_process_genetic_transfer',
    'fn_process_genetic_usage_iatf',
    'fn_process_genetic_adjustment',
    'fn_process_genetic_reversal',
    'fn_record_nitrogen_measurement',
    'fn_increment_semen_batch_used',
    'freeze_farm',
    'unfreeze_farm'
  ];
  r RECORD;
BEGIN
  FOREACH fn_name IN ARRAY fn_names LOOP
    FOR r IN
      SELECT p.oid::regprocedure AS sig
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = fn_name
    LOOP
      EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon', r.sig);
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', r.sig);
    END LOOP;
  END LOOP;
END $$;
