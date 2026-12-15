-- Migration 018: Add optional notes column to public.animals
-- Preserves screening observations (e.g., Prenha, Descarte, Utero Infantil / Novilha Imatura)
-- when matrices are registered directly in the herd without entering an IATF lot.

ALTER TABLE public.animals
  ADD COLUMN IF NOT EXISTS notes TEXT;
