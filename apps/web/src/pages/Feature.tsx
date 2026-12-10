import {
  type ChangesetDetailDto,
  type ChangesetDto,
  type FeatureSyncResultDto,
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
  // A project without git integration: no branches, Sync or git status.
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
    mutationFn: () => api.post<MergeResultDto>(`/spaces/${ref.spaceId}/changesets/${ref.featureId}/merge`),
    onMutate: (): void => rebase.reset(),
    onSuccess: () => {
      // A merge changes both the feature and the main tree.
      queryClient.invalidateQueries({ queryKey: featuresKey(ref.spaceId) });
      queryClient.invalidateQueries({ queryKey: ['space', ref.spaceId, 'main'] });
      queryClient.invalidateQueries({ queryKey: ['space', ref.spaceId, 'sync'] });
    },
  });
  const rebase = useMutation({
    mutationFn: () => api.post<ChangesetDto>(`/spaces/${ref.spaceId}/changesets/${ref.featureId}/rebase`),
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

  // Push the draft to the feature branch in the project's git.
  const sync = useMutation({
    mutationFn: () => api.post<FeatureSyncResultDto>(`/spaces/${ref.spaceId}/changesets/${ref.featureId}/sync`),
    onMutate: (): void => deleteBranch.reset(),
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: featuresKey(ref.spaceId) });
      // Files from the branch change the tree, documents and the feature diff.
      if (result.pulled > 0) queryClient.invalidateQueries({ queryKey: ['space', ref.spaceId, ref.featureId] });
    },
  });

  // The feature branch in git is no longer needed; the draft stays.
  const deleteBranch = useMutation({
    mutationFn: () => api.delete(`/spaces/${ref.spaceId}/changesets/${ref.featureId}/branch`),
    onSuccess: () => {
      sync.reset();
      queryClient.invalidateQueries({ queryKey: featuresKey(ref.spaceId) });
    },
  });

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
    const branch = f.gitBranch && space.data?.deleteBranchOnDone ? ` and the branch ${f.gitBranch} deleted` : '';
    const git = noGit ? '' : canSync ? `Main will be pushed to ${defaultBranch} in git${branch}.` : 'Sync the project to push them to git.';
    if (window.confirm(`Merge “${f.title}” into main? Its ${f.changeCount} change(s) will be applied to main. ${git}`)) {
      merge.mutate();
    }
  };
  const confirmDeleteBranch = () => {
    if (window.confirm(`Delete the branch ${f.gitBranch} in git? The feature and its changes stay; Sync creates the branch again.`)) {
      deleteBranch.mutate();
    }
  };
  const owners = users.data ?? [];
  const rename = () => {
    const title = window.prompt('Rename feature', f.title)?.trim();
    if (title && title !== f.title) update.mutate({ title });
  };
  const confirmSync = () => {
    // Branch commits go into the draft first; a document changed on both sides is taken from git.
    if (f.branchAhead && !window.confirm(`The branch ${f.gitBranch} has commits that are not in this feature. Sync will pull them in first; if a document changed in both places, the git version is used. Continue?`)) return;
    sync.mutate();
  };
  const confirmDelete = () => {
    const lost =
      f.status === 'done'
        ? 'The changes already merged stay in main.'
        : `Its ${f.changeCount} change(s) will be lost. Main isn’t affected.`;
    const git = f.gitBranch && space.data?.deleteBranchOnDelete ? ` The branch ${f.gitBranch} in git is deleted too.` : '';
    if (window.confirm(`Delete “${f.title}”? ${lost}${git}`)) remove.mutate();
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
        {canMerge && !noGit && (f.gitState !== 'synced' || f.syncing) && (
          <button className="secondary" onClick={confirmSync} disabled={sync.isPending || f.syncing}>
            <SyncIcon />
            {sync.isPending || f.syncing ? 'Syncing…' : 'Sync'}
            <span className="muted">{f.gitState === 'changed' ? 'has changes' : 'not in git'}</span>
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
      {sync.error && <p className="error">{sync.error.message}</p>}
      {sync.data && !deleteBranch.isSuccess && (
        <p className="muted">
          {sync.data.pulled > 0 && `Pulled ${sync.data.pulled} file(s) from git. `}
          {sync.data.pushed
            ? `Pushed ${sync.data.pushed} file(s) to `
            : 'Nothing to push: '}
          <code>{sync.data.branch}</code>
          {sync.data.pushed ? '.' : ' already matches the draft.'}
        </p>
      )}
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
            <button className="secondary" onClick={() => rebase.mutate()} disabled={rebase.isPending}>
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
        <div className="card merge-conflicts">
          <h2>{mergeConflicts ? 'Can’t merge' : 'Can’t update from main'}: conflicts with main</h2>
          <p className="muted">Nothing was changed. Resolve these in the feature or in main, then try again.</p>
          <ul>
            {(mergeConflicts ?? rebaseConflicts)!.map((c) => (
              <li key={c.file}>
                <code>{c.file}</code> — {c.reason}
              </li>
            ))}
          </ul>
        </div>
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
            {!noGit && (
            <tr>
              <th>Git status</th>
              <td>
                {f.gitBranch ? (
                  <span className="cell-with-actions">
                    <code>{f.gitBranch}</code>
                    <button className="danger-ghost small" onClick={confirmDeleteBranch} disabled={deleteBranch.isPending}>
                      {deleteBranch.isPending ? 'Deleting branch…' : 'Delete branch'}
                    </button>
                  </span>
                ) : (
                  <span className="muted">
                    {deleteBranch.isSuccess ? 'Branch deleted in git. ' : 'Not pushed to git yet. '}Use Sync to create a branch.
                  </span>
                )}
              </td>
            </tr>
            )}
          </tbody>
        </table>
        {update.error && <p className="error">{update.error.message}</p>}
        {deleteBranch.error && <p className="error">{deleteBranch.error.message}</p>}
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

// Done result: merge into main and, if the feature had a branch, the git step.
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
      {git.deletedBranch && (
        <>
          {' '}
          and deleted <code>{git.deletedBranch}</code>
        </>
      )}
      .
    </p>
  );
}
