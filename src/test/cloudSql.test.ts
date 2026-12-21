/**
 * اختبار SQL فعلي على Postgres مدمج (PGlite) مع stubs لـ Supabase Auth:
 * الملف يتشغّل مرتين، وترحيل owner-mobile بعده، وإعادة تشغيل الأساسي بعد
 * الترحيل، وترقية مشروع قديم بسياسات مفتوحة، وRLS حسب الدور.
 */
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLOUD_COLUMN_ALLOWLIST, SYNC_TABLES } from '../services/sync/policy';

const schemaSql = readFileSync('supabase_schema.sql', 'utf8').replace(/CREATE EXTENSION[^;]+;/, '');
const ownerMigration = readFileSync('docs/migrations/20261018_owner_mobile_realtime.sql', 'utf8');
const payrollMigration = readFileSync('docs/migrations/20260924_teacher_payroll.sql', 'utf8');

const STUB = `
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE SCHEMA auth;
CREATE TABLE auth.users (id UUID PRIMARY KEY, email TEXT);
CREATE OR REPLACE FUNCTION auth.uid() RETURNS UUID
  LANGUAGE sql STABLE
  AS $$ SELECT NULLIF(current_setting('test.uid', true), '')::uuid $$;
CREATE OR REPLACE FUNCTION public.uuid_generate_v4() RETURNS UUID
  LANGUAGE sql AS $$ SELECT gen_random_uuid() $$;
`;

const CENTER = '11111111-1111-1111-1111-111111111111';
const OWNER = '22222222-2222-2222-2222-222222222222';
const TEACHER = '33333333-3333-3333-3333-333333333333';

