import type { SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseClient, getSupabaseProjectUrl } from '../../data/cloud/client';
import {
  clearCloudSessionBinding,
  getCloudAccount,
  getCloudSessionBinding,
  normalizeSupabaseUrl,
  purgeSupabaseAuthTokens,
  saveCloudAccount,
  saveCloudSessionBinding,
  type CloudSessionBinding,
} from '../../data/cloud/config';

// ==================== CLOUD SESSION ====================
/**
 * سياسات RLS في supabase_schema.sql بترفض دور `anon` تماماً، وكل صف متاح
 * فقط لمركزه. التطبيق بيسجّل دخول بحساب المركز (بريد + كلمة مرور) في
 * Supabase قبل أي مزامنة، والجلسة **مربوطة** بالمشروع والبريد والـ tenant
 * والدور اللي اتسجّل بيهم أول مرة (`CloudSessionBinding`): أي جلسة مخزّنة
 * لا تطابق الربط — مركز تاني، مشروع قديم، دور owner بتاع الموبايل — بتتلغي
 * فوراً بدل ما تدفع بيانات لtenant غلط.
 *
 * أدوار المزامنة من سطح المكتب: `center_sync` (حساب المركز) أو `admin`.
 * دور `owner` قراءة فقط على الموبايل وممنوع يزامن من هنا.
 */
export interface CloudSessionResult {
  ok: boolean;
  error?: string;
  binding?: CloudSessionBinding;
}

const SYNC_ROLES = new Set(['center_sync', 'admin']);

interface CenterContext {
  tenantId: string;
  role: string;
}

/**
 * سياق المركز من القاعدة (ترحيل owner-mobile). المشروعات القديمة اللي لسه
 * ما شغّلتش الترحيل مفيهاش الدالة: ساعتها الـ tenant هو auth.uid() نفسه
 * والدور center_sync ضمنياً (سياسات tenant_iso). أي خطأ تاني = رفض.
 */
async function fetchCenterContext(
  client: SupabaseClient,
  userId: string,
): Promise<{ context?: CenterContext; error?: string }> {
  try {
    const rpc = (client as { rpc?: unknown }).rpc;
    if (typeof rpc !== 'function') return { context: { tenantId: userId, role: 'center_sync' } };
    const { data, error } = await client.rpc('get_my_center_context');
    if (error) {
      const message = `${error.code || ''} ${error.message || ''}`;
      if (/PGRST202|42883|get_my_center_context.*(not exist|not found|could not find)/i.test(message)) {
        return { context: { tenantId: userId, role: 'center_sync' } };
      }
      return { error: `تعذّر التحقق من مركز الحساب السحابي: ${error.message}` };
    }
    const row = Array.isArray(data) ? data[0] : data;
    if (!row?.tenant_id || !row?.role) return { error: 'الحساب السحابي غير مربوط بمركز — راجع إعدادات Supabase.' };
    return { context: { tenantId: String(row.tenant_id), role: String(row.role) } };
  } catch (e) {
    return { error: `تعذّر التحقق من مركز الحساب السحابي: ${String(e)}` };
  }
}

/** إنهاء جلسة عميل بعينه ومسح توكناته المخزّنة (لا يمسّ البيانات المحلية) */
export async function signOutClient(client: SupabaseClient | null, projectUrl?: string): Promise<void> {
  if (client) sessions.delete(client);
  try {
    await client?.auth.signOut({ scope: 'local' });
  } catch {
    /* التوكن بيتمسح يدوياً تحت على أي حال */
  }
  purgeSupabaseAuthTokens(projectUrl);
}

/** تسجيل دخول صريح بحساب المركز — كلمة المرور بتيجي من المستخدم وقتها ومش بتتخزن */
export async function signInToCloud(email: string, password: string): Promise<CloudSessionResult> {
  const client = getSupabaseClient();
  if (!client) return { ok: false, error: 'Supabase غير مهيأ — أضف الـ URL والـ anon key من الإعدادات.' };
  const cleanEmail = (email || '').trim().toLowerCase();
  if (!cleanEmail || !password) return { ok: false, error: 'أدخل بريد وكلمة مرور حساب المركز السحابي.' };
  try {
    const { data, error } = await client.auth.signInWithPassword({ email: cleanEmail, password });
    const user = data?.session?.user;
    if (error || !user?.id) {
      return { ok: false, error: error?.message ? `فشل تسجيل الدخول للسحابة: ${error.message}` : 'فشل تسجيل الدخول للسحابة.' };
    }
    if ((user.email || '').toLowerCase() !== cleanEmail) {
      await signOutClient(client, getSupabaseProjectUrl());
      return { ok: false, error: 'جلسة السحابة رجعت بحساب مختلف عن البريد المدخل — تم إلغاؤها.' };
    }
    const { context, error: contextError } = await fetchCenterContext(client, user.id);
    if (!context) {
      await signOutClient(client, getSupabaseProjectUrl());
      return { ok: false, error: contextError };
    }
    if (!SYNC_ROLES.has(context.role)) {
      await signOutClient(client, getSupabaseProjectUrl());
      return {
        ok: false,
        error:
          context.role === 'owner'
            ? 'ده حساب مالك للقراءة على الموبايل، مش حساب مزامنة. سجّل دخول بحساب المركز (center_sync).'
            : `دور الحساب السحابي (${context.role}) غير مسموح له بالمزامنة من سطح المكتب.`,
      };
    }
    const binding: CloudSessionBinding = {
      projectUrl: getSupabaseProjectUrl(),
      email: cleanEmail,
      userId: user.id,
      tenantId: context.tenantId,
      role: context.role,
    };
    saveCloudAccount(cleanEmail);
    saveCloudSessionBinding(binding);
    sessions.delete(client);
    return { ok: true, binding };
  } catch (e) {
    return { ok: false, error: `تعذّر الاتصال بـ Supabase: ${String(e)}` };
  }
}

