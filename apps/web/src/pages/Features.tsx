import { type ChangesetDto, type ChangesetStatus } from '@specforge/shared';
import { type FormEvent, type MouseEvent, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { Avatar, StatusPill } from '../components/Badges';
import { PlusIcon, SyncIcon } from '../components/Icons';
import { formatRelative } from '../format';
import { SyncResult, useProjectSync } from './ProjectEdit';
import { uiBase, useCreateFeature, useFeatures, useSpace } from '../space';

type Tab = 'draft' | 'active' | 'completed';

// Tabs by feature stage.
const TABS: { tab: Tab; label: string; statuses: readonly ChangesetStatus[] }[] = [
  { tab: 'draft', label: 'Draft', statuses: ['draft'] },
  { tab: 'active', label: 'In progress', statuses: ['in_progress'] },
  { tab: 'completed', label: 'Done', statuses: ['done'] },
];

const PAGE_SIZE = 20;

const EMPTY: Record<Tab, string> = {
  draft: 'No drafts. Create a feature to start a draft on top of main.',
  active: 'No features in progress.',
  completed: 'No done features yet.',
};

// Project feature list (Figma: Features · list).
export function FeaturesPage() {
  const spaceId = useParams<{ id: string }>().id!;
  const features = useFeatures(spaceId);
  const space = useSpace(spaceId);
  const [picked, setPicked] = useState<Tab | null>(null);
  const [creating, setCreating] = useState(false);
  const { sync, syncing, result, error, gitState } = useProjectSync(space.data?.slug);

  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);

  // Name search applies to all tabs, and their counters take it into account too.
  const needle = query.trim().toLowerCase();
  const all = (features.data ?? []).filter((f) => f.title.toLowerCase().includes(needle));
  const inTab = (t: Tab) => all.filter((f) => TABS.find((x) => x.tab === t)!.statuses.includes(f.status));
  // Until a tab is picked by hand, the first one with features is open.
  const tab = picked ?? TABS.find((x) => (features.data ?? []).some((f) => x.statuses.includes(f.status)))?.tab ?? 'draft';
  const filtered = inTab(tab);
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  // Clamp: the list can shrink under the current page (search, sync, status change).
  const current = Math.min(page, pages - 1);
  const shown = filtered.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE);

  return (
    <section className="features">
      {/* No title here: the project name lives in the top bar breadcrumbs. */}
      {/* No title bar: the project name lives in the top bar breadcrumbs. */}
      <header className="features-header">
        <div className="features-title">
          <h2>Features</h2>
        </div>
        <input
          type="search"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setPage(0);
          }}
          placeholder="Search features…"
          aria-label="Search features"
        />
        <button onClick={() => setCreating(true)}>
          <PlusIcon />
          New feature
        </button>
        {(gitState || syncing) && (
          <button className="secondary" onClick={() => sync.mutate()} disabled={syncing}>
            <SyncIcon />
            {syncing ? 'Syncing…' : 'Sync'}
            {gitState && <span className="muted">{gitState}</span>}
          </button>
        )}
        <Link to={`/spaces/${spaceId}/edit`} className="button secondary">
          Edit project
        </Link>
      </header>
      {error && <p className="error">{error}</p>}
      {result && <SyncResult result={result} />}

      <section className="project-features">
      <nav className="nav-tabs" aria-label="Feature status">
        {TABS.map(({ tab: t, label }) => (
          <button key={t} className={`nav-tab ${tab === t ? 'active' : ''}`} aria-pressed={tab === t} onClick={() => {
              setPicked(t);
              setPage(0);
            }}>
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
                <th className="col-feature">Name</th>
                <th className="col-status">Status</th>
                <th className="col-author">Author</th>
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
      {pages > 1 && (
        <nav className="pager" aria-label="Pages">
          <button className="secondary" onClick={() => setPage(current - 1)} disabled={current === 0}>
            Previous
          </button>
          <span className="muted">
            {current * PAGE_SIZE + 1}–{current * PAGE_SIZE + shown.length} of {filtered.length}
          </span>
          <button className="secondary" onClick={() => setPage(current + 1)} disabled={current >= pages - 1}>
            Next
          </button>
        </nav>
      )}
      </section>

      {creating && <NewFeatureDialog spaceId={spaceId} onClose={() => setCreating(false)} />}
    </section>
  );
}

// The whole row opens the feature. The name stays a link: for the keyboard and opening in a new tab.
function FeatureRow({ spaceId, feature: f }: { spaceId: string; feature: ChangesetDto }) {
  const navigate = useNavigate();
  const to = uiBase({ spaceId, featureId: f.id });
  const open = (e: MouseEvent<HTMLTableRowElement>) => {
    // A click on the link itself is handled by the link; selecting text is not navigation.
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
        {f.authorName ? (
          <span className="cell-with-icon">
            <Avatar name={f.authorName} />
            {f.authorName}
          </span>
        ) : (
          <span className="muted">—</span>
        )}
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
