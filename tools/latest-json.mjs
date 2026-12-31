// Writes latest.json: what an installed scheda reads to learn that a newer one
// is out, what it brings, where to take it and how it is signed (ADR 0025).
//
//   node tools/latest-json.mjs <version> <folder with the bundles' .sig files>
//
// The key scheda is built with decides about the signatures. With one in
// tauri.conf.json every bundle has to come with its signature: a system left
// out would never hear of an update. Without one no scheda can check any, so
// the file goes out unsigned, and an installed scheda says what is new and how
// to install it.

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** How many versions back the notes reach: scheda shows the ones it missed. */
const VERSIONS = 30

/** What the changelog says of scheda itself and not of how it is made. */
const FOR_READERS = new Set(['Breaking Changes', 'Features', 'Bug Fixes', 'Performance'])

/** The file an update comes as, on each system there is a build for. */
const bundles = (version) => ({
  'windows-x86_64': `scheda_${version}_x64-setup.exe`,
  'darwin-aarch64': `scheda_${version}_aarch64.app.tar.gz`,
  'linux-x86_64': `scheda_${version}_amd64.AppImage`,
})

/** A version of the changelog, with the groups a reader has no use for left
 *  out. A version that was nothing else says so: an empty one would look like a
 *  fault of the window. */
function forReaders(section) {
  const [heading, ...groups] = section.split(/^(?=### )/m)
  const kept = groups.filter((group) => FOR_READERS.has(group.slice(4, group.indexOf('\n')).trim()))
  const words = groups.length > 0 && kept.length === 0 ? '\nRepairs inside, nothing you would see.\n\n' : ''
  return heading.trimEnd() + '\n' + words + (kept.length > 0 ? `\n${kept.join('')}` : '')
}

/** The notes: the newest versions of the changelog, which has to begin with
 *  this one. */
export function notesOf(changelog, version) {
  const sections = changelog
    .replaceAll('\r\n', '\n')
    .split(/^(?=## \[)/m)
    .slice(1, VERSIONS + 1)
  if (!sections[0]?.startsWith(`## [${version}]`)) throw new Error(`the changelog does not begin with ${version}`)
  return sections.map(forReaders).join('\n').trim()
}

/** The whole file. `signatures` holds one for each file named in it. */
export function latest({ version, changelog, signatures, place, files = bundles(version) }) {
  return {
    version,
    notes: notesOf(changelog, version),
    pub_date: new Date().toISOString(),
    platforms: Object.fromEntries(
      Object.entries(files).map(([system, file]) => [
        system,
        { signature: signatures[file] ?? '', url: `${place}/download/v${version}/${file}` },
      ]),
    ),
  }
}

function main([version, folder]) {
  if (!/^\d+\.\d+\.\d+(-alpha\.\d+)?$/.test(version ?? '') || folder === undefined) {
    console.error('usage: node tools/latest-json.mjs <version> <folder with the .sig files>')
    process.exit(2)
  }
  const key = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8')).plugins.updater.pubkey
  const files = Object.values(bundles(version))
  const signatures = {}
  if (key !== '') {
    const missing = files.filter((file) => !existsSync(join(folder, `${file}.sig`)))
    if (missing.length > 0) {
      console.error(`no signature for ${missing.join(', ')}`)
      process.exit(1)
    }
    for (const file of files) signatures[file] = readFileSync(join(folder, `${file}.sig`), 'utf8').trim()
  }
  const written = latest({
    version,
    changelog: readFileSync('CHANGELOG.md', 'utf8'),
    signatures,
    place: 'https://github.com/lacodda/scheda/releases',
  })
  writeFileSync(join(folder, 'latest.json'), `${JSON.stringify(written, null, 2)}\n`)
  console.log(`latest.json: ${version}, ${files.length} systems, ${key === '' ? 'unsigned: no key yet' : 'signed'}`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2))
