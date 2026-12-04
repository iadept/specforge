import { type ChangesetDto, type ChangesetStatus, GIT_PROVIDER_LABELS, type SpaceDto, type SyncStatusDto } from '@specforge/shared';
import { useQuery } from '@tanstack/react-query';
import { Fragment, type FormEvent, type MouseEvent, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api } from '../api';
import { Avatar, StatusPill } from '../components/Badges';
import { BranchIcon, PlusIcon, SyncIcon } from '../components/Icons';
import { count, formatRelative } from '../format';
import { REPO_LABELS, repoValue, SyncResult, syncFields, useProjectSync } from './ProjectEdit';
import { uiBase, useCreateFeature, useFeatures, useSpace } from '../space';

type Tab = 'draft' | 'active' | 'completed';

// Вкладки по стадиям фичи.
const TABS: { tab: Tab; label: string; statuses: readonly ChangesetStatus[] }[] = [
  { tab: 'draft', label: 'Draft', statuses: ['draft'] },
  { tab: 'active', label: 'In progress', statuses: ['in_progress'] },
  { tab: 'completed', label: 'Done', statuses: ['done'] },
];

const EMPTY: Record<Tab, string> = {
  draft: 'No drafts. Create a feature to start a draft on top of main.',
  active: 'No features in progress.',
  completed: 'No done features yet.',
};

// Список фич проекта (Figma: Features · list).
export function FeaturesPage() {
  const spaceId = useParams<{ id: string }>().id!;
  const features = useFeatures(spaceId);
  const space = useSpace(spaceId);
  const [picked, setPicked] = useState<Tab | null>(null);
  const [creating, setCreating] = useState(false);
  const { sync, canSync } = useProjectSync(space.data?.slug);

  const [query, setQuery] = useState('');

  // Поиск по названию действует на все вкладки, счётчики на них тоже учитывают его.
  const needle = query.trim().toLowerCase();
  const all = (features.data ?? []).filter((f) => f.title.toLowerCase().includes(needle));
  const inTab = (t: Tab) => all.filter((f) => TABS.find((x) => x.tab === t)!.statuses.includes(f.status));
  // Пока вкладку не выбрали руками, открыта первая из тех, где есть фичи.
  const tab = picked ?? TABS.find((x) => (features.data ?? []).some((f) => x.statuses.includes(f.status)))?.tab ?? 'draft';
  const shown = inTab(tab);

  return (
    <main className="features">
      <header className="features-header">
        <div className="features-title">
          <h1>{space.data?.name ?? '…'}</h1>
        </div>
        <button onClick={() => setCreating(true)}>
          <PlusIcon />
          New feature
        </button>
        <Link to={`/spaces/${spaceId}`} className="button secondary">
          <BranchIcon />
          Show {space.data?.defaultBranch ?? 'main'}
        </Link>
        {canSync && (
          <button className="secondary" onClick={() => sync.mutate()} disabled={sync.isPending}>
            <SyncIcon />
            {sync.isPending ? 'Syncing…' : 'Sync'}
          </button>
        )}
        <Link to={`/spaces/${spaceId}/edit`} className="button secondary">
          Edit project
        </Link>
      </header>
      {sync.error && <p className="error">{sync.error.message}</p>}
      {sync.data && <SyncResult result={sync.data} />}

      <div className="project-view">
        <section className="project-features">
      <header className="features-header">
        <div className="features-title">
          <h2>Features</h2>
        </div>
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search features…"
          aria-label="Search features"
        />
      </header>

      <nav className="nav-tabs" aria-label="Feature status">
        {TABS.map(({ tab: t, label }) => (
          <button key={t} className={`nav-tab ${tab === t ? 'active' : ''}`} aria-pressed={tab === t} onClick={() => setPicked(t)}>
            {label}
            {features.data && <span className="count">{inTab(t).length}</span>}
          </button>
        ))}
      </nav>

      {features.isPending && <p className="muted">Loading…</p>}
      {features.error && <p className="error">{features.error.message}</p>}
      {features.data && !shown.length && <p className="muted">{needle ? 'No features match the search.' : EMPTY[tab]}</p>}

      {shown.length > 0 && (
        <div className="table-card">
          <table className="features-table">
            <thead>
              <tr>
                <th className="col-feature">Feature</th>
                <th className="col-status">Status</th>
                <th className="col-branch">Branch</th>
                <th className="col-changes">Changes</th>
                <th className="col-sync">Sync</th>
                <th className="col-author">Author</th>
                <th className="col-created">Created</th>
                <th className="col-updated">Updated</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((f) => (
                <FeatureRow key={f.id} spaceId={spaceId} feature={f} />
              ))}
            </tbody>
          </table>
        </div>
      )}
        </section>
        {space.data && <Overview space={space.data} />}
      </div>

      {creating && <NewFeatureDialog spaceId={spaceId} onClose={() => setCreating(false)} />}
    </main>
  );
}

