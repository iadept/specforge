import { type DocDto, nodeFile, relativeDocLink } from '@specforge/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Link, useBlocker, useNavigate, useParams } from 'react-router';
import { api, RequestError } from '../api';
import { DocHeader } from '../components/DocCrumbs';
import { DocError } from '../components/DocError';
import { DocLinkPicker } from '../components/DocLinkPicker';
import type { EditorMode, MarkdownEditorHandle } from '../components/MarkdownEditor';
import { TemplatePicker } from '../components/TemplatePicker';
import { apiBase, type DocRef, docKey, docUrl, invalidateTree, useCanEdit, useDoc, useDocRef } from '../space';

const MarkdownEditor = lazy(() => import('../components/MarkdownEditor'));

export function DocEditPage() {
  const { nodeId } = useParams<{ nodeId: string }>();
  const ref = useDocRef();
  const canEdit = useCanEdit(ref);
  const doc = useDoc(ref, nodeId!);

  if (doc.isPending) return <p className="doc">Loading…</p>;
  if (doc.error) return <DocError docRef={ref} nodeId={nodeId!} error={doc.error} />;
  if (!canEdit) {
    return (
      <p className="doc error">This feature is done (merged), so its documents can’t be edited.</p>
    );
  }
  // key: после сохранения форма начинает с новой версии.
  return <EditForm key={doc.data.versionId} docRef={ref} doc={doc.data} />;
}

function EditForm({ docRef, doc }: { docRef: DocRef; doc: DocDto }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [body, setBody] = useState(doc.body);
  const [mode, setMode] = useState<EditorMode>('visual');
  const editor = useRef<MarkdownEditorHandle>(null);
  const [pickingLink, setPickingLink] = useState(false);
  const [pickingTemplate, setPickingTemplate] = useState(false);

  const dirty = body !== doc.body;
  // После сохранения форма сама уходит на страницу документа: этот переход не блокируем.
  const saved = useRef(false);

  // Переход на другую страницу с несохранёнными правками требует подтверждения.
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) => dirty && !saved.current && currentLocation.pathname !== nextLocation.pathname,
  );
  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    if (window.confirm('You have unsaved changes. Leave this page and discard them?')) blocker.proceed();
    else blocker.reset();
  }, [blocker]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const save = useMutation({
    mutationFn: (text: string) =>
      api.patch<DocDto>(`${apiBase(docRef)}/nodes/${doc.id}`, { baseVersionId: doc.versionId, body: text }),
    onSuccess: (result) => {
      saved.current = true;
      queryClient.setQueryData(docKey(docRef, doc.id), result);
      invalidateTree(queryClient, docRef);
      navigate(docUrl(docRef, doc.id));
    },
  });
  const submit = () => save.mutate(editor.current?.flush() ?? body);
  const switchMode = (next: EditorMode) => {
    if (next === mode) return;
    editor.current?.flush();
    setMode(next);
  };
  const conflict = save.error instanceof RequestError && save.error.code === 'version_conflict';

  return (
    <>
      <DocHeader docRef={docRef} nodeId={doc.id} tail="editing" tabs={false}>
        <div className="tabs" role="tablist" aria-label="Editor mode">
          {(['visual', 'source'] as const).map((m) => (
            <button
              key={m}
              role="tab"
              aria-selected={mode === m}
              className={`tab ${mode === m ? 'active' : ''}`}
              onClick={() => switchMode(m)}
            >
              {m === 'visual' ? 'Visual' : 'Source'}
            </button>
          ))}
        </div>
        <button className="secondary" onClick={() => setPickingLink(true)}>
          Link to document
        </button>
        <button className="secondary" onClick={() => setPickingTemplate(true)}>
          Template
        </button>
        <Link
          to={docUrl(docRef, doc.id)}
          className="button secondary"
        >
          Cancel
        </Link>
        <button onClick={submit} disabled={save.isPending}>
          Save
        </button>
      </DocHeader>
      <div className="doc editing">
        {save.error && (
          <p className="error">
            {save.error.message}
            {conflict && ' Your text is not lost yet: copy it before reloading.'}
          </p>
        )}
        <article className="doc-column">
          <div className="editor-body">
            <Suspense fallback={<p className="muted">Loading editor…</p>}>
              <MarkdownEditor
                key={mode}
                ref={editor}
                mode={mode}
                value={body}
                onChange={setBody}
                onDocLink={() => setPickingLink(true)}
                onTemplate={() => setPickingTemplate(true)}
              />
            </Suspense>
          </div>
        </article>
      </div>
      {pickingLink && (
        <DocLinkPicker
          docRef={docRef}
          excludeId={doc.id}
          onClose={() => setPickingLink(false)}
          onPick={(target) => {
            setPickingLink(false);
            editor.current?.insertLink(relativeDocLink(nodeFile(doc), nodeFile(target)), target.slug);
          }}
        />
      )}
      {pickingTemplate && (
        <TemplatePicker
          spaceId={docRef.spaceId}
          onClose={() => setPickingTemplate(false)}
          onPick={(template) => {
            setPickingTemplate(false);
            editor.current?.insertMarkdown(template.body);
          }}
        />
      )}
    </>
  );
}
