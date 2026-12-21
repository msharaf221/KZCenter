/**
 * اختبارات انحدار عيوب Cloud/Sync/الصلاحيات الحاجبة (تدقيق 2026-12-21):
 * إعداد السحابة أول مرة وتغيير المشروع، ربط الجلسة بالحساب، allowlist
 * الأعمدة، outbox dead-letter وترتيب الاعتماد، الرفع الكامل والحذف الصلب،
 * وفصل التقارير المالية عن الأكاديمية وصلاحيات المواد/الإعدادات/التصدير.
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  clearSupabaseClient,
  getSupabaseClient,
  getSupabaseConfigured,
  getSupabaseProjectUrl,
  reinitializeSupabase,
} from '../data/cloud/client';
import {
  getCloudSessionBinding,
  purgeSupabaseAuthTokens,
  saveCloudAccount,
  saveCloudSessionBinding,
} from '../data/cloud/config';
import { dbAdd, dbClearStore, dbPut } from '../data/records';
import {
  getDeadLetterSyncOutboxCount,
  readAllSyncOutboxEntries,
  retryDeadLetterSyncOutbox,
} from '../data/syncOutbox';
import { getDB } from '../data/database';
import type { Payment, Student } from '../domain/models';
import { can, canExportFinancialReports, canViewFinancialReports } from '../lib/permissions';
import { ensureSessionForClient, hasLocalSession } from '../services/cloud/session';
import { loadReportData } from '../services/queries/reports';
import { updateApplicationSettings } from '../services/settingsService';
import { saveSubject } from '../services/subjectService';
import { createSyncEngine } from '../services/sync/engine';
import { flushSyncOutbox, isPermanentSyncError } from '../services/sync/outbox';
import {
  CLOUD_COLUMN_ALLOWLIST,
  isLegacyWhatsAppTable,
  isTableSynced,
  SYNC_TABLES,
  toCloudRow,
} from '../services/sync/policy';
import type { SyncLocal, SyncRemote, SyncRow } from '../services/sync/ports';

function setLocalSession(role: string) {
  sessionStorage.setItem(
    'educenter_session',
    JSON.stringify({ id: `${role}-test`, username: role, role }),
  );
}

const student = (id: string, extra: Partial<Student> = {}): Student => ({
  id,
  name: 'طالب تجريبي',
  age: 12,
  gender: 'male',
  parentPhone: '01000000000',
  status: 'active',
  totalPaid: 0,
  enrolledGroups: [],
  createdAt: '2026-12-21T10:00:00.000Z',
  updatedAt: '2026-12-21T10:00:00.000Z',
  ...extra,
});

beforeEach(async () => {
  localStorage.clear();
  sessionStorage.clear();
  for (const store of ['students', 'payments', 'settings', 'message_logs', 'sync_outbox'] as const) {
    await dbClearStore(store);
  }
});
afterEach(async () => {
  await getSupabaseClient()?.auth.stopAutoRefresh().catch(() => {});
  clearSupabaseClient();
  vi.restoreAllMocks();
});

describe('إعداد Supabase أول مرة وتغيير المشروع', () => {
  it('reinitialize بيشتغل فوراً من غير reload وclear بيوقف المزامنة', async () => {
    expect(getSupabaseConfigured()).toBe(false);
    expect(reinitializeSupabase('https://first.supabase.co/', 'anon-1')).toBe(true);
    await getSupabaseClient()?.auth.stopAutoRefresh();
    expect(getSupabaseConfigured()).toBe(true);
    expect(getSupabaseProjectUrl()).toBe('https://first.supabase.co');
    const firstClient = getSupabaseClient();

    expect(reinitializeSupabase('https://second.supabase.co', 'anon-2')).toBe(true);
    await getSupabaseClient()?.auth.stopAutoRefresh();
    expect(getSupabaseClient()).not.toBe(firstClient);
    expect(getSupabaseProjectUrl()).toBe('https://second.supabase.co');

    expect(reinitializeSupabase('not-a-url', 'x')).toBe(false);
    expect(getSupabaseProjectUrl()).toBe('https://second.supabase.co');

    clearSupabaseClient();
    expect(getSupabaseConfigured()).toBe(false);
    expect(getSupabaseClient()).toBeNull();
  });

  it('purgeSupabaseAuthTokens بيمسح توكن المشروع المطلوب أو الكل', () => {
    localStorage.setItem('sb-first-auth-token', 'a');
    localStorage.setItem('sb-second-auth-token', 'b');
    expect(purgeSupabaseAuthTokens('https://first.supabase.co')).toBe(1);
    expect(localStorage.getItem('sb-second-auth-token')).toBe('b');
    expect(purgeSupabaseAuthTokens()).toBe(1);
    expect(localStorage.getItem('sb-second-auth-token')).toBeNull();
  });
});

describe('ربط جلسة السحابة بالحساب المتوقع', () => {
  function fakeClient(user: { id: string; email: string }, rpcData?: unknown) {
    return {
      auth: {
        getSession: vi.fn(async () => ({ data: { session: { user } } })),
        refreshSession: vi.fn(async () => ({ data: { session: null } })),
        signOut: vi.fn(async () => ({})),
      },
      rpc: vi.fn(async () => ({ data: rpcData ?? null, error: rpcData ? null : { code: 'PGRST202', message: 'function get_my_center_context not found' } })),
    } as unknown as SupabaseClient & { auth: { signOut: ReturnType<typeof vi.fn> } };
  }

  async function bindProject() {
    reinitializeSupabase('https://example.supabase.co', 'anon-key');
    await getSupabaseClient()?.auth.stopAutoRefresh();
    saveCloudAccount('center@example.com');
    saveCloudSessionBinding({
      projectUrl: 'https://example.supabase.co',
      email: 'center@example.com',
      userId: 'user-1',
      tenantId: 'tenant-1',
      role: 'center_sync',
    });
    localStorage.setItem('sb-example-auth-token', 'token');
  }

  it('جلسة حساب مختلف بتتلغي وتوكنها يتمسح', async () => {
    await bindProject();
    const client = fakeClient({ id: 'other-user', email: 'other@example.com' });
    const result = await ensureSessionForClient(client, true);
    expect(result.ok).toBe(false);
    expect(client.auth.signOut).toHaveBeenCalled();
    expect(localStorage.getItem('sb-example-auth-token')).toBeNull();
  });

  it('جلسة غير مربوطة على الجهاز بتترفض بدل ما تدفع لtenant غلط', async () => {
    reinitializeSupabase('https://example.supabase.co', 'anon-key');
    await getSupabaseClient()?.auth.stopAutoRefresh();
    const client = fakeClient({ id: 'user-1', email: 'center@example.com' });
    const result = await ensureSessionForClient(client, true);
    expect(result.ok).toBe(false);
    expect(client.auth.signOut).toHaveBeenCalled();
  });

  it('تغيّر الدور في السيرفر لـ owner بيبطل الجلسة', async () => {
    await bindProject();
    const client = fakeClient(
      { id: 'user-1', email: 'center@example.com' },
      [{ tenant_id: 'tenant-1', role: 'owner' }],
    );
    const result = await ensureSessionForClient(client, true);
    expect(result.ok).toBe(false);
    expect(client.auth.signOut).toHaveBeenCalled();
    expect(getCloudSessionBinding()?.role).toBe('center_sync');
  });
});

describe('allowlist أعمدة السحابة وWhatsApp legacy', () => {
  it('جداول WhatsApp القديمة ما عادتش تتزامن', () => {
    expect(isLegacyWhatsAppTable('message_logs')).toBe(true);
    expect(isTableSynced('message_logs')).toBe(false);
    expect(isTableSynced('message_templates')).toBe(false);
    expect(SYNC_TABLES).not.toContain('message_logs');
    expect(SYNC_TABLES).not.toContain('users' as never);
  });

  it('صفوف settings/student/payment/cashbox/counters بتتبعت بأعمدة معروفة بس', () => {
    const settings = toCloudRow('settings', {
      id: 'main', centerName: 'مركز', customSubjects: [{ id: 'math' }],
      subjectPrices: { math: 250 }, logo: 'data:image/png;base64,x',
      updatedAt: '2026-12-21T10:00:00.000Z', localOnlyField: 'drop-me',
    });
    expect(settings).toMatchObject({
      center_name: 'مركز', custom_subjects: [{ id: 'math' }],
      subject_prices: { math: 250 }, updated_at: '2026-12-21T10:00:00.000Z',
    });
    expect(settings).not.toHaveProperty('local_only_field');

    const stu = toCloudRow('students', {
      ...student('s1'), school: 'مدرسة', gradeLevel: 'أولى', parentName: 'ولي',
      code: 'A1', siblingIds: ['s2'], source: 'توصية', tenantId: 'x', passwordHash: 'x',
    });
    expect(stu).toMatchObject({ school: 'مدرسة', grade_level: 'أولى', parent_name: 'ولي', sibling_ids: ['s2'] });
    expect(stu).not.toHaveProperty('tenant_id');
    expect(stu).not.toHaveProperty('password_hash');

    const pay = toCloudRow('payments', {
      id: 'p1', studentId: 's1', amount: 100, method: 'wallet', collectedByName: 'موظف',
      receiptNo: '2026-0001', voided: true, voidReason: 'غلط', unknownLocal: 1,
    });
    expect(pay).toMatchObject({ method: 'wallet', receipt_no: '2026-0001', voided: true });
    expect(pay).not.toHaveProperty('unknown_local');

    const cash = toCloudRow('cashbox_sessions', {
      id: 'c1', date: '2026-12-21', closeSnapshot: { countedCash: 500 },
      reopenLog: [{ reason: 'تصحيح' }],
    });
    expect(cash).toMatchObject({ close_snapshot: { countedCash: 500 }, reopen_log: [{ reason: 'تصحيح' }] });

    const counter = toCloudRow('counters', {
      id: 'import-batch:b1', value: 1, kind: 'import-batch', fingerprint: 'fp-1',
      status: 'applied', created: { students: ['s1'] }, patched: { teachers: [] },
      enrollmentIds: ['e1'], batchId: 'b1',
    });
    expect(counter).toMatchObject({ kind: 'import-batch', fingerprint: 'fp-1', enrollment_ids: ['e1'], batch_id: 'b1' });

    for (const table of SYNC_TABLES) {
      expect(CLOUD_COLUMN_ALLOWLIST[table], table).toBeTruthy();
    }
  });
});

describe('محرك المزامنة الكاملة', () => {
  function ports(localRows: Record<string, SyncRow[]>, remoteRows: Record<string, SyncRow[]>) {
    const written: { table: string; rows: SyncRow[] }[] = [];
    const localWrites: { table: string; row: SyncRow }[] = [];
    const localRemoves: string[] = [];
    const local: SyncLocal = {
      read: vi.fn(async table => localRows[table] || []),
      write: vi.fn(async (table, row) => { localWrites.push({ table, row }); }),
      remove: vi.fn(async (table, id) => { localRemoves.push(`${table}:${id}`); }),
      pendingIds: vi.fn(async () => new Set<string>()),
    };
    const remote: SyncRemote = {
      prepare: vi.fn(async () => ({ ok: true })),
      read: vi.fn(async table => ({ rows: remoteRows[table] || [] })),
      write: vi.fn(async (table, rows) => { written.push({ table, rows }); return {}; }),
    };
    return { local, remote, written, localWrites, localRemoves, run: createSyncEngine(local, remote) };
  }

  it('الرفع الكامل ما بيطغاش على صف سحابي أحدث', async () => {
    const { run, written } = ports(
      { students: [
        { id: 'old', name: 'قديم', updatedAt: '2026-12-01T10:00:00.000Z' },
        { id: 'new', name: 'جديد', updatedAt: '2026-12-21T10:00:00.000Z' },
      ] },
      { students: [
        { id: 'old', name: 'أحدث في السحابة', updated_at: '2026-12-20T10:00:00.000Z' },
        { id: 'new', name: 'أقدم', updated_at: '2026-12-01T10:00:00.000Z' },
      ] },
    );
    const report = await run('push');
    const studentWrites = written.filter(w => w.table === 'students').flatMap(w => w.rows);
    expect(studentWrites.map(r => r.id)).toEqual(['new']);
    expect(report.tables.find(t => t.table === 'students')?.skipped).toBe(1);
  });

  it('التنزيل بيحمي المعلّق وبيستنتج الحذف الصلب بحذر', async () => {
    const { local, run, localWrites, localRemoves } = ports(
      { students: [
        { id: 'pending', name: 'محلي معلّق', updatedAt: '2026-12-01T10:00:00.000Z' },
        { id: 'gone', name: 'اتحذف صلب', updatedAt: '2026-12-01T10:00:00.000Z' },
      ] },
      { students: [
        { id: 'pending', name: 'سحابي', updated_at: '2026-12-21T10:00:00.000Z' },
        { id: 'kept', name: 'موجود', updated_at: '2026-12-21T10:00:00.000Z' },
      ] },
    );
    vi.mocked(local.pendingIds!).mockImplementation(async table =>
      table === 'students' ? new Set(['pending']) : new Set());
    await run('pull');
    expect(localWrites.map(w => w.row.id)).toEqual(['kept']);
    expect(localRemoves).toEqual(['students:gone']);
  });

  it('سحابة فاضية ما تمسحش المحلي بحجة الحذف الصلب', async () => {
    const { run, localRemoves } = ports(
      { students: [{ id: 's1', updatedAt: '2026-12-01T10:00:00.000Z' }] },
      {},
    );
    await run('pull');
    expect(localRemoves).toEqual([]);
  });
});

describe('outbox: عزل السامّ وdead-letter وترتيب الاعتماد', () => {
  function remote(overrides: Partial<SyncRemote> = {}): SyncRemote {
    return {
      prepare: vi.fn(async () => ({ ok: true })),
      read: vi.fn(async () => ({ rows: [] })),
      write: vi.fn(async () => ({})),
      removeMany: vi.fn(async () => ({})),
      ...overrides,
    };
  }

  it('تصنيف الأخطاء الدائمة والعابرة', () => {
    expect(isPermanentSyncError('[23503] insert violates foreign key constraint')).toBe(true);
    expect(isPermanentSyncError('[PGRST204] column not found')).toBe(true);
    expect(isPermanentSyncError('Failed to fetch')).toBe(false);
    expect(isPermanentSyncError('[503] service unavailable')).toBe(false);
  });

  it('صف سامّ واحد ما يعطّلش باقي الدفعة وبيتركن dead-letter بعد المحاولات', async () => {
    await dbAdd('students', student('good-1'));
    await dbAdd('students', student('poison'));
    await dbAdd('students', student('good-2'));
    // محاولتين سابقتين للصف السامّ: الفشل الدائم الجاي هو التالت = dead-letter
    const db = await getDB();
    const entry = await db.get('sync_outbox', 'students:poison');
    await db.put('sync_outbox', { ...entry!, attempts: 2 });

    const client = remote({
      write: vi.fn(async (_table, rows) =>
        rows.some((row: Record<string, unknown>) => row.id === 'poison')
          ? { error: '[23514] new row violates check constraint' }
          : {}),
    });
    const report = await flushSyncOutbox(client);
    expect(report.synchronized).toBe(2);
    expect(report.deadLettered).toBe(1);
    expect(await getDeadLetterSyncOutboxCount()).toBe(1);
    const remaining = await readAllSyncOutboxEntries();
    expect(remaining.map(e => e.rowId)).toEqual(['poison']);
    expect(remaining[0].deadLetter).toBe(true);

    // إعادة المحاولة اليدوية بتحييه
    expect(await retryDeadLetterSyncOutbox()).toBe(1);
    expect(await getDeadLetterSyncOutboxCount()).toBe(0);
  });

  it('الأب بيترفع قبل الابن حتى لو الابن اتسجل الأول', async () => {
    const payment: Payment = {
      id: 'pay-1', studentId: 'stu-1', amount: 100, type: 'subscription',
      status: 'paid', date: '2026-12-21',
      createdAt: '2026-12-21T10:00:00.000Z', updatedAt: '2026-12-21T10:00:00.000Z',
    };
    await dbAdd('payments', payment);
    await dbAdd('students', student('stu-1'));
    const order: string[] = [];
    const client = remote({
      write: vi.fn(async table => { order.push(table); return {}; }),
    });
    const report = await flushSyncOutbox(client);
    expect(report.synchronized).toBe(2);
    expect(order).toEqual(['students', 'payments']);
  });

  it('entries WhatsApp القديمة بتترمي من الطابور من غير رفع', async () => {
    await dbPut('message_logs', {
      id: 'msg-1', kind: 'general', channel: 'whatsapp', text: 'قديم',
      sent: true, date: '2026-12-01', createdAt: '2026-12-01T10:00:00.000Z',
    });
    expect(await readAllSyncOutboxEntries()).toHaveLength(0);
    const client = remote();
    const report = await flushSyncOutbox(client);
    expect(report.attempted).toBe(0);
    expect(client.write).not.toHaveBeenCalled();
    expect(await readAllSyncOutboxEntries()).toHaveLength(0);
  });
});

describe('صلاحيات التقارير والمواد والإعدادات والتصدير', () => {
  it('المشرف أكاديمي بلا فلوس ولا مديونيات، والمدرس بلا تصدير', () => {
    expect(can('supervisor', 'reports', 'view')).toBe(true);
    expect(canViewFinancialReports('supervisor')).toBe(false);
    expect(canExportFinancialReports('supervisor')).toBe(false);
    expect(can('supervisor', 'debtors', 'view')).toBe(false);
    expect(canViewFinancialReports('accountant')).toBe(true);
    expect(canExportFinancialReports('accountant')).toBe(true);
    expect(can('teacher', 'students', 'export')).toBe(false);
    expect(can('teacher', 'reports', 'view')).toBe(false);
  });

  it('استعلام التقارير للمشرف بلا بيانات مالية ولا هواتف', async () => {
    await dbAdd('students', student('s1', { totalPaid: 500, totalOwed: 700, notes: 'سر' }));
    await dbAdd('payments', {
      id: 'p1', studentId: 's1', amount: 500, type: 'subscription', status: 'paid',
      date: '2026-12-21', createdAt: '2026-12-21T10:00:00.000Z', updatedAt: '2026-12-21T10:00:00.000Z',
    } satisfies Payment);
    setLocalSession('supervisor');
    const data = await loadReportData();
    expect(data.payments).toEqual([]);
    expect(data.expenses).toEqual([]);
    expect(data.installments).toEqual([]);
    expect(data.students[0].totalPaid).toBe(0);
    expect(data.students[0].parentPhone).toBe('');

    setLocalSession('teacher');
    await expect(loadReportData()).rejects.toThrow('صلاحية');
  });

  it('تعديل الإعدادات والمواد للمسؤول بس، والوضع الليلي لأي داخل', async () => {
    setLocalSession('supervisor');
    await expect(updateApplicationSettings({ centerName: 'جديد' })).rejects.toThrow('صلاحية');
    expect(() => saveSubject({ name: 'مادة', monthlyPrice: 999 }, [])).toThrow('صلاحية');
    const dark = await updateApplicationSettings({ darkMode: true });
    expect(dark.darkMode).toBe(true);

    setLocalSession('admin');
    const saved = await updateApplicationSettings({ centerName: 'مركز جديد' });
    expect(saved.centerName).toBe('مركز جديد');
    expect((saved as { updatedAt?: string }).updatedAt).toBeTruthy();
    expect(saveSubject({ name: 'مادة', monthlyPrice: 100 }, [])).toHaveLength(1);
  });
});

describe('بوابة الدخول المحلي للمزامنة التلقائية', () => {
  it('مفيش دخول محلي = مفيش مزامنة، وتغيير كلمة المرور الإلزامي بيقفلها', () => {
    expect(hasLocalSession()).toBe(false);
    setLocalSession('admin');
    expect(hasLocalSession()).toBe(true);
    sessionStorage.setItem('educenter_must_change_pw', 'true');
    expect(hasLocalSession()).toBe(false);
  });
});
