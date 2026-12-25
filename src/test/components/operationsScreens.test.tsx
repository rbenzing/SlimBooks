/** Settings that are offered must do something, and a refusal must say why. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';

const sqlite = vi.hoisted(() => ({
  isReady: () => true,
  initialize: vi.fn(async () => undefined),
  importFromFile: vi.fn(),
  getAllSettings: vi.fn(async (): Promise<Record<string, unknown>> => ({})),
  getSetting: vi.fn(async () => null),
  getClients: vi.fn(async () => []),
  getInvoices: vi.fn(async () => []),
  getTemplates: vi.fn(async () => []),
  getExpenses: vi.fn(async () => []),
  getPayments: vi.fn(async () => []),
  getUsers: vi.fn(async () => [])
}));
const sonner = vi.hoisted(() => {
  const error = vi.fn();
  const success = vi.fn();
  return {
    props: null as null | Record<string, unknown>,
    error,
    success,
    // The object every screen calls; the settings act on it.
    toast: { success, error, warning: vi.fn(), info: vi.fn() } as Record<string, (message: string) => unknown>
  };
});

vi.mock('@/services/sqlite.svc', () => ({ sqliteService: sqlite }));
vi.mock('sonner', () => ({
  toast: sonner.toast,
  Toaster: (props: Record<string, unknown>) => {
    sonner.props = props;
    return <div data-testid="toaster" />;
  }
}));
vi.mock('@/hooks/useTheme.hook', () => ({ useTheme: () => ({ effectiveTheme: 'light' }) }));
vi.mock('@/components/BackupStatus', () => ({ BackupSummary: () => null }));
const config = vi.hoisted(() => ({ databaseFiles: true, logosInDatabase: false }));
vi.mock('@/hooks/useRuntimeConfig.hook', () => ({
  useRuntimeConfig: () => ({ data: { features: { pdf: false }, databaseFiles: config.databaseFiles, logosInDatabase: config.logosInDatabase } })
}));

import { AppToaster } from '@/components/AppToaster.cpt';
import { DatabaseBackupSection } from '@/components/settings/DatabaseBackupSection';
import { GeneralSettingsTab } from '@/components/settings/GeneralSettingsTab';
import { TOAST_SETTINGS_SAVED } from '@/utils/toastSettings.util';

const fetchMock = vi.fn();
const stored = (settings: Record<string, unknown>) => fetchMock.mockResolvedValue({
  ok: true,
  json: async () => ({ success: true, settings: { notification_settings: settings } })
});

beforeEach(() => {
  sonner.props = null;
  config.databaseFiles = true;
  sonner.success.mockReset();
  sonner.error.mockReset();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => vi.unstubAllGlobals());

describe('the notification settings', () => {
  it('place and time the popups, and never raise a kind turned off', async () => {
    stored({ toastPosition: 'top-left', toastDuration: 9000, showSuccessToasts: false });

    render(<AppToaster signedIn />);

    await waitFor(() => expect(sonner.props?.position).toBe('top-left'));
    expect((sonner.props?.toastOptions as { duration: number }).duration).toBe(9000);
    // Not raised at all: a hidden popup still takes its place in the stack.
    sonner.toast.success('saved');
    sonner.toast.error('failed');
    expect(sonner.success).not.toHaveBeenCalled();
    expect(sonner.error).toHaveBeenCalledWith('failed');
  });

  it('raise a kind again once it is turned back on', async () => {
    stored({ showSuccessToasts: false, toastPosition: 'top-left' });
    render(<AppToaster signedIn />);
    await waitFor(() => expect(sonner.props?.position).toBe('top-left'));

    stored({ showSuccessToasts: true, toastPosition: 'top-right' });
    act(() => { window.dispatchEvent(new Event(TOAST_SETTINGS_SAVED)); });
    await waitFor(() => expect(sonner.props?.position).toBe('top-right'));

    sonner.toast.success('saved');
    expect(sonner.success).toHaveBeenCalledWith('saved');
  });

  it('show nothing when popups are switched off', async () => {
    stored({ showToastNotifications: false });

    render(<AppToaster signedIn />);

    await waitFor(() => expect(screen.queryByTestId('toaster')).toBeNull());
  });

  it('take effect as soon as they are saved', async () => {
    stored({ toastPosition: 'top-left' });
    render(<AppToaster signedIn />);
    await waitFor(() => expect(sonner.props?.position).toBe('top-left'));

    stored({ toastPosition: 'bottom-center' });
    act(() => { window.dispatchEvent(new Event(TOAST_SETTINGS_SAVED)); });

    await waitFor(() => expect(sonner.props?.position).toBe('bottom-center'));
  });

  it('are not asked for before anyone signs in', () => {
    render(<AppToaster signedIn={false} />);

    expect(screen.getByTestId('toaster')).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('a failed database restore', () => {
  it('shows the reason the server gave', async () => {
    sqlite.importFromFile.mockRejectedValue(new Error('The database has no administrator account.'));
    const { container } = render(<DatabaseBackupSection />);

    fireEvent.change(container.querySelector('input[type="file"]')!, {
      target: { files: [new File(['x'], 'books.db')] }
    });

    await waitFor(() => expect(sonner.error).toHaveBeenCalledWith(
      expect.stringContaining('no administrator account')
    ));
  });
});

describe('database contents', () => {
  it('shows the counts the server made, and no others', async () => {
    fetchMock.mockImplementation(async (url: string) => ({
      ok: true,
      json: async () => String(url).includes('/health/records')
        ? { success: true, data: { clients: 3, invoices: 4, templates: 1, expenses: 5, receipts: 2, payments: 6, users: 1, settings: 9 } }
        : { success: true }
    }));

    render(<DatabaseBackupSection />);

    await waitFor(() => expect(screen.getByText('Receipts').previousSibling?.textContent).toBe('2'));
    expect(screen.getByText('Total Records').previousSibling?.textContent).toBe('31');
    expect(screen.queryByText('Webhook Logs')).toBeNull();
  });
});

describe('database files', () => {
  it('are not offered where they could only fail', () => {
    config.databaseFiles = false;

    const { container } = render(<DatabaseBackupSection />);

    expect(screen.queryByRole('button', { name: /export database/i })).toBeNull();
    expect(container.querySelector('input[type="file"]')).toBeNull();
    expect(screen.getByText(/database server's own backup tools/i)).toBeTruthy();
  });

  it('say when a download leaves the logos behind', () => {
    render(<DatabaseBackupSection />);

    expect(screen.getByText(/logos are files on the server/i)).toBeTruthy();
  });

  it('are offered for a SQLite install', () => {
    render(<DatabaseBackupSection />);

    expect(screen.getByRole('button', { name: /export database/i })).toBeTruthy();
  });
});

describe('the time zone choice', () => {
  const choices = async () => {
    render(<GeneralSettingsTab />);
    const select = await screen.findByLabelText('Time Zone') as HTMLSelectElement;
    return { select, values: Array.from(select.options, option => option.value) };
  };

  it('offers every zone, not a short list', async () => {
    const { values } = await choices();

    expect(values).toContain('America/Phoenix');
    expect(values).toContain('Pacific/Honolulu');
  });

  it('starts on the zone of the browser when none is saved', async () => {
    const { select } = await choices();

    expect(select.value).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });

  it('shows the saved zone', async () => {
    sqlite.getAllSettings.mockResolvedValue({ default_timezone: 'America/Phoenix' });

    const { select } = await choices();

    await waitFor(() => expect(select.value).toBe('America/Phoenix'));
  });
});
