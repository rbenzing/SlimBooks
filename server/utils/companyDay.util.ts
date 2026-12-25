// The calendar day the company is in. The server has to write a day of its own
// on money that arrives with none, and its host's zone is often UTC: an evening
// payment on 31 December would be booked in the next tax year.

import { settingsService } from '../services/SettingsService.js';

/** `yyyy-MM-dd` in the given zone, or the server's own. Throws on an unknown zone. */
const dayIn = (moment: Date, timeZone?: string): string => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(moment);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(entry => entry.type === type)!.value;

  return `${part('year')}-${part('month')}-${part('day')}`;
};

/** Today by the Time Zone setting, or by the server when none is usable. */
export const companyToday = async (moment: Date = new Date()): Promise<string> => {
  const zone = await settingsService.getSettingByKey('general.default_timezone');

  if (typeof zone === 'string' && zone !== '') {
    try {
      return dayIn(moment, zone);
    } catch (error) {
      console.warn(`The saved time zone "${zone}" is not one this server knows:`, (error as Error).message);
    }
  }

  return dayIn(moment);
};
