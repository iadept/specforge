import {
  type ChangesetDetailDto,
  type ChangesetDto,
  type MergeBody,
  type MergeConflictDto,
  type MergeResultDto,
  type UpdateChangesetBody,
  type UserSummaryDto,
} from '@specforge/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { api, RequestError } from '../api';
import { StatusPill } from '../components/Badges';
import { FeatureDiff } from '../components/FeatureDiff';
import { FeatureHistory } from '../components/FeatureHistory';
import { AlertIcon, MergeIcon, SyncIcon } from '../components/Icons';
import { Markdown } from '../components/Markdown';
import type { EditorMode, MarkdownEditorHandle } from '../components/MarkdownEditor';
import { TemplatePicker } from '../components/TemplatePicker';
import { formatDate } from '../format';
import { featureKey, featuresKey, isOpenFeature, useDocRef, useFeature, useSpace } from '../space';
import { useProjectSync } from './ProjectEdit';

const MarkdownEditor = lazy(() => import('../components/MarkdownEditor'));

const TABS = ['description', 'info', 'changes', 'history'] as const;
const TAB_LABELS = { description: 'Description', info: 'Info', changes: 'Changes', history: 'History' } as const;

export function FeaturePage() {
  const ref = useDocRef();
  const feature = useFeature(ref.spaceId, ref.featureId);
  const space = useSpace(ref.spaceId);
  // Whether the project has an accessible repository: then Done pushes main to git right away.
  const { canSync } = useProjectSync(ref.spaceId);
  // A project without git integration: Done only merges into main.
  const noGit = space.data?.gitProvider === 'none';
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const tabParam = params.get('tab');
  const tab = TABS.find((t) => t === tabParam) ?? 'description';

  // Any active user can become the feature owner.
  const users = useQuery({ queryKey: ['users'], queryFn: () => api.get<UserSummaryDto[]>('/users') });

  const update = useMutation({
    mutationFn: (body: UpdateChangesetBody) => api.patch<ChangesetDto>(`/spaces/${ref.spaceId}/changesets/${ref.featureId}`, body),
    onSuccess: (data) => {
      queryClient.setQueryData<ChangesetDetailDto>(featureKey(ref.spaceId, ref.featureId!), (old) => old && { ...old, ...data });
      queryClient.invalidateQueries({ queryKey: featuresKey(ref.spaceId) });
    },
  });

  const merge = useMutation({
    mutationFn: (resolutions?: MergeBody['resolutions']) =>
      api.post<MergeResultDto>(`/spaces/${ref.spaceId}/changesets/${ref.featureId}/merge`, { resolutions }),
    onMutate: (): void => rebase.reset(),
    onSuccess: () => {
      // A merge changes both the feature and the main tree.
      queryClient.invalidateQueries({ queryKey: featuresKey(ref.spaceId) });
      queryClient.invalidateQueries({ queryKey: ['space', ref.spaceId, 'main'] });
      queryClient.invalidateQueries({ queryKey: ['space', ref.spaceId, 'sync'] });
    },
  });
  const rebase = useMutation({
    mutationFn: (resolutions?: MergeBody['resolutions']) =>
      api.post<ChangesetDto>(`/spaces/${ref.spaceId}/changesets/${ref.featureId}/rebase`, { resolutions }),
    onMutate: (): void => merge.reset(),
    onSuccess: () => {
      // The feature base, its tree, changes and diff all change.
      queryClient.invalidateQueries({ queryKey: featuresKey(ref.spaceId) });
      queryClient.invalidateQueries({ queryKey: ['space', ref.spaceId, ref.featureId] });
    },
  });
  const conflictsOf = (error: Error | null) =>
    error instanceof RequestError && error.code === 'merge_conflict' ? (error.body as { conflicts: MergeConflictDto[] }).conflicts : null;
  const mergeConflicts = conflictsOf(merge.error);
  const rebaseConflicts = conflictsOf(rebase.error);

  const remove = useMutation({
    mutationFn: () => api.delete(`/spaces/${ref.spaceId}/changesets/${ref.featureId}`),
    onSuccess: () => {
      queryClient.removeQueries({ queryKey: featureKey(ref.spaceId, ref.featureId!) });
      queryClient.invalidateQueries({ queryKey: featuresKey(ref.spaceId) });
      navigate(`/spaces/${ref.spaceId}/features`);
    },
  });

  if (feature.isPending) return <p>Loading…</p>;
  if (feature.error) return <p className="error">{feature.error.message}</p>;
  const f = feature.data;
  // No roles: any user manages status, owner, deletion and merging.
  const canEditDetails = f.status !== 'done';
  const canMerge = isOpenFeature(f);
  const canRebase = isOpenFeature(f);
  const defaultBranch = space.data?.defaultBranch ?? 'main';
  const confirmMerge = () => {
    const git = noGit ? '' : canSync ? `Main will be pushed to ${defaultBranch} in git.` : 'Sync the project to push them to git.';
    if (window.confirm(`Merge “${f.title}” into main? Its ${f.changeCount} change(s) will be applied to main. ${git}`)) {
      merge.mutate(undefined);
    }
  };
  const owners = users.data ?? [];
  const rename = () => {
    const title = window.prompt('Rename feature', f.title)?.trim();
    if (title && title !== f.title) update.mutate({ title });
  };
  const confirmDelete = () => {
    const lost =
      f.status === 'done'
        ? 'The changes already merged stay in main.'
        : `Its ${f.changeCount} change(s) will be lost. Main isn’t affected.`;
    if (window.confirm(`Delete “${f.title}”? ${lost}`)) remove.mutate();
  };

  return (
    <div className="panel-page feature-page">
      <header className="panel-header">
        <div className="panel-title">
          <h1>{f.title}</h1>
          <StatusPill status={f.status} />
        </div>
        <span className="spacer" />
        {/* Status changes only in order: Draft → In progress → Done (Done is set by the merge into main). */}
        {f.status === 'draft' && (
          <button onClick={() => update.mutate({ status: 'in_progress' })} disabled={update.isPending}>
            In progress
          </button>
        )}
        {f.status === 'in_progress' && (
          <button onClick={confirmMerge} disabled={merge.isPending}>
            <MergeIcon />
            {merge.isPending ? 'Merging…' : 'Done'}
          </button>
        )}
        {canEditDetails && (
          <button className="secondary" onClick={rename} disabled={update.isPending}>
            Rename
          </button>
        )}
        <button className="danger-ghost" onClick={confirmDelete} disabled={remove.isPending}>
          Delete
        </button>
      </header>
      {remove.error && <p className="error">{remove.error.message}</p>}
      {isOpenFeature(f) && f.mainChanges > 0 && (
        <div className="notice">
          <AlertIcon />
          <p>
            <strong>
              {f.mainChanges} document{f.mainChanges === 1 ? '' : 's'} changed in main
            </strong>{' '}
            since this feature started. Update the feature to work on top of them.
          </p>
          {canRebase && (
            <button className="secondary" onClick={() => rebase.mutate(undefined)} disabled={rebase.isPending}>
              <SyncIcon />
              {rebase.isPending ? 'Updating…' : 'Update from main'}
            </button>
          )}
        </div>
      )}
      {rebase.isSuccess && <p className="muted">Updated from main.</p>}
      {merge.data && <MergeResult result={merge.data} defaultBranch={defaultBranch} noGit={noGit} />}
      {merge.error && !mergeConflicts && <p className="error">{merge.error.message}</p>}
      {rebase.error && !rebaseConflicts && <p className="error">{rebase.error.message}</p>}
      {(mergeConflicts ?? rebaseConflicts) && (
        <ConflictResolver
          // A new set of conflicts starts with fresh choices.
          key={(mergeConflicts ?? rebaseConflicts)!.map((c) => c.file).join('\n')}
          title={`${mergeConflicts ? 'Can’t merge' : 'Can’t update from main'}: conflicts with main`}
          action={mergeConflicts ? 'Resolve and merge' : 'Resolve and update'}
          conflicts={(mergeConflicts ?? rebaseConflicts)!}
          pending={merge.isPending || rebase.isPending}
          onResolve={(resolutions) => (mergeConflicts ? merge : rebase).mutate(resolutions)}
        />
      )}

      <nav className="nav-tabs" aria-label="Feature">
        {TABS.map((t) => (
          <button
            key={t}
            className={`nav-tab ${tab === t ? 'active' : ''}`}
            aria-pressed={tab === t}
            onClick={() => setParams(t === 'description' ? {} : { tab: t }, { replace: true })}
          >
            {TAB_LABELS[t]}
            {t === 'changes' && <span className="count">{f.changeCount}</span>}
          </button>
        ))}
      </nav>

      {tab === 'history' ? (
        <FeatureHistory docRef={ref} />
      ) : tab === 'changes' ? (
        <FeatureDiff docRef={ref} />
      ) : tab === 'info' ? (
      <div className="card">
        <table>
          <tbody>
            <tr>
              <th>Owner</th>
              <td>
                {canEditDetails ? (
                  <select value={f.authorId ?? ''} disabled={update.isPending} onChange={(e) => update.mutate({ authorId: e.target.value })}>
                    {/* The current author may have been blocked. */}
                    {!owners.some((u) => u.id === f.authorId) && (
                      <option value={f.authorId ?? ''} disabled>
                        {f.authorName ?? 'Unknown'}
                      </option>
                    )}
                    {owners.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name} · {u.email}
                      </option>
                    ))}
                  </select>
                ) : (
                  (f.authorName ?? <span className="muted">Unknown</span>)
                )}
              </td>
            </tr>
            <tr>
              <th>Created</th>
              <td>{formatDate(f.createdAt)}</td>
            </tr>
            <tr>
              <th>Updated</th>
              <td>{formatDate(f.updatedAt)}</td>
            </tr>
          </tbody>
        </table>
        {update.error && <p className="error">{update.error.message}</p>}
      </div>
      ) : (
      <FeatureDescription
        spaceId={ref.spaceId}
        description={f.description}
        canEdit={canEditDetails}
        saving={update.isPending}
        onSave={(description) => update.mutateAsync({ description })}
      />
      )}
    </div>
  );
}

