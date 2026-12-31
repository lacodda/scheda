// Updates an installed scheda to a newer one, for real, on Windows.
//
//   node tools/rehearse-update.mjs
//
// The one part of a program nothing else can check in time: an updater that is
// broken is found out by the release after it, on every machine that has it. So
// two schedas are built with a key made for the occasion, the older is
// installed, and a person's evening with it is played through the window: files
// open, one of them unsaved, a terminal waiting on another. It is offered an
// update that somebody else signed, then an old installer under a new number,
// and has to refuse both; then the real one.
//
// It installs scheda over whatever scheda the machine has, so it runs in CI and
// nowhere else.

import { execFileSync, spawn } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { chromium } from 'playwright'
import { latest } from './latest-json.mjs'

if (process.env.CI !== 'true' || process.platform !== 'win32') {
  console.error('This installs scheda over the one the machine has: it is for a Windows runner in CI.')
  process.exit(2)
}

const OLDER = '0.0.1'
const NEWER = '0.0.2'
const DEBUGGING_PORT = 9333
const work = mkdtempSync(join(tmpdir(), 'scheda-update-'))
const program = join(process.env.LOCALAPPDATA, 'scheda', 'scheda.exe')

const step = (words) => console.log(`\n== ${words}`)
const tauri = (...args) => execFileSync('pnpm', ['tauri', ...args], { stdio: 'inherit', shell: true })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function must(truth, words) {
  if (!truth) throw new Error(words)
  console.log(`   ${words}: yes`)
}

async function until(words, ask, seconds = 60) {
  const end = Date.now() + seconds * 1000
  let last
  while (Date.now() < end) {
    try {
      const answer = await ask()
      if (answer) {
        console.log(`   ${words}: yes`)
        return answer
      }
    } catch (error) {
      last = error
    }
    await sleep(250)
  }
  throw new Error(`not in ${seconds} s: ${words}${last ? ` (${last})` : ''}`)
}

// ------------------------------------------------------------- the builds --

function makeKey(name) {
  const file = join(work, name)
  tauri('signer', 'generate', '--ci', '--password', '""', '--write-keys', file)
  return { file, public: readFileSync(`${file}.pub`, 'utf8').trim() }
}

function build(version, key) {
  const config = join(work, `${version}.json`)
  writeFileSync(config, JSON.stringify({ version, plugins: { updater: { pubkey: key.public } } }))
  // Not optimised: what is rehearsed is the order of things, not their speed.
  tauri('build', '--debug', '--bundles', 'nsis', '--config', config)
  return join('src-tauri', 'target', 'debug', 'bundle', 'nsis', `scheda_${version}_x64-setup.exe`)
}

function sign(file, version, key) {
  tauri('signer', 'sign', '--private-key-path', key.file, '--password', '""', '--app-version', version, file)
  return readFileSync(`${file}.sig`, 'utf8').trim()
}

step('Build an older scheda and a newer one')
const key = makeKey('key')
const stranger = makeKey('stranger')
const older = build(OLDER, key)
const newer = build(NEWER, key)
const strangersSignature = sign(newer, NEWER, stranger)
const signature = sign(newer, NEWER, key)

// ----------------------------------------------------------- the releases --

/** The release on offer: its version, and the signature of the newer setup. */
let offered = { version: NEWER, signature: strangersSignature }
/** An early build beside it, on the alpha channel. */
const EARLY = '1.0.0-alpha.2'
const asked = []

function feedOf(version, signature, place) {
  const file = basename(newer)
  return JSON.stringify(
    latest({
      version,
      changelog: `# Changelog\n\n## [${version}] - 2027-01-14\n\n### Features\n- What is new\n\n## [${OLDER}]\n- What was\n`,
      signatures: { [file]: signature },
      place,
      files: { 'windows-x86_64': file },
    }),
  )
}

