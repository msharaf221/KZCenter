import type { Course, Group } from './catalog';
import type { ExpenseCategory, PaymentMethod, PaymentStatus, PaymentType } from './common';
import type { Teacher } from './people';

export interface Payment {
  id: string;
  studentId: string;
  courseId?: string;
  /** المجموعة المرتبطة بالدفعة (اختياري — يُملأ عند الدفع على أقساط مجموعة محددة) */
  groupId?: string;
  amount: number;
  type: PaymentType;
  status: PaymentStatus;
  date: string;
  notes?: string;
  /** الأقساط التي غطّتها هذه الدفعة */
  installmentIds?: string[];

  // ==================== v7: محاسبة ومسؤولية ====================
  /** طريقة القبض (كاش/محفظة/إنستاباي/فيزا/تحويل) — أساس مطابقة الخزينة */
  method?: PaymentMethod;
  /** المستخدم اللي سجّل الدفعة (مساءلة + تقرير تحصيل لكل موظف) */
  collectedBy?: string;
  collectedByName?: string;
  /** رقم إيصال تسلسلي (مثال: 2026-0001) — مش معرّف عشوائي */
  receiptNo?: string;
  /** دفعة ملغاة (void): بتفضل في السجل للأثر لكن مش بتتحسب في أي مجموع */
  voided?: boolean;
  voidedAt?: string;
  voidReason?: string;
  voidedBy?: string;

  createdAt: string;
  updatedAt: string;
  deleted?: boolean;
}

/** استرداد مبلغ لطالب (انسحاب/دفعة بالغلط/خصم خدمة) */
export interface Refund {
  id: string;
  studentId: string;
  /** الدفعة الأصلية لو الاسترداد مرتبط بيها */
  paymentId?: string;
  groupId?: string;
  amount: number;
  reason: string;
  /** الطريقة اللي اتصرف بيها الفلوس */
  method?: PaymentMethod;
  date: string;
  userId?: string;
  username?: string;
  createdAt: string;
  updatedAt: string;
  deleted?: boolean;
}

/** وردية/تقفيل خزينة */
export interface CashSession {
  id: string;
  /** اليوم اللي بيتقفل (YYYY-MM-DD) */
  date: string;
  status: 'open' | 'closed';
  openedAt: string;
  openedBy?: string;
  openedByName?: string;
  /** رصيد أول المدة (نقدي) */
  openingBalance: number;
  closedAt?: string;
  closedBy?: string;
  closedByName?: string;
  /** المفروض في الدرج (محسوب من الدفعات − الاسترداد − المصروفات النقدية) */
  expectedCash?: number;
  /** المعدود فعلياً */
  countedCash?: number;
  /** الفرق (counted − expected): سالب = عجز، موجب = زيادة */
  difference?: number;
  /** تفصيل المحصّل بكل طريقة وقت التقفيل (لقطة ثابتة) */
  byMethod?: Record<PaymentMethod, number>;
  /**
   * لقطة تقفيل كاملة محفوظة على الوردية — العرض والطباعة بعد القفل منها
   * هي، مش من بيانات حية. شكلها يطابق DayTotals في lib/cashbox + العدّ.
   */
  closeSnapshot?: CashCloseSnapshot;
  /** سجل إعادة فتح اليوم المقفول (سبب + أرقام القفل السابق) */
  reopenLog?: CashReopenEntry[];
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

/** لقطة تقفيل الدرج الثابتة (نفس حقول DayTotals في lib/cashbox + المعدود والفرق) */
export interface CashCloseSnapshot {
  date: string;
  collected: number;
  byMethod: Record<PaymentMethod, number>;
  paymentsCount: number;
  refunds: number;
  cashRefunds: number;
  nonCashRefunds: number;
  refundsByMethod: Record<PaymentMethod, number>;
  expenses: number;
  cashExpenses: number;
  nonCashExpenses: number;
  expensesByMethod: Record<PaymentMethod, number>;
  netCollected: number;
  expectedCash: number;
  byCollector: { userId?: string; name: string; amount: number; count: number }[];
  countedCash: number;
  difference: number;
}

/** قيد إعادة فتح يوم مقفول — السبب إلزامي وأرقام القفل السابق محفوظة */
export interface CashReopenEntry {
  at: string;
  by?: string;
  byName?: string;
  reason: string;
  previousExpectedCash?: number;
  previousCountedCash?: number;
  previousDifference?: number;
  previousClosedAt?: string;
  previousClosedByName?: string;
}

/** عدّاد تسلسلي (ترقيم الإيصالات) */
export interface Counter {
  id: string;
  value: number;
  updatedAt: string;
}

export interface Expense {
  id: string;
  category: ExpenseCategory;
  amount: number;
  description: string;
  date: string;

  // ==================== v7: تتبع ومسؤولية ====================
  /** ربط بمجموعة (مصروف مباشر → يدخل في ربحية المجموعة) */
  groupId?: string;
  /** ربط بمدرس (رواتب/مكافآت) */
  teacherId?: string;
  /** سند صرف مرتبط بكشف راتب؛ لا يُعدّل يدوياً من المصروفات */
  payrollId?: string;
  /** سند صرف سلفة مدرس مرتبط بسجل السلفة؛ لا يُعدّل يدوياً من المصروفات */
  advanceId?: string;
  /** المستخدم اللي سجّل المصروف */
  userId?: string;
  username?: string;
  /** طريقة الدفع */
  method?: PaymentMethod;
  /** مصروف متكرر شهرياً (إيجار/كهربا/نت) — بيتولد تلقائياً */
  recurring?: 'none' | 'monthly' | 'weekly' | 'yearly';
  /** مرفق (صورة الفاتورة) كـ data URL */
  attachment?: string;
  attachmentName?: string;
  /** رقم سند/فاتورة المورد */
  reference?: string;

  createdAt: string;
  updatedAt: string;
  deleted?: boolean;
}

/**
 * دفتر دفعة استيراد (batch journal) — بيتخزن في counters وبيخلي الدفعة
 * قابلة للتتبع والاستئناف والتراجع. النوع المعتمد هنا؛ خدمة الاستيراد
 * بتستخدمه باسم ImportJournal.
 */
export interface ImportBatchJournal {
  id: string;
  kind: 'import-batch';
  /** بصمة محتوى الملف + الخيارات المؤثرة */
  fingerprint: string;
  source: 'sheet' | 'table';
  status: 'applying' | 'applied' | 'partial' | 'rolled-back';
  /** منفّذ الاستيراد (إلزامي عند التنفيذ والتراجع) */
  actorId?: string;
  created: { teachers: string[]; courses: string[]; groups: string[]; students: string[] };
  /** النسخ الأصلية قبل التعديل عشان التراجع يرجّعها زي ما كانت */
  patched: { teachers: Teacher[]; courses: Course[]; groups: Group[] };
  enrollmentIds: string[];
  createdAt: string;
  updatedAt: string;
}
