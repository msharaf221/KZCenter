import { emptyReport, type SyncReport, type TableSyncResult } from '../../domain/sync/report';
import {
  compareRowFreshness,
  decideMerge,
  stripInternalCloud,
  stripSensitive,
  toCamelCase,
  transformKeys,
} from '../../domain/sync/rows';
import { CONFLICT_TARGET, groupCloudBatch, SYNC_TABLES, toCloudRow, UPSERT_BATCH } from './policy';
import type { SyncLocal, SyncRemote, SyncRow } from './ports';

/**
 * Sync orchestration has no SDK, notification, React or browser-storage dependency.
 *
 * - جداول WhatsApp القديمة مستبعدة (SYNC_TABLES) فلا تُرفع ولا تُنزّل.
 * - الرفع الكامل بيقارن بالسحابة الأول: صف محلي أقدم من نظيره السحابي
 *   بفرق واضح ما بيطغاش عليه (جهاز قديم ما يمسحش شغل أحدث).
 * - التنزيل بيحمي الصفوف المعلّقة في الـ outbox، وبيستنتج الحذف الصلب
 *   بحذر (قراءة كاملة + جدول سحابي غير فاضي + صف مش معلّق).
 */
export function createSyncEngine(local: SyncLocal, remote: SyncRemote) {
  return async function synchronize(direction: 'push' | 'pull', onReady?: () => void): Promise<SyncReport> {
    const startedAt = new Date().toISOString();
    const report = emptyReport(direction, startedAt);
    const finish = () => {
      report.finishedAt = new Date().toISOString();
      report.durationMs = Date.now() - new Date(startedAt).getTime();
      return report;
    };
    try {
      const ready = await remote.prepare();
      if (!ready.ok) {
        report.ok = false;
        report.errors.push(ready.error || 'تعذّر تجهيز الاتصال بالسحابة');
        return finish();
      }
    } catch (error) {
      report.ok = false;
      report.errors.push(String(error));
      return finish();
    }
    onReady?.();

    for (const table of SYNC_TABLES) {
      const result: TableSyncResult = { table, pushed: 0, pulled: 0, skipped: 0 };
      try {
        if (direction === 'push') await pushTable(table, result);
        else await pullTable(table, result);
      } catch (error) {
        result.error = String(error);
      }
      report.tables.push(result);
      report.total += result.pushed + result.pulled;
      if (result.error) {
        report.ok = false;
        report.errors.push(`${table}: ${result.error}`);
      }
    }
    return finish();

    async function pushTable(table: (typeof SYNC_TABLES)[number], result: TableSyncResult): Promise<void> {
      const localRows = await local.read(table);
      if (!localRows.length) return;
      // مقارنة بالسحابة قبل الرفع الكامل حتى لا يطغى جهاز قديم على تعديلات أحدث.
      // لو قراءة السحابة فشلت جزئياً ما نرفعش أعمى: بنوقف الجدول ده بس.
      const { rows: remoteRows, error: readError } = await remote.read(table);
      if (readError) {
        result.error = `تعذّرت مقارنة الجدول بالسحابة قبل الرفع: ${readError}`;
        return;
      }
      const remoteById = new Map(remoteRows.map(row => [String(row.id), row]));
      const pending = (await local.pendingIds?.(table)) ?? new Set<string>();
      const toPush: SyncRow[] = [];
      for (const row of localRows) {
        const id = String(row.id ?? '');
        if (!id) continue;
        const remoteRow = remoteById.get(id);
        // صف معلّق في الـ outbox = تعديل محلي لسه ما اترفعش، بيترفع دايماً.
        // غير كده: لو السحابي أحدث بفرق واضح بنتخطى المحلي الأقدم.
        if (remoteRow && !pending.has(id) && compareRowFreshness(remoteRow, row) > 0) {
          result.skipped++;
          continue;
        }
        toPush.push(toCloudRow(table, row));
      }
      for (const group of groupCloudBatch(toPush)) {
        for (let index = 0; index < group.length; index += UPSERT_BATCH) {
          const batch = group.slice(index, index + UPSERT_BATCH);
          const { error } = await remote.write(table, batch, CONFLICT_TARGET[table] || 'id');
          if (error) {
            result.error = error;
            return;
          }
          result.pushed += batch.length;
        }
      }
    }

    async function pullTable(table: (typeof SYNC_TABLES)[number], result: TableSyncResult): Promise<void> {
      const { rows, error } = await remote.read(table);
      if (error) result.error = error;
      const localRows = await local.read(table);
      const byId = new Map(localRows.map(row => [String(row.id), row]));
      const pending = (await local.pendingIds?.(table)) ?? new Set<string>();
      const remoteIds = new Set<string>();
      for (const raw of rows) {
        const row = stripSensitive(stripInternalCloud(transformKeys(raw, toCamelCase)));
        const id = String(row.id ?? '');
        if (!id) continue;
        remoteIds.add(id);
        // تعديل محلي معلّق ما بيتمسحش بتنزيل — الرفع المعلّق هو اللي يكسب
        if (pending.has(id)) {
          result.skipped++;
          continue;
        }
        if (decideMerge(byId.get(id), row) === 'skip') {
          result.skipped++;
          continue;
        }
        await local.write(table, row);
        // Repeated rows/pages must compare against the most recent accepted value.
        byId.set(id, row);
        result.pulled++;
      }
      // استنتاج الحذف الصلب: صف محلي مش موجود في السحابة اتحذف حذفاً صلباً
      // على جهاز تاني. الحذر واجب: قراءة كاملة بلا خطأ، وجدول سحابي غير
      // فاضي (سحابة فاضية/tenant غلط ما تمسحش المحلي)، وصف مش معلّق في
      // الـ outbox، ومنفّذ حذف محلي متاح أصلاً.
      if (!error && rows.length > 0 && local.remove) {
        for (const row of localRows) {
          const id = String(row.id ?? '');
          if (!id || remoteIds.has(id) || pending.has(id)) continue;
          await local.remove(table, id);
          result.pulled++;
        }
      }
    }
  };
}
