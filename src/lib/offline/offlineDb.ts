import Dexie, { type Table } from 'dexie';

export interface OfflineFarm {
  id: string;
  organization_id?: string;
  name: string;
  code?: string;
  updated_at?: string;
  [key: string]: unknown;
}

export interface OfflineSeason {
  id: string;
  farm_id?: string;
  name: string;
  status: 'active' | 'closed';
  start_date?: string;
  end_date?: string;
  updated_at?: string;
  [key: string]: unknown;
}

export interface OfflineLot {
  id: string;
  farm_id: string;
  season_id?: string;
  code: string;
  name: string;
  protocol_id?: string;
  status?: string;
  females_count?: number;
  inseminated_count?: number;
  pregnant_count?: number;
  start_date?: string | null;
  ia_planned_date?: string | null;
  dg_planned_date?: string | null;
  updated_at?: string;
  [key: string]: unknown;
}

export interface OfflineAnimal {
  id: string;
  farm_id: string;
  ear_tag: string;
  name?: string;
  category?: string;
  breed?: string;
  status?: string;
  lot_id?: string;
  updated_at?: string;
  [key: string]: unknown;
}

export interface OfflineLotAnimal {
  id: string;
  lot_id: string;
  animal_id: string;
  farm_id?: string;
  status?: string;
  current_step?: string;
  is_pregnant?: boolean | null;
  updated_at?: string;
  [key: string]: unknown;
}

export interface OfflineProtocol {
  id: string;
  organization_id?: string;
  name: string;
  description?: string;
  steps?: unknown;
  updated_at?: string;
  [key: string]: unknown;
}

export interface OfflineBull {
  id: string;
  farm_id?: string;
  name: string;
  code?: string;
  breed?: string;
  central?: string;
  updated_at?: string;
  [key: string]: unknown;
}

export interface OfflineGeneticTank {
  id: string;
  farm_id: string;
  name: string;
  serial_number?: string;
  canisters_count?: number;
  status?: string;
  updated_at?: string;
  [key: string]: unknown;
}

export interface OfflineGeneticCanister {
  id: string;
  tank_id: string;
  number: number;
  color?: string;
  capacity?: number;
  updated_at?: string;
  [key: string]: unknown;
}

export interface OfflineGeneticBatch {
  id: string;
  farm_id: string;
  canister_id?: string;
  tank_id?: string;
  bull_name: string;
  bull_breed?: string;
  batch_number?: string;
  current_doses: number;
  updated_at?: string;
  [key: string]: unknown;
}

export interface OfflineManagementRecord {
  id: string;
  lot_id: string;
  animal_id: string;
  farm_id?: string;
  step_code: string;
  date: string;
  inseminator?: string;
  bull_name?: string;
  semen_batch_id?: string;
  doses_used?: number;
  diagnosis_result?: 'prenhe' | 'prenha' | 'vazia' | 'duvidosa' | 'inconclusivo' | null;
  notes?: string;
  start_date?: string | null;
  d7_date?: string | null;
  d9_date?: string | null;
  ia_date?: string | null;
  dg_date?: string | null;
  d0_executed_at?: string | null;
  d7_executed_at?: string | null;
  d9_executed_at?: string | null;
  ia_executed_at?: string | null;
  dg_executed_at?: string | null;
  created_at: string;
  updated_at?: string;
  [key: string]: unknown;
}

export interface OfflineSemenBatch {
  id: string;
  organization_id?: string;
  bull_id?: string;
  batch_number: string;
  supplier_central?: string | null;
  initial_quantity?: number;
  used_quantity?: number;
  lost_quantity?: number;
  bulls?: { name: string; code: string | null } | null;
  updated_at?: string;
  [key: string]: unknown;
}

export interface SyncQueueItem {
  id?: number;
  event_id: string;
  user_id?: string;
  device_id?: string;
  operation_type?: string;
  depends_on_event_id?: string | null;
  expected_updated_at?: string | null;
  action: 'insert' | 'update' | 'delete' | 'custom_rpc';
  table: string;
  record_id?: string;
  farm_id?: string;
  organization_id?: string;
  payload: Record<string, unknown>;
  created_at: string;
  status: 'pending' | 'processing' | 'failed' | 'conflict' | 'synced';
  retry_count: number;
  last_error?: string;
}

export interface OfflineGeneticStockOption {
  balance_id: string;
  organization_id: string;
  farm_id: string;
  batch_id: string;
  batch_number: string;
  rack_code?: string | null;
  material_id: string;
  material_type: string;
  sire_id?: string | null;
  bull_name?: string | null;
  bull_code?: string | null;
  breed_name?: string | null;
  sexing?: string;
  package_type?: string;
  cryopreservation?: string;
  tank_id: string;
  tank_number: string;
  tank_name: string;
  canister_id: string;
  canister_position: number;
  canister_nickname?: string | null;
  owner_client_id?: string | null;
  owner_client_name?: string | null;
  quantity_physical: number;
  quantity_reserved: number;
  quantity_in_transit: number;
  quantity_free: number;
  updated_at?: string;
}

