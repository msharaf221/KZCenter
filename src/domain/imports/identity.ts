import type { Student } from '../models';
import { foldArabic, identityPhone, normalize } from './normalization';

/**
 * هوية الطالب في الاستيراد — القاعدة الصارمة:
 *
 *  - رقم ولي الأمر **وحده مش هوية**: الإخوة بيشاركوه، فالمطابقة لازم
 *    تكون اسم + رقم متوافقين معاً.
 *  - الغموض (أكتر من مرشح متوافق، أو اسم مطابق برقم متعارض) بيوقف
 *    الصف لمراجعة بشرية — ما بنختارش أول/آخر واحد أبداً.
 *  - أرقام الـ placeholder المخترعة قديماً مش هوية.
 */

export interface IncomingIdentity {
  name: string;
  /** تليفون الطالب نفسه إن وُجد */
  studentPhone?: string;
  /** تليفون ولي الأمر إن وُجد (مشترك بين الإخوة) */
  parentPhone?: string;
  /** رقم واحد غير مصنّف (خلية الشيت: اسم + رقم) */
  anyPhone?: string;
}

export type IdentityResolution =
  | { kind: 'matched'; student: Student; by: 'name+phone' | 'name' }
  | { kind: 'new'; siblingOf?: Student }
  | { kind: 'ambiguous'; candidates: Student[]; reason: string };

export const foldedName = (name: string): string => foldArabic(normalize(name).toLowerCase());

/**
 * هل الاسمين ممكن يكونوا نفس الشخص؟ تطابق موحّد، أو واحد جزء من التاني
 * («أحمد» / «أحمد محمد علي» — الشيت بيختصر). أسماء الإخوة المختلفة
 * («أحمد محمد» / «سارة محمد») مش متوافقة فما بتتدمجش برقم ولي الأمر.
 */
export function namesCompatible(a: string, b: string): boolean {
  const fa = foldedName(a);
  const fb = foldedName(b);
  if (!fa || !fb) return false;
  if (fa === fb) return true;
  const ta = new Set(fa.split(' '));
  const tb = new Set(fb.split(' '));
  const [small, big] = ta.size <= tb.size ? [ta, tb] : [tb, ta];
  // الاسم المختصر لازم يكون كلمة واحدة على الأقل وكل كلماته موجودة في الكامل،
  // وبنفس الترتيب من الأول (الاسم الأول هو المميّز بين الإخوة).
  const smallArr = [...small];
  const bigArr = [...big];
  return smallArr.every((token, i) => bigArr[i] === token);
}

function studentPhones(student: Student): string[] {
  return [identityPhone(student.phone), identityPhone(student.parentPhone)].filter(Boolean);
}

export function resolveStudentIdentity(
  incoming: IncomingIdentity,
  existing: readonly Student[],
): IdentityResolution {
  const candidates = existing.filter(s => !s.deleted);
  const incomingPhones = [
    identityPhone(incoming.studentPhone),
    identityPhone(incoming.parentPhone),
    identityPhone(incoming.anyPhone),
  ].filter(Boolean);
  const phoneSet = new Set(incomingPhones);

  const byPhone = phoneSet.size
    ? candidates.filter(s => studentPhones(s).some(p => phoneSet.has(p)))
    : [];
  const compatibleByPhone = byPhone.filter(s => namesCompatible(incoming.name, s.name));
  const exactName = candidates.filter(s => foldedName(s.name) === foldedName(incoming.name));

  if (compatibleByPhone.length === 1) {
    // الاسم الكامل مطابق لطالب تاني برقم مختلف، والمطابق بالرقم اسمه مختصر
    // بس (ممكن يكون أخ) = تعارض يستحق مراجعة بشرية. أما لو المطابق بالرقم
    // اسمه مطابق تماماً فالهوية محسومة حتى لو فيه أسماء مكررة تانية.
    const matched = compatibleByPhone[0];
    const conflicting = exactName.filter(s => s.id !== matched.id);
    if (conflicting.length > 0 && foldedName(matched.name) !== foldedName(incoming.name)) {
      return {
        kind: 'ambiguous',
        candidates: [matched, ...conflicting],
        reason: 'الاسم الكامل مطابق لطالب والرقم مطابق لطالب تاني',
      };
    }
    return { kind: 'matched', student: matched, by: 'name+phone' };
  }
  if (compatibleByPhone.length > 1) {
    return {
      kind: 'ambiguous',
      candidates: compatibleByPhone,
      reason: 'أكتر من طالب بنفس الاسم والرقم',
    };
  }

  // الرقم موجود بس الاسم مختلف = غالباً أخ/أخت — طالب جديد، مش دمج.
  // إلا لو الاسم نفسه موجود برقم تاني، فده تعارض غامض.
  if (byPhone.length > 0) {
    if (exactName.length > 0) {
      return {
        kind: 'ambiguous',
        candidates: [...exactName, ...byPhone.filter(s => !exactName.includes(s))],
        reason: 'الاسم موجود برقم مختلف والرقم موجود باسم مختلف',
      };
    }
    return { kind: 'new', siblingOf: byPhone[0] };
  }

  // مفيش مطابقة رقم: الاسم وحده ما يكفيش إلا لو مفيش تعارض أرقام.
  if (exactName.length === 1) {
    const only = exactName[0];
    const existingPhones = studentPhones(only);
    if (phoneSet.size > 0 && existingPhones.length > 0) {
      return {
        kind: 'ambiguous',
        candidates: [only],
        reason: 'نفس الاسم موجود برقم تليفون مختلف',
      };
    }
    return { kind: 'matched', student: only, by: 'name' };
  }
  if (exactName.length > 1) {
    return {
      kind: 'ambiguous',
      candidates: exactName,
      reason: 'الاسم مطابق لأكتر من طالب موجود ومفيش رقم يحسم',
    };
  }
  return { kind: 'new' };
}

/** مفتاح هوية داخل ملف الاستيراد نفسه: اسم + رقم، مش رقم لوحده (الإخوة). */
export function incomingIdentityKey(incoming: IncomingIdentity): string {
  const phone =
    identityPhone(incoming.studentPhone) ||
    identityPhone(incoming.parentPhone) ||
    identityPhone(incoming.anyPhone);
  return `${foldedName(incoming.name)}::${phone}`;
}
