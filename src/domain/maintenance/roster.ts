import { membershipKey } from '../membership/keys';
import type { Enrollment, Group, Student } from '../models';

/**
 * توحيد العضوية: `enrollments` هي المصدر الوحيد، و`groups.studentIds` كاش مشتق منها.
 *
 * الخطة دي بتشتغل على بيانات موجودة من غير ما تضيّع أو تكرر أي حد:
 *  - طالب موجود في `studentIds` وملوش أي سجل تسجيل (تنصيبة قديمة) → بيتعمل له
 *    تسجيل نشط، فمش بيختفي من العدّ ولا من السعة.
 *  - طالب عنده تسجيل نشط ومش موجود في الكاش → بيتضاف للكاش.
 *  - طالب اتشال/اتحوّل قبل كده (له سجل مش نشط) → سجله بيحترم، وما بيتعملوش تسجيل
 *    جديد، وبيتشال من الكاش (لأنه مش عضو حاليًا).
 * المبالغ والأقساط والدفعات ما بتتلمسش خالص.
 */
export interface RosterMigrationInput {
  groups: Group[];
  students: Student[];
  enrollments: Enrollment[];
}

export interface RosterMigrationReport {
  /** عضويات قديمة اتحولت لتسجيلات */
  adopted: number;
  /** أعضاء كانوا ناقصين من كاش المجموعة */
  restored: number;
  /** مجموعات اتغيّر كاشها أو حالتها */
  groupsChanged: number;
}

export function planRosterMigration(data: RosterMigrationInput, now: string) {
  const students = new Map(data.students.filter(row => !row.deleted).map(row => [row.id, row]));
  const groups = data.groups.filter(row => !row.deleted);
  const known = new Set(data.enrollments.map(row => membershipKey(row.studentId, row.groupId)));

  const active = new Map<string, Set<string>>();
  for (const row of data.enrollments) {
    if (row.deleted || row.status !== 'active') continue;
    if (!students.has(row.studentId)) continue;
    const set = active.get(row.groupId) || new Set<string>();
    set.add(row.studentId);
    active.set(row.groupId, set);
  }

  const enrollmentsToCreate: Omit<Enrollment, 'id'>[] = [];
  let adopted = 0;
  for (const group of groups) {
    for (const studentId of group.studentIds || []) {
      if (!students.has(studentId)) continue;
      const key = membershipKey(studentId, group.id);
      if (known.has(key)) continue; // له سجل بالفعل (حتى لو مش نشط) — ما بنعملش واحد جديد
      known.add(key);
      enrollmentsToCreate.push({
        studentId,
        groupId: group.id,
        status: 'active',
        enrolledAt: group.createdAt || now,
        createdAt: now,
        updatedAt: now,
      });
      const set = active.get(group.id) || new Set<string>();
      set.add(studentId);
      active.set(group.id, set);
      adopted++;
    }
  }

  const groupPatches: Group[] = [];
  let restored = 0;
  for (const group of groups) {
    const members = active.get(group.id) || new Set<string>();
    const next = [...members].sort();
    const current = [...new Set(group.studentIds || [])].sort();
    const sameMembers = next.length === current.length && next.every((id, index) => id === current[index]);
    const status = group.status === 'ended' ? 'ended' : next.length >= group.maxStudents ? 'full' : 'open';
    if (sameMembers && status === group.status) continue;
    restored += next.filter(id => !current.includes(id)).length;
    groupPatches.push({ ...group, studentIds: next, status, updatedAt: now });
  }

  const report: RosterMigrationReport = { adopted, restored, groupsChanged: groupPatches.length };
  return { enrollmentsToCreate, groupPatches, report };
}
