/**
 * Cloud tenant isolation tests
 * اختبارات عزل المستأجرين في السحابة (S3)
 *
 * نغطّي الأجزاء القابلة للاختبار محلياً: إزالة الحقول الداخلية/الحساسة،
 * عدم تسريب tenant_id للقاعدة المحلية، وتخزين/استرجاع اعتماد الحساب.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  stripSensitive,
  stripInternalCloud,
  toSnakeCase,
  transformKeys,
  formatSyncReport,
  CONFLICT_TARGET,
  CLOUD_TABLES,
} from '../lib/storage';
import {
  saveCloudAccount,
  getCloudAccount,
  clearCloudAccount,
  purgeLegacyStoredPassword,
} from '../lib/supabase';

beforeEach(() => {
  localStorage.clear();
});

describe('stripInternalCloud — tenant_id لا يُكتب محلياً', () => {
  it('يزيل tenant_id من الصف الوارد من السحابة', () => {
    const row = { id: 's1', name: 'طالب', tenant_id: 'abc-123', updated_at: 1 };
    const out = stripInternalCloud(row) as Record<string, unknown>;
    expect(out.tenant_id).toBeUndefined();
    expect(out.id).toBe('s1');
    expect(out.name).toBe('طالب');
  });

  it('يمرّر الحقول العادية سليمة', () => {
    const row = { id: 'x', value: 42 };
    const out = stripInternalCloud(row) as Record<string, unknown>;
    expect(out).toEqual({ id: 'x', value: 42 });
  });

  it('يزيل الحقول الحساسة والداخلية معاً', () => {
    const row = { id: 'x', passwordHash: 'secret', tenant_id: 't', name: 'ok' };
    const out = stripInternalCloud(stripSensitive(row)) as Record<string, unknown>;
    expect(out.passwordHash).toBeUndefined();
    expect(out.tenant_id).toBeUndefined();
    expect(out.name).toBe('ok');
  });
});

describe('push transform — لا تُرسَل tenant_id من العميل', () => {
  it('تحويل المفاتيح للصيغة السحابية لا يضيف tenant_id', () => {
    const local = { id: 's1', fullName: 'طالب', createdAt: 5 } as Record<string, unknown>;
    const cloud = transformKeys(local, toSnakeCase);
    expect(cloud.full_name).toBe('طالب');
    expect(cloud.created_at).toBe(5);
    expect(Object.prototype.hasOwnProperty.call(cloud, 'tenant_id')).toBe(false);
  });
});

describe('cloud account storage', () => {
  it('يحفظ بريد حساب المركز بس', () => {
    saveCloudAccount('  center@example.com ');
    expect(getCloudAccount().email).toBe('center@example.com');
  });

  it('ما بيخزّنش كلمة المرور في المتصفح', () => {
    saveCloudAccount('center@example.com');
    const stored = Object.keys(localStorage).map(key => localStorage.getItem(key) || '');
    expect(stored.some(value => value.includes('pw123456'))).toBe(false);
    expect(localStorage.getItem('educenter_supabase_password')).toBeNull();
  });

  it('بيمسح كلمة المرور القديمة من تنصيبة قديمة', () => {
    localStorage.setItem('educenter_supabase_password', 'legacy-secret');
    expect(purgeLegacyStoredPassword()).toBe(true);
    expect(localStorage.getItem('educenter_supabase_password')).toBeNull();
    expect(purgeLegacyStoredPassword()).toBe(false);
  });

  it('يمسح الحساب عند الطلب', () => {
    saveCloudAccount('a@b.com');
    clearCloudAccount();
    expect(getCloudAccount().email).toBe('');
  });
});

describe('formatSyncReport — اسم الجدول في الملخص', () => {
  it('بيطبع اسم الجدول مش [object Object]', () => {
    const text = formatSyncReport({
      ok: false, direction: 'push', startedAt: '', finishedAt: '', durationMs: 1500, total: 7,
      tables: [
        { table: 'students', pushed: 5, pulled: 0, skipped: 0 },
        { table: 'payments', pushed: 2, pulled: 0, skipped: 1, error: 'boom' },
        { table: 'courses', pushed: 0, pulled: 0, skipped: 0 },
      ],
      errors: ['payments: boom'],
    });
    expect(text).toContain('students: رفع 5');
    expect(text).toContain('payments: رفع 2 (تخطى 1 أقدم) ❌ boom');
    expect(text).not.toContain('[object Object]');
    expect(text).not.toContain('courses');   // جدول من غير حركة ما يتطبعش
  });
});

describe('CONFLICT_TARGET — الجداول ذات المفتاح المركّب', () => {
  it('كل جدول في CONFLICT_TARGET بيتزامن فعلاً وهدفه (id,tenant_id)', () => {
    for (const [table, target] of Object.entries(CONFLICT_TARGET)) {
      expect(CLOUD_TABLES).toContain(table);
      expect(target).toBe('id,tenant_id');
    }
    expect(CONFLICT_TARGET.settings).toBe('id,tenant_id');
    expect(CONFLICT_TARGET.students).toBeUndefined();
  });
});
