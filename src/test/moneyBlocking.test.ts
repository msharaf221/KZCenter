/**
 * اختبارات انحدار للعيوب المالية الحاجبة (تقرير فحص 2026-12-21):
 * تحويل يمحو متأخرات/يعيد شهوراً مستهلكة، تحصيل مكرر، درج غير نقدي،
 * يوم مقفول، استرداد/إلغاء، خروج من مجموعة، شطب جزئي، إضافة سريعة.
 */
import 'fake-indexeddb/auto';
import dayjs from 'dayjs';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDB } from '../data/database';
import { dbAdd, dbPut } from '../data/records';
import { readAll, readById } from '../data/readers';
import type { Course, Enrollment, Group, Payment, Student } from '../domain/models';
import type { Installment } from '../lib/billing';
import { closeCashSession, computeDayTotals, openCashSession } from '../lib/cashbox';
import { generateId } from '../lib/ids';
import { getStudentBalance } from '../services/balanceService';
import { reopenCashDay } from '../services/commands/cashbox';
import { saveExpense } from '../services/commands/expenses';
import { previewWriteOff, writeOffDebts } from '../services/debtWriteOffService';
import { enrollStudent, enrollStudentsInGroup, unenrollStudent } from '../services/enrollmentService';
import {
  payStudentRemaining,
  rebuildInstallmentsFromPayments,
  recordInstallmentPayment,
  recordRefund,
  voidPayment,
} from '../services/paymentService';
import { loadCashBox } from '../services/queries/cashbox';
import { loadDashboardData } from '../services/queries/dashboard';
import { renewEnrollment } from '../services/renewalService';
import { transferStudent } from '../services/transferService';

const NOW = new Date().toISOString();
const TODAY = dayjs().format('YYYY-MM-DD');
const admin = { id: 'admin-1', username: 'مدير', role: 'admin' as const };
const secretary = { id: 'sec-1', username: 'استقبال', role: 'secretary' as const };

async function seed(price = 500, maxStudents = 20) {
  const courseId = generateId();
  const groupId = generateId();
  const studentId = generateId();
  await dbAdd<Course>('courses', {
    id: courseId, name: 'رياضيات', category: 'علوم', price, durationMonths: 3,
    sessionsPerMonth: 8, icon: 'x', color: '#000000', levels: [], createdAt: NOW, updatedAt: NOW,
  });
  await dbAdd<Group>('groups', {
    id: groupId, name: 'مجموعة أ', courseId, teacherId: 't1', schedule: [],
    maxStudents, status: 'open', studentIds: [], createdAt: NOW, updatedAt: NOW,
  });
  await dbAdd<Student>('students', {
    id: studentId, name: 'طالب تجريبي', age: 12, gender: 'male', parentPhone: '01000000000',
    status: 'active', totalPaid: 0, enrolledGroups: [], createdAt: NOW, updatedAt: NOW,
  });
  return { courseId, groupId, studentId };
}

async function addGroup(courseId: string, name = 'مجموعة ب', maxStudents = 20, studentIds: string[] = []) {
  const groupId = generateId();
  await dbAdd<Group>('groups', {
    id: groupId, name, courseId, teacherId: 't2', schedule: [],
    maxStudents, status: 'open', studentIds, createdAt: NOW, updatedAt: NOW,
  });
  return groupId;
}

async function addInstallment(studentId: string, groupId: string, amount: number, dueDate: string, periodIndex = 1) {
  const row: Installment = {
    id: generateId(), studentId, groupId, periodIndex, periodLabel: `شهر ${periodIndex}`,
    amount, paidAmount: 0, dueDate, status: 'pending', createdAt: NOW, updatedAt: NOW,
  };
  await dbAdd('installments', row);
  return row;
}

async function addEnrollment(studentId: string, groupId: string) {
  const row: Enrollment = {
    id: generateId(), studentId, groupId, status: 'active', enrolledAt: NOW,
    initialPayment: 0, createdAt: NOW, updatedAt: NOW,
  };
  await dbAdd('enrollments', row);
  return row;
}

beforeEach(async () => {
  const db = await getDB();
  for (const store of db.objectStoreNames) await db.clear(store);
});

