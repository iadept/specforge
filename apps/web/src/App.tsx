import type { MeDto } from '@specforge/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, Navigate, Outlet, Route, Routes, useLocation, useMatch, useNavigate } from 'react-router';
import { api } from './api';
import { ME_KEY, useMe } from './auth';
import { AdminBadge } from './components/Badges';
import { BranchIcon } from './components/Icons';
import { LogoMark } from './components/Logo';
import { useMenu } from './components/Menu';
import { AdminUsersPage } from './pages/AdminUsers';
import { ChangePasswordPage } from './pages/ChangePassword';
import { DocEditPage } from './pages/DocEdit';
import { DocHistoryPage } from './pages/DocHistory';
import { DocViewPage } from './pages/DocView';
import { FeaturePage } from './pages/Feature';
import { FeaturesPage } from './pages/Features';
import { LoginPage } from './pages/Login';
import { ProfilePage } from './pages/Profile';
import { ProjectEditPage } from './pages/ProjectEdit';
import { SpaceLayout } from './pages/SpaceLayout';
import { SpacesPage } from './pages/Spaces';
import { TemplatesPage } from './pages/Templates';
import { uiBase, useFeature, useSpace } from './space';

// Document pages are the same in main and in a feature draft.
const docPages = (
  <>
    <Route path="docs/:nodeId" element={<DocViewPage />} />
    <Route path="docs/:nodeId/edit" element={<DocEditPage />} />
    <Route path="docs/:nodeId/history" element={<DocHistoryPage />} />
  </>
);

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route element={<Layout />}>
        <Route path="/spaces/:id/edit" element={<ProjectEditPage />} />
        <Route path="/spaces/:id" element={<SpaceLayout />}>
          {/* The project view is the feature list: the file tree block is part of its layout. */}
          <Route index element={<Navigate to="features" replace />} />
          <Route path="features" element={<FeaturesPage />} />
          <Route path="settings" element={<Navigate to="../edit" relative="path" replace />} />
          {docPages}
          <Route path="features/:featureId">
            <Route index element={<FeaturePage />} />
            {docPages}
          </Route>
        </Route>
        <Route index element={<SpacesPage />} />
        <Route element={<Page />}>
          <Route path="/admin/users" element={<AdminUsersPage />} />
          <Route path="/profile" element={<ProfilePage />} />
          <Route path="/templates" element={<TemplatesPage />} />
          <Route path="/change-password" element={<ChangePasswordPage />} />
          <Route path="*" element={<p>Page not found</p>} />
        </Route>
      </Route>
    </Routes>
  );
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function SlugRedirect({ spaceId }: { spaceId: string }) {
  const space = useSpace(spaceId);
  const location = useLocation();
  if (space.error) return <p className="page error">{space.error.message}</p>;
  if (!space.data) return <p className="page">Loading…</p>;
  const to = location.pathname.replace(`/spaces/${spaceId}`, `/spaces/${space.data.slug}`) + location.search;
  return <Navigate to={to} replace />;
}

const PAGE_TITLES: Record<string, string> = {
  '/admin/users': 'Users',
  '/profile': 'Profile',
  '/templates': 'Templates',
  '/change-password': 'Change password',
};

function Layout() {
  const me = useMe();
  const location = useLocation();
  const spaceId = useMatch('/spaces/:id/*')?.params.id;
  const featureId = useMatch('/spaces/:id/features/:featureId/*')?.params.featureId;
  // The project's own pages (feature list and settings): only the project in the breadcrumbs.
  const onFeatures = Boolean(useMatch('/spaces/:id/features'));
  const onProjectEdit = Boolean(useMatch('/spaces/:id/edit'));

  if (me.isPending) return <p className="page">Loading…</p>;
  if (me.isError) return <p className="page error">{me.error.message}</p>;
  if (!me.data) return <Navigate to="/login" replace />;
  // An admin logged in as a user doesn't change that user's password.
  if (me.data.user.mustChangePassword && !me.data.impersonator && location.pathname !== '/change-password') {
    return <Navigate to="/change-password" replace />;
  }
  // Old links with the project id lead to the same address with the slug: cache and links work only with the slug.
  if (spaceId && UUID.test(spaceId)) return <SlugRedirect spaceId={spaceId} />;

  return (
    <>
      {me.data.impersonator && <ImpersonationBanner />}
      <header className="topbar">
        <Link to="/" className="brand" aria-label="All projects">
          <LogoMark height={24} />
          <span className="brand-name">Specforge</span>
        </Link>
        {(spaceId || PAGE_TITLES[location.pathname]) && <span className="topbar-divider" />}
        <Breadcrumbs spaceId={spaceId} featureId={featureId} onFeatures={onFeatures} onProjectEdit={onProjectEdit} />
        <span className="spacer" />
        {!spaceId && me.data.user.isAdmin && <AdminBadge />}
        <UserMenu />
      </header>
      <Outlet />
    </>
  );
}

