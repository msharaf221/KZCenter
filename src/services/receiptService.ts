import { readAll, readById } from '../data/readers';
import { allocateReceiptNumber } from '../data/receiptCounter';
import { writeTransaction } from '../data/transactions';
import { requireRule } from '../domain/errors';
import type { Payment } from '../domain/models';
import { counterValue, findReceiptCollisions, planReceiptBackfill, planReceiptRenumbering, receiptYear, type ReceiptCollision } from '../domain/maintenance/receiptNumbers';
import { counterId, formatReceiptNo, parseReceiptNo } from '../domain/receipts';

export function nextReceiptNo(date: string, prefix?: string): Promise<string> {
  return writeTransaction(['payments', 'counters'], tx => allocateReceiptNumber(tx.objectStore('counters'), tx.objectStore('payments'), date, prefix));
}

/** معاينة أرقام الإيصالات المكررة (قراءة فقط) */
export async function previewDuplicateReceipts(): Promise<ReceiptCollision[]> {
  const payments = await readAll<Payment>('payments');
  return findReceiptCollisions(payments);
}

/**
 * ترقيم الإيصالات المكررة من جديد — أقدم إيصال بيحتفظ برقمه والباقي بياخد
 * أرقام فاضية في نفس السنة، والمبالغ والربط ما بتتغيرش. معاملة واحدة.
 */
export function repairDuplicateReceipts(): Promise<{ renumbered: number; collisions: ReceiptCollision[] }> {
  return writeTransaction(['payments'], async tx => {
    const payments = await tx.objectStore('payments').getAll();
    const plan = planReceiptRenumbering(payments, new Date().toISOString());
    for (const row of plan.payments) await tx.objectStore('payments').put(row);
    return { renumbered: plan.renumbered, collisions: plan.collisions };
  });
}
export async function peekReceiptNo(date: string, prefix?: string): Promise<string> {
  const year = receiptYear(date);
  const wanted = (prefix || '').trim();
  const [existing, payments] = await Promise.all([
    readById('counters', counterId(date, prefix)),
    readAll<Payment>('payments'),
  ]);
  // الرقم الجاي فعلاً: أعلى رقم صادر أو محجوز + 1، مش آخر رقم
  let highest = existing ? counterValue(existing.value) : 0;
  for (const row of payments) {
    const parsed = row.receiptNo ? parseReceiptNo(row.receiptNo) : null;
    if (parsed && parsed.year === year && parsed.prefix === wanted && parsed.seq > highest) {
      highest = parsed.seq;
    }
  }
  return formatReceiptNo({ prefix: prefix || '', year, seq: highest + 1 });
}
/** Explicit manual correction retains the legacy floor/clamp behavior; invalid/unsafe numbers are rejected. */
export async function setReceiptCounter(date: string, value: number, prefix?: string): Promise<void> {
  receiptYear(date);
  requireRule(Number.isFinite(value), 'قيمة العداد غير صحيحة');
  const normalized = counterValue(Math.max(0, Math.floor(value)));
  return writeTransaction(['counters'], async tx => { await tx.objectStore('counters').put({ id: counterId(date, prefix), value: normalized, updatedAt: new Date().toISOString() }); });
}
export function backfillReceiptNumbers(prefix?: string): Promise<number> {
  return writeTransaction(['payments', 'counters'], async tx => {
    const [payments, counters] = await Promise.all([tx.objectStore('payments').getAll(), tx.objectStore('counters').getAll()]);
    const plan = planReceiptBackfill(payments, counters, prefix, new Date().toISOString());
    for (const row of plan.payments) await tx.objectStore('payments').put(row);
    for (const row of plan.counters) await tx.objectStore('counters').put(row);
    return plan.payments.length;
  });
}
