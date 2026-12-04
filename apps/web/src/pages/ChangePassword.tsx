import { MIN_PASSWORD_LENGTH, type MeDto } from '@specforge/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { useNavigate } from 'react-router';
import { api } from '../api';
import { ME_KEY } from '../auth';

// Обязательная смена выданного администратором пароля при первом входе.
export function ChangePasswordPage() {
  const navigate = useNavigate();
  return (
    <div className="card narrow">
      <h1>Change password</h1>
      <p className="muted">Your password was set by an admin. Choose your own to continue.</p>
      <ChangePasswordForm onChanged={() => navigate('/')} />
    </div>
  );
}

export function ChangePasswordForm({ onChanged }: { onChanged?: () => void }) {
  const queryClient = useQueryClient();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [done, setDone] = useState(false);

  const change = useMutation({
    mutationFn: () => api.post<MeDto>('/auth/change-password', { currentPassword, newPassword }),
    onSuccess: (data) => {
      queryClient.setQueryData(ME_KEY, data);
      setCurrentPassword('');
      setNewPassword('');
      setRepeat('');
      setDone(true);
      onChanged?.();
    },
  });

  const mismatch = repeat !== '' && repeat !== newPassword;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setDone(false);
    if (!mismatch) change.mutate();
  };

  return (
    <form className="stack" onSubmit={submit}>
      <label>
        Current password
        <input
          type="password"
          autoComplete="current-password"
          value={currentPassword}
          onChange={(e) => setCurrentPassword(e.target.value)}
          required
        />
      </label>
      <label>
        New password (at least {MIN_PASSWORD_LENGTH} characters)
        <input
          type="password"
          autoComplete="new-password"
          value={newPassword}
          minLength={MIN_PASSWORD_LENGTH}
          onChange={(e) => setNewPassword(e.target.value)}
          required
        />
      </label>
      <label>
        Repeat new password
        <input type="password" autoComplete="new-password" value={repeat} onChange={(e) => setRepeat(e.target.value)} required />
      </label>
      {mismatch && <p className="error">Passwords don't match</p>}
      {change.error && <p className="error">{change.error.message}</p>}
      {done && <p className="muted">Password changed.</p>}
      <div className="actions">
        <button disabled={change.isPending || mismatch}>Change password</button>
      </div>
    </form>
  );
}
