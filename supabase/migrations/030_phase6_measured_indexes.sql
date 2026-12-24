-- ============================================================================
-- Migration 030 — Fase 6: Índices medidos por EXPLAIN no staging
-- Branch/Ambiente alvo: staging (jqdfurmccmshsilwldnh)
-- Reversão: supabase/migrations/ROLLBACK_030.sql
-- ============================================================================

-- Justificativa medida:
-- 1) iatf_lot_animals.genetic_material_batch_id aparecia com Seq Scan ao auditar/consultar uso de partida.
CREATE INDEX IF NOT EXISTS idx_iatf_lot_animals_genetic_batch
  ON public.iatf_lot_animals (genetic_material_batch_id)
  WHERE genetic_material_batch_id IS NOT NULL;

-- 2) genetic_inventory_movements filtrado por organization_id ordenado por occurred_at DESC aparecia com Seq Scan + Sort.
CREATE INDEX IF NOT EXISTS idx_gen_mov_org_occurred
  ON public.genetic_inventory_movements (organization_id, occurred_at DESC);
