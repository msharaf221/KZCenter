import { deleteDB } from 'idb';
import { BACKUP_CONFIG_KEY, BACKUP_HISTORY_KEY, RESTORE_PENDING_SYNC_KEY } from '../data/backupPreferences';
import { closeDatabase, DB_NAME } from '../data/database';
import { requireRule } from '../domain/errors';
import { setSettingsCache } from '../lib/settings';
import { authenticateUser } from './auth/authentication';
import { clearLocalSession } from './auth/session';
import { INITIAL_PASSWORD_STORAGE_KEY } from './bootstrap';

/**
 * Explicit local-only destructive recovery. Never deletes cloud data and
 * never bypasses admin credentials: a real admin username+password is
 * required (rate-limited through the normal login path), plus explicit
 * confirmation in the UI. Backup preferences/history and restore markers
 * are cleared with the database so a scheduled cloud backup cannot push
 * the fresh empty database over cloud data after the reset.
 */
export async function resetLocalDatabase(
  username: string,
  password: string,
  confirmed: boolean,
  onBlocked?: () => void,
): Promise<void> {
  requireRule(confirmed, 'يجب تأكيد حذف البيانات أولاً');
  requireRule(username.trim() && password, 'أدخل بيانات حساب مسؤول لإعادة تعيين القاعدة');
  const result = await authenticateUser(username.trim(), password);
  requireRule(result.success && result.user?.role === 'admin', 'إعادة التعيين تتطلب بيانات حساب مسؤول صحيحة');
  await closeDatabase();
  await deleteDB(DB_NAME, { blocked: onBlocked });
  clearLocalSession();
  try {
    sessionStorage.removeItem(INITIAL_PASSWORD_STORAGE_KEY);
    localStorage.removeItem(BACKUP_CONFIG_KEY);
    localStorage.removeItem(BACKUP_HISTORY_KEY);
    localStorage.removeItem(RESTORE_PENDING_SYNC_KEY);
  } catch { /* storage unavailable; database is already reset */ }
  setSettingsCache(null);
}
