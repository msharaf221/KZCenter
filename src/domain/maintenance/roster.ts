import { membershipKey } from '../membership/keys';
import type { Enrollment, Group, Student } from '../models';

/**
 * توحيد العضوية: `enrollments` هي المصدر الوحيد، وكاشا
 * `groups.studentIds` و`students.enrolledGroups` مشتقان منها.
 *
 * الخطة دي بتشتغل على بيانات موجودة من غير ما تضيّع أو تكرر أي حد:
 *  - طالب موجود في `studentIds` وملوش أي سجل تسجيل حي (تنصيبة قديمة، أو
 *    سجله الوحيد محذوف tombstone) → بيتعمل له تسجيل نشط متبنّى، فمش
 *    بيختفي من العدّ ولا من السعة. التسجيل المتبنّى بلا قسط ومتعلّم في
 *    ملاحظاته إنه يحتاج مراجعة مالية — ما بنخترعش دين بسعر الكورس.
 *  - طالب له سجل حي مش نشط (انسحب/اتحوّل/كمّل) → سجله بيحترم، وما
 *    بيتعملوش تسجيل جديد، وبيتشال من الكاشين.
 *  - تسجيلات نشطة مكررة لنفس الطالب/المجموعة → بتندمج في الأقدم،
 *    والباقي بيتحول dropped بسبب «دمج تكرار» (الأقساط ما بتتلمسش).
 *  - الكاشان بيتبنوا من جديد من التسجيلات النشطة المميزة، وحالة
 *    المجموعة (full/open) بتتحسب من العدد المميز والسعة الحالية —
 *    فرفع السعة بيفتح مجموعة كانت full.
 * المبالغ والأقساط والدفعات ما بتتلمسش خالص.
 */
export interface RosterMigrationInput {
  groups: Group[];
  students: Student[];
  enrollments: Enrollment[];
}

export interface RosterMigrationReport {
  /** عضويات قديمة اتحولت لتسجيلات (بلا قسط — تحتاج مراجعة مالية) */
  adopted: number;
  /** أعضاء كانوا ناقصين من كاش المجموعة */
  restored: number;
  /** مجموعات اتغيّر كاشها أو حالتها */
  groupsChanged: number;
  /** تسجيلات نشطة مكررة اتدمجت */
  duplicatesMerged: number;
  /** طلاب اتغيّر كاش مجموعاتهم */
  studentsChanged: number;
}

export const ADOPTED_ENROLLMENT_NOTE =
  'عضوية متبنّاة من ترحيل البيانات القديمة — بلا قسط، تحتاج مراجعة مالية قبل إنشاء أي مستحق';

export function planRosterMigration(data: RosterMigrationInput, now: string) {
  const students = new Map(data.students.filter(row => !row.deleted).map(row => [row.id, row]));
  const groups = data.groups.filter(row => !row.deleted);
  const groupIds = new Set(groups.map(row => row.id));

  // السجلات الحية بس هي اللي بتحكم؛ المحذوف (tombstone) مش انسحاب
  const live = data.enrollments.filter(row => !row.deleted);
  const known = new Set(live.map(row => membershipKey(row.studentId, row.groupId)));

  // دمج التكرارات النشطة: الأقدم يفضل، والباقي dropped
  const activeByPair = new Map<string, Enrollment[]>();
  for (const row of live) {
    if (row.status !== 'active') continue;
    const key = membershipKey(row.studentId, row.groupId);
    activeByPair.set(key, [...(activeByPair.get(key) || []), row]);
  }
  const enrollmentPatches: Enrollment[] = [];
  const keptActive: Enrollment[] = [];
  let duplicatesMerged = 0;
  for (const rows of activeByPair.values()) {
    const sorted = [...rows].sort(
      (a, b) =>
        (a.enrolledAt || a.createdAt).localeCompare(b.enrolledAt || b.createdAt) ||
        a.id.localeCompare(b.id),
    );
    keptActive.push(sorted[0]);
    for (const duplicate of sorted.slice(1)) {
      enrollmentPatches.push({
        ...duplicate,
        status: 'dropped',
        droppedAt: now,
        dropReason: 'دمج تسجيل نشط مكرر (ترحيل العضوية)',
        updatedAt: now,
      });
      duplicatesMerged++;
    }
  }

  const activeMembersByGroup = new Map<string, Set<string>>();
  const activeGroupsByStudent = new Map<string, Set<string>>();
  const addActive = (studentId: string, groupId: string) => {
    const members = activeMembersByGroup.get(groupId) || new Set<string>();
    members.add(studentId);
    activeMembersByGroup.set(groupId, members);
    const studentGroups = activeGroupsByStudent.get(studentId) || new Set<string>();
    studentGroups.add(groupId);
    activeGroupsByStudent.set(studentId, studentGroups);
  };
  for (const row of keptActive) {
    if (!students.has(row.studentId) || !groupIds.has(row.groupId)) continue;
    addActive(row.studentId, row.groupId);
  }

  // تبنّي العضويات القديمة من كاش المجموعة
  const enrollmentsToCreate: Omit<Enrollment, 'id'>[] = [];
  let adopted = 0;
  for (const group of groups) {
    for (const studentId of new Set(group.studentIds || [])) {
      if (!students.has(studentId)) continue;
      const key = membershipKey(studentId, group.id);
      if (known.has(key)) continue; // له سجل حي بالفعل — ما بنعملش واحد جديد
      known.add(key);
      enrollmentsToCreate.push({
        studentId,
        groupId: group.id,
        status: 'active',
        enrolledAt: group.createdAt || now,
        notes: ADOPTED_ENROLLMENT_NOTE,
        createdAt: now,
        updatedAt: now,
      });
      addActive(studentId, group.id);
      adopted++;
    }
  }

  // إعادة بناء كاش المجموعات وحالتها من التسجيلات النشطة المميزة
  const groupPatches: Group[] = [];
  let restored = 0;
  for (const group of groups) {
    const members = activeMembersByGroup.get(group.id) || new Set<string>();
    const next = [...members].sort();
    const current = [...new Set(group.studentIds || [])].sort();
    const sameMembers = next.length === current.length && next.every((id, index) => id === current[index]);
    const status =
      group.status === 'ended' ? 'ended' : group.maxStudents > 0 && next.length >= group.maxStudents ? 'full' : 'open';
    if (sameMembers && status === group.status) continue;
    restored += next.filter(id => !current.includes(id)).length;
    groupPatches.push({ ...group, studentIds: next, status, updatedAt: now });
  }

  // إعادة بناء كاش الطلاب من نفس المصدر
  const studentPatches: Student[] = [];
  for (const student of students.values()) {
    const next = [...(activeGroupsByStudent.get(student.id) || new Set<string>())].sort();
    const current = [...new Set(student.enrolledGroups || [])].sort();
    const same = next.length === current.length && next.every((id, index) => id === current[index]);
    if (same) continue;
    studentPatches.push({ ...student, enrolledGroups: next, updatedAt: now });
  }

  const report: RosterMigrationReport = {
    adopted,
    restored,
    groupsChanged: groupPatches.length,
    duplicatesMerged,
    studentsChanged: studentPatches.length,
  };
  return { enrollmentsToCreate, enrollmentPatches, groupPatches, studentPatches, report };
}
