import { markRestorePendingSyncConfirmation } from '../data/backupPreferences';
import { DB_VERSION } from '../data/database';
import { readSnapshot } from '../data/readers';
import type { StoreRecords } from '../data/schema';
import { BACKUP_STORES, type StoreName } from '../data/stores';
import { writeTransaction } from '../data/transactions';
import { backupKey, planBackupImport } from '../domain/backup/format';
import type { Settings } from '../domain/models';
import { setSettingsCache } from '../lib/settings';

export interface ExportOptions {
  /**
   * Password hashes are excluded by default: a backup file must not carry
   * credentials, and restoring a users-less backup preserves the accounts
   * already on the device. Only an explicit opt-in includes them.
   */
  includeUsers?: boolean;
}

export async function exportAllData(opts: ExportOptions = {}): Promise<object> {
  const includeUsers = opts.includeUsers === true;
  const stores: StoreName[] = [...BACKUP_STORES, 'settings', ...(includeUsers ? ['users' as const] : [])];
  const snapshot = await readSnapshot(stores, { includeDeleted: true });
  const payload: Record<string, unknown> = { version: DB_VERSION, exportedAt: new Date().toISOString(), includeUsers };
  for (const store of stores) {
    payload[backupKey(store)] = store === 'settings' ? snapshot.settings.find(row => row.id === 'main') : snapshot[store];
  }
  return payload;
}

export async function importAllData(data: Record<string, unknown>): Promise<void> {
  const plan = planBackupImport(data, [...BACKUP_STORES, 'users'], DB_VERSION);
  const stores = [...plan.tables.map(table => table.store as StoreName), ...(plan.settings ? ['settings' as const] : [])];
  if (!stores.length) return;
  // trackCloudChanges:false — a restore must never publish deletions (or
  // stale upserts) to the cloud outbox. Restoring an old backup locally
  // must not delete newer cloud rows via auto-sync. The restore is marked
  // pending admin acknowledgement in the backup settings instead.
  await writeTransaction(stores, async tx => {
    for (const table of plan.tables) {
      const store = tx.objectStore(table.store as StoreName);
      await store.clear();
      for (const row of table.rows) await store.put(row as unknown as StoreRecords[StoreName]);
    }
    if (plan.settings) await tx.objectStore('settings').put(plan.settings as unknown as Settings);
  }, { trackCloudChanges: false });
  markRestorePendingSyncConfirmation();
  // Billing must not continue using settings from before a restore.
  setSettingsCache(null);
}
