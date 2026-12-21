import { requireRule } from '../errors';

export type BackupRow = Record<string, unknown> & { id: string };
export interface BackupPlan { tables: { store: string; rows: BackupRow[] }[]; settings?: BackupRow }
export const backupKey = (store: string) => store === 'inventory_transactions' ? 'inventoryTransactions' : store;

/** Only plain hex colors may reach print CSS / theme variables. */
export const HEX_COLOR_PATTERN = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
export const isSafeCssColor = (value: unknown): value is string =>
  typeof value === 'string' && HEX_COLOR_PATTERN.test(value.trim());

const MAX_ROWS_PER_STORE = 200_000;
const MAX_TOTAL_ROWS = 500_000;
const BCRYPT_PATTERN = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/;
const USER_ROLES = ['admin', 'secretary', 'accountant', 'supervisor', 'teacher'];
const PAYMENT_METHODS = ['cash', 'wallet', 'instapay', 'card', 'bank', 'other'];

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function assertRow(value: unknown, store: string): asserts value is BackupRow {
  requireRule(isObject(value) && typeof value.id === 'string' && value.id.length > 0, `سجل غير صالح في النسخة الاحتياطية: ${store}`);
}

type FieldKind = 'string' | 'number' | 'nonNegative' | 'boolean' | 'string[]' | 'object' | 'object[]';
interface StoreSpec {
  required?: string[];
  fields?: Record<string, FieldKind>;
  enums?: Record<string, readonly string[]>;
}

const COMMON: Record<string, FieldKind> = {
  createdAt: 'string', updatedAt: 'string', deleted: 'boolean', deletedAt: 'string', notes: 'string',
};
const spec = (partial: StoreSpec): StoreSpec => ({ ...partial, fields: { ...COMMON, ...partial.fields } });

