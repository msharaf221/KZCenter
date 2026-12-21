import { readAll } from '../../data/readers';
import { incomingIdentityKey, namesCompatible, resolveStudentIdentity } from '../../domain/imports/identity';
import { fold, guessGender, identityPhone, normalize, normalizePhone } from '../../domain/imports/normalization';
import { DEFAULT_TABLE_IMPORT_OPTIONS } from '../../domain/imports/options';
import type {
  ImportPreview,
  TableImportOptions,
  TableImportReport,
  TableRecord,
} from '../../domain/imports/types';
import type { Course, Enrollment, Group, ScheduleItem, Student, Teacher } from '../../domain/models';
import { generateId } from '../../lib/ids';
import type { Subject, SubjectId } from '../../domain/subject';
import { getSubject, subjectPrice, SUBJECTS } from '../../lib/subjects';
import { enrollStudent } from '../enrollmentService';
import { syncGroupStatus } from '../groupService';
import {
  assertImportPermissions,
  findAppliedBatch,
  importFingerprint,
  isRevival,
  missingImportPermissions,
  newJournal,
  resolveExistingGroup,
  writeEntitiesAtomically,
  writeJournal,
  type EntityWrites,
  type PermissionNeed,
} from './shared';

/** اسم مجموعة متولّد لما الداتا مفيهاش عمود مجموعة */
export function buildGroupName(record: TableRecord, subject: Subject | null): string {
  const parts = [
    subject?.name || record.courseName || 'مجموعة',
    record.teacherName,
    [record.dayLabels.join(' و '), record.timeLabel].filter(Boolean).join(' '),
  ].filter(Boolean);
  return parts.join(' - ');
}

interface EnrollmentTask {
  student: Student;
  group: Group;
  priceOverride?: number;
  subjectId?: SubjectId;
}

interface TablePlan {
  fingerprint: string;
  alreadyImported: boolean;
  writes: EntityWrites;
  patchedOriginals: { teachers: Teacher[]; courses: Course[]; groups: Group[] };
  createdIds: { teachers: string[]; courses: string[]; groups: string[]; students: string[] };
  tasks: EnrollmentTask[];
  needs: PermissionNeed[];
  preview: ImportPreview;
  report: Omit<TableImportReport, 'batchId' | 'fingerprint' | 'alreadyImported' | 'enrollmentsCreated'>;
}

