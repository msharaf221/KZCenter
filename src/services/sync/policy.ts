import type { TableName } from '../../data/stores';
import { CLOUD_TABLES } from '../../data/stores';
import { stripInternalCloud, stripSensitive, toSnakeCase, transformKeys } from '../../domain/sync/rows';

/**
 * جداول WhatsApp القديمة: الإرسال الآلي وبوابة ولي الأمر اتشالوا، والجداول
 * دي ما عادتش تتزامن ولا تترفع — البيانات المحلية القديمة بتفضل مكانها
 * وروابط wa.me اليدوية بس هي اللي باقية. أي entry قديم في الـ outbox
 * للجداول دي بيترمي عند أول flush.
 */
export const LEGACY_WHATSAPP_TABLES: readonly string[] = ['message_templates', 'message_logs'];

export function isLegacyWhatsAppTable(table: string): boolean {
  return LEGACY_WHATSAPP_TABLES.includes(table);
}

/**
 * الجداول اللي بتتزامن فعلاً، بترتيب الاعتماد (الأب قبل الابن) عشان
 * قيود FK في السحابة: طلاب/مدرسين/كورسات قبل مجموعات، والمجموعات قبل
 * دفعات/حضور/تسجيلات، والتسجيلات قبل الأقساط.
 */
export const SYNC_TABLES: TableName[] = CLOUD_TABLES.filter(table => !isLegacyWhatsAppTable(table));

/** ترتيب الاعتماد لكل جدول (لفرز الـ outbox قبل اختيار الدفعة) */
export const SYNC_TABLE_ORDER: ReadonlyMap<string, number> = new Map(
  SYNC_TABLES.map((table, index) => [table, index]),
);

/**
 * مفتاح التعارض (ON CONFLICT) لكل جدول عند الـ upsert.
 * الجداول اللي مفتاحها الأساسي مركّب (id, tenant_id) في السحابة تحتاج عمود
 * المستأجِر في هدف التعارض، لأن id لوحده يتكرر عبر المراكز. الجداول
 * القديمة مفتاحها id (UUID) فريد.
 */
export const CONFLICT_TARGET: Record<string, string> = {
  settings: 'id,tenant_id',
  counters: 'id,tenant_id',
  payroll: 'id,tenant_id',
  teacher_advances: 'id,tenant_id',
  refunds: 'id,tenant_id',
  cashbox_sessions: 'id,tenant_id',
  waitlist: 'id,tenant_id',
  audit_logs: 'id,tenant_id',
};

/** حجم الدفعة في الـ upsert (تجنّب طلبات ضخمة) */
export const UPSERT_BATCH = 400;

/** حد الصفوف في الطلب الواحد عند القراءة من Supabase */
export const PAGE_SIZE = 1000;

/** هل الجدول بيتزامن؟ (للاختبارات ولواجهة الإعدادات) */
export function isTableSynced(table: string): boolean {
  return SYNC_TABLES.includes(table as TableName);
}

/**
 * أعمدة السحابة المسموحة لكل جدول (snake_case) — مرآة supabase_schema.sql.
 * العميل كان بيرسل كل مفاتيح الصف، فأي حقل محلي جديد بلا عمود كان بيكسّر
 * الـ upsert كله. دلوقتي بس الأعمدة المعروفة بتتبعت، وأي حقل محلي إضافي
 * بيتحفظ محلياً بس لحد ما يبقى له عمود هنا وفي الـ SQL معاً (فيه اختبار
 * بيقارن القائمة دي بملفات الـ SQL).
 */
const TOMBSTONE = ['deleted', 'deleted_at', 'deleted_by'];
const STAMPS = ['created_at', 'updated_at'];

