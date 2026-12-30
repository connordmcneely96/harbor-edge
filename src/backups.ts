// Backups (runway 40): what Harbor knows about `.github/workflows/backup.yml`. Results only; the copies stay in private storage.

/** The workflow's name, as GitHub reports it when a run ends. */
export const BACKUP_RUN = "Back up Harbor";
export const LATE_MS = 35 * 86_400_000;
export interface BackupDrill { backupId: string; timestamp: number; status: "success" | "failure"; details: string }

const lastGood = (list: BackupDrill[]) => Math.max(0, ...list.filter((b) => b.status === "success").map((b) => b.timestamp));
/** Late means there was a backup once and no good one since. Before the first run there is nothing to be late for. */
export const isLate = (list: BackupDrill[], now: number): boolean => list.length > 0 && now - (lastGood(list) || Math.min(...list.map((b) => b.timestamp))) > LATE_MS;

export function backupLine(list: BackupDrill[], now: number): string {
  if (!list.length) return "Backups: none yet. A person starts the first one: Back up Harbor, on GitHub.";
  const good = lastGood(list), days = Math.floor((now - good) / 86_400_000);
  const last = good ? `last tested copy ${new Date(good).toISOString().slice(0, 10)}${days >= 1 ? ` (${days} day${days === 1 ? "" : "s"} ago)` : ""}` : "no tested copy yet";
  return `Backups: ${last}${list[0]!.status === "failure" ? ". 🔴 The newest run did not finish" : ""}.`;
}
