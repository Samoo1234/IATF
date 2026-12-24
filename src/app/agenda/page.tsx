'use client';

import { useEffect, useState, useMemo, useCallback } from 'react';
import Link from 'next/link';
import { 
  getManagementEvents, 
  completeManagementEvent, 
  insertManagementEvent, 
  deleteManagementEvent, 
  rescheduleManagementEvent,
  getLots, 
  type ManagementEvent, 
  type LotStat 
} from '@/lib/db';
import { getTodayDateString, formatDateBR, getDaysDifference } from '@/lib/dateUtils';
import { useActiveFarm } from '@/context/FarmContext';
import AgendaPushAlertButton from '@/components/AgendaPushAlertButton';
import { 
  CheckCircle2, 
  RefreshCw, 
  X, 
  ChevronLeft, 
  ChevronRight, 
  Plus, 
  Trash2, 
  Search,
  Calendar,
  CalendarDays,
  Layers,
  Clock,
  User,
  Building2,
  Syringe,
  Microscope,
  Check,
  Stethoscope,
  ArrowRight,
  AlertCircle
} from 'lucide-react';

const STEP_COLORS: Record<string, { bg: string; text: string; border: string; label: string; badge: string }> = {
  'D0': { bg: 'bg-sky-500/15 hover:bg-sky-500/25', text: 'text-sky-400', border: 'border-sky-500/40', label: 'D0 - Implante / Início', badge: 'bg-sky-500 text-slate-950' },
  'D7': { bg: 'bg-indigo-500/15 hover:bg-indigo-500/25', text: 'text-indigo-400', border: 'border-indigo-500/40', label: 'D7 - Retirada PGF', badge: 'bg-indigo-500 text-white' },
  'D8': { bg: 'bg-purple-500/15 hover:bg-purple-500/25', text: 'text-purple-400', border: 'border-purple-500/40', label: 'D8 - Retirada / Indutor', badge: 'bg-purple-500 text-white' },
  'D9': { bg: 'bg-fuchsia-500/15 hover:bg-fuchsia-500/25', text: 'text-fuchsia-400', border: 'border-fuchsia-500/40', label: 'D9 - Retirada / Indutor', badge: 'bg-fuchsia-500 text-white' },
  'IA': { bg: 'bg-emerald-500/15 hover:bg-emerald-500/25', text: 'text-emerald-400', border: 'border-emerald-500/40', label: 'IA - Inseminação Artificial', badge: 'bg-emerald-500 text-slate-950' },
  'DG': { bg: 'bg-amber-500/15 hover:bg-amber-500/25', text: 'text-amber-400', border: 'border-amber-500/40', label: 'DG - Diagnóstico Gestação', badge: 'bg-amber-500 text-slate-950' },
  'DG1': { bg: 'bg-amber-500/15 hover:bg-amber-500/25', text: 'text-amber-400', border: 'border-amber-500/40', label: 'DG 1 - Diagnóstico Precoce', badge: 'bg-amber-500 text-slate-950' },
  'DG2': { bg: 'bg-orange-500/15 hover:bg-orange-500/25', text: 'text-orange-400', border: 'border-orange-500/40', label: 'DG 2 - Confirmação', badge: 'bg-orange-500 text-slate-950' },
  'VAC': { bg: 'bg-rose-500/15 hover:bg-rose-500/25', text: 'text-rose-400', border: 'border-rose-500/40', label: 'Vacinação / Sanitário', badge: 'bg-rose-500 text-white' },
  'PES': { bg: 'bg-teal-500/15 hover:bg-teal-500/25', text: 'text-teal-400', border: 'border-teal-500/40', label: 'Pesagem / Avaliação', badge: 'bg-teal-500 text-slate-950' },
  'SRV': { bg: 'bg-violet-500/15 hover:bg-violet-500/25', text: 'text-violet-400', border: 'border-violet-500/40', label: 'Serviço Veterinário Avulso', badge: 'bg-violet-500 text-white' },
  'ANDR': { bg: 'bg-blue-500/15 hover:bg-blue-500/25', text: 'text-blue-400', border: 'border-blue-500/40', label: 'Exame Andrológico', badge: 'bg-blue-500 text-white' },
  'VISITA': { bg: 'bg-amber-500/15 hover:bg-amber-500/25', text: 'text-amber-400', border: 'border-amber-500/40', label: 'Visita Técnica / Consultoria', badge: 'bg-amber-500 text-slate-950' },
  'OUTRO': { bg: 'bg-slate-500/15 hover:bg-slate-500/25', text: 'text-slate-300', border: 'border-slate-500/40', label: 'Outro Manejo Operacional', badge: 'bg-slate-400 text-slate-950' },
};

const FARM_COLOR_PALETTES = [
  { text: 'text-emerald-300', bg: 'bg-emerald-500/15', border: 'border-emerald-500/30' },
  { text: 'text-amber-300', bg: 'bg-amber-500/15', border: 'border-amber-500/30' },
  { text: 'text-cyan-300', bg: 'bg-cyan-500/15', border: 'border-cyan-500/30' },
  { text: 'text-purple-300', bg: 'bg-purple-500/15', border: 'border-purple-500/30' },
  { text: 'text-rose-300', bg: 'bg-rose-500/15', border: 'border-rose-500/30' },
  { text: 'text-blue-300', bg: 'bg-blue-500/15', border: 'border-blue-500/30' },
];

const MONTH_NAMES = [
  'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
  'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'
];

const WEEKDAY_NAMES_SHORT = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