const STORE_SPECS: Record<string, StoreSpec> = {
  students: spec({
    required: ['name'],
    fields: {
      name: 'string', age: 'nonNegative', phone: 'string', parentPhone: 'string', avatar: 'string',
      totalPaid: 'number', totalOwed: 'number', enrolledGroups: 'string[]', school: 'string',
      gradeLevel: 'string', source: 'string', parentName: 'string', code: 'string', siblingIds: 'string[]',
    },
    enums: { status: ['active', 'suspended', 'ended'], gender: ['male', 'female'] },
  }),
  teachers: spec({
    required: ['name'],
    fields: {
      name: 'string', specialization: 'string', subjectIds: 'string[]', phone: 'string', email: 'string',
      salary: 'nonNegative', payRate: 'nonNegative', payNotes: 'string', avatar: 'string',
    },
    enums: {
      status: ['active', 'vacation', 'suspended'],
      payModel: ['fixed', 'per_session', 'percentage', 'subscription_percentage', 'per_group', 'per_student'],
    },
  }),
  courses: spec({
    required: ['name'],
    fields: {
      name: 'string', category: 'string', description: 'string', subjectId: 'string', price: 'nonNegative',
      durationMonths: 'nonNegative', icon: 'string', color: 'string', levels: 'object[]', sessionsPerMonth: 'nonNegative',
    },
  }),
  groups: spec({
    required: ['name', 'courseId'],
    fields: {
      name: 'string', courseId: 'string', levelId: 'string', subjectId: 'string', teacherId: 'string',
      schedule: 'object[]', maxStudents: 'nonNegative', studentIds: 'string[]', price: 'nonNegative',
    },
    enums: { status: ['open', 'full', 'ended'] },
  }),
  payments: spec({
    fields: {
      studentId: 'string', courseId: 'string', groupId: 'string', amount: 'nonNegative', date: 'string',
      installmentIds: 'string[]', collectedBy: 'string', collectedByName: 'string', receiptNo: 'string',
      voided: 'boolean', voidedAt: 'string', voidReason: 'string', voidedBy: 'string',
    },
    enums: { type: ['subscription', 'books', 'other'], status: ['paid', 'pending', 'late'], method: PAYMENT_METHODS },
  }),
  attendance: spec({
    fields: { studentId: 'string', groupId: 'string', date: 'string', checkInTime: 'string', checkOutTime: 'string' },
    enums: { status: ['present', 'absent', 'late', 'excused'] },
  }),
  expenses: spec({
    fields: {
      amount: 'nonNegative', description: 'string', date: 'string', groupId: 'string', teacherId: 'string',
      payrollId: 'string', userId: 'string', username: 'string', attachment: 'string',
      attachmentName: 'string', reference: 'string',
    },
    enums: {
      category: ['salaries', 'bills', 'maintenance', 'purchases', 'rent', 'other'],
      method: PAYMENT_METHODS, recurring: ['none', 'monthly', 'weekly', 'yearly'],
    },
  }),
  exams: spec({ fields: { name: 'string', groupId: 'string', date: 'string', maxGrade: 'nonNegative' } }),
  grades: spec({ fields: { examId: 'string', studentId: 'string', grade: 'nonNegative' } }),
  enrollments: spec({
    fields: {
      studentId: 'string', groupId: 'string', enrolledAt: 'string', droppedAt: 'string', dropReason: 'string',
      startSession: 'nonNegative', transferredToGroupId: 'string', initialPayment: 'number',
      priceOverride: 'nonNegative', discountAmount: 'nonNegative', discountPercent: 'nonNegative',
      discountReason: 'string', isTrial: 'boolean', renewalCount: 'nonNegative', renewedAt: 'string', renewals: 'object[]',
    },
    enums: { status: ['active', 'transferred', 'dropped', 'completed'] },
  }),
  installments: spec({
    fields: {
      studentId: 'string', groupId: 'string', enrollmentId: 'string', periodIndex: 'nonNegative',
      periodLabel: 'string', amount: 'nonNegative', paidAmount: 'nonNegative', dueDate: 'string',
    },
    enums: { status: ['pending', 'partial', 'paid', 'late', 'cancelled'] },
  }),
  inventory: spec({
    fields: { name: 'string', costPrice: 'nonNegative', sellPrice: 'nonNegative', stock: 'number', courseId: 'string' },
    enums: { type: ['book', 'handout', 'other'] },
  }),
  inventory_transactions: spec({
    fields: { itemId: 'string', quantity: 'number', price: 'number', studentId: 'string', date: 'string' },
    enums: { type: ['in', 'out'] },
  }),
  refunds: spec({
    fields: {
      studentId: 'string', paymentId: 'string', groupId: 'string', amount: 'nonNegative', reason: 'string',
      date: 'string', userId: 'string', username: 'string',
    },
    enums: { method: PAYMENT_METHODS },
  }),
  cashbox_sessions: spec({
    fields: {
      date: 'string', openedAt: 'string', openedBy: 'string', openedByName: 'string',
      openingBalance: 'number', closedAt: 'string', closedBy: 'string', closedByName: 'string',
      expectedCash: 'number', countedCash: 'number', difference: 'number', byMethod: 'object',
    },
    enums: { status: ['open', 'closed'] },
  }),
  payroll: spec({
    fields: {
      teacherId: 'string', teacherName: 'string', period: 'string', model: 'string', rate: 'number',
      base: 'number', baseLabel: 'string', gross: 'number', deductions: 'number', advances: 'number',
      net: 'number', paidAmount: 'number', lines: 'object[]', expenseId: 'string',
    },
    enums: { status: ['pending', 'partial', 'paid'] },
  }),
  teacher_advances: spec({
    fields: { teacherId: 'string', amount: 'nonNegative', date: 'string', reason: 'string', settledInPeriod: 'string' },
  }),
  message_logs: spec({
    fields: {
      studentId: 'string', studentName: 'string', phone: 'string', text: 'string', sent: 'boolean',
      date: 'string', userId: 'string', username: 'string',
    },
    enums: {
      kind: ['late_payment', 'upcoming_due', 'absence', 'exam_result', 'general', 'renewal'],
      channel: ['whatsapp', 'sms', 'call', 'email'],
    },
  }),
  message_templates: spec({
    fields: { name: 'string', body: 'string' },
    enums: { kind: ['late_payment', 'upcoming_due', 'absence', 'exam_result', 'general', 'renewal'] },
  }),
  waitlist: spec({
    fields: { groupId: 'string', studentId: 'string', addedAt: 'string', priority: 'number' },
    enums: { status: ['waiting', 'enrolled', 'cancelled'] },
  }),
  audit_logs: spec({
    fields: { userId: 'string', username: 'string', action: 'string', entity: 'string', entityId: 'string', details: 'string', timestamp: 'string', ip: 'string' },
  }),
  counters: spec({ fields: { value: 'number' } }),
  users: spec({
    required: ['username', 'passwordHash', 'role'],
    fields: { username: 'string', passwordHash: 'string', teacherId: 'string', mustChangePassword: 'boolean' },
    enums: { role: USER_ROLES },
  }),
};