describe('supabase_schema.sql + owner-mobile migration', () => {
  let db: PGlite;

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(STUB);
  }, 60_000);

  afterAll(async () => {
    await db?.close();
  });

  it('يتشغّل مرتين وترحيل owner بعده وإعادة الأساسي بعده بأمان', async () => {
    await db.exec(schemaSql);
    await db.exec(schemaSql);
    await db.exec(payrollMigration);
    await db.exec(ownerMigration);
    await db.exec(ownerMigration);
    await db.exec(schemaSql);
    await db.exec(ownerMigration);

    // لا سياسات على users/WhatsApp legacy، ولا جداول WhatsApp في تثبيت جديد
    const policies = await db.query<{ tablename: string }>(
      `SELECT tablename FROM pg_policies WHERE schemaname = 'public'
         AND tablename IN ('users', 'message_logs', 'message_templates')`,
    );
    expect(policies.rows).toEqual([]);
    const tables = await db.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`,
    );
    expect(tables.rows.map(r => r.table_name)).not.toContain('message_logs');
  }, 60_000);

  it('كل أعمدة allowlist العميل موجودة في SQL', async () => {
    const cols = await db.query<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'`,
    );
    const byTable = new Map<string, Set<string>>();
    for (const row of cols.rows) {
      if (!byTable.has(row.table_name)) byTable.set(row.table_name, new Set());
      byTable.get(row.table_name)!.add(row.column_name);
    }
    for (const table of SYNC_TABLES) {
      for (const column of CLOUD_COLUMN_ALLOWLIST[table]) {
        expect(byTable.get(table)?.has(column), `${table}.${column}`).toBe(true);
      }
    }
  }, 60_000);

  it('RLS: المركز يكتب، المالك يقرأ بس، ودور مدرس ما يقراش مباشرة', async () => {
    await db.exec(`
      INSERT INTO auth.users (id, email) VALUES
        ('${CENTER}', 'center@example.com'),
        ('${OWNER}', 'owner@example.com'),
        ('${TEACHER}', 'teacher@example.com')
      ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.center_memberships (user_id, tenant_id, role) VALUES
        ('${OWNER}', '${CENTER}', 'owner'),
        ('${TEACHER}', '${CENTER}', 'teacher')
      ON CONFLICT (user_id) DO UPDATE SET tenant_id = EXCLUDED.tenant_id, role = EXCLUDED.role;
    `);

    const asUser = async (uid: string, sql: string) => {
      await db.exec(`SET ROLE authenticated; SELECT set_config('test.uid', '${uid}', false);`);
      try {
        return await db.query(sql);
      } finally {
        await db.exec(`RESET ROLE; SELECT set_config('test.uid', '', false);`);
      }
    };

    // حساب المركز (tenant = uid) بيكتب وبيتوسم تلقائياً
    await asUser(CENTER, `
      INSERT INTO public.students (id, name, age, gender, parent_phone)
      VALUES ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'طالب', 12, 'male', '0100')
      ON CONFLICT (id) DO NOTHING`);
    const stamped = await db.query<{ tenant_id: string }>(
      `SELECT tenant_id FROM public.students WHERE id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'`,
    );
    expect(stamped.rows[0].tenant_id).toBe(CENTER);

    // المالك: قراءة بس، لا كتابة ولا نسخ احتياطية
    const ownerRead = await asUser(OWNER, `SELECT id FROM public.students`);
    expect(ownerRead.rows).toHaveLength(1);
    await expect(asUser(OWNER, `
      INSERT INTO public.students (id, name, age, gender, parent_phone)
      VALUES ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'طالب٢', 12, 'male', '0100')`)).rejects.toThrow();
    const ownerBackups = await asUser(OWNER, `SELECT id FROM public.backups`);
    expect(ownerBackups.rows).toEqual([]);

    // عضوية مدرس: لا قراءة مباشرة عبر PostgREST
    const teacherRead = await asUser(TEACHER, `SELECT id FROM public.students`);
    expect(teacherRead.rows).toEqual([]);
    const teacherPayments = await asUser(TEACHER, `SELECT id FROM public.payments`);
    expect(teacherPayments.rows).toEqual([]);
  }, 60_000);

  it('ترقية مشروع قديم بسياسات مفتوحة وجداول WhatsApp بتتقفل', async () => {
    const legacy = new PGlite();
    try {
      await legacy.exec(STUB);
      await legacy.exec(`
        CREATE TABLE public.students (
          id UUID PRIMARY KEY, name TEXT, age INTEGER, gender TEXT, phone TEXT,
          parent_phone TEXT, status TEXT DEFAULT 'active', total_paid DECIMAL(10,2),
          total_owed DECIMAL(10,2), enrolled_groups UUID[] DEFAULT '{}',
          created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW(),
          deleted BOOLEAN DEFAULT FALSE, tenant_id UUID
        );
        CREATE TABLE public.message_logs (id TEXT, tenant_id UUID);
        CREATE TABLE public.settings (id TEXT PRIMARY KEY, center_name TEXT);
        INSERT INTO public.settings (id) VALUES ('main');
        ALTER TABLE public.students ENABLE ROW LEVEL SECURITY;
        CREATE POLICY app_sync_students ON public.students FOR ALL TO anon, authenticated USING (true) WITH CHECK (true);
        CREATE POLICY app_all_message_logs ON public.message_logs FOR ALL TO anon, authenticated USING (true) WITH CHECK (true);
        CREATE OR REPLACE FUNCTION public.update_updated_at_column() RETURNS TRIGGER AS $fn$
        BEGIN NEW.updated_at = NOW(); RETURN NEW; END; $fn$ LANGUAGE plpgsql;
      `);
      await legacy.exec(schemaSql);
      await legacy.exec(schemaSql);
      const open = await legacy.query<{ policyname: string }>(
        `SELECT policyname FROM pg_policies WHERE schemaname = 'public'
           AND (policyname LIKE 'app_sync%' OR policyname LIKE 'app_all%')`,
      );
      expect(open.rows).toEqual([]);
      const msgPolicies = await legacy.query(
        `SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'message_logs'`,
      );
      expect(msgPolicies.rows).toEqual([]);
    } finally {
      await legacy.close();
    }
  }, 60_000);
});
