// Measures the built page in a real browser.
//
// The status bar going missing was not a bug any unit test could see: the
// markup was correct, React rendered it, and its host collapsed to zero height
// inside the flex column. Only a rendered box says so. This runs against
// `dist/`, so it checks what actually ships.
import { chromium } from 'playwright'
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { auditGlyphs } from './glyph-contrast.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const dist = path.join(root, 'dist')
const port = 4173

if (!fs.existsSync(path.join(dist, 'index.html'))) {
  console.error('dist/ is missing — run `vite build` first')
  process.exit(1)
}

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }
const server = http.createServer((req, res) => {
  const rel = req.url === '/' ? '/index.html' : req.url.split('?')[0]
  const file = path.join(dist, rel)
  if (!fs.existsSync(file)) {
    res.writeHead(404)
    res.end()
    return
  }
  res.writeHead(200, { 'content-type': types[path.extname(file)] ?? 'application/octet-stream' })
  res.end(fs.readFileSync(file))
})
// A port already in use is the one failure here that lies. `listen` would fail,
// the promise would never settle or would settle anyway, and Playwright would
// load whatever the *other* process serves — so the gate reports "the editor
// never appeared" about a page it never fetched. A leftover server from an
// interrupted run is exactly how that happens.
await new Promise((resolve, reject) => {
  server.once('error', (error) => {
    reject(
      error.code === 'EADDRINUSE'
        ? new Error(`port ${port} is already in use — another run left a server behind`)
        : error,
    )
  })
  server.listen(port, resolve)
})

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1200, height: 800 } })

// The page runs outside Tauri here, so `invoke` does not exist. Stub it with
// what the core would return for a bare launch: the shell has to come up on an
// empty buffer just as it does on a file.
// A document long enough to scroll. Without one there is no scrollbar to
// measure, and the gutter check passes on every stylesheet — including one that
// reserves a gutter.
const LONG_DOCUMENT = [
  // Block markup, at the top so it is inside the first viewport and therefore
  // actually decorated: CodeMirror only builds decorations for what is on
  // screen, and a check on markup scrolled out of view proves nothing.
  '```rust',
  'fn main() { let x = 1; }',
  '```',
  '',
  '- [ ] a task',
  '- [x] a finished task',
  '',
  '> [!warning] Careful',
  // Long enough to wrap in any column the window allows: the rows of one line
  // are what the hanging check below compares.
  `> the body of the callout, ${'and it goes on for long enough to wrap, '.repeat(8)}to its end`,
  '',
  // The same, in a quote that names no kind; and the lines of a quote that hold
  // nothing but the mark, which still have to take a row.
  `> a plain quote, ${'and it goes on for long enough to wrap, '.repeat(8)}to its end`,
  '>',
  '> ',
  '> after the empty lines',
  '',
  '| a | b |',
  '| --- | --- |',
  '| 1 | 2 |',
  '',
  '---',
  '',
  'a ==marked== word',
  '',
  ...Array.from(
    { length: 400 },
    (_, index) => `Line ${index + 1} of a document that has to be taller than the window.`,
  ),
].join('\n')

const launchWithAFile = (text) => {
  window.__TAURI_INTERNALS__ = {
    invoke: async (command) => {
      if (command === 'plugin:event|listen') return 0
      if (command === 'take_preloaded') {
        return {
          path: '/vault/notes/long.md',
          text,
          shape: { line_ending: 'lf', bom: false },
          readOnly: false,
          line: window.__launchLine ?? null,
        }
      }
      // Every field the core answers with. A partial answer is not a smaller
      // case of the real one: the settings screen read a key that was not
      // there, threw, and took the whole shell down with it.
      if (command === 'load_settings') {
        return {
          theme: 'system',
          fontSize: 15,
          columnWidth: 46.0,
          recent: [],
          closeBrackets: false,
          spellcheck: false,
          autosave: false,
          keys: {},
          quickNoteFile: null,
          quickNoteKey: 'Win+Shift+N',
        }
      }
      if (command === 'settings_status') return { path: '/config/scheda/settings.json', newer: null }
      // A newer scheda is out, so the mark, the settings' section and the dialog
      // all have something to say.
      if (command === 'update_standing') {
        return {
          version: '1.4.0',
          channel: 'stable',
          daily: true,
          answered: 1790000000,
          newer: '1.5.0',
          early: false,
        }
      }
      if (command === 'update_offer') {
        return {
          version: '1.5.0',
          page: 'https://example.com/releases/tag/v1.5.0',
          byHand: 'install scheda | and run it, all in one line that is as long as the real one is',
          sections: Array.from({ length: 12 }, (_, at) => ({
            version: `1.${5 - at / 100}.0`,
            released: '2027-01-14',
            notes: '### Features\n- One thing, with `code` in it and [a link](https://example.com)\n- Another',
          })),
        }
      }
      if (command === 'load_session') {
        return { tabs: [], active: null, beside: null, focused: 0, folder: null, roots: [] }
      }
      // Drafts and file operations: the shell asks for these on mount and the
      // tree asks on every menu item. Answering with null would leave the
      // console full of rejected promises and the failure list full of noise
      // about the stub rather than the page.
      if (command === 'restore_drafts') return []
      if (command === 'take_handovers') return []
      if (command === 'keep_draft') return 'draft-1'
      if (command === 'discard_draft') return null
      // The network panel asks for these the moment it is opened. `null` would
      // reach the panel as a missing shape rather than an empty one, and the
      // failure would be about the stub rather than the page.
      if (command === 'read_network') return { backlinks: [], unresolved: [] }
      // A note with a past. A subject long enough to wrap, and a line long
      // enough to, since what a narrow panel does with those is the question.
      if (command === 'read_history') {
        return {
          truncated: true,
          revisions: [
            {
              commit: '1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b',
              subject: `change the plan, ${'and say so at length, '.repeat(8)}to the end`,
              author: 'A Writer',
              seconds: 1790000000,
              path: 'notes/long.md',
              status: 'modified',
              from: null,
            },
            {
              commit: '2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c',
              subject: 'move the plan',
              author: 'A Writer',
              seconds: 1780000000,
              path: 'notes/long.md',
              status: 'renamed',
              from: 'long.md',
            },
          ],
        }
      }
      if (command === 'read_change') {
        return {
          added: 2,
          removed: 1,
          text: true,
          cut: true,
          hunks: [
            [
              { kind: 'context', text: 'the line before' },
              { kind: 'removed', text: 'the line as it was' },
              { kind: 'added', text: `the line as it is, ${'and it goes on, '.repeat(12)}to the end` },
              { kind: 'added', text: 'a line more' },
            ],
            [{ kind: 'added', text: 'in another place' }],
          ],
        }
      }
      if (command === 'read_revision') return `# The plan, as it was\n\n${'A sentence of it. '.repeat(60)}\n`
      if (command === 'read_tree') {
        return {
          root: '/vault',
          name: 'vault',
          entries: [
            {
              name: 'notes',
              path: '/vault/notes',
              children: [{ name: 'long.md', path: '/vault/notes/long.md' }],
            },
            { name: 'top.md', path: '/vault/top.md' },
          ],
        }
      }
      return null
    },
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    transformCallback: (callback) => {
      const id = Math.floor(Math.random() * 1e9)
      window[`_${id}`] = callback
      return id
    },
  }
}
await page.addInitScript(launchWithAFile, LONG_DOCUMENT)