export default function AgendaPage() {
  const { farms } = useActiveFarm();
  const [events, setEvents] = useState<ManagementEvent[]>([]);
  const [lots, setLots] = useState<LotStat[]>([]);
  const [loading, setLoading] = useState(true);

  // Filtro de Fazenda: 'all' = Integrada (Todas as Fazendas)
  const [selectedFarmId, setSelectedFarmId] = useState<string>('all');
  
  // Date State - Foco exclusivo no Mês
  const [currentDate, setCurrentDate] = useState<Date>(new Date());
  
  // Filtros rápidos
  const [filterStep, setFilterStep] = useState<string>('ALL');
  const [filterStatus, setFilterStatus] = useState<'all' | 'pendente' | 'concluido'>('all');
  const [searchQuery, setSearchQuery] = useState('');

  // Modais
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [createMode, setCreateMode] = useState<'lote' | 'avulso'>('lote');
  const [createFarmId, setCreateFarmId] = useState('');
  const [createTitle, setCreateTitle] = useState('');
  const [createDate, setCreateDate] = useState(getTodayDateString());
  const [createTime, setCreateTime] = useState('08:00');
  const [createLotId, setCreateLotId] = useState('');
  const [createStepCode, setCreateStepCode] = useState('D0');
  const [createResponsible, setCreateResponsible] = useState('Equipe de Campo');
  const [createNotes, setCreateNotes] = useState('');
  const [creating, setCreating] = useState(false);

  // Modal Ver/Concluir Manejo
  const [selectedEvent, setSelectedEvent] = useState<ManagementEvent | null>(null);
  const [selectedDayView, setSelectedDayView] = useState<{ dateStr: string; events: ManagementEvent[] } | null>(null);
  const [completing, setCompleting] = useState(false);
  const [animalsWorked, setAnimalsWorked] = useState('');
  const [lossesCount, setLossesCount] = useState('0');

  // Drag and Drop & Reagendamento de Manejos
  const [draggingEvent, setDraggingEvent] = useState<ManagementEvent | null>(null);
  const [dragOverDate, setDragOverDate] = useState<string | null>(null);
  const [rescheduleTarget, setRescheduleTarget] = useState<{
    event: ManagementEvent;
    newDate: string;
    oldDate: string;
    dayDelta: number;
  } | null>(null);
  const [shiftSubsequent, setShiftSubsequent] = useState(true);
  const [rescheduling, setRescheduling] = useState(false);

  // Reagendamento manual no modal de detalhes
  const [editDetailDate, setEditDetailDate] = useState<string>('');

  useEffect(() => {
    if (selectedEvent) {
      setEditDetailDate(selectedEvent.planned_date);
    }
  }, [selectedEvent]);
  
  // Toast feedback
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 4000);
  };

  // Carregar dados de todas as fazendas ou da fazenda selecionada
  const loadData = useCallback(async (forceRefresh = false) => {
    setLoading(true);
    try {
      const targetFarm = selectedFarmId === 'all' ? undefined : selectedFarmId;
      const [eventsData, lotsData] = await Promise.all([
        getManagementEvents(forceRefresh, targetFarm),
        getLots(forceRefresh, targetFarm)
      ]);
      setEvents(eventsData);
      setLots(lotsData);
      if (lotsData.length > 0 && !createLotId) {
        setCreateLotId(lotsData[0].id);
      }
    } catch (err) {
      console.error('Erro ao carregar dados da agenda integrada:', err);
      showToast('Falha ao carregar eventos da agenda.');
    } finally {
      setLoading(false);
    }
  }, [selectedFarmId, createLotId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Capturar parâmetros da URL quando o veterinário vem da tela de Lotes
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const dateParam = params.get('date');
    const lotParam = params.get('lot');

    if (dateParam) {
      const parsedDate = new Date(dateParam + 'T00:00:00');
      if (!isNaN(parsedDate.getTime())) {
        setCurrentDate(parsedDate);
      }
    }

    if (lotParam) {
      setSearchQuery(lotParam);
    }
  }, []);

  // Mapear cores para cada fazenda
  const farmColorMap = useMemo(() => {
    const map = new Map<string, { text: string; bg: string; border: string }>();
    farms.forEach((f, idx) => {
      map.set(f.id, FARM_COLOR_PALETTES[idx % FARM_COLOR_PALETTES.length]);
    });
    return map;
  }, [farms]);

  // Navegação de Mês
  const goToday = () => setCurrentDate(new Date());
  
  const goPrevMonth = () => {
    const d = new Date(currentDate);
    d.setMonth(d.getMonth() - 1);
    setCurrentDate(d);
  };

  const goNextMonth = () => {
    const d = new Date(currentDate);
    d.setMonth(d.getMonth() + 1);
    setCurrentDate(d);
  };

  // Abrir Modal de Criação para um dia específico
  const openCreateForDate = (dateStr: string) => {
    setCreateDate(dateStr);
    if (selectedFarmId !== 'all') {
      setCreateFarmId(selectedFarmId);
    } else if (farms.length > 0) {
      setCreateFarmId(farms[0].id);
    }
    setShowCreateModal(true);
  };

  // Submeter Novo Agendamento (Lote ou Avulso)
  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!createDate) return;

    if (createMode === 'lote') {
      if (!createLotId) {
        showToast('Selecione um lote para agendar o manejo.');
        return;
      }
      const selectedLot = lots.find((l) => l.id === createLotId);
      const targetFarmId = selectedLot?.farm_id || (selectedFarmId !== 'all' ? selectedFarmId : farms[0]?.id);
      if (!targetFarmId) {
        showToast('Fazenda não identificada.');
        return;
      }

      setCreating(true);
      try {
        const ok = await insertManagementEvent({
          farm_id: targetFarmId,
          lot_id: createLotId,
          event_type: 'lote',
          step_code: createStepCode,
          planned_date: createDate,
          start_time: createTime ? `${createTime}:00` : null,
          responsible_name: createResponsible,
          notes: createNotes || null,
          status: 'pendente'
        });

        if (ok) {
          setShowCreateModal(false);
          setCreateNotes('');
          showToast('Manejo de lote agendado com sucesso!');
          await loadData(true);
        } else {
          showToast('Erro ao agendar manejo.');
        }
      } finally {
        setCreating(false);
      }
    } else {
      // Serviço Avulso vinculado à fazenda
      const targetFarmId = createFarmId || (selectedFarmId !== 'all' ? selectedFarmId : farms[0]?.id);
      if (!targetFarmId) {
        showToast('Selecione a fazenda vinculada ao serviço.');
        return;
      }
      if (!createTitle.trim()) {
        showToast('Informe o nome ou tipo do serviço.');
        return;
      }

      setCreating(true);
      try {
        const titleToSave = createTitle.trim();
        const ok = await insertManagementEvent({
          farm_id: targetFarmId,
          lot_id: null,
          title: titleToSave,
          event_type: 'avulso',
          step_code: createStepCode || 'SRV',
          step_name: titleToSave,
          planned_date: createDate,
          start_time: createTime ? `${createTime}:00` : null,
          responsible_name: createResponsible,
          notes: createNotes || null,
          status: 'pendente'
        });

        if (ok) {
          setShowCreateModal(false);
          setCreateNotes('');
          setCreateTitle('');
          showToast('Serviço veterinário agendado com sucesso!');
          await loadData(true);
        } else {
          showToast('Erro ao agendar serviço avulso.');
        }
      } finally {
        setCreating(false);
      }
    }
  };

  // Concluir Manejo
  const handleCompleteSubmit = async () => {
    if (!selectedEvent) return;
    if (selectedEvent.id.startsWith('derived-')) {
      showToast('Data prevista do lote: abra o lote para registrar a execução.');
      return;
    }
    setCompleting(true);
    try {
      const ok = await completeManagementEvent(
        selectedEvent.id,
        parseInt(animalsWorked) || 0,
        parseInt(lossesCount) || 0
      );
      if (ok) {
        setSelectedEvent(null);
        setAnimalsWorked('');
        setLossesCount('0');
        showToast('Manejo concluído com sucesso!');
        await loadData(true);
      } else {
        showToast('Erro ao concluir manejo.');
      }
    } finally {
      setCompleting(false);
    }
  };

  // Excluir Manejo
  const handleDeleteEvent = async (id: string) => {
    if (id.startsWith('derived-')) {
      showToast('Data prevista do lote: altere as datas diretamente no lote.');
      return;
    }
    if (!confirm('Deseja realmente remover este manejo agendado?')) return;
    const ok = await deleteManagementEvent(id);
    if (ok) {
      showToast('Manejo removido com sucesso!');
      setSelectedEvent(null);
      await loadData(true);
    } else {
      showToast('Erro ao remover manejo.');
    }
  };

  // Confirmar e Executar Reagendamento (Drag & Drop ou Manual)
  const handleExecuteReschedule = async () => {
    if (!rescheduleTarget) return;
    if (rescheduleTarget.event.id.startsWith('derived-')) {
      setRescheduleTarget(null);
      showToast('Data prevista do lote: altere as datas diretamente no lote.');
      return;
    }
    setRescheduling(true);
    try {
      const res = await rescheduleManagementEvent({
        eventId: rescheduleTarget.event.id,
        newDate: rescheduleTarget.newDate,
        shiftSubsequentSteps: rescheduleTarget.event.step_code === 'D0' ? shiftSubsequent : false,
      });

      if (res.success) {
        showToast(
          `Manejo [${rescheduleTarget.event.step_code}] reagendado com sucesso para ${formatDateBR(rescheduleTarget.newDate)}!`
        );
        setRescheduleTarget(null);
        if (selectedEvent?.id === rescheduleTarget.event.id) {
          setSelectedEvent(null);
        }
        await loadData(true);
      } else {
        showToast(res.error || 'Erro ao reagendar manejo.');
      }
    } catch (e: unknown) {
      console.error('Erro ao reagendar evento:', e);
      showToast('Erro inesperado ao reagendar.');
    } finally {
      setRescheduling(false);
    }
  };

  // Abrir confirmação de reagendamento a partir do modal de detalhes
  const handleSaveDetailDateChange = () => {
    if (!selectedEvent || !editDetailDate || editDetailDate === selectedEvent.planned_date) return;
    const delta = getDaysDifference(selectedEvent.planned_date, editDetailDate);
    setRescheduleTarget({
      event: selectedEvent,
      oldDate: selectedEvent.planned_date,
      newDate: editDetailDate,
      dayDelta: delta,
    });
    setShiftSubsequent(true);
  };

  // Cálculo dos dias do mês
  const year = currentDate.getFullYear();
  const month = currentDate.getMonth();
  const formattedMonthYear = `${MONTH_NAMES[month]} de ${year}`;
  const todayStr = getTodayDateString();

  // Grid de dias do mês (com preenchimento de semanas completas)
  const monthGridDays = useMemo(() => {
    const firstDayIndex = new Date(year, month, 1).getDay();
    const totalDaysInMonth = new Date(year, month + 1, 0).getDate();
    const prevMonthLastDay = new Date(year, month, 0).getDate();
    
    const days: { date: Date; isCurrentMonth: boolean; dateStr: string; dayNum: number }[] = [];

    // Preenchimento do mês anterior
    for (let i = firstDayIndex - 1; i >= 0; i--) {
      const d = new Date(year, month - 1, prevMonthLastDay - i);
      const yyyy = d.getFullYear();
      const mm = String(d.getMonth() + 1).padStart(2, '0');
      const dd = String(d.getDate()).padStart(2, '0');
      days.push({ date: d, isCurrentMonth: false, dateStr: `${yyyy}-${mm}-${dd}`, dayNum: prevMonthLastDay - i });
    }

    // Dias do mês atual
    for (let i = 1; i <= totalDaysInMonth; i++) {
      const d = new Date(year, month, i);
      const yyyy = d.getFullYear();
      const mm = String(d.getMonth() + 1).padStart(2, '0');
      const dd = String(d.getDate()).padStart(2, '0');
      days.push({ date: d, isCurrentMonth: true, dateStr: `${yyyy}-${mm}-${dd}`, dayNum: i });
    }

    // Preenchimento do próximo mês
    const remaining = (7 - (days.length % 7)) % 7;
    for (let i = 1; i <= remaining; i++) {
      const d = new Date(year, month + 1, i);
      const yyyy = d.getFullYear();
      const mm = String(d.getMonth() + 1).padStart(2, '0');
      const dd = String(d.getDate()).padStart(2, '0');
      days.push({ date: d, isCurrentMonth: false, dateStr: `${yyyy}-${mm}-${dd}`, dayNum: i });
    }

    return days;
  }, [year, month]);

  // Derivar manejos previstos a partir das datas dos lotes quando ainda não houver evento em management_events
  const effectiveEvents = useMemo<ManagementEvent[]>(() => {
    const existingKeys = new Set<string>();
    for (const ev of events) {
      if (ev.lot_id && ev.step_code) {
        existingKeys.add(`${ev.lot_id}::${ev.step_code.toUpperCase()}`);
      }
    }

    const derived: ManagementEvent[] = [];
    for (const lot of lots) {
      if (!lot.start_date) continue;
      const baseFarm = farms.find((f) => f.id === lot.farm_id);
      const farmRef = { id: lot.farm_id, name: lot.farm_name || baseFarm?.name || 'Fazenda' };
      const lotInfo = {
        code: lot.code,
        farm_id: lot.farm_id,
        farms: farmRef,
      };

      const candidates: Array<{ code: string; name: string; date: string | null }> = [
        { code: 'D0', name: 'D0 — Início / Implante (previsto pelo lote)', date: lot.start_date },
        { code: 'IA', name: 'IA — Inseminação Artificial (previsto pelo lote)', date: lot.ia_planned_date },
        { code: 'DG', name: 'DG — Diagnóstico de Gestação (previsto pelo lote)', date: lot.dg_planned_date },
      ];

      for (const c of candidates) {
        if (!c.date) continue;
        const key = `${lot.id}::${c.code}`;
        if (existingKeys.has(key)) continue;
        derived.push({
          id: `derived-${lot.id}-${c.code}`,
          farm_id: lot.farm_id,
          lot_id: lot.id,
          title: `${c.code} • ${lot.code}`,
          event_type: 'lote',
          step_code: c.code,
          step_name: c.name,
          planned_date: c.date,
          execution_date: null,
          start_time: null,
          end_time: null,
          animals_worked_count: lot.worked_qty || 0,
          losses_count: 0,
          responsible_name: lot.responsible_name || null,
          status: 'pendente',
          notes: 'Data prevista a partir do cadastro do lote.',
          iatf_lots: lotInfo,
          farms: farmRef,
        });
      }
    }

    return [...events, ...derived];
  }, [events, lots, farms]);

  // Filtragem dos eventos
  const filteredEvents = useMemo(() => {
    return effectiveEvents.filter(ev => {
      const isAvulso = ev.event_type === 'avulso' || !ev.lot_id;

      // Filtro de etapa ou tipo
      if (filterStep !== 'ALL') {
        if (filterStep === 'RETIRADA') {
          if (!['D7', 'D8', 'D9'].includes(ev.step_code)) return false;
        } else if (filterStep === 'AVULSO') {
          if (!isAvulso) return false;
        } else if (ev.step_code !== filterStep) {
          return false;
        }
      }

      // Filtro de status
      if (filterStatus === 'pendente' && ev.status === 'concluido') return false;
      if (filterStatus === 'concluido' && ev.status !== 'concluido') return false;

      // Busca de texto
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const lotCode = ev.iatf_lots?.code?.toLowerCase() || '';
        const title = (ev.title || ev.step_name || '').toLowerCase();
        const farmName = (ev.farms?.name || ev.iatf_lots?.farms?.name || '').toLowerCase();
        const resp = ev.responsible_name?.toLowerCase() || '';
        const notes = ev.notes?.toLowerCase() || '';
        const step = ev.step_code?.toLowerCase() || '';

        const match = lotCode.includes(q) || title.includes(q) || farmName.includes(q) || resp.includes(q) || notes.includes(q) || step.includes(q);
        if (!match) return false;
      }

      return true;
    });
  }, [effectiveEvents, filterStep, filterStatus, searchQuery]);

  const nearestOtherMonthEvent = useMemo(() => {
    const currentMonthPrefix = `${year}-${String(month + 1).padStart(2, '0')}`;
    const others = filteredEvents.filter((ev) => !ev.planned_date.startsWith(currentMonthPrefix));
    if (others.length === 0) return null;
    const sorted = [...others].sort((a, b) => a.planned_date.localeCompare(b.planned_date));
    const upcoming = sorted.find((ev) => ev.planned_date >= todayStr);
    return upcoming || sorted[sorted.length - 1];
  }, [filteredEvents, year, month, todayStr]);

  // Agrupamento de eventos por data
  const eventsByDate = useMemo(() => {
    const map = new Map<string, ManagementEvent[]>();
    filteredEvents.forEach(ev => {
      const list = map.get(ev.planned_date) || [];
      list.push(ev);
      map.set(ev.planned_date, list);
    });
    return map;
  }, [filteredEvents]);

  // Totais analíticos do mês atual
  const monthStats = useMemo(() => {
    const currentMonthPrefix = `${year}-${String(month + 1).padStart(2, '0')}`;
    const monthEvents = filteredEvents.filter(ev => ev.planned_date.startsWith(currentMonthPrefix));

    const total = monthEvents.length;
    const iaCount = monthEvents.filter(ev => ev.step_code === 'IA').length;
    const dgCount = monthEvents.filter(ev => ['DG', 'DG1', 'DG2'].includes(ev.step_code)).length;
    const d0Count = monthEvents.filter(ev => ev.step_code === 'D0').length;
    const avulsoCount = monthEvents.filter(ev => ev.event_type === 'avulso' || !ev.lot_id).length;
    const concludedCount = monthEvents.filter(ev => ev.status === 'concluido').length;
    const totalAnimalsWorked = monthEvents.reduce((acc, ev) => acc + (ev.animals_worked_count || 0), 0);

    return {
      total,
      iaCount,
      dgCount,
      d0Count,
      avulsoCount,
      concludedCount,
      totalAnimalsWorked,
    };
  }, [filteredEvents, year, month]);

  return (
    <div className="space-y-5 pb-12">
      {/* Toast Notification */}
      {toastMessage && (
        <div className="fixed bottom-6 right-6 z-50 bg-emerald-600 text-slate-950 font-bold px-5 py-3 rounded-2xl shadow-2xl flex items-center gap-2 border border-emerald-400 animate-in fade-in slide-in-from-bottom-4">
          <Check className="w-5 h-5" />
          <span>{toastMessage}</span>
        </div>
      )}

      {/* 1. Header Integrado com Navegação de Mês e Seletor de Fazenda */}
      <div className="glass-card bg-slate-900/90 p-5 rounded-2xl border border-slate-800 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5">
              <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 flex items-center justify-center font-black shadow-inner">
                <Calendar className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-lg font-bold text-white flex items-center gap-2">
                  Visão Mensal
                  <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                    {formattedMonthYear}
                  </span>
                </h2>
                <p className="text-xs text-slate-400">
                  Planejamento de protocolos e serviços de campo com datas previstas dos lotes.
                </p>
              </div>
            </div>
          </div>

          {/* Controles de Navegação de Mês */}
          <div className="flex flex-wrap items-center gap-2.5">
            {/* Botão de Alertas Push (Véspera dos Manejos) */}
            <AgendaPushAlertButton onFeedback={showToast} />

            {/* Seletor de Fazenda */}
            <div className="flex items-center gap-1.5 bg-slate-950 px-3 py-1.5 rounded-xl border border-slate-800 text-xs">
              <Building2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <select
                value={selectedFarmId}
                onChange={(e) => setSelectedFarmId(e.target.value)}
                className="bg-transparent text-slate-200 font-semibold focus:outline-none cursor-pointer"
              >
                <option value="all">Todas as Fazendas (Integrada)</option>
                {farms.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
            </div>

            {/* Navegador de Mês */}
            <div className="flex items-center bg-slate-950 p-1 rounded-xl border border-slate-800">
              <button
                onClick={goPrevMonth}
                title="Mês Anterior"
                className="p-1.5 hover:bg-slate-800 text-slate-300 hover:text-white rounded-lg transition-colors cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              
              <button
                onClick={goToday}
                title="Ir para o mês atual"
                className="px-3 py-1 text-xs font-bold text-slate-200 hover:text-emerald-400 hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
              >
                Hoje
              </button>

              <button
                onClick={goNextMonth}
                title="Próximo Mês"
                className="p-1.5 hover:bg-slate-800 text-slate-300 hover:text-white rounded-lg transition-colors cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>

            {/* Mês e Ano Atual em Destaque */}
            <span className="text-base font-extrabold text-white px-2 tracking-wide font-sans">
              {formattedMonthYear}
            </span>

            {/* Botão Novo Agendamento */}
            <button
              onClick={() => openCreateForDate(todayStr)}
              className="bg-emerald-600 hover:bg-emerald-500 text-slate-950 font-bold px-3.5 py-2 rounded-xl text-xs flex items-center gap-1.5 transition-all cursor-pointer shadow-md ml-auto lg:ml-0"
            >
              <Plus className="w-4 h-4" />
              <span>Novo Manejo</span>
            </button>
          </div>
        </div>

        {/* 2. Resumo KPI do Mês Consolidado */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 pt-2 border-t border-slate-800/80">
          <div className="bg-slate-950/70 p-3 rounded-xl border border-slate-800/70 flex items-center justify-between">
            <div>
              <span className="text-[10px] uppercase font-bold text-slate-400 tracking-wider">Manejos no Mês</span>
              <p className="text-xl font-black text-white font-mono mt-0.5">{monthStats.total}</p>
            </div>
            <div className="w-8 h-8 rounded-lg bg-slate-800 text-slate-300 flex items-center justify-center">
              <Calendar className="w-4 h-4" />
            </div>
          </div>

          <div className="bg-slate-950/70 p-3 rounded-xl border border-slate-800/70 flex items-center justify-between">
            <div>
              <span className="text-[10px] uppercase font-bold text-emerald-400 tracking-wider">Inseminações (IA)</span>
              <p className="text-xl font-black text-emerald-400 font-mono mt-0.5">{monthStats.iaCount}</p>
            </div>
            <div className="w-8 h-8 rounded-lg bg-emerald-500/15 text-emerald-400 flex items-center justify-center">
              <Syringe className="w-4 h-4" />
            </div>
          </div>

          <div className="bg-slate-950/70 p-3 rounded-xl border border-slate-800/70 flex items-center justify-between">
            <div>
              <span className="text-[10px] uppercase font-bold text-amber-400 tracking-wider">Diagnósticos (DG)</span>
              <p className="text-xl font-black text-amber-400 font-mono mt-0.5">{monthStats.dgCount}</p>
            </div>
            <div className="w-8 h-8 rounded-lg bg-amber-500/15 text-amber-400 flex items-center justify-center">
              <Microscope className="w-4 h-4" />
            </div>
          </div>

          <div className="bg-slate-950/70 p-3 rounded-xl border border-slate-800/70 flex items-center justify-between">
            <div>
              <span className="text-[10px] uppercase font-bold text-sky-400 tracking-wider">Implantes (D0)</span>
              <p className="text-xl font-black text-sky-400 font-mono mt-0.5">{monthStats.d0Count}</p>
            </div>
            <div className="w-8 h-8 rounded-lg bg-sky-500/15 text-sky-400 flex items-center justify-center">
              <Layers className="w-4 h-4" />
            </div>
          </div>

          <div className="bg-slate-950/70 p-3 rounded-xl border border-slate-800/70 col-span-2 sm:col-span-1 flex items-center justify-between">
            <div>
              <span className="text-[10px] uppercase font-bold text-teal-400 tracking-wider">Animais Trabalhados</span>
              <p className="text-xl font-black text-teal-300 font-mono mt-0.5">{monthStats.totalAnimalsWorked}</p>
            </div>
            <div className="w-8 h-8 rounded-lg bg-teal-500/15 text-teal-400 flex items-center justify-center">
              <CheckCircle2 className="w-4 h-4" />
            </div>
          </div>
        </div>
      </div>

      {/* 3. Barra de Filtros Rápidos */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-900/60 p-3 rounded-xl border border-slate-800 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          {/* Busca por texto */}
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              placeholder="Buscar lote, fazenda, responsável..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="bg-slate-950 border border-slate-800 text-white pl-8 pr-3 py-1.5 rounded-lg text-xs focus:outline-none focus:border-emerald-500 w-52 sm:w-64"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Filtro de Etapa */}
          <div className="flex items-center gap-1 bg-slate-950 p-1 rounded-lg border border-slate-800">
            <button
              onClick={() => setFilterStep('ALL')}
              className={`px-2.5 py-1 rounded-md font-semibold transition-all ${filterStep === 'ALL' ? 'bg-emerald-500 text-slate-950' : 'text-slate-400 hover:text-white'}`}
            >
              Todos
            </button>
            <button
              onClick={() => setFilterStep('D0')}
              className={`px-2 py-1 rounded-md font-semibold transition-all ${filterStep === 'D0' ? 'bg-sky-500 text-slate-950' : 'text-slate-400 hover:text-sky-300'}`}
            >
              D0
            </button>
            <button
              onClick={() => setFilterStep('RETIRADA')}
              className={`px-2 py-1 rounded-md font-semibold transition-all ${filterStep === 'RETIRADA' ? 'bg-purple-500 text-white' : 'text-slate-400 hover:text-purple-300'}`}
            >
              D8/D9
            </button>
            <button
              onClick={() => setFilterStep('IA')}
              className={`px-2 py-1 rounded-md font-semibold transition-all ${filterStep === 'IA' ? 'bg-emerald-500 text-slate-950' : 'text-slate-400 hover:text-emerald-300'}`}
            >
              IA
            </button>
            <button
              onClick={() => setFilterStep('DG')}
              className={`px-2 py-1 rounded-md font-semibold transition-all ${filterStep === 'DG' ? 'bg-amber-500 text-slate-950' : 'text-slate-400 hover:text-amber-300'}`}
            >
              DG
            </button>
            <button
              onClick={() => setFilterStep('AVULSO')}
              className={`px-2 py-1 rounded-md font-semibold transition-all flex items-center gap-1 ${filterStep === 'AVULSO' ? 'bg-violet-600 text-white' : 'text-slate-400 hover:text-violet-300'}`}
              title="Apenas Serviços Avulsos"
            >
              <Stethoscope className="w-3 h-3" />
              <span>Avulsos</span>
            </button>
          </div>

          {/* Filtro de Status */}
          <select
            value={filterStatus}
            onChange={(e) => setFilterStatus(e.target.value as 'all' | 'pendente' | 'concluido')}
            className="bg-slate-950 border border-slate-800 text-slate-300 px-2.5 py-1.5 rounded-lg focus:outline-none focus:border-emerald-500 cursor-pointer"
          >
            <option value="all">Todos os Status</option>
            <option value="pendente">Apenas Pendentes / Próximos</option>
            <option value="concluido">Apenas Concluídos</option>
          </select>
        </div>

        <button
          onClick={() => loadData(true)}
          className="text-slate-400 hover:text-white flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg hover:bg-slate-800 transition-colors cursor-pointer"
          title="Atualizar agenda"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-emerald-400' : ''}`} />
          <span>Atualizar</span>
        </button>
      </div>

      {/* Banner honesto quando o mês exibido não tem manejos */}
      {!loading && monthStats.total === 0 && (
        <div className="p-4 rounded-2xl bg-slate-900/80 border border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
          <div className="flex items-start gap-2.5 text-slate-300">
            <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            {nearestOtherMonthEvent ? (
              <span>
                Nenhum manejo previsto em <strong>{formattedMonthYear}</strong>. Há{' '}
                <strong>{filteredEvents.length}</strong> manejo(s) registrado(s) ou previsto(s) em outros meses.
              </span>
            ) : (
              <span>
                Ainda não há lotes ou manejos agendados para esta fazenda. Crie um lote ou agende um manejo.
              </span>
            )}
          </div>
          {nearestOtherMonthEvent && (
            <button
              type="button"
              onClick={() => {
                const parsed = new Date(`${nearestOtherMonthEvent.planned_date}T00:00:00`);
                if (!Number.isNaN(parsed.getTime())) setCurrentDate(parsed);
              }}
              className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-emerald-300 font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer"
            >
              <span>
                Ir para {formatDateBR(nearestOtherMonthEvent.planned_date)} ({nearestOtherMonthEvent.iatf_lots?.code || nearestOtherMonthEvent.step_code})
              </span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {/* 4. Grade do Calendário Mensal */}
      <div className="glass-card bg-slate-900/90 rounded-2xl border border-slate-800 overflow-hidden shadow-xl">
        {/* Cabeçalho dos Dias da Semana */}
        <div className="grid grid-cols-7 border-b border-slate-800 bg-slate-950/80 text-center">
          {WEEKDAY_NAMES_SHORT.map((dayName, idx) => (
            <div
              key={dayName}
              className={`py-2.5 text-xs font-bold tracking-wider uppercase ${idx === 0 || idx === 6 ? 'text-slate-500' : 'text-slate-300'}`}
            >
              {dayName}
            </div>
          ))}
        </div>

        {/* Células de Dias do Mês */}
        <div className="grid grid-cols-7 divide-x divide-y divide-slate-800/60 bg-slate-950/40 min-h-160">
          {monthGridDays.map((dayItem) => {
            const isToday = dayItem.dateStr === todayStr;
            const dayEvents = eventsByDate.get(dayItem.dateStr) || [];
            const isDragOverThisDay = dragOverDate === dayItem.dateStr;

            return (
              <div
                key={dayItem.dateStr}
                onClick={() => openCreateForDate(dayItem.dateStr)}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  if (dragOverDate !== dayItem.dateStr) {
                    setDragOverDate(dayItem.dateStr);
                  }
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                    if (dragOverDate === dayItem.dateStr) {
                      setDragOverDate(null);
                    }
                  }
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setDragOverDate(null);
                  if (draggingEvent && draggingEvent.planned_date !== dayItem.dateStr) {
                    const delta = getDaysDifference(draggingEvent.planned_date, dayItem.dateStr);
                    setRescheduleTarget({
                      event: draggingEvent,
                      oldDate: draggingEvent.planned_date,
                      newDate: dayItem.dateStr,
                      dayDelta: delta,
                    });
                    setShiftSubsequent(true);
                  }
                }}
                className={`min-h-27.5 sm:min-h-32.5 p-1.5 sm:p-2 flex flex-col justify-between transition-colors relative group cursor-pointer ${
                  isDragOverThisDay
                    ? 'ring-2 ring-emerald-400 bg-emerald-500/20 border-emerald-500 scale-[1.01] z-10'
                    : dayItem.isCurrentMonth
                    ? isToday
                      ? 'bg-emerald-500/4 ring-1 ring-inset ring-emerald-500/40'
                      : 'hover:bg-slate-850/50'
                    : 'bg-slate-950/70 text-slate-600 opacity-60 hover:opacity-100'
                }`}
              >
                {/* Header do Dia */}
                <div className="flex items-center justify-between mb-1">
                  <span
                    className={`text-xs font-mono font-bold w-6 h-6 rounded-full flex items-center justify-center transition-all ${
                      isToday
                        ? 'bg-emerald-500 text-slate-950 font-black shadow-md shadow-emerald-500/20'
                        : dayItem.isCurrentMonth
                        ? 'text-slate-300 group-hover:text-white'
                        : 'text-slate-600'
                    }`}
                  >
                    {dayItem.dayNum}
                  </span>

                  {dayEvents.length > 0 && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedDayView({ dateStr: dayItem.dateStr, events: dayEvents });
                      }}
                      title="Ver todos os manejos deste dia"
                      className="text-[10px] font-bold text-slate-400 hover:text-emerald-400 font-mono px-1.5 py-0.2 rounded bg-slate-900 hover:bg-slate-800 border border-slate-800 hover:border-emerald-500/40 transition-colors cursor-pointer"
                    >
                      {dayEvents.length} {dayEvents.length === 1 ? 'manejo' : 'manejos'}
                    </button>
                  )}
                </div>

                {/* Lista de Eventos no Dia */}
                <div className="space-y-1 flex-1 overflow-hidden">
                  {dayEvents.slice(0, 3).map((ev) => {
                    const isAvulso = ev.event_type === 'avulso' || !ev.lot_id;
                    const stepConf = STEP_COLORS[ev.step_code] || (isAvulso ? STEP_COLORS.SRV : STEP_COLORS.OUTRO);
                    const isConcluded = ev.status === 'concluido';
                    const farmId = ev.farm_id || ev.iatf_lots?.farm_id || '';
                    const farmName = ev.farms?.name || ev.iatf_lots?.farms?.name || (farms.find(f => f.id === farmId)?.name) || 'Fazenda';
                    const farmColors = farmColorMap.get(farmId) || {
                      text: 'text-emerald-300',
                      bg: 'bg-emerald-500/15',
                      border: 'border-emerald-500/30'
                    };
                    const isThisDragging = draggingEvent?.id === ev.id;

                    return (
                      <div
                        key={ev.id}
                        draggable={true}
                        onDragStart={(e) => {
                          e.stopPropagation();
                          setDraggingEvent(ev);
                          e.dataTransfer.setData('text/plain', ev.id);
                          e.dataTransfer.effectAllowed = 'move';
                        }}
                        onDragEnd={() => {
                          setDraggingEvent(null);
                          setDragOverDate(null);
                        }}
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedEvent(ev);
                        }}
                        title="Clique para detalhes ou arraste para outro dia para reagendar"
                        className={`text-[11px] p-1.5 rounded-lg border transition-all cursor-grab active:cursor-grabbing shadow-sm hover:scale-[1.02] ${stepConf.bg} ${stepConf.border} flex flex-col gap-0.5 ${
                          isThisDragging ? 'opacity-40 scale-95 border-dashed border-emerald-400' : ''
                        }`}
                      >
                        {/* Linha 1: Tag da Fazenda + Etapa/Tipo */}
                        <div className="flex items-center justify-between gap-1">
                          <span
                            className={`text-[9px] font-black uppercase tracking-wider px-1.5 py-0.2 rounded border truncate max-w-22.5 ${farmColors.bg} ${farmColors.text} ${farmColors.border}`}
                            title={`Fazenda: ${farmName}`}
                          >
                            {farmName}
                          </span>

                          <span className={`text-[10px] font-extrabold font-mono shrink-0 px-1 rounded ${stepConf.badge}`}>
                            {isAvulso ? (ev.step_code === 'SRV' ? 'SERVIÇO' : ev.step_code) : ev.step_code}
                          </span>
                        </div>

                        {/* Linha 2: Título do Serviço ou Código do Lote + Status */}
                        <div className="flex items-center justify-between gap-1 text-[10px] text-slate-300 pt-0.5">
                          <span 
                            className="truncate font-medium text-slate-200 flex items-center gap-1" 
                            title={isAvulso ? (ev.title || ev.step_name || 'Serviço Avulso') : ev.iatf_lots?.code}
                          >
                            {isAvulso && <Stethoscope className="w-3 h-3 text-violet-400 shrink-0" />}
                            <span className="truncate">{isAvulso ? (ev.title || ev.step_name || 'Serviço Avulso') : (ev.iatf_lots?.code || 'Lote')}</span>
                          </span>

                          {isConcluded ? (
                            <CheckCircle2 className="w-3 h-3 text-emerald-400 shrink-0" />
                          ) : (
                            <Clock className="w-3 h-3 text-slate-400 shrink-0" />
                          )}
                        </div>
                      </div>
                    );
                  })}

                  {/* Indicador se houver mais de 3 eventos */}
                  {dayEvents.length > 3 && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedDayView({ dateStr: dayItem.dateStr, events: dayEvents });
                      }}
                      className="w-full text-[10px] text-center font-bold text-emerald-400 bg-slate-900/90 hover:bg-emerald-500/20 py-0.5 rounded border border-slate-800 hover:border-emerald-500/50 transition-all cursor-pointer shadow-sm hover:scale-[1.02] flex items-center justify-center gap-1"
                      title={`Clique para ver todos os ${dayEvents.length} manejos deste dia`}
                    >
                      <span>+ {dayEvents.length - 3} mais</span>
                    </button>
                  )}
                </div>

                {/* Dica de clique para agendar */}
                <div className="opacity-0 group-hover:opacity-100 transition-opacity text-[9px] text-slate-500 text-center pt-0.5">
                  + agendar
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* ======================================================== */}
      {/* MODAL: DETALHES & CONCLUSÃO DO MANEJO */}
      {/* ======================================================== */}
      {selectedEvent && (() => {
        const isAvulso = selectedEvent.event_type === 'avulso' || !selectedEvent.lot_id;
        const eventFarmName = selectedEvent.farms?.name || selectedEvent.iatf_lots?.farms?.name || (farms.find(f => f.id === (selectedEvent.farm_id || selectedEvent.iatf_lots?.farm_id))?.name) || 'Fazenda';

        return (
          <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-md flex items-center justify-center p-4 overflow-y-auto">
            <div className="glass-card w-full max-w-lg rounded-3xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden animate-in fade-in my-auto">
              {/* Header Modal */}
              <div className="px-6 py-4 bg-slate-950/80 border-b border-slate-800 flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <span className={`text-xs font-extrabold px-2.5 py-1 rounded-lg ${STEP_COLORS[selectedEvent.step_code]?.badge || (isAvulso ? 'bg-violet-600 text-white' : 'bg-slate-700 text-white')}`}>
                    {isAvulso ? (selectedEvent.step_code === 'SRV' ? 'SERVIÇO' : selectedEvent.step_code) : selectedEvent.step_code}
                  </span>
                  <div>
                    <h3 className="text-base font-bold text-white flex items-center gap-2">
                      {isAvulso ? (selectedEvent.title || 'Serviço Veterinário Avulso') : (STEP_COLORS[selectedEvent.step_code]?.label || 'Manejo Operacional')}
                    </h3>
                    <p className="text-xs text-slate-400">
                      {isAvulso ? (
                        <span className="inline-flex items-center gap-1 text-violet-400 font-semibold">
                          <Stethoscope className="w-3.5 h-3.5" />
                          Serviço Avulso (Sem Lote)
                        </span>
                      ) : (
                        <>Lote: <strong className="text-emerald-400 font-mono">{selectedEvent.iatf_lots?.code}</strong></>
                      )}
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => setSelectedEvent(null)}
                  className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Corpo dos Detalhes */}
              <div className="p-6 space-y-4">
                {/* Informações Gerais */}
                <div className="grid grid-cols-2 gap-3 text-xs bg-slate-950/70 p-4 rounded-2xl border border-slate-800">
                  <div>
                    <span className="text-slate-400 block text-[11px]">Propriedade / Fazenda</span>
                    <p className="font-semibold text-white flex items-center gap-1.5 mt-0.5">
                      <Building2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      {eventFarmName}
                    </p>
                  </div>

                  <div>
                    <span className="text-slate-400 block text-[11px]">Data Planejada</span>
                    <p className="font-semibold text-white font-mono mt-0.5">
                      {selectedEvent.planned_date.split('-').reverse().join('/')}
                      {selectedEvent.start_time && ` às ${selectedEvent.start_time.slice(0, 5)}`}
                    </p>
                  </div>

                  <div>
                    <span className="text-slate-400 block text-[11px]">Status Operacional</span>
                    <span className={`inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full mt-1 ${
                      selectedEvent.status === 'concluido' 
                        ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30' 
                        : 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                    }`}>
                      {selectedEvent.status === 'concluido' ? <CheckCircle2 className="w-3 h-3" /> : <Clock className="w-3 h-3" />}
                      {selectedEvent.status === 'concluido' ? 'Concluído' : 'Pendente / Agendado'}
                    </span>
                  </div>

                  <div>
                    <span className="text-slate-400 block text-[11px]">Responsável</span>
                    <p className="font-semibold text-white flex items-center gap-1.5 mt-0.5">
                      <User className="w-3.5 h-3.5 text-slate-400" />
                      {selectedEvent.responsible_name || 'Equipe de Campo'}
                    </p>
                  </div>
                </div>

                {/* Alterar / Reagendar Data Diretamente */}
                <div className="p-3.5 bg-slate-950/80 rounded-2xl border border-slate-800 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold text-slate-300 flex items-center gap-1.5">
                      <CalendarDays className="w-3.5 h-3.5 text-emerald-400" />
                      Alterar / Reagendar Data
                    </span>
                    {selectedEvent.planned_date !== editDetailDate && editDetailDate && (
                      <span className="text-[10px] font-mono text-emerald-400 font-bold bg-emerald-500/10 px-2 py-0.5 rounded border border-emerald-500/20">
                        {getDaysDifference(selectedEvent.planned_date, editDetailDate) > 0 ? '+' : ''}
                        {getDaysDifference(selectedEvent.planned_date, editDetailDate)} dias
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="date"
                      value={editDetailDate}
                      onChange={(e) => setEditDetailDate(e.target.value)}
                      className="flex-1 bg-slate-900 border border-slate-700 text-white text-xs px-3 py-2 rounded-xl focus:outline-none focus:border-emerald-500 font-mono"
                    />
                    <button
                      type="button"
                      onClick={handleSaveDetailDateChange}
                      disabled={!editDetailDate || editDetailDate === selectedEvent.planned_date}
                      className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-slate-950 font-bold text-xs rounded-xl transition-all cursor-pointer flex items-center gap-1.5 shadow-sm"
                      title="Salvar nova data do procedimento"
                    >
                      <Check className="w-3.5 h-3.5 stroke-3" />
                      <span>Salvar Data</span>
                    </button>
                  </div>
                </div>

                {/* Botão de Atalho Direto para a Ficha do Lote */}
                {selectedEvent.lot_id && (
                  <Link
                    href={`/lots?lotId=${selectedEvent.lot_id}`}
                    className="w-full bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-300 font-bold py-2.5 px-4 rounded-2xl text-xs flex items-center justify-between transition-all border border-emerald-500/30 hover:border-emerald-500/60 shadow-sm group cursor-pointer"
                    title="Abrir a ficha completa deste lote com matrizes e curral"
                  >
                    <div className="flex items-center gap-2">
                      <Layers className="w-4 h-4 text-emerald-400 group-hover:scale-110 transition-transform" />
                      <span>Abrir Ficha do Lote (Ver Matrizes & Curral)</span>
                    </div>
                    <span className="flex items-center gap-1 text-[11px] text-emerald-400 font-semibold group-hover:translate-x-1 transition-transform">
                      <span>Ir para o Lote</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </span>
                  </Link>
                )}

                {selectedEvent.notes && (
                  <div className="p-3 bg-slate-950/50 rounded-xl border border-slate-800/80 text-xs text-slate-300">
                    <span className="text-[10px] text-slate-400 font-bold block mb-0.5">Observações:</span>
                    {selectedEvent.notes}
                  </div>
                )}

                {/* Se o evento estiver pendente: Formulário para concluir */}
                {selectedEvent.status !== 'concluido' ? (
                  <div className="bg-slate-950 p-4 rounded-2xl border border-slate-800 space-y-3">
                    <h4 className="text-xs font-bold text-white flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                      {isAvulso ? 'Registrar Execução do Serviço' : 'Registrar Execução no Curral'}
                    </h4>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-semibold text-slate-400 mb-1">
                          {isAvulso ? 'Animais Atendidos (Opcional)' : 'Fêmeas Trabalhadas *'}
                        </label>
                        <input
                          type="number"
                          min="0"
                          placeholder={isAvulso ? "Ex: 15 (ou 0 se visita)" : "Ex: 85"}
                          value={animalsWorked}
                          onChange={(e) => setAnimalsWorked(e.target.value)}
                          className="w-full bg-slate-900 border border-slate-700 text-white text-xs px-3 py-2 rounded-xl focus:outline-none focus:border-emerald-500 font-mono"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-400 mb-1">
                          Perdas / Falhas
                        </label>
                        <input
                          type="number"
                          min="0"
                          placeholder="0"
                          value={lossesCount}
                          onChange={(e) => setLossesCount(e.target.value)}
                          className="w-full bg-slate-900 border border-slate-700 text-white text-xs px-3 py-2 rounded-xl focus:outline-none focus:border-emerald-500 font-mono"
                        />
                      </div>
                    </div>

                    <button
                      onClick={handleCompleteSubmit}
                      disabled={completing || (!isAvulso && !animalsWorked)}
                      className="w-full bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-slate-950 font-bold py-2.5 rounded-xl text-xs flex items-center justify-center gap-2 transition-all cursor-pointer shadow-md"
                    >
                      {completing ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                      {completing ? 'Salvando...' : 'Confirmar Conclusão'}
                    </button>
                  </div>
                ) : (
                  <div className="p-3 bg-emerald-500/10 border border-emerald-500/20 rounded-xl text-xs text-emerald-300 flex items-center justify-between">
                    <span>Finalizado com {selectedEvent.animals_worked_count} animais registrados.</span>
                    {selectedEvent.execution_date && (
                      <span className="font-mono text-[11px]">
                        Executado em {selectedEvent.execution_date.split('-').reverse().join('/')}
                      </span>
                    )}
                  </div>
                )}

              {/* Botões do Rodapé */}
              <div className="flex items-center justify-between pt-2 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => handleDeleteEvent(selectedEvent.id)}
                  className="text-xs text-rose-400 hover:text-rose-300 flex items-center gap-1.5 p-2 rounded-lg hover:bg-rose-500/10 transition-colors cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                  <span>Excluir Agendamento</span>
                </button>

                <button
                  type="button"
                  onClick={() => setSelectedEvent(null)}
                  className="px-4 py-2 rounded-xl border border-slate-700 text-slate-300 hover:text-white text-xs cursor-pointer"
                >
                  Fechar
                </button>
              </div>
            </div>
          </div>
        </div>
      );
    })()}

      {/* ======================================================== */}
      {/* MODAL: LISTA COMPLETA DE MANEJOS DO DIA (+X MAIS) */}
      {/* ======================================================== */}
      {selectedDayView && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-md flex items-center justify-center p-4 overflow-y-auto">
          <div className="glass-card w-full max-w-xl rounded-3xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden animate-in fade-in my-auto">
            {/* Header Modal */}
            <div className="px-6 py-4 bg-slate-950/80 border-b border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 flex items-center justify-center font-black">
                  <Calendar className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-white flex items-center gap-2">
                    Manejos Agendados
                  </h3>
                  <p className="text-xs text-slate-400">
                    Dia <strong className="text-white font-mono">{selectedDayView.dateStr.split('-').reverse().join('/')}</strong> • <span className="text-emerald-400 font-semibold">{selectedDayView.events.length} {selectedDayView.events.length === 1 ? 'manejo' : 'manejos'}</span>
                  </p>
                </div>
              </div>
              <button
                onClick={() => setSelectedDayView(null)}
                className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800 transition-colors"
                title="Fechar"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Barra de ação rápida */}
            <div className="px-6 py-2.5 bg-slate-950/40 border-b border-slate-800 flex items-center justify-between text-xs">
              <span className="text-slate-400 text-[11px]">
                Toque em qualquer manejo para abrir seus detalhes ou dar baixa:
              </span>
              <button
                type="button"
                onClick={() => {
                  const targetDate = selectedDayView.dateStr;
                  setSelectedDayView(null);
                  openCreateForDate(targetDate);
                }}
                className="text-emerald-400 hover:text-emerald-300 font-semibold flex items-center gap-1 text-[11px] hover:underline"
              >
                <Plus className="w-3.5 h-3.5" />
                Novo Agendamento
              </button>
            </div>

            {/* Lista dos Manejos do Dia */}
            <div className="p-6 max-h-[60vh] overflow-y-auto space-y-2.5">
              {selectedDayView.events.map((ev) => {
                const isAvulso = ev.event_type === 'avulso' || !ev.lot_id;
                const stepConf = STEP_COLORS[ev.step_code] || (isAvulso ? STEP_COLORS.SRV : STEP_COLORS.OUTRO);
                const isConcluded = ev.status === 'concluido';
                const farmId = ev.farm_id || ev.iatf_lots?.farm_id || '';
                const farmName = ev.farms?.name || ev.iatf_lots?.farms?.name || (farms.find(f => f.id === farmId)?.name) || 'Fazenda';
                const farmColors = farmColorMap.get(farmId) || {
                  text: 'text-emerald-300',
                  bg: 'bg-emerald-500/15',
                  border: 'border-emerald-500/30'
                };

                return (
                  <div
                    key={ev.id}
                    onClick={() => {
                      setSelectedDayView(null);
                      setSelectedEvent(ev);
                    }}
                    className={`p-3.5 rounded-2xl border transition-all cursor-pointer shadow-sm hover:scale-[1.01] hover:border-emerald-500/50 bg-slate-950/70 ${stepConf.border} flex flex-col gap-2 group`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className={`text-[10px] font-extrabold font-mono px-2 py-0.5 rounded ${stepConf.badge}`}>
                          {isAvulso ? (ev.step_code === 'SRV' ? 'SERVIÇO' : ev.step_code) : ev.step_code}
                        </span>
                        <span className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded border ${farmColors.bg} ${farmColors.text} ${farmColors.border}`}>
                          {farmName}
                        </span>
                      </div>

                      <span className={`inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full ${
                        isConcluded 
                          ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30' 
                          : 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                      }`}>
                        {isConcluded ? <CheckCircle2 className="w-3 h-3" /> : <Clock className="w-3 h-3" />}
                        {isConcluded ? 'Concluído' : 'Pendente'}
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <h4 className="text-sm font-bold text-white group-hover:text-emerald-300 transition-colors flex items-center gap-1.5">
                          {isAvulso ? (
                            <>
                              <Stethoscope className="w-4 h-4 text-violet-400 shrink-0" />
                              <span>{ev.title || ev.step_name || 'Serviço Veterinário Avulso'}</span>
                            </>
                          ) : (
                            <>
                              <Layers className="w-4 h-4 text-sky-400 shrink-0" />
                              <span>Lote: <strong className="text-emerald-400 font-mono">{ev.iatf_lots?.code || 'Lote sem código'}</strong></span>
                            </>
                          )}
                        </h4>
                        <p className="text-xs text-slate-400 mt-0.5">
                          {isAvulso ? (ev.step_name || 'Serviço Veterinário') : (stepConf.label)}
                        </p>
                      </div>

                      <div className="text-right text-xs">
                        {ev.start_time && (
                          <p className="font-mono text-slate-300 flex items-center justify-end gap-1">
                            <Clock className="w-3 h-3 text-slate-500" />
                            {ev.start_time.slice(0, 5)}
                          </p>
                        )}
                        <p className="text-[11px] text-slate-400 mt-0.5">
                          {ev.responsible_name || 'Equipe de Campo'}
                        </p>
                      </div>
                    </div>

                    <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between text-[11px]">
                      {ev.lot_id ? (
                        <Link
                          href={`/lots?lotId=${ev.lot_id}`}
                          onClick={(e) => e.stopPropagation()}
                          title="Abrir a ficha completa deste lote com matrizes e curral"
                          className="inline-flex items-center gap-1 font-semibold text-emerald-400 hover:text-emerald-300 hover:underline cursor-pointer py-0.5"
                        >
                          <Layers className="w-3.5 h-3.5" />
                          <span>Ficha do Lote & Curral</span>
                          <ArrowRight className="w-3 h-3" />
                        </Link>
                      ) : (
                        <span className="text-slate-500 text-[10px]">Serviço Avulso</span>
                      )}

                      <div className="flex items-center gap-2">
                        {isConcluded ? (
                          <span className="text-emerald-400 font-mono text-[10px]">
                            {ev.animals_worked_count} trabalhados
                          </span>
                        ) : (
                          <span className="text-slate-400 group-hover:text-emerald-300 transition-colors text-[10px] font-medium">
                            Executar Manejo →
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Rodapé Modal */}
            <div className="px-6 py-3 bg-slate-950/80 border-t border-slate-800 flex justify-end">
              <button
                type="button"
                onClick={() => setSelectedDayView(null)}
                className="px-4 py-2 rounded-xl border border-slate-700 text-slate-300 hover:text-white text-xs cursor-pointer hover:bg-slate-800 transition-colors"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ======================================================== */}
      {/* MODAL: NOVO AGENDAMENTO DE MANEJO */}
      {/* ======================================================== */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-md flex items-center justify-center p-4 overflow-y-auto">
          <div className="glass-card w-full max-w-md rounded-3xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden animate-in fade-in my-auto">
            {/* Header Modal */}
            <div className="px-6 py-4 bg-slate-950/80 border-b border-slate-800 flex items-center justify-between">
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <Plus className="w-5 h-5 text-emerald-400" />
                Agendar Novo Manejo
              </h3>
              <button
                onClick={() => setShowCreateModal(false)}
                className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Alternador de Modo: Lote vs Serviço Avulso */}
            <div className="p-4 bg-slate-950/60 border-b border-slate-800 flex gap-2">
              <button
                type="button"
                onClick={() => {
                  setCreateMode('lote');
                  setCreateStepCode('D0');
                }}
                className={`flex-1 py-2 px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                  createMode === 'lote'
                    ? 'bg-emerald-500 text-slate-950 shadow-md shadow-emerald-500/20'
                    : 'bg-slate-900 text-slate-400 hover:text-white border border-slate-800'
                }`}
              >
                <Layers className="w-3.5 h-3.5" />
                <span>Manejo de Lote (IATF)</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setCreateMode('avulso');
                  setCreateStepCode('SRV');
                  if (!createTitle) setCreateTitle('Exame Andrológico');
                  if (!createFarmId && farms.length > 0) {
                    setCreateFarmId(selectedFarmId !== 'all' ? selectedFarmId : farms[0].id);
                  }
                }}
                className={`flex-1 py-2 px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                  createMode === 'avulso'
                    ? 'bg-violet-600 text-white shadow-md shadow-violet-500/20'
                    : 'bg-slate-900 text-slate-400 hover:text-white border border-slate-800'
                }`}
              >
                <Stethoscope className="w-3.5 h-3.5" />
                <span>Serviço Avulso</span>
              </button>
            </div>

            <form onSubmit={handleCreateSubmit} className="p-6 space-y-4">
              {/* MODO 1: MANEJO DE LOTE */}
              {createMode === 'lote' ? (
                <>
                  {/* Lote Alvo */}
                  <div>
                    <label className="block text-xs font-semibold text-slate-400 mb-1">
                      Lote de IATF *
                    </label>
                    {lots.length === 0 ? (
                      <p className="text-xs text-amber-400 bg-amber-500/10 p-2.5 rounded-xl border border-amber-500/20">
                        Nenhum lote ativo cadastrado nesta seleção. Crie um lote na tela de Lotes ou use a aba &quot;Serviço Avulso&quot; acima.
                      </p>
                    ) : (
                      <select
                        required
                        value={createLotId}
                        onChange={(e) => setCreateLotId(e.target.value)}
                        className="w-full bg-slate-950 border border-slate-700 text-white text-xs px-3 py-2.5 rounded-xl focus:outline-none focus:border-emerald-500 cursor-pointer"
                      >
                        {lots.map((l) => {
                          const lotFarm = farms.find((f) => f.id === l.farm_id);
                          return (
                            <option key={l.id} value={l.id}>
                              {l.code} {lotFarm ? `— (${lotFarm.name})` : ''} • {l.worked_qty || 0} fêmeas
                            </option>
                          );
                        })}
                      </select>
                    )}
                  </div>

                  {/* Etapa */}
                  <div>
                    <label className="block text-xs font-semibold text-slate-400 mb-1">
                      Etapa do Protocolo *
                    </label>
                    <select
                      value={createStepCode}
                      onChange={(e) => setCreateStepCode(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-700 text-white text-xs px-3 py-2.5 rounded-xl focus:outline-none focus:border-emerald-500 cursor-pointer"
                    >
                      <option value="D0">D0 - Início do Protocolo / Implante de Progesterona</option>
                      <option value="D7">D7 - Retirada PGF</option>
                      <option value="D8">D8 - Retirada de Implante + Indutor de Ovulação</option>
                      <option value="D9">D9 - Retirada de Implante (Protocolo 9 dias)</option>
                      <option value="IA">IA - Inseminação Artificial em Tempo Fixo</option>
                      <option value="DG">DG - Diagnóstico de Gestação (30-45 dias)</option>
                      <option value="DG1">DG 1 - Diagnóstico Precoce</option>
                      <option value="DG2">DG 2 - Confirmação de Perda / Sexagem Fetal</option>
                      <option value="VAC">VAC - Vacinação Reprodutiva / Sanitária</option>
                      <option value="PES">PES - Pesagem e Avaliação de ECC</option>
                      <option value="OUTRO">OUTRO - Outro Manejo Operacional</option>
                    </select>
                  </div>
                </>
              ) : (
                /* MODO 2: SERVIÇO VETERINÁRIO AVULSO */
                <>
                  {/* Fazenda Vinculada (Obrigatória) */}
                  <div>
                    <label className="block text-xs font-semibold text-slate-400 mb-1">
                      Fazenda Vinculada *
                    </label>
                    <select
                      required
                      value={createFarmId || (selectedFarmId !== 'all' ? selectedFarmId : (farms[0]?.id || ''))}
                      onChange={(e) => setCreateFarmId(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-700 text-white text-xs px-3 py-2.5 rounded-xl focus:outline-none focus:border-violet-500 cursor-pointer"
                    >
                      {farms.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.name}
                        </option>
                      ))}
                    </select>
                    <span className="text-[10px] text-slate-500 mt-1 block">
                      O serviço fica registrado no histórico desta propriedade rural.
                    </span>
                  </div>

                  {/* Nome do Serviço */}
                  <div>
                    <label className="block text-xs font-semibold text-slate-400 mb-1">
                      Título / Tipo do Serviço *
                    </label>
                    <input
                      required
                      type="text"
                      placeholder="Ex: Exame Andrológico dos Touros"
                      value={createTitle}
                      onChange={(e) => setCreateTitle(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-700 text-white text-xs px-3 py-2 rounded-xl focus:outline-none focus:border-violet-500"
                    />

                    {/* Sugestões Rápidas */}
                    <div className="flex flex-wrap gap-1.5 mt-2">
                      {[
                        { title: 'Exame Andrológico', code: 'ANDR' },
                        { title: 'Visita Técnica Geral', code: 'VISITA' },
                        { title: 'Vacinação Geral', code: 'VAC' },
                        { title: 'Ultrassom Ginecológico Avulso', code: 'SRV' },
                        { title: 'Consultoria Nutricional', code: 'VISITA' },
                      ].map((sug) => (
                        <button
                          key={sug.title}
                          type="button"
                          onClick={() => {
                            setCreateTitle(sug.title);
                            setCreateStepCode(sug.code);
                          }}
                          className={`text-[10px] px-2 py-0.5 rounded-lg border transition-colors cursor-pointer ${
                            createTitle === sug.title
                              ? 'bg-violet-600/30 text-violet-300 border-violet-500/50'
                              : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-white'
                          }`}
                        >
                          + {sug.title}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Categoria do Serviço */}
                  <div>
                    <label className="block text-xs font-semibold text-slate-400 mb-1">
                      Categoria Operacional
                    </label>
                    <select
                      value={createStepCode}
                      onChange={(e) => setCreateStepCode(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-700 text-white text-xs px-3 py-2.5 rounded-xl focus:outline-none focus:border-violet-500 cursor-pointer"
                    >
                      <option value="SRV">SRV - Serviço Clínico / Veterinário Geral</option>
                      <option value="ANDR">ANDR - Exame Andrológico</option>
                      <option value="VISITA">VISITA - Visita Técnica / Consultoria</option>
                      <option value="VAC">VAC - Manejo Sanitário / Vacinação</option>
                      <option value="PES">PES - Pesagem / Avaliação de Escore</option>
                      <option value="OUTRO">OUTRO - Outro Procedimento</option>
                    </select>
                  </div>
                </>
              )}

              {/* Data e Hora */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-400 mb-1">
                    Data Planejada *
                  </label>
                  <input
                    required
                    type="date"
                    value={createDate}
                    onChange={(e) => setCreateDate(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-700 text-white text-xs px-3 py-2 rounded-xl focus:outline-none focus:border-emerald-500 font-mono"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-400 mb-1">
                    Horário de Início
                  </label>
                  <input
                    type="time"
                    value={createTime}
                    onChange={(e) => setCreateTime(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-700 text-white text-xs px-3 py-2 rounded-xl focus:outline-none focus:border-emerald-500 font-mono"
                  />
                </div>
              </div>

              {/* Responsável */}
              <div>
                <label className="block text-xs font-semibold text-slate-400 mb-1">
                  Veterinário / Responsável Técnico
                </label>
                <input
                  type="text"
                  value={createResponsible}
                  onChange={(e) => setCreateResponsible(e.target.value)}
                  placeholder="Ex: Dr. Samoel Duarte"
                  className="w-full bg-slate-950 border border-slate-700 text-white text-xs px-3 py-2 rounded-xl focus:outline-none focus:border-emerald-500"
                />
              </div>

              {/* Observações */}
              <div>
                <label className="block text-xs font-semibold text-slate-400 mb-1">
                  Observações Adicionais
                </label>
                <textarea
                  rows={2}
                  value={createNotes}
                  onChange={(e) => setCreateNotes(e.target.value)}
                  placeholder="Ex: Trazer eletroejaculador e lâminas para análise de motilidade."
                  className="w-full bg-slate-950 border border-slate-700 text-white text-xs px-3 py-2 rounded-xl focus:outline-none focus:border-emerald-500 resize-none"
                />
              </div>

              {/* Botões */}
              <div className="flex gap-3 pt-2">
                <button
                  type="submit"
                  disabled={creating || (createMode === 'lote' && !createLotId) || (createMode === 'avulso' && !createTitle.trim())}
                  className={`flex-1 disabled:opacity-50 text-slate-950 font-bold py-2.5 rounded-xl text-xs flex items-center justify-center gap-2 transition-all cursor-pointer shadow-md ${
                    createMode === 'avulso'
                      ? 'bg-violet-500 hover:bg-violet-400 text-white'
                      : 'bg-emerald-600 hover:bg-emerald-500 text-slate-950'
                  }`}
                >
                  {creating ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
                  {creating ? 'Salvando...' : (createMode === 'avulso' ? 'Agendar Serviço' : 'Salvar Manejo')}
                </button>
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="px-4 py-2.5 rounded-xl border border-slate-700 text-slate-400 hover:text-white text-xs cursor-pointer"
                >
                  Cancelar
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ======================================================== */}
      {/* MODAL: CONFIRMAR REAGENDAMENTO (DRAG & DROP / MANUAL)   */}
      {/* ======================================================== */}
      {rescheduleTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-md flex items-center justify-center p-4 overflow-y-auto">
          <div className="glass-card w-full max-w-md rounded-3xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden animate-in fade-in my-auto">
            {/* Header */}
            <div className="px-6 py-4 bg-slate-950/80 border-b border-slate-800 flex items-center justify-between">
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <CalendarDays className="w-5 h-5 text-emerald-400" />
                Confirmar Reagendamento
              </h3>
              <button
                type="button"
                onClick={() => setRescheduleTarget(null)}
                disabled={rescheduling}
                className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Conteúdo */}
            <div className="p-6 space-y-4">
              {/* Card do Procedimento */}
              <div className="p-4 rounded-2xl bg-slate-950/70 border border-slate-800 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className={`text-[10px] font-extrabold font-mono px-2 py-0.5 rounded ${
                    STEP_COLORS[rescheduleTarget.event.step_code]?.badge || 'bg-slate-800 text-white'
                  }`}>
                    {rescheduleTarget.event.step_code}
                  </span>
                  <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                    {rescheduleTarget.event.farms?.name || rescheduleTarget.event.iatf_lots?.farms?.name || 'Fazenda'}
                  </span>
                </div>

                <div className="text-sm font-bold text-white flex items-center gap-1.5">
                  {rescheduleTarget.event.lot_id ? (
                    <>
                      <Layers className="w-4 h-4 text-sky-400 shrink-0" />
                      <span>Lote: <strong className="text-emerald-400 font-mono">{rescheduleTarget.event.iatf_lots?.code || 'Lote'}</strong></span>
                    </>
                  ) : (
                    <>
                      <Stethoscope className="w-4 h-4 text-violet-400 shrink-0" />
                      <span>{rescheduleTarget.event.title || rescheduleTarget.event.step_name || 'Serviço Avulso'}</span>
                    </>
                  )}
                </div>
                <p className="text-xs text-slate-400">
                  {rescheduleTarget.event.step_name || STEP_COLORS[rescheduleTarget.event.step_code]?.label || 'Procedimento'}
                </p>
              </div>

              {/* Comparativo de Datas */}
              <div className="p-4 rounded-2xl bg-emerald-500/5 border border-emerald-500/20 flex items-center justify-between">
                <div>
                  <span className="block text-[10px] uppercase font-bold text-slate-400 mb-0.5">Data Atual</span>
                  <span className="text-sm font-mono text-slate-400 line-through">
                    {formatDateBR(rescheduleTarget.oldDate)}
                  </span>
                </div>

                <div className="flex flex-col items-center px-2">
                  <ArrowRight className="w-4 h-4 text-emerald-400" />
                  <span className={`text-[10px] font-mono font-bold mt-0.5 px-1.5 py-0.2 rounded ${
                    rescheduleTarget.dayDelta > 0 
                      ? 'text-emerald-400 bg-emerald-500/10' 
                      : rescheduleTarget.dayDelta < 0 
                      ? 'text-amber-400 bg-amber-500/10' 
                      : 'text-slate-400'
                  }`}>
                    {rescheduleTarget.dayDelta > 0 ? `+${rescheduleTarget.dayDelta}` : rescheduleTarget.dayDelta} {Math.abs(rescheduleTarget.dayDelta) === 1 ? 'dia' : 'dias'}
                  </span>
                </div>

                <div className="text-right">
                  <span className="block text-[10px] uppercase font-bold text-emerald-400 mb-0.5">Nova Data</span>
                  <span className="text-sm font-mono font-bold text-emerald-300">
                    {formatDateBR(rescheduleTarget.newDate)}
                  </span>
                </div>
              </div>

              {/* Opção especial para D0 (Deslocar protocolo completo) */}
              {rescheduleTarget.event.step_code === 'D0' && (
                <div className="p-3.5 rounded-2xl bg-slate-950/80 border border-slate-800 space-y-2">
                  <label className="flex items-start gap-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={shiftSubsequent}
                      onChange={(e) => setShiftSubsequent(e.target.checked)}
                      className="mt-0.5 w-4 h-4 rounded text-emerald-600 focus:ring-emerald-500 bg-slate-900 border-slate-700"
                    />
                    <div className="text-xs">
                      <span className="font-bold text-slate-200 block">
                        Deslocar também as etapas seguintes (D9, IA, DG)?
                      </span>
                      <span className="text-slate-400 text-[11px] leading-relaxed block mt-0.5">
                        Mantém o intervalo planejado do protocolo ajustando proporcionalmente ({rescheduleTarget.dayDelta > 0 ? `+${rescheduleTarget.dayDelta}` : rescheduleTarget.dayDelta} dias) as datas das próximas etapas deste lote.
                      </span>
                    </div>
                  </label>
                </div>
              )}

              {/* Alerta de Impacto em Cascata */}
              <div className="p-3 rounded-xl bg-slate-950/50 border border-slate-800/80 text-[11px] text-slate-400 space-y-1">
                <p className="flex items-center gap-1.5 text-slate-300 font-semibold">
                  <AlertCircle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  Sincronização em cascata:
                </p>
                <p className="leading-relaxed">
                  {rescheduleTarget.event.step_code === 'IA' ? (
                    'Esta mudança atualizará a data de IA no lote e em todas as matrizes inseminadas, recalculando a previsão de parto (295 dias) para animais prenhas.'
                  ) : rescheduleTarget.event.step_code === 'DG' ? (
                    'A data prevista do diagnóstico de gestação será atualizada na agenda e na ficha do lote.'
                  ) : rescheduleTarget.event.step_code === 'D0' ? (
                    'A data de início do lote será atualizada no cadastro do lote e na ficha de manejos.'
                  ) : (
                    'A alteração será propagada para a agenda, ficha do lote e banco de dados local e remoto.'
                  )}
                </p>
              </div>

              {/* Botões de Ação */}
              <div className="flex gap-3 pt-2">
                <button
                  type="button"
                  onClick={handleExecuteReschedule}
                  disabled={rescheduling}
                  className="flex-1 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-slate-950 font-bold py-2.5 rounded-xl text-xs flex items-center justify-center gap-2 transition-all cursor-pointer shadow-md"
                >
                  {rescheduling ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                  {rescheduling ? 'Reagendando...' : 'Confirmar Reagendamento'}
                </button>
                <button
                  type="button"
                  onClick={() => setRescheduleTarget(null)}
                  disabled={rescheduling}
                  className="px-4 py-2.5 rounded-xl border border-slate-700 text-slate-400 hover:text-white text-xs cursor-pointer"
                >
                  Cancelar
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
