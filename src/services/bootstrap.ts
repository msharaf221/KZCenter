import bcrypt from 'bcryptjs';
import { getDB } from '../data/database';
import type { Settings, User } from '../domain/models';
import { generateId } from '../lib/ids';

// ==================== SEED DATA ====================

/** مفتاح عرض كلمة مرور أول تشغيل مرة واحدة على شاشة الدخول */
export const INITIAL_PASSWORD_STORAGE_KEY = 'educenter_initial_admin_password';

const INITIAL_PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

/**
 * كلمة مرور عشوائية لكل تنصيب (بدل `admin123` الثابتة اللي أي حد يعرفها).
 * بتتولد مرة واحدة أول تشغيل، بتتعرض للمستخدم مرة واحدة، وبتتطلب تغييرها فور الدخول.
 */
export function generateInitialAdminPassword(length = 14): string {
  const bytes = new Uint32Array(length);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, value => INITIAL_PASSWORD_ALPHABET[value % INITIAL_PASSWORD_ALPHABET.length]).join('');
}

function showInitialPasswordOnce(password: string): void {
  try {
    // تتعرض مرة واحدة على شاشة الدخول؛ مش بتتخزن في القاعدة ولا بتتزامن.
    // لو ضاعت (اتمسح sessionStorage) فيه مسار إعادة توليد آمن في شاشة الدخول
    // طالما حساب الأدمن الأول لسه ما اتغيّرتش كلمة مروره.
    sessionStorage.setItem(INITIAL_PASSWORD_STORAGE_KEY, password);
  } catch {
    /* التخزين المؤقت مش متاح — إعادة التوليد من شاشة الدخول هي المسار */
  }
}

/**
 * First-run seeding in ONE readwrite transaction over users+settings, so
 * two tabs racing on a fresh install cannot create two admins (IndexedDB
 * serializes the transactions; the second one sees the first admin), and
 * the username is unique case-insensitively by construction.
 */
export async function seedDefaultData(): Promise<void> {
  const db = await getDB();
  const initialPassword = generateInitialAdminPassword();
  const passwordHash = bcrypt.hashSync(initialPassword, 10);
  const tx = db.transaction(['users', 'settings'], 'readwrite');
  let createdAdmin = false;
  try {
    const usersStore = tx.objectStore('users');
    const users = await usersStore.getAll();
    const activeUsers = users.filter(user => !user.deleted);
    if (activeUsers.length === 0
      && !users.some(user => user.username.trim().toLowerCase() === 'admin')) {
      const now = new Date().toISOString();
      const adminUser: User = {
        id: generateId(),
        username: 'admin',
        passwordHash,
        role: 'admin',
        mustChangePassword: true,
        createdAt: now,
        updatedAt: now,
      };
      await usersStore.add(adminUser);
      createdAdmin = true;
    }
    const settingsStore = tx.objectStore('settings');
    const settings = await settingsStore.get('main');
    if (!settings) {
      const defaultSettings: Settings = {
        id: 'main',
        centerName: 'EduCenter Pro',
        address: '',
        phone: '',
        email: '',
        academicYear: '2024-2025',
        currency: 'EGP',
        primaryColor: '#1C5A46',
        fontSize: 'md',
        darkMode: false,
        notifyNewStudent: true,
        notifyAbsence: true,
        notifyLatePayment: true,
      };
      await settingsStore.put(defaultSettings);
    }
    await tx.done;
  } catch (error) {
    try { tx.abort(); } catch { /* finished */ }
    await tx.done.catch(() => {});
    throw error;
  }
  if (createdAdmin) showInitialPasswordOnce(initialPassword);
}

/**
 * Safe first-run recovery: if the one-time initial password was lost
 * (sessionStorage cleared) BEFORE the sole initial admin ever changed it,
 * generate a fresh one on this device. Eligibility is narrow and checked
 * inside the transaction: exactly one active user, an admin, still flagged
 * mustChangePassword, and never modified since creation. Once the password
 * has been changed (or other accounts exist) this path is closed forever —
 * recovery then requires another admin or a backup restore.
 */
export async function regenerateInitialAdminPassword(): Promise<string> {
  const db = await getDB();
  const initialPassword = generateInitialAdminPassword();
  const passwordHash = bcrypt.hashSync(initialPassword, 10);
  const tx = db.transaction('users', 'readwrite');
  try {
    const users = (await tx.store.getAll()).filter(user => !user.deleted);
    const sole = users.length === 1 ? users[0] : undefined;
    if (!sole || sole.role !== 'admin' || !sole.mustChangePassword || sole.createdAt !== sole.updatedAt) {
      throw new Error('إعادة توليد كلمة مرور أول تشغيل غير متاحة: الحساب الأول تم تفعيله بالفعل أو توجد حسابات أخرى');
    }
    await tx.store.put({ ...sole, passwordHash, mustChangePassword: true });
    await tx.done;
  } catch (error) {
    try { tx.abort(); } catch { /* finished */ }
    await tx.done.catch(() => {});
    throw error;
  }
  showInitialPasswordOnce(initialPassword);
  return initialPassword;
}

// ==================== USER AUTH ====================

export async function getUserByUsername(username: string): Promise<User | undefined> {
  try {
    const db = await getDB();
    const clean = username.trim();
    const exact: User[] = await db.getAllFromIndex('users', 'by-username', clean);
    const found = exact.find(u => !u.deleted);
    if (found) return found;
    // Usernames are unique case-insensitively; accept any casing at login.
    const all = await db.getAll('users');
    return all.find(u => !u.deleted && u.username.trim().toLowerCase() === clean.toLowerCase());
  } catch (e) {
    console.error('getUserByUsername error:', e);
    return undefined;
  }
}