const failures = []
page.on('pageerror', (error) => failures.push(`uncaught: ${error.message}`))

await page.goto(`http://localhost:${port}/`)
await page.waitForSelector('.cm-editor', { timeout: 10_000 })
// The shell mounts after the first paint, on purpose.
await page.waitForSelector('.status', { timeout: 10_000 }).catch(() => {
  failures.push('the status bar never appeared')
})

// The splash must not exist on this page at all.
//
// The stub above hands over a file, which is the case the splash is forbidden
// in: scheda paints the note before React is loaded, and covering it with a
// picture of the product would hide the one thing the ordering exists to
// deliver. The page is served with the picture in it, shown to an address this
// one does not have, and `main.tsx` takes it out before it draws the text — so
// the check is for the element's absence rather than for it being hidden: a
// splash that is merely out of sight is still a splash that could come back.
const splashed = await page.evaluate(() => document.querySelectorAll('.splash').length)
if (splashed > 0) {
  failures.push('the splash appeared over a file the window was launched with')
}

const layout = await page.evaluate(() => {
  const box = (selector) => {
    const element = document.querySelector(selector)
    if (!element) return null
    const rect = element.getBoundingClientRect()
    return { x: rect.x, y: rect.y, w: rect.width, h: rect.height }
  }

  const scroller = document.querySelector('.cm-scroller')

  return {
    viewport: { w: window.innerWidth, h: window.innerHeight },
    titlebar: box('.titlebar'),
    tabs: box('.tabs'),
    windowButtons: box('.window-buttons'),
    scroller: box('.cm-scroller'),
    status: box('.status'),
    shellHost: box('.shell-host'),
    scrollable: scroller ? scroller.scrollHeight > scroller.clientHeight : false,
  }
})

// The grammar for a fenced block is fetched on demand, so the colouring lands a
// moment after the text does. Waiting for it is not optional politeness: read
// the DOM too early and the check fails on a perfectly good build, which is
// exactly what this gate did on three runs out of five before the wait was
// added. The failure below stays honest — if the spans never arrive, the check
// still reports it.
await page
  .waitForFunction(
    () => {
      const line = document.querySelector('.cm-md-code-line + .cm-md-code-line')
      return line ? line.querySelectorAll('span[class]').length >= 6 : false
    },
    { timeout: 10_000 },
  )
  .catch(() => {})

// Block markup, measured in a real browser for the same reason the layout is:
// jsdom applies no styles and finishes no nested parse, so the unit tests can
// see that a class was applied but not that anything is drawn.
const markup = await page.evaluate(() => {
  const count = (selector) => document.querySelectorAll(selector).length
  const codeLine = document.querySelector('.cm-md-code-line + .cm-md-code-line')
  const measure = (selector, properties) => {
    const element = document.querySelector(selector)
    if (!element) return null
    const style = getComputedStyle(element)
    return Object.fromEntries(properties.map((name) => [name, style[name]]))
  }
  return {
    listLines: count('.cm-md-list-line'),
    tasks: count('input.cm-md-task'),
    tasksChecked: count('input.cm-md-task:checked'),
    calloutWarning: count('.cm-md-callout-warning'),
    calloutHeads: count('.cm-md-callout-head'),
    tableLines: count('.cm-md-table-line'),
    codeLines: count('.cm-md-code-line'),
    // The dashes are drawn as the line they stand for, so the class to look
    // for is the drawn rule rather than the dimmed characters.
    rules: count('.cm-md-drawn-rule'),
    highlights: count('.cm-md-highlight'),
    // The tokens inside the fence. CodeMirror generates its own class names
    // rather than anything readable, so the check counts coloured spans instead
    // of naming them.
    codeSpans: codeLine ? codeLine.querySelectorAll('span[class]').length : 0,
    listIndent: measure('.cm-md-list-line', ['paddingLeft', 'textIndent']),
    calloutRule: measure('.cm-md-callout-warning', ['borderLeftWidth', 'borderLeftColor']),
    calloutBody: rowsOf(document.querySelector('.cm-md-callout-warning:not(.cm-md-callout-head)')),
    quoteBody: rowsOf(document.querySelector('.cm-md-quote-line:not(.cm-md-callout-warning)')),
    quoteRows: [...document.querySelectorAll('.cm-md-quote-line:not(.cm-md-callout-warning)')].map(
      (line) => line.getBoundingClientRect().height,
    ),
  }

  /** Where the first drawn character of each visual row of a line starts. The
   *  boxes of a text node will not do: a space left behind by a hidden mark has
   *  a box, at the left edge, and pushes the character after it to the right
   *  without moving the box. */
  function rowsOf(line) {
    if (!line) return null
    const rows = new Map()
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (let at = 0; at < node.length; at += 1) {
        if (node.data[at].trim() === '') continue
        const range = document.createRange()
        range.setStart(node, at)
        range.setEnd(node, at + 1)
        const box = range.getClientRects()[0]
        if (!box) continue
        const row = Math.round(box.top)
        if (!rows.has(row)) rows.set(row, box.left)
      }
    }
    return [...rows.values()]
  }
})

const check = (condition, message) => {
  if (!condition) failures.push(message)
}

