import { DEFAULT_GIT_HOSTS, GIT_PROVIDER_LABELS, GIT_PROVIDERS, type GitProvider, isHostedProvider, type ServerInfoDto, type SpaceDto } from '@specforge/shared';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';

// The project's git integration in a form: host and its fields as strings, as the user entered them.
export type GitIntegration = {
  gitProvider: GitProvider;
  // Empty means the default address (gitlab.com, github.com).
  gitHostUrl: string;
  gitlabProjectId: string;
  githubRepo: string;
  localRepoPath: string;
};

export const EMPTY_INTEGRATION: GitIntegration = { gitProvider: 'gitlab', gitHostUrl: '', gitlabProjectId: '', githubRepo: '', localRepoPath: '' };

export function integrationOf(s: SpaceDto): GitIntegration {
  const customHost = isHostedProvider(s.gitProvider) && s.gitHostUrl !== DEFAULT_GIT_HOSTS[s.gitProvider];
  return {
    gitProvider: s.gitProvider,
    gitHostUrl: customHost ? (s.gitHostUrl ?? '') : '',
    gitlabProjectId: s.gitlabProjectId?.toString() ?? '',
    githubRepo: s.githubRepo ?? '',
    localRepoPath: s.localRepoPath ?? '',
  };
}

// Request body. Only an admin changes the server folder: without that right we don't send it.
export function integrationBody(v: GitIntegration, canSetLocalPath: boolean) {
  return {
    gitProvider: v.gitProvider,
    gitHostUrl: isHostedProvider(v.gitProvider) ? v.gitHostUrl.trim() || null : null,
    gitlabProjectId: v.gitlabProjectId ? Number(v.gitlabProjectId) : null,
    githubRepo: v.githubRepo.trim() || null,
    ...(canSetLocalPath ? { localRepoPath: v.localRepoPath.trim() || null } : {}),
  };
}

const PROVIDER_HINTS: Record<GitProvider, string> = {
  gitlab: 'gitlab.com or a self-hosted GitLab, synced with a project access token.',
  github: 'github.com or GitHub Enterprise, synced with a project access token.',
  local: 'A git repository in a folder on this server. No token needed.',
  none: 'Docs live only in Specforge: nothing is synced with git.',
};

export function useServerInfo() {
  return useQuery({ queryKey: ['server-info'], queryFn: () => api.get<ServerInfoDto>('/server-info'), staleTime: Infinity });
}

export function GitIntegrationFields(props: {
  value: GitIntegration;
  onChange: (v: GitIntegration) => void;
  isAdmin: boolean;
  // Warn that changing the host will delete the project token.
  editing?: boolean;
  // Label class: "field" in a dialog.
  labelClass?: string;
}) {
  const { value: v, onChange, isAdmin, editing, labelClass } = props;
  const info = useServerInfo().data;
  const set = (patch: Partial<GitIntegration>) => onChange({ ...v, ...patch });
  // A local folder can be kept if already selected, even when the server has disabled it.
  const localOff = info ? !info.localGit && v.gitProvider !== 'local' : false;

  return (
    <>
      <div className={labelClass ? `field-group ${labelClass}` : 'field-group'}>
        <span>Integration</span>
        <div className="tabs" role="radiogroup" aria-label="Integration">
          {GIT_PROVIDERS.map((p) => (
            <button
              key={p}
              type="button"
              role="radio"
              aria-checked={v.gitProvider === p}
              className={`tab ${v.gitProvider === p ? 'active' : ''}`}
              disabled={p === 'local' && localOff}
              title={p === 'local' && localOff ? 'Not enabled on this server (GIT_LOCAL_ROOT)' : undefined}
              // One host's address doesn't fit another.
              onClick={() => p !== v.gitProvider && set({ gitProvider: p, gitHostUrl: '' })}
            >
              {GIT_PROVIDER_LABELS[p]}
            </button>
          ))}
        </div>
        <span className="hint">
          {PROVIDER_HINTS[v.gitProvider]}
          {editing && isHostedProvider(v.gitProvider) && ' Changing the hosting or its address removes the current access token.'}
          {localOff && ' Local folders aren’t enabled on this server.'}
        </span>
      </div>

      {isHostedProvider(v.gitProvider) && (
        <label className={labelClass}>
          {GIT_PROVIDER_LABELS[v.gitProvider]} address
          <input className="mono" value={v.gitHostUrl} onChange={(e) => set({ gitHostUrl: e.target.value })} placeholder={DEFAULT_GIT_HOSTS[v.gitProvider]} />
          <span className="hint">Leave empty for {DEFAULT_GIT_HOSTS[v.gitProvider].replace('https://', '')}.</span>
        </label>
      )}
      {v.gitProvider === 'gitlab' && (
        <label className={labelClass}>
          GitLab project ID
          <input type="number" min={1} value={v.gitlabProjectId} onChange={(e) => set({ gitlabProjectId: e.target.value })} placeholder="Optional, can be set later" />
        </label>
      )}
      {v.gitProvider === 'github' && (
        <label className={labelClass}>
          GitHub repository
          <input className="mono" value={v.githubRepo} onChange={(e) => set({ githubRepo: e.target.value })} placeholder="owner/name" />
        </label>
      )}
      {v.gitProvider === 'local' && (
        <label className={labelClass}>
          Folder on the server
          <input
            className="mono"
            value={v.localRepoPath}
            onChange={(e) => set({ localRepoPath: e.target.value })}
            placeholder="payments-docs"
            disabled={!isAdmin}
          />
          <span className="hint">
            A bare or regular git repository, relative to the server’s <code>GIT_LOCAL_ROOT</code>.
            {!isAdmin && ' Only an administrator can change it.'}
          </span>
        </label>
      )}
    </>
  );
}
