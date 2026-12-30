// The window's half of the byte-for-byte promise.
//
// The core reads a file into text and a shape and writes the same bytes back
// from the two; `src-tauri/tests/round_trip.rs` holds it to that. Between the
// reading and the writing the text goes through an editor, and an editor has a
// view of its own of what a line is. So the same corpus goes through the tab
// here: opened, looked at and saved, a file hands the core the very text the
// core handed over, and a tab nobody typed in is not one with changes to save.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { OpenFile } from '../core'

vi.mock('../core', () => ({
  openFile: vi.fn(),
  saveFile: vi.fn(async () => true),
  keepDraft: vi.fn(async (key: string | null) => key ?? 'draft-1'),
  discardDraft: vi.fn(async () => undefined),
}))

const { mountEditor } = await import('./mount')
const core = await import('../core')

const CORPUS = join(import.meta.dirname, '../../src-tauri/tests/corpus')

/** What the core hands the window for these bytes: the mark off the front, and
 *  one ending for every line. A CR with no LF behind it ends no line - it is
 *  text, and stays where it is (`document.rs`). */
const decoded = (bytes: Buffer): string => bytes.toString('utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')

function mount(text: string) {
  const root = document.createElement('div')
  document.body.appendChild(root)
  const file: OpenFile = { path: '/note.md', text, shape: { line_ending: 'lf', bom: false }, readOnly: false }
  return mountEditor(root, file)
}

/** The text the last save handed the core. */
const written = (): string => vi.mocked(core.saveFile).mock.lastCall![1]

describe('a file that was opened and saved', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    vi.clearAllMocks()
  })

  const names = readdirSync(CORPUS).filter((name) => name.endsWith('.md'))

  it.each(names)('%s goes back as it came', async (name) => {
    const text = decoded(readFileSync(join(CORPUS, name)))
    const editor = mount(text)
    expect(editor.isDirty()).toBe(false)

    await editor.save()
    expect(written()).toBe(text)
  })

  it('keeps a carriage return that ends no line, on the line being written too', async () => {
    const editor = mount('one\rstill one\ntwo\n')
    editor.view.dispatch({ changes: { from: 0, insert: 'typed ' } })
    await editor.save()
    expect(written()).toBe('typed one\rstill one\ntwo\n')
  })

  // Where each line's own ending is found when the new path has nothing yet.
  it('says which file it was read from when it is saved under another name', async () => {
    const editor = mount('one\ntwo\n')
    await editor.saveAs('/other.md')
    expect(vi.mocked(core.saveFile).mock.lastCall).toEqual(['/other.md', 'one\ntwo\n', expect.anything(), null, '/note.md'])
  })

  // The clipboard is where the other convention arrives from: what Windows
  // copies ends its lines with CR LF, and pasted as it came it would leave a
  // carriage return at the end of every line.
  it.each([
    ['one\r\ntwo', 'one\ntwo'],
    ['one\rtwo', 'one\ntwo'],
  ])('takes %j from the clipboard as lines', async (copied, pasted) => {
    const editor = mount('')
    const clipboard = new Event('paste', { bubbles: true, cancelable: true })
    Object.assign(clipboard, {
      clipboardData: { getData: (kind: string) => (kind === 'text/plain' ? copied : ''), files: [], items: [], types: ['text/plain'] },
    })
    editor.view.contentDOM.dispatchEvent(clipboard)
    await editor.save()
    expect(written()).toBe(pasted)
  })
})
