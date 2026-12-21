import { round2 } from './money';
/**
 * الخزينة والصندوق (Cash Box) — التقفيل اليومي ومطابقة النقدية
 *
 * السؤال اللي صاحب المركز بيسأله كل يوم:
 *   «محصّل النهاردة كام؟ من مين؟ بأنهي طريقة؟ والمفروض في الدرج كام؟»
 *
 * الوحدة الأساسية هنا `CashSession` (وردية/يوم):
 *   رصيد أول المدة + محصّل نقدي − استردادات − مصروفات نقدية = **المفروض في الدرج**
 *   المستخدم يعدّ الدرج → **المعدود فعلياً** → الفرق (عجز/زيادة).
 */
import dayjs from 'dayjs';
import { readAll, readByIndex } from '../data/readers';
import { writeTransaction } from '../data/transactions';
import type { CashSession, Expense, Payment, PaymentMethod, Refund } from '../domain/models';
import { isCountedPayment } from './billing';
import { generateId } from './ids';

export const METHOD_LABEL: Record<PaymentMethod, string> = {
  cash: 'نقدي',
  wallet: 'محفظة (فودافون كاش وغيرها)',
  instapay: 'إنستاباي',
  card: 'فيزا / POS',
  bank: 'تحويل بنكي',
  other: 'أخرى',
};

export const METHOD_ORDER: PaymentMethod[] = ['cash', 'wallet', 'instapay', 'card', 'bank', 'other'];

export interface DayTotals {
  date: string;
  /** إجمالي المحصّل (كل الطرق) */
  collected: number;
  /** تفصيل بكل طريقة */
  byMethod: Record<PaymentMethod, number>;
  /** عدد الدفعات */
  paymentsCount: number;
  /** استردادات اليوم (كل الطرق) */
  refunds: number;
  /** استردادات نقدية بس — هي اللي بتخرج من الدرج */
  cashRefunds: number;
  /** استردادات غير نقدية (محفظة/بنك/…) — ما تمسش الدرج */
  nonCashRefunds: number;
  refundsByMethod: Record<PaymentMethod, number>;
  /** مصروفات اليوم (كلها) */
  expenses: number;
  /** مصروفات اليوم النقدية (بتخرج من الدرج) */
  cashExpenses: number;
  /** مصروفات غير نقدية — ما تمسش الدرج */
  nonCashExpenses: number;
  expensesByMethod: Record<PaymentMethod, number>;
  /** صافي محصّل اليوم: كل الطرق ناقص كل الاستردادات */
  netCollected: number;
  /** المفروض في الدرج آخر اليوم */
  expectedCash: number;
  /** تحصيل كل موظف */
  byCollector: { userId?: string; name: string; amount: number; count: number }[];
}

const ZERO_METHODS = (): Record<PaymentMethod, number> => ({
  cash: 0, wallet: 0, instapay: 0, card: 0, bank: 0, other: 0,
});

/**
 * إجماليات يوم معيّن — دالة نقية (بتاخد الصفوف جاهزة) عشان تبقى قابلة للاختبار.
 */
export function computeDayTotals(opts: {
  date: string;
  payments: Payment[];
  refunds: Refund[];
  expenses: Expense[];
  openingBalance?: number;
}): DayTotals {
  const { date, payments, refunds, expenses } = opts;
  const byMethod = ZERO_METHODS();
  const byCollector = new Map<string, { userId?: string; name: string; amount: number; count: number }>();

  let collected = 0;
  let paymentsCount = 0;

  for (const p of payments) {
    if (!isCountedPayment(p)) continue;
    if ((p.date || '') !== date) continue;

    const amount = Number(p.amount) || 0;
    collected += amount;
    paymentsCount++;

    const method: PaymentMethod = (p.method || 'cash') as PaymentMethod;
    byMethod[method] = round2((byMethod[method] || 0) + amount);

    const key = p.collectedBy || 'unknown';
    const entry = byCollector.get(key) || {
      userId: p.collectedBy,
      name: p.collectedByName || (p.collectedBy ? 'مستخدم' : 'غير محدد'),
      amount: 0,
      count: 0,
    };
    entry.amount = round2(entry.amount + amount);
    entry.count += 1;
    byCollector.set(key, entry);
  }

  // النقدي بس هو اللي يمس الدرج؛ غير النقدي يتعرض منفصلاً.
  // حركة قديمة من غير طريقة = نقدي (الافتراضي التاريخي).
  const refundsByMethod = ZERO_METHODS();
  for (const r of refunds) {
    if (r.deleted || (r.date || '') !== date) continue;
    const method = (r.method || 'cash') as PaymentMethod;
    refundsByMethod[method] = round2((refundsByMethod[method] || 0) + (r.amount || 0));
  }
  const refundsTotal = round2(Object.values(refundsByMethod).reduce((s, v) => s + v, 0));
  const cashRefunds = refundsByMethod.cash;

  const dayExpenses = expenses.filter(e => !e.deleted && (e.date || '') === date);
  const expensesByMethod = ZERO_METHODS();
  for (const e of dayExpenses) {
    const method = (e.method || 'cash') as PaymentMethod;
    expensesByMethod[method] = round2((expensesByMethod[method] || 0) + (e.amount || 0));
  }
  const expensesTotal = round2(Object.values(expensesByMethod).reduce((s, v) => s + v, 0));
  const cashExpenses = expensesByMethod.cash;

  const expectedCash = round2(
    (opts.openingBalance || 0) + byMethod.cash - cashRefunds - cashExpenses,
  );

  return {
    date,
    collected: round2(collected),
    byMethod,
    paymentsCount,
    refunds: refundsTotal,
    cashRefunds,
    nonCashRefunds: round2(refundsTotal - cashRefunds),
    refundsByMethod,
    expenses: expensesTotal,
    cashExpenses,
    nonCashExpenses: round2(expensesTotal - cashExpenses),
    expensesByMethod,
    netCollected: round2(collected - refundsTotal),
    expectedCash,
    byCollector: Array.from(byCollector.values()).sort((a, b) => b.amount - a.amount),
  };
}

