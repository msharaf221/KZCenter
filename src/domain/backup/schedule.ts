import type { BackupConfig } from './settings';

function localDateKey(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

/**
 * Due once per local day at/after the configured local time. Catching up
 * after the exact minute matters: a center that opens the app at 09:00 with
 * a 02:00 schedule must still get today's backup. The runner records
 * lastBackupDate on every attempt (success or failure), so a failed attempt
 * does not retry in a loop all day.
 */
export function isBackupDue(config: BackupConfig, now: Date): boolean {
  if (!config.enabled) return false;
  const [hour, minute] = config.time.split(':').map(Number);
  const scheduled = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute);
  if (now.getTime() < scheduled.getTime()) return false;
  return !config.lastBackupDate || localDateKey(new Date(config.lastBackupDate)) !== localDateKey(now);
}
export function backupOverdue(config: BackupConfig, now: Date): boolean {
  return config.enabled && (!config.lastBackupDate || now.getTime() - new Date(config.lastBackupDate).getTime() > 24 * 60 * 60 * 1000);
}
