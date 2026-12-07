import { type GitConnectionDto, GIT_PROVIDER_LABELS, type GitTokenStatusDto } from '@specforge/shared';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';

// Where to create the token and what scopes it needs: GitLab opens the form with the name and scope prefilled.
export const TOKEN_HELP = {
  gitlab: {
    newTokenUrl: (host: string) => `${host}/-/user_settings/personal_access_tokens?name=Specforge&scopes=api`,
    scopes: (
      <>
        with the <code>api</code> scope (a project access token with the Developer role works too)
      </>
    ),
    placeholder: 'glpat-…',
  },
  github: {
    newTokenUrl: (host: string) => `${host}/settings/tokens/new?description=Specforge&scopes=repo`,
    scopes: (
      <>
        with the <code>repo</code> scope, or a fine-grained token with read and write access to <em>Contents</em>
      </>
    ),
    placeholder: 'ghp_… or github_pat_…',
  },
};

export const gitTokenKey = (spaceId: string) => ['space', spaceId, 'git-token'];

export function useGitToken(spaceId: string) {
  return useQuery({ queryKey: gitTokenKey(spaceId), queryFn: () => api.get<GitTokenStatusDto>(`/spaces/${spaceId}/git-token`) });
}

// Whose token and until when: "@docs-bot · Docs Bot · scopes: api · expires 2027-01-01 · added by Ann".
export function TokenSummary({ c }: { c: GitConnectionDto }) {
  return (
    <div className="profile-name">
      <strong>
        <a href={c.webUrl} target="_blank" rel="noreferrer">
          @{c.username}
        </a>{' '}
        · {c.name}
      </strong>
      <span className="muted">
        {c.tokenName ? `Token “${c.tokenName}”` : 'Token'}
        {c.scopes && ` · scopes: ${c.scopes.join(', ') || 'none'}`}
        {` · ${c.expiresAt ? `expires ${c.expiresAt}` : 'no expiry date'}`}
        {c.addedBy && ` · added by ${c.addedBy}`}
      </span>
    </div>
  );
}

// Token in the Edit form: empty keeps the current one. When the host or address changes, the server deletes the old token.
export function GitTokenField(props: {
  provider: 'gitlab' | 'github';
  hostUrl: string;
  current: GitConnectionDto | null;
  hostChanged: boolean;
  value: string;
  onChange: (token: string) => void;
  remove: boolean;
  onRemoveChange: (remove: boolean) => void;
}) {
  const { provider, hostUrl, hostChanged, value, onChange, remove, onRemoveChange } = props;
  const help = TOKEN_HELP[provider];
  // The old host's token goes away after saving, so don't show it as current.
  const current = hostChanged ? null : props.current;

  return (
    <div className="field-group">
      <span>{GIT_PROVIDER_LABELS[provider]} access token</span>
      {current && (
        <div className="git-account">
          <TokenSummary c={current} />
          <label className="inline">
            <input type="checkbox" checked={remove} onChange={(e) => onRemoveChange(e.target.checked)} /> Remove
          </label>
        </div>
      )}
      <input
        type="password"
        className="mono"
        autoComplete="off"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={current ? 'Leave empty to keep the current token' : help.placeholder}
        disabled={remove}
      />
      <span className="hint">
        Sync reads and writes the repository on <code>{hostUrl}</code> with this token; commits are authored by whoever presses Sync. Use a bot or
        service account.{' '}
        <a href={help.newTokenUrl(hostUrl)} target="_blank" rel="noreferrer">
          Create a token
        </a>{' '}
        {help.scopes}.{hostChanged && props.current && ' The current token is for another host and will be removed.'}
      </span>
    </div>
  );
}
