import dayjs from 'dayjs';
import { Edit2, Plus, Search, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import Layout from '../components/layout/Layout';
import PageReadError from '../components/layout/PageReadError';
import ConfirmDialog from '../components/ui/ConfirmDialog';
import Modal from '../components/ui/Modal';
import Pagination from '../components/ui/Pagination';
import { useApp } from '../contexts/AppContext';
import { useAuth } from '../contexts/AuthContext';
import type { Expense, PaymentMethod, Teacher } from '../domain/models';
import { useCommandTask } from '../hooks/useCommandTask';
import { usePageResource } from '../hooks/usePageResource';
import { METHOD_LABEL, METHOD_ORDER } from '../lib/cashbox';
import { notify } from '../lib/notifications';
import { formatCurrency, formatDate, getContrastColor } from '../lib/utils';
import { deleteExpense, saveExpense } from '../services/commands/expenses';
import { addTeacherAdvance } from '../services/payroll/advances';
import { loadExpensesList } from '../services/queries/expenses';
import { loadTeachersList } from '../services/queries/teachers';

const PAGE_SIZE = 20;

export default function PayrollPage() {
  const task = useCommandTask();
  const { settings } = useApp();
  const { user, can } = useAuth();
  const canWrite = can('payroll', 'money') || can('expenses', 'create');
  const canDelete = can('expenses', 'delete');
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<Expense | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [teachers, setTeachers] = useState<Teacher[]>([]);
  
  const [form, setForm] = useState<{
    kind: 'salary' | 'advance';
    teacherId: string;
    amount: number;
    description: string;
    date: string;
    method: PaymentMethod;
  }>({
    kind: 'salary',
    teacherId: '',
    amount: 0,
    description: 'راتب شهر ' + dayjs().format('MM-YYYY'),
    date: dayjs().format('YYYY-MM-DD'),
    method: 'cash',
  });

  const query = useCallback(() => loadExpensesList({ page, pageSize: PAGE_SIZE, search, categoryFilter: 'salaries' }), [page, search]);
  const { data: { expenses, total }, loading, reload: load, error } = usePageResource(query, {
    allExpenses: [], expenses: [], total: 0,
  });

  useEffect(() => { setPage(1); }, [search]);

  useEffect(() => {
    loadTeachersList({ page: 1, pageSize: 1000, search: '' })
      .then(res => setTeachers(res.teachers))
      .catch(console.error);
  }, []);

  function openAdd() {
    setEditing(null);
    setForm({ kind: 'salary', teacherId: '', amount: 0, description: 'راتب شهر ' + dayjs().format('MM-YYYY'), date: dayjs().format('YYYY-MM-DD'), method: 'cash' });
    setShowModal(true);
  }

  function openEdit(e: Expense) {
    if (e.payrollId || e.advanceId) { notify.error('هذا السند مرتبط بكشف راتب أو سلفة ولا يمكن تعديله يدوياً'); return; }
    setEditing(e);
    setForm({ kind: 'salary', teacherId: e.teacherId || '', amount: e.amount, description: e.description, date: e.date, method: e.method || 'cash' });
    setShowModal(true);
  }

  async function handleSave() {
    if (!form.amount || form.amount <= 0) {
      notify.error('المبلغ غير صحيح');
      return;
    }
    if (!editing && form.kind === 'advance' && !form.teacherId) {
      notify.error('اختر المدرس صاحب السلفة');
      return;
    }
    await task.run(async () => {
      if (!editing && form.kind === 'advance') {
        // السلفة بتخرج بسند صرف مرتبط وطريقة صرف، وبتتخصم من كشف الشهر
        const result = await addTeacherAdvance({
          teacherId: form.teacherId,
          amount: form.amount,
          date: form.date,
          reason: form.description,
          method: form.method,
          userId: user?.id,
          username: user?.username,
        });
        if (!result.success) throw new Error(result.error || 'تعذّر صرف السلفة');
        notify.success('تم صرف السلفة');
      } else {
        await saveExpense(user, { category: 'salaries', amount: form.amount, description: form.description, date: form.date, teacherId: form.teacherId || undefined, method: form.method }, editing?.id);
        notify.success(editing ? 'تم تحديث الدفعة' : 'تم صرف الراتب');
      }
      setShowModal(false);
      await load();
    });
  }

  const totalPages = Math.ceil(total / PAGE_SIZE);

  if (error) return <PageReadError title="الرواتب" onRetry={load} />;

  return (
    <Layout title="إدارة الرواتب (دفعات بسيطة)">
      <div className="space-y-5">
        <div className="flex flex-col sm:flex-row gap-4 items-center justify-between bg-white p-4 rounded-2xl shadow-sm border border-gray-100">
          <div className="relative w-full sm:w-96">
            <Search className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400" size={18} />
            <input type="text" placeholder="بحث في دفعات الرواتب..."
              value={search} onChange={e => setSearch(e.target.value)}
              className="w-full pl-3 pr-10 py-2.5 bg-gray-50 border-transparent rounded-xl text-sm focus:border-indigo-500 focus:bg-white focus:ring-0 transition-colors" />
          </div>
          {canWrite && (
            <button onClick={openAdd}
              className="w-full sm:w-auto px-5 py-2.5 text-white rounded-xl text-sm font-medium transition-colors flex items-center justify-center gap-2"
              style={{ backgroundColor: settings?.primaryColor || '#1C5A46', color: getContrastColor(settings?.primaryColor || '#1C5A46') }}>
              <Plus size={18} /> صرف راتب
            </button>
          )}
        </div>

        <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-right text-sm">
              <thead className="bg-gray-50 text-gray-500">
                <tr>
                  <th className="px-4 py-3">التاريخ</th>
                  <th className="px-4 py-3">المدرس/الموظف</th>
                  <th className="px-4 py-3">المبلغ</th>
                  <th className="px-4 py-3">طريقة الصرف</th>
                  <th className="px-4 py-3">البيان</th>
                  <th className="px-4 py-3">إجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {loading && expenses.length === 0 ? (
                  <tr><td colSpan={6} className="px-4 py-8 text-center text-gray-400">جاري التحميل...</td></tr>
                ) : expenses.length === 0 ? (
                  <tr><td colSpan={6} className="px-4 py-8 text-center text-gray-400">لا يوجد رواتب مسجلة{search ? ' مطابقة للبحث' : ''}</td></tr>
                ) : (
                  expenses.map(e => (
                    <tr key={e.id} className="hover:bg-gray-50/70 transition-colors">
                      <td className="px-4 py-3 whitespace-nowrap">{formatDate(e.date, 'YYYY/MM/DD')}</td>
                      <td className="px-4 py-3">
                        {e.teacherId ? (
                          <Link to={`/teachers/${e.teacherId}`} className="font-medium text-indigo-600 hover:underline">
                            {teachers.find(t => t.id === e.teacherId)?.name || 'غير معروف'}
                          </Link>
                        ) : <span className="text-gray-400">—</span>}
                      </td>
                      <td className="px-4 py-3 font-bold text-gray-900 whitespace-nowrap">{formatCurrency(e.amount, settings?.currency)}</td>
                      <td className="px-4 py-3 text-gray-600 whitespace-nowrap">{METHOD_LABEL[e.method || 'cash']}</td>
                      <td className="px-4 py-3 text-gray-600 max-w-xs truncate" title={e.description}>{e.description}</td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="flex items-center gap-1">
                          {canWrite && !e.payrollId && !e.advanceId && (
                            <button onClick={() => openEdit(e)} className="p-1.5 text-gray-400 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors" title="تعديل">
                              <Edit2 size={16} />
                            </button>
                          )}
                          {canDelete && !e.payrollId && !e.advanceId && (
                            <button onClick={() => setDeleteId(e.id)} className="p-1.5 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors" title="حذف">
                              <Trash2 size={16} />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          {totalPages > 1 && (
            <div className="px-4 py-3 border-t border-gray-100 bg-gray-50/50">
              <Pagination currentPage={page} totalPages={totalPages} onPageChange={setPage} totalItems={total} pageSize={PAGE_SIZE} />
            </div>
          )}
        </div>
      </div>

      <Modal isOpen={showModal} onClose={() => { if (!task.pending) setShowModal(false); }} title={editing ? 'تعديل دفعة' : form.kind === 'advance' ? 'صرف سلفة جديدة' : 'صرف راتب جديد'}>
        <div className="space-y-4">
          {!editing && (
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">النوع</label>
              <select value={form.kind} onChange={e => setForm({ ...form, kind: e.target.value as 'salary' | 'advance' })}
                className="w-full px-3 py-2 border border-gray-200 rounded-xl text-sm focus:outline-none focus:border-indigo-500 bg-white">
                <option value="salary">راتب</option>
                <option value="advance">سلفة (تتخصم من كشف الشهر)</option>
              </select>
            </div>
          )}
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">المدرس / الموظف{form.kind === 'advance' && !editing ? '' : ' (اختياري)'}</label>
            <select value={form.teacherId} onChange={e => setForm({ ...form, teacherId: e.target.value })}
              className="w-full px-3 py-2 border border-gray-200 rounded-xl text-sm focus:outline-none focus:border-indigo-500 bg-white">
              <option value="">بدون تحديد</option>
              {teachers.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">المبلغ</label>
              <input type="number" min="0" value={form.amount || ''} onChange={e => setForm({ ...form, amount: +e.target.value })}
                className="w-full px-3 py-2 border border-gray-200 rounded-xl text-sm focus:outline-none focus:border-indigo-500" autoFocus />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">التاريخ</label>
              <input type="date" value={form.date} onChange={e => setForm({ ...form, date: e.target.value })}
                className="w-full px-3 py-2 border border-gray-200 rounded-xl text-sm focus:outline-none focus:border-indigo-500" />
            </div>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">طريقة الصرف</label>
            <select value={form.method} onChange={e => setForm({ ...form, method: e.target.value as PaymentMethod })}
              className="w-full px-3 py-2 border border-gray-200 rounded-xl text-sm focus:outline-none focus:border-indigo-500 bg-white">
              {METHOD_ORDER.map(method => <option key={method} value={method}>{METHOD_LABEL[method]}</option>)}
            </select>
            <p className="text-xs text-gray-400 mt-1">النقدي بس بيخرج من الدرج؛ المحفظة والتحويل بيظهروا منفصلين في تقفيل اليوم.</p>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">البيان / الوصف</label>
            <input type="text" value={form.description} onChange={e => setForm({ ...form, description: e.target.value })}
              className="w-full px-3 py-2 border border-gray-200 rounded-xl text-sm focus:outline-none focus:border-indigo-500" />
          </div>
          <div className="pt-2">
            <button disabled={task.pending} onClick={handleSave}
              className="w-full py-2.5 text-white rounded-xl text-sm font-medium transition-colors"
              style={{ backgroundColor: settings?.primaryColor || '#1C5A46', color: getContrastColor(settings?.primaryColor || '#1C5A46') }}>
              {task.pending ? 'جاري الحفظ...' : 'حفظ'}
            </button>
          </div>
        </div>
      </Modal>

      <ConfirmDialog isOpen={!!deleteId} onCancel={() => { if (!task.pending) setDeleteId(null); }}
        title="حذف الدفعة" message="هل أنت متأكد من حذف دفعة الراتب هذه؟"
        confirmLabel="حذف الدفعة" danger={true}
        onConfirm={async () => {
          if (!deleteId) return;
          await task.run(async () => {
            await deleteExpense(user, deleteId);
            notify.success('تم حذف الدفعة');
            setDeleteId(null);
            await load();
          });
        }} />
    </Layout>
  );
}
