import {
  DEFAULT_GIT_HOSTS,
  GIT_PROVIDER_LABELS,
  type GitProvider,
  type SpaceDto,
  type SyncResultDto,
  type SyncStatusDto,
} from '@specforge/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, type ReactNode, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { api } from '../api';
import { useMe } from '../auth';
import { GitIntegrationFields, integrationBody, integrationOf } from '../components/GitIntegrationFields';
import { GitTokenCard, GitTokenField, gitTokenKey, useGitToken } from '../components/GitTokenCard';
import { formatRelative } from '../format';
import { ProjectTemplates } from '../components/ProjectTemplates';
import { featuresKey, useSpace } from '../space';

const TABS = ['info', 'git', 'templates'] as const;
const TAB_LABELS = { info: 'Info', git: 'Git', templates: 'Templates' } as const;

// Настройки проекта: вкладки Info (название и репозиторий), Git (токен и синхронизация) и Templates.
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
        <h1>Edit project</h1>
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
        <>
          <GitTokenCard space={s} />
          <GitSync space={s} />
        </>
      ) : tab === 'templates' ? (
        <ProjectTemplates spaceId={s.slug} />
      ) : (
        <ProjectForm space={s} onDone={back} />
      )}
    </main>
  );
}

// Как называется поле с репозиторием у каждого хостинга.
export const REPO_LABELS: Record<GitProvider, string> = { gitlab: 'GitLab project ID', github: 'GitHub repository', local: 'Folder on the server' };

const MISSING_REPO: Record<GitProvider, string> = { gitlab: 'GitLab project ID', github: 'GitHub repository', local: 'server folder' };

export const repoValue = (s: SpaceDto) =>
  s.gitProvider === 'gitlab' ? s.gitlabProjectId?.toString() : s.gitProvider === 'github' ? s.githubRepo : s.localRepoPath;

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
  const hostUrl = provider === 'local' ? '' : integration.gitHostUrl.trim().replace(/\/+$/, '') || DEFAULT_GIT_HOSTS[provider];
  // Тот же хостинг и адрес — прежний токен остаётся.
  const hostChanged = provider !== space.gitProvider || (provider !== 'local' && hostUrl !== space.gitHostUrl);
  const [defaultBranch, setDefaultBranch] = useState(space.defaultBranch);

  const save = useMutation({
    // Сначала настройки проекта: токен проверяется уже на новом хостинге.
    mutationFn: async () => {
      const updated = await api.patch<SpaceDto>(`/spaces/${space.slug}`, {
        name,
        gitUrl: gitUrl || null,
        ...integrationBody(integration, isAdmin),
        defaultBranch,
      });
      queryClient.setQueryData(['space', space.slug], updated);
      if (provider !== 'local' && token.trim()) await api.put(`/spaces/${space.slug}/git-token`, { token });
      else if (removeToken && !hostChanged) await api.delete(`/spaces/${space.slug}/git-token`);
      return updated;
    },
    // Настройки могли сохраниться, даже если токен не принят: обновляем всё, что от них зависит.
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['space', space.slug] });
      queryClient.invalidateQueries({ queryKey: ['spaces'] });
      // Смена хостинга удаляет токен и сбрасывает точку синхронизации.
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
    <div className="card">
      <h2>Project</h2>
      <p className="muted">
        Slug: <code>{space.slug}</code> (can’t be changed)
      </p>
      <form className="stack" onSubmit={submit}>
        <label>
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} required />
        </label>
        <label>
          Docs repository Git URL
          <input value={gitUrl} onChange={(e) => setGitUrl(e.target.value)} />
        </label>
        <GitIntegrationFields value={integration} onChange={setIntegration} isAdmin={isAdmin} editing />
        {provider !== 'local' && tokenStatus?.available && (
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

// Поля состояния синхронизации: последняя синхронизация, новое в git, что уйдёт в git.
export function syncFields(st: SyncStatusDto): { label: string; value: ReactNode }[] {
  return [
    {
      label: 'Last sync',
      value: st.lastSyncedSha ? (
        <>
          <code>{st.lastSyncedSha.slice(0, 8)}</code> <span className="muted">· {formatRelative(st.lastSyncedAt!)}</span>
        </>
      ) : (
        <span className="muted">never</span>
      ),
    },
    {
      label: 'New in git',
      value: st.incomingError ? (
        <span className="error">{st.incomingError}</span>
      ) : st.incomingCommits === null ? (
        <span className="muted">{st.connected && !st.lastSyncedSha ? 'everything (first sync)' : 'unknown'}</span>
      ) : st.incomingCommits ? (
        `${st.incomingCommits} commit${st.incomingCommits === 1 ? '' : 's'}`
      ) : (
        <span className="muted">up to date</span>
      ),
    },
    {
      label: 'To push',
      value: st.pendingChanges ? (
        `${st.pendingChanges} document${st.pendingChanges === 1 ? '' : 's'} changed in main`
      ) : (
        <span className="muted">none</span>
      ),
    },
  ];
}

// Синхронизация проекта: новые коммиты ветки по умолчанию → main, затем правки main → один коммит в ветку.
// slug undefined — проект ещё грузится.
export function useProjectSync(slug: string | undefined) {
  const queryClient = useQueryClient();
  const key = ['space', slug, 'sync'];
  const status = useQuery({ queryKey: key, queryFn: () => api.get<SyncStatusDto>(`/spaces/${slug}/sync`), enabled: Boolean(slug) });
  const sync = useMutation({
    mutationFn: () => api.post<SyncResultDto>(`/spaces/${slug}/sync`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: key });
      // Импорт меняет дерево и документы main, а ветки без фичи становятся новыми фичами.
      queryClient.invalidateQueries({ queryKey: ['space', slug, 'main'] });
      queryClient.invalidateQueries({ queryKey: featuresKey(slug!) });
    },
  });
  // Кнопка Sync имеет смысл, только когда репозиторий указан и к нему есть доступ.
  const canSync = Boolean(status.data?.configured && status.data.connected);
  return { status, sync, canSync };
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

function GitSync({ space }: { space: SpaceDto }) {
  const { status, sync, canSync } = useProjectSync(space.slug);
  const st = status.data;
  const result = sync.data;
  return (
    <div className="card">
      <header className="card-header">
        <h2>Git sync</h2>
        {canSync && (
          <button className="secondary small" onClick={() => sync.mutate()} disabled={sync.isPending}>
            {sync.isPending ? 'Syncing…' : 'Sync'}
          </button>
        )}
      </header>
      {status.error && <p className="error">{status.error.message}</p>}
      {st && !st.configured && (
        <p className="muted">Set the {MISSING_REPO[st.provider]} in the project settings to sync with the docs repository.</p>
      )}
      {st?.configured && !st.connected && st.provider !== 'local' && (
        <p className="muted">Add a {GIT_PROVIDER_LABELS[st.provider]} access token with Edit to sync with the docs repository.</p>
      )}
      {st?.configured && !st.connected && st.provider === 'local' && (
        <p className="muted">Local git folders aren’t enabled on this server. Ask an administrator to set GIT_LOCAL_ROOT.</p>
      )}
      {st?.configured && (
        <table>
          <tbody>
            <tr>
              <th>Branch</th>
              <td>
                <code>{st.branch}</code>
              </td>
            </tr>
            {syncFields(st).map((f) => (
              <tr key={f.label}>
                <th>{f.label}</th>
                <td>{f.value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {sync.error && <p className="error">{sync.error.message}</p>}
      {result && <SyncResult result={result} />}
    </div>
  );
}
