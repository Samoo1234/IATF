'use client';

import { useEffect, useState, useCallback, useRef } from 'react';
import { 
  getAnimalsPaginated,
  getAnimalById,
  getAnimalHistory, 
  createAnimal, 
  updateAnimal, 
  deleteAnimal, 
  getFarms, 
  getBreeds, 
  getAnimalCategories, 
  type Animal, 
  type Farm, 
  type Breed, 
  type AnimalCategory 
} from '@/lib/db';
import { 
  Search, 
  Syringe, 
  Calendar, 
  MapPin, 
  RefreshCw, 
  ArrowRight, 
  Plus, 
  X, 
  CheckCircle2, 
  AlertCircle,
  Tag,
  Building2,
  Dna,
  Edit2,
  Trash2,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  ArrowUpDown
} from 'lucide-react';
import Link from 'next/link';
import { useActiveFarm } from '@/context/FarmContext';
import AnimalManagementModal, { type ManagementModalMode } from '@/components/AnimalManagementModal';

function getPageNumbers(current: number, total: number): (number | string)[] {
  if (total <= 5) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }
  if (current <= 3) {
    return [1, 2, 3, 4, '...', total];
  }
  if (current >= total - 2) {
    return [1, '...', total - 3, total - 2, total - 1, total];
  }
  return [1, '...', current - 1, current, current + 1, '...', total];
}

