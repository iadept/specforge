import { dropEmptyLineBreaks } from '@specforge/shared';
import ReactMarkdown, { type Components } from 'react-markdown';
import { Link } from 'react-router';
import remarkGfm from 'remark-gfm';

// linkTo превращает ссылку на другой документ в адрес страницы: строка — открыть в приложении,
// null — документа нет, undefined — обычная ссылка.
type Props = { children: string; linkTo?: (href: string) => string | null | undefined };

// Сырой HTML react-markdown не рендерит, поэтому отдельная санитизация не нужна.
export function Markdown({ children, linkTo }: Props) {
  // Документы, сохранённые до очистки в редакторе, могут содержать строки «<br />» вместо пустых абзацев.
  const text = dropEmptyLineBreaks(children);
  if (!text.trim()) return <p className="muted">This document is empty.</p>;

  const components: Components = {
    a: ({ href = '', children: text }) => {
      const to = linkTo?.(href);
      if (to) return <Link to={to}>{text}</Link>;
      if (to === null)
        return (
          <span className="broken-link" title={`Document not found: ${href}`}>
            {text}
          </span>
        );
      return <a href={href}>{text}</a>;
    },
  };

  return (
    <div className="markdown">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  );
}
