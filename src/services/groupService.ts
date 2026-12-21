import { getDB } from '../data/database';
import { readByIndex } from '../data/readers';
import { writeTransaction } from '../data/transactions';
import type { Attendance, Enrollment, Group, Student } from '../domain/models';
import { isDeleted } from '../domain/recordState';

/**
 * العضوية مصدرها الوحيد `enrollments` النشطة (طالب مميز مرة واحدة)،
 * وكاش `groups.studentIds` مشتق منها. الحالة والسعة بيتحسبوا من المصدر،
 * فرفع السعة بيفتح مجموعة كانت `full`، والتكرارات ما بتاكلش أماكن.
 */
function activeMemberIds(enrollments: readonly Enrollment[], groupId: string, liveStudentIds: Set<string>): string[] {
  const members = new Set<string>();
  for (const row of enrollments) {
    if (row.deleted || row.status !== 'active' || row.groupId !== groupId) continue;
    if (!liveStudentIds.has(row.studentId)) continue;
    members.add(row.studentId);
  }
  return [...members].sort();
}

function statusFor(group: Group, memberCount: number): Group['status'] {
  if (group.status === 'ended') return 'ended';
  return group.maxStudents > 0 && memberCount >= group.maxStudents ? 'full' : 'open';
}

/**
 * تحديث كاش المجموعة وحالتها من التسجيلات النشطة:
 * - open → full عند اكتمال العدد المميز
 * - full → open عند توفر مكان (بما فيه رفع السعة)
 * (المجموعات المنتهية 'ended' لا تتغير حالتها)
 * مجموعة قديمة مالهاش أي سجل تسجيل لسه (قبل الترحيل) بيتحافظ على كاشها
 * وبيتحسب عددها منه بدل ما يتمسح أعضاؤها.
 */
export async function syncGroupStatus(groupId: string): Promise<void> {
  await writeTransaction(['groups', 'students', 'enrollments'], async tx => {
    const group = await tx.objectStore('groups').get(groupId);
    if (!group || group.deleted) return;
    const [students, enrollments] = await Promise.all([
      tx.objectStore('students').getAll(),
      tx.objectStore('enrollments').getAll(),
    ]);
    const liveStudentIds = new Set(students.filter(row => !row.deleted).map(row => row.id));
    const hasAnyEnrollment = enrollments.some(row => !row.deleted && row.groupId === groupId);
    const studentIds = hasAnyEnrollment
      ? activeMemberIds(enrollments, groupId, liveStudentIds)
      : [...new Set((group.studentIds || []).filter(id => liveStudentIds.has(id)))].sort();
    const status = statusFor(group, studentIds.length);
    const sameMembers =
      studentIds.length === (group.studentIds || []).length &&
      studentIds.every((id, index) => id === [...group.studentIds].sort()[index]);
    if (sameMembers && status === group.status) return;
    await tx.objectStore('groups').put({ ...group, studentIds, status, updatedAt: new Date().toISOString() });
  });
}

export async function getGroupAttendanceForDate(groupId: string, date: string): Promise<Attendance[]> {
  try {
    const db = await getDB();
    const all = await db.getAllFromIndex('attendance', 'by-groupDate', [groupId, date]);
    return (all as Attendance[]).filter(record => !isDeleted(record));
  } catch {
    const all = await readByIndex<Attendance>('attendance', 'by-groupId', groupId);
    return all.filter(a => a.date === date);
  }
}

/**
 * إعادة بناء كاش أعضاء المجموعات المطلوبة من التسجيلات النشطة المميزة
 * (نفس قاعدة syncGroupStatus) وإرجاع النسخ المحدثة.
 */
export async function cleanGroupMembers(groups: readonly Group[], _students: readonly Student[]): Promise<Group[]> {
  return writeTransaction(['groups', 'students', 'enrollments'], async tx => {
    const [students, enrollments] = await Promise.all([
      tx.objectStore('students').getAll(),
      tx.objectStore('enrollments').getAll(),
    ]);
    const liveStudentIds = new Set(students.filter(row => !row.deleted).map(row => row.id));
    const result: Group[] = [];
    for (const requested of groups) {
      const fresh = await tx.objectStore('groups').get(requested.id);
      if (!fresh || fresh.deleted) continue;
      const hasAnyEnrollment = enrollments.some(row => !row.deleted && row.groupId === fresh.id);
      const studentIds = hasAnyEnrollment
        ? activeMemberIds(enrollments, fresh.id, liveStudentIds)
        : [...new Set((fresh.studentIds || []).filter(id => liveStudentIds.has(id)))].sort();
      const status = statusFor(fresh, studentIds.length);
      const sameMembers =
        studentIds.length === (fresh.studentIds || []).length &&
        studentIds.every((id, index) => id === [...fresh.studentIds].sort()[index]);
      if (sameMembers && status === fresh.status) {
        result.push(fresh);
        continue;
      }
      const updated: Group = { ...fresh, studentIds, status, updatedAt: new Date().toISOString() };
      await tx.objectStore('groups').put(updated);
      result.push(updated);
    }
    return result;
  });
}
