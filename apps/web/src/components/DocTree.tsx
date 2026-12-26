import { type DocDto, type NodeKind, SEARCH_MARK_END, SEARCH_MARK_START, SLUG_PATTERN, slugify, type TreeNodeDto } from '@specforge/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type CSSProperties, type DragEvent, type FormEvent, useEffect, useRef, useState } from 'react';
import { NavLink, useNavigate, useParams } from 'react-router';
import { api } from '../api';
import { apiBase, type DocRef, docKey, docUrl, invalidateDocs, invalidateTree, useFeature, useSearch, useTree } from '../space';
import { ChangeMark } from './Badges';
import { ChevronIcon, DocIcon, DocPlusIcon, FolderIcon, FolderOpenIcon, FolderPlusIcon } from './Icons';

// What we add and where: parentId null means the root.
type Adding = { parentId: string | null; kind: NodeKind };

// A node can move to the root or a folder: not into itself, its descendant, or where it already is.
const canMoveInto = (moved: TreeNodeDto, target: TreeNodeDto | null) =>
  target
    ? target.kind === 'folder' && target.id !== moved.id && !target.path.startsWith(`${moved.path}/`) && target.id !== moved.parentId
    : moved.parentId !== null;

function useMoveNode(docRef: DocRef, onMoved: (doc: DocDto) => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ moved, parentId }: { moved: TreeNodeDto; parentId: string | null }) =>
      api.patch<DocDto>(`${apiBase(docRef)}/nodes/${moved.id}`, { baseVersionId: moved.versionId, parentId }),
    onSuccess: (doc) => {
      invalidateTree(queryClient, docRef);
      invalidateDocs(queryClient, docRef);
      queryClient.setQueryData(docKey(docRef, doc.id), doc);
      onMoved(doc);
    },
  });
}

// Rename from the tree: a new node version with a new slug and the same text.
function useRenameNode(docRef: DocRef, onRenamed: () => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ node, slug }: { node: TreeNodeDto; slug: string }) =>
      api.patch<DocDto>(`${apiBase(docRef)}/nodes/${node.id}`, { baseVersionId: node.versionId, slug }),
    onSuccess: (doc) => {
      invalidateTree(queryClient, docRef);
      invalidateDocs(queryClient, docRef);
      queryClient.setQueryData(docKey(docRef, doc.id), doc);
      onRenamed();
    },
  });
}

