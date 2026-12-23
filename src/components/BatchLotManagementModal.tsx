'use client';

import { useState, useEffect, useMemo, useRef } from 'react';
import {
  type LotStat,
  type LotAnimal,
  type Bull,
  getBulls,
  executeBatchLotManagementD0,
  executeBatchLotManagementD9,
  executeBatchLotManagementIA,
  executeBatchLotManagementDG,
} from '@/lib/db';
import { getAvailableGeneticStockForIA } from '@/lib/services/geneticInventoryService';
import type { GeneticIAStockOption } from '@/lib/types/genetic-inventory';
import { getTodayDateString, addDaysToDateString } from '@/lib/dateUtils';
import {
  Syringe,
  Check,
  X,
  AlertCircle,
  Sparkles,
  Layers,
  RefreshCw,
  AlertTriangle,
  HeartPulse,
  CheckCircle2,
  Activity,
  Award,
  Search,
  Save,
  Loader2,
  Clock,
  BarChart3,
} from 'lucide-react';

interface BatchLotManagementModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (savedStep?: 'D0' | 'D9' | 'IA' | 'DG') => void | Promise<void>;
  lot: LotStat;
  lotAnimals: LotAnimal[];
  initialStepCode?: 'D0' | 'D7' | 'D8' | 'D9' | 'IA' | 'DG';
  stepChecks?: Record<string, Record<string, boolean>>;
}

type ManagementTab = 'D0' | 'D9' | 'IA' | 'DG';

