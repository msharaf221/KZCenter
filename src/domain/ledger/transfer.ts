import dayjs from 'dayjs';
import type { Installment } from '../../lib/billing';
import { round2 } from '../../lib/money';

export type InstallmentSettlement =
  /** فترة فاتت/مستحقة بالكامل: تفضل زي ما هي — متأخراتها لا تختفي */
  | { kind: 'keep'; installment: Installment }
  /** الفترة الحالية: المستهلك منها بالحصص يفضل مستحقاً، والباقي يتلغي */
  | { kind: 'prorate-current'; installment: Installment; consumedAmount: number }
  /** فترة لسه ما بدأتش: تتلغي ومدفوعها يبقى رصيداً مرحّلاً */
  | { kind: 'cancel-future'; installment: Installment };

/**
 * تسوية أقساط المجموعة القديمة عند التحويل/الخروج:
 *
 * - قسط فترته انتهت (استحقاقه + شهر ≤ النهاردة) = مستهلك بالكامل، يفضل
 *   بمبلغه كله حتى لو عليه متأخرات — التحويل ما يمسحش ديناً.
 * - قسط الفترة الحالية (استحقاقه ≤ النهاردة < استحقاقه + شهر) يتقسم
 *   بالحصص: المستهلك قبل التحويل يفضل، وغير المستهلك يتلغي ومدفوعه
 *   يترحل للمجموعة الجديدة.
 * - قسط مستقبلي (استحقاقه > النهاردة) غير مستهلك: يتلغي ومدفوعه رصيد.
 *
 * `startSession` = أول حصة في المجموعة الجديدة؛ الحصص اللي قبلها في
 * الفترة الحالية هي المستهلكة في القديمة. من غيرها التحويل من أول الفترة.
 */
export function settleInstallmentsOnExit(
  installments: Installment[],
  opts: {
    today: string;
    startSession?: number;
    sessionsPerMonth: number;
    joinedAtSession?: number;
    /** false عند الخروج من غير حصة بداية: الفترة الحالية المستحقة تفضل كاملة */
    prorateCurrent?: boolean;
  },
): InstallmentSettlement[] {
  const today = dayjs(opts.today).startOf('day');
  const sessions = Math.max(1, Math.round(opts.sessionsPerMonth || 8));
  const joinedAt = Math.min(Math.max(1, opts.joinedAtSession || 1), sessions);
  const startSession = Math.min(Math.max(1, opts.startSession || 1), sessions + 1);

  // الفترة الحالية هي أحدث قسط بدأ ولسه ما انتهاش
  const active = installments.filter(i => !i.deleted && i.status !== 'cancelled');
  const current = active
    .filter(i => !dayjs(i.dueDate).startOf('day').isAfter(today)
      && dayjs(i.dueDate).startOf('day').add(1, 'month').isAfter(today))
    .sort((a, b) => b.dueDate.localeCompare(a.dueDate) || b.periodIndex - a.periodIndex)[0];

  return active.map(installment => {
    const due = dayjs(installment.dueDate).startOf('day');
    if (due.isAfter(today)) return { kind: 'cancel-future' as const, installment };
    if (opts.prorateCurrent !== false && current && installment.id === current.id) {
      const periodSessions = Math.max(1, sessions - joinedAt + 1);
      const consumedSessions = Math.min(
        Math.max(0, (startSession - 1) - (joinedAt - 1)),
        periodSessions,
      );
      const consumedAmount = round2((installment.amount || 0) * consumedSessions / periodSessions);
      return { kind: 'prorate-current' as const, installment, consumedAmount };
    }
    return { kind: 'keep' as const, installment };
  });
}