/**
 * هل فيه دخول محلي قائم؟ واجهة القراءة الوحيدة لجلسة التطبيق المحلية
 * (sessionStorage) من غير لمس ملفات auth: المزامنة التلقائية ما تبدأش
 * قبل الدخول المحلي، والخروج المحلي بينهي جلسة السحابة.
 */
export function hasLocalSession(): boolean {
  try {
    if (typeof sessionStorage === 'undefined') return false;
    if (sessionStorage.getItem('educenter_must_change_pw') === 'true') return false;
    const raw = sessionStorage.getItem('educenter_session');
    if (!raw) return false;
    const parsed = JSON.parse(raw) as { id?: unknown; role?: unknown; mustChangePassword?: unknown };
    return typeof parsed.id === 'string' && typeof parsed.role === 'string' && !parsed.mustChangePassword;
  } catch {
    return false;
  }
}

const sessions = new WeakMap<SupabaseClient, Promise<CloudSessionResult>>();

export function ensureCloudSession(force = false): Promise<CloudSessionResult> {
  return ensureSessionForClient(getSupabaseClient(), force);
}

async function validateBoundSession(
  client: SupabaseClient,
  user: { id: string; email?: string | null },
): Promise<CloudSessionResult> {
  const binding = getCloudSessionBinding();
  const { email: expectedEmail } = getCloudAccount();
  const projectUrl = getSupabaseProjectUrl();
  const reject = async (error: string): Promise<CloudSessionResult> => {
    await signOutClient(client, projectUrl || undefined);
    return { ok: false, error };
  };
  if (!binding || !expectedEmail) {
    return reject(
      'فيه جلسة سحابة مخزّنة لكنها غير مربوطة بحساب مركز معروف على الجهاز ده — تم إلغاؤها. سجّل الدخول بحساب المركز من الإعدادات مرة واحدة.',
    );
  }
  if (normalizeSupabaseUrl(binding.projectUrl) !== normalizeSupabaseUrl(projectUrl)) {
    return reject('جلسة السحابة المخزّنة بتاعة مشروع Supabase مختلف — تم إلغاؤها. سجّل الدخول من جديد.');
  }
  if (binding.userId !== user.id || binding.email !== expectedEmail || (user.email || '').toLowerCase() !== expectedEmail) {
    return reject('جلسة السحابة المخزّنة بتاعة حساب مختلف عن حساب المركز المتوقع — تم إلغاؤها. سجّل الدخول بحساب المركز.');
  }
  if (!SYNC_ROLES.has(binding.role)) {
    return reject('دور جلسة السحابة المخزّنة غير مسموح له بالمزامنة — تم إلغاؤها.');
  }
  // إعادة تحقق من القاعدة: الدور/الـ tenant ممكن يكونوا اتغيّروا من ناحية السيرفر
  const { context, error } = await fetchCenterContext(client, user.id);
  if (!context) return { ok: false, error };
  if (context.tenantId !== binding.tenantId || context.role !== binding.role || !SYNC_ROLES.has(context.role)) {
    return reject('مركز أو دور الحساب السحابي اتغيّر في Supabase — تم إلغاء الجلسة. سجّل الدخول من جديد.');
  }
  return { ok: true, binding };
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
      const { data } = await client.auth.getSession();
      if (data?.session?.user?.id) {
        return await validateBoundSession(client, data.session.user);
      }

      // مفيش جلسة مخزّنة → نحاول نجدد بالـ refresh token قبل أي حاجة
      const { data: refreshed } = await client.auth.refreshSession();
      if (refreshed?.session?.user?.id) {
        return await validateBoundSession(client, refreshed.session.user);
      }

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

/**
 * تسجيل خروج من السحابة ومسح التوكن والربط (لا يمسّ البيانات المحلية).
 * بيتنادى عند حذف/تغيير إعدادات السحابة وعند الخروج المحلي.
 */
export async function cloudSignOut(): Promise<void> {
  const client = getSupabaseClient();
  const projectUrl = getSupabaseProjectUrl();
  clearCloudSessionBinding();
  await signOutClient(client, projectUrl || undefined);
  if (!projectUrl) purgeSupabaseAuthTokens();
}
