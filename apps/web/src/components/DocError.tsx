import { Link } from 'react-router';
import { RequestError } from '../api';
import { type DocRef, docUrl, uiBase } from '../space';

// The document is not in the open tree. In a feature this usually means it was added to main
// after the feature started: a feature sees main as it was when the feature was created.
export function DocError({ docRef, nodeId, error }: { docRef: DocRef; nodeId: string; error: Error }) {
  const missing = error instanceof RequestError && error.status === 404;
  if (!missing || !docRef.featureId) return <p className="doc error">{error.message}</p>;
  return (
    <div className="doc">
      <p className="error">This document isn’t in this feature.</p>
      <p className="muted">
        It was added to main after the feature started, or it was deleted in the feature. A feature sees main as it was when the feature
        was created.
      </p>
      <div className="actions">
        <Link to={docUrl({ spaceId: docRef.spaceId }, nodeId)} className="button secondary small">
          Open in main
        </Link>
        <Link to={uiBase(docRef)} className="button secondary small">
          Feature overview
        </Link>
      </div>
    </div>
  );
}