// The window draws its own frame, so the title bar is the top edge: the tabs
// and the window buttons live in it, and the editor starts directly under it.
check(layout.titlebar !== null, 'the title bar is missing, and with it the window controls')
if (layout.titlebar) {
  check(
    Math.abs(layout.titlebar.y) < 2,
    `the title bar is not at the top of the window (y ${Math.round(layout.titlebar.y)})`,
  )
  check(
    layout.tabs !== null && layout.tabs.y >= layout.titlebar.y - 1,
    'the tabs are not inside the title bar, which is the band they were moved into',
  )
  check(
    layout.windowButtons !== null,
    'the window buttons are missing, and a frameless window has no others',
  )
  if (layout.windowButtons) {
    check(
      Math.abs(layout.windowButtons.x + layout.windowButtons.w - layout.viewport.w) < 2,
      'the window buttons are not at the right edge, where every Windows application puts them',
    )
  }
  // The point of the whole exercise: one band at the top, not two.
  check(
    layout.titlebar.h < 48,
    `the title bar is ${Math.round(layout.titlebar.h)}px tall, which is a band and a half`,
  )
  if (layout.scroller) {
    check(
      Math.abs(layout.scroller.y - layout.titlebar.h) < 2,
      `the editor does not start directly under the title bar (editor at ${Math.round(
        layout.scroller.y,
      )}, bar ends at ${Math.round(layout.titlebar.h)})`,
    )
  }
}

check(layout.status !== null, 'the status bar is not in the document')
if (layout.status) {
  check(layout.status.h > 10, `the status bar has no height (${layout.status.h}px)`)
  check(
    Math.abs(layout.status.y + layout.status.h - layout.viewport.h) < 2,
    `the status bar is not at the bottom of the window (bottom ${
      layout.status.y + layout.status.h
    }, window ${layout.viewport.h})`,
  )
}
if (layout.scroller) {
  // The scroller spans the window, so its scrollbar sits at the window's edge
  // rather than floating in the middle beside a narrowed column.
  check(
    Math.abs(layout.scroller.w - layout.viewport.w) < 2,
    `the scroller does not span the window (${Math.round(layout.scroller.w)} of ${
      layout.viewport.w
    }px), which puts its scrollbar somewhere in the middle`,
  )
  check(
    layout.scroller.h > 100,
    `the editor has almost no height (${Math.round(layout.scroller.h)}px)`,
  )
  // Whether the scrollbar reserves layout space is deliberately NOT checked
  // here. Headless Chromium overlays its scrollbars whatever the stylesheet
  // says, so `offsetWidth - clientWidth` reads zero for a classic bar too — the
  // check would pass on a stylesheet that reserves a gutter, which is worse
  // than no check. That property is verified by eye in the real WebView.
  check(
    layout.scrollable,
    'the test document does not scroll, so nothing here exercises the scroller',
  )
}

// ------------------------------------------------------------- markup --

check(markup.listLines === 2, `list lines: ${markup.listLines}, expected 2`)
check(markup.tasks === 2, `checkboxes drawn: ${markup.tasks}, expected 2`)
check(
  markup.tasksChecked === 1,
  `checked boxes: ${markup.tasksChecked}, expected 1 - a done task must look done`,
)
check(
  markup.calloutWarning === 2,
  `callout lines in the warning colour: ${markup.calloutWarning}, expected 2`,
)
check(markup.calloutHeads === 1, `callout heads: ${markup.calloutHeads}, expected 1`)
check(markup.tableLines === 3, `table lines: ${markup.tableLines}, expected 3`)
check(markup.codeLines === 3, `code lines: ${markup.codeLines}, expected 3`)
// One for the horizontal rule, plus one per column of the table's delimiter
// row — the document in this gate has a two-column table.
check(markup.rules === 3, `drawn rules: ${markup.rules}, expected 3`)
check(markup.highlights === 1, `highlighted runs: ${markup.highlights}, expected 1`)

// The point of carrying grammars at all. Six is a floor, not an exact count: a
// grammar update may split the tokens differently, but zero means the
// highlighting is gone - which is how it shipped missing the first time.
check(
  markup.codeSpans >= 6,
  `coloured spans inside the fence: ${markup.codeSpans}, expected at least 6 -` +
    ' the grammar or the highlight style is missing',
)

// A wrapped list item hangs under its own text. Both halves matter: the padding
// puts the item in, the negative indent pulls its first line back out to the
// bullet. Either one alone looks wrong, in a different way each time.
if (markup.listIndent) {
  check(
    parseFloat(markup.listIndent.paddingLeft) > 0,
    `list items are not indented (padding ${markup.listIndent.paddingLeft})`,
  )
  check(
    parseFloat(markup.listIndent.textIndent) < 0,
    `list items have no hanging indent (text-indent ${markup.listIndent.textIndent}),` +
      ' so a wrapped line slides back under the bullet',
  )
} else {
  failures.push('no list line to measure')
}

// A wrapped line of a quote or a callout starts under its first row. The hidden
// `> ` is what parted them: its space stayed behind and pushed the first row in.
for (const [what, rows] of [
  ['callout', markup.calloutBody],
  ['quote', markup.quoteBody],
]) {
  check(rows !== null && rows.length >= 2, `the ${what} body takes ${rows?.length ?? 0} rows, not enough to compare`)
  if (rows && rows.length >= 2) {
    check(
      Math.abs(rows[0] - rows[1]) < 0.5,
      `the ${what} body's first row starts at ${rows[0]}px and its second at ${rows[1]}px`,
    )
  }
}
// A line holding only the mark is an empty line of the quote, and takes a row.
const quoteRow = Math.min(...markup.quoteRows.filter((height) => height > 0))
check(
  markup.quoteRows.length === 4 && markup.quoteRows.slice(1).every((height) => height >= quoteRow),
  `the lines of the quote are ${markup.quoteRows.join(', ')}px tall: an empty one has collapsed`,
)

// The callout's rule is what carries its colour.
if (markup.calloutRule) {
  check(
    parseFloat(markup.calloutRule.borderLeftWidth) >= 2,
    `the callout rule is ${markup.calloutRule.borderLeftWidth}, which is not a rule`,
  )
} else {
  failures.push('no callout line to measure')
}

