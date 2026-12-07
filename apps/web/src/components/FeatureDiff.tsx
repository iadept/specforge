import { diffHunks, diffLines, diffStats, type FileDiffDto } from '@specforge/shared';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api } from '../api';
import { type DocRef, docUrl, featureKey } from '../space';
import { ChangeMark } from './Badges';

const SIGNS = { context: ' ', add: '+', remove: '−' } as const;

// Feature changes line by line, by repository file (Figma: Review · before merge, DiffLine).
export function FeatureDiff({ docRef }: { docRef: DocRef }) {
  const { spaceId, featureId } = docRef;
  const diff = useQuery({
    queryKey: [...featureKey(spaceId, featureId!), 'diff'],
    queryFn: () => api.get<FileDiffDto[]>(`/spaces/${spaceId}/changesets/${featureId}/diff`),
  });

  if (diff.isPending) return <p className="muted">Loading…</p>;
  if (diff.error) return <p className="error">{diff.error.message}</p>;
  if (!diff.data.length) return <p className="muted">No changes yet. Open a document in the tree on the left and edit it.</p>;
  return (
    <div className="file-diffs">
      {diff.data.map((d) => (
        <FileDiff key={d.nodeId} docRef={docRef} diff={d} />
      ))}
    </div>
  );
}

function FileDiff({ docRef, diff: d }: { docRef: DocRef; diff: FileDiffDto }) {
  const lines = diffLines(d.oldText, d.newText);
  const { added, removed } = diffStats(lines);
  const hunks = diffHunks(lines);
  const skippedAfter = lines.length - hunks.reduce((n, h) => n + h.skippedBefore + h.lines.length, 0);
  const file = d.newFile ?? d.oldFile!;
  const moved = d.oldFile && d.newFile && d.oldFile !== d.newFile;

  return (
    <section className="file-diff">
      <header className="file-diff-header">
        <ChangeMark op={d.op} />
        {moved && (
          <>
            <code className="muted">{d.oldFile}</code>
            <span className="muted">→</span>
          </>
        )}
        {d.op === 'delete' ? <code>{file}</code> : <Link to={docUrl(docRef, d.nodeId)}><code>{file}</code></Link>}
        <span className="spacer" />
        <code className="muted">
          {added > 0 && `+${added}`}
          {added > 0 && removed > 0 && ' '}
          {removed > 0 && `−${removed}`}
          {!added && !removed && 'no text changes'}
        </code>
      </header>
      {hunks.map((h, i) => (
        <div key={i}>
          {h.skippedBefore > 0 && <div className="diff-skip">⋯ {h.skippedBefore} unchanged lines</div>}
          {h.lines.map((l, j) => (
            <div key={j} className={`diff-line diff-${l.op}`}>
              <span className="diff-no">{l.oldNo ?? ''}</span>
              <span className="diff-no">{l.newNo ?? ''}</span>
              <span className="diff-sign">{SIGNS[l.op]}</span>
              <span className="diff-text">{l.text}</span>
            </div>
          ))}
        </div>
      ))}
      {skippedAfter > 0 && <div className="diff-skip">⋯ {skippedAfter} unchanged lines</div>}
    </section>
  );
}
