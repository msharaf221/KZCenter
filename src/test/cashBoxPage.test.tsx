import 'fake-indexeddb/auto';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import dayjs from 'dayjs';
import CashBoxPage from '../pages/CashBoxPage';
import { dbAdd, dbClearStore, dbGetAll } from '../data/records';
import { BACKUP_STORES } from '../data/stores';
import type { CashSession, Expense, Payment, Refund } from '../domain/models';
import { DEFAULT_SETTINGS_VALUES, setSettingsCache } from '../lib/settings';
import { formatCurrency } from '../lib/utils';

const app = {
  settings: { ...DEFAULT_SETTINGS_VALUES, centerName: 'Test Center', currency: 'EGP' },
  updateSettings: vi.fn().mockResolvedValue(undefined),
  notificationsEnabled: false,
  enableNotifications: vi.fn(),
  isCloudEnabled: false,
};
const auth = {
  user: { id: 'test-user', username: 'Synthetic User', role: 'admin' },
  can: () => true,
  resetPassword: vi.fn().mockResolvedValue(undefined),
};

vi.mock('../components/layout/Layout', () => ({
  default: ({ title, children }: { title: string; children: ReactNode }) => (
    <main>
      <h1>{title}</h1>
      {children}
    </main>
  ),
}));
vi.mock('../contexts/AppContext', () => ({ useApp: () => app }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../lib/notifications', async original => ({
  ...(await original<typeof import('../lib/notifications')>()),
  notify: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), loading: vi.fn(), dismiss: vi.fn() },
}));

const TODAY = dayjs().format('YYYY-MM-DD');
const now = new Date().toISOString();

function payment(o: Partial<Payment>): Payment {
  return {
    id: o.id || `p-${Math.random().toString(36).slice(2)}`,
    studentId: 'student-1',
    amount: o.amount ?? 100,
    type: 'subscription',
    status: 'paid',
    date: TODAY,
    method: o.method || 'cash',
    collectedBy: o.collectedBy,
    collectedByName: o.collectedByName,
    createdAt: now,
    updatedAt: now,
    ...o,
  };
}

function refund(o: Partial<Refund>): Refund {
  return {
    id: o.id || `r-${Math.random().toString(36).slice(2)}`,
    studentId: 'student-1',
    amount: o.amount ?? 20,
    reason: 'انسحاب',
    method: o.method || 'cash',
    date: TODAY,
    createdAt: now,
    updatedAt: now,
    ...o,
  };
}

function expense(o: Partial<Expense>): Expense {
  return {
    id: o.id || `e-${Math.random().toString(36).slice(2)}`,
    category: 'purchases',
    amount: o.amount ?? 30,
    description: 'مشتريات',
    date: TODAY,
    method: o.method || 'cash',
    createdAt: now,
    updatedAt: now,
    ...o,
  };
}

async function seedDay() {
  await dbAdd('payments', payment({ id: 'pay-cash', amount: 100, method: 'cash', collectedBy: 'u-1', collectedByName: 'ندى' }));
  await dbAdd('payments', payment({ id: 'pay-insta', amount: 50, method: 'instapay', collectedBy: 'u-2', collectedByName: 'سارة' }));
  await dbAdd('refunds', refund({ id: 'refund-1', amount: 20 }));
  await dbAdd('expenses', expense({ id: 'expense-1', amount: 30 }));
}

beforeEach(async () => {
  vi.clearAllMocks();
  localStorage.clear();
  setSettingsCache(app.settings);
  for (const store of [...BACKUP_STORES, 'settings'] as const) await dbClearStore(store);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('شاشة تقفيل الدرج', () => {
  it('تفتح اليوم، تحسب المفروض، وتسجّل الفرق عند التقفيل', async () => {
    await seedDay();
    const user = userEvent.setup();
    render(<MemoryRouter><CashBoxPage /></MemoryRouter>);

    expect(await screen.findByText('الدرج لسه ما اتفتحش')).toBeInTheDocument();
    // المفروض = 100 كاش − 20 استرداد − 30 مصروف نقدي = 50
    expect(screen.getByText(/رصيد أول المدة \+ الكاش/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'افتح اليوم' }));
    expect(await screen.findByText('الدرج مفتوح')).toBeInTheDocument();

    let sessions = await dbGetAll<CashSession>('cashbox_sessions');
    expect(sessions).toHaveLength(1);
    expect(sessions[0].status).toBe('open');
    expect(sessions[0].openingBalance).toBe(0);

    await user.type(screen.getByLabelText('المعدود فعلياً'), '45');
    expect(await screen.findByText('عجز في الدرج')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'قفل الدرج' }));
    await user.click(await screen.findByRole('button', { name: 'نعم، اقفل اليوم' }));

    await waitFor(async () => {
      sessions = await dbGetAll<CashSession>('cashbox_sessions');
      expect(sessions[0].status).toBe('closed');
    });
    sessions = await dbGetAll<CashSession>('cashbox_sessions');
    expect(sessions[0].expectedCash).toBe(50);
    expect(sessions[0].countedCash).toBe(45);
    expect(sessions[0].difference).toBe(-5);
    expect(sessions[0].closedByName).toBe('Synthetic User');
    expect(await screen.findByText('اليوم ده مقفول')).toBeInTheDocument();
  });

  it('بترفض فتح اليوم مرتين', async () => {
    await seedDay();
    await dbAdd<CashSession>('cashbox_sessions', {
      id: 'session-1',
      date: TODAY,
      status: 'open',
      openedAt: now,
      openingBalance: 200,
      createdAt: now,
      updatedAt: now,
    });
    render(<MemoryRouter><CashBoxPage /></MemoryRouter>);
    expect(await screen.findByText('الدرج مفتوح')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'افتح اليوم' })).not.toBeInTheDocument();
    // رصيد أول المدة 200 + 100 كاش − 20 − 30 = 250
    expect(screen.getByText(formatCurrency(250, 'EGP'))).toBeInTheDocument();
  });
});
