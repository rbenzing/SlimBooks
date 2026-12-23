/** Whether the books are being backed up. */
export interface BackupStatus {
  enabled: boolean;
  directory: string;
  /** Epoch milliseconds. */
  lastBackupAt: number | null;
  lastError: string | null;
  problem: 'off' | 'failed' | 'stale' | null;
}