/**
 * Foreign keys checked when the target store is part of the same backup.
 * Derived membership caches (students.enrolledGroups, groups.studentIds,
 * siblingIds) are deliberately excluded: a stale cache must not block
 * restoring an otherwise valid backup.
 */
const RELATIONS: Record<string, Record<string, string>> = {
  groups: { courseId: 'courses', teacherId: 'teachers' },
  payments: { studentId: 'students', courseId: 'courses', groupId: 'groups', installmentIds: 'installments' },
  attendance: { studentId: 'students', groupId: 'groups' },
  expenses: { groupId: 'groups', teacherId: 'teachers', payrollId: 'payroll' },
  exams: { groupId: 'groups' },
  grades: { examId: 'exams', studentId: 'students' },
  enrollments: { studentId: 'students', groupId: 'groups', transferredToGroupId: 'groups' },
  installments: { studentId: 'students', groupId: 'groups', enrollmentId: 'enrollments' },
  inventory: { courseId: 'courses' },
  inventory_transactions: { itemId: 'inventory', studentId: 'students' },
  refunds: { studentId: 'students', paymentId: 'payments', groupId: 'groups' },
  payroll: { teacherId: 'teachers', expenseId: 'expenses' },
  teacher_advances: { teacherId: 'teachers' },
  message_logs: { studentId: 'students' },
  waitlist: { groupId: 'groups', studentId: 'students' },
  users: { teacherId: 'teachers' },
};

function checkField(store: string, row: BackupRow, field: string, kind: FieldKind): void {
  const value = row[field];
  if (value === undefined || value === null) return;
  const bad = () => requireRule(false, `قيمة غير صالحة في النسخة الاحتياطية: ${store}.${field}`);
  switch (kind) {
    case 'string': if (typeof value !== 'string') bad(); break;
    case 'boolean': if (typeof value !== 'boolean') bad(); break;
    case 'number': if (typeof value !== 'number' || !Number.isFinite(value)) bad(); break;
    case 'nonNegative': if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) bad(); break;
    case 'object': if (!isObject(value)) bad(); break;
    case 'object[]':
      if (!Array.isArray(value) || value.some(item => !isObject(item))) bad();
      break;
    case 'string[]': {
      if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) bad();
      if (new Set(value as string[]).size !== (value as string[]).length) {
        requireRule(false, `تكرار داخل قائمة في النسخة الاحتياطية: ${store}.${field}`);
      }
      break;
    }
  }
}

