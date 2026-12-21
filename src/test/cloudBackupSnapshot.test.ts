import { beforeEach, describe, expect, it, vi } from 'vitest';

const insert = vi.fn();
const runSync = vi.fn(async () => ({ ok: true, errors: [] as string[] }));

vi.mock('../data/cloud/client', () => ({
  getSupabaseConfigured: () => true,
  getSupabaseClient: () => ({ from: () => ({ insert }) }),
}));
vi.mock('../services/sync/transport', () => ({
  prepareCloud: async () => ({ ok: true }),
  createCloudTransport: () => ({}),
}));
vi.mock('../services/sync/engine', () => ({
  createSyncEngine: () => runSync,
}));
vi.mock('../services/backupService', () => ({
  exportAllData: async () => ({
    version: 8, exportedAt: new Date().toISOString(), includeUsers: false,
    students: [], teachers: [], courses: [], groups: [], settings: { id: 'main' },
  }),
}));

import { backupToCloud } from '../services/cloudBackupService';

beforeEach(() => {
  vi.clearAllMocks();
  runSync.mockResolvedValue({ ok: true, errors: [] });
});

describe('cloud backup snapshot failure', () => {
  it('reports failure when the snapshot insert fails, even if row sync would work', async () => {
    insert.mockResolvedValue({ error: { message: 'relation "backups" does not exist' } });
    const result = await backupToCloud();
    expect(result.success).toBe(false);
    expect(result.error).toContain('لقطة');
    expect(runSync).not.toHaveBeenCalled();
  });
  it('reports success only when both snapshot and sync succeed', async () => {
    insert.mockResolvedValue({ error: null });
    const result = await backupToCloud();
    expect(result.success).toBe(true);
    expect(runSync).toHaveBeenCalledOnce();
  });
});
