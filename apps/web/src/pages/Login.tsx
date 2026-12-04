import { MIN_PASSWORD_LENGTH, type MeDto, type SetupStatusDto } from '@specforge/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { api } from '../api';
import { ME_KEY, useMe } from '../auth';
import { LogoLockup } from '../components/Logo';

export function LoginPage() {
  const me = useMe();
  // Первый запуск: пользователей ещё нет, вместо входа — создание администратора.
  const setup = useQuery({ queryKey: SETUP_KEY, queryFn: () => api.get<SetupStatusDto>('/setup'), enabled: me.data === null });
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  const login = useMutation({
    mutationFn: () => api.post<MeDto>('/auth/login', { email, password }),
    onSuccess: (data) => {
      queryClient.setQueryData(ME_KEY, data);
      navigate(data.user.mustChangePassword ? '/change-password' : '/');
    },
  });

  if (me.data) return <Navigate to="/" replace />;
  if (setup.isPending) return null;
  if (setup.data?.needed) return <SetupForm />;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    login.mutate();
  };

  return (
    <div className="login">
      <div className="brand">
        <LogoLockup height={36} />
      </div>
      <div className="card">
        <h1>Sign in</h1>
        <form className="stack" onSubmit={submit}>
          <label>
            Email
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
          </label>
          <label>
            Password
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          </label>
          {login.error && <p className="error">{login.error.message}</p>}
          <button disabled={login.isPending}>Sign in</button>
        </form>
      </div>
    </div>
  );
}

const SETUP_KEY = ['setup'];

function SetupForm() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');

  const create = useMutation({
    mutationFn: () => api.post<MeDto>('/setup', { name, email, password }),
    onSuccess: (data) => {
      queryClient.setQueryData(SETUP_KEY, { needed: false });
      queryClient.setQueryData(ME_KEY, data);
      navigate('/');
    },
    // Кто-то успел раньше: показываем обычный вход.
    onError: () => queryClient.invalidateQueries({ queryKey: SETUP_KEY }),
  });

  const mismatch = confirm !== '' && confirm !== password;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!mismatch) create.mutate();
  };

  return (
    <div className="login">
      <div className="brand">
        <LogoLockup height={36} />
      </div>
      <div className="card">
        <h1>Create administrator</h1>
        <p className="muted">This is a fresh install. Create the first administrator account; they will add projects and other users.</p>
        <form className="stack" onSubmit={submit}>
          <label>
            Name
            <input value={name} onChange={(e) => setName(e.target.value)} required autoFocus />
          </label>
          <label>
            Email
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
          </label>
          <label>
            Password
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} minLength={MIN_PASSWORD_LENGTH} autoComplete="new-password" required />
          </label>
          <label>
            Repeat password
            <input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" required />
          </label>
          {mismatch && <p className="error">Passwords don’t match</p>}
          {create.error && <p className="error">{create.error.message}</p>}
          <button disabled={create.isPending || mismatch}>Create administrator</button>
        </form>
      </div>
    </div>
  );
}