describe('التحويل: لا يمحو متأخرات ولا يعيد شهوراً مستهلكة', () => {
  it('متأخرات قديمة تفضل، والحالي يتقسم بالحصص، والمستقبلي المدفوع يترحل', async () => {
    const { courseId, groupId, studentId } = await seed(500);
    const groupId2 = await addGroup(courseId);
    await addEnrollment(studentId, groupId);
    // شهر متأخر غير مدفوع + شهر حالي مدفوع + شهر مستقبلي مدفوع مقدماً
    await addInstallment(studentId, groupId, 500, dayjs().subtract(2, 'month').format('YYYY-MM-DD'), 1);
    await addInstallment(studentId, groupId, 500, TODAY, 2);
    await addInstallment(studentId, groupId, 500, dayjs().add(1, 'month').format('YYYY-MM-DD'), 3);
    await dbAdd<Payment>('payments', {
      id: generateId(), studentId, groupId, courseId, amount: 1000, type: 'subscription',
      status: 'paid', date: TODAY, method: 'cash', createdAt: NOW, updatedAt: NOW,
    });
    await rebuildInstallmentsFromPayments(studentId);
    // التخصيص الأقدم أولاً: المتأخر والحالي مدفوعان، المستقبلي لا
    expect((await getStudentBalance(studentId))?.remaining).toBe(500);

    // تحويل من الحصة 5: نصف الحالي مستهلك (250)، ونصف الجديد مستحق (250)
    const result = await transferStudent({ studentId, fromGroupId: groupId, toGroupId: groupId2, startSession: 5 });
    expect(result.success).toBe(true);

    const balance = await getStudentBalance(studentId);
    // المستحق: متأخر 500 + مستهلك حالي 250 + جديد 250 = 1000، والمدفوع 1000
    expect(balance?.owed).toBe(1000);
    expect(balance?.remaining).toBe(0);
    const oldGroup = balance?.groups.find(g => g.groupId === groupId);
    expect(oldGroup?.owed).toBe(750); // المتأخر والمستهلك ما اختفوش
  });

  it('دفع 3 شهور وحضر شهرين: لا رصيد دائن وهمي من الشهور المستهلكة', async () => {
    const { courseId, groupId, studentId } = await seed(100);
    const groupId2 = await addGroup(courseId);
    await addEnrollment(studentId, groupId);
    await addInstallment(studentId, groupId, 100, dayjs().subtract(2, 'month').format('YYYY-MM-DD'), 1);
    await addInstallment(studentId, groupId, 100, dayjs().subtract(1, 'month').format('YYYY-MM-DD'), 2);
    await addInstallment(studentId, groupId, 100, dayjs().add(1, 'month').format('YYYY-MM-DD'), 3);
    await dbAdd<Payment>('payments', {
      id: generateId(), studentId, groupId, courseId, amount: 300, type: 'subscription',
      status: 'paid', date: TODAY, method: 'cash', createdAt: NOW, updatedAt: NOW,
    });
    await rebuildInstallmentsFromPayments(studentId);

    const result = await transferStudent({ studentId, fromGroupId: groupId, toGroupId: groupId2 });
    expect(result.success).toBe(true);
    expect(result.credit).toBe(100); // الشهر غير المستهلك بس
    const balance = await getStudentBalance(studentId);
    expect(balance?.owed).toBe(300); // شهران مستهلكان + شهر جديد
    expect(balance?.remaining).toBe(0);
    expect(balance?.credit).toBe(0);
  });

  it('السعة من التسجيلات النشطة مش من كاش studentIds', async () => {
    const { courseId, groupId, studentId } = await seed(500);
    await enrollStudent(studentId, groupId);
    // كاش بيقول مكتملة (طالبان وهميان) لكن مفيش تسجيلات نشطة
    const cachedFull = await addGroup(courseId, 'كاش مكتمل', 2, ['ghost-1', 'ghost-2']);
    expect((await transferStudent({ studentId, fromGroupId: groupId, toGroupId: cachedFull })).success).toBe(true);

    // وكاش فاضي لكن التسجيلات النشطة مالية المجموعة فعلاً
    const reallyFull = await addGroup(courseId, 'ممتلئة فعلاً', 1, []);
    const other = await seed(500);
    await addEnrollment(other.studentId, reallyFull);
    const blocked = await transferStudent({ studentId, fromGroupId: cachedFull, toGroupId: reallyFull });
    expect(blocked.success).toBe(false);
    expect(blocked.error).toContain('مكتملة');
  });
});

