import dayjs from 'dayjs';
import { Banknote, CheckCircle2, LockKeyhole, Printer, RefreshCw, Vault } from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';
import Layout from '../components/layout/Layout';
import PageReadError from '../components/layout/PageReadError';
import { useApp } from '../contexts/AppContext';
import { useAuth } from '../contexts/AuthContext';
import { useCommandTask } from '../hooks/useCommandTask';
import { useConfirmDialog } from '../hooks/useConfirmDialog';
import { usePageResource } from '../hooks/usePageResource';
import { METHOD_LABEL, METHOD_ORDER } from '../lib/cashbox';
import { round2 } from '../lib/money';
import { notify } from '../lib/notifications';
import { printTable } from '../lib/printing';
import { formatCurrency, formatDate, formatDateTime, getContrastColor } from '../lib/utils';
import { closeCashDay, openCashDay, reopenCashDay } from '../services/commands/cashbox';
import { loadCashBox, type CashBoxSnapshot } from '../services/queries/cashbox';

/**
 * تقفيل الدرج — شاشة الاستقبال اليومية:
 *   رصيد أول المدة + النقدية المحصّلة − الاستردادات − المصروفات النقدية = المفروض في الدرج
 *   الاستقبال يعدّ الدرج → يكتب المعدود → النظام يطلّع الفرق (عجز/زيادة) ويقفل اليوم.
 * الحساب نفسه في src/lib/cashbox.ts (متجرّب)، والصفحة دي بتحوّله لشاشة.
 */