// The two scrollbars, each in a browser that gives it. A bar that takes width is
// what a browser draws with nothing asked of it, once the test harness is told
// not to hide its bars. A bar that takes none is what the harness gives by hiding
// them, on every platform; the flag itself only works on the one the release is
// checked on, and has to be measured there too. What takes width takes it from
// the text, so these are numbers.
for (const [what, launch, expected] of [
  ['the strip of a WebView without the flag', { ignoreDefaultArgs: ['--hide-scrollbars'] }, { overlay: false, width: 10 }],
  ['a bar that takes no width', {}, { overlay: true, width: 0 }],
  ...(process.platform === 'win32'
    ? [
        [
          'the bar the engine draws',
          { ignoreDefaultArgs: ['--hide-scrollbars'], args: ['--enable-features=OverlayScrollbar'] },
          { overlay: true, width: 0 },
        ],
      ]
    : []),
]) {
  const barBrowser = await chromium.launch(launch)
  const barPage = await barBrowser.newPage()
  await barPage.goto(`http://localhost:${port}/`)
  const bar = await barPage.evaluate(() => {
    const box = document.createElement('div')
    box.style.cssText = 'position:fixed;width:100px;height:100px;overflow:scroll'
    document.body.append(box)
    const width = box.offsetWidth - box.clientWidth
    box.remove()
    return {
      overlay: document.documentElement.dataset.scrollbars === 'overlay',
      width,
      colour: getComputedStyle(document.documentElement).scrollbarColor,
    }
  })
  await barBrowser.close()
  check(bar.overlay === expected.overlay, `${what}: the root says overlay is ${bar.overlay}`)
  check(bar.width === expected.width, `${what} takes ${bar.width}px, expected ${expected.width}px`)
  // Setting the colour is what makes Chromium ignore `::-webkit-scrollbar`, so
  // set without the overlay it would be a stock bar, arrows and all.
  check(
    (bar.colour !== 'auto') === expected.overlay,
    `${what}: scrollbar-color is ${bar.colour}`,
  )
}

// Reading mode, driven by the real keyboard in a real browser. The unit tests
// dispatch the effect directly; this is the only place the binding itself is
// exercised, and a binding that never fires is a feature nobody can reach.
await page.click('.cm-content')
const readingBefore = await page.evaluate(() => document.querySelectorAll('.cm-reading').length)
await page.keyboard.press('Control+e')
await page.waitForTimeout(300)
const reading = await page.evaluate(() => {
  const editor = document.querySelector('.cm-editor')
  return {
    on: editor ? editor.classList.contains('cm-reading') : false,
    caretVisible: (() => {
      const caret = document.querySelector('.cm-cursor')
      if (!caret) return false
      return getComputedStyle(caret).display !== 'none'
    })(),
  }
})
await page.keyboard.press('Control+e')
await page.waitForTimeout(300)
const readingOff = await page.evaluate(() =>
  document.querySelector('.cm-editor')?.classList.contains('cm-reading') ?? false,
)

check(readingBefore === 0, 'reading mode is on before anything asked for it')
check(reading.on, 'Ctrl+E did not turn reading mode on')
check(!reading.caretVisible, 'the caret is still drawn in reading mode')
check(!readingOff, 'Ctrl+E did not turn reading mode off again')

// The outline panel, driven by its real key in a real browser. It changes the
// layout — the editor gives up width to it — so this is the place to check it:
// a unit test can see the component render and not that the text still fits
// beside it.
await page.click('.cm-content')
const outlineClosed = await page.evaluate(() => document.querySelectorAll('.outline').length)
await page.keyboard.press('Control+Shift+o')
await page.waitForTimeout(300)
const outline = await page.evaluate(() => {
  const panel = document.querySelector('.outline')
  const editor = document.querySelector('.editor-host')
  const items = [...document.querySelectorAll('.outline-item')].map((e) => e.textContent)
  return {
    open: panel !== null,
    items,
    panelWidth: panel ? panel.getBoundingClientRect().width : 0,
    panelHeight: panel ? panel.getBoundingClientRect().height : 0,
    editorHeight: editor ? editor.getBoundingClientRect().height : 0,
    editorWidth: editor ? editor.getBoundingClientRect().width : 0,
    // Nothing may hang off the right edge: a panel that pushes the editor out
    // of the window is worse than no panel.
    overflows: document.documentElement.scrollWidth > window.innerWidth + 1,
  }
})
await page.keyboard.press('Control+Shift+o')
await page.waitForTimeout(300)
const outlineAgain = await page.evaluate(() => document.querySelectorAll('.outline').length)

check(outlineClosed === 0, 'the outline is open before anything asked for it')
check(outline.open, 'Ctrl+Shift+O did not open the outline')
check(outline.panelWidth > 80, `the outline is ${Math.round(outline.panelWidth)}px wide, which is not a panel`)
check(outline.editorWidth > 200, `the editor is left ${Math.round(outline.editorWidth)}px, which is not a column`)
check(!outline.overflows, 'the outline pushes the window into horizontal scrolling')
// Full height, not just as tall as its list. The React root it renders into is
// a plain block by default, so the panel ended partway down the window with the
// editor's background showing beneath it — visible in a screenshot, invisible
// to every assertion about its contents.
check(
  Math.abs(outline.panelHeight - outline.editorHeight) < 2,
  `the outline is ${Math.round(outline.panelHeight)}px tall beside a ${Math.round(
    outline.editorHeight,
  )}px editor, so it stops partway down the window`,
)
check(outlineAgain === 0, 'Ctrl+Shift+O did not close the outline again')

// The file tree, on its own key, in a real browser. Like the outline it takes
// width from the editor, so the layout is what this checks — and, once open,
// that the branch holding the open document opened with it.
await page.click('.cm-content')
const treeClosed = await page.evaluate(() => document.querySelectorAll('.tree').length)
await page.keyboard.press('Control+Shift+e')
await page.waitForTimeout(400)
const tree = await page.evaluate(() => {
  const panel = document.querySelector('.tree')
  const editor = document.querySelector('.editor-host')
  return {
    open: panel !== null,
    width: panel ? panel.getBoundingClientRect().width : 0,
    height: panel ? panel.getBoundingClientRect().height : 0,
    editorHeight: editor ? editor.getBoundingClientRect().height : 0,
    editorWidth: editor ? editor.getBoundingClientRect().width : 0,
    rows: [...document.querySelectorAll('.tree-item')].map((e) => e.textContent),
    current: document.querySelectorAll('.tree-current').length,
    overflows: document.documentElement.scrollWidth > window.innerWidth + 1,
  }
})
// The context menu and the row you type a name into, in a real browser.
//
// Both are drawn over the tree — one fixed to the pointer, one in the flow of
// the list — and both are the kind of thing a unit test renders correctly while
// the real page puts it behind the editor or off the bottom of the window. The
// menu is opened on a *file* on purpose: a right click there means "beside this
// one", and it is the case where the obvious implementation asks the core to
// create a file inside a file.
await page.click('.tree-file')
await page.waitForTimeout(200)
await page.click('.tree-file', { button: 'right' })
await page.waitForTimeout(200)
const menu = await page.evaluate(() => {
  const panel = document.querySelector('.tree-menu')
  if (!panel) return { open: false }
  const rect = panel.getBoundingClientRect()
  const items = [...panel.querySelectorAll('button')].map((b) => b.textContent)
  const sample = panel.querySelector('button')
  return {
    open: true,
    items,
    // Inside the window on both axes: a menu opened near the bottom edge that
    // runs off it is a menu whose last item cannot be clicked.
    insideWindow:
      rect.right <= window.innerWidth + 1 &&
      rect.bottom <= window.innerHeight + 1 &&
      rect.left >= -1 &&
      rect.top >= -1,
    // Over the tree, not under it: the panel and the editor both paint after
    // it in document order.
    onTop: (() => {
      const at = document.elementFromPoint(rect.left + 8, rect.top + rect.height - 8)
      return at !== null && panel.contains(at)
    })(),
    background: sample ? getComputedStyle(panel).backgroundColor : null,
  }
})

