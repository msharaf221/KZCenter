import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { planMissingInstallments } from '../domain/maintenance/installments';
import { ADOPTED_ENROLLMENT_NOTE } from '../domain/maintenance/roster';
import type { Course, Enrollment, Group, Student } from '../domain/models';
import { dbAdd, dbClearStore, dbGetAll, type Expense, type TeacherAdvance } from '../lib/db';
import { addTeacherAdvance, calcTeacherPayroll, loadPayrollContext, payPayroll, savePayrollRecord } from '../lib/payroll';
import { escapeCsvCell, toCSV } from '../lib/utils';
import { importTableIntoDb } from '../services/imports/table';
import { rollbackImportBatch } from '../services/imports/shared';
import { seedPayroll, PAYROLL_PERIOD as period, PAYROLL_NOW as now } from './helpers/payroll';

beforeEach(async () => {
  for (const store of ['teachers', 'groups', 'students', 'courses', 'installments', 'enrollments', 'payments', 'attendance', 'teacher_advances', 'payroll', 'expenses', 'cashbox_sessions', 'counters'] as const) {
    await dbClearStore(store);
  }
});

async function approve() {
  const context = await loadPayrollContext(period);
  const teacher = context.teachers[0];
  return savePayrollRecord({ teacherId: teacher.id, period, calc: calcTeacherPayroll(teacher, period, context) });
}

async function closeDay(date: string) {
  await dbAdd('cashbox_sessions', {
    id: `session-${date}`, date, status: 'closed', openedAt: now, openingBalance: 0,
    closedAt: now, expectedCash: 0, countedCash: 0, difference: 0, createdAt: now, updatedAt: now,
  });
}

describe('صرف الراتب والسلفة بطريقة وخروج من المصروفات', () => {
  it('راتب بمحفظة: سند المصروف بالمحفظة مش نقدي، وطريقة غلط مرفوضة', async () => {
    await seedPayroll();
    const record = await approve();
    const paid = await payPayroll({ payrollId: record.id, amount: 50, date: '2026-09-10', method: 'wallet' });
    expect(paid.success).toBe(true);
    const expenses = await dbGetAll<Expense>('expenses');
    expect(expenses).toHaveLength(1);
    expect(expenses[0]).toMatchObject({ amount: 50, method: 'wallet', payrollId: record.id, category: 'salaries' });

    const bad = await payPayroll({ payrollId: record.id, amount: 10, method: 'bitcoin' as never });
    expect(bad.success).toBe(false);
    expect(await dbGetAll('expenses')).toHaveLength(1);
  });

  it('سلفة بتحويل بنكي: سند صرف مرتبط + سجل سلفة بنفس الطريقة، والمجموع مع الصافي = المستحق', async () => {
    const teacher = await seedPayroll();
    const adv = await addTeacherAdvance({ teacherId: teacher.id, amount: 50, date: '2026-09-05', method: 'bank', reason: 'ظروف', userId: 'u1', username: 'محاسب' });
    expect(adv.success).toBe(true);
    const advances = await dbGetAll<TeacherAdvance>('teacher_advances');
    expect(advances[0]).toMatchObject({ amount: 50, method: 'bank', expenseId: adv.expenseId });
    let expenses = await dbGetAll<Expense>('expenses');
    expect(expenses).toHaveLength(1);
    expect(expenses[0]).toMatchObject({ amount: 50, method: 'bank', advanceId: adv.advanceId, teacherId: teacher.id, category: 'salaries' });

    const record = await approve();
    expect(record.net).toBe(70);
    expect((await payPayroll({ payrollId: record.id, date: '2026-09-30', method: 'bank' })).success).toBe(true);
    expenses = await dbGetAll<Expense>('expenses');
    // سلفة 50 + صافي 70 = إجمالي المستحق 120 من غير تكرار ولا نقص
    expect(expenses.reduce((sum, e) => sum + e.amount, 0)).toBe(120);
  });

  it('سلفة لمدرس غير موجود أو مبلغ بكسور زيادة أو تاريخ غلط: لا سلفة ولا سند', async () => {
    const teacher = await seedPayroll();
    expect((await addTeacherAdvance({ teacherId: 'missing', amount: 50 })).success).toBe(false);
    expect((await addTeacherAdvance({ teacherId: teacher.id, amount: 10.001 })).success).toBe(false);
    expect((await addTeacherAdvance({ teacherId: teacher.id, amount: 50, date: '2026-02-30' })).success).toBe(false);
    expect(await dbGetAll('teacher_advances')).toEqual([]);
    expect(await dbGetAll('expenses')).toEqual([]);
  });
});

