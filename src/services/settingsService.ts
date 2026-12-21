import { writeTransaction } from '../data/transactions';
import { readById } from '../data/readers';
import type { Settings } from '../domain/models';
import { DEFAULT_SETTINGS_VALUES, setSettingsCache } from '../lib/settings';
import { requireSessionPermission, resolveActor, type Actor } from './commands/access';

export async function loadApplicationSettings(): Promise<Settings> {
  return { ...DEFAULT_SETTINGS_VALUES, ...(await readById('settings', 'main')) };
}

/**
 * Read and patch inside one transaction; concurrent unrelated edits must not
 * overwrite each other.
 *
 * الصلاحية مفروضة هنا مش في الواجهة بس: أي تعديل إعدادات (مواد وأسعارها
 * ضمناً) محتاج `settings:edit` من actor الممرر أو جلسة الدخول المحلية.
 * الاستثناء الوحيد تبديل الوضع الليلي لوحده، متاح لأي مستخدم داخل.
 */
export async function updateApplicationSettings(
  patch: Partial<Settings> | ((current: Settings) => Partial<Settings>),
  actor?: Actor,
): Promise<Settings> {
  const updated = await writeTransaction(['settings'], async tx => {
    const current = { ...DEFAULT_SETTINGS_VALUES, ...(await tx.objectStore('settings').get('main')) };
    const partial = typeof patch === 'function' ? patch(current) : patch;
    const keys = Object.keys(partial).filter(key => key !== 'id');
    const darkModeOnly = keys.length > 0 && keys.every(key => key === 'darkMode');
    if (darkModeOnly) {
      const resolved = resolveActor(actor);
      if (!resolved || resolved.mustChangePassword) {
        throw new Error('ليس لديك صلاحية لتنفيذ هذه العملية');
      }
    } else {
      requireSessionPermission(actor, 'settings', 'edit');
    }
    const next = {
      ...current,
      ...partial,
      id: 'main',
      // ختم تحديث للمزامنة: من غيره صف الإعدادات مالوش توقيت يقارن بيه
      updatedAt: new Date().toISOString(),
    } as Settings & { updatedAt: string };
    await tx.objectStore('settings').put(next);
    return next;
  });
  setSettingsCache(updated);
  return updated;
}