// Naming: the row appears in the list, at the depth the file will have, with a
// field that already has focus — otherwise the first keystroke goes to the
// editor behind it.
await page.screenshot({ path: 'tools/tree-menu.png' })

const naming = await (async () => {
  if (!menu.open) return { shown: false }
  await page.click('.tree-menu button:nth-of-type(1)')
  await page.waitForTimeout(200)
  return page.evaluate(() => {
    const row = document.querySelector('.tree-naming')
    const field = document.querySelector('.tree-name-input')
    const tree = document.querySelector('.tree')
    if (!row || !field || !tree) return { shown: false }
    const rowRect = row.getBoundingClientRect()
    const treeRect = tree.getBoundingClientRect()
    return {
      shown: true,
      focused: document.activeElement === field,
      // Inside the panel, not spilling past its right edge into the editor.
      insidePanel: rowRect.right <= treeRect.right + 1 && rowRect.left >= treeRect.left - 1,
      width: field.getBoundingClientRect().width,
      menuGone: document.querySelectorAll('.tree-menu').length === 0,
    }
  })
})()

await page.screenshot({ path: 'tools/tree-naming.png' })
await page.keyboard.press('Escape')
await page.waitForTimeout(200)

check(menu.open, 'a right click on a file opened no menu')
if (menu.open) {
  check(
    menu.items.length === 4,
    `the menu offers ${menu.items.length} items, expected four (two to make, rename, delete)`,
  )
  check(
    menu.items.some((item) => item.toLowerCase().includes('recycle bin')),
    `the menu does not say where a deleted file goes — items were ${JSON.stringify(menu.items)}`,
  )
  check(menu.insideWindow, 'the menu runs off the edge of the window')
  check(menu.onTop, 'the menu is drawn under the tree rather than over it')
  check(
    menu.background !== 'rgba(0, 0, 0, 0)',
    'the menu has no background, so the tree reads through it',
  )
}
check(naming.shown, 'choosing "New note" did not offer a row to type a name in')
if (naming.shown) {
  check(naming.menuGone, 'the menu stayed open after an item was chosen')
  check(naming.focused, 'the name field does not have focus, so the first keystroke is lost')
  check(naming.insidePanel, 'the name field spills out of the tree panel')
  check(naming.width > 60, `the name field is ${Math.round(naming.width)}px wide, which is a slot`)
}

await page.keyboard.press('Control+Shift+e')
await page.waitForTimeout(300)
const treeAgain = await page.evaluate(() => document.querySelectorAll('.tree').length)

check(treeClosed === 0, 'the file tree is open before anything asked for it')
check(tree.open, 'Ctrl+Shift+E did not open the file tree')
check(tree.width > 80, `the tree is ${Math.round(tree.width)}px wide, which is not a panel`)
check(
  Math.abs(tree.height - tree.editorHeight) < 2,
  `the tree is ${Math.round(tree.height)}px tall beside a ${Math.round(
    tree.editorHeight,
  )}px editor, so it stops partway down the window`,
)
check(tree.editorWidth > 200, `the editor is left ${Math.round(tree.editorWidth)}px, which is not a column`)
check(!tree.overflows, 'the tree pushes the window into horizontal scrolling')
// The branch holding the open document opens with the tree: without it the
// highlight marking the current file is never on screen, which makes it not a
// highlight at all.
check(
  tree.rows.some((row) => row.includes('long.md')),
  `the branch holding the open file did not open — rows were ${JSON.stringify(tree.rows)}`,
)
check(tree.current === 1, `the open file is marked ${tree.current} times, expected once`)
check(treeAgain === 0, 'Ctrl+Shift+E did not close the file tree again')

// ------------------------------------------------------------- contrast --

// Every glyph on the screens that carry the window's small text, in both
// themes, against what it is drawn on — see `glyph-contrast.mjs` for what this
// sees that the palette test cannot. The dark theme is reached both ways it
// can be: by the user's choice and by the system's, since the stylesheet
// states the dark palette once for each. And light is chosen on a dark system
// too, which is where a choice that stopped at the palette showed: the
// checkboxes and the slider of the settings, drawn by the webview itself,
// followed the system and came out dark in a light window.
const THEMES = [
  ['light', 'light', 'light'],
  ['light on a dark system', 'dark', 'light'],
  ['dark', 'light', 'dark'],
  ['dark by the system', 'dark', null],
]
const glyphs = []
const schemes = []
async function auditScene(scene, on = page) {
  for (const [theme, scheme, attribute] of THEMES) {
    await on.emulateMedia({ colorScheme: scheme })
    await on.evaluate((value) => {
      if (value === null) delete document.documentElement.dataset.theme
      else document.documentElement.dataset.theme = value
    }, attribute)
    await on.waitForTimeout(60)
    glyphs.push({ scene, theme, ...(await on.evaluate(auditGlyphs)) })
    // The scheme a control the webview draws is painted in: `light dark`
    // leaves it to the system, anything else names it.
    const control = await on.evaluate(() => {
      const control = document.querySelector('input[type="checkbox"], input[type="range"], select')
      return control === null ? null : getComputedStyle(control).colorScheme
    })
    if (control !== null) schemes.push({ scene, theme, system: scheme, control })
  }
}

function usedScheme(declared, system) {
  if (declared === 'light dark') return system
  if (declared === 'normal') return 'light'
  return declared
}

