'use client';

import { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import AnimalManagementModal from '@/components/AnimalManagementModal';
import BatchLotManagementModal from '@/components/BatchLotManagementModal';
import {
  getLots,
  getLotAnimals,
  getProtocols,
  getProperties,
  createLot,
  createResyncLot,
  updateLotCode,
  updateLotNotes,
  updateLotProtocol,
  deleteLot,
  addAnimalsToLot,
  removeAnimalFromLot,
  getAvailableAnimalsForLot,
  createAnimal,
  createAndAddAnimalToLot,
  getNextSuggestedLotCode,
  getBreeds,
  getAnimalCategories,
  getFarms,
  getManagementEvents,
  getVeterinarians,
  getLotAnimalStepChecks,
  toggleLotAnimalStepCheck,
  type LotStat,
  type LotAnimal,
  type Protocol,
  type Property,
  type Breed,
  type AnimalCategory,
  type Farm,
  type Animal,
  type ManagementEvent,
  type Veterinarian,
} from '@/lib/db';
import { getTodayDateString, addDaysToDateString, formatDateBR, formatPregnancyRate, getDaysDifference, compareLotCodes } from '@/lib/dateUtils';
import {
  Layers,
  Plus,
  Search,
  RefreshCw,
  X,
  CheckCircle2,
  Clock,
  Trash2,
  Tag,
  Check,
  AlertCircle,
  Sparkles,
  ArrowRight,
  Syringe,
  Calendar,
  Pencil,
  FileText,
  ArrowDownAZ,
  ArrowUpAZ,
} from 'lucide-react';

const STATUS_LABELS: Record<string, { label: string; color: string }> = {
  concluido: { label: 'Concluído', color: 'text-emerald-400 bg-emerald-500/10 border-emerald-500/30' },
  em_andamento: { label: 'Em Andamento', color: 'text-blue-400 bg-blue-500/10 border-blue-500/30' },
  planejado: { label: 'Planejado', color: 'text-slate-400 bg-slate-800 border-slate-700' },
};

interface LotStepItem {
  code: string;
  name: string;
  date: string;
  formattedDate: string;
  status: 'completed' | 'today' | 'upcoming';
  isToday: boolean;
}

interface LotProgressInfo {
  badgeText: string;
  badgeStyle: string;
  isToday: boolean;
  steps: LotStepItem[];
  currentStepName: string;
  currentStepDate: string | null;
}

function computeLotProgress(
  lot: LotStat,
  events: ManagementEvent[],
  protocolsList: Protocol[]
): LotProgressInfo {
  const todayStr = getTodayDateString();

  const lotEvents = events.filter((e) => e.lot_id === lot.id);
  let rawSteps: { code: string; name: string; date: string }[] = [];

  if (lotEvents.length > 0) {
    rawSteps = lotEvents
      .filter((e) => Boolean(e.planned_date))
      .sort((a, b) => a.planned_date.localeCompare(b.planned_date))
      .map((e) => ({
        code: e.step_code,
        name: e.step_name || e.step_code,
        date: e.planned_date,
      }));
  } else {
    const matchedProtocol = protocolsList.find((p) => p.name === lot.protocol_name);
    if (matchedProtocol && matchedProtocol.protocol_steps && matchedProtocol.protocol_steps.length > 0 && lot.start_date) {
      const d0Date = new Date(lot.start_date + 'T00:00:00');
      rawSteps = matchedProtocol.protocol_steps
        .slice()
        .sort((a, b) => a.step_order - b.step_order)
        .map((s) => {
          const stepDate = new Date(d0Date);
          stepDate.setDate(stepDate.getDate() + s.day_offset);
          const y = stepDate.getFullYear();
          const m = String(stepDate.getMonth() + 1).padStart(2, '0');
          const d = String(stepDate.getDate()).padStart(2, '0');
          return {
            code: s.code,
            name: s.name || s.code,
            date: `${y}-${m}-${d}`,
          };
        });
    } else {
      if (lot.start_date) rawSteps.push({ code: 'D0', name: 'Início / Implante', date: lot.start_date });
      if (lot.ia_planned_date) rawSteps.push({ code: 'IA', name: 'Inseminação Artificial', date: lot.ia_planned_date });
      if (lot.dg_planned_date) rawSteps.push({ code: 'DG', name: 'Diagnóstico Gestação', date: lot.dg_planned_date });
    }
  }

  if (rawSteps.length === 0) {
    return {
      badgeText: 'Sem datas agendadas',
      badgeStyle: 'text-slate-400 bg-slate-800 border-slate-700',
      isToday: false,
      steps: [],
      currentStepName: 'Não definido',
      currentStepDate: null,
    };
  }

  const steps: LotStepItem[] = rawSteps.map((step) => {
    const isToday = step.date === todayStr;
    const parts = step.date.split('-');
    const formattedDate = parts.length === 3 ? `${parts[2]}/${parts[1]}` : step.date;

    let status: 'completed' | 'today' | 'upcoming' = 'upcoming';
    if (lot.status === 'concluido' || step.date < todayStr) {
      status = 'completed';
    } else if (isToday) {
      status = 'today';
    } else {
      status = 'upcoming';
    }

    return {
      code: step.code,
      name: step.name,
      date: step.date,
      formattedDate,
      status,
      isToday,
    };
  });

  const todayStep = steps.find((s) => s.isToday);

  if (todayStep) {
    return {
      badgeText: `${todayStep.code} - ${todayStep.name} (Hoje)`,
      badgeStyle: 'text-amber-300 bg-amber-500/15 border-amber-500/30 ring-1 ring-amber-400/40',
      isToday: true,
      steps,
      currentStepName: `${todayStep.code} - ${todayStep.name}`,
      currentStepDate: todayStep.date,
    };
  }

  const nextStep = steps.find((s) => s.status === 'upcoming');

  if (nextStep) {
    const diffTime = new Date(nextStep.date + 'T00:00:00').getTime() - new Date(todayStr + 'T00:00:00').getTime();
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
    const dayLabel = diffDays === 1 ? 'amanhã' : `em ${diffDays}d`;
    const hasStarted = steps.some((s) => s.status === 'completed');

    return {
      badgeText: `${hasStarted ? 'Próximo' : 'Início'}: ${nextStep.code} (${nextStep.formattedDate} • ${dayLabel})`,
      badgeStyle: hasStarted ? 'text-sky-400 bg-sky-500/15 border-sky-500/30' : 'text-slate-300 bg-slate-800 border-slate-700',
      isToday: false,
      steps,
      currentStepName: nextStep.name,
      currentStepDate: nextStep.date,
    };
  }

  return {
    badgeText: lot.status === 'concluido' ? 'Protocolo Concluído' : 'Etapas Realizadas (Aguardando DG)',
    badgeStyle: 'text-emerald-400 bg-emerald-500/15 border-emerald-500/30',
    isToday: false,
    steps,
    currentStepName: 'Ciclo Concluído',
    currentStepDate: steps[steps.length - 1]?.date || null,
  };
}
import { useActiveFarm } from '@/context/FarmContext';
import { useActiveSeason } from '@/context/SeasonContext';

export default function LotsPage() {
  const router = useRouter();
  const { activeFarmId, activeFarm } = useActiveFarm();
  const { seasons, activeSeasonId, activeSeason } = useActiveSeason();
  const [seasonFilterMode, setSeasonFilterMode] = useState<'active' | 'history'>('active');
  const [lots, setLots] = useState<LotStat[]>([]);
  const [managementEvents, setManagementEvents] = useState<ManagementEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedLotId, setSelectedLotId] = useState<string | null>(null);
  const [lotAnimals, setLotAnimals] = useState<LotAnimal[]>([]);
  const [lotAnimalSearch, setLotAnimalSearch] = useState('');
  const [focusedStepCode, setFocusedStepCode] = useState<string>('');
  const [phaseStatusFilter, setPhaseStatusFilter] = useState<'all' | 'done' | 'pending'>('all');
  const [pendingFirstSort, setPendingFirstSort] = useState<boolean>(false);
  const [loadingAnimals, setLoadingAnimals] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('asc');
  const [showNewLot, setShowNewLot] = useState(false);
  const [protocols, setProtocols] = useState<Protocol[]>([]);
  const [properties, setProperties] = useState<Property[]>([]);
  const [, setFarms] = useState<Farm[]>([]);
  const [breeds, setBreeds] = useState<Breed[]>([]);
  const [categories, setCategories] = useState<AnimalCategory[]>([]);
  const [veterinarians, setVeterinarians] = useState<Veterinarian[]>([]);
  const [saving, setSaving] = useState(false);

  // New lot form state
  const [form, setForm] = useState({
    code: '',
    property_id: '',
    protocol_id: '',
    start_date: '',
    season_id: '',
    responsible_name: 'MV. DR. SAMOEL DUARTE',
    notes: '',
  });

  // Modal: Add Animals to Lot
  const [showAddModal, setShowAddModal] = useState(false);
  const [addMode, setAddMode] = useState<'existing' | 'new'>('existing');
  const [availableAnimals, setAvailableAnimals] = useState<Animal[]>([]);
  const [loadingAvailable, setLoadingAvailable] = useState(false);
  const [animalSearch, setAnimalSearch] = useState('');
  const [selectedAnimalIds, setSelectedAnimalIds] = useState<string[]>([]);
  const [submittingAdd, setSubmittingAdd] = useState(false);
  const [deletingAnimalId, setDeletingAnimalId] = useState<string | null>(null);

  // Entrada Rápida Contínua de Matrizes no Tronco (1 por vez)
  const [quickTagInput, setQuickTagInput] = useState('');
  const [isAddingQuickTag, setIsAddingQuickTag] = useState(false);
  const [quickAutoD0, setQuickAutoD0] = useState(true);
  const quickInputRef = useRef<HTMLInputElement>(null);

  // Edit Protocol Modal State
  const [editingProtocolLot, setEditingProtocolLot] = useState<LotStat | null>(null);
  const [selectedNewProtocolId, setSelectedNewProtocolId] = useState('');
  const [editStartDate, setEditStartDate] = useState('');
  const [editResponsibleName, setEditResponsibleName] = useState('');
  const [customEditSteps, setCustomEditSteps] = useState<{ code: string; name: string; day_offset: number }[]>([]);
  const [savingProtocol, setSavingProtocol] = useState(false);

  const buildStepsFromProtocol = (proto?: Protocol) => {
    const raw = proto?.protocol_steps || [];
    if (raw.length > 0) {
      return raw
        .slice()
        .sort((a, b) => a.day_offset - b.day_offset)
        .map((s) => ({
          code: s.code,
          name: s.name || s.code,
          day_offset: Number(s.day_offset) || 0,
        }));
    }
    return [
      { code: 'D0', name: 'D0 - Implante & Benzoato', day_offset: 0 },
      { code: 'D9', name: 'D9 - Retirada & Indutores', day_offset: 9 },
      { code: 'IA', name: 'IA - Inseminação Artificial', day_offset: 11 },
      { code: 'DG', name: 'DG - Diagnóstico de Gestação', day_offset: 44 },
    ];
  };

  const handleOpenEditProtocol = (lot: LotStat) => {
    setEditingProtocolLot(lot);
    const currentProto = protocols.find(
      (p) => p.id === lot.protocol_id || p.name.trim().toLowerCase() === (lot.protocol_name || '').trim().toLowerCase()
    );
    const initialStartDate = lot.start_date || getTodayDateString();
    setSelectedNewProtocolId(currentProto?.id || (protocols[0]?.id || ''));
    setEditStartDate(initialStartDate);
    setEditResponsibleName(lot.responsible_name || '');

    const existingLotEvents = managementEvents
      .filter((e) => e.lot_id === lot.id && Boolean(e.planned_date))
      .sort((a, b) => a.planned_date.localeCompare(b.planned_date));

    if (existingLotEvents.length > 0) {
      setCustomEditSteps(
        existingLotEvents.map((e) => ({
          code: e.step_code,
          name: e.step_name || e.step_code,
          day_offset: Math.max(0, getDaysDifference(initialStartDate, e.planned_date)),
        }))
      );
    } else {
      setCustomEditSteps(buildStepsFromProtocol(currentProto || protocols[0]));
    }
  };

  const handleSelectProtocolInModal = (protocolId: string) => {
    setSelectedNewProtocolId(protocolId);
    const matched = protocols.find((p) => p.id === protocolId);
    setCustomEditSteps(buildStepsFromProtocol(matched));
  };

  const handleApplyQuickDuration = (days: 10 | 11) => {
    const withdrawalOffset = days === 10 ? 8 : 9;
    const withdrawalCode = days === 10 ? 'D8' : 'D9';
    const withdrawalName = `${withdrawalCode} - Retirada & Indutores`;
    const iaOffset = days === 10 ? 10 : 11;
    const dgOffset = days === 10 ? 43 : 44;
    const withdrawalCompleted = editingProtocolLot
      ? managementEvents.some(
          (e) =>
            e.lot_id === editingProtocolLot.id &&
            (e.status === 'concluido' || e.status === 'realizado') &&
            ['D8', 'D9'].includes((e.step_code || '').toUpperCase())
        )
      : false;

    setCustomEditSteps((prev) =>
      prev.map((step) => {
        const upper = (step.code || '').toUpperCase();
        if ((upper === 'D8' || upper === 'D9') && !withdrawalCompleted) {
          return { ...step, code: withdrawalCode, name: withdrawalName, day_offset: withdrawalOffset };
        }
        if (upper === 'IA') {
          return { ...step, day_offset: iaOffset };
        }
        if (upper === 'DG' || upper === 'DG1') {
          return { ...step, day_offset: dgOffset };
        }
        return step;
      })
    );
  };

  const handleChangeCustomStepOffset = (index: number, rawValue: number) => {
    const safeOffset = Math.max(0, Number.isNaN(rawValue) ? 0 : rawValue);
    setCustomEditSteps((prev) =>
      prev.map((step, idx) => {
        if (idx !== index) return step;
        const upper = (step.code || '').toUpperCase();
        if (upper === 'D8' || upper === 'D9') {
          if (safeOffset === 8) {
            return {
              ...step,
              code: 'D8',
              name: step.name.replace(/^D9\b/i, 'D8') || 'D8 - Retirada & Indutores',
              day_offset: safeOffset,
            };
          }
          if (safeOffset === 9) {
            return {
              ...step,
              code: 'D9',
              name: step.name.replace(/^D8\b/i, 'D9') || 'D9 - Retirada & Indutores',
              day_offset: safeOffset,
            };
          }
        }
        return { ...step, day_offset: safeOffset };
      })
    );
  };

  const handleSaveProtocol = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingProtocolLot || !selectedNewProtocolId) return;

    setSavingProtocol(true);
    const res = await updateLotProtocol({
      lotId: editingProtocolLot.id,
      protocolId: selectedNewProtocolId,
      startDate: editStartDate,
      responsibleName: editResponsibleName,
      customSteps: customEditSteps,
    });
    setSavingProtocol(false);

    if (res.success) {
      showToast(`Protocolo e cronograma do lote "${editingProtocolLot.code}" atualizados com sucesso!`);
      setEditingProtocolLot(null);
      await loadLots();
      if (selectedLotId === editingProtocolLot.id) {
        await handleSelectLot(editingProtocolLot.id);
      }
    } else {
      showToast(res.error || 'Erro ao alterar o protocolo do lote.', 'error');
    }
  };

  // Animal Management Modal State
  const [managementAnimal, setManagementAnimal] = useState<{ id: string; tag_number: string; farm_id: string } | null>(null);
  const [isManagementModalOpen, setIsManagementModalOpen] = useState(false);

  const handleOpenAnimalManagement = (animalId: string, tagNumber: string) => {
    const lotFarmId = selectedLot?.farm_id || activeFarmId || '';
    setManagementAnimal({
      id: animalId,
      tag_number: tagNumber,
      farm_id: lotFarmId,
    });
    setIsManagementModalOpen(true);
  };

  // Batch Lot Management Modal State
  const [batchModalOpen, setBatchModalOpen] = useState(false);
  const [batchModalStep, setBatchModalStep] = useState<'D0' | 'D7' | 'D8' | 'D9' | 'IA' | 'DG'>('D9');
  const [stepChecks, setStepChecks] = useState<Record<string, Record<string, boolean>>>({});

  const handleOpenBatchManagement = (stepCode: string = 'D9') => {
    const validSteps = ['D0', 'D7', 'D8', 'D9', 'IA', 'DG'] as const;
    const upper = stepCode.toUpperCase();
    const matched = validSteps.find((s) => s === upper) || 'D9';
    setBatchModalStep(matched);
    setBatchModalOpen(true);
  };

  const handleOpenLotBatchStep = async (
    lotId: string,
    stepCode: 'D0' | 'D7' | 'D8' | 'D9' | 'IA' | 'DG' = 'D9'
  ) => {
    await handleSelectLot(lotId);
    setBatchModalStep(stepCode);
    setBatchModalOpen(true);
  };

  // Quick Animal Form
  const [quickAnimal, setQuickAnimal] = useState({
    tag_number: '',
    rfid_number: '',
    breed_id: '',
    category_id: '',
    reproductive_status: 'vazia',
    notes: '',
  });
  const [addModalError, setAddModalError] = useState<string | null>(null);
  const [addModalSuccess, setAddModalSuccess] = useState<string | null>(null);
  const quickTagInputRef = useRef<HTMLInputElement>(null);

  // Feedback Toast
  const [toast, setToast] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const showToast = (text: string, type: 'success' | 'error' = 'success') => {
    setToast({ text, type });
    setTimeout(() => setToast(null), 4500);
  };

  // Delete Lot State
  const [lotToDelete, setLotToDelete] = useState<LotStat | null>(null);
  const [isDeletingLot, setIsDeletingLot] = useState(false);

  const handleConfirmDeleteLot = async () => {
    if (!lotToDelete) return;
    setIsDeletingLot(true);
    const res = await deleteLot(lotToDelete.id);
    setIsDeletingLot(false);

    if (res.success) {
      showToast(`Lote "${lotToDelete.code}" excluído com sucesso!`);
      if (selectedLotId === lotToDelete.id) {
        setSelectedLotId(null);
      }
      setLotToDelete(null);
      await loadLots();
    } else {
      showToast(res.error || 'Erro ao excluir o lote.', 'error');
    }
  };

  // Inline Lot Code Editing
  const [editingLotId, setEditingLotId] = useState<string | null>(null);
  const [editingLotCode, setEditingLotCode] = useState('');
  const [savingLotId, setSavingLotId] = useState<string | null>(null);
  const isCancellingRef = useRef(false);

  const handleStartEditLot = (e: React.MouseEvent, lotId: string, currentCode: string) => {
    e.stopPropagation();
    isCancellingRef.current = false;
    setEditingLotId(lotId);
    setEditingLotCode(currentCode);
  };

  const handleSaveLotCode = async (lotId: string, originalCode: string) => {
    if (isCancellingRef.current) {
      isCancellingRef.current = false;
      return;
    }

    const trimmed = editingLotCode.trim();
    if (!trimmed) {
      showToast('O nome do lote não pode ficar em branco.', 'error');
      setEditingLotId(null);
      return;
    }

    if (trimmed === originalCode) {
      setEditingLotId(null);
      return;
    }

    setSavingLotId(lotId);
    const res = await updateLotCode(lotId, trimmed);
    setSavingLotId(null);
    setEditingLotId(null);

    if (res.success) {
      setLots((prev) =>
        prev.map((l) => (l.id === lotId ? { ...l, code: trimmed } : l))
      );
      showToast(`Nome do lote alterado para "${trimmed}" com sucesso!`);
      loadLots();
    } else {
      showToast(res.error || 'Erro ao atualizar nome do lote.', 'error');
      loadLots();
    }
  };

  // Inline Lot Notes Editing
  const [editingNotesLotId, setEditingNotesLotId] = useState<string | null>(null);
  const [editingNotesValue, setEditingNotesValue] = useState('');
  const [savingNotesLotId, setSavingNotesLotId] = useState<string | null>(null);

  const handleStartEditNotes = (e: React.MouseEvent, lotId: string, currentNotes?: string | null) => {
    e.stopPropagation();
    setEditingNotesLotId(lotId);
    setEditingNotesValue(currentNotes || '');
  };

  const handleSaveNotes = async (lotId: string) => {
    const cleanNotes = editingNotesValue.trim();
    setSavingNotesLotId(lotId);
    const res = await updateLotNotes(lotId, cleanNotes);
    setSavingNotesLotId(null);
    setEditingNotesLotId(null);

    if (res.success) {
      setLots((prev) =>
        prev.map((l) => (l.id === lotId ? { ...l, notes: cleanNotes || null } : l))
      );
      showToast('Observação do lote atualizada!');
    } else {
      showToast(res.error || 'Erro ao atualizar observação.', 'error');
    }
  };

  const handleCancelEditNotes = (e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    setEditingNotesLotId(null);
  };

  const loadLots = useCallback(async (forceRefresh = false) => {
    setLoading(true);
    try {
      const [lotsData, eventsData] = await Promise.all([
        getLots(forceRefresh, activeFarmId || undefined),
        getManagementEvents(forceRefresh, activeFarmId || undefined),
      ]);
      setLots(lotsData);
      setManagementEvents(eventsData);
    } catch (err) {
      console.error('Erro ao carregar lotes:', err);
    } finally {
      setLoading(false);
    }
  }, [activeFarmId]);

  const loadAuxData = useCallback(async () => {
    const [p, pr, f, b, c, v] = await Promise.all([
      getProtocols(),
      getProperties(false, activeFarmId || undefined),
      getFarms(),
      getBreeds(),
      getAnimalCategories(),
      getVeterinarians(),
    ]);
    // Prioritize Nelore so it appears first by default
    const sortedBreeds = b.slice().sort((x, y) => {
      const xIsNelore = x.name.toLowerCase().includes('nelore');
      const yIsNelore = y.name.toLowerCase().includes('nelore');
      if (xIsNelore && !yIsNelore) return -1;
      if (!xIsNelore && yIsNelore) return 1;
      return x.name.localeCompare(y.name);
    });
    setProtocols(p);
    setProperties(pr);
    setFarms(f);
    setBreeds(sortedBreeds);
    setCategories(c);
    setVeterinarians(v);

    const defaultBreed = sortedBreeds.find((x) => x.name.toLowerCase().includes('nelore'))?.id || sortedBreeds[0]?.id || '';
    setQuickAnimal((prev) => ({
      ...prev,
      breed_id: prev.breed_id || defaultBreed,
      category_id: prev.category_id || c[0]?.id || '',
    }));

    const defaultVet = v.find((vet) => vet.is_default) || v[0];
    if (defaultVet) {
      const defaultVetLabel = defaultVet.crmv ? `${defaultVet.name} (${defaultVet.crmv})` : defaultVet.name;
      setForm((prev) => ({
        ...prev,
        responsible_name: prev.responsible_name && prev.responsible_name !== 'MV. DR. SAMOEL DUARTE' ? prev.responsible_name : defaultVetLabel,
      }));
    }
  }, [activeFarmId]);

  useEffect(() => {
    loadLots();
    loadAuxData();
  }, [loadLots, loadAuxData]);

  const applyStepKeys = (
    currentEntry: Record<string, boolean> | undefined,
    upper: string,
    checked: boolean
  ): Record<string, boolean> => {
    const updated: Record<string, boolean> = { ...(currentEntry || {}), [upper]: checked };
    if (upper === 'D8' || upper === 'D9') {
      updated['D8'] = checked;
      updated['D9'] = checked;
    } else if (upper === 'DG' || upper === 'DG1') {
      updated['DG'] = checked;
      updated['DG1'] = checked;
    }
    return updated;
  };

  async function handleSelectLot(id: string) {
    if (selectedLotId !== id) {
      setFocusedStepCode('');
      setPhaseStatusFilter('all');
    }
    setSelectedLotId(id);
    setLotAnimalSearch('');
    setLoadingAnimals(true);
    try {
      const animals = await getLotAnimals(id);
      setLotAnimals(animals);
      const checks = await getLotAnimalStepChecks(id, animals);
      setStepChecks(checks);
    } finally {
      setLoadingAnimals(false);
    }
  }

  // Marcar ou desmarcar uma etapa (D0, D7/D8/D9, IA; DG exige resultado explícito no modal)
  const handleToggleAnimalStepCheck = async (animalId: string, stepCode: string, checked: boolean) => {
    if (!selectedLotId) return;
    const upper = stepCode.toUpperCase();

    if (upper === 'DG' || upper === 'DG1' || upper === 'DG2') {
      showToast('Diagnóstico de Gestação exige resultado explícito (Prenha ou Vazia) por matriz.');
      setBatchModalStep('DG');
      setBatchModalOpen(true);
      return;
    }

    const lotObj = lots.find((l) => l.id === selectedLotId);

    // Fixar fase atual para não pular de aba automaticamente ao concluir a última matriz
    if (!focusedStepCode) {
      setFocusedStepCode(upper);
    }

    const nextMap: Record<string, Record<string, boolean>> = {
      ...stepChecks,
      [animalId]: applyStepKeys(stepChecks[animalId], upper, checked),
    };
    const nextCheckedCount = lotAnimals.filter((la) => Boolean(nextMap[la.animal_id]?.[upper])).length;
    setStepChecks(nextMap);

    const res = await toggleLotAnimalStepCheck({
      lotId: selectedLotId,
      stepCode: upper,
      animalIds: [animalId],
      checked,
      totalAnimalsInLot: lotAnimals.length,
      checkedCountInStep: nextCheckedCount,
      executionDate: getTodayDateString(),
      responsibleName: lotObj?.responsible_name || null,
    });
    if (!res.success && res.error) {
      showToast(res.error);
    }
    loadLots();
  };

  // Marcar ou desmarcar todas as matrizes do lote em uma etapa (DG nunca marca prenhez em massa)
  const handleToggleAllStepCheck = async (stepCode: string, forceChecked?: boolean) => {
    if (!selectedLotId || lotAnimals.length === 0) return;
    const upper = stepCode.toUpperCase();

    if (upper === 'DG' || upper === 'DG1' || upper === 'DG2') {
      showToast('Não é permitido marcar DG em massa. Informe Prenha ou Vazia por matriz.');
      setBatchModalStep('DG');
      setBatchModalOpen(true);
      return;
    }

    const lotObj = lots.find((l) => l.id === selectedLotId);
    const allAnimalIds = lotAnimals.map((la) => la.animal_id);
    const currentlyAllChecked = lotAnimals.every((la) => Boolean(stepChecks[la.animal_id]?.[upper]));
    const targetChecked = forceChecked !== undefined ? forceChecked : !currentlyAllChecked;

    const nextMap: Record<string, Record<string, boolean>> = { ...stepChecks };
    for (const aId of allAnimalIds) {
      nextMap[aId] = applyStepKeys(nextMap[aId], upper, targetChecked);
    }
    setStepChecks(nextMap);

    showToast(
      targetChecked
        ? `Todas as ${lotAnimals.length} matrizes marcadas na etapa ${upper}!`
        : `Etapa ${upper} desmarcada para todas as matrizes.`
    );

    const res = await toggleLotAnimalStepCheck({
      lotId: selectedLotId,
      stepCode: upper,
      animalIds: allAnimalIds,
      checked: targetChecked,
      totalAnimalsInLot: lotAnimals.length,
      checkedCountInStep: targetChecked ? lotAnimals.length : 0,
      executionDate: getTodayDateString(),
      responsibleName: lotObj?.responsible_name || null,
    });
    if (!res.success && res.error) {
      showToast(res.error);
    }
    loadLots();
  };

  // Capturar parâmetro da URL quando o veterinário vem da Agenda de Campo
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const lotIdParam = params.get('lotId');
    const lotCodeParam = params.get('lot');
    if (lotIdParam) {
      handleSelectLot(lotIdParam);
    } else if (lotCodeParam && lots.length > 0) {
      const match = lots.find((l) => l.code === lotCodeParam || l.code.toLowerCase().includes(lotCodeParam.toLowerCase()));
      if (match) {
        handleSelectLot(match.id);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lots]);

  // Abrir modal de novo lote já pré-preenchido de forma inteligente (velocidade de 1 clique)
  const handleOpenNewLotModal = () => {
    const suggestedCode = getNextSuggestedLotCode(lots);
    const defaultProp = properties.find((p) => p.farm_id === activeFarmId)?.id || properties[0]?.id || '';
    const defaultProtocol = protocols[0]?.id || '';
    const defaultVet = veterinarians.find((vet) => vet.is_default) || veterinarians[0];
    const defaultVetLabel = defaultVet
      ? (defaultVet.crmv ? `${defaultVet.name} (${defaultVet.crmv})` : defaultVet.name)
      : '';

    setForm({
      code: suggestedCode,
      property_id: defaultProp,
      protocol_id: defaultProtocol,
      start_date: getTodayDateString(),
      season_id: activeSeasonId || '',
      responsible_name: defaultVetLabel,
      notes: '',
    });
    setShowNewLot(true);
  };

  async function handleCreateLot(e: React.FormEvent) {
    e.preventDefault();
    if (!form.code || !form.property_id || !form.protocol_id || !form.start_date) return;
    setSaving(true);
    const createdCode = form.code;
    const id = await createLot({
      ...form,
      season_id: form.season_id || activeSeasonId || undefined,
    });
    setSaving(false);
    if (id) {
      setShowNewLot(false);
      const defaultVet = veterinarians.find((vet) => vet.is_default) || veterinarians[0];
      const defaultVetLabel = defaultVet ? (defaultVet.crmv ? `${defaultVet.name} (${defaultVet.crmv})` : defaultVet.name) : 'MV. DR. SAMOEL DUARTE';
      setForm({
        code: '',
        property_id: '',
        protocol_id: '',
        start_date: '',
        season_id: activeSeasonId || '',
        responsible_name: defaultVetLabel,
        notes: '',
      });
      await loadLots();
      showToast(`Lote ${createdCode} criado com sucesso! Agenda gerada.`);
      // Seleciona e abre imediatamente o lote recém-criado
      await handleSelectLot(id);
    }
  }

  // Entrada Rápida de Matriz no Tronco / Leitura Direta por Brinco na Fase Ativa
  const handleQuickChuteAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedLotId || !quickTagInput.trim() || isAddingQuickTag) return;

    const cleanTag = quickTagInput.trim();

    // Se a matriz já está no lote, marca imediatamente apenas etapas de implante (D0/D7/D8/D9) — nunca IA/DG sem touro ou exame
    const safeQuickPhases = new Set(['D0', 'D7', 'D8', 'D9']);
    const targetPhase = activePhaseCode && safeQuickPhases.has(activePhaseCode) ? activePhaseCode : 'D0';

    const existingInLot = lotAnimals.find(
      (la) => (la.animals?.tag_number || '').trim().toLowerCase() === cleanTag.toLowerCase()
    );
    if (existingInLot) {
      await handleToggleAnimalStepCheck(existingInLot.animal_id, targetPhase, true);
      setQuickTagInput('');
      showToast(`✓ Matriz Brinco ${existingInLot.animals?.tag_number || cleanTag} marcada como MANEJADA na fase ${targetPhase}!`);
      setTimeout(() => {
        quickInputRef.current?.focus();
      }, 50);
      return;
    }

    setIsAddingQuickTag(true);

    const currentLot = lots.find((l) => l.id === selectedLotId);
    const farmId = currentLot?.farm_id || activeFarmId;
    if (!farmId) {
      showToast('Nenhuma fazenda selecionada para vincular a matriz.', 'error');
      setIsAddingQuickTag(false);
      return;
    }

    const matchedProp = properties.find((p) => p.name === currentLot?.property_name);
    const neloreBreed = breeds.find((b) => b.name.toLowerCase().includes('nelore'))?.id || breeds[0]?.id || '';
    const defaultCat = categories.find((c) => c.name.toLowerCase().includes('matriz') || c.name.toLowerCase().includes('vaca'))?.id || categories[0]?.id || '';

    const res = await createAndAddAnimalToLot(selectedLotId, {
      farm_id: farmId,
      property_id: matchedProp?.id,
      tag_number: cleanTag,
      breed_id: neloreBreed || undefined,
      category_id: defaultCat || undefined,
      reproductive_status: 'vazia',
    });

    setIsAddingQuickTag(false);

    if (res.success) {
      if (res.alreadyExisted) {
        showToast(`Matriz ${cleanTag} (já cadastrada no rebanho) vinculada ao lote com sucesso!`);
      } else {
        showToast(`Matriz ${cleanTag} cadastrada e adicionada ao lote com sucesso!`);
      }

      // Se marcou para registrar automaticamente na etapa D0 (ou fase de implante ativa)
      if (quickAutoD0 && res.animalId) {
        const targetAnimalId = res.animalId;
        const currentAnimalsCount = lotAnimals.length + 1;
        const currentPhaseCount =
          lotAnimals.filter((la) => Boolean(stepChecks[la.animal_id]?.[targetPhase])).length + 1;

        setStepChecks((prev) => ({
          ...prev,
          [targetAnimalId]: applyStepKeys(prev[targetAnimalId], targetPhase, true),
        }));

        await toggleLotAnimalStepCheck({
          lotId: selectedLotId,
          stepCode: targetPhase,
          animalIds: [targetAnimalId],
          checked: true,
          totalAnimalsInLot: currentAnimalsCount,
          checkedCountInStep: currentPhaseCount,
          executionDate: getTodayDateString(),
          responsibleName: currentLot?.responsible_name || null,
        });
      }

      setQuickTagInput('');
      await Promise.all([handleSelectLot(selectedLotId), loadLots()]);
      setTimeout(() => {
        quickInputRef.current?.focus();
      }, 50);
    } else {
      showToast(res.error || 'Erro ao adicionar matriz.', 'error');
      quickInputRef.current?.focus();
    }
  };

  // Load available animals when opening the Add Modal
  const loadAvailableAnimals = useCallback(async (lotId: string, search = '') => {
    setLoadingAvailable(true);
    const currentLot = lots.find((l) => l.id === lotId);
    const targetFarmId = currentLot?.farm_id || activeFarmId || undefined;
    const data = await getAvailableAnimalsForLot(lotId, search, targetFarmId);
    setAvailableAnimals(data);
    setLoadingAvailable(false);
  }, [lots, activeFarmId]);

  const openAddModal = () => {
    if (!selectedLotId) return;
    setSelectedAnimalIds([]);
    setAnimalSearch('');
    setAddMode('existing');
    setAddModalError(null);
    const neloreBreed = breeds.find((b) => b.name.toLowerCase().includes('nelore'))?.id || breeds[0]?.id || '';
    setQuickAnimal({
      tag_number: '',
      rfid_number: '',
      breed_id: neloreBreed,
      category_id: categories[0]?.id || '',
      reproductive_status: 'vazia',
      notes: '',
    });
    setShowAddModal(true);
    loadAvailableAnimals(selectedLotId, '');
  };

  // Search filter effect for available animals
  useEffect(() => {
    if (!showAddModal || !selectedLotId || addMode !== 'existing') return;
    const t = setTimeout(() => {
      loadAvailableAnimals(selectedLotId, animalSearch);
    }, 250);
    return () => clearTimeout(t);
  }, [animalSearch, showAddModal, selectedLotId, addMode, loadAvailableAnimals]);

  const isAnimalBlockedForLot = (a: Animal): boolean => {
    const ext = a as Animal & { active_lot_code?: string | null };
    return Boolean(ext.active_lot_code) || (a.reproductive_status || '').toLowerCase() === 'prenha';
  };

  const eligibleAvailableAnimals = availableAnimals.filter((a) => !isAnimalBlockedForLot(a));

  const toggleSelectAnimal = (id: string) => {
    const target = availableAnimals.find((a) => a.id === id) as (Animal & { active_lot_code?: string | null; active_cycle_state?: string | null }) | undefined;
    if (target?.active_lot_code) {
      showToast(`Matriz ${target.tag_number} bloqueada: Já no Lote ${target.active_lot_code} — ${target.active_cycle_state || 'em_protocolo'}.`, 'error');
      return;
    }
    if ((target?.reproductive_status || '').toLowerCase() === 'prenha') {
      showToast(`Matriz ${target?.tag_number || ''} está prenha e não pode iniciar novo protocolo.`, 'error');
      return;
    }
    setSelectedAnimalIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const toggleSelectAllAvailable = () => {
    if (selectedAnimalIds.length === eligibleAvailableAnimals.length && eligibleAvailableAnimals.length > 0) {
      setSelectedAnimalIds([]);
    } else {
      setSelectedAnimalIds(eligibleAvailableAnimals.map((a) => a.id));
    }
  };

  const handleLinkExistingAnimals = async () => {
    if (!selectedLotId || selectedAnimalIds.length === 0) return;
    setAddModalError(null);
    setSubmittingAdd(true);
    const res = await addAnimalsToLot(selectedLotId, selectedAnimalIds);
    setSubmittingAdd(false);

    if (res.success) {
      const inserted = res.inserted_count ?? res.count;
      const conflicts = (res.items || []).filter((it) => it.status === 'conflict' || it.status === 'ineligible');
      if (res.partial && conflicts.length > 0) {
        const detail = conflicts.map((c) => `${c.tag_number || c.animal_id}: ${c.reason}`).join(' | ');
        setAddModalError(`Inclusão parcial: ${inserted} inserida(s), ${conflicts.length} recusada(s). ${detail}`);
        showToast(`${inserted} inserida(s) e ${conflicts.length} recusada(s) por conflito/inelegibilidade.`, 'error');
      } else {
        setAddModalError(null);
        showToast(`${inserted} matriz(es) vinculada(s) ao lote com sucesso!`);
        setShowAddModal(false);
      }
      setSelectedAnimalIds([]);
      await Promise.all([handleSelectLot(selectedLotId), loadLots(true)]);
    } else {
      const conflicts = (res.items || []).filter((it) => it.status === 'conflict' || it.status === 'ineligible' || it.status === 'already_in_lot');
      const errMsg =
        conflicts.length > 0
          ? conflicts.map((c) => `${c.tag_number || c.animal_id}: ${c.reason}`).join(' | ')
          : res.error || 'Erro ao vincular matrizes.';
      setAddModalError(errMsg);
      showToast(errMsg, 'error');
    }
  };

  const handleCreateAndAddQuick = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedLotId || !quickAnimal.tag_number.trim()) {
      setAddModalError('Informe o número do brinco.');
      showToast('Informe o número do brinco.', 'error');
      return;
    }

    const currentLot = lots.find((l) => l.id === selectedLotId);
    const farmId = currentLot?.farm_id || activeFarmId;
    if (!farmId) {
      setAddModalError('Nenhuma fazenda selecionada para vincular a matriz.');
      showToast('Nenhuma fazenda selecionada para vincular a matriz.', 'error');
      return;
    }

    // Match property from lot (priorizando mesma fazenda + mesmo nome)
    const matchedProp =
      properties.find(
        (p) =>
          p.farm_id === farmId &&
          p.name.trim().toLowerCase() === (currentLot?.property_name || '').trim().toLowerCase()
      ) || properties.find((p) => p.farm_id === farmId);

    setAddModalError(null);
    setAddModalSuccess(null);
    setSubmittingAdd(true);

    const diagnosis = quickAnimal.reproductive_status || 'vazia';
    const isEnteringLot = diagnosis === 'vazia';
    const cleanTag = quickAnimal.tag_number.trim();
    const cleanRfid = quickAnimal.rfid_number.trim() || undefined;
    const cleanNotes = quickAnimal.notes.trim() || undefined;

    const diagnosisLabels: Record<string, string> = {
      vazia: 'Vazia',
      prenha: 'Prenha',
      descarte: 'Descarte',
      imatura: 'Útero Infantil (Novilha Imatura)',
    };

    const res = isEnteringLot
      ? await createAndAddAnimalToLot(selectedLotId, {
          farm_id: farmId,
          property_id: matchedProp?.id,
          tag_number: cleanTag,
          rfid_number: cleanRfid,
          breed_id: quickAnimal.breed_id || undefined,
          category_id: quickAnimal.category_id || undefined,
          reproductive_status: 'vazia',
          notes: cleanNotes,
        })
      : await createAnimal({
          farm_id: farmId,
          property_id: matchedProp?.id,
          tag_number: cleanTag,
          rfid_number: cleanRfid,
          breed_id: quickAnimal.breed_id || undefined,
          category_id: quickAnimal.category_id || undefined,
          reproductive_status: diagnosis,
          status: 'active',
          notes: cleanNotes,
        });

    setSubmittingAdd(false);

    if (res.success) {
      setAddModalError(null);
      const successMsg = isEnteringLot
        ? `Matriz Brinco ${cleanTag} (Vazia) cadastrada e adicionada ao lote!`
        : `Matriz Brinco ${cleanTag} (${diagnosisLabels[diagnosis] || diagnosis}) salva no Cadastro de Rebanho (não inserida no lote).`;
      setAddModalSuccess(successMsg);
      showToast(successMsg);
      setQuickAnimal((prev) => ({
        ...prev,
        tag_number: '',
        rfid_number: '',
        reproductive_status: 'vazia',
        notes: '',
      }));
      setTimeout(() => quickTagInputRef.current?.focus(), 50);
      if (isEnteringLot) {
        await Promise.all([handleSelectLot(selectedLotId), loadLots()]);
      }
    } else {
      const errMsg = res.error || 'Erro ao cadastrar matriz.';
      setAddModalError(errMsg);
      showToast(errMsg, 'error');
    }
  };

  const handleRemoveAnimal = async (lotAnimalId: string, tagNumber: string) => {
    if (!confirm(`Deseja realmente remover a matriz Brinco ${tagNumber} deste lote?`)) return;
    setDeletingAnimalId(lotAnimalId);
    const ok = await removeAnimalFromLot(lotAnimalId);
    setDeletingAnimalId(null);

    if (ok && selectedLotId) {
      showToast(`Matriz ${tagNumber} removida do lote.`);
      await Promise.all([handleSelectLot(selectedLotId), loadLots()]);
    } else {
      showToast('Erro ao remover matriz do lote.', 'error');
    }
  };

  const filteredLots = useMemo(() => {
    return lots
      .filter((l) => {
        // Isolamento estrito por fazenda
        if (activeFarmId && l.farm_id && l.farm_id !== activeFarmId) return false;
        // Separação entre Estação Ativa e Histórico
        if (seasonFilterMode === 'active' && activeSeasonId && l.season_id && l.season_id !== activeSeasonId) {
          return false;
        }
        return (
          l.code.toLowerCase().includes(searchTerm.toLowerCase()) ||
          (l.property_name ?? '').toLowerCase().includes(searchTerm.toLowerCase()) ||
          (l.protocol_name ?? '').toLowerCase().includes(searchTerm.toLowerCase())
        );
      })
      .sort((a, b) => compareLotCodes(a.code, b.code, sortOrder));
  }, [lots, activeFarmId, activeSeasonId, seasonFilterMode, searchTerm, sortOrder]);

  const selectedLot = lots.find((l) => l.id === selectedLotId);

  // Matrizes vazias e prenhas do lote selecionado
  const vaziaAnimalsInSelectedLot = useMemo(
    () => lotAnimals.filter((la) => la.pregnancy_status === 'vazia'),
    [lotAnimals]
  );
  const pregnantAnimalsInSelectedLot = useMemo(
    () => lotAnimals.filter((la) => la.pregnancy_status === 'prenha'),
    [lotAnimals]
  );

  // Modal de Ressincronização (2ª IATF para Vazias com 1 clique)
  const [showResyncModal, setShowResyncModal] = useState(false);
  const [resyncLotCode, setResyncLotCode] = useState('');
  const [resyncProtocolId, setResyncProtocolId] = useState('');
  const [resyncStartDate, setResyncStartDate] = useState('');
  const [resyncResponsibleName, setResyncResponsibleName] = useState('');
  const [resyncNotes, setResyncNotes] = useState('');
  const [resyncSelectedAnimalIds, setResyncSelectedAnimalIds] = useState<string[]>([]);
  const [resyncSaving, setResyncSaving] = useState(false);

  const handleOpenResyncModal = () => {
    if (!selectedLot) return;
    const vazias = lotAnimals.filter((la) => la.pregnancy_status === 'vazia');
    if (vazias.length === 0) {
      showToast('Não há matrizes diagnosticadas como "Vazia" neste lote para ressincronizar.', 'error');
      return;
    }
    const baseCode = (selectedLot.code || 'LOTE').trim();
    const suggestedCode = baseCode.toUpperCase().includes('2ª IA') || baseCode.toUpperCase().includes('RESSINC')
      ? `${baseCode} - R2`
      : `${baseCode} - 2ª IA`;

    setResyncLotCode(suggestedCode);
    const currProto = protocols.find(
      (p) => p.id === selectedLot.protocol_id || p.name.trim().toLowerCase() === (selectedLot.protocol_name || '').trim().toLowerCase()
    );
    setResyncProtocolId(currProto?.id || protocols[0]?.id || '');
    setResyncStartDate(getTodayDateString());
    setResyncResponsibleName(selectedLot.responsible_name || 'MV. DR. SAMOEL DUARTE');
    setResyncNotes(`Ressincronização (2ª IATF) originada do lote "${selectedLot.code}". Matrizes prenhas mantidas no lote de origem.`);
    setResyncSelectedAnimalIds(vazias.map((la) => la.animal_id));
    setShowResyncModal(true);
  };

  const handleExecuteResync = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedLot || !resyncLotCode.trim() || !resyncProtocolId || !resyncStartDate) return;
    if (resyncSelectedAnimalIds.length === 0) {
      showToast('Selecione ao menos 1 matriz vazia para ressincronizar.', 'error');
      return;
    }

    setResyncSaving(true);
    try {
      const prop =
        properties.find(
          (p) =>
            p.farm_id === selectedLot.farm_id &&
            p.name.trim().toLowerCase() === (selectedLot.property_name || '').trim().toLowerCase()
        ) ||
        properties.find((p) => p.farm_id === selectedLot.farm_id) ||
        properties[0];
      const propertyId = prop?.id || '';

      const res = await createResyncLot({
        parentLotId: selectedLot.id,
        code: resyncLotCode.trim(),
        property_id: propertyId,
        protocol_id: resyncProtocolId,
        start_date: resyncStartDate,
        responsible_name: resyncResponsibleName,
        season_id: selectedLot.season_id || activeSeasonId || undefined,
        notes: resyncNotes.trim() || undefined,
        animalIds: resyncSelectedAnimalIds,
      });

      if (!res.success || !res.lotId) {
        showToast(res.error || 'Erro ao criar lote de ressincronização.', 'error');
        setResyncSaving(false);
        return;
      }

      if (res.error) {
        showToast(`Lote "${resyncLotCode}" criado parcialmente: ${res.count ?? 0} incluída(s). ${res.error}`, 'error');
      } else {
        showToast(
          `Lote "${resyncLotCode}" criado com sucesso! ${res.count ?? resyncSelectedAnimalIds.length} matrizes vazias iniciaram a 2ª IATF. As ${pregnantAnimalsInSelectedLot.length} prenhas permanecem 100% blindadas no lote ${selectedLot.code}.`
        );
      }
      setShowResyncModal(false);
      await loadLots(true);
      await handleSelectLot(res.lotId);
    } catch (err) {
      console.error('Erro ao executar ressincronização:', err);
      showToast('Ocorreu uma falha ao criar a ressincronização.', 'error');
    } finally {
      setResyncSaving(false);
    }
  };

  // Filtrar matrizes dentro da Ficha do Lote pelo campo de pesquisa
  const filteredLotAnimals = useMemo(() => {
    if (!lotAnimalSearch.trim()) return lotAnimals;
    const q = lotAnimalSearch.trim().toLowerCase();
    return lotAnimals.filter((la) => {
      const tag = (la.animals?.tag_number || '').toLowerCase();
      const cat = (la.animals?.animal_categories?.name || '').toLowerCase();
      const breed = (la.animals?.breeds?.name || '').toLowerCase();
      const bull = (la.bulls?.name || '').toLowerCase();
      const inseminator = (la.inseminator_name || '').toLowerCase();
      const status = (la.pregnancy_status || '').toLowerCase();
      return (
        tag.includes(q) ||
        cat.includes(q) ||
        breed.includes(q) ||
        bull.includes(q) ||
        inseminator.includes(q) ||
        status.includes(q)
      );
    });
  }, [lotAnimals, lotAnimalSearch]);

  const selectedLotProgress = useMemo(() => {
    if (!selectedLot) return null;
    return computeLotProgress(selectedLot, managementEvents, protocols);
  }, [selectedLot, managementEvents, protocols]);

  const selectedLotStepCodes = useMemo(() => {
    if (!selectedLotProgress || selectedLotProgress.steps.length === 0) {
      return ['D0', 'D9', 'IA', 'DG'];
    }
    return selectedLotProgress.steps.map((s) => s.code.toUpperCase());
  }, [selectedLotProgress]);

  const activePhaseCode = useMemo(() => {
    if (focusedStepCode && selectedLotStepCodes.includes(focusedStepCode.toUpperCase())) {
      return focusedStepCode.toUpperCase();
    }
    if (selectedLotProgress && selectedLotProgress.steps.length > 0) {
      const todayStep = selectedLotProgress.steps.find((s) => s.isToday);
      if (todayStep) return todayStep.code.toUpperCase();

      const firstIncomplete = selectedLotStepCodes.find(
        (code) => lotAnimals.length > 0 && lotAnimals.some((la) => !stepChecks[la.animal_id]?.[code])
      );
      if (firstIncomplete) return firstIncomplete;
    }
    return selectedLotStepCodes[0] || 'D0';
  }, [focusedStepCode, selectedLotStepCodes, selectedLotProgress, lotAnimals, stepChecks]);

  const activePhaseStats = useMemo(() => {
    const total = lotAnimals.length;
    const done = lotAnimals.filter((la) => Boolean(stepChecks[la.animal_id]?.[activePhaseCode])).length;
    const pending = Math.max(0, total - done);
    const percent = total > 0 ? Math.round((done / total) * 100) : 0;
    return { total, done, pending, percent };
  }, [lotAnimals, stepChecks, activePhaseCode]);

  const displayedLotAnimals = useMemo(() => {
    let list = filteredLotAnimals;
    if (phaseStatusFilter === 'done') {
      list = list.filter((la) => Boolean(stepChecks[la.animal_id]?.[activePhaseCode]));
    } else if (phaseStatusFilter === 'pending') {
      list = list.filter((la) => !stepChecks[la.animal_id]?.[activePhaseCode]);
    }
    if (pendingFirstSort) {
      list = list.slice().sort((a, b) => {
        const aDone = Boolean(stepChecks[a.animal_id]?.[activePhaseCode]) ? 1 : 0;
        const bDone = Boolean(stepChecks[b.animal_id]?.[activePhaseCode]) ? 1 : 0;
        return aDone - bDone;
      });
    }
    return list;
  }, [filteredLotAnimals, phaseStatusFilter, pendingFirstSort, stepChecks, activePhaseCode]);

  // Prévia de etapas e validação de segurança para o modal de alteração de protocolo
  const completedStepCodesForEditingLot = useMemo(() => {
    if (!editingProtocolLot) return new Set<string>();
    return new Set(
      managementEvents
        .filter(
          (e) =>
            e.lot_id === editingProtocolLot.id &&
            (e.status === 'concluido' || e.status === 'realizado')
        )
        .map((e) => (e.step_code || '').toUpperCase())
    );
  }, [editingProtocolLot, managementEvents]);

  const hasCompletedD0 = completedStepCodesForEditingLot.has('D0');

  const hasCompletedManagements = useMemo(() => {
    return ['IA', 'DG', 'DG1', 'DG2'].some((code) =>
      completedStepCodesForEditingLot.has(code)
    );
  }, [completedStepCodesForEditingLot]);

  const previewSteps = useMemo(() => {
    if (!editStartDate || customEditSteps.length === 0) return [];
    return customEditSteps.map((s, idx) => {
      const upper = (s.code || '').toUpperCase();
      const isCompleted =
        completedStepCodesForEditingLot.has(upper) ||
        ((upper === 'D8' || upper === 'D9') &&
          (completedStepCodesForEditingLot.has('D8') || completedStepCodesForEditingLot.has('D9')));
      return {
        index: idx,
        code: s.code,
        name: s.name,
        day_offset: s.day_offset,
        date: addDaysToDateString(editStartDate, s.day_offset),
        isCompleted,
      };
    });
  }, [customEditSteps, editStartDate, completedStepCodesForEditingLot]);

  return (
    <div className="space-y-6">
      {/* Toast Notification */}
      {toast && (
        <div
          className={`fixed bottom-6 right-6 z-9999 px-4 py-3 rounded-xl border shadow-2xl flex items-center gap-2 text-sm transition-all duration-300 ${
            toast.type === 'success'
              ? 'bg-emerald-950/90 text-emerald-300 border-emerald-500/40 glow-emerald'
              : 'bg-rose-950/90 text-rose-300 border-rose-500/40'
          }`}
        >
          {toast.type === 'success' ? (
            <CheckCircle2 className="w-5 h-5 text-emerald-400" />
          ) : (
            <AlertCircle className="w-5 h-5 text-rose-400" />
          )}
          <span>{toast.text}</span>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-slate-900/80 p-6 rounded-2xl border border-slate-800">
        <div>
          <h1 className="text-2xl font-bold text-white flex items-center gap-2">
            <Layers className="w-6 h-6 text-emerald-400" />
            Gestão de Lotes de IATF
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            {loading ? 'Carregando...' : `${filteredLots.length} lotes da ${activeFarm?.name || 'fazenda ativa'} ${seasonFilterMode === 'active' ? `na estação ${activeSeason?.name || 'ativa'}` : '(todas as estações / histórico)'}`}
          </p>
          <div className="flex items-center gap-1.5 mt-2">
            <button
              type="button"
              onClick={() => setSeasonFilterMode('active')}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer ${
                seasonFilterMode === 'active'
                  ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                  : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-white'
              }`}
            >
              Estação Ativa ({activeSeason?.name || 'Vigente'})
            </button>
            <button
              type="button"
              onClick={() => setSeasonFilterMode('history')}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer ${
                seasonFilterMode === 'history'
                  ? 'bg-sky-500/20 text-sky-300 border-sky-500/40'
                  : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-white'
              }`}
            >
              Histórico / Todas as Estações
            </button>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Buscar lote, retiro..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="bg-slate-950 border border-slate-800 text-slate-200 text-xs sm:text-sm pl-9 pr-4 py-2 rounded-xl focus:outline-none focus:border-emerald-500 transition-all w-40 sm:w-56"
            />
          </div>
          <button
            type="button"
            onClick={() => setSortOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'))}
            title={
              sortOrder === 'asc'
                ? 'Lotes alinhados por número em ordem crescente (Lote 1, Lote 2, Lote 3...). Clique para alternar para decrescente.'
                : 'Lotes alinhados por número em ordem decrescente. Clique para alternar para crescente.'
            }
            className="bg-slate-950 border border-slate-800 hover:border-emerald-500/50 text-slate-200 px-3 py-2 rounded-xl text-xs sm:text-sm transition-all flex items-center gap-1.5 cursor-pointer shadow-sm shrink-0"
          >
            {sortOrder === 'asc' ? (
              <>
                <ArrowDownAZ className="w-4 h-4 text-emerald-400 shrink-0" />
                <span className="font-semibold text-xs text-emerald-400">Nº Crescente</span>
              </>
            ) : (
              <>
                <ArrowUpAZ className="w-4 h-4 text-amber-400 shrink-0" />
                <span className="font-semibold text-xs text-amber-400">Nº Decrescente</span>
              </>
            )}
          </button>
          <button
            onClick={handleOpenNewLotModal}
            className="bg-emerald-600 hover:bg-emerald-500 text-slate-950 font-bold px-4 py-2 rounded-xl text-xs sm:text-sm transition-all flex items-center gap-1.5 shadow-md glow-emerald cursor-pointer"
          >
            <Plus className="w-4 h-4" /> Novo Lote
          </button>
        </div>
      </div>

      {/* Loading */}
      {loading ? (
        <div className="flex items-center justify-center py-16 text-slate-400 gap-3">
          <RefreshCw className="w-5 h-5 animate-spin text-emerald-400" />
          Carregando lotes do Supabase...
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {filteredLots.map((lot) => {
            const statusInfo = STATUS_LABELS[lot.status] ?? STATUS_LABELS['planejado'];
            const progress = computeLotProgress(lot, managementEvents, protocols);
            return (
              <div
                key={lot.id}
                onClick={() => handleSelectLot(lot.id)}
                className="glass-card p-5 rounded-2xl border border-slate-800 hover:border-emerald-500/40 transition-all cursor-pointer group space-y-4 relative overflow-hidden"
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center space-x-2">
                    {editingLotId === lot.id ? (
                      <div
                        className="flex items-center gap-1.5"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          type="text"
                          value={editingLotCode}
                          onChange={(e) => setEditingLotCode(e.target.value)}
                          onBlur={() => handleSaveLotCode(lot.id, lot.code)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              handleSaveLotCode(lot.id, lot.code);
                            } else if (e.key === 'Escape') {
                              e.preventDefault();
                              isCancellingRef.current = true;
                              setEditingLotId(null);
                            }
                          }}
                          disabled={savingLotId === lot.id}
                          autoFocus
                          className="bg-slate-950 border-2 border-emerald-500 text-white font-extrabold text-base sm:text-lg px-2.5 py-0.5 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/40 w-40 sm:w-52 transition-all shadow-lg"
                          placeholder="Nome do lote..."
                        />
                        {savingLotId === lot.id && (
                          <RefreshCw className="w-4 h-4 animate-spin text-emerald-400 shrink-0" />
                        )}
                      </div>
                    ) : (
                      <div
                        onClick={(e) => handleStartEditLot(e, lot.id, lot.code)}
                        className="group/title flex items-center gap-1.5 cursor-pointer hover:bg-slate-800/70 px-1.5 py-0.5 -ml-1.5 rounded-lg transition-colors"
                        title="Clique para editar o nome do lote"
                      >
                        <span className="font-extrabold text-lg text-white group-hover/title:text-emerald-400 transition-colors">
                          {lot.code}
                        </span>
                        <Pencil className="w-3.5 h-3.5 text-slate-500 opacity-60 group-hover/title:opacity-100 group-hover/title:text-emerald-400 transition-all shrink-0" />
                      </div>
                    )}
                    <span className="text-xs px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono">
                      {lot.property_name ?? lot.farm_name}
                    </span>
                    {lot.season_name && (
                      <span className="text-[10px] px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 font-medium">
                        {lot.season_name}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className={`text-xs font-semibold border px-2.5 py-1 rounded-lg flex items-center gap-1 ${statusInfo.color}`}>
                      {lot.pregnancy_rate !== null ? (
                        <><CheckCircle2 className="w-3 h-3" /> {formatPregnancyRate(lot.pregnancies, lot.diagnosed_qty ?? (lot.pregnancies + lot.empty_count))}</>
                      ) : (
                        <><Clock className="w-3 h-3" /> {statusInfo.label}</>
                      )}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setLotToDelete(lot);
                      }}
                      title="Excluir Lote"
                      className="p-1.5 text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 rounded-lg transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <div className="text-xs text-slate-400 space-y-1">
                  <div className="flex items-center justify-between">
                    <p><strong className="text-slate-300">Protocolo:</strong> {lot.protocol_name}</p>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleOpenEditProtocol(lot);
                      }}
                      title="Alterar Protocolo Hormonal e Datas"
                      className="text-[11px] font-semibold text-emerald-400 hover:text-emerald-300 flex items-center gap-1 hover:underline cursor-pointer transition-colors"
                    >
                      <Pencil className="w-3 h-3" /> Alterar
                    </button>
                  </div>
                  <p>
                    <strong className="text-slate-300">D0:</strong> {formatDateBR(lot.start_date)}
                    {lot.ia_planned_date && <> • <strong className="text-slate-300">IA:</strong> {formatDateBR(lot.ia_planned_date)}</>}
                    {lot.dg_planned_date && <> • <strong className="text-slate-300">DG:</strong> {formatDateBR(lot.dg_planned_date)}</>}
                  </p>
                  <p><strong className="text-slate-300">Responsável:</strong> {lot.responsible_name}</p>
                </div>

                {/* Campo de Observação do Lote */}
                {editingNotesLotId === lot.id ? (
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="bg-slate-950 p-2.5 rounded-xl border border-emerald-500/60 shadow-lg space-y-2"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold text-emerald-400 flex items-center gap-1.5">
                        <FileText className="w-3.5 h-3.5" /> Observação do Lote
                      </span>
                      {savingNotesLotId === lot.id && (
                        <RefreshCw className="w-3 h-3 animate-spin text-emerald-400" />
                      )}
                    </div>
                    <textarea
                      autoFocus
                      rows={2}
                      value={editingNotesValue}
                      onChange={(e) => setEditingNotesValue(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                          handleSaveNotes(lot.id);
                        } else if (e.key === 'Escape') {
                          handleCancelEditNotes();
                        }
                      }}
                      placeholder="Ex: Vacas paridas mês 08, pasto canto, observações de manejo..."
                      className="w-full bg-slate-900 border border-slate-700 text-white text-xs p-2 rounded-lg focus:outline-none focus:border-emerald-500 resize-none"
                    />
                    <div className="flex items-center justify-between text-[10px] text-slate-500">
                      <span>Ctrl+Enter para salvar</span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={(e) => handleCancelEditNotes(e)}
                          className="px-2 py-0.5 text-slate-400 hover:text-white rounded hover:bg-slate-800 transition-colors cursor-pointer"
                        >
                          Cancelar
                        </button>
                        <button
                          type="button"
                          disabled={savingNotesLotId === lot.id}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleSaveNotes(lot.id);
                          }}
                          className="px-2.5 py-1 font-bold bg-emerald-500 hover:bg-emerald-400 text-slate-950 rounded-lg flex items-center gap-1 transition-all cursor-pointer shadow-xs disabled:opacity-50"
                        >
                          <Check className="w-3 h-3 stroke-3" /> Salvar
                        </button>
                      </div>
                    </div>
                  </div>
                ) : lot.notes ? (
                  <div
                    onClick={(e) => handleStartEditNotes(e, lot.id, lot.notes)}
                    className="group/notes flex items-start gap-2 p-2 rounded-xl bg-slate-900/60 hover:bg-slate-900 border border-slate-800/80 hover:border-emerald-500/30 transition-all cursor-pointer text-xs"
                    title="Clique para editar a observação"
                  >
                    <FileText className="w-3.5 h-3.5 text-amber-400/90 shrink-0 mt-0.5" />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-[10px] uppercase font-bold text-slate-400 tracking-wider">Observação:</span>
                        <Pencil className="w-3 h-3 text-slate-500 opacity-0 group-hover/notes:opacity-100 group-hover/notes:text-emerald-400 transition-opacity shrink-0" />
                      </div>
                      <p className="text-slate-200 text-xs mt-0.5 whitespace-pre-wrap wrap-break-word leading-relaxed">
                        {lot.notes}
                      </p>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={(e) => handleStartEditNotes(e, lot.id, '')}
                    className="flex items-center gap-1.5 text-slate-500 hover:text-emerald-400 text-xs px-2 py-1 -ml-1 rounded-lg hover:bg-slate-800/50 transition-all cursor-pointer w-fit group/btn"
                    title="Adicionar uma observação para este lote"
                  >
                    <FileText className="w-3 h-3 text-slate-500 group-hover/btn:text-emerald-400 transition-colors" />
                    <span>+ Adicionar observação</span>
                  </button>
                )}

                {/* Mini Barra de Progresso / Stepper dos Manejos (Opção C) */}
                {progress.steps.length > 0 && (
                  <div className="bg-slate-900/90 rounded-xl p-3 border border-slate-800/80 space-y-2.5">
                    {/* Header: Título e Manejo Atual - Toque rápido para Agenda */}
                    <div
                      onClick={(e) => {
                        e.stopPropagation();
                        const targetDate = progress.currentStepDate || lot.start_date;
                        router.push(`/agenda?date=${targetDate}&lot=${encodeURIComponent(lot.code)}`);
                      }}
                      className="flex items-center justify-between gap-2 text-xs p-1.5 -m-1 rounded-xl hover:bg-slate-800/80 active:bg-slate-800 transition-all cursor-pointer group/header touch-manipulation"
                      title="Toque para abrir este manejo na Agenda de Campo"
                    >
                      <span className="text-slate-400 group-hover/header:text-emerald-400 font-medium flex items-center gap-1.5 shrink-0 transition-colors">
                        <Syringe className="w-3.5 h-3.5 text-emerald-400" />
                        Manejo Atual:
                      </span>
                      <div className="flex items-center gap-1.5 overflow-hidden">
                        <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-lg border truncate max-w-42.5 sm:max-w-none flex items-center gap-1.5 ${progress.badgeStyle}`}>
                          {progress.isToday && (
                            <span className="relative flex h-2 w-2">
                              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-75"></span>
                              <span className="relative inline-flex rounded-full h-2 w-2 bg-amber-500"></span>
                            </span>
                          )}
                          {progress.badgeText}
                        </span>
                        <span className="text-[10px] text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-1.5 py-0.5 rounded flex items-center gap-0.5 shrink-0 group-hover/header:bg-emerald-500/25">
                          <Calendar className="w-3 h-3" />
                          <ArrowRight className="w-2.5 h-2.5" />
                        </span>
                      </div>
                    </div>

                    {/* Stepper Visual com botões touch */}
                    <div className="pt-1.5 pb-0.5 px-1">
                      <div className="flex items-center justify-between relative">
                        {progress.steps.map((step, idx) => {
                          const isCompleted = step.status === 'completed';
                          const isCurrentToday = step.status === 'today';

                          return (
                            <div key={step.code + idx} className="flex-1 flex items-center last:flex-none">
                              {/* Step Node Button */}
                              <div className="flex flex-col items-center group/step relative">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    const validSteps = ['D0', 'D7', 'D8', 'D9', 'IA', 'DG'] as const;
                                    const upper = step.code.toUpperCase();
                                    const targetStep = validSteps.find((s) => s === upper) || 'D9';
                                    void handleOpenLotBatchStep(lot.id, targetStep);
                                  }}
                                  className={`w-7 h-7 rounded-full flex items-center justify-center text-[10px] font-extrabold transition-all duration-300 touch-manipulation cursor-pointer ${
                                    isCurrentToday
                                      ? 'bg-amber-400 text-slate-950 ring-4 ring-amber-400/25 shadow-lg shadow-amber-400/30 scale-110 hover:brightness-110'
                                      : isCompleted
                                      ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/50 hover:bg-emerald-500/30'
                                      : 'bg-slate-800 text-slate-400 border border-slate-700/80 hover:border-slate-600'
                                  }`}
                                  title={`Abrir Manejo Coletivo (${step.code}) deste lote`}
                                >
                                  {isCompleted ? (
                                    <Check className="w-3.5 h-3.5 stroke-3" />
                                  ) : (
                                    step.code
                                  )}
                                </button>

                                {/* Step Code / Date */}
                                <div className="text-center mt-1">
                                  <span className={`block text-[9px] font-mono leading-none ${
                                    isCurrentToday
                                      ? 'text-amber-300 font-bold'
                                      : isCompleted
                                      ? 'text-emerald-400/90'
                                      : 'text-slate-400'
                                  }`}>
                                    {step.formattedDate}
                                  </span>
                                </div>
                              </div>

                              {/* Connecting Line */}
                              {idx < progress.steps.length - 1 && (
                                <div className="flex-1 mx-1.5 h-0.5 relative -mt-3.5">
                                  <div className="w-full h-full bg-slate-800 rounded-full" />
                                  <div
                                    className={`absolute top-0 left-0 h-full rounded-full transition-all duration-300 ${
                                      isCompleted
                                        ? 'bg-emerald-500 w-full'
                                        : isCurrentToday
                                        ? 'bg-linear-to-r from-amber-400 to-slate-800 w-1/2'
                                        : 'w-0'
                                    }`}
                                  />
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}

                <div className="pt-2 border-t border-slate-800 grid grid-cols-3 sm:grid-cols-5 gap-1.5 text-center text-xs">
                  <div className="bg-slate-900/80 p-2 rounded-lg border border-slate-800">
                    <span className="text-slate-500 text-[10px] block">MATRIZES</span>
                    <span className="font-bold text-slate-200">{lot.worked_qty}</span>
                  </div>
                  <div className="bg-slate-900/80 p-2 rounded-lg border border-slate-800">
                    <span className="text-slate-500 text-[10px] block">INSEMINADAS</span>
                    <span className="font-bold text-sky-400">{lot.inseminated_qty}</span>
                  </div>
                  <div className="bg-slate-900/80 p-2 rounded-lg border border-slate-800">
                    <span className="text-slate-500 text-[10px] block">PRENHAS</span>
                    <span className="font-bold text-emerald-400">{lot.pregnancies}</span>
                  </div>
                  <div className="bg-slate-900/80 p-2 rounded-lg border border-slate-800">
                    <span className="text-slate-500 text-[10px] block">VAZIAS</span>
                    <span className="font-bold text-slate-400">{lot.empty_count}</span>
                  </div>
                  <div className="bg-slate-900/80 p-2 rounded-lg border border-slate-800 col-span-2 sm:col-span-1">
                    <span className="text-slate-500 text-[10px] block">TAXA PRENHEZ</span>
                    <span className="font-bold text-emerald-400">
                      {formatPregnancyRate(lot.pregnancies, lot.diagnosed_qty ?? (lot.pregnancies + lot.empty_count))}
                    </span>
                  </div>
                </div>

                {/* Progress Bar */}
                {lot.inseminated_qty > 0 && (
                  <div className="w-full bg-slate-800 h-1.5 rounded-full overflow-hidden">
                    <div
                      className="bg-linear-to-r from-emerald-500 to-teal-400 h-full rounded-full transition-all duration-500"
                      style={{ width: `${lot.pregnancy_rate ?? 0}%` }}
                    />
                  </div>
                )}

                {/* Ações rápidas do card: Abrir Lote, Manejo Coletivo e DG explícito */}
                <div className="pt-2 border-t border-slate-800/80 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleSelectLot(lot.id);
                    }}
                    className="flex-1 min-w-24 px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[11px] font-bold transition-colors cursor-pointer"
                  >
                    Abrir Lote
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      const validSteps = ['D0', 'D7', 'D8', 'D9', 'IA', 'DG'] as const;
                      const currentUpper = (progress.steps.find((s) => s.status !== 'completed')?.code || 'D9').toUpperCase();
                      const targetStep = validSteps.find((s) => s === currentUpper) || 'D9';
                      void handleOpenLotBatchStep(lot.id, targetStep);
                    }}
                    className="flex-1 min-w-28 px-2.5 py-1.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/30 text-[11px] font-bold transition-colors cursor-pointer"
                  >
                    Manejo Coletivo
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleOpenLotBatchStep(lot.id, 'DG');
                    }}
                    className="flex-1 min-w-24 px-2.5 py-1.5 rounded-xl bg-purple-500/15 hover:bg-purple-500/25 text-purple-300 border border-purple-500/30 text-[11px] font-bold transition-colors cursor-pointer"
                  >
                    Registrar DG
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* ===== Lot Detail Modal ===== */}
      {selectedLot && (
        <div className="fixed inset-0 z-40 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="glass-card w-full max-w-4xl max-h-[90vh] rounded-2xl border border-slate-700 bg-slate-900 p-6 overflow-y-auto space-y-6">
            <div className="flex items-center justify-between border-b border-slate-800 pb-4">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <Layers className="w-5 h-5 text-emerald-400 shrink-0" />
                  <span className="text-xl font-bold text-white">Ficha do Lote:</span>
                  {editingLotId === selectedLot.id ? (
                    <div
                      className="flex items-center gap-1.5"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <input
                        type="text"
                        value={editingLotCode}
                        onChange={(e) => setEditingLotCode(e.target.value)}
                        onBlur={() => handleSaveLotCode(selectedLot.id, selectedLot.code)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleSaveLotCode(selectedLot.id, selectedLot.code);
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            isCancellingRef.current = true;
                            setEditingLotId(null);
                          }
                        }}
                        disabled={savingLotId === selectedLot.id}
                        autoFocus
                        className="bg-slate-950 border-2 border-emerald-500 text-white font-extrabold text-lg px-2.5 py-0.5 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/40 w-48 sm:w-60 transition-all shadow-lg"
                        placeholder="Nome do lote..."
                      />
                      {savingLotId === selectedLot.id && (
                        <RefreshCw className="w-4 h-4 animate-spin text-emerald-400 shrink-0" />
                      )}
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={(e) => handleStartEditLot(e, selectedLot.id, selectedLot.code)}
                      className="group/modal-title flex items-center gap-1.5 hover:bg-slate-800/80 px-2 py-0.5 -ml-1 rounded-lg transition-colors cursor-pointer text-left"
                      title="Clique para editar o nome do lote"
                    >
                      <span className="text-xl font-bold text-white group-hover/modal-title:text-emerald-400 transition-colors">
                        {selectedLot.code}
                      </span>
                      <Pencil className="w-4 h-4 text-slate-500 group-hover/modal-title:text-emerald-400 transition-colors shrink-0" />
                    </button>
                  )}
                  {selectedLot.property_name && (
                    <span className="text-sm font-normal text-slate-400">({selectedLot.property_name})</span>
                  )}
                </div>
                <div className="flex items-center gap-2 mt-1 flex-wrap text-xs text-slate-400">
                  <span>
                    Protocolo: <strong className="text-slate-200">{selectedLot.protocol_name}</strong>
                  </span>
                  <button
                    type="button"
                    onClick={() => handleOpenEditProtocol(selectedLot)}
                    className="px-2 py-0.5 rounded-lg bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 text-[11px] font-bold flex items-center gap-1 transition-all cursor-pointer shadow-xs"
                    title="Alterar o protocolo hormonal deste lote"
                  >
                    <Pencil className="w-2.5 h-2.5" /> Alterar Protocolo
                  </button>
                  <span>•</span>
                  <span>
                    <strong className="text-slate-300">D0:</strong> {formatDateBR(selectedLot.start_date)}
                    {selectedLot.ia_planned_date && <> • <strong className="text-slate-300">IA:</strong> {formatDateBR(selectedLot.ia_planned_date)}</>}
                    {selectedLot.dg_planned_date && <> • <strong className="text-slate-300">DG:</strong> {formatDateBR(selectedLot.dg_planned_date)}</>}
                  </span>
                  <span>•</span>
                  <span>
                    Responsável: <strong className="text-slate-200">{selectedLot.responsible_name}</strong>
                  </span>
                </div>
                {selectedLot.notes && (
                  <p className="text-xs text-slate-300 mt-1 flex items-start gap-1.5 bg-slate-950/60 p-2 rounded-lg border border-slate-800">
                    <FileText className="w-3.5 h-3.5 text-amber-400/90 shrink-0 mt-0.5" />
                    <span className="whitespace-pre-wrap wrap-break-word"><strong className="text-slate-400">Obs:</strong> {selectedLot.notes}</span>
                  </p>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setLotToDelete(selectedLot)}
                  className="px-3 py-1.5 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 hover:border-rose-500/50 text-rose-400 text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer"
                  title="Excluir este lote"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Excluir Lote</span>
                </button>
                <button
                  onClick={() => setSelectedLotId(null)}
                  className="p-1.5 rounded-lg bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Metrics */}
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-center text-xs">
              {[
                { label: 'MATRIZES NO LOTE', value: selectedLot.worked_qty, color: 'text-white' },
                { label: 'INSEMINADAS', value: selectedLot.inseminated_qty, color: 'text-sky-400' },
                { label: 'PRENHAS', value: selectedLot.pregnancies, color: 'text-emerald-400' },
                { label: 'VAZIAS', value: selectedLot.empty_count, color: 'text-slate-400' },
                { label: 'TAXA PRENHEZ', value: formatPregnancyRate(selectedLot.pregnancies, selectedLot.diagnosed_qty ?? (selectedLot.pregnancies + selectedLot.empty_count)), color: 'text-emerald-400' },
              ].map((m) => (
                <div key={m.label} className="bg-slate-950 p-3 rounded-xl border border-slate-800">
                  <span className="text-slate-400 block text-[10px]">{m.label}</span>
                  <span className={`text-lg font-bold ${m.color}`}>{m.value}</span>
                </div>
              ))}
            </div>

            {/* Timeline dos Manejos / Stepper no Modal */}
            {(() => {
              const modalProgress = computeLotProgress(selectedLot, managementEvents, protocols);
              if (modalProgress.steps.length === 0) return null;
              return (
                <div className="bg-slate-950 p-4 rounded-xl border border-slate-800 space-y-3">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="text-slate-300 font-semibold flex items-center gap-2">
                      <Syringe className="w-4 h-4 text-emerald-400" />
                      Cronograma e Manejo Atual do Lote
                    </span>
                    <span className={`text-xs font-semibold px-2.5 py-1 rounded-lg border flex items-center gap-1.5 ${modalProgress.badgeStyle}`}>
                      {modalProgress.isToday && (
                        <span className="relative flex h-2 w-2">
                          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-75"></span>
                          <span className="relative inline-flex rounded-full h-2 w-2 bg-amber-500"></span>
                        </span>
                      )}
                      {modalProgress.badgeText}
                    </span>
                  </div>

                  <div className="pt-2 pb-1 px-2">
                    <div className="flex items-center justify-between relative">
                      {modalProgress.steps.map((step, idx) => {
                        const isCompleted = step.status === 'completed';
                        const isCurrentToday = step.status === 'today';

                        return (
                          <div key={step.code + idx} className="flex-1 flex items-center last:flex-none">
                            <div className="flex flex-col items-center group/step relative">
                              <button
                                type="button"
                                onClick={() => {
                                  handleOpenBatchManagement(step.code);
                                }}
                                className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-extrabold transition-all duration-300 cursor-pointer touch-manipulation hover:scale-110 active:scale-95 ${
                                  isCurrentToday
                                    ? 'bg-amber-400 text-slate-950 ring-4 ring-amber-400/30 shadow-lg shadow-amber-400/40 scale-110 animate-pulse'
                                    : isCompleted
                                    ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/50 hover:bg-emerald-500/30'
                                    : 'bg-slate-800 text-slate-400 border border-slate-700 hover:border-slate-500 hover:text-white'
                                }`}
                                title={`⚡ Executar manejo coletivo de ${step.code} (${step.formattedDate}) para todas as matrizes`}
                              >
                                {isCompleted ? (
                                  <Check className="w-4 h-4 stroke-3" />
                                ) : (
                                  step.code
                                )}
                              </button>

                              <div className="text-center mt-1.5 space-y-1">
                                <button
                                  type="button"
                                  onClick={() => handleOpenBatchManagement(step.code)}
                                  className="block text-[11px] font-bold text-slate-200 hover:text-emerald-400 transition-colors cursor-pointer"
                                  title={`⚡ Lançar ${step.code} para o lote`}
                                >
                                  {step.code}
                                </button>
                                <span className="block text-[10px] text-slate-400 font-mono">
                                  {step.formattedDate}
                                </span>
                                {/* Botão Rápido na Etapa: abre o manejo coletivo sem marcar matrizes automaticamente */}
                                <button
                                  type="button"
                                  onClick={() => {
                                    setFocusedStepCode(step.code.toUpperCase());
                                    handleOpenBatchManagement(step.code);
                                  }}
                                  className={`text-[9px] font-black px-1.5 py-0.5 rounded-md border transition-all cursor-pointer inline-flex items-center gap-0.5 ${
                                    isCurrentToday
                                      ? 'bg-amber-400/20 text-amber-300 border-amber-400/40 hover:bg-amber-400/30'
                                      : isCompleted
                                      ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/20 hover:bg-emerald-500/25'
                                      : 'bg-slate-800/80 text-slate-400 border-slate-700 hover:text-slate-200 hover:bg-slate-800'
                                  }`}
                                  title={`Abrir manejo coletivo de ${step.code}`}
                                >
                                  <Sparkles className="w-2.5 h-2.5 text-amber-400" />
                                  Manejar
                                </button>
                              </div>
                            </div>

                            {idx < modalProgress.steps.length - 1 && (
                              <div className="flex-1 mx-2 h-0.5 relative -mt-10">
                                <div className="w-full h-full bg-slate-800 rounded-full" />
                                <div
                                  className={`absolute top-0 left-0 h-full rounded-full transition-all duration-300 ${
                                    isCompleted
                                      ? 'bg-emerald-500 w-full'
                                      : isCurrentToday
                                      ? 'bg-linear-to-r from-amber-400 to-slate-800 w-1/2'
                                      : 'w-0'
                                  }`}
                                />
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Botões de Ação Rápida para o Veterinário em Campo */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                    {vaziaAnimalsInSelectedLot.length > 0 && (
                      <button
                        type="button"
                        onClick={handleOpenResyncModal}
                        className="py-2.5 px-4 rounded-xl bg-linear-to-r from-amber-500 via-orange-500 to-amber-600 hover:brightness-110 active:scale-[0.99] text-slate-950 font-black text-xs sm:text-sm flex items-center justify-center gap-2 shadow-lg shadow-amber-500/25 transition-all cursor-pointer touch-manipulation sm:col-span-2 border border-amber-300/40"
                        title="Criar novo lote da 2ª IATF para as matrizes vazias, mantendo as matrizes prenhas 100% blindadas no lote original"
                      >
                        <Sparkles className="w-4 h-4 stroke-2" />
                        Ressincronizar Vazias ({vaziaAnimalsInSelectedLot.length} matrizes para 2ª IATF)
                        <ArrowRight className="w-4 h-4" />
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        const currentStep = modalProgress.steps.find((s) => s.isToday || s.status === 'upcoming')?.code || 'D9';
                        handleOpenBatchManagement(currentStep);
                      }}
                      className="py-2.5 px-4 rounded-xl bg-linear-to-r from-emerald-500 to-teal-400 hover:brightness-110 active:scale-[0.99] text-slate-950 font-black text-xs sm:text-sm flex items-center justify-center gap-2 shadow-lg shadow-emerald-500/20 transition-all cursor-pointer touch-manipulation"
                      title="Abrir formulário coletivo para aplicar ação a todas as matrizes do lote"
                    >
                      <Sparkles className="w-4 h-4 stroke-2" />
                      Manejo Coletivo do Lote (Todas as Matrizes)
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        const targetDate = modalProgress.currentStepDate || selectedLot.start_date;
                        router.push(`/agenda?date=${targetDate}&lot=${encodeURIComponent(selectedLot.code)}`);
                      }}
                      className="py-2.5 px-4 rounded-xl bg-slate-800 hover:bg-slate-700 active:bg-slate-800 text-slate-200 border border-slate-700 font-bold text-xs sm:text-sm flex items-center justify-center gap-2 transition-all cursor-pointer touch-manipulation"
                    >
                      <Calendar className="w-4 h-4 text-emerald-400" />
                      Abrir na Agenda de Campo
                      <ArrowRight className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })()}

            {/* Animal Table with Top Bar, Search & Add Button */}
            <div className="space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-3 flex-wrap">
                  <h3 className="text-sm font-bold text-slate-200 flex items-center gap-2">
                    <Tag className="w-4 h-4 text-emerald-400" />
                    Matrizes do Lote{' '}
                    {loadingAnimals
                      ? '(carregando...)'
                      : lotAnimalSearch.trim()
                      ? `(${filteredLotAnimals.length} de ${lotAnimals.length})`
                      : `(${lotAnimals.length})`}
                  </h3>

                  {/* Campo de Pesquisa de Matriz na Ficha do Lote */}
                  {lotAnimals.length > 0 && (
                    <div className="relative w-48 sm:w-60">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={lotAnimalSearch}
                        onChange={(e) => setLotAnimalSearch(e.target.value)}
                        placeholder="Pesquisar brinco..."
                        className="w-full bg-slate-950 border border-slate-700/80 rounded-xl pl-8 pr-7 py-1 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-emerald-500 font-sans"
                      />
                      {lotAnimalSearch && (
                        <button
                          type="button"
                          onClick={() => setLotAnimalSearch('')}
                          className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-white rounded transition-colors cursor-pointer"
                          title="Limpar pesquisa"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                  {vaziaAnimalsInSelectedLot.length > 0 && (
                    <button
                      type="button"
                      onClick={handleOpenResyncModal}
                      className="bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-300 font-bold px-3 py-1.5 rounded-xl text-xs transition-all flex items-center justify-center gap-1.5 cursor-pointer shadow-xs"
                      title="Ressincronizar matrizes vazias (2ª IATF)"
                    >
                      <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                      Ressincronizar Vazias ({vaziaAnimalsInSelectedLot.length})
                    </button>
                  )}

                  {lotAnimals.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        handleOpenBatchManagement('D9');
                      }}
                      className="bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 font-bold px-3 py-1.5 rounded-xl text-xs transition-all flex items-center justify-center gap-1.5 cursor-pointer shadow-xs"
                      title="Gerar ação em lote para todas as matrizes"
                    >
                      <Sparkles className="w-3.5 h-3.5 text-emerald-400" />
                      Ação em Lote ({lotAnimals.length})
                    </button>
                  )}

                  <button
                    onClick={openAddModal}
                    className="bg-emerald-600 hover:bg-emerald-500 text-slate-950 font-bold px-3.5 py-1.5 rounded-xl text-xs transition-all flex items-center justify-center gap-1.5 shadow-md glow-emerald cursor-pointer"
                  >
                    <Plus className="w-4 h-4" /> Inserir Mais Animais
                  </button>
                </div>
              </div>

              {/* Barra de Entrada / Marcação Rápida de Matriz no Curral */}
              {(() => {
                const typedTag = quickTagInput.trim().toLowerCase();
                const matchesExisting =
                  typedTag.length > 0 &&
                  lotAnimals.some((la) => (la.animals?.tag_number || '').trim().toLowerCase() === typedTag);

                return (
                  <div className="bg-slate-900/90 border border-slate-800 hover:border-emerald-500/40 rounded-2xl p-3 sm:p-4 shadow-lg transition-all">
                    <form onSubmit={handleQuickChuteAdd} className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="flex-1 flex items-center gap-2">
                        <div className="relative flex-1 max-w-md">
                          <Tag className="w-4 h-4 text-emerald-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                          <input
                            ref={quickInputRef}
                            type="text"
                            value={quickTagInput}
                            onChange={(e) => setQuickTagInput(e.target.value)}
                            placeholder={`Brinco p/ marcar na fase ${activePhaseCode} ou adicionar nova (ENTER)...`}
                            disabled={isAddingQuickTag}
                            className="w-full bg-slate-950 border border-slate-700/80 rounded-xl pl-9 pr-3 py-2 text-xs sm:text-sm text-white placeholder-slate-500 font-mono focus:outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 transition-all"
                          />
                        </div>
                        <button
                          type="submit"
                          disabled={isAddingQuickTag || !quickTagInput.trim()}
                          className={`disabled:opacity-40 font-black px-4 py-2 rounded-xl text-xs sm:text-sm transition-all flex items-center gap-1.5 shadow-md cursor-pointer whitespace-nowrap ${
                            matchesExisting
                              ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 glow-emerald'
                              : 'bg-emerald-600 hover:bg-emerald-500 text-slate-950 glow-emerald'
                          }`}
                          title={
                            matchesExisting
                              ? `Marcar matriz como MANEJADA na fase ${activePhaseCode}`
                              : 'Adicionar matriz ao lote (ou tecle Enter)'
                          }
                        >
                          {isAddingQuickTag ? (
                            <>
                              <RefreshCw className="w-4 h-4 animate-spin" />
                              <span>Processando...</span>
                            </>
                          ) : matchesExisting ? (
                            <>
                              <Check className="w-4 h-4 stroke-3" />
                              <span>Marcar {activePhaseCode}</span>
                            </>
                          ) : (
                            <>
                              <Plus className="w-4 h-4 stroke-3" />
                              <span>Adicionar</span>
                            </>
                          )}
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={() => setQuickAutoD0((prev) => !prev)}
                        className={`px-3 py-1.5 rounded-xl border text-xs font-semibold transition-all cursor-pointer inline-flex items-center gap-1.5 select-none ${
                          quickAutoD0
                            ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                            : 'bg-slate-950 border-slate-700 text-slate-400 hover:text-slate-200'
                        }`}
                        title="Alternar marcação automática ao inserir uma matriz nova pelo tronco"
                      >
                        {quickAutoD0 ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                        ) : (
                          <Clock className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                        )}
                        <span>
                          Ao inserir nova, marcar <strong className="text-emerald-400">{activePhaseCode}</strong> auto
                        </span>
                      </button>
                    </form>
                  </div>
                );
              })()}

              {/* Painel de Fase Ativa do Manejo & Destaque Visual (Concluídas vs. Pendentes) */}
              {lotAnimals.length > 0 && (
                <div className="bg-slate-950/90 border border-slate-800 rounded-2xl p-3.5 sm:p-4 space-y-3 shadow-md">
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                    {/* Seletor de Fase em Foco */}
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400 mr-1">
                        Fase em foco:
                      </span>
                      {selectedLotStepCodes.map((code) => {
                        const isActive = code === activePhaseCode;
                        const stepDoneCount = lotAnimals.filter((la) => Boolean(stepChecks[la.animal_id]?.[code])).length;
                        const isStepToday = selectedLotProgress?.steps.some(
                          (s) => s.code.toUpperCase() === code && s.isToday
                        );
                        return (
                          <button
                            key={code}
                            type="button"
                            onClick={() => setFocusedStepCode(code)}
                            className={`px-2.5 py-1 rounded-xl text-xs font-bold transition-all cursor-pointer inline-flex items-center gap-1.5 border ${
                              isActive
                                ? 'bg-emerald-500/20 text-emerald-300 border-emerald-400 shadow-xs'
                                : 'bg-slate-900 text-slate-400 border-slate-800 hover:border-slate-600 hover:text-slate-200'
                            }`}
                          >
                            <span>{code}</span>
                            {isStepToday && (
                              <span className="px-1 py-0.2 rounded bg-amber-400/20 text-amber-300 text-[9px] font-black">
                                HOJE
                              </span>
                            )}
                            <span className="font-mono text-[10px] opacity-85">
                              {stepDoneCount}/{lotAnimals.length}
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    {/* Placar Resumo + Barra de Progresso */}
                    <div className="flex items-center gap-3">
                      <div className="text-xs font-semibold text-slate-300 flex items-center gap-2">
                        <span className="text-emerald-400 font-bold">
                          {activePhaseStats.done} manejadas
                        </span>
                        <span className="text-slate-600">•</span>
                        <span className="text-amber-400 font-bold">
                          {activePhaseStats.pending} pendentes
                        </span>
                        <span className="font-mono text-xs text-slate-400">
                          ({activePhaseStats.percent}%)
                        </span>
                      </div>
                      <div className="w-24 sm:w-32 h-2 bg-slate-800 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-linear-to-r from-emerald-500 to-teal-400 transition-all duration-300"
                          style={{ width: `${activePhaseStats.percent}%` }}
                        />
                      </div>
                    </div>
                  </div>

                  {/* Filtros Rápidos: Todas / Pendentes / Já Manejadas + Agrupar Pendentes no Topo */}
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-2 border-t border-slate-800/80">
                    <div className="flex items-center gap-2 flex-wrap">
                      <button
                        type="button"
                        onClick={() => setPhaseStatusFilter('all')}
                        className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer border ${
                          phaseStatusFilter === 'all'
                            ? 'bg-slate-800 text-white border-slate-600'
                            : 'bg-slate-900/70 text-slate-400 border-slate-800 hover:text-slate-200'
                        }`}
                      >
                        Todas ({activePhaseStats.total})
                      </button>
                      <button
                        type="button"
                        onClick={() => setPhaseStatusFilter('pending')}
                        className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer border inline-flex items-center gap-1.5 ${
                          phaseStatusFilter === 'pending'
                            ? 'bg-amber-500/20 text-amber-300 border-amber-400/60'
                            : 'bg-slate-900/70 text-slate-400 border-slate-800 hover:text-amber-300'
                        }`}
                      >
                        <Clock className="w-3.5 h-3.5 text-amber-400" />
                        <span>Pendentes em {activePhaseCode} ({activePhaseStats.pending})</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setPhaseStatusFilter('done')}
                        className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer border inline-flex items-center gap-1.5 ${
                          phaseStatusFilter === 'done'
                            ? 'bg-emerald-500/20 text-emerald-300 border-emerald-400/60'
                            : 'bg-slate-900/70 text-slate-400 border-slate-800 hover:text-emerald-300'
                        }`}
                      >
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                        <span>Já Manejadas em {activePhaseCode} ({activePhaseStats.done})</span>
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={() => setPendingFirstSort((prev) => !prev)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer border inline-flex items-center gap-1.5 self-start sm:self-auto ${
                        pendingFirstSort
                          ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                          : 'bg-slate-900/70 text-slate-400 border-slate-800 hover:text-slate-200'
                      }`}
                      title="Colocar matrizes pendentes no topo da tabela para facilitar a conferência no curral"
                    >
                      <ArrowDownAZ className="w-3.5 h-3.5" />
                      <span>{pendingFirstSort ? 'Pendentes no Topo ✓' : 'Agrupar Pendentes no Topo'}</span>
                    </button>
                  </div>
                </div>
              )}

              {loadingAnimals ? (
                <div className="flex items-center gap-2 py-8 justify-center text-slate-400">
                  <RefreshCw className="w-4 h-4 animate-spin text-emerald-400" />
                  Carregando matrizes...
                </div>
              ) : lotAnimals.length === 0 ? (
                <div className="text-center py-10 border border-dashed border-slate-800 rounded-xl bg-slate-950/40 space-y-3">
                  <p className="text-slate-400 text-sm">Nenhuma matriz alocada neste lote ainda.</p>
                  <button
                    onClick={openAddModal}
                    className="inline-flex items-center gap-1.5 bg-emerald-600/20 text-emerald-300 border border-emerald-500/30 px-4 py-2 rounded-xl text-xs font-semibold hover:bg-emerald-600/30 transition-all cursor-pointer"
                  >
                    <Plus className="w-4 h-4" /> Adicionar Primeira Matriz
                  </button>
                </div>
              ) : (
                (() => {
                  const stepColumns = selectedLotStepCodes;

                  return (
                    <div className="overflow-x-auto rounded-xl border border-slate-800">
                      <table className="w-full text-left text-xs text-slate-300">
                        <thead className="bg-slate-950 text-slate-400 uppercase tracking-wider text-[10px]">
                          <tr>
                            <th className="p-3">Brinco / Status na Fase ({activePhaseCode})</th>
                            <th className="p-3">Categoria</th>
                            {stepColumns.map((stepCode) => {
                              const allStepChecked =
                                lotAnimals.length > 0 &&
                                lotAnimals.every((la) => Boolean(stepChecks[la.animal_id]?.[stepCode]));
                              const isActiveCol = stepCode === activePhaseCode;
                              const textAccent =
                                stepCode === 'D0'
                                  ? 'text-sky-400'
                                  : stepCode === 'IA'
                                  ? 'text-emerald-400'
                                  : stepCode === 'DG' || stepCode === 'DG1'
                                  ? 'text-purple-400'
                                  : 'text-amber-400';

                              return (
                                <th
                                  key={stepCode}
                                  className={`p-2 text-center border-x border-slate-800/70 ${
                                    isActiveCol ? 'bg-emerald-950/40 border-t-2 border-t-emerald-400' : 'bg-slate-900/70'
                                  }`}
                                >
                                  <div className="inline-flex flex-col items-center gap-1 select-none">
                                    <span className={`font-black text-[10px] ${textAccent}`}>
                                      {stepCode}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => handleToggleAllStepCheck(stepCode, !allStepChecked)}
                                      title={
                                        allStepChecked
                                          ? `Desmarcar todas na etapa ${stepCode}`
                                          : `Marcar todas as matrizes na etapa ${stepCode}`
                                      }
                                      className={`px-2 py-0.5 rounded-md text-[9px] font-bold transition-all cursor-pointer border ${
                                        allStepChecked
                                          ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40 hover:bg-rose-500/20 hover:text-rose-200'
                                          : 'bg-slate-800 text-slate-400 border-slate-700 hover:text-white hover:border-slate-500'
                                      }`}
                                    >
                                      {allStepChecked ? '✓ Todos' : 'Todos'}
                                    </button>
                                  </div>
                                </th>
                              );
                            })}
                            <th className="p-3">ECC IA</th>
                            <th className="p-3">ECC DG</th>
                            <th className="p-3">Touro / Partida</th>
                            <th className="p-3">Inseminador</th>
                            <th className="p-3">Diagnóstico</th>
                            <th className="p-3">Prev. Parto</th>
                            <th className="p-3">Observações</th>
                            <th className="p-3 text-center">Ações</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/80 bg-slate-900/60 font-mono">
                          {displayedLotAnimals.length === 0 ? (
                            <tr>
                              <td colSpan={stepColumns.length + 10} className="p-8 text-center text-slate-400 font-sans">
                                {lotAnimalSearch.trim()
                                  ? `Nenhuma matriz encontrada com o termo "${lotAnimalSearch}".`
                                  : phaseStatusFilter === 'pending'
                                  ? `Todas as matrizes já passaram pela fase ${activePhaseCode}!`
                                  : `Nenhuma matriz concluída na fase ${activePhaseCode} ainda.`}
                              </td>
                            </tr>
                          ) : (
                            displayedLotAnimals.map((la) => {
                              const isDoneInActivePhase = Boolean(stepChecks[la.animal_id]?.[activePhaseCode]);
                              return (
                              <tr
                                key={la.id}
                                className={`transition-colors border-l-4 ${
                                  isDoneInActivePhase
                                    ? 'bg-emerald-950/35 hover:bg-emerald-900/40 border-l-emerald-400'
                                    : 'bg-slate-900/75 hover:bg-slate-800/60 border-l-amber-500/70'
                                }`}
                              >
                              <td className="p-3">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <button
                                    type="button"
                                    onClick={() => handleOpenAnimalManagement(la.animal_id, la.animals?.tag_number || '')}
                                    className="font-bold text-emerald-400 hover:text-emerald-300 font-sans inline-flex items-center gap-1.5 cursor-pointer text-left group"
                                    title="Abrir manejo reprodutivo desta matriz diretamente"
                                  >
                                    <span
                                      className={`px-2 py-0.5 rounded-lg border transition-all font-mono font-black text-xs ${
                                        isDoneInActivePhase
                                          ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200'
                                          : 'bg-slate-800/90 border-slate-700 text-white group-hover:border-emerald-500/40'
                                      }`}
                                    >
                                      {la.animals?.tag_number}
                                    </span>
                                    <Syringe className="w-3.5 h-3.5 text-emerald-400/70 group-hover:text-emerald-300 transition-colors" />
                                  </button>

                                  {isDoneInActivePhase ? (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 text-[10px] font-bold font-sans whitespace-nowrap">
                                      <CheckCircle2 className="w-3 h-3" />
                                      Manejada {activePhaseCode}
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/35 text-[10px] font-bold font-sans whitespace-nowrap">
                                      <Clock className="w-3 h-3" />
                                      Pendente {activePhaseCode}
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="p-3 font-sans">{la.animals?.animal_categories?.name ?? '-'}</td>
                              {stepColumns.map((stepCode) => {
                                const isChecked = Boolean(stepChecks[la.animal_id]?.[stepCode]);
                                const isActiveCol = stepCode === activePhaseCode;
                                const isDgCol = stepCode === 'DG' || stepCode === 'DG1' || stepCode === 'DG2';

                                return (
                                  <td
                                    key={stepCode}
                                    className={`p-2 text-center border-x border-slate-800/50 ${
                                      isActiveCol ? 'bg-slate-950/60' : 'bg-slate-950/30'
                                    }`}
                                  >
                                    <button
                                      type="button"
                                      onClick={() =>
                                        handleToggleAnimalStepCheck(la.animal_id, stepCode, !isChecked)
                                      }
                                      title={
                                        isDgCol
                                          ? isChecked
                                            ? `Editar DG explícito (Prenha/Vazia) da matriz ${la.animals?.tag_number || ''}`
                                            : `Abrir modal de DG para informar Prenha ou Vazia na matriz ${la.animals?.tag_number || ''}`
                                          : isChecked
                                          ? `Matriz ${la.animals?.tag_number || ''} já concluída em ${stepCode}. Clique para desmarcar.`
                                          : `Marcar matriz ${la.animals?.tag_number || ''} como manejada em ${stepCode}`
                                      }
                                      className={`px-2.5 py-1 rounded-lg text-[11px] font-sans transition-all cursor-pointer inline-flex items-center justify-center gap-1 touch-manipulation ${
                                        isChecked
                                          ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black shadow-xs'
                                          : isActiveCol
                                          ? 'bg-amber-500/15 hover:bg-emerald-500 hover:text-slate-950 text-amber-300 border border-amber-500/40 font-bold'
                                          : 'bg-slate-800/80 hover:bg-slate-700 text-slate-400 hover:text-white border border-slate-700 font-semibold'
                                      }`}
                                    >
                                      {isChecked ? (
                                        <>
                                          <Check className="w-3 h-3 stroke-3" />
                                          <span>{isDgCol ? 'Editar DG' : 'Feito'}</span>
                                        </>
                                      ) : (
                                        <span>{isDgCol ? 'Registrar DG' : 'Marcar'}</span>
                                      )}
                                    </button>
                                  </td>
                                );
                              })}
                              <td className="p-3">{la.ecc_ia != null ? la.ecc_ia.toFixed(2) : '-'}</td>
                              <td className="p-3">{la.ecc_dg != null ? la.ecc_dg.toFixed(2) : '-'}</td>
                              <td className="p-3 font-sans">
                                <div className="font-medium text-emerald-400">
                                  {la.bulls?.name ?? '-'}
                                </div>
                                {la.semen_batches?.batch_number && (
                                  <div className="text-[10px] text-slate-400 font-mono flex items-center gap-1 mt-0.5">
                                    <span className="text-slate-500">Partida:</span>
                                    <span className="text-slate-300 font-semibold">{la.semen_batches.batch_number}</span>
                                  </div>
                                )}
                              </td>
                              <td className="p-3 font-sans">{la.inseminator_name ?? '-'}</td>
                              <td className="p-3 font-sans">
                                <span
                                  className={`px-2 py-0.5 rounded font-semibold text-[10px] ${
                                    la.pregnancy_status === 'prenha'
                                      ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                                      : la.pregnancy_status === 'vazia'
                                      ? 'bg-slate-800 text-slate-400'
                                      : 'bg-amber-500/10 text-amber-400 border border-amber-500/20'
                                  }`}
                                >
                                  {la.pregnancy_status === 'prenha'
                                    ? 'Prenha'
                                    : la.pregnancy_status === 'vazia'
                                    ? 'Vazia'
                                    : 'Pendente'}
                                </span>
                              </td>
                              <td className="p-3 text-emerald-400 font-mono">{formatDateBR(la.expected_parturition_date)}</td>
                              <td className="p-3 font-sans max-w-45">
                                {la.notes ? (
                                  <span
                                    className="px-2 py-0.5 rounded bg-slate-800/80 text-slate-300 text-[11px] border border-slate-700/80 block truncate font-sans"
                                    title={la.notes}
                                  >
                                    {la.notes}
                                  </span>
                                ) : (
                                  <span className="text-slate-600 text-xs">-</span>
                                )}
                              </td>
                              <td className="p-3 text-center">
                                <div className="flex items-center justify-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => handleOpenAnimalManagement(la.animal_id, la.animals?.tag_number || '')}
                                    title="Abrir manejo reprodutivo da matriz"
                                    className="p-1.5 text-slate-400 hover:text-emerald-400 hover:bg-emerald-500/10 rounded-lg transition-colors cursor-pointer"
                                  >
                                    <Syringe className="w-3.5 h-3.5" />
                                  </button>
                                  <Link
                                    href={`/animals/${la.animal_id}`}
                                    title="Ver ficha completa da matriz"
                                    className="p-1.5 text-slate-500 hover:text-slate-300 hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
                                  >
                                    <ArrowRight className="w-3.5 h-3.5" />
                                  </Link>
                                  <button
                                    title="Remover matriz deste lote"
                                    disabled={deletingAnimalId === la.id}
                                    onClick={() => handleRemoveAnimal(la.id, la.animals?.tag_number || '')}
                                    className="p-1.5 text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 rounded-lg transition-colors cursor-pointer disabled:opacity-40"
                                  >
                                    {deletingAnimalId === la.id ? (
                                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                                    ) : (
                                      <Trash2 className="w-3.5 h-3.5" />
                                    )}
                                  </button>
                                </div>
                              </td>
                            </tr>
                              );
                            })
                          )}
                        </tbody>
                      </table>
                    </div>
                  );
                })()
              )}
            </div>
          </div>
        </div>
      )}

      {/* ===== Modal: Adicionar Matrizes ao Lote ===== */}
      {showAddModal && selectedLot && (
        <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-md flex items-center justify-center p-4">
          <div className="glass-card w-full max-w-2xl max-h-[85vh] rounded-2xl border border-emerald-500/30 bg-slate-900 p-6 flex flex-col space-y-5 shadow-2xl">
            {/* Modal Header */}
            <div className="flex items-center justify-between border-b border-slate-800 pb-4">
              <div>
                <h3 className="text-lg font-bold text-white flex items-center gap-2">
                  <Tag className="w-5 h-5 text-emerald-400" />
                  Adicionar Matrizes ao Lote: <span className="text-emerald-400 font-mono">{selectedLot.code}</span>
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Vincule fêmeas já cadastradas ou insira novas matrizes diretamente.
                </p>
              </div>
              <button
                onClick={() => setShowAddModal(false)}
                className="p-1.5 rounded-lg bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Mode Switch Tabs */}
            <div className="flex bg-slate-950 p-1 rounded-xl border border-slate-800">
              <button
                type="button"
                onClick={() => { setAddMode('existing'); setAddModalError(null); }}
                className={`flex-1 py-2 text-xs font-bold rounded-lg transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                  addMode === 'existing'
                    ? 'bg-emerald-600 text-slate-950 shadow-md'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <Search className="w-3.5 h-3.5" /> Selecionar Matrizes Cadastradas
              </button>
              <button
                type="button"
                onClick={() => { setAddMode('new'); setAddModalError(null); }}
                className={`flex-1 py-2 text-xs font-bold rounded-lg transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                  addMode === 'new'
                    ? 'bg-emerald-600 text-slate-950 shadow-md'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <Plus className="w-3.5 h-3.5" /> Cadastrar Nova Matriz
              </button>
            </div>

            {/* Modal Error Banner */}
            {addModalError && (
              <div className="bg-rose-500/15 border border-rose-500/40 rounded-xl p-3.5 flex items-start gap-3 text-xs text-rose-200 animate-in fade-in slide-in-from-top-2">
                <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                <div className="flex-1">
                  <strong className="block text-rose-300 font-semibold mb-0.5">Aviso de Cadastro:</strong>
                  <span>{addModalError}</span>
                </div>
              </div>
            )}

            {/* Tab 1: Existing Animals */}
            {addMode === 'existing' && (
              <div className="flex-1 overflow-hidden flex flex-col space-y-4">
                {/* Search Bar + Select All */}
                <div className="flex items-center justify-between gap-3">
                  <div className="relative flex-1">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      placeholder="Filtrar por número do brinco..."
                      value={animalSearch}
                      onChange={(e) => setAnimalSearch(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-800 text-white text-xs pl-9 pr-3 py-2 rounded-xl focus:outline-none focus:border-emerald-500"
                    />
                  </div>

                  {availableAnimals.length > 0 && (
                    <button
                      type="button"
                      onClick={toggleSelectAllAvailable}
                      disabled={eligibleAvailableAnimals.length === 0}
                      className="text-xs text-emerald-400 hover:text-emerald-300 font-semibold px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-800 shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      {selectedAnimalIds.length === eligibleAvailableAnimals.length && eligibleAvailableAnimals.length > 0
                        ? 'Desmarcar Todos'
                        : 'Selecionar Todos'}
                    </button>
                  )}
                </div>

                {/* Animals List Container */}
                <div className="flex-1 overflow-y-auto max-h-64 border border-slate-800 rounded-xl bg-slate-950/60 divide-y divide-slate-800/60 p-1">
                  {loadingAvailable ? (
                    <div className="py-12 flex items-center justify-center text-xs text-slate-400 gap-2">
                      <RefreshCw className="w-4 h-4 animate-spin text-emerald-400" />
                      Buscando matrizes disponíveis...
                    </div>
                  ) : availableAnimals.length === 0 ? (
                    <div className="py-10 text-center text-xs text-slate-400 space-y-2">
                      <p>Nenhuma matriz disponível encontrada fora deste lote.</p>
                      <button
                        type="button"
                        onClick={() => setAddMode('new')}
                        className="text-emerald-400 underline hover:text-emerald-300"
                      >
                        Cadastrar uma nova matriz agora
                      </button>
                    </div>
                  ) : (
                    availableAnimals.map((animal) => {
                      const ext = animal as Animal & {
                        active_lot_code?: string | null;
                        active_cycle_state?: string | null;
                      };
                      const isConflict = Boolean(ext.active_lot_code);
                      const isPregnant = (animal.reproductive_status || '').toLowerCase() === 'prenha';
                      const isBlocked = isConflict || isPregnant;
                      const isSelected = selectedAnimalIds.includes(animal.id);
                      return (
                        <div
                          key={animal.id}
                          onClick={() => toggleSelectAnimal(animal.id)}
                          className={`flex items-center justify-between p-3 rounded-lg transition-colors ${
                            isBlocked
                              ? 'opacity-70 bg-rose-950/20 border border-rose-500/20 cursor-not-allowed'
                              : isSelected
                              ? 'bg-emerald-950/40 border border-emerald-500/30 cursor-pointer'
                              : 'hover:bg-slate-800/50 cursor-pointer'
                          }`}
                        >
                          <div className="flex items-center space-x-3">
                            <div
                              className={`w-5 h-5 rounded-md flex items-center justify-center border transition-colors ${
                                isBlocked
                                  ? 'border-rose-500/40 bg-rose-950/40 text-rose-400'
                                  : isSelected
                                  ? 'bg-emerald-500 border-emerald-500 text-slate-950 font-bold'
                                  : 'border-slate-700 bg-slate-900'
                              }`}
                            >
                              {isBlocked ? <X className="w-3 h-3" /> : isSelected ? <Check className="w-3.5 h-3.5 stroke-3" /> : null}
                            </div>

                            <div>
                              <div className="flex items-center flex-wrap gap-1.5">
                                <span className="font-bold text-sm text-white">Brinco {animal.tag_number}</span>
                                {animal.rfid_number && (
                                  <span className="text-[10px] bg-slate-800 text-slate-400 px-1.5 py-0.5 rounded font-mono">
                                    RFID: {animal.rfid_number}
                                  </span>
                                )}
                                {isConflict && (
                                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-rose-500/20 text-rose-300 border border-rose-500/40 font-bold">
                                    Já no Lote {ext.active_lot_code} — {ext.active_cycle_state || 'em_protocolo'}
                                  </span>
                                )}
                                {!isConflict && isPregnant && (
                                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/40 font-bold">
                                    Prenha — bloqueada para novo protocolo
                                  </span>
                                )}
                              </div>
                              <p className="text-[11px] text-slate-400">
                                {animal.animal_categories?.name ?? 'Categoria n/d'} • {animal.breeds?.name ?? 'Raça n/d'} • {animal.properties?.name ?? animal.farms?.name ?? '-'}
                              </p>
                            </div>
                          </div>

                          <span className="text-[10px] px-2 py-0.5 rounded font-mono bg-slate-900 border border-slate-800 text-slate-300">
                            {isConflict ? (ext.active_cycle_state || 'em_protocolo') : animal.reproductive_status}
                          </span>
                        </div>
                      );
                    })
                  )}
                </div>

                {/* Footer Action */}
                <div className="flex items-center justify-between pt-2 border-t border-slate-800">
                  <span className="text-xs text-slate-400">
                    <strong className="text-emerald-400">{selectedAnimalIds.length}</strong> matriz(es) selecionada(s)
                  </span>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowAddModal(false)}
                      className="px-4 py-2 rounded-xl border border-slate-700 text-xs text-slate-400 hover:text-white transition-all cursor-pointer"
                    >
                      Cancelar
                    </button>
                    <button
                      type="button"
                      disabled={selectedAnimalIds.length === 0 || submittingAdd}
                      onClick={handleLinkExistingAnimals}
                      className="bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-slate-950 font-bold px-4 py-2 rounded-xl text-xs transition-all flex items-center gap-1.5 shadow-md glow-emerald cursor-pointer"
                    >
                      {submittingAdd ? (
                        <>
                          <RefreshCw className="w-3.5 h-3.5 animate-spin" /> Vinculando...
                        </>
                      ) : (
                        <>
                          Vincular Selecionadas ao Lote <ArrowRight className="w-3.5 h-3.5" />
                        </>
                      )}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Tab 2: Quick Create New Animal and Link */}
            {addMode === 'new' && (
              <form onSubmit={handleCreateAndAddQuick} className="space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-400 mb-1">
                      Número do Brinco *
                    </label>
                    <input
                      ref={quickTagInputRef}
                      required
                      type="text"
                      placeholder="Ex: 1045, A201"
                      value={quickAnimal.tag_number}
                      onChange={(e) => setQuickAnimal((q) => ({ ...q, tag_number: e.target.value }))}
                      className="w-full bg-slate-950 border border-slate-700 text-white text-xs px-3 py-2 rounded-xl focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-400 mb-1">
                      RFID / Chip Eletrônico
                    </label>
                    <input
                      type="text"
                      placeholder="Opcional"
                      value={quickAnimal.rfid_number}
                      onChange={(e) => setQuickAnimal((q) => ({ ...q, rfid_number: e.target.value }))}
                      className="w-full bg-slate-950 border border-slate-700 text-white text-xs px-3 py-2 rounded-xl focus:outline-none focus:border-emerald-500 font-mono"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-400 mb-1">
                      Categoria do Animal
                    </label>
                    <select
                      value={quickAnimal.category_id}
                      onChange={(e) => setQuickAnimal((q) => ({ ...q, category_id: e.target.value }))}
                      className="w-full bg-slate-950 border border-slate-700 text-white text-xs px-3 py-2 rounded-xl focus:outline-none focus:border-emerald-500"
                    >
                      <option value="">Selecione a categoria...</option>
                      {categories.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-400 mb-1">
                      Raça Predominante
                    </label>
                    <select
                      value={quickAnimal.breed_id}
                      onChange={(e) => setQuickAnimal((q) => ({ ...q, breed_id: e.target.value }))}
                      className="w-full bg-slate-950 border border-slate-700 text-white text-xs px-3 py-2 rounded-xl focus:outline-none focus:border-emerald-500"
                    >
                      <option value="">Selecione a raça...</option>
                      {breeds.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-400 mb-1">
                    Diagnóstico (Triagem) *
                  </label>
                  <select
                    value={quickAnimal.reproductive_status}
                    onChange={(e) => setQuickAnimal((q) => ({ ...q, reproductive_status: e.target.value }))}
                    className="w-full bg-slate-950 border border-slate-700 text-white text-xs px-3 py-2 rounded-xl focus:outline-none focus:border-emerald-500 cursor-pointer"
                  >
                    <option value="vazia">Vazia — Apta para IATF (entra no Lote)</option>
                    <option value="prenha">Prenha — Enviar apenas ao Cadastro de Rebanho</option>
                    <option value="descarte">Descarte — Enviar apenas ao Cadastro de Rebanho</option>
                    <option value="imatura">Útero Infantil (Novilha Imatura) — Enviar apenas ao Cadastro de Rebanho</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-400 mb-1">
                    Observação da Matriz (Opcional)
                  </label>
                  <textarea
                    rows={2}
                    placeholder="Ex: Sem brinco (marca a fogo), vaca parida recém-chegada, ECC baixo, observação de manejo..."
                    value={quickAnimal.notes}
                    onChange={(e) => setQuickAnimal((q) => ({ ...q, notes: e.target.value }))}
                    className="w-full bg-slate-950 border border-slate-700 text-white text-xs px-3 py-2 rounded-xl focus:outline-none focus:border-emerald-500 resize-none"
                  />
                </div>

                {addModalSuccess && (
                  <div className="bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 px-3 py-2 rounded-xl text-[11px] flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span>{addModalSuccess}</span>
                  </div>
                )}

                {(quickAnimal.reproductive_status || 'vazia') === 'vazia' ? (
                  <div className="bg-slate-950/80 p-3 rounded-xl border border-slate-800 text-[11px] text-slate-400 space-y-1">
                    <p className="flex items-center gap-1.5 font-semibold text-slate-300">
                      <Sparkles className="w-3.5 h-3.5 text-emerald-400" />
                      Vinculação Direta ao Lote
                    </p>
                    <p>
                      A nova matriz será cadastrada no banco de dados e adicionada automaticamente ao lote{' '}
                      <strong className="text-white font-mono">{selectedLot.code}</strong> (
                      {selectedLot.property_name}). O formulário continuará aberto para a próxima matriz.
                    </p>
                  </div>
                ) : (
                  <div className="bg-amber-500/10 p-3 rounded-xl border border-amber-500/30 text-[11px] text-amber-200/90 space-y-1">
                    <p className="flex items-center gap-1.5 font-semibold text-amber-300">
                      <AlertCircle className="w-3.5 h-3.5 text-amber-400" />
                      Cadastro Apenas no Rebanho (Fora do Lote)
                    </p>
                    <p>
                      Com esse diagnóstico, a matriz será registrada no{' '}
                      <strong className="text-white">Cadastro de Rebanho</strong> e{' '}
                      <strong className="text-amber-300">não entrará</strong> no lote{' '}
                      <strong className="text-white font-mono">{selectedLot.code}</strong>. O formulário continuará aberto para a próxima matriz.
                    </p>
                  </div>
                )}

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-800">
                  <button
                    type="button"
                    onClick={() => {
                      setAddModalSuccess(null);
                      setAddModalError(null);
                      setShowAddModal(false);
                    }}
                    className="px-4 py-2 rounded-xl border border-slate-700 text-xs text-slate-400 hover:text-white transition-all cursor-pointer"
                  >
                    Fechar
                  </button>
                  <button
                    type="submit"
                    disabled={submittingAdd || !quickAnimal.tag_number.trim()}
                    className={`${
                      (quickAnimal.reproductive_status || 'vazia') === 'vazia'
                        ? 'bg-emerald-600 hover:bg-emerald-500 glow-emerald'
                        : 'bg-amber-500 hover:bg-amber-400'
                    } disabled:opacity-50 text-slate-950 font-bold px-4 py-2 rounded-xl text-xs transition-all flex items-center gap-1.5 shadow-md cursor-pointer`}
                  >
                    {submittingAdd ? (
                      <>
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" /> Cadastrando...
                      </>
                    ) : (quickAnimal.reproductive_status || 'vazia') === 'vazia' ? (
                      <>
                        <Plus className="w-3.5 h-3.5" /> Cadastrar e Adicionar ao Lote
                      </>
                    ) : (
                      <>
                        <Plus className="w-3.5 h-3.5" /> Cadastrar no Rebanho
                      </>
                    )}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* ===== New Lot Modal ===== */}
      {showNewLot && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="glass-card w-full max-w-lg rounded-2xl border border-slate-700 bg-slate-900 p-6 space-y-5">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-xl font-bold text-white flex items-center gap-2">
                  <Plus className="w-5 h-5 text-emerald-400" /> Novo Lote de IATF
                </h2>
                {activeFarm && (
                  <p className="text-xs text-emerald-400 font-medium mt-0.5">
                    Vinculado à fazenda: <strong>{activeFarm.name}</strong>
                  </p>
                )}
              </div>
              <button
                onClick={() => setShowNewLot(false)}
                className="p-1.5 rounded-lg bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateLot} className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-400 mb-1.5">Código do Lote *</label>
                  <input
                    required
                    type="text"
                    placeholder="Ex: LOTE 08"
                    value={form.code}
                    onChange={(e) => setForm((f) => ({ ...f, code: e.target.value }))}
                    className="w-full bg-slate-950 border border-slate-700 text-white text-sm px-3 py-2 rounded-xl focus:outline-none focus:border-emerald-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-400 mb-1.5">Data D0 *</label>
                  <input
                    required
                    type="date"
                    value={form.start_date}
                    onChange={(e) => setForm((f) => ({ ...f, start_date: e.target.value }))}
                    className="w-full bg-slate-950 border border-slate-700 text-white text-sm px-3 py-2 rounded-xl focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-400 mb-1.5">
                  Estação de Monta / Reprodutiva *
                </label>
                <select
                  required
                  value={form.season_id}
                  onChange={(e) => setForm((f) => ({ ...f, season_id: e.target.value }))}
                  className="w-full bg-slate-950 border border-slate-700 text-white text-sm px-3 py-2 rounded-xl focus:outline-none focus:border-emerald-500"
                >
                  <option value="">Selecione a estação...</option>
                  {seasons.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} {s.status === 'active' ? '(Ativa Vigente)' : '(Encerrada)'}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-400 mb-1.5">Retiro / Propriedade *</label>
                <select
                  required
                  value={form.property_id}
                  onChange={(e) => setForm((f) => ({ ...f, property_id: e.target.value }))}
                  className="w-full bg-slate-950 border border-slate-700 text-white text-sm px-3 py-2 rounded-xl focus:outline-none focus:border-emerald-500"
                >
                  <option value="">Selecione o retiro...</option>
                  {properties
                    .filter((p) => !activeFarmId || p.farm_id === activeFarmId)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} {p.code ? `(${p.code})` : ''}
                      </option>
                    ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-400 mb-1.5">Protocolo Reprodutivo *</label>
                <select
                  required
                  value={form.protocol_id}
                  onChange={(e) => setForm((f) => ({ ...f, protocol_id: e.target.value }))}
                  className="w-full bg-slate-950 border border-slate-700 text-white text-sm px-3 py-2 rounded-xl focus:outline-none focus:border-emerald-500"
                >
                  <option value="">Selecione o protocolo...</option>
                  {protocols.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-xs font-semibold text-slate-400">Responsável Técnico (RT)</label>
                  <span className="text-[10px] text-emerald-400 font-medium">Médico Veterinário</span>
                </div>
                <select
                  value={form.responsible_name}
                  onChange={(e) => setForm((f) => ({ ...f, responsible_name: e.target.value }))}
                  className="w-full bg-slate-950 border border-slate-700 text-white text-sm px-3 py-2 rounded-xl focus:outline-none focus:border-emerald-500"
                >
                  <option value="">Selecione o Responsável Técnico...</option>
                  {veterinarians.map((vet) => {
                    const vetLabel = vet.crmv ? `${vet.name} (${vet.crmv})` : vet.name;
                    return (
                      <option key={vet.id} value={vetLabel}>
                        {vet.name} {vet.crmv ? `• CRMV: ${vet.crmv}` : ''} {vet.is_default ? '⭐ (RT Padrão)' : ''}
                      </option>
                    );
                  })}
                  {form.responsible_name && !veterinarians.some((v) => (v.crmv ? `${v.name} (${v.crmv})` : v.name) === form.responsible_name) && (
                    <option value={form.responsible_name}>{form.responsible_name}</option>
                  )}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-400 mb-1.5">
                  Observações do Lote (Opcional)
                </label>
                <textarea
                  rows={2}
                  placeholder="Ex: Vacas paridas mês 08, pasto canto, observações de manejo..."
                  value={form.notes || ''}
                  onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
                  className="w-full bg-slate-950 border border-slate-700 text-white text-sm px-3 py-2 rounded-xl focus:outline-none focus:border-emerald-500 resize-none"
                />
              </div>

              {form.start_date && form.protocol_id && protocols.length > 0 && (() => {
                const proto = protocols.find((p) => p.id === form.protocol_id);
                const steps = proto?.protocol_steps ?? [];
                const addDays = (n: number) => {
                  return formatDateBR(addDaysToDateString(form.start_date, n));
                };
                const ia = steps.find((s) => s.code === 'IA');
                const dg = steps.find((s) => s.code === 'DG');
                return (
                  <div className="bg-emerald-950/30 border border-emerald-500/20 rounded-xl p-3 text-xs text-slate-300 space-y-1">
                    <p className="font-semibold text-emerald-400 text-[11px] uppercase tracking-wider">
                      Datas Calculadas Automaticamente (RN-04)
                    </p>
                    <div className="grid grid-cols-3 gap-2 mt-2">
                      <div className="text-center">
                        <span className="text-slate-500 block">D0</span>
                        <strong>{formatDateBR(form.start_date)}</strong>
                      </div>
                      {ia && (
                        <div className="text-center">
                          <span className="text-slate-500 block">IA</span>
                          <strong className="text-emerald-400">{addDays(ia.day_offset)}</strong>
                        </div>
                      )}
                      {dg && (
                        <div className="text-center">
                          <span className="text-slate-500 block">DG</span>
                          <strong className="text-blue-400">{addDays(dg.day_offset)}</strong>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })()}

              <div className="flex items-center gap-3 pt-2">
                <button
                  type="submit"
                  disabled={saving}
                  className="flex-1 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-slate-950 font-bold px-4 py-2.5 rounded-xl transition-all flex items-center justify-center gap-2 cursor-pointer"
                >
                  {saving ? (
                    <>
                      <RefreshCw className="w-4 h-4 animate-spin" /> Salvando...
                    </>
                  ) : (
                    <>
                      <Plus className="w-4 h-4" /> Criar Lote & Gerar Agenda
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setShowNewLot(false)}
                  className="px-4 py-2.5 rounded-xl border border-slate-700 text-slate-400 hover:text-white transition-all cursor-pointer"
                >
                  Cancelar
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* ===== Modal: Confirmação de Exclusão de Lote ===== */}
      {lotToDelete && (
        <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-md flex items-center justify-center p-4">
          <div className="glass-card w-full max-w-md rounded-2xl border border-rose-500/40 bg-slate-900 p-6 space-y-5 shadow-2xl animate-in fade-in zoom-in-95">
            <div className="flex items-start gap-4">
              <div className="w-12 h-12 rounded-2xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-400 shrink-0">
                <Trash2 className="w-6 h-6" />
              </div>
              <div className="space-y-1">
                <h3 className="text-lg font-bold text-white">Excluir Lote IATF</h3>
                <p className="text-xs text-slate-400">
                  Tem certeza que deseja excluir o lote <strong className="text-white font-mono">{lotToDelete.code}</strong>?
                </p>
              </div>
            </div>

            <div className="bg-slate-950/80 rounded-xl p-3.5 border border-slate-800 space-y-2 text-xs">
              <div className="flex justify-between text-slate-400">
                <span>Fazenda / Retiro:</span>
                <span className="font-semibold text-slate-200">{lotToDelete.property_name || lotToDelete.farm_name || '-'}</span>
              </div>
              <div className="flex justify-between text-slate-400">
                <span>Protocolo:</span>
                <span className="font-semibold text-slate-200">{lotToDelete.protocol_name || '-'}</span>
              </div>
              <div className="flex justify-between text-slate-400">
                <span>Matrizes vinculadas:</span>
                <span className="font-bold text-emerald-400">{lotToDelete.worked_qty}</span>
              </div>
            </div>

            <div className="bg-rose-500/10 border border-rose-500/30 rounded-xl p-3 text-xs text-rose-300 flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <p className="leading-relaxed">
                Esta ação cancelará e removerá permanentemente os manejos agendados deste lote na agenda. As matrizes cadastradas não serão deletadas do sistema, apenas desvinculadas deste lote.
              </p>
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                disabled={isDeletingLot}
                onClick={() => setLotToDelete(null)}
                className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold transition-all cursor-pointer disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={isDeletingLot}
                onClick={handleConfirmDeleteLot}
                className="px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 active:bg-rose-700 text-white text-xs font-bold flex items-center gap-2 shadow-lg shadow-rose-600/20 transition-all cursor-pointer disabled:opacity-50"
              >
                {isDeletingLot ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    Excluindo Lote...
                  </>
                ) : (
                  <>
                    <Trash2 className="w-3.5 h-3.5" />
                    Confirmar Exclusão
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ===== Modal: Alterar Protocolo Hormonal do Lote ===== */}
      {editingProtocolLot && (
        <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-md flex items-center justify-center p-4">
          <div className="glass-card w-full max-w-xl max-h-[92vh] rounded-2xl border border-slate-700 bg-slate-900 p-6 space-y-5 shadow-2xl overflow-y-auto animate-in fade-in zoom-in-95">
            <div className="flex items-center justify-between border-b border-slate-800 pb-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
                  <Syringe className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-lg font-bold text-white flex items-center gap-2">
                    Alterar Protocolo Hormonal
                  </h3>
                  <p className="text-xs text-slate-400">
                    Lote: <strong className="text-white font-mono">{editingProtocolLot.code}</strong> • {editingProtocolLot.property_name || editingProtocolLot.farm_name}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => !savingProtocol && setEditingProtocolLot(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {hasCompletedManagements ? (
              <div className="space-y-4">
                <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-4 text-xs text-amber-300 flex items-start gap-3">
                  <AlertCircle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <p className="font-bold text-sm text-amber-200">Alteração Não Permitida</p>
                    <p className="leading-relaxed">
                      Este lote já possui IA ou Diagnóstico de Gestação (DG) executados e concluídos no curral.
                      Por normas de integridade do histórico reprodutivo, sanitário e rastreabilidade zootécnica das matrizes, não é permitido trocar o protocolo hormonal após a inseminação.
                    </p>
                  </div>
                </div>

                <div className="bg-slate-950 p-4 rounded-xl border border-slate-800 space-y-2 text-xs">
                  <div className="flex justify-between text-slate-400">
                    <span>Protocolo em Execução:</span>
                    <span className="font-bold text-emerald-400">{editingProtocolLot.protocol_name}</span>
                  </div>
                  <div className="flex justify-between text-slate-400">
                    <span>Data D0:</span>
                    <span className="font-semibold text-slate-200">{formatDateBR(editingProtocolLot.start_date)}</span>
                  </div>
                  <div className="flex justify-between text-slate-400">
                    <span>Status do Lote:</span>
                    <span className="font-semibold text-slate-200 capitalize">{editingProtocolLot.status}</span>
                  </div>
                </div>

                <div className="flex justify-end pt-2">
                  <button
                    type="button"
                    onClick={() => setEditingProtocolLot(null)}
                    className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-white rounded-xl text-xs font-semibold cursor-pointer transition-colors"
                  >
                    Fechar
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleSaveProtocol} className="space-y-4">
                {hasCompletedD0 ? (
                  <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-xl p-3 text-xs text-emerald-200 flex items-start gap-2.5">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                    <p className="leading-relaxed">
                      <strong>Manejo D0 preservado:</strong> O D0 já foi registrado no curral e será mantido intacto. Ao trocar o protocolo ou ajustar a duração (ex: de <strong>11 para 10 dias</strong>), apenas as etapas futuras pendentes (Retirada, IA e DG) serão recalculadas na agenda e nas matrizes.
                    </p>
                  </div>
                ) : (
                  <div className="bg-sky-500/10 border border-sky-500/20 rounded-xl p-3 text-xs text-sky-300 flex items-start gap-2.5">
                    <Sparkles className="w-4 h-4 text-sky-400 shrink-0 mt-0.5" />
                    <p className="leading-relaxed">
                      Lote em fase de planejamento. Ao alterar o protocolo ou a duração das etapas, todas as datas de manejos de campo (D0, D8/D9, IA, DG) e a agenda operacional serão recalculadas automaticamente.
                    </p>
                  </div>
                )}

                <div className="space-y-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">
                      Protocolo Hormonal <span className="text-emerald-400">*</span>
                    </label>
                    <select
                      value={selectedNewProtocolId}
                      onChange={(e) => handleSelectProtocolInModal(e.target.value)}
                      required
                      className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-emerald-500 transition-colors"
                    >
                      {protocols.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} ({p.number_of_managements || p.protocol_steps?.length || 3} manejos)
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Atalhos Rápidos de Duração (10 dias vs 11 dias) */}
                  <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3 space-y-2">
                    <span className="block text-[11px] font-bold uppercase tracking-wider text-slate-400">
                      Ajuste Rápido de Duração do Protocolo
                    </span>
                    <div className="grid grid-cols-2 gap-2">
                      {(() => {
                        const currentIaOffset = customEditSteps.find((s) => s.code.toUpperCase() === 'IA')?.day_offset;
                        const is10Days = currentIaOffset === 10;
                        const is11Days = currentIaOffset === 11;
                        return (
                          <>
                            <button
                              type="button"
                              onClick={() => handleApplyQuickDuration(10)}
                              className={`px-3 py-2 rounded-xl border text-xs font-bold transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                                is10Days
                                  ? 'bg-emerald-500/20 border-emerald-500 text-emerald-300 shadow-sm'
                                  : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-emerald-500/50 hover:text-emerald-300'
                              }`}
                            >
                              <Clock className="w-3.5 h-3.5" />
                              <span>10 Dias (D0 → D8 → IA D10)</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleApplyQuickDuration(11)}
                              className={`px-3 py-2 rounded-xl border text-xs font-bold transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                                is11Days
                                  ? 'bg-emerald-500/20 border-emerald-500 text-emerald-300 shadow-sm'
                                  : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-emerald-500/50 hover:text-emerald-300'
                              }`}
                            >
                              <Clock className="w-3.5 h-3.5" />
                              <span>11 Dias (D0 → D9 → IA D11)</span>
                            </button>
                          </>
                        );
                      })()}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-300 mb-1">
                        Data D0 (Início do Protocolo) <span className="text-emerald-400">*</span>
                      </label>
                      <input
                        type="date"
                        value={editStartDate}
                        onChange={(e) => setEditStartDate(e.target.value)}
                        required
                        className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-emerald-500 transition-colors"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-300 mb-1">
                        Responsável Técnico
                      </label>
                      <input
                        type="text"
                        value={editResponsibleName}
                        onChange={(e) => setEditResponsibleName(e.target.value)}
                        placeholder="Ex: MV. DR. SAMOEL DUARTE"
                        className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-emerald-500 transition-colors"
                      />
                    </div>
                  </div>

                  {/* Prévia e Ajuste Fino do Cronograma */}
                  {previewSteps.length > 0 && (
                    <div className="bg-slate-950/80 rounded-xl p-3.5 border border-slate-800 space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-slate-400 font-semibold flex items-center gap-1.5">
                          <Calendar className="w-3.5 h-3.5 text-emerald-400" />
                          Cronograma do Lote (edite os dias se necessário)
                        </span>
                        <span className="text-[11px] text-emerald-400 font-medium">
                          {previewSteps.length} etapas
                        </span>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
                        {previewSteps.map((st) => {
                          const isLocked = st.code.toUpperCase() === 'D0' || st.isCompleted;
                          return (
                            <div
                              key={`${st.code}-${st.index}`}
                              className={`p-2 rounded-lg border text-center space-y-1 ${
                                st.isCompleted
                                  ? 'bg-emerald-950/30 border-emerald-500/40'
                                  : 'bg-slate-900/90 border-slate-800'
                              }`}
                            >
                              <div className="flex items-center justify-center gap-1">
                                <span className="text-[11px] font-extrabold text-slate-200">{st.code}</span>
                                {st.isCompleted && (
                                  <span className="text-[9px] font-bold px-1 rounded bg-emerald-500/20 text-emerald-300">
                                    Feito
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center justify-center gap-1 text-[10px] text-slate-400">
                                <span>D+</span>
                                <input
                                  type="number"
                                  min={0}
                                  max={120}
                                  disabled={isLocked}
                                  value={st.day_offset}
                                  onChange={(e) => handleChangeCustomStepOffset(st.index, parseInt(e.target.value, 10))}
                                  className="w-11 bg-slate-950 border border-slate-700 disabled:opacity-60 rounded px-1 py-0.5 text-center text-white font-mono text-[11px] focus:outline-none focus:border-emerald-500"
                                />
                              </div>
                              <span className="text-xs font-bold text-emerald-400 block font-mono">
                                {formatDateBR(st.date)}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-800">
                  <button
                    type="button"
                    disabled={savingProtocol}
                    onClick={() => setEditingProtocolLot(null)}
                    className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-xs font-semibold cursor-pointer transition-colors"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={savingProtocol || !selectedNewProtocolId}
                    className="px-4 py-2 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold rounded-xl text-xs flex items-center gap-1.5 cursor-pointer shadow-lg transition-all disabled:opacity-50"
                  >
                    {savingProtocol ? (
                      <>
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                        Recalculando Agenda...
                      </>
                    ) : (
                      <>
                        <Check className="w-3.5 h-3.5 stroke-3" />
                        Salvar e Recalcular Agenda
                      </>
                    )}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Animal Management Modal */}
      {managementAnimal && (
        <AnimalManagementModal
          isOpen={isManagementModalOpen}
          onClose={() => setIsManagementModalOpen(false)}
          onSuccess={async () => {
            setIsManagementModalOpen(false);
            if (selectedLotId) {
              const updated = await getLotAnimals(selectedLotId, true);
              setLotAnimals(updated);
              const refreshedChecks = await getLotAnimalStepChecks(selectedLotId, updated);
              setStepChecks(refreshedChecks);
              loadLots();
            }
          }}
          animalId={managementAnimal.id}
          animalTag={managementAnimal.tag_number}
          farmId={managementAnimal.farm_id}
        />
      )}

      {/* Batch Lot Management Modal */}
      {batchModalOpen && selectedLot && (
        <BatchLotManagementModal
          isOpen={batchModalOpen}
          onClose={() => setBatchModalOpen(false)}
          onSuccess={async (savedStep) => {
            const stepLabel = savedStep || batchModalStep;
            showToast(`Manejo coletivo (${stepLabel}) gravado com sucesso para o lote "${selectedLot.code}"!`);
            await loadLots(true);
            if (selectedLotId) {
              const updated = await getLotAnimals(selectedLotId, true);
              setLotAnimals(updated);
              const refreshedChecks = await getLotAnimalStepChecks(selectedLotId, updated);
              setStepChecks(refreshedChecks);
            }
          }}
          lot={selectedLot}
          lotAnimals={lotAnimals}
          initialStepCode={batchModalStep}
          stepChecks={stepChecks}
        />
      )}

      {/* Modal: Ressincronizar Vazias (2ª IATF) */}
      {showResyncModal && selectedLot && (
        <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-md flex items-center justify-center p-4">
          <div className="glass-card w-full max-w-2xl max-h-[90vh] rounded-2xl border border-amber-500/40 bg-slate-900 p-6 flex flex-col space-y-5 shadow-2xl overflow-y-auto">
            {/* Header */}
            <div className="flex items-start justify-between border-b border-slate-800 pb-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400">
                  <Sparkles className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-white flex items-center gap-2">
                    Ressincronização de Matrizes Vazias (2ª IATF)
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Origem: <strong className="text-slate-200">{selectedLot.code}</strong> • As{' '}
                    <strong className="text-emerald-400">{pregnantAnimalsInSelectedLot.length} matrizes prenhas</strong> permanecerão 100% blindadas e salvas no lote original.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowResyncModal(false)}
                className="p-1.5 rounded-lg bg-slate-800 text-slate-400 hover:text-white transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Banner explicativo */}
            <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs flex items-start gap-3">
              <Layers className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <span className="font-bold text-amber-300 block">Como funciona a Ressincronização:</span>
                <p className="text-slate-300 leading-relaxed">
                  Um novo lote para a <strong>2ª IATF</strong> será criado automaticamente com as matrizes que deram vazia no diagnóstico. Os dados de touro, data de IA e previsão de parto das matrizes prenhas permanecem <strong>intactos</strong> no lote de origem.
                </p>
              </div>
            </div>

            {/* Form */}
            <form onSubmit={handleExecuteResync} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-300 uppercase tracking-wider mb-1.5">
                    Nome / Código do Novo Lote *
                  </label>
                  <input
                    type="text"
                    required
                    value={resyncLotCode}
                    onChange={(e) => setResyncLotCode(e.target.value)}
                    placeholder="Ex: LOTE 01 - 2ª IA"
                    className="w-full bg-slate-950 border border-slate-700 text-white text-sm px-3.5 py-2.5 rounded-xl focus:outline-none focus:ring-2 focus:ring-amber-500 font-mono font-bold"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-300 uppercase tracking-wider mb-1.5">
                    Data de Início (D0) da 2ª IA *
                  </label>
                  <input
                    type="date"
                    required
                    value={resyncStartDate}
                    onChange={(e) => setResyncStartDate(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-700 text-white text-sm px-3.5 py-2.5 rounded-xl focus:outline-none focus:ring-2 focus:ring-amber-500 font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-300 uppercase tracking-wider mb-1.5">
                    Protocolo de IATF para a 2ª IA *
                  </label>
                  <select
                    required
                    value={resyncProtocolId}
                    onChange={(e) => setResyncProtocolId(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-700 text-white text-sm px-3.5 py-2.5 rounded-xl focus:outline-none focus:ring-2 focus:ring-amber-500"
                  >
                    {protocols.map((proto) => (
                      <option key={proto.id} value={proto.id}>
                        {proto.name} ({proto.protocol_steps?.length || 0} etapas)
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-300 uppercase tracking-wider mb-1.5">
                    Veterinário Responsável
                  </label>
                  <input
                    type="text"
                    value={resyncResponsibleName}
                    onChange={(e) => setResyncResponsibleName(e.target.value)}
                    placeholder="Ex: MV. DR. SAMOEL DUARTE"
                    className="w-full bg-slate-950 border border-slate-700 text-white text-sm px-3.5 py-2.5 rounded-xl focus:outline-none focus:ring-2 focus:ring-amber-500"
                  />
                </div>
              </div>

              {/* Tabela de Matrizes Vazias Selecionadas */}
              <div className="space-y-2 pt-1">
                <div className="flex items-center justify-between text-xs flex-wrap gap-2">
                  <span className="font-bold text-slate-300 flex items-center gap-1.5">
                    <Tag className="w-4 h-4 text-amber-400" />
                    Matrizes Vazias a Incluir ({resyncSelectedAnimalIds.length} de {vaziaAnimalsInSelectedLot.length})
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      if (resyncSelectedAnimalIds.length === vaziaAnimalsInSelectedLot.length) {
                        setResyncSelectedAnimalIds([]);
                      } else {
                        setResyncSelectedAnimalIds(vaziaAnimalsInSelectedLot.map((la) => la.animal_id));
                      }
                    }}
                    className="px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-300 font-bold text-[11px] transition-all cursor-pointer"
                  >
                    {resyncSelectedAnimalIds.length === vaziaAnimalsInSelectedLot.length
                      ? 'Desmarcar Todas'
                      : 'Marcar Todas'}
                  </button>
                </div>

                <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-950/80 max-h-48 overflow-y-auto">
                  <table className="w-full text-left text-xs text-slate-300">
                    <thead className="bg-slate-950 text-slate-400 uppercase text-[10px] sticky top-0 z-10">
                      <tr>
                        <th className="p-2.5 w-10 text-center">
                          <input
                            type="checkbox"
                            checked={
                              vaziaAnimalsInSelectedLot.length > 0 &&
                              resyncSelectedAnimalIds.length === vaziaAnimalsInSelectedLot.length
                            }
                            onChange={(e) => {
                              if (e.target.checked) {
                                setResyncSelectedAnimalIds(vaziaAnimalsInSelectedLot.map((la) => la.animal_id));
                              } else {
                                setResyncSelectedAnimalIds([]);
                              }
                            }}
                            className="w-4 h-4 rounded border-slate-600 bg-slate-900 text-amber-500 focus:ring-amber-500 cursor-pointer accent-amber-500"
                          />
                        </th>
                        <th className="p-2.5">Brinco</th>
                        <th className="p-2.5">Categoria</th>
                        <th className="p-2.5">Raça</th>
                        <th className="p-2.5 text-center">Diagnóstico 1ª IA</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800 font-mono">
                      {vaziaAnimalsInSelectedLot.map((la) => {
                        const isChecked = resyncSelectedAnimalIds.includes(la.animal_id);
                        return (
                          <tr
                            key={la.id}
                            onClick={() =>
                              setResyncSelectedAnimalIds((prev) =>
                                prev.includes(la.animal_id)
                                  ? prev.filter((id) => id !== la.animal_id)
                                  : [...prev, la.animal_id]
                              )
                            }
                            className={`hover:bg-slate-900 transition-colors cursor-pointer ${
                              !isChecked ? 'opacity-40 bg-slate-950' : ''
                            }`}
                          >
                            <td className="p-2.5 text-center" onClick={(e) => e.stopPropagation()}>
                              <input
                                type="checkbox"
                                checked={isChecked}
                                onChange={(e) => {
                                  const checked = e.target.checked;
                                  setResyncSelectedAnimalIds((prev) =>
                                    checked
                                      ? prev.includes(la.animal_id)
                                        ? prev
                                        : [...prev, la.animal_id]
                                      : prev.filter((id) => id !== la.animal_id)
                                  );
                                }}
                                className="w-4 h-4 rounded border-slate-600 bg-slate-900 text-amber-500 focus:ring-amber-500 cursor-pointer accent-amber-500"
                              />
                            </td>
                            <td className="p-2.5 font-bold text-white font-mono">{la.animals?.tag_number || 'S/N'}</td>
                            <td className="p-2.5 font-sans text-slate-400">{la.animals?.animal_categories?.name || 'Matriz'}</td>
                            <td className="p-2.5 font-sans text-slate-400">{la.animals?.breeds?.name || '-'}</td>
                            <td className="p-2.5 text-center font-sans">
                              <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 text-[10px] font-bold">
                                Vazia (Liberada p/ 2ª IA)
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Botões do Modal */}
              <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowResyncModal(false)}
                  className="px-4 py-2.5 rounded-xl border border-slate-700 text-slate-300 hover:bg-slate-800 font-bold text-xs transition-colors cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={resyncSaving || resyncSelectedAnimalIds.length === 0}
                  className="px-5 py-2.5 rounded-xl bg-linear-to-r from-amber-500 to-orange-500 hover:brightness-110 active:scale-[0.99] text-slate-950 font-black text-xs flex items-center gap-2 shadow-lg shadow-amber-500/25 transition-all cursor-pointer disabled:opacity-50"
                >
                  {resyncSaving ? (
                    <>
                      <RefreshCw className="w-4 h-4 animate-spin" />
                      Criando Lote de 2ª IA...
                    </>
                  ) : (
                    <>
                      <Sparkles className="w-4 h-4 stroke-2" />
                      Criar Lote de 2ª IA ({resyncSelectedAnimalIds.length} Matrizes)
                      <ArrowRight className="w-4 h-4" />
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

