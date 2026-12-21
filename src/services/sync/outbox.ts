import {
  acknowledgeSyncOutbox,
  deferSyncOutbox,
  readRowForSync,
  readSyncOutboxBatch,
  type SyncOutboxEntry,
} from '../../data/syncOutbox';
import {
  CONFLICT_TARGET,
  groupCloudBatch,
  isLegacyWhatsAppTable,
  SYNC_TABLE_ORDER,
  toCloudRow,
  UPSERT_BATCH,
} from './policy';
import type { SyncRemote, SyncRow } from './ports';
import { createCloudTransport } from './transport';

export interface OutboxSyncReport {
  ok: boolean;
  attempted: number;
  synchronized: number;
  pending: number;
  /** صفوف اتركنت في dead-letter في الجولة دي بعد استنفاد المحاولات */
  deadLettered: number;
  errors: string[];
}

const EMPTY_REPORT: OutboxSyncReport = {
  ok: true, attempted: 0, synchronized: 0, pending: 0, deadLettered: 0, errors: [],
};
let activeFlush: Promise<OutboxSyncReport> | null = null;

/** Flush only locally changed rows. Repeated calls in one renderer share a single run. */
export function flushSyncOutbox(remote: SyncRemote = createCloudTransport()): Promise<OutboxSyncReport> {
  if (activeFlush) return activeFlush;
  const work = flush(remote).finally(() => {
    if (activeFlush === work) activeFlush = null;
  });
  activeFlush = work;
  return work;
}

/**
 * تصنيف خطأ الرفع: عابر (شبكة/سيرفر/جلسة) بيتحاول تاني بتراجع أسي،
 * ودائم (قيد FK/CHECK، عمود ناقص، RLS) بيحتاج عزل الصف السامّ وdead-letter
 * أسرع بدل ما يعطّل الدفعة كلها.
 */
export function isPermanentSyncError(error: string): boolean {
  if (/fetch|network|timeout|timed out|offline|ECONN|\[\s*5\d\d\s*\]|jwt|token.*expir|session/i.test(error)) return false;
  return /23503|23505|23514|23502|22P02|22007|42501|42P01|42703|PGRST20[0-9]|violates|foreign key|check constraint|row-level security|column .* does not exist|invalid input/i.test(error);
}

async function flush(remote: SyncRemote): Promise<OutboxSyncReport> {
  // نقرا كل المستحق (metadata بس) ونرتّب بالاعتماد قبل اختيار الدفعة،
  // عشان ابن ما يسبقش أبوه لمجرد إن الأب برّه أول 400 في ترتيب الميعاد.
  const due = await readSyncOutboxBatch(50_000);
  if (!due.length) return { ...EMPTY_REPORT };

  // entries جداول WhatsApp القديمة ما عادتش تتزامن: بتترمي من الطابور
  const legacy = due.filter(entry => isLegacyWhatsAppTable(entry.table));
  for (const entry of legacy) {
    await acknowledgeSyncOutbox(entry.id, entry.version).catch(() => false);
  }
  const entries = due.filter(entry => !isLegacyWhatsAppTable(entry.table));
  if (!entries.length) return { ...EMPTY_REPORT };

  const orderOf = (entry: SyncOutboxEntry) => SYNC_TABLE_ORDER.get(entry.table) ?? Number.MAX_SAFE_INTEGER;
  const ordered = [...entries].sort((a, b) => {
    // الحذف الأول من الابن للأب (عكس الاعتماد)، ثم الرفع من الأب للابن
    if (a.operation !== b.operation) return a.operation === 'delete' ? -1 : 1;
    const byTable = a.operation === 'delete' ? orderOf(b) - orderOf(a) : orderOf(a) - orderOf(b);
    return byTable || a.updatedAt.localeCompare(b.updatedAt);
  });
  const selected = ordered.slice(0, UPSERT_BATCH);

  const report: OutboxSyncReport = { ...EMPTY_REPORT, attempted: selected.length };
  let ready;
  try {
    ready = await remote.prepare();
  } catch (error) {
    ready = { ok: false, error: String(error) };
  }
  if (!ready.ok) {
    const reason = ready.error || 'تعذّر تسجيل الدخول إلى السحابة';
    report.ok = false;
    report.errors.push(reason);
    // فشل تجهيز الجلسة/الاتصال مش ذنب الصفوف: تأجيل عابر بلا dead-letter سريع
    await deferEntries(selected, reason, report, false);
    report.pending = selected.length;
    return report;
  }

  const grouped = new Map<string, SyncOutboxEntry[]>();
  for (const entry of selected) {
    const groupKey = `${entry.table}:${entry.operation}`;
    const group = grouped.get(groupKey) || [];
    group.push(entry);
    grouped.set(groupKey, group);
  }

  for (const rows of grouped.values()) {
    const first = rows[0];
    if (first.operation === 'delete') {
      await flushDeletes(remote, rows, report);
      continue;
    }

    const localRows = await Promise.all(rows.map(entry => readRowForSync(entry.table, entry.rowId)));
    const visible = rows.flatMap((entry, rowIndex) => {
      const row = localRows[rowIndex] as SyncRow | undefined;
      // A hard delete can supersede an earlier upsert before it leaves the queue.
      return row ? [{ entry, payload: toCloudRow(entry.table, row) }] : [];
    });
    const missing = rows.filter(entry => !visible.some(item => item.entry.id === entry.id));
    if (missing.length) await flushDeletes(remote, missing, report);
    if (!visible.length) continue;

    // تجميع حسب مفاتيح الأعمدة حتى لا يمسح غياب مفتاح قيمة موجودة في السحابة
    const byPayload = new Map(visible.map(item => [item.payload, item]));
    for (const group of groupCloudBatch(visible.map(item => item.payload))) {
      await writeWithIsolation(remote, first.table, group.map(payload => byPayload.get(payload)!), report);
    }
  }

  report.pending = Math.max(0, report.attempted - report.synchronized);
  return report;
}