async function buildTablePlan(records: TableRecord[], opts: TableImportOptions): Promise<TablePlan> {
  const now = new Date().toISOString();
  const fingerprint = importFingerprint('table', {
    records: records.map(r => [
      r.studentName,
      normalizePhone(r.studentPhone),
      normalizePhone(r.parentPhone),
      r.teacherName || '',
      r.groupName || '',
      r.courseName || '',
      r.subject?.id || '',
      r.price ?? '',
      r.days.join(','),
      r.startTime || '',
      r.room || '',
    ]),
    opts: {
      useSubjectPrices: opts.useSubjectPrices,
      subjectPrices: opts.subjectPrices || null,
      fallbackPrice: opts.fallbackPrice,
      maxStudents: opts.maxStudents,
      rowPriceAsOverride: opts.rowPriceAsOverride,
      confirmRevive: !!opts.confirmRevive,
    },
  });
  const alreadyImported = !!(await findAppliedBatch(fingerprint));

  const [existingTeachers, existingCourses, existingGroups, existingStudents, existingEnrollments] =
    await Promise.all([
      readAll<Teacher>('teachers'),
      readAll<Course>('courses'),
      readAll<Group>('groups'),
      readAll<Student>('students'),
      readAll<Enrollment>('enrollments'),
    ]);

  const report: TablePlan['report'] = {
    teachersCreated: 0,
    teachersExisting: 0,
    coursesCreated: 0,
    coursesExisting: 0,
    groupsCreated: 0,
    groupsExisting: 0,
    studentsCreated: 0,
    studentsExisting: 0,
    studentsMatchedByPhone: 0,
    ambiguousStudents: [],
    revivalSkipped: [],
    groupConflicts: [],
    enrollmentsSkipped: 0,
    priceOverrides: 0,
    rowsWithoutSubject: 0,
    subjectsUsed: [],
    errors: [],
  };
  const writes: EntityWrites = { teachers: [], courses: [], groups: [], students: [] };
  const patchedOriginals: TablePlan['patchedOriginals'] = { teachers: [], courses: [], groups: [] };
  const createdIds: TablePlan['createdIds'] = { teachers: [], courses: [], groups: [], students: [] };
  const needs: PermissionNeed[] = [];
  const need = (entity: PermissionNeed['entity'], action: PermissionNeed['action'], label: string) =>
    needs.push({ entity, action, label });

  // ---------- 1) المدرسين (اسم+رقم، الغامض يقف) ----------
  const teacherKeyOf = (r: TableRecord) =>
    `${fold(r.teacherName || 'غير محدد')}::${identityPhone(r.teacherPhone)}`;
  const resolvedTeacher = new Map<string, Teacher>();
  const teacherPool: Teacher[] = [...existingTeachers];
  const teacherSubjects = new Map<string, Set<SubjectId>>();

  const teacherRows = new Map<string, TableRecord>();
  for (const r of records) {
    const key = teacherKeyOf(r);
    if (!teacherRows.has(key)) teacherRows.set(key, r);
  }

  for (const [key, record] of teacherRows) {
    const name = normalize(record.teacherName) || 'غير محدد';
    const rawPhone = normalize(record.teacherPhone);
    const phone = identityPhone(record.teacherPhone);
    if (rawPhone && !normalizePhone(record.teacherPhone)) {
      report.errors.push(`صف ${record.rowNumber}: تليفون المدرس «${rawPhone}» مش رقم موبايل صالح — اتسجل من غير رقم`);
    }
    const byName = teacherPool.filter(t => fold(t.name) === fold(name));
    const byPhone = phone ? teacherPool.filter(t => identityPhone(t.phone) === phone) : [];
    const compatible = byName.filter(t => !phone || !identityPhone(t.phone) || identityPhone(t.phone) === phone);

    if (compatible.length === 1 && byPhone.every(t => t.id === compatible[0].id)) {
      resolvedTeacher.set(key, compatible[0]);
      if (!createdIds.teachers.includes(compatible[0].id)) report.teachersExisting++;
      continue;
    }
    if (compatible.length > 1 || (byPhone.length > 0 && byName.length > 0) || (byName.length > 0 && compatible.length === 0)) {
      report.errors.push(
        `المدرس «${name}» (صف ${record.rowNumber}): هوية غامضة بين موجودين — صفوفه اتوقفت لمراجعة يدوية`,
      );
      continue;
    }
    if (byPhone.length > 0 && !namesCompatible(name, byPhone[0].name)) {
      // الرقم لمدرس تاني والاسم مختلف: ما ندمجش، ننشئ جديد بالاسم
      report.errors.push(`المدرس «${name}»: رقمه مطابق لمدرس «${byPhone[0].name}» — اتسجل كمدرس جديد، راجع الرقم`);
    }
    const teacher: Teacher = {
      id: generateId(),
      name,
      specialization: record.subject?.name || 'غير محدد',
      subjectIds: record.subject ? [record.subject.id] : [],
      phone,
      salary: 0,
      status: 'active',
      notes: phone ? 'مضاف من استيراد داتا' : 'مضاف من استيراد داتا (التليفون ناقص — يحتاج إكمال)',
      createdAt: now,
      updatedAt: now,
    };
    writes.teachers.push(teacher);
    createdIds.teachers.push(teacher.id);
    teacherPool.push(teacher);
    resolvedTeacher.set(key, teacher);
    report.teachersCreated++;
    need('teachers', 'create', 'إنشاء مدرسين');
  }

  // ---------- 2) الكورسات ----------
  const coursesByName = new Map<string, Course[]>();
  for (const c of existingCourses) {
    const key = fold(c.name);
    coursesByName.set(key, [...(coursesByName.get(key) || []), c]);
  }
  const courseByName = new Map(
    [...coursesByName.entries()].filter(([, list]) => list.length === 1).map(([key, list]) => [key, list[0]]),
  );
  const courseBySubject = new Map<SubjectId, Course>();
  for (const c of existingCourses) {
    if (c.subjectId && !courseBySubject.has(c.subjectId)) courseBySubject.set(c.subjectId, c);
  }
  const courseById = new Map(existingCourses.map(c => [c.id, c]));
  const resolvedCourse = new Map<string, Course>();
  const courseKeyOf = (r: TableRecord): string =>
    r.courseName ? `name:${fold(r.courseName)}` : r.subject ? `subject:${r.subject.id}` : 'name:عام';
  const priceOfSubject = (id: SubjectId): number => subjectPrice(id, opts.subjectPrices);

  for (const record of records) {
    const key = courseKeyOf(record);
    if (resolvedCourse.has(key)) continue;
    const subject = record.subject;
    const price =
      subject && opts.useSubjectPrices ? priceOfSubject(subject.id) : Math.max(0, record.price ?? opts.fallbackPrice);
    if (record.courseName && (coursesByName.get(fold(record.courseName))?.length || 0) > 1) {
      report.errors.push(
        `الكورس «${record.courseName}» موجود أكتر من مرة — صفوفه اتوقفت لمراجعة يدوية`,
      );
      continue;
    }
    const existing = record.courseName
      ? courseByName.get(fold(record.courseName))
      : subject
        ? courseBySubject.get(subject.id)
        : undefined;

    if (existing) {
      const patch: Partial<Course> = {};
      if (subject && !existing.subjectId) patch.subjectId = subject.id;
      if (subject && opts.useSubjectPrices && !existing.price) patch.price = price;
      if (Object.keys(patch).length > 0) {
        const updated = { ...existing, ...patch, updatedAt: now };
        writes.courses.push(updated);
        patchedOriginals.courses.push(existing);
        courseById.set(updated.id, updated);
        courseByName.set(fold(updated.name), updated);
        if (updated.subjectId) courseBySubject.set(updated.subjectId, updated);
        resolvedCourse.set(key, updated);
        need('courses', 'edit', 'تعديل كورسات');
        if (patch.price !== undefined && patch.price > 0) need('courses', 'money', 'تحديد أسعار كورسات');
      } else {
        resolvedCourse.set(key, existing);
      }
      report.coursesExisting++;
      continue;
    }

    const course: Course = {
      id: generateId(),
      name: normalize(record.courseName) || subject?.name || 'كورس عام',
      category: subject?.category || 'أخرى',
      description: subject?.description || 'كورس مُنشأ تلقائياً من استيراد داتا',
      subjectId: subject?.id,
      price,
      durationMonths: 1,
      icon: subject?.icon || '📘',
      color: subject?.color || '#6366f1',
      levels: [],
      createdAt: now,
      updatedAt: now,
    };
    writes.courses.push(course);
    createdIds.courses.push(course.id);
    courseById.set(course.id, course);
    courseByName.set(fold(course.name), course);
    if (subject) courseBySubject.set(subject.id, course);
    resolvedCourse.set(key, course);
    report.coursesCreated++;
    need('courses', 'create', 'إنشاء كورسات');
    if (course.price > 0) need('courses', 'money', 'تحديد أسعار كورسات');
  }

  // ---------- 3) المجموعات (اسم+مدرس+كورس+جدول+قاعة) ----------
  const groupKeyOf = (r: TableRecord): string => {
    const name = r.groupName ? fold(r.groupName) : fold(buildGroupName(r, r.subject));
    return [
      teacherKeyOf(r),
      name,
      courseKeyOf(r),
      [...r.days].sort().join(','),
      r.startTime || '',
      r.endTime || '',
      fold(r.room || ''),
    ].join('::');
  };
  const resolvedGroup = new Map<string, Group>();
  const groupSubject = new Map<string, SubjectId>();
  const groupPool: Group[] = [...existingGroups];

  for (const record of records) {
    const key = groupKeyOf(record);
    if (resolvedGroup.has(key)) continue;
    const teacher = resolvedTeacher.get(teacherKeyOf(record));
    if (!teacher) continue; // اتسجلت في أخطاء المدرس
    const course = resolvedCourse.get(courseKeyOf(record));
    if (!course) {
      report.errors.push(`صف ${record.rowNumber}: كورس غير معروف`);
      continue;
    }
    const subjectId = record.subject?.id ?? course.subjectId;
    const name = normalize(record.groupName) || buildGroupName(record, record.subject);

    const resolution = resolveExistingGroup(
      {
        teacherId: teacher.id,
        name,
        courseId: course.id,
        days: record.days,
        startTime: record.startTime,
        endTime: record.endTime,
        room: record.room,
      },
      groupPool,
    );
    if (resolution.kind === 'ambiguous') {
      const label = `${teacher.name} — ${name}`;
      if (!report.groupConflicts.includes(label)) report.groupConflicts.push(label);
      report.errors.push(
        `المجموعة «${label}» (صف ${record.rowNumber}) مطابقة لـ ${resolution.candidates.length} مجموعات موجودة — تسجيلاتها اتوقفت لمراجعة يدوية`,
      );
      continue;
    }
    if (resolution.kind === 'existing') {
      let group = resolution.group;
      const isPlanned = createdIds.groups.includes(group.id);
      if (subjectId && !group.subjectId) {
        const updated = { ...group, subjectId, updatedAt: now };
        if (isPlanned) {
          const index = writes.groups.findIndex(row => row.id === group.id);
          if (index >= 0) writes.groups[index] = updated;
        } else {
          writes.groups.push(updated);
          patchedOriginals.groups.push(group);
          need('groups', 'edit', 'تعديل مجموعات');
        }
        group = updated;
        const poolIndex = groupPool.findIndex(row => row.id === group.id);
        if (poolIndex >= 0) groupPool[poolIndex] = group;
      }
      resolvedGroup.set(key, group);
      if (subjectId) groupSubject.set(group.id, subjectId);
      if (!isPlanned) report.groupsExisting++;
      continue;
    }

    const schedule: ScheduleItem[] = [
      { days: record.days, startTime: record.startTime || '', endTime: record.endTime || '', room: record.room || '' },
    ];
    const group: Group = {
      id: generateId(),
      name,
      courseId: course.id,
      subjectId,
      teacherId: teacher.id,
      schedule,
      maxStudents: Math.max(1, record.maxStudents ?? opts.maxStudents),
      status: 'open',
      studentIds: [],
      createdAt: now,
      updatedAt: now,
    };
    writes.groups.push(group);
    createdIds.groups.push(group.id);
    groupPool.push(group);
    resolvedGroup.set(key, group);
    if (subjectId) groupSubject.set(group.id, subjectId);
    report.groupsCreated++;
    need('groups', 'create', 'إنشاء مجموعات');
  }

  for (const record of records) {
    const teacher = resolvedTeacher.get(teacherKeyOf(record));
    const group = resolvedGroup.get(groupKeyOf(record));
    if (!teacher || !group) continue;
    const subjectId = groupSubject.get(group.id);
    if (!subjectId) continue;
    const set = teacherSubjects.get(teacher.id) || new Set<SubjectId>();
    set.add(subjectId);
    teacherSubjects.set(teacher.id, set);
  }

  // ---------- 4) الطلاب (هوية اسم+رقم؛ رقم ولي الأمر لوحده ما يدمجش إخوة) ----------
  const studentPool: Student[] = [...existingStudents];
  const resolvedStudent = new Map<string, Student>();
  const studentKeyOf = (r: TableRecord): string =>
    incomingIdentityKey({ name: r.studentName, studentPhone: r.studentPhone, parentPhone: r.parentPhone });

  for (const record of records) {
    const key = studentKeyOf(record);
    if (resolvedStudent.has(key)) continue;
    for (const [label, raw] of [
      ['تليفون الطالب', record.studentPhone],
      ['تليفون ولي الأمر', record.parentPhone],
    ] as const) {
      if (raw && normalize(raw) && !normalizePhone(raw)) {
        report.errors.push(`صف ${record.rowNumber}: ${label} «${normalize(raw)}» مش رقم موبايل صالح — اتسجل من غيره`);
      }
    }
    const resolution = resolveStudentIdentity(
      { name: record.studentName, studentPhone: record.studentPhone, parentPhone: record.parentPhone },
      studentPool,
    );
    if (resolution.kind === 'ambiguous') {
      if (!report.ambiguousStudents.includes(record.studentName)) {
        report.ambiguousStudents.push(record.studentName);
      }
      report.errors.push(
        `«${record.studentName}» (صف ${record.rowNumber}): هوية غامضة (${resolution.reason}) — اتوقف لمراجعة يدوية وماتسجلش`,
      );
      continue;
    }
    if (resolution.kind === 'matched') {
      resolvedStudent.set(key, resolution.student);
      if (!createdIds.students.includes(resolution.student.id)) report.studentsExisting++;
      if (resolution.by === 'name+phone') report.studentsMatchedByPhone++;
      continue;
    }

    const phone = identityPhone(record.studentPhone);
    const parentPhone = identityPhone(record.parentPhone);
    const validAge =
      record.age !== undefined && Number.isInteger(record.age) && record.age >= 3 && record.age <= 18
        ? record.age
        : 0;
    const flags: string[] = [];
    if (!validAge) flags.push('العمر غير معروف');
    if (!record.gender) flags.push('النوع مُخمّن من الاسم — يحتاج تأكيد');
    if (!phone && !parentPhone) flags.push('التليفون ناقص — يحتاج إكمال');
    const baseNotes = record.notes || 'مضاف من استيراد داتا';
    const student: Student = {
      id: generateId(),
      name: record.studentName,
      age: validAge,
      gender: record.gender || guessGender(record.studentName),
      phone: phone || undefined,
      parentPhone,
      notes: flags.length > 0 ? `${baseNotes} (${flags.join(' · ')})` : baseNotes,
      status: 'active',
      totalPaid: 0,
      enrolledGroups: [],
      createdAt: now,
      updatedAt: now,
    };
    writes.students.push(student);
    createdIds.students.push(student.id);
    studentPool.push(student);
    resolvedStudent.set(key, student);
    report.studentsCreated++;
    need('students', 'create', 'إنشاء طلاب');
  }

  // ---------- 5) مهام التسجيل ----------
  const tasks: EnrollmentTask[] = [];
  const subjectStudentCount = new Map<SubjectId, Set<string>>();
  const subjectGroupCount = new Map<SubjectId, Set<string>>();
  const activeByGroup = new Map<string, Set<string>>();
  for (const e of existingEnrollments) {
    if (e.status !== 'active') continue;
    const set = activeByGroup.get(e.groupId) || new Set<string>();
    set.add(e.studentId);
    activeByGroup.set(e.groupId, set);
  }
  const plannedPairs = new Set<string>();

  for (const record of records) {
    const student = resolvedStudent.get(studentKeyOf(record));
    const group = resolvedGroup.get(groupKeyOf(record));
    if (!student || !group) {
      report.enrollmentsSkipped++;
      continue;
    }
    const pairKey = JSON.stringify([student.id, group.id]);
    if (plannedPairs.has(pairKey)) continue;
    plannedPairs.add(pairKey);

    const subjectId = groupSubject.get(group.id);
    if (subjectId) {
      const students = subjectStudentCount.get(subjectId) || new Set<string>();
      students.add(student.id);
      subjectStudentCount.set(subjectId, students);
      const groups = subjectGroupCount.get(subjectId) || new Set<string>();
      groups.add(group.id);
      subjectGroupCount.set(subjectId, groups);
    } else {
      report.rowsWithoutSubject++;
    }

    if (activeByGroup.get(group.id)?.has(student.id)) {
      report.enrollmentsSkipped++;
      continue;
    }
    if (group.status === 'ended') {
      report.errors.push(`${record.studentName} ← ${group.name}: المجموعة منتهية`);
      report.enrollmentsSkipped++;
      continue;
    }
    if (!opts.confirmRevive && isRevival(student, group.id, existingEnrollments)) {
      const label = `${student.name} ← ${group.name}`;
      if (!report.revivalSkipped.includes(label)) report.revivalSkipped.push(label);
      report.errors.push(`«${label}» (صف ${record.rowNumber}): الطالب منسحب/منتهي — إعادة التسجيل محتاجة تأكيد صريح`);
      report.enrollmentsSkipped++;
      continue;
    }
    const members = activeByGroup.get(group.id) || new Set<string>();
    if (members.size >= group.maxStudents) {
      report.errors.push(`${record.studentName} ← ${group.name}: المجموعة مكتملة`);
      report.enrollmentsSkipped++;
      continue;
    }

    const course = courseById.get(group.courseId);
    const coursePrice = course?.price ?? 0;
    const needsOverride =
      opts.rowPriceAsOverride &&
      record.price !== undefined &&
      record.price >= 0 &&
      Math.abs(record.price - coursePrice) > 0.009;
    if (needsOverride) {
      report.priceOverrides++;
      need('courses', 'money', 'تحديد أسعار خاصة للتسجيلات');
    }
    members.add(student.id);
    activeByGroup.set(group.id, members);
    tasks.push({ student, group, priceOverride: needsOverride ? record.price : undefined, subjectId });
  }
  if (tasks.length > 0) need('groups', 'enroll', 'تسجيل طلاب في مجموعات');

  // ---------- 6) مواد المدرسين ----------
  for (const [teacherId, subjects] of teacherSubjects) {
    const plannedIndex = writes.teachers.findIndex(t => t.id === teacherId);
    const teacher =
      plannedIndex >= 0 ? writes.teachers[plannedIndex] : existingTeachers.find(t => t.id === teacherId);
    if (!teacher) continue;
    const merged = [...new Set([...(teacher.subjectIds || []), ...subjects])];
    if (merged.length === (teacher.subjectIds || []).length) continue;
    const names = merged
      .map(id => getSubject(id)?.name)
      .filter(Boolean)
      .join(' · ');
    const patched: Teacher = {
      ...teacher,
      subjectIds: merged,
      specialization:
        teacher.specialization && teacher.specialization !== 'غير محدد' ? teacher.specialization : names,
      updatedAt: now,
    };
    if (plannedIndex >= 0) {
      writes.teachers[plannedIndex] = patched;
    } else {
      writes.teachers.push(patched);
      patchedOriginals.teachers.push(teacher);
      need('teachers', 'edit', 'تعديل مدرسين');
    }
  }

  report.subjectsUsed = SUBJECTS.filter(s => subjectGroupCount.has(s.id)).map(s => ({
    id: s.id,
    name: s.name,
    price: priceOfSubject(s.id),
    groups: subjectGroupCount.get(s.id)?.size || 0,
    students: subjectStudentCount.get(s.id)?.size || 0,
  }));

  const preview: ImportPreview = {
    fingerprint,
    alreadyImported,
    teachersToCreate: writes.teachers.filter(t => createdIds.teachers.includes(t.id)).map(t => t.name),
    coursesToCreate: writes.courses.filter(c => createdIds.courses.includes(c.id)).map(c => c.name),
    groupsToCreate: writes.groups.filter(g => createdIds.groups.includes(g.id)).map(g => g.name),
    studentsToCreate: writes.students.map(s => s.name),
    studentsExisting: report.studentsExisting,
    ambiguousStudents: report.ambiguousStudents,
    revivalSkipped: report.revivalSkipped,
    groupConflicts: report.groupConflicts,
    enrollmentsToCreate: tasks.length,
    missingPermissions: missingImportPermissions(opts.actor, needs),
  };

  return { fingerprint, alreadyImported, writes, patchedOriginals, createdIds, tasks, needs, preview, report };
}