export default function BatchLotManagementModal({
  isOpen,
  onClose,
  onSuccess,
  lot,
  lotAnimals,
  initialStepCode = 'D9',
  stepChecks,
}: BatchLotManagementModalProps) {
  // Normalize initial tab
  const getNormalizedTab = (code?: string): ManagementTab => {
    if (!code) return 'D9';
    const upper = code.toUpperCase();
    if (upper === 'D0') return 'D0';
    if (upper === 'IA') return 'IA';
    if (upper === 'DG' || upper === 'DG1' || upper === 'DG2') return 'DG';
    return 'D9'; // D7, D8, D9
  };

  const [activeTab, setActiveTab] = useState<ManagementTab>(getNormalizedTab(initialStepCode));
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [savingRowId, setSavingRowId] = useState<string | null>(null);
  const [savedRowsMap, setSavedRowsMap] = useState<Record<string, boolean>>({});
  const [rowSuccessMsg, setRowSuccessMsg] = useState<string | null>(null);

  const handleSafeClose = () => {
    if (hasUnsavedChanges) {
      if (
        !window.confirm(
          'Atenção: Você preencheu dados das matrizes que ainda não foram salvos. Ao fechar sem clicar no botão "Salvar", as alterações serão descartadas. Deseja realmente sair sem salvar?'
        )
      ) {
        return;
      }
    }
    onClose();
  };

  // Aux data for IA (fonte única — v_genetic_inventory_available sem cache stale)
  const [bulls, setBulls] = useState<Bull[]>([]);
  const [stockOptions, setStockOptions] = useState<GeneticIAStockOption[]>([]);
  const [stockLoadError, setStockLoadError] = useState<string | null>(null);
  const [loadingAux, setLoadingAux] = useState(false);

  const formatStockOptionLabel = (opt: GeneticIAStockOption): string =>
    `Partida ${opt.batch_number} • Disp: ${opt.quantity_free} (Fís: ${opt.quantity_physical}) • ${opt.owner_client_name || 'Próprio'} • B${opt.tank_number}/C${opt.canister_position}`;

  // ----------------------------------------------------
  // D0 State
  // ----------------------------------------------------
  const [d0Date, setD0Date] = useState(lot.start_date || getTodayDateString());
  const [d0Responsible, setD0Responsible] = useState(lot.responsible_name || 'MV. DR. SAMOEL DUARTE');
  const [d0Notes, setD0Notes] = useState('');
  const [d0SelectedIds, setD0SelectedIds] = useState<string[]>([]);
  const [d0ActiveIds, setD0ActiveIds] = useState<Set<string>>(() => new Set());
  const [d0SearchQuery, setD0SearchQuery] = useState('');
  const [d0FilterTab, setD0FilterTab] = useState<'all' | 'pending' | 'done'>('all');

  // ----------------------------------------------------
  // D9 State
  // ----------------------------------------------------
  const [d9Date, setD9Date] = useState(getTodayDateString());
  const [d9Responsible, setD9Responsible] = useState(lot.responsible_name || 'MV. DR. SAMOEL DUARTE');
  const [d9Notes, setD9Notes] = useState('');
  const [d9SelectedIds, setD9SelectedIds] = useState<string[]>([]);
  const [d9ActiveIds, setD9ActiveIds] = useState<Set<string>>(() => new Set());
  const [d9DeviceLossIds, setD9DeviceLossIds] = useState<string[]>([]);
  const [d9SearchQuery, setD9SearchQuery] = useState('');
  const [d9FilterTab, setD9FilterTab] = useState<'all' | 'pending' | 'done'>('all');

  // ----------------------------------------------------
  // IA State
  // ----------------------------------------------------
  const [iaDate, setIaDate] = useState(lot.ia_planned_date || getTodayDateString());
  const [iaInseminator, setIaInseminator] = useState(lot.responsible_name || 'MV. DR. SAMOEL DUARTE');
  const [iaDefaultBullId, setIaDefaultBullId] = useState('');
  const [iaDefaultBalanceId, setIaDefaultBalanceId] = useState('');
  const [iaDefaultEcc, setIaDefaultEcc] = useState('3.00');
  const [iaNotes, setIaNotes] = useState('');
  const [iaSearchQuery, setIaSearchQuery] = useState('');
  const [iaFilterTab, setIaFilterTab] = useState<'all' | 'pending' | 'inseminated' | 'skipped'>('all');

  // Row by row overrides for IA
  const [iaRows, setIaRows] = useState<
    {
      animal_id: string;
      lot_animal_id: string;
      tag_number: string;
      category_name: string;
      bull_id: string;
      genetic_balance_id: string;
      genetic_material_batch_id: string;
      tank_id: string;
      canister_id: string;
      owner_client_id: string | null;
      event_id: string;
      inseminator_name: string;
      ecc_ia: string;
      skipped: boolean;
      notes: string;
    }[]
  >([]);

  // ----------------------------------------------------
  // DG State
  // ----------------------------------------------------
  const [dgDate, setDgDate] = useState(lot.dg_planned_date || getTodayDateString());
  const [dgResponsible, setDgResponsible] = useState(lot.responsible_name || 'MV. DR. SAMOEL DUARTE');
  const [dgNotes, setDgNotes] = useState('');
  const [dgSearchQuery, setDgSearchQuery] = useState('');
  const [dgFilterTab, setDgFilterTab] = useState<'all' | 'pending' | 'diagnosed'>('all');
  const [iaActiveIds, setIaActiveIds] = useState<Set<string>>(() => new Set());
  const [savedDgRowsMap, setSavedDgRowsMap] = useState<Record<string, boolean>>({});
  const [dgActiveIds, setDgActiveIds] = useState<Set<string>>(() => new Set());

  // Row by row DG
  const [dgRows, setDgRows] = useState<
    {
      animal_id: string;
      lot_animal_id: string;
      tag_number: string;
      category_name: string;
      pregnancy_status: 'prenha' | 'vazia' | 'pendente';
      ecc_dg: string;
      notes: string;
    }[]
  >([]);

  // Mantém referência atualizada de stepChecks para ler somente na abertura sem reinicializar o modal após salvamentos parciais
  const latestStepChecksRef = useRef(stepChecks);
  useEffect(() => {
    latestStepChecksRef.current = stepChecks;
  }, [stepChecks]);

  const initializedKeyRef = useRef<string | null>(null);

  // Load aux data and initialize forms somente na abertura ou troca de lote
  useEffect(() => {
    if (!isOpen) {
      initializedKeyRef.current = null;
      return;
    }

    const initKey = `${lot.id}:${initialStepCode || 'D0'}`;
    if (initializedKeyRef.current === initKey) {
      return;
    }
    initializedKeyRef.current = initKey;

    const initialStepChecks = latestStepChecksRef.current;
    setActiveTab(getNormalizedTab(initialStepCode));
    setErrorMsg(null);
    setHasUnsavedChanges(false);

    // Initial dates & apenas matrizes realmente já manejadas vêm marcadas
    setD0Date(lot.start_date || getTodayDateString());
    setD0Responsible(lot.responsible_name || 'MV. DR. SAMOEL DUARTE');
    const initialD0Done = lotAnimals
      .filter((la) => Boolean(initialStepChecks?.[la.animal_id]?.['D0']))
      .map((la) => la.animal_id);
    setD0SelectedIds(initialD0Done);
    setD0ActiveIds(new Set());
    setD0SearchQuery('');
    setD0FilterTab('all');

    setD9Date(getTodayDateString());
    setD9Responsible(lot.responsible_name || 'MV. DR. SAMOEL DUARTE');
    const initialD9Done = lotAnimals
      .filter((la) =>
        Boolean(initialStepChecks?.[la.animal_id]?.['D9'] || initialStepChecks?.[la.animal_id]?.['D8'])
      )
      .map((la) => la.animal_id);
    setD9SelectedIds(initialD9Done);
    setD9ActiveIds(new Set());
    setD9DeviceLossIds([]);
    setD9SearchQuery('');
    setD9FilterTab('all');

    setIaDate(lot.ia_planned_date || getTodayDateString());
    setIaInseminator(lot.responsible_name || 'MV. DR. SAMOEL DUARTE');

    setDgDate(lot.dg_planned_date || getTodayDateString());
    setDgResponsible(lot.responsible_name || 'MV. DR. SAMOEL DUARTE');

    // Initialize IA rows & identify already inseminated matrices
    const initialSaved: Record<string, boolean> = {};
    const mappedIaRows = lotAnimals.map((la) => {
      const hasIaRecorded = Boolean(la.bull_id && (la.genetic_material_batch_id || la.semen_batch_id));
      if (hasIaRecorded) {
        initialSaved[la.animal_id] = true;
      }
      return {
        animal_id: la.animal_id,
        lot_animal_id: la.id,
        tag_number: la.animals?.tag_number || 'S/N',
        category_name: la.animals?.animal_categories?.name || 'Matriz',
        bull_id: la.bull_id || '',
        genetic_balance_id: '',
        genetic_material_batch_id: la.genetic_material_batch_id || '',
        tank_id: la.genetic_tank_id || '',
        canister_id: la.genetic_canister_id || '',
        owner_client_id: la.genetic_owner_client_id || null,
        event_id: la.ia_event_id || crypto.randomUUID(),
        inseminator_name: la.inseminator_name || lot.responsible_name || '',
        ecc_ia: la.ecc_ia ? la.ecc_ia.toFixed(2) : '3.00',
        skipped: false,
        notes: la.notes || '',
      };
    });
    setIaRows(mappedIaRows);
    setIaActiveIds(new Set());
    setSavedRowsMap(initialSaved);
    setIaSearchQuery('');
    setIaFilterTab('all');

    // Initialize DG rows: quem já tem diagnóstico no banco entra com status salvo; demais iniciam como 'pendente'
    const initialSavedDg: Record<string, boolean> = {};
    setDgRows(
      lotAnimals.map((la) => {
        const hasDgRecorded = la.pregnancy_status === 'prenha' || la.pregnancy_status === 'vazia';
        if (hasDgRecorded) {
          initialSavedDg[la.animal_id] = true;
        }
        return {
          animal_id: la.animal_id,
          lot_animal_id: la.id,
          tag_number: la.animals?.tag_number || 'S/N',
          category_name: la.animals?.animal_categories?.name || 'Matriz',
          pregnancy_status: hasDgRecorded ? (la.pregnancy_status as 'prenha' | 'vazia') : 'pendente',
          ecc_dg: la.ecc_dg ? la.ecc_dg.toFixed(2) : '3.00',
          notes: la.notes || '',
        };
      })
    );
    setSavedDgRowsMap(initialSavedDg);
    setDgActiveIds(new Set());
    setDgSearchQuery('');
    setDgFilterTab('all');

    // Load Bulls & Single-Source Genetic Stock (sem cache stale; nunca engole erro)
    async function loadAux() {
      setLoadingAux(true);
      setStockLoadError(null);
      try {
        const [bullsRes, stockRes] = await Promise.all([
          getBulls(),
          getAvailableGeneticStockForIA(lot.farm_id || null, null),
        ]);
        setBulls(bullsRes || []);
        if (stockRes.error) {
          setStockOptions([]);
          setStockLoadError(stockRes.error);
        } else {
          setStockOptions(stockRes.data || []);
        }

        // Concilia balance_id de linhas já inseminadas pela chave exata (batch, tank, canister, owner)
        if (!stockRes.error && stockRes.data.length > 0) {
          setIaRows((prev) =>
            prev.map((row) => {
              if (!row.genetic_material_batch_id || row.genetic_balance_id) return row;
              const matched = stockRes.data.find(
                (opt) =>
                  opt.batch_id === row.genetic_material_batch_id &&
                  opt.tank_id === row.tank_id &&
                  opt.canister_id === row.canister_id &&
                  (opt.owner_client_id || null) === (row.owner_client_id || null)
              );
              return matched ? { ...row, genetic_balance_id: matched.balance_id } : row;
            })
          );
        }

        if (bullsRes && bullsRes.length > 0) {
          const firstBullId = bullsRes[0].id;
          setIaDefaultBullId(firstBullId);
          const firstOpt = (stockRes.data || []).find((opt) => opt.sire_id === firstBullId);
          setIaDefaultBalanceId(firstOpt ? firstOpt.balance_id : '');
        }
      } catch (err) {
        console.warn('Erro ao carregar auxiliares de IA:', err);
        setStockLoadError(err instanceof Error ? err.message : 'Erro ao consultar saldo genético.');
      } finally {
        setLoadingAux(false);
      }
    }

    loadAux();
  }, [isOpen, lot, lotAnimals, initialStepCode]);

  // Available genetic stock positions for selected default bull
  const availableDefaultOptions = useMemo(() => {
    if (!iaDefaultBullId) return stockOptions;
    return stockOptions.filter((opt) => opt.sire_id === iaDefaultBullId);
  }, [stockOptions, iaDefaultBullId]);

  useEffect(() => {
    if (!iaDefaultBullId) return;
    if (iaDefaultBalanceId && availableDefaultOptions.some((opt) => opt.balance_id === iaDefaultBalanceId)) {
      return;
    }
    setIaDefaultBalanceId(availableDefaultOptions[0]?.balance_id || '');
  }, [iaDefaultBullId, availableDefaultOptions, iaDefaultBalanceId]);

  // Atualizar linha de IA pelo ID único do animal (blindado contra filtros e buscas)
  const updateIaRow = (animalId: string, updates: Partial<(typeof iaRows)[number]>) => {
    setHasUnsavedChanges(true);
    setSavedRowsMap((prev) => ({ ...prev, [animalId]: false }));
    setIaRows((prev) =>
      prev.map((row) => {
        if (row.animal_id !== animalId) return row;
        const nextRow = { ...row, ...updates };
        setIaActiveIds((prevActive) => {
          const nextActive = new Set(prevActive);
          const hasPosition = Boolean(nextRow.genetic_material_batch_id && nextRow.tank_id && nextRow.canister_id);
          if (!nextRow.skipped && Boolean(nextRow.bull_id) && hasPosition) {
            nextActive.add(animalId);
          } else {
            nextActive.delete(animalId);
          }
          return nextActive;
        });
        return nextRow;
      })
    );
  };

  const checkAnimalDoneInPhase = (animalId: string, phase: 'D0' | 'D9'): boolean => {
    if (phase === 'D0') return d0SelectedIds.includes(animalId);
    return d9SelectedIds.includes(animalId);
  };

  const computePhaseFilterStats = (phase: 'D0' | 'D9') => {
    const total = lotAnimals.length;
    const done = lotAnimals.filter((la) => checkAnimalDoneInPhase(la.animal_id, phase)).length;
    return { total, done, pending: Math.max(0, total - done) };
  };

  const applyPhaseFilterAndSearch = (
    phase: 'D0' | 'D9',
    filterTab: 'all' | 'pending' | 'done',
    query: string
  ) => {
    let list = lotAnimals;
    if (filterTab === 'done') {
      list = list.filter((la) => checkAnimalDoneInPhase(la.animal_id, phase));
    } else if (filterTab === 'pending') {
      list = list.filter((la) => !checkAnimalDoneInPhase(la.animal_id, phase));
    }
    if (!query.trim()) return list;
    const q = query.trim().toLowerCase();
    return list.filter((la) => {
      const tag = (la.animals?.tag_number || '').toLowerCase();
      const cat = (la.animals?.animal_categories?.name || '').toLowerCase();
      const breed = (la.animals?.breeds?.name || '').toLowerCase();
      return tag.includes(q) || cat.includes(q) || breed.includes(q);
    });
  };

  const d0PhaseStats = computePhaseFilterStats('D0');
  const d9PhaseStats = computePhaseFilterStats('D9');
  const filteredD0Animals = applyPhaseFilterAndSearch('D0', d0FilterTab, d0SearchQuery);
  const filteredD9Animals = applyPhaseFilterAndSearch('D9', d9FilterTab, d9SearchQuery);

  const renderPhaseFilterBar = (
    filterTab: 'all' | 'pending' | 'done',
    setFilterTab: (tab: 'all' | 'pending' | 'done') => void,
    stats: { total: number; done: number; pending: number },
    phaseLabel: string
  ) => (
    <div className="flex items-center gap-2 flex-wrap">
      <button
        type="button"
        onClick={() => setFilterTab('all')}
        className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all cursor-pointer border ${
          filterTab === 'all'
            ? 'bg-slate-800 text-white border-slate-600'
            : 'bg-slate-900/70 text-slate-400 border-slate-800 hover:text-slate-200'
        }`}
      >
        Todas ({stats.total})
      </button>
      <button
        type="button"
        onClick={() => setFilterTab('pending')}
        className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all cursor-pointer border inline-flex items-center gap-1 ${
          filterTab === 'pending'
            ? 'bg-amber-500/20 text-amber-300 border-amber-400/60'
            : 'bg-slate-900/70 text-slate-400 border-slate-800 hover:text-amber-300'
        }`}
      >
        <Clock className="w-3 h-3 text-amber-400" />
        <span>Pendentes {phaseLabel} ({stats.pending})</span>
      </button>
      <button
        type="button"
        onClick={() => setFilterTab('done')}
        className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all cursor-pointer border inline-flex items-center gap-1 ${
          filterTab === 'done'
            ? 'bg-emerald-500/20 text-emerald-300 border-emerald-400/60'
            : 'bg-slate-900/70 text-slate-400 border-slate-800 hover:text-emerald-300'
        }`}
      >
        <CheckCircle2 className="w-3 h-3 text-emerald-400" />
        <span>Já Manejadas {phaseLabel} ({stats.done})</span>
      </button>
    </div>
  );

  // Linhas filtradas pela aba de status (Todas / Pendentes / Inseminadas / Puladas) e busca rápida
  const filteredIaRows = useMemo(() => {
    let rows = iaRows;

    if (iaFilterTab === 'pending') {
      rows = rows.filter(
        (r) =>
          !r.skipped &&
          !savedRowsMap[r.animal_id] &&
          (!r.bull_id || !r.genetic_material_batch_id)
      );
    } else if (iaFilterTab === 'inseminated') {
      rows = rows.filter(
        (r) =>
          !r.skipped &&
          (savedRowsMap[r.animal_id] || (Boolean(r.bull_id) && Boolean(r.genetic_material_batch_id)))
      );
    } else if (iaFilterTab === 'skipped') {
      rows = rows.filter((r) => r.skipped);
    }

    if (!iaSearchQuery.trim()) return rows;
    const q = iaSearchQuery.trim().toLowerCase();
    return rows.filter((r) => {
      const bull = bulls.find((b) => b.id === r.bull_id);
      const opt = stockOptions.find((o) => o.batch_id === r.genetic_material_batch_id);
      return (
        r.tag_number.toLowerCase().includes(q) ||
        r.category_name.toLowerCase().includes(q) ||
        (bull && bull.name.toLowerCase().includes(q)) ||
        (opt && opt.batch_number.toLowerCase().includes(q)) ||
        (r.notes && r.notes.toLowerCase().includes(q))
      );
    });
  }, [iaRows, iaFilterTab, iaSearchQuery, savedRowsMap, bulls, stockOptions]);

  // Aplica touro e posição genética padrão do cabeçalho APENAS nas matrizes que estão pendentes (não salva automaticamente)
  const handleApplyDefaultsToPendingIaRows = () => {
    const defaultOpt = stockOptions.find((opt) => opt.balance_id === iaDefaultBalanceId);
    if (!iaDefaultBullId || !defaultOpt) {
      setErrorMsg('Selecione um touro e uma posição de estoque genético padrão no cabeçalho primeiro.');
      return;
    }

    setHasUnsavedChanges(true);
    let countUpdated = 0;
    const newlyMarkedIds: string[] = [];
    setIaRows((prev) =>
      prev.map((row) => {
        const isAlreadyInseminated =
          savedRowsMap[row.animal_id] || (Boolean(row.bull_id) && Boolean(row.genetic_material_batch_id));
        if (isAlreadyInseminated || row.skipped) {
          return row;
        }
        countUpdated++;
        newlyMarkedIds.push(row.animal_id);
        return {
          ...row,
          bull_id: iaDefaultBullId,
          genetic_balance_id: defaultOpt.balance_id,
          genetic_material_batch_id: defaultOpt.batch_id,
          tank_id: defaultOpt.tank_id,
          canister_id: defaultOpt.canister_id,
          owner_client_id: defaultOpt.owner_client_id || null,
          event_id: crypto.randomUUID(),
          inseminator_name: iaInseminator || row.inseminator_name,
          ecc_ia: iaDefaultEcc || row.ecc_ia,
        };
      })
    );
    if (newlyMarkedIds.length > 0) {
      setIaActiveIds((prev) => {
        const next = new Set(prev);
        newlyMarkedIds.forEach((id) => next.add(id));
        return next;
      });
    }
    setRowSuccessMsg(
      countUpdated > 0
        ? `Touro e partida preenchidos em ${countUpdated} matriz(es) pendente(s)!`
        : 'Nenhuma matriz pendente para preencher.'
    );
    setTimeout(() => setRowSuccessMsg(null), 3500);
  };

  // Toggle Loss of device for an animal in D9
  const handleToggleDeviceLoss = (animalId: string) => {
    setD9ActiveIds((prev) => {
      const next = new Set(prev);
      next.add(animalId);
      return next;
    });
    setD9DeviceLossIds((prev) =>
      prev.includes(animalId) ? prev.filter((id) => id !== animalId) : [...prev, animalId]
    );
  };

  // Atualizar linha de DG pelo ID único do animal (blindado contra filtros e buscas)
  const updateDgRow = (animalId: string, updates: Partial<(typeof dgRows)[number]>) => {
    setHasUnsavedChanges(true);
    setSavedDgRowsMap((prev) => ({ ...prev, [animalId]: false }));
    setDgRows((prev) =>
      prev.map((row) => {
        if (row.animal_id !== animalId) return row;
        const nextRow = { ...row, ...updates };
        setDgActiveIds((prevActive) => {
          const nextActive = new Set(prevActive);
          if (nextRow.pregnancy_status === 'prenha' || nextRow.pregnancy_status === 'vazia') {
            nextActive.add(animalId);
          } else {
            nextActive.delete(animalId);
          }
          return nextActive;
        });
        return nextRow;
      })
    );
  };

  // Linhas filtradas pela aba de status (Todas / Pendentes / Diagnosticadas) e busca rápida
  const filteredDgRows = useMemo(() => {
    let rows = dgRows;
    if (dgFilterTab === 'pending') {
      rows = rows.filter((r) => r.pregnancy_status === 'pendente');
    } else if (dgFilterTab === 'diagnosed') {
      rows = rows.filter((r) => r.pregnancy_status === 'prenha' || r.pregnancy_status === 'vazia');
    }

    if (!dgSearchQuery.trim()) return rows;
    const q = dgSearchQuery.trim().toLowerCase();
    return rows.filter(
      (r) =>
        r.tag_number.toLowerCase().includes(q) ||
        r.category_name.toLowerCase().includes(q) ||
        (r.notes && r.notes.toLowerCase().includes(q))
    );
  }, [dgRows, dgFilterTab, dgSearchQuery]);

  // DG Bulk Actions (somente limpar p/ Pendente — nunca marca Prenha/Vazia em massa)
  const handleSetAllDgStatus = (status: 'prenha' | 'vazia' | 'pendente') => {
    setHasUnsavedChanges(true);
    const targetIds = new Set(filteredDgRows.map((r) => r.animal_id));
    const hasFilter = Boolean(dgSearchQuery.trim() || dgFilterTab !== 'all');
    setDgRows((prev) =>
      prev.map((r) => (!hasFilter || targetIds.has(r.animal_id) ? { ...r, pregnancy_status: status } : r))
    );
    if (status === 'pendente') {
      setDgActiveIds((prev) => {
        const next = new Set(prev);
        if (!hasFilter) {
          next.clear();
        } else {
          targetIds.forEach((id) => next.delete(id));
        }
        return next;
      });
    }
  };

  // Expected parturition preview for DG
  const getExpectedParturitionDate = (pregnancyStatus: string) => {
    if (pregnancyStatus !== 'prenha') return '-';
    const baseDate = lot.ia_planned_date || dgDate;
    if (!baseDate) return '-';
    const parturitionStr = addDaysToDateString(baseDate, 295);
    const parts = parturitionStr.split('-');
    return parts.length === 3 ? `${parts[2]}/${parts[1]}/${parts[0]}` : parturitionStr;
  };

  // Salvar linha individual de IA (para operador no tronco salvar matriz por matriz)
  const handleSaveSingleIaRow = async (animalId: string) => {
    const row = iaRows.find((r) => r.animal_id === animalId);
    if (!row) return;

    if (!iaDate) {
      setErrorMsg('Informe a data da Inseminação Artificial no cabeçalho antes de salvar.');
      return;
    }

    // Se o operador não escolheu posição na linha, tenta utilizar o padrão do cabeçalho
    const defaultOpt = stockOptions.find((opt) => opt.balance_id === iaDefaultBalanceId);
    const bullId = row.bull_id || iaDefaultBullId || null;
    const batchId = row.genetic_material_batch_id || defaultOpt?.batch_id || null;
    const tankId = row.tank_id || defaultOpt?.tank_id || null;
    const canisterId = row.canister_id || defaultOpt?.canister_id || null;
    const ownerClientId = row.genetic_material_batch_id ? row.owner_client_id : (defaultOpt?.owner_client_id || null);
    const balanceId = row.genetic_balance_id || defaultOpt?.balance_id || '';
    const eventId = row.event_id || crypto.randomUUID();

    if (!bullId || !batchId || !tankId || !canisterId) {
      setErrorMsg(`Selecione o touro e a partida genética (botijão/caneca) para a matriz ${row.tag_number} antes de salvar.`);
      return;
    }

    updateIaRow(animalId, {
      bull_id: bullId,
      genetic_balance_id: balanceId,
      genetic_material_batch_id: batchId,
      tank_id: tankId,
      canister_id: canisterId,
      owner_client_id: ownerClientId,
      event_id: eventId,
      inseminator_name: row.inseminator_name || iaInseminator || '',
    });

    setSavingRowId(animalId);
    setErrorMsg(null);
    try {
      const item = {
        animal_id: row.animal_id,
        lot_animal_id: row.lot_animal_id,
        bull_id: bullId,
        genetic_material_batch_id: batchId,
        tank_id: tankId,
        canister_id: canisterId,
        owner_client_id: ownerClientId,
        event_id: eventId,
        inseminator_name: row.inseminator_name || iaInseminator || null,
        ecc_ia: row.ecc_ia ? parseFloat(row.ecc_ia) : null,
        skipped: row.skipped,
        notes: row.notes?.trim() || null,
      };

      const res = await executeBatchLotManagementIA({
        lotId: lot.id,
        executionDate: iaDate,
        defaultBullId: null,
        defaultSemenBatchId: null,
        defaultInseminatorName: iaInseminator || null,
        defaultEccIa: iaDefaultEcc ? parseFloat(iaDefaultEcc) : null,
        notes: iaNotes,
        items: [item],
      });

      if (!res.success) {
        setErrorMsg(res.error || `Erro ao salvar matriz ${row.tag_number}.`);
      } else {
        setSavedRowsMap((prev) => ({ ...prev, [animalId]: true }));
        setIaActiveIds((prev) => {
          const next = new Set(prev);
          next.delete(animalId);
          return next;
        });
        setRowSuccessMsg(`Matriz ${row.tag_number} inseminada e baixada no estoque único!`);
        setTimeout(() => setRowSuccessMsg(null), 3500);
        // Recarrega saldo real sem cache stale
        const refreshedStock = await getAvailableGeneticStockForIA(lot.farm_id || null, null);
        if (!refreshedStock.error) {
          setStockOptions(refreshedStock.data);
        } else {
          setStockLoadError(refreshedStock.error);
        }
        await onSuccess('IA');
      }
    } catch (err: unknown) {
      console.error('Erro ao salvar IA individual:', err);
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao salvar matriz.');
    } finally {
      setSavingRowId(null);
    }
  };

  // Salvar linha individual de DG (para operador no tronco salvar matriz por matriz)
  const handleSaveSingleDgRow = async (animalId: string) => {
    const row = dgRows.find((r) => r.animal_id === animalId);
    if (!row) return;

    if (!dgDate) {
      setErrorMsg('Informe a data do Diagnóstico de Gestação no cabeçalho antes de salvar.');
      return;
    }

    if (row.pregnancy_status !== 'prenha' && row.pregnancy_status !== 'vazia') {
      setErrorMsg(`Selecione "Prenha" ou "Vazia" para a matriz ${row.tag_number} antes de salvar.`);
      return;
    }

    setSavingRowId(animalId);
    setErrorMsg(null);
    try {
      const item = {
        animal_id: row.animal_id,
        lot_animal_id: row.lot_animal_id,
        pregnancy_status: row.pregnancy_status as 'prenha' | 'vazia',
        ecc_dg: row.ecc_dg ? parseFloat(row.ecc_dg) : null,
        notes: row.notes?.trim() || null,
      };

      const res = await executeBatchLotManagementDG({
        lotId: lot.id,
        executionDate: dgDate,
        responsibleName: dgResponsible,
        notes: dgNotes,
        items: [item],
      });

      if (!res.success) {
        setErrorMsg(res.error || `Erro ao salvar DG da matriz ${row.tag_number}.`);
      } else {
        setSavedDgRowsMap((prev) => ({ ...prev, [animalId]: true }));
        setDgActiveIds((prev) => {
          const next = new Set(prev);
          next.delete(animalId);
          return next;
        });
        const statusLabel = row.pregnancy_status === 'prenha' ? 'Prenha' : 'Vazia';
        setRowSuccessMsg(`DG da matriz ${row.tag_number} (${statusLabel}) salvo com sucesso!`);
        setTimeout(() => setRowSuccessMsg(null), 3500);
        await onSuccess('DG');
      }
    } catch (err: unknown) {
      console.error('Erro ao salvar DG individual:', err);
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao salvar diagnóstico da matriz.');
    } finally {
      setSavingRowId(null);
    }
  };

  // Submit Handler
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setErrorMsg(null);

    try {
      if (activeTab === 'D0') {
        if (!d0Date) {
          setErrorMsg('Informe a data de execução do D0.');
          setSubmitting(false);
          return;
        }

        const d0ToSaveIds = d0SelectedIds.filter((id) => d0ActiveIds.has(id));
        if (d0ToSaveIds.length === 0) {
          setErrorMsg('Marque pelo menos uma nova matriz para gravar o manejo D0 nesta abertura.');
          setSubmitting(false);
          return;
        }

        const res = await executeBatchLotManagementD0({
          lotId: lot.id,
          executionDate: d0Date,
          responsibleName: d0Responsible,
          notes: d0Notes,
          animalIds: d0ToSaveIds,
        });

        if (!res.success) {
          setErrorMsg(res.error || 'Erro ao registrar D0 em lote.');
          setSubmitting(false);
          return;
        }
      } else if (activeTab === 'D9') {
        if (!d9Date) {
          setErrorMsg('Informe a data de execução da retirada/aplicação D9.');
          setSubmitting(false);
          return;
        }

        const d9ToSaveIds = d9SelectedIds.filter((id) => d9ActiveIds.has(id));
        if (d9ToSaveIds.length === 0) {
          setErrorMsg('Marque pelo menos uma nova matriz para gravar o manejo D9 nesta abertura.');
          setSubmitting(false);
          return;
        }

        const d9ToSaveSet = new Set(d9ToSaveIds);
        const res = await executeBatchLotManagementD9({
          lotId: lot.id,
          stepCode: 'D9',
          executionDate: d9Date,
          responsibleName: d9Responsible,
          notes: d9Notes,
          deviceLossAnimalIds: d9DeviceLossIds.filter((id) => d9ToSaveSet.has(id)),
          animalIds: d9ToSaveIds,
        });

        if (!res.success) {
          setErrorMsg(res.error || 'Erro ao registrar D9 em lote.');
          setSubmitting(false);
          return;
        }
      } else if (activeTab === 'IA') {
        if (!iaDate) {
          setErrorMsg('Informe a data da Inseminação Artificial.');
          setSubmitting(false);
          return;
        }

        const validIaItems = iaRows
          .filter(
            (r) =>
              iaActiveIds.has(r.animal_id) &&
              !r.skipped &&
              Boolean(r.bull_id) &&
              Boolean(r.genetic_material_batch_id && r.tank_id && r.canister_id)
          )
          .map((r) => ({
            animal_id: r.animal_id,
            lot_animal_id: r.lot_animal_id,
            bull_id: r.bull_id,
            genetic_material_batch_id: r.genetic_material_batch_id,
            tank_id: r.tank_id,
            canister_id: r.canister_id,
            owner_client_id: r.owner_client_id || null,
            event_id: r.event_id || crypto.randomUUID(),
            inseminator_name: r.inseminator_name || iaInseminator || null,
            ecc_ia: r.ecc_ia ? parseFloat(r.ecc_ia) : null,
            skipped: false,
            notes: r.notes?.trim() || null,
          }));

        if (validIaItems.length === 0) {
          setErrorMsg('Selecione touro e partida genética (botijão/caneca) em pelo menos uma matriz nesta abertura antes de salvar a IA.');
          setSubmitting(false);
          return;
        }

        const res = await executeBatchLotManagementIA({
          lotId: lot.id,
          executionDate: iaDate,
          defaultBullId: null,
          defaultSemenBatchId: null,
          defaultInseminatorName: iaInseminator || null,
          defaultEccIa: iaDefaultEcc ? parseFloat(iaDefaultEcc) : null,
          notes: iaNotes,
          items: validIaItems,
        });

        // Recarrega saldo real sem cache stale após tentativa de IA
        const refreshedStock = await getAvailableGeneticStockForIA(lot.farm_id || null, null);
        if (!refreshedStock.error) {
          setStockOptions(refreshedStock.data);
        } else {
          setStockLoadError(refreshedStock.error);
        }

        if (!res.success) {
          setErrorMsg(res.error || 'Erro ao registrar Inseminação em lote.');
          setSubmitting(false);
          return;
        }

        if (res.partial) {
          setErrorMsg(
            `IA parcial: ${res.consumed_count || 0} consumida(s), ${res.idempotent_count || 0} idempotente(s), ${res.blocked_count || 0} bloqueada(s). ${res.error || ''}`
          );
          await onSuccess('IA');
          setSubmitting(false);
          return;
        }
      } else if (activeTab === 'DG') {
        if (!dgDate) {
          setErrorMsg('Informe a data do Diagnóstico de Gestação.');
          setSubmitting(false);
          return;
        }

        const diagnosedRows = dgRows.filter(
          (r) => dgActiveIds.has(r.animal_id) && (r.pregnancy_status === 'prenha' || r.pregnancy_status === 'vazia')
        );

        if (diagnosedRows.length === 0) {
          setErrorMsg('Marque "Prenha" ou "Vazia" em pelo menos uma matriz nesta abertura antes de salvar o DG.');
          setSubmitting(false);
          return;
        }

        const items = diagnosedRows.map((r) => ({
          animal_id: r.animal_id,
          lot_animal_id: r.lot_animal_id,
          pregnancy_status: r.pregnancy_status as 'prenha' | 'vazia',
          ecc_dg: r.ecc_dg ? parseFloat(r.ecc_dg) : null,
          notes: r.notes?.trim() || null,
        }));

        const res = await executeBatchLotManagementDG({
          lotId: lot.id,
          executionDate: dgDate,
          responsibleName: dgResponsible,
          notes: dgNotes,
          items,
        });

        if (!res.success) {
          setErrorMsg(res.error || 'Erro ao registrar DG em lote.');
          setSubmitting(false);
          return;
        }
      }

      await onSuccess(activeTab);
      onClose();
    } catch (err: unknown) {
      console.error('Batch management error:', err);
      setErrorMsg(err instanceof Error ? err.message : 'Erro inesperado ao salvar.');
    } finally {
      setSubmitting(false);
    }
  };

  // IA Live Counters (Inseminadas vs Pendentes vs Puladas)
  const iaStats = useMemo(() => {
    const total = iaRows.length;
    let inseminated = 0;
    let pending = 0;
    let skipped = 0;

    iaRows.forEach((r) => {
      if (r.skipped) {
        skipped++;
      } else if (
        savedRowsMap[r.animal_id] ||
        (Boolean(r.bull_id) && Boolean(r.genetic_material_batch_id))
      ) {
        inseminated++;
      } else {
        pending++;
      }
    });

    const progressRate = total > 0 ? ((inseminated / total) * 100).toFixed(1) : '0.0';
    return { total, inseminated, pending, skipped, progressRate };
  }, [iaRows, savedRowsMap]);

  // DG Live Counters
  const dgStats = useMemo(() => {
    const total = dgRows.length;
    const pregnant = dgRows.filter((r) => r.pregnancy_status === 'prenha').length;
    const empty = dgRows.filter((r) => r.pregnancy_status === 'vazia').length;
    const diagnosed = pregnant + empty;
    const pending = total - diagnosed;
    const rate = diagnosed > 0 ? ((pregnant / diagnosed) * 100).toFixed(1) : '0.0';
    return { total, pregnant, empty, diagnosed, pending, rate };
  }, [dgRows]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-md flex items-center justify-center p-3 sm:p-4 animate-in fade-in">
      <div className="glass-card w-full max-w-4xl max-h-[92vh] overflow-y-auto rounded-3xl border border-slate-700 bg-slate-900 p-5 sm:p-7 space-y-6 shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between border-b border-slate-800 pb-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="p-2 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-400">
                <Sparkles className="w-5 h-5" />
              </span>
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-xl font-black text-white">Manejo Coletivo do Lote</h2>
                  <span className="px-2.5 py-0.5 rounded-lg bg-emerald-500/20 text-emerald-300 font-mono font-bold text-xs border border-emerald-500/30">
                    {lot.code}
                  </span>
                </div>
                <p className="text-xs text-slate-400">
                  Execute a ação reprodutiva para todas as <strong>{lotAnimals.length} matrizes</strong> deste lote simultaneamente.
                </p>
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={handleSafeClose}
            className="p-2 text-slate-400 hover:text-white hover:bg-slate-800 rounded-xl transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tab Navigation (D0, D9, IA, DG) */}
        <div className="grid grid-cols-4 gap-2 bg-slate-950/80 p-1.5 rounded-2xl border border-slate-800">
          {[
            {
              id: 'D0',
              label: 'D0 - Implante',
              sub: 'Início do Protocolo',
              badge: 'Implante P4',
              color: 'text-sky-400',
              activeBg: 'bg-sky-500 text-slate-950 shadow-sky-500/30',
            },
            {
              id: 'D9',
              label: 'D9 - Retirada',
              sub: 'PGF2a + eCG + Cip',
              badge: 'Aplicações',
              color: 'text-amber-400',
              activeBg: 'bg-amber-400 text-slate-950 shadow-amber-400/30',
            },
            {
              id: 'IA',
              label: 'IA - Inseminação',
              sub: 'Touro & Sêmen',
              badge: 'Inseminação',
              color: 'text-emerald-400',
              activeBg: 'bg-emerald-500 text-slate-950 shadow-emerald-500/30',
            },
            {
              id: 'DG',
              label: 'DG - Gestação',
              sub: 'Toque / Diagnóstico',
              badge: 'Prenhez',
              color: 'text-purple-400',
              activeBg: 'bg-purple-500 text-white shadow-purple-500/30',
            },
          ].map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id as ManagementTab)}
                className={`py-2.5 px-2 rounded-xl text-center transition-all cursor-pointer font-sans ${
                  isActive
                    ? `${tab.activeBg} font-black shadow-lg scale-[1.02]`
                    : 'hover:bg-slate-800/80 text-slate-400 hover:text-slate-200'
                }`}
              >
                <span className="block text-xs sm:text-sm font-black truncate">{tab.label}</span>
                <span className={`block text-[10px] truncate ${isActive ? 'opacity-90 font-medium' : 'text-slate-500'}`}>
                  {tab.sub}
                </span>
              </button>
            );
          })}
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="space-y-6">
          {/* ============================================================== */}
          {/* TAB: D0 (Implante / Início) */}
          {/* ============================================================== */}
          {activeTab === 'D0' && (
            <div className="space-y-5 animate-in fade-in">
              <div className="p-4 rounded-2xl bg-sky-500/10 border border-sky-500/30 text-sky-200 text-xs flex items-start gap-3">
                <Syringe className="w-5 h-5 text-sky-400 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <span className="font-bold text-sm text-sky-300 block">Etapa D0 - Início do Protocolo do Lote</span>
                  <p className="text-slate-300">
                    Ao confirmar, o sistema registrará a inserção do dispositivo intravaginal de progesterona e a administração de Benzoato de Estradiol para todas as{' '}
                    <strong className="text-white">{lotAnimals.length} matrizes</strong> vinculadas a este lote.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-300 uppercase tracking-wider mb-1.5">
                    Data da Execução D0
                  </label>
                  <input
                    type="date"
                    value={d0Date}
                    onChange={(e) => setD0Date(e.target.value)}
                    required
                    className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-sm text-white focus:outline-none focus:ring-2 focus:ring-sky-500 font-mono"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-300 uppercase tracking-wider mb-1.5">
                    Responsável / Veterinário
                  </label>
                  <input
                    type="text"
                    value={d0Responsible}
                    onChange={(e) => setD0Responsible(e.target.value)}
                    placeholder="Ex: MV. Dr. Samoel Duarte"
                    className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-sm text-white focus:outline-none focus:ring-2 focus:ring-sky-500 font-sans"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-300 uppercase tracking-wider mb-1.5">
                  Observações Gerais do Manejo D0
                </label>
                <textarea
                  rows={2}
                  value={d0Notes}
                  onChange={(e) => setD0Notes(e.target.value)}
                  placeholder="Ex: Todas as matrizes foram avaliadas, implantes novos inseridos sem intercorrências..."
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl p-3 text-xs text-white focus:outline-none focus:ring-2 focus:ring-sky-500"
                />
              </div>

              {/* Lista de Matrizes em D0 (Sem Checkboxes Confusos) */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs flex-wrap gap-2">
                  <span className="font-bold text-slate-300 flex items-center gap-1.5">
                    <Layers className="w-4 h-4 text-sky-400" /> Matrizes no D0 ({d0SelectedIds.length} manejadas de {lotAnimals.length})
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const targetIds = filteredD0Animals.map((la) => la.animal_id);
                        const allFilteredSelected = targetIds.length > 0 && targetIds.every((id) => d0SelectedIds.includes(id));
                        if (allFilteredSelected) {
                          setD0SelectedIds((prev) => prev.filter((id) => !targetIds.includes(id)));
                          setD0ActiveIds((prev) => {
                            const next = new Set(prev);
                            targetIds.forEach((id) => next.delete(id));
                            return next;
                          });
                        } else {
                          setD0SelectedIds((prev) => Array.from(new Set([...prev, ...targetIds])));
                          setD0ActiveIds((prev) => {
                            const next = new Set(prev);
                            targetIds.forEach((id) => next.add(id));
                            return next;
                          });
                        }
                      }}
                      className="px-2.5 py-1 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/30 text-sky-300 font-bold text-[11px] transition-all cursor-pointer"
                    >
                      {filteredD0Animals.length > 0 && filteredD0Animals.every((la) => d0SelectedIds.includes(la.animal_id))
                        ? 'Desmarcar Visíveis'
                        : 'Marcar Todas Visíveis'}
                    </button>
                    <span className="text-slate-400 font-mono text-[11px]">Protocolo: {lot.protocol_name || 'IATF'}</span>
                  </div>
                </div>

                {/* Filtros de Status da Fase D0 */}
                {renderPhaseFilterBar(d0FilterTab, setD0FilterTab, d0PhaseStats, 'no D0')}

                {/* Barra de Busca de Matrizes no D0 */}
                <div className="relative">
                  <Search className="w-4 h-4 text-sky-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={d0SearchQuery}
                    onChange={(e) => setD0SearchQuery(e.target.value)}
                    placeholder="Buscar matriz no D0 por brinco ou categoria..."
                    className="w-full bg-slate-900 border border-slate-700/80 rounded-xl pl-9 pr-8 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-sky-500"
                  />
                  {d0SearchQuery && (
                    <button
                      type="button"
                      onClick={() => setD0SearchQuery('')}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 transition-colors cursor-pointer"
                      title="Limpar busca"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-950/60 max-h-60 overflow-y-auto">
                  <table className="w-full text-left text-xs text-slate-300">
                    <thead className="bg-slate-950 text-slate-400 uppercase text-[10px] sticky top-0 z-10">
                      <tr>
                        <th className="p-3 w-36 text-center">Status D0</th>
                        <th className="p-3">Brinco</th>
                        <th className="p-3">Categoria</th>
                        <th className="p-3 text-center">Ação no Tronco</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/80 font-mono">
                      {filteredD0Animals.length === 0 ? (
                        <tr>
                          <td colSpan={4} className="p-4 text-center text-slate-400 font-sans">
                            {d0SearchQuery
                              ? `Nenhuma matriz encontrada com o termo "${d0SearchQuery}".`
                              : 'Nenhuma matriz neste filtro.'}
                          </td>
                        </tr>
                      ) : (
                        filteredD0Animals.map((la) => {
                          const isDone = d0SelectedIds.includes(la.animal_id);
                          const toggleAnimal = () => {
                            const isAdding = !d0SelectedIds.includes(la.animal_id);
                            setD0SelectedIds((prev) =>
                              isAdding
                                ? [...prev, la.animal_id]
                                : prev.filter((id) => id !== la.animal_id)
                            );
                            setD0ActiveIds((prev) => {
                              const next = new Set(prev);
                              if (isAdding) next.add(la.animal_id);
                              else next.delete(la.animal_id);
                              return next;
                            });
                          };

                          return (
                            <tr
                              key={la.id}
                              onClick={toggleAnimal}
                              className={`transition-colors cursor-pointer border-l-4 ${
                                isDone
                                  ? 'border-l-emerald-400 bg-emerald-950/35 hover:bg-emerald-900/40'
                                  : 'border-l-amber-500/70 bg-slate-900/75 hover:bg-slate-800/60'
                              }`}
                            >
                              <td className="p-3 text-center font-sans whitespace-nowrap">
                                {isDone ? (
                                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 text-[10px] font-black">
                                    <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                                    Manejada no D0
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/35 text-[10px] font-black">
                                    <Clock className="w-3 h-3 text-amber-400" />
                                    Pendente no D0
                                  </span>
                                )}
                              </td>
                              <td className="p-3 font-bold text-white font-mono text-sm">
                                {la.animals?.tag_number || 'S/N'}
                              </td>
                              <td className="p-3 font-sans text-slate-400">{la.animals?.animal_categories?.name || 'Matriz'}</td>
                              <td className="p-3 text-center font-sans" onClick={(e) => e.stopPropagation()}>
                                <button
                                  type="button"
                                  onClick={toggleAnimal}
                                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer inline-flex items-center gap-1.5 ${
                                    isDone
                                      ? 'bg-emerald-500/20 hover:bg-rose-500/20 text-emerald-300 hover:text-rose-200 border border-emerald-500/40 hover:border-rose-500/40'
                                      : 'bg-sky-500 hover:bg-sky-400 text-slate-950 font-black shadow-sm'
                                  }`}
                                >
                                  {isDone ? (
                                    <>
                                      <Check className="w-3.5 h-3.5 stroke-3" />
                                      <span>Manejada (Desfazer)</span>
                                    </>
                                  ) : (
                                    <>
                                      <Syringe className="w-3.5 h-3.5" />
                                      <span>Marcar D0</span>
                                    </>
                                  )}
                                </button>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* ============================================================== */}
          {/* TAB: D9 (Retirada / Indutores) */}
          {/* ============================================================== */}
          {activeTab === 'D9' && (
            <div className="space-y-5 animate-in fade-in">
              <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs flex items-start gap-3">
                <Activity className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <span className="font-bold text-sm text-amber-300 block">Etapa D9 - Retirada de Implante & Indução</span>
                  <p className="text-slate-300">
                    Marque cada matriz conforme passa no tronco para retirada do dispositivo e aplicação hormonal (PGF2a + eCG + Cipionato). Caso alguma matriz tenha perdido o implante, sinalize na coluna correspondente.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-300 uppercase tracking-wider mb-1.5">
                    Data da Retirada D9
                  </label>
                  <input
                    type="date"
                    value={d9Date}
                    onChange={(e) => setD9Date(e.target.value)}
                    required
                    className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-sm text-white focus:outline-none focus:ring-2 focus:ring-amber-500 font-mono"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-300 uppercase tracking-wider mb-1.5">
                    Responsável / Aplicador
                  </label>
                  <input
                    type="text"
                    value={d9Responsible}
                    onChange={(e) => setD9Responsible(e.target.value)}
                    placeholder="Ex: MV. Dr. Samoel Duarte"
                    className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-sm text-white focus:outline-none focus:ring-2 focus:ring-amber-500 font-sans"
                  />
                </div>
              </div>

              {/* Tabela de Matrizes D9 sem Checkboxes Confusos */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs flex-wrap gap-2">
                  <span className="font-bold text-slate-300">
                    Conferência de Dispositivo das Matrizes ({d9SelectedIds.length} manejadas de {lotAnimals.length})
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const targetIds = filteredD9Animals.map((la) => la.animal_id);
                        const allFilteredSelected = targetIds.length > 0 && targetIds.every((id) => d9SelectedIds.includes(id));
                        if (allFilteredSelected) {
                          setD9SelectedIds((prev) => prev.filter((id) => !targetIds.includes(id)));
                          setD9ActiveIds((prev) => {
                            const next = new Set(prev);
                            targetIds.forEach((id) => next.delete(id));
                            return next;
                          });
                        } else {
                          setD9SelectedIds((prev) => Array.from(new Set([...prev, ...targetIds])));
                          setD9ActiveIds((prev) => {
                            const next = new Set(prev);
                            targetIds.forEach((id) => next.add(id));
                            return next;
                          });
                        }
                      }}
                      className="px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-300 font-bold text-[11px] transition-all cursor-pointer"
                    >
                      {filteredD9Animals.length > 0 && filteredD9Animals.every((la) => d9SelectedIds.includes(la.animal_id))
                        ? 'Desmarcar Visíveis'
                        : 'Marcar Todas Visíveis'}
                    </button>
                    <span className="text-[11px] text-amber-400">
                      {d9DeviceLossIds.length > 0 ? `${d9DeviceLossIds.length} perda(s) registrada(s)` : 'Nenhuma perda (100% retido)'}
                    </span>
                  </div>
                </div>

                {/* Filtros de Status da Retirada (D8/D9) */}
                {renderPhaseFilterBar(d9FilterTab, setD9FilterTab, d9PhaseStats, 'na Retirada')}

                {/* Barra de Busca de Matrizes no D9 */}
                <div className="relative">
                  <Search className="w-4 h-4 text-amber-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={d9SearchQuery}
                    onChange={(e) => setD9SearchQuery(e.target.value)}
                    placeholder="Buscar matriz no D9 por brinco ou categoria..."
                    className="w-full bg-slate-900 border border-slate-700/80 rounded-xl pl-9 pr-8 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-amber-500"
                  />
                  {d9SearchQuery && (
                    <button
                      type="button"
                      onClick={() => setD9SearchQuery('')}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 transition-colors cursor-pointer"
                      title="Limpar busca"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-950/60 max-h-60 overflow-y-auto">
                  <table className="w-full text-left text-xs text-slate-300">
                    <thead className="bg-slate-950 text-slate-400 uppercase text-[10px] sticky top-0 z-10">
                      <tr>
                        <th className="p-3 w-40 text-center">Status Retirada</th>
                        <th className="p-3">Brinco</th>
                        <th className="p-3">Categoria</th>
                        <th className="p-3 text-center">Perda de Implante?</th>
                        <th className="p-3 text-center">Ação no Tronco</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/80 font-mono">
                      {filteredD9Animals.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="p-4 text-center text-slate-400 font-sans">
                            {d9SearchQuery
                              ? `Nenhuma matriz encontrada com o termo "${d9SearchQuery}".`
                              : 'Nenhuma matriz neste filtro.'}
                          </td>
                        </tr>
                      ) : (
                        filteredD9Animals.map((la) => {
                          const isDone = d9SelectedIds.includes(la.animal_id);
                          const hasLoss = d9DeviceLossIds.includes(la.animal_id);
                          const toggleAnimal = () => {
                            const isAdding = !d9SelectedIds.includes(la.animal_id);
                            setD9SelectedIds((prev) =>
                              isAdding
                                ? [...prev, la.animal_id]
                                : prev.filter((id) => id !== la.animal_id)
                            );
                            setD9ActiveIds((prev) => {
                              const next = new Set(prev);
                              if (isAdding) next.add(la.animal_id);
                              else next.delete(la.animal_id);
                              return next;
                            });
                          };

                          return (
                            <tr
                              key={la.id}
                              onClick={toggleAnimal}
                              className={`transition-colors cursor-pointer border-l-4 ${
                                isDone
                                  ? hasLoss
                                    ? 'border-l-rose-400 bg-rose-950/25 hover:bg-rose-900/30'
                                    : 'border-l-emerald-400 bg-emerald-950/35 hover:bg-emerald-900/40'
                                  : 'border-l-amber-500/70 bg-slate-900/75 hover:bg-slate-800/60'
                              }`}
                            >
                              <td className="p-3 text-center font-sans whitespace-nowrap">
                                {!isDone ? (
                                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/35 text-[10px] font-black">
                                    <Clock className="w-3 h-3 text-amber-400" />
                                    Pendente
                                  </span>
                                ) : hasLoss ? (
                                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-rose-500/20 text-rose-300 border border-rose-500/40 text-[10px] font-black">
                                    <AlertTriangle className="w-3 h-3 text-rose-400" />
                                    Perda de Implante
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 text-[10px] font-black">
                                    <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                                    Retirado & Hormonizado
                                  </span>
                                )}
                              </td>
                              <td className="p-3 font-bold text-white font-mono text-sm">
                                {la.animals?.tag_number || 'S/N'}
                              </td>
                              <td className="p-3 font-sans text-slate-400">{la.animals?.animal_categories?.name || 'Matriz'}</td>
                              <td className="p-3 text-center" onClick={(e) => e.stopPropagation()}>
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (!d9SelectedIds.includes(la.animal_id)) {
                                      setD9SelectedIds((prev) => [...prev, la.animal_id]);
                                    }
                                    setD9ActiveIds((prev) => {
                                      const next = new Set(prev);
                                      next.add(la.animal_id);
                                      return next;
                                    });
                                    handleToggleDeviceLoss(la.animal_id);
                                  }}
                                  className={`px-3 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer inline-flex items-center gap-1.5 ${
                                    hasLoss
                                      ? 'bg-rose-500 text-white font-extrabold shadow-sm shadow-rose-500/40'
                                      : 'bg-slate-800 text-slate-400 hover:text-white border border-slate-700'
                                  }`}
                                >
                                  {hasLoss ? (
                                    <>
                                      <AlertTriangle className="w-3.5 h-3.5" /> Sim (Perdeu)
                                    </>
                                  ) : (
                                    <>
                                      <Check className="w-3.5 h-3.5" /> Não (Normal)
                                    </>
                                  )}
                                </button>
                              </td>
                              <td className="p-3 text-center font-sans" onClick={(e) => e.stopPropagation()}>
                                <button
                                  type="button"
                                  onClick={toggleAnimal}
                                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer inline-flex items-center gap-1.5 ${
                                    isDone
                                      ? 'bg-emerald-500/20 hover:bg-rose-500/20 text-emerald-300 hover:text-rose-200 border border-emerald-500/40 hover:border-rose-500/40'
                                      : 'bg-amber-400 hover:bg-amber-300 text-slate-950 font-black shadow-sm'
                                  }`}
                                >
                                  {isDone ? (
                                    <>
                                      <Check className="w-3.5 h-3.5 stroke-3" />
                                      <span>Manejada (Desfazer)</span>
                                    </>
                                  ) : (
                                    <>
                                      <CheckCircle2 className="w-3.5 h-3.5" />
                                      <span>Marcar Retirada</span>
                                    </>
                                  )}
                                </button>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-300 uppercase tracking-wider mb-1.5">
                  Observações D9
                </label>
                <textarea
                  rows={2}
                  value={d9Notes}
                  onChange={(e) => setD9Notes(e.target.value)}
                  placeholder="Ex: Aplicação de 2ml de PGF2a, 300UI de eCG e 1ml de Cipionato de Estradiol..."
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl p-3 text-xs text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
                />
              </div>
            </div>
          )}

          {/* ============================================================== */}
          {/* TAB: IA (Inseminação Coletiva / Tronco a Tronco) */}
          {/* ============================================================== */}
          {activeTab === 'IA' && (
            <div className="space-y-5 animate-in fade-in">
              <div className="p-4 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-200 text-xs flex items-start gap-3">
                <Award className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <span className="font-bold text-sm text-emerald-300 block">Etapa IA - Manejo de Inseminação Artificial</span>
                  <p className="text-slate-300">
                    Trabalhe matriz por matriz no tronco ou aplique o touro padrão nas pendentes. <strong>Apenas matrizes com touro e partida confirmados serão registradas como inseminadas</strong> — as demais continuam pendentes com segurança.
                  </p>
                </div>
              </div>

              {/* Controles Padrão (Batch Defaults / Template) */}
              <div className="bg-slate-950 p-4 rounded-2xl border border-slate-800 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <span className="text-xs font-bold text-emerald-400 uppercase tracking-wider flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-amber-400" /> Configuração Padrão do Lote (Modelo)
                    {loadingAux && <RefreshCw className="w-3 h-3 animate-spin text-emerald-400 ml-1" />}
                  </span>
                  <button
                    type="button"
                    onClick={handleApplyDefaultsToPendingIaRows}
                    disabled={!iaDefaultBullId || !iaDefaultBalanceId}
                    className="text-xs font-bold px-3 py-1.5 bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 rounded-xl transition-all cursor-pointer flex items-center gap-1.5 disabled:opacity-40"
                    title="Preenche o touro e a partida genética padrão apenas nas matrizes pendentes (não salva automaticamente)"
                  >
                    <Sparkles className="w-3.5 h-3.5" /> Preencher Touro Padrão nas Pendentes
                  </button>
                </div>

                {stockLoadError && (
                  <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-300 text-xs flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{stockLoadError}</span>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-5 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-300 mb-1">Data da IA</label>
                    <input
                      type="date"
                      value={iaDate}
                      onChange={(e) => setIaDate(e.target.value)}
                      required
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-white focus:outline-none focus:ring-2 focus:ring-emerald-500 font-mono"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-300 mb-1">Inseminador</label>
                    <input
                      type="text"
                      value={iaInseminator}
                      onChange={(e) => setIaInseminator(e.target.value)}
                      placeholder="Ex: MV. Samoel Duarte"
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-white focus:outline-none focus:ring-2 focus:ring-emerald-500 font-sans"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-300 mb-1">Touro Padrão</label>
                    <select
                      value={iaDefaultBullId}
                      onChange={(e) => {
                        const newBullId = e.target.value;
                        setIaDefaultBullId(newBullId);
                        const matchOpt = stockOptions.find((opt) => opt.sire_id === newBullId);
                        setIaDefaultBalanceId(matchOpt ? matchOpt.balance_id : '');
                      }}
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-white focus:outline-none focus:ring-2 focus:ring-emerald-500 font-sans"
                    >
                      <option value="">Selecione o Touro...</option>
                      {bulls.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name} ({b.breeds?.name || (b as unknown as { breed?: string }).breed || 'Bovino'})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-300 mb-1">Partida Genética / Posição</label>
                    <select
                      value={iaDefaultBalanceId}
                      onChange={(e) => setIaDefaultBalanceId(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-white focus:outline-none focus:ring-2 focus:ring-emerald-500 font-mono"
                    >
                      <option value="">Selecione a Partida...</option>
                      {availableDefaultOptions.map((opt) => (
                        <option key={opt.balance_id} value={opt.balance_id}>
                          {formatStockOptionLabel(opt)}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-300 mb-1">ECC Padrão</label>
                    <select
                      value={iaDefaultEcc}
                      onChange={(e) => setIaDefaultEcc(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-white focus:outline-none focus:ring-2 focus:ring-emerald-500 font-mono text-center cursor-pointer"
                    >
                      {Array.from({ length: 15 }, (_, i) => (1.5 + i * 0.25).toFixed(2)).map((val) => (
                        <option key={val} value={val}>
                          {val.replace('.', ',')}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>

              {/* Placar de Progresso da IA (Inseminadas vs Pendentes) */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 bg-slate-950 p-3 rounded-2xl border border-slate-800 text-xs font-bold">
                <div className="p-2.5 rounded-xl bg-slate-900 border border-slate-800 flex flex-col gap-0.5">
                  <span className="text-[10px] uppercase tracking-wider text-slate-400">Total no Lote</span>
                  <span className="text-lg font-black text-white font-mono">{iaStats.total}</span>
                </div>

                <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex flex-col gap-0.5">
                  <span className="text-[10px] uppercase tracking-wider text-emerald-400 flex items-center gap-1">
                    <CheckCircle2 className="w-3 h-3" /> Já Inseminadas
                  </span>
                  <span className="text-lg font-black text-emerald-300 font-mono">{iaStats.inseminated} doses</span>
                </div>

                <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 flex flex-col gap-0.5">
                  <span className="text-[10px] uppercase tracking-wider text-amber-400 flex items-center gap-1">
                    <Clock className="w-3 h-3" /> Pendentes no Tronco
                  </span>
                  <span className="text-lg font-black text-amber-300 font-mono">{iaStats.pending} a fazer</span>
                </div>

                <div className="p-2.5 rounded-xl bg-purple-500/10 border border-purple-500/30 flex flex-col gap-0.5">
                  <span className="text-[10px] uppercase tracking-wider text-purple-400 flex items-center gap-1">
                    <BarChart3 className="w-3 h-3" /> Progresso da IA
                  </span>
                  <span className="text-lg font-black text-purple-300 font-mono">{iaStats.progressRate}%</span>
                </div>
              </div>

              {/* Abas de Visualização (Filtros Rápidos) */}
              <div className="flex items-center gap-2 overflow-x-auto pb-1 text-xs">
                <button
                  type="button"
                  onClick={() => setIaFilterTab('all')}
                  className={`px-3 py-1.5 rounded-xl font-bold transition-all cursor-pointer ${
                    iaFilterTab === 'all'
                      ? 'bg-slate-700 text-white shadow-sm'
                      : 'bg-slate-900 text-slate-400 hover:text-white border border-slate-800'
                  }`}
                >
                  Todas ({iaStats.total})
                </button>

                <button
                  type="button"
                  onClick={() => setIaFilterTab('pending')}
                  className={`px-3 py-1.5 rounded-xl font-bold transition-all flex items-center gap-1.5 cursor-pointer ${
                    iaFilterTab === 'pending'
                      ? 'bg-amber-500 text-slate-950 shadow-md shadow-amber-500/20 font-black'
                      : 'bg-slate-900 text-amber-400/90 hover:text-amber-300 border border-amber-500/30'
                  }`}
                >
                  <Clock className="w-3.5 h-3.5" />
                  <span>Pendentes ({iaStats.pending})</span>
                </button>

                <button
                  type="button"
                  onClick={() => setIaFilterTab('inseminated')}
                  className={`px-3 py-1.5 rounded-xl font-bold transition-all flex items-center gap-1.5 cursor-pointer ${
                    iaFilterTab === 'inseminated'
                      ? 'bg-emerald-500 text-slate-950 shadow-md shadow-emerald-500/20 font-black'
                      : 'bg-slate-900 text-emerald-400/90 hover:text-emerald-300 border border-emerald-500/30'
                  }`}
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Inseminadas ({iaStats.inseminated})</span>
                </button>

                {iaStats.skipped > 0 && (
                  <button
                    type="button"
                    onClick={() => setIaFilterTab('skipped')}
                    className={`px-3 py-1.5 rounded-xl font-bold transition-all flex items-center gap-1.5 cursor-pointer ${
                      iaFilterTab === 'skipped'
                        ? 'bg-slate-600 text-white font-black'
                        : 'bg-slate-900 text-slate-400 hover:text-white border border-slate-800'
                    }`}
                  >
                    <span>Puladas ({iaStats.skipped})</span>
                  </button>
                )}
              </div>

              {/* Barra de Busca da Matriz na IA */}
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 bg-slate-950 p-3 rounded-2xl border border-slate-800">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-emerald-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={iaSearchQuery}
                    onChange={(e) => setIaSearchQuery(e.target.value)}
                    placeholder="Buscar matriz por brinco (ex: 2003), categoria ou touro..."
                    className="w-full bg-slate-900 border border-slate-700/80 rounded-xl pl-10 pr-9 py-2 text-xs sm:text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-emerald-500 font-sans"
                  />
                  {iaSearchQuery && (
                    <button
                      type="button"
                      onClick={() => setIaSearchQuery('')}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 transition-colors cursor-pointer"
                      title="Limpar busca"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                <div className="flex items-center justify-between sm:justify-end gap-2 text-xs text-slate-400 px-1">
                  <span className="font-mono text-[11px] sm:text-xs">
                    {filteredIaRows.length === iaRows.length ? (
                      <span>Total: <strong className="text-white">{iaRows.length}</strong> matrizes</span>
                    ) : (
                      <span>
                        Exibindo <strong className="text-emerald-300">{filteredIaRows.length}</strong> de{' '}
                        <strong className="text-white">{iaRows.length}</strong> matrizes
                      </span>
                    )}
                  </span>
                  {(iaSearchQuery || iaFilterTab !== 'all') && (
                    <button
                      type="button"
                      onClick={() => {
                        setIaSearchQuery('');
                        setIaFilterTab('all');
                      }}
                      className="text-[11px] text-emerald-400 hover:text-emerald-300 font-bold underline cursor-pointer ml-1"
                    >
                      Ver todas
                    </button>
                  )}
                </div>
              </div>

              {/* Toast / Alerta de Sucesso por Linha Salva */}
              {rowSuccessMsg && (
                <div className="flex items-center gap-2 p-2.5 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-semibold animate-in fade-in">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>{rowSuccessMsg}</span>
                </div>
              )}

              {/* Tabela de Matrizes IA */}
              <div className="space-y-2">
                <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-950/60 max-h-72 overflow-y-auto">
                  <table className="w-full text-left text-xs text-slate-300">
                    <thead className="bg-slate-950 text-slate-400 uppercase text-[10px] sticky top-0 z-10">
                      <tr>
                        <th className="p-2.5 text-center w-28">Status IA</th>
                        <th className="p-2.5">Brinco</th>
                        <th className="p-2.5">Categoria</th>
                        <th className="p-2.5">Touro Utilizado</th>
                        <th className="p-2.5">Partida Sêmen</th>
                        <th className="p-2.5">Observação</th>
                        <th className="p-2.5 text-center">ECC IA</th>
                        <th className="p-2.5 text-center">Pular?</th>
                        <th className="p-2.5 text-center w-28">Ação Tronco</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/80 font-sans">
                      {filteredIaRows.length === 0 ? (
                        <tr>
                          <td colSpan={9} className="p-6 text-center text-slate-400 font-sans">
                            {iaFilterTab === 'pending'
                              ? 'Nenhuma matriz pendente neste lote! Todas já foram trabalhadas.'
                              : iaFilterTab === 'inseminated'
                              ? 'Nenhuma matriz inseminada ainda neste lote.'
                              : `Nenhuma matriz encontrada com o filtro atual.`}
                          </td>
                        </tr>
                      ) : (
                        filteredIaRows.map((row) => {
                          const isRowInseminated =
                            savedRowsMap[row.animal_id] ||
                            (Boolean(row.bull_id) && Boolean(row.genetic_material_batch_id));

                          const currentBullId = row.bull_id;
                          const rowOptions = currentBullId
                            ? stockOptions.filter(
                                (opt) =>
                                  opt.sire_id === currentBullId ||
                                  opt.balance_id === row.genetic_balance_id
                              )
                            : [];

                          return (
                            <tr
                              key={row.animal_id}
                              className={`transition-colors ${
                                row.skipped
                                  ? 'opacity-40 bg-slate-950/80'
                                  : isRowInseminated
                                  ? 'bg-emerald-950/15 hover:bg-emerald-950/25 border-l-2 border-emerald-500'
                                  : 'hover:bg-slate-900 border-l-2 border-amber-500/40'
                              }`}
                            >
                              {/* Coluna 1: Status Visual */}
                              <td className="p-2.5 text-center whitespace-nowrap">
                                {row.skipped ? (
                                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-slate-800 text-slate-400 border border-slate-700">
                                    <X className="w-3 h-3 text-slate-400" /> Pulada
                                  </span>
                                ) : isRowInseminated ? (
                                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-black bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 shadow-sm">
                                    <Check className="w-3 h-3 stroke-3 text-emerald-400" /> Inseminada
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-black bg-amber-500/15 text-amber-300 border border-amber-500/30">
                                    <Clock className="w-3 h-3 text-amber-400" /> Pendente
                                  </span>
                                )}
                              </td>

                              {/* Coluna 2: Brinco */}
                              <td className="p-2.5 font-bold text-white font-mono whitespace-nowrap">
                                {row.tag_number}
                              </td>

                              {/* Coluna 3: Categoria */}
                              <td className="p-2.5 text-slate-400 text-xs whitespace-nowrap">
                                {row.category_name}
                              </td>

                              {/* Coluna 4: Touro Utilizado */}
                              <td className="p-2.5 whitespace-nowrap">
                                <select
                                  value={row.bull_id}
                                  disabled={row.skipped}
                                  onChange={(e) => {
                                    const newBullId = e.target.value;
                                    const firstOpt = stockOptions.find((opt) => opt.sire_id === newBullId);
                                    updateIaRow(row.animal_id, {
                                      bull_id: newBullId,
                                      genetic_balance_id: firstOpt?.balance_id || '',
                                      genetic_material_batch_id: firstOpt?.batch_id || '',
                                      tank_id: firstOpt?.tank_id || '',
                                      canister_id: firstOpt?.canister_id || '',
                                      owner_client_id: firstOpt?.owner_client_id || null,
                                      event_id: crypto.randomUUID(),
                                    });
                                  }}
                                  className={`bg-slate-900 border rounded-lg px-2 py-1 text-xs font-medium focus:outline-none ${
                                    row.bull_id
                                      ? 'border-emerald-500/50 text-emerald-300 font-bold'
                                      : 'border-slate-700 text-slate-400'
                                  }`}
                                >
                                  <option value="">-- Selecionar Touro --</option>
                                  {bulls.map((b) => (
                                    <option key={b.id} value={b.id}>
                                      {b.name}
                                    </option>
                                  ))}
                                </select>
                              </td>

                              {/* Coluna 5: Partida Genética (Fonte Única) */}
                              <td className="p-2.5 whitespace-nowrap">
                                <select
                                  value={row.genetic_balance_id}
                                  disabled={row.skipped || !row.bull_id}
                                  onChange={(e) => {
                                    const picked = stockOptions.find((opt) => opt.balance_id === e.target.value);
                                    updateIaRow(row.animal_id, {
                                      genetic_balance_id: picked?.balance_id || '',
                                      genetic_material_batch_id: picked?.batch_id || '',
                                      tank_id: picked?.tank_id || '',
                                      canister_id: picked?.canister_id || '',
                                      owner_client_id: picked?.owner_client_id || null,
                                      event_id: crypto.randomUUID(),
                                    });
                                  }}
                                  className={`bg-slate-900 border rounded-lg px-2 py-1 text-xs font-mono focus:outline-none ${
                                    row.genetic_balance_id
                                      ? 'border-emerald-500/50 text-emerald-300 font-bold'
                                      : 'border-slate-700 text-slate-500'
                                  }`}
                                >
                                  <option value="">
                                    {!row.bull_id
                                      ? '-- Escolha o Touro --'
                                      : rowOptions.length === 0
                                      ? 'Sem saldo livre'
                                      : '-- Selecionar Partida --'}
                                  </option>
                                  {rowOptions.map((opt) => (
                                    <option key={opt.balance_id} value={opt.balance_id}>
                                      {formatStockOptionLabel(opt)}
                                    </option>
                                  ))}
                                </select>
                              </td>

                              {/* Coluna 6: Observação */}
                              <td className="p-2.5 min-w-[180px]">
                                <input
                                  type="text"
                                  placeholder="Ex: Muco límpido, cérvix fácil..."
                                  value={row.notes || ''}
                                  disabled={row.skipped}
                                  onChange={(e) => updateIaRow(row.animal_id, { notes: e.target.value })}
                                  className="w-full bg-slate-900 border border-slate-700/80 rounded-lg px-2.5 py-1 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-emerald-500 font-sans"
                                />
                              </td>

                              {/* Coluna 7: ECC IA */}
                              <td className="p-2.5 text-center whitespace-nowrap">
                                <select
                                  value={row.ecc_ia}
                                  disabled={row.skipped}
                                  onChange={(e) => updateIaRow(row.animal_id, { ecc_ia: e.target.value })}
                                  className="w-20 bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 text-xs text-white font-mono text-center focus:outline-none focus:border-emerald-500 cursor-pointer disabled:opacity-50"
                                >
                                  {Array.from({ length: 15 }, (_, i) => (1.5 + i * 0.25).toFixed(2)).map((val) => (
                                    <option key={val} value={val}>
                                      {val.replace('.', ',')}
                                    </option>
                                  ))}
                                </select>
                              </td>

                              {/* Coluna 8: Pular Matriz */}
                              <td className="p-2.5 text-center whitespace-nowrap">
                                <button
                                  type="button"
                                  onClick={() => updateIaRow(row.animal_id, { skipped: !row.skipped })}
                                  className={`p-1.5 rounded-lg text-xs transition-colors cursor-pointer ${
                                    row.skipped
                                      ? 'bg-rose-500/20 text-rose-400 hover:bg-rose-500/30'
                                      : 'bg-slate-800 text-slate-400 hover:text-white hover:bg-slate-700'
                                  }`}
                                  title={row.skipped ? 'Voltar matriz para a lista de IA' : 'Pular esta matriz (não inseminar)'}
                                >
                                  {row.skipped ? <X className="w-4 h-4" /> : <Check className="w-4 h-4" />}
                                </button>
                              </td>

                              {/* Coluna 9: Ação Tronco */}
                              <td className="p-2.5 text-center whitespace-nowrap">
                                <button
                                  type="button"
                                  disabled={savingRowId === row.animal_id || row.skipped}
                                  onClick={() => handleSaveSingleIaRow(row.animal_id)}
                                  className={`inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer shadow-sm ${
                                    isRowInseminated
                                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 hover:bg-emerald-500/30'
                                      : 'bg-emerald-600 hover:bg-emerald-500 text-slate-950 font-black shadow-md glow-emerald'
                                  } disabled:opacity-50`}
                                  title={isRowInseminated ? 'Atualizar dados salvos desta matriz' : 'Inseminar e salvar esta matriz no tronco agora'}
                                >
                                  {savingRowId === row.animal_id ? (
                                    <>
                                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                      <span>Salvando...</span>
                                    </>
                                  ) : isRowInseminated ? (
                                    <>
                                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                                      <span>Salva</span>
                                    </>
                                  ) : (
                                    <>
                                      <Syringe className="w-3.5 h-3.5" />
                                      <span>Inseminar</span>
                                    </>
                                  )}
                                </button>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-300 uppercase tracking-wider mb-1.5">
                  Observações da Inseminação
                </label>
                <textarea
                  rows={2}
                  value={iaNotes}
                  onChange={(e) => setIaNotes(e.target.value)}
                  placeholder="Ex: Todas as matrizes foram inseminadas pela manhã, sêmen com excelente motilidade..."
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl p-3 text-xs text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>
            </div>
          )}

          {/* ============================================================== */}
          {/* TAB: DG (Diagnóstico de Gestação Rápido) */}
          {/* ============================================================== */}
          {activeTab === 'DG' && (
            <div className="space-y-5 animate-in fade-in">
              <div className="p-4 rounded-2xl bg-purple-500/10 border border-purple-500/30 text-purple-200 text-xs flex items-start gap-3">
                <HeartPulse className="w-5 h-5 text-purple-400 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <span className="font-bold text-sm text-purple-300 block">Etapa DG - Diagnóstico de Gestação Coletivo</span>
                  <p className="text-slate-300">
                    Defina rapidamente o resultado (Prenha ou Vazia) para cada matriz. O sistema calcula a previsão de parto (+295 dias) automaticamente para as prenhas!
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-300 uppercase tracking-wider mb-1.5">
                    Data do Exame DG
                  </label>
                  <input
                    type="date"
                    value={dgDate}
                    onChange={(e) => setDgDate(e.target.value)}
                    required
                    className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-sm text-white focus:outline-none focus:ring-2 focus:ring-purple-500 font-mono"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-300 uppercase tracking-wider mb-1.5">
                    Veterinário / Examinador
                  </label>
                  <input
                    type="text"
                    value={dgResponsible}
                    onChange={(e) => setDgResponsible(e.target.value)}
                    placeholder="Ex: MV. Dr. Samoel Duarte"
                    className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-sm text-white focus:outline-none focus:ring-2 focus:ring-purple-500 font-sans"
                  />
                </div>
              </div>

              {/* Placar de Diagnóstico & Ações Rápidas em Massa */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-950 p-3 rounded-2xl border border-slate-800">
                <div className="flex items-center gap-2 sm:gap-3 text-xs font-bold flex-wrap">
                  <span className="px-2.5 py-1 rounded-lg bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">
                    PRENHAS: {dgStats.pregnant}
                  </span>
                  <span className="px-2.5 py-1 rounded-lg bg-rose-500/15 text-rose-300 border border-rose-500/30">
                    VAZIAS: {dgStats.empty}
                  </span>
                  <span className="px-2.5 py-1 rounded-lg bg-amber-500/15 text-amber-300 border border-amber-500/30">
                    PENDENTES: {dgStats.pending}
                  </span>
                  <span className="px-2.5 py-1 rounded-lg bg-purple-500/20 text-purple-300 border border-purple-500/30">
                    TAXA PRENHEZ: {dgStats.rate}%
                  </span>
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-[11px] font-semibold text-amber-300">
                    Selecione Prenha ou Vazia explicitamente por matriz.
                  </span>
                  {dgStats.diagnosed > 0 && (
                    <button
                      type="button"
                      onClick={() => handleSetAllDgStatus('pendente')}
                      className="px-2.5 py-1 text-xs font-bold bg-slate-900 text-slate-400 hover:text-amber-300 hover:border-amber-500/40 border border-slate-800 rounded-lg transition-all cursor-pointer"
                      title="Limpar seleção para Pendente"
                    >
                      Limpar p/ Pendente
                    </button>
                  )}
                </div>
              </div>

              {/* Dica de Ressincronização para o Veterinário */}
              {dgStats.empty > 0 && (
                <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-amber-400 shrink-0" />
                    <span>
                      <strong>{dgStats.empty} matriz(es) vazia(s)</strong> identificada(s). Ao concluir este diagnóstico, você poderá acionar a <strong>Ressincronização em 1 clique</strong> na ficha do lote para iniciar a 2ª IATF mantendo as {dgStats.pregnant} prenhas 100% blindadas!
                    </span>
                  </div>
                </div>
              )}

              {/* Abas de Filtro DG (Todas / Pendentes / Diagnosticadas) */}
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() => setDgFilterTab('all')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer border ${
                    dgFilterTab === 'all'
                      ? 'bg-slate-800 text-white border-slate-600'
                      : 'bg-slate-900/70 text-slate-400 border-slate-800 hover:text-slate-200'
                  }`}
                >
                  Todas ({dgStats.total})
                </button>
                <button
                  type="button"
                  onClick={() => setDgFilterTab('pending')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer border inline-flex items-center gap-1.5 ${
                    dgFilterTab === 'pending'
                      ? 'bg-amber-500/20 text-amber-300 border-amber-400/60'
                      : 'bg-slate-900/70 text-slate-400 border-slate-800 hover:text-amber-300'
                  }`}
                >
                  <Clock className="w-3.5 h-3.5 text-amber-400" />
                  <span>Pendentes ({dgStats.pending})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDgFilterTab('diagnosed')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer border inline-flex items-center gap-1.5 ${
                    dgFilterTab === 'diagnosed'
                      ? 'bg-emerald-500/20 text-emerald-300 border-emerald-400/60'
                      : 'bg-slate-900/70 text-slate-400 border-slate-800 hover:text-emerald-300'
                  }`}
                >
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Diagnosticadas ({dgStats.diagnosed})</span>
                </button>
              </div>

              {/* Barra de Busca da Matriz */}
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 bg-slate-950 p-3 rounded-2xl border border-slate-800">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-purple-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={dgSearchQuery}
                    onChange={(e) => setDgSearchQuery(e.target.value)}
                    placeholder="Buscar matriz por brinco (ex: 2003) ou categoria..."
                    className="w-full bg-slate-900 border border-slate-700/80 rounded-xl pl-10 pr-9 py-2 text-xs sm:text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-purple-500 font-sans"
                  />
                  {dgSearchQuery && (
                    <button
                      type="button"
                      onClick={() => setDgSearchQuery('')}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 transition-colors cursor-pointer"
                      title="Limpar busca"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                <div className="flex items-center justify-between sm:justify-end gap-2 text-xs text-slate-400 px-1">
                  <span className="font-mono text-[11px] sm:text-xs">
                    {filteredDgRows.length === dgRows.length ? (
                      <span>Total: <strong className="text-white">{dgRows.length}</strong> matrizes</span>
                    ) : (
                      <span>
                        Mostrando <strong className="text-purple-300">{filteredDgRows.length}</strong> de{' '}
                        <strong className="text-white">{dgRows.length}</strong> matrizes
                      </span>
                    )}
                  </span>
                  {(dgSearchQuery || dgFilterTab !== 'all') && (
                    <button
                      type="button"
                      onClick={() => {
                        setDgSearchQuery('');
                        setDgFilterTab('all');
                      }}
                      className="text-[11px] text-purple-400 hover:text-purple-300 font-bold underline cursor-pointer ml-1"
                    >
                      Ver todas
                    </button>
                  )}
                </div>
              </div>

              {/* Toast / Alerta de Sucesso por Linha Salva no DG */}
              {rowSuccessMsg && (
                <div className="flex items-center gap-2 p-2.5 rounded-xl bg-purple-500/15 border border-purple-500/30 text-purple-300 text-xs font-semibold animate-in fade-in">
                  <CheckCircle2 className="w-4 h-4 text-purple-400 shrink-0" />
                  <span>{rowSuccessMsg}</span>
                </div>
              )}

              {/* Tabela de Matrizes DG */}
              <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-950/60 max-h-72 overflow-y-auto">
                <table className="w-full text-left text-xs text-slate-300">
                  <thead className="bg-slate-950 text-slate-400 uppercase text-[10px] sticky top-0 z-10">
                    <tr>
                      <th className="p-3 text-center w-28">Status DG</th>
                      <th className="p-3">Brinco</th>
                      <th className="p-3">Categoria</th>
                      <th className="p-3 text-center">Diagnóstico</th>
                      <th className="p-3">Observação</th>
                      <th className="p-3 text-center">ECC DG</th>
                      <th className="p-3 text-center">Previsão Parto</th>
                      <th className="p-3 text-center">Ação</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80 font-mono">
                    {filteredDgRows.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="p-6 text-center text-slate-400 font-sans">
                          {dgSearchQuery
                            ? `Nenhuma matriz encontrada com o termo "${dgSearchQuery}".`
                            : dgFilterTab === 'pending'
                            ? 'Nenhuma matriz pendente de diagnóstico neste lote!'
                            : 'Nenhuma matriz diagnosticada ainda neste lote.'}
                        </td>
                      </tr>
                    ) : (
                      filteredDgRows.map((row) => {
                        const isDiagnosed = row.pregnancy_status === 'prenha' || row.pregnancy_status === 'vazia';
                        return (
                        <tr
                          key={row.animal_id}
                          className={`transition-colors border-l-4 ${
                            isDiagnosed
                              ? 'bg-emerald-950/25 hover:bg-emerald-900/30 border-l-emerald-400'
                              : 'hover:bg-slate-900 border-l-amber-500/60'
                          }`}
                        >
                          <td className="p-3 text-center font-sans whitespace-nowrap">
                            {isDiagnosed ? (
                              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-black bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">
                                <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                                Diagnosticada
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-black bg-amber-500/15 text-amber-300 border border-amber-500/30">
                                <Clock className="w-3 h-3 text-amber-400" />
                                Pendente
                              </span>
                            )}
                          </td>
                          <td className="p-3 font-bold text-white whitespace-nowrap">{row.tag_number}</td>
                          <td className="p-3 text-slate-400 font-sans whitespace-nowrap">{row.category_name}</td>
                          <td className="p-3 text-center whitespace-nowrap">
                            <div className="inline-flex items-center p-0.5 rounded-lg bg-slate-900 border border-slate-800 gap-1 font-sans">
                              <button
                                type="button"
                                onClick={() =>
                                  updateDgRow(row.animal_id, {
                                    pregnancy_status: row.pregnancy_status === 'prenha' ? 'pendente' : 'prenha',
                                  })
                                }
                                title={
                                  row.pregnancy_status === 'prenha'
                                    ? 'Clique novamente para voltar para Pendente'
                                    : 'Marcar como Prenha'
                                }
                                className={`px-3 py-1 rounded text-xs font-bold transition-all cursor-pointer ${
                                  row.pregnancy_status === 'prenha'
                                    ? 'bg-emerald-500 text-slate-950 font-black shadow-sm'
                                    : 'text-slate-400 hover:text-emerald-300'
                                }`}
                              >
                                Prenha
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  updateDgRow(row.animal_id, {
                                    pregnancy_status: row.pregnancy_status === 'vazia' ? 'pendente' : 'vazia',
                                  })
                                }
                                title={
                                  row.pregnancy_status === 'vazia'
                                    ? 'Clique novamente para voltar para Pendente'
                                    : 'Marcar como Vazia'
                                }
                                className={`px-3 py-1 rounded text-xs font-bold transition-all cursor-pointer ${
                                  row.pregnancy_status === 'vazia'
                                    ? 'bg-rose-500 text-white font-black shadow-sm'
                                    : 'text-slate-400 hover:text-rose-300'
                                }`}
                              >
                                Vazia
                              </button>
                            </div>
                          </td>
                          <td className="p-3 min-w-[200px]">
                            <input
                              type="text"
                              placeholder="Ex: 35 dias, CL D, reavaliar..."
                              value={row.notes || ''}
                              onChange={(e) => updateDgRow(row.animal_id, { notes: e.target.value })}
                              className="w-full bg-slate-900 border border-slate-700/80 rounded-lg px-2.5 py-1 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-purple-500 font-sans"
                            />
                          </td>
                          <td className="p-3 text-center whitespace-nowrap">
                            <select
                              value={row.ecc_dg}
                              onChange={(e) => updateDgRow(row.animal_id, { ecc_dg: e.target.value })}
                              className="w-20 bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 text-xs text-white font-mono text-center focus:outline-none focus:border-purple-500 cursor-pointer"
                            >
                              {Array.from({ length: 15 }, (_, i) => (1.5 + i * 0.25).toFixed(2)).map((val) => (
                                <option key={val} value={val}>
                                  {val.replace('.', ',')}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="p-3 text-center text-emerald-400 font-mono font-bold text-xs whitespace-nowrap">
                            {getExpectedParturitionDate(row.pregnancy_status)}
                          </td>
                          <td className="p-3 text-center whitespace-nowrap font-sans">
                            <button
                              type="button"
                              disabled={!isDiagnosed || savingRowId === row.animal_id}
                              onClick={() => handleSaveSingleDgRow(row.animal_id)}
                              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer shadow-sm ${
                                savedDgRowsMap[row.animal_id]
                                  ? 'bg-purple-500/20 text-purple-300 border border-purple-500/40 hover:bg-purple-500/30'
                                  : 'bg-purple-600 hover:bg-purple-500 text-white hover:shadow-purple-900/30'
                              } disabled:opacity-40`}
                              title={
                                isDiagnosed
                                  ? 'Salvar imediatamente o diagnóstico desta matriz'
                                  : 'Selecione Prenha ou Vazia primeiro'
                              }
                            >
                              {savingRowId === row.animal_id ? (
                                <>
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  <span>Salvando...</span>
                                </>
                              ) : savedDgRowsMap[row.animal_id] ? (
                                <>
                                  <Check className="w-3.5 h-3.5 text-purple-400" />
                                  <span>Salvo!</span>
                                </>
                              ) : (
                                <>
                                  <Save className="w-3.5 h-3.5" />
                                  <span>Salvar</span>
                                </>
                              )}
                            </button>
                          </td>
                        </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-300 uppercase tracking-wider mb-1.5">
                  Observações do Diagnóstico DG
                </label>
                <textarea
                  rows={2}
                  value={dgNotes}
                  onChange={(e) => setDgNotes(e.target.value)}
                  placeholder="Ex: Ultrassonografia aos 32 dias de gestação, boa viabilidade embrionária..."
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl p-3 text-xs text-white focus:outline-none focus:ring-2 focus:ring-purple-500"
                />
              </div>
            </div>
          )}

          {/* Feedback de Erro / Bloqueio de Zero Selecionados */}
          {(() => {
            const activeSelectionCount =
              activeTab === 'D0'
                ? d0SelectedIds.filter((id) => d0ActiveIds.has(id)).length
                : activeTab === 'D9'
                ? d9SelectedIds.filter((id) => d9ActiveIds.has(id)).length
                : activeTab === 'IA'
                ? iaRows.filter((r) => iaActiveIds.has(r.animal_id) && !r.skipped && Boolean(r.bull_id) && Boolean(r.genetic_material_batch_id && r.tank_id && r.canister_id)).length
                : dgRows.filter((r) => dgActiveIds.has(r.animal_id) && (r.pregnancy_status === 'prenha' || r.pregnancy_status === 'vazia')).length;

            const zeroMsg =
              activeTab === 'D0'
                ? 'Marque pelo menos uma nova matriz nesta abertura para registrar o manejo D0. (Registros já salvos não contam como nova seleção.)'
                : activeTab === 'D9'
                ? 'Marque pelo menos uma nova matriz nesta abertura para registrar o manejo D9. (Registros já salvos não contam como nova seleção.)'
                : activeTab === 'IA'
                ? 'Selecione touro e partida de sêmen em pelo menos uma matriz nesta abertura antes de salvar a IA.'
                : 'Marque "Prenha" ou "Vazia" em pelo menos uma matriz nesta abertura antes de salvar o DG. (Registros já salvos não contam como nova seleção.)';

            return (
              <>
                {errorMsg ? (
                  <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{errorMsg}</span>
                  </div>
                ) : activeSelectionCount === 0 ? (
                  <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{zeroMsg}</span>
                  </div>
                ) : null}

                {/* Botões de Ação do Rodapé */}
                <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-800">
                  <button
                    type="button"
                    onClick={handleSafeClose}
                    disabled={submitting}
                    className="px-4 py-2.5 rounded-xl border border-slate-700 text-slate-300 hover:bg-slate-800 text-xs font-bold transition-all cursor-pointer"
                  >
                    Cancelar
                  </button>

                  <button
                    type="submit"
                    disabled={submitting || activeSelectionCount === 0}
                    className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 text-slate-950 text-xs font-black flex items-center gap-2 shadow-lg glow-emerald transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    {submitting ? (
                      <>
                        <RefreshCw className="w-4 h-4 animate-spin" />
                        Salvando Informações do Lote...
                      </>
                    ) : (
                      <>
                        <Check className="w-4 h-4 stroke-3" />
                        Salvar Informações do Lote
                      </>
                    )}
                  </button>
                </div>
              </>
            );
          })()}
        </form>
      </div>
    </div>
  );
}
