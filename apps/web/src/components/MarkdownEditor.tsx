import '@milkdown/crepe/theme/common/style.css';
import '@milkdown/crepe/theme/frame.css';
import { markdown } from '@codemirror/lang-markdown';
import { dropEmptyLineBreaks } from '@specforge/shared';
import { Crepe } from '@milkdown/crepe';
import { toggleLinkCommand } from '@milkdown/kit/component/link-tooltip';
import type { Ctx } from '@milkdown/kit/ctx';
import { commandsCtx, editorViewCtx } from '@milkdown/kit/core';
import {
  clearTextInCurrentBlockCommand,
  linkSchema,
  toggleEmphasisCommand,
  toggleInlineCodeCommand,
  toggleStrongCommand,
  turnIntoTextCommand,
  wrapInBlockquoteCommand,
  wrapInBulletListCommand,
  wrapInHeadingCommand,
  wrapInOrderedListCommand,
} from '@milkdown/kit/preset/commonmark';
import { insertTableCommand, toggleStrikethroughCommand } from '@milkdown/kit/preset/gfm';
import { Fragment, type Mark, type Node as ProseNode, Slice } from '@milkdown/kit/prose/model';
import { Plugin } from '@milkdown/kit/prose/state';
import type { EditorView as ProseView } from '@milkdown/kit/prose/view';
import { $prose, insert } from '@milkdown/kit/utils';
import CodeMirror, { EditorView, keymap, Prec, type ReactCodeMirrorRef } from '@uiw/react-codemirror';
import { type Ref, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { useResolvedTheme } from '../theme';

export type EditorMode = 'visual' | 'source';

// Paste as a link only safe schemes, so javascript: doesn't come in from the clipboard.
const URL_PATTERN = /^(https?:\/\/|mailto:)\S+$/i;

// The link replaces the selection with its text; if the text is the selection itself, it keeps its formatting.
function applyLink(view: ProseView, mark: Mark, text: string) {
  const { from, to, empty } = view.state.selection;
  const tr =
    !empty && text === view.state.doc.textBetween(from, to, ' ')
      ? view.state.tr.addMark(from, to, mark)
      : view.state.tr.insertText(text, from, to).addMark(from, from + text.length, mark);
  view.dispatch(tr.removeStoredMark(mark.type).scrollIntoView());
}

// A heading copied from a page carries font-weight: bold, which turns into a strong mark; a heading is already bold.
function stripHeadingBold(fragment: Fragment): Fragment {
  const nodes: ProseNode[] = [];
  fragment.forEach((node) => {
    if (node.type.name === 'heading') {
      const inline: ProseNode[] = [];
      node.content.forEach((child) => inline.push(child.mark(child.marks.filter((m) => m.type.name !== 'strong'))));
      nodes.push(node.copy(Fragment.fromArray(inline)));
    } else {
      nodes.push(node.isLeaf ? node : node.copy(stripHeadingBold(node.content)));
    }
  });
  return Fragment.fromArray(nodes);
}

// Which formatting toolbar buttons are active now (at the cursor or in the selection).
type ActiveFormats = {
  strong: boolean;
  em: boolean;
  code: boolean;
  strike: boolean;
  heading: number;
  bullet: boolean;
  ordered: boolean;
  quote: boolean;
  table: boolean;
};
const EMPTY_FORMATS: ActiveFormats = {
  strong: false,
  em: false,
  code: false,
  strike: false,
  heading: 0,
  bullet: false,
  ordered: false,
  quote: false,
  table: false,
};

function computeActive(view: ProseView): ActiveFormats {
  const { state } = view;
  const { from, to, $from, empty } = state.selection;
  const markOn = (name: string) => {
    const type = state.schema.marks[name];
    if (!type) return false;
    return empty
      ? Boolean(type.isInSet(state.storedMarks ?? $from.marks()))
      : state.doc.rangeHasMark(from, to, type);
  };
  const formats: ActiveFormats = { ...EMPTY_FORMATS };
  // The block at the cursor and its ancestors: lists and quotes can be nested.
  for (let depth = $from.depth; depth > 0; depth--) {
    const node = $from.node(depth);
    if (node.type.name === 'heading') formats.heading = node.attrs.level;
    else if (node.type.name === 'bullet_list') formats.bullet = true;
    else if (node.type.name === 'ordered_list') formats.ordered = true;
    else if (node.type.name === 'blockquote') formats.quote = true;
    else if (node.type.name === 'table') formats.table = true;
  }
  formats.strong = markOn('strong');
  formats.em = markOn('emphasis');
  formats.code = markOn('inline_code');
  formats.strike = markOn('strikethrough');
  return formats;
}

const docLinkIcon = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M6 2.5h8l4.5 4.5v14.5H6zM7.5 4v16h9.5V8H13V4zM9 11h6v1.5H9zm0 3h6v1.5H9zm0 3h4v1.5H9z"/></svg>`;

// Block formatting icons are the same as in the Crepe slash menu.
const h1Icon = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M19 3H5C3.9 3 3 3.9 3 5V19C3 20.1 3.9 21 5 21H19C20.1 21 21 20.1 21 19V5C21 3.9 20.1 3 19 3ZM19 19H5V5H19V19ZM12 17H14V7H10V9H12V17Z"/></svg>`;
const h2Icon = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M19 3H5C3.9 3 3 3.9 3 5V19C3 20.1 3.9 21 5 21H19C20.1 21 21 20.1 21 19V5C21 3.9 20.1 3 19 3ZM19 19H5V5H19V19ZM15 15H11V13H13C14.1 13 15 12.11 15 11V9C15 7.89 14.1 7 13 7H9V9H13V11H11C9.9 11 9 11.89 9 13V17H15V15Z"/></svg>`;
const h3Icon = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M19 3H5C3.9 3 3 3.9 3 5V19C3 20.1 3.9 21 5 21H19C20.1 21 21 20.1 21 19V5C21 3.9 20.1 3 19 3ZM19 19H5V5H19V19ZM15 15V13.5C15 12.67 14.33 12 13.5 12C14.33 12 15 11.33 15 10.5V9C15 7.89 14.1 7 13 7H9V9H13V11H11V13H13V15H9V17H13C14.1 17 15 16.11 15 15Z"/></svg>`;
const textIcon = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M5 5.5C5 6.33 5.67 7 6.5 7H10.5V17.5C10.5 18.33 11.17 19 12 19C12.83 19 13.5 18.33 13.5 17.5V7H17.5C18.33 7 19 6.33 19 5.5C19 4.67 18.33 4 17.5 4H6.5C5.67 4 5 4.67 5 5.5Z"/></svg>`;
const bulletListIcon = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M4 10.5C3.17 10.5 2.5 11.17 2.5 12C2.5 12.83 3.17 13.5 4 13.5C4.83 13.5 5.5 12.83 5.5 12C5.5 11.17 4.83 10.5 4 10.5ZM4 4.5C3.17 4.5 2.5 5.17 2.5 6C2.5 6.83 3.17 7.5 4 7.5C4.83 7.5 5.5 6.83 5.5 6C5.5 5.17 4.83 4.5 4 4.5ZM4 16.5C3.17 16.5 2.5 17.18 2.5 18C2.5 18.82 3.18 19.5 4 19.5C4.82 19.5 5.5 18.82 5.5 18C5.5 17.18 4.83 16.5 4 16.5ZM8 19H20C20.55 19 21 18.55 21 18C21 17.45 20.55 17 20 17H8C7.45 17 7 17.45 7 18C7 18.55 7.45 19 8 19ZM8 13H20C20.55 13 21 12.55 21 12C21 11.45 20.55 11 20 11H8C7.45 11 7 11.45 7 12C7 12.55 7.45 13 8 13ZM7 6C7 6.55 7.45 7 8 7H20C20.55 7 21 6.55 21 6C21 5.45 20.55 5 20 5H8C7.45 5 7 5.45 7 6Z"/></svg>`;
const orderedListIcon = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M8 7H20C20.55 7 21 6.55 21 6C21 5.45 20.55 5 20 5H8C7.45 5 7 5.45 7 6C7 6.55 7.45 7 8 7ZM20 17H8C7.45 17 7 17.45 7 18C7 18.55 7.45 19 8 19H20C20.55 19 21 18.55 21 18C21 17.45 20.55 17 20 17ZM20 11H8C7.45 11 7 11.45 7 12C7 12.55 7.45 13 8 13H20C20.55 13 21 12.55 21 12C21 11.45 20.55 11 20 11ZM4.5 16H2.5C2.22 16 2 16.22 2 16.5C2 16.78 2.22 17 2.5 17H4V17.5H3.5C3.22 17.5 3 17.72 3 18C3 18.28 3.22 18.5 3.5 18.5H4V19H2.5C2.22 19 2 19.22 2 19.5C2 19.78 2.22 20 2.5 20H4.5C4.78 20 5 19.78 5 19.5V16.5C5 16.22 4.78 16 4.5 16ZM2.5 5H3V7.5C3 7.78 3.22 8 3.5 8C3.78 8 4 7.78 4 7.5V4.5C4 4.22 3.78 4 3.5 4H2.5C2.22 4 2 4.22 2 4.5C2 4.78 2.22 5 2.5 5ZM4.5 10H2.5C2.22 10 2 10.22 2 10.5C2 10.78 2.22 11 2.5 11H3.8L2.12 12.96C2.04 13.05 2 13.17 2 13.28V13.5C2 13.78 2.22 14 2.5 14H4.5C4.78 14 5 13.78 5 13.5C5 13.22 4.78 13 4.5 13H3.2L4.88 11.04C4.96 10.95 5 10.83 5 10.72V10.5C5 10.22 4.78 10 4.5 10Z"/></svg>`;
const quoteIcon = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M7.17 17C7.68 17 8.15 16.71 8.37 16.26L9.79 13.42C9.93 13.14 10 12.84 10 12.53V8C10 7.45 9.55 7 9 7H5C4.45 7 4 7.45 4 8V12C4 12.55 4.45 13 5 13H7L5.97 15.06C5.52 15.95 6.17 17 7.17 17ZM17.17 17C17.68 17 18.15 16.71 18.37 16.26L19.79 13.42C19.93 13.14 20 12.84 20 12.53V8C20 7.45 19.55 7 19 7H15C14.45 7 14 7.45 14 8V12C14 12.55 14.45 13 15 13H17L15.97 15.06C15.52 15.95 16.17 17 17.17 17Z"/></svg>`;
const boldIcon = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M8.85758 18.625C8.4358 18.625 8.07715 18.4772 7.78163 18.1817C7.48613 17.8862 7.33838 17.5275 7.33838 17.1058V6.8942C7.33838 6.47242 7.48613 6.11377 7.78163 5.81825C8.07715 5.52275 8.4358 5.375 8.85758 5.375H12.1999C13.2191 5.375 14.1406 5.69231 14.9643 6.32693C15.788 6.96154 16.1999 7.81603 16.1999 8.89038C16.1999 9.63779 16.0194 10.2471 15.6585 10.7183C15.2976 11.1894 14.9088 11.5314 14.4922 11.7442C15.005 11.9211 15.4947 12.2708 15.9614 12.7933C16.428 13.3157 16.6614 14.0192 16.6614 14.9038C16.6614 16.182 16.1902 17.1217 15.2479 17.723C14.3056 18.3243 13.3563 18.625 12.3999 18.625H8.85758ZM9.4883 16.6327H12.3191C13.1063 16.6327 13.6627 16.4141 13.9884 15.9769C14.314 15.5397 14.4768 15.1205 14.4768 14.7192C14.4768 14.3179 14.314 13.8987 13.9884 13.4615C13.6627 13.0243 13.0909 12.8057 12.273 12.8057H9.4883V16.6327ZM9.4883 10.875H12.0826C12.6903 10.875 13.172 10.7013 13.5278 10.3539C13.8836 10.0064 14.0615 9.59037 14.0615 9.10575C14.0615 8.59035 13.8733 8.16918 13.497 7.84225C13.1207 7.51533 12.6595 7.35188 12.1133 7.35188H9.4883V10.875Z"/></svg>`;
const italicIcon = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M6.29811 18.625C6.04505 18.625 5.83115 18.5375 5.65641 18.3626C5.48166 18.1877 5.39429 17.9736 5.39429 17.7203C5.39429 17.467 5.48166 17.2532 5.65641 17.0788C5.83115 16.9045 6.04505 16.8173 6.29811 16.8173H9.21159L12.452 7.18265H9.53851C9.28545 7.18265 9.07155 7.0952 8.89681 6.9203C8.72206 6.7454 8.63469 6.5313 8.63469 6.278C8.63469 6.02472 8.72206 5.81089 8.89681 5.63652C9.07155 5.46217 9.28545 5.375 9.53851 5.375H16.8847C17.1377 5.375 17.3516 5.46245 17.5264 5.63735C17.7011 5.81225 17.7885 6.02634 17.7885 6.27962C17.7885 6.53293 17.7011 6.74676 17.5264 6.92113C17.3516 7.09548 17.1377 7.18265 16.8847 7.18265H14.2789L11.0385 16.8173H13.6443C13.8973 16.8173 14.1112 16.9048 14.286 17.0797C14.4607 17.2546 14.5481 17.4687 14.5481 17.722C14.5481 17.9752 14.4607 18.1891 14.286 18.3634C14.1112 18.5378 13.8973 18.625 13.6443 18.625H6.29811Z"/></svg>`;
const strikeIcon = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M3.25 13.7404C3.0375 13.7404 2.85938 13.6684 2.71563 13.5246C2.57188 13.3808 2.5 13.2026 2.5 12.99C2.5 12.7774 2.57188 12.5993 2.71563 12.4558C2.85938 12.3122 3.0375 12.2404 3.25 12.2404H20.75C20.9625 12.2404 21.1406 12.3123 21.2843 12.4561C21.4281 12.5999 21.5 12.7781 21.5 12.9907C21.5 13.2033 21.4281 13.3814 21.2843 13.525C21.1406 13.6686 20.9625 13.7404 20.75 13.7404H3.25ZM10.9423 10.2596V6.62495H6.5673C6.2735 6.62495 6.02377 6.52201 5.8181 6.31613C5.61245 6.11026 5.50963 5.86027 5.50963 5.56615C5.50963 5.27205 5.61245 5.02083 5.8181 4.8125C6.02377 4.60417 6.2735 4.5 6.5673 4.5H17.4423C17.7361 4.5 17.9858 4.60294 18.1915 4.80883C18.3971 5.01471 18.5 5.2647 18.5 5.5588C18.5 5.85292 18.3971 6.10413 18.1915 6.31245C17.9858 6.52078 17.7361 6.62495 17.4423 6.62495H13.0673V10.2596H10.9423ZM10.9423 15.7211H13.0673V18.4423C13.0673 18.7361 12.9643 18.9858 12.7584 19.1915C12.5526 19.3971 12.3026 19.5 12.0085 19.5C11.7144 19.5 11.4631 19.3962 11.2548 19.1887C11.0465 18.9811 10.9423 18.7291 10.9423 18.4327V15.7211Z"/></svg>`;
const codeIcon = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M9.4 16.6L4.8 12L9.4 7.4L8 6L2 12L8 18L9.4 16.6ZM14.6 16.6L19.2 12L14.6 7.4L16 6L22 12L16 18L14.6 16.6Z"/></svg>`;
const linkIcon = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M17.0385 19.5003V16.5388H14.0769V15.0388H17.0385V12.0773H18.5384V15.0388H21.5V16.5388H18.5384V19.5003H17.0385ZM10.8077 16.5388H7.03845C5.78282 16.5388 4.7125 16.0963 3.8275 15.2114C2.9425 14.3266 2.5 13.2564 2.5 12.0009C2.5 10.7454 2.9425 9.67504 3.8275 8.78979C4.7125 7.90454 5.78282 7.46191 7.03845 7.46191H10.8077V8.96186H7.03845C6.1987 8.96186 5.48235 9.25834 4.8894 9.85129C4.29645 10.4442 3.99998 11.1606 3.99998 12.0003C3.99998 12.8401 4.29645 13.5564 4.8894 14.1494C5.48235 14.7423 6.1987 15.0388 7.03845 15.0388H10.8077V16.5388ZM8.25 12.7503V11.2504H15.75V12.7503H8.25ZM21.5 12.0003H20C20 11.1606 19.7035 10.4442 19.1106 9.85129C18.5176 9.25834 17.8013 8.96186 16.9615 8.96186H13.1923V7.46191H16.9615C18.2171 7.46191 19.2875 7.90441 20.1725 8.78939C21.0575 9.67439 21.5 10.7447 21.5 12.0003Z"/></svg>`;
const tableIcon = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M20 3H5C3.9 3 3 3.9 3 5V19C3 20.1 3.9 21 5 21H20C21.1 21 22 20.1 22 19V5C22 3.9 21.1 3 20 3ZM20 5V8H5V5H20ZM15 19H10V10H15V19ZM5 10H8V19H5V10ZM17 19V10H20V19H17Z"/></svg>`;

const templateIcon = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M4 3.5h16v5H4zM5.5 5v2h13V5zM4 10.5h7v10H4zm1.5 1.5v7h4v-7zM13 10.5h7V12h-7zm0 3.5h7v1.5h-7zm0 3.5h5V19h-5z"/></svg>`;

// Cmd/Ctrl+K and pasting an address over a selection create a link in visual mode.
const linkShortcuts = $prose(
  (ctx) =>
    new Plugin({
      props: {
        transformPasted: (slice) => new Slice(stripHeadingBold(slice.content), slice.openStart, slice.openEnd),
        handleKeyDown: (_, event) => {
          // code, not key: the shortcut must also work in the Russian layout.
          if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey || event.code !== 'KeyK') return false;
          event.preventDefault();
          return ctx.get(commandsCtx).call(toggleLinkCommand.key);
        },
        // A DOM handler, not handlePaste: otherwise Milkdown's clipboard intercepts the paste first.
        handleDOMEvents: {
          paste: (view, event) => {
            const text = event.clipboardData?.getData('text/plain').trim() ?? '';
            if (!URL_PATTERN.test(text) || view.state.selection.$from.parent.type.spec.code) return false;
            event.preventDefault();
            // Over a selection the address links the selected text; otherwise the address itself is inserted.
            const { from, to, empty } = view.state.selection;
            const label = empty ? text : view.state.doc.textBetween(from, to, ' ');
            applyLink(view, linkSchema.type(ctx).create({ href: text }), label);
            return true;
          },
        },
      },
    }),
);

