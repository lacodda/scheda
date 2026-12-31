// The one door to the core. Nothing else in the frontend talks to Tauri, and
// nothing at all talks to the disk (ADR 0001).
import { convertFileSrc, invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'

export type LineEnding = 'lf' | 'crlf' | 'mixed'

/** Everything about a file that is not its characters. Opaque to the editor:
 *  it comes from the core and goes back untouched. */
export interface DocumentShape {
  line_ending: LineEnding
  bom: boolean
  mixed_endings?: LineEnding[]
}

export interface OpenFile {
  /** The line to go to as the tab opens, counted from 1: `scheda note.md:12`. */
  line?: number | null
  path: string
  text: string
  shape: DocumentShape
  readOnly: boolean
  /** True when a process is blocked on this file — it was opened by
   *  `scheda --wait`, and closing the tab is what lets that process go. */
  awaited?: boolean
}

export interface CoreError {
  message: string
  read_only: boolean
}

/** The file the core read before the window existed, if the app was launched
 *  with one. Returns null for a bare launch. */
export function takePreloaded(): Promise<OpenFile | null> {
  return invoke<OpenFile | null>('take_preloaded')
}

export function openFile(path: string): Promise<OpenFile> {
  return invoke<OpenFile>('open_file', { path })
}

/** Writes a tab's text to its file. Answers whether it was written.
 *
 *  With `expected`, the core writes only while the file still holds that text,
 *  and answers false otherwise: autosave passes what the tab last saw on disk,
 *  so a timer can never be what overwrites another program's change. A save the
 *  person asked for passes nothing and is always written.
 *
 *  `source` is the file the tab was read from, when it is saved under another
 *  name: which ending each line of a mixed file had is read there. */
export function saveFile(
  path: string,
  text: string,
  shape: DocumentShape,
  expected: string | null = null,
  source: string | null = null,
): Promise<boolean> {
  return invoke<boolean>('save_file', { path, text, shape, expected, source })
}

/** Reads a file again, for a tab whose file was written by somebody else.
 *
 *  The shape comes back with the text and replaces the tab's own: a note
 *  rewritten by a sync client may have arrived with different line endings, and
 *  saving it back in the shape it had *before* would rewrite every line of
 *  somebody else's file. */
export function rereadFile(path: string): Promise<OpenFile> {
  return invoke<OpenFile>('reread_file', { path })
}

/** Whether the file on disk still holds `text`.
 *
 *  Asked before the window says a word about an external change. A file
 *  rewritten with identical bytes — which is what a sync client does constantly
 *  — is not a change anybody wants to be told about, and an editor that asks
 *  "reload?" when nothing differs teaches people to dismiss the question
 *  without reading it. */
export function fileDiffers(path: string, text: string): Promise<boolean> {
  return invoke<boolean>('file_differs', { path, text })
}

/** Points the folder watcher at the vault the window is looking at - the
 *  vault of the note in front, or the window's folder - or stops it when there
 *  is none. */
export function watchVault(document: string | null): Promise<void> {
  return invoke<void>('watch_vault', { document })
}

/** What changed under the watched root, after a burst of filesystem events has
 *  settled. Paths are absolute. */
export interface VaultChanges {
  changed: string[]
  added: string[]
  removed: string[]
}

/** Somebody else wrote in the folder this window is looking at. */
export function onVaultChanged(handler: (changes: VaultChanges) => void): Promise<UnlistenFn> {
  return listen<VaultChanges>('scheda://vault-changed', (event) => handler(event.payload))
}

/** One row of the go-to-file list. */
export interface FileHit {
  path: string
  name: string
  /** The folders between the root and the file, joined with `/`. */
  folder: string
  /** Which characters of `name` matched, as indices. The row bolds these. */
  matched: number[]
}

/** The files in the vault the window is looking at that match `query`, best
 *  first: the vault of `document`, or the window's folder when it is in none
 *  or there is no document.
 *
 *  Matched in the core, not here: the list of files is the core's, and shipping
 *  a few thousand paths across on every keystroke so this side can filter them
 *  is a round trip per character to answer a question the other side could
 *  answer once. */
export function findFiles(document: string | null, query: string): Promise<FileHit[]> {
  return invoke<FileHit[]>('find_files', { document, query })
}

/** The URL that opens a document in Obsidian, or null when it is not in a vault
 *  and Obsidian would have none to open it in. */
export function obsidianUrl(document: string): Promise<string | null> {
  return invoke<string | null>('obsidian_url', { document })
}

/** Lets every process waiting on this file go — the tab that was somebody's
 *  `$EDITOR` is closing. */
export function releaseWaiter(path: string): Promise<void> {
  return invoke<void>('release_waiter', { path })
}

/** Turns a link written in `document` into a URL the webview may load, or null
 *  if it does not point at a file inside the document's root.
 *
 *  The frontend does not resolve paths and does not decide what is inside the
 *  root — the core does both, and opens the asset scope while it is at it
 *  (ADR 0004). What comes back is a checked path; `convertFileSrc` only puts
 *  the protocol's host in front of it.
 */
export async function resolveAsset(document: string, link: string): Promise<string | null> {
  const path = await invoke<string | null>('resolve_asset', { document, link })
  return path === null ? null : convertFileSrc(path)
}

/** A picture a note shows, as a data URL a page written out of the note can
 *  carry — or null when the link leaves the note's root or is not a picture. */
export function inlinePicture(document: string, link: string): Promise<string | null> {
  return invoke<string | null>('inline_picture', { document, link })
}

/** Writes a page rendered from a note to a path the person chose. */
export function exportPage(path: string, html: string): Promise<void> {
  return invoke<void>('export_page', { path, html })
}

/** One entry in a vault's tree: a file, or a folder with its contents. */
export interface TreeEntry {
  name: string
  path: string
  /** Present on a folder, absent on a file — never both, so the two cannot
   *  blur into each other. */
  children?: TreeEntry[]
}

export interface Vault {
  root: string
  /** The folder's own name, which is what the panel calls the vault. */
  name: string
  entries: TreeEntry[]
}

/** The vault the window is looking at, with its files: the vault `document`
 *  belongs to, or the window's folder when it belongs to none or there is no
 *  document - or null when there is neither.
 *
 *  Null is the ordinary answer for a note opened on its own, and it is what
 *  keeps a notepad a notepad: no tree of the Desktop beside a Desktop file
 *  (decision 2026-09-05). */
export function readTree(document: string | null): Promise<Vault | null> {
  return invoke<Vault | null>('read_tree', { document })
}

/** Creates an empty note in a folder, and answers with its path. */
export function createFile(parent: string, name: string): Promise<string> {
  return invoke<string>('create_file', { parent, name })
}

export function createFolder(parent: string, name: string): Promise<string> {
  return invoke<string>('create_folder', { parent, name })
}

/** Where a renamed file ended up. */
export interface Moved {
  from: string
  to: string
}

/** Renames a file or folder. The answer is where it now is rather than what was
 *  asked for: a rename that only changes case, or one the filesystem adjusted,
 *  would otherwise leave a tab pointing at nothing. */
export function renameEntry(path: string, name: string): Promise<Moved> {
  return invoke<Moved>('rename_entry', { path, name })
}

/** Moves a file or folder to the operating system's recycle bin. Never an
 *  unlink: a misclick in a tree may not cost someone their writing. */
export function deleteEntry(path: string): Promise<void> {
  return invoke<void>('delete_entry', { path })
}

/** A picture that landed in the vault. */
export interface PastedImage {
  /** The link to write in the document, relative to it. */
  link: string
  path: string
}

/** Writes a pasted picture into the vault's attachment folder.
 *
 *  The bytes come from here because the clipboard belongs to the window, not to
 *  the process — it is the one thing the core cannot read for itself. Where the
 *  file goes and what it is called are still the core's answer (ADR 0001). */
export function pasteImage(
  document: string | null,
  extension: string,
  bytes: number[],
): Promise<PastedImage> {
  return invoke<PastedImage>('paste_image', { document, extension, bytes })
}

/** A draft with no file, kept where it survives a restart. */
export interface Draft {
  key: string
  text: string
}

/** Keeps an unsaved draft. Returns the key it is filed under, or null when the
 *  draft was empty and therefore not worth a file. */
export function keepDraft(key: string | null, text: string): Promise<string | null> {
  return invoke<string | null>('keep_draft', { key, text })
}

/** Forgets a draft — it was saved to a file, or closed on purpose. */
export function discardDraft(key: string): Promise<void> {
  return invoke<void>('discard_draft', { key })
}

/** The drafts left over from a previous run, oldest first. */
export function restoreDrafts(): Promise<Draft[]> {
  return invoke<Draft[]>('restore_drafts')
}

/** Tells the core the first character is on screen. The startup gate reads
 *  this; without it the threshold is a guess. */
export function reportFirstPaint(): Promise<void> {
  return invoke<void>('report_first_paint')
}

export type Theme = 'system' | 'light' | 'dark'

/** Everything scheda remembers between runs. Kept in the application's own data
 *  directory — never in the folder the user opened (ADR 0003). */
export interface Settings {
  theme: Theme
  fontSize: number
  columnWidth: number
  recent: string[]
  /** Whether an opening bracket or quote types its closing partner. Off by
   *  default: in prose the guess is wrong more often than right. */
  closeBrackets: boolean
  /** Whether the system spell checker underlines misspelt words. Off by
   *  default: code, paths and names are all misspellings to it. */
  spellcheck: boolean
  /** Whether a named file is written a moment after typing stops. */
  autosave: boolean
  /** Shortcuts the person changed, by command id. Only the changes: a command
   *  absent here keeps its default, and an empty list means no key. */
  keys: Record<string, string[]>
  /** The file quick notes are added to, once one has been chosen. */
  quickNoteFile: string | null
  /** The system-wide key for a quick note; empty when it is off. */
  quickNoteKey: string
}

/** A change to some settings. `quickNoteFile: null` clears the file, while
 *  leaving the field out leaves it alone. */
export type SettingsPatch = Partial<Omit<Settings, 'recent'>> & { clearRecent?: boolean }

export function loadSettings(): Promise<Settings> {
  return invoke<Settings>('load_settings')
}

/** Where the settings file is, and the format of it when a newer scheda wrote
 *  it — then changes reach the window and not the file (ADR 0016). */
export interface SettingsStatus {
  path: string
  newer: number | null
}

export function settingsStatus(): Promise<SettingsStatus> {
  return invoke<SettingsStatus>('settings_status')
}

/** Changes some of the settings and answers with all of them. The core does
 *  the read-modify-write, so the recent list written by an opening file in the
 *  same moment is not put back the way it was. */
export function updateSettings(patch: SettingsPatch): Promise<Settings> {
  return invoke<Settings>('update_settings', { patch })
}

/** One tab as the window left it. Positions are the editor's own units. */
export interface SessionTab {
  path: string | null
  draft: string | null
  pinned: boolean
  anchor: number
  head: number
  top: number
}

/** What the window has open: the tabs in strip order, which one was in front,
 *  and what stood in the second pane when the window was split. The window's
 *  half of the session - the half it writes. */
export interface WindowSession {
  tabs: SessionTab[]
  /** Null when what was in front was no file: a blank tab, or the folder. */
  active: number | null
  beside: number | null
  focused: 0 | 1
}

/** The session as it comes back: the window's half, and the core's - the
 *  folder the window had open and the other folders its tabs came from. The
 *  core keeps those itself, because every question about a root asks them. */
export interface Session extends WindowSession {
  folder: string | null
  roots: string[]
}

export function loadSession(): Promise<Session> {
  return invoke<Session>('load_session')
}

/** Writes the window's half of the session. The folders are the core's and are
 *  not the window's to send. */
export function saveSession(session: WindowSession): Promise<void> {
  return invoke<void>('save_session', { session })
}

/** A folder the window has open. */
export interface Folder {
  root: string
  /** The folder's own name - what the window calls it. */
  name: string
}

/** Opens a folder as the window's: the tree shows it whenever the note in
 *  front is in no vault of its own, and its notes resolve their links in it. */
export function openFolder(path: string): Promise<Folder> {
  return invoke<Folder>('open_folder', { path })
}

/** Closes the window's folder. Tabs from it stay, and keep it as their root
 *  until they close. */
export function closeFolder(): Promise<void> {
  return invoke<void>('close_folder')
}

/** Takes something dropped on the window: a folder opens as the window's, a
 *  file is read for a tab. */
export function openDropped(path: string): Promise<Handed> {
  return invoke<Handed>('open_dropped', { path })
}

/** Whether the system gave scheda the quick-note key, and why not. */
export interface QuickNoteStatus {
  key: string
  registered: boolean
  error: string | null
}

export function quickNoteStatus(): Promise<QuickNoteStatus> {
  return invoke<QuickNoteStatus>('quick_note_status')
}

/** Brings up the quick-note window, as its system-wide key does. */
export function showQuickNote(): Promise<void> {
  return invoke<void>('show_quick_note')
}

/** Asks, with the system's save dialog, where quick notes should go. Answers
 *  with the path, or null when the dialog was closed. */
export function chooseQuickNoteFile(): Promise<string | null> {
  return invoke<string | null>('choose_quick_note_file')
}

/** The core wrote a file on the window's behalf from somewhere else — a quick
 *  note — and a tab showing it may be behind. */
export function onFileWritten(handler: (path: string) => void): Promise<UnlistenFn> {
  return listen<string>('scheda://file-written', (event) => handler(event.payload))
}

/** Records a file as most recently opened and returns the new list. The core
 *  owns the read-modify-write so two tabs opening at once cannot each write
 *  back a list that does not know about the other. */
export function rememberRecent(path: string): Promise<string[]> {
  return invoke<string[]>('remember_recent', { path })
}

export function forgetRecent(path: string): Promise<string[]> {
  return invoke<string[]>('forget_recent', { path })
}

/** What a path from outside the window became - a launch with a folder, a
 *  second launch, something dropped: a file the core read, a folder it opened,
 *  or why it could be neither. What arrives is text or a folder already open,
 *  never a path to go and open. */
export type Handed =
  | { kind: 'file'; file: OpenFile }
  | { kind: 'folder'; folder: Folder }
  | { kind: 'failed'; message: string }

/** A second launch handed the running window a file or a folder. */
export function onHanded(handler: (handed: Handed) => void): Promise<UnlistenFn> {
  return listen<Handed>('scheda://handed', (event) => handler(event.payload))
}

/** Tells the core the window listens for handovers from now on, and takes the
 *  ones that came before it did. The shell loads after the first paint, and a
 *  launch in that moment - two files opened from Explorer at once, or the
 *  folder the window was launched with - would otherwise reach nobody. Ask only
 *  once the listener is in place: then each handover is either among these or
 *  sent as an event, never both. */
export function takeHandovers(): Promise<Handed[]> {
  return invoke<Handed[]>('take_handovers')
}

/** Where a wikilink leads. */
export interface LinkTarget {
  /** The file it resolves to, or null when the vault holds no such note. */
  path: string | null
  /** What to write between the brackets for a link to this file, in the vault's
   *  own format. Filled only where the caller asked for one target. */
  target: string | null
}

/** Where a single wikilink written in `document` leads.
 *
 *  The target arrives as written — `folder/note` — with the alias and the
 *  heading already taken off: that split is the only part of a wikilink the
 *  window owns, because it is a question about the text on screen. Everything
 *  after it is Obsidian's resolution rules, which live in the core. */
export function resolveWikilink(document: string, target: string): Promise<LinkTarget> {
  return invoke<LinkTarget>('resolve_wikilink', { document, target })
}

/** Where several wikilinks lead, in one call.
 *
 *  One round trip for a note rather than one per link: a note of a hundred
 *  wikilinks is ordinary in a vault, and the core answers all of them from the
 *  one list it already holds. */
export function resolveWikilinks(document: string, targets: string[]): Promise<LinkTarget[]> {
  return invoke<LinkTarget[]>('resolve_wikilinks', { document, targets })
}

/** Creates the note a wikilink points at, and answers with its path.
 *
 *  Following a link to a note that is not there yet is how notes get written in
 *  a vault, not an error. Where the file lands is the vault's own setting unless
 *  the link named a folder itself. */
export function createFromWikilink(document: string, target: string): Promise<string> {
  return invoke<string>('create_from_wikilink', { document, target })
}

/** One note offered while a wikilink is being typed. */
export interface WikilinkCompletion {
  /** What to put between the brackets: the vault's own link format. */
  target: string
  name: string
  folder: string
  path: string
}

/** The notes a half-typed wikilink could be completed to, best first.
 *
 *  Ranked by the same scorer `Ctrl+P` uses, because it is the same question —
 *  "which file did you mean by these letters" — and a second ranking here would
 *  drift from the first. */
export function completeWikilink(
  document: string,
  query: string,
): Promise<WikilinkCompletion[]> {
  return invoke<WikilinkCompletion[]>('complete_wikilink', { document, query })
}

/** The headings of a note, for completing `[[note#` and for going to one. */
export function readHeadings(path: string): Promise<string[]> {
  return invoke<string[]>('read_headings', { path })
}

/** The opening of a note: what the hover card shows. */
export interface NotePeek {
  name: string
  text: string
}

/** The first lines of a note, or null when it cannot be read.
 *
 *  Short by design. The card is a glance at where a link goes — everything in it
 *  is also in the note it points at, so it is a shortcut rather than the only
 *  place anything appears. */
export function peekNote(path: string): Promise<NotePeek | null> {
  return invoke<NotePeek | null>('peek_note', { path })
}

/** One place a note is linked from. */
export interface Reference {
  path: string
  /** The path from the vault root, which is what the panel lists. */
  relative: string
  line: number
  /** The line the link sits on. What makes a backlink useful is the sentence
   *  around it: a list of file names says which notes mention this one, a list
   *  of sentences says what they say about it. */
  context: string
  /** The target as written, so `[[plan]]` and `[[notes/plan]]` are told apart
   *  in a list where both resolve here. */
  target: string
}

/** A link in the open note that points at nothing. */
export interface Unresolved {
  target: string
  line: number
  context: string
}

export interface Network {
  backlinks: Reference[]
  unresolved: Unresolved[]
}

/** What points at this note, and what it points at in vain.
 *
 *  One call for both: both are answered by reading the vault's notes, and asking
 *  twice would read every file twice. Empty for a note that is not in a vault —
 *  there is no vault whose links could point at it. */
export function readNetwork(document: string): Promise<Network> {
  return invoke<Network>('read_network', { document })
}

/** One note carrying one tag. */
/** One commit that changed a note. */
export interface Revision {
  commit: string
  subject: string
  author: string
  /** When it was written, in seconds since the epoch. */
  seconds: number
  /** The note's path in this commit, from the root of the repository: a rename
   *  is followed, and this is what its text there is read by. */
  path: string
  status: 'added' | 'deleted' | 'modified' | 'renamed' | 'copied'
  /** Where the note was before, when this commit moved it. */
  from: string | null
}

/** The changes a note has been through, newest first. */
export interface History {
  revisions: Revision[]
  /** Whether there is more behind the last one. */
  truncated: boolean
}

/** A line of a change, with its neighbours around it. */
export interface ChangeLine {
  kind: 'context' | 'removed' | 'added'
  text: string
}

/** What one commit did to a note. */
export interface Change {
  added: number
  removed: number
  /** False when a side is not text, and there are no lines to show. */
  text: boolean
  hunks: ChangeLine[][]
  /** Whether it was too long to list whole. */
  cut: boolean
}

/** The commits that changed a note. `null` when it is in no git repository. */
export function readHistory(document: string): Promise<History | null> {
  return invoke<History | null>('read_history', { document })
}

/** What one of those commits did to the note, which was at `path` then. */
export function readChange(document: string, commit: string, path: string): Promise<Change> {
  return invoke<Change>('read_change', { document, commit, path })
}

/** The note's text in one of those commits, where it was at `path`. */
export function readRevision(document: string, commit: string, path: string): Promise<string> {
  return invoke<string>('read_revision', { document, commit, path })
}

export interface Tagged {
  path: string
  relative: string
  /** The line it is on, or null when the tag came from the front matter, which
   *  is a property of the note rather than of a place in it. */
  line: number | null
  context: string
}

/** A tag and the notes that carry it. */
export interface Tag {
  name: string
  /** How many notes carry it — not how many times it is written. */
  notes: number
  places: Tagged[]
}

/** Every tag in the vault the window is looking at, most-used first.
 *
 *  Read on the same terms as the network, and empty for a lone note with no
 *  folder open: a file on the Desktop has no vault whose tags could be
 *  collected. */
export function readTags(document: string | null): Promise<Tag[]> {
  return invoke<Tag[]>('read_tags', { document })
}

/** One link a rename would rewrite. */
export interface RenameEdit {
  line: number
  before: string
  after: string
  /** The whole line as it reads now and as it would read. The line is what a
   *  person recognises a link by; the target alone is not. */
  lineBefore: string
  lineAfter: string
}

export interface RenameFileEdits {
  path: string
  relative: string
  edits: RenameEdit[]
}

/** Everything a rename would do, before any of it is done. */
export interface RenamePlan {
  from: string
  to: string
  files: RenameFileEdits[]
  links: number
  /** Notes that could not be read. Named rather than silently skipped: one of
   *  them may hold a link that is about to break, and only the person can go
   *  and look. */
  unreadable: string[]
}

/** What a rename actually did. */
export interface RenameApplied {
  from: string
  to: string
  files: RenameFileEdits[]
  links: number
}

/** What renaming this file would change, without changing any of it.
 *
 *  The dry run. Nothing on disk is touched — the vault's notes are read, the
 *  links that would break are worked out, and the list comes back for the person
 *  to look at. Only `applyRename` writes anything. */
export function planRename(path: string, name: string): Promise<RenamePlan> {
  return invoke<RenamePlan>('plan_rename', { path, name })
}

/** Performs a plan: moves the file, then rewrites the links it listed.
 *
 *  The plan goes back rather than being recomputed, so what happens is what was
 *  shown. A note that changed between the showing and the doing is skipped
 *  rather than written at offsets that no longer mean anything. */
export function applyRename(plan: RenamePlan): Promise<RenameApplied> {
  return invoke<RenameApplied>('apply_rename', { plan })
}

/** Puts back the last rename — the files' exact bytes, then the name.
 *
 *  Null when there is nothing to undo. One rename, not a stack: the bytes held
 *  are only the right ones while nothing else has been written over them. */
export function undoRename(): Promise<RenameApplied | null> {
  return invoke<RenameApplied | null>('undo_rename')
}

/** What to look for in a vault's notes, and which notes to look in. */
export interface SearchQuery {
  /** The text, or a pattern when `regex` is set. Empty lists the notes the
   *  filters allow. */
  text: string
  caseSensitive: boolean
  wholeWord: boolean
  regex: boolean
  /** Only notes carrying this tag or one nested under it. */
  tag?: string | null
  /** Only notes whose front matter has this field, with `value` in it when
   *  given. */
  field?: string | null
  value?: string | null
}

/** One line with a match in it. */
export interface SearchHit {
  line: number
  /** Where the first match starts in the whole line, and its length — in
   *  UTF-16 units, which is what the editor's positions count in. */
  column: number
  length: number
  /** The line as shown: whole, or a window around the first match. */
  text: string
  /** Every match inside `text`, as `[start, end)`. */
  ranges: [number, number][]
}

export interface SearchFile {
  path: string
  relative: string
  hits: SearchHit[]
  /** Matches in the note, not lines with one. */
  matches: number
}

export interface SearchFound {
  files: SearchFile[]
  matches: number
  /** Notes searched, after the filters. */
  notes: number
  /** The answer stopped at a ceiling and is the first part of it. */
  truncated: boolean
}

/** Which releases this machine is offered. */
export type Channel = 'stable' | 'alpha'

/** What is known of a newer scheda. */
export interface UpdateStanding {
  /** This one. */
  version: string
  channel: Channel
  /** Whether it looks by itself, once a day. */
  daily: boolean
  /** When the releases last answered, in seconds since 1970. */
  answered: number | null
  /** The version that is out, when it is newer than this one. */
  newer: string | null
  /** This is an early build of the next major version. */
  early: boolean
}

/** One version of the changelog. */
export interface UpdateSection {
  version: string
  released: string | null
  notes: string
}

export interface UpdateOffer {
  version: string
  /** Every version on the way there, the newest first. */
  sections: UpdateSection[]
  /** The page of the release. */
  page: string
  /** The command that updates a copy that does not replace itself; null for
   *  one that does. */
  byHand: string | null
}

export interface UpdateProgress {
  done: number
  whole: number | null
}

/** What is known, without asking anybody. */
export function updateStanding(): Promise<UpdateStanding> {
  return invoke<UpdateStanding>('update_standing')
}

/** Looks for a newer scheda. Not `asked`, it is the daily look: it happens
 *  when a day has passed, and says nothing of a failure. */
export function lookForUpdate(asked: boolean): Promise<UpdateStanding> {
  return invoke<UpdateStanding>('look_for_update', { asked })
}

export function setUpdateChannel(channel: Channel): Promise<UpdateStanding> {
  return invoke<UpdateStanding>('set_update_channel', { channel })
}

export function setDailyLook(daily: boolean): Promise<UpdateStanding> {
  return invoke<UpdateStanding>('set_daily_look', { daily })
}

export function updateOffer(): Promise<UpdateOffer> {
  return invoke<UpdateOffer>('update_offer')
}

/** Brings the newer scheda down and holds it to its signature. */
export function bringUpdate(): Promise<void> {
  return invoke<void>('bring_update')
}

/** Puts it in this one's place and starts it. Answers only when it failed:
 *  otherwise there is no window left to answer to. */
export function installUpdate(): Promise<void> {
  return invoke<void>('install_update')
}

export function onUpdateProgress(handler: (progress: UpdateProgress) => void): Promise<UnlistenFn> {
  return listen<UpdateProgress>('scheda://update-progress', (event) => handler(event.payload))
}

/** Searches the text of every note in the vault the window is looking at.
 *
 *  Null when a newer search overtook this one: the core stops the old one, and
 *  an answer to what was typed a keystroke ago is not worth showing. */
export function searchVault(document: string | null, query: SearchQuery): Promise<SearchFound | null> {
  return invoke<SearchFound | null>('search_vault', { document, query })
}

/** One match a replacement would change. */
export interface ReplaceChange {
  line: number
  from: number
  to: number
  left: string
  right: string
  found: string
  replacement: string
}

export interface ReplaceFile {
  path: string
  relative: string
  hash: string
  changes: ReplaceChange[]
}

/** Everything a replacement would do, before any of it is done. */
export interface ReplacePlan {
  files: ReplaceFile[]
  changes: number
  truncated: boolean
}

export interface ReplaceApplied {
  paths: string[]
  changes: number
  /** Notes left alone because they changed after the preview. */
  skipped: string[]
}

/** The dry run: every match and what it would become. Nothing is written. */
export function planReplace(
  document: string | null,
  query: SearchQuery,
  replacement: string,
): Promise<ReplacePlan> {
  return invoke<ReplacePlan>('plan_replace', { document, query, replacement })
}

/** Makes the changes the plan still holds; the window takes out the unticked
 *  ones before sending it back. */
export function applyReplace(plan: ReplacePlan): Promise<ReplaceApplied> {
  return invoke<ReplaceApplied>('apply_replace', { plan })
}

/** Puts the last replacement back. Answers the notes it left alone because
 *  they were written after the replacement. */
export function undoReplace(): Promise<string[]> {
  return invoke<string[]>('undo_replace')
}