function validateRow(store: string, row: BackupRow): void {
  for (const key of Object.keys(row)) {
    requireRule(key !== '__proto__' && key !== 'constructor' && key !== 'prototype',
      `مفتاح غير مسموح في النسخة الاحتياطية: ${store}.${key}`);
  }
  const storeSpec = STORE_SPECS[store];
  if (!storeSpec) return;
  for (const field of storeSpec.required ?? []) {
    const value = row[field];
    requireRule(typeof value === 'string' && value.trim().length > 0,
      `حقل مطلوب مفقود أو فارغ في النسخة الاحتياطية: ${store}.${field}`);
  }
  for (const [field, kind] of Object.entries(storeSpec.fields ?? {})) checkField(store, row, field, kind);
  for (const [field, allowed] of Object.entries(storeSpec.enums ?? {})) {
    const value = row[field];
    if (value === undefined || value === null || value === '') continue;
    requireRule(typeof value === 'string' && allowed.includes(value),
      `قيمة غير معروفة في النسخة الاحتياطية: ${store}.${field}`);
  }
  if (store === 'users') {
    requireRule(BCRYPT_PATTERN.test(String(row.passwordHash)),
      'هاش كلمة مرور غير صالح في النسخة الاحتياطية: users.passwordHash');
  }
  if (store === 'courses' && Array.isArray(row.levels)) {
    for (const level of row.levels as Record<string, unknown>[]) {
      requireRule(typeof level.id === 'string' && typeof level.name === 'string'
        && (level.order === undefined || (typeof level.order === 'number' && Number.isFinite(level.order))),
      'مستوى كورس غير صالح في النسخة الاحتياطية: courses.levels');
    }
  }
  if (store === 'groups' && Array.isArray(row.schedule)) {
    for (const item of row.schedule as Record<string, unknown>[]) {
      requireRule(Array.isArray(item.days) && item.days.every(day => typeof day === 'string')
        && typeof item.startTime === 'string' && typeof item.endTime === 'string',
      'جدول مجموعة غير صالح في النسخة الاحتياطية: groups.schedule');
    }
  }
}

function validateSettings(settings: BackupRow): void {
  const fields: Record<string, FieldKind> = {
    centerName: 'string', address: 'string', phone: 'string', email: 'string', academicYear: 'string',
    currency: 'string', darkMode: 'boolean', notifyNewStudent: 'boolean', notifyAbsence: 'boolean',
    notifyLatePayment: 'boolean', notifyUpcomingDue: 'boolean', dueDayOfMonth: 'nonNegative',
    graceDays: 'nonNegative', sessionsPerMonth: 'nonNegative', upcomingDueDays: 'nonNegative',
    lowStockThreshold: 'nonNegative', receiptPrefix: 'string', receiptFooter: 'string', logo: 'string',
    subjectPrices: 'object', customSubjects: 'object[]',
  };
  for (const [field, kind] of Object.entries(fields)) checkField('settings', settings, field, kind);
  if (settings.primaryColor !== undefined && settings.primaryColor !== null) {
    requireRule(isSafeCssColor(settings.primaryColor),
      'لون أساسي غير صالح في إعدادات النسخة الاحتياطية (يجب أن يكون لون hex)');
  }
  if (settings.fontSize !== undefined && settings.fontSize !== null) {
    requireRule(['sm', 'md', 'lg'].includes(String(settings.fontSize)), 'حجم خط غير صالح في إعدادات النسخة الاحتياطية');
  }
  if (settings.receiptLayout !== undefined && settings.receiptLayout !== null) {
    requireRule(['standard', 'thermal80', 'thermal58'].includes(String(settings.receiptLayout)),
      'تخطيط إيصال غير صالح في إعدادات النسخة الاحتياطية');
  }
  if (typeof settings.logo === 'string' && settings.logo) {
    requireRule(/^data:image\//i.test(settings.logo) || /^https:\/\//i.test(settings.logo),
      'شعار غير صالح في إعدادات النسخة الاحتياطية');
  }
  if (typeof settings.dueDayOfMonth === 'number') {
    requireRule(settings.dueDayOfMonth >= 1 && settings.dueDayOfMonth <= 28,
      'يوم استحقاق غير صالح في إعدادات النسخة الاحتياطية');
  }
}

/**
 * Validate the complete requested restore before clearing anything; omitted
 * stores are untouched. Rejects duplicate ids/usernames, wrong field types,
 * unknown enum values (including user roles), dangling relations to stores
 * included in the same backup, and a users table with no active admin.
 */