/** إجماليات يوم من القاعدة */
export async function getDayTotals(date: string, openingBalance = 0): Promise<DayTotals> {
  const [payments, refunds, expenses] = await Promise.all([
    readAll<Payment>('payments'),
    readAll<Refund>('refunds'),
    readAll<Expense>('expenses'),
  ]);
  return computeDayTotals({ date, payments, refunds, expenses, openingBalance });
}

// ==================== SESSIONS ====================

export async function getCashSessionByDate(date: string): Promise<CashSession | null> {
  try {
    const rows = await readByIndex<CashSession>('cashbox_sessions', 'by-date', date);
    return rows.find(s => !s.closedAt) || rows[rows.length - 1] || null;
  } catch {
    const all = await readAll<CashSession>('cashbox_sessions');
    return all.find(s => s.date === date) || null;
  }
}

/** لقطة تقفيل كاملة محفوظة على الوردية — الطباعة والعرض بعد القفل منها هي، مش من بيانات حية */
export interface CashCloseSnapshot extends DayTotals {
  countedCash: number;
  difference: number;
}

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

/** وردية موسعة بلقطة القفل وسجل إعادة الفتح (حقول إضافية على نفس الصف) */
export type CashSessionRecord = CashSession & {
  closeSnapshot?: CashCloseSnapshot;
  reopenLog?: CashReopenEntry[];
};

export function closedSnapshot(session: CashSession | null | undefined): CashCloseSnapshot | null {
  if (!session || session.status !== 'closed') return null;
  return (session as CashSessionRecord).closeSnapshot ?? null;
}

export async function openCashSession(opts: {
  date?: string;
  openingBalance: number;
  userId?: string;
  username?: string;
  notes?: string;
}): Promise<{ success: boolean; error?: string; session?: CashSession }> {
  const date = opts.date || dayjs().format('YYYY-MM-DD');
  // الفحص والكتابة في معاملة واحدة: تبويبان ما يفتحوش ورديتين لنفس اليوم
  return writeTransaction(['cashbox_sessions'], async tx => {
    const store = tx.objectStore('cashbox_sessions');
    const rows = (await store.index('by-date').getAll(date)) as CashSessionRecord[];
    if (rows.some(row => row.status === 'open')) {
      return { success: false, error: 'فيه وردية مفتوحة بالفعل لليوم ده' };
    }
    if (rows.some(row => row.status === 'closed')) {
      return { success: false, error: 'اليوم ده مقفول — إعادة الفتح لازم تبقى بصلاحية وسبب موثق' };
    }
    const now = new Date().toISOString();
    const session: CashSessionRecord = {
      id: generateId(),
      date,
      status: 'open',
      openedAt: now,
      openedBy: opts.userId,
      openedByName: opts.username,
      openingBalance: round2(Math.max(0, opts.openingBalance || 0)),
      notes: opts.notes,
      createdAt: now,
      updatedAt: now,
    };
    await store.add(session);
    return { success: true, session };
  });
}

export interface CloseResult {
  success: boolean;
  error?: string;
  session?: CashSession;
  expectedCash?: number;
  countedCash?: number;
  difference?: number;
}

