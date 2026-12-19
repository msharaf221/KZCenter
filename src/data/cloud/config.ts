// ==================== SUPABASE CONFIG ====================
// التهيئة تتم عبر متغيرات البيئة أو من واجهة الإعدادات

export const ENV_SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string | undefined;

export const ENV_SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

export const STORAGE_KEY_URL = 'educenter_supabase_url';

export const STORAGE_KEY_KEY = 'educenter_supabase_key';

// Get config from localStorage (set via Settings UI) or env vars
export function getSupabaseUrl(): string | undefined {
  try {
    const stored = localStorage.getItem(STORAGE_KEY_URL);
    if (stored && stored.trim()) return stored.trim();
  } catch {
    /* ignore */
  }
  return ENV_SUPABASE_URL;
}

export function getSupabaseAnonKey(): string | undefined {
  try {
    const stored = localStorage.getItem(STORAGE_KEY_KEY);
    if (stored && stored.trim()) return stored.trim();
  } catch {
    /* ignore */
  }
  return ENV_SUPABASE_ANON_KEY;
}

// ==================== DYNAMIC CONFIG ====================

export function saveSupabaseConfig(url: string, anonKey: string): void {
  localStorage.setItem(STORAGE_KEY_URL, url);
  localStorage.setItem(STORAGE_KEY_KEY, anonKey);
}

export function clearSupabaseConfig(): void {
  localStorage.removeItem(STORAGE_KEY_URL);
  localStorage.removeItem(STORAGE_KEY_KEY);
}

export function getStoredSupabaseConfig(): { url: string; anonKey: string } {
  return {
    url: localStorage.getItem(STORAGE_KEY_URL) || ENV_SUPABASE_URL || '',
    anonKey: localStorage.getItem(STORAGE_KEY_KEY) || ENV_SUPABASE_ANON_KEY || '',
  };
}

/** بريد حساب المركز في السحابة (Supabase Auth) — مش سر، بيتخزن عادي */
export const STORAGE_KEY_EMAIL = 'educenter_supabase_email';

/** مفتاح قديم: كلمة مرور المركز كانت بتتخزن نص في localStorage — بنمسحه بس، مش بنستخدمه */
export const LEGACY_STORAGE_KEY_PASSWORD = 'educenter_supabase_password';

// ---- حساب المركز (tenant) في السحابة ----
// التطبيق local-first؛ السحابة نسخة احتياطية/مزامنة لكل مركز. حساب المركز
// الواحد في Supabase Auth هو الـ tenant: كل صف متاح لصاحبه فقط (RLS).
//
// كلمة المرور **مش بتتخزن على الجهاز خالص**: بتتكتب مرة عند تسجيل الدخول،
// وSupabase بيرجّع جلسة (access + refresh token) هي اللي بتتحفظ وبتتجدد لوحدها.
// أي حد فاتح الجهاز مش هيقدر يقرا كلمة مرور المركز من أدوات المتصفح.

/** حفظ بريد الحساب فقط */
export function saveCloudAccount(email: string): void {
  try {
    if (email) localStorage.setItem(STORAGE_KEY_EMAIL, email.trim());
  } catch {
    /* ignore */
  }
}

export function getCloudAccount(): { email: string } {
  try {
    return { email: (localStorage.getItem(STORAGE_KEY_EMAIL) || '').trim() };
  } catch {
    return { email: '' };
  }
}

export function clearCloudAccount(): void {
  try {
    localStorage.removeItem(STORAGE_KEY_EMAIL);
    localStorage.removeItem(LEGACY_STORAGE_KEY_PASSWORD);
  } catch {
    /* ignore */
  }
}

/**
 * تنصيبة قديمة كانت مخزّنة كلمة مرور المركز نص؟ بنمسحها أول ما التطبيق يفتح.
 * بترجّع true لو كان فيه حاجة اتشالت.
 */
export function purgeLegacyStoredPassword(): boolean {
  try {
    const legacy = localStorage.getItem(LEGACY_STORAGE_KEY_PASSWORD);
    if (legacy === null) return false;
    localStorage.removeItem(LEGACY_STORAGE_KEY_PASSWORD);
    return true;
  } catch {
    return false;
  }
}
