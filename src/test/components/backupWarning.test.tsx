/** An admin is told when the books are not being backed up. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const { authenticatedFetch, auth } = vi.hoisted(() => ({ authenticatedFetch: vi.fn(), auth: { isAdmin: true } }));
vi.mock('@/utils/api', () => ({ authenticatedFetch, API_BASE: '/api' }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => auth }));

import { BackupWarning } from '@/components/BackupStatus';

const status = (over: Record<string, unknown>) => ({
  ok: true,
  json: async () => ({ success: true, data: { enabled: true, directory: '/data/backups', lastBackupAt: null, lastError: null, problem: null, ...over } })
});

const show = () => render(<MemoryRouter><BackupWarning /></MemoryRouter>);

beforeEach(() => {
  vi.clearAllMocks();
  auth.isAdmin = true;
});

describe('BackupWarning', () => {
  it.each([
    ['off', {}, /backups are off/i],
    ['failed', { lastError: 'disk full' }, /disk full/i],
    ['stale', {}, /no recent backup/i]
  ])('says so when backups are %s', async (problem, over, message) => {
    authenticatedFetch.mockResolvedValue(status({ problem, ...over }));
    show();

    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.getByRole('link', { name: /backup settings/i })).toHaveAttribute('href', '/settings#backup');
  });

  it('stays quiet when backups are working', async () => {
    authenticatedFetch.mockResolvedValue(status({}));
    show();

    await waitFor(() => expect(authenticatedFetch).toHaveBeenCalled());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('asks nothing for someone who is not an admin', () => {
    auth.isAdmin = false;
    show();

    expect(authenticatedFetch).not.toHaveBeenCalled();
  });
});
