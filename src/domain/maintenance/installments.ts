import { buildMonthlyPlan, type Installment } from '../../lib/billing';
import { membershipKey } from '../membership/keys';
import type { Course, Enrollment, Group, Student } from '../models';
import { ADOPTED_ENROLLMENT_NOTE } from './roster';

export interface InstallmentMigrationReport {
  enrollmentsProcessed: number;
  installmentsCreated: number;
  studentsRecalculated: number;
  /** عضويات اتخطّت لأنها متبنّاة/بلا سجل تسجيل وتحتاج مراجعة مالية قبل أي مستحق */
  skippedNeedsReview: number;
}
interface MigrationData { enrollments: Enrollment[]; students: Student[]; groups: Group[]; courses: Course[]; installments: Installment[] }

/**
 * علامة «يحتاج مراجعة مالية»: تسجيل متبنّى من ترحيل العضوية (ملاحظته
 * الثابتة) أو أي تسجيل معلّم صراحة إنه يحتاج مراجعة. دول ما يتعملهمش
 * قسط بسعر الكورس من ورا المراجعة — الدين ما يتخترعش.
 */
export function enrollmentNeedsFinancialReview(enrollment: Pick<Enrollment, 'notes'>): boolean {
  const notes = enrollment.notes || '';
  return notes.includes(ADOPTED_ENROLLMENT_NOTE) || notes.includes('تحتاج مراجعة مالية');
}

/**
 * Existing plans, even cancelled ones, cover their pair. Historical exits
 * never authorize new billing. Adopted/cache-only memberships are skipped
 * for financial review instead of inventing catalog-priced debt; real
 * enrollments keep their agreed pricing (priceOverride/discounts, then
 * group price, then course price).
 */
export function planMissingInstallments(data: MigrationData, now: string) {
  const students = new Map(data.students.filter(row => !row.deleted).map(row => [row.id, row]));
  const groups = new Map(data.groups.filter(row => !row.deleted).map(row => [row.id, row]));
  const courses = new Map(data.courses.filter(row => !row.deleted).map(row => [row.id, row]));
  const existing = data.installments.filter(row => !row.deleted);
  const covered = new Set(existing.map(row => membershipKey(row.studentId, row.groupId)));
  const coveredEnrollments = new Set(existing.map(row => row.enrollmentId).filter(Boolean));
  const history = new Set(data.enrollments.map(row => membershipKey(row.studentId, row.groupId)));
  const pairs = new Map<string, { studentId: string; groupId: string; startDate: string; enrollment?: Enrollment }>();
  let skippedNeedsReview = 0;
  for (const row of data.enrollments) if (!row.deleted && row.status === 'active' && !coveredEnrollments.has(row.id)) {
    const key = membershipKey(row.studentId, row.groupId);
    if (covered.has(key) || pairs.has(key)) continue;
    if (enrollmentNeedsFinancialReview(row)) { skippedNeedsReview++; continue; }
    pairs.set(key, { studentId: row.studentId, groupId: row.groupId, startDate: row.enrolledAt || row.createdAt, enrollment: row });
  }
  for (const student of students.values()) for (const groupId of student.enrolledGroups || []) {
    const key = membershipKey(student.id, groupId);
    if (history.has(key) || covered.has(key) || pairs.has(key)) continue;
    // عضوية في كاش الطالب بس، من غير أي سجل تسجيل: مفيش اتفاق سعر
    // موثق، وترحيل العضوية نفسه ممكن يشيلها من الكاش — مراجعة الأول.
    if (groups.has(groupId)) skippedNeedsReview++;
  }
  const drafts: Omit<Installment, 'id'>[] = [];
  let enrollmentsProcessed = 0;
  for (const pair of pairs.values()) {
    const group = groups.get(pair.groupId), course = group && courses.get(group.courseId);
    if (!students.has(pair.studentId) || !group || !course) continue;
    // شهر واحد بسعر الاتفاق الفعلي: سعر خاص/خصم التسجيل، ثم سعر
    // المجموعة، ثم سعر الكورس — مش سعر الكورس دايماً.
    for (const row of buildMonthlyPlan({
      coursePrice: course.price,
      groupPrice: group.price,
      priceOverride: pair.enrollment?.priceOverride,
      discountAmount: pair.enrollment?.discountAmount,
      discountPercent: pair.enrollment?.discountPercent,
      durationMonths: 1,
      startDate: pair.startDate,
    })) {
      drafts.push({ ...row, studentId: pair.studentId, groupId: pair.groupId, enrollmentId: pair.enrollment?.id, paidAmount: 0, status: 'pending', createdAt: now, updatedAt: now });
    }
    enrollmentsProcessed++;
  }
  return { drafts, enrollmentsProcessed, skippedNeedsReview, studentIds: [...new Set(drafts.map(row => row.studentId))] };
}
