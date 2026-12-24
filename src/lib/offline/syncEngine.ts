import { createClient } from '@/lib/supabase/client';
import { 
  offlineDb, 
  type SyncQueueItem, 
  type OfflineFarm, 
  type OfflineSeason, 
  type OfflineLot, 
  type OfflineAnimal, 
  type OfflineLotAnimal, 
  type OfflineProtocol, 
  type OfflineBull,
  type OfflineManagementRecord,
  type OfflineBreed,
  type OfflineCategory,
  type OfflineProperty,
  type OfflineVeterinarian,
  type OfflineManagementEvent,
  type OfflineGeneticStockOption,
  type OfflineGeneticReservation,
  type SyncConflictItem
} from './offlineDb';

export const APP_VERSION = '2026.12.23-p6.5';

export interface SyncState {
  isOnline: boolean;
  isSyncing: boolean;
  pendingCount: number;
  failedCount: number;
  conflictCount: number;
  lastSyncAt: Date | null;
  lastError: string | null;
  appVersion: string;
}

export interface CurralPrepResult {
  ready: boolean;
  appVersion: string;
  routesCached: boolean;
  cachedRoutesCount: number;
  requiredRoutesCount: number;
  farmLoaded: boolean;
  seasonLoaded: boolean;
  lotsCount: number;
  animalsCount: number;
  batchesCount: number;
  totalFreeDoses: number;
  reservationsCount: number;
  reservationsLoaded: boolean;
  missingItems: string[];
  errors: string[];
}

export interface CurralPrepChecklistInput {
  farmLoaded: boolean;
  seasonLoaded: boolean;
  routesCached: boolean;
  lotsError: string | null;
  serverLotsCount: number;
  localLotsCount: number;
  animalsError: string | null;
  serverAnimalsCount: number;
  localAnimalsCount: number;
  stockError: string | null;
  serverBatchesCount: number;
  localBatchesCount: number;
  reservationsError: string | null;
  serverReservationsCount: number;
  localReservationsCount: number;
  protocolsError: string | null;
  protocolsLoaded: boolean;
  extraErrors?: string[];
}

export function evaluateCurralPrepChecklist(input: CurralPrepChecklistInput): {
  ready: boolean;
  missingItems: string[];
  errors: string[];
} {
  const missingItems: string[] = [];
  const errors: string[] = [];

  const pushError = (msg: string | null) => {
    if (msg) errors.push(msg);
  };

  pushError(input.lotsError);
  pushError(input.animalsError);
  pushError(input.stockError);
  pushError(input.reservationsError);
  pushError(input.protocolsError);
  if (input.extraErrors) {
    for (const err of input.extraErrors) {
      if (err) errors.push(err);
    }
  }

  if (!input.farmLoaded) {
    missingItems.push('Dados da fazenda');
  }
  if (!input.seasonLoaded) {
    missingItems.push('Estação reprodutiva ativa');
  }
  if (!input.routesCached) {
    missingItems.push('Cache completo de rotas offline (PWA)');
  }

  if (input.lotsError) {
    missingItems.push('Lotes IATF (erro de consulta)');
  } else if (input.serverLotsCount > 0 && input.localLotsCount === 0) {
    missingItems.push('Lotes IATF não gravados na base local');
  } else if (input.localLotsCount === 0) {
    missingItems.push('Nenhum lote selecionado/disponível');
  }

  if (input.animalsError) {
    missingItems.push('Matrizes dos lotes (erro de consulta)');
  } else if (input.serverAnimalsCount > 0 && input.localAnimalsCount === 0) {
    missingItems.push('Matrizes não gravadas na base local');
  }

  if (input.stockError) {
    missingItems.push('Preparo Parcial — partidas de sêmen não baixadas (erro de consulta)');
  } else if (input.serverBatchesCount > 0 && input.localBatchesCount === 0) {
    missingItems.push('Preparo Parcial — partidas de sêmen não baixadas');
  } else if (input.localBatchesCount === 0) {
    missingItems.push('Sem partidas disponíveis no estoque genético');
  }

  if (input.reservationsError) {
    missingItems.push('Reservas de estoque genético (erro de consulta)');
  } else if (input.serverReservationsCount > 0 && input.localReservationsCount === 0) {
    missingItems.push('Reservas não gravadas na base local');
  }

  if (input.protocolsError || !input.protocolsLoaded) {
    missingItems.push('Protocolos hormonais');
  }

  return {
    ready: missingItems.length === 0 && errors.length === 0,
    missingItems,
    errors,
  };
}

export interface QueueSnapshot {
  pending: SyncQueueItem[];
  processing: SyncQueueItem[];
  failed: SyncQueueItem[];
  conflict: SyncQueueItem[];
  conflicts: SyncConflictItem[];
}

function getOrCreateDeviceId(): string {
  if (typeof window === 'undefined') return 'server';
  const existing = localStorage.getItem('iatf_device_id');
  if (existing) return existing;
  const created = `dev-${crypto.randomUUID()}`;
  localStorage.setItem('iatf_device_id', created);
  return created;
}

function getStoredUserId(): string | undefined {
  if (typeof window === 'undefined') return undefined;
  const direct = localStorage.getItem('iatf_current_user_id');
  if (direct) return direct;
  const scope = localStorage.getItem('iatf_offline_db_scope') || '';
  const match = scope.match(/^IATF_Master_Offline_DB__([^_]+)__/);
  return match && match[1] !== 'anon' ? match[1] : undefined;
}

type SyncListener = (state: SyncState) => void;

class SyncEngine {
  private listeners: Set<SyncListener> = new Set();
  private isSyncing = false;
  private forcedOffline = typeof window !== 'undefined' ? localStorage.getItem('iatf_force_offline') === 'true' : false;
  private isOnline = typeof window !== 'undefined' ? (navigator.onLine && localStorage.getItem('iatf_force_offline') !== 'true') : true;
  private lastSyncAt: Date | null = null;
  private lastError: string | null = null;

  constructor() {
    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => {
        if (!this.forcedOffline) {
          this.isOnline = true;
          this.notify();
          this.syncNow();
        }
      });

      window.addEventListener('offline', () => {
        this.isOnline = false;
        this.notify();
      });

