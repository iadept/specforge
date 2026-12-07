import { Fragment, type ReactNode, useLayoutEffect, useRef } from 'react';
import { Link, NavLink } from 'react-router';
import { type DocRef, docUrl, useTree } from '../space';

// Folders on the path to the document as links, each followed by "/": "payments / cards / ". Project and feature are in the top menu.
export function DocCrumbs({ docRef, nodeId }: { docRef: DocRef; nodeId: string }) {
  const tree = useTree(docRef);
  const byId = new Map(tree.data?.map((n) => [n.id, n]));
  const chain = [];
  for (let n = byId.get(nodeId); n; n = n.parentId ? byId.get(n.parentId) : undefined) chain.unshift(n);

  return chain.slice(0, -1).map((n) => (
    <Fragment key={n.id}>
      <Link className="crumb" to={docUrl(docRef, n.id)}>
        {n.slug}
      </Link>
      <span className="crumb-sep">/</span>
    </Fragment>
  ));
}

// Document header: title "folder / document name" and actions on the right, tabs below.
export function DocHeader({
  docRef,
  nodeId,
  tail,
  tabs = true,
  children,
}: {
  docRef: DocRef;
  nodeId: string;
  tail?: string;
  tabs?: boolean;
  children?: ReactNode;
}) {
  const tree = useTree(docRef);
  const name = tree.data?.find((n) => n.id === nodeId)?.slug ?? '…';
  const base = docUrl(docRef, nodeId);
  const header = useRef<HTMLElement>(null);

  // Sticky page elements (the editor toolbar) stick below the header, whatever its height.
  useLayoutEffect(() => {
    const el = header.current;
    if (!el) return;
    const publish = () => document.documentElement.style.setProperty('--doc-header-height', `${el.offsetHeight}px`);
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(el);
    return () => {
      observer.disconnect();
      document.documentElement.style.removeProperty('--doc-header-height');
    };
  }, []);

  return (
    <header className="doc-header" ref={header}>
      <div className="doc-header-row">
        <h1 className="doc-title">
          <DocCrumbs docRef={docRef} nodeId={nodeId} />
          {name}
        </h1>
        {tail && <span className="muted">{tail}</span>}
        <div className="actions">{children}</div>
      </div>
      {tabs && (
        <nav className="nav-tabs">
          <NavLink to={base} end className="nav-tab">
            Document
          </NavLink>
          <NavLink to={`${base}/history`} className="nav-tab">
            History
          </NavLink>
        </nav>
      )}
    </header>
  );
}