export function DocTree({ docRef, canEdit }: { docRef: DocRef; canEdit: boolean }) {
  const tree = useTree(docRef);
  // In a feature draft, changed nodes get a change mark.
  const feature = useFeature(docRef.spaceId, docRef.featureId);
  const changes = new Map(feature.data?.changes.map((c) => [c.nodeId, c.op]));
  // All folders are collapsed by default.
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState('');
  // undefined: the form is closed.
  const [adding, setAdding] = useState<Adding | undefined>(undefined);
  const close = () => setAdding(undefined);

  const children = new Map<string | null, TreeNodeDto[]>();
  for (const n of tree.data ?? []) children.set(n.parentId, [...(children.get(n.parentId) ?? []), n]);
  const byId = new Map(tree.data?.map((n) => [n.id, n]));

  const expand = (id: string | null) =>
    setExpanded((prev) => {
      if (!id || prev.has(id)) return prev;
      return new Set(prev).add(id);
    });

  // The open node (on its view, edit and history pages) and the folders on the way to it, which are always expanded.
  // An open folder is expanded too.
  const { nodeId } = useParams<{ nodeId?: string }>();
  const openPath = new Set<string>();
  for (let cur = nodeId && byId.has(nodeId) ? nodeId : undefined; cur; cur = byId.get(cur)?.parentId ?? undefined) openPath.add(cur);

  // Scroll the open node into view when it opens or once the tree loads.
  const sectionRef = useRef<HTMLElement>(null);
  const loaded = !!tree.data;
  useEffect(() => {
    sectionRef.current?.querySelector('.tree-link.active')?.scrollIntoView({ block: 'nearest' });
  }, [nodeId, loaded]);

  // Path search: keep matching nodes and the folders on the way to them, show matches expanded.
  const q = query.trim().toLowerCase();
  const shown = new Set<string>();
  if (q) {
    for (const n of tree.data ?? []) {
      if (!n.path.toLowerCase().includes(q)) continue;
      for (let cur: TreeNodeDto | undefined = n; cur && !shown.has(cur.id); cur = cur.parentId ? byId.get(cur.parentId) : undefined) shown.add(cur.id);
    }
  }
  const isOpen = (id: string) => (q ? true : expanded.has(id) || openPath.has(id));
  const folders = (tree.data ?? []).filter((n) => n.kind === 'folder');
  const allExpanded = folders.length > 0 && folders.every((f) => expanded.has(f.id) || openPath.has(f.id));

  // Drag and drop: the node is kept in state, since Safari doesn't return dataTransfer.getData() in dragover.
  const [dragged, setDragged] = useState<TreeNodeDto | undefined>(undefined);
  // Folder under the cursor; null is the root, undefined means nowhere to drop.
  const [dropTarget, setDropTarget] = useState<string | null | undefined>(undefined);
  const drop = useMoveNode(docRef, (doc) => expand(doc.parentId));
  const endDrag = () => {
    setDragged(undefined);
    setDropTarget(undefined);
  };

  // Inline rename: the id of the node whose name is being edited; undefined means the form is closed.
  const [renaming, setRenaming] = useState<string | undefined>(undefined);
  const rename = useRenameNode(docRef, () => setRenaming(undefined));

  const dragProps = (n: TreeNodeDto) =>
    canEdit
      ? {
          draggable: true,
          onDragStart: (e: DragEvent) => {
            // Without setData Safari doesn't start dragging.
            e.dataTransfer.setData('text/plain', n.path);
            e.dataTransfer.effectAllowed = 'move';
            close();
            drop.reset();
            setDragged(n);
          },
          onDragEnd: endDrag,
        }
      : {};

  // Dropping on a document drops into its folder. Rows stop the event, or the section would take it as a move to the root.
  const dropProps = (target: TreeNodeDto | null) => ({
    onDragOver: (e: DragEvent) => {
      e.stopPropagation();
      if (!dragged || !canMoveInto(dragged, target)) {
        setDropTarget(undefined);
        return;
      }
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      setDropTarget(target?.id ?? null);
    },
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (dragged && canMoveInto(dragged, target)) drop.mutate({ moved: dragged, parentId: target?.id ?? null });
      endDrag();
    },
  });
  const rowDropTarget = (n: TreeNodeDto) => (n.kind === 'folder' ? n : n.parentId ? byId.get(n.parentId)! : null);

  const toggle = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  // Level indent is set inside the row so hover and selection highlight span the full panel width.
  const renderLevel = (parentId: string | null, depth = 0) => (
    <ul className="tree">
      {children.get(parentId)?.filter((n) => !q || shown.has(n.id)).map((n) => (
        <li key={n.id}>
          <div
            className={`tree-row ${dragged && dropTarget === n.id ? 'drop-target' : ''}`}
            style={{ '--depth': depth } as CSSProperties}
            {...(dragged && dropProps(rowDropTarget(n)))}
          >
            {n.kind === 'folder' ? (
              <button
                className={`tree-toggle ${isOpen(n.id) ? 'open' : ''}`}
                onClick={() => toggle(n.id)}
                disabled={!q && openPath.has(n.id)}
                aria-label={isOpen(n.id) ? 'Collapse' : 'Expand'}
                aria-expanded={isOpen(n.id)}
              >
                <ChevronIcon />
              </button>
            ) : (
              <span className="tree-toggle" />
            )}
            {renaming === n.id ? (
              <RenameForm node={n} rename={rename} onDone={() => setRenaming(undefined)} />
            ) : (
              <NavLink
                to={docUrl(docRef, n.id)}
                className={`tree-link ${n.id === nodeId ? 'active' : ''} ${openPath.has(n.id) && n.id !== nodeId ? 'on-path' : ''}`}
                {...dragProps(n)}
                {...(canEdit && { onDoubleClick: () => setRenaming(n.id) })}
              >
                {n.kind === 'doc' ? <DocIcon /> : isOpen(n.id) ? <FolderOpenIcon /> : <FolderIcon />}
                <span>{n.slug}</span>
              </NavLink>
            )}
            {changes.has(n.id) && <ChangeMark op={changes.get(n.id)!} />}
            {canEdit && n.kind === 'folder' && (
              <span className="tree-actions">
                <AddButtons
                  onAdd={(kind) => {
                    expand(n.id);
                    setAdding({ parentId: n.id, kind });
                  }}
                />
              </span>
            )}
          </div>
          {adding?.parentId === n.id && <NewNodeForm key={adding.kind} docRef={docRef} {...adding} onDone={close} />}
          {n.kind === 'folder' && isOpen(n.id) && renderLevel(n.id, depth + 1)}
        </li>
      ))}
    </ul>
  );

  return (
    <section
      ref={sectionRef}
      className={`sidebar-group ${dragged && dropTarget === null ? 'drop-root' : ''}`}
      {...(dragged && dropProps(null))}
      onDragLeave={(e) => {
        // The cursor left the tree entirely: clear the highlight.
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropTarget(undefined);
      }}
    >
      <div className="tree-tools">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search"
          aria-label="Search documents"
        />
        <button
          className={`icon-button ${allExpanded ? 'tree-collapse-all' : 'tree-expand-all'}`}
          title={allExpanded ? 'Collapse all' : 'Expand all'}
          aria-label={allExpanded ? 'Collapse all' : 'Expand all'}
          disabled={!folders.length}
          onClick={() => setExpanded(allExpanded ? new Set() : new Set(folders.map((f) => f.id)))}
        >
          <ChevronIcon />
        </button>
        {canEdit && <AddButtons onAdd={(kind) => setAdding({ parentId: null, kind })} />}
      </div>
      {adding?.parentId === null && <NewNodeForm key={adding.kind} docRef={docRef} {...adding} onDone={close} />}
      {tree.isPending && <p className="muted">Loading…</p>}
      {tree.error && <p className="error">{tree.error.message}</p>}
      {drop.error && <p className="error">{drop.error.message}</p>}
      {rename.error && <p className="error">{rename.error.message}</p>}
      {tree.data?.length === 0 && <p className="muted">No documents yet.</p>}
      {q && tree.data && !shown.size && <p className="muted">Nothing found.</p>}
      {renderLevel(null)}
      {q && <SearchResults docRef={docRef} query={q} />}
    </section>
  );
}

