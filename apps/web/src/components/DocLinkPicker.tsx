import { nodeFile, type TreeNodeDto } from '@specforge/shared';
import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { type DocRef, useTree } from '../space';

type Props = { docRef: DocRef; excludeId: string; onPick: (node: TreeNodeDto) => void; onClose: () => void };

// Dialog for picking a document to link: search by title and path, arrows and Enter.
export function DocLinkPicker({ docRef, excludeId, onPick, onClose }: Props) {
  const tree = useTree(docRef);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const list = useRef<HTMLUListElement>(null);

  const q = query.trim().toLowerCase();
  const found = (tree.data ?? [])
    .filter((n) => n.id !== excludeId)
    .filter((n) => !q || n.path.includes(q))
    .sort((a, b) => a.path.localeCompare(b.path));

  useEffect(() => setActive(0), [q]);
  useEffect(() => {
    list.current?.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') setActive((i) => Math.min(i + 1, found.length - 1));
    else if (e.key === 'ArrowUp') setActive((i) => Math.max(i - 1, 0));
    else if (e.key === 'Enter' && found[active]) onPick(found[active]);
    else if (e.key === 'Escape') onClose();
    else return;
    e.preventDefault();
  };

  return (
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <div className="dialog doc-link-picker" role="dialog" aria-label="Link to document" onMouseDown={(e) => e.stopPropagation()}>
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Find a document by title or path"
          aria-label="Search documents"
          autoFocus
        />
        {tree.error && <p className="error">{tree.error.message}</p>}
        {tree.data && !found.length && <p className="muted">Nothing found.</p>}
        <ul ref={list} role="listbox">
          {found.map((n, i) => (
            <li
              key={n.id}
              role="option"
              aria-selected={i === active}
              className={i === active ? 'active' : ''}
              onMouseEnter={() => setActive(i)}
              onClick={() => onPick(n)}
            >
              <span>
                {n.kind === 'folder' ? '📁 ' : ''}
                {n.slug}
              </span>
              <code>{nodeFile(n)}</code>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
