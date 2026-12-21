import 'fake-indexeddb/auto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearRestorePendingSyncConfirmation, getRestorePendingSyncConfirmation, saveBackupConfig,
} from '../data/backupPreferences';
import { getDB } from '../data/database';
import { readAll } from '../data/readers';
import { planBackupImport } from '../domain/backup/format';
import { buildTableHtml, safePrintColor } from '../lib/printing';
import { validatePasswordPolicy } from '../services/auth/passwords';
import {
  clearLocalSession, restoreLocalSession, saveLocalSession, SESSION_IDLE_MAX_MS,
  SESSION_ABSOLUTE_MAX_MS, toSessionUser,
} from '../services/auth/session';
import { changeOwnPassword, createUser, listUsers } from '../services/auth/users';
import { backupToLocal } from '../services/backup/local';
import { startBackupSchedulerIfEnabled, stopBackupScheduler } from '../services/backup/scheduler';
import { getBackupRuntime } from '../services/backup/state';
import { importAllData } from '../services/backupService';
import { regenerateInitialAdminPassword, seedDefaultData } from '../services/bootstrap';
import { payrollStudent } from './helpers/payroll';

const execFileAsync = promisify(execFile);
const HASH = `$2b$10$${'A'.repeat(53)}`;
const STORES = ['students', 'teachers', 'courses', 'groups', 'payments', 'users'];
const core = () => ({ students: [], teachers: [], courses: [], groups: [] });

beforeEach(async () => {
  const db = await getDB();
  for (const store of db.objectStoreNames) await db.clear(store);
  localStorage.clear();
  sessionStorage.clear();
  clearRestorePendingSyncConfirmation();
  delete window.electronAPI;
});
afterEach(() => {
  stopBackupScheduler();
  vi.restoreAllMocks();
  delete window.electronAPI;
});

describe('backup import validation', () => {
  it('accepts a minimal valid backup', () => {
    expect(() => planBackupImport(core(), STORES, 8, true)).not.toThrow();
  });
  it.each([
    [{ ...core(), students: [{ id: 's1', name: 'أ', age: 'ten' }] }, 'students.age'],
    [{ ...core(), students: [{ id: 's1', name: 'أ', status: 'bogus' }] }, 'students.status'],
    [{ ...core(), students: [{ id: 's1' }] }, 'students.name'],
    [{ ...core(), payments: [{ id: 'p1', studentId: 'ghost', amount: 10 }] }, 'علاقة مكسورة'],
    [{ ...core(), groups: [{ id: 'g1', name: 'م', courseId: 'ghost' }] }, 'علاقة مكسورة'],
    [{ ...core(), settings: { id: 'main', primaryColor: 'red;}</style><script>alert(1)</script>' } }, 'لون'],
    [{ ...core(), users: [{ id: 'u1', username: 'a', role: 'superuser', passwordHash: HASH }] }, 'users.role'],
    [{ ...core(), users: [{ id: 'u1', username: 'a', role: 'admin', passwordHash: 'plain' }] }, 'هاش'],
    [{
      ...core(),
      users: [
        { id: 'u1', username: 'Admin', role: 'admin', passwordHash: HASH },
        { id: 'u2', username: 'admin', role: 'teacher', passwordHash: HASH },
      ],
    }, 'مكرر'],
    [{ ...core(), users: [{ id: 'u1', username: 'a', role: 'teacher', passwordHash: HASH }] }, 'مسؤول'],
    [{ ...core(), users: [] }, 'مسؤول'],
  ])('rejects corrupt backups: %j', (input, message) => {
    expect(() => planBackupImport(input, STORES, 8, true)).toThrow(message as string);
  });
});

describe('restore never publishes to the cloud outbox', () => {
  it('imports locally, enqueues no sync deletions, and marks the restore pending review', async () => {
    const db = await getDB();
    await db.put('students', payrollStudent());
    await db.clear('sync_outbox');
    await importAllData({ students: [payrollStudent({ id: 'restored', enrolledGroups: [] })], teachers: [], courses: [], groups: [] });
    expect((await readAll('students')).map(row => row.id)).toEqual(['restored']);
    expect(await readAll('sync_outbox')).toEqual([]);
    expect(getRestorePendingSyncConfirmation()).not.toBeNull();
  });
});

