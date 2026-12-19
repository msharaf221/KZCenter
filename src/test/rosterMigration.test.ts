import 'fake-indexeddb/auto';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { getDB } from '../data/database';
import { dbPut } from '../data/records';
import { readAll, readById } from '../data/readers';
import type { Enrollment, Group } from '../domain/models';
import { planRosterMigration } from '../domain/maintenance/roster';
import { ensureRosterMigrated, runRosterMigration } from '../services/maintenance/roster';
import { enrollStudentsInGroup } from '../services/enrollmentService';
import { setSettingsCache } from '../lib/settings';
import { payrollGroup, payrollStudent, PAYROLL_NOW } from './helpers/payroll';

beforeEach(async () => {
  setSettingsCache(null);
  const db = await getDB();
  for (const name of db.objectStoreNames) await db.clear(name);
});
afterEach(() => { vi.restoreAllMocks(); setSettingsCache(null); });

const NOW = '2026-12-19T10:00:00.000Z';

describe('roster migration', () => {
  it('turns legacy group members into enrollments without losing anyone', () => {
    const group = payrollGroup({ id: 'g1', studentIds: ['s1', 's2'], maxStudents: 20 });
    const plan = planRosterMigration({
      groups: [group],
      students: [payrollStudent({ id: 's1' }), payrollStudent({ id: 's2' })],
      enrollments: [],
    }, NOW);
    expect(plan.report.adopted).toBe(2);
    expect(plan.enrollmentsToCreate.map(row => row.studentId).sort()).toEqual(['s1', 's2']);
    expect(plan.groupPatches).toEqual([]);
  });

  it('respects an explicit withdrawal and does not recreate the enrollment', () => {
    const dropped: Enrollment = {
      id: 'e1', studentId: 's1', groupId: 'g1', status: 'dropped',
      enrolledAt: '2026-09-01T00:00:00.000Z', createdAt: '2026-09-01T00:00:00.000Z', updatedAt: '2026-09-02T00:00:00.000Z',
    };
    const plan = planRosterMigration({
      groups: [payrollGroup({ id: 'g1', studentIds: ['s1'], maxStudents: 20 })],
      students: [payrollStudent({ id: 's1' })],
      enrollments: [dropped],
    }, NOW);
    expect(plan.enrollmentsToCreate).toEqual([]);
    expect(plan.groupPatches[0].studentIds).toEqual([]);
  });

  it('restores an active enrollment missing from the cached array', () => {
    const active: Enrollment = {
      id: 'e2', studentId: 's2', groupId: 'g1', status: 'active',
      enrolledAt: '2026-09-01T00:00:00.000Z', createdAt: '2026-09-01T00:00:00.000Z', updatedAt: '2026-09-01T00:00:00.000Z',
    };
    const plan = planRosterMigration({
      groups: [payrollGroup({ id: 'g1', studentIds: [], maxStudents: 20 })],
      students: [payrollStudent({ id: 's2' })],
      enrollments: [active],
    }, NOW);
    expect(plan.report.restored).toBe(1);
    expect(plan.groupPatches[0].studentIds).toEqual(['s2']);
  });

  it('runs once, keeps data intact and is idempotent', async () => {
    await dbPut('groups', payrollGroup({ id: 'g1', studentIds: ['s1'], maxStudents: 1 }));
    await dbPut('students', payrollStudent({ id: 's1', enrolledGroups: ['g1'] }));

    const first = await ensureRosterMigrated();
    expect(first?.adopted).toBe(1);
    expect(await readAll('enrollments')).toHaveLength(1);
    expect((await readById<Group>('groups', 'g1'))?.status).toBe('full');

    // مرة تانية: العلامة موجودة فما بيعملش حاجة، ومافيش تسجيل مكرر
    expect(await ensureRosterMigrated()).toBeNull();
    expect(await readAll('enrollments')).toHaveLength(1);
    const again = await runRosterMigration();
    expect(again.adopted).toBe(0);
    expect(await readAll('enrollments')).toHaveLength(1);
  });
});

describe('capacity comes from enrollments', () => {
  it('refuses a new student when active enrollments already fill the group, even if the array is stale', async () => {
    await dbPut('groups', payrollGroup({ id: 'g1', studentIds: [], maxStudents: 1 }));
    await dbPut('students', payrollStudent({ id: 's1', enrolledGroups: [] }));
    await dbPut('students', payrollStudent({ id: 's2', name: 'طالب تاني', parentPhone: '01000000002', enrolledGroups: [] }));
    await dbPut<Enrollment>('enrollments', {
      id: 'e1', studentId: 's1', groupId: 'g1', status: 'active',
      enrolledAt: PAYROLL_NOW, createdAt: PAYROLL_NOW, updatedAt: PAYROLL_NOW,
    });

    const result = await enrollStudentsInGroup(['s2'], 'g1');
    expect(result.success).toBe(false);
    expect(result.error).toContain('مكتملة');
    expect((await readAll('enrollments')).map(row => row.studentId)).toEqual(['s1']);
  });
});
