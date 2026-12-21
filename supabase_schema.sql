-- =====================================================
-- EduCenter Pro - Supabase Schema
-- تاريخ الإنشاء: 2024
-- =====================================================
-- انسخ هذا الملف كاملاً في SQL Editor في Supabase
-- =====================================================

-- Enable UUID extension
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- =====================================================
-- 🔒 إغلاق فوري للسياسات المفتوحة القديمة (قبل أي خطوة ممكن تفشل)
-- =====================================================
-- نسخ قديمة من الملف كانت بتعمل سياسات app_sync_*/app_all_* مفتوحة،
-- وإزالتها كانت في آخر الملف: لو التشغيل وقف في النص (trigger مكرر مثلاً)
-- الجداول بتفضل مفتوحة. هنا بنقفل الأول: RLS مفعّل وسياسات مفتوحة محذوفة
-- على أي جدول موجود، وقيود unique قديمة بتكسّر المزامنة بتتشال.
-- الملف كله idempotent: يتشغّل مرتين أو على مشروع قديم بأمان.
DO $$
DECLARE t TEXT;
BEGIN
  FOR t IN SELECT unnest(ARRAY[
    'students','teachers','courses','groups','payments','attendance',
    'settings','expenses','exams','grades','inventory','inventory_transactions',
    'enrollments','installments','backups','users','payroll','teacher_advances',
    'refunds','cashbox_sessions','message_templates','message_logs','waitlist',
    'audit_logs','counters'
  ])
  LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'app_sync_' || t, t);
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'app_all_' || t, t);
    END IF;
  END LOOP;
  -- قيود فريدة قديمة لا تطابق نموذج العميل (حضور/درجات مكررة، تسجيلات
  -- نشطة مكررة تاريخياً) وكانت بتفشّل upsert المزامنة كله
  IF to_regclass('public.attendance') IS NOT NULL THEN
    ALTER TABLE public.attendance DROP CONSTRAINT IF EXISTS attendance_student_group_date_key;
  END IF;
  IF to_regclass('public.grades') IS NOT NULL THEN
    ALTER TABLE public.grades DROP CONSTRAINT IF EXISTS grades_exam_student_key;
  END IF;
  IF to_regclass('public.students') IS NOT NULL THEN
    ALTER TABLE public.students DROP CONSTRAINT IF EXISTS students_age_check;
  END IF;
  DROP INDEX IF EXISTS public.uniq_active_enrollment;
  -- أعمدة tombstone/توقيت على الجداول القائمة قبل إنشاء الفهارس اللي
  -- بتشير لها (مشروع قديم ناقص الأعمدة ما يوقفش التشغيل)
  FOR t IN SELECT unnest(ARRAY[
    'students','teachers','courses','groups','payments','attendance','expenses',
    'exams','grades','inventory','inventory_transactions','enrollments','installments'
  ])
  LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS deleted BOOLEAN DEFAULT FALSE', t);
      EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS deleted_at TEXT', t);
      EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS deleted_by TEXT', t);
      EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW()', t);
      EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW()', t);
    END IF;
  END LOOP;
END $$;

-- =====================================================
-- الجداول الأساسية
-- =====================================================

-- Students table
CREATE TABLE IF NOT EXISTS students (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name TEXT NOT NULL,
  age INTEGER NOT NULL DEFAULT 0 CHECK (age >= 0),
  gender TEXT NOT NULL CHECK (gender IN ('male', 'female')),
  phone TEXT,
  parent_phone TEXT NOT NULL,
  avatar TEXT,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'ended')),
  total_paid DECIMAL(10,2) DEFAULT 0,
  total_owed DECIMAL(10,2) DEFAULT 0,
  enrolled_groups UUID[] DEFAULT '{}',
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  deleted BOOLEAN DEFAULT FALSE
);

-- Teachers table
CREATE TABLE IF NOT EXISTS teachers (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name TEXT NOT NULL,
  specialization TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT,
  salary DECIMAL(10,2) DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'vacation', 'suspended')),
  avatar TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  deleted BOOLEAN DEFAULT FALSE
);

-- Courses table
CREATE TABLE IF NOT EXISTS courses (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  description TEXT,
  price DECIMAL(10,2) DEFAULT 0,
  duration_months INTEGER DEFAULT 1,
  icon TEXT DEFAULT '📚',
  color TEXT DEFAULT '#6366f1',
  levels JSONB DEFAULT '[]',
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  deleted BOOLEAN DEFAULT FALSE
);

-- Groups table
CREATE TABLE IF NOT EXISTS groups (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name TEXT NOT NULL,
  course_id UUID REFERENCES courses(id) ON DELETE SET NULL,
  level_id TEXT,
  teacher_id UUID REFERENCES teachers(id) ON DELETE SET NULL,
  schedule JSONB DEFAULT '[]',
  max_students INTEGER DEFAULT 20,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'full', 'ended')),
  student_ids UUID[] DEFAULT '{}',
  price NUMERIC(10,2),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  deleted BOOLEAN DEFAULT FALSE
);

-- أعمدة المواد (كاتالوج المواد: english / math / hesab / arabic / quran)
-- المادة للتصنيف والفلاتر والتقارير؛ الكورس والمجموعة يحددان السعر
ALTER TABLE courses  ADD COLUMN IF NOT EXISTS subject_id TEXT;
ALTER TABLE groups   ADD COLUMN IF NOT EXISTS subject_id TEXT;
ALTER TABLE groups   ADD COLUMN IF NOT EXISTS price NUMERIC(10,2);
ALTER TABLE teachers ADD COLUMN IF NOT EXISTS subject_ids TEXT[] DEFAULT '{}';
CREATE INDEX IF NOT EXISTS idx_courses_subject ON courses(subject_id);
CREATE INDEX IF NOT EXISTS idx_groups_subject ON groups(subject_id);

