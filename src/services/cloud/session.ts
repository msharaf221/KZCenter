import type { SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseClient } from '../../data/cloud/client';
import { getCloudAccount } from '../../data/cloud/config';

// ==================== CLOUD SESSION ====================
/**
 * سياسات RLS في supabase_schema.sql (قسم «عزل المستأجرين») بترفض دور `anon`
 * تماماً، وكل صف متاح فقط لصاحبه (`tenant_id = auth.uid()`). عشان كده
 * التطبيق لازم يعمل **تسجيل دخول بحساب المركز** (بريد + كلمة مرور) في Supabase
 * قبل أي مزامنة.
 *
 * المطلوب في Supabase Dashboard (مرة واحدة):
 *   1) Authentication → Providers → Email → ON.
 *   2) اعمل مستخدم واحد للمركز (Add user) بالبريد وكلمة المرور.
 *   3) شغّل أحدث supabase_schema.sql (قسم عزل المستأجرين).
 */
export interface CloudSessionResult {
  ok: boolean;
  error?: string;
}

/** تسجيل دخول صريح بحساب المركز — كلمة المرور بتيجي من المستخدم وقتها ومش بتتخزن */
export async function signInToCloud(email: string, password: string): Promise<CloudSessionResult> {
  const client = getSupabaseClient();
  if (!client) return { ok: false, error: 'Supabase غير مهيأ — أضف الـ URL والـ anon key من الإعدادات.' };
  const cleanEmail = (email || '').trim();
  if (!cleanEmail || !password) return { ok: false, error: 'أدخل بريد وكلمة مرور حساب المركز السحابي.' };
  try {
    const { data, error } = await client.auth.signInWithPassword({ email: cleanEmail, password });
    if (error || !data?.session) {
      return { ok: false, error: error?.message ? `فشل تسجيل الدخول للسحابة: ${error.message}` : 'فشل تسجيل الدخول للسحابة.' };
    }
    sessions.delete(client);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: `تعذّر الاتصال بـ Supabase: ${String(e)}` };
  }
}

const sessions = new WeakMap<SupabaseClient, Promise<CloudSessionResult>>();

export function ensureCloudSession(force = false): Promise<CloudSessionResult> {
  return ensureSessionForClient(getSupabaseClient(), force);
}

export async function ensureSessionForClient(
  client: SupabaseClient | null,
  force = false,
): Promise<CloudSessionResult> {
  if (!client) {
    return { ok: false, error: 'Supabase غير مهيأ — أضف الـ URL والـ anon key من الإعدادات.' };
  }

  // منع تكرار محاولات متوازية (كل عملية مزامنة بتستدعي الدالة دي)
  const existing = sessions.get(client);
  if (!force && existing) return existing;

  const work = (async (): Promise<CloudSessionResult> => {
    try {
      // جلسة قائمة ومصادَق عليها من قبل؟
      const { data } = await client.auth.getSession();
      if (data?.session?.user?.id) {
        return { ok: true };
      }

      // مفيش جلسة مخزّنة → نحاول نجدد بالـ refresh token قبل أي حاجة
      const { data: refreshed } = await client.auth.refreshSession();
      if (refreshed?.session?.user?.id) return { ok: true };

      // كلمة المرور مش بتتخزن على الجهاز، فمفيش تسجيل دخول تلقائي:
      // المستخدم بيدخلها مرة من الإعدادات وSupabase بيحفظ الجلسة ويجددها بنفسه.
      const { email } = getCloudAccount();
      return {
        ok: false,
        error: email
          ? 'انتهت جلسة السحابة. افتح الإعدادات → التخزين السحابي واضغط «تسجيل الدخول» ببريد وكلمة مرور حساب المركز مرة تانية (كلمة المرور مش محفوظة على الجهاز).'
          : 'سجّل الدخول بحساب المركز السحابي من الإعدادات → التخزين السحابي (بريد + كلمة مرور مرة واحدة).',
      };
    } catch (e) {
      return { ok: false, error: `تعذّر الاتصال بـ Supabase: ${String(e)}` };
    } finally {
      // نسيب الوعد شوية عشان الطلبات المتزامنة تشترك فيه، ثم نُفرغه
      setTimeout(() => {
        if (sessions.get(client) === work) sessions.delete(client);
      }, 2000);
    }
  })();

  sessions.set(client, work);
  return work;
}

/** تسجيل خروج من السحابة (لا يمسّ البيانات المحلية) */
export async function cloudSignOut(): Promise<void> {
  const client = getSupabaseClient();
  if (client) sessions.delete(client);
  try {
    await client?.auth.signOut();
  } catch {
    /* ignore */
  }
}
