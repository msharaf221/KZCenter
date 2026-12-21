/**
 * اختبارات انحدار سلامة الاستيراد والهوية والعضوية:
 * إخوة برقم ولي أمر واحد، غموض يقف، صلاحيات لكل كيان، معاينة،
 * بصمة/دفعة/تراجع، عدم إحياء منسحب، مطابقة مجموعات بالجدول،
 * أرقام عربية و0020، حقن صيغ، وترحيل عضوية شامل.
 */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { dbAdd, dbClearStore, dbGetAll, dbPut, generateId, type Course, type Enrollment, type Group, type Student, type Teacher } from '../lib/db';
import { parseTable } from '../lib/tableImport';
import { escapeCsvCell, extractPhone, neutralizeFormulaText, normalizePhone } from '../domain/imports/normalization';
import { resolveStudentIdentity } from '../domain/imports/identity';
import { planRosterMigration } from '../domain/maintenance/roster';
import { findStudentDuplicates } from '../domain/studentIdentity';
import type { ImportActor } from '../domain/imports/types';
import { importTableIntoDb, previewTableImport } from '../services/imports/table';
import { rollbackImportBatch } from '../services/imports/shared';
import { syncGroupStatus } from '../services/groupService';
import { runRosterMigration } from '../services/maintenance/roster';

const NOW = '2026-03-10T10:00:00.000Z';
const admin: ImportActor = { id: 'admin-1', username: 'admin', role: 'admin' };
const secretary: ImportActor = { id: 'sec-1', username: 'sec', role: 'secretary' };
const supervisor: ImportActor = { id: 'sup-1', username: 'sup', role: 'supervisor' };

const HEADERS = ['اسم الطالب', 'تليفون ولي الأمر', 'المدرس', 'المجموعة', 'المادة', 'السعر'];
const records = (rows: string[][]) => parseTable(HEADERS, rows).records;

async function clearAll() {
  for (const store of ['installments', 'enrollments', 'students', 'groups', 'teachers', 'courses', 'payments', 'counters'] as const) {
    await dbClearStore(store);
  }
}
beforeEach(clearAll);

function student(partial: Partial<Student> & { name: string }): Student {
  return {
    id: generateId(),
    age: 12,
    gender: 'male',
    parentPhone: '01012345678',
    status: 'active',
    totalPaid: 0,
    enrolledGroups: [],
    createdAt: NOW,
    updatedAt: NOW,
    ...partial,
  };
}