export const CLOUD_COLUMN_ALLOWLIST: Record<string, readonly string[]> = {
  students: [
    'id', 'name', 'age', 'gender', 'phone', 'parent_phone', 'avatar', 'notes', 'status',
    'total_paid', 'total_owed', 'enrolled_groups', 'school', 'grade_level', 'source',
    'parent_name', 'code', 'sibling_ids', ...STAMPS, ...TOMBSTONE,
  ],
  teachers: [
    'id', 'name', 'specialization', 'subject_ids', 'phone', 'email', 'salary', 'status',
    'avatar', 'notes', 'pay_model', 'pay_rate', 'pay_notes', ...STAMPS, ...TOMBSTONE,
  ],
  courses: [
    'id', 'name', 'category', 'description', 'subject_id', 'price', 'duration_months',
    'sessions_per_month', 'icon', 'color', 'levels', ...STAMPS, ...TOMBSTONE,
  ],
  groups: [
    'id', 'name', 'course_id', 'level_id', 'subject_id', 'teacher_id', 'schedule',
    'max_students', 'status', 'student_ids', 'price', ...STAMPS, ...TOMBSTONE,
  ],
  payments: [
    'id', 'student_id', 'course_id', 'group_id', 'amount', 'type', 'status', 'date', 'notes',
    'installment_ids', 'method', 'collected_by', 'collected_by_name', 'receipt_no',
    'voided', 'voided_at', 'void_reason', 'voided_by', ...STAMPS, ...TOMBSTONE,
  ],
  attendance: [
    'id', 'student_id', 'group_id', 'date', 'status', 'check_in_time', 'check_out_time',
    'notes', ...STAMPS, ...TOMBSTONE,
  ],
  expenses: [
    'id', 'category', 'amount', 'description', 'date', 'group_id', 'teacher_id', 'payroll_id',
    'user_id', 'username', 'method', 'recurring', 'attachment', 'attachment_name', 'reference',
    ...STAMPS, ...TOMBSTONE,
  ],
  exams: ['id', 'name', 'group_id', 'date', 'max_grade', ...STAMPS, ...TOMBSTONE],
  grades: ['id', 'exam_id', 'student_id', 'grade', 'notes', ...STAMPS, ...TOMBSTONE],
  enrollments: [
    'id', 'student_id', 'group_id', 'status', 'enrolled_at', 'dropped_at', 'drop_reason',
    'start_session', 'transferred_to_group_id', 'initial_payment', 'price_override',
    'discount_amount', 'discount_percent', 'discount_reason', 'is_trial', 'renewal_count',
    'renewed_at', 'renewals', 'notes', ...STAMPS, ...TOMBSTONE,
  ],
  installments: [
    'id', 'student_id', 'group_id', 'enrollment_id', 'period_index', 'period_label', 'amount',
    'paid_amount', 'due_date', 'status', 'notes', ...STAMPS, ...TOMBSTONE,
  ],
  refunds: [
    'id', 'student_id', 'payment_id', 'group_id', 'amount', 'reason', 'method', 'date',
    'user_id', 'username', ...STAMPS, ...TOMBSTONE,
  ],
  inventory: [
    'id', 'name', 'type', 'cost_price', 'sell_price', 'stock', 'course_id',
    ...STAMPS, ...TOMBSTONE,
  ],
  inventory_transactions: [
    'id', 'item_id', 'type', 'quantity', 'price', 'student_id', 'date', ...STAMPS, ...TOMBSTONE,
  ],
  payroll: [
    'id', 'teacher_id', 'teacher_name', 'period', 'model', 'rate', 'base', 'base_label',
    'gross', 'deductions', 'advances', 'net', 'paid_amount', 'status', 'lines', 'expense_id',
    'notes', ...STAMPS, ...TOMBSTONE,
  ],
  teacher_advances: [
    'id', 'teacher_id', 'amount', 'date', 'reason', 'notes', 'settled_in_period',
    ...STAMPS, ...TOMBSTONE,
  ],
  cashbox_sessions: [
    'id', 'date', 'status', 'opened_at', 'opened_by', 'opened_by_name', 'opening_balance',
    'closed_at', 'closed_by', 'closed_by_name', 'expected_cash', 'counted_cash', 'difference',
    'by_method', 'close_snapshot', 'reopen_log', 'notes', ...STAMPS, ...TOMBSTONE,
  ],
  waitlist: [
    'id', 'group_id', 'student_id', 'added_at', 'priority', 'notes', 'status',
    ...STAMPS, ...TOMBSTONE,
  ],
  audit_logs: ['id', 'user_id', 'username', 'action', 'entity', 'entity_id', 'details', 'timestamp', 'ip'],
  counters: [
    'id', 'value', 'kind', 'fingerprint', 'source', 'status', 'actor_id', 'created', 'patched',
    'enrollment_ids', 'batch_id', ...STAMPS,
  ],
  settings: [
    'id', 'center_name', 'address', 'phone', 'email', 'academic_year', 'currency',
    'primary_color', 'font_size', 'dark_mode', 'notify_new_student', 'notify_absence',
    'notify_late_payment', 'due_day_of_month', 'grace_days', 'sessions_per_month',
    'subject_prices', 'receipt_prefix', 'receipt_footer', 'receipt_layout', 'logo',
    'notify_upcoming_due', 'upcoming_due_days', 'low_stock_threshold', 'custom_subjects',
    ...STAMPS,
  ],
};

/**
 * تحويل صف محلي لصف سحابي: إزالة الحساس/الداخلي، snake_case، ثم allowlist
 * الأعمدة وإسقاط undefined (PostgREST بيعتبر المفتاح الناقص null في upsert
 * جماعي، فالـ undefined ما يتبعتش أصلاً).
 */
export function toCloudRow(table: string, row: Record<string, unknown>): Record<string, unknown> {
  const snake = transformKeys(stripSensitive(stripInternalCloud(row)), toSnakeCase);
  const allowed = CLOUD_COLUMN_ALLOWLIST[table];
  const entries = Object.entries(snake).filter(
    ([key, value]) => value !== undefined && (!allowed || allowed.includes(key)),
  );
  return Object.fromEntries(entries);
}

/**
 * تجميع صفوف upsert حسب مجموعة المفاتيح: PostgREST بيبني قائمة الأعمدة من
 * اتحاد مفاتيح الدفعة، والصف الناقص مفتاح بياخد null — وده ممكن يمسح قيمة
 * موجودة عند التعارض. كل مجموعة مفاتيح بتتبعت لوحدها فالمفتاح الغايب
 * يفضل غايب فعلاً وما يلمسش العمود.
 */
export function groupCloudBatch<T extends Record<string, unknown>>(rows: T[]): T[][] {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const signature = Object.keys(row).sort().join(',');
    const group = groups.get(signature) || [];
    group.push(row);
    groups.set(signature, group);
  }
  return [...groups.values()];
}
