import { getBackupConfig } from '../../data/backupPreferences';
import { formatBackupSize, type BackupTransferResult } from '../../domain/backup/settings';
import { exportAllData } from '../backupService';

/**
 * Local backup: Electron IPC to the app's backup folder, or a browser
 * download. There is deliberately no HTTP endpoint for this — the payload
 * (student PII) must never be POSTed to a dev/preview server, and password
 * hashes are excluded from the export entirely.
 */
export async function backupToLocal(): Promise<BackupTransferResult> {
  try {
    const rawData = await exportAllData({ includeUsers: false });
    const json = JSON.stringify(rawData, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const filename = `backup_${stamp}.json`;

    if (window.electronAPI?.isElectron) {
      // keepDays travels with the save so Electron retention honors the
      // configured preference instead of a hardcoded 30 days.
      const result = await window.electronAPI.backup.saveLocal(json, getBackupConfig().keepDays);
      return { success: result.success, size: blob.size, error: result.error };
    }

    if (typeof document !== 'undefined' && typeof URL !== 'undefined') {
      const url = URL.createObjectURL(blob);
      try {
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        link.click();
      } finally {
        URL.revokeObjectURL(url);
      }
    }

    return { success: true, size: blob.size };
  } catch (error) {
    return { success: false, size: 0, error: String(error) };
  }
}

export async function getDataSize(): Promise<string> {
  try {
    return formatBackupSize(new Blob([JSON.stringify(await exportAllData({ includeUsers: false }))]).size);
  } catch {
    return 'غير معروف';
  }
}