-- Payments table
CREATE TABLE IF NOT EXISTS payments (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  student_id UUID REFERENCES students(id) ON DELETE CASCADE,
  course_id UUID REFERENCES courses(id) ON DELETE SET NULL,
  group_id UUID REFERENCES groups(id) ON DELETE SET NULL,
  amount DECIMAL(10,2) NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('subscription', 'books', 'other')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('paid', 'pending', 'late')),
  date DATE NOT NULL,
  notes TEXT,
  installment_ids UUID[] DEFAULT '{}',
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  deleted BOOLEAN DEFAULT FALSE
);

-- أعمدة مضافة للإصدارات القائمة (CREATE TABLE IF NOT EXISTS مش بيعدّل جدول موجود)
ALTER TABLE payments ADD COLUMN IF NOT EXISTS group_id UUID REFERENCES groups(id) ON DELETE SET NULL;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS installment_ids UUID[] DEFAULT '{}';

-- Attendance table
CREATE TABLE IF NOT EXISTS attendance (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  student_id UUID REFERENCES students(id) ON DELETE CASCADE,
  group_id UUID REFERENCES groups(id) ON DELETE CASCADE,
  date DATE NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('present', 'absent', 'late', 'excused')),
  check_in_time TIME,
  check_out_time TIME,
  notes TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Users table
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'teacher' CHECK (role IN ('admin', 'teacher')),
  teacher_id UUID REFERENCES teachers(id) ON DELETE SET NULL,
  must_change_password BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  deleted BOOLEAN DEFAULT FALSE
);

-- Settings table
CREATE TABLE IF NOT EXISTS settings (
  id TEXT PRIMARY KEY DEFAULT 'main',
  center_name TEXT DEFAULT 'EduCenter Pro',
  address TEXT,
  phone TEXT,
  email TEXT,
  academic_year TEXT,
  currency TEXT DEFAULT 'EGP',
  primary_color TEXT DEFAULT '#6366f1',
  font_size TEXT DEFAULT 'md' CHECK (font_size IN ('sm', 'md', 'lg')),
  dark_mode BOOLEAN DEFAULT FALSE,
  notify_new_student BOOLEAN DEFAULT TRUE,
  notify_absence BOOLEAN DEFAULT TRUE,
  notify_late_payment BOOLEAN DEFAULT TRUE
);

-- Expenses table
CREATE TABLE IF NOT EXISTS expenses (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  category TEXT NOT NULL CHECK (category IN ('salaries', 'bills', 'maintenance', 'purchases', 'rent', 'other')),
  amount DECIMAL(10,2) NOT NULL,
  description TEXT NOT NULL,
  date DATE NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  deleted BOOLEAN DEFAULT FALSE
);

-- Exams table
CREATE TABLE IF NOT EXISTS exams (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name TEXT NOT NULL,
  group_id UUID REFERENCES groups(id) ON DELETE CASCADE,
  date DATE NOT NULL,
  max_grade INTEGER DEFAULT 100,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  deleted BOOLEAN DEFAULT FALSE
);

-- Grades table
CREATE TABLE IF NOT EXISTS grades (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  exam_id UUID REFERENCES exams(id) ON DELETE CASCADE,
  student_id UUID REFERENCES students(id) ON DELETE CASCADE,
  grade DECIMAL(5,2) NOT NULL,
  notes TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Inventory table
CREATE TABLE IF NOT EXISTS inventory (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('book', 'handout', 'other')),
  cost_price DECIMAL(10,2) DEFAULT 0,
  sell_price DECIMAL(10,2) DEFAULT 0,
  stock INTEGER DEFAULT 0,
  course_id UUID REFERENCES courses(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  deleted BOOLEAN DEFAULT FALSE
);

-- Inventory Transactions table
CREATE TABLE IF NOT EXISTS inventory_transactions (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  item_id UUID REFERENCES inventory(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('in', 'out')),
  quantity INTEGER NOT NULL,
  price DECIMAL(10,2) DEFAULT 0,
  student_id UUID REFERENCES students(id) ON DELETE SET NULL,
  date DATE NOT NULL DEFAULT CURRENT_DATE,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Enrollments table (Single Source of Truth for student-group relationship)
CREATE TABLE IF NOT EXISTS enrollments (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  student_id UUID REFERENCES students(id) ON DELETE CASCADE,
  group_id UUID REFERENCES groups(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'transferred', 'dropped', 'completed')),
  enrolled_at TIMESTAMPTZ DEFAULT NOW(),
  dropped_at TIMESTAMPTZ,
  drop_reason TEXT,
  start_session INTEGER,
  transferred_to_group_id UUID REFERENCES groups(id) ON DELETE SET NULL,
  initial_payment DECIMAL(10,2) DEFAULT 0,
  notes TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  deleted BOOLEAN DEFAULT FALSE
);

-- ملاحظة: القيد الفريد (student_id, group_id) اتشال لأن التحويل بين المجموعات
-- بيخلي الطالب ممكن يكون ليه أك من سجل تعليم لنفس المجموعة عبر الوقت
-- (واحد قديم بحالة transferred/dropped وواحد نشط).
-- البديل: قيد فريد جزئي على التسجيلات النشطة فقط.
-- لا قيد فريد على التسجيلات النشطة: بيانات تاريخية ممكن يكون فيها تكرار،
-- ومنع التكرار مسؤولية العميل، والقيد هنا كان بيفشّل المزامنة بس.

-- أعمدة مضافة للإصدارات القائمة
ALTER TABLE enrollments ADD COLUMN IF NOT EXISTS start_session INTEGER;
ALTER TABLE enrollments ADD COLUMN IF NOT EXISTS transferred_to_group_id UUID REFERENCES groups(id) ON DELETE SET NULL;

-- Installments table (الأقساط/المستحقات — وحدة الدين الحقيقية لكل تسجيل)
CREATE TABLE IF NOT EXISTS installments (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  student_id UUID REFERENCES students(id) ON DELETE CASCADE,
  group_id UUID REFERENCES groups(id) ON DELETE CASCADE,
  enrollment_id UUID REFERENCES enrollments(id) ON DELETE SET NULL,
  period_index INTEGER NOT NULL DEFAULT 1,
  period_label TEXT,
  amount DECIMAL(10,2) NOT NULL DEFAULT 0,
  paid_amount DECIMAL(10,2) NOT NULL DEFAULT 0,
  due_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('paid', 'partial', 'pending', 'late', 'cancelled')),
  notes TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  deleted BOOLEAN DEFAULT FALSE
);

