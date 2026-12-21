import { readAll, readById } from '../../data/readers';
import { dbPut } from '../../data/records';
import { writeTransaction } from '../../data/transactions';
import { fold } from '../../domain/imports/normalization';
import type { ImportActor } from '../../domain/imports/types';
import type { Counter, Course, Enrollment, Group, Student, Teacher } from '../../domain/models';
import type { ImportBatchJournal } from '../../domain/models/finance';
import { generateId } from '../../lib/ids';
import { can, type Action, type Entity } from '../../lib/permissions';
import { unenrollStudent } from '../enrollmentService';

/**
 * بنية الاستيراد المشتركة: بصمة ملف، دفتر دفعة (batch journal) قابل
 * للتراجع والاستئناف، فحص صلاحيات لكل كيان، ومطابقة مجموعات بالجدول/الكورس.
 *
 * الذرية: الكيانات (مدرسين/كورسات/مجموعات/طلاب) بتتكتب في معاملة
 * IndexedDB واحدة مع دفتر الدفعة؛ التسجيلات بعدها كل واحدة في معاملتها
 * المالية (enrollStudent) لأنها بتعمل أقساط. أي فشل في النص بيخلي الدفعة
 * «partial» في الدفتر: إعادة نفس الملف بتكمّل من غير تكرار (idempotent)،
 * و`rollbackImportBatch` بترجع باللي اتعمل.
 */

/** دفتر الدفعة — النوع المعتمد في domain/models/finance */
export type ImportJournal = ImportBatchJournal;

const journalId = (batchId: string) => `import-batch:${batchId}`;
const fingerprintId = (fingerprint: string) => `import-fingerprint:${fingerprint}`;