// The measure first measures itself. A probe it must fail and one it must
// pass: without them, an audit that stopped seeing anything — a walker that
// finds no text, a colour that parses as transparent — passes every screen.
const probe = await page.evaluate((source) => {
  const audit = new Function(`return (${source})()`)
  const host = document.createElement('div')
  host.style.cssText = 'position:fixed;top:0;left:0;z-index:99;background:#ffffff;font-size:12px'
  host.innerHTML =
    '<span class="probe-grey" style="color:#999999">unreadable</span>' +
    '<span class="probe-ink" style="color:#595959">readable</span>' +
    '<span class="probe-faded" style="color:#595959;opacity:0.5">faded</span>'
  document.body.append(host)
  const { below } = audit()
  host.remove()
  return below.map((entry) => entry.where)
}, auditGlyphs.toString())
check(probe.includes('span.probe-grey'), 'the contrast audit passed #999 on white, so it measures nothing')
check(!probe.includes('span.probe-ink'), 'the contrast audit failed #595959 on white, which clears 7:1')
check(probe.includes('span.probe-faded'), 'the contrast audit does not see an opacity, which is what it is for')

// The main window: a second tab behind the active one, so a tab at rest is on
// screen, with both panels open beside the text.
await page.click('.cm-content')
await page.keyboard.press('Control+n')
await page.waitForTimeout(200)
await page.keyboard.press('Control+Shift+Tab')
await page.waitForTimeout(200)
await page.keyboard.press('Control+Shift+e')
await page.waitForTimeout(300)
await page.keyboard.press('Control+Shift+o')
await page.waitForTimeout(300)
const sceneShape = await page.evaluate(() => ({
  tabs: document.querySelectorAll('.tab').length,
  tree: document.querySelectorAll('.tree').length,
  outline: document.querySelectorAll('.outline').length,
}))
check(
  sceneShape.tabs === 2 && sceneShape.tree === 1 && sceneShape.outline === 1,
  `the contrast scene is not set: ${JSON.stringify(sceneShape)}, expected two tabs and both panels`,
)
await auditScene('the window')
await page.keyboard.press('Control+Shift+o')
await page.keyboard.press('Control+Shift+e')
await page.waitForTimeout(200)

await page.keyboard.press('Control+Shift+b')
await page.waitForTimeout(300)
await auditScene('what links here')
await page.keyboard.press('Control+Shift+b')
await page.waitForTimeout(200)

// The history of a note, and a past version beside it. What is measured is what a
// unit test cannot see: the pane takes its share beside the note rather than over
// or under it, its text is drawn, and the panel holds long lines by wrapping them.
await page.keyboard.press('Control+Shift+g')
await page.waitForSelector('.history-item', { timeout: 2_000 }).catch(() => {
  failures.push('Ctrl+Shift+G did not open the history panel with its rows')
})
await page.click('.history-item')
await page.waitForSelector('.history-line', { timeout: 2_000 }).catch(() => {
  failures.push('opening a row of the history drew no lines')
})
await page.click('.history-show')
await page.waitForSelector('.past .cm-content', { timeout: 2_000 }).catch(() => {
  failures.push('Show this version drew no pane')
})
await page.waitForTimeout(150)
const history = await page.evaluate(() => {
  const box = (selector) => {
    const element = document.querySelector(selector)
    if (!element) return null
    const rect = element.getBoundingClientRect()
    return { x: rect.x, y: rect.y, w: rect.width, h: rect.height }
  }
  const panel = document.querySelector('.history')
  return {
    note: box('.pane:not(.past)'),
    past: box('.past'),
    pastText: box('.past .cm-content'),
    panel: box('.history'),
    overflow: panel ? panel.scrollWidth - panel.clientWidth : null,
    reading: document.querySelectorAll('.past .cm-reading').length,
    heading: document.querySelector('.past .cm-md-h1')?.textContent ?? null,
    marks: [...document.querySelectorAll('.history-line')].map(
      (line) => getComputedStyle(line, '::before').content,
    ),
  }
})
if (history.note && history.past && history.panel) {
  check(history.note.w >= 200, `the note beside a past version is ${Math.round(history.note.w)}px wide`)
  check(history.past.w >= 200, `a past version is ${Math.round(history.past.w)}px wide`)
  check(
    history.past.x >= history.note.x + history.note.w - 1,
    'a past version is not beside the note',
  )
  check(
    history.panel.x >= history.past.x + history.past.w - 1,
    'the history panel is not beside the past version',
  )
  check(history.pastText !== null && history.pastText.h > 100, 'the text of a past version is not drawn')
} else {
  failures.push(`the history scene is not set: ${JSON.stringify(history)}`)
}
check(history.reading === 1, 'a past version is not in reading mode, so it can be typed in')
check(history.heading !== null, 'a past version is not drawn as the note is')
check(history.overflow === 0, `the history panel scrolls sideways by ${history.overflow}px`)
check(
  ['"-"', '"+"'].every((mark) => history.marks.includes(mark)),
  `a changed line says what it is only by its tint: ${history.marks.join(' ')}`,
)
await auditScene('the history of a note')
await page.keyboard.press('Escape')
await page.waitForTimeout(100)
check((await page.locator('.past').count()) === 0, 'Escape did not close a past version')
await page.keyboard.press('Control+Shift+g')
await page.waitForTimeout(200)
check((await page.locator('.history').count()) === 0, 'Ctrl+Shift+G did not close the history panel')

await page.keyboard.press('Control+,')
await page.waitForTimeout(400)
check((await page.locator('.settings').count()) === 1, 'Ctrl+, did not open the settings')
await auditScene('the settings')

// The two windows over them. An `Enter` on its way somewhere else must press
// nothing in either, and `Escape` takes one away and leaves the settings.
await page.getByRole('radio', { name: 'Alpha' }).click()
check(
  await page.evaluate(() => document.activeElement?.getAttribute('role') === 'dialog'),
  'the question about the alpha does not hold the keyboard',
)
await auditScene('the question about the alpha')
await page.keyboard.press('Escape')
await page.waitForTimeout(100)
check((await page.locator('.update-dialog').count()) === 0, 'Escape did not close the question about the alpha')
check((await page.locator('.settings').count()) === 1, 'Escape closed the settings under the question too')

