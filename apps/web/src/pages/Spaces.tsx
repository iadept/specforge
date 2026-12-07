import { type SpaceCardDto, type SpaceDto } from '@specforge/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api } from '../api';
import { useMe } from '../auth';
import { EMPTY_INTEGRATION, GitIntegrationFields, integrationBody } from '../components/GitIntegrationFields';
import { BranchIcon, PlusIcon } from '../components/Icons';
import { formatRelative } from '../format';

export function SpacesPage() {
  const spaces = useQuery({ queryKey: ['spaces'], queryFn: () => api.get<SpaceCardDto[]>('/spaces') });
  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState(false);

  // No roles: everyone sees all projects.
  const all = spaces.data ?? [];
  const q = query.trim().toLowerCase();
  const shown = all.filter((s) => !q || s.name.toLowerCase().includes(q) || s.slug.includes(q));

  return (
    <main className="projects">
      <header className="projects-header">
        <div className="projects-title">
          <h1>Projects</h1>
        </div>
        <label className="field projects-search">
          <input
            className="mono"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Name or slug"
            type="search"
            aria-label="Search projects"
          />
        </label>
        <button onClick={() => setCreating(true)}>
          <PlusIcon />
          Create project
        </button>
      </header>


      {spaces.isPending && <p className="muted">Loading…</p>}
      {spaces.error && <p className="error">{spaces.error.message}</p>}
      {spaces.data && !all.length && <p className="muted">No projects yet. Create the first one.</p>}
      {spaces.data && all.length > 0 && !shown.length && (
        <p className="muted">{`No projects match “${query.trim()}”.`}</p>
      )}

      <div className="project-grid">
        {shown.map((s) => (
          <ProjectCard key={s.id} space={s} />
        ))}
      </div>

      {creating && <CreateSpaceDialog onClose={() => setCreating(false)} />}
    </main>
  );
}

// Repository address without the scheme: "gitlab.company.com/docs/payments".
const repoLabel = (url: string) => url.replace(/^[a-z+]+:\/\//, '').replace(/^git@([^:]+):/, '$1/').replace(/\.git$/, '');

// What to show about the repository: the Git URL, or without it, the GitHub repository or server folder.
const repoOf = (s: SpaceCardDto) =>
  s.gitUrl ? repoLabel(s.gitUrl) : s.gitProvider === 'github' ? s.githubRepo : s.gitProvider === 'local' ? s.localRepoPath : null;

function ProjectCard({ space: s }: { space: SpaceCardDto }) {
  const repo = repoOf(s);
  return (
    <Link to={`/spaces/${s.slug}/features`} className="project-card">
      <div className="project-card-head">
        <span className="project-tile" aria-hidden="true">
          {s.name.trim().charAt(0).toUpperCase()}
        </span>
        <div className="project-card-name">
          <strong>{s.name}</strong>
          <code>{s.slug}</code>
        </div>
      </div>
      <div className="project-card-row">
        {repo ? (
          <>
            <BranchIcon />
            <code>
              {repo} · {s.defaultBranch}
            </code>
          </>
        ) : (
          <span className="muted">Repository not configured</span>
        )}
      </div>
      <footer className="project-card-footer">
        <span className="spacer" />
        <span className="muted">updated {formatRelative(s.updatedAt)}</span>
      </footer>
    </Link>
  );
}

function CreateSpaceDialog({ onClose }: { onClose: () => void }) {
  const isAdmin = useMe().data?.user.isAdmin ?? false;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [gitUrl, setGitUrl] = useState('');
  const [integration, setIntegration] = useState(EMPTY_INTEGRATION);

  const create = useMutation({
    // Only an admin sets the server folder.
    mutationFn: () => api.post<SpaceDto>('/spaces', { name, slug, gitUrl: gitUrl || null, ...integrationBody(integration, isAdmin) }),
    onSuccess: (created) => {
      queryClient.invalidateQueries({ queryKey: ['spaces'] });
      navigate(`/spaces/${created.slug}/features`);
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };

  return (
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <form
        className="dialog stack"
        role="dialog"
        aria-label="Create project"
        onSubmit={submit}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.key === 'Escape' && onClose()}
      >
        <h2>Create project</h2>
        <label className="field">
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Payment gateway" required autoFocus />
        </label>
        <label className="field">
          Slug
          <input className="mono" value={slug} onChange={(e) => setSlug(e.target.value)} placeholder="payments" required />
          <span className="hint">Lowercase letters, digits and hyphens. Can’t be changed later.</span>
        </label>
        <GitIntegrationFields value={integration} onChange={setIntegration} isAdmin={isAdmin} labelClass="field" />
        <label className="field">
          Docs repository URL
          <input className="mono" value={gitUrl} onChange={(e) => setGitUrl(e.target.value)} placeholder="Optional" />
        </label>
        {create.error && <p className="error">{create.error.message}</p>}
        <div className="actions end">
          <button type="button" className="secondary" onClick={onClose}>
            Cancel
          </button>
          <button disabled={create.isPending}>Create project</button>
        </div>
      </form>
    </div>
  );
}
