/**
 * A settings form that could not read what is stored must not offer to replace
 * it, and a save that failed must not be reported as one that worked.
 */

import React, { createRef } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { SettingsTabRef } from '@/types';

const service = vi.hoisted(() => ({
  getSetting: vi.fn(),
  setSetting: vi.fn(),
  getAllSettings: vi.fn(),
  setMultipleSettings: vi.fn(),
  getProjectSettings: vi.fn(),
  updateProjectSettings: vi.fn(),
  isReady: vi.fn(() => true),
  initialize: vi.fn(async () => {})
}));
const { getStatus } = vi.hoisted(() => ({ getStatus: vi.fn() }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));

vi.mock('@/services/sqlite.svc', () => ({ sqliteService: service }));
vi.mock('@/services/stripe.svc', () => ({ stripeService: { getStatus, testConnection: vi.fn() } }));
vi.mock('@/utils/emailConfig.util', () => ({
  getEmailConfigurationStatus: vi.fn(async () => ({ canSendEmails: false }))
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ isAdmin: true, user: null }) }));
vi.mock('@/hooks/useTheme.hook', () => ({ useTheme: () => ({ theme: 'system', setTheme: vi.fn() }) }));
vi.mock('@/hooks/useCurrency.hook', () => ({
  useCurrency: () => ({ symbol: '$', format: (value: number) => `$${value}` })
}));
vi.mock('sonner', () => ({ toast }));

import { GeneralSettingsTab } from '@/components/settings/GeneralSettingsTab';
import { AppearanceSettingsTab } from '@/components/settings/AppearanceSettingsTab';
import { SecuritySettingsTab } from '@/components/settings/SecuritySettingsTab';
import { StripeSettingsTab } from '@/components/settings/StripeSettingsTab';
import { ShippingSettings } from '@/components/settings/ShippingSettings';
import { TaxRatesSection } from '@/components/settings/TaxRatesSection';

const fetchMock = vi.fn();

const projectSettings = {
  stripe: { enabled: false, publishable_key: '', secret_key: '', configured: false },
  email: {
    enabled: false, smtp_host: '', smtp_port: 587,
    smtp_user: '', smtp_pass: '', email_from: '', configured: false
  },
  security: {
    require_email_verification: false,
    max_failed_login_attempts: 5,
    account_lockout_duration: 1800000
  }
};

const rates = [{ id: '1', name: 'Freight', amount: 12, rate: 5, isDefault: true }];

const mount = (ui: React.ReactElement) => render(<MemoryRouter>{ui}</MemoryRouter>);

/** Calls the save the page's Save Settings button calls. */
const save = async (ref: React.RefObject<SettingsTabRef | null>) => {
  let outcome: unknown;
  await act(async () => {
    outcome = await ref.current!.saveSettings().then(() => 'saved', (error: unknown) => error);
  });
  return outcome;
};

const expectNothingWritten = () => {
  expect(service.setSetting).not.toHaveBeenCalled();
  expect(service.setMultipleSettings).not.toHaveBeenCalled();
  expect(service.updateProjectSettings).not.toHaveBeenCalled();
  expect(fetchMock).not.toHaveBeenCalled();
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.stubGlobal('fetch', fetchMock);
  const offline = new Error('HTTP 500: Internal Server Error');
  service.getSetting.mockRejectedValue(offline);
  service.getAllSettings.mockRejectedValue(offline);
  service.getProjectSettings.mockRejectedValue(offline);
  getStatus.mockRejectedValue(offline);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('a tab whose settings could not be loaded', () => {
  it.each([
    ['General', GeneralSettingsTab],
    ['Appearance', AppearanceSettingsTab],
    ['Security', SecuritySettingsTab],
    ['Stripe', StripeSettingsTab]
  ])('%s says so and refuses to save', async (_name, Tab) => {
    const ref = createRef<SettingsTabRef>();
    mount(<Tab ref={ref} />);

    expect((await screen.findByRole('alert')).textContent).toMatch(/could not load/i);
    expect(await save(ref)).toBeInstanceOf(Error);
    expectNothingWritten();
  });

  it.each([
    ['Shipping rates', ShippingSettings, /add shipping rate/i],
    ['Tax rates', TaxRatesSection, /add tax rate/i]
  ])('%s offers nothing that would write over the stored list', async (_name, Section, add) => {
    mount(<Section />);

    expect((await screen.findByRole('alert')).textContent).toMatch(/could not load/i);
    expect(screen.queryByRole('button', { name: add })).toBeNull();
    expectNothingWritten();
  });
});

describe('a save the server refuses', () => {
  const refused = new Error('HTTP 403: Forbidden');

  it('is reported by the Security tab to whoever asked for it', async () => {
    service.getProjectSettings.mockResolvedValue(projectSettings);
    service.updateProjectSettings.mockRejectedValue(refused);
    const ref = createRef<SettingsTabRef>();
    mount(<SecuritySettingsTab ref={ref} />);
    await screen.findByLabelText(/max failed login attempts/i);

    expect(await save(ref)).toBe(refused);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('is reported by the Stripe tab to whoever asked for it', async () => {
    getStatus.mockResolvedValue({ enabled: false, publishableKey: '', configured: false });
    service.getProjectSettings.mockResolvedValue(projectSettings);
    service.updateProjectSettings.mockRejectedValue(refused);
    const ref = createRef<SettingsTabRef>();
    mount(<StripeSettingsTab ref={ref} />);
    await screen.findAllByRole('heading', { name: /stripe/i });

    expect(await save(ref)).toBe(refused);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it.each([
    ['shipping', ShippingSettings, /add shipping rate/i],
    ['tax', TaxRatesSection, /add tax rate/i]
  ])('leaves the %s list as it is stored and says why', async (_name, Section, add) => {
    service.getSetting.mockResolvedValue(rates);
    service.setSetting.mockRejectedValue(refused);
    mount(<Section />);
    await screen.findByText('Freight');

    fireEvent.click(screen.getByRole('button', { name: add }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/403/)));
    expect(screen.queryByDisplayValue(/^New /)).toBeNull();
    expect(screen.queryByText(/^New /)).toBeNull();
    expect(screen.getByText('Freight')).toBeTruthy();
  });
});
