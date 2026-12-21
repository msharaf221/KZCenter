import { readAll } from '../../data/readers';
import { foldedName, incomingIdentityKey, resolveStudentIdentity } from '../../domain/imports/identity';
import { courseFamily, subjectOfParsedGroup } from '../../domain/imports/matrixParser';
import { fold, guessGender, identityPhone } from '../../domain/imports/normalization';
import { DEFAULT_IMPORT_OPTIONS } from '../../domain/imports/options';
import type {
  ImportPreview,
  ParsedGroup,
  SheetImportOptions,
  SheetImportReport,
  SheetParseResult,
  StudentMeta,
} from '../../domain/imports/types';
import type { Course, Enrollment, Group, ScheduleItem, Student, Teacher } from '../../domain/models';
import { generateId } from '../../lib/ids';
import type { Subject, SubjectId } from '../../domain/subject';
import { subjectPrice, SUBJECTS } from '../../lib/subjects';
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

export const SUBJECT_NAME = new Map<SubjectId, string>(SUBJECTS.map(s => [s.id, s.name] as const));

/** مفتاح فريد للمجموعة داخل الشيت (مدرس + العنوان الخام) */
export function groupRefKey(g: Pick<ParsedGroup, 'teacherName' | 'rawHeader'>): string {
  return `${g.teacherName}::${g.rawHeader}`;
}

interface EnrollmentTask {
  student: Student;
  groupId: string;
  groupName: string;
}

interface SheetPlan {
  fingerprint: string;
  alreadyImported: boolean;
  writes: EntityWrites;
  patchedOriginals: { teachers: Teacher[]; courses: Course[]; groups: Group[] };
  createdIds: { teachers: string[]; courses: string[]; groups: string[]; students: string[] };
  tasks: EnrollmentTask[];
  needs: PermissionNeed[];
  preview: ImportPreview;
  report: Omit<SheetImportReport, 'batchId' | 'fingerprint' | 'alreadyImported' | 'enrollmentsCreated'>;
}

