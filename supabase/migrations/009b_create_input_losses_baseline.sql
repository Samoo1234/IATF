-- Migration 009b: Baseline table input_losses (drift fix)
-- Origem confirmada na auditoria (AUDIT-FINAL.md AUD-011), migration 010 (input_type = 'Implante P4')
-- e src/lib/db.ts deleteLot (.eq('lot_id', lotId)).
-- ATENÇÃO: Confirmar DDL exato contra \d public.input_losses de produção antes de promover.

CREATE TABLE IF NOT EXISTS public.input_losses (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    farm_id UUID REFERENCES public.farms(id) ON DELETE SET NULL,
    lot_id UUID REFERENCES public.iatf_lots(id) ON DELETE SET NULL,
    animal_id UUID REFERENCES public.animals(id) ON DELETE SET NULL,
    input_type VARCHAR(100) NOT NULL,
    quantity INT NOT NULL DEFAULT 1,
    reason TEXT,
    recorded_by VARCHAR(255),
    loss_date DATE NOT NULL DEFAULT CURRENT_DATE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_input_losses_org_lot ON public.input_losses (organization_id, lot_id);
ALTER TABLE public.input_losses ENABLE ROW LEVEL SECURITY;
