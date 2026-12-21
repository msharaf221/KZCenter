import { readSnapshot } from '../../data/readers';
import { canViewFinancialReports } from '../../lib/permissions';
import { requireSessionPermission, type Actor } from '../commands/access';

/**
 * بيانات صفحة التقارير بصلاحية مفروضة في الاستعلام نفسه:
 * - `reports:view` شرط الدخول (مسؤول/محاسب/مشرف).
 * - من غير `reports:money` (المشرف الأكاديمي) البيانات المالية ما بتتقراش
 *   أصلاً: لا دفعات ولا مصروفات ولا مستردات ولا أقساط/ديون، وأرصدة
 *   الطلاب وهواتف أولياء الأمور بتتشال من صفوف الطلاب.
 */
export async function loadReportData(actor?: Actor) {
  const resolved = requireSessionPermission(actor, 'reports', 'view');
  const financial = canViewFinancialReports(resolved.role);
  const snapshot = await readSnapshot(
    financial
      ? ['students', 'teachers', 'courses', 'groups', 'payments', 'expenses', 'refunds', 'installments']
      : ['students', 'teachers', 'courses', 'groups'],
  );
  if (!financial) {
    return {
      students: snapshot.students.map(student => ({
        ...student,
        totalPaid: 0,
        totalOwed: 0,
        phone: undefined,
        parentPhone: '',
        notes: undefined,
      })),
      teachers: snapshot.teachers,
      courses: snapshot.courses,
      groups: snapshot.groups,
      payments: [],
      expenses: [],
      refunds: [],
      installments: [],
    };
  }
  snapshot.refunds.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  return snapshot;
}
