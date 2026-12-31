import { describe, expect, it, vi } from 'vitest'

vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn() }))
const { blocksOf, piecesOf } = await import('./release-notes')

describe('the notes of a release', () => {
  it('are groups with a bullet for each change', () => {
    expect(blocksOf('### Features\n- One\n- Two\n  goes on\n\n### Bug Fixes\n- Three')).toEqual([
      { kind: 'heading', text: 'Features' },
      { kind: 'list', items: ['One', 'Two goes on'] },
      { kind: 'heading', text: 'Bug Fixes' },
      { kind: 'list', items: ['Three'] },
    ])
  })

  it('may be sentences, and a blank line parts them', () => {
    expect(blocksOf('One sentence\nover two lines.\n\nAnother.')).toEqual([
      { kind: 'text', text: 'One sentence over two lines.' },
      { kind: 'text', text: 'Another.' },
    ])
    expect(blocksOf('')).toEqual([])
  })

  it('carry code and links, and nothing else is read into them', () => {
    expect(piecesOf('Run `scheda --wait`, see [the page](https://example.com/a).')).toEqual([
      { kind: 'text', text: 'Run ' },
      { kind: 'code', text: 'scheda --wait' },
      { kind: 'text', text: ', see ' },
      { kind: 'link', text: 'the page', url: 'https://example.com/a' },
      { kind: 'text', text: '.' },
    ])
    // Only the web's own addresses: notes come from the network.
    expect(piecesOf('[here](file:///C:/x) *and* <b>')).toEqual([
      { kind: 'text', text: '[here](file:///C:/x) *and* <b>' },
    ])
  })
})