-- Backups metadata table
CREATE TABLE IF NOT EXISTS backups (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  backup_date TIMESTAMPTZ DEFAULT NOW(),
  size_bytes BIGINT DEFAULT 0,
  status TEXT DEFAULT 'success',
  data_snapshot JSONB,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- =====================================================
-- الفهارس للأداء
-- =====================================================

CREATE INDEX IF NOT EXISTS idx_students_status ON students(status) WHERE deleted = FALSE;
CREATE INDEX IF NOT EXISTS idx_students_parent_phone ON students(parent_phone) WHERE deleted = FALSE;
CREATE INDEX IF NOT EXISTS idx_students_name ON students(name) WHERE deleted = FALSE;
CREATE INDEX IF NOT EXISTS idx_teachers_status ON teachers(status) WHERE deleted = FALSE;
CREATE INDEX IF NOT EXISTS idx_teachers_name ON teachers(name) WHERE deleted = FALSE;
CREATE INDEX IF NOT EXISTS idx_groups_course ON groups(course_id) WHERE deleted = FALSE;
CREATE INDEX IF NOT EXISTS idx_groups_teacher ON groups(teacher_id) WHERE deleted = FALSE;
CREATE INDEX IF NOT EXISTS idx_groups_status ON groups(status) WHERE deleted = FALSE;
CREATE INDEX IF NOT EXISTS idx_payments_student ON payments(student_id) WHERE deleted = FALSE;
CREATE INDEX IF NOT EXISTS idx_payments_status ON payments(status) WHERE deleted = FALSE;
CREATE INDEX IF NOT EXISTS idx_payments_date ON payments(date) WHERE deleted = FALSE;
CREATE INDEX IF NOT EXISTS idx_attendance_student ON attendance(student_id);
CREATE INDEX IF NOT EXISTS idx_attendance_group_date ON attendance(group_id, date);
CREATE INDEX IF NOT EXISTS idx_expenses_category ON expenses(category) WHERE deleted = FALSE;
CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(date) WHERE deleted = FALSE;
CREATE INDEX IF NOT EXISTS idx_exams_group ON exams(group_id) WHERE deleted = FALSE;
CREATE INDEX IF NOT EXISTS idx_grades_exam ON grades(exam_id);
CREATE INDEX IF NOT EXISTS idx_grades_student ON grades(student_id);
CREATE INDEX IF NOT EXISTS idx_inventory_type ON inventory(type) WHERE deleted = FALSE;
CREATE INDEX IF NOT EXISTS idx_inventory_course ON inventory(course_id) WHERE deleted = FALSE;
CREATE INDEX IF NOT EXISTS idx_inventory_transactions_item ON inventory_transactions(item_id);
CREATE INDEX IF NOT EXISTS idx_inventory_transactions_date ON inventory_transactions(date);
CREATE INDEX IF NOT EXISTS idx_enrollments_student ON enrollments(student_id) WHERE deleted = FALSE;
CREATE INDEX IF NOT EXISTS idx_enrollments_group ON enrollments(group_id) WHERE deleted = FALSE;
CREATE INDEX IF NOT EXISTS idx_enrollments_status ON enrollments(status) WHERE deleted = FALSE;
CREATE INDEX IF NOT EXISTS idx_enrollments_student_group ON enrollments(student_id, group_id) WHERE deleted = FALSE;
CREATE INDEX IF NOT EXISTS idx_installments_student ON installments(student_id) WHERE deleted = FALSE;
CREATE INDEX IF NOT EXISTS idx_installments_group ON installments(group_id) WHERE deleted = FALSE;
CREATE INDEX IF NOT EXISTS idx_installments_status ON installments(status) WHERE deleted = FALSE;
CREATE INDEX IF NOT EXISTS idx_installments_due_date ON installments(due_date) WHERE deleted = FALSE;
CREATE INDEX IF NOT EXISTS idx_installments_student_group ON installments(student_id, group_id) WHERE deleted = FALSE;

-- =====================================================
-- البيانات الافتراضية
-- =====================================================

-- مستخدمو النظام محليون في IndexedDB (bcrypt) ومش بيتزامنوا، فمفيش مستخدم
-- افتراضي بكلمة مرور معروفة هنا. أول تشغيل بينشئ `admin` بكلمة مرور عشوائية
-- بتتعرض مرة واحدة على شاشة الدخول (src/services/bootstrap.ts).

-- لا صف إعدادات افتراضي هنا: مفتاح settings مركّب (id, tenant_id) وصف
-- بلا tenant مالوش معنى؛ أول مزامنة من التطبيق بتنشئ صف المركز.

-- =====================================================
-- Row Level Security (RLS) — مُشدَّدة (2026-09)
-- =====================================================
-- ⚠️ مهم جداً — اقرأ قبل التشغيل:
--
-- 1) الملف ده بيعزل كل مركز بحساب Supabase Auth بتاعه: كل صف عليه `tenant_id`
--    والـ trigger بيجبره = `auth.uid()`، والسياسة بتسمح للمستخدم يقرا/يكتب
--    صفوفه هو بس. دور `anon` (والـ anon key المبني في كود العميل) مالوش أي
--    وصول: مفيش سياسة لدور anon، فكل قراءة/كتابة بترجع فاضية أو مرفوضة.
--
-- 2) **مفيش Anonymous Sign-In**. التطبيق بيعمل تسجيل دخول بحساب المركز نفسه
--    (بريد + كلمة مرور) — `ensureCloudSession()` في `src/services/cloud/session.ts`.
--    اعمل المستخدم مرة واحدة من:
--       Supabase Dashboard → Authentication → Users → Add user
--    وأدخل بريده وكلمة مروره في الإعدادات → التخزين السحابي.
--    متفعّلش Anonymous Sign-Ins؛ الملف ده مش محتاجها ومش بيسمح بها.
--
-- 3) جدول `users` **مقفول بالكامل** (RLS شغال ومن غير أي سياسة = رفض الكل).
--    مستخدمو النظام وكلمات مرورهم محليين في IndexedDB ومالهمش داعي في السحابة.
--
-- 4) السياسات هنا idempotent: تعمل DROP POLICY IF EXISTS قبل CREATE، فتنفع
--    تشغّل الملف أكتر من مرة من غير أخطاء.
--
-- 5) لحد ما قسم «عزل المستأجرين» تحت يتنفّذ، الجداول بتفضل RLS مفعّل **بدون
--    سياسات** = رفض الكل. مفيش لحظة في الملف الجداول فيها مفتوحة.
-- =====================================================

