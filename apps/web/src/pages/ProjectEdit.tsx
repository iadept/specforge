import { DEFAULT_GIT_HOSTS, isHostedProvider, type SpaceDto, type SyncResultDto, type SyncStatusDto } from '@specforge/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { api } from '../api';
import { useMe } from '../auth';
import { GitIntegrationFields, integrationBody, integrationOf } from '../components/GitIntegrationFields';
import { GitTokenField, gitTokenKey, useGitToken } from '../components/GitTokenCard';
import { ProjectTemplates } from '../components/ProjectTemplates';
import { featuresKey, SYNC_POLL_MS, useSpace } from '../space';

const TABS = ['info', 'git', 'templates'] as const;
const TAB_LABELS = { info: 'Info', git: 'Git settings', templates: 'Templates' } as const;

// Project settings: tabs Info (name, repository, integration and token), Git settings (pushing features to git) and Templates.
export function ProjectEditPage() {
  const { id } = useParams<{ id: string }>();
  const space = useSpace(id!);
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const tabParam = params.get('tab');
  const tab = TABS.find((t) => t === tabParam) ?? 'info';
  const back = () => navigate(`/spaces/${id}/features`);

  if (space.isPending) return <p className="page">Loading…</p>;
  if (space.error) return <p className="page error">{space.error.message}</p>;
  const s = space.data;

  return (
    <main className="panel-page">
      <header className="panel-header">
        <h1>Edit project: {s.name}</h1>
        <span className="spacer" />
      </header>

      <nav className="nav-tabs" aria-label="Project settings">
        {TABS.map((t) => (
          <button
            key={t}
            className={`nav-tab ${tab === t ? 'active' : ''}`}
            aria-pressed={tab === t}
            onClick={() => setParams(t === 'info' ? {} : { tab: t }, { replace: true })}
          >
            {TAB_LABELS[t]}
          </button>
        ))}
      </nav>

      {tab === 'git' ? (
        <FeatureGitSettings space={s} />
      ) : tab === 'templates' ? (
        <ProjectTemplates spaceId={s.slug} />
      ) : (
        <ProjectForm space={s} onDone={back} />
      )}
    </main>
  );
}

function ProjectForm({ space, onDone }: { space: SpaceDto; onDone: () => void }) {
  const queryClient = useQueryClient();
  const isAdmin = useMe().data?.user.isAdmin ?? false;
  const [name, setName] = useState(space.name);
  const [gitUrl, setGitUrl] = useState(space.gitUrl ?? '');
  const [integration, setIntegration] = useState(() => integrationOf(space));
  const tokenStatus = useGitToken(space.slug).data;
  const [token, setToken] = useState('');
  const [removeToken, setRemoveToken] = useState(false);
  const provider = integration.gitProvider;
  const hostUrl = isHostedProvider(provider) ? integration.gitHostUrl.trim().replace(/\/+$/, '') || DEFAULT_GIT_HOSTS[provider] : '';
  // Same host and address: the current token stays.
  const hostChanged = provider !== space.gitProvider || (isHostedProvider(provider) && hostUrl !== space.gitHostUrl);
  const [defaultBranch, setDefaultBranch] = useState(space.defaultBranch);

  const save = useMutation({
    // Project settings first: the token is then checked against the new host.
    mutationFn: async () => {
      const updated = await api.patch<SpaceDto>(`/spaces/${space.slug}`, {
        name,
        gitUrl: gitUrl || null,
        ...integrationBody(integration, isAdmin),
        defaultBranch,
      });
      queryClient.setQueryData(['space', space.slug], updated);
      if (isHostedProvider(provider) && token.trim()) await api.put(`/spaces/${space.slug}/git-token`, { token });
      else if (removeToken && !hostChanged) await api.delete(`/spaces/${space.slug}/git-token`);
      return updated;
    },
    // Settings may have saved even if the token was rejected: refresh everything that depends on them.
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['space', space.slug] });
      queryClient.invalidateQueries({ queryKey: ['spaces'] });
      // Changing the host deletes the token and resets the sync point.
      queryClient.invalidateQueries({ queryKey: gitTokenKey(space.slug) });
      queryClient.invalidateQueries({ queryKey: ['space', space.slug, 'sync'] });
    },
    onSuccess: onDone,
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };

  return (
    <div>
      <form className="stack" onSubmit={submit}>
        <label>
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} required />
        </label>
        <label>
          Docs repository URL
          <input value={gitUrl} onChange={(e) => setGitUrl(e.target.value)} />
        </label>
        <GitIntegrationFields value={integration} onChange={setIntegration} isAdmin={isAdmin} editing />
        {isHostedProvider(provider) && tokenStatus?.available && (
          <GitTokenField
            provider={provider}
            hostUrl={hostUrl}
            current={tokenStatus.connection}
            hostChanged={hostChanged}
            value={token}
            onChange={setToken}
            remove={removeToken}
            onRemoveChange={setRemoveToken}
          />
        )}
        <label>
          Default branch
          <input value={defaultBranch} onChange={(e) => setDefaultBranch(e.target.value)} required />
        </label>
        {save.error && <p className="error">{save.error.message}</p>}
        <div className="actions">
          <button disabled={save.isPending}>Save</button>
          <button type="button" className="secondary" onClick={onDone}>
            Cancel
          </button>
        </div>
      </form>
    </div>
  );
}