describe('التحصيل المكرر من الاستقبال', () => {
  it('تحصيل المتبقي مرتين: التانية تترفض بالرصيد الطازج إلا رصيد دائن صريح', async () => {
    const { groupId, studentId } = await seed(500);
    await enrollStudent(studentId, groupId);
    expect((await recordInstallmentPayment({ studentId, amount: 500 })).success).toBe(true);

    const duplicate = await recordInstallmentPayment({ studentId, amount: 500 });
    expect(duplicate.success).toBe(false);
    expect(duplicate.error).toContain('لا يوجد مبلغ متبقٍ');
    expect(await readAll('payments')).toHaveLength(1);

    const credit = await recordInstallmentPayment({ studentId, amount: 200, allowCredit: true });
    expect(credit.success).toBe(true);
    expect(credit.creditAfter).toBe(200);
  });

  it('تجاوز جزئي للمتبقي يترفض ويعرض المتبقي الحالي', async () => {
    const { groupId, studentId } = await seed(500);
    await enrollStudent(studentId, groupId, 300);
    const over = await recordInstallmentPayment({ studentId, amount: 500 });
    expect(over.success).toBe(false);
    expect(over.remainingAfter).toBe(200);
  });
});

describe('الدرج: النقدي فقط', () => {
  it('استرداد محفظة ومصروف بنكي ما يمسوش الدرج', () => {
    const totals = computeDayTotals({
      date: TODAY,
      payments: [{
        id: 'p1', studentId: 's1', amount: 1000, type: 'subscription', status: 'paid',
        date: TODAY, method: 'cash', createdAt: NOW, updatedAt: NOW,
      }],
      refunds: [{
        id: 'r1', studentId: 's1', amount: 200, reason: 'x', method: 'wallet',
        date: TODAY, createdAt: NOW, updatedAt: NOW,
      }],
      expenses: [{
        id: 'e1', category: 'bills', amount: 300, description: 'x', date: TODAY,
        method: 'bank', createdAt: NOW, updatedAt: NOW,
      }],
    });
    expect(totals.expectedCash).toBe(1000);
    expect(totals.cashRefunds).toBe(0);
    expect(totals.nonCashRefunds).toBe(200);
    expect(totals.nonCashExpenses).toBe(300);
    expect(totals.netCollected).toBe(800);
  });

  it('فتح وقفل ذريان: تبويبان ما يعملوش ورديتين ولا قفلين', async () => {
    const opens = await Promise.all([
      openCashSession({ date: TODAY, openingBalance: 100 }),
      openCashSession({ date: TODAY, openingBalance: 100 }),
    ]);
    expect(opens.filter(row => row.success)).toHaveLength(1);
    const sessionId = opens.find(row => row.success)?.session?.id as string;
    const closes = await Promise.all([
      closeCashSession({ sessionId, countedCash: 100 }),
      closeCashSession({ sessionId, countedCash: 100 }),
    ]);
    expect(closes.filter(row => row.success)).toHaveLength(1);
    expect(await readAll('cashbox_sessions')).toHaveLength(1);
  });

  it('عرض اليوم المقفول من لقطة القفل حتى لو البيانات الحية اتغيرت بعدها', async () => {
    const { groupId, studentId } = await seed(500);
    await enrollStudent(studentId, groupId, 500);
    const opened = await openCashSession({ date: TODAY, openingBalance: 0 });
    await closeCashSession({ sessionId: opened.session!.id, countedCash: 500 });

    // حركة شاذة دخلت القاعدة مباشرة بعد القفل (جهاز قديم مثلاً)
    await dbAdd<Payment>('payments', {
      id: generateId(), studentId, amount: 999, type: 'subscription', status: 'paid',
      date: TODAY, method: 'cash', createdAt: NOW, updatedAt: NOW,
    });
    const snapshot = await loadCashBox({ date: TODAY });
    expect(snapshot.totals.collected).toBe(500);
    expect(snapshot.totals.expectedCash).toBe(500);
  });
});

describe('اليوم المقفول مقفول فعلاً', () => {
  it('يمنع دفعاً واسترداداً وإلغاءً ومصروفاً بتاريخه، وإعادة الفتح الموثقة تسمح', async () => {
    const { groupId, studentId } = await seed(500);
    await enrollStudent(studentId, groupId, 200);
    const payment = (await readAll('payments'))[0];
    const opened = await openCashSession({ date: TODAY, openingBalance: 0 });
    await closeCashSession({ sessionId: opened.session!.id, countedCash: 200 });

    expect((await recordInstallmentPayment({ studentId, amount: 100 })).success).toBe(false);
    expect((await recordRefund({ studentId, amount: 50, reason: 'x' })).success).toBe(false);
    expect((await voidPayment({ paymentId: payment.id, reason: 'x' })).success).toBe(false);
    await expect(saveExpense(admin, {
      category: 'bills', amount: 50, description: 'فاتورة', date: TODAY, method: 'bank',
    })).rejects.toThrow(/مقفول/);

    // الاستقبال ما يقدرش يعيد الفتح، والمدير يقدر بسبب موثق
    await expect(reopenCashDay(secretary, { sessionId: opened.session!.id, reason: 'تصحيح' }))
      .rejects.toThrow(/صلاحية/);
    await reopenCashDay(admin, { sessionId: opened.session!.id, reason: 'دفعة اتسجلت غلط' });
    const session = await readById('cashbox_sessions', opened.session!.id) as { reopenLog?: { reason: string }[] };
    expect(session?.reopenLog?.[0].reason).toBe('دفعة اتسجلت غلط');

    expect((await recordInstallmentPayment({ studentId, amount: 100 })).success).toBe(true);
    const expense = await saveExpense(admin, {
      category: 'bills', amount: 50, description: 'فاتورة', date: TODAY, method: 'bank',
    });
    expect(expense.method).toBe('bank');
  });
});

