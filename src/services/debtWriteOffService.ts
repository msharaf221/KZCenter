import dayjs from 'dayjs';
import { readSnapshot } from '../data/readers';
import { allocateLedger } from '../domain/ledger/allocation';
import type { Installment } from '../lib/billing';
import { buildPreview, collectWriteOffTargets, writeOffFingerprint, type WriteOffOptions, type WriteOffPreview, type WriteOffResult, type WriteOffScope } from '../domain/ledger/writeOff';
import { InstallmentStatus } from '../lib/billing';
import { round2 } from '../lib/money';
import { billingOperation } from './billing/operation';
import { requireDate } from '../domain/validation';

// ==================== WRITE-OFF (تصفير المديونيات / إبراء ذمة) ====================

/**
 * نطاق التصفير:
 *  - `all` → كل الأقساط غير المسددة (المستحق + المتأخر + اللي لسه ما استحقش)
 *  - `due` → المستحق والمتأخر بس (dueDate ≤ اليوم) — الأقساط الجاية تفضل كما هي
 */
export { WRITE_OFF_CONFIRM_WORD, WRITE_OFF_SCOPE_HINT, WRITE_OFF_SCOPE_LABEL } from '../domain/ledger/writeOff';
export type { WriteOffOptions, WriteOffPreview, WriteOffResult, WriteOffScope } from '../domain/ledger/writeOff';

/**
 * معاينة التصفير من غير أي تعديل على البيانات — بتتستخدم في نافذة التأكيد
 * عشان المستخدم يشوف «هيتمسح إيه بالظبط» قبل الضغط.
 */
/**
 * الأقساط بعد تخصيص الدفعات والاستردادات فعلياً — المعاينة والتنفيذ
 * بيشتغلوا على نفس الأرقام اللي الرصيد بيحسبها.
 */
function allocatedInstallments(data: {
  installments: Installment[];
  payments: Parameters<typeof allocateLedger>[1];
  refunds: Parameters<typeof allocateLedger>[3];
}, today: string): Installment[] {
  const byStudent = new Map<string, Installment[]>();
  for (const row of data.installments) {
    const list = byStudent.get(row.studentId) || [];
    list.push(row);
    byStudent.set(row.studentId, list);
  }
  const out: Installment[] = [];
  for (const [studentId, rows] of byStudent) {
    out.push(...allocateLedger(
      rows,
      data.payments.filter(row => row.studentId === studentId),
      today,
      (data.refunds || []).filter(row => row.studentId === studentId),
    ).installments);
  }
  return out;
}

export async function previewWriteOff(scope: WriteOffScope, opts: WriteOffOptions = {}): Promise<WriteOffPreview> {
  const today = opts.today || dayjs().format('YYYY-MM-DD');
  const data = await readSnapshot(['installments', 'students', 'payments', 'refunds']);
  const targets = collectWriteOffTargets(scope, today, allocatedInstallments(data, today), data.students);
  return buildPreview(scope, targets, today);
}

/**
 * تصفير المديونيات (إبراء ذمة) — بداية شهر جديد قبل التجديدات.
 *
 * **إيه اللي بيحصل:**
 *  - كل قسط مؤهل بينخفض مبلغه للجزء المدفوع المستهلك منه بس (أو يتلغي لو
 *    ما اتدفعش منه حاجة)، فالمتبقي المشطوب هو بالضبط رقم المعاينة —
 *    المدفوع ما بيتحررش ليغطي أقساطاً لاحقة فوق الشطب.
 *  - **الدفعات المحصّلة ما بتتمسش**: لا حذف ولا `void`.
 *
 * @param scope `all` = كل المتبقي · `due` = المستحق والمتأخر فقط
 * @param reason سبب التصفير (إلزامي — بيتسجّل على كل قسط وفي سجل المراجعة)
 */
export async function writeOffDebts(
  scope: WriteOffScope,
  reason: string,
  opts: WriteOffOptions = {},
): Promise<WriteOffResult> {
  return billingOperation(async unit => {
    if (scope !== 'all' && scope !== 'due') {
      return { success: false, error: `نطاق التصفير غير معروف: ${String(scope)}` };
    }

    const cleanReason = (reason || '').trim();
    if (!cleanReason) return { success: false, error: 'سبب التصفير مطلوب' };

    const today = opts.today ?? dayjs().format('YYYY-MM-DD');
    requireDate(today);
    const [allInstallments, allStudents, allPayments, allRefunds] = await Promise.all([
      unit.all('installments'), unit.all('students'), unit.all('payments'), unit.all('refunds'),
    ]);
    const targets = collectWriteOffTargets(
      scope, today,
      allocatedInstallments({ installments: allInstallments, payments: allPayments, refunds: allRefunds }, today),
      allStudents,
    );
    if (opts.expectedFingerprint !== undefined && opts.expectedFingerprint !== writeOffFingerprint(scope, today, targets)) {
      return { success: false, error: 'المديونيات اتغيرت بعد المعاينة؛ راجع الأرقام وأكّد العملية من جديد' };
    }
    if (targets.length === 0) {
      return { success: false, error: 'لا توجد مديونيات مطابقة للتصفير' };
    }

    const remainingBefore = round2((await unit.debtors()).reduce((sum, d) => sum + (d.remaining || 0), 0));
    const now = new Date().toISOString();
    const note = `تصفير مديونيات — ${cleanReason}`;

    // 1) تخفيض كل قسط للجزء المدفوع المستهلك: أثر الشطب = المتبقي المعروض
    //    في المعاينة بالضبط، والمدفوع يفضل مستهلكاً في فترته.
    for (const inst of targets) {
      const consumed = round2(Math.min(inst.amount || 0, inst.paidAmount || 0));
      await unit.put('installments', {
        ...inst,
        amount: consumed,
        status: (consumed > 0 ? 'paid' : 'cancelled') as InstallmentStatus,
        notes: inst.notes ? `${inst.notes} — ${note}` : note,
        updatedAt: now,
      });
    }

    // 2) إعادة التخصيص للتأكد إن الأرقام المخزنة مطابقة للنموذج
    const studentIds = Array.from(new Set(targets.map(i => i.studentId)));
    for (const sid of studentIds) {
      await unit.rebuild(sid);
    }

    const remainingAfter = round2((await unit.debtors()).reduce((sum, d) => sum + (d.remaining || 0), 0));

    return {
      success: true,
      preview: buildPreview(scope, targets, today),
      remainingBefore,
      remainingAfter,
    };

  });
}

/** The visible review and its confirmation fence come from the same readonly snapshot. */
export async function reviewWriteOff(scope: WriteOffScope) {
  const today = dayjs().format('YYYY-MM-DD');
  const data = await readSnapshot(['installments', 'students', 'payments', 'refunds']);
  const targets = collectWriteOffTargets(scope, today, allocatedInstallments(data, today), data.students);
  return { scope, today, preview: buildPreview(scope, targets, today), fingerprint: writeOffFingerprint(scope, today, targets) };
}
