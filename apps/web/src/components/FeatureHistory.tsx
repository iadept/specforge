import type { ChangesetStatus, FeatureEventDto } from '@specforge/shared';
import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { api } from '../api';
import { formatRelative } from '../format';
import { apiBase, type DocRef, docUrl, featureKey } from '../space';
import { Avatar, StatusPill } from './Badges';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

// What was done: "edited pay/card.md", "changed status Draft → In review".
function describe(e: FeatureEventDto, docRef: DocRef): ReactNode {
  // A document is shown as its path and links to its version in the document history. One deleted in the feature can't be opened.
  const file = e.path ? <code>{e.path}.md</code> : 'a document';
  const doc =
    e.nodeId && e.kind !== 'doc_deleted' ? (
      <Link to={`${docUrl(docRef, e.nodeId)}/history${e.versionId ? `?version=${e.versionId}` : ''}`}>{file}</Link>
    ) : (
      <strong>{file}</strong>
    );
  switch (e.kind) {
    case 'created':
      return 'created the feature';
    case 'doc_created':
      return (
        <>
          added {doc}
        </>
      );
    case 'doc_updated':
      return (
        <>
          edited {doc}
        </>
      );
    case 'doc_deleted':
      return (
        <>
          deleted {doc}
        </>
      );
    case 'status_changed':
      return (
        <>
          changed the status {e.from && <StatusPill status={e.from as ChangesetStatus} />} → {e.to && <StatusPill status={e.to as ChangesetStatus} />}
        </>
      );
    case 'owner_changed':
      return (
        <>
          handed the feature {e.from && <>from {e.from} </>}to <strong>{e.to ?? 'someone'}</strong>
        </>
      );
    case 'description_changed':
      return 'updated the description';
    case 'rebased':
      return `updated the feature from main${e.count ? ` (${plural(e.count, 'document')} changed in main)` : ''}`;
    case 'merged':
      return `merged the feature into main${e.count !== null ? ` (${plural(e.count, 'change')})` : ''}`;
  }
}

// Date separator: "Today", "Yesterday" or "Oct 21, 2026".
function dayLabel(iso: string) {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

// Feature history: who did what, newest events first, grouped by day.
export function FeatureHistory({ docRef }: { docRef: DocRef }) {
  const history = useQuery({
    queryKey: [...featureKey(docRef.spaceId, docRef.featureId!), 'history'],
    queryFn: () => api.get<FeatureEventDto[]>(`${apiBase(docRef)}/history`),
  });

  if (history.isPending) return <p className="muted">Loading…</p>;
  if (history.error) return <p className="error">{history.error.message}</p>;
  if (!history.data.length) return <p className="muted">No history yet.</p>;

  const days: { label: string; events: FeatureEventDto[] }[] = [];
  for (const e of history.data) {
    const label = dayLabel(e.createdAt);
    if (days.at(-1)?.label !== label) days.push({ label, events: [] });
    days.at(-1)!.events.push(e);
  }

  return (
    <div className="feature-history">
      {days.map((day) => (
        <section key={day.label}>
          <h3 className="history-day">{day.label}</h3>
          <ol className="history-list">
            {day.events.map((e) => (
              <li key={e.id} className="history-item">
                <Avatar name={e.actorName ?? '?'} size={24} />
                <span className="history-text">
                  <strong>{e.actorName ?? 'Deleted user'}</strong> {describe(e, docRef)}
                </span>
                <time className="muted" dateTime={e.createdAt} title={new Date(e.createdAt).toLocaleString('en-US')}>
                  {formatRelative(e.createdAt)}
                </time>
              </li>
            ))}
          </ol>
        </section>
      ))}
    </div>
  );
}