const SEARCH_DEBOUNCE_MS = 250;

// Matches in document text, below the tree (which filters by path): a snippet with matched words highlighted.
function SearchResults({ docRef, query }: { docRef: DocRef; query: string }) {
  const [debounced, setDebounced] = useState(query);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);
  const search = useSearch(docRef, debounced);

  if (search.error) return <p className="error">{search.error.message}</p>;
  if (!search.data) return search.isPending && debounced ? <p className="muted">Searching…</p> : null;
  if (!search.data.length) return <p className="muted">No matches in text.</p>;
  return (
    <ul className="search-results" aria-label="Matches in text">
      {search.data.map((hit) => (
        <li key={hit.id}>
          <NavLink to={docUrl(docRef, hit.id)} className="search-hit">
            <span className="search-hit-path">{hit.path}</span>
            {hit.snippet && <span className="search-hit-snippet">{highlight(hit.snippet)}</span>}
          </NavLink>
        </li>
      ))}
    </ul>
  );
}

// The server wraps matches in SEARCH_MARK_START / SEARCH_MARK_END; odd parts of the split are the matches.
function highlight(snippet: string) {
  const parts = snippet.split(new RegExp(`[${SEARCH_MARK_START}${SEARCH_MARK_END}]`));
  return parts.map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part));
}

function AddButtons({ onAdd }: { onAdd: (kind: NodeKind) => void }) {
  return (
    <>
      <button className="icon-button" title="New document" aria-label="New document" onClick={() => onAdd('doc')}>
        <DocPlusIcon />
      </button>
      <button className="icon-button" title="New folder" aria-label="New folder" onClick={() => onAdd('folder')}>
        <FolderPlusIcon />
      </button>
    </>
  );
}

// Double-click on a name renames in place: Enter or focus loss saves, Escape cancels.
function RenameForm({
  node,
  rename,
  onDone,
}: {
  node: TreeNodeDto;
  rename: ReturnType<typeof useRenameNode>;
  onDone: () => void;
}) {
  const [slug, setSlug] = useState(node.slug);
  const [invalid, setInvalid] = useState(false);
  // Escape closes without saving; the blur from unmounting must not save either.
  const cancelled = useRef(false);
  // The save is submitted once: the blur after unmounting comes here too.
  const saved = useRef(false);

  const submit = () => {
    // After an error the form stays open and can be resubmitted.
    if (cancelled.current || (saved.current && !rename.isError)) return;
    const next = slug.trim();
    if (!next || next === node.slug) return onDone();
    if (!SLUG_PATTERN.test(next)) return setInvalid(true);
    saved.current = true;
    rename.mutate({ node, slug: next });
  };

  return (
    <input
      className={`tree-rename ${invalid ? 'invalid' : ''}`}
      value={slug}
      onChange={(e) => {
        setSlug(e.target.value);
        setInvalid(false);
      }}
      autoFocus
      onFocus={(e) => e.currentTarget.select()}
      title={invalid ? 'The file name may only contain a-z, 0-9 and hyphens.' : undefined}
      aria-label="New file name"
      onKeyDown={(e) => {
        if (e.key === 'Enter') submit();
        else if (e.key === 'Escape') {
          cancelled.current = true;
          onDone();
        }
      }}
      onBlur={submit}
    />
  );
}

function NewNodeForm({ docRef, parentId, kind, onDone }: Adding & { docRef: DocRef; onDone: () => void }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  // A node's name is its file name: any text becomes a slug, so show it in advance.
  const file = name.trim() ? `${slugify(name)}${kind === 'doc' ? '.md' : '/'}` : '';

  const create = useMutation({
    mutationFn: () => api.post<DocDto>(`${apiBase(docRef)}/nodes`, { parentId, kind, name }),
    onSuccess: (doc) => {
      invalidateTree(queryClient, docRef);
      queryClient.setQueryData(docKey(docRef, doc.id), doc);
      onDone();
      navigate(`${docUrl(docRef, doc.id)}${doc.kind === 'doc' ? '/edit' : ''}`);
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };

  return (
    <form className="new-node" onSubmit={submit}>
      <input
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder={kind === 'doc' ? 'Document name' : 'Folder name'}
        required
        autoFocus
        onKeyDown={(e) => e.key === 'Escape' && onDone()}
      />
      {file && <code className="muted new-node-file">{file}</code>}
      <div className="actions">
        <button className="small" disabled={create.isPending}>
          Create
        </button>
        <button type="button" className="secondary small" onClick={onDone}>
          Cancel
        </button>
      </div>
      {create.error && <p className="error">{create.error.message}</p>}
    </form>
  );
}