// Same for the source: selected text becomes [text](address).
const sourceLinks = [
  Prec.high(
    keymap.of([
      {
        key: 'Mod-k',
        run: (view) => {
          const { from, to } = view.state.selection.main;
          const text = view.state.sliceDoc(from, to);
          // The cursor lands on the address.
          const anchor = from + text.length + 3;
          view.dispatch({ changes: { from, to, insert: `[${text}]()` }, selection: { anchor } });
          return true;
        },
      },
    ]),
  ),
  EditorView.domEventHandlers({
    paste: (event, view) => {
      const url = event.clipboardData?.getData('text/plain').trim() ?? '';
      const { from, to, empty } = view.state.selection.main;
      if (empty || !URL_PATTERN.test(url)) return false;
      const insert = `[${view.state.sliceDoc(from, to)}](${url})`;
      view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length } });
      return true;
    },
  }),
];

// The visual editor reports changes with a delay; before saving or switching modes
// take the text directly via flush(). insertLink and insertMarkdown insert at the cursor.
// selectedText is the plain text of the selection: the default text of a new link.
export type MarkdownEditorHandle = {
  flush: () => string | null;
  selectedText: () => string;
  insertLink: (href: string, text: string) => void;
  insertMarkdown: (markdown: string) => void;
};

type Props = {
  value: string;
  onChange: (value: string) => void;
  mode: EditorMode;
  // The "Link to document" item in the visual editor menu: open the document picker.
  onDocLink?: () => void;
  // The "Templates" button in the formatting toolbar: open the project's template list.
  onTemplate?: () => void;
  ref?: Ref<MarkdownEditorHandle>;
};