interface PendingWrite {
  entry: SyncOutboxEntry;
  payload: SyncRow;
}

/**
 * كتابة دفعة مع عزل الصف السامّ: خطأ دائم في دفعة كبيرة بيتنصّف لحد ما
 * يوصل للصف المسبب لوحده، وباقي الصفوف بتترفع عادي. الخطأ العابر
 * بيأجّل الدفعة كلها مرة واحدة من غير تضخيم طلبات.
 */
async function writeWithIsolation(
  remote: SyncRemote,
  table: SyncOutboxEntry['table'],
  items: PendingWrite[],
  report: OutboxSyncReport,
): Promise<void> {
  if (!items.length) return;
  let result: { error?: string };
  try {
    result = await remote.write(table, items.map(item => item.payload), CONFLICT_TARGET[table] || 'id');
  } catch (error) {
    result = { error: String(error) };
  }
  if (!result.error) {
    for (const item of items) {
      try {
        if (await acknowledgeSyncOutbox(item.entry.id, item.entry.version)) report.synchronized++;
      } catch (error) {
        report.ok = false;
        report.errors.push(`${table}: تعذّر تأكيد المزامنة (${String(error)})`);
      }
    }
    return;
  }
  const permanent = isPermanentSyncError(result.error);
  if (permanent && items.length > 1) {
    const half = Math.ceil(items.length / 2);
    await writeWithIsolation(remote, table, items.slice(0, half), report);
    await writeWithIsolation(remote, table, items.slice(half), report);
    return;
  }
  report.ok = false;
  report.errors.push(`${table}: ${result.error}`);
  await deferEntries(items.map(item => item.entry), result.error, report, permanent);
}

async function flushDeletes(remote: SyncRemote, entries: SyncOutboxEntry[], report: OutboxSyncReport): Promise<void> {
  for (let index = 0; index < entries.length; index += UPSERT_BATCH) {
    const batch = entries.slice(index, index + UPSERT_BATCH);
    let result: { error?: string };
    try {
      if (remote.removeMany) {
        result = await remote.removeMany(batch[0].table, batch.map(entry => entry.rowId));
      } else if (remote.remove) {
        result = {};
        for (const entry of batch) {
          const removed = await remote.remove(entry.table, entry.rowId);
          if (removed.error) { result = removed; break; }
        }
      } else {
        result = { error: 'وسيلة حذف الصفوف غير متاحة في ناقل السحابة' };
      }
    } catch (error) {
      result = { error: String(error) };
    }
    if (result.error) {
      // عزل صف حذف سامّ (FK مثلاً) بدل تأجيل كل الحذوفات
      if (isPermanentSyncError(result.error) && batch.length > 1) {
        const half = Math.ceil(batch.length / 2);
        await flushDeletes(remote, batch.slice(0, half), report);
        await flushDeletes(remote, batch.slice(half), report);
        continue;
      }
      report.ok = false;
      report.errors.push(`${batch[0].table}: ${result.error}`);
      await deferEntries(batch, result.error, report, isPermanentSyncError(result.error));
      continue;
    }
    for (const entry of batch) {
      try {
        if (await acknowledgeSyncOutbox(entry.id, entry.version)) report.synchronized++;
      } catch (error) {
        report.ok = false;
        report.errors.push(`${entry.table}: تعذّر تأكيد الحذف (${String(error)})`);
      }
    }
  }
}

async function deferEntries(
  entries: SyncOutboxEntry[],
  reason: string,
  report: OutboxSyncReport,
  permanent: boolean,
): Promise<void> {
  await Promise.all(entries.map(entry => deferSyncOutbox(entry.id, entry.version, reason, { permanent })
    .then(result => {
      if (result.deadLetter) report.deadLettered++;
    })
    .catch(error => {
      console.error(`Failed to defer ${entry.table}/${entry.rowId} sync:`, error);
    })));
}
