import type { DocDto, VersionDetailDto, VersionDto } from '@specforge/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { api } from '../api';
import { DocHeader } from '../components/DocCrumbs';
import { DocError } from '../components/DocError';
import { Markdown } from '../components/Markdown';
import { formatDate } from '../format';
import { apiBase, docKey, docUrl, filePath, invalidateTree, useCanEdit, useDoc, useDocLinks, useDocRef } from '../space';

export function DocHistoryPage() {
  const { nodeId } = useParams<{ nodeId: string }>();
  const ref = useDocRef();
  const canEdit = useCanEdit(ref);
  const doc = useDoc(ref, nodeId!);
  const linkTo = useDocLinks(ref, doc.data ? filePath(doc.data) : '');
  const base = `${apiBase(ref)}/nodes/${nodeId}`;
  const versions = useQuery({ queryKey: [...docKey(ref, nodeId!), 'versions', doc.data?.versionId], queryFn: () => api.get<VersionDto[]>(`${base}/versions`) });
  // ?version=<id> opens the given version right away (links from the feature history).
  const [params] = useSearchParams();
  const [selected, setSelected] = useState<string | null>(params.get('version'));
  const shownId = selected ?? versions.data?.[0]?.id;
  const version = useQuery({
    queryKey: [...docKey(ref, nodeId!), 'version', shownId],
    queryFn: () => api.get<VersionDetailDto>(`${base}/versions/${shownId}`),
    enabled: Boolean(shownId),
  });

  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const restore = useMutation({
    mutationFn: (v: VersionDetailDto) =>
      api.patch<DocDto>(base, { baseVersionId: doc.data!.versionId, slug: v.slug, body: v.body }),
    onSuccess: (saved) => {
      queryClient.setQueryData(docKey(ref, nodeId!), saved);
      invalidateTree(queryClient, ref);
      navigate(docUrl(ref, nodeId!));
    },
  });

  if (doc.isPending) return <p className="doc">Loading…</p>;
  if (doc.error) return <DocError docRef={ref} nodeId={nodeId!} error={doc.error} />;

  const canRestore = canEdit && version.data && version.data.id !== doc.data.versionId;

  return (
    <>
      <DocHeader docRef={ref} nodeId={nodeId!}>
        {canRestore && (
          <button onClick={() => restore.mutate(version.data)} disabled={restore.isPending}>
            Restore this version
          </button>
        )}
      </DocHeader>
      <div className="doc history">
        {restore.error && <p className="error">{restore.error.message}</p>}
        <ul className="version-list" aria-label="Versions">
          {versions.data?.map((v) => (
            <li key={v.id}>
              <button className={v.id === shownId ? 'active' : ''} onClick={() => setSelected(v.id)} aria-current={v.id === shownId}>
                <span className="version-date">
                  {formatDate(v.createdAt)}
                  {v.id === doc.data.versionId && <span className="badge">current</span>}
                </span>
                <span className="muted">{v.authorName ?? 'external author'}</span>
              </button>
            </li>
          ))}
        </ul>
        {version.data && (
          <article className="doc-column">
            <Markdown linkTo={linkTo}>{version.data.body}</Markdown>
          </article>
        )}
      </div>
    </>
  );
}