// Modes don't sync live: switching recreates the editor with the current Markdown.
export default function MarkdownEditor({ value, onChange, mode, onDocLink, onTemplate, ref }: Props) {
  return mode === 'visual' ? (
    <VisualEditor initial={value} onChange={onChange} onDocLink={onDocLink} onTemplate={onTemplate} handle={ref} />
  ) : (
    <SourceEditor value={value} onChange={onChange} handle={ref} />
  );
}

function SourceEditor({
  value,
  onChange,
  handle,
}: {
  value: string;
  onChange: (value: string) => void;
  handle?: Ref<MarkdownEditorHandle>;
}) {
  const cm = useRef<ReactCodeMirrorRef>(null);
  const theme = useResolvedTheme();

  useImperativeHandle(handle, () => ({
    flush: () => null,
    selectedText: () => {
      const view = cm.current?.view;
      if (!view) return '';
      const { from, to } = view.state.selection.main;
      return view.state.sliceDoc(from, to);
    },
    insertLink: (href, text) => {
      const view = cm.current?.view;
      if (!view) return;
      const { from, to } = view.state.selection.main;
      const selected = view.state.sliceDoc(from, to);
      // The selection itself stays as is (with its Markdown); other text is escaped.
      const label = from !== to && text === selected ? selected : text.replace(/[[\]]/g, '\\$&');
      const insert = `[${label}](${href})`;
      view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, scrollIntoView: true });
      view.focus();
    },
    insertMarkdown: (markdown) => {
      const view = cm.current?.view;
      if (!view) return;
      const { from, to } = view.state.selection.main;
      view.dispatch({ changes: { from, to, insert: markdown }, selection: { anchor: from + markdown.length }, scrollIntoView: true });
      view.focus();
    },
  }));

  return (
    <CodeMirror
      ref={cm}
      value={value}
      onChange={onChange}
      extensions={[markdown(), EditorView.lineWrapping, sourceLinks]}
      // The default syntax highlighting is for a light background: in the dark theme links and addresses come out dark blue.
      theme={theme}
      minHeight="420px"
      className="source-editor"
    />
  );
}

