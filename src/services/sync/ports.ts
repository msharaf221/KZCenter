import type { TableName } from '../../data/stores';

export type SyncRow = Record<string, unknown>;
export interface CloudReady {
  ok: boolean;
  error?: string;
}
export interface SyncRemote {
  prepare(): Promise<CloudReady>;
  read(table: TableName): Promise<{ rows: SyncRow[]; error?: string }>;
  write(table: TableName, rows: SyncRow[], conflictTarget: string): Promise<{ error?: string }>;
  remove?(table: TableName, rowId: string): Promise<{ error?: string }>;
  removeMany?(table: TableName, rowIds: string[]): Promise<{ error?: string }>;
}
export interface SyncLocal {
  /** Must include tombstones, or an old remote row can resurrect a deleted record. */
  read(table: TableName): Promise<SyncRow[]>;
  write(table: TableName, row: SyncRow): Promise<void>;
  /**
   * Hard-delete a local row (pull inferred a remote hard delete).
   * Optional: without it, pull never removes local rows.
   */
  remove?(table: TableName, rowId: string): Promise<void>;
  /**
   * Row ids with unsynced local edits (outbox). Pull must not overwrite or
   * hard-delete them — the pending upload wins by push order.
   */
  pendingIds?(table: TableName): Promise<Set<string>>;
}
