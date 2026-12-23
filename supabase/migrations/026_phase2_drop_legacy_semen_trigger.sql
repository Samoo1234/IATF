-- ============================================================================
-- MIGRATION 026: FASE 2 — CORTE DA TRIGGER LEGADA trg_handle_semen_batch_usage
-- ============================================================================
-- Executada somente APÓS migrations 023-025 e bateria numérica T1-T11 PASS
-- no staging jqdfurmccmshsilwldnh (1 IA = 1 baixa única no ledger genético).
-- Mantém a função public.fn_handle_semen_batch_usage() para rollback explícito.
-- ============================================================================

DROP TRIGGER IF EXISTS trg_handle_semen_batch_usage ON public.iatf_lot_animals;
