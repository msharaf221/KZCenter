import { readSnapshot } from '../../data/readers';
import type { CashSession } from '../../domain/models';
import { closedSnapshot, computeDayTotals, type DayTotals } from '../../lib/cashbox';

export interface CashBoxSnapshot {
  date: string;
  /** وردية اليوم المفتوحة، أو آخر وردية مقفولة فيه، أو null لو اليوم ما اتفتحش */
  session: CashSession | null;
  totals: DayTotals;
  /** آخر الورديات للمراجعة */
  history: CashSession[];
}

const byOpenOrder = (a: CashSession, b: CashSession) => (a.openedAt || '').localeCompare(b.openedAt || '');

/** حالة الدرج لليوم + سجل الورديات، كلها من لقطة واحدة متسقة */
export async function loadCashBox({ date }: { date: string }): Promise<CashBoxSnapshot> {
  const { payments, refunds, expenses, cashbox_sessions } = await readSnapshot([
    'payments',
    'refunds',
    'expenses',
    'cashbox_sessions',
  ]);

  const forDay = cashbox_sessions.filter(session => session.date === date).sort(byOpenOrder);
  const session = forDay.find(row => row.status === 'open') || forDay[forDay.length - 1] || null;
  // اليوم المقفول يتعرض ويتطبع من لقطة قفله الكاملة، مش من بيانات حية
  // ممكن تكون اتغيرت بعد القفل — كده الأرقام متسقة حسابياً دايماً.
  const totals = closedSnapshot(session) ?? computeDayTotals({
    date,
    payments,
    refunds,
    expenses,
    openingBalance: session?.openingBalance || 0,
  });

  const history = [...cashbox_sessions]
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || byOpenOrder(b, a))
    .slice(0, 30);

  return { date, session, totals, history };
}
