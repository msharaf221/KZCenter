import dayjs from 'dayjs';
import { getDB } from '../../data/database';
import { writeTransaction } from '../../data/transactions';
import { readAll, readByIndex } from '../../data/readers';
import type { Expense, PaymentMethod, PayrollRecord, TeacherAdvance } from '../../domain/models';
import { planAdvanceSettlement } from '../../domain/payroll/advances';
import { isPayrollPeriod, isPercentageModel, PAY_MODEL_LABEL } from '../../domain/payroll/settings';
import type { TeacherPayrollCalc } from '../../domain/payroll/types';
import { generateId } from '../../lib/ids';
import { round2 } from '../../lib/money';
import { assertPayrollDayOpen, isPayrollMethod } from './dayGuard';

// ==================== RECORDS ====================

/**
 * اعتماد كشف الشهر كلقطة ثابتة. إعادة الاعتماد بنفس الحساب ترجع الكشف
 * نفسه (idempotent، ولا تكرر السلف)، لكن لو الحساب الحالي مختلف عن
 * الكشف المعتمد (نسبة/سعر/سلف اتغيروا) الاعتماد بيقف بخطأ صريح بدل ما
 * يرجّع الكشف القديم بصمت ويوهم إن الحساب الجديد اتعتمد.
 * القراءة والكتابة داخل معاملة واحدة، حتى لو اعتُمد الشهر من تبويبين معاً.
 */
export async function savePayrollRecord(opts: {
  teacherId: string;
  period: string;
  calc: TeacherPayrollCalc;
  deductions?: number;
  notes?: string;
}): Promise<PayrollRecord> {
  if (!isPayrollPeriod(opts.period)) throw new Error('اختر شهراً صحيحاً');
  if (!opts.teacherId || opts.calc.teacherId !== opts.teacherId) throw new Error('الحساب لا يخص هذا المدرس');
  const gross = opts.calc.gross;
  const deductions = opts.deductions ?? opts.calc.deductions;
  const advances = opts.calc.advances;
  if (
    [gross, deductions, advances, opts.calc.base, opts.calc.rate].some(n => !Number.isFinite(n) || n < 0) ||
    !Object.prototype.hasOwnProperty.call(PAY_MODEL_LABEL, opts.calc.model) ||
    [gross, deductions, advances].some(n => Math.abs(round2(n) - n) > 0.000001) ||
    deductions + advances > gross + 0.001 ||
    (isPercentageModel(opts.calc.model) && opts.calc.rate > 100)
  ) {
    throw new Error('قيم المستحقات أو الخصومات غير صحيحة');
  }

  return writeTransaction(['payroll', 'teacher_advances'], async tx => {
    const records: PayrollRecord[] = await tx
      .objectStore('payroll')
      .index('by-teacherPeriod')
      .getAll([opts.teacherId, opts.period]);
    const existing = records.find(r => !r.deleted);
    if (existing) {
      const net = round2(gross - deductions - advances);
      const sameCalc =
        existing.model === opts.calc.model &&
        round2(existing.rate ?? 0) === round2(opts.calc.rate) &&
        round2(existing.base) === round2(opts.calc.base) &&
        round2(existing.gross) === round2(gross) &&
        round2(existing.deductions) === round2(deductions) &&
        round2(existing.advances) === round2(advances) &&
        round2(existing.net) === net;
      if (!sameCalc) {
        throw new Error(
          `يوجد كشف معتمد بالفعل لشهر ${opts.period} بصافي ${existing.net}، والحساب الحالي صافي ${net} — ` +
            'لم يُستبدل الكشف القديم ولم يُعتمد الحساب الجديد؛ راجع الفرق (نسبة/سعر/سلف) قبل أي تعديل',
        );
      }
      return existing;
    }

    const now = new Date().toISOString();
    const net = round2(gross - deductions - advances);
    const record: PayrollRecord = {
      // معرّف ثابت يمنع تكرار الكشف عند دمج النسخ السحابية أيضاً.
      id: `payroll:${encodeURIComponent(opts.teacherId)}:${opts.period}`,
      teacherId: opts.teacherId,
      teacherName: opts.calc.teacherName,
      period: opts.period,
      model: opts.calc.model,
      rate: opts.calc.rate,
      base: opts.calc.base,
      baseLabel: opts.calc.baseLabel,
      gross: round2(gross),
      deductions: round2(deductions),
      advances: round2(advances),
      net,
      paidAmount: 0,
      status: net === 0 ? 'paid' : 'pending',
      lines: opts.calc.lines,
      notes: opts.notes?.trim(),
      createdAt: now,
      updatedAt: now,
    };
    // السلف تخصم عند الاعتماد، فلا تُحجز لنفس المدرس في شهرين قبل الصرف.
    const allAdvances: TeacherAdvance[] = await tx.objectStore('teacher_advances').getAll();
    const settlement = planAdvanceSettlement(allAdvances, opts.teacherId, opts.period, record.advances, now);
    if (settlement.uncovered > 0) throw new Error('تغيّرت السلف؛ حدّث البيانات وراجع الحساب قبل الاعتماد');
    for (const advance of settlement.updates) await tx.objectStore('teacher_advances').put(advance);
    await tx.objectStore('payroll').put(record);
    return record;
  });
}

