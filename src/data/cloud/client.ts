import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseAnonKey, getSupabaseUrl, normalizeSupabaseUrl } from './config';

// Dynamic state — بيتغيّر فوراً عند حفظ/حذف إعدادات السحابة من الواجهة،
// من غير ما نحتاج إعادة تحميل الصفحة.
let _supabaseUrl = getSupabaseUrl() || '';

let _supabaseAnonKey = getSupabaseAnonKey() || '';

let _client: SupabaseClient | null = null;

function buildClient(url: string, anonKey: string): SupabaseClient {
  return createClient(url, anonKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
    },
  });
}

if (_supabaseUrl && _supabaseAnonKey) {
  try {
    _client = buildClient(_supabaseUrl, _supabaseAnonKey);
  } catch {
    _client = null;
  }
}

export function getSupabaseConfigured(): boolean {
  return Boolean(_client && _supabaseUrl && _supabaseAnonKey);
}

export function getSupabaseClient(): SupabaseClient | null {
  return _client;
}

/** رابط المشروع الحالي اللي العميل مربوط بيه فعلاً (مش اللي في خانة الإدخال) */
export function getSupabaseProjectUrl(): string {
  return _supabaseUrl;
}

/**
 * هل الإعدادات دي هي نفس اللي العميل شغال بيها دلوقتي؟
 * بتستخدم قبل الحفظ عشان نعرف هل تغيير مشروع/مفتاح يستلزم إنهاء الجلسة القديمة.
 */
export function isCurrentSupabaseConfig(url: string, anonKey: string): boolean {
  return normalizeSupabaseUrl(url) === _supabaseUrl && anonKey.trim() === _supabaseAnonKey;
}

// Re-export for backward compatibility. دي دالة دلوقتي (كانت قيمة ثابتة بتتجمّد
// عند أول تحميل وبتفضل غلط بعد إعداد السحابة أول مرة أو تغيير المشروع).
export function isSupabaseConfigured(): boolean {
  return getSupabaseConfigured();
}

/**
 * @deprecated قيمة لحظية من أول تحميل — استخدم getSupabaseClient() عشان
 * تغيير المشروع من الإعدادات ينعكس فوراً.
 */
export const supabase: SupabaseClient | null = _client;

function stopClient(client: SupabaseClient | null): void {
  try {
    // إيقاف تجديد التوكن التلقائي للعميل القديم حتى لا يحيي جلسة مشروع سابق
    void (client?.auth as { stopAutoRefresh?: () => Promise<void> } | undefined)?.stopAutoRefresh?.();
  } catch {
    /* ignore */
  }
}

/**
 * إعادة تهيئة عميل Supabase بعد تغيير الإعدادات — فورية، من غير reload.
 * بترجّع false لو الرابط/المفتاح غير صالحين وبتسيب العميل الحالي زي ما هو.
 */
export function reinitializeSupabase(url: string, anonKey: string): boolean {
  const cleanUrl = normalizeSupabaseUrl(url);
  const cleanKey = (anonKey || '').trim();
  if (!cleanUrl || !cleanKey) return false;
  let parsed: URL;
  try {
    parsed = new URL(cleanUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' && parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') {
    return false;
  }
  try {
    const next = buildClient(cleanUrl, cleanKey);
    stopClient(_client);
    _client = next;
    _supabaseUrl = cleanUrl;
    _supabaseAnonKey = cleanKey;
    return true;
  } catch {
    return false;
  }
}

/** إلغاء العميل الحالي بالكامل (حذف إعدادات السحابة) — المزامنة تقف فوراً */
export function clearSupabaseClient(): void {
  stopClient(_client);
  _client = null;
  _supabaseUrl = '';
  _supabaseAnonKey = '';
}
