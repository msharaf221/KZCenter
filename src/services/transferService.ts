import dayjs from 'dayjs';
import { readAll, readByIndex } from '../data/readers';
import { allocateLedger } from '../domain/ledger/allocation';
import { carriedEnrollmentPricing } from '../domain/ledger/pricing';
import { settleInstallmentsOnExit } from '../domain/ledger/transfer';
import { validateEnrollmentInput } from '../domain/ledger/validation';
import type { Enrollment, Group } from '../domain/models';
import {
  buildMonthlyPlan,
  InstallmentStatus,
  proratedFirstPeriod,
  resolveSessionsPerMonth
} from '../lib/billing';
import { round2 } from '../lib/money';
import { countActiveMembers } from './membership/enrollment';
import { generateId } from '../lib/ids';
import { billingOperation } from './billing/operation';
import { calculateEffectivePrice } from './pricingService';

// ==================== TRANSFER (تحويل بين المجموعات/المدرسين) ====================

export interface TransferResult {
  success: boolean;
  error?: string;
  /** المدفوع غير المستهلك المرحّل للمجموعة الجديدة (المستهلك والمتأخرات يفضلوا) */
  credit?: number;
  /** المتبقي على الطالب قبل التحويل */
  remainingBefore?: number;
  /** المتبقي على الطالب بعد التحويل */
  remainingAfter?: number;
}

/**
 * تحويل طالب من مجموعة لمجموعة (أو من مدرس لمدرس) في عملية واحدة ذرّية.
 *
 * تسوية المجموعة القديمة (settleInstallmentsOnExit):
 * - الفترات المنتهية تفضل كاملة — المتأخرات ما بتختفيش بالتحويل.
 * - الفترة الحالية تتقسم بالحصص: المستهلك قبل التحويل يفضل مستحقاً،
 *   وغير المستهلك يتلغي ومدفوعه يترحل.
 * - الفترات المستقبلية تتلغي ومدفوعها رصيد مرحّل يغطي شهر المجموعة
 *   الجديدة، وفرق السعر/الحصص يظهر كمتبقي أو فائض صريح.
 * - سعة المجموعة الهدف من التسجيلات النشطة، مش كاش studentIds.
 */
