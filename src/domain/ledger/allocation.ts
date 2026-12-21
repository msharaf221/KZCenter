import { applyPayment, installmentState, isCountedPayment, type Installment } from '../../lib/billing';
import { round2 } from '../../lib/money';
import type { Payment, Refund } from '../models';

/**
 * نموذج تخصيص واحد للفلوس كلها:
 *
 * - الدفعة الاشتراكية المحسوبة بتتوزع على أقساط مجموعتها الأول (الأقدم
 *   استحقاقاً)، وأي فائض بعد ما أقساط المجموعة تخلص بيكمل على أقساط
 *   المجموعات التانية بدل ما يفضل محبوساً كرصيد لا يغطي ديناً قائماً.
 * - الاسترداد المرتبط بدفعة بيقلل قيمة الدفعة دي نفسها قبل التوزيع.
 * - الاسترداد غير المرتبط (أو الزائد عن دفعته) بيقلل أحدث الدفعات
 *   الاشتراكية — في مجموعته لو محددة، وإلا على مستوى الطالب كله.
 *
 * كده رصيد المجموعة (من paidAmount) ورصيد الطالب الإجمالي (دفعات ناقص
 * استردادات) بيحكوا نفس الحكاية دايماً.
 */
export function allocateLedger(
  installments: Installment[],
  payments: Payment[],
  today: string,
  refunds: Refund[] = [],
) {
  let current: Installment[] = installments.map(i => ({ ...i, paidAmount: 0 }));

  const paidSubscription = payments
    .filter(p => isCountedPayment(p) && p.type === 'subscription')
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt));

  // القيمة الفعالة لكل دفعة بعد الاستردادات المرتبطة بيها
  const effective = new Map<string, number>(paidSubscription.map(p => [p.id, round2(p.amount || 0)]));
  const unlinked: { groupId?: string; amount: number }[] = [];

  for (const refund of refunds) {
    if (refund.deleted) continue;
    let left = round2(refund.amount || 0);
    if (left <= 0) continue;
    if (refund.paymentId && effective.has(refund.paymentId)) {
      const available = effective.get(refund.paymentId) || 0;
      const taken = Math.min(available, left);
      effective.set(refund.paymentId, round2(available - taken));
      left = round2(left - taken);
    }
    if (left > 0) unlinked.push({ groupId: refund.groupId, amount: left });
  }

  // الاسترداد غير المرتبط يلغي أحدث تحصيل أولاً (عكس ترتيب التحصيل)
  for (const pool of unlinked) {
    let left = pool.amount;
    for (const payment of [...paidSubscription].reverse()) {
      if (left <= 0) break;
      if (pool.groupId && payment.groupId !== pool.groupId) continue;
      const available = effective.get(payment.id) || 0;
      const taken = Math.min(available, left);
      if (taken <= 0) continue;
      effective.set(payment.id, round2(available - taken));
      left = round2(left - taken);
    }
    // لو لسه فيه باقي ومجموعة الاسترداد مفيهاش دفعات كفاية، يكمل على باقي دفعات الطالب
    if (left > 0 && pool.groupId) {
      for (const payment of [...paidSubscription].reverse()) {
        if (left <= 0) break;
        const available = effective.get(payment.id) || 0;
        const taken = Math.min(available, left);
        if (taken <= 0) continue;
        effective.set(payment.id, round2(available - taken));
        left = round2(left - taken);
      }
    }
  }

  const idsByPayment = new Map<string, string[]>();

  for (const p of paidSubscription) {
    const amount = effective.get(p.id) || 0;
    if (amount <= 0) {
      idsByPayment.set(p.id, []);
      continue;
    }
    // مجموعة الدفعة الأول، وبعدها باقي المجموعات — الفائض ما يتحبسش
    const own = p.groupId ? current.filter(i => i.groupId === p.groupId) : current;
    const rest = p.groupId ? current.filter(i => i.groupId !== p.groupId) : [];
    let left = amount;
    const touched: string[] = [];
    for (const scope of [own, rest]) {
      if (left <= 0 || scope.length === 0) continue;
      const applied = applyPayment(scope, left, today);
      const updated = new Map(applied.installments.map(i => [i.id, i]));
      current = current.map(i => updated.get(i.id) || i);
      touched.push(...applied.touchedIds);
      left = applied.leftover;
    }
    idsByPayment.set(p.id, touched);
  }

  const originalUpdatedAt = new Map(installments.map(row => [row.id, row.updatedAt]));
  return {
    // التخصيص إسقاط محسوب، مش تعديل: updatedAt الأصلي يفضل زي ما هو
    installments: current.map(row => ({
      ...row,
      status: installmentState(row, today),
      updatedAt: originalUpdatedAt.get(row.id) ?? row.updatedAt,
    })),
    payments: paidSubscription.map(payment => ({ ...payment, installmentIds: idsByPayment.get(payment.id) || [] })),
  };
}
