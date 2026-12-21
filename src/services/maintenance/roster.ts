import { readById } from '../../data/readers';
import { writeTransaction } from '../../data/transactions';
import { planRosterMigration, type RosterMigrationReport } from '../../domain/maintenance/roster';
import { generateId } from '../../lib/ids';

const STORES = ['students', 'groups', 'enrollments', 'counters'] as const;
// v2: دمج التكرارات النشطة + إعادة بناء كاش الطلاب + احترام المحذوف-فقط.
// العلامة الجديدة بتخلي الترحيل يشتغل مرة كمان على قواعد عدّت v1.
const MIGRATION_FLAG = 'migration:roster-single-source-v2';

/**
 * ترحيل العضوية لمصدر واحد: تحويل العضويات القديمة لتسجيلات، دمج
 * التكرارات النشطة، وإعادة بناء كاشي المجموعات والطلاب من التسجيلات.
 * آمن على بيانات شغالة وذري في معاملة واحدة؛ مش بيلمس أي مبلغ أو قسط.
 */
export function runRosterMigration(): Promise<RosterMigrationReport> {
  return writeTransaction([...STORES], async tx => {
    const [groups, students, enrollments] = await Promise.all([
      tx.objectStore('groups').getAll(),
      tx.objectStore('students').getAll(),
      tx.objectStore('enrollments').getAll(),
    ]);
    const now = new Date().toISOString();
    const plan = planRosterMigration({ groups, students, enrollments }, now);
    for (const row of plan.enrollmentsToCreate) await tx.objectStore('enrollments').add({ ...row, id: generateId() });
    for (const row of plan.enrollmentPatches) await tx.objectStore('enrollments').put(row);
    for (const row of plan.groupPatches) await tx.objectStore('groups').put(row);
    for (const row of plan.studentPatches) await tx.objectStore('students').put(row);
    await tx.objectStore('counters').put({ id: MIGRATION_FLAG, value: 1, updatedAt: now });
    return plan.report;
  });
}

/**
 * بيتشغّل مرة واحدة بعد التحديث (وأي تنصيبة جديدة بتتخطاه لأن مفيش عضويات قديمة).
 * بعد كده `enrollments` هي المرجع، والكاشان بيتحدّثوا مع كل تغيير عضوية.
 */
export async function ensureRosterMigrated(): Promise<RosterMigrationReport | null> {
  const flag = await readById('counters', MIGRATION_FLAG);
  if (flag) return null;
  return runRosterMigration();
}
