/** Resetting your own password proves who you are and keeps you signed in. */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ResetPasswordDialog } from '@/components/users/ResetPasswordDialog';
import { usersService } from '@/services/users.svc';
import { type ManagedUser } from '@/types';

vi.mock('@/services/users.svc', () => ({ usersService: { resetPassword: vi.fn() } }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const user = { id: 3, name: 'Ada', email: 'ada@example.com' } as ManagedUser;

const fill = () => {
  fireEvent.change(screen.getByLabelText('New Password'), { target: { value: 'a new long phrase' } });
  fireEvent.change(screen.getByLabelText('Confirm Password'), { target: { value: 'a new long phrase' } });
};
const submit = () => fireEvent.click(screen.getByRole('button', { name: 'Reset Password' }));

beforeEach(() => vi.clearAllMocks());

describe('ResetPasswordDialog', () => {
  it('asks for your current password when the account is yours', async () => {
    render(<ResetPasswordDialog user={user} isSelf onClose={vi.fn()} />);

    fill();
    fireEvent.change(screen.getByLabelText('Current Password'), { target: { value: 'old phrase' } });
    submit();

    await waitFor(() => expect(usersService.resetPassword).toHaveBeenCalledWith(3, 'a new long phrase', 'old phrase'));
  });

  it('does not ask for it for another account', () => {
    render(<ResetPasswordDialog user={user} onClose={vi.fn()} />);

    expect(screen.queryByLabelText('Current Password')).toBeNull();
  });
});