const server = http.createServer((request, response) => {
  asked.push(request.url)
  const place = `http://127.0.0.1:${server.address().port}/releases`
  if (request.url === '/releases/latest/download/latest.json') {
    response.end(feedOf(offered.version, offered.signature, place))
  } else if (request.url === '/releases/latest/download/channels.json') {
    response.end(JSON.stringify({ format: 1, channels: { alpha: { version: EARLY } } }))
  } else if (request.url === `/releases/download/v${EARLY}/latest.json`) {
    response.end(feedOf(EARLY, signature, place))
  } else if (request.url.endsWith(basename(newer))) {
    const bytes = readFileSync(newer)
    response.writeHead(200, { 'content-length': bytes.length })
    response.end(bytes)
  } else {
    response.writeHead(404).end()
  }
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))

// ------------------------------------------------------------- the evening --

step('Install the older one')
execFileSync(older, ['/S'], { stdio: 'inherit' })
// The window is driven through the engine's own debugging port. By the
// registry, because the scheda the installer starts takes no environment of ours.
// The machine's half and not the user's: a runner's programs are elevated, and
// the engine does not let the user's settings reach an elevated program.
execFileSync('reg', [
  'add', 'HKLM\\Software\\Policies\\Microsoft\\Edge\\WebView2\\AdditionalBrowserArguments',
  '/v', 'scheda.exe', '/t', 'REG_SZ', '/d', `--remote-debugging-port=${DEBUGGING_PORT}`, '/f',
])

const notes = join(work, 'notes')
mkdirSync(notes)
const note = join(notes, 'note.md')
const message = join(notes, 'message.md')
writeFileSync(note, 'as opened\r\n')
writeFileSync(message, 'a message\n')

const env = { ...process.env, SCHEDA_RELEASES: `http://127.0.0.1:${server.address().port}/releases` }
const first = spawn(program, [note], { env, stdio: 'ignore' })
const firstEnded = new Promise((resolve) => first.on('exit', resolve))

let browser
let page

async function connect() {
  browser = await until(
    'the window answers',
    () => chromium.connectOverCDP(`http://127.0.0.1:${DEBUGGING_PORT}`, { timeout: 2000 }),
    90,
  )
  page = await until('its page is there', () =>
    browser
      .contexts()
      .flatMap((context) => context.pages())
      .find((candidate) => candidate.url().includes('localhost') && !candidate.url().includes('quick')),
  )
  await page.locator('.status').waitFor()
}

const text = (selector) => page.locator(selector).first().textContent()
const tab = (name) => page.locator('.tab', { hasText: name }).first()

/** What the programs of these names were started with, one to a line. */
function commandLines(names) {
  const filter = names.map((name) => `Name='${name}'`).join(' or ')
  const list = `Get-CimInstance Win32_Process -Filter "${filter}" | ForEach-Object CommandLine`
  return execFileSync('powershell', ['-NoProfile', '-Command', list]).toString()
}

/** Asks for what is out again, through the settings, and opens the offer. */
async function offer(version) {
  await page.keyboard.press('Control+,')
  await page.getByRole('button', { name: 'Check for updates' }).click()
  await page.getByRole('button', { name: `What is new in ${version}` }).click()
  await page.locator('.update-notes h3').first().waitFor()
}