export default function AnimalsPage() {
  const { activeFarmId, activeFarm } = useActiveFarm();
  const [query, setQuery] = useState('');
  const [animals, setAnimals] = useState<Animal[]>([]);
  const [selectedAnimal, setSelectedAnimal] = useState<Animal | null>(null);
  const [history, setHistory] = useState<Record<string, unknown>[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(false);

  // Pagination state
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [totalCount, setTotalCount] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [selectedFarmFilter, setSelectedFarmFilter] = useState<string>(activeFarmId || 'all');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('asc');
  const listTopRef = useRef<HTMLDivElement>(null);

  // Aux state for creation & edit modal
  const [farms, setFarms] = useState<Farm[]>([]);
  const [breeds, setBreeds] = useState<Breed[]>([]);
  const [categories, setCategories] = useState<AnimalCategory[]>([]);
  const [showModal, setShowModal] = useState(false);
  const [editingAnimalId, setEditingAnimalId] = useState<string | null>(null);
  const [animalToDelete, setAnimalToDelete] = useState<{
    animal: Animal;
    hasRelations: boolean;
    lotCount?: number;
    mgmtCount?: number;
    message?: string;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [feedbackMsg, setFeedbackMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);

  // Individual management modal state
  const [mgmtModalOpen, setMgmtModalOpen] = useState(false);
  const [mgmtModalMode, setMgmtModalMode] = useState<ManagementModalMode>('start');

  // Form state
  const [animalForm, setAnimalForm] = useState({
    tag_number: '',
    rfid_number: '',
    farm_id: '',
    property_id: '',
    breed_id: '',
    category_id: '',
    reproductive_status: 'vazia',
    birth_date: '',
    status: 'active',
    notes: '',
  });

  const fetchAnimals = useCallback(
    async (
      targetPage = page,
      targetPageSize = pageSize,
      targetFarm = selectedFarmFilter,
      targetQuery = query,
      targetSortOrder = sortOrder,
      force = false
    ) => {
      setLoading(true);
      try {
        const res = await getAnimalsPaginated({
          page: targetPage,
          pageSize: targetPageSize,
          farmId: targetFarm === 'all' ? undefined : targetFarm,
          query: targetQuery.trim() || undefined,
          sortOrder: targetSortOrder,
          forceRefresh: force,
        });
        setAnimals(res.data);
        setTotalCount(res.totalCount);
        setTotalPages(res.totalPages);
        setPage(res.page);
      } catch (err) {
        console.error('Erro ao buscar matrizes paginadas:', err);
      } finally {
        setLoading(false);
      }
    },
    [page, pageSize, selectedFarmFilter, query, sortOrder]
  );

  const loadInitialData = useCallback(async () => {
    const [farmsList, breedsList, categoriesList] = await Promise.all([
      getFarms(),
      getBreeds(),
      getAnimalCategories(),
    ]);
    const sortedBreeds = breedsList.slice().sort((x, y) => {
      const xIsNelore = x.name.toLowerCase().includes('nelore');
      const yIsNelore = y.name.toLowerCase().includes('nelore');
      if (xIsNelore && !yIsNelore) return -1;
      if (!xIsNelore && yIsNelore) return 1;
      return x.name.localeCompare(y.name);
    });
    setFarms(farmsList);
    setBreeds(sortedBreeds);
    setCategories(categoriesList);

    const farmToUse = activeFarmId || farmsList[0]?.id || '';
    const activeFarmObj = farmsList.find((f) => f.id === farmToUse);
    const neloreBreed =
      sortedBreeds.find((b) => b.name.toLowerCase().includes('nelore'))?.id ||
      sortedBreeds[0]?.id ||
      '';
    setAnimalForm((f) => ({
      ...f,
      farm_id: farmToUse,
      property_id: activeFarmObj?.properties?.[0]?.id || '',
      breed_id: neloreBreed,
    }));
  }, [activeFarmId]);

  useEffect(() => {
    loadInitialData();
  }, [loadInitialData]);

  // Sincroniza o filtro de fazenda quando a fazenda ativa global é carregada ou alterada
  useEffect(() => {
    if (activeFarmId) {
      setSelectedFarmFilter(activeFarmId);
      setPage(1);
    }
  }, [activeFarmId]);

  // Carregamento paginado com debounce para busca
  useEffect(() => {
    const timer = setTimeout(() => {
      fetchAnimals(page, pageSize, selectedFarmFilter, query, sortOrder);
    }, query ? 300 : 0);
    return () => clearTimeout(timer);
  }, [page, pageSize, selectedFarmFilter, query, sortOrder, fetchAnimals]);

  const handleQueryChange = (val: string) => {
    setQuery(val);
    setPage(1);
  };

  const handleFarmFilterChange = (val: string) => {
    setSelectedFarmFilter(val);
    setPage(1);
  };

  const handlePageSizeChange = (val: number) => {
    setPageSize(val);
    setPage(1);
  };

  const handleSortToggle = () => {
    setSortOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    setPage(1);
  };

  const handlePageChange = (newPage: number) => {
    setPage(newPage);
    if (listTopRef.current) {
      listTopRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  async function selectAnimal(a: Animal) {
    setSelectedAnimal(a);
    setLoadingHistory(true);
    const h = await getAnimalHistory(a.id);
    setHistory(h as Record<string, unknown>[]);
    setLoadingHistory(false);
  }

  const handleFarmSelect = (farmId: string) => {
    const selected = farms.find((f) => f.id === farmId);
    setAnimalForm((f) => ({
      ...f,
      farm_id: farmId,
      property_id: selected?.properties?.[0]?.id || '',
    }));
  };

  const handleOpenCreateAnimal = () => {
    setEditingAnimalId(null);
    const farmToUse = activeFarmId || farms[0]?.id || '';
    const activeFarmObj = farms.find(f => f.id === farmToUse);
    const neloreBreed = breeds.find(b => b.name.toLowerCase().includes('nelore'))?.id || breeds[0]?.id || '';
    setAnimalForm({
      tag_number: '',
      rfid_number: '',
      farm_id: farmToUse,
      property_id: activeFarmObj?.properties?.[0]?.id || '',
      breed_id: neloreBreed,
      category_id: categories[0]?.id || '',
      reproductive_status: 'vazia',
      birth_date: '',
      status: 'active',
      notes: '',
    });
    setModalError(null);
    setShowModal(true);
  };

  const handleOpenEditAnimal = (a: Animal) => {
    setEditingAnimalId(a.id);
    const farmId = a.farm_id || (farms.find(f => f.name === a.farms?.name)?.id) || activeFarmId || farms[0]?.id || '';
    const propId = a.property_id || (farms.find(f => f.id === farmId)?.properties?.find(p => p.name === a.properties?.name)?.id) || '';
    const breedId = a.breed_id || (breeds.find(b => b.name === a.breeds?.name)?.id) || '';
    const catId = a.category_id || (categories.find(c => c.name === a.animal_categories?.name)?.id) || '';

    setAnimalForm({
      tag_number: a.tag_number || '',
      rfid_number: a.rfid_number || '',
      farm_id: farmId,
      property_id: propId,
      breed_id: breedId,
      category_id: catId,
      reproductive_status: a.reproductive_status || 'vazia',
      birth_date: a.birth_date ? String(a.birth_date).split('T')[0] : '',
      status: a.status || 'active',
      notes: a.notes || '',
    });
    setModalError(null);
    setShowModal(true);
  };

  const handleSaveAnimal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!animalForm.tag_number.trim() || !animalForm.farm_id) {
      setFeedbackMsg({ type: 'error', text: 'Preencha o número do brinco e selecione a fazenda.' });
      return;
    }

    setSaving(true);
    setFeedbackMsg(null);

    let res;
    if (editingAnimalId) {
      res = await updateAnimal(editingAnimalId, {
        tag_number: animalForm.tag_number,
        rfid_number: animalForm.rfid_number || null,
        farm_id: animalForm.farm_id,
        property_id: animalForm.property_id || null,
        breed_id: animalForm.breed_id || null,
        category_id: animalForm.category_id || null,
        reproductive_status: animalForm.reproductive_status,
        birth_date: animalForm.birth_date || null,
        status: animalForm.status,
        notes: animalForm.notes.trim() || null,
      });
    } else {
      res = await createAnimal({
        tag_number: animalForm.tag_number,
        rfid_number: animalForm.rfid_number || undefined,
        farm_id: animalForm.farm_id,
        property_id: animalForm.property_id || undefined,
        breed_id: animalForm.breed_id || undefined,
        category_id: animalForm.category_id || undefined,
        reproductive_status: animalForm.reproductive_status,
        status: animalForm.status,
        birth_date: animalForm.birth_date || undefined,
        notes: animalForm.notes.trim() || undefined,
      });
    }

    setSaving(false);

    if (res.success) {
      setModalError(null);
      setFeedbackMsg({
        type: 'success',
        text: editingAnimalId
          ? `Matriz Brinco ${animalForm.tag_number} atualizada com sucesso!`
          : `Matriz Brinco ${animalForm.tag_number} cadastrada com sucesso!`,
      });
      setShowModal(false);
      setEditingAnimalId(null);

      // Recarregar lista paginada
      await fetchAnimals(page, pageSize, selectedFarmFilter, query, sortOrder, true);
      setTimeout(() => setFeedbackMsg(null), 4000);
    } else {
      const errorText = res.error || (editingAnimalId ? 'Erro ao atualizar matriz.' : 'Erro ao cadastrar matriz.');
      setModalError(errorText);
      setFeedbackMsg({ type: 'error', text: errorText });
    }
  };

  const handleDeleteAnimal = async (a: Animal, force = false) => {
    if (!force) {
      if (!confirm(`Deseja realmente excluir a matriz Brinco "${a.tag_number}"?`)) return;
    }

    setSaving(true);
    const res = await deleteAnimal(a.id, force);
    setSaving(false);

    if (res.success) {
      setAnimalToDelete(null);
      setFeedbackMsg({ type: 'success', text: `Matriz Brinco "${a.tag_number}" excluída com sucesso!` });
      if (selectedAnimal?.id === a.id) {
        setSelectedAnimal(null);
      }
      await fetchAnimals(page, pageSize, selectedFarmFilter, query, sortOrder, true);
      setTimeout(() => setFeedbackMsg(null), 4000);
    } else if (res.hasRelations) {
      setAnimalToDelete({
        animal: a,
        hasRelations: true,
        lotCount: res.lotCount,
        mgmtCount: res.mgmtCount,
        message: res.error,
      });
    } else {
      setFeedbackMsg({ type: 'error', text: res.error || 'Erro ao excluir matriz.' });
    }
  };

  const handleInactivateAnimal = async (a: Animal) => {
    setSaving(true);
    const res = await updateAnimal(a.id, { status: 'inactive' });
    setSaving(false);
    setAnimalToDelete(null);

    if (res.success) {
      setFeedbackMsg({
        type: 'success',
        text: `Matriz Brinco "${a.tag_number}" marcada como inativa/descarte com sucesso! Histórico preservado.`,
      });
      if (selectedAnimal?.id === a.id) {
        setSelectedAnimal(null);
      }
      await fetchAnimals(page, pageSize, selectedFarmFilter, query, sortOrder, true);
      setTimeout(() => setFeedbackMsg(null), 4000);
    } else {
      setFeedbackMsg({ type: 'error', text: res.error || 'Erro ao inativar matriz.' });
    }
  };

  const statusColor = (s: string) =>
    s === 'prenha'
      ? 'bg-emerald-500/20 text-emerald-400 border-emerald-500/30'
      : s === 'inseminada'
      ? 'bg-blue-500/20 text-blue-400 border-blue-500/30'
      : s === 'descarte'
      ? 'bg-rose-500/20 text-rose-400 border-rose-500/30'
      : s === 'imatura'
      ? 'bg-amber-500/20 text-amber-400 border-amber-500/30'
      : 'bg-slate-800 text-slate-400 border-slate-700';

  const statusLabel = (s: string) =>
    s === 'prenha'
      ? 'Prenha'
      : s === 'inseminada'
      ? 'Inseminada'
      : s === 'descarte'
      ? 'Descarte'
      : s === 'imatura'
      ? 'Útero Infantil'
      : 'Vazia';

  const selectedFarmObj = farms.find((f) => f.id === animalForm.farm_id);
  const availableProperties = selectedFarmObj?.properties || [];

  return (
    <div className="space-y-6">
      {/* Toast Feedback */}
      {feedbackMsg && (
        <div
          className={`p-4 rounded-2xl border flex items-center gap-3 animate-in fade-in slide-in-from-top-2 ${
            feedbackMsg.type === 'success'
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
              : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
          }`}
        >
          {feedbackMsg.type === 'success' ? (
            <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
          ) : (
            <AlertCircle className="w-5 h-5 text-rose-400 shrink-0" />
          )}
          <span className="text-sm font-medium">{feedbackMsg.text}</span>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4 bg-slate-900/80 p-6 rounded-2xl border border-slate-800">
        <div>
          <h1 className="text-2xl font-bold text-white flex items-center gap-2">
            <Syringe className="w-6 h-6 text-emerald-400" />
            Matrizes & Rebanho Bovino
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            {loading ? (
              <span className="flex items-center gap-2">
                <RefreshCw className="w-3.5 h-3.5 animate-spin text-emerald-400" />
                Carregando matrizes...
              </span>
            ) : (
              <>
                <span className="font-semibold text-white">{totalCount}</span> {totalCount === 1 ? 'matriz' : 'matrizes'}
                {selectedFarmFilter === 'all' 
                  ? ' em todas as fazendas' 
                  : ` na ${farms.find((f) => f.id === selectedFarmFilter)?.name || activeFarm?.name || 'fazenda selecionada'}`}
              </>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {/* Filtro de Fazenda */}
          <div className="relative">
            <select
              value={selectedFarmFilter}
              onChange={(e) => handleFarmFilterChange(e.target.value)}
              className="bg-slate-950 border border-slate-700 text-white font-medium text-xs px-3 py-2.5 rounded-xl focus:outline-none focus:border-emerald-500 transition-all cursor-pointer"
            >
              <option value="all">🌐 Todas as Fazendas</option>
              {farms.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name} {f.id === activeFarmId ? '(Ativa)' : ''}
                </option>
              ))}
            </select>
          </div>

          {/* Campo de Busca */}
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Buscar brinco..."
              value={query}
              onChange={(e) => handleQueryChange(e.target.value)}
              className="bg-slate-950 border border-slate-700 text-white font-bold text-sm pl-9 pr-8 py-2.5 rounded-xl focus:outline-none focus:border-emerald-500 transition-all w-36 sm:w-52"
            />
            {query && (
              <button
                type="button"
                onClick={() => handleQueryChange('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                title="Limpar busca"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Seletor de Itens por Página */}
          <div className="flex items-center gap-1 bg-slate-950 p-1 rounded-xl border border-slate-800 text-xs">
            <span className="text-[10px] text-slate-500 uppercase px-1 font-bold hidden sm:inline">Pág:</span>
            {[25, 50, 100].map((size) => (
              <button
                key={size}
                type="button"
                onClick={() => handlePageSizeChange(size)}
                className={`px-2 py-1 rounded-lg font-semibold transition-all cursor-pointer ${
                  pageSize === size
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                    : 'text-slate-400 hover:text-white'
                }`}
                title={`Exibir ${size} matrizes por página`}
              >
                {size}
              </button>
            ))}
          </div>

          {/* Botão de Ordenação */}
          <button
            type="button"
            onClick={handleSortToggle}
            className="flex items-center gap-1.5 bg-slate-950 border border-slate-700 hover:border-slate-600 text-slate-300 hover:text-white px-3 py-2 rounded-xl text-xs font-semibold transition-all cursor-pointer"
            title={
              sortOrder === 'asc'
                ? 'Ordenação: Menor para o Maior (Clique para inverter)'
                : 'Ordenação: Maior para o Menor (Clique para inverter)'
            }
          >
            <ArrowUpDown className="w-3.5 h-3.5 text-emerald-400" />
            <span>{sortOrder === 'asc' ? 'Menor → Maior' : 'Maior → Menor'}</span>
          </button>

          <button
            onClick={handleOpenCreateAnimal}
            className="flex items-center gap-2 bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 text-slate-950 font-bold px-4 py-2.5 rounded-xl text-sm transition-all shadow-md shadow-emerald-500/20 cursor-pointer"
          >
            <Plus className="w-4 h-4 stroke-3" />
            <span>Cadastrar Matriz</span>
          </button>
        </div>
      </div>

      <div ref={listTopRef} className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Animals List / Search Results */}
        <div className="space-y-3">
          <div className="flex items-center justify-between px-1">
            <span className="text-xs font-bold text-slate-400 uppercase tracking-wider">
              {query ? 'Resultados da Busca' : 'Matrizes Cadastradas'}
            </span>
            <span className="text-xs text-slate-400 font-mono">
              {totalCount > 0 ? (
                <>
                  <span className="text-white font-semibold">{totalCount === 0 ? 0 : (page - 1) * pageSize + 1}–{Math.min(page * pageSize, totalCount)}</span> de <span className="text-white font-semibold">{totalCount}</span>
                </>
              ) : (
                '0 matrizes'
              )}
            </span>
          </div>

          {loading && (
            <div className="flex items-center justify-center gap-2 text-slate-400 text-sm py-8">
              <RefreshCw className="w-4 h-4 animate-spin text-emerald-400" />
              Carregando matrizes...
            </div>
          )}

          {!loading && query.length > 0 && animals.length === 0 && (
            <div className="glass-card p-6 rounded-2xl border border-slate-800 text-center space-y-2">
              <Search className="w-8 h-8 text-slate-600 mx-auto" />
              <p className="text-slate-400 text-sm">Nenhuma matriz encontrada para &quot;{query}&quot;.</p>
              <button
                onClick={() => {
                  setEditingAnimalId(null);
                  setModalError(null);
                  setAnimalForm((f) => ({ ...f, tag_number: query.trim() }));
                  setShowModal(true);
                }}
                className="text-xs text-emerald-400 hover:underline font-semibold mt-2 inline-block cursor-pointer"
              >
                + Cadastrar brinco &quot;{query}&quot; agora
              </button>
            </div>
          )}

          {!loading && animals.length === 0 && query.length === 0 && (
            <div className="glass-card p-8 rounded-2xl border border-slate-800 text-center space-y-3">
              <Syringe className="w-10 h-10 text-slate-600 mx-auto" />
              <p className="text-slate-300 font-medium text-sm">Nenhuma matriz cadastrada nesta seleção.</p>
              <p className="text-slate-500 text-xs">
                {selectedFarmFilter !== 'all'
                  ? 'Esta fazenda não possui matrizes ativas. Tente selecionar "Todas as Fazendas" para ver o rebanho completo.'
                  : 'Comece cadastrando suas fêmeas ou importe via planilha Excel.'}
              </p>
              <button
                onClick={handleOpenCreateAnimal}
                className="mt-2 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold px-4 py-2 rounded-xl text-xs cursor-pointer"
              >
                Cadastrar Primeira Matriz
              </button>
            </div>
          )}

          {animals.map((a) => (
            <div
              key={a.id}
              onClick={() => selectAnimal(a)}
              className={`glass-card p-4 rounded-2xl border transition-all cursor-pointer ${
                selectedAnimal?.id === a.id
                  ? 'border-emerald-500/50 bg-emerald-950/20 shadow-md shadow-emerald-500/10'
                  : 'border-slate-800 hover:border-slate-700 bg-slate-900/40 hover:bg-slate-900/80'
              }`}
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      selectAnimal(a);
                      setMgmtModalMode('start');
                      setMgmtModalOpen(true);
                    }}
                    title="Clique para abrir o manejo reprodutivo desta matriz"
                    className="w-10 h-10 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-400 border border-emerald-500/30 flex items-center justify-center font-black text-sm transition-all hover:scale-105 cursor-pointer"
                  >
                    {a.tag_number}
                  </button>
                  <div>
                    <p className="font-bold text-white text-sm">Brinco {a.tag_number}</p>
                    <p className="text-xs text-slate-400">
                      {a.breeds?.name ?? 'Raça N/D'} • {a.animal_categories?.name ?? 'Categoria N/D'}
                    </p>
                  </div>
                </div>
                <span className={`text-xs font-semibold px-2 py-0.5 rounded-full border ${statusColor(a.reproductive_status)}`}>
                  {statusLabel(a.reproductive_status)}
                </span>
              </div>
              {a.farms?.name && (
                <p className="text-xs text-slate-500 mt-2 flex items-center gap-1">
                  <MapPin className="w-3 h-3" /> {a.farms.name} {a.properties?.name ? `— ${a.properties.name}` : ''}
                </p>
              )}
            </div>
          ))}

          {/* Paginação */}
          {totalPages > 1 && (
            <div className="glass-card p-3 rounded-2xl border border-slate-800 space-y-2 mt-3">
              <div className="flex items-center justify-between text-xs text-slate-400 px-1">
                <span>
                  Página <span className="text-white font-bold">{page}</span> de <span className="text-white font-bold">{totalPages}</span>
                </span>
                <span className="text-slate-500 font-mono">
                  {totalCount} matrizes
                </span>
              </div>

              <div className="flex items-center justify-center gap-1">
                <button
                  type="button"
                  disabled={page <= 1 || loading}
                  onClick={() => handlePageChange(1)}
                  className="p-1.5 rounded-lg border border-slate-800 hover:bg-slate-800 text-slate-400 hover:text-white disabled:opacity-25 disabled:pointer-events-none transition-all cursor-pointer"
                  title="Primeira página"
                >
                  <ChevronsLeft className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  disabled={page <= 1 || loading}
                  onClick={() => handlePageChange(Math.max(1, page - 1))}
                  className="p-1.5 rounded-lg border border-slate-800 hover:bg-slate-800 text-slate-400 hover:text-white disabled:opacity-25 disabled:pointer-events-none transition-all cursor-pointer"
                  title="Página anterior"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>

                {/* Números das páginas */}
                <div className="flex items-center gap-1">
                  {getPageNumbers(page, totalPages).map((p, idx) =>
                    p === '...' ? (
                      <span key={`ellipsis-${idx}`} className="px-1.5 text-slate-600 select-none text-xs">
                        ...
                      </span>
                    ) : (
                      <button
                        key={`page-${p}`}
                        type="button"
                        disabled={loading}
                        onClick={() => handlePageChange(Number(p))}
                        className={`min-w-7 h-7 px-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                          page === p
                            ? 'bg-emerald-500 text-slate-950 shadow-md shadow-emerald-500/20'
                            : 'text-slate-400 hover:text-white hover:bg-slate-800 border border-slate-800'
                        }`}
                      >
                        {p}
                      </button>
                    )
                  )}
                </div>

                <button
                  type="button"
                  disabled={page >= totalPages || loading}
                  onClick={() => handlePageChange(Math.min(totalPages, page + 1))}
                  className="p-1.5 rounded-lg border border-slate-800 hover:bg-slate-800 text-slate-400 hover:text-white disabled:opacity-25 disabled:pointer-events-none transition-all cursor-pointer"
                  title="Próxima página"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  disabled={page >= totalPages || loading}
                  onClick={() => handlePageChange(totalPages)}
                  className="p-1.5 rounded-lg border border-slate-800 hover:bg-slate-800 text-slate-400 hover:text-white disabled:opacity-25 disabled:pointer-events-none transition-all cursor-pointer"
                  title="Última página"
                >
                  <ChevronsRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Animal Detail */}
        <div className="lg:col-span-2 space-y-4">
          {!selectedAnimal ? (
            <div className="glass-card p-12 rounded-2xl border border-slate-800 text-center space-y-3">
              <Syringe className="w-12 h-12 text-slate-700 mx-auto" />
              <h3 className="text-slate-300 font-bold text-base">Ficha Reprodutiva da Vaca / Matriz</h3>
              <p className="text-slate-500 text-sm max-w-md mx-auto">
                Selecione uma matriz na lista à esquerda para consultar todo o histórico de IATF, diagnósticos de gestação e previsão de parto.
              </p>
            </div>
          ) : (
            <>
              {/* Header Card */}
              <div className="glass-card p-6 rounded-2xl border border-slate-800 flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div className="flex items-center space-x-4">
                  <div className="w-16 h-16 rounded-2xl bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 flex items-center justify-center font-black text-2xl shadow-lg glow-emerald">
                    {selectedAnimal.tag_number}
                  </div>
                  <div>
                    <div className="flex items-center space-x-2">
                      <h2 className="text-2xl font-bold text-white">Brinco {selectedAnimal.tag_number}</h2>
                      <span className={`text-xs font-semibold px-3 py-0.5 rounded-full border ${statusColor(selectedAnimal.reproductive_status)}`}>
                        {statusLabel(selectedAnimal.reproductive_status)}
                      </span>
                    </div>
                    <p className="text-xs text-slate-400 mt-1">
                      {selectedAnimal.breeds?.name ?? 'Raça N/D'} • {selectedAnimal.animal_categories?.name ?? 'Categoria N/D'}
                      {selectedAnimal.rfid_number ? ` • RFID: ${selectedAnimal.rfid_number}` : ''}
                    </p>
                    {selectedAnimal.farms?.name && (
                      <p className="text-xs text-slate-500 flex items-center gap-1 mt-0.5">
                        <MapPin className="w-3 h-3" /> {selectedAnimal.farms.name} {selectedAnimal.properties?.name ? `— ${selectedAnimal.properties.name}` : ''}
                      </p>
                    )}
                    {selectedAnimal.notes && (
                      <p className="text-xs text-amber-300/90 mt-1.5 bg-amber-500/10 border border-amber-500/20 rounded-lg px-2.5 py-1 inline-block">
                        Obs: {selectedAnimal.notes}
                      </p>
                    )}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      setMgmtModalMode('start');
                      setMgmtModalOpen(true);
                    }}
                    className="flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-500 text-slate-950 font-bold px-3.5 py-2 rounded-xl text-xs transition-all shadow-md glow-emerald cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5 stroke-3" />
                    <span>Novo Manejo / Protocolo</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleOpenEditAnimal(selectedAnimal)}
                    className="flex items-center gap-1.5 text-xs font-semibold text-slate-300 hover:text-white bg-slate-800 hover:bg-slate-700 px-3.5 py-2 rounded-xl transition-colors cursor-pointer"
                    title="Editar dados da matriz"
                  >
                    <Edit2 className="w-3.5 h-3.5" />
                    <span>Editar</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleDeleteAnimal(selectedAnimal)}
                    className="flex items-center gap-1.5 text-xs font-semibold text-rose-400 hover:text-rose-300 bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/20 px-3.5 py-2 rounded-xl transition-colors cursor-pointer"
                    title="Excluir ou inativar matriz"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Excluir</span>
                  </button>

                  <Link
                    href={`/animals/${selectedAnimal.id}`}
                    className="flex items-center gap-1.5 text-xs font-semibold text-slate-300 hover:text-white bg-slate-800 hover:bg-slate-700 px-3 py-2 rounded-xl transition-colors"
                  >
                    Ficha da Vaca <ArrowRight className="w-3.5 h-3.5 text-emerald-400" />
                  </Link>
                </div>
              </div>

              {/* Timeline */}
              <div className="glass-card p-6 rounded-2xl border border-slate-800 space-y-4">
                <h3 className="text-lg font-bold text-white flex items-center gap-2">
                  <Calendar className="w-5 h-5 text-emerald-400" />
                  Linha do Tempo Reprodutiva
                </h3>

                {loadingHistory ? (
                  <div className="flex items-center gap-2 text-slate-400 text-sm py-4">
                    <RefreshCw className="w-4 h-4 animate-spin text-emerald-400" />
                    Carregando histórico...
                  </div>
                ) : history.length === 0 ? (
                  <p className="text-slate-400 text-sm py-4">Esta matriz ainda não participou de nenhum lote de IATF.</p>
                ) : (
                  <div className="relative pl-6 space-y-4 before:content-[''] before:absolute before:left-2.5 before:top-2 before:bottom-2 before:w-0.5 before:bg-slate-800">
                    {history.map((h: Record<string, unknown>, i) => {
                      const lot = h.iatf_lots as Record<string, unknown> | null;
                      const bull = h.bulls as Record<string, unknown> | null;
                      const season = lot?.reproductive_seasons as Record<string, unknown> | null;
                      const protocol = lot?.protocols as Record<string, unknown> | null;
                      const isPrenha = h.pregnancy_status === 'prenha';
                      return (
                        <div key={i} className="relative space-y-1">
                          <div className={`absolute -left-6 top-1.5 w-3.5 h-3.5 rounded-full border-2 ${
                            isPrenha ? 'bg-emerald-500 border-emerald-400' : 'bg-slate-700 border-slate-600'
                          }`} />
                          <div className="p-4 rounded-xl bg-slate-900/80 border border-slate-800 flex items-center justify-between">
                            <div>
                              <div className="flex items-center space-x-2">
                                <span className="font-bold text-white text-sm">{String(season?.name ?? '—')}</span>
                                <span className="text-xs px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono">{String(lot?.code ?? '—')}</span>
                                <span className="text-xs text-slate-400">({String(lot?.ia_planned_date ?? '—')})</span>
                              </div>
                              <p className="text-xs text-slate-300 mt-1">
                                Touro: <strong className="text-emerald-400">{String(bull?.name ?? '—')}</strong>
                                {protocol?.name != null && <> • Protocolo: {String(protocol.name)}</>}
                                {h.inseminator_name != null && <> • Inseminador: {String(h.inseminator_name)}</>}
                              </p>
                              {h.expected_parturition_date != null && (
                                <p className="text-xs text-emerald-400 mt-0.5">
                                  Prev. Parto: <strong>{String(h.expected_parturition_date)}</strong>
                                </p>
                              )}
                            </div>
                            <span className={`px-3 py-1 rounded-lg font-bold text-xs ${
                              isPrenha
                                ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                                : 'bg-slate-800 text-slate-400'
                            }`}>
                              {String(h.pregnancy_status === 'prenha' ? 'Prenha' : h.pregnancy_status === 'vazia' ? 'Vazia' : 'Pendente')}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* ===== MODAL CADASTRO & EDIÇÃO DE MATRIZ / VACA ===== */}
      {showModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="glass-card w-full max-w-xl rounded-3xl border border-slate-700 bg-slate-900 p-6 sm:p-8 space-y-6 animate-in fade-in zoom-in-95 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-800 pb-4">
              <div>
                <h3 className="text-xl font-bold text-white flex items-center gap-2">
                  <Syringe className="w-5 h-5 text-emerald-400" />
                  {editingAnimalId ? 'Editar Matriz (Vaca)' : 'Cadastrar Nova Matriz (Vaca)'}
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  {editingAnimalId
                    ? 'Altere os dados zootécnicos e cadastrais da matriz.'
                    : 'Adicione uma fêmea bovina ao rebanho para controle de IATF.'}
                </p>
              </div>
              <button
                onClick={() => {
                  setShowModal(false);
                  setEditingAnimalId(null);
                }}
                className="p-2 rounded-xl bg-slate-800 text-slate-400 hover:text-white hover:bg-slate-700 transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveAnimal} className="space-y-4">
              {modalError && (
                <div className="bg-rose-500/15 border border-rose-500/40 rounded-xl p-3.5 flex items-start gap-3 text-xs text-rose-200 animate-in fade-in slide-in-from-top-2">
                  <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                  <div className="flex-1">
                    <strong className="block text-rose-300 font-semibold mb-0.5">Aviso:</strong>
                    <span>{modalError}</span>
                  </div>
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 uppercase tracking-wider mb-1.5">
                    Número do Brinco *
                  </label>
                  <div className="relative">
                    <Tag className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      required
                      placeholder="Ex: 1001, 2045A"
                      value={animalForm.tag_number}
                      onChange={(e) => setAnimalForm((f) => ({ ...f, tag_number: e.target.value }))}
                      className="w-full bg-slate-950 border border-slate-700 text-white font-bold text-sm pl-9 pr-3 py-2.5 rounded-xl focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-300 uppercase tracking-wider mb-1.5">
                    RFID / Brinco Eletrônico
                  </label>
                  <input
                    type="text"
                    placeholder="Ex: 982 000 123 456"
                    value={animalForm.rfid_number}
                    onChange={(e) => setAnimalForm((f) => ({ ...f, rfid_number: e.target.value }))}
                    className="w-full bg-slate-950 border border-slate-700 text-white text-sm px-3 py-2.5 rounded-xl focus:outline-none focus:border-emerald-500 font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 uppercase tracking-wider mb-1.5">
                    Fazenda *
                  </label>
                  <div className="relative">
                    <Building2 className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <select
                      required
                      value={animalForm.farm_id}
                      onChange={(e) => handleFarmSelect(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-700 text-white text-sm pl-9 pr-3 py-2.5 rounded-xl focus:outline-none focus:border-emerald-500"
                    >
                      <option value="">Selecione a fazenda...</option>
                      {farms.map((f) => (
                        <option key={f.id} value={f.id}>{f.name}</option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-300 uppercase tracking-wider mb-1.5">
                    Retiro / Piquete
                  </label>
                  <div className="relative">
                    <MapPin className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <select
                      value={animalForm.property_id}
                      onChange={(e) => setAnimalForm((f) => ({ ...f, property_id: e.target.value }))}
                      className="w-full bg-slate-950 border border-slate-700 text-white text-sm pl-9 pr-3 py-2.5 rounded-xl focus:outline-none focus:border-emerald-500"
                    >
                      <option value="">Sem retiro específico</option>
                      {availableProperties.map((p) => (
                        <option key={p.id} value={p.id}>{p.name}</option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 uppercase tracking-wider mb-1.5">
                    Raça
                  </label>
                  <div className="relative">
                    <Dna className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <select
                      value={animalForm.breed_id}
                      onChange={(e) => setAnimalForm((f) => ({ ...f, breed_id: e.target.value }))}
                      className="w-full bg-slate-950 border border-slate-700 text-white text-sm pl-9 pr-3 py-2.5 rounded-xl focus:outline-none focus:border-emerald-500"
                    >
                      <option value="">Selecione a raça...</option>
                      {breeds.map((b) => (
                        <option key={b.id} value={b.id}>{b.name}</option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-300 uppercase tracking-wider mb-1.5">
                    Categoria Animal
                  </label>
                  <select
                    value={animalForm.category_id}
                    onChange={(e) => setAnimalForm((f) => ({ ...f, category_id: e.target.value }))}
                    className="w-full bg-slate-950 border border-slate-700 text-white text-sm px-3 py-2.5 rounded-xl focus:outline-none focus:border-emerald-500"
                  >
                    <option value="">Selecione a categoria...</option>
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 uppercase tracking-wider mb-1.5">
                    Status da Matriz
                  </label>
                  <select
                    value={animalForm.status}
                    onChange={(e) => setAnimalForm((f) => ({ ...f, status: e.target.value }))}
                    className="w-full bg-slate-950 border border-slate-700 text-white text-sm px-3 py-2.5 rounded-xl focus:outline-none focus:border-emerald-500"
                  >
                    <option value="active">Ativa no Rebanho</option>
                    <option value="inactive">Inativa / Descarte</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-300 uppercase tracking-wider mb-1.5">
                    Status Reprodutivo
                  </label>
                  <select
                    value={animalForm.reproductive_status}
                    onChange={(e) => setAnimalForm((f) => ({ ...f, reproductive_status: e.target.value }))}
                    className="w-full bg-slate-950 border border-slate-700 text-white text-sm px-3 py-2.5 rounded-xl focus:outline-none focus:border-emerald-500"
                  >
                    <option value="vazia">Vazia (Apta para IATF)</option>
                    <option value="inseminada">Inseminada</option>
                    <option value="prenha">Prenha</option>
                    <option value="descarte">Descarte</option>
                    <option value="imatura">Útero Infantil (Novilha Imatura)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-300 uppercase tracking-wider mb-1.5">
                    Data de Nascimento
                  </label>
                  <input
                    type="date"
                    value={animalForm.birth_date}
                    onChange={(e) => setAnimalForm((f) => ({ ...f, birth_date: e.target.value }))}
                    className="w-full bg-slate-950 border border-slate-700 text-white text-sm px-3 py-2.5 rounded-xl focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 uppercase tracking-wider mb-1.5">
                  Observação da Matriz (Opcional)
                </label>
                <textarea
                  rows={2}
                  placeholder="Ex: Triagem D0, útero infantil, descarte por idade/casco, marca a fogo..."
                  value={animalForm.notes}
                  onChange={(e) => setAnimalForm((f) => ({ ...f, notes: e.target.value }))}
                  className="w-full bg-slate-950 border border-slate-700 text-white text-sm px-3 py-2 rounded-xl focus:outline-none focus:border-emerald-500 resize-none"
                />
              </div>

              <div className="flex gap-3 pt-4 border-t border-slate-800">
                <button
                  type="submit"
                  disabled={saving}
                  className="flex-1 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-slate-950 font-bold px-4 py-3 rounded-xl transition-all shadow-lg glow-emerald flex items-center justify-center gap-2 text-sm cursor-pointer"
                >
                  {saving ? (
                    <RefreshCw className="w-4 h-4 animate-spin" />
                  ) : editingAnimalId ? (
                    <Edit2 className="w-4 h-4" />
                  ) : (
                    <Plus className="w-4 h-4 stroke-3" />
                  )}
                  {saving
                    ? editingAnimalId
                      ? 'Salvando Matriz...'
                      : 'Cadastrando Matriz...'
                    : editingAnimalId
                    ? 'Salvar Alterações'
                    : 'Cadastrar Matriz'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowModal(false);
                    setEditingAnimalId(null);
                  }}
                  className="px-5 py-3 rounded-xl border border-slate-700 text-slate-400 hover:text-white text-sm font-semibold transition-colors cursor-pointer"
                >
                  Cancelar
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal de Relações / Exclusão de Matriz */}
      {animalToDelete && (
        <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="glass-card w-full max-w-lg rounded-3xl border border-rose-500/30 bg-slate-900 p-6 sm:p-8 space-y-5 shadow-2xl animate-in fade-in zoom-in-95">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h3 className="text-lg font-bold text-white flex items-center gap-2">
                <AlertCircle className="w-5 h-5 text-amber-400" />
                Exclusão / Descarte de Matriz
              </h3>
              <button
                onClick={() => setAnimalToDelete(null)}
                className="p-1.5 rounded-lg bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3 text-sm text-slate-300">
              <p>
                A matriz com brinco <strong className="text-white font-mono">{animalToDelete.animal.tag_number}</strong> possui registros vinculados no sistema:
              </p>
              <div className="bg-slate-950/60 p-4 rounded-2xl border border-slate-800 space-y-2 text-xs">
                <div className="flex justify-between items-center text-slate-300">
                  <span>Participação em Lotes IATF:</span>
                  <span className="font-bold text-amber-400 font-mono text-sm">{animalToDelete.lotCount ?? 0} lote(s)</span>
                </div>
                <div className="flex justify-between items-center text-slate-300">
                  <span>Manejos Reprodutivos Individuais:</span>
                  <span className="font-bold text-amber-400 font-mono text-sm">{animalToDelete.mgmtCount ?? 0} ciclo(s)</span>
                </div>
              </div>
              <p className="text-xs text-slate-400 leading-relaxed">
                Para manter a rastreabilidade zootécnica e os relatórios estatísticos da fazenda, recomendamos <strong>inativar / marcar como descarte</strong> a matriz em vez de excluí-la permanentemente.
              </p>
            </div>

            <div className="flex flex-col gap-2.5 pt-2">
              <button
                type="button"
                disabled={saving}
                onClick={() => handleInactivateAnimal(animalToDelete.animal)}
                className="w-full bg-emerald-600 hover:bg-emerald-500 text-slate-950 font-bold px-4 py-2.5 rounded-xl transition-all flex items-center justify-center gap-2 text-xs sm:text-sm shadow-md cursor-pointer"
              >
                {saving ? <RefreshCw className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                Inativar / Marcar como Descarte (Recomendado)
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => handleDeleteAnimal(animalToDelete.animal, true)}
                className="w-full bg-rose-600/20 hover:bg-rose-600/30 border border-rose-500/40 text-rose-300 font-semibold px-4 py-2 rounded-xl transition-all flex items-center justify-center gap-2 text-xs cursor-pointer"
              >
                {saving ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                Excluir Definitivamente (Apaga todo o histórico)
              </button>
              <button
                type="button"
                onClick={() => setAnimalToDelete(null)}
                className="w-full px-4 py-2 rounded-xl border border-slate-800 text-slate-400 hover:text-white text-xs cursor-pointer"
              >
                Cancelar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Animal Management Modal */}
      {selectedAnimal && (
        <AnimalManagementModal
          isOpen={mgmtModalOpen}
          onClose={() => setMgmtModalOpen(false)}
          onSuccess={async () => {
            if (selectedAnimal) {
              const [freshAnimal] = await Promise.all([
                getAnimalById(selectedAnimal.id),
                fetchAnimals(page, pageSize, selectedFarmFilter, query, sortOrder, true),
              ]);
              const updated = freshAnimal || selectedAnimal;
              setSelectedAnimal(updated);
              await selectAnimal(updated);
              return;
            }
            await fetchAnimals(page, pageSize, selectedFarmFilter, query, sortOrder, true);
          }}
          animalId={selectedAnimal.id}
          animalTag={selectedAnimal.tag_number}
          farmId={(selectedAnimal as unknown as { farm_id?: string }).farm_id || activeFarmId || ''}
          mode={mgmtModalMode}
        />
      )}
    </div>
  );
}
