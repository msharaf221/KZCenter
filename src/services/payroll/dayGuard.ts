import type { PaymentMethod } from '../../domain/models';

/** طرق الصرف المقبولة لراتب/سلفة — النقدي بس بيخرج من الدرج */
export const PAYROLL_METHODS: PaymentMethod[] = ['cash', 'wallet', 'instapay', 'card', 'bank', 'other'];

export function isPayrollMethod(method: unknown): method is PaymentMethod {
  return typeof method === 'string' && (PAYROLL_METHODS as string[]).includes(method);
}

interface CashboxTx {
  objectStore(name: 'cashbox_sessions'): {
    index(name: string): { getAll(key: string): Promise<{ status: string }[]> };
  };
}

/**
 * صرف راتب/سلفة بتاريخ يوم درج مقفول ممنوع — نفس قاعدة cashbox:
 * يوم فيه وردية مقفولة ومفيش وردية مفتوحة = مقفول، وإعادة الفتح
 * الموثقة بصلاحية وسبب هي الطريق الوحيد. الفحص جوه نفس معاملة
 * الكتابة عشان ما يحصلش سباق مع تقفيل متزامن.
 */
export async function assertPayrollDayOpen(tx: CashboxTx, date: string): Promise<void> {
  const rows = await tx.objectStore('cashbox_sessions').index('by-date').getAll(date);
  if (rows.some(row => row.status === 'closed') && !rows.some(row => row.status === 'open')) {
    throw new Error(
      `يوم ${date} مقفول في الدرج — أعد فتحه بصلاحية وسبب موثق قبل صرف راتب أو سلفة بتاريخه`,
    );
  }
}