export function planBackupImport(data: unknown, stores: readonly string[], version: number, requireCore = false): BackupPlan {
  requireRule(isObject(data), 'ملف النسخة الاحتياطية غير صالح');
  if (data.version !== undefined) requireRule(typeof data.version === 'number' && Number.isInteger(data.version) && data.version > 0 && data.version <= version, 'إصدار النسخة الاحتياطية غير مدعوم');
  if (data.exportedAt !== undefined) {
    requireRule(typeof data.exportedAt === 'string' && Number.isFinite(Date.parse(data.exportedAt)),
      'تاريخ تصدير غير صالح في النسخة الاحتياطية');
  }
  if (requireCore) for (const store of ['students', 'teachers', 'courses', 'groups']) requireRule(Array.isArray(data[store]), 'ملف النسخة الاحتياطية غير صالح');
  const tables: BackupPlan['tables'] = [];
  const idsByStore = new Map<string, Set<string>>();
  let totalRows = 0;
  for (const store of stores) {
    const key = backupKey(store);
    if (!Object.prototype.hasOwnProperty.call(data, key) && !Object.prototype.hasOwnProperty.call(data, store)) continue;
    const rows = data[key] ?? data[store];
    requireRule(Array.isArray(rows), `بيانات ${store} في النسخة الاحتياطية ليست قائمة`);
    requireRule(rows.length <= MAX_ROWS_PER_STORE, `عدد سجلات ${store} في النسخة الاحتياطية أكبر من الحد المسموح`);
    totalRows += rows.length;
    requireRule(totalRows <= MAX_TOTAL_ROWS, 'حجم النسخة الاحتياطية أكبر من الحد المسموح');
    const ids = new Set<string>();
    for (const row of rows) {
      assertRow(row, store);
      requireRule(!ids.has(row.id), `معرّف مكرر في النسخة الاحتياطية: ${store}`);
      ids.add(row.id);
      validateRow(store, row);
    }
    idsByStore.set(store, ids);
    tables.push({ store, rows });
  }
  // Relations: only against stores included in this backup. Tombstones may
  // legitimately point at rows that are gone, so deleted rows are skipped.
  for (const table of tables) {
    const relations = RELATIONS[table.store];
    if (!relations) continue;
    for (const row of table.rows) {
      if (row.deleted === true) continue;
      for (const [field, target] of Object.entries(relations)) {
        const targetIds = idsByStore.get(target);
        if (!targetIds) continue;
        const value = row[field];
        const refs = Array.isArray(value) ? value : value === undefined || value === null || value === '' ? [] : [value];
        for (const ref of refs) {
          requireRule(typeof ref === 'string' && targetIds.has(ref),
            `علاقة مكسورة في النسخة الاحتياطية: ${table.store}.${field} يشير إلى سجل غير موجود في ${target}`);
        }
      }
    }
  }
  const usersTable = tables.find(table => table.store === 'users');
  if (usersTable) {
    const usernames = new Set<string>();
    let activeAdmins = 0;
    for (const user of usersTable.rows) {
      const username = String(user.username).trim().toLowerCase();
      requireRule(!usernames.has(username), 'اسم مستخدم مكرر في النسخة الاحتياطية: users');
      usernames.add(username);
      if (user.role === 'admin' && user.deleted !== true) activeAdmins++;
    }
    requireRule(activeAdmins >= 1,
      'النسخة الاحتياطية تحتوي حسابات بلا مسؤول نشط — الاستعادة ستقفل النظام، فتم رفضها');
  }
  let settings: BackupRow | undefined;
  if (data.settings !== undefined && data.settings !== null) {
    assertRow(data.settings, 'settings');
    requireRule(data.settings.id === 'main', 'مفتاح إعدادات النسخة الاحتياطية غير صالح');
    validateSettings(data.settings);
    settings = data.settings;
  }
  return { tables, settings };
}
