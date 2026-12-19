import { AlertTriangle, Eye, EyeOff, Lock, RefreshCw, Shield, User } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { userErrorMessage } from '../domain/errors';
import StudentPortalView from '../features/portal/StudentPortalView';
import { useConfirmDialog } from '../hooks/useConfirmDialog';
import { notify } from '../lib/notifications';
import { checkPasswordStrength } from '../lib/security';
import { INITIAL_PASSWORD_STORAGE_KEY } from '../services/bootstrap';
import { resetLocalDatabase } from '../services/localRecoveryService';

export default function LoginPage() {
  const [viewMode, setViewMode] = useState<'login' | 'portal'>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [mustChangePassword, setMustChangePassword] = useState(false);
  /** كلمة مرور أول تشغيل (عشوائية لكل تنصيب) — بتتعرض مرة واحدة وتُمسح بعد التغيير */
  const [initialPassword, setInitialPassword] = useState('');
  // تأكيد إعادة التعيين بنافذة React بدل نافذة المتصفح الأصلية
  const { confirm, dialog: confirmDialog } = useConfirmDialog();
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordStrength, setPasswordStrength] = useState<ReturnType<typeof checkPasswordStrength> | null>(null);
  const { login, changePassword, rateLimitInfo } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    const flag = sessionStorage.getItem('educenter_must_change_pw');
    if (flag === 'true') {
      setMustChangePassword(true);
    }
    try {
      setInitialPassword(sessionStorage.getItem(INITIAL_PASSWORD_STORAGE_KEY) || '');
    } catch {
      setInitialPassword('');
    }
  }, []);

  useEffect(() => {
    if (newPassword) {
      setPasswordStrength(checkPasswordStrength(newPassword));
    } else {
      setPasswordStrength(null);
    }
  }, [newPassword]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!username || !password) {
      notify.error('يرجى إدخال اسم المستخدم وكلمة المرور');
      return;
    }
    setLoading(true);
    try {
      const result = await login(username, password);
      if (result.success) {
        if (result.mustChangePassword) {
          setMustChangePassword(true);
        } else {
          notify.success('مرحباً بك! تم تسجيل الدخول بنجاح');
          navigate('/');
        }
      } else {
        if (rateLimitInfo && !rateLimitInfo.remainingAttempts) {
          notify.error('تم حظر المحاولات مؤقتاً. حاول لاحقاً.');
        } else {
          notify.error('اسم المستخدم أو كلمة المرور غير صحيحة');
        }
      }
    } catch (err) {
      console.error('Login error:', err);
      notify.error('حدث خطأ أثناء تسجيل الدخول');
    } finally {
      setLoading(false);
    }
  }

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    if (!password) { notify.error('أدخل كلمة المرور الحالية'); return; }
    if (!newPassword || newPassword.length < 6) {
      notify.error('كلمة المرور يجب أن تكون 6 أحرف على الأقل');
      return;
    }
    if (newPassword !== confirmPassword) {
      notify.error('كلمتا المرور غير متطابقتين');
      return;
    }
    if (passwordStrength && passwordStrength.score < 2) {
      notify.error('كلمة المرور ضعيفة. يرجى تحسينها.');
      return;
    }
    setLoading(true);
    try {
      const success = await changePassword(password, newPassword);
      if (success) {
        setMustChangePassword(false);
        setInitialPassword('');
        try { sessionStorage.removeItem(INITIAL_PASSWORD_STORAGE_KEY); } catch { /* ignore */ }
        notify.success('تم تغيير كلمة المرور بنجاح! مرحباً بك.');
        navigate('/');
      }
    } catch (err) {
      console.error('Change password error:', err);
      notify.error('حدث خطأ أثناء تغيير كلمة المرور');
    } finally {
      setLoading(false);
    }
  }

  async function handleResetDatabase() {
    if (!username.trim() || !password) { notify.error('أدخل بيانات حساب مسؤول لإعادة تعيين القاعدة'); return; }
    const ok = await confirm({
      title: 'إعادة تعيين قاعدة البيانات',
      message: 'هل أنت متأكد من إعادة تعيين قاعدة البيانات؟ سيتم حذف جميع البيانات المحلية! تأكد من وجود نسخة احتياطية.',
      confirmLabel: 'نعم، إعادة التعيين', danger: true,
    });
    if (!ok) return;
    setResetting(true);
    try {
      await resetLocalDatabase(username, password, true, () => notify.error('أغلق النوافذ الأخرى للتطبيق لاستكمال إعادة التعيين'));
      notify.success('تم إعادة تعيين قاعدة البيانات. سيتم تحديث الصفحة...');
      window.location.reload();
    } catch (error) { notify.error(userErrorMessage(error, 'حدث خطأ أثناء إعادة التعيين')); }
    finally { setResetting(false); }
  }

  if (mustChangePassword) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-orange-50 via-white to-red-50 flex items-center justify-center p-4" dir="rtl">
        <div className="w-full max-w-md">
          <div className="text-center mb-8">
            <div className="w-20 h-20 bg-orange-500 rounded-3xl flex items-center justify-center mx-auto mb-4 shadow-lg shadow-orange-200">
              <Shield size={40} className="text-white" />
            </div>
            <h1 className="text-3xl font-black text-gray-900">تغيير كلمة المرور</h1>
            <p className="text-gray-500 mt-2">يجب تغيير كلمة المرور قبل المتابعة</p>
          </div>

          <div className="bg-white rounded-3xl shadow-xl p-8 border border-gray-100">
            <div className="mb-6 p-4 bg-orange-50 rounded-xl border border-orange-100">
              <div className="flex items-center gap-2 mb-2">
                <AlertTriangle size={18} className="text-orange-600" />
                <p className="text-sm font-bold text-orange-800">تنبيه أمني</p>
              </div>
              <p className="text-xs text-orange-700">
                هذا الحساب يحتاج تغيير كلمة المرور لحمايته، سواء كانت افتراضية أو أعاد المسؤول تعيينها.
              </p>
            </div>

            <form onSubmit={handleChangePassword} className="space-y-4">
              <div>
                <label htmlFor="current-password" className="block text-sm font-semibold text-gray-700 mb-2">كلمة المرور الحالية</label>
                <input id="current-password" type="password" autoComplete="current-password" value={password}
                  onChange={event => setPassword(event.target.value)} placeholder="أدخل كلمة المرور الحالية"
                  className="w-full px-4 py-3 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-orange-500" />
              </div>
              <div>
                <label className="block text-sm font-semibold text-gray-700 mb-2">كلمة المرور الجديدة</label>
                <div className="relative">
                  <Lock size={18} className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400" />
                  <input
                    type="password"
                    value={newPassword}
                    onChange={e => setNewPassword(e.target.value)}
                    placeholder="أدخل كلمة مرور قوية"
                    className="w-full pr-10 pl-4 py-3 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
                    autoFocus
                  />
                </div>
                {/* Password strength indicator */}
                {passwordStrength && (
                  <div className="mt-2">
                    <div className="flex gap-1 mb-1">
                      {[0, 1, 2, 3].map(i => (
                        <div
                          key={i}
                          className="h-1 flex-1 rounded-full transition-colors"
                          style={{
                            backgroundColor: i <= passwordStrength.score ? passwordStrength.color : '#e5e7eb',
                          }}
                        />
                      ))}
                    </div>
                    <p className="text-xs" style={{ color: passwordStrength.color }}>
                      {passwordStrength.label}
                    </p>
                    {passwordStrength.suggestions.length > 0 && (
                      <ul className="mt-1 text-xs text-gray-500">
                        {passwordStrength.suggestions.map((s, i) => (
                          <li key={i}>• {s}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>
              <div>
                <label className="block text-sm font-semibold text-gray-700 mb-2">تأكيد كلمة المرور</label>
                <div className="relative">
                  <Lock size={18} className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400" />
                  <input
                    type="password"
                    value={confirmPassword}
                    onChange={e => setConfirmPassword(e.target.value)}
                    placeholder="أعد إدخال كلمة المرور"
                    className="w-full pr-10 pl-4 py-3 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
                  />
                </div>
                {confirmPassword && newPassword !== confirmPassword && (
                  <p className="text-xs text-red-500 mt-1">كلمتا المرور غير متطابقتين</p>
                )}
              </div>
              <button
                type="submit"
                disabled={loading || !password || !newPassword || newPassword !== confirmPassword || (passwordStrength?.score ?? 0) < 2}
                className="w-full py-3 bg-orange-500 hover:bg-orange-600 text-white rounded-xl font-bold text-sm transition-all
                  disabled:opacity-60 disabled:cursor-not-allowed shadow-md shadow-orange-200"
              >
                {loading ? (
                  <span className="flex items-center justify-center gap-2">
                    <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></span>
                    جاري التغيير...
                  </span>
                ) : 'تغيير كلمة المرور والمتابعة'}
              </button>
            </form>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-indigo-50 via-white to-purple-50 flex items-center justify-center p-4" dir="rtl">
      <div className={`w-full transition-all duration-300 ${viewMode === 'portal' ? 'max-w-4xl py-6' : 'max-w-md'}`}>
        {/* شريط التبديل بين دخول الموظفين وبوابة الطلاب */}
        <div className="flex bg-white/90 p-1.5 rounded-2xl mb-6 max-w-sm mx-auto shadow-sm border border-indigo-100 no-print">
          <button
            type="button"
            onClick={() => setViewMode('login')}
            className={`flex-1 py-2 text-xs font-bold rounded-xl transition-all cursor-pointer ${
              viewMode === 'login' ? 'bg-indigo-600 text-white shadow-xs' : 'text-gray-500 hover:text-gray-800'
            }`}
          >
            🔐 دخول الموظفين
          </button>
          <button
            type="button"
            onClick={() => setViewMode('portal')}
            className={`flex-1 py-2 text-xs font-bold rounded-xl transition-all cursor-pointer ${
              viewMode === 'portal' ? 'bg-indigo-600 text-white shadow-xs' : 'text-gray-500 hover:text-gray-800'
            }`}
          >
            🎓 استعلام الطالب وولي الأمر
          </button>
        </div>

        {viewMode === 'portal' ? (
          <StudentPortalView />
        ) : (
          <>
            {/* Logo */}
            <div className="text-center mb-8">
              <div className="w-20 h-20 bg-indigo-600 rounded-3xl flex items-center justify-center mx-auto mb-4 shadow-lg shadow-indigo-200">
                <span className="text-4xl">🎓</span>
              </div>
              <h1 className="text-3xl font-black text-gray-900">EduCenter Pro</h1>
              <p className="text-gray-500 mt-1">نظام إدارة المركز التعليمي</p>
            </div>

            {/* Form Card */}
            <div className="bg-white rounded-3xl shadow-xl p-8 border border-gray-100">
              <h2 className="text-xl font-bold text-gray-900 mb-6">تسجيل الدخول</h2>

              <form onSubmit={handleSubmit} className="space-y-5">
                {/* Username */}
                <div>
                  <label className="block text-sm font-semibold text-gray-700 mb-2">اسم المستخدم</label>
                  <div className="relative">
                    <User size={18} className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400" />
                    <input
                      type="text"
                      value={username}
                      onChange={e => setUsername(e.target.value)}
                      placeholder="أدخل اسم المستخدم"
                      className="w-full pr-10 pl-4 py-3 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-transparent transition-all"
                      autoComplete="username"
                    />
                  </div>
                </div>

                {/* Password */}
                <div>
                  <label className="block text-sm font-semibold text-gray-700 mb-2">كلمة المرور</label>
                  <div className="relative">
                    <Lock size={18} className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400" />
                    <input
                      type={showPassword ? 'text' : 'password'}
                      value={password}
                      onChange={e => setPassword(e.target.value)}
                      placeholder="أدخل كلمة المرور"
                      className="w-full pr-10 pl-10 py-3 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-transparent transition-all"
                      autoComplete="current-password"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                    >
                      {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                    </button>
                  </div>
                </div>

                {/* Rate limit warning */}
                {rateLimitInfo && rateLimitInfo.remainingAttempts <= 2 && rateLimitInfo.remainingAttempts > 0 && (
                  <div className="p-3 bg-yellow-50 rounded-xl border border-yellow-100">
                    <p className="text-xs text-yellow-700 flex items-center gap-1">
                      <AlertTriangle size={14} />
                      متبقي {rateLimitInfo.remainingAttempts} محاولات قبل الحظر المؤقت
                    </p>
                  </div>
                )}

                {rateLimitInfo && rateLimitInfo.remainingAttempts === 0 && (
                  <div className="p-3 bg-red-50 rounded-xl border border-red-100">
                    <p className="text-xs text-red-700 flex items-center gap-1">
                      <AlertTriangle size={14} />
                      تم حظر المحاولات. حاول مرة أخرى بعد بضع دقائق.
                    </p>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={loading || (rateLimitInfo?.remainingAttempts === 0)}
                  className="w-full py-3 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold text-sm transition-all
                    disabled:opacity-60 disabled:cursor-not-allowed shadow-md shadow-indigo-200"
                >
                  {loading ? (
                    <span className="flex items-center justify-center gap-2">
                      <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></span>
                      جاري تسجيل الدخول...
                    </span>
                  ) : 'تسجيل الدخول'}
                </button>
              </form>

              {initialPassword && (
                <div className="mt-6 p-4 bg-amber-50 border border-amber-100 rounded-xl">
                  <p className="text-xs text-amber-800 font-bold mb-1">كلمة مرور أول تشغيل (تظهر مرة واحدة):</p>
                  <p className="text-xs text-gray-700">المستخدم: <strong>admin</strong></p>
                  <p className="text-xs text-gray-700">كلمة المرور: <strong dir="ltr" className="font-mono">{initialPassword}</strong></p>
                  <p className="text-xs text-amber-700 mt-1">⚠️ اكتبها في مكان آمن؛ هيتطلب تغييرها فور الدخول.</p>
                </div>
              )}
              {/* Reset Database Button (dev only - dangerous) */}
              {import.meta.env.DEV && (
                <div className="mt-4 text-center">
                  <button
                    onClick={handleResetDatabase}
                    disabled={resetting}
                    className="text-xs text-gray-400 hover:text-red-500 flex items-center justify-center gap-1 mx-auto transition-colors"
                  >
                    <RefreshCw size={12} className={resetting ? 'animate-spin' : ''} />
                    {resetting ? 'جاري إعادة التعيين...' : 'إعادة تعيين قاعدة البيانات'}
                  </button>
                </div>
              )}

              {/* تأكيد إعادة تعيين قاعدة البيانات — نافذة React بدل نافذة المتصفح الأصلية */}
              {confirmDialog}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