describe('الاسترداد والإلغاء: نموذج واحد', () => {
  it('استرداد كامل يرجّع متبقي المجموعة والإجمالي معاً ودفع المتبقي يشتغل', async () => {
    const { groupId, studentId } = await seed(100);
    await enrollStudent(studentId, groupId, 100);
    const payment = (await readAll('payments'))[0];
    expect((await recordRefund({
      studentId, paymentId: payment.id, amount: 100, reason: 'انسحاب', method: 'wallet',
    })).success).toBe(true);

    const balance = await getStudentBalance(studentId);
    expect(balance?.remaining).toBe(100);
    expect(balance?.groups[0].remaining).toBe(100);
    expect((await readAll('installments'))[0].paidAmount).toBe(0);

    const repaid = await payStudentRemaining(studentId, groupId);
    expect(repaid.success).toBe(true);
    expect(repaid.payment?.amount).toBe(100);
  });

  it('إلغاء دفعة عليها استرداد ممنوع، والاسترداد مقيد بمتبقي دفعته', async () => {
    const { groupId, studentId } = await seed(100);
    await enrollStudent(studentId, groupId, 100);
    const payment = (await readAll('payments'))[0];

    expect((await recordRefund({ studentId, paymentId: payment.id, amount: 60, reason: 'جزئي' })).success).toBe(true);
    const over = await recordRefund({ studentId, paymentId: payment.id, amount: 50, reason: 'زيادة' });
    expect(over.success).toBe(false);
    expect(over.error).toContain('القابل للاسترداد');

    const voided = await voidPayment({ paymentId: payment.id, reason: 'خطأ' });
    expect(voided.success).toBe(false);
    expect(voided.error).toContain('استرداد');
    // صافي المدفوع 40، لا خصم مزدوج
    expect((await getStudentBalance(studentId))?.paid).toBe(40);
  });
});

describe('الخروج من مجموعة', () => {
  it('الدين المستحق يفضل بعد الخروج', async () => {
    const { groupId, studentId } = await seed(400);
    await enrollStudent(studentId, groupId);
    expect((await unenrollStudent(studentId, groupId, 'انسحاب')).success).toBe(true);
    expect((await getStudentBalance(studentId))?.remaining).toBe(400);
  });

  it('المدفوع غير المستهلك يعاد تخصيصه لمجموعة تانية بدل ما يتحبس', async () => {
    const { courseId, groupId, studentId } = await seed(500);
    const groupId2 = await addGroup(courseId);
    await addEnrollment(studentId, groupId);
    await addEnrollment(studentId, groupId2);
    await addInstallment(studentId, groupId, 500, dayjs().add(1, 'month').format('YYYY-MM-DD'));
    await addInstallment(studentId, groupId2, 300, TODAY);
    await dbAdd<Payment>('payments', {
      id: generateId(), studentId, groupId, courseId, amount: 500, type: 'subscription',
      status: 'paid', date: TODAY, method: 'cash', createdAt: NOW, updatedAt: NOW,
    });
    await rebuildInstallmentsFromPayments(studentId);

    expect((await unenrollStudent(studentId, groupId, 'انسحاب')).success).toBe(true);
    const balance = await getStudentBalance(studentId);
    expect(balance?.groups.find(g => g.groupId === groupId2)?.remaining).toBe(0);
    expect(balance?.remaining).toBe(-200); // فائض صريح، مش دين وهمي على ب
  });
});