describe('هوية الاستيراد — رقم ولي الأمر وحده لا يدمج إخوة', () => {
  it('أخوان بنفس رقم ولي الأمر في نفس الملف = طالبان منفصلان', async () => {
    const report = await importTableIntoDb(
      records([
        ['أحمد محمد', '01012345678', 'ولاء', 'ماث 1 السبت من 4/5', 'ماث', ''],
        ['سارة محمد', '01012345678', 'ولاء', 'ماث 1 السبت من 4/5', 'ماث', ''],
      ]),
      { actor: admin },
    );
    expect(report.studentsCreated).toBe(2);
    expect(report.enrollmentsCreated).toBe(2);
    const students = await dbGetAll<Student>('students');
    expect(students.map(s => s.name).sort()).toEqual(['أحمد محمد', 'سارة محمد']);
    const enrollments = await dbGetAll<Enrollment>('enrollments');
    expect(new Set(enrollments.map(e => e.studentId)).size).toBe(2);
  });

  it('أخ جديد برقم ولي أمر طالب موجود لا يُدمج فيه', async () => {
    const existing = student({ name: 'أحمد محمد', parentPhone: '01012345678' });
    await dbAdd('students', existing);
    const report = await importTableIntoDb(
      records([['سارة محمد', '01012345678', 'ولاء', 'ماث 1 السبت من 4/5', 'ماث', '']]),
      { actor: admin },
    );
    expect(report.studentsCreated).toBe(1);
    expect(report.studentsExisting).toBe(0);
    const enrollments = await dbGetAll<Enrollment>('enrollments');
    expect(enrollments[0].studentId).not.toBe(existing.id);
  });

  it('resolveStudentIdentity: الغامض لا يختار أول ولا آخر', () => {
    const a = student({ name: 'أحمد محمد', parentPhone: '01011111111' });
    const b = student({ name: 'أحمد محمد', parentPhone: '01022222222' });
    expect(resolveStudentIdentity({ name: 'أحمد محمد' }, [a, b]).kind).toBe('ambiguous');
    expect(resolveStudentIdentity({ name: 'أحمد محمد', parentPhone: '01022222222' }, [a, b])).toMatchObject({
      kind: 'matched',
      student: { id: b.id },
    });
    expect(resolveStudentIdentity({ name: 'سارة محمد', parentPhone: '01011111111' }, [a, b]).kind).toBe('new');
  });

  it('صف غامض في الجدول يتوقف ولا يتسجل', async () => {
    await dbAdd('students', student({ name: 'أحمد محمد', parentPhone: '01011111111' }));
    await dbAdd('students', student({ name: 'أحمد محمد', parentPhone: '01022222222' }));
    const report = await importTableIntoDb(
      records([['أحمد محمد', '', 'ولاء', 'ماث 1 السبت من 4/5', 'ماث', '']]),
      { actor: admin },
    );
    expect(report.ambiguousStudents).toEqual(['أحمد محمد']);
    expect(report.enrollmentsCreated).toBe(0);
    expect(await dbGetAll<Enrollment>('enrollments')).toHaveLength(0);
  });

  it('تحذير التكرار اليدوي يفرّق الأخ عن نفس الشخص', () => {
    const existing = student({ name: 'أحمد محمد', parentPhone: '01012345678' });
    const sibling = findStudentDuplicates({ name: 'سارة محمد', parentPhone: '01012345678' }, [existing]);
    expect(sibling?.siblingOnly).toBe(true);
    const same = findStudentDuplicates({ name: 'أحمد محمد', parentPhone: '01012345678' }, [existing]);
    expect(same?.siblingOnly).toBeUndefined();
  });
});

