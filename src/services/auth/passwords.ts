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
export function hashNewPassword(password: string): string {
  const strength = checkPasswordStrength(password);
  if (strength.score < 2) throw new Error(`كلمة المرور ضعيفة: ${strength.suggestions.join('، ')}`);
  return bcrypt.hashSync(password, 10);
}