async function buildSheetPlan(
  parsed: SheetParseResult,
  opts: SheetImportOptions,
): Promise<SheetPlan> {
  const now = new Date().toISOString();
  const fingerprint = importFingerprint('sheet', {
    teachers: parsed.teachers,
    groups: parsed.groups.map(g => ({
      teacherName: g.teacherName,
      rawHeader: g.rawHeader,
      days: g.days,
      startTime: g.startTime,
      endTime: g.endTime,
      refs: (g.studentRefs || []).map(r => [r.name, r.phone || '']),
    })),
    opts: {
      courseStrategy: opts.courseStrategy,
      coursePrice: opts.coursePrice,
      durationMonths: opts.durationMonths,
      maxStudents: opts.maxStudents,
      useSubjectPrices: opts.useSubjectPrices !== false,
      subjectPrices: opts.subjectPrices || null,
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

  const report: SheetPlan['report'] = {
    teachersCreated: 0,
    teachersExisting: 0,
    coursesCreated: 0,
    groupsCreated: 0,
    groupsExisting: 0,
    studentsCreated: 0,
    studentsExisting: 0,
    studentsMatchedByPhone: 0,
    ambiguousStudents: [],
    revivalSkipped: [],
    groupConflicts: [],
    groupsWithSubject: 0,
    groupsWithoutSubject: [],
    subjectsUsed: [],
    enrollmentsSkipped: 0,
    errors: [],
  };
  const writes: EntityWrites = { teachers: [], courses: [], groups: [], students: [] };
  const patchedOriginals: SheetPlan['patchedOriginals'] = { teachers: [], courses: [], groups: [] };
  const createdIds: SheetPlan['createdIds'] = { teachers: [], courses: [], groups: [], students: [] };
  const needs: PermissionNeed[] = [];
  const need = (entity: PermissionNeed['entity'], action: PermissionNeed['action'], label: string) =>
    needs.push({ entity, action, label });

  // ---------- 1) المدرسين ----------
  const teachersByName = new Map<string, Teacher[]>();
  for (const t of existingTeachers) {
    const key = fold(t.name);
    teachersByName.set(key, [...(teachersByName.get(key) || []), t]);
  }
  const resolvedTeacher = new Map<string, Teacher>();
  const ambiguousTeachers = new Set<string>();
  for (const name of parsed.teachers) {
    const key = fold(name);
    const candidates = teachersByName.get(key) || [];
    if (candidates.length > 1) {
      ambiguousTeachers.add(key);
      report.errors.push(`المدرس «${name}» موجود ${candidates.length} مرات — مجموعاته اتوقفت لمراجعة يدوية`);
      continue;
    }
    if (candidates.length === 1) {
      resolvedTeacher.set(key, candidates[0]);
      report.teachersExisting++;
      continue;
    }
    const teacher: Teacher = {
      id: generateId(),
      name,
      specialization: 'غير محدد',
      phone: '', // ما بنخترعش رقم — الناقص بيبقى فاضي لحد ما يتكمل
      salary: 0,
      status: 'active',
      notes: 'مضاف من شيت إكسيل (التليفون ناقص — يحتاج إكمال)',
      createdAt: now,
      updatedAt: now,
    };
    writes.teachers.push(teacher);
    createdIds.teachers.push(teacher.id);
    resolvedTeacher.set(key, teacher);
    report.teachersCreated++;
    need('teachers', 'create', 'إنشاء مدرسين');
  }

  // ---------- 2) الكورسات ----------
  const subjectOfGroup = new Map<string, Subject | null>();
  for (const g of parsed.groups) subjectOfGroup.set(groupRefKey(g), subjectOfParsedGroup(g));
  const useSubjectPrices = opts.useSubjectPrices !== false;
  const priceFor = (subject: Subject | null): number =>
    subject && useSubjectPrices ? subjectPrice(subject.id, opts.subjectPrices) : Math.max(0, opts.coursePrice);
  const courseKeyFor = (group: ParsedGroup): string => {
    if (opts.courseStrategy === 'single') return 'Kids Zone';
    if (opts.courseStrategy === 'byTeacher') return group.teacherName;
    if (opts.courseStrategy === 'bySubject') {
      const subject = subjectOfGroup.get(groupRefKey(group)) || null;
      return subject ? subject.name : courseFamily(group);
    }
    return courseFamily(group);
  };

  const coursesByName = new Map<string, Course[]>();
  for (const c of existingCourses) {
    const key = fold(c.name);
    coursesByName.set(key, [...(coursesByName.get(key) || []), c]);
  }
  const courseByName = new Map(
    [...coursesByName.entries()].filter(([, list]) => list.length === 1).map(([key, list]) => [key, list[0]]),
  );
  const resolvedCourse = new Map<string, Course>();
  for (const group of parsed.groups) {
    const courseName = courseKeyFor(group);
    const key = fold(courseName);
    if (resolvedCourse.has(key)) continue;
    const subject = subjectOfGroup.get(groupRefKey(group)) || null;
    if ((coursesByName.get(key)?.length || 0) > 1) {
      report.errors.push(`الكورس «${courseName}» موجود أكتر من مرة — مجموعاته اتوقفت لمراجعة يدوية`);
      continue;
    }
    const existingCourse = courseByName.get(key);
    if (existingCourse) {
      if (subject && (!existingCourse.subjectId || (useSubjectPrices && !existingCourse.price))) {
        const patched: Course = {
          ...existingCourse,
          subjectId: existingCourse.subjectId ?? subject.id,
          price: existingCourse.price || priceFor(subject),
          category: existingCourse.category === 'مجموعات' ? subject.category : existingCourse.category,
          updatedAt: now,
        };
        writes.courses.push(patched);
        patchedOriginals.courses.push(existingCourse);
        courseByName.set(key, patched);
        resolvedCourse.set(key, patched);
        need('courses', 'edit', 'تعديل كورسات');
        if (!existingCourse.price && patched.price > 0) need('courses', 'money', 'تحديد أسعار كورسات');
      } else {
        resolvedCourse.set(key, existingCourse);
      }
      continue;
    }
    const course: Course = {
      id: generateId(),
      name: courseName,
      category: subject ? subject.category : opts.courseStrategy === 'byTeacher' ? 'مجموعات مدرس' : 'مجموعات',
      description: subject ? subject.description : 'كورس مُنشأ تلقائياً من شيت إكسيل',
      subjectId: subject?.id,
      price: priceFor(subject),
      durationMonths: Math.max(1, opts.durationMonths),
      icon: subject?.icon || '📘',
      color: subject?.color || '#6366f1',
      levels: [],
      createdAt: now,
      updatedAt: now,
    };
    writes.courses.push(course);
    createdIds.courses.push(course.id);
    courseByName.set(key, course);
    resolvedCourse.set(key, course);
    report.coursesCreated++;
    need('courses', 'create', 'إنشاء كورسات');
    if (course.price > 0) need('courses', 'money', 'تحديد أسعار كورسات');
  }

  // ---------- 3) المجموعات (مطابقة بالكورس والجدول، مش الاسم بس) ----------
  const resolvedGroup = new Map<string, Group>();
  const groupPool: Group[] = [...existingGroups];
  const teacherSubjects = new Map<string, Set<SubjectId>>();
  const subjectGroupCount = new Map<SubjectId, number>();

  for (const g of parsed.groups) {
    const teacher = resolvedTeacher.get(fold(g.teacherName));
    if (!teacher) {
      if (!ambiguousTeachers.has(fold(g.teacherName))) {
        report.errors.push(`مدرس مش موجود للمجموعة «${g.name}»`);
      }
      continue;
    }
    const course = resolvedCourse.get(fold(courseKeyFor(g)));
    if (!course) {
      report.errors.push(`كورس مش موجود للمجموعة «${g.name}»`);
      continue;
    }
    const subject = subjectOfGroup.get(groupRefKey(g)) || null;
    if (subject) {
      report.groupsWithSubject++;
      subjectGroupCount.set(subject.id, (subjectGroupCount.get(subject.id) || 0) + 1);
      const set = teacherSubjects.get(teacher.id) || new Set<SubjectId>();
      set.add(subject.id);
      teacherSubjects.set(teacher.id, set);
    } else {
      report.groupsWithoutSubject.push(`${g.teacherName} — ${g.name}`);
    }

    const resolution = resolveExistingGroup(
      {
        teacherId: teacher.id,
        name: g.name,
        courseId: course.id,
        days: g.days,
        startTime: g.startTime || undefined,
        endTime: g.endTime || undefined,
      },
      groupPool,
    );
    if (resolution.kind === 'ambiguous') {
      const label = `${g.teacherName} — ${g.name}`;
      if (!report.groupConflicts.includes(label)) report.groupConflicts.push(label);
      report.errors.push(
        `المجموعة «${label}» مطابقة لـ ${resolution.candidates.length} مجموعات موجودة بنفس الاسم والجدول — تسجيلاتها اتوقفت لمراجعة يدوية`,
      );
      continue;
    }
    if (resolution.kind === 'existing') {
      let group = resolution.group;
      const isPlanned = createdIds.groups.includes(group.id);
      if (subject && !group.subjectId) {
        const patched = { ...group, subjectId: subject.id, updatedAt: now };
        if (isPlanned) {
          const index = writes.groups.findIndex(row => row.id === group.id);
          if (index >= 0) writes.groups[index] = patched;
        } else {
          writes.groups.push(patched);
          patchedOriginals.groups.push(group);
          need('groups', 'edit', 'تعديل مجموعات');
        }
        group = patched;
        const poolIndex = groupPool.findIndex(row => row.id === group.id);
        if (poolIndex >= 0) groupPool[poolIndex] = group;
      }
      resolvedGroup.set(groupRefKey(g), group);
      if (!isPlanned) report.groupsExisting++;
      continue;
    }

    const schedule: ScheduleItem[] = [{ days: g.days, startTime: g.startTime, endTime: g.endTime, room: '' }];
    const group: Group = {
      id: generateId(),
      name: g.name,
      courseId: course.id,
      subjectId: subject?.id ?? course.subjectId,
      teacherId: teacher.id,
      schedule,
      maxStudents: Math.max(opts.maxStudents, (g.studentRefs || g.students).length),
      status: 'open',
      studentIds: [],
      createdAt: now,
      updatedAt: now,
    };
    writes.groups.push(group);
    createdIds.groups.push(group.id);
    groupPool.push(group);
    resolvedGroup.set(groupRefKey(g), group);
    report.groupsCreated++;
    need('groups', 'create', 'إنشاء مجموعات');
  }

  // ---------- 4) الطلاب (هوية اسم+رقم، الغامض يقف) ----------
  const metaList: StudentMeta[] =
    parsed.studentMeta.length > 0 ? parsed.studentMeta : parsed.uniqueStudents.map(n => ({ name: n, raw: n }));
  const studentPool: Student[] = [...existingStudents];
  const resolvedStudent = new Map<string, Student>();

  for (const meta of metaList) {
    const key = incomingIdentityKey({ name: meta.name, anyPhone: meta.phone });
    if (resolvedStudent.has(key)) continue;
    const resolution = resolveStudentIdentity({ name: meta.name, anyPhone: meta.phone }, studentPool);
    if (resolution.kind === 'ambiguous') {
      if (!report.ambiguousStudents.includes(meta.name)) report.ambiguousStudents.push(meta.name);
      report.errors.push(
        `«${meta.name}»: هوية غامضة (${resolution.reason}) — اتوقف لمراجعة يدوية وماتسجلش`,
      );
      continue;
    }
    if (resolution.kind === 'matched') {
      resolvedStudent.set(key, resolution.student);
      if (!createdIds.students.includes(resolution.student.id)) report.studentsExisting++;
      if (resolution.by === 'name+phone') report.studentsMatchedByPhone++;
      continue;
    }
    const phone = identityPhone(meta.phone);
    const flags = ['العمر غير معروف', 'النوع مُخمّن من الاسم — يحتاج تأكيد'];
    if (!phone) flags.push('التليفون ناقص — يحتاج إكمال');
    const student: Student = {
      id: generateId(),
      name: meta.name,
      age: 0, // 0 = غير معروف، ما بنخترعش عمر
      gender: guessGender(meta.name),
      phone: undefined,
      parentPhone: phone,
      notes: `مضاف من شيت إكسيل (${flags.join(' · ')})`,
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

  for (const dup of parsed.duplicateNames || []) {
    report.errors.push(`«${dup}»: الاسم ده ظهر بأكتر من رقم تليفون في الشيت — اللي بعد الأول اتوقف لمراجعة يدوية`);
  }

  // ---------- 5) مهام التسجيل (إحياء/سعة/تكرار بتتحسم في الخطة) ----------
  const tasks: EnrollmentTask[] = [];
  const activeByGroup = new Map<string, Set<string>>();
  for (const e of existingEnrollments) {
    if (e.status !== 'active') continue;
    const set = activeByGroup.get(e.groupId) || new Set<string>();
    set.add(e.studentId);
    activeByGroup.set(e.groupId, set);
  }
  const plannedPairs = new Set<string>();

  for (const g of parsed.groups) {
    const group = resolvedGroup.get(groupRefKey(g));
    const refs: StudentMeta[] =
      g.studentRefs && g.studentRefs.length > 0
        ? g.studentRefs
        : g.students.map(name => ({ name, raw: name }));
    if (!group) {
      report.enrollmentsSkipped += refs.length;
      continue;
    }
    for (const ref of refs) {
      const key = incomingIdentityKey({ name: ref.name, anyPhone: ref.phone });
      let student = resolvedStudent.get(key);
      if (!student && !ref.phone) {
        // ظهور من غير رقم لطالب اتسجل برقم في عمود تاني
        const sameName = [...resolvedStudent.values()].filter(
          s => foldedName(s.name) === foldedName(ref.name),
        );
        if (sameName.length === 1) student = sameName[0];
      }
      if (!student) {
        report.enrollmentsSkipped++;
        continue;
      }
      const pairKey = JSON.stringify([student.id, group.id]);
      if (plannedPairs.has(pairKey)) continue;
      plannedPairs.add(pairKey);
      if (activeByGroup.get(group.id)?.has(student.id)) {
        report.enrollmentsSkipped++;
        continue;
      }
      if (group.status === 'ended') {
        report.errors.push(`${student.name} ← ${group.name}: المجموعة منتهية`);
        report.enrollmentsSkipped++;
        continue;
      }
      if (!opts.confirmRevive && isRevival(student, group.id, existingEnrollments)) {
        const label = `${student.name} ← ${group.name}`;
        if (!report.revivalSkipped.includes(label)) report.revivalSkipped.push(label);
        report.errors.push(`«${label}»: الطالب منسحب/منتهي — إعادة التسجيل محتاجة تأكيد صريح`);
        report.enrollmentsSkipped++;
        continue;
      }
      const members = activeByGroup.get(group.id) || new Set<string>();
      if (members.size >= group.maxStudents) {
        report.errors.push(`${student.name} ← ${group.name}: المجموعة مكتملة`);
        report.enrollmentsSkipped++;
        continue;
      }
      members.add(student.id);
      activeByGroup.set(group.id, members);
      tasks.push({ student, groupId: group.id, groupName: group.name });
    }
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
      .map(id => SUBJECT_NAME.get(id))
      .filter((n): n is string => !!n)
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

  report.subjectsUsed = [...subjectGroupCount.entries()].map(([id, groups]) => ({
    id,
    name: SUBJECT_NAME.get(id) || id,
    price: subjectPrice(id, opts.subjectPrices),
    groups,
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

/** معاينة فروق استيراد الشيت قبل التنفيذ — من غير أي كتابة. */
export async function previewSheetImport(
  parsed: SheetParseResult,
  opts: SheetImportOptions = DEFAULT_IMPORT_OPTIONS,
): Promise<ImportPreview> {
  return (await buildSheetPlan(parsed, opts)).preview;
}

/**
 * كتابة الشيت في قاعدة البيانات بخطة محسوبة قبل أي كتابة:
 * صلاحيات كل كيان بتتفحص الأول، الكيانات بتتكتب ذرياً مع دفتر الدفعة،
 * والتسجيلات بتتنفذ بعده وكل واحدة مسجلة في الدفتر للتراجع/الاستئناف.
 */
export async function importSheetIntoDb(
  parsed: SheetParseResult,
  opts: SheetImportOptions = DEFAULT_IMPORT_OPTIONS,
  onProgress?: (done: number, total: number, label: string) => void,
): Promise<SheetImportReport> {
  const plan = await buildSheetPlan(parsed, opts);
  assertImportPermissions(opts.actor, plan.needs);

  const journal = newJournal('sheet', plan.fingerprint, opts.actor);
  journal.created = plan.createdIds;
  journal.patched = plan.patchedOriginals;
  await writeEntitiesAtomically(plan.writes, journal);

  const total = plan.tasks.length;
  let done = 0;
  let enrollmentsCreated = 0;
  let failures = 0;
  for (const task of plan.tasks) {
    const result = await enrollStudent(task.student.id, task.groupId);
    if (result.success) {
      enrollmentsCreated++;
      if (result.enrollmentId) journal.enrollmentIds.push(result.enrollmentId);
    } else if (result.error?.includes('بالفعل')) {
      plan.report.enrollmentsSkipped++;
    } else {
      failures++;
      plan.report.enrollmentsSkipped++;
      plan.report.errors.push(`${task.student.name} ← ${task.groupName}: ${result.error}`);
    }
    done++;
    onProgress?.(done, total, `تسجيل: ${task.student.name}`);
  }

  journal.status = failures > 0 ? 'partial' : 'applied';
  journal.updatedAt = new Date().toISOString();
  await writeJournal(journal);

  for (const groupId of new Set(plan.tasks.map(t => t.groupId))) await syncGroupStatus(groupId);

  return {
    ...plan.report,
    enrollmentsCreated,
    batchId: journal.id,
    fingerprint: plan.fingerprint,
    alreadyImported: plan.alreadyImported,
  };
}