await page.locator('.settings').getByRole('button', { name: 'What is new in 1.5.0' }).click()
await page.locator('.update-notes h3').first().waitFor()
const update = await page.evaluate(() => {
  const dialog = document.querySelector('.update-dialog')
  const notes = document.querySelector('.update-notes')
  const box = dialog.getBoundingClientRect()
  return {
    inside: box.top >= 0 && box.bottom <= window.innerHeight,
    scrolls: notes.scrollHeight > notes.clientHeight,
    sideways: dialog.scrollWidth - dialog.clientWidth,
    buttons: [...dialog.querySelectorAll('.update-actions button')].every(
      (button) => button.getBoundingClientRect().bottom <= box.bottom,
    ),
  }
})
check(update.inside && update.buttons, `the update does not fit the window: ${JSON.stringify(update)}`)
check(update.scrolls, 'a year of notes does not scroll inside the update')
check(update.sideways === 0, `the update scrolls sideways by ${update.sideways}px`)
await auditScene('the update')
await page.keyboard.press('Escape')
await page.waitForTimeout(200)
check((await page.locator('.status-update').textContent()) === '↑ 1.5.0', 'the status line does not name the update')

await page.keyboard.press('Control+Shift+p')
await page.waitForTimeout(300)
check((await page.locator('.palette').count()) === 1, 'Ctrl+Shift+P did not open the palette')
await auditScene('the palette')
await page.keyboard.press('Escape')
await page.waitForTimeout(200)

// ------------------------------------------------- a launch at a line --

// `scheda notes.md:200`. Far down the note, so that being there is not an accident
// of the first screen. The status bar reading the line is not enough: the shell
// moves the editor after the first frame, which sends a scroller back to its top
// with the caret still where it was.
const linePage = await browser.newPage({ viewport: { width: 1000, height: 700 } })
linePage.on('pageerror', (error) => failures.push(`uncaught at a line: ${error.message}`))
await linePage.addInitScript(() => {
  window.__launchLine = 200
})
await linePage.addInitScript(launchWithAFile, LONG_DOCUMENT)
await linePage.goto(`http://localhost:${port}/`)
await linePage.waitForSelector('.status', { timeout: 10_000 })
await linePage.waitForTimeout(500)
const atLine = await linePage.evaluate(() => {
  const scroller = document.querySelector('.cm-scroller').getBoundingClientRect()
  const line = document.querySelector('.cm-activeLine')?.getBoundingClientRect()
  return {
    status: document.querySelector('.status')?.textContent ?? '',
    inView: line !== undefined && line.top >= scroller.top && line.bottom <= scroller.bottom,
    middle: line === undefined ? null : Math.abs((line.top + line.bottom) / 2 - (scroller.top + scroller.bottom) / 2),
    height: scroller.height,
  }
})
await linePage.close()
check(atLine.status.includes('Ln 200,'), `a launch at line 200 left the caret at: ${atLine.status}`)
check(atLine.inView, 'a launch at a line has the caret there and the line off the screen')
check(
  atLine.middle !== null && atLine.middle < atLine.height / 4,
  `the line a launch named is ${Math.round(atLine.middle ?? -1)}px from the middle of the pane`,
)

// ---------------------------------------------------- a folder's window --

// A window that comes back with a folder open and no file in front: the
// folder's own empty window, with the tree beside it. A page of its own, since
// the stub above is a launch with a file. What is measured is what the stage
// promised and a unit test cannot see: the tree comes out by itself, and the
// list of the folder's notes is drawn over the editor rather than over the
// tree - centred on the window, the column would cover the tree's right edge.
const folderPage = await browser.newPage({ viewport: { width: 1000, height: 700 } })
folderPage.on('pageerror', (error) => failures.push(`uncaught in the folder's window: ${error.message}`))
const launchWithAFolder = () => {
  window.__TAURI_INTERNALS__ = {
    invoke: async (command) => {
      if (command === 'plugin:event|listen') return 0
      if (command === 'take_preloaded') return null
      if (command === 'load_settings') {
        return {
          theme: 'system',
          fontSize: 15,
          columnWidth: 46.0,
          recent: ['/notes/plan.md', '/elsewhere/todo.md', '/notes/garden/beds.md'],
          closeBrackets: false,
          spellcheck: false,
          autosave: false,
          keys: {},
          quickNoteFile: null,
          quickNoteKey: 'Win+Shift+N',
        }
      }
      if (command === 'settings_status') return { path: '/config/scheda/settings.json', newer: null }
      if (command === 'load_session') {
        return { tabs: [], active: null, beside: null, focused: 0, folder: '/notes', roots: ['/notes'] }
      }
      if (command === 'restore_drafts') return []
      if (command === 'take_handovers') return []
      if (command === 'read_tree') {
        return {
          root: '/notes',
          name: 'notes',
          entries: [
            { name: 'garden', path: '/notes/garden', children: [{ name: 'beds.md', path: '/notes/garden/beds.md' }] },
            { name: 'plan.md', path: '/notes/plan.md' },
          ],
        }
      }
      return null
    },
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    transformCallback: (callback) => {
      const id = Math.floor(Math.random() * 1e9)
      window[`_${id}`] = callback
      return id
    },
  }
}
await folderPage.addInitScript(launchWithAFolder)
await folderPage.goto(`http://localhost:${port}/`)
await folderPage.waitForSelector('.recent-folder', { timeout: 10_000 }).catch(() => {
  failures.push("the folder's empty window never appeared")
})
await folderPage.waitForSelector('.tree-root', { timeout: 10_000 }).catch(() => {
  failures.push('the tree did not come out for the folder the window came back with')
})
const folderWindow = await folderPage.evaluate(() => {
  const box = (element) => {
    if (!element) return null
    const rect = element.getBoundingClientRect()
    return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }
  }
  const recent = document.querySelector('.recent')
  // What can be clicked in the list: the column itself lets clicks through.
  const items = [...document.querySelectorAll('.recent-folder, .recent-item, .recent-hint')].map(box)
  return {
    name: document.querySelector('.recent-folder')?.textContent ?? null,
    listed: [...document.querySelectorAll('.recent-name')].map((name) => name.textContent),
    inEditor: recent !== null && recent.parentElement?.classList.contains('editor-host'),
    tree: box(document.querySelector('.tree')),
    editor: box(document.querySelector('.editor-host')),
    items,
  }
})
check(folderWindow.name === 'notes', `the folder's empty window names ${JSON.stringify(folderWindow.name)}`)
check(
  JSON.stringify(folderWindow.listed) === JSON.stringify(['plan.md', 'beds.md']),
  `the folder's empty window lists ${JSON.stringify(folderWindow.listed)}, expected only what is in the folder`,
)
check(folderWindow.inEditor, "the folder's empty window is not drawn over the editor")
if (folderWindow.tree && folderWindow.editor) {
  for (const item of folderWindow.items) {
    check(
      item.left >= folderWindow.tree.right - 0.5 && item.right <= folderWindow.editor.right + 0.5,
      `a row of the folder's empty window (${Math.round(item.left)}–${Math.round(item.right)}px) ` +
        `is under the tree, which ends at ${Math.round(folderWindow.tree.right)}px`,
    )
  }
}
await auditScene("a folder's window", folderPage)
await folderPage.close()

