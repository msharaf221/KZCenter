import { BACKUP_CONFIG_KEY, getBackupConfig } from '../../data/backupPreferences';
import { backupOverdue, isBackupDue } from '../../domain/backup/schedule';
import { executeBackup } from './runner';
import { setSchedulerActive } from './state';

let timer: ReturnType<typeof setInterval> | null = null;

function tick(): void {
  const config = getBackupConfig();
  if (isBackupDue(config, new Date())) void executeBackup(config.destination, true);
}

/** Explicit activation; navigation/remounting never starts or stops the scheduler. */
export function startBackupScheduler(): void {
  stopBackupScheduler();
  timer = setInterval(tick, 60_000);
  setSchedulerActive(true);
  // Catch up immediately if today's scheduled time already passed while the
  // app was closed, instead of waiting for the first interval tick.
  tick();
}
export function stopBackupScheduler(): void {
  if (timer !== null) clearInterval(timer);
  timer = null;
  setSchedulerActive(false);
}
/**
 * Boot hook: a saved `enabled: true` preference must resume scheduling after
 * an app restart without the user re-opening backup settings.
 */
export function startBackupSchedulerIfEnabled(): void {
  // No saved preference = never configured: the defaults (enabled, both
  // destinations) must not fire a cloud backup attempt on first run.
  if (localStorage.getItem(BACKUP_CONFIG_KEY) && getBackupConfig().enabled) startBackupScheduler();
}
export function isBackupOverdue(): boolean { return backupOverdue(getBackupConfig(), new Date()); }