try {
  step('Work in it')
  await connect()
  // A program is waiting on a file, as git waits on a commit message.
  const waiting = spawn(program, ['--wait', message], { env, stdio: 'ignore' })
  const waited = new Promise((resolve) => waiting.on('exit', resolve))
  await tab('message.md').waitFor()
  await tab('note.md').click()
  await page.locator('.cm-content').first().click()
  await page.keyboard.press('Control+Home')
  await page.keyboard.type('typed ')
  await until('the tab says it is not saved', async () => (await text('.status-name')).includes('•'))

  step('It hears of a newer one by itself')
  await until('the status line says so', async () => (await text('.status-update')) === `↑ ${NEWER}`)
  await page.locator('.status-update').click()
  await page.locator('.update-notes h3').first().waitFor()
  must((await text('.update-notes')).includes('What is new'), 'it says what is new')
  must(!(await text('.update-notes')).includes('What was'), 'and nothing this one has')

  step('It is offered what somebody else signed')
  await page.getByRole('button', { name: 'Save, update and restart' }).click()
  await until('it refuses', async () => (await text('.update-dialog [role="alert"]')).includes('not signed by scheda'))
  must(readFileSync(note, 'utf8') === 'as opened\r\n', 'nothing was saved for an update that did not happen')
  await page.keyboard.press('Escape')

  step('It is offered an old installer under a new number')
  offered = { version: '9.9.9', signature }
  await offer('9.9.9')
  await page.getByRole('button', { name: 'Save, update and restart' }).click()
  await until('it refuses', async () => (await text('.update-dialog [role="alert"]')).includes('not signed by scheda'))
  await page.keyboard.press('Escape')

  step('It looks at the alpha channel, and comes back')
  await page.keyboard.press('Control+,')
  await page.getByRole('radio', { name: 'Alpha' }).click()
  await page.getByRole('button', { name: 'Move to alpha' }).click()
  await until('the early build is offered', async () => (await text('.update-state')).includes(EARLY))
  offered = { version: NEWER, signature }
  await page.getByRole('radio', { name: 'Stable' }).click()
  await until('the finished one is offered again', async () => (await text('.update-state')).includes(` ${NEWER} `))
  await page.keyboard.press('Escape')

  step('It is offered the newer one')
  await offer(NEWER)
  await page.getByRole('button', { name: 'Save, update and restart' }).click()
  must((await Promise.race([firstEnded, sleep(60_000).then(() => 'still open')])) === 0, 'the older one closed')
  must((await Promise.race([waited, sleep(10_000).then(() => 'still waiting')])) === 0, 'who waited was let go')
  must(readFileSync(note, 'utf8') === 'typed as opened\r\n', 'what was typed is in the file, in its own endings')

  step('The newer one comes up by itself')
  await browser.close().catch(() => {})
  await connect()
  await page.keyboard.press('Control+,')
  await until('it is the newer one', async () => (await text('.update-version')) === `scheda ${NEWER}`)
  await page.keyboard.press('Escape')
  await tab('note.md').waitFor()
  await tab('note.md').click()
  await until('the note is open as it was left', async () => (await text('.cm-content')).startsWith('typed as opened'))
  must((await page.locator('.status-update').count()) === 0, 'and nothing newer is offered')

  must(!commandLines(['scheda.exe']).includes('note.md'), 'it was not started with what the older one was started with')
  must(readdirSync(join(process.env.APPDATA, 'scheda', 'waiting')).length === 0, 'nobody is left waiting')

  step('A copy unpacked apart does not replace the installed one')
  await browser.close().catch(() => {})
  execFileSync('taskkill', ['/F', '/IM', 'scheda.exe'], { stdio: 'ignore' })
  const apart = join(work, 'apart')
  mkdirSync(apart)
  copyFileSync(program, join(apart, 'scheda.exe'))
  offered = { version: '0.0.3', signature }
  spawn(join(apart, 'scheda.exe'), [note], { env: { ...env, SCHEDA_HOME: join(work, 'home') }, stdio: 'ignore' })
  await connect()
  await until('it hears of the next one', async () => (await text('.status-update')) === '↑ 0.0.3')
  await page.locator('.status-update').click()
  const command = await text('.update-command code')
  must(command.startsWith('irm https://'), 'it shows the command')
  must((await page.getByRole('button', { name: /restart/ }).count()) === 0, 'and no button to replace itself')
  await page.getByRole('button', { name: 'Copy' }).click()
  await page.getByRole('button', { name: 'Copied' }).waitFor()
  const clipboard = execFileSync('powershell', ['-NoProfile', '-Command', 'Get-Clipboard']).toString().trim()
  must(clipboard === command, 'the command is on the clipboard')
  step('Done')
} catch (error) {
  console.error(error)
  console.error(`asked of the releases: ${JSON.stringify(asked)}`)
  console.error(commandLines(['scheda.exe', 'msedgewebview2.exe']))
  await page?.screenshot({ path: 'update-failed.png', timeout: 5000 }).catch(() => {})
  process.exitCode = 1
} finally {
  execFileSync('taskkill', ['/F', '/IM', 'scheda.exe'], { stdio: 'ignore' })
  server.close()
  process.exit()
}