describe('local backup transport', () => {
  it('never POSTs the payload anywhere and passes keepDays to Electron', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    saveBackupConfig({ keepDays: 7 });
    const saveLocal = vi.fn(async (_payload: string, _keepDays?: number) => ({ success: true }));
    window.electronAPI = { isElectron: true, backup: { saveLocal } } as unknown as ElectronAPI;
    const result = await backupToLocal();
    expect(result.success).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(saveLocal).toHaveBeenCalledWith(expect.any(String), 7);
    const payload = JSON.parse(saveLocal.mock.calls[0][0] as unknown as string);
    expect(payload).not.toHaveProperty('users');
    vi.unstubAllGlobals();
  });
});

describe('scheduler boot', () => {
  it('starts on boot only when the saved preference is enabled', () => {
    localStorage.removeItem('educenter_backup_config');
    startBackupSchedulerIfEnabled();
    expect(getBackupRuntime().schedulerActive).toBe(false);
    saveBackupConfig({ enabled: false });
    startBackupSchedulerIfEnabled();
    expect(getBackupRuntime().schedulerActive).toBe(false);
    saveBackupConfig({ enabled: true, time: '23:59', lastBackupDate: new Date().toISOString() });
    startBackupSchedulerIfEnabled();
    expect(getBackupRuntime().schedulerActive).toBe(true);
  });
});

describe('printing injection guards', () => {
  it('only hex colors reach print CSS', () => {
    expect(safePrintColor('#1C5A46')).toBe('#1C5A46');
    expect(safePrintColor('red;}</style><script>alert(1)</script>')).toBe('#1C5A46');
    expect(safePrintColor('expression(alert(1))')).toBe('#1C5A46');
  });
  it('neutralizes malicious color, width, align and logo in table HTML', () => {
    const html = buildTableHtml({
      title: 'تقرير',
      settings: {
        id: 'main', centerName: 'مركز', currency: 'EGP',
        primaryColor: 'x;}</style><script>alert(1)</script>',
        logo: 'javascript:alert(1)',
      } as never,
      rows: [{ name: 'طالب' }],
      columns: [{ key: 'name', label: 'الاسم', align: 'right;background:url(javascript:alert(1))' as never, width: '10px;}</style><script>alert(2)</script>' }],
    });
    expect(html).not.toContain('alert(1)');
    expect(html).not.toContain('alert(2)');
    expect(html).not.toContain('javascript:');
    expect(html).toContain('--primary: #1C5A46');
  });
});

describe('password policy and account creation', () => {
  it('rejects short-but-mixed, username and legacy passwords', () => {
    expect(() => validatePasswordPolicy('Ab1!')).toThrow('8');
    expect(() => validatePasswordPolicy('SyntheticUser', 'syntheticuser')).toThrow('اسم المستخدم');
    expect(() => validatePasswordPolicy('admin123')).toThrow();
    expect(() => validatePasswordPolicy('Synthetic!Pass123', 'someone')).not.toThrow();
  });
  it('new accounts must change their creator-chosen password; usernames are case-insensitively unique', async () => {
    const user = await createUser('  Synthetic-User ', 'Synthetic!Pass123', 'teacher');
    expect(user.username).toBe('Synthetic-User');
    expect(user.mustChangePassword).toBe(true);
    await expect(createUser('synthetic-user', 'Synthetic!Pass123', 'admin')).rejects.toThrow('موجود');
  });
});