describe('يوم الدرج المقفول يمنع صرف الراتب والسلفة', () => {
  it('راتب وسلفة بتاريخ مقفول مرفوضان من غير أي أثر، ويوم مفتوح يعدي', async () => {
    const teacher = await seedPayroll();
    const record = await approve();
    await closeDay('2026-09-10');

    const paid = await payPayroll({ payrollId: record.id, amount: 50, date: '2026-09-10', method: 'cash' });
    expect(paid.success).toBe(false);
    expect(paid.error).toMatch(/مقفول/);
    const adv = await addTeacherAdvance({ teacherId: teacher.id, amount: 30, date: '2026-09-10' });
    expect(adv.success).toBe(false);
    expect(adv.error).toMatch(/مقفول/);
    expect(await dbGetAll('expenses')).toEqual([]);
    expect(await dbGetAll('teacher_advances')).toEqual([]);

    expect((await payPayroll({ payrollId: record.id, amount: 50, date: '2026-09-11' })).success).toBe(true);
    expect((await addTeacherAdvance({ teacherId: teacher.id, amount: 30, date: '2026-09-11' })).success).toBe(true);
  });
});

describe('ترحيل الأقساط المفقودة: متبنّى بلا مراجعة لا يخلق ديناً', () => {
  const course: Course = { id: 'c1', name: 'رياضيات', price: 500, durationMonths: 1, createdAt: now, updatedAt: now } as Course;
  const group: Group = {
    id: 'g1', name: 'مجموعة أ', courseId: 'c1', teacherId: 't1', schedule: [], maxStudents: 20,
    status: 'open', studentIds: ['s1'], price: 400, createdAt: now, updatedAt: now,
  };
  const student: Student = {
    id: 's1', name: 'طالب', age: 12, gender: 'male', parentPhone: '01000000000',
    status: 'active', totalPaid: 0, enrolledGroups: ['g1'], createdAt: now, updatedAt: now,
  };
  const enrollment = (overrides: Partial<Enrollment> = {}): Enrollment => ({
    id: 'e1', studentId: 's1', groupId: 'g1', status: 'active', enrolledAt: now,
    createdAt: now, updatedAt: now, ...overrides,
  });
  const plan = (enrollments: Enrollment[], students: Student[] = [student]) =>
    planMissingInstallments({ enrollments, students, groups: [group], courses: [course], installments: [] }, now);

  it('تسجيل متبنّى بعلامة المراجعة: يتخطى ويتحسب، من غير قسط', () => {
    const result = plan([enrollment({ notes: ADOPTED_ENROLLMENT_NOTE })]);
    expect(result.drafts).toEqual([]);
    expect(result.skippedNeedsReview).toBe(1);
  });

  it('عضوية كاش فقط بلا سجل تسجيل: تتخطى للمراجعة', () => {
    const result = plan([]);
    expect(result.drafts).toEqual([]);
    expect(result.skippedNeedsReview).toBe(1);
  });

  it('سعر خاص وخصم التسجيل يتحترموا قبل سعر المجموعة والكورس', () => {
    // سعر خاص 300، خصم 10% ثم 20 = 250 — مش 500 سعر الكورس ولا 400 المجموعة
    const result = plan([enrollment({ priceOverride: 300, discountPercent: 10, discountAmount: 20 })]);
    expect(result.drafts).toHaveLength(1);
    expect(result.drafts[0].amount).toBe(250);
    expect(result.skippedNeedsReview).toBe(0);
  });

  it('من غير سعر خاص: سعر المجموعة يسبق سعر الكورس', () => {
    const result = plan([enrollment()]);
    expect(result.drafts[0].amount).toBe(400);
  });
});

describe('تصدير CSV ضد حقن الصيغ', () => {
  it('يحيّد = + - @ في النصوص ويخلي الأرقام السالبة أرقاماً', () => {
    expect(escapeCsvCell('=2+5')).toBe('"\'=2+5"');
    expect(escapeCsvCell('@SUM(A1)')).toBe('"\'@SUM(A1)"');
    expect(escapeCsvCell('  -2+3')).toBe('"\'  -2+3"');
    expect(escapeCsvCell(-50)).toBe('"-50"');
    expect(escapeCsvCell('أحمد "الكبير"')).toBe('"أحمد ""الكبير"""');
    const csv = toCSV(
      [{ name: '=HYPERLINK("x")', amount: -50 }],
      [{ key: 'name', label: 'الاسم' }, { key: 'amount', label: 'المبلغ' }],
    );
    expect(csv).toContain('"\'=HYPERLINK(""x"")"');
    expect(csv).toContain('"-50"');
  });
});

describe('منفّذ الاستيراد إلزامي', () => {
  it('استيراد أو تراجع من غير actor مرفوض قبل أي كتابة', async () => {
    await expect(importTableIntoDb([])).rejects.toThrow(/إلزامي/);
    await expect(rollbackImportBatch('batch-x')).rejects.toThrow(/إلزامي/);
    expect(await dbGetAll('students')).toEqual([]);
    expect(await dbGetAll('counters')).toEqual([]);
  });
});
