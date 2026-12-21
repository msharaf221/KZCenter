-- مرتبات المدرسين: شغّل في Supabase SQL Editor للمشروعات القائمة بعد
-- supabase_schema.sql. آمن لإعادة التنفيذ، ولو جدول لسه مش موجود بيعدّيه
-- بدل ما يوقف، ولا يغيّر أي رواتب أو نسب سابقة ولا سياسات عزل المراكز.
-- subscription_percentage = قيمة الاشتراك كاملة، percentage = المحصّل (السلوك القديم).
DO $$
BEGIN
  IF to_regclass('public.teachers') IS NOT NULL THEN
    ALTER TABLE public.teachers ADD COLUMN IF NOT EXISTS pay_model TEXT;
    ALTER TABLE public.teachers ADD COLUMN IF NOT EXISTS pay_rate DECIMAL(12,2);
    ALTER TABLE public.teachers ADD COLUMN IF NOT EXISTS pay_notes TEXT;
  END IF;
  -- لقطة النسبة وقت اعتماد كشف الشهر؛ تفصيل الطلاب محفوظ داخل lines (JSONB).
  IF to_regclass('public.payroll') IS NOT NULL THEN
    ALTER TABLE public.payroll ADD COLUMN IF NOT EXISTS rate DECIMAL(12,2);
  END IF;
  -- ربط كل دفعة راتب بسند صرف مستقل، ودعم الصرف الجزئي.
  IF to_regclass('public.expenses') IS NOT NULL THEN
    ALTER TABLE public.expenses ADD COLUMN IF NOT EXISTS payroll_id TEXT;
    ALTER TABLE public.expenses ADD COLUMN IF NOT EXISTS teacher_id TEXT;
    ALTER TABLE public.expenses ADD COLUMN IF NOT EXISTS user_id TEXT;
    ALTER TABLE public.expenses ADD COLUMN IF NOT EXISTS username TEXT;
    ALTER TABLE public.expenses ADD COLUMN IF NOT EXISTS method TEXT;
    CREATE INDEX IF NOT EXISTS idx_expenses_payroll ON public.expenses(payroll_id);
  END IF;
END $$;