ALTER TABLE students ENABLE ROW LEVEL SECURITY;
ALTER TABLE teachers ENABLE ROW LEVEL SECURITY;
ALTER TABLE courses ENABLE ROW LEVEL SECURITY;
ALTER TABLE groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE attendance ENABLE ROW LEVEL SECURITY;
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE exams ENABLE ROW LEVEL SECURITY;
ALTER TABLE grades ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE enrollments ENABLE ROW LEVEL SECURITY;
ALTER TABLE installments ENABLE ROW LEVEL SECURITY;
ALTER TABLE backups ENABLE ROW LEVEL SECURITY;

-- إزالة السياسات القديمة المفتوحة (لو المشروع متعمل قبل كده)
DROP POLICY IF EXISTS "app_all_students" ON students;
DROP POLICY IF EXISTS "app_all_teachers" ON teachers;
DROP POLICY IF EXISTS "app_all_courses" ON courses;
DROP POLICY IF EXISTS "app_all_groups" ON groups;
DROP POLICY IF EXISTS "app_all_payments" ON payments;
DROP POLICY IF EXISTS "app_all_attendance" ON attendance;
DROP POLICY IF EXISTS "app_all_users" ON users;
DROP POLICY IF EXISTS "app_all_settings" ON settings;
DROP POLICY IF EXISTS "app_all_expenses" ON expenses;
DROP POLICY IF EXISTS "app_all_exams" ON exams;
DROP POLICY IF EXISTS "app_all_grades" ON grades;
DROP POLICY IF EXISTS "app_all_inventory" ON inventory;
DROP POLICY IF EXISTS "app_all_inventory_transactions" ON inventory_transactions;
DROP POLICY IF EXISTS "app_all_enrollments" ON enrollments;
DROP POLICY IF EXISTS "app_all_installments" ON installments;
DROP POLICY IF EXISTS "app_all_backups" ON backups;

-- مفيش سياسات مفتوحة هنا خالص: الجداول بتفضل RLS مفعّل بدون سياسات (رفض الكل)
-- لحد ما قسم «عزل المستأجرين» تحت يضيف `tenant_iso_*` (tenant_id = auth.uid()).


-- جدول `users`: مقفول بالكامل (مفيش سياسة = RLS بيرفض كل حاجة).
-- كلمات مرور النظام المحلي مش بتترفع للسحابة إطلاقاً (شوف CLOUD_TABLES في
-- src/lib/storage.ts). لو محتاج تخزن مستخدمين في السحابة مستقبلاً، استخدم
-- Supabase Auth + جدول `app_users` في القسم الأخير.

-- =====================================================
-- Functions & Triggers
-- =====================================================
-- =====================================================
-- Functions & Triggers
-- =====================================================

-- updated_at ملك العميل (last-write-wins بين الأجهزة): تريجر السيرفر كان
-- بيكتب فوقه بوقت الرفع، فالتنزيل بعدها يطغى على تعديلات محلية أحدث
-- فعلياً. بنشيل تريجرز الكتابة فوق updated_at (idempotent)، وختم السيرفر
-- المنفصل server_updated_at بيضاف في آخر الملف للتشخيص/المقارنة.
CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DO $$
DECLARE t TEXT;
BEGIN
  FOR t IN SELECT unnest(ARRAY[
    'students','teachers','courses','groups','payments','users','expenses',
    'exams','inventory','enrollments','installments'
  ])
  LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', 'update_' || t || '_updated_at', t);
    END IF;
  END LOOP;
