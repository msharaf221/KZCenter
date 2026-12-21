import type { Enrollment, Group } from './models';

/**
 * Course/teacher cards count memberships, not distinct students across groups.
 * Memberships are distinct students per group: a duplicated id in the cache
 * must never consume two seats in the count.
 */
export function countGroupLinks(groups: readonly Group[], key: 'courseId' | 'teacherId') {
  const groupCounts: Record<string, number> = {};
  const studentCounts: Record<string, number> = {};
  for (const group of groups) {
    const id = group[key];
    groupCounts[id] = (groupCounts[id] || 0) + 1;
    studentCounts[id] = (studentCounts[id] || 0) + new Set(group.studentIds || []).size;
  }
  return { groupCounts, studentCounts };
}

/**
 * نفس العدّ لكن من مصدر العضوية الوحيد: التسجيلات النشطة المميزة.
 * استخدمها لما التسجيلات متاحة بدل كاش `studentIds`.
 */
export function countActiveMemberships(
  groups: readonly Group[],
  enrollments: readonly Enrollment[],
  key: 'courseId' | 'teacherId',
) {
  const groupById = new Map(groups.map(group => [group.id, group]));
  const membersByGroup = new Map<string, Set<string>>();
  for (const row of enrollments) {
    if (row.deleted || row.status !== 'active' || !groupById.has(row.groupId)) continue;
    const set = membersByGroup.get(row.groupId) || new Set<string>();
    set.add(row.studentId);
    membersByGroup.set(row.groupId, set);
  }
  const groupCounts: Record<string, number> = {};
  const studentCounts: Record<string, number> = {};
  for (const group of groups) {
    const id = group[key];
    groupCounts[id] = (groupCounts[id] || 0) + 1;
    studentCounts[id] = (studentCounts[id] || 0) + (membersByGroup.get(group.id)?.size || 0);
  }
  return { groupCounts, studentCounts };
}