describe('تطبيع الأرقام والصيغ', () => {
  it('0020 والأرقام العربية بتتوحد', () => {
    expect(normalizePhone('00201012345678')).toBe('01012345678');
    expect(normalizePhone('002001012345678')).toBe('01012345678');
    expect(normalizePhone('٠١٠١٢٣٤٥٦٧٨')).toBe('01012345678');
    expect(normalizePhone('+٢٠١٠١٢٣٤٥٦٧٨')).toBe('01012345678');
    expect(normalizePhone('0212345678')).toBe(''); // أرضي مش موبايل — مش هوية
    expect(extractPhone('أحمد ٠٠٢٠١٠١٢٣٤٥٦٧٨')).toEqual({ phone: '01012345678', name: 'أحمد' });
  });

  it('أرقام عربية في السعر والعمر بتتقرأ', async () => {
    const parsed = parseTable(
      ['اسم الطالب', 'العمر', 'النوع', 'المدرس', 'المجموعة', 'السعر'],
      [['أحمد محمد', '١٢', 'ولد', 'ولاء', 'مجموعة أ', '٢٥٠']],
    );
    expect(parsed.records[0].age).toBe(12);
    expect(parsed.records[0].price).toBe(250);
    const report = await importTableIntoDb(parsed.records, { actor: admin });
    const [created] = await dbGetAll<Student>('students');
    expect(created.age).toBe(12);
    expect(report.studentsCreated).toBe(1);
  });

  it('حقن الصيغ بيتحيّد في الأسماء المستوردة وخلايا CSV', async () => {
    expect(neutralizeFormulaText('=2+5')).toBe('2+5');
    expect(escapeCsvCell('=2+5')).toBe("'=2+5");
    expect(escapeCsvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    const report = await importTableIntoDb(
      records([['=أحمد محمد', '01012345678', 'ولاء', 'ماث 1 السبت من 4/5', 'ماث', '']]),
      { actor: admin },
    );
    expect(report.studentsCreated).toBe(1);
    const [created] = await dbGetAll<Student>('students');
    expect(created.name.startsWith('=')).toBe(false);
  });
});

describe('صلاحيات الاستيراد لكل كيان', () => {
  it('السكرتيرة لا تنشئ مدرسين/كورسات/مجموعات/أسعار — ولا يُكتب شيء', async () => {
    await expect(
      importTableIntoDb(records([['أحمد محمد', '01012345678', 'ولاء', 'ماث 1 السبت من 4/5', 'ماث', '']]), {
        actor: secretary,
      }),
    ).rejects.toThrow('صلاحية');
    expect(await dbGetAll('students')).toHaveLength(0);
    expect(await dbGetAll('teachers')).toHaveLength(0);
    expect(await dbGetAll('groups')).toHaveLength(0);
    expect(await dbGetAll('courses')).toHaveLength(0);
  });

  it('المشرف لا يحدد أسعاراً عبر الاستيراد', async () => {
    await expect(
      importTableIntoDb(records([['أحمد محمد', '01012345678', 'ولاء', 'ماث 1 السبت من 4/5', 'ماث', '']]), {
        actor: supervisor,
      }),
    ).rejects.toThrow('صلاحية');
    expect(await dbGetAll('students')).toHaveLength(0);
  });

  it('السكرتيرة تستورد تسجيلاً فقط لما كل الكيانات موجودة والسعر ثابت', async () => {
    const teacher: Teacher = {
      id: generateId(), name: 'ولاء', specialization: 'ماث', subjectIds: ['math'], phone: '01099998888', salary: 0,
      status: 'active', createdAt: NOW, updatedAt: NOW,
    };
    const course: Course = {
      id: generateId(), name: 'ماث', category: 'رياضيات', subjectId: 'math', price: 250, durationMonths: 1,
      icon: '📘', color: '#000', levels: [], createdAt: NOW, updatedAt: NOW,
    };
    const group: Group = {
      id: generateId(), name: 'ماث 1', courseId: course.id, subjectId: 'math', teacherId: teacher.id,
      schedule: [{ days: ['saturday'], startTime: '16:00', endTime: '17:00', room: '' }],
      maxStudents: 20, status: 'open', studentIds: [], createdAt: NOW, updatedAt: NOW,
    };
    const existingStudent = student({ name: 'أحمد محمد', parentPhone: '01012345678' });
    await dbAdd('teachers', teacher);
    await dbAdd('courses', course);
    await dbAdd('groups', group);
    await dbAdd('students', existingStudent);

    const report = await importTableIntoDb(
      records([['أحمد محمد', '01012345678', 'ولاء', 'ماث 1 السبت من 4/5', 'ماث', '250']]),
      { actor: secretary },
    );
    expect(report.enrollmentsCreated).toBe(1);
    expect(report.teachersCreated + report.coursesCreated + report.groupsCreated + report.studentsCreated).toBe(0);
  });

  it('المعاينة تعرض الفروق والصلاحيات الناقصة من غير كتابة', async () => {
    const preview = await previewTableImport(
      records([['أحمد محمد', '01012345678', 'ولاء', 'ماث 1 السبت من 4/5', 'ماث', '']]),
      { actor: secretary },
    );
    expect(preview.studentsToCreate).toEqual(['أحمد محمد']);
    expect(preview.teachersToCreate).toEqual(['ولاء']);
    expect(preview.missingPermissions.length).toBeGreaterThan(0);
    expect(await dbGetAll('students')).toHaveLength(0);
  });
});

describe('دفعة الاستيراد: بصمة وتراجع وعدم إحياء', () => {
  it('إعادة نفس الملف تتعرف بالبصمة ولا تحيي منسحباً دون تأكيد', async () => {
    const rows = records([['أحمد محمد', '01012345678', 'ولاء', 'ماث 1 السبت من 4/5', 'ماث', '']]);
    const first = await importTableIntoDb(rows, { actor: admin });
    expect(first.alreadyImported).toBe(false);
    expect(first.enrollmentsCreated).toBe(1);

    // الطالب انسحب بعد الاستيراد
    const [enrollment] = await dbGetAll<Enrollment>('enrollments');
    await dbPut('enrollments', { ...enrollment, status: 'dropped', droppedAt: NOW });

    const second = await importTableIntoDb(rows, { actor: admin });
    expect(second.alreadyImported).toBe(true);
    expect(second.fingerprint).toBe(first.fingerprint);
    expect(second.enrollmentsCreated).toBe(0);
    expect(second.revivalSkipped).toHaveLength(1);
    expect((await dbGetAll<Enrollment>('enrollments')).filter(e => e.status === 'active')).toHaveLength(0);

    const confirmed = await importTableIntoDb(rows, { actor: admin, confirmRevive: true });
    expect(confirmed.enrollmentsCreated).toBe(1);
    expect((await dbGetAll<Enrollment>('enrollments')).filter(e => e.status === 'active')).toHaveLength(1);
  });

  it('التراجع عن دفعة يفصل تسجيلاتها ويحذف كياناتها', async () => {
    const report = await importTableIntoDb(
      records([['أحمد محمد', '01012345678', 'ولاء', 'ماث 1 السبت من 4/5', 'ماث', '']]),
      { actor: admin },
    );
    expect(report.batchId).toBeTruthy();
    const rollback = await rollbackImportBatch(report.batchId, admin);
    expect(rollback.enrollmentsDetached).toBe(1);
    expect(rollback.studentsRemoved).toBe(1);
    expect(rollback.groupsRemoved).toBe(1);
    expect(await dbGetAll('students')).toHaveLength(0);
    expect(await dbGetAll('groups')).toHaveLength(0);
    expect(await dbGetAll('teachers')).toHaveLength(0);
    expect(await dbGetAll('courses')).toHaveLength(0);
    await expect(rollbackImportBatch(report.batchId, admin)).rejects.toThrow('بالفعل');
  });
});

describe('مطابقة المجموعات بالجدول لا الاسم فقط', () => {
  async function seedTwoGroupsSameName() {
    const teacher: Teacher = {
      id: generateId(), name: 'ولاء', specialization: 'ماث', phone: '01099998888', salary: 0,
      status: 'active', createdAt: NOW, updatedAt: NOW,
    };
    const course: Course = {
      id: generateId(), name: 'ماث', category: 'رياضيات', subjectId: 'math', price: 250, durationMonths: 1,
      icon: '📘', color: '#000', levels: [], createdAt: NOW, updatedAt: NOW,
    };
    const saturday: Group = {
      id: generateId(), name: 'ماث 1', courseId: course.id, subjectId: 'math', teacherId: teacher.id,
      schedule: [{ days: ['saturday'], startTime: '16:00', endTime: '17:00', room: 'أ' }],
      maxStudents: 20, status: 'open', studentIds: [], createdAt: NOW, updatedAt: NOW,
    };
    const sunday: Group = {
      ...saturday, id: generateId(),
      schedule: [{ days: ['sunday'], startTime: '17:00', endTime: '18:00', room: 'ب' }],
    };
    await dbAdd('teachers', teacher);
    await dbAdd('courses', course);
    await dbAdd('groups', saturday);
    await dbAdd('groups', sunday);
    return { saturday, sunday };
  }

  it('اليوم والميعاد يحددان المجموعة الصحيحة من متشابهتين', async () => {
    const { sunday } = await seedTwoGroupsSameName();
    const report = await importTableIntoDb(
      records([['أحمد محمد', '01012345678', 'ولاء', 'ماث 1 الاحد من 5/6', 'ماث', '']]),
      { actor: admin },
    );
    expect(report.groupsCreated).toBe(0);
    const [enrollment] = await dbGetAll<Enrollment>('enrollments');
    expect(enrollment.groupId).toBe(sunday.id);
  });

  it('من غير جدول يحسم، المجموعة الغامضة توقف التسجيل', async () => {
    await seedTwoGroupsSameName();
    const report = await importTableIntoDb(
      records([['أحمد محمد', '01012345678', 'ولاء', 'ماث 1', 'ماث', '']]),
      { actor: admin },
    );
    expect(report.groupConflicts).toHaveLength(1);
    expect(report.enrollmentsCreated).toBe(0);
  });
});

describe('ترحيل العضوية الشامل', () => {
  const group = (partial: Partial<Group>): Group => ({
    id: 'g1', name: 'مجموعة', courseId: 'c1', teacherId: 't1', schedule: [],
    maxStudents: 2, status: 'open', studentIds: [], createdAt: NOW, updatedAt: NOW, ...partial,
  });
  const enrollment = (partial: Partial<Enrollment>): Enrollment => ({
    id: generateId(), studentId: 's1', groupId: 'g1', status: 'active',
    enrolledAt: NOW, createdAt: NOW, updatedAt: NOW, ...partial,
  });

  it('يدمج التكرارات النشطة ويعيد بناء الكاشين ويفتح full بعد رفع السعة', () => {
    const plan = planRosterMigration(
      {
        groups: [group({ studentIds: ['s1', 's1'], maxStudents: 5, status: 'full' })],
        students: [student({ id: 's1', name: 'أحمد', enrolledGroups: [] })],
        enrollments: [
          enrollment({ id: 'e-old', enrolledAt: '2026-01-01T00:00:00.000Z' }),
          enrollment({ id: 'e-dup', enrolledAt: '2026-02-01T00:00:00.000Z' }),
        ],
      },
      NOW,
    );
    expect(plan.report.duplicatesMerged).toBe(1);
    expect(plan.enrollmentPatches[0]).toMatchObject({ id: 'e-dup', status: 'dropped' });
    expect(plan.groupPatches[0]).toMatchObject({ studentIds: ['s1'], status: 'open' });
    expect(plan.studentPatches[0].enrolledGroups).toEqual(['g1']);
  });

  it('طالب له سجل محذوف فقط وموجود في الكاش لا يختفي — يُتبنّى', () => {
    const plan = planRosterMigration(
      {
        groups: [group({ studentIds: ['s1'] })],
        students: [student({ id: 's1', name: 'أحمد', enrolledGroups: ['g1'] })],
        enrollments: [enrollment({ id: 'e-del', deleted: true })],
      },
      NOW,
    );
    expect(plan.report.adopted).toBe(1);
    expect(plan.enrollmentsToCreate[0].notes).toContain('بلا قسط');
    expect(plan.groupPatches).toEqual([]);
  });

  it('المنسحب يتشال من الكاشين معاً', () => {
    const plan = planRosterMigration(
      {
        groups: [group({ studentIds: ['s1'] })],
        students: [student({ id: 's1', name: 'أحمد', enrolledGroups: ['g1'] })],
        enrollments: [enrollment({ id: 'e1', status: 'dropped' })],
      },
      NOW,
    );
    expect(plan.report.adopted).toBe(0);
    expect(plan.groupPatches[0].studentIds).toEqual([]);
    expect(plan.studentPatches[0].enrolledGroups).toEqual([]);
  });

  it('الترحيل الفعلي: عضوية متبنّاة بلا قسط مخترع', async () => {
    await dbAdd('groups', group({ studentIds: ['s1'] }));
    await dbAdd('students', student({ id: 's1', name: 'أحمد', enrolledGroups: [] }));
    const report = await runRosterMigration();
    expect(report.adopted).toBe(1);
    expect(await dbGetAll('installments')).toHaveLength(0);
    const [created] = await dbGetAll<Enrollment>('enrollments');
    expect(created.notes).toContain('مراجعة مالية');
    const [patchedStudent] = await dbGetAll<Student>('students');
    expect(patchedStudent.enrolledGroups).toEqual(['g1']);
  });

  it('syncGroupStatus يفتح full بعد رفع السعة ويحسب المميز فقط', async () => {
    await dbAdd('groups', group({ studentIds: ['s1', 's1'], maxStudents: 5, status: 'full' }));
    await dbAdd('students', student({ id: 's1', name: 'أحمد' }));
    await dbAdd('enrollments', enrollment({ id: 'e1' }));
    await dbAdd('enrollments', enrollment({ id: 'e2' }));
    await syncGroupStatus('g1');
    const [patched] = await dbGetAll<Group>('groups');
    expect(patched.status).toBe('open');
    expect(patched.studentIds).toEqual(['s1']);
  });
});
