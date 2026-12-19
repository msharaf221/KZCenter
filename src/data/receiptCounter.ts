import { counterValue, nextCounterValue, receiptYear } from '../domain/maintenance/receiptNumbers';
import type { Counter, Payment } from '../domain/models';
import { counterId, formatReceiptNo, parseReceiptNo } from '../domain/receipts';

interface CounterStore {
  get(key: string): Promise<Counter | undefined>;
  put(row: Counter): Promise<IDBValidKey>;
}
interface PaymentStore {
  getAll(): Promise<Payment[]>;
}
/**
 * تخصيص رقم إيصال داخل معاملة الدفعة نفسها (الفشل بيرجّع العداد كمان).
 *
 * الرقم بيبدأ من **أعلى رقم موجود فعلاً** في الدفعات لنفس السنة والبادئة، مش من
 * العداد المحلي لوحده: جهاز تاني حصّل ورفع، وبعد السحب (pull) العداد المحلي
 * ممكن يكون ورا، فبدون كده كان بيرجّع أرقام صادرة بالفعل.
 */
export async function allocateReceiptNumber(counters: CounterStore, payments: PaymentStore, date: string, prefix?: string): Promise<string> {
  const year = receiptYear(date);
  const id = counterId(date, prefix);
  const wanted = (prefix || '').trim();
  const existing = await counters.get(id);
  let highest = existing ? counterValue(existing.value) : 0;
  for (const row of await payments.getAll()) {
    const parsed = row.receiptNo ? parseReceiptNo(row.receiptNo) : null;
    if (!parsed || parsed.year !== year || parsed.prefix !== wanted) continue;
    if (parsed.seq > highest) highest = parsed.seq;
  }
  const value = nextCounterValue(highest);
  await counters.put({ id, value, updatedAt: new Date().toISOString() });
  return formatReceiptNo({ prefix: prefix || '', year, seq: value });
}