END $$;

-- أدوار متعددة ووصول موبايل المالك: شوف docs/migrations/20261018_owner_mobile_realtime.sql
-- (بيتضمّن تلقائياً في زر نسخ الـ Schema في الإعدادات بعد الملف ده).

-- =====================================================
-- 🔐 عزل المستأجرين (TENANT ISOLATION) — نسخة 2026-09
-- =====================================================
-- الهدف: قفل قاعدة البيانات بحساب Supabase Auth واحد لكل مركز (tenant).
-- كل صف بيتوسم تلقائياً بـ tenant_id = auth.uid() عن طريق trigger في القاعدة
-- (مش من العميل — فمستحيل مستخدم يكتب tenant_id بتاع حد تاني)، والسياسات
-- بتسمح لصاحب الصف هو الوحيد بقراءته/تعديله.
--
-- ⚠️ خطوات التشغيل (مرة واحدة):
--   1) فعّل تسجيل الدخول بالبريد/كلمة المرور:
--      Supabase Dashboard → Authentication → Providers → Email → ON
--      (واقفل "Confirm email" أو أكّد بريدك عشان تقدر تعمل sign in).
--   2) اعمل مستخدم/حساب واحد للمركز: Authentication → Users → Add user.
--   3) شغّل هذا الملف كاملاً في SQL Editor (idempotent — يتشغل بأمان أكتر من مرة).
--   4) في التطبيق: الإعدادات → التخزين السحابي → ضع البريد وكلمة المرور
--      واعمل "رفع للنسخة الاحتياطية" (أول رفعة هتوسم كل بياناتك بحسابك).
--
-- بعد التفعيل: الـ anon key مبني في الكود لكنه من غير جلسة مصادق عليها =
-- مرفوض تماماً (مفيش أي سياسة لدور anon). دور anonymous السابق اتشال.
-- =====================================================

-- 1) العمود tenant_id على كل الجداول القابلة للمزامنة (ما عدا users: مقفول أصلاً)
DO $$
DECLARE t TEXT;
BEGIN
  FOR t IN SELECT unnest(ARRAY[
    'students','teachers','courses','groups','payments','attendance',
    'settings','expenses','exams','grades','inventory','inventory_transactions',
    'enrollments','installments','backups'
  ])
  LOOP
    EXECUTE format('ALTER TABLE %I ADD COLUMN IF NOT EXISTS tenant_id UUID', t);
  END LOOP;
END $$;

-- صفوف بلا tenant من عصر السياسات المفتوحة غير قابلة للوصول أصلاً تحت
-- RLS وبتعطّل upsert (الـ trigger يرفض نقلها). المحلي هو المصدر وأول
-- مزامنة بتعيد رفعها موسومة بحساب المركز، فبتتشال هنا بأمان.
DO $$
DECLARE t TEXT;
BEGIN
  FOR t IN SELECT unnest(ARRAY[
    'students','teachers','courses','groups','payments','attendance',
    'settings','expenses','exams','grades','inventory','inventory_transactions',
    'enrollments','installments'
  ])
  LOOP
    EXECUTE format('DELETE FROM public.%I WHERE tenant_id IS NULL', t);
  END LOOP;
END $$;

-- settings: مفتاحه 'main' لكل مركز، فنعزل بـ (id, tenant_id) بدل الـ id العام.
-- بنشيل الصفوف القديمة اللي من العصر المفتوح (tenant_id فاضي) — المحلي هو المصدر،
-- وأول رفعة بعد التفعيل هتعيد إنشاء صف الإعدادات الخاص بالمركز.
DELETE FROM settings WHERE tenant_id IS NULL;
ALTER TABLE settings DROP CONSTRAINT IF EXISTS settings_pkey;
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'settings_pkey'
  ) THEN
    ALTER TABLE settings ADD CONSTRAINT settings_pkey PRIMARY KEY (id, tenant_id);
  END IF;
END $$;

-- 2) دالة مشتركة: تجبر tenant_id = المستخدم المصادق عليه عند الإدراج،
--    وتمنع نقل الصف لمستأجر آخر عند التعديل.
CREATE OR REPLACE FUNCTION enforce_tenant_id()
RETURNS TRIGGER AS $$
DECLARE
  resolved_tenant UUID := auth.uid();
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'لا توجد جلسة مصادق عليها — ممنوع الوصول';
  END IF;
  -- لو ترحيل owner-mobile مطبّق، الـ tenant بييجي من العضوية (حساب
  -- center_sync ممكن يكون uid مختلف عن tenant المركز). إعادة تشغيل الملف
  -- ده بعد الترحيل ما بترجعش بالدالة للنسخة القديمة.
  IF to_regclass('public.center_memberships') IS NOT NULL THEN
    SELECT cm.tenant_id INTO resolved_tenant
      FROM public.center_memberships cm WHERE cm.user_id = auth.uid();
    resolved_tenant := COALESCE(resolved_tenant, auth.uid());
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.tenant_id := resolved_tenant;
  ELSIF TG_OP = 'UPDATE' THEN
    IF OLD.tenant_id IS DISTINCT FROM resolved_tenant THEN
      RAISE EXCEPTION 'لا يمكن نقل صف بين المراكز';
    END IF;
    NEW.tenant_id := OLD.tenant_id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

