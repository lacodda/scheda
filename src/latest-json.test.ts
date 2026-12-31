// The file an installed scheda learns of a newer one from (`tools/latest-json.mjs`).
import { describe, expect, it } from 'vitest'

interface Maker {
  notesOf(changelog: string, version: string): string
  latest(release: {
    version: string
    changelog: string
    signatures: Record<string, string>
    place: string
  }): { version: string; notes: string; platforms: Record<string, { signature: string; url: string }> }
}

// A build script with no types of its own.
const maker = '../tools/latest-json.mjs'
const { notesOf, latest } = (await import(/* @vite-ignore */ maker)) as Maker

const CHANGELOG = `# Changelog

Words of its own.

## [1.5.0] - 2027-01-14

### Bug Fixes
- Mended

### CI
- Of no use to a reader

### Features
- Five

## [1.4.1] - 2027-01-10

### Build
- Of no use to a reader

## [1.4.0] - 2027-01-01

### Features
- Four
`

describe('the feed of a release', () => {
  it('tells the reader what changed for them, by version', () => {
    expect(notesOf(CHANGELOG.replaceAll('\n', '\r\n'), '1.5.0').replace(/\n+/g, '\n')).toBe(
      [
        '## [1.5.0] - 2027-01-14',
        '### Bug Fixes',
        '- Mended',
        '### Features',
        '- Five',
        '## [1.4.1] - 2027-01-10',
        'Repairs inside, nothing you would see.',
        '## [1.4.0] - 2027-01-01',
        '### Features',
        '- Four',
      ].join('\n'),
    )
  })

  it('is not made from a changelog that has not got to the release yet', () => {
    expect(() => notesOf(CHANGELOG, '1.6.0')).toThrow('does not begin with 1.6.0')
  })

  it('names a file for every system there is a build for, in the release of the version', () => {
    const feed = latest({
      version: '1.5.0',
      changelog: CHANGELOG,
      signatures: { 'scheda_1.5.0_x64-setup.exe': 'signed' },
      place: 'https://example.com/releases',
    })
    expect(Object.keys(feed.platforms).sort()).toEqual(['darwin-aarch64', 'linux-x86_64', 'windows-x86_64'])
    expect(feed.platforms['windows-x86_64']).toEqual({
      signature: 'signed',
      url: 'https://example.com/releases/download/v1.5.0/scheda_1.5.0_x64-setup.exe',
    })
    // Not signed is said, and not left out: the updater reads the whole file.
    expect(feed.platforms['linux-x86_64']!.signature).toBe('')
  })
})
