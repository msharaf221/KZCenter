import { ArrowUpRight, CornerDownLeft, Loader2, Search, UserRound, Wallet } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import type { QuickCollectTarget } from '../payments/QuickCollectDialog';
import { getStudentBalance } from '../../services/balanceService';
import { globalSearch, kindLabel, type SearchResult } from '../../lib/search';
import { dayjs, formatCurrency } from '../../lib/utils';

interface ReceptionSearchProps {
  currency?: string;
  /** المال بيظهر لأصحاب صلاحية المدفوعات بس */
  showMoney: boolean;
  /** التحصيل السريع لمن يقدر يسجّل دفعات */
  canCollect: boolean;
  onCollect: (target: QuickCollectTarget) => void;
}

interface StudentDetail {
  remaining: number;
  overdueAmount: number;
  unpaidCount: number;
}

/**
 * The reception box: one field that finds the student, then answers the four
 * questions the desk actually asks — who is this, did they pay, are they here
 * today, and what do I do next. Keyboard first: Ctrl+K, ↑/↓, Enter, Esc.
 */
export default function ReceptionSearch({ currency, showMoney, canCollect, onCollect }: ReceptionSearchProps) {
  const navigate = useNavigate();
  const { user } = useAuth();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [searching, setSearching] = useState(false);
  const [detail, setDetail] = useState<Record<string, StudentDetail | null>>({});
  const inputRef = useRef<HTMLInputElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const detailRequests = useRef(new Set<string>());

  // الرصيد يقرأ طازجاً كل مرة يظهر فيها الطالب — ما يتخزنش لعمر المكوّن،
  // عشان تحصيل اتعمل من نفس الشاشة ما يظهرش تاني كمتبقي قابل للتحصيل.
  const loadDetail = useCallback((studentId: string) => {
    if (!showMoney) return;
    if (detailRequests.current.has(studentId)) return;
    detailRequests.current.add(studentId);
    void getStudentBalance(studentId)
      .then(balance => {
        setDetail(current => ({
          ...current,
          [studentId]: balance
            ? { remaining: Math.max(0, balance.remaining), overdueAmount: balance.overdueAmount, unpaidCount: balance.unpaidCount }
            : null,
        }));
      })
      .catch(() => {
        setDetail(current => ({ ...current, [studentId]: null }));
      })
      .finally(() => {
        detailRequests.current.delete(studentId);
      });
  }, [showMoney]);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2 || !user?.role) {
      setResults([]);
      setOpen(false);
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = setTimeout(() => {
      globalSearch({ query: q, role: user.role, teacherId: user.teacherId, currency, limit: 8 })
        .then(found => {
          if (cancelled) return;
          setResults(found);
          setOpen(true);
          setActive(found.length > 0 ? 0 : -1);
          const firstStudent = found.find(row => row.kind === 'student');
          if (firstStudent) loadDetail(firstStudent.id);
        })
        .catch(() => {
          if (!cancelled) setResults([]);
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 220);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, user?.role, user?.teacherId, currency, loadDetail]);

  // Ctrl+K / Cmd+K يفتح الصندوق من أي مكان في الشاشة
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    function onClickOutside(event: MouseEvent) {
      if (shellRef.current && !shellRef.current.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener('mousedown', onClickOutside);
    return () => document.removeEventListener('mousedown', onClickOutside);
  }, []);

  function go(result: SearchResult | undefined) {
    if (!result?.to) return;
    navigate(result.to);
    setOpen(false);
    setQuery('');
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setOpen(true);
      setActive(current => {
        const next = Math.min(current + 1, results.length - 1);
        const row = results[next];
        if (row?.kind === 'student') loadDetail(row.id);
        return next;
      });
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive(current => Math.max(current - 1, 0));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (open && results[active]) go(results[active]);
      else {
        const q = query.trim();
        navigate(q ? `/students?q=${encodeURIComponent(q)}` : '/students');
        setOpen(false);
      }
    } else if (event.key === 'Escape') {
      setOpen(false);
    }
  }

  const activeRow = results[active];
  const activeDetail = activeRow?.kind === 'student' ? detail[activeRow.id] : null;

  return (
    <section className="kz-card p-5 sm:p-7">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="kz-eyebrow">استقبال</p>
          <h2 className="text-xl sm:text-2xl font-semibold mt-1.5">ابحث عن الطالب وسيب الباقي علينا</h2>
          <p className="text-sm text-gray-500 mt-1">
            {dayjs().format('dddd، D MMMM YYYY')}
          </p>
        </div>
        <div className="hidden sm:flex items-center gap-2 text-xs text-gray-400">
          <span className="kz-kbd">Ctrl</span>
          <span className="kz-kbd">K</span>
          <span>للبحث</span>
          <span className="mx-1 text-gray-300">·</span>
          <span className="kz-kbd">↑</span>
          <span className="kz-kbd">↓</span>
          <span>للتنقل</span>
          <span className="mx-1 text-gray-300">·</span>
          <span className="kz-kbd">Enter</span>
          <span>للفتح</span>
        </div>
      </div>

      <div className="mt-5" ref={shellRef}>
        <div className="relative">
          <div className="kz-search-shell">
            <Search size={20} className="text-gray-400 shrink-0" aria-hidden="true" />
            <input
              ref={inputRef}
              type="text"
              className="kz-search-input"
              placeholder="اسم الطالب، رقم الموبايل، أو رقم ولي الأمر…"
              value={query}
              onChange={event => setQuery(event.target.value)}
              onFocus={() => {
                if (results.length) {
                  setOpen(true);
                  const firstStudent = results.find(row => row.kind === 'student');
                  if (firstStudent) loadDetail(firstStudent.id);
                }
              }}
              onKeyDown={onKeyDown}
              aria-label="بحث الاستقبال"
              autoComplete="off"
            />
            {searching && <Loader2 size={18} className="animate-spin text-gray-400 shrink-0" aria-hidden="true" />}
            {!searching && query.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  setResults([]);
                  inputRef.current?.focus();
                }}
                className="text-xs font-semibold text-gray-400 hover:text-gray-600 shrink-0"
              >
                مسح
              </button>
            )}
          </div>

          {open && (
            <div className="kz-search-results" role="listbox" aria-label="نتائج البحث">
              {results.length === 0 ? (
                <p className="px-3 py-6 text-sm text-gray-400 text-center">مفيش نتائج لـ «{query}»</p>
              ) : (
                results.map((row, index) => {
                  const rowDetail = row.kind === 'student' ? detail[row.id] : null;
                  return (
                    <button
                      key={`${row.kind}-${row.id}`}
                      type="button"
                      role="option"
                      aria-selected={index === active}
                      data-active={index === active}
                      onMouseEnter={() => {
                        setActive(index);
                        if (row.kind === 'student') loadDetail(row.id);
                      }}
                      onClick={() => go(row)}
                      className="kz-search-result"
                    >
                      <span className="shrink-0 w-8 h-8 rounded-lg bg-gray-100 text-gray-500 flex items-center justify-center">
                        {row.kind === 'student' ? <UserRound size={16} /> : <Search size={15} />}
                      </span>
                      <span className="min-w-0 flex-1 text-right">
                        <span className="flex items-center gap-2">
                          <span className="text-sm font-semibold text-gray-900 truncate">{row.title}</span>
                          <span className="kz-chip" data-tone="muted">{kindLabel(row.kind)}</span>
                        </span>
                        {row.subtitle && <span className="block text-xs text-gray-500 truncate mt-0.5">{row.subtitle}</span>}
                      </span>
                      <span className="shrink-0 flex items-center gap-2">
                        {showMoney && row.kind === 'student' && rowDetail && (
                          rowDetail.remaining > 0 ? (
                            <span className="kz-chip" data-tone={rowDetail.overdueAmount > 0 ? 'bad' : 'warn'}>
                              متبقي {formatCurrency(rowDetail.remaining, currency)}
                            </span>
                          ) : (
                            <span className="kz-chip" data-tone="ok">مسدد</span>
                          )
                        )}
                        {row.badge && <span className="kz-chip" data-tone="muted">{row.badge}</span>}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          )}
        </div>

        {/* ما يجب فعله بعد كده — للمرشح المختار بس */}
        {open && activeRow && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button type="button" className="kz-btn kz-btn--primary kz-btn--sm" onClick={() => go(activeRow)}>
              <ArrowUpRight size={15} /> افتح
            </button>
            {showMoney && canCollect && activeRow.kind === 'student' && activeDetail && activeDetail.remaining > 0 && (
              <button
                type="button"
                className="kz-btn kz-btn--sm"
                onClick={() => {
                  onCollect({
                    studentId: activeRow.id,
                    studentName: activeRow.title,
                    remaining: activeDetail.remaining,
                    overdueAmount: activeDetail.overdueAmount,
                  });
                  setOpen(false);
                }}
              >
                <Wallet size={15} /> تحصيل {formatCurrency(activeDetail.remaining, currency)}
              </button>
            )}
            <span className="text-xs text-gray-400 flex items-center gap-1">
              <CornerDownLeft size={13} /> Enter
            </span>
          </div>
        )}
      </div>
    </section>
  );
}
