import { requireRule } from '../../domain/errors';
import { closeCashSession, openCashSession, reopenCashSession } from '../../lib/cashbox';
import { commandAudit, requirePermission, type Actor } from './access';

/** فتح درج اليوم برصيد أول المدة — عملية مالية مسجلة في سجل المراجعة */
export async function openCashDay(actor: Actor, options: { date: string; openingBalance: number; notes?: string }) {
  requirePermission(actor, 'payments', 'create');
  const result = await openCashSession({
    date: options.date,
    openingBalance: options.openingBalance,
    userId: actor.id,
    username: actor.username,
    notes: options.notes,
  });
  requireRule(result.success, result.error || 'تعذّر فتح الدرج');
  commandAudit(actor, {
    action: 'create',
    entity: 'cashbox',
    entityId: result.session?.id,
    details: `فتح درج ${options.date} برصيد ${options.openingBalance}`,
  });
  return result;
}

/** تقفيل درج اليوم: المفروض مقابل المعدود والفرق — لا يمكن التقفيل مرتين */
export async function closeCashDay(actor: Actor, options: { sessionId: string; countedCash: number; notes?: string }) {
  requirePermission(actor, 'payments', 'create');
  const result = await closeCashSession({
    sessionId: options.sessionId,
    countedCash: options.countedCash,
    userId: actor.id,
    username: actor.username,
    notes: options.notes,
  });
  requireRule(result.success, result.error || 'تعذّر تقفيل الدرج');
  commandAudit(actor, {
    action: 'update',
    entity: 'cashbox',
    entityId: options.sessionId,
    details: `تقفيل درج — المفروض ${result.expectedCash} — المعدود ${result.countedCash} — الفرق ${result.difference}`,
  });
  return result;
}

/** إعادة فتح يوم مقفول: صلاحية أعلى من التحصيل (حذف دفعات) + سبب موثق في السجل والمراجعة */
export async function reopenCashDay(actor: Actor, options: { sessionId: string; reason: string }) {
  requirePermission(actor, 'payments', 'delete');
  requireRule(!!options.reason?.trim(), 'سبب إعادة الفتح مطلوب');
  const result = await reopenCashSession({
    sessionId: options.sessionId,
    reason: options.reason.trim(),
    userId: actor.id,
    username: actor.username,
  });
  requireRule(result.success, result.error || 'تعذّرت إعادة فتح الدرج');
  commandAudit(actor, {
    action: 'update',
    entity: 'cashbox',
    entityId: options.sessionId,
    details: `إعادة فتح درج ${result.session?.date} — السبب: ${options.reason.trim()}`,
  });
  return result;
}
