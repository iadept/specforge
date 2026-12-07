import type { TemplateDto } from '@specforge/shared';
import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useTemplates } from '../space';

type Props = { spaceId: string; onPick: (template: TemplateDto) => void; onClose: () => void };

// Dialog for picking a project template: search by name, arrows and Enter. The chosen one is inserted at the cursor.
export function TemplatePicker({ spaceId, onPick, onClose }: Props) {
  const templates = useTemplates(spaceId);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const list = useRef<HTMLUListElement>(null);

  const q = query.trim().toLowerCase();
  const found = (templates.data ?? []).filter((t) => !q || t.name.toLowerCase().includes(q));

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
      <div className="dialog doc-link-picker" role="dialog" aria-label="Insert template" onMouseDown={(e) => e.stopPropagation()}>
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Find a template by name"
          aria-label="Search templates"
          autoFocus
        />
        {templates.error && <p className="error">{templates.error.message}</p>}
        {templates.data && !templates.data.length && (
          <p className="muted">
            This project has no templates yet. Add them in{' '}
            <Link to={`/spaces/${spaceId}/edit?tab=templates`} onClick={onClose}>
              project settings
            </Link>
            .
          </p>
        )}
        {templates.data && templates.data.length > 0 && !found.length && <p className="muted">Nothing found.</p>}
        <ul ref={list} role="listbox">
          {found.map((t, i) => (
            <li
              key={t.id}
              role="option"
              aria-selected={i === active}
              className={i === active ? 'active' : ''}
              onMouseEnter={() => setActive(i)}
              onClick={() => onPick(t)}
            >
              <span>{t.name}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
