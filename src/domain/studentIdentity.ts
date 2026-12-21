import { namesCompatible } from './imports/identity';
import { foldArabic, identityPhone, normalize } from './imports/normalization';
import type { Student } from './models';

/**
 * كشف التكرار قبل إنشاء طالب يدوياً:
 *  - نفس الاسم المتوافق + نفس الرقم = شبه مؤكد نفس الشخص (phone)
 *  - نفس الاسم بالظبط = احتمال عالي (name)
 *  - نفس رقم ولي الأمر باسم مختلف = غالباً أخ/أخت — تنبيه أخف (sibling)
 *    لأن رقم ولي الأمر وحده مش هوية ومش لازم يمنع تسجيل أخ جديد.
 * أرقام الـ placeholder المخترعة ما بتتحسبش هوية.
 */
export interface DuplicateStudentWarning {
  kind: 'phone' | 'name';
  /** الرقم مشترك بس الاسم مختلف: غالباً أخ/أخت، مش نفس الشخص */
  siblingOnly?: boolean;
  matches: Student[];
}

export function findStudentDuplicates(
  form: Pick<Student, 'name' | 'parentPhone'>,
  allStudents: readonly Student[],
  editingId?: string,
): DuplicateStudentWarning | null {
  const phone = identityPhone(form.parentPhone);
  const nameKey = foldArabic(normalize(form.name).toLowerCase());

  const samePerson: Student[] = [];
  const sameName: Student[] = [];
  const siblings: Student[] = [];
  for (const student of allStudents) {
    if (student.deleted) continue;
    if (editingId && student.id === editingId) continue;
    const phoneMatches =
      !!phone && (identityPhone(student.parentPhone) === phone || identityPhone(student.phone) === phone);
    const exactName = nameKey.length >= 6 && foldArabic(normalize(student.name).toLowerCase()) === nameKey;
    if (phoneMatches && namesCompatible(form.name, student.name)) samePerson.push(student);
    else if (exactName) sameName.push(student);
    else if (phoneMatches) siblings.push(student);
  }

  if (samePerson.length > 0) return { kind: 'phone', matches: samePerson.slice(0, 3) };
  if (sameName.length > 0) return { kind: 'name', matches: sameName.slice(0, 3) };
  if (siblings.length > 0) return { kind: 'phone', siblingOnly: true, matches: siblings.slice(0, 3) };
  return null;
}