// Regular pages are a centered column; the project list and the project workspace set their own layout.
function Page() {
  return (
    <main className="page">
      <Outlet />
    </main>
  );
}

// Breadcrumbs in the top bar: project / feature (or the main branch). No "Projects": the logo leads to the project list.
function Breadcrumbs({
  spaceId,
  featureId,
  onFeatures,
  onProjectEdit,
}: {
  spaceId?: string;
  featureId?: string;
  onFeatures: boolean;
  onProjectEdit: boolean;
}) {
  const location = useLocation();
  if (!spaceId) {
    const title = PAGE_TITLES[location.pathname] ?? '';
    return (
      <nav className="topnav" aria-label="Breadcrumb">
        {title && (
          <span className="topnav-item current" aria-current="page">
            {title}
          </span>
        )}
      </nav>
    );
  }
  return (
    <nav className="topnav" aria-label="Breadcrumb">
      <ProjectCrumb spaceId={spaceId} current={onFeatures} />
      {!onFeatures && !onProjectEdit && (
        <>
          <span className="topnav-sep">/</span>
          <FeatureCrumb spaceId={spaceId} featureId={featureId} />
        </>
      )}
    </nav>
  );
}

// Project crumb: on the project's own page it's the current page, otherwise a link to it.
function ProjectCrumb({ spaceId, current }: { spaceId: string; current: boolean }) {
  const space = useSpace(spaceId);
  const name = space.data?.name ?? '…';
  if (current) {
    return (
      <span className="topnav-item current" aria-current="page">
        {name}
      </span>
    );
  }
  return (
    <Link to={`/spaces/${spaceId}/features`} className="topnav-item">
      {name}
    </Link>
  );
}

// Third crumb: the open feature's name, or outside a feature, the project's main branch. No status or switchers.
function FeatureCrumb({ spaceId, featureId }: { spaceId: string; featureId?: string }) {
  const space = useSpace(spaceId);
  const feature = useFeature(spaceId, featureId);
  if (featureId) {
    return (
      <Link to={uiBase({ spaceId, featureId })} className="topnav-item current" aria-current="page">
        {feature.data?.title ?? '…'}
      </Link>
    );
  }
  return (
    <Link to={uiBase({ spaceId })} className="topnav-item current topnav-branch" aria-current="page">
      <BranchIcon />
      <code>{space.data?.defaultBranch ?? 'main'}</code>
    </Link>
  );
}

function UserMenu() {
  const me = useMe();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const menu = useMenu();
  const user = me.data!.user;

  const go = (to: string) => {
    menu.setOpen(false);
    navigate(to);
  };
  const logout = async () => {
    await api.post('/auth/logout');
    queryClient.clear();
    navigate('/login');
  };

  return (
    <div className="dropdown" ref={menu.root}>
      <button className="avatar-button" onClick={() => menu.setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={menu.open} aria-label="Account">
        {/* Settings: an icon with the first letter of the user's name. */}
        <span className="avatar avatar-28" title={user.name}>
          {user.name.trim().charAt(0).toUpperCase()}
        </span>
      </button>
      {menu.open && (
        <div className="menu menu-right" role="menu">
          <div className="menu-head">
            <strong>{user.name}</strong>
            <span className="muted">{user.email}</span>
          </div>
          <div className="menu-sep" />
          {user.isAdmin && (
            <button role="menuitem" className="menu-item" onClick={() => go('/admin/users')}>
              Users
            </button>
          )}
          <button role="menuitem" className="menu-item" onClick={() => go('/profile')}>
            Profile
          </button>
          <div className="menu-sep" />
          <button role="menuitem" className="menu-item" onClick={logout}>
            Log out
          </button>
        </div>
      )}
    </div>
  );
}

// "Log in as": the admin sees the system as the user does; the button returns to their own account.
function ImpersonationBanner() {
  const me = useMe().data!;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [error, setError] = useState('');
  const back = async () => {
    try {
      const admin = await api.post<MeDto>('/auth/stop-impersonating');
      // Everything cached was seen by the user, not the admin.
      queryClient.clear();
      queryClient.setQueryData(ME_KEY, admin);
      navigate('/admin/users');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };
  return (
    <div className="impersonation-banner" role="status">
      <span>
        You’re logged in as <strong>{me.user.name}</strong> ({me.user.email}). Changes you make are recorded as theirs.
      </span>
      {error && <span className="error">{error}</span>}
      <button className="small" onClick={back}>
        Back to {me.impersonator!.name}
      </button>
    </div>
  );
}
