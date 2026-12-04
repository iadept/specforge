import { DEFAULT_GIT_HOSTS, GIT_PROVIDER_LABELS, GIT_PROVIDERS, type GitProvider, type ServerInfoDto, type SpaceDto } from '@specforge/shared';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';

// Интеграция проекта с git в форме: хостинг и его поля строками, как их ввёл пользователь.
export type GitIntegration = {
  gitProvider: GitProvider;
  // Пусто — адрес по умолчанию (gitlab.com, github.com).
  gitHostUrl: string;
  gitlabProjectId: string;
  githubRepo: string;
  localRepoPath: string;
};

export const EMPTY_INTEGRATION: GitIntegration = { gitProvider: 'gitlab', gitHostUrl: '', gitlabProjectId: '', githubRepo: '', localRepoPath: '' };

export function integrationOf(s: SpaceDto): GitIntegration {
  const customHost = s.gitProvider !== 'local' && s.gitHostUrl !== DEFAULT_GIT_HOSTS[s.gitProvider];
  return {
    gitProvider: s.gitProvider,
    gitHostUrl: customHost ? (s.gitHostUrl ?? '') : '',
    gitlabProjectId: s.gitlabProjectId?.toString() ?? '',
    githubRepo: s.githubRepo ?? '',
    localRepoPath: s.localRepoPath ?? '',
  };
}

// Тело запроса. Папку на сервере меняет только администратор: без права её не присылаем.
export function integrationBody(v: GitIntegration, canSetLocalPath: boolean) {
  return {
    gitProvider: v.gitProvider,
    gitHostUrl: v.gitProvider === 'local' ? null : v.gitHostUrl.trim() || null,
    gitlabProjectId: v.gitlabProjectId ? Number(v.gitlabProjectId) : null,
    githubRepo: v.githubRepo.trim() || null,
    ...(canSetLocalPath ? { localRepoPath: v.localRepoPath.trim() || null } : {}),
  };
}

const PROVIDER_HINTS: Record<GitProvider, string> = {
  gitlab: 'gitlab.com or a self-hosted GitLab, synced with a project access token.',
  github: 'github.com or GitHub Enterprise, synced with a project access token.',
  local: 'A git repository in a folder on this server. No token needed.',
};

export function useServerInfo() {
  return useQuery({ queryKey: ['server-info'], queryFn: () => api.get<ServerInfoDto>('/server-info'), staleTime: Infinity });
}

export function GitIntegrationFields(props: {
  value: GitIntegration;
  onChange: (v: GitIntegration) => void;
  isAdmin: boolean;
  // Предупредить, что смена хостинга удалит токен проекта.
  editing?: boolean;
  // Класс подписей: в диалоге — «field».
  labelClass?: string;
}) {
  const { value: v, onChange, isAdmin, editing, labelClass } = props;
  const info = useServerInfo().data;
  const set = (patch: Partial<GitIntegration>) => onChange({ ...v, ...patch });
  // Локальную папку можно оставить, если она уже выбрана, даже когда на сервере её выключили.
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
              // Адрес одного хостинга другому не подходит.
              onClick={() => p !== v.gitProvider && set({ gitProvider: p, gitHostUrl: '' })}
            >
              {GIT_PROVIDER_LABELS[p]}
            </button>
          ))}
        </div>
        <span className="hint">
          {PROVIDER_HINTS[v.gitProvider]}
          {editing && v.gitProvider !== 'local' && ' Changing the hosting or its address removes the current access token.'}
          {localOff && ' Local folders aren’t enabled on this server.'}
        </span>
      </div>

      {v.gitProvider !== 'local' && (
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
