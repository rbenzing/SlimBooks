import { useEffect, useState } from 'react';
import {
  clearCurrencyCache,
  clearDateTimeCache,
  getCurrencySettings,
  getDateTimeSettings
} from '@/utils/formatting';

/**
 * Loads the date and currency formats once somebody is signed in, and answers
 * false until they are in use. Most screens format synchronously, so rendering
 * first would show the defaults and leave them there.
 */
export const useFormattingSettings = (signedIn: boolean): boolean => {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!signedIn) return;

    const load = async () => {
      try {
        const { sqliteService } = await import('@/services/sqlite.svc');
        await sqliteService.initialize();
        clearDateTimeCache();
        clearCurrencyCache();
        await Promise.all([getDateTimeSettings(), getCurrencySettings()]);
      } catch (error) {
        console.error('Error loading formatting settings:', error);
      }
      setReady(true);
    };
    load();
  }, [signedIn]);

  return ready || !signedIn;
};