/** بصمة ثابتة لمحتوى الاستيراد + خياراته المؤثرة (FNV-1a على JSON مقنّن). */
export function importFingerprint(source: string, payload: unknown): string {
  const text = `${source}:${JSON.stringify(payload)}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `fp-${(hash >>> 0).toString(16).padStart(8, '0')}-${text.length}`;
}

export async function findAppliedBatch(fingerprint: string): Promise<ImportJournal | null> {
  const marker = await readById<Counter & { batchId?: string }>('counters', fingerprintId(fingerprint));
  if (!marker?.batchId) return null;
  const journal = await readById<ImportJournal & Counter>('counters', journalId(marker.batchId));
  return journal && journal.status !== 'rolled-back' ? { ...journal, id: marker.batchId } : null;
}

export async function writeJournal(journal: ImportJournal): Promise<void> {
  const row = { ...journal, id: journalId(journal.id), value: 1 } as unknown as Counter;
  await dbPut('counters', row);
  await dbPut('counters', {
    id: fingerprintId(journal.fingerprint),
    value: 1,
    batchId: journal.id,
    updatedAt: journal.updatedAt,
  } as unknown as Counter);
}

export function newJournal(
  source: 'sheet' | 'table',
  fingerprint: string,
  actor?: ImportActor | null,
): ImportJournal {
  const now = new Date().toISOString();
  return {
    id: generateId(),
    kind: 'import-batch',
    fingerprint,
    source,
    status: 'applying',
    actorId: actor?.id,
    created: { teachers: [], courses: [], groups: [], students: [] },
    patched: { teachers: [], courses: [], groups: [] },
    enrollmentIds: [],
    createdAt: now,
    updatedAt: now,
  };
}

export interface EntityWrites {
  teachers: Teacher[];
  courses: Course[];
  groups: Group[];
  students: Student[];
}

/**
 * كتابة كل كيانات الاستيراد + دفتر الدفعة في معاملة IndexedDB واحدة:
 * يا كلها تتسجل يا ولا حاجة. (التسجيلات والأقساط بعدها في معاملاتها
 * المالية، والدفتر بيخليها قابلة للاستئناف والتراجع.)
 */
export async function writeEntitiesAtomically(writes: EntityWrites, journal: ImportJournal): Promise<void> {
  await writeTransaction(['teachers', 'courses', 'groups', 'students', 'counters'], async tx => {
    for (const row of writes.teachers) await tx.objectStore('teachers').put(row);
    for (const row of writes.courses) await tx.objectStore('courses').put(row);
    for (const row of writes.groups) await tx.objectStore('groups').put(row);
    for (const row of writes.students) await tx.objectStore('students').put(row);
    await tx.objectStore('counters').put({ ...journal, id: journalId(journal.id), value: 1 } as never);
    await tx.objectStore('counters').put({
      id: fingerprintId(journal.fingerprint),
      value: 1,
      batchId: journal.id,
      updatedAt: journal.updatedAt,
    } as never);
  });
}

// ==================== الصلاحيات ====================

export interface PermissionNeed {
  entity: Entity;
  action: Action;
  label: string;
}

/**
 * فحص صلاحية كل كيان هيتنشئ/يتعدّل قبل أي كتابة.
 * المنفّذ (actor) إلزامي: غيابه بيمنع التنفيذ والتراجع، فمفيش مسار
 * استيراد من غير مستخدم مسؤول تتفحص صلاحياته وتتسجل في الدفتر.
 */
export function missingImportPermissions(
  actor: ImportActor | null | undefined,
  needs: readonly PermissionNeed[],
): string[] {
  if (!actor) return ['تسجيل الدخول كمستخدم مخوّل — منفّذ الاستيراد إلزامي'];
  if (actor.mustChangePassword) return ['يجب تغيير كلمة المرور أولاً'];
  const missing = new Map<string, string>();
  for (const need of needs) {
    if (!can(actor.role, need.entity, need.action)) {
      missing.set(`${need.entity}:${need.action}`, need.label);
    }
  }
  return [...missing.values()];
}

export function assertImportPermissions(
  actor: ImportActor | null | undefined,
  needs: readonly PermissionNeed[],
): void {
  const missing = missingImportPermissions(actor, needs);
  if (missing.length > 0) {
    throw new Error(`ليس لديك صلاحية لاستيراد هذا الملف — ينقصك: ${missing.join('، ')}. لم يتم حفظ أي تغيير.`);
  }
}

// ==================== مطابقة المجموعات ====================

export interface GroupMatchRequest {
  teacherId: string;
  name: string;
  courseId: string;
  days: string[];
  startTime?: string;
  endTime?: string;
  room?: string;
}

export type GroupResolution =
  | { kind: 'existing'; group: Group }
  | { kind: 'create' }
  | { kind: 'ambiguous'; candidates: Group[] };

const scheduleOf = (group: Group) => group.schedule?.[0];

const DAY_WORDS = new Set([
  'السبت', 'الاحد', 'الأحد', 'الاثنين', 'الإثنين', 'الاتنين', 'الثلاثاء', 'الثلاث', 'التلات',
  'الاربعاء', 'الأربعاء', 'الاربعا', 'الخميس', 'الجمعة', 'الجمعه', 'من', 'و',
]);

/**
 * اسم المجموعة الأساسي من غير اليوم/الميعاد اللي الشيتات بتكتبه جواه
 * («ماث 1 الاحد من 5/6» ← «ماث 1») — الجدول بيتقارن لوحده بعد كده.
 */
export function coreGroupName(name: string): string {
  return fold(name)
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\d+\s*[/\\]\s*\d+/g, ' ')
    .split(' ')
    .filter(word => word && !DAY_WORDS.has(word))
    .join(' ');
}

/**
 * مطابقة مجموعة موجودة بالاسم + المدرس + الكورس + الجدول (أيام/ميعاد/قاعة)،
 * مش بالاسم لوحده. لو فضل أكتر من مرشح بعد كل الفلاتر = غموض بيوقف
 * تسجيلات المجموعة دي لمراجعة بشرية بدل اختيار أول واحدة.
 */
export function resolveExistingGroup(
  request: GroupMatchRequest,
  existing: readonly Group[],
): GroupResolution {
  const sameNameTeacher = existing.filter(
    g => !g.deleted && g.teacherId === request.teacherId && coreGroupName(g.name) === coreGroupName(request.name),
  );
  if (sameNameTeacher.length === 0) return { kind: 'create' };

  let candidates = sameNameTeacher;
  const narrow = (predicate: (g: Group) => boolean) => {
    const filtered = candidates.filter(predicate);
    if (filtered.length > 0) candidates = filtered;
    return filtered.length > 0;
  };

  // الكورس: لو ولا واحدة بنفس الكورس، دي مجموعة مختلفة فعلاً → إنشاء جديد
  if (!narrow(g => g.courseId === request.courseId)) return { kind: 'create' };
  // الأيام
  if (request.days.length > 0) {
    const wanted = [...request.days].sort().join(',');
    const matched = narrow(g => [...(scheduleOf(g)?.days || [])].sort().join(',') === wanted);
    if (!matched && candidates.some(g => (scheduleOf(g)?.days || []).length > 0)) {
      return { kind: 'create' };
    }
  }
  // الميعاد
  if (request.startTime) {
    const matched = narrow(
      g => scheduleOf(g)?.startTime === request.startTime && (!request.endTime || scheduleOf(g)?.endTime === request.endTime),
    );
    if (!matched && candidates.some(g => scheduleOf(g)?.startTime)) return { kind: 'create' };
  }
  // القاعة
  if (request.room) {
    const matched = narrow(g => fold(scheduleOf(g)?.room || '') === fold(request.room || ''));
    if (!matched && candidates.some(g => scheduleOf(g)?.room)) return { kind: 'create' };
  }

  if (candidates.length === 1) return { kind: 'existing', group: candidates[0] };
  return { kind: 'ambiguous', candidates };
}

// ==================== إحياء المنسحب ====================

/**
 * هل التسجيل ده إحياء لعضوية منتهية؟ طالب منتهي/موقوف، أو له تسجيل
 * سابق منسحب/محّول/مكتمل في نفس المجموعة من غير تسجيل نشط.
 * إعادة ملف قديم ما تحييش حد من دول من غير تأكيد صريح.
 */
export function isRevival(
  student: Pick<Student, 'id' | 'status'>,
  groupId: string,
  enrollments: readonly Enrollment[],
): boolean {
  if (student.status === 'ended' || student.status === 'suspended') return true;
  const pair = enrollments.filter(e => !e.deleted && e.studentId === student.id && e.groupId === groupId);
  if (pair.some(e => e.status === 'active')) return false;
  return pair.length > 0;
}

// ==================== التراجع عن دفعة ====================

export interface RollbackReport {
  enrollmentsDetached: number;
  studentsRemoved: number;
  groupsRemoved: number;
  coursesRemoved: number;
  teachersRemoved: number;
  restored: number;
  skipped: string[];
}

/**
 * تراجع عن دفعة استيراد: فصل التسجيلات اللي عملتها (بيقفل أقساطها غير
 * المدفوعة بنفس سياسة الخروج)، حذف الكيانات اللي أنشأتها لو مفيش حاجة
 * تانية مربوطة بيها، واسترجاع النسخ الأصلية للكيانات المعدّلة.
 */
export async function rollbackImportBatch(
  batchId: string,
  actor?: ImportActor | null,
): Promise<RollbackReport> {
  if (!actor) {
    throw new Error('منفّذ التراجع إلزامي — سجّل الدخول كمستخدم مخوّل أولاً');
  }
  if (actor.role !== 'admin' && !can(actor.role, 'settings', 'edit')) {
    throw new Error('ليس لديك صلاحية للتراجع عن دفعة استيراد');
  }
  const journal = await readById<ImportJournal & Counter>('counters', journalId(batchId));
  if (!journal || journal.kind !== 'import-batch') throw new Error('دفعة الاستيراد غير موجودة');
  if (journal.status === 'rolled-back') throw new Error('تم التراجع عن هذه الدفعة بالفعل');

  const report: RollbackReport = {
    enrollmentsDetached: 0,
    studentsRemoved: 0,
    groupsRemoved: 0,
    coursesRemoved: 0,
    teachersRemoved: 0,
    restored: 0,
    skipped: [],
  };
  const now = new Date().toISOString();

  const enrollments = await readAll<Enrollment>('enrollments');
  const byId = new Map(enrollments.map(e => [e.id, e]));
  for (const enrollmentId of journal.enrollmentIds) {
    const enrollment = byId.get(enrollmentId);
    if (!enrollment || enrollment.status !== 'active') continue;
    const result = await unenrollStudent(enrollment.studentId, enrollment.groupId, 'تراجع عن دفعة استيراد');
    if (result.success) report.enrollmentsDetached++;
    else report.skipped.push(`تسجيل ${enrollmentId}: ${result.error || 'تعذّر الفصل'}`);
  }

  const [students, groups, courses, teachers, freshEnrollments] = await Promise.all([
    readAll<Student>('students'),
    readAll<Group>('groups'),
    readAll<Course>('courses'),
    readAll<Teacher>('teachers'),
    readAll<Enrollment>('enrollments'),
  ]);
  const activeEnrollments = freshEnrollments.filter(e => e.status === 'active');
  const createdGroups = new Set(journal.created.groups);
  const createdCourses = new Set(journal.created.courses);
  const createdTeachers = new Set(journal.created.teachers);

  const removableStudents = journal.created.students.filter(id => {
    const student = students.find(s => s.id === id);
    if (!student) return false;
    if (activeEnrollments.some(e => e.studentId === id)) {
      report.skipped.push(`طالب ${student.name}: له تسجيلات نشطة خارج الدفعة`);
      return false;
    }
    return true;
  });
  const removableGroups = journal.created.groups.filter(id => {
    const group = groups.find(g => g.id === id);
    if (!group) return false;
    if (activeEnrollments.some(e => e.groupId === id)) {
      report.skipped.push(`مجموعة ${group.name}: فيها أعضاء نشطون خارج الدفعة`);
      return false;
    }
    return true;
  });
  const removableGroupSet = new Set(removableGroups);
  const removableCourses = journal.created.courses.filter(id => {
    const course = courses.find(c => c.id === id);
    if (!course) return false;
    const blockers = groups.filter(
      g => g.courseId === id && !(createdGroups.has(g.id) && removableGroupSet.has(g.id)),
    );
    if (blockers.length > 0) {
      report.skipped.push(`كورس ${course.name}: مربوط بمجموعات خارج الدفعة`);
      return false;
    }
    return true;
  });
  const removableTeachers = journal.created.teachers.filter(id => {
    const teacher = teachers.find(t => t.id === id);
    if (!teacher) return false;
    const blockers = groups.filter(
      g => g.teacherId === id && !(createdGroups.has(g.id) && removableGroupSet.has(g.id)),
    );
    if (blockers.length > 0) {
      report.skipped.push(`مدرس ${teacher.name}: مربوط بمجموعات خارج الدفعة`);
      return false;
    }
    return true;
  });
  void createdCourses;
  void createdTeachers;

  await writeTransaction(['students', 'groups', 'courses', 'teachers'], async tx => {
    const tombstone = async (store: 'students' | 'groups' | 'courses' | 'teachers', id: string) => {
      const row = await tx.objectStore(store).get(id);
      if (row && !row.deleted) {
        await tx.objectStore(store).put({ ...row, deleted: true, deletedAt: now, updatedAt: now } as never);
        return true;
      }
      return false;
    };
    for (const id of removableStudents) if (await tombstone('students', id)) report.studentsRemoved++;
    for (const id of removableGroups) if (await tombstone('groups', id)) report.groupsRemoved++;
    for (const id of removableCourses) if (await tombstone('courses', id)) report.coursesRemoved++;
    for (const id of removableTeachers) if (await tombstone('teachers', id)) report.teachersRemoved++;
    for (const row of journal.patched.teachers) { await tx.objectStore('teachers').put(row); report.restored++; }
    for (const row of journal.patched.courses) { await tx.objectStore('courses').put(row); report.restored++; }
    for (const row of journal.patched.groups) { await tx.objectStore('groups').put(row); report.restored++; }
  });

  journal.status = 'rolled-back';
  journal.updatedAt = now;
  await writeJournal({ ...journal, id: batchId });
  return report;
}
