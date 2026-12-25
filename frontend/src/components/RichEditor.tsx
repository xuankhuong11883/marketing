'use client'

/**
 * Trình soạn trực quan cho BÀI VIẾT WEBSITE — giống Classic Editor của WordPress:
 * tab "Trực quan" (TipTap) và tab "Văn bản" (sửa HTML trực tiếp), thanh công cụ,
 * thanh trạng thái đếm từ.
 *
 * Chỉ dùng cho bài website (HTML). Bài mạng xã hội KHÔNG dùng component này:
 * mạng xã hội chỉ nhận chữ thuần (xem PostEditor + lib/textFormat.ts).
 *
 * TipTap chỉ giữ những gì schema của nó hiểu (đoạn, tiêu đề, danh sách, trích dẫn,
 * link, ảnh…) — HTML lạ dán vào tab "Văn bản" sẽ bị lọc khi quay lại tab Trực quan.
 */
import { EditorContent, useEditor, useEditorState } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import Image from '@tiptap/extension-image'
import { useEffect, useRef, useState } from 'react'
import { countWords } from '@/lib/textFormat'

export default function RichEditor({ value, onChange, onUploadImage, disabled = false, placeholder }: {
  value: string
  onChange: (html: string) => void
  /** Tải file ảnh lên thư viện, trả URL. */
  onUploadImage: (file: File) => Promise<string>
  disabled?: boolean
  placeholder?: string
}) {
  const [mode, setMode] = useState<'visual' | 'html'>('visual')
  const [uploading, setUploading] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const editor = useEditor({
    immediatelyRender: false, // Next render trước ở máy chủ — TipTap chỉ dựng trên trình duyệt
    editable: !disabled,
    extensions: [
      StarterKit.configure({
        heading: { levels: [2, 3, 4] }, // H1 là tiêu đề bài — trong thân bài không có H1 thứ hai
        link: { openOnClick: false, autolink: true, defaultProtocol: 'https' },
      }),
      Image.configure({ inline: false }),
    ],
    content: value,
    editorProps: { attributes: { class: 'wp-content', 'aria-label': 'Nội dung bài viết' } },
    onUpdate: ({ editor }) => onChange(editor.isEmpty ? '' : editor.getHTML()),
  })

  // Nội dung đổi từ bên ngoài (nạp bài, tab Văn bản) ⇒ đưa vào trình soạn, không phát lại onChange
  useEffect(() => {
    if (!editor || mode !== 'visual') return
    const cur = editor.isEmpty ? '' : editor.getHTML()
    if (value !== cur) editor.commands.setContent(value || '', { emitUpdate: false })
  }, [editor, value, mode])

  useEffect(() => { editor?.setEditable(!disabled) }, [editor, disabled])

  const st = useEditorState({
    editor,
    selector: ({ editor: e }) => e ? {
      block: e.isActive('heading', { level: 2 }) ? 'h2' : e.isActive('heading', { level: 3 }) ? 'h3' : e.isActive('heading', { level: 4 }) ? 'h4' : 'p',
      bold: e.isActive('bold'), italic: e.isActive('italic'), underline: e.isActive('underline'), strike: e.isActive('strike'),
      bullet: e.isActive('bulletList'), ordered: e.isActive('orderedList'), quote: e.isActive('blockquote'), link: e.isActive('link'),
      canUndo: e.can().undo(), canRedo: e.can().redo(),
    } : null,
  })

  function setBlock(v: string) {
    if (!editor) return
    const c = editor.chain().focus()
    if (v === 'p') c.setParagraph().run()
    else c.setHeading({ level: Number(v.slice(1)) as 2 | 3 | 4 }).run()
  }

  function editLink() {
    if (!editor) return
    const prev = editor.getAttributes('link').href as string | undefined
    const url = window.prompt('Địa chỉ liên kết (để trống để gỡ liên kết):', prev ?? 'https://')
    if (url === null) return
    if (!url.trim() || url.trim() === 'https://') { editor.chain().focus().extendMarkRange('link').unsetLink().run(); return }
    if (!/^(https?:\/\/|\/|#|mailto:|tel:)/i.test(url.trim())) { window.alert('Liên kết phải bắt đầu bằng https://, /, #, mailto: hoặc tel:'); return }
    editor.chain().focus().extendMarkRange('link').setLink({ href: url.trim() }).run()
  }

  async function insertImage(file: File | undefined) {
    if (!file || !editor) return
    setUploading(true)
    try {
      const src = await onUploadImage(file)
      const alt = window.prompt('Mô tả ảnh (alt) — giúp SEO và người khiếm thị:', file.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ')) ?? ''
      editor.chain().focus().setImage({ src, alt }).run()
    } catch (e) {
      window.alert((e as Error).message)
    } finally {
      setUploading(false)
    }
  }

  const words = countWords((value || '').replace(/<[^>]+>/g, ' '))
  const Btn = ({ on, title, run, children, off }: { on?: boolean; title: string; run: () => void; children: React.ReactNode; off?: boolean }) => (
    <button type="button" className={`wp-tool ${on ? 'bg-white !border-[#8c8f94]' : ''}`} title={title} aria-pressed={on}
      disabled={disabled || !editor || off} onMouseDown={(e) => e.preventDefault()} onClick={run}>{children}</button>
  )

  return (
    <div>
      <div className="flex justify-end gap-0.5">
        <button type="button" className={`wp-tab ${mode === 'visual' ? 'active' : ''}`} onClick={() => setMode('visual')}>Trực quan</button>
        <button type="button" className={`wp-tab ${mode === 'html' ? 'active' : ''}`} onClick={() => setMode('html')}>Văn bản</button>
      </div>
      <div className="wp-editor">
        {mode === 'visual' && (
          <div className="wp-toolbar sticky top-0 z-10">
            <select className="wp-tool !px-1 border-[#c3c4c7]" value={st?.block ?? 'p'} disabled={disabled || !editor}
              onChange={(e) => setBlock(e.target.value)} aria-label="Định dạng khối">
              <option value="p">Đoạn văn</option>
              <option value="h2">Tiêu đề 2</option>
              <option value="h3">Tiêu đề 3</option>
              <option value="h4">Tiêu đề 4</option>
            </select>
            <Btn on={st?.bold} title="Đậm (Ctrl+B)" run={() => editor!.chain().focus().toggleBold().run()}><b>B</b></Btn>
            <Btn on={st?.italic} title="Nghiêng (Ctrl+I)" run={() => editor!.chain().focus().toggleItalic().run()}><i>I</i></Btn>
            <Btn on={st?.underline} title="Gạch chân (Ctrl+U)" run={() => editor!.chain().focus().toggleUnderline().run()}><u>U</u></Btn>
            <Btn on={st?.strike} title="Gạch ngang" run={() => editor!.chain().focus().toggleStrike().run()}><s>S</s></Btn>
            <span className="w-px bg-[#dcdcde] mx-1" />
            <Btn on={st?.bullet} title="Danh sách gạch đầu dòng" run={() => editor!.chain().focus().toggleBulletList().run()}>• ≡</Btn>
            <Btn on={st?.ordered} title="Danh sách đánh số" run={() => editor!.chain().focus().toggleOrderedList().run()}>1≡</Btn>
            <Btn on={st?.quote} title="Trích dẫn" run={() => editor!.chain().focus().toggleBlockquote().run()}>❝</Btn>
            <Btn title="Đường kẻ ngang" run={() => editor!.chain().focus().setHorizontalRule().run()}>―</Btn>
            <span className="w-px bg-[#dcdcde] mx-1" />
            <Btn on={st?.link} title="Chèn / sửa liên kết (Ctrl+K)" run={editLink}>🔗</Btn>
            <Btn title="Gỡ liên kết" off={!st?.link} run={() => editor!.chain().focus().extendMarkRange('link').unsetLink().run()}>⛓̸</Btn>
            <Btn title="Chèn ảnh (tải lên thư viện)" run={() => fileRef.current?.click()}>{uploading ? '…' : '🖼'}</Btn>
            <span className="w-px bg-[#dcdcde] mx-1" />
            <Btn title="Hoàn tác (Ctrl+Z)" off={!st?.canUndo} run={() => editor!.chain().focus().undo().run()}>↶</Btn>
            <Btn title="Làm lại (Ctrl+Y)" off={!st?.canRedo} run={() => editor!.chain().focus().redo().run()}>↷</Btn>
            <Btn title="Xoá định dạng" run={() => editor!.chain().focus().unsetAllMarks().clearNodes().run()}>Tx</Btn>
            <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(e) => { insertImage(e.target.files?.[0]); e.target.value = '' }} />
          </div>
        )}
        {mode === 'visual'
          ? <div className="relative">
              {!value && placeholder && <div className="absolute left-4 top-3 text-gray-400 pointer-events-none">{placeholder}</div>}
              <EditorContent editor={editor} />
            </div>
          : <textarea className="wp-textarea font-mono text-sm" value={value} disabled={disabled} spellCheck={false}
              onChange={(e) => onChange(e.target.value)} aria-label="Mã HTML của bài" />}
        <div className="wp-status">
          <span>Số từ: {words}</span>
          <span>{mode === 'html' ? 'Đang sửa mã HTML — quay lại "Trực quan" để xem định dạng' : 'Enter: đoạn mới · Shift+Enter: xuống dòng'}</span>
        </div>
      </div>
    </div>
  )
}
