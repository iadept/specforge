import { dropEmptyLineBreaks } from '@specforge/shared';
import ReactMarkdown, { type Components } from 'react-markdown';
import { Link } from 'react-router';
import remarkGfm from 'remark-gfm';

// linkTo turns a link to another document into a page address: a string opens it in the app,
// null means no such document, undefined means a regular link.
type Props = { children: string; linkTo?: (href: string) => string | null | undefined };

// react-markdown doesn't render raw HTML, so no separate sanitizing is needed.
export function Markdown({ children, linkTo }: Props) {
  // Documents saved before the editor cleanup may contain "<br />" lines instead of empty paragraphs.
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