// How features go to git: branches, commit messages and pushing right after a change. Saved separately from the project form.
function FeatureGitSettings({ space }: { space: SpaceDto }) {
  if (space.gitProvider === 'none') return <p className="muted">This project has no git integration: its docs live only in Specforge.</p>;
  return <FeatureGitForm space={space} />;
}

function FeatureGitForm({ space }: { space: SpaceDto }) {
  const queryClient = useQueryClient();
  const saved = {
    createBranchOnCreate: space.createBranchOnCreate,
    autoSyncFeatures: space.autoSyncFeatures,
    deleteBranchOnDone: space.deleteBranchOnDone,
    deleteBranchOnDelete: space.deleteBranchOnDelete,
    featureCommitMessage: space.featureCommitMessage,
    featureDoneCommitMessage: space.featureDoneCommitMessage,
  };
  const [form, setForm] = useState(saved);
  const set = <K extends keyof typeof saved>(key: K, value: (typeof saved)[K]) => setForm((f) => ({ ...f, [key]: value }));
  const dirty = (Object.keys(saved) as (keyof typeof saved)[]).some((k) => form[k] !== saved[k]);
  const save = useMutation({
    mutationFn: () => api.patch<SpaceDto>(`/spaces/${space.slug}`, form),
    onSuccess: (updated) => {
      queryClient.setQueryData(['space', space.slug], updated);
      queryClient.invalidateQueries({ queryKey: ['spaces'] });
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  const checkbox = (key: 'createBranchOnCreate' | 'autoSyncFeatures' | 'deleteBranchOnDone' | 'deleteBranchOnDelete', label: string) => (
    <label className="inline">
      <input type="checkbox" checked={form[key]} onChange={(e) => set(key, e.target.checked)} /> {label}
    </label>
  );
  return (
    <form className="stack" onSubmit={submit}>
      {checkbox('createBranchOnCreate', 'Create branch on create feature')}
      {checkbox('autoSyncFeatures', 'Auto sync with git feature on save changes')}
      {checkbox('deleteBranchOnDone', 'Delete branch on done feature')}
      {checkbox('deleteBranchOnDelete', 'Delete branch on delete feature')}
      <label>
        Feature sync commit message
        <input value={form.featureCommitMessage} onChange={(e) => set('featureCommitMessage', e.target.value)} required />
        <span className="hint">
          Commits of feature changes to its branch and of project Sync to <code>{space.defaultBranch}</code>. <code>$name</code> is
          replaced with the feature name, or with the project name for project Sync.
        </span>
      </label>
      <label>
        Feature done commit message
        <input value={form.featureDoneCommitMessage} onChange={(e) => set('featureDoneCommitMessage', e.target.value)} required />
        <span className="hint">
          The commit to <code>{space.defaultBranch}</code> when a feature is done. <code>$name</code> is replaced with the feature name.
        </span>
      </label>
      {save.error && <p className="error">{save.error.message}</p>}
      {save.isSuccess && !dirty && <p className="muted">Saved.</p>}
      <div className="actions">
        <button disabled={save.isPending || !dirty || !form.featureCommitMessage.trim() || !form.featureDoneCommitMessage.trim()}>Save</button>
      </div>
    </form>
  );
}

// Project sync: new commits on the default branch → main, then main changes → one commit to the branch.
// It runs in the background on the server: the status is polled while it runs, and its outcome comes in the status.
// slug undefined: the project is still loading.
export function useProjectSync(slug: string | undefined) {
  const queryClient = useQueryClient();
  const key = ['space', slug, 'sync'];
  const status = useQuery({
    queryKey: key,
    queryFn: () => api.get<SyncStatusDto>(`/spaces/${slug}/sync`),
    enabled: Boolean(slug),
    refetchInterval: (query) => (query.state.data?.syncing ? SYNC_POLL_MS : false),
  });
  const sync = useMutation({
    mutationFn: () => api.post<SyncStatusDto>(`/spaces/${slug}/sync`),
    onSuccess: (started) => queryClient.setQueryData(key, started),
  });
  // Also a sync started by someone else or before a page reload.
  const syncing = sync.isPending || Boolean(status.data?.syncing);
  const wasSyncing = useRef(false);
  useEffect(() => {
    // Import changes main's tree and documents, and branches without a feature become new features.
    if (wasSyncing.current && !syncing) {
      queryClient.invalidateQueries({ queryKey: ['space', slug, 'main'] });
      queryClient.invalidateQueries({ queryKey: featuresKey(slug!) });
    }
    wasSyncing.current = syncing;
  }, [syncing, slug, queryClient]);
  // The outcome is shown only for a sync started on this page.
  const ended = sync.isSuccess && !syncing ? status.data : undefined;
  const result = ended?.lastResult ?? null;
  const error = sync.error?.message ?? ended?.lastError?.message ?? null;
  // The Sync button only makes sense when a repository is set and accessible.
  const canSync = Boolean(status.data?.configured && status.data.connected);
  // Never synced: "not in git"; main changes or new commits: "has changes"; otherwise no button is needed.
  const st = status.data;
  const gitState = !canSync || !st ? null : !st.lastSyncedSha ? 'not in git' : st.pendingChanges || st.incomingCommits ? 'has changes' : null;
  return { status, sync, syncing, result, error, canSync, gitState };
}

export function SyncResult({ result }: { result: SyncResultDto }) {
  return (
    <p className="muted">
      {result.imported.length + result.deleted.length > 0 &&
        `Pulled ${result.imported.length} changed and ${result.deleted.length} deleted file(s). `}
      {result.pushed > 0 && (
        <>
          Pushed {result.pushed} file(s) in{' '}
          {result.commitUrl ? (
            <a href={result.commitUrl} target="_blank" rel="noreferrer">
              <code>{result.commitSha!.slice(0, 8)}</code>
            </a>
          ) : (
            <code>{result.commitSha!.slice(0, 8)}</code>
          )}
          .
        </>
      )}
      {result.imported.length + result.deleted.length + result.pushed === 0 && 'Main already matches git.'}
      {result.newFeatures.length > 0 && ` New features from branches: ${result.newFeatures.join(', ')}.`}
      {result.failedBranches.length > 0 && ` Couldn’t import: ${result.failedBranches.join('; ')}.`}
      {result.conflicts.length > 0 && ` Changed in both places, kept and pushed the main version of: ${result.conflicts.join(', ')}.`}
      {result.skipped.length > 0 && ` Skipped (path taken): ${result.skipped.join(', ')}.`}
    </p>
  );
}
