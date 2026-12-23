import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle } from 'lucide-react';
import { authenticatedFetch } from '@/utils/api';
import { themeClasses } from '@/utils/themeUtils.util';
import { formatDateSync } from '@/utils/formatting';
import { useAuth } from '@/contexts/AuthContext';
import type { BackupStatus } from '@/types';

/** Null until it arrives, and for anyone who may not see it. */
const useBackupStatus = (): BackupStatus | null => {
  const { isAdmin } = useAuth();
  const [status, setStatus] = useState<BackupStatus | null>(null);

  useEffect(() => {
    if (!isAdmin) return;
    let current = true;
    const load = async () => {
      try {
        const body = await (await authenticatedFetch('/api/backups/status')).json();
        if (current && body.success) setStatus(body.data);
      } catch (error) {
        console.error('Error reading backup status:', error);
      }
    };
    load();
    return () => { current = false; };
  }, [isAdmin]);

  return status;
};

const messageFor = (status: BackupStatus): string => {
  switch (status.problem) {
    case 'off':
      return 'Automatic backups are off (BACKUP_ENABLED or FEATURE_SCHEDULER). Turn them on, or export your books regularly.';
    case 'failed':
      return `The last backup failed: ${status.lastError}`;
    default:
      return 'There is no recent backup of your books.';
  }
};

const Warning: React.FC<{ status: BackupStatus }> = ({ status }) => (
  <div role="alert" className="flex items-start gap-3 p-4 rounded-lg border border-amber-500 bg-amber-50 dark:bg-amber-900/20">
    <AlertTriangle className="h-5 w-5 text-amber-600 shrink-0" />
    <p className={`text-sm ${themeClasses.bodyText}`}>{messageFor(status)}</p>
  </div>
);

/** For the dashboard: says nothing while backups are working. */
export const BackupWarning: React.FC = () => {
  const status = useBackupStatus();
  if (!status?.problem) return null;

  return (
    <div className="space-y-2">
      <Warning status={status} />
      <Link to="/settings#backup" className="text-sm text-primary hover:underline">Backup settings</Link>
    </div>
  );
};

/** For the settings tab: where backups go and when the last one was. */
export const BackupSummary: React.FC = () => {
  const status = useBackupStatus();
  if (!status) return null;

  return (
    <div className="border border-border rounded-lg p-4 space-y-3">
      <h4 className="text-sm font-medium text-card-foreground">Automatic Backups</h4>
      {status.problem && <Warning status={status} />}
      {status.enabled && (
        <p className={`text-sm ${themeClasses.mutedText}`}>
          Daily, into {status.directory} on the server.{' '}
          {status.lastBackupAt === null ? 'None taken yet.' : `Last one: ${formatDateSync(status.lastBackupAt)}.`}{' '}
          Copy that folder somewhere else: a backup on the same disk is lost with it.
        </p>
      )}
    </div>
  );
};
