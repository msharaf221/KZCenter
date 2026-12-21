import { writeTransaction } from '../../data/transactions';
import { requireRule } from '../../domain/errors';
import type { Expense, ExpenseCategory, PaymentMethod } from '../../domain/models';
import { requireChoice, requireDate, requireLive, requireMoney, requireText } from '../../domain/validation';
import { generateId } from '../../lib/ids';
import { commandAudit, requirePermission, type Actor } from './access';

export type ExpenseDraft = Pick<Expense, 'category' | 'amount' | 'description' | 'date' | 'teacherId'> & {
  /** طريقة الصرف — النقدي بس بيخرج من الدرج */
  method?: PaymentMethod;
};
const categories: ExpenseCategory[] = ['salaries', 'bills', 'maintenance', 'purchases', 'rent', 'other'];
const LINKED_ERROR = 'سند صرف المرتب/السلفة مرتبط بالمرتبات ولا يُعدّل أو يُحذف يدوياً';

/** مصروف بتاريخ يوم مقفول ممنوع — إعادة الفتح الموثقة هي الطريق الوحيد */
async function assertExpenseDayOpen(
  tx: { objectStore(name: 'cashbox_sessions'): { index(name: string): { getAll(key: string): Promise<{ status: string }[]> } } },
  date: string,
) {
  const rows = await tx.objectStore('cashbox_sessions').index('by-date').getAll(date);
  requireRule(
    !(rows.some(row => row.status === 'closed') && !rows.some(row => row.status === 'open')),
    `يوم ${date} مقفول في الدرج — أعد فتحه بصلاحية وسبب موثق قبل تسجيل مصروف بتاريخه`,
  );
}

export async function saveExpense(actor: Actor, draft: ExpenseDraft, id?: string): Promise<Expense> {
  requirePermission(actor, 'expenses', id ? 'edit' : 'create');
  requireText(draft.description, 'الوصف مطلوب');
  requireMoney(draft.amount, true);
  requireDate(draft.date);
  requireChoice(draft.category, categories, 'فئة المصروف غير صحيحة');
  requireChoice(draft.method || 'cash', ['cash', 'wallet', 'instapay', 'card', 'bank', 'other'], 'طريقة الدفع غير صحيحة');
  const saved = await writeTransaction(['expenses', 'cashbox_sessions'], async tx => {
    const store = tx.objectStore('expenses');
    const current = id ? requireLive(await store.get(id), 'المصروف غير موجود') : undefined;
    requireRule(!(current?.payrollId || current?.advanceId), LINKED_ERROR);
    await assertExpenseDayOpen(tx, draft.date);
    if (current && current.date !== draft.date) await assertExpenseDayOpen(tx, current.date);
    const now = new Date().toISOString();
    const row: Expense = {
      ...current,
      id: current?.id || generateId(),
      category: draft.category,
      amount: draft.amount,
      description: draft.description,
      date: draft.date,
      method: draft.method || current?.method || 'cash',
      teacherId: draft.teacherId,
      createdAt: current?.createdAt || now,
      updatedAt: now,
    };
    await store.put(row);
    return row;
  });
  commandAudit(actor, {
    action: id ? 'update' : 'create',
    entity: 'expense',
    entityId: saved.id,
    details: `${id ? 'تعديل' : 'إضافة'} مصروف: ${saved.description} (${saved.amount})`,
  });
  return saved;
}

export async function deleteExpense(actor: Actor, id: string): Promise<void> {
  requirePermission(actor, 'expenses', 'delete');
  const deleted = await writeTransaction(['expenses', 'cashbox_sessions'], async tx => {
    const store = tx.objectStore('expenses');
    const current = requireLive(await store.get(id), 'المصروف غير موجود');
    requireRule(!(current.payrollId || current.advanceId), LINKED_ERROR);
    await assertExpenseDayOpen(tx, current.date);
    const now = new Date().toISOString();
    const row = { ...current, deleted: true, deletedAt: now, deletedBy: actor.id, updatedAt: now };
    await store.put(row);
    return current;
  });
  commandAudit(actor, {
    action: 'delete',
    entity: 'expense',
    entityId: id,
    details: `حذف مصروف: ${deleted.description} (${deleted.amount})`,
  });
}