export async function transferStudent(opts: {
  studentId: string;
  fromGroupId: string;
  toGroupId: string;
  startSession?: number;
  reason?: string;
}): Promise<TransferResult> {
  return billingOperation(async unit => {
    validateEnrollmentInput(undefined, opts);
    const { studentId, fromGroupId, toGroupId } = opts;

    if (fromGroupId === toGroupId) {
      return { success: false, error: 'المجموعة الجديدة هي نفسها المجموعة الحالية' };
    }

    const [student, fromGroup, toGroup] = await Promise.all([
      unit.get('students', studentId),
      unit.get('groups', fromGroupId),
      unit.get('groups', toGroupId),
    ]);
    if (!student) return { success: false, error: 'الطالب غير موجود' };
    if (!fromGroup) return { success: false, error: 'المجموعة الحالية غير موجودة' };
    if (!toGroup) return { success: false, error: 'المجموعة الجديدة غير موجودة' };
    if (student.status === 'ended') return { success: false, error: 'الطالب منتهي — فعّله الأول قبل التحويل' };
    if (toGroup.status === 'ended') return { success: false, error: 'المجموعة الجديدة منتهية' };
    const activeMembers = await countActiveMembers(unit, toGroupId);
    if (activeMembers >= toGroup.maxStudents) {
      return { success: false, error: `المجموعة الجديدة مكتملة (${activeMembers}/${toGroup.maxStudents})` };
    }

    const fromEnrollments = await unit.index('enrollments', 'by-studentGroup', [studentId, fromGroupId]);
    const activeFrom = fromEnrollments.find(e => e.status === 'active' && !e.deleted);
    if (!activeFrom) return { success: false, error: 'الطالب غير مسجل في المجموعة الحالية' };

    const toEnrollments = await unit.index('enrollments', 'by-studentGroup', [studentId, toGroupId]);
    if (toEnrollments.some(e => e.status === 'active' && !e.deleted)) {
      return { success: false, error: 'الطالب مسجل بالفعل في المجموعة الجديدة' };
    }

    const before = await unit.balance(studentId);
    const remainingBefore = before?.remaining ?? 0;
    const now = new Date().toISOString();

    // 1) تسوية أقساط المجموعة القديمة: المستهلك والمتأخرات يفضلوا،
    //    وغير المستهلك بس هو اللي يتلغي ويترحل مدفوعه.
    const today = dayjs().format('YYYY-MM-DD');
    const fromCourse = await unit.get('courses', fromGroup.courseId);
    const transferPolicyEarly = await unit.policy();
    const fromSessionsPerMonth = resolveSessionsPerMonth({
      courseSessionsPerMonth: fromCourse?.sessionsPerMonth,
      settingSessionsPerMonth: transferPolicyEarly.sessionsPerMonth,
    });
    const oldInstallments = await unit.index('installments', 'by-studentGroup', [studentId, fromGroupId]);
    const ledger = await unit.ledger(studentId);
    const allocatedOld = allocateLedger(ledger.installments, ledger.payments, today, ledger.refunds)
      .installments.filter(i => i.groupId === fromGroupId);
    const paidOnOld = round2(allocatedOld
      .filter(i => i.status !== 'cancelled')
      .reduce((sum, i) => sum + (i.paidAmount || 0), 0));

    const settlements = settleInstallmentsOnExit(oldInstallments, {
      today,
      startSession: opts.startSession,
      sessionsPerMonth: fromSessionsPerMonth,
      joinedAtSession: activeFrom.startSession,
    });
    let keptOldAmount = 0;
    for (const settlement of settlements) {
      const inst = settlement.installment;
      if (settlement.kind === 'keep') {
        keptOldAmount = round2(keptOldAmount + (inst.amount || 0));
        continue;
      }
      if (settlement.kind === 'prorate-current' && settlement.consumedAmount > 0) {
        keptOldAmount = round2(keptOldAmount + settlement.consumedAmount);
        await unit.put('installments', {
          ...inst,
          amount: settlement.consumedAmount,
          notes: inst.notes
            ? `${inst.notes} — تسوية تحويل: المستهلك فقط، والباقي مرحّل إلى ${toGroup.name}`
            : `تسوية تحويل: المستهلك فقط، والباقي مرحّل إلى ${toGroup.name}`,
          updatedAt: now,
        });
        continue;
      }
      await unit.put('installments', {
        ...inst,
        status: 'cancelled' as InstallmentStatus,
        notes: `ملغي: تحويل إلى ${toGroup.name} (فترة غير مستهلكة)`,
        updatedAt: now,
      });
    }
    // الرصيد المرحّل = المدفوع على القديمة فوق ما فضل مستحقاً عليها
    const credit = round2(Math.max(0, paidOnOld - keptOldAmount));

    // 3) التعليم القديم → transferred (سجل التحويل)
    await unit.put('enrollments', {
      ...activeFrom,
      status: 'transferred',
      droppedAt: now,
      dropReason: opts.reason || `تحويل إلى ${toGroup.name}`,
      transferredToGroupId: toGroupId,
      updatedAt: now,
    });

    // 4) تسجيل جديد + خطة أقساط في المجموعة الجديدة
    const startSession = opts.startSession && opts.startSession > 1 ? opts.startSession : undefined;

    // الخصومات الخاصة بالطالب تتنقل معاه للمجموعة الجديدة؛ السعر الخاص (priceOverride) ينتقل
    // فقط لو نفس الكورس (لأنه رقم مطلق مربوط بسعر كورس معيّن)
    const sameCourse = fromGroup.courseId === toGroup.courseId;
    const carriedPricing = carriedEnrollmentPricing(activeFrom, sameCourse);

    const newEnrollment: Enrollment = {
      id: generateId(),
      studentId,
      groupId: toGroupId,
      status: 'active',
      enrolledAt: now,
      startSession,
      initialPayment: 0,
      ...carriedPricing,
      notes: `محوّل من ${fromGroup.name}`,
      createdAt: now,
      updatedAt: now,
    };
    await unit.add('enrollments', newEnrollment);

    const course = await unit.get('courses', toGroup.courseId);
    const transferPolicy = await unit.policy();
    const toSessionsPerMonth = resolveSessionsPerMonth({
      courseSessionsPerMonth: course?.sessionsPerMonth,
      settingSessionsPerMonth: transferPolicy.sessionsPerMonth,
    });
    const transferMonthlyPrice = calculateEffectivePrice({
      student,
      group: toGroup,
      course,
      priceOverride: carriedPricing.priceOverride,
      discountAmount: carriedPricing.discountAmount,
      discountPercent: carriedPricing.discountPercent,
    });
    // شهر واحد في المجموعة الجديدة (نفس قاعدة التسجيل: نفس يوم الاستحقاق وفترة السماح من الإعدادات)
    // — ولو دخل من نص الشهر يتحاسب على الحصص الباقية
    const plan = buildMonthlyPlan({
      coursePrice: course?.price || 0,
      groupPrice: toGroup.price,
      priceOverride: carriedPricing.priceOverride,
      discountAmount: carriedPricing.discountAmount,
      discountPercent: carriedPricing.discountPercent,
      durationMonths: 1,
      startDate: now,
      dueDayOfMonth: transferPolicy.dueDayOfMonth,
      graceDays: transferPolicy.graceDays,
      firstPeriodAmount: startSession
        ? proratedFirstPeriod(transferMonthlyPrice, startSession, toSessionsPerMonth)
        : undefined,
    });
    await unit.bulk(
      'installments',
      plan.map(p => ({
        id: generateId(),
        studentId,
        groupId: toGroupId,
        enrollmentId: newEnrollment.id,
        periodIndex: p.periodIndex,
        periodLabel: p.periodLabel,
        amount: p.amount,
        paidAmount: 0,
        dueDate: p.dueDate,
        status: 'pending' as InstallmentStatus,
        notes: `محوّل من ${fromGroup.name}`,
        createdAt: now,
        updatedAt: now,
      })),
    );

    // 5) تحديث القوائم وحالة المجموعتين
    await unit.put('groups', {
      ...fromGroup,
      studentIds: fromGroup.studentIds.filter(sid => sid !== studentId),
      updatedAt: now,
    });
    await unit.put('groups', {
      ...toGroup,
      studentIds: [...new Set([...toGroup.studentIds, studentId])],
      updatedAt: now,
    });
    await unit.put('students', {
      ...student,
      enrolledGroups: [...new Set([...(student.enrolledGroups || []).filter(gid => gid !== fromGroupId), toGroupId])],
      updatedAt: now,
    });
    await unit.syncGroup(fromGroupId);
    await unit.syncGroup(toGroupId);

    // 6) إعادة التخصيص بتنقل الفائض غير المستهلك لأقساط المجموعة الجديدة
    //    تلقائياً (مجموعة الدفعة أولوية مش حبس) من غير ما نغيّر ربط الدفعات
    //    التاريخي بالمجموعة القديمة.
    // 7) إعادة توزيع المدفوع + تحديث أرصدة الطالب
    await unit.rebuild(studentId);

    const after = await unit.balance(studentId);
    return { success: true, credit, remainingBefore, remainingAfter: after?.remaining ?? 0 };

  });
}

