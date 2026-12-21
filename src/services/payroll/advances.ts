import dayjs from 'dayjs';
import { writeTransaction } from '../../data/transactions';
import { readByIndex } from '../../data/readers';
import type { Expense, PaymentMethod, Teacher, TeacherAdvance } from '../../domain/models';
import { planAdvanceSettlement } from '../../domain/payroll/advances';
import { isPayrollPeriod } from '../../domain/payroll/settings';
import { generateId } from '../../lib/ids';
import { round2 } from '../../lib/money';
import { assertPayrollDayOpen, isPayrollMethod } from './dayGuard';

export async function settleAdvancesAgainst(
  teacherId: string,
  period: string,
  cappedAmount: number,
): Promise<{ settled: number; carried: number }> {
  if (!isPayrollPeriod(period) || !Number.isFinite(cappedAmount) || cappedAmount < 0)
    throw new Error('بيانات التسوية غير صحيحة');
  return writeTransaction(['teacher_advances'], async tx => {
    const all: TeacherAdvance[] = await tx.objectStore('teacher_advances').getAll();
    const plan = planAdvanceSettlement(all, teacherId, period, cappedAmount, new Date().toISOString());
    for (const advance of plan.updates) await tx.objectStore('teacher_advances').put(advance);
    return { settled: plan.settled, carried: plan.carried };
  });
}

/**
 * صرف سلفة لمدرس: الفلوس بتخرج فعلياً، فبتتسجل سند صرف في المصروفات
 * (فئة رواتب، بطريقة الصرف) في نفس معاملة إنشاء السلفة — النقدي يخرج
 * من الدرج وغير النقدي يظهر منفصلاً، ومفيش سلفة من غير أثر مالي.
 * عند اعتماد الكشف بيتصرف الصافي بس (بعد خصم السلفة)، فمجموع
 * المصروفات = السلفة + الصافي = المستحق قبل خصم السلف، من غير تكرار.
 * تاريخ يوم درج مقفول ممنوع بنفس قاعدة cashbox.
 */
export async function addTeacherAdvance(opts: {
  teacherId: string;
  amount: number;
  date?: string;
  reason?: string;
  /** طريقة الصرف — الافتراضي نقدي (السلوك التاريخي) */
  method?: PaymentMethod;
  userId?: string;
  username?: string;
}): Promise<{ success: boolean; error?: string; advanceId?: string; expenseId?: string }> {
  if (!Number.isFinite(opts.amount) || !(round2(opts.amount) > 0) || Math.abs(round2(opts.amount) - opts.amount) > 0.000001)
    return { success: false, error: 'المبلغ يجب أن يكون أكبر من صفر بمنزلتين عشريتين بحد أقصى' };
  const method = opts.method ?? 'cash';
  if (!isPayrollMethod(method)) return { success: false, error: 'طريقة صرف السلفة غير صحيحة' };
  const date = opts.date || dayjs().format('YYYY-MM-DD');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !dayjs(date).isValid() || dayjs(date).format('YYYY-MM-DD') !== date)
    return { success: false, error: 'تاريخ السلفة غير صحيح' };

  try {
    return await writeTransaction(['teachers', 'teacher_advances', 'expenses', 'cashbox_sessions'], async tx => {
      const teacher: Teacher | undefined = await tx.objectStore('teachers').get(opts.teacherId);
      if (!teacher || teacher.deleted) throw new Error('المدرس غير موجود');
      await assertPayrollDayOpen(tx, date);

      const now = new Date().toISOString();
      const amount = round2(opts.amount);
      const advanceId = generateId();
      const expenseId = generateId();
      const reason = opts.reason?.trim() || undefined;
      await tx.objectStore('expenses').add({
        id: expenseId,
        category: 'salaries',
        amount,
        description: `سلفة ${teacher.name}${reason ? ` — ${reason}` : ''}`,
        date,
        teacherId: teacher.id,
        advanceId,
        method,
        userId: opts.userId,
        username: opts.username,
        createdAt: now,
        updatedAt: now,
      } satisfies Expense);
      await tx.objectStore('teacher_advances').add({
        id: advanceId,
        teacherId: teacher.id,
        amount,
        date,
        reason,
        method,
        expenseId,
        userId: opts.userId,
        username: opts.username,
        createdAt: now,
        updatedAt: now,
      } satisfies TeacherAdvance);
      return { success: true, advanceId, expenseId };
    });
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : 'تعذّر صرف السلفة' };
  }
}

export async function getTeacherAdvances(teacherId: string): Promise<TeacherAdvance[]> {
  const rows = await readByIndex<TeacherAdvance>('teacher_advances', 'by-teacherId', teacherId);
  return rows.filter(a => !a.deleted).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
}
