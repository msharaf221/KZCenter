import { getSupabaseClient } from '../../data/cloud/client';
import { ensureCloudSession } from './session';

// ==================== CONNECTION TEST ====================

export interface ConnectionTestResult {
  ok: boolean;
  error?: string;
  /** عدد الصفوف المقروءة من جدول الإعدادات (دليل إن RLS بتسمح بالقراءة) */
  readable?: boolean;
}

/**
 * اختبار اتصال مفصّل على العميل الحالي (بعد إعادة التهيئة عند تغيير
 * المشروع): جلسة مربوطة بالحساب المتوقع + قراءة فعلية (بتكشف مشاكل RLS).
 * لو العميل اتغيّر أثناء الاختبار النتيجة بتتلغي بدل نجاح مضلّل على مشروع قديم.
 */
export async function testSupabaseConnectionDetailed(): Promise<ConnectionTestResult> {
  const client = getSupabaseClient();
  if (!client) return { ok: false, error: 'Supabase غير مهيأ.' };

  const session = await ensureCloudSession(true);
  if (!session.ok) return { ok: false, error: session.error };
  if (getSupabaseClient() !== client) return { ok: false, error: 'إعدادات السحابة اتغيّرت أثناء الاختبار — أعد الاختبار.' };

  try {
    const { error } = await client.from('settings').select('id').limit(1);
    if (error) {
      return {
        ok: false,
        readable: false,
        error:
          'الجلسة اتعملت لكن القراءة مرفوضة — غالباً RLS. تأكد إنك شغّلت ' +
          `أحدث نسخة من supabase_schema.sql. (${error.message})`,
      };
    }
    return { ok: true, readable: true };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/** اختبار الاتصال (متوافق مع الاستخدام القديم) */
export async function testSupabaseConnection(): Promise<boolean> {
  return (await testSupabaseConnectionDetailed()).ok;
}
