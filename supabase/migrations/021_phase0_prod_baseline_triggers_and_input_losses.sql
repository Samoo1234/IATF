-- ============================================================================
-- MIGRATION 021: ADENDO FASE 0 — ALINHAR input_losses E VERSIONAR LITERALMENTE
-- TRIGGERS/FUNÇÕES LEGADAS EXTRAÍDAS DE PRODUÇÃO (23/12/2026)
-- ============================================================================
-- Origem literal: extração somente leitura de produção (skjllqqdhtbrwspwxgqe)
-- fornecida por Samoel em 23/12/2026. Aplicada SOMENTE no staging (jqdfurmccmshsilwldnh).
-- Baseline fiel: NÃO melhora nem altera o comportamento das triggers nesta fase.

-- 1. Alinhar public.input_losses com a definição real de produção
-- Divergência encontrada vs 009b: a coluna extra farm_id não existe em produção.
-- Schema real de produção:
--   id uuid NOT NULL default gen_random_uuid()
--   organization_id uuid NOT NULL
--   lot_id uuid NULL
--   animal_id uuid NULL
--   input_type varchar(100) NOT NULL
--   quantity integer NOT NULL default 1
--   reason text NULL
--   loss_date date NOT NULL default CURRENT_DATE
--   recorded_by varchar(255) NULL
--   created_at timestamptz NOT NULL default now()
ALTER TABLE public.input_losses
  DROP COLUMN IF EXISTS farm_id;

-- 2. Definição literal: fn_calculate_expected_parturition + trg_calculate_expected_parturition
CREATE OR REPLACE FUNCTION public.fn_calculate_expected_parturition()
 RETURNS trigger LANGUAGE plpgsql AS $function$
DECLARE v_ia_date DATE;
BEGIN
  IF NEW.pregnancy_status = 'prenha' THEN
    SELECT COALESCE(l.ia_planned_date, l.start_date + INTERVAL '11 days') INTO v_ia_date FROM iatf_lots l WHERE l.id = NEW.lot_id;
    IF v_ia_date IS NOT NULL THEN NEW.expected_parturition_date := v_ia_date + INTERVAL '295 days'; END IF;
    UPDATE animals SET reproductive_status = 'prenha', updated_at = NOW() WHERE id = NEW.animal_id;
  ELSIF NEW.pregnancy_status = 'vazia' THEN
    NEW.expected_parturition_date := NULL;
    UPDATE animals SET reproductive_status = 'vazia', updated_at = NOW() WHERE id = NEW.animal_id;
  END IF;
  RETURN NEW;
END; $function$;

DROP TRIGGER IF EXISTS trg_calculate_expected_parturition ON public.iatf_lot_animals;
CREATE TRIGGER trg_calculate_expected_parturition
  BEFORE INSERT OR UPDATE OF pregnancy_status
  ON public.iatf_lot_animals
  FOR EACH ROW
  EXECUTE FUNCTION fn_calculate_expected_parturition();

-- 3. Definição literal: fn_handle_semen_batch_usage + trg_handle_semen_batch_usage
CREATE OR REPLACE FUNCTION public.fn_handle_semen_batch_usage()
 RETURNS trigger LANGUAGE plpgsql AS $function$
BEGIN
  IF (TG_OP = 'INSERT') AND NEW.semen_batch_id IS NOT NULL THEN
    UPDATE semen_batches SET used_quantity = used_quantity + 1, updated_at = NOW() WHERE id = NEW.semen_batch_id;
  END IF;
  IF (TG_OP = 'UPDATE') THEN
    IF OLD.semen_batch_id IS DISTINCT FROM NEW.semen_batch_id THEN
      IF OLD.semen_batch_id IS NOT NULL THEN UPDATE semen_batches SET used_quantity = GREATEST(0, used_quantity - 1), updated_at = NOW() WHERE id = OLD.semen_batch_id; END IF;
      IF NEW.semen_batch_id IS NOT NULL THEN UPDATE semen_batches SET used_quantity = used_quantity + 1, updated_at = NOW() WHERE id = NEW.semen_batch_id; END IF;
    END IF;
  END IF;
  IF (TG_OP = 'DELETE') AND OLD.semen_batch_id IS NOT NULL THEN
    UPDATE semen_batches SET used_quantity = GREATEST(0, used_quantity - 1), updated_at = NOW() WHERE id = OLD.semen_batch_id; RETURN OLD;
  END IF;
  RETURN NEW;
END; $function$;

DROP TRIGGER IF EXISTS trg_handle_semen_batch_usage ON public.iatf_lot_animals;
CREATE TRIGGER trg_handle_semen_batch_usage
  AFTER INSERT OR DELETE OR UPDATE
  ON public.iatf_lot_animals
  FOR EACH ROW
  EXECUTE FUNCTION fn_handle_semen_batch_usage();

-- 4. Manter anon/PUBLIC sem EXECUTE direto nas funções de trigger (sem alterar comportamento da trigger)
REVOKE EXECUTE ON FUNCTION public.fn_calculate_expected_parturition() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.fn_handle_semen_batch_usage() FROM PUBLIC, anon;