      // Periodic check every 60s when online
      setInterval(() => {
        if (this.isOnline && !this.forcedOffline && !this.isSyncing) {
          this.syncNow();
        }
      }, 60000);
    }
  }

  public isOffline(): boolean {
    if (typeof window === 'undefined') return false;
    if (this.forcedOffline) return true;
    if (!navigator.onLine) return true;
    return !this.isOnline;
  }

  public markOffline(): void {
    if (this.isOnline) {
      console.warn('[SyncEngine] Falha de conexão detectada. Alternando para modo offline operacional.');
      this.isOnline = false;
      this.notify();
    }
  }

  public markOnline(): void {
    if (!this.forcedOffline && !this.isOnline) {
      this.isOnline = true;
      this.notify();
    }
  }

  public setForcedOffline(force: boolean): void {
    this.forcedOffline = force;
    if (typeof window !== 'undefined') {
      localStorage.setItem('iatf_force_offline', force ? 'true' : 'false');
    }
    this.isOnline = !force && (typeof window !== 'undefined' ? navigator.onLine : true);
    this.notify();
    if (!force && this.isOnline) {
      this.syncNow();
    }
  }

  public getForcedOffline(): boolean {
    return this.forcedOffline;
  }

  public subscribe(listener: SyncListener): () => void {
    this.listeners.add(listener);
    void this.emitStateTo(listener);

    return () => {
      this.listeners.delete(listener);
    };
  }

  private async emitStateTo(listener: SyncListener): Promise<void> {
    const counts = await this.getQueueCounts();
    listener(this.getStateWithCounts(counts));
  }

  private notify(pendingCountOverride?: number): void {
    void this.getQueueCounts().then((counts) => {
      const state = this.getStateWithCounts(
        pendingCountOverride !== undefined ? { ...counts, pending: pendingCountOverride } : counts
      );
      this.listeners.forEach((fn) => fn(state));
    });
  }

  private getStateWithCounts(counts: { pending: number; failed: number; conflict: number }): SyncState {
    return {
      isOnline: !this.isOffline(),
      isSyncing: this.isSyncing,
      pendingCount: counts.pending,
      failedCount: counts.failed,
      conflictCount: counts.conflict,
      lastSyncAt: this.lastSyncAt,
      lastError: this.lastError,
      appVersion: APP_VERSION,
    };
  }

  public async getQueueCounts(): Promise<{ pending: number; failed: number; conflict: number }> {
    try {
      const [pending, failed, conflict] = await Promise.all([
        offlineDb.sync_queue.where('status').equals('pending').count(),
        offlineDb.sync_queue.where('status').equals('failed').count(),
        offlineDb.sync_queue.where('status').equals('conflict').count(),
      ]);
      return { pending, failed, conflict };
    } catch {
      return { pending: 0, failed: 0, conflict: 0 };
    }
  }

  public async getPendingCount(): Promise<number> {
    const counts = await this.getQueueCounts();
    return counts.pending + counts.failed + counts.conflict;
  }

  public async getQueueSnapshot(): Promise<QueueSnapshot> {
    try {
      const [all, conflicts] = await Promise.all([
        offlineDb.sync_queue.orderBy('id').toArray(),
        offlineDb.sync_conflicts.toArray(),
      ]);
      return {
        pending: all.filter((i) => i.status === 'pending'),
        processing: all.filter((i) => i.status === 'processing'),
        failed: all.filter((i) => i.status === 'failed'),
        conflict: all.filter((i) => i.status === 'conflict'),
        conflicts: conflicts.filter((c) => !c.resolved),
      };
    } catch {
      return { pending: [], processing: [], failed: [], conflict: [], conflicts: [] };
    }
  }

  public async retryQueueItem(id: number): Promise<void> {
    await offlineDb.sync_queue.update(id, { status: 'pending', retry_count: 0, last_error: undefined });
    this.notify();
    if (!this.isOffline() && !this.isSyncing) {
      await this.syncNow();
    }
  }

  public async discardQueueItem(id: number): Promise<void> {
    const item = await offlineDb.sync_queue.get(id);
    await offlineDb.sync_queue.delete(id);
    if (item?.event_id) {
      const matchingConflicts = await offlineDb.sync_conflicts.where('event_id').equals(item.event_id).toArray();
      for (const c of matchingConflicts) {
        if (c.id !== undefined) await offlineDb.sync_conflicts.update(c.id, { resolved: true });
      }
    }
    this.notify();
  }

  public async resolveConflict(
    conflictId: number,
    resolution: 'keep_server' | 'force_client'
  ): Promise<void> {
    const conflict = await offlineDb.sync_conflicts.get(conflictId);
    if (!conflict) return;

    if (resolution === 'keep_server') {
      if (conflict.queue_item_id !== undefined) {
        await offlineDb.sync_queue.delete(conflict.queue_item_id);
      }
      await offlineDb.sync_conflicts.update(conflictId, { resolved: true });
      this.notify();
      await this.syncDownAllData();
      return;
    }

    // force_client: re-enfileira com novo event_id e expected_updated_at atualizado do servidor
    const serverUpdatedAt =
      typeof conflict.server_snapshot?.updated_at === 'string'
        ? conflict.server_snapshot.updated_at
        : null;
    if (conflict.queue_item_id !== undefined) {
      await offlineDb.sync_queue.update(conflict.queue_item_id, {
        event_id: crypto.randomUUID(),
        expected_updated_at: serverUpdatedAt,
        status: 'pending',
        retry_count: 0,
        last_error: undefined,
      });
    }
    await offlineDb.sync_conflicts.update(conflictId, { resolved: true });
    this.notify();
    if (!this.isOffline() && !this.isSyncing) {
      await this.syncNow();
    }
  }

  /**
   * Enfileira uma mutação idempotente com event_id, usuário, org, device, dependência e versão
   */
  public async enqueueMutation(
    action: 'insert' | 'update' | 'delete' | 'custom_rpc',
    table: string,
    recordId?: string,
    farmId?: string,
    payload: Record<string, unknown> = {},
    organizationId?: string,
    meta?: {
      eventId?: string;
      operationType?: string;
      dependsOnEventId?: string | null;
      expectedUpdatedAt?: string | null;
      userId?: string;
    }
  ): Promise<number | undefined> {
    const finalOrgId = organizationId ||
      (typeof payload.organization_id === 'string' ? payload.organization_id : undefined) ||
      (typeof window !== 'undefined' ? localStorage.getItem('iatf_current_org_id') || undefined : undefined);

    const TABLES_WITHOUT_ORG_ID = new Set(['iatf_lot_animals', 'protocol_steps']);
    if (finalOrgId && !payload.organization_id && table !== 'custom_rpc' && !TABLES_WITHOUT_ORG_ID.has(table)) {
      payload.organization_id = finalOrgId;
    }

    const eventId = meta?.eventId || (typeof payload.event_id === 'string' && payload.event_id ? payload.event_id : crypto.randomUUID());

    const item: SyncQueueItem = {
      event_id: eventId,
      user_id: meta?.userId || getStoredUserId(),
      device_id: getOrCreateDeviceId(),
      operation_type: meta?.operationType,
      depends_on_event_id: meta?.dependsOnEventId || null,
      expected_updated_at: meta?.expectedUpdatedAt || null,
      action,
      table,
      record_id: recordId,
      farm_id: farmId,
      organization_id: finalOrgId,
      payload,
      created_at: new Date().toISOString(),
      status: 'pending',
      retry_count: 0,
    };

    const id = await offlineDb.sync_queue.add(item);

    await offlineDb.audit_log.add({
      timestamp: new Date().toISOString(),
      action: `${meta?.operationType || action}:${table}`,
      table,
      description: `Evento offline ${eventId} registrado para ${recordId || 'novo'}`,
      payload,
    });

    this.notify();

    if (!this.isOffline() && !this.isSyncing) {
      void this.syncNow();
    }

    return id;
  }

  /**
   * Executa sincronização idempotente respeitando dependências causais e bloqueando ultrapassagem
   */
  public async syncNow(): Promise<{ synced: number; failed: number; conflicts: number }> {
    if (this.isSyncing || this.isOffline()) {
      return { synced: 0, failed: 0, conflicts: 0 };
    }

    if (typeof window !== 'undefined' && !navigator.onLine) {
      this.isOnline = false;
      this.notify();
      return { synced: 0, failed: 0, conflicts: 0 };
    }

    this.isSyncing = true;
    this.lastError = null;
    this.notify();

    let synced = 0;
    let failed = 0;
    let conflicts = 0;

    try {
      // Recupera itens presos em 'processing' mantendo exatamente o mesmo event_id
      const stuckItems = await offlineDb.sync_queue.where('status').equals('processing').toArray();
      for (const stuck of stuckItems) {
        if (stuck.id !== undefined) {
          await offlineDb.sync_queue.update(stuck.id, { status: 'pending' });
        }
      }

      const allQueue = await offlineDb.sync_queue.orderBy('id').toArray();
      const pendingItems = allQueue.filter((i) => i.status === 'pending');

      if (pendingItems.length === 0) {
        this.isSyncing = false;
        this.lastSyncAt = new Date();
        this.notify(0);
        return { synced: 0, failed: 0, conflicts: 0 };
      }

      const supabase = createClient();
      const currentOrgId = typeof window !== 'undefined' ? localStorage.getItem('iatf_current_org_id') : null;
      const TABLES_WITHOUT_ORG_ID = new Set(['iatf_lot_animals', 'protocol_steps']);

      // Rastrear eventos/registros bloqueados nesta passada para impedir item posterior de ultrapassar
      const blockedEventIds = new Set<string>(
        allQueue.filter((i) => i.status === 'failed' || i.status === 'conflict').map((i) => i.event_id)
      );
      const blockedRecordKeys = new Set<string>(
        allQueue
          .filter((i) => (i.status === 'failed' || i.status === 'conflict') && i.record_id)
          .map((i) => `${i.table}:${i.record_id}`)
      );
      const pendingEventIds = new Set<string>(pendingItems.map((i) => i.event_id));

      for (const item of pendingItems) {
        const recordKey = item.record_id ? `${item.table}:${item.record_id}` : null;
        if (
          (item.depends_on_event_id && (blockedEventIds.has(item.depends_on_event_id) || pendingEventIds.has(item.depends_on_event_id))) ||
          (recordKey && blockedRecordKeys.has(recordKey))
        ) {
          continue;
        }

        try {
          await offlineDb.sync_queue.update(item.id!, { status: 'processing' });
          const orgId = item.organization_id || currentOrgId;
          const payload = { ...item.payload };

          if (item.operation_type) {
            if (!orgId) throw new Error('Organização não identificada para sincronizar evento offline.');
            const { data: rpcRes, error } = await supabase.rpc('fn_process_offline_sync_event', {
              p_event_id: item.event_id || crypto.randomUUID(),
              p_organization_id: orgId,
              p_device_id: item.device_id || getOrCreateDeviceId(),
              p_operation_type: item.operation_type,
              p_entity_table: item.table,
              p_record_id: item.record_id || null,
              p_payload: payload,
              p_depends_on_event_id: item.depends_on_event_id || null,
              p_expected_updated_at: item.expected_updated_at || null,
            });
            if (error) throw error;

            const parsed = (rpcRes || {}) as {
              status?: string;
              error?: string;
              response?: { reason?: string; server_snapshot?: Record<string, unknown>; client_payload?: Record<string, unknown> };
            };

            if (parsed.status === 'applied' || parsed.status === 'duplicate') {
              await offlineDb.sync_queue.delete(item.id!);
              pendingEventIds.delete(item.event_id);
              synced++;
              continue;
            }

            if (parsed.status === 'dependency_pending') {
              await offlineDb.sync_queue.update(item.id!, { status: 'pending', last_error: parsed.error || 'Aguardando evento anterior.' });
              continue;
            }

            if (parsed.status === 'conflict') {
              conflicts++;
              blockedEventIds.add(item.event_id);
              if (recordKey) blockedRecordKeys.add(recordKey);
              const reason = parsed.response?.reason || 'Conflito entre aparelhos detectado.';
              this.lastError = reason;
              await offlineDb.sync_queue.update(item.id!, { status: 'conflict', last_error: reason });
              await offlineDb.sync_conflicts.add({
                event_id: item.event_id,
                queue_item_id: item.id,
                entity_table: item.table,
                record_id: item.record_id,
                operation_type: item.operation_type,
                reason,
                server_snapshot: parsed.response?.server_snapshot || {},
                client_payload: parsed.response?.client_payload || payload,
                created_at: new Date().toISOString(),
                resolved: false,
              });
              continue;
            }

            throw new Error(parsed.error || 'Evento rejeitado pelo servidor.');
          }

          if (
            !payload.organization_id &&
            item.action !== 'custom_rpc' &&
            !TABLES_WITHOUT_ORG_ID.has(item.table) &&
            orgId
          ) {
            payload.organization_id = orgId;
          }

          if (item.action === 'insert') {
            const { error } = await supabase.from(item.table).upsert(payload, { onConflict: 'id' });
            if (error) throw error;
          } else if (item.action === 'update') {
            const targetId = item.record_id || (typeof payload.id === 'string' ? payload.id : undefined);
            if (!targetId) throw new Error(`Update sem record_id para ${item.table}`);
            const updatePayload = { ...payload };
            delete updatePayload.id;
            const { error } = await supabase.from(item.table).update(updatePayload).eq('id', targetId);
            if (error) throw error;
          } else if (item.action === 'delete') {
            if (item.record_id) {
              const { error } = await supabase.from(item.table).delete().eq('id', item.record_id);
              if (error) throw error;
            }
          } else if (item.action === 'custom_rpc') {
            if (item.table === 'fn_increment_semen_batch_used') {
              throw new Error('RPC legada fn_increment_semen_batch_used desativada na Fase 3. Descarte ou converta para IA transacional.');
            }
            const { error } = await supabase.rpc(item.table, payload);
            if (error) throw error;
          }

          await offlineDb.sync_queue.delete(item.id!);
          pendingEventIds.delete(item.event_id);
          synced++;
        } catch (err: unknown) {
          failed++;
          blockedEventIds.add(item.event_id);
          if (recordKey) blockedRecordKeys.add(recordKey);
          const errorMessage = err instanceof Error ? err.message : String(err);
          this.lastError = errorMessage;
          const nextRetries = (item.retry_count || 0) + 1;

          await offlineDb.sync_queue.update(item.id!, {
            status: nextRetries >= 5 ? 'failed' : 'pending',
            retry_count: nextRetries,
            last_error: errorMessage,
          });

          console.warn(`[SyncEngine] Erro ao sincronizar item ${item.id} (tentativa ${nextRetries}):`, err);
        }
      }

      this.lastSyncAt = new Date();
      void this.syncDownAllData();
    } catch (globalErr: unknown) {
      this.lastError = globalErr instanceof Error ? globalErr.message : String(globalErr);
    } finally {
      this.isSyncing = false;
      this.notify();
    }

    return { synced, failed, conflicts };
  }

  /**
   * Baixa e atualiza todos os dados essenciais da organização no IndexedDB
   * garantindo que todo o sistema funcione 100% offline.
   */
  public async syncDownAllData(orgIdParam?: string): Promise<void> {
    if (this.isOffline()) return;

    try {
      const supabase = createClient();
      const storedOrgId = typeof window !== 'undefined' ? localStorage.getItem('iatf_current_org_id') : null;
      const orgId = orgIdParam || storedOrgId;
      if (!orgId) return;

      const [
        farmsRes,
        propsRes,
        seasonsRes,
        protosRes,
        bullsRes,
        semenRes,
        breedsRes,
        catsRes,
        animalsRes,
        lotsRes,
        lotAnimalsRes,
        eventsRes,
        vetsRes,
        managementsRes,
        centersRes,
      ] = await Promise.all([
        supabase.from('farms').select('*').eq('organization_id', orgId),
        supabase.from('properties').select('*').eq('organization_id', orgId),
        supabase.from('reproductive_seasons').select('*').eq('organization_id', orgId),
        supabase.from('protocols').select('*, protocol_steps(*)').eq('organization_id', orgId),
        supabase.from('bulls').select('*, breeds(id, name)').eq('organization_id', orgId),
        supabase.from('v_genetic_inventory_available').select('*').eq('organization_id', orgId),
        supabase.from('breeds').select('*').eq('organization_id', orgId),
        supabase.from('animal_categories').select('*').eq('organization_id', orgId),
        supabase.from('animals').select('*, breeds(name), animal_categories(name), properties(name), farms(name)').eq('organization_id', orgId).eq('status', 'active'),
        supabase.from('iatf_lots').select('*').eq('organization_id', orgId),
        supabase.from('iatf_lot_animals').select('*, animals(tag_number, reproductive_status, breeds(name), animal_categories(name), properties(name)), bulls(name), semen_batches(batch_number)').limit(5000),
        supabase.from('management_events').select('*').eq('organization_id', orgId),
        supabase.from('veterinarians').select('*').eq('organization_id', orgId),
        supabase.from('animal_managements').select('*').eq('organization_id', orgId).limit(5000),
        supabase.from('genetic_centers').select('*').eq('organization_id', orgId),
      ]);

      // Protege registros com pendência/falha/conflito na fila local contra sobrescrita ou tombstone
      const protectedQueue = await offlineDb.sync_queue.toArray();
      const protectedIds = (tableName: string) =>
        new Set(
          protectedQueue
            .filter((q) => q.table === tableName && q.record_id && q.status !== 'synced')
            .map((q) => q.record_id as string)
        );

      const reconcileTable = async <T extends { id: string }>(
        tableObj: { bulkPut: (rows: T[]) => Promise<unknown>; bulkDelete: (keys: string[]) => Promise<unknown>; toArray: () => Promise<T[]> },
        tableName: string,
        serverRows: T[] | null | undefined,
        serverError: unknown
      ) => {
        if (serverError || !serverRows) return;
        const prot = protectedIds(tableName);
        const serverIdSet = new Set(serverRows.map((r) => r.id));
        const toUpsert = serverRows.filter((r) => !prot.has(r.id));
        if (toUpsert.length > 0) {
          await tableObj.bulkPut(toUpsert);
        }
        const existingLocal = await tableObj.toArray();
        const toDelete = existingLocal
          .map((r) => r.id)
          .filter((id) => !serverIdSet.has(id) && !prot.has(id));
        if (toDelete.length > 0) {
          await tableObj.bulkDelete(toDelete);
        }
      };

      if (farmsRes.data && !farmsRes.error) {
        await offlineDb.farms.bulkPut(farmsRes.data as OfflineFarm[]);
      }
      if (propsRes.data && !propsRes.error) {
        await offlineDb.properties.bulkPut(propsRes.data as OfflineProperty[]);
      }
      if (seasonsRes.data && !seasonsRes.error) {
        await offlineDb.seasons.bulkPut(seasonsRes.data as OfflineSeason[]);
      }
      if (protosRes.data && !protosRes.error) {
        await offlineDb.protocols.bulkPut(protosRes.data as OfflineProtocol[]);
      }
      if (bullsRes.data && !bullsRes.error) {
        await offlineDb.bulls.bulkPut(bullsRes.data as OfflineBull[]);
      }
      if (semenRes.data && !semenRes.error) {
        const stockRows = semenRes.data as unknown as OfflineGeneticStockOption[];
        const serverBalIds = new Set(stockRows.map((r) => r.balance_id));
        if (stockRows.length > 0) {
          await offlineDb.genetic_stock_available.bulkPut(stockRows);
        }
        const localBalances = await offlineDb.genetic_stock_available.toArray();
        const staleBalances = localBalances.map((b) => b.balance_id).filter((id) => !serverBalIds.has(id));
        if (staleBalances.length > 0) {
          await offlineDb.genetic_stock_available.bulkDelete(staleBalances);
        }
      }
      if (breedsRes.data && !breedsRes.error) {
        await offlineDb.breeds.bulkPut(breedsRes.data as OfflineBreed[]);
      }
      if (catsRes.data && !catsRes.error) {
        await offlineDb.categories.bulkPut(catsRes.data as OfflineCategory[]);
      }
      const mappedAnimals = animalsRes.data
        ? animalsRes.data.map((a: Record<string, unknown>): OfflineAnimal => ({
            id: a.id as string,
            farm_id: a.farm_id as string,
            ear_tag: ((a.tag_number || a.ear_tag) as string) || '',
            tag_number: ((a.tag_number || a.ear_tag) as string) || '',
            name: ((a.tag_number || a.ear_tag) as string) || '',
            status: (a.status as string) || 'active',
            reproductive_status: (a.reproductive_status as string) || 'vazia',
            category: ((a.animal_categories as { name?: string })?.name || a.category_id || undefined) as string | undefined,
            breed: ((a.breeds as { name?: string })?.name || a.breed_id || undefined) as string | undefined,
            breed_id: (a.breed_id as string) || undefined,
            category_id: (a.category_id as string) || undefined,
            property_id: (a.property_id as string) || undefined,
            organization_id: (a.organization_id as string) || orgId,
            notes: (a.notes as string) || null,
            updated_at: (a.updated_at as string) || new Date().toISOString(),
          }))
        : null;
      await reconcileTable(offlineDb.animals, 'animals', mappedAnimals, animalsRes.error);
      await reconcileTable(offlineDb.lots, 'iatf_lots', lotsRes.data as OfflineLot[] | null, lotsRes.error);
      // Tombstone em iatf_lot_animals: matriz removida no servidor some do aparelho (se não houver pendência local)
      await reconcileTable(
        offlineDb.lot_animals,
        'iatf_lot_animals',
        lotAnimalsRes.data as unknown as OfflineLotAnimal[] | null,
        lotAnimalsRes.error
      );
      await reconcileTable(
        offlineDb.management_events,
        'management_events',
        eventsRes.data as OfflineManagementEvent[] | null,
        eventsRes.error
      );
      if (vetsRes.data && !vetsRes.error) {
        await offlineDb.veterinarians.bulkPut(vetsRes.data as OfflineVeterinarian[]);
      }
      const mappedManagements = managementsRes.data
        ? managementsRes.data.map((m: Record<string, unknown>): OfflineManagementRecord => ({
            ...m,
            id: m.id as string,
            lot_id: (m.lot_id as string) || '',
            animal_id: m.animal_id as string,
            farm_id: (m.farm_id as string) || '',
            step_code: (m.dg_executed_at
              ? 'DG'
              : m.ia_executed_at
              ? 'IA'
              : m.d9_executed_at
              ? 'D9'
              : 'D0') as 'D0' | 'D7' | 'D8' | 'D9' | 'IA' | 'DG',
            date: ((m.dg_executed_at || m.ia_executed_at || m.d9_executed_at || m.d0_executed_at || m.start_date) as string) || new Date().toISOString().split('T')[0],
            inseminator: (m.inseminator_name || m.d9_responsible || m.d0_responsible) as string | undefined,
            semen_batch_id: m.semen_batch_id as string | undefined,
            notes: (m.dg_notes || m.ia_notes || m.d9_notes || m.d0_notes || m.notes) as string | undefined,
            created_at: (m.created_at as string) || new Date().toISOString(),
            updated_at: (m.updated_at as string) || new Date().toISOString(),
          }))
        : null;
      await reconcileTable(offlineDb.animal_managements, 'animal_managements', mappedManagements, managementsRes.error);
      if (centersRes.data && centersRes.data.length > 0 && typeof window !== 'undefined') {
        try {
          localStorage.setItem('iatf_offline_genetic_centers', JSON.stringify(centersRes.data));
        } catch {
          // ignore storage quota errors
        }
      }
    } catch (err) {
      console.warn('[SyncEngine] Aviso durante syncDownAllData:', err);
    }
  }

  /**
   * Realiza a baixa imediata no estoque de sêmen offline no IndexedDB
   */
  public async decrementLocalSemenBatch(batchId: string, doses = 1): Promise<boolean> {
    try {
      // 1. Atualizar em semen_batches
      const semenBatch = await offlineDb.semen_batches.get(batchId);
      if (semenBatch) {
        await offlineDb.semen_batches.update(batchId, {
          used_quantity: (semenBatch.used_quantity || 0) + doses,
          updated_at: new Date().toISOString(),
        });
      }

      // 2. Atualizar em genetic_batches se existir
      const batch = await offlineDb.genetic_batches.get(batchId);
      if (batch) {
        const newDoses = Math.max(0, (batch.current_doses || 0) - doses);
        await offlineDb.genetic_batches.update(batchId, {
          current_doses: newDoses,
          updated_at: new Date().toISOString(),
        });
      }
      return true;
    } catch (e) {
      console.warn('[SyncEngine] Falha ao dar baixa local no sêmen:', e);
    }
    return false;
  }

  /**
   * Grava início de protocolo IATF (D0) em modo offline
   */
  public async recordOfflineManagementStart(params: {
    id: string;
    organization_id: string;
    farm_id: string;
    animal_id: string;
    season_id?: string | null;
    protocol_id: string;
    lot_id?: string | null;
    start_date: string;
    d0_executed_at?: string | null;
    d0_responsible?: string | null;
    d0_notes?: string | null;
    custom_d9_date?: string | null;
    custom_ia_date?: string | null;
    custom_dg_date?: string | null;
  }): Promise<void> {
    const record: OfflineManagementRecord = {
      id: params.id,
      lot_id: params.lot_id || '',
      animal_id: params.animal_id,
      farm_id: params.farm_id,
      step_code: 'D0',
      date: params.start_date,
      inseminator: params.d0_responsible || undefined,
      notes: params.d0_notes || undefined,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    await offlineDb.animal_managements.put(record);

    await this.enqueueMutation('insert', 'animal_managements', params.id, params.farm_id, {
      id: params.id,
      organization_id: params.organization_id,
      farm_id: params.farm_id,
      animal_id: params.animal_id,
      season_id: params.season_id || null,
      protocol_id: params.protocol_id,
      lot_id: params.lot_id || null,
      cycle_number: 1,
      start_date: params.start_date,
      d0_executed_at: params.d0_executed_at || null,
      d0_responsible: params.d0_responsible || null,
      d0_notes: params.d0_notes || null,
      d9_date: params.custom_d9_date || null,
      ia_date: params.custom_ia_date || null,
      dg_date: params.custom_dg_date || null,
      status: 'em_andamento',
      pregnancy_status: 'pendente',
    }, params.organization_id);
  }

  /**
   * Grava etapa D0 em modo offline
   */
  public async recordOfflineStepD0(
    managementId: string,
    data: { executed_at: string; responsible?: string | null; notes?: string | null }
  ): Promise<void> {
    const existing = await offlineDb.animal_managements.get(managementId);
    if (existing) {
      await offlineDb.animal_managements.update(managementId, {
        step_code: 'D0',
        date: data.executed_at,
        inseminator: data.responsible || existing.inseminator,
        notes: data.notes || existing.notes,
        updated_at: new Date().toISOString(),
      });
    }

    await this.enqueueMutation('update', 'animal_managements', managementId, undefined, {
      id: managementId,
      d0_executed_at: data.executed_at,
      d0_responsible: data.responsible || null,
      d0_notes: data.notes || null,
      updated_at: new Date().toISOString(),
    });
  }

  /**
   * Grava etapa D9 (retirada de implante) em modo offline
   */
  public async recordOfflineStepD9(
    managementId: string,
    data: { executed_at: string; responsible?: string | null; device_loss?: boolean; notes?: string | null }
  ): Promise<void> {
    if (managementId.startsWith('lot_virtual_')) {
      const lotAnimalId = managementId.replace('lot_virtual_', '');
      const la = await offlineDb.lot_animals.get(lotAnimalId);
      if (la) {
        await offlineDb.lot_animals.update(lotAnimalId, {
          current_step: 'D9',
          d9_device_loss: Boolean(data.device_loss),
          notes: data.notes || (la.notes as string | undefined),
          updated_at: new Date().toISOString(),
        });
        await this.enqueueMutation('update', 'iatf_lot_animals', lotAnimalId, la.farm_id, {
          id: lotAnimalId,
          notes: data.notes || null,
          updated_at: new Date().toISOString(),
        });
      }
      return;
    }

    const existing = await offlineDb.animal_managements.get(managementId);
    if (existing) {
      await offlineDb.animal_managements.update(managementId, {
        step_code: 'D9',
        date: data.executed_at,
        d9_executed_at: data.executed_at,
        d9_responsible: data.responsible || null,
        d9_device_loss: Boolean(data.device_loss),
        d9_notes: data.notes || null,
        inseminator: data.responsible || existing.inseminator,
        notes: data.notes || existing.notes,
        updated_at: new Date().toISOString(),
      });
    }

    await this.enqueueMutation('update', 'animal_managements', managementId, undefined, {
      id: managementId,
      d9_executed_at: data.executed_at,
      d9_responsible: data.responsible || null,
      d9_device_loss: Boolean(data.device_loss),
      d9_notes: data.notes || null,
      updated_at: new Date().toISOString(),
    });
  }

  /**
   * Grava IA de lote offline isolada ao lot_animal_id alvo, usando fonte única e event_id idempotente
   */
  public async recordOfflineLotIAItem(params: {
    lot_id: string;
    lot_animal_id: string;
    animal_id: string;
    execution_date: string;
    bull_id?: string | null;
    genetic_material_batch_id?: string | null;
    tank_id?: string | null;
    canister_id?: string | null;
    owner_client_id?: string | null;
    inseminator_name?: string | null;
    ecc_ia?: number | null;
    notes?: string | null;
    event_id?: string;
    transit_id?: string | null;
    reservation_id?: string | null;
  }): Promise<{ eventId: string; stockPending: boolean }> {
    const eventId = params.event_id || crypto.randomUUID();
    const nowIso = new Date().toISOString();
    let stockPending = false;

    // Verifica e decrementa somente saldo livre local da fonte única; nunca promete dose inexistente
    if (params.genetic_material_batch_id && params.tank_id && params.canister_id) {
      const localStock = await offlineDb.genetic_stock_available
        .filter(
          (s) =>
            s.batch_id === params.genetic_material_batch_id &&
            s.tank_id === params.tank_id &&
            s.canister_id === params.canister_id &&
            (s.owner_client_id || null) === (params.owner_client_id || null)
        )
        .first();
      if (!localStock || localStock.quantity_free < 1) {
        stockPending = true;
      } else {
        await offlineDb.genetic_stock_available.update(localStock.balance_id, {
          quantity_physical: localStock.quantity_physical - 1,
          quantity_free: localStock.quantity_free - 1,
          updated_at: nowIso,
        });
      }
    }

    const la = await offlineDb.lot_animals.get(params.lot_animal_id);
    if (la) {
      const bullObj = params.bull_id ? await offlineDb.bulls.get(params.bull_id) : undefined;
      await offlineDb.lot_animals.update(params.lot_animal_id, {
        bull_id: params.bull_id || undefined,
        genetic_material_batch_id: params.genetic_material_batch_id || undefined,
        genetic_tank_id: params.tank_id || undefined,
        genetic_canister_id: params.canister_id || undefined,
        genetic_owner_client_id: params.owner_client_id || null,
        ia_executed_at: params.execution_date,
        ia_event_id: eventId,
        ia_stock_status: stockPending ? 'pending_stock' : 'consumed',
        inseminator_name: params.inseminator_name || undefined,
        ecc_ia: params.ecc_ia ?? undefined,
        bulls: bullObj ? { id: bullObj.id, name: bullObj.name } : la.bulls,
        notes: params.notes ?? (la.notes as string | null),
        updated_at: nowIso,
      });
    }

    await this.enqueueMutation(
      'custom_rpc',
      'iatf_lot_animals',
      params.lot_animal_id,
      la?.farm_id,
      {
        lot_id: params.lot_id,
        lot_animal_id: params.lot_animal_id,
        animal_id: params.animal_id,
        execution_date: params.execution_date,
        bull_id: params.bull_id || null,
        genetic_material_batch_id: params.genetic_material_batch_id || null,
        tank_id: params.tank_id || null,
        canister_id: params.canister_id || null,
        owner_client_id: params.owner_client_id || null,
        transit_id: params.transit_id || null,
        reservation_id: params.reservation_id || null,
        inseminator_name: params.inseminator_name || null,
        ecc_ia: params.ecc_ia ?? null,
        notes: params.notes || null,
        event_id: eventId,
      },
      undefined,
      {
        eventId,
        operationType: 'lot_ia_item',
        expectedUpdatedAt: la?.updated_at || null,
      }
    );

    return { eventId, stockPending };
  }

  /**
   * Grava etapa IA individual em modo offline via RPC transacional (nunca usa fn_increment_semen_batch_used)
   */
  public async recordOfflineStepIA(
    managementId: string,
    data: {
      animal_id: string;
      executed_at: string;
      bull_id: string;
      semen_batch_id?: string;
      genetic_material_batch_id?: string | null;
      tank_id?: string | null;
      canister_id?: string | null;
      owner_client_id?: string | null;
      event_id?: string;
      inseminator_name?: string | null;
      ecc_ia?: string | null;
      notes?: string | null;
    }
  ): Promise<void> {
    const eventId = data.event_id || crypto.randomUUID();
    const nowIso = new Date().toISOString();

    if (managementId.startsWith('lot_virtual_')) {
      const lotAnimalId = managementId.replace('lot_virtual_', '');
      const la = await offlineDb.lot_animals.get(lotAnimalId);
      if (la) {
        await this.recordOfflineLotIAItem({
          lot_id: la.lot_id,
          lot_animal_id: lotAnimalId,
          animal_id: data.animal_id,
          execution_date: data.executed_at,
          bull_id: data.bull_id || null,
          genetic_material_batch_id: data.genetic_material_batch_id || null,
          tank_id: data.tank_id || null,
          canister_id: data.canister_id || null,
          owner_client_id: data.owner_client_id || null,
          inseminator_name: data.inseminator_name || null,
          ecc_ia: data.ecc_ia ? parseFloat(data.ecc_ia) : null,
          notes: data.notes || null,
          event_id: eventId,
        });
      }
      return;
    }

    const existing = await offlineDb.animal_managements.get(managementId);
    if (existing) {
      await offlineDb.animal_managements.update(managementId, {
        step_code: 'IA',
        date: data.executed_at,
        ia_executed_at: data.executed_at,
        bull_id: data.bull_id || null,
        genetic_material_batch_id: data.genetic_material_batch_id || null,
        genetic_tank_id: data.tank_id || null,
        genetic_canister_id: data.canister_id || null,
        genetic_owner_client_id: data.owner_client_id || null,
        inseminator_name: data.inseminator_name || null,
        ecc_ia: data.ecc_ia ? parseFloat(data.ecc_ia) : null,
        ia_notes: data.notes || null,
        inseminator: data.inseminator_name || existing.inseminator,
        notes: data.notes || existing.notes,
        updated_at: nowIso,
      });
    }

    await this.enqueueMutation(
      'custom_rpc',
      'animal_managements',
      managementId,
      existing?.farm_id,
      {
        management_id: managementId,
        animal_id: data.animal_id,
        execution_date: data.executed_at,
        bull_id: data.bull_id || null,
        genetic_material_batch_id: data.genetic_material_batch_id || null,
        tank_id: data.tank_id || null,
        canister_id: data.canister_id || null,
        owner_client_id: data.owner_client_id || null,
        inseminator_name: data.inseminator_name || null,
        ecc_ia: data.ecc_ia ? parseFloat(data.ecc_ia) : null,
        notes: data.notes || null,
        event_id: eventId,
      },
      undefined,
      {
        eventId,
        operationType: 'individual_ia',
        expectedUpdatedAt: existing?.updated_at || null,
      }
    );
  }

  /**
   * Grava diagnóstico de gestação (DG) isolado ao manejo/vínculo alvo (nunca toca outros lotes da mesma matriz)
   */
  public async recordOfflineStepDG(
    managementId: string,
    data: {
      animal_id: string;
      executed_at: string;
      pregnancy_status: 'prenha' | 'vazia' | 'inconclusivo';
      ecc_dg?: number | null;
      notes?: string | null;
    }
  ): Promise<void> {
    const nowIso = new Date().toISOString();

    if (managementId.startsWith('lot_virtual_')) {
      const lotAnimalId = managementId.replace('lot_virtual_', '');
      await this.recordOfflineLotAnimalDG(
        lotAnimalId,
        data.pregnancy_status === 'prenha' ? 'prenha' : 'vazia',
        data.ecc_dg ?? undefined,
        data.notes ?? null
      );
      return;
    }

    const existing = await offlineDb.animal_managements.get(managementId);
    const expectedUpdatedAt = existing?.updated_at || null;
    if (existing) {
      await offlineDb.animal_managements.update(managementId, {
        step_code: 'DG',
        date: data.executed_at,
        dg_executed_at: data.executed_at,
        pregnancy_status: data.pregnancy_status,
        ecc_dg: data.ecc_dg ?? null,
        dg_notes: data.notes || null,
        status: 'concluido',
        diagnosis_result: data.pregnancy_status === 'inconclusivo' ? 'duvidosa' : data.pregnancy_status,
        notes: data.notes || existing.notes,
        updated_at: nowIso,
      });

      // Atualiza apenas o vínculo do MESMO lote (nunca outros lotes da matriz)
      if (existing.lot_id) {
        const sameLot = await offlineDb.lot_animals
          .where('lot_id')
          .equals(existing.lot_id)
          .and((la) => la.animal_id === data.animal_id)
          .first();
        if (sameLot) {
          await offlineDb.lot_animals.update(sameLot.id, {
            pregnancy_status: data.pregnancy_status,
            ecc_dg: data.ecc_dg ?? null,
            current_step: 'DG',
            is_pregnant: data.pregnancy_status === 'prenha',
            updated_at: nowIso,
          });
        }
      }
    }

    await this.enqueueMutation(
      'custom_rpc',
      'animal_managements',
      managementId,
      existing?.farm_id,
      {
        executed_at: data.executed_at,
        pregnancy_status: data.pregnancy_status,
        ecc_dg: data.ecc_dg ?? null,
        notes: data.notes || null,
      },
      undefined,
      {
        operationType: 'management_dg',
        expectedUpdatedAt,
      }
    );
  }

  /**
   * Atualiza DG diretamente no vínculo de iatf_lot_animals alvo com controle de versão otimista
   */
  public async recordOfflineLotAnimalDG(
    lotAnimalId: string,
    pregnancyStatus: 'prenha' | 'vazia' | 'repeticao',
    eccDg?: number,
    notes?: string | null
  ): Promise<void> {
    const existing = await offlineDb.lot_animals.get(lotAnimalId);
    const expectedUpdatedAt = existing?.updated_at || null;
    const mappedStatus = pregnancyStatus === 'prenha' ? 'prenha' : 'vazia';
    try {
      await offlineDb.lot_animals.update(lotAnimalId, {
        pregnancy_status: mappedStatus,
        ecc_dg: eccDg !== undefined ? eccDg : null,
        is_pregnant: mappedStatus === 'prenha',
        ...(notes !== undefined ? { notes } : {}),
        updated_at: new Date().toISOString(),
      });
    } catch (e) {
      console.warn('Erro ao atualizar lot_animal offline:', e);
    }

    await this.enqueueMutation(
      'custom_rpc',
      'iatf_lot_animals',
      lotAnimalId,
      existing?.farm_id,
      {
        pregnancy_status: mappedStatus,
        ecc_dg: eccDg ?? null,
        notes: notes ?? null,
      },
      undefined,
      {
        operationType: 'lot_animal_dg',
        expectedUpdatedAt,
      }
    );
  }

  /**
   * Grava criação de animal (matriz) em modo offline
   */
  public async recordOfflineAnimal(animal: {
    id: string;
    organization_id: string;
    farm_id: string;
    property_id?: string | null;
    tag_number: string;
    rfid_number?: string | null;
    breed_id?: string | null;
    category_id?: string | null;
    reproductive_status?: string;
    birth_date?: string | null;
    sex?: string;
    status?: string;
    notes?: string | null;
  }): Promise<void> {
    const offlineAnimal: OfflineAnimal = {
      id: animal.id,
      farm_id: animal.farm_id,
      ear_tag: animal.tag_number,
      tag_number: animal.tag_number,
      name: animal.tag_number,
      status: animal.status || 'active',
      reproductive_status: animal.reproductive_status || 'vazia',
      notes: animal.notes || null,
      category: animal.category_id || undefined,
      breed: animal.breed_id || undefined,
      property_id: animal.property_id || undefined,
      organization_id: animal.organization_id,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    await offlineDb.animals.put(offlineAnimal);

    await this.enqueueMutation('insert', 'animals', animal.id, animal.farm_id, {
      id: animal.id,
      organization_id: animal.organization_id,
      farm_id: animal.farm_id,
      property_id: animal.property_id || null,
      tag_number: animal.tag_number,
      rfid_number: animal.rfid_number || null,
      breed_id: animal.breed_id || null,
      category_id: animal.category_id || null,
      reproductive_status: animal.reproductive_status || 'vazia',
      birth_date: animal.birth_date || null,
      sex: animal.sex || 'F',
      status: animal.status || 'active',
      notes: animal.notes || null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }, animal.organization_id);
  }

  /**
   * Grava criação e vinculação de matriz diretamente a um lote em modo offline
   */
  public async recordOfflineCreateAndAddAnimalToLot(params: {
    lotId: string;
    animalId: string;
    lotAnimalId: string;
    organization_id: string;
    farm_id: string;
    property_id?: string | null;
    tag_number: string;
    rfid_number?: string | null;
    breed_id?: string | null;
    category_id?: string | null;
    reproductive_status?: string;
    birth_date?: string | null;
    breed_name?: string | null;
    category_name?: string | null;
    notes?: string | null;
  }): Promise<void> {
    // 1. Salvar o animal localmente
    await this.recordOfflineAnimal({
      id: params.animalId,
      organization_id: params.organization_id,
      farm_id: params.farm_id,
      property_id: params.property_id,
      tag_number: params.tag_number,
      rfid_number: params.rfid_number,
      breed_id: params.breed_id,
      category_id: params.category_id,
      reproductive_status: params.reproductive_status,
      birth_date: params.birth_date,
    });

    // 2. Salvar o vínculo do lote localmente
    const lotAnimalRecord: OfflineLotAnimal = {
      id: params.lotAnimalId,
      lot_id: params.lotId,
      animal_id: params.animalId,
      farm_id: params.farm_id,
      status: 'active',
      pregnancy_status: 'pendente',
      is_pregnant: null,
      animals: {
        tag_number: params.tag_number,
        reproductive_status: params.reproductive_status || 'vazia',
        breeds: params.breed_name ? { name: params.breed_name } : null,
        animal_categories: params.category_name ? { name: params.category_name } : null,
        properties: null,
      },
      bulls: null,
      semen_batches: null,
      notes: params.notes || null,
      updated_at: new Date().toISOString(),
    };
    await offlineDb.lot_animals.put(lotAnimalRecord);

    // 3. Atualizar o contador de animais no lote local
    const lot = await offlineDb.lots.get(params.lotId);
    if (lot) {
      await offlineDb.lots.update(params.lotId, {
        females_count: ((lot.females_count as number) || 0) + 1,
        updated_at: new Date().toISOString(),
      });
    }

    // 4. Enfileirar mutação de vinculação
    await this.enqueueMutation('insert', 'iatf_lot_animals', params.lotAnimalId, params.farm_id, {
      id: params.lotAnimalId,
      lot_id: params.lotId,
      animal_id: params.animalId,
      pregnancy_status: 'pendente',
      notes: params.notes || null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }, params.organization_id);
  }

  /**
   * Salva ou atualiza um registro de manejo de campo no IndexedDB
   */
  public async recordOfflineManagement(record: OfflineManagementRecord): Promise<void> {
    await offlineDb.animal_managements.put(record);

    // Se houve uso de sêmen, baixa na base local
    if (record.semen_batch_id && record.doses_used) {
      await this.decrementLocalSemenBatch(record.semen_batch_id, record.doses_used);
    }

    // Se o animal pertence a um lote, atualiza a etapa no lot_animals local
    if (record.lot_id && record.animal_id) {
      const lotAnimal = await offlineDb.lot_animals
        .where('lot_id')
        .equals(record.lot_id)
        .and((la) => la.animal_id === record.animal_id)
        .first();

      if (lotAnimal) {
        await offlineDb.lot_animals.update(lotAnimal.id, {
          current_step: record.step_code,
          is_pregnant: record.diagnosis_result === 'prenhe' ? true : record.diagnosis_result === 'vazia' ? false : lotAnimal.is_pregnant,
          updated_at: new Date().toISOString(),
        });
      }
    }

    // Enfileira para sincronização com colunas reais de animal_managements
    const baseDate = record.date || new Date().toISOString().slice(0, 10);
    const isDG = record.step_code === 'DG' || Boolean(record.diagnosis_result);
    const isIA = record.step_code === 'IA';
    await this.enqueueMutation('insert', 'animal_managements', record.id, record.farm_id, {
      id: record.id,
      lot_id: record.lot_id || null,
      animal_id: record.animal_id,
      farm_id: record.farm_id,
      start_date: baseDate,
      d0_executed_at: record.step_code === 'D0' ? baseDate : null,
      ia_executed_at: isIA ? baseDate : null,
      dg_executed_at: isDG ? baseDate : null,
      inseminator_name: record.inseminator || null,
      semen_batch_id: record.semen_batch_id || null,
      pregnancy_status: record.diagnosis_result || 'pendente',
      ia_notes: isIA ? record.notes || null : null,
      dg_notes: isDG ? record.notes || null : null,
      notes: record.notes || null,
      status: isDG ? 'concluido' : 'em_andamento',
      created_at: record.created_at || new Date().toISOString(),
    });
  }

  /**
   * Carga seletiva pré-curral: Baixa dados específicos da fazenda e lotes
   */
  public async downloadFarmDataForCurral(
    farmId: string,
    seasonId?: string,
    lotIds?: string[],
    onProgress?: (progress: { step: string; percent: number }) => void
  ): Promise<CurralPrepResult> {
    const supabase = createClient();
    const extraErrors: string[] = [];
    const updateProgress = (step: string, percent: number) => {
      if (onProgress) onProgress({ step, percent });
    };

    updateProgress('Conectando ao servidor...', 5);

    // 1. Fazenda e Estações
    updateProgress('Baixando dados da propriedade e estações...', 15);
    const { data: farmData, error: farmErr } = await supabase
      .from('farms')
      .select('*')
      .eq('id', farmId)
      .single();

    if (farmErr) {
      extraErrors.push(`Fazenda: ${farmErr.message}`);
    } else if (farmData) {
      await offlineDb.farms.put(farmData as OfflineFarm);
      if (farmData.organization_id && typeof window !== 'undefined') {
        localStorage.setItem('iatf_current_org_id', farmData.organization_id);
      }
    }

    const orgId =
      farmData?.organization_id ||
      (typeof window !== 'undefined' ? localStorage.getItem('iatf_current_org_id') || undefined : undefined);

    let seasonsQuery = supabase.from('reproductive_seasons').select('*');
    if (orgId) seasonsQuery = seasonsQuery.eq('organization_id', orgId);
    const { data: seasonsData, error: seasonsErr } = await seasonsQuery;
    if (seasonsErr) {
      extraErrors.push(`Estações reprodutivas: ${seasonsErr.message}`);
    } else if (seasonsData && seasonsData.length > 0) {
      await offlineDb.seasons.bulkPut(seasonsData as OfflineSeason[]);
    }

    // 1b. Raças, Categorias e Retiros/Propriedades da Fazenda
    updateProgress('Baixando raças, categorias e retiros...', 22);
    try {
      let breedsQ = supabase.from('breeds').select('*');
      let catsQ = supabase.from('animal_categories').select('*');
      if (orgId) {
        breedsQ = breedsQ.eq('organization_id', orgId);
        catsQ = catsQ.eq('organization_id', orgId);
      }
      const [breedsRes, catsRes, propsRes] = await Promise.all([
        breedsQ,
        catsQ,
        supabase.from('properties').select('*').eq('farm_id', farmId),
      ]);

      if (breedsRes.error) extraErrors.push(`Raças: ${breedsRes.error.message}`);
      else if (breedsRes.data && breedsRes.data.length > 0) await offlineDb.breeds.bulkPut(breedsRes.data as OfflineBreed[]);

      if (catsRes.error) extraErrors.push(`Categorias: ${catsRes.error.message}`);
      else if (catsRes.data && catsRes.data.length > 0) await offlineDb.categories.bulkPut(catsRes.data as OfflineCategory[]);

      if (propsRes.error) extraErrors.push(`Propriedades/Retiros: ${propsRes.error.message}`);
      else if (propsRes.data && propsRes.data.length > 0) await offlineDb.properties.bulkPut(propsRes.data as OfflineProperty[]);
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'erro inesperado';
      extraErrors.push(`Raças/categorias/retiros: ${msg}`);
    }

    // 2. Lotes de IATF
    updateProgress('Baixando lotes selecionados...', 30);
    let lotQuery = supabase.from('iatf_lots').select('*').eq('farm_id', farmId);
    if (lotIds && lotIds.length > 0) {
      lotQuery = lotQuery.in('id', lotIds);
    } else if (seasonId && seasonId !== 'all') {
      lotQuery = lotQuery.eq('season_id', seasonId);
    }
    const { data: lotsData, error: lotsErr } = await lotQuery;
    const downloadedLots = (lotsData as OfflineLot[]) || [];
    const lotsError = lotsErr ? `Lotes IATF: ${lotsErr.message}` : null;
    if (!lotsErr && downloadedLots.length > 0) {
      await offlineDb.lots.bulkPut(downloadedLots);
    }

    // 3. Vínculos de Animais nos Lotes (com tombstone para lotes baixados)
    updateProgress('Baixando matrizes e fichas zootécnicas...', 50);
    const targetLotIds = downloadedLots.map((l) => l.id);
    let serverAnimalsCount = 0;
    let animalsError: string | null = null;
    const protectedQueue = await offlineDb.sync_queue.toArray();
    const protectedLotAnimalIds = new Set(
      protectedQueue
        .filter((q) => q.table === 'iatf_lot_animals' && q.record_id && q.status !== 'synced')
        .map((q) => q.record_id as string)
    );

    if (targetLotIds.length > 0) {
      const { data: lotAnimalsData, error: laErr } = await supabase
        .from('iatf_lot_animals')
        .select(`
          *,
          animals (tag_number, reproductive_status, breeds(name), animal_categories(name), properties(name)),
          bulls (name),
          semen_batches (batch_number)
        `)
        .in('lot_id', targetLotIds);

      if (laErr) {
        animalsError = `Vínculos de matrizes: ${laErr.message}`;
      } else if (lotAnimalsData) {
        serverAnimalsCount = lotAnimalsData.length;
        const serverIds = new Set(lotAnimalsData.map((r) => r.id as string));
        const toPut = lotAnimalsData.filter((r) => !protectedLotAnimalIds.has(r.id as string));
        if (toPut.length > 0) {
          await offlineDb.lot_animals.bulkPut(toPut as unknown as OfflineLotAnimal[]);
        }
        const existingLocal = await offlineDb.lot_animals.where('lot_id').anyOf(targetLotIds).toArray();
        const toDelete = existingLocal.map((r) => r.id).filter((id) => !serverIds.has(id) && !protectedLotAnimalIds.has(id));
        if (toDelete.length > 0) {
          await offlineDb.lot_animals.bulkDelete(toDelete);
        }

        const animalIds = Array.from(new Set(lotAnimalsData.map((la) => la.animal_id)));
        for (let i = 0; i < animalIds.length; i += 200) {
          const chunk = animalIds.slice(i, i + 200);
          const { data: animalsData, error: aErr } = await supabase.from('animals').select('*').in('id', chunk);
          if (aErr) {
            animalsError = `Cadastro de matrizes: ${aErr.message}`;
          } else if (animalsData && animalsData.length > 0) {
            await offlineDb.animals.bulkPut(animalsData.map((a) => ({ ...a, ear_tag: a.tag_number })) as OfflineAnimal[]);
          }
        }
      }
    }

    // 4. Protocolos Reprodutivos
    updateProgress('Baixando protocolos hormonais...', 65);
    const { data: protocolsData, error: protocolsErr } = await supabase.from('protocols').select('*, protocol_steps(*)');
    const protocolsError = protocolsErr ? `Protocolos hormonais: ${protocolsErr.message}` : null;
    if (!protocolsErr && protocolsData && protocolsData.length > 0) {
      await offlineDb.protocols.bulkPut(protocolsData as OfflineProtocol[]);
    }

    // 5. Touros, Estoque Genético da Fonte Única e Reservas Ativas
    updateProgress('Baixando reprodutores, partidas e reservas...', 80);
    const { data: bullsData, error: bullsErr } = await supabase.from('bulls').select('*, breeds(id, name)');
    if (bullsErr) {
      extraErrors.push(`Reprodutores: ${bullsErr.message}`);
    } else if (bullsData && bullsData.length > 0) {
      await offlineDb.bulls.bulkPut(bullsData as OfflineBull[]);
    }

    let stockQuery = supabase.from('v_genetic_inventory_available').select('*').eq('material_type', 'SEMEN');
    if (orgId) stockQuery = stockQuery.eq('organization_id', orgId);
    const { data: stockData, error: stockErr } = await stockQuery;
    const downloadedBatches = (stockData as unknown as OfflineGeneticStockOption[]) || [];
    const stockError = stockErr ? `Estoque genético (v_genetic_inventory_available): ${stockErr.message}` : null;
    const serverBatchesCount = stockErr
      ? 0
      : downloadedBatches.filter((b) => Number(b.quantity_free || 0) > 0).length;

    if (!stockErr) {
      const serverBalIds = new Set(downloadedBatches.map((b) => b.balance_id));
      if (downloadedBatches.length > 0) {
        await offlineDb.genetic_stock_available.bulkPut(downloadedBatches);
      }
      const localBal = await offlineDb.genetic_stock_available.toArray();
      const stale = localBal.map((b) => b.balance_id).filter((id) => !serverBalIds.has(id));
      if (stale.length > 0) {
        await offlineDb.genetic_stock_available.bulkDelete(stale);
      }
    }

    let reservationsQuery = supabase
      .from('genetic_inventory_reservations')
      .select('id, organization_id, farm_id, lot_id, batch_id, tank_id, canister_id, owner_client_id, quantity_reserved, quantity_consumed, quantity_released, status, expires_at, updated_at')
      .eq('status', 'active');
    if (orgId) reservationsQuery = reservationsQuery.eq('organization_id', orgId);
    const { data: reservationsData, error: reservationsErr } = await reservationsQuery;
    const downloadedReservations = (reservationsData as unknown as OfflineGeneticReservation[]) || [];
    const reservationsError = reservationsErr
      ? `Reservas de estoque (genetic_inventory_reservations): ${reservationsErr.message}`
      : null;
    const serverReservationsCount = reservationsErr ? 0 : downloadedReservations.length;

    if (!reservationsErr) {
      const serverResIds = new Set(downloadedReservations.map((r) => r.id));
      if (downloadedReservations.length > 0) {
        await offlineDb.genetic_reservations.bulkPut(downloadedReservations);
      }
      const localRes = await offlineDb.genetic_reservations.toArray();
      const staleRes = localRes
        .filter((r) => !orgId || r.organization_id === orgId)
        .map((r) => r.id)
        .filter((id) => !serverResIds.has(id));
      if (staleRes.length > 0) {
        await offlineDb.genetic_reservations.bulkDelete(staleRes);
      }
    }

    // 6. Manejos
    updateProgress('Baixando histórico de manejos reprodutivos...', 90);
    try {
      const { data: managementsData, error: mgmtErr } = await supabase.from('animal_managements').select('*').eq('farm_id', farmId);
      if (mgmtErr) {
        extraErrors.push(`Histórico de manejos: ${mgmtErr.message}`);
      } else if (managementsData && managementsData.length > 0) {
        await offlineDb.animal_managements.bulkPut(
          managementsData.map((m: Record<string, unknown>): OfflineManagementRecord => ({
            ...m,
            id: m.id as string,
            lot_id: (m.lot_id as string) || '',
            animal_id: m.animal_id as string,
            farm_id: (m.farm_id as string) || farmId,
            step_code: (m.dg_executed_at ? 'DG' : m.ia_executed_at ? 'IA' : m.d9_executed_at ? 'D9' : 'D0') as 'D0' | 'D7' | 'D8' | 'D9' | 'IA' | 'DG',
            date: ((m.dg_executed_at || m.ia_executed_at || m.d9_executed_at || m.d0_executed_at || m.start_date) as string) || new Date().toISOString().split('T')[0],
            inseminator: (m.inseminator_name || m.d9_responsible || m.d0_responsible) as string | undefined,
            semen_batch_id: m.semen_batch_id as string | undefined,
            notes: (m.dg_notes || m.ia_notes || m.d9_notes || m.d0_notes || m.notes) as string | undefined,
            created_at: (m.created_at as string) || new Date().toISOString(),
            updated_at: (m.updated_at as string) || new Date().toISOString(),
          }))
        );
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'erro inesperado';
      extraErrors.push(`Histórico de manejos: ${msg}`);
    }

    // 7. Conferência real diretamente na base local (IndexedDB)
    updateProgress('Conferindo dados gravados na base local...', 96);
    const localFarm = await offlineDb.farms.get(farmId);
    const farmLoaded = Boolean(localFarm);

    const allLocalSeasons = await offlineDb.seasons.toArray();
    const seasonLoaded = allLocalSeasons.filter((s) => !orgId || s.organization_id === orgId).length > 0;

    const allLocalProtocols = await offlineDb.protocols.toArray();
    const protocolsLoaded = allLocalProtocols.length > 0;

    let localLotsCount = 0;
    let localAnimalsCount = 0;
    if (targetLotIds.length > 0) {
      const localLots = await offlineDb.lots.bulkGet(targetLotIds);
      localLotsCount = localLots.filter(Boolean).length;
      const localLotAnimals = await offlineDb.lot_animals.where('lot_id').anyOf(targetLotIds).toArray();
      localAnimalsCount = localLotAnimals.length;
    }

    const allLocalStock = await offlineDb.genetic_stock_available.toArray();
    const localStockRows = allLocalStock.filter(
      (b) => (!orgId || b.organization_id === orgId) && b.material_type === 'SEMEN' && Number(b.quantity_free || 0) > 0
    );
    const localBatchesCount = localStockRows.length;
    const localTotalFreeDoses = localStockRows.reduce((acc, row) => acc + Number(row.quantity_free || 0), 0);

    const allLocalReservations = await offlineDb.genetic_reservations.toArray();
    const localReservationsCount = allLocalReservations.filter(
      (r) => (!orgId || r.organization_id === orgId) && r.status === 'active'
    ).length;

    // 8. Verifica rotas pré-cacheadas pelo Service Worker
    const requiredRoutes = ['/', '/lots', '/animals', '/agenda', '/estoque-semen'];
    let cachedRoutesCount = 0;
    let routesCached = false;
    if (typeof window !== 'undefined' && 'caches' in window) {
      const results = await Promise.all(requiredRoutes.map((r) => caches.match(r)));
      cachedRoutesCount = results.filter(Boolean).length;
      routesCached = cachedRoutesCount === requiredRoutes.length;
    }

    const evaluation = evaluateCurralPrepChecklist({
      farmLoaded,
      seasonLoaded,
      routesCached,
      lotsError,
      serverLotsCount: downloadedLots.length,
      localLotsCount,
      animalsError,
      serverAnimalsCount,
      localAnimalsCount,
      stockError,
      serverBatchesCount,
      localBatchesCount,
      reservationsError,
      serverReservationsCount,
      localReservationsCount,
      protocolsError,
      protocolsLoaded,
      extraErrors,
    });

    updateProgress(
      evaluation.ready ? 'Base local pronta para o curral!' : 'Preparo parcial concluído — verifique pendências.',
      100
    );

    return {
      ready: evaluation.ready,
      appVersion: APP_VERSION,
      routesCached,
      cachedRoutesCount,
      requiredRoutesCount: requiredRoutes.length,
      farmLoaded,
      seasonLoaded,
      lotsCount: localLotsCount,
      animalsCount: localAnimalsCount,
      batchesCount: localBatchesCount,
      totalFreeDoses: localTotalFreeDoses,
      reservationsCount: localReservationsCount,
      reservationsLoaded: !reservationsError,
      missingItems: evaluation.missingItems,
      errors: evaluation.errors,
    };
  }

  /**
   * Exporta a caixa-preta de auditoria local em formato JSON (com versão e org)
   */
  public async exportBlackboxBackup(): Promise<string> {
    const logs = await offlineDb.audit_log.toArray();
    const queue = await offlineDb.sync_queue.toArray();
    const conflicts = await offlineDb.sync_conflicts.toArray();
    const managements = await offlineDb.animal_managements.toArray();
    const orgId = typeof window !== 'undefined' ? localStorage.getItem('iatf_current_org_id') : null;

    const backup = {
      schemaVersion: 2,
      appVersion: APP_VERSION,
      organizationId: orgId,
      userId: getStoredUserId() || null,
      deviceId: getOrCreateDeviceId(),
      exportedAt: new Date().toISOString(),
      managementsCount: managements.length,
      pendingQueueCount: queue.length,
      conflictsCount: conflicts.length,
      auditLogsCount: logs.length,
      managements,
      pendingQueue: queue,
      conflicts,
      auditLogs: logs,
    };

    return JSON.stringify(backup, null, 2);
  }

  /**
   * Restaura backup local validando organização e deduplicando por event_id
   */
  public async importBlackboxBackup(
    jsonString: string
  ): Promise<{ success: boolean; restoredQueue: number; skippedDuplicates: number; error?: string }> {
    try {
      const parsed = JSON.parse(jsonString) as {
        organizationId?: string | null;
        pendingQueue?: SyncQueueItem[];
        managements?: OfflineManagementRecord[];
      };
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.pendingQueue)) {
        return { success: false, restoredQueue: 0, skippedDuplicates: 0, error: 'Arquivo de backup inválido ou incompleto.' };
      }

      const currentOrgId = typeof window !== 'undefined' ? localStorage.getItem('iatf_current_org_id') : null;
      if (parsed.organizationId && currentOrgId && parsed.organizationId !== currentOrgId) {
        return {
          success: false,
          restoredQueue: 0,
          skippedDuplicates: 0,
          error: 'Backup pertence a outra organização. Restauração bloqueada por segurança.',
        };
      }

      const existingQueue = await offlineDb.sync_queue.toArray();
      const existingEventIds = new Set(existingQueue.map((q) => q.event_id).filter(Boolean));
      let restoredQueue = 0;
      let skippedDuplicates = 0;

      for (const item of parsed.pendingQueue) {
        const eventId = item.event_id || crypto.randomUUID();
        if (existingEventIds.has(eventId)) {
          skippedDuplicates++;
          continue;
        }
        const clone: SyncQueueItem = {
          ...item,
          id: undefined,
          event_id: eventId,
          status: item.status === 'processing' ? 'pending' : (item.status || 'pending'),
        };
        await offlineDb.sync_queue.add(clone);
        existingEventIds.add(eventId);
        restoredQueue++;
      }

      if (Array.isArray(parsed.managements) && parsed.managements.length > 0) {
        await offlineDb.animal_managements.bulkPut(parsed.managements);
      }

      this.notify();
      return { success: true, restoredQueue, skippedDuplicates };
    } catch (err) {
      return {
        success: false,
        restoredQueue: 0,
        skippedDuplicates: 0,
        error: err instanceof Error ? err.message : 'Falha ao ler JSON do backup.',
      };
    }
  }
}

export const syncEngine = new SyncEngine();
