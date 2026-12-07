import { type DocDto, SLUG_PATTERN } from '@specforge/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router';
import { api } from '../api';
import { DocHeader } from '../components/DocCrumbs';
import { DocError } from '../components/DocError';
import { Markdown } from '../components/Markdown';
import { apiBase, docKey, docUrl, filePath, invalidateTree, uiBase, useCanEdit, useDoc, useDocLinks, useDocRef } from '../space';

export function DocViewPage() {
  const { nodeId } = useParams<{ nodeId: string }>();
  const ref = useDocRef();
  const canEdit = useCanEdit(ref);
  const doc = useDoc(ref, nodeId!);
  const linkTo = useDocLinks(ref, doc.data ? filePath(doc.data) : '');
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  // Renaming is a change to the file name (slug): a new node version with the same text.
  const rename = useMutation({
    mutationFn: (slug: string) => api.patch<DocDto>(`${apiBase(ref)}/nodes/${nodeId}`, { baseVersionId: doc.data!.versionId, slug }),
    onSuccess: (saved) => {
      queryClient.setQueryData(docKey(ref, saved.id), saved);
      invalidateTree(queryClient, ref);
    },
  });

  const remove = useMutation({
    mutationFn: () => api.delete(`${apiBase(ref)}/nodes/${nodeId}`),
    onSuccess: () => {
      invalidateTree(queryClient, ref);
      navigate(uiBase(ref));
    },
  });

  if (doc.isPending) return <p className="doc">Loading…</p>;
  if (doc.error) return <DocError docRef={ref} nodeId={nodeId!} error={doc.error} />;
  const d = doc.data;

  const confirmDelete = () => {
    const what = d.kind === 'folder' ? `the folder “${d.slug}” and everything in it` : `“${filePath(d)}”`;
    if (window.confirm(`Delete ${what}? Version history is kept.`)) remove.mutate();
  };

  const promptRename = () => {
    const slug = window.prompt('New file name (a-z, 0-9 and hyphens)', d.slug)?.trim();
    if (!slug || slug === d.slug) return;
    if (!SLUG_PATTERN.test(slug)) window.alert('The file name may only contain a-z, 0-9 and hyphens.');
    else rename.mutate(slug);
  };

  return (
    <>
      <DocHeader docRef={ref} nodeId={d.id}>
        {canEdit && (
          <>
            <Link to={`${docUrl(ref, d.id)}/edit`} className="button">
              Edit
            </Link>
            <button className="secondary" onClick={promptRename} disabled={rename.isPending}>
              Rename
            </button>
            <button className="danger-ghost" onClick={confirmDelete} disabled={remove.isPending}>
              Delete
            </button>
          </>
        )}
      </DocHeader>
      <div className="doc">
        {remove.error && <p className="error">{remove.error.message}</p>}
        {rename.error && <p className="error">{rename.error.message}</p>}
        <article className="doc-column">
          <Markdown linkTo={linkTo}>{d.body}</Markdown>
        </article>
      </div>
    </>
  );
}
