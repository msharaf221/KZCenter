import { readAll } from '../../data/readers';
import { writeTransaction } from '../../data/transactions';
import type { ImportActor } from '../../domain/imports/types';
import type { Course, Group } from '../../domain/models';
import type { SubjectId } from '../../domain/subject';
import { can } from '../../lib/permissions';
import { matchSubjectId } from '../../lib/subjects';

/**
 * ربط الكيانات القديمة اللي اتعملت قبل الاستيراد ده:
 * أي مجموعة من غير مادة بتاخد مادة كورسها، وأي كورس من غير مادة بيتخمّن من اسمه.
 * التعديلات بتتفحص بصلاحية المنفّذ (courses/groups edit) وبتتكتب ذرياً؛
 * اللي مالوش صلاحية بيتحسب skipped بدل ما يتعدّل من وراه.
 */
export async function linkOrphans(
  actor?: ImportActor | null,
): Promise<{ courses: number; groups: number; skipped: number }> {
  if (!actor) throw new Error('منفّذ الربط إلزامي — سجّل الدخول كمستخدم مخوّل أولاً');
  const [courses, groups] = await Promise.all([readAll<Course>('courses'), readAll<Group>('groups')]);
  const now = new Date().toISOString();
  const canEditCourses = can(actor.role, 'courses', 'edit');
  const canEditGroups = can(actor.role, 'groups', 'edit');
  let linkedCourses = 0;
  let linkedGroups = 0;
  let skipped = 0;

  const courseWrites: Course[] = [];
  const groupWrites: Group[] = [];
  const courseSubject = new Map<string, SubjectId>();
  for (const c of courses) {
    let subjectId = c.subjectId;
    if (!subjectId) {
      subjectId = matchSubjectId(c.name, c.description, c.category) ?? undefined;
      if (subjectId) {
        if (canEditCourses) {
          courseWrites.push({ ...c, subjectId, updatedAt: now });
          linkedCourses++;
        } else {
          skipped++;
        }
      }
    }
    if (subjectId) courseSubject.set(c.id, subjectId);
  }

  for (const g of groups) {
    if (g.subjectId) continue;
    const subjectId = courseSubject.get(g.courseId) ?? matchSubjectId(g.name) ?? undefined;
    if (!subjectId) continue;
    if (canEditGroups) {
      groupWrites.push({ ...g, subjectId, updatedAt: now });
      linkedGroups++;
    } else {
      skipped++;
    }
  }

  if (courseWrites.length > 0 || groupWrites.length > 0) {
    await writeTransaction(['courses', 'groups'], async tx => {
      for (const row of courseWrites) await tx.objectStore('courses').put(row);
      for (const row of groupWrites) await tx.objectStore('groups').put(row);
    });
  }

  return { courses: linkedCourses, groups: linkedGroups, skipped };
}
