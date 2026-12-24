-- Rollback da Migration 031: Motor de Relatórios Unificado
-- Remove apenas as RPCs criadas pela migration 031 (sem alterar tabelas ou dados históricos).

DROP FUNCTION IF EXISTS public.fn_report_semen(UUID, UUID, UUID, TEXT, DATE, DATE, TEXT, BOOLEAN);
DROP FUNCTION IF EXISTS public.fn_report_farms(UUID, UUID, UUID, DATE, DATE, BOOLEAN);
DROP FUNCTION IF EXISTS public.fn_report_lots(UUID, UUID, UUID, UUID, DATE, DATE, TEXT, BOOLEAN);
DROP FUNCTION IF EXISTS public.fn_report_animal_history(UUID, UUID);
DROP FUNCTION IF EXISTS public.fn_report_matrices(UUID, UUID, UUID, UUID, DATE, DATE, TEXT, TEXT, BOOLEAN);
DROP FUNCTION IF EXISTS public.fn_assert_report_access(UUID, UUID, BOOLEAN);