export interface OfflineGeneticReservation {
  id: string;
  organization_id: string;
  farm_id: string;
  lot_id?: string | null;
  batch_id: string;
  tank_id: string;
  canister_id: string;
  owner_client_id?: string | null;
  quantity_reserved: number;
  quantity_consumed: number;
  quantity_released: number;
  status: string;
  expires_at?: string | null;
  updated_at?: string;
}

export interface SyncConflictItem {
  id?: number;
  event_id: string;
  queue_item_id?: number;
  entity_table: string;
  record_id?: string;
  operation_type: string;
  reason: string;
  server_snapshot: Record<string, unknown>;
  client_payload: Record<string, unknown>;
  created_at: string;
  resolved: boolean;
}

export interface AuditLogItem {
  id?: number;
  timestamp: string;
  action: string;
  table: string;
  description: string;
  payload?: unknown;
}

export interface OfflineBreed {
  id: string;
  name: string;
  organization_id?: string;
  updated_at?: string;
}

export interface OfflineCategory {
  id: string;
  name: string;
  organization_id?: string;
  updated_at?: string;
}

export interface OfflineProperty {
  id: string;
  farm_id: string;
  name: string;
  code?: string | null;
  organization_id?: string;
  updated_at?: string;
}

export interface OfflineManagementEvent {
  id: string;
  organization_id?: string;
  farm_id?: string;
  lot_id?: string | null;
  step_code?: string;
  step_name: string;
  planned_date: string;
  execution_date?: string | null;
  responsible_name?: string | null;
  status: string;
  event_type: string;
  animals_worked_count?: number;
  losses_count?: number;
  created_at?: string;
  updated_at?: string;
  [key: string]: unknown;
}

export interface OfflineVeterinarian {
  id: string;
  organization_id?: string;
  name: string;
  crmv?: string | null;
  phone?: string | null;
  email?: string | null;
  is_default?: boolean;
  updated_at?: string;
  [key: string]: unknown;
}

export class IATFOfflineDatabase extends Dexie {
  farms!: Table<OfflineFarm, string>;
  seasons!: Table<OfflineSeason, string>;
  lots!: Table<OfflineLot, string>;
  animals!: Table<OfflineAnimal, string>;
  lot_animals!: Table<OfflineLotAnimal, string>;
  protocols!: Table<OfflineProtocol, string>;
  bulls!: Table<OfflineBull, string>;
  semen_batches!: Table<OfflineSemenBatch, string>;
  genetic_tanks!: Table<OfflineGeneticTank, string>;
  genetic_canisters!: Table<OfflineGeneticCanister, string>;
  genetic_batches!: Table<OfflineGeneticBatch, string>;
  genetic_stock_available!: Table<OfflineGeneticStockOption, string>;
  genetic_reservations!: Table<OfflineGeneticReservation, string>;
  animal_managements!: Table<OfflineManagementRecord, string>;
  sync_queue!: Table<SyncQueueItem, number>;
  sync_conflicts!: Table<SyncConflictItem, number>;
  audit_log!: Table<AuditLogItem, number>;
  breeds!: Table<OfflineBreed, string>;
  categories!: Table<OfflineCategory, string>;
  properties!: Table<OfflineProperty, string>;
  management_events!: Table<OfflineManagementEvent, string>;
  veterinarians!: Table<OfflineVeterinarian, string>;

