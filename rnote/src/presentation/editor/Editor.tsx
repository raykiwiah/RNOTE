import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useEditor, EditorContent, BubbleMenu, type Editor as TiptapEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Placeholder from '@tiptap/extension-placeholder';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import LinkExtension from '@tiptap/extension-link';
import Image from '@tiptap/extension-image';
import Details from '@tiptap/extension-details';
import DetailsSummary from '@tiptap/extension-details-summary';
import DetailsContent from '@tiptap/extension-details-content';
import { AnimatePresence } from 'framer-motion';
import { Bold, Italic, Strikethrough, Code, Link as LinkIcon, Unlink } from 'lucide-react';
import type { RichDoc } from '@domain/blocks';
import { sanitizeUrl, sanitizeImageSrc } from '@domain/shared/url';
import { SLASH_COMMANDS, filterCommands, type SlashCommand } from './commands';
import { SlashMenu } from './SlashMenu';
import { Callout } from './extensions/Callout';
import { cn } from '../lib/cn';

interface EditorProps {
  initialContent: RichDoc;
  onChange: (doc: RichDoc) => void;
  editable?: boolean;
}

interface SlashState {
  open: boolean;
  query: string;
  index: number;
  items: SlashCommand[];
  range: { from: number; to: number } | null;
  x: number;
  y: number;
}

const CLOSED: SlashState = {
  open: false,
  query: '',
  index: 0,
  items: SLASH_COMMANDS,
  range: null,
  x: 0,
  y: 0,
};

/**
 * The RNOTE block editor. Built on Tiptap/ProseMirror for a rock-solid
 * contenteditable model, with a bespoke, dependency-free "/" command menu:
 * detection reads the current text block, positioning uses ProseMirror's caret
 * coordinates, and navigation is routed through `handleKeyDown` so Enter selects
 * a block instead of leaking a newline.
 */