/** تقفيل وردية ذرياً: الحساب واللقطة والكتابة في معاملة واحدة، فلا دفعة تفوت اللقطة */
export async function closeCashSession(opts: {
  sessionId: string;
  countedCash: number;
  userId?: string;
  username?: string;
  notes?: string;
}): Promise<CloseResult> {
  return writeTransaction(['cashbox_sessions', 'payments', 'refunds', 'expenses'], async tx => {
    const store = tx.objectStore('cashbox_sessions');
    const session = (await store.get(opts.sessionId)) as CashSessionRecord | undefined;
    if (!session) return { success: false, error: 'الوردية غير موجودة' };
    if (session.status === 'closed') return { success: false, error: 'الوردية متقفلة بالفعل' };

    const [payments, refunds, expenses] = await Promise.all([
      tx.objectStore('payments').getAll(),
      tx.objectStore('refunds').getAll(),
      tx.objectStore('expenses').getAll(),
    ]);
    const totals = computeDayTotals({
      date: session.date,
      payments: payments as Payment[],
      refunds: refunds as Refund[],
      expenses: expenses as Expense[],
      openingBalance: session.openingBalance,
    });
    const counted = round2(Math.max(0, opts.countedCash || 0));
    const difference = round2(counted - totals.expectedCash);
    const now = new Date().toISOString();

    const updated: CashSessionRecord = {
      ...session,
      status: 'closed',
      closedAt: now,
      closedBy: opts.userId,
      closedByName: opts.username,
      expectedCash: totals.expectedCash,
      countedCash: counted,
      difference,
      byMethod: totals.byMethod,
      closeSnapshot: { ...totals, countedCash: counted, difference },
      notes: opts.notes ?? session.notes,
      updatedAt: now,
    };
    await store.put(updated);

    return {
      success: true,
      session: updated,
      expectedCash: totals.expectedCash,
      countedCash: counted,
      difference,
    };
  });
}

/**
 * إعادة فتح يوم مقفول — الطريق الوحيد لتعديل حركاته.
 * السبب إلزامي وبيتسجل مع أرقام القفل السابق في سجل الوردية.
 */
export async function reopenCashSession(opts: {
  sessionId: string;
  reason: string;
  userId?: string;
  username?: string;
}): Promise<{ success: boolean; error?: string; session?: CashSession }> {
  const reason = (opts.reason || '').trim();
  if (!reason) return { success: false, error: 'سبب إعادة الفتح مطلوب' };
  return writeTransaction(['cashbox_sessions'], async tx => {
    const store = tx.objectStore('cashbox_sessions');
    const session = (await store.get(opts.sessionId)) as CashSessionRecord | undefined;
    if (!session) return { success: false, error: 'الوردية غير موجودة' };
    if (session.status !== 'closed') return { success: false, error: 'الوردية مش مقفولة أصلاً' };
    const sameDay = (await store.index('by-date').getAll(session.date)) as CashSessionRecord[];
    if (sameDay.some(row => row.id !== session.id && row.status === 'open')) {
      return { success: false, error: 'فيه وردية مفتوحة بالفعل لليوم ده' };
    }
    const now = new Date().toISOString();
    const updated: CashSessionRecord = {
      ...session,
      status: 'open',
      closedAt: undefined,
      closedBy: undefined,
      closedByName: undefined,
      expectedCash: undefined,
      countedCash: undefined,
      difference: undefined,
      byMethod: undefined,
      closeSnapshot: undefined,
      reopenLog: [
        ...(session.reopenLog || []),
        {
          at: now,
          by: opts.userId,
          byName: opts.username,
          reason,
          previousExpectedCash: session.expectedCash,
          previousCountedCash: session.countedCash,
          previousDifference: session.difference,
          previousClosedAt: session.closedAt,
          previousClosedByName: session.closedByName,
        },
      ],
      updatedAt: now,
    };
    await store.put(updated);
    return { success: true, session: updated };
  });
}

/** سجل الورديات (للمتابعة والمراجعة) */
export async function getCashSessions(limit = 60): Promise<CashSession[]> {
  const rows = await readAll<CashSession>('cashbox_sessions');
  return rows
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.openedAt || '').localeCompare(a.openedAt || ''))
    .slice(0, limit);
}

/** ملخص فترة (للتقارير) */
export async function summarizePeriod(from: string, to: string): Promise<{
  collected: number;
  byMethod: Record<PaymentMethod, number>;
  refunds: number;
  expenses: number;
  net: number;
  paymentsCount: number;
}> {
  const [payments, refunds, expenses] = await Promise.all([
    readAll<Payment>('payments'),
    readAll<Refund>('refunds'),
    readAll<Expense>('expenses'),
  ]);

  const byMethod = ZERO_METHODS();
  let collected = 0;
  let paymentsCount = 0;

  for (const p of payments) {
    if (!isCountedPayment(p)) continue;
    if ((p.date || '') < from || (p.date || '') > to) continue;
    collected += Number(p.amount) || 0;
    paymentsCount++;
    const m = (p.method || 'cash') as PaymentMethod;
    byMethod[m] = round2((byMethod[m] || 0) + (Number(p.amount) || 0));
  }

  const refundsTotal = round2(refunds
    .filter(r => !r.deleted && (r.date || '') >= from && (r.date || '') <= to)
    .reduce((s, r) => s + (r.amount || 0), 0));
  const expensesTotal = round2(expenses
    .filter(e => !e.deleted && (e.date || '') >= from && (e.date || '') <= to)
    .reduce((s, e) => s + (e.amount || 0), 0));

  return {
    collected: round2(collected),
    byMethod,
    refunds: refundsTotal,
    expenses: expensesTotal,
    net: round2(collected - refundsTotal - expensesTotal),
    paymentsCount,
  };
}
