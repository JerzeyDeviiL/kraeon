import { useEffect } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Link from '@tiptap/extension-link';
import Highlight from '@tiptap/extension-highlight';
import {
  Bold,
  Code,
  Highlighter,
  Italic,
  Link as LinkIcon,
  List,
  ListOrdered,
} from 'lucide-react';

export function RichText({
  html,
  onChange,
  editable = true,
}: {
  html: string;
  onChange?: (html: string) => void;
  editable?: boolean;
}) {
  const editor = useEditor({
    extensions: [
      StarterKit,
      Link.configure({ openOnClick: false }),
      Highlight,
    ],
    content: html,
    editable,
    onUpdate: ({ editor: e }) => onChange?.(e.getHTML()),
  });

  useEffect(() => {
    if (editor && editor.getHTML() !== html && !editor.isFocused) {
      editor.commands.setContent(html);
    }
  }, [html, editor]);

  useEffect(() => {
    editor?.setEditable(editable);
  }, [editable, editor]);

  if (!editor) return <div className="skeleton" />;

  const setLink = () => {
    const url = window.prompt('Link URL');
    if (url === null) return;
    if (url === '') editor.chain().focus().unsetLink().run();
    else editor.chain().focus().setLink({ href: url }).run();
  };

  return (
    <div>
      {editable && (
        <div className="rt-toolbar" role="toolbar" aria-label="Text formatting">
          <button
            type="button"
            title="Bold"
            className={editor.isActive('bold') ? 'active' : ''}
            onClick={() => editor.chain().focus().toggleBold().run()}
          >
            <Bold size={15} strokeWidth={1.5} />
          </button>
          <button
            type="button"
            title="Italic"
            className={editor.isActive('italic') ? 'active' : ''}
            onClick={() => editor.chain().focus().toggleItalic().run()}
          >
            <Italic size={15} strokeWidth={1.5} />
          </button>
          <button
            type="button"
            title="Link"
            className={editor.isActive('link') ? 'active' : ''}
            onClick={setLink}
          >
            <LinkIcon size={15} strokeWidth={1.5} />
          </button>
          <button
            type="button"
            title="Bullet list"
            className={editor.isActive('bulletList') ? 'active' : ''}
            onClick={() => editor.chain().focus().toggleBulletList().run()}
          >
            <List size={15} strokeWidth={1.5} />
          </button>
          <button
            type="button"
            title="Numbered list"
            className={editor.isActive('orderedList') ? 'active' : ''}
            onClick={() => editor.chain().focus().toggleOrderedList().run()}
          >
            <ListOrdered size={15} strokeWidth={1.5} />
          </button>
          <button
            type="button"
            title="Code"
            className={editor.isActive('code') ? 'active' : ''}
            onClick={() => editor.chain().focus().toggleCode().run()}
          >
            <Code size={15} strokeWidth={1.5} />
          </button>
          <button
            type="button"
            title="Highlight"
            className={editor.isActive('highlight') ? 'active' : ''}
            onClick={() => editor.chain().focus().toggleHighlight().run()}
          >
            <Highlighter size={15} strokeWidth={1.5} />
          </button>
        </div>
      )}
      <EditorContent editor={editor} />
    </div>
  );
}
