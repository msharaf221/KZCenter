import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Plus, Undo2, UserRound } from 'lucide-react';
import Modal from '../../components/ui/Modal';
import SessionPicker from '../../components/SessionPicker';
import StudentPicker from '../students/StudentPicker';
import type { Course, Group } from '../../domain/models/catalog';
import type { Settings } from '../../domain/models/settings';
import type { Student } from '../../domain/models/people';
import type { GroupEnrollmentEntry } from '../../domain/membership/types';
import { proratedFirstPeriod, resolveSessionsPerMonth } from '../../lib/billing';
import { notify } from '../../lib/notifications';
import { calculateEffectivePrice } from '../../services/pricingService';
import { formatCurrency } from '../../lib/utils';

interface GroupStudentsDialogProps {
  group: Group;
  courses: Course[];
  students: Student[];
  settings: Settings | null;
  canEnroll: boolean;
  canRenew: boolean;
  canTransfer: boolean;
  pending: boolean;
  onClose: () => void;
  onEnroll: (groupId: string, entries: GroupEnrollmentEntry[], startSession: number) => Promise<boolean>;
  onUndoEnroll: (groupId: string, studentIds: string[]) => Promise<boolean>;
  onRenew: (student: Student, groupId: string) => void;
  onTransfer: (student: Student, groupId: string) => void;
  onRemove: (student: Student, groupId: string) => void;
}

interface PriceDraft {
  priceOverride: string;
  discountPercent: string;
}

const EMPTY_DRAFT: PriceDraft = { priceOverride: '', discountPercent: '' };

function parseDraft(draft: PriceDraft): { priceOverride?: number; discountPercent?: number } | null {
  const priceRaw = draft.priceOverride.trim();
  const discountRaw = draft.discountPercent.trim();
  const priceOverride = priceRaw === '' ? undefined : Number(priceRaw);
  const discountPercent = discountRaw === '' ? undefined : Number(discountRaw);
  if (priceOverride !== undefined && (!Number.isFinite(priceOverride) || priceOverride < 0)) return null;
  if (discountPercent !== undefined && (!Number.isFinite(discountPercent) || discountPercent < 0 || discountPercent > 100)) return null;
  return { priceOverride, discountPercent };
}

/**
 * إضافة الطلاب للمجموعة — شاشة واحدة سريعة:
 *   اكتب اسم/تليفون/كود → اختار → (سعر أو خصم لو محتاج) → أضف.
 * بعد الإضافة الشاشة بتفضل مفتوحة والبحث بيرجع فاضي وجاهز للاسم اللي بعده،
 * وفي زر «تراجع» عن آخر دفعة لو حصل غلط.
 */