// Feature description in Markdown: viewed and edited with the same editor as documents.
function FeatureDescription({
  spaceId,
  description,
  canEdit,
  saving,
  onSave,
}: {
  spaceId: string;
  description: string;
  canEdit: boolean;
  saving: boolean;
  onSave: (description: string) => Promise<unknown>;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(description);
  const [mode, setMode] = useState<EditorMode>('visual');
  const [pickingTemplate, setPickingTemplate] = useState(false);
  const editor = useRef<MarkdownEditorHandle>(null);

  const start = () => {
    setText(description);
    setEditing(true);
  };
  const switchMode = (next: EditorMode) => {
    if (next === mode) return;
    editor.current?.flush();
    setMode(next);
  };
  const save = async () => {
    await onSave((editor.current?.flush() ?? text).trim());
    setEditing(false);
  };

  return (
    <div>
      <header className="card-header">
        <span className="spacer" />
        {editing ? (
          <div className="actions">
            <div className="tabs" role="tablist" aria-label="Editor mode">
              {(['visual', 'source'] as const).map((m) => (
                <button key={m} role="tab" aria-selected={mode === m} className={`tab ${mode === m ? 'active' : ''}`} onClick={() => switchMode(m)}>
                  {m === 'visual' ? 'Visual' : 'Source'}
                </button>
              ))}
            </div>
            <button className="secondary small" onClick={() => setEditing(false)}>
              Cancel
            </button>
            <button className="small" onClick={save} disabled={saving}>
              Save
            </button>
          </div>
        ) : (
          canEdit && (
            <button className="secondary small" onClick={start}>
              Edit
            </button>
          )
        )}
      </header>
      {editing ? (
        <div className="feature-description editing">
          <Suspense fallback={<p className="muted">Loading editor…</p>}>
            <MarkdownEditor key={mode} ref={editor} mode={mode} value={text} onChange={setText} onTemplate={() => setPickingTemplate(true)} />
          </Suspense>
        </div>
      ) : description ? (
        <div className="feature-description">
          <Markdown>{description}</Markdown>
        </div>
      ) : (
        <p className="muted">No description yet{canEdit ? '. Describe what this feature changes and why.' : '.'}</p>
      )}
      {pickingTemplate && (
        <TemplatePicker
          spaceId={spaceId}
          onClose={() => setPickingTemplate(false)}
          onPick={(template) => {
            setPickingTemplate(false);
            editor.current?.insertMarkdown(template.body);
          }}
        />
      )}
    </div>
  );
}

type Choice = 'main' | 'feature' | 'text';

// Conflicts with main: for each document choose a side or write the text by hand. Nothing changes until all resolvable ones are chosen.
function ConflictResolver({
  title,
  action,
  conflicts,
  pending,
  onResolve,
}: {
  title: string;
  action: string;
  conflicts: MergeConflictDto[];
  pending: boolean;
  onResolve: (resolutions: NonNullable<MergeBody['resolutions']>) => void;
}) {
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [texts, setTexts] = useState<Record<string, string>>({});
  const resolvable = conflicts.filter((c) => c.nodeId);
  const stuck = conflicts.length - resolvable.length;
  const ready = resolvable.length > 0 && resolvable.every((c) => choices[c.nodeId!]);

  const submit = () => {
    const resolutions: NonNullable<MergeBody['resolutions']> = {};
    for (const c of resolvable) {
      const choice = choices[c.nodeId!]!;
      resolutions[c.nodeId!] = choice === 'text' ? { text: texts[c.nodeId!] ?? c.featureText ?? '' } : { use: choice };
    }
    onResolve(resolutions);
  };

  return (
    <div className="card merge-conflicts">
      <h2>{title}</h2>
      <p className="muted">Nothing was changed yet. Choose which version to keep for each document{stuck > 0 ? '; the rest need a fix in the tree first' : ''}.</p>
      <ul>
        {conflicts.map((c) => {
          const id = c.nodeId;
          const choice = id ? choices[id] : undefined;
          return (
            <li key={`${c.file}:${c.reason}`}>
              <code>{c.file}</code> — {c.reason}
              {id && (
                <div className="conflict-choice">
                  {(['main', 'feature', ...(c.mainText !== null ? ['text'] : [])] as Choice[]).map((o) => (
                    <label key={o}>
                      <input
                        type="radio"
                        name={`conflict-${id}`}
                        checked={choice === o}
                        onChange={() => setChoices((prev) => ({ ...prev, [id]: o }))}
                      />{' '}
                      {o === 'main' ? 'Keep main' : o === 'feature' ? 'Keep the feature' : 'Edit text'}
                    </label>
                  ))}
                  {choice === 'text' && (
                    <textarea
                      rows={8}
                      value={texts[id] ?? c.featureText ?? ''}
                      onChange={(e) => setTexts((prev) => ({ ...prev, [id]: e.target.value }))}
                    />
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {resolvable.length > 0 && (
        <button onClick={submit} disabled={!ready || pending}>
          {pending ? 'Working…' : action}
        </button>
      )}
    </div>
  );
}

// Done result: merge into main and the git step (main pushed to the project branch).
function MergeResult({ result, defaultBranch, noGit }: { result: MergeResultDto; defaultBranch: string; noGit: boolean }) {
  const { git } = result;
  if (noGit) return <p className="muted">Merged into main.</p>;
  if (!git) return <p className="muted">Merged into main. Sync the project to push the changes to git.</p>;
  if (git.error) return <p className="error">Merged into main, but the git step failed: {git.error} Sync the project to push the changes.</p>;
  const pushed = git.sync?.pushed ?? 0;
  return (
    <p className="muted">
      Merged into main, {pushed > 0 ? `pushed ${pushed} file(s) to ` : 'already in sync with '}
      <code>{defaultBranch}</code>
      .
    </p>
  );
}
