import bcrypt from 'bcryptjs';
import { getDB } from '../data/database';
import type { Settings, User } from '../domain/models';
import { generateId } from '../lib/ids';
import { dbPut } from '../data/records';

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

export async function seedDefaultData(): Promise<void> {
  const db = await getDB();

  const users = await db.getAll('users');

  if (users.length === 0) {
    const initialPassword = generateInitialAdminPassword();
    const passwordHash = bcrypt.hashSync(initialPassword, 10);
    const adminUser: User = {
      id: generateId(),
      username: 'admin',
      passwordHash,
      role: 'admin',
      mustChangePassword: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await db.add('users', adminUser);
    try {
      // تتعرض مرة واحدة على شاشة الدخول؛ مش بتتخزن في القاعدة ولا بتتزامن
      sessionStorage.setItem(INITIAL_PASSWORD_STORAGE_KEY, initialPassword);
    } catch {
      /* التخزين المؤقت مش متاح — المستخدم يعمل استعادة/إعادة تعيين من شاشة الدخول */
    }
  }

  const settings = await db.get('settings', 'main');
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
    await dbPut('settings', defaultSettings);
  }
}

// ==================== USER AUTH ====================

export async function getUserByUsername(username: string): Promise<User | undefined> {
  try {
    const db = await getDB();
    const users: User[] = await db.getAllFromIndex('users', 'by-username', username);
    return users.find(u => !u.deleted);
  } catch (e) {
    console.error('getUserByUsername error:', e);
    return undefined;
  }
}
