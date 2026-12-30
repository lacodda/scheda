// When the window is allowed to show a picture of itself instead of a note.
//
// The splash is the one piece of the line's common chrome scheda had to argue
// with, and the argument is the product: a window that paints the file before
// React exists must not then cover it. Where the picture shows and how late is
// the stylesheet's and the address's to say, which only a browser can answer:
// `tools/check-layout.mjs` opens the built page both ways. What is here is what
// the page is made of, and the one thing a script does to it: take it down.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { lowerSplash, lowerSplashAfter } from './splash'
import { Mark } from './titlebar'

const page = readFileSync(resolve(import.meta.dirname, '../index.html'), 'utf8')

const splash = () => document.querySelector('.splash')

beforeEach(() => {
  document.body.innerHTML = new DOMParser().parseFromString(page, 'text/html').body.innerHTML
})

afterEach(() => {
  document.body.innerHTML = ''
})

/** Markup as it draws, without what does not: the space between elements, the
 *  name of the gradient, and how an attribute is spelt. */
function drawn(svg: Element): string {
  const parts = [svg, ...svg.querySelectorAll('*')].map((element) => {
    const attributes = [...element.attributes]
      .map(({ name, value }) => `${name}=${value.replace(/[a-z-]*mark-pair/, 'mark')}`)
      .sort()
    return `${element.tagName} ${attributes.join(' ')}`
  })
  return `${parts.join('\n')}\n${svg.textContent.trim()}`
}

describe('the opening screen', () => {
  it('says what it is, which version it is and what it is doing', () => {
    const shown = splash()!
    expect(shown.textContent).toContain('scheda')
    expect(shown.textContent).toContain('v%APP_VERSION%')
    expect(shown.textContent).toContain('Opening')
    // Announced rather than merely drawn: the window is telling somebody who
    // cannot see it that it has not hung.
    expect(shown.getAttribute('role')).toBe('status')
    expect(shown.getAttribute('aria-live')).toBe('polite')
  })

  it('wears the mark the title bar wears', () => {
    const host = document.createElement('div')
    host.innerHTML = renderToStaticMarkup(<Mark className="splash-mark" size={56} />)
    expect(drawn(splash()!.querySelector('svg')!)).toBe(drawn(host.querySelector('svg')!))
  })

  // Ids are the document's: a gradient of this name in an element that is not
  // displayed would leave the mark in the title bar unpainted.
  it('keeps its gradient to itself', () => {
    const name = splash()!.querySelector('linearGradient')!.id
    expect(renderToStaticMarkup(<Mark />)).not.toContain(name)
  })

  it('goes for good, and may be told so twice', () => {
    lowerSplash()
    expect(splash()).toBeNull()
    expect(() => lowerSplash()).not.toThrow()
  })

  it('stays until everything it waits on is settled, and no longer', async () => {
    let settle = () => {}
    const slow = new Promise<void>((resolve) => {
      settle = resolve
    })
    // A draft folder that cannot be read is a window that opens empty, not one
    // that sweeps for ever.
    const gone = lowerSplashAfter([slow, Promise.reject(new Error('unreadable'))])
    await Promise.resolve()
    expect(splash()).not.toBeNull()

    settle()
    await gone
    expect(splash()).toBeNull()
  })
})