-- 3) ربط الـ trigger بكل الجداول (idempotent)
DO $$
DECLARE t TEXT;
BEGIN
  FOR t IN SELECT unnest(ARRAY[
    'students','teachers','courses','groups','payments','attendance',
    'settings','expenses','exams','grades','inventory','inventory_transactions',
    'enrollments','installments','backups'
  ])
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_set_tenant_%I ON %I', t, t);
    EXECUTE format(
      'CREATE TRIGGER trg_set_tenant_%I BEFORE INSERT OR UPDATE ON %I
         FOR EACH ROW EXECUTE FUNCTION enforce_tenant_id()', t, t);
  END LOOP;
END $$;

-- 4) إزالة السياسات القديمة المفتوحة (app_sync_*) واستبدالها بسياسات معزولة
DO $$
DECLARE t TEXT;
BEGIN
  FOR t IN SELECT unnest(ARRAY[
    'students','teachers','courses','groups','payments','attendance',
    'settings','expenses','exams','grades','inventory','inventory_transactions',
    'enrollments','installments','backups'
  ])
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', 'app_sync_'||t, t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', 'app_all_'||t, t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', 'tenant_iso_'||t, t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR ALL TO authenticated
         USING (tenant_id = auth.uid())
         WITH CHECK (tenant_id = auth.uid())',
      'tenant_iso_'||t, t);
  END LOOP;
END $$;

-- users: يظل مقفولاً بالكامل (RLS مفعّل، لا سياسات = رفض الكل). كلمات السر
-- الخاصة بالنظام محلية (IndexedDB) ولا تُزامَن.

-- =====================================================
-- 🧩 استكمال الجداول المزامَنة الناقصة — نسخة 2026-09
-- =====================================================
-- الجداول دي مستخدمة في التطبيق (شوف CLOUD_TABLES في src/lib/storage.ts) لكنها
-- كانت ناقصة من ملف الـ schema، فالمزامنة كانت بتفشل في رفعها والنسخة السحابية
-- ناقصة. بنضيفها هنا **معزولة من أول يوم**: tenant_id + RLS + trigger + سياسة
-- tenant_iso مباشرةً، بلا قيود FK/CHECK (مرنة) حتى لا تفشل بترتيب الجداول أو
-- ببيانات محلية. الأعمدة بصيغة snake_case المطابقة لما يرسله العميل.
-- ملاحظة: المعرّفات TEXT (العميل يولّد nanoid/string) وليست UUID.
-- =====================================================

-- المرتّبات الشهرية للمدرسين
CREATE TABLE IF NOT EXISTS payroll (
  id TEXT,
  teacher_id TEXT, teacher_name TEXT, period TEXT, model TEXT,
  base DECIMAL(12,2) DEFAULT 0, base_label TEXT,
  gross DECIMAL(12,2) DEFAULT 0, deductions DECIMAL(12,2) DEFAULT 0,
  advances DECIMAL(12,2) DEFAULT 0, net DECIMAL(12,2) DEFAULT 0,
  paid_amount DECIMAL(12,2) DEFAULT 0, status TEXT,
  lines JSONB DEFAULT '[]', expense_id TEXT, notes TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW(),
  deleted BOOLEAN DEFAULT FALSE,
  tenant_id UUID NOT NULL
);

-- سلف/عهد المدرسين
CREATE TABLE IF NOT EXISTS teacher_advances (
  id TEXT,
  teacher_id TEXT, amount DECIMAL(12,2) DEFAULT 0, date TEXT, reason TEXT,
  notes TEXT, settled_in_period TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW(),
  deleted BOOLEAN DEFAULT FALSE,
  tenant_id UUID NOT NULL
);

-- المرتجعات
CREATE TABLE IF NOT EXISTS refunds (
  id TEXT,
  student_id TEXT, payment_id TEXT, group_id TEXT,
  amount DECIMAL(12,2) DEFAULT 0, reason TEXT, method TEXT, date TEXT,
  user_id TEXT, username TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW(),
  deleted BOOLEAN DEFAULT FALSE,
  tenant_id UUID NOT NULL
);

-- ورديات تقفيل الخزينة
CREATE TABLE IF NOT EXISTS cashbox_sessions (
  id TEXT,
  date TEXT, status TEXT, opened_at TEXT, opened_by TEXT, opened_by_name TEXT,
  opening_balance DECIMAL(12,2) DEFAULT 0, closed_at TEXT, closed_by TEXT,
  closed_by_name TEXT, expected_cash DECIMAL(12,2), counted_cash DECIMAL(12,2),
  difference DECIMAL(12,2), by_method JSONB DEFAULT '{}',
  close_snapshot JSONB, reopen_log JSONB DEFAULT '[]', notes TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW(),
  deleted BOOLEAN DEFAULT FALSE,
  tenant_id UUID NOT NULL
);

-- جداول message_templates/message_logs (WhatsApp legacy) لا تُنشأ في
-- التثبيتات الجديدة ولا تتزامن؛ الموجود منها في مشروعات قديمة بيتقفل
-- في آخر الملف (RLS بلا سياسات + سحب الصلاحيات) من غير حذف بياناته.

-- قائمة انتظار المجموعات المكتملة
CREATE TABLE IF NOT EXISTS waitlist (
  id TEXT,
  group_id TEXT, student_id TEXT, added_at TEXT, priority INTEGER DEFAULT 0,
  notes TEXT, status TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW(),
  deleted BOOLEAN DEFAULT FALSE,
  tenant_id UUID NOT NULL
);

-- سجل التدقيق/المراجعة
CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT,
  user_id TEXT, username TEXT, action TEXT, entity TEXT, entity_id TEXT,
  details TEXT, timestamp TEXT, ip TEXT,
  tenant_id UUID NOT NULL
);

