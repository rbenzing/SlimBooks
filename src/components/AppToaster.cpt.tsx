import React, { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Toaster } from '@/components/ui/sonner';
import { defaultNotificationSettings } from '@/hooks/useSettings.hook';
import { getToken } from '@/utils/api/auth.util';
import { TOAST_SETTINGS_SAVED } from '@/utils/toastSettings.util';
import type { NotificationSettings } from '@/types';

type ToastSettings = Pick<NotificationSettings,
  'showToastNotifications' | 'showSuccessToasts' | 'showErrorToasts' |
  'showWarningToasts' | 'showInfoToasts' | 'toastDuration' | 'toastPosition'>;

const KINDS = [
  ['success', 'showSuccessToasts'],
  ['error', 'showErrorToasts'],
  ['warning', 'showWarningToasts'],
  ['info', 'showInfoToasts']
] as const;

const raise = { success: toast.success, error: toast.error, warning: toast.warning, info: toast.info };

/**
 * A kind that is switched off is never raised. Hidden with CSS it would still
 * take its place in the stack, and blank the error behind it.
 */
const applyKinds = (settings: ToastSettings): void => {
  for (const [kind, shown] of KINDS) {
    toast[kind] = settings[shown] ? raise[kind] : () => '';
  }
};

const fetchToastSettings = async (): Promise<ToastSettings> => {
  const response = await fetch('/api/settings/notification', {
    headers: { 'Authorization': `Bearer ${getToken()}` }
  });
  if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
  const result = await response.json();
  return { ...defaultNotificationSettings, ...result.settings?.notification_settings };
};

/** The popups, shown the way Settings > Notifications says. */
export const AppToaster = ({ signedIn }: { signedIn: boolean }) => {
  const [settings, setSettings] = useState<ToastSettings>(defaultNotificationSettings);

  useEffect(() => {
    if (!signedIn) return;

    const load = () => {
      fetchToastSettings()
        .then(loaded => {
          applyKinds(loaded);
          setSettings(loaded);
        })
        .catch(error => console.error('Error loading notification settings:', error));
    };
    load();
    window.addEventListener(TOAST_SETTINGS_SAVED, load);
    return () => window.removeEventListener(TOAST_SETTINGS_SAVED, load);
  }, [signedIn]);

  if (!settings.showToastNotifications) return null;

  return (
    <Toaster
      position={settings.toastPosition}
      toastOptions={{ duration: Number(settings.toastDuration) }}
    />
  );
};
