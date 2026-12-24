/** The date and currency choices in Settings must reach the screens. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, renderHook, waitFor, fireEvent } from '@testing-library/react';
import { createRef } from 'react';

const stored = vi.hoisted(() => new Map<string, unknown>());
const sqlite = vi.hoisted(() => ({
  ready: false,
  isReady() { return this.ready; },
  async initialize() { this.ready = true; },
  getSetting: vi.fn(async (key: string) => stored.get(key)),
  getAllSettings: vi.fn(async () => Object.fromEntries(stored))
}));

vi.mock('@/services/sqlite.svc', () => ({ sqliteService: sqlite }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { useFormattingSettings } from '@/hooks/useFormattingSettings.hook';
import { formatDateSync, formatCurrency, clearDateTimeCache, clearCurrencyCache } from '@/utils/formatting';
import { GeneralSettingsTab } from '@/components/settings/GeneralSettingsTab';
import type { SettingsTabRef } from '@/types';

const british = () => {
  stored.set('date_time_settings', { dateFormat: 'DD/MM/YYYY', timeFormat: '24-hour' });
  stored.set('currency_format_settings', {
    currency: 'GBP', symbolPosition: 'before', decimalPlaces: 2,
    thousandsSeparator: ',', decimalSeparator: '.'
  });
};

beforeEach(() => {
  stored.clear();
  sqlite.ready = false;
  clearDateTimeCache();
  clearCurrencyCache();
});

describe('useFormattingSettings', () => {
  it('holds the screens back until the stored formats are in use', async () => {
    british();

    const { result } = renderHook(() => useFormattingSettings(true));

    expect(result.current).toBe(false);
    await waitFor(() => expect(result.current).toBe(true));
    expect(formatDateSync('2026-03-09')).toBe('09/03/2026');
    await expect(formatCurrency(5)).resolves.toBe('£5.00');
  });

  it('holds nothing back for someone signed out', () => {
    const { result } = renderHook(() => useFormattingSettings(false));

    expect(result.current).toBe(true);
    expect(sqlite.getSetting).not.toHaveBeenCalled();
  });
});

describe('saving General settings', () => {
  it('uses the new formats without a reload', async () => {
    british();
    const { result } = renderHook(() => useFormattingSettings(true));
    await waitFor(() => expect(result.current).toBe(true));
    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
    const tab = createRef<SettingsTabRef>();
    render(<GeneralSettingsTab ref={tab} />);
    const format = await screen.findByDisplayValue('DD/MM/YYYY (31/12/2024)');
    fireEvent.change(format, { target: { value: 'YYYY-MM-DD' } });
    fireEvent.change(screen.getByDisplayValue('GBP - British Pound'), { target: { value: 'EUR' } });

    await tab.current!.saveSettings();

    expect(formatDateSync('2026-03-09')).toBe('2026-03-09');
    await expect(formatCurrency(5)).resolves.toBe('€5.00');
  });
});