export default function CashBoxPage() {
  const { settings } = useApp();
  const { user, can } = useAuth();
  const task = useCommandTask();
  const { confirm, dialog } = useConfirmDialog();
  const primaryColor = settings?.primaryColor || '#6366f1';
  const currency = settings?.currency;
  const canClose = can('payments', 'create');
  const canReopen = can('payments', 'delete');

  const [selectedDate, setSelectedDate] = useState(dayjs().format('YYYY-MM-DD'));
  const [openingBalance, setOpeningBalance] = useState('0');
  const [countedCash, setCountedCash] = useState('');
  const [notes, setNotes] = useState('');
  const [reopenReason, setReopenReason] = useState('');

  const query = useCallback(() => loadCashBox({ date: selectedDate }), [selectedDate]);
  const { data, loading, error, reload } = usePageResource<CashBoxSnapshot | null>(query, null);

  const session = data?.session ?? null;
  const totals = data?.totals ?? null;
  const history = data?.history ?? [];
  const isOpen = session?.status === 'open';
  const isClosed = session?.status === 'closed';
  const counted = countedCash.trim() === '' ? null : Math.max(0, Number(countedCash) || 0);
  const expected = isClosed ? (session?.expectedCash ?? 0) : (totals?.expectedCash ?? 0);
  const difference = counted === null ? null : round2(counted - expected);

  const methodRows = useMemo(
    () => METHOD_ORDER.map(method => ({ method, label: METHOD_LABEL[method], amount: totals?.byMethod?.[method] ?? 0 })),
    [totals],
  );

  async function handleOpenDay() {
    await task.run(async () => {
      await openCashDay(user, { date: selectedDate, openingBalance: Math.max(0, Number(openingBalance) || 0) });
      notify.success('تم فتح الدرج. ابدأ تحصيل اليوم عادي.');
      setOpeningBalance('0');
      await reload();
    });
  }

  async function handleCloseDay() {
    if (!session || counted === null) return;
    const ok = await confirm({
      title: 'تقفيل الدرج',
      message: [
        `المفروض في الدرج: ${formatCurrency(expected, currency)}`,
        `المعدود فعلياً: ${formatCurrency(counted, currency)}`,
        `الفرق: ${formatCurrency(difference || 0, currency)}`,
        '',
        'بعد التقفيل مش هينفع تعدّل أرقام اليوم ده.',
      ].join('\n'),
      confirmLabel: 'نعم، اقفل اليوم',
      danger: Math.abs(difference || 0) > 0,
    });
    if (!ok) return;
    await task.run(async () => {
      await closeCashDay(user, { sessionId: session.id, countedCash: counted, notes: notes.trim() || undefined });
      notify.success('تم تقفيل الدرج وحفظ الفرق.');
      setCountedCash('');
      setNotes('');
      await reload();
    });
  }

  async function handleReopen() {
    if (!session || !reopenReason.trim()) return;
    const ok = await confirm({
      title: 'إعادة فتح اليوم المقفول',
      message: 'إعادة الفتح هتسمح بتعديل حركات اليوم، وهتتسجل بسببها وأرقام القفل السابق. متأكد؟',
      confirmLabel: 'نعم، أعد الفتح',
      danger: true,
    });
    if (!ok) return;
    await task.run(async () => {
      await reopenCashDay(user, { sessionId: session.id, reason: reopenReason.trim() });
      notify.success('تمت إعادة فتح اليوم — عدّل الحركات وبعدين اقفله من جديد.');
      setReopenReason('');
      await reload();
    });
  }

  function printClose() {
    if (!totals) return;
    const countedValue = isClosed ? (session?.countedCash ?? 0) : counted;
    const differenceValue = isClosed ? (session?.difference ?? 0) : difference;
    const rows = [
      { label: 'رصيد أول المدة', amount: session?.openingBalance ?? 0 },
      { label: `تحصيل نقدي (${METHOD_LABEL.cash})`, amount: totals.byMethod.cash },
      { label: 'استردادات نقدية', amount: -(totals.cashRefunds ?? totals.refunds) },
      { label: 'مصروفات نقدية', amount: -totals.cashExpenses },
      { label: 'المفروض في الدرج', amount: expected },
      ...(countedValue === null ? [] : [
        { label: 'المعدود فعلياً', amount: countedValue },
        { label: 'الفرق (عجز/زيادة)', amount: differenceValue ?? 0 },
      ]),
      ...METHOD_ORDER.filter(method => method !== 'cash').map(method => ({
        label: `محصّل ${METHOD_LABEL[method]} (مش في الدرج)`,
        amount: totals.byMethod[method],
      })),
      { label: 'استردادات غير نقدية (مش من الدرج)', amount: -(totals.nonCashRefunds ?? 0) },
      { label: 'مصروفات غير نقدية (مش من الدرج)', amount: -(totals.nonCashExpenses ?? 0) },
    ];
    printTable({
      title: 'تقفيل الدرج',
      subtitle: formatDate(selectedDate, 'dddd D MMMM YYYY'),
      settings,
      meta: [
        { label: 'إجمالي المحصّل', value: formatCurrency(totals.collected, currency) },
        { label: 'عدد الدفعات', value: String(totals.paymentsCount) },
        ...(session?.closedByName ? [{ label: 'قفله', value: session.closedByName }] : []),
      ],
      columns: [
        { key: 'label', label: 'البيان' },
        { key: 'amount', label: 'المبلغ', format: 'currency' as const },
      ],
      rows,
      totals: [{ label: 'الحالة', value: isClosed ? 'مقفول' : 'مفتوح' }],
      footer: session?.notes || undefined,
    });
  }

  if (error) return <PageReadError title="تقفيل الدرج" onRetry={reload} />;

  return (
    <Layout title="تقفيل الدرج">
      <div className="space-y-5">
        <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-4 flex flex-wrap items-center gap-3">
          <label htmlFor="cashbox-date" className="text-sm font-semibold text-gray-700">يوم التقفيل</label>
          <input
            id="cashbox-date"
            type="date"
            value={selectedDate}
            max={dayjs().format('YYYY-MM-DD')}
            onChange={event => { setSelectedDate(event.target.value); setCountedCash(''); }}
            className="px-3 py-2 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />
          <button
            type="button"
            onClick={() => { setSelectedDate(dayjs().format('YYYY-MM-DD')); setCountedCash(''); }}
            className="flex items-center gap-2 px-3 py-2 rounded-xl text-sm font-semibold text-gray-700 bg-gray-50 hover:bg-gray-100"
          >
            <RefreshCw size={15} /> النهاردة
          </button>
          <span className="ms-auto text-xs text-gray-500">{formatDate(selectedDate, 'dddd D MMMM YYYY')}</span>
        </div>

        {loading || !totals ? (
          <div className="flex justify-center py-12"><div className="animate-spin w-8 h-8 border-4 border-indigo-500 border-t-transparent rounded-full" /></div>
        ) : (
          <>
            {/* الحالة */}
            <div className={`rounded-2xl border p-5 ${isClosed ? 'bg-emerald-50 border-emerald-100' : isOpen ? 'bg-white border-gray-100' : 'bg-amber-50 border-amber-100'}`}>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  {isClosed ? <CheckCircle2 className="text-emerald-600" size={26} /> : isOpen ? <Vault className="text-indigo-600" size={26} /> : <LockKeyhole className="text-amber-600" size={26} />}
                  <div>
                    <h2 className="text-lg font-bold text-gray-900">
                      {isClosed ? 'اليوم ده مقفول' : isOpen ? 'الدرج مفتوح' : 'الدرج لسه ما اتفتحش'}
                    </h2>
                    <p className="text-xs text-gray-600">
                      {isClosed
                        ? `قفله ${session?.closedByName || 'مستخدم'} في ${session?.closedAt ? formatDateTime(session.closedAt) : '—'}`
                        : isOpen
                          ? `فتحه ${session?.openedByName || 'مستخدم'} في ${session?.openedAt ? formatDateTime(session.openedAt) : '—'} برصيد ${formatCurrency(session?.openingBalance || 0, currency)}`
                          : 'اكتب رصيد أول المدة واضغط «افتح اليوم» عشان تبدأ تحصيل النهاردة.'}
                    </p>
                  </div>
                </div>
                {isClosed && (
                  <button type="button" onClick={printClose} className="flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-bold text-gray-800 bg-white border border-emerald-200 hover:bg-emerald-50">
                    <Printer size={16} /> طباعة التقفيل
                  </button>
                )}
              </div>
              {isClosed && canReopen && (
                <div className="mt-4 flex flex-wrap items-end gap-3 bg-white rounded-xl border border-emerald-100 p-3">
                  <div className="flex-1 min-w-56">
                    <label htmlFor="reopen-reason" className="block text-xs font-semibold text-gray-600 mb-1">سبب إعادة فتح اليوم المقفول (موثق)</label>
                    <input
                      id="reopen-reason"
                      type="text"
                      value={reopenReason}
                      onChange={event => setReopenReason(event.target.value)}
                      placeholder="مثال: دفعة اتسجلت بطريقة غلط"
                      className="w-full px-3 py-2 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => { void handleReopen(); }}
                    disabled={task.pending || !reopenReason.trim()}
                    className="px-5 py-2.5 rounded-xl text-sm font-bold text-white bg-red-600 hover:bg-red-700 disabled:opacity-60"
                  >
                    إعادة فتح اليوم
                  </button>
                </div>
              )}
              {isClosed && !canReopen && (
                <p className="mt-3 text-xs text-gray-500">اليوم مقفول: حركاته ما تتعدلش إلا بإعادة فتح موثقة بصلاحية أعلى.</p>
              )}

              {!session && canClose && (
                <div className="mt-4 flex flex-wrap items-end gap-3 bg-white rounded-xl border border-amber-100 p-3">
                  <div>
                    <label htmlFor="opening-balance" className="block text-xs font-semibold text-gray-600 mb-1">رصيد أول المدة (كاش الموجود في الدرج الصبح)</label>
                    <input
                      id="opening-balance"
                      type="number"
                      inputMode="decimal"
                      min={0}
                      step="0.5"
                      value={openingBalance}
                      onChange={event => setOpeningBalance(event.target.value)}
                      className="w-40 px-3 py-2 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => { void handleOpenDay(); }}
                    disabled={task.pending}
                    className="px-5 py-2.5 rounded-xl text-sm font-bold text-white disabled:opacity-60"
                    style={{ backgroundColor: primaryColor, color: getContrastColor(primaryColor) }}
                  >
                    {task.pending ? 'جاري الفتح...' : 'افتح اليوم'}
                  </button>
                </div>
              )}
            </div>

            {/* الأرقام */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-5">
                <p className="text-xs font-semibold text-gray-500">المفروض في الدرج</p>
                <p className="mt-2 text-3xl font-black text-gray-900">{formatCurrency(expected, currency)}</p>
                <p className="mt-1 text-[11px] text-gray-500">رصيد أول المدة + الكاش − الاسترداد النقدي − المصروف النقدي</p>
              </div>
              <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-5">
                <label htmlFor="counted-cash" className="text-xs font-semibold text-gray-500">المعدود فعلياً</label>
                {isClosed ? (
                  <p className="mt-2 text-3xl font-black text-gray-900">{formatCurrency(session?.countedCash ?? 0, currency)}</p>
                ) : (
                  <input
                    id="counted-cash"
                    type="number"
                    inputMode="decimal"
                    min={0}
                    step="0.5"
                    value={countedCash}
                    disabled={!isOpen || !canClose}
                    onChange={event => setCountedCash(event.target.value)}
                    placeholder="اكتب اللي عدّيته"
                    className="mt-2 w-full px-3 py-2 border border-gray-200 rounded-xl text-2xl font-bold focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:bg-gray-50"
                  />
                )}
                <p className="mt-1 text-[11px] text-gray-500">عُدّ الكاش اللي في الدرج واكتبه هنا</p>
              </div>
              <div className={`rounded-2xl border shadow-sm p-5 ${(difference ?? 0) === 0 ? 'bg-white border-gray-100' : (difference ?? 0) < 0 ? 'bg-red-50 border-red-100' : 'bg-amber-50 border-amber-100'}`}>
                <p className="text-xs font-semibold text-gray-500">الفرق</p>
                <p className={`mt-2 text-3xl font-black ${(difference ?? 0) === 0 ? 'text-gray-900' : (difference ?? 0) < 0 ? 'text-red-700' : 'text-amber-700'}`}>
                  {difference === null ? '—' : formatCurrency(difference, currency)}
                </p>
                <p className="mt-1 text-[11px] text-gray-600">
                  {difference === null ? 'اكتب المعدود عشان يظهر الفرق' : difference === 0 ? 'مطابق تماماً' : difference < 0 ? 'عجز في الدرج' : 'زيادة في الدرج'}
                </p>
              </div>
            </div>

            {/* التحصيل */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-5">
                <h3 className="font-bold text-gray-900 flex items-center gap-2"><Banknote size={18} /> المحصّل بطريقة الدفع</h3>
                <table className="w-full mt-3 text-sm">
                  <tbody>
                    {methodRows.map(row => (
                      <tr key={row.method} className="border-b border-gray-50 last:border-b-0">
                        <td className="py-2 text-gray-600">{row.label}</td>
                        <td className="py-2 text-left font-semibold text-gray-900">{formatCurrency(row.amount, currency)}</td>
                      </tr>
                    ))}
                    <tr className="border-t border-gray-200">
                      <td className="py-2 font-bold text-gray-900">الإجمالي ({totals.paymentsCount} دفعة)</td>
                      <td className="py-2 text-left font-black text-gray-900">{formatCurrency(totals.collected, currency)}</td>
                    </tr>
                  </tbody>
                </table>
                <p className="mt-2 text-[11px] text-gray-500">
                  استردادات: {formatCurrency(totals.refunds, currency)} (منها كاش {formatCurrency(totals.cashRefunds ?? totals.refunds, currency)}) · مصروفات: {formatCurrency(totals.expenses, currency)} (منها كاش {formatCurrency(totals.cashExpenses, currency)}) · صافي محصّل اليوم: {formatCurrency(totals.netCollected ?? totals.collected - totals.refunds, currency)}
                </p>
              </div>

              <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-5">
                <h3 className="font-bold text-gray-900">تحصيل كل موظف</h3>
                {totals.byCollector.length === 0 ? (
                  <p className="mt-3 text-sm text-gray-500">مفيش دفعات مسجلة النهاردة.</p>
                ) : (
                  <table className="w-full mt-3 text-sm">
                    <tbody>
                      {totals.byCollector.map(row => (
                        <tr key={row.userId || row.name} className="border-b border-gray-50 last:border-b-0">
                          <td className="py-2 text-gray-600">{row.name} <span className="text-[11px] text-gray-400">({row.count})</span></td>
                          <td className="py-2 text-left font-semibold text-gray-900">{formatCurrency(row.amount, currency)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>

            {/* التقفيل */}
            {isOpen && (
              <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-5 space-y-3">
                <label htmlFor="close-notes" className="block text-sm font-semibold text-gray-700">ملاحظات على اليوم (اختياري)</label>
                <textarea
                  id="close-notes"
                  value={notes}
                  onChange={event => setNotes(event.target.value)}
                  rows={2}
                  className="w-full px-3 py-2 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  placeholder="مثال: فيه 5 جنيه ناقصين مع الاستقبال"
                />
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={() => { void handleCloseDay(); }}
                    disabled={!canClose || counted === null || task.pending}
                    className="px-5 py-3 rounded-xl text-sm font-bold text-white disabled:opacity-60"
                    style={{ backgroundColor: primaryColor, color: getContrastColor(primaryColor) }}
                  >
                    {task.pending ? 'جاري التقفيل...' : 'قفل الدرج'}
                  </button>
                  <button type="button" onClick={printClose} className="flex items-center gap-2 px-4 py-3 rounded-xl text-sm font-bold text-gray-700 bg-gray-50 hover:bg-gray-100">
                    <Printer size={16} /> طباعة معاينة
                  </button>
                  {!canClose && <span className="text-xs text-amber-700">ليس لديك صلاحية تقفيل الدرج.</span>}
                </div>
              </div>
            )}

            {/* السجل */}
            <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-5">
              <h3 className="font-bold text-gray-900 mb-3">آخر التقفيلات</h3>
              {history.length === 0 ? (
                <p className="text-sm text-gray-500">مفيش تقفيلات مسجلة لسه.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-xs text-gray-500 border-b border-gray-100">
                        <th className="py-2 text-right font-semibold">اليوم</th>
                        <th className="py-2 text-right font-semibold">الحالة</th>
                        <th className="py-2 text-right font-semibold">المفروض</th>
                        <th className="py-2 text-right font-semibold">المعدود</th>
                        <th className="py-2 text-right font-semibold">الفرق</th>
                        <th className="py-2 text-right font-semibold">قفله</th>
                      </tr>
                    </thead>
                    <tbody>
                      {history.map(row => (
                        <tr key={row.id} className="border-b border-gray-50 last:border-b-0">
                          <td className="py-2 text-gray-700">{formatDate(row.date)}</td>
                          <td className="py-2">
                            <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${row.status === 'closed' ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>
                              {row.status === 'closed' ? 'مقفول' : 'مفتوح'}
                            </span>
                          </td>
                          <td className="py-2 text-gray-700">{row.expectedCash === undefined ? '—' : formatCurrency(row.expectedCash, currency)}</td>
                          <td className="py-2 text-gray-700">{row.countedCash === undefined ? '—' : formatCurrency(row.countedCash, currency)}</td>
                          <td className={`py-2 font-semibold ${!row.difference ? 'text-gray-700' : row.difference < 0 ? 'text-red-700' : 'text-amber-700'}`}>
                            {row.difference === undefined ? '—' : formatCurrency(row.difference, currency)}
                          </td>
                          <td className="py-2 text-gray-600">{row.closedByName || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </>
        )}
      </div>
      {dialog}
    </Layout>
  );
}