-- عدّادات تسلسلية (ترقيم الإيصالات) — مفتاحه 'receipts' لكل مركز
CREATE TABLE IF NOT EXISTS counters (
  id TEXT,
  value INTEGER DEFAULT 0,
  -- دفتر دفعات الاستيراد بيتحفظ في نفس الجدول (import-batch:*)
  kind TEXT, fingerprint TEXT, source TEXT, status TEXT, actor_id TEXT,
  created JSONB, patched JSONB, enrollment_ids JSONB, batch_id TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW(),
  tenant_id UUID NOT NULL
);

-- RLS + trigger + سياسة عزل لكل الجداول الجديدة (idempotent)
DO $$
DECLARE t TEXT;
BEGIN
  FOR t IN SELECT unnest(ARRAY[
    'payroll','teacher_advances','refunds','cashbox_sessions',
    'waitlist','audit_logs','counters'
  ])
  LOOP
    -- مفتاح مركّب (id, tenant_id) فريد عبر المستأجرين (id لوحده يتكرر عبر المراكز)
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT IF EXISTS %I', t, t||'_pkey');
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I PRIMARY KEY (id, tenant_id)',
                   t, t||'_pkey');
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP TRIGGER IF EXISTS trg_set_tenant_%I ON %I', t, t);
    EXECUTE format(
      'CREATE TRIGGER trg_set_tenant_%I BEFORE INSERT OR UPDATE ON %I
         FOR EACH ROW EXECUTE FUNCTION enforce_tenant_id()', t, t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', 'tenant_iso_'||t, t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR ALL TO authenticated
         USING (tenant_id = auth.uid())
         WITH CHECK (tenant_id = auth.uid())',
      'tenant_iso_'||t, t);
  END LOOP;
END $$;

-- =====================================================
-- أعمدة العميل الكاملة (مرآة CLOUD_COLUMN_ALLOWLIST في العميل)
-- =====================================================
-- العميل بيرسل بس أعمدة allowlist، وكل عمود فيها لازم يكون موجود هنا
-- وإلا upsert الجدول يفشل. القسم ده idempotent وبيصلّح المشروعات القائمة.
ALTER TABLE students ADD COLUMN IF NOT EXISTS school TEXT;
ALTER TABLE students ADD COLUMN IF NOT EXISTS grade_level TEXT;
ALTER TABLE students ADD COLUMN IF NOT EXISTS source TEXT;
ALTER TABLE students ADD COLUMN IF NOT EXISTS parent_name TEXT;
ALTER TABLE students ADD COLUMN IF NOT EXISTS code TEXT;
ALTER TABLE students ADD COLUMN IF NOT EXISTS sibling_ids TEXT[] DEFAULT '{}';
ALTER TABLE courses ADD COLUMN IF NOT EXISTS sessions_per_month INTEGER;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS method TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS collected_by TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS collected_by_name TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS receipt_no TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS voided BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS voided_at TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS void_reason TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS voided_by TEXT;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS group_id TEXT;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS recurring TEXT;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS attachment TEXT;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS attachment_name TEXT;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS reference TEXT;
ALTER TABLE enrollments ADD COLUMN IF NOT EXISTS price_override DECIMAL(12,2);
ALTER TABLE enrollments ADD COLUMN IF NOT EXISTS discount_amount DECIMAL(12,2);
ALTER TABLE enrollments ADD COLUMN IF NOT EXISTS discount_percent DECIMAL(12,2);
ALTER TABLE enrollments ADD COLUMN IF NOT EXISTS discount_reason TEXT;
ALTER TABLE enrollments ADD COLUMN IF NOT EXISTS is_trial BOOLEAN DEFAULT FALSE;
ALTER TABLE enrollments ADD COLUMN IF NOT EXISTS renewal_count INTEGER DEFAULT 0;
ALTER TABLE enrollments ADD COLUMN IF NOT EXISTS renewed_at TEXT;
ALTER TABLE enrollments ADD COLUMN IF NOT EXISTS renewals JSONB DEFAULT '[]';
ALTER TABLE cashbox_sessions ADD COLUMN IF NOT EXISTS close_snapshot JSONB;
ALTER TABLE cashbox_sessions ADD COLUMN IF NOT EXISTS reopen_log JSONB DEFAULT '[]';
ALTER TABLE counters ADD COLUMN IF NOT EXISTS kind TEXT;
ALTER TABLE counters ADD COLUMN IF NOT EXISTS fingerprint TEXT;
ALTER TABLE counters ADD COLUMN IF NOT EXISTS source TEXT;
ALTER TABLE counters ADD COLUMN IF NOT EXISTS status TEXT;
ALTER TABLE counters ADD COLUMN IF NOT EXISTS actor_id TEXT;
ALTER TABLE counters ADD COLUMN IF NOT EXISTS created JSONB;
ALTER TABLE counters ADD COLUMN IF NOT EXISTS patched JSONB;
ALTER TABLE counters ADD COLUMN IF NOT EXISTS enrollment_ids JSONB;
ALTER TABLE counters ADD COLUMN IF NOT EXISTS batch_id TEXT;
ALTER TABLE counters ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE settings ADD COLUMN IF NOT EXISTS due_day_of_month INTEGER;
ALTER TABLE settings ADD COLUMN IF NOT EXISTS grace_days INTEGER;
ALTER TABLE settings ADD COLUMN IF NOT EXISTS sessions_per_month INTEGER;
ALTER TABLE settings ADD COLUMN IF NOT EXISTS subject_prices JSONB;
ALTER TABLE settings ADD COLUMN IF NOT EXISTS receipt_prefix TEXT;
ALTER TABLE settings ADD COLUMN IF NOT EXISTS receipt_footer TEXT;
ALTER TABLE settings ADD COLUMN IF NOT EXISTS receipt_layout TEXT;
ALTER TABLE settings ADD COLUMN IF NOT EXISTS logo TEXT;
ALTER TABLE settings ADD COLUMN IF NOT EXISTS notify_upcoming_due BOOLEAN DEFAULT TRUE;
ALTER TABLE settings ADD COLUMN IF NOT EXISTS upcoming_due_days INTEGER;
ALTER TABLE settings ADD COLUMN IF NOT EXISTS low_stock_threshold INTEGER;
ALTER TABLE settings ADD COLUMN IF NOT EXISTS custom_subjects JSONB;
ALTER TABLE settings ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE settings ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

