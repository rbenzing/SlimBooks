
import React, { useState } from 'react';
import Modal from '@/components/ui/modal.cpt';
import { useSingleFlight } from '@/hooks/useSingleFlight.hook';
import { type ManagedUser, type UserFormData, type UserSubmission } from '@/types';

/**
 * The role as the form shows it.
 *
 * Only `admin` and `user` are offered, so a `viewer` account is displayed as
 * `user`. That is presentation, not a decision to change their role — which is
 * why an edit sends `role` only when this value actually moved.
 */
const displayedRole = (user: ManagedUser): UserFormData['role'] =>
  user.role === 'admin' ? 'admin' : 'user';

interface UserFormProps {
  user?: ManagedUser | null;
  /**
   * True only while editing the sole remaining administrator. Disables the
   * role field so the form does not offer a demotion the server will refuse
   * anyway — the courtesy lives here, the guard lives in the users service.
   */
  isLastAdmin: boolean;
  /** The account being edited is the one signed in. */
  isSelf?: boolean;
  onSave: (userData: UserSubmission, currentPassword?: string) => void | Promise<void>;
  onCancel: () => void;
}

const EMPTY_FORM: UserFormData = {
  name: '',
  email: '',
  username: '',
  role: 'user',
  password: ''
};

const toFormData = (user?: ManagedUser | null): UserFormData =>
  user
    ? {
        name: user.name,
        email: user.email,
        username: user.username,
        role: displayedRole(user),
        password: undefined
      }
    : EMPTY_FORM;

export const UserForm: React.FC<UserFormProps> = ({ user, isLastAdmin, isSelf = false, onSave, onCancel }) => {
  const [formData, setFormData] = useState<UserFormData>(() => toFormData(user));
  const [prevUser, setPrevUser] = useState(user);

  const [currentPassword, setCurrentPassword] = useState('');

  if (user !== prevUser) {
    setPrevUser(user);
    setFormData(toFormData(user));
    setCurrentPassword('');
  }

  // The server refuses to move your own account to a new address without it.
  const needsPassword = isSelf && Boolean(user) && formData.email.trim() !== user?.email;

  const [save, isSaving] = useSingleFlight(onSave);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();

    const { name, email, username, role, password } = formData;

    if (!user) {
      save({ name, email, username, role, password });
      return;
    }

    // Editing. A password changes through the reset dialog, never here — an
    // edit never sends one, whatever the field last held while creating.
    //
    // `role` goes only when the operator moved it. It is shown normalised
    // (`viewer` displays as `user`), so sending it unconditionally rewrote a
    // viewer to a user on any unrelated edit — a name change silently changed
    // their role.
    const submissionData: UserSubmission = { name, email, username };

    if (role !== displayedRole(user)) {
      submissionData.role = role;
    }

    save(submissionData, needsPassword ? currentPassword : undefined);
  };

  return (
    <Modal open onClose={onCancel} title={user ? 'Edit User' : 'Add New User'} size="lg">
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label className="block text-sm font-medium text-foreground mb-1">Name *</label>
          <input
            type="text"
            required
            value={formData.name}
            onChange={(e) => setFormData({ ...formData, name: e.target.value })}
            className="w-full px-3 py-2 bg-background border border-input rounded-lg text-foreground placeholder:text-muted-foreground focus:outline-hidden focus:ring-2 focus:ring-ring focus:border-transparent"
          />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium text-foreground mb-1">Email *</label>
            <input
              type="email"
              required
              value={formData.email}
              onChange={(e) => setFormData({ ...formData, email: e.target.value })}
              className="w-full px-3 py-2 bg-background border border-input rounded-lg text-foreground placeholder:text-muted-foreground focus:outline-hidden focus:ring-2 focus:ring-ring focus:border-transparent"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-foreground mb-1">Username *</label>
            <input
              type="text"
              required
              value={formData.username}
              onChange={(e) => setFormData({ ...formData, username: e.target.value })}
              className="w-full px-3 py-2 bg-background border border-input rounded-lg text-foreground placeholder:text-muted-foreground focus:outline-hidden focus:ring-2 focus:ring-ring focus:border-transparent"
            />
          </div>
        </div>

        {needsPassword && (
          <div>
            <label htmlFor="user-current-password" className="block text-sm font-medium text-foreground mb-1">
              Current password *
            </label>
            <input
              id="user-current-password"
              type="password"
              required
              autoComplete="current-password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="w-full px-3 py-2 bg-background border border-input rounded-lg text-foreground focus:outline-hidden focus:ring-2 focus:ring-ring focus:border-transparent"
            />
          </div>
        )}

        <div>
          <label className="block text-sm font-medium text-foreground mb-1">Role *</label>
          <select
            required
            disabled={isLastAdmin}
            title={isLastAdmin ? "This is the only administrator. Promote another account before changing this one's role." : undefined}
            value={formData.role}
            onChange={(e) => setFormData({ ...formData, role: e.target.value as UserFormData['role'] })}
            className="w-full px-3 py-2 bg-background border border-input rounded-lg text-foreground focus:outline-hidden focus:ring-2 focus:ring-ring focus:border-transparent disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <option value="admin">Administrator</option>
            <option value="user">User</option>
          </select>
        </div>

        {!user && (
          <div>
            <label className="block text-sm font-medium text-foreground mb-1">Password *</label>
            <input
              type="password"
              required
              minLength={8}
              maxLength={128}
              autoComplete="new-password"
              value={formData.password ?? ''}
              onChange={(e) => setFormData({ ...formData, password: e.target.value })}
              className="w-full px-3 py-2 bg-background border border-input rounded-lg text-foreground placeholder:text-muted-foreground focus:outline-hidden focus:ring-2 focus:ring-ring focus:border-transparent"
            />
          </div>
        )}

        <div className="flex justify-end space-x-3 pt-4">
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-2 border border-input rounded-lg text-muted-foreground hover:bg-accent hover:text-accent-foreground"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={isSaving}
            className="px-4 py-2 bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 disabled:opacity-50"
          >
            {user ? 'Update User' : 'Create User'}
          </button>
        </div>
      </form>
    </Modal>
  );
};
