import { type DocDto, type NodeKind, slugify, type TreeNodeDto } from '@specforge/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type CSSProperties, type DragEvent, type FormEvent, useState } from 'react';
import { NavLink, useNavigate } from 'react-router';
import { api } from '../api';
import { apiBase, type DocRef, docKey, docUrl, invalidateTree, useFeature, useTree } from '../space';
import { ChangeMark } from './Badges';
import { ChevronIcon, DocIcon, DocPlusIcon, FolderIcon, FolderOpenIcon, FolderPlusIcon } from './Icons';

// Куда и что добавляем: parentId null — в корень.
type Adding = { parentId: string | null; kind: NodeKind };

// Перенести можно в корень или в папку: не в себя, не в своего потомка и не туда, где узел уже лежит.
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
      queryClient.setQueryData(docKey(docRef, doc.id), doc);
      onMoved(doc);
    },
  });
}

export function DocTree({ docRef, canEdit }: { docRef: DocRef; canEdit: boolean }) {
  const tree = useTree(docRef);
  // В черновике фичи у изменённых узлов стоит знак правки.
  const feature = useFeature(docRef.spaceId, docRef.featureId);
  const changes = new Map(feature.data?.changes.map((c) => [c.nodeId, c.op]));
  // По умолчанию все папки свёрнуты.
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState('');
  // undefined — форма закрыта.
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

  // Поиск по пути: остаются подходящие узлы и папки на пути к ним, найденное показываем раскрытым.
  const q = query.trim().toLowerCase();
  const shown = new Set<string>();
  if (q) {
    for (const n of tree.data ?? []) {
      if (!n.path.toLowerCase().includes(q)) continue;
      for (let cur: TreeNodeDto | undefined = n; cur && !shown.has(cur.id); cur = cur.parentId ? byId.get(cur.parentId) : undefined) shown.add(cur.id);
    }
  }
  const isOpen = (id: string) => (q ? true : expanded.has(id));
  const folders = (tree.data ?? []).filter((n) => n.kind === 'folder');
  const allExpanded = folders.length > 0 && folders.every((f) => expanded.has(f.id));

  // Перетаскивание: узел держим в состоянии — Safari не отдаёт dataTransfer.getData() в dragover.
  const [dragged, setDragged] = useState<TreeNodeDto | undefined>(undefined);
  // Папка под курсором; null — корень, undefined — бросать некуда.
  const [dropTarget, setDropTarget] = useState<string | null | undefined>(undefined);
  const drop = useMoveNode(docRef, (doc) => expand(doc.parentId));
  const endDrag = () => {
    setDragged(undefined);
    setDropTarget(undefined);
  };

  const dragProps = (n: TreeNodeDto) =>
    canEdit
      ? {
          draggable: true,
          onDragStart: (e: DragEvent) => {
            // Без setData Safari перетаскивание не начинает.
            e.dataTransfer.setData('text/plain', n.path);
            e.dataTransfer.effectAllowed = 'move';
            close();
            drop.reset();
            setDragged(n);
          },
          onDragEnd: endDrag,
        }
      : {};

  // Бросок на документ — в его папку. Строки не пускают событие выше, иначе секция примет его как перенос в корень.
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

  // Отступ уровня задаётся внутри строки, чтобы подсветка наведения и выбора шла во всю ширину панели.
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
                aria-label={isOpen(n.id) ? 'Collapse' : 'Expand'}
                aria-expanded={isOpen(n.id)}
              >
                <ChevronIcon />
              </button>
            ) : (
              <span className="tree-toggle" />
            )}
            <NavLink to={docUrl(docRef, n.id)} className="tree-link" end {...dragProps(n)}>
              {n.kind === 'doc' ? <DocIcon /> : isOpen(n.id) ? <FolderOpenIcon /> : <FolderIcon />}
              <span>{n.slug}</span>
            </NavLink>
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
      className={`sidebar-group ${dragged && dropTarget === null ? 'drop-root' : ''}`}
      {...(dragged && dropProps(null))}
      onDragLeave={(e) => {
        // Курсор ушёл из дерева совсем: подсветку снимаем.
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropTarget(undefined);
      }}
    >
      <div className="sidebar-group-header">
        <span>Documentation</span>
        {canEdit && (
          <span className="actions">
            <AddButtons onAdd={(kind) => setAdding({ parentId: null, kind })} />
          </span>
        )}
      </div>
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
      </div>
      {adding?.parentId === null && <NewNodeForm key={adding.kind} docRef={docRef} {...adding} onDone={close} />}
      {tree.isPending && <p className="muted">Loading…</p>}
      {tree.error && <p className="error">{tree.error.message}</p>}
      {drop.error && <p className="error">{drop.error.message}</p>}
      {tree.data?.length === 0 && <p className="muted">No documents yet.</p>}
      {q && tree.data && !shown.size && <p className="muted">Nothing found.</p>}
      {renderLevel(null)}
    </section>
  );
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

function NewNodeForm({ docRef, parentId, kind, onDone }: Adding & { docRef: DocRef; onDone: () => void }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  // Имя узла — имя файла: любой текст превращается в slug, его и покажем заранее.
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
