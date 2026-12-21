import bcrypt from 'bcryptjs';
import type { User } from '../../domain/models';
import { checkPasswordStrength } from '../../lib/security';

/** كلمة المرور الافتراضية القديمة — للكشف عن التنصيبات القديمة فقط، مش بتُستخدم لإنشاء حساب */
export const LEGACY_DEFAULT_PASSWORD = 'admin123';

export function passwordMatches(value: string, hash: string): boolean {
  return bcrypt.compareSync(value, hash);
}
/**
 * لازم يغيّر كلمة المرور؟
 *  - أي مستخدم معلَّم `mustChangePassword` (كل حساب جديد، ومنهم أدمن أول تشغيل).
 *  - وأي تنصيب قديم لسه على كلمة المرور الافتراضية القديمة `admin123` — بنكتشفها
 *    من الهاش نفسه عشان نرغّم أصحاب التنصيبات القديمة على تغييرها. الحساب الجديد
 *    مابقاش بيتعمل بكلمة مرور ثابتة (شوف generateInitialAdminPassword).
 */
export function mustChangeLocalPassword(user: User): boolean {
  return !!user.mustChangePassword || passwordMatches(LEGACY_DEFAULT_PASSWORD, user.passwordHash);
}
export const MIN_PASSWORD_LENGTH = 8;

/**
 * Single password policy for every path that sets a password (create,
 * admin reset, own change, forced change): at least 8 characters — the
 * strength score alone used to accept e.g. a 3-character mixed password —
 * a minimum strength score, never the username, never the legacy default.
 */
export function validatePasswordPolicy(password: string, username?: string): void {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`كلمة المرور ضعيفة: استخدم ${MIN_PASSWORD_LENGTH} أحرف على الأقل`);
  }
  if (username && password.trim().toLowerCase() === username.trim().toLowerCase()) {
    throw new Error('كلمة المرور ضعيفة: لا تستخدم اسم المستخدم ككلمة مرور');
  }
  if (password === LEGACY_DEFAULT_PASSWORD) {
    throw new Error('كلمة المرور ضعيفة: هذه كلمة مرور افتراضية قديمة لا تُقبل');
  }
  const strength = checkPasswordStrength(password);
  if (strength.score < 2) throw new Error(`كلمة المرور ضعيفة: ${strength.suggestions.join('، ')}`);
}

export function hashNewPassword(password: string, username?: string): string {
  validatePasswordPolicy(password, username);
  return bcrypt.hashSync(password, 10);
}
