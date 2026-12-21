/** Durable, metadata-only journal of local rows waiting for cloud upload. */
import type { StoreRecords } from './schema';
import { getDB } from './database';
import type { TableName } from './stores';

export type SyncOutboxOperation = 'upsert' | 'delete';

export interface SyncOutboxEntry {
  /** Stable per entity so repeated local edits coalesce to the newest state. */
  id: string;
  table: TableName;
  rowId: string;
  operation: SyncOutboxOperation;
  version: number;
  updatedAt: string;
  attempts: number;
  nextAttemptAt: string;
  lastError?: string;
  /**
   * صف سامّ (poison row) فشل مراراً: بيتركن في dead-letter بدل ما يعطّل
   * باقي الطابور أو يتحاول للأبد. تعديل الصف محلياً بيحييه (enqueue بيصفّر
   * المحاولات)، أو إعادة المحاولة اليدوية من الإعدادات.
   */
  deadLetter?: boolean;
  deadLetterAt?: string;
}

/** أقصى محاولات قبل dead-letter للأخطاء العابرة (شبكة/سيرفر) */
export const SYNC_OUTBOX_MAX_ATTEMPTS = 10;
/** أقصى محاولات قبل dead-letter لأخطاء بيانات دائمة (قيد/عمود/RLS) */
export const SYNC_OUTBOX_MAX_PERMANENT_ATTEMPTS = 3;

export type SyncOutboxListener = () => void;
const listeners = new Set<SyncOutboxListener>();

export function subscribeSyncOutbox(listener: SyncOutboxListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Notify service coordinators only after the IndexedDB transaction commits. */
export function notifySyncOutboxChanged(): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch (error) {
      console.error('Sync outbox listener failed:', error);
    }
  }
}

export function syncOutboxKey(table: TableName, rowId: string): string {
  return `${table}:${encodeURIComponent(rowId)}`;
}

export function syncRowId<S extends TableName>(table: S, row: StoreRecords[S]): string {
  const id = (row as { id?: string | number }).id;
  if (id === undefined || id === null || String(id).length === 0) {
    throw new Error(`Cannot enqueue ${table}: row id is missing`);
  }
  return String(id);
}

/** Read only due entries; their rows are fetched from the business stores at flush time. */
export async function readSyncOutboxBatch(limit = 100): Promise<SyncOutboxEntry[]> {
  const db = await getDB();
  const tx = db.transaction('sync_outbox', 'readonly');
  try {
    const rows = await tx.store.index('by-nextAttemptAt').getAll(IDBKeyRange.upperBound(new Date().toISOString()), limit);
    await tx.done;
    return rows.filter(row => !row.deadLetter).sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
  } catch (error) {
    try { tx.abort(); } catch { /* already completed */ }
    await tx.done.catch(() => {});
    throw error;
  }
}

/** كل entries المعلّقة (مستحقة أو مؤجلة أو dead-letter) — لحماية التنزيل وعدّادات الواجهة */
export async function readAllSyncOutboxEntries(): Promise<SyncOutboxEntry[]> {
  const db = await getDB();
  return db.getAll('sync_outbox');
}

export async function getSyncOutboxCount(): Promise<number> {
  const db = await getDB();
  return db.count('sync_outbox');
}

export async function getDeadLetterSyncOutboxCount(): Promise<number> {
  const entries = await readAllSyncOutboxEntries();
  return entries.filter(entry => entry.deadLetter).length;
}

/** إعادة إحياء كل dead-letter يدوياً (بعد إصلاح سبب الفشل مثلاً تشغيل SQL أحدث) */
export async function retryDeadLetterSyncOutbox(): Promise<number> {
  const db = await getDB();
  const tx = db.transaction('sync_outbox', 'readwrite');
  let revived = 0;
  try {
    const now = new Date().toISOString();
    for (const entry of await tx.store.getAll()) {
      if (!entry.deadLetter) continue;
      const { deadLetter: _dead, deadLetterAt: _at, ...rest } = entry;
      await tx.store.put({ ...rest, attempts: 0, nextAttemptAt: now });
      revived++;
    }
    await tx.done;
  } catch (error) {
    try { tx.abort(); } catch { /* already completed */ }
    await tx.done.catch(() => {});
    throw error;
  }
  if (revived) notifySyncOutboxChanged();
  return revived;
}

export async function readRowForSync(table: TableName, rowId: string): Promise<StoreRecords[TableName] | undefined> {
  return (await getDB()).get(table, rowId) as Promise<StoreRecords[TableName] | undefined>;
}

/** Delete an entry only if it is still the revision that was sent to Supabase. */
export async function acknowledgeSyncOutbox(id: string, version: number): Promise<boolean> {
  const db = await getDB();
  const tx = db.transaction('sync_outbox', 'readwrite');
  try {
    const current = await tx.store.get(id);
    const acknowledged = current?.version === version;
    if (acknowledged) await tx.store.delete(id);
    await tx.done;
    return acknowledged;
  } catch (error) {
    try { tx.abort(); } catch { /* already completed */ }
    await tx.done.catch(() => {});
    throw error;
  }
}

export interface DeferResult {
  attempts: number;
  deadLetter: boolean;
}

/**
 * تأجيل entry بعد فشل، مع dead-letter عند تجاوز الحد. بترجّع الحالة عشان
 * تقرير الـ flush يقول كم صف اتركن بدل ما يختفي في صمت.
 */
export async function deferSyncOutbox(
  id: string,
  version: number,
  error: string,
  options: { permanent?: boolean } = {},
): Promise<DeferResult> {
  const db = await getDB();
  const tx = db.transaction('sync_outbox', 'readwrite');
  try {
    const current = await tx.store.get(id);
    let result: DeferResult = { attempts: current?.attempts ?? 0, deadLetter: Boolean(current?.deadLetter) };
    if (current?.version === version) {
      const attempts = current.attempts + 1;
      const limit = options.permanent ? SYNC_OUTBOX_MAX_PERMANENT_ATTEMPTS : SYNC_OUTBOX_MAX_ATTEMPTS;
      const deadLetter = attempts >= limit;
      const delayMs = Math.min(1000 * 2 ** Math.min(attempts - 1, 8), 5 * 60 * 1000);
      await tx.store.put({
        ...current,
        attempts,
        // dead-letter: ميعاد بعيد + علم صريح، فلا يتحاول تلقائياً تاني
        nextAttemptAt: deadLetter
          ? new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString()
          : new Date(Date.now() + delayMs).toISOString(),
        lastError: error.slice(0, 500),
        ...(deadLetter ? { deadLetter: true, deadLetterAt: new Date().toISOString() } : {}),
      });
      result = { attempts, deadLetter };
    }
    await tx.done;
    return result;
  } catch (failure) {
    try { tx.abort(); } catch { /* already completed */ }
    await tx.done.catch(() => {});
    throw failure;
  }
}
