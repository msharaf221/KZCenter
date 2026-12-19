import { GraduationCap } from 'lucide-react';
import type { DashboardData } from '../../services/queries/dashboard';
import { formatDate, getStatusLabel } from '../../lib/utils';

interface RecentStudentsCardProps {
  recentStudents: DashboardData['recentStudents'];
}

export default function RecentStudentsCard({ recentStudents }: RecentStudentsCardProps) {
  return (
    <section className="kz-card overflow-hidden">
      <div className="px-5 sm:px-6 py-4 border-b border-gray-100">
        <p className="kz-eyebrow">آخر التسجيلات</p>
        <h3 className="kz-section-title mt-1">آخر الطلاب المسجلين</h3>
      </div>
      {recentStudents.length === 0 ? (
        <div className="kz-empty">
          <GraduationCap size={28} className="opacity-30" aria-hidden="true" />
          <p>لا يوجد طلاب حتى الآن</p>
        </div>
      ) : (
        <ul className="kz-divide">
          {recentStudents.map(student => (
            <li key={student.id} className="flex items-center gap-3 px-5 sm:px-6 py-3">
              <span className="w-8 h-8 rounded-full bg-gray-100 text-gray-500 flex items-center justify-center text-xs font-semibold shrink-0">
                {student.name?.trim()?.[0] || 'ط'}
              </span>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold text-gray-900 truncate">{student.name}</p>
                <p className="text-xs text-gray-500 kz-num truncate" dir="ltr">{student.parentPhone}</p>
              </div>
              <div className="text-left shrink-0">
                <span
                  className="kz-chip"
                  data-tone={student.status === 'active' ? 'ok' : 'muted'}
                >
                  {getStatusLabel(student.status)}
                </span>
                <p className="text-xs text-gray-400 mt-1 kz-num">{formatDate(student.createdAt)}</p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