export async function findPayrollRecord(teacherId: string, period: string): Promise<PayrollRecord | null> {
  try {
    const rows = await readByIndex<PayrollRecord>('payroll', 'by-teacherPeriod', [teacherId, period]);
    return rows.find(r => !r.deleted) || null;
  } catch {
    const all = await readAll<PayrollRecord>('payroll');
    return all.find(r => !r.deleted && r.teacherId === teacherId && r.period === period) || null;
  }
}

export async function getPayrollForPeriod(period: string): Promise<PayrollRecord[]> {
  if (!isPayrollPeriod(period)) throw new Error('اختر شهراً صحيحاً');
  const db = await getDB();
  const rows = (await db.getAllFromIndex('payroll', 'by-period', period)) as PayrollRecord[];
  return rows.filter(r => !r.deleted).sort((a, b) => b.net - a.net);
}

/**
 * صرف راتب (كلي أو جزئي) — بيسجّل سند صرف في المصروفات تلقائياً
 * بطريقة الصرف الفعلية (النقدي بس بيخرج من الدرج، وغير النقدي يظهر
 * منفصلاً في تقفيل اليوم) عشان الأرباح والدرج يبقوا صح من غير إدخال
 * يدوي. تاريخ يوم درج مقفول ممنوع بنفس قاعدة cashbox.
 */
export async function payPayroll(opts: {
  payrollId: string;
  amount?: number;
  date?: string;
  /** طريقة الصرف — الافتراضي نقدي (السلوك التاريخي) */
  method?: PaymentMethod;
  userId?: string;
  username?: string;
  autoExpense?: boolean;
}): Promise<{ success: boolean; error?: string; record?: PayrollRecord; expenseId?: string }> {
  const date = opts.date ?? dayjs().format('YYYY-MM-DD');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !dayjs(date).isValid() || dayjs(date).format('YYYY-MM-DD') !== date) {
    return { success: false, error: 'تاريخ الصرف غير صحيح' };
  }
  const method = opts.method ?? 'cash';
  if (!isPayrollMethod(method)) return { success: false, error: 'طريقة صرف الراتب غير صحيحة' };
  if (
    opts.amount !== undefined &&
    (!Number.isFinite(opts.amount) ||
      opts.amount <= 0 ||
      round2(opts.amount) <= 0 ||
      Math.abs(round2(opts.amount) - opts.amount) > 0.000001)
  ) {
    return { success: false, error: 'أدخل مبلغ صرف صحيحاً أكبر من صفر بمنزلتين عشريتين بحد أقصى' };
  }

  try {
    return await writeTransaction(['payroll', 'expenses', 'teacher_advances', 'cashbox_sessions'], async tx => {
      await assertPayrollDayOpen(tx, date);
      const record: PayrollRecord | undefined = await tx.objectStore('payroll').get(opts.payrollId);
      if (!record || record.deleted) throw new Error('سجل الراتب غير موجود');
      const remaining = round2(record.net - record.paidAmount);
      if (!Number.isFinite(remaining) || remaining <= 0) throw new Error('الراتب مدفوع بالكامل بالفعل');
      const amount = opts.amount === undefined ? remaining : round2(opts.amount);
      if (amount > remaining) throw new Error('مبلغ الصرف أكبر من المتبقي للمدرس');
      const now = new Date().toISOString();
      const paidAmount = round2(record.paidAmount + amount);
      const expenseId = opts.autoExpense === false ? undefined : generateId();
      const updated: PayrollRecord = {
        ...record,
        paidAmount,
        status: paidAmount >= record.net ? 'paid' : 'partial',
        expenseId: expenseId || record.expenseId,
        updatedAt: now,
      };
      if (expenseId) {
        await tx.objectStore('expenses').add({
          id: expenseId,
          category: 'salaries',
          amount,
          description: `راتب ${record.teacherName} — ${record.period}`,
          date,
          teacherId: record.teacherId,
          payrollId: record.id,
          userId: opts.userId,
          username: opts.username,
          method,
          createdAt: now,
          updatedAt: now,
        } satisfies Expense);
      }
      // توافق مع كشوف قديمة كانت تسوّي السلف عند اكتمال الصرف.
      if (updated.status === 'paid' && record.advances > 0) {
        const all: TeacherAdvance[] = await tx.objectStore('teacher_advances').getAll();
        const settlement = planAdvanceSettlement(all, record.teacherId, record.period, record.advances, now);
        if (settlement.uncovered > 0) throw new Error('بيانات السلف غير مكتملة؛ راجعها قبل صرف الكشف');
        for (const advance of settlement.updates) await tx.objectStore('teacher_advances').put(advance);
      }
      await tx.objectStore('payroll').put(updated);
      return { success: true, record: updated, expenseId };
    });
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : 'تعذّر صرف الراتب' };
  }
}