// ------------------------------------------------------ the opening screen --

// The other launch: nothing to open, in the window the core gives the address
// that shows the picture. The scripts are held back, which is the moment it is
// there for and the one a fast machine never shows; what is asked is that it
// waits its quarter of a second, stands in the middle of the window, and is
// gone once the window has something of its own to show.
for (const { address, stub, shows } of [
  { address: '/#bare', stub: launchWithAFolder, shows: true },
  // A launch with a file has no such address, so nothing shows in the same
  // moment, before any script has had a say.
  { address: '/', stub: launchWithAFile, shows: false },
]) {
  const opening = await browser.newPage({ viewport: { width: 1000, height: 700 } })
  opening.on('pageerror', (error) => failures.push(`uncaught while opening ${address}: ${error.message}`))
  await opening.addInitScript(stub, LONG_DOCUMENT)
  let release = () => {}
  const released = new Promise((resolve) => {
    release = resolve
  })
  await opening.route('**/assets/*.js', async (route) => {
    await released
    await route.continue()
  })
  await opening.goto(`http://localhost:${port}${address}`, { waitUntil: 'commit' })
  await opening.waitForSelector('.splash', { state: 'attached', timeout: 10_000 })
  await opening.waitForFunction(() => document.styleSheets.length > 0)

  // The clock is the animation's own, moved by hand: a check that waited 250ms
  // on a busy machine would sometimes be measuring the machine.
  const seen = await opening.evaluate(() => {
    const splash = document.querySelector('.splash')
    const at = (time) => {
      for (const animation of splash.getAnimations()) {
        animation.pause()
        animation.currentTime = time
      }
      const style = getComputedStyle(splash)
      return style.display !== 'none' && style.visibility === 'visible'
    }
    const early = at(249)
    const late = at(251)
    const box = (selector) => {
      const { left, width, height } = document.querySelector(selector).getBoundingClientRect()
      return { left, width, height }
    }
    return { early, late, whole: box('.splash'), mark: box('.splash-mark'), track: box('.splash-track') }
  })
  check(!seen.early, `${address}: the opening screen is up before a quarter of a second has passed`)
  check(
    seen.late === shows,
    `${address}: the opening screen ${seen.late ? 'shows' : 'does not show'} while the scripts are on their way`,
  )
  if (shows) {
    check(
      seen.whole.width === 1000 && seen.whole.height === 700,
      `the opening screen is ${seen.whole.width}×${seen.whole.height}px in a window of 1000×700`,
    )
    // dowel's proportions: the mark at 56px, the track at 160px, both centred.
    for (const [what, box, width] of [
      ['mark', seen.mark, 56],
      ['track', seen.track, 160],
    ]) {
      check(
        box.width === width && Math.abs(box.left + width / 2 - 500) <= 0.5,
        `the opening screen's ${what} is ${box.width}px wide at ${box.left}px`,
      )
    }
  }

  release()
  await opening.waitForSelector('.status', { timeout: 10_000 }).catch(() => {
    failures.push(`${address}: the shell never came up once the scripts were there`)
  })
  await opening
    .waitForSelector('.splash', { state: 'detached', timeout: 10_000 })
    .catch(() => failures.push(`${address}: the opening screen never left`))
  await opening.close()
}

// The settings carry the controls the webview draws, so they are where a
// theme that did not reach them shows; no control measured means the probe
// saw nothing.
check(
  schemes.some(({ scene }) => scene === 'the settings'),
  'no control drawn by the webview was found on the settings screen',
)
for (const { scene, theme, system, control } of schemes) {
  const expected = theme.startsWith('dark') ? 'dark' : 'light'
  const used = usedScheme(control, system)
  check(
    used === expected,
    `${scene}, ${theme}: the controls the webview draws are ${used} (color-scheme: ${control}), expected ${expected}`,
  )
}

for (const { scene, theme, measured, below } of glyphs) {
  // A screen with almost nothing measured is a screen that did not open.
  check(measured >= 8, `${scene}, ${theme}: only ${measured} runs of text measured`)
  for (const entry of below) {
    failures.push(
      `${scene}, ${theme}: ${entry.where} "${entry.text}" (${entry.size}) is ${entry.ratio}:1, ` +
        `under ${entry.floor}:1 — ${entry.ink} on ${entry.ground}`,
    )
  }
}

await browser.close()
server.close()

// Nothing the window shows *instead* of the text may be in the chunk that
// paints the text.
//
// The splash and the frame are the line's common chrome, and both live in the
// shell, which is imported after the first paint on purpose (ADR 0001). That is
// an ordering nothing in the running page can demonstrate: a splash bundled
// into the entry chunk would still never appear — it would simply have been
// downloaded, parsed and executed in front of the first character, and the only
// symptom would be a slower start that gets blamed on the machine. The stage
// asked for the first-paint measure not to get worse, and the honest way to
// hold that is the build's shape rather than a stopwatch on a busy laptop
// (task 1379 is about how little that stopwatch is worth here).
const entry = /src="([^"]*\/assets\/index-[^"]*\.js)"/.exec(
  fs.readFileSync(path.join(dist, 'index.html'), 'utf8'),
)
if (!entry) {
  failures.push('could not tell which chunk the page loads first')
} else {
  const code = fs.readFileSync(path.join(dist, entry[1]), 'utf8')
  // The class names, because they survive minification while function names do
  // not. `splash-sweep` is the keyframe, `window-buttons` the frame's controls.
  for (const mark of ['splash-sweep', 'splash-track', 'window-buttons']) {
    if (code.includes(mark)) {
      failures.push(`the first chunk carries "${mark}" — the chrome is in front of the text`)
    }
  }
}

if (failures.length > 0) {
  console.error('layout check failed:')
  for (const failure of failures) console.error(`  - ${failure}`)
  process.exit(1)
}

console.log('layout check passed')
console.log(
  `contrast: ${glyphs.reduce((sum, { measured }) => sum + measured, 0)} runs of text measured on ` +
    `${new Set(glyphs.map(({ scene }) => scene)).size} screens in ${THEMES.length} themes, none under its floor`,
)
if (process.env.LAYOUT_VERBOSE) {
  console.log(JSON.stringify(layout, null, 2))
}
