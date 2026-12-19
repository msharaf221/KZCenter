import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import GroupStudentsDialog from '../features/groups/GroupStudentsDialog';
import type { Group, Student } from '../domain/models';
import { DEFAULT_SETTINGS_VALUES } from '../lib/settings';
import { payrollStudent } from './helpers/payroll';

vi.mock('../contexts/AppContext', () => ({
  useApp: () => ({ settings: { ...DEFAULT_SETTINGS_VALUES, primaryColor: '#6366f1', currency: 'EGP', sessionsPerMonth: 8 } }),
}));
vi.mock('../lib/notifications', () => ({
  notify: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), loading: vi.fn(), dismiss: vi.fn() },
}));

const students: Student[] = [
  payrollStudent({ id: 'student-a', name: 'أحمد محمد', parentPhone: '01098765432', enrolledGroups: [] }),
  payrollStudent({ id: 'student-b', name: 'سارة علي', parentPhone: '01234567890', enrolledGroups: [] }),
];

const group: Group = {
  id: 'group-1',
  name: 'مجموعة أ',
  courseId: 'course-1',
  teacherId: 'teacher-1',
  maxStudents: 20,
  status: 'open',
  schedule: [],
  studentIds: [],
  createdAt: '2026-09-01T00:00:00.000Z',
  updatedAt: '2026-09-01T00:00:00.000Z',
};

function setup() {
  const onEnroll = vi.fn(async () => true);
  const onUndoEnroll = vi.fn(async () => true);
  render(
    <MemoryRouter>
      <GroupStudentsDialog
        group={group}
        courses={[{ id: 'course-1', name: 'كورس', price: 200, durationMonths: 1, sessionsPerMonth: 8, category: 'test', color: '#000', icon: '📘', levels: [], createdAt: '2026-09-01T00:00:00.000Z', updatedAt: '2026-09-01T00:00:00.000Z' }]}
        students={students}
        settings={{ ...DEFAULT_SETTINGS_VALUES, currency: 'EGP', sessionsPerMonth: 8 }}
        canEnroll
        canRenew
        canTransfer
        pending={false}
        onClose={vi.fn()}
        onEnroll={onEnroll}
        onUndoEnroll={onUndoEnroll}
        onRenew={vi.fn()}
        onTransfer={vi.fn()}
        onRemove={vi.fn()}
      />
    </MemoryRouter>,
  );
  return { onEnroll, onUndoEnroll, user: userEvent.setup() };
}

describe('إضافة سريعة للمجموعة', () => {
  it('كل بحث-إضافة في نفس الشاشة: الخانة بتتفضى والاختيار بيتراكم', async () => {
    const { user } = setup();
    const search = screen.getByRole('searchbox');
    await user.type(search, 'أحمد');
    await user.click(screen.getByRole('checkbox', { name: /أحمد محمد/ }));
    expect((search as HTMLInputElement).value).toBe('');

    await user.type(search, 'سارة');
    await user.click(screen.getByRole('checkbox', { name: /سارة علي/ }));
    expect((search as HTMLInputElement).value).toBe('');
    expect(screen.getByText('مختار 2')).toBeInTheDocument();
  });

  it('بيضيف المختارين مرة واحدة بسعر وخصم لكل طالب', async () => {
    const { user, onEnroll } = setup();
    const search = screen.getByRole('searchbox');
    await user.type(search, 'أحمد');
    await user.click(screen.getByRole('checkbox', { name: /أحمد محمد/ }));
    await user.type(search, 'سارة');
    await user.click(screen.getByRole('checkbox', { name: /سارة علي/ }));

    await user.type(screen.getByLabelText('سعر خاص لـ أحمد محمد'), '150');
    await user.click(screen.getByRole('button', { name: /أضف 2 للمجموعة/ }));

    expect(onEnroll).toHaveBeenCalledTimes(1);
    const [groupId, entries, startSession] = onEnroll.mock.calls[0] as unknown as [string, Array<Record<string, unknown>>, number];
    expect(groupId).toBe('group-1');
    expect(startSession).toBe(1);
    expect(entries).toEqual([
      { studentId: 'student-a', priceOverride: 150, discountPercent: undefined, discountReason: 'تسعير عند الإضافة' },
      { studentId: 'student-b', priceOverride: undefined, discountPercent: undefined, discountReason: undefined },
    ]);
    expect(await screen.findByText('أضفت 2 في الجلسة دي')).toBeInTheDocument();
  });

  it('بترجع آخر دفعة بزر تراجع', async () => {
    const { user, onUndoEnroll } = setup();
    const search = screen.getByRole('searchbox');
    await user.type(search, 'سارة');
    await user.click(screen.getByRole('checkbox', { name: /سارة علي/ }));
    await user.click(screen.getByRole('button', { name: /أضف 1 للمجموعة/ }));

    await user.click(await screen.findByRole('button', { name: /تراجع/ }));
    expect(onUndoEnroll).toHaveBeenCalledWith('group-1', ['student-b']);
  });
});
