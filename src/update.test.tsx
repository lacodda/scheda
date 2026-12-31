// What the window does about a newer scheda: how it says where this one stands,
// and the order things happen in when the button is pressed. The order is what
// is worth holding: the window closes by itself at the end of it, so whatever
// was not put away by then is lost.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { UpdateOffer, UpdateStanding } from './core'

const core = vi.hoisted(() => ({
  updateStanding: vi.fn(),
  lookForUpdate: vi.fn(),
  setUpdateChannel: vi.fn(),
  setDailyLook: vi.fn(),
  updateOffer: vi.fn(),
  bringUpdate: vi.fn(),
  installUpdate: vi.fn(),
  onUpdateProgress: vi.fn(),
}))
vi.mock('./core', () => core)
const openUrl = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl }))

const STANDING: UpdateStanding = {
  version: '1.4.0',
  channel: 'stable',
  daily: true,
  answered: 1_760_000_000,
  newer: null,
  early: false,
}

const OFFER: UpdateOffer = {
  version: '1.5.0',
  sections: [
    { version: '1.5.0', released: '2027-01-14', notes: '### Features\n- Five' },
    { version: '1.4.1', released: null, notes: '- Mended' },
  ],
  page: 'https://example.com/releases/tag/v1.5.0',
  byHand: null,
}

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.resetAllMocks()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  core.updateStanding.mockResolvedValue(STANDING)
  core.lookForUpdate.mockResolvedValue(STANDING)
  core.updateOffer.mockResolvedValue(OFFER)
  core.bringUpdate.mockResolvedValue(undefined)
  core.installUpdate.mockResolvedValue(undefined)
  core.onUpdateProgress.mockResolvedValue(() => {})
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.resetModules()
})

const button = (name: string) =>
  [...host.querySelectorAll('button')].find((one) => one.textContent?.trim().startsWith(name))!
const press = (name: string) => act(async () => button(name).click())
const status = () => host.querySelector('.update-state')?.textContent

async function settings(asked = false) {
  const { UpdatesSection } = await import('./update')
  await act(async () => root.render(<UpdatesSection asked={asked} onOpen={() => {}} />))
}

describe('the settings', () => {
  it('say what is known, and ask nobody by being opened', async () => {
    await settings()
    expect(status()).toBe('This is the latest version.')
    expect(core.lookForUpdate).not.toHaveBeenCalled()
  })

  it('ask when they were opened to ask', async () => {
    core.lookForUpdate.mockResolvedValue({ ...STANDING, newer: '1.5.0' })
    await settings(true)
    expect(core.lookForUpdate).toHaveBeenCalledWith(true)
    expect(status()).toBe('Version 1.5.0 is out.')
    expect(button('What is new in 1.5.0')).toBeDefined()
  })

  it('do not call a question without an answer the latest version', async () => {
    core.lookForUpdate.mockRejectedValue({ message: 'The releases could not be read: no such host' })
    await settings()
    await press('Check for updates')
    expect(status()).toBe('The releases could not be read: no such host')
    // When there was an answer last is still said.
    expect(host.textContent).toContain('Last answered on')
  })

  it('say that nobody has looked yet', async () => {
    core.updateStanding.mockResolvedValue({ ...STANDING, answered: null })
    await settings()
    expect(status()).toBe('Not checked yet.')
  })

  it('ask before the alpha, and Escape stays', async () => {
    core.setUpdateChannel.mockResolvedValue({ ...STANDING, channel: 'alpha' })
    await settings()
    await press('Alpha')
    const question = () => host.querySelector('[role="dialog"]')
    // An Enter that was on its way presses nothing.
    expect(document.activeElement).toBe(question())
    const under = vi.fn()
    window.addEventListener('keydown', under)
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })))
    window.removeEventListener('keydown', under)
    expect(question()).toBeNull()
    expect(under).not.toHaveBeenCalled()
    expect(core.setUpdateChannel).not.toHaveBeenCalled()

    await press('Alpha')
    await press('Move to alpha')
    expect(core.setUpdateChannel).toHaveBeenCalledWith('alpha')
    expect(core.lookForUpdate).toHaveBeenCalledWith(true)
  })
})

describe('the update', () => {
  let order: string[]

  async function dialog(unsaved: string[] = [], left: string[] = []) {
    order = []
    core.bringUpdate.mockImplementation(async () => void order.push('bring'))
    core.installUpdate.mockImplementation(async () => void order.push('install'))
    const putAway = async () => {
      order.push('put away')
      return left
    }
    const onClose = vi.fn()
    const { UpdateDialog } = await import('./update')
    await act(async () => root.render(<UpdateDialog unsaved={unsaved} putAway={putAway} onClose={onClose} />))
    return onClose
  }

  it('shows every version on the way', async () => {
    await dialog()
    const versions = [...host.querySelectorAll('.update-notes h3 .update-number')].map((one) => one.textContent)
    expect(versions).toEqual(['1.5.0', '1.4.1'])
    expect(host.textContent).toContain('January 14, 2027')
  })

  it('puts the text away last, right before the window goes', async () => {
    await dialog()
    await press('Update and restart')
    expect(order).toEqual(['bring', 'put away', 'install'])
  })

  it('names what will be saved, and is not made over a file that could not be', async () => {
    await dialog(['a.md', 'b.md'], ['b.md'])
    expect(host.querySelector('.update-warning')?.textContent).toContain('a.md, b.md')
    await press('Save, update and restart')
    expect(order).toEqual(['bring', 'put away'])
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('b.md could not be saved')
    expect(button('Save, update and restart').disabled).toBe(false)
  })

  it('stays with its reason when it did not work', async () => {
    const onClose = await dialog()
    core.bringUpdate.mockRejectedValue({ message: 'The update is not signed by scheda, so it was not installed.' })
    await press('Update and restart')
    expect(order).toEqual([])
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('not signed by scheda')
    await press('Cancel')
    expect(onClose).toHaveBeenCalled()
  })

  it('cannot be shut while it is being made', async () => {
    const onClose = await dialog()
    core.bringUpdate.mockReturnValue(new Promise(() => {}))
    await press('Update and restart')
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })))
    await act(async () => {
      host.querySelector('.update-backdrop')!.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    })
    expect(onClose).not.toHaveBeenCalled()
    expect(button('Cancel')).toBeUndefined()
  })

  it('is the command for a copy that does not replace itself', async () => {
    core.updateOffer.mockResolvedValue({ ...OFFER, byHand: 'install it' })
    await dialog(['a.md'])
    expect(host.querySelector('.update-command code')?.textContent).toBe('install it')
    expect(button('Update and restart')).toBeUndefined()
    expect(host.textContent).not.toContain('saved first')
    await press('Open the release page')
    expect(openUrl).toHaveBeenCalledWith(OFFER.page)
  })
})

describe('when the releases answered', () => {
  it('is said as a person says it', async () => {
    const { when } = await import('./update')
    const at = (...parts: [number, number, number, number, number]) => new Date(...parts).getTime() / 1000
    const now = new Date(2027, 2, 29, 0, 5)
    expect(when(at(2027, 2, 29, 0, 1), now)).toBe('today at 00:01')
    expect(when(at(2027, 2, 28, 23, 59), now)).toBe('yesterday at 23:59')
    expect(when(at(2027, 0, 14, 9, 12), now)).toBe('on January 14 at 09:12')
    expect(when(at(2026, 11, 31, 9, 12), now)).toBe('on December 31, 2026 at 09:12')
  })
})
