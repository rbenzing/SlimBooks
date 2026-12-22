import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type * as DataModule from '@/utils/data';

const { authenticatedFetch, exportToCSV } = vi.hoisted(() => ({
  authenticatedFetch: vi.fn(),
  exportToCSV: vi.fn()
}));

vi.mock('@/utils/api', () => ({ authenticatedFetch, getToken: () => 't', API_BASE: '/api' }));
vi.mock('@/utils/data', async importOriginal => ({
  ...(await importOriginal<typeof DataModule>()),
  exportToCSV
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { ClientManagement } from '@/components/ClientManagement';
import { ClientImportExport } from '@/components/clients/ClientImportExport';

const clients = [
  { id: 1, name: 'Acme', email: null, company: null, created_at: 0, updated_at: 0 }
];

beforeEach(() => {
  vi.clearAllMocks();
  authenticatedFetch.mockResolvedValue({ ok: true, json: async () => ({ success: true, data: clients }) });
});

describe('ClientManagement search', () => {
  it('copes with a client that has no email or company', async () => {
    render(<ClientManagement />);
    await screen.findByText('Acme');

    fireEvent.change(screen.getByPlaceholderText(/search/i), { target: { value: 'zzz' } });

    expect(screen.queryByText('Acme')).not.toBeInTheDocument();
  });
});

describe('ClientImportExport', () => {
  it('exports the clients the server returns', async () => {
    render(<ClientImportExport onClose={() => {}} onImportComplete={() => {}} />);

    fireEvent.click(screen.getByRole('button', { name: /export/i }));
    const again = screen.queryByRole('button', { name: /download|export clients/i });
    if (again) fireEvent.click(again);

    await waitFor(() => expect(exportToCSV).toHaveBeenCalled());
    expect(exportToCSV.mock.calls[0]![0]).toEqual([expect.objectContaining({ name: 'Acme', email: '' })]);
  });
});