export function Editor({ initialContent, onChange, editable = true }: EditorProps): JSX.Element {
  const editorRef = useRef<TiptapEditor | null>(null);
  const [slash, setSlash] = useState<SlashState>(CLOSED);
  const slashRef = useRef<SlashState>(slash);
  useEffect(() => {
    slashRef.current = slash;
  }, [slash]);

  // Inline link editor (shown inside the bubble menu, replacing window.prompt).
  const [linkEditing, setLinkEditing] = useState(false);
  const [linkValue, setLinkValue] = useState('');
  const linkEditingRef = useRef(false);
  const linkInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    linkEditingRef.current = linkEditing;
    if (linkEditing) requestAnimationFrame(() => linkInputRef.current?.select());
  }, [linkEditing]);

  const refreshSlash = useCallback((editor: TiptapEditor) => {
    const { selection } = editor.state;
    if (!selection.empty || !selection.$from.parent.isTextblock) {
      if (slashRef.current.open) setSlash((s) => ({ ...s, open: false }));
      return;
    }
    const $from = selection.$from;
    const textBefore = $from.parent.textBetween(0, $from.parentOffset, '\n', '￼');
    const match = /(?:^|\s)\/(\w*)$/.exec(textBefore);
    if (!match) {
      if (slashRef.current.open) setSlash((s) => ({ ...s, open: false }));
      return;
    }

    const query = match[1] ?? '';
    const items = filterCommands(query);
    const from = selection.from - (query.length + 1);
    const coords = editor.view.coordsAtPos(selection.from);
    setSlash((prev) => {
      const sameQuery = prev.open && prev.query === query;
      const index = sameQuery ? Math.min(prev.index, Math.max(0, items.length - 1)) : 0;
      return { open: true, query, items, index, range: { from, to: selection.from }, x: coords.left, y: coords.bottom };
    });
  }, []);

  const choose = useCallback(
    (index: number) => {
      const editor = editorRef.current;
      const state = slashRef.current;
      const command = state.items[index];
      if (!editor || !state.range || !command) return;
      editor.chain().focus().deleteRange(state.range).run();
      command.run(editor);
      setSlash((s) => ({ ...s, open: false }));
    },
    [],
  );

  const handleKeyDown = useCallback(
    (event: KeyboardEvent): boolean => {
      const state = slashRef.current;
      if (!state.open || state.items.length === 0) return false;
      const count = state.items.length;
      switch (event.key) {
        case 'ArrowDown':
          setSlash((s) => ({ ...s, index: (s.index + 1) % count }));
          return true;
        case 'ArrowUp':
          setSlash((s) => ({ ...s, index: (s.index - 1 + count) % count }));
          return true;
        case 'Enter':
        case 'Tab':
          choose(state.index);
          return true;
        case 'Escape':
          setSlash((s) => ({ ...s, open: false }));
          return true;
        default:
          return false;
      }
    },
    [choose],
  );

  const editor = useEditor({
    editable,
    extensions: [
      StarterKit.configure({ heading: { levels: [1, 2, 3] } }),
      TaskList,
      TaskItem.configure({ nested: true }),
      Callout,
      Details.configure({ persist: true, HTMLAttributes: { class: 'rn-toggle' } }),
      DetailsSummary,
      DetailsContent,
      // Sanitize href at render so a malicious `javascript:`/`data:` link from an
      // imported backup or pasted HTML can never reach the DOM (stored-XSS guard).
      LinkExtension.extend({
        addAttributes() {
          return {
            ...this.parent?.(),
            href: {
              default: null,
              parseHTML: (el) => el.getAttribute('href'),
              renderHTML: (attrs) => {
                const safe = sanitizeUrl(attrs.href);
                return safe ? { href: safe } : {};
              },
            },
          };
        },
      }).configure({
        openOnClick: false,
        autolink: true,
        protocols: ['http', 'https', 'mailto', 'tel'],
        HTMLAttributes: { rel: 'noopener noreferrer nofollow', target: '_blank' },
      }),
      Image.extend({
        addAttributes() {
          return {
            ...this.parent?.(),
            src: {
              default: null,
              parseHTML: (el) => el.getAttribute('src'),
              renderHTML: (attrs) => {
                const safe = sanitizeImageSrc(attrs.src);
                return safe ? { src: safe } : {};
              },
            },
          };
        },
      }).configure({ HTMLAttributes: { class: 'rn-image' } }),
      Placeholder.configure({
        placeholder: ({ node }) =>
          node.type.name === 'heading' ? 'Heading' : "Write, or press '/' for commands…",
      }),
    ],
    content: initialContent,
    editorProps: {
      attributes: { class: 'focus:outline-none', spellcheck: 'true' },
      handleKeyDown: (_view, event) => handleKeyDown(event),
    },
    onUpdate: ({ editor: e }) => {
      onChange(e.getJSON() as unknown as RichDoc);
      refreshSlash(e);
    },
    onSelectionUpdate: ({ editor: e }) => refreshSlash(e),
  });

  useEffect(() => {
    editorRef.current = editor;
  }, [editor]);

  // Reflect prop-driven editability onto the live instance — Tiptap only reads
  // `editable` at creation, so Reading mode needs an explicit setEditable.
  useEffect(() => {
    editor?.setEditable(editable);
  }, [editor, editable]);

  const startLinkEdit = (): void => {
    const previous = editor?.getAttributes('link').href as string | undefined;
    setLinkValue(previous ?? 'https://');
    setLinkEditing(true);
  };
  const applyLink = (): void => {
    if (!editor) return;
    const url = linkValue.trim();
    const chain = editor.chain().focus().extendMarkRange('link');
    if (url === '' || url === 'https://') {
      chain.unsetLink().run();
    } else {
      // Normalise bare domains (e.g. "example.com") to a valid absolute URL,
      // then sanitize (blocks javascript:/data: even if pasted into the field).
      const normalized = /^(https?:\/\/|mailto:|tel:)/i.test(url) ? url : `https://${url}`;
      const safe = sanitizeUrl(normalized);
      if (safe) chain.setLink({ href: safe }).run();
      else chain.unsetLink().run();
    }
    setLinkEditing(false);
  };
  const removeLink = (): void => {
    editor?.chain().focus().extendMarkRange('link').unsetLink().run();
    setLinkEditing(false);
  };

  return (
    <div className="rn-editor relative">
      {editor && (
        <BubbleMenu
          editor={editor}
          // zIndex 40 keeps the toolbar above the editor but below the slash
          // menu (50) and modals/command palette (60) so overlays always win.
          tippyOptions={{ duration: 120, zIndex: 40, onHidden: () => setLinkEditing(false) }}
          shouldShow={({ editor: e, from, to }) =>
            from !== to && !e.isActive('codeBlock') && (e.isFocused || linkEditingRef.current)
          }
          className="rn-panel flex items-center gap-1 p-1"
        >
          {linkEditing ? (
            <div className="flex items-center gap-1">
              <input
                ref={linkInputRef}
                value={linkValue}
                onChange={(e) => setLinkValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    applyLink();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    setLinkEditing(false);
                  }
                }}
                placeholder="Paste or type a link…"
                inputMode="url"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                enterKeyHint="done"
                className="h-8 w-56 rounded-md bg-surface px-2 text-sm text-foreground outline-none ring-1 ring-border focus:ring-primary"
              />
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  applyLink();
                }}
                className="h-8 rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground hover:brightness-110"
              >
                Apply
              </button>
              {editor.isActive('link') && (
                <button
                  type="button"
                  aria-label="Remove link"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    removeLink();
                  }}
                  className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-surface-hover hover:text-danger"
                >
                  <Unlink size={14} />
                </button>
              )}
            </div>
          ) : (
            <>
              <MarkButton label="Bold" active={editor.isActive('bold')} onClick={() => editor.chain().focus().toggleBold().run()}>
                <Bold size={15} />
              </MarkButton>
              <MarkButton label="Italic" active={editor.isActive('italic')} onClick={() => editor.chain().focus().toggleItalic().run()}>
                <Italic size={15} />
              </MarkButton>
              <MarkButton label="Strikethrough" active={editor.isActive('strike')} onClick={() => editor.chain().focus().toggleStrike().run()}>
                <Strikethrough size={15} />
              </MarkButton>
              <MarkButton label="Inline code" active={editor.isActive('code')} onClick={() => editor.chain().focus().toggleCode().run()}>
                <Code size={15} />
              </MarkButton>
              <MarkButton label="Link" active={editor.isActive('link')} onClick={startLinkEdit}>
                <LinkIcon size={15} />
              </MarkButton>
            </>
          )}
        </BubbleMenu>
      )}

      <EditorContent editor={editor} />
      <AnimatePresence>
        {slash.open && (
          <SlashMenu
            items={slash.items}
            activeIndex={slash.index}
            position={{ x: slash.x, y: slash.y }}
            onSelect={choose}
            onHover={(index) => setSlash((s) => ({ ...s, index }))}
          />
        )}
      </AnimatePresence>
    </div>
  );
}

function MarkButton({
  label,
  active,
  onClick,
  children,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}): JSX.Element {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active}
      // preventDefault keeps the text selection while the mark is toggled.
      onMouseDown={(e) => {
        e.preventDefault();
        onClick();
      }}
      className={cn(
        'flex h-8 w-8 items-center justify-center rounded-md transition-colors',
        active ? 'bg-primary/15 text-primary' : 'text-muted-foreground hover:bg-surface-hover hover:text-foreground',
      )}
    >
      {children}
    </button>
  );
}
