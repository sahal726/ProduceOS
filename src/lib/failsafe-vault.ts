import { ERPStoreData } from '@/types';
import { getLocalDateString } from './calculations';

const VAULT_DB_NAME = 'produceos_failsafe_vault_v1';
const VAULT_STORE_NAME = 'snapshots';
const VAULT_FALLBACK_KEY = 'produce_os_vault_fallback_v1';
const LAST_EXPORT_KEY = 'produce_os_last_export_at_v1';
const MAX_SNAPSHOTS = 25;

export type SnapshotReason = 'auto' | 'manual' | 'pre-sync' | 'pre-restore';

export interface DataRecordCounts {
  purchases: number;
  sales: number;
  payments: number;
  expenses: number;
  farmers: number;
  parties: number;
  weight_losses: number;
  totalTransactions: number;
}

export interface VaultSnapshot {
  id: string;
  created_at: string;
  reason: SnapshotReason;
  label: string;
  counts: DataRecordCounts;
  fingerprint: string;
  data: ERPStoreData;
}

/**
 * Summarize record counts for a store snapshot.
 */
export function countDataRecords(data: ERPStoreData): DataRecordCounts {
  const purchases = data.purchases?.length || 0;
  const sales = data.sales?.length || 0;
  const payments = data.payments?.length || 0;
  const expenses = data.expenses?.length || 0;
  const farmers = data.farmers?.length || 0;
  const parties = data.parties?.length || 0;
  const weight_losses = data.weight_losses?.length || 0;
  return {
    purchases,
    sales,
    payments,
    expenses,
    farmers,
    parties,
    weight_losses,
    totalTransactions: purchases + sales + payments + expenses + weight_losses,
  };
}

/**
 * Returns true if the store has any user-entered business records or contacts.
 */
export function hasMeaningfulData(data: ERPStoreData): boolean {
  const c = countDataRecords(data);
  return c.totalTransactions > 0 || c.farmers > 0 || c.parties > 0;
}

/**
 * Detects an unexpected wipe (e.g., an empty store replacing one with transactions).
 */
export function isSuspiciousWipe(prevData: ERPStoreData, nextData: ERPStoreData): boolean {
  const prevCounts = countDataRecords(prevData);
  const nextCounts = countDataRecords(nextData);
  const prevHasLedgerData = prevCounts.totalTransactions > 0 || prevCounts.farmers > 0 || prevCounts.parties > 0;
  const nextIsEmpty =
    nextCounts.totalTransactions === 0 && nextCounts.farmers === 0 && nextCounts.parties === 0;
  return prevHasLedgerData && nextIsEmpty;
}

/**
 * Compute a lightweight fingerprint so auto-snapshots skip identical states.
 */
export function computeDataFingerprint(data: ERPStoreData): string {
  const c = countDataRecords(data);
  const sumPurchases = (data.purchases || []).reduce((s, p) => s + (p.total_amount || 0), 0);
  const sumSales = (data.sales || []).reduce((s, sl) => s + (sl.total_amount || 0), 0);
  const sumPayments = (data.payments || []).reduce((s, py) => s + (py.amount || 0), 0);
  const latestIds = [
    data.purchases?.[0]?.id || '',
    data.sales?.[0]?.id || '',
    data.payments?.[0]?.id || '',
    data.expenses?.[0]?.id || '',
  ].join(',');
  return `p:${c.purchases}|s:${c.sales}|py:${c.payments}|ex:${c.expenses}|f:${c.farmers}|pt:${c.parties}|wl:${c.weight_losses}|tp:${sumPurchases}|ts:${sumSales}|tpy:${sumPayments}|l:${latestIds}`;
}

/**
 * Build backward-compatible JSON backup payload with metadata and filename.
 */
export function createBackupFilePayload(data: ERPStoreData): {
  json: string;
  filename: string;
  counts: DataRecordCounts;
} {
  const now = new Date();
  const datePart = getLocalDateString(now);
  const timePart = [
    String(now.getHours()).padStart(2, '0'),
    String(now.getMinutes()).padStart(2, '0'),
  ].join('-');
  const counts = countDataRecords(data);
  const payload = {
    ...data,
    _backup_meta: {
      app: 'ProduceOS',
      format: 'produceos-failsafe-v1',
      exported_at: now.toISOString(),
      counts,
    },
  };
  return {
    json: JSON.stringify(payload, null, 2),
    filename: `produceos_backup_${datePart}_${timePart}.json`,
    counts,
  };
}

/**
 * Parse and validate an imported JSON string into store data if valid.
 */