  constructor(dbName = 'IATF_Master_Offline_DB') {
    super(dbName);
    this.version(1).stores({
      farms: 'id, organization_id, name',
      seasons: 'id, farm_id, status',
      lots: 'id, farm_id, season_id, code, status',
      animals: 'id, farm_id, ear_tag, status, category',
      lot_animals: 'id, lot_id, animal_id, farm_id',
      protocols: 'id, organization_id, name',
      bulls: 'id, farm_id, name, code',
      genetic_tanks: 'id, farm_id, status',
      genetic_canisters: 'id, tank_id, number',
      genetic_batches: 'id, farm_id, canister_id, bull_name, current_doses',
      animal_managements: 'id, lot_id, animal_id, farm_id, step_code, date',
      sync_queue: '++id, status, table, action, farm_id, created_at',
      audit_log: '++id, timestamp, action, table',
    });

    this.version(2).stores({
      farms: 'id, organization_id, name',
      seasons: 'id, farm_id, status, organization_id',
      lots: 'id, farm_id, season_id, code, status, organization_id',
      animals: 'id, farm_id, ear_tag, status, category, organization_id',
      lot_animals: 'id, lot_id, animal_id, farm_id',
      protocols: 'id, organization_id, name',
      bulls: 'id, farm_id, name, code, organization_id',
      semen_batches: 'id, organization_id, bull_id, batch_number',
      genetic_tanks: 'id, farm_id, status',
      genetic_canisters: 'id, tank_id, number',
      genetic_batches: 'id, farm_id, canister_id, bull_name, current_doses',
      animal_managements: 'id, lot_id, animal_id, farm_id, step_code, date, organization_id',
      sync_queue: '++id, status, table, action, farm_id, created_at',
      audit_log: '++id, timestamp, action, table',
    });

    this.version(3).stores({
      farms: 'id, organization_id, name',
      seasons: 'id, farm_id, status, organization_id',
      lots: 'id, farm_id, season_id, code, status, organization_id',
      animals: 'id, farm_id, ear_tag, tag_number, status, category, organization_id',
      lot_animals: 'id, lot_id, animal_id, farm_id',
      protocols: 'id, organization_id, name',
      bulls: 'id, farm_id, name, code, organization_id',
      semen_batches: 'id, organization_id, bull_id, batch_number',
      genetic_tanks: 'id, farm_id, status',
      genetic_canisters: 'id, tank_id, number',
      genetic_batches: 'id, farm_id, canister_id, bull_name, current_doses',
      animal_managements: 'id, lot_id, animal_id, farm_id, step_code, date, organization_id',
      sync_queue: '++id, status, table, action, farm_id, created_at',
      audit_log: '++id, timestamp, action, table',
      breeds: 'id, organization_id, name',
      categories: 'id, organization_id, name',
      properties: 'id, farm_id, organization_id, name',
    });

    this.version(4).stores({
      farms: 'id, organization_id, name',
      seasons: 'id, farm_id, status, organization_id',
      lots: 'id, farm_id, season_id, code, status, organization_id',
      animals: 'id, farm_id, ear_tag, tag_number, status, category, organization_id',
      lot_animals: 'id, lot_id, animal_id, farm_id',
      protocols: 'id, organization_id, name',
      bulls: 'id, farm_id, name, code, organization_id',
      semen_batches: 'id, organization_id, bull_id, batch_number',
      genetic_tanks: 'id, farm_id, status',
      genetic_canisters: 'id, tank_id, number',
      genetic_batches: 'id, farm_id, canister_id, bull_name, current_doses',
      animal_managements: 'id, lot_id, animal_id, farm_id, step_code, date, organization_id',
      sync_queue: '++id, status, table, action, farm_id, created_at',
      audit_log: '++id, timestamp, action, table',
      breeds: 'id, organization_id, name',
      categories: 'id, organization_id, name',
      properties: 'id, farm_id, organization_id, name',
      management_events: 'id, lot_id, farm_id, planned_date, status, organization_id',
    });

    this.version(5).stores({
      farms: 'id, organization_id, name',
      seasons: 'id, farm_id, status, organization_id',
      lots: 'id, farm_id, season_id, code, status, organization_id',
      animals: 'id, farm_id, ear_tag, tag_number, status, category, organization_id',
      lot_animals: 'id, lot_id, animal_id, farm_id',
      protocols: 'id, organization_id, name',
      bulls: 'id, farm_id, name, code, organization_id',
      semen_batches: 'id, organization_id, bull_id, batch_number',
      genetic_tanks: 'id, farm_id, status',
      genetic_canisters: 'id, tank_id, number',
      genetic_batches: 'id, farm_id, canister_id, bull_name, current_doses',
      animal_managements: 'id, lot_id, animal_id, farm_id, step_code, date, organization_id',
      sync_queue: '++id, status, table, action, farm_id, created_at',
      audit_log: '++id, timestamp, action, table',
      breeds: 'id, organization_id, name',
      categories: 'id, organization_id, name',
      properties: 'id, farm_id, organization_id, name',
      management_events: 'id, lot_id, farm_id, planned_date, status, organization_id',
      veterinarians: 'id, organization_id, name, is_default',
    });

    this.version(6).stores({
      farms: 'id, organization_id, name',
      seasons: 'id, farm_id, status, organization_id',
      lots: 'id, farm_id, season_id, code, status, organization_id',
      animals: 'id, farm_id, ear_tag, tag_number, status, category, organization_id',
      lot_animals: 'id, lot_id, animal_id, farm_id',
      protocols: 'id, organization_id, name',
      bulls: 'id, farm_id, name, code, organization_id',
      semen_batches: 'id, organization_id, bull_id, batch_number',
      genetic_tanks: 'id, farm_id, status',
      genetic_canisters: 'id, tank_id, number',
      genetic_batches: 'id, farm_id, canister_id, bull_name, current_doses',
      genetic_stock_available: 'balance_id, organization_id, farm_id, batch_id, sire_id, tank_id, canister_id, owner_client_id',
      animal_managements: 'id, lot_id, animal_id, farm_id, step_code, date, organization_id',
      sync_queue: '++id, event_id, status, table, action, operation_type, record_id, farm_id, created_at',
      sync_conflicts: '++id, event_id, record_id, resolved, created_at',
      audit_log: '++id, timestamp, action, table',
      breeds: 'id, organization_id, name',
      categories: 'id, organization_id, name',
      properties: 'id, farm_id, organization_id, name',
      management_events: 'id, lot_id, farm_id, planned_date, status, organization_id',
      veterinarians: 'id, organization_id, name, is_default',
    });

    this.version(7).stores({
      farms: 'id, organization_id, name',
      seasons: 'id, farm_id, status, organization_id',
      lots: 'id, farm_id, season_id, code, status, organization_id',
      animals: 'id, farm_id, ear_tag, tag_number, status, category, organization_id',
      lot_animals: 'id, lot_id, animal_id, farm_id',
      protocols: 'id, organization_id, name',
      bulls: 'id, farm_id, name, code, organization_id',
      semen_batches: 'id, organization_id, bull_id, batch_number',
      genetic_tanks: 'id, farm_id, status',
      genetic_canisters: 'id, tank_id, number',
      genetic_batches: 'id, farm_id, canister_id, bull_name, current_doses',
      genetic_stock_available: 'balance_id, organization_id, farm_id, batch_id, sire_id, tank_id, canister_id, owner_client_id',
      genetic_reservations: 'id, organization_id, farm_id, lot_id, batch_id, status',
      animal_managements: 'id, lot_id, animal_id, farm_id, step_code, date, organization_id',
      sync_queue: '++id, event_id, status, table, action, operation_type, record_id, farm_id, created_at',
      sync_conflicts: '++id, event_id, record_id, resolved, created_at',
      audit_log: '++id, timestamp, action, table',
      breeds: 'id, organization_id, name',
      categories: 'id, organization_id, name',
      properties: 'id, farm_id, organization_id, name',
      management_events: 'id, lot_id, farm_id, planned_date, status, organization_id',
      veterinarians: 'id, organization_id, name, is_default',
    });
  }
}

