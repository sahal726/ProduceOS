'use client';

import React, { useEffect, useState } from 'react';
import { Modal } from './Modal';
import { useStore } from '@/lib/use-store';
import { CloudBackupSnapshot } from '@/lib/data-store';
import {
  VaultSnapshot,
  countDataRecords,
  createBackupFilePayload,
  deleteVaultSnapshot,
  getLastExportedAt,
  listVaultSnapshots,
  setLastExportedAt,
} from '@/lib/failsafe-vault';
import {
  ShieldCheck,
  Download,
  Share2,
  History,
  Upload,
  RotateCcw,
  Cloud,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Trash2,
} from 'lucide-react';

interface FailSafeVaultModalProps {
  isOpen: boolean;
  onClose: () => void;
  onNotify?: (message: string) => void;
}

function formatDateTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString('en-IN', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export const FailSafeVaultModal: React.FC<FailSafeVaultModalProps> = ({
  isOpen,
  onClose,
  onNotify,
}) => {
  const store = useStore();
  const {
    syncStatus,
    restoreFromSnapshot,
    createCloudBackupSnapshot,
    listCloudBackupSnapshots,
    importDataJSON,
  } = store;

  const [snapshots, setSnapshots] = useState<VaultSnapshot[]>([]);
  const [cloudBackups, setCloudBackups] = useState<CloudBackupSnapshot[]>([]);
  const [loadingCloudBackups, setLoadingCloudBackups] = useState(false);
  const [cloudBackupsLoaded, setCloudBackupsLoaded] = useState(false);
  const [isSavingPoint, setIsSavingPoint] = useState(false);
  const [lastExported, setLastExported] = useState<string | null>(null);
  const [activeRecoveryTab, setActiveRecoveryTab] = useState<'local' | 'cloud'>('local');

  const counts = countDataRecords(store);

  const refreshSnapshots = async () => {
    const list = await listVaultSnapshots();
    setSnapshots(list);
    setLastExported(getLastExportedAt());
  };

  useEffect(() => {
    if (isOpen) {
      refreshSnapshots();
      setCloudBackupsLoaded(false);
    }
  }, [isOpen]);

  const notify = (msg: string) => {
    if (onNotify) onNotify(msg);
  };

  const handleDownloadBackup = () => {
    const { json, filename } = createBackupFilePayload(store);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);

    const nowIso = new Date().toISOString();
    setLastExportedAt(nowIso);
    setLastExported(nowIso);
    notify(`Fail-safe backup downloaded: ${filename}`);
  };

  const handleShareBackup = async () => {
    const { json, filename, counts: c } = createBackupFilePayload(store);
    const file = new File([json], filename, { type: 'application/json' });
    const summaryText = `ProduceOS Fail-Safe Backup (${filename}): ${c.purchases} Purchases, ${c.sales} Sales, ${c.payments} Payments, ${c.farmers} Farmers, ${c.parties} Parties.`;

    try {
      if (typeof navigator !== 'undefined' && navigator.share) {
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          await navigator.share({
            title: 'ProduceOS Fail-Safe Backup',
            text: summaryText,
            files: [file],
          });
          const nowIso = new Date().toISOString();
          setLastExportedAt(nowIso);
          setLastExported(nowIso);
          notify('Backup shared successfully!');
          return;
        }
      }
    } catch (err) {
      // User cancelled share sheet
      if (err instanceof Error && err.name === 'AbortError') return;
    }

    // Fallback: download file directly if file sharing isn't supported in this browser
    handleDownloadBackup();
  };

  const handleCreateRestorePoint = async () => {
    if (isSavingPoint) return;
    setIsSavingPoint(true);
    try {
      await createCloudBackupSnapshot();
      await refreshSnapshots();
      notify('Restore point saved to device vault & Supabase cloud!');
    } finally {
      setIsSavingPoint(false);
    }
  };

  const handleRestoreSnapshot = async (snap: VaultSnapshot) => {
    const confirmed = window.confirm(
      `Restore data from "${snap.label}" (${formatDateTime(snap.created_at)})?\n\n` +
        `This snapshot has:\n` +
        `• ${snap.counts.purchases} Purchases\n` +
        `• ${snap.counts.sales} Sales\n` +
        `• ${snap.counts.payments} Payments\n` +
        `• ${snap.counts.farmers} Farmers & ${snap.counts.parties} Parties\n\n` +
        `Your current state will be auto-saved first so you can undo if needed.`
    );
    if (!confirmed) return;

    const ok = await restoreFromSnapshot(snap.data);
    if (ok) {
      await refreshSnapshots();
      notify('Data restored cleanly from device vault!');
      onClose();
    } else {
      alert('Failed to restore snapshot.');
    }
  };

  const handleLoadCloudBackups = async () => {
    setLoadingCloudBackups(true);
    try {
      const list = await listCloudBackupSnapshots();
      setCloudBackups(list);
      setCloudBackupsLoaded(true);
    } finally {
      setLoadingCloudBackups(false);
    }
  };

  const handleRestoreCloudBackup = async (row: CloudBackupSnapshot) => {
    const c = countDataRecords(row.data);
    const confirmed = window.confirm(
      `Restore from Cloud Backup "${row.id}" (Updated ${formatDateTime(row.updated_at)})?\n\n` +
        `• ${c.purchases} Purchases\n` +
        `• ${c.sales} Sales\n` +
        `• ${c.payments} Payments\n\n` +
        `Your current state will be auto-saved locally first.`
    );
    if (!confirmed) return;

    const ok = await restoreFromSnapshot(row.data);
    if (ok) {
      await refreshSnapshots();
      notify(`Restored cloud backup (${row.id})!`);
      onClose();
    } else {
      alert('Failed to restore cloud backup.');
    }
  };

  const handleFileImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async (ev) => {
      const content = ev.target?.result as string;
      const ok = importDataJSON(content);
      if (ok) {
        await refreshSnapshots();
        notify('Backup file imported and restored!');
        onClose();
      } else {
        alert('Invalid backup JSON file. Please pick a valid ProduceOS backup.');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Fail-Safe Data Vault">
      <div className="flex flex-col gap-4">
        {/* Status Summary Banner */}
        <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3 flex items-start gap-2.5">
          <ShieldCheck className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
          <div className="text-xs text-emerald-950 flex-1">
            <div className="font-bold">3-Layer Database Protection Active</div>
            <div className="text-[11px] text-emerald-800 mt-0.5 leading-snug">
              Live data: <strong>{counts.purchases}</strong> buys • <strong>{counts.sales}</strong> sales •{' '}
              <strong>{counts.payments}</strong> payments • <strong>{counts.farmers + counts.parties}</strong> contacts
            </div>
            <div className="text-[10px] text-emerald-700 mt-1 flex flex-wrap gap-x-3 gap-y-0.5">
              <span>Auto-Vault: {snapshots.length} restore points</span>
              <span>
                File Backup: {lastExported ? formatDateTime(lastExported) : 'Not downloaded yet'}
              </span>
            </div>
          </div>
        </div>

        {/* Primary Fail-Safe Actions */}
        <div className="flex flex-col gap-2">
          <button
            type="button"
            onClick={handleDownloadBackup}
            className="w-full h-11 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-98 text-white font-bold text-xs flex items-center justify-center gap-2 shadow-xs transition-all"
          >
            <Download className="w-4 h-4" />
            <span>Download Full Backup File (.json)</span>
          </button>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={handleShareBackup}
              className="h-10 rounded-xl bg-teal-50 hover:bg-teal-100 border border-teal-200 text-teal-900 font-bold text-xs flex items-center justify-center gap-1.5 transition-colors"
            >
              <Share2 className="w-3.5 h-3.5 text-teal-700" />
              <span>Send to WhatsApp / Drive</span>
            </button>

            <button
              type="button"
              onClick={handleCreateRestorePoint}
              disabled={isSavingPoint}
              className="h-10 rounded-xl bg-blue-50 hover:bg-blue-100 border border-blue-200 text-blue-900 font-bold text-xs flex items-center justify-center gap-1.5 transition-colors disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-blue-700 ${isSavingPoint ? 'animate-spin' : ''}`} />
              <span>{isSavingPoint ? 'Saving...' : 'Save Restore Point'}</span>
            </button>
          </div>

          <label className="w-full h-10 rounded-xl bg-slate-100 hover:bg-slate-200 border border-slate-200 text-slate-800 font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer transition-colors">
            <Upload className="w-3.5 h-3.5 text-slate-600" />
            <span>Restore From Downloaded Backup File (.json)</span>
            <input type="file" accept=".json" onChange={handleFileImport} className="hidden" />
          </label>
        </div>

        {/* Recovery History Section */}
        <div className="border-t border-slate-200 pt-3">
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800">
              <History className="w-3.5 h-3.5 text-slate-500" />
              <span>Point-in-Time Recovery</span>
            </div>
            <div className="flex bg-slate-100 p-0.5 rounded-lg text-[11px] font-bold">
              <button
                type="button"
                onClick={() => setActiveRecoveryTab('local')}
                className={`px-2 py-1 rounded-md transition-colors ${
                  activeRecoveryTab === 'local'
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                Device ({snapshots.length})
              </button>
              <button
                type="button"
                onClick={() => {
                  setActiveRecoveryTab('cloud');
                  if (!cloudBackupsLoaded && syncStatus !== 'unconfigured') {
                    handleLoadCloudBackups();
                  }
                }}
                className={`px-2 py-1 rounded-md transition-colors ${
                  activeRecoveryTab === 'cloud'
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                Cloud Backups
              </button>
            </div>
          </div>

          {activeRecoveryTab === 'local' ? (
            snapshots.length === 0 ? (
              <div className="text-center py-5 bg-slate-50 rounded-xl border border-dashed border-slate-200 text-xs text-slate-500">
                No device snapshots yet. Tap <strong>Save Restore Point</strong> above to create one now.
              </div>
            ) : (
              <div className="divide-y divide-slate-100 max-h-56 overflow-y-auto border border-slate-200 rounded-xl">
                {snapshots.map((snap) => (
                  <div key={snap.id} className="p-2.5 flex items-center justify-between gap-2 bg-white">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-xs font-bold text-slate-900 truncate">{snap.label}</span>
                        <span className="text-[9px] font-bold uppercase px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                          {snap.reason}
                        </span>
                      </div>
                      <div className="text-[10px] text-slate-500 mt-0.5">
                        {formatDateTime(snap.created_at)} • {snap.counts.purchases} buys, {snap.counts.sales} sales,{' '}
                        {snap.counts.payments} pay
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleRestoreSnapshot(snap)}
                        className="px-2 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-800 text-[11px] font-bold flex items-center gap-1"
                        title="Restore this snapshot"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>Restore</span>
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          await deleteVaultSnapshot(snap.id);
                          await refreshSnapshots();
                        }}
                        className="p-1 text-slate-400 hover:text-rose-600 rounded"
                        title="Delete snapshot"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )
          ) : syncStatus === 'unconfigured' ? (
            <div className="text-center py-4 bg-slate-50 rounded-xl border border-slate-200 text-xs text-slate-500 flex flex-col items-center gap-1.5">
              <AlertTriangle className="w-4 h-4 text-amber-500" />
              <span>Supabase is not connected on this device.</span>
            </div>
          ) : loadingCloudBackups ? (
            <div className="text-center py-5 text-xs text-slate-500">Loading cloud backups...</div>
          ) : cloudBackups.length === 0 ? (
            <div className="text-center py-5 bg-slate-50 rounded-xl border border-dashed border-slate-200 text-xs text-slate-500 flex flex-col items-center gap-2">
              <span>No daily cloud backup rows found yet.</span>
              <button
                type="button"
                onClick={handleLoadCloudBackups}
                className="text-blue-700 font-bold underline text-[11px]"
              >
                Refresh Cloud Backups
              </button>
            </div>
          ) : (
            <div className="divide-y divide-slate-100 max-h-56 overflow-y-auto border border-slate-200 rounded-xl">
              {cloudBackups.map((cb) => {
                const c = countDataRecords(cb.data);
                return (
                  <div key={cb.id} className="p-2.5 flex items-center justify-between gap-2 bg-white">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <Cloud className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                        <span className="text-xs font-bold text-slate-900 truncate">{cb.id}</span>
                      </div>
                      <div className="text-[10px] text-slate-500 mt-0.5">
                        {formatDateTime(cb.updated_at)} • {c.purchases} buys, {c.sales} sales, {c.payments} pay
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRestoreCloudBackup(cb)}
                      className="px-2 py-1 rounded-lg bg-blue-50 hover:bg-blue-100 border border-blue-200 text-blue-800 text-[11px] font-bold flex items-center gap-1 shrink-0"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Restore</span>
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Tip */}
        <div className="bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-[11px] text-slate-600 flex items-start gap-2 leading-snug">
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
          <span>
            <strong>Tip:</strong> Send your backup once a day to your own WhatsApp or Google Drive using{' '}
            <strong>Send to WhatsApp / Drive</strong> so even if your phone and cloud are both lost, your ledger is 100% safe.
          </span>
        </div>
      </div>
    </Modal>
  );
};