/** معاينة فروق استيراد الجدول قبل التنفيذ — من غير أي كتابة. */
export async function previewTableImport(
  records: TableRecord[],
  options: Partial<TableImportOptions> = {},
): Promise<ImportPreview> {
  const opts: TableImportOptions = { ...DEFAULT_TABLE_IMPORT_OPTIONS, ...options };
  return (await buildTablePlan(records, opts)).preview;
}

/**
 * كتابة السجلات بخطة محسوبة قبل أي كتابة: صلاحيات كل كيان أولاً،
 * الكيانات ذرياً مع دفتر الدفعة، ثم التسجيلات بأسعارها الصح.
 */
export async function importTableIntoDb(
  records: TableRecord[],
  options: Partial<TableImportOptions> = {},
  onProgress?: (done: number, total: number, label: string) => void,
): Promise<TableImportReport> {
  const opts: TableImportOptions = { ...DEFAULT_TABLE_IMPORT_OPTIONS, ...options };
  const plan = await buildTablePlan(records, opts);
  assertImportPermissions(opts.actor, plan.needs);

  const journal = newJournal('table', plan.fingerprint, opts.actor);
  journal.created = plan.createdIds;
  journal.patched = plan.patchedOriginals;
  await writeEntitiesAtomically(plan.writes, journal);

  const total = plan.tasks.length;
  let done = 0;
  let enrollmentsCreated = 0;
  let failures = 0;
  for (const task of plan.tasks) {
    const result = await enrollStudent(task.student.id, task.group.id, undefined, {
      priceOverride: task.priceOverride,
    });
    if (result.success) {
      enrollmentsCreated++;
      if (result.enrollmentId) journal.enrollmentIds.push(result.enrollmentId);
    } else if (result.error?.includes('بالفعل')) {
      plan.report.enrollmentsSkipped++;
    } else {
      failures++;
      plan.report.enrollmentsSkipped++;
      plan.report.errors.push(`${task.student.name} ← ${task.group.name}: ${result.error}`);
    }
    done++;
    onProgress?.(done, total, `تسجيل: ${task.student.name}`);
  }

  journal.status = failures > 0 ? 'partial' : 'applied';
  journal.updatedAt = new Date().toISOString();
  await writeJournal(journal);

  for (const groupId of new Set(plan.tasks.map(t => t.group.id))) await syncGroupStatus(groupId);

  return {
    ...plan.report,
    enrollmentsCreated,
    batchId: journal.id,
    fingerprint: plan.fingerprint,
    alreadyImported: plan.alreadyImported,
  };
}