export interface TransferRecord {
  id: string;
  fromGroupId: string;
  fromGroupName: string;
  toGroupId?: string;
  toGroupName: string;
  date: string;
  reason?: string;
}

/** سجل تحويلات الطالب (من تعليمات الحالة transferred) */
export async function getTransferHistory(studentId: string): Promise<TransferRecord[]> {
  const enrollments = await readByIndex<Enrollment>('enrollments', 'by-studentId', studentId);
  const transfers = enrollments.filter(e => !e.deleted && e.status === 'transferred');
  if (transfers.length === 0) return [];

  const groups = await readAll<Group>('groups');
  const nameOf = (gid?: string) => (gid ? groups.find(g => g.id === gid)?.name || 'مجموعة محذوفة' : '—');

  return transfers
    .slice()
    .sort((a, b) => (b.droppedAt || '').localeCompare(a.droppedAt || ''))
    .map(e => ({
      id: e.id,
      fromGroupId: e.groupId,
      fromGroupName: nameOf(e.groupId),
      toGroupId: e.transferredToGroupId,
      toGroupName: nameOf(e.transferredToGroupId),
      date: e.droppedAt || e.updatedAt,
      reason: e.dropReason,
    }));
}

/** عدد الأعضاء الفعلي لكل مجموعة من التسجيلات النشطة (لعرض السعة الصحيحة) */
export async function getActiveMemberCounts(): Promise<Record<string, number>> {
  const enrollments = await readAll<Enrollment>('enrollments');
  const counts: Record<string, number> = {};
  for (const row of enrollments) {
    if (row.deleted || row.status !== 'active') continue;
    counts[row.groupId] = (counts[row.groupId] || 0) + 1;
  }
  return counts;
}