-- أعمدة tombstone/توقيت موحدة لكل جدول متزامن
DO $$
DECLARE t TEXT;
BEGIN
  FOR t IN SELECT unnest(ARRAY[
    'students','teachers','courses','groups','payments','attendance','expenses',
    'exams','grades','enrollments','installments','refunds','inventory',
    'inventory_transactions','payroll','teacher_advances','cashbox_sessions','waitlist'
  ])
  LOOP
    EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS deleted BOOLEAN DEFAULT FALSE', t);
    EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS deleted_at TEXT', t);
    EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS deleted_by TEXT', t);
    EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW()', t);
    EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW()', t);
  END LOOP;
END $$;

-- ختم سيرفر منفصل (server_updated_at): ساعة واحدة مرجعية للتشخيص ومقارنة
-- الحداثة، من غير ما يلمس updated_at بتاع العميل.
CREATE OR REPLACE FUNCTION stamp_server_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.server_updated_at := clock_timestamp();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DO $$
DECLARE t TEXT;
BEGIN
  FOR t IN SELECT unnest(ARRAY[
    'students','teachers','courses','groups','payments','attendance','expenses',
    'exams','grades','enrollments','installments','refunds','inventory',
    'inventory_transactions','payroll','teacher_advances','cashbox_sessions',
    'waitlist','audit_logs','counters','settings'
  ])
  LOOP
    EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS server_updated_at TIMESTAMPTZ', t);
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', 'trg_server_stamp_' || t, t);
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE INSERT OR UPDATE ON public.%I
         FOR EACH ROW EXECUTE FUNCTION stamp_server_updated_at()',
      'trg_server_stamp_' || t, t);
  END LOOP;
END $$;

-- صلاحيات الدور (Supabase يمنحها تلقائياً للجداول القديمة؛ نضيفها للجديدة)
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
GRANT USAGE ON SCHEMA public TO authenticated;

-- =====================================================
-- 2026-09-24: إعداد نسب المدرسين وكشوف المرتبات وسندات صرفها
-- =====================================================
-- مرتبات المدرسين: شغّل مرة واحدة في Supabase SQL Editor للمشروعات القائمة.
-- آمن لإعادة التنفيذ، ولا يغيّر أي رواتب أو نسب سابقة ولا سياسات عزل المراكز.
-- subscription_percentage = قيمة الاشتراك كاملة، percentage = المحصّل (السلوك القديم).
ALTER TABLE teachers ADD COLUMN IF NOT EXISTS pay_model TEXT;
ALTER TABLE teachers ADD COLUMN IF NOT EXISTS pay_rate DECIMAL(12,2);
ALTER TABLE teachers ADD COLUMN IF NOT EXISTS pay_notes TEXT;

-- لقطة النسبة وقت اعتماد كشف الشهر؛ تفصيل الطلاب محفوظ داخل lines (JSONB).
ALTER TABLE payroll ADD COLUMN IF NOT EXISTS rate DECIMAL(12,2);

-- ربط كل دفعة راتب بسند صرف مستقل، ودعم الصرف الجزئي.
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS payroll_id TEXT;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS teacher_id TEXT;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS user_id TEXT;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS username TEXT;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS method TEXT;
CREATE INDEX IF NOT EXISTS idx_expenses_payroll ON expenses(payroll_id);

-- =====================================================
-- 🔒 قفل نهائي: users وجداول WhatsApp القديمة + سحب anon
-- =====================================================
-- بعد أي GRANT فوق: جدول users (hashes محلية) وmessage_* (legacy) مقفولين
-- تماماً — RLS بلا أي سياسة وسحب كل الصلاحيات من anon/authenticated.
-- البيانات الموجودة ما بتتمسحش، بس ما عادتش قابلة للوصول عبر API.
DO $$
DECLARE t TEXT; policy_name TEXT;
BEGIN
  FOR t IN SELECT unnest(ARRAY['users','message_templates','message_logs'])
  LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
      FOR policy_name IN
        SELECT p.policyname FROM pg_policies p
        WHERE p.schemaname = 'public' AND p.tablename = t
      LOOP
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', policy_name, t);
      END LOOP;
      EXECUTE format('REVOKE ALL ON public.%I FROM anon, authenticated', t);
    END IF;
  END LOOP;
  -- anon مالوش أي وصول للجداول المتزامنة (RLS بيرفضه أصلاً، وده دفاع إضافي)
  FOR t IN SELECT unnest(ARRAY[
    'students','teachers','courses','groups','payments','attendance','expenses',
    'exams','grades','enrollments','installments','refunds','inventory',
    'inventory_transactions','payroll','teacher_advances','cashbox_sessions',
    'waitlist','audit_logs','counters','settings','backups'
  ])
  LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON public.%I FROM anon', t);
    END IF;
  END LOOP;
END $$;