export function parseBackupPayload(jsonStr: string): ERPStoreData | null {
  try {
    const parsed = JSON.parse(jsonStr);
    const candidate = parsed?.data && parsed.data.settings ? parsed.data : parsed;
    if (
      candidate &&
      typeof candidate === 'object' &&
      Array.isArray(candidate.products) &&
      candidate.settings &&
      typeof candidate.settings === 'object'
    ) {
      // Strip internal backup metadata before saving into store
      const cleaned = { ...candidate } as Record<string, unknown>;
      delete cleaned._backup_meta;
      return cleaned as unknown as ERPStoreData;
    }
  } catch (e) {
    console.error('Failed to parse backup JSON:', e);
  }
  return null;
}

export function getLastExportedAt(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return localStorage.getItem(LAST_EXPORT_KEY);
  } catch {
    return null;
  }
}

export function setLastExportedAt(iso: string = new Date().toISOString()): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(LAST_EXPORT_KEY, iso);
  } catch {
    // ignore
  }
}

function openVaultDB(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(VAULT_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(VAULT_STORE_NAME)) {
          db.createObjectStore(VAULT_STORE_NAME, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function readFallbackSnapshots(): VaultSnapshot[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(VAULT_FALLBACK_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) return arr;
    }
  } catch {
    // ignore
  }
  return [];
}

function writeFallbackSnapshots(list: VaultSnapshot[]): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(VAULT_FALLBACK_KEY, JSON.stringify(list.slice(0, 3)));
  } catch {
    // ignore quota issues in fallback
  }
}

/**
 * List all saved point-in-time snapshots, newest first.
 */
export async function listVaultSnapshots(): Promise<VaultSnapshot[]> {
  const db = await openVaultDB();
  if (!db) {
    return readFallbackSnapshots().sort((a, b) => b.created_at.localeCompare(a.created_at));
  }
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(VAULT_STORE_NAME, 'readonly');
      const store = tx.objectStore(VAULT_STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const items = (req.result || []) as VaultSnapshot[];
        items.sort((a, b) => b.created_at.localeCompare(a.created_at));
        db.close();
        resolve(items);
      };
      req.onerror = () => {
        db.close();
        resolve(readFallbackSnapshots());
      };
    } catch {
      db.close();
      resolve(readFallbackSnapshots());
    }
  });
}

/**
 * Save a point-in-time snapshot into IndexedDB (with deduplication for auto snapshots).
 */
export async function saveVaultSnapshot(
  data: ERPStoreData,
  reason: SnapshotReason,
  customLabel?: string
): Promise<VaultSnapshot | null> {
  if (typeof window === 'undefined') return null;

  const existing = await listVaultSnapshots();
  const fingerprint = computeDataFingerprint(data);

  if (reason === 'auto' && existing.length > 0 && existing[0].fingerprint === fingerprint) {
    return existing[0];
  }

  const now = new Date();
  const defaultLabels: Record<SnapshotReason, string> = {
    auto: 'Auto-Snapshot',
    manual: 'Manual Fail-Safe Point',
    'pre-sync': 'Pre-Sync Guard',
    'pre-restore': 'Safety Point Before Restore',
  };

  const snapshot: VaultSnapshot = {
    id: `snap-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    created_at: now.toISOString(),
    reason,
    label: customLabel || defaultLabels[reason],
    counts: countDataRecords(data),
    fingerprint,
    data: JSON.parse(JSON.stringify(data)) as ERPStoreData,
  };

  const db = await openVaultDB();
  if (!db) {
    const next = [snapshot, ...existing].slice(0, 3);
    writeFallbackSnapshots(next);
    return snapshot;
  }

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(VAULT_STORE_NAME, 'readwrite');
      const store = tx.objectStore(VAULT_STORE_NAME);
      store.put(snapshot);

      // Trim excess snapshots beyond MAX_SNAPSHOTS
      if (existing.length >= MAX_SNAPSHOTS) {
        const toRemove = existing.slice(MAX_SNAPSHOTS - 1);
        for (const old of toRemove) {
          store.delete(old.id);
        }
      }

      tx.oncomplete = () => {
        db.close();
        resolve(snapshot);
      };
      tx.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

/**
 * Remove a snapshot by ID from the vault.
 */
export async function deleteVaultSnapshot(id: string): Promise<void> {
  const db = await openVaultDB();
  if (!db) {
    const remaining = readFallbackSnapshots().filter((s) => s.id !== id);
    writeFallbackSnapshots(remaining);
    return;
  }
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(VAULT_STORE_NAME, 'readwrite');
      tx.objectStore(VAULT_STORE_NAME).delete(id);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}