// Сводка по проекту: репозиторий и состояние синхронизации с git. Две группы полей в узкой колонке.
function Overview({ space: s }: { space: SpaceDto }) {
  const status = useQuery({ queryKey: ['space', s.slug, 'sync'], queryFn: () => api.get<SyncStatusDto>(`/spaces/${s.slug}/sync`) });
  const repo = repoValue(s);
  return (
    <aside className="project-overview" aria-label="Overview">
      <h2>Overview</h2>
      <dl className="field-block">
        <dt>Slug</dt>
        <dd>
          <code>{s.slug}</code>
        </dd>
        <dt>Git URL</dt>
        <dd>{s.gitUrl ? <code>{s.gitUrl}</code> : <span className="muted">not set</span>}</dd>
        <dt>Git integration</dt>
        <dd>
          {GIT_PROVIDER_LABELS[s.gitProvider]}
          <br />
          <span className="muted">{REPO_LABELS[s.gitProvider]}: </span>
          {repo ? <code>{repo}</code> : <span className="muted">not set</span>}
          <br />
          <span className="muted">Branch: </span>
          <code>{s.defaultBranch}</code>
        </dd>
      </dl>
      {status.data?.configured && (
        <dl className="field-block">
          {syncFields(status.data).map((f) => (
            <Fragment key={f.label}>
              <dt>{f.label}</dt>
              <dd>{f.value}</dd>
            </Fragment>
          ))}
        </dl>
      )}
    </aside>
  );
}

// Строка целиком открывает фичу. Название остаётся ссылкой: для клавиатуры и открытия в новой вкладке.
function FeatureRow({ spaceId, feature: f }: { spaceId: string; feature: ChangesetDto }) {
  const navigate = useNavigate();
  const to = uiBase({ spaceId, featureId: f.id });
  const open = (e: MouseEvent<HTMLTableRowElement>) => {
    // Клик по самой ссылке она обработает сама; выделение текста — не переход.
    if ((e.target as HTMLElement).closest('a') || window.getSelection()?.toString()) return;
    if (e.metaKey || e.ctrlKey) window.open(to, '_blank');
    else navigate(to);
  };
  return (
    <tr className="clickable-row" onClick={open}>
      <td>
        <Link to={to} className="feature-name">
          {f.title}
        </Link>
      </td>
      <td>
        <StatusPill status={f.status} />
      </td>
      <td>
        {f.gitBranch ? (
          <span className="cell-with-icon">
            <BranchIcon />
            <code>{f.gitBranch}</code>
          </span>
        ) : (
          <span className="muted">Created on hand-off</span>
        )}
      </td>
      <td className="muted">{f.changeCount ? count(f.changeCount, 'document') : 'No changes'}</td>
      <td className="muted">{f.gitBranch ? '' : 'Only in the database'}</td>
      <td>
        {f.authorName ? (
          <span className="cell-with-icon">
            <Avatar name={f.authorName} />
            {f.authorName}
          </span>
        ) : (
          <span className="muted">—</span>
        )}
      </td>
      <td className="muted col-created" title={new Date(f.createdAt).toLocaleString('en-US')}>
        {formatRelative(f.createdAt)}
      </td>
      <td className="muted col-updated" title={new Date(f.updatedAt).toLocaleString('en-US')}>
        {formatRelative(f.updatedAt)}
      </td>
    </tr>
  );
}

function NewFeatureDialog({ spaceId, onClose }: { spaceId: string; onClose: () => void }) {
  const [title, setTitle] = useState('');
  const create = useCreateFeature(spaceId);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate(title);
  };

  return (
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <form
        className="dialog stack"
        role="dialog"
        aria-label="New feature"
        onSubmit={submit}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.key === 'Escape' && onClose()}
      >
        <h2>New feature</h2>
        <label className="field">
          Title
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Partial refunds" required autoFocus />
          <span className="hint">The draft starts from the current state of main. Changes in it don’t affect main.</span>
        </label>
        {create.error && <p className="error">{create.error.message}</p>}
        <div className="actions end">
          <button type="button" className="secondary" onClick={onClose}>
            Cancel
          </button>
          <button disabled={create.isPending || !title.trim()}>Create feature</button>
        </div>
      </form>
    </div>
  );
}
