import { type MeDto, MIN_PASSWORD_LENGTH, type UpdateUserBody, type UserDto } from '@specforge/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { api } from '../api';
import { ME_KEY, useMe } from '../auth';

const KEY = ['admin', 'users'];

export function AdminUsersPage() {
  const me = useMe();
  const queryClient = useQueryClient();
  const users = useQuery({
    queryKey: KEY,
    queryFn: () => api.get<UserDto[]>('/admin/users'),
    enabled: me.data?.user.isAdmin === true,
  });
  const update = useMutation({
    mutationFn: ({ id, body }: { id: string; body: UpdateUserBody }) => api.patch<UserDto>(`/admin/users/${id}`, body),
    onSettled: () => queryClient.invalidateQueries({ queryKey: KEY }),
  });

  // «Log in as»: дальше всё открывается от имени пользователя, кеш администратора ему не нужен.
  const navigate = useNavigate();
  const loginAs = useMutation({
    mutationFn: (u: UserDto) => api.post<MeDto>(`/admin/users/${u.id}/impersonate`),
    onSuccess: (data) => {
      queryClient.clear();
      queryClient.setQueryData(ME_KEY, data);
      navigate('/');
    },
  });

  if (!me.data?.user.isAdmin) return <Navigate to="/" replace />;

  const resetPassword = (u: UserDto) => {
    const password = window.prompt(`New temporary password for ${u.email} (at least ${MIN_PASSWORD_LENGTH} characters)`);
    if (password) update.mutate({ id: u.id, body: { password } });
  };

  return (
    <>
      <h1>Users</h1>
      <CreateUserForm />
      {update.error && <p className="error">{update.error.message}</p>}
      {loginAs.error && <p className="error">{loginAs.error.message}</p>}
      {users.error && <p className="error">{users.error.message}</p>}
      <div className="card">
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Email</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {users.data?.map((u) => (
              <tr key={u.id}>
                <td>
                  {u.name} {u.isAdmin && <span className="badge">admin</span>}
                </td>
                <td>{u.email}</td>
                <td>
                  <span className={`badge ${u.status}`}>{u.status === 'active' ? 'active' : 'blocked'}</span>
                  {u.mustChangePassword && <div className="muted">password change pending</div>}
                </td>
                <td>
                  <button
                    className="secondary"
                    onClick={() =>
                      update.mutate({ id: u.id, body: { status: u.status === 'active' ? 'blocked' : 'active' } })
                    }
                  >
                    {u.status === 'active' ? 'Block' : 'Unblock'}
                  </button>{' '}
                  <button className="secondary" onClick={() => update.mutate({ id: u.id, body: { isAdmin: !u.isAdmin } })}>
                    {u.isAdmin ? 'Remove admin' : 'Make admin'}
                  </button>{' '}
                  <button className="secondary" onClick={() => resetPassword(u)}>
                    Reset password
                  </button>
                  {/* Под администратором и заблокированным войти нельзя — сервер тоже это проверяет. */}
                  {!u.isAdmin && u.status === 'active' && (
                    <>
                      {' '}
                      <button className="secondary" onClick={() => loginAs.mutate(u)} disabled={loginAs.isPending}>
                        Log in as
                      </button>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function CreateUserForm() {
  const queryClient = useQueryClient();
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [isAdmin, setIsAdmin] = useState(false);

  const create = useMutation({
    mutationFn: () => api.post<UserDto>('/admin/users', { email, name, password, isAdmin }),
    onSuccess: () => {
      setEmail('');
      setName('');
      setPassword('');
      setIsAdmin(false);
      queryClient.invalidateQueries({ queryKey: KEY });
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };

  return (
    <div className="card">
      <h2>New user</h2>
      <form className="row" onSubmit={submit}>
        <label>
          Email
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </label>
        <label>
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} required />
        </label>
        <label>
          Temporary password
          <input value={password} minLength={MIN_PASSWORD_LENGTH} onChange={(e) => setPassword(e.target.value)} required />
        </label>
        <label className="inline">
          <input type="checkbox" checked={isAdmin} onChange={(e) => setIsAdmin(e.target.checked)} /> Admin
        </label>
        <button disabled={create.isPending}>Create</button>
      </form>
      {create.error && <p className="error">{create.error.message}</p>}
    </div>
  );
}
