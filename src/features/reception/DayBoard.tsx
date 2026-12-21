import { CalendarClock, CheckCircle2, Clock, Users2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { DashboardData } from '../../services/queries/dashboard';
import { dayjs, formatCurrency, getArabicDay } from '../../lib/utils';

interface DayBoardProps {
  todayGroups: DashboardData['todayGroups'];
  todayKey: string;
  currency?: string;
  showMoney: boolean;
  /** صافي محصّل اليوم كله (كل المجموعات والبنود ناقص الاستردادات) من استعلام اللوحة */
  collectedTodayNet?: number;
}

type SessionState = 'done' | 'live' | 'missed' | 'upcoming';

function stateOf(group: DashboardData['todayGroups'][number], now: string): SessionState {
  if (group.attendance.recorded) return 'done';
  const start = group.slot?.startTime;
  const end = group.slot?.endTime;
  if (!start || !end) return 'upcoming';
  if (now >= end) return 'missed';
  if (now >= start) return 'live';
  return 'upcoming';
}

const STATE_CHIP: Record<SessionState, { label: string; tone: string }> = {
  done: { label: 'الحضور متسجل', tone: 'ok' },
  live: { label: 'شغالة دلوقتي', tone: 'brand' },
  missed: { label: 'الحضور مش متسجل', tone: 'warn' },
  upcoming: { label: 'لسه جاية', tone: 'muted' },
};

/** لوحة اليوم: خط زمني لحصص النهاردة، حالة الحضور، وعمود الفلوس. */
export default function DayBoard({ todayGroups, todayKey, currency, showMoney, collectedTodayNet }: DayBoardProps) {
  const now = dayjs().format('HH:mm');
  const recorded = todayGroups.filter(group => group.attendance.recorded).length;
  const collected = collectedTodayNet ?? todayGroups.reduce((sum, group) => sum + group.collectedToday, 0);

  return (
    <section className="kz-card overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 sm:px-6 py-4 border-b border-gray-100">
        <div>
          <p className="kz-eyebrow">جدول اليوم</p>
          <h3 className="kz-section-title mt-1 flex items-center gap-2">
            <CalendarClock size={18} className="text-gray-400" aria-hidden="true" />
            {getArabicDay(todayKey)}
            <span className="text-sm font-normal text-gray-400">· {todayGroups.length} حصة</span>
          </h3>
        </div>
        <div className="flex items-center gap-2">
          {showMoney && (
            <span className="kz-chip" data-tone="ok">
              صافي محصّل النهاردة {formatCurrency(collected, currency)}
            </span>
          )}
          <span className="kz-chip" data-tone="muted">
            {recorded} من {todayGroups.length} حضور متسجل
          </span>
          <Link to="/attendance" className="kz-btn kz-btn--sm">فتح الحضور</Link>
        </div>
      </div>

      {todayGroups.length === 0 ? (
        <div className="kz-empty">
          <CalendarClock size={28} className="opacity-30" aria-hidden="true" />
          <p>لا توجد حصص اليوم</p>
        </div>
      ) : (
        <ol className="kz-timeline px-5 sm:px-6 py-3">
          {todayGroups.map(group => {
            const state = stateOf(group, now);
            const chip = STATE_CHIP[state];
            return (
              <li key={group.id} className="kz-timeline-row" data-state={state}>
                <div className="kz-timeline-time">{group.slot?.startTime || '—'}</div>
                <div className="kz-timeline-body">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-gray-900 truncate">{group.name}</p>
                      <p className="text-xs text-gray-500 mt-0.5 truncate">
                        {group.courseName} · {group.teacherName}
                        {group.slot?.room ? ` · ${group.slot.room}` : ''}
                      </p>
                      <div className="flex flex-wrap items-center gap-2 mt-2">
                        <span className="kz-chip" data-tone={chip.tone}>{chip.label}</span>
                        <span className="text-xs text-gray-400 flex items-center gap-1">
                          <Users2 size={13} aria-hidden="true" /> {group.studentIds.length} طالب
                        </span>
                        {group.attendance.recorded && (
                          <span className="text-xs text-gray-400 flex items-center gap-1">
                            <CheckCircle2 size={13} aria-hidden="true" />
                            {group.attendance.present} حاضر
                            {group.attendance.absent > 0 ? ` · ${group.attendance.absent} غايب` : ''}
                            {group.attendance.late > 0 ? ` · ${group.attendance.late} متأخر` : ''}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="text-left shrink-0">
                      <p className="text-xs text-gray-400 flex items-center justify-end gap-1">
                        <Clock size={12} aria-hidden="true" />
                        {group.slot ? `${group.slot.startTime} - ${group.slot.endTime}` : '—'}
                      </p>
                      {showMoney && (
                        <p className="text-sm font-semibold text-gray-900 kz-num mt-1">
                          {formatCurrency(group.collectedToday, currency)}
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