export default function GroupStudentsDialog({
  group,
  courses,
  students,
  settings,
  canEnroll,
  canRenew,
  canTransfer,
  pending,
  onClose,
  onEnroll,
  onUndoEnroll,
  onRenew,
  onTransfer,
  onRemove,
}: GroupStudentsDialogProps) {
  const navigate = useNavigate();
  const mounted = useRef(true);
  const [selectedStudentIds, setSelectedStudentIds] = useState<string[]>([]);
  const [drafts, setDrafts] = useState<Record<string, PriceDraft>>({});
  const [bulkDraft, setBulkDraft] = useState<PriceDraft>(EMPTY_DRAFT);
  const [startSession, setStartSession] = useState(1);
  const [addedThisSession, setAddedThisSession] = useState(0);
  const [lastBatch, setLastBatch] = useState<{ ids: string[]; names: string[] } | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const course = courses.find(item => item.id === group.courseId);
  const openSeats = Math.max(0, group.maxStudents - group.studentIds.length);
  const canAddStudents = group.status !== 'ended' && group.status !== 'full' && openSeats > 0;
  const monthlyPrice = calculateEffectivePrice({ group, course });
  const sessionsPerMonth = resolveSessionsPerMonth({
    courseSessionsPerMonth: course?.sessionsPerMonth,
    settingSessionsPerMonth: settings?.sessionsPerMonth,
  });
  const firstPeriodPrice = startSession > 1
    ? proratedFirstPeriod(monthlyPrice, startSession, sessionsPerMonth)
    : monthlyPrice;
  const studentById = new Map(students.map(student => [student.id, student]));

  function draftFor(studentId: string): PriceDraft {
    return drafts[studentId] || EMPTY_DRAFT;
  }

  function updateDraft(studentId: string, patch: Partial<PriceDraft>) {
    setDrafts(current => ({ ...current, [studentId]: { ...(current[studentId] || EMPTY_DRAFT), ...patch } }));
  }

  function applyBulkPrice() {
    const parsed = parseDraft(bulkDraft);
    if (!parsed) { notify.error('السعر أو نسبة الخصم غير صحيحة'); return; }
    setDrafts(current => {
      const next = { ...current };
      for (const id of selectedStudentIds) next[id] = { ...(next[id] || EMPTY_DRAFT), ...bulkDraft };
      return next;
    });
  }

  function resetBatch() {
    setSelectedStudentIds([]);
    setDrafts({});
    setBulkDraft(EMPTY_DRAFT);
  }

  async function addSelected() {
    if (pending || selectedStudentIds.length === 0) return;
    const entries: GroupEnrollmentEntry[] = [];
    for (const studentId of selectedStudentIds) {
      const parsed = parseDraft(draftFor(studentId));
      if (!parsed) { notify.error('السعر أو نسبة الخصم غير صحيحة'); return; }
      entries.push({
        studentId,
        ...parsed,
        discountReason: parsed.discountPercent || parsed.priceOverride ? 'تسعير عند الإضافة' : undefined,
      });
    }
    const names = selectedStudentIds.map(id => studentById.get(id)?.name || '');
    const succeeded = await onEnroll(group.id, entries, startSession);
    if (!succeeded || !mounted.current) return;
    setAddedThisSession(current => current + entries.length);
    setLastBatch({ ids: entries.map(entry => entry.studentId), names });
    resetBatch();
    notify.success(`تم تسجيل ${entries.length} طالب. اكتب اسم اللي بعده في نفس الخانة.`);
  }

  async function undoLastBatch() {
    if (!lastBatch || pending) return;
    const succeeded = await onUndoEnroll(group.id, lastBatch.ids);
    if (!succeeded || !mounted.current) return;
    setAddedThisSession(current => Math.max(0, current - lastBatch.ids.length));
    setLastBatch(null);
    notify.success('تم التراجع عن آخر إضافة');
  }

  return (
    <Modal isOpen onClose={onClose} title={`طلاب مجموعة: ${group.name}`} size="lg">
      <div className="mb-5 space-y-3">
        <div className="kz-panel p-4 space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h3 className="kz-section-title">إضافة طلاب للمجموعة</h3>
              <p className="mt-1 text-xs kz-muted">
                المتاح {openSeats} من {group.maxStudents} مكان · الاشتراك {formatCurrency(monthlyPrice, settings?.currency)} لكل طالب شهريًا
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {addedThisSession > 0 && (
                <span className="kz-chip" data-tone="ok">أضفت {addedThisSession} في الجلسة دي</span>
              )}
              {selectedStudentIds.length > 0 && (
                <span className="kz-chip" data-tone="brand">مختار {selectedStudentIds.length}</span>
              )}
            </div>
          </div>

          {!canEnroll ? (
            <p className="kz-card-flat p-3 text-xs kz-muted">ليس لديك صلاحية تسجيل طلاب في المجموعات.</p>
          ) : !canAddStudents ? (
            <p className="kz-card-flat p-3 text-xs font-semibold" style={{ color: 'var(--kz-warn)' }}>
              {group.status === 'ended' ? 'المجموعة منتهية ولا تقبل تسجيلات جديدة.' : group.status === 'full' || openSeats === 0 ? 'المجموعة مكتملة ولا توجد أماكن متاحة.' : 'لا يمكن التسجيل في هذه المجموعة الآن.'}
            </p>
          ) : (
            <>
              <div className="kz-card-flat p-3 space-y-2">
                <SessionPicker
                  size="sm"
                  sessions={sessionsPerMonth}
                  value={startSession}
                  onChange={setStartSession}
                  label="يبدأ التسجيل من الحصة"
                />
                <p className="text-xs font-semibold" style={{ color: 'var(--kz-brand)' }}>
                  القسط الأول لكل طالب: {formatCurrency(firstPeriodPrice, settings?.currency)}
                </p>
              </div>

              <StudentPicker
                key={`group-student-picker-${group.id}`}
                students={students.filter(student => !group.studentIds.includes(student.id))}
                selectedIds={selectedStudentIds}
                onChange={setSelectedStudentIds}
                multiple
                autoFocus
                clearQueryOnSelect
                showSelectedChips={false}
                maxSelections={openSeats}
                disabled={pending}
                placeholder="اسم الطالب أو تليفونه أو كوده — اختار وبعدها اكتب اللي بعده"
                emptyHint="اكتب اسم الطالب أو رقم هاتفه أو كوده (STU-...)، واختار من النتائج."
              />

              {selectedStudentIds.length > 0 && (
                <div className="kz-card-flat p-3 space-y-3">
                  <div className="flex flex-wrap items-end gap-x-3 gap-y-2">
                    <span className="w-full text-xs font-semibold kz-muted">تطبيق على المختارين كلهم:</span>
                    <label className="flex flex-col gap-1 text-[11px] kz-muted">
                      سعر شهري خاص
                      <input
                        type="number"
                        min={0}
                        step="1"
                        value={bulkDraft.priceOverride}
                        onChange={event => setBulkDraft(current => ({ ...current, priceOverride: event.target.value }))}
                        className="kz-field kz-num"
                        style={{ width: '5.5rem', height: '2rem', fontSize: '0.8125rem' }}
                      />
                    </label>
                    <label className="flex flex-col gap-1 text-[11px] kz-muted">
                      خصم %
                      <input
                        type="number"
                        min={0}
                        max={100}
                        step="1"
                        value={bulkDraft.discountPercent}
                        onChange={event => setBulkDraft(current => ({ ...current, discountPercent: event.target.value }))}
                        className="kz-field kz-num"
                        style={{ width: '4.5rem', height: '2rem', fontSize: '0.8125rem' }}
                      />
                    </label>
                    <button type="button" onClick={applyBulkPrice} className="kz-btn kz-btn--sm">طبّق</button>
                  </div>

                  <div className="max-h-44 overflow-y-auto kz-divide">
                    {selectedStudentIds.map(studentId => {
                      const student = studentById.get(studentId);
                      const draft = draftFor(studentId);
                      return (
                        <div key={studentId} className="flex flex-wrap items-center gap-x-2 gap-y-1 py-2">
                          <span className="w-full min-w-0 truncate text-sm font-semibold sm:w-auto sm:flex-1" style={{ color: 'var(--kz-ink)' }}>
                            {student?.name || 'طالب'}
                            <span className="ms-1 text-[11px] font-normal kz-muted">{student?.parentPhone || ''}</span>
                          </span>
                          <input
                            aria-label={`سعر خاص لـ ${student?.name || 'طالب'}`}
                            type="number"
                            min={0}
                            step="1"
                            placeholder="سعر"
                            value={draft.priceOverride}
                            onChange={event => updateDraft(studentId, { priceOverride: event.target.value })}
                            className="kz-field kz-num"
                            style={{ width: '5.5rem', height: '2rem', fontSize: '0.8125rem' }}
                          />
                          <input
                            aria-label={`خصم % لـ ${student?.name || 'طالب'}`}
                            type="number"
                            min={0}
                            max={100}
                            step="1"
                            placeholder="خصم %"
                            value={draft.discountPercent}
                            onChange={event => updateDraft(studentId, { discountPercent: event.target.value })}
                            className="kz-field kz-num"
                            style={{ width: '4.5rem', height: '2rem', fontSize: '0.8125rem' }}
                          />
                          <button
                            type="button"
                            onClick={() => setSelectedStudentIds(current => current.filter(id => id !== studentId))}
                            className="kz-btn kz-btn--ghost kz-btn--sm"
                          >
                            إزالة
                          </button>
                        </div>
                      );
                    })}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-[11px] leading-5 kz-muted">هيتعمل قسط شهري لكل طالب بسعره. مفيش تحصيل تلقائي.</p>
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => { void addSelected(); }}
                      className="kz-btn kz-btn--primary"
                    >
                      <Plus size={16} /> أضف {selectedStudentIds.length} للمجموعة
                    </button>
                  </div>
                </div>
              )}

              {lastBatch && (
                <div className="flex flex-wrap items-center justify-between gap-2 kz-card-flat p-3 text-xs">
                  <span style={{ color: 'var(--kz-ok)' }}>
                    اتسجلوا: {lastBatch.names.slice(0, 3).join('، ')}{lastBatch.names.length > 3 ? ` و${lastBatch.names.length - 3} آخرين` : ''}
                  </span>
                  <button type="button" disabled={pending} onClick={() => { void undoLastBatch(); }} className="kz-btn kz-btn--sm">
                    <Undo2 size={13} /> تراجع
                  </button>
                </div>
              )}
            </>
          )}
        </div>

        <div className="kz-card-flat">
          {group.studentIds.length === 0 ? (
            <p className="kz-empty py-6 text-center">لا يوجد طلاب في هذه المجموعة</p>
          ) : (
            <ul className="kz-divide">
              {group.studentIds.map(studentId => {
                const student = studentById.get(studentId);
                if (!student) return null;
                return (
                  <li key={studentId} className="flex items-center justify-between gap-2 p-3">
                    <button
                      type="button"
                      className="flex min-w-0 flex-1 items-center gap-2 text-right"
                      onClick={() => navigate(`/students/${studentId}`)}
                      title="عرض ملف الطالب"
                    >
                      <span className="kz-chip" data-tone="muted" aria-hidden="true"><UserRound size={13} /></span>
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-semibold" style={{ color: 'var(--kz-ink)' }}>{student.name}</span>
                        <span className="block truncate text-xs kz-muted">{student.parentPhone}</span>
                      </span>
                    </button>
                    <div className="flex shrink-0 items-center gap-1">
                      <button type="button" disabled={!canRenew || pending} onClick={() => onRenew(student, group.id)} className="kz-btn kz-btn--sm" title="تجديد / استكمال الاشتراك">
                        تجديد
                      </button>
                      <button type="button" disabled={!canTransfer || pending} onClick={() => onTransfer(student, group.id)} className="kz-btn kz-btn--sm">
                        تحويل
                      </button>
                      <button type="button" disabled={!canEnroll || pending} onClick={() => onRemove(student, group.id)} className="kz-btn kz-btn--sm kz-btn--danger">
                        إزالة
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </Modal>
  );
}