describe('الشطب الجزئي', () => {
  it('قسط 100 مدفوع 40 وقادم 100: المعاينة 60 والأثر 60 بالضبط', async () => {
    const { groupId, studentId } = await seed(100);
    await addEnrollment(studentId, groupId);
    await addInstallment(studentId, groupId, 100, dayjs().subtract(5, 'day').format('YYYY-MM-DD'), 1);
    await addInstallment(studentId, groupId, 100, dayjs().add(1, 'month').format('YYYY-MM-DD'), 2);
    await dbAdd<Payment>('payments', {
      id: generateId(), studentId, groupId, amount: 40, type: 'subscription',
      status: 'paid', date: TODAY, method: 'cash', createdAt: NOW, updatedAt: NOW,
    });
    await rebuildInstallmentsFromPayments(studentId);
    expect((await getStudentBalance(studentId))?.remaining).toBe(160);

    const preview = await previewWriteOff('due');
    expect(preview.amount).toBe(60);
    const result = await writeOffDebts('due', 'إبراء');
    expect(result.success).toBe(true);
    expect((await getStudentBalance(studentId))?.remaining).toBe(100);
  });
});

describe('الإضافة السريعة والسعة', () => {
  it('تسجيل جماعي فوق السعة: الكل يتراجع ولا طالب يتسجل جزئياً', async () => {
    const { groupId, studentId } = await seed(500, 1);
    const second = await seed(500);
    const result = await enrollStudentsInGroup([studentId, second.studentId], groupId);
    expect(result.success).toBe(false);
    expect(await readAll('enrollments')).toHaveLength(0);
    expect(await readAll('installments')).toHaveLength(0);
  });

  it('حالة full قديمة مع وجود مكان فعلي لا تمنع التسجيل', async () => {
    const { groupId, studentId } = await seed(500, 5);
    const group = await readById<Group>('groups', groupId);
    await dbPut('groups', { ...group!, status: 'full' });
    expect((await enrollStudent(studentId, groupId)).success).toBe(true);
    expect((await readById<Group>('groups', groupId))?.status).toBe('open');
  });

  it('حصة بداية مستحيلة وطالب منتهي يترفضوا', async () => {
    const { groupId, studentId } = await seed(500);
    expect((await enrollStudent(studentId, groupId, 0, { startSession: 99 })).success).toBe(false);
    const student = await readById<Student>('students', studentId);
    await dbPut('students', { ...student!, status: 'ended' });
    expect((await enrollStudent(studentId, groupId)).success).toBe(false);
  });
});

describe('بنود أخرى وتجديد وإيصالات', () => {
  it('بند كتب مسترد لا يفضل ديناً، ودفع المتبقي يشمل البنود المعلقة', async () => {
    const { groupId, studentId } = await seed(500);
    await enrollStudent(studentId, groupId, 500);
    const books = await recordInstallmentPayment({ studentId, amount: 100, type: 'books' });
    expect(books.success).toBe(true);
    expect((await getStudentBalance(studentId))?.remaining).toBe(0);
    await recordRefund({ studentId, paymentId: books.payment!.id, amount: 100, reason: 'رجع الكتاب' });
    expect((await getStudentBalance(studentId))?.remaining).toBe(0);
  });

  it('تجديد مكرر لنفس الفترة أو فوق 12 شهر يترفض', async () => {
    const { groupId, studentId } = await seed(500);
    await enrollStudent(studentId, groupId);
    expect((await renewEnrollment({ studentId, groupId, months: 13 })).success).toBe(false);
    const firstDue = (await readAll('installments'))[0].dueDate;
    expect((await renewEnrollment({ studentId, groupId, startDate: firstDue })).success).toBe(false);
    expect(await readAll('installments')).toHaveLength(1);
  });

  it('رقم إيصال يدوي مكرر يترفض', async () => {
    const { groupId, studentId } = await seed(500);
    await enrollStudent(studentId, groupId);
    expect((await recordInstallmentPayment({ studentId, amount: 100, receiptNo: 'MANUAL-1' })).success).toBe(true);
    const duplicate = await recordInstallmentPayment({ studentId, amount: 100, receiptNo: 'MANUAL-1' });
    expect(duplicate.success).toBe(false);
    expect(duplicate.error).toContain('مستخدم');
  });
});

describe('محصّل النهاردة', () => {
  it('صافي اليوم كله: دفعات بلا مجموعة ناقص استردادات اليوم', async () => {
    const { groupId, studentId } = await seed(500);
    await enrollStudent(studentId, groupId, 500);
    await recordInstallmentPayment({ studentId, amount: 100, type: 'books' });
    await recordRefund({ studentId, amount: 50, reason: 'خصم', method: 'wallet' });
    const data = await loadDashboardData({});
    expect(data.collectedTodayNet).toBe(550);
  });
});
