// ==================== SUPABASE CONFIG ====================
// التهيئة تتم عبر متغيرات البيئة أو من واجهة الإعدادات

export const ENV_SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string | undefined;

export const ENV_SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

export const STORAGE_KEY_URL = 'educenter_supabase_url';

export const STORAGE_KEY_KEY = 'educenter_supabase_key';

/** توحيد رابط المشروع (بدون شرطة أخيرة) عشان مقارنات «نفس المشروع؟» تبقى ثابتة */
export function normalizeSupabaseUrl(url: string | undefined | null): string {
  return (url || '').trim().replace(/\/+$/, '');
}

// Get config from localStorage (set via Settings UI) or env vars
export function getSupabaseUrl(): string | undefined {
  try {
    const stored = localStorage.getItem(STORAGE_KEY_URL);
    if (stored && stored.trim()) return normalizeSupabaseUrl(stored);
  } catch {
    /* ignore */
  }
  return ENV_SUPABASE_URL ? normalizeSupabaseUrl(ENV_SUPABASE_URL) : undefined;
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
  localStorage.setItem(STORAGE_KEY_URL, normalizeSupabaseUrl(url));
  localStorage.setItem(STORAGE_KEY_KEY, anonKey.trim());
}

export function clearSupabaseConfig(): void {
  localStorage.removeItem(STORAGE_KEY_URL);
  localStorage.removeItem(STORAGE_KEY_KEY);
}

export function getStoredSupabaseConfig(): { url: string; anonKey: string } {
  return {
    url: normalizeSupabaseUrl(localStorage.getItem(STORAGE_KEY_URL) || ENV_SUPABASE_URL || ''),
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
    if (email) localStorage.setItem(STORAGE_KEY_EMAIL, email.trim().toLowerCase());
  } catch {
    /* ignore */
  }
}

export function getCloudAccount(): { email: string } {
  try {
    return { email: (localStorage.getItem(STORAGE_KEY_EMAIL) || '').trim().toLowerCase() };
  } catch {
    return { email: '' };
  }
}

export function clearCloudAccount(): void {
  try {
    localStorage.removeItem(STORAGE_KEY_EMAIL);
    localStorage.removeItem(LEGACY_STORAGE_KEY_PASSWORD);
    localStorage.removeItem(STORAGE_KEY_BINDING);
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

// ==================== SESSION BINDING ====================
/**
 * ربط الجلسة السحابية بالحساب المتوقع: أول تسجيل دخول صريح بيحفظ
 * (المشروع + البريد + auth uid + tenant + الدور)، وأي جلسة مخزّنة بعد كده
 * لازم تطابق الربط ده وإلا بتتلغي. كده جلسة مركز تاني متروكة على الجهاز
 * أو جلسة من مشروع قديم ما تقدرش تدفع بيانات لtenant غلط.
 */
export const STORAGE_KEY_BINDING = 'educenter_cloud_binding';

export interface CloudSessionBinding {
  projectUrl: string;
  email: string;
  userId: string;
  tenantId: string;
  /** center_sync/admin للمزامنة من سطح المكتب؛ owner للقراءة على الموبايل فقط */
  role: string;
}

export function saveCloudSessionBinding(binding: CloudSessionBinding): void {
  try {
    localStorage.setItem(
      STORAGE_KEY_BINDING,
      JSON.stringify({
        projectUrl: normalizeSupabaseUrl(binding.projectUrl),
        email: binding.email.trim().toLowerCase(),
        userId: binding.userId,
        tenantId: binding.tenantId,
        role: binding.role,
      }),
    );
  } catch {
    /* ignore */
  }
}

export function getCloudSessionBinding(): CloudSessionBinding | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_BINDING);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CloudSessionBinding>;
    if (!parsed.projectUrl || !parsed.email || !parsed.userId || !parsed.tenantId || !parsed.role) return null;
    return {
      projectUrl: normalizeSupabaseUrl(parsed.projectUrl),
      email: String(parsed.email).trim().toLowerCase(),
      userId: String(parsed.userId),
      tenantId: String(parsed.tenantId),
      role: String(parsed.role),
    };
  } catch {
    return null;
  }
}

export function clearCloudSessionBinding(): void {
  try {
    localStorage.removeItem(STORAGE_KEY_BINDING);
  } catch {
    /* ignore */
  }
}

/**
 * مسح جلسات Supabase المخزّنة (access/refresh token) من localStorage.
 * supabase-js بيخزنها تحت `sb-<project-ref>-auth-token`. من غير رابط بنمسح
 * كل مفاتيح الجلسات (حذف الإعدادات)؛ وبرابط بنمسح جلسة المشروع ده بس
 * (تغيير المشروع) عشان ما تفضلش جلسة قديمة قابلة للتجديد.
 */
export function purgeSupabaseAuthTokens(projectUrl?: string): number {
  let removed = 0;
  try {
    const ref = projectUrl ? new URL(normalizeSupabaseUrl(projectUrl)).hostname.split('.')[0] : null;
    const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) || '');
    for (const key of keys) {
      const match = /^sb-(.+)-auth-token$/.exec(key);
      if (!match) continue;
      if (ref && match[1] !== ref) continue;
      localStorage.removeItem(key);
      removed++;
    }
  } catch {
    /* ignore */
  }
  return removed;
}
