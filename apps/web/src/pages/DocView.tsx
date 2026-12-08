import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router';
import { api } from '../api';
import { DocHeader } from '../components/DocCrumbs';
import { DocError } from '../components/DocError';
import { Markdown } from '../components/Markdown';
import { apiBase, docUrl, filePath, invalidateTree, uiBase, useCanEdit, useDoc, useDocLinks, useDocRef } from '../space';

export function DocViewPage() {
  const { nodeId } = useParams<{ nodeId: string }>();
  const ref = useDocRef();
  const canEdit = useCanEdit(ref);
  const doc = useDoc(ref, nodeId!);
  const linkTo = useDocLinks(ref, doc.data ? filePath(doc.data) : '');
  const navigate = useNavigate();
  const queryClient = useQueryClient();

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

  return (
    <>
      <DocHeader docRef={ref} nodeId={d.id}>
        {canEdit && (
          <>
            <Link to={`${docUrl(ref, d.id)}/edit`} className="button">
              Edit
            </Link>
            <button className="danger-ghost" onClick={confirmDelete} disabled={remove.isPending}>
              Delete
            </button>
          </>
        )}
      </DocHeader>
      <div className="doc">
        {remove.error && <p className="error">{remove.error.message}</p>}
        <article className="doc-column">
          <Markdown linkTo={linkTo}>{d.body}</Markdown>
        </article>
      </div>
    </>
  );
}