function VisualEditor({
  initial,
  onChange,
  onDocLink,
  onTemplate,
  handle,
}: {
  initial: string;
  onChange: (value: string) => void;
  onDocLink?: () => void;
  onTemplate?: () => void;
  handle?: Ref<MarkdownEditorHandle>;
}) {
  const root = useRef<HTMLDivElement>(null);
  const crepeRef = useRef<Crepe | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onDocLinkRef = useRef(onDocLink);
  onDocLinkRef.current = onDocLink;
  const [active, setActive] = useState<ActiveFormats>(EMPTY_FORMATS);
  const activeRef = useRef(setActive);
  activeRef.current = setActive;

  // Run an editor command; the selection isn't lost because the toolbar
  // buttons cancel mousedown (see ToolButton).
  const run = (fn: (ctx: Ctx) => void) => crepeRef.current?.editor.action(fn);

  useImperativeHandle(handle, () => ({
    flush: () => {
      const raw = crepeRef.current?.getMarkdown();
      if (raw === undefined) return null;
      const md = dropEmptyLineBreaks(raw);
      onChangeRef.current(md);
      return md;
    },
    selectedText: () => {
      let text = '';
      crepeRef.current?.editor.action((ctx) => {
        const { state } = ctx.get(editorViewCtx);
        text = state.doc.textBetween(state.selection.from, state.selection.to, ' ');
      });
      return text;
    },
    insertLink: (href, text) => {
      crepeRef.current?.editor.action((ctx) => {
        const view = ctx.get(editorViewCtx);
        applyLink(view, linkSchema.type(ctx).create({ href }), text);
        view.focus();
      });
    },
    insertMarkdown: (markdown) => {
      crepeRef.current?.editor.action((ctx) => {
        insert(markdown)(ctx);
        ctx.get(editorViewCtx).focus();
      });
    },
  }));

  useEffect(() => {
    const docLinkItem = { label: 'Link to document', icon: docLinkIcon };
    const crepe = new Crepe({
      root: root.current,
      defaultValue: initial,
      // Attachments and formulas will come with _assets/ support in git.
      // No floating toolbar at the selection: formatting is in the sticky toolbar above the editor.
      features: {
        [Crepe.Feature.ImageBlock]: false,
        [Crepe.Feature.Latex]: false,
        [Crepe.Feature.AI]: false,
        [Crepe.Feature.Toolbar]: false,
      },
      featureConfigs: {
        [Crepe.Feature.Placeholder]: { text: 'Start writing…' },
        [Crepe.Feature.LinkTooltip]: { inputPlaceholder: 'Paste a link…' },
        [Crepe.Feature.BlockEdit]: {
          buildMenu: (builder) =>
            builder.getGroup('advanced').addItem('doc-link', {
              ...docLinkItem,
              onRun: (ctx) => {
                // Remove the typed "/…" command and open the document picker.
                ctx.get(commandsCtx).call(clearTextInCurrentBlockCommand.key);
                onDocLinkRef.current?.();
              },
            }),
        },
      },
    });
    // Active button highlight: the tracker reports formatting state on every selection change.
    const selectionTracker = $prose(
      () =>
        new Plugin({
          view: (view) => ({
            update: (v) => activeRef.current(computeActive(v)),
          }),
        }),
    );
    crepe.editor.use(linkShortcuts);
    crepe.editor.use(selectionTracker);
    crepe.on((listener) => listener.markdownUpdated((_, md) => onChangeRef.current(dropEmptyLineBreaks(md))));
    const ready = crepe.create().then(() => {
      crepeRef.current = crepe;
    });
    return () => {
      crepeRef.current = null;
      void ready.then(() => crepe.destroy());
    };
    // initial is read only when the editor is created.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="visual-editor-wrap">
      <div className="editor-toolbar">
        <ToolButton icon={boldIcon} label="Bold" on={active.strong} onClick={() => run((ctx) => ctx.get(commandsCtx).call(toggleStrongCommand.key))} />
        <ToolButton icon={italicIcon} label="Italic" on={active.em} onClick={() => run((ctx) => ctx.get(commandsCtx).call(toggleEmphasisCommand.key))} />
        <ToolButton icon={strikeIcon} label="Strikethrough" on={active.strike} onClick={() => run((ctx) => ctx.get(commandsCtx).call(toggleStrikethroughCommand.key))} />
        <ToolButton icon={codeIcon} label="Inline code" on={active.code} onClick={() => run((ctx) => ctx.get(commandsCtx).call(toggleInlineCodeCommand.key))} />
        <ToolButton icon={linkIcon} label="Link (⌘K)" onClick={() => run((ctx) => ctx.get(commandsCtx).call(toggleLinkCommand.key))} />
        <ToolButton icon={docLinkIcon} label="Link to document" onClick={() => onDocLinkRef.current?.()} />
        <span className="divider" />
        <ToolButton icon={h1Icon} label="Heading 1" on={active.heading === 1} onClick={() => run((ctx) => ctx.get(commandsCtx).call(wrapInHeadingCommand.key, 1))} />
        <ToolButton icon={h2Icon} label="Heading 2" on={active.heading === 2} onClick={() => run((ctx) => ctx.get(commandsCtx).call(wrapInHeadingCommand.key, 2))} />
        <ToolButton icon={h3Icon} label="Heading 3" on={active.heading === 3} onClick={() => run((ctx) => ctx.get(commandsCtx).call(wrapInHeadingCommand.key, 3))} />
        <ToolButton
          icon={textIcon}
          label="Plain text"
          on={!active.heading && !active.bullet && !active.ordered && !active.quote}
          onClick={() => run((ctx) => ctx.get(commandsCtx).call(turnIntoTextCommand.key))}
        />
        <span className="divider" />
        <ToolButton icon={bulletListIcon} label="Bullet list" on={active.bullet} onClick={() => run((ctx) => ctx.get(commandsCtx).call(wrapInBulletListCommand.key))} />
        <ToolButton icon={orderedListIcon} label="Numbered list" on={active.ordered} onClick={() => run((ctx) => ctx.get(commandsCtx).call(wrapInOrderedListCommand.key))} />
        <ToolButton icon={quoteIcon} label="Quote" on={active.quote} onClick={() => run((ctx) => ctx.get(commandsCtx).call(wrapInBlockquoteCommand.key))} />
        <span className="divider" />
        {/* A 3×3 table with a header row at the cursor. */}
        <ToolButton icon={tableIcon} label="Table" on={active.table} onClick={() => run((ctx) => ctx.get(commandsCtx).call(insertTableCommand.key, { row: 3, col: 3 }))} />
        {onTemplate && (
          <>
            <span className="divider" />
            <ToolButton icon={templateIcon} label="Templates" onClick={onTemplate} />
          </>
        )}
      </div>
      <div ref={root} className="visual-editor" />
    </div>
  );
}

// Formatting toolbar button. onMouseDown is cancelled so the selection
// stays in the editor between the press and the command.
function ToolButton({ icon, label, on, onClick }: { icon: string; label: string; on?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      className={on ? 'active' : undefined}
      aria-pressed={on}
      title={label}
      aria-label={label}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      <span className="icon" dangerouslySetInnerHTML={{ __html: icon }} />
    </button>
  );
}