describe('session idle and absolute caps', () => {
  it('expires on idle and on absolute age, and re-saving does not extend the absolute cap', async () => {
    const user = await createUser('session-user', 'Synthetic!Pass123', 'teacher');
    saveLocalSession(toSessionUser(user), false);
    expect(restoreLocalSession()?.id).toBe(user.id);
    // Idle: last activity long ago, session itself young.
    sessionStorage.setItem('educenter_session_last_seen_at', String(Date.now() - SESSION_IDLE_MAX_MS - 1000));
    expect(restoreLocalSession()).toBeNull();

    saveLocalSession(toSessionUser(user), false);
    const started = sessionStorage.getItem('educenter_session_started_at');
    saveLocalSession(toSessionUser(user), false);
    expect(sessionStorage.getItem('educenter_session_started_at')).toBe(started);
    // Absolute: started long ago, activity recent.
    sessionStorage.setItem('educenter_session_started_at', String(Date.now() - SESSION_ABSOLUTE_MAX_MS - 1000));
    sessionStorage.setItem('educenter_session_last_seen_at', String(Date.now()));
    expect(restoreLocalSession()).toBeNull();
    clearLocalSession();
  });
});

describe('first-run admin seeding and recovery', () => {
  it('concurrent seeding creates exactly one admin', async () => {
    await Promise.all([seedDefaultData(), seedDefaultData(), seedDefaultData()]);
    const users = await listUsers();
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({ username: 'admin', role: 'admin', mustChangePassword: true });
  });
  it('lost initial password can be regenerated only until it is first changed', async () => {
    await seedDefaultData();
    sessionStorage.clear();
    const regenerated = await regenerateInitialAdminPassword();
    expect(regenerated.length).toBeGreaterThanOrEqual(12);
    const [admin] = await listUsers();
    await changeOwnPassword(admin.id, regenerated, 'Synthetic!Pass123');
    await expect(regenerateInitialAdminPassword()).rejects.toThrow('غير متاحة');
  });
});

describe('launcher and vite hardening (static)', () => {
  it('no backup endpoint, no LAN bind, launchers never run the dev server', () => {
    const root = process.cwd();
    const vite = fs.readFileSync(path.join(root, 'vite.config.ts'), 'utf8');
    expect(vite).not.toContain('__api/backup');
    expect(vite).not.toContain('0.0.0.0');
    expect(vite).toContain('127.0.0.1');
    for (const launcher of ['start-system.bat', 'start-silent.vbs']) {
      const content = fs.readFileSync(path.join(root, launcher), 'utf8');
      expect(content).not.toContain('npm run dev');
      expect(content).toContain('vite preview --host 127.0.0.1');
      expect(content).not.toContain('5173');
    }
    const local = fs.readFileSync(path.join(root, 'src/services/backup/local.ts'), 'utf8');
    expect(local).not.toContain('__api/backup');
    expect(local).not.toContain('fetch(');
  });
});

describe('scripts/backup.mjs', () => {
  it('fails without --from, rejects empty/stale, and never overwrites today', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kz-backup-'));
    const out = path.join(dir, 'backups');
    const script = path.join(process.cwd(), 'scripts/backup.mjs');
    await expect(execFileAsync('node', [script, '--out', out])).rejects.toMatchObject({ code: 1 });
    expect(fs.existsSync(out)).toBe(false);

    const empty = path.join(dir, 'empty.json');
    fs.writeFileSync(empty, JSON.stringify({ ...core(), exportedAt: new Date().toISOString() }));
    await expect(execFileAsync('node', [script, '--from', empty, '--out', out])).rejects.toMatchObject({ code: 1 });

    const stale = path.join(dir, 'stale.json');
    fs.writeFileSync(stale, JSON.stringify({
      ...core(), students: [{ id: 's1', name: 'أ' }],
      exportedAt: new Date(Date.now() - 48 * 3600_000).toISOString(),
    }));
    await expect(execFileAsync('node', [script, '--from', stale, '--out', out])).rejects.toMatchObject({ code: 1 });

    const fresh = path.join(dir, 'fresh.json');
    const freshContent = JSON.stringify({
      ...core(), students: [{ id: 's1', name: 'أ' }], exportedAt: new Date().toISOString(),
    });
    fs.writeFileSync(fresh, freshContent);
    await execFileAsync('node', [script, '--from', fresh, '--out', out]);
    const written = fs.readdirSync(out);
    expect(written).toHaveLength(1);
    await expect(execFileAsync('node', [script, '--from', fresh, '--out', out])).rejects.toMatchObject({ code: 1 });
    expect(fs.readFileSync(path.join(out, written[0]), 'utf8')).toBe(freshContent);
  });
});
