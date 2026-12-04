import { useMe } from '../auth';
import { AdminBadge, Avatar } from '../components/Badges';
import { setTheme, type Theme, THEMES, useTheme } from '../theme';
import { ChangePasswordForm } from './ChangePassword';

const THEME_LABELS: Record<Theme, string> = { system: 'System', light: 'Light', dark: 'Dark' };

export function ProfilePage() {
  const user = useMe().data!.user;
  const theme = useTheme();

  return (
    <div className="profile">
      <h1>Profile</h1>

      <section className="card profile-account">
        <Avatar name={user.name} />
        <div className="profile-name">
          <strong>{user.name}</strong>
          <span className="muted">{user.email}</span>
        </div>
        {user.isAdmin && <AdminBadge />}
      </section>

      <section className="card">
        <h2>Appearance</h2>
        <p className="muted">The theme is saved in this browser. System follows your OS setting.</p>
        <div className="tabs" role="radiogroup" aria-label="Theme">
          {THEMES.map((t) => (
            <button key={t} role="radio" aria-checked={theme === t} className={`tab ${theme === t ? 'active' : ''}`} onClick={() => setTheme(t)}>
              {THEME_LABELS[t]}
            </button>
          ))}
        </div>
      </section>

      <section className="card">
        <h2>Password</h2>
        <ChangePasswordForm />
      </section>
    </div>
  );
}