const DEFAULT_OFFLINE_DB_NAME = 'IATF_Master_Offline_DB';
const OFFLINE_SCOPE_STORAGE_KEY = 'iatf_offline_db_scope';

function sanitizeScopePart(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function buildScopedDbName(userId: string | null, orgId: string | null): string {
  if (!userId && !orgId) return DEFAULT_OFFLINE_DB_NAME;
  const safeUser = userId ? sanitizeScopePart(userId) : 'anon';
  const safeOrg = orgId ? sanitizeScopePart(orgId) : 'no-org';
  return `${DEFAULT_OFFLINE_DB_NAME}__${safeUser}__${safeOrg}`;
}

let activeScopeName = (() => {
  if (typeof window !== 'undefined') {
    const saved = localStorage.getItem(OFFLINE_SCOPE_STORAGE_KEY);
    if (saved && saved.startsWith(`${DEFAULT_OFFLINE_DB_NAME}__`)) {
      return saved;
    }
  }
  return DEFAULT_OFFLINE_DB_NAME;
})();

let activeOfflineDbInstance = new IATFOfflineDatabase(activeScopeName);

export function getOfflineDbScope(): string {
  return activeScopeName;
}

export function setOfflineDbScope(userId: string | null, orgId: string | null): string {
  const nextName = buildScopedDbName(userId, orgId);
  if (nextName !== activeScopeName) {
    try {
      activeOfflineDbInstance.close();
    } catch {
      // ignore close errors
    }
    activeScopeName = nextName;
    activeOfflineDbInstance = new IATFOfflineDatabase(activeScopeName);
  }
  if (typeof window !== 'undefined') {
    if (userId || orgId) {
      localStorage.setItem(OFFLINE_SCOPE_STORAGE_KEY, activeScopeName);
    } else {
      localStorage.removeItem(OFFLINE_SCOPE_STORAGE_KEY);
    }
  }
  return activeScopeName;
}

export function resetOfflineDbScope(): void {
  setOfflineDbScope(null, null);
}

export const offlineDb: IATFOfflineDatabase = new Proxy({} as IATFOfflineDatabase, {
  get(_target, prop) {
    const value = Reflect.get(activeOfflineDbInstance as object, prop, activeOfflineDbInstance);
    return typeof value === 'function' ? value.bind(activeOfflineDbInstance) : value;
  },
});
