import type { TemplateBody, TemplateDto } from '@specforge/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { api } from '../api';
import { templatesKey, useTemplates } from '../space';
import { PlusIcon } from './Icons';
import type { EditorMode, MarkdownEditorHandle } from './MarkdownEditor';

const MarkdownEditor = lazy(() => import('./MarkdownEditor'));

// «new» — форма нового шаблона; null — ничего не выбрано.
type Selected = string | 'new' | null;

// Шаблоны проекта в настройках: слева список, справа выбранный шаблон.
export function ProjectTemplates({ spaceId }: { spaceId: string }) {
  const templates = useTemplates(spaceId);
  // ?template=<id> открывает шаблон сразу (ссылка со страницы всех шаблонов).
  const [params, setParams] = useSearchParams();
  const selected: Selected = params.get('template');
  const select = (next: Selected) =>
    setParams(
      (prev) => {
        const p = new URLSearchParams(prev);
        if (next) p.set('template', next);
        else p.delete('template');
        return p;
      },
      { replace: true },
    );

  const list = templates.data ?? [];
  const current = list.find((t) => t.id === selected);

  return (
    <div className="templates-layout">
      <aside className="card templates-list">
        <header className="card-header">
          <h2>Templates</h2>
          <button className="secondary small" onClick={() => select('new')}>
            <PlusIcon />
            New
          </button>
        </header>
        {templates.isPending && <p className="muted">Loading…</p>}
        {templates.error && <p className="error">{templates.error.message}</p>}
        {templates.data && !list.length && <p className="muted">No templates yet.</p>}
        <ul>
          {list.map((t) => (
            <li key={t.id}>
              <button className={`templates-item ${t.id === selected ? 'active' : ''}`} aria-pressed={t.id === selected} onClick={() => select(t.id)}>
                {t.name}
              </button>
            </li>
          ))}
        </ul>
      </aside>
      <section className="card templates-content">
        {selected === 'new' ? (
          <TemplateForm key="new" spaceId={spaceId} onSaved={(t) => select(t.id)} onDeleted={() => select(null)} />
        ) : current ? (
          <TemplateForm key={current.id} spaceId={spaceId} template={current} onSaved={() => {}} onDeleted={() => select(null)} />
        ) : (
          <p className="muted">
            {templates.data && selected ? 'This template no longer exists.' : 'Choose a template or create a new one. Templates are inserted into a document at the cursor from the editor toolbar.'}
          </p>
        )}
      </section>
    </div>
  );
}

// Новый (template не задан) или существующий шаблон: название и Markdown.
function TemplateForm({
  spaceId,
  template,
  onSaved,
  onDeleted,
}: {
  spaceId: string;
  template?: TemplateDto;
  onSaved: (t: TemplateDto) => void;
  onDeleted: () => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(template?.name ?? '');
  const [body, setBody] = useState(template?.body ?? '');
  const [mode, setMode] = useState<EditorMode>('visual');
  const editor = useRef<MarkdownEditorHandle>(null);
  const base = `/spaces/${spaceId}/templates`;

  const save = useMutation({
    mutationFn: (values: TemplateBody) =>
      template ? api.patch<TemplateDto>(`${base}/${template.id}`, values) : api.post<TemplateDto>(base, values),
    onSuccess: (saved) => {
      // Сразу в списке, чтобы новый шаблон открылся без ожидания перезапроса.
      queryClient.setQueryData<TemplateDto[]>(templatesKey(spaceId), (old) => old && [...old.filter((t) => t.id !== saved.id), saved].sort((a, b) => a.name.localeCompare(b.name)));
      queryClient.invalidateQueries({ queryKey: templatesKey(spaceId) });
      queryClient.invalidateQueries({ queryKey: ['templates'] });
      onSaved(saved);
    },
  });
  const remove = useMutation({
    mutationFn: () => api.delete(`${base}/${template!.id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: templatesKey(spaceId) });
      queryClient.invalidateQueries({ queryKey: ['templates'] });
      onDeleted();
    },
  });

  const dirty = !template || name !== template.name || body !== template.body;
  // Визуальный редактор отдаёт текст с задержкой: перед сохранением и сменой режима забираем его напрямую.
  const submit = () => save.mutate({ name, body: editor.current?.flush() ?? body });
  const switchMode = (next: EditorMode) => {
    if (next === mode) return;
    editor.current?.flush();
    setMode(next);
  };
  const confirmDelete = () => {
    if (window.confirm(`Delete the template “${template!.name}”? Documents that used it don’t change.`)) remove.mutate();
  };

  return (
    // Не <form>: кнопки внутри визуального редактора не должны отправлять форму.
    <div className="template-form">
      <label>
        Name
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && name.trim() && submit()}
          placeholder="Use case"
          autoFocus={!template}
        />
      </label>
      <div className="template-field">
        <div className="template-field-header">
          Template
          <div className="tabs" role="tablist" aria-label="Editor mode">
            {(['visual', 'source'] as const).map((m) => (
              <button key={m} type="button" role="tab" aria-selected={mode === m} className={`tab ${mode === m ? 'active' : ''}`} onClick={() => switchMode(m)}>
                {m === 'visual' ? 'Visual' : 'Source'}
              </button>
            ))}
          </div>
        </div>
        <div className="template-editor">
          <Suspense fallback={<p className="muted">Loading editor…</p>}>
            <MarkdownEditor key={mode} ref={editor} mode={mode} value={body} onChange={setBody} />
          </Suspense>
        </div>
      </div>
      {save.error && <p className="error">{save.error.message}</p>}
      {remove.error && <p className="error">{remove.error.message}</p>}
      {save.isSuccess && !dirty && <p className="muted">Saved.</p>}
      <div className="actions">
        <button onClick={submit} disabled={save.isPending || !dirty || !name.trim()}>{template ? 'Save' : 'Create template'}</button>
        {template && (
          <button type="button" className="danger-ghost" onClick={confirmDelete} disabled={remove.isPending}>
            Delete
          </button>
        )}
      </div>
    </div>
  );
}
